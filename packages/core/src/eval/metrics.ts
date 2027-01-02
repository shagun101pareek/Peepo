import { EmailCategory, type ExtractionV1, type TriageV1 } from '@peepo/shared';
import { TRIAGE_IGNORE_CONFIDENCE } from '@peepo/shared';
import type { CategoryScore, FieldScore } from './types.ts';

export const EXTRACTION_SCORE_FIELDS = [
  'category',
  'isActualApplicationEmail',
  'company',
  'jobTitle',
  'jobReqId',
  'location',
  'employmentType',
  'applicationDate',
  'applicationSource',
  'applicationUrl',
  'salaryText',
  'recruiter.name',
  'recruiter.email',
  'assessment.deadline',
  'assessment.platform',
  'interview.startsAt',
  'interview.format',
  'interview.round',
  'nextSteps',
  'instructions',
] as const;

export type ExtractionScoreField = (typeof EXTRACTION_SCORE_FIELDS)[number];

export function shouldIgnore(triage: TriageV1): boolean {
  return triage.category === 'NOT_RELEVANT' && triage.confidence >= TRIAGE_IGNORE_CONFIDENCE;
}

export function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return numerator / denominator;
}

export function emptyCategoryScore(): CategoryScore {
  return {
    support: 0,
    truePositive: 0,
    falsePositive: 0,
    falseNegative: 0,
    precision: null,
    recall: null,
  };
}

export function emptyCategoryScores(): Record<EmailCategory, CategoryScore> {
  return Object.fromEntries(
    EmailCategory.options.map((category) => [category, emptyCategoryScore()]),
  ) as Record<EmailCategory, CategoryScore>;
}

export function finalizeCategoryScores(
  scores: Record<EmailCategory, CategoryScore>,
): Record<EmailCategory, CategoryScore> {
  for (const category of EmailCategory.options) {
    const score = scores[category];
    score.precision = ratio(score.truePositive, score.truePositive + score.falsePositive);
    score.recall = ratio(score.truePositive, score.support);
  }
  return scores;
}

export function emptyFieldScores(): Record<string, FieldScore> {
  return Object.fromEntries(
    EXTRACTION_SCORE_FIELDS.map((field) => [field, { compared: 0, correct: 0, accuracy: null }]),
  );
}

export function readExtractionField(
  extraction: ExtractionV1 | null,
  field: ExtractionScoreField,
): unknown {
  if (extraction === null) return undefined;
  switch (field) {
    case 'recruiter.name':
      return extraction.recruiter?.name ?? null;
    case 'recruiter.email':
      return extraction.recruiter?.email ?? null;
    case 'assessment.deadline':
      return extraction.assessment?.deadline ?? null;
    case 'assessment.platform':
      return extraction.assessment?.platform ?? null;
    case 'interview.startsAt':
      return extraction.interview?.startsAt ?? null;
    case 'interview.format':
      return extraction.interview?.format ?? null;
    case 'interview.round':
      return extraction.interview?.round ?? null;
    default:
      return extraction[field];
  }
}

export function scoreExtractionFields(
  scores: Record<string, FieldScore>,
  predicted: ExtractionV1 | null,
  gold: ExtractionV1,
): void {
  for (const field of EXTRACTION_SCORE_FIELDS) {
    const score = scores[field];
    if (score === undefined) continue;
    score.compared += 1;
    if (readExtractionField(predicted, field) === readExtractionField(gold, field)) {
      score.correct += 1;
    }
  }
}

export function finalizeFieldScores(scores: Record<string, FieldScore>): number | null {
  let compared = 0;
  let correct = 0;
  for (const field of EXTRACTION_SCORE_FIELDS) {
    const score = scores[field];
    if (score === undefined) continue;
    score.accuracy = ratio(score.correct, score.compared);
    compared += score.compared;
    correct += score.correct;
  }
  return ratio(correct, compared);
}
