# PROD Internet Identity mobile notifications

The existing Firebase relay serves the two OpenCloud PROD notification queues. The queues own records, current-recipient checks, provider receipts and the rollout start time. The relay receives content-free wake-ups and uses its separately commissioned sender identity. Store builds use the existing Android and iOS app identities. A freshly created queue starts with delivery paused.

## Commissioning and activation

1. Verify the PROD backend promotion and install matching Android and iOS release builds.
2. Run the PROD Native push sender workflow with `deploy`. Its health output must list both PROD OpenCloud queues. Run the switch workflow with `commission` and `COMMISSION PROD OPENCLOUD PUSH` to bind the sender to both queues.
3. Run the separate `enable` action with `ENABLE PUSH FOR ALL MEMBERS` to start delivery for eligible PROD Internet Identity members on iOS and Android. Confirm both groups in the workflow readback. The activation timestamp prevents sending the backlog. The `disable` action pauses ICP delivery for both groups.
4. Verify a new DM and reply, a shared-thread mention and reaction, an event invite or unopened reminder, and a planned substitution from a separate board-running phone. Cover both queue groups and a locked Android and iOS receiving phone. Verify each tap, a disabled category, a muted chat and a switched account. Record provider acceptance separately from display on the phone.

G2 consults G1's personal opt-outs. Until G2 has a verified preview decision for the recipient, chat alerts there have generic text. The inbox retains its existing ownership checks. Event-note notifications carry a generic body and the note itself stays under the event's existing access controls. Initial recurring-event invitations are coalesced to the first occurrence, along with duties assigned during creation. The new Pitch Board lifecycle notices use native push. The email-mode scheduler and email transport retain their existing setup.


## Rewards and gallery comment reactions

- PROD Internet Identity uses the matching points authority for each existing OpenCloud group. Points and redemption receipts generate alerts. Shared chat and gallery activity can generate streak progress, a streak bonus or a verified leaderboard improvement. Individual activity points stay quiet.
- Email accounts keep the existing Supabase sender. The photo-comment reaction migration adds a server-side author notification under the Media preference. Include its reviewed fingerprint in the existing Supabase release approval and publish the changed Supabase sender functions through the existing release process.
- Rewards and points, streaks and leaderboard alerts use the Rewards preference. Photo-comment reactions use Media. Schedule refreshes still refresh app data and never reserve a device push.
- Physical acceptance should cover the four categories on a locked iOS and Android phone in both account modes. Disable Rewards and Media separately, and confirm a schedule refresh updates the app without displaying a phone alert.
