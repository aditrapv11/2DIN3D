"""Sign composer checks.

1. Single line in each bundled font: sane ink coverage, roughly centered.
2. Two lines stack taller than one.
3. Logo placements (mulletfish): logo and text occupy disjoint column/row
   bands, told apart by chroma - text is pure gray, the logo is colorful.
4. Router validation paths 400 with actionable details; happy path returns
   the analyze response shape.
5. Composed output round-trips through the cluster extractor.
"""
import numpy as np
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

import compose_api
from pipeline import compose, palette

LOGO_BYTES = (Path.home() / "Downloads" / "mulletfish.png").read_bytes()
LOGO_RGBA, _ = palette.load_rgba(LOGO_BYTES)
DARK = (17, 17, 17)

_app = FastAPI()
_app.include_router(compose_api.make_router({}))
client = TestClient(_app)


def _mask(arr):
    return arr[..., 3] > 128


def _runs(occupied, min_gap=55):
    """Maximal occupied index ranges separated by gaps >= min_gap.

    min_gap sits between the largest inter-letter ink gap observed at
    text-only scale (~48 px) and the composer's logo<->text gap (>=64 px)."""
    idx = np.where(occupied)[0]
    runs, start = [], idx[0]
    for a, b in zip(idx, idx[1:]):
        if b - a > min_gap:
            runs.append((start, a))
            start = b
    runs.append((start, idx[-1]))
    return runs


def _chroma_share(arr, rows=slice(None), cols=slice(None)):
    """Fraction of opaque pixels in the window that are visibly colorful."""
    sub = arr[rows, cols]
    rgb = sub[..., :3][_mask(sub)].astype(int)
    return float(((rgb.max(1) - rgb.min(1)) > 40).mean())


def test_single_line_each_font():
    for fid in compose.FONTS:
        arr = compose.compose_sign("STAFF PICKS", fid, "rect", DARK)
        m = _mask(arr)
        cov = m.mean()
        assert 0.02 < cov < 0.60, (fid, cov)
        H, W = m.shape
        ys, xs = np.where(m)
        cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
        assert abs(cx - W / 2) < 0.12 * W, (fid, cx, W)
        assert abs(cy - H / 2) < 0.12 * H, (fid, cy, H)


def test_two_lines_taller():
    def bbox_h(arr):
        ys, _ = np.where(_mask(arr))
        return ys.max() - ys.min()
    one = compose.compose_sign("RELEASES", "archivo", "rect", DARK)
    two = compose.compose_sign("NEW\nRELEASES", "archivo", "rect", DARK)
    assert bbox_h(two) > bbox_h(one), (bbox_h(one), bbox_h(two))


def test_logo_side_placements():
    text_only = compose.compose_sign("STAFF", "archivo", "rect", DARK)
    assert len(_runs(_mask(text_only).any(axis=0))) == 1

    for placement in ("left", "right"):
        arr = compose.compose_sign("STAFF", "archivo", "rect", DARK,
                                   LOGO_RGBA, placement)
        runs = _runs(_mask(arr).any(axis=0))
        assert len(runs) == 2, (placement, runs)
        chromas = [_chroma_share(arr, cols=slice(a, b + 1)) for a, b in runs]
        logo_i = 0 if placement == "left" else 1
        assert chromas[logo_i] > 0.05, (placement, chromas)      # the logo
        assert chromas[1 - logo_i] < 0.01, (placement, chromas)  # gray text


def test_logo_above():
    arr = compose.compose_sign("STAFF", "archivo", "rect", DARK,
                               LOGO_RGBA, "above")
    runs = _runs(_mask(arr).any(axis=1))
    assert len(runs) == 2, runs
    assert _chroma_share(arr, rows=slice(runs[0][0], runs[0][1] + 1)) > 0.05
    assert _chroma_share(arr, rows=slice(runs[1][0], runs[1][1] + 1)) < 0.01


def test_validation():
    bad = [
        ({"text": ""}, None),                                 # empty
        ({"text": "A\nB\nC"}, None),                          # 3 lines
        ({"text": "X" * 25}, None),                           # too long
        ({"text": "HI", "font": "comicsans"}, None),          # bad font
        ({"text": "HI", "shape": "blob"}, None),              # bad shape
        ({"text": "HI", "text_color": "zzz"}, None),          # bad color
        ({"text": "HI"},                                      # no placement
         {"logo": ("m.png", LOGO_BYTES, "image/png")}),
        ({"text": "HI", "logo_placement": "under"},           # bad placement
         {"logo": ("m.png", LOGO_BYTES, "image/png")}),
    ]
    for data, files in bad:
        r = client.post("/api/compose", data=data, files=files)
        assert r.status_code == 400, (data, r.status_code, r.text)
        assert r.json()["detail"], data


def test_happy_path_response_shape():
    r = client.post(
        "/api/compose",
        data={"text": "STAFF PICKS", "font": "zilla", "shape": "pennant",
              "logo_placement": "left"},
        files={"logo": ("m.png", LOGO_BYTES, "image/png")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"imageId", "width_px", "height_px", "thumbnail",
                         "clusters", "suggestedGroups", "background"}
    assert body["background"] == {"applied": False, "color": None,
                                  "tolerance": None, "auto": False}
    assert body["thumbnail"].startswith("data:image/png;base64,")
    assert body["clusters"] and body["suggestedGroups"]
    assert body["suggestedGroups"][0]["name"] == "Outline"


def _opaque_busy_logo():
    """Opaque PNG whose border can't be auto-cut: three full-bleed background
    stripes, so no border color reaches the 0.5 auto-removal majority (red and
    blue ~0.42 each); black disc as the actual art."""
    import io
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (300, 300), (220, 40, 40))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 100, 300, 199], fill=(40, 180, 60))
    d.rectangle([0, 200, 300, 300], fill=(50, 80, 220))
    d.ellipse([110, 90, 190, 210], fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_logo_background_pick():
    logo = _opaque_busy_logo()
    # opaque + un-cuttable border -> the analyze-style needs-pick response
    r = client.post("/api/compose",
                    data={"text": "HI", "logo_placement": "left"},
                    files={"logo": ("busy.png", logo, "image/png")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("needsBackgroundPick") is True, body
    assert {"imageId", "thumbnail", "width_px", "height_px",
            "suggestedBg"} <= set(body)
    # explicit cut of one stripe -> composed, reported as a manual cut
    r = client.post("/api/compose",
                    data={"text": "HI", "logo_placement": "left",
                          "logo_bg": "dc2828", "logo_bg_tol": "32"},
                    files={"logo": ("busy.png", logo, "image/png")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "needsBackgroundPick" not in body
    assert body["background"]["applied"] is True
    assert body["background"]["color"] == [220, 40, 40]
    assert body["background"]["auto"] is False
    assert len(body["clusters"]) >= 2  # remaining stripes + disc survive
    # bad explicit hex -> 400
    r = client.post("/api/compose",
                    data={"text": "HI", "logo_placement": "left",
                          "logo_bg": "nope"},
                    files={"logo": ("busy.png", logo, "image/png")})
    assert r.status_code == 400 and "logo_bg" in r.json()["detail"]


def test_cluster_roundtrip():
    rgba, alpha = palette.crop_to_content(
        compose.compose_sign("STAFF PICKS", "nunito", "pill", DARK))
    assert len(palette.extract_clusters(rgba, alpha)) >= 1

    rgba, alpha = palette.crop_to_content(
        compose.compose_sign("STAFF", "archivo", "rect", DARK,
                             LOGO_RGBA, "above"))
    assert len(palette.extract_clusters(rgba, alpha)) >= 2


if __name__ == "__main__":
    for name, fn in sorted(list(globals().items())):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"OK  {name}")
