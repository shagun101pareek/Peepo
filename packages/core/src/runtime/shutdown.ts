import type { Logger } from '../config/logger.ts';
import { toLoggableError } from '../config/logger.ts';

export interface ShutdownStep {
  name: string;
  run: () => Promise<void>;
}

export interface ShutdownOptions {
  logger: Logger;
  /** Run in order. Typically: stop taking work → finish in-flight work → close DB/Redis. */
  steps: ShutdownStep[];
  /** Hard deadline. Railway waits for the process after SIGTERM, but not forever. */
  timeoutMs?: number;
  /** Injected in tests; defaults to process.exit. */
  exit?: (code: number) => void;
}

/**
 * Runs the shutdown steps once and then exits with `exitCode` (default 0), or 1 if a step failed
 * or the deadline passed. Repeated calls (a second SIGTERM, Ctrl-C twice) return the same promise.
 */
export function createShutdown({
  logger,
  steps,
  timeoutMs = 25_000,
  exit = (code) => process.exit(code),
}: ShutdownOptions): (reason: string, exitCode?: number) => Promise<void> {
  let running: Promise<void> | undefined;

  return (reason, exitCode = 0) => {
    if (running) {
      logger.info({ reason }, 'shutdown already in progress');
      return running;
    }
    logger.info({ reason }, 'shutting down');
    const deadline = setTimeout(() => {
      logger.error({ timeoutMs }, 'shutdown timed out; forcing exit');
      exit(1);
    }, timeoutMs);
    deadline.unref();

    running = (async () => {
      let failed = false;
      for (const step of steps) {
        try {
          await step.run();
          logger.debug({ step: step.name }, 'shutdown step done');
        } catch (err) {
          failed = true;
          logger.error({ step: step.name, err: toLoggableError(err) }, 'shutdown step failed');
        }
      }
      clearTimeout(deadline);
      logger.info({ clean: !failed }, 'shutdown complete');
      exit(failed ? 1 : exitCode);
    })();
    return running;
  };
}

/**
 * Wires the shutdown to SIGTERM/SIGINT and treats uncaught errors as fatal: after an uncaught
 * exception the process state is unknown, so it shuts down (exit code 1) instead of carrying on.
 */
export function installProcessHandlers(
  logger: Logger,
  shutdown: (reason: string, exitCode?: number) => Promise<void>,
): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => void shutdown(signal));
  }
  const fatal = (kind: string) => (err: unknown) => {
    logger.fatal({ err: toLoggableError(err) }, kind);
    void shutdown(kind, 1);
  };
  process.on('uncaughtException', fatal('uncaughtException'));
  process.on('unhandledRejection', fatal('unhandledRejection'));
}
