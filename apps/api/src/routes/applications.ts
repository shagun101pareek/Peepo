import { Router } from 'express';
import { notFound, unauthenticated } from '@peepo/core';
import { mergeApplications, moveApplicationEvent, type Db } from '@peepo/db';
import { MergeApplicationRequest, MoveEventRequest } from '@peepo/shared';
import { z } from 'zod';
import { toMatchingAppError } from '../matching/errors.ts';

export function applicationRouter(db: Db, now: () => Date): Router {
  const router = Router();

  router.post('/:id/merge', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next(unauthenticated());
      return;
    }
    const id = req.params['id'];
    if (typeof id !== 'string' || !z.uuid().safeParse(id).success) {
      next(notFound());
      return;
    }
    const body = MergeApplicationRequest.parse(req.body);
    void mergeApplications(db, {
      userId,
      targetApplicationId: id,
      sourceApplicationId: body.sourceApplicationId,
      now: now(),
    })
      .then((result) => {
        res.json(result);
      })
      .catch((err: unknown) => {
        try {
          toMatchingAppError(err);
        } catch (mapped) {
          next(mapped);
        }
      });
  });

  router.post('/:id/events/:eventId/move', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next(unauthenticated());
      return;
    }
    const id = req.params['id'];
    const eventId = req.params['eventId'];
    if (
      typeof id !== 'string' ||
      typeof eventId !== 'string' ||
      !z.uuid().safeParse(id).success ||
      !z.uuid().safeParse(eventId).success
    ) {
      next(notFound());
      return;
    }
    const body = MoveEventRequest.parse(req.body);
    void moveApplicationEvent(db, {
      userId,
      applicationId: id,
      eventId,
      targetApplicationId: body.targetApplicationId,
      now: now(),
    })
      .then((result) => {
        res.json(result);
      })
      .catch((err: unknown) => {
        try {
          toMatchingAppError(err);
        } catch (mapped) {
          next(mapped);
        }
      });
  });

  return router;
}
