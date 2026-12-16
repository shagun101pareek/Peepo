import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-4xl font-semibold tracking-tight">Peepo</h1>
      <p className="text-lg text-muted-foreground">
        Track your job applications automatically from your inbox. Sign in with Google, then connect
        a mailbox with read-only access.
      </p>
      <div className="flex gap-3">
        <Button asChild>
          <Link href="/sign-in">Sign in</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/status">System status</Link>
        </Button>
      </div>
    </main>
  );
}
