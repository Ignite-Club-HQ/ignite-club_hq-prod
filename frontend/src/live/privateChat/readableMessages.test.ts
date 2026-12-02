import { describe, expect, it } from 'vitest';
import { encryptedReadableMessages } from './readableMessages';

describe('encrypted message read tracking', () => {
  it('marks confirmed decrypted messages using their real server IDs', () => {
    expect(encryptedReadableMessages([{ id: 'received-1', author: 'peer', body: 'Hello', sentAtMs: 1000, delivery: 'confirmed' }]))
      .toEqual([{ id: 'received-1', author_id: 'peer' }]);
  });
  it('does not mark an unconfirmed send as read', () => {
    expect(encryptedReadableMessages([{ id: 'pending-1', author: 'self', body: 'Hello', sentAtMs: 1000, delivery: 'unconfirmed' }])).toEqual([]);
  });
});