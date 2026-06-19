import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type {
  AnalyzeResponse,
  BaseShape,
  ColorGroup,
  GenerateRequest,
  GenerateResponse,
  Product,
  Rgb,
  SignShape,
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
import SignComposer from './components/SignComposer';
import SizeSlider, { footprintDims } from './components/SizeSlider';
import UploadZone from './components/UploadZone';

// ---------------------------------------------------------------------------
// Product facts (CONTRACT.md product-facts table) + per-product UI metadata
// ---------------------------------------------------------------------------

export interface ProductSpec {
  min: number;
  max: number;
  def: number;
  /** Display name ("bag tag", "dice tray" — the rest as-is). */
  label: string;
  /**
   * Base shapes pickable in step 04. Single-entry lists render no picker;
   * the sign's "base" is the plaque shape and lives in the composer instead.
   */
  bases: BaseShape[];
  defaultBase: BaseShape;
  /** Micro-label stem for the size slider (length semantics). */
  lengthLabel: string;
  /** One-line bench copy under the product picker. */
  tagline: string;
}

export const PRODUCT_SPECS: Record<Product, ProductSpec> = {
  bookmark: {
    min: 80,
    max: 250,
    def: 150,
    label: 'bookmark',
    bases: ['none'],
    defaultBase: 'none',
    lengthLabel: 'LONGEST SIDE',
    tagline: '1.2 mm thin slab, cut to the artwork silhouette — colors inlaid into the front face.',
  },
  coaster: {
    min: 60,
    max: 150,
    def: 95,
    label: 'coaster',
    bases: ['none', 'disc', 'square'],
    defaultBase: 'none',
    lengthLabel: 'COASTER SIZE',
    tagline: '4.3 mm slab — silhouette, or art inlaid in a disc / rounded-square base.',
  },
  keychain: {
    min: 35,
    max: 60,
    def: 45,
    label: 'keychain',
    bases: ['disc', 'square'],
    defaultBase: 'disc',
    lengthLabel: 'FOB SIZE',
    tagline: 'pocket fob on a disc or square base — hanger lug with a 5 mm ring hole.',
  },
  bagtag: {
    min: 50,
    max: 90,
    def: 70,
    label: 'bag tag',
    bases: ['disc', 'square'],
    defaultBase: 'disc',
    lengthLabel: 'TAG SIZE',
    tagline: 'luggage tag on a disc or square base — lug with a 14 × 4 mm strap slot.',
  },
  sign: {
    min: 100,
    max: 220,
    def: 160,
    label: 'sign',
    bases: ['rect', 'pill', 'pennant'],
    defaultBase: 'rect',
    lengthLabel: 'SIGN WIDTH',
    tagline: 'no PNG needed — type the text on the bench, pick a typeface and plaque shape.',
  },
  tray: {
    min: 150,
    max: 250,
    def: 220,
    label: 'dice tray',
    bases: ['disc', 'octagon'],
    defaultBase: 'disc',
    lengthLabel: 'TRAY SIZE',
    tagline: '3 mm floor + 13 mm walls — art inlaid face-UP into the tray floor.',
  },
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
// State machine: product is picked FIRST (step 01) and survives artwork
// changes. Artwork: idle → analyzing → (pickingBackground ⇄) configuring →
// generating → result. Signs skip the upload path: the composer dispatches
// COMPOSE_OK (the ANALYZE_OK path + the plaque shape).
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
  /** Picked base shape (always one of the product's allowed bases; not used for signs). */
  base: BaseShape;
  /** Sign only: the plaque shape the CURRENT analysis was composed with. */
  signShape: SignShape;
  /** Sign only: corner hanging holes. */
  holes: boolean;
  /** Cluster IDs the user has discarded — treated as transparent in the pipeline. */
  discardedClusterIds: number[];
  /** Remove enclosed background pockets (e.g. color trapped inside an outline stroke). */
  removeEnclosedBg: boolean;
  /** Apply extra collinear-merge + Chaikin pass to push smoothness below the 2% gate. */
  extraSmooth: boolean;
  // output
  result: GenerateResponse | null;
  /** Snapshot of the request that produced `result`, to flag stale builds. */
  builtWith: string | null;
}

type Action =
  | { type: 'ANALYZE_START'; fileName: string; file: File }
  | { type: 'ANALYZE_OK'; data: AnalyzeResponse }
  | { type: 'COMPOSE_OK'; data: AnalyzeResponse; shape: SignShape }
  | { type: 'ANALYZE_NEEDS_PICK'; imageId: string; suggestedBg: Rgb }
  | { type: 'OPEN_ADJUST' }
  | { type: 'CANCEL_PICK' }
  | { type: 'ANALYZE_FAIL'; message: string }
  | { type: 'MOVE_CLUSTER'; clusterId: number; slotIndex: number }
  | { type: 'DISCARD_CLUSTER'; clusterId: number }
  | { type: 'RESTORE_CLUSTER'; clusterId: number }
  | { type: 'SET_PRODUCT'; product: Product }
  | { type: 'SET_LENGTH'; lengthMm: number }
  | { type: 'SET_BASE'; base: BaseShape }
  | { type: 'SET_HOLES'; holes: boolean }
  | { type: 'SET_REMOVE_ENCLOSED_BG'; value: boolean }
  | { type: 'SET_EXTRA_SMOOTH'; value: boolean }
  | { type: 'GENERATE_START' }
  | { type: 'GENERATE_OK'; data: GenerateResponse; builtWith: string }
  | { type: 'GENERATE_FAIL'; message: string }
  | { type: 'GENERATE_CANCEL' }
  | { type: 'RESET' };

function emptySlots(): GroupSlot[] {
  return SLOT_NAMES.map((name) => ({ name, clusterIds: [] }));
}

const initialState: State = {
  phase: 'idle',
  fileName: null,
  file: null,
  analyze: null,
  pick: null,
  uploadError: null,
  generateError: null,
  slots: emptySlots(),
  product: 'bookmark',
  lengthMm: PRODUCT_SPECS.bookmark.def,
  base: 'none',
  signShape: 'rect',
  holes: false,
  discardedClusterIds: [],
  removeEnclosedBg: false,
  extraSmooth: false,
  result: null,
  builtWith: null,
};

/** Map suggestedGroups onto the 4 fixed slots; any stray clusters land in Outline. */
function slotsFromAnalyze(a: AnalyzeResponse): GroupSlot[] {
  const slots = emptySlots();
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

/** Wipe everything artwork-related but KEEP the step-01 product selection. */
function clearedArtwork(state: State): State {
  return {
    ...state,
    phase: 'idle',
    fileName: null,
    file: null,
    analyze: null,
    pick: null,
    uploadError: null,
    generateError: null,
    slots: emptySlots(),
    discardedClusterIds: [],
    removeEnclosedBg: false,
    result: null,
    builtWith: null,
  };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'ANALYZE_START':
      return {
        ...clearedArtwork(state),
        phase: 'analyzing',
        fileName: action.fileName,
        file: action.file,
      };
    // Any successful (re-)analysis is a NEW analysis: new imageId/clusters —
    // slots and any previous build reset here; product config survives.
    case 'ANALYZE_OK':
      return {
        ...state,
        phase: 'configuring',
        analyze: action.data,
        pick: null,
        uploadError: null,
        slots: slotsFromAnalyze(action.data),
        result: null,
        builtWith: null,
      };
    // Sign compose success: the same ANALYZE_OK path, plus the plaque shape
    // the artwork was composed with (it becomes the generate request's base).
    case 'COMPOSE_OK':
      return {
        ...state,
        phase: 'configuring',
        analyze: action.data,
        pick: null,
        uploadError: null,
        slots: slotsFromAnalyze(action.data),
        signShape: action.shape,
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
        slots: emptySlots(),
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
        : clearedArtwork(state);
    case 'ANALYZE_FAIL':
      return { ...clearedArtwork(state), uploadError: action.message };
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
    case 'DISCARD_CLUSTER': {
      const slots = state.slots.map((s) => ({
        ...s,
        clusterIds: s.clusterIds.filter((id) => id !== action.clusterId),
      }));
      const discardedClusterIds = state.discardedClusterIds.includes(action.clusterId)
        ? state.discardedClusterIds
        : [...state.discardedClusterIds, action.clusterId];
      return { ...state, slots, discardedClusterIds };
    }
    case 'RESTORE_CLUSTER': {
      const discardedClusterIds = state.discardedClusterIds.filter(
        (id) => id !== action.clusterId,
      );
      const slots = state.slots.map((s, i) =>
        i === 0
          ? { ...s, clusterIds: s.clusterIds.includes(action.clusterId) ? s.clusterIds : [...s.clusterIds, action.clusterId] }
          : s,
      );
      return { ...state, slots, discardedClusterIds };
    }
    case 'SET_PRODUCT': {
      if (action.product === state.product) return state;
      const next = PRODUCT_SPECS[action.product];
      // To or from "sign" the artwork source changes (composer vs upload):
      // the analysis can't carry over — full artwork reset, new product kept.
      if (action.product === 'sign' || state.product === 'sign') {
        return {
          ...initialState,
          product: action.product,
          lengthMm: next.def,
          base: next.defaultBase,
        };
      }
      // Between upload-fed products the analysis survives: keep slots/artwork
      // (and any previous result — the stale banner flags it), snap the length
      // to the new spec's default, and keep the base only if still allowed.
      return {
        ...state,
        product: action.product,
        lengthMm: next.def,
        base: next.bases.includes(state.base) ? state.base : next.defaultBase,
        holes: false,
        generateError: null,
      };
    }
    case 'SET_LENGTH':
      return { ...state, lengthMm: action.lengthMm };
    case 'SET_BASE':
      return { ...state, base: action.base };
    case 'SET_HOLES':
      return { ...state, holes: action.holes };
    case 'SET_REMOVE_ENCLOSED_BG':
      return { ...state, removeEnclosedBg: action.value };
    case 'SET_EXTRA_SMOOTH':
      return { ...state, extraSmooth: action.value };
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
      return clearedArtwork(state);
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

  // Effective base sent to generate: the sign's base IS its composed plaque
  // shape; bookmarks are always "none"; everything else is the picked base
  // (never "none" for keychain/bagtag/tray — their specs don't offer it).
  const effectiveBase: BaseShape = state.product === 'sign' ? state.signShape : state.base;

  const handleFile = useCallback(async (file: File) => {
    dispatch({ type: 'ANALYZE_START', fileName: file.name, file });
    try {
      const data = await analyzePng(file, { removeEnclosedBg: state.removeEnclosedBg });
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
  }, [state.removeEnclosedBg]);

  /**
   * Re-analyze a previous upload with an explicit background cut (no file
   * re-upload). Rejections (400 detail) propagate to the picker panel.
   */
  const handleApplyBackground = useCallback(
    async (bgHex: string, tol: number) => {
      const pick = state.pick;
      if (!pick) return;
      const data = await analyzePng({ imageId: pick.imageId, bg: bgHex, bgTol: tol, removeEnclosedBg: state.removeEnclosedBg });
      if (needsBackgroundPick(data)) {
        // Contract-wise this shouldn't happen with an explicit bg; stay in the panel.
        dispatch({ type: 'ANALYZE_NEEDS_PICK', imageId: data.imageId, suggestedBg: data.suggestedBg });
      } else {
        dispatch({ type: 'ANALYZE_OK', data });
      }
    },
    [state.pick, state.removeEnclosedBg],
  );

  /** Sign composer success — the ANALYZE_OK path plus the plaque shape used. */
  const handleComposed = useCallback((data: AnalyzeResponse, shape: SignShape) => {
    dispatch({ type: 'COMPOSE_OK', data, shape });
  }, []);

  const request: GenerateRequest | null = useMemo(() => {
    if (!analyze) return null;
    const req: GenerateRequest = {
      imageId: analyze.imageId,
      product: state.product,
      length_mm: state.lengthMm,
      base: effectiveBase,
      groups: buildGroups(state.slots, analyze),
    };
    // holes is sign-only (the contract 400s on true anywhere else).
    if (state.product === 'sign') req.holes = state.holes;
    if (state.discardedClusterIds.length > 0) req.discardedClusterIds = state.discardedClusterIds;
    if (state.extraSmooth) req.extra_smooth = true;
    return req;
  }, [analyze, state.product, state.lengthMm, effectiveBase, state.holes, state.slots, state.discardedClusterIds, state.extraSmooth]);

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
   * re-generate (same path as pressing the plate). Coaster-specific — the
   * mandatory-base products always report islands = 1, so the warning (and
   * this fix-it) never fires for them.
   */
  const handleAddBase = useCallback(() => {
    if (!analyze) return;
    // The warning's action only exists for coaster builds; if the product
    // picker drifted to another upload-fed product since, bring it back in sync.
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
  // slot numbering but dropped by the backend). With a base, the Outline slot
  // always prints even with no cluster mapped to it — base − colors IS its
  // geometry, so a text-only sign is plaque + text: two filaments.
  const groupCount = request
    ? request.groups.filter(
        (g, i) => g.clusterIds.length > 0 || (i === 0 && request.base !== 'none'),
      ).length
    : 0;
  const stale =
    state.result !== null && state.builtWith !== null && request !== null
      ? JSON.stringify(request) !== state.builtWith
      : false;
  const busy = phase === 'generating';
  const dims = analyze
    ? footprintDims(state.product, effectiveBase, state.lengthMm, analyze.width_px, analyze.height_px)
    : null;
  const lugSuffix = state.product === 'keychain' || state.product === 'bagtag' ? ' + lug' : '';
  /** The request snapshot the current result was built with. */
  const builtRequest: GenerateRequest | null = useMemo(
    () => (state.builtWith !== null ? (JSON.parse(state.builtWith) as GenerateRequest) : null),
    [state.builtWith],
  );
  const builtBase: BaseShape = builtRequest?.base ?? 'none';
  const builtProduct: Product = builtRequest?.product ?? state.product;

  // When a generation completes, bring the fresh result panel into view.
  const resultJobId = state.result?.jobId;
  useEffect(() => {
    if (resultJobId === undefined) return;
    resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [resultJobId]);

  const isSign = state.product === 'sign';
  const configReady = analyze !== null && phase !== 'pickingBackground';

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
          Press your art into a multi-color print — bookmarks, coasters, keychains, bag tags,
          signs &amp; dice trays, inlaid in filament.
        </p>
      </header>

      <main>
        {/* ── 01 SELECT PRODUCT ─────────────────────────────────────── */}
        <section className="step">
          <div className="step-head">
            <span className="step-no">01</span>
            <h2 className="step-title">SELECT PRODUCT</h2>
            <span className="step-rule" aria-hidden="true" />
          </div>
          <ProductPicker
            value={state.product}
            disabled={busy || phase === 'analyzing'}
            onChange={(p) => dispatch({ type: 'SET_PRODUCT', product: p })}
          />
          <p className="product-tagline">
            <span className="product-tagline-name">{spec.label}</span> — {spec.tagline}
          </p>
        </section>

        {/* ── 02 ARTWORK ────────────────────────────────────────────── */}
        <section className="step reveal" key={isSign ? 'art-sign' : 'art-upload'}>
          <div className="step-head">
            <span className="step-no">02</span>
            <h2 className="step-title">{isSign ? 'COMPOSE ARTWORK' : 'LOAD ARTWORK'}</h2>
            <span className="step-rule" aria-hidden="true" />
          </div>
          {isSign ? (
            <SignComposer disabled={busy} onComposed={handleComposed} />
          ) : phase === 'pickingBackground' && state.file !== null && state.pick !== null ? (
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
            <>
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
              {!analyze && phase !== 'analyzing' && (
                <label className="upload-option">
                  <input
                    type="checkbox"
                    checked={state.removeEnclosedBg}
                    onChange={(e) => dispatch({ type: 'SET_REMOVE_ENCLOSED_BG', value: e.target.checked })}
                  />
                  <span>Remove enclosed background pockets</span>
                  <span className="upload-option-hint">
                    fills gaps inside outlines (e.g. background color trapped between shapes)
                  </span>
                </label>
              )}
            </>
          )}
        </section>

        {/* ── 03 MAP FILAMENTS ─────────────────────────────────────── */}
        {configReady && analyze && (
          <section className="step reveal">
            <div className="step-head">
              <span className="step-no">03</span>
              <h2 className="step-title">MAP FILAMENTS</h2>
              <span className="step-rule" aria-hidden="true" />
            </div>

            <div className="config-grid">
              <div className="art-card checker">
                <img src={analyze.thumbnail} alt={isSign ? 'composed sign artwork' : 'uploaded artwork'} />
                <span className="art-px">
                  {analyze.width_px} × {analyze.height_px} px
                </span>
              </div>
              <GroupMapper
                clusters={analyze.clusters}
                slots={state.slots}
                discardedClusterIds={state.discardedClusterIds}
                disabled={busy}
                onMove={(clusterId, slotIndex) => dispatch({ type: 'MOVE_CLUSTER', clusterId, slotIndex })}
                onDiscard={(clusterId) => dispatch({ type: 'DISCARD_CLUSTER', clusterId })}
                onRestore={(clusterId) => dispatch({ type: 'RESTORE_CLUSTER', clusterId })}
              />
            </div>
          </section>
        )}

        {/* ── 04 CONFIGURE & BUILD ─────────────────────────────────── */}
        {configReady && analyze && (
          <section className="step reveal">
            <div className="step-head">
              <span className="step-no">04</span>
              <h2 className="step-title">CONFIGURE &amp; BUILD</h2>
              <span className="step-rule" aria-hidden="true" />
            </div>

            {!isSign && spec.bases.length > 1 && (
              <>
                <div className="step-sub">
                  <span className="micro-label">BASE</span>
                </div>
                <BaseShapePicker
                  product={state.product}
                  options={spec.bases}
                  value={state.base}
                  disabled={busy}
                  onChange={(b) => dispatch({ type: 'SET_BASE', base: b })}
                />
              </>
            )}

            {isSign && (
              <label className="holes-toggle">
                <input
                  type="checkbox"
                  checked={state.holes}
                  disabled={busy}
                  onChange={(e) => dispatch({ type: 'SET_HOLES', holes: e.target.checked })}
                />
                <span className="holes-label">corner hanging holes</span>
                <span className="holes-sub">4 mm dia · one per plaque corner · punch through all layers</span>
              </label>
            )}

            <label className="holes-toggle">
              <input
                type="checkbox"
                checked={state.extraSmooth}
                disabled={busy}
                onChange={(e) => dispatch({ type: 'SET_EXTRA_SMOOTH', value: e.target.checked })}
              />
              <span className="holes-label">extra smooth</span>
              <span className="holes-sub">collapses near-straight vertices + one extra Chaikin pass · slightly slower build</span>
            </label>

            <SizeSlider
              product={state.product}
              lengthLabel={spec.lengthLabel}
              lengthMm={state.lengthMm}
              min={spec.min}
              max={spec.max}
              widthPx={analyze.width_px}
              heightPx={analyze.height_px}
              base={effectiveBase}
              disabled={busy}
              onChange={(mm) => dispatch({ type: 'SET_LENGTH', lengthMm: mm })}
            />

            {phase === 'generating' ? (
              <BuildProgress onCancel={handleCancelBuild} />
            ) : (
              <div className="build-cta">
                <button type="button" className="btn-press" onClick={handleGenerate} disabled={!request}>
                  {state.result ? '⟴ RE-PRESS THE PLATE' : '⟴ PRESS THE PLATE'}
                </button>
                <span className="build-cta-meta">
                  {groupCount} filament{groupCount === 1 ? '' : 's'} · {spec.label}
                  {dims ? ` · ${dims.w.toFixed(0)} × ${dims.h.toFixed(0)} mm${lugSuffix}` : ''}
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
                  product={builtProduct}
                  productLabel={PRODUCT_SPECS[builtProduct].label}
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
        <span>
          {state.product === 'tray'
            ? 'floor down · art faces up · no supports'
            : 'front face down · textured plate · no supports'}
        </span>
      </footer>
    </div>
  );
}
