import { normalizeJobTitle } from '@peepo/core';
import type { Db } from '../client.ts';
import type { Prisma } from '../generated/client.ts';
import {
  MatchPersistError,
  appendEmailEvent,
  assertOwnedApplication,
  createApplication,
  fillNullApplicationFields,
  lockUser,
  markProcessed,
  parseExtraction,
  recomputeApplication,
  upsertRecruiter,
} from './persist.ts';
import type { MatchingTx } from './candidates.ts';

export type ResolveReviewAction =
  { action: 'ATTACH'; applicationId: string } | { action: 'CREATE' } | { action: 'DISMISS' };

export interface ResolveReviewResult {
  reviewId: string;
  status: 'ATTACHED' | 'CREATED_NEW' | 'DISMISSED';
  applicationId: string | null;
}

export interface MergeApplicationsResult {
  targetApplicationId: string;
  sourceApplicationId: string;
}

export interface MoveEventResult {
  eventId: string;
  sourceApplicationId: string;
  targetApplicationId: string;
}

export async function resolveMatchReview(
  db: Pick<Db, '$transaction'>,
  input: { userId: string; reviewId: string; resolution: ResolveReviewAction; now?: Date },
): Promise<ResolveReviewResult> {
  const now = input.now ?? new Date();
  return db.$transaction(
    async (tx) => {
      await lockUser(tx, input.userId);
      const review = await tx.matchReview.findFirst({
        where: { id: input.reviewId, userId: input.userId },
        include: { emailMessage: true },
      });
      if (review === null) {
        throw new MatchPersistError('review_not_found', 'Match review was not found');
      }

      if (review.status !== 'PENDING') {
        return idempotentResolution(review, input.resolution);
      }

      const email = review.emailMessage;
      if (email.userId !== input.userId) {
        throw new MatchPersistError('tenant_mismatch', 'Review email belongs to another user');
      }
      const existingEvent = await tx.applicationEvent.findUnique({
        where: { emailMessageId: email.id },
      });
      if (existingEvent !== null) {
        throw new MatchPersistError(
          'review_event_conflict',
          'A pending match review cannot have an attached event',
        );
      }

      if (input.resolution.action === 'DISMISS') {
        await tx.matchReview.update({
          where: { id: review.id },
          data: { status: 'DISMISSED', resolvedAt: now, resolvedApplicationId: null },
        });
        await markProcessed(tx, email.id, now);
        return { reviewId: review.id, status: 'DISMISSED', applicationId: null };
      }

      const extraction = parseExtraction(email.extraction);
      const receivedAt = email.receivedAt ?? now;
      let applicationId: string;
      let status: ResolveReviewResult['status'];

      if (input.resolution.action === 'ATTACH') {
        const application = await assertActiveApplication(
          tx,
          input.resolution.applicationId,
          input.userId,
        );
        applicationId = application.id;
        await fillNullApplicationFields(tx, applicationId, input.userId, extraction);
        status = 'ATTACHED';
      } else {
        applicationId = await createApplication(
          tx,
          email,
          extraction,
          normalizeJobTitle(extraction.jobTitle) === null,
        );
        status = 'CREATED_NEW';
      }

      await appendEmailEvent(tx, email, extraction, applicationId, receivedAt);
      await upsertRecruiter(tx, input.userId, applicationId, extraction);
      await recomputeApplication(tx, applicationId, input.userId);
      await tx.matchReview.update({
        where: { id: review.id },
        data: { status, resolvedAt: now, resolvedApplicationId: applicationId },
      });
      await markProcessed(tx, email.id, now);
      return { reviewId: review.id, status, applicationId };
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

export async function mergeApplications(
  db: Pick<Db, '$transaction'>,
  input: {
    userId: string;
    targetApplicationId: string;
    sourceApplicationId: string;
    now?: Date;
  },
): Promise<MergeApplicationsResult> {
  const now = input.now ?? new Date();
  if (input.targetApplicationId === input.sourceApplicationId) {
    throw new MatchPersistError('invalid_merge', 'An application cannot be merged into itself');
  }

  return db.$transaction(
    async (tx) => {
      await lockUser(tx, input.userId);
      const target = await assertActiveApplication(tx, input.targetApplicationId, input.userId);
      const source = await assertActiveApplication(tx, input.sourceApplicationId, input.userId);

      await tx.applicationEvent.updateMany({
        where: { applicationId: source.id, userId: input.userId },
        data: { applicationId: target.id },
      });
      await moveContacts(tx, input.userId, source.id, target.id);
      await tx.note.updateMany({
        where: { applicationId: source.id, userId: input.userId },
        data: { applicationId: target.id },
      });
      await tx.followUpReminder.updateMany({
        where: { applicationId: source.id, userId: input.userId },
        data: { applicationId: target.id },
      });
      await tx.application.update({
        where: { id: source.id },
        data: { mergedIntoId: target.id },
      });
      await tx.applicationEvent.create({
        data: {
          userId: input.userId,
          applicationId: target.id,
          type: 'APPLICATION_MERGED',
          source: 'SYSTEM',
          occurredAt: now,
          details: { sourceApplicationId: source.id },
        },
      });
      await recomputeApplication(tx, target.id, input.userId);
      return { targetApplicationId: target.id, sourceApplicationId: source.id };
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

export async function moveApplicationEvent(
  db: Pick<Db, '$transaction'>,
  input: {
    userId: string;
    applicationId: string;
    eventId: string;
    targetApplicationId: string | null;
    now?: Date;
  },
): Promise<MoveEventResult> {
  const now = input.now ?? new Date();
  return db.$transaction(
    async (tx) => {
      await lockUser(tx, input.userId);
      const source = await assertActiveApplication(tx, input.applicationId, input.userId);
      const event = await tx.applicationEvent.findFirst({
        where: { id: input.eventId, applicationId: source.id, userId: input.userId },
        include: { emailMessage: true },
      });
      if (event === null) {
        throw new MatchPersistError('event_not_found', 'Application event was not found');
      }
      if (event.voidedAt !== null) {
        throw new MatchPersistError('event_voided', 'A voided event cannot be moved');
      }

      let targetId = input.targetApplicationId;
      if (targetId === null) {
        targetId = await createApplicationForMovedEvent(
          tx,
          input.userId,
          source,
          event.emailMessage,
        );
      } else {
        if (targetId === source.id) {
          throw new MatchPersistError('invalid_move', 'The event is already on that application');
        }
        await assertActiveApplication(tx, targetId, input.userId);
      }

      await tx.applicationEvent.update({
        where: { id: event.id },
        data: { applicationId: targetId },
      });
      await tx.applicationEvent.create({
        data: {
          userId: input.userId,
          applicationId: source.id,
          type: 'EMAIL_REASSIGNED',
          source: 'SYSTEM',
          occurredAt: now,
          details: { eventId: event.id, targetApplicationId: targetId },
        },
      });
      await tx.applicationEvent.create({
        data: {
          userId: input.userId,
          applicationId: targetId,
          type: 'EMAIL_REASSIGNED',
          source: 'SYSTEM',
          occurredAt: now,
          details: { eventId: event.id, sourceApplicationId: source.id },
        },
      });
      await recomputeApplication(tx, source.id, input.userId);
      await recomputeApplication(tx, targetId, input.userId);
      return {
        eventId: event.id,
        sourceApplicationId: source.id,
        targetApplicationId: targetId,
      };
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

async function assertActiveApplication(tx: MatchingTx, applicationId: string, userId: string) {
  const application = await assertOwnedApplication(tx, applicationId, userId);
  if (application.mergedIntoId !== null) {
    throw new MatchPersistError('application_merged', 'Merged applications cannot be updated');
  }
  return application;
}

async function moveContacts(
  tx: MatchingTx,
  userId: string,
  sourceApplicationId: string,
  targetApplicationId: string,
): Promise<void> {
  const contacts = await tx.applicationContact.findMany({
    where: { applicationId: sourceApplicationId, userId },
  });
  for (const contact of contacts) {
    if (contact.email !== null) {
      const existing = await tx.applicationContact.findUnique({
        where: {
          applicationId_email: { applicationId: targetApplicationId, email: contact.email },
        },
      });
      if (existing !== null) {
        if (existing.name === null && contact.name !== null) {
          await tx.applicationContact.update({
            where: { id: existing.id },
            data: { name: contact.name },
          });
        }
        await tx.applicationContact.delete({ where: { id: contact.id } });
        continue;
      }
    }
    await tx.applicationContact.update({
      where: { id: contact.id },
      data: { applicationId: targetApplicationId },
    });
  }
}

async function createApplicationForMovedEvent(
  tx: MatchingTx,
  userId: string,
  source: { companyName: string; companyNormalized: string },
  email: { extraction: Prisma.JsonValue | null } | null,
): Promise<string> {
  if (email !== null) {
    const extraction = parseExtraction(email.extraction);
    if (extraction.company !== null) {
      return createApplication(
        tx,
        { userId },
        extraction,
        normalizeJobTitle(extraction.jobTitle) === null,
      );
    }
  }
  const created = await tx.application.create({
    data: {
      userId,
      origin: 'EMAIL',
      companyName: source.companyName,
      companyNormalized: source.companyNormalized,
      needsReview: true,
    },
  });
  return created.id;
}

function idempotentResolution(
  review: {
    id: string;
    status: 'PENDING' | 'ATTACHED' | 'CREATED_NEW' | 'DISMISSED';
    resolvedApplicationId: string | null;
  },
  resolution: ResolveReviewAction,
): ResolveReviewResult {
  const expected =
    resolution.action === 'ATTACH'
      ? 'ATTACHED'
      : resolution.action === 'CREATE'
        ? 'CREATED_NEW'
        : 'DISMISSED';
  if (review.status !== expected) {
    throw new MatchPersistError('review_resolved', 'Match review is already resolved');
  }
  if (resolution.action === 'ATTACH' && review.resolvedApplicationId !== resolution.applicationId) {
    throw new MatchPersistError('review_resolved', 'Match review is already resolved');
  }
  return {
    reviewId: review.id,
    status: expected,
    applicationId: review.resolvedApplicationId,
  };
}
