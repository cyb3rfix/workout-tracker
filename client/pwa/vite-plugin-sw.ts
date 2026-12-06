import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/** Files from public/ that make up the app shell (everything in /assets comes from the build itself). */
const SHELL = [
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/boot.js',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
];

/**
 * Font files the app never needs up front: every browser that runs a service worker reads woff2, and
 * the UI is only in English and Arabic. They are still cached on first use if a page ever asks for them.
 */
const SKIP = /.woff$|-(cyrillic|greek|vietnamese)(-ext)?-/;

/**
 * Emits dist/sw.js from pwa/sw.template.js with this build's precache list and a version derived from
 * the content of every precached file, so any change to the app produces a new service worker (which is
 * what makes browsers offer the update).
 */
export function serviceWorker(): Plugin {
  const template = fileURLToPath(new URL('./sw.template.js', import.meta.url));
  return {
    name: 'wt-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      const built: string[] = [];
      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith('.map') || fileName === 'index.html') continue;
        if (!SKIP.test(fileName)) built.push(`/${fileName}`);
        hash.update(fileName);
        hash.update(item.type === 'chunk' ? item.code : item.source);
      }
      const indexHtml = bundle['index.html'];
      if (indexHtml && indexHtml.type === 'asset') hash.update(indexHtml.source);
      for (const f of SHELL) {
        if (f === '/index.html') continue;
        hash.update(readFileSync(fileURLToPath(new URL(`../public${f}`, import.meta.url))));
      }
      const precache = [...SHELL, ...built.sort()];
      const version = hash.digest('hex').slice(0, 12);
      const source = readFileSync(template, 'utf8')
        .replace("'__SW_VERSION__'", JSON.stringify(version))
        .replace('/** @type {string[]} */ (__SW_PRECACHE__)', JSON.stringify(precache, null, 2));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}
