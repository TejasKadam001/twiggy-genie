import { useEffect, useRef, useState } from 'react';

export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts to a new value instead of jumping to it. */
export function useTicker(target: number, ms = 600): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (calm() || from.current === target) { from.current = target; setShown(target); return; }
    const start = performance.now();
    const first = from.current;
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      from.current = Math.round(first + (target - first) * (1 - (1 - t) ** 3));
      setShown(from.current);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return shown;
}

/** True while the element is on screen, so loops rest when nobody is looking. */
export function useVisible<T extends Element>(threshold = 0.3) {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new IntersectionObserver(([entry]) => { setVisible(entry!.isIntersecting); if (entry!.isIntersecting) setSeen(true); }, { threshold });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [threshold]);
  return { ref, visible, seen };
}
