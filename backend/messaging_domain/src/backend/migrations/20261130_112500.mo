import Principal "mo:core/Principal";
import Nat64 "mo:core/Nat64";
module {
  public func migration(_ : {}) : {
    var direct_conversation_deletions : [{ conversation_id : Text; user : Principal; deleted_at_ms : Nat64 }]
  } {
    { var direct_conversation_deletions = [] }
  }
}
