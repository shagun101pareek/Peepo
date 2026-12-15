'use client';

import { useQuery } from '@tanstack/react-query';
import { MetaResponse } from '@peepo/shared';
import { Button } from '@/components/ui/button';
import { ApiError, getJson } from '@/lib/api';

/**
 * Calls GET /api/v1/meta from the browser through the same-origin rewrite (D2). A version here
 * proves browser → web → rewrite → API works end to end.
 */
export function ApiStatus() {
  const meta = useQuery({
    queryKey: ['meta'],
    queryFn: () => getJson('/api/v1/meta', MetaResponse),
  });

  if (meta.isPending) {
    return <p className="text-muted-foreground">Checking the API…</p>;
  }

  if (meta.isError) {
    const code = meta.error instanceof ApiError ? meta.error.code : 'UNKNOWN';
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border p-4" role="alert">
        <p className="font-medium text-destructive">API unreachable</p>
        <p className="text-sm text-muted-foreground">Error code: {code}</p>
        <Button size="sm" variant="outline" onClick={() => void meta.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg border p-4 text-sm">
      <dt className="text-muted-foreground">API</dt>
      <dd className="font-medium" data-testid="api-state">
        Connected
      </dd>
      <dt className="text-muted-foreground">Version</dt>
      <dd data-testid="api-version">{meta.data.version}</dd>
      <dt className="text-muted-foreground">Commit</dt>
      <dd className="font-mono">{meta.data.commit ?? 'not set (local build)'}</dd>
    </dl>
  );
}
