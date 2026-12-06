import { crc32, deflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { ICON_MAX_BYTES, sanitizeSvg, validateIcon } from '../src/lib/images.js';
import { adminAgent, app, createExercise, prisma, request, resetDb, userAgent } from './helpers.js';

beforeEach(resetDb);

type Agent = ReturnType<typeof request.agent>;

/** A real, decodable RGBA PNG of the given size (solid colour). */
function png(width = 32, height = 32, rgba = [255, 0, 0, 255]) {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgba).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A lossless WebP header (VP8L) with the given canvas size. */
function webp(width = 48, height = 48) {
  const vp8l = Buffer.alloc(10);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const head = Buffer.alloc(8);
  head.write('VP8L', 0, 'latin1');
  head.writeUInt32LE(vp8l.length, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), head, vp8l]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#e11"/></svg>';

const upload = (agent: Agent, data: Buffer | string, names: Record<string, string> = {}) =>
  agent.post('/api/admin/icons').send({
    nameAr: 'أيقونة',
    nameEn: 'Icon',
    ...names,
    data: (typeof data === 'string' ? Buffer.from(data) : data).toString('base64'),
  });

describe('custom icons: upload', () => {
  it('admin adds a PNG; every signed-in account lists it and loads the image (A1, A8)', async () => {
    const admin = await adminAgent();
    const res = await upload(admin, png(), { nameAr: 'ركض', nameEn: 'Run' }).expect(201);
    expect(res.body.icon).toMatchObject({ nameAr: 'ركض', nameEn: 'Run', mimeType: 'image/png', width: 32, height: 32 });
    expect(res.body.icon.key).toBe(`custom:${res.body.icon.id}`);
    // No storage path or raw data in the listing.
    expect(JSON.stringify(res.body)).not.toMatch(/[\\/](uploads?|tmp|var|Users)[\\/]/i);
    expect(res.body.icon.data).toBeUndefined();

    const alice = await userAgent('alice');
    const list = (await alice.agent.get('/api/icons').expect(200)).body.items;
    expect(list.map((i: { id: string }) => i.id)).toEqual([res.body.icon.id]);

    const img = await alice.agent.get(`/api/icons/${res.body.icon.id}/image`).buffer(true).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['content-security-policy']).toContain("default-src 'none'");
    expect(img.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.compare(img.body as Buffer, png())).toBe(0);
    await alice.agent.get('/api/icons/doesnotexist123/image').expect(404);
    await request(app).get('/api/icons').expect(401);
    await request(app).get(`/api/icons/${res.body.icon.id}/image`).expect(401);
  });

  it('accepts WebP and SVG (A1)', async () => {
    const admin = await adminAgent();
    expect((await upload(admin, webp(), { nameEn: 'W' }).expect(201)).body.icon).toMatchObject({ mimeType: 'image/webp', width: 48, height: 48 });
    expect((await upload(admin, SVG, { nameEn: 'S' }).expect(201)).body.icon).toMatchObject({ mimeType: 'image/svg+xml' });
  });

  it('only an ADMIN can add or delete icons (A2)', async () => {
    const admin = await adminAgent();
    const { body } = await upload(admin, png()).expect(201);
    const alice = await userAgent('alice');
    await upload(alice.agent, png(40, 40)).expect(403);
    await alice.agent.delete(`/api/admin/icons/${body.icon.id}`).expect(403);
    await upload(request.agent(app), png(40, 40)).expect(401);
    expect(await prisma.customIcon.count()).toBe(1);
  });

  it('rejects other types by content, whatever the name says (A3)', async () => {
    const admin = await adminAgent();
    const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
    for (const bad of [gif, jpeg, Buffer.from('alert(1)'), Buffer.from('<html><body>x</body></html>'), Buffer.from([0, 1, 2, 3, 255])]) {
      const res = await upload(admin, bad).expect(400);
      expect(res.body.error.code).toBe('ICON_TYPE');
    }
    expect(await prisma.customIcon.count()).toBe(0);
  });

  it('rejects damaged files (A4)', async () => {
    const admin = await adminAgent();
    const good = png();
    const badCrc = Buffer.from(good);
    badCrc[good.length - 20] ^= 0xff; // inside IDAT
    const truncated = good.subarray(0, good.length - 10);
    const trailing = Buffer.concat([good, Buffer.from('<script>')]);
    const webpWrongSize = webp();
    webpWrongSize.writeUInt32LE(9999, 4);
    for (const bad of [badCrc, truncated, trailing, webpWrongSize, Buffer.from('<svg><g></svg>'), Buffer.from('<svg viewBox="0 0 24 24"><path d="M0 0"')]) {
      const res = await upload(admin, bad).expect(400);
      expect(['ICON_CORRUPT', 'ICON_TYPE']).toContain(res.body.error.code);
    }
    const empty = await admin.post('/api/admin/icons').send({ nameAr: 'a', nameEn: 'b', data: '' }).expect(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('enforces the size and dimension limits (A5)', async () => {
    const admin = await adminAgent();
    expect((await upload(admin, png(8, 8)).expect(400)).body.error.code).toBe('ICON_DIMENSIONS');
    expect((await upload(admin, png(2000, 16)).expect(400)).body.error.code).toMatch(/ICON_DIMENSIONS|ICON_TOO_LARGE/);
    expect((await upload(admin, webp(4096, 4096)).expect(400)).body.error.code).toBe('ICON_DIMENSIONS');
    const thin = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 10"><rect width="400" height="10"/></svg>';
    expect((await upload(admin, thin).expect(400)).body.error.code).toBe('ICON_DIMENSIONS');
    // Over the byte limit: refused by the schema (base64 length) or the parser, never stored.
    const big = Buffer.concat([png(), Buffer.alloc(ICON_MAX_BYTES)]);
    const res = await upload(admin, big);
    expect([400, 413]).toContain(res.status);
    expect(() => validateIcon(big)).toThrow(/at most/);
    expect(await prisma.customIcon.count()).toBe(0);
  });

  it('validates names and refuses the same image twice (A6)', async () => {
    const admin = await adminAgent();
    await upload(admin, png(), { nameAr: '' }).expect(400);
    await upload(admin, png(), { nameEn: '   ' }).expect(400);
    await upload(admin, png(), { nameEn: 'x'.repeat(41) }).expect(400);
    await upload(admin, png(), { nameEn: '<b>x</b>' }).expect(400);
    await admin.post('/api/admin/icons').send({ nameAr: 'a', nameEn: 'b', data: png().toString('base64'), url: 'https://x' }).expect(400);
    const first = await upload(admin, png()).expect(201);
    const again = await upload(admin, png(), { nameEn: 'Other' }).expect(409);
    expect(again.body.error.code).toBe('ICON_EXISTS');
    expect(again.body.error.details.icon.id).toBe(first.body.icon.id);
  });
});

describe('custom icons: SVG sanitizing (A7)', () => {
  it('removes scripts, event handlers, foreignObject, styles and outside references', () => {
    const evil = `<?xml version="1.0"?>
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" onload="alert(1)">
        <script>alert(1)</script>
        <style>@import url(https://evil.example/x.css);</style>
        <foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>
        <image href="https://evil.example/p.png" width="5" height="5"/>
        <a href="javascript:alert(1)"><rect width="5" height="5"/></a>
        <use xlink:href="https://evil.example/s.svg#x"/>
        <path d="M2 2h20v20H2z" fill="url(https://evil.example/#g)" onclick="x()" style="fill:red"/>
        <circle cx="12" cy="12" r="5" fill="url(#ok)"/>
        <defs><linearGradient id="ok"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
        <animate attributeName="href" to="javascript:alert(1)"/>
      </svg>`;
    const { svg } = sanitizeSvg(evil);
    expect(svg).not.toMatch(/script|onload|onclick|foreignObject|<image|<a[\s>]|evil\.example|javascript|@import|style=|<style|animate/i);
    expect(svg).toContain('<circle');
    expect(svg).toContain('url(#ok)');
    expect(svg).toContain('<linearGradient id="ok"');
  });

  it('refuses DOCTYPE/entities (XXE, billion laughs) and SVGs that draw nothing', () => {
    const xxe = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text>&x;</text></svg>';
    expect(() => validateIcon(Buffer.from(xxe))).toThrow();
    const laughs = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>&lol9;</title><rect width="5" height="5"/></svg>';
    expect(() => validateIcon(Buffer.from(laughs))).toThrow(/entity/);
    expect(() => validateIcon(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>x</script></svg>'))).toThrow();
  });

  it('stores the cleaned SVG, not the uploaded markup', async () => {
    const admin = await adminAgent();
    const dirty = SVG.replace('<circle', '<script>alert(1)</script><circle onclick="x()"');
    const { body } = await upload(admin, dirty).expect(201);
    const img = await admin.get(`/api/icons/${body.icon.id}/image`).buffer(true).parse((res, cb) => {
      let s = '';
      res.on('data', (c: Buffer) => (s += c.toString('utf8')));
      res.on('end', () => cb(null, s));
    });
    expect(img.headers['content-type']).toBe('image/svg+xml');
    expect(img.body).toContain('<circle');
    expect(img.body).not.toMatch(/script|onclick/);
  });
});

describe('custom icons: use on exercises', () => {
  it('an exercise can use a custom icon; users see the key; unknown custom icons are refused (A9)', async () => {
    const admin = await adminAgent();
    const { body } = await upload(admin, png()).expect(201);
    const ex = await createExercise(admin, { name: 'Run', dailyTarget: 10, icon: body.icon.key });
    expect((ex as unknown as { icon: string }).icon).toBe(body.icon.key);
    await admin.post('/api/admin/exercises').send({ name: 'Bad', dailyTarget: 10, icon: 'custom:abcdefgh12345' }).expect(400);
    await admin.post('/api/admin/exercises').send({ name: 'Bad2', dailyTarget: 10, icon: '../../etc/passwd' }).expect(400);
    await admin.post('/api/admin/exercises').send({ name: 'Bad3', dailyTarget: 10, icon: 'https://evil.example/i.png' }).expect(400);
    // Editing to a custom icon and back to a built-in one.
    const other = await createExercise(admin, { name: 'Walk', dailyTarget: 5 });
    await admin.patch(`/api/admin/exercises/${other.id}`).send({ icon: body.icon.key }).expect(200);
    await admin.patch(`/api/admin/exercises/${other.id}`).send({ icon: 'custom:nope12345678' }).expect(400);

    const alice = await userAgent('alice');
    const dash = (await alice.agent.get('/api/dashboard').expect(200)).body;
    expect(dash.exercises.map((e: { icon: string }) => e.icon)).toEqual([body.icon.key, body.icon.key]);
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    expect(boot.exercises.every((e: { icon: string }) => e.icon === body.icon.key)).toBe(true);
  });

  it('an icon in use cannot be deleted without a replacement; the exercise is never deleted (A10)', async () => {
    const admin = await adminAgent();
    const a = (await upload(admin, png(), { nameEn: 'A' }).expect(201)).body.icon;
    const b = (await upload(admin, png(40, 40), { nameEn: 'B' }).expect(201)).body.icon;
    const ex = await createExercise(admin, { name: 'Run', dailyTarget: 10, icon: a.key });
    const archived = await createExercise(admin, { name: 'Old', dailyTarget: 10, icon: a.key });
    await admin.patch(`/api/admin/exercises/${archived.id}`).send({ status: 'ARCHIVED' }).expect(200);

    const blocked = await admin.delete(`/api/admin/icons/${a.id}`).expect(409);
    expect(blocked.body.error.code).toBe('ICON_IN_USE');
    expect(blocked.body.error.details.exercises.map((e: { name: string }) => e.name).sort()).toEqual(['Old', 'Run']);
    expect(await prisma.customIcon.count()).toBe(2);

    await admin.delete(`/api/admin/icons/${a.id}?replaceWith=${a.key}`).expect(400);
    await admin.delete(`/api/admin/icons/${a.id}?replaceWith=custom:missing1234567`).expect(400);
    const done = await admin.delete(`/api/admin/icons/${a.id}?replaceWith=${encodeURIComponent(b.key)}`).expect(200);
    expect(done.body).toMatchObject({ deleted: a.id, replaced: 2 });
    const rows = await prisma.exercise.findMany({ where: { id: { in: [ex.id, archived.id] } }, select: { icon: true } });
    expect(rows).toEqual([{ icon: b.key }, { icon: b.key }]);

    // Replacing with a built-in icon works too; an unused icon is deleted directly.
    await admin.delete(`/api/admin/icons/${b.id}?replaceWith=dumbbell`).expect(200);
    expect(await prisma.exercise.count()).toBe(2);
    const c = (await upload(admin, png(64, 64)).expect(201)).body.icon;
    await admin.delete(`/api/admin/icons/${c.id}`).expect(200);
    await admin.delete(`/api/admin/icons/${c.id}`).expect(404);
    expect(await prisma.customIcon.count()).toBe(0);
  });

  it('the icon change reaches offline devices through the change feed', async () => {
    const admin = await adminAgent();
    const a = (await upload(admin, png()).expect(201)).body.icon;
    const ex = await createExercise(admin, { name: 'Run', dailyTarget: 10, icon: a.key });
    const alice = await userAgent('alice');
    const boot = (await alice.agent.get('/api/sync/bootstrap').expect(200)).body;
    await admin.delete(`/api/admin/icons/${a.id}?replaceWith=timer`).expect(200);
    const pull = (await alice.agent.get(`/api/sync/pull?cursor=${boot.cursor}`).expect(200)).body;
    expect(pull.exercises.find((e: { id: string }) => e.id === ex.id).icon).toBe('timer');
  });
});
