import { useEffect, useState } from 'react';

const STATUS_LINES = [
  'tracing color regions…',
  'smoothing boundaries…',
  'nesting inlay pockets…',
  'extruding shells…',
  'welding seams…',
  'checking manifold…',
  'packing the 3MF…',
] as const;

interface BuildProgressProps {
  /** Abort the in-flight build (client-side; the server discards the result). */
  onCancel: () => void;
}

export default function BuildProgress({ onCancel }: BuildProgressProps) {
  const [tick, setTick] = useState(0);
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    const a = window.setInterval(() => setTick((t) => t + 1), 2400);
    const b = window.setInterval(() => setSecs((s) => s + 1), 1000);
    return () => {
      window.clearInterval(a);
      window.clearInterval(b);
    };
  }, []);

  const line = STATUS_LINES[tick % STATUS_LINES.length];

  return (
    <div className="build-progress" role="status" aria-live="polite">
      <div className="build-bar" aria-hidden="true">
        <span className="build-bar-fill" />
      </div>
      <div className="build-row">
        <span className="build-line" key={line}>
          {line}
        </span>
        <span className="build-clock">
          T+{String(Math.floor(secs / 60)).padStart(2, '0')}:{String(secs % 60).padStart(2, '0')}
        </span>
      </div>
      <div className="build-foot">
        <p className="build-note">solid geometry takes 5–30 s — the machine is thinking, not stuck.</p>
        <button type="button" className="btn-cancel-build" onClick={onCancel}>
          ✕ CANCEL BUILD
        </button>
      </div>
    </div>
  );
}
