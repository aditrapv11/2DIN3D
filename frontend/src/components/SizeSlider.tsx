interface Props {
  lengthMm: number;
  min: number;
  max: number;
  widthPx: number;
  heightPx: number;
  disabled: boolean;
  onChange: (mm: number) => void;
}

/** W × H in mm given the longest side and the pixel aspect ratio. */
export function scaledDims(lengthMm: number, widthPx: number, heightPx: number): { w: number; h: number } {
  if (widthPx <= 0 || heightPx <= 0) return { w: lengthMm, h: lengthMm };
  if (widthPx >= heightPx) return { w: lengthMm, h: (lengthMm * heightPx) / widthPx };
  return { w: (lengthMm * widthPx) / heightPx, h: lengthMm };
}

export default function SizeSlider({ lengthMm, min, max, widthPx, heightPx, disabled, onChange }: Props) {
  const { w, h } = scaledDims(lengthMm, widthPx, heightPx);
  return (
    <div className="size-block">
      <div className="size-head">
        <span className="micro-label">LONGEST SIDE</span>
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
        aria-label="Longest side in millimeters"
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="size-foot">
        <span className="size-bound">{min} mm</span>
        <span className="size-dims">
          ≙ {w.toFixed(1)} × {h.toFixed(1)} mm
        </span>
        <span className="size-bound">{max} mm</span>
      </div>
    </div>
  );
}
