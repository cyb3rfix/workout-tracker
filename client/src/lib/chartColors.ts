import { useEffect, useState } from 'react';

// Series order (§3): chart-1..3, then scale-4. More exercises fold into "Other" (text-muted).
const SERIES = ['chart-1', 'chart-2', 'chart-3', 'scale-4'] as const;
const TOKENS = [...SERIES, 'text', 'text-2', 'text-muted', 'border', 'surface', 'surface-2', 'primary', 'avg-line', 'scale-1'] as const;
export type ChartColors = Record<(typeof TOKENS)[number], string> & { series: string[] };

function read(): ChartColors {
  const cs = getComputedStyle(document.documentElement);
  const out = {} as ChartColors;
  for (const t of TOKENS) out[t] = cs.getPropertyValue(`--${t}`).trim();
  out.series = SERIES.map((t) => out[t]);
  return out;
}

/** Resolved token values for SVG charts; re-read when the theme changes. */
export function useChartColors(): ChartColors {
  const [colors, setColors] = useState(read);
  useEffect(() => {
    const update = () => setColors(read());
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener('change', update);
    return () => {
      obs.disconnect();
      mq?.removeEventListener('change', update);
    };
  }, []);
  return colors;
}
