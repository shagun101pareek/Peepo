import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-4xl font-semibold tracking-tight">Peepo</h1>
      <p className="text-lg text-muted-foreground">
        Track your job applications automatically from your inbox. Sign-in and Gmail connection
        arrive in the next release.
      </p>
      <div>
        <Button asChild variant="outline">
          <Link href="/status">System status</Link>
        </Button>
      </div>
    </main>
  );
}
