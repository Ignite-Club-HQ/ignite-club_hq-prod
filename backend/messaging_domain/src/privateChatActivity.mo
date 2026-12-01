import Nat64 "mo:core/Nat64";
import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Cipher "privateChatCiphertext";

// Timing/identity metadata only; callers supply authorized, deletion-filtered rows.
module {
  public func newlyCommitted(next_sequence : Nat64, receipt : Cipher.Receipt) : Bool {
    receipt.sequence == next_sequence
  };
  public func recipients(audience : [Principal], sender : Principal, blocked : Principal -> Bool) : [Principal] {
    audience.filter(func p = p != sender and not blocked(p))
  };
  public func unread(records : [Cipher.Receipt], reader : Principal, frontier : Nat64) : Nat64 {
    var count : Nat64 = 0;
    for (record in records.values()) {
      if (record.sequence > frontier and record.envelope.header.sender != reader) count += 1;
    };
    count
  };
  public func frontier(records : [Cipher.Receipt], message_id : Text, previous : Nat64) : ?Nat64 {
    for (record in records.values()) {
      if (record.envelope.header.message_id == message_id) return ?Nat64.max(previous, record.sequence);
    };
    null
  };
  public let notificationPreview = "\u{1F}New encrypted message";
}