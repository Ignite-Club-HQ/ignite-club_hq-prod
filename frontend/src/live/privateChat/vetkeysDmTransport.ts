import { withChatMessageDecryption } from "@/lib/chatMessageLoading";
import { timeChatOperation } from "@/lib/chatOpenTrace";
import type { _SERVICE } from "@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import type { ActorCalls } from "../features/candid";
import type { VetKeysDmSession } from "./vetkeysDmSession";
import { prepareNativeChatPreviews, type SealedNativePreview } from '../nativeChatPreview';
import { dmAudienceRecord, type DmAccountCrypto } from './dmAccountCrypto';
import { decodeDmContent, decodeDmReaction, DmAccessError, DmTrustedDeviceRequired, encodeAccountDmContent, encodeDmContent, encodeDmReaction, reactionCipherId, replyCipherId } from "./encryptedDmContent";
export { DmAccessError } from "./encryptedDmContent";

export type VetKeysMessagingService = ActorCalls<_SERVICE,
  "send_dm_vetkeys" | "read_dm_vetkeys" | "read_dm_vetkeys_message" | "set_dm_vetkeys_reaction" | "read_dm_vetkeys_reactions"> &
  Partial<ActorCalls<_SERVICE, 'send_dm_vetkeys_with_reply' | 'set_dm_vetkeys_reaction_with_notice' | 'schedule_account_dm' | 'read_my_account_dm_schedule' | 'list_my_account_dm_schedules' | 'cancel_account_dm_schedule' | 'plan_native_chat_preview' | 'send_dm_vetkeys_with_previews'>>;
type Cursor = Parameters<VetKeysMessagingService["read_dm_vetkeys"]>[1];
type Envelope = Parameters<VetKeysMessagingService["send_dm_vetkeys"]>[1] & { nativePreviews?: SealedNativePreview[] };
type Reply<T> = { Ok: T } | { Err: string };
type DmReceipt = Extract<Awaited<ReturnType<VetKeysMessagingService["send_dm_vetkeys"]>>, { Ok: unknown }>["Ok"];
type SealedReaction = Extract<Awaited<ReturnType<VetKeysMessagingService["set_dm_vetkeys_reaction"]>>, { Ok: unknown }>["Ok"];
export type EncryptedDmMessage = { id: string; author: string; sequence: bigint; sentAtMs: number; body: string; replyTo?: string; delivery: "confirmed" };
export type EncryptedDmReaction = { messageId: string; author: string; revision: bigint; emoji: string | null };
export type EncryptedDmSchedule = Extract<Awaited<ReturnType<_SERVICE['schedule_account_dm']>>, { Ok: unknown }>['Ok'];
const decoder = new TextDecoder("utf-8", { fatal: true });
export const DM_PAGE_SIZE = 32;

function unwrap<T>(reply: Reply<T>): T {
  if ("Err" in reply) throw new DmAccessError("Encrypted DM request rejected");
  return reply.Ok;
}

export function readDmPage(service: VetKeysMessagingService, conversation: string, cursor: Cursor, limit = DM_PAGE_SIZE) {
  return timeChatOperation("chat_open_page_read", "dm", async () =>
    unwrap(await service.read_dm_vetkeys(conversation, cursor, BigInt(limit))));
}

export class VetKeysDmTransport {
  constructor(
    private readonly service: VetKeysMessagingService, private readonly keys: VetKeysDmSession,
    private readonly conversation: string, private readonly accountCrypto?: DmAccountCrypto,
    private readonly accountId?: string,
    private openingPage?: ReturnType<typeof readDmPage>,
    private openingKey?: Promise<void>,
  ) {}

  invalidate(): void {
    this.openingPage = undefined;
    this.keys.invalidate(this.conversation);
    this.accountCrypto?.invalidate();
  }
  closeAccountState(): void { this.accountCrypto?.invalidate(); }
  usedTrustedDeviceHistory(): boolean { return this.accountCrypto?.usedTrustedDeviceHistory() ?? false; }
  canScheduleAccountDm(): boolean { return !!(this.accountCrypto && this.service.schedule_account_dm); }

  async schedule(id: string, text: string, when: bigint, replyTo?: string): Promise<EncryptedDmSchedule> {
    const account = await this.accountCrypto?.encrypt({ purpose: 'message', id, revision: 1n }, encodeAccountDmContent(text, replyTo));
    if (!account || !this.service.schedule_account_dm || !this.service.read_my_account_dm_schedule) throw new Error('Encrypted scheduling is unavailable for this DM.');
    const envelope = { version: 4n, message_id: id, ciphertext: account };
    const sealed = this.service.plan_native_chat_preview
      ? await prepareNativeChatPreviews(() => this.service.plan_native_chat_preview!(this.conversation), this.conversation,
        id, text, this.service, Number(when) + 300_000)
      : [];
    const send = () => this.service.schedule_account_dm!(this.conversation, when, envelope, sealed.length ? [sealed] : []);
    const reply = await send().catch(async () => {
      const state = await this.service.read_my_account_dm_schedule!(this.conversation, id);
      if ('Ok' in state && state.Ok.at === when && state.Ok.message_id === id) return state;
      return send();
    });
    if ('Err' in reply) throw new Error(reply.Err);
    return reply.Ok;
  }

  async scheduled(after?: string) {
    if (!this.service.list_my_account_dm_schedules) throw new Error('Encrypted scheduling is unavailable for this DM.');
    return unwrap(await this.service.list_my_account_dm_schedules(this.conversation, after ? [after] : []));
  }

  async cancelScheduled(id: string): Promise<void> {
    if (!this.service.cancel_account_dm_schedule) throw new Error('Encrypted scheduling is unavailable for this DM.');
    unwrap(await this.service.cancel_account_dm_schedule(this.conversation, id));
  }

  private decode(record: DmReceipt): Promise<EncryptedDmMessage>;
  private decode(record: DmReceipt, cachedOnly: true): Promise<EncryptedDmMessage | undefined>;
  private async decode(record: DmReceipt, cachedOnly = false): Promise<EncryptedDmMessage | undefined> {
    const { envelope, sender, sequence, created_at_ms: sentAt } = record;
    if (sequence <= 0n || envelope.version < 1n || envelope.version > 4n) throw new Error("Invalid DM record");
    const author = sender.toText();
    const cipherId = envelope.version === 2n ? replyCipherId(envelope.message_id) : envelope.message_id;
    const bytes = Uint8Array.from(envelope.ciphertext);
    const isAccountEncrypted = envelope.version >= 3n;
    if (isAccountEncrypted && !this.accountCrypto) throw new Error('DM account cipher unavailable');
    const content = { purpose: 'message' as const, id: envelope.message_id, author: sender, revision: 1n };
    let plaintext: Uint8Array | undefined;
    if (cachedOnly) {
      plaintext = isAccountEncrypted
        ? envelope.version === 4n ? await this.accountCrypto!.decryptCached(content, bytes) : undefined
        : await this.keys.decryptCached(this.conversation, cipherId, author, bytes);
    } else {
      plaintext = isAccountEncrypted
        ? await this.accountCrypto!.decrypt(content, bytes, envelope.version === 4n ? 4 : 3)
        : await this.keys.decrypt(this.conversation, cipherId, author, bytes);
    }
    if (!plaintext) return undefined;
    return { id: envelope.message_id, author, sequence, sentAtMs: Number(sentAt),
      ...decodeDmContent(decoder.decode(plaintext), envelope.version), delivery: "confirmed" };
  }

  async prepare(messageId: string, text: string, replyTo?: string): Promise<Envelope> {
    const nativePreviews = this.service.plan_native_chat_preview
      ? prepareNativeChatPreviews(() => this.service.plan_native_chat_preview!(this.conversation), this.conversation, messageId, text, this.service)
      : Promise.resolve([]);
    if (this.accountCrypto) {
      const account = await this.accountCrypto.encrypt({ purpose: 'message', id: messageId, revision: 1n }, encodeAccountDmContent(text, replyTo));
      return { version: 4n, message_id: messageId, ciphertext: account, nativePreviews: await nativePreviews };
    }
    const ciphertext = await this.keys.encrypt(this.conversation, replyTo === undefined ? messageId : replyCipherId(messageId), encodeDmContent(text, replyTo));
    return { version: replyTo === undefined ? 1n : 2n, message_id: messageId, ciphertext, nativePreviews: await nativePreviews };
  }

  async send(envelope: Envelope, replyTo?: string): Promise<EncryptedDmMessage> {
    const { nativePreviews, ...message } = envelope;
    const receipt = unwrap(await (nativePreviews?.length && this.service.send_dm_vetkeys_with_previews
      ? this.service.send_dm_vetkeys_with_previews(this.conversation, message, nativePreviews, replyTo ? [replyTo] : [])
      : replyTo && this.service.send_dm_vetkeys_with_reply
        ? this.service.send_dm_vetkeys_with_reply(this.conversation, message, replyTo)
        : this.service.send_dm_vetkeys(this.conversation, message)));
    if (receipt.sender.toText() !== this.keys.account || receipt.envelope.message_id !== envelope.message_id ||
        receipt.envelope.version !== envelope.version || receipt.envelope.ciphertext.length !== envelope.ciphertext.length ||
        !receipt.envelope.ciphertext.every((value, index) => value === envelope.ciphertext[index])) {
      throw new Error("Invalid DM receipt");
    }
    return await this.decode(receipt);
  }

  async find(messageId: string): Promise<EncryptedDmMessage | undefined> {
    const record = await this.readRecord(messageId);
    if (record) return this.decode(record);
  }

  async findPreview(messageId: string): Promise<EncryptedDmMessage | undefined> {
    const record = await this.readRecord(messageId);
    if (record) return this.decode(record, true);
  }

  private async readRecord(messageId: string) {
    const [record] = unwrap(await this.service.read_dm_vetkeys_message(this.conversation, messageId));
    if (!record) return undefined;
    if (record.envelope.message_id !== messageId) throw new Error("Invalid DM record");
    return record;
  }

  private async decodeReaction(row: SealedReaction): Promise<EncryptedDmReaction> {
    const author = row.sender.toText();
    const bytes = Uint8Array.from(row.ciphertext);
    const plaintext = this.accountCrypto && dmAudienceRecord(bytes)
      ? await this.accountCrypto.decrypt({ purpose: 'reaction', id: row.message_id, author: row.sender, revision: row.revision }, bytes)
      : await this.keys.decrypt(this.conversation, reactionCipherId(row.message_id, row.revision), author, bytes);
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
    const content = encodeDmReaction(emoji);
    const account = await this.accountCrypto?.encrypt({ purpose: 'reaction', id: messageId, revision }, content);
    const ciphertext = account ?? await this.keys.encrypt(this.conversation, reactionCipherId(messageId, revision), content);
    const write = () => emoji !== null && this.service.set_dm_vetkeys_reaction_with_notice
      ? this.service.set_dm_vetkeys_reaction_with_notice(this.conversation, messageId, revision, ciphertext)
      : this.service.set_dm_vetkeys_reaction(this.conversation, messageId, revision, ciphertext);
    const result = await write().catch(write);
    if ("Conflict" in result) return undefined;
    const saved = unwrap(result);
    if (saved.message_id !== messageId || saved.sender.toText() !== this.keys.account || saved.revision !== revision ||
      saved.ciphertext.length !== ciphertext.length || !saved.ciphertext.every((byte, index) => byte === ciphertext[index])) {
      throw new Error("Invalid encrypted reaction receipt");
    }
    return { messageId, author: this.keys.account, revision, emoji };
  }

  async readPage(cursor: Cursor, limit = DM_PAGE_SIZE) {
    const openingPage = "latest" in cursor && limit === DM_PAGE_SIZE ? this.openingPage : undefined;
    const openingKey = openingPage && this.openingKey;
    this.openingPage = undefined;
    this.openingKey = undefined;
    const page = await (openingPage ?? readDmPage(this.service, this.conversation, cursor, limit));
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
    const decodePage = async () => {
      if (openingKey && page.records.length) await openingKey;
      return Promise.all(page.records.map(record => this.decode(record).catch(error => {
        if (error instanceof DmTrustedDeviceRequired) return undefined;
        throw error;
      })));
    };
    const decoding = "latest" in cursor && this.accountId && page.records.length
      ? withChatMessageDecryption(this.accountId, this.conversation, decodePage)
      : decodePage();
    const sealedReactions = page.reactions?.[0];
    const reactions = sealedReactions?.length ? this.decodeReactions(sealedReactions) : undefined;
    const decoded = await decoding;
    const messages = decoded.filter(message => message !== undefined);
    return { messages, reactions, next, lastSequence: page.records.at(-1)?.sequence, hasDeviceProtectedHistory: decoded.length !== messages.length };
  }
}
