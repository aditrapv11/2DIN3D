"""Product base footprints: the slab shape behind/under the art.

With a base, length_mm is the BASE size (disc diameter / square side / octagon
across-flats / sign plaque width) and the artwork scales to fit inside the
product's rim margin (PRODUCTS[product]['margin_mm']). The backing then
becomes base - colors instead of silhouette - colors, which also connects
artwork whose silhouette is several disconnected pieces.

Placement conventions (px coords; y grows DOWN, so smaller y = visually
higher after the y-flip in the mesher):
- disc centers on the art's minimum enclosing circle; square/octagon/rect/pill
  center on the canvas center. The pennant centers its INNER RECT (excluding
  the point) on the canvas, so centered art never overlaps the point - the
  plaque extending beyond the canvas is fine.
- the lug (keychain/bagtag) grows from the TOP edge: its pad overlaps the
  base by ~1/3 of the pad's half-height so the union is a solid neck, never
  a tangent point-contact (those break manifoldness downstream).
- holes are shapely interior rings, strictly inside the footprint - they
  punch through every layer in the build.
"""
import numpy as np
import cv2
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from .products import (PRODUCTS, SIGN_ASPECT, SIGN_HOLE_D, SIGN_HOLE_INSET,
                       LUG_WALL_MM)

SQUARE_CORNER_FRAC = 0.1   # corner radius as a fraction of the side
RECT_CORNER_FRAC = 0.08    # sign rect corner radius as a fraction of height
LUG_OVERLAP_FRAC = 1.0 / 3.0


def enclosing_circle(alpha):
    """Minimum enclosing circle of the opaque pixels: ((cx, cy), r) in px.

    Computed from the outer contour points only - the circle is determined by
    the convex hull, which lies on the outer boundary. Feeding every opaque
    pixel to minEnclosingCircle costs 20+ s on a mostly-solid 1 Mpx logo
    (the python-keychain timeout); contours make it milliseconds."""
    cnts, _ = cv2.findContours(alpha.astype(np.uint8), cv2.RETR_EXTERNAL,
                               cv2.CHAIN_APPROX_SIMPLE)
    pts = np.vstack([c[:, 0, :] for c in cnts]).astype(np.float32)
    # minEnclosingCircle degrades with point count; the hull (tens of points)
    # determines the circle and is bit-identical
    (cx, cy), r = cv2.minEnclosingCircle(cv2.convexHull(pts))
    return (float(cx), float(cy)), float(r)


def art_scale(base, alpha, length_mm, product='coaster'):
    """mm-per-px so the art fits the product's printable area with its margin.

    The lug never constrains the art (it sits outside the base proper); the
    pennant's point and the tray's wall do - see the per-product cases."""
    H, W = alpha.shape
    spec = PRODUCTS[product]
    m = spec['margin_mm']
    if base == 'none':
        return length_mm / max(W, H)
    if product == 'sign':
        ph = length_mm * SIGN_ASPECT[base]
        pw = length_mm - (ph / 2.0 if base == 'pennant' else 0.0)  # inner rect
        return min((pw - 2.0 * m) / W, (ph - 2.0 * m) / H)
    if product == 'tray':
        usable = length_mm - 2.0 * spec['wall']['t'] - 2.0 * m
        if base == 'disc':
            _, r_px = enclosing_circle(alpha)
            return (usable / 2.0) / r_px
        return usable / max(W, H)  # octagon: longest side spans across-flats
    if base == 'disc':
        # the art's enclosing circle must fit inside the disc minus the rim
        _, r_px = enclosing_circle(alpha)
        return (length_mm / 2.0 - m) / r_px
    return (length_mm - 2.0 * m) / max(W, H)  # square


def _octagon(cx, cy, f_px):
    """Regular octagon, across-flats f_px, flats axis-aligned (stop sign)."""
    a = f_px / 2.0
    t = a * (2.0 ** 0.5 - 1.0)
    pts = [(a, t), (t, a), (-t, a), (-a, t),
           (-a, -t), (-t, -a), (t, -a), (a, -t)]
    return Polygon([(cx + x, cy + y) for x, y in pts])


def _with_lug(base_poly, lug, MM, cx, top_y):
    """Hanger pad grown above the base top edge, hole/slot punched through."""
    if lug['hole'] == 'ring':
        pad_hh = (lug['hole_d'] / 2.0 + LUG_WALL_MM) / MM
        py = top_y - pad_hh * (1.0 - LUG_OVERLAP_FRAC)
        pad = Point(cx, py).buffer(pad_hh, quad_segs=64)
        hole = Point(cx, py).buffer(lug['hole_d'] / 2.0 / MM, quad_segs=64)
    else:  # horizontal strap slot (stadium)
        half = (lug['slot_w'] - lug['slot_h']) / 2.0 / MM
        rr = lug['slot_h'] / 2.0 / MM
        pad_hh = rr + LUG_WALL_MM / MM
        py = top_y - pad_hh * (1.0 - LUG_OVERLAP_FRAC)
        seg = LineString([(cx - half, py), (cx + half, py)])
        pad = seg.buffer(pad_hh, quad_segs=64)
        hole = seg.buffer(rr, quad_segs=64)
    # the hole sits entirely above the base top edge inside the pad, so the
    # difference leaves it an interior ring of the (solidly connected) union
    return base_poly.union(pad).difference(hole)


def _plaque(shape, MM, length_mm, cx, cy, holes):
    """Sign plaque in px coords (+ optional corner hanging holes)."""
    w = length_mm / MM
    hh = length_mm * SIGN_ASPECT[shape] / 2.0 / MM
    d = SIGN_HOLE_INSET / MM
    centers = []
    if shape == 'rect':
        r = RECT_CORNER_FRAC * 2.0 * hh
        core = Polygon([(cx - w / 2.0 + r, cy - hh + r),
                        (cx + w / 2.0 - r, cy - hh + r),
                        (cx + w / 2.0 - r, cy + hh - r),
                        (cx - w / 2.0 + r, cy + hh - r)])
        poly = core.buffer(r, quad_segs=45)
        centers = [(cx + sx * (w / 2.0 - d), cy + sy * (hh - d))
                   for sx in (-1, 1) for sy in (-1, 1)]
    elif shape == 'pill':
        half = (w - 2.0 * hh) / 2.0  # straight-section half-length
        poly = LineString([(cx - half, cy), (cx + half, cy)]).buffer(
            hh, quad_segs=90)
        # the "two edges" at a pill corner are its arc: inset radially from
        # the end-circle center along the 45-degree corner direction
        rad = (hh - d) / 2.0 ** 0.5
        centers = [(cx + sx * (half + rad), cy + sy * rad)
                   for sx in (-1, 1) for sy in (-1, 1)]
    else:  # pennant: inner rect centered on canvas, point beyond the right edge
        wi = w - hh  # inner rect width (point length = height/2)
        x0, x1 = cx - wi / 2.0, cx + wi / 2.0
        poly = Polygon([(x0, cy - hh), (x1, cy - hh), (x1 + hh, cy),
                        (x1, cy + hh), (x0, cy + hh)])
        centers = [(x0 + d, cy - hh + d), (x0 + d, cy + hh - d)]  # square end
    if holes:
        r = SIGN_HOLE_D / 2.0 / MM
        poly = poly.difference(unary_union(
            [Point(c).buffer(r, quad_segs=48) for c in centers]))
    return poly


def make_base(base, alpha, MM, length_mm, product='coaster', holes=False):
    """Base polygon in px coords (may extend beyond the image canvas)."""
    H, W = alpha.shape
    cx, cy = W / 2.0, H / 2.0
    if base == 'none':
        return None
    if product == 'sign':
        return _plaque(base, MM, length_mm, cx, cy, holes)
    if base == 'disc':
        (dcx, dcy), _ = enclosing_circle(alpha)
        poly = Point(dcx, dcy).buffer(length_mm / 2.0 / MM, quad_segs=90)
        cx, top = dcx, dcy - length_mm / 2.0 / MM
    elif base == 'square':
        side = length_mm / MM
        r = SQUARE_CORNER_FRAC * side
        h = side / 2.0 - r
        core = Polygon([(cx - h, cy - h), (cx + h, cy - h),
                        (cx + h, cy + h), (cx - h, cy + h)])
        poly = core.buffer(r, quad_segs=45)
        top = cy - side / 2.0
    else:  # octagon
        poly = _octagon(cx, cy, length_mm / MM)
        top = cy - length_mm / 2.0 / MM
    lug = PRODUCTS[product].get('lug')
    if lug is not None:
        poly = _with_lug(poly, lug, MM, cx, top)
    return poly


def wall_ring(base_poly, MM, product):
    """Tray wall footprint: base minus its inner offset (annulus polygon).
    None for products without a wall."""
    w = PRODUCTS[product].get('wall')
    if w is None or base_poly is None:
        return None
    return base_poly.difference(base_poly.buffer(-w['t'] / MM))
