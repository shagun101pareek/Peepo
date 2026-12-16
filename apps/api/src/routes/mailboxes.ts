import { Router } from 'express';
import { notFound } from '@peepo/core';
import { MailboxConnectionView, MailboxListResponse } from '@peepo/shared';
import { z } from 'zod';
import type { MailboxDeps } from '../mailboxes/service.ts';
import { disconnectMailbox, getMailbox, listMailboxes } from '../mailboxes/service.ts';

export function mailboxRouter(deps: MailboxDeps): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next();
      return;
    }
    void listMailboxes(deps.db, userId)
      .then((rows) => {
        res.json(MailboxListResponse.parse(rows));
      })
      .catch(next);
  });

  router.get('/:id', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next();
      return;
    }
    const id = req.params['id'];
    if (typeof id !== 'string' || !z.uuid().safeParse(id).success) {
      next(notFound());
      return;
    }
    void getMailbox(deps.db, userId, id)
      .then((row) => {
        res.json(MailboxConnectionView.parse(row));
      })
      .catch(next);
  });

  router.delete('/:id', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next();
      return;
    }
    const id = req.params['id'];
    if (typeof id !== 'string' || !z.uuid().safeParse(id).success) {
      next(notFound());
      return;
    }
    void disconnectMailbox(deps, userId, id)
      .then(() => {
        res.status(204).end();
      })
      .catch(next);
  });

  return router;
}
