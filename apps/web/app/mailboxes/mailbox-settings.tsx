'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailboxListResponse, MeResponse } from '@peepo/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, getJson, sendEmpty } from '@/lib/api';
import { mailboxErrorMessage, mailboxStatusLabel } from '@/lib/auth-copy';

export function MailboxSettings({ errorCode }: { errorCode?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const sentToSignIn = useRef(false);
  const me = useQuery({ queryKey: ['me'], queryFn: () => getJson('/api/v1/me', MeResponse) });
  const mailboxes = useQuery({
    queryKey: ['mailboxes'],
    queryFn: () => getJson('/api/v1/mailboxes', MailboxListResponse),
  });
  const notice = mailboxErrorMessage(errorCode);

  useEffect(() => {
    const error = me.error ?? mailboxes.error;
    if (!(error instanceof ApiError) || error.code !== 'UNAUTHENTICATED' || sentToSignIn.current)
      return;
    sentToSignIn.current = true;
    // Drop the dead cookie first. Otherwise the proxy sends /sign-in straight back here.
    void sendEmpty('/api/v1/auth/logout', 'POST')
      .catch(() => undefined)
      .then(() => {
        router.push('/sign-in');
      });
  }, [mailboxes.error, me.error, router]);

  const disconnect = useMutation({
    mutationFn: (id: string) => sendEmpty(`/api/v1/mailboxes/${id}`, 'DELETE'),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['mailboxes'] });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });

  const signOut = useMutation({
    mutationFn: () => sendEmpty('/api/v1/auth/logout', 'POST'),
    onSuccess: () => {
      router.push('/');
    },
  });

  const rows = mailboxes.data ?? [];
  const needsReconnect = rows.some((row) => row.status === 'REAUTH_REQUIRED');

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-8 px-6 py-10">
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">Peepo</p>
          <h1 className="text-3xl font-semibold tracking-tight">Mailbox</h1>
          {me.data ? (
            <p className="text-sm text-muted-foreground">
              {me.data.name ? `${me.data.name} · ` : ''}
              {me.data.email}
            </p>
          ) : null}
        </div>
        <Button variant="outline" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
          Sign out
        </Button>
      </header>

      <p className="text-sm text-muted-foreground">
        Google has not verified Peepo yet. The consent screen will warn you, and Gmail access
        expires about a week after you connect. Reconnect here when it does. Disconnecting removes
        the stored tokens and leaves the mailbox row in place.
      </p>

      {needsReconnect ? (
        <div
          className="flex flex-col items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3"
          role="status"
        >
          <p className="text-sm font-medium">Gmail access expired. Reconnect to keep tracking.</p>
          <Button asChild size="sm">
            <a href="/api/v1/mailboxes/gmail/connect">Reconnect Gmail</a>
          </Button>
        </div>
      ) : null}

      {notice ? (
        <p
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm"
          role="alert"
        >
          {notice}
        </p>
      ) : null}

      {mailboxes.isPending ? <p className="text-muted-foreground">Loading mailbox…</p> : null}

      {mailboxes.isError &&
      !(mailboxes.error instanceof ApiError && mailboxes.error.code === 'UNAUTHENTICATED') ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border p-4" role="alert">
          <p className="font-medium text-destructive">Could not load mailboxes</p>
          <Button size="sm" variant="outline" onClick={() => void mailboxes.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}

      {rows.length === 0 && mailboxes.isSuccess ? (
        <section className="flex flex-col items-start gap-4 rounded-lg border p-4">
          <div className="flex flex-col gap-1">
            <h2 className="font-medium">No mailbox connected</h2>
            <p className="text-sm text-muted-foreground">
              Connect Gmail with read-only access. Peepo does not send mail or change your inbox.
            </p>
          </div>
          <Button asChild>
            <a href="/api/v1/mailboxes/gmail/connect">Connect Gmail</a>
          </Button>
        </section>
      ) : null}

      <ul className="flex flex-col gap-4">
        {rows.map((row) => {
          const readOnly = row.scopes.some((scope) => scope.endsWith('/auth/gmail.readonly'));
          return (
            <li key={row.id} className="flex flex-col gap-4 rounded-lg border p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <h2 className="font-medium">{row.emailAddress}</h2>
                  <p className="text-sm text-muted-foreground">
                    {mailboxStatusLabel(row.status)}
                    {readOnly ? ' · Read-only' : ''}
                  </p>
                </div>
                {row.status === 'ACTIVE' || row.status === 'ERROR' ? (
                  <Button
                    variant="outline"
                    onClick={() => disconnect.mutate(row.id)}
                    disabled={disconnect.isPending}
                  >
                    Disconnect
                  </Button>
                ) : (
                  <Button asChild>
                    <a href="/api/v1/mailboxes/gmail/connect">
                      {row.status === 'REAUTH_REQUIRED' ? 'Reconnect' : 'Connect'}
                    </a>
                  </Button>
                )}
              </div>
              {disconnect.isError ? (
                <p className="text-sm text-destructive" role="alert">
                  Could not disconnect this mailbox.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </main>
  );
}
