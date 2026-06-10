"""PNG -> tiling color regions (shapely), generalized from the validated mullet trace.

Core invariant: black/Outline = silhouette - colors, never traced independently,
so the regions tile the silhouette exactly by construction.
"""
import numpy as np
import cv2
from PIL import Image, ImageDraw
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union

SS = 4          # supersample factor for sub-pixel boundary placement
BLUR_SIGMA = 3  # Gaussian sigma at SS scale (= 0.75 source px): melts the
                # pixel staircase and per-pixel classification noise without
                # moving boundaries more than ~half a source pixel
EDGE_GROW_PX = 0.4   # antialiased edge pixels classify black; grow colors back
HALF_LINE_MM = 0.21  # half a 0.42 mm extrusion width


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


def smooth_poly(p):
    rings = [chaikin(list(p.exterior.coords[:-1]))]
    for h in p.interiors:
        rings.append(chaikin(list(h.coords[:-1])))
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
        ext = cnt[:, 0, :].astype(float) / SS
        holes = []
        j = hier[i][2]
        while j != -1:
            hc = contours[j]
            if len(hc) >= 3 and cv2.contourArea(hc) >= min_hole_px * SS * SS:
                holes.append(hc[:, 0, :].astype(float) / SS)
            j = hier[j][0]
        p = Polygon(ext, holes)
        if not p.is_valid:
            p = p.buffer(0)
        p = p.simplify(0.3)
        for g in ([p] if p.geom_type == 'Polygon' else p.geoms):
            polys.append(smooth_poly(g))
    u = unary_union(polys).simplify(simplify_px)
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


def classify(rgba, alpha, groups, clusters):
    """Nearest-cluster-center pixel classification -> group label map.

    label: -1 transparent, 0 Outline, 1..n color groups (group list order)."""
    by_id = {c['id']: c['rgb'] for c in clusters}
    refs, owner = [], []
    for gi, g in enumerate(groups):
        for cid in g['clusterIds']:
            refs.append(by_id[cid])
            owner.append(gi)
    refs = np.array(refs, dtype=np.int32)
    owner = np.array(owner)
    rgb = rgba[..., :3].astype(np.int32)
    d = ((rgb[..., None, :] - refs[None, None, :, :]) ** 2).sum(-1)
    label = owner[np.argmin(d, axis=-1)]
    label[~alpha] = -1
    return label


def trace(rgba, alpha, groups, clusters, target_len_mm=None, mm_per_px=None):
    """Run the full trace. groups[0] must be the Outline group.

    Scale comes from mm_per_px if given (base-shape flows compute it from the
    base size and rim margin), else from target_len_mm / longest side.
    Returns dict with regions {group name -> MultiPolygon}, part order, sil,
    MM (mm per px), W, H, label map, and warnings.
    """
    H, W = alpha.shape
    MM = mm_per_px if mm_per_px is not None else target_len_mm / max(W, H)
    warnings = []

    label = classify(rgba, alpha, groups, clusters)
    color_names = [g['name'] for g in groups[1:]]

    # silhouette from alpha; colors from label map; black by subtraction
    sil = mask_to_multipoly(alpha, simplify_px=0.15, min_area_px=100)

    # carve smallest color first so colors never overlap (mullet: Eye->Accent->Body)
    counts = {gi + 1: int((label == gi + 1).sum()) for gi in range(len(color_names))}
    carve_order = sorted(counts, key=lambda c: counts[c])

    regions = {}
    carved = []
    for ci in carve_order:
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
        keep = [p for p in regions[name].geoms
                if not (p.buffer(-half_line_px).is_empty
                        and p.area * MM * MM < 0.5)]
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
        cluster = cc == i
        pocket = mask_to_multipoly(cluster, simplify_px=0.15,
                                   min_area_px=8, min_hole_px=8)
        if pocket.is_empty:
            # thin shapes melt under the supersample blur; trace raw, then grow
            # +0.5px: a contour through 1px-wide pixel centers encloses ~no area
            cnts, _ = cv2.findContours(cluster.astype(np.uint8) * 255,
                                       cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            raw = [Polygon([tuple(p) for p in c[:, 0, :].astype(float)])
                   for c in cnts if len(c) >= 3]
            raw = [p if p.is_valid else p.buffer(0) for p in raw]
            pocket = unary_union(raw).buffer(0.5, join_style='round').simplify(0.15)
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

    regions['Outline'] = compute_black()

    # non-actionable info, aggregated per group (these are good news)
    notes = [f'rescued {len(a)} small {name} detail(s) '
             f'({sum(a):.1f} mm² total) the tracer initially missed'
             for name, a in recovered.items()]

    # 3MF part order: Outline first, then the color groups in REQUEST order -
    # this is the user's filament-slot order, and Bambu maps filaments to
    # parts by part order, so the two must never disagree
    order = ['Outline'] + [n for n in color_names
                           if not regions[n].is_empty]
    return {'regions': regions, 'order': order, 'sil': sil, 'MM': MM,
            'W': W, 'H': H, 'label': label, 'warnings': warnings,
            'notes': notes}
