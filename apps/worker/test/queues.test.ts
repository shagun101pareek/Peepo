import { Job, Queue, UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_JOB_OPTIONS, QUEUES, parsePayload } from '../src/queues.ts';

// Jobs built in memory (no Redis): the Queue connects lazily and is never used to send commands.
const queue = new Queue('unit', { connection: { lazyConnect: true } });
const job = (data: unknown, name = 'x') => new Job(queue, name, data);

describe('parsePayload', () => {
  it('returns the parsed payload when valid', () => {
    expect(parsePayload(QUEUES.cleanup.payload, job({}))).toEqual({});
  });

  it('fails permanently, naming fields but not values', () => {
    const schema = z.object({ mailboxId: z.uuid() }).strict();
    let error: unknown;
    try {
      parsePayload(schema, job({ mailboxId: 'secret-not-a-uuid', extra: 'x' }, 'sync'));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain('invalid payload for job sync');
    expect((error as Error).message).toContain('mailboxId');
    expect((error as Error).message).not.toContain('secret-not-a-uuid');
  });

  it('rejects unexpected fields in the cleanup payload', () => {
    expect(() => parsePayload(QUEUES.cleanup.payload, job({ userId: 'u' }))).toThrow(
      UnrecoverableError,
    );
  });
});

describe('queue registry', () => {
  it('keeps job history bounded, because Redis runs with noeviction', () => {
    expect(DEFAULT_JOB_OPTIONS.removeOnComplete).toMatchObject({ count: expect.any(Number) });
    expect(DEFAULT_JOB_OPTIONS.removeOnFail).toMatchObject({ count: expect.any(Number) });
  });

  it('schedules cleanup daily in UTC', () => {
    expect(QUEUES.cleanup.schedule).toEqual({
      id: 'cleanup-daily',
      pattern: '0 3 * * *',
      tz: 'UTC',
    });
  });

  it('validates backfill and email-process payloads', () => {
    const mailboxId = '018f1a2b-3c4d-7e8f-9a0b-1c2d3e4f5a6b';
    expect(
      parsePayload(
        QUEUES.mailboxBackfill.payload,
        job({ mailboxId, pass: 'A' }, 'mailbox-backfill'),
      ),
    ).toEqual({ mailboxId, pass: 'A' });
    expect(
      parsePayload(
        QUEUES.emailProcess.payload,
        job({ emailMessageId: mailboxId }, 'email-process'),
      ),
    ).toEqual({ emailMessageId: mailboxId });
    expect(() =>
      parsePayload(
        QUEUES.mailboxBackfill.payload,
        job({ mailboxId, pass: 'C' }, 'mailbox-backfill'),
      ),
    ).toThrow(UnrecoverableError);
  });

  it('uses BullMQ-safe job ids without colons', async () => {
    const { backfillJobId, emailProcessJobId } = await import('@peepo/core');
    const mailboxId = '018f1a2b-3c4d-7e8f-9a0b-1c2d3e4f5a6b';
    expect(backfillJobId(mailboxId, 'A')).toBe(`backfill-${mailboxId}-A`);
    expect(emailProcessJobId(mailboxId)).toBe(`email-${mailboxId}`);
    expect(backfillJobId(mailboxId, 'B')).not.toContain(':');
    expect(emailProcessJobId(mailboxId)).not.toContain(':');
  });

  it('validates mailbox-sync payloads and uses a colon-free job id', async () => {
    const { mailboxSyncJobId, SYNC_JOB_OPTIONS } = await import('@peepo/core');
    const mailboxId = '018f1a2b-3c4d-7e8f-9a0b-1c2d3e4f5a6b';
    expect(parsePayload(QUEUES.mailboxSync.payload, job({ mailboxId }, 'mailbox-sync'))).toEqual({
      mailboxId,
    });
    expect(mailboxSyncJobId(mailboxId)).toBe(`sync-${mailboxId}`);
    expect(mailboxSyncJobId(mailboxId)).not.toContain(':');
    expect(SYNC_JOB_OPTIONS.removeOnComplete).toBe(true);
    expect(SYNC_JOB_OPTIONS.removeOnFail).toBe(true);
  });
});
