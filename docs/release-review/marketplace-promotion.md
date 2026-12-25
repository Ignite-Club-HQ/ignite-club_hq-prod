# App marketplace promotion receipt

The app projects recorded the same ignite_marketplace_jobs SQL under different Supabase timestamps. Dev recorded 20261225030533 and production recorded 20261225033140. Both stored SQL hashes match the SHA-256 in marketplace-release.json. The active migration filename follows the production ledger. Keep both histories intact. Exclude this file from Dev pushes where the Dev equivalent exists. The dedicated production planner rejects a ledger containing the Dev version. A generic CLI push does not use this guard.

All nine ignite-marketplace source files matched the reviewed package in both projects. Production version 1 was ACTIVE. Gateway JWT verification is disabled for the worker's own ticket and webhook checks. An internal check returned 204 with zero outstanding tickets. Unsigned check, mail and sweep returned 401. Connect returned 503 and refund returned 404. These results do not verify Stripe signature handling or delivery.

No recurring marketplace jobs were scheduled. ICP reported live false, mail unconfigured and zero public packages. No website deployment, payment, plan funding or invitation was part of this promotion. Before launch, verify worker configuration, club Connect eligibility, signed event processing, commission reconciliation and email delivery separately. Keep plan funding disabled.

For repeat verification, compare the stored SQL hash first, then run node scripts/marketplace-release-check.mjs with a fresh production ledger JSON file containing an array of version objects. Expect an empty apply list. This verifies only the scoped release and does not resolve unrelated historical schema drift.

## Contact transport upgrade

The eight-file runtime supersedes the original nine-file package. App Dev v2 and app production v3 matched byte for byte after deployment. Both authenticated checks returned 204 with zero outstanding tickets and zero scheduled jobs. The former mail route returned 404. Contact returned 503 while disabled. Only sweep belongs in the future cron schedule.

The standalone marketplace module from c06927a30 now initiates contact delivery through the engine proxy. Its certified module hash matched 2999cb95b2d725d33d9eb81027136030ee7a4663fb38ceee28bf4f7570b2ec33. No mail signing identity is needed. The payment identity remains separate. The proxy and Resend handoff has only been simulated. Confirm delivery with a consenting owner before public activation.
