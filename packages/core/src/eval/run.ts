import type { AiClient } from '../ai/client.ts';
import { AiClientError } from '../ai/errors.ts';
import { EVAL_FIXTURES } from './fixtures.ts';
import {
  emptyCategoryScores,
  emptyFieldScores,
  finalizeCategoryScores,
  finalizeFieldScores,
  ratio,
  scoreExtractionFields,
  shouldIgnore,
} from './metrics.ts';
import type { EvalFailure, EvalFixture, EvalReport } from './types.ts';

export interface RunEvalOptions {
  client: AiClient;
  provider: 'fake' | 'openai';
  fixtures?: readonly EvalFixture[];
}

export async function runEvaluation(options: RunEvalOptions): Promise<EvalReport> {
  const fixtures = options.fixtures ?? EVAL_FIXTURES;
  const perCategory = emptyCategoryScores();
  const fieldAccuracy = emptyFieldScores();
  const failures: EvalFailure[] = [];

  let recruitmentTp = 0;
  let recruitmentFp = 0;
  let recruitmentFn = 0;
  let ignoreTp = 0;
  let ignoreFp = 0;
  let ignoreFn = 0;
  let extractAttempted = 0;
  let extractAccepted = 0;
  let extractNeedsReview = 0;

  for (const fixture of fixtures) {
    const goldIgnore = shouldIgnore(fixture.goldTriage);
    let predictedTriage;
    try {
      predictedTriage = await options.client.triage({
        from: fixture.from,
        subject: fixture.subject,
        snippet: fixture.snippet,
      });
    } catch (err) {
      failures.push({ id: fixture.id, stage: 'triage', code: failureCode(err) });
      if (fixture.goldTriage.isRecruitment) recruitmentFn += 1;
      if (goldIgnore) ignoreFn += 1;
      const goldScore = perCategory[fixture.goldTriage.category];
      goldScore.support += 1;
      goldScore.falseNegative += 1;
      continue;
    }

    const predictedScore = perCategory[predictedTriage.category];
    const goldScore = perCategory[fixture.goldTriage.category];
    goldScore.support += 1;
    if (predictedTriage.category === fixture.goldTriage.category) {
      goldScore.truePositive += 1;
    } else {
      goldScore.falseNegative += 1;
      predictedScore.falsePositive += 1;
    }

    if (predictedTriage.isRecruitment && fixture.goldTriage.isRecruitment) recruitmentTp += 1;
    if (predictedTriage.isRecruitment && !fixture.goldTriage.isRecruitment) recruitmentFp += 1;
    if (!predictedTriage.isRecruitment && fixture.goldTriage.isRecruitment) recruitmentFn += 1;

    const predictedIgnore = shouldIgnore(predictedTriage);
    if (predictedIgnore && goldIgnore) ignoreTp += 1;
    if (predictedIgnore && !goldIgnore) ignoreFp += 1;
    if (!predictedIgnore && goldIgnore) ignoreFn += 1;

    if (fixture.goldExtraction === null) continue;
    if (predictedIgnore) {
      extractAttempted += 1;
      scoreExtractionFields(fieldAccuracy, null, fixture.goldExtraction);
      continue;
    }

    extractAttempted += 1;
    try {
      const validation = await options.client.extractValidated(
        {
          from: fixture.from,
          to: fixture.to,
          subject: fixture.subject,
          snippet: fixture.snippet,
          receivedAt: new Date(fixture.receivedAt),
          timeZone: fixture.timeZone,
          bodyText: fixture.bodyText,
          calendar: fixture.calendar,
        },
        predictedTriage,
      );
      if (validation.status === 'accepted') extractAccepted += 1;
      if (validation.status === 'needs_review') extractNeedsReview += 1;
      scoreExtractionFields(fieldAccuracy, validation.extraction, fixture.goldExtraction);
    } catch (err) {
      failures.push({ id: fixture.id, stage: 'extract', code: failureCode(err) });
      scoreExtractionFields(fieldAccuracy, null, fixture.goldExtraction);
    }
  }

  return {
    provider: options.provider,
    fixtureCount: fixtures.length,
    triage: {
      recruitmentPrecision: ratio(recruitmentTp, recruitmentTp + recruitmentFp),
      recruitmentRecall: ratio(recruitmentTp, recruitmentTp + recruitmentFn),
      ignorePrecision: ratio(ignoreTp, ignoreTp + ignoreFp),
      ignoreRecall: ratio(ignoreTp, ignoreTp + ignoreFn),
      perCategory: finalizeCategoryScores(perCategory),
    },
    extraction: {
      attempted: extractAttempted,
      accepted: extractAccepted,
      needsReview: extractNeedsReview,
      fieldAccuracy,
      meanFieldAccuracy: finalizeFieldScores(fieldAccuracy),
    },
    failures,
  };
}

export function formatEvalReport(report: EvalReport): string {
  const lines = [
    `provider: ${report.provider}`,
    `fixtures: ${report.fixtureCount}`,
    `triage recruitment precision: ${fmt(report.triage.recruitmentPrecision)}`,
    `triage recruitment recall: ${fmt(report.triage.recruitmentRecall)}`,
    `triage ignore precision: ${fmt(report.triage.ignorePrecision)}`,
    `triage ignore recall: ${fmt(report.triage.ignoreRecall)}`,
    'triage per category:',
  ];
  for (const [category, score] of Object.entries(report.triage.perCategory)) {
    if (score.support === 0 && score.falsePositive === 0) continue;
    lines.push(
      `  ${category}: precision=${fmt(score.precision)} recall=${fmt(score.recall)} support=${score.support}`,
    );
  }
  lines.push(
    `extraction attempted: ${report.extraction.attempted}`,
    `extraction accepted: ${report.extraction.accepted}`,
    `extraction needs_review: ${report.extraction.needsReview}`,
    `extraction mean field accuracy: ${fmt(report.extraction.meanFieldAccuracy)}`,
    'extraction field accuracy:',
  );
  for (const [field, score] of Object.entries(report.extraction.fieldAccuracy)) {
    lines.push(`  ${field}: ${fmt(score.accuracy)} (${score.correct}/${score.compared})`);
  }
  lines.push(`failures: ${report.failures.length}`);
  for (const failure of report.failures) {
    lines.push(`  ${failure.id} ${failure.stage} ${failure.code}`);
  }
  return `${lines.join('\n')}\n`;
}

function fmt(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(3);
}

function failureCode(err: unknown): string {
  return err instanceof AiClientError ? err.kind : 'unknown';
}
