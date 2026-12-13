import Map "mo:core/Map";
import Text "mo:core/Text";
import Types "types";

module {
  public type Index = Map.Map<Text, Types.Message>;

  // Transfer pages can arrive out of sequence. Pick by sequence and use
  // the last stored entry for a tie, like the backwards history read.
  public func remember(index : Index, message : Types.Message) {
    switch (index.get(message.conversation_id)) {
      case (?current) {
        if (current.sequence <= message.sequence) index.add(message.conversation_id, message)
      };
      case null index.add(message.conversation_id, message);
    }
  };

  public func build(messages : [Types.Message]) : Index {
    let index = Map.empty<Text, Types.Message>();
    for (message in messages.values()) remember(index, message);
    index
  };
}
