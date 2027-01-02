const LEGAL_SUFFIX =
  /\b(incorporated|inc|llc|ltd|limited|gmbh|pvt|plc|corp|corporation|co|company)\b/g;

const TITLE_SYNONYMS: Record<string, string> = {
  sr: 'senior',
  jr: 'junior',
};

/** Architecture matching key: lower-case, punctuation stripped, legal suffixes removed. */
export function normalizeCompany(company: string | null | undefined): string | null {
  if (company === null || company === undefined) return null;
  LEGAL_SUFFIX.lastIndex = 0;
  const normalized = company
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(LEGAL_SUFFIX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length > 0 ? normalized : null;
}

/** Lower-case titles, seniority synonyms collapsed, bracketed requisition codes removed. */
export function normalizeJobTitle(title: string | null | undefined): string | null {
  if (title === null || title === undefined) return null;
  const normalized = title
    .toLowerCase()
    .replace(/\[[^\]]*]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length > 0)
    .map((token) => TITLE_SYNONYMS[token] ?? token)
    .join(' ');
  return normalized.length > 0 ? normalized : null;
}

export function normalizeReqId(reqId: string | null | undefined): string | null {
  if (reqId === null || reqId === undefined) return null;
  const normalized = reqId.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeEmail(email: string | null | undefined): string | null {
  if (email === null || email === undefined) return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}
