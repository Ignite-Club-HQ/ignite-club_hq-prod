# Publish website ad bookings to Ignite DEV

The website sells the Home, Schedule and Messages inbox placements as a network-wide Free-club package. Supply all three for the current offer. Use a subset only when an order records that subset. The Schedule placement is the banner below the list or calendar. The Messages placement is the inbox banner.

The website order service is the authority for approval and billing. Deploy the updated `insights_domain` to the DEV app groups, then use the website's existing server-side ICP publishing identity with the DEV group targets. Instantiate the actors with `websiteAdBookingIdl` from [the publisher module](paid-ad-booking-publisher.mjs). Use the website's existing publishing retry mechanism, or persist the latest unpublished revision alongside the order and retry that revision on failure.

The website implementation uses the same Candid contract and persists delivery revisions on the order. Follow the [website DEV configuration and verification procedure](https://github.com/Ignite-Club-HQ/ignite-club-hq-website-prod/blob/work/dev-website-paid-ad-events/docs/dev-paid-ad-bookings.md) for deployment.

Call `publishWebsiteAdBooking(actors, order)` from the website backend after approval and whenever a paid period or takedown is committed. Supply the following from the committed order and payment provider.

| Field | Source |
|---|---|
| `id` | Website order UUID |
| `revision` | Positive, monotonically increasing order revision persisted before publication |
| `approved`, `paid`, `revoked` | Boolean approval, confirmed payment and takedown status |
| `paidFromMs`, `paidUntilMs` | Start and exclusive end of the verified paid period, in UTC epoch milliseconds |
| `placements` | Purchased placement IDs |
| `businessName`, `headline`, `artworkUrl`, `linkUrl` | Approved public creative fields |

Never publish on the checkout return URL. Use the settled paid period from the server's billing state. Cancelling at renewal leaves the paid period intact. A refund or immediate takedown publishes a higher revision without a creative. A successful retry of the same snapshot is a no-op. A stale snapshot cannot restore a revoked campaign. The public app feed omits the order UUID, payment data and contact details.

For existing approved ads, publish the equivalent bookings using their verified paid periods. The current ad rotation stays active until the DEV app setting `website-paid-ad-bookings` is enabled in each publishing group with the existing `upsert_ad_setting` method. Enable it after verifying the backfilled inventory and switch off the old generic App Ads entries from those bookings. Retain the original entries for historical analytics. Use the booking publisher for renewals and takedowns as well as approvals.

Verify in DEV with synthetic orders against the intended DEV targets before connecting actual website bookings. Confirm that paid ads displace AdMob only in the booked placements, then revoke a booking or let it expire and confirm AdMob can fill the slot. Verify the app remains ad-free for Pro contexts. No ordinary website session should have the publishing identity or permission.
