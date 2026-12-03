import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useThree } from '@react-three/fiber';

type FrameBudgetOptions = { reduced: boolean; active: boolean };

const ambientFrameInterval = 1000 / 30;
// Round up so timer precision cannot turn a 30fps budget into a faster loop.
const ambientFrameDelay = Math.ceil(ambientFrameInterval);

export function scheduleSceneFrames(
  invalidate: () => void,
  { reduced, active }: FrameBudgetOptions,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rafId: number | undefined;
  let lastTimestamp: number | undefined;
  let accumulated = 0;

  const useRaf =
    typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';

  const tick = (timestamp: number) => {
    rafId = undefined;
    if (stopped) return;
    if (lastTimestamp !== undefined) {
      const delta = timestamp - lastTimestamp;
      if (delta > 0) {
        accumulated += delta;
        if (accumulated >= ambientFrameInterval) {
          accumulated =
            accumulated >= ambientFrameInterval * 2 ? 0 : accumulated - ambientFrameInterval;
          invalidate();
        }
      }
    }
    lastTimestamp = timestamp;
    if (!stopped) rafId = requestAnimationFrame(tick);
  };

  const draw = () => {
    if (stopped) return;
    invalidate();
    if (!stopped && !reduced) timer = setTimeout(draw, ambientFrameDelay);
  };

  // Refresh immediately on mount, motion changes, or focus restoration.
  if (active) {
    if (useRaf) {
      invalidate();
      if (!stopped && !reduced) {
        lastTimestamp = typeof performance !== 'undefined' ? performance.now() : undefined;
        rafId = requestAnimationFrame(tick);
      }
    } else {
      draw();
    }
  }

  return () => {
    stopped = true;
    clearTimeout(timer);
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
  };
}

function readSceneActivity() {
  return typeof document !== 'undefined' && !document.hidden && document.hasFocus();
}

export function observeSceneActivity(onChange: (active: boolean) => void): () => void {
  const update = () => onChange(readSceneActivity());
  const blur = () => onChange(false);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('focus', update);
  window.addEventListener('blur', blur);
  update();
  return () => {
    document.removeEventListener('visibilitychange', update);
    window.removeEventListener('focus', update);
    window.removeEventListener('blur', blur);
  };
}

export const SceneActivityContext = createContext<boolean | null>(null);

export function SceneActivityProvider({
  value,
  children,
}: {
  value: boolean;
  children: ReactNode;
}) {
  return <SceneActivityContext.Provider value={value}>{children}</SceneActivityContext.Provider>;
}

export function useSceneActivity() {
  const provided = useContext(SceneActivityContext);
  const [local, setLocal] = useState(() => (provided === null ? readSceneActivity() : provided));
  useEffect(() => {
    if (provided !== null) return;
    return observeSceneActivity(setLocal);
  }, [provided]);
  return provided ?? local;
}

/** Mount inside a demand Canvas; camera controls and React still request their own frames. */
export function SceneFrameBudget({ reduced, active }: FrameBudgetOptions) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(
    () => scheduleSceneFrames(invalidate, { reduced, active }),
    [invalidate, reduced, active],
  );
  return null;
}
