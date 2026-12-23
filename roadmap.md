# Roadmap

## Light-mode readability deep audit — 16 December 2026
- [x] Audited light/dark semantic tokens, component colour usage, contrast, typography, borders and status treatments; prioritized token-level and component-level improvements with file evidence in docs/light-mode-readability-audit-2026-12-16.md.
- [x] Checked public sign-in/join screens and computed light/dark contrast in phone-sized Chromium; measured primary, destructive, status, body, muted-text and control-boundary pairs, and previewed candidate tokens without saving visual changes. Signed-in member screens require an unavailable user-managed backend session and were source-audited only.
- [x] Applied focused readability fixes without layout or behaviour changes: AA-tested light primary/destructive/status tokens, solid pressed colours, stronger input boundaries, contrast-derived club actions/foregrounds, high-contrast precedence, readable chat metadata, shared role badges, attendance/reward text, competition fields, message-action icons and semantic chart colours/tooltips. Raw club brand colours remain separate.
- [x] Added 13 reusable default/branded contrast checks; 65 email-mode and 64 secure-sign-in focused tests pass. Phone-sized Chromium /auth samples have zero normal-text failures in light or dark, and high-contrast tokens beat inline branding. Preview builds cleanly. No PROD release.
- [ ] Signed-in member-screen visual acceptance and physical iPhone/Android checks remain unavailable here; source-level member fixes and automated/browser public-screen checks do not replace that pass.

## Team join links for people without the app — 11 December 2026
- [x] Cause confirmed on the live site (read-only): signed-out visitors' /join/<token> lookups went only to secure sign-in, so email-club tokens were never checked. Every /join, /join/p and /j token now asks both sign-in systems anonymously; shape routing deleted. Email-club invitations opened under secure sign-in ask the person to continue with email instead of failing.
- [x] Invite screen shows club, team and role before sign-in with "Open in Ignite" and "Don't have the app? Download it" (store chosen from the phone); join routes no longer swap to the generic in-app-browser screen.
- [x] All shared addresses come from getPublicAppUrl(); source guard test blocks origin-built share links. Expired/used-up/removed links have dated plain messages; join-link card labels Expired and offers Create new link to admins.
- [x] Android app-link list gains /j/ and /i/ in both Codemagic workflows (takes effect in the next store build).
- [x] Checks: invite, link, guard and short-link tests pass in both backend modes; preview browser checks pass for mobile Chrome, WhatsApp, an expired DEV link and a DEV short link. Email sign-up already accepts a valid team join token (email_signup_invite_allowed + client check) — unchanged.
- [ ] iPhone app links: igniteclubhq.app serves no apple-app-site-association (returns the app page) and the iOS build has no Associated Domains setting. Waiting on Paul's Apple Team ID; enabling the capability changes iOS signing and needs his go-ahead.
- [ ] Inviter's name before sign-in: needs a small public lookup on the database; waiting on Paul's choice. Until then messages say "your team admin".
- [ ] Carrying the invite through a fresh install: only browser storage exists today, which the installed app cannot read; after installing, the person taps the link again. A true carry-over needs a store-referrer addition in a new app build — not built.
- [ ] Not released: needs merge to prod and new store builds (phones run their bundled copy, so localhost links from older builds persist until then). Real iPhone/Android checks, fresh-install sign-up at Basket Range and existing-user tap (tests e, f) are unverified here.

## DEV and PROD promotion reconciliation — 4 December 2026
- [x] PROD already includes the ICP rewards implementation and the iOS appearance/Firebase fixes. The signed iOS workflow uses the generated Xcode project. Signed build and device verification remain pending.
- [x] PROD applied the staff game RSVP rule through `20261204074000_staff_game_rsvp_points.sql`. It records withdrawals as signed entries and preserves existing RSVP triggers and points history. The original DEV-only migration stays on DEV.

## iOS shared status-bar appearance — 4 December 2026
- [x] Match native status-bar/WebView backgrounds to the resolved header token, including custom themes and viewer recovery; keep Android behaviour unchanged.
- [x] Persist WebView startup appearance and wire native iOS preparation into both Codemagic builds; hide the iOS 26 top scroll-edge effect and keep CSS as the only top-inset owner. Preserve Firebase callbacks in AppDelegate's own class.
- [x] Passed 28 appearance/navigation tests per backend mode, 12 native preparation checks and six browser colour checks during DEV validation. See docs/ios-status-bar-appearance-check-2026-12-04.md for evidence and limitations.
- [ ] Xcode compilation and physical-iPhone launch/resume/rotation/theme/push acceptance require the next approved Codemagic build and an owner test device; unavailable here. OS launch snapshot/launch storyboard colours are not certified by browser checks.

## ICP rewards and leaderboard deep audit — 4 December 2026
- [x] Traced points, rewards and leaderboards across ICP backend, frontend and notification delivery; verdict is partial, not fully working. Confirmed wrong-backend Home writes, broken once-only dedup, missing duty/attendance producers, dead-end reward taps and unauthorized browser-created reward notices.
- [x] Passed 152 focused tests per backend mode plus 55 ICP delivery tests; compiled both canisters and ran points role-mirror assertions. Current DEV deployments succeeded and both groups' points/queue services answered read-only health checks.
- [x] Recorded severity, evidence, functionality matrix, repair order and acceptance tests in docs/icp-rewards-leaderboard-audit-2026-12-04.md. No application code, live mutations or PROD changes.
- [ ] Signed-in end-to-end writes and physical reward push/tap acceptance remain unverified because this user-managed backend cannot mint a member session here and no test phone/provider delivery was used.

## Editable Club News posts — 4 December 2026
- [x] Offer Edit and Delete on the article page only to the post's own manager (a club admin for club news, the competition admin for competition news); both backends still enforce the write server-side.
- [x] Editing reuses the existing composer: it saves the same post in place, keeps its photos and files, sends the canister the post's own revision, and does not re-notify an audience that has already seen the post unless the author asks.
- [x] Deleting asks for confirmation, removes the post for everyone and returns to the previous screen.
- [x] 47 news, composer, filter and Home checks pass in both backend modes; product type check and preview build pass. Fixed a pre-existing filter bug that read the mini-league list before it existed.
- [ ] Signed-in edit/delete acceptance on a real post: unavailable because the user-managed backend cannot provide a member session here.

## Production structural-check repair — 3 December 2026
- [x] Reproduce run 47085503625 locally: the two new DEV-pinned Home banner migrations were absent from the complete release inventory.
- [x] Registered both exact source fingerprints as held, retained all existing production approvals, and passed 60 structural checks plus 29 source/publication-gate checks. The exact offline workflow inventory reports 66 originals, 20 candidates and 46 held. No PROD deployment or migration authorization.

## Club-admin-only cover photos — 3 December 2026
- [x] Restrict Home cover-photo controls to the selected club's assigned club admins; app-admin status alone does not qualify.
- [x] Enforce exact club-admin grants for banner saves and reserved cover uploads: DEV database policies applied/read back; ICP saves and upload/chunk/commit checks use current club roles, including before photo publication. Other photos and member viewing unchanged.
- [x] Validate Home regressions in both modes, backend role assertions and both actor/migration compilations; no PROD change.
- [ ] Confirm updated ICP services after automatic DEV publication and signed-in admin/non-admin upload acceptance; member sessions are unavailable here. DEV-pinned SQL remains excluded from unreviewed PROD promotion. Existing unrelated database security warnings remain untouched.

## Files access from detail pages — 3 December 2026
- [x] Clearly label existing scoped file actions as Club Files, Team Files and Competition Files on their respective pages; retain existing subscription and role checks, file storage and Home layout.
- [x] Existing club/team action tests pass in both modes (five per mode), scoped destinations confirmed and preview compilation passes; existing subscription/role access remains unchanged. PROD unchanged.
- [ ] Signed-in Club Files, Team Files and Competition Files navigation/readback: unavailable because the user-managed backend cannot provide a member session here.

## Optional Home club banner — 3 December 2026
- [x] Add admin-managed club banner photo and enabled setting, default off, through existing club/media authorization in both modes; additive DEV database table applied without club data writes.
- [x] Show the selected club's enabled, resolved banner behind the Home welcome; retain compact fallback and My Ignite; existing branding/header unchanged.
- [x] Validate 99 Home tests per mode, backend banner policy runtime, additive actor/migration compilation, 17-contract drift and four generated-contract checks; isolated phone/desktop light/dark rendering passes. PROD unchanged.
- [ ] Confirm the new ICP methods are installed by the DEV publication and complete signed-in upload/save/reload and physical-phone acceptance; no usable member session is available here. Details: docs/home-banner-validation.md. The applied DEV-pinned SQL must receive release review before any PROD promotion; no migration history edits are authorized.

## Approved bounded multi-device extension — 1 December 2026
- [ ] Wire exact signed additional-device approval and revocation into existing DEV settings; preserve replacement and native key custody.
- [ ] Extend existing device-bound packages and fresh MLS generation setup for at most six devices of the same two humans, with coordinated online linking and old-session preservation until ready.
- [ ] Preserve existing receipt arrays, all capacity limits, historical keys, deletion policy and legacy two-device clients; no held storage candidate reused.
- [ ] Run focused cryptography, migration, regression and browser checks; verify DEV-only deployment and document physical-device acceptance blockers. No PROD merge.

## Simplified DEV encryption assessment — 1 December 2026
- Combined multi-device/scalability implementation stopped at Paul's request. Unfinished candidate remains isolated in .lovable/held/dev-encryption-multidevice-candidate.patch; no receipt index, sealed history pagination, capacity change or further architecture work is approved.
- [x] Revalidate existing encryption, recovery, storage and deletion: 142 regressions per mode, eight compiled backend runtime modules, unchanged actor/migration chain, 13 Rust tests and 13 real-WASM groups each on desktop/phone emulation. Correct only the Rust test fixture's missing optional generation; application behavior unchanged.
- [x] Assess minimum approved-device enrollment and existing MLS/session extensions: recommend bounded six-device setup via existing generation renewal, with device-bound packages and canonical signed linking; no online commits or implementation until approval.
- [x] Assess modest capacity increases against existing array storage, 4 MiB state/recovery limits and per-canister bounds: technically feasible coordinated changes, but no measured safe new limit; keep all limits unchanged.
- [x] Record the simplified assessment and manual acceptance requirements in docs/encryption/dev-minimum-change-assessment-2026-12-01.md; candidate hash unchanged, PROD and native workflows untouched.
- [ ] Live authenticated and physical-device acceptance remains blocked on usable member sessions and owner test phones; automated checks cannot satisfy it.

## Current DEV validation — 1 December 2026
- [x] Confirm latest deployed encryption source b27312f54: DEV run 46605754999 backend/frontend successful; public website and exact reviewed WASM bytes read back. This request's type/test corrections await automatic main publication after save, not claimed deployed.
- [x] Complete application/tooling/configured strict TypeScript checks, all eight private-chat backend runtime modules, 166 regressions per mode and 35 release checks; fix stale package assertion and typing failures without weakening checks.
- [x] Audit simultaneous desktop/iOS/Android and native secure-store/Codemagic compatibility: one rostered device per participant; additive registry approval is not wired in frontend. Record minimum recommendations only, no architecture changes.
- [ ] Real two-account existing-DM recovery acceptance: blocked on unavailable member sessions; physical phone checks require owner devices.
- [x] Write final readiness evidence and manual DEV acceptance checklist in docs/dev-dm-encryption-final-check.md; PROD unchanged. Physical native keys and two live members remain owner acceptance blockers.

## Coordinated DEV DM encryption and deletion — 1 December 2026
- [x] Diagnose abandoned-challenge invalidation and same-segment admin alias checks; preserve PRs #1749–#1754. PR #1754 DEV workflow 46600117860 completed successfully for ee055af8e; no identifier/migration reimplementation.
- [x] Implement explicit owner-confirmed replacement, immutable device validity, same-conversation generation renewal, retained historical ciphertext/sealed keys, bounded retries and background recovery. Close legacy-generation transport and web-vault shape regressions.
- [x] Correct shared DM deletion authorization using the live global admin reader plus exact participant/fence checks; distinguish authority loss from actual role denial. No environment-specific exception or permission grants.
- [x] Run 142 private-chat tests in each mode, 31 deployment/contract/asset checks, messaging/club compilation and additive migration checks, renewal/deletion/alias/role policies, and 13 real-MLS/browser-storage checks on desktop and phone emulation. Evidence: docs/dev-dm-encryption-final-check.md.
- [x] Verify final encryption-source DEV publication: b27312f54 run 46605754999 source/backend/frontend all successful, website and fingerprinted encryption asset returned exact bytes; module hashes checked by upgrade job, no separate privileged readback. No PROD merge or mutation.
- [ ] Complete real two-account DEV acceptance (names, replacement/recovery, deletion, both groups, supported origins and physical phones): no usable Internet Identity member session/physical device is available; the sign-in helper refuses this user-managed backend. Offline cryptographic checks are not live acceptance.
- [x] Check option 1 for Paul's exact existing OpenCloud PROD login through protected action 46575285818 (2026-12-01): active unique account verified; identity, both insights services and both club services report app-admin true on both independent reads. No grants were needed or made; DEV, other accounts and deletion rules unchanged. Existing permission-policy tests: 6 passed. The reported deletion refusal is not explained by missing grants for this login; no delete was attempted.
- [x] Correct existing-member search in the club invitation sheet and shared ICP search callers: bounded authorized roster names, ordinary members remain selectable, exact-role duplicates visible but disabled, empty/error states and retry. 74 focused checks pass in each mode; actual-sheet Chromium phone/desktop search and selection pass with fixtures. No sent records, permissions, settings or real emails changed. Inventory: docs/club-member-search-check.md.
- [ ] Verify club invitation name search with existing signed-in DEV members; unavailable Internet Identity sessions block live acceptance.
- [x] Keep last confirmed encrypted DM previews while newer messages load: confirmed-only memory previews, coalesced background unlock, actual message dates separate from latest activity/order, loading indicator and no false empty-conversation invitation. Live/all/DM/offline placeholder paths preserve loading metadata; encrypted text stays off disk. 96 focused checks pass in each mode; actual-row Chromium phone/desktop transitions pass. Read inventory: docs/confirmed-inbox-preview-check.md.
- [ ] Verify confirmed-preview fallback with existing signed-in DEV members and a physical phone; unavailable Internet Identity sessions/device access block live acceptance.
- [x] Fix encrypted DM notification entry: normalize exact encrypted queue keys to actual message IDs, poll the rendered participant-decrypted history and refresh its encrypted session; supply exact first-paint targets for DM/broadcast/club-admin like team/club/group. Bell, inbox and native Messages handoff share the resolver, including mention/reply kinds. Default 48 and ICP 91 focused checks pass; isolated actual-scroller Chromium phone/desktop rendering passes. Code-read inventory: docs/encrypted-notification-entry-check.md. No sent records, permissions, settings, sender or PROD changes.
- [ ] Verify notification-to-encrypted-chat entry with existing signed-in DEV members and a physical phone; unavailable Internet Identity sessions/device access block live acceptance, not the isolated rendering checks.
- [x] Protect in-flight encrypted sends during explicit ICP logout: keep mounted chats, encryption workers and identity alive until all accepted sends settle; block additional sends during cleanup, and keep the account open with a plain warning on failed/uncertain delivery or a 30-second wait. No ciphertext replay, key persistence or email-mode changes. Delayed-send peer readback fixture, provider cleanup-order/failure tests and session regressions pass: 61 checks in each mode; scoped lint and preview compilation pass.
- [ ] Verify sending an encrypted message then immediately logging out with two existing DEV members on a phone; blocked on unavailable Internet Identity sessions and physical device access. Automated orchestration fixtures are not live delivery acceptance.
- [ ] Wire ICP invitation delivery to the existing PROD Resend sender without new DEV credentials/connections or changing other emails; activation held until existing PROD transport configuration can be verified and the code is proven outside PROD.
- [x] Diagnose ICP invitation delivery: anonymous live status reads confirm DEV base and g2 senders are unconfigured; no Resend credential is available. Preserve acknowledgement in team/club/guardian/bulk/season flows, show every sender refusal centrally, and remove the club screen's duplicate Supabase email/write path. Checked setup, existing-member secondary-parent and child-link callers; shared sender exposes their failures too. Existing sent records/settings/permissions untouched.
- [x] Keep DEV real-email delivery unconfigured per Paul's correction; Resend already exists in PROD. No connection was added, credentials copied, sender activated or emails sent; the rejected connection card changed nothing.
- [x] Correct team member presentation so assigned admin/staff roles take precedence over an existing player role; use the same precedence for player totals without changing any saved grants.
- [ ] Verify the reported user's saved team-admin grant and live roster display; blocked on unavailable signed-in Internet Identity sessions.
- [x] Calculate collapsed ICP member totals from the same complete caller-authorized roster as the expanded list, before profile/team enrichment; normalize duplicate account IDs and propagate denied reads rather than showing partial totals.
- [ ] Verify collapsed member totals with a signed-in DEV member; blocked on unavailable Internet Identity sessions.
- [x] Replace encrypted DM preview placeholders with the latest participant-decrypted message through existing sessions; keep unread frontiers untouched, bound hydration concurrency, hide legacy cached labels, and keep decrypted previews off disk.
- [ ] Verify latest encrypted previews in a signed-in DEV member inbox and physical phone; blocked on unavailable Internet Identity sessions and device access.
- [x] Align ICP in-app notice presentation with email mode: messages/mentions/replies/broadcasts use notices rather than sender-and-preview; role grants use assigned-role wording, generic membership is not a role; named event and join-result notices use email-style sentences. List/single readers preserve IDs, dates, read state and recipient-only name hydration. 84 default-mode and 79 ICP-mode focused checks pass; email delivery and native phone previews unchanged. Missing source facts (event changed fields/date, exact duty labels, gallery actor/reaction metadata) remain generic, never invented.
  - Checked by source: Notifications page, bell dropdown, notification repository, shared list/single reads, unread badge, missed-notification recovery, read/clear and gamification dedup; isolated native sender and foreground/tap adapters; legacy workers; queue/chat/event/club/gallery producers; email message, event, duty, media, role, news and reminder templates. Native message previews intentionally retain the same sender/chat-and-preview convention as email mode; legacy claim is disabled under native handover. No settled records, permissions, settings, jobs or deployments changed. Also corrected a missing await in the preceding club-roster change.
- [ ] Verify notification notice wording with an existing signed-in DEV Internet Identity member and physical phone; no usable member session/phone is available here. Full historical detail parity is blocked by facts not stored in the ICP notification payload.
- [x] Club member role badges: read all authorized club/team grants together; hide membership-only grants without inventing roles. Keep roster membership/counts and permissions unchanged. 20 focused checks pass; preview compilation passes. Live signed-in roster verification unavailable without an Internet Identity member session; no deployment or role changes.
- [x] Notification display order: unread group first, read group second, newest to oldest within each; sort after combined-source reads and before pagination. Full page, bell dropdown and frontend repository code checked; 31 focused ICP/email checks, helper lint and preview compilation pass. No stored dates/read flags, delivery jobs, permissions or settings changed; live signed-in acceptance unavailable without a member session.
- [x] Correct ordinary ICP unread mapping and recipient-only notification sender-name hydration. Rule: incoming messages must appear in the correct unread badge, and notifications must show an authorized saved name rather than a private-name identifier. 162 frontend checks across ICP/email and both Motoko category/name tests and compiler checks pass; no settled notification/message records, permissions, settings or PROD releases changed.
  - Code-read audit: ordinary/encrypted DMs, canonical club/team chats, staff/personal/competition groups and platform broadcasts; legacy/protected unread summaries and per-club/recent reads; Messages composition, group cache, mobile/desktop navigation, Home carousel/team preview, auth counts and visible read markers. Corrected direct/club/broadcast categories, competition cache coverage, ICP zero-placeholder navigation totals and direct-peer discovery.
  - Code-read audit: notification list/single reads, Notifications page, bell dropdown, auth counting, missed-alert recovery and read/clear helpers all share listLiveInbox; isolated native sender strips private identifiers and retains safe plaintext names. Historical truncated labels resolve through the exact authorized message sender without rewriting stored rows. Legacy worker cannot claim while native delivery owns the queue.
- [ ] Verify corrected ordinary/encrypted unread badges and named notifications with existing DEV member sessions and a physical phone; sessions/phone unavailable here. Private lock-screen names remain unavailable to the sender by design.
- [x] Encrypted DM unread/alerts: derive unread totals from deletion-filtered ciphertext metadata, acknowledge confirmed decrypted messages through the existing server read marker, and enqueue content-free native alerts only for newly accepted ciphertext (not setup or exact retries). 122 frontend checks, new Motoko unread/recipient/dedup assertions, messaging compiler, scoped lint and preview compilation pass; email mode untouched. Existing full ciphertext interpreter test did not finish within the bounded budget and was stopped.
- [ ] Verify encrypted unread and native alerts end-to-end on two existing DEV accounts after the messaging upgrade and app release; usable Internet Identity member sessions and physical phone are unavailable here. Local replica acceptance is also blocked by the host write-fault probe (writeBit=0). No PROD mutation performed.
- [x] Fix PROD regular-member “Unknown User”: regular club readers now use the original encrypted display name when its shared copy is absent, with the same exact club authorization and no other-field access; all chat surfaces share the pinned PROD gate, and older plaintext own-names convert through verified secure save after sign-in. Audited club roster, DM list/header, picker, participants, Home/team-member search, club/team/group authors, reactions and receipts. 181 focused tests, scoped lint, name-service compile, Candid drift and preview build pass. Live signed-in PROD acceptance remains pending after release.
- [x] Add DM deletion to rows and the existing chat menu: regular members delete only for themselves; a separately confirmed app-admin action deletes for everyone. Both backends enforce participant/admin authorization and per-member read cutoffs; secure sealed history, previews, outbox records, drafts and caches are cleaned. Database rehearsal, backend assertions, 35 focused encrypted-chat tests, scoped lint and preview build pass. The delete confirmation now lives outside the menu so it survives the menu closing (both the open-DM menu and the Messages-list press-and-hold). DEV messaging canisters (base `mx3u5-iqaaa-aaaal-qxlqq-cai` and g2 `yluv5-wiaaa-aaaal-qxpzq-cai`) confirmed live with both `delete_direct_conversation_for_me` and `delete_direct_conversation_for_everyone` after the manual 2026-12-01 upgrade. Live signed-in two-account acceptance remains pending after release.
- [x] Automatic encrypted chat backup (cloud ciphertext, recovery-key restore). DEV backend deploys on push; live signed-in test pending.
- [x] Encrypted chat backup first (Settings → Encrypted chat backup: recovery key, save file, restore). Live two-account test still pending.
- Encrypted DMs on PROD for everyone (Paul overrode the untested-PROD rule):
  1. [x] DEV-only binding removed: exact DEV/PROD deployment pairs in app, OpenMLS engine (rebuilt) and messaging_domain.
  2. [x] Phone apps: native refusal dropped; device keys in Android Keystore / iOS Keychain.
  3. [x] Paul approved PROD messaging upgrade (30 Nov); prod-auto-upgrade sets both chat switches on PROD messaging before upgrading.
  4. [ ] Paul merges main -> prod on GitHub (needs OPENCLOUD_PROD_AUTO_DEPLOY=true), then starts Codemagic android-workflow / ios-workflow (manual, no API access here).
  5. [ ] Live two-account PROD acceptance after the next release: the recipient was actively using Ignite, but the empty DM stayed waiting with “Test” unsent. The browser-start CSP failure and the pre-consent package-check handshake defect are fixed in source; desktop/phone-emulated real-WASM two-device flows and all 114 private-chat checks pass. Neither person should need to open or keep the DM open. No live PROD message/setup mutation has been performed here.
  6. [x] Resolve the contradictory read-only Ignite Support welcome: corrected the default, normalize the exact already-sent legacy default at display time in both support screens, and warn admins not to invite replies. No stored messages or settings mutated.
  7. [x] PROD names: root cause found. PROD servers are commissioned with club-key names and shared-club enforcement, but the PROD website build never switched on club name copies (DEV turned them on through its pinned OpenCloud inventory), so only app admins could see names and the other account saw "Name unavailable". Fixed in source: PROD OpenCloud builds now use their own pinned inventory like DEV, owner saves/sign-ins write club copies, unchanged saves keep the original, and rosters/DMs refetch on reopen. 146 focused name checks + 44 relationship checks pass. Follow-up: each member's device now shares its name with every club independently (one failing club no longer blocks the others), retries failed attempts automatically, re-shares after joining a club or returning to the app, and open screens re-check unnamed people every minute. Sharing now lands on the first pass: dropped requests are repeated in place with identical bytes, and a club joined mid-pass is shared in a follow-up pass instead of being skipped. Regular members now have a server-authorized original-name fallback while copies are missing, so dormant accounts no longer stay unnamed. Released to PROD 2026-11-30 (live bundle confirmed) but a regular member still cannot see the app-admin account's name; the demo club is in the base group with the base name service (cross-group cause ruled out) and the name service's club-sharing switch is on. Added a Profile-page status that shows whether each club holds the person's name, shares missing copies on open and shows a reason code; the picker now says "Name appears after they next open the app" when the server reports a missing copy. Waits on the next PROD release, then the admin account's Profile reason code.
  8. [x] Removed the requirement for both accounts to open the same DM: retained sign-in enrollment and participant-only package pokes, added missed-poke background discovery/retry, skipped already-ready chats during healthy fallback scans, and replaced the manual-open UI instruction. Device custody, exact-DM binding and no plaintext fallback are unchanged; all 114 private-chat checks pass. Live two-account acceptance remains pending under item 5.
  9. [x] Reproduced the new PROD waiting failure in the isolated real-WASM setup: package metadata was required before the first participant's session could have both consents, causing a device-verification abort. Moved the package check after both consents with a fresh authorized read. Desktop and phone-emulated automatic setup, bidirectional encrypted messages, reopen and all 114 private-chat checks pass; live acceptance remains under item 5.
  10. [ ] Offline DM start (spare keys): source done — devices pre-publish spare packages, senders claim one for a new DM and can message immediately; recipient joins when they next open Ignite. Backend assertions, a real-OpenMLS offline-join test and 116 private-chat checks pass. Needs the DEV messaging upgrade (check + upgrade runs), then the recipient must open the new version once so spares exist; live two-account check pending.
  10. [ ] Second browser/phone for encrypted DMs: an account can hold only one encrypted-chat device; a new browser, app or site address (separate storage) is refused until an existing device approves, and the app has no approval or takeover screen. This is the DEV "device could not be verified" error on both accounts. The DM now says so plainly and stops retrying. Waits on Paul's choice: approve from old device, new device takes over, or both.
# Roadmap — launch the live (PROD) system

## DM picker saved names — 29 November
- [x] Begin shared club-name unlock as soon as the mounted selector has contacts, before it opens; overlapping screens share one account/target/club/batch read, cancelled screens cannot publish late names, and missing copies are logged without blaming profile completion.
- [x] Keep the ICP DM selector mounted before opening; Home warms the same club-name cache, and Add Members uses authorized real names. Role-group provisioning remains roster-only; email reads, saved messages, permissions and service settings are unchanged.
- [x] 173 focused checks pass in each backend mode (346 total); shared readers pass lint and preview compilation is clear. Read the DM/custom-group selector, its lazy mount, Add Members, role-group creation, Home warm-up, team-member search, shared candidate reader, identity profile reader, owner club-copy refresh and PII ciphertext selection. DM and Add Members needed ahead-of-tap/name hydration fixes; team search already uses club-name unlock; role-group creation/default staff-chat provisioning use identities and roles rather than displaying recipients. No name-loading database job runs in ICP mode; email selector keeps its profile query.
- [ ] Verify instant real-name display in a signed-in DEV session and diagnose any refused/missing encrypted copies; member session unavailable in this sandbox.
- [x] Corrected the legacy-mainnet-only display gate for the complete pinned OpenCloud DEV inventory (both groups); the DM picker unlocks saved club names, never uses principals/private references as names, and offers loading/unavailable/retry states. Server permissions, profiles, PROD and services unchanged.
- [x] 143 focused tests pass in each sign-in mode (286 total), edited live readers pass lint, preview build OK.
- [ ] Signed-in DEV picker/name readback: unavailable Internet Identity member session; GitHub synchronization/deployment is not live name-display acceptance.

## DEV test-club membership — 29 November
- [x] Identified the sole active OpenCloud DEV club: OpenCloud DEV Soccer Test (`c843a3de-4f72-49b6-9b15-8c7f43e1d902`) on Group 1. No PROD/mainnet/Supabase target.
- [x] Prepared a manual governor-only checked/add action: one ordinary `member` grant per current non-deleted account, existing roles preserved, removed/deleted accounts excluded, exact plan hash and per-account readback, no profile/lifecycle/canister changes.
- [x] Applied the exact checked DEV plan in run 46248868252: added two ordinary memberships and preserved the existing member. Fresh read-only run 46248952865 confirmed all three current accounts are members with zero additions remaining.

## Internet Identity DM contact picker — 29 November
- [x] Reproduced the empty global New Message list in source: Internet Identity mode returned no candidates whenever no club was selected.
- [x] Discover the caller's clubs for the global picker, route every roster through its own club authority, merge duplicate contacts, and unlock protected names per club. Existing server permissions and shared-club privacy remain unchanged; focused contact/routing tests and preview build pass.
- [ ] Signed-in DEV readback with Paul's two accounts: requires their Internet Identity sessions; if they share no club, the picker now explains that requirement instead of implying a loading failure.

## Message encryption plan — 29 November
- [x] 08:52 GitHub/DEV activation: source CI 46244341004 and DEV deployment 46244340974 passed for 633f97b60; corrected governor check 46244726268 passed, then enable 46244815779 completed both same-module keep-memory reloads with 2/2 chat flags each and unchanged f13dd136 module. Independent post-activation read-only check 46244985923 also passed. No member/history mutations, key exports or PROD changes.
- [ ] 08:52 real test chat: blocked because no two existing DEV Internet Identity sessions are available; Lovable auth-session refuses this user-managed backend. Live site opens /auth without page errors. Actual device enrollment, stored ciphertext, receiver decryption and reopen must be tested through the two signed-in persistent profiles; no offline fixture counts as acceptance.
- [x] 08:45 CI screenshot: reproduced and removed canisterTransport.test.ts TS2345 caused by unused SDK ActorMethod.withOptions; transport now keeps generated callable argument/result signatures. 83 private-chat tests pass in each backend mode (166 total), native TypeScript check confirms this diagnostic removed with no new diagnostics, and preview build passes. No baselines/suppressions changed or live activation performed; GitHub CI must verify the synchronized commit.
- [x] 08:37 partial governor activation reconciled: corrected settings-map readback passed in 46244726268, then 46244815779 successfully reloaded both groups with unchanged reviewed modules and 2/2 flags. Initial failure/reconciliation remain documented; no blind retry or unrelated settings changes.
- [x] 08:32 governor execution path: manual DEV check/enable action synchronized and executed through existing GitHub governor; no key exports or new identities. Activation completion is tracked above.
- [x] 08:19 deployment prerequisite: DEV server/site deployment succeeded for df5a4d982 (run 46242018886), and live worker WASM matches tested bytes. This is asset evidence only, not signed-in delivery acceptance.
- [x] 08:12 scope change: allow all currently admitted DEV Internet Identity accounts under explicit pilot/all-accounts configuration, not a named allowlist; preserve exact two-participant DM consent, device enrollment/revocation and pinned DEV-only authorization. 23 compiled policy assertions and messaging check/build pass; fresh compiled Candid is unchanged. Account-ID blockers removed; live installation/acceptance remains pending and PROD stays held.
- [x] 08:04 request: hardened browser device-key custody and public exchange; reproduced and fixed cross-account retained-record unlock, preserved device/key identity through CAS, blocked cancelled/closed setup writes and late-open connections, and verified distinct account keys plus two-worker setup in ten offline Chromium groups. Live DEV still waits on authorized deployment/sign-in; no private keys are exchanged.
- [x] 07:44 request: connected the actual explicit DEV DM-screen entry, nonextractable browser key custody, worker-signer enrollment, public setup-code exchange, both-owner consent, sealed exact Welcome handling and encrypted message screen. 170 frontend checks, 11 Rust checks, compiled DEV gate assertions, nine offline Chromium groups and 17-contract drift pass. Setup instructions: docs/encryption/dev-browser-chat-setup-2026-11-29.md.
- [ ] Live DEV acceptance: deployment and both-group governor activation verified; actual two-account sign-in/device setup/send/decrypt remains blocked by unavailable member sessions. Native/PROD release held.
- [x] 07:32 chat-screen connection is now implemented through the explicit server-authorized DEV browser entry; this is not proof of deployment or live acceptance.
- [x] Prepared scope-bound encrypted thread/screen sessions, fresh-authorized sealed views, explicit uncertain-delivery status, exact readback and memory-only drafts. Offline real-WASM screen-session verification passes; this is not an enabled application screen or two-account DEV acceptance. Evidence: docs/encryption/dev-encrypted-screen-2026-11-29.md.
- [x] 07:13 ciphertext contract deployment/activation completed for both existing DEV groups; actual two-account delivery is tracked separately above. No existing accounts were used as fabricated test fixtures.
- [x] Acceptance account eligibility: Paul approved all currently admitted DEV Internet Identity accounts; no two-account ID allowlist is required. Use any two existing DEV accounts for each DM test; do not convert email accounts, create identities or use Supabase as a ciphertext relay.
- [x] Added seven held DEV ciphertext service endpoints, an empty additive session registry, typed real-canister transport and sealed delivery-cursor synchronization. Compiled storage policy, 140 frontend checks, 203 preserved API signatures, 17-contract drift and seven offline real-WASM browser groups pass. Evidence: docs/encryption/dev-ciphertext-delivery-2026-11-29.md; not deployed or authenticated DEV acceptance.
- [x] Connect the real-identity OpenMLS worker to a failure-safe, held DEV send/receive coordinator. Standalone two-device WASM/IndexedDB/ciphertext-relay verification passes; this is NOT a connection to real DEV chats. Evidence: docs/encryption/dev-worker-connection-2026-11-29.md. No plaintext fallback or PROD changes.
- [x] Continue from the main project with additive compile-time-held DEV device-enrollment state/contracts, exact owner/dual signatures, single-use revision CAS and retained revocation. Pure compiled security assertions pass; evidence: docs/encryption/dev-device-enrollment-2026-11-29.md. This is not integrated messaging or live acceptance.
- [x] Completed the draft's additive backend device and ciphertext state/contracts from the main project. This resolves the draft migration restriction, not live activation; no existing-account/history mutations.
- [x] Completed disconnected client link-signature verification, sealed IndexedDB revision-CAS, candidate-disposal/session cancellation, history-only personal-secret backup and proposed ciphertext framing. 29 new + 3 ordinary-send tests, 6 local Chromium storage checks, 37 workflow safety tests and 17 existing Candid contracts passed; no integrated/live chat claim. Evidence: docs/encryption/dev-integration-draft-status-2026-11-29.md.
- [x] Complete the bounded browser integration: worker-bound enrollment, nonextractable browser storage, one-DM public package exchange, consent and sealed Welcome orchestration now connect to the actual explicit DM entry. Native/multi-device/general release is not included; live acceptance remains pending.
- [ ] Actual two-account DEV/phone acceptance and relay/provider measurements: DEV deployment and activation are verified; authenticated sessions and real phones remain unavailable. PROD remains untouched.
- [x] Compare Signal, WhatsApp, Telegram and Slack; recommend a DEV-first participant-only private-chat pilot with explicit safeguarding, recovery and feature trade-offs.
- [x] Add no per-message vetKeys calls, optional event-scoped recovery, bounded paid retries, a labeled relay-budget example and a proposed measured 5% cost gate; actual DEV/provider costs remain unmeasured. No live changes or production release.
- [x] Make comparable chat speed and fast cold unlocking release gates, measured on real DEV phones; no rollout on failed targets, longer timeouts or hidden background waits.
- [x] Complete bounded library review and integration map: ts-mls synthetic browser roundtrip p95 1.3 ms, 60 exact reads, outsider/tamper/replay refused, zero vetKey calls; ts-mls is unaudited and not a production choice. OpenMLS reviewed-core WASM candidate still needs pinned audit/bridge/platform validation. Evidence: docs/encryption/private-chat-feasibility-2026-11-29.md.
- [x] Confirm participant-only encrypted private chats with safeguarding limited to explicitly reported messages; no administrator master key.
- [x] Confirm lost-device recovery: optional encrypted backup unlocked only by the member's personal recovery secret, never administrators; without a usable device or backup and secret, history is unrecoverable.
- [x] Built pinned OpenMLS 0.9.0 synthetic WASM checkpoint: 100 exact messages, roundtrip p95 2.5 ms, zero vetKey/live-service calls; recovery, removal, replay, tamper and aborted encrypted-state saves passed. Added failure-state rollback after reproducing genuine-message loss following tampering; 9 recovery tests pass. Evidence: docs/encryption/openmls-checkpoint/result-2026-11-29.md. No live changes or real cost acceptance.
- [x] Implemented the bounded browser device/storage/DEV DM flow in main following the isolated draft foundations; fixtures remain outside the application graph and no existing account/history or PROD mutation occurred. General/native rollout is not authorized.
- [x] Configured/deployed the opt-in all-admitted-DEV-accounts pilot through existing governor activation 46244815779; actual authenticated/native/performance/recovery acceptance remains separately open, not certified by flags or local tests.

## Faster cold app-admin name reads — 28 November
- [x] Overlapped pinned OpenCloud public-key warming and registry/approval reads; coalesced only overlapping complete closing checks, retaining all server permissions, encryption and fresh final evidence.
- [x] Passed 147 focused checks per sign-in mode (294 total); controlled 7s/9s metadata waits overlap rather than sum. Evidence: docs/opencloud/admin-cold-unlock-performance-2026-11-28.md. No backend, mainnet or PROD deployment changes.
- [ ] Actual signed-in DEV cold-unlock latency: blocked by unavailable II admin session; anonymous DEV metadata benchmarking was refused, so no live speed claim.

## DEV shared admin-key timeout investigation — 28 November
- [x] Verified both deployed DEV PII shared-key interfaces/module hashes; both public verification-key relays succeeded and anonymous shared-key requests were refused. No accounts or PROD changed.
- [x] Corrected the supplied live `vetkey`-stage premature 30-second outer cutoff against the existing bounded route/key/closing workflow; isolated and identified shared-key versus personal fallback failures.
- [x] Corrected mixed-page relay candidates, parallel key reads and inner cancellation; 137 focused checks passed per sign-in mode (274 total). Evidence: docs/opencloud/dev-admin-name-key-check-2026-11-28.md.
- [ ] Actual signed-in DEV shared-key derivation, copy/backfill status and name-unlocking latency: blocked by unavailable II admin session; live public-key/anonymous checks do not prove name decryption.

## Shared app-admin encrypted names — 28 November
- [x] Add a dedicated per-PII-canister app-admin name scope with rotating shared keys, exact original-name binding, additive migration and fail-closed current-admin authorization.
- [x] Maintain encrypted admin copies on registration/name changes and automatically backfill them after the owner's next sign-in; preserve personal and club keys and account lifecycle behavior.
- [x] Use one coalesced shared derivation per PII canister for completed directory backfills, with batched ciphertext, session reuse and stage-specific bounded errors.
- [x] Compile the PII/migration and pass 279 identity tests, 119 focused frontend checks per sign-in mode, OpenCloud policy suites and 17-contract Candid drift; implementation and acceptance notes: docs/opencloud/shared-app-admin-names-2026-11-28.md. No PROD deployment or approval.
- [ ] Signed-in DEV backfill/registration/name-change/cross-group/lifecycle/revocation/rotation acceptance and actual latency/cycle measurements: requires upgraded DEV services plus owner/member II sessions; offline tests do not claim these results.

## DEV User Management loading regression — 28 November
- [x] Verified successful DEV backend/frontend upgrade run 46187859963 and certified identity Candid byte-for-byte against current bindings; live module d29bf6ba7924134ff23f73ac1a29d4bb34e8646fe27404920674692358925d98.
- [x] Reproduced and fixed a legacy-row missing-deletion-metadata render crash; bounded directory/name/role reads, plain-English read errors and retry, and completed deleted-account pagination without dropping profiles.
- [x] 68 frontend, 11 identity-service and 8 OpenCloud regression checks passed; 17 Candid contracts match; published DEV signed-out browser and certified interface verified. Evidence: docs/opencloud/dev-user-management-regression-2026-11-28.md.
- [ ] Authenticated deployed DEV readback: existing manual publisher/governor-access workflow now has content-free account diagnostics, but its new source must synchronize to GitHub before dispatch. User session/decryption and disposable-account Delete/Restore remain unavailable; no live-success claim or PROD changes.

## Safe deletion acceptance and permanent-deletion preparation — 28 November
- [x] Validated recoverable deletion/restore and protected identities: 278 backend tests, 21 frontend tests per authentication mode, 21 OpenCloud commissioning tests and 17 active Candid contracts passed. Engine erasure refuses missing inventory/identity preparation before membership changes; restore retains holds for unresolved unlink/name coordination.
- [x] Recorded dedicated DEV-account acceptance and held permanent-removal prerequisites in docs/opencloud/safe-account-deletion-readiness.md; no PROD, controllers, routing, environment configuration or existing accounts changed. Permanent removal is not implemented/commissioned for admission-only engines by this follow-up.
- [ ] Signed-in DEV test-account Delete/Restore acceptance: requires a usable Internet Identity admin session and owner-selected dedicated test account; session minting is unavailable for this user-managed backend.
- [ ] Permanent-removal live commissioning: held pending reviewed full-inventory/drain/journal/witness acceptance; admission-only commissioning does not authorize erasure.

## ICP gallery and chat image allowance parity — 28 November
- [x] Compared email/ICP checks; added whole-album and pre-encryption photo admission, complete counters, authoritative club/team entitlement, team-chat club paths and usage refresh. Ten focused files passed in each mode (130 checks); preview build OK. No live deployment or data changes. Evidence: docs/icp-photo-upload-limit-parity-2026-11-28.md.
- [ ] Signed-in gallery/chat upload and installed-phone acceptance: blocked by unavailable member session/device; no live upload result claimed.

## Preview compatibility errors — 28 November
- [x] Corrected SDK factory, joined-relation, notification payload and RPC promise typing; affected Deno checks and 36 regressions passed, preview build OK; no live operations performed.

## OpenCloud PROD service wiring — 26 November
- [x] Created manual `[PROD] OpenCloud PROD service wiring` workflow (check/wire modes, default check) reusing existing PROD governor credentials; verified CLI 1.7.0 positional Candid arguments and that all 78 generated calls target only allocated ignite_prod_v2 backend canisters with internal-governor signing.
- [x] Check mode ran green (run 45791474975, commit f8da5b838, 26 Nov 09:23 UTC): live governor principal matched the configured PROD governor, every service's opening-configuration readback returned without refusal, and all 78 wiring calls validated against the allocated inventory. No service was configured.
- [x] Paul approved wire mode; dispatched run 45792681401 against main commit 99ed40f46 on 26 Nov 09:30 UTC. Run failed safely at the first mutation, g1_timer_jobs.initialize, with `Err = "Already initialized"`; no configuration call succeeded and no later wiring call ran. Neither group was opened and routing was not activated.
- [ ] Resolve the existing timer initialization/governor readback conflict before any wiring retry: both timer opening readbacks were unavailable to the configured governor, but g1 initialization reported already initialized. Verify installed timer authority/state through authorized read-only inspection; do not bypass initialization or readback safeguards or blindly replay the workflow. Evidence: https://github.com/Ignite-Club-HQ/ignite-club_hq-prod/actions/runs/45792681401.

## Provisioned OpenCloud DEV implementation — 25 November
- [x] Implement approved DEV-only one-use first-install commissioning, lifecycle/restore refusal and admission-only release; rebuild all 18 backend implementations, matched frontend hosting module/plugin and isolated frontend. Complete the 32-target offline handover with checksums and exact ChatGPT requirements; no live operations or witness/key dependency.
- [x] Assessed a distinct first-installation, admission-only commissioning path from source; recovery witness/key are current protocol dependencies, not intrinsic requirements for a genuinely fresh DEV installation. Assessment only; no implementation or live changes.
- [x] Received and validated Paul's generated DEV approver public key; recorded it in the isolated DEV configuration only. No private key accessed.
- [x] Superseded witness commissioning: initial fresh DEV needs no witness or approver signer; retain existing empty witness untouched. Any future recovery enablement is a separate approval.
- [x] Built DEV witness with Paul's public key: 20 existing security tests passed, WASM/public-key and Candid endpoint checks passed; module hash recorded, install-only handover prepared.
- [x] Paul approved and implemented the separate fresh-installation path; existing witness artifact is not included or deployed.
- [x] Incorporated ChatGPT's 64 unique IDs as owner-supplied separate DEV/inactive-PROD configurations; no controller changes.
- [x] Configured the separate chain-key proxy, matched its public API/subnet/funding binding and checked offline four-caller key separation; mainnet encryption retained, engine profile plaintext fallback refused.
- [x] Prepared isolated mapping/manifest/staging/artifact tooling and standalone frontend target/origin isolation; no CI/live changes.
- [x] Built and hashed all eighteen backend implementations; delivered exact initialization/group wiring, compatibility and acceptance instructions.
- [x] 20 package/hosting/key checks and 51 frontend checks per backend mode passed; local key-route policy passed and preview build OK.
- [ ] ChatGPT live DEV installation/functional acceptance: requires current full inventory/controllers/install-history verification, authorized operator/governor/publisher transport and real proxy/encrypted user acceptance. Supplied policy, immutable name/admission pins, modules and frontend are complete; no PROD/mainnet/Supabase/email operations authorized.

## Duplicate ICP substitution alerts — 25 November
- [x] Reproduced per-player duplicates; repaired same-time keys, shared-match relay namespace and the independent closed-board ICP producer; preserved email/Supabase delivery and sent rows.
- [x] Eight focused files passed in each mode (65 email / 52 ICP checks); preview build OK. Checked-path inventory: docs/icp-sub-alert-duplicates-2026-11-25.md.
- [ ] Installed-phone delivery requires a new phone build and physical device; no PROD deployment in this task.

## Fresh OpenCloud PROD plan — 25 November
- [x] Revised the plan to prefer OpenCloud Deploy from Git, retain old ICP data only through one bounded straightforward review/rehearsal, otherwise launch fresh; no live changes.
- [x] Paul confirmed ICP-only reset; email/Supabase customers, data and paid subscriptions stay untouched. No deletion or cutover executed.
- [x] Make the future split explicit: redeploy DEV fresh on a second engine; retain PROD canisters, proxy/key identity, routing and data on the original engine.
- [x] Rechecked existing preparation: 30 group/controller checks passed; OpenCloud console still requires owner's sign-in. No deployment or live change.
- [x] Assessed owner screenshots: prefer Add a controller with existing DEV governor/publisher; Deploy from CI mints an unnecessary new all-canister key. Git automation still needs engine-specific wiring.
- [ ] Current inventory, engine Git upgrades and real DEV acceptance: blocked on owner adding existing DEV controllers and authorized readback; internal governors and independent Group 2 still need verification. Downstream PROD waits for this.

## New-game ICP auto-sub progress — 25 November
- [x] Reproduced old 7/15 progress surviving fresh kickoff and cancellation; repaired lifecycle reset, setup planner reuse and authorized shared snapshot adoption. Same-game edit history stays guarded; saved stats unchanged.
- [x] Focused new-game/reset/shared-board/timer regressions pass; preview build OK. No PROD deployment.
- [ ] Installed-phone new-game → reopen/shared readback: blocked on an Internet Identity session and physical device; sandbox session minting refuses this user-managed backend.

## Home ICP timer start reliability — 24 November
- [x] Reproduced Home start/read races; repaired Home and shared board clock reads, immediate acknowledged-start persistence, all three alternate toolbar fixture arguments and rejected group-clock event delivery. Exact routing, permissions and settled matches unchanged.
- [x] 16 focused files per mode: 163 email / 152 ICP passes, existing mode skips only; preview build OK. Phone-sized signed-out preview checked with no page errors/overflow. Inventory: docs/home-icp-timer-start-audit-2026-11-24.md.
- [ ] Real-member Home start → server readback and installed-phone acceptance: session minting refuses this user-managed backend; physical device unavailable. No PROD deployment.

## Home pitch-board widget opening — 24 November
- [x] Preserve the widget/restored board's exact event, overlap attendance, roster and board-code loading, and retry only failed reads with separate deadlines.
- [x] Sweep team/event/shared/group/notification/desktop/resume entry paths; fix unnecessary waits, late reopening and failed-event recovery without changing settled games or permissions. Source inventory: docs/pitch-board-opening-audit-2026-11-24.md.
- [x] Final focused checks: 14 files, 89 tests passed and one existing mode-specific skip; preview build OK and diff checks clean.
- [ ] Verify real signed-in widget opening and installed-phone timing; blocked on a usable member session and physical device unavailable here. No PROD deployment.

## Authentication visual refinements — 24 November, DEV only
- [x] Make Ignite branding more prominent, use the website tagline in every variant, remove the welcome heading and tighten spacing; retain official Internet Identity attribution and context-only browser guidance.
- [x] Hide redundant method switching when both options are visible; preserve providers, routing and safeguards.
- [x] Six regression files pass in each authentication mode (90 checks total); edited-screen lint and preview build OK. Default, email and secure-only screens inspected at 411×770 and desktop in light/dark with no overflow or page errors. Native device checks remain unavailable; no production deployment.

## Adaptive authentication redesign — 24 November, DEV only
- [x] Audit existing provider, invitation, recovery and identity routing; preserve server authorization and accounts.
- [x] Implement premium adaptive sign-in, success-only device preference and discreet account switching.
- [x] 29 regression files pass in both modes: 227 email-mode passes and 200 ICP-mode passes; 31 intentional mode-specific skips combined. Desktop and phone-sized light/dark browser flows show no horizontal overflow, runtime errors or blocked fallback operations.
- [ ] Real-member successful sign-in, mixed-account membership readback and installed Android/iOS acceptance require member authentication and physical devices unavailable here; production remains held for Paul’s review.

## Cross-group app-admin names — 24 November, DEV only
- [x] Extend verified original-name routing and server source admission across canister groups; preserve names-only admin checks and release fences. Shared DEV admin target reaches both original G1 and registered G2; approved modern registries enumerate all groups. Original alias bindings retained.
- [x] 254 identity-service tests and 127 frontend checks per sign-in mode pass; edited-file lint and preview build OK. No production deployment. Evidence: docs/release-review/cross-group-admin-names-2026-11-24.md.
- [ ] Signed-in real-name readback requires an Internet Identity delegation unavailable in this sandbox.

## Internet Identity chat fallback sweep — 24 November, DEV only
- [x] Read the enumerated chat-group application entry points, shared navigation/background readers and bounded server/database branches; repair queued/session-restoration reads without changing settled records or permissions. Inventory: docs/release-review/icp-chat-fallback-sweep-2026-11-24.md.
- [x] Focused regressions: 19 files / 291 passes per sign-in mode, ten counterpart forwarding skips per mode, no failures; preview build OK. Checked paths and acceptance limits recorded.
- [ ] Signed-in browser and installed-phone acceptance require an Internet Identity delegation/device unavailable in this sandbox; no PROD release authorized.

## New-club automatic setup audit — 23 November
- [x] Traced club placement/setup, automatic team chats, inbox visibility/opening and permissions across app and assistant entry points; remaining provisioning, staff authorization/sync, partial-read and capacity/scope risks documented.
- [x] 895 checks passed across both sign-in modes (447 email / 448 ICP), with 3 mode-specific skips; audit report and logs in docs/release-review/new-club-automatic-setup-audit-2026-11-23. No application/production changes or deployment.
- [ ] End-to-end fresh DEV club/team creation and message readback, assistant acceptance and installed-phone checks require a delegated Internet Identity session and devices unavailable here; live release parity not verified by this audit.

## PROD public group discovery blocker — 23 November
- [x] Reproduced `ic`/`prod` refusal; `mainnet` discovery succeeds at configuration revision 10. Fresh metadata reads confirm base open/g2 closed and current governor approval; 26 domain entries match PROD snapshot.
- [x] No code/approval defect: documented corrected connector arguments and governor prerequisites; 58 router and 14 frontend tests pass. Public base health and certified club module match verified evidence. Report: docs/release-review/prod-public-group-discovery-2026-11-23.md.
- [ ] Full official-connector sign-in/place/create/setup/protected-read acceptance remains blocked by unavailable delegated Internet Identity and the explicit prohibition on PROD placement/record writes; no live action authorised.

## Dark-mode status bar flashing — 22 November, DEV only
- [x] Audited all status bar writers and native reset ordering; removed the exact SystemBars static-light backdrop repaint in Android build preparation, deduplicated navigation and ignored unrelated root classes/stale queued theme reads. Keyboard/inset ownership and PROD unchanged.
- [x] Three regressions failed before repair; 28 checks pass per sign-in mode, five native preparation checks pass, desktop/phone-sized browser presses inspected in both themes, preview build OK. Evidence: docs/release-review/dark-mode-status-bar-audit-2026-11-22.md.
- [ ] Confirm real status-bar taps/viewer/rotation/resume on an updated Android build; Android SDK and physical phone are unavailable here. Website publication alone cannot update the native dependency.

## Pitch board ICP repairs — 22 November, DEV only
- [ ] Repair timer routing/exact fixture selection, ICP-only fixture and lineup reads, acknowledged saving/recovery and current server permissions; preserve manual results on automatic finish.
- [ ] Rerun the two-mode pitch audit and document remaining alert, transfer and live/device acceptance limits without granting production approval.

## Pitch board ICP audit — 22 November, read-only
- [x] Audited timers, fixture/lineup routing, sharing, saving, server permissions, alerts, native recovery and transfer-state coverage; full ICP approval withheld for documented blockers.
- [x] Focused existing tests: email 946 passed / 20 skipped; ICP 919 passed / 47 skipped; zero failures across 79 files per mode. Six isolated executions reproduce current timer, lineup fallback and score-preservation defects.
- [x] Recorded acceptance limits: no injected ICP coach session, physical phone or verified deployed-source parity; native canister prerequisite refuses writeBit=0 before installation. No app fixes, live data changes, deployments or release authorization. Evidence: docs/release-review/pitch-board-icp-audit-2026-11-22/audit.md.

## Release-safety inventory correction — 22 November, DEV only
- [x] Reproduced four reported safe-apply failures plus two sibling staging failures: five unlisted DEV migrations, no edited or missing original fingerprints.
- [x] Added all five as held, preserving migration bytes and existing approvals/guards; complete inventory now 60 originals / 16 candidates / 44 held.
- [x] Production source checks rerun locally: 58 release-safety tests and 6 isolated PostgreSQL/preflight checks pass; complete staging passes. No PROD workflow dispatch, deployment, data or configuration changes. Evidence: docs/release-review/dev-release-inventory-correction-2026-11-22.md.

## Authentication and onboarding security — 21 November, DEV only
- [x] 22 November: fresh sequential full application baselines completed on a7a65570fec6e56a2982732d99d49f87005e8de4: Supabase 8,083 passed / 0 failed / 387 skipped; ICP 7,703 passed / 0 failed / 767 skipped. DEV club-only readiness run 44965991635 passed. Upgrade run 44966733706 dispatched with checked plan b5245fbc69f972582ddf0824889fb3a8c302306348233fc1eecc9ff5ce492305; final deployment/readback result remains unverified. No PROD release authorized.
- [x] Close privileged-role and child/guardian scope gaps: socket-only SQL rehearsal passed; DEV migration applied and definitions read back; ICP role policy and full club canister compile passed. No existing data cleanup or PROD changes.
- [x] Require Internet Identity at new-club page/wizard/Pro entry points and newClubId dispatch; authenticated DEV Supabase club inserts refused. Existing legacy team creation and both-club invited signup retained.
- [x] Repair ICP pending/short invitation routing, atomic legacy club acceptance/web presentation, public destinations, team-only signup previews and stale native email callbacks.
- [x] Run focused two-mode regressions and inspect desktop/mobile sign-in; source/compiler/database verification is separate from unavailable authenticated/physical-device acceptance.
- [x] Full application baselines completed sequentially on 22 November: Supabase 8,083 passed; ICP 7,703 passed; zero failures; existing skips retained.
- [ ] Verify final deployment/readback of the reviewed DEV club authorization code: existing GitHub governor passed readiness and upgrade run 44966733706 started on main for club_migration only (two DEV club targets). Last observed in progress; do not replay or claim completion without final evidence.
- [ ] PROD catalog/provider review, historical-club continuity decisions and installed-phone acceptance remain held on approved access/devices; no PROD changes or automatic migration.

## Remaining ICP fallback audit — 21 November
- [x] Audited central dispatch/session recovery and realtime call-site guards; closed mounted-ICP restoration gaps, legacy media refresh and same-account media-channel cleanup. All 14 feature areas refuse missing-canister fallback. Expanded suites: 1,699 Supabase / 1,691 ICP passed, zero failures, 35 / 43 existing skips; preview build OK. Approved external boundaries and PROD unchanged.
- [ ] Confirm no blocked application fallbacks recur across the updated signed-in phone flows; Paul's Internet Identity delegation/device are unavailable. Complete all-application reruns were interrupted after about 500 files per mode; no final baseline totals claimed.

## ICP startup and presence warnings — 21 November
- [x] Native connectivity probes now use the current ICP target's status endpoint instead of email-auth health. Obsolete email presence/activity callbacks stop during an ICP switch; 54 focused checks pass in each mode, zero failures/skips, preview build OK. Strict transport guard and PROD unchanged.
- [ ] Confirm these warnings no longer recur in Paul's updated installed app; Internet Identity delegation and physical phone are unavailable here, and no native release was made.

## Direct-message ICP live-update crash — 21 November
- [x] Replace the unconditional Supabase subscription with authenticated transport selection; ICP socket pokes/visible polling and email subscription cleanup verified. Focused suites: 42 Supabase / 39 ICP passed, 2 / 5 existing mode skips; preview build OK. No PROD changes.
- [ ] Installed-phone signed-in direct-message acceptance requires Paul's Internet Identity session/device, unavailable here; no live phone confirmation or promotion claimed.

## Fresh baseline suites — 20 November, 07:09 UTC
- [x] Paul approved a fresh rerun at 09:22 UTC after the interrupted run: Supabase 8,021 passed / 0 failed / 387 skipped; ICP 7,643 passed / 0 failed / 765 skipped. Both completed at 09:45 UTC; separate durable summaries and full logs in docs/testing/baseline-2026-11-20-0922.
- [x] Isolated Supabase functions: 81 passed / 0 failed; Rust workspace: 372 passed / 0 failed. Function runner required isolated Deno package resolution and scoped source-read permission; failed setup attempts retained. Existing exclusions/skips and live/device acceptance remain separate. No live DEV/PROD changes or deployments.

## Full two-mode test run — 20 November
- [x] Fresh full Supabase-mode rerun confirms the earlier fixture corrections resolve all four reported failures: 8,021 passed, 0 failed, 387 skipped (1,001 files passed, 9 skipped). Evidence: docs/testing/supabase-failure-resolution-2026-11-20. No additional runtime changes or running DEV/PROD changes.
- [x] Resolved all five ICP application failures and two Rust fixture failures: full ICP rerun completed with 7,643 passed, 0 failed, 765 skipped (1,002 files passed, 8 skipped); Rust workspace 372 passed, 0 failed. Corrected tests also pass in Supabase mode. Evidence: docs/testing/icp-failure-resolution-2026-11-20. Running DEV and PROD unchanged.
- [x] Complete configured application suites recorded for both modes: Supabase 8,021 passed / 0 failed / 387 skipped; ICP 7,643 passed / 0 failed / 765 skipped. Durable evidence in the corresponding docs/testing failure-resolution directories.
- [x] Isolated Supabase function baseline completed: 81 passed / 0 failed; see docs/testing/baseline-2026-11-20-0922. Live/device acceptance not exercised; no running DEV or PROD changes.

## Three DEV improvements — 18 November
- [x] Name-unlock route closings run together and pinned DEV sources share only overlapping full-registry confirmations; fresh checks, exact club keys and denied access retained.
- [x] Invitation acceptance waits for child names but not optional birth-year/jersey grants; exact committed receipt and eight-second name cap retained, fast-completion timer cleared.
- [x] Overlapping event listings share identity/full-target/club/team-bound in-flight reads; duplicate exact club/event rows removed without deleting stored events or collapsing distinct IDs.
- [x] 197 focused tests pass in each sign-in mode, including mounted invite/roster/Schedule tests; edited-file lint passes. Details: docs/dev-name-invite-schedule-improvements-2026-11-18.md. No PROD changes.
- [ ] Real signed-in grouped-DEV unlock/join/readback and installed-phone timings require a delegated Internet Identity session/device unavailable here; must precede PROD promotion.

## Grouped OpenCloud DEV preparation — 18 November
- [x] Prepared exact per-group closed-recipe connection review with source-interface hashes and all 32-part review coverage; shared lifecycle bindings remain held. Added routing-only DEV switch-back checklist preserving canisters, data, keys and PROD. No live calls or activation.
- [x] Recorded all thirteen Group 2 IDs from Paul's 05:48 screenshot as unverified owner input; default offline draft and disabled update-review generator include all 32 targets with DEV-only context. No workflow, hosting, database or live canister changes.
- [ ] Replacement 32-part import bundle is held: console errors show 36–38 runtime settings against a 32 limit; official discovery injects one ID per environment canister. No verified bundle-level suppression exists; retain required engine/governor/PII settings and obtain a supported bounded-ID import path before issuing another upload.
- [ ] Assign DEV update controllers during OpenCloud import: blocked by the console's explicit refusal to grant controllers from bundles; requires an owner-authorized controller mechanism confirmed by OpenCloud. Do not embed a self-grant or claim manifest entries grant management authority.
- [x] Prepared same-app 32-part layout: six shared parts and two thirteen-part groups; existing 19 IDs retained as historical references, thirteen Group 2 IDs owner-reported but not certified. Closed wiring/media/promotion runbook: docs/grouped-opencloud-dev-preparation.md. No live changes.
- [x] Prepared bounded local readiness checks, exact inventory/revision/artifact bindings and 18 two-group acceptance scenarios; 43 new/existing engine tests pass, inactive draft verified and preview build OK. No live verifier or activation permission shipped.
- [x] 18 November: OpenCloud support confirmed only a canister's current controller can add controllers and that bundles cannot. Rewrote scripts/engine-browser/add_engine_controller.sh to add the DEV governor on all 32 parts and the publishing key on the website part only (plus its Prepare/Commit grants), owner-guarded, additive-only and read-back verified; six focused tests pass with 31 neighbouring engine tests.
- [ ] Paul runs the controller grant on his own machine (`icp identity link web opencloud-owner --app opencloud.org`, then the script). The sign-in callback only reaches the machine running the CLI, so it cannot complete in this sandbox; grouped mainnet DEV stays the release-testing environment until it confirms.
- [ ] Independent 32-part installation/controller/internal-governor readback, reciprocal configuration and signed-in encrypted-media acceptance await OpenCloud owner access/support; grouped mainnet DEV remains the release-testing environment.
- [x] 18 November: recorded OpenCloud's published node-class capacity/pricing in the preparation doc. Key finding: engine storage is bounded by per-node disk shared by all parts (nano 100 GB), so groups add isolation, not storage; growth means node-class swaps. Current 4×nano DEV engine ≈ $160–180/month plus egress.

## Combined DEV engine upload — 17 November
- [x] Prepared a lighter single-app v2 retry: all nineteen gzip programs recompressed losslessly, reducing their transfer bytes by 4.4%; archive reduced from 20.40 MB to 19.85 MB. All decoded programs, plugin/setup bytes, website scripts and settings preserved; all 722 file entries inspected, pins/readback and seven focused tests pass. Console concurrency remains outside bundle control; real-engine success awaits owner upload. Existing installations and PROD untouched.
- [x] Prepared nineteen-canister single-app replacement, retaining the exact compressed eighteen backend programs and frontend program; all manifest/plugin hashes checked. Setup replaces frontend entry-script backend IDs and discovery/sign-in metadata with the newly allocated same-app inventory. Owner/refused-ID tests and four existing policy tests pass.
- [x] Combined v2 installed as one app: all 19 module hashes match the bundle, sole owner controller, website and sign-in settings serve, entry script carries all 18 new same-app backend IDs and none of the old ones (docs/dev-engine-combined-installation-observation.json).
- [ ] Signed-in login and encrypted photo/file acceptance on the combined app remain unverified; old two apps kept until owner retires them.

## DEV engine frontend updates from Lovable — 17 November
- [ ] Connect ongoing frontend updates to the final DEV engine frontend, preserving PROD workflows. Preliminary separate-frontend workflow is superseded by the combined replacement; Workflow now targets combined frontend 7pfcq-raaaa-aaac5-aabia-cai; runs remain blocked until the existing DEV deploy identity is added as a controller by the owner.
- [x] Confirmed Lovable Publish deploys Lovable hosting, not an external engine. Existing GitHub main-push frontend deployment targets the old DEV canister; automatic source-sync updates are a separate trigger, not publish-only updates. Do not add external network writes to preview/build scripts or claim the new engine is already wired.

## Document opening and saving — DEV only
- [x] Trace chat/Vault taps; fix the shared native viewer import, MIME dispatch and Open/Download/Share separation.
- [x] Authorize fresh downloads, cache native viewer copies, add platform save/export with accurate results and visible recovery actions.
- [x] Focused tests: 97 email-mode / 92 Internet Identity pass; two native wiring rehearsals pass; browser helper download/open/blocked-popup checked; preview compiles. Evidence: docs/dev-document-opening-verification.md.
- [ ] Real Android/iPhone rendering, accessible export and signed-in referee/denied-user acceptance blocked on devices and external Supabase sign-in; native compilation awaits an actual platform build. No production data changes or publication; native update required.

## Invitation share addresses — 16 November
- [x] Replace device-local and placeholder origins across all invitation links with the Ignite public address; preserve tokens and invitation behavior. DEV code only.
- [x] Focused invitation regressions pass: 87 email-mode and 66 Internet Identity checks; preview builds clean. No production publication. Signed-in physical-phone share verification unavailable.

## Share-link invitation-only email signup — 16 November
- [x] DEV: allow unclaimed email-less pending invitations only at email-enabled clubs; preserve named-email matching and other invitation branches.
- [x] Authorize child/parent acceptance by the exact share token with atomic, idempotent acceptance; show specific refusal reasons. Token-bearing accounts cannot automatically claim unrelated email-matched invites.
- [x] Real DEV share-link created an unconfirmed email account through the browser. Socket-only SQL verifies child/parent linking, refusals, retry deduplication and unrelated-invite isolation; frontend regressions pass.
- [ ] Complete authenticated DEV confirmation → acceptance → UI readback: test email confirmation unavailable and user-managed Supabase refuses session minting. No promotion or PROD changes; physical Android unavailable.

## Mixed mainnet / Cloud Engine membership — 12 November
- [x] Composed independently verified destination sessions for one Internet Identity; each club's roles and chat calls stay at its own authority, with single-attempt writes and no cross-destination replay.
- [x] Prepared explicit commissioning and feature dispatch; membership role filtering, message/reaction/pin/poll caches and sequence/method state are account/destination separated. 142 focused checks pass in both sign-in configurations; no PROD operations or engine connection.
- [ ] Real-engine commissioning and signed-in UI/phone acceptance remain blocked on a future engine connection and approved complete authority/removal inventory. Boot registration, engine invitation/admission, remaining cross-subnet calls, encryption and group push are not activated; implementation is tested preparation, not released mixed-engine membership. Details: docs/cloud-engine-mixed-membership.md.

## Real service-call and canister-restore preparation — 12 November
- [x] Six actual notification/Vault authority reads now use bounded cycle-free calls; permission/fence checks retained, digest authority failures remain unavailable. No mutation timeout/retry, encryption or PROD changes.
- [x] Prepared real club/events/queue management snapshot/load and full ACL/inbox/receipt/preference/cooldown readback on disposable canisters; manual main-only native-worker workflow added without deployment credentials.
- [x] Both changed canisters compile; five Motoko permission/native policy files, 58 operational/host checks and 87 frontend tests pass (6 mode skips). Workflow YAML/syntax validated; preview build OK.
- [ ] Real-canister runner execution blocked by sandbox gVisor writeBit=0; native-worker workflow must run after source sync. No canisters installed here, no workflow dispatched, no real restore pass claimed. Full-group actual-format restore and remaining messaging/event/competition reads/mutation outcome contracts are outstanding; this slice is not complete engine compatibility.

## Further engine-independent preparation — 12 November
- [x] Prepared bounded cross-destination local call rehearsals with exact-bound durable unknown-write holds and readback-only reconciliation; no live call-site changes or automatic resends.
- [x] Rebuilt all 17 required services from synthetic encrypted local exports; full decoded permissions, denials, pending work, history, zero/null and destination readback checked. Timing is local only, not live canister recovery.
- [x] Added nine ordered pending stages to the existing downloadable preparation, retaining all release holds and explicit real-engine requirements.
- [x] 48 operational/recovery and 84 frontend checks pass; preview build OK. Scoped architecture and limits documented; no PROD actions, engine connection, encryption implementation or settings saves.
- [ ] Real TEST-group calls/full canister restore require an accepted authenticated live transport not used here; actual engine and signed-in phone acceptance remain unavailable. JS deadlines do not implement IC bounded-wait, and synthetic exports do not certify deployed ledger formats.

## Engine-independent preparation — items 1, 3 and 4 only — 12 November
- [x] Shared closed group installation and pinned upgrade protocols now accept explicit mainnet/engine destinations; initial/minimum fuel is required only for mainnet, and cycles are forbidden on engines. No network deployment or engine encryption changes.
- [x] Added off/on new-club engine-switch rehearsal preserving existing assignments, exact revision binding and the live release hold. No settings, admission or country pins changed.
- [x] Added bounded encrypted local backups, full decoded-content restore drills and one-pass content-free funding warnings; no scheduler, payment, delivery channel or live restore actions.
- [x] 90 focused frontend regressions pass in each sign-in mode, plus 33 operational/journal/recovery checks; changed-file lint and preview build OK. Documented limits in docs/cloud-engine-future-switch.md. Root architecture note skipped because existing user-owned rules exhaust its size budget; scoped architecture notes recorded.
- [ ] Actual TEST-group installation/upgrade and live backup/restore remain unverified: no governor deployment connection or accepted live recovery transport was used. Rental-provider readings/alert delivery, actual engine admission and real-engine acceptance require later engine access and separate opening approval; item 2 remains deferred.

## Deferred Cloud Engine switch preparation — 12 November
- [x] Added a disabled future-engine draft and offline handover download without connecting an engine, changing country pins or moving existing clubs.
- [x] Verified configuration preservation and engine hold: 79 focused checks pass in each sign-in mode; preview build OK. Documented remaining real-engine deployment, encryption/routing and acceptance work in docs/cloud-engine-future-switch.md.
- [ ] Signed-in administrator add/download flow remains unverified because the session is external/unmanaged; real-engine compatibility awaits a future engine connection by design. No PROD changes or settings saves performed.

## ICP carousel repeated startup waits — 12 November
- [x] Reproduced league-blocked complete-team reveal and empty-team resume reloads; team snapshots now save independently and mark unfinished league discovery. First-login team details still required; email path unchanged.
- [x] Initial role discovery joins the existing membership session instead of refreshing a just-opened session; reconciliation retains refreshes. Existing sixty-second approval reuse retained, now full-target-bound; no authorization bypass or stale approval extension.
- [x] Added forty-sample device-only approval/membership/team/league timing; 105 focused regressions passed in each sign-in mode, including failed-before checks; preview build OK. No PROD operations.
- [ ] Measure installed-phone authenticated ICP startup/resume: delegated II session and physical device unavailable here; actual seconds saved remain unverified.


## Stuck GitHub release runs — 11 November 20:45 UTC
- [x] Merge 24091ac's runs were created during GitHub's webhook incident (resolved 20:22 UTC) and never received jobs; cancel and delete both refuse them. Removed the August phantom test run. Netlify gate accepts a fresh push run.
- [ ] Paul merges main into prod again to create fresh release runs, then confirms database, ICP and Netlify complete.

## Email sign-in opens Create Profile — 11 November 09:45 UTC
- [x] Reproduced established email account empty-profile reads being treated as new signup. Missing reads now show recovery instead of Create Profile; newly created accounts retain setup. Initial-session completion no longer clears an active profile read's loading flags; explicit sign-out resets resolution state. All 38 focused email/cache/routing/ICP save checks pass; preview build OK. No live accounts, permissions or database changes.
- [ ] Confirm the affected live email account after promotion: external unmanaged session unavailable; exact live reason for the empty profile read remains unverified. No PROD deployment performed.

## Missing PROD competition Vault helper — 11 November 09:34 UTC
- [ ] Paul explicitly requested immediate PROD application and repeated preflight at 09:42 UTC. Verified the migration tool has no target-project parameter and operates only on connected DEV; cannot apply to PROD or bypass it through GitHub SQL writes. Protected inspection 42997570291 at 09:43:44 UTC still reports exactly public.competition_vault_storage_access(text,boolean) missing; other eight checks pass. No repair or live writes performed.
- [x] Prepared absent-only helper through the migration tool in DEV, with authenticated execution, host-competition matching and existing access-helper delegation. Exact socket-only rehearsal passes signed-out/invalid-host denial, manager/read branching, unchanged definitions on rerun and preserved business rows. Historical migration unchanged; new source held out of automatic replay.
- [ ] Apply the reviewed repair on PROD and verify readback: the migration tool targets DEV only; no supported PROD migration connection is available here. Protected GitHub reads do not authorize bypassing the required migration tool for live SQL writes. No PROD repair performed.

## Run PROD upload preflight before merge — 11 November 09:28 UTC
- [x] Located Paul's accessible GitHub connection and added a standalone protected production catalog-only inspection dispatchable from main; five offline preflight tests and script syntax/read-only checks pass. No release or direct database access attempted.
- [x] Executed protected read-only inspection 42996103653 on synced main f89451f201b46d3173dda1dc652ae69c36084902. PROD log confirms exactly one missing dependency: public.competition_vault_storage_access(text,boolean); all eight other checks present. No migrations, merge, business reads or repair performed.

## Competition upload dependency preflight — 11 November 09:24 UTC
- [x] Added an exact-source-bound nine-object catalog preflight before ALL release writes in safe-apply and full modes. Logs/report name only allowlisted missing schemas, relation/columns, exact function signatures and roles; missing/unreadable evidence holds without repair or helper invocation.
- [x] All 58 focused checks pass, including real credential-free socket-only PostgreSQL, missing function/column, malformed/partial/injected evidence, source drift and complete release orchestration. CI now runs these checks before promotion. Root AGENTS note skipped because existing user-owned rules exceed its size budget; no PROD operations performed.

## Database release failure diagnostics — 11 November 09:13 UTC
- [x] Full owner screenshot confirms the release wrapper hides psql stderr. Reproduced with a credential-free fake psql; added safe allowlisted error categories and stage/file labels without exposing raw SQL, credentials or rows. No connection changes, write retries, approval bypass or PROD operations.
- [x] Protected catalog inspection confirms public.competition_vault_storage_access(text,boolean) is absent on PROD, explaining the competition upload migration failure. Website remains held until a separately reviewed repair and successful database deployment; no repair performed.

## Referee chat stalled document upload — 11 November
- [x] Follow-up: latest preview logs show 57 stuck requests on visibility recovery. Reproduced missing POST storage-list deadline with failing test; listings now join the read timeout/resume registry, including auth retries. Preparation has a separate 60-second bound covering SDK auth/body waits; late reads cannot advance to writes, and the upload queue is released on failure. 52 focused checks pass; preview build OK.
- [ ] Browser reproduction reaches sign-in because email sessions are external/unmanaged; the actual signed-in referee upload remains unverified. No permission changes, automatic uncertain-write retries or PROD deployment made.
- [x] Preview telemetry shows 17 physical-storage listing requests and no file write; reproduced serial whole-club scan in a failing regression. Count independent pages in bounded six-request batches, retaining fresh exact capacity accounting, same-device upload serialization and Storage permissions.
- [x] 38 focused accounting/transport/competition attachment checks pass in default and ICP test configurations; preview build OK. Email attachment test confirms host-scoped transfer and registration before token creation.
- [ ] Authenticated referee-chat upload/message/readback and phone acceptance remain unverified: external unmanaged email session/device unavailable locally. This removes the confirmed scan bottleneck, not proof of the phone's complete upload; no PROD deployment made.

## Melanie — live email Women’s Masters Vault access — 11 November
- [x] Confirmed affected account uses live email sign-in; connected database is DEV, not PROD. DEV Women’s Masters is Pro and has no Melanie role record, so it cannot reproduce her live denial. Inspected DEV Vault policies/access functions without changes.
- [ ] Verify Melanie’s exact live competition role, access response and host entitlement before repairing: user-managed PROD diagnostics unavailable; no PROD credentials accessible. Need her exact warning and competition-role evidence, or authorized read-only PROD access. No permissions, roles, data or code changed.

## Competition chat file uploads — 11 November
- [x] Restored Upload File in competition group chats without requiring a club ID. Documents use the competition host/access lookup, competition grants and metadata; no chat membership or backend permission changes. Paul approved the phone document chooser exception; photo picker unchanged.
- [x] Five upload/access regressions failed before repair; 42 focused checks pass in default mode and 39 in ICP mode (backend-specific skips). Preview build OK. Existing competition Vault upload permissions still apply.
- [ ] Authenticated on-chain upload/message/readback and physical-phone acceptance require a delegated II session/device unavailable in the sandbox. No PROD deployment performed.

## Owner-approved all-member alert release — 24 November
- [x] Recorded Paul's explicit approval; checked live prod source 29da3e1917dd0f45f11118c95791583344e49475 and commissioned sender health; four switch tests passed.
- [ ] Execute the approved governor switch for both LIVE queues: held because prod source still hardcodes generic alert wording and lacks the prepared named-alert/isolation release; latest sender runs are from 10 November. Deployment/promotion must precede activation; no live switch or Supabase/email changes made.
- [ ] Send a message on TEST and confirm readback: no verified Internet Identity TEST session is available; auth-session refuses this user-managed backend, so no chat sent or phone delivery claimed.

## All-user native ICP push rollout — 11 November
- [x] Paul requested progressing beyond his successful open/closed-app self-test; preserve email/Supabase push and native-only scope.
- [x] Identified current PROD recipient allowlist, base-queue-only transport, ten-send invocation cap, missing old-alert cutoff and lifetime 10,000-attempt stop.
- [x] Rollout plan approved; added worker-bound, governor-only activation with persisted new-alert boundary, thirty-minute freshness, safe successful-receipt compaction and bounded multi-batch sender draining. Code upgrades do not lift the pilot restriction.
- [x] Policy/receipt tests and canister compilation pass; 89 focused sender/foreground/lifecycle/tap/isolation checks and four contract-syntax checks pass; both generated contract trees match. Preparation and blockers recorded in docs/icp-native-all-member-rollout-2026-11-11.md.
- [x] 11 Nov 10:19 UTC: TEST real-canister rehearsal run 43002430960 passed on GitHub (stale-alert cutoff, muted-event refusal, pilot refusal for ordinary members, activation without old-alert flood, survives upgrade, disable re-closes). No alert sent, no release authority. iPhone delivery still unverified.
- [x] 11 Nov 10:30 UTC group check: live app's approved routing list (revision 6) has two groups, base and g2; release records show g2 registered CLOSED with no club admission, so all live members sit in base, which the alert sender covers. Live router refuses anonymous group listing, so g2's closed state is from release records, not a fresh live read. Before g2 ever opens, it needs its own fast alert handover (never redirect to base).
- [ ] iPhone delivery: Paul has no iPhone to test; unverified.
- [ ] Protected runner/release execution requires GitHub/governor access unavailable in this sandbox; PROD mapping is absent, group fast-native delivery remains unimplemented pending verified inventory. No all-member activation or PROD changes made.

## Push statistics warning — 11 November
- [x] Paul confirmed phone test alerts work with the app open and closed; keep delivery and email push unchanged.
- [x] Reproduced false statistics denial from an unavailable protected administrator reader; align lookup selection with protection mode, retaining fail-closed protected reads and distinct transport errors.
- [x] Canister administrator/access regressions and compiler check pass; delivery code and email paths unchanged.
- [ ] Actual installed-app statistics readback requires promotion and Paul's II phone session, unavailable locally; no PROD deployment performed.

## ICP team carousel latency audit — 10 November 18:35 UTC
- [x] Read-only PROD comparison confirms all-team/all-league/all-group barrier, club-metadata wait, sequential league visibility checks, mismatched deadlines/retries and fragile saved-card fallback; findings in docs/icp-team-carousel-latency-audit-2026-11-10.md.
- [x] Reproduced two withheld-card waits and 24-hour snapshot expiry; 26 focused default-mode checks pass. Audit only: no runtime, canister, push, permission or PROD changes.
- [ ] Actual installed-phone ICP request timing awaits the affected device/delegated session; supplied preview telemetry is email-mode, not that session.

## Codemagic Android foreground adapter compilation — 10 November 09:23 UTC
- [x] Uploaded log identifies missing Firebase RemoteMessage on the app Java compile classpath. Regression reproduced missing compile dependency; setup now exposes the existing PushNotifications Firebase version with compileOnly, preserving runtime dependencies and email push.
- [x] Nine Android adapter/status-bar/Codemagic setup checks pass; preview build OK. Runtime Firebase dependencies and email notification code are unchanged.
- [ ] Full release compilation requires a new Codemagic build after source sync/promotion; Android SDK unavailable locally. No PROD deployment or phone alert confirmation.

## Approved consolidated production promotion — 10 November 08:35 UTC
- [x] Paul approved starting main→prod promotion of the prepared fixes; preserve production data and email-mode notifications, with no settings copy or wider push rollout.
- [x] Opened GitHub release PR #1453. Reproduced the failed workflow inventory check and corrected stale source types/profile DTO mappings; 165 focused frontend checks, 49 release-control checks, lint and two Android setup checks pass. Preview build OK.
- [ ] Merge PR #1453 only after Lovable sync publishes these repairs and GitHub exact-source checks pass; current main a0093c87 still has failed frontend/release-policy checks. Confirm database/backend/frontend jobs for the merge commit. No production changes yet.
- [ ] Redeploy the ICP purchase verifier after merge and prepare PROD-only native builds; device acceptance remains Paul's phone step, not a completed sandbox check.

## Optional off-chain media and purchase assessment — 10 November
- [x] Investigated source and official provider guidance: GIPHY prohibits partner media caching/proxying under standard rules; permitted thumbnails/owned GIFs are technically possible with audience/size/rights constraints. Apple signed JWS verification could move partly to ICP; Google current-state API verification should retain external credential-bearing transport.
- [x] Findings and recommended order recorded in docs/icp-remote-media-purchase-feasibility-2026-11-10.md. Source ICP verifier is Apple-only and lacks matched-product/app/account checks; no hosted purchase failure claimed. Research only; billing/push/email/live behavior unchanged. Hosting and optional chat-relay assessment postponed.

## ICP-only link-preview generation — 10 November
- [x] Removed the external preview endpoint from ICP-mode requests; reused messaging_domain's existing on-chain HTTPS helper, preserved email-mode behavior, separated metadata/in-flight caches by sign-in mode and lazy-loaded messaging helpers.
- [x] Three regressions reproduced before repair; 16 focused routing/preview checks pass in default mode and all 5 preview checks pass in ICP configuration; preview build OK. Boundaries documented in docs/icp-link-previews-on-chain-2026-11-10.md. Root AGENTS note skipped because user-owned rules already exhaust its size budget.
- [ ] Authenticated II preview/real-website coverage, cold latency and phone acceptance require a delegated session/device unavailable in the sandbox. Source websites/images remain external; no PROD deployment made.

## Club/team logo membership visibility — 10 November 07:26 UTC
- [x] Four regressions reproduced missing logo scope/member-key enforcement. New ICP club/team/request logos now canonicalize to clubs/<club>/logos and require the existing live-membership club key; old URLs, private files and email fallback remain unchanged. Monogram saves reuse the authorized context.
- [x] 53 focused logo/upload/decryption tests pass (7 email/ICP-specific skips); preview build OK. Phone-sized public login renders without page errors/overflow; this is not member-logo acceptance.
- [ ] Physical-phone signed-in upload and second-member viewing require an updated installed app and device access unavailable in the sandbox; do not claim phone confirmation.

## Forward-only ICP upload review — 10 November 07:22 UTC
- [x] Inventoried available new-upload paths; excluded older files, email-only competition uploads and production data changes. Platform creatives are stored inline on-chain; other active uploads use encrypted stores.
- [x] Reproduced three failures; repaired central ICP storage/session fallback and chat-document authority consistency. Default suites: 57 passed/11 mode skips; ICP suites: 30 passed/18 mode skips; preview build OK. Email fallback retained.
- [x] Recorded boundaries in docs/icp-new-uploads-audit-2026-11-10.md. Creation logo paths using club-logos/ lack automatic club grants; best-effort creation can hide logo failure. These are on-chain visibility gaps, not an off-chain byte migration.
- [ ] Authenticated new-upload/readback/decryption on II/native phone remains unverified: sandbox lacks the user's delegated II session and physical device. No PROD deployment or older-file transfer performed.

## Approved settings production release — 10 November 07:19 UTC
- [x] Paul approved moving prepared code to PROD without a manual TEST settings-save step; no arbitrary settings copies or business-data writes authorized.
- [x] Reproduced GitHub's frontend failure locally; replaced the control-character regex with equivalent character-code validation. Lint, all 72 focused notification/settings/routing checks and preview build pass.
- [ ] Consolidated into approved release PR #1453 above; merge after corrected source sync and successful exact-source checks. No merge or PROD deployment made; manual TEST acceptance was waived, not claimed completed.

## Player invite field visibility — 10 November
- [x] Stop auto-scrolling to roles while typing; focus/confirmation now scroll only the sheet, never the window. Name row/input can shrink within available width. Eight invite/search checks pass; preview build OK. Frontend only.
- [ ] Confirm real Android keyboard visibility after an updated app build; authenticated native invite flow unavailable in sandbox.

## ICP foreground phone alerts — 10 November
- [x] Added Android ICP-only system presentation for Firebase-owned foreground receipts, reusing the existing PushNotifications presenter; validates account/backend/ID, checks foreground focus and suppresses duplicate IDs. Both Codemagic Android builds install the adapter. Sender, Firebase service ownership, email paths and shared presentation configuration unchanged.
- [x] Three regressions reproduced missing Firebase foreground events on Android/iOS. DEV ICP now consumes both plugin receive sources, checking current account/mode/lifecycle and suppressing duplicate notification IDs; existing in-app toast receives the event. Email listeners and native/plugin configuration unchanged.
- [x] 36 focused ICP lifecycle/receive/tap/manager and email push checks pass; preview build OK. No PROD deployment.
- [x] 37 focused frontend checks and 5 Android scaffold/configuration checks pass; preview build OK. No PROD deployment.
- [ ] Confirm Android native compilation and foreground/background system pushes plus email non-regression on Paul's phone after promotion and a new Codemagic build; Android SDK/device unavailable in sandbox. iOS system presentation is unchanged, not claimed fixed by this Android adapter.

## Email sign-out login warnings — 10 November
- [x] Reproduced protected email observers surviving explicit sign-out; DEV now retires pages and cancels queries before native push unregister/session removal, ignores late refresh callbacks during logout, and clears user-scoped caches/channels synchronously.
- [x] Regression fails before/passes after; 14 focused logout/routing/diagnostic checks pass. Public ICP login has no blocked reads/runtime errors after 18 seconds; preview build OK. No production changes.
- [ ] Paul's real email logout → ICP login phone acceptance: hosted authenticated checks unavailable (external unmanaged auth), and physical Android session unavailable. The screenshot's exact live request stacks remain unverified.

## Remaining shared settings in ICP mode — 10 November
- [x] Approved PROD routing initialization completed in GitHub run 42773454286 (source 3093fc3baaad429f5958e97a50245812c4148156): protected action succeeded; independent public readback matches the exact two-club routing value. Only the shared routing key was initialized; no deployment or other settings/data writes.
- [x] Fresh PROD canister /auth displays both sign-in tabs with zero Supabase routing-row requests and no page errors. The canister-hosted signed-out routing boundary is resolved.
- [x] Corrected branded-site finding: signed-out hybrid/email discovery may read Supabase; that is expected, not an authenticated ICP settings gap. No branded-host or email-policy changes needed.
- [x] Final shared-settings audit: all active ICP settings readers/writers are on-chain; absent optional values use existing defaults. TEST/PROD public presence inventory complete without copying values. Added same-actor save confirmation after reproducing three failures; no write retry or email-path changes.
- [ ] Final authenticated TEST admin save/refresh/readback needs an II administrator session unavailable in the sandbox; DEV save-confirmation change remains undeployed. Missing GIPHY public key requires the owner's intended value, not a settings copy. No arbitrary PROD settings writes approved or made.
- [x] Audited available ICP settings only; historical media and unavailable external features excluded. Most runtime/admin settings already use on-chain authorities; gaps recorded in docs/icp-shared-settings-audit-2026-11-10.md.
- [x] Reproduced five failures and repaired mounted ICP startup isolation, source-bound runtime settings caches and explicit shared-app admin read/one-attempt write dispatch; email sign-in discovery/behaviour retained.
- [x] 54 focused isolation/routing/legal/sign-in checks pass in default configuration; preview build OK. No PROD deployment or settings writes.
- [x] Follow-up public TEST shared-authority inventory: all 11 reads succeeded; chat recap is false, ten other requested settings are unset. Re-ran 54 focused checks successfully. No PROD reads/writes or configuration copies; details in the audit.
- [x] Read TEST's public routing row through a fresh signed-out browser visit; confirmed both sign-in tabs and the two retained email clubs. Prepared the exact unchanged on-chain routing value and acceptance instructions in docs/test-on-chain-routing-initialization-2026-11-10.md; no invented targets or settings writes.
- [ ] Authenticated ICP settings save/readback requires a delegated II admin session; owner-reviewed TEST routing initialization is needed before removing signed-out hybrid public Supabase discovery. Phone switching requires a physical device.

## Team carousel resume audit — 10 November
- [x] Four regressions reproduced cached suspended refresh, suspended recovery, trial-blocked inventory and redundant league lookup defects. DEV repairs retain cached cards, restart only suspended observed inventory reads after long backgrounding, defer trial badges, reuse authorized full league rows, save canonical snapshots and limit enrichment to visible clubs. Permissions/live services unchanged.
- [x] 42 carousel/Home/Next Up checks pass in default configuration and 41 carousel/native-return checks pass in ICP configuration; mounted carousel and native event flows covered. Preview build OK; public desktop/phone sign-in has no runtime errors or overflow. Audit: docs/team-carousel-resume-audit-2026-11-10.md.
- [ ] Measure Paul's signed-in physical Android resume: unavailable TEST Internet Identity session/device; the reported 20-second delay and actual speedup remain unverified. No PROD deployment.

## Personal-data download on ICP phones — 10 November
- [x] Reproduced the native export using a blob anchor instead of a phone file; reused the existing native cache/share path for JSON, preserving caller authorization and email exports. Browser URLs now remain alive for 30 seconds; failed starts release them immediately.
- [x] 51 focused account/file tests pass across both modes; actual browser helper downloads valid nonempty JSON without page errors; preview build OK.
- [ ] Signed-in real ICP export and physical Android/iOS saving remain unverified; need a promoted new app build and Paul's phone. No PROD data or service changes.

## Native push wake reliability — 10 November 02:14 UTC
- [x] Added one content-free retry after 5 seconds and an ICP-owned 60-second backup check with rotating scans capped at 200 rows; idle/unconfigured queues do not call the sender. Paul-only LIVE allowlist, sender reservation authority and Supabase-mode delivery unchanged.
- [x] Wake policy and receipt Motoko tests pass; complete notification_queue source check passes; 30 isolation/PROD recipient/self-test checks pass. No interface or persisted-state changes.
- [ ] Activate on LIVE through main→prod code promotion and deploy the previously prepared immediate-reply sender; verify failed-wake recovery and receipt on Paul's phone. This turn made no deployment or live configuration changes.

## Chat access message — 9 November 22:35 UTC
- [x] Group chats now say "You don't have access to this chat" instead of "No messages yet" when the server refuses the messages: Supabase answer taken from `can_access_chat_group` (the same rule that hides the rows), on-chain answer from the canister's own refusal. Six access tests pass, preview build OK. All 104 live chats use a membership mode the rule understands, so only people who genuinely cannot read the messages see it. No permission, data or PROD changes.
- [ ] Confirm on Paul's phone after the next build/deploy: needs his signed-in session; email and Internet Identity chats both need a look.

## Competition admin leaving — 9 November 22:28 UTC
- [x] Additive missing-action repair applied on TEST; 6 disposable SQL permission tests and 6 frontend tests pass, preview build OK. Exact-role removal, owner protection and other roles preserved; existing chat triggers untouched. Anonymous execution refused; signed-in execution allowed without elevated identity. No live role/data changes.
- [ ] Live deployment and authenticated phone acceptance require approved PROD promotion; screenshot reports PGRST202, while TEST already has the final action.

## Native push continuation — 9 November 20:43 UTC
- [x] TEST notification-only check 42696315737 and update 42696751410 succeeded on synced main a9e2cad6a69ae3dd6ddf07e8e6e3e6c0239837b2. Both selected TEST modules, photo-key preservation, g2 routing snapshot and published fingerprints verified. 33 deployment tests and 36 sender tests pass. No PROD changes or manual alerts sent.
- [ ] Continue separately approved Paul-only PROD sender setup after main→prod promotion includes the verified notification changes; deploy and commission the isolated live sender, then obtain Paul's phone receipt/latency confirmation. No app deployment or phone acceptance occurred during the TEST update.

- [ ] All-users native push (Paul "start" 10:20 UTC 9 Nov): (1) live alerts all sit in the base group since g2 is closed, so no extra group coverage is needed yet; (2) a phone token now moves to the newest account that signs in on it (compiles; needs TEST update); (3) alert settings are already re-checked right before each send. Next: TEST update, faster Supabase sender, iPhone setup, staged rollout.

## Live Android sign-in routing report — 9 November 08:42 UTC
- [ ] Investigated Paul's installed LIVE Android /auth screenshots: reproduced restored II session selecting email under the default placement rule (two regressions fail before repair). DEV candidate retains restored II routing without a URL choice while keeping active email sessions and explicit email choice unchanged. All 58 focused auth/routing tests pass; preview build OK. Live phone reproduction/release acceptance still requires Paul's device and a separately approved new Android build. No live changes; push work remains separate.

## Minimal Supabase transport, ICP-owned notifications — 9 November 05:35 UTC
- [ ] Proceed 08:30 UTC: workflow is synced on main a9743489, but GitHub dispatch rejected job-level runner.temp (HTTP 422) before any job ran. Moved the temporary tool path into the preparation step using RUNNER_TEMP; retry the corrected synced workflow and inspect disposable evidence. Installation lineage/receipt erasure, private endpoint/wake commissioning and native TEST phone acceptance still block activation. No send or live changes.
- [ ] Proceed 07:46 UTC: added manual main-only disposable native-queue lifecycle workflow using existing compiler prefetch/PocketIC tooling; 15 tooling and 36 isolated push tests pass. Sandbox host probe correctly refuses incompatible memory tracking; GitHub source read still lacks the new workflow, so replica execution awaits sync. No commission, endpoint, alert or PROD/Supabase delivery changes. Remaining: replica run, installation lineage/receipt erasure, private endpoint/wake commissioning and native TEST phone acceptance.
- [x] Proceed 07:23 UTC: corrected main 02c32fca484f26b7001004d397f7351193d2a5fd synced. Read-only messaging check 42579262944 and notification_queue-only check 42579285519 both passed, proving authenticated download/unpacking repair in CI. Scoped upgrades 42579852019 (messaging) and 42580696979 (notification_queue via existing browser_push_test scope, no browser activation) both succeeded; all four selected TEST modules, original photo-key preservation, routing snapshot and published fingerprint readbacks verified. 74 focused deployment tests pass. No hosted endpoint, worker commissioning, alert or PROD changes; native sending remains unconfigured. Finish existing protocol/lifecycle/endpoint prerequisites and obtain a native TEST device before activation or phone acceptance.
- [ ] Proceed request 06:15 UTC: both new read-only checks on 432419476e6b206489a01c906dd53e0843055c22 (42571994904 notification_queue, 42571997281 messaging) failed at artifact build before live checks/install. Notification log proves authenticated downloads/checksums now pass, but tar selected moc while archive uses ./moc. Fixed extraction to accept exactly one root moc or ./moc, extract bytes without archive paths, write regular executable; regression reproduces old failure and passes corrected extraction, 46 focused tests pass. Revised code awaits automatic sync/new check dispatch; do not rerun old source. No upgrade, activation, alert or PROD changes. Endpoint/authority lifecycle and native TEST-device acceptance remain prerequisites.
- [ ] Proceed request 05:54 UTC: both TEST checks and their one retry failed before live checks/install due GitHub release downloads returning 504 (notification compiler 1.14.0, motoko-v5.1.0 and rust-v3.3.0 recipes). Added TEST-main-only authenticated API asset prefetch with checksum validation into verified ICP CLI 1.7.0/Mops cache layouts, preserving all versions; 32 unit/release tests pass and JS syntax passes. Public API asset verification here hit rate limit; actual authenticated CI prefetch remains unverified and requires synced revised source/new check runs. No upgrade, sender activation or alert, PROD unchanged.
- [ ] Paul approved TEST deployment at 05:50 UTC. Verified main source 58efedb595ec31e9b0b973efd60377721e30fcaf in Ignite-Club-HQ/ignite-club_hq-prod (main is DEV; repo name is not environment). Dispatched READ-ONLY notification_queue check 42569694727 and messaging check 42569696898; first running, second serialized pending. 24 focused transport/authority tests pass. No upgrade, endpoint, worker commissioning or send performed; inspect completed reports and exact hashes before upgrading disabled candidates. Remaining activation and TEST phone blockers above still apply.
- [ ] Paul requested TEST activation and phone alert at 05:48 UTC. Read-only live TEST query confirms native_push_configuration is not deployed (IC0536); no endpoint exists and source commissioning/receipt lifecycle tests remain unfinished. Installed phone app was last confirmed PROD, not TEST; do not adopt PROD tokens or change PROD routing to produce a TEST result. No activation/send performed.
- [x] Added initial isolated transport/ICP authority adapter, default-unconfigured TEST-base native reservation/settlement receipts, legacy handover refusal and fresh chat mute/access method. Firebase credential path verified without sending; both services compile, receipt policy assertions and 17-contract drift check pass. Dedicated app-owned TEST signing secret saved; existing TEST seed absent from repository/environment inventories. No public endpoint or activation. Details in docs/dev-icp-supabase-native-sender-2026-11-09.md.
- [x] Final focused batch: 59 tests pass across seven transport/authority/native notification files; Deno module checks and Motoko receipt assertions pass. No hosted endpoint, native TEST send or real-device latency measurement.
- [ ] Complete installation-generation lineage, receipt erasure/snapshot integration, real replica concurrency/upgrade tests and private hosted endpoint before commissioning; candidate is TEST base only and does not authorize deployment/phone-success claims.
- [ ] Wire non-blocking ICP wake and bounded ICP-owned recovery; verify exact TEST worker authority and exclusive handover before activation.
- [ ] Verify native TEST queued alert/inbox/tap and measured latency before any live-delivery changes; device acceptance and authorized commissioning required.

## Fast native ICP push scope — 9 November 2026
- [x] Prepared pinned upstream warning-redaction patch (Paul requested 05:17 UTC); original extracted queue-full block reproduces unsafe Debug formatting, patched block passes two credential-free Rust cases and preserves metrics. Evidence in docs/icp-warning-redaction/README.md; no full replica build/upstream submission/deployment or Firebase use.
- [ ] Verify that patch on protected `re2t4`: blocked on upstream acceptance and NNS infrastructure rollout plus supported runtime attestation. Fresh public telemetry still reports original GuestOS revision on all seven TEE-active nodes; Ignite canister controllers cannot upgrade public subnet replica/GuestOS. No TEST alert sent; live delivery unchanged.
- [x] Compared warning-log workarounds (Paul requested 05:14 UTC): newer upstream retains sink; source redaction is best ICP-only route, provider-enforced `error` logging suppresses this warning before formatting but public-subnet availability is unverified. Full-send external relay keeps Google credentials off ICP if separately approved. Encryption/throttling/WIF/outcall mode alone do not resolve it. Findings in docs/icp-native-push-options-2026-11-09.md; no runtime/live changes.
- [x] Investigated credential protection during use (Paul requested 05:10 UTC): refreshed all seven TEE-active nodes; exact reported GuestOS source places TLS inside GuestOS, but independently checked queue-full warning path can serialize request headers/body into replica logs. Node challenge-response attestation exists; no working public report retrieval/verified membership route obtained. Findings and pinned source in docs/icp-protected-hosting-verification-2026-11-09.md. Research complete, security acceptance NOT granted; no keys/deployment/send or Supabase/PROD changes.
- [ ] Obtain upstream credential-safe logging/release evidence and supported fresh runtime attestation before TEST sender provisioning. Blocker belongs to ICP infrastructure, not Ignite's canister; encrypted stored keys do not remove warning-log exposure.
- [ ] Build an isolated sender on the protected subnet and run one native TEST alert end to end (Paul requested 05:06 UTC). Implementation checkpoint completed: public target/deployment guidance and official memory/disk/upgrade protection confirmed, but provider-supported exact attestation, secure credential provisioning and outgoing TLS protection remain unavailable/unverified; recovery exceptions require more than measurement-only approval. Blocked before keys/deployment/send, not completed. Details in docs/icp-protected-hosting-verification-2026-11-09.md. No live delivery, existing-service moves, Supabase changes or recurring activation.
- [x] Protected-hosting inventory verification (requested 04:59 UTC): public API identifies `re2t4` as public/confidential/SEV-enabled; all seven listed nodes report TEE-active and UP. `x4jtx` is authorized-only; current TEST queue's `e66qm` subnet reports SEV disabled. Findings in docs/icp-protected-hosting-verification-2026-11-09.md. Inventory is not independent attestation; exact runtime/outcall/recovery guarantees and credential-safe authorization remain held. No deployment, keys, data moves or Supabase/PROD changes.
- [x] Investigated all material authorization/hosting categories after Paul's 04:56 UTC request: protected ICP/engines/private networks, vetKeys/threshold/WIF, isolated existing-host adapter, keyless Google adapter, serverless/always-on hosts, confidential external workload, gateway/token broker, GitHub OIDC and native alternatives. Findings saved in docs/icp-native-push-options-2026-11-09.md. Old payment-handler push-kick is not safe to activate unchanged; no services, credentials or Supabase/PROD behavior changed.
- [ ] Paul requested ICP-only native push implementation at 04:51 UTC, explicitly preserving the Supabase-only push method. Existing implementation/feasibility audit confirms the direct ICP sender still lacks verified protected Firebase authorization. Held on the approved plan's credential-protection prerequisite; no keys uploaded, external hosting provisioned, services deployed, queue mutations or sending activated.
- [ ] Build Firebase authorization protection on ICP (requested 04:54 UTC): official documentation and workload-registry audit confirm software-only encryption, threshold signing and federation do not establish secrecy of usable Firebase credentials from replicas. Blocked on an independently verifiable provider-supported confidential ICP target, including outgoing TLS and lifecycle protection; no such target is verified or provisionable through current project tools. Detailed finding saved in the existing feasibility note; no credential/runtime/Supabase/PROD changes.
- [x] Paul prefers no Render; prioritize ICP-hosted feasibility and keep external hosting an unapproved fallback, not the recommended implementation. Firebase phone delivery remains necessary.
- [x] Approved-plan read-only feasibility: Google federation supports ES256 and ICP's interface includes P-256, but bearer-token protection and an enabled deployment key remain unverified; findings recorded in docs/icp-native-push-feasibility-2026-11-09.md. No service or credential changes.
- [ ] ICP-only implementation held on verified protected-subnet/credential handling and an approved isolated TEST Google authorization route; do not upload live keys or activate sending to bypass these dependencies.
- [x] Scoped an ICP-hosted sender alternative without Render/GitHub delivery; single-request HTTPS is supported, but secure Firebase authorization remains unresolved. Plan requires protected/keyless TEST feasibility before implementation, measured latency/cycles and exclusive handover; no live activation or credential changes.
- [x] Explain the recommendation in plain English: a small continuously running sender replaces GitHub's scheduled wait; paid hosting required, seconds-scale target unmeasured.
- [x] Scoped one paid always-on worker with a cheap protected ready-work query, existing ICP authorization/Firebase delivery and exclusive handover. Target 3–8 seconds, not measured; TEST native evidence and hosting cost approval required. Supabase unchanged; no activation.

## Empty ICP team carousel — 9 November 2026
- [x] Reproduced serial role→player-league discovery; started the independent caller-authorized reads together. Thirteen carousel tests pass, including confirmed-empty, league-only and failed-inventory cases; preview build OK. No PROD changes; real Android delay remains unmeasured.
- [ ] Verify Paul's authenticated Android empty-team startup after a tested release; physical device/session required.

## Club-service fuel investigation (DEV only, 9 November 2026)
- [x] Prepared and dispatched disposable local TEST experiment 42551549182 on main 4799770b; probe compiled and 14 focused tests pass. Sandbox IC memory-tracking compatibility fails, so replica measurements use the native Linux GitHub worker. Verified compiler helper immediately reinserts failed timer dispatch; historical PROD causation remains unproven.
- [x] First GitHub experiment compiled successfully but stopped at missing subnet-state configuration before any measurement. Corrected and verified against the installed library; 15 tests pass. Idle sampling now respects 30-second recurring expirations. No fuel result or service-fix claim.
- [x] Corrected isolated run 42552280176 succeeded on main 993d364a at 02:42 UTC. Low-balance probes show cost amplification with zero completed callbacks in three cases; this is a candidate, not historical PROD causation. No deployed balance/settings changed.
- [x] Twenty-minute idle measurement: unchanged empty club consumed 1,253,040,541 cycles, matched timers 1,247,957,161, no-timer control 1,976,200. Callback counts 40/20 verified; evidence and interpretation saved in docs/dev-club-fuel-investigation-2026-11-09.md. Fifteen setup tests pass.
- [ ] Paul confirmed proceeding at 02:39 UTC. Safe service repair remains blocked on representative deployed balance/request/timer-failure evidence or equivalent disposable state/settings reproduction; local idle results alone do not establish the historical cause. No live deployment or production changes authorized.

## ICP email notification availability (DEV only)
- [x] Removed ICP email controls from member settings and admin report; blocked email preference handlers in ICP, including mode changes. Supabase save/report branches unchanged. Twelve tests pass in each backend test mode; preview build OK. No service/settings/PROD changes.
- [ ] Confirm on Paul's signed-in TEST account after frontend deployment; delegated Internet Identity session/device and canister deployment are unverified.

## Live native ICP push — Paul only (8 November 2026)
- [x] Added manual Paul-only native self-test using the existing protected sender; 39 focused tests pass, including one-device/native-only selection, unexpected-owner refusal, no-device, and uncertain-send no-retry checks. No queue writes, pruning, canister upgrades, Supabase changes or recurring activation.
- [x] Verified merged PROD 9e3c458f and dispatched manual Paul-only self-test 42558548142 on 9 November at 03:50 UTC; completed successfully, log confirms `accepted_by_firebase; Firebase accepted 1`. Selected one registered native device; no ordinary queue processing or recurring activation.
- [x] Paul confirmed the single native test alert reached his Android phone. This direct transport probe intentionally created no in-app notification row; ordinary queued delivery and iOS receipt remain unverified.
- [ ] Repair and verify the reported error when tapping the native test alert. The screenshot has no expanded error details or native stack trace; the exact failure remains unconfirmed. No device/session available for reproduction.
- [x] Manual run 42557719358 on 9 November completed with no pending notifications; recurring delivery disabled again. No notification sent.
- [x] Paul chose native-only push, live app limited to his account. Live sender now requires a recipient list (Paul only), unlocks the stored encrypted key, skips alerts older than 30 minutes. Recipient, queue and Firebase project settings saved in GitHub. 27 sender tests pass.
- [x] Firebase secret confirmed saved; merged PROD sender verified on 548149f0. Account-only manual run 42457013641 completed: claimed 1, delivered 0, failed 0, no-device/skipped 1. Recurring delivery disabled again after dispatch; Supabase push unchanged.
- [ ] Confirm a fresh eligible notification for Paul and native phone registration, then run another approved account-only send and confirm phone receipt. The first run's combined no-device/skipped count cannot distinguish an old/non-listed alert from missing device registration; no delivery is confirmed.

## ICP native push isolation (DEV only, 7 November 2026)
- [x] Added receive-only Enable test alerts in TEST ICP browser Settings; address stays in mounted memory and can be copied for one manual Firebase alert, without hosted sender/queue registration. Twenty-three focused tests pass; preview build OK and isolated worker HTTP 200. Supabase/mobile controls and PROD unchanged.
- [x] Phone screenshot confirms published TEST button but missing build-time web settings; added a TEST-card-only fallback containing the four saved public Firebase web fields, never server credentials. Published update and phone registration still need confirmation.
- [ ] Publish the updated TEST website and verify Paul's Internet Identity phone registration and manual alert receipt; no delegated phone session available and no alert sent yet. This tests browser reception only, not automatic ICP delivery.
- [ ] Paul approved a new securely generated TEST-only sender key on 8 November; finish single-alert authorisation/publication and phone acceptance without recurring delivery or Supabase/PROD changes.
- [x] New dedicated TEST browser signing secret generated and confirmed saved; isolated sender accepts the opaque secret with in-memory signing derivation. Twenty-two focused tests pass and preview build OK. No legacy/PROD keys used.
- [ ] New sender still needs secure governor authorisation limited to the browser test and successful hosted publication. Publication retry on 8 November again returned an internal error with no function deployed; no alert sent. Do not grant the general worker role as a shortcut: it also permits ordinary queue/device access. Existing key-transfer workflow cannot authorise the new hosted identity.
- [ ] Set up isolated DEV ICP phone-browser registration and a single self-test alert after Firebase web setup; verify deployed device/worker authority first, then require Paul's phone permission and delivery readback. No Supabase or PROD changes or recurring activation.
- [x] Minimal one-shot implementation prepared: separate expiring caller-owned ICP record, existing-worker atomic claim/settle, dedicated hosted function and Settings controls. No normal queue recovery/claim, device-token adoption, scheduler or legacy handover needed for this isolated test. Twenty frontend tests, thirty-five upgrade/handover tests, Motoko policy checks and 17-contract drift check pass; preview build OK.
- [ ] Activate the one-shot TEST path using the newly approved dedicated hosted key, not the failed legacy transfer (run 42436537667). Hosted publication continues to fail with an internal error and nothing deployed. TEST canister/frontend deployment and real phone registration/send remain unverified; TEST frontend GitHub Firebase public variables also need setup.
- [x] Prepared dedicated Firebase browser registration adapter and messaging worker, with no startup registration or legacy Firebase changes; 24 frontend and 8 handover tests pass, worker serves JavaScript and Firebase imports return 200. Adapter deliberately remains unwired: missing durable account/device authority and exclusive TEST sender handover block safe activation. No phone registration, TEST send or canister deployment occurred.
- [x] Firebase web setup saved through reconnect; all four public web configuration variables are present. Sending credentials remain server-only. This verifies configuration presence, not registration or delivery.
- [x] Paul selected TEST phone-browser testing on 8 November, not native builds or a PROD trial. Firebase connection is linked and accessible in this session and targets ignite-club-hq; this does not verify access from Paul's other Lovable login or delivery.
- [ ] Resolve reported Lovable project access under paul@igniteclubhq.app: Paul confirmed that login cannot open the project. Current-session Firebase link/access is valid; other-login project/workspace permissions and exact error remain unverified. Invite the account through project Share; if an explicit connection-access block appears, grant Can use in the connection's Sharing. No credential changes.
- [x] Rechecked setup at 22:57 UTC: Firebase gateway connection is linked/access-approved; hosted secret names confirm no TEST queue signing key. Two focused audits identify atomic device attempts, exclusive installation ownership, fresh chat mute checks and legacy TEST recovery fencing as missing. No registration/endpoint/send/deployment enabled.
- [x] Paul approved TEST-only handover. Prepared direct existing-key provisioning workflow with no overwrite/no activation, TEST legacy execution gate (variable not set), and isolated atomic begin/conditional-settle delivery contract with concurrency and lost-settlement regressions. No hosted key transfer, runner stop or send occurred. Details: docs/dev-icp-push-handover-2026-11-07.md.
- [ ] Complete integrated durable ICP installation/device generations, source attempt/epoch fences, fresh mute authorization, native registration and hosted orchestration; not implemented. Keep activation held until these contracts, authorized key/grant readback and exclusive runner handover are verified. Real Android/iOS dual-mode acceptance requires DEV builds/devices.
- [x] Prepared isolated Supabase Firebase transport without an endpoint/scheduler: DEV host/account/mode validation, generic payloads, single bounded request, provider-status preservation and ambiguous-acceptance hold. Six new transport tests plus six existing per-device tests pass; no real send/deployment or email/PROD change.
- [ ] Secure TEST worker handover: project secret list lacks its signing key and GitHub cannot return stored plaintext; needs authorized server-to-server handover or reviewed new-worker commissioning, never a key printed in chat/logs. Queue/device fencing and runner handover remain prerequisites.
- [x] Paul selected a separate Supabase-hosted sender for DEV ICP push on 7 November. Linked his saved Firebase connection and verified the generated app credential path (HTTP 200, verified), without sending anything or changing existing FCM secrets/email handlers. Assessment: docs/dev-icp-supabase-sender-2026-11-07.md.
- [ ] Implement/activate isolated Supabase sender: blocked on securely provisioned granted TEST worker identity, durable per-device attempt journal/ownership/current mute authorization and exclusive runner handover; no sender or schedule deployed. Retain ICP registrations/queue/authorization and do not overlap GitHub recovery.
- [x] Audited email/Supabase push, shared native ownership, ICP queues/producers and both delivery runners before runtime changes. Assessment: docs/dev-icp-push-isolation-2026-11-07.md. Existing 45 push/launch tests pass; no runtime, canister, hosted, credential or native changes.
- [x] Prepared commissioning-disabled DEV ICP native lifecycle/taps and guarded shared entry points with Paul's approval; legacy email/PROD paths remain intact. Added offline per-device delivery core with generic payloads, bounded retries and uncertain-send holds. 77 focused tests pass in both backend test modes; preview build OK. No canister/native/Supabase/PROD deployment or configuration change.
- [ ] Finish server-side installation ownership/permission status/revocation, current mute/device/category policy and fenced per-device queue recovery with live gateway adapters as one integrated commissioning batch; external hosting/credentials and DEV native acceptance are unavailable. Native registration stays disabled; no delivery claim.
- [ ] Verify current DEV queue inventory and worker grants after secure provisioning. Firebase is now connected and Supabase hosting selected; draft transport is tested but not deployed. Do not enable the stale Supabase push-kick or concurrent recovery workers. DEV messaging no longer invokes the stale Supabase drain.
- [ ] Demonstrate Android/iOS ICP delivery plus unchanged email/Supabase delivery across foreground/background/closed, taps, multiple devices, rotation/revocation/mutes/preferences and account switching. Physical DEV native devices/builds and authenticated sessions unavailable; Codemagic remains PROD-only. Not complete; no PROD deployment.

## Gallery notification refusal (DEV only, 7 November 2026)
- [x] Screenshot confirms saved photo with a refused announcement. Traced media_metadata → club_domain → notification_queue: backend verifies uploader membership, owned team, reciprocal gallery authorities and eligible audience; no browser-selected recipients. Refusal text is collapsed to `refused`, so the screenshot cannot identify which check failed. No permission, wiring, data or production changes.
- [x] Found and repaired a concrete TEST upgrade omission: only media_metadata.set_gallery_authorities ran, while the club's new reverse galleryMediaAuthority migration defaults to null. Upgrade runner now assigns the exact owning-group reverse link too; both calls are journaled and stop on refusal/unknown replies. Forty-two policy/regression tests pass. No backend permissions, photo data or PROD changes.
- [ ] Apply the prepared repair to DEV through authorized governor execution and verify a new upload's notification readback. Existing photos/uncertain announcements must not be replayed. Source sync/release and delegated upload acceptance remain unverified; screenshot cause is consistent with the omission but exact deployed refusal remains unconfirmed.

## Cold first-open chat repair (DEV only, 7 November 2026)
- [x] Source-traced all four chat paths; reproduced duplicate page calls and redundant mount invalidation. Identified sequential DM profile/reaction waits and the team's additional 1.5s banner gate. Real slowest ICP operation remains unmeasured.
- [x] Focused repairs: account/full-target/page-bound in-flight reads, active mount-read reuse, DM progressive text/parallel enrichment, 25-message DM limit shared with warming, remove team banner message gate, keep authorized messages visible during profile settling; operation-only actor/dispatch timing ledger. Existing destination permissions/routing checks unchanged. 153 tests pass; preview build OK.
- [x] Thirty deterministic uncached DM benchmark samples: first-text median/P95 2600/2600→600/600ms under fixed synthetic delays, not real network evidence. Public desktop/mobile sign-in checks: no runtime errors/overflow. Details in docs/dev-cold-chat-opening-2026-11-07.md.
- [ ] Authenticated startup/never-cached and cached UI flows across all four types, real ICP operation rankings, Android cold median/P95 and deployed DEV acceptance: blocked on delegated DEV Internet Identity session/physical device. No performance-target or deployment claim; PROD untouched.

## Next Up RSVP repair (TEST only, 7 November 2026)
- [x] Selected adult RSVP appears immediately while saving in the background; acknowledged row updates before supplementary refresh, failed saves reveal the previous answer, and no automatic retry. All 10 mounted card tests pass (four new regressions failed before the repair); preview build OK. No backend or PROD changes. TEST canister deployment and Paul's phone acceptance remain unverified.
- [x] Reproduced prefixed-account save rejection in the mounted card; normalized and verified the signer for self/child saves, added one-attempt routing and private diagnostic logs. Mounted save/readback, denied-save/no-fallback and account-switch regressions pass; permission checks unchanged. Preview build OK. This reproduction does not establish that Paul's phone failure has the same cause.
- [x] Deploy audited RSVP backend repair on TEST: read-only check 42397361622 passed for source a919237931c28eceb71702fca0a03a77244a9ad5; events_pitch upgrade 42397706521 completed successfully at 17:50 UTC, verified all six selected modules across both TEST groups and published/read back fingerprints. No frontend deployment or PROD changes.
- [ ] Verify signed-in TEST save and readback on Paul's phone: blocked on his delegated Internet Identity session/device; exact phone refusal and real save timing remain unverified. PROD untouched.

## Reverted TEST carousel crash — 7 November 2026
- [x] Reproduced the exact initialization crash in three component regressions; fixed only the timing callback's skeleton/empty-return inputs, retaining Paul's reverted loading behavior. Nine carousel/recovery tests pass; preview build OK. PROD untouched.
- [x] TEST deployment 42362790648 succeeded for repair commit fb44c0df on main at 10:13 UTC. Public TEST serves live-index-DJEskhsI and MyTeamsPremiumCarousel-CzISABkV; inspected callback uses initialized skeleton/display inputs rather than later card arrays. Reverted loading behavior retained; PROD untouched. Paul's signed-in phone acceptance remains interactive.

## Cold thread opening investigation (DEV only, 7 November 2026)
- [x] Instrument query attempts, failure categories and fallback durations including stale-sequence/write-fence paths; late enrichment reports independently and first-message logging waits for paint. Cold/cache classification uses actual read path, not prior visits.
- [x] Four ICP thread loaders return core pages without enrichment; skip duplicate mount invalidation during active fetches, remove duplicate team manual refresh and banner wait. Account/target-bound in-flight reads and bundles; account-change/refusal retirement preserves transient-error caches. Mount freshness and permissions unchanged.
- [x] Investigated backend scans and membership query dependency; public DEV base messaging/club dashboard metadata reports the same subnet. Group placement and per-query load remain unverified; no backend/PROD changes. Details: docs/chat-cold-opening-dev-2026-11-07.md.
- [x] 108 targeted tests pass in ICP mode; public preview reaches sign-in with zero runtime errors and preview build OK.
- [ ] Authenticated four-thread UI acceptance and at least 30 genuinely cold Android opens: blocked on physical Android device and delegated Internet Identity session. No cold before/after performance result or TEST canister deployment is claimed.

## Event editing routing warnings (TEST only)
- [x] Reproduced all four edit-form reads reaching Supabase under Internet Identity; routed duties, club subscriptions, member roles and saved event locations through their existing authorized scoped ICP readers. No mutation, permission or PROD changes.
- [x] Routing regressions fail before and pass after; added denied-roster/no-fallback and club-scoped profile-enrichment checks. Seven related test files pass in both modes; preview build OK.
- [ ] Confirm the four warnings no longer recur on Paul's TEST phone after frontend deployment; requires his Internet Identity session/device. These screenshots show routing warnings, not the cancellation member-count failure, which remains unverified.

## Paul's production app-admin access — 6 November 2026
- [x] Paul supplied his exact production website sign-in ID. Prepared production-only check/grant workflow for that login with encrypted existing governor key, bounded existing-account lookup and identity/insights readback; five permission tests passed and workflow YAML validated. No club memberships or identities are changed.
- [x] Production read-only check succeeded (run 42174631808); owner-approved grant run 42174718425 completed successfully on prod with exact-account identity admin and both insights admin readbacks enforced. Only Paul's confirmed existing login was granted; no identity links, club memberships or other users changed. Website/assistant session refresh remains Paul's interactive confirmation.

## TEST alternative-address assistant identity — 6 November 2026
- [x] Paul accepted ICP MCP App Operator Terms v1.1 as authorised operator for TEST discovery publication.
- [x] Prepared DEV-only discovery for ignite-club-launchpad.lovable.app, declaring existing DEV canister identity and exact DEV services; 3 isolation tests passed, local HTTP files verified, preview build OK. No PROD/sign-in changes; public URL still requires TEST publication.
- [ ] Publish TEST website and compare a fresh ChatGPT/Claude connection against Paul's existing TEST account; external publication and interactive Internet Identity required.

## ICP home carousel — 6 November 2026
- [x] Removed serial team→league discovery and club→trial waits; shared in-flight club reads. All three delay regressions failed before and passed after; 24 home/carousel tests passed in each backend mode. Preview build OK; no PROD changes.
- [ ] Verify signed-in ICP carousel on a real device after merge; requires an Internet Identity session/device.

## PROD settings promotion — 5 November 2026
- [ ] Live repair (run 42141334879) stopped before any write: g2 record read from wrong branch. Fixed and rehearsed; waiting on next main→prod merge, then confirm Events and Media load on igniteclubhq.app.
- [x] Real replica settings test passed on GitHub after ordering fix. Earlier: run 42139076566 installed all four real services and reproduced the exact protection conflict, then failed only on settings-array ordering during repaired readback. Test now uses the production order-independent commitment, with a regression rejecting changed/missing/duplicate settings; rerun awaits synchronized source. No PROD access; full replica acceptance remains unconfirmed.
- [x] Executable offline rehearsal complete: 26 tests passed; reproduced and fixed blob-store upgrade arguments and final unchanged-service drift detection. Workflow YAML valid; no PROD calls. This is not replica/live events acceptance.
- [x] Built and tested allowlisted PROD settings compatibility across base and g2; preserves data, keys and separately approved feature switches. No PROD execution; exact running artifact required before repair.
- [ ] Verify authenticated events loading on igniteclubhq.app after the tested promotion reaches prod; requires merged source and an Internet Identity session.

## Current pre-merge verdict — 5 November 2026 triple-check
- [x] Phone-app compatibility audit of the 8 planned PROD DB changes: 7 safe for current iOS/Android apps; email-signup check risk LOW (invited members sign up via website first; login unaffected). Paul accepted 5 Nov — all 8 ride the merge. Saved: docs/release-review/phone-app-compat-audit-2026-11-05.md. No PROD changes.
- [x] Paul approved the currently missing club plans, small and growing, at 04:10 UTC on 5 November. Exact structural SQL/hash recorded in docs/release-review/club-plans-owner-approval-2026-11-05.md; no PROD execution.
- [x] Plan additions confirmed on PROD: Paul ran the ALTER TYPE and the readback on 5 Nov ~04:30 UTC shows all five values — starter, standard, unlimited, small, growing. Existing six-migration automated approval remains unchanged.
- [ ] Consolidated batch complete where possible: policy/profile/publication fixes tested; final GitHub source check waits on synchronized commit; public PROD routing read returned zero rows and needs owner-approved access repair; competition-news function/policy bodies need bounded read-only target evidence. See docs/release-review/merge-unblock-five-steps-2026-11-05.md. No production changes.
- [x] Rechecked exact six approved database migrations: 39 safety tests, 2 signup rehearsals, 24 competition and 12 invitation/welcome rehearsal tests passed; 45 original hashes/inventory valid. No PROD execution.
- [x] Repaired the source of the 68 website diagnostics: renamed only TypeScript principal parameter labels in both generated trees (20 files); syntax regression now passes, topology/drift/lint/runtime checks pass. Release rerun: 96/97 tests pass (existing workflow-env-names failure); 24 competition + 12 invitation/welcome rehearsals pass. No PROD changes. Evidence: docs/release-review/website-source-errors-fix-2026-11-05.md.
- [x] Product TypeScript and lint: fixed locally (0 type diagnostics, lint clean; secure-sign-in routing tests 1,294 passed). The group-result combine step is now typed through a shared `mergeListsById` helper instead of loose typing. GitHub confirmed on commit 41aabbde (5 Nov 04:02 UTC): frontend, rust-canisters, deploy and auth-release-policy all success.
- [x] Resolved both signing-key workflow branch assertions; replaced obsolete unconditional PROD PR hold with complete offline six-approved-source validation. Actual target ledger/promotion/publication gates untouched; 108 focused release tests pass.
- [x] Supabase profile compatibility: legacy fields save without country; optional country is probed independently and only exact missing-column rejection permits one fallback. Country cache not updated on fallback. 9 helper tests + existing auth/news tests pass; authenticated hosted save remains unverified (external unmanaged Supabase session).
- [x] PROD signed-out routing: Paul confirmed applying the scoped visitor policy on 5 November. Repeated the same anonymous live read: HTTP 200 with exactly one backend_routing_config row; unrelated keys return HTTP 200 with zero rows. Settings retain Supabase default and the two retained email clubs. Agent made no PROD writes.
- [ ] Practice merge built 5 Nov: branch `merge-rehearsal-2026-11-05`, commit bc4232da, draft PR #1412 into prod. 25 overlapping files resolved to main (prod copies were older), routingGates.ts kept from prod, prod mappings/release.json kept, netlify.toml from main, old root migrations removed as on main (no DB effect; safe-apply reads main's 46-file inventory). PR #1412 results: website + canister checks passed; two release checks failed because the small/growing plans migration was missing from the release list. Fixed on main (held, already live). Next: rebuild practice merge on the new main commit and rerun checks. See docs/release-review/merge-rehearsal-2026-11-05.md.
- [ ] Final merge inventory review performed against exact main/prod/common-ancestor trees: 22 paths changed differently on both branches, including routingGates.ts; 1,135 ancestor migration files absent main need disposition before certifying a merged tree. PROD mappings/release.json are PROD additions and normally retained. No open main→prod PR exists; actual resolved merge checks remain unavailable. Preserve PROD routingGates/mappings and main Netlify settings. No merge performed.
- [x] Separated publication decisions: PROD push still upgrades backend code; frontend publication defaults off, manual dispatch pins its SHA, requires existing mapping before governor setup and uses upgrade-only. Store builds run when started manually from prod (no extra approval variable). No publication dispatched. PROD frontend mapping still absent; native bridge/phone acceptance remain separate release prerequisites.

This verdict supersedes stale readiness/blocker descriptions below. No main-to-prod merge is recommended until the confirmed source/CI/profile blockers are resolved; live permissions/acceptance remain evidence limitations, not proven failures.

Direction: move both environments **forward** onto the same current code. No rollbacks, no
reinstalls, no safeguard work below. Groups stay closed until Paul says "open groups".

## Done
- [x] DEV upgraded forward to the tested code and verified by Paul on his phone (clubs and chat working).
- [x] Account service upgraded in place on PROD to the same tested code; other 17 live services already had identical code. Data kept.
- [x] Live branch restored after the over-broad copy (all 3,477 files back, service address table intact).
- [x] Member-access tool (8 files) copied to the live branch; live branch now at `b4fb2c8b`.

## In progress
- [x] Repair reproduced notification/inbox/photo test failures and verify all four reported areas: 40 Supabase/34 ICP tests passed; 43 related files per mode passed (450/425 tests). Event-group failures not reproduced; no source change needed there. Full-suite rerun not included; no PROD changes. See docs/release-review/test-failure-repairs-2026-11-04.md.
- [x] Calendar export frontend repair: native cache→FileOpener→Share→visible error, Google option, club-zone UTC, public links and byte folding; 25 calendar/menu tests and 21 related read tests passed (5 mode skips), helper tests also pass in Los Angeles/Tokyo. See docs/release-review/calendar-export-verification-2026-11-04.md.
- [ ] Calendar physical acceptance before promotion: single event and whole schedule on real iPhone/Android, correct saved times and working links; blocked on physical devices/local synced DEV build and authenticated access. After approved release repeat on both phones. No database, notification, RSVP or PROD-data changes authorized.
- [x] Build invitation-default/welcome-DM PROD candidate: 12 exact-SQL tests and 24 frontend tests passed (1 mode skip). See docs/release-review/invitation-welcome-build-2026-11-04.md; existing invitation lifecycle unchanged, no hosted writes.
- [ ] Deploy defaults/welcome and test a real club invitation end-to-end: blocked on PROD deployment/session access, exact schema/policy review, approved-only migration registration and fixed Ignite sender readiness. Candidate not yet executable or included in merge approval.
- [x] Build standalone PROD fixture/Vault/email-official SQL; 24 exact-SQL isolated tests and 14 frontend tests passed (15 mode skips). See docs/release-review/competition-functions-build-2026-11-04.md. Scores, old links and role/chat triggers untouched; candidate not deployed.
- [ ] Deploy/test competition functions live: blocked on authorized PROD connection/session, exact manager/policy review, three structural expression approvals and candidate registration in approved-only migration inventory. Existing signup-only release approval unchanged. Competition Vault uploads remain separately blocked.
- [x] Fix photo/file destination: restored authenticated environment-bound Storage callbacks, removed purchase-service redirect; 58 tests passed, 13 mode-specific skips. See docs/release-review/photo-file-upload-fix-2026-11-04.md. No hosted writes or permission changes.
- [ ] Verify authenticated PROD upload/readback; competition-vault remains blocked by bucket/access dependencies and DEV service-only policy. Workspace has no PROD authenticated session; transport tests are not hosted acceptance.
- [x] Deep full-app pre-promotion regression audit saved: docs/release-review/full-app-prod-regression-audit-2026-11-04.md. Verdict: do not promote whole frontend yet.
- [ ] Resolve full-app release blockers before main→prod: authenticated media acceptance (destination repaired); missing fixture visibility, competition Vault, official email invites, invite defaults and admin tables; routing-row and edge-function evidence; red full/publication suites; authenticated email-club acceptance. Requires implementation decisions and PROD-authorized verification.
- [x] Supabase promotion source assurance: 41 release/publication tests, 42 email-policy tests and exact-approved-SQL isolated PostgreSQL regression passed; regression added before deployment in workflow. See docs/release-review/supabase-promotion-safety-2026-11-04.md.
- [ ] Full-app promotion assurance remains blocked on current PROD routing-row verification and authenticated retained-email-club flows; resolve missing fixture visibility/Vault/invitation dependencies before claiming a break-free frontend release. Catalog exports do not prove the signup guard is dormant. No PROD writes made.
- [x] Compare remaining Supabase feature migrations against PROD evidence (Paul uploaded the expanded PROD catalog 4 Nov ~05:58 UTC; 1,515 rows). Results saved in docs/release-review/remaining-feature-compatibility-2026-11-04.md: real gaps = welcome DM + profile country, invitation message defaults, competition news admin helpers, competition vault access functions, official email invites, memory reports; competition events present but version uncertain; role removal present; scores/AI/free-media stay held. No deployment or data writes.
- [ ] Prepare DEV-tested, safe-only releases for the confirmed PROD gaps (welcome DM + profile country first), each with owner approval before merge. Consolidated checklist: docs/release-review/prod-follow-up-checklist-2026-11-04.md (gaps, held items, pending decisions).
- [x] Held items path forward written: docs/release-review/held-items-path-forward-2026-11-04.md.
- [ ] Paul runs the 5-function fingerprint check on PROD (closes competition events + role removal if matching DEV).
- [ ] After live site rebuild: PROD-only email-club settings row with PROD club IDs, then one invited sign-up test.
- [ ] Decide: create Ignite team sender account on PROD (welcome message stays silent without it).
- [ ] Post-launch, separate approvals: hidden scores (structure, then archived copy), free-media cleanup + job, reminder/welcome-email activation, competition document storage area, AI review.
- [ ] Six-candidate fresh PROD compatibility check requested: source effects documented and catalog-only query prepared. Blocked on PROD SQL Editor export; workspace Supabase access is DEV-only, and live workflow has no read-only catalog mode. GitHub inspection only; no workflow dispatch or database writes. See docs/release-review/six-candidate-compatibility-2026-11-04.md.
- [x] Added exact safe-only staging to the existing database workflow: complete original hashes, separate candidates/holds, read-only manual safe-plan default and offline source checks. 34 focused tests passed, including a fixture end-to-end runner check proving no write command runs; workflow YAML validated. Originals and full push-release gates remain unchanged; no history repair or live deployment.
- [ ] Safe-only execution remains held: obtain fresh exact PROD target definitions/dependency evidence, rehearse target-specific SQL, and approve the exact application mechanism before enabling an executor. Current safe-plan reports six initial candidates and never deploys.
- [x] Fixed protected-source mismatch using six exact non-executable held sources; archive
      never substitutes for applied/mismatched executable SQL or suppresses pending source.
      Run 41765096598 automatically completed successfully: 0 migrations, 0 edge functions.
      43 focused tests passed. Current prod had no pending changes; no data or schema changed.
- [x] Rebuilt structural-only Supabase promotion on main/prod; 42 focused tests passed.
      Automatic push run 41764557107 passed source tests and read the live migration ledger,
      then stopped before ALL writes: prod lacks six fingerprint-protected 30 October
      migration source files named in main's release policy. No schema/functions/data changed.
      An initial attempt failed GitHub context validation before any job; corrected locally/prod.
- [ ] Before releasing main's changes, review its complete pending migration plan; successful
      no-change PROD run does not approve main's blocked migrations. Do not execute held DEV SQL,
      fabricate applied history, or relax fingerprints to force a green run.
- [x] Read-only Supabase merge check: both branches trigger on prod pushes without path filters.
      PROD run 41761473545 completed real migration/function deployment steps successfully.
      Main carries a different workflow: tests followed by an unconditional release-hold exit 1.
      Existing release-safety tests: 15 passed. No database commands or deploys performed by this check.
- [x] Replaced divergent Supabase workflows with the same structural-only runner; legacy
      history/credential/cron repairs removed. Release remains held by source/evidence issues above.
      Promotion covers committed migrations/functions, not arbitrary DEV dashboard changes,
      secrets, authentication settings or DEV data.
      Paul reaffirmed: schema, edge-function code, RLS and grants only; no DEV data copying
      or business-row changes, and existing PROD data must remain intact.
- [x] Refreshed PROD's approval and read back snapshot revision 6 for both groups; run 41758472686 succeeded without dispatching publication.
- [x] Existing PROD Netlify config builds the legacy root app with `npm run build`; provider auto-deploy settings remain unverified.

## Next
- [ ] Follow the ordered PROD migration plan: docs/release-review/prod-migration-master-plan-2026-11-04.md (Phase 0 read-only checks → DB batches → website build → merge → live tests → held switches).
- [x] Funding account topped up and ordinary member access commissioned.
- [x] Both PROD groups opened with Paul's approval and live readback.
- [ ] **Merge `main` into `prod` so the live site connects to the canisters.** igniteclubhq.app
      still serves the legacy build (Supabase-only, no Internet Identity, no opening approval).
      The canister-connected frontend lives on `main`; merging it to `prod` is what makes the
      live site use the canisters. The prod Netlify build currently runs `npm run build` on the
      legacy root app, so the merge must also leave the prod build producing the canister app.
      Verify after merge: the served bundle contains Internet Identity and the PROD routing
      approval, then sign in at igniteclubhq.app and create a club.
- [x] Removed promotion's path filter on main and prod with Paul's approval. Exact one-line
      PROD workflow change read back; commit 765ce195 automatically started push-event run
      41762901542 (no manual dispatch). Focused isolation/trigger tests: 14 passed.
- [ ] At the first main→prod merge, confirm promotion succeeds for that exact merge commit;
      upgrades remain code-only and DEV/PROD data separate.
- [ ] Onboard the first clubs.

- [x] Competition chat files: managers can now write competition storage (DEV); same Attach sheet as club chats. Phone upload unverified.

## Parked (post-launch)
- [ ] Club deletion: build and test on DEV first, then promote.
- [ ] Safe live database release: scope approved; read-only staging implemented for all 39 originals, with six initial candidates and 33 holds. Blocked on fresh PROD target definitions/dependency evidence, exact SQL acceptance and an approved application mechanism; staging is not a selective deployment executor. Scores, country backfills, reminder activation and AI remain excluded; private storage creation has no separate approval yet. See docs/release-review/safe-release-staging.md.
- [ ] Hidden-score change (20261021003048 + 20261021003143) cannot reach the live database through a merge in any form: the structural checker rejects both files (57 + 1 findings) because copying scores and emptying the old columns are data writes. Releasing it later needs structure first, then a separately approved data run that copies scores and keeps an archive. Verified the copy is lossless and the app already reads scores from the protected table.

- [ ] Release hybrid welcome message + profile country (DEV applied 4 Nov) to PROD via main→prod merge; needs PROD Ignite team account (system profile) for welcome message to send.
- [ ] Merge main→prod to send the approved email sign-up check live (approved-only release; blocked on Paul running the merge). Live check only refuses sign-ups once the live email-club settings entry exists.

## ICP home performance (2026-11-06)
- [x] DEV carousel repair: complete first-login reveal; instant same-account saved cards; independent member-team and complete league discovery; no overlapping read retries.
- [ ] Carousel real-phone timing and ICP authenticated readback — needs an Internet Identity session/device; no PROD release performed.
- [x] Carousel: trial status + club profile read alongside team rows (batched calls); 6-team simulated cold median 2134→1430ms, warm 608→421ms
- [x] Home feed events already coalesce into list_events_multi per routed target — no change
- [x] Home/carousel load ICP feature code on demand
- [x] Canister caching headers no longer contradictory (takes effect next frontend deploy)
- [x] Startup stage marks (sign-in click → carousel loaded) via window.__igniteStages
- [ ] Real-device cold/warm median/p95 on TEST — needs Paul signing in with Internet Identity

## Chat open speed (TEST only)
- [x] Quick-read first page (open_conversation_query) with consensus fallback, write fence and no-regress guard; tests pass.
- [x] Per-open timing: tap anchor, JS load, auth wait, connect, refused-quick-read, canister, render, enrichment; honest cold_open vs cached_open labels (chat_open_v2 / chat_open_stage:*).
- [x] Removed DM notification-open double fetch (invalidate no longer aborts the in-flight load).
- [x] TEST messaging service upgraded (both groups); quick read live on TEST and refuses signed-out callers.
- [ ] Collect Android before/after samples (waiting on Paul's phone chat opens).
- [x] Cold chat open fix (2026-11-07): Paul's Speed card showed 13.1s "chat sign-in wait" — screens asked for the identity before the auth client existed and got instant "signed out", stacking fail-and-retry delays. Now getCurrentInternetIdentity waits (bounded 20s) for the shared warm-up when a stored sign-in exists, and App.tsx starts the warm-up alongside the settings load. Deployed to TEST canister 2026-11-07 (bundle live-index-B8dnmdbi.js, fix marker verified in served assets). Awaiting Paul's re-test on Android.

## Event edit sign-in safety (TEST only)
- [x] Trace reauth on edit/save; only a really-ended session returns to sign-in
- [x] Keep unsaved edit form through sign-in; no auto-retry of uncertain saves; block duplicate series
- [x] Timings: form open, details load, save start, main save, duties/series (Speed card)
- [ ] Real-phone check with a valid and an expired session (needs Paul on TEST after next TEST update)

- 2026-11-07: Paul reverted to d667609 (home/chat perf changes made loading worse); TEST must serve reverted state.

- [ ] DEV asset 404 + one-time chunk reload: deploy to TEST and confirm Home/Messages/Events after II sign-in on phone (needs Paul).

- [ ] TEST fast native sender: code ready (ICP wake-up, sender endpoint, commission/backup workflow); blocked on Supabase function publishing internal error; then update TEST notification service, commission, TEST Android build.

- [x] DEV: ICP purchase verifier now checks product, app identity, refunds and expiry; Android purchases fail clearly (Google check still external, not built).
- [x] DEV: Apple purchases in II mode carry an account link; verifier rejects unlinked/other-account receipts (needs PROD merge, verifier redeploy, iOS build; real purchase untested).
- [ ] All-member ICP push switch: workflow "[PROD] Native push for all members (switch)" added; live queue reads OFF (11 Nov 10:30 UTC). Blocked on: merge to prod, then Paul runs it with action=enable. iPhone untested.

- [ ] Correction 11 Nov 11:05 UTC: roadmap records both PROD groups (base and g2) OPENED with Paul's approval; earlier 'g2 closed' note was wrong. Fast native push sender covers only base queue, so g2 clubs' ICP alerts are not delivered natively. Needs g2 native sender coverage before claiming all-user push.
- [x] 11 Nov: g2 alert coverage built on TEST (g2 queue accepts LIVE sender, sender drains base+g2, phones also register on g2, switch links and enables g2). Needs merge to prod, g2 queue upgrade, new Android build, then switch enable.

## DEV Cloud Engine connection — resumed 17 November
- [ ] 17 November 02:19 UTC owner-session installation request: fresh console access check still shows passkey sign-in; available preview auth is external_unmanaged and no OpenCloud/ICP connection appears in accessible workspace connections. The user's browser sign-in is not shared with the checker. Real-engine installation cannot run until an authorized engine connection exists; never request exported sessions, passkeys or private keys, and never reuse Ignite/GitHub credentials as OpenCloud authority. No installation attempted; full candidate remains held.
- [x] 17 November 02:11 UTC request: rebuilt the complete encryption-enabled backend archive with official CLI 1.7.0. SHA-256 308bfd95b3914b11bb55ceaa5880014c37dbfe4df61edfe66eb79c8a5eccdcfa; all 18 service Wasms, plugin and wiring bytes unchanged from reviewed candidate, manifest semantically identical (only map ordering differs). Compared 534 staged source/config files with current source, allowing only the explicit fresh-engine PII sentinel; no differences. Four bundle/encryption policy tests pass; all archive entries inspected.
- [ ] Real-engine installation and upload-ready handover blocked: console probe visibly reaches owner passkey sign-in, not engine applications; no signed owner session or working ICP MCP is available here. Full 18-service/plugin/controller acceptance is also outstanding; readback endpoints omit some configured links. No unrelated CI identity, anonymous install, local fixture substitution or premature upload-ready claim. Rebuilt archive remains held in temporary staging; no existing DEV/PROD changes.
- [x] Paul has provisioned a DEV engine: https://opencloud.org/console/engines/engine-789969b4-e8ba-41b0-90a2-47b4dab699df/apps.
- [x] Paul confirms existing DEV canisters are not hosted on the engine; pointing to them has not deployed Ignite there.
- [x] Settings screenshot identifies ignite-dev (General-purpose Nano, 2 vCPU / 8 GiB RAM / 100 GB SSD, 4/4 nodes online); subnet nwgxr-6ses4-xcorg-yudu5-ag37q-hzicn-7hxoz-3nx5u-yk6gv-tupik-rae; engine domain ignite-dev--0k3.opencloud.me. Deployment access and application readiness remain unverified.
- [x] 17 November: Paul cannot install/run computer software; use browser-only handover, not a local CLI or delegation-file transfer. Inspected the official .icp bundle format and existing installer; see docs/dev-engine-browser-installation.md.
- [x] 17 November 00:55 UTC: owner screenshot shows DEV console proxy ynolw-eyaaa-aaaaj-qspkq-cai deployed, displayed balance 2.49 T cycles; no live proxy call or deployment access verified.
- [x] Owner profile screenshot supplied 17 November 01:30 UTC: `4sf7q-x5j7l-a3cwp-dt7rd-evzpu-gextt-cmqum-fmzsg-avqpp-wk7ga-sae`; use only for the fresh DEV browser installation, verify signing identity in setup.
- [x] Built official CLI 1.7.0 backend candidate: 18 compiled services, owner/proxy init settings, setup plugin and 39 reciprocal wiring calls; all Wasms/plugin validate and hashes match; 35 focused/existing engine policy tests pass. Existing mainnet encryption and Supabase push retained.
- [ ] Make candidate upload-ready: blocked on native-host runtime installation/encrypted round-trip (sandbox write-fault preflight fails), actual browser plugin/controller acceptance and complete service-link readback; no working upload or activation claimed.
- [ ] 17 November 01:46 UTC request: install the exact DEV bundle separately and verify clubs plus encrypted photos/files. Native host prerequisite rerun reports Linux 4.19.0-gvisor, faults=1, writeBit=0, recovered=true; installation stopped before creating canisters. Requires a compatible isolated native worker and, separately, owner-authorized engine transport for real console-proxy acceptance. No installation, club/media round-trip or UI acceptance claimed.
- [x] Located the synced repository Ignite-Club-HQ/ignite-club_hq-prod and ran main-only, credential-free disposable engine-preparation checks on GitHub Ubuntu. Run 43998628899 passed native setup/compilation and installed services, then correctly refused a club-wide event attempted as a club-level coach. Corrected only the test to assert that denial and perform club-wide writes as its existing club admin; 10 host/supervisor tests and script syntax pass. No live canisters changed.
- [x] Corrected three-service native runtime rerun 43999800777 passed on main source 7d3e2dd9f79de7ab37316393bdc010f67ded1db7: real club/event/queue installation, authorized setup, coach/outsider denial, receipts, inbox and snapshot restoration. This is not full-bundle/encryption acceptance.
- [x] Isolated encrypted-media run 44000708528 passed on main source c8f48112222f3bf76dca123c864ed96d8e220b8e (17 November 02:10 UTC). Retrieved report matches all three candidate module hashes: exact photo/PDF byte decryption for uploader/member, MIME preservation, outsider upload/key refusal, upgrade preservation and revoked-member fresh-key refusal. Artifact ZIP SHA-256 8fc382cd54376fca92a006688d7a599db6c88e735017f2430a9f0471916303db verified; four local bundle/encryption policy checks pass. Local proxy fixture only, no existing DEV/PROD changes.
- [ ] Remaining upload acceptance: complete 18-service archive installation and official setup-plugin/controller/service-link verification; actual engine proxy and signed-in UI/phone acceptance require owner-authorized engine transport. The successful three-service emulator report explicitly keeps uploadReady=false; no bundle handover or upload authorized by this result.
- [ ] Then: real-engine commissioning, engine admission/boot registration, cross-subnet calls, encryption, group push, and signed-in phone acceptance.
- [ ] No existing clubs move and no live hosting changes without Paul's explicit approval.
- [ ] 17 Nov 02:25 UTC: Paul uploaded the full encrypted DEV bundle himself (sha256 308bfd95…cdcfa). Console first reported failed installation, then Running/Installed; these labels do not verify code or setup. 03:02 UTC anonymous query probes across all 18 checksum-validated IDs reported IC0537/no Wasm for 12 services (including clubs, events, PII and both media stores), and IC0536/missing probe method for six. Inventory and bounded observations saved in docs/dev-engine-installation-observation.json, not active mappings. Hold frontend handover/repointing; requires owner-signed installation rejection details and complete module/setup/encryption verification. No retry or mutation performed.
- [x] 17 Nov 02:31 UTC: frontend canister packaging verified. The web app is its own certified-assets canister (`deploy/frontend`, `@dfinity/static-site@v0.4.0`), separate from the backend ID table. A minimal static-site project bundled with CLI 1.7.0 produced an uploadable archive (pre-built `frontend.wasm` + plugin sync step carrying the site dir), so the frontend can be delivered the same way. It is not in the delivered backend archive, and cannot be: the build bakes backend IDs from `IGNITE_LIVE_ICP_CANISTER_IDS_JSON`, so it must be built after the engine assigns IDs. Next: backend install → read engine IDs → build frontend against them → bundle/upload frontend. No existing frontend or hosting changed.
- [ ] DEV engine install diagnosis: exact bundle in deploy/engine-bundle-test; test-engine-bundle-install.yml runs automatically on main once synced. Read per-service errors, fix, issue v2 bundle.
- [ ] DEV engine: bundle installs cleanly on a standard throwaway network (17/18; vault_domain setup refusal is the expected owner check). Blocked on the engine's own per-service install error for the 12 empty services (needs Paul's OpenCloud view or OpenCloud support).
- [x] 17 Nov 04:05 UTC: Paul reports successful one-service upload (timer_jobs only). This does not establish a batch-size limit or independently verify installed module/setup status.
- [x] Split-upload plan (superseded): bundle 1 of 3 built (club_domain, club_points_domain, competition_domain, events_domain, identity_access, insights_domain; sha256 1b012560bd0013c8d6a1f18be970e5ed5279ce0c31c97a64b6664e5a4ffbd250; wasms verified against original manifest pins; no plugin). Paul reports successful upload 17 Nov 04:13 UTC; module/setup readback is unverified and this does not confirm a batch-size cause.
- [x] Bundle 2 of 3 built (media_blob_store, media_metadata, messaging_domain, migration_coordinator, mini_league_domain, notification_queue; sha256 cba2b2bd137dd5cc162ba51e05b8eaf05776a06c347bb6ad1450e165605d6b6e; wasms verified against original manifest pins; no plugin). Paul reports successful upload; all twelve split-app IDs supplied and checksum-validated at 04:25 UTC, recorded separately from active mappings.
- [x] Bundle 3 of 3 prepared as installation-only (pii_access_control, placement_registry, secret_workload_identity, shard_router, timer_jobs, vault_domain); original Wasms/init/proxy settings retained. Correction: official plugin@0.2 calls only project-resolved named targets; baking external IDs does not permit cross-app calls, so the previously promised combined wiring plugin is not included.
- [ ] Superseded 17 Nov 04:28 UTC: do not request part 3 upload or further split-app installation. Paul requires all eighteen backend services in ONE OpenCloud app. Diagnose and correct the complete single-app installation; smaller reported uploads do not prove a concurrency/batch-size cause. Actual engine installation errors and supported owner-authorized setup access remain unavailable; no new upload-ready claim, deletion, reinstall, active mapping or frontend change.
- [ ] 17 Nov 04:32 UTC single reliable upload request: rechecked all 18 original module pins and passed four bundle/encryption policy checks. Inspected OpenCloud's public deployer runtime (release d4ac64298b04c4882b9ba43d54325b1a2eef81cc): it contains both direct and chunked installation with detailed failure paths, so unsupported assumptions about missing chunk support/batch limits do not justify repackaging. No demonstrated repair or successful complete engine installation; request remains blocked on the actual owner-authorized installation error and setup acceptance, not archive generation. Do not hand over the unchanged failing archive as a working replacement.
- [x] 17 Nov 04:36 UTC Paul explicitly requested a repackaged retry: official CLI 1.7.0 produced one complete backend v2 archive with all eighteen individual program payloads gzip-compressed (each below 1.4 MB), original owner/init/proxy/encryption settings, unchanged setup plugin and exact wiring input. Verified decompressed programs byte-for-byte against originals, all manifest hashes, relocated links and all 21 archive entries; four policy tests pass. Saved ignite-dev-engine-bundle_v2.tar.gz to Files, SHA-256 0cf28ad3f32c64603d7ae5ce4a1ddd1e085a85bbb80a4664db015098fe2a0fe4. Packaging-only retry candidate, not a diagnosed fix or real-engine acceptance; frontend excluded, existing apps/routing/PROD untouched. Owner will try upload; module/setup/real proxy acceptance still outstanding.
- [x] 17 Nov 05:11 UTC: received all eighteen v2 single-app IDs from Paul's screenshot; checksums valid. Anonymous certified state reads verify all 18 installed module hashes match the exact compressed v2 upload artifacts, all share the expected DEV engine subnet and sole expected owner controller. All 18 public memory and cycles queries respond; zero cycles is expected on CloudEngine, not a funding failure. Saved full inventory/readbacks in docs/dev-engine-installation-observation.json. No engine mutations, active mapping, hosting or PROD changes.
- [ ] V2 setup and real encryption acceptance remain unverified: service configuration readbacks require the owner's signing identity, unavailable here; final installation/setup log not supplied. Next collect the setup result, then verify real proxy and signed-in club/photo/file roundtrips before switching any existing app.
- [x] 17 Nov 05:18 UTC DEV setup verification: all eighteen module hashes unchanged and all expected subnet/sole-owner checks pass. Installed PII encryption path successfully returns a 96-byte public verification key; club media lock version is 1. All twelve opening configuration reads deny anonymous callers (governor/forbidden); remaining six have no common opening reader. No OpenCloud owner transport available. Full wiring and signed-in photo/document derivation/decryption remain blocked, not certified by this public-key result. Evidence: docs/dev-engine-setup-verification-2026-11-17.md. No settings, routing, hosting, data or PROD changes.
- [x] 17 Nov 07:36 UTC DEV parent names: club-key reads on pinned DEV regardless of build flag, per-member diagnostics, PR #1586 G2 PII admission applied in identity_access (2 Rust tests pass).
- [ ] Live verification of parent names waits on running `[TEST] Upgrade backend (all test groups)` for identity_access and the env switches IGNITE_PRIVATE_CLUB_NAME_DISPLAY_RELEASE=1 / IGNITE_DEV_G2_SHARED_CLUB_NAMES_RELEASE=1; then signed-in checks by each parent.
- [x] Invite child flow: strict same-group check, resume half-created child via journal/confirmed name, no duplicate on retry.

- [ ] Repoint DEV backend upgrade workflows to the 18 OpenCloud canisters — blocked: the DEV governor key must be a controller on all 19 engine canisters (Paul, OpenCloud)
- [ ] 18 Nov: combined_v3 was wrong — jfagr is the web-app publishing key, not the key "[TEST] Upgrade backend" signs with (vk34m governor), and its init args handed internal governorship to the owner. built combined_v4 (Files, sha256 91ccd704…) = v3 with owner + governor controllers on all 19 (web-app key only on frontend) and governor init args on the 16 services that take one; all other bytes identical; awaiting Paul install and controller readback.
- [ ] 18 Nov: combined_v5 (Files) = v4 with debug name sections stripped from all programs (raw total 40.5MB→28.6MB, largest failing six ~30% smaller); all other sections/settings identical, manifest hashes updated. Awaiting Paul install.

- [x] OpenCloud v2: engine resource policy, engine-scoped identity commissioning, engine name sources, ID-free frontend bundle, rebuilt identity_access + shard_router
- [ ] OpenCloud DEV commissioning — waiting on owner signer key + independent recovery witness pins, controllers/capacities in dev.json, ChatGPT live transport
- [x] OpenCloud DEV controller tool/workflow; governor corrected to vk34m, connected II tuhjl; identity rebuilt (fresh-v5).
- [ ] ChatGPT: apply controller updates (frontend first) via connector, then run access check workflow. Blocked on live execution.

- [x] OpenCloud DEV automation implemented behind switched-off `activation` (auto upgrades, website, Lovable routing, cutover).
- [ ] Turn on `activation` after ChatGPT completes initial installation and live acceptance (blocked: live acceptance; `opencloud-dev-deploy` GitHub environment with GOVERNOR_PEM/DEPLOYER_PEM).

- [x] Repair PROD II discovery headers and Android website same-tab transport without changing derivation, native auth, email policy, proxy target or backend data; 152 frontend and 8 manifest tests passed, Deno execution passed, preview builds OK. The real II provider reproduced Unverified origin before the isolated header repair and rendered passkey sign-in afterwards; the latest local DEV source also reached II in one tab.
- [ ] Production deployment/real existing-member and physical Android/iOS acceptance remain held on Paul's deployment approval, an authorized II session and physical devices; no PROD deployment or data-access continuity claim made.

## Admin OpenCloud tracking — 27 November
- [x] Replace mainnet monitoring defaults with the active pinned OpenCloud host and all 32 shared/group/frontend IDs; update group health, usage, connection probes, photo stores, balances and placement inventory. Keep engine funding separate from mainnet cycles warnings and preserve authorized data-browser group routing.
- [x] Tracking regressions pass in email and ICP modes (25 each); preview build OK. Running-preview inventory matches all 32 DEV targets and both event canisters answer read-only engine queries with zero cycles, as expected for engine funding.
- [ ] Signed-in admin page/readback requires an authorized admin session unavailable in this sandbox (user-managed backend refuses session minting). No production deployment or configuration writes performed.

## OpenCloud admission commissioning correction — isolated draft
- [x] Reconcile the existing PROD runner, pin all admission-only receiver guards, and validate identity-authenticated inventory and resumable completion.
- [x] Complete offline regressions (61 OpenCloud, 40 safety, 369 Rust + 4 compiled-flag tests), 14 Motoko WASM/stable-layout checks and documented causes/procedure; request exactly one PR to main, without merge/deployment/live writes.
- [x] Create and verify the single open PR #1721 targeting main; rerun 85 policy/safety and 369 backend tests successfully, without accepting, merging, deploying or dispatching commissioning.
- [x] Reproduce frontend CI's fixture-path failure and correct module-relative inventory loading; exact frontend command now passes 39/39, root focused checks 85/85.
- [ ] Confirm final draft-head synchronization and remote CI for PR #1721; initial c84258ff1 passed both security workflows and authorization/Rust jobs, but frontend CI reproduced a test inventory working-directory error. Corrected module-relative fixture loading; follow-up commits await platform branch synchronization and automatic CI rerun.



## OpenCloud PROD admission-only commissioning — 28 November
- [x] Add a governor-authorized, existing-account OpenCloud PROD commissioning path with immutable 31-backend pins, additive receipt storage, exact closed-registry and 24-reader verification, and no management-history or recovery-witness dependency.
- [x] Extend the existing PROD source-build and commissioning workflow to verify live modules/controllers, apply only admission settings, commission member access, configure membership discovery, and emit readback evidence; stop before live mutations.
- [x] Add bounded read-only account/profile and encrypted-name-presence diagnostics; never invent, import, decrypt for reporting, or overwrite names.
- [x] Run focused Rust, deployment-policy, workflow, interface, and regression validation; prepare the PR and exact reviewed deployment procedure.

## Automatic encrypted DMs (DEV only, approved by Paul)
- [x] Reproduced the reported DEV DM error: certified worker CSP blocked WASM compilation and worker failure was mislabeled as sign-out. Narrow DEV-only WASM permission makes the same hosted worker initialize successfully under a temporary browser header override; JavaScript eval and remote workers remain blocked, PROD headers unchanged. Eight header/identity tests and 37 encryption regressions pass; worker failures now have a separate plain-English error.
- [x] 21:13 follow-up: reproduced new-page/old-worker mismatch after deployment: GET of the unchanged immutable worker URL still returns its original CSP despite corrected page/HEAD headers. Explicit pinned WASM initialization changes worker bytes for a fresh content-hashed asset; all 11 offline real-WASM two-browser checks now pass with the DEV CSP enforced on worker responses. Sign-in/background setup, normal/manual DM entries and send/receive/reopen share this worker; history-only recovery uses WebCrypto instead and is unaffected.
- [ ] Verify the fresh worker asset after automatic DEV deployment; real signed-in send/receive remains unverified without member sessions. No message records, keys or canister permissions changed.
- [x] Hosting correction: moved the unchanged reviewed binary to frontend/public/wasm with a fingerprinted URL; worker and JS bindings contain no source-relative WASM import. First client-worker operation fetches the public URL. Three public-binary/environment tests and all 11 real-WASM two-browser groups pass under the DEV worker CSP; preview build is clear. Sign-in/background setup, normal/manual DM setup and send/receive/reopen use the shared corrected worker; history recovery uses WebCrypto and service storage has no binary-import change. Hosted deployment and authenticated acceptance remain pending above.
- [x] 30 November: implemented account/device-scoped sign-in enrollment, fresh per-DM public-package exchange, normal-route mode discovery and automatic two-device regressions; no PROD, email or existing-history conversion.
- [x] Backend: authenticated immutable owner/device/conversation public packages, SHA-256 verification, digest-reuse refusal, stale/revoked-device checks and plaintext-send fences from the first pending reservation; additive migration and generated interfaces.
- [x] Frontend: silent browser enrollment at verified sign-in; retained nonextractable sealed key, group-free bootstrap, fresh HPKE material per DM, Web Locks plus CAS, cancellation on sign-out/route changes, bounded visible recent-DM preparation and socket-triggered setup.
- [x] New Message DMs connect on their normal addresses with no user codes; server-authorized historical mode retains the old thread and encrypted failures never mount its plaintext composer.
- [x] Peer without setup: chat waits until their signed-in browser prepares the conversation; no plaintext fallback. Offline two-device send/reply/reopen and exact lost-Welcome readback passed.
- [x] Local checks: 85 frontend tests, 12 locked Rust tests, 11 real-WASM Chromium groups, compiled package assertions, Motoko service check, 17 Candid contracts and edited-reader lint passed. Evidence: docs/encryption/automatic-dev-dms-2026-11-30.md.
- [x] DEV deployment completed automatically in run 46307966723 for 47105b06c at 20:50 UTC, 29 November: backend upgrades and website sync both succeeded. Live normal DM bundle imports automatic setup; both certified messaging interfaces expose matching automatic setup/delivery signatures. No duplicate deployment, PROD or email changes.
- [ ] Live two-account DEV acceptance: member Internet Identity sessions unavailable; auth-session refuses the user-managed backend. Real signed-in enrollment/send/decrypt/readback remains unverified; Paul can now test a new empty DM in two persistent browser profiles on the deployed DEV website.
- [ ] Live matched cold/warm speed and ongoing cost gates, additional-device linking/native secure storage, then Android/iOS acceptance; no native/PROD release.
- Encrypted DMs speed: engine compiled once per session (done); native Android/iOS deferred by Paul (test via phone browser on DEV).
- [x] Retain up to ten account/deployment-bound chat connections between routes, closing on sign-out and failures; foreground/background share setup, idle-only eviction, no repeated package/consent/Welcome writes on warm or cold reopening.
- [x] Show locally sealed previously read history after fresh authorization, before incoming ciphertext synchronization finishes; keep saved rows visible while updating, clear on denied reads, and disable sending during synchronization.
- [x] Decrypt incoming ciphertext for retained/recent DEV chats on exact-DM socket pokes and foreground recovery without overlapping ratchets; queue pokes received during an active read/send and keep hidden browser tabs paused until resume.
- [x] Verify the speed improvements: 94 focused tests in each sign-in mode (188 total), edited-reader lint and preview compilation pass; eleven real-WASM offline groups pass on desktop and phone-emulated Chromium. Evidence: docs/encryption/automatic-dev-dms-2026-11-30.md. No backend, PROD, native, email or existing-history conversion.
- [ ] Verify this follow-up's DEV deployment and real two-account/physical-phone latency/cost acceptance; no usable member Internet Identity sessions or physical phone are available here.

## Same-device encrypted account switching
- [x] Show the exact unread notification number on the bell using the ICP scoped inbox instead of the auth provider's zero placeholder; retain email-mode count handling.
- [ ] Verify the numbered bell with a signed-in DEV member; blocked on unavailable Internet Identity sessions.
- [x] Connect successful ICP visible-message reads to matching notification read updates and unread-cache reconciliation, including encrypted DMs, mentions and replies; failed writes remain retryable.
- [ ] Verify opening a chat clears both indicators with real DEV member accounts; blocked on unavailable Internet Identity sessions and physical phone access.
- [x] Correct selected-club notification reads to resolve chat conversation IDs and shared DM membership before filtering instead of dropping encrypted alerts at the queue.
- [ ] Verify encrypted alert arrival in the signed-in DEV bell and physical phone; blocked on existing Internet Identity sessions/phone access and deployment of the messaging notification hook.
- [x] Verify account-runtime A/B/A isolation and offline real-WASM two-account switching in one persistent browser: separate sealed keys, five exact ciphertext-only messages, restored history, signed-out connection refusal, no codes and no repeated established setup. Twelve phone-emulated Chromium groups pass; real DEV sign-in is not claimed.
- [x] Document one-device setup and retain the real-account/physical-phone acceptance hold; no PROD or native changes.
- [ ] Real two-account same-browser DEV send/readback: requires Paul's existing Internet Identity sessions and phone; deployment of the no-code return correction also needs verification.

## Production Home banner repair
- [x] Prepare and apply release-safe banner structures on DEV with Pro-only, assigned-club-admin-only write/upload permissions; keep DEV-pinned originals held and register the new sources for existing PROD promotion.
- [x] Rehearse both exact generated migrations and original DEV-schema compatibility on disposable PostgreSQL; pass access and structural release regressions, with no added security findings.
- [ ] PROD promotion and signed-in phone upload acceptance: awaiting owner-approved main-to-prod release via the existing pipeline; PROD credentials and member sessions are unavailable in this sandbox. Do not replay held DEV SQL or copy live data.

## Next Up compact visual redesign
- [x] Refine event date/header, semantic RSVP indicators and compact accessible controls without changing attendance logic or other Home sections.
- [x] Validate dates/timezones and RSVP regressions in both backend modes; verify actual presentation and touch swipes at four widths, both appearances and custom club colours in an offline browser fixture. PROD unchanged.
- [ ] Physical iOS/Android and authenticated save/reopen acceptance: requires member sessions and physical phones, unavailable in this sandbox; see docs/next-up-design-validation-2026-12-03.md.

## Next Up stable carousel height
- [x] Replace selected-card resizing with shared responsive heights, reserved two-line details and bottom-anchored, bounded family controls; match loading/pagination space.
- [x] Verify stable positions across swipes, responses, household expansion, missing details, loading and enlarged text: 24 Chromium combinations and 29 regressions per mode passed; preserve all attendance logic and PROD. Physical-phone/signed-in acceptance remains covered by the existing Next Up acceptance task above.

## Next Up aligned participant controls
- [x] Replace expanded household answers with a child-first individual participant selector; retain self/child saves.
- [x] Give cards compact equal heights and aligned RSVP buttons, with concise duties and attendance summaries.
- [x] Run focused regressions and inspect rendered mobile light/dark/custom-theme cards; keep PROD unchanged.
- [ ] Signed-in DEV phone save/reopen acceptance: member sessions and physical phones unavailable; see docs/next-up-aligned-rsvp-validation-2026-12-04.md.

## PROD website-ads publisher access — prepare only
- [x] Extend the existing app-admin workflow with one fixed PROD publisher principal; self-register a fresh publisher, grant identity admission, then app-admin on both insights_domain canisters only.
- [x] Add regression coverage proving Paul's existing workflow is unchanged and the publisher receives no club or messaging grants.
- [x] Validate locally: 34 focused access/workflow checks, script syntax, exact canister inventory and YAML parsing passed.
- [ ] Merge and PROD workflow execution remain held by Paul. First live admission also requires the existing website seed as the production environment's ICP_AD_PUBLISHER_SEED secret.

## Country availability for new club registration
- [x] Backend: club_domain keeps country statuses (Australia available, others coming soon by default), refuses clubs in closed countries at creation, records the country with the club, supports per-account approvals and an audit trail.
- [x] App: confirmed country step on club, association and onboarding registration; friendly unavailable notice with interest form; admin Country Availability screen.
- [x] Interest list in the email system's database (Paul approved, 17 Dec 2026), anonymous write only.
- [x] Validation: 91 focused tests per sign-in mode plus admin contract checks; pure Motoko policy test; real PocketIC direct-call country/approval/authorization checks; pre-change-to-new migration preservation for existing clubs, invitations and guardians; durable settings/audit/approvals after upgrades; compiled against pre-change stable baseline. See docs/country-availability-validation-2026-12-17.md.
- [x] Preview presentation: actual registration components at desktop and phone sizes, with Australian confirmation, closed-country notice and mocked interest completion; actual signed-out /auth still opens. Real interest endpoint tested (valid, duplicate, invalid input, anonymous privacy), test row removed.
- [ ] Signed-in acceptance on DEV after the next backend update: needs a secure sign-in session and app-admin account, unavailable in this sandbox.
- [ ] PROD: held for Paul's release approval; the email system's refusal of new clubs was confirmed on DEV only.
