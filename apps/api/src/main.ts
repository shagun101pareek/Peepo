import {
  ConfigError,
  apiEnvSchema,
  createLogger,
  createShutdown,
  installProcessHandlers,
  loadEnv,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { createApp } from './app.ts';
import { closeRedis, createRedis } from './redis.ts';
import { closeServer, listen } from './server.ts';

function loadConfig() {
  try {
    return loadEnv(apiEnvSchema);
  } catch (err) {
    if (err instanceof ConfigError) {
      // The logger is configured from the env, so it cannot exist yet. The message lists
      // variable names only, never values.
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

const env = loadConfig();
const logger = createLogger({ level: env.LOG_LEVEL, service: 'api' });
const db = createPrismaClient({ databaseUrl: env.DATABASE_URL });
const redis = createRedis(env.REDIS_URL, logger);
const server = await listen(createApp({ env, logger, db, redis }), env.PORT);

const shutdown = createShutdown({
  logger,
  steps: [
    { name: 'http', run: () => closeServer(server) },
    { name: 'database', run: () => db.$disconnect() },
    { name: 'redis', run: () => closeRedis(redis) },
  ],
});
installProcessHandlers(logger, shutdown);

logger.info({ port: env.PORT, commit: env.GIT_COMMIT ?? null }, 'api listening');
