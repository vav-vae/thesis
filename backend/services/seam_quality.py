"""Validate local seam repairs against the original, without filling gaps."""
from time import perf_counter

import cv2
import numpy as np


def _runs(labels, minimum):
    """Yield straight portions where two photographed regions meet."""
    y, x = np.nonzero((labels[1:] != labels[:-1]) & (labels[1:] >= 0) & (labels[:-1] >= 0))
    if not x.size:
        return
    breaks = np.flatnonzero((np.diff(y) != 0) | (np.diff(x) != 1)) + 1
    bounds = np.r_[0, breaks, len(x)]
    for i in np.flatnonzero(np.diff(bounds) >= minimum):
        start, end = bounds[i:i+2]
        yield int(y[start]+1), int(x[start]), int(x[end-1]+1)


def _score(patch):
    # Measure the actual cross-seam jump and any new jumps in its neighbourhood.
    mid = len(patch)//2
    diff = cv2.absdiff(patch[1:], patch[:-1]).astype(np.float32)
    return float(diff[mid-1].mean()), float(diff.mean()), float(diff.max())


def check_seams(image, owner, photos, projections, gains, *, band=(78, 126)):
    """Check the current mosaic at source transitions, never across missing data."""
    started = perf_counter()
    scale = owner.shape[1] / 4096
    radius = max(24, round(48*scale))
    top, bottom = (round(owner.shape[0]*angle/180) for angle in band)
    used = []
    changed = []
    candidates = attempted = 0
    checked = flagged = matched = accepted = 0
    initial = final = 0.
    for axis in (0, 1):
        if axis:
            labels = owner[top:bottom].T
        else:
            labels = owner[top:bottom]
        pixels = image[top:bottom].swapaxes(0, 1) if axis else image[top:bottom]
        for y, start, end in _runs(labels, radius//2):
            if y < radius or y+radius > len(labels):
                continue
            for x in range(start+min(radius, end-start)//2, end-radius//4+1, radius):
                if x < radius or x+radius > labels.shape[1]:
                    continue
                sl = np.s_[y-radius:y+radius, x-radius:x+radius]
                support = labels[sl]
                if support.min() < 0:
                    continue
                # Keep scored patches disjoint, even at intersecting seams.
                row, col = (x+top, y) if axis else (y+top, x)
                if any(abs(row-r) < 2*radius and abs(col-c) < 2*radius for r,c in used):
                    continue
                checked += 1
                patch = pixels[sl]
                center = patch[radius-1:radius+1, radius//2:-radius//2]
                jump = cv2.absdiff(center[0], center[1]).mean()
                # Discount edges already present in the neighbouring texture.
                if jump < 5:
                    continue
                strip = patch[radius-8:radius+8, radius//2:-radius//2]
                noise = np.median(cv2.absdiff(strip[1:], strip[:-1]).mean(axis=(1, 2)))
                if jump < 1.8 * noise:
                    continue
                flagged += 1
                labels_here = np.unique(support[radius-1:radius+1, radius//2:-radius//2])
                if len(labels_here) != 2:
                    continue
                if attempted >= 96:
                    continue
                attempted += 1
                sources = list(_source_patches(row, col, radius, owner.shape, axis, labels_here,
                                               photos, projections, gains))
                candidates += len(sources)
                if not sources:
                    continue
                matched += 1
                candidate, before, after = _photo_repair(patch, sources)
                if candidate is not None:
                    patch[:] = candidate
                    accepted += 1
                    used.append((row, col))
                    changed.append([row, col, round(before, 2), round(after, 2)])
                    initial += before
                    final += after
    return dict(checked=checked, flagged=flagged, matched=matched, accepted=accepted,
                source_candidates=candidates, rejected=matched-accepted,
                review_recommended=flagged > accepted, repairs=changed,
                mean_jump_before=round(initial/accepted, 3) if accepted else None,
                mean_jump_after=round(final/accepted, 3) if accepted else None,
                elapsed_ms=round((perf_counter()-started)*1000, 2))


def _source_patches(y, x, radius, shape, axis, labels, photos, projections, gains):
    """Reproject both contributors. Reject clipped or unsupported windows."""
    height, width = shape
    rows, cols = np.mgrid[-radius:radius, -radius:radius].astype(np.float32)
    yy, xx = (cols+y, rows+x) if axis else (rows+y, cols+x)
    polar = (yy+.5)*np.pi/height
    lon = ((xx+.5)*2/width-1)*np.pi
    rays = np.stack([np.sin(polar)*np.sin(lon), -np.cos(polar),
                     np.sin(polar)*np.cos(lon)], axis=-1)
    for i in labels:
        v = rays @ projections[i]
        if v[:, :, 2].min() <= 0:
            continue
        xy = v[:, :, :2]/v[:, :, 2:]
        if xy.min() < 2 or np.any(xy.max(axis=(0,1)) >= np.array(photos[i].shape[1::-1])-2):
            continue
        projected = cv2.remap(photos[i], xy, None, cv2.INTER_CUBIC)
        yield np.clip(projected*gains[i], 0, 255).astype(np.uint8)


def _photo_repair(patch, sources):
    # Test both captured views against the same unmodified surroundings.
    h, w = patch.shape[:2]
    y, x = np.indices((h,w), np.float32)
    border = np.minimum(np.minimum(y, h-1-y), np.minimum(x, w-1-x))
    fade = np.clip(border/(h*.3), 0, 1)
    weight = (fade*fade*(3-2*fade))[..., None]
    before, local, peak = _score(patch)
    best, best_score = None, before*.72
    for source in _alternatives(patch, sources):
        delta = patch.astype(np.float32)-source
        # Estimate the low-frequency exposure on each side independently.
        # Interpolate the correction instead of transferring the colour step.
        upper = np.median(delta[:h//2:3, ::3], axis=(0,1))
        lower = np.median(delta[h//2::3, ::3], axis=(0,1))
        gain = upper + (lower-upper)*np.clip((y[...,None]/h-.2)/.6, 0, 1)
        if np.max(np.abs(gain)) > 30:
            continue
        error = np.abs(delta-gain).mean(axis=2)
        if error[border <= h*.18].mean() > 9 or error.mean() > 14:
            continue
        candidate = np.clip(np.rint(patch + (gain-delta)*weight), 0, 255).astype(np.uint8)
        jump, area, maximum = _score(candidate)
        # Avoid winning by simply smoothing the scene or moving a break to
        # the patch perimeter. Protect detail running parallel to the seam.
        texture = cv2.absdiff(patch[:, 1:], patch[:, :-1]).mean()
        retained = cv2.absdiff(candidate[:, 1:], candidate[:, :-1]).mean()
        if retained < .94 * texture:
            continue
        if jump < best_score and area <= local and maximum <= peak + 2:
            best, best_score = candidate, jump
    return best, before, best_score if best is not None else before


def _registered(patch, source):
    """Estimate separate translations above and below a seam, never extrapolate."""
    h, w = patch.shape[:2]
    edge, mid = h//5, h//2
    offsets = []
    for start, end in ((edge, mid-3), (mid+3, h-edge)):
        sample = patch[start:end, edge:w-edge]
        if sample.std(axis=(0,1)).max() < 8:
            return None
        scores = cv2.matchTemplate(source[start-edge:end+edge], sample, cv2.TM_CCOEFF_NORMED)
        _, score, _, (x,y) = cv2.minMaxLoc(scores)
        if score < .88 or max(abs(x-edge), abs(y-edge)) >= edge:
            return None
        offsets.append((x-edge, y-edge))
    first, second = np.asarray(offsets, np.float32)
    if not 1 <= np.linalg.norm(first-second) < h*.18:
        return None
    y, x = np.indices((h,w), np.float32)
    ratio = np.clip((y/h-.26)/.48, 0, 1)
    taper = np.clip(np.minimum(np.minimum(x, w-1-x), np.minimum(y, h-1-y))/edge, 0, 1)
    flow = (first + (second-first)*ratio[...,None]) * taper[...,None]
    return cv2.remap(source, x+flow[...,0], y+flow[...,1], cv2.INTER_CUBIC,
                     borderMode=cv2.BORDER_REPLICATE)


def _alternatives(patch, sources):
    for source in sources:
        yield source
        aligned = _registered(patch, source)
        if aligned is not None:
            yield aligned
