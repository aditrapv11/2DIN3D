"""Regression check: run the generalized pipeline on mulletfish.png and compare
against the validated hand-tuned mullet build (HANDOFF.md quality gates)."""
import json
import time
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf, metrics, svggen

SRC = Path.home() / "Downloads" / "mulletfish.png"

t0 = time.time()
rgba, alpha = palette.load_rgba(SRC.read_bytes())
clusters = palette.extract_clusters(rgba, alpha)
print("clusters:")
for c in clusters:
    print(f"  {c['id']}: rgb{tuple(c['rgb'])} {c['share']*100:.1f}%")
groups = palette.suggest_groups(clusters)
print("suggested groups:")
for g in groups:
    print(f"  {g['name']}: clusters {g['clusterIds']} display rgb{tuple(g['display'])}")

traced = trace_mod.trace(rgba, alpha, groups, clusters, 240.0)
print(f"\ntrace done in {time.time()-t0:.1f}s; part order: {traced['order']}")
for w in traced["warnings"]:
    print(f"  warn: {w}")

fid = metrics.fidelity(traced)
sm = metrics.smoothness(traced)
print(f"\nfidelity: {json.dumps(fid)}")
print(f"smoothness: {sm}% (gate <= 2%)")

data, parts, manifold, bw = build3mf.build(traced, "bookmark", "mullet regression")
for w in bw:
    print(f"  build warn: {w}")
print(f"manifold: {json.dumps(manifold)}")
for p in parts:
    print(f"  {p['name']}: {p['shells']} shells, area {p['area_mm2']} mm2, "
          f"vol {p['volume_mm3']/1000:.2f} cm3")

out = Path(__file__).parent / "test_mullet.3mf"
out.write_bytes(data)
displays = {g["name"]: g["display"] for g in groups}
svg = svggen.render_svg(traced, displays)
(Path(__file__).parent / "test_mullet.svg").write_text(svg, encoding="utf-8")
print(f"\nwrote {out} ({len(data)//1024} KB) in {time.time()-t0:.1f}s total")

# also exercise the coaster structure
data2, parts2, manifold2, _ = build3mf.build(traced, "coaster", "coaster test")
print(f"coaster manifold: {json.dumps(manifold2)}")
vol_solid = traced["sil"].area * traced["MM"]**2 * 4.3
vol_parts = sum(p["volume_mm3"] for p in parts2)
print(f"coaster volume check: parts {vol_parts/1000:.2f} cm3 vs "
      f"solid extrusion {vol_solid/1000:.2f} cm3")
