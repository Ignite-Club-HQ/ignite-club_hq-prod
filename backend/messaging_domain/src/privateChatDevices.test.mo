import D "privateChatDevices";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Map "mo:core/Map";
import Nat8 "mo:core/Nat8";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Nacl "mo:tweetnacl/tweetnacl";

let owner = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let stranger = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
let authority = Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai");
let identity = Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai");
let registry : D.Registry = Map.empty();
let key1 = Nacl.SIGN.KEYPAIR.fromSeed(Array.repeat<Nat8>(7, 32));
let key2 = Nacl.SIGN.KEYPAIR.fromSeed(Array.repeat<Nat8>(8, 32));
let nonce = Array.repeat<Nat8>(9, 32).toBlob();
let digest = Array.repeat<Nat8>(10, 32).toBlob();
func ok<T>(r : D.Result<T>) : T { switch (r) { case (#Ok(v)) v; case (#Err(_)) { assert false; loop {} } } };
func denied<T>(r : D.Result<T>) { switch (r) { case (#Err(_)) {}; case (#Ok(_)) assert false } };
func sign(c : D.Challenge, key : [Nat8]) : Blob { Nacl.SIGN.DETACHED.detached(D.signingBytes(c).toArray(), key).toBlob() };
let request : D.Request = { device_id = "phone"; signing_key = key1.publicKey.toBlob();
  key_package_digest = digest; approving_device_id = null };

// Exact DEV-only target pin and immutable release hold, including wrong identity.
assert not D.released();
assert D.devAuthority(authority, ?identity);
assert D.devAuthority(Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai"), ?identity);
assert not D.devAuthority(Principal.fromText("f7fgd-eiaaa-aaac5-aaeaa-cai"), ?identity);
assert not D.devAuthority(authority, ?Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"));
assert not D.devAuthority(authority, null);
assert D.devAuthority(Principal.fromText("e4jpf-qqaaa-aaac5-aaegq-cai"), ?Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"));
assert not D.devAuthority(Principal.fromText("e4jpf-qqaaa-aaac5-aaegq-cai"), ?identity);

denied(D.issue(registry, Principal.anonymous(), authority, request, nonce, 1000, 0));
denied(D.issue(registry, owner, authority, { request with device_id = "bad:id" }, nonce, 1000, 0));
denied(D.issue(registry, owner, authority, { request with signing_key = "short" }, nonce, 1000, 0));
denied(D.issue(registry, owner, authority, request, "short", 1000, 0));
assert registry.size() == 0;
let challenge = ok(D.issue(registry, owner, authority, request, nonce, 1000, 0));
assert challenge.expires_at_ms == 61_000;
assert challenge.revision == 1;
assert Text.decodeUtf8(D.signingBytes(challenge)) == ?("ignite-private-device-enrollment-v1\n" # authority.toText() # "\n" # owner.toText() # "\n1\nphone\n" #
  "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c\n" #
  "0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a\nnone\n" #
  "0909090909090909090909090909090909090909090909090909090909090909\n61000");
denied(D.issue(registry, owner, authority, request, nonce, 1000, 0));
assert D.account(registry, owner).pending == ?challenge;
let proof = sign(challenge, key1.secretKey);
denied(D.enroll(registry, stranger, authority, challenge, proof, null, 1001));
denied(D.enroll(registry, owner, stranger, challenge, proof, null, 1001));
denied(D.enroll(registry, owner, authority, { challenge with nonce = digest }, proof, null, 1001));
denied(D.enroll(registry, owner, authority, challenge, sign(challenge, key2.secretKey), null, 1001));
denied(D.enroll(registry, owner, authority, challenge, proof, null, 61_000));
denied(D.enroll(registry, owner, authority, challenge, proof, ?proof, 1001));
assert D.account(registry, owner).revision == 1;
let first = ok(D.enroll(registry, owner, authority, challenge, proof, null, 1001));
assert first.device_id == "phone";
assert D.account(registry, owner).revision == 2;
assert D.account(registry, owner).pending == null;
// Consumed nonce cannot replay, and revoked IDs/keys cannot be replaced.
denied(D.enroll(registry, owner, authority, challenge, proof, null, 1002));
denied(D.issue(registry, owner, authority, request, nonce, 1002, 2));
let secondRequest : D.Request = { request with device_id = "tablet"; signing_key = key2.publicKey.toBlob() };
denied(D.issue(registry, owner, authority, { secondRequest with approving_device_id = ?"stranger" }, nonce, 1002, 2));
let second = ok(D.issue(registry, owner, authority, { secondRequest with approving_device_id = ?"phone" }, nonce, 1002, 2));
let secondProof = sign(second, key2.secretKey);
denied(D.enroll(registry, owner, authority, second, secondProof, null, 1003));
denied(D.enroll(registry, owner, authority, second, secondProof, ?secondProof, 1003));
ignore ok(D.enroll(registry, owner, authority, second, secondProof, ?sign(second, key1.secretKey), 1003));
assert D.account(registry, owner).devices.size() == 2;
denied(D.revoke(registry, stranger, "phone", 0, 1004));
denied(D.revoke(registry, owner, "phone", 3, 1004));
let revoked = ok(D.revoke(registry, owner, "phone", 4, 1004));
assert D.active(revoked, "phone") == null;
assert D.active(revoked, "tablet") != null;
assert revoked.devices.size() == 2;
assert revoked.revision == 5;
assert ok(D.revoke(registry, owner, "phone", 5, 1005)) == revoked;
denied(D.issue(registry, owner, authority, request, nonce, 1005, 5));
denied(D.issue(registry, owner, authority, { request with device_id = "new-phone"; approving_device_id = ?"phone" }, nonce, 1005, 5));

// Revocation invalidates an outstanding linking challenge before its signature.
let key3 = Nacl.SIGN.KEYPAIR.fromSeed(Array.repeat<Nat8>(11, 32));
let third = ok(D.issue(registry, owner, authority, { request with device_id = "third";
  signing_key = key3.publicKey.toBlob(); approving_device_id = ?"tablet" }, nonce, 1006, 5));
ignore ok(D.revoke(registry, owner, "tablet", 6, 1007));
denied(D.enroll(registry, owner, authority, third, sign(third, key3.secretKey), ?sign(third, key2.secretKey), 1008));
assert D.account(registry, owner).devices.size() == 2;
assert D.account(registry, owner).pending == null;

// Takeover: an unapproved new device revokes every active device on commit.
let takeOwner = Principal.fromText("r7inp-6aaaa-aaaaa-aaabq-cai");
let t1 = ok(D.issue(registry, takeOwner, authority, request, nonce, 2000, 0));
ignore ok(D.enroll(registry, takeOwner, authority, t1, sign(t1, key1.secretKey), null, 2001));
denied(D.issue(registry, takeOwner, authority, secondRequest, nonce, 2002, 2));
let t2 = ok(D.issueConfirmed(registry, takeOwner, authority, secondRequest, nonce, 2002, 2, true));
assert D.active(D.account(registry, takeOwner), "phone") != null; // issuing alone revokes nothing
denied(D.enroll(registry, takeOwner, authority, t2, sign(t2, key2.secretKey), null, 2003));
assert D.active(D.account(registry, takeOwner), "phone") != null;
ignore ok(D.enrollConfirmed(registry, takeOwner, authority, t2, sign(t2, key2.secretKey), null, 2003, true));
assert D.active(D.account(registry, takeOwner), "phone") == null;
assert D.active(D.account(registry, takeOwner), "tablet") != null;
assert D.account(registry, takeOwner).devices.size() == 2;
// The replaced credential can never come back.
denied(D.issue(registry, takeOwner, authority, request, nonce, 2004, 4));

// Reject malformed sizes, trivial low-order public keys and S >= group order.
assert D.verify(D.signingBytes(challenge), proof, request.signing_key);
assert not D.verify("tampered", proof, request.signing_key);
assert not D.verify(D.signingBytes(challenge), "short", request.signing_key);
assert not D.verify(D.signingBytes(challenge), proof, Array.repeat<Nat8>(0, 32).toBlob());
assert not D.verify(D.signingBytes(challenge), proof, Array.tabulate<Nat8>(32, func i = if (i == 0) 1 else 0).toBlob());
let noncanonical = Array.tabulate<Nat8>(64, func i = if (i == 63) 255 else proof.toArray()[i]).toBlob();
assert not D.verify(D.signingBytes(challenge), noncanonical, request.signing_key);
let order8 : Blob = "\26\e8\95\8f\c2\b2\27\b0\45\c3\f4\89\f2\ef\98\f0\d5\df\ac\05\d3\c6\33\39\b1\38\02\88\6d\53\fc\05";
assert not D.validPoint(order8);
assert not D.validPoint(order8.toArray().mapEntries<Nat8, Nat8>(func(b, i) = if (i == 31) b | 0x80 else b).toBlob());
let noncanonicalFirstBytes : [Nat8] = [0xec, 0xed, 0xee];
for (firstByte in noncanonicalFirstBytes.values()) {
  assert not D.validPoint(Array.tabulate<Nat8>(32, func i = if (i == 0) firstByte else if (i == 31) 0x7f else 0xff).toBlob());
};
// RFC 8032 test vector 2, independently published rather than signed by this port.
assert D.verify("\72", "\92\a0\09\a9\f0\d4\ca\b8\72\0e\82\0b\5f\64\25\40\a2\b2\7b\54\16\50\3f\8f\b3\76\22\23\eb\db\69\da\08\5a\c1\e4\3e\15\99\6e\45\8f\36\13\d0\f1\1d\8c\38\7b\2e\ae\b4\30\2a\ee\b0\0d\29\16\12\bb\0c\00",
  "\3d\40\17\c3\e8\43\89\5a\92\b7\0a\a7\4d\1b\7e\bc\9c\98\2c\cf\2e\c4\96\8c\c0\cd\55\f1\2a\f4\66\0c");

// Capacity includes retained tombstones; exhausted revisions never wrap.
let full = D.account(registry, owner);
registry.add(owner, { full with devices = Array.repeat<D.Device>(first, 8) });
denied(D.issue(registry, owner, authority, secondRequest, nonce, 1009, full.revision));
registry.add(owner, { full with revision = Nat64.maxValue });
denied(D.issue(registry, owner, authority, secondRequest, nonce, 1009, Nat64.maxValue));
assert D.account(registry, stranger).devices.size() == 0;