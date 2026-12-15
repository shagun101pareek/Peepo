import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { apiOrigin, securityHeaders } from './config/server-config.ts';

// Next.js loads .env files from apps/web only. Load the repo-root .env for local development,
// like prisma.config.ts does; on Vercel and in CI the variables come from the environment.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const dev = process.env['NODE_ENV'] === 'development';
const API_ORIGIN = apiOrigin(process.env['API_ORIGIN']);

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // @peepo/shared ships TypeScript source (browser-safe: Zod schemas and enums only).
  transpilePackages: ['@peepo/shared'],
  // Same-origin API (decision D2): the browser only ever talks to this origin, and Next.js
  // forwards /api/* to the API server. Session cookies stay first-party and no CORS is needed.
  rewrites() {
    return Promise.resolve([{ source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` }]);
  },
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders(dev) }]);
  },
};

export default config;
