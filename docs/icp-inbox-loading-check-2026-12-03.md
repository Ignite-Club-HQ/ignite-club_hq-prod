# ICP inbox loading check

## User-facing rule

Existing chats should appear as soon as their authorized directory and display information are ready, without waiting for optional staff-chat maintenance or unnecessarily serial club-member discovery. This does not remove access checks, invent names, expose ciphertext, or promise every remote service responds simultaneously.

## Checked paths

| Path | Code reviewed / outcome |
| --- | --- |
| Messages: group chats | `inboxPreviewSources.ts` waited for optional default-chat upkeep before reading existing groups. Upkeep now runs alongside directory loading. Preview and duplicate-default visibility rules remain unchanged. |
| Messages: encrypted and legacy DMs | The same source awaited DM discovery before starting shared-club rosters. Those roster reads now overlap discovery. Authorized name unlocks still follow the exact shared-club match; session checks remain. |
| Desktop message rail: DMs | `DesktopMessagesRail.tsx` calls the shared DM reader and uses the same account query key; it receives the same improvement. |
| Desktop rail: other chats | Its separate recent-conversations read does not wait for staff-chat upkeep or DM names. No change. |
| Scoped club/team group list | `ChatGroupsList.tsx` had the same blocking upkeep pattern. Removed that wait; team lists already read directly. `TeamDetailPage.tsx` imports this list. |
| Club-admin contact inbox | `ClubAdminInboxList.tsx` parallelizes clubs, authorized thread reads and previews; required club validity and name checks remain. No optional setup wait. No change. |
| Club/team rows and access loading | Messages starts club, team, group and DM queries independently. Club/team previews and role/subscription visibility checks remain required. No change. |
| Re-entry, polling, reconnect and socket updates | Messages retains its existing query/cache/reveal policies. `useIcpDmInboxUpdates.ts` invalidates the shared account query; realtime reconciliation preserves authorized scope gates and newer previews. These refreshes reuse the improved readers. |
| Club/association creation and find-or-create wizard | Existing explicit staff-chat creation remains awaited as part of setup, not ordinary inbox loading. No change. |
| Default staff-chat upkeep | `defaultClubChats.ts` already deduplicates per-session work and rechecks authorization on the server. Only inbox callers stop awaiting it; new defaults appear on the ordinary subsequent directory refresh. |
| Test-data setup | `seedIcpTestData.ts` intentionally awaits setup. No changes to example data. |
| Server directories | Reviewed `recent_conversations`, `read_account_recent_conversations` and `read_my_vetkeys_dm_inbox` in messaging-domain source. Admission, participant, visibility and bounded-limit checks remain. No backend or database function changed. |
| Email mode | Existing email repositories and query paths remain unchanged. Regression suite passed in both modes. |

## Verification

- Inbox regressions: 28 files / 336 tests per backend mode passed.
- Chat-list, desktop isolation, club-admin inbox and Messages compatibility: 5 files / 25 tests per backend mode passed.
- New delayed-read cases prove existing groups resolve while upkeep is pending, and shared-club roster reads start before the encrypted DM directory returns.
- Preview build: OK; whitespace/diff checks: passed.
- Authenticated end-to-end timing: **UNVERIFIED**. A member session is unavailable in this sandbox. No physical-phone speed claim is made.
- No production deployment, saved-message modification, permission change, subscription setting change or data migration.