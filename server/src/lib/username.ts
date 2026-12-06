/**
 * Username policy: a free-form display name in any language (Arabic, English, mixed),
 * with spaces, digits, symbols and emoji. The name is stored exactly as typed (only
 * leading/trailing whitespace is dropped). Uniqueness and sign-in use a separate
 * comparison key (`usernameKey`), so "Ali Nael", "ali  nael" and "ＡＬＩ ＮＡＥＬ" are the
 * same account name while the original spelling is what everyone sees.
 *
 * The client mirrors these rules in client/src/lib/validate.ts.
 */

/** Visible characters (grapheme clusters): generous, but keeps layouts and indexes sane. */
export const USERNAME_MAX_CHARS = 64;
/** Hard storage bound in UTF-16 code units, e.g. against long combining-mark sequences. */
export const USERNAME_MAX_LENGTH = 256;

// Control, surrogate, private-use, unassigned and line/paragraph-separator characters.
const CONTROL = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
// Invisible format characters (direction overrides, zero-width space, BOM, ...). Allowed:
// ZWNJ/ZWJ (needed by some scripts and by emoji sequences) and tag characters (flag emoji).
const FORMAT = /(?![‌‍\u{E0020}-\u{E007F}])\p{Cf}/u;
// Letters that render as blank space and are commonly used to fake empty names.
const BLANK_LETTERS = /[ᅟᅠㅤﾠ⠀͏]/u;
// More than four stacked marks on one character ("zalgo" text) overflows the line.
const MARK_PILE = /\p{M}{5,}/u;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

// Arabic tatweel and short-vowel marks are optional decorations: "علـي" and "عَلي" read as "علي".
const ARABIC_DECORATION = /[ـً-ٰٟ]/gu;

/**
 * Comparison key used for uniqueness and sign-in. Never shown to users.
 * NFKC folds compatibility forms (full-width letters, ligatures, NBSP), case is ignored,
 * runs of whitespace count as one space, and Arabic tatweel/diacritics are ignored.
 */
export function usernameKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(ARABIC_DECORATION, '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const visibleLength = (s: string) => [...segmenter.segment(s)].length;

/** Returns a message describing why the (already trimmed) name is not allowed, or null. */
export function usernameProblem(name: string): string | null {
  if (!name) return 'Username is required';
  if (name.length > USERNAME_MAX_LENGTH || visibleLength(name) > USERNAME_MAX_CHARS) {
    return `Username must be at most ${USERNAME_MAX_CHARS} characters`;
  }
  if (CONTROL.test(name) || FORMAT.test(name) || BLANK_LETTERS.test(name) || MARK_PILE.test(name)) {
    return 'Username contains hidden or control characters';
  }
  if (!VISIBLE.test(usernameKey(name))) return 'Username must contain at least one visible letter, number or symbol';
  // A username that looks like an email address could shadow another account's email at sign-in.
  if (EMAIL_SHAPE.test(name)) return 'Username cannot be an email address';
  return null;
}
