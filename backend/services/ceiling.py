"""Align a shared ceiling plane from measured pixels, with a fixed reference."""
from __future__ import annotations

import heapq

import cv2
import numpy as np


def project_points(matrix, points):
    projected = np.column_stack((points, np.ones(len(points)))) @ matrix.T
    return projected[:, :2] / projected[:, 2:3]


def fit_ceiling_plane(prepared, indices, anchor, cameras=None, rotations=None, *, keypoints=None, intrinsics=None):
    """Map each supported source into the anchor photo's pixel coordinates.

    A rotation-only fit cannot describe translation against a nearby ceiling.
    Refit its verified correspondences to a shared plane. The reference photo
    stays fixed, so a complete ceiling moulding in it cannot split at a seam.
    No capture-order/label-derived camera pose is introduced.
    """
    allowed = set(indices)
    count = len(prepared.features)
    points = keypoints if keypoints is not None else {i: np.array([p.pt for p in prepared.features[i].keypoints], np.float64) for i in allowed}
    if cameras is not None:
        intrinsics = intrinsics if intrinsics is not None else {i: cameras[i].K() for i in allowed}
        inverse_intrinsics = {i: np.linalg.inv(matrix) for i, matrix in intrinsics.items()}
    graph = {i: [] for i in allowed}
    edges = []
    for report in prepared.reports:
        first, second = report['from_index'], report['to_index']
        if first not in allowed or second not in allowed:
            continue
        match = prepared.pairwise[first * count + second]
        pairs = [p for p, valid in zip(match.getMatches(), match.getInliers()) if valid]
        if len(pairs) < 12:
            continue
        source = points[first][[p.queryIdx for p in pairs]]
        target = points[second][[p.trainIdx for p in pairs]]
        if cameras is not None and rotations is not None:
            # Exclude wall/floor features from the ceiling-plane estimate.
            rays = np.column_stack((source, np.ones(len(source)))) @ inverse_intrinsics[first].T @ rotations[first].T
            keep = -rays[:, 1] / np.linalg.norm(rays, axis=1) > np.cos(np.deg2rad(66))
            source, target = source[keep], target[keep]
        if len(source) < 12:
            continue
        matrix, mask = cv2.findHomography(source, target, cv2.USAC_MAGSAC, 2.5, maxIters=3000, confidence=.999)
        if matrix is None or mask is None or not np.isfinite(matrix).all():
            continue
        keep = mask.ravel() > 0
        if np.count_nonzero(keep) < 12 or np.mean(keep) < .6:
            continue
        source, target = source[keep], target[keep]
        residual = float(np.median(np.linalg.norm(project_points(matrix, source) - target, axis=1)))
        if residual > 2 or np.linalg.det(matrix) <= 0:
            continue
        if cameras is not None and rotations is not None:
            rotation_fit = intrinsics[second] @ rotations[second].T @ rotations[first] @ inverse_intrinsics[first]
            drift = np.median(np.linalg.norm(project_points(rotation_fit, source) - target, axis=1))
            if drift > .04 * max(prepared.features[second].img_size):
                continue
        try:
            inverse = np.linalg.inv(matrix)
        except np.linalg.LinAlgError:
            continue
        cost = (1 + residual) / np.sqrt(len(source))
        # At a known node, the matrix maps a neighbouring source INTO it.
        graph[second].append((first, matrix, cost))
        graph[first].append((second, inverse, cost))
        edges.append((first, second, source, target))
    def tree(jitter):
        transforms = {anchor: np.eye(3)}
        distances = {anchor: 0.}
        queue = [(0., anchor)]
        while queue:
            distance, current = heapq.heappop(queue)
            if distance != distances[current]:
                continue
            for neighbour, matrix, cost in graph[current]:
                candidate = distance + cost * jitter[positions[current], positions[neighbour]]
                if candidate >= distances.get(neighbour, np.inf):
                    continue
                composed = transforms[current] @ matrix
                if not np.isfinite(composed).all() or abs(composed[2, 2]) < 1e-8:
                    continue
                transforms[neighbour] = composed / composed[2, 2]
                distances[neighbour] = candidate
                heapq.heappush(queue, (candidate, neighbour))
        return transforms

    # Repeated rectangular trims can produce individually convincing false
    # edges. Select the graph solution with the strongest independent cycle
    # agreement, rather than trusting one greedy spanning tree.
    random = np.random.default_rng(42)
    positions = {index: position for position, index in enumerate(sorted(allowed))}
    best_score, transforms, consistent, connected = None, {}, [], set()
    homogeneous_sources = {(i, j): np.column_stack((source, np.ones(len(source)))) for i, j, source, _ in edges}
    for trial in range(192):
        jitter = np.ones((len(allowed), len(allowed))) if trial == 0 else np.exp(random.normal(0, 1.2, (len(allowed), len(allowed))))
        candidate = tree(jitter)
        inverse_candidate = {i: np.linalg.inv(matrix) for i, matrix in candidate.items()}
        accepted = []
        for first, second, source, target in edges:
            if first not in candidate or second not in candidate:
                continue
            projected = homogeneous_sources[first, second] @ (inverse_candidate[second] @ candidate[first]).T
            predicted = projected[:, :2] / projected[:, 2:3]
            error = float(np.median(np.linalg.norm(predicted - target, axis=1)))
            if error <= 5:
                accepted.append((first, second, error, len(source)))
        core = {anchor}
        while True:
            reached = core | {j for i, j, _, _ in accepted if i in core} | {i for i, j, _, _ in accepted if j in core}
            if reached == core:
                break
            core = reached
        # Count only independent cycle support. A high-count false match
        # must not beat a larger, more consistently aligned ceiling region.
        while True:
            degree = {i: sum(1 for a, b, _, _ in accepted if a in core and b in core and i in (a, b)) for i in core}
            remove = {i for i in core if i != anchor and degree[i] < 2}
            if not remove:
                break
            core -= remove
        supported = [edge for edge in accepted if edge[0] in core and edge[1] in core]
        residuals = [edge[2] for edge in supported]
        score = (len(core), len(supported), -float(np.median(residuals)) if residuals else -np.inf)
        if best_score is None or score > best_score:
            best_score, transforms, consistent, connected = score, candidate, supported, core
    transforms = {i: matrix for i, matrix in transforms.items() if i in connected}
    errors = [error for i, j, error, _ in consistent if i in connected and j in connected]
    quality = {
        'anchor_index': anchor, 'source_indices': sorted(transforms),
        'median_residual_px': round(float(np.median(errors)), 3) if errors else None,
        'p90_residual_px': round(float(np.percentile(errors, 90)), 3) if errors else None,
        'verified_pairs': len(errors), 'rejected_pairs': len(edges) - len(errors),
    }
    quality['valid'] = len(transforms) >= 3 and len(errors) >= len(transforms) and quality['median_residual_px'] <= 3 and quality['p90_residual_px'] <= 8
    return transforms, quality


def _zenith_seam(rot, intrinsic, photo, panorama, evidence, polar, longitude):
    """Find a join with the overhead photo in a perspective view of the pole."""
    size = 608
    focal = size / (2 * np.tan(np.deg2rad(104) / 2))
    axis = ((np.arange(size, dtype=np.float32) + .5 - size / 2) / focal).astype(np.float32)
    xx, yy = np.meshgrid(axis, axis)
    radius = np.hypot(xx, yy)
    angle = np.arctan(radius)
    rays = np.stack((xx, -np.ones_like(xx), yy), axis=-1) @ rot @ intrinsic.T
    front = rays[..., 2] > 1e-6
    depth = np.where(front, rays[..., 2], 1)
    mx, my = (rays[..., k] / depth for k in (0, 1))
    photo_height, photo_width = photo.shape[:2]
    interior = (front & (mx >= 2) & (mx <= photo_width - 3)
                & (my >= 2) & (my <= photo_height - 3) & (angle < np.deg2rad(52)))
    if not np.any(interior):
        return None
    reference = cv2.remap(photo, mx, my, cv2.INTER_LINEAR)

    height, width = evidence.shape
    map_x = ((np.arctan2(xx, yy) / np.pi + 1) * width / 2 - .5).astype(np.float32)
    map_y = (angle * (height / np.pi) - .5).clip(0).astype(np.float32)
    original = cv2.remap(panorama, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    original_valid = cv2.remap(evidence, map_x, map_y, cv2.INTER_NEAREST, borderMode=cv2.BORDER_WRAP) > 0
    original_valid &= ~(interior & (angle < np.deg2rad(10)))
    masks = [cv2.UMat(mask.astype(np.uint8) * 255) for mask in (original_valid, interior)]
    finder = cv2.detail_GraphCutSeamFinder('COST_COLOR')
    output = finder.find([original.astype(np.float32), reference.astype(np.float32)], [(0, 0)] * 2, masks)
    selected = (masks if output is None else output)[1]
    selected = (selected.get() if hasattr(selected, 'get') else selected) > 0
    if not np.any(selected):
        return None
    inside = cv2.distanceTransform(selected.astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_5)
    outside = cv2.distanceTransform((~selected).astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_5)
    photo_edge = cv2.distanceTransform(interior.astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_5)
    alpha = np.clip(.5 + (inside - outside) / 8, 0, 1) * np.minimum(photo_edge / 6, 1)
    map_x = (np.tan(polar) * np.sin(longitude) * focal + size / 2 - .5).astype(np.float32)
    map_y = (np.tan(polar) * np.cos(longitude) * focal + size / 2 - .5).astype(np.float32)
    return cv2.remap(alpha, map_x, map_y, cv2.INTER_LINEAR)


def restore_zenith(prepared, cameras, rotations, capture_views, panorama, evidence, exposure_gains):
    """Use one measured overhead photo across the pole when it covers a full cap."""
    from .spherical import _exposure_lookup

    candidates = [i for i, view in enumerate(capture_views or [])
                  if view == 'top' and -rotations[i][1, 2] >= .85]
    candidates.sort(key=lambda i: rotations[i][1, 2])
    if not candidates:
        return None

    height, width = evidence.shape
    polar = (np.arange(height, dtype=np.float32) + .5) * (180 / height)
    polar = polar[polar < 52, None]
    required = polar[:, 0] < 18
    if not np.any(required):
        return None
    polar = np.deg2rad(polar)
    longitude = ((np.arange(width, dtype=np.float32) + .5) / width * 2 - 1) * np.pi
    sin_polar = np.sin(polar)
    world = np.stack(np.broadcast_arrays(
        sin_polar * np.sin(longitude),
        -np.cos(polar),
        sin_polar * np.cos(longitude),
    ), axis=-1)

    for index in candidates:
        image = prepared.working[index]
        rotation, intrinsic = rotations[index], cameras[index].K().astype(np.float32)
        rays = world @ rotation @ intrinsic.T
        front = rays[..., 2] > 1e-6
        depth = np.where(front, rays[..., 2], 1)
        map_x = rays[..., 0] / depth
        map_y = rays[..., 1] / depth
        image_height, image_width = image.shape[:2]
        margin = .03 * min(image_height, image_width)
        interior = (front & (map_x >= margin) & (map_x <= image_width - 1 - margin)
                    & (map_y >= margin) & (map_y <= image_height - 1 - margin))
        if not interior[required].all():
            continue

        image = cv2.LUT(image, _exposure_lookup(exposure_gains[index]))
        try:
            blend = _zenith_seam(rotation, intrinsic, image, panorama, evidence, polar, longitude)
        except cv2.error:
            blend = None
        valid = front & (map_x >= 0) & (map_x <= image_width - 1) & (map_y >= 0) & (map_y <= image_height - 1)
        adaptive = blend is not None
        if not adaptive:
            # Keep the original pole correction when a seam cannot be fit.
            blend = np.clip((18 - np.rad2deg(polar[required])) / 8, 0, 1)
            blend = blend ** 2 * (3 - 2 * blend)
            valid = valid[required]
        else:
            blend[~valid] = 0
        count = len(valid)
        covered = evidence[:count]
        missing = valid & (covered == 0)
        blend = np.where(missing, 1, blend)[..., None]
        for start in range(0, count, 128):
            rows = slice(start, min(start + 128, count))
            cap = cv2.remap(image, map_x[rows], map_y[rows], cv2.INTER_LINEAR)
            weight = blend[rows]
            target = panorama[rows]
            if adaptive:
                # A nearby blade can move across the ceiling between photos.
                # Protect the direct overhead core, then retain the main
                # stitch wherever blending would show both positions.
                difference = np.max(np.abs(cap.astype(np.int16) - target), axis=-1)
                disagreement = np.clip((difference.astype(np.float32) - 8) / 24, 0, 1)
                outside_core = np.clip((np.rad2deg(polar[rows]) - 10) / 6, 0, 1)
                disagreement *= outside_core
                disagreement[missing[rows]] = 0
                weight = weight * (1 - disagreement[..., None])
            panorama[rows] = np.rint(cap * weight + target * (1 - weight)).astype(np.uint8)
        covered[valid] = 255
        return {'reference_index': index, 'polar_limit_degrees': 52 if adaptive else 18}
    return None


def _detail_alpha(base, layer, alpha):
    """Favor a coherent, sharp edge when two projected edges disagree."""
    a, b = (cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) for image in (base, layer))
    # Remove broad lighting differences before comparing local texture.
    def detail(gray):
        return cv2.subtract(gray, cv2.GaussianBlur(gray, (7, 7), 0), dtype=cv2.CV_32F)

    da, db = detail(a), detail(b)
    def local(values):
        return cv2.boxFilter(np.abs(values), -1, (15, 15))

    disagreement = np.clip((local(da - db) - 2) / 6, 0, 1)
    strength_a, strength_b = local(da), local(db)
    preference = (strength_b - strength_a) / (strength_a + strength_b + 4)
    # Keep the original fade near both endpoints. Narrow its middle only
    # where parallax or focus differences would leave a double contour.
    lead = alpha + .22 * preference * (4 * alpha * (1 - alpha))
    narrow = np.clip((lead - .38) / .24, 0, 1)
    return alpha + disagreement * (narrow - alpha)


def _align_transition(base, layer, shared, fade):
    """Correct small parallax shifts only in supported transition bands."""
    height, width = shared.shape
    active = np.flatnonzero((fade > 0) & (fade < 1))
    if width < 1024 or not len(active):
        return layer
    output = layer.copy()
    for band in np.split(active, np.flatnonzero(np.diff(active) > 1) + 1):
        rows = slice(max(0, band[0] - 32), min(height, band[-1] + 33))
        if rows.stop - rows.start < 64:
            continue
        def wrap(image):
            return cv2.copyMakeBorder(image[rows], 0, 0, 64, 64, cv2.BORDER_WRAP)

        target, source = (cv2.cvtColor(wrap(im), cv2.COLOR_BGR2GRAY) for im in (base, layer))
        try:
            flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(target, source, None)
        except cv2.error:
            # Local refinement is optional. Keep the verified projection.
            continue
        if not np.isfinite(flow).all():
            continue
        flow = cv2.GaussianBlur(flow, (0, 0), 4)
        y, x = np.indices(source.shape, dtype=np.float32)
        def warp(image, displacement):
            return cv2.remap(image, x + displacement[..., 0], y + displacement[..., 1],
                             cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)

        def error(image):
            return cv2.blur(cv2.absdiff(target, image), (21, 21)).astype(np.float32)

        gain = error(source) - error(warp(source, flow))
        confidence = cv2.GaussianBlur(np.clip(gain / 5, 0, 1), (0, 0), 6)
        confidence *= np.clip((32 - np.linalg.norm(flow, axis=2)) / 8, 0, 1)
        confidence *= cv2.erode(wrap(shared.astype(np.uint8)), np.ones((67, 67), np.uint8))
        # Ease back to the original layer before leaving the overlap.
        confidence *= np.clip((1 - fade[rows, None]) * 2, 0, 1)
        displacement = flow * confidence[..., None]
        sample_y = y + displacement[..., 1]
        displacement[(sample_y < 1) | (sample_y >= len(source) - 2)] = 0
        output[rows] = warp(wrap(layer), displacement)[:, 64:-64]
    return output


def _feather_layer(panorama, evidence, layer, layer_evidence, angular_weight, edge_degrees):
    """Composite photographed pixels without a hard cut at a source boundary."""
    bottom = len(angular_weight)
    support = layer_evidence[:bottom] > 0
    feather_px = max(1, int(np.ceil(evidence.shape[0] * edge_degrees / 180)))
    wrapped = cv2.copyMakeBorder(support.astype(np.uint8), 0, 0, feather_px, feather_px, cv2.BORDER_WRAP)
    bounded = cv2.copyMakeBorder(wrapped, 0, 1, 0, 0, cv2.BORDER_CONSTANT)
    distance = cv2.distanceTransform(bounded, cv2.DIST_L2, cv2.DIST_MASK_5)[:-1, feather_px:-feather_px]
    edge_weight = np.minimum(distance / feather_px, 1)
    alpha = angular_weight[:, None] * edge_weight ** 2 * (3 - 2 * edge_weight)
    alpha[support & (evidence[:bottom] == 0)] = 1
    layer = _align_transition(panorama[:bottom], layer[:bottom],
                              support & (evidence[:bottom] > 0), angular_weight)
    for start in range(0, bottom, 128):
        rows = slice(start, min(start + 128, bottom))
        weight = alpha[rows]
        tail = panorama[rows][-10:].copy()
        if np.any((weight > 0) & (weight < 1)):
            # Radius 3 for the high pass plus 7 for the local statistic.
            lo, hi = max(0, start - 10), min(bottom, rows.stop + 10)
            span = slice(lo, hi)
            patch = panorama[span].copy()
            if start:
                patch[:10] = previous
            refined = _detail_alpha(*(
                cv2.copyMakeBorder(part, 0, 0, 10, 10, cv2.BORDER_WRAP)
                for part in (patch, layer[span], alpha[span])
            ))
            weight = refined[start - lo:rows.stop - lo, 10:-10]
        previous = tail
        weight = weight[..., None]
        panorama[rows] = np.rint(layer[rows] * weight + panorama[rows] * (1 - weight)).astype(np.uint8)
    np.maximum(evidence[:bottom], layer_evidence[:bottom], out=evidence[:bottom])


def _feather_upper_wall_ring(prepared, cameras, rotations, capture_views, panorama, evidence, progress, report=None):
    """Prefer the middle of the pitched sweep at the ceiling-to-wall joint."""
    from .spherical import _render_spherical_photos

    bridge = [i for i, view in enumerate(capture_views)
              if view == 'top' and .28 <= -rotations[i][1, 2] < .65]
    if len(bridge) < 4:
        return False
    height, width = evidence.shape
    ring, ring_evidence, _ = _render_spherical_photos(
        [prepared.working[i] for i in bridge], [cameras[i] for i in bridge],
        [rotations[i] for i in bridge], width, height, seam_aware=True, polar_limit=78,
        on_progress=progress, upper_wall=True, report=report,
    )
    # A partial sweep would paste isolated photo shapes across the ceiling.
    # Only use it when coverage is continuous around the widest part of the ring.
    start, stop = round(height * 46 / 180), round(height * 68 / 180)
    band = ring_evidence[start:stop] > 0
    if not band.size or np.min(np.mean(band, axis=0)) < .95:
        return False
    bottom = int(np.ceil(height * 78 / 180))
    polar = (np.arange(bottom, dtype=np.float32) + .5) * (180 / height)
    inner = np.clip((polar - 34) / (46 - 34), 0, 1)
    outer = np.clip((78 - polar) / (78 - 68), 0, 1)
    weight = inner ** 2 * (3 - 2 * inner) * outer ** 2 * (3 - 2 * outer)
    from .boundaries import align_upper_frames
    shared = (ring_evidence[:bottom] > 0) & (evidence[:bottom] > 0)
    align_upper_frames(panorama[:bottom], ring[:bottom], shared)
    _feather_layer(panorama, evidence, ring, ring_evidence, weight, edge_degrees=5)
    return True


def correct_ceiling(prepared, cameras, rotations, capture_views, panorama, evidence, on_progress=None):
    """Replace only the supported zenith cap using a verified ceiling plane."""
    indices = [i for i, view in enumerate(capture_views or [])
               if view == 'top' and -rotations[i][1, 2] >= .65]
    skipped = {'applied': False}
    if len(indices) < 3:
        return panorama, evidence, {**skipped, 'reason': 'Insufficient overhead views'}
    anchor = max(indices, key=lambda i: -rotations[i][1, 2])
    if -rotations[anchor][1, 2] < .85:
        return panorama, evidence, {**skipped, 'reason': 'No measured overhead reference'}
    if on_progress:
        on_progress('Aligning ceiling details to the overhead reference')
    # OpenCV's keypoints property copies its whole native vector. Convert
    # once per photo, never once for each matched point in each report.
    points = {i: np.array([p.pt for p in prepared.features[i].keypoints], np.float64) for i in indices}
    intrinsics = {i: cameras[i].K() for i in indices}
    transforms, quality = fit_ceiling_plane(prepared, indices, anchor, cameras, rotations, keypoints=points, intrinsics=intrinsics)
    if not quality['valid']:
        return panorama, evidence, {**quality, **skipped, 'reason': 'Ceiling matches do not form a consistent plane'}
    # This is a local correction for parallax, not a replacement of an already
    # accurate rotation fit or a claim that every roof/sky is a flat surface.
    residuals = []
    count = len(prepared.features)
    for report in prepared.reports:
        i, j = report['from_index'], report['to_index']
        if i not in transforms or j not in transforms:
            continue
        match = prepared.pairwise[i * count + j]
        pairs = [p for p, valid in zip(match.getMatches(), match.getInliers()) if valid]
        source = points[i][[p.queryIdx for p in pairs]]
        target = points[j][[p.trainIdx for p in pairs]]
        if not len(source):
            continue
        matrix = intrinsics[j] @ rotations[j].T @ rotations[i] @ np.linalg.inv(intrinsics[i])
        residuals.append(float(np.median(np.linalg.norm(project_points(matrix, source) - target, axis=1))))
    rotation_error = float(np.median(residuals)) if residuals else 0.
    quality['rotation_residual_px'] = round(rotation_error, 3)
    if rotation_error <= 2 or quality['median_residual_px'] >= .75 * rotation_error:
        return panorama, evidence, {**quality, **skipped, 'reason': 'Rotation fit already agrees with the ceiling'}
    from .spherical import _render_spherical_photos
    selected = sorted(transforms)
    # A homography maps each source onto the reference plane. Combine its
    # inverse with the reference's MEASURED orientation to sample the sphere.
    projections = [
        (np.linalg.inv(intrinsics[i]) @ np.linalg.inv(transforms[i])
         @ intrinsics[anchor] @ rotations[anchor].T).T.astype(np.float32)
        for i in selected
    ]
    progress = (lambda stage: on_progress(f'Ceiling: {stage}')) if on_progress else None
    cap, cap_evidence, _ = _render_spherical_photos(
        [prepared.working[i] for i in selected], [cameras[i] for i in selected], projections,
        panorama.shape[1], panorama.shape[0], seam_aware=True, polar_limit=66, on_progress=progress,
        seam_mode="center", reference_index=selected.index(anchor),
    )
    # Require coverage across the fully replaced core. The transition ring
    # can keep the original stitch where the verified plane has no evidence.
    height = evidence.shape[0]
    core_degrees = 28
    core_bottom = max(1, round(height * core_degrees / 180))
    original_core = evidence[:core_bottom] > 0
    supported_core = (cap_evidence[:core_bottom] > 0) & original_core
    ratio = np.count_nonzero(supported_core) / max(1, np.count_nonzero(original_core))
    quality['cap_coverage_ratio'] = round(float(ratio), 4)
    if ratio < .95:
        return panorama, evidence, {**quality, **skipped, 'reason': 'Reference plane lacks ceiling coverage'}
    # The plane is fitted to the ceiling. End its blend before the wider
    # search limit, where it can project recessed trim and walls onto the
    # wrong surface. Fade at actual coverage edges as well, since the
    # verified photos can stop short of the angular limit at any longitude.
    bottom = int(np.ceil(height * 66 / 180))
    polar = (np.arange(bottom, dtype=np.float32) + .5) * (180 / height)
    angular_weight = np.clip((42 - polar) / (42 - core_degrees), 0, 1)
    result = panorama.copy()
    combined = evidence.copy()
    _feather_layer(result, combined, cap, cap_evidence,
                   angular_weight ** 2 * (3 - 2 * angular_weight), edge_degrees=8)
    del cap, cap_evidence
    ring_report = {}
    bridge_applied = _feather_upper_wall_ring(
        prepared, cameras, rotations, capture_views, result, combined, progress, ring_report,
    )
    return result, combined, {
        **quality, 'applied': True, 'method': 'verified_ceiling_plane',
        'polar_limit_degrees': 66, 'cap_coverage_limit_degrees': core_degrees,
        'overlap_blend_limit_degrees': 42,
        'upper_wall_ring_applied': bridge_applied,
        'upper_wall_seam_quality': ring_report.get('seam_quality') if bridge_applied else None,
    }
