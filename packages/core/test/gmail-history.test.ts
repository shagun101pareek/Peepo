import { describe, expect, it } from 'vitest';
import { GoogleApiError, readHistoryList, readWatchResult } from '../src/index.ts';

describe('readHistoryList', () => {
  it('reads typed change arrays and ignores the duplicate messages field', () => {
    const parsed = readHistoryList({
      historyId: '50',
      history: [
        {
          id: '40',
          messages: [{ id: 'dup', threadId: 'dup-t' }],
          messagesAdded: [{ message: { id: 'a', threadId: 'ta' } }],
        },
      ],
    });
    expect(parsed.history[0]?.messagesAdded).toEqual([
      { message: { id: 'a', threadId: 'ta', labelIds: [] } },
    ]);
    expect(parsed.history[0]).not.toHaveProperty('messages');
    expect(parsed.nextPageToken).toBeNull();
  });

  it('rejects a response without a mailbox historyId', () => {
    expect(() => readHistoryList({ history: [] })).toThrow(GoogleApiError);
  });
});

describe('readWatchResult', () => {
  it('parses historyId and epoch-millis expiration as strings', () => {
    expect(readWatchResult({ historyId: '77', expiration: '1700000000000' })).toEqual({
      historyId: '77',
      expiration: new Date(1_700_000_000_000),
    });
  });
});
