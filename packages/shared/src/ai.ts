import { z } from 'zod';
import { ApplicationSource, EmailCategory, EmploymentType, InterviewFormat } from './enums.ts';

/**
 * Versioned AI contracts shared by the API and worker.
 * Persist `schemaVersion` with extraction JSON so later prompt/schema changes stay distinguishable.
 * Missing facts are `null`. Callers must not invent values for absent keys.
 */

export const TRIAGE_V1_VERSION = 'triage-v1' as const;
export const EXTRACTION_V1_VERSION = 'extract-v1' as const;

export const TRIAGE_IGNORE_CONFIDENCE = 0.8;
export const EXTRACTION_REVIEW_CONFIDENCE = 0.7;

const nullableText = z.string().min(1).nullable();

export const TriageV1 = z
  .object({
    isRecruitment: z.boolean(),
    category: EmailCategory,
    language: z.string().min(2).max(16).nullable(),
    confidence: z.number().min(0).max(1),
  })
  .strict()
  .refine((value) => value.isRecruitment === (value.category !== 'NOT_RELEVANT'), {
    error: 'isRecruitment must match whether category is NOT_RELEVANT',
  });
export type TriageV1 = z.infer<typeof TriageV1>;

export const ExtractionV1 = z
  .object({
    category: EmailCategory,
    categoryConfidence: z.number().min(0).max(1),
    isActualApplicationEmail: z.boolean(),
    company: nullableText,
    jobTitle: nullableText,
    jobReqId: z.string().nullable(),
    location: z.string().nullable(),
    employmentType: EmploymentType.nullable(),
    applicationDate: z.iso.date().nullable(),
    applicationSource: ApplicationSource.nullable(),
    applicationUrl: z.url({ protocol: /^https?$/ }).nullable(),
    salaryText: z.string().nullable(),
    recruiter: z
      .object({
        name: z.string().nullable(),
        email: z.email().nullable(),
      })
      .strict()
      .nullable(),
    assessment: z
      .object({
        deadline: z.iso.datetime({ offset: true }).nullable(),
        platform: z.string().nullable(),
      })
      .strict()
      .nullable(),
    interview: z
      .object({
        startsAt: z.iso.datetime({ offset: true }).nullable(),
        format: InterviewFormat.nullable(),
        round: z.string().nullable(),
      })
      .strict()
      .nullable(),
    nextSteps: z.string().nullable(),
    instructions: z.string().nullable(),
  })
  .strict();
export type ExtractionV1 = z.infer<typeof ExtractionV1>;

export const ExtractionIssueCode = z.enum([
  'schema_invalid',
  'ungrounded',
  'date_out_of_range',
  'unparseable_date',
  'relative_date_resolved',
]);
export type ExtractionIssueCode = z.infer<typeof ExtractionIssueCode>;

export const ExtractionReviewReason = z.enum([
  'critical_field_ungrounded',
  'recruitment_missing_company',
  'triage_extract_conflict',
  'low_confidence',
]);
export type ExtractionReviewReason = z.infer<typeof ExtractionReviewReason>;

export const ExtractionValidationStatus = z.enum(['accepted', 'needs_review', 'invalid']);
export type ExtractionValidationStatus = z.infer<typeof ExtractionValidationStatus>;

export interface ExtractionIssue {
  field: string;
  code: ExtractionIssueCode;
}

export interface ExtractionValidationResult {
  status: ExtractionValidationStatus;
  schemaVersion: typeof EXTRACTION_V1_VERSION;
  extraction: ExtractionV1 | null;
  issues: ExtractionIssue[];
  reviewReasons: ExtractionReviewReason[];
}

export interface TriageValidationResult {
  status: 'accepted' | 'invalid';
  schemaVersion: typeof TRIAGE_V1_VERSION;
  triage: TriageV1 | null;
}
