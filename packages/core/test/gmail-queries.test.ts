import { describe, expect, it } from 'vitest';
import {
  backfillBaseQuery,
  backfillPassQuery,
  gmailAfterUnix,
  hasExcludedLabel,
  parseAddressHeader,
  prefilterIgnoreReason,
} from '../src/index.ts';

describe('backfill queries', () => {
  const from = new Date('2026-01-01T00:00:00.000Z');

  it('builds the base exclusion query with after:<unix>', () => {
    expect(gmailAfterUnix(from)).toBe(1_767_225_600);
    expect(backfillBaseQuery(from)).toBe(
      'after:1767225600 -in:chats -in:spam -in:trash -in:drafts -in:sent',
    );
  });

  it('adds ATS and subject terms for pass A and leaves pass B as the base', () => {
    const a = backfillPassQuery('A', from);
    const b = backfillPassQuery('B', from);
    expect(a).toContain('from:(');
    expect(a).toContain('greenhouse.io');
    expect(a).toContain('subject:(');
    expect(b).toBe(backfillBaseQuery(from));
    expect(b).not.toContain('greenhouse.io');
  });

  it('detects excluded Gmail labels', () => {
    expect(hasExcludedLabel(['INBOX', 'UNREAD'])).toBe(false);
    expect(hasExcludedLabel(['INBOX', 'SPAM'])).toBe(true);
  });
});

describe('header parsing and prefilter', () => {
  it('parses angle-bracket and bare addresses', () => {
    expect(parseAddressHeader('Ada <Ada@Gmail.com>')).toEqual({
      email: 'ada@gmail.com',
      name: 'Ada',
    });
    expect(parseAddressHeader('ada@gmail.com')).toEqual({
      email: 'ada@gmail.com',
      name: null,
    });
  });

  it('ignores self-sent and auto-submitted mail', () => {
    expect(
      prefilterIgnoreReason({
        mailboxEmail: 'ada@gmail.com',
        fromAddress: 'ada@gmail.com',
        autoSubmitted: null,
      }),
    ).toBe('self_sent');
    expect(
      prefilterIgnoreReason({
        mailboxEmail: 'ada@gmail.com',
        fromAddress: 'jobs@example.com',
        autoSubmitted: 'auto-replied',
      }),
    ).toBe('auto_reply');
    expect(
      prefilterIgnoreReason({
        mailboxEmail: 'ada@gmail.com',
        fromAddress: 'jobs@example.com',
        autoSubmitted: null,
      }),
    ).toBeNull();
  });
});
