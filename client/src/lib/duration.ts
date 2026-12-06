/*
 * Durations are stored and sent as whole seconds. These helpers only format them, and turn the admin's
 * hours/minutes/seconds fields into seconds and back.
 */

/** The server's limit for one session and for a time goal: 24 hours. */
export const MAX_DURATION_SECONDS = 24 * 60 * 60;

export function splitSeconds(total: number) {
  const s = Math.max(0, Math.floor(total));
  return { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A stopwatch reading: 4:05, 12:00, 1:02:03. */
export function formatClock(total: number) {
  const { h, m, s } = splitSeconds(total);
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** A goal-sized time, minutes always two digits: 00:30, 01:00, 12:05, 1:02:03. */
export function formatGoalTime(total: number) {
  const { h, m, s } = splitSeconds(total);
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

const UNITS = {
  en: { h: 'h', m: 'min', s: 's' },
  ar: { h: 'س', m: 'د', s: 'ث' },
} as const;

/** A readable amount of time, largest units first, zeros left out: "1 h 5 min", "45 s", "2 د 30 ث". */
export function formatDuration(total: number, lang: string) {
  const u = lang === 'ar' ? UNITS.ar : UNITS.en;
  const { h, m, s } = splitSeconds(total);
  const parts: string[] = [];
  if (h) parts.push(`${h} ${u.h}`);
  if (m) parts.push(`${m} ${u.m}`);
  // Seconds only matter for short times; a long total reads better rounded to the minute.
  if (s && !h) parts.push(`${s} ${u.s}`);
  if (!parts.length) parts.push(h || m ? '' : `0 ${u.s}`);
  return parts.filter(Boolean).join(' ');
}

/** Hours/minutes/seconds fields to seconds; null when a field is not a whole number in range. */
export function joinSeconds(h: string, m: string, s: string): number | null {
  const parts = [h, m, s].map((v) => v.trim());
  if (parts.some((v) => v !== '' && !/^\d+$/.test(v))) return null;
  const [hh, mm, ss] = parts.map((v) => (v === '' ? 0 : Number(v)));
  if (mm > 59 || ss > 59) return null;
  return hh * 3600 + mm * 60 + ss;
}
