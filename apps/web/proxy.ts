import { NextResponse, type NextRequest } from 'next/server';

/**
 * Optimistic gate only. Either session cookie name counts as "a cookie is present".
 * The API decides whether that cookie is a live session.
 */
const SESSION_COOKIES = ['peepo_session', '__Host-peepo_session'] as const;

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  const { pathname, searchParams } = request.nextUrl;

  if (pathname.startsWith('/mailboxes') && !hasSession) {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }
  if (pathname === '/sign-in' && hasSession && !searchParams.has('error')) {
    return NextResponse.redirect(new URL('/mailboxes', request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/mailboxes/:path*', '/sign-in'],
};
