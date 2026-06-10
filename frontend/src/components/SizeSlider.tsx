import type { BaseShape } from '../api';

interface Props {
  lengthMm: number;
  min: number;
  max: number;
  widthPx: number;
  heightPx: number;
  /** Effective base shape ("none" for bookmarks). Shifts the length semantics. */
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

export default function SizeSlider({ lengthMm, min, max, widthPx, heightPx, base, disabled, onChange }: Props) {
  // With a base, length_mm IS the base footprint (disc diameter / square side):
  // the artwork auto-scales to fit inside a 3 mm rim. Without one, it's the
  // longest side of the artwork bounding box.
  const hasBase = base !== 'none';
  const { w, h } = hasBase
    ? { w: lengthMm, h: lengthMm }
    : scaledDims(lengthMm, widthPx, heightPx);
  const label = hasBase
    ? `COASTER SIZE — ${base === 'disc' ? 'DISC DIAMETER' : 'SIDE LENGTH'}`
    : 'LONGEST SIDE';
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
        aria-label={hasBase ? 'Base size in millimeters' : 'Longest side in millimeters'}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="size-foot">
        <span className="size-bound">{min} mm</span>
        <span className="size-dims">
          ≙ {w.toFixed(1)} × {h.toFixed(1)} mm{hasBase ? ' base' : ''}
        </span>
        <span className="size-bound">{max} mm</span>
      </div>
    </div>
  );
}
