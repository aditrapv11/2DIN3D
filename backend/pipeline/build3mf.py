"""Traced regions -> watertight multi-part 3MF (in-memory bytes).

Z is thickness (parts lie flat on the plate), front face at z=0, printed
face-down. X is mirrored so the flipped-over printed front matches the artwork.

Both products share one structure (stacked-shells trick):
  - color bodies + outline strokes: z [0, t_color]
  - full-silhouette backing slab:   z [t_color, t_total]
Bookmark: t_color 0.6, t_total 1.2. Coaster: t_color 1.0, t_total 4.3.
"""
import io
import zipfile
import numpy as np
import mapbox_earcut as earcut
from collections import Counter
from shapely import set_precision
from shapely.geometry import MultiPolygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from .trace import _as_mp

PRODUCTS = {
    'bookmark': {'t_color': 0.6, 't_total': 1.2},
    'coaster':  {'t_color': 1.0, 't_total': 4.3},
}


class Mesh:
    def __init__(self):
        self.verts = []
        self.vmap = {}
        self.tris = []

    def v(self, x, y, z):
        k = (round(x, 4), round(y, 4), round(z, 4))
        if k not in self.vmap:
            self.vmap[k] = len(self.verts)
            self.verts.append(k)
        return self.vmap[k]

    def tri(self, a, b, c):
        if a != b and b != c and a != c:
            self.tris.append((a, b, c))


def _extrude(mp, z0, z1, to_mm, warnings):
    """Extrude each polygon into its own vertex namespace (one closed shell
    each — never share vertices across shells, global dedup welds stacked
    shells non-manifold). Returns one Mesh per polygon."""

    def clean_ring(coords):
        pts = to_mm(coords)
        if pts[0] == pts[-1]:
            pts = pts[:-1]
        out = []
        for p in pts:
            q = (round(p[0], 4), round(p[1], 4))
            if not out or q != out[-1]:
                out.append(q)
        if len(out) > 1 and out[0] == out[-1]:
            out.pop()
        return out

    meshes = []
    for poly in mp.geoms:
        mesh = Mesh()
        poly = orient(poly, 1.0)  # exterior CCW, holes CW
        rings = [clean_ring(poly.exterior.coords)] + \
                [clean_ring(h.coords) for h in poly.interiors]
        rings = [r for r in rings if len(r) >= 3]
        if not rings:
            continue
        # caps via earcut — float64: float32 silently drops triangles at
        # ~200 mm coordinates
        flat = np.array([p for r in rings for p in r], dtype=np.float64)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        idx = earcut.triangulate_float64(flat, ends)
        want = sum(len(r) for r in rings) + 2 * (len(rings) - 1) - 2
        if len(idx) // 3 != want:
            warnings.append(f'cap shortfall: {len(idx)//3} vs {want} tris '
                            f'near ({flat[0][0]:.1f},{flat[0][1]:.1f})')
        for i in range(0, len(idx), 3):
            a, b, c = (flat[idx[i]], flat[idx[i + 1]], flat[idx[i + 2]])
            ccw = (b[0]-a[0])*(c[1]-a[1]) - (c[0]-a[0])*(b[1]-a[1]) > 0
            pa, pb, pc = ((tuple(a), tuple(b), tuple(c)) if ccw
                          else (tuple(a), tuple(c), tuple(b)))
            mesh.tri(mesh.v(*pa, z1), mesh.v(*pb, z1), mesh.v(*pc, z1))  # top
            mesh.tri(mesh.v(*pa, z0), mesh.v(*pc, z0), mesh.v(*pb, z0))  # bottom
        # walls
        for r in rings:
            n = len(r)
            for i in range(n):
                p0, p1 = r[i], r[(i + 1) % n]
                a0 = mesh.v(*p0, z0); b0 = mesh.v(*p1, z0)
                b1 = mesh.v(*p1, z1); a1 = mesh.v(*p0, z1)
                mesh.tri(a0, b0, b1)
                mesh.tri(a0, b1, a1)
        meshes.append(mesh)
    return meshes


def _concat(meshes):
    out = Mesh()
    for m in meshes:
        off = len(out.verts)
        out.verts.extend(m.verts)
        out.tris.extend((a + off, b + off, c + off) for a, b, c in m.tris)
    return out


def _verify(meshes):
    """Per-shell watertightness: boundary edges = 0, dup edges = 0, vol > 0."""
    nb = nd = bad = 0
    vol_t = 0.0
    for m in meshes:
        edges = Counter()
        vol = 0.0
        for a, b, c in m.tris:
            for e in [(a, b), (b, c), (c, a)]:
                edges[e] += 1
            A, B, C = m.verts[a], m.verts[b], m.verts[c]
            vol += (A[0]*(B[1]*C[2]-B[2]*C[1]) - A[1]*(B[0]*C[2]-B[2]*C[0])
                    + A[2]*(B[0]*C[1]-B[1]*C[0])) / 6.0
        boundary = sum(1 for e in edges if (e[1], e[0]) not in edges)
        dup = sum(1 for n in edges.values() if n > 1)
        if boundary or dup or vol <= 0:
            bad += 1
        vol_t += vol; nb += boundary; nd += dup
    return {'shells': len(meshes), 'bad': bad, 'boundary': nb, 'dup': nd,
            'volume_mm3': vol_t}


def build(traced, product, title, base_poly=None):
    """Build the 3MF. Returns (bytes, parts_info, manifold_stats, warnings).

    With base_poly (coaster base shape, px coords) the backing becomes
    base - colors and the slab covers the whole base instead of the
    silhouette - same stacked-shells structure, bigger canvas."""
    p = PRODUCTS[product]
    t_color, t_total = p['t_color'], p['t_total']
    regions, sil = dict(traced['regions']), traced['sil']
    MM, W, H = traced['MM'], traced['W'], traced['H']
    order = traced['order']
    warnings = []

    if base_poly is not None:
        colors = unary_union([regions[n] for n in order if n != 'Outline'])
        regions['Outline'] = _as_mp(base_poly.difference(colors).buffer(0))
        sil = MultiPolygon([base_poly])

    if sil.geom_type == 'Polygon':
        sil = MultiPolygon([sil])

    # split point-contacts in EVERY part (~0.02 mm open, invisible at print
    # scale): strokes touching strokes, and - the pandemonium case - letter
    # holes touching their parent ring at a point. Point contacts break both
    # earcut caps (silently dropped triangles) and wall manifoldness, so no
    # ring may touch another ring anywhere. Also drops sub-0.04 mm slivers.
    eps = 0.02 / MM  # px
    simp = 0.01 / MM

    def pinch_open(mp):
        return _as_mp(mp.buffer(-eps).buffer(eps).simplify(simp))

    for name in list(regions):
        regions[name] = pinch_open(regions[name])
    sil = pinch_open(sil)

    # snap every part to a 0.5 um grid (px units here) so shapely resolves
    # zero-width spurs / near-coincident points BEFORE meshing - otherwise the
    # 1e-4 mm vertex rounding in the mesher welds them into non-manifold edges
    grid = 5e-4 / MM
    for name in list(regions):
        g = set_precision(regions[name], grid)
        regions[name] = g if g.geom_type == 'MultiPolygon' else MultiPolygon(
            [p for p in getattr(g, 'geoms', [g]) if p.geom_type == 'Polygon'])
    sil = set_precision(sil, grid)
    if sil.geom_type == 'Polygon':
        sil = MultiPolygon([sil])

    def to_mm(pts):
        # px -> mm, flip y up, mirror x for front-face-down printing
        return [((W - x) * MM, (H - y) * MM) for x, y in pts]

    bodies, shells = {}, {}
    for name in order:
        if name == 'Outline':
            ms = _extrude(regions['Outline'], 0.0, t_color, to_mm, warnings) \
                + _extrude(sil, t_color, t_total, to_mm, warnings)
        else:
            ms = _extrude(regions[name], 0.0, t_color, to_mm, warnings)
        bodies[name] = _concat(ms)
        shells[name] = ms

    manifold = {'boundary': 0, 'dup': 0, 'bad': 0, 'shells': 0}
    parts = []
    for name in order:
        st = _verify(shells[name])
        for k in manifold:
            manifold[k] += st[k]
        parts.append({'name': name,
                      'area_mm2': round(regions[name].area * MM * MM
                                        if name != 'Outline'
                                        else regions['Outline'].area * MM * MM, 1),
                      'shells': st['shells'],
                      'volume_mm3': round(st['volume_mm3'], 1)})
    manifold['ok'] = (manifold['boundary'] == 0 and manifold['dup'] == 0
                      and manifold['bad'] == 0)

    model = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
             f' <metadata name="Title">{title}</metadata>',
             ' <metadata name="Designer">png-to-3mf</metadata>',
             ' <resources>']
    oid = 2
    items = []
    for name in order:
        m = bodies[name]
        model.append(f'  <object id="{oid}" type="model" name="{name}">')
        model.append('   <mesh>')
        model.append('    <vertices>')
        for x, y, z in m.verts:
            model.append(f'     <vertex x="{x}" y="{y}" z="{z}"/>')
        model.append('    </vertices>')
        model.append('    <triangles>')
        for a, b, c in m.tris:
            model.append(f'     <triangle v1="{a}" v2="{b}" v3="{c}"/>')
        model.append('    </triangles>')
        model.append('   </mesh>')
        model.append('  </object>')
        items.append(f'  <item objectid="{oid}"/>')
        oid += 1
    model.append(' </resources>')
    model.append(' <build>')
    model.extend(items)
    model.append(' </build>')
    model.append('</model>')

    ct = ('<?xml version="1.0" encoding="UTF-8"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType='
          '"application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="model" ContentType='
          '"application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type='
            '"http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('3D/3dmodel.model', '\n'.join(model).encode('utf-8'))
        z.writestr('[Content_Types].xml', ct)
        z.writestr('_rels/.rels', rels)
    return buf.getvalue(), parts, manifold, warnings
