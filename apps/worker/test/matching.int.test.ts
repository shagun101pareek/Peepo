import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExtractionV1 } from '@peepo/shared';
import { createPrismaClient, type Db } from '@peepo/db';
import { integrationEnv } from '@peepo/testkit';
import {
  MatchPersistError,
  matchAndPersistEmail,
  mergeApplications,
  moveApplicationEvent,
  resolveMatchReview,
} from '@peepo/db';

const { databaseUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 4 });
const NOW = new Date('2026-06-01T12:00:00.000Z');

beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
});
afterAll(() => db.$disconnect());

function extraction(overrides: Partial<ExtractionV1> = {}): ExtractionV1 {
  return {
    category: 'APPLICATION_RECEIVED',
    categoryConfidence: 0.94,
    isActualApplicationEmail: true,
    company: 'Acme Inc.',
    jobTitle: 'Software Engineer',
    jobReqId: 'REQ-1042',
    location: null,
    employmentType: null,
    applicationDate: '2026-05-20',
    applicationSource: 'COMPANY_WEBSITE',
    applicationUrl: 'https://jobs.acme.example/apply/1042',
    salaryText: null,
    recruiter: { name: 'Riley Recruiter', email: 'recruiter@acme.example' },
    assessment: null,
    interview: null,
    nextSteps: null,
    instructions: null,
    ...overrides,
  };
}

async function userWithMailbox() {
  const user = await db.user.create({
    data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
  });
  const mailbox = await db.mailboxConnection.create({
    data: { userId: user.id, emailAddress: `m-${randomUUID()}@test.invalid` },
  });
  return { user, mailbox };
}

async function extractedEmail(
  userId: string,
  mailboxId: string,
  overrides: {
    threadId?: string;
    fromAddress?: string;
    receivedAt?: Date;
    extraction?: ExtractionV1;
    status?: 'EXTRACTED' | 'NEEDS_REVIEW' | 'PROCESSED';
  } = {},
) {
  const extracted = overrides.extraction ?? extraction();
  return db.emailMessage.create({
    data: {
      userId,
      mailboxId,
      providerMessageId: randomUUID(),
      providerThreadId: overrides.threadId ?? 'thread-1',
      receivedAt: overrides.receivedAt ?? NOW,
      fromAddress: overrides.fromAddress ?? 'jobs@acme.example',
      status: overrides.status ?? 'EXTRACTED',
      category: extracted.category,
      confidence: extracted.categoryConfidence,
      extraction: extracted,
    },
  });
}

describe('match persistence', () => {
  it('creates an application, event, contact and derived status in one transaction', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await extractedEmail(user.id, mailbox.id);

    const result = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(result.action).toBe('create');
    if (result.action !== 'create') return;

    const application = await db.application.findUniqueOrThrow({
      where: { id: result.applicationId },
      include: { events: true, contacts: true },
    });
    expect(application).toMatchObject({
      userId: user.id,
      companyName: 'Acme Inc.',
      companyNormalized: 'acme',
      jobTitle: 'Software Engineer',
      jobReqId: 'REQ-1042',
      status: 'APPLIED',
      needsReview: false,
    });
    expect(application.appliedAt?.toISOString()).toBe('2026-05-20T00:00:00.000Z');
    expect(application.events).toHaveLength(1);
    expect(application.events[0]).toMatchObject({
      emailMessageId: email.id,
      type: 'APPLICATION_RECEIVED',
      userId: user.id,
    });
    expect(application.contacts).toEqual([
      expect.objectContaining({ email: 'recruiter@acme.example', name: 'Riley Recruiter' }),
    ]);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('attaches a later email, fills only null fields, upserts contacts and recomputes status', async () => {
    const { user, mailbox } = await userWithMailbox();
    const first = await extractedEmail(user.id, mailbox.id);
    const created = await matchAndPersistEmail(db, first.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');

    await db.application.update({
      where: { id: created.applicationId },
      data: { location: 'New York', salaryText: null },
    });

    const followUp = await extractedEmail(user.id, mailbox.id, {
      receivedAt: new Date('2026-06-02T12:00:00.000Z'),
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobTitle: 'Software Engineer',
        location: 'Remote',
        salaryText: '$180k',
        recruiter: { name: 'Riley Recruiter', email: 'recruiter@acme.example' },
      }),
    });
    const attached = await matchAndPersistEmail(db, followUp.id, { now: NOW });
    expect(attached).toEqual({ action: 'attach', applicationId: created.applicationId });

    const application = await db.application.findUniqueOrThrow({
      where: { id: created.applicationId },
      include: { events: true, contacts: true },
    });
    expect(application.jobTitle).toBe('Software Engineer');
    expect(application.location).toBe('New York');
    expect(application.salaryText).toBe('$180k');
    expect(application.status).toBe('INTERVIEW');
    expect(application.reachedInterview).toBe(true);
    expect(application.events).toHaveLength(2);
    expect(application.contacts).toHaveLength(1);
  });

  it('stores outreach as unattached and processed with no event', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await extractedEmail(user.id, mailbox.id, {
      extraction: extraction({
        category: 'RECRUITER_OUTREACH',
        isActualApplicationEmail: false,
        jobReqId: null,
      }),
    });

    await expect(matchAndPersistEmail(db, email.id, { now: NOW })).resolves.toEqual({
      action: 'unattached',
    });
    expect(await db.application.count()).toBe(0);
    expect(await db.applicationEvent.count()).toBe(0);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('leaves extraction-review and match-review emails unmatched', async () => {
    const { user, mailbox } = await userWithMailbox();
    const extractionReview = await extractedEmail(user.id, mailbox.id, { status: 'NEEDS_REVIEW' });
    await expect(matchAndPersistEmail(db, extractionReview.id, { now: NOW })).resolves.toEqual({
      action: 'skip',
      reason: 'extraction_needs_review',
    });

    const first = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-a',
      extraction: extraction({ jobReqId: null }),
    });
    const created = await matchAndPersistEmail(db, first.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');
    await db.application.create({
      data: {
        userId: user.id,
        origin: 'EMAIL',
        companyName: 'Acme',
        companyNormalized: 'acme',
        jobTitle: 'Software Engineer',
        jobTitleNormalized: 'software engineer',
        status: 'APPLIED',
        lastActivityAt: NOW,
      },
    });

    const ambiguous = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-b',
      fromAddress: 'other@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });
    const review = await matchAndPersistEmail(db, ambiguous.id, { now: NOW });
    expect(review).toMatchObject({ action: 'review', kind: 'match' });
    expect(await db.matchReview.count()).toBe(1);
    expect(await db.applicationEvent.count({ where: { emailMessageId: ambiguous.id } })).toBe(0);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: ambiguous.id } })).status).toBe(
      'NEEDS_REVIEW',
    );
    expect(
      (await db.emailMessage.findUniqueOrThrow({ where: { id: extractionReview.id } })).status,
    ).toBe('NEEDS_REVIEW');
    expect(await db.matchReview.count({ where: { emailMessageId: extractionReview.id } })).toBe(0);
  });
});

async function seedAmbiguousApplications(userId: string, count: number) {
  const applications = [];
  for (let index = 0; index < count; index += 1) {
    applications.push(
      await db.application.create({
        data: {
          userId,
          origin: 'EMAIL',
          companyName: 'Acme',
          companyNormalized: 'acme',
          jobTitle: 'Software Engineer',
          jobTitleNormalized: 'software engineer',
          status: 'APPLIED',
          lastActivityAt: NOW,
        },
      }),
    );
  }
  return applications;
}

describe('ambiguous match reviews', () => {
  it('creates one pending review, stores ranked candidates and holds the email', async () => {
    const { user, mailbox } = await userWithMailbox();
    const applications = await seedAmbiguousApplications(user.id, 4);
    const email = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });

    const result = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(result.action).toBe('review');
    if (result.action !== 'review') return;

    const review = await db.matchReview.findUniqueOrThrow({ where: { emailMessageId: email.id } });
    expect(review).toMatchObject({
      userId: user.id,
      status: 'PENDING',
      resolvedApplicationId: null,
    });
    expect(review.candidates).toEqual(result.candidates);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates.map((candidate) => candidate.applicationId)).toEqual(
      [...applications.map((application) => application.id)].sort().slice(0, 3),
    );
    expect(result.candidates.every((candidate) => candidate.score === 0.6)).toBe(true);
    expect(result.candidates[0]?.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'TITLE_HIGH' })]),
    );
    expect(await db.applicationEvent.count({ where: { emailMessageId: email.id } })).toBe(0);
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
      status: 'NEEDS_REVIEW',
      lastErrorCode: 'match_needs_review',
    });
  });

  it('does not create a second review or event when the same email is retried', async () => {
    const { user, mailbox } = await userWithMailbox();
    await seedAmbiguousApplications(user.id, 2);
    const email = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });

    const first = await matchAndPersistEmail(db, email.id, { now: NOW });
    const second = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(first).toEqual(second);
    expect(await db.matchReview.count({ where: { emailMessageId: email.id } })).toBe(1);
    expect(await db.applicationEvent.count({ where: { emailMessageId: email.id } })).toBe(0);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'NEEDS_REVIEW',
    );
  });

  it('finishes a crash after review insert without attaching an event', async () => {
    const { user, mailbox } = await userWithMailbox();
    await seedAmbiguousApplications(user.id, 2);
    const email = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });
    await matchAndPersistEmail(db, email.id, { now: NOW });
    await db.emailMessage.update({
      where: { id: email.id },
      data: { status: 'EXTRACTED', processedAt: null, lastErrorCode: null },
    });

    const retry = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(retry).toMatchObject({ action: 'review', kind: 'match' });
    expect(await db.matchReview.count()).toBe(1);
    expect(await db.applicationEvent.count()).toBe(0);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'NEEDS_REVIEW',
    );
  });

  it('serializes concurrent workers onto a single pending review', async () => {
    const { user, mailbox } = await userWithMailbox();
    await seedAmbiguousApplications(user.id, 2);
    const email = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });

    const workerA = createPrismaClient({ databaseUrl, maxConnections: 2 });
    const workerB = createPrismaClient({ databaseUrl, maxConnections: 2 });
    try {
      const [a, b] = await Promise.all([
        matchAndPersistEmail(workerA, email.id, { now: NOW }),
        matchAndPersistEmail(workerB, email.id, { now: NOW }),
      ]);
      expect(a).toMatchObject({ action: 'review', kind: 'match' });
      expect(b).toMatchObject({ action: 'review', kind: 'match' });
      expect(await db.matchReview.count({ where: { emailMessageId: email.id } })).toBe(1);
      expect(await db.applicationEvent.count({ where: { emailMessageId: email.id } })).toBe(0);
    } finally {
      await workerA.$disconnect();
      await workerB.$disconnect();
    }
  });

  it('never attaches while a review is pending, even if the email is EXTRACTED again', async () => {
    const { user, mailbox } = await userWithMailbox();
    const first = await extractedEmail(user.id, mailbox.id);
    const created = await matchAndPersistEmail(db, first.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');

    const followUp = await extractedEmail(user.id, mailbox.id, {
      receivedAt: new Date('2026-06-02T12:00:00.000Z'),
      extraction: extraction({ category: 'INTERVIEW_INVITATION' }),
    });
    await db.matchReview.create({
      data: {
        userId: user.id,
        emailMessageId: followUp.id,
        status: 'PENDING',
        candidates: [{ applicationId: created.applicationId, score: 0.6, reasons: [] }],
      },
    });

    const held = await matchAndPersistEmail(db, followUp.id, { now: NOW });
    expect(held).toMatchObject({ action: 'review', kind: 'match' });
    expect(await db.applicationEvent.count({ where: { emailMessageId: followUp.id } })).toBe(0);
    expect(
      (await db.application.findUniqueOrThrow({ where: { id: created.applicationId } })).status,
    ).toBe('APPLIED');
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: followUp.id } })).status).toBe(
      'NEEDS_REVIEW',
    );
  });

  it('does not create a match review for extraction NEEDS_REVIEW emails', async () => {
    const { user, mailbox } = await userWithMailbox();
    await seedAmbiguousApplications(user.id, 2);
    const email = await extractedEmail(user.id, mailbox.id, {
      status: 'NEEDS_REVIEW',
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });
    await db.emailMessage.update({
      where: { id: email.id },
      data: { lastErrorCode: 'extraction_needs_review' },
    });

    await expect(matchAndPersistEmail(db, email.id, { now: NOW })).resolves.toEqual({
      action: 'skip',
      reason: 'extraction_needs_review',
    });
    expect(await db.matchReview.count()).toBe(0);
    expect(await db.applicationEvent.count()).toBe(0);
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
      status: 'NEEDS_REVIEW',
      lastErrorCode: 'extraction_needs_review',
    });
  });
});

describe('idempotency and concurrency', () => {
  it('does not duplicate applications or events when the same email is processed twice', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await extractedEmail(user.id, mailbox.id);
    const first = await matchAndPersistEmail(db, email.id, { now: NOW });
    const second = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(first.action).toBe('create');
    expect(second.action).toBe('attach');
    expect(await db.application.count()).toBe(1);
    expect(await db.applicationEvent.count()).toBe(1);
  });

  it('finishes a crash between event insert and PROCESSED without a second event', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await extractedEmail(user.id, mailbox.id);
    const created = await matchAndPersistEmail(db, email.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');
    await db.emailMessage.update({
      where: { id: email.id },
      data: { status: 'EXTRACTED', processedAt: null },
    });

    const retry = await matchAndPersistEmail(db, email.id, { now: NOW });
    expect(retry).toEqual({ action: 'attach', applicationId: created.applicationId });
    expect(await db.applicationEvent.count()).toBe(1);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('serializes two workers so concurrent first emails create one application', async () => {
    const { user, mailbox } = await userWithMailbox();
    const left = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-left',
      extraction: extraction({ jobReqId: 'REQ-1042' }),
    });
    const right = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-right',
      receivedAt: new Date('2026-06-01T12:05:00.000Z'),
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: 'REQ-1042',
      }),
    });

    const workerA = createPrismaClient({ databaseUrl, maxConnections: 2 });
    const workerB = createPrismaClient({ databaseUrl, maxConnections: 2 });
    try {
      const [a, b] = await Promise.all([
        matchAndPersistEmail(workerA, left.id, { now: NOW }),
        matchAndPersistEmail(workerB, right.id, { now: NOW }),
      ]);
      const actions = [a.action, b.action].sort();
      expect(actions).toEqual(['attach', 'create']);
      expect(await db.application.count({ where: { userId: user.id } })).toBe(1);
      expect(await db.applicationEvent.count({ where: { userId: user.id } })).toBe(2);
    } finally {
      await workerA.$disconnect();
      await workerB.$disconnect();
    }
  });
});

describe('tenant isolation and rollback', () => {
  it("never matches or writes another user's applications", async () => {
    const owner = await userWithMailbox();
    const other = await userWithMailbox();
    const ownerEmail = await extractedEmail(owner.user.id, owner.mailbox.id);
    const created = await matchAndPersistEmail(db, ownerEmail.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');

    const otherEmail = await extractedEmail(other.user.id, other.mailbox.id, {
      threadId: 'thread-1',
    });
    const otherResult = await matchAndPersistEmail(db, otherEmail.id, { now: NOW });
    expect(otherResult.action).toBe('create');
    if (otherResult.action !== 'create') return;
    expect(otherResult.applicationId).not.toBe(created.applicationId);
    expect(await db.application.count({ where: { userId: owner.user.id } })).toBe(1);
    expect(await db.application.count({ where: { userId: other.user.id } })).toBe(1);
    expect(
      await db.applicationEvent.count({
        where: { applicationId: created.applicationId, userId: other.user.id },
      }),
    ).toBe(0);
  });

  it('rolls back the application when event creation fails', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await extractedEmail(user.id, mailbox.id);
    const failing = {
      $transaction: ((fn: (tx: unknown) => Promise<unknown>, opts: unknown) =>
        db.$transaction(async (tx) => {
          const wrapped = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === 'applicationEvent') {
                return {
                  findUnique: target.applicationEvent.findUnique.bind(target.applicationEvent),
                  findMany: target.applicationEvent.findMany.bind(target.applicationEvent),
                  create: async () => {
                    throw new Error('forced event failure');
                  },
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return fn(wrapped);
        }, opts as never)) as Db['$transaction'],
    };

    await expect(matchAndPersistEmail(failing, email.id, { now: NOW })).rejects.toThrow(
      'forced event failure',
    );
    expect(await db.application.count()).toBe(0);
    expect(await db.applicationEvent.count()).toBe(0);
    expect(await db.applicationContact.count()).toBe(0);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'EXTRACTED',
    );
  });

  it('refuses to attach when the stored extraction is invalid', async () => {
    const { user, mailbox } = await userWithMailbox();
    const email = await db.emailMessage.create({
      data: {
        userId: user.id,
        mailboxId: mailbox.id,
        providerMessageId: randomUUID(),
        providerThreadId: 'thread-1',
        receivedAt: NOW,
        status: 'EXTRACTED',
        extraction: { category: 'APPLICATION_RECEIVED' },
      },
    });
    await expect(matchAndPersistEmail(db, email.id, { now: NOW })).rejects.toBeInstanceOf(
      MatchPersistError,
    );
    expect(await db.application.count()).toBe(0);
  });
});

describe('review resolution and corrections', () => {
  async function pendingReview() {
    const { user, mailbox } = await userWithMailbox();
    await seedAmbiguousApplications(user.id, 2);
    const email = await extractedEmail(user.id, mailbox.id, {
      threadId: 'thread-review',
      fromAddress: 'unknown@acme.example',
      extraction: extraction({
        category: 'INTERVIEW_INVITATION',
        jobReqId: null,
        recruiter: null,
      }),
    });
    const review = await matchAndPersistEmail(db, email.id, { now: NOW });
    if (review.action !== 'review') throw new Error('expected review');
    const row = await db.matchReview.findUniqueOrThrow({ where: { emailMessageId: email.id } });
    return { user, mailbox, email, review: row, candidates: review.candidates };
  }

  it('attaches, creates or dismisses a pending review idempotently', async () => {
    const attachedCase = await pendingReview();
    const targetId = attachedCase.candidates[0]!.applicationId;
    const attached = await resolveMatchReview(db, {
      userId: attachedCase.user.id,
      reviewId: attachedCase.review.id,
      resolution: { action: 'ATTACH', applicationId: targetId },
      now: NOW,
    });
    expect(attached).toMatchObject({ status: 'ATTACHED', applicationId: targetId });
    expect(
      await resolveMatchReview(db, {
        userId: attachedCase.user.id,
        reviewId: attachedCase.review.id,
        resolution: { action: 'ATTACH', applicationId: targetId },
        now: NOW,
      }),
    ).toEqual(attached);
    expect(
      await db.applicationEvent.count({ where: { emailMessageId: attachedCase.email.id } }),
    ).toBe(1);

    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    const createdCase = await pendingReview();
    const created = await resolveMatchReview(db, {
      userId: createdCase.user.id,
      reviewId: createdCase.review.id,
      resolution: { action: 'CREATE' },
      now: NOW,
    });
    expect(created.status).toBe('CREATED_NEW');
    expect(created.applicationId).not.toBeNull();

    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    const dismissedCase = await pendingReview();
    const dismissed = await resolveMatchReview(db, {
      userId: dismissedCase.user.id,
      reviewId: dismissedCase.review.id,
      resolution: { action: 'DISMISS' },
      now: NOW,
    });
    expect(dismissed).toMatchObject({ status: 'DISMISSED', applicationId: null });
    expect(
      await db.applicationEvent.count({ where: { emailMessageId: dismissedCase.email.id } }),
    ).toBe(0);
    expect(
      (await db.emailMessage.findUniqueOrThrow({ where: { id: dismissedCase.email.id } })).status,
    ).toBe('PROCESSED');
  });

  it('merges applications and moves events in one transaction', async () => {
    const { user, mailbox } = await userWithMailbox();
    const first = await extractedEmail(user.id, mailbox.id, { threadId: 't-a' });
    const created = await matchAndPersistEmail(db, first.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');
    const secondEmail = await extractedEmail(user.id, mailbox.id, {
      threadId: 't-b',
      extraction: extraction({ jobReqId: 'REQ-9999', jobTitle: 'Product Manager' }),
    });
    const second = await matchAndPersistEmail(db, secondEmail.id, { now: NOW });
    if (second.action !== 'create') throw new Error('expected create');

    const merged = await mergeApplications(db, {
      userId: user.id,
      targetApplicationId: created.applicationId,
      sourceApplicationId: second.applicationId,
      now: NOW,
    });
    expect(merged.targetApplicationId).toBe(created.applicationId);
    expect(
      (await db.application.findUniqueOrThrow({ where: { id: second.applicationId } }))
        .mergedIntoId,
    ).toBe(created.applicationId);
    expect(
      await db.applicationEvent.count({
        where: { applicationId: created.applicationId, type: 'APPLICATION_MERGED' },
      }),
    ).toBe(1);

    const movedEvent = await db.applicationEvent.findFirstOrThrow({
      where: { emailMessageId: secondEmail.id },
    });
    const moved = await moveApplicationEvent(db, {
      userId: user.id,
      applicationId: created.applicationId,
      eventId: movedEvent.id,
      targetApplicationId: null,
      now: NOW,
    });
    expect(moved.sourceApplicationId).toBe(created.applicationId);
    expect(moved.targetApplicationId).not.toBe(created.applicationId);
    expect(
      (await db.applicationEvent.findUniqueOrThrow({ where: { id: movedEvent.id } })).applicationId,
    ).toBe(moved.targetApplicationId);
  });

  it("refuses to resolve or merge another user's review or application", async () => {
    const owner = await pendingReview();
    const other = await userWithMailbox();
    await expect(
      resolveMatchReview(db, {
        userId: other.user.id,
        reviewId: owner.review.id,
        resolution: { action: 'DISMISS' },
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'review_not_found' });

    const otherEmail = await extractedEmail(other.user.id, other.mailbox.id);
    const otherApp = await matchAndPersistEmail(db, otherEmail.id, { now: NOW });
    if (otherApp.action !== 'create') throw new Error('expected create');
    await expect(
      mergeApplications(db, {
        userId: other.user.id,
        targetApplicationId: otherApp.applicationId,
        sourceApplicationId: owner.candidates[0]!.applicationId,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'application_not_found' });
  });
});
