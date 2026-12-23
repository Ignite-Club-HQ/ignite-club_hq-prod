# Ignite native advertising

## Configure AdMob

AdMob fills empty slots on Android and iOS. Existing club sponsors and Ignite-managed house ads take priority. The public website and signed-out views continue to use their existing content.

| Slot | Ad unit suffix |
| --- | --- |
| Home | `HOME_AD_UNIT_ID` |
| Messages inbox | `MESSAGES_AD_UNIT_ID` |
| Club, team and club-admin chat threads | `CHAT_THREAD_AD_UNIT_ID` |
| Events header | `EVENTS_AD_UNIT_ID` |
| Schedule list | `SCHEDULE_AD_UNIT_ID` |
| Event details | `EVENT_DETAIL_AD_UNIT_ID` |
| Media header | `MEDIA_HEADER_AD_UNIT_ID` |
| Media feed | `MEDIA_FEED_AD_UNIT_ID` |
| Club detail | `CLUB_PAGE_AD_UNIT_ID` |
| Team detail | `TEAM_PAGE_AD_UNIT_ID` |
| Club directory | `CLUBS_LIST_AD_UNIT_ID` |

Register the Android app and iOS app under `app.lovable.igniteteamhub` in Google AdMob. Then create **Native advanced** units. In Codemagic, set `IGNITE_ADMOB_ANDROID_APP_ID` and `IGNITE_ADMOB_IOS_APP_ID` to the app IDs containing `~`. Prefix the desired suffix with `IGNITE_ADMOB_ANDROID_` or `IGNITE_ADMOB_IOS_`. Set `DEFAULT_AD_UNIT_ID` with the platform prefix to use a single unit wherever the placement has no dedicated unit. Keep Home-only configurations by supplying only the existing Home unit. AdMob reports by unit, so dedicated units give separate placement earnings.

App-level and club-level placement switches continue to apply to existing house and sponsor slots. For the feed and member-directory/detail slots, supplying the corresponding native unit makes the empty slot available. The native Home ad appears just after Next Up. Home sponsors and Ignite-managed ads keep their existing positions. Direct sponsorship logos in plan and reward attribution identify the actual sponsor.

Use `IGNITE_ADMOB_ANDROID_CHAT_THREAD_MODE` and `IGNITE_ADMOB_IOS_CHAT_THREAD_MODE` to override the default `independent` mode. This mode can fill an eligible Free chat slot without a club sponsor opt-in. An explicit app-level disable still applies, and an existing house ad takes priority. `sponsor-fallback` retains the existing strip requirement. `off` disables native chat ads even when `DEFAULT_AD_UNIT_ID` is set.

## Migrate existing settings

Export the legacy `admob_config` rows as an array of JSON objects and run:

```sh
node scripts/migrate-admob-config.mjs /path/to/legacy-admob-config.json
```

The output carries forward valid platform app IDs and leaves delivery off. The old database entries need no edits. AdMob keeps the format of a unit fixed, so create new Native advanced units for these inline placements. Existing Native advanced Home IDs in Codemagic continue to work.

## Build and verify in DEV

Run Codemagic's Android debug or iOS debug workflow on `main`. They build against OpenCloud DEV and use Google's demo units by default. They reuse the DEV web preview's public key unless `IGNITE_DEV_SUPABASE_PUBLISHABLE_KEY` supplies a replacement. Use `IGNITE_ADMOB_ANDROID_DEBUG_MODE=off` or `IGNITE_ADMOB_IOS_DEBUG_MODE=off` for an ad-free debug build. Debug workflows restrict the mode to off or test.

Any signed-in user in an eligible Free context can encounter the advertising age prompt. Age groups are self-declared and saved for the account and profile on the current device. Without an adult answer, the app skips Google's consent and advertising calls. Adult users can pause ads and access Google privacy choices in Settings. AdMob requests use non-personalized ads only after Google UMP confirms requests are permitted. On an aggregate screen, the app checks all clubs in scope. Paid, trial, unresolved and unauthorized scopes receive no AdMob requests.

Native compile checks exercise the Android and iOS integrations with static HTML and demo application IDs. Verify actual presentation on devices by opening each slot with and without a sponsor or house campaign. Check navigation, the keyboard, the app header and bottom navigation, club changes, account switches and backgrounding. Verify that a paid or trial subscription suppresses ads and that declining the age question leaves Google untouched.

Store workflows keep `IGNITE_ADMOB_ANDROID_MODE` and `IGNITE_ADMOB_IOS_MODE` off by default. For a later live release, configure the applicable UMP privacy messages and enter `IGNITE_ADMOB_APP_ADS_PUBLISHER_ID` in the build environment of the website listed in the stores. The website build then emits `/app-ads.txt`. Verify Google's app readiness and the publisher declaration before selecting live mode for a signed release.

## Measure advertising costs and earnings

Use separate Native advanced units for Home, shared chat, Events header, event detail and Media header on each platform. Leave `DEFAULT_AD_UNIT_ID` unset where separate placement reporting is required. Google impressions and earnings come from the AdMob report by unit and platform. Ignite-managed views and clicks have their own reporting. Use only delivery and costs attributable to the same Free cohort and completed 30-day UTC window. Include fixed engine allocation, settled vetKeys, storage, bandwidth and one-time onboarding costs. Export aggregate counts and integer AUD cents.

```sh
node scripts/free-plan-pilot.mjs /path/to/aggregate-export.json
```

For cost reporting before ad data arrives, set `reportType` to `infrastructure-only` and supply an empty `delivery` array. Keep every cost and cohort field in the export. Use `null` for unavailable amounts or counts, and use zero only when the source confirms zero. The report lists missing fields and leaves any total or rate that depends on them unset. Set `teamLimitPerClub` to 1, 3, 5, 10, 20 or 30 for the cohort being modelled. This checks the aggregate count and has no effect on club entitlements. Use separate windows with `phase` set to `onboarding`, `steady` or `quiet`.

The ad performance report gives match rate, show rate and publisher eCPM by placement and platform. It also gives earnings and recurring infrastructure cost per eligible adult, the surplus or loss before the buffer, and recovery against the 125% target. Use `null` for `eligibleVisits`, `visibleSeconds` or `uniqueEligibleAdults` until a measured aggregate is available. Deduplicate eligible adults across teams, clubs and platforms before using that count. The report leaves per-adult rates unavailable and does not mark the measured target met when the audience count is missing.

To measure the placement changes against the 20% revenue target, compare two non-overlapping 30-day windows for the same environment, phase and Free team allowance. Use publisher earnings for the same eligible adult cohort definition and keep test traffic out of both exports.

```sh
node scripts/free-plan-pilot.mjs baseline-export.json current-export.json
```

The comparison shows total revenue, revenue per eligible adult, impressions per eligible adult and publisher eCPM changes. The measured target is a 20% increase in revenue per eligible adult. When the eligible adult count is unavailable, total revenue can still be compared and the yield target remains unverified.

Use A$1,170 in earnings and an A$936 infrastructure ceiling as the planning case for 50 Free clubs with 250 active teams. It requires 3,750 distinct eligible active adults, 450,000 displayed impressions and a blended A$2.60 publisher eCPM. Expansion depends on settled costs, verified engine capacity and three representative measured months at or above 125% recovery.

## Close the infrastructure window

1. Choose a completed 30-day UTC window with an exclusive end. If the provider bills on a different cutoff, use settled usage lines covering the reporting window. Leave the cost unknown when the available bill cannot support that allocation.
2. Allocate a shared engine bill once across environments and cohorts. Separate top-ups and credits from consumption and one-time onboarding from recurring costs. Record the original amount, denomination, settlement reference and conversion basis in the private working records. Export only the aggregate AUD cents.
3. Reconcile the isolated, settled vetKeys debit with request counts for the same Free cohort and dates. Use a report `scope` of `opencloud-prod-free` or `opencloud-dev-free`. If a matching aggregate usage export is available, pass `vetKeysUsage` with the same `scope`, `evidence`, `startUtc` and `endUtc`, plus integer `submitted`, `confirmed` and `attributionUnknown` counts. The report shows the rate per confirmed derivation when all counts are settled and attributed. Keep shared and ambiguous counts separate from adult and child names. The [DEV cost meter](encryption/dev-vetkeys-cost-baseline.md#run-a-baseline-on-dev) covers a configured DEV cohort only. The [environment-wide usage meter](#read-environment-wide-vetkeys-usage) cannot supply the Free cohort counts. Leave the Free usage field empty until same-cohort evidence is available. Report settled cost separately when billing evidence supports it.
4. Count each team with qualifying activity once across the window. Define the qualifying activity in the working records so that onboarding, steady and quiet windows can be compared. Keep each backend and plan cohort identifiable in aggregate and exclude test traffic from customer figures. Stored team records alone cannot supply the activity count.

## Read environment-wide vetKeys usage

The usage meter is off by default and separate from the DEV cohort meter. After an approved release, the governor can call `enable_vetkeys_usage(first_day)` on every PII shard listed in the environment’s OpenCloud manifest. Use the same start day on all shards, expressed as an integer UTC day since 1970-01-01. The allowed start dates are tomorrow through seven days from today. Repeating the same call is safe. The configured start date cannot be changed.

The governor reads `read_vetkeys_usage(first_day, 30)` from each shard after the 30-day window closes and while the full window is retained. A rejected read indicates unavailable data. A returned day with an empty count list is a measured zero. Read the window within 61 days of its start and allow provider replies to arrive before exporting a recent window. Late successful replies are counted on the submission date while its slot is retained.

Save the successful responses into a local JSON object with `environment` set to `dev` or `prod`, `firstDay` set to the requested integer, and `reports` as an array with one `{canister, daily}` object per shard. Use the canister ID as `canister`, the response’s `daily` array as `daily` and decimal strings for Candid natural numbers inside that array.

```sh
node scripts/opencloud/aggregate-vetkeys-usage.mjs /path/to/local-usage-export.json
```

The summary covers the full environment and groups submitted and confirmed derivations by feature. Counts contain no user or club identifiers. The relay does not distinguish plan cohort or adult versus child usage within individual names. A confirmation means the provider returned a derivation, while a submission without confirmation may include a rejected or interrupted attempt. Reconcile the report against provider billing before attaching any AUD amount. The local summary verifies the listed shard IDs and day ranges in the input. Preserve the authorised readback evidence separately.
