import type { EntrySplit, GoalProgress, GoalTotals } from '../lib/progress';

export type { EntrySplit, GoalProgress, GoalTotals };

export type Role = 'ADMIN' | 'USER';

export interface User {
  id: string;
  username: string;
  email: string;
  role: Role;
  timezone: string;
  createdAt: string;
}

export type ExerciseStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';

/** How an exercise's daily goal is counted. Repetitions and seconds are never added together. */
export type GoalType = 'REPS' | 'DURATION';

/** Set on data read from this device: the entry has changes the server has not confirmed yet. */
interface SyncFlags {
  pending?: boolean;
  conflict?: boolean;
}

export interface RepLog extends SyncFlags {
  id: string;
  reps: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  /** Dashboard: how this entry divides between the day's goal and extra reps. */
  split?: EntrySplit;
}

export interface TimedSession extends SyncFlags {
  id: string;
  exerciseId: string;
  date: string;
  targetSeconds: number;
  durationSeconds: number;
  extraSeconds: number;
  goalAchieved: boolean;
  startedAt: string;
  completedAt: string;
  entryType: EntryType;
  createdAt: string;
  /** How this session divides between the day's goal and extra time (dashboard and history lists). */
  split?: EntrySplit | null;
}

export interface DashboardExercise {
  id: string;
  name: string;
  description: string | null;
  icon: string;
  goalType: GoalType;
  dailyTarget: number;
  /** DURATION only: the goal in seconds, the longest session today, the time done today and today's sessions. */
  targetSeconds?: number | null;
  bestSeconds?: number;
  secondsDone?: number;
  sessions?: TimedSession[];
  completed: number;
  remaining: number;
  progress: number;
  status: 'COMPLETED' | 'IN_PROGRESS' | 'NOT_STARTED';
  /** Today's goal of this exercise alone, in its own unit (reps or seconds): required, actual, counted, extra... */
  goal: GoalProgress;
  logs: RepLog[];
}

export type EntryType = 'NORMAL' | 'BACKDATED';

/** One rep log as listed in the profile, on its workout day. */
export interface LogEntry extends SyncFlags {
  id: string;
  date: string;
  exerciseId: string;
  exerciseName: string;
  icon: string;
  reps: number;
  note: string | null;
  entryType: EntryType;
  createdAt: string;
  updatedAt: string;
  /** How this entry divides between its day's goal and extra reps; null when that day has no target. */
  split?: EntrySplit | null;
}

/** Exercises that could be logged on a given day, with the target in force then. */
export interface ExercisesOnDay {
  date: string;
  from: string;
  to: string;
  exercises: { id: string; name: string; icon: string; dailyTarget: number; goalTypes?: GoalType[] }[];
}

export interface Dashboard {
  date: string;
  /** First day a previous workout can be logged for (the account's creation day). */
  loggableFrom: string;
  exercises: DashboardExercise[];
  summary: {
    exercises: number;
    completedExercises: number;
    repsToday: number;
    secondsToday?: number;
    overallProgress: number;
    /** Day totals, one unit each, added up from every exercise's own goal (never mixed). */
    reps: GoalTotals;
    time: GoalTotals;
  };
}

export interface Summary {
  today: string;
  accountCreatedAt: string;
  totalReps: number;
  totalLogs: number;
  exercisesPracticed: number;
  activeDays: number;
  calendarDays: number;
  firstActiveDay: string | null;
  lastActiveDay: string | null;
  dailyAverage: number;
  activeDayAverage: number;
  goalsCompleted: number;
  currentStreak: number;
  bestStreak: number;
  bestDay: { date: string; reps: number } | null;
  todayReps: number;
}

export interface ExerciseStat {
  exerciseId: string;
  name: string;
  icon: string;
  status: ExerciseStatus | 'DELETED';
  currentTarget: number;
  totalReps: number;
  daysPracticed: number;
  averagePerDay: number;
  lastPracticed: string;
  goalsCompleted: number;
  bestDay: number;
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface HistoryItem {
  date: string;
  exerciseId: string;
  exerciseName: string;
  icon: string;
  reps: number;
  logs: number;
  target: number | null;
  completed: boolean;
  /** Reps beyond that day's goal of this exercise. */
  extra?: number;
}

export type Range = '7d' | '30d' | '90d' | '365d' | 'all';

export interface Timeline {
  range: Range;
  from: string;
  to: string;
  exercises: { id: string; name: string }[];
  days: { date: string; total: number; byExercise: Record<string, number> }[];
  totals: { reps: number; activeDays: number; dailyAverage: number; activeDayAverage: number };
}

export interface AdminExercise {
  id: string;
  name: string;
  description: string | null;
  icon: string;
  goalType: GoalType;
  dailyTarget: number;
  targetSeconds: number | null;
  status: ExerciseStatus;
  availableFrom: string;
  publishedAt: string;
  updatedAt: string;
  totalReps: number;
  logCount: number;
  totalSeconds?: number;
  sessionCount?: number;
  targetHistory?: { goalType: GoalType; dailyTarget: number; targetSeconds: number | null; changedAt: string }[];
}

export interface AdminUser {
  id: string;
  username: string;
  email: string;
  role: Role;
  createdAt: string;
  totalReps: number;
  lastActive: string | null;
  activeDays: number;
}

export interface AdminOverview {
  date: string;
  users: number;
  exercises: { active: number; inactive: number; archived: number };
  today: { reps: number; logs: number; activeUsers: number };
  recentUsers: { id: string; username: string; email: string; createdAt: string }[];
}

/** Timed (DURATION) statistics, kept apart from repetitions. */
export interface TimedStats {
  range: Range;
  from: string;
  to: string;
  summary: {
    totalSeconds: number;
    sessions: number;
    goalsAchieved: number;
    averageSeconds: number;
    bestSeconds: number;
    countedSeconds?: number;
    extraSeconds: number;
    extraSessions?: number;
    todaySeconds: number;
  };
  exercises: {
    exerciseId: string;
    name: string;
    icon: string;
    status: ExerciseStatus | 'DELETED';
    currentTargetSeconds: number | null;
    totalSeconds: number;
    sessions: number;
    goalsAchieved: number;
    bestSeconds: number;
    averageSeconds: number;
    countedSeconds?: number;
    extraSeconds: number;
    extraSessions?: number;
    lastPracticed: string;
  }[];
  days: { date: string; seconds: number }[];
  totals: { seconds: number; activeDays: number };
}

export interface SessionEntry extends TimedSession {
  exerciseName: string;
  icon: string;
}

export interface CustomIcon {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  mimeType: string;
  width: number;
  height: number;
  size: number;
  createdAt: string;
}
