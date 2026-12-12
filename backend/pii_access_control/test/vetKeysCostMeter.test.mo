import Array "mo:core/Array";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Meter "../src/VetKeysCostMeter";

let ledger : Meter.Ledger = Map.empty<Nat, Meter.Day>();
let pilot = { club = "fixture"; authority = Principal.anonymous(); first_day = 100 };
assert not Meter.active(pilot, 99);
assert Meter.active(pilot, 100);
assert Meter.active(pilot, 161);
assert not Meter.active(pilot, 162);

let dm : Meter.Label = { day = 100; attribution = #club; feature = #direct_message };
let unresolved = { dm with attribution = #unresolved };
let photos = { dm with feature = #club_photos };
Meter.record(ledger, dm, false);
Meter.record(ledger, dm, false);
Meter.record(ledger, dm, true);
Meter.record(ledger, unresolved, false);
Meter.record(ledger, photos, false);
Meter.record(ledger, photos, true);
Meter.record(ledger, photos, true);

let days = Meter.range(ledger, 99, 3);
assert days[0].counts == [] and days[2].counts == [];
assert days[1].counts.size() == 3;
assert days[1].counts.find(func count = count.feature == #direct_message and count.attribution == #club) ==
  ?{ attribution = #club; feature = #direct_message; submitted = 2; confirmed = 1 };
assert days[1].counts.find(func count = count.attribution == #unresolved) ==
  ?{ attribution = #unresolved; feature = #direct_message; submitted = 1; confirmed = 0 };
assert days[1].counts.find(func count = count.feature == #club_photos) ==
  ?{ attribution = #club; feature = #club_photos; submitted = 1; confirmed = 1 };

Meter.record(ledger, { dm with day = 162 }, false);
Meter.record(ledger, dm, true);
assert Meter.range(ledger, 100, 1)[0].counts == [];
assert Meter.range(ledger, 162, 1)[0].counts == [
  { attribution = #club; feature = #direct_message; submitted = 1; confirmed = 0 }
];

assert Meter.canReadUsage(100, 130, 100, 30);
assert not Meter.canReadUsage(100, 130, 100, 31);
assert not Meter.canReadUsage(100, 130, 99, 30);
assert not Meter.canReadUsage(100, 130, 100, 0);
assert Meter.canReadUsage(100, 161, 100, 1);
assert not Meter.canReadUsage(100, 162, 100, 1);
