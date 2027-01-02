import type { ApplicationStatus, EmailCategory } from '@peepo/shared';

/** Matching thresholds live here so tests and later persistence share one source. */
export const TITLE_SIMILARITY_HIGH = 0.85;
export const TITLE_SIMILARITY_LOW = 0.5;
export const ATTACH_SCORE = 0.8;
export const REVIEW_SCORE_MIN = 0.4;
export const ATTACH_MARGIN = 0.2;
export const REVIEW_CANDIDATE_LIMIT = 3;
export const CANDIDATE_ACTIVITY_MONTHS = 12;
export const TERMINAL_STALE_DAYS = 60;
export const CREATION_CONFIDENCE = 0.7;

export const TITLE_SCORE_HIGH = 0.6;
export const TITLE_SCORE_MID = 0.3;
export const CONTACT_SCORE = 0.3;
export const SENDER_SCORE = 0.2;
export const ONLY_ACTIVE_APP_SCORE = 0.4;
export const TERMINAL_STALE_PENALTY = -0.3;

export const TERMINAL_STATUSES: ReadonlySet<ApplicationStatus> = new Set([
  'REJECTED',
  'HIRED',
  'WITHDRAWN',
]);

export const CREATION_ELIGIBLE: ReadonlySet<EmailCategory> = new Set([
  'APPLICATION_RECEIVED',
  'ASSESSMENT_INVITATION',
  'ASSESSMENT_COMPLETED',
  'INTERVIEW_INVITATION',
  'INTERVIEW_RESCHEDULED',
  'INTERVIEW_COMPLETED',
  'APPLICATION_SHORTLISTED',
  'APPLICATION_REJECTED',
  'OFFER_RECEIVED',
  'OFFER_ACCEPTED',
  'OFFER_DECLINED',
]);

export const NON_REGRESSING_FROM_APPLIED: ReadonlySet<ApplicationStatus> = new Set([
  'ASSESSMENT',
  'INTERVIEW',
  'OFFER',
]);
