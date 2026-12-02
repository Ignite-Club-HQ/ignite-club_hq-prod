import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Iter "mo:core/Iter";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  public type Row = { message_id : Text; sender : Principal; revision : Nat64; ciphertext : Blob };
  public type Thread = Map.Map<Text, [Row]>;

  // One sealed reaction per participant and message. Removing a reaction
  // replaces it with a sealed empty value so retries cannot restore old data.
  public func put(thread : Thread, row : Row) : { #Ok : Row; #Conflict } {
    let current = thread.get(row.message_id) ?? [];
    switch (current.find(func previous = previous.sender == row.sender)) {
      case (?previous) {
        if (row == previous) return #Ok(previous);
        if (row.revision <= previous.revision or row.revision - previous.revision != 1) return #Conflict;
      };
      case null { if (row.revision != 1) return #Conflict };
    };
    thread.add(row.message_id, current.filter(func previous = previous.sender != row.sender).concat([row]));
    #Ok(row)
  };

  public func valid(ciphertext : Blob) : Bool {
    ciphertext.size() > 36 and ciphertext.size() <= 292
      and Iter.toArray(ciphertext.values().take(8)) == Text.encodeUtf8("IC GCMv2").toArray()
  };
}
