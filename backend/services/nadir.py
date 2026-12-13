"""Conservative nadir repair for guided captures on light, plain tiled floors."""
import cv2
import numpy as np


def _tile_lines(gray, foreground, x, y, radius):
    # Look for narrow grout lines in exposed floor, not edges of the subject.
    ridges = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, np.ones((5, 5), np.uint8))
    clear = cv2.dilate(foreground, np.ones((17, 17), np.uint8)) == 0
    points = (ridges > 7) & clear & (radius < 260)
    if not 400 < points.sum() < 15000:
        return None
    lines = cv2.HoughLines(points.astype(np.uint8), 1, np.pi / 720, 60)
    if lines is None:
        return None
    # Require two perpendicular families with parallel lines on either side.
    axes = []
    for _, angle in lines[:30, 0]:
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


def _repair_patch(image, x, y):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    radius = np.hypot(x, y)
    ring = (radius > 125) & (radius < 230)
    floor = np.median(gray[ring])
    if floor < 120 or np.median(np.abs(gray[ring] - floor)) > 18:
        return None
    dark = (gray < floor - 33).astype(np.uint8)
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
    if np.count_nonzero(subject & (radius < 110) & (chroma > 42)) < 700:
        return None
    shadow = subject & (radius > 130)
    if shadow.sum() < 2500 or np.median(chroma[shadow]) > 32:
        return None
    axes = _tile_lines(gray, foreground, x, y, radius)
    if not axes:
        return None
    dist = cv2.distanceTransform((~subject).astype(np.uint8), cv2.DIST_L2, 5)
    # Estimate the slowly varying illumination from unoccluded neighboring tiles.
    clear = (dist > 28) & (radius < 270) & (np.abs(gray - floor) < 29) & (chroma < 34)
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


def repair_nadir(panorama, evidence, generated):
    """Work in a 90-degree downward view. Only commit a supported, masked repair."""
    h, w = evidence.shape
    if h < 1024 or w != 2 * h:
        return False
    y, x = np.mgrid[-300:300, -300:300].astype(np.float32)
    u = ((.5 + np.arctan2(x, -y) / (2 * np.pi)) % 1) * w - .5
    v = h - .5 - np.arctan(np.hypot(x, y) / 300) * (h / np.pi)
    patch = cv2.remap(panorama, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    repair = _repair_patch(patch, x, y)
    if repair is None:
        return False
    color, alpha = repair
    rows = h // 4
    angle = ((np.arange(w, dtype=np.float32) + .5) / w - .5) * (2 * np.pi)
    radius = 300 * np.tan((np.arange(rows, 0, -1, dtype=np.float32)[:, None] - .5) * (np.pi / h))
    mx, my = 300 + radius * np.sin(angle), 300 - radius * np.cos(angle)
    opacity = cv2.remap(alpha, mx, my, cv2.INTER_LINEAR)
    changed = opacity > 0
    if np.any(evidence[-rows:][changed] == 0):
        return False
    target = panorama[-rows:]
    replacement = cv2.remap(color, mx, my, cv2.INTER_LINEAR)
    target[changed] = np.clip(target[changed] + (replacement[changed] - target[changed]) * opacity[changed, None], 0, 255)
    generated[-rows:][changed] = 255
    return True
