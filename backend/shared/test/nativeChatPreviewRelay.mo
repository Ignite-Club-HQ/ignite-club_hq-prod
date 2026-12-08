import Principal "mo:core/Principal";
import Error "mo:core/Error";
import Array "mo:core/Array";
import Nat16 "mo:core/Nat16";
import Preview "../NativeChatPreview";
import Pitch "../PitchSubPush";

// Disposable fixture only. Calls the queue from the configured chat authority.
persistent actor NativeChatPreviewRelay {
  public shared func read_native_push_access(_who : Principal, scope : Text) : async Bool {
    scope == "preview-fixture"
  };

  var membershipAvailable = true;
  public shared func set_membership_available(available : Bool) : async () { membershipAvailable := available };

  public shared func read_pitch_notice_audience(subject : Principal, club : Text, board : Text, event_id : ?Text, users : [Text]) : async { #Ok : [Text]; #Err : Text } {
    if (not membershipAvailable) return #Err("Fixture membership temporarily unavailable");
    if (not fixturePitchMember(subject, club) or board != "pitch-fixture-team" or event_id != ?"pitch-fixture-match") return #Err("Pitch Board access required");
    #Ok(users.filter(func user = user == subject.toText()))
  };

  var membershipHeld = false;
  var releaseMembership = true;
  public shared func hold_membership() : async () { membershipHeld := false; releaseMembership := false };
  public query func membership_held() : async Bool { membershipHeld and not releaseMembership };
  public shared func release_membership() : async () { releaseMembership := true };
  public shared func pulse() : async () {};

  public shared func read_has_club_membership(subject : Principal, club : Text) : async Bool {
    if (not membershipAvailable) throw Error.reject("Fixture membership temporarily unavailable");
    if (not releaseMembership) {
      membershipHeld := true;
      while (not releaseMembership) { await NativeChatPreviewRelay.pulse() };
    };
    club == "preview-fixture" or fixturePitchMember(subject, club)
  };

  func fixturePitchMember(subject : Principal, club : Text) : Bool {
    club == "pitch-fixture-club" and subject == Principal.fromBlob("\02\01")
  };

  public shared func targets(queue : Principal, user : Text) : async [Preview.Target] {
    let nativeQueue : actor { list_native_chat_preview_targets : shared ([Text]) -> async [Preview.Target] } = actor(queue.toText());
    await nativeQueue.list_native_chat_preview_targets([user])
  };

  public shared func send(queue : Principal, key : Text, user : Text, preview : Preview.Sealed) : async { #Ok : Nat16; #Err : Text } {
    let nativeQueue : actor {
      record_chat_notify_batch_with_previews : shared (Text, Text, Text, Text, [Text], [Text], Text, [Preview.Sealed]) -> async { #Ok : Nat16; #Err : Text };
    } = actor(queue.toText());
    await nativeQueue.record_chat_notify_batch_with_previews(key, "preview-fixture", "fixture-author", "\u{1f}New message", [user], [],
      key, [preview])
  };
  var pitchMemberAllowed = true;

  public shared func set_pitch_preview_access(allowed : Bool) : async () {
    pitchMemberAllowed := allowed
  };

  public shared func read_pitch_sub_push_recipient(owner : Principal, scope : Pitch.Scope, user : Text) : async Bool {
    pitchMemberAllowed and (
      (scope.board == "team-test" and scope.club == "preview-fixture") or
      (scope.board == "pitch-fixture-team" and scope.event == ?"pitch-fixture-match" and
        fixturePitchMember(owner, scope.club) and owner.toText() == user)
    )
  };

  public shared func pitch_relay(queue : Principal, owner : Principal, scope : Pitch.Scope, users : [Text], request : Pitch.Request) : async Pitch.Result {
    let nativeQueue : actor { relay_pitch_sub_push : shared (Principal, Pitch.Scope, [Text], Pitch.Request) -> async Pitch.Result } =
      actor(queue.toText());
    await nativeQueue.relay_pitch_sub_push(owner, scope, users, request)
  };
}
