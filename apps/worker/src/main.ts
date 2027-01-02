import {
  ConfigError,
  createLogger,
  createShutdown,
  installProcessHandlers,
  loadEnv,
  workerEnvSchema,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { aiFromEnv, createWorkerRuntime, googleFromEnv, tokenKeyringFromEnv } from './runtime.ts';

function loadConfig() {
  try {
    return loadEnv(workerEnvSchema);
  } catch (err) {
    if (err instanceof ConfigError) {
      // Variable names only, never values. The logger is configured from the env, so it
      // cannot exist yet.
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

const env = loadConfig();
const logger = createLogger({ level: env.LOG_LEVEL, service: 'worker' });
const db = createPrismaClient({ databaseUrl: env.DATABASE_URL, maxConnections: 5 });
const ai = aiFromEnv(env);
const runtime = createWorkerRuntime({
  db,
  logger,
  redisUrl: env.REDIS_URL,
  google: googleFromEnv(env),
  ai: ai.ai,
  extractModel: ai.extractModel,
  tokenKeys: tokenKeyringFromEnv(env),
  backfillMode: env.BACKFILL_MODE,
  pubsubTopic: env.GMAIL_PUBSUB_TOPIC,
  sweepEveryMs: env.SYNC_SWEEP_EVERY_MS ?? (env.NODE_ENV === 'production' ? 15 * 60_000 : 60_000),
});

const shutdown = createShutdown({
  logger,
  steps: [
    { name: 'workers', run: () => runtime.close() },
    { name: 'database', run: () => db.$disconnect() },
  ],
});
installProcessHandlers(logger, shutdown);

await runtime.start();
logger.info({ commit: env.GIT_COMMIT ?? null }, 'worker started');
