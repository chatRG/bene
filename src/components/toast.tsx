import { useEffect, useRef, useState } from 'react';

/**
 * A toast, identified so the host can tell a replacement from a re-render.
 *
 * The id is what makes a second identical message animate again: the rendered
 * element is keyed by it, so React swaps the node instead of updating text in
 * place, and the entry animation plays from the start.
 */
export type ToastMessage = { id: number; text: string };

type Listener = (toast: ToastMessage) => void;

let listener: Listener | null = null;
let sequence = 0;

/** How long a toast stays fully visible before it starts leaving. */
const HOLD_MS = 2200;

/** How long the exit is given before the node is dropped anyway. */
const EXIT_FALLBACK_MS = 260;

export function showToast(message: string) {
  sequence += 1;
  // No listener means no host is mounted; nothing to show and nothing to queue.
  listener?.({ id: sequence, text: message });
}

export function ToastHost() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [leaving, setLeaving] = useState(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const exitTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onToast = (next: ToastMessage) => {
      // A message arriving mid-exit takes over: the pending removal is cancelled
      // and the entry restarts, so the text on screen is always the latest one.
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(exitTimer.current);
      setToast(next);
      setLeaving(false);
      holdTimer.current = window.setTimeout(() => setLeaving(true), HOLD_MS);
    };
    listener = onToast;
    return () => {
      listener = null;
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(exitTimer.current);
    };
  }, []);

  // Leaving is a state, not a timer: the fallback lives here so a stylesheet
  // that suppresses the animation still ends with the toast gone.
  useEffect(() => {
    if (!leaving) return;
    exitTimer.current = window.setTimeout(() => {
      setToast(null);
      setLeaving(false);
    }, EXIT_FALLBACK_MS);
    return () => window.clearTimeout(exitTimer.current);
  }, [leaving]);

  const remove = () => {
    window.clearTimeout(exitTimer.current);
    setToast(null);
    setLeaving(false);
  };

  return (
    // The live region is always present. Mounting it together with the text is
    // what made announcements silent: a region that appears already populated
    // is not a change, so screen readers had nothing to read.
    <div className="toast-host" role="status" aria-live="polite">
      {toast ? (
        <div
          key={toast.id}
          className={`toast ${leaving ? 'toast--leaving' : ''}`}
          onAnimationEnd={(e) => {
            if (!leaving) return;
            if (e.target !== e.currentTarget) return;
            remove();
          }}
        >
          {toast.text}
        </div>
      ) : null}
    </div>
  );
}
