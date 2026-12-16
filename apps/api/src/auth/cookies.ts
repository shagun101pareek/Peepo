import type { Request, Response } from 'express';
import { oauthStateCookie, sessionCookie, type SecureCookieOptions } from '@peepo/core';

/** Express's `signed` option needs cookie-parser. Our OAuth value carries its own HMAC. */
function browserOptions(options: SecureCookieOptions) {
  const copy = { ...options };
  delete copy.signed;
  return copy;
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.get('cookie');
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sessionCookieName(secure: boolean): string {
  return sessionCookie(secure).name;
}

export function oauthCookieName(secure: boolean): string {
  return oauthStateCookie(secure).name;
}

export function setSessionCookie(res: Response, secure: boolean, token: string): void {
  const { name, options } = sessionCookie(secure);
  res.cookie(name, token, browserOptions(options));
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  const { name } = sessionCookie(secure);
  res.clearCookie(name, { path: '/', httpOnly: true, secure, sameSite: 'lax' });
}

export function setOAuthCookie(res: Response, secure: boolean, sealed: string): void {
  const { name, options } = oauthStateCookie(secure);
  res.cookie(name, sealed, browserOptions(options));
}

export function clearOAuthCookie(res: Response, secure: boolean): void {
  const { name } = oauthStateCookie(secure);
  res.clearCookie(name, { path: '/', httpOnly: true, secure, sameSite: 'lax' });
}
