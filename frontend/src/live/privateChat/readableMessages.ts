import type { PrivateChatViewMessage } from './devEncryptedChat';

/** Only confirmed live history can advance the server's read marker. */
export function encryptedReadableMessages(messages: readonly PrivateChatViewMessage[]) {
  return messages.filter(message => message.delivery === 'confirmed')
    .map(message => ({ id: message.id, author_id: message.author }));
}