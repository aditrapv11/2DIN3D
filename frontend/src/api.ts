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

export interface AnalyzeResponse {
  imageId: string;
  width_px: number;
  height_px: number;
  /** data:image/png;base64,... */
  thumbnail: string;
  clusters: Cluster[];
  suggestedGroups: ColorGroup[];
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

/** Parts are in 3MF part order — the order Bambu Studio maps filament slots. */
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
  warnings: string[];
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

/** POST /api/analyze — multipart upload, field name `file`. */
export async function analyzePng(file: File): Promise<AnalyzeResponse> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/analyze', { method: 'POST', body: form });
  if (!res.ok) await parseError(res);
  return (await res.json()) as AnalyzeResponse;
}

/** POST /api/generate — synchronous, ~5–30 s. */
export async function generateModel(req: GenerateRequest): Promise<GenerateResponse> {
  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) await parseError(res);
  return (await res.json()) as GenerateResponse;
}

/** GET /api/download/{jobId} — returns the .3mf as an attachment. */
export function downloadUrl(jobId: string): string {
  return `/api/download/${encodeURIComponent(jobId)}`;
}
