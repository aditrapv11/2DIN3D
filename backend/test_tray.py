"""Tray checks: face-up build with a perimeter wall.

1. Mullet tray on disc and octagon bases: manifold clean, max z = floor +
   wall = 16.0 mm, and the parts volume accounts for the wall ring (total =
   solid floor + solid wall, substantially more than the floor alone).
2. NOT mirrored: an asymmetric synthetic artwork (color blob in the LEFT half
   of the canvas) must keep its color-body vertices in the LEFT half in mm
   coords - a face-down product would mirror them to the right.
"""
import io
import re
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

from pipeline import palette, trace as trace_mod, build3mf
from pipeline import base as base_mod
from pipeline.products import PRODUCTS

SRC = Path.home() / "Downloads" / "mulletfish.png"
rgba, alpha = palette.load_rgba(SRC.read_bytes())
clusters = palette.extract_clusters(rgba, alpha)
groups = palette.suggest_groups(clusters)

L = 220.0
SPEC = PRODUCTS["tray"]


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


def _build(base, rgba_, alpha_, groups_, clusters_):
    mm = base_mod.art_scale(base, alpha_, L, product="tray")
    traced = trace_mod.trace(rgba_, alpha_, groups_, clusters_, mm_per_px=mm)
    bp = base_mod.make_base(base, alpha_, mm, L, product="tray")
    data, parts, manifold, bw = build3mf.build(traced, "tray", "t",
                                               base_poly=bp)
    return mm, bp, data, parts, manifold, bw


def test_tray_bases():
    for base in ("disc", "octagon"):
        mm, bp, data, parts, manifold, bw = _build(
            base, rgba, alpha, groups, clusters)
        assert manifold["ok"], (base, manifold)
        assert not bw, (base, bw)
        assert bp.geom_type == "Polygon"      # one connected piece (islands=1)
        x0, y0, x1, y1 = bp.bounds
        assert abs((x1 - x0) * mm - L) < 0.1 and abs((y1 - y0) * mm - L) < 0.1
        zs = [v[2] for vs in _verts_by_part(data).values() for v in vs]
        assert min(zs) == 0.0
        assert max(zs) == SPEC["t_total"] + SPEC["wall"]["h"] == 16.0
        # volume accounting: floor slab + wall ring, well above floor-only
        floor_solid = bp.area * mm * mm * SPEC["t_total"]
        wall_solid = (base_mod.wall_ring(bp, mm, "tray").area * mm * mm
                      * SPEC["wall"]["h"])
        vol_parts = sum(p["volume_mm3"] for p in parts)
        assert abs(vol_parts - (floor_solid + wall_solid)) \
            / (floor_solid + wall_solid) < 0.005, (base, vol_parts)
        assert vol_parts > floor_solid * 1.1   # the wall is really there
        print(f"OK  tray {base} {L}: max z {max(zs)}, manifold ok, vol "
              f"{vol_parts/1000:.1f} cm3 (floor-only {floor_solid/1000:.1f})")


def test_tray_not_mirrored():
    # color blob in the LEFT half + small dark anchor right (becomes Outline)
    img = np.zeros((200, 400, 4), np.uint8)
    img[40:160, 30:170] = [200, 60, 50, 255]
    img[80:120, 330:370] = [20, 20, 20, 255]
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, "PNG")
    rgba2, alpha2 = palette.load_rgba(buf.getvalue())
    clusters2 = palette.extract_clusters(rgba2, alpha2)
    groups2 = palette.suggest_groups(clusters2)
    color_name = groups2[1]["name"]

    mm, bp, data, parts, manifold, bw = _build(
        "disc", rgba2, alpha2, groups2, clusters2)
    assert manifold["ok"], manifold
    H2, W2 = alpha2.shape
    center_mm = W2 / 2.0 * mm
    xs = [v[0] for v in _verts_by_part(data)[color_name]]
    assert xs, "color part missing from the 3MF"
    assert max(xs) < center_mm, (max(xs), center_mm)  # mirrored would flip right
    print(f"OK  tray not mirrored: {color_name} verts x<= "
          f"{max(xs):.1f} mm, canvas center {center_mm:.1f} mm")


if __name__ == "__main__":
    test_tray_bases()
    test_tray_not_mirrored()
