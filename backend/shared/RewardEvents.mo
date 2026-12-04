import Principal "mo:core/Principal";
import Text "mo:core/Text";
module {
  public type Subject = { #User : Text; #Child : Text };
  public type Engagement = { #Chat; #PhotoUpload; #PhotoComment };
  public type Notice = { id : Text; club : Text; recipient : Principal; kind : Text; body : Text };
  public type Access = {
    member : Bool;
    guardian : Bool;
    guardian_recipient : ?Principal;
    subject_member : Bool;
    team_member : Bool;
    team_active : Bool;
    roles : [(Text, ?Text)];
    premium : Bool;
  };
  public func rewardKind(kind : Text) : Bool {
    Text.startsWith(kind, #text "reward") or Text.startsWith(kind, #text "streak") or
    Text.startsWith(kind, #text "points_") or kind == "early_rsvp_points" or kind == "attendance_points" or
    kind == "duty_points" or kind == "leaderboard_update"
  };
  public func privilegedKind(kind : Text) : Bool {
    rewardKind(kind) or kind == "player_of_match"
  };
  public func receiptKind(kind : Text) : Bool {
    switch (kind) {
      case ("reward_redeemed" or "reward_claimed" or "points_awarded" or "early_rsvp_points" or
        "duty_points" or "attendance_points" or "player_of_match" or "streak_bonus" or "streak_progress" or "leaderboard_update" or "reward_unlocked") true;
      case (_) false;
    }
  };
}
