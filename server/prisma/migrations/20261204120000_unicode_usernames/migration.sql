-- Section 21: usernames become free-form Unicode display names.
-- * "username" keeps the name exactly as typed, so the lowercase CHECK is dropped.
-- * "usernameKey" is the normalized comparison key used for uniqueness and sign-in.
-- Existing usernames were limited to [a-z0-9_.-], so their key is the name itself.
-- Every row is copied; no data is lost.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "usernameKey" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'USER',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CHECK ("role" IN ('ADMIN', 'USER')),
    CHECK ("email" = lower("email")),
    CHECK (length("username") BETWEEN 1 AND 256),
    CHECK (length("usernameKey") >= 1)
);
INSERT INTO "new_User" ("id", "username", "usernameKey", "email", "passwordHash", "role", "timezone", "mustChangePassword", "tokenVersion", "createdAt", "updatedAt")
SELECT "id", "username", lower("username"), "email", "passwordHash", "role", "timezone", "mustChangePassword", "tokenVersion", "createdAt", "updatedAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_usernameKey_key" ON "User"("usernameKey");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_role_idx" ON "User"("role");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
