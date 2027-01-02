import { Router } from 'express';
import { notFound, unauthenticated } from '@peepo/core';
import { resolveMatchReview, type Db } from '@peepo/db';
import { ResolveReviewRequest, ReviewListQuery } from '@peepo/shared';
import { z } from 'zod';
import { toMatchingAppError } from '../matching/errors.ts';

export function reviewRouter(db: Db, now: () => Date): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    const userId = req.userId;
    if (userId === undefined) {
      next(unauthenticated());
      return;
    }
    const query = ReviewListQuery.parse({ status: req.query['status'] ?? 'PENDING' });
    void db.matchReview
      .findMany({
        where: { userId, status: query.status },
        include: {
          emailMessage: {
            select: {
              id: true,
              subject: true,
              snippet: true,
              fromAddress: true,
              receivedAt: true,
              category: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      })
      .then((rows) => {
        res.json({
          items: rows.map((row) => ({
            id: row.id,
            status: row.status,
            createdAt: row.createdAt.toISOString(),
            resolvedAt: row.resolvedAt?.toISOString() ?? null,
            resolvedApplicationId: row.resolvedApplicationId,
            candidates: row.candidates,
            email: {
              id: row.emailMessage.id,
              subject: row.emailMessage.subject,
              snippet: row.emailMessage.snippet,
              fromAddress: row.emailMessage.fromAddress,
              receivedAt: row.emailMessage.receivedAt?.toISOString() ?? null,
              category: row.emailMessage.category,
            },
          })),
        });
      })
      .catch(next);
  });

  router.post('/:id/resolve', (req, res, next) => {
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
    const body = ResolveReviewRequest.parse(req.body);
    void resolveMatchReview(db, {
      userId,
      reviewId: id,
      resolution: body,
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
