import Rollout "../src/lib/advertisingRollout";

let android = "\"android-au\"";
let both = "\"android-ios-au\"";
let stopped = ?"false";

assert Rollout.read(Rollout.scopeKey, null) == "false";
assert Rollout.read(Rollout.scopeKey, ?android) == android;
assert Rollout.next(Rollout.scopeKey, both, ?android) == ?both;
assert Rollout.read(Rollout.scopeKey, ?both) == both;
assert Rollout.read(Rollout.storageKey, ?both) == android;
assert Rollout.read(Rollout.legacyKey, ?both) == "false";
assert Rollout.next(Rollout.storageKey, android, ?both) == ?both;
assert Rollout.next(Rollout.scopeKey, android, ?both) == ?android;
assert Rollout.next(Rollout.scopeKey, android, stopped) == null;
assert Rollout.next(Rollout.scopeKey, both, stopped) == null;
assert Rollout.next(Rollout.storageKey, both, ?android) == null;
assert Rollout.next(Rollout.legacyKey, android, stopped) == null;
for (key in [Rollout.legacyKey, Rollout.storageKey, Rollout.scopeKey].values()) {
  assert Rollout.next(key, "false", ?both) == stopped;
  assert Rollout.next(key, "true", ?both) == null;
};
