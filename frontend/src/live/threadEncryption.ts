import { timeChatOperation } from "@/lib/chatOpenTrace";
import { DerivedPublicKey, EncryptedVetKey, IbeCiphertext, IbeIdentity, IbeSeed, TransportSecretKey, VetKey, verifyBlsSignature } from "@icp-sdk/vetkeys";
import type { Principal } from "@icp-sdk/core/principal";
import { connectLiveMessagingDomain, connectLivePiiAccessControl } from "./domains";
import { devNativeVetKeySlot } from "./devNativeVetKeyCache";
import { getDevPiiWrappingKey, getPiiWrappingKey } from "./devPiiRecovery";
import type { FeatureBackendContext } from "./featureRouter";
import { unwrapCandid } from "./features/candid";
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "./privateProfileSession";
import { opencloudEnvironment, prodVetKeyRecoveryEnabled } from "./opencloudEnvironment";
import { baseDevPii, baseProdPii, isAutomaticDevTarget, isAutomaticProdTarget } from "./chatAuthorities";
import { nativeChatKeyCache } from "./nativeChatKeyCache";
import { withinPortableChatKeyBudget } from "./nativeChatKeyVault";
import { encryptedThreadBodyTag, isEncryptedThreadBody, threadEncryptionBuild } from "./threadEncryptionMode";
import { readThreadPreview, rememberThreadPreview, threadPreviewRef } from "./threadPreviewMemory";

const devCopyDomain = "ignite-opencloud-dev-thread-key-copy-v1";
const prodCopyDomain = "ignite-opencloud-prod-thread-key-copy-v1";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const keyLifetimeMs = 120_000;
const sessionKeyLimit = 64;
const portableWrapBytes = 84;
type KeySlot = { key: VetKey; expiry?: ReturnType<typeof setTimeout> };
export class InvalidThreadCiphertext extends Error {}
let publicKeys = new Map<string, Promise<DerivedPublicKey>>();
const dataKeys = new Map<string, KeySlot>();
const pendingDataKeys = new Map<string, Promise<VetKey>>();
onPrivateProfileSessionRetired(() => {
  publicKeys = new Map();
  pendingDataKeys.clear();
  for (const slot of dataKeys.values()) clearTimeout(slot.expiry);
  dataKeys.clear();
});

export function encryptsSharedThreads(ctx: FeatureBackendContext): boolean {
  if (!threadEncryptionBuild()) return false;
  const match = opencloudEnvironment() === "opencloud-prod" ? isAutomaticProdTarget : isAutomaticDevTarget;
  if (!match(ctx.target)) throw new Error("Encrypted chat target could not be verified");
  return true;
}

function keyInput(authority: Principal, id: string, epoch: bigint): Uint8Array {
  if (!id || [...id].length > 128 || id.includes("\u001f") || epoch < 1n || epoch > 18_446_744_073_709_551_615n) {
    throw new Error("Invalid encrypted chat scope");
  }
  return encoder.encode([authority.toText(), id, epoch.toString()].join("\u001f"));
}

function base64(bytes: Uint8Array): string {
  let data = "";
  for (const byte of bytes) data += String.fromCharCode(byte);
  return btoa(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parse(body: string) {
  const match = /^ignite-thread-v1:([1-9]\d{0,19}):([A-Za-z0-9_-]{182,47900})$/.exec(body);
  if (!match) throw new InvalidThreadCiphertext("Invalid encrypted chat message");
  try {
    const epoch = BigInt(match[1]);
    if (epoch > 18_446_744_073_709_551_615n) throw new Error("Invalid generation");
    return { epoch, bytes: Uint8Array.from(atob(match[2].replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0)) };
  } catch { throw new InvalidThreadCiphertext("Invalid encrypted chat message"); }
}

type Binding = { conversation: string; author: Principal; key: string; reply?: string | null };
function bindingFields(binding: Binding): [string, string, string, string | null] {
  const scheduled = /^(sched:[^:]+):\d+$/.exec(binding.key);
  return [binding.conversation, binding.author.toText(), scheduled?.[1] ?? binding.key, binding.reply ?? null];
}

async function connectThreadRelay(ctx: FeatureBackendContext, active: () => void) {
  if (!encryptsSharedThreads(ctx)) throw new Error("Encrypted chat unavailable");
  const { actor, canisterId } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  active();
  if (canisterId.toText() !== ctx.target.canisterIds.pii_access_control) throw new Error("Encrypted chat relay changed");
  const slot = [ctx.target.host, canisterId.toText(), ctx.identity.getPrincipal().toText()].join("\u001f");
  function verification() {
    const cache = publicKeys;
    let work = cache.get(slot);
    if (!work) {
      work = unwrapCandid(actor.get_thread_vetkey_public_key(), "Read thread verification key")
        .then(bytes => DerivedPublicKey.deserialize(Uint8Array.from(bytes)));
      cache.set(slot, work);
      void work.catch(() => { if (cache.get(slot) === work) cache.delete(slot); });
    }
    return work;
  }
  return { actor, verification };
}

export async function encryptThreadText(ctx: FeatureBackendContext, authority: Principal, binding: Binding, body: string, suppliedEpoch?: bigint): Promise<string> {
  const active = capturePrivateProfileSession();
  const sender = ctx.identity.getPrincipal();
  if (authority.toText() !== ctx.target.canisterIds.messaging_domain || sender.toText() !== binding.author.toText()) {
    throw new Error("Encrypted chat sender or authority changed");
  }
  const relay = await connectThreadRelay(ctx, active);
  const epochRequest = suppliedEpoch === undefined
    ? connectLiveMessagingDomain(ctx.target, ctx.identity).then(({ actor, canisterId }) => {
      if (canisterId.toText() !== authority.toText()) throw new Error("Encrypted chat authority changed");
      return unwrapCandid(actor.read_thread_encryption_epoch(binding.conversation), "Read current chat audience");
    }) : Promise.resolve(suppliedEpoch);
  const [epoch, verification] = await Promise.all([epochRequest, relay.verification()]);
  active();
  const clear = encoder.encode(JSON.stringify([...bindingFields(binding), body]));
  try {
    if (clear.length > 30_000) throw new Error("Encrypted message is too large");
    const ciphertext = IbeCiphertext.encrypt(verification, IbeIdentity.fromBytes(keyInput(authority, binding.conversation, epoch)), clear, IbeSeed.random());
    return `${encryptedThreadBodyTag}${epoch}:${base64(ciphertext.serialize())}`;
  } finally { clear.fill(0); }
}

function cachedKeySlot(slotId: string): KeySlot | undefined {
  const existing = dataKeys.get(slotId);
  if (existing) {
    dataKeys.delete(slotId);
    dataKeys.set(slotId, existing);
  }
  return existing;
}

async function verifyThreadAudience(ctx: FeatureBackendContext, authority: Principal, id: string, epoch: bigint, active: () => void) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  active();
  if (canisterId.toText() !== authority.toText()) throw new Error("Encrypted chat authority changed");
  const current = await unwrapCandid(actor.read_thread_encryption_epoch(id), "Verify current chat audience");
  if (epoch > current) throw new Error("Encrypted chat generation unavailable");
}

function readKey(ctx: FeatureBackendContext, authority: Principal, id: string, epoch: bigint, slotId: string) {
  const pending = pendingDataKeys.get(slotId);
  if (pending) return pending;
  const active = capturePrivateProfileSession();
  const input = keyInput(authority, id, epoch);
  const device = nativeChatKeyCache(ctx);
  const environment = opencloudEnvironment();
  const prodRecovery = device && prodVetKeyRecoveryEnabled() && isAutomaticProdTarget(ctx.target);
  const devRecovery = device && environment === "opencloud-dev" &&
    import.meta.env.IGNITE_LIVE_DEV_NATIVE_THREAD_RECOVERY === "1" && isAutomaticDevTarget(ctx.target);
  const nativeRecovery = devRecovery || prodRecovery
    ? devNativeVetKeySlot(ctx.identity, ctx.target, prodRecovery ? baseProdPii : baseDevPii, { kind: "pii-recovery" }) : undefined;
  const copyDomain = prodRecovery ? prodCopyDomain : devCopyDomain;
  const browserRecovery = !device && environment !== "opencloud-prod";
  const associated = JSON.stringify([ctx.target.host, ctx.target.canisterIds.pii_access_control, ctx.identity.getPrincipal().toText(), decoder.decode(input)]);
  async function assertRecoverySession() {
    await nativeRecovery?.assertActive?.();
    active();
  }
  async function root() {
    await assertRecoverySession();
    const rootKey = await (prodRecovery ? getPiiWrappingKey(ctx) : getDevPiiWrappingKey(ctx));
    return (await rootKey.unlock()).asDerivedKeyMaterial();
  }
  const work = (async () => {
    const { actor, verification } = await connectThreadRelay(ctx, active);
    const retained = device && await timeChatOperation("chat_key_device_lookup", "shared_thread", () =>
      device.restore("thread", input, verification, () => verifyThreadAudience(ctx, authority, id, epoch, active)));
    active();
    if (retained) return retained;
    let copyRead: Awaited<ReturnType<typeof actor.read_thread_key_copy>> | undefined;
    if (browserRecovery || nativeRecovery) {
      const read = timeChatOperation("chat_key_copy_read", "shared_thread", () => actor.read_thread_key_copy(authority, id, epoch));
      // A native relay transport failure can fall back to the authorised key
      // route. An explicit access refusal still propagates from unwrapCandid.
      copyRead = nativeRecovery ? await withinPortableChatKeyBudget(read.catch(() => undefined)) : await read;
      if (prodRecovery && copyRead && 'Err' in copyRead && copyRead.Err === 'Thread key recovery disabled') copyRead = undefined;
    }
    const [copy] = copyRead ? await unwrapCandid(Promise.resolve(copyRead), "Read portable chat key") : [];
    active();
    if (copy?.length === portableWrapBytes) {
      try {
        const [material, publicKey] = await Promise.all([
          timeChatOperation("chat_key_copy_unlock", "shared_thread", root), verification(),
        ]);
        const clear = await material.decryptMessage(Uint8Array.from(copy), copyDomain, associated);
        try {
          await assertRecoverySession();
          if (clear.length === 48 && verifyBlsSignature(publicKey, input, clear)) {
            const key = VetKey.deserialize(clear);
            if (device) void device.save("thread", input, key, publicKey);
            return key;
          }
        } finally { clear.fill(0); }
      } catch { await assertRecoverySession(); }
    }
    const transport = TransportSecretKey.random();
    const [publicKey, ciphertext] = await Promise.all([
      verification(), timeChatOperation("chat_key_derive", "shared_thread", () =>
        unwrapCandid(actor.get_thread_vetkey(authority, id, epoch, transport.publicKeyBytes()), "Unlock encrypted chat")),
    ]);
    active();
    const key = EncryptedVetKey.deserialize(Uint8Array.from(ciphertext)).decryptAndVerify(transport, publicKey, input);
    if (device) void device.save("thread", input, key, publicKey);
    if (copyRead) void (async () => {
      const material = await root();
      active();
      const clear = Uint8Array.from(key.serialize());
      try {
        const wrapped = await material.encryptMessage(clear, copyDomain, associated);
        await assertRecoverySession();
        await unwrapCandid(actor.save_thread_key_copy(authority, id, epoch, wrapped), "Save portable chat key");
      } finally { clear.fill(0); }
    })().catch(() => undefined);
    return key;
  })();
  // Keep ongoing unlocks coalesced even when the settled key cache fills.
  pendingDataKeys.set(slotId, work);
  const discardPending = () => {
    if (pendingDataKeys.get(slotId) === work) pendingDataKeys.delete(slotId);
  };
  void work.then(key => {
    if (pendingDataKeys.get(slotId) !== work) return;
    discardPending();
    if (!browserRecovery && dataKeys.size >= sessionKeyLimit) {
      const oldest = dataKeys.keys().next().value;
      if (oldest !== undefined) {
        clearTimeout(dataKeys.get(oldest)?.expiry);
        dataKeys.delete(oldest);
      }
    }
    const slot: KeySlot = { key };
    dataKeys.set(slotId, slot);
    if (browserRecovery) slot.expiry = setTimeout(() => {
      if (dataKeys.get(slotId) === slot) dataKeys.delete(slotId);
    }, keyLifetimeMs);
  }, discardPending);
  return work;
}

export type ThreadReadMode = "open" | "memory-preview" | "device-preview";

export async function decryptThreadText(ctx: FeatureBackendContext, authority: Principal, binding: Binding, body: string, mode: ThreadReadMode = "open"): Promise<string> {
  if (!isEncryptedThreadBody(body)) return body;
  if (!encryptsSharedThreads(ctx) || authority.toText() !== ctx.target.canisterIds.messaging_domain) throw new Error("Encrypted chat target unavailable");
  const active = capturePrivateProfileSession();
  const { epoch, bytes } = parse(body);
  const slot = JSON.stringify([ctx.identity.getPrincipal().toText(), ctx.target.host, ctx.target.canisterIds.identity_access, ctx.target.canisterIds.pii_access_control,
    authority.toText(), binding.conversation, epoch.toString()]);
  let key = cachedKeySlot(slot)?.key;
  if (!key && mode === "device-preview") {
    // Background reads may use a saved thread key after the same audience check
    // as a normal open. Portable-copy recovery can itself cost a derivation.
    key = await nativeChatKeyCache(ctx)?.restore("thread", keyInput(authority, binding.conversation, epoch),
      async () => (await connectThreadRelay(ctx, active)).verification(),
      () => verifyThreadAudience(ctx, authority, binding.conversation, epoch, active));
  }
  if (!key && mode !== "open") return "";
  key ??= await readKey(ctx, authority, binding.conversation, epoch, slot);
  active();
  let clear: Uint8Array | undefined;
  try {
    clear = IbeCiphertext.deserialize(bytes).decrypt(key);
    const row: unknown = JSON.parse(decoder.decode(clear));
    if (!Array.isArray(row) || row.length !== 5 || typeof row[4] !== "string" || bindingFields(binding).some((value, i) => value !== row[i])) {
      throw new InvalidThreadCiphertext("Encrypted chat message scope changed");
    }
    return row[4];
  } catch { throw new InvalidThreadCiphertext("Invalid encrypted chat message"); }
  finally { clear?.fill(0); }
}

export type ChatRecord = { conversation_id: string; sender: Principal; idempotency_key: string; reply_to_id: [] | [string]; body: string; sequence: bigint; edited_at_ms?: [] | [bigint] };

export async function decryptThreadRecord<T extends ChatRecord>(ctx: FeatureBackendContext, authority: Principal, row: T, mode: ThreadReadMode = "open"): Promise<T> {
  if (!isEncryptedThreadBody(row.body)) return row;
  const active = capturePrivateProfileSession();
  const binding = {
    conversation: row.conversation_id, author: row.sender, key: row.idempotency_key, reply: row.reply_to_id[0],
  };
  const preview = () => readThreadPreview(threadPreviewRef(ctx, row));
  const previewOnly = mode !== "open";
  try {
    const body = await decryptThreadText(ctx, authority, binding, row.body, mode);
    active();
    rememberThreadPreview(ctx, row, body);
    return { ...row, body: body || (previewOnly ? preview() ?? "" : "") };
  } catch (error) {
    if (!(error instanceof InvalidThreadCiphertext)) throw error;
    return { ...row, body: previewOnly ? preview() ?? "" : "Message unavailable" };
  }
}
