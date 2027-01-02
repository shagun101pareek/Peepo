import type { ExtractionV1 } from '@peepo/shared';
import {
  ATTACH_MARGIN,
  ATTACH_SCORE,
  CANDIDATE_ACTIVITY_MONTHS,
  CONTACT_SCORE,
  ONLY_ACTIVE_APP_SCORE,
  REVIEW_CANDIDATE_LIMIT,
  REVIEW_SCORE_MIN,
  SENDER_SCORE,
  TERMINAL_STALE_DAYS,
  TERMINAL_STALE_PENALTY,
  TERMINAL_STATUSES,
  TITLE_SCORE_HIGH,
  TITLE_SCORE_MID,
  TITLE_SIMILARITY_HIGH,
  TITLE_SIMILARITY_LOW,
} from './constants.ts';
import { canCreateApplication } from './guard.ts';
import {
  normalizeCompany,
  normalizeEmail,
  normalizeJobTitle,
  normalizeReqId,
} from './normalize.ts';
import { titleSimilarity } from './similarity.ts';
import type {
  MatchCandidate,
  MatchDecision,
  MatchEmailMeta,
  MatchInput,
  MatchReason,
  ScoredCandidate,
} from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export function matchApplication(input: MatchInput): MatchDecision {
  if (input.extractionState === 'needs_review') {
    return { action: 'skip', reason: 'extraction_needs_review' };
  }

  const eligible = filterCandidates(input.candidates, input.email, input.extraction, input.now);
  const hard = hardMatch(eligible, input.email, input.extraction);
  if (hard !== null) return hard;

  const scored = scoreCandidates(eligible, input.email, input.extraction);
  const decision = decideFromScores(scored);
  if (decision !== null) return decision;

  if (canCreateApplication(input.extraction)) {
    return { action: 'create', needsReview: normalizeJobTitle(input.extraction.jobTitle) === null };
  }
  return { action: 'unattached' };
}

export function filterCandidates(
  candidates: readonly MatchCandidate[],
  email: MatchEmailMeta,
  extraction: ExtractionV1,
  now: Date,
): MatchCandidate[] {
  const company = normalizeCompany(extraction.company);
  const recruiter = normalizeEmail(extraction.recruiter?.email ?? null);
  const cutoff = monthsAgo(now, CANDIDATE_ACTIVITY_MONTHS);

  return candidates.filter((candidate) => {
    if (candidate.userId !== email.userId) return false;
    if (candidate.mergedIntoId !== null) return false;
    if (candidate.threadIds.includes(email.providerThreadId)) return true;
    if (
      recruiter !== null &&
      candidate.contactEmails.some((value) => normalizeEmail(value) === recruiter)
    ) {
      return true;
    }
    if (company === null || candidate.companyNormalized !== company) return false;
    return candidate.lastActivityAt === null || candidate.lastActivityAt >= cutoff;
  });
}

function hardMatch(
  candidates: readonly MatchCandidate[],
  email: MatchEmailMeta,
  extraction: ExtractionV1,
): MatchDecision | null {
  const threadMatches = candidates.filter(
    (candidate) =>
      candidate.threadIds.includes(email.providerThreadId) &&
      !hasReqOrTitleConflict(candidate, extraction),
  );
  if (threadMatches.length === 1) {
    const candidate = threadMatches[0];
    if (candidate !== undefined) {
      return attach(candidate.id, 1, [{ code: 'H1_THREAD' }]);
    }
  }
  if (threadMatches.length > 1) {
    return review(
      threadMatches.map((candidate) => scored(candidate.id, 1, [{ code: 'H1_THREAD' }])),
    );
  }

  const company = normalizeCompany(extraction.company);
  const reqId = normalizeReqId(extraction.jobReqId);
  if (company !== null && reqId !== null) {
    const reqMatches = candidates.filter(
      (candidate) =>
        candidate.companyNormalized === company && normalizeReqId(candidate.jobReqId) === reqId,
    );
    if (reqMatches.length === 1) {
      const candidate = reqMatches[0];
      if (candidate !== undefined) {
        return attach(candidate.id, 1, [{ code: 'H2_REQ_ID' }]);
      }
    }
    if (reqMatches.length > 1) {
      return review(
        reqMatches.map((candidate) => scored(candidate.id, 1, [{ code: 'H2_REQ_ID' }])),
      );
    }
  }
  return null;
}

function scoreCandidates(
  candidates: readonly MatchCandidate[],
  email: MatchEmailMeta,
  extraction: ExtractionV1,
): ScoredCandidate[] {
  const company = normalizeCompany(extraction.company);
  if (company === null) return [];

  const sameCompany = candidates.filter((candidate) => candidate.companyNormalized === company);
  const activeSameCompany = sameCompany.filter(
    (candidate) => !TERMINAL_STATUSES.has(candidate.status),
  );
  const extractedTitle = normalizeJobTitle(extraction.jobTitle);
  const recruiter = normalizeEmail(extraction.recruiter?.email ?? null);
  const sender = normalizeEmail(email.fromAddress);

  return sameCompany
    .filter((candidate) => !hasReqOrTitleConflict(candidate, extraction))
    .map((candidate) => {
      const reasons: MatchReason[] = [];
      let score = 0;
      const similarity = titleSimilarity(
        extractedTitle,
        candidate.jobTitleNormalized ?? candidate.jobTitle,
      );
      if (similarity !== null && similarity >= TITLE_SIMILARITY_HIGH) {
        score += TITLE_SCORE_HIGH;
        reasons.push({ code: 'TITLE_HIGH', detail: similarity.toFixed(3) });
      } else if (similarity !== null && similarity >= TITLE_SIMILARITY_LOW) {
        score += TITLE_SCORE_MID;
        reasons.push({ code: 'TITLE_MID', detail: similarity.toFixed(3) });
      }
      if (
        recruiter !== null &&
        candidate.contactEmails.some((value) => normalizeEmail(value) === recruiter)
      ) {
        score += CONTACT_SCORE;
        reasons.push({ code: 'CONTACT_EMAIL' });
      }
      if (
        sender !== null &&
        candidate.senderAddresses.some((value) => normalizeEmail(value) === sender)
      ) {
        score += SENDER_SCORE;
        reasons.push({ code: 'SENDER_SEEN' });
      }
      if (
        extractedTitle === null &&
        activeSameCompany.length === 1 &&
        activeSameCompany[0]?.id === candidate.id
      ) {
        score += ONLY_ACTIVE_APP_SCORE;
        reasons.push({ code: 'ONLY_ACTIVE_APP' });
      }
      if (
        TERMINAL_STATUSES.has(candidate.status) &&
        candidate.lastActivityAt !== null &&
        email.receivedAt.getTime() - candidate.lastActivityAt.getTime() >
          TERMINAL_STALE_DAYS * DAY_MS
      ) {
        score += TERMINAL_STALE_PENALTY;
        reasons.push({ code: 'TERMINAL_STALE' });
      }
      return scored(candidate.id, score, reasons);
    })
    .filter((candidate) => candidate.score > 0)
    .sort(compareScored);
}

function decideFromScores(scoredCandidates: readonly ScoredCandidate[]): MatchDecision | null {
  const best = scoredCandidates[0];
  if (best === undefined) return null;
  const runnerUp = scoredCandidates[1];
  const closeRace = runnerUp !== undefined && best.score - runnerUp.score < ATTACH_MARGIN;
  if (best.score >= ATTACH_SCORE && !closeRace) {
    return attach(best.applicationId, best.score, best.reasons);
  }
  if (best.score >= REVIEW_SCORE_MIN || closeRace) {
    return review(scoredCandidates.slice(0, REVIEW_CANDIDATE_LIMIT));
  }
  return null;
}

export function hasReqOrTitleConflict(
  candidate: MatchCandidate,
  extraction: ExtractionV1,
): boolean {
  const extractedReq = normalizeReqId(extraction.jobReqId);
  const candidateReq = normalizeReqId(candidate.jobReqId);
  if (extractedReq !== null && candidateReq !== null && extractedReq !== candidateReq) {
    return true;
  }
  const similarity = titleSimilarity(
    extraction.jobTitle,
    candidate.jobTitleNormalized ?? candidate.jobTitle,
  );
  return similarity !== null && similarity < TITLE_SIMILARITY_LOW;
}

function attach(applicationId: string, score: number, reasons: MatchReason[]): MatchDecision {
  return { action: 'attach', applicationId, score, reasons };
}

function review(candidates: readonly ScoredCandidate[]): MatchDecision {
  return {
    action: 'review',
    kind: 'match',
    candidates: [...candidates].sort(compareScored).slice(0, REVIEW_CANDIDATE_LIMIT),
  };
}

function scored(applicationId: string, score: number, reasons: MatchReason[]): ScoredCandidate {
  return { applicationId, score, reasons };
}

function compareScored(left: ScoredCandidate, right: ScoredCandidate): number {
  if (right.score !== left.score) return right.score - left.score;
  return left.applicationId.localeCompare(right.applicationId);
}

function monthsAgo(now: Date, months: number): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff;
}
