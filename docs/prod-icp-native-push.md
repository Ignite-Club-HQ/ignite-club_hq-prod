# PROD Internet Identity mobile notifications

The existing Firebase relay serves the two OpenCloud PROD notification queues. The queues own records, current-recipient checks, provider receipts and the rollout start time. The relay receives content-free wake-ups and uses its separately commissioned sender identity. Store builds use the existing Android and iOS app identities. A freshly created queue starts unbound with no pilot recipients.

## Pilot and release

1. Verify the PROD backend promotion and install the matching Android and iOS release builds on the pilot phones.
2. Run the PROD Native push sender workflow with `deploy`. Its health output must list both PROD OpenCloud queues. Set the production environment variable `PROD_NATIVE_PUSH_PILOT_JSON` to an array of 1–10 explicitly approved PROD Internet Identity principal IDs. Then run the switch workflow with `commission` and `COMMISSION PROD OPENCLOUD PUSH`.
3. In Settings on each pilot phone, grant notification permission. Test a new DM and reply, a shared-thread mention and reaction, an event invite or unopened reminder, and a planned substitution from a separate board-running phone. Cover both queue groups and an Android and iOS receiving phone with the app closed. Verify each tap, a disabled category, a muted chat and a switched account. The Pitch Board locks and the board's own browser notification are insufficient evidence of remote delivery.
4. Confirm both groups in the workflow readback. Use the separate `enable` action only after device acceptance. Its fresh start boundary prevents sending the backlog. The `disable` action returns the queues to the same named pilot. Record provider acceptance separately from display on the phone.

G2 consults G1's personal opt-outs. Until G2 has a verified preview decision for the recipient, chat alerts there have generic text. The inbox retains its existing ownership checks. Event-note notifications carry a generic body and the note itself stays under the event's existing access controls. Initial recurring-event invitations are coalesced to the first occurrence, along with duties assigned during creation. The new Pitch Board lifecycle notices use native push. The email-mode scheduler and email transport retain their existing setup.
