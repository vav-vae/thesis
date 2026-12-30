"""Local corrections at verified photo boundaries in guided indoor panoramas."""
import cv2
import numpy as np


def align_upper_frames(base, ring, shared):
    """Use two independent, well-separated vertical profiles to register a frame."""
    h, w = shared.shape
    if w < 1024:
        return ring
    scale = w / 4096
    radius, search, step = (round(k * scale) for k in (40, 48, 16))
    rows = slice(h - round(78 * scale), h - round(8 * scale))
    gray, tilted = (cv2.cvtColor(img[rows], cv2.COLOR_BGR2GRAY) for img in (base, ring))
    hits = []
    for x in range(radius + search, w - radius - search, step):
        lo, hi = x - radius, x + radius
        patch = gray[:, lo:hi]
        if not shared[rows, lo-search:hi+search].all() or patch.std() < 12:
            continue
        # A vertical boundary has a consistent horizontal profile across rows.
        if patch.mean(axis=0).std() < .8 * patch.std():
            continue
        scores = cv2.matchTemplate(tilted[:, lo-search:hi+search], patch, cv2.TM_CCOEFF_NORMED)[0]
        dx = int(scores.argmax()) - search
        if scores.max() >= .92 and 10*scale < abs(dx) < search:
            hits.append((x, dx))
    groups = []
    for x, dx in hits:
        if not groups or x - groups[-1][-1][0] > 2*step:
            groups.append([])
        groups[-1].append((x, dx))
    anchors = [(int(np.mean(xs)), float(np.median(ds))) for g in groups if len(g) >= 2
               for xs, ds in [zip(*g)] if np.ptp(ds) <= 4*scale]
    for (left, a), (right, b) in zip(anchors, anchors[1:]):
        if not 140*scale < right-left < 480*scale or abs(a-b) > 14*scale or a*b <= 0:
            continue
        pad = round(140*scale)
        x0, x1 = max(0, left-pad), min(w, right+pad)
        y0 = h-round(240*scale)
        if not shared[y0:h-1, x0:x1].all():
            continue
        y, x = np.mgrid[y0:h-1, x0:x1].astype(np.float32)
        fade = np.clip((y-y0)/(100*scale), 0, 1)
        shift = np.interp(x, [x0, left-radius, right+radius, x1-1], [0, a, b, 0])
        mx = x + shift.astype(np.float32) * fade**2 * (3-2*fade)
        ring[y0:h-1, x0:x1] = cv2.remap(ring, mx, y, cv2.INTER_CUBIC)
    return ring


def soften_flat_seams(image, owner):
    """Suppress isolated colour spikes along a seam on an otherwise flat surface."""
    h, w = owner.shape
    # Work in strips to limit temporary storage. Read the original halo before
    # writing the centre, including around the horizontal panorama boundary.
    for start in range(0, h, 192):
        stop = min(start + 192, h)
        lo, hi = max(0, start-12), min(h, stop+12)
        labels = cv2.copyMakeBorder(owner[lo:hi], 0, 0, 12, 12, cv2.BORDER_WRAP)
        kernel = np.ones((5, 5), np.uint8)
        low = cv2.erode(labels, kernel)
        seam = (low >= 0) & (low != cv2.dilate(labels, kernel))
        patch = cv2.copyMakeBorder(image[lo:hi], 0, 0, 12, 12, cv2.BORDER_WRAP)
        if start:
            patch[:12] = previous
        core = slice(start-lo, stop-lo)
        previous = patch[core][-12:].copy()
        if not seam.any():
            continue
        median = cv2.medianBlur(patch, 7)
        spread = cv2.dilate(median, kernel) - cv2.erode(median, kernel)
        delta = cv2.absdiff(median, patch).max(axis=2)
        fix = seam & (spread.max(axis=2) <= 9) & (delta > 8) & (delta < 65)
        fix &= cv2.boxFilter(fix.astype(np.float32), -1, (11, 11), normalize=False) >= 8
        np.copyto(image[start:stop], median[core, 12:-12], where=fix[core, 12:-12, None])

def straighten_trim(image, owner, photos, cameras, rotations, gains):
    """Join both edges of a dark moulding only at a supported seam step."""
    height, width = owner.shape
    if width < 1024 or height < width // 3:
        return
    scale = width / 4096
    start, stop = round(.24*height), round(.31*height)
    gray = cv2.cvtColor(image[start:stop], cv2.COLOR_BGR2GRAY)
    dark = cv2.morphologyEx((gray < 55).astype(np.uint8), cv2.MORPH_OPEN, np.ones((1, 5), np.uint8))
    top = dark.argmax(axis=0) + start
    bottom = stop - 1 - dark[::-1].argmax(axis=0)
    thickness = bottom - top
    pad = round(44*scale)
    # Fit each side separately and reject corners, textured backgrounds and
    # thickness changes. Both edges must jump together across the same seam.
    last = -1
    for x in np.flatnonzero(np.abs(np.diff(top)) >= 4*scale) + 1:
        if x < max(last, pad) or x + pad >= width:
            continue
        cols = np.arange(x-pad, x+pad)
        if np.min(thickness[cols]) < 6*scale or np.max(thickness[cols]) > 40*scale:
            continue
        outer = max(3, round(16*scale))
        edges = []
        for line in (top, bottom):
            left, right = cols[:outer], cols[-outer:]
            a, b = np.polyfit(left-x, line[left], 1), np.polyfit(right-x, line[right], 1)
            if abs(a[0]-b[0]) > .12 or abs(a[0]) > .45:
                break
            if max(np.abs(np.polyval(fit, side-x) - line[side]).max()
                   for side, fit in ((left, a), (right, b))) > 1.6:
                break
            edges.append((a, b))
        if len(edges) != 2:
            continue
        jumps = [b[1]-a[1] for a, b in edges]
        if not 3*scale <= abs(jumps[0]) <= 14*scale or abs(jumps[0]-jumps[1]) > 3*scale:
            continue
        y0, y1 = top[cols].min()-pad, bottom[cols].max()+pad
        labels = owner[y0:y1, x-pad:x+pad]
        if labels.min() < 0 or labels.min() == labels.max():
            continue
        # Reproject one original photo across the entire break. Register its
        # ends independently and interpolate the displacement between them.
        y, xx = np.mgrid[y0:y1, x-pad:x+pad].astype(np.float32)
        lon = ((xx+.5)/width*2-1)*np.pi
        polar = (y+.5)/height*np.pi
        rays = np.stack((np.sin(polar)*np.sin(lon), -np.cos(polar),
                         np.sin(polar)*np.cos(lon)), axis=-1)
        target = image[y0:y1, x-pad:x+pad]
        border = round(16*scale)
        best = None
        for i in np.unique(labels):
            v = rays @ (rotations[i] @ cameras[i].K().T).astype(np.float32)
            if v[:, :, 2].min() <= 0:
                continue
            xy = v[:, :, :2] / v[:, :, 2:]
            if xy.min() < 2 or np.any(xy.max(axis=(0, 1)) >= np.array(photos[i].shape[1::-1])-2):
                continue
            source = cv2.remap(photos[i], xy, None, cv2.INTER_CUBIC)
            source = np.clip(source * gains[i], 0, 255).astype(np.uint8)
            shifts, scores = [], []
            for side in (slice(0, outer), slice(-outer, None)):
                score = cv2.matchTemplate(source[:, side], target[border:-border, side],
                                          cv2.TM_CCOEFF_NORMED)
                shifts.append(int(score.argmax())-border)
                scores.append(float(score.max()))
            if min(scores) > .90 and abs(shifts[1]-shifts[0]) <= border:
                if best is None or min(scores) > best[0]:
                    best = min(scores), source, shifts
        if best is None:
            continue
        _, source, shifts = best
        t = np.clip((xx-x+pad-outer)/(2*(pad-outer)), 0, 1)
        shift = shifts[0]+(shifts[1]-shifts[0])*t*t*(3-2*t)
        aligned = cv2.remap(source, (xx-x+pad).astype(np.float32), (y-y0+shift).astype(np.float32), cv2.INTER_CUBIC,
                            borderMode=cv2.BORDER_REPLICATE)
        weight = np.clip((pad-np.abs(xx-x))/outer, 0, 1)
        weight *= np.clip((np.minimum(y-y0, y1-1-y)-border)/outer, 0, 1)
        target[:] = np.rint(target*(1-weight[..., None])+aligned*weight[..., None]).astype(np.uint8)
        last = x+pad
