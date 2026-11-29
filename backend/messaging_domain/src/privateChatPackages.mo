import Blob "mo:core/Blob";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Nat64 "mo:core/Nat64";
import Iter "mo:core/Iter";
import Devices "privateChatDevices";
import Cipher "privateChatCiphertext";

// Public MLS packages only, immutably reserved by conversation + owner.
// Each conversation gets fresh HPKE material; device signing keys stay local.
module {
  public type Offer = { owner : Principal; device_id : Text; signing_key : Blob;
    registry_revision : Nat64; key_package : Blob; key_package_digest : Blob };
  public type Registry = Map.Map<Text, Offer>;
  public let MAX_OFFERS = 256;
  public func key(id : Text, owner : Principal) : Text { id # ":" # owner.toText() };
  public func current(devices : Devices.Registry, offer : Offer) : Bool {
    Cipher.current(devices, { owner = offer.owner; device_id = offer.device_id;
      signing_key = offer.signing_key; registry_revision = offer.registry_revision })
  };
  public func publish(registry : Registry, devices : Devices.Registry, caller : Principal,
    id : Text, offer : Offer, digest : Blob) : Devices.Result<Offer> {
    if (caller.isAnonymous() or caller != offer.owner or not Devices.validId(id) or
      offer.key_package.size() == 0 or offer.key_package.size() > 16_384 or
      digest.size() != 32 or digest != offer.key_package_digest or not current(devices, offer))
      return #Err("Current owner-bound public package required");
    let slot = key(id, caller);
    switch (registry.get(slot)) {
      case (?old) { if (old == offer) return #Ok(old); return #Err("Conversation package already bound") };
      case null {};
    };
    if (registry.size() >= MAX_OFFERS) return #Err("DEV package capacity reached");
    if (registry.values().any(func old = old.owner == caller and old.key_package_digest == digest))
      return #Err("Key package already reserved to another conversation");
    registry.add(slot, offer); #Ok(offer)
  };
  public func matches(registry : Registry, devices : Devices.Registry, id : Text, member : Cipher.Member) : Bool {
    switch (registry.get(key(id, member.owner))) {
      case null false;
      case (?offer) current(devices, offer) and offer.device_id == member.device_id and
        offer.signing_key == member.signing_key and offer.registry_revision == member.registry_revision;
    }
  };
}