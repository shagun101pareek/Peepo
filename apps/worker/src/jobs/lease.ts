import type { Db } from '@peepo/db';

export const MAILBOX_LEASE_MS = 2 * 60_000;

/** Per-mailbox listing mutex shared by backfill, live sync and cursor recovery. */
export async function acquireMailboxLease(db: Db, mailboxId: string, now: Date): Promise<boolean> {
  const result = await db.mailboxConnection.updateMany({
    where: {
      id: mailboxId,
      OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }],
    },
    data: {
      syncLeaseUntil: new Date(now.getTime() + MAILBOX_LEASE_MS),
      syncStartedAt: now,
      syncState: 'SYNCING',
    },
  });
  return result.count === 1;
}

export async function refreshMailboxLease(db: Db, mailboxId: string, now: Date): Promise<void> {
  await db.mailboxConnection.update({
    where: { id: mailboxId },
    data: { syncLeaseUntil: new Date(now.getTime() + MAILBOX_LEASE_MS) },
  });
}

export async function releaseMailboxLease(db: Db, mailboxId: string): Promise<void> {
  await db.mailboxConnection
    .update({
      where: { id: mailboxId },
      data: { syncLeaseUntil: null },
    })
    .catch(() => undefined);
}
