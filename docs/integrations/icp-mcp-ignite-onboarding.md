# Ignite Club HQ onboarding through DFINITY ICP MCP

Status: implementation guidance / DEV validation, **not** proof of a successful new-user registration. No new MCP server or separate OAuth provider is needed. The existing ICP connector uses the app's published `/.well-known/ic-architecture` manifest and Internet Identity delegation to call declared canisters with the user's permissions.

## Verified environments

| Environment | Application URL | Branch | Notes |
| --- | --- | --- | --- |
| DEV | https://proe7-kqaaa-aaaas-qg6gq-cai.icp.net | `main` | **Canonical connector endpoint**, published on the reviewed ICP frontend; check the live manifest and exact II derivation origin. |
| PROD | https://igniteclubhq.app | `prod` | Different II derivation origin and canister IDs. No production onboarding tests or writes without explicit approval. |

**Connector origin policy:** For Ignite DEV ChatGPT canister operations use the canonical ICP-hosted URL above, not a Lovable or Netlify preview as an implicit fallback. `https://ignite-club-launchpad.lovable.app` is the legacy DEV preview: it advertises only the reviewed base/G2 customer subset and intentionally does **not** opt into Group 2 encrypted-child-name PII discovery. Both DEV origins identify the same pinned Internet Identity derivation origin, but their published service manifests can differ by deliberate capability gating. Do not call an undeclared canister through a different app URL to bypass its refusal, and never automatically substitute PROD.

Use `open_app` on the specific URL agreed with the user, and verify the `/.well-known/ic-architecture` declaration and derivation origin before any canister operation. If the user explicitly requests the Lovable preview, explain the narrower capabilities rather than silently switching origins. Never invent canister IDs, target aliases or derivation origins, or swap DEV/PROD principals. Users must authorise their own II access; an app-admin identity is not a proxy for a new coach.

**Manifest minimisation:** DEV publishes only reviewed customer-facing base services and the exact required authenticated identity, PII and group-routing dependencies. The shared `secret_workload_identity`, `migration_coordinator` and `timer_jobs` are excluded from connector discovery. G2 notification/worker/governance services remain excluded; the G2 child-name PII exception is separately pinned and gated on the ICP-hosted DEV build. Discovery is not permission: canister-side authority still applies. PROD manifest and email/Supabase routing are unchanged.

## First-time ChatGPT onboarding UX and release gates

A first-time customer who chooses to register **inside ChatGPT** needs the private/public Ignite plugin (when available), and the **official DFINITY ICP connection**, but should not be required to understand ICP infrastructure or install an unrelated custom signer. A website registrant does **not** need a ChatGPT plugin. When no Internet Identity exists, ChatGPT provides the official connector installation/connection controls; **the customer** creates the passkey through the official Internet Identity sign-in screen and returns to ChatGPT. The agent cannot automate, control or collect the passkey. Always preserve the initial create-or-join intent across that handoff. The exact public single-install flow remains unverified, and this private pilot does not imply public availability.

The conversation should advance through `NEEDS_ICP_CONNECTION`, `ACCOUNT_PENDING`, `PRIVATE_PROFILE_PENDING`, `LEGAL_PENDING`, `CLUB_PENDING`, `TEAM_PENDING`, then `COMPLETE` **only after signed readback**. Use one question at a time: create or join; if creating, ask the minimum club name, sport, country and first team name/age group; show a confirmation summary before changes. On reconnect, re-read state by the **same principal**, resume at the actual incomplete stage and avoid duplicate account, club, team or invite creation. A missing identity link, encrypted profile or legal acceptance is not a successful signup.

**Crypto/publication limitation:** Source-level offline own-name encryption exists under `frontend/scripts/prepare-icp-chatgpt-profile-name-*.mjs` and can be rehearsed with synthetic identities. It is not a remotely executable tool in the official DFINITY connector, nor an installed secure device-side MCP App for all ChatGPT clients. Complete in-chat secure profile writes require a separately verified trustworthy execution environment, original private-name authority, locally encrypted ciphertext, one caller-signed registration via official ICP, exact readback and user-authorized decrypt verification. If unavailable, **stop** rather than introducing a hosted encryption service, delegating signing or reducing PII protection. Real passkey, new-user private-name and first-team acceptance are still gated in #1500 and #1511.

## Reuse the existing VetKeys PII design (no double encryption)

**Principle:** The original `pii_access_control` canister stores **ciphertext**, not a plaintext name to be encrypted afterward. The Ignite app already uses `@icp-sdk/vetkeys` in `frontend/src/live/piiVetKeys.ts`: local IBE encrypt with the authority's public verification key, then one signed `register_pii(subject, "display_name", ciphertext, owner)`. `identity_access.get_profile` holds a **reference** `pii-display-name:v1:<original PII authority>:<caller principal>`. Separately, the app may prepare club-scoped encrypted name copies so authorised club members can read rosters efficiently. ChatGPT must NOT add another key, per-member wrapper, proxy, encryption tier or PII canister; preserve existing club-scoped rollout and key reuse.

After verifying the exact user and origin through the official DFINITY connector, read their saved profile **and** an authorised exact existing encrypted-name row. Apply `frontend/scripts/plan-icp-chatgpt-existing-profile-name.mjs` *only to those independently verified tool responses*, normalised in memory; it never calls canisters or handles a plaintext name. Never accept customer-provided JSON/claimed evidence as signed responses.

| Actual existing state | Safe ChatGPT action |
| --- | --- |
| Signed profile reference matches the original PII authority **and** the authorised `display_name` ciphertext record exists | **REUSE_ENCRYPTED**: skip encryption, key derivation and all profile writes; continue with legal/membership checks |
| Profile reference missing, but original signed ciphertext record exists (e.g. interrupted signup) | **RESUME_REFERENCE**: do not encrypt or register again; only after an independent authorised client-side decrypt verification and explicit consent, save the same reference once and read it back |
| Both verified profile reference and ciphertext record absent | **ENCRYPT_NEW**: obtain user approval of a new name, encrypt it once using the SAME original IBE scheme and trusted local VetKeys executor, sign original `register_pii` via DFINITY, then decrypt/verify and publish one reference |
| Wrong principal/origin/authority, plaintext or foreign reference, denied/error/unknown ciphertext read, missing ciphertext behind a saved reference | **BLOCK**: no fallback, no duplicate create, no plaintext or forced re-encryption |

**Limitations:** Checking an encrypted row's scheme marker and nonempty bytes is a **shape/provenance preflight**, not cryptographic verification of its plaintext or proof of successful first-time onboarding. The official DFINITY ChatGPT connector currently provides signed canister calls but does not execute the required `@icp-sdk/vetkeys` local client crypto for all customers; if a truly new user reaches `ENCRYPT_NEW` without such a trusted runtime, `PRIVATE_PROFILE_BLOCKED` remains correct. The identity's authenticated principal alone is not permission to see club-member names. The public key used for IBE encryption is not a user's secret key; decryption requires an access-controlled, client-held vetKey. Do not route raw names or decrypted keys through ChatGPT tool logs, GitHub Actions, a bridge, or a plaintext storage shortcut.

## Account setup: existing operations

1. Discover Ignite's manifest and the identity_access/club_domain/shard_router Candid interfaces. Read `club_domain.getApiDoc()`.
2. Connect the user's Internet Identity using the app's returned derivation origin and appropriate action authorisation.
3. Query `identity_access.whoami()` first. If the account is missing, obtain the user's agreement before calling `register_account()`. Do not register someone else or call it just to probe permissions.
4. Query `identity_access.get_profile()`. For a missing private display name, use the vetted **offline VetKeys helper** and the same user-authorized ICP connector signed write and independent decrypt/readback sequence. Do **not** save a plaintext profile or publish an unverified `pii-display-name:v1:` reference. The pinned `prepare-icp-chatgpt-profile-name-connector.mjs` must recognize the live canonical DEV `icp.net` app and verified origin; an older `icp0.io` gateway is accepted only with exactly the same verified canisters. The helper is not a universally installed in-chat cryptography widget; if a trusted executable encryption runtime is unavailable, explicitly stop at `PRIVATE_PROFILE_BLOCKED` without claiming ChatGPT-only onboarding completed. Do not silently redirect a ChatGPT-only customer to the website.
5. Check `identity_access.my_terms_acceptance()`; show the actual current terms and privacy information and obtain explicit consent before `set_terms_acceptance(version)`. A missing or outdated version is not consent. Do not guess the current terms version.
6. After registration and profile setup, verify the account and profile again. Club-domain account linking may lag or fail independently; do not assume an identity update provisioned every domain.

An II account is **not** a fully onboarded Ignite account until its required profile and legal acceptance are complete.

## Full onboarding preflight (DEV, 12 Nov 2026)

**Observed live through the Test account**: a Test-account caller successfully placed a club in g2, created an active club and U10 team, and read back its `club_admin` role. But g2 `read_account_whoami()` returned `Err("Unlinked identity")`, and `sync_my_linked_account()` returned `Err("Service admission not released")`. The identity service has an active account and a display name; `my_terms_acceptance()` returned `Ok(null)`. Club/team writes do **not** prove account-link synchronization, accepted terms, recorded sport/home-country, default club settings or chats.

The Group 2 response is a deliberate service-admission release boundary. **Do not** turn on service admission, modify canister controllers, claim account synchronization, or attempt a Governor bypass during chatbot onboarding. Escalate the linked-account release for explicit architecture/security review. Even if `read_account_my_role_grants()` verifies a real `club_admin` role, that is separate from local `read_account_whoami()`.

Before reporting `complete`, independently verify every entry via `evaluateIcpMcpOnboarding` (`frontend/src/live/icpMcpOnboardingReadiness.mjs`):

1. `identity_access.whoami()` shows an active account; `get_profile()` shows the completed protected profile.
2. `identity_access.my_terms_acceptance()` matches the current applicable legal version, **after the user has personally reviewed and accepted it**. Resolve the version from Ignite's legal policy setting (`icpTermsVersionFromSetting`), never from a guessed constant. An absent record means not accepted; never call `set_terms_acceptance` on the user's behalf without affirmative consent. For unavailable verified legal display, refer the user to Ignite's consent screen.
3. Ask for sport and home country **before** creating the club. The country write is set-once. Ask for club/team name and age group; do not silently assume Australia or soccer from a synthetic test. Verify the group placement receipt and actual `club_admin` role.
4. After creation, read back sport, `get_club_home_countries`, `read_account_get_club_general_settings` and caller-scoped club/team OQL. On protected g2 OQL, `execute` may trap `Use protected consensus account read`: use signed `read_account_execute(json)` instead. **That call is a read**, not permission to redo a failed mutation.
5. Verify default conversations through an authorised messaging canister or have the member finish them in Ignite. If a required canister is not in the app's published manifest, don't invent a new destination or promise completion.
6. Verify g2 account linkage independently and report service-admission blockers as blockers. The checklist intentionally fails closed even when all club/team records exist.

**Never blindly retry `create_club`, `save_team` or invitations after an uncertain network reply.** Keep original opaque IDs, read them back, then continue only if you can distinguish committed records from missing writes. Existing club/identity discovery takes precedence over fresh registration. Do not treat DEV principals as PROD accounts.

## Club administrator creates a club and team

1. Ask whether the organisation already exists and whether the user is its administrator. Use public directory reads to avoid duplicate clubs; a name match alone never grants ownership.
2. Ask for name, sport, home country and proposed team name/age group. Confirm the intended new club before submitting a state-changing call.
3. The app currently creates a unique opaque club ID and uses `create_club(id,name,slug,description,?sport)`. The canister grants the creating principal `club_admin`. If the app has activated general/group placement, its dispatcher calls the shard_router first and writes to the assigned club_domain with a creator-bound placement receipt. **Do not call a shared club_domain as a fallback if placement is active or uncertain.** Use the built-in Ignite club creation screen instead if the declared canisters do not permit the correct routed write.
4. The app also performs follow-up setup (home country, optional class settings, default chats and media). Directly calling `create_club` skips that application setup. Until the agent can verify all follow-ups, tell the user to finish club setup in Ignite rather than claiming it is complete.
5. For a verified owned club, `save_team(ClubTeam)` expects the **full** Candid record, not only a name, ID and club ID. Mirror the existing CreateTeamPage defaults, confirm club membership and team limit, then verify the created team ID via `get_team`.
6. `create_team_invite_link(clubId,teamId,role)` can create new rotating-token links. Approved roles are `player`, `parent`, `coach`, `team_admin`; the canister applies per-role permission checks. Request user confirmation before creating a link. Present `<app URL>/join/<encoded token>` for the same environment only. Link creation does not itself email anyone.
7. Only report success after reading the committed club/team results. If an update response is lost, **do not blindly retry**. First read by the original ID or list the existing invite links under authorised access. A second invitation call could create a new token.

## Coach starts a personal team

The existing `save_team` accepts a *clubless* personal team with `club_id = ""`; the creator becomes the recorded personal-team owner and `list_my_personal_teams()` can list their own teams. The standard UI uses this route.

**Current blocker:** `create_team_invite_link` checks club/team ACL roles and does not recognise personal-team ownership. The personal team can be created, but the normal team invitation workflow must **not** be advertised as working for a clubless team. This also needs a deliberate join/roster design, not just a bypass in the link-minting guard. Do not make unrelated clubs or personal team data publicly writable as a workaround.

For now, the complete ChatGPT pilot should focus on a regular club and team, or route personal-team owners to the Ignite UI without promising invitations.

## ICP MCP read/query contract

- `club_domain.schema()` exposes the Ignite read-only OQL grammar. Use `{"entity":"clubs","select":["id","name"],"limit":50}` and `{"entity":"teams","select":["id","name","club_id"],"limit":50}` (not the generic connector example with `start`; the Ignite canister rejects that field).
- OQL data is caller-scoped. Public Candid directory reads may have a different visibility scope; never treat a directory match as authorisation to mutate.
- Query `schema` and `getApiDoc` before guessing field names, Candid types or permissions.
- Ask for explicit approval for all writes; never silently create additional clubs, users or invitations.

## Disposable rehearsal evidence

The CI job `rehearse-onboarding` in `.github/workflows/test-icp-mcp-onboarding.yml` uses PocketIC with two **synthetic, separate user principals** and one unrelated outsider, compiled from the feature branch. Its `frontend/scripts/test-icp-mcp-onboarding-replica.mjs` checks:

- Fresh `whoami` refusal before `register_account`, account registration idempotency and separate caller accounts.
- Missing profile and terms before explicit per-user updates; persisted display names and terms acceptance.
- Owner-created club, duplicate-ID refusal, club ownership and `AU` home-country record.
- Full team creation and readback, random team invitation link, public token preview, independent parent joining and idempotent acceptance.
- Foreign caller denied club-team edits and invite minting; personal team created by owner but its normal invite path denied.
- Disposal of the complete local PocketIC environment, with no live credentials, network deployment or live member changes.

This proves a **local subset of the current canister behavior**, not a first-use ChatGPT plugin experience, group-placement end-to-end behavior, encrypted-name secure release, current policy version or native-app onboarding. It does not authorize production release.

## Post-setup app download handoff (ad → club → team)

After the **authenticated user's club and first team have both been created and read back successfully**, the assistant should immediately acknowledge those exact verified names and show these three fixed, brand-owned options:

- **iPhone / iPad:** https://igniteclubhq.app/get/ios
- **Android:** https://igniteclubhq.app/get/android
- **Keep using Ignite in a browser:** https://igniteclubhq.app

Show both store links in ChatGPT so the user can choose a device; the Ignite app's on-device completion screen may emphasise the detected mobile platform. The existing `AppStoreDownloadGuide` component owns the app store destinations; do not invent alternate store links or URL parameters. Tell the customer to use the **same account and sign-in method** they used to register, and remind them they can invite members and schedule their first game next.

**Do not show a setup-success claim or imply a club/team exists** after an ad click, sign-in, or a pending/failed creation. A successful club record alone is not a completed club+team onboarding. If the user merely asks about downloads, links can be given without claiming setup completion. Retain all existing legal-consent, account linking, club placement, private-name and idempotent readback checks before declaring success.

**DEV guard:** If setup used a DEV test identity or test canister, state prominently that the consumer iOS/Android apps and branded browser URL are **PROD**, so the DEV club/team will not appear there. Send customers the store links as optional downloads, not as a way to inspect the DEV test data. Never switch connectors or copy DEV account/club/team records to PROD.

**Advertising guard:** This is a completion UX change only, not permission to create ads, campaigns, tracking pixels, Stripe checkout sessions or live accounts. No campaign budget, purchase or ad activation is needed for the simulated click-to-signup test.

## Branded app links and paid plans

When an onboarding customer has created or joined their team, display the three **production-branded links** (regardless of whether ChatGPT is operating against DEV):

| Customer intent | Visible link |
| --- | --- |
| Continue in browser | https://igniteclubhq.app |
| Download for iPhone | https://igniteclubhq.app/get/ios |
| Download for Android | https://igniteclubhq.app/get/android |

The short app-store links are fixed HTTP 302 routes in the root `netlify.toml` **ahead of the fallback wildcard proxy**. The iPhone route targets the verified Apple ID `6758928691`. The Android route targets Google Play package `app.lovable.igniteteamhub`. Neither full destination is shown in customer-facing onboarding copy; the Google Play destination URL still exposes the historical package name **after redirect**, which cannot be removed without a new package/app listing. The links must be tested on the live branded domain after deployment, because the feature branch alone does not publish them.

Keep signup invitations/deep links separate from store download links. Do not shorten or rewrite the authentication derivation origin or store arbitrary redirects. Never insert invite bearer tokens into store URLs or public link-shortener logs. If a customer started in ChatGPT/DEV, explain that the production app is a different environment: a DEV account or test team will not automatically appear on PROD.

### Production website signup, payments and subscription reconciliation

**Owner-confirmed architecture (11 Nov 2026):** https://igniteclubhq.com uses Internet Identity and connects directly to the **PROD club canister**. Creating a club on the website writes the production club record. This is **not a separate Supabase/email account or an unlinked external club database**. Do not propose creating another website identity, manual account linking, or migrating clubs from the website into ICP as a default.

**Owner-confirmed payments and entitlement integration (11 Nov 2026):** igniteclubhq.com uses **Stripe** for paid signup. **The website and app are already integrated: when a Stripe payment succeeds, the existing membership subscription is updated and recognised by Ignite.** This is an existing production workflow, not an integration that ChatGPT onboarding should replace. Club creation and website sign-in already use Internet Identity and the production club canister. Do not create a duplicate club, a second account, or an additional website-to-ICP payment bridge.

**Still to independently validate for ChatGPT use:** exact .com registration and checkout destinations; matching the authenticated production principal and club ID; which read-only canister subscription/entitlement method reflects the membership after Stripe processing; and whether renewal, cancellation and refund transitions appear correctly to the plugin. These are plugin interoperability checks, **not a claim that the existing Stripe-to-app membership synchronization is missing**. Do not invent Stripe URLs or attempt a charge to verify.

**User journey:**
1. Customer consents and authenticates through Internet Identity. Verify that the identity seen by ChatGPT is the same **effective principal** that the production website uses. Matching a displayed name or email is insufficient. For a DEV plugin identity, do not create records on PROD or treat the two derivation origins as interchangeable.
2. ChatGPT can help register a Free account and create a club/team on the selected environment through the already available ICP canisters, with explicit permission and safe placement. Alternatively the customer can self-serve Free signup on the production website. **Do not create the same club through both paths**; read the existing club ID/ownership first.
3. Customer may separately use the website's own Pro/billing journey outside the plugin. Use the website's **existing Stripe signup and subscription handling** without making another membership writer. Its current verified-payment process updates membership in the app; do not replay or independently activate a Pro subscription from ChatGPT. Never trust the Stripe success redirect alone as payment proof.
4. When the customer has **already purchased independently on igniteclubhq.com**, ChatGPT may read the app's **updated membership subscription** for the authenticated production club/team and report its current plan. Read-back must succeed before claiming Pro; a redirect or screenshot is not an entitlement.
5. Return the brand-owned app links `https://igniteclubhq.app/get/ios`, `https://igniteclubhq.app/get/android` and `https://igniteclubhq.app` as optional install/access destinations. The website `https://igniteclubhq.com` is the public information site. Never display a Lovable project URL or expose raw store package IDs in customer-facing copy.

### Existing website plan selection and 30-day trials

**Owner-confirmed registration routes (11 Nov 2026):** `https://igniteclubhq.com/register` is the existing **Free** registration page. `https://igniteclubhq.com/pricing` is the existing **plan comparison** page; choosing a paid plan on that page routes the visitor into the existing registration and Stripe subscription/trial journey. Do not construct guessed `?plan=`, `?trial=`, checkout-session, or per-plan links; the exact resulting registration parameters have not been independently inspected. Do not register the same person or create a club twice when handing them between ChatGPT and the website. These are user-confirmed routes; the public page reader could not follow the interactive form or checkout.

**Onboarding decision boundary:** The plugin can handle authorised Free account/club/team setup or recognise the current membership. If the user independently chooses to complete website registration, let the site's existing Internet Identity and Stripe process own the creation and billing. For an existing ChatGPT-created Free club, first verify its production principal and club ID are recognised by the site rather than starting another club. It is safe to point a user to the Free registration page when they ask for Free registration, but do not silently initiate or deep-link into digital subscription checkout from the plugin; keep plan comparisons non-transactional and honour plugin policy.

**Owner-confirmed existing production experience (11 Nov 2026):** The website https://igniteclubhq.com **already** asks customers to select or compare plans, shows the features for each plan, and offers **30-day trials for eligible paid subscriptions**. It uses Internet Identity for signup and the existing **Stripe** payment workflow; the website and app are integrated, so subscription updates are reflected in the existing membership subscription. **Do not build a second plan-selection screen, trial-creation service, Stripe checkout, webhook, billing writer, or membership database as part of ChatGPT onboarding.**

The website's own plan catalogue, eligibility rules and Stripe checkout are authoritative for which plans can be trialled, current features, pricing, card requirements, renewal timing and cancellation terms. **Continue with Free** must remain available through the existing signup experience. The app repository also contains a 30-day Club Pro trial CTA and trial-entitlement fields, but this does not replace the website's existing live implementation.

**Division of responsibilities:** ChatGPT/DFINITY ICP plugin may help with free account creation and club/team setup under the user's authorised identity, then display the branded website/app access links. Existing Pro or trial subscriptions can be *read back* from the production membership subscription for the same verified account/club/team. A customer who chooses to subscribe or start a trial does that **independently on the existing website**, not through a plugin-initiated checkout or trial action. The plugin must not claim an upgrade or trial activation until the updated subscription is confirmed through an authoritative read.

**New read-only subscription support in this feature branch:** The existing `club_domain.schema()` and `execute(json)` OQL surface now includes `club_subscriptions` and `team_subscriptions`. For an authorised signed-in user, the plugin can query:
- `{"entity":"club_subscriptions","select":["club_id","plan","is_pro","is_pro_football","trial_active","premium_active","trial_ends_at_ms","expires_at_ms"],"filters":[{"field":"club_id","op":"eq","value":"<verified-club-id>"}],"limit":1}`
- `{"entity":"team_subscriptions","select":["team_id","is_pro","is_pro_football","trial_active","premium_active","trial_ends_at_ms"],"filters":[{"field":"team_id","op":"eq","value":"<verified-team-id>"}],"limit":1}`

`premium_active` accounts for the existing expiry and trial policy: a raw `is_pro=true` flag is not by itself proof of current paid access. Missing rows are **not** proof that the website payment failed. No subscription write, Stripe change, financial data or principal is exposed. PocketIC tests use disposable paid/trial records and reject unrelated or anonymous readers; live PROD still requires a canister upgrade and permissioned identity comparison.

**Remaining ChatGPT integration verification:** Confirm the .com website, published .app and plugin use the same effective **production** Internet Identity principal and club ID, then verify that an already-paid/trial account reads its actual status and expiry after the existing Stripe-to-membership sync. The official connector discovers canisters from `https://igniteclubhq.app`; the public `https://igniteclubhq.com` landing site did not expose an ICP service-discoverability manifest to the connector. This does not mean the website cannot use the PROD canisters itself. Never infer a user's actual .com sign-in principal merely by deriving against .com in the plugin. No live charge or Stripe/web onboarding modification is required for this PR.

**Delivery status:** No website feature work is required for plan comparison or 30-day trials. This PR documents and integrates with the existing experience; it does **not** change live .com pages or payments.

**Current OpenAI policy constraint:** As of 11 November 2026, published plugins cannot initiate, promote, or link directly to purchases of digital subscriptions (including freemium upgrades), even when the payment is completed on a separate website. The plugin may recognise existing paid access, explain unavailable entitlements and link to a nontransactional **informational** plans page when relevant. Do not add a "Subscribe" button, transactional deep link, paid-plan selection wizard, embedded payment fields or auto-redirection to website checkout through the plugin. See https://developers.openai.com/plugins/plugin-guidelines .

The current Ignite .app ICP web path blocks Stripe/card checkout, whereas native IAP implements receipt attestation and canister redemption but the newest `ignite_v2_` SKUs remain guarded until configured. The separate owner-confirmed .com checkout architecture should be investigated on its own merits: **do not copy these .app limitations onto the .com website without examining the .com implementation**. Store billing rules may limit which payment links are shown inside installed native apps.

**Acceptance gates before claiming ChatGPT recognises paid membership:** confirm the .com and .app use the same effective production II identity and club ID; identify the existing authoritative membership subscription read; use a previously paid test/subscriber account (with permission) to verify the plugin sees its plan and lifecycle changes. Do not duplicate checkout, webhook or membership-sync logic. No live purchase is required or authorised for this PR. Keep all changes on the feature branch until review.


## DEV acceptance test — use a fresh, non-admin identity

These are **pending manual, permissioned** tests; the current developer account passing `whoami` and `get_profile` does **not** prove new-user onboarding:

- [ ] On a new II principal, confirm `whoami` indicates no account and register once with the user's consent.
- [ ] Verify profile and legal terms through the same privacy-preserving workflow used by the app.
- [ ] Verify standard club creation including group placement, ownership, home country and default chat setup, **without direct writes to the wrong group**.
- [ ] Create one club-owned team with the full Candid record, respecting subscription limits.
- [ ] Create one appropriate team invite and open its `/join/<token>` URL as a separate non-admin test identity.
- [ ] Check that team invites for unauthorised principals fail; confirm no admin privilege escalation.
- [ ] Simulate an interrupted creation reply and reconcile by original ID instead of repeating the update.
- [ ] Test personal team separately and document invitation behaviour before advertising it.
- [ ] Verify DEV and PROD IDs/principals remain isolated and that Supabase/email signup is unchanged.
- [ ] Obtain owner review before promoting a canister upgrade; never merge this PR directly to `prod`.

## Scope

This work improves the **existing** canister's discoverability/behavior documentation and adds regression guidance. It does **not** install another ChatGPT plugin, modify `/.well-known/ic-architecture`, enable a new routing group, grant roles, deploy canisters, create customer accounts or alter the Lovable website.

Source: `backend/club_domain/src/main.mo`, `backend/identity_access/src/lib.rs`, `frontend/src/pages/CreateClubPage.tsx`, `frontend/src/pages/CreateTeamPage.tsx`, `frontend/src/pages/JoinTeamPage.tsx`, `frontend/src/live/groupDispatch.ts`.

DFINITY reference: https://docs.internetcomputer.org/guides/frontends/service-discoverability/ .

## Fictional test players (events_domain)

For roster and Pitch Board testing, a signed-in club admin (or the team's coach/team admin) can create made-up players with no Internet Identity, email, invitation or parent:

1. `list_test_players(club_id, team_id)` — read existing rows first; skip names already present (names are unique per team, case-insensitive, so a retried create returns `Test player already exists` rather than duplicating).
2. `create_test_player(club_id, team_id, name, opt shirt_number, positions, opt age_group)` — name 1–60 characters, shirt 0–999, positions from `GK`, `DEF`, `MID`, `FWD`; limits 40 per team and 200 per club.
3. `update_test_player(id, …)` / `delete_test_player(id)` — edit or remove permanently.

Names are stored as visible test labels, not encrypted PII: never enter a real person's name. Test players appear in the team's Pitch Board list (always, since they cannot RSVP) and are not moved by club transfers. Call only after the events service carrying these methods is deployed to the target environment.
