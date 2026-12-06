-- Hand-added CHECK constraints enforce invariants at the database level.
-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'USER',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CHECK ("role" IN ('ADMIN', 'USER')),
    CHECK ("username" = lower("username")),
    CHECK ("email" = lower("email"))
);

-- CreateTable
CREATE TABLE "Exercise" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT NOT NULL DEFAULT 'dumbbell',
    "dailyTarget" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "availableFrom" TEXT NOT NULL,
    "publishedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME,
    "createdById" TEXT,
    CONSTRAINT "Exercise_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CHECK ("dailyTarget" > 0),
    CHECK ("status" IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
    CHECK (length("availableFrom") = 10)
);

-- CreateTable
CREATE TABLE "ExerciseTargetHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "exerciseId" TEXT NOT NULL,
    "dailyTarget" INTEGER NOT NULL,
    "changedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExerciseTargetHistory_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("dailyTarget" > 0)
);

-- CreateTable
CREATE TABLE "DailyExerciseTarget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "exerciseId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "target" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DailyExerciseTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DailyExerciseTarget_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("target" > 0),
    CHECK (length("date") = 10)
);

-- CreateTable
CREATE TABLE "RepLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "exerciseId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "reps" INTEGER NOT NULL,
    "note" TEXT,
    "clientRequestId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RepLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RepLog_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("reps" > 0),
    CHECK (length("date") = 10)
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");

-- CreateIndex
CREATE INDEX "Exercise_status_deletedAt_idx" ON "Exercise"("status", "deletedAt");

-- CreateIndex
CREATE INDEX "ExerciseTargetHistory_exerciseId_changedAt_idx" ON "ExerciseTargetHistory"("exerciseId", "changedAt");

-- CreateIndex
CREATE INDEX "DailyExerciseTarget_userId_date_idx" ON "DailyExerciseTarget"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DailyExerciseTarget_userId_exerciseId_date_key" ON "DailyExerciseTarget"("userId", "exerciseId", "date");

-- CreateIndex
CREATE INDEX "RepLog_userId_date_idx" ON "RepLog"("userId", "date");

-- CreateIndex
CREATE INDEX "RepLog_userId_exerciseId_date_idx" ON "RepLog"("userId", "exerciseId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "RepLog_userId_clientRequestId_key" ON "RepLog"("userId", "clientRequestId");
