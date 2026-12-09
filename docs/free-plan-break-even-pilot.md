# Ignite one-team Free pilot

Start with Home on one approved native test build. Use the chat thread, media header and events schedule as separate measurement surfaces when each passes review. The app continues to show Ignite-managed advertising and sponsorship according to its existing settings. Historical `messages_page` counts contain mixed inbox, thread and media traffic. Use the new placement labels for later first-party reporting and keep those historical counts together.

## Before requesting a test banner

Use a signed build for the nominated test devices with Google test ad units. Restore an SDK compatible with the locked Capacitor version and verify the platform application IDs, SDK initialisation and app-ads.txt configuration. Show the banner in a measured slot with space for its actual size. Exercise the bottom navigation, keyboard, text scaling, rotation and accessibility on physical iOS and Android.

The request path needs an authoritative, account-bound adult eligibility result, the current privacy and consent result, explicit permission for the platform and placement, and a fresh positive decision that the selected club is on the one-team Free plan. Paid teams, trials, unresolved entitlement, unknown age, child or supervised profiles and a missing consent result are ineligible. Re-evaluate the same account, club and placement immediately before a request and retire the slot on navigation, backgrounding or identity, profile or entitlement change. Drop callbacks from an old slot. Review the child, privacy and consent flows before the first eligible user is enrolled.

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
