# png-to-3mf

Browser app that turns a PNG illustration (transparent background) into a
multi-color, print-ready 3MF for a Bambu Lab P1S with AMS (4 filament slots).
Two products: **bookmark** (1.2 mm, validated with the mullet fish) and
**coaster** (4.3 mm with flush 1.0 mm color inlays).

The conversion pipeline is a generalized port of the validated scripts in
`Downloads/mullet_build/` (see `HANDOFF.md` there for the full gotcha list).
Core invariant: black/Outline = silhouette − colors, so regions tile exactly.

## Layout
- `backend/` — FastAPI app + `pipeline/` (palette extraction, trace, 3MF build,
  quality metrics, SVG preview). Serves `frontend/dist` when built.
- `frontend/` — Vite + React + TS single-page flow: upload → merge colors to
  4 AMS slots → product + length → generate → preview/metrics → download.
- `CONTRACT.md` — the API contract both halves are built against.

## Run locally
```
cd backend
pip install -r requirements.txt
uvicorn app:app --port 8000
# dev frontend (proxies /api to :8000):
cd ../frontend && npm install && npm run dev
# or production-style: npm run build, then uvicorn serves everything at :8000
```

## Regression tests
`backend/test_mullet.py` (auto palette) and `backend/test_mullet_handpalette.py`
(original hand-tuned palette) run the pipeline on `Downloads/mulletfish.png`.
The hand-palette run must stay at ≈26–27 mm² black-over-color, ≈140 mm²
color-over-black, smoothness ≤ 2%, manifold 0 boundary / 0 duplicate edges.
Coaster build self-checks: Σ part volumes == solid silhouette extrusion.

## Print settings (validated)
0.4 nozzle, 0.2 mm layers, no supports, front face down on textured plate.
Parts map to filaments by order: slot 1 = Outline (black), then colors.
Slicer top view shows mirrored art — correct (art is pre-mirrored in X).
"G-code path goes beyond plate boundaries" = drag the wipe tower onto the
plate, not a model problem.
