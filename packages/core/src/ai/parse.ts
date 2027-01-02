import type { ExtractionV1, ExtractionValidationResult, TriageV1 } from '@peepo/shared';
import { parseAddressHeader } from '../mail/gmail/headers.ts';
import type { ExtractInput } from './client.ts';
import { AiClientError } from './errors.ts';
import { validateExtraction, validateTriage } from './validate.ts';

export function parseTriageOutput(raw: unknown): TriageV1 {
  const result = validateTriage(raw);
  if (result.status !== 'accepted' || result.triage === null) {
    throw new AiClientError('invalid');
  }
  return result.triage;
}

export function parseExtractionOutput(
  raw: unknown,
  input: ExtractInput,
  triage: TriageV1 | null = null,
): ExtractionV1 {
  const result = parseExtractionValidation(raw, input, triage);
  if (result.extraction === null) throw new AiClientError('invalid');
  return result.extraction;
}

export function parseExtractionValidation(
  raw: unknown,
  input: ExtractInput,
  triage: TriageV1 | null = null,
): ExtractionValidationResult {
  const from = parseAddressHeader(input.from);
  const result = validateExtraction(
    raw,
    {
      subject: input.subject,
      snippet: input.snippet,
      bodyText: input.bodyText,
      fromName: from.name,
      fromAddress: from.email,
      receivedAt: input.receivedAt,
      timeZone: input.timeZone,
    },
    triage,
  );
  if (result.status === 'invalid' || result.extraction === null) {
    throw new AiClientError('invalid');
  }
  return result;
}

export function readStructuredContent(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) throw new AiClientError('malformed');
  const choices = (body as Record<string, unknown>)['choices'];
  if (!Array.isArray(choices) || choices.length === 0) throw new AiClientError('empty');
  const first: unknown = choices[0];
  if (typeof first !== 'object' || first === null) throw new AiClientError('malformed');
  const choice = first as Record<string, unknown>;
  const finishReason = choice['finish_reason'];
  if (finishReason === 'length') throw new AiClientError('malformed');
  if (finishReason === 'content_filter') throw new AiClientError('refused');

  const message = choice['message'];
  if (typeof message !== 'object' || message === null) throw new AiClientError('empty');
  const row = message as Record<string, unknown>;
  const refusal = row['refusal'];
  if (typeof refusal === 'string' && refusal.trim().length > 0) {
    throw new AiClientError('refused');
  }
  const content = row['content'];
  if (content === null || content === undefined) throw new AiClientError('empty');
  if (typeof content === 'object') return content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new AiClientError('empty');
  }
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new AiClientError('malformed');
  }
}
