import type { GenerateResponse, Metrics } from '../api';
import { downloadUrl } from '../api';
import { inkOn, rgbCss } from '../color';

interface Props {
  result: GenerateResponse;
  stale: boolean;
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
          {verdict === 'pass' ? 'PASS' : verdict === 'warn' ? 'CHECK' : verdict === 'fail' ? 'FAIL' : 'INFO'}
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

export default function ResultPanel({ result, stale }: Props) {
  const { dims, parts, metrics, warnings, svg, jobId } = result;
  return (
    <div className={`result${stale ? ' is-stale' : ''}`}>
      {stale && (
        <div className="stale-banner">settings changed since this build — re-generate to refresh it</div>
      )}

      <div className="result-hero">
        <div className="svg-stage checker" dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="dims-readout">
          <span>{fmt(dims.x_mm)}</span>
          <em>×</em>
          <span>{fmt(dims.y_mm)}</span>
          <em>×</em>
          <span>{fmt(dims.z_mm)}</span>
          <em>mm</em>
        </div>
      </div>

      {warnings.length > 0 && (
        <div className="warn-chips">
          {warnings.map((w) => (
            <span key={w} className="warn-chip">
              ⚠ {w}
            </span>
          ))}
        </div>
      )}

      <div className="result-grid">
        <div className="parts-panel">
          <h3 className="panel-title">FILAMENT MAP</h3>
          <p className="parts-copy">
            In Bambu Studio, assign filaments <strong>in this order</strong>: slot 1 = Outline
            (black backing), then each color slot as listed. The 3MF parts arrive in exactly this
            order.
          </p>
          <ol className="parts-list">
            {parts.map((p, i) => (
              <li key={p.name} className="part-row">
                <span className="part-slot">{i + 1}</span>
                <span className="part-swatch" style={{ background: rgbCss(p.display), color: inkOn(p.display) }} />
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
        <ul className="print-list">
          <li><strong>0.4 mm</strong> nozzle · <strong>0.2 mm</strong> layers</li>
          <li><strong>No supports</strong> — flat part, nothing overhangs</li>
          <li>Print <strong>front face down</strong> on the textured plate</li>
          <li>
            The model prints face-down, so the slicer&apos;s top view shows <em>mirrored</em> art —
            that&apos;s correct. The plate side is the front.
          </li>
        </ul>
      </div>
    </div>
  );
}
