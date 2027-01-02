import type { ExtractionV1, TriageV1 } from '@peepo/shared';
import type { AiClient, ExtractInput, TriageInput } from '../ai/client.ts';
import { AiClientError } from '../ai/errors.ts';
import { parseExtractionValidation, parseTriageOutput } from '../ai/parse.ts';
import { fixtureByExtractKey, fixtureByTriageKey } from './fixtures.ts';

/**
 * Offline stand-in for evaluation. It returns the labeled gold output for a fixture
 * and still runs schema/grounding checks. Unknown inputs fail without echoing content.
 */
export function createReplayAiClient(): AiClient {
  return {
    triage(input: TriageInput) {
      return settle(() => parseTriageOutput(goldTriage(input)));
    },
    extract(input: ExtractInput) {
      return settle(() => {
        const result = parseExtractionValidation(goldExtraction(input), input);
        if (result.extraction === null) throw new AiClientError('invalid');
        return result.extraction;
      });
    },
    extractValidated(input: ExtractInput, triage: TriageV1 | null = null) {
      return settle(() => parseExtractionValidation(goldExtraction(input), input, triage));
    },
  };
}

function goldTriage(input: TriageInput): TriageV1 {
  const fixture = fixtureByTriageKey(input.from, input.subject, input.snippet);
  if (fixture === undefined) throw new AiClientError('invalid');
  return fixture.goldTriage;
}

function goldExtraction(input: ExtractInput): ExtractionV1 {
  const fixture = fixtureByExtractKey(input.from, input.subject, input.bodyText);
  if (fixture === undefined || fixture.goldExtraction === null) throw new AiClientError('invalid');
  return fixture.goldExtraction;
}

function settle<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (err) {
    if (err instanceof AiClientError) return Promise.reject(err);
    return Promise.reject(new AiClientError('invalid'));
  }
}
