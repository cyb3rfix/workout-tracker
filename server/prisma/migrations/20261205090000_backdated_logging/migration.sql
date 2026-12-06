-- Backdated workout logging. Additive only: no existing row is changed or removed.

-- Every existing log was entered on its own workout day (past days could not be logged before), so NORMAL is exact.
ALTER TABLE "RepLog" ADD COLUMN "entryType" TEXT NOT NULL DEFAULT 'NORMAL' CHECK ("entryType" IN ('NORMAL', 'BACKDATED'));

-- CreateTable
CREATE TABLE "ExerciseStatusHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "exerciseId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "changedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExerciseStatusHistory_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("status" IN ('ACTIVE', 'INACTIVE', 'ARCHIVED'))
);

-- CreateIndex
CREATE INDEX "ExerciseStatusHistory_exerciseId_changedAt_idx" ON "ExerciseStatusHistory"("exerciseId", "changedAt");

-- Backfill from what the Exercise rows record. Status changes were not tracked before, so:
--  * an exercise is taken to have been ACTIVE from publication (the default status) ...
INSERT INTO "ExerciseStatusHistory" ("id", "exerciseId", "status", "changedAt")
SELECT 'bf0_' || "id", "id", 'ACTIVE', "publishedAt" FROM "Exercise"
WHERE "status" = 'ACTIVE' OR COALESCE("deletedAt", "updatedAt") > "publishedAt";
--  * ... until its last update (or deletion) if it is not active now. One never edited since publication
--    keeps its current status from the start.
INSERT INTO "ExerciseStatusHistory" ("id", "exerciseId", "status", "changedAt")
SELECT 'bf1_' || "id", "id", "status", COALESCE("deletedAt", "updatedAt") FROM "Exercise"
WHERE "status" <> 'ACTIVE';
