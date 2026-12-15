import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.ts';

export interface CreatePrismaOptions {
  databaseUrl: string;
  /** Upper bound on pooled connections for this process. */
  maxConnections?: number;
}

/**
 * One client per process. Created explicitly (no module-level singleton) so that the api, the
 * worker and tests control the lifecycle and can always `$disconnect()` on shutdown.
 */
export function createPrismaClient({ databaseUrl, maxConnections = 10 }: CreatePrismaOptions) {
  const adapter = new PrismaPg({ connectionString: databaseUrl, max: maxConnections });
  return new PrismaClient({ adapter });
}

export type Db = ReturnType<typeof createPrismaClient>;
