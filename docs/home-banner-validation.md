# Optional Home club banner — DEV validation

## Implemented
- A club/app admin can open **Club Home banner** using the photo icon in the selected club's Home welcome.
- Choose/change a photo, enable or disable the banner, and save. Uploading a photo does not enable it automatically. Disabling retains the saved photo; removing it clears the banner reference and disables the banner, without destructive storage deletion.
- My Ignite never displays a club photograph. Clubs with no enabled photo retain the compact welcome. An unresolved or failed Home image also retains the compact welcome.
- Existing branding, header, destinations and other pages are unchanged. Photo uploads reuse existing storage quotas and encrypted ICP media. Native photo selection reuses the Camera Base64 picker directly from the tap.
- Email-mode settings use the new `club_home_banners` table; ICP uses additive `read_account_get_home_banner` and `save_home_banner` methods and an independent migration-backed settings array. Writes use existing server admin authorization and removal/maintenance fences.

## Evidence
- The verified DEV database system identifier matched the existing project DEV pin before the additive migration. The table is empty: no club banner or production data was written. Authenticated members can read; club/app admins can write; service grants are explicit; enabled defaults to false.
- Home regressions: **99 tests pass in each mode** (14 test files), including transport isolation, uploads, retained-photo disabling, removal, quota refusal and native tap invocation.
- Motoko banner validation runtime and full club actor/additive migration compilation passed with the pinned compiler and existing dependencies. Existing unrelated warnings remain. The alternate registry host restored dependencies after the default endpoint returned 503; no dependency versions were changed.
- Generated service syntax: four tests pass; Candid method drift: all 17 active contracts pass. Disposable compiler WASM output was excluded from the source changes.
- Chromium checked the actual welcome at 411×770 and 1280×1800 using an isolated test image: photo loads, correct Club link, no horizontal overflow, identical readable overlay in both themes, and no photo/Club link on My Ignite. No runtime errors. This was isolated presentation validation, not authenticated upload acceptance or physical-device testing.

## Pending acceptance / release boundary
- The new ICP methods still require successful **DEV** service publication; publication was not claimed from a local compile. No PROD deployment, merge, configuration or data changes were performed.
- The signed-in helper refused this user-managed backend, so real member upload → save → reload could not be exercised here. Do not interpret fixtures as live account authorization evidence.
- The applied SQL is DEV-pinned and immutable; its first statement deliberately refuses other databases. Review that exact applied migration and the existing promotion process before any future PROD release, rather than editing history or attempting promotion now.
- The migration tool reported only pre-existing database security findings; this migration introduced none and those unrelated findings were not changed.

## Manual DEV checks
1. As a club admin, select a club on Home and open the photo icon. Confirm the switch starts off.
2. Choose a panoramic photo, turn **Show banner on Home** on, save, then reload Home. Verify the welcome and View club remain legible and the photo returns.
3. Switch to My Ignite, another club and back. Confirm no photo leaks across club selections.
4. Disable and reload: compact welcome returns. Re-enable: the same saved photo remains. Remove and save: banner is disabled and its reference is cleared.
5. As an ordinary member, confirm the enabled club banner is visible but there is no edit icon.
6. On actual iOS and Android, confirm the native photo library opens from the tap and the selected photo saves. Check light/dark modes and long names. Browser viewport emulation does not verify this.
7. If club storage is full, confirm saving leaves the dialog open with the friendly storage-full message, without replacing the current saved banner.