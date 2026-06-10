import { useCallback, useEffect, useRef, useState } from 'react';
import type { Rgb } from '../api';
import { rgbCss } from '../color';

type Mode = 'pick' | 'adjust';

interface Props {
  /** The ORIGINAL uploaded file — rendered full-res for true pixel-picking. */
  file: File;
  fileName: string;
  /** Pre-selected background color (suggestedBg or the previously applied cut). */
  initialBg: Rgb;
  /** Pre-filled tolerance (32 default, or the previously applied value). */
  initialTol: number;
  /** "pick" = mandatory (opaque PNG, no analysis yet); "adjust" = re-cutting an existing one. */
  mode: Mode;
  /** Re-analyze with the chosen color/tolerance. Rejects with the API `detail` on 400. */
  onApply: (bgHex: string, tol: number) => Promise<void>;
  /** Adjust mode only: back to configuring, existing analysis untouched. */
  onCancel: () => void;
  /** Pick mode escape hatch: discard and go back to upload. */
  onReplace: () => void;
}

function toHex(rgb: Rgb): string {
  return rgb
    .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
    .join('');
}

/**
 * BACKGROUND REMOVAL panel: the original PNG on a canvas as an eyedropper
 * (click = sample the background color), a tolerance dial, and the cut button.
 */
export default function BackgroundPicker({
  file,
  fileName,
  initialBg,
  initialTol,
  mode,
  onApply,
  onCancel,
  onReplace,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [bg, setBg] = useState<Rgb>(initialBg);
  const [tol, setTol] = useState(initialTol);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canvasError, setCanvasError] = useState<string | null>(null);

  // Draw the ORIGINAL file at natural resolution (the API thumbnail is
  // resized — useless for pixel-picking). CSS scales the display only.
  useEffect(() => {
    let cancelled = false;
    let bitmap: ImageBitmap | null = null;
    void (async () => {
      try {
        bitmap = await createImageBitmap(file);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          setCanvasError('canvas unavailable — the suggested color below is still applied');
          return;
        }
        ctx.drawImage(bitmap, 0, 0);
      } catch {
        if (!cancelled) {
          setCanvasError('could not decode the PNG for picking — the suggested color below is still applied');
        }
      } finally {
        bitmap?.close();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  /** Eyedropper: map the click from CSS space to backing-store pixels. */
  const handlePick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || busy) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = Math.min(
        canvas.width - 1,
        Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width)),
      );
      const y = Math.min(
        canvas.height - 1,
        Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height)),
      );
      const d = ctx.getImageData(x, y, 1, 1).data;
      setBg([d[0] ?? 0, d[1] ?? 0, d[2] ?? 0]);
      setError(null);
    },
    [busy],
  );

  const apply = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await onApply(toHex(bg), tol);
      // success unmounts this panel — no state to restore
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Background removal failed — try another pick.');
      setBusy(false);
    }
  }, [onApply, bg, tol]);

  return (
    <div className="bgpick reveal">
      <div className="bgpick-head">
        <span className="bgpick-tag">{mode === 'adjust' ? 'ADJUST CUT' : 'OPAQUE PNG'}</span>
        <h3 className="bgpick-title">BACKGROUND REMOVAL</h3>
        <span className="bgpick-file">{fileName}</span>
      </div>

      <div className="bgpick-grid">
        <div className="bgpick-stage">
          {canvasError !== null ? (
            <p className="bgpick-stage-err">{canvasError}</p>
          ) : (
            <canvas
              ref={canvasRef}
              className="bgpick-canvas"
              role="img"
              aria-label="original artwork — click the background color to sample it"
              onClick={handlePick}
            />
          )}
          <span className="bgpick-stage-hint">⌖ click the background color to sample it</span>
        </div>

        <div className="bgpick-controls">
          <div>
            <span className="micro-label">BACKGROUND COLOR</span>
            <div className="bgpick-color-row">
              <span className="bgpick-swatch" style={{ background: rgbCss(bg) }} />
              <span className="bgpick-hex">#{toHex(bg).toUpperCase()}</span>
            </div>
          </div>

          <div>
            <div className="bgpick-tol-head">
              <span className="micro-label">TOLERANCE</span>
              <span className="bgpick-tol-val">{tol}</span>
            </div>
            <input
              type="range"
              className="size-range"
              min={0}
              max={128}
              step={1}
              value={tol}
              disabled={busy}
              aria-label="Background color tolerance"
              onChange={(e) => setTol(Number(e.target.value))}
            />
            <p className="bgpick-copy">
              how far a pixel can be from the picked color and still count as background. Removal
              only spreads from the image edges — enclosed areas of the same color are kept.
            </p>
          </div>

          {error !== null && (
            <div className="inline-error" role="alert">
              <span className="inline-error-tag">NO CUT</span>
              <span>{error}</span>
            </div>
          )}

          <div className="bgpick-actions">
            <button type="button" className="bgpick-apply" disabled={busy} onClick={() => void apply()}>
              {busy ? '⟴ CUTTING…' : '⟴ REMOVE BACKGROUND'}
            </button>
            {mode === 'adjust' ? (
              <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>
                ✕ cancel — keep current cut
              </button>
            ) : (
              <button type="button" className="btn-ghost" disabled={busy} onClick={onReplace}>
                ⟲ use a different image
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
