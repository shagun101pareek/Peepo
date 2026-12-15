import { Router } from 'express';
import type { MetaResponse } from '@peepo/shared';
import pkg from '../../package.json' with { type: 'json' };

/**
 * GET /api/v1/meta: which build is serving. The web app's /status page calls it through the
 * Vercel rewrite, which proves the same-origin proxy path end to end.
 */
export function metaRouter(commit: string | undefined) {
  const router = Router();
  const body: MetaResponse = { service: 'api', version: pkg.version, commit: commit ?? null };
  router.get('/meta', (_req, res) => {
    res.json(body);
  });
  return router;
}
