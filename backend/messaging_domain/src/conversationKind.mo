import Types "types";
module {
  public func infer(conversation : Types.Conversation, metadata_kind : ?Text, broadcast_id : Text) : Text {
    if (conversation.id == broadcast_id) return "broadcast";
    switch (conversation.team_id) { case (?team) { if (conversation.id == team) return "team" }; case null {} };
    if (conversation.id == conversation.club_id and conversation.club_id != "dm") return "club";
    switch (metadata_kind) {
      case (?kind) kind;
      case null {
        switch (conversation.team_id) { case (?_) "team"; case null { if (conversation.club_id == "dm") "direct" else "group" } }
      };
    }
  };
}