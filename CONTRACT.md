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

## POST /api/compose  (sign only)
Builds the sign artwork in-app — text (+ optional logo) rendered onto a
transparent canvas shaped for the chosen plaque — then runs the normal
analyze on it. Multipart form. Fields:
- `text` — required. 1–2 lines separated by `\n`, each line 1–24 chars after
  trimming. 400 if empty / >2 lines / a line is too long.
- `font` — `"archivo"` | `"nunito"` | `"zilla"` (default `"archivo"`).
  Bundled OFL fonts: Archivo Black (display sans), Nunito ExtraBold
  (rounded sans), Zilla Slab Bold (slab serif).
- `shape` — `"rect"` | `"pill"` | `"pennant"` (default `"rect"`). Drives the
  canvas aspect so the composition fills the plaque: rect/pill height =
  37.5% of width, pennant = 33% (its pointed end is kept clear of art).
- `text_color` — hex without `#` (default `111111`). Cosmetic only: it sets
  the cluster color for grouping/preview; the printed color is whatever
  filament the slot maps to.
- `logo` — optional PNG. Transparency preferred; a uniform background is
  auto-removed (same edge-connected removal as analyze). When the logo is
  opaque and its border is NOT uniform enough, compose returns 200 with the
  SAME needs-pick response analyze uses (`needsBackgroundPick: true`,
  `suggestedBg`, thumbnail of the logo) — the client shows the background
  picker on the logo and re-POSTs compose with the logo file again plus
  `logo_bg` (+ `logo_bg_tol`). The `imageId` in that response is ephemeral
  (compose is stateless about logos; the file is re-sent).
- `logo_bg` / `logo_bg_tol` — explicit logo background cut, hex without `#`
  and tolerance 0–128 (default 32); same semantics as analyze's `bg`/`bg_tol`
  (400 if it removes ~nothing or everything). Skips auto-detection.
- `logo_placement` — `"left"` | `"right"` | `"above"` (stacked, centered).
  Required when `logo` is sent, ignored otherwise. Text auto-sizes to fill
  the remaining area.

Response 200: exactly the analyze response (imageId, clusters,
suggestedGroups, thumbnail, background). Two differences from analyze:
`suggestedGroups` leaves the Outline group EMPTY and spreads all clusters
over the color slots — the plaque prints in the Outline slot, so a cluster
defaulted there (e.g. dark text) would print in the plaque's filament and
vanish into it. And `background` reports what happened to the LOGO's
background (the composed canvas is born transparent; `applied: false`
when there is no logo or it was already transparent) — the UI offers an
"adjust" affordance off it, like the upload flow. The session then flows
into `/api/generate` with `product: "sign"` and `base` = the same shape. The artwork stem for the download filename is slugified from `text`
(e.g. `staff-picks-sign.3mf`).

## POST /api/generate
JSON body:
```json
{
  "imageId": "uuid",
  "product": "bookmark",          // "bookmark" | "coaster" | "keychain" |
                                  // "bagtag" | "sign" | "tray"
  "length_mm": 240,               // see length semantics below
  "base": "none",                 // footprint shape; allowed values depend on
                                  // the product (see Product facts) — 400 on
                                  // a shape the product doesn't support
  "holes": false,                 // sign only: corner hanging holes (4 mm dia,
                                  // one per plaque corner). 400 if true on
                                  // any other product
  "groups": [                     // 2-4 groups; index 0 MUST be the outline/backing
    { "name": "Outline", "clusterIds": [0], "display": [10, 10, 10] },
    { "name": "Color 1", "clusterIds": [2, 4], "display": [200, 95, 60] }
  ]
}
```
Length semantics by product:
- bookmark, coaster with `base: "none"` — longest side of the artwork.
- coaster with a base — the BASE size (disc diameter / square side); artwork
  auto-scales to fit inside a 3 mm rim margin.
- keychain, bagtag — the base size (disc diameter / square side), excluding
  the hanger lug, which extends beyond it. The hole punches through all
  layers. A base is mandatory (`"none"` is a 400).
- sign — the plaque WIDTH; height follows the shape aspect (see compose).
  Artwork fits inside a 10 mm margin (clears the optional corner holes).
- tray — the OUTER footprint (disc diameter / octagon across-flats, max 250
  to fit the 256 mm plate). Art inlays into the floor inside the walls with
  a 5 mm margin. A base is mandatory.
`base` is optional and defaults to `"none"` (only valid where the product
allows it). Every cluster id from analyze must appear in exactly one group.
The Outline group (index 0) may be EMPTY when a base is present — the base
itself gives the Outline part its geometry. Without a base it must hold at
least one cluster (400 otherwise).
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
                                    // coasters). With a base it is always 1
                                    // (so always 1 for keychain/bagtag/sign/
                                    // tray, whose bases are mandatory).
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
  as the bottom layer (Outline color) and `dims` reflect the base size (for the
  keychain/bagtag the lug + hole are part of that bottom layer; for the tray the
  wall ring is).
- `dims.z_mm` is the slab thickness — except the tray, where it is floor + wall
  (3.0 + 13.0 = 16.0).
- `parts` are in 3MF part order — that's the order Bambu maps filaments
  (slot 1 = Outline/black backing).

## GET /api/download/{jobId}
Returns the `.3mf` (Content-Type `application/vnd.ms-package.3dmanufacturing-3dmodel+xml`,
Content-Disposition attachment, filename `<artwork-stem>-<product>.3mf`,
e.g. `blacksheep-coaster.3mf`).

## Product facts (for UI copy)
Single source of truth: `backend/pipeline/products.py`. UI mirror: `PRODUCT_SPECS` in App.tsx.

| product  | inlay / total mm | length_mm min–max (default) | bases                  | extras |
|----------|------------------|-----------------------------|------------------------|--------|
| bookmark | 0.6 / 1.2        | 80–250 (150)                | none                   | — |
| coaster  | 1.0 / 4.3        | 60–150 (95)                 | none, disc, square     | — |
| keychain | 0.8 / 2.4        | 35–60 (45)                  | disc, square (required)| lug + 5 mm ring hole |
| bagtag   | 0.8 / 2.4        | 50–90 (70)                  | disc, square (required)| lug + 14×4 mm strap slot |
| sign     | 0.8 / 3.0        | 100–220 (160)               | rect, pill, pennant (required) | in-app compose; optional corner holes |
| tray     | 0.8 / 3.0 floor  | 150–250 (220)               | disc, octagon (required)| 13 mm walls (2.5 mm thick), art faces UP |

- Everything except the tray prints front-face-down on a textured plate (art
  mirrored in X inside the 3MF). The tray prints floor-down with the art
  inlaid face-UP into the floor interior — NOT mirrored.
- No supports, 0.2 mm layers, 0.4 mm nozzle.
- Bambu AMS has 4 slots → max 4 groups (Outline + 3 colors). The tray wall and
  the keychain/bagtag/sign base print in the Outline slot.
- Filament assignment in Bambu Studio follows part order: slot order shown in `parts`.
