import Policy "../src/lib/homeBannerPolicy";

assert Policy.valid(false, null);
assert not Policy.valid(true, null);
assert Policy.valid(true, ?"https://example.test/photo.jpg");
assert Policy.valid(false, ?"https://example.test/photo.jpg");
assert not Policy.valid(true, ?"javascript:alert(1)");
assert not Policy.valid(true, ?"http://example.test/photo.jpg");