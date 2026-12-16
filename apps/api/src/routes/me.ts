import { Router } from 'express';
import { unauthenticated } from '@peepo/core';
import { MeResponse } from '@peepo/shared';
import type { Db } from '@peepo/db';
import { listMailboxes, summariesOf } from '../mailboxes/service.ts';

export function meRouter(db: Db): Router {
  const router = Router();
  router.get('/', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next(unauthenticated());
      return;
    }
    void db.user
      .findUnique({ where: { id: userId } })
      .then(async (user) => {
        if (user === null) {
          next(unauthenticated());
          return;
        }
        const mailboxes = summariesOf(await listMailboxes(db, userId));
        res.json(
          MeResponse.parse({
            id: user.id,
            email: user.email,
            name: user.name,
            avatarUrl: user.avatarUrl,
            timezone: user.timezone,
            followUpAfterDays: user.followUpAfterDays,
            mailboxes,
          }),
        );
      })
      .catch(next);
  });
  return router;
}
