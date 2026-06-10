"""FastAPI server wrapping the PNG -> 3MF pipeline. See ../CONTRACT.md."""
import time
import uuid
from pathlib import Path
from typing import List, Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from pipeline import (palette, trace as trace_mod, build3mf, metrics, svggen,
                      base as base_mod)

TTL_S = 3600
MAX_UPLOAD = 20 * 1024 * 1024

app = FastAPI(title="png-to-3mf")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"],
                   allow_methods=["*"], allow_headers=["*"])

_images = {}  # imageId -> {ts, rgba, alpha, clusters}
_jobs = {}    # jobId -> {ts, data, product}


def _prune(store):
    cutoff = time.time() - TTL_S
    for k in [k for k, v in store.items() if v["ts"] < cutoff]:
        del store[k]


class Group(BaseModel):
    name: str
    clusterIds: List[int]
    display: List[int] = Field(min_length=3, max_length=3)


class GenerateReq(BaseModel):
    imageId: str
    product: Literal["bookmark", "coaster"]
    length_mm: float = Field(gt=10, le=250)
    base: Literal["none", "disc", "square"] = "none"
    groups: List[Group] = Field(min_length=2, max_length=4)


@app.post("/api/analyze")
def analyze(file: UploadFile = File(...)):
    _prune(_images)
    data = file.file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(400, "File too large (20 MB max).")
    try:
        rgba, alpha = palette.load_rgba(data)
    except palette.PaletteError as e:
        raise HTTPException(400, str(e))
    clusters = palette.extract_clusters(rgba, alpha)
    image_id = str(uuid.uuid4())
    _images[image_id] = {"ts": time.time(), "rgba": rgba, "alpha": alpha,
                         "clusters": clusters}
    return {
        "imageId": image_id,
        "width_px": int(alpha.shape[1]),
        "height_px": int(alpha.shape[0]),
        "thumbnail": palette.thumbnail_data_url(rgba),
        "clusters": clusters,
        "suggestedGroups": palette.suggest_groups(clusters),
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
    if sorted(used) != sorted(have):
        raise HTTPException(400, "Every color cluster must be assigned to "
                                 "exactly one group.")
    if not req.groups[0].clusterIds:
        raise HTTPException(400, "The Outline group needs at least one color.")
    if req.base != "none" and req.product != "coaster":
        raise HTTPException(400, "Base shapes are only available for coasters.")
    groups = [g.model_dump() for g in req.groups if g.clusterIds]

    mm = base_mod.art_scale(req.base, img["alpha"], req.length_mm)
    traced = trace_mod.trace(img["rgba"], img["alpha"], groups,
                             img["clusters"], mm_per_px=mm)
    base_poly = base_mod.make_base(req.base, img["alpha"], mm, req.length_mm)
    data, parts, manifold, build_warnings = build3mf.build(
        traced, req.product, f"{req.product} from png-to-3mf",
        base_poly=base_poly)

    displays = {g["name"]: g["display"] for g in groups}
    fid = metrics.fidelity(traced)
    job_id = str(uuid.uuid4())
    _jobs[job_id] = {"ts": time.time(), "data": data, "product": req.product}

    islands = (1 if base_poly is not None
               else len(traced["sil"].geoms))
    warnings = traced["warnings"] + build_warnings
    if islands > 1:
        msg = (f"artwork silhouette is {islands} disconnected pieces - "
               f"they will print as {islands} loose parts")
        if req.product == "coaster":
            msg += "; add a disc or square base to connect them"
        warnings.append(msg)

    if base_poly is not None:
        bx0, by0, bx1, by1 = base_poly.bounds
        dims_x, dims_y = (bx1 - bx0) * mm, (by1 - by0) * mm
    else:
        dims_x, dims_y = traced["W"] * mm, traced["H"] * mm
    p = build3mf.PRODUCTS[req.product]
    by_name = {pt["name"]: pt for pt in parts}
    return {
        "jobId": job_id,
        "svg": svggen.render_svg(traced, displays, base_poly=base_poly),
        "dims": {"x_mm": round(dims_x, 1),
                 "y_mm": round(dims_y, 1),
                 "z_mm": p["t_total"]},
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
    }


@app.get("/api/download/{job_id}")
def download(job_id: str):
    job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Download expired - please regenerate.")
    return Response(
        job["data"],
        media_type="application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        headers={"Content-Disposition":
                 f'attachment; filename="{job["product"]}.3mf"'})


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
