# Ignite one-team Free pilot

Start with Home on an approved native build. Use the chat thread, media header and events schedule as separate measurement surfaces when each passes review. The app continues to show Ignite-managed advertising and sponsorship according to its existing settings. Historical `messages_page` counts contain mixed inbox, thread and media traffic. Use the new placement labels for later first-party reporting and keep those historical counts together.

## Configure AdMob

In Google AdMob, register an Android app and an iOS app for `app.lovable.igniteteamhub`. Create a **Native advanced** unit named Home for each. The Home pilot uses a small native ad inside the page. Google handles ad attribution, taps and impression counting.

Add the following public build settings to the Codemagic environment used by the app.

| Setting | Value |
| --- | --- |
| `IGNITE_ADMOB_ANDROID_APP_ID`, `IGNITE_ADMOB_IOS_APP_ID` | The respective AdMob app ID containing `~` |
| `IGNITE_ADMOB_ANDROID_HOME_AD_UNIT_ID`, `IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID` | The respective Home Native advanced unit ID containing `/` |
| `IGNITE_ADMOB_PILOT_SCOPES` | Comma-separated SHA-256 hashes for approved account, profile and club combinations |
| `IGNITE_ADMOB_PILOT_EXPIRES_AT` | UTC timestamp with seconds, for example `2027-01-01T00:00:00Z` |
| `IGNITE_ADMOB_ANDROID_MODE`, `IGNITE_ADMOB_IOS_MODE` | `off` by default. Set `live` only when intentionally building for the approved pilot with your publisher units. |
| `IGNITE_ADMOB_ANDROID_DEBUG_MODE`, `IGNITE_ADMOB_IOS_DEBUG_MODE` | Optional `test` for the native debug workflows. They use Google's demo app and ad unit automatically. |

Confirm adult eligibility out of band for each pilot participant before including their scope. For a participant's own Internet Identity profile, the account ID and profile ID are both the principal from their Ignite sign-in. The selected club ID is the ID used in its Ignite URL. Compute the hash locally and provide only the result to the build.

```sh
read -r -p 'Ignite Internet Identity principal: ' pilot_account
read -r -p 'Ignite club ID: ' pilot_club
printf '%s\n%s\n' "$pilot_account" "$pilot_club" | node -e '
const { createHash } = require("node:crypto");
const [account, club] = require("node:fs").readFileSync(0, "utf8").trimEnd().split("\n");
if (!account || !club) process.exit(1);
console.log(createHash("sha256").update(JSON.stringify(["icp", account, account, club])).digest("hex"));
'
unset pilot_account pilot_club
```

Use the build to sign in with the approved account, select its approved Free club, and choose **Show pilot ads** on Home. The app checks the current club, team and IAP entitlements and uses Google's User Messaging Platform for privacy choices before loading an ad. The app pauses a visible ad when an overlay covers Home, retires it on navigation or scope changes, and requests non-personalized ads. Legacy Supabase accounts and the web app are outside this pilot. Published terms, account-age rules, consent setup and production targeting need separate review before a broader rollout.

Set `IGNITE_ADMOB_APP_ADS_PUBLISHER_ID` in the website build environment used for the developer website listed on both store listings. That build generates `/app-ads.txt` with your Google publisher ID. Verify the published file from AdMob and configure the applicable privacy messages in the AdMob console before using live units.

## Offline Home rehearsal

Run the eligibility and banner lifecycle rehearsal alongside the cost calculator checks.

```sh
node --test scripts/free-plan-banner-rehearsal.test.mjs scripts/free-plan-pilot.test.mjs
```

The Android and iOS scenarios use synthetic eligibility decisions and an in-memory banner. The rehearsal checks that Home waits for a positive scoped decision, a late eligibility response cannot authorise a new visit, and a creative prepared for a previous visit cannot attach to the current one. It checks immediate removal after navigation, backgrounding, account changes or decision invalidation, removal at expiry, and one impression per banner. The adapter records the request, match and impression as separate events. Rehearsal sends no network requests and produces no earnings evidence.

The rehearsal assumes preparation can complete without displaying a banner. The inline native feed separately needs device verification for in-flight requests, removal of displayed ads and rejection of late callbacks. Treat each named install, platform and test unit as its own test result.

## Before requesting a test banner

Use a signed build for nominated physical test devices with Google test ad units. Verify the platform application IDs, SDK initialisation and app-ads.txt configuration. Show the ad in a measured slot with space for its actual size. Exercise the bottom navigation, keyboard, text scaling, rotation and accessibility on physical iOS and Android.

The request path needs an authoritative, account-bound adult eligibility result, the current privacy and consent result, explicit permission for the platform and placement, and a fresh positive decision that the selected club is on the one-team Free plan. Paid teams, trials, unresolved entitlement, unknown age, child or supervised profiles and a missing consent result are ineligible. Re-evaluate the same account, club and placement immediately before a request and retire the slot on navigation, backgrounding or identity, profile or entitlement change. Drop callbacks from an old slot. Review the child, privacy and consent flows before the first eligible user is enrolled.

## Physical-device acceptance

Run these checks on iOS and Android with approved test accounts, a test-only unit and the signed, isolated candidate build. Use synthetic profiles for blocked age cases and keep account identifiers out of the acceptance record.

| Scenario | Required result |
| --- | --- |
| Eligible adult opens Home with confirmed consent and one-team Free | One test request while the banner slot is visible. An SDK impression is recorded once when it arrives. A no-fill response leaves the slot empty. |
| Paid or trial club, unresolved entitlement, age unknown, child or supervised profile, no consent, or unenrolled account | Zero requests for each case. |
| Leave Home, hide the slot, background the app, or switch profiles or clubs while a request is in flight | The previous creative never appears in the new context. Returning to Home requires a fresh scoped decision. |
| Withdraw consent or recheck entitlement while Home remains visible | Remove the banner immediately. Require a new positive decision before another request and ignore late impressions from the retired creative. |
| Rotate, change text size, use assistive navigation and open the keyboard | The banner stays inside its reserved slot and remains clear of app controls and the system navigation area. |

Retain the build commit and version, platform and OS, scenario outcome, and aggregate request, match and impression counts or screenshots with personal information removed.

The existing first-party view timer does not measure foreground slot visibility or SDK impressions. Keep house ads, sponsors, eligible visits, visible seconds, SDK requests, matches, displayed impressions and publisher earnings separate. Count only foreground slot visibility. Never add player names, messages, birthdays, account identifiers or ad identifiers to the pilot export.

## Gather a 30-day export

Use the same complete UTC window and exact Free cohort for each source, with an exclusive end. Prepare separate onboarding, steady-state and quiet-month reports. Count unique eligible adults once across clubs, teams, placements and devices. Join within the authorised analytics system and export the aggregate only. Keep evidence receipts with the owner so a reviewer can verify dates, cohort and currency.

1. From OpenCloud billing, reconcile the allocated share of the engine, settled vetKeys debits, attributable storage and bandwidth, and other recurring infrastructure. Record one-time onboarding infrastructure separately. The DEV and PROD inventories share an engine. Allocate its recurring cost once. Cycles transfers and proxy top-ups are funding movements, so use the associated settled charges for spend.
2. From the authorised cohort rollup, export club count, active team count and deduplicated eligible adult count. Use the approved eligibility decisions without exporting their underlying attributes.
3. From the placement and AdMob reports, export one row for every measured platform and placement, including measured zeroes. Reconcile request, match and display carry-over when building the same-window funnel. Use publisher earnings and record the conversion to AUD when the report is in another currency. Keep test traffic in a rehearsal export.

Run the reconciliation locally.

```sh
node scripts/free-plan-pilot.mjs /path/to/aggregate-export.json
```

The example below is a synthetic rehearsal, not an observed result. Amounts are integer AUD cents. `engine`, `vetKeys`, `storage`, `bandwidth` and `otherInfrastructure` are recurring. Include `onboarding` for one-time infrastructure charged to that window. A missing amount needs a reconciled export. An explicit zero means it was measured as zero.

```json
{
  "evidence": "rehearsal",
  "phase": "onboarding",
  "startUtc": "2026-11-01",
  "endUtc": "2026-12-01",
  "cohort": { "clubs": 25, "activeTeams": 24, "uniqueEligibleAdults": 75 },
  "costAudCents": {
    "engine": 500, "vetKeys": 200, "storage": 50, "bandwidth": 51,
    "otherInfrastructure": 100, "onboarding": 100
  },
  "delivery": [
    {
      "platform": "android", "placement": "home", "eligibleVisits": 450,
      "visibleSeconds": 27000, "requests": 1000, "matched": 800,
      "impressions": 600, "publisherRevenueAudCents": 1400
    }
  ]
}
```

The report reconciles publisher revenue against 125% of infrastructure costs, rounded up to the next cent. A rehearsal can show the arithmetic but cannot pass the measured cost target. Review both steady and quiet windows, the authorised cohort size and capacity under match-day load before deciding whether to expand the plan.
