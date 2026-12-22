import { GoogleApiError, classifyGoogleFailure } from '../google-error.ts';

export async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; json: unknown }> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw new GoogleApiError('transient', 0);
  }
  const json: unknown = await response.json().catch(() => undefined);
  return { status: response.status, json };
}

export async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  body: URLSearchParams,
): Promise<{ status: number; json: unknown }> {
  return requestJson(fetchImpl, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
}

export async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  accessToken: string,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  return requestJson(fetchImpl, url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

export function throwIfNotOk(status: number, json: unknown): void {
  if (status === 200) return;
  throw new GoogleApiError(classifyGoogleFailure(status, json), status);
}
