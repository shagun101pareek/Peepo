import { z } from 'zod';
import { MailboxStatus, MailProvider } from './enums.ts';

/**
 * Public account and mailbox contracts (ARCHITECTURE.md §11).
 * Token columns are not part of these objects. `.strict()` rejects a response that adds them.
 */

const timestamp = z.iso.datetime();

export const SignInErrorCode = z.enum(['denied', 'unavailable', 'account']);
export type SignInErrorCode = z.infer<typeof SignInErrorCode>;

export const MailboxErrorCode = z.enum(['denied', 'unavailable', 'in_use', 'switch']);
export type MailboxErrorCode = z.infer<typeof MailboxErrorCode>;

export const MailboxSummary = z
  .object({
    id: z.uuid(),
    provider: MailProvider,
    status: MailboxStatus,
    emailAddress: z.email(),
    lastSyncedAt: timestamp.nullable(),
  })
  .strict();
export type MailboxSummary = z.infer<typeof MailboxSummary>;

export const MeResponse = z
  .object({
    id: z.uuid(),
    email: z.email(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    timezone: z.string(),
    followUpAfterDays: z.number().int(),
    mailboxes: z.array(MailboxSummary),
  })
  .strict();
export type MeResponse = z.infer<typeof MeResponse>;

export const MailboxConnectionView = z
  .object({
    id: z.uuid(),
    provider: MailProvider,
    emailAddress: z.email(),
    status: MailboxStatus,
    scopes: z.array(z.string()),
    connectedAt: timestamp,
    disconnectedAt: timestamp.nullable(),
    lastSyncedAt: timestamp.nullable(),
    subscriptionExpiresAt: timestamp.nullable(),
    backfill: z
      .object({
        days: z.number().int().nullable(),
        from: timestamp.nullable(),
        completedAt: timestamp.nullable(),
        state: z.enum(['not_started', 'running', 'completed']),
      })
      .strict(),
  })
  .strict();
export type MailboxConnectionView = z.infer<typeof MailboxConnectionView>;

export const MailboxImportRequest = z
  .object({
    days: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional(),
  })
  .strict();
export type MailboxImportRequest = z.infer<typeof MailboxImportRequest>;

export const MailboxImportResponse = z
  .object({
    mailbox: MailboxConnectionView,
  })
  .strict();
export type MailboxImportResponse = z.infer<typeof MailboxImportResponse>;

export const MailboxListResponse = z.array(MailboxConnectionView);
export type MailboxListResponse = z.infer<typeof MailboxListResponse>;
