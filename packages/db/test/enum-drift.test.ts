import * as shared from '@peepo/shared';
import { describe, expect, it } from 'vitest';
import * as db from '../src/generated/enums.ts';

/**
 * @peepo/shared keeps browser-safe copies of the database enums. This test fails if they drift
 * from the Prisma schema, so the web app can never show or send a value the database rejects.
 */
const PAIRS = [
  'ApplicationStatus',
  'EmailCategory',
  'EventType',
  'EventSource',
  'StatusSource',
  'ApplicationOrigin',
  'EmploymentType',
  'ApplicationSource',
  'MailProvider',
  'MailboxStatus',
  'MatchReviewStatus',
  'ReminderStatus',
  'ReminderReason',
] as const;

describe('shared enums match the Prisma schema', () => {
  it.each(PAIRS)('%s', (name) => {
    const prismaValues = Object.values(db[name] as Record<string, string>).sort();
    const sharedValues = [...(shared[name] as { options: readonly string[] }).options].sort();
    expect(sharedValues).toEqual(prismaValues);
  });

  it('covers every Prisma enum used by the web app or the API (no unchecked enums)', () => {
    // Enums that are server-internal only and intentionally have no shared copy:
    const serverOnly = ['SyncState', 'EmailProcessingStatus'];
    const prismaEnums = Object.keys(db).filter((k) => !serverOnly.includes(k));
    expect(prismaEnums.sort()).toEqual([...PAIRS].sort());
  });
});
