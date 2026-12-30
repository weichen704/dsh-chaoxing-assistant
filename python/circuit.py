"""Strict recognition of clean, axis-aligned, labelled resistor networks.

No general-purpose image inference is attempted here. Every stroke must be
explained by a rectangular resistor, one of its labels, or connected wiring.
Uncertain symbols, unsupported terminals and crossings fail closed.
"""
from collections import deque
import re


def _runs(row):
    import numpy as np
    edges = np.diff(np.pad(row.astype(np.int8), 1))
    return list(zip(np.flatnonzero(edges == 1).tolist(),
                    np.flatnonzero(edges == -1).tolist()))


def _rectangles(mask):
    height, width = mask.shape
    runs = {}
    for y in range(height):
        for x, stop in _runs(mask[y]):
            if 24 <= stop - x <= 180 and 0 < x and stop < width:
                runs.setdefault((x, stop - 1), []).append(y)
    boxes = []
    for (x1, x2), ys in runs.items():
        for top, bottom in zip(ys, ys[1:]):
            h = bottom-top
            if not (12 <= h <= 60 and 1.6*h <= x2-x1 <= 7*h):
                continue
            if not mask[top:bottom+1, x1].all() or not mask[top:bottom+1, x2].all():
                continue
            if mask[top+1:bottom, x1+1:x2].any():
                continue
            row = (top+bottom)//2
            # Exactly two horizontal leads, both centred on the side walls.
            if x1 < 5 or x2+6 >= width or not mask[row, x1-5:x1].all() or not mask[row, x2+1:x2+6].all():
                continue
            if mask[top:bottom+1, x1-1].sum() != 1 or mask[top:bottom+1, x2+1].sum() != 1:
                continue
            if (top > 0 and mask[top-1, x1:x2+1].any()) or (bottom+1 < height and mask[bottom+1, x1:x2+1].any()):
                continue
            boxes.append((x1, top, x2, bottom))
    return sorted(boxes, key=lambda r: (r[1], r[0]))


def _labels(im, rest, boxes, match):
    labels = {}
    n = 0
    for y1, y2 in _runs(rest.any(axis=1)):
        if not 7 <= y2-y1 <= 36:
            return None
        spans = _runs(rest[y1:y2].any(axis=0))
        if not spans or len(spans) % 2:
            return None
        for (a, b), (c, d) in zip(spans[::2], spans[1::2]):
            n += 1
            if n > len(boxes) or c-b > (y2-y1)*1.5:
                return None
            tag = ''
            for x, stop in [(a,b), (c,d)]:
                patch = im.crop((x, y1, stop, y2))
                if not rest[y1:y2, x:stop].any():
                    return None
                glyph = match(patch)
                if not glyph or glyph['score'] < .93 or glyph['margin'] < .10:
                    return None
                tag += glyph['ch']
            if not re.fullmatch(r'R[1-9]', tag) or tag in labels.values():
                return None
            hits = [i for i, (l, t, r, bottom) in enumerate(boxes)
                    if abs((l+r-a-d)/2) <= min(16, (r-l)/3)
                    and (0 < t-y2 <= 28 or 0 < y1-bottom <= 28)]
            if len(hits) != 1 or hits[0] in labels:
                return None
            labels[hits[0]] = tag
    return labels if len(labels) == len(boxes) else None


def network(im, match):
    import numpy as np
    width, height = im.size
    if not (96 <= width <= 1200 and 28 <= height <= 900):
        return None
    rgb = np.asarray(im.convert('RGB'))
    if np.ptp(rgb, axis=2).max() > 12:
        return None
    gray = np.asarray(im.convert('L'))
    ink = gray < 200
    boxes = _rectangles(ink)
    if not 2 <= len(boxes) <= 9:
        return None
    rest = ink.copy()
    leads = []
    for l,t,r,b in boxes:
        rest[t:b+1, l:r+1] = False
        leads.append(((l-1,(t+b)//2),(r+1,(t+b)//2)))
    wire = np.zeros_like(ink)
    for y in range(height):
        for x, stop in _runs(rest[y]):
            if stop-x >= 18:
                wire[y,x:stop] = True
    for x in range(width):
        for y, stop in _runs(rest[:,x]):
            if stop-y >= 28:
                wire[y:stop,x] = True
    if wire.sum() > 20000 or np.any(gray[wire] > 65):
        return None
    # A higher resolution or anti-aliased trace may contain two adjacent
    # pixels across its width. Do not guess a centre line in that case.
    if (wire[1:,1:] & wire[1:,:-1] & wire[:-1,1:] & wire[:-1,:-1]).any():
        return None
    points = set(zip(*[a.tolist() for a in np.nonzero(wire.T)]))
    if not all(p in points for ends in leads for p in ends):
        return None
    labels = _labels(im, rest & ~wire, boxes, match)
    if labels is None:
        return None
    pins = {p for ends in leads for p in ends}
    components, ports = {}, []
    identifier = 0
    for start in sorted(points):
        if start in components:
            continue
        identifier += 1
        todo = deque([start])
        while todo:
            p = todo.popleft()
            if p in components:
                continue
            components[p] = identifier
            x,y = p
            near = [q for q in ((x+1,y),(x-1,y),(x,y+1),(x,y-1)) if q in points]
            if len(near) not in (1,2,3) or (p in pins and len(near) != 1):
                return None
            if len(near) == 1 and p not in pins:
                ports.append(p)
            todo.extend(near)
    ports.sort()
    if len(ports) != 2 or ports[0][0] != 0 or ports[1][0] != width-1:
        return None
    left, right = [components[p] for p in ports]
    if left == right:
        return None
    edges = [(labels[i], components[a], components[b]) for i,(a,b) in enumerate(leads)]
    if any(a == b for _,a,b in edges):
        return None
    reached = {left}
    for _ in edges:
        for _,a,b in edges:
            if a in reached or b in reached:
                reached.update((a,b))
    if len(reached) != identifier:
        return None
    text = '【电路图，黑白矩形电阻网络，左端 N%d，右端 N%d。' % (left,right)
    text += '，'.join('%s 连接 N%d 和 N%d' % e for e in edges) + '】'
    return {'ok': True, 'engine': 'resistor-network', 'text': text,
            'geometry': {'resistors': len(edges), 'nodes': identifier, 'ports': 2}}

