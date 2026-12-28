import {
  EXTRACTION_REVIEW_CONFIDENCE,
  EXTRACTION_V1_VERSION,
  ExtractionV1,
  TRIAGE_IGNORE_CONFIDENCE,
  TRIAGE_V1_VERSION,
  TriageV1,
  type ExtractionIssue,
  type ExtractionReviewReason,
  type ExtractionValidationResult,
  type TriageValidationResult,
} from '@peepo/shared';
import { resolveApplicationDate, resolveDateTime, resolveTimeZone } from './dates.ts';
import {
  isGroundedCompany,
  isGroundedEmail,
  isGroundedLiteral,
  isGroundedUrl,
  sourceHaystack,
  type GroundingSource,
} from './grounding.ts';

export type { GroundingSource };

export interface ExtractionSource extends GroundingSource {
  receivedAt: Date;
  timeZone: string;
}

export function validateTriage(raw: unknown): TriageValidationResult {
  const parsed = TriageV1.safeParse(raw);
  if (!parsed.success) {
    return { status: 'invalid', schemaVersion: TRIAGE_V1_VERSION, triage: null };
  }
  return { status: 'accepted', schemaVersion: TRIAGE_V1_VERSION, triage: parsed.data };
}

/**
 * Date resolution → Zod → grounding → review outcome.
 * Ungrounded critical fields are nulled and the result is `needs_review`.
 * Schema failures are `invalid` and carry no extraction. Issues never include source text.
 */
export function validateExtraction(
  raw: unknown,
  source: ExtractionSource,
  triage: TriageV1 | null = null,
): ExtractionValidationResult {
  const issues: ExtractionIssue[] = [];
  const prepared = prepareExtractionInput(raw, source, issues);
  const parsed = ExtractionV1.safeParse(prepared);
  if (!parsed.success) {
    return {
      status: 'invalid',
      schemaVersion: EXTRACTION_V1_VERSION,
      extraction: null,
      issues: [{ field: 'extraction', code: 'schema_invalid' }, ...issues],
      reviewReasons: [],
    };
  }

  const grounded = groundExtraction(parsed.data, source, issues);
  const reviewReasons = reviewReasonsFor(grounded, issues, triage);
  return {
    status: reviewReasons.length > 0 ? 'needs_review' : 'accepted',
    schemaVersion: EXTRACTION_V1_VERSION,
    extraction: grounded,
    issues,
    reviewReasons,
  };
}

function prepareExtractionInput(
  raw: unknown,
  source: ExtractionSource,
  issues: ExtractionIssue[],
): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const input = blankStringsToNull({ ...(raw as Record<string, unknown>) });
  const zone = resolveTimeZone(source.timeZone);

  if ('applicationDate' in input) {
    input['applicationDate'] = coerceDateField(
      'applicationDate',
      input['applicationDate'],
      (value) => resolveApplicationDate(value, source.receivedAt, zone),
      issues,
    );
  }

  if (isRecord(input['assessment'])) {
    const assessment = { ...input['assessment'] };
    if ('deadline' in assessment) {
      assessment['deadline'] = coerceDateField(
        'assessment.deadline',
        assessment['deadline'],
        (value) => resolveDateTime(value, source.receivedAt, zone),
        issues,
      );
    }
    input['assessment'] = assessment;
  }

  if (isRecord(input['interview'])) {
    const interview = { ...input['interview'] };
    if ('startsAt' in interview) {
      interview['startsAt'] = coerceDateField(
        'interview.startsAt',
        interview['startsAt'],
        (value) => resolveDateTime(value, source.receivedAt, zone),
        issues,
      );
    }
    input['interview'] = interview;
  }

  return input;
}

function coerceDateField(
  field: string,
  raw: unknown,
  resolve: (value: string | null) => ReturnType<typeof resolveApplicationDate>,
  issues: ExtractionIssue[],
): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return raw;
  const original = raw.trim().length > 0 ? raw.trim() : null;
  if (original === null) return null;
  const resolved = resolve(original);
  if (resolved.unparseable) issues.push({ field, code: 'unparseable_date' });
  if (resolved.outOfRange) issues.push({ field, code: 'date_out_of_range' });
  if (resolved.resolvedRelative && resolved.value !== null) {
    issues.push({ field, code: 'relative_date_resolved' });
  }
  return resolved.value;
}

function groundExtraction(
  extraction: ExtractionV1,
  source: ExtractionSource,
  issues: ExtractionIssue[],
): ExtractionV1 {
  const haystack = sourceHaystack(source);
  const next: ExtractionV1 = {
    ...extraction,
    recruiter: extraction.recruiter === null ? null : { ...extraction.recruiter },
  };

  if (next.company !== null && !isGroundedCompany(next.company, source)) {
    next.company = null;
    issues.push({ field: 'company', code: 'ungrounded' });
  }
  if (next.jobReqId !== null && !isGroundedLiteral(next.jobReqId, haystack)) {
    next.jobReqId = null;
    issues.push({ field: 'jobReqId', code: 'ungrounded' });
  }
  if (next.applicationUrl !== null && !isGroundedUrl(next.applicationUrl, haystack)) {
    next.applicationUrl = null;
    issues.push({ field: 'applicationUrl', code: 'ungrounded' });
  }
  if (
    next.recruiter !== null &&
    next.recruiter.email !== null &&
    !isGroundedEmail(next.recruiter.email, haystack)
  ) {
    next.recruiter = { ...next.recruiter, email: null };
    issues.push({ field: 'recruiter.email', code: 'ungrounded' });
  }
  return next;
}

function reviewReasonsFor(
  extraction: ExtractionV1,
  issues: ExtractionIssue[],
  triage: TriageV1 | null,
): ExtractionReviewReason[] {
  const reasons: ExtractionReviewReason[] = [];
  const criticalUngrounded = issues.some(
    (issue) =>
      issue.code === 'ungrounded' &&
      (issue.field === 'company' ||
        issue.field === 'jobReqId' ||
        issue.field === 'applicationUrl' ||
        issue.field === 'recruiter.email'),
  );
  if (criticalUngrounded) reasons.push('critical_field_ungrounded');

  const recruitment = extraction.category !== 'NOT_RELEVANT';
  if (recruitment && extraction.company === null) reasons.push('recruitment_missing_company');

  if (triage !== null) {
    const extractRecruitment = extraction.category !== 'NOT_RELEVANT';
    if (triage.isRecruitment !== extractRecruitment) reasons.push('triage_extract_conflict');
    if (
      triage.confidence < TRIAGE_IGNORE_CONFIDENCE &&
      extraction.categoryConfidence < EXTRACTION_REVIEW_CONFIDENCE
    ) {
      reasons.push('low_confidence');
    }
  }
  return reasons;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NULLABLE_TEXT_FIELDS = [
  'company',
  'jobTitle',
  'jobReqId',
  'location',
  'salaryText',
  'nextSteps',
  'instructions',
] as const;

function blankStringsToNull(input: Record<string, unknown>): Record<string, unknown> {
  for (const field of NULLABLE_TEXT_FIELDS) {
    if (typeof input[field] === 'string' && input[field].trim().length === 0) input[field] = null;
  }
  if (isRecord(input['recruiter'])) {
    const recruiter = { ...input['recruiter'] };
    if (typeof recruiter['name'] === 'string' && recruiter['name'].trim().length === 0) {
      recruiter['name'] = null;
    }
    if (typeof recruiter['email'] === 'string' && recruiter['email'].trim().length === 0) {
      recruiter['email'] = null;
    }
    input['recruiter'] = recruiter;
  }
  if (isRecord(input['assessment'])) {
    const assessment = { ...input['assessment'] };
    if (typeof assessment['platform'] === 'string' && assessment['platform'].trim().length === 0) {
      assessment['platform'] = null;
    }
    input['assessment'] = assessment;
  }
  if (isRecord(input['interview'])) {
    const interview = { ...input['interview'] };
    if (typeof interview['round'] === 'string' && interview['round'].trim().length === 0) {
      interview['round'] = null;
    }
    input['interview'] = interview;
  }
  return input;
}
