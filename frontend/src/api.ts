/**
 * API types + fetch helpers, typed exactly to CONTRACT.md.
 * Backend: FastAPI on http://localhost:8000 — Vite dev server proxies /api.
 */

export type Rgb = [number, number, number];

export type Product = 'bookmark' | 'coaster' | 'keychain' | 'bagtag' | 'sign' | 'tray';

/**
 * Footprint base shape. "none" = silhouette only (bookmark, or coaster without
 * a base); the rest inlay the artwork in a solid base (length_mm becomes the
 * base size). Allowed values depend on the product (see CONTRACT product
 * facts): coaster none/disc/square; keychain/bagtag disc/square (required);
 * tray disc/octagon (required); sign rect/pill/pennant (the compose shape).
 * 400 on a shape the product doesn't support.
 */
export type BaseShape = 'none' | 'disc' | 'square' | 'octagon' | 'rect' | 'pill' | 'pennant';

/** Sign typeface (bundled OFL fonts on the backend). */
export type SignFont = 'archivo' | 'nunito' | 'zilla';

/**
 * Sign plaque shape — drives the compose canvas aspect (rect/pill height =
 * 37.5% of width, pennant = 33%) and is sent again to generate as `base`.
 */
export type SignShape = 'rect' | 'pill' | 'pennant';

/** Where an optional sign logo sits relative to the text. */
export type LogoPlacement = 'left' | 'right' | 'above';

/** A dominant color extracted from the opaque pixels (k-means, up to 8). */
export interface Cluster {
  id: number;
  rgb: Rgb;
  /** Fraction of opaque pixels (0–1), sorted desc in the response. */
  share: number;
}

/** A filament group: Outline first, then up to 3 color groups. */
export interface ColorGroup {
  name: string;
  clusterIds: number[];
  display: Rgb;
}

/** What the backend did about an opaque background on this analysis. */
export interface BackgroundInfo {
  /** true if a background was removed (edge-connected flood fill). */
  applied: boolean;
  /** [r,g,b] removed, when applied. */
  color: Rgb | null;
  /** Tolerance used (Euclidean RGB distance), when applied. */
  tolerance: number | null;
  /** true when the backend auto-detected the border color (>=70% uniform). */
  auto: boolean;
}

export interface AnalyzeResponse {
  imageId: string;
  width_px: number;
  height_px: number;
  /** data:image/png;base64,... */
  thumbnail: string;
  clusters: Cluster[];
  suggestedGroups: ColorGroup[];
  background: BackgroundInfo;
}

/**
 * Returned (200) instead of clusters when the PNG is (near-)fully opaque and
 * the border color is NOT uniform enough to auto-remove: the user must pick
 * the background color, then analyze is re-POSTed with imageId + bg (+ bg_tol).
 */
export interface NeedsBackgroundPickResponse {
  imageId: string;
  needsBackgroundPick: true;
  /** data:image/png;base64,... — resized; do NOT use it for pixel-picking. */
  thumbnail: string;
  width_px: number;
  height_px: number;
  suggestedBg: Rgb;
}

export type AnalyzeResult = AnalyzeResponse | NeedsBackgroundPickResponse;

/** Discriminates the analyze union: pick-request vs normal cluster response. */
export function needsBackgroundPick(r: AnalyzeResult): r is NeedsBackgroundPickResponse {
  return 'needsBackgroundPick' in r && r.needsBackgroundPick === true;
}

/**
 * Re-analysis of a previous upload with explicit background removal —
 * no file re-upload; `bg` is a 6-digit hex WITHOUT '#', `bgTol` 0–128.
 */
export interface ReanalyzeParams {
  imageId: string;
  bg: string;
  bgTol: number;
  removeEnclosedBg?: boolean;
}

/**
 * Sign composition (POST /api/compose) — the artwork is built in-app: text
 * (+ optional logo) rendered onto a transparent canvas shaped for the plaque.
 */
export interface ComposeParams {
  /** 1–2 lines separated by '\n', each 1–24 chars after trimming. */
  text: string;
  font: SignFont;
  shape: SignShape;
  /**
   * 6-digit hex WITHOUT '#'. Cosmetic only — it sets the cluster color for
   * grouping/preview; the printed color is whatever filament the slot maps to.
   */
  textColor: string;
  /**
   * Optional PNG logo. Transparency preferred; a uniform background is
   * auto-removed. Otherwise compose returns the analyze-style needs-pick
   * response — show the picker on the logo and re-compose with `logoBg`.
   */
  logo?: File;
  /** Required when `logo` is sent, ignored otherwise. */
  logoPlacement?: LogoPlacement;
  /**
   * Explicit logo background cut, 6-digit hex WITHOUT '#' — same semantics
   * as analyze's `bg` (400 if it removes ~nothing or everything). Skips
   * auto-detection.
   */
  logoBg?: string;
  /** Tolerance for `logoBg` (0–128, default 32). */
  logoBgTol?: number;
}

export interface GenerateRequest {
  imageId: string;
  product: Product;
  /**
   * Length semantics by product (CONTRACT.md):
   * bookmark / coaster with base "none" — longest side of the artwork;
   * coaster/keychain/bagtag/tray with a base — the BASE size (disc diameter /
   * square side / octagon across-flats), keychain/bagtag excluding the lug;
   * sign — the plaque WIDTH (height follows the shape aspect).
   */
  length_mm: number;
  /**
   * Optional, defaults to "none" (only valid where the product allows it —
   * mandatory for keychain/bagtag/sign/tray, see BaseShape).
   */
  base?: BaseShape;
  /**
   * Sign only: corner hanging holes (4 mm dia, one per plaque corner).
   * 400 if true on any other product.
   */
  holes?: boolean;
  /** 2–4 groups; index 0 MUST be the outline/backing. */
  groups: ColorGroup[];
  /** Cluster IDs to treat as transparent — pixels are excluded from the silhouette entirely. */
  discardedClusterIds?: number[];
  /** Apply an extra collinear-merge + Chaikin pass after tracing to reduce sharp-turn % further. */
  extra_smooth?: boolean;
}

export interface Dims {
  x_mm: number;
  y_mm: number;
  z_mm: number;
}

/**
 * Parts come in SLOT ORDER (index 0 = Outline, then color groups as sent in
 * the request). A group whose geometry ends up empty is OMITTED — match parts
 * to slots by `name`, never by position, when displaying slot numbers.
 */
export interface Part {
  name: string;
  display: Rgb;
  area_mm2: number;
  shells: number;
}

export interface Metrics {
  black_over_color_mm2: number;
  color_over_black_mm2: number;
  max_lost_cluster_mm2: number;
  /** % of boundary vertices turning >30°; aim <= 2. */
  smoothness_pct: number;
  manifold_ok: boolean;
  boundary_edges: number;
  duplicate_edges: number;
}

export interface GenerateResponse {
  jobId: string;
  /** Layered true-scale SVG preview (mm viewBox); render inline, NOT mirrored. */
  svg: string;
  dims: Dims;
  parts: Part[];
  metrics: Metrics;
  /**
   * Disconnected silhouette piece count. >1 without a base means the model
   * prints as separate loose pieces. With a base it is always 1.
   */
  islands: number;
  /** Things the user may care about (lost detail). */
  warnings: string[];
  /** Benign info ("rescued 3 small details…") — render quieter than warnings. */
  notes: string[];
}

/** Shape of every API error body: { "detail": "<human-readable message>" }. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function parseError(res: Response): Promise<never> {
  let detail = `Request failed (${res.status})`;
  try {
    const body: unknown = await res.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'detail' in body &&
      typeof (body as { detail: unknown }).detail === 'string'
    ) {
      detail = (body as { detail: string }).detail;
    }
  } catch {
    /* non-JSON error body — keep the generic message */
  }
  throw new ApiError(res.status, detail);
}

/**
 * POST /api/analyze — multipart. Either a fresh File upload, or a re-analysis
 * of a previous upload by `imageId` with explicit background settings.
 * May return a needs-background-pick response instead of clusters
 * (narrow with `needsBackgroundPick()`).
 */
export async function analyzePng(
  input: File | ReanalyzeParams,
  opts?: { removeEnclosedBg?: boolean },
): Promise<AnalyzeResult> {
  const form = new FormData();
  if (input instanceof File) {
    form.append('file', input);
  } else {
    form.append('imageId', input.imageId);
    form.append('bg', input.bg);
    form.append('bg_tol', String(input.bgTol));
  }
  const removeEnclosedBg = opts?.removeEnclosedBg
    ?? (input instanceof File ? false : (input.removeEnclosedBg ?? false));
  if (removeEnclosedBg) form.append('remove_enclosed_bg', 'true');
  const res = await fetch('/api/analyze', { method: 'POST', body: form });
  if (!res.ok) await parseError(res);
  return (await res.json()) as AnalyzeResult;
}

/**
 * POST /api/compose — multipart, sign only. Renders the text (+ optional
 * logo) onto a plaque-shaped transparent canvas and runs the normal analyze
 * on it. May return the needs-pick response when the LOGO is opaque with no
 * auto-removable border (narrow with `needsBackgroundPick()`; the imageId in
 * it is ephemeral — re-compose re-sends the logo file with `logoBg`). On
 * success, `background` reports the logo's background handling. The session
 * then flows into /api/generate with product "sign" and base = the same shape.
 */
export async function composeSign(
  params: ComposeParams,
  signal?: AbortSignal,
): Promise<AnalyzeResult> {
  const form = new FormData();
  form.append('text', params.text);
  form.append('font', params.font);
  form.append('shape', params.shape);
  form.append('text_color', params.textColor);
  if (params.logo !== undefined) {
    form.append('logo', params.logo);
    form.append('logo_placement', params.logoPlacement ?? 'left');
    if (params.logoBg !== undefined) {
      form.append('logo_bg', params.logoBg);
      form.append('logo_bg_tol', String(params.logoBgTol ?? 32));
    }
  }
  const res = await fetch('/api/compose', { method: 'POST', body: form, signal });
  if (!res.ok) await parseError(res);
  return (await res.json()) as AnalyzeResult;
}

/**
 * POST /api/generate — synchronous, typically 2–10 s. The server abandons
 * generations after 90 s and returns 504 with an actionable `detail` (which
 * surfaces through `parseError` like any other error body); the caller should
 * also enforce its own ~120 s abort via `signal` as a backstop.
 */
export async function generateModel(
  req: GenerateRequest,
  signal?: AbortSignal,
): Promise<GenerateResponse> {
  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) await parseError(res);
  return (await res.json()) as GenerateResponse;
}

/**
 * GET /api/download/{jobId} — returns the .3mf as an attachment named
 * `<artwork-stem>-<product>.3mf` (server-set Content-Disposition).
 */
export function downloadUrl(jobId: string): string {
  return `/api/download/${encodeURIComponent(jobId)}`;
}
