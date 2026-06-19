"""FastAPI server wrapping the PNG -> 3MF pipeline. See ../CONTRACT.md."""
import re
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
from pathlib import Path
from typing import List, Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import compose_api
from pipeline import (palette, trace as trace_mod, build3mf, metrics, svggen,
                      base as base_mod, products)

TTL_S = 3600
MAX_UPLOAD = 20 * 1024 * 1024
GEN_TIMEOUT_S = 90
_gen_pool = ThreadPoolExecutor(max_workers=2)

app = FastAPI(title="2DIN3D")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"],
                   allow_methods=["*"], allow_headers=["*"])

_images = {}  # imageId -> {ts, rgba, alpha, clusters}
_jobs = {}    # jobId -> {ts, data, product}

# /api/compose (sign text+logo) shares the image session store
app.include_router(compose_api.make_router(_images))


# beyond the TTL, cap entry count: each image session can hold raw PNG (20 MB)
# + rgba/alpha arrays (~13 MB at the decode cap), so an unbounded store OOMs
# small deploy instances long before the hour is up
MAX_STORE = 64


def _prune(store):
    cutoff = time.time() - TTL_S
    for k in [k for k, v in store.items() if v["ts"] < cutoff]:
        del store[k]
    while len(store) > MAX_STORE:
        del store[min(store, key=lambda k: store[k]["ts"])]


class Group(BaseModel):
    name: str
    clusterIds: List[int]
    display: List[int] = Field(min_length=3, max_length=3)


class GenerateReq(BaseModel):
    imageId: str
    product: Literal["bookmark", "coaster", "keychain", "bagtag", "sign",
                     "tray"]
    length_mm: float = Field(gt=10, le=250)
    base: Literal["none", "disc", "square", "octagon", "rect", "pill",
                  "pennant"] = "none"
    holes: bool = False
    groups: List[Group] = Field(min_length=2, max_length=4)
    discardedClusterIds: List[int] = []
    extra_smooth: bool = False


OPAQUE_TRIGGER = 0.995       # treat as "no real transparency" above this
# auto-remove when the dominant color is the MAJORITY of the border. Artwork
# touching the image edge (pandemonium badge) pollutes the border sample, so
# demanding high uniformity just creates picker friction - a wrong auto-guess
# is a one-click ADJUST, and edge-connected flood fill can't eat enclosed art.
AUTO_BG_UNIFORMITY = 0.5
BG_TOL_DEFAULT = 32


def _safe_stem(filename):
    stem = Path(filename or "").stem
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", stem).strip("-").lower()
    return stem[:40] or "artwork"


def _parse_hex(s):
    s = s.lstrip("#")
    if len(s) != 6:
        raise HTTPException(400, "bg must be a 6-digit hex color.")
    try:
        return [int(s[i:i + 2], 16) for i in (0, 2, 4)]
    except ValueError:
        raise HTTPException(400, "bg must be a 6-digit hex color.")


@app.post("/api/analyze")
def analyze(file: UploadFile = File(None), imageId: str = Form(None),
            bg: str = Form(None), bg_tol: int = Form(BG_TOL_DEFAULT),
            remove_enclosed_bg: bool = Form(False)):
    _prune(_images)
    if file is not None:
        data = file.file.read(MAX_UPLOAD + 1)
        if len(data) > MAX_UPLOAD:
            raise HTTPException(400, "File too large (20 MB max).")
        name = _safe_stem(file.filename)
    elif imageId and imageId in _images and "raw" in _images[imageId]:
        data = _images[imageId]["raw"]
        name = _images[imageId].get("name", "artwork")
    else:
        raise HTTPException(400, "Upload a file (or re-analyze a previous "
                                 "imageId before it expires).")
    bg_tol = max(0, min(128, bg_tol))

    try:
        arr = palette.decode_rgba(data)
        background = {"applied": False, "color": None,
                      "tolerance": None, "auto": False}
        if bg is not None:
            color = _parse_hex(bg)
            arr = palette.remove_background(arr, color, bg_tol)
            background = {"applied": True, "color": color,
                          "tolerance": bg_tol, "auto": False}
        elif palette.opaque_share(arr) > OPAQUE_TRIGGER:
            suggested, uniformity = palette.detect_border_bg(arr)
            if uniformity >= AUTO_BG_UNIFORMITY:
                arr = palette.remove_background(arr, suggested, BG_TOL_DEFAULT)
                background = {"applied": True, "color": suggested,
                              "tolerance": BG_TOL_DEFAULT, "auto": True}
            if not background["applied"] or \
                    palette.opaque_share(arr) > OPAQUE_TRIGGER:
                # can't decide for the user - ask them to pick the background
                image_id = str(uuid.uuid4())
                _images[image_id] = {"ts": time.time(), "raw": data,
                                     "name": name}
                return {
                    "imageId": image_id,
                    "needsBackgroundPick": True,
                    "thumbnail": palette.thumbnail_data_url(arr),
                    "width_px": int(arr.shape[1]),
                    "height_px": int(arr.shape[0]),
                    "suggestedBg": suggested,
                }
        if remove_enclosed_bg and background["applied"]:
            arr = palette.remove_enclosed_background(
                arr, background["color"], background["tolerance"])
        rgba, alpha = palette.crop_to_content(arr)
    except palette.PaletteError as e:
        raise HTTPException(400, str(e))

    clusters = palette.extract_clusters(rgba, alpha)
    image_id = str(uuid.uuid4())
    _images[image_id] = {"ts": time.time(), "raw": data, "rgba": rgba,
                         "alpha": alpha, "clusters": clusters, "name": name}
    return {
        "imageId": image_id,
        "width_px": int(alpha.shape[1]),
        "height_px": int(alpha.shape[0]),
        "thumbnail": palette.thumbnail_data_url(rgba),
        "clusters": clusters,
        "suggestedGroups": palette.suggest_groups(clusters),
        "background": background,
    }


@app.post("/api/generate")
def generate(req: GenerateReq):
    _prune(_images)
    _prune(_jobs)
    img = _images.get(req.imageId)
    if img is None:
        raise HTTPException(404, "Image session expired - please re-upload.")
    have = {c["id"] for c in img["clusters"]}
    used = [cid for g in req.groups for cid in g.clusterIds]
    discarded = req.discardedClusterIds
    if sorted(used + discarded) != sorted(have):
        raise HTTPException(400, "Every color cluster must be assigned to "
                                 "exactly one group or discarded.")
    # With a base the Outline part's geometry IS the base (base - colors), so
    # an empty Outline group is fine - required, even, for a dark-text-only
    # sign, where pinning the lone cluster to Outline would make the text
    # print in the plaque's filament and vanish.
    if req.base == "none" and not req.groups[0].clusterIds:
        raise HTTPException(400, "The Outline group needs at least one color.")
    spec = products.PRODUCTS[req.product]
    if req.base not in spec["bases"]:
        allowed = ", ".join(spec["bases"])
        if req.base == "none":
            raise HTTPException(
                400, f"A {req.product} needs a base shape - "
                     f"choose one of: {allowed}.")
        raise HTTPException(
            400, f"'{req.base}' is not a {req.product} base - "
                 f"choose one of: {allowed}.")
    if req.holes and not spec.get("corner_holes"):
        raise HTTPException(400, "Corner holes are only available for signs.")
    if not (spec["min_mm"] <= req.length_mm <= spec["max_mm"]):
        raise HTTPException(
            400, f"length_mm for a {req.product} must be between "
                 f"{spec['min_mm']} and {spec['max_mm']} mm.")
    # drop empty COLOR groups (slot numbering comes from request order), but
    # keep Outline even when empty: trace treats groups[0] as the outline and
    # the build/SVG key on the 'Outline' name
    groups = [g.model_dump() for i, g in enumerate(req.groups)
              if i == 0 or g.clusterIds]

    # hard time cap: the pipeline is bounded by the 1600 px decode cap, but a
    # pathological input must not hold a request thread forever. The worker
    # thread can't be killed, so it also gets the deadline and bails
    # cooperatively between stages - with only 2 pool workers, an orphaned
    # run burning minutes of CPU degrades every other request.
    deadline = time.time() + GEN_TIMEOUT_S
    future = _gen_pool.submit(_run_pipeline, req, img, groups, deadline,
                              req.discardedClusterIds, req.extra_smooth)
    try:
        payload, data = future.result(timeout=GEN_TIMEOUT_S)
    except (FuturesTimeout, TimeoutError):
        raise HTTPException(
            504, f"Generation took longer than {GEN_TIMEOUT_S} s and was "
                 f"abandoned - try a smaller size or simpler artwork.")

    job_id = str(uuid.uuid4())
    _jobs[job_id] = {"ts": time.time(), "data": data, "product": req.product,
                     "name": img.get("name", "artwork")}
    return {"jobId": job_id, **payload}


def _run_pipeline(req, img, groups, deadline=None, discarded_ids=None, extra_smooth=False):
    """The CPU-heavy part of generate; runs in _gen_pool under GEN_TIMEOUT_S.

    deadline: cooperative cap, checked between stages (and inside trace's
    recovery loop) - past it the caller has already 504'd, so raising
    TimeoutError just stops the orphaned burn."""
    def check_deadline():
        if deadline is not None and time.time() > deadline:
            raise TimeoutError("generation deadline exceeded")

    mm = base_mod.art_scale(req.base, img["alpha"], req.length_mm,
                            product=req.product)
    traced = trace_mod.trace(img["rgba"], img["alpha"], groups,
                             img["clusters"], mm_per_px=mm, deadline=deadline,
                             discarded_ids=discarded_ids or [],
                             extra_smooth=extra_smooth)
    check_deadline()
    base_poly = base_mod.make_base(req.base, img["alpha"], mm, req.length_mm,
                                   product=req.product, holes=req.holes)
    data, parts, manifold, build_warnings = build3mf.build(
        traced, req.product, f"{req.product} from 2DIN3D",
        base_poly=base_poly)
    check_deadline()

    displays = {g["name"]: g["display"] for g in groups}
    fid = metrics.fidelity(traced)

    islands = (1 if base_poly is not None
               else len(traced["sil"].geoms))
    warnings = traced["warnings"] + build_warnings

    if base_poly is not None:
        bx0, by0, bx1, by1 = base_poly.bounds
        dims_x, dims_y = (bx1 - bx0) * mm, (by1 - by0) * mm
    else:
        dims_x, dims_y = traced["W"] * mm, traced["H"] * mm
    spec = products.PRODUCTS[req.product]
    z_mm = spec["t_total"] + (spec["wall"]["h"] if "wall" in spec else 0.0)
    by_name = {pt["name"]: pt for pt in parts}
    return {
        "svg": svggen.render_svg(
            traced, displays, base_poly=base_poly,
            wall_poly=base_mod.wall_ring(base_poly, mm, req.product)),
        "dims": {"x_mm": round(dims_x, 1),
                 "y_mm": round(dims_y, 1),
                 "z_mm": z_mm},
        "parts": [{"name": n, "display": displays[n],
                   "area_mm2": by_name[n]["area_mm2"],
                   "shells": by_name[n]["shells"]}
                  for n in traced["order"]],
        "metrics": {
            **fid,
            "smoothness_pct": metrics.smoothness(traced),
            "manifold_ok": manifold["ok"],
            "boundary_edges": manifold["boundary"],
            "duplicate_edges": manifold["dup"],
        },
        "islands": islands,
        "warnings": warnings,
        "notes": traced["notes"],
    }, data


@app.get("/api/download/{job_id}")
def download(job_id: str):
    job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Download expired - please regenerate.")
    fname = f'{job.get("name", "artwork")}-{job["product"]}.3mf'
    return Response(
        job["data"],
        media_type="application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# serve the built frontend if present (single-service deploy on Render)
_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if _dist.is_dir():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = _dist / path
        if path and f.is_file():
            return FileResponse(f)
        return FileResponse(_dist / "index.html")
