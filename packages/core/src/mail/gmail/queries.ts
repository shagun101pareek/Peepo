import { ATS_SENDER_DOMAINS } from './ats.ts';
import type { BackfillPass } from './types.ts';

const EXCLUSIONS = '-in:chats -in:spam -in:trash -in:drafts -in:sent';

const SUBJECT_TERMS =
  'subject:(application OR applying OR interview OR assessment OR offer OR candidate OR position OR "next steps")';

/** Unix-day lower bound for Gmail `after:` (seconds since epoch, date-only). */
export function gmailAfterUnix(from: Date): number {
  return Math.floor(from.getTime() / 1000);
}

export function backfillBaseQuery(from: Date): string {
  return `after:${gmailAfterUnix(from)} ${EXCLUSIONS}`;
}

export function backfillPassQuery(pass: BackfillPass, from: Date): string {
  const base = backfillBaseQuery(from);
  if (pass === 'B') return base;
  const fromClause = `from:(${ATS_SENDER_DOMAINS.join(' OR ')})`;
  return `${base} {${fromClause} ${SUBJECT_TERMS}}`;
}

/** Labels that must not enter the pipeline even if Gmail returns them. */
export const EXCLUDED_GMAIL_LABELS = new Set([
  'SPAM',
  'TRASH',
  'DRAFT',
  'SENT',
  'CHAT',
]);

export function hasExcludedLabel(labelIds: readonly string[]): boolean {
  return labelIds.some((label) => EXCLUDED_GMAIL_LABELS.has(label));
}

export const EMAIL_PROCESS_PRIORITY = {
  A: 5,
  B: 10,
  live: 1,
} as const;
