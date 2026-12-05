import Principal "mo:core/Principal";
import Nat16 "mo:core/Nat16";
import Preview "../NativeChatPreview";

// Disposable fixture only. Calls the queue from the configured chat authority.
persistent actor NativeChatPreviewRelay {
  public shared func read_native_push_access(_who : Principal, scope : Text) : async Bool {
    scope == "preview-fixture"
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
}
