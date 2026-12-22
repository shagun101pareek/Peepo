-- Sweep and live-sync readiness lookups (Phase 3B).
CREATE INDEX "MailboxConnection_status_lastSyncedAt_idx" ON "MailboxConnection"("status", "lastSyncedAt");
CREATE INDEX "MailboxConnection_status_backfillCompletedAt_idx" ON "MailboxConnection"("status", "backfillCompletedAt");
