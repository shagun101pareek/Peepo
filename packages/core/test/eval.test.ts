import { describe, expect, it } from 'vitest';
import { EmailCategory } from '@peepo/shared';
import { createFakeAiClient } from '../src/ai/fake.ts';
import { validateExtraction } from '../src/ai/validate.ts';
import { EVAL_FIXTURES } from '../src/eval/fixtures.ts';
import { createReplayAiClient } from '../src/eval/replay.ts';
import { formatEvalReport, runEvaluation } from '../src/eval/run.ts';
import { parseAddressHeader } from '../src/mail/gmail/headers.ts';

describe('evaluation fixtures', () => {
  it('contains 100+ anonymized fixtures covering every category and lookalikes', () => {
    expect(EVAL_FIXTURES.length).toBeGreaterThanOrEqual(100);
    const ids = EVAL_FIXTURES.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);

    const categories = new Set(EVAL_FIXTURES.map((fixture) => fixture.goldTriage.category));
    for (const category of EmailCategory.options) {
      expect(categories.has(category)).toBe(true);
    }
    expect(EVAL_FIXTURES.some((fixture) => fixture.tags.includes('job-alert'))).toBe(true);
    expect(EVAL_FIXTURES.some((fixture) => fixture.tags.includes('job-board-confirmation'))).toBe(
      true,
    );
    expect(
      EVAL_FIXTURES.every(
        (fixture) =>
          fixture.from.includes('.example') ||
          fixture.from.includes('@example.com') ||
          fixture.from.includes('@greenhouse.io'),
      ),
    ).toBe(true);
    expect(JSON.stringify(EVAL_FIXTURES)).not.toMatch(/@(gmail|yahoo|outlook)\./i);
  });

  it('keeps gold extractions grounded in the fixture text', () => {
    for (const fixture of EVAL_FIXTURES) {
      if (fixture.goldExtraction === null) continue;
      const from = parseAddressHeader(fixture.from);
      const result = validateExtraction(
        fixture.goldExtraction,
        {
          subject: fixture.subject,
          snippet: fixture.snippet,
          bodyText: fixture.bodyText,
          fromName: from.name,
          fromAddress: from.email,
          receivedAt: new Date(fixture.receivedAt),
          timeZone: fixture.timeZone,
        },
        fixture.goldTriage,
      );
      expect(result.extraction, fixture.id).not.toBeNull();
      if (fixture.id === 'missing-company-ats') {
        expect(result.status).toBe('needs_review');
        expect(result.extraction?.company).toBeNull();
        continue;
      }
      if (fixture.id === 'low-confidence-not-relevant') {
        expect(result.status).toBe('needs_review');
        expect(result.reviewReasons).toContain('triage_extract_conflict');
        continue;
      }
      expect(result.status, fixture.id).toBe('accepted');
      expect(result.extraction?.company, fixture.id).toBe(fixture.goldExtraction.company);
    }
  });
});

describe('runEvaluation', () => {
  it('scores offline fake replay without printing fixture bodies', async () => {
    const report = await runEvaluation({ client: createReplayAiClient(), provider: 'fake' });
    expect(report.fixtureCount).toBeGreaterThanOrEqual(100);
    expect(report.triage.recruitmentRecall).toBe(1);
    expect(report.triage.recruitmentPrecision).toBe(1);
    expect(report.triage.ignoreRecall).toBe(1);
    expect(report.extraction.meanFieldAccuracy).toBe(1);
    expect(report.failures).toEqual([]);
    const formatted = formatEvalReport(report);
    expect(formatted).toContain('triage recruitment recall: 1.000');
    expect(formatted).not.toContain('EVAL_BODY_');
    expect(formatted).not.toContain('Thank you for applying');
  });

  it('records triage and extraction failures without echoing source text', async () => {
    const fixture = EVAL_FIXTURES.find((row) => row.goldExtraction !== null);
    expect(fixture).toBeDefined();
    if (fixture === undefined) return;

    const report = await runEvaluation({
      provider: 'fake',
      fixtures: [fixture],
      client: createFakeAiClient({
        triage: { isRecruitment: true },
        extract: { category: 'INTERVIEW_INVITATION' },
      }),
    });
    expect(report.failures).toEqual([{ id: fixture.id, stage: 'triage', code: 'invalid' }]);
    expect(JSON.stringify(report)).not.toContain(fixture.bodyText);

    const extractReport = await runEvaluation({
      provider: 'fake',
      fixtures: [fixture],
      client: createFakeAiClient({
        triage: fixture.goldTriage,
        extract: { category: 'INTERVIEW_INVITATION' },
      }),
    });
    expect(extractReport.failures).toEqual([{ id: fixture.id, stage: 'extract', code: 'invalid' }]);
    expect(JSON.stringify(extractReport)).not.toContain(fixture.bodyText);
  });

  it('nulls ungrounded extraction fields during evaluation scoring', async () => {
    const fixture = EVAL_FIXTURES.find((row) => row.id.startsWith('interview_invitation-'));
    expect(fixture?.goldExtraction).toBeTruthy();
    if (fixture === undefined || fixture.goldExtraction === null) return;

    const report = await runEvaluation({
      provider: 'fake',
      fixtures: [fixture],
      client: createFakeAiClient({
        triage: fixture.goldTriage,
        extract: { ...fixture.goldExtraction, company: 'Invented Corp' },
      }),
    });
    expect(report.extraction.fieldAccuracy['company']?.correct).toBe(0);
    expect(report.extraction.needsReview).toBe(1);
  });
});
