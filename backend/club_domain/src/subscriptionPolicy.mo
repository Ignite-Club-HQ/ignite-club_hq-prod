import Nat32 "mo:core/Nat32";
import Text "mo:core/Text";
import Nat64 "mo:core/Nat64";
import Types "types";
module {
  // New verified purchases use distinct plan identifiers; existing saved
  // starter/standard/unlimited rows retain their legacy terms.
  public func versionedPlan(plan : Text) : Bool {
    plan == "usd_v2_small" or plan == "usd_v2_growing" or plan == "usd_v2_starter" or plan == "usd_v2_standard"
  };
  public func paid(s : Types.ClubSubscription, now : Nat64) : Bool {
    s.admin_pro_override or s.admin_pro_football_override or
    ((s.is_pro or s.is_pro_football) and (switch (s.expires_at_ms) { case null true; case (?expires) expires > now }))
  };
  public func premium(sub : ?Types.ClubSubscription, now : Nat64) : Bool {
    switch (sub) { case null false; case (?s) paid(s, now) or (s.is_trial and (switch (s.trial_ends_at_ms) { case (?end) end > now; case null false })) }
  };
  public func mediaBase(sub : ?Types.ClubSubscription, now : Nat64) : Nat {
    if (not premium(sub, now)) return 262_144_000;
    // Existing bands have no pricing-version field on-chain. Keep their
    // prior allowance until verified versioned fulfillment can distinguish
    // a new purchase from a legacy promo/entitlement.
    switch (sub) { case (?s) { if (s.plan == "unlimited" or s.plan == "starter" or s.plan == "standard") 5_368_709_120 else 3_221_225_472 }; case null 262_144_000 }
  };
  public let freeTeamLimit : Nat = 5;

  public func teamOnlyPlan(plan : Text) : Bool {
    plan == "team" or plan == "usd_v2_team" or plan.startsWith(#text "team_") or plan.startsWith(#text "usd_v2_team_")
  };

  public func limit(sub : ?Types.ClubSubscription, now : Nat64) : Nat {
    switch (sub) {
      case null freeTeamLimit;
      case (?s) {
        let trial = s.is_trial and (switch (s.trial_ends_at_ms) { case (?expires) expires > now; case null false });
        if (not s.admin_pro_override and not s.admin_pro_football_override and teamOnlyPlan(s.plan)) return freeTeamLimit;
        if (not paid(s, now) and not trial) return freeTeamLimit;
        if (versionedPlan(s.plan)) {
          let purchased = switch (s.team_limit) { case (?n) n.toNat(); case null 0 };
          if (s.plan == "usd_v2_small") return 3;
          if (s.plan == "usd_v2_growing") return 5;
          if (s.plan == "usd_v2_starter") return 10;
          // Only the protected verified fulfillment writer can set purchased
          // seats; a missing value never grants the twenty-first team.
          if (trial and not paid(s, now)) return 20;
          return if (purchased > 20) purchased else 20
        };
        if (paid(s, now) and s.plan == "unlimited" and s.team_limit == null) return 100_000; // Existing platform-authorized Unlimited grants.
        let count = switch (s.team_limit) { case (?n) n.toNat(); case null 20 };
        if (count == 0) return 20;
        if (trial and not paid(s, now) and count > 20) 20 else count
      }
    }
  };
}
