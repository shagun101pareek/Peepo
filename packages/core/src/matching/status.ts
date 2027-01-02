import type { ApplicationStatus, EventType } from '@peepo/shared';
import { NON_REGRESSING_FROM_APPLIED } from './constants.ts';
import type { DerivedStatus, StatusEvent } from './types.ts';

const STATUS_EFFECT: Partial<Record<EventType, ApplicationStatus>> = {
  APPLICATION_RECEIVED: 'APPLIED',
  APPLICATION_SHORTLISTED: 'UNDER_REVIEW',
  ASSESSMENT_COMPLETED: 'UNDER_REVIEW',
  INTERVIEW_COMPLETED: 'UNDER_REVIEW',
  ASSESSMENT_INVITATION: 'ASSESSMENT',
  INTERVIEW_INVITATION: 'INTERVIEW',
  INTERVIEW_RESCHEDULED: 'INTERVIEW',
  OFFER_RECEIVED: 'OFFER',
  OFFER_ACCEPTED: 'HIRED',
  OFFER_DECLINED: 'WITHDRAWN',
  APPLICATION_REJECTED: 'REJECTED',
};

const INTERVIEW_EVENTS: ReadonlySet<EventType> = new Set([
  'INTERVIEW_INVITATION',
  'INTERVIEW_RESCHEDULED',
  'INTERVIEW_COMPLETED',
]);

const OFFER_EVENTS: ReadonlySet<EventType> = new Set([
  'OFFER_RECEIVED',
  'OFFER_ACCEPTED',
  'OFFER_DECLINED',
]);

export function statusEffectFor(
  type: EventType,
  chosen: ApplicationStatus | null = null,
): ApplicationStatus | null {
  if (type === 'MANUAL_STATUS_CHANGE') return chosen;
  return STATUS_EFFECT[type] ?? null;
}

/**
 * Derives cached application status from append-only events.
 * Manual changes win until a newer email event arrives. Applied never regresses
 * Assessment, Interview or Offer.
 */
export function deriveStatus(events: readonly StatusEvent[]): DerivedStatus {
  const active = events
    .filter((event) => event.voidedAt === null)
    .slice()
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());

  let status: ApplicationStatus = 'APPLIED';
  let statusSource: DerivedStatus['statusSource'] = 'DERIVED';

  for (const event of active) {
    const effect = event.statusEffect ?? statusEffectFor(event.type);
    if (effect === null) continue;
    if (event.type === 'MANUAL_STATUS_CHANGE' || event.source === 'USER') {
      status = effect;
      statusSource = 'MANUAL';
      continue;
    }
    if (effect === 'APPLIED' && NON_REGRESSING_FROM_APPLIED.has(status)) {
      continue;
    }
    status = effect;
    statusSource = 'DERIVED';
  }

  const appliedAt = resolveAppliedAt(active);
  return {
    status,
    statusSource,
    appliedAt,
    firstResponseAt: resolveFirstResponseAt(active, appliedAt),
    lastActivityAt: active.at(-1)?.occurredAt ?? null,
    reachedInterview: active.some((event) => INTERVIEW_EVENTS.has(event.type)),
    reachedOffer: active.some((event) => OFFER_EVENTS.has(event.type)),
  };
}

function resolveAppliedAt(events: readonly StatusEvent[]): Date | null {
  const extracted = events
    .map((event) => event.applicationDate)
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .sort();
  const firstExtracted = extracted[0];
  if (firstExtracted !== undefined) return dateOnlyUtc(firstExtracted);

  const received = events.find((event) => event.type === 'APPLICATION_RECEIVED');
  if (received !== undefined) return received.occurredAt;
  return events[0]?.occurredAt ?? null;
}

function resolveFirstResponseAt(
  events: readonly StatusEvent[],
  appliedAt: Date | null,
): Date | null {
  if (appliedAt === null) return null;
  const response = events.find(
    (event) =>
      event.source === 'EMAIL' &&
      event.type !== 'APPLICATION_RECEIVED' &&
      event.occurredAt.getTime() > appliedAt.getTime(),
  );
  return response?.occurredAt ?? null;
}

function dateOnlyUtc(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}
