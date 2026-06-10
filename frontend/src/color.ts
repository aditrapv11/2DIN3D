import type { Cluster, Rgb } from './api';

export function rgbCss(rgb: Rgb): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

/** Relative luminance (0–1) for picking readable text on a swatch. */
export function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * "Not dark" check for the slot-1 backing note: luminance > 100 on the
 * 0–255 scale means the whole printed back will be visibly this color.
 */
export function isLightBacking(rgb: Rgb): boolean {
  return luminance(rgb) * 255 > 100;
}

export function inkOn(rgb: Rgb): string {
  return luminance(rgb) > 0.55 ? 'rgba(16,13,9,0.92)' : 'rgba(245,238,226,0.95)';
}

export function pct(share: number): string {
  const v = share * 100;
  return v >= 10 ? `${Math.round(v)}%` : `${v.toFixed(1)}%`;
}

/**
 * Group display color = dominant (highest-share) cluster in the group.
 * Falls back to near-black for an empty outline group.
 */
export function dominantDisplay(clusterIds: number[], clusters: Cluster[], fallback: Rgb): Rgb {
  let best: Cluster | null = null;
  for (const c of clusters) {
    if (clusterIds.includes(c.id) && (best === null || c.share > best.share)) best = c;
  }
  return best ? best.rgb : fallback;
}
