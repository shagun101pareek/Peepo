import { ATS_SENDER_DOMAINS } from '../mail/gmail/ats.ts';

/**
 * Literal grounding for extraction fields. Unsupported claims are dropped to null.
 * Source text stays in the caller's memory; this module never logs or returns it.
 */

export interface GroundingSource {
  subject: string | null;
  snippet: string | null;
  bodyText: string;
  fromName: string | null;
  fromAddress: string | null;
}

const ATS_DOMAINS = new Set<string>(ATS_SENDER_DOMAINS);
const LEGAL_SUFFIX =
  /\b(incorporated|inc|llc|ltd|limited|gmbh|pvt|plc|corp|corporation|co|company)\b/g;

export function sourceHaystack(source: GroundingSource): string {
  return [source.subject, source.snippet, source.bodyText, source.fromName]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('\n');
}

export function isGroundedLiteral(claim: string, haystack: string): boolean {
  const needle = claim.trim();
  if (needle.length === 0) return false;
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

export function isGroundedEmail(email: string, haystack: string): boolean {
  return isGroundedLiteral(email, haystack);
}

export function isGroundedUrl(url: string, haystack: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  if (haystack.includes(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    const withoutSlash = `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`;
    return (
      haystack.includes(withoutSlash) || haystack.toLowerCase().includes(trimmed.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function isGroundedCompany(company: string, source: GroundingSource): boolean {
  const haystack = sourceHaystack(source);
  if (containsCompany(company, haystack)) return true;
  if (source.fromName !== null && containsCompany(company, source.fromName)) return true;
  return companyMatchesSenderDomain(company, source.fromAddress);
}

export function companyMatchesSenderDomain(company: string, fromAddress: string | null): boolean {
  if (fromAddress === null) return false;
  const domain = senderDomain(fromAddress);
  if (domain === null || isAtsDomain(domain)) return false;
  const companyKey = normalizeCompany(company);
  if (companyKey.length < 2) return false;
  const labels = domain.split('.').filter((label) => label.length > 0);
  return labels.some((label) => label === companyKey || label.replace(/-/g, '') === companyKey);
}

export function isAtsDomain(domain: string): boolean {
  const value = domain.toLowerCase();
  for (const ats of ATS_DOMAINS) {
    if (value === ats || value.endsWith(`.${ats}`)) return true;
  }
  return false;
}

function containsCompany(company: string, text: string): boolean {
  const needle = company.trim();
  if (needle.length === 0) return false;
  return text.toLowerCase().includes(needle.toLowerCase());
}

function senderDomain(fromAddress: string): string | null {
  const at = fromAddress.lastIndexOf('@');
  if (at < 0 || at === fromAddress.length - 1) return null;
  return fromAddress
    .slice(at + 1)
    .trim()
    .toLowerCase();
}

function normalizeCompany(company: string): string {
  return company
    .toLowerCase()
    .replace(LEGAL_SUFFIX, ' ')
    .replace(/[^a-z0-9]+/g, '');
}
