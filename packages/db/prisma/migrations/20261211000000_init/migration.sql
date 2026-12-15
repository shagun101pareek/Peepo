-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('APPLIED', 'UNDER_REVIEW', 'ASSESSMENT', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN', 'ON_HOLD');

-- CreateEnum
CREATE TYPE "EmailCategory" AS ENUM ('APPLICATION_RECEIVED', 'ASSESSMENT_INVITATION', 'ASSESSMENT_COMPLETED', 'INTERVIEW_INVITATION', 'INTERVIEW_RESCHEDULED', 'INTERVIEW_COMPLETED', 'APPLICATION_SHORTLISTED', 'APPLICATION_REJECTED', 'OFFER_RECEIVED', 'OFFER_ACCEPTED', 'OFFER_DECLINED', 'RECRUITER_OUTREACH', 'ADDITIONAL_INFORMATION_REQUESTED', 'OTHER_RECRUITMENT', 'NOT_RELEVANT');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('APPLICATION_RECEIVED', 'ASSESSMENT_INVITATION', 'ASSESSMENT_COMPLETED', 'INTERVIEW_INVITATION', 'INTERVIEW_RESCHEDULED', 'INTERVIEW_COMPLETED', 'APPLICATION_SHORTLISTED', 'APPLICATION_REJECTED', 'OFFER_RECEIVED', 'OFFER_ACCEPTED', 'OFFER_DECLINED', 'RECRUITER_OUTREACH', 'ADDITIONAL_INFORMATION_REQUESTED', 'OTHER_RECRUITMENT', 'CREATED_MANUALLY', 'MANUAL_STATUS_CHANGE', 'FOLLOW_UP_COMPLETED', 'EMAIL_REASSIGNED', 'APPLICATION_MERGED');

-- CreateEnum
CREATE TYPE "EventSource" AS ENUM ('EMAIL', 'USER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "StatusSource" AS ENUM ('DERIVED', 'MANUAL');

-- CreateEnum
CREATE TYPE "ApplicationOrigin" AS ENUM ('EMAIL', 'MANUAL');

-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP', 'TEMPORARY', 'OTHER');

-- CreateEnum
CREATE TYPE "ApplicationSource" AS ENUM ('LINKEDIN', 'INDEED', 'COMPANY_WEBSITE', 'REFERRAL', 'RECRUITER', 'JOB_BOARD_OTHER', 'OTHER', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MailProvider" AS ENUM ('GMAIL');

-- CreateEnum
CREATE TYPE "MailboxStatus" AS ENUM ('ACTIVE', 'REAUTH_REQUIRED', 'DISCONNECTED', 'ERROR');

-- CreateEnum
CREATE TYPE "SyncState" AS ENUM ('IDLE', 'SYNCING', 'FULL_SYNC_REQUIRED');

-- CreateEnum
CREATE TYPE "EmailProcessingStatus" AS ENUM ('PENDING', 'PROCESSING', 'IGNORED', 'PROCESSED', 'NEEDS_REVIEW', 'FAILED');

-- CreateEnum
CREATE TYPE "MatchReviewStatus" AS ENUM ('PENDING', 'ATTACHED', 'CREATED_NEW', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('PENDING', 'SNOOZED', 'DONE', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ReminderReason" AS ENUM ('NO_RESPONSE', 'POST_INTERVIEW', 'MANUAL');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "googleSubject" TEXT NOT NULL,
    "name" TEXT,
    "avatarUrl" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "followUpAfterDays" INTEGER NOT NULL DEFAULT 7,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "lastUsedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailboxConnection" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" "MailProvider" NOT NULL DEFAULT 'GMAIL',
    "emailAddress" TEXT NOT NULL,
    "status" "MailboxStatus" NOT NULL DEFAULT 'ACTIVE',
    "scopes" TEXT[],
    "refreshTokenEnc" BYTEA,
    "accessTokenEnc" BYTEA,
    "accessTokenExpiresAt" TIMESTAMPTZ,
    "tokenKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "syncCursor" TEXT,
    "syncState" "SyncState" NOT NULL DEFAULT 'IDLE',
    "syncRequestedAt" TIMESTAMPTZ,
    "syncStartedAt" TIMESTAMPTZ,
    "syncLeaseUntil" TIMESTAMPTZ,
    "lastSyncedAt" TIMESTAMPTZ,
    "subscriptionExpiresAt" TIMESTAMPTZ,
    "backfillDays" INTEGER,
    "backfillFrom" TIMESTAMPTZ,
    "backfillCompletedAt" TIMESTAMPTZ,
    "lastErrorCode" TEXT,
    "connectedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMPTZ,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "MailboxConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "providerThreadId" TEXT NOT NULL,
    "receivedAt" TIMESTAMPTZ,
    "fromAddress" TEXT,
    "fromName" TEXT,
    "toAddress" TEXT,
    "subject" TEXT,
    "snippet" TEXT,
    "language" TEXT,
    "status" "EmailProcessingStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" TEXT,
    "processedAt" TIMESTAMPTZ,
    "category" "EmailCategory",
    "confidence" DOUBLE PRECISION,
    "extraction" JSONB,
    "extractorModel" TEXT,
    "promptVersion" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Application" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "origin" "ApplicationOrigin" NOT NULL,
    "companyName" TEXT NOT NULL,
    "companyNormalized" TEXT NOT NULL,
    "jobTitle" TEXT,
    "jobTitleNormalized" TEXT,
    "jobReqId" TEXT,
    "location" TEXT,
    "employmentType" "EmploymentType",
    "source" "ApplicationSource" NOT NULL DEFAULT 'UNKNOWN',
    "applicationUrl" TEXT,
    "salaryText" TEXT,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'APPLIED',
    "statusSource" "StatusSource" NOT NULL DEFAULT 'DERIVED',
    "appliedAt" TIMESTAMPTZ,
    "firstResponseAt" TIMESTAMPTZ,
    "lastActivityAt" TIMESTAMPTZ,
    "reachedInterview" BOOLEAN NOT NULL DEFAULT false,
    "reachedOffer" BOOLEAN NOT NULL DEFAULT false,
    "nextAction" TEXT,
    "nextActionAt" TIMESTAMPTZ,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMPTZ,
    "mergedIntoId" UUID,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicationEvent" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "type" "EventType" NOT NULL,
    "source" "EventSource" NOT NULL,
    "statusEffect" "ApplicationStatus",
    "occurredAt" TIMESTAMPTZ NOT NULL,
    "emailMessageId" UUID,
    "details" JSONB,
    "note" TEXT,
    "voidedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicationContact" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "role" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicationContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Note" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpReminder" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "reason" "ReminderReason" NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'PENDING',
    "dueAt" TIMESTAMPTZ NOT NULL,
    "snoozedUntil" TIMESTAMPTZ,
    "completedAt" TIMESTAMPTZ,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "FollowUpReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchReview" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "emailMessageId" UUID NOT NULL,
    "candidates" JSONB NOT NULL,
    "status" "MatchReviewStatus" NOT NULL DEFAULT 'PENDING',
    "resolvedApplicationId" UUID,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ,

    CONSTRAINT "MatchReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_googleSubject_key" ON "User"("googleSubject");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE INDEX "MailboxConnection_userId_idx" ON "MailboxConnection"("userId");

-- CreateIndex
CREATE INDEX "MailboxConnection_status_subscriptionExpiresAt_idx" ON "MailboxConnection"("status", "subscriptionExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailboxConnection_provider_emailAddress_key" ON "MailboxConnection"("provider", "emailAddress");

-- CreateIndex
CREATE INDEX "EmailMessage_userId_providerThreadId_idx" ON "EmailMessage"("userId", "providerThreadId");

-- CreateIndex
CREATE INDEX "EmailMessage_userId_category_idx" ON "EmailMessage"("userId", "category");

-- CreateIndex
CREATE INDEX "EmailMessage_status_updatedAt_idx" ON "EmailMessage"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_mailboxId_providerMessageId_key" ON "EmailMessage"("mailboxId", "providerMessageId");

-- CreateIndex
CREATE INDEX "Application_userId_status_idx" ON "Application"("userId", "status");

-- CreateIndex
CREATE INDEX "Application_userId_companyNormalized_idx" ON "Application"("userId", "companyNormalized");

-- CreateIndex
CREATE INDEX "Application_userId_jobReqId_idx" ON "Application"("userId", "jobReqId");

-- CreateIndex
CREATE INDEX "Application_userId_appliedAt_idx" ON "Application"("userId", "appliedAt");

-- CreateIndex
CREATE INDEX "Application_userId_lastActivityAt_idx" ON "Application"("userId", "lastActivityAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicationEvent_emailMessageId_key" ON "ApplicationEvent"("emailMessageId");

-- CreateIndex
CREATE INDEX "ApplicationEvent_applicationId_occurredAt_idx" ON "ApplicationEvent"("applicationId", "occurredAt");

-- CreateIndex
CREATE INDEX "ApplicationEvent_userId_occurredAt_idx" ON "ApplicationEvent"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "ApplicationContact_userId_email_idx" ON "ApplicationContact"("userId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicationContact_applicationId_email_key" ON "ApplicationContact"("applicationId", "email");

-- CreateIndex
CREATE INDEX "Note_applicationId_idx" ON "Note"("applicationId");

-- CreateIndex
CREATE INDEX "FollowUpReminder_userId_status_dueAt_idx" ON "FollowUpReminder"("userId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "FollowUpReminder_applicationId_status_idx" ON "FollowUpReminder"("applicationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MatchReview_emailMessageId_key" ON "MatchReview"("emailMessageId");

-- CreateIndex
CREATE INDEX "MatchReview_userId_status_idx" ON "MatchReview"("userId", "status");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailboxConnection" ADD CONSTRAINT "MailboxConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "MailboxConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationEvent" ADD CONSTRAINT "ApplicationEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationEvent" ADD CONSTRAINT "ApplicationEvent_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationEvent" ADD CONSTRAINT "ApplicationEvent_emailMessageId_fkey" FOREIGN KEY ("emailMessageId") REFERENCES "EmailMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationContact" ADD CONSTRAINT "ApplicationContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationContact" ADD CONSTRAINT "ApplicationContact_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpReminder" ADD CONSTRAINT "FollowUpReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpReminder" ADD CONSTRAINT "FollowUpReminder_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchReview" ADD CONSTRAINT "MatchReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchReview" ADD CONSTRAINT "MatchReview_emailMessageId_fkey" FOREIGN KEY ("emailMessageId") REFERENCES "EmailMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
