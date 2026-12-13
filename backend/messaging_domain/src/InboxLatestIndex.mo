import List "mo:core/List";
import Map "mo:core/Map";
import Text "mo:core/Text";
import Types "types";

module {
  public type Thread = { var latest : Types.Message; positions : List.List<Nat> };
  public type Index = Map.Map<Text, Thread>;

  public func remember(index : Index, position : Nat, message : Types.Message) {
    switch (index.get(message.conversation_id)) {
      case (?thread) {
        List.add(thread.positions, position);
        // Transfer pages can arrive out of sequence.
        if (thread.latest.sequence <= message.sequence) thread.latest := message;
      };
      case null {
        let positions = List.empty<Nat>();
        List.add(positions, position);
        index.add(message.conversation_id, { var latest = message; positions });
      };
    }
  };

  public func build(messages : [Types.Message]) : Index {
    let index = Map.empty<Text, Thread>();
    var position = 0;
    for (message in messages.values()) {
      remember(index, position, message);
      position += 1;
    };
    index
  };
}
