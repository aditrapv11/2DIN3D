"""Apples-to-apples port check: original hand-tuned palette through the new
generalized trace. Validated numbers: ~27 mm2 black-over-color, ~142 mm2
color-over-black, no recoverable cluster > 1 mm2, smoothness 0-2%."""
import json
from pathlib import Path

from pipeline import palette, trace as trace_mod, build3mf, metrics

SRC = Path.home() / "Downloads" / "mulletfish.png"
rgba, alpha = palette.load_rgba(SRC.read_bytes())

clusters = [
    {"id": 0, "rgb": [10, 10, 10], "share": 0.3},
    {"id": 1, "rgb": [200, 95, 60], "share": 0.4},
    {"id": 2, "rgb": [195, 40, 40], "share": 0.1},
    {"id": 3, "rgb": [130, 35, 35], "share": 0.05},
    {"id": 4, "rgb": [205, 130, 130], "share": 0.1},
    {"id": 5, "rgb": [235, 235, 235], "share": 0.05},
]
groups = [
    {"name": "Outline", "clusterIds": [0], "display": [10, 10, 10]},
    {"name": "Body", "clusterIds": [1, 2, 3], "display": [200, 95, 60]},
    {"name": "Accent", "clusterIds": [4], "display": [205, 130, 130]},
    {"name": "Eye", "clusterIds": [5], "display": [235, 235, 235]},
]

traced = trace_mod.trace(rgba, alpha, groups, clusters, 240.0)
print(f"part order: {traced['order']}")
for w in traced["warnings"]:
    print(f"  warn: {w}")
print(f"fidelity: {json.dumps(metrics.fidelity(traced))}")
print(f"smoothness: {metrics.smoothness(traced)}%")

data, parts, manifold, _ = build3mf.build(traced, "bookmark", "hand palette")
print(f"manifold: {json.dumps(manifold)}")
for p in parts:
    print(f"  {p['name']}: {p['shells']} shells, vol {p['volume_mm3']/1000:.2f} cm3")
Path(__file__).with_name("test_mullet_hand.3mf").write_bytes(data)
