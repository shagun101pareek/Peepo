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
});
