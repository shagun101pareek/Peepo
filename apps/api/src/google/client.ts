/**
 * Re-export the shared Google client so existing API imports keep working.
 * Implementation lives in @peepo/core (Phase 3A).
 */
export {
  createGoogleClient,
  type GoogleClient,
  type GmailProfile,
  type OAuthTokenSet,
} from '@peepo/core';
