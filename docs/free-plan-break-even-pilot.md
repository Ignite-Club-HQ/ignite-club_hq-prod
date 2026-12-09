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

App-level and club-level placement switches continue to apply to existing house and sponsor slots. For the feed and member-directory/detail slots, supplying the corresponding native unit makes the empty slot available. A configured sponsor or Ignite-managed campaign retains its existing placement. Direct sponsorship logos in plan and reward attribution identify the actual sponsor.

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

Keep Google impressions and earnings separate from Ignite-managed views and clicks. For a Free cohort, use the same completed 30-day UTC window across infrastructure costs, eligible adults and delivery. Include fixed engine allocation, settled vetKeys, storage, bandwidth and one-time onboarding costs. In the export, omit personal information and use integer AUD cents. The cost calculator reports against a 25% recovery buffer.

```sh
node scripts/free-plan-pilot.mjs /path/to/aggregate-export.json
```

For cost reporting before ad data arrives, set `reportType` to `infrastructure-only` and supply an empty `delivery` array. Use `cohort.uniqueEligibleAdults: null` if the distinct adult count is unavailable. Set `teamLimitPerClub` to 1, 3, 5, 10, 20 or 30 for the cohort being modelled. This checks the aggregate count and has no effect on club entitlements. Use separate windows with `phase` set to `onboarding`, `steady` or `quiet`.

Allocate a shared engine bill once across the relevant environments and cohorts. Reconcile settled vetKeys charges with feature counts over the same window. Treat top-ups separately from consumption and keep unallocated amounts out of per-team calculations. Run the report when all required costs are available. It separates engine and other recurring costs per active team and leaves advertising rates and recovery status unverified until there is matched delivery and earnings data.
