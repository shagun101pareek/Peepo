import type { ExtractionV1, TriageV1 } from '@peepo/shared';
import type { AiClient } from './client.ts';
import { parseExtractionOutput, parseTriageOutput } from './parse.ts';

export const DEFAULT_FAKE_TRIAGE: TriageV1 = {
  isRecruitment: false,
  category: 'NOT_RELEVANT',
  language: 'en',
  confidence: 0.99,
};

export const DEFAULT_FAKE_EXTRACTION: ExtractionV1 = {
  category: 'NOT_RELEVANT',
  categoryConfidence: 0.99,
  isActualApplicationEmail: false,
  company: null,
  jobTitle: null,
  jobReqId: null,
  location: null,
  employmentType: null,
  applicationDate: null,
  applicationSource: null,
  applicationUrl: null,
  salaryText: null,
  recruiter: null,
  assessment: null,
  interview: null,
  nextSteps: null,
  instructions: null,
};

export interface FakeAiClientOptions {
  triage?: unknown;
  extract?: unknown;
}

/** Deterministic provider for tests. Outputs still pass through schema and grounding checks. */
export function createFakeAiClient(options: FakeAiClientOptions = {}): AiClient {
  return {
    triage(input) {
      try {
        return Promise.resolve(
          parseTriageOutput(resolveFake(options.triage, input, DEFAULT_FAKE_TRIAGE)),
        );
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error('AI request failed'));
      }
    },
    extract(input) {
      try {
        return Promise.resolve(
          parseExtractionOutput(
            resolveFake(options.extract, input, DEFAULT_FAKE_EXTRACTION),
            input,
          ),
        );
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error('AI request failed'));
      }
    },
  };
}

function resolveFake(value: unknown, input: unknown, fallback: unknown): unknown {
  if (typeof value === 'function') return (value as (input: unknown) => unknown)(input);
  return value ?? fallback;
}
