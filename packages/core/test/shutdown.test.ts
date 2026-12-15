import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, createShutdown } from '../src/index.ts';

function setup(steps: Parameters<typeof createShutdown>[0]['steps'], timeoutMs = 1_000) {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      cb();
    },
  });
  const logger = createLogger({ level: 'debug', service: 'test', destination });
  const exits: number[] = [];
  const shutdown = createShutdown({ logger, steps, timeoutMs, exit: (code) => exits.push(code) });
  return { shutdown, exits, lines };
}

describe('createShutdown', () => {
  it('runs every step in order and exits 0', async () => {
    const order: string[] = [];
    const { shutdown, exits } = setup([
      { name: 'http', run: async () => void order.push('http') },
      { name: 'db', run: async () => void order.push('db') },
    ]);
    await shutdown('SIGTERM');
    expect(order).toEqual(['http', 'db']);
    expect(exits).toEqual([0]);
  });

  it('keeps going after a failed step, then exits 1', async () => {
    const order: string[] = [];
    const { shutdown, exits, lines } = setup([
      {
        name: 'http',
        run: () => Promise.reject(new Error('close failed')),
      },
      { name: 'db', run: async () => void order.push('db') },
    ]);
    await shutdown('SIGTERM');
    expect(order).toEqual(['db']);
    expect(exits).toEqual([1]);
    expect(lines.some((l) => l['msg'] === 'shutdown step failed' && l['step'] === 'http')).toBe(
      true,
    );
  });

  it('runs only once when signalled twice', async () => {
    let runs = 0;
    const { shutdown, exits } = setup([
      {
        name: 'x',
        run: async () => {
          runs++;
        },
      },
    ]);
    const first = shutdown('SIGTERM');
    const second = shutdown('SIGINT');
    expect(second).toBe(first);
    await first;
    expect(runs).toBe(1);
    expect(exits).toEqual([0]);
  });

  it('uses the requested exit code (e.g. after an uncaught exception)', async () => {
    const { shutdown, exits } = setup([{ name: 'x', run: async () => undefined }]);
    await shutdown('uncaughtException', 1);
    expect(exits).toEqual([1]);
  });

  it('forces exit 1 when a step hangs past the deadline', async () => {
    const { shutdown, exits } = setup(
      [{ name: 'stuck', run: () => new Promise<void>(() => undefined) }],
      50,
    );
    void shutdown('SIGTERM');
    await new Promise((r) => setTimeout(r, 120));
    expect(exits).toEqual([1]);
  });
});
