import Principal "mo:core/Principal";
import Blob "mo:core/Blob";
import Text "mo:core/Text";
import Iter "mo:core/Iter";
import Audience "DmAccountAudience";
module {
  public type Envelope = { version : Nat; message_id : Text; ciphertext : Blob };
  public type Receipt = { envelope : Envelope; sender : Principal; sequence : Nat64; created_at_ms : Nat64 };
  public func valid(e : Envelope) : Bool {
    e.message_id.size() > 0 and e.message_id.size() <= 128
      and Text.toIter(e.message_id).all(func c = (c >= 'a' and c <= 'z') or (c >= 'A' and c <= 'Z')
        or (c >= '0' and c <= '9') or c == '-' or c == '_')
      and (if (e.version >= 3) e.ciphertext.size() <= 16_428 and accountEpoch(e) != null
        else (e.version == 1 or e.version == 2) and e.ciphertext.size() > 36 and e.ciphertext.size() <= 16_420
          and Iter.toArray(e.ciphertext.values().take(8)) == Text.encodeUtf8("IC GCMv2").toArray())
  };
  public func accountEpoch(e : Envelope) : ?Nat64 {
    switch (e.version) {
      case 3 Audience.messageEpoch(e.ciphertext);
      case 4 Audience.signInEpoch(e.ciphertext);
      case _ null;
    }
  };

  public func matches(r : Receipt, sender : Principal, e : Envelope) : Bool {
    r.sender == sender and r.envelope == e
  };
}
