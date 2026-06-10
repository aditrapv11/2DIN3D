import type { Product } from '../api';

interface Props {
  value: Product;
  disabled: boolean;
  onChange: (p: Product) => void;
}

/** Tiny true-ish cross-section diagrams (side view, front face DOWN as printed). */
function BookmarkSection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      {/* build plate */}
      <line x1="4" y1="30" x2="116" y2="30" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* backing layer (0.6mm) */}
      <rect x="14" y="18" width="92" height="6" fill="var(--swatch-ink)" />
      {/* front face layer with color inlays (0.6mm, against plate) */}
      <rect x="14" y="24" width="92" height="6" fill="var(--swatch-ink)" />
      <rect x="30" y="24" width="18" height="6" fill="var(--accent)" />
      <rect x="58" y="24" width="12" height="6" fill="#4d9ee0" />
      <rect x="80" y="24" width="16" height="6" fill="#e0c24d" />
      <text x="110" y="23" className="xsec-dim" textAnchor="end">1.2 mm</text>
    </svg>
  );
}

function CoasterSection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      <line x1="4" y1="32" x2="116" y2="32" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* thick body (4.3mm) */}
      <rect x="14" y="6" width="92" height="26" fill="var(--swatch-ink)" />
      {/* flush inlays at front face (bottom, 1.0mm) */}
      <rect x="28" y="26" width="20" height="6" fill="var(--accent)" />
      <rect x="56" y="26" width="14" height="6" fill="#4d9ee0" />
      <rect x="78" y="26" width="18" height="6" fill="#e0c24d" />
      <text x="110" y="16" className="xsec-dim" textAnchor="end">4.3 mm</text>
    </svg>
  );
}

export default function ProductPicker({ value, disabled, onChange }: Props) {
  return (
    <div className="product-row" role="radiogroup" aria-label="Product type">
      <button
        type="button"
        role="radio"
        aria-checked={value === 'bookmark'}
        className={`product-card${value === 'bookmark' ? ' is-active' : ''}`}
        disabled={disabled}
        onClick={() => onChange('bookmark')}
      >
        <span className="product-name">BOOKMARK</span>
        <BookmarkSection />
        <span className="product-spec">
          1.2 mm thin · two layers · colors inlaid 0.6 mm into the front face
        </span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'coaster'}
        className={`product-card${value === 'coaster' ? ' is-active' : ''}`}
        disabled={disabled}
        onClick={() => onChange('coaster')}
      >
        <span className="product-name">COASTER</span>
        <CoasterSection />
        <span className="product-spec">
          4.3 mm thick slab · colors inlaid 1.0 mm, flush at the front face
        </span>
      </button>
    </div>
  );
}
