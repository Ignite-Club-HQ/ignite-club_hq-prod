import type { Principal } from "@icp-sdk/core/principal";
import type { VetKeysDmSession } from "./vetkeysDmSession";

type Reply<T> = { Ok: T } | { Err: string };
type Envelope = { version: bigint; message_id: string; ciphertext: Uint8Array | number[] };
type Receipt = { envelope: Envelope; sender: Principal; sequence: bigint; created_at_ms: bigint };
export interface VetKeysMessagingService {
  send_dm_vetkeys(id: string, envelope: Envelope): Promise<Reply<Receipt>>;
  read_dm_vetkeys(id: string, after: bigint, limit: bigint): Promise<Reply<{ records: Receipt[]; next_sequence: [] | [bigint] }>>;
}
function unwrap<T>(reply: Reply<T>): T {
  if ("Err" in reply) throw new Error("Encrypted DM request rejected");
  return reply.Ok;
}
export class VetKeysDmTransport {
  private closed = false;
  constructor(private readonly service: VetKeysMessagingService, private readonly keys: VetKeysDmSession,
    private readonly authority: Principal, private readonly conversation: string, private readonly account: string) {}
  close() { this.closed = true; this.keys.clear(); }
  private active() { if (this.closed) throw new Error("DM session ended"); }
  async send(messageId: string, plaintext: Uint8Array): Promise<Receipt> {
    this.active();
    const ciphertext = await this.keys.encrypt(this.authority, this.conversation, messageId, plaintext);
    this.active();
    const receipt = unwrap(await this.service.send_dm_vetkeys(this.conversation, { version: 1n, message_id: messageId, ciphertext }));
    this.active();
    if (receipt.sender.toText() !== this.account || receipt.envelope.message_id !== messageId ||
        receipt.envelope.version !== 1n || receipt.sequence <= 0n ||
        !Uint8Array.from(receipt.envelope.ciphertext).every((b, i) => b === ciphertext[i]) ||
        receipt.envelope.ciphertext.length !== ciphertext.length) throw new Error("Invalid DM receipt");
    return receipt;
  }
  async readPage(after: bigint) {
    this.active();
    const page = unwrap(await this.service.read_dm_vetkeys(this.conversation, after, 32n));
    this.active();
    if (page.records.length > 32 || page.next_sequence.length > 1) throw new Error("Invalid DM page");
    let previous = after;
    const messages = [];
    for (const record of page.records) {
      if (record.sequence <= previous || record.envelope.version !== 1n) throw new Error("Invalid DM record");
      previous = record.sequence;
      const plaintext = await this.keys.decrypt(this.authority, this.conversation, record.envelope.message_id,
        record.sender.toText(), Uint8Array.from(record.envelope.ciphertext));
      this.active();
      messages.push({ messageId: record.envelope.message_id, sender: record.sender.toText(),
        sequence: record.sequence, createdAtMs: record.created_at_ms, plaintext });
    }
    const next = page.next_sequence[0];
    if (next !== undefined && (next <= after || next < previous)) throw new Error("Invalid DM cursor");
    return { messages, next };
  }
}
