import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { signInErrorMessage } from '@/lib/auth-copy';

export const metadata: Metadata = { title: 'Sign in · Peepo' };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const params = await searchParams;
  const code = typeof params.error === 'string' ? params.error : undefined;
  const message = signInErrorMessage(code);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6">
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          <Link href="/" className="hover:underline">
            Peepo
          </Link>
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-muted-foreground">
          Use the Google account you want Peepo to know you by. This step does not read your email.
          You connect a mailbox afterwards, and only with read-only access.
        </p>
      </div>
      {message ? (
        <p
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm"
          role="alert"
        >
          {message}
        </p>
      ) : null}
      <Button asChild>
        <a href="/api/v1/auth/google/start">Continue with Google</a>
      </Button>
    </main>
  );
}
