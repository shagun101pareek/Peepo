import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files. Load the repo-root .env for local development only;
// in CI, Docker and Railway the variables come from the real environment.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Not needed by `prisma generate`; commands that touch the database fail clearly without it.
    url: process.env['DATABASE_URL'] ?? '',
  },
});
