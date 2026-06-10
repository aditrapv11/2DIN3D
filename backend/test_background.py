"""Background-removal checks against Downloads/blacksheep.png (opaque white
background, black circular badge with enclosed white areas).

Must hold: auto-detect white border; edge flood fill removes ONLY the outside
white (enclosed whites stay opaque -> silhouette is one solid disc); the
result traces and builds into a manifold coaster without needing a base.
"""
import json
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf, metrics
from pipeline import base as base_mod

data = (Path.home() / "Downloads" / "blacksheep.png").read_bytes()
arr = palette.decode_rgba(data)
share = palette.opaque_share(arr)
print(f"{'OK ' if share > 0.995 else 'FAIL'} opaque share: {share:.4f}")

color, uniformity = palette.detect_border_bg(arr)
print(f"{'OK ' if uniformity >= 0.7 else 'FAIL'} border: rgb{tuple(color)} "
      f"uniformity {uniformity:.2f}")

arr2 = palette.remove_background(arr, color, 32)
share2 = palette.opaque_share(arr2)
# outside-of-circle white is ~21.5% of the canvas (1 - pi/4)
print(f"{'OK ' if 0.6 < share2 < 0.9 else 'FAIL'} opaque after removal: "
      f"{share2:.3f}")

rgba, alpha = palette.crop_to_content(arr2)
clusters = palette.extract_clusters(rgba, alpha)
groups = palette.suggest_groups(clusters)
print("clusters:", [(c["rgb"], c["share"]) for c in clusters])
print("groups:", [(g["name"], g["display"]) for g in groups])

mm = base_mod.art_scale("none", alpha, 95.0)
traced = trace_mod.trace(rgba, alpha, groups, clusters, mm_per_px=mm)
islands = len(traced["sil"].geoms)
print(f"{'OK ' if islands == 1 else 'FAIL'} islands: {islands} "
      f"(enclosed whites kept -> solid disc)")
fill = traced["sil"].area / (traced["W"] * traced["H"])
print(f"{'OK ' if 0.7 < fill < 0.85 else 'FAIL'} silhouette fills "
      f"{fill:.2f} of bbox (disc = pi/4 = 0.785)")

data3, parts, manifold, bw = build3mf.build(traced, "coaster", "blacksheep")
print(f"{'OK ' if manifold['ok'] and not bw else 'FAIL'} coaster manifold: "
      f"{json.dumps(manifold)}")
print(f"smoothness {metrics.smoothness(traced)}%  "
      f"fidelity {json.dumps(metrics.fidelity(traced))}")
Path(__file__).with_name("test_blacksheep.3mf").write_bytes(data3)
