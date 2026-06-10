import { forwardRef } from 'react';
import type { BaseShape, Product } from '../api';

interface Props {
  /** Drives the helper note under the segment (rim vs lug vs tray walls). */
  product: Product;
  /** Pickable shapes for this product (from PRODUCT_SPECS — sign never renders this picker). */
  options: BaseShape[];
  value: BaseShape;
  disabled: boolean;
  onChange: (b: BaseShape) => void;
}

/* Tiny top-view icons: silhouette alone / art inlaid in a disc / rounded
   square / octagon. The "art" is the same little three-lobe blob in each. */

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

function IconOctagon() {
  return (
    <svg viewBox="0 0 36 36" className="base-icon" aria-hidden="true">
      <polygon
        points="13,4 23,4 32,13 32,23 23,32 13,32 4,23 4,13"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <g fill="currentColor" opacity="0.55" transform="translate(18 19)">
        <ArtBlob />
      </g>
    </svg>
  );
}

/** Pickable shapes only — sign shapes (rect/pill/pennant) live in the composer. */
const SHAPE_META: Partial<Record<BaseShape, { label: string; icon: () => JSX.Element; sub: string }>> = {
  none: { label: 'NO BASE', icon: IconNoBase, sub: 'silhouette only' },
  disc: { label: 'DISC', icon: IconDisc, sub: 'art inlaid in a circle' },
  square: { label: 'ROUNDED SQUARE', icon: IconSquare, sub: 'art inlaid in a square' },
  octagon: { label: 'OCTAGON', icon: IconOctagon, sub: 'art inlaid across flats' },
};

/** Helper note under the segment, per product + current pick. */
function noteFor(product: Product, value: BaseShape): string {
  if (value === 'none') return 'The part is cut to the artwork silhouette.';
  if (product === 'tray') {
    return 'Art inlays face-up into the floor inside the walls — the slider sets the outer footprint.';
  }
  if (product === 'keychain' || product === 'bagtag') {
    return 'Artwork auto-scales to fit the base — the hanger lug (and its hole) extends beyond the size you set.';
  }
  return 'Artwork auto-scales to fit inside a 3 mm rim — the slider now sets the base size.';
}

/**
 * Base shape toggle for products with a choice (coaster none/disc/square;
 * keychain/bagtag disc/square; tray disc/octagon). With a base, the artwork
 * auto-scales onto it and the size slider sets the base size.
 */
const BaseShapePicker = forwardRef<HTMLDivElement, Props>(function BaseShapePicker(
  { product, options, value, disabled, onChange },
  ref,
) {
  return (
    <div className="base-block" ref={ref} tabIndex={-1}>
      <div className="base-seg" role="radiogroup" aria-label="Base shape">
        {options.map((opt) => {
          const meta = SHAPE_META[opt];
          if (!meta) return null; // sign shapes never reach this picker
          return (
            <button
              key={opt}
              type="button"
              role="radio"
              aria-checked={value === opt}
              data-base={opt}
              className={`base-opt${value === opt ? ' is-active' : ''}`}
              disabled={disabled}
              onClick={() => onChange(opt)}
            >
              <meta.icon />
              <span className="base-opt-label">{meta.label}</span>
              <span className="base-opt-sub">{meta.sub}</span>
            </button>
          );
        })}
      </div>
      <p className="base-note">{noteFor(product, value)}</p>
    </div>
  );
});

export default BaseShapePicker;
