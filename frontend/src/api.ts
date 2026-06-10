/**
 * API types + fetch helpers, typed exactly to CONTRACT.md.
 * Backend: FastAPI on http://localhost:8000 — Vite dev server proxies /api.
 */

export type Rgb = [number, number, number];

export type Product = 'bookmark' | 'coaster';

/**
 * Coaster base shape. "none" = silhouette only; "disc" / "square" inlay the
 * artwork in a solid base (length_mm becomes the base size, artwork
 * auto-scales to fit inside a 3 mm rim). 400 if non-none with product=bookmark.
 */
export type BaseShape = 'none' | 'disc' | 'square';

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
}

export interface GenerateRequest {
  imageId: string;
  product: Product;
  /**
   * With base "none": longest side of the artwork bounding box, in mm.
   * With a base: the BASE size (disc diameter / square side), in mm.
   */
  length_mm: number;
  /** Coaster only; optional, defaults to "none". */
  base?: BaseShape;
  /** 2–4 groups; index 0 MUST be the outline/backing. */
  groups: ColorGroup[];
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
export async function analyzePng(input: File | ReanalyzeParams): Promise<AnalyzeResult> {
  const form = new FormData();
  if (input instanceof File) {
    form.append('file', input);
  } else {
    form.append('imageId', input.imageId);
    form.append('bg', input.bg);
    form.append('bg_tol', String(input.bgTol));
  }
  const res = await fetch('/api/analyze', { method: 'POST', body: form });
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
