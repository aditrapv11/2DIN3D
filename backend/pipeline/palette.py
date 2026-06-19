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


MAX_DECODE_PX = 1600  # longest side; ~0.1 mm/px at coaster scale, below the
                      # nozzle width - caps worst-case pipeline time at the source


def _is_svg(data: bytes) -> bool:
    sniff = data[:2048]
    if sniff.startswith(b'\xef\xbb\xbf'):
        sniff = sniff[3:]
    sniff = sniff.lstrip()
    if sniff.startswith(b"<svg"):
        return True
    # <?xml header is only SVG if <svg appears shortly after (not a PNG with XML metadata)
    if sniff.startswith(b"<?xml") and b"<svg" in sniff[:2048]:
        return True
    return False


def _rasterize_svg(data: bytes) -> bytes:
    if data.startswith(b'\xef\xbb\xbf'):  # strip UTF-8 BOM — cairosvg's XML parser rejects it
        data = data[3:]
    try:
        import cairosvg
    except ImportError:
        raise PaletteError(
            "SVG support requires cairosvg — install it with: pip install cairosvg")
    try:
        return cairosvg.svg2png(bytestring=data, output_width=MAX_DECODE_PX)
    except Exception as exc:
        raise PaletteError(f"Could not rasterize SVG: {exc}")


def decode_rgba(png_bytes):
    """Decode a PNG or SVG to an RGBA array, downscaled to MAX_DECODE_PX.

    SVGs are rasterized via cairosvg before decoding.
    No transparency requirements here - background removal may still create
    the alpha channel."""
    data = png_bytes
    if _is_svg(data):
        data = _rasterize_svg(data)
    try:
        img = Image.open(io.BytesIO(data))
    except Exception:
        raise PaletteError("Could not read the file as an image.")
    if img.format not in ("PNG", "JPEG", "WEBP", "BMP", "GIF"):
        raise PaletteError("Please upload a PNG or SVG file.")
    img = img.convert("RGBA")
    if max(img.size) > MAX_DECODE_PX:
        img.thumbnail((MAX_DECODE_PX, MAX_DECODE_PX), Image.LANCZOS)
    return np.array(img)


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


def _trim_border_lines(arr, color, tol, max_trim=4):
    """Crop off near-uniform border rows/cols that are NOT the background.

    Screenshotted/cropped logos often carry a 1-2 px frame line baked into
    the image edge (pandemonium: a full-width rgb(14,14,14) bottom row).
    Such a line survives background removal and prints as a thin blade glued
    to the part. Background-colored border lines are left alone - the flood
    fill removes them anyway."""
    bg = np.array(color, np.int32)
    for _ in range(max_trim):
        trimmed = False
        for side in range(4):
            if arr.shape[0] < 8 or arr.shape[1] < 8:
                return arr
            line = {0: arr[0, :], 1: arr[-1, :],
                    2: arr[:, 0], 3: arr[:, -1]}[side]
            rgb = line[:, :3].astype(np.int32)
            med = np.median(rgb, axis=0)
            uniform = (((rgb - med) ** 2).sum(-1) <= tol * tol).mean() >= 0.85
            is_bg = ((med - bg) ** 2).sum() <= tol * tol
            if uniform and not is_bg:
                arr = {0: arr[1:], 1: arr[:-1],
                       2: arr[:, 1:], 3: arr[:, :-1]}[side]
                trimmed = True
        if not trimmed:
            return arr
    return arr


def remove_background(arr, color, tol=32):
    """Turn the edge-connected background transparent.

    Flood-fill semantics: only pixels within tol of color that connect to the
    image border become transparent. Enclosed same-color areas (a white face
    inside a black badge) stay opaque and print as filament."""
    arr = _trim_border_lines(arr, color, tol)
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


def remove_enclosed_background(arr, color, tol):
    """Remove enclosed same-color pockets that flood-fill couldn't reach.

    After edge-connected removal, any remaining connected component of pixels
    within tol of color that does NOT touch the image border is an enclosed
    pocket (e.g. red gaps between vertebrae surrounded by a black stroke).
    All such components are made transparent regardless of size."""
    rgb = arr[..., :3].astype(np.int32)
    near = (((rgb - np.array(color, np.int32)) ** 2).sum(-1)
            <= int(tol) * int(tol)) & (arr[..., 3] > 128)
    if not near.any():
        return arr
    _, cc = cv2.connectedComponents(near.astype(np.uint8), 8)
    edge_labels = set(np.unique(np.concatenate(
        [cc[0, :], cc[-1, :], cc[:, 0], cc[:, -1]]))) - {0}
    all_labels = set(np.unique(cc)) - {0}
    enclosed = all_labels - edge_labels
    if not enclosed:
        return arr
    out = arr.copy()
    out[np.isin(cc, list(enclosed)), 3] = 0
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


TINY_SHARE = 0.02   # clusters below this are antialiasing fringe, not colors
BLEND_SHARE = 0.05  # blend-fold only applies below this share
BLEND_DIST = 30.0   # max RGB distance from the segment between two colors


def _dist(a, b):
    return float(np.linalg.norm(np.array(a, float) - np.array(b, float)))


def _on_segment(p, u, v):
    """Is color p (approximately) a mix of colors u and v?"""
    p, u, v = (np.array(x, float) for x in (p, u, v))
    d = v - u
    norm2 = float(d @ d)
    if norm2 < 1e-9:
        return False
    t = float((p - u) @ d) / norm2
    if not 0.15 < t < 0.85:
        return False
    return float(np.linalg.norm(p - (u + t * d))) <= BLEND_DIST


def suggest_groups(clusters):
    """Auto-group clusters into Outline + up to 3 color groups.

    Outline = the darkest cluster (plus any other near-black ones).
    Blend clusters - antialiasing creates fake colors that sit on the RGB
    segment between two real colors (yellow text on black -> olive rims) -
    fold into the nearer endpoint's slot. Tiny fringe clusters fold into
    their nearest substantial neighbor. Whatever remains merges by color
    proximity until it fits the 3 color slots.
    """
    darkest = min(clusters, key=lambda c: _luminance(c["rgb"]))
    outline_ids = {c["id"] for c in clusters
                   if c["id"] == darkest["id"] or _luminance(c["rgb"]) < 60}
    rest = [c for c in clusters if c["id"] not in outline_ids]

    # blend folding (smallest first; resolved blends can't anchor later ones)
    blend_owner = {}  # cluster id -> owning endpoint cluster
    for c in sorted(rest, key=lambda c: c["share"]):
        if c["share"] >= BLEND_SHARE:
            continue
        ends = [e for e in clusters
                if e["id"] != c["id"] and e["id"] not in blend_owner
                and e["share"] >= 2.5 * c["share"]]
        for i in range(len(ends)):
            for j in range(i + 1, len(ends)):
                if _on_segment(c["rgb"], ends[i]["rgb"], ends[j]["rgb"]):
                    blend_owner[c["id"]] = min(
                        (ends[i], ends[j]),
                        key=lambda e: _dist(e["rgb"], c["rgb"]))
                    break
            if c["id"] in blend_owner:
                break
    rest = [c for c in rest if c["id"] not in blend_owner]

    big = [c for c in rest if c["share"] >= TINY_SHARE] or rest
    tiny = [c for c in rest if c not in big]
    groups = [[c] for c in big]
    anchors = ([(c, ("outline", None)) for c in clusters
                if c["id"] in outline_ids]
               + [(c, ("group", g)) for g in groups for c in g])
    for t in tiny:
        _, (kind, g) = min(anchors, key=lambda a: _dist(a[0]["rgb"], t["rgb"]))
        if kind == "outline":
            outline_ids.add(t["id"])
        else:
            g.append(t)

    # place blends with their owners (owner is never itself a blend)
    by_id = {c["id"]: c for c in clusters}
    for cid, owner in blend_owner.items():
        if owner["id"] in outline_ids:
            outline_ids.add(cid)
        else:
            g = next((g for g in groups if any(m["id"] == owner["id"]
                                               for m in g)), None)
            if g is not None:
                g.append(by_id[cid])
            else:
                outline_ids.add(cid)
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
