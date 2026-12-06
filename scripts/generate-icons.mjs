// Renders the app icons (PNG) from the same artwork as client/public/favicon.svg.
// Run from the repo root: node scripts/generate-icons.mjs   (uses the Playwright browser already installed)
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'public', 'icons');
mkdirSync(out, { recursive: true });

// The wave mark (docs/reference/design-brief.md §4): fixed colours in both themes; the golden dot is kept at app-icon sizes.
const glyph =
  '<path d="M12.5 20 L19.5 36 L28 24.5 L36.5 36 L43.5 20" fill="none" stroke="#F7F5FA" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<circle cx="43.5" cy="20" r="3.8" fill="#F3D27A"/>';
const tile = '#4B3F9E';
// "any": rounded tile like the favicon. "maskable": full-bleed background, artwork inside the 80% safe zone.
const any = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><rect width="56" height="56" rx="18" fill="${tile}"/>${glyph}</svg>`;
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><rect width="56" height="56" fill="${tile}"/><g transform="translate(28 28) scale(0.8) translate(-28 -28)">${glyph}</g></svg>`;
// iOS adds its own rounded corners and ignores transparency.
const apple = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><rect width="56" height="56" fill="${tile}"/><g transform="translate(28 28) scale(0.9) translate(-28 -28)">${glyph}</g></svg>`;

const jobs = [
  ['icon-192.png', any, 192],
  ['icon-512.png', any, 512],
  ['maskable-512.png', maskable, 512],
  ['maskable-192.png', maskable, 192],
  ['apple-touch-icon.png', apple, 180],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, svg, size] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.locator('svg').screenshot({ path: join(out, name), omitBackground: true });
  console.log('wrote', name);
}
await browser.close();
