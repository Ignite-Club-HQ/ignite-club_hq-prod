import Principal "mo:core/Principal";
import Text "mo:core/Text";
module {
  public func context() : Blob { Text.encodeUtf8("ignite-dm-vetkeys-v1") };
  // Bind to the authoritative messaging shard, not a client-selected club.
  // Callers must separately verify the shard and exact DM membership.
  public func input(authority : Principal, conversation : Text) : ?Blob {
    if (authority.isAnonymous() or conversation == "" or conversation.size() > 128 or
        Text.contains(conversation, #char '\u{1F}')) return null;
    ?Text.encodeUtf8(Principal.toText(authority) # "\u{1F}" # conversation)
  };
}
