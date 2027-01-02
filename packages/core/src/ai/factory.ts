import type { AiClient } from './client.ts';
import { AiClientError } from './errors.ts';
import { createFakeAiClient, type FakeAiClientOptions } from './fake.ts';
import {
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_EXTRACT_MODEL,
  DEFAULT_OPENAI_TRIAGE_MODEL,
  createOpenAiClient,
} from './openai.ts';

export interface AiClientConfig {
  provider: 'openai' | 'fake';
  apiKey?: string | null;
  baseUrl?: string;
  triageModel?: string;
  extractModel?: string;
  fetch?: typeof fetch;
  fake?: FakeAiClientOptions;
}

export function createAiClient(config: AiClientConfig): AiClient {
  if (config.provider === 'fake') return createFakeAiClient(config.fake);
  const apiKey = config.apiKey?.trim() ?? '';
  if (apiKey.length === 0) throw new AiClientError('config');
  return createOpenAiClient({
    apiKey,
    baseUrl: config.baseUrl ?? DEFAULT_OPENAI_BASE_URL,
    triageModel: config.triageModel ?? DEFAULT_OPENAI_TRIAGE_MODEL,
    extractModel: config.extractModel ?? DEFAULT_OPENAI_EXTRACT_MODEL,
    fetch: config.fetch,
  });
}
