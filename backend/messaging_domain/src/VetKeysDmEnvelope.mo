import Principal "mo:core/Principal";
module {
  public type Envelope = { version : Nat; message_id : Text; ciphertext : Blob };
  public type Receipt = { envelope : Envelope; sender : Principal; sequence : Nat64; created_at_ms : Nat64 };
  public func valid(e : Envelope) : Bool {
    e.version == 1 and e.message_id.size() > 0 and e.message_id.size() <= 128
      and e.ciphertext.size() >= 16 and e.ciphertext.size() <= 20480
  };
  public func matches(r : Receipt, sender : Principal, e : Envelope) : Bool {
    r.sender == sender and r.envelope == e
  };
}
