# Next Up redesign validation

- Scope: frontend Next Up only; no database, canister, other Home sections or PROD changes.
- Calendar block always shows the actual weekday/day/month. Event/club timezone
  fields take precedence; absent settings retain the device timezone. Intl retains
  locale-specific clock conventions. Date-only events retain their calendar day.
- Compact foreground titles, secondary team/type, venue line and one relative
  indicator; missing RSVP attention uses subdued amber. Response colours use
  dedicated light/dark tokens independent of club primary colours.
- Existing admission, ordering, queries, mutation rollback, child scope, apply-all,
  parent disclosures, event navigation and View all are unchanged. Selected-card
  height remains content-sized; decorative slide scaling was removed.
- Automated regressions: six files passed in both modes (52 Supabase / 50 ICP,
  with backend-specific skipped cases). After final presentation adjustments,
  all 29 focused date, RSVP and carousel tests passed again in each mode.
- Browser validation: actual event header, attendance section, card markup and
  carousel in a temporary offline fixture at 320, 390, 411 and 768px; light/dark,
  default/custom primary, long names, match/training/social/club events,
  Going/Maybe/Can't go and multi-child/parent responses. Touch swipes and pagination
  passed all 16 combinations; no page errors or long-content horizontal overflow.
- Response buttons measure 44px including borders, with equal-width grid tracks.
  Ordinary short cards are around 222px in the fixture versus the old 340px
  reservation; longer titles and expanded households retain necessary height.
- Screenshots reviewed in both modes, including narrow long text and expanded
  family attendance. Preview compilation is OK.
- This is Chromium phone-size/touch emulation, not physical iOS/Android testing
  or authenticated backend acceptance. Existing member sessions and phones are
  unavailable here. On a phone, confirm swipe, RSVP/save/reopen, family disclosure
  and theme switching before production release.