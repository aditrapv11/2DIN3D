"""Sign plaque checks: rect/pill/pennant footprints at the right aspect,
optional corner holes stay interior rings (4 on rect/pill, 2 on the pennant's
square end), manifold either way."""
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf
from pipeline import base as base_mod
from pipeline.products import SIGN_ASPECT, SIGN_HOLE_D

SRC = Path.home() / "Downloads" / "mulletfish.png"
rgba, alpha = palette.load_rgba(SRC.read_bytes())
clusters = palette.extract_clusters(rgba, alpha)
groups = palette.suggest_groups(clusters)

L = 160.0


def _build(shape, holes):
    mm = base_mod.art_scale(shape, alpha, L, product="sign")
    traced = trace_mod.trace(rgba, alpha, groups, clusters, mm_per_px=mm)
    bp = base_mod.make_base(shape, alpha, mm, L, product="sign", holes=holes)
    data, parts, manifold, bw = build3mf.build(traced, "sign", "t",
                                               base_poly=bp)
    return mm, bp, data, parts, manifold, bw


def test_sign_shapes_no_holes():
    for shape in ("rect", "pill", "pennant"):
        mm, bp, data, parts, manifold, bw = _build(shape, holes=False)
        assert manifold["ok"], (shape, manifold)
        assert not bw, (shape, bw)
        assert len(bp.interiors) == 0
        x0, y0, x1, y1 = bp.bounds
        dx, dy = (x1 - x0) * mm, (y1 - y0) * mm
        exp_h = L * SIGN_ASPECT[shape]
        assert abs(dx - L) < 0.1, (shape, dx)      # pennant width incl point
        assert abs(dy - exp_h) < 0.1, (shape, dy)
        print(f"OK  sign {shape} {L}: dims {dx:.1f}x{dy:.1f}, manifold ok")


def test_sign_corner_holes():
    for shape, n_holes in (("rect", 4), ("pennant", 2)):
        mm, bp, data, parts, manifold, bw = _build(shape, holes=True)
        assert manifold["ok"], (shape, manifold)
        assert not bw, (shape, bw)
        assert len(bp.interiors) == n_holes, (shape, len(bp.interiors))
        for ring in bp.interiors:
            hx0, hy0, hx1, hy1 = ring.bounds
            assert abs((hx1 - hx0) * mm - SIGN_HOLE_D) < 0.2
        print(f"OK  sign {shape} holes: {len(bp.interiors)} interior rings, "
              f"manifold ok")


if __name__ == "__main__":
    test_sign_shapes_no_holes()
    test_sign_corner_holes()
