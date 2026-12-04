# ICP rewards and leaderboard deep audit — 4 December 2026

## Verdict

**ICP rewards are only partially working.** The implementation has real club-scoped balances, history, reward catalogs, redemptions and member/team leaderboard reads. It is not yet safe to describe the whole rewards feature, or its notifications, as working.

The highest-impact confirmed problems are:

1. Home reward redemption and claim actions still write to Supabase in ICP mode.
2. Once-only early-RSVP and streak awards do not reliably deduplicate.
3. Duty and attendance points have no ICP award producer despite UI promises/navigation types.
4. Leaderboard alerts do not detect an improvement and reward-alert taps are dead ends.
5. Reward notification creation is browser-controlled and not tied to an authoritative points event.
6. Profile child redemption is offered to parents but the canister permits it only for staff.

No application code or PROD configuration/data was changed during this audit.

## Evidence and limits

Audited source: `7103d6b76c86fc3eaa461db2f04eb5b56dbc0eab` on `main` (DEV).

- DEV backend deployment run `47244792435` succeeded for this exact commit; gate, build, backend and frontend jobs all succeeded. DEV web deployment run `47244792446` also succeeded.
- `deploy/mainnet/backend-release.json` records the same points module hash for g1/g2 (`c743d1a8…68e1`) and the same queue hash for g1/g2 (`100b0197…d95`), but explicitly says `liveAcceptance: false`.
- Anonymous read-only DEV health checks succeeded:

| Group | Service | Cycles | Memory |
|---|---|---:|---:|
| g1 | club_points_domain | 2.036 T | 48.6 MB |
| g2 | club_points_domain | 1.211 T | 31.6 MB |
| g1 | notification_queue | 4.549 T | 268.4 MB |
| g2 | notification_queue | 1.344 T | 201.3 MB |

- Both points services and both queues therefore exist and respond. This does not prove authenticated writes, current role wiring, event creation or phone delivery.
- The scheduled TEST native-sender run `47244923761` succeeded. A successful worker run is not a reward-specific delivery receipt.
- Focused frontend suites: **19 files / 152 tests passed in ICP mode and the same 152 in Supabase mode**. A further **5 files / 55 ICP notification tests passed** for push text, club scoping, ordering and unread counts.
- `club_points_domain` and `notification_queue` compile with Motoko 1.16.1. The points role-mirror assertions execute successfully. Compiler output retains existing warnings only.
- Signed-in end-to-end checks were unavailable: this user-managed backend cannot mint a member session here. No live points were awarded, no rewards were redeemed, no push/email was sent and no data was mutated.

Existing tests are mostly mocked contract/unit tests. They do not cover the cross-screen and concurrency failures below.

## Functionality matrix

| Area | Status | Audit result |
|---|---|---|
| Club balances and ledger history | Partial | Real materialized balances and history exist. Cross-club reads can omit failed clubs; Profile history is capped at 100 rows per club with no pagination. |
| Chat, photo-upload and photo-comment earning | Implemented, best-effort | Browser producers award fixed 2/3/1 point values with daily caps. Closing/losing the client can lose the side effect. “Chat and react” does not have a reaction-points producer. |
| Early RSVP points | Defective | Award and notification producers exist, but once-only dedup compares the wrong stored field and is not atomic. |
| Streak bonuses | Defective | Streak calculation and award exist; the same once-only defect affects weekly dedup, with an additional non-atomic browser history pre-check. |
| Duty points | Missing ICP path | UI promises 10 points 24 hours after a game, but no events/timer/points-domain award call was found. `duty_points` is only a navigation/notification type. |
| Attendance points | Missing ICP path | No ICP award producer was found. `attendance_points` is only a navigation/notification type; migration code explicitly lacks receipt support. |
| Player of Match | Partial | Adult/child points and base alerts are routed through ICP. ICP does not produce the email-mode reward-unlocked threshold text on this path. |
| Manual admin adjustment | Partial/missing UI | Backend supports signed adjustments and team-point reset is ICP-routed. The app-admin Manage Users award control belongs only to the Supabase screen; the real ICP Manage Users screen has no points-award control. |
| Reward catalog and administration | Partial | Club admin create/update/delete and catalog reads exist. Reward IDs can collide after deletion; management controls can render for non-admins and then be refused by the backend. |
| Profile self-redemption | Partial | ICP debit, pending redemption and history write exist. The Profile caller supplies no idempotency key and does not explicitly invalidate balance/history caches. |
| Profile child redemption | Broken for ordinary parents | UI offers children, but `redeem_reward` allows a child subject only for club/team staff, not a parent/guardian. |
| Home redemption and claim | Broken in ICP mode | Reads are ICP-routed, but redemption calls `redeem_club_reward` and claim updates `reward_redemptions` directly in Supabase. |
| Redemption approval/fulfilment/refund | Partial | Backend state transitions and compensating refund exist; Profile uses them. Home claim is Supabase-only and notification failure is best-effort. |
| Member/team leaderboard | Partial | All-time member and roster-aggregated team rankings exist. Week/month are not selectable, off-top-50 viewer rank is absent, child naming can fall back, and read errors can look like no activity. |
| Reward emails | Missing | ICP redemption has no confirmation-email equivalent; the email worker does not claim points/notification-queue reward jobs. |
| Reward inbox/native push | Partial/unreliable | Generic rows can become inbox/native alerts, but creation is best-effort and browser-driven, preferences are inconsistent, and in-app reward taps do not navigate. |

## Confirmed findings

### P0 — Home actions use the wrong backend

`frontend/src/pages/HomePage.tsx:1146-1154` calls Supabase `redeem_club_reward` directly. `HomePage.tsx:1264-1311` fulfils and notifies administrators through Supabase tables. These mutations back rendered controls at `HomePage.tsx:2481,2489`.

The equivalent Profile paths correctly use `withFeatureBackend` (`frontend/src/components/RewardRedemptionCard.tsx:409-429,452-471`). Home can therefore display ICP rewards and then attempt an email-backend mutation. This also violates the standing no-Supabase-fallback rule for ICP application writes.

### P0 — “Award once” does not enforce once-only awards

`backend/club_points_domain/src/main.mo:409-415` checks `source_id == ?scope_id`, but the actual award stores the separately supplied `source_id` at `main.mo:370-375`.

Both current once-only callers omit `sourceId`:

- Early RSVP: `frontend/src/lib/earlyRsvpPoints.ts:142-150`.
- Weekly streak: `frontend/src/lib/engagementGamification.ts:247-255`.

They therefore store `source_id = null` while duplicate checks look for `source_id = ?scopeId`. Sequential repeats are not blocked by the canister check. In addition, the check and write span further awaits, so concurrent calls can both pass before either writes (`main.mo:327-377,400-415`). The comments claiming atomic dedup are incorrect.

### P0 — Reward notifications are not authorized against real events

The points service does not emit notification/outbox rows after award, redemption, approval, fulfilment or cancellation (`backend/club_points_domain/src/main.mo:375-377,761-762,789-790,810-811,846-847`). Browser code creates generic queue rows instead.

Generic enqueue authenticates the caller and validates fields, but reward kinds have no recipient ownership, club membership, manager authority or ledger-receipt check (`backend/notification_queue/src/main.mo:535-588`). Delivery-time membership/preference checks do not prove the claimed points or rank event happened. An admitted caller can submit fabricated reward/leaderboard notices.

Persistence and notification are not atomic: a successful award/redemption can have no alert, while a fabricated alert can exist without an award.

### P1 — Leaderboard alerts do not measure a leaderboard change

`frontend/src/lib/engagementGamification.ts:67-115` fetches the current all-time user top 20 and alerts whenever the user appears in it. It stores/compares no previous rank. After the 24-hour best-effort dedup expires, an unchanged or fallen rank can alert again. The ordinal formatting also produces `#1st`, `#2nd`, etc.

No backend rank-up/down, new-leader, displaced-leader, child-placement or team-placement event producer was found.

The browser dedup itself is non-atomic and uses a random idempotency key (`frontend/src/lib/gamificationNotify.ts:66-85`), so concurrent producers can duplicate alerts.

### P1 — ICP reward-alert taps are dead ends

Both inbox and header use the ICP resolver before the email-mode switch. `frontend/src/lib/icpNotificationRoute.ts:78-151` has no points/reward/streak/leaderboard cases and returns `/notifications` for unknown kinds; it also returns immediately when `relatedId` is absent. Generic browser enqueues always store `related_id = null` (`backend/notification_queue/src/main.mo:572-584`).

The inbox deliberately stays put for that fallback (`frontend/src/pages/NotificationsPage.tsx:830-849`). The later email-only switch does contain the desired points/history and leaderboard destinations (`NotificationsPage.tsx:1194-1205`), but ICP never reaches it.

### P1 — Parent/child redemption contract mismatch

The Profile UI offers redemption for children, and calls the canister with a child subject (`frontend/src/components/RewardRedemptionCard.tsx:409-414`). The canister allows a child subject only when `isClubAdminOrCoach` passes (`backend/club_points_domain/src/main.mo:718-722`). An ordinary parent/guardian is refused. Child balance/history reads likewise have no parent link (`main.mo:232-240`).

### P1 — Duty and attendance earning are absent

The event form says volunteers earn 10 points 24 hours after a game (`frontend/src/components/event/EventFormShared.tsx:195`). No call from events/timers to `club_points_domain.award_points` and no frontend `awardLivePoints` duty producer was found. Attendance has the same gap. Existing `duty_points`/`attendance_points` navigation cases are not producers.

### P1 — Redemption retry and record integrity defects

- Redemption idempotency lookup is club-wide and returns an existing row without comparing requester, subject, reward or payload (`backend/club_points_domain/src/main.mo:723-730`). Missing keys allow repeated debits.
- Profile calls `redeemLiveReward` without the available idempotency argument (`frontend/src/components/RewardRedemptionCard.tsx:414`; adapter support at `frontend/src/live/features/points.ts:353-363`).
- Reward IDs use the current catalog array size (`backend/club_points_domain/src/main.mo:628`). Deleting a nonfinal reward and creating another can reuse a surviving reward's ID, making later updates/deletes ambiguous (`main.mo:656,676`).

### P1 — Authorization freshness and scope are uneven

Reward catalog create/update/delete refresh current roles from `club_domain` (`backend/club_points_domain/src/main.mo:624-625,652-653,674-675`). Awarding and redemption administration rely on the local role mirror instead (`main.mo:338,770-774,784,804,827`). Removed staff can retain authority until that mirror is refreshed.

`isClubAdminOrCoach` treats any club-row `team_admin` or `coach` grant as club-wide authority without checking its `team_id` (`main.mo:168-169,217-219`). Award subjects and child IDs are not validated against current club/team membership (`main.mo:327-338`). These are authorization findings, not live exploit results.

### P2 — Preferences, email and delivery are not at parity

Queue preferences cover only kinds beginning `reward` (`backend/notification_queue/src/main.mo:494-511`). `points_awarded`, `early_rsvp_points`, `streak_progress`, `streak_bonus` and `leaderboard_update` bypass the rewards preference even though the UI classifies them as rewards.

Single-row enqueue does not apply preferences before creating an unread inbox row. Delivery rechecks preferences/membership, so inbox presence does not prove push delivery. Native availability is rollout/configuration-dependent. ICP reward email is not implemented; Profile says so explicitly (`frontend/src/components/RewardRedemptionCard.tsx:427`).

### P2 — Leaderboard semantics, privacy and completeness

Backend rankings sum signed history, including redemption debits and refunds (`backend/club_points_domain/src/main.mo:550-576`). Rankings therefore measure net point movement, not gross points earned. This should be confirmed as intended product behavior.

The backend stores `season_id` but does not filter leaderboards by it. It explicitly delegates opt-out filtering to callers because it has no opt-out mirror (`main.mo:548-552`). Frontend ICP rows hardcode `hidden: false` (`frontend/src/pages/LeaderboardPage.tsx:166-188`), so privacy parity is not established.

Other limits:

- Only all-time is selectable (`LeaderboardPage.tsx:25,68-69`).
- Viewer rank outside the top 50 cannot appear in the sticky card (`LeaderboardPage.tsx:159,166-175,238-240,332-337`).
- Team aggregation reads at most 1,000 adult and child entries (`frontend/src/live/features/points.ts:478-518`).
- Query failures can render as “No points earned” or hide the team card (`LeaderboardPage.tsx:289-322`; `frontend/src/components/team/TeamRankCard.tsx:34-58`).
- Full-history scans and sorts occur before `top_n` truncation (`backend/club_points_domain/src/main.mo:554-576`), so the limit does not bound computation.

### P2 — Partial data can look complete

ICP cross-club history/redemption readers retain successful clubs when another club fails (`frontend/src/lib/icpRewardsReads.ts:136-184`; `frontend/src/live/crossGroupClubs.ts:20-29`). The UI can therefore show a partial history or pending-claim set without an incomplete-data warning. Profile redemption also leaves balance/history cache families without explicit invalidation (`frontend/src/components/RewardRedemptionCard.tsx:431-437`).

## Recommended repair order

1. Route Home redemption/claim through the existing Profile/ICP adapters and add signed-in regression coverage.
2. Fix once-only dedup to compare the actual canonical key and make check-plus-write genuinely atomic; test sequential and concurrent early-RSVP/streak repeats.
3. Decide and implement the missing duty/attendance server-side earning path; do not advertise it until then.
4. Move reward event creation behind server authorization or a trusted service receipt, then generate leaderboard alerts from actual previous/current rank transitions.
5. Add ICP reward routes and related metadata, unify all reward kinds under reward preferences, and define email/push parity explicitly.
6. Align parent/child redemption permissions with the UI and bind redemption idempotency to caller, subject, reward and payload.
7. Replace size-based reward IDs, refresh roles for every privileged mutation, enforce team scope/membership, then address leaderboard privacy/completeness and partial-read warnings.

## Minimum manual acceptance after repairs

Use two DEV accounts, one club admin and one ordinary parent, plus one child and one registered test phone:

1. Redeem and fulfil the same reward from Home and Profile; verify one debit, one history entry, correct balance after reload, and administrator/member alerts.
2. Redeem for a child as the parent and verify staff-only/unauthorized cases remain refused.
3. Submit the same early RSVP and weekly streak action repeatedly and concurrently; verify exactly one award and one intended alert.
4. Complete a duty and attendance-qualified event; verify the promised points at the promised time.
5. Cross a leaderboard rank upward, remain at the same rank, and fall; verify exactly one alert only for the intended transition and that its tap opens the leaderboard.
6. Disable reward notifications; verify every reward/points/streak/leaderboard kind follows that choice in inbox and phone delivery.
7. Revoke a coach/admin and confirm awarding/redemption administration stops on the next attempted action; confirm team staff cannot affect other teams/clubs.
8. Simulate one club read failing in a multi-club account; verify the UI says data is incomplete rather than showing an empty or complete-looking result.

Physical push, native tap and actual email acceptance remain separate from browser emulation and mocked tests.

## DEV implementation follow-up

This follow-up applies to the DEV release branch based on audit commit `2c85ff087`.

| Audit item | Implementation |
|---|---|
| Home and Profile redemption | Both entry points use the points feature router with a stable request key. ICP writes use the signed principal. The email callbacks run only in email mode. The confirmation remains open when eligibility or the write fails. |
| Once-only awards | The points canister checks the club, subject, rule and canonical source after authorization. The receipt, signed balance and ledger commit together. A matching retry returns the original receipt. |
| Early RSVP and duty | Events persist an early-RSVP job with the accepted RSVP. A qualifying early response earns 5 points. A completed game duty earns 10 points at or after game end plus 24 hours. The points canister accepts these events only from its paired events service and checks membership, club entitlement and the subject. |
| Attendance | Pending the existing email-mode eligibility rule, amount and timing. The checked-in email migrations include an `attendance_points_awarded` flag, with no matching award policy or job implementation. Generic points writes reject attendance event types. |
| Reward notices | Points records the notice in the same update as its ledger or redemption receipt. The paired queue pulls the receipt, checks current club membership and preferences, and deduplicates across retries and inbox cleanup. Browser enqueue and fan-out reject reward kinds and the reward notice namespace. Notification bodies omit names, chat content and private reward details. |
| Leaderboard alerts | An award compares rank before and after the ledger write. A strict improvement into or within the top 20 creates one alert, formatted as `#1`, `#2` or `#3`. Ties use a stable subject-ID order. |
| Notification navigation | Points and claim notifications open Profile Points History. Existing streak and leaderboard notices open the leaderboard. Both paths use the notification's club and work without a related ID. |
| Guardian redemption and administration | The club service verifies current membership, team scope and the guardian link. Confirmation options and canister writes use that proof. Club admins, team-scoped staff, app admins and ordinary members have distinct permissions. Current membership and grants replace stale caller mirrors before privileged writes. |
| Stable reward and redemption identity | New IDs use a canister-local monotonic sequence with a canister namespace. Redemption retries are bound to the authenticated requester, club, subject and reward. Historical IDs and references are retained. |
| Notification preferences | Points, RSVP, duty, attendance, streak, leaderboard and reward kinds share the rewards preference. Player of the Match keeps its separate preference. A disabled category creates no new unread reward row. |
| Leaderboard and history reads | The server excludes opted-out members from other viewers' rankings and returns the viewer's actual club rank beyond the top 50. Team scores use bounded batches. Profile history loads in pages with a partial-read warning. A leaderboard read failure presents a retry. |

The migration adds durable counters and queues without rewriting historical rows. Historical once-only entries with a null source lack evidence tying them to a specific event or week. Existing records remain intact. DEV settings pin each points service to the club, events and queue authorities in its own group.

### Validation and release evidence

- Motoko 1.16.1 compiled all four service modules. Their stable signatures passed the compiler's upgrade compatibility check against `2c85ff087`.
- The full frontend TypeScript check passed using `npx tsc -p tsconfig.app.json --pretty false`. Strict type checking and lint passed.
- The affected frontend suite passed 110 tests in email/Supabase mode and 103 in ICP mode across 17 files in each mode. The suite covers mocked canister routing, rendered redemption eligibility and leaderboard states, notification navigation and paginated reads.
- Both generated Candid binding sets were rebuilt. The contract drift check passed for 17 active services.
- Eight PocketIC tests passed on the actual club, points, events and notification canisters. The tests covered concurrent awards and redemptions, invalid source IDs, forged notifications and foreign scopes, linked guardians, team-scoped coach denial, revoked club-admin ledger access, early RSVP, delayed duty, an off-page rank, a real rank improvement and notification preferences.
- The Motoko role-mirror and reward-kind regressions passed. Eight DEV reconciliation and per-group authority tests passed.
- The DEV ICP-only release-mode web bundle built locally. Headless Chromium loaded Home, Profile Points History, Leaderboard and Notifications with a mobile viewport, unsigned and without uncaught script errors. The bundle and tests used no Resend configuration or email credentials.

### Remaining acceptance

- Confirm the email-mode attendance rule before enabling an attendance producer and publishing the coordinated DEV release.
- After deployment, use signed-in DEV accounts to redeem and claim on Home and Profile, verify recipient balances and the unread inbox, tap a reward alert with no related ID, and toggle leaderboard visibility. Include a linked guardian, an unrelated adult and accounts in both DEV groups where available.
- Verify alert delivery on physical iOS and Android devices and confirm email-mode club flows. The existing DEV native sender's allowlist covers test and encrypted-chat alerts. Reward inbox entries are queued through the notification service. Reward email and physical-device push remain unverified.
