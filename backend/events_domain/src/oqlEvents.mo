import Oql "../../shared/Oql";
import Types "types";
import Principal "mo:core/Principal";
import Array "mo:core/Array";
import Nat64 "mo:core/Nat64";

module {
  public let entity : Oql.Entity = { name = "events"; fields = [
    { name = "id"; kind = "text" }, { name = "club_id"; kind = "text" },
    { name = "team_id"; kind = "text" }, { name = "title"; kind = "text" },
    { name = "event_type"; kind = "text" }, { name = "location"; kind = "text" },
    { name = "starts_at_ms"; kind = "int" }, { name = "ends_at_ms"; kind = "int" },
    { name = "cancelled"; kind = "bool" }, { name = "opponent"; kind = "text" }
  ] };
  // The caller's club has already been verified. Only a club-wide admin
  // grant stands in for an exact team grant on a team event.
  public func roleCanViewTeamEvent(role : Text, grantedTeam : ?Text, eventTeam : Text) : Bool {
    grantedTeam == ?eventTeam or (role == "club_admin" and grantedTeam == null)
  };

  public func canView(caller : Principal, governor : Principal, roles : [Types.RoleGrant], event : Types.Event) : Bool {
    not caller.equal(Principal.anonymous()) and (
      governor.equal(caller) or event.creator.equal(caller) or
      roles.any(func(grant) =
        grant.user.equal(caller) and (
          grant.role == "app_admin" or (
            grant.club_id == event.club_id and (
              switch (event.team_id) {
                // Team events: that team's members, or club-wide club admins
                // (Supabase "Members can view events" parity).
                case (?team) roleCanViewTeamEvent(grant.role, grant.team_id, team);
                case null true;
              }
            )
          )
        ))
    )
  };
  public func row(event : Types.Event) : Oql.Row {
    [Oql.text("id", event.id), Oql.text("club_id", event.club_id),
     Oql.optional("team_id", event.team_id), Oql.text("title", event.title),
     Oql.text("event_type", event.event_type), Oql.optional("location", event.location),
     Oql.integer("starts_at_ms", Nat64.toNat(event.starts_at_ms)), Oql.integer("ends_at_ms", Nat64.toNat(event.ends_at_ms)),
     Oql.boolean("cancelled", event.cancelled), Oql.optional("opponent", event.opponent)]
  };
}
