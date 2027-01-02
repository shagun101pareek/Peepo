import { describe, expect, it } from 'vitest';
import type { ExtractionV1 } from '@peepo/shared';
import {
  canCreateApplication,
  filterCandidates,
  matchApplication,
  normalizeCompany,
  normalizeJobTitle,
  titleSimilarity,
  type MatchCandidate,
  type MatchEmailMeta,
} from '../src/index.ts';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const USER = 'user-1';

const EMAIL: MatchEmailMeta = {
  userId: USER,
  providerThreadId: 'thread-1',
  fromAddress: 'jobs@acme.example',
  receivedAt: NOW,
};

function extraction(overrides: Partial<ExtractionV1> = {}): ExtractionV1 {
  return {
    category: 'INTERVIEW_INVITATION',
    categoryConfidence: 0.93,
    isActualApplicationEmail: true,
    company: 'Acme',
    jobTitle: 'Software Engineer',
    jobReqId: 'REQ-1042',
    location: null,
    employmentType: null,
    applicationDate: null,
    applicationSource: null,
    applicationUrl: null,
    salaryText: null,
    recruiter: { name: 'Riley Recruiter', email: 'recruiter@acme.example' },
    assessment: null,
    interview: null,
    nextSteps: null,
    instructions: null,
    ...overrides,
  };
}

function candidate(overrides: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    id: 'app-1',
    userId: USER,
    companyNormalized: 'acme',
    jobTitle: 'Software Engineer',
    jobTitleNormalized: 'software engineer',
    jobReqId: 'REQ-1042',
    status: 'APPLIED',
    lastActivityAt: new Date('2026-05-20T12:00:00.000Z'),
    mergedIntoId: null,
    threadIds: ['thread-other'],
    contactEmails: ['recruiter@acme.example'],
    senderAddresses: ['jobs@acme.example'],
    ...overrides,
  };
}

describe('normalization and title similarity', () => {
  it.each([
    ['Acme Inc.', 'acme'],
    ['ACME, LLC', 'acme'],
    ['Pied Piper', 'pied piper'],
    ['  ', null],
    [null, null],
  ])('normalizes company %j to %j', (input, expected) => {
    expect(normalizeCompany(input)).toBe(expected);
  });

  it.each([
    ['Sr. Software Engineer [REQ-9]', 'senior software engineer'],
    ['Software Engineer (R-12)', 'software engineer'],
    [null, null],
  ])('normalizes title %j to %j', (input, expected) => {
    expect(normalizeJobTitle(input)).toBe(expected);
  });

  it('scores identical, similar and dissimilar titles', () => {
    expect(titleSimilarity('Software Engineer', 'software engineer')).toBe(1);
    expect(titleSimilarity('Sr Software Engineer', 'Senior Software Engineer')).toBe(1);
    expect(titleSimilarity('Software Engineer', 'Product Manager')).toBeLessThan(0.5);
    expect(titleSimilarity('Software Engineer', null)).toBeNull();
    const mid = titleSimilarity('Software Engineer II', 'Software Engineer');
    expect(mid).toBeGreaterThanOrEqual(0.5);
    expect(mid).toBeLessThan(0.85);
  });

  it('normalizes the same company on repeated calls', () => {
    expect(normalizeCompany('Acme Inc.')).toBe('acme');
    expect(normalizeCompany('Acme Inc.')).toBe('acme');
  });
});

describe('candidate filtering', () => {
  it('never returns another user, a merged row, or an unrelated stale company', () => {
    const rows = filterCandidates(
      [
        candidate({ id: 'mine' }),
        candidate({ id: 'other-user', userId: 'user-2' }),
        candidate({ id: 'merged', mergedIntoId: 'app-9' }),
        candidate({
          id: 'other-company',
          companyNormalized: 'globex',
          threadIds: [],
          contactEmails: [],
        }),
        candidate({
          id: 'stale',
          lastActivityAt: new Date('2024-01-01T00:00:00.000Z'),
          threadIds: [],
          contactEmails: [],
        }),
      ],
      EMAIL,
      extraction(),
      NOW,
    );
    expect(rows.map((row) => row.id)).toEqual(['mine']);
  });

  it('keeps same-thread and same-contact candidates even when company differs', () => {
    const rows = filterCandidates(
      [
        candidate({
          id: 'thread',
          companyNormalized: 'globex',
          threadIds: ['thread-1'],
          contactEmails: [],
        }),
        candidate({
          id: 'contact',
          companyNormalized: 'globex',
          threadIds: [],
          contactEmails: ['recruiter@acme.example'],
        }),
      ],
      EMAIL,
      extraction(),
      NOW,
    );
    expect(rows.map((row) => row.id).sort()).toEqual(['contact', 'thread']);
  });
});

describe('hard rules and decisions', () => {
  it.each([
    {
      name: 'H1 attaches a same-thread candidate without conflict',
      candidates: [candidate({ threadIds: ['thread-1'], jobReqId: 'REQ-1042' })],
      extraction: extraction(),
      action: 'attach',
    },
    {
      name: 'H1 does not attach when the reused thread has a req-id conflict',
      candidates: [candidate({ threadIds: ['thread-1'], jobReqId: 'REQ-9999' })],
      extraction: extraction({ jobReqId: 'REQ-1042' }),
      action: 'create',
    },
    {
      name: 'H1 does not attach when the reused thread has a title conflict',
      candidates: [
        candidate({
          threadIds: ['thread-1'],
          jobReqId: null,
          jobTitle: 'Product Manager',
          jobTitleNormalized: 'product manager',
        }),
      ],
      extraction: extraction({ jobReqId: null }),
      action: 'create',
    },
    {
      name: 'H2 attaches on company plus req id',
      candidates: [candidate({ threadIds: [], jobReqId: 'req-1042' })],
      extraction: extraction({ recruiter: null }),
      action: 'attach',
    },
    {
      name: 'H3 blocks a different req id at the same company',
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: 'REQ-1',
          contactEmails: [],
          senderAddresses: [],
        }),
      ],
      extraction: extraction({ jobReqId: 'REQ-2', recruiter: null }),
      action: 'create',
    },
    {
      name: 'H4 blocks a dissimilar title at the same company',
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: null,
          jobTitle: 'Product Manager',
          jobTitleNormalized: 'product manager',
          contactEmails: [],
          senderAddresses: [],
        }),
      ],
      extraction: extraction({ jobReqId: null, recruiter: null }),
      action: 'create',
    },
  ])('$name', ({ candidates, extraction: extracted, action }) => {
    expect(
      matchApplication({
        email: EMAIL,
        extraction: extracted,
        candidates,
        now: NOW,
      }).action,
    ).toBe(action);
  });

  it('sends multiple same-thread or same-req-id candidates to match review', () => {
    const threadReview = matchApplication({
      email: EMAIL,
      extraction: extraction({ jobReqId: null }),
      candidates: [
        candidate({ id: 'a', threadIds: ['thread-1'], jobReqId: null }),
        candidate({ id: 'b', threadIds: ['thread-1'], jobReqId: null }),
      ],
      now: NOW,
    });
    expect(threadReview).toMatchObject({ action: 'review', kind: 'match' });

    const reqReview = matchApplication({
      email: EMAIL,
      extraction: extraction({ recruiter: null }),
      candidates: [
        candidate({ id: 'a', threadIds: [], jobReqId: 'REQ-1042' }),
        candidate({ id: 'b', threadIds: [], jobReqId: 'REQ-1042' }),
      ],
      now: NOW,
    });
    expect(reqReview).toMatchObject({ action: 'review', kind: 'match' });
  });

  it('reviews a mid-band title plus contact, and creates when the mid-band title is the only signal', () => {
    const midTitle = 'Software Engineer II';
    const midOnly = matchApplication({
      email: { ...EMAIL, fromAddress: 'unknown@acme.example' },
      extraction: extraction({ jobTitle: midTitle, jobReqId: null, recruiter: null }),
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: null,
          contactEmails: [],
          senderAddresses: [],
        }),
      ],
      now: NOW,
    });
    expect(midOnly.action).toBe('create');

    const midPlusContact = matchApplication({
      email: { ...EMAIL, fromAddress: 'unknown@acme.example' },
      extraction: extraction({ jobTitle: midTitle, jobReqId: null }),
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: null,
          senderAddresses: [],
        }),
      ],
      now: NOW,
    });
    expect(midPlusContact).toMatchObject({ action: 'review', kind: 'match' });
  });

  it('does not match across users even on the same thread', () => {
    const decision = matchApplication({
      email: EMAIL,
      extraction: extraction(),
      candidates: [candidate({ userId: 'user-2', threadIds: ['thread-1'] })],
      now: NOW,
    });
    expect(decision.action).toBe('create');
  });

  it('sends close or mid-band scores to match review, not extraction review', () => {
    const decision = matchApplication({
      email: EMAIL,
      extraction: extraction({ jobReqId: null, recruiter: null }),
      candidates: [
        candidate({
          id: 'a',
          threadIds: [],
          jobReqId: null,
          contactEmails: [],
          senderAddresses: [],
        }),
        candidate({
          id: 'b',
          threadIds: [],
          jobReqId: null,
          contactEmails: [],
          senderAddresses: ['other@acme.example'],
        }),
      ],
      now: NOW,
    });
    expect(decision).toMatchObject({ action: 'review', kind: 'match' });
    if (decision.action === 'review') {
      expect(decision.candidates).toHaveLength(2);
    }
  });

  it('attaches when title, contact and sender clear the attach threshold', () => {
    const decision = matchApplication({
      email: EMAIL,
      extraction: extraction({ jobReqId: null }),
      candidates: [candidate({ threadIds: [], jobReqId: null })],
      now: NOW,
    });
    expect(decision.action).toBe('attach');
  });

  it('uses the only-active-app rule when the extracted title is missing', () => {
    const decision = matchApplication({
      email: { ...EMAIL, fromAddress: 'unknown@acme.example' },
      extraction: extraction({ jobTitle: null, jobReqId: null, recruiter: null }),
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: null,
          contactEmails: [],
          senderAddresses: [],
        }),
      ],
      now: NOW,
    });
    expect(decision).toMatchObject({ action: 'review', kind: 'match' });
  });

  it('penalizes a stale terminal application', () => {
    const decision = matchApplication({
      email: EMAIL,
      extraction: extraction({ jobReqId: null, recruiter: null }),
      candidates: [
        candidate({
          threadIds: [],
          jobReqId: null,
          status: 'REJECTED',
          lastActivityAt: new Date('2026-01-01T00:00:00.000Z'),
          contactEmails: [],
          senderAddresses: [],
        }),
      ],
      now: NOW,
    });
    expect(decision.action).toBe('create');
  });
});

describe('creation guard and review distinction', () => {
  it.each([
    [extraction(), true],
    [extraction({ company: null }), false],
    [extraction({ isActualApplicationEmail: false }), false],
    [extraction({ category: 'RECRUITER_OUTREACH' }), false],
    [extraction({ category: 'ADDITIONAL_INFORMATION_REQUESTED' }), false],
    [extraction({ category: 'OTHER_RECRUITMENT' }), false],
    [extraction({ categoryConfidence: 0.69 }), false],
    [extraction({ category: 'APPLICATION_RECEIVED', jobTitle: null }), true],
  ])('creation guard %#', (value, expected) => {
    expect(canCreateApplication(value)).toBe(expected);
  });

  it('creates with needsReview when the title is missing', () => {
    expect(
      matchApplication({
        email: EMAIL,
        extraction: extraction({ jobTitle: null, jobReqId: null }),
        candidates: [],
        now: NOW,
      }),
    ).toEqual({ action: 'create', needsReview: true });
  });

  it('stores outreach as unattached and skips extraction-review rows', () => {
    expect(
      matchApplication({
        email: EMAIL,
        extraction: extraction({
          category: 'RECRUITER_OUTREACH',
          isActualApplicationEmail: false,
        }),
        candidates: [],
        now: NOW,
      }),
    ).toEqual({ action: 'unattached' });

    expect(
      matchApplication({
        email: EMAIL,
        extraction: extraction(),
        candidates: [candidate()],
        now: NOW,
        extractionState: 'needs_review',
      }),
    ).toEqual({ action: 'skip', reason: 'extraction_needs_review' });
  });

  it('never creates when company is missing', () => {
    expect(
      matchApplication({
        email: EMAIL,
        extraction: extraction({ company: null, jobReqId: null }),
        candidates: [],
        now: NOW,
      }),
    ).toEqual({ action: 'unattached' });
  });
});
