import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type {
  AnalyzeResponse,
  BaseShape,
  ColorGroup,
  GenerateRequest,
  GenerateResponse,
  Product,
  Rgb,
} from './api';
import { analyzePng, generateModel, needsBackgroundPick } from './api';
import { dominantDisplay } from './color';
import BackgroundPicker from './components/BackgroundPicker';
import BaseShapePicker from './components/BaseShapePicker';
import BuildProgress from './components/BuildProgress';
import ConfirmButton from './components/ConfirmButton';
import GroupMapper, { type GroupSlot } from './components/GroupMapper';
import ProductPicker from './components/ProductPicker';
import ResultPanel from './components/ResultPanel';
import SizeSlider, { scaledDims } from './components/SizeSlider';
import UploadZone from './components/UploadZone';

// ---------------------------------------------------------------------------
// Product facts (CONTRACT.md)
// ---------------------------------------------------------------------------

const PRODUCT_SPECS: Record<Product, { min: number; max: number; def: number }> = {
  bookmark: { min: 80, max: 250, def: 150 },
  coaster: { min: 60, max: 150, def: 95 },
};

const OUTLINE_FALLBACK: Rgb = [10, 10, 10];
const SLOT_NAMES = ['Outline', 'Color 1', 'Color 2', 'Color 3'] as const;

/**
 * Client-side abort backstop for generate (CONTRACT.md): the server abandons
 * at 90 s with a 504, so anything still in flight at 120 s is a lost cause.
 */
const GENERATE_TIMEOUT_MS = 120_000;
const GENERATE_TIMEOUT_MESSAGE =
  'the build was taking too long (>2 min) and was abandoned — try a smaller size or simpler artwork.';

// ---------------------------------------------------------------------------
// State machine: idle → analyzing → (pickingBackground ⇄) configuring →
//                generating → result
// ---------------------------------------------------------------------------

type Phase = 'idle' | 'analyzing' | 'pickingBackground' | 'configuring' | 'generating' | 'result';

/** What the background picker panel was opened with. */
interface PickContext {
  imageId: string;
  initialBg: Rgb;
  initialTol: number;
  /**
   * true when opened via ADJUST from an existing analysis — cancel returns
   * to configuring untouched. false = mandatory pick (no analysis yet).
   */
  fromConfiguring: boolean;
}

interface State {
  phase: Phase;
  fileName: string | null;
  /** The original uploaded File — kept for full-res pixel-picking on canvas. */
  file: File | null;
  analyze: AnalyzeResponse | null;
  pick: PickContext | null;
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
  | { type: 'ANALYZE_START'; fileName: string; file: File }
  | { type: 'ANALYZE_OK'; data: AnalyzeResponse }
  | { type: 'ANALYZE_NEEDS_PICK'; imageId: string; suggestedBg: Rgb }
  | { type: 'OPEN_ADJUST' }
  | { type: 'CANCEL_PICK' }
  | { type: 'ANALYZE_FAIL'; message: string }
  | { type: 'MOVE_CLUSTER'; clusterId: number; slotIndex: number }
  | { type: 'SET_PRODUCT'; product: Product }
  | { type: 'SET_LENGTH'; lengthMm: number }
  | { type: 'SET_BASE'; base: BaseShape }
  | { type: 'GENERATE_START' }
  | { type: 'GENERATE_OK'; data: GenerateResponse; builtWith: string }
  | { type: 'GENERATE_FAIL'; message: string }
  | { type: 'GENERATE_CANCEL' }
  | { type: 'RESET' };

const initialState: State = {
  phase: 'idle',
  fileName: null,
  file: null,
  analyze: null,
  pick: null,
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
      return { ...initialState, phase: 'analyzing', fileName: action.fileName, file: action.file };
    // Any successful (re-)analysis is a NEW analysis: new imageId/clusters —
    // slots, product config and any previous build all reset here.
    case 'ANALYZE_OK':
      return {
        ...state,
        phase: 'configuring',
        analyze: action.data,
        pick: null,
        uploadError: null,
        slots: slotsFromAnalyze(action.data),
        product: 'bookmark',
        lengthMm: PRODUCT_SPECS.bookmark.def,
        base: 'none',
        result: null,
        builtWith: null,
      };
    case 'ANALYZE_NEEDS_PICK':
      // Opaque PNG with no auto-removable border: the user must pick the
      // background color before any clusters exist.
      return {
        ...state,
        phase: 'pickingBackground',
        analyze: null,
        uploadError: null,
        pick: {
          imageId: action.imageId,
          initialBg: action.suggestedBg,
          initialTol: 32,
          fromConfiguring: false,
        },
        slots: SLOT_NAMES.map((name) => ({ name, clusterIds: [] })),
        result: null,
        builtWith: null,
      };
    case 'OPEN_ADJUST': {
      const bg = state.analyze?.background;
      if (!state.analyze || state.file === null || bg === undefined || !bg.applied) return state;
      return {
        ...state,
        phase: 'pickingBackground',
        pick: {
          imageId: state.analyze.imageId,
          initialBg: bg.color ?? [255, 255, 255],
          initialTol: bg.tolerance ?? 32,
          fromConfiguring: true,
        },
      };
    }
    case 'CANCEL_PICK':
      // Only adjust-mode picks can cancel back; the existing analysis is untouched.
      return state.pick?.fromConfiguring && state.analyze
        ? { ...state, phase: 'configuring', pick: null }
        : { ...initialState };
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
    // User cancel is NOT an error: back to configuring exactly as it was —
    // a previous result (if any) stays visible with its stale-banner behavior.
    case 'GENERATE_CANCEL':
      return {
        ...state,
        phase: state.result ? 'result' : 'configuring',
        generateError: null,
      };
    case 'RESET':
      return initialState;
  }
}

// ---------------------------------------------------------------------------

// Send ALL slots, including empty ones (the backend drops empty groups):
// the request's group index IS the filament slot number, and ResultPanel
// derives each part's true slot from it, skipping gaps (1, 2, 4).
function buildGroups(slots: GroupSlot[], analyze: AnalyzeResponse): ColorGroup[] {
  return slots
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
  const resultRef = useRef<HTMLDivElement>(null);
  /** AbortController for the in-flight generate run, if any. */
  const generateAbortRef = useRef<AbortController | null>(null);
  /** 120 s backstop timer for the in-flight generate run. */
  const generateTimerRef = useRef<number | null>(null);

  // Effective base: coaster-only — bookmarks always send "none" (contract 400s otherwise).
  const effectiveBase: BaseShape = state.product === 'coaster' ? state.base : 'none';

  const handleFile = useCallback(async (file: File) => {
    dispatch({ type: 'ANALYZE_START', fileName: file.name, file });
    try {
      const data = await analyzePng(file);
      if (needsBackgroundPick(data)) {
        dispatch({ type: 'ANALYZE_NEEDS_PICK', imageId: data.imageId, suggestedBg: data.suggestedBg });
      } else {
        dispatch({ type: 'ANALYZE_OK', data });
      }
    } catch (err) {
      dispatch({
        type: 'ANALYZE_FAIL',
        message: err instanceof Error ? err.message : 'Upload failed — please try again.',
      });
    }
  }, []);

  /**
   * Re-analyze a previous upload with an explicit background cut (no file
   * re-upload). Rejections (400 detail) propagate to the picker panel.
   */
  const handleApplyBackground = useCallback(
    async (bgHex: string, tol: number) => {
      const pick = state.pick;
      if (!pick) return;
      const data = await analyzePng({ imageId: pick.imageId, bg: bgHex, bgTol: tol });
      if (needsBackgroundPick(data)) {
        // Contract-wise this shouldn't happen with an explicit bg; stay in the panel.
        dispatch({ type: 'ANALYZE_NEEDS_PICK', imageId: data.imageId, suggestedBg: data.suggestedBg });
      } else {
        dispatch({ type: 'ANALYZE_OK', data });
      }
    },
    [state.pick],
  );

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

  /**
   * Run a generate request (the CTA path and the islands fix-it share this).
   * One AbortController per run: starting a new run aborts any in-flight one
   * (the superseded run goes quiet — see the `generateAbortRef` guards), the
   * CANCEL BUILD button aborts without reason (AbortError → not an error),
   * and a 120 s backstop timer aborts with a TimeoutError → real error state.
   */
  const runGenerate = useCallback(async (req: GenerateRequest) => {
    const fingerprint = JSON.stringify(req);
    // Supersede any in-flight run: abort it and drop its backstop timer.
    generateAbortRef.current?.abort();
    if (generateTimerRef.current !== null) {
      window.clearTimeout(generateTimerRef.current);
      generateTimerRef.current = null;
    }
    const controller = new AbortController();
    generateAbortRef.current = controller;
    generateTimerRef.current = window.setTimeout(() => {
      controller.abort(new DOMException('timeout', 'TimeoutError'));
    }, GENERATE_TIMEOUT_MS);
    dispatch({ type: 'GENERATE_START' });
    try {
      const data = await generateModel(req, controller.signal);
      if (generateAbortRef.current !== controller) return; // superseded by a newer run
      dispatch({ type: 'GENERATE_OK', data, builtWith: fingerprint });
    } catch (err) {
      if (generateAbortRef.current !== controller) return; // superseded by a newer run
      if (err instanceof Error && err.name === 'TimeoutError') {
        // The 120 s backstop fired — this IS an error, with the retry path.
        dispatch({ type: 'GENERATE_FAIL', message: GENERATE_TIMEOUT_MESSAGE });
      } else if (err instanceof Error && err.name === 'AbortError') {
        // User pressed CANCEL BUILD — not an error.
        dispatch({ type: 'GENERATE_CANCEL' });
      } else {
        dispatch({
          type: 'GENERATE_FAIL',
          message: err instanceof Error ? err.message : 'Generation failed — please try again.',
        });
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        if (generateTimerRef.current !== null) {
          window.clearTimeout(generateTimerRef.current);
          generateTimerRef.current = null;
        }
      }
    }
  }, []);

  /** CANCEL BUILD: client-side abort — the server discards the orphaned result. */
  const handleCancelBuild = useCallback(() => {
    // No abort reason → AbortError → the catch above treats it as a user cancel.
    generateAbortRef.current?.abort();
  }, []);

  // On unmount: kill the backstop timer and abandon any in-flight run.
  useEffect(
    () => () => {
      if (generateTimerRef.current !== null) window.clearTimeout(generateTimerRef.current);
      generateAbortRef.current?.abort();
    },
    [],
  );

  const handleGenerate = useCallback(() => {
    if (request) void runGenerate(request);
  }, [request, runGenerate]);

  /**
   * One-click fix from the islands warning: set base = disc AND immediately
   * re-generate (same path as pressing the plate). The progress state replaces
   * the stale result while the rebuild runs.
   */
  const handleAddBase = useCallback(() => {
    if (!analyze) return;
    // The warning's action only exists for coaster builds; if the product
    // picker drifted to bookmark since, bring it back in sync.
    const lengthMm = state.product === 'coaster' ? state.lengthMm : PRODUCT_SPECS.coaster.def;
    if (state.product !== 'coaster') dispatch({ type: 'SET_PRODUCT', product: 'coaster' });
    dispatch({ type: 'SET_BASE', base: 'disc' });
    // Dispatches land asynchronously — build the fixed request directly so the
    // regeneration uses base=disc right now.
    void runGenerate({
      imageId: analyze.imageId,
      product: 'coaster',
      length_mm: lengthMm,
      base: 'disc',
      groups: buildGroups(state.slots, analyze),
    });
  }, [analyze, state.product, state.lengthMm, state.slots, runGenerate]);

  // count only slots that will actually print (empty groups are sent for
  // slot numbering but dropped by the backend)
  const groupCount = request
    ? request.groups.filter((g) => g.clusterIds.length > 0).length
    : 0;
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
  /** The request snapshot the current result was built with. */
  const builtRequest: GenerateRequest | null = useMemo(
    () => (state.builtWith !== null ? (JSON.parse(state.builtWith) as GenerateRequest) : null),
    [state.builtWith],
  );
  const builtBase: BaseShape = builtRequest?.base ?? 'none';

  // When a generation completes, bring the fresh result panel into view.
  const resultJobId = state.result?.jobId;
  useEffect(() => {
    if (resultJobId === undefined) return;
    resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [resultJobId]);

  return (
    <div className="shell">
      <header className="masthead">
        <div className="masthead-row">
          <h1 className="wordmark">
            PLATE<span>PRESS</span>
          </h1>
          <div className="machine-tag">
            <span>for Bambu P1S printers</span>
            <span>4 filament slots</span>
            <span>PNG → 3MF</span>
          </div>
        </div>
        <p className="tagline">
          Press a PNG into a multi-color print — bookmarks &amp; coasters, inlaid in filament.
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
          {phase === 'pickingBackground' && state.file !== null && state.pick !== null ? (
            <BackgroundPicker
              file={state.file}
              fileName={state.fileName ?? 'artwork.png'}
              initialBg={state.pick.initialBg}
              initialTol={state.pick.initialTol}
              mode={state.pick.fromConfiguring ? 'adjust' : 'pick'}
              onApply={handleApplyBackground}
              onCancel={() => dispatch({ type: 'CANCEL_PICK' })}
              onReplace={() => dispatch({ type: 'RESET' })}
            />
          ) : (
            <UploadZone
              busy={phase === 'analyzing'}
              error={state.uploadError}
              loadedName={analyze ? state.fileName : null}
              thumbnail={analyze ? analyze.thumbnail : null}
              background={analyze ? analyze.background : null}
              hasResult={state.result !== null}
              onFile={(f) => void handleFile(f)}
              onReset={() => dispatch({ type: 'RESET' })}
              onAdjustBackground={() => dispatch({ type: 'OPEN_ADJUST' })}
            />
          )}
        </section>

        {/* ── 02 MAP FILAMENTS ─────────────────────────────────────── */}
        {analyze && phase !== 'pickingBackground' && (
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
        {analyze && phase !== 'pickingBackground' && (
          <section className="step reveal">
            <div className="step-head">
              <span className="step-no">03</span>
              <h2 className="step-title">BUILD &amp; OUTPUT</h2>
              <span className="step-rule" aria-hidden="true" />
            </div>

            {phase === 'generating' ? (
              <BuildProgress onCancel={handleCancelBuild} />
            ) : (
              <div className="build-cta">
                <button type="button" className="btn-press" onClick={handleGenerate} disabled={!request}>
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
                <button type="button" className="btn-ghost" onClick={handleGenerate}>
                  ↻ retry build
                </button>
              </div>
            )}

            {state.result && phase === 'result' && (
              <div ref={resultRef}>
                <ResultPanel
                  result={state.result}
                  stale={stale}
                  product={builtRequest?.product ?? state.product}
                  builtBase={builtBase}
                  builtGroups={builtRequest?.groups ?? []}
                  onAddBase={handleAddBase}
                />
              </div>
            )}

            {state.result && phase === 'result' && (
              <div className="restart-row">
                <ConfirmButton
                  label="⟲ start over with new artwork"
                  confirmLabel="discard current result? ⟲ confirm"
                  requireConfirm={true}
                  onAction={() => dispatch({ type: 'RESET' })}
                />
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
