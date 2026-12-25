# Legacy Edge review

The production API reported both deployments ACTIVE with verify_jwt false.
Neither had downloadable source or an artifact digest. Neither app Dev project
listed a counterpart. Historical source is strong circumstantial evidence,
not a byte-for-byte match. Do not restore either function from historical Git.

| Route | Version | Git introduction | Deployment time (UTC) | Git deletion |
| --- | --- | --- | --- | --- |
| get-or-create-club-bot | 21 | 7839193c0ff323bb82afbde82ae8e087be6c29b4 | 2026-04-07 11:40:09 | 7b46ac661999423b9bf0627c995d7e23a13bf4b1 |
| oneshot-cancel-basket-range | 16 | 4af247ea4baabf8b6547c8e02cee1c23ac25f23b | 2026-07-06 22:07:25 | 1ae06eb295b5da38427482fdc29af1b97d2d8b74 |

Historical files are under supabase/functions/<route>/index.ts.
The bot source validates the user and admin role at lines 23–61 before
privileged account and profile operations at 83–150. The billing source
at lines 21–74 uses privileged database access and can cancel a subscription
and change club entitlements without checking caller authority. Neither
directly names the marketplace key. Neither was invoked during review.

Static search at production d9a00a45f5d65daa3ce57ce7844db8635a13fdd6
found no literal references. No references appeared in production cron.job
commands or pg_proc bodies. An aggregate search of 7,173 function_edge_logs
records in the preceding 24 hours found zero matches for either slug in
log attributes. Dynamic callers, older clients and infrequent jobs remain
possible. No inference about historical misuse follows from this sample.

The adjacent handler is a proposed replacement only. After owner approval,
recheck versions, deploy only to the approved names and verify the deployed
source and digest before refreshing the signing identity inventory. If callers
emerge, handle them through current authorised services. Never restore the
one-off billing operation. Keep marketplace commissioning on hold until
all active deployments have been reviewed.
