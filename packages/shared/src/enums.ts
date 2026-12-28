import { z } from 'zod';

/**
 * Browser-safe copies of the database enums. The web app must not import the Prisma client,
 * so these are maintained here and checked against Prisma by a drift test in @peepo/db.
 */

export const ApplicationStatus = z.enum([
  'APPLIED',
  'UNDER_REVIEW',
  'ASSESSMENT',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
  'ON_HOLD',
]);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

export const EmailCategory = z.enum([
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
  'RECRUITER_OUTREACH',
  'ADDITIONAL_INFORMATION_REQUESTED',
  'OTHER_RECRUITMENT',
  'NOT_RELEVANT',
]);
export type EmailCategory = z.infer<typeof EmailCategory>;

export const EventType = z.enum([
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
  'RECRUITER_OUTREACH',
  'ADDITIONAL_INFORMATION_REQUESTED',
  'OTHER_RECRUITMENT',
  'CREATED_MANUALLY',
  'MANUAL_STATUS_CHANGE',
  'FOLLOW_UP_COMPLETED',
  'EMAIL_REASSIGNED',
  'APPLICATION_MERGED',
]);
export type EventType = z.infer<typeof EventType>;

export const EventSource = z.enum(['EMAIL', 'USER', 'SYSTEM']);
export type EventSource = z.infer<typeof EventSource>;

export const StatusSource = z.enum(['DERIVED', 'MANUAL']);
export type StatusSource = z.infer<typeof StatusSource>;

export const ApplicationOrigin = z.enum(['EMAIL', 'MANUAL']);
export type ApplicationOrigin = z.infer<typeof ApplicationOrigin>;

export const EmploymentType = z.enum([
  'FULL_TIME',
  'PART_TIME',
  'CONTRACT',
  'INTERNSHIP',
  'TEMPORARY',
  'OTHER',
]);
export type EmploymentType = z.infer<typeof EmploymentType>;

export const InterviewFormat = z.enum(['PHONE', 'VIDEO', 'ONSITE', 'UNKNOWN']);
export type InterviewFormat = z.infer<typeof InterviewFormat>;

export const ApplicationSource = z.enum([
  'LINKEDIN',
  'INDEED',
  'COMPANY_WEBSITE',
  'REFERRAL',
  'RECRUITER',
  'JOB_BOARD_OTHER',
  'OTHER',
  'UNKNOWN',
]);
export type ApplicationSource = z.infer<typeof ApplicationSource>;

export const MailProvider = z.enum(['GMAIL']);
export type MailProvider = z.infer<typeof MailProvider>;

export const MailboxStatus = z.enum(['ACTIVE', 'REAUTH_REQUIRED', 'DISCONNECTED', 'ERROR']);
export type MailboxStatus = z.infer<typeof MailboxStatus>;

export const MatchReviewStatus = z.enum(['PENDING', 'ATTACHED', 'CREATED_NEW', 'DISMISSED']);
export type MatchReviewStatus = z.infer<typeof MatchReviewStatus>;

export const ReminderStatus = z.enum(['PENDING', 'SNOOZED', 'DONE', 'DISMISSED']);
export type ReminderStatus = z.infer<typeof ReminderStatus>;

export const ReminderReason = z.enum(['NO_RESPONSE', 'POST_INTERVIEW', 'MANUAL']);
export type ReminderReason = z.infer<typeof ReminderReason>;
