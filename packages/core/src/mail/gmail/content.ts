import { GoogleApiError } from '../google-error.ts';
import { parseCalendarEvent, type GmailCalendarEvent } from './calendar.ts';
import { cleanMessageText, htmlToPlainText } from './clean.ts';
import { collectMimeParts } from './mime.ts';

/**
 * In-memory Gmail body used by later processing. Never persist, log, enqueue, or put `text`
 * on an error. Callers must drop this object when the job finishes.
 */
export interface GmailMessageContent {
  id: string;
  threadId: string;
  labelIds: string[];
  text: string;
  truncated: boolean;
  calendar: GmailCalendarEvent | null;
}

export function readMessageContent(body: unknown): GmailMessageContent {
  if (typeof body !== 'object' || body === null) throw new GoogleApiError('permanent', 200);
  const record = body as Record<string, unknown>;
  const id = record['id'];
  const threadId = record['threadId'];
  if (typeof id !== 'string' || id.length === 0) throw new GoogleApiError('permanent', 200);
  if (typeof threadId !== 'string' || threadId.length === 0) {
    throw new GoogleApiError('permanent', 200);
  }
  const labelIds = Array.isArray(record['labelIds'])
    ? record['labelIds'].filter((v): v is string => typeof v === 'string')
    : [];

  const collected = collectMimeParts(record['payload']);
  const plain = collected.plain
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n\n');
  const html = collected.html
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n\n');
  const source = plain.length > 0 ? plain : html.length > 0 ? htmlToPlainText(html) : '';
  const cleaned = cleanMessageText(source);

  let calendar: GmailCalendarEvent | null = null;
  for (const part of collected.calendar) {
    calendar = parseCalendarEvent(part);
    if (calendar !== null) break;
  }

  return {
    id,
    threadId,
    labelIds,
    text: cleaned.text,
    truncated: cleaned.truncated,
    calendar,
  };
}
