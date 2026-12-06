import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js';
import { asyncHandler, parse } from '../lib/http.js';
import { ICON_MAX_BYTES, IconError, validateIcon } from '../lib/images.js';
import { iconKeySchema, idSchema } from '../lib/validation.js';
import { requireAuth } from '../middleware/auth.js';
import { recordChange } from '../services/changes.js';

/*
 * Custom exercise icons. Admins add them (validated, stored in the database) and can delete unused ones;
 * every signed-in account can list them and load their images, because users see them on their exercises.
 * Images are served from the database by id: no file name or path ever reaches the client.
 */

export const ICONS_MAX = 60;
export const iconKey = (id: string) => `custom:${id}`;

const iconSelect = { id: true, nameAr: true, nameEn: true, mimeType: true, width: true, height: true, size: true, createdAt: true } as const;
type IconRow = Prisma.CustomIconGetPayload<{ select: typeof iconSelect }>;
const iconDTO = (i: IconRow) => ({ ...i, key: iconKey(i.id), createdAt: i.createdAt.toISOString() });

/** Read access for every signed-in account (mounted at /api/icons). */
export const iconsRouter = Router();
iconsRouter.use(requireAuth);

iconsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const icons = await prisma.customIcon.findMany({ orderBy: { createdAt: 'asc' }, select: iconSelect });
    res.json({ items: icons.map(iconDTO) });
  }),
);

iconsRouter.get(
  '/:id/image',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const icon = await prisma.customIcon.findUnique({ where: { id }, select: { mimeType: true, data: true, sha256: true } });
    if (!icon) throw notFound('Icon not found');
    res.setHeader('Content-Type', icon.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Opened directly, the image still cannot run anything or load anything (and SVG markup is already clean).
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', 'inline; filename="icon"');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    // An icon never changes (a new image is a new icon), so the browser and the service worker keep it.
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('ETag', `"${icon.sha256}"`);
    if (req.headers['if-none-match'] === `"${icon.sha256}"`) return res.status(304).end();
    res.end(Buffer.from(icon.data));
  }),
);

/** Admin-only management (mounted inside the admin router, which already requires the ADMIN role). */
export const iconsAdminRouter = Router();

const nameSchema = (lang: string) =>
  z
    .string({ required_error: `The ${lang} name is required` })
    .trim()
    .min(1, `The ${lang} name is required`)
    .max(40, `The ${lang} name must be at most 40 characters`)
    .refine((v) => !/[<>\u0000-\u001f]/.test(v), `The ${lang} name contains characters that are not allowed`);

// Base64 of at most ICON_MAX_BYTES; the size is checked again on the decoded bytes.
const createIconSchema = z
  .object({
    nameAr: nameSchema('Arabic'),
    nameEn: nameSchema('English'),
    data: z
      .string({ required_error: 'Choose an image file' })
      .max(Math.ceil(ICON_MAX_BYTES / 3) * 4 + 4, `The image must be at most ${ICON_MAX_BYTES / 1024} KB`)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The image data is not valid'),
  })
  .strict();

iconsAdminRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = parse(createIconSchema, req.body);
    let image;
    try {
      image = validateIcon(Buffer.from(body.data, 'base64'));
    } catch (err) {
      if (err instanceof IconError) throw badRequest(err.code, err.message, [{ path: 'file', message: err.message }]);
      throw err;
    }
    if ((await prisma.customIcon.count()) >= ICONS_MAX) throw conflict('ICON_LIMIT', `At most ${ICONS_MAX} custom icons can be added`);
    const duplicate = await prisma.customIcon.findUnique({ where: { sha256: image.sha256 }, select: iconSelect });
    if (duplicate) {
      throw new HttpError(409, 'ICON_EXISTS', 'This image has already been added', { icon: iconDTO(duplicate) });
    }
    const icon = await prisma.customIcon.create({
      data: {
        nameAr: body.nameAr,
        nameEn: body.nameEn,
        mimeType: image.mimeType,
        data: new Uint8Array(image.data),
        width: image.width,
        height: image.height,
        size: image.data.length,
        sha256: image.sha256,
        createdById: req.user!.id,
      },
      select: iconSelect,
    });
    res.status(201).json({ icon: iconDTO(icon) });
  }),
);

const deleteIconQuery = z.object({ replaceWith: iconKeySchema.optional() }).strict();

/**
 * Deletes an icon. While exercises use it (archived and deleted ones included, since users' history shows them)
 * it is refused with the list of those exercises, unless `replaceWith` names another icon: then those exercises
 * switch to it first, in the same transaction. Exercises themselves are never deleted here.
 */
iconsAdminRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { replaceWith } = parse(deleteIconQuery, req.query);
    const key = iconKey(id);
    if (replaceWith === key) throw badRequest('VALIDATION_ERROR', 'Choose a different icon as the replacement');
    const result = await prisma.$transaction(async (tx) => {
      const icon = await tx.customIcon.findUnique({ where: { id }, select: { id: true } });
      if (!icon) throw notFound('Icon not found');
      const users = await tx.exercise.findMany({ where: { icon: key }, select: { id: true, name: true, deletedAt: true } });
      if (users.length && !replaceWith) {
        throw new HttpError(409, 'ICON_IN_USE', 'This icon is used by exercises. Choose a replacement icon first.', {
          exercises: users.map((e) => ({ id: e.id, name: e.name, deleted: !!e.deletedAt })),
        });
      }
      if (users.length && replaceWith) {
        if (replaceWith.startsWith('custom:')) {
          const other = await tx.customIcon.findUnique({ where: { id: replaceWith.slice('custom:'.length) }, select: { id: true } });
          if (!other) throw badRequest('VALIDATION_ERROR', 'The replacement icon does not exist');
        }
        await tx.exercise.updateMany({ where: { icon: key }, data: { icon: replaceWith } });
        for (const e of users) await recordChange(tx, null, 'EXERCISE', e.id);
      }
      await tx.customIcon.delete({ where: { id } });
      return { replaced: users.length };
    });
    res.json({ deleted: id, ...result });
  }),
);
