import Text "mo:core/Text";
import Iter "mo:core/Iter";

module {
  public type Target = { recipient : Text; public_key : Text; auth_secret : Text };
  public type Sealed = { recipient : Text; public_key : Text; payload : Text };
  public type Delivery = { binding : Text; payload : Text };

  public let capability = "native-preview-v1:";
  public let pitchCapability = "native-preview-v2:";
  public let maxTargets = 64;

  public func base64url(value : Text, min : Nat, max : Nat) : Bool {
    value.size() >= min and value.size() <= max and value.chars().all(func c =
      (c >= '0' and c <= '9') or (c >= 'A' and c <= 'Z') or (c >= 'a' and c <= 'z') or c == '-' or c == '_')
  };

  public func target(user : Text, platform : Text, key : ?Text, auth : ?Text) : ?Target {
    if (platform != "android" and platform != "ios") return null;
    let ?public_key = key else return null;
    let ?secret = auth else return null;
    let auth_secret = Text.stripStart(secret, #text pitchCapability) ??
      (Text.stripStart(secret, #text capability) ?? return null);
    if (not base64url(public_key, 87, 87) or not base64url(auth_secret, 22, 22)) return null;
    ?{ recipient = user; public_key; auth_secret }
  };

  public func pitchTarget(user : Text, platform : Text, key : ?Text, auth : ?Text) : ?Target {
    let secret = auth ?? return null;
    if (not secret.startsWith(#text pitchCapability)) return null;
    target(user, platform, key, auth)
  };

  public func valid(preview : Sealed) : Bool {
    preview.recipient.size() <= 80 and base64url(preview.public_key, 87, 87) and base64url(preview.payload, 136, 1600)
  };
};
