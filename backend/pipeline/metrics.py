"""Quality gates: color fidelity diff vs classified source, boundary smoothness."""
import numpy as np
import cv2
from .trace import raster_mp

TURN_DEG = 30.0


def fidelity(traced):
    """Rasterize final regions vs the classified source.

    black-over-color / color-over-black in mm2; connected-component the former
    and report the largest cluster (anything >1 mm2 would have been recoverable).
    """
    label, MM = traced['label'], traced['MM']
    W, H = traced['W'], traced['H']
    px_mm2 = MM * MM

    black = raster_mp(traced['regions']['Outline'], W, H)
    boc = black & (label > 0)

    color_names = [n for n in traced['order'] if n != 'Outline']
    colors = np.zeros((H, W), bool)
    for n in color_names:
        colors |= raster_mp(traced['regions'][n], W, H)
    cob = colors & (label == 0)

    ncc, _, stats, _ = cv2.connectedComponentsWithStats(boc.astype(np.uint8), 8)
    max_cluster = max((stats[i, 4] for i in range(1, ncc)), default=0)

    return {
        'black_over_color_mm2': round(float(boc.sum()) * px_mm2, 1),
        'color_over_black_mm2': round(float(cob.sum()) * px_mm2, 1),
        'max_lost_cluster_mm2': round(float(max_cluster) * px_mm2, 2),
    }


def smoothness(traced):
    """% of boundary vertices turning more than TURN_DEG.

    CAD reference is 0.0-0.2%; raw raster traces run 3-7%; the pipeline
    should land <= 2%."""
    sharp = total = 0
    for name in traced['order']:
        for poly in traced['regions'][name].geoms:
            rings = [list(poly.exterior.coords[:-1])] + \
                    [list(h.coords[:-1]) for h in poly.interiors]
            for ring in rings:
                n = len(ring)
                if n < 3:
                    continue
                pts = np.array(ring)
                v1 = pts - np.roll(pts, 1, axis=0)
                v2 = np.roll(pts, -1, axis=0) - pts
                l1 = np.linalg.norm(v1, axis=1)
                l2 = np.linalg.norm(v2, axis=1)
                ok = (l1 > 1e-9) & (l2 > 1e-9)
                cosang = np.clip((v1[ok] * v2[ok]).sum(1) / (l1[ok] * l2[ok]),
                                 -1, 1)
                ang = np.degrees(np.arccos(cosang))
                sharp += int((ang > TURN_DEG).sum())
                total += int(ok.sum())
    return round(100.0 * sharp / total, 2) if total else 0.0
