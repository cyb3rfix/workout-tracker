-- Timed (duration) workouts and admin-uploaded exercise icons.
-- Purely additive: new columns with defaults and two new tables. No existing row is rewritten or copied
-- (no table rebuild), so every current exercise stays "REPS" with its rep target, and rep logs, target
-- snapshots and history are untouched. The hand-added CHECK constraints of the init migration are kept.

-- Goal type of each exercise. Old exercises read as REPS through the default.
ALTER TABLE "Exercise" ADD COLUMN "goalType" TEXT NOT NULL DEFAULT 'REPS' CHECK ("goalType" IN ('REPS', 'DURATION'));
ALTER TABLE "Exercise" ADD COLUMN "targetSeconds" INTEGER CHECK ("targetSeconds" IS NULL OR "targetSeconds" BETWEEN 1 AND 86400);

-- The goal history records the type too, so changing an exercise's type never reinterprets past days.
ALTER TABLE "ExerciseTargetHistory" ADD COLUMN "goalType" TEXT NOT NULL DEFAULT 'REPS' CHECK ("goalType" IN ('REPS', 'DURATION'));
ALTER TABLE "ExerciseTargetHistory" ADD COLUMN "targetSeconds" INTEGER CHECK ("targetSeconds" IS NULL OR "targetSeconds" BETWEEN 1 AND 86400);

-- One timed session (seconds only; never mixed with reps). The id is a UUID made on the device (idempotent sync).
CREATE TABLE "DurationSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "exerciseId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "targetSeconds" INTEGER NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "extraSeconds" INTEGER NOT NULL,
    "goalAchieved" BOOLEAN NOT NULL,
    "startedAt" DATETIME NOT NULL,
    "completedAt" DATETIME NOT NULL,
    "entryType" TEXT NOT NULL DEFAULT 'NORMAL',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DurationSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DurationSession_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("targetSeconds" BETWEEN 1 AND 86400),
    CHECK ("durationSeconds" BETWEEN 1 AND 86400),
    CHECK ("extraSeconds" >= 0),
    CHECK (length("date") = 10),
    CHECK ("entryType" IN ('NORMAL', 'BACKDATED'))
);
CREATE INDEX "DurationSession_userId_date_idx" ON "DurationSession"("userId", "date");
CREATE INDEX "DurationSession_userId_exerciseId_date_idx" ON "DurationSession"("userId", "exerciseId", "date");

-- Admin-uploaded icon images, stored in the database (no file paths). Validated by the server before insert.
CREATE TABLE "CustomIcon" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BLOB NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    CONSTRAINT "CustomIcon_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CHECK ("mimeType" IN ('image/png', 'image/webp', 'image/svg+xml')),
    CHECK ("size" = length("data") AND "size" > 0)
);
CREATE UNIQUE INDEX "CustomIcon_sha256_key" ON "CustomIcon"("sha256");
