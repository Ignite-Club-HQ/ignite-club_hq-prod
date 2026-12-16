import Array "mo:core/Array";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Principal "mo:core/Principal";

module {
  public type Feature = {
    #direct_message; #thread; #club_names; #individual_names; #scoped_names; #admin_names;
    #club_photos; #private_media; #private_record; #account_unlock
  };
  public type Attribution = { #club; #unresolved };
  public type Pilot = { club : Text; authority : Principal; first_day : Nat };
  public type Label = { day : Nat; attribution : Attribution; feature : Feature };
  public type Count = { attribution : Attribution; feature : Feature; submitted : Nat; confirmed : Nat };
  public type Day = { day : Nat; counts : [Count] };
  public type Ledger = Map.Map<Nat, Day>;
  public let windowDays : Nat = 62;

  public func active(pilot : Pilot, day : Nat) : Bool {
    day >= pilot.first_day and day < pilot.first_day + windowDays
  };

  public func canReadUsage(activated : Nat, today : Nat, first : Nat, count : Nat) : Bool {
    // Today's submissions may already have reused the slot from 62 days ago.
    count > 0 and count <= windowDays and first >= activated and
      first + windowDays > today and first + count <= today
  };

  public func record(ledger : Ledger, measurement : Label, confirmed : Bool) {
    let slot = measurement.day % windowDays;
    let current = ledger.get(slot);
    let counts = switch (current) {
      case (?d) {
        // A suspended response cannot overwrite a new day in the same slot.
        if (d.day > measurement.day) return;
        if (d.day == measurement.day) d.counts else []
      };
      case null [];
    };
    let matches = func(count : Count) : Bool = count.attribution == measurement.attribution and count.feature == measurement.feature;
    let previous = counts.find(matches) ?? ({
      attribution = measurement.attribution; feature = measurement.feature; submitted = 0; confirmed = 0
    });
    if (confirmed and previous.confirmed >= previous.submitted) return;
    let updated = {
      attribution = previous.attribution;
      feature = previous.feature;
      submitted = previous.submitted + (if (confirmed) 0 else 1);
      confirmed = previous.confirmed + (if (confirmed) 1 else 0);
    };
    ledger.add(slot, { day = measurement.day; counts = counts.filter(func(count) = not matches(count)).concat([updated]) });
  };

  public func range(ledger : Ledger, first : Nat, count : Nat) : [Day] {
    Array.tabulate<Day>(Nat.min(count, windowDays), func(offset : Nat) : Day {
      let day = first + offset;
      switch (ledger.get(day % windowDays)) {
        case (?existing) { if (existing.day == day) return existing };
        case null {};
      };
      { day; counts = [] }
    })
  };
}
