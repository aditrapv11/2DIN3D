"""Keychain + bagtag checks: lug pad with a through-hole/slot stays an
interior ring of a solidly connected base, build stays manifold, dims = base
size plus the lug above it, z = the 2.4 mm slab."""
import io
import re
import zipfile
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf
from pipeline import base as base_mod
from pipeline.products import PRODUCTS, LUG_WALL_MM

SRC = Path.home() / "Downloads" / "mulletfish.png"
rgba, alpha = palette.load_rgba(SRC.read_bytes())
clusters = palette.extract_clusters(rgba, alpha)
groups = palette.suggest_groups(clusters)


def _verts_by_part(data):
    xml = zipfile.ZipFile(io.BytesIO(data)).read("3D/3dmodel.model").decode()
    parts = {}
    for m in re.finditer(r'<object[^>]*name="([^"]+)"[^>]*>(.*?)</object>',
                         xml, re.S):
        parts[m.group(1)] = [
            (float(a), float(b), float(c)) for a, b, c in
            re.findall(r'<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/>',
                       m.group(2))]
    return parts


def _build(product, base, L):
    mm = base_mod.art_scale(base, alpha, L, product=product)
    traced = trace_mod.trace(rgba, alpha, groups, clusters, mm_per_px=mm)
    bp = base_mod.make_base(base, alpha, mm, L, product=product)
    data, parts, manifold, bw = build3mf.build(traced, product, "t",
                                               base_poly=bp)
    return mm, bp, data, parts, manifold, bw


def test_keychain_disc():
    L = 45.0
    mm, bp, data, parts, manifold, bw = _build("keychain", "disc", L)
    assert manifold["ok"], manifold
    assert manifold["boundary"] == 0 and manifold["dup"] == 0 \
        and manifold["bad"] == 0
    assert not bw, bw
    assert bp.geom_type == "Polygon"          # one connected piece (islands=1)
    assert len(bp.interiors) >= 1             # hanger hole punches through
    x0, y0, x1, y1 = bp.bounds
    assert abs((x1 - x0) * mm - L) < 0.1, (x1 - x0) * mm
    pad_r = PRODUCTS["keychain"]["lug"]["hole_d"] / 2.0 + LUG_WALL_MM
    dy = (y1 - y0) * mm
    assert L + 0.5 < dy < L + 2.0 * pad_r, dy  # lug extends above the disc
    # hole is round, hole_d across
    hx0, hy0, hx1, hy1 = bp.interiors[0].bounds
    hd = PRODUCTS["keychain"]["lug"]["hole_d"]
    assert abs((hx1 - hx0) * mm - hd) < 0.2 and abs((hy1 - hy0) * mm - hd) < 0.2
    zs = [v[2] for vs in _verts_by_part(data).values() for v in vs]
    assert min(zs) == 0.0 and max(zs) == PRODUCTS["keychain"]["t_total"] == 2.4
    print(f"OK  keychain disc {L}: dims {(x1-x0)*mm:.1f}x{dy:.1f}, "
          f"z {max(zs)}, manifold ok, {len(bp.interiors)} hole(s)")


def test_bagtag_square_slot():
    L = 70.0
    mm, bp, data, parts, manifold, bw = _build("bagtag", "square", L)
    assert manifold["ok"], manifold
    assert not bw, bw
    assert bp.geom_type == "Polygon"
    assert len(bp.interiors) == 1
    sx0, sy0, sx1, sy1 = bp.interiors[0].bounds
    assert (sx1 - sx0) > (sy1 - sy0)          # strap slot wider than tall
    lug = PRODUCTS["bagtag"]["lug"]
    assert abs((sx1 - sx0) * mm - lug["slot_w"]) < 0.2
    assert abs((sy1 - sy0) * mm - lug["slot_h"]) < 0.2
    x0, y0, x1, y1 = bp.bounds
    assert abs((x1 - x0) * mm - L) < 0.1
    zs = [v[2] for vs in _verts_by_part(data).values() for v in vs]
    assert max(zs) == PRODUCTS["bagtag"]["t_total"] == 2.4
    print(f"OK  bagtag square {L}: slot {(sx1-sx0)*mm:.1f}x{(sy1-sy0)*mm:.1f}, "
          f"dims {(x1-x0)*mm:.1f}x{(y1-y0)*mm:.1f}, manifold ok")


if __name__ == "__main__":
    test_keychain_disc()
    test_bagtag_square_slot()
