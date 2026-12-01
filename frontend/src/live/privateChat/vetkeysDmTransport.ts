import type { _SERVICE } from "@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import type { VetKeysDmSession } from "./vetkeysDmSession";

export type VetKeysMessagingService = Pick<_SERVICE, "send_dm_vetkeys" | "read_dm_vetkeys" | "read_dm_vetkeys_message">;
type Cursor = Parameters<VetKeysMessagingService["read_dm_vetkeys"]>[1];
type Envelope = Parameters<VetKeysMessagingService["send_dm_vetkeys"]>[1];
type Reply<T> = { Ok: T } | { Err: string };
type DmReceipt = Extract<Awaited<ReturnType<VetKeysMessagingService["send_dm_vetkeys"]>>, { Ok: unknown }>["Ok"];
export type EncryptedDmMessage = { id: string; author: string; sequence: bigint; sentAtMs: number; body: string; delivery: "confirmed" };
const encoder = new TextEncoder();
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
    if (sequence <= 0n || envelope.version !== 1n) throw new Error("Invalid DM record");
    const author = sender.toText();
    const plaintext = await this.keys.decrypt(this.conversation, envelope.message_id, author, Uint8Array.from(envelope.ciphertext));
    return { id: envelope.message_id, author, sequence, sentAtMs: Number(sentAt), body: decoder.decode(plaintext), delivery: "confirmed" };
  }

  async prepare(messageId: string, text: string): Promise<Envelope> {
    const ciphertext = await this.keys.encrypt(this.conversation, messageId, encoder.encode(text));
    return { version: 1n, message_id: messageId, ciphertext };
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
    return { messages: await Promise.all(page.records.map(record => this.decode(record))), next };
  }
}
