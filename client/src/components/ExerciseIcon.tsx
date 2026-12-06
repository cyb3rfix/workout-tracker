import {
  Activity,
  BicepsFlexed,
  Bike,
  Dumbbell,
  Flame,
  Footprints,
  Heart,
  PersonStanding,
  Shuffle,
  StretchHorizontal,
  Timer,
  Zap,
  type LucideProps,
} from 'lucide-react';
import { useState, type ComponentType } from 'react';
import type { MessageKey } from '../i18n/messages';
import { GLYPHS, type Glyph } from './exerciseGlyphs';
import { cx } from './ui';

type IconComponent = ComponentType<{ className?: string }>;

/** Renders one of the custom pictograms with lucide's stroke settings. */
function glyph({ head, d }: Glyph): IconComponent {
  return function ExerciseGlyph({ className }: LucideProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden
        focusable="false"
      >
        {head && <circle cx={head[0]} cy={head[1]} r={1.5} fill="currentColor" />}
        <path d={d} />
      </svg>
    );
  };
}

/**
 * Every icon an exercise can have. The key is what is stored in `Exercise.icon`: stable, never renamed or reused
 * (older keys stay so existing exercises keep their look). Must match EXERCISE_ICONS on the server.
 */
export const EXERCISE_ICONS = {
  // Upper body
  'push-up': glyph(GLYPHS['push-up']),
  pullup: glyph(GLYPHS.pullup),
  dip: glyph(GLYPHS.dip),
  arm: BicepsFlexed,
  // Lower body
  squat: glyph(GLYPHS.squat),
  lunge: glyph(GLYPHS.lunge),
  'wall-sit': glyph(GLYPHS['wall-sit']),
  'calf-raise': glyph(GLYPHS['calf-raise']),
  'glute-bridge': glyph(GLYPHS['glute-bridge']),
  legs: Footprints,
  // Core
  plank: glyph(GLYPHS.plank),
  'sit-up': glyph(GLYPHS['sit-up']),
  crunch: glyph(GLYPHS.crunch),
  'bicycle-crunch': glyph(GLYPHS['bicycle-crunch']),
  'leg-raise': glyph(GLYPHS['leg-raise']),
  core: Activity,
  // Cardio & full body
  'jumping-jack': glyph(GLYPHS['jumping-jack']),
  burpee: glyph(GLYPHS.burpee),
  'burpee-mix': Shuffle,
  'mountain-climber': glyph(GLYPHS['mountain-climber']),
  'high-knees': glyph(GLYPHS['high-knees']),
  'jump-rope': glyph(GLYPHS['jump-rope']),
  run: PersonStanding,
  jump: Zap,
  bike: Bike,
  // General
  dumbbell: Dumbbell,
  stretch: StretchHorizontal,
  heart: Heart,
  flame: Flame,
  timer: Timer,
} satisfies Record<string, IconComponent>;

export type ExerciseIconKey = keyof typeof EXERCISE_ICONS;
export const DEFAULT_EXERCISE_ICON: ExerciseIconKey = 'dumbbell';

/** The picker's sections, in display order. Every key appears exactly once. */
export const EXERCISE_ICON_GROUPS: { label: MessageKey; keys: ExerciseIconKey[] }[] = [
  { label: 'icon.group.upper', keys: ['push-up', 'pullup', 'dip', 'arm'] },
  { label: 'icon.group.lower', keys: ['squat', 'lunge', 'wall-sit', 'calf-raise', 'glute-bridge', 'legs'] },
  { label: 'icon.group.core', keys: ['plank', 'sit-up', 'crunch', 'bicycle-crunch', 'leg-raise', 'core'] },
  {
    label: 'icon.group.cardio',
    keys: ['jumping-jack', 'burpee', 'burpee-mix', 'mountain-climber', 'high-knees', 'jump-rope', 'run', 'jump', 'bike'],
  },
  { label: 'icon.group.general', keys: ['dumbbell', 'stretch', 'heart', 'flame', 'timer'] },
];

export const isExerciseIconKey = (icon: string | null | undefined): icon is ExerciseIconKey =>
  !!icon && Object.prototype.hasOwnProperty.call(EXERCISE_ICONS, icon);

/** Accessible name of an icon; unknown or missing keys read as the default. */
export const exerciseIconLabel = (icon: string | null | undefined): MessageKey =>
  `icon.${isExerciseIconKey(icon) ? icon : DEFAULT_EXERCISE_ICON}` as MessageKey;

/** Custom icons an admin uploaded are stored as "custom:<id>" (server: CUSTOM_ICON_RE). */
const CUSTOM_RE = /^custom:([a-z0-9]{8,40})$/;
export const customIconId = (icon: string | null | undefined) => (icon ? (CUSTOM_RE.exec(icon)?.[1] ?? null) : null);
/** Served by the app's own server only, by id; the image is never fetched from anywhere else. */
export const customIconSrc = (id: string) => `/api/icons/${id}/image`;

/**
 * Unknown, missing or future keys (e.g. from a newer server) fall back to the dumbbell instead of failing.
 * A custom icon whose image cannot be loaded (deleted, offline and not cached yet, damaged) does too.
 */
export function ExerciseIcon({
  icon,
  className,
  size = 'md',
  solid = false,
}: {
  icon: string | null | undefined;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Filled accent tile, e.g. the selected icon in the picker. */
  solid?: boolean;
}) {
  const customId = customIconId(icon);
  const [failed, setFailed] = useState<string | null>(null);
  const key = isExerciseIconKey(icon) ? icon : DEFAULT_EXERCISE_ICON;
  const Icon = EXERCISE_ICONS[key];
  const inner = size === 'sm' ? 'size-[18px]' : size === 'lg' ? 'size-8' : 'size-6';
  const showCustom = customId && failed !== customId;
  return (
    <span
      aria-hidden
      data-icon={showCustom ? 'custom' : key}
      className={cx(
        'inline-flex shrink-0 items-center justify-center',
        // Neutral round tile: the icon identifies the exercise; --primary is kept for actions and progress.
        solid ? 'bg-primary text-on-primary' : 'bg-surface-2 text-ink-2',
        size === 'sm' ? 'size-8 rounded-full' : size === 'lg' ? 'size-14 rounded-[18px]' : 'size-11 rounded-full',
        className,
      )}
    >
      {showCustom ? (
        // An <img> never runs scripts inside an SVG, and the server cleaned it as well.
        <img
          src={customIconSrc(customId)}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={cx(inner, 'object-contain')}
          onError={() => setFailed(customId)}
        />
      ) : (
        <Icon className={inner} />
      )}
    </span>
  );
}
