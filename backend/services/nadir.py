"""Conservative nadir repair for guided captures on light, plain tiled floors."""
import cv2
import numpy as np


def _tile_lines(gray, foreground, x, y, radius, contrast=7):
    # Look for narrow grout lines in exposed floor, not edges of the subject.
    ridges = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, np.ones((5, 5), np.uint8))
    clear = cv2.dilate(foreground, np.ones((17, 17), np.uint8)) == 0
    points = (ridges > contrast) & clear & (radius < 260)
    if not 400 < points.sum() < 15000:
        return None
    lines = cv2.HoughLines(points.astype(np.uint8), 1, np.pi / 720, 60)
    if lines is None:
        return None
    # Require two perpendicular families with parallel lines on either side.
    axes = []
    for _, angle in lines[:60, 0]:
        if axes and abs(np.cos(angle - axes[0][0])) > .07:
            continue
        distance = x * np.cos(angle) + y * np.sin(angle)
        votes = np.bincount(np.rint(distance[points]).astype(int) + 300, minlength=601)
        peaks = []
        for lo, hi in [(-190, -85), (-45, 45), (85, 190)]:
            peak = lo + int(votes[300+lo:300+hi].argmax())
            if votes[300+peak] < 34:
                break
            peaks.append(peak)
        if len(peaks) == 3 and abs(peaks[0] + peaks[2] - 2 * peaks[1]) < 32:
            axes.append((angle, peaks))
            if len(axes) == 2:
                return axes
    return None


def _downward_obstruction(photo, floor):
    """Corroborate an occlusion without projecting an unaligned photo."""
    if photo is None:
        return False
    sample = cv2.resize(photo, (160, 120), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(sample, cv2.COLOR_BGR2GRAY)
    chroma = np.ptp(sample, axis=2)
    # Require a matching neutral floor on one side and a dark, colored
    # obstruction extending from the opposite edge towards the lens.
    for intensity, color in ((gray, chroma), (gray[::-1], chroma[::-1])):
        plain = (np.abs(intensity[:50].astype(float) - floor) < 30) & (color[:50] < 35)
        garment = (color[70:] > 42) & (intensity[70:] < floor - 35)
        if plain.mean() > .75 and garment.mean() > .10 and garment[-10:].mean() > .20:
            return True
    return False


def _repair_patch(image, x, y, missing, downward, threshold):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    radius = np.hypot(x, y)
    ring = (radius > 125) & (radius < 230)
    floor = np.median(gray[ring])
    if floor < 120 or np.median(np.abs(gray[ring] - floor)) > 18:
        return None
    central_gap = missing[300, 300] and np.count_nonzero(missing) > 2500
    confirmed = central_gap and _downward_obstruction(downward, floor)
    dark = (gray < floor - threshold).astype(np.uint8)
    if confirmed:
        dark[missing & (radius < 120)] = 1
    foreground = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    _, labels, stats, _ = cv2.connectedComponentsWithStats(foreground)
    label = labels[300, 300]
    if not label or not 7000 < stats[label, cv2.CC_STAT_AREA] < 48000:
        return None
    subject = labels == label
    if radius[subject].max() > 255:
        return None
    # A colored central obstruction plus a long low-chroma cast shadow.
    # Don't paint over a simple dark mat or a blank/missing floor.
    chroma = np.ptp(image, axis=2)
    if not confirmed and np.count_nonzero(subject & ~missing & (radius < 110) & (chroma > 42)) < 700:
        return None
    shadow = subject & ~missing & (radius > 130)
    if shadow.sum() < 2500 or np.median(chroma[shadow]) > 32:
        return None
    axes = _tile_lines(gray, foreground, x, y, radius)
    if not axes:
        # Camera JPEG encoding can weaken fine grout. Retain the same
        # orthogonal grid and spacing checks at alternate contrast levels.
        for contrast in (5, 10):
            axes = _tile_lines(gray, foreground, x, y, radius, contrast)
            if axes:
                break
        if not axes:
            return None
    dist = cv2.distanceTransform((~subject).astype(np.uint8), cv2.DIST_L2, 5)
    # Estimate the slowly varying illumination from unoccluded neighboring tiles.
    clear = ~missing & (dist > 28) & (radius < 270) & (np.abs(gray - floor) < 29) & (chroma < 34)
    if clear.sum() < 70000:
        return None
    def smooth(field):
        small = cv2.resize(field.astype(np.float32), (75, 75), interpolation=cv2.INTER_AREA)
        return cv2.resize(cv2.GaussianBlur(small, (0, 0), 7), (600, 600), interpolation=cv2.INTER_CUBIC)
    color = smooth(image * clear[..., None]) / np.maximum(smooth(clear)[..., None], .001)
    # Reuse only fine grain from a clean floor sample, never copy nearby objects.
    grain = gray.astype(np.float32) - cv2.GaussianBlur(gray, (7, 7), 1.5)
    support = cv2.boxFilter(clear.astype(np.float32), -1, (64, 64), borderType=cv2.BORDER_CONSTANT)
    _, quality, _, (cx, cy) = cv2.minMaxLoc(support)
    if quality < .9:
        return None
    sample = grain[cy-32:cy+32, cx-32:cx+32].clip(-5, 5)
    color += np.tile(sample, (10, 10))[:600, :600, None]
    for angle, peaks in axes:
        position = x * np.cos(angle) + y * np.sin(angle)
        for peak in peaks:
            color -= (19 * np.maximum(0, 1 - np.abs(position - peak) / 1.25))[..., None]
    alpha = np.clip((40 - dist) / 26, 0, 1)
    # Protect unrelated objects such as power cords near the shadow.
    alpha[(dark > 0) & (dist > 12)] = 0
    return color, alpha


def repair_nadir(panorama, evidence, generated, *, downward=None, filled=None):
    """Work in a 90-degree downward view. Only commit a supported, masked repair."""
    h, w = evidence.shape
    if h < 1024 or w != 2 * h:
        return False
    y, x = np.mgrid[-300:300, -300:300].astype(np.float32)
    u = ((.5 + np.arctan2(x, -y) / (2 * np.pi)) % 1) * w - .5
    v = h - .5 - np.arctan(np.hypot(x, y) / 300) * (h / np.pi)
    # Wrap longitude only. The pole must never sample the ceiling.
    np.minimum(v, h - 1, out=v)
    patch = cv2.remap(panorama, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    missing = cv2.remap(evidence, u, v, cv2.INTER_NEAREST, borderMode=cv2.BORDER_WRAP) == 0
    # Exposure and resampling can join the cast shadow to nearby furniture.
    # Retry with a tighter threshold before giving up on the subject.
    for threshold in (33, 40, 48, 27):
        repair = _repair_patch(patch, x, y, missing, downward, threshold)
        if repair is not None:
            break
    if repair is None:
        return False
    color, alpha = repair
    rows = h // 4
    angle = ((np.arange(w, dtype=np.float32) + .5) / w - .5) * (2 * np.pi)
    radius = 300 * np.tan((np.arange(rows, 0, -1, dtype=np.float32)[:, None] - .5) * (np.pi / h))
    mx, my = 300 + radius * np.sin(angle), 300 - radius * np.cos(angle)
    opacity = cv2.remap(alpha, mx, my, cv2.INTER_LINEAR)
    changed = opacity > 0
    unsupported = (evidence[-rows:] == 0) & changed
    if filled is not None:
        # An already disclosed gap fill is not a reason to veto the repair.
        unsupported &= filled[-rows:] == 0
    if unsupported.any():
        # Only complete a bounded central hole corroborated by an excluded
        # downward shot. Never extend a repair into a wider uncaptured area.
        floor = np.median(cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)[125:475, 125:475])
        if (not missing[300, 300] or not _downward_obstruction(downward, floor)
                or np.any(unsupported & (radius > 120)) or np.any(opacity[unsupported] < .99)):
            return False
    target = panorama[-rows:]
    replacement = cv2.remap(color, mx, my, cv2.INTER_LINEAR)
    target[changed] = np.clip(target[changed] + (replacement[changed] - target[changed]) * opacity[changed, None], 0, 255)
    generated[-rows:][changed] = 255
    return True
