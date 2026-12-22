import { OAuth2Client } from 'google-auth-library';

export interface PubSubOidcVerifier {
  verify(token: string): Promise<void>;
}

export function createPubSubOidcVerifier(options: {
  audience: string;
  serviceAccount: string;
}): PubSubOidcVerifier {
  const client = new OAuth2Client();
  return {
    async verify(token: string) {
      const ticket = await client.verifyIdToken({ idToken: token, audience: options.audience });
      const payload = ticket.getPayload();
      if (
        payload?.email !== options.serviceAccount ||
        payload.email_verified !== true ||
        (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com')
      ) {
        throw new Error('invalid pubsub token');
      }
    },
  };
}
