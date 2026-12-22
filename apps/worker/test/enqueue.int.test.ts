import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { afterEach, describe, expect, it } from 'vitest';
import { mailboxSyncJobId } from '@peepo/core';
import { integrationEnv, waitFor } from '@peepo/testkit';
import { enqueueStableJob } from '../src/enqueue.ts';

const { redisUrl } = integrationEnv();

describe('enqueueStableJob', () => {
  const queues: Queue[] = [];
  const workers: Worker[] = [];
  const events: QueueEvents[] = [];

  afterEach(async () => {
    await Promise.all(workers.map((w) => w.close()));
    await Promise.all(events.map((e) => e.close()));
    await Promise.all(queues.map((q) => q.obliterate({ force: true }).then(() => q.close())));
    queues.length = 0;
    workers.length = 0;
    events.length = 0;
  });

  it('dedupes an in-flight job and re-adds after a retained failed or completed id', async () => {
    const prefix = `enq-${randomUUID()}`;
    const queue = new Queue('mailbox-sync', { connection: { url: redisUrl }, prefix });
    const queueEvents = new QueueEvents('mailbox-sync', { connection: { url: redisUrl }, prefix });
    queues.push(queue);
    events.push(queueEvents);
    await queueEvents.waitUntilReady();

    const mailboxId = randomUUID();
    const jobId = mailboxSyncJobId(mailboxId);
    const retain = { jobId, attempts: 1, removeOnComplete: false, removeOnFail: false };

    expect(await enqueueStableJob(queue, 'mailbox-sync', { mailboxId }, retain)).toBe('added');
    expect(await enqueueStableJob(queue, 'mailbox-sync', { mailboxId }, retain)).toBe('duplicate');

    let runs = 0;
    const worker = new Worker(
      'mailbox-sync',
      async () => {
        runs += 1;
        if (runs === 1) throw new Error('boom');
      },
      { connection: { url: redisUrl }, prefix },
    );
    workers.push(worker);
    await worker.waitUntilReady();

    const first = await queue.getJob(jobId);
    await expect(first?.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow(/boom/);
    expect(await (await queue.getJob(jobId))?.getState()).toBe('failed');

    expect(await enqueueStableJob(queue, 'mailbox-sync', { mailboxId }, retain)).toBe('added');
    const second = await queue.getJob(jobId);
    await second?.waitUntilFinished(queueEvents, 10_000);
    expect(runs).toBe(2);
    expect(await (await queue.getJob(jobId))?.getState()).toBe('completed');

    expect(await enqueueStableJob(queue, 'mailbox-sync', { mailboxId }, retain)).toBe('added');
    await waitFor(async () => runs === 3, 10_000);
    expect(runs).toBe(3);
  }, 30_000);
});
