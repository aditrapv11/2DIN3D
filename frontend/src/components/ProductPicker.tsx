import type { Product } from '../api';

interface Props {
  value: Product;
  disabled: boolean;
  onChange: (p: Product) => void;
}

/**
 * Tiny true-ish cross-section diagrams (side view). Everything prints front
 * face DOWN against the plate — color inlays sit at the bottom — except the
 * tray, which prints floor-down with the art inlaid face-UP into the floor.
 */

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

function KeychainSection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      <line x1="4" y1="30" x2="116" y2="30" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* small disc body (2.4mm) */}
      <rect x="44" y="16" width="58" height="14" fill="var(--swatch-ink)" />
      {/* hanger lug, split by the 5mm ring hole punching through all layers */}
      <rect x="26" y="18" width="7" height="12" fill="var(--swatch-ink)" />
      <rect x="38" y="18" width="6" height="12" fill="var(--swatch-ink)" />
      {/* color inlays at front face (bottom, 0.8mm) */}
      <rect x="52" y="25" width="14" height="5" fill="var(--accent)" />
      <rect x="74" y="25" width="12" height="5" fill="#4d9ee0" />
      <text x="112" y="13" className="xsec-dim" textAnchor="end">2.4 mm</text>
    </svg>
  );
}

function BagtagSection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      <line x1="4" y1="30" x2="116" y2="30" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* tag body (2.4mm) */}
      <rect x="48" y="16" width="58" height="14" fill="var(--swatch-ink)" />
      {/* lug, split by the wide 14×4mm strap slot */}
      <rect x="16" y="18" width="6" height="12" fill="var(--swatch-ink)" />
      <rect x="40" y="18" width="8" height="12" fill="var(--swatch-ink)" />
      {/* color inlays at front face (bottom, 0.8mm) */}
      <rect x="56" y="25" width="16" height="5" fill="var(--accent)" />
      <rect x="80" y="25" width="12" height="5" fill="#e0c24d" />
      <text x="112" y="13" className="xsec-dim" textAnchor="end">2.4 mm</text>
    </svg>
  );
}

function SignSection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      <line x1="4" y1="30" x2="116" y2="30" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* wide plaque (3.0mm) */}
      <rect x="8" y="14" width="104" height="16" fill="var(--swatch-ink)" />
      {/* text inlaid at the front face (bottom, 0.8mm) */}
      <rect x="20" y="25" width="22" height="5" fill="var(--accent)" />
      <rect x="50" y="25" width="16" height="5" fill="#4d9ee0" />
      <rect x="74" y="25" width="24" height="5" fill="#e0c24d" />
      <text x="110" y="11" className="xsec-dim" textAnchor="end">3.0 mm</text>
    </svg>
  );
}

function TraySection() {
  return (
    <svg viewBox="0 0 120 36" className="xsec" aria-hidden="true">
      <line x1="4" y1="32" x2="116" y2="32" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="3 3" />
      {/* floor (3mm) printed against the plate */}
      <rect x="14" y="25" width="92" height="7" fill="var(--swatch-ink)" />
      {/* 13mm walls at both ends */}
      <rect x="14" y="4" width="7" height="28" fill="var(--swatch-ink)" />
      <rect x="99" y="4" width="7" height="28" fill="var(--swatch-ink)" />
      {/* art inlaid face-UP into the floor interior */}
      <rect x="32" y="25" width="16" height="3" fill="var(--accent)" />
      <rect x="56" y="25" width="12" height="3" fill="#4d9ee0" />
      <rect x="76" y="25" width="14" height="3" fill="#e0c24d" />
      {/* art-faces-up arrow */}
      <path d="M60 20v-9m0 0-4 4m4-4 4 4" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="square" />
      <text x="112" y="13" className="xsec-dim" textAnchor="end">16 mm</text>
    </svg>
  );
}

const PRODUCTS: { value: Product; name: string; section: () => JSX.Element; spec: string }[] = [
  {
    value: 'bookmark',
    name: 'BOOKMARK',
    section: BookmarkSection,
    spec: '1.2 mm thin · two layers · colors inlaid 0.6 mm into the front face',
  },
  {
    value: 'coaster',
    name: 'COASTER',
    section: CoasterSection,
    spec: '4.3 mm thick slab · colors inlaid 1.0 mm, flush at the front face',
  },
  {
    value: 'keychain',
    name: 'KEYCHAIN',
    section: KeychainSection,
    spec: '2.4 mm fob on a disc or square base · hanger lug + 5 mm ring hole',
  },
  {
    value: 'bagtag',
    name: 'BAG TAG',
    section: BagtagSection,
    spec: '2.4 mm tag on a disc or square base · lug + 14 × 4 mm strap slot',
  },
  {
    value: 'sign',
    name: 'SIGN',
    section: SignSection,
    spec: '3.0 mm plaque · text composed on the bench · rect / pill / pennant',
  },
  {
    value: 'tray',
    name: 'DICE TRAY',
    section: TraySection,
    spec: '3.0 mm floor + 13 mm walls · art inlaid face-UP · disc / octagon',
  },
];

export default function ProductPicker({ value, disabled, onChange }: Props) {
  return (
    <div className="product-row" role="radiogroup" aria-label="Product type">
      {PRODUCTS.map((p) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={value === p.value}
          className={`product-card${value === p.value ? ' is-active' : ''}`}
          disabled={disabled}
          onClick={() => onChange(p.value)}
        >
          <span className="product-name">{p.name}</span>
          <p.section />
          <span className="product-spec">{p.spec}</span>
        </button>
      ))}
    </div>
  );
}
