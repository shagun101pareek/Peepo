import type { ExtractionV1, TriageV1 } from '@peepo/shared';
import type { AiClient, ExtractInput } from './client.ts';
import { AiClientError } from './errors.ts';
import { parseExtractionOutput, parseExtractionValidation, parseTriageOutput } from './parse.ts';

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
  /** A fixed value, or a function of the call input. Invalid values fail schema checks. */
  triage?: unknown;
  extract?: unknown;
}

/** Deterministic provider for tests. Outputs still pass through schema and grounding checks. */
export function createFakeAiClient(options: FakeAiClientOptions = {}): AiClient {
  return {
    triage(input) {
      return settle(() =>
        parseTriageOutput(resolveFake(options.triage, input, DEFAULT_FAKE_TRIAGE)),
      );
    },
    extract(input) {
      return settle(() =>
        parseExtractionOutput(resolveFake(options.extract, input, DEFAULT_FAKE_EXTRACTION), input),
      );
    },
    extractValidated(input: ExtractInput, triage: TriageV1 | null = null) {
      return settle(() =>
        parseExtractionValidation(
          resolveFake(options.extract, input, DEFAULT_FAKE_EXTRACTION),
          input,
          triage,
        ),
      );
    },
  };
}

function resolveFake(value: unknown, input: unknown, fallback: unknown): unknown {
  if (typeof value === 'function') return (value as (input: unknown) => unknown)(input);
  return value ?? fallback;
}

function settle<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (err) {
    if (err instanceof AiClientError) return Promise.reject(err);
    return Promise.reject(new AiClientError('invalid'));
  }
}
