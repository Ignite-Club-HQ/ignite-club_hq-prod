import Iter "mo:core/Iter";
import List "mo:core/List";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Text "mo:core/Text";
import Envelope "VetKeysDmEnvelope";
import Reactions "VetKeysDmReactions";

module {
  public type Thread = {
    rows : List.List<Envelope.Receipt>;
    ids : Map.Map<Text, Nat>;
    bySender : Map.Map<Principal, List.List<Nat64>>;
  };
  public type Page = { records : [Envelope.Receipt]; next_sequence : ?Nat64; reactions : ?[Reactions.Row] };
  public type Cursor = { #latest; #after : Nat64; #before : Nat64 };

  public func empty() : Thread {
    { rows = List.empty(); ids = Map.empty(); bySender = Map.empty() }
  };

  public func latest(thread : Thread) : ?Envelope.Receipt {
    if (thread.rows.size() == 0) null else ?thread.rows.at(Nat.sub(thread.rows.size(), 1))
  };

  public func byId(thread : Thread, id : Text) : ?Envelope.Receipt {
    switch (thread.ids.get(id)) {
      case (?index) ?thread.rows.at(index);
      case null null;
    }
  };

  public func append(thread : Thread, envelope : Envelope.Envelope, sender : Principal, at : Nat64) : Envelope.Receipt {
    let index = thread.rows.size();
    let sequence = Nat.toNat64(index + 1);
    let row = { envelope; sender; sequence; created_at_ms = at };
    let senderRows = switch (thread.bySender.get(sender)) {
      case (?rows) rows;
      case null {
        let rows = List.empty<Nat64>();
        thread.bySender.add(sender, rows);
        rows
      };
    };
    thread.rows.add(row);
    thread.ids.add(envelope.message_id, index);
    senderRows.add(sequence);
    row
  };

  func upperBound(size : Nat, valueAt : Nat -> Nat64, value : Nat64) : Nat {
    var low = 0;
    var high = size;
    while (low < high) {
      let mid = low + Nat.sub(high, low) / 2;
      if (valueAt(mid) <= value) low := mid + 1 else high := mid;
    };
    low
  };

  func firstVisible(thread : Thread, cutoff : ?Nat64) : Nat {
    switch (cutoff) {
      case null 0;
      case (?at) upperBound(thread.rows.size(), func(i : Nat) : Nat64 = thread.rows.at(i).created_at_ms, at);
    }
  };

  public func visibleCount(thread : Thread, cutoff : ?Nat64) : Nat {
    Nat.sub(thread.rows.size(), firstVisible(thread, cutoff))
  };

  public func unread(thread : Thread, reader : Principal, lastRead : Nat64, cutoff : ?Nat64) : Nat64 {
    let size = thread.rows.size();
    let lower = Nat.max(firstVisible(thread, cutoff), Nat.min(size, Nat64.toNat(lastRead)));
    let own = switch (thread.bySender.get(reader)) {
      case null 0;
      case (?rows) Nat.sub(rows.size(), upperBound(rows.size(), func(i : Nat) : Nat64 = rows.at(i), Nat.toNat64(lower)));
    };
    Nat.toNat64(Nat.sub(Nat.sub(size, lower), own))
  };

  public func page(thread : Thread, cutoff : ?Nat64, cursor : Cursor, limit : Nat) : Page {
    if (limit == 0) Runtime.trap("Invalid DM page size");
    let size = thread.rows.size();
    let visible = firstVisible(thread, cutoff);
    let (start, end, forward) = switch (cursor) {
      case (#after(sequence)) {
        let start = Nat.max(visible, Nat.min(size, Nat64.toNat(sequence)));
        (start, Nat.min(size, start + limit), true)
      };
      case (#before(sequence)) {
        let end = Nat.max(visible, Nat.min(size, Nat.sub(Nat64.toNat(sequence), Nat.min(Nat64.toNat(sequence), 1))));
        (Nat.max(visible, Nat.sub(end, Nat.min(end, limit))), end, false)
      };
      case (#latest) (Nat.max(visible, Nat.sub(size, Nat.min(size, limit))), size, false);
    };
    let records = Iter.toArray(Nat.range(start, end).map(func(i : Nat) : Envelope.Receipt = thread.rows.at(i)));
    let next_sequence = if (start == end) null else if (forward and end < size) ?Nat.toNat64(end)
      else if (not forward and start > visible) ?Nat.toNat64(start + 1) else null;
    { records; next_sequence; reactions = null }
  };
}
