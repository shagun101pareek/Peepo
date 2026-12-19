/**
 * Minimal RFC 5322 address parsing for Gmail metadata headers.
 * Values are never logged; callers persist only the extracted fields.
 */

export interface ParsedAddress {
  email: string | null;
  name: string | null;
}

export function parseAddressHeader(raw: string | null | undefined): ParsedAddress {
  if (raw === null || raw === undefined) return { email: null, name: null };
  const value = raw.trim();
  if (value.length === 0) return { email: null, name: null };

  const angle = value.match(/^(.*?)\s*<([^>]+)>\s*$/);
  if (angle) {
    const namePart = (angle[1] ?? '').trim().replace(/^"|"$/g, '');
    const email = normalizeEmail(angle[2] ?? '');
    return { email, name: namePart.length > 0 ? namePart : null };
  }

  if (value.includes('@') && !value.includes(' ')) {
    return { email: normalizeEmail(value), name: null };
  }

  return { email: null, name: value.length > 0 ? value : null };
}

function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  return email.includes('@') ? email : null;
}

/**
 * Cheap rule prefilter before any AI. Returns a machine reason when the message
 * should be IGNORED, otherwise null.
 */
export function prefilterIgnoreReason(input: {
  mailboxEmail: string;
  fromAddress: string | null;
  autoSubmitted: string | null;
}): 'self_sent' | 'auto_reply' | null {
  const mailbox = input.mailboxEmail.toLowerCase();
  if (input.fromAddress !== null && input.fromAddress.toLowerCase() === mailbox) {
    return 'self_sent';
  }
  const auto = input.autoSubmitted?.trim().toLowerCase();
  if (auto !== undefined && auto.length > 0 && auto !== 'no') {
    return 'auto_reply';
  }
  return null;
}
