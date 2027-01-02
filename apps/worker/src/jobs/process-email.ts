import { UnrecoverableError, type Job } from 'bullmq';
import {
  AiClientError,
  EXTRACT_PROMPT_VERSION,
  GoogleApiError,
  MailboxReauthError,
  QUEUES,
  TRIAGE_IGNORE_CONFIDENCE,
  accessTokenForMailboxId,
  createPrismaMailboxTokenStore,
  hasExcludedLabel,
  parseAddressHeader,
  prefilterIgnoreReason,
  type AiClient,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type TokenKeyring,
} from '@peepo/core';
import { Prisma, matchAndPersistEmail, type Db } from '@peepo/db';
import { parsePayload } from '../queues.ts';

const TERMINAL_STATUSES = new Set(['IGNORED', 'PROCESSED', 'NEEDS_REVIEW', 'FAILED']);

export interface ProcessEmailDeps {
  db: Db;
  google: GoogleClient;
  ai: AiClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
  extractModel: string;
}

function asTokenDeps(deps: ProcessEmailDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

export function emailProcessProcessor(deps: ProcessEmailDeps) {
  return async (job: Job) => {
    const payload = parsePayload(QUEUES.emailProcess.payload, job);
    await runProcessEmail(deps, payload.emailMessageId);
  };
}

export async function runProcessEmail(
  deps: ProcessEmailDeps,
  emailMessageId: string,
): Promise<void> {
  const row = await deps.db.emailMessage.findUnique({ where: { id: emailMessageId } });
  if (row === null) return;
  if (row.status === 'EXTRACTED') {
    await matchAndPersistEmail(deps.db, row.id, { now: deps.now() });
    return;
  }
  if (TERMINAL_STATUSES.has(row.status)) return;

  const mailbox = await deps.db.mailboxConnection.findUnique({ where: { id: row.mailboxId } });
  if (mailbox === null || mailbox.status !== 'ACTIVE') {
    if (row.status === 'PROCESSING') {
      await deps.db.emailMessage.update({
        where: { id: row.id },
        data: { status: 'PENDING' },
      });
    }
    return;
  }

  await deps.db.emailMessage.update({
    where: { id: row.id },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, lastErrorCode: null },
  });

  try {
    const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailbox.id);
    const metadataReady =
      row.subject !== null || row.fromAddress !== null || row.snippet !== null
        ? row
        : await fillMetadata(deps, row, mailbox.emailAddress, accessToken);
    if (metadataReady === null) return;

    const triage = await deps.ai.triage({
      from: formatFrom(metadataReady.fromName, metadataReady.fromAddress),
      subject: metadataReady.subject,
      snippet: metadataReady.snippet,
    });

    if (triage.category === 'NOT_RELEVANT' && triage.confidence >= TRIAGE_IGNORE_CONFIDENCE) {
      await markIgnored(deps.db, row.id, 'not_relevant', deps.now());
      return;
    }

    const content = await deps.google.getMessageContent(accessToken, row.providerMessageId);
    const user = await deps.db.user.findUnique({
      where: { id: row.userId },
      select: { timezone: true },
    });
    const receivedAt = metadataReady.receivedAt ?? deps.now();
    const validation = await deps.ai.extractValidated(
      {
        from: formatFrom(metadataReady.fromName, metadataReady.fromAddress),
        to: metadataReady.toAddress,
        subject: metadataReady.subject,
        snippet: metadataReady.snippet,
        receivedAt,
        timeZone: user?.timezone ?? 'UTC',
        bodyText: content.text,
        calendar: content.calendar,
      },
      triage,
    );
    if (validation.extraction === null) {
      throw new AiClientError('invalid');
    }

    const status = validation.status === 'needs_review' ? 'NEEDS_REVIEW' : 'EXTRACTED';
    await deps.db.emailMessage.update({
      where: { id: row.id },
      data: {
        status,
        language: triage.language,
        category: validation.extraction.category,
        confidence: validation.extraction.categoryConfidence,
        extraction: validation.extraction,
        extractorModel: deps.extractModel,
        promptVersion: EXTRACT_PROMPT_VERSION,
        lastErrorCode: status === 'NEEDS_REVIEW' ? 'extraction_needs_review' : null,
        processedAt: deps.now(),
      },
    });
    if (status === 'EXTRACTED') {
      await matchAndPersistEmail(deps.db, row.id, { now: deps.now() });
    }
  } catch (err) {
    await handleProcessFailure(deps, row.id, err);
  }
}

async function fillMetadata(
  deps: ProcessEmailDeps,
  row: { id: string; providerMessageId: string },
  mailboxEmail: string,
  accessToken: string,
) {
  const meta = await deps.google.getMessageMetadata(accessToken, row.providerMessageId);

  if (hasExcludedLabel(meta.labelIds)) {
    await markIgnored(deps.db, row.id, 'excluded_label', deps.now());
    return null;
  }

  const from = parseAddressHeader(meta.headers.from);
  const to = parseAddressHeader(meta.headers.to);
  const ignore = prefilterIgnoreReason({
    mailboxEmail,
    fromAddress: from.email,
    autoSubmitted: meta.headers.autoSubmitted,
  });
  if (ignore !== null) {
    await markIgnored(deps.db, row.id, ignore, deps.now());
    return null;
  }

  return deps.db.emailMessage.update({
    where: { id: row.id },
    data: {
      receivedAt: meta.internalDate,
      fromAddress: from.email,
      fromName: from.name,
      toAddress: to.email,
      subject: meta.headers.subject,
      snippet: meta.snippet,
    },
  });
}

async function handleProcessFailure(
  deps: ProcessEmailDeps,
  emailMessageId: string,
  err: unknown,
): Promise<void> {
  if (err instanceof MailboxReauthError) {
    await resetPending(deps.db, emailMessageId);
    throw new UnrecoverableError('mailbox reauth required');
  }
  if (err instanceof GoogleApiError && err.kind === 'not_found') {
    await markIgnored(deps.db, emailMessageId, 'message_not_found', deps.now());
    return;
  }
  if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
    await resetPending(deps.db, emailMessageId);
    throw new UnrecoverableError('gmail invalid_grant');
  }
  if (err instanceof GoogleApiError && err.kind === 'permanent') {
    await markFailed(deps.db, emailMessageId, 'gmail_permanent', deps.now());
    throw new UnrecoverableError('gmail permanent');
  }
  if (
    err instanceof AiClientError &&
    (err.kind === 'permanent' ||
      err.kind === 'config' ||
      err.kind === 'invalid' ||
      err.kind === 'malformed' ||
      err.kind === 'empty' ||
      err.kind === 'refused')
  ) {
    await markFailed(deps.db, emailMessageId, `ai_${err.kind}`, deps.now());
    throw new UnrecoverableError(`ai ${err.kind}`);
  }

  const current = await deps.db.emailMessage.findUnique({
    where: { id: emailMessageId },
    select: { status: true },
  });
  if (current?.status === 'EXTRACTED') {
    throw err;
  }

  const code =
    err instanceof AiClientError
      ? `ai_${err.kind}`
      : err instanceof GoogleApiError
        ? `gmail_${err.kind}`
        : 'process_transient';
  await deps.db.emailMessage.update({
    where: { id: emailMessageId },
    data: { status: 'PENDING', lastErrorCode: code },
  });
  throw err;
}

async function markIgnored(db: Db, id: string, code: string, now: Date): Promise<void> {
  await db.emailMessage.update({
    where: { id },
    data: {
      status: 'IGNORED',
      lastErrorCode: code,
      fromAddress: null,
      fromName: null,
      toAddress: null,
      subject: null,
      snippet: null,
      language: null,
      category: null,
      confidence: null,
      extraction: Prisma.DbNull,
      extractorModel: null,
      promptVersion: null,
      processedAt: now,
    },
  });
}

async function markFailed(db: Db, id: string, code: string, now: Date): Promise<void> {
  await db.emailMessage.update({
    where: { id },
    data: { status: 'FAILED', lastErrorCode: code, processedAt: now },
  });
}

async function resetPending(db: Db, id: string): Promise<void> {
  await db.emailMessage.update({
    where: { id },
    data: { status: 'PENDING', lastErrorCode: 'mailbox_reauth' },
  });
}

function formatFrom(name: string | null, email: string | null): string | null {
  if (name !== null && email !== null) return `${name} <${email}>`;
  return email ?? name;
}

export async function markEmailProcessFailed(
  db: Db,
  emailMessageId: string,
  code: string,
  now: Date = new Date(),
): Promise<void> {
  const row = await db.emailMessage.findUnique({
    where: { id: emailMessageId },
    select: { status: true, lastErrorCode: true, mailbox: { select: { status: true } } },
  });
  if (row === null) return;
  if (TERMINAL_STATUSES.has(row.status) || row.status === 'EXTRACTED') return;
  if (row.mailbox.status !== 'ACTIVE' || row.lastErrorCode === 'mailbox_reauth') {
    await db.emailMessage.update({
      where: { id: emailMessageId },
      data: { status: 'PENDING' },
    });
    return;
  }
  await markFailed(db, emailMessageId, code, now);
}

export type { Logger };
