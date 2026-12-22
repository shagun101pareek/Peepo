import type { JobsOptions, Queue } from 'bullmq';

const IN_FLIGHT = new Set(['waiting', 'delayed', 'prioritized', 'active', 'waiting-children']);

/**
 * Adds a job with a stable id. In-flight jobs are treated as duplicates.
 * Completed or failed jobs that still hold the id are removed first: BullMQ would
 * otherwise ignore the new add and the work would never run again.
 */
export async function enqueueStableJob(
  queue: Queue,
  name: string,
  data: unknown,
  opts: JobsOptions & { jobId: string },
): Promise<'added' | 'duplicate'> {
  const existing = await queue.getJob(opts.jobId);
  if (existing) {
    const state = await existing.getState();
    if (IN_FLIGHT.has(state)) return 'duplicate';
    await existing.remove();
  }
  await queue.add(name, data, opts);
  return 'added';
}
