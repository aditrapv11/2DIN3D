import type { BaseShape, Product } from '../api';

interface Props {
  product: Product;
  /** Micro-label stem from PRODUCT_SPECS (e.g. "TRAY SIZE", "SIGN WIDTH"). */
  lengthLabel: string;
  lengthMm: number;
  min: number;
  max: number;
  widthPx: number;
  heightPx: number;
  /** Effective base shape: the picked base, or the composer shape for signs. */
  base: BaseShape;
  disabled: boolean;
  onChange: (mm: number) => void;
}

/** W × H in mm given the longest side and the pixel aspect ratio. */
export function scaledDims(lengthMm: number, widthPx: number, heightPx: number): { w: number; h: number } {
  if (widthPx <= 0 || heightPx <= 0) return { w: lengthMm, h: lengthMm };
  if (widthPx >= heightPx) return { w: lengthMm, h: (lengthMm * heightPx) / widthPx };
  return { w: (lengthMm * widthPx) / heightPx, h: lengthMm };
}

/**
 * Footprint W × H in mm per CONTRACT length semantics:
 * - bookmark / coaster base "none" — artwork bounding box (longest side = length);
 * - coaster with a base — base size × base size;
 * - keychain / bagtag / tray — base size × base size (keychain/bagtag lug
 *   extends beyond it; tray length is the OUTER footprint);
 * - sign — width = length, height follows the plaque aspect
 *   (rect/pill 37.5%, pennant 33%).
 */
export function footprintDims(
  product: Product,
  base: BaseShape,
  lengthMm: number,
  widthPx: number,
  heightPx: number,
): { w: number; h: number } {
  if (product === 'sign') {
    return { w: lengthMm, h: base === 'pennant' ? lengthMm / 3 : lengthMm * 0.375 };
  }
  if (product === 'keychain' || product === 'bagtag' || product === 'tray') {
    return { w: lengthMm, h: lengthMm };
  }
  return base === 'none' ? scaledDims(lengthMm, widthPx, heightPx) : { w: lengthMm, h: lengthMm };
}

/** Base-shape qualifier for the micro-label. */
function baseWord(base: BaseShape): string {
  switch (base) {
    case 'disc':
      return 'DISC DIAMETER';
    case 'square':
      return 'SIDE LENGTH';
    case 'octagon':
      return 'ACROSS FLATS';
    default:
      return '';
  }
}

export default function SizeSlider({
  product,
  lengthLabel,
  lengthMm,
  min,
  max,
  widthPx,
  heightPx,
  base,
  disabled,
  onChange,
}: Props) {
  const { w, h } = footprintDims(product, base, lengthMm, widthPx, heightPx);
  const silhouette = product !== 'sign' && base === 'none';
  const label = silhouette
    ? 'LONGEST SIDE'
    : product === 'sign'
      ? `${lengthLabel} — ${base.toUpperCase()} PLAQUE`
      : `${lengthLabel} — ${baseWord(base)}`;
  // Dims-line qualifier: what the W × H readout actually measures.
  const dimsSuffix =
    product === 'keychain' || product === 'bagtag'
      ? ' base + lug'
      : product === 'sign'
        ? ' plaque'
        : product === 'tray'
          ? ' outer footprint'
          : silhouette
            ? ''
            : ' base';
  return (
    <div className="size-block">
      <div className="size-head">
        <span className="micro-label">{label}</span>
        <span className="size-readout">
          {lengthMm}<small> mm</small>
        </span>
      </div>
      <input
        type="range"
        className="size-range"
        min={min}
        max={max}
        step={1}
        value={lengthMm}
        disabled={disabled}
        aria-label={
          silhouette
            ? 'Longest side in millimeters'
            : product === 'sign'
              ? 'Sign width in millimeters'
              : 'Base size in millimeters'
        }
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="size-foot">
        <span className="size-bound">{min} mm</span>
        <span className="size-dims">
          = {w.toFixed(1)} × {h.toFixed(1)} mm{dimsSuffix}
        </span>
        <span className="size-bound">{max} mm</span>
      </div>
    </div>
  );
}
