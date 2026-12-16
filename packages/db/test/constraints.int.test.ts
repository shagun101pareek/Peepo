import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { integrationEnv } from '@peepo/testkit';
import { Prisma, createPrismaClient } from '../src/index.ts';

/**
 * The pipeline's exactly-once guarantees rest on database constraints, not on Redis job ids
 * (ARCHITECTURE.md §17). These tests prove the migrated schema enforces them.
 */
const { databaseUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 2 });

beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
});
afterAll(() => db.$disconnect());

async function userWithMailbox() {
  const user = await db.user.create({
    data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
  });
  const mailbox = await db.mailboxConnection.create({
    data: { userId: user.id, emailAddress: `m-${randomUUID()}@test.invalid` },
  });
  return { user, mailbox };
}

function expectUniqueViolation(promise: Promise<unknown>) {
  return expect(promise).rejects.toSatisfy(
    (e) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002',
  );
}

describe('idempotency constraints', () => {
  it('stores a provider message at most once per mailbox', async () => {
    const { user, mailbox } = await userWithMailbox();
    const row = {
      userId: user.id,
      mailboxId: mailbox.id,
      providerMessageId: 'm1',
      providerThreadId: 't1',
    };
    await db.emailMessage.create({ data: row });
    await expectUniqueViolation(db.emailMessage.create({ data: row }));
    // The insert-if-absent form the sync job uses is a no-op the second time.
    const again = await db.emailMessage.createMany({ data: [row], skipDuplicates: true });
    expect(again.count).toBe(0);
  });

  it('attaches an email to at most one application event', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await db.emailMessage.create({
      data: {
        userId: user.id,
        mailboxId: mailbox.id,
        providerMessageId: 'm1',
        providerThreadId: 't1',
      },
    });
    const app = await db.application.create({
      data: { userId: user.id, origin: 'EMAIL', companyName: 'Acme', companyNormalized: 'acme' },
    });
    const event = {
      userId: user.id,
      applicationId: app.id,
      type: 'APPLICATION_RECEIVED' as const,
      source: 'EMAIL' as const,
      occurredAt: new Date(),
      emailMessageId: email.id,
    };
    await db.applicationEvent.create({ data: event });
    await expectUniqueViolation(db.applicationEvent.create({ data: event }));
  });

  it('stores at most one mailbox per provider for a user', async () => {
    const { user } = await userWithMailbox();
    await expectUniqueViolation(
      db.mailboxConnection.create({
        data: { userId: user.id, emailAddress: `other-${randomUUID()}@test.invalid` },
      }),
    );
  });

  it('lets one Gmail address belong to only one account', async () => {
    const a = await userWithMailbox();
    const b = await userWithMailbox();
    await expectUniqueViolation(
      db.mailboxConnection.create({
        data: { userId: b.user.id, emailAddress: a.mailbox.emailAddress },
      }),
    );
  });
});

describe('account deletion', () => {
  it('cascades to every owned row', async () => {
    const { user, mailbox } = await userWithMailbox();
    await db.session.create({
      data: { userId: user.id, tokenHash: randomUUID(), expiresAt: new Date() },
    });
    await db.emailMessage.create({
      data: {
        userId: user.id,
        mailboxId: mailbox.id,
        providerMessageId: 'm1',
        providerThreadId: 't1',
      },
    });
    await db.application.create({
      data: { userId: user.id, origin: 'MANUAL', companyName: 'Acme', companyNormalized: 'acme' },
    });
    await db.user.delete({ where: { id: user.id } });
    const counts = await Promise.all([
      db.session.count(),
      db.mailboxConnection.count(),
      db.emailMessage.count(),
      db.application.count(),
    ]);
    expect(counts).toEqual([0, 0, 0, 0]);
  });
});
