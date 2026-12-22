import { useEffect, useRef, useState } from "react";

const DURATION_MS = 900;

function motionReduced() {
  if (document.documentElement.dataset.motion === "reduced") return true;
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Número que sobe até o valor (a partir do último mostrado). */
export function useCountUp(target: number, from: number) {
  const [value, setValue] = useState(from);
  const current = useRef(from);

  useEffect(() => {
    const start = current.current;
    if (start === target) return;
    if (motionReduced()) {
      current.current = target;
      setValue(target);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / DURATION_MS));
      current.current = start + (target - start) * (1 - (1 - k) ** 3);
      setValue(current.current);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return value;
}
