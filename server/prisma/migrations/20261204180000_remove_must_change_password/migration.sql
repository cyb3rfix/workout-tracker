-- Forced password changes are gone: users sign in with whatever password they chose
-- and reach their account directly. Every other column and row is kept as is.
ALTER TABLE "User" DROP COLUMN "mustChangePassword";
