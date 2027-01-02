import {
  DEV_GOOGLE_CLIENT_ID,
  DEV_OAUTH_COOKIE_SECRET,
  DEV_TOKEN_ENC_KEY_V1,
  createTokenKeyring,
  parseKeyMaterial,
  type TokenKeyring,
} from '@peepo/core';
import { captureLogger as capture } from '@peepo/testkit';
import type { GoogleClient } from '../src/google/client.ts';

export { freePort, integrationEnv, startProcess, tcpProxy, waitFor } from '@peepo/testkit';

export const APP_ORIGIN = 'http://localhost:3000';

export const captureLogger = () => capture('api-test');

/** Dev key material the API tests share. Production refuses these exact values. */
export function authMaterial(): { tokenKeys: TokenKeyring; oauthSecret: Buffer; clientId: string } {
  const oauthSecret = parseKeyMaterial(DEV_OAUTH_COOKIE_SECRET);
  if (oauthSecret === undefined) throw new Error('dev oauth secret is not valid key material');
  return {
    tokenKeys: createTokenKeyring({ currentVersion: 1, v1: DEV_TOKEN_ENC_KEY_V1 }),
    oauthSecret,
    clientId: DEV_GOOGLE_CLIENT_ID,
  };
}

/** A Google client that fails if a test reaches it. Auth tests pass their own fake. */
export function unusedGoogle(): GoogleClient {
  const fail = async (): Promise<never> => {
    throw new Error('google client is unused in this test');
  };
  return {
    authorizationUrl() {
      throw new Error('google client is unused in this test');
    },
    exchangeCode: fail,
    verifyIdToken: fail,
    refresh: fail,
    gmailProfile: fail,
    listMessages: fail,
    getMessageMetadata: fail,
    getMessageContent: fail,
    listHistory: fail,
    watchMailbox: fail,
    stopMailbox: fail,
    revoke: async () => undefined,
  };
}
