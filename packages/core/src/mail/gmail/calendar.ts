/**
 * Minimal iCalendar reader for Gmail `text/calendar` parts.
 * Only the first VEVENT is kept. DESCRIPTION is scanned for a meeting URL and then discarded.
 * Parse failures return null; they never include calendar text in an error.
 */

export interface GmailCalendarEvent {
  summary: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  location: string | null;
  meetingUrl: string | null;
}

const URL_RE = /https?:\/\/[^\s<>"']{1,500}/i;

export function parseCalendarEvent(raw: string): GmailCalendarEvent | null {
  const unfolded = unfoldIcs(raw);
  const block = firstVevent(unfolded);
  if (block === null) return null;

  const props = readProperties(block);
  const start = props.get('DTSTART');
  const end = props.get('DTEND');
  const location = unescapeIcs(props.get('LOCATION')?.value ?? '') || null;
  const urlProp = unescapeIcs(props.get('URL')?.value ?? '') || null;
  const description = unescapeIcs(props.get('DESCRIPTION')?.value ?? '');
  const conference = unescapeIcs(props.get('X-GOOGLE-CONFERENCE')?.value ?? '');

  return {
    summary: emptyToNull(unescapeIcs(props.get('SUMMARY')?.value ?? '')),
    startsAt: start === undefined ? null : formatIcsDate(start.value),
    endsAt: end === undefined ? null : formatIcsDate(end.value),
    timezone: start?.params.get('TZID') ?? end?.params.get('TZID') ?? null,
    location,
    meetingUrl:
      firstUrl(urlProp) ?? firstUrl(location) ?? firstUrl(conference) ?? firstUrl(description),
  };
}

interface IcsProperty {
  value: string;
  params: Map<string, string>;
}

function unfoldIcs(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');
}

function firstVevent(ics: string): string | null {
  const start = ics.search(/BEGIN:VEVENT/i);
  if (start < 0) return null;
  const end = ics.slice(start).search(/END:VEVENT/i);
  if (end < 0) return null;
  return ics.slice(start, start + end);
}

function readProperties(block: string): Map<string, IcsProperty> {
  const props = new Map<string, IcsProperty>();
  for (const line of block.split('\n')) {
    const parsed = parsePropertyLine(line);
    if (parsed === null) continue;
    if (!props.has(parsed.name)) props.set(parsed.name, parsed.property);
  }
  return props;
}

function parsePropertyLine(line: string): { name: string; property: IcsProperty } | null {
  const colon = line.indexOf(':');
  if (colon <= 0) return null;
  const left = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [rawName, ...paramParts] = left.split(';');
  if (rawName === undefined || rawName.length === 0) return null;
  const name = rawName.trim().toUpperCase();
  if (name === 'BEGIN' || name === 'END') return null;
  const params = new Map<string, string>();
  for (const part of paramParts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    params.set(part.slice(0, eq).trim().toUpperCase(), part.slice(eq + 1).trim());
  }
  return { name, property: { value, params } };
}

function formatIcsDate(value: string): string | null {
  const trimmed = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(trimmed);
  if (!dateTime) return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : null;
  const iso = `${dateTime[1]}-${dateTime[2]}-${dateTime[3]}T${dateTime[4]}:${dateTime[5]}:${dateTime[6]}`;
  return dateTime[7] === 'Z' ? `${iso}.000Z` : iso;
}

function unescapeIcs(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function firstUrl(value: string | null): string | null {
  if (value === null || value.length === 0) return null;
  const match = URL_RE.exec(value);
  return match?.[0] ?? null;
}

function emptyToNull(value: string): string | null {
  return value.length > 0 ? value : null;
}
