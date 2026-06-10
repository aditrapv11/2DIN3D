import { useCallback, useRef, useState } from 'react';

interface Props {
  busy: boolean;
  error: string | null;
  /** Set once an image has been analyzed — collapses the zone to a compact bar. */
  loadedName: string | null;
  thumbnail: string | null;
  onFile: (file: File) => void;
  onReset: () => void;
}

export default function UploadZone({ busy, error, loadedName, thumbnail, onFile, onReset }: Props) {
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
        </div>
        <button type="button" className="btn-ghost" onClick={onReset}>
          ⟲ replace artwork
        </button>
      </div>
    );
  }

  return (
    <div>
      <div
        className={`dropzone${dragOver ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
        role="button"
        tabIndex={0}
        aria-label="Upload a PNG with a transparent background"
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
            <p className="dz-title">DROP A PNG ON THE PLATE</p>
            <p className="dz-sub">
              or click to browse · <strong>transparent background required</strong> — the part&apos;s
              silhouette is cut from the alpha channel
            </p>
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/png,.png"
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
