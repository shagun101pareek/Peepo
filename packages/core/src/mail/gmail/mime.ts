/**
 * Walks a Gmail `format=full` payload and decodes text parts in memory.
 * Attachments other than calendar are ignored. Decode failures skip the part.
 */

export interface CollectedMimeParts {
  plain: string[];
  html: string[];
  calendar: string[];
}

const MAX_DEPTH = 20;
const MAX_PARTS = 200;
const CALENDAR_TYPES = new Set(['text/calendar', 'application/ics', 'application/icalendar']);

export function collectMimeParts(payload: unknown): CollectedMimeParts {
  const collected: CollectedMimeParts = { plain: [], html: [], calendar: [] };
  walk(payload, collected, 0, { count: 0 });
  return collected;
}

function walk(
  part: unknown,
  collected: CollectedMimeParts,
  depth: number,
  seen: { count: number },
): void {
  if (depth > MAX_DEPTH || seen.count >= MAX_PARTS) return;
  if (typeof part !== 'object' || part === null) return;
  seen.count += 1;
  const row = part as Record<string, unknown>;
  const mimeType = typeof row['mimeType'] === 'string' ? row['mimeType'] : '';
  const media = mediaType(mimeType);
  const children = row['parts'];

  if (media.startsWith('multipart/') || Array.isArray(children)) {
    if (Array.isArray(children)) {
      for (const child of children) walk(child, collected, depth + 1, seen);
    }
    return;
  }

  const filename = typeof row['filename'] === 'string' ? row['filename'].trim() : '';
  const calendar = CALENDAR_TYPES.has(media);
  if (filename.length > 0 && !calendar) return;

  const decoded = decodePart(row, mimeType);
  if (decoded === null || decoded.length === 0) return;
  if (calendar) collected.calendar.push(decoded);
  else if (media === 'text/plain') collected.plain.push(decoded);
  else if (media === 'text/html') collected.html.push(decoded);
}

function decodePart(part: Record<string, unknown>, mimeType: string): string | null {
  const body = part['body'];
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as Record<string, unknown>)['data'];
  if (typeof data !== 'string' || data.length === 0) return null;
  const bytes = decodeBase64Url(data);
  if (bytes === null || bytes.length === 0) return null;
  return decodeCharset(bytes, charsetOf(part, mimeType));
}

function decodeBase64Url(data: string): Buffer | null {
  const normalized = data.replace(/\s+/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (normalized.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(normalized)) return null;
  try {
    return Buffer.from(normalized, 'base64url');
  } catch {
    return null;
  }
}

function charsetOf(part: Record<string, unknown>, mimeType: string): string {
  const fromMime = charsetFrom(mimeType);
  if (fromMime !== null) return fromMime;
  const headers = part['headers'];
  if (!Array.isArray(headers)) return 'utf-8';
  for (const header of headers) {
    if (typeof header !== 'object' || header === null) continue;
    const row = header as Record<string, unknown>;
    if (typeof row['name'] !== 'string' || typeof row['value'] !== 'string') continue;
    if (row['name'].toLowerCase() !== 'content-type') continue;
    const fromHeader = charsetFrom(row['value']);
    if (fromHeader !== null) return fromHeader;
  }
  return 'utf-8';
}

function charsetFrom(value: string): string | null {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(value);
  const charset = match?.[1]?.trim();
  return charset !== undefined && charset.length > 0 ? charset : null;
}

function mediaType(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

function decodeCharset(bytes: Buffer, charset: string): string {
  const label = normalizeCharset(charset);
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function normalizeCharset(charset: string): string {
  const value = charset.trim().toLowerCase();
  if (value === 'utf8' || value === 'utf-8') return 'utf-8';
  if (value === 'latin1' || value === 'iso-8859-1' || value === 'iso8859-1') return 'iso-8859-1';
  if (value === 'windows-1252' || value === 'cp1252') return 'windows-1252';
  if (value === 'us-ascii' || value === 'ascii') return 'utf-8';
  return value.length > 0 ? value : 'utf-8';
}
