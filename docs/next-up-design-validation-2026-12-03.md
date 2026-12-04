# Next Up redesign validation

- Scope: frontend Next Up only; no database, canister, other Home sections or PROD changes.
- Calendar block always shows the actual weekday/day/month. Event/club timezone
  fields take precedence; absent settings retain the device timezone. Intl retains
  locale-specific clock conventions. Date-only events retain their calendar day.
- Compact foreground titles, secondary team/type, venue line and one relative
  indicator; missing RSVP attention uses subdued amber. Response colours use
  dedicated light/dark tokens independent of club primary colours.
- Existing admission, ordering, queries, mutation rollback, child scope, apply-all,
  parent disclosures, event navigation and View all are unchanged. Decorative
  slide scaling was removed; the follow-up below replaces content-sized height.
- Automated regressions: six files passed in both modes (52 Supabase / 50 ICP,
  with backend-specific skipped cases). After final presentation adjustments,
  all 29 focused date, RSVP and carousel tests passed again in each mode.
- Browser validation: actual event header, attendance section, card markup and
  carousel in a temporary offline fixture at 320, 390, 411 and 768px; light/dark,
  default/custom primary, long names, match/training/social/club events,
  Going/Maybe/Can't go and multi-child/parent responses. Touch swipes and pagination
  passed all 16 combinations; no page errors or long-content horizontal overflow.
- Response buttons measure 44px including borders, with equal-width grid tracks.
  The initial redesign used content-sized cards; the stable-height follow-up
  below supersedes that sizing.
- Screenshots reviewed in both modes, including narrow long text and expanded
  family attendance. Preview compilation is OK.
- This is Chromium phone-size/touch emulation, not physical iOS/Android testing
  or authenticated backend acceptance. Existing member sessions and phones are
  unavailable here. On a phone, confirm swipe, RSVP/save/reopen, family disclosure
  and theme switching before production release.

## Stable-height follow-up

- All cards and loading skeletons share a rem-based height: 30rem on mobile,
  32rem below 360px and 28rem from 640px. This budgets reserved two-line details,
  a fixed duties/live-actions area and household attendance, rather than applying
  a percentage reduction. Rem units increase the budget with root text size.
- Team/type, title, start/arrival time and venue have dedicated fixed tracks;
  titles and venues clamp to two lines. Missing information keeps its track.
  Full event details remain accessible by opening the card.
- RSVP sits at the bottom of the remaining space. A large household or expanded
  parent response scrolls within its labelled, keyboard-focusable attendance
  area; no participant controls are removed or truncated. Card height does not
  depend on active slide, responses, read completion or household expansion.
- Removed the selected-card ResizeObserver. Pagination reserves the same 36px
  row with one or multiple cards and during loading; headings reserve 24px.
- Verified 24 Chromium combinations: 320/390/411/768px, light/dark with custom
  club colour and 100/150/200% root text size. Loading-to-loaded, all six slides,
  three responses, child responses, expanded parent controls and long/missing
  details kept the next section at the same position relative to the page content
  (less than 1px tolerance). Native scrolling to focused controls is not counted
  as a layout shift. Touch swipes passed at every width in both appearances.
- All 29 existing date/attendance/loading regressions passed in each backend
  mode; preview compilation passed. Screenshots reviewed for family controls,
  long-content truncation and enlarged text; no horizontal overflow/page errors.
- Physical-device and authenticated save/reopen checks still require the existing
  member sessions and phones. No backend or PROD changes.
## Compact-height correction (2026-12-04)

- Replaces the 30rem budget: cards and skeletons share 15.5rem (248px; 16.5rem below 360px),
  rem-based so it grows with text size. Reserved empty tracks removed; title two lines, venue one.
- Content is top-anchored: header, venue, divider, RSVP marker and buttons sit together.
  Multi-child RSVP scrolls inside the card rather than growing it.
- Chromium 390px fixture: 248px for standard, long-title and three-child cards in light,
  dark and custom primary. Not physical-device or signed-in testing.
