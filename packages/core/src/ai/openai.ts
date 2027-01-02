import type { ExtractionV1, ExtractionValidationResult, TriageV1 } from '@peepo/shared';
import type { AiClient, ExtractInput, TriageInput } from './client.ts';
import { AiClientError, classifyAiHttpFailure } from './errors.ts';
import {
  parseExtractionOutput,
  parseExtractionValidation,
  parseTriageOutput,
  readStructuredContent,
} from './parse.ts';
import {
  EXTRACT_SYSTEM_PROMPT,
  TRIAGE_SYSTEM_PROMPT,
  extractUserPrompt,
  triageUserPrompt,
} from './prompts.ts';
import { extractionJsonSchema, triageJsonSchema } from './schema.ts';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_TRIAGE_MODEL = 'gpt-5-nano';
export const DEFAULT_OPENAI_EXTRACT_MODEL = 'gpt-5-mini';

export function createOpenAiClient(options: {
  apiKey: string;
  baseUrl?: string;
  triageModel?: string;
  extractModel?: string;
  fetch?: typeof fetch;
}): AiClient {
  if (options.apiKey.trim().length === 0) throw new AiClientError('config');
  const fetchImpl = options.fetch ?? fetch;
  const baseUrl = (options.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/$/, '');
  const triageModel = options.triageModel ?? DEFAULT_OPENAI_TRIAGE_MODEL;
  const extractModel = options.extractModel ?? DEFAULT_OPENAI_EXTRACT_MODEL;

  async function complete(
    model: string,
    system: string,
    user: string,
    schemaName: string,
    schema: Record<string, unknown>,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          store: false,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: { name: schemaName, strict: true, schema },
          },
        }),
      });
    } catch {
      throw new AiClientError('transient', 0);
    }

    const json: unknown = await response.json().catch(() => undefined);
    if (response.status !== 200) {
      throw new AiClientError(classifyAiHttpFailure(response.status), response.status);
    }
    if (json === undefined) throw new AiClientError('malformed', response.status);
    return readStructuredContent(json);
  }

  return {
    async triage(input: TriageInput): Promise<TriageV1> {
      const raw = await complete(
        triageModel,
        TRIAGE_SYSTEM_PROMPT,
        triageUserPrompt(input),
        'triage_v1',
        triageJsonSchema(),
      );
      return parseTriageOutput(raw);
    },

    async extract(input: ExtractInput): Promise<ExtractionV1> {
      const raw = await complete(
        extractModel,
        EXTRACT_SYSTEM_PROMPT,
        extractUserPrompt(input),
        'extract_v1',
        extractionJsonSchema(),
      );
      return parseExtractionOutput(raw, input);
    },

    async extractValidated(
      input: ExtractInput,
      triage: TriageV1 | null = null,
    ): Promise<ExtractionValidationResult> {
      const raw = await complete(
        extractModel,
        EXTRACT_SYSTEM_PROMPT,
        extractUserPrompt(input),
        'extract_v1',
        extractionJsonSchema(),
      );
      return parseExtractionValidation(raw, input, triage);
    },
  };
}
