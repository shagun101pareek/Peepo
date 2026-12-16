import type { Metadata } from 'next';
import { MailboxSettings } from './mailbox-settings';

export const metadata: Metadata = { title: 'Mailboxes · Peepo' };

export default async function MailboxesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const params = await searchParams;
  const error = typeof params.error === 'string' ? params.error : undefined;
  return <MailboxSettings errorCode={error} />;
}
