import { EXTRACTION_V1_VERSION, TRIAGE_V1_VERSION } from '@peepo/shared';
import type { ExtractInput, TriageInput } from './client.ts';

export const TRIAGE_PROMPT_VERSION = TRIAGE_V1_VERSION;
export const EXTRACT_PROMPT_VERSION = EXTRACTION_V1_VERSION;

export const TRIAGE_SYSTEM_PROMPT = [
  'Classify whether the email is about the recipient’s job applications.',
  'Return JSON that matches the schema.',
  'Job alerts, newsletters and marketing are NOT_RELEVANT.',
  'Set isRecruitment to false only when category is NOT_RELEVANT.',
  'When unsure, treat the email as recruitment so extraction can decide.',
].join(' ');

export const EXTRACT_SYSTEM_PROMPT = [
  'Extract job-application facts from the email.',
  'Return JSON that matches the schema.',
  'Use null for anything not explicitly stated.',
  'Never infer a company from an ATS or job-board sender.',
  'Do not invent URLs, email addresses, requisition ids or dates.',
  'Job alerts listing roles the user has not applied to are NOT_RELEVANT.',
].join(' ');

export function triageUserPrompt(input: TriageInput): string {
  return JSON.stringify({
    from: input.from,
    subject: input.subject,
    snippet: input.snippet,
  });
}

export function extractUserPrompt(input: ExtractInput): string {
  return JSON.stringify({
    from: input.from,
    to: input.to,
    subject: input.subject,
    snippet: input.snippet,
    receivedAt: input.receivedAt.toISOString(),
    timeZone: input.timeZone,
    bodyText: input.bodyText,
    calendar: input.calendar,
  });
}
