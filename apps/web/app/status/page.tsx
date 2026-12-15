import type { Metadata } from 'next';
import { ApiStatus } from './api-status';

export const metadata: Metadata = { title: 'Status · Peepo' };

export default function StatusPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-2xl font-semibold tracking-tight">System status</h1>
      <ApiStatus />
    </main>
  );
}
