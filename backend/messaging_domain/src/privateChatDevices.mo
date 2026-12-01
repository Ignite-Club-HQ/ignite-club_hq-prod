import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Iter "mo:core/Iter";
import Map "mo:core/Map";
import Nat8 "mo:core/Nat8";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Nacl "mo:tweetnacl/tweetnacl";

// Enrollment only. This registry neither admits an account nor grants a chat.
// No secret keys, plaintext history or MLS ratchets belong on this canister.
module {
  public type Request = {
    device_id : Text; signing_key : Blob; key_package_digest : Blob;
    approving_device_id : ?Text;
  };
  public type Challenge = {
    owner : Principal; authority : Principal; revision : Nat64;
    request : Request; nonce : Blob; expires_at_ms : Nat64;
  };
  public type Device = {
    device_id : Text; signing_key : Blob; key_package_digest : Blob;
    enrolled_at_ms : Nat64; revoked_at_ms : ?Nat64;
  };
  public type Account = { revision : Nat64; devices : [Device]; pending : ?Challenge };
  public type Registry = Map.Map<Principal, Account>;
  public type Result<T> = { #Ok : T; #Err : Text };
  public let MAX_DEVICES = 8;
  // Revoked credentials stay retained (never revivable); bound their storage.
  public let MAX_RETAINED = 64;
  public let MAX_ACCOUNTS = 4096;
  public let CHALLENGE_TTL_MS : Nat64 = 60_000;
  // Native/PROD rollout remains held. Endpoint composition has a separately
  // default-disabled all-admitted-DEV-accounts permission.
  public func released() : Bool { false };
  public func devAuthority(authority : Principal, identity : ?Principal) : Bool {
    // Exact DEV or PROD deployment pairs only; each identity authority admits its own messaging canisters.
    (identity == ?Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai") and
      (authority == Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai") or
       authority == Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai"))) or
    (identity == ?Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai") and
      (authority == Principal.fromText("e4jpf-qqaaa-aaac5-aaegq-cai") or
       authority == Principal.fromText("hz5uo-nyaaa-aaac5-aaena-cai")))
  };
  public func validId(id : Text) : Bool {
    id.size() > 0 and id.size() <= 128 and id.chars().all(func c =
      (c >= 'a' and c <= 'z') or (c >= 'A' and c <= 'Z') or
      (c >= '0' and c <= '9') or c == '_' or c == '-')
  };
  public func account(registry : Registry, owner : Principal) : Account {
    registry.get(owner) ?? ({ revision = 0; devices = []; pending = null })
  };
  public func active(state : Account, device_id : Text) : ?Device {
    state.devices.find(func d = d.device_id == device_id and d.revoked_at_ms == null)
  };
  public func signingBytes(challenge : Challenge) : Blob {
    // Canonical UTF-8, fixed field order; IDs exclude newlines, binary fields
    // use lowercase hex and integers use lossless decimal. No JSON/Candid
    // implementation-specific type-table encoding enters a device signature.
    func hex(value : Blob) : Text {
      let digits : [Char] = ['0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'];
      Text.fromArray(value.toArray().flatMap(func b = [digits[b.toNat() / 16], digits[b.toNat() % 16]].values()))
    };
    let approver = switch (challenge.request.approving_device_id) { case null "none"; case (?id) "device:" # id };
    Text.encodeUtf8("ignite-private-device-enrollment-v1\n" # challenge.authority.toText() # "\n" #
      challenge.owner.toText() # "\n" # challenge.revision.toText() # "\n" #
      challenge.request.device_id # "\n" # hex(challenge.request.signing_key) # "\n" #
      hex(challenge.request.key_package_digest) # "\n" # approver # "\n" #
      hex(challenge.nonce) # "\n" # challenge.expires_at_ms.toText())
  };
  public func issue(registry : Registry, owner : Principal, authority : Principal,
    request : Request, nonce : Blob, now : Nat64, expected : Nat64) : Result<Challenge> {
    issueConfirmed(registry, owner, authority, request, nonce, now, expected, false)
  };
  public func issueConfirmed(registry : Registry, owner : Principal, authority : Principal,
    request : Request, nonce : Blob, now : Nat64, expected : Nat64, replacement : Bool) : Result<Challenge> {
    if (owner.isAnonymous() or owner == Principal.fromText("aaaaa-aa")) return #Err("Authenticated account required");
    if (not validId(request.device_id) or not validPoint(request.signing_key) or
        request.key_package_digest.size() != 32 or nonce.size() != 32)
      return #Err("Invalid device enrollment");
    let state = account(registry, owner);
    if (state.revision != expected) return #Err("Device registry changed");
    if (state.revision == Nat64.maxValue or now > Nat64.maxValue - CHALLENGE_TTL_MS)
      return #Err("Device registry revision exhausted");
    let activeCount = state.devices.filter(func d = d.revoked_at_ms == null).size();
    if (activeCount >= MAX_DEVICES or state.devices.size() >= MAX_RETAINED or (registry.get(owner) == null and registry.size() >= MAX_ACCOUNTS))
      return #Err("Device registry capacity reached");
    // Retain revoked IDs/keys; re-enrollment never revives a removed credential.
    if (state.devices.any(func d = d.device_id == request.device_id or d.signing_key == request.signing_key))
      return #Err("Device credential already used");
    switch (request.approving_device_id) {
      case null { if (activeCount > 0 and not replacement) return #Err("Explicit device replacement confirmation required") };
      case (?id) { if (not validId(id) or active(state, id) == null) return #Err("Active approving device required") };
    };
    let challenge : Challenge = {
      owner; authority; revision = state.revision + 1; request; nonce;
      expires_at_ms = now + CHALLENGE_TTL_MS;
    };
    registry.add(owner, { state with revision = challenge.revision; pending = ?challenge });
    #Ok(challenge)
  };
  // Canonical encoding and complete low-order list from libsodium 1.0.18
  // ge25519_is_canonical/ge25519_has_small_order; sign bit is excluded for y.
  public func validPoint(point : Blob) : Bool {
    if (point.size() != 32) return false;
    let raw = point.toArray();
    let y : [Nat8] = raw.mapEntries<Nat8, Nat8>(func(b, i) = if (i == 31) b & 0x7f else b);
    if (y[31] == 0x7f and y.sliceToArray(1, 31).all(func b = b == 0xff) and y[0] >= 0xed) return false;
    if (y.sliceToArray(1, 32).all(func b = b == 0) and y[0] <= 1) return false;
    if (y[0] == 0xec and y[31] == 0x7f and y.sliceToArray(1, 31).all(func b = b == 0xff)) return false;
    let order8a : [Nat8] = [0x26,0xe8,0x95,0x8f,0xc2,0xb2,0x27,0xb0,0x45,0xc3,0xf4,0x89,0xf2,0xef,0x98,0xf0,0xd5,0xdf,0xac,0x05,0xd3,0xc6,0x33,0x39,0xb1,0x38,0x02,0x88,0x6d,0x53,0xfc,0x05];
    let order8b : [Nat8] = [0xc7,0x17,0x6a,0x70,0x3d,0x4d,0xd8,0x4f,0xba,0x3c,0x0b,0x76,0x0d,0x10,0x67,0x0f,0x2a,0x20,0x53,0xfa,0x2c,0x39,0xcc,0xc6,0x4e,0xc7,0xfd,0x77,0x92,0xac,0x03,0x7a];
    y != order8a and y != order8b
  };
  // TweetNaCl accepts noncanonical scalars; enforce S < the Ed25519 group order.
  // The Motoko port still requires independent review before any release.
  public func verify(payload : Blob, signature : Blob, public_key : Blob) : Bool {
    if (signature.size() != 64 or not validPoint(public_key) or payload.size() == 0 or payload.size() > 4096) return false;
    let sig = signature.toArray();
    if (not validPoint(sig.sliceToArray(0, 32).toBlob())) return false;
    let order : [Nat8] = [237,211,245,92,26,99,18,88,214,156,247,162,222,249,222,20,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,16];
    var i = 32;
    var canonical = false;
    label scalar while (i > 0) {
      i -= 1;
      if (sig[32 + i] < order[i]) { canonical := true; break scalar };
      if (sig[32 + i] > order[i]) return false;
    };
    if (not canonical) return false;
    let key = public_key.toArray();
    Nacl.SIGN.DETACHED.verify(payload.toArray(), sig, key)
  };
  public func enroll(registry : Registry, caller : Principal, authority : Principal,
    challenge : Challenge, signature : Blob, approving_signature : ?Blob, now : Nat64) : Result<Device> {
    enrollConfirmed(registry, caller, authority, challenge, signature, approving_signature, now, false)
  };
  public func enrollConfirmed(registry : Registry, caller : Principal, authority : Principal,
    challenge : Challenge, signature : Blob, approving_signature : ?Blob, now : Nat64, replacement : Bool) : Result<Device> {
    if (caller.isAnonymous() or caller != challenge.owner or authority != challenge.authority)
      return #Err("Device enrollment owner required");
    let state = account(registry, caller);
    if (state.pending != ?challenge or state.revision != challenge.revision)
      return #Err("Device enrollment challenge changed or consumed");
    if (challenge.expires_at_ms <= now or challenge.expires_at_ms - now > CHALLENGE_TTL_MS)
      return #Err("Device enrollment challenge expired");
    if (state.revision == Nat64.maxValue) return #Err("Device registry revision exhausted");
    let payload = signingBytes(challenge);
    if (not verify(payload, signature, challenge.request.signing_key)) return #Err("Device proof invalid");
    switch (challenge.request.approving_device_id, approving_signature) {
      case (null, null) { if (state.devices.any(func d = d.revoked_at_ms == null) and not replacement) return #Err("Explicit device replacement confirmation required") };
      case (?id, ?proof) {
        let device = active(state, id) ?? return #Err("Approving device revoked");
        if (not verify(payload, proof, device.signing_key)) return #Err("Approving device proof invalid");
      };
      case (_, _) { return #Err("Exact device approval required") };
    };
    let device : Device = { device_id = challenge.request.device_id;
      signing_key = challenge.request.signing_key; key_package_digest = challenge.request.key_package_digest;
      enrolled_at_ms = now; revoked_at_ms = null };
    let retained = switch (challenge.request.approving_device_id) {
      case null state.devices.map(func d = if (d.revoked_at_ms == null) ({ d with revoked_at_ms = ?now }) else d);
      case (?_) state.devices;
    };
    registry.add(caller, { revision = state.revision + 1; devices = retained.concat([device]); pending = null });
    #Ok(device)
  };
  public func revoke(registry : Registry, caller : Principal, device_id : Text,
    expected : Nat64, now : Nat64) : Result<Account> {
    if (caller.isAnonymous() or not validId(device_id)) return #Err("Authenticated device owner required");
    let state = account(registry, caller);
    if (state.revision != expected) return #Err("Device registry changed");
    let device = state.devices.find(func d = d.device_id == device_id) ?? return #Err("Device not found");
    if (device.revoked_at_ms != null) return #Ok(state);
    if (state.revision == Nat64.maxValue) return #Err("Device registry revision exhausted");
    let updated : Account = { revision = state.revision + 1; pending = null;
      devices = state.devices.map(func d = if (d.device_id == device_id) ({ d with revoked_at_ms = ?now }) else d) };
    registry.add(caller, updated);
    #Ok(updated)
  };
}