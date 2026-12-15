// Synthetic accounts and locally built canisters only.
import assert from "node:assert/strict";
import { PocketIc, PocketIcServer } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory as clubIdl } from "../src/lab/bindings/club_domain/declarations/club_domain.did.js";
import { idlFactory as chatIdl } from "../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import { bronzeClubSubscription } from "./replica-club-subscriptions.mjs";

const participant = id => Principal.fromUint8Array(Uint8Array.of(id, 7, 11));
const [owner, coach, member] = [1, 2, 3].map(participant);
const clubId = "managed-chat-replica";
const teamId = "managed-chat-team";
function ok(result) {
  assert.ok("Ok" in result, String(result.Err));
  return result.Ok;
}

for (const name of ["POCKET_IC_BIN", "CLUB_DOMAIN_WASM", "MESSAGING_DOMAIN_WASM"]) {
  assert.ok(process.env[name], name + " must identify a local artifact");
}

const server = await PocketIcServer.start({ binPath: process.env.POCKET_IC_BIN });
let pic;
try {
  pic = await PocketIc.create(server.getUrl());
  const install = async (idlFactory, wasm) => (await pic.setupCanister({
    idlFactory, wasm, sender: owner, controllers: [owner],
    arg: IDL.encode([IDL.Principal], [owner]),
  }));
  const club = await install(clubIdl, process.env.CLUB_DOMAIN_WASM);
  const chat = await install(chatIdl, process.env.MESSAGING_DOMAIN_WASM);
  club.actor.setPrincipal(owner);
  chat.actor.setPrincipal(owner);
  ok(await club.actor.create_club(clubId, "Managed chat club", clubId, [], []));
  ok(await club.actor.save_club_subscription(bronzeClubSubscription(clubId)));
  const team = { id: teamId, club_id: clubId, name: "Managed chat team", archived: false, is_active: true,
    is_shell: false, playhq_auto_create_events: false };
  for (const field of ["age_group", "deleted_at_ms", "description", "division", "folder_id", "gender",
    "logo_url", "playhq_competition_id", "playhq_team_id", "shell_claim_token", "shell_claimed_at_ms",
    "shell_claimed_by", "shell_contact_email", "shell_contact_name", "shell_invited_by", "team_type"]) team[field] = [];
  ok(await club.actor.save_team(team));
  // Existing grants predate the messaging wiring and have no corresponding conversation entries.
  ok(await club.actor.add_role_grant(coach, clubId, "coach", [teamId]));
  ok(await club.actor.add_role_grant(member, clubId, "basic_user", []));
  assert.deepEqual(await club.actor.read_managed_chat_membership(coach, clubId, [teamId]), []);
  ok(await club.actor.set_messaging_domain_canister(chat.canisterId));
  ok(await chat.actor.set_club_domain_canister(club.canisterId));
  ok(await chat.actor.ensure_conversation(clubId, [], [owner]));
  ok(await chat.actor.ensure_conversation(clubId, [teamId], [owner]));
  const staff = ok(await chat.actor.ensure_default_club_chat(clubId, "coaches", [], [[owner, "owner"]]));
  const inviteOnly = ok(await chat.actor.create_group_with_roles(clubId, [], "Coaches", "group", [[owner, "owner"]]));

  chat.actor.setPrincipal(coach);
  for (const id of [clubId, teamId]) {
    ok(await chat.actor.read_account_open_conversation(id, 25));
    assert.ok(ok(await chat.actor.get_group_metadata(id)).members.some(p => p.toText() === coach.toText()));
  }
  const [groups] = ok(await chat.actor.read_account_group_inbox(clubId, [true]));
  assert.deepEqual(groups.map(([group]) => group.conversation_id), [staff.conversation_id]);
  assert.ok(ok(await chat.actor.get_group_metadata(staff.conversation_id)).members.some(p => p.toText() === coach.toText()));
  assert.ok(!ok(await chat.actor.read_account_list_groups_by_clubs([clubId]))
    .some(group => group.conversation_id === inviteOnly.conversation_id));
  chat.actor.setPrincipal(member);
  try {
    const result = await chat.actor.read_account_open_conversation(teamId, 25);
    assert.ok("Err" in result);
  } catch (error) { assert.match(String(error), /team|access|forbidden/i); }

  ok(await club.actor.remove_role_grant(coach, clubId, "coach", [teamId]));
  chat.actor.setPrincipal(coach);
  try {
    const result = await chat.actor.read_account_open_conversation(teamId, 25);
    assert.ok("Err" in result);
  } catch (error) { assert.match(String(error), /team|access|forbidden/i); }
  console.log("Managed chat repair passed for club, team and bound staff rooms; private and revoked access stayed closed.");
} finally {
  await pic?.tearDown();
  await server.stop();
}
