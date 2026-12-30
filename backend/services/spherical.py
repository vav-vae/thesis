"""Bounded spherical reconstruction for photographs taken from one position."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import os
from dataclasses import dataclass, field
from heapq import heappop, heappush
from time import perf_counter
from typing import Callable

import cv2
import numpy as np


ALIGNMENT_POINT_BUDGET = 8_000
MIN_ALIGNMENT_POINTS_PER_EDGE = 16
DENSE_ALIGNMENT_ITERATIONS = 16


@dataclass
class SphericalMatches:
    """Shared evidence for overlap validation and spherical reconstruction."""

    working: list[np.ndarray]
    features: list
    pairwise: list
    reports: list[dict]
    components: list[list[int]]
    deferred_pairs: list[tuple[int, int]] = field(default_factory=list)
    matching_stats: dict = field(default_factory=dict)


def _native_pairwise(features):
    count = len(features)
    if count and all(feature.descriptors.get() is not None and len(feature.descriptors.get()) >= 2 for feature in features):
        matcher = cv2.detail_BestOf2NearestMatcher(False, .3)
        try:
            return list(matcher.apply2(features, np.zeros((count, count), np.uint8)))
        finally:
            matcher.collectGarbage()
    return [cv2.detail.MatchesInfo() for _ in range(count * count)]


def subset_spherical_matches(prepared: SphericalMatches, indices: list[int]):
    """Retain a verified connected component without detecting/matching again."""
    features = [prepared.features[index] for index in indices]
    for index, feature in enumerate(features):
        feature.img_idx = index
    pairwise = _native_pairwise(features)
    old_count, count = len(prepared.features), len(indices)
    for first, old_first in enumerate(indices):
        for second, old_second in enumerate(indices):
            source = prepared.pairwise[old_first * old_count + old_second]
            if source.confidence <= 0:
                continue
            target = pairwise[first * count + second]
            target.src_img_idx, target.dst_img_idx = first, second
            target.H, target.confidence, target.num_inliers = source.H, source.confidence, source.num_inliers
            target.matches, target.inliers_mask = source.getMatches(), source.getInliers()
    remap = {original: index for index, original in enumerate(indices)}
    reports = [
        {**report, "from_index": remap[report["from_index"]], "to_index": remap[report["to_index"]]}
        for report in prepared.reports
        if report["from_index"] in remap and report["to_index"] in remap
    ]
    deferred = [(remap[first], remap[second]) for first, second in getattr(prepared, 'deferred_pairs', []) if first in remap and second in remap]
    return SphericalMatches([prepared.working[index] for index in indices], features, pairwise, reports, [list(range(count))], deferred, dict(getattr(prepared, 'matching_stats', {})))


def _alignment_sample(matches, mask, keypoints, image_size, limit=200):
    """Keep spatially spread verified points for the camera optimizer.

    Thousands of repeated features in every overlapping pair make bundle
    adjustment grow needlessly with a dense phone sweep. Quality reports still
    use all matches; only the optimizer's residuals are sampled.
    """
    inliers = [match for match, valid in zip(matches, mask.ravel()) if valid]
    if len(inliers) <= limit:
        return inliers
    cells = {}
    width, height = image_size
    for match in sorted(inliers, key=lambda item: item.distance):
        x, y = keypoints[match.queryIdx]
        cells.setdefault((min(15, int(x * 16 / width)), min(11, int(y * 12 / height))), match)
    selected = list(cells.values())[:limit]
    selected_ids = {match.queryIdx for match in selected}
    if len(selected) < limit:
        selected.extend(match for match in inliers if match.queryIdx not in selected_ids)
    return selected[:limit]


def _rotation_condition(homography, first_size, second_size):
    """Reject collapsed/reflected projective fits before they poison poses.

    A rotating pinhole camera has H = K2 R K1^-1. After plausible focal
    normalization its singular values must be comparable. Repeating slats
    can otherwise create numerically invertible, almost rank-one matrices
    with dozens of apparent RANSAC inliers.
    """
    if not np.isfinite(homography).all() or abs(homography[2, 2]) < 1e-10:
        return float('inf')
    normalized = homography / homography[2, 2]
    if np.linalg.det(normalized) <= 0:
        return float('inf')
    best = float('inf')
    for scale in (.35, .5, .7, 1., 1.5, 2.5):
        first_focal, second_focal = max(first_size) * scale, max(second_size) * scale
        matrix = np.diag([1 / second_focal, 1 / second_focal, 1]) @ normalized @ np.diag([first_focal, first_focal, 1])
        values = np.linalg.svd(matrix, compute_uv=False)
        if values[-1] > 1e-12:
            best = min(best, float(values[0] / values[-1]))
    return best


def _sift_ratio_matches(search, descriptors, search_params, ratio_threshold):
    # FLANN returns squared L2 distances. Match FlannBasedMatcher's float32
    # square root and the previous ratio comparison on Python floats.
    indices, distances = search.knnSearch(descriptors, 2, params=search_params)
    np.sqrt(distances, out=distances)
    query_indices = np.flatnonzero(
        (indices[:, 0] >= 0) & (indices[:, 1] >= 0)
        & (distances[:, 0] < ratio_threshold * distances[:, 1].astype(np.float64))
    )
    return query_indices, indices[query_indices, 0], distances[query_indices, 0]


def _probe_has_overlap(search, search_params, first_descriptors, probe_ids, first_points, second_points, first_size, second_size, ratio_threshold, tolerance):
    query_indices, train_indices, _ = _sift_ratio_matches(search, first_descriptors[probe_ids], search_params, ratio_threshold)
    if len(query_indices) < 8:
        return False
    source = first_points[probe_ids[query_indices]] - np.float32(first_size) / 2
    target = second_points[train_indices] - np.float32(second_size) / 2
    matrix, mask = cv2.findHomography(source, target, cv2.USAC_MAGSAC, tolerance, maxIters=1000, confidence=.99)
    return (matrix is not None and mask is not None and int(mask.sum()) >= 6
            and _rotation_condition(matrix, first_size, second_size) <= 2.5)


def prepare_spherical_matches(images, detector, norm, ratio_threshold, ransac_threshold=4.0, *, on_progress: Callable[[str], None] | None = None, capture_views=None, prepared=None, full_search=False, reuse_features=None):
    """Reuse features and screen opposing caps before expensive full matching.

    Same-view and surrounding-ring comparisons always use the original search.
    Deferred opposite-cap pairs are restored if connectivity/support or the
    subsequent camera fit fails. No photo or quality threshold is removed.
    """
    feature_started = perf_counter()
    if prepared is None:
        if reuse_features is not None:
            working, features = reuse_features.working, reuse_features.features
        else:
            working = []
            for image in images:
                height, width = image.shape[:2]
                scale = min(1.0, 1600 / max(height, width))
                working.append(image if scale == 1.0 else cv2.resize(image, (round(width * scale), round(height * scale)), interpolation=cv2.INTER_AREA))
            features = []
            for index, image in enumerate(working):
                if on_progress:
                    on_progress(f"Finding detail in photo {index + 1} of {len(working)}")
                feature = cv2.detail.computeImageFeatures2(detector, image)
                feature.img_idx = index
                features.append(feature)
        pairwise = _native_pairwise(features)
        reports = []
        requested_pairs = None
        previous_stats = {}
    else:
        working, features, pairwise = prepared.working, prepared.features, prepared.pairwise
        reports = list(prepared.reports)
        requested_pairs = set(prepared.deferred_pairs)
        previous_stats = prepared.matching_stats
    feature_ms = previous_stats.get('feature_extraction_ms', round((perf_counter() - feature_started) * 1000, 2))
    matching_started = perf_counter()
    count = len(features)
    descriptors = [feature.descriptors.get() for feature in features]
    # Cache the Python keypoint conversion once per image. Accessing the
    # OpenCV property inside a point loop copies its entire keypoint vector.
    keypoints = [np.array([point.pt for point in feature.keypoints], np.float32) for feature in features]
    # The estimator requires matcher-owned native MatchesInfo objects. An
    # empty mask creates those objects without running a duplicate pair pass.
    graph = [set() for _ in features]
    for report in reports:
        first, second = report['from_index'], report['to_index']
        graph[first].add(second)
        graph[second].add(first)
    matcher = cv2.BFMatcher(norm)
    indexes = {}
    search_params = {"checks": 32 if count > 40 else 64}
    deferred_pairs = []
    full_pairs_checked = previous_stats.get('full_pairs_checked', 0)
    use_probe = not full_search and norm == cv2.NORM_L2 and count >= 38 and capture_views is not None and len(capture_views) == count
    probe_ids = {}
    # Each row queries distinct destination indexes. Build indexes in
    # original order on this thread (OpenCV RNG), then join the row before
    # reusing an index. Camera graph updates remain ordered and serial.
    workers = min(4, os.cpu_count() or 1) if norm == cv2.NORM_L2 and count >= 12 else 1

    def search_photo(second):
        started = perf_counter()
        matches = _sift_ratio_matches(indexes[second], first_descriptors, search_params, ratio_threshold)
        return matches, perf_counter() - started

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for first in range(count):
            if on_progress:
                on_progress(f"Checking overlap for photo {first + 1} of {count}")
            a = features[first]
            first_descriptors = descriptors[first]
            if first_descriptors is None or not len(first_descriptors):
                continue
            destinations = []
            for second in range(first + 1, count):
                if requested_pairs is not None and (first, second) not in requested_pairs:
                    continue
                second_descriptors = descriptors[second]
                if second_descriptors is None or len(second_descriptors) < 2:
                    continue
                if norm == cv2.NORM_L2:
                    if second not in indexes:
                        indexes[second] = cv2.flann_Index(second_descriptors, {"algorithm": 1, "trees": 4})
                    if use_probe and {capture_views[first], capture_views[second]} == {'top', 'bottom'}:
                        if first not in probe_ids:
                            cells = {}
                            width, height = a.img_size
                            raw_points = a.keypoints
                            ordered = sorted(range(len(raw_points)), key=lambda i: -raw_points[i].response)
                            for index in ordered:
                                x, y = keypoints[first][index]
                                cells.setdefault((min(15, int(x * 16 / width)), min(11, int(y * 12 / height))), index)
                            selected = list(cells.values())[:192]
                            selected_set = set(selected)
                            selected.extend(index for index in ordered if index not in selected_set)
                            probe_ids[first] = np.array(selected[:192], dtype=np.intp)
                        if not _probe_has_overlap(indexes[second], search_params, first_descriptors, probe_ids[first], keypoints[first], keypoints[second], a.img_size, features[second].img_size, ratio_threshold, ransac_threshold):
                            deferred_pairs.append((first, second))
                            continue
                destinations.append(second)
            results = pool.map(search_photo, destinations) if workers > 1 else None
            for second in destinations:
                pair_started = perf_counter()
                b = features[second]
                if norm == cv2.NORM_L2:
                    matches, elapsed = next(results) if results is not None else search_photo(second)
                    pair_started = perf_counter() - elapsed
                    query_indices, train_indices, distances = matches
                    candidate_count = len(first_descriptors)
                else:
                    candidates = matcher.knnMatch(first_descriptors, descriptors[second], k=2)
                    candidate_count = len(candidates)
                    good = [pair[0] for pair in candidates if len(pair) == 2 and pair[0].distance < ratio_threshold * pair[1].distance]
                    query_indices = [match.queryIdx for match in good]
                    train_indices = [match.trainIdx for match in good]
                full_pairs_checked += 1
                good_count = len(query_indices)
                if good_count < 10:
                    continue
                source = keypoints[first][query_indices] - np.float32(a.img_size) / 2
                target = keypoints[second][train_indices] - np.float32(b.img_size) / 2
                homography, mask = cv2.findHomography(source, target, cv2.USAC_MAGSAC, ransac_threshold, maxIters=3000, confidence=.995)
                if homography is None or mask is None or not np.isfinite(homography).all():
                    continue
                inliers = int(mask.sum())
                confidence = inliers / (8 + .3 * good_count)
                if inliers < 15 or inliers / good_count < .2:
                    continue
                condition = _rotation_condition(homography, a.img_size, b.img_size)
                if condition > 2.5:
                    continue
                try:
                    inverse = np.linalg.inv(homography)
                except np.linalg.LinAlgError:
                    continue
                if not np.isfinite(inverse).all():
                    continue
                graph[first].add(second)
                graph[second].add(first)
                if norm == cv2.NORM_L2:
                    # Only geometric inliers are passed to camera refinement.
                    verified = mask.ravel() != 0
                    good = [
                        cv2.DMatch(int(src), int(dst), float(distance))
                        for src, dst, distance in zip(query_indices[verified], train_indices[verified], distances[verified])
                    ]
                    mask = np.ones(len(good), np.uint8)
                alignment_points = _alignment_sample(good, mask, keypoints[first], a.img_size)
                forward, reverse = pairwise[first * count + second], pairwise[second * count + first]
                for match, src, dst, matrix, points in (
                    (forward, first, second, homography, alignment_points),
                    (reverse, second, first, inverse, [cv2.DMatch(m.trainIdx, m.queryIdx, m.distance) for m in alignment_points]),
                ):
                    match.src_img_idx, match.dst_img_idx = src, dst
                    # Confidence 1 was a heuristic filter, not a geometry test.
                    # Keep verified lower-score links visible to native refinement.
                    match.H, match.confidence, match.num_inliers = matrix, max(1.01, confidence), len(points)
                    match.matches, match.inliers_mask = tuple(points), (1,) * len(points)
                reports.append({
                    'pair': len(reports) + 1, 'from_index': first, 'to_index': second,
                    'keypoints_base': len(keypoints[first]), 'keypoints_next': len(keypoints[second]),
                    'candidate_matches': candidate_count, 'good_matches': good_count,
                    'inliers': inliers, 'inlier_ratio': round(inliers / good_count, 4),
                    'alignment_matches': len(alignment_points),
                    'rotation_condition': round(condition, 4),
                    'processing_ms': round((perf_counter() - pair_started) * 1000, 2),
                })
    components = []
    remaining = set(range(count))
    while remaining:
        first = min(remaining)
        reached, pending = {first}, [first]
        while pending:
            for neighbour in graph[pending.pop()] - reached:
                reached.add(neighbour)
                pending.append(neighbour)
        components.append(sorted(reached))
        remaining.difference_update(reached)
    stats = {
        'total_possible_pairs': previous_stats.get('total_possible_pairs', count * (count - 1) // 2),
        'full_pairs_checked': full_pairs_checked,
        'matching_workers': workers,
        'opposite_view_pairs_deferred': len(deferred_pairs),
        'expanded_full_search': bool(full_search and requested_pairs),
        'feature_extraction_ms': feature_ms,
        'pair_matching_ms': round(previous_stats.get('pair_matching_ms', 0) + (perf_counter() - matching_started) * 1000, 2),
    }
    result = SphericalMatches(working, features, pairwise, reports, components, deferred_pairs, stats)
    if deferred_pairs and len(components) != 1:
        component_of = {index: group for group, component in enumerate(components) for index in component}
        bridges = [pair for pair in deferred_pairs if component_of[pair[0]] != component_of[pair[1]]]
        if bridges:
            if on_progress:
                on_progress("Expanding overlap search to verify disconnected photos")
            # Only untested cross-component edges can change connectivity.
            # Keep the remaining deferred edges available for camera recovery.
            result.deferred_pairs = bridges
            expanded = prepare_spherical_matches([], detector, norm, ratio_threshold, ransac_threshold, on_progress=on_progress, prepared=result, full_search=True)
            bridge_set = set(bridges)
            expanded.deferred_pairs = [pair for pair in deferred_pairs if pair not in bridge_set]
            expanded.matching_stats['opposite_view_pairs_deferred'] = len(expanded.deferred_pairs)
            expanded.matching_stats['expanded_full_search'] = not expanded.deferred_pairs
            expanded.matching_stats['connectivity_pairs_checked'] = len(bridges)
            return expanded
    return result


def _copy_cameras(cameras):
    copies = []
    for camera in cameras:
        result = cv2.detail.CameraParams()
        result.focal, result.aspect = camera.focal, camera.aspect
        result.ppx, result.ppy = camera.ppx, camera.ppy
        result.R, result.t = camera.R.copy().astype(np.float32), camera.t.copy()
        copies.append(result)
    return copies


def _estimate_cameras(prepared, cameras=None):
    """Use full verified edge strength for the estimator's spanning tree.

    Bundle adjustment needs num_inliers to equal its bounded point sample.
    Initial estimation only uses that count as an edge weight; capping every
    strong edge at 200 otherwise lets weaker edges win arbitrary ties.
    """
    count = len(prepared.features)
    saved = []
    try:
        for report in prepared.reports:
            first, second = report['from_index'], report['to_index']
            for match in (prepared.pairwise[first * count + second], prepared.pairwise[second * count + first]):
                saved.append((match, match.num_inliers))
                match.num_inliers = report['inliers']
        return cv2.detail_HomographyBasedEstimator(cameras is not None).apply(prepared.features, prepared.pairwise, cameras)
    finally:
        for match, original in saved:
            match.num_inliers = original


def _alignment_correspondences(prepared):
    count = len(prepared.features)
    points = [np.array([point.pt for point in feature.keypoints], np.float64) for feature in prepared.features]
    for report in prepared.reports:
        first, second = report['from_index'], report['to_index']
        match = prepared.pairwise[first * count + second]
        pairs = [point for point, valid in zip(match.getMatches(), match.getInliers()) if valid]
        if pairs:
            source = points[first][[point.queryIdx for point in pairs]]
            target = points[second][[point.trainIdx for point in pairs]]
            yield first, second, source, target


def _pair_reprojection_error(first_camera, second_camera, source, target):
    transform = second_camera.K() @ second_camera.R.T @ first_camera.R @ np.linalg.inv(first_camera.K())
    projected = np.column_stack((source, np.ones(len(source)))) @ transform.T
    front = projected[:, 2] > 1e-6
    distances = np.full(len(source), np.inf)
    distances[front] = np.linalg.norm(projected[front, :2] / projected[front, 2, None] - target[front], axis=1)
    return float(np.median(distances)), np.mean(front)


def _alignment_quality(prepared, cameras, correspondences=None, pair_errors=None):
    """Check fitted cameras against real inlier pixels, including every photo.

    A solver success flag alone does not establish a usable fit. Conversely,
    a few conflicting repeated-wall links must not defeat a connected set of
    geometrically consistent links. No camera/view is dropped by this check.
    """
    count = len(prepared.features)
    invalid = {"valid": False, "median_reprojection_error_px": None, "aligned_pairs": 0, "worst_photo_indices": list(range(min(count, 5)))}
    if len(cameras) != count or any(
        not np.isfinite(camera.focal) or not .15 * max(feature.img_size) <= camera.focal <= 8 * max(feature.img_size)
        or not np.isfinite(camera.R).all() or not np.isfinite(camera.K()).all()
        for camera, feature in zip(cameras, prepared.features)
    ):
        return invalid
    graph = [set() for _ in range(count)]
    errors, per_photo = [], [[] for _ in range(count)]
    rejected = 0
    for first, second, source, target in (correspondences if correspondences is not None
                                          else _alignment_correspondences(prepared)):
        median, front_ratio = _pair_reprojection_error(cameras[first], cameras[second], source, target)
        tolerance = max(6., .015 * max(prepared.features[second].img_size))
        if pair_errors is not None:
            pair_errors.append(median if front_ratio >= .9 else np.inf)
        errors.append(median)
        per_photo[first].append(median)
        per_photo[second].append(median)
        if front_ratio >= .9 and median <= tolerance * 2:
            graph[first].add(second)
            graph[second].add(first)
        else:
            rejected += 1
    reached, pending = {0}, [0]
    while pending:
        for neighbour in graph[pending.pop()] - reached:
            reached.add(neighbour)
            pending.append(neighbour)
    median_error = float(np.median(errors)) if errors else np.inf
    tolerance = max(6., .015 * float(np.median([max(feature.img_size) for feature in prepared.features])))
    worst = sorted(range(count), key=lambda index: float(np.median(per_photo[index])) if per_photo[index] else np.inf, reverse=True)[:5]
    return {
        "valid": len(reached) == count and np.isfinite(median_error) and median_error <= tolerance,
        "median_reprojection_error_px": round(median_error, 2) if np.isfinite(median_error) else None,
        "aligned_pairs": len(errors) - rejected, "rejected_pairs": rejected,
        "worst_photo_indices": worst,
    }


def _polish_alignment(prepared, cameras, report):
    """Try a tighter robust fit without sacrificing verified overlaps."""
    if (report.get('median_reprojection_error_px') or 0) < 1:
        return cameras, report
    try:
        pairs = list(_alignment_correspondences(prepared))
        before = []
        original = _alignment_quality(prepared, cameras, pairs, before)
        if not original['valid']:
            return cameras, report
        trusted = [pair for pair, error in zip(pairs, before)
                   if error <= 2 * max(6., .015 * max(prepared.features[pair[1]].img_size))]
        # A textured poster can contribute hundreds of matches while a
        # nearby plain wall supplies only a handful. Cap each link's total
        # influence while keeping every measured direction in the fit.
        balance = np.concatenate([np.full(len(source), min(1., 24 / len(source)))
                                  for _, _, source, _ in trusted])
        refined = _refine_ray_rotations(prepared, cameras, trusted, huber=.005, balance=balance)
        start = np.stack([camera.R for camera in cameras])
        change = np.stack([camera.R for camera in refined]) - start
        baseline = original['median_reprojection_error_px']
        best, best_report = cameras, report
        for step in (1., .5, .25, .125, .0625):
            candidate = _copy_cameras(cameras)
            for camera, rotation in zip(candidate, _nearest_rotations(start + step * change)):
                camera.R = rotation.astype(np.float32)
            after = []
            quality = _alignment_quality(prepared, candidate, pairs, after)
            if not quality['valid'] or quality['median_reprojection_error_px'] >= best_report['median_reprojection_error_px']:
                continue
            # Retain every verified link and bound local regressions even
            # when the median across the whole room improves.
            for pair, old, new in zip(pairs, before, after):
                limit = 2 * max(6., .015 * max(prepared.features[pair[1]].img_size))
                if old <= limit and new > min(limit, old + max(1., .15 * old)):
                    break
            else:
                best, best_report = candidate, {**report, **quality, 'rotation_refined': True,
                                                 'initial_reprojection_error_px': baseline}
        return best, best_report
    except (cv2.error, np.linalg.LinAlgError, FloatingPointError):
        pass
    return cameras, report


def _nearest_rotations(matrices):
    left, _, right = np.linalg.svd(matrices)
    left[:, :, -1] *= np.linalg.det(left @ right)[:, None]
    return left @ right


def _refine_ray_rotations(prepared, cameras, correspondences=None, *, huber=.02, balance=None):
    """Refit rotations using Huber-weighted unit rays at the estimated focals."""
    inverse_intrinsics = [np.linalg.inv(camera.K()) for camera in cameras]
    first_indices, second_indices, first_rays, second_rays = [], [], [], []
    for first, second, source, target in (correspondences if correspondences is not None
                                          else _alignment_correspondences(prepared)):
        for index, pixels, indices, rays in (
            (first, source, first_indices, first_rays), (second, target, second_indices, second_rays),
        ):
            directions = np.column_stack((pixels, np.ones(len(pixels)))) @ inverse_intrinsics[index].T
            rays.append(directions / np.linalg.norm(directions, axis=1, keepdims=True))
            indices.extend([index] * len(pixels))

    first_indices, second_indices = np.asarray(first_indices), np.asarray(second_indices)
    first_rays, second_rays = np.vstack(first_rays), np.vstack(second_rays)
    rotations = np.array([camera.R for camera in cameras], np.float64)
    # A unit-ray separation of .02 is about one degree. Beyond that, the
    # Huber loss limits the influence of parallax and other inconsistent rays.
    for _ in range(35):
        first_world = np.einsum('nij,nj->ni', rotations[first_indices], first_rays)
        second_world = np.einsum('nij,nj->ni', rotations[second_indices], second_rays)
        distance = np.linalg.norm(first_world - second_world, axis=1)
        weights = (1. / np.maximum(1., distance / huber))[:, None, None]
        if balance is not None:
            weights *= balance[:, None, None]
        covariance = np.zeros_like(rotations)
        np.add.at(covariance, first_indices, second_world[:, :, None] * first_rays[:, None, :] * weights)
        np.add.at(covariance, second_indices, first_world[:, :, None] * second_rays[:, None, :] * weights)
        # Average each fitted orientation with its previous value to damp
        # simultaneous updates between neighboring cameras.
        rotations = _nearest_rotations(_nearest_rotations(covariance) + rotations)

    refined = _copy_cameras(cameras)
    for camera, rotation in zip(refined, rotations):
        camera.R = rotation.astype(np.float32)
    return refined


def _recover_camera_alignment(prepared):
    """Try rigid pair fits when a projective match has pulled the native solve off course."""
    correspondences = list(_alignment_correspondences(prepared))
    inlier_counts = {(report['from_index'], report['to_index']): report['inliers']
                     for report in prepared.reports}
    best = None
    for focal_scale in (.75, .85, .95):
        cameras = []
        for feature in prepared.features:
            camera = cv2.detail.CameraParams()
            camera.focal, camera.aspect = focal_scale * max(feature.img_size), 1.
            camera.ppx, camera.ppy = np.asarray(feature.img_size) / 2
            camera.R = np.eye(3, dtype=np.float32)
            camera.t = np.zeros((3, 1))
            cameras.append(camera)
        inverse_intrinsics = [np.linalg.inv(camera.K()) for camera in cameras]
        neighbours = [[] for _ in cameras]
        for first, second, source, target in correspondences:
            first_rays = np.column_stack((source, np.ones(len(source)))) @ inverse_intrinsics[first].T
            second_rays = np.column_stack((target, np.ones(len(target)))) @ inverse_intrinsics[second].T
            first_rays /= np.linalg.norm(first_rays, axis=1, keepdims=True)
            second_rays /= np.linalg.norm(second_rays, axis=1, keepdims=True)
            relative = _nearest_rotations((second_rays.T @ first_rays)[None])[0]
            for _ in range(5):
                residual = np.linalg.norm(first_rays @ relative.T - second_rays, axis=1)
                weight = 1 / np.maximum(1., residual / .012)
                relative = _nearest_rotations(((second_rays * weight[:, None]).T @ first_rays)[None])[0]
            residual = np.linalg.norm(first_rays @ relative.T - second_rays, axis=1)
            # Cap the vote of any one match. Repeated tiles can provide many
            # projective inliers for a pair with weak rotational agreement.
            cost = (.003 + np.median(residual)) / np.sqrt(min(160, inlier_counts[first, second]))
            neighbours[first].append((second, relative.T, cost))
            neighbours[second].append((first, relative, cost))

        distance = np.full(len(cameras), np.inf)
        distance[0] = 0
        pending = [(0., 0)]
        while pending:
            cost, first = heappop(pending)
            if cost != distance[first]:
                continue
            for second, relative, edge_cost in neighbours[first]:
                candidate = cost + edge_cost
                if candidate < distance[second]:
                    distance[second] = candidate
                    cameras[second].R = (cameras[first].R @ relative).astype(np.float32)
                    heappush(pending, (candidate, second))
        if not np.isfinite(distance).all():
            continue

        consistent = []
        for first, second, source, target in correspondences:
            error, front = _pair_reprojection_error(cameras[first], cameras[second], source, target)
            if front >= .9 and error <= max(6., .025 * max(prepared.features[second].img_size)):
                consistent.append((first, second, source, target))
        refinements = [cameras]
        if len({index for first, second, _, _ in consistent for index in (first, second)}) == len(cameras):
            refinements.append(_refine_ray_rotations(prepared, cameras, consistent))
        for fitted in refinements:
            # Score the full original match graph, including the links excluded
            # from the refit. Every camera still needs verified connectivity.
            quality = _alignment_quality(prepared, fitted)
            if quality['valid'] and (best is None or
                    quality['median_reprojection_error_px'] < best[1]['median_reprojection_error_px']):
                best = fitted, quality
    return best


def _bundle_adjustment_matches(prepared):
    """Bound the dense OpenCV fit while retaining every verified edge."""
    features, pairwise = prepared.features, prepared.pairwise
    count = len(features)
    edges = [(report['from_index'], report['to_index']) for report in prepared.reports]
    point_count = sum(pairwise[first * count + second].num_inliers for first, second in edges)
    if point_count <= ALIGNMENT_POINT_BUDGET:
        return pairwise

    # OpenCV builds a dense Jacobian with columns for every camera and rows
    # for every fitted point. Give each edge room to constrain its cameras.
    limit = max(MIN_ALIGNMENT_POINTS_PER_EDGE, ALIGNMENT_POINT_BUDGET // len(edges))
    sampled = list(pairwise)
    keypoints = [[point.pt for point in feature.keypoints] for feature in features]
    for first, second in edges:
        forward = first * count + second
        match = pairwise[forward]
        if match.num_inliers <= limit:
            continue
        points = _alignment_sample(
            match.getMatches(), np.asarray(match.getInliers()), keypoints[first], features[first].img_size, limit,
        )
        reverse_points = [cv2.DMatch(point.trainIdx, point.queryIdx, point.distance) for point in points]
        for index, matches in ((forward, points), (second * count + first, reverse_points)):
            original = pairwise[index]
            fit_match = cv2.detail.MatchesInfo()
            fit_match.src_img_idx, fit_match.dst_img_idx = original.src_img_idx, original.dst_img_idx
            fit_match.H, fit_match.confidence = original.H, original.confidence
            fit_match.num_inliers = len(matches)
            fit_match.matches, fit_match.inliers_mask = tuple(matches), (1,) * len(matches)
            sampled[index] = fit_match
    return sampled


def _refine_cameras(prepared, on_progress=None):
    """Fit cameras and validate them against the verified correspondences.

    Dense captures use a sampled native fit and can recover from inconsistent
    observations by refitting rotations. Constrained pixel reprojection starts
    from the original estimates if OpenCV's ray fit goes unstable.
    """
    from .panorama_service import StitchingError

    features = prepared.features
    ok, initial = _estimate_cameras(prepared)
    if not ok:
        raise StitchingError('Camera positions could not be estimated from the shared photo detail.')
    for camera in initial:
        camera.R = camera.R.astype(np.float32)
    fit_matches = _bundle_adjustment_matches(prepared)
    dense = fit_matches is not prepared.pairwise
    best_quality = None
    for method in ('ray', 'reprojection', 'rotation_only'):
        if on_progress:
            on_progress("Refining camera alignment" if method == 'ray' else "Recovering camera alignment" if method == 'reprojection' else "Stabilizing camera alignment")
        cameras = _copy_cameras(initial)
        if method == 'ray':
            adjuster = cv2.detail_BundleAdjusterRay()
            iterations = 100
        else:
            # Keep the image centre and square pixels fixed. If focal recovery
            # is itself unstable, the last bounded attempt refines rotations.
            scales = [camera.focal / max(feature.img_size) for camera, feature in zip(initial, features) if np.isfinite(camera.focal) and .25 <= camera.focal / max(feature.img_size) <= 4]
            focal_scale = float(np.median(scales)) if scales else .9
            for camera, feature in zip(cameras, features):
                camera.focal = focal_scale * max(feature.img_size)
                camera.aspect = 1.
                camera.ppx, camera.ppy = np.array(feature.img_size) / 2
                # The homography estimator multiplies double-precision
                # matrices; its root rotation must have the same type.
                camera.R = np.eye(3, dtype=np.float64)
            ok, cameras = _estimate_cameras(prepared, cameras)
            if not ok:
                continue
            for camera in cameras:
                camera.R = camera.R.astype(np.float32)
            adjuster = cv2.detail_BundleAdjusterReproj()
            mask = np.zeros((3, 3), np.uint8)
            mask[0, 0] = int(method == 'reprojection')
            adjuster.setRefinementMask(mask)
            iterations = 40
        if dense:
            iterations = min(iterations, DENSE_ALIGNMENT_ITERATIONS)
        adjuster.setConfThresh(1.0)
        adjuster.setTermCriteria((cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, iterations, 1e-5))
        try:
            ok, fitted = adjuster.apply(features, fit_matches, cameras)
            if not ok:
                continue
            quality = _alignment_quality(prepared, fitted)
        except (cv2.error, np.linalg.LinAlgError):
            continue
        if best_quality is None or (quality['median_reprojection_error_px'] is not None and (best_quality['median_reprojection_error_px'] is None or quality['median_reprojection_error_px'] < best_quality['median_reprojection_error_px'])):
            best_quality = quality
        if quality['valid']:
            return fitted, {"alignment_method": method, "alignment_recovered": method != 'ray', **quality}
        if dense and method == 'ray' and quality['median_reprojection_error_px'] is not None:
            if on_progress:
                on_progress("Refining consistent camera matches")
            try:
                refined = _refine_ray_rotations(prepared, fitted)
                refined_quality = _alignment_quality(prepared, refined)
            except (cv2.error, np.linalg.LinAlgError):
                continue
            if refined_quality['valid']:
                return refined, {"alignment_method": "robust_ray", "alignment_recovered": True, **refined_quality}
    if best_quality and best_quality['median_reprojection_error_px'] is not None:
        if on_progress:
            on_progress('Retrying camera alignment with consistent photo overlaps')
        try:
            recovered = _recover_camera_alignment(prepared)
        except (cv2.error, np.linalg.LinAlgError):
            recovered = None
        if recovered is not None:
            fitted, quality = recovered
            return fitted, {'alignment_method': 'consistent_overlaps', 'alignment_recovered': True, **quality}
        photos = ', '.join(str(index + 1) for index in best_quality['worst_photo_indices'])
        raise StitchingError(f'Photo alignment is inconsistent; the largest errors involve photos {photos}. Review those photos or add overlapping views, then retry with the saved set.')
    raise StitchingError('Camera alignment could not be stabilized. Your photos are still saved on this page. Check for zoom changes or movement between photos, then retry.')


def _camera_canvas_regions(camera, rotation, image_size, width, height):
    """Conservative spherical cap enclosing a photo, including poles and wrap.

    Every photo still undergoes exact per-pixel projection/visibility checks.
    This only skips canvas regions outside its maximum corner viewing angle.
    """
    image_width, image_height = image_size
    if not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-3):
        return [(0, width, 0, height)]
    intrinsic = camera.K()
    dx = max(abs(intrinsic[0, 2]), abs(image_width - 1 - intrinsic[0, 2])) / intrinsic[0, 0]
    dy = max(abs(intrinsic[1, 2]), abs(image_height - 1 - intrinsic[1, 2])) / intrinsic[1, 1]
    radius = min(np.pi / 2, np.arctan(np.hypot(dx, dy)) + .01)
    axis = np.asarray(rotation[:, 2], np.float64)
    axis /= np.linalg.norm(axis)
    polar = np.arccos(np.clip(-axis[1], -1, 1))
    top = max(0, int(np.floor((polar - radius) / np.pi * height - .5)) - 2)
    bottom = min(height, int(np.ceil((polar + radius) / np.pi * height - .5)) + 3)
    if radius >= min(polar, np.pi - polar):
        return [(0, width, top, bottom)]
    span = np.arcsin(np.clip(np.sin(radius) / np.sin(polar), -1, 1))
    longitude = np.arctan2(axis[0], axis[2])
    left = int(np.floor(((longitude - span) / np.pi + 1) / 2 * width - .5)) - 2
    right = int(np.ceil(((longitude + span) / np.pi + 1) / 2 * width - .5)) + 3
    if right - left >= width:
        return [(0, width, top, bottom)]
    if left < 0:
        return [(0, right, top, bottom), (width + left, width, top, bottom)]
    if right > width:
        return [(left, width, top, bottom), (0, right - width, top, bottom)]
    return [(left, right, top, bottom)]


def _exposure_lookup(gain, *, rounded=False):
    values = np.clip(np.arange(256, dtype=np.float32)[:, None, None] * gain, 0, 255)
    if rounded:
        np.rint(values, out=values)
    return values.astype(np.uint8)


def _balance_overlaps(sources, masks, gains):
    """Refine brightness from matched midtones without changing white balance."""
    samples = []
    for image, mask, gain in zip(sources, masks, gains):
        patch = cv2.LUT(image[::4, ::4], _exposure_lookup(gain, rounded=True))
        gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
        valid = (mask[::4, ::4] != 0) & (gray > 35) & (gray < 225)
        samples.append((np.log(np.maximum(gray, 1).astype(np.float32)), valid))
    system = np.eye(len(samples)) * .35
    rhs = np.zeros(len(samples))
    for i, (a, va) in enumerate(samples):
        for j, (b, vb) in enumerate(samples[:i]):
            overlap = va & vb
            count = np.count_nonzero(overlap)
            if count < 100:
                continue
            delta = b[overlap] - a[overlap]
            shift = np.median(delta)
            if abs(shift) > .25 or np.median(np.abs(delta - shift)) > .09:
                continue
            weight = min(1., count / 500)
            system[i, i] += weight
            system[j, j] += weight
            system[i, j] = system[j, i] = -weight
            rhs[i] += weight * shift
            rhs[j] -= weight * shift
    scale = np.exp(np.clip(np.linalg.solve(system, rhs), -.09, .09))
    return np.clip(gains * scale[:, None], .5, 2.).astype(np.float32)


def _seam_ownership(working, cameras, rotations, width=512, height=256, on_progress=None, *, polar_limit=None, find_seams=True, source_order=None, capture_views=None, guards=None):
    """Find content-aware seams on a small spherical preview, one source/pixel.

    Compare each projected source with the current mosaic.
    Horizontal wrap padding supplies seam context across the panorama boundary.
    """
    owner = np.full((height, width), -1, np.int16)
    mosaic = np.zeros((height, width, 3), np.float32)
    longitude = ((np.arange(width, dtype=np.float32) + .5) / width * 2 - 1) * np.pi
    polar = (np.arange(height, dtype=np.float32)[:, None] + .5) / height * np.pi
    wx, wy, wz = np.sin(polar) * np.sin(longitude)[None, :], -np.cos(polar), np.sin(polar) * np.cos(longitude)[None, :]
    fallbacks = 0
    padding = max(8, width // 8)
    sources, source_masks = [], []
    for index, (image, camera, rotation) in enumerate(zip(working, cameras, rotations)):
        if on_progress:
            on_progress(f"Selecting sharp source regions for photo {index + 1} of {len(working)}")
        inverse, k = rotation.T, camera.K()
        x = inverse[0, 0] * wx + inverse[0, 1] * wy + inverse[0, 2] * wz
        y = inverse[1, 0] * wx + inverse[1, 1] * wy + inverse[1, 2] * wz
        z = inverse[2, 0] * wx + inverse[2, 1] * wy + inverse[2, 2] * wz
        denominator = np.where(z > 1e-6, z, 1)
        mx = (k[0, 0] * x / denominator + k[0, 2]).astype(np.float32)
        my = (k[1, 1] * y / denominator + k[1, 2]).astype(np.float32)
        valid = (z > 1e-6) & (mx >= 0) & (my >= 0) & (mx <= image.shape[1] - 1) & (my <= image.shape[0] - 1)
        if polar_limit is not None:
            valid &= polar <= np.deg2rad(polar_limit)
        mx[~valid], my[~valid] = -1, -1
        warped = cv2.remap(image, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
        sources.append(warped)
        source_masks.append(valid.astype(np.uint8) * 255)
    gains = np.ones((len(working), 3), np.float32)
    if len(working) > 1:
        try:
            compensation = cv2.detail_ChannelsCompensator()
            compensation.feed([(0, 0)] * len(working), sources, source_masks)
            gains = np.clip(np.array([np.asarray(gain).reshape(-1)[:3] for gain in compensation.getMatGains()], np.float32), .5, 2.)
            if gains.shape != (len(working), 3) or not np.isfinite(gains).all():
                raise ValueError('Invalid exposure correction')
        except (cv2.error, ValueError):
            gains = np.ones((len(working), 3), np.float32)
            fallbacks += 1
    if not find_seams:
        return owner, fallbacks, gains
    if capture_views and capture_views.count('around') >= 4 and 'bottom' in capture_views:
        gains = _balance_overlaps(sources, source_masks, gains)
        # Let level cameras compete directly across the middle of the wall.
        # Keep overlap at the edge so graph cuts can choose a natural boundary.
        margin = max(1, round(height * .025))
        core = np.zeros_like(source_masks[0])
        for view, mask in zip(capture_views, source_masks):
            if view == 'around':
                cv2.bitwise_or(core, mask, dst=core)
        padded = cv2.copyMakeBorder(core, 0, 0, margin, margin, cv2.BORDER_WRAP)
        interior = cv2.erode(padded, np.ones((2 * margin + 1,) * 2, np.uint8))[:, margin:-margin]
        protected = (interior > 0) & (np.abs(polar - np.pi / 2) < np.deg2rad(20))
        # A level frame can clip nearby furniture at its lower edge. Where
        # the downward sweep has interior support, hand off before that edge
        # and leave a band in which graph cut can route around detail.
        downward = np.zeros_like(core)
        for view, mask in zip(capture_views, source_masks):
            if view == 'bottom':
                cv2.bitwise_or(downward, mask, dst=downward)
        wrapped = cv2.copyMakeBorder(downward, 0, 0, margin, margin, cv2.BORDER_WRAP)
        supported = cv2.erode(wrapped, np.ones((2 * margin + 1,) * 2, np.uint8))[:, margin:-margin] > 0
        for view, mask in zip(capture_views, source_masks):
            if view == 'around':
                mask[supported & (polar > np.deg2rad(104))] = 0
            elif view == 'bottom':
                mask[protected & (~supported | (polar < np.deg2rad(96)))] = 0
            else:
                mask[protected] = 0
        # A neighbouring downward view can otherwise cut through a verified
        # frame. Keep level views eligible and only constrain supported pixels.
        for index, (center, radius, offset) in (guards or {}).items():
            distance = np.abs((longitude - center + np.pi) % (2 * np.pi) - np.pi)
            band = (polar > np.deg2rad(96)) & (polar < np.deg2rad(132))
            keep = band & (distance < radius) & (source_masks[index] > 0)
            for other, view in enumerate(capture_views):
                if other != index and view == 'bottom':
                    source_masks[other][keep] = 0
                    if abs(offset) >= 5:
                        # Do not carry this local shift onto an adjacent wall
                        # where another downward camera has central support.
                        axis = rotations[other][:, 2]
                        yaw = np.arctan2(axis[0], axis[2])
                        near = np.abs((longitude - yaw + np.pi) % (2 * np.pi) - np.pi)
                        prefer = (near < .34) & (distance > radius + .06)
                        source_masks[index][band & prefer & (source_masks[other] > 0)] = 0
    # Gradient weighting can make a cut through a textured foreground object
    # cheap even when the two projections show different parts of it.
    seam_cost = 'COST_COLOR_GRAD' if source_order is None else 'COST_COLOR'
    finder = cv2.detail_GraphCutSeamFinder(seam_cost)
    order = range(len(sources)) if source_order is None else source_order
    for index in order:
        source, mask = sources[index], source_masks[index]
        valid = mask > 0
        warped = cv2.LUT(source, _exposure_lookup(gains[index])).astype(np.float32)
        existing = owner >= 0
        take = valid & ~existing
        if np.count_nonzero(valid & existing) >= 32:
            masks = [cv2.UMat(np.pad((mask.astype(np.uint8) * 255), ((0, 0), (padding, padding)), mode='wrap')) for mask in (existing, valid)]
            pictures = [np.pad(picture, ((0, 0), (padding, padding), (0, 0)), mode='wrap') for picture in (mosaic, warped)]
            try:
                selected = finder.find(pictures, [(0, 0), (0, 0)], masks)
                second = (selected if selected is not None else masks)[1]
                second = second.get() if hasattr(second, 'get') else second
                take |= valid & (second[:, padding:-padding] > 0)
            except cv2.error:
                # Preserve an existing single source instead of reverting to
                # broad averaging if a particular seam cannot be optimized.
                fallbacks += 1
        owner[take] = index
        mosaic[take] = warped[take]
    return owner, fallbacks, gains


def _blend_source_seams(working, cameras, rotations, owner, evidence, gains, fallback, on_progress=None, *, bounded=True):
    """Blend low-frequency exposure across seams, retaining source detail."""
    height, width = evidence.shape
    # Five bands only blend across ~32 output pixels: too narrow for the
    # broad exposure differences on plain ceilings at 4096px. Scale the
    # low-frequency support with output size, leaving sharp detail in the
    # finest band. Crop support/grid must use the same pyramid depth.
    bands = max(3, min(8, int(np.ceil(np.log2(max(width, height) / 16)))))
    grid = 1 << bands
    context = 4 * grid
    covered_rows = np.flatnonzero(np.any(evidence > 0, axis=1))
    if not len(covered_rows):
        return fallback.copy()
    blend_bottom = int(covered_rows[-1]) + 1
    blender = cv2.detail_MultiBandBlender()
    blender.setNumBands(bands)
    # A ceiling-only pass does not need a full-height image pyramid. Keep
    # global spherical coordinates, but allocate/feed only supported rows.
    blender.prepare((0, 0, width, blend_bottom))
    longitude = ((np.arange(width, dtype=np.float32) + .5) / width * 2 - 1) * np.pi
    polar = (np.arange(height, dtype=np.float32)[:, None] + .5) / height * np.pi
    sin_lon, cos_lon = np.sin(longitude)[None, :], np.cos(longitude)[None, :]
    sin_polar, cos_polar = np.sin(polar), np.cos(polar)
    for index, (image, camera, rotation) in enumerate(zip(working, cameras, rotations)):
        if on_progress:
            on_progress(f"Blending source seams for photo {index + 1} of {len(working)}")
        k, inverse = camera.K(), rotation.T
        exposure = _exposure_lookup(gains[index], rounded=True)
        for left, right, top, bottom in _camera_canvas_regions(camera, rotation, image.shape[1::-1], width, height):
            bottom = min(bottom, blend_bottom)
            if top >= bottom:
                continue
            selected = (owner[top:bottom, left:right] == index).astype(np.uint8) * 255
            if not np.any(selected):
                continue
            selected = cv2.dilate(selected, np.ones((7, 7), np.uint8))
            if bounded:
                # Only this source's selected region contributes to the blend.
                # Retain four pyramid supports of context and align the crop
                # with the pyramid's global sampling grid.
                x0, y0, crop_width, crop_height = cv2.boundingRect(selected)
                crop_left = max(left, (left + x0 - context) // grid * grid)
                crop_top = max(top, (top + y0 - context) // grid * grid)
                crop_right = min(right, ((left + x0 + crop_width + context + grid - 1) // grid) * grid)
                crop_bottom = min(bottom, ((top + y0 + crop_height + context + grid - 1) // grid) * grid)
                selected = selected[crop_top - top:crop_bottom - top, crop_left - left:crop_right - left].copy()
                left, right, top, bottom = crop_left, crop_right, crop_top, crop_bottom
            # A Laplacian pyramid reads image colours beyond its zero mask.
            # Black padding creates bright/dark source-shaped halos on ceilings.
            # Reflect colours at the photo border, as OpenCV's stitching pipeline
            # does, while the mask still excludes all unsupported pixels.
            corrected = np.empty((bottom - top, right - left, 3), dtype=np.int16)
            for start in range(top, bottom, 128):
                end = min(start + 128, bottom)
                rows = slice(start - top, end - top)
                wx = sin_polar[start:end] * sin_lon[:, left:right]
                wy = -cos_polar[start:end]
                wz = sin_polar[start:end] * cos_lon[:, left:right]
                x = inverse[0, 0] * wx + inverse[0, 1] * wy + inverse[0, 2] * wz
                y = inverse[1, 0] * wx + inverse[1, 1] * wy + inverse[1, 2] * wz
                z = inverse[2, 0] * wx + inverse[2, 1] * wy + inverse[2, 2] * wz
                front = z > 1e-6
                denominator = np.where(front, z, 1)
                mx = (k[0, 0] * x / denominator + k[0, 2]).astype(np.float32)
                my = (k[1, 1] * y / denominator + k[1, 2]).astype(np.float32)
                valid = front & (mx >= 0) & (my >= 0) & (mx <= image.shape[1] - 1) & (my <= image.shape[0] - 1)
                selected[rows][~valid] = 0
                mx[~front], my[~front] = 0, 0
                # Match the selected source projection so blending does not
                # soften fine texture even far from a seam.
                warped = cv2.remap(image, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
                corrected[rows] = cv2.LUT(warped, exposure)
            blender.feed(corrected, selected, (left, top))
            del corrected
    blended, mask = blender.blend(None, None)
    # Keep fine detail from the selected source where the blended projection
    # disagrees with it. A smooth exposure correction can still cross the seam.
    # A four-row halo keeps the 9x9 filter continuous across strip boundaries.
    for top in range(0, blend_bottom, 128):
        bottom = min(top + 128, blend_bottom)
        use = (mask[top:bottom] > 0) & (evidence[top:bottom] > 0)
        halo_top = max(0, top - 4)
        halo_bottom = min(blend_bottom, bottom + 4)
        halo = slice(halo_top, halo_bottom)
        core = slice(top - halo_top, bottom - halo_top)
        # Read only from the original selected colors. The preceding strip's
        # last four rows are saved before its in-place write.
        source = fallback[halo].copy()
        if top:
            source[:4] = previous_source
        previous_source = source[core][-4:].copy()
        delta = blended[halo] - source
        delta[(mask[halo] == 0) | (evidence[halo] == 0)] = 0
        # Reject narrow duplicate edges before estimating the exposure shift.
        # Median radius 2 plus Gaussian radius 2 fits the four-row halo.
        padded = cv2.copyMakeBorder(delta, 0, 0, 4, 4, cv2.BORDER_WRAP)
        smooth_delta = cv2.GaussianBlur(cv2.medianBlur(padded, 5), (5, 5), 0)[core, 4:-4]
        detail_difference = np.max(np.abs(delta[core] - smooth_delta), axis=2)
        detail_weight = np.clip((detail_difference.astype(np.float32) - 6) / 18, 0, 1)
        colors = np.clip(
            blended[top:bottom] + (smooth_delta - delta[core]) * detail_weight[..., None],
            0, 255,
        ).astype(np.uint8)
        np.copyto(fallback[top:bottom], colors, where=use[..., None])
    return fallback


def _render_spherical_photos(working, cameras, rotations, width=4096, height=2048, on_progress=None, *, bounded=True, seam_aware=False, report=None, polar_limit=None, seam_mode="graphcut", reference_index=None, capture_views=None, upper_wall=False):
    if seam_aware:
        # Resolve fine trim on the small upper-wall sweep. The main pass
        # retains one full seam canvas per photo, so keep its existing cap.
        trim_ring = upper_wall and len(working) <= 12
        seam_width = min(1536 if trim_ring else 1024, width)
        seam_height = max(1, round(height * seam_width / width))
        source_order = None
        if capture_views and len(capture_views) == len(working) and 'around' in capture_views and any(view != 'around' for view in capture_views):
            # Start the seam mosaic with the directed views, where fixtures can
            # be fully visible, and add the surrounding ring afterward. Work
            # back through each group because sequential cuts retain existing
            # detail when a later comparison has no better overlap.
            source_order = sorted(range(len(working)), key=lambda index: (capture_views[index] == 'around', -index))
        guards = {}
        if source_order and 'bottom' in capture_views:
            from .row_alignment import align_rows
            working, guards = align_rows(working, cameras, rotations, capture_views)
            if report is not None:
                report['vertical_edge_matches'] = [
                    {'index': i, 'offset_px_at_4096': shift} for i, (_, _, shift) in guards.items()
                ]
        owner, seam_fallbacks, exposure_gains = _seam_ownership(
            working, cameras, rotations, seam_width, seam_height, on_progress=on_progress,
            polar_limit=polar_limit, find_seams=seam_mode == "graphcut", source_order=source_order, capture_views=capture_views if source_order else None, guards=guards,
        )
        owner = cv2.resize(owner, (width, height), interpolation=cv2.INTER_NEAREST)
        chosen_valid = np.zeros((height, width), bool)
        fallback = np.zeros((height, width, 3), np.uint8)
        best_weight = np.zeros((height, width), np.float32)
        fallback_owner = np.full((height, width), -1, np.int16)
        if report is not None:
            report.update(
                renderer_version='spherical-ceiling-v4' if source_order is not None else 'spherical-ceiling-v3',
                blending_method=f'{seam_mode}_multiband', seam_resolution=[seam_width, seam_height],
                seam_fallbacks=seam_fallbacks, exposure_gains=exposure_gains.tolist(),
            )
    else:
        accumulated = np.zeros((height, width, 3), np.float32)
        weights = np.zeros((height, width), np.float32)
    longitude = ((np.arange(width, dtype=np.float32) + .5) / width * 2 - 1) * np.pi
    polar = (np.arange(height, dtype=np.float32)[:, None] + .5) / height * np.pi
    sin_lon, cos_lon = np.sin(longitude)[None, :], np.cos(longitude)[None, :]
    sin_polar, cos_polar = np.sin(polar), np.cos(polar)
    sampled = 0
    for image_index, (image, camera, rotation) in enumerate(zip(working, cameras, rotations)):
        if on_progress:
            on_progress(f"Rendering photo {image_index + 1} of {len(working)}")
        intrinsic, inverse = camera.K().astype(np.float32), rotation.T
        exposure = _exposure_lookup(exposure_gains[image_index]) if seam_aware else None
        image_height, image_width = image.shape[:2]
        regions = _camera_canvas_regions(camera, rotation, (image_width, image_height), width, height) if bounded else [(0, width, 0, height)]
        if polar_limit is not None:
            regions = [(left, right, top, min(bottom, int(np.ceil(height * polar_limit / 180)))) for left, right, top, bottom in regions]
        for left, right, top, bottom in regions:
            for start in range(top, bottom, 128):
                end = min(start + 128, bottom)
                sampled += (end - start) * (right - left)
                world_x = sin_polar[start:end] * sin_lon[:, left:right]
                world_y = -cos_polar[start:end]
                world_z = sin_polar[start:end] * cos_lon[:, left:right]
                x = inverse[0, 0] * world_x + inverse[0, 1] * world_y + inverse[0, 2] * world_z
                y = inverse[1, 0] * world_x + inverse[1, 1] * world_y + inverse[1, 2] * world_z
                z = inverse[2, 0] * world_x + inverse[2, 1] * world_y + inverse[2, 2] * world_z
                front = z > 1e-6
                denominator = np.where(front, z, 1)
                map_x = (intrinsic[0, 0] * x / denominator + intrinsic[0, 2]).astype(np.float32)
                map_y = (intrinsic[1, 1] * y / denominator + intrinsic[1, 2]).astype(np.float32)
                valid = front & (map_x >= 0) & (map_x <= image_width - 1) & (map_y >= 0) & (map_y <= image_height - 1)
                if polar_limit is not None:
                    valid &= ((np.arange(start, end)[:, None] + .5) / height * 180) <= polar_limit
                if not np.any(valid):
                    continue
                edge = np.minimum(np.minimum(map_x, image_width - 1 - map_x), np.minimum(map_y, image_height - 1 - map_y))
                weight = np.where(valid, np.maximum(edge, 0) + 1, 0)
                reference_interior = None
                if reference_index == image_index:
                    # Keep fixtures and trim from one coherent overhead photo.
                    reference_interior = valid & (edge > .03 * min(image_width, image_height))
                    weight[reference_interior] += 2 * min(image_width, image_height)
                if seam_aware:
                    region = np.s_[start:end, left:right]
                    if reference_interior is not None:
                        # The low-resolution seam map can prefer another source
                        # even where the reference is valid. A larger fallback
                        # weight alone cannot displace that chosen seam owner.
                        owner[region][reference_interior] = image_index
                    previous_weight = best_weight[region]
                    chosen_here = chosen_valid[region]
                    better = weight > previous_weight
                    selected = valid & (owner[region] == image_index)
                    # Keep the strongest valid fallback unless the seam's
                    # preferred source has already provided this pixel.
                    update = selected | (better & ~chosen_here)
                    np.copyto(previous_weight, weight, where=better)
                    if not np.any(update):
                        continue
                    crop_x, crop_y, crop_width, crop_height = cv2.boundingRect(update.view(np.uint8))
                    crop = np.s_[crop_y:crop_y + crop_height, crop_x:crop_x + crop_width]
                    warped = cv2.remap(image, map_x[crop], map_y[crop], cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
                    np.copyto(fallback[region][crop], cv2.LUT(warped, exposure), where=update[crop][..., None])
                    fallback_owner[region][update] = image_index
                    chosen_here |= selected
                else:
                    map_x[~valid], map_y[~valid] = -1, -1
                    warped = cv2.remap(image, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
                    accumulated[start:end, left:right] += warped.astype(np.float32) * weight[:, :, None]
                    weights[start:end, left:right] += weight
    if seam_aware:
        # A pixel has evidence exactly when a source was selected for it.
        # Release the selection buffers before OpenCV allocates its pyramids.
        evidence = (fallback_owner >= 0).astype(np.uint8)
        evidence *= 255
        del owner, chosen_valid, best_weight
        # These sliced views also keep their original full buffers alive.
        previous_weight = chosen_here = None
        try:
            result = _blend_source_seams(working, cameras, rotations, fallback_owner, evidence, exposure_gains, fallback, on_progress)
        except cv2.error:
            result = fallback
            if report is not None:
                report.update(blending_method='graphcut_single_source_fallback', multiband_failed=True)
        from .boundaries import soften_flat_seams, straighten_trim
        if upper_wall:
            straighten_trim(result, fallback_owner, working, cameras, rotations, exposure_gains)
        elif source_order and 'bottom' in capture_views:
            # Keep wall colour cleanup away from floor evidence used by
            # the nadir repair and from the separately aligned ceiling.
            wall = slice(round(height * 60 / 180), round(height * 118 / 180))
            soften_flat_seams(result[wall], fallback_owner[wall])
        if (source_order or upper_wall) and width >= 1024:
            from .seam_quality import check_seams
            if on_progress:
                on_progress("Checking photo boundaries for alignment and exposure changes")
            projections = [(rotation @ camera.K().T).astype(np.float32)
                           for rotation, camera in zip(rotations, cameras)]
            quality = check_seams(result, fallback_owner, working, projections, exposure_gains,
                                  band=(46, 68) if upper_wall else (78, 126))
            if report is not None:
                report['seam_quality'] = quality
        return result, evidence, sampled
    panorama = np.clip(np.divide(accumulated, weights[:, :, None], out=accumulated, where=weights[:, :, None] > 0), 0, 255).astype(np.uint8)
    return panorama, np.where(weights > 0, 255, 0).astype(np.uint8), sampled


def _restore_level_ring(working, cameras, rotations, capture_views, panorama, evidence, on_progress):
    """Keep nearby wall features in the level sweep where it has full support."""
    from .ceiling import _feather_layer

    level = [i for i, view in enumerate(capture_views or []) if view == 'around']
    if len(level) < 4 or len(level) == len(working):
        return False
    height, width = evidence.shape
    try:
        layer, support, _ = _render_spherical_photos(
            [working[i] for i in level], [cameras[i] for i in level], [rotations[i] for i in level],
            width, height, seam_aware=True, polar_limit=138, on_progress=on_progress,
        )
    except cv2.error:
        return False
    inner, outer = round(height * 75 / 180), round(height * 107 / 180)
    band = support[inner:outer] > 0
    if not band.size or np.min(np.mean(band, axis=0)) < .95:
        return False

    bottom = int(np.ceil(height * 138 / 180))
    polar = (np.arange(bottom, dtype=np.float32) + .5) * (180 / height)
    start = np.clip((polar - 42) / 17, 0, 1)
    end = np.clip((138 - polar) / 18, 0, 1)
    weight = start ** 2 * (3 - 2 * start) * end ** 2 * (3 - 2 * end)
    _feather_layer(panorama, evidence, layer, support, weight, edge_degrees=6)
    return True


def reconstruct_sphere(images, detector, norm, ratio_threshold, ransac_threshold, *, prepared: SphericalMatches | None = None, capture_views=None, on_progress: Callable[[str], None] | None = None):
    """Estimate camera rotations jointly, then feather onto a true 360 x 180 canvas.

    Working images are bounded to 1600px. The spherical output wraps in
    longitude and leaves uncaptured ceiling/floor pixels masked.
    """
    from .panorama_service import StitchingError

    started = perf_counter()
    if prepared is None:
        prepared = prepare_spherical_matches(images, detector, norm, ratio_threshold, ransac_threshold, on_progress=on_progress, capture_views=capture_views)
    working, features, pairwise, reports = prepared.working, prepared.features, prepared.pairwise, prepared.reports
    if len(prepared.components) != 1:
        groups = '; '.join(', '.join(str(index + 1) for index in group) for group in prepared.components)
        raise StitchingError(f'Images form disconnected overlap groups ({groups}). Add overlapping images between these groups.')

    try:
        if on_progress:
            on_progress("Estimating camera positions")
        try:
            cameras, alignment_report = _refine_cameras(prepared, on_progress)
        except StitchingError:
            if not getattr(prepared, 'deferred_pairs', []):
                raise
            if on_progress:
                on_progress("Expanding overlap search to recover camera alignment")
            expanded = prepare_spherical_matches([], detector, norm, ratio_threshold, ransac_threshold, on_progress=on_progress, prepared=prepared, full_search=True)
            if len(expanded.reports) == len(prepared.reports):
                raise
            prepared = expanded
            working, features, pairwise, reports = prepared.working, prepared.features, prepared.pairwise, prepared.reports
            cameras, alignment_report = _refine_cameras(prepared, on_progress)
        cameras, alignment_report = _polish_alignment(prepared, cameras, alignment_report)
        # Level using the surrounding ring only: ceiling/floor cameras must not
        # pull the horizon toward their tilted viewing directions. Labels guide
        # leveling, never fabricate camera poses or bypass matching.
        level_indices = [index for index, view in enumerate(capture_views or []) if view == 'around']
        if len(level_indices) >= 3:
            originals = [cameras[index].R.copy() for index in level_indices]
            corrected = cv2.detail.waveCorrect([rotation.copy() for rotation in originals], cv2.detail.WAVE_CORRECT_HORIZ)
            correction = corrected[0] @ originals[0].T
            rotations = [(correction @ camera.R).astype(np.float32) for camera in cameras]
        else:
            rotations = cv2.detail.waveCorrect([c.R for c in cameras], cv2.detail.WAVE_CORRECT_HORIZ)
        camera_estimation_ms = round((perf_counter() - started) * 1000, 2)
        render_started = perf_counter()
        # Large captures retain dozens of decoded source images alongside the
        # OpenCV pyramids. Halve both canvas dimensions to quarter the
        # per-pixel allocations for blending and ceiling correction.
        width = 2048 if len(working) >= 48 else 4096
        height = width // 2
        render_report = {}
        panorama, evidence, render_samples = _render_spherical_photos(
            working, cameras, rotations, width, height, on_progress, seam_aware=True,
            report=render_report, capture_views=capture_views,
        )
        if alignment_report.get('alignment_method') == 'consistent_overlaps':
            progress = (lambda stage: on_progress(f'Level photos: {stage}')) if on_progress else None
            render_report['level_ring_applied'] = _restore_level_ring(
                working, cameras, rotations, capture_views, panorama, evidence, progress,
            )
        from .ceiling import correct_ceiling, restore_zenith
        panorama, evidence, ceiling_report = correct_ceiling(prepared, cameras, rotations, capture_views, panorama, evidence, on_progress)
        if not ceiling_report['applied'] and capture_views and 'top' in capture_views:
            reference = restore_zenith(
                prepared, cameras, rotations, capture_views, panorama, evidence,
                render_report['exposure_gains'],
            )
            if reference is not None:
                ceiling_report = {
                    **{key: value for key, value in ceiling_report.items() if key != 'reason'},
                    'applied': True,
                    'method': 'single_overhead_photo',
                    **reference,
                    'plane_skip_reason': ceiling_report['reason'],
                }
        render_report['ceiling_alignment'] = ceiling_report
    except cv2.error as error:
        raise StitchingError('Spherical camera alignment failed. Retake overlapping images from one fixed position.') from error
    return panorama, evidence, reports, {
        **alignment_report,
        **render_report,
        'matching_report': getattr(prepared, 'matching_stats', {}),
        'working_max_dimension': 1600,
        'render_resolution': [width, height],
        'render_sample_count': render_samples,
        'render_full_sample_count': width * height * len(working),
        'focal_lengths': [round(c.focal, 2) for c in cameras],
        'horizontal_coverage_ratio': round(float(np.count_nonzero(np.any(evidence > 0, axis=0))) / width, 6),
        'coverage_report': spherical_coverage(evidence),
        'camera_estimation_ms': camera_estimation_ms,
        'rendering_ms': round((perf_counter() - render_started) * 1000, 2),
    }


def spherical_coverage(evidence):
    """Evidence-only coverage of the top/bottom 30-degree caps and middle band."""
    cap = max(1, evidence.shape[0] // 6)
    ratio = lambda region: round(float(np.count_nonzero(region)) / region.size, 6)
    return {
        'top_coverage_ratio': ratio(evidence[:cap]),
        'bottom_coverage_ratio': ratio(evidence[-cap:]),
        'around_coverage_ratio': ratio(evidence[cap:-cap]),
        'missing_ratio': round(1.0 - ratio(evidence), 6),
    }
