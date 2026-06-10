"""POST /api/compose router - sign text+logo composition. See ../CONTRACT.md.

Self-contained so app.py only needs:
    app.include_router(compose_api.make_router(_images))
The router writes composed sessions into the shared images store in the same
shape analyze uses ({ts, rgba, alpha, clusters, name}) so /api/generate picks
them up unchanged. No 'raw' key: re-analysis-by-imageId with a bg doesn't
apply to composed art (it was born transparent).
"""
import re
import time
import uuid

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from pipeline import compose, palette

TTL_S = 3600
MAX_UPLOAD = 20 * 1024 * 1024
MAX_LINE_CHARS = 24
# mirror app.py's auto background handling for logos (no pick-loop here)
OPAQUE_TRIGGER = 0.995
AUTO_BG_UNIFORMITY = 0.5
BG_TOL_DEFAULT = 32

SHAPES = ("rect", "pill", "pennant")
PLACEMENTS = ("left", "right", "above")


def _slug(text):
    """Mirror app.py's _safe_stem, applied to the sign text."""
    s = re.sub(r"[^A-Za-z0-9_-]+", "-", text).strip("-").lower()
    return s[:40] or "sign"


def _parse_hex(s):
    s = s.lstrip("#")
    if len(s) != 6:
        raise HTTPException(400, "text_color must be a 6-digit hex color.")
    try:
        return [int(s[i:i + 2], 16) for i in (0, 2, 4)]
    except ValueError:
        raise HTTPException(400, "text_color must be a 6-digit hex color.")


def _sign_groups(clusters):
    """Sign-specific suggestion: the plaque prints in the Outline slot, so any
    cluster defaulted there would print in the plaque's filament and vanish
    into it. Leave Outline empty (the plaque IS its geometry — generate allows
    an empty Outline group whenever a base is present) and spread the clusters
    over the color slots, lumping the tail into Color 3."""
    groups = [{"name": "Outline", "clusterIds": [], "display": [10, 10, 10]}]
    slots = [[], [], []]
    for i, c in enumerate(clusters):
        slots[min(i, 2)].append(c)
    for i, cs in enumerate(s for s in slots if s):
        groups.append({"name": f"Color {i + 1}",
                       "clusterIds": [c["id"] for c in cs],
                       "display": cs[0]["rgb"]})
    return groups


def _prepare_logo(data):
    """Decode + auto-remove a uniform background; demand transparency."""
    arr = palette.decode_rgba(data)
    if palette.opaque_share(arr) > OPAQUE_TRIGGER:
        color, uniformity = palette.detect_border_bg(arr)
        if uniformity >= AUTO_BG_UNIFORMITY:
            arr = palette.remove_background(arr, color, BG_TOL_DEFAULT)
    if palette.opaque_share(arr) > OPAQUE_TRIGGER:
        raise palette.PaletteError(
            "logo needs a transparent background - export it as a "
            "transparent PNG.")
    rgba, _ = palette.crop_to_content(arr)
    return rgba


def make_router(images_store):
    router = APIRouter()

    @router.post("/api/compose")
    def compose_sign(text: str = Form(""), font: str = Form("archivo"),
                     shape: str = Form("rect"),
                     text_color: str = Form("111111"),
                     logo: UploadFile = File(None),
                     logo_placement: str = Form(None)):
        cutoff = time.time() - TTL_S
        for k in [k for k, v in images_store.items() if v["ts"] < cutoff]:
            del images_store[k]

        lines = [ln.strip() for ln in text.split("\n")]
        if len(lines) > 2:
            raise HTTPException(400, "Sign text is at most 2 lines.")
        if any(not ln for ln in lines):
            raise HTTPException(400, "Sign text needs at least 1 character "
                                     "per line.")
        for ln in lines:
            if len(ln) > MAX_LINE_CHARS:
                raise HTTPException(
                    400, f'Line "{ln[:MAX_LINE_CHARS]}..." is too long - '
                         f"{MAX_LINE_CHARS} characters max per line.")
        if font not in compose.FONTS:
            raise HTTPException(400, f"Unknown font '{font}' - use one of: "
                                     f"{', '.join(sorted(compose.FONTS))}.")
        if shape not in SHAPES:
            raise HTTPException(400, f"Unknown shape '{shape}' - use one of: "
                                     f"{', '.join(SHAPES)}.")
        color = _parse_hex(text_color)

        logo_rgba = None
        if logo is not None:
            if logo_placement not in PLACEMENTS:
                raise HTTPException(
                    400, "logo_placement is required with a logo - "
                         f"{', '.join(PLACEMENTS)}.")
            data = logo.file.read(MAX_UPLOAD + 1)
            if len(data) > MAX_UPLOAD:
                raise HTTPException(400, "Logo too large (20 MB max).")
            try:
                logo_rgba = _prepare_logo(data)
            except palette.PaletteError as e:
                raise HTTPException(400, str(e))

        canvas = compose.compose_sign("\n".join(lines), font, shape,
                                      tuple(color), logo_rgba,
                                      logo_placement or "left")
        try:
            rgba, alpha = palette.crop_to_content(canvas)
        except palette.PaletteError as e:
            raise HTTPException(400, str(e))

        clusters = palette.extract_clusters(rgba, alpha)
        image_id = str(uuid.uuid4())
        images_store[image_id] = {"ts": time.time(), "rgba": rgba,
                                  "alpha": alpha, "clusters": clusters,
                                  "name": _slug(text)}
        return {
            "imageId": image_id,
            "width_px": int(alpha.shape[1]),
            "height_px": int(alpha.shape[0]),
            "thumbnail": palette.thumbnail_data_url(rgba),
            "clusters": clusters,
            "suggestedGroups": _sign_groups(clusters),
            "background": {"applied": False, "color": None,
                           "tolerance": None, "auto": False},
        }

    return router
