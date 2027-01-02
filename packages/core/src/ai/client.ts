import type { ExtractionV1, ExtractionValidationResult, TriageV1 } from '@peepo/shared';
import type { GmailCalendarEvent } from '../mail/gmail/calendar.ts';

/** Headers and snippet only. The body is not sent to triage. */
export interface TriageInput {
  from: string | null;
  subject: string | null;
  snippet: string | null;
}

/**
 * Extraction input stays in memory for the call. Callers must not persist `bodyText`
 * or put it on logs, queues, or errors.
 */
export interface ExtractInput {
  from: string | null;
  to: string | null;
  subject: string | null;
  snippet: string | null;
  receivedAt: Date;
  timeZone: string;
  bodyText: string;
  calendar: GmailCalendarEvent | null;
}

export interface AiClient {
  triage(input: TriageInput): Promise<TriageV1>;
  extract(input: ExtractInput): Promise<ExtractionV1>;
  /**
   * Same extraction call as `extract`, but returns the M2 validation outcome so the
   * worker can distinguish `accepted` from `needs_review`.
   */
  extractValidated(
    input: ExtractInput,
    triage?: TriageV1 | null,
  ): Promise<ExtractionValidationResult>;
}
