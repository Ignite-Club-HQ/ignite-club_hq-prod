import Array "mo:core/Array";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Types "types";

// Per-member DM history cutoffs. Deleting for yourself never changes the
// conversation, its messages, or the other participant's view.
module {
  public type Deletion = { conversation_id : Text; user : Principal; deleted_at_ms : Nat64 };
  public type Result<T> = { #Ok : T; #Err : Text };
  public let MAX_PER_USER = 256;

  public func cutoff(deletions : [Deletion], caller : Principal, conversation_id : Text) : ?Nat64 {
    switch (deletions.find(func d = d.conversation_id == conversation_id and d.user == caller)) {
      case (?d) ?d.deleted_at_ms;
      case null null;
    };
  };

  public func messageVisible(deletions : [Deletion], caller : Principal, message : Types.Message) : Bool {
    switch (cutoff(deletions, caller, message.conversation_id)) {
      case (?at) message.created_at_ms > at;
      case null true;
    };
  };

  public func conversationVisible(deletions : [Deletion], caller : Principal, conversation : Types.Conversation, messages : [Types.Message]) : Bool {
    cutoff(deletions, caller, conversation.id) == null or messages.any(func m = m.conversation_id == conversation.id and messageVisible(deletions, caller, m))
  };

  public func mark(deletions : [Deletion], caller : Principal, conversation : Types.Conversation, now : Nat64) : Result<[Deletion]> {
    if (caller.isAnonymous() or conversation.club_id != "dm" or conversation.team_id != null or
      conversation.participants.size() != 2 or conversation.participants[0] == conversation.participants[1] or
      not conversation.participants.any(func p = p == caller)) return #Err("Exact participant-only DM required");
    let existing = cutoff(deletions, caller, conversation.id) != null;
    if (not existing and deletions.filter(func d = d.user == caller).size() >= MAX_PER_USER)
      return #Err("Deleted conversation limit reached; contact support");
    #Ok(deletions.filter(func d = not (d.conversation_id == conversation.id and d.user == caller))
      .concat([{ conversation_id = conversation.id; user = caller; deleted_at_ms = now }]))
  };

  public func canDeleteEveryone(caller : Principal, conversation : Types.Conversation, appAdmin : Bool) : Bool {
    appAdmin and not caller.isAnonymous() and conversation.club_id == "dm" and conversation.team_id == null and
    conversation.participants.size() == 2 and conversation.participants[0] != conversation.participants[1] and
    conversation.participants.any(func p = p == caller)
  };
};
