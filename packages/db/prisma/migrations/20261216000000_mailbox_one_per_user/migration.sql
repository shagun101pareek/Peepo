-- One mailbox per provider per user. Reconnect updates this row; a second row is rejected.
CREATE UNIQUE INDEX "MailboxConnection_userId_provider_key" ON "MailboxConnection"("userId", "provider");
