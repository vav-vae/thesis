"""Check long vertical edges shared by level and downward camera sweeps."""
import cv2
import numpy as np


# Fixed angular sampling independent of the final panorama resolution.
SCALE = 4096 / (2 * np.pi)


def _strip(image, camera, rotation, center):
    y, x = np.mgrid[-128:392, -384:384].astype(np.float32)
    lon, angle = x / SCALE + center, y / SCALE
    rays = np.stack([np.cos(angle) * np.sin(lon), np.sin(angle),
                     np.cos(angle) * np.cos(lon)], axis=-1)
    v = rays @ (rotation @ camera.K().T).astype(np.float32)
    xy = v[:, :, :2] / np.maximum(v[:, :, 2:], .01)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    return cv2.remap(gray, xy, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def _verticals(image, downward):
    lines = cv2.createLineSegmentDetector().detect(image)[0]
    if lines is None:
        return []
    positions = []
    for x, y, u, v in lines.reshape(-1, 4):
        if abs(y - v) < (154 if downward else 230) or abs(u - x) > .13 * abs(v - y):
            continue
        if min(y, v) > (248 if downward else 175) or max(y, v) < (390 if downward else 318):
            continue
        positions.append(round(x + (270 - y) * (u - x) / (v - y)))
    return sorted(positions)


def _match_edges(level, down):
    """Require two distinct edges, matching texture and consistent displacement."""
    lower = _verticals(down, True)
    if len(lower) < 2:
        return None
    matches = []
    for x in _verticals(level, False):
        if not 84 <= x <= 684:
            continue
        patch = level[226:314, x-34:x+34]
        if patch.std() < 5:
            continue
        # Search only the supported vertical neighbourhood. Farther peaks on
        # a straight edge are ambiguous and cannot justify moving it vertically.
        scores = cv2.matchTemplate(down[208:332, x-84:x+84], patch, cv2.TM_CCOEFF_NORMED)
        # A uniform vertical edge has many equally good vertical offsets.
        # Prefer the measured camera orientation for near ties.
        penalty = np.abs(np.arange(scores.shape[0], dtype=np.float32) - 18)[:, None] * .0001
        _, _, _, (col, row) = cv2.minMaxLoc(scores - penalty)
        score = scores[row, col]
        dx = col - 50
        if score < .92 or abs(dx) > 40:
            continue
        edge = min(lower, key=lambda p: abs(p - x - dx))
        if abs(edge - x - dx) <= 4:
            matches.append((x, edge, dx))
    if len(matches) < 2:
        return None
    x, target, offsets = map(np.asarray, zip(*matches))
    if np.ptp(x) < 5 or np.ptp(target) < 5 or np.ptp(offsets) > 5:
        return None
    return int(np.median(offsets)), int(x.min()), int(x.max())


def _shift_overlap(image, camera, rotation, offset):
    """Apply a local yaw correction, fading to identity near the floor and image edges."""
    h, w = image.shape[:2]
    k = camera.K()
    inverse = (np.linalg.inv(k).T @ rotation.T).astype(np.float32)
    forward = (rotation @ k.T).astype(np.float32)
    result = image.copy()
    for start in range(0, h, 128):
        stop = min(start + 128, h)
        y, x = np.mgrid[start:stop, :w].astype(np.float32)
        rays = np.stack((x, y, np.ones_like(y)), axis=-1) @ inverse
        a, b = rays[:, :, 0].copy(), rays[:, :, 2].copy()
        pitch = np.arctan2(rays[:, :, 1], np.hypot(a, b))
        t = np.clip((.95 - pitch) / .39, 0, 1)
        margin = np.minimum(np.minimum(x, w-1-x), np.minimum(y, h-1-y))
        shift = offset / SCALE * t*t*(3-2*t) * np.clip(margin / (.08 * w), 0, 1)
        si, co = np.sin(shift), np.cos(shift)
        rays[:, :, 0], rays[:, :, 2] = a*co+b*si, b*co-a*si
        v = rays @ forward
        xy = v[:, :, :2] / np.maximum(v[:, :, 2:], .01)
        valid = (xy[:, :, 0] >= 1) & (xy[:, :, 0] < w-2) & (xy[:, :, 1] >= 1) & (xy[:, :, 1] < h-2)
        warped = cv2.remap(image, xy, None, cv2.INTER_CUBIC)
        np.copyto(result[start:stop], warped, where=valid[..., None])
    return result


def align_rows(images, cameras, rotations, views):
    adjusted, guards = list(images), {}
    level = [i for i, view in enumerate(views) if view == 'around']
    if len(level) < 4:
        return adjusted, guards
    for j, view in enumerate(views):
        axis = rotations[j][:, 2]
        if view != 'bottom' or not .28 < axis[1] < .68:
            continue
        i = max(level, key=lambda k: rotations[k][:, 2] @ axis)
        center = np.arctan2(axis[0], axis[2])
        try:
            match = _match_edges(*(_strip(images[k], cameras[k], rotations[k], center) for k in (i, j)))
            if match is None:
                continue
            dx, left, right = match
            if abs(dx) >= 5:
                adjusted[j] = _shift_overlap(images[j], cameras[j], rotations[j], dx)
            guards[j] = (float(center + ((left + right)/2 - 384) / SCALE),
                         float((80 + (right-left)/2) / SCALE), dx)
        except cv2.error:
            # Preserve the original projection when the optional detector fails.
            continue
    return adjusted, guards
