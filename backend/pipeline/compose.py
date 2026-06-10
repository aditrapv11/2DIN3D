"""Sign text+logo composer: render 1-2 lines (+ optional logo) onto a
transparent RGBA canvas shaped like the plaque's art area.

The canvas aspect mirrors the art region of the default-size sign (160 mm
wide, 10 mm margin from products.py) so the composition fills the plaque at
generate time. Long side is 1600 px - the same cap palette.decode_rgba
applies to uploads, so the rest of the pipeline sees a familiar resolution.
Text is drawn at full opacity (Pillow antialiases the edges; the tracer
already handles antialiased pixels) and auto-sized by binary search so the
block fills the available box on whichever axis binds first.

Nunito ships only as a variable font in google/fonts - we request weight 800
(ExtraBold) via FreeType variation axes.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .products import PRODUCTS, SIGN_ASPECT

FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"
FONTS = {
    "archivo": FONT_DIR / "ArchivoBlack-Regular.ttf",   # display sans
    "nunito": FONT_DIR / "Nunito-Variable.ttf",         # rounded sans (var)
    "zilla": FONT_DIR / "ZillaSlab-Bold.ttf",           # slab serif
}

CANVAS_LONG = 1600      # px, matches palette.MAX_DECODE_PX
PAD_FRAC = 0.03         # inner padding, fraction of canvas width
LINE_GAP_FRAC = 0.08    # gap between the two lines, fraction of font size
LOGO_GAP_FRAC = 0.04    # logo<->text gap, fraction of canvas width
LOGO_ABOVE_FRAC = 0.45  # 'above' logo height, fraction of canvas height
LOGO_MAX_UPSCALE = 2.0  # never blow a tiny logo up further than this
LOGO_MAX_W_FRAC = 0.5   # side logo may eat at most half the inner width


def _art_region_mm(shape):
    """Art-area mm box of the default-width sign for the given plaque shape."""
    width = PRODUCTS["sign"]["def_mm"]
    margin = PRODUCTS["sign"]["margin_mm"]
    plaque_h = width * SIGN_ASPECT[shape]
    art_w = width - 2 * margin
    if shape == "pennant":
        art_w -= plaque_h / 2.0  # the point stays clear of art (base.py)
    return art_w, plaque_h - 2 * margin


def canvas_size(shape):
    w_mm, h_mm = _art_region_mm(shape)
    return CANVAS_LONG, int(round(CANVAS_LONG * h_mm / w_mm))


def _font(font_id, size):
    f = ImageFont.truetype(str(FONTS[font_id]), size)
    try:
        f.get_variation_axes()
    except OSError:
        return f  # static font
    try:
        f.set_variation_by_axes([800])  # wght 800 = ExtraBold
    except OSError:
        pass  # FreeType without variation support: default instance
    return f


def _fit_size(text, font_id, max_w, max_h):
    """Largest font size whose text-block ink bbox fits max_w x max_h."""
    scratch = ImageDraw.Draw(Image.new("RGBA", (4, 4)))

    def fits(size):
        f = _font(font_id, size)
        sp = int(round(LINE_GAP_FRAC * size))
        x0, y0, x1, y1 = scratch.multiline_textbbox(
            (0, 0), text, font=f, spacing=sp, align="center")
        return (x1 - x0) <= max_w and (y1 - y0) <= max_h

    lo, hi = 4, max(8, int(max_h * 2))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if fits(mid):
            lo = mid
        else:
            hi = mid - 1
    return lo


def _draw_text(canvas, text, font_id, color, box):
    """Draw the text block centered in box, sized to fill it."""
    x0, y0, x1, y1 = box
    size = _fit_size(text, font_id, x1 - x0, y1 - y0)
    f = _font(font_id, size)
    sp = int(round(LINE_GAP_FRAC * size))
    d = ImageDraw.Draw(canvas)
    bx0, by0, bx1, by1 = d.multiline_textbbox(
        (0, 0), text, font=f, spacing=sp, align="center")
    # shift so the ink bbox center lands on the box center
    ox = (x0 + x1) / 2.0 - (bx0 + bx1) / 2.0
    oy = (y0 + y1) / 2.0 - (by0 + by1) / 2.0
    d.multiline_text((ox, oy), text, font=f, fill=(*color, 255),
                     spacing=sp, align="center")


def _scaled_logo(logo_rgba, max_w, max_h):
    img = Image.fromarray(logo_rgba)
    s = min(max_w / img.width, max_h / img.height, LOGO_MAX_UPSCALE)
    return img.resize((max(1, round(img.width * s)),
                       max(1, round(img.height * s))), Image.LANCZOS)


def _paste_centered(canvas, img, box):
    x0, y0, x1, y1 = box
    canvas.alpha_composite(img, (int((x0 + x1) / 2 - img.width / 2),
                                 int((y0 + y1) / 2 - img.height / 2)))


def compose_sign(text, font, shape, text_color, logo_rgba=None,
                 placement="left"):
    """Render text (+ optional logo) -> RGBA uint8 array, transparent bg.

    text: 1-2 \n-separated lines (validated by the API layer).
    logo_rgba: prepared transparent RGBA array (background already removed,
    cropped to content), or None. placement: 'left' | 'right' | 'above'.
    """
    W, H = canvas_size(shape)
    canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    pad = int(round(PAD_FRAC * W))
    x0, y0, x1, y1 = pad, pad, W - pad, H - pad
    gap = int(round(LOGO_GAP_FRAC * W))

    if logo_rgba is None:
        _draw_text(canvas, text, font, text_color, (x0, y0, x1, y1))
    elif placement == "above":
        logo = _scaled_logo(logo_rgba, x1 - x0,
                            int(round(LOGO_ABOVE_FRAC * H)))
        _paste_centered(canvas, logo, (x0, y0, x1, y0 + logo.height))
        _draw_text(canvas, text, font, text_color,
                   (x0, y0 + logo.height + gap, x1, y1))
    else:  # 'left' / 'right'
        logo = _scaled_logo(logo_rgba, (x1 - x0) * LOGO_MAX_W_FRAC, y1 - y0)
        if placement == "left":
            _paste_centered(canvas, logo, (x0, y0, x0 + logo.width, y1))
            _draw_text(canvas, text, font, text_color,
                       (x0 + logo.width + gap, y0, x1, y1))
        else:
            _paste_centered(canvas, logo, (x1 - logo.width, y0, x1, y1))
            _draw_text(canvas, text, font, text_color,
                       (x0, y0, x1 - logo.width - gap, y1))
    return np.array(canvas)
