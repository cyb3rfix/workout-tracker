import type { Prisma } from '@prisma/client';

export type ChangeEntity = 'LOG' | 'SESSION' | 'EXERCISE' | 'RESET' | 'USER';

/**
 * Appends to the change feed that offline clients pull from. Always called inside the transaction
 * that makes the change, so a change is visible to clients exactly when it is committed.
 * `userId` null marks a change every user must see (the exercise catalogue).
 */
export async function recordChange(tx: Prisma.TransactionClient, userId: string | null, entityType: ChangeEntity, entityId: string) {
  await tx.syncChange.create({ data: { userId, entityType, entityId } });
}
