"""Coaster base shapes: a disc or rounded square behind the art.

With a base, length_mm is the BASE size (disc diameter / square side) and the
artwork scales to fit inside a fixed rim margin. The backing then becomes
base - colors instead of silhouette - colors, which also connects artwork
whose silhouette is several disconnected pieces.
"""
import numpy as np
import cv2
from shapely.geometry import Point, Polygon

MARGIN_MM = 3.0
SQUARE_CORNER_FRAC = 0.1  # corner radius as a fraction of the side


def enclosing_circle(alpha):
    """Minimum enclosing circle of the opaque pixels: ((cx, cy), r) in px."""
    ys, xs = np.where(alpha)
    pts = np.column_stack([xs, ys]).astype(np.float32)
    (cx, cy), r = cv2.minEnclosingCircle(pts)
    return (float(cx), float(cy)), float(r)


def art_scale(base, alpha, length_mm):
    """mm-per-px so the art fits inside the base with the rim margin."""
    H, W = alpha.shape
    if base == 'disc':
        # the art's enclosing circle must fit inside the disc minus the rim
        _, r_px = enclosing_circle(alpha)
        return (length_mm / 2.0 - MARGIN_MM) / r_px
    if base == 'square':
        return (length_mm - 2.0 * MARGIN_MM) / max(W, H)
    return length_mm / max(W, H)


def make_base(base, alpha, MM, length_mm):
    """Base polygon in px coords (may extend beyond the image canvas)."""
    H, W = alpha.shape
    if base == 'disc':
        (cx, cy), _ = enclosing_circle(alpha)
        return Point(cx, cy).buffer(length_mm / 2.0 / MM, quad_segs=90)
    if base == 'square':
        side = length_mm / MM
        r = SQUARE_CORNER_FRAC * side
        cx, cy = W / 2.0, H / 2.0
        h = side / 2.0 - r
        core = Polygon([(cx - h, cy - h), (cx + h, cy - h),
                        (cx + h, cy + h), (cx - h, cy + h)])
        return core.buffer(r, quad_segs=45)
    return None
