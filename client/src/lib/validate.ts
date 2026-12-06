import type { MessageKey } from '../i18n/messages';

// Mirrors server/src/lib/validation.ts. The server stays authoritative; these give instant feedback.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Usernames: any language, spaces, digits, symbols and emoji, kept exactly as typed.
// Only hidden/control characters, blank names and email-shaped names are refused.
export const USERNAME_MAX_CHARS = 64;
export const USERNAME_MAX_LENGTH = 256;
const CONTROL = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
const FORMAT = /(?![\u200C\u200D\u{E0020}-\u{E007F}])\p{Cf}/u;
const BLANK_LETTERS = /[\u115F\u1160\u3164\uFFA0\u2800\u034F]/u;
const MARK_PILE = /\p{M}{5,}/u;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const ARABIC_DECORATION = /[\u0640\u064B-\u065F\u0670]/gu;

function visibleLength(s: string): number {
  try {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;
  } catch {
    return [...s].length;
  }
}

export function checkUsername(v: string): MessageKey | null {
  const s = v.trim();
  if (!s) return 'validation.required';
  if (s.length > USERNAME_MAX_LENGTH || visibleLength(s) > USERNAME_MAX_CHARS) return 'validation.usernameLong';
  if (CONTROL.test(s) || FORMAT.test(s) || BLANK_LETTERS.test(s) || MARK_PILE.test(s)) return 'validation.usernameHidden';
  if (!VISIBLE.test(s.normalize('NFKC').replace(ARABIC_DECORATION, ''))) return 'validation.usernameVisible';
  if (EMAIL_RE.test(s)) return 'validation.usernameEmail';
  return null;
}

/** Wraps a user-chosen name in Unicode isolates so it keeps its own direction inside a sentence. */
export const isolate = (name: string) => `\u2068${name}\u2069`;

export function checkEmail(v: string): MessageKey | null {
  const s = v.trim();
  if (!s) return 'validation.required';
  return EMAIL_RE.test(s) && s.length <= 254 ? null : 'validation.email';
}

// The user's choice: anything non-empty (even "1" or "a"), no strength rules. Mirrors passwordSchema.
export const PASSWORD_MAX = 128;

export function checkPassword(v: string): MessageKey | null {
  if (!v) return 'validation.required';
  return v.length <= PASSWORD_MAX ? null : 'validation.password';
}

/** Positive whole number within [1, max]. */
export function checkCount(v: string, max = 10_000): MessageKey | null {
  const s = v.trim();
  if (!s) return 'validation.required';
  if (!/^\d+$/.test(s) || Number(s) < 1) return 'validation.reps';
  if (Number(s) > max) return 'validation.repsMax';
  return null;
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
