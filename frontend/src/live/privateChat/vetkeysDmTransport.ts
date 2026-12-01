import type { _SERVICE } from "@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import type { VetKeysDmSession } from "./vetkeysDmSession";
import { decodeDmContent, decodeDmReaction, encodeDmContent, encodeDmReaction, reactionCipherId, replyCipherId } from "./encryptedDmContent";

export type VetKeysMessagingService = Pick<_SERVICE,
  "send_dm_vetkeys" | "read_dm_vetkeys" | "read_dm_vetkeys_message" | "set_dm_vetkeys_reaction" | "read_dm_vetkeys_reactions">;
type Cursor = Parameters<VetKeysMessagingService["read_dm_vetkeys"]>[1];
type Envelope = Parameters<VetKeysMessagingService["send_dm_vetkeys"]>[1];
type Reply<T> = { Ok: T } | { Err: string };
type DmReceipt = Extract<Awaited<ReturnType<VetKeysMessagingService["send_dm_vetkeys"]>>, { Ok: unknown }>["Ok"];
type SealedReaction = Extract<Awaited<ReturnType<VetKeysMessagingService["set_dm_vetkeys_reaction"]>>, { Ok: unknown }>["Ok"];
export type EncryptedDmMessage = { id: string; author: string; sequence: bigint; sentAtMs: number; body: string; replyTo?: string; delivery: "confirmed" };
export type EncryptedDmReaction = { messageId: string; author: string; revision: bigint; emoji: string | null };
const decoder = new TextDecoder("utf-8", { fatal: true });

export class DmAccessError extends Error {}

function unwrap<T>(reply: Reply<T>): T {
  if ("Err" in reply) throw new DmAccessError("Encrypted DM request rejected");
  return reply.Ok;
}

export class VetKeysDmTransport {
  constructor(
    private readonly service: VetKeysMessagingService, private readonly keys: VetKeysDmSession,
    private readonly conversation: string,
  ) {}

  invalidate(): void { this.keys.invalidate(this.conversation); }

  private async decode(record: DmReceipt): Promise<EncryptedDmMessage> {
    const { envelope, sender, sequence, created_at_ms: sentAt } = record;
    if (sequence <= 0n || (envelope.version !== 1n && envelope.version !== 2n)) throw new Error("Invalid DM record");
    const author = sender.toText();
    const cipherId = envelope.version === 2n ? replyCipherId(envelope.message_id) : envelope.message_id;
    const plaintext = await this.keys.decrypt(this.conversation, cipherId, author, Uint8Array.from(envelope.ciphertext));
    return { id: envelope.message_id, author, sequence, sentAtMs: Number(sentAt),
      ...decodeDmContent(decoder.decode(plaintext), envelope.version), delivery: "confirmed" };
  }

  async prepare(messageId: string, text: string, replyTo?: string): Promise<Envelope> {
    const ciphertext = await this.keys.encrypt(this.conversation, replyTo === undefined ? messageId : replyCipherId(messageId), encodeDmContent(text, replyTo));
    return { version: replyTo === undefined ? 1n : 2n, message_id: messageId, ciphertext };
  }

  async send(envelope: Envelope): Promise<EncryptedDmMessage> {
    const receipt = unwrap(await this.service.send_dm_vetkeys(this.conversation, envelope));
    if (receipt.sender.toText() !== this.keys.account || receipt.envelope.message_id !== envelope.message_id ||
        receipt.envelope.version !== envelope.version || receipt.envelope.ciphertext.length !== envelope.ciphertext.length ||
        !receipt.envelope.ciphertext.every((value, index) => value === envelope.ciphertext[index])) {
      throw new Error("Invalid DM receipt");
    }
    return await this.decode(receipt);
  }

  async find(messageId: string): Promise<EncryptedDmMessage | undefined> {
    const [record] = unwrap(await this.service.read_dm_vetkeys_message(this.conversation, messageId));
    if (!record) return undefined;
    if (record.envelope.message_id !== messageId) throw new Error("Invalid DM record");
    return await this.decode(record);
  }

  private async decodeReaction(row: SealedReaction): Promise<EncryptedDmReaction> {
    const author = row.sender.toText();
    const plaintext = await this.keys.decrypt(this.conversation, reactionCipherId(row.message_id, row.revision),
      author, Uint8Array.from(row.ciphertext));
    return { messageId: row.message_id, author, revision: row.revision, emoji: decodeDmReaction(decoder.decode(plaintext)) };
  }

  private async decodeReactions(rows: readonly SealedReaction[]): Promise<EncryptedDmReaction[]> {
    const outcomes = await Promise.allSettled(rows.map(row => this.decodeReaction(row)));
    return outcomes.flatMap(row => row.status === "fulfilled" ? [row.value] : []);
  }

  async readReactions(messageId: string): Promise<EncryptedDmReaction[]> {
    const rows = unwrap(await this.service.read_dm_vetkeys_reactions(this.conversation, messageId));
    return this.decodeReactions(rows.filter(row => row.message_id === messageId));
  }

  async setReaction(messageId: string, revision: bigint, emoji: string | null): Promise<EncryptedDmReaction | undefined> {
    const ciphertext = await this.keys.encrypt(this.conversation, reactionCipherId(messageId, revision), encodeDmReaction(emoji));
    const write = () => this.service.set_dm_vetkeys_reaction(this.conversation, messageId, revision, ciphertext);
    const result = await write().catch(write);
    if ("Conflict" in result) return undefined;
    const saved = unwrap(result);
    if (saved.message_id !== messageId || saved.sender.toText() !== this.keys.account || saved.revision !== revision ||
      saved.ciphertext.length !== ciphertext.length || !saved.ciphertext.every((byte, index) => byte === ciphertext[index])) {
      throw new Error("Invalid encrypted reaction receipt");
    }
    return { messageId, author: this.keys.account, revision, emoji };
  }

  async readPage(cursor: Cursor, limit = 32) {
    const page = unwrap(await this.service.read_dm_vetkeys(this.conversation, cursor, BigInt(limit)));
    if (page.records.length > limit) throw new Error("Invalid DM page");
    let previous = "after" in cursor ? cursor.after : 0n;
    for (const record of page.records) {
      if (record.sequence <= previous || ("before" in cursor && record.sequence >= cursor.before)) {
        throw new Error("Invalid DM record sequence");
      }
      previous = record.sequence;
    }
    const next = page.next_sequence[0];
    if (next !== undefined && next !== ("after" in cursor ? previous : page.records[0]?.sequence)) {
      throw new Error("Invalid DM cursor");
    }
    const [messages, reactions] = await Promise.all([
      Promise.all(page.records.map(record => this.decode(record))),
      this.decodeReactions(page.reactions?.[0] ?? []),
    ]);
    return { messages, reactions, next };
  }
}
