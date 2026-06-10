"""True-scale layered SVG preview from traced regions.

Drawn in artwork orientation (NOT mirrored - the X mirror exists only inside
the 3MF so the face-down print reads correctly). Render order Outline first,
then colors, matching how the inlays sit in the backing.
"""


def _path_d(poly, MM):
    subs = [poly.exterior.coords] + [h.coords for h in poly.interiors]
    parts = []
    for ring in subs:
        pts = [f'{x * MM:.3f},{y * MM:.3f}' for x, y in ring]
        parts.append('M' + 'L'.join(pts) + 'Z')
    return ''.join(parts)


def render_svg(traced, displays):
    """displays: {group name -> [r, g, b]}"""
    MM, W, H = traced['MM'], traced['W'], traced['H']
    w_mm, h_mm = W * MM, H * MM
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" '
           f'viewBox="0 0 {w_mm:.2f} {h_mm:.2f}" '
           f'width="{w_mm:.1f}mm" height="{h_mm:.1f}mm">']
    for name in traced['order']:
        r, g, b = displays[name]
        fill = f'#{r:02x}{g:02x}{b:02x}'
        for poly in traced['regions'][name].geoms:
            out.append(f'<path d="{_path_d(poly, MM)}" fill="{fill}" '
                       f'fill-rule="evenodd"/>')
    out.append('</svg>')
    return ''.join(out)
