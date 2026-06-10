"""Palette extraction: cluster opaque-pixel colors and suggest <=4 filament groups."""
import io
import base64
import numpy as np
import cv2
from PIL import Image

MAX_CLUSTERS = 8
MERGE_DIST = 40.0      # RGB distance below which kmeans centers are merged
MIN_SHARE = 0.005      # drop clusters under 0.5% of opaque pixels
MAX_COLOR_GROUPS = 3   # AMS slots minus the Outline slot


class PaletteError(ValueError):
    pass


def decode_rgba(png_bytes):
    """Decode a PNG to an RGBA array. No transparency requirements here -
    background removal may still create the alpha channel."""
    try:
        img = Image.open(io.BytesIO(png_bytes))
    except Exception:
        raise PaletteError("Could not read the file as an image.")
    if img.format != "PNG":
        raise PaletteError("Please upload a PNG file.")
    return np.array(img.convert("RGBA"))


def opaque_share(arr):
    return float((arr[..., 3] > 128).mean())


def detect_border_bg(arr):
    """Most plausible background color from the image border.

    Returns ([r, g, b], uniformity) where uniformity is the fraction of
    border pixels within the default tolerance of the median border color."""
    border = np.concatenate([arr[0, :], arr[-1, :], arr[:, 0], arr[:, -1]])
    border = border[border[:, 3] > 128][:, :3].astype(np.float64)
    if len(border) == 0:
        return [255, 255, 255], 0.0
    med = np.median(border, axis=0)
    d2 = ((border - med) ** 2).sum(-1)
    uniformity = float((d2 <= 32.0 ** 2).mean())
    return [int(round(v)) for v in med], uniformity


def remove_background(arr, color, tol=32):
    """Turn the edge-connected background transparent.

    Flood-fill semantics: only pixels within tol of color that connect to the
    image border become transparent. Enclosed same-color areas (a white face
    inside a black badge) stay opaque and print as filament."""
    rgb = arr[..., :3].astype(np.int32)
    near = (((rgb - np.array(color, np.int32)) ** 2).sum(-1)
            <= int(tol) * int(tol)) & (arr[..., 3] > 128)
    n, cc = cv2.connectedComponents(near.astype(np.uint8), 8)
    edge_labels = np.unique(np.concatenate(
        [cc[0, :], cc[-1, :], cc[:, 0], cc[:, -1]]))
    edge_labels = edge_labels[edge_labels != 0]
    if len(edge_labels) == 0:
        raise PaletteError(
            "That color doesn't appear at the image edges - pick the color "
            "of the background itself (or raise the tolerance).")
    out = arr.copy()
    out[np.isin(cc, edge_labels), 3] = 0
    return out


def crop_to_content(arr):
    """Validate transparency and crop to the alpha bbox. Returns (rgba, alpha)."""
    alpha = arr[..., 3] > 128
    if not alpha.any():
        raise PaletteError(
            "No opaque pixels left to trace - if a background was just "
            "removed, lower the tolerance or pick a different color.")
    if alpha.all():
        raise PaletteError(
            "Every pixel is opaque. The background must be transparent so the "
            "silhouette can be traced from the alpha channel.")
    ys, xs = np.where(alpha)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    return arr[y0:y1 + 1, x0:x1 + 1], alpha[y0:y1 + 1, x0:x1 + 1]


def load_rgba(png_bytes):
    """Decode + crop in one step (no background handling) - test convenience."""
    return crop_to_content(decode_rgba(png_bytes))


def extract_clusters(rgba, alpha, rng_seed=7):
    """K-means the opaque pixels, merge near-identical centers, drop dust.

    Returns [{'id', 'rgb', 'share'}] sorted by share desc.
    """
    px = rgba[..., :3][alpha].astype(np.float32)
    if len(px) > 50000:
        rng = np.random.default_rng(rng_seed)
        px = px[rng.choice(len(px), 50000, replace=False)]
    k = min(MAX_CLUSTERS, max(1, len(np.unique(px.round(-1), axis=0))))
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 0.5)
    _, labels, centers = cv2.kmeans(px, k, None, criteria, 5,
                                    cv2.KMEANS_PP_CENTERS)
    counts = np.bincount(labels.ravel(), minlength=k).astype(float)

    # agglomerate centers closer than MERGE_DIST (weighted average)
    cents = [c for c in centers]
    cnts = list(counts)
    merged = True
    while merged and len(cents) > 1:
        merged = False
        best, bd = None, MERGE_DIST
        for i in range(len(cents)):
            for j in range(i + 1, len(cents)):
                d = float(np.linalg.norm(cents[i] - cents[j]))
                if d < bd:
                    best, bd = (i, j), d
        if best:
            i, j = best
            w = cnts[i] + cnts[j]
            cents[i] = (cents[i] * cnts[i] + cents[j] * cnts[j]) / w
            cnts[i] = w
            del cents[j], cnts[j]
            merged = True

    total = sum(cnts)
    pairs = [(c, n / total) for c, n in zip(cents, cnts) if n / total >= MIN_SHARE]
    pairs.sort(key=lambda p: -p[1])
    return [{"id": i,
             "rgb": [int(round(v)) for v in np.clip(c, 0, 255)],
             "share": round(s, 4)}
            for i, (c, s) in enumerate(pairs)]


def _luminance(rgb):
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]


TINY_SHARE = 0.02  # clusters below this are antialiasing fringe, not colors


def suggest_groups(clusters):
    """Auto-group clusters into Outline + up to 3 color groups.

    Outline = the darkest cluster (plus any other near-black ones). Tiny
    fringe clusters (antialiased edges) fold into their nearest substantial
    neighbor instead of spending a filament slot. Remaining clusters merge by
    color proximity until they fit the 3 color slots.
    """
    darkest = min(clusters, key=lambda c: _luminance(c["rgb"]))
    outline_ids = {c["id"] for c in clusters
                   if c["id"] == darkest["id"] or _luminance(c["rgb"]) < 60}
    rest = [c for c in clusters if c["id"] not in outline_ids]

    big = [c for c in rest if c["share"] >= TINY_SHARE] or rest
    tiny = [c for c in rest if c not in big]
    groups = [[c] for c in big]
    anchors = ([(c, ("outline", None)) for c in clusters
                if c["id"] in outline_ids]
               + [(c, ("group", g)) for g in groups for c in g])
    for t in tiny:
        _, (kind, g) = min(anchors, key=lambda a: np.linalg.norm(
            np.array(a[0]["rgb"], float) - np.array(t["rgb"], float)))
        if kind == "outline":
            outline_ids.add(t["id"])
        else:
            g.append(t)
    while len(groups) > MAX_COLOR_GROUPS:
        best, bd = None, None
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                d = min(np.linalg.norm(np.array(a["rgb"], float) -
                                       np.array(b["rgb"], float))
                        for a in groups[i] for b in groups[j])
                if bd is None or d < bd:
                    best, bd = (i, j), d
        i, j = best
        groups[i].extend(groups[j])
        del groups[j]
    groups.sort(key=lambda g: -sum(c["share"] for c in g))

    out = [{"name": "Outline",
            "clusterIds": sorted(outline_ids),
            "display": darkest["rgb"]}]
    for n, g in enumerate(groups, 1):
        dom = max(g, key=lambda c: c["share"])
        out.append({"name": f"Color {n}",
                    "clusterIds": sorted(c["id"] for c in g),
                    "display": dom["rgb"]})
    return out


def thumbnail_data_url(rgba, max_px=320):
    img = Image.fromarray(rgba)
    img.thumbnail((max_px, max_px))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
