import Names "../src/AppAdminNames";

persistent actor {
  public query func run() : async Bool {
    assert Names.field() == "app_admin_display_name";
    assert Names.piiId(1) == "appadminnames:1";
    assert Names.scheme(1) == "vetkey-app-admin-names-v1:1";
    assert Names.isCurrent(Names.scheme(7), 7);
    assert not Names.isCurrent(Names.scheme(6), 7);
    assert not Names.isCurrent("vetkey-club-names-v1:7", 7);
    assert Names.invalidatedByOriginal(Names.field());
    assert not Names.invalidatedByOriginal("club_display_name:club-1");
    assert not Names.invalidatedByOriginal("display_name");
    assert Names.rotate(4, 4) == ?5;
    assert Names.rotate(3, 4) == null;
    true
  };
};
