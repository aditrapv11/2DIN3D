import { forwardRef } from 'react';
import type { BaseShape } from '../api';

interface Props {
  value: BaseShape;
  disabled: boolean;
  onChange: (b: BaseShape) => void;
}

/* Tiny top-view icons: silhouette alone / art inlaid in a disc / in a rounded
   square. The "art" is the same little three-lobe blob in each. */

function ArtBlob({ x = 0, y = 0, s = 1 }: { x?: number; y?: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <circle cx="-5" cy="2" r="4.6" />
      <circle cx="5" cy="2" r="4.6" />
      <circle cx="0" cy="-4.5" r="4.6" />
    </g>
  );
}

function IconNoBase() {
  return (
    <svg viewBox="0 0 36 36" className="base-icon" aria-hidden="true">
      <g fill="currentColor" transform="translate(18 19)">
        <ArtBlob s={1.45} />
      </g>
    </svg>
  );
}

function IconDisc() {
  return (
    <svg viewBox="0 0 36 36" className="base-icon" aria-hidden="true">
      <circle cx="18" cy="18" r="14" fill="none" stroke="currentColor" strokeWidth="2" />
      <g fill="currentColor" opacity="0.55" transform="translate(18 19)">
        <ArtBlob />
      </g>
    </svg>
  );
}

function IconSquare() {
  return (
    <svg viewBox="0 0 36 36" className="base-icon" aria-hidden="true">
      <rect x="5" y="5" width="26" height="26" rx="6" fill="none" stroke="currentColor" strokeWidth="2" />
      <g fill="currentColor" opacity="0.55" transform="translate(18 19)">
        <ArtBlob />
      </g>
    </svg>
  );
}

const OPTIONS: { value: BaseShape; label: string; icon: () => JSX.Element; sub: string }[] = [
  { value: 'none', label: 'NO BASE', icon: IconNoBase, sub: 'silhouette only' },
  { value: 'disc', label: 'DISC', icon: IconDisc, sub: 'art inlaid in a circle' },
  { value: 'square', label: 'ROUNDED SQUARE', icon: IconSquare, sub: 'art inlaid in a square' },
];

/**
 * Coaster-only base shape toggle. With a base, the artwork auto-scales to fit
 * inside a 3 mm rim and the size slider sets the base size.
 */
const BaseShapePicker = forwardRef<HTMLDivElement, Props>(function BaseShapePicker(
  { value, disabled, onChange },
  ref,
) {
  return (
    <div className="base-block" ref={ref} tabIndex={-1}>
      <div className="base-seg" role="radiogroup" aria-label="Coaster base shape">
        {OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={value === opt.value}
            data-base={opt.value}
            className={`base-opt${value === opt.value ? ' is-active' : ''}`}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
          >
            <opt.icon />
            <span className="base-opt-label">{opt.label}</span>
            <span className="base-opt-sub">{opt.sub}</span>
          </button>
        ))}
      </div>
      <p className="base-note">
        {value === 'none'
          ? 'The coaster is cut to the artwork silhouette.'
          : 'Artwork auto-scales to fit inside a 3 mm rim — the slider now sets the base size.'}
      </p>
    </div>
  );
});

export default BaseShapePicker;
