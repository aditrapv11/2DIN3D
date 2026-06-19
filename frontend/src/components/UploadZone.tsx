import { useCallback, useRef, useState } from 'react';
import type { BackgroundInfo } from '../api';
import { rgbCss } from '../color';
import ConfirmButton from './ConfirmButton';

interface Props {
  busy: boolean;
  error: string | null;
  /** Set once an image has been analyzed — collapses the zone to a compact bar. */
  loadedName: string | null;
  thumbnail: string | null;
  /** Background-removal report from the analysis (notice + ADJUST affordance). */
  background: BackgroundInfo | null;
  /** True when a generated result exists — replacing then needs an inline confirm. */
  hasResult: boolean;
  onFile: (file: File) => void;
  onReset: () => void;
  /** Open the background picker pre-filled with the applied color/tolerance. */
  onAdjustBackground: () => void;
}

export default function UploadZone({
  busy,
  error,
  loadedName,
  thumbnail,
  background,
  hasResult,
  onFile,
  onReset,
  onAdjustBackground,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const pick = useCallback(
    (files: FileList | null) => {
      const f = files?.[0];
      if (f) onFile(f);
    },
    [onFile],
  );

  if (loadedName !== null && !busy) {
    return (
      <div className="upload-loaded">
        {thumbnail !== null && (
          <span className="upload-loaded-thumb checker">
            <img src={thumbnail} alt="loaded artwork" />
          </span>
        )}
        <div className="upload-loaded-meta">
          <span className="upload-loaded-name">{loadedName}</span>
          <span className="upload-loaded-sub">artwork loaded &amp; analyzed</span>
          {background !== null && background.applied && (
            <span className="bg-notice">
              <span
                className="bg-notice-swatch"
                style={{ background: rgbCss(background.color ?? [255, 255, 255]) }}
                aria-hidden="true"
              />
              <span className="bg-notice-text">
                background removed{background.auto ? ' automatically' : ''} · tol{' '}
                {background.tolerance ?? 32}
              </span>
              <button type="button" className="bg-notice-adjust" onClick={onAdjustBackground}>
                ADJUST
              </button>
            </span>
          )}
        </div>
        <ConfirmButton
          label="⟲ replace artwork"
          confirmLabel="discard current result? ⟲ confirm"
          requireConfirm={hasResult}
          onAction={onReset}
        />
      </div>
    );
  }

  return (
    <div>
      <div
        className={`dropzone${dragOver ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
        role="button"
        tabIndex={0}
        aria-label="Upload a PNG or SVG"
        onClick={() => !busy && inputRef.current?.click()}
        onKeyDown={(e) => {
          if (!busy && (e.key === 'Enter' || e.key === ' ')) inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy) pick(e.dataTransfer.files);
        }}
      >
        <span className="reg-mark tl" aria-hidden="true" />
        <span className="reg-mark tr" aria-hidden="true" />
        <span className="reg-mark bl" aria-hidden="true" />
        <span className="reg-mark br" aria-hidden="true" />

        {busy ? (
          <div className="dz-inner">
            <span className="dz-spinner" aria-hidden="true" />
            <p className="dz-title">READING COLORS…</p>
            <p className="dz-sub">extracting the silhouette from the alpha channel</p>
          </div>
        ) : (
          <div className="dz-inner">
            <svg className="dz-glyph" viewBox="0 0 48 48" aria-hidden="true">
              <path d="M24 6v22M24 6l-8 8M24 6l8 8" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
              <path d="M8 30v10h32V30" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
            </svg>
            <p className="dz-title">DROP A PNG OR SVG ON THE PLATE</p>
            <p className="dz-sub">
              or click to browse · <strong>transparent background preferred</strong> — the part&apos;s
              silhouette is cut from the alpha channel. SVGs rasterize automatically. Opaque backgrounds get removed on the bench.
            </p>
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/png,.png,image/svg+xml,.svg"
          hidden
          onChange={(e) => {
            pick(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {error !== null && (
        <div className="inline-error" role="alert">
          <span className="inline-error-tag">REJECTED</span>
          <span>{error}</span>
          <span className="inline-error-hint">
            Tip: export from your editor as PNG with the background deleted (not white).
          </span>
        </div>
      )}
    </div>
  );
}
