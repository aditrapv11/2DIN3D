import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type {
  AnalyzeResponse,
  AnalyzeResult,
  BackgroundInfo,
  LogoPlacement,
  Rgb,
  SignFont,
  SignShape,
} from '../api';
import { composeSign, needsBackgroundPick } from '../api';
import BackgroundPicker from './BackgroundPicker';

interface Props {
  disabled: boolean;
  /**
   * Compose success — feeds the same ANALYZE_OK path (the response IS an
   * analyze response), plus the plaque shape the artwork was composed with
   * (it becomes the generate request's `base`).
   */
  onComposed: (data: AnalyzeResponse, shape: SignShape) => void;
}

/** Settle time after the last edit before auto-composing. */
const COMPOSE_DEBOUNCE_MS = 600;
const MAX_LINE_CHARS = 24;

/**
 * The real OFL fonts live on the BACKEND (it renders the artwork) — these
 * stacks are on-screen approximations for the picker cards only, plus a
 * plain-words label so the approximation never has to carry the meaning.
 */
const FONTS: { value: SignFont; label: string; sub: string; css: CSSProperties }[] = [
  {
    value: 'archivo',
    label: 'Archivo Black',
    sub: 'display sans',
    css: { fontFamily: "'Archivo', system-ui, sans-serif", fontWeight: 800 },
  },
  {
    value: 'nunito',
    label: 'Nunito ExtraBold',
    sub: 'rounded sans',
    css: { fontFamily: "'Nunito', 'Trebuchet MS', 'Segoe UI', sans-serif", fontWeight: 800 },
  },
  {
    value: 'zilla',
    label: 'Zilla Slab Bold',
    sub: 'slab serif',
    css: { fontFamily: "'Zilla Slab', Rockwell, 'Roboto Slab', serif", fontWeight: 700 },
  },
];

/** Hex presets (no '#'), darkest first — #111111 is the compose default. */
const COLOR_PRESETS = ['111111', 'f5eee2', 'ff7a1a', 'c0392b', '2e6fb7', '3a7d44'] as const;

const PLACEMENTS: { value: LogoPlacement; label: string }[] = [
  { value: 'left', label: 'LEFT' },
  { value: 'right', label: 'RIGHT' },
  { value: 'above', label: 'ABOVE' },
];

/* Tiny plaque outlines (top view) for the shape picker. */

function ShapeRect() {
  return (
    <svg viewBox="0 0 52 24" className="shape-icon" aria-hidden="true">
      <rect x="2" y="3" width="48" height="18" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function ShapePill() {
  return (
    <svg viewBox="0 0 52 24" className="shape-icon" aria-hidden="true">
      <rect x="2" y="3" width="48" height="18" rx="9" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function ShapePennant() {
  return (
    <svg viewBox="0 0 52 24" className="shape-icon" aria-hidden="true">
      <path d="M2 3h36l12 9-12 9H2z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="miter" />
    </svg>
  );
}

const SHAPES: { value: SignShape; label: string; sub: string; icon: () => JSX.Element }[] = [
  { value: 'rect', label: 'RECT', sub: 'h = 37.5% of width', icon: ShapeRect },
  { value: 'pill', label: 'PILL', sub: 'h = 37.5% of width', icon: ShapePill },
  { value: 'pennant', label: 'PENNANT', sub: 'h = 33% · pointed end', icon: ShapePennant },
];

function toHexNoHash(cssHex: string): string {
  return cssHex.replace(/^#/, '').toLowerCase();
}

/**
 * SIGN COMPOSER — the artwork is built in-app (POST /api/compose): text,
 * typeface, plaque shape, text color and an optional logo. Auto-composes
 * 600 ms after any change once the text is non-empty; an in-flight compose
 * superseded by a newer one is ignored (AbortController, same pattern as
 * App's runGenerate).
 */
export default function SignComposer({ disabled, onComposed }: Props) {
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [font, setFont] = useState<SignFont>('archivo');
  const [shape, setShape] = useState<SignShape>('rect');
  /** CSS hex WITH '#' (native color input format); stripped before sending. */
  const [textColor, setTextColor] = useState('#111111');
  const [logo, setLogo] = useState<File | null>(null);
  const [logoPlacement, setLogoPlacement] = useState<LogoPlacement>('left');
  /** Explicit background cut applied to the current logo (hex no '#'). */
  const [logoBg, setLogoBg] = useState<{ hex: string; tol: number } | null>(null);
  /** Open background picker for the logo (mandatory pick or ADJUST). */
  const [pick, setPick] = useState<{ initialBg: Rgb; initialTol: number } | null>(null);
  /** What the last successful compose did to the logo's background. */
  const [logoBgInfo, setLogoBgInfo] = useState<BackgroundInfo | null>(null);
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const logoInputRef = useRef<HTMLInputElement>(null);
  /** In-flight compose; replaced (and the old one aborted) by each newer run. */
  const abortRef = useRef<AbortController | null>(null);
  /**
   * Params of the last SUCCESSFUL compose (logo compared by reference) — the
   * effect skips when nothing changed, so re-runs that aren't edits (e.g.
   * `disabled` flipping back after a build) don't re-compose and trash the
   * result.
   */
  const lastComposedRef = useRef<{
    text: string;
    font: SignFont;
    shape: SignShape;
    color: string;
    logo: File | null;
    placement: LogoPlacement;
    logoBg: { hex: string; tol: number } | null;
  } | null>(null);
  // Latest onComposed without making it a debounce trigger.
  const onComposedRef = useRef(onComposed);
  useEffect(() => {
    onComposedRef.current = onComposed;
  });

  // Contract text: 1–2 lines joined by '\n', each trimmed and non-empty.
  const text = [line1, line2]
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .join('\n');

  type ComposeRun = {
    text: string;
    font: SignFont;
    shape: SignShape;
    color: string;
    logo: File | null;
    placement: LogoPlacement;
    logoBg: { hex: string; tol: number } | null;
  };

  /**
   * One compose round-trip with the supersede pattern. Returns null when a
   * newer run took over; rethrows API errors (callers decide where they
   * surface — the composer error box or the background picker panel).
   */
  const runCompose = useCallback(async (params: ComposeRun): Promise<AnalyzeResult | null> => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setComposing(true);
    setError(null);
    try {
      const data = await composeSign(
        {
          text: params.text,
          font: params.font,
          shape: params.shape,
          textColor: params.color,
          ...(params.logo !== null
            ? {
                logo: params.logo,
                logoPlacement: params.placement,
                ...(params.logoBg !== null
                  ? { logoBg: params.logoBg.hex, logoBgTol: params.logoBg.tol }
                  : {}),
              }
            : {}),
        },
        controller.signal,
      );
      return abortRef.current === controller ? data : null;
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setComposing(false);
      }
    }
  }, []);

  /** Shared success path: record the run, surface the analysis. */
  const handleComposed = useCallback((params: ComposeRun, data: AnalyzeResponse) => {
    lastComposedRef.current = params;
    setLogoBgInfo(params.logo !== null ? data.background : null);
    onComposedRef.current(data, params.shape);
  }, []);

  // Auto-compose: debounce after ANY change once text is non-empty.
  useEffect(() => {
    if (disabled || text === '') return undefined;
    const params: ComposeRun = {
      text,
      font,
      shape,
      color: toHexNoHash(textColor),
      logo,
      placement: logoPlacement,
      logoBg,
    };
    const last = lastComposedRef.current;
    const sameBg =
      last !== null &&
      (last.logoBg === params.logoBg ||
        (last.logoBg !== null &&
          params.logoBg !== null &&
          last.logoBg.hex === params.logoBg.hex &&
          last.logoBg.tol === params.logoBg.tol));
    const unchanged =
      last !== null &&
      last.text === params.text &&
      last.font === params.font &&
      last.shape === params.shape &&
      last.color === params.color &&
      last.logo === params.logo &&
      (params.logo === null || (last.placement === params.placement && sameBg));
    if (unchanged) return undefined;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const data = await runCompose(params);
          if (data === null) return; // superseded by a newer compose
          if (needsBackgroundPick(data)) {
            // opaque logo, no auto-removable border: the user must pick the
            // background color on the logo before the sign can compose
            setPick({ initialBg: data.suggestedBg, initialTol: 32 });
            return;
          }
          handleComposed(params, data);
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          setError(err instanceof Error ? err.message : 'Compose failed — please try again.');
        }
      })();
    }, COMPOSE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [disabled, text, font, shape, textColor, logo, logoPlacement, logoBg, runCompose, handleComposed]);

  // On unmount (e.g. product switched away mid-compose): abandon the run.
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const pickLogo = (files: FileList | null) => {
    const f = files?.[0];
    if (f) {
      // a new file invalidates any background cut chosen for the previous one
      setLogo(f);
      setLogoBg(null);
      setLogoBgInfo(null);
      setPick(null);
      setError(null);
    }
  };

  const removeLogo = () => {
    setLogo(null);
    setLogoBg(null);
    setLogoBgInfo(null);
    setPick(null);
  };

  /**
   * Apply an explicit background cut from the picker: compose immediately
   * (no debounce) so a rejection (400 detail) lands in the picker panel,
   * which stays open. Success closes it and feeds the analysis as usual.
   */
  const handleApplyLogoBg = async (bgHex: string, tol: number) => {
    const params: ComposeRun = {
      text,
      font,
      shape,
      color: toHexNoHash(textColor),
      logo,
      placement: logoPlacement,
      logoBg: { hex: bgHex, tol },
    };
    const data = await runCompose(params);
    if (data === null) return; // superseded by a newer compose
    if (needsBackgroundPick(data)) {
      // contract-wise this shouldn't happen with an explicit cut; stay open
      setPick({ initialBg: data.suggestedBg, initialTol: tol });
      return;
    }
    setLogoBg({ hex: bgHex, tol });
    setPick(null);
    handleComposed(params, data);
  };

  const busy = disabled;

  return (
    <div className="composer">
      <div className="composer-head">
        <span className="composer-tag">IN-APP ART</span>
        <h3 className="composer-title">SIGN COMPOSER</h3>
        <span className="composer-status" aria-live="polite">
          {composing ? (
            <>
              <span className="dz-spinner sm" aria-hidden="true" /> composing…
            </>
          ) : text === '' ? (
            'type the sign text to compose'
          ) : (
            'auto-composes as you type'
          )}
        </span>
      </div>

      <div className="composer-grid">
        <div className="composer-col">
          <span className="micro-label">SIGN TEXT — 1–2 LINES · MAX {MAX_LINE_CHARS} CHARS EACH</span>
          <input
            type="text"
            className="composer-input"
            maxLength={MAX_LINE_CHARS}
            value={line1}
            placeholder="LINE 1 — e.g. STAFF PICKS"
            disabled={busy}
            aria-label="Sign text, line 1"
            onChange={(e) => setLine1(e.target.value)}
          />
          <input
            type="text"
            className="composer-input"
            maxLength={MAX_LINE_CHARS}
            value={line2}
            placeholder="LINE 2 (optional)"
            disabled={busy}
            aria-label="Sign text, line 2 (optional)"
            onChange={(e) => setLine2(e.target.value)}
          />

          <div className="step-sub">
            <span className="micro-label">TYPEFACE</span>
          </div>
          <div className="font-row" role="radiogroup" aria-label="Sign typeface">
            {FONTS.map((f) => (
              <button
                key={f.value}
                type="button"
                role="radio"
                aria-checked={font === f.value}
                className={`font-card${font === f.value ? ' is-active' : ''}`}
                disabled={busy}
                onClick={() => setFont(f.value)}
              >
                <span className="font-name" style={f.css}>
                  {f.label}
                </span>
                <span className="font-sub">{f.sub}</span>
              </button>
            ))}
          </div>

          <div className="step-sub">
            <span className="micro-label">PLAQUE SHAPE</span>
          </div>
          <div className="base-seg" role="radiogroup" aria-label="Plaque shape">
            {SHAPES.map((s) => (
              <button
                key={s.value}
                type="button"
                role="radio"
                aria-checked={shape === s.value}
                className={`base-opt${shape === s.value ? ' is-active' : ''}`}
                disabled={busy}
                onClick={() => setShape(s.value)}
              >
                <s.icon />
                <span className="base-opt-label">{s.label}</span>
                <span className="base-opt-sub">{s.sub}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="composer-col">
          <div>
            <span className="micro-label">TEXT COLOR</span>
            <div className="preset-row">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`preset${toHexNoHash(textColor) === hex ? ' is-active' : ''}`}
                  style={{ background: `#${hex}` }}
                  disabled={busy}
                  aria-label={`text color #${hex}`}
                  onClick={() => setTextColor(`#${hex}`)}
                />
              ))}
              <input
                type="color"
                className="color-input"
                value={textColor}
                disabled={busy}
                aria-label="Custom text color"
                onChange={(e) => setTextColor(e.target.value)}
              />
            </div>
            <p className="composer-copy">
              cosmetic — it sets the preview/grouping color; the printed color is whatever filament
              the slot maps to.
            </p>
          </div>

          <div>
            <span className="micro-label">LOGO — OPTIONAL PNG</span>
            <div className="logo-row">
              <button
                type="button"
                className="btn-ghost"
                disabled={busy}
                onClick={() => logoInputRef.current?.click()}
              >
                {logo === null ? '+ add a logo' : '⟲ replace logo'}
              </button>
              {logo !== null && (
                <>
                  <span className="logo-name">{logo.name}</span>
                  <button type="button" className="btn-ghost" disabled={busy} onClick={removeLogo}>
                    ✕ remove
                  </button>
                </>
              )}
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,.png"
                hidden
                onChange={(e) => {
                  pickLogo(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
            <div className="placement-seg" role="radiogroup" aria-label="Logo placement">
              {PLACEMENTS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  role="radio"
                  aria-checked={logo !== null && logoPlacement === p.value}
                  className={`placement-opt${logo !== null && logoPlacement === p.value ? ' is-active' : ''}`}
                  disabled={busy || logo === null}
                  onClick={() => setLogoPlacement(p.value)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <p className="composer-copy">
              needs transparency (or a plain background we can cut) — text auto-sizes to fill the
              remaining area.
            </p>
            {logo !== null && pick === null && logoBgInfo !== null && logoBgInfo.applied && (
              <button
                type="button"
                className="btn-ghost"
                disabled={busy}
                onClick={() =>
                  setPick({
                    initialBg: logoBgInfo.color ?? [255, 255, 255],
                    initialTol: logoBgInfo.tolerance ?? 32,
                  })
                }
              >
                ✂ logo background removed {logoBgInfo.auto ? 'automatically ' : ''}— adjust
              </button>
            )}
          </div>

          {error !== null && (
            <div className="inline-error" role="alert">
              <span className="inline-error-tag">NO COMPOSE</span>
              <span>{error}</span>
            </div>
          )}
        </div>
      </div>

      {pick !== null && logo !== null && (
        <div className="composer-pick">
          <BackgroundPicker
            file={logo}
            fileName={logo.name}
            initialBg={pick.initialBg}
            initialTol={pick.initialTol}
            mode={logoBg !== null || logoBgInfo?.applied === true ? 'adjust' : 'pick'}
            onApply={handleApplyLogoBg}
            onCancel={() => {
              setPick(null);
              // a mandatory pick that's abandoned leaves an un-composable
              // logo — drop it rather than fail on the next compose
              if (logoBg === null && logoBgInfo?.applied !== true) removeLogo();
            }}
            onReplace={() => {
              removeLogo();
              logoInputRef.current?.click();
            }}
          />
        </div>
      )}
    </div>
  );
}
