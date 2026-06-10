"""True-scale layered SVG preview from traced regions.

Drawn in artwork orientation (NOT mirrored - the X mirror exists only inside
the 3MF so the face-down print reads correctly). Render order: base (if any),
then Outline, then colors, matching how the inlays sit in the backing.
"""


def _path_d(poly, MM):
    subs = [poly.exterior.coords] + [h.coords for h in poly.interiors]
    parts = []
    for ring in subs:
        pts = [f'{x * MM:.3f},{y * MM:.3f}' for x, y in ring]
        parts.append('M' + 'L'.join(pts) + 'Z')
    return ''.join(parts)


def _hex(rgb):
    r, g, b = rgb
    return f'#{r:02x}{g:02x}{b:02x}'


def render_svg(traced, displays, base_poly=None):
    """displays: {group name -> [r, g, b]}; base painted in the Outline color."""
    MM, W, H = traced['MM'], traced['W'], traced['H']
    if base_poly is not None:
        x0, y0, x1, y1 = base_poly.bounds
    else:
        x0, y0, x1, y1 = 0.0, 0.0, float(W), float(H)
    w_mm, h_mm = (x1 - x0) * MM, (y1 - y0) * MM
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" '
           f'viewBox="{x0 * MM:.2f} {y0 * MM:.2f} {w_mm:.2f} {h_mm:.2f}" '
           f'width="{w_mm:.1f}mm" height="{h_mm:.1f}mm">']
    if base_poly is not None:
        out.append(f'<path d="{_path_d(base_poly, MM)}" '
                   f'fill="{_hex(displays["Outline"])}" fill-rule="evenodd"/>')
    for name in traced['order']:
        fill = _hex(displays[name])
        for poly in traced['regions'][name].geoms:
            out.append(f'<path d="{_path_d(poly, MM)}" fill="{fill}" '
                       f'fill-rule="evenodd"/>')
    out.append('</svg>')
    return ''.join(out)
