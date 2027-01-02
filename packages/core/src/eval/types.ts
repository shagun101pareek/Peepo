import type { EmailCategory, ExtractionV1, TriageV1 } from '@peepo/shared';
import type { GmailCalendarEvent } from '../mail/gmail/calendar.ts';

/** Anonymized labeled email used only by the offline/live evaluator. Bodies stay in fixtures. */
export interface EvalFixture {
  id: string;
  tags: readonly string[];
  from: string;
  to: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  timeZone: string;
  bodyText: string;
  calendar: GmailCalendarEvent | null;
  goldTriage: TriageV1;
  /** Validated extraction expected after grounding. Null when the gold label is ignore. */
  goldExtraction: ExtractionV1 | null;
}

export interface CategoryScore {
  support: number;
  truePositive: number;
  falsePositive: number;
  falseNegative: number;
  precision: number | null;
  recall: number | null;
}

export interface FieldScore {
  compared: number;
  correct: number;
  accuracy: number | null;
}

export interface EvalFailure {
  id: string;
  stage: 'triage' | 'extract';
  code: string;
}

export interface EvalReport {
  provider: 'fake' | 'openai';
  fixtureCount: number;
  triage: {
    recruitmentPrecision: number | null;
    recruitmentRecall: number | null;
    ignorePrecision: number | null;
    ignoreRecall: number | null;
    perCategory: Record<EmailCategory, CategoryScore>;
  };
  extraction: {
    attempted: number;
    accepted: number;
    needsReview: number;
    fieldAccuracy: Record<string, FieldScore>;
    meanFieldAccuracy: number | null;
  };
  failures: EvalFailure[];
}
