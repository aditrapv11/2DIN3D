"""Render a 3MF (our minimal format) to a PNG for visual verification.

Usage: python render_3mf.py model.3mf [out.png]

Draws every part's mesh triangles with matplotlib: a front-face view
(looking at z=0 from below, so the art reads un-mirrored, as printed) and
a small oblique view to confirm the stacked-shell structure.
"""
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection

NS = {'m': 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'}
# display colors by part position: Outline first, then colors (3MF stores no
# color; these are stand-ins - what matters is seeing distinct regions)
FALLBACK = ['#222222', '#d4694a', '#e8b84b', '#5aa9d6']


def load(path):
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read('3D/3dmodel.model'))
    parts = []
    for obj in root.findall('.//m:object', NS):
        verts = np.array([[float(v.get(a)) for a in 'xyz']
                          for v in obj.findall('.//m:vertex', NS)])
        tris = np.array([[int(t.get(a)) for a in ('v1', 'v2', 'v3')]
                         for t in obj.findall('.//m:triangle', NS)])
        parts.append({'name': obj.get('name'), 'verts': verts, 'tris': tris})
    return parts


def draw(ax, parts, elev, azim, face=None):
    for i, p in enumerate(parts):
        v, t = p['verts'], p['tris']
        if face == 'bottom':
            # keep triangles whose vertices all sit on the front face plane
            zmin = v[:, 2].min()
            keep = (np.abs(v[t][:, :, 2] - zmin) < 1e-6).all(axis=1)
            t = t[keep]
        elif face == 'top':
            # per-part top plane: shows face-up inlays (tray floor) AND the
            # wall ring, which tops out higher than the color parts
            zmax = v[:, 2].max()
            keep = (np.abs(v[t][:, :, 2] - zmax) < 1e-6).all(axis=1)
            t = t[keep]
        ax.add_collection3d(Poly3DCollection(
            v[t], facecolor=FALLBACK[i % len(FALLBACK)],
            edgecolor='none', shade=False))
    allv = np.vstack([p['verts'] for p in parts])
    c, half = allv.mean(0), (allv.max(0) - allv.min(0)).max() / 2
    ax.set_xlim(c[0] - half, c[0] + half)
    ax.set_ylim(c[1] - half, c[1] + half)
    ax.set_zlim(c[2] - half, c[2] + half)
    ax.view_init(elev=elev, azim=azim)
    ax.set_axis_off()
    ax.set_box_aspect((1, 1, 1))


def main():
    top = '--top' in sys.argv  # face-up products (tray): art is on TOP
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    src = Path(args[0])
    out = Path(args[1]) if len(args) > 1 else src.with_suffix('.png')
    parts = load(src)
    fig = plt.figure(figsize=(12, 7), facecolor='#f5f2ec')
    ax1 = fig.add_subplot(1, 2, 1, projection='3d', facecolor='#f5f2ec')
    if top:
        draw(ax1, parts, elev=90, azim=-90, face='top')
        ax1.set_title('top face (art up, as seen in use)', fontsize=10)
    else:
        # front face from below: x flips visually -> art reads as printed
        draw(ax1, parts, elev=-90, azim=90, face='bottom')
        ax1.set_title('front face (as printed, un-mirrored)', fontsize=10)
    ax2 = fig.add_subplot(1, 2, 2, projection='3d', facecolor='#f5f2ec')
    draw(ax2, parts, elev=35, azim=-60)
    ax2.set_title('oblique (back/slab up)', fontsize=10)
    names = ', '.join(f"{p['name']}({len(p['tris'])}t)" for p in parts)
    fig.suptitle(f'{src.name} - {names}', fontsize=11)
    fig.savefig(out, dpi=110, bbox_inches='tight')
    print(f'wrote {out}')


if __name__ == '__main__':
    main()
