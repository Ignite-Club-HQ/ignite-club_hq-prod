import Blob "mo:core/Blob";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Nat64 "mo:core/Nat64";
import Iter "mo:core/Iter";
import Array "mo:core/Array";
import Devices "privateChatDevices";
import Cipher "privateChatCiphertext";

// Public MLS packages only, immutably reserved by conversation + owner.
// Each conversation gets fresh HPKE material; device signing keys stay local.
module {
  public type Offer = { owner : Principal; device_id : Text; signing_key : Blob;
    registry_revision : Nat64; key_package : Blob; key_package_digest : Blob };
  public type Registry = Map.Map<Text, Offer>;
  public let MAX_OFFERS = 4096;
  public type Spares = Map.Map<Principal, [Offer]>;
  public type Claims = Map.Map<Text, Nat64>;
  public let MAX_SPARES = 4;
  public let MAX_SPARE_OWNERS = 4096;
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
  // Spare packages let a sender start a DM while the recipient's app is closed.
  // Publishing a spare is the owner's advance consent to be added to one new
  // DM; each spare is claimed once, by a participant, into one empty DM slot.
  public func freshSpares(spares : Spares, devices : Devices.Registry, owner : Principal) : [Offer] {
    (spares.get(owner) ?? []).filter(func o = current(devices, o))
  };
  public func publishSpares(spares : Spares, registry : Registry, devices : Devices.Registry, caller : Principal,
    offers : [Offer], digest : Blob -> Blob) : Devices.Result<Nat> {
    if (caller.isAnonymous() or offers.size() == 0 or offers.size() > MAX_SPARES) return #Err("Bounded spare packages required");
    var kept = freshSpares(spares, devices, caller);
    for (offer in offers.values()) {
      if (offer.owner != caller or offer.key_package.size() == 0 or offer.key_package.size() > 16_384 or
        digest(offer.key_package) != offer.key_package_digest or not current(devices, offer))
        return #Err("Current owner-bound public package required");
      if (kept.any(func o = o.key_package_digest == offer.key_package_digest) or
        registry.values().any(func o = o.owner == caller and o.key_package_digest == offer.key_package_digest))
        return #Err("Key package already reserved");
    };
    for (offer in offers.values()) { if (kept.size() < MAX_SPARES) kept := kept.concat([offer]) };
    if (spares.get(caller) == null and spares.size() >= MAX_SPARE_OWNERS) return #Err("Spare package capacity reached");
    spares.add(caller, kept); #Ok(kept.size())
  };
  public func claim(spares : Spares, claims : Claims, registry : Registry, devices : Devices.Registry,
    id : Text, owner : Principal, nowMs : Nat64) : Devices.Result<Offer> {
    let slot = key(id, owner);
    switch (registry.get(slot)) { case (?existing) return #Ok(existing); case null {} };
    if (registry.size() >= MAX_OFFERS) return #Err("Package capacity reached");
    let fresh = freshSpares(spares, devices, owner);
    if (fresh.size() == 0) { ignore spares.remove(owner); return #Err("No spare package available") };
    let chosen = fresh[0];
    spares.add(owner, fresh.sliceToArray(1, fresh.size()));
    registry.add(slot, chosen); claims.add(slot, nowMs); #Ok(chosen)
  };
  public func claimed(claims : Claims, id : Text, owner : Principal) : Bool { claims.get(key(id, owner)) != null };
}
