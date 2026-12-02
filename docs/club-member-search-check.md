# Club member search check

Rule: searching a club's existing members must match their saved names, and ordinary membership must not hide someone eligible for the selected role.

## Code-read inventory

- `AddClubAdminSheet`: previously searched stored opaque identity references and removed everyone with a club-wide grant. Now reads exact-club roster names, includes ordinary members and shows already-assigned roles without allowing a duplicate selection. Empty and failed searches are distinct.
- `membership.searchLiveInvitableProfiles`: released club-name targets now use bounded roster/name reads rather than plaintext directory search. Rehearsal and legacy plaintext paths retain their existing selection; no failure fallback.
- `useAddTeamMemberSearch`: ordinary team search already uses club roster/name reads. Bulk first/second-parent and individual second-parent searches use the corrected shared helper.
- `AddMiniLeagueMemberSheet`, `AddSecondParentDialog`: existing-parent searches use the corrected shared helper; their exact-child/league eligibility checks remain unchanged.
- `CompetitionAdminsCard`, `CompetitionOfficialsCard`: organizer-club searches use the corrected shared helper; existing competition-assignment filters remain unchanged.
- `identityAccessClient.searchLiveProfiles`: delegates club-scoped lookup to the same corrected helper.
- `ClubMembersSection`: filters the displayed saved names and assigned role/team text locally; follows the rule.
- `TeamMembersSection`: filters assigned roles on an already-loaded team roster; no name directory call.
- `StartDMDialog`, `AddGroupMembersDialog`: club candidates unlock saved club names before local matching; no affected plaintext directory search.
- `CreateGroupDialog`: delegates member selection to the existing member picker; no separate name-directory query.
- Email `search_invitable_profiles`: recovered SQL source uses caller-scoped profile names with ILIKE, not encrypted references. No SQL, policies or email lookup behavior changed. Live database definition was not inspected.
- ICP `identity_access.search_profiles`: code confirms substring matching against stored `display_name`, so opaque encrypted references cannot match human names. No backend contract or existing records changed; released club searches no longer call this method.
- App-wide `ManageUsersPage` / `AdminDmAttachmentsPage` search and child-guardian-only full search are separate authorization scopes, not club roster searches; not changed or claimed verified here.
- No background job sends or searches club member names for this picker. Email invitation delivery is downstream of selection and unchanged.

## Verification boundaries

Focused search, role eligibility, authorization/cancellation, shared routing and actual invitation-sheet selection tests exercise fixtures. Signed-in DEV Internet Identity sessions are unavailable; these tests do not establish live account acceptance or authorize PROD changes. No real invitations or role grants were sent.
Results: 74 focused checks passed in each backend mode. Chromium rendered the actual invitation sheet at 411×770 and 1280×1800, found and selected the existing parent fixture, and removed the email-invite fields after selection; no runtime errors. Screenshots remain under `/tmp/browser/club-member-search/`.
