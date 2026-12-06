import { z } from 'zod';
import { isValidDay, isValidTimezone } from './dates.js';
import { USERNAME_MAX_CHARS, USERNAME_MAX_LENGTH, usernameProblem } from './username.js';

/** Free-form display name, kept as typed (edges trimmed). See lib/username.ts for the policy. */
export const usernameSchema = z
  .string({ required_error: 'Username is required', invalid_type_error: 'Username must be text' })
  .max(USERNAME_MAX_LENGTH * 4, `Username must be at most ${USERNAME_MAX_CHARS} characters`)
  .trim()
  .superRefine((name, ctx) => {
    const problem = usernameProblem(name);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

export const emailSchema = z.string().trim().toLowerCase().email('Invalid email address').max(254);

/**
 * The user's choice, with no strength rules: any non-empty text up to PASSWORD_MAX characters
 * (`1`, `a`, Arabic letters, symbols and spaces are all fine). The upper bound only stops
 * oversized payloads. Applies to registration, change and admin reset; passwords are always
 * stored as Argon2id hashes and never trimmed.
 */
export const PASSWORD_MIN = 1;
export const PASSWORD_MAX = 128;
export const passwordSchema = z
  .string({ required_error: 'Password is required', invalid_type_error: 'Password must be text' })
  .min(PASSWORD_MIN, 'Password is required')
  .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters`);

export const timezoneSchema = z.string().max(64).refine(isValidTimezone, 'Invalid timezone');

export const daySchema = z.string().refine(isValidDay, 'Invalid date (expected YYYY-MM-DD)');

export const idSchema = z.string().min(1).max(64);

export const repsSchema = z
  .number({ invalid_type_error: 'Reps must be a number', required_error: 'Reps are required' })
  .int('Reps must be a whole number')
  .positive('Reps must be greater than zero')
  .max(10_000, 'Reps must be at most 10,000 per entry');
export const noteSchema = z.string().trim().max(280, 'Note must be at most 280 characters').nullable().optional();

/** Stable icon keys stored in Exercise.icon. Only ever add: existing exercises keep their key. Must match the client. */
export const EXERCISE_ICONS = [
  // original set
  'dumbbell',
  'arm',
  'legs',
  'core',
  'pullup',
  'run',
  'jump',
  'stretch',
  'heart',
  'flame',
  'timer',
  'bike',
  // home exercises
  'push-up',
  'squat',
  'plank',
  'sit-up',
  'lunge',
  'jumping-jack',
  'burpee',
  'burpee-mix',
  'dip',
  'crunch',
  'leg-raise',
  'mountain-climber',
  'high-knees',
  'calf-raise',
  'glute-bridge',
  'wall-sit',
  'bicycle-crunch',
  'jump-rope',
] as const;

export const EXERCISE_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GOAL_TYPES = ['REPS', 'DURATION'] as const;
/** Duration goals and stored sessions: whole seconds, 1 s to 24 h. */
export const SECONDS_MAX = 86_400;
export const secondsSchema = z
  .number({ invalid_type_error: 'Duration must be a number', required_error: 'Duration is required' })
  .int('Duration must be a whole number of seconds')
  .positive('Duration must be greater than zero')
  .max(SECONDS_MAX, 'Duration must be at most 24 hours');

/** Custom icons are referenced as "custom:<CustomIcon.id>". */
export const CUSTOM_ICON_RE = /^custom:[a-z0-9]{8,40}$/;
export const iconKeySchema = z
  .string()
  .max(48)
  .refine((v) => (EXERCISE_ICONS as readonly string[]).includes(v) || CUSTOM_ICON_RE.test(v), 'Unknown icon');

const isoInstant = z
  .string()
  .max(40)
  .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) && !Number.isNaN(Date.parse(v)), 'Invalid time');

/** A finished timed session (REST and offline sync). The owner always comes from the session cookie. */
export const sessionPayloadSchema = z
  .object({
    exerciseId: idSchema,
    date: daySchema,
    targetSeconds: secondsSchema,
    durationSeconds: secondsSchema,
    startedAt: isoInstant,
    completedAt: isoInstant,
  })
  .strict();
