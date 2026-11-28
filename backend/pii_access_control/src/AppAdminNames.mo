import Nat "mo:core/Nat";

/// Dedicated app-admin encrypted-name scope. This is deliberately not a club
/// or a browser-supplied audience: each PII canister derives its own current
/// generation key, while the identity service still checks current app_admin.
module {
  public func field() : Text { "app_admin_display_name" };
  public func piiId(generation : Nat) : Text { "appadminnames:" # Nat.toText(generation) };
  public func scheme(generation : Nat) : Text { "vetkey-app-admin-names-v1:" # Nat.toText(generation) };
  public func isCurrent(masterKeyId : Text, generation : Nat) : Bool { masterKeyId == scheme(generation) };
  public func invalidatedByOriginal(fieldId : Text) : Bool { fieldId == field() };
  public func rotate(expected : Nat, current : Nat) : ?Nat {
    if (expected == current) ?(current + 1) else null
  };
};
