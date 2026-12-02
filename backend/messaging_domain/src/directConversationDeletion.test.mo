import D "directConversationDeletion";
import Principal "mo:core/Principal";
import Types "types";
import Runtime "mo:core/Runtime";

persistent actor {
  transient let alice = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
  transient let bob = Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai");
  transient let carol = Principal.fromText("2ibo7-dia");
  transient let conversation : Types.Conversation = { id = "dm-1"; club_id = "dm"; team_id = null; participants = [alice, bob]; next_sequence = 3 };
  transient let oldMessage : Types.Message = { conversation_id = "dm-1"; id = "m-1"; sender = bob; body = "old"; sequence = 1; idempotency_key = "k-1"; edited_at_ms = null; attachment = null; created_at_ms = 100; reply_to_id = null };
  transient let newMessage : Types.Message = { oldMessage with id = "m-2"; sequence = 2; idempotency_key = "k-2"; created_at_ms = 201; body = "new" };
  transient let marked = switch (D.mark([], alice, conversation, 200)) { case (#Ok(v)) v; case (#Err(e)) Runtime.trap(e) };
  assert D.cutoff(marked, alice, "dm-1") == ?200;
  assert D.cutoff(marked, bob, "dm-1") == null;
  assert not D.messageVisible(marked, alice, oldMessage);
  assert D.messageVisible(marked, alice, newMessage);
  assert D.messageVisible(marked, bob, oldMessage);
  assert not D.conversationVisible(marked, alice, conversation, [oldMessage]);
  assert D.conversationVisible(marked, alice, conversation, [oldMessage, newMessage]);
  assert D.conversationVisible(marked, bob, conversation, [oldMessage]);
  assert marked.size() == 1 and conversation.participants == [alice, bob];
  switch (D.mark(marked, alice, conversation, 300)) {
    case (#Ok(v)) { assert v.size() == 1 and D.cutoff(v, alice, "dm-1") == ?300 };
    case (#Err(e)) Runtime.trap(e);
  };
  switch (D.mark([], carol, conversation, 200)) { case (#Err(_)) {}; case (#Ok(_)) assert false };
  assert not D.canDeleteEveryone(alice, conversation, false);
  assert not D.canDeleteEveryone(carol, conversation, true);
  assert D.canDeleteEveryone(alice, conversation, true);
};
