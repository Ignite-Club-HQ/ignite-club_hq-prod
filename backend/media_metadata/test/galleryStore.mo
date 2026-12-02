persistent actor class GalleryStore(owner : Principal) {
  public shared func read_vault_blob_evidence(user : Principal, path : Text) : async {
    #Ok : { owner : Principal; size : Nat; content_hash : Text };
    #Err : Text;
  } {
    if (user != owner or path != "clubs/club-a/vault/gallery-private") return #Err("Unknown test upload");
    #Ok({ owner; size = 5; content_hash = "private-hash" })
  };
}
