import { webcrypto } from "node:crypto";
import { AnonymousIdentity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { DerivedPublicKey } from "@icp-sdk/vetkeys";
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FeatureBackendContext } from "./featureRouter";
import { retirePrivateProfileSession } from "./privateProfileSession";
import { decryptThreadRecord, decryptThreadText, encryptThreadText } from "./threadEncryption";

const mocked = vi.hoisted(() => ({
  messaging: vi.fn(), relay: vi.fn(), unwrap: vi.fn(), build: true,
}));
vi.mock("./domains", () => ({ connectLiveMessagingDomain: mocked.messaging, connectLivePiiAccessControl: mocked.relay }));
vi.mock("./devPiiRecovery", () => ({
  getDevPiiWrappingKey: () => ({ unlock: async () => ({ asDerivedKeyMaterial: () => ({ decryptMessage: mocked.unwrap }) }) }),
}));
vi.mock("./privateChat/automaticSetup", () => ({ isAutomaticDevTarget: () => true }));
vi.mock("./threadEncryptionMode", async importOriginal => ({
  ...await importOriginal<typeof import("./threadEncryptionMode")>(), threadEncryptionBuild: () => mocked.build,
}));

const [alice, bob, messaging, relay] = [1, 2, 3, 4].map(n => Principal.fromUint8Array(Uint8Array.of(n, 1)));
const context = (who: Principal): FeatureBackendContext => ({
  identity: new class extends AnonymousIdentity { override getPrincipal() { return who; } }(),
  target: { provider: "icp", alias: "fixture", networkKind: "cloud_engine", deploymentClass: "cloud_engine",
    host: "https://fixture.invalid", canisterIds: { messaging_domain: messaging.toText(), pii_access_control: relay.toText() } },
});
const binding = { conversation: "team-1", author: alice, key: "message-1", reply: "previous" };
const scalar = 42n;
const publicKey = DerivedPublicKey.deserialize(bls12_381.G2.Point.BASE.multiply(scalar).toBytes());
const domain = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_AUG_";
const input = new TextEncoder().encode([messaging.toText(), binding.conversation, "1"].join("\u001f"));
const signature = () => {
  const point = bls12_381.G1.hashToCurve(new Uint8Array([...publicKey.publicKeyBytes(), ...input]), { DST: domain }).multiply(scalar);
  return bls12_381.G1.Point.fromAffine(point.toAffine()).toBytes();
};
const saved = vi.fn(async () => ({ Ok: [new Uint8Array(84)] }));
const derive = vi.fn(async () => ({ Err: "fixture access denied" }));

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  mocked.build = true;
  mocked.messaging.mockResolvedValue({ canisterId: messaging, actor: { read_thread_encryption_epoch: () => ({ Ok: 1n }) } });
  mocked.relay.mockResolvedValue({ canisterId: relay, actor: {
    get_thread_vetkey_public_key: () => ({ Ok: publicKey.publicKeyBytes() }), read_thread_key_copy: saved, get_thread_vetkey: derive,
  } });
  mocked.unwrap.mockImplementation(async () => signature());
});

afterEach(() => { retirePrivateProfileSession(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("verifies a portable key once across concurrent decryptions and authenticates the sender and reply", async () => {
  const sealed = await encryptThreadText(context(alice), messaging, binding, "hello team");
  expect(sealed).not.toContain("hello team");
  const reader = context(bob);
  const row = { conversation_id: binding.conversation, sender: alice, reply_to_id: [binding.reply] as [string],
    idempotency_key: binding.key, body: sealed, sequence: 1n };
  expect((await decryptThreadRecord(reader, messaging, row, true)).body).toBe("");
  expect(saved).not.toHaveBeenCalled();
  const opened = await Promise.all([decryptThreadRecord(reader, messaging, row), decryptThreadRecord(reader, messaging, row)]);
  expect(opened.map(entry => entry.body)).toEqual(["hello team", "hello team"]);
  expect(saved).toHaveBeenCalledOnce();
  expect(derive).not.toHaveBeenCalled();
  await expect(decryptThreadText(reader, messaging, { ...binding, author: bob }, sealed)).rejects.toThrow("Invalid encrypted chat message");
  await expect(decryptThreadText(reader, messaging, { ...binding, reply: null }, sealed)).rejects.toThrow("Invalid encrypted chat message");
  expect((await decryptThreadRecord(reader, messaging, { ...row, sender: bob })).body).toBe("Message unavailable");
  retirePrivateProfileSession();
  expect((await decryptThreadRecord(context(alice), messaging, row, true)).body).toBe("");
  expect(saved).toHaveBeenCalledOnce();
});

it("refuses a redirected authority, a claimed sender, and a key released after logout", async () => {
  const writer = context(alice);
  await expect(encryptThreadText(writer, relay, binding, "secret")).rejects.toThrow("authority changed");
  await expect(encryptThreadText(context(bob), messaging, binding, "secret")).rejects.toThrow("sender");
  const sealed = await encryptThreadText(writer, messaging, binding, "secret");
  let release: (() => void) | undefined;
  mocked.unwrap.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(signature()); }));
  const opening = decryptThreadText(context(bob), messaging, binding, sealed);
  const assertion = expect(opening).rejects.toThrow("session retired");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  retirePrivateProfileSession();
  release?.();
  await assertion;
  mocked.build = false;
  await expect(decryptThreadText(writer, messaging, binding, sealed)).rejects.toThrow("unavailable");
});
