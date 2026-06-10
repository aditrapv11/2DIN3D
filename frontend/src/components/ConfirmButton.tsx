import { useEffect, useRef, useState } from 'react';

interface Props {
  /** Resting label. */
  label: string;
  /** Armed label, e.g. "discard current result? ⟲ confirm". */
  confirmLabel: string;
  /**
   * When true the first click only ARMS the button for 4 s (inline confirm —
   * no window.confirm); a second click fires. When false, fire immediately
   * (nothing destructive to lose).
   */
  requireConfirm: boolean;
  onAction: () => void;
  disabled?: boolean;
}

/** Ghost button with a 4-second inline confirmation step for destructive resets. */
export default function ConfirmButton({ label, confirmLabel, requireConfirm, onAction, disabled }: Props) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  // Disarm if confirmation stops being required (e.g. the result was discarded elsewhere).
  useEffect(() => {
    if (!requireConfirm) setArmed(false);
  }, [requireConfirm]);

  useEffect(() => clearTimer, []);

  const handleClick = () => {
    if (!requireConfirm || armed) {
      clearTimer();
      setArmed(false);
      onAction();
      return;
    }
    setArmed(true);
    clearTimer();
    timer.current = window.setTimeout(() => setArmed(false), 4000);
  };

  return (
    <button
      type="button"
      className={`btn-ghost${armed ? ' is-armed' : ''}`}
      disabled={disabled}
      onClick={handleClick}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}
