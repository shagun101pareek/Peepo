-- Resumable historical import cursors (Phase 3A).
ALTER TABLE "MailboxConnection" ADD COLUMN "backfillPass" TEXT;
ALTER TABLE "MailboxConnection" ADD COLUMN "backfillPageToken" TEXT;
