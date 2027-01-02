import type {
  ApplicationStatus,
  EventSource,
  EventType,
  ExtractionV1,
  StatusSource,
} from '@peepo/shared';

export interface MatchEmailMeta {
  userId: string;
  providerThreadId: string;
  fromAddress: string | null;
  receivedAt: Date;
}

export interface MatchCandidate {
  id: string;
  userId: string;
  companyNormalized: string;
  jobTitle: string | null;
  jobTitleNormalized: string | null;
  jobReqId: string | null;
  status: ApplicationStatus;
  lastActivityAt: Date | null;
  mergedIntoId: string | null;
  threadIds: readonly string[];
  contactEmails: readonly string[];
  senderAddresses: readonly string[];
}

export interface MatchReason {
  code: string;
  detail?: string;
}

export interface ScoredCandidate {
  applicationId: string;
  score: number;
  reasons: MatchReason[];
}

export type ExtractionMatchState = 'accepted' | 'needs_review';

export type MatchDecision =
  | {
      action: 'attach';
      applicationId: string;
      score: number;
      reasons: MatchReason[];
    }
  | {
      action: 'review';
      kind: 'match';
      candidates: ScoredCandidate[];
    }
  | {
      action: 'create';
      needsReview: boolean;
    }
  | {
      action: 'unattached';
    }
  | {
      action: 'skip';
      reason: 'extraction_needs_review';
    };

export interface MatchInput {
  email: MatchEmailMeta;
  extraction: ExtractionV1;
  candidates: readonly MatchCandidate[];
  now: Date;
  extractionState?: ExtractionMatchState;
}

export interface StatusEvent {
  type: EventType;
  source: EventSource;
  occurredAt: Date;
  voidedAt: Date | null;
  statusEffect: ApplicationStatus | null;
  applicationDate?: string | null;
}

export interface DerivedStatus {
  status: ApplicationStatus;
  statusSource: StatusSource;
  appliedAt: Date | null;
  firstResponseAt: Date | null;
  lastActivityAt: Date | null;
  reachedInterview: boolean;
  reachedOffer: boolean;
}
