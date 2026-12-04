module {
  type CommentReaction = { comment_id : Text; asset_id : Text; user : Principal; kind : Text };
  public func migration(_ : {}) : { var commentReactions : [CommentReaction] } {
    { var commentReactions = [] }
  }
}
