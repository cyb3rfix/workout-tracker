import { useEffect, useRef, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/** The system "reduce motion" setting, live. CSS handles most of it; this is for JS-driven animation (charts). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq) return;
    const update = () => setReduced(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return reduced;
}

/** Chart animation settings from the motion tokens (--dur-chart, decelerate). */
export function useChartMotion() {
  const reduced = useReducedMotion();
  return { isAnimationActive: !reduced, animationDuration: 520, animationEasing: 'ease-out' as const };
}

/**
 * True for one render cycle after `value` changes to `to` from something else (never on first render), e.g. an
 * exercise turning COMPLETED. Returns a counter so callers can key a one-shot animation on it.
 */
export function useBecame<T>(value: T, to: T): number {
  const prev = useRef(value);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (prev.current !== to && value === to) setCount((c) => c + 1);
    prev.current = value;
  }, [value, to]);
  return count;
}
