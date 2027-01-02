import type { MatchCandidate } from '@peepo/core';
import type { Db } from '../client.ts';

export type MatchingTx = Parameters<Parameters<Db['$transaction']>[0]>[0];

/** Loads the signed-in user's applications as matcher candidates. Never crosses users. */
export async function loadMatchCandidates(
  tx: MatchingTx,
  userId: string,
): Promise<MatchCandidate[]> {
  const applications = await tx.application.findMany({
    where: { userId, mergedIntoId: null },
    include: {
      contacts: { select: { email: true } },
      events: {
        where: { voidedAt: null },
        select: {
          emailMessage: { select: { providerThreadId: true, fromAddress: true } },
        },
      },
    },
  });

  return applications.map((application) => {
    const threadIds = new Set<string>();
    const senderAddresses = new Set<string>();
    for (const event of application.events) {
      const threadId = event.emailMessage?.providerThreadId;
      if (threadId !== undefined) threadIds.add(threadId);
      const sender = event.emailMessage?.fromAddress;
      if (sender !== undefined && sender !== null) senderAddresses.add(sender);
    }
    return {
      id: application.id,
      userId: application.userId,
      companyNormalized: application.companyNormalized,
      jobTitle: application.jobTitle,
      jobTitleNormalized: application.jobTitleNormalized,
      jobReqId: application.jobReqId,
      status: application.status,
      lastActivityAt: application.lastActivityAt,
      mergedIntoId: application.mergedIntoId,
      threadIds: [...threadIds],
      contactEmails: application.contacts
        .map((contact) => contact.email)
        .filter((email): email is string => email !== null),
      senderAddresses: [...senderAddresses],
    };
  });
}
