module {
  type Receipt = { recipient : Principal; version : Text; acknowledged_at_ms : Nat64 };
  type Notice = { kind : Text; id : Text; club_id : Text; team_id : ?Text; receipt : ?Receipt };

  public func migration(_ : {}) : { var nzPrivacyNotices : [Notice] } {
    { var nzPrivacyNotices = [] }
  }
}
