/**
 * Date coercion and sanity checks for extraction.
 * Relative phrases resolve against the email `receivedAt` in the user's IANA timezone.
 * Values more than two years from `receivedAt` become null. Source text is never copied into errors.
 */

export const DATE_SANITY_YEARS = 2;

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface DateResolution {
  value: string | null;
  resolvedRelative: boolean;
  unparseable: boolean;
  outOfRange: boolean;
}

export function resolveTimeZone(timeZone: string | null | undefined): string {
  if (timeZone === null || timeZone === undefined || timeZone.trim().length === 0) return 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    return timeZone;
  } catch {
    return 'UTC';
  }
}

export function resolveApplicationDate(
  raw: string | null,
  receivedAt: Date,
  timeZone: string,
): DateResolution {
  if (raw === null) return emptyResolution();
  const zone = resolveTimeZone(timeZone);
  const isoDate = asIsoDate(raw);
  const relative = isoDate === null ? resolveRelativeDay(raw, receivedAt, zone) : isoDate;
  if (relative === null) {
    return { value: null, resolvedRelative: false, unparseable: true, outOfRange: false };
  }
  if (dateOutOfRange(relative, receivedAt, zone)) {
    return {
      value: null,
      resolvedRelative: isoDate === null,
      unparseable: false,
      outOfRange: true,
    };
  }
  return {
    value: relative,
    resolvedRelative: isoDate === null,
    unparseable: false,
    outOfRange: false,
  };
}

export function resolveDateTime(
  raw: string | null,
  receivedAt: Date,
  timeZone: string,
): DateResolution {
  if (raw === null) return emptyResolution();
  const zone = resolveTimeZone(timeZone);
  const isoDateTime = asIsoDateTime(raw);
  if (isoDateTime !== null) {
    if (instantOutOfRange(isoDateTime, receivedAt)) {
      return { value: null, resolvedRelative: false, unparseable: false, outOfRange: true };
    }
    return { value: isoDateTime, resolvedRelative: false, unparseable: false, outOfRange: false };
  }
  const isoDate = asIsoDate(raw);
  const day = isoDate ?? resolveRelativeDay(raw, receivedAt, zone);
  if (day === null) {
    return { value: null, resolvedRelative: false, unparseable: true, outOfRange: false };
  }
  if (dateOutOfRange(day, receivedAt, zone)) {
    return {
      value: null,
      resolvedRelative: isoDate === null,
      unparseable: false,
      outOfRange: true,
    };
  }
  return {
    value: startOfDayIso(day, zone),
    resolvedRelative: isoDate === null,
    unparseable: false,
    outOfRange: false,
  };
}

function emptyResolution(): DateResolution {
  return { value: null, resolvedRelative: false, unparseable: false, outOfRange: false };
}

function asIsoDate(raw: string): string | null {
  const trimmed = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

function asIsoDateTime(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return null;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : trimmed;
}

function resolveRelativeDay(raw: string, receivedAt: Date, timeZone: string): string | null {
  const phrase = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const today = ymdInZone(receivedAt, timeZone);
  if (phrase === 'today') return formatYmd(today);
  if (phrase === 'tomorrow') return formatYmd(addDays(today, 1));
  if (phrase === 'yesterday') return formatYmd(addDays(today, -1));
  if (phrase === 'next week') return formatYmd(addDays(today, 7));

  const inDays = /^in (\d{1,3}) days?$/.exec(phrase);
  if (inDays) return formatYmd(addDays(today, Number(inDays[1])));
  const inWeeks = /^in (\d{1,2}) weeks?$/.exec(phrase);
  if (inWeeks) return formatYmd(addDays(today, Number(inWeeks[1]) * 7));

  const named = /^(next|this) (sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/.exec(
    phrase,
  );
  if (named) {
    const target = WEEKDAYS[named[2] ?? ''];
    if (target === undefined) return null;
    const current = weekdayInZone(receivedAt, timeZone);
    let delta = (target - current + 7) % 7;
    if (named[1] === 'next') delta = delta === 0 ? 7 : delta + 7;
    if (named[1] === 'this' && delta === 0) delta = 0;
    return formatYmd(addDays(today, delta));
  }

  const bare = /^(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/.exec(phrase);
  if (bare) {
    const target = WEEKDAYS[bare[1] ?? ''];
    if (target === undefined) return null;
    const current = weekdayInZone(receivedAt, timeZone);
    const delta = (target - current + 7) % 7;
    return formatYmd(addDays(today, delta === 0 ? 7 : delta));
  }
  return null;
}

interface Ymd {
  year: number;
  month: number;
  day: number;
}

function ymdInZone(instant: Date, timeZone: string): Ymd {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  return {
    year: Number(part(parts, 'year')),
    month: Number(part(parts, 'month')),
    day: Number(part(parts, 'day')),
  };
}

function weekdayInZone(instant: Date, timeZone: string): number {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(instant);
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[weekday] ?? 0;
}

function addDays(ymd: Ymd, days: number): Ymd {
  const utc = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + days));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

function formatYmd(ymd: Ymd): string {
  return `${String(ymd.year).padStart(4, '0')}-${String(ymd.month).padStart(2, '0')}-${String(ymd.day).padStart(2, '0')}`;
}

function startOfDayIso(day: string, timeZone: string): string {
  const offset = offsetForLocalDay(day, timeZone);
  return `${day}T00:00:00${offset}`;
}

function offsetForLocalDay(day: string, timeZone: string): string {
  const probe = new Date(`${day}T12:00:00Z`);
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(probe)
      .find((item) => item.type === 'timeZoneName')?.value ?? 'GMT';
  if (name === 'GMT' || name === 'UTC') return 'Z';
  const match = /(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?/.exec(name);
  if (!match) return 'Z';
  const hours = (match[2] ?? '0').padStart(2, '0');
  const minutes = (match[3] ?? '00').padStart(2, '0');
  return `${match[1]}${hours}:${minutes}`;
}

function dateOutOfRange(day: string, receivedAt: Date, timeZone: string): boolean {
  const received = ymdInZone(receivedAt, timeZone);
  const receivedUtc = Date.UTC(received.year, received.month - 1, received.day);
  const [year, month, date] = day.split('-').map(Number);
  if (year === undefined || month === undefined || date === undefined) return true;
  const valueUtc = Date.UTC(year, month - 1, date);
  const limit = DATE_SANITY_YEARS * 365 * 24 * 60 * 60 * 1000;
  return Math.abs(valueUtc - receivedUtc) > limit;
}

function instantOutOfRange(iso: string, receivedAt: Date): boolean {
  const value = new Date(iso).getTime();
  if (Number.isNaN(value)) return true;
  const limit = DATE_SANITY_YEARS * 365 * 24 * 60 * 60 * 1000;
  return Math.abs(value - receivedAt.getTime()) > limit;
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((item) => item.type === type)?.value ?? '';
}
