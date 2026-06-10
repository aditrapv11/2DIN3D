import { lazy, Suspense, useState } from 'react';
import type { BaseShape, ColorGroup, GenerateResponse, Metrics, Product } from '../api';
import { downloadUrl } from '../api';
import { isLightBacking, rgbCss } from '../color';

// three.js lands in its own chunk, fetched only when the 3D tab first opens.
const Preview3D = lazy(() => import('./Preview3D'));

interface Props {
  result: GenerateResponse;
  stale: boolean;
  product: Product;
  /** Display name from PRODUCT_SPECS ("bag tag", "dice tray", the rest as-is). */
  productLabel: string;
  /** Base shape the result was built with ("none" for bookmarks). */
  builtBase: BaseShape;
  /**
   * The groups array of the request that produced this result — parts are
   * matched against it BY NAME to derive true slot numbers (empty groups are
   * omitted from `parts`, so slot numbers may skip, e.g. 1, 2, 4).
   */
  builtGroups: ColorGroup[];
  /** Coaster fix-it: set base to disc and immediately re-generate. */
  onAddBase: () => void;
}

function fmt(n: number, digits = 1): string {
  return n.toFixed(digits);
}

type Verdict = 'pass' | 'warn' | 'fail' | 'info';

function MetricRow({
  label,
  value,
  verdict,
  explain,
}: {
  label: string;
  value: string;
  verdict: Verdict;
  explain: string;
}) {
  return (
    <div className={`metric verdict-${verdict}`}>
      <div className="metric-top">
        <span className="metric-label">{label}</span>
        <span className="metric-value">{value}</span>
        <span className="metric-badge">
          {verdict === 'pass' ? 'PASS' : verdict === 'warn' ? 'HEADS-UP' : verdict === 'fail' ? 'FAIL' : 'INFO'}
        </span>
      </div>
      <p className="metric-explain">{explain}</p>
    </div>
  );
}

function MetricsPanel({ m }: { m: Metrics }) {
  const smoothVerdict: Verdict = m.smoothness_pct <= 2 ? 'pass' : 'warn';
  const manifoldVerdict: Verdict = m.manifold_ok ? 'pass' : 'fail';
  return (
    <div className="metrics-panel">
      <h3 className="panel-title">QUALITY CONTROL</h3>
      <MetricRow
        label="boundary smoothness"
        value={`${fmt(m.smoothness_pct)}% sharp turns`}
        verdict={smoothVerdict}
        explain={
          m.smoothness_pct <= 2
            ? 'Edges between colors are smooth (≤ 2% is the target) — no jagged stair-stepping.'
            : 'More jagged edges than ideal (target ≤ 2%). The print will work; curves may look slightly rough.'
        }
      />
      <MetricRow
        label="manifold"
        value={`${m.boundary_edges} boundary / ${m.duplicate_edges} duplicate edges`}
        verdict={manifoldVerdict}
        explain={
          m.manifold_ok
            ? 'The solid is watertight — the slicer will accept it without repairs.'
            : 'The mesh has holes or doubled faces — the slicer may refuse it or auto-repair badly. Try re-generating or simplifying groups.'
        }
      />
      <MetricRow
        label="blend zone · black over color"
        value={`${fmt(m.black_over_color_mm2)} mm²`}
        verdict="info"
        explain="Area where the outline slightly overlaps color regions at boundaries. Small numbers are normal — it hides seams."
      />
      <MetricRow
        label="blend zone · color over black"
        value={`${fmt(m.color_over_black_mm2)} mm²`}
        verdict="info"
        explain="Area where colors extend slightly under the outline. Also normal — it keeps inlays anchored."
      />
      {m.max_lost_cluster_mm2 > 0 && (
        <p className="metric-fine">
          largest detail dropped as too small to print: {fmt(m.max_lost_cluster_mm2)} mm²
        </p>
      )}
    </div>
  );
}

/** Hero with the FLAT ↔ 3D switch; keyed by jobId so a new build resets it. */
function ResultHero({ result }: { result: GenerateResponse }) {
  const { svg, dims, parts, jobId } = result;
  const [view, setView] = useState<'flat' | '3d'>('flat');
  const [opened3d, setOpened3d] = useState(false);

  const show3d = (v: 'flat' | '3d') => {
    setView(v);
    if (v === '3d') setOpened3d(true);
  };

  return (
    <div className="result-hero">
      <div className="view-switch" role="tablist" aria-label="Preview mode">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'flat'}
          className={`view-tab${view === 'flat' ? ' is-active' : ''}`}
          onClick={() => show3d('flat')}
        >
          FLAT
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === '3d'}
          className={`view-tab${view === '3d' ? ' is-active' : ''}`}
          onClick={() => show3d('3d')}
        >
          3D
        </button>
      </div>

      <div className={`svg-stage checker${view === 'flat' ? '' : ' is-hidden'}`} dangerouslySetInnerHTML={{ __html: svg }} />
      {opened3d && (
        <div className={view === '3d' ? 'stage-3d-host' : 'stage-3d-host is-hidden'}>
          <Suspense
            fallback={
              <div className="stage-3d-overlay">
                <span className="dz-spinner" aria-hidden="true" />
                <span className="stage-3d-msg">loading the 3D viewer…</span>
              </div>
            }
          >
            <Preview3D jobId={jobId} parts={parts} dims={dims} />
          </Suspense>
        </div>
      )}

      <div className="dims-readout">
        <span>{fmt(dims.x_mm)}</span>
        <em>×</em>
        <span>{fmt(dims.y_mm)}</span>
        <em>×</em>
        <span>{fmt(dims.z_mm)}</span>
        <em>mm</em>
      </div>
    </div>
  );
}

/** Hazard callout for a multi-piece silhouette built without a base. */
function IslandsWarning({
  islands,
  product,
  onAddBase,
}: {
  islands: number;
  product: Product;
  onAddBase: () => void;
}) {
  return (
    <div className="island-warn" role="alert">
      <span className="island-warn-tag">⚠ LOOSE PARTS</span>
      <div className="island-warn-body">
        <p className="island-warn-text">
          This artwork&apos;s silhouette is <strong>{islands} separate pieces</strong> — they&apos;ll
          print as {islands} loose parts.
        </p>
        {product === 'coaster' && (
          <p className="island-warn-text">Add a disc or square base to connect them.</p>
        )}
      </div>
      {product === 'coaster' && (
        <button type="button" className="island-warn-fix" onClick={onAddBase}>
          ⊙ ADD A DISC BASE &amp; REBUILD
        </button>
      )}
    </div>
  );
}

export default function ResultPanel({
  result,
  stale,
  product,
  productLabel,
  builtBase,
  builtGroups,
  onAddBase,
}: Props) {
  const { parts, metrics, warnings, jobId, islands } = result;
  const notes = result.notes ?? [];
  const isTray = product === 'tray';

  // Parts may omit empty groups — derive each part's TRUE slot number by
  // matching its name against the request's groups (slot = group index + 1).
  // Numbers can skip (e.g. 1, 2, 4 when slot 3's group ended up empty).
  const slotNumber = (partName: string, fallbackIndex: number): number => {
    const gi = builtGroups.findIndex((g) => g.name === partName);
    return gi >= 0 ? gi + 1 : fallbackIndex + 1;
  };

  const outlineName = builtGroups[0]?.name ?? 'Outline';
  const outlinePart = parts.find((p) => p.name === outlineName) ?? parts[0];
  const lightBacking = outlinePart !== undefined && isLightBacking(outlinePart.display);

  return (
    <div className={`result${stale ? ' is-stale' : ''}`}>
      {stale && (
        <div className="stale-banner">settings changed since this build — re-generate to refresh it</div>
      )}

      <ResultHero key={jobId} result={result} />

      {isTray && (
        <div className="note-chips">
          <span className="note-chip">
            dice tray: art faces UP in the floor · walls included — z = 3 mm floor + 13 mm walls
          </span>
        </div>
      )}

      {islands > 1 && builtBase === 'none' && (
        <IslandsWarning islands={islands} product={product} onAddBase={onAddBase} />
      )}

      {warnings.length > 0 && (
        <div className="warn-chips">
          {warnings.map((w) => (
            <span key={w} className="warn-chip">
              ⚠ {w}
            </span>
          ))}
        </div>
      )}

      {notes.length > 0 && (
        <div className="note-chips">
          {notes.map((n) => (
            <span key={n} className="note-chip">
              {n}
            </span>
          ))}
        </div>
      )}

      <div className="result-grid">
        <div className="parts-panel">
          <h3 className="panel-title">FILAMENT MAP</h3>
          <p className="parts-copy">
            In Bambu Studio, assign filaments <strong>by these slot numbers</strong>: slot 1 ={' '}
            {outlineName} — it also prints the{' '}
            {isTray ? 'floor backing and the walls' : 'backing and any base'} — then each color
            slot as listed. The 3MF parts arrive in this same order (an empty slot&apos;s number is
            skipped).
          </p>
          {lightBacking && (
            <p className="slot-note">
              slot 1 also prints the backing — the whole back will be this color.
            </p>
          )}
          <ol className="parts-list">
            {parts.map((p, i) => (
              <li key={p.name} className="part-row">
                <span className="part-slot">{slotNumber(p.name, i)}</span>
                <span className="part-swatch" style={{ background: rgbCss(p.display) }} />
                <span className="part-name">{p.name}</span>
                <span className="part-meta">
                  {fmt(p.area_mm2, 0)} mm² · {p.shells} shell{p.shells === 1 ? '' : 's'}
                </span>
              </li>
            ))}
          </ol>

          <a className="btn-download" href={downloadUrl(jobId)} download>
            <span className="btn-download-icon" aria-hidden="true">⭳</span> DOWNLOAD .3MF
          </a>
        </div>

        <MetricsPanel m={metrics} />
      </div>

      <div className="print-card">
        <h3 className="panel-title">PRESS SETTINGS — P1S</h3>
        {isTray ? (
          <ul className="print-list">
            <li><strong>0.4 mm</strong> nozzle · <strong>0.2 mm</strong> layers</li>
            <li><strong>No supports</strong> — the walls rise straight, nothing overhangs</li>
            <li>Print <strong>floor down</strong> — the art faces <em>up</em>, inlaid into the tray floor</li>
            <li>
              The {productLabel} is <em>not</em> mirrored — the slicer&apos;s top view shows the
              art exactly as composed, walls included.
            </li>
          </ul>
        ) : (
          <ul className="print-list">
            <li><strong>0.4 mm</strong> nozzle · <strong>0.2 mm</strong> layers</li>
            <li><strong>No supports</strong> — flat part, nothing overhangs</li>
            <li>Print <strong>front face down</strong> on the textured plate</li>
            <li>
              The {productLabel} prints face-down, so the slicer&apos;s top view shows{' '}
              <em>mirrored</em> art — that&apos;s correct. The plate side is the front.
            </li>
          </ul>
        )}
      </div>
    </div>
  );
}
