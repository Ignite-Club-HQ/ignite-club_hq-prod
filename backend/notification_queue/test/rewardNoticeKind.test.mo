import RewardEvents "../../shared/RewardEvents";

for (kind in [
  "points_awarded", "early_rsvp_points", "attendance_points", "duty_points",
  "reward_claimed", "reward_redeemed", "reward_unlocked", "reward_proximity",
  "streak_bonus", "streak_progress", "leaderboard_update"
].values()) {
  assert RewardEvents.rewardKind(kind);
  assert RewardEvents.privilegedKind(kind);
};
assert RewardEvents.privilegedKind("player_of_match");
assert not RewardEvents.rewardKind("player_of_match");
assert not RewardEvents.rewardKind("event_reminder");
assert not RewardEvents.privilegedKind("message_chat");
assert not RewardEvents.receiptKind("reward_unsupported");
