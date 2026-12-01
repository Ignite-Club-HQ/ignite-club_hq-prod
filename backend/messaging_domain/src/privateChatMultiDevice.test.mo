import C "privateChatCiphertext";
import D "privateChatDevices";
import P "privateChatPackages";
import Map "mo:core/Map";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Nat8 "mo:core/Nat8";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

func ok<T>(r : D.Result<T>) : T { switch r { case (#Ok(v)) v; case (#Err(_)) { assert false; loop {} } } };
func denied<T>(r : D.Result<T>) { switch r { case (#Err(_)) {}; case (#Ok(_)) assert false } };
let a = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let b = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
let stranger = Principal.fromText("r7inp-6aaaa-aaaaa-aaabq-cai");
for (authority in [Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai"), Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai")].values()) {
  let devices : D.Registry = Map.empty(); let sessions : C.Registry = Map.empty(); let archives : C.Registry = Map.empty(); let packages : P.Registry = Map.empty();
  // Fixture registry only; real signed approval is exercised by privateChatDevices.test.mo.
  func add(owner : Principal, id : Text, seed : Nat8) : C.Member {
    let state = D.account(devices, owner); let key = Array.repeat<Nat8>(seed, 32).toBlob();
    devices.add(owner, { state with revision = state.revision + 1; devices = state.devices.concat([{ device_id = id; signing_key = key; key_package_digest = key; enrolled_at_ms = (1 : Nat64); revoked_at_ms = null }]) });
    { owner; device_id = id; signing_key = key; registry_revision = D.account(devices, owner).revision }
  };
  let ma = add(a, "desktop-a", 1); let mb = add(b, "desktop-b", 2);
  let alias : P.Offer = { owner = a; device_id = ma.device_id; signing_key = ma.signing_key; registry_revision = ma.registry_revision; key_package = ma.signing_key; key_package_digest = ma.signing_key };
  ignore ok(P.publish(packages,devices,a,"alias-dm",alias,alias.key_package_digest));
  ignore ok(P.publishDevice(packages,devices,a,"alias-dm",1,alias,alias.key_package_digest));
  denied(P.publishDevice(packages,devices,a,"alias-dm",2,alias,alias.key_package_digest));
  denied(P.publishDevice(packages,devices,a,"foreign-dm",1,alias,alias.key_package_digest));
  ignore ok(C.create(sessions, devices, a, "dm-bounded", [a,b], [ma,mb], true));
  ignore ok(C.accept(sessions, devices, b, "dm-bounded", mb.device_id, 1));
  ignore ok(C.welcome(sessions, devices, a, "dm-bounded", ma.device_id, 1, "welcome-original"));
  let first = ok(C.append(sessions, devices, authority, a, "dm-bounded", { header = { conversation = C.wireScope(authority, "dm-bounded"); revision = 1; epoch = 1; sender = a; sender_device_id = ma.device_id; message_id = "first" }; ciphertext = "retained-ciphertext" }, 1));
  let roster = [ma,mb,add(a,"ios-a",3),add(a,"android-a",4),add(b,"ios-b",5),add(b,"android-b",6)];
  assert C.validMembers(devices,[a,b],roster);
  let extra = add(a,"extra-a",7);
  assert not C.validMembers(devices,[a,b],roster.concat([extra]));
  ignore ok(D.revoke(devices,a,extra.device_id,D.account(devices,a).revision,2));
  assert C.permitted(sessions.get("dm-bounded") ?? { assert false; loop {} },devices,a,ma.device_id);
  denied(C.renew(sessions,archives,devices,a,"dm-bounded",[a,b],ma.device_id,1));
  denied(C.renewRoster(sessions,archives,devices,stranger,"dm-bounded",[a,b],ma.device_id,1,roster));
  denied(C.renewRoster(sessions,archives,devices,a,"dm-bounded",[a,b],ma.device_id,0,roster));
  let pending = ok(C.renewRoster(sessions,archives,devices,a,"dm-bounded",[a,b],ma.device_id,1,roster));
  assert pending.conversation_id == "dm-bounded" and pending.records == [first] and pending.next_sequence == 2 and pending.revision == 2;
  let prior = archives.get("dm-bounded:1") ?? { assert false; loop {} };
  assert prior.members == [ma,mb] and prior.records.size() == 0;
  ignore ok(C.create(sessions,devices,a,"dm-bounded",[a,b],roster,true));
  ignore ok(C.accept(sessions,devices,b,"dm-bounded",mb.device_id,2));
  denied(C.welcome(sessions,devices,a,"dm-bounded","ios-a",2,"competing-welcome"));
  ignore ok(C.welcome(sessions,devices,a,"dm-bounded",ma.device_id,2,"welcome-six"));
  for (member in roster.values()) {
    let current = sessions.get("dm-bounded") ?? { assert false; loop {} };
    assert C.permitted(current,devices,member.owner,member.device_id);
    let offer : P.Offer = { owner = member.owner; device_id = member.device_id; signing_key = member.signing_key; registry_revision = member.registry_revision; key_package = member.signing_key; key_package_digest = Array.repeat<Nat8>(member.signing_key.toArray()[0] + 10,32).toBlob() };
    ignore ok(P.publishDevice(packages,devices,member.owner,"dm-bounded",2,offer,offer.key_package_digest));
    assert P.forMember(packages,"dm-bounded",2,member) == ?offer;
    denied(P.publishDevice(packages,devices,member.owner,"other-dm",2,offer,offer.key_package_digest));
  };
  assert not C.validMembers(devices,[a,b],roster.concat([roster[0]]));
  assert not C.validMembers(devices,[a,stranger],roster);
  ignore ok(D.revoke(devices,a,"ios-a",D.account(devices,a).revision,2));
  let six = sessions.get("dm-bounded") ?? { assert false; loop {} };
  assert not C.permitted(six,devices,a,"ios-a");
  let remaining = roster.filter(func m = m.device_id != "ios-a");
  let renewed = ok(C.renewRoster(sessions,archives,devices,b,"dm-bounded",[a,b],mb.device_id,2,remaining));
  assert renewed.records == [first] and renewed.revision == 3;
  assert C.MAX_MESSAGES == 256 and C.MAX_SESSIONS == 128 and P.MAX_OFFERS == 4096;
  assert P.reserved(packages,"dm-bounded") and not P.reserved(packages,"dm-bounded-other");
  P.purge(packages,"dm-bounded");
  assert not P.reserved(packages,"dm-bounded") and P.reserved(packages,"alias-dm");
}