# API Contract — PNG → 3MF generator

Backend: FastAPI on `http://localhost:8000`. Frontend dev server proxies `/api` to it.
All errors return `{ "detail": "<human-readable message>" }` with 4xx/5xx status.

## POST /api/analyze
Multipart upload, field name `file` (PNG, transparent background required —
the silhouette comes from the alpha channel).

Response 200:
```json
{
  "imageId": "uuid",
  "width_px": 1118,
  "height_px": 398,
  "thumbnail": "data:image/png;base64,...",
  "clusters": [
    { "id": 0, "rgb": [10, 10, 10], "share": 0.42 }
  ],
  "suggestedGroups": [
    { "name": "Outline", "clusterIds": [0], "display": [10, 10, 10] },
    { "name": "Color 1", "clusterIds": [2, 4], "display": [200, 95, 60] }
  ]
}
```
- `clusters`: dominant colors extracted from opaque pixels (k-means, up to 8),
  sorted by share desc. `share` is fraction of opaque pixels.
- `suggestedGroups`: auto grouping into ≤4 filament slots. First group is always
  `Outline` (the darkest cluster(s)); up to 3 color groups follow.
- Errors: 400 if not a PNG, no alpha channel, fully transparent, or no
  transparent pixels (background not removed).

## POST /api/generate
JSON body:
```json
{
  "imageId": "uuid",
  "product": "bookmark",          // "bookmark" | "coaster"
  "length_mm": 240,               // longest side of the artwork bbox, mm
  "groups": [                     // 2-4 groups; index 0 MUST be the outline/backing
    { "name": "Outline", "clusterIds": [0], "display": [10, 10, 10] },
    { "name": "Color 1", "clusterIds": [2, 4], "display": [200, 95, 60] }
  ]
}
```
Every cluster id from analyze must appear in exactly one group.
Synchronous; takes ~5–30 s. Frontend shows a progress state.

Response 200:
```json
{
  "jobId": "uuid",
  "svg": "<svg ...>...</svg>",
  "dims": { "x_mm": 240.0, "y_mm": 85.4, "z_mm": 1.2 },
  "parts": [
    { "name": "Outline", "display": [10,10,10], "area_mm2": 8200.0, "shells": 3 }
  ],
  "metrics": {
    "black_over_color_mm2": 27.1,
    "color_over_black_mm2": 142.0,
    "max_lost_cluster_mm2": 0.8,
    "smoothness_pct": 1.4,          // % boundary vertices turning >30°; aim <= 2
    "manifold_ok": true,
    "boundary_edges": 0,
    "duplicate_edges": 0
  },
  "warnings": ["dropped 3 sub-printable Color 1 fragment(s)"]
}
```
- `svg`: layered true-scale preview (mm viewBox), render order Outline → colors,
  displayed in artwork orientation (NOT mirrored — mirroring happens only inside
  the 3MF). Render inline.
- `parts` are in 3MF part order — that's the order Bambu maps filaments
  (slot 1 = Outline/black backing).

## GET /api/download/{jobId}
Returns the `.3mf` (Content-Type `application/vnd.ms-package.3dmanufacturing-3dmodel+xml`,
Content-Disposition attachment, filename `<product>.3mf`).

## Product facts (for UI copy)
- Bookmark: 1.2 mm total, colors inlaid 0.6 mm in the front face. Default length 240 mm (max 250).
- Coaster: 4.3 mm total, colors inlaid 1.0 mm flush at the front face. Default length 95 mm.
- Both print front-face-down on a textured plate, no supports, 0.2 mm layers.
- Bambu AMS has 4 slots → max 4 groups (Outline + 3 colors).
- Filament assignment in Bambu Studio follows part order: slot order shown in `parts`.
