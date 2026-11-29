import Principal "mo:core/Principal";
import Pilot "privateChatPilot";

let dev = Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai");
let identity = ?Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai");
let first = Principal.fromBlob("\01\02\03\02");
let second = Principal.fromBlob("\04\05\06\02");
let outsider = Principal.fromBlob("\07\08\09\02");
// Absent/noncanonical configuration cannot silently broaden an old pilot.
assert not Pilot.configured(dev, identity, true, null, ?"1");
assert not Pilot.configured(dev, identity, true, ?"1", null);
assert not Pilot.configured(dev, identity, true, ?"1", ?"0");
assert not Pilot.configured(dev, identity, true, ?"1", ?"true");
assert not Pilot.configured(dev, identity, false, ?"1", ?"1");
assert not Pilot.configured(Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"), identity, true, ?"1", ?"1");
assert not Pilot.configured(dev, ?Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"), true, ?"1", ?"1");
assert Pilot.configured(dev, identity, true, ?"1", ?"1");
assert Pilot.configured(Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai"), identity, true, ?"1", ?"1");
// All authenticated accounts, including a third account, are candidates;
// the endpoints still require current consensus admission before any operation.
assert Pilot.caller(first); assert Pilot.caller(second); assert Pilot.caller(outsider);
assert not Pilot.caller(Principal.anonymous());
assert not Pilot.caller(Principal.fromText("aaaaa-aa"));
assert Pilot.pair(first, [first, second]);
assert Pilot.pair(second, [second, first]);
assert Pilot.pair(first, [first, outsider]);
assert Pilot.pair(outsider, [second, outsider]);
// Eligibility does NOT let a third account enter somebody else's DM.
assert not Pilot.pair(outsider, [first, second]);
assert not Pilot.pair(first, [first, first]);
assert not Pilot.pair(first, [first, second, outsider]);
assert not Pilot.pair(first, [first, Principal.anonymous()]);
assert not Pilot.pair(first, [first, Principal.fromText("aaaaa-aa")]);