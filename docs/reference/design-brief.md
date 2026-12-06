# Workout Tracker — Design System "The Wave" (v2.0)

> The original brief the current interface was built from. It is kept as the reference for the section numbers (§) quoted in code comments. For the implemented tokens and components, see [design-system.md](design-system.md).

This file is the single source of truth for the visual identity of Workout Tracker.
It defines BOTH the visual identity (colors, type, logo) AND the new screen layouts (where every element goes).
Apply it to the WHOLE app, every page. Do NOT keep any colors, fonts, or layout patterns from the old UI
(old blue/green palette, progress ring, top navigation bar, card grid for exercises).

Mood: calm, modern, elegant. Editorial (serif display type), night-toned, warm but never loud.

---

## 0. Reference images (open them with your file-reading tool)

The mockups live in the `design/` folder at the project root. Text in this file is the spec;
images show the intended look. If an image and this text disagree, **this text wins**
(images use sample data; real data comes from the app).

| File | What it shows | When to open it |
|---|---|---|
| `design/01-brand.png` | Logo, color palette, typography, rep blocks, heatmap, buttons | Before step 2 (tokens) and step 8 (logo/favicon) |
| `design/02-today.png` | Today page, light mode, full layout | Before and after rebuilding Today (7.2) |
| `design/03-progress.png` | Progress page, light mode, full layout | Before and after rebuilding Progress (7.3) |
| `design/04-themes.png` | Light vs dark side by side: tokens, components, mini preview | Before step 3 (theme toggle), step 5 (components), and when checking dark mode |

How to use them:
1. Open all four images once at the start, before writing code, to understand the overall look.
2. Open the matching image again **right before** building each screen.
3. After building a screen, compare your result against the image and list any visible differences, then fix them.
4. Screens with no image (auth, settings, modals, etc.) follow section 8 templates using the same
   visual language seen in the images.

---

## 1. Concept

- **The Wave**: an exercise is a movement up and down, repeated. The logo is a continuous
  zig-zag line that draws a **W**, ending in a golden dot = the last rep, the moment of achievement.
- **Rep blocks** replace the progress ring: progress is shown as a row of small rounded blocks
  (1 block = 5 reps by default). Filled blocks use `--primary`; the final/bonus block uses `--accent`.
- **Butter yellow (`--accent`) is reserved for achievement only** (goal exceeded, streak, "+95 beyond").
  Never use it for generic buttons, links, or decoration.

---

## 2. Fonts

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300..700;1,9..144,300..700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Readex+Pro:wght@300;400;500;600&display=swap" rel="stylesheet">
```

| Role | Font | Weights | Use |
|---|---|---|---|
| Display & big numbers | Fraunces | 300 / 400, italic for accents | Page titles, greetings, large stats (150, 3/3) |
| UI (Latin) | Plus Jakarta Sans | 400 / 500 / 600 / 700 | Buttons, labels, body, nav |
| Arabic | Readex Pro | 300 / 400 / 500 / 600 | All Arabic text (when `lang="ar"`) |

Signature pattern: titles mix regular + italic light in `--primary`, e.g.
`Evening, <em>Ali.</em>` / `Progress, <em>so far.</em>` (the `<em>` is Fraunces italic 300, colored `--primary`).

Type scale (px): display 60 / 48 · h2 30 · h3 18 · body 15–16 · small 13 · eyebrow 12–13 (uppercase, letter-spacing 0.1em, weight 700, `--text-2`).
Big stat numbers: Fraunces 400, 40–120px, line-height 0.9–1, letter-spacing -0.03em.

---

## 3. Color tokens (copy exactly)

Theme switch: `data-theme="dark"` on `<html>`. Light is the default.

```css
:root, [data-theme="light"] {
  --bg: #F7F5FA;
  --surface: #FFFFFF;
  --surface-2: #ECE9F5;
  --border: #E4E0EE;
  --border-strong: #CFC9DE;
  --text: #1C1A2B;
  --text-2: #5E5A72;
  --text-muted: #716C86;
  --sidebar: #1C1A2B;
  --sidebar-active: #2E2A47;
  --primary: #4B3F9E;
  --on-primary: #FFFFFF;
  --hero: #4B3F9E;
  --ink: #1C1A2B;
  --on-ink: #F7F5FA;
  --accent: #F3D27A;
  --on-accent: #3A2E0C;
  --success: #2F7D55;
  --success-bg: #E2F2E9;
  --danger: #B53D33;
  --danger-bg: #FBE7E5;
  --focus-ring: rgba(75, 63, 158, 0.18);
  --scale-1: #ECE9F5; --scale-2: #D7D1F8;
  --scale-3: #BDB4F5; --scale-4: #8B80DD;
  --scale-5: #4B3F9E;
  --chart-1: #4B3F9E; --chart-2: #BDB4F5; --chart-3: #F3D27A;

  --font-display: "Fraunces", serif;
  --font-ui: "Plus Jakarta Sans", system-ui, sans-serif;
  --font-ar: "Readex Pro", system-ui, sans-serif;
  --radius-sm: 12px; --radius-md: 20px; --radius-lg: 28px; --radius-xl: 32px;
  --radius-pill: 999px;
}

[data-theme="dark"] {
  --bg: #121020;
  --surface: #1C1A2B;
  --surface-2: #26233A;
  --border: #2F2B46;
  --border-strong: #45405F;
  --text: #F2F0F8;
  --text-2: #B5B0CC;
  --text-muted: #8F8AA8;
  --sidebar: #0B0A14;
  --sidebar-active: #26233A;
  --primary: #A79CF7;
  --on-primary: #14122A;
  --hero: #3A3180;
  --ink: #F2F0F8;
  --on-ink: #14122A;
  --accent: #F3D27A;
  --on-accent: #3A2E0C;
  --success: #7FD9A8;
  --success-bg: #173328;
  --danger: #F28B82;
  --danger-bg: #3A1D1C;
  --focus-ring: rgba(167, 156, 247, 0.25);
  --scale-1: #26233A; --scale-2: #3D3670;
  --scale-3: #5B4FB8; --scale-4: #8B80DD;
  --scale-5: #BDB4F5;
  --chart-1: #A79CF7; --chart-2: #5B4FB8; --chart-3: #F3D27A;
}

html { background: var(--bg); color: var(--text); font-family: var(--font-ui); }
html[lang="ar"] body { font-family: var(--font-ar); }
```

Rules:
- No hard-coded hex values in components. Everything goes through these variables.
- The sidebar is always dark in both modes (`--sidebar`), text on it is `#F2F0F8` / `#B5B0CC`.
- The hero card ("Today's reps") uses `--hero` background with `#F7F5FA` text in both modes.
- Dark mode uses **no shadows**: depth comes from layering `--bg` → `--surface` → `--surface-2`.
  Light mode: also no heavy shadows; 1px `--border` is enough.
- Text contrast must stay ≥ 4.5:1 (the tokens above already pass).

If the project uses Tailwind, map these variables in `tailwind.config` (`colors: { bg: 'var(--bg)', surface: 'var(--surface)', ... }`) and use `darkMode: ['class', '[data-theme="dark"]']`.

---

## 4. Logo

Mark (SVG, 56×56 grid). Use inline for the app, export as `favicon.svg` and app icons.

```svg
<svg width="40" height="40" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Workout Tracker">
  <rect width="56" height="56" rx="18" fill="#4B3F9E"/>
  <path d="M12.5 20 L19.5 36 L28 24.5 L36.5 36 L43.5 20" fill="none" stroke="#F7F5FA" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="43.5" cy="20" r="3.8" fill="#F3D27A"/>
</svg>
```

- Wordmark: `Workout` (Fraunces 400) + ` Tracker` (Fraunces italic 300, colored `#BDB4F5` on dark / `--primary` on light). Letter-spacing -0.02em.
- Arabic lockup: mark + «متتبّع التمارين» in Readex Pro 500.
- Small sizes (≤24px, favicon): drop the golden dot, stroke-width 6.
- The logo mark keeps its fixed colors in both themes (it is not themed).

---

## 5. Layout

- **App shell**: left sidebar (248px, `--sidebar`, padding 32px 22px) + main content.
  - Sidebar from top: logo + wordmark → nav (Today, Progress) → Streak card (`--accent` bg) →
    bottom: language button «العربية» + theme toggle → user row (avatar, name, "● Synced" in `--success`, sign-out icon button).
  - Active nav item: `--sidebar-active` background, radius 14px, icon tinted `#BDB4F5`.
- **Main**: padding 48px 56px 64px, max-width 1240px, vertical gap 36px.
- **Mobile (< 900px)**: sidebar becomes a top bar (logo + nav + menu button); content padding 20px; all grids stack to one column.
- **RTL**: when Arabic is active set `dir="rtl"`; sidebar moves to the right; use logical CSS properties (`margin-inline-start`, `padding-inline`, `inset-inline-start`) everywhere.
- Spacing scale: 4, 8, 12, 16, 20, 24, 28, 36, 48, 56.

---

## 6. Components

**Buttons** (height 46px, pill radius, font-weight 600, 15px)
- Primary: `--primary` bg / `--on-primary` text. Used for "+ Log reps".
- Ink: `--ink` bg / `--on-ink` text. Used for "+ Log" in exercise rows, selected segment.
- Outline: transparent, 1.5px `--border-strong`, `--text`.
- Icon circle: 46×46, 1.5px `--border`, e.g. "−" (needs `aria-label`).
- Hover: primary → mix 10% darker (light) / lighter (dark); focus: `box-shadow: 0 0 0 4px var(--focus-ring)`.

**Chips** (pill, 12–13px, weight 700, padding 5px 12px)
- Achievement: `--accent` / `--on-accent`, prefixed with ✦ (e.g. "✦ ×10 goal", "✦ +95 beyond").
- Done: `--surface-2` / `--primary`.
- Synced: `--success-bg` / `--success`. Offline/error: `--danger-bg` / `--danger`.

**Inputs**: height 46px, radius 14px, bg `--bg`, border 1.5px `--border`; focus border `--primary` + focus ring.

**Segmented control** (range Week / Month / All time): pill buttons; selected = `--ink` bg / `--on-ink`; others transparent with 1.5px `--border`.

**Cards**: `--surface`, 1px `--border`, radius `--radius-lg` (28px), padding 28px. Section titles inside cards: Fraunces 26px.

**Rep blocks**: flex row, gap 6px, each block flex:1, height 14px (hero) / 12px (small), radius 5px.
Filled `--primary` (on the hero: `#F7F5FA`), bonus `--accent`, empty `--surface-2`.

**Stat band** (Progress page): no cards — a grid with a 1px `--text` top border and 1px `--border` bottom border; columns separated by 1px `--border`; label 13px `--text-2`, value Fraunces 60px.

**Timeline** (recent activity): 11px dot (color per exercise: chart-1/2/3) + 2px vertical line `--border`; name 15px/600, "20 reps" 13px `--text-2`, time right-aligned 13px.

**Consistency heatmap**: 7 columns (week starts Saturday), square cells radius 10px, colors `--scale-1..5` by rep count; today = `--scale-5` with `#F7F5FA` number; future days = dashed `--border` outline.

**Charts**: thin pill bars (max 14px wide, full radius) in `--scale-1` for empty and `--chart-1` for values; 7-day average = 2.5px dashed line `#D9A93A`; exercise split = one stacked pill bar using `--chart-1`, `--chart-2`, `--chart-3` with a legend of big Fraunces numbers + italic percentages. No gridline clutter; axis labels 12px `--text-muted`.

---

## 7. Screen layouts (the new UI — not only colors)

The new design changes **where things are**, not just how they look. Rebuild the layout of each
screen as described below. Coordinates assume desktop LTR; RTL mirrors horizontally.

### 7.1 App shell (used by every signed-in page; image: sidebar in design/02-today.png)

```
┌──────────────┬──────────────────────────────────────────────────────────┐
│ SIDEBAR 248px│ MAIN (padding 48/56/64, max-width 1240, gap 36)          │
│              │                                                          │
│ [logo] Workout│ EYEBROW (date / context, uppercase 13px)                 │
│      Tracker │ Page title — Fraunces 60px, "Word, *italic.*"             │
│              │                                                          │
│ ▸ Today      │ ...page content...                                       │
│   Progress   │                                                          │
│   (other     │                                                          │
│    pages)    │                                                          │
│              │                                                          │
│ ┌──────────┐ │                                                          │
│ │ STREAK   │ │                                                          │
│ │ 1 day    │ │                                                          │
│ └──────────┘ │                                                          │
│   (spacer)   │                                                          │
│ [العربية][☀] │                                                          │
│ (A) ali      │                                                          │
│ ● Synced [⇥] │                                                          │
└──────────────┴──────────────────────────────────────────────────────────┘
```

- The old **top navigation bar is removed**. Everything that was in it moves to the sidebar:
  nav links → sidebar nav; "Synced" status → under the user name; language + theme buttons →
  sidebar bottom row; avatar + name + Sign out → sidebar footer (sign out is an icon button).
- Every page in the app that is reachable from navigation gets a sidebar nav item (icon + label).
  Icons: 18px, stroke 2, rounded; Today uses a small wave/zig-zag icon, Progress uses bars.
- Every page starts with the **page header pattern**: eyebrow line + Fraunces title with an italic
  light word in `--primary`. Page-level actions (e.g. range selector, "+ Add exercise") sit on
  the right of the title row, aligned to the title baseline.
- Mobile (< 900px): the sidebar collapses into a 64px top bar (logo left, menu button right);
  the menu opens a full-height drawer with the same sidebar content. Main padding 20px, title 40px.

### 7.2 Today page  (image: design/02-today.png)

```
EYEBROW: SATURDAY · DECEMBER 5
Evening, *Ali.*

┌─────────────────────────── HERO (--hero, radius 32) ───────────────────────────┐
│ TODAY'S REPS                                          ┌────┬────┬────┐         │
│ 150  of 55 goal  [✦ +95 beyond]                      │ 0  │3/3 │ 7  │         │
│ ▮▮▮▮▮▮▮▮▮▮▮(gold)   ← rep blocks                     │left│ex. │sets│         │
│ Goal complete. Everything after this is a bonus.     └────┴────┴────┘         │
└────────────────────────────────────────────────────────────────────────────────┘

Today's set                         + Add exercise      Timeline
┌─────────────────────────────────────────────────┐    ● Push-ups  20 reps  5:26 PM
│ 01  Push-ups [✦ ×10 goal]          100   (−)[+Log]│    │
│     tip text…                    of 10 target   │    ● Push-ups  20 reps  5:26 PM
│     ───────── 4px progress line                 │    │
├─────────────────────────────────────────────────┤    ● Squats    30 reps  5:25 PM
│ 02  Squats [Done]                   30   (−)[+Log]│    │
├─────────────────────────────────────────────────┤    ● Sit-ups   20 reps  5:25 PM
│ 03  Sit-ups [+5 extra]              20   (−)[+Log]│
└─────────────────────────────────────────────────┘
   (flex ~2/3 width)                                   (flex ~1/3 width, min 260px)
```

- The old 4 stat boxes (reps today / target / remaining / exercises done) are **merged into the
  hero**: big number = reps today, "of N goal" = target, mini stats = remaining / exercises / sets.
- The old progress ring is replaced by **rep blocks** (blocks = ceil(target / 5), max 12; if the
  goal is passed, all blocks fill and the last block turns `--accent`).
- The old exercise **cards grid is replaced by one card with rows**. Each row: italic index,
  name + status chip, tip (1 line, ellipsis), thin progress line, big count + "of X target",
  "−" (undo/remove last log) and "+ Log" (opens the log-reps input). Status chip logic:
  done > target → "✦ ×N goal" or "✦ +N extra" (accent); done == target → "Done"; else none.
- "Recent activity" becomes a **Timeline** column (dot color per exercise, vertical line).
- Greeting: Good morning (5–12) / afternoon (12–17) / Evening (17–5) + user name; Arabic:
  صباح الخير / مساء الخير يا {name}.
- Empty state (no exercises yet): the hero shows "0 of 0" replaced by a message
  "Your set is empty." + primary button "+ Add your first exercise".

### 7.3 Progress page  (image: design/03-progress.png)

```
EYEBROW: NOV 7 — DEC 5, 2026                       (Week)(Month●)(All time)
Progress, *so far.*

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  (1px --text)
 Total reps   │ Active days │ Avg per active day │ Best set
 150          │ 1 /29       │ 150                │ 30 squats
──────────────────────────────────────────────────────────────────────────────  (1px --border)

┌ Consistency (heatmap) ┐   ┌ Daily reps (bar chart + dashed 7-day avg) ─────────┐
│ Sa Su Mo Tu We Th Fr  │   │                                                    │
│ ▢ ▢ ▢ ▢ ▢ ▢ ▢         │   │                                         150        │
│ … 5 weeks …           │   │ ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁█                       │
│ Less ▢▢▢▢▢ More       │   │ Nov 7   Nov 14   Nov 21   Nov 28   Dec 5           │
└───────────────────────┘   └────────────────────────────────────────────────────┘
      (flex 1)                              (flex 2)

┌ Where your reps went ───────────────────────────────────────────────────────────┐
│ ███████████████████████████████████████████████████████ ███████████ ███████    │
│ ● Push-ups 100 67%        ● Squats 30 20%          ● Sit-ups 20 13%            │
└────────────────────────────────────────────────────────────────────────────────┘
```

- The old summary boxes become a **stat band** (no card backgrounds).
- The old "Reps by exercise per day" stacked chart is replaced by the **Consistency heatmap**.
- The old horizontal bar chart "Total reps per exercise" becomes the **split bar + big legend**.
- The range selector (Week / Month / All time) drives every block on the page.

---

## 8. Applying the design to every other screen

Inventory every route/screen/modal in the app first, then redesign each one with the matching
template below. No screen may keep the old look.

| Screen type | Template |
|---|---|
| **Sign in / Sign up / Forgot password** | Split screen. Left 45%: `--sidebar` background, large logo + wordmark, tagline "Every rep counts." (Arabic «كل تكرار يُحتسب.») in Fraunces 48px, faint wave line art (12% opacity). Right 55%: `--bg`, centered form max-width 400px: eyebrow ("WELCOME BACK"), Fraunces title "Sign *in.*", inputs (46px, radius 14), primary pill button full width, secondary link below. Mobile: left panel shrinks to a 160px header band. |
| **Settings / Profile / Account** | App shell + page header ("Settings, *yours.*"). Content = one column max-width 720px of section cards (`--surface`, radius 28). Each card: Fraunces 26px title + rows (label left, control right, 1px `--border` between rows). Danger actions (delete account) in a separate card with `--danger` outline button. |
| **Manage exercises / targets** (if it exists) | Same as "Today's set": one card with rows (index, name, tip, target editor, edit/delete icon buttons). "+ Add exercise" in the title row. |
| **Add / edit / log forms, modals** | Desktop: centered dialog, max-width 480px, `--surface`, radius 28, padding 28, Fraunces 26px title, actions bottom-right (outline Cancel + primary Save). Mobile: bottom sheet with radius 28 on top corners. Backdrop `rgba(11,10,20,0.55)`. |
| **History / lists / tables** | One card; rows with 1px `--border` separators, 15px text, numbers in Fraunces; no zebra stripes; header row 12px uppercase `--text-muted`. Wrap wide tables in a horizontal scroll container. |
| **Empty states** | Centered inside the card: the wave line art (48px, `--scale-3`), Fraunces 24px sentence, 14px `--text-2` explanation, one primary button. |
| **Loading** | Skeleton blocks in `--surface-2` with a subtle pulse (opacity 0.6 → 1); keep the exact final layout to avoid shifts. |
| **Toasts / notifications** | Bottom-center (mobile) / bottom-right (desktop), `--ink` bg, `--on-ink` text, pill radius, 14px; achievement toasts use `--accent` bg + "✦". |
| **Confirm dialogs** | Same as modal template; destructive button uses `--danger` bg with white text. |
| **404 / error pages** | Inside the shell if signed in, else full `--bg`: Fraunces 96px "Lost *the set.*", short line, primary button back to Today. |
| **Any new page** | App shell → page header pattern → content in `--surface` cards (radius 28) on `--bg`, big numbers in Fraunces, accent only for achievements. |

---

## 9. Implementation steps

1. **Inventory**: list every route, page, modal, and shared component in the project. Show the list before changing code.
2. Add the fonts and token CSS (section 3). Remove all old color/font definitions.
3. Wire the existing theme toggle to `data-theme` on `<html>`; persist in localStorage; default to `prefers-color-scheme`.
4. Build the new **app shell** (7.1) and remove the old top navigation.
5. Restyle shared components (buttons, chips, inputs, cards, modals, toasts) using tokens only (section 6).
6. Rebuild **Today** (7.2) and **Progress** (7.3) layouts. Keep all existing data logic, state, and APIs.
7. Redesign every other screen from the inventory using section 8 templates.
8. Update logo, favicon, app icons, page `<title>`.
9. Check Arabic (RTL), mobile (< 900px), and both themes on every screen.

## 10. Acceptance criteria

- [ ] Every route from the inventory uses the new layout; no screen keeps the old top bar, card grid, or progress ring.
- [ ] The top navigation bar no longer exists; all its items live in the sidebar (or mobile drawer).
- [ ] Today: hero with big number + rep blocks + 3 mini stats; exercises as rows in one card; Timeline column.
- [ ] Progress: stat band, consistency heatmap, daily reps chart with dashed average, split bar; range selector updates all of them.
- [ ] Auth, settings, modals, empty states, loading, toasts, and 404 follow section 8.
- [ ] No hard-coded hex colors in components; everything uses CSS variables.
- [ ] Toggling the theme changes every surface, text, border, and chart color on every screen.
- [ ] Fraunces for titles and big numbers, Plus Jakarta Sans for UI, Readex Pro for Arabic.
- [ ] `--accent` appears only on achievement elements.
- [ ] Sidebar on desktop; top bar + drawer under 900px; no horizontal page scroll on a 375px-wide screen.
- [ ] Arabic mirrors correctly with `dir="rtl"` (sidebar on the right).
- [ ] Real `<button>`/`<a>` elements, `aria-label` on icon-only buttons, visible focus ring.
- [ ] All existing features (logging reps, undo, sync, progress data, auth, language switch) still work exactly as before.
