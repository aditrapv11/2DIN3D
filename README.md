# 2DIN3D

2D in 3D — browser app (wordmark: PLATEPRESS) that turns a PNG illustration
(transparent background) into a multi-color, print-ready 3MF for a Bambu Lab
P1S with AMS (4 filament slots). Formerly `png-to-3mf`.
Six products (see the table in `CONTRACT.md`; registry in
`backend/pipeline/products.py`):
- **bookmark** — 1.2 mm, validated with the mullet fish
- **coaster** — 4.3 mm with flush 1.0 mm color inlays; optional disc /
  rounded-square base
- **keychain** — 2.4 mm disc/square fob with a hanger lug + 5 mm ring hole
- **bag tag** — same, bigger, with a 14×4 mm strap slot
- **sign** — 3 mm plaque (rect / pill / pennant) with in-app text+logo
  composition (`/api/compose`, 3 bundled OFL fonts) and optional corner
  hanging holes
- **dice tray** — 3 mm floor + 13 mm walls (disc / octagon), art inlaid
  face-UP into the floor interior

The conversion pipeline is a generalized port of the validated scripts in
`Downloads/mullet_build/` (see `HANDOFF.md` there for the full gotcha list).
Core invariant: black/Outline = silhouette − colors, so regions tile exactly.

## Layout
- `backend/` — FastAPI app + `pipeline/` (palette extraction, trace, 3MF build,
  base/plaque/lug/wall geometry, quality metrics, SVG preview) +
  `compose_api.py`/`pipeline/compose.py` (sign text+logo composer, fonts in
  `backend/fonts/`). Serves `frontend/dist` when built.
- `frontend/` — Vite + React + TS single-page flow: pick product → upload art
  (or compose sign text) → merge colors to 4 AMS slots → options + size →
  generate → flat SVG + three.js 3D preview / metrics → download.
- `CONTRACT.md` — the API contract both halves are built against.

Products with a mandatory base (keychain/bagtag/sign/tray) always print as one
piece. Without a base, artwork whose silhouette is disconnected prints as
loose pieces — the response's `islands` count + warning flags this.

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
`backend/test_mullet.py` (auto palette), `backend/test_mullet_handpalette.py`
(original hand-tuned palette), `backend/test_base.py` (base shapes + islands
guard), `backend/test_background.py` (background removal),
`backend/test_keychain.py` / `test_signbase.py` / `test_tray.py` (lug holes,
plaques + corner holes, walls + face-up layout) and `backend/test_compose.py`
(sign text/logo composition + validation).
The hand-palette run must stay at ≈26–27 mm² black-over-color, ≈140 mm²
color-over-black, smoothness ≤ 2%, manifold 0 boundary / 0 duplicate edges.
Coaster build self-checks: Σ part volumes == solid silhouette extrusion.
`render_3mf.py model.3mf [out.png] [--top]` renders for visual verification
(`--top` for the face-up tray).

## Print settings (validated)
0.4 nozzle, 0.2 mm layers, no supports, front face down on textured plate.
Parts map to filaments by order: slot 1 = Outline (black), then colors.
Slicer top view shows mirrored art — correct (art is pre-mirrored in X).
Exception: the dice tray prints floor-down, art faces up and is NOT mirrored.
"G-code path goes beyond plate boundaries" = drag the wipe tower onto the
plate, not a model problem.
