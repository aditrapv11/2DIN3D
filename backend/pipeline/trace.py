"""PNG -> tiling color regions (shapely), generalized from the validated mullet trace.

Core invariant: black/Outline = silhouette - colors, never traced independently,
so the regions tile the silhouette exactly by construction.
"""
import time

import numpy as np
import cv2
from PIL import Image, ImageDraw
from shapely import affinity
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union

SS = 4          # supersample factor for sub-pixel boundary placement
BLUR_SIGMA = 3  # Gaussian sigma at SS scale (= 0.75 source px): melts the
                # pixel staircase and per-pixel classification noise without
                # moving boundaries more than ~half a source pixel
EDGE_GROW_PX = 0.4   # antialiased edge pixels classify black; grow colors back
HALF_LINE_MM = 0.21  # half a 0.42 mm extrusion width


def merge_collinear(pts, angle_thresh_deg=10.0):
    """Iteratively drop near-collinear vertices (turn < angle_thresh_deg).

    Removes redundant vertices on straight/gentle sections without touching
    genuine corners. Runs until stable (typically 2-3 passes)."""
    if len(pts) < 4:
        return pts
    cos_thresh = np.cos(np.radians(angle_thresh_deg))
    pts = list(pts)
    for _ in range(20):
        arr = np.array(pts, float)
        n = len(arr)
        v1 = arr - np.roll(arr, 1, axis=0)
        v2 = np.roll(arr, -1, axis=0) - arr
        l1 = np.linalg.norm(v1, axis=1)
        l2 = np.linalg.norm(v2, axis=1)
        ok = (l1 > 1e-9) & (l2 > 1e-9)
        denom = np.where(ok, l1 * l2, 1.0)
        cos_a = np.where(ok, (v1 * v2).sum(1) / denom, -2.0)
        keep = ~ok | (cos_a <= cos_thresh)
        if keep.all():
            break
        new_pts = [pts[i] for i in range(n) if keep[i]]
        if len(new_pts) < 3:
            break
        pts = new_pts
    return pts


def chaikin(pts, iters=2):
    """Corner-cutting on a closed ring; converges toward a quadratic B-spline."""
    for _ in range(iters):
        out = []
        n = len(pts)
        for i in range(n):
            p, q = pts[i], pts[(i + 1) % n]
            out.append((0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]))
            out.append((0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]))
        pts = out
    return pts


def _extra_smooth_poly(p):
    """Two additional Chaikin passes on each ring — applied to final regions.

    Targets sharp vertices injected by buffer/difference/recovery boolean ops
    that run after the normal trace smoothing. merge_collinear is intentionally
    NOT used here: removing near-straight vertices shrinks the denominator
    faster than the numerator and worsens the sharp-turn ratio."""
    return smooth_poly(p, iters=2)


def smooth_poly(p, iters=3):
    rings = [chaikin(list(p.exterior.coords[:-1]), iters)]
    for h in p.interiors:
        rings.append(chaikin(list(h.coords[:-1]), iters))
    sp = Polygon(rings[0], rings[1:])
    return sp if sp.is_valid else sp.buffer(0)


def mask_to_multipoly(mask, simplify_px=1.0, min_area_px=25, min_hole_px=12):
    """Pixel mask -> smooth shapely MultiPolygon (source px coords).

    Trace at SSx supersampling with Gaussian-blurred re-threshold, then
    Chaikin-smooth each ring so boundaries are sampled curves, not grid steps."""
    m = (mask.astype(np.uint8)) * 255
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    up = cv2.resize(m, (m.shape[1] * SS, m.shape[0] * SS),
                    interpolation=cv2.INTER_NEAREST)
    up = cv2.GaussianBlur(up, (0, 0), BLUR_SIGMA)
    up = (up >= 128).astype(np.uint8) * 255
    contours, hier = cv2.findContours(up, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if hier is None:
        return MultiPolygon([])
    hier = hier[0]
    polys = []
    for i, cnt in enumerate(contours):
        if hier[i][3] != -1:
            continue  # hole, handled with parent
        if len(cnt) < 3 or cv2.contourArea(cnt) < min_area_px * SS * SS:
            continue

        def dp(c):
            # decimate per ring in pixel space (approxPolyDP is ~40x cheaper
            # than the GEOS TopologyPreservingSimplifier this replaces, on
            # CHAIN_APPROX_NONE contours). 0.2 source px, slightly finer than
            # the old simplify(0.3): DP measures error differently and 0.3
            # nudged the hand-palette mullet smoothness past its 2% gate.
            # The buffer(0) below still repairs any ring crossing the
            # per-ring decimation could introduce.
            return cv2.approxPolyDP(c, 0.2 * SS, True)[:, 0, :].astype(float) / SS

        ext = dp(cnt)
        if len(ext) < 3:
            continue
        holes = []
        j = hier[i][2]
        while j != -1:
            hc = contours[j]
            if len(hc) >= 3 and cv2.contourArea(hc) >= min_hole_px * SS * SS:
                h = dp(hc)
                if len(h) >= 3:
                    holes.append(h)
            j = hier[j][0]
        p = Polygon(ext, holes)
        if not p.is_valid:
            p = p.buffer(0)
        for g in ([p] if p.geom_type == 'Polygon' else p.geoms):
            polys.append(smooth_poly(g))
    u = unary_union(polys).simplify(simplify_px)
    # smooth sharp vertices injected at polygon seams by unary_union
    if u.geom_type == 'Polygon':
        u = smooth_poly(u, iters=1)
    elif u.geom_type == 'MultiPolygon':
        u = MultiPolygon([smooth_poly(p, iters=1) for p in u.geoms])
    u = u.buffer(0)
    if u.geom_type == 'Polygon':
        u = MultiPolygon([u])
    return u


def _as_mp(g):
    if g.geom_type == 'Polygon':
        return MultiPolygon([g])
    if g.geom_type == 'MultiPolygon':
        return g
    # GeometryCollection from degenerate ops: keep polygonal parts
    polys = [p for p in getattr(g, 'geoms', []) if p.geom_type == 'Polygon']
    return MultiPolygon(polys)


def raster_mp(mp, W, H):
    img = Image.new('L', (W, H), 0)
    dr = ImageDraw.Draw(img)
    geoms = mp.geoms if mp.geom_type == 'MultiPolygon' else [mp]
    for p in geoms:
        dr.polygon([(x, y) for x, y in p.exterior.coords], fill=255)
        for h in p.interiors:
            dr.polygon([(x, y) for x, y in h.coords], fill=0)
    return np.array(img) > 0


def classify(rgba, alpha, groups, clusters, discarded_ids=()):
    """Nearest-cluster-center pixel classification -> group label map.

    label: -1 transparent, 0 Outline, 1..n color groups (group list order).
    Pixels whose nearest cluster is in discarded_ids are labelled -1."""
    by_id = {c['id']: c['rgb'] for c in clusters}
    discarded_set = set(discarded_ids)
    refs, owner, ref_cid = [], [], []
    for gi, g in enumerate(groups):
        for cid in g['clusterIds']:
            refs.append(by_id[cid])
            owner.append(gi)
            ref_cid.append(cid)
    # Include discarded clusters in distance calc so their pixels get nearest-
    # match assigned, then we mask them out — avoids bleeding into wrong groups.
    for cid in discarded_set:
        refs.append(by_id[cid])
        owner.append(-1)   # sentinel: transparent
        ref_cid.append(cid)
    refs = np.array(refs, dtype=np.int32)
    owner = np.array(owner)
    rgb = rgba[..., :3].astype(np.int32)
    d = ((rgb[..., None, :] - refs[None, None, :, :]) ** 2).sum(-1)
    label = owner[np.argmin(d, axis=-1)]
    label[~alpha] = -1
    return label


def trace(rgba, alpha, groups, clusters, target_len_mm=None, mm_per_px=None,
          deadline=None, discarded_ids=(), extra_smooth=False):
    """Run the full trace. groups[0] must be the Outline group.

    Scale comes from mm_per_px if given (base-shape flows compute it from the
    base size and rim margin), else from target_len_mm / longest side.
    Returns dict with regions {group name -> MultiPolygon}, part order, sil,
    MM (mm per px), W, H, label map, and warnings.

    deadline (time.time() epoch): cooperative cap — the worker thread can't be
    killed, so the loops below check it and bail with TimeoutError instead of
    burning CPU for minutes on a result the server already discarded.
    """
    def check_deadline():
        if deadline is not None and time.time() > deadline:
            raise TimeoutError('generation deadline exceeded')

    H, W = alpha.shape
    MM = mm_per_px if mm_per_px is not None else target_len_mm / max(W, H)
    warnings = []

    label = classify(rgba, alpha, groups, clusters, discarded_ids=discarded_ids)
    color_names = [g['name'] for g in groups[1:]]

    # silhouette from alpha; colors from label map; black by subtraction
    sil = mask_to_multipoly(alpha, simplify_px=0.15, min_area_px=100)

    # carve smallest color first so colors never overlap (mullet: Eye->Accent->Body)
    counts = {gi + 1: int((label == gi + 1).sum()) for gi in range(len(color_names))}
    carve_order = sorted(counts, key=lambda c: counts[c])

    regions = {}
    carved = []
    for ci in carve_order:
        check_deadline()
        name = groups[ci]['name']
        r = mask_to_multipoly(label == ci, simplify_px=0.15,
                              min_area_px=16, min_hole_px=8)
        # antialiased edge pixels vote black in classification; grow colors back
        # slightly so strokes keep their drawn weight (round join preserves curves)
        r = r.buffer(EDGE_GROW_PX, join_style='round')
        r = r.intersection(sil)
        for c in carved:
            r = r.difference(c)
        r = r.buffer(0)
        carved.append(r)
        regions[name] = _as_mp(r)

    # drop color fragments too narrow for the nozzle: the slicer would skip
    # them, leaving recessed pits; flat black there is cleaner
    half_line_px = HALF_LINE_MM / MM
    drops = {}
    for name in color_names:
        # cheap area test first: only sub-0.5 mm2 fragments can drop, so the
        # expensive negative buffer runs on those alone
        keep = [p for p in regions[name].geoms
                if not (p.area * MM * MM < 0.5
                        and p.buffer(-half_line_px).is_empty)]
        dropped = len(regions[name].geoms) - len(keep)
        if dropped:
            drops[name] = dropped
        regions[name] = MultiPolygon(keep)
    if drops:
        total = sum(drops.values())
        detail = ', '.join(f'{n} ×{c}' for n, c in drops.items())
        warnings.append(
            f'{total} tiny detail(s) ({detail}) are too small to print '
            f'and will show in the outline/backing color instead')

    def compute_black():
        b = sil
        for name in color_names:
            b = b.difference(regions[name])
        return _as_mp(b.buffer(0))

    # recovery pass: color pockets the trace lost to black (sealed by blur or
    # the filters) show up as black-over-color clusters; restore any visible
    # (>1 mm2) printable one
    black = compute_black()
    recovered = {}  # group name -> [area_mm2, ...]
    lost = raster_mp(black, W, H) & (label > 0)
    ncc, cc, stats, _ = cv2.connectedComponentsWithStats(lost.astype(np.uint8), 8)
    n_classes = len(groups)
    for i in range(1, ncc):
        if stats[i, 4] * MM * MM < 1.0:
            continue
        check_deadline()
        cluster = cc == i
        # trace only the component's bbox (+pad for the blur halo), not the
        # full frame: mask_to_multipoly rasterizes at SSx, so a full-frame
        # call costs ~100 ms PER POCKET at the decode cap (busy badges have
        # 100+ pockets); the cropped trace is identical after translation
        pad = 4
        bx, by, bw, bh = (int(stats[i, 0]), int(stats[i, 1]),
                          int(stats[i, 2]), int(stats[i, 3]))
        x0, y0 = max(0, bx - pad), max(0, by - pad)
        x1, y1 = min(W, bx + bw + pad), min(H, by + bh + pad)
        sub = cluster[y0:y1, x0:x1]
        pocket = mask_to_multipoly(sub, simplify_px=0.15,
                                   min_area_px=8, min_hole_px=8)
        if pocket.is_empty:
            # thin shapes melt under the supersample blur; trace raw, then grow
            # +0.5px: a contour through 1px-wide pixel centers encloses ~no area
            cnts, _ = cv2.findContours(sub.astype(np.uint8) * 255,
                                       cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            raw = [Polygon([tuple(p) for p in c[:, 0, :].astype(float)])
                   for c in cnts if len(c) >= 3]
            raw = [p if p.is_valid else p.buffer(0) for p in raw]
            pocket = unary_union(raw).buffer(0.5, join_style='round').simplify(0.15)
        pocket = affinity.translate(pocket, xoff=x0, yoff=y0)
        pocket = pocket.intersection(sil)
        if pocket.is_empty:
            continue
        # owner: the class this pocket is actually attached to wins over a raw
        # pixel-vote (antialiased pockets straddle classes; ties are common)
        owners = label[cluster]
        votes = np.bincount(owners[owners > 0], minlength=n_classes)
        cands = [c for c in range(1, n_classes) if votes[c] > 0]
        if not cands:
            continue
        name = groups[min(cands, key=lambda c: (
            pocket.distance(regions[groups[c]['name']]), -votes[c]))]['name']
        # standalone pockets must be wide enough to print; pockets attached to
        # an existing region merge into its perimeter and may taper freely
        attached = pocket.intersects(regions[name].buffer(0.5))
        if not attached and pocket.buffer(-half_line_px).is_empty:
            continue
        recovered.setdefault(name, []).append(pocket.area * MM * MM)
        regions[name] = _as_mp(regions[name].union(pocket).buffer(0))

    # recovery changed nothing in the common case - the recompute (it
    # differences every color region out of the silhouette) is only needed
    # when a pocket actually merged into a region
    regions['Outline'] = compute_black() if recovered else black

    # non-actionable info, aggregated per group (these are good news)
    notes = [f'rescued {len(a)} small {name} detail(s) '
             f'({sum(a):.1f} mm² total) the tracer initially missed'
             for name, a in recovered.items()]

    # 3MF part order: Outline first, then the color groups in REQUEST order -
    # this is the user's filament-slot order, and Bambu maps filaments to
    # parts by part order, so the two must never disagree
    order = ['Outline'] + [n for n in color_names
                           if not regions[n].is_empty]

    if extra_smooth:
        # Applied after all boolean ops (buffer/difference/recovery) which inject
        # sharp seam vertices. merge_collinear + one Chaikin pass per region.
        for name in order:
            mp = regions[name]
            smoothed = [_extra_smooth_poly(p) for p in mp.geoms]
            regions[name] = _as_mp(unary_union(smoothed).buffer(0))

    return {'regions': regions, 'order': order, 'sil': sil, 'MM': MM,
            'W': W, 'H': H, 'label': label, 'warnings': warnings,
            'notes': notes}
