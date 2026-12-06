# Design system — Workout Tracker

> **Note:** parts of this document (the brand colours in §1 and the logo files in §3) predate the current "Wave" identity (violet `#4B3F9E`, see [design-brief.md](design-brief.md) and [design/01-brand.png](../../design/01-brand.png)). Where they differ, `client/src/index.css`, `client/src/components/Logo.tsx` and the design brief are authoritative. The `brand/logo/` files listed in §3 belong to the earlier identity and are not included in this repository.

**Identity:** Modern Fitness Tech · *Plan • Track • Improve* · *خطّط • سجّل • تطوّر*

Everything here is implemented in `client/src/index.css` (tokens), `client/src/components/ui.tsx` (components) and
`client/src/components/Logo.tsx` (logo). No external requests: fonts are bundled and precached by the service worker.

## 1. Colour

Brand colours (from the brand board) and how they are used:

| Brand | Hex | Role |
|---|---|---|
| Primary Blue | `#2563EB` | primary buttons, active navigation, progress, focus |
| Navy | `#0F172A` | text (light theme), app icon tile, brand panel, dark theme base |
| Slate | `#64748B` | secondary text |
| Soft Light | `#E2E8F0` | borders, progress tracks |
| Success Green | `#22C55E` | completed goals, *Synced* |
| Energy Orange | `#F97316` | warnings, *Offline*, *Pending* |

Components use **semantic tokens**, never raw hex. Each tone has a text colour (AA on its surface and on its own
`*-soft`), a `*-fill` for bars, rings and dots, and a `*-soft` background. The app palette is a *refined* reading of
the board: the brand blue and navy stay as identity (logo, brand panel), while the interface uses a warm stone
neutral scale so blue is the one colour that carries meaning.

| Token | Light | Dark |
|---|---|---|
| `bg` / `surface` / `surface-2` | `#F5F5F2` / `#FFFFFF` / `#F0F0EC` | `#0E1116` / `#151A21` / `#1C222B` |
| `border` / `border-strong` | `#E4E4DE` / `#CDCDC5` | `#262D37` / `#353D4A` |
| `ink` / `ink-2` / `muted` | `#121418` / `#3B4047` / `#656A72` | `#EEF0F3` / `#C3C8D0` / `#8E96A3` |
| `accent` (fill) / `accent-fg` (text) / `accent-soft` | `#2258D8` / `#1D50C8` / `#EBF0FB` | `#3A6EE8` / `#8DB0FF` / `#172339` |
| `success` / `success-fill` | `#17703F` / `#22A35A` | `#5CCB8A` / `#2FA565` |
| `warning` / `warning-fill` | `#A8480A` / `#E8761C` | `#F2A462` / `#E27A26` |
| `danger` / `danger-fill` | `#B92525` / `#D23A33` | `#F28B85` / `#D9473F` |

Contrast (WCAG): `muted` ≥ 4.7:1 on every surface, each status text ≥ 5.1:1 on its soft background, white on
`accent` 6.1:1 (light) / 4.6:1 (dark).

Dark mode is graphite layers stepping up in lightness (bg → surface → surface-2), not pure black, not an inversion and
without glow: cards carry no shadow there, borders do the separating. The theme mechanism is unchanged: `data-theme`
on `<html>`, set before first paint by `boot.js`, following the system theme until the user picks one.

Charts use a separate categorical palette (`--series-1..8`, fixed order per exercise), validated for colour-vision
deficiency in both themes; every chart has a legend and direct labels.

**Blue is not everywhere:** surfaces are neutral; blue marks *the* action and current state; green and orange carry
status only, always with an icon and a label, never colour alone.

## 2. Typography

| Script | Font | Package |
|---|---|---|
| Latin | Inter (variable) | `@fontsource-variable/inter` |
| Arabic | Cairo (variable) | `@fontsource-variable/cairo` |

Bold (700) for page titles (h1), SemiBold (600) for section titles, card titles, buttons and numbers, Regular (400)
for body text. Arabic pages use a taller line height (1.65). Numbers use `.num`: tabular figures, isolated LTR.
Localised dates and times are *not* forced LTR (they contain Arabic words), they use `tabular-nums` only.

## 3. Logo

A geometric dumbbell (two plates per side, Primary Blue) with a growth arrow rising from the bar. Files in `brand/logo/`:

| File | Use |
|---|---|
| `logo-primary-{light,dark}.svg` | stacked mark + wordmark + tagline |
| `logo-horizontal-{light,dark}.svg` | header-style lockup |
| `icon-mark.svg`, `icon-mark-dark.svg` | the mark alone |
| `app-icon.svg` | navy rounded tile (also `client/public/favicon.svg`) |
| `app-icon-maskable.svg` | full-bleed tile with safe zone, for Android |

PNG app icons in `client/public/icons/` are rendered from these. In the app, `<Logo />` and `<LogoMark />` draw the
same geometry inline and adapt the bar colour to the theme.

**The logo is the home link.** `<Brand />` / `<BrandLink>` (in `AppShell.tsx`) wrap the logo in a client-side
`<Link>` named "Workout Tracker home". Its target comes from the same auth state the route guards use
(`useAuth()` + `homeFor()`): USER → `/dashboard`, ADMIN → `/admin/dashboard`, signed out → `/login` (or
`/admin/login` on admin pages), so it never points at a page the viewer cannot open. Used in the app header and
on the sign-in/register pages (header and side panel). Hover dims it, press scales it slightly, keyboard focus
shows the accent outline.

## 4. Spacing, shape, depth

- Radius (overridden in `@theme`): controls `rounded-xl` 10px, cards `rounded-2xl` 14px, dialogs `rounded-3xl` 20px.
- Shadows are restrained: `shadow-card` is a 1px hairline in light and none in dark; `shadow-lift` only on hover of
  a tappable card; `shadow-pop` for dialogs and toasts. No coloured glows, blur blobs, gradients or glass.
- Information is grouped by **hairlines, not boxes**: headline numbers share one panel split by 1px rules
  (`StatGrid` + `StatTile`, dashboard hero), card figures sit in columns with dividers, lists use `divide-y`.
  Icons beside a label are small and tinted, never inside coloured chips.
- Touch targets: buttons 44px (`md`), 36px minimum (`sm`), bottom navigation items 64px tall.

## 4a. Motion

CSS only (no animation library); only `transform`/`opacity` move, plus one-shot colour/shadow confirmations. Tokens
in `index.css`:

| Token | Value | Used for |
|---|---|---|
| `--dur-press` | 120ms | press scale (`active:scale-[0.97]`) |
| `--dur-hover` | 160ms | hover colour/border (Tailwind default transition) |
| `--dur-ui` | 200ms | checkboxes, tabs, segmented control, nav indicator, fades |
| `--dur-page` | 220ms | route change (`.wt-page`, fade + 4px settle) |
| `--dur-modal` | 240ms | dialog pop + backdrop fade |
| `--dur-value` | 320ms | changed numbers (`<Ticker>`, `.wt-tick`) |
| `--dur-chart` | 520ms | Recharts entrance and range changes (`useChartMotion`) |
| `--dur-progress` | 600ms | progress bars (`.wt-bar`, translateX) and rings (`.wt-ring`) |

Easing: `--motion-out` (decelerate, arrivals), `--motion-standard` (in-place changes), `--motion-pop` (small
confirmations only). Utilities `ease-smooth`, `ease-standard`, `ease-pop`.

Patterns: entrances use `backwards` fill so the element returns to its own styles; exits are shorter than entrances
(toasts `.wt-leave` 160ms); numbers never count up, so the real value is in the DOM immediately; `.wt-celebrate` is a
single spreading ring when an exercise or the whole day turns complete (`useBecame`); the dashboard keeps card
order fixed while you log (unfinished first, set when the list is first shown). Skeletons breathe only while a
request is in flight.

`prefers-reduced-motion`: no movement, drawing-in or loops; colour/opacity feedback stays at 120ms; charts render
without animation.

## 5. Components (`ui.tsx`)

- **Buttons:** `Button` variants `primary | secondary | outline | ghost | danger`, sizes `sm | md | lg`, `loading`;
  `IconButton` (always has an accessible label + tooltip).
- **Forms:** `Field` (label, hint, error with `aria-describedby`), `Input`, `Textarea`, `Select`, `Checkbox`
  (`tone="danger"` for destructive confirmations).
- **Cards & data:** `Card`, `StatGrid` + `StatTile` (label, value, hint, icon, tone), `Ticker`, `ProgressBar`, `ProgressRing`, `Badge`,
  table classes `th / td / tableHead / tableRow`, `Pagination`.
- **Feedback:** `Alert` (danger/warning/success/info), toasts (`Toast.tsx`), `Modal` (native `<dialog>`), `Spinner`,
  `Skeleton`, `EmptyState`, `ErrorState`.
- **Navigation:** `PageHeader`, `SectionTitle`, `SegmentedControl` (radiogroup with arrow keys, RTL-aware), header +
  bottom navigation (`AppShell.tsx`).
- **Sync status** (`SyncStatus.tsx`): Online/Synced (green, check), Syncing (blue, spinning), Pending n / Offline
  (orange), Error / Sync failed (red), Checking (neutral). Icon + text in every state.

Icons: `lucide-react` line icons only, no emoji.

### Exercise icons

`ExerciseIcon.tsx` holds the catalogue (30 icons in five groups: upper body, lower body, core, cardio & full
body, general). Lucide has no body-pose icons, so the home-exercise figures (push-up, squat, plank, sit-up,
lunge, jumping jack, burpee, pull-up, dip, crunch, leg raise, mountain climber, high knees, calf raise, glute
bridge, wall sit, bicycle crunch, jump rope) are custom line pictograms in `exerciseGlyphs.ts`, drawn in
lucide's grammar: 24 grid, 2 px stroke, round caps, `currentColor`, a dot for the head. They work from 16 px up.

- **Stored as a key**, e.g. `"push-up"`, in `Exercise.icon` (a plain string column, so no migration). The server
  accepts only keys listed in `EXERCISE_ICONS` (`server/src/lib/validation.ts`); a test keeps both lists equal.
  Keys are never renamed or reused; only add new ones.
- **Unknown or missing keys** (old data, a newer server) render the dumbbell, and the edit form leaves every tile
  unchecked, so saving other fields does not overwrite the stored key.
- **Picker** (`ExerciseIconPicker.tsx`): one radio group (arrow keys move between icons) split into labelled
  sections, a live preview of the choice, a name under every icon, and the selected tile filled with the accent
  colour with a check mark. 3 columns on small phones, up to 6 on desktop.
- Sizes: `sm` (32 px tile) in lists and the picker, `md` (44 px) on cards, `lg` (56 px) in the preview.

## 6. RTL / LTR

Layouts use logical properties (`ms-`, `pe-`, `start`, `end`, `text-start`), so Arabic mirrors automatically. User
text (names, notes) is isolated with `dir="auto"` or `<bdi>`. Exercise names and numbers stay LTR inside RTL text.

## 7. Accessibility checklist

- Visible `:focus-visible` ring on every control (accent, 2px offset).
- Every icon-only control has `aria-label`; decorative icons are `aria-hidden`.
- Progress bars/rings expose `role="progressbar"` with values.
- Status never relies on colour alone (icon + text).
- Text tokens meet WCAG AA on their surfaces in both themes.
