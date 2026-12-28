/**
 * Failures from triage or extraction. The message is fixed so a prompt, model response,
 * or API key cannot reach logs through the error text.
 */

export type AiFailureKind =
  | 'config'
  | 'refused'
  | 'empty'
  | 'malformed'
  | 'invalid'
  | 'rate_limited'
  | 'transient'
  | 'permanent';

export class AiClientError extends Error {
  readonly kind: AiFailureKind;
  readonly status: number;

  constructor(kind: AiFailureKind, status = 0) {
    super('AI request failed');
    this.name = 'AiClientError';
    this.kind = kind;
    this.status = status;
  }
}

export function classifyAiHttpFailure(status: number): AiFailureKind {
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'transient';
  return 'permanent';
}
