import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const events = readFileSync(new URL("../backend/events_domain/src/main.mo", import.meta.url), "utf8");
const messages = readFileSync(new URL("../backend/messaging_domain/src/main.mo", import.meta.url), "utf8");
const club = readFileSync(new URL("../backend/club_domain/src/main.mo", import.meta.url), "utf8");

const body = (source, name) => {
  const start = source.indexOf(`func ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const end = source.indexOf("  public ", start + 1);
  return source.slice(start, end === -1 ? start + 6000 : end);
};

test("ordinary parent event list consults live club authority and retains team scope", () => {
  const fresh = body(events, "freshMemberRolesForList");
  const audience = body(events, "canViewListedEvent");
  for (const phrase of ["read_event_member_roles_if_current", "removalReceiver.denied(subject)", "isFenced(club)"]) {
    assert.ok(fresh.includes(phrase), `missing event guard: ${phrase}`);
  }
  const authority = body(club, "read_event_member_roles_if_current");
  for (const phrase of ["eventsDomainCanister", "caller != eventsService", "await admitAccount(user)", "not isMember(user, club_id)", "let aliases = membershipAliases(user)", "aliases.any(func p = p == grant.user)", "grant.club == ?club_id", "roleEffective(grant.club, grant.team)", "nameCleanup.locked()", "removalReceiver.denied(user)"]) {
    assert.ok(authority.includes(phrase), 'missing trusted event role proof: ' + phrase);
  }
  assert.equal((authority.match(/await admitAccount\(user\)/g)||[]).length,1,
    'one identity-service admission per live event-role proof');
  assert.match(authority, /aliases\.any\(func p = isChildGuardian\(p, child\)\)/);
  assert.match(authority, /if \(teamInClub\(team, club_id\)\) familyTeams\.add/);
  assert.match(authority, /\("guardian", \?team\)/);
  assert.doesNotMatch(authority, /\bacl\s*:=/);
  for (const phrase of ['role == "parent"', 'role == "player"', "teamInEventScope(current, team)",
    "OqlEvents.roleCanViewTeamEvent(role, team, eventTeam)", "current.revision == event.revision"]) {
    assert.ok(audience.includes(phrase), `missing audience restriction: ${phrase}`);
  }
  for (const method of ["read_account_list_events", "read_account_list_events_multi"]) {
    const b = body(events, method);
    assert.ok(b.includes("canViewListedEvent(caller, event, freshRoles, ?teamVerified)"), `${method} must use verified event audience`);
    assert.ok(b.includes("memberRoleCache"), `${method} must cache role lookups by club`);
    assert.ok(b.includes("teamStatus"), `${method} must cache live-team checks within the request`);
  }
});

test("protected group discovery excludes invite-only groups from ordinary browsing", () => {
  for (const method of ["read_account_list_groups_by_club", "read_account_list_groups_by_team"]) {
    const b = body(messages, method);
    assert.ok(b.includes("requireChatClubMember(caller"), `${method} must verify original member`);
    const entered = b.indexOf("removalReceiver.enter(caller)");
    const admitted = b.indexOf("await admitAccount(caller)");
    assert.ok(entered >= 0 && admitted > entered, `${method} must acquire removal fence before account admission`);
    assert.ok(b.includes("meta.members.any") || b.includes("m.members.any"), `${method} must restrict private group audience`);
    assert.ok(b.includes("removalReceiver.denied(caller)"), `${method} must check removal after awaits`);
    assert.ok(b.includes("c.participants.any"), `${method} must restrict canonical chats`);
  }
  const club = body(messages, "read_account_list_groups_by_club");
  assert.ok(club.includes('joinPolicyOf(m.conversation_id).join_policy != "invite_only"'));
  const team = body(messages, "read_account_list_groups_by_team");
  assert.ok(!team.includes('joinPolicyOf(meta.conversation_id).join_policy != "invite_only"'), "team private groups stay member-only");
});

test("original chat membership remains enforced; no ad hoc role grants", () => {
  assert.ok(messages.includes("await* requireChatClubMember(caller, club_id)"));
  const chat = body(messages, "read_account_list_groups_by_club");
  assert.ok(!chat.includes("add_role_grant"));
  assert.ok(!chat.includes("grant_role"));
});
