import { describe, expect, it } from 'vitest';
import {
  GoogleApiError,
  MESSAGE_CONTENT_MAX_CHARS,
  cleanMessageText,
  parseCalendarEvent,
  readMessageContent,
} from '../src/index.ts';

function b64(text: string, encoding: BufferEncoding = 'utf8'): string {
  return Buffer.from(text, encoding).toString('base64url');
}

function message(payload: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'm1', threadId: 't1', labelIds: ['INBOX'], payload, ...extra };
}

describe('readMessageContent', () => {
  it('decodes a simple text/plain payload', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'text/plain',
        body: { data: b64('Thanks for applying to Acme.') },
      }),
    );
    expect(parsed).toEqual({
      id: 'm1',
      threadId: 't1',
      labelIds: ['INBOX'],
      text: 'Thanks for applying to Acme.',
      truncated: false,
      calendar: null,
    });
  });

  it('walks nested multipart messages and ignores non-calendar attachments', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'multipart/mixed',
        parts: [
          {
            mimeType: 'multipart/alternative',
            parts: [
              { mimeType: 'text/plain', body: { data: b64('Plain interview details.') } },
              {
                mimeType: 'text/html',
                body: { data: b64('<p>HTML interview details.</p>') },
              },
            ],
          },
          {
            mimeType: 'application/pdf',
            filename: 'offer.pdf',
            body: { data: b64('%PDF-secret-offer') },
          },
        ],
      }),
    );
    expect(parsed.text).toBe('Plain interview details.');
    expect(parsed.text).not.toContain('HTML interview');
    expect(parsed.text).not.toContain('PDF');
  });

  it('prefers text/plain over text/html in multipart/alternative', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/html', body: { data: b64('<b>HTML only body</b>') } },
          { mimeType: 'text/plain', body: { data: b64('Plain body wins') } },
        ],
      }),
    );
    expect(parsed.text).toBe('Plain body wins');
  });

  it('falls back to HTML-to-text when no usable text/plain part exists', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'text/html',
        body: {
          data: b64(
            '<html><body><p>Interview at 2pm</p><p>Join <a href="https://meet.example/abc">here</a></p></body></html>',
          ),
        },
      }),
    );
    expect(parsed.text).toContain('Interview at 2pm');
    expect(parsed.text).toContain('here');
    expect(parsed.text).toContain('https://meet.example/abc');
    expect(parsed.text).not.toContain('<p>');
  });

  it('parses a text/calendar part into structured event fields', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:Onsite interview',
      'DTSTART;TZID=America/New_York:20260615T100000',
      'DTEND;TZID=America/New_York:20260615T110000',
      'LOCATION:https://meet.google.com/abc-defg-hij',
      'DESCRIPTION:Bring ID\\nhttps://meet.google.com/abc-defg-hij',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = readMessageContent(
      message({
        mimeType: 'multipart/mixed',
        parts: [
          { mimeType: 'text/plain', body: { data: b64('See attached invite.') } },
          {
            mimeType: 'text/calendar',
            filename: 'invite.ics',
            body: { data: b64(ics) },
          },
        ],
      }),
    );
    expect(parsed.text).toBe('See attached invite.');
    expect(parsed.calendar).toEqual({
      summary: 'Onsite interview',
      startsAt: '2026-06-15T10:00:00',
      endsAt: '2026-06-15T11:00:00',
      timezone: 'America/New_York',
      location: 'https://meet.google.com/abc-defg-hij',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    });
    expect(JSON.stringify(parsed.calendar)).not.toContain('Bring ID');
  });

  it('decodes ISO-8859-1 and UTF-8 bodies from Content-Type charset', () => {
    const latin1 = readMessageContent(
      message({
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Type', value: 'text/plain; charset=iso-8859-1' }],
        body: { data: Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('base64url') },
      }),
    );
    expect(latin1.text).toBe('café');

    const utf8 = readMessageContent(
      message({
        mimeType: 'text/plain; charset=utf-8',
        body: { data: b64('简历已收到') },
      }),
    );
    expect(utf8.text).toBe('简历已收到');
  });

  it('accepts standard base64 alphabet as well as base64url', () => {
    const standard = Buffer.from('plus+/slash', 'utf8').toString('base64');
    const parsed = readMessageContent(
      message({ mimeType: 'text/plain', body: { data: standard } }),
    );
    expect(parsed.text).toBe('plus+/slash');
  });

  it('skips malformed parts and still returns ids', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'multipart/mixed',
        parts: [
          'not-a-part',
          { mimeType: 'text/plain', body: { data: '!!!not-base64!!!' } },
          { mimeType: 'text/plain', body: { data: 12 } },
          { mimeType: 'text/html', body: { attachmentId: 'att-1' } },
          { mimeType: 'text/plain', body: { data: b64('Recovered plain text.') } },
        ],
      }),
    );
    expect(parsed.text).toBe('Recovered plain text.');
  });

  it('returns empty text when the payload is missing or unreadable', () => {
    expect(readMessageContent(message(undefined)).text).toBe('');
    expect(readMessageContent(message('nope')).text).toBe('');
    expect(readMessageContent(message({ mimeType: 'text/plain', body: {} })).text).toBe('');
  });

  it('rejects a response without ids and does not put body text on the error', () => {
    const secret = 'SECRET_BODY_SHOULD_NOT_LEAK';
    try {
      readMessageContent({ payload: { mimeType: 'text/plain', body: { data: b64(secret) } } });
      throw new Error('expected parse failure');
    } catch (err) {
      expect(err).toBeInstanceOf(GoogleApiError);
      expect((err as Error).message).toBe('Google request failed');
      expect(JSON.stringify(err)).not.toContain(secret);
      expect(String(err)).not.toContain(secret);
    }
  });

  it('strips quoted replies and signatures, then truncates to 12,000 characters', () => {
    const parsed = readMessageContent(
      message({
        mimeType: 'text/plain',
        body: {
          data: b64(
            [
              'We can meet Thursday.',
              '',
              '-- ',
              'Jane Recruiter',
              'Acme Talent',
              '',
              'On Mon, Jun 1, 2026 at 10:00 AM Candidate wrote:',
              '> Are you free this week?',
            ].join('\n'),
          ),
        },
      }),
    );
    expect(parsed.text).toBe('We can meet Thursday.');

    const long = 'a'.repeat(MESSAGE_CONTENT_MAX_CHARS + 25);
    const truncated = readMessageContent(
      message({ mimeType: 'text/plain', body: { data: b64(long) } }),
    );
    expect(truncated.truncated).toBe(true);
    expect(truncated.text).toHaveLength(MESSAGE_CONTENT_MAX_CHARS);
  });
});

describe('cleanMessageText', () => {
  it('cuts Outlook-style original-message blocks', () => {
    expect(
      cleanMessageText(
        ['Looping in the hiring manager.', '-----Original Message-----', 'From: Old'].join('\n'),
      ).text,
    ).toBe('Looping in the hiring manager.');
  });
});

describe('parseCalendarEvent', () => {
  it('unfolds wrapped lines and reads UTC timestamps', () => {
    const event = parseCalendarEvent(
      [
        'BEGIN:VEVENT',
        'SUMMARY:Phone screen',
        'DTSTART:20260615T140000Z',
        'DTEND:20260615T143000Z',
        'LOCATION:Zoom',
        'URL:https://zoom.example/j/1',
        'END:VEVENT',
      ].join('\n'),
    );
    expect(event).toMatchObject({
      summary: 'Phone screen',
      startsAt: '2026-06-15T14:00:00.000Z',
      endsAt: '2026-06-15T14:30:00.000Z',
      location: 'Zoom',
      meetingUrl: 'https://zoom.example/j/1',
    });
  });

  it('returns null for calendar text without a VEVENT', () => {
    expect(parseCalendarEvent('BEGIN:VCALENDAR\nEND:VCALENDAR')).toBeNull();
  });
});
