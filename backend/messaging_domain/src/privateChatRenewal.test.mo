import C "privateChatCiphertext";
import D "privateChatDevices";
import Array "mo:core/Array";
import Map "mo:core/Map";
import Nat8 "mo:core/Nat8";
import Text "mo:core/Text";
import Principal "mo:core/Principal";

let a = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let b = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
let outsider = Principal.fromText("r7inp-6aaaa-aaaaa-aaabq-cai");
func ok<T>(r : D.Result<T>) : T { switch r { case (#Ok(v)) v; case (#Err(_)) { assert false; loop {} } } };
func denied<T>(r : D.Result<T>) { switch r { case (#Err(_)) {}; case (#Ok(_)) assert false } };
for (authority in [Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai"), Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai")].values()) {
  let devices : D.Registry = Map.empty(); let sessions : C.Registry = Map.empty(); let archives : C.Registry = Map.empty();
  func enroll(owner : Principal, seed : Nat8, id : Text, replacement : Bool) : C.Member {
    // Direct fixture registry, not enrollment or service acceptance evidence.
    let state = D.account(devices, owner);
    let retained = if (replacement) state.devices.map(func d = { d with revoked_at_ms = ?(1001 : Nat64) }) else state.devices;
    let signing_key = Array.repeat<Nat8>(seed, 32).toBlob();
    devices.add(owner, { revision = state.revision + 2; pending = null; devices = retained.concat([{ device_id = id; signing_key; key_package_digest = Array.repeat<Nat8>(seed, 32).toBlob(); enrolled_at_ms = (1001 : Nat64); revoked_at_ms = null }]) });
    { owner; device_id = id; signing_key; registry_revision = D.account(devices, owner).revision }
  };
  let ma = enroll(a, 7, "a", false); let mb = enroll(b, 8, "b", false);
  ignore ok(C.create(sessions, devices, a, "dm-retained", [a,b], [ma,mb], true));
  ignore ok(C.accept(sessions, devices, b, "dm-retained", "b", 1));
  ignore ok(C.welcome(sessions, devices, a, "dm-retained", "a", 1, "welcome-one"));
  let first = ok(C.append(sessions, devices, authority, a, "dm-retained", { header = { conversation = C.wireScope(authority, "dm-retained"); revision = 1; epoch = 1; sender = a; sender_device_id = "a"; message_id = "old" }; ciphertext = "old-ciphertext" }, 2000));
  denied(C.renew(sessions, archives, devices, a, "dm-retained", [a,b], "a", 1));
  let replacement = enroll(b, 9, "b-new", true);
  assert not C.current(devices, mb); assert C.current(devices, ma);
  denied(C.renew(sessions, archives, devices, outsider, "dm-retained", [a,b], "a", 1));
  denied(C.renew(sessions, archives, devices, b, "dm-retained", [a,b], "b", 1));
  denied(C.renew(sessions, archives, devices, a, "dm-retained", [a,outsider], "a", 1));
  let pending = ok(C.renew(sessions, archives, devices, a, "dm-retained", [a,b], "a", 1));
  assert pending.conversation_id == "dm-retained" and pending.revision == 2 and pending.records == [first] and pending.next_sequence == 2;
  assert pending.welcome == null and pending.accepted == [] and not C.ready(pending);
  assert (archives.get("dm-retained:1") ?? pending).members == [ma, mb];
  denied(C.renew(sessions, archives, devices, a, "dm-retained", [a,b], "a", 1));
  ignore ok(C.create(sessions, devices, a, "dm-retained", [a,b], [ma,replacement], false));
  denied(C.welcome(sessions, devices, a, "dm-retained", "a", 2, "welcome-two"));
  ignore ok(C.accept(sessions, devices, b, "dm-retained", "b-new", 2));
  let ready = ok(C.welcome(sessions, devices, a, "dm-retained", "a", 2, "welcome-two"));
  assert ready.records == [first];
  let next = ok(C.append(sessions, devices, authority, b, "dm-retained", { header = { conversation = C.generationWireScope(authority, "dm-retained", 2); revision = 2; epoch = 1; sender = b; sender_device_id = "b-new"; message_id = "new" }; ciphertext = "new-ciphertext" }, 3000));
  assert next.sequence == 2;
  denied(C.append(sessions, devices, authority, b, "dm-retained", { next.envelope with header = { next.envelope.header with conversation = C.wireScope(authority, "dm-retained"); message_id = "wrong-generation" } }, 4000));
  assert (sessions.get("dm-retained") ?? ready).records == [first,next];
  let newA = enroll(a, 10, "a-new", true);
  assert not C.current(devices, ma);
  assert ok(C.renew(sessions, archives, devices, a, "dm-retained", [a,b], newA.device_id, 2)).revision == 3;
}
