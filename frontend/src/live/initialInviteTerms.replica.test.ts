import { PocketIc, PocketIcServer } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { idlFactory as identityIdl, type _SERVICE as Identity } from "../lab/bindings/identity_access/declarations/identity_access.did.js";
import { idlFactory as clubIdl, type _SERVICE as Club } from "../lab/bindings/club_domain/declarations/club_domain.did.js";
import { idlFactory as miniLeagueIdl, type _SERVICE as MiniLeague } from "../lab/bindings/mini_league_domain/declarations/mini_league_domain.did.js";

const directory = process.env.IGNITE_INITIAL_INVITE_REPLICA_DIR;
const governor = Principal.fromUint8Array(Uint8Array.from([8, 41, 2]));
const returning = Principal.fromUint8Array(Uint8Array.from([9, 41, 2]));
const adult = Principal.fromUint8Array(Uint8Array.from([10, 41, 2]));
const guardian = Principal.fromUint8Array(Uint8Array.from([11, 41, 2]));
const leagueMember = Principal.fromUint8Array(Uint8Array.from([12, 41, 2]));
const teamMember = Principal.fromUint8Array(Uint8Array.from([13, 41, 2]));
const clubId = "invitation-terms-test-club";
const approved = 20261221;
const rehearsal = { name: "IGNITE_ACCOUNT_GROUP_LOCAL_REHEARSAL", value: "1" };

function ok<T>(result: { Ok: T } | { Err: string }): T {
  if ("Err" in result) throw new Error(result.Err);
  return result.Ok;
}

describe.skipIf(!directory)("first-time invitation receipts on disposable ICP canisters", () => {
  let server: PocketIcServer;
  let pic: PocketIc;
  let identityId: Principal;
  let clubCanister: Principal;
  let miniLeagueCanister: Principal;
  const terms = (principal: Principal) => {
    const actor = pic.createActor<Identity>(identityIdl, identityId);
    actor.setPrincipal(principal);
    return actor;
  };
  const club = (principal: Principal) => {
    const actor = pic.createActor<Club>(clubIdl, clubCanister);
    actor.setPrincipal(principal);
    return actor;
  };
  const league = (principal: Principal) => {
    const actor = pic.createActor<MiniLeague>(miniLeagueIdl, miniLeagueCanister);
    actor.setPrincipal(principal);
    return actor;
  };

  beforeAll(async () => {
    server = await PocketIcServer.start();
    pic = await PocketIc.create(server.getUrl());
    identityId = await pic.createCanister({ sender: governor, controllers: [governor] });
    clubCanister = await pic.createCanister({ sender: governor, controllers: [governor] });
    miniLeagueCanister = await pic.createCanister({ sender: governor, controllers: [governor] });
    await pic.updateCanisterSettings({ canisterId: identityId, sender: governor, environmentVariables: [rehearsal] });
    await pic.installCode({
      canisterId: identityId, sender: governor, wasm: `${directory}/identity_access.wasm`,
      arg: IDL.encode([IDL.Record({ governor: IDL.Principal })], [{ governor }]),
    });
    for (const principal of [governor, returning]) ok(await terms(principal).register_account());
    for (const [service, canisterId] of [["club_domain", clubCanister], ["mini_league_domain", miniLeagueCanister]] as const) {
      await pic.updateCanisterSettings({
        canisterId, sender: governor,
        environmentVariables: [rehearsal, { name: "IGNITE_ACCOUNT_SERVICE_IDENTITY", value: identityId.toText() }],
      });
      await pic.installCode({
        canisterId, sender: governor, wasm: `${directory}/${service}.wasm`,
        arg: IDL.encode([IDL.Principal], [governor]),
      });
    }
    ok(await terms(governor).set_service_authorities([clubCanister, miniLeagueCanister]));
    ok(await terms(governor).set_club_authorities([clubCanister]));
    await pic.updateCanisterSettings({
      canisterId: identityId, sender: governor,
      environmentVariables: [rehearsal, { name: "IGNITE_INITIAL_INVITE_TERMS_REHEARSAL", value: "1" }],
    });
    for (const principal of [adult, guardian, leagueMember, teamMember]) ok(await terms(principal).register_account());
    const owner = club(governor);
    ok(await owner.set_identity_access_canister(identityId));
    ok(await owner.register_club(clubId, "Synthetic test club", clubId, [], [], "AU"));
    const snapshot = ok(await owner.export_acl());
    ok(await owner.replace_acl(snapshot.acl_version + 1n, { ...snapshot.acl, clubs: [clubId] }));
    ok(await club(guardian).sync_my_linked_account());
    ok(await league(governor).set_club_domain_canister(clubCanister));
  }, 90_000);

  afterAll(async () => {
    await pic?.tearDown();
    await server?.stop();
  }, 30_000);

  it("continues to admit a returning account with no recorded receipt", async () => {
    ok(await terms(returning).register_account());
    expect(ok(await terms(returning).my_terms_acceptance())).toEqual([]);
    expect(ok(await terms(returning).my_initial_invite_terms_version())).toEqual([]);
    const invitation = ok(await club(governor).create_pending_invite("club", clubId, [], [], "returning@example.invalid", ["member"])).invite;
    expect(ok(await club(returning).accept_pending_invite(invitation.id)).status).toBe("accepted");
    expect(ok(await terms(returning).my_terms_acceptance())).toEqual([]);
  }, 60_000);

  it("leaves a new adult invitation pending until the approved receipt belongs to that account", async () => {
    const actor = terms(adult);
    const clubActor = club(adult);
    const invitation = ok(await club(governor).create_pending_invite("club", clubId, [], [], "adult@example.invalid", ["member"])).invite;
    expect(ok(await actor.my_initial_invite_terms_version())).toEqual([approved]);
    expect(await actor.read_initial_invite_terms_version(guardian)).toHaveProperty("Err");
    await expect(clubActor.accept_pending_invite(invitation.id)).rejects.toThrow(/Accept the current Terms/);
    expect(await clubActor.read_account_list_user_club_roles(adult, clubId)).toEqual([]);
    expect(await actor.set_terms_acceptance(20261113)).toHaveProperty("Err");
    expect(await actor.set_terms_acceptance(20261222)).toHaveProperty("Err");
    expect(ok(await actor.my_terms_acceptance())).toEqual([]);
    expect(ok(await actor.set_terms_acceptance(approved)).terms_version).toBe(approved);
    expect(ok(await clubActor.accept_pending_invite(invitation.id)).status).toBe("accepted");
    expect(await clubActor.read_account_list_user_club_roles(adult, clubId)).toEqual([["member", []]]);
    expect(ok(await actor.my_initial_invite_terms_version())).toEqual([]);
  }, 60_000);

  it("preserves guardian privacy until the separate guardian's receipt is recorded", async () => {
    const owner = club(governor);
    const child = ok(await owner.create_child_for_parent_in_club(clubId, governor));
    const invitation = ok(await owner.create_pending_invite("guardian", clubId, [], [child.id], "guardian@example.invalid", ["parent"])).invite;
    const clubActor = club(guardian);
    await expect(clubActor.accept_pending_invite(invitation.id)).rejects.toThrow(/Accept the current Terms/);
    expect(ok(await clubActor.read_account_list_children())).toEqual([]);
    ok(await terms(guardian).set_terms_acceptance(approved));
    expect(ok(await clubActor.accept_pending_invite(invitation.id)).status).toBe("accepted");
    expect(ok(await clubActor.read_account_list_children()).map(record => record.id)).toEqual([child.id]);
  }, 60_000);

  it("enforces the same receipt on a team invite and a shareable team link", async () => {
    const owner = club(governor);
    const team = ok(await owner.save_team({
      id: "receipt-test-team", name: "Synthetic test team", club_id: clubId,
      is_shell: false, is_active: true, archived: false, playhq_auto_create_events: false,
      playhq_team_id: [], division: [], description: [], team_type: [], logo_url: [],
      shell_invited_by: [], shell_contact_name: [], shell_claim_token: [], gender: [],
      shell_claimed_at_ms: [], playhq_competition_id: [], folder_id: [], shell_contact_email: [],
      shell_claimed_by: [], age_group: [], deleted_at_ms: [],
    }));
    const invitation = ok(await owner.create_team_invite(clubId, team.id, "team@example.invalid", "player"));
    const link = ok(await owner.create_team_invite_link(clubId, team.id, "player"));
    const actor = club(teamMember);
    await expect(actor.accept_team_invite(invitation.id)).rejects.toThrow(/Accept the current Terms/);
    await expect(actor.accept_team_invite_link(link.token)).rejects.toThrow(/Accept the current Terms/);
    expect(await actor.read_account_list_user_club_roles(teamMember, clubId)).toEqual([]);
    ok(await terms(teamMember).set_terms_acceptance(approved));
    expect(ok(await actor.accept_team_invite(invitation.id)).accepted_by[0]?.toText()).toBe(teamMember.toText());
    expect(ok(await actor.accept_team_invite_link(link.token)).team_id).toBe(team.id);
  }, 60_000);

  it("requires the same first-time receipt for an independent mini-league invite", async () => {
    const owner = league(governor);
    const created = ok(await owner.create_mini_league(clubId, "Synthetic test league", [], [], 5, 3, 15, [], false));
    const invite = ok(await owner.create_invite(created.id, [], ["Synthetic player"]));
    const playerLink = ok(await owner.create_mini_league_join_link(created.id, "player"));
    const adminLink = ok(await owner.create_mini_league_join_link(created.id, "admin"));
    const actor = league(leagueMember);
    await expect(actor.claim_invite(invite.token, "Synthetic player")).rejects.toThrow(/Accept the current Terms/);
    await expect(actor.join_mini_league_by_token(playerLink.token, "Synthetic player")).rejects.toThrow(/Accept the current Terms/);
    await expect(actor.claim_admin_join_link(adminLink.token)).rejects.toThrow(/Accept the current Terms/);
    ok(await terms(leagueMember).set_terms_acceptance(approved));
    expect(ok(await actor.claim_invite(invite.token, "Synthetic player")).mini_league_id).toBe(created.id);
    expect(ok(await actor.claim_admin_join_link(adminLink.token)).mini_league_id).toBe(created.id);
  }, 60_000);
});
