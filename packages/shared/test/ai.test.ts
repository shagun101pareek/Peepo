import { describe, expect, it } from 'vitest';
import { EXTRACTION_V1_VERSION, ExtractionV1, TRIAGE_V1_VERSION, TriageV1 } from '../src/index.ts';

const validExtraction = {
  category: 'INTERVIEW_INVITATION',
  categoryConfidence: 0.91,
  isActualApplicationEmail: true,
  company: 'Acme',
  jobTitle: 'Software Engineer',
  jobReqId: 'REQ-1042',
  location: 'Remote',
  employmentType: 'FULL_TIME',
  applicationDate: '2026-05-20',
  applicationSource: 'COMPANY_WEBSITE',
  applicationUrl: 'https://jobs.acme.example/apply/1042',
  salaryText: null,
  recruiter: { name: 'Jane Doe', email: 'jane.doe@acme.example' },
  assessment: null,
  interview: {
    startsAt: '2026-06-15T14:00:00.000Z',
    format: 'VIDEO',
    round: 'Onsite loop',
  },
  nextSteps: 'Join the video call',
  instructions: null,
};

describe('schema versions', () => {
  it('exports stable v1 identifiers', () => {
    expect(TRIAGE_V1_VERSION).toBe('triage-v1');
    expect(EXTRACTION_V1_VERSION).toBe('extract-v1');
  });
});

describe('TriageV1', () => {
  it('accepts a recruitment triage result', () => {
    expect(
      TriageV1.parse({
        isRecruitment: true,
        category: 'APPLICATION_RECEIVED',
        language: 'en',
        confidence: 0.86,
      }),
    ).toMatchObject({ category: 'APPLICATION_RECEIVED', isRecruitment: true });
  });

  it('rejects missing fields, invalid types and inconsistent recruitment flags', () => {
    expect(
      TriageV1.safeParse({ category: 'NOT_RELEVANT', language: 'en', confidence: 0.9 }).success,
    ).toBe(false);
    expect(
      TriageV1.safeParse({
        isRecruitment: true,
        category: 'NOT_RELEVANT',
        language: 'en',
        confidence: 0.9,
      }).success,
    ).toBe(false);
    expect(
      TriageV1.safeParse({
        isRecruitment: false,
        category: 'NOT_RELEVANT',
        language: 'en',
        confidence: 'high',
      }).success,
    ).toBe(false);
  });
});

describe('ExtractionV1', () => {
  it('accepts a fully populated extraction and explicit nulls', () => {
    expect(ExtractionV1.parse(validExtraction)).toEqual(validExtraction);
    expect(
      ExtractionV1.parse({
        ...validExtraction,
        company: null,
        jobTitle: null,
        jobReqId: null,
        location: null,
        employmentType: null,
        applicationDate: null,
        applicationSource: null,
        applicationUrl: null,
        recruiter: null,
        interview: null,
        nextSteps: null,
      }).company,
    ).toBeNull();
  });

  it('rejects missing fields and invalid types', () => {
    const missingCompany: Record<string, unknown> = { ...validExtraction };
    delete missingCompany['company'];
    expect(ExtractionV1.safeParse(missingCompany).success).toBe(false);
    expect(ExtractionV1.safeParse({ ...validExtraction, categoryConfidence: 1.4 }).success).toBe(
      false,
    );
    expect(
      ExtractionV1.safeParse({ ...validExtraction, applicationUrl: 'not-a-url' }).success,
    ).toBe(false);
    expect(
      ExtractionV1.safeParse({
        ...validExtraction,
        recruiter: { name: 'Jane', email: 'not-an-email' },
      }).success,
    ).toBe(false);
    expect(ExtractionV1.safeParse({ ...validExtraction, extra: true }).success).toBe(false);
  });
});
