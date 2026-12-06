import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

/**
 * Validation of admin-uploaded icon images. The declared type and file name are never trusted: the format is
 * decided from the bytes, the structure is checked (a truncated or corrupt file is rejected), and an SVG is
 * not stored as uploaded but rebuilt from an allow-list of elements and attributes, so nothing active (script,
 * event handler, foreignObject, external reference, CSS) survives. Icons are only ever shown through <img>,
 * which never runs scripts either; the sanitizer is the second wall, not the only one.
 */

export const ICON_MAX_BYTES = 128 * 1024;
export const ICON_MIN_PX = 16;
export const ICON_MAX_PX = 1024;

export type IconMime = 'image/png' | 'image/webp' | 'image/svg+xml';
export type ValidIcon = { mimeType: IconMime; data: Buffer; width: number; height: number; sha256: string };

export class IconError extends Error {
  constructor(
    public code: 'ICON_TOO_LARGE' | 'ICON_TYPE' | 'ICON_CORRUPT' | 'ICON_DIMENSIONS' | 'ICON_UNSAFE',
    message: string,
  ) {
    super(message);
  }
}

const corrupt = (why: string) => new IconError('ICON_CORRUPT', `The image file is damaged or incomplete (${why})`);

function checkDimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < ICON_MIN_PX || height < ICON_MIN_PX || width > ICON_MAX_PX || height > ICON_MAX_PX) {
    throw new IconError('ICON_DIMENSIONS', `The image must be between ${ICON_MIN_PX} and ${ICON_MAX_PX} pixels on each side`);
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Walks every chunk: lengths in range, CRCs correct, IHDR first, at least one IDAT, IEND last. */
function parsePng(buf: Buffer) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let sawIdat = false;
  let first = true;
  while (pos < buf.length) {
    if (pos + 12 > buf.length) throw corrupt('truncated chunk');
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) throw corrupt('bad chunk type');
    const end = pos + 12 + len;
    if (end > buf.length) throw corrupt('truncated chunk');
    const crc = buf.readUInt32BE(pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== crc) throw corrupt('checksum mismatch');
    if (first) {
      if (type !== 'IHDR' || len !== 13) throw corrupt('missing header');
      width = buf.readUInt32BE(pos + 8);
      height = buf.readUInt32BE(pos + 12);
      first = false;
    }
    if (type === 'IDAT') sawIdat = true;
    pos = end;
    if (type === 'IEND') {
      if (!sawIdat) throw corrupt('no image data');
      if (pos !== buf.length) throw corrupt('data after the end of the image');
      return { width, height };
    }
  }
  throw corrupt('missing end of image');
}

/** RIFF size must match the file, then the first chunk (VP8 / VP8L / VP8X) gives the canvas size. */
function parseWebp(buf: Buffer) {
  if (buf.length < 30) throw corrupt('truncated');
  if (buf.readUInt32LE(4) + 8 !== buf.length) throw corrupt('size mismatch');
  const chunk = buf.toString('latin1', 12, 16);
  const body = 20;
  if (chunk === 'VP8 ') {
    if (buf[body + 3] !== 0x9d || buf[body + 4] !== 0x01 || buf[body + 5] !== 0x2a) throw corrupt('bad frame');
    return { width: buf.readUInt16LE(body + 6) & 0x3fff, height: buf.readUInt16LE(body + 8) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[body] !== 0x2f) throw corrupt('bad frame');
    const bits = buf.readUInt32LE(body + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    const w = buf.readUIntLE(body + 4, 3) + 1;
    const h = buf.readUIntLE(body + 7, 3) + 1;
    return { width: w, height: h };
  }
  throw corrupt('unknown WebP chunk');
}

// ---- SVG ------------------------------------------------------------------------------------------------

/** Elements kept (everything else, with its content, is dropped). No script, style, foreignObject, image, a, animate*. */
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'defs', 'lineargradient',
  'radialgradient', 'stop', 'title', 'desc', 'clippath', 'mask', 'symbol', 'use',
]);
const CANONICAL: Record<string, string> = { lineargradient: 'linearGradient', radialgradient: 'radialGradient', clippath: 'clipPath' };

/** Presentation and geometry attributes kept. No on*, href to anything but "#id", style, or url() pointing outside. */
const SVG_ATTRS = new Set([
  'id', 'class', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy',
  'd', 'points', 'transform', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'opacity',
  'clip-path', 'clip-rule', 'mask', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform',
  'spreadmethod', 'preserveaspectratio', 'xmlns', 'version', 'pathlength', 'vector-effect', 'color', 'display',
  'visibility', 'maskunits', 'maskcontentunits', 'clippathunits', 'href', 'xlink:href', 'xmlns:xlink',
]);
const ATTR_CASE: Record<string, string> = {
  viewbox: 'viewBox', gradientunits: 'gradientUnits', gradienttransform: 'gradientTransform', spreadmethod: 'spreadMethod',
  preserveaspectratio: 'preserveAspectRatio', pathlength: 'pathLength', maskunits: 'maskUnits',
  maskcontentunits: 'maskContentUnits', clippathunits: 'clipPathUnits',
};

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeText = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(v: string) {
  return v.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z_][a-z0-9._-]*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    const known = ENTITIES[e.toLowerCase()];
    // An unknown named entity would need a DTD, which is never accepted.
    if (known === undefined) throw new IconError('ICON_UNSAFE', 'The SVG uses an unsupported entity');
    return known;
  });
}

/** A value is safe if it references nothing outside the document: no url() other than url(#id), no scheme. */
function safeValue(name: string, value: string): boolean {
  const v = value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
  if (name === 'href' || name === 'xlink:href') return /^#[a-z0-9_.:-]+$/i.test(value.trim());
  if (/url\(/.test(v) && !/^(?:[^(]*url\(['"]?#[a-z0-9_.:-]+['"]?\))+[^(]*$/.test(v)) return false;
  if (/(javascript|vbscript|data):|expression\(|@import/.test(v)) return false;
  return true;
}

type Attr = { name: string; value: string };

/**
 * Parses the SVG with a strict tokenizer and writes a fresh document containing only allow-listed elements
 * and attributes. Malformed markup (unbalanced tags, bad attributes) is rejected as corrupt; DOCTYPE, entities
 * and processing instructions are rejected as unsafe (they enable XXE and billion-laughs style attacks).
 */
export function sanitizeSvg(input: string): { svg: string; width: number; height: number } {
  let src = input.replace(/^﻿/, '');
  src = src.replace(/^\s*<\?xml[^?]*\?>/, '');
  if (/<!DOCTYPE|<!ENTITY|<\?/i.test(src)) throw new IconError('ICON_UNSAFE', 'The SVG contains a DOCTYPE, entity or processing instruction');

  const out: string[] = [];
  const stack: { name: string; kept: boolean }[] = [];
  let dropDepth = 0; // > 0 while inside a removed element (its whole subtree is removed)
  let root: Attr[] | null = null;
  let pos = 0;
  const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;

  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    const text = src.slice(pos, lt === -1 ? src.length : lt);
    if (text.trim()) {
      if (!stack.length) throw corrupt('text outside the svg element');
      const parent = stack[stack.length - 1].name;
      if (!dropDepth && (parent === 'title' || parent === 'desc')) out.push(escapeText(decodeEntities(text)));
    }
    if (lt === -1) break;
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw corrupt('unterminated comment');
      pos = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) throw new IconError('ICON_UNSAFE', 'The SVG contains a CDATA section');
    tagRe.lastIndex = lt;
    const m = tagRe.exec(src);
    if (!m) throw corrupt('malformed tag');
    pos = tagRe.lastIndex;
    const [, closing, rawName, rawAttrs, selfClosing] = m;
    const name = rawName.toLowerCase().replace(/^svg:/, '');

    if (closing) {
      const top = stack.pop();
      if (!top || top.name !== name || rawAttrs.trim() || selfClosing) throw corrupt('unbalanced tags');
      if (top.kept) out.push(`</${CANONICAL[name] ?? name}>`);
      else dropDepth--;
      if (!stack.length && pos < src.length && src.slice(pos).replace(/<!--[\s\S]*?-->/g, '').trim()) throw corrupt('content after the svg element');
      continue;
    }

    if (!stack.length && (name !== 'svg' || root)) throw corrupt('the file must contain a single svg element');
    const attrs: Attr[] = [];
    const seen = new Set<string>();
    for (const a of rawAttrs.matchAll(attrRe)) {
      const an = a[1].toLowerCase();
      if (seen.has(an)) throw corrupt('duplicate attribute');
      seen.add(an);
      attrs.push({ name: an, value: decodeEntities(a[2] ?? a[3] ?? '') });
    }
    if (!stack.length) root = attrs;

    const kept = !dropDepth && SVG_ELEMENTS.has(name);
    if (kept) {
      const safe = attrs
        .filter((a) => SVG_ATTRS.has(a.name) && !a.name.startsWith('on') && safeValue(a.name, a.value))
        .filter((a) => !(a.name === 'xmlns' || a.name === 'xmlns:xlink'))
        .map((a) => ` ${ATTR_CASE[a.name] ?? a.name}="${escapeAttr(a.value)}"`)
        .join('');
      const tag = CANONICAL[name] ?? name;
      const ns = !stack.length ? ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"' : '';
      out.push(`<${tag}${ns}${safe}${selfClosing ? '/>' : '>'}`);
    }
    if (!selfClosing) {
      stack.push({ name, kept });
      if (!kept) dropDepth++;
    } else if (!stack.length) {
      // `<svg/>`: an empty document.
      throw corrupt('the svg element is empty');
    }
  }
  if (stack.length || !root) throw corrupt('unclosed tags');

  const svg = out.join('');
  // <use> can multiply the work of drawing exponentially (nested references); an icon needs few.
  if ((svg.match(/<use/g)?.length ?? 0) > 32 || svg.length > ICON_MAX_BYTES) throw new IconError('ICON_UNSAFE', 'The SVG is too complex');
  if (!/<(path|circle|ellipse|line|polyline|polygon|rect|use)\b/.test(svg)) throw corrupt('the SVG draws nothing');

  // Size: width/height in px (or unitless), else the viewBox.
  const get = (n: string) => root!.find((a) => a.name === n)?.value.trim();
  const px = (v?: string) => (v && /^\d+(\.\d+)?(px)?$/.test(v) ? Number.parseFloat(v) : undefined);
  const vb = get('viewbox')?.split(/[\s,]+/).map(Number);
  const vbOk = vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
  if (!vbOk && (px(get('width')) === undefined || px(get('height')) === undefined)) throw corrupt('the SVG has no size (viewBox or width/height)');
  const width = px(get('width')) ?? vb![2];
  const height = px(get('height')) ?? vb![3];
  return { svg, width: Math.round(width), height: Math.round(height) };
}

/** Decides the format from the bytes and returns what may be stored. Throws IconError for anything else. */
export function validateIcon(data: Buffer): ValidIcon {
  if (data.length === 0) throw corrupt('empty file');
  if (data.length > ICON_MAX_BYTES) throw new IconError('ICON_TOO_LARGE', `The image must be at most ${ICON_MAX_BYTES / 1024} KB`);

  let mimeType: IconMime;
  let width: number;
  let height: number;
  let stored = data;
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    mimeType = 'image/png';
    ({ width, height } = parsePng(data));
  } else if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    mimeType = 'image/webp';
    ({ width, height } = parseWebp(data));
  } else {
    // SVG is text: valid UTF-8 whose first tag is <svg (after an optional XML declaration / comments).
    const text = new TextDecoder('utf-8', { fatal: false }).decode(data);
    if (text.includes('�') || text.includes('\u0000')) throw new IconError('ICON_TYPE', 'Only SVG, PNG and WebP images are accepted');
    const head = text.replace(/^﻿/, '').replace(/^\s*<\?xml[^?]*\?>/, '').replace(/^(\s*<!--[\s\S]*?-->)*/, '').trimStart();
    if (!/^<(svg:)?svg[\s>/]/i.test(head) && !/^<!DOCTYPE\s+svg/i.test(head)) {
      throw new IconError('ICON_TYPE', 'Only SVG, PNG and WebP images are accepted');
    }
    const clean = sanitizeSvg(text);
    mimeType = 'image/svg+xml';
    width = clean.width;
    height = clean.height;
    stored = Buffer.from(clean.svg, 'utf8');
  }
  // An SVG scales freely, so only its declared size's proportions matter: very thin shapes are rejected.
  if (mimeType === 'image/svg+xml') {
    const ratio = Math.max(width, height) / Math.max(1, Math.min(width, height));
    if (ratio > 8 || width <= 0 || height <= 0) throw new IconError('ICON_DIMENSIONS', 'The image must be roughly square');
    return { mimeType, data: stored, width, height, sha256: createHash('sha256').update(stored).digest('hex') };
  }
  checkDimensions(width, height);
  return { mimeType, data: stored, width, height, sha256: createHash('sha256').update(stored).digest('hex') };
}
