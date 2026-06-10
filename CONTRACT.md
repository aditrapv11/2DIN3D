# API Contract — PNG → 3MF generator

Backend: FastAPI on `http://localhost:8000`. Frontend dev server proxies `/api` to it.
All errors return `{ "detail": "<human-readable message>" }` with 4xx/5xx status.

## POST /api/analyze
Multipart form. Fields:
- `file` — the PNG. Optional when `imageId` references a previous upload
  (re-analysis with different background settings, no re-upload).
- `imageId` — optional, a previous analyze's id.
- `bg` — optional background color to remove, hex without `#` (e.g. `ffffff`).
  Removal is edge-connected flood fill: only background touching the image
  border goes transparent; enclosed areas of the same color stay opaque
  (so a white sheep face inside a black badge survives).
- `bg_tol` — optional color tolerance for `bg` (Euclidean RGB distance,
  default 32, max 128).

Background handling when `bg` is NOT given and the PNG is (near-)fully opaque:
- If the border color is uniform (>=70%), the backend auto-removes it and the
  normal response's `background` block reports what it did.
- Otherwise it returns 200 with a "pick" response instead of clusters:
```json
{
  "imageId": "uuid",
  "needsBackgroundPick": true,
  "thumbnail": "data:image/png;base64,...",
  "width_px": 428, "height_px": 422,
  "suggestedBg": [255, 255, 255]
}
```
The frontend then shows a background picker (eyedropper on the thumbnail +
tolerance) and re-POSTs analyze with `imageId` + `bg` (+ `bg_tol`).
If an explicit `bg` removes (almost) nothing or removes everything, analyze
returns 400 with an actionable `detail`.

Normal response 200:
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
  ],
  "background": {
    "applied": false,            // true if a background was removed
    "color": null,               // [r,g,b] removed, when applied
    "tolerance": null,           // tolerance used, when applied
    "auto": false                // true when the backend auto-detected it
  }
}
```
When `background.applied` is true the UI should show a dismissible notice
("white background removed automatically") with an "adjust" affordance that
opens the same picker (pre-filled) and re-analyzes via `imageId`.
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
  "length_mm": 240,               // see length semantics below
  "base": "none",                 // "none" | "disc" | "square" — coaster only;
                                  // 400 if non-none with product=bookmark
  "groups": [                     // 2-4 groups; index 0 MUST be the outline/backing
    { "name": "Outline", "clusterIds": [0], "display": [10, 10, 10] },
    { "name": "Color 1", "clusterIds": [2, 4], "display": [200, 95, 60] }
  ]
}
```
Length semantics: with `base: "none"`, `length_mm` is the longest side of the
artwork. With a base, `length_mm` is the BASE size (disc diameter / square
side) and the artwork auto-scales to fit inside a fixed 3 mm rim margin.
`base` is optional and defaults to `"none"`.
Every cluster id from analyze must appear in exactly one group.
Synchronous; typically 2–10 s. Frontend shows a progress state with a
CANCEL button (client-side abort — the server discards the orphaned result).
The server abandons generations after **90 s** and returns 504 with an
actionable `detail`; the client should also enforce its own ~120 s abort as
a backstop. Uploads are downscaled to 1600 px on the longest side at
analyze time, which bounds normal generation well under the cap.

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
  "islands": 1,                     // disconnected silhouette piece count.
                                    // >1 without a base => model prints as
                                    // separate loose pieces; UI should surface
                                    // this prominently (and suggest a base for
                                    // coasters). With a base it is always 1.
                                    // The islands message is NOT duplicated in
                                    // warnings - the UI owns that messaging.
  "warnings": ["2 tiny Color 1 detail(s) are too small to print and will show in the outline/backing color instead"],
  "notes": ["rescued 3 small Color 1 detail(s) (1.6 mm² total) the tracer initially missed"]
}
```
- `warnings` are things the user may care about (lost detail); `notes` are
  benign info (render with quieter styling than warnings).
- `parts` come in SLOT ORDER: index 0 = the Outline group, then the color
  groups exactly as sent in the request's `groups` array. A group whose
  geometry ends up empty is omitted - match parts to slots by `name`, never
  by position, when displaying slot numbers.
- `svg`: layered true-scale preview (mm viewBox), render order Outline → colors,
  displayed in artwork orientation (NOT mirrored — mirroring happens only inside
  the 3MF). Render inline. When a base is requested, the base shape is included
  as the bottom layer (Outline color) and `dims` reflect the base size.
- `parts` are in 3MF part order — that's the order Bambu maps filaments
  (slot 1 = Outline/black backing).

## GET /api/download/{jobId}
Returns the `.3mf` (Content-Type `application/vnd.ms-package.3dmanufacturing-3dmodel+xml`,
Content-Disposition attachment, filename `<artwork-stem>-<product>.3mf`,
e.g. `blacksheep-coaster.3mf`).

## Product facts (for UI copy)
- Bookmark: 1.2 mm total, colors inlaid 0.6 mm in the front face. Default length 240 mm (max 250).
- Coaster: 4.3 mm total, colors inlaid 1.0 mm flush at the front face. Default length 95 mm.
- Both print front-face-down on a textured plate, no supports, 0.2 mm layers.
- Bambu AMS has 4 slots → max 4 groups (Outline + 3 colors).
- Filament assignment in Bambu Studio follows part order: slot order shown in `parts`.
