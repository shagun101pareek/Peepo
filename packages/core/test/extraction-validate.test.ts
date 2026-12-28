import { describe, expect, it } from 'vitest';
import {
  resolveApplicationDate,
  resolveDateTime,
  validateExtraction,
  validateTriage,
  type ExtractionSource,
} from '../src/index.ts';

const RECEIVED = new Date('2026-06-02T02:00:00.000Z');

const SOURCE: ExtractionSource = {
  subject: 'Interview invitation from Acme',
  snippet: 'Please join us Thursday',
  bodyText:
    'Acme would like to interview you for REQ-1042. Apply at https://jobs.acme.example/apply/1042. Contact jane.doe@acme.example.',
  fromName: 'Acme Recruiting',
  fromAddress: 'jobs@greenhouse.io',
  receivedAt: RECEIVED,
  timeZone: 'America/New_York',
};

function extraction(overrides: Record<string, unknown> = {}) {
  return {
    category: 'INTERVIEW_INVITATION',
    categoryConfidence: 0.92,
    isActualApplicationEmail: true,
    company: 'Acme',
    jobTitle: 'Software Engineer',
    jobReqId: 'REQ-1042',
    location: null,
    employmentType: null,
    applicationDate: '2026-05-20',
    applicationSource: null,
    applicationUrl: 'https://jobs.acme.example/apply/1042',
    salaryText: null,
    recruiter: { name: 'Jane Doe', email: 'jane.doe@acme.example' },
    assessment: null,
    interview: {
      startsAt: '2026-06-15T14:00:00.000Z',
      format: 'VIDEO',
      round: null,
    },
    nextSteps: null,
    instructions: null,
    ...overrides,
  };
}

describe('validateTriage', () => {
  it('accepts valid triage output and rejects invalid payloads', () => {
    expect(
      validateTriage({
        isRecruitment: false,
        category: 'NOT_RELEVANT',
        language: 'en',
        confidence: 0.95,
      }).status,
    ).toBe('accepted');
    expect(validateTriage({ isRecruitment: true }).status).toBe('invalid');
  });
});

describe('validateExtraction', () => {
  it('accepts grounded extraction with ISO dates', () => {
    const result = validateExtraction(extraction(), SOURCE, {
      isRecruitment: true,
      category: 'INTERVIEW_INVITATION',
      language: 'en',
      confidence: 0.9,
    });
    expect(result.status).toBe('accepted');
    expect(result.schemaVersion).toBe('extract-v1');
    expect(result.extraction?.company).toBe('Acme');
    expect(result.reviewReasons).toEqual([]);
  });

  it('treats blank optional strings as null', () => {
    const result = validateExtraction(extraction({ jobTitle: '  ', salaryText: '' }), SOURCE);
    expect(result.status).toBe('accepted');
    expect(result.extraction?.jobTitle).toBeNull();
    expect(result.extraction?.salaryText).toBeNull();
  });

  it('returns invalid for missing fields and invalid types without echoing source text', () => {
    const missing: Record<string, unknown> = extraction();
    delete missing['company'];
    const invalid = validateExtraction({ ...extraction(), categoryConfidence: 'high' }, SOURCE);
    const absent = validateExtraction(missing, SOURCE);
    expect(invalid.status).toBe('invalid');
    expect(absent.status).toBe('invalid');
    expect(invalid.extraction).toBeNull();
    expect(JSON.stringify(invalid)).not.toContain(SOURCE.bodyText);
    expect(JSON.stringify(absent.issues)).not.toContain('REQ-1042');
  });

  it('nulls ungrounded critical claims and marks the result for review', () => {
    const result = validateExtraction(
      extraction({
        company: 'Globex',
        jobReqId: 'REQ-9999',
        applicationUrl: 'https://evil.example/phish',
        recruiter: { name: 'Jane Doe', email: 'invented@globex.example' },
      }),
      SOURCE,
    );
    expect(result.status).toBe('needs_review');
    expect(result.extraction).toMatchObject({
      company: null,
      jobReqId: null,
      applicationUrl: null,
      recruiter: { name: 'Jane Doe', email: null },
    });
    expect(result.reviewReasons).toEqual(
      expect.arrayContaining(['critical_field_ungrounded', 'recruitment_missing_company']),
    );
    expect(result.issues.map((issue) => issue.field).sort()).toEqual([
      'applicationUrl',
      'company',
      'jobReqId',
      'recruiter.email',
    ]);
  });

  it('does not treat an ATS sender domain as company identity', () => {
    const result = validateExtraction(extraction({ company: 'Greenhouse' }), {
      ...SOURCE,
      subject: 'Your application',
      snippet: 'Thanks for applying',
      bodyText: 'We received your application.',
      fromName: 'Greenhouse',
      fromAddress: 'noreply@greenhouse.io',
    });
    expect(result.extraction?.company).toBe('Greenhouse');

    const ungrounded = validateExtraction(extraction({ company: 'Greenhouse' }), {
      ...SOURCE,
      subject: 'Your application',
      snippet: 'Thanks for applying',
      bodyText: 'We received your application.',
      fromName: 'Careers',
      fromAddress: 'noreply@greenhouse.io',
    });
    expect(ungrounded.extraction?.company).toBeNull();
    expect(ungrounded.reviewReasons).toContain('recruitment_missing_company');
  });

  it('grounds company from a non-ATS sender domain', () => {
    const result = validateExtraction(
      extraction({
        company: 'Acme',
        jobReqId: null,
        applicationUrl: null,
        recruiter: null,
      }),
      {
        ...SOURCE,
        subject: 'Interview invitation',
        snippet: 'Please join us',
        bodyText: 'We would like to interview you.',
        fromName: 'Talent Team',
        fromAddress: 'jobs@acme.com',
      },
    );
    expect(result.status).toBe('accepted');
    expect(result.extraction?.company).toBe('Acme');
  });

  it('resolves relative dates in the user timezone and drops dates outside the sanity window', () => {
    const relative = validateExtraction(
      extraction({
        applicationDate: 'tomorrow',
        interview: { startsAt: 'tomorrow', format: 'PHONE', round: null },
      }),
      SOURCE,
    );
    expect(relative.extraction?.applicationDate).toBe('2026-06-02');
    expect(relative.extraction?.interview?.startsAt).toMatch(/^2026-06-02T00:00:00/);
    expect(relative.issues).toEqual(
      expect.arrayContaining([
        { field: 'applicationDate', code: 'relative_date_resolved' },
        { field: 'interview.startsAt', code: 'relative_date_resolved' },
      ]),
    );

    const stale = validateExtraction(extraction({ applicationDate: '2020-01-01' }), SOURCE);
    expect(stale.extraction?.applicationDate).toBeNull();
    expect(stale.issues).toContainEqual({ field: 'applicationDate', code: 'date_out_of_range' });
  });

  it('flags triage/extract disagreement and low confidence for review', () => {
    const conflict = validateExtraction(extraction({ categoryConfidence: 0.95 }), SOURCE, {
      isRecruitment: false,
      category: 'NOT_RELEVANT',
      language: 'en',
      confidence: 0.93,
    });
    expect(conflict.status).toBe('needs_review');
    expect(conflict.reviewReasons).toContain('triage_extract_conflict');

    const uncertain = validateExtraction(extraction({ categoryConfidence: 0.4 }), SOURCE, {
      isRecruitment: true,
      category: 'INTERVIEW_INVITATION',
      language: 'en',
      confidence: 0.55,
    });
    expect(uncertain.reviewReasons).toContain('low_confidence');
  });
});

describe('date resolution', () => {
  it('uses the user timezone when resolving tomorrow', () => {
    expect(resolveApplicationDate('tomorrow', RECEIVED, 'America/New_York').value).toBe(
      '2026-06-02',
    );
    expect(resolveApplicationDate('tomorrow', RECEIVED, 'UTC').value).toBe('2026-06-03');
  });

  it('keeps offset datetimes and rejects unparseable phrases', () => {
    expect(resolveDateTime('2026-06-15T10:00:00-04:00', RECEIVED, 'America/New_York').value).toBe(
      '2026-06-15T10:00:00-04:00',
    );
    expect(resolveApplicationDate('sometime soon', RECEIVED, 'UTC')).toMatchObject({
      value: null,
      unparseable: true,
    });
  });
});
