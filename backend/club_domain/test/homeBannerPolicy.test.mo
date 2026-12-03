import Policy "../src/lib/homeBannerPolicy";

assert Policy.valid(false, null);
assert not Policy.valid(true, null);
assert Policy.valid(true, ?"https://example.test/photo.jpg");
assert Policy.valid(false, ?"https://example.test/photo.jpg");
assert not Policy.valid(true, ?"javascript:alert(1)");
assert not Policy.valid(true, ?"http://example.test/photo.jpg");
assert Policy.canManage([("club_admin", null)]);
assert not Policy.canManage([]);
assert not Policy.canManage([("app_admin", null)]);
assert not Policy.canManage([("player", null), ("parent", null), ("coach", ?"team"), ("team_admin", ?"team"), ("committee_member", null)]);
assert not Policy.canManage([("club_admin", ?"other-team")]);