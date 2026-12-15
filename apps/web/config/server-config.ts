/**
 * Build/server-time configuration for the web app: the API rewrite target and security headers.
 * Used by next.config.ts only; nothing here reaches the browser bundle.
 */

/**
 * Validates API_ORIGIN, the target of the same-origin rewrite (D2). It is read when the server
 * starts or the app is built, so a missing or malformed value fails loudly instead of producing
 * a site whose /api calls silently 404.
 *
 * Plain http is accepted only for a loopback API (local development, local production builds,
 * CI). Any other target is reached over a network (Vercel → Railway) and must use https.
 * The rule keys on the host, not NODE_ENV, because `next build` always runs as production.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function apiOrigin(value: string | undefined): string {
  if (value === undefined || value === '') {
    throw new Error('API_ORIGIN is required (see .env.example)');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('API_ORIGIN must be a URL such as https://api.example.com');
  }
  if (url.origin !== value) {
    throw new Error(
      'API_ORIGIN must be an origin: scheme and host only, no path or trailing slash',
    );
  }
  if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('API_ORIGIN must use https unless it points at localhost');
  }
  return value;
}

export interface Header {
  key: string;
  value: string;
}

/**
 * Baseline Content-Security-Policy. Phase 8 replaces 'unsafe-inline' for scripts with per-request
 * nonces; Next.js needs inline scripts for hydration until then. Development additionally needs
 * 'unsafe-eval' (React Refresh) and WebSocket connections (hot reload).
 */
export function contentSecurityPolicy(dev: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...(dev ? ['ws:'] : [])],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  if (!dev) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

export function securityHeaders(dev: boolean): Header[] {
  const headers: Header[] = [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy(dev) },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  ];
  if (!dev) {
    // No includeSubDomains/preload until the production domain is decided (ARCHITECTURE.md §16).
    headers.push({ key: 'Strict-Transport-Security', value: 'max-age=63072000' });
  }
  return headers;
}
