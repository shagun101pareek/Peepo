import {
  ConfigError,
  apiEnvSchema,
  createLogger,
  createShutdown,
  createTokenKeyring,
  installProcessHandlers,
  loadEnv,
  parseKeyMaterial,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { createApp } from './app.ts';
import { createGoogleClient } from './google/client.ts';
import { createApiQueues } from './queues.ts';
import { createPubSubOidcVerifier } from './webhooks/oidc.ts';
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
const oauthSecret = parseKeyMaterial(env.OAUTH_COOKIE_SECRET);
if (oauthSecret === undefined) {
  process.stderr.write(
    'Invalid environment configuration:\n  - OAUTH_COOKIE_SECRET: must be 32 bytes, standard base64\n',
  );
  process.exit(1);
}
const queues = createApiQueues(env.REDIS_URL);
const server = await listen(
  createApp({
    env,
    logger,
    db,
    redis,
    google: createGoogleClient({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    }),
    tokenKeys: createTokenKeyring({
      currentVersion: env.TOKEN_ENC_CURRENT_VERSION,
      v1: env.TOKEN_ENC_KEY_V1,
      ...(env.TOKEN_ENC_KEY_V2 === undefined ? {} : { v2: env.TOKEN_ENC_KEY_V2 }),
    }),
    oauthSecret,
    queues,
    webhookVerifier:
      env.GMAIL_PUSH_AUDIENCE !== undefined && env.GMAIL_PUSH_SERVICE_ACCOUNT !== undefined
        ? createPubSubOidcVerifier({
            audience: env.GMAIL_PUSH_AUDIENCE,
            serviceAccount: env.GMAIL_PUSH_SERVICE_ACCOUNT,
          })
        : undefined,
  }),
  env.PORT,
);

const shutdown = createShutdown({
  logger,
  steps: [
    { name: 'http', run: () => closeServer(server) },
    { name: 'queues', run: () => queues.close() },
    { name: 'database', run: () => db.$disconnect() },
    { name: 'redis', run: () => closeRedis(redis) },
  ],
});
installProcessHandlers(logger, shutdown);

logger.info({ port: env.PORT, commit: env.GIT_COMMIT ?? null }, 'api listening');
