/*
 * Line pictograms for home exercises that lucide has no icon for. Same grammar as lucide so they sit beside
 * it unnoticed: 24×24 grid, 2px stroke, round caps and joins, `currentColor`. Each figure is a head (a dot)
 * plus one path; floor exercises stand on a floor line at y=21.5, standing ones are side or front views.
 * Kept as plain data so the same shapes can be rendered anywhere (ExerciseIcon, docs, previews).
 */
export type Glyph = { head?: readonly [number, number]; d: string };

const FLOOR = 'M2 21.5h20';

export const GLYPHS = {
  'push-up': { head: [4, 9.5], d: `M6.5 11.5 21 19.5M7 12v7.5${FLOOR}` },
  plank: { head: [4, 14], d: `M6.5 15.5 21 19.5M7.5 16v3.5h3.5${FLOOR}` },
  'sit-up': { head: [6.5, 7.5], d: `M7.5 10 11 19.5l5-6.5 4 6.5M8.5 12l6 1.5${FLOOR}` },
  crunch: { head: [5, 12.5], d: `M6.5 15Q8 19.5 12 19.5l4-6.5 4 6.5M6 14.5 3.5 11${FLOOR}` },
  'bicycle-crunch': { head: [5, 12.5], d: `M6.5 15Q8 19.5 12 19.5l3-7 4 2.5M12 19.5l9-4M7 15.5l7-2${FLOOR}` },
  'leg-raise': { head: [4, 18], d: `M7 19.5h5l4-13${FLOOR}` },
  'glute-bridge': { head: [4, 18], d: `M6.5 19 12 13.5h5l1.5 6${FLOOR}` },
  'mountain-climber': { head: [4, 9.5], d: `M6.5 11.5 14 15.5l7 4M7 12v7.5M14 15.5l-4 1 2.5 3${FLOOR}` },
  squat: { head: [12.5, 4], d: 'M11 7 7 13h6l-2 7h3M10.5 8.5l7.5 1' },
  lunge: { head: [11, 3.5], d: 'M11 6v7.5h5.5V20M11 13.5l-3.5 6H3.5M11 8l3 3.5' },
  'wall-sit': { head: [7.5, 4], d: 'M3.5 2v19.5h17M7.5 7v7h7v5.5M7.5 8.5l5 2' },
  'calf-raise': { head: [9, 3.5], d: 'M9 6v13.5l2.5 1.5M9 8l2 4M6.5 22.5h9M19 13V4.5M16.5 7 19 4.5 21.5 7' },
  'high-knees': { head: [11, 3.5], d: 'M11 6v7.5V21M11 13.5h5v5M11 7.5l3.5 2.5 2-3M11 7.5l-3 3-1 3' },
  'jumping-jack': { head: [12, 4], d: 'M12 7v7m0-6L6 3.5M12 8l6-4.5M12 14l-5 7m5-7 5 7' },
  burpee: { head: [12, 5], d: 'M12 8v6.5m0-5.5L7.5 4M12 9l4.5-5M12 14.5l-2 4.5m2-4.5 2 4.5M4 21.5h4m8 0h4' },
  'jump-rope': { d: 'M4 2.5h2V7H4zM18 2.5h2V7h-2zM5 7c0 17 14 17 14 0' },
  dip: { head: [12, 3.5], d: 'M12 6v8m0 0-1.5 4.5M12 14l1.5 4.5M12 7.5 8 9.5l-1 2.5m5-4.5 4 2 1 2.5M5 12h4m6 0h4M6 12v9.5M18 12v9.5' },
  pullup: { head: [12, 7], d: 'M3 3h18M7 3l1 5 3 2m6-7-1 5-3 2m-1 0v7m0 0-1.5 4m1.5-4 1.5 4' },
} as const satisfies Record<string, Glyph>;

export type GlyphKey = keyof typeof GLYPHS;
