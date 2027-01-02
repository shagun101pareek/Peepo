import {
  REVIEW_CANDIDATE_LIMIT,
  deriveStatus,
  matchApplication,
  normalizeCompany,
  normalizeEmail,
  normalizeJobTitle,
  statusEffectFor,
  type MatchReason,
  type ScoredCandidate,
  type StatusEvent,
} from '@peepo/core';
import { ExtractionV1, type EventType } from '@peepo/shared';
import type { Db } from '../client.ts';
import type { Prisma } from '../generated/client.ts';
import { loadMatchCandidates, type MatchingTx } from './candidates.ts';

export class MatchPersistError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'MatchPersistError';
    this.code = code;
  }
}

export type PersistMatchResult =
  | { action: 'attach'; applicationId: string }
  | { action: 'create'; applicationId: string }
  | { action: 'unattached' }
  | { action: 'review'; kind: 'match'; candidates: ScoredCandidate[] }
  | { action: 'skip'; reason: 'extraction_needs_review' | 'not_ready' }
  | { action: 'noop'; reason: 'already_processed' };

export interface PersistMatchOptions {
  now?: Date;
}

/**
 * Matches one extracted email and persists attach, create, unattached or match-review outcomes.
 * Matching is serialized per user. Extraction `NEEDS_REVIEW` never creates a `MatchReview`.
 */
export async function matchAndPersistEmail(
  db: Pick<Db, '$transaction'>,
  emailMessageId: string,
  options: PersistMatchOptions = {},
): Promise<PersistMatchResult> {
  const now = options.now ?? new Date();
  return db.$transaction(async (tx) => persistLocked(tx, emailMessageId, now), {
    maxWait: 10_000,
    timeout: 20_000,
  });
}

async function persistLocked(
  tx: MatchingTx,
  emailMessageId: string,
  now: Date,
): Promise<PersistMatchResult> {
  const email = await tx.emailMessage.findUnique({ where: { id: emailMessageId } });
  if (email === null) {
    throw new MatchPersistError('email_not_found', 'Email message was not found');
  }

  await lockUser(tx, email.userId);

  const locked = await tx.emailMessage.findUnique({ where: { id: emailMessageId } });
  if (locked === null) {
    throw new MatchPersistError('email_not_found', 'Email message was not found');
  }
  if (locked.userId !== email.userId) {
    throw new MatchPersistError('tenant_mismatch', 'Email owner changed during matching');
  }

  const existingReview = await tx.matchReview.findUnique({
    where: { emailMessageId: locked.id },
  });
  if (existingReview !== null) {
    if (existingReview.userId !== locked.userId) {
      throw new MatchPersistError('tenant_mismatch', 'Existing review belongs to another user');
    }
    if (existingReview.status === 'PENDING') {
      await assertNoEventWhileReviewPending(tx, locked.id);
      await markMatchReview(tx, locked.id, now);
      return {
        action: 'review',
        kind: 'match',
        candidates: parseStoredCandidates(existingReview.candidates),
      };
    }
  }

  const existingEvent = await tx.applicationEvent.findUnique({
    where: { emailMessageId: locked.id },
  });
  if (existingEvent !== null) {
    if (existingEvent.userId !== locked.userId) {
      throw new MatchPersistError('tenant_mismatch', 'Existing event belongs to another user');
    }
    await recomputeApplication(tx, existingEvent.applicationId, locked.userId);
    await markProcessed(tx, locked.id, now);
    return { action: 'attach', applicationId: existingEvent.applicationId };
  }

  if (locked.status === 'PROCESSED') {
    return { action: 'noop', reason: 'already_processed' };
  }
  if (locked.status === 'NEEDS_REVIEW') {
    return { action: 'skip', reason: 'extraction_needs_review' };
  }
  if (locked.status !== 'EXTRACTED') {
    return { action: 'skip', reason: 'not_ready' };
  }

  const extraction = parseExtraction(locked.extraction);
  const receivedAt = locked.receivedAt ?? now;
  const candidates = await loadMatchCandidates(tx, locked.userId);
  const decision = matchApplication({
    email: {
      userId: locked.userId,
      providerThreadId: locked.providerThreadId,
      fromAddress: locked.fromAddress,
      receivedAt,
    },
    extraction,
    candidates,
    now,
    extractionState: 'accepted',
  });

  switch (decision.action) {
    case 'skip':
      return { action: 'skip', reason: 'extraction_needs_review' };
    case 'review': {
      const candidates = await ownedReviewCandidates(tx, locked.userId, decision.candidates);
      await tx.matchReview.create({
        data: {
          userId: locked.userId,
          emailMessageId: locked.id,
          candidates: candidates.map((candidate) => ({
            applicationId: candidate.applicationId,
            score: candidate.score,
            reasons: candidate.reasons.map((reason) =>
              reason.detail === undefined
                ? { code: reason.code }
                : { code: reason.code, detail: reason.detail },
            ),
          })),
          status: 'PENDING',
        },
      });
      await markMatchReview(tx, locked.id, now);
      return { action: 'review', kind: 'match', candidates };
    }
    case 'unattached':
      await markProcessed(tx, locked.id, now);
      return { action: 'unattached' };
    case 'create': {
      const applicationId = await createApplication(tx, locked, extraction, decision.needsReview);
      await appendEmailEvent(tx, locked, extraction, applicationId, receivedAt);
      await upsertRecruiter(tx, locked.userId, applicationId, extraction);
      await recomputeApplication(tx, applicationId, locked.userId);
      await markProcessed(tx, locked.id, now);
      return { action: 'create', applicationId };
    }
    case 'attach': {
      await assertOwnedApplication(tx, decision.applicationId, locked.userId);
      await fillNullApplicationFields(tx, decision.applicationId, locked.userId, extraction);
      await appendEmailEvent(tx, locked, extraction, decision.applicationId, receivedAt);
      await upsertRecruiter(tx, locked.userId, decision.applicationId, extraction);
      await recomputeApplication(tx, decision.applicationId, locked.userId);
      await markProcessed(tx, locked.id, now);
      return { action: 'attach', applicationId: decision.applicationId };
    }
  }
}

export async function lockUser(tx: MatchingTx, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "User" WHERE id = CAST(${userId} AS uuid) FOR UPDATE
  `;
  if (rows[0] === undefined) {
    throw new MatchPersistError('user_not_found', 'Email owner was not found');
  }
}

export function parseExtraction(value: Prisma.JsonValue | null): ExtractionV1 {
  const parsed = ExtractionV1.safeParse(value);
  if (!parsed.success) {
    throw new MatchPersistError('invalid_extraction', 'Stored extraction is missing or invalid');
  }
  return parsed.data;
}

export async function createApplication(
  tx: MatchingTx,
  email: { userId: string },
  extraction: ExtractionV1,
  needsReview: boolean,
): Promise<string> {
  const companyName = extraction.company;
  const companyNormalized = normalizeCompany(companyName);
  if (companyName === null || companyNormalized === null) {
    throw new MatchPersistError(
      'missing_company',
      'Cannot create an application without a company',
    );
  }
  const created = await tx.application.create({
    data: {
      userId: email.userId,
      origin: 'EMAIL',
      companyName,
      companyNormalized,
      jobTitle: extraction.jobTitle,
      jobTitleNormalized: normalizeJobTitle(extraction.jobTitle),
      jobReqId: extraction.jobReqId,
      location: extraction.location,
      employmentType: extraction.employmentType,
      source: extraction.applicationSource ?? 'UNKNOWN',
      applicationUrl: extraction.applicationUrl,
      salaryText: extraction.salaryText,
      needsReview,
    },
  });
  return created.id;
}

export async function fillNullApplicationFields(
  tx: MatchingTx,
  applicationId: string,
  userId: string,
  extraction: ExtractionV1,
): Promise<void> {
  const application = await assertOwnedApplication(tx, applicationId, userId);
  const data: Prisma.ApplicationUpdateInput = {};

  if (application.jobTitle === null && extraction.jobTitle !== null) {
    data.jobTitle = extraction.jobTitle;
    data.jobTitleNormalized = normalizeJobTitle(extraction.jobTitle);
    if (application.needsReview) data.needsReview = false;
  }
  if (application.jobReqId === null && extraction.jobReqId !== null) {
    data.jobReqId = extraction.jobReqId;
  }
  if (application.location === null && extraction.location !== null) {
    data.location = extraction.location;
  }
  if (application.employmentType === null && extraction.employmentType !== null) {
    data.employmentType = extraction.employmentType;
  }
  if (application.source === 'UNKNOWN' && extraction.applicationSource !== null) {
    data.source = extraction.applicationSource;
  }
  if (application.applicationUrl === null && extraction.applicationUrl !== null) {
    data.applicationUrl = extraction.applicationUrl;
  }
  if (application.salaryText === null && extraction.salaryText !== null) {
    data.salaryText = extraction.salaryText;
  }

  if (Object.keys(data).length === 0) return;
  await tx.application.update({
    where: { id: applicationId },
    data,
  });
}

export async function appendEmailEvent(
  tx: MatchingTx,
  email: { id: string; userId: string },
  extraction: ExtractionV1,
  applicationId: string,
  occurredAt: Date,
): Promise<void> {
  const type = eventTypeFor(extraction.category);
  await tx.applicationEvent.create({
    data: {
      userId: email.userId,
      applicationId,
      type,
      source: 'EMAIL',
      statusEffect: statusEffectFor(type),
      occurredAt,
      emailMessageId: email.id,
      details: eventDetails(extraction),
    },
  });
}

export async function upsertRecruiter(
  tx: MatchingTx,
  userId: string,
  applicationId: string,
  extraction: ExtractionV1,
): Promise<void> {
  const recruiter = extraction.recruiter;
  if (recruiter === null) return;
  const email = normalizeEmail(recruiter.email);
  const name = recruiter.name?.trim() ?? null;
  if (email === null && (name === null || name.length === 0)) return;

  if (email !== null) {
    const existing = await tx.applicationContact.findUnique({
      where: { applicationId_email: { applicationId, email } },
    });
    if (existing === null) {
      await tx.applicationContact.create({
        data: {
          userId,
          applicationId,
          email,
          name: name === null || name.length === 0 ? null : name,
          role: 'Recruiter',
        },
      });
      return;
    }
    if (existing.userId !== userId) {
      throw new MatchPersistError('tenant_mismatch', 'Contact belongs to another user');
    }
    if (existing.name === null && name !== null && name.length > 0) {
      await tx.applicationContact.update({
        where: { id: existing.id },
        data: { name },
      });
    }
    return;
  }

  const named = await tx.applicationContact.findFirst({
    where: { applicationId, userId, email: null, name },
  });
  if (named === null) {
    await tx.applicationContact.create({
      data: { userId, applicationId, email: null, name, role: 'Recruiter' },
    });
  }
}

export async function recomputeApplication(
  tx: MatchingTx,
  applicationId: string,
  userId: string,
): Promise<void> {
  await assertOwnedApplication(tx, applicationId, userId);
  const events = await tx.applicationEvent.findMany({
    where: { applicationId, userId },
    include: { emailMessage: { select: { extraction: true } } },
    orderBy: { occurredAt: 'asc' },
  });
  const derived = deriveStatus(events.map(toStatusEvent));
  await tx.application.update({
    where: { id: applicationId },
    data: {
      status: derived.status,
      statusSource: derived.statusSource,
      appliedAt: derived.appliedAt,
      firstResponseAt: derived.firstResponseAt,
      lastActivityAt: derived.lastActivityAt,
      reachedInterview: derived.reachedInterview,
      reachedOffer: derived.reachedOffer,
    },
  });
}

function toStatusEvent(event: {
  type: EventType;
  source: StatusEvent['source'];
  occurredAt: Date;
  voidedAt: Date | null;
  statusEffect: StatusEvent['statusEffect'];
  emailMessage: { extraction: Prisma.JsonValue | null } | null;
}): StatusEvent {
  const parsed = ExtractionV1.safeParse(event.emailMessage?.extraction ?? null);
  return {
    type: event.type,
    source: event.source,
    occurredAt: event.occurredAt,
    voidedAt: event.voidedAt,
    statusEffect: event.statusEffect,
    applicationDate: parsed.success ? parsed.data.applicationDate : null,
  };
}

export async function assertOwnedApplication(
  tx: MatchingTx,
  applicationId: string,
  userId: string,
) {
  const application = await tx.application.findFirst({
    where: { id: applicationId, userId },
  });
  if (application === null) {
    throw new MatchPersistError(
      'application_not_found',
      'Matched application is missing or belongs to another user',
    );
  }
  return application;
}

export async function markProcessed(
  tx: MatchingTx,
  emailMessageId: string,
  now: Date,
): Promise<void> {
  await tx.emailMessage.update({
    where: { id: emailMessageId },
    data: { status: 'PROCESSED', processedAt: now, lastErrorCode: null },
  });
}

async function markMatchReview(tx: MatchingTx, emailMessageId: string, now: Date): Promise<void> {
  await tx.emailMessage.update({
    where: { id: emailMessageId },
    data: { status: 'NEEDS_REVIEW', processedAt: now, lastErrorCode: 'match_needs_review' },
  });
}

async function assertNoEventWhileReviewPending(
  tx: MatchingTx,
  emailMessageId: string,
): Promise<void> {
  const event = await tx.applicationEvent.findUnique({ where: { emailMessageId } });
  if (event !== null) {
    throw new MatchPersistError(
      'review_event_conflict',
      'A pending match review cannot have an attached event',
    );
  }
}

async function ownedReviewCandidates(
  tx: MatchingTx,
  userId: string,
  candidates: readonly ScoredCandidate[],
): Promise<ScoredCandidate[]> {
  const ranked = [...candidates]
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.applicationId.localeCompare(right.applicationId);
    })
    .slice(0, REVIEW_CANDIDATE_LIMIT);

  for (const candidate of ranked) {
    await assertOwnedApplication(tx, candidate.applicationId, userId);
  }
  return ranked;
}

function parseStoredCandidates(value: Prisma.JsonValue): ScoredCandidate[] {
  if (!Array.isArray(value)) {
    throw new MatchPersistError('invalid_review', 'Stored match-review candidates are invalid');
  }
  return value.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new MatchPersistError('invalid_review', 'Stored match-review candidates are invalid');
    }
    const applicationId = entry['applicationId'];
    const score = entry['score'];
    const reasons = entry['reasons'];
    if (typeof applicationId !== 'string' || typeof score !== 'number' || !Array.isArray(reasons)) {
      throw new MatchPersistError('invalid_review', 'Stored match-review candidates are invalid');
    }
    return {
      applicationId,
      score,
      reasons: reasons.map(parseStoredReason),
    };
  });
}

function parseStoredReason(value: Prisma.JsonValue): MatchReason {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MatchPersistError('invalid_review', 'Stored match-review reasons are invalid');
  }
  const code = value['code'];
  const detail = value['detail'];
  if (typeof code !== 'string') {
    throw new MatchPersistError('invalid_review', 'Stored match-review reasons are invalid');
  }
  return detail === undefined || typeof detail !== 'string' ? { code } : { code, detail };
}

function eventTypeFor(category: ExtractionV1['category']): EventType {
  if (category === 'NOT_RELEVANT') {
    throw new MatchPersistError('invalid_category', 'NOT_RELEVANT emails are not matched');
  }
  return category;
}

function eventDetails(extraction: ExtractionV1): Prisma.InputJsonValue {
  return {
    applicationDate: extraction.applicationDate,
    assessment: extraction.assessment,
    interview: extraction.interview,
    nextSteps: extraction.nextSteps,
    instructions: extraction.instructions,
  };
}
