import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PocketIc, PocketIcServer } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory as clubIdl } from "../lab/bindings/club_domain/declarations/club_domain.did.js";
import { idlFactory as pointsIdl } from "../lab/bindings/club_points_domain/declarations/club_points_domain.did.js";
import { idlFactory as eventsIdl } from "../lab/bindings/events_domain/declarations/events_domain.did.js";
import { idlFactory as mediaIdl } from "../lab/bindings/media_metadata/declarations/media_metadata.did.js";
import { idlFactory as queueIdl } from "../lab/bindings/notification_queue/declarations/notification_queue.did.js";

const services = {
  club_domain: clubIdl, club_points_domain: pointsIdl, events_domain: eventsIdl, notification_queue: queueIdl, media_metadata: mediaIdl,
};
type Service = keyof typeof services;
const run = Boolean(process.env.IGNITE_REWARDS_REPLICA_DIR && process.env.POCKET_IC_BIN);
const person = (id: number) => Principal.fromUint8Array(Uint8Array.of(id, 2));
const governor = person(1), admin = person(2), parent = person(3), member = person(4), staff = person(5);
const club = "reward-club", foreignClub = "foreign-club";
const user = (p: Principal) => ({ User: p.toText() });
const ok = (result: any) => {
  expect(result, JSON.stringify(result, (_, value) => typeof value === "bigint" ? String(value) : value)).toHaveProperty("Ok");
  return result.Ok;
};

describe.skipIf(!run)("real ICP rewards integrity", () => {
  let server: PocketIcServer;
  let pic: PocketIc;
  const ids = new Map<Service, Principal>();
  const actor = (service: Service, caller: Principal) => {
    const client = pic.createActor<any>(services[service], ids.get(service)!);
    client.setPrincipal(caller);
    return client;
  };
  const points = (caller = admin) => actor("club_points_domain", caller);
  const notices = async (recipient: Principal) =>
    ok(await actor("notification_queue", recipient).list_inbox(recipient.toText(), [club], 100));
  const settle = async (duration = 61_000) => {
    await pic.advanceTime(duration);
    await pic.tick(24);
  };
  const award = (personId: Principal, amount: number, source: string) =>
    points().award_points_once(club, user(personId), "admin_award", source, amount, "Award", [source], []);
  const history = async (caller: Principal, subject = user(caller)) =>
    ok(await points(caller).read_account_list_points_history(club, [subject], 0n, 100n)).items;

  beforeAll(async () => {
    server = await PocketIcServer.start();
    pic = await PocketIc.create(server.getUrl());
    for (const service of Object.keys(services) as Service[]) {
      ids.set(service, await pic.createCanister({ sender: governor, controllers: [governor] }));
    }
    for (const [service, id] of ids) {
      const variables = service === "club_points_domain"
        ? { IGNITE_REWARDS_EVENTS_CANISTER: ids.get("events_domain")!.toText(), IGNITE_REWARDS_QUEUE_CANISTER: ids.get("notification_queue")!.toText(), IGNITE_REWARDS_MEDIA_CANISTER: ids.get("media_metadata")!.toText() }
        : { IGNITE_REWARDS_POINTS_CANISTER: ids.get("club_points_domain")!.toText() };
      await pic.updateCanisterSettings({
        canisterId: id, sender: governor,
        environmentVariables: Object.entries(variables).map(([name, value]) => ({ name, value })),
      });
      await pic.installCode({ canisterId: id, sender: governor,
        wasm: `${process.env.IGNITE_REWARDS_REPLICA_DIR}/ignite-reward-${service}.wasm`,
        arg: IDL.encode([IDL.Principal], [governor]) });
    }
    const clubs = actor("club_domain", governor);
    for (const service of ["club_points_domain", "events_domain", "notification_queue"] as const) {
      ok(await actor(service, governor).set_club_domain_canister(ids.get("club_domain")!));
    }
    ok(await clubs.set_events_domain_canister(ids.get("events_domain")!));
    ok(await clubs.set_notification_queue_canister(ids.get("notification_queue")!));
    ok(await clubs.set_gallery_media_authority(ids.get("media_metadata")!));
    ok(await actor("media_metadata", governor).set_gallery_authorities(ids.get("club_domain")!, governor));
    for (const id of [club, foreignClub]) {
      ok(await clubs.create_club(id, id, id, [], []));
      ok(await clubs.add_role_grant(admin, id, "club_admin", []));
    }
    const config = ok(await clubs.export_acl());
    ok(await clubs.replace_acl(config.acl_version + 1n, { ...config.acl, clubs: [club, foreignClub] }));
    for (const p of [parent, member]) ok(await clubs.add_role_grant(p, club, "member", []));
    ok(await clubs.save_club_subscription({
      club_id: club, plan: "pro", is_pro: true, is_pro_football: false, is_trial: false,
      admin_pro_override: false, admin_pro_football_override: false, team_limit: [],
      activated_at_ms: [], expires_at_ms: [], cancelled_at_ms: [], trial_ends_at_ms: [],
    }));
  }, 90_000);

  afterAll(async () => {
    await pic?.tearDown();
    await server?.stop();
  }, 60_000);

  it("serializes concurrent canonical awards and rejects null or mismatched sources", async () => {
    const requests = await Promise.all([award(parent, 5, "same-source"), award(parent, 5, "same-source")]);
    expect(ok(requests[0]).id).toBe(ok(requests[1]).id);
    for (const source of [[], ["different"]]) {
      expect(await points().award_points_once(club, user(parent), "admin_award", "same-source", 5, "Award", source, []))
        .toHaveProperty("Err");
    }
    expect((await history(parent)).filter((row: any) => row.source_id[0] === "same-source")).toHaveLength(1);
    expect(await points().award_points_once(foreignClub, user(parent), "admin_award", "same-source", 5, "Award", ["same-source"], []))
      .toHaveProperty("Err");
  });

  it("scopes reward IDs and debit retries to the guardian and reward", async () => {
    const create = (name: string) => points().create_reward(club, name, [], 3, false, "standard", [], false, [], []);
    const first = ok(await create("First"));
    const second = ok(await create("Second"));
    ok(await points().delete_reward(first.id));
    const third = ok(await create("Third"));
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    const child = ok(await actor("club_domain", admin).create_child_for_parent_in_club(club, parent));
    const subject = { Child: child.id };
    ok(await points().award_points_once(club, subject, "admin_award", "child-test", 6, "Award", ["child-test"], []));
    const claim = (requester: Principal, rewardId = second.id) => points(requester).redeem_reward(club, subject, rewardId, ["child-request"]);
    expect(await claim(member)).toHaveProperty("Err");
    const receipts = await Promise.all([claim(parent), claim(parent)]);
    expect(ok(receipts[0]).id).toBe(ok(receipts[1]).id);
    expect(await claim(parent, third.id)).toHaveProperty("Err");
    const redemptions = ok(await points(parent).read_account_list_redemptions(club, [subject]));
    expect(redemptions).toHaveLength(1);
    ok(await points(parent).fulfill_redemption(redemptions[0].id));
    expect(await points(member).fulfill_redemption(redemptions[0].id)).toHaveProperty("Err");
  });

  it("rejects club-wide administration by a team coach, even with a populated role mirror", async () => {
    const clubs = actor("club_domain", governor);
    const team = {
      id: "reward-team", club_id: club, name: "Team", is_active: true, archived: false, is_shell: false,
      playhq_auto_create_events: false, age_group: [], deleted_at_ms: [], description: [], division: [],
      folder_id: [], gender: [], logo_url: [], playhq_competition_id: [], playhq_team_id: [],
      shell_claim_token: [], shell_claimed_at_ms: [], shell_claimed_by: [], shell_contact_email: [],
      shell_contact_name: [], shell_invited_by: [], team_type: [],
    };
    ok(await clubs.save_team(team));
    ok(await clubs.add_role_grant(staff, club, "coach", [team.id]));
    ok(await points(staff).refresh_club_roles(club));
    expect(await points(staff).create_reward(club, "Denied", [], 3, false, "standard", [], false, [], [])).toHaveProperty("Err");
    expect(await points(staff).award_points(club, user(member), "admin_award", "manual", 4, "Denied", [], [], []))
      .toHaveProperty("Err");
  });

  it("revokes club-wide ledger and redemption reads while a team grant remains", async () => {
    const clubs = actor("club_domain", governor);
    ok(await clubs.add_role_grant(staff, club, "club_admin", []));
    ok(await points(staff).read_account_list_redemptions(club, []));
    ok(await points(staff).read_account_list_points_history(club, [], 0n, 100n));
    ok(await clubs.remove_role_grant(staff, club, "club_admin", []));
    expect(await points(staff).read_account_list_redemptions(club, [])).toHaveProperty("Err");
    expect(await points(staff).read_account_list_points_history(club, [], 0n, 100n)).toHaveProperty("Err");
    expect(await points(staff).read_account_get_user_points(club, member.toText())).toHaveProperty("Err");
  });

  it("denies forged notices regardless of recipient, club or browser privilege", async () => {
    const queue = actor("notification_queue", admin);
    const kinds = ["points_awarded", "early_rsvp_points", "duty_points", "attendance_points", "streak_bonus",
      "streak_progress", "leaderboard_update", "reward_claimed", "reward_redeemed", "reward_unlocked", "reward_proximity", "player_of_match"];
    for (const [index, kind] of kinds.entries()) {
      expect(await queue.enqueue(`forged-${index}`, parent.toText(), club, kind, "Forged", `key-${index}`)).toHaveProperty("Err");
      expect(await queue.fan_out([member.toText()], foreignClub, kind, "Forged", `fan-${index}`, [])).toHaveProperty("Err");
    }
    expect(await queue.record_reward_notice("missing")).toHaveProperty("Err");
    expect(await actor("events_domain", admin).read_reward_event(club, "forged")).toEqual([]);
    expect(await points().record_event_reward(club, "made-up", member, user(member), "duty_points", [])).toHaveProperty("Err");
  });

  it("only awards a completed duty after the 24-hour delay and deduplicates a recompletion", async () => {
    const events = actor("events_domain", admin);
    const now = BigInt(await pic.getTime());
    const event = ok(await events.create_event(club, [], "Game", "Match", "game", [], [], [], [], now + 600_000n,
      now + 3_600_000n, [], false, [], []));
    ok(await events.set_duty(event.id, member.toText(), "Scoring"));
    ok(await events.complete_duty(event.id, member.toText()));
    await settle(86_400_000);
    expect((await history(member)).some((h: any) => h.source_type === "duty_points")).toBe(false);
    await settle(3_600_000);
    await settle();
    ok(await events.uncomplete_duty(event.id, member.toText()));
    ok(await events.complete_duty(event.id, member.toText()));
    await settle();
    const entries = (await history(member)).filter((entry: any) => entry.source_type === "duty_points");
    expect(entries.map((entry: any) => [entry.source_id[0], entry.amount])).toEqual([[event.id, 10]]);
  });

  it("awards a real early RSVP and queues only genuine rank improvements", async () => {
    const events = actor("events_domain", admin);
    const now = BigInt(await pic.getTime());
    const event = ok(await events.create_event(club, [], "Next game", "Match", "game", [], [], [], [], now + 345_600_000n,
      now + 346_200_000n, [], false, [], []));
    const attendee = actor("events_domain", member);
    ok(await attendee.set_rsvp(event.id, member.toText(), "going", ""));
    ok(await attendee.set_rsvp(event.id, member.toText(), "going", ""));
    await settle();
    await settle();
    expect((await history(member)).filter((h: any) => h.source_type === "early_rsvp").map((h: any) => h.amount)).toEqual([5]);

    ok(await award(parent, 1, "same-rank"));
    await settle();
    expect((await notices(parent)).filter((n: any) => n.kind === "leaderboard_update")).toHaveLength(0);
    ok(await award(parent, 40, "improves-rank"));
    ok(await award(parent, 40, "improves-rank"));
    ok(await award(parent, 1, "maintains-rank"));
    await settle();
    const alerts = (await notices(parent)).filter((n: any) => n.kind === "leaderboard_update");
    expect(alerts.map((n: any) => n.body)).toEqual(["🏆 You're now #1 on the leaderboard! Keep going!"]);
    const self = ok(await points(member).read_account_get_leaderboard(club, { User: null }, "all", 1n));
    expect(self.find((r: any) => r.subject_id === member.toText()).rank).toBe(2n);
    ok(await points(parent).set_leaderboard_opt_out(true));
    const ranked = ok(await points(member).read_account_get_leaderboard(club, { User: null }, "all", 50n));
    expect(ranked.some((r: any) => r.subject_id === parent.toText())).toBe(false);
  });

  it("does not write an unread reward inbox record for an opted-out member", async () => {
    const queue = actor("notification_queue", member);
    const preferences = await queue.get_preferences(member.toText());
    ok(await queue.upsert_preferences(member.toText(), { ...preferences, rewards_enabled: false }));
    const before = (await notices(member)).length;
    ok(await award(member, 100, "preferences-test"));
    await settle();
    expect((await notices(member)).length).toBe(before);
  });
  it("queues a gallery comment reaction once, only for its actual author", async () => {
    const ownerMedia = actor("media_metadata", admin);
    const authorMedia = actor("media_metadata", parent);
    const memberMedia = actor("media_metadata", member);
    const outsiderMedia = actor("media_metadata", person(99));
    const queue = actor("notification_queue", member);
    const parentQueue = actor("notification_queue", parent);
    const asset = ok(await ownerMedia.register_asset(club, "photo", "image/png", "fixture",
      "clubs/reward-club/gallery/photo.png", "private", BigInt(await pic.getTime()) + 600_000n));
    const comment = ok(await authorMedia.add_comment_reply(asset.id, "Private commentary", []));
    expect(await outsiderMedia.set_comment_reaction(comment.id, ["like"])).toHaveProperty("Err");
    expect(await outsiderMedia.list_comment_reactions(comment.id)).toHaveProperty("Err");
    expect(await queue.enqueue("spoof-reaction", parent.toText(), club, "comment_reaction", "Forged", "spoof-reaction"))
      .toHaveProperty("Err");
    ok(await authorMedia.set_comment_reaction(comment.id, ["clap"]));
    ok(await memberMedia.set_comment_reaction(comment.id, ["like"]));
    ok(await memberMedia.set_comment_reaction(comment.id, ["fire"]));
    ok(await memberMedia.set_comment_reaction(comment.id, []));
    ok(await memberMedia.set_comment_reaction(comment.id, ["like"]));
    const rows = ok(await memberMedia.list_comment_reactions(comment.id));
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.user.toText() === member.toText()).kind).toBe("like");
    const alerts = (await notices(parent)).filter((n: any) => n.kind === "comment_reaction");
    expect(alerts.map((n: any) => [n.related_id[0], n.body])).toEqual([[asset.id, "Someone reacted to your gallery comment."]]);
    expect((await notices(admin)).filter((n: any) => n.kind === "comment_reaction")).toEqual([]);

    const prefs = await parentQueue.get_preferences(parent.toText());
    ok(await parentQueue.upsert_preferences(parent.toText(), { ...prefs, media_enabled: false }));
    const muted = ok(await authorMedia.add_comment_reply(asset.id, "Muted", []));
    ok(await memberMedia.set_comment_reaction(muted.id, ["like"]));
    expect((await notices(parent)).filter((n: any) => n.kind === "comment_reaction")).toHaveLength(1);
  });

  it("queues progress and a bonus from a member's saved activity across three days", async () => {
    const participant = person(98);
    ok(await actor("club_domain", governor).add_role_grant(participant, club, "member", []));
    const author = actor("media_metadata", participant);
    const owner = actor("media_metadata", admin);
    const stamp = BigInt(await pic.getTime());
    expect(await points(participant).record_engagement(club, participant, { PhotoComment: null }, "asset", "forged", stamp))
      .toHaveProperty("Err");
    const photo = ok(await owner.register_asset(club, "photo", "image/png", "fixture", "clubs/reward-club/gallery/streak.png",
      "private", stamp + 7n * 86_400_000n));
    const count = async (kind: string) => (await notices(participant)).filter((n: any) => n.kind === kind).length;
    const originalProgress = await count("streak_progress");
    const originalBonus = await count("streak_bonus");
    for (const day of [1, 2, 3]) {
      ok(await author.add_comment_reply(photo.id, "Engagement activity", []));
      ok(await author.add_comment_reply(photo.id, "Same photo on the same day", []));
      await settle();
      if (day < 3) await settle(86_400_000);
    }
    expect(await count("streak_progress")).toBe(originalProgress + 1);
    expect(await count("streak_bonus")).toBe(originalBonus + 1);
    const earnings = (await history(participant)).filter((entry: any) => entry.source_type === "photo_comment");
    expect(earnings.map((entry: any) => entry.amount)).toEqual([1, 1, 1]);
  });

});
