import { hasExcludedLabel } from './queries.ts';
import type { GmailHistoryMessage, GmailHistoryRecord } from './types.ts';

export interface HistoryIngestPlan {
  /** Messages that should be inserted (or already exist) as pipeline candidates. */
  upsert: { id: string; threadId: string }[];
  /** Permanently deleted Gmail message ids. */
  deleted: string[];
}

/**
 * Turns typed history records into ingest actions. `history[].messages` is ignored.
 * Label changes that restore visibility (TRASH/SPAM removed, or current labels not excluded)
 * enqueue the message if it is not already stored.
 */
export function planHistoryIngest(records: readonly GmailHistoryRecord[]): HistoryIngestPlan {
  const upsert = new Map<string, { id: string; threadId: string }>();
  const deleted = new Set<string>();

  const consider = (message: GmailHistoryMessage) => {
    if (message.labelIds.length > 0 && hasExcludedLabel(message.labelIds)) return;
    upsert.set(message.id, { id: message.id, threadId: message.threadId });
    deleted.delete(message.id);
  };

  for (const record of records) {
    for (const added of record.messagesAdded) consider(added.message);
    for (const change of record.labelsAdded) {
      if (change.message.labelIds.length > 0) {
        consider(change.message);
      } else if (!change.labelIds.some((label) => label === 'SPAM' || label === 'TRASH')) {
        consider(change.message);
      }
    }
    for (const change of record.labelsRemoved) {
      if (change.labelIds.includes('SPAM') || change.labelIds.includes('TRASH')) {
        upsert.set(change.message.id, {
          id: change.message.id,
          threadId: change.message.threadId,
        });
        deleted.delete(change.message.id);
      }
    }
    for (const removed of record.messagesDeleted) {
      deleted.add(removed.message.id);
      upsert.delete(removed.message.id);
    }
  }

  return { upsert: [...upsert.values()], deleted: [...deleted] };
}
