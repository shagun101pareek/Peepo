/**
 * Claims we accept from a verified Google ID token. Signature, audience and expiry are
 * checked by the OAuth client before this runs. This step rejects an unverified email and
 * an unexpected issuer, and it never includes the raw token in an error.
 */

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

export function readGoogleIdentity(claims: object | undefined): GoogleIdentity | undefined {
  if (claims === undefined) return undefined;
  const record = claims as Record<string, unknown>;
  const iss = record['iss'];
  const sub = record['sub'];
  const email = record['email'];
  const verified = record['email_verified'];
  if (typeof iss !== 'string' || !ISSUERS.has(iss)) return undefined;
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 255) return undefined;
  if (typeof email !== 'string' || !email.includes('@')) return undefined;
  if (verified !== true) return undefined;
  const name = record['name'];
  const picture = record['picture'];
  return {
    sub,
    email: email.toLowerCase(),
    name: typeof name === 'string' && name.length > 0 ? name : null,
    avatarUrl: typeof picture === 'string' && picture.length > 0 ? picture : null,
  };
}
