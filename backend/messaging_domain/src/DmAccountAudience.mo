import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Nat64 "mo:core/Nat64";
import Nat8 "mo:core/Nat8";
import Iter "mo:core/Iter";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Nat "mo:core/Nat";

module {
  public type Recipient = { principal : Principal; account : Text; generation : Nat64 };
  public type Wrap = { recipient : Recipient; ciphertext : Blob };
  public type Epoch = { epoch : Nat64; wrapped : [Wrap] };
  public type Thread = { var current : Nat64; epochs : Map.Map<Nat64, Epoch> };
  public type Plan = { previous : Nat64; current : ?Nat64; recipients : [Recipient] };
  public type PersonalWrap = { epoch : Nat64; account : Text; generation : Nat64; ciphertext : Blob };

  public func empty() : Thread { { var current = 0; epochs = Map.empty<Nat64, Epoch>() } };

  public func matches(epoch : Epoch, recipients : [Recipient]) : Bool {
    recipients.size() == 2 and epoch.wrapped.size() == 2 and
      recipients[0] == epoch.wrapped[0].recipient and recipients[1] == epoch.wrapped[1].recipient
  };

  public func plan(thread : ?Thread, recipients : [Recipient]) : Plan {
    let ?state = thread else return { previous = 0; current = null; recipients };
    let current = switch (state.epochs.get(state.current)) {
      case (?entry) { if (matches(entry, recipients)) ?entry.epoch else null };
      case null null;
    };
    { previous = state.current; current; recipients }
  };

  // SDK IBE's encrypted size for the 32-byte audience binding and 32-byte key.
  public func publish(thread : Thread, previous : Nat64, recipients : [Recipient], wrapped : [Wrap]) : ?Epoch {
    if (recipients.size() != 2 or wrapped.size() != 2 or recipients[0].account == recipients[1].account or
        wrapped[0].recipient != recipients[0] or wrapped[1].recipient != recipients[1] or
        wrapped[0].ciphertext.size() != 200 or wrapped[1].ciphertext.size() != 200) return null;
    switch (thread.epochs.get(thread.current)) {
      case (?existing) { if (matches(existing, recipients)) return ?existing };
      case null {};
    };
    if (thread.current != previous or previous == 18_446_744_073_709_551_615) return null;
    let epoch = { epoch = previous + 1; wrapped };
    thread.current := epoch.epoch;
    thread.epochs.add(epoch.epoch, epoch);
    ?epoch
  };

  public func personal(epoch : Epoch, participant : Principal, account : Text) : ?PersonalWrap {
    let ?entry = epoch.wrapped.find(func row = row.recipient.principal == participant and row.recipient.account == account) else return null;
    ?{ epoch = epoch.epoch; account; generation = entry.recipient.generation; ciphertext = entry.ciphertext }
  };

  public func messageEpoch(ciphertext : Blob) : ?Nat64 = readEpoch(ciphertext, "IG DMEv1");
  public func signInEpoch(ciphertext : Blob) : ?Nat64 = readEpoch(ciphertext, "IG DMEv2");

  func readEpoch(ciphertext : Blob, tag : Text) : ?Nat64 {
    if (ciphertext.size() < 44 or Iter.toArray(ciphertext.values().take(8)) != Text.encodeUtf8(tag).toArray()) return null;
    var epoch : Nat64 = 0;
    for (byte in ciphertext.values().drop(8).take(8)) {
      epoch := (epoch << 8) | Nat.toNat64(Nat8.toNat(byte));
    };
    if (epoch == 0) null else ?epoch
  };
}
