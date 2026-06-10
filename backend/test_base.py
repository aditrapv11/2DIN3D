"""Base-shape + islands-guard checks.

1. Mullet coaster with disc and square bases: manifold clean, base-sized dims,
   slab volume check against the base area.
2. Synthetic two-blob artwork: silhouette reports 2 islands; a disc base
   connects it into one printable piece.
"""
import io
import json
import numpy as np
from PIL import Image
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf, metrics
from pipeline import base as base_mod

SRC = Path.home() / "Downloads" / "mulletfish.png"
rgba, alpha = palette.load_rgba(SRC.read_bytes())
clusters = palette.extract_clusters(rgba, alpha)
groups = palette.suggest_groups(clusters)

L = 95.0
for kind in ["disc", "square"]:
    mm = base_mod.art_scale(kind, alpha, L)
    traced = trace_mod.trace(rgba, alpha, groups, clusters, mm_per_px=mm)
    bp = base_mod.make_base(kind, alpha, mm, L)
    data, parts, manifold, bw = build3mf.build(traced, "coaster", "t",
                                               base_poly=bp)
    x0, y0, x1, y1 = bp.bounds
    dims = ((x1 - x0) * mm, (y1 - y0) * mm)
    vol_parts = sum(p["volume_mm3"] for p in parts)
    vol_solid = bp.area * mm * mm * 4.3
    ok = (manifold["ok"] and not bw
          and abs(dims[0] - L) < 0.05 and abs(dims[1] - L) < 0.05
          and abs(vol_parts - vol_solid) / vol_solid < 0.001)
    print(f"{'OK ' if ok else 'FAIL'} mullet coaster {kind}: "
          f"dims {dims[0]:.1f}x{dims[1]:.1f}, manifold={manifold['ok']}, "
          f"vol {vol_parts/1000:.2f} vs solid {vol_solid/1000:.2f} cm3, "
          f"smooth {metrics.smoothness(traced)}%")

# synthetic disconnected artwork: two flat-color blobs
img = np.zeros((200, 400, 4), np.uint8)
img[40:160, 30:170] = [200, 60, 50, 255]    # red block
img[40:160, 230:370] = [40, 80, 200, 255]   # blue block
buf = io.BytesIO()
Image.fromarray(img).save(buf, "PNG")
rgba2, alpha2 = palette.load_rgba(buf.getvalue())
clusters2 = palette.extract_clusters(rgba2, alpha2)
groups2 = palette.suggest_groups(clusters2)

mm2 = base_mod.art_scale("none", alpha2, L)
traced2 = trace_mod.trace(rgba2, alpha2, groups2, clusters2, mm_per_px=mm2)
n_islands = len(traced2["sil"].geoms)
print(f"{'OK ' if n_islands == 2 else 'FAIL'} two-blob islands: {n_islands}")

mm2 = base_mod.art_scale("disc", alpha2, L)
traced2 = trace_mod.trace(rgba2, alpha2, groups2, clusters2, mm_per_px=mm2)
bp2 = base_mod.make_base("disc", alpha2, mm2, L)
data2, parts2, manifold2, bw2 = build3mf.build(traced2, "coaster", "t",
                                               base_poly=bp2)
outline_shells = next(p["shells"] for p in parts2 if p["name"] == "Outline")
print(f"{'OK ' if manifold2['ok'] and not bw2 else 'FAIL'} two-blob disc base: "
      f"manifold={manifold2['ok']}, outline shells={outline_shells}, "
      f"warns={len(bw2)}")
