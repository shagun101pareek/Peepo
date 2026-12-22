import { describe, expect, it } from 'vitest';
import { planHistoryIngest, type GmailHistoryRecord } from '../src/index.ts';

function record(partial: Partial<GmailHistoryRecord> & { id: string }): GmailHistoryRecord {
  return {
    messagesAdded: [],
    messagesDeleted: [],
    labelsAdded: [],
    labelsRemoved: [],
    ...partial,
  };
}

describe('planHistoryIngest', () => {
  it('ingests messagesAdded and skips excluded labels', () => {
    const plan = planHistoryIngest([
      record({
        id: '1',
        messagesAdded: [
          { message: { id: 'keep', threadId: 't1', labelIds: ['INBOX'] } },
          { message: { id: 'draft', threadId: 't2', labelIds: ['DRAFT'] } },
        ],
      }),
    ]);
    expect(plan.upsert).toEqual([{ id: 'keep', threadId: 't1' }]);
  });

  it('ingests mail restored from trash via labelsRemoved', () => {
    const plan = planHistoryIngest([
      record({
        id: '2',
        labelsRemoved: [
          { message: { id: 'restored', threadId: 'tr', labelIds: ['INBOX'] }, labelIds: ['TRASH'] },
        ],
      }),
    ]);
    expect(plan.upsert).toEqual([{ id: 'restored', threadId: 'tr' }]);
  });

  it('records permanent deletes and drops a same-page add', () => {
    const plan = planHistoryIngest([
      record({
        id: '3',
        messagesAdded: [{ message: { id: 'gone', threadId: 'tg', labelIds: ['INBOX'] } }],
        messagesDeleted: [{ message: { id: 'gone', threadId: 'tg', labelIds: [] } }],
      }),
    ]);
    expect(plan.upsert).toEqual([]);
    expect(plan.deleted).toEqual(['gone']);
  });
});
