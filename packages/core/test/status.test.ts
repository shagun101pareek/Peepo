import { describe, expect, it } from 'vitest';
import { deriveStatus, statusEffectFor, type StatusEvent } from '../src/index.ts';

function event(
  overrides: Partial<StatusEvent> & Pick<StatusEvent, 'type' | 'occurredAt'>,
): StatusEvent {
  return {
    source: 'EMAIL',
    voidedAt: null,
    statusEffect: statusEffectFor(overrides.type, overrides.statusEffect ?? null),
    applicationDate: null,
    ...overrides,
  };
}

describe('deriveStatus', () => {
  it('maps category effects and ignores voided events', () => {
    const derived = deriveStatus([
      event({ type: 'APPLICATION_RECEIVED', occurredAt: new Date('2026-05-01T00:00:00.000Z') }),
      event({
        type: 'INTERVIEW_INVITATION',
        occurredAt: new Date('2026-05-10T00:00:00.000Z'),
        voidedAt: new Date('2026-05-11T00:00:00.000Z'),
      }),
      event({ type: 'ASSESSMENT_INVITATION', occurredAt: new Date('2026-05-12T00:00:00.000Z') }),
    ]);
    expect(derived.status).toBe('ASSESSMENT');
    expect(derived.reachedInterview).toBe(false);
    expect(derived.appliedAt?.toISOString()).toBe('2026-05-01T00:00:00.000Z');
  });

  it('does not let a late confirmation regress interview or offer', () => {
    const derived = deriveStatus([
      event({ type: 'INTERVIEW_INVITATION', occurredAt: new Date('2026-05-10T00:00:00.000Z') }),
      event({ type: 'APPLICATION_RECEIVED', occurredAt: new Date('2026-05-12T00:00:00.000Z') }),
    ]);
    expect(derived.status).toBe('INTERVIEW');
    expect(derived.reachedInterview).toBe(true);
  });

  it('lets a manual status win until a newer email event arrives', () => {
    const manualWins = deriveStatus([
      event({ type: 'APPLICATION_RECEIVED', occurredAt: new Date('2026-05-01T00:00:00.000Z') }),
      event({
        type: 'MANUAL_STATUS_CHANGE',
        source: 'USER',
        statusEffect: 'ON_HOLD',
        occurredAt: new Date('2026-05-03T00:00:00.000Z'),
      }),
      event({ type: 'APPLICATION_RECEIVED', occurredAt: new Date('2026-05-02T00:00:00.000Z') }),
    ]);
    expect(manualWins).toMatchObject({ status: 'ON_HOLD', statusSource: 'MANUAL' });

    const emailWins = deriveStatus([
      event({
        type: 'MANUAL_STATUS_CHANGE',
        source: 'USER',
        statusEffect: 'ON_HOLD',
        occurredAt: new Date('2026-05-03T00:00:00.000Z'),
      }),
      event({ type: 'INTERVIEW_INVITATION', occurredAt: new Date('2026-05-04T00:00:00.000Z') }),
    ]);
    expect(emailWins).toMatchObject({ status: 'INTERVIEW', statusSource: 'DERIVED' });
  });

  it('uses extracted applicationDate, then first response after applying', () => {
    const derived = deriveStatus([
      event({
        type: 'APPLICATION_RECEIVED',
        occurredAt: new Date('2026-05-02T00:00:00.000Z'),
        applicationDate: '2026-05-01',
      }),
      event({ type: 'INTERVIEW_INVITATION', occurredAt: new Date('2026-05-20T00:00:00.000Z') }),
      event({ type: 'OFFER_RECEIVED', occurredAt: new Date('2026-05-28T00:00:00.000Z') }),
    ]);
    expect(derived.appliedAt?.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    expect(derived.firstResponseAt?.toISOString()).toBe('2026-05-20T00:00:00.000Z');
    expect(derived.lastActivityAt?.toISOString()).toBe('2026-05-28T00:00:00.000Z');
    expect(derived.reachedOffer).toBe(true);
    expect(derived.status).toBe('OFFER');
  });

  it('treats outreach as activity without a status effect', () => {
    const derived = deriveStatus([
      event({ type: 'RECRUITER_OUTREACH', occurredAt: new Date('2026-05-01T00:00:00.000Z') }),
    ]);
    expect(derived.status).toBe('APPLIED');
    expect(derived.firstResponseAt).toBeNull();
    expect(derived.lastActivityAt?.toISOString()).toBe('2026-05-01T00:00:00.000Z');
  });

  it('ignores user events when computing the first company response', () => {
    const derived = deriveStatus([
      event({ type: 'APPLICATION_RECEIVED', occurredAt: new Date('2026-05-01T00:00:00.000Z') }),
      event({
        type: 'MANUAL_STATUS_CHANGE',
        source: 'USER',
        statusEffect: 'ON_HOLD',
        occurredAt: new Date('2026-05-02T00:00:00.000Z'),
      }),
      event({ type: 'ASSESSMENT_INVITATION', occurredAt: new Date('2026-05-08T00:00:00.000Z') }),
    ]);
    expect(derived.firstResponseAt?.toISOString()).toBe('2026-05-08T00:00:00.000Z');
    expect(derived.status).toBe('ASSESSMENT');
  });

  it('returns empty derived fields when there are no events', () => {
    expect(deriveStatus([])).toEqual({
      status: 'APPLIED',
      statusSource: 'DERIVED',
      appliedAt: null,
      firstResponseAt: null,
      lastActivityAt: null,
      reachedInterview: false,
      reachedOffer: false,
    });
  });
});
