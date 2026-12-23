import { AppError, ErrorCodes } from '@/lib/api/errors';
import { db } from '@/lib/db';
import type { CreditType, Prisma } from '@/generated/prisma/client';

type Tx = Prisma.TransactionClient;

export async function getBalances(userId: string): Promise<Record<CreditType, number>> {
  const rows = await db.creditBalance.findMany({ where: { userId } });
  const balances: Record<CreditType, number> = { NOTE: 0, BOOST: 0, REVEAL: 0 };
  for (const row of rows) balances[row.type] = row.balance;
  return balances;
}

/**
 * Adds credits. The idempotency key is the ledger's unique constraint, so a
 * webhook Stripe delivers twice (or a client that retries) credits once.
 * Returns false when the key had already been applied.
 */
export async function grantCredits(
  userId: string,
  type: CreditType,
  quantity: number,
  reason: string,
  idempotencyKey: string,
): Promise<boolean> {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Quantity must be a positive integer', 422);
  }

  return db.$transaction(async (tx) => {
    const { count } = await tx.creditLedger.createMany({
      data: [{ userId, type, delta: quantity, reason, idempotencyKey }],
      skipDuplicates: true,
    });
    if (count === 0) return false;

    await tx.creditBalance.upsert({
      where: { userId_type: { userId, type } },
      create: { userId, type, balance: quantity },
      update: { balance: { increment: quantity } },
    });
    return true;
  });
}

/**
 * Spends credits and runs `effect` in the same transaction, so a spend never
 * happens without its effect or the reverse. A repeated idempotency key returns
 * false without charging or running the effect again; too few credits throws 402
 * and leaves nothing behind.
 */
export async function spendCredits(
  userId: string,
  type: CreditType,
  idempotencyKey: string,
  options: { reason: string; quantity?: number },
  effect?: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  const quantity = options.quantity ?? 1;

  return db.$transaction(async (tx) => {
    const { count: fresh } = await tx.creditLedger.createMany({
      data: [{ userId, type, delta: -quantity, reason: options.reason, idempotencyKey }],
      skipDuplicates: true,
    });
    if (fresh === 0) return false;

    // The balance check and the decrement are one statement, so two concurrent
    // spends cannot both pass a stale read.
    const { count } = await tx.creditBalance.updateMany({
      where: { userId, type, balance: { gte: quantity } },
      data: { balance: { decrement: quantity } },
    });
    if (count === 0) {
      throw new AppError(ErrorCodes.PAYMENT_REQUIRED, `Not enough ${type.toLowerCase()} credits`, 402);
    }

    await effect?.(tx);
    return true;
  });
}

/**
 * Removes up to `quantity` credits after a refund. Never drives the balance
 * below zero: credits already spent stay spent, and the ledger records what
 * was actually taken back.
 */
export async function clawbackCredits(
  userId: string,
  type: CreditType,
  quantity: number,
  reason: string,
  idempotencyKey: string,
): Promise<boolean> {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Quantity must be a positive integer', 422);
  }

  return db.$transaction(async (tx) => {
    const existing = await tx.creditLedger.findUnique({ where: { idempotencyKey } });
    if (existing) return false;

    const row = await tx.creditBalance.findUnique({
      where: { userId_type: { userId, type } },
    });
    const take = Math.min(quantity, row?.balance ?? 0);

    const { count } = await tx.creditLedger.createMany({
      data: [{ userId, type, delta: -take, reason, idempotencyKey }],
      skipDuplicates: true,
    });
    if (count === 0) return false;

    if (take > 0) {
      await tx.creditBalance.updateMany({
        where: { userId, type, balance: { gte: take } },
        data: { balance: { decrement: take } },
      });
    }
    return true;
  });
}
