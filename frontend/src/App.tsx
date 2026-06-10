import { useCallback, useMemo, useReducer, useRef } from 'react';
import type {
  AnalyzeResponse,
  BaseShape,
  ColorGroup,
  GenerateRequest,
  GenerateResponse,
  Product,
  Rgb,
} from './api';
import { analyzePng, generateModel } from './api';
import { dominantDisplay } from './color';
import BaseShapePicker from './components/BaseShapePicker';
import BuildProgress from './components/BuildProgress';
import GroupMapper, { type GroupSlot } from './components/GroupMapper';
import ProductPicker from './components/ProductPicker';
import ResultPanel from './components/ResultPanel';
import SizeSlider, { scaledDims } from './components/SizeSlider';
import UploadZone from './components/UploadZone';

// ---------------------------------------------------------------------------
// Product facts (CONTRACT.md)
// ---------------------------------------------------------------------------

const PRODUCT_SPECS: Record<Product, { min: number; max: number; def: number }> = {
  bookmark: { min: 80, max: 250, def: 240 },
  coaster: { min: 60, max: 150, def: 95 },
};

const OUTLINE_FALLBACK: Rgb = [10, 10, 10];
const SLOT_NAMES = ['Outline', 'Color 1', 'Color 2', 'Color 3'] as const;

// ---------------------------------------------------------------------------
// State machine: idle → analyzing → configuring → generating → result
// ---------------------------------------------------------------------------

type Phase = 'idle' | 'analyzing' | 'configuring' | 'generating' | 'result';

interface State {
  phase: Phase;
  fileName: string | null;
  analyze: AnalyzeResponse | null;
  uploadError: string | null;
  generateError: string | null;
  // configuration
  slots: GroupSlot[];
  product: Product;
  lengthMm: number;
  /** Coaster base shape; bookmarks always send "none". */
  base: BaseShape;
  // output
  result: GenerateResponse | null;
  /** Snapshot of the request that produced `result`, to flag stale builds. */
  builtWith: string | null;
}

type Action =
  | { type: 'ANALYZE_START'; fileName: string }
  | { type: 'ANALYZE_OK'; data: AnalyzeResponse }
  | { type: 'ANALYZE_FAIL'; message: string }
  | { type: 'MOVE_CLUSTER'; clusterId: number; slotIndex: number }
  | { type: 'SET_PRODUCT'; product: Product }
  | { type: 'SET_LENGTH'; lengthMm: number }
  | { type: 'SET_BASE'; base: BaseShape }
  | { type: 'GENERATE_START' }
  | { type: 'GENERATE_OK'; data: GenerateResponse; builtWith: string }
  | { type: 'GENERATE_FAIL'; message: string }
  | { type: 'RESET' };

const initialState: State = {
  phase: 'idle',
  fileName: null,
  analyze: null,
  uploadError: null,
  generateError: null,
  slots: SLOT_NAMES.map((name) => ({ name, clusterIds: [] })),
  product: 'bookmark',
  lengthMm: PRODUCT_SPECS.bookmark.def,
  base: 'none',
  result: null,
  builtWith: null,
};

/** Map suggestedGroups onto the 4 fixed slots; any stray clusters land in Outline. */
function slotsFromAnalyze(a: AnalyzeResponse): GroupSlot[] {
  const slots: GroupSlot[] = SLOT_NAMES.map((name) => ({ name, clusterIds: [] }));
  a.suggestedGroups.slice(0, 4).forEach((g, i) => {
    const slot = slots[i];
    if (slot) slot.clusterIds = [...g.clusterIds];
  });
  const assigned = new Set(slots.flatMap((s) => s.clusterIds));
  const outline = slots[0];
  if (outline) {
    for (const c of a.clusters) {
      if (!assigned.has(c.id)) outline.clusterIds.push(c.id);
    }
  }
  return slots;
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'ANALYZE_START':
      return { ...initialState, phase: 'analyzing', fileName: action.fileName };
    case 'ANALYZE_OK':
      return {
        ...state,
        phase: 'configuring',
        analyze: action.data,
        uploadError: null,
        slots: slotsFromAnalyze(action.data),
        product: 'bookmark',
        lengthMm: PRODUCT_SPECS.bookmark.def,
        base: 'none',
        result: null,
        builtWith: null,
      };
    case 'ANALYZE_FAIL':
      return { ...initialState, uploadError: action.message };
    case 'MOVE_CLUSTER': {
      const slots = state.slots.map((s, i) => ({
        ...s,
        clusterIds:
          i === action.slotIndex
            ? s.clusterIds.includes(action.clusterId)
              ? s.clusterIds
              : [...s.clusterIds, action.clusterId]
            : s.clusterIds.filter((id) => id !== action.clusterId),
      }));
      return { ...state, slots };
    }
    case 'SET_PRODUCT':
      return { ...state, product: action.product, lengthMm: PRODUCT_SPECS[action.product].def };
    case 'SET_LENGTH':
      return { ...state, lengthMm: action.lengthMm };
    case 'SET_BASE':
      return { ...state, base: action.base };
    case 'GENERATE_START':
      return { ...state, phase: 'generating', generateError: null };
    case 'GENERATE_OK':
      return { ...state, phase: 'result', result: action.data, builtWith: action.builtWith };
    case 'GENERATE_FAIL':
      return {
        ...state,
        phase: state.result ? 'result' : 'configuring',
        generateError: action.message,
      };
    case 'RESET':
      return initialState;
  }
}

// ---------------------------------------------------------------------------

function buildGroups(slots: GroupSlot[], analyze: AnalyzeResponse): ColorGroup[] {
  return slots
    .filter((s, i) => i === 0 || s.clusterIds.length > 0)
    .map((s, i) => ({
      name: s.name,
      clusterIds: [...s.clusterIds],
      display:
        i === 0 && s.clusterIds.length === 0
          ? OUTLINE_FALLBACK
          : dominantDisplay(s.clusterIds, analyze.clusters, OUTLINE_FALLBACK),
    }));
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const { phase, analyze } = state;
  const spec = PRODUCT_SPECS[state.product];
  const baseBlockRef = useRef<HTMLDivElement>(null);

  // Effective base: coaster-only — bookmarks always send "none" (contract 400s otherwise).
  const effectiveBase: BaseShape = state.product === 'coaster' ? state.base : 'none';

  const handleFile = useCallback(async (file: File) => {
    dispatch({ type: 'ANALYZE_START', fileName: file.name });
    try {
      const data = await analyzePng(file);
      dispatch({ type: 'ANALYZE_OK', data });
    } catch (err) {
      dispatch({
        type: 'ANALYZE_FAIL',
        message: err instanceof Error ? err.message : 'Upload failed — please try again.',
      });
    }
  }, []);

  const request: GenerateRequest | null = useMemo(() => {
    if (!analyze) return null;
    return {
      imageId: analyze.imageId,
      product: state.product,
      length_mm: state.lengthMm,
      base: effectiveBase,
      groups: buildGroups(state.slots, analyze),
    };
  }, [analyze, state.product, state.lengthMm, effectiveBase, state.slots]);

  const handleGenerate = useCallback(async () => {
    if (!request) return;
    const fingerprint = JSON.stringify(request);
    dispatch({ type: 'GENERATE_START' });
    try {
      const data = await generateModel(request);
      dispatch({ type: 'GENERATE_OK', data, builtWith: fingerprint });
    } catch (err) {
      dispatch({
        type: 'GENERATE_FAIL',
        message: err instanceof Error ? err.message : 'Generation failed — please try again.',
      });
    }
  }, [request]);

  /** One-click fix from the islands warning: disc base + jump to the toggle. */
  const handleAddBase = useCallback(() => {
    // The warning's action only exists for coaster builds; if the product
    // picker drifted to bookmark since, bring it back so the toggle is visible.
    if (state.product !== 'coaster') dispatch({ type: 'SET_PRODUCT', product: 'coaster' });
    dispatch({ type: 'SET_BASE', base: 'disc' });
    requestAnimationFrame(() => {
      const block = baseBlockRef.current;
      if (!block) return;
      block.scrollIntoView({ behavior: 'smooth', block: 'center' });
      block.querySelector<HTMLButtonElement>('button[data-base="disc"]')?.focus({ preventScroll: true });
    });
  }, [state.product]);

  const groupCount = request ? request.groups.length : 0;
  const stale =
    state.result !== null && state.builtWith !== null && request !== null
      ? JSON.stringify(request) !== state.builtWith
      : false;
  const busy = phase === 'generating';
  // With a base, the footprint is the base itself (length × length); the
  // artwork auto-scales to fit inside its 3 mm rim.
  const dims = analyze
    ? effectiveBase !== 'none'
      ? { w: state.lengthMm, h: state.lengthMm }
      : scaledDims(state.lengthMm, analyze.width_px, analyze.height_px)
    : null;
  /** Base shape the current result was built with (from the request snapshot). */
  const builtBase: BaseShape = state.builtWith
    ? ((JSON.parse(state.builtWith) as GenerateRequest).base ?? 'none')
    : 'none';

  return (
    <div className="shell">
      <div className="hazard-strip" aria-hidden="true" />
      <header className="masthead">
        <div className="masthead-row">
          <h1 className="wordmark">
            PLATE<span>PRESS</span>
          </h1>
          <div className="machine-tag">
            <span>BBL · P1S</span>
            <span>AMS × 4</span>
            <span>PNG → 3MF</span>
          </div>
        </div>
        <p className="tagline">
          Press a transparent PNG into a multi-color print — bookmarks &amp; coasters, inlaid in
          filament.
        </p>
      </header>

      <main>
        {/* ── 01 LOAD ───────────────────────────────────────────────── */}
        <section className="step">
          <div className="step-head">
            <span className="step-no">01</span>
            <h2 className="step-title">LOAD ARTWORK</h2>
            <span className="step-rule" aria-hidden="true" />
          </div>
          <UploadZone
            busy={phase === 'analyzing'}
            error={state.uploadError}
            loadedName={analyze ? state.fileName : null}
            thumbnail={analyze ? analyze.thumbnail : null}
            onFile={(f) => void handleFile(f)}
            onReset={() => dispatch({ type: 'RESET' })}
          />
        </section>

        {/* ── 02 MAP FILAMENTS ─────────────────────────────────────── */}
        {analyze && (
          <section className="step reveal">
            <div className="step-head">
              <span className="step-no">02</span>
              <h2 className="step-title">MAP FILAMENTS</h2>
              <span className="step-rule" aria-hidden="true" />
            </div>

            <div className="config-grid">
              <div className="art-card checker">
                <img src={analyze.thumbnail} alt="uploaded artwork" />
                <span className="art-px">
                  {analyze.width_px} × {analyze.height_px} px
                </span>
              </div>
              <GroupMapper
                clusters={analyze.clusters}
                slots={state.slots}
                disabled={busy}
                onMove={(clusterId, slotIndex) => dispatch({ type: 'MOVE_CLUSTER', clusterId, slotIndex })}
              />
            </div>

            <div className="step-sub">
              <span className="micro-label">PRODUCT</span>
            </div>
            <ProductPicker
              value={state.product}
              disabled={busy}
              onChange={(p) => dispatch({ type: 'SET_PRODUCT', product: p })}
            />

            {state.product === 'coaster' && (
              <>
                <div className="step-sub">
                  <span className="micro-label">BASE</span>
                </div>
                <BaseShapePicker
                  ref={baseBlockRef}
                  value={state.base}
                  disabled={busy}
                  onChange={(b) => dispatch({ type: 'SET_BASE', base: b })}
                />
              </>
            )}

            <SizeSlider
              lengthMm={state.lengthMm}
              min={spec.min}
              max={spec.max}
              widthPx={analyze.width_px}
              heightPx={analyze.height_px}
              base={effectiveBase}
              disabled={busy}
              onChange={(mm) => dispatch({ type: 'SET_LENGTH', lengthMm: mm })}
            />
          </section>
        )}

        {/* ── 03 BUILD ─────────────────────────────────────────────── */}
        {analyze && (
          <section className="step reveal">
            <div className="step-head">
              <span className="step-no">03</span>
              <h2 className="step-title">BUILD &amp; OUTPUT</h2>
              <span className="step-rule" aria-hidden="true" />
            </div>

            {phase === 'generating' ? (
              <BuildProgress />
            ) : (
              <div className="build-cta">
                <button type="button" className="btn-press" onClick={() => void handleGenerate()} disabled={!request}>
                  {state.result ? '⟴ RE-PRESS THE PLATE' : '⟴ PRESS THE PLATE'}
                </button>
                <span className="build-cta-meta">
                  {groupCount} filament{groupCount === 1 ? '' : 's'} · {state.product}
                  {dims ? ` · ${dims.w.toFixed(0)} × ${dims.h.toFixed(0)} mm` : ''}
                </span>
                {groupCount < 2 && (
                  <span className="build-cta-warn">
                    heads-up: only the outline slot is populated — move at least one cluster into a
                    color slot for a multi-color print.
                  </span>
                )}
              </div>
            )}

            {state.generateError !== null && phase !== 'generating' && (
              <div className="inline-error" role="alert">
                <span className="inline-error-tag">BUILD FAILED</span>
                <span>{state.generateError}</span>
                <button type="button" className="btn-ghost" onClick={() => void handleGenerate()}>
                  ↻ retry build
                </button>
              </div>
            )}

            {state.result && phase === 'result' && (
              <ResultPanel
                result={state.result}
                stale={stale}
                product={
                  state.builtWith
                    ? (JSON.parse(state.builtWith) as GenerateRequest).product
                    : state.product
                }
                builtBase={builtBase}
                onAddBase={handleAddBase}
              />
            )}

            {state.result && phase === 'result' && (
              <div className="restart-row">
                <button type="button" className="btn-ghost" onClick={() => dispatch({ type: 'RESET' })}>
                  ⟲ start over with new artwork
                </button>
              </div>
            )}
          </section>
        )}
      </main>

      <footer className="colophon">
        <span>PLATEPRESS · bench tool</span>
        <span>front face down · textured plate · no supports</span>
      </footer>
    </div>
  );
}
