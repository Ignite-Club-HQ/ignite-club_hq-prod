# Production Home banner repair

## Result
The missing `public.club_home_banners` table now has a separately tested,
release-safe setup registered in the existing production promotion inventory.
The original two DEV-pinned migrations remain held and unchanged.

New immutable sources, in order:
- `20261203211349_d3fdcfed-d661-4d3d-94a8-a6e6aee07192.sql`
- `20261203211444_1eaa2cbf-67b8-4cdf-be4c-5144505bef07.sql`

Both executed successfully on the connected DEV database. The second places
the internal permission helper outside the exposed public API; policies retain
their function references. Production has not been modified or merged.

## Access and preservation
- New settings start disabled; no automatic banner or photo is created.
- Club members can read settings. Only that club's assigned, club-wide admins
  with current Pro can save or upload. App-admin status alone does not qualify.
- Pro includes Football Pro and existing admin overrides; expired paid Pro does
  not qualify without an override. Subscription records are not changed.
- Restrictive Storage fences preserve existing permissive photo policies and
  existing quota-checked frontend uploads. No bucket or scheduler changes.
- Existing DEV banner settings/photos are preserved. No business-row writes,
  imports, membership changes, ICP changes or historical migration edits.

## Verification
- 14 executable PostgreSQL tests on a socket-only disposable cluster: missing
  table creation, existing DEV schema compatibility, authenticated upload/save
  and readback, repeated upsert, disabled default, safe URLs, role scope,
  Pro expiry/override, revocation, private helper and unrelated Storage access.
- Structural release, safe staging, safe apply and source inventory tests pass.
- DEV migration execution succeeded; security linter reports no added findings.
  The 786 pre-existing database findings are unrelated and remain out of scope.
- Preview build is OK; no presentation changes were made.
- Signed-in browser/physical-phone upload acceptance is not verified: usable
  member sessions and physical devices are not available in this sandbox.

## Remaining release step
Use the existing main-to-prod promotion after owner release approval; it applies
the exact registered sources and truthful migration ledger entries, not the held
DEV originals. No direct PROD database credentials are available here, and this
turn performs no merge, dispatch, publication or production data write.

After successful database promotion, a club admin of a Pro club should open the
Home photo control, choose a photo, save, reload Home and confirm the banner.
An ordinary member and an app admin without the club-admin role must not be able
to upload or change it. Free clubs must retain their compact no-banner welcome.