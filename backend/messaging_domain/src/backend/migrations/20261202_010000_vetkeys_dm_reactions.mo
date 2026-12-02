import Map "mo:core/Map";
import Reactions "../../VetKeysDmReactions";

module {
  public func migration(_ : {}) : { var vetkeys_dm_reactions : Map.Map<Text, Reactions.Thread> } {
    { var vetkeys_dm_reactions = Map.empty<Text, Reactions.Thread>() }
  }
}
