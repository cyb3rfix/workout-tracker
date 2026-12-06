-- Offline-first sync. Purely additive: two new columns with defaults and two new tables.
-- Existing rows are not rewritten or copied (no table rebuild).

-- Reset generation per user (incremented by "reset statistics").
ALTER TABLE "User" ADD COLUMN "dataGeneration" INTEGER NOT NULL DEFAULT 0;

-- Revision of each rep log, for conflict detection between devices.
ALTER TABLE "RepLog" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- Server-ordered change feed.
CREATE TABLE "SyncChange" (
    "seq" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncChange_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SyncChange_userId_seq_idx" ON "SyncChange"("userId", "seq");

-- Idempotency records of processed offline operations.
CREATE TABLE "SyncOperation" (
    "userId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("userId", "operationId"),
    CONSTRAINT "SyncOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
