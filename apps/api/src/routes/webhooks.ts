import { Router } from 'express';
import type { Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import { z } from 'zod';
import type { ApiQueues } from '../queues.ts';
import { enqueueMailboxSync } from '../queues.ts';
import type { PubSubOidcVerifier } from '../webhooks/oidc.ts';

const envelopeSchema = z.looseObject({
  message: z.looseObject({
    data: z.string().min(1),
    messageId: z.string().optional(),
    publishTime: z.string().optional(),
  }),
  subscription: z.string().optional(),
});

const notificationSchema = z.looseObject({
  emailAddress: z.email(),
  historyId: z.union([z.string(), z.number()]),
});

export interface GmailWebhookDeps {
  db: Db;
  logger: Logger;
  queues?: ApiQueues;
  verifier?: PubSubOidcVerifier;
  now: () => Date;
}

export function gmailWebhookRouter(deps: GmailWebhookDeps): Router {
  const router = Router();

  router.post('/webhooks/gmail', (req, res) => {
    void handleGmailWebhook(deps, req.get('authorization'), req.body)
      .then((status) => {
        res.status(status).end();
      })
      .catch(() => {
        res.status(500).end();
      });
  });

  return router;
}

async function handleGmailWebhook(
  deps: GmailWebhookDeps,
  authorization: string | undefined,
  body: unknown,
): Promise<number> {
  if (deps.verifier === undefined) return 503;
  const token = bearerToken(authorization);
  if (token === null) return 401;
  try {
    await deps.verifier.verify(token);
  } catch {
    return 401;
  }

  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) return 204;

  const notification = decodeNotification(envelope.data.message.data);
  if (notification === null) return 204;

  const mailbox = await deps.db.mailboxConnection.findUnique({
    where: {
      provider_emailAddress: {
        provider: 'GMAIL',
        emailAddress: notification.emailAddress.toLowerCase(),
      },
    },
  });
  if (
    mailbox === null ||
    mailbox.status !== 'ACTIVE' ||
    mailbox.backfillCompletedAt === null ||
    mailbox.backfillPass !== null
  ) {
    return 204;
  }

  await deps.db.mailboxConnection.update({
    where: { id: mailbox.id },
    data: { syncRequestedAt: deps.now() },
  });
  if (deps.queues) {
    await enqueueMailboxSync(deps.queues, mailbox.id);
  }
  deps.logger.info({ mailboxId: mailbox.id }, 'gmail notification accepted');
  return 204;
}

function bearerToken(authorization: string | undefined): string | null {
  if (authorization === undefined) return null;
  const [scheme, token] = authorization.split(' ');
  if (scheme !== 'Bearer' || token === undefined || token.length === 0) return null;
  return token;
}

function decodeNotification(data: string): { emailAddress: string; historyId: string } | null {
  try {
    const json: unknown = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    const parsed = notificationSchema.safeParse(json);
    if (!parsed.success) return null;
    return {
      emailAddress: parsed.data.emailAddress,
      historyId: String(parsed.data.historyId),
    };
  } catch {
    return null;
  }
}
