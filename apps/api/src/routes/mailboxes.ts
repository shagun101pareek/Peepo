import { Router } from 'express';
import { notFound, validationError } from '@peepo/core';
import {
  MailboxConnectionView,
  MailboxImportRequest,
  MailboxImportResponse,
  MailboxListResponse,
} from '@peepo/shared';
import { z } from 'zod';
import type { MailboxDeps } from '../mailboxes/service.ts';
import {
  disconnectMailbox,
  getMailbox,
  listMailboxes,
  startMailboxImport,
} from '../mailboxes/service.ts';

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

  router.post('/:id/import', (req, res, next) => {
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
    const body = MailboxImportRequest.safeParse(req.body ?? {});
    if (!body.success) {
      next(validationError('Invalid import request'));
      return;
    }
    void startMailboxImport(deps, userId, id, { days: body.data.days })
      .then((mailbox) => {
        res.status(202).json(MailboxImportResponse.parse({ mailbox }));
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
    const purge = req.query['purge'] === 'true';
    void disconnectMailbox(deps, userId, id, { purge })
      .then(() => {
        res.status(204).end();
      })
      .catch(next);
  });

  return router;
}
