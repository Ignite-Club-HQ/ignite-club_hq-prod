# Light-mode readability deep audit — 16 December 2026

## Verdict

Dark mode feels easier to read primarily because its important green actions and links have strong contrast, while the equivalent light-mode green does not. Light-mode body text and full-strength secondary text are already strong; a blanket darkening of all text is not the answer.

The highest-impact improvements are shared light-mode colour tokens, contrast-aware club branding, clearer form-control boundaries, and a small set of component-level exceptions in chat, member roles, attendance and rewards.

No visual application code has been changed as part of this audit. No production release or data change was made.

## Method and coverage

- Static audit of global tokens, Tailwind mappings, shared UI variants, club-theme overrides and representative feature components.
- Phone-sized Chromium comparisons of `/auth`, email sign-in and `/join/<token>` in light and dark modes.
- Computed contrast measurements of visible text, controls and actual CSS variable values.
- Candidate colours were previewed through temporary browser-only style overrides; these were not saved to the application.
- A fresh signed-in member session could not be created because this project's user-managed backend does not allow the sandbox sign-in helper to mint one. Member-screen findings therefore come from source inspection, not signed-in device acceptance.
- Contrast targets used: 4.5:1 for normal text, 3:1 for large text and essential control/graphical boundaries. Decorative separators and disabled controls are not treated as equivalent failures.

## Measured default-theme evidence

| Colour pair | Light mode | Dark mode | Assessment |
| --- | ---: | ---: | --- |
| Primary button foreground on primary | 3.76:1 | 9.69:1 | Light fails normal text |
| Primary text/link on page background | 3.48:1 | 9.69:1 | Light fails normal text |
| Destructive foreground on destructive | 3.78:1 | 4.93:1 | Light fails normal text |
| Warning colour on page background | 2.78:1 | 10.83:1 | Light fails text and essential-icon contrast |
| Information colour on page background | 3.65:1 | 7.30:1 | Light fails normal text |
| Body foreground on page background | 14.87:1 | 16.99:1 | Strong in both |
| Muted foreground on page background | 7.25:1 | 8.22:1 | Strong in both |
| Muted foreground on card | 7.84:1 | 7.46:1 | Strong in both |
| Input border on page background | 1.37:1 | 1.60:1 | Weak control boundary in both; especially visible on light |

Observed light-mode failures on public screens included **Continue securely**, **Accept All**, **Download on the App Store**, **Go to Home**, **Sign In**, **Sign up here**, and the Privacy Policy link. The same screens had zero normal-text failures in the dark-mode sample.

## Priority 1: shared fixes with broad impact

### 1. Correct the light primary colour

`frontend/src/index.css:74-76` declares `160 84% 32%`; its comment claims 4.5:1 on white, but the measured result is 3.76:1. This affects shared buttons, badges, selected calendar days, small links and status text.

Recommended direction: darken only the light primary/ring/success action colour and test both white text on the colour and coloured text on page/card surfaces. A browser-only candidate of `160 84% 27%` measured:

- white on primary: **5.01:1**;
- primary on page background: **4.63:1**;
- primary on white card: **5.01:1**.

Preserve the current dark primary. Also test hover and pressed states: light pressed states currently reduce opacity (`frontend/src/index.css:501-507`), which can undo an otherwise passing colour.

### 2. Make club branding contrast-aware

`frontend/src/hooks/useClubTheme.tsx:205-210` chooses primary foreground using `primary.l > 50`; secondary/accent use similar logic at `222-233`. HSL lightness is not perceived luminance, so bright saturated greens/yellows can receive an unreadable foreground.

Recommended direction:

- calculate actual contrast rather than branching on HSL lightness;
- keep the raw brand colour separate from accessible action/text colours;
- require both button-label and link-on-surface contrast;
- test primary, secondary, accent and RSVP treatments;
- include branded light, branded dark and high-contrast modes.

This can affect both themes because some dark palettes reuse light colours (`useClubTheme.tsx:200-203`). It should not be implemented as a default-token-only change.

### 3. Strengthen destructive and status colours

Light destructive is `0 84% 60%` with white foreground (`frontend/src/index.css:89-90`), measured at 3.78:1. It reaches shared destructive buttons, badges, alerts and toasts. Warning and information colours also fail as small text on the page.

Recommended direction: use tested light-mode values and distinguish status **ink** from status **fill** where one colour cannot serve both. A browser-only destructive candidate of `0 84% 45%` measured 5.43:1 with white. Candidate warning `45 93% 28%` and information `200 80% 36%` each exceed 4.5:1 on the default page background. These values are recommendations for validation, not yet application changes.

Define and map the missing warning foreground: warning actions request `text-warning-foreground`, but the token/Tailwind foreground mapping is absent (`frontend/tailwind.config.ts:60-62`; examples in `RecurringEventActionDialog.tsx`, `CancelEventConfirmDialog.tsx` and `RecurringCancelEventDialog.tsx`). Use the semantic destructive foreground for the destructive toast close icon rather than `text-red-300` (`frontend/src/components/ui/toast.tsx:78`).

### 4. Clarify control boundaries without making every separator heavy

`--border` and `--input` are very pale (`frontend/src/index.css:92-93`). Inputs, selects, textareas and unchecked switches rely on these values. The measured default input boundary is 1.37:1 against the page.

Recommended direction: strengthen control outlines/tracks independently from decorative card borders. Test default, hover, focus, disabled, error and branded-theme states. A candidate input value of `220 13% 55%` measured 3.32:1 on the page; its visual weight should be reviewed across dense forms before adoption.

High-contrast rules at `frontend/src/index.css:435-445` can lose to inline club-theme values on `<html>` (`useClubTheme.tsx:241-252`). Ensure the user's high-contrast preference wins after branding.

## Priority 1: component exceptions

### Chat metadata and reply context

- `frontend/src/components/chat/ChatMessage.tsx:1281-1285`: 11px timestamps use muted foreground at 70% opacity, with a further reduction for “Edited”.
- `MessageReadIndicator.tsx:38-50`: delivery/read states use 70–80% opacity.
- `ReplyPreview.tsx:61-69`: reply context uses 60–70% opacity on a translucent surface.

Use full-strength semantic muted text for meaningful timestamps, delivery state and reply content. Preserve hierarchy with size, weight and spacing instead of low opacity. Validate both themes rather than assuming this is light-only.

### Team and club role labels

`frontend/src/components/team/TeamMembersSection.tsx:1079-1100` uses 10px red/purple/blue/emerald/amber/pink 400 text on translucent matching fills. These are dark-oriented colours on light surfaces. `frontend/src/components/club/ClubMembersSection.tsx:18-25` already has better light/dark variants for most roles, but App Admin remains red 400 in both.

Use darker light-mode role ink with explicit dark variants and consolidate the rules in a shared role-badge treatment. Do not change role meaning or permissions.

### Attendance figures

`frontend/src/pages/AttendanceStatsPage.tsx:825-834,917-923` uses emerald-500 and amber-500 for actual totals on white cards; declined figures inherit the weak destructive token.

Use tested semantic status ink for numeric data in light mode, retaining brighter dark alternatives. Colour accents can remain on icons or small markers instead of carrying the numbers themselves.

### Reward cards

The fixed bright `.gradient-emerald` surface (`frontend/src/index.css:255-261`) is paired with `text-primary-foreground` and reduced-alpha derivatives in `frontend/src/components/RewardRedemptionCard.tsx:645-680,789-818`. The foreground token is unrelated to the fixed gradient and is not guaranteed to contrast with it.

Give the gradient its own tested foreground and state colours. Check light and dark because their current primary foregrounds differ substantially.

## Priority 2: localized improvements

1. **Competition creation:** restore visible field boundaries and focus treatment in `frontend/src/pages/CreateCompetitionPage.tsx:351,360,392`; avoid placeholder opacity of 60–70% and a season field with no border/focus ring.
2. **New-message actions:** replace violet/amber/sky-400 icons on pale fills in `frontend/src/components/chat/NewMessageSheet.tsx:37,44-48,172-186` with darker light variants and explicit dark variants.
3. **Charts:** use dedicated tested chart tokens in `CommunicationEngagementSection.tsx` and `PushAnalyticsPage.tsx`; ensure series remain distinguishable when club branding is green, strengthen yellow series on white plots, and give the pie tooltip semantic surface/text styling. Use boundaries or patterns where colour alone is insufficient.
4. **Pressed states:** replace broad opacity reduction on light links/buttons with solid, tested pressed colours. This avoids temporary contrast failure every time a person taps.

## What should remain unchanged

- Body/card/popover foreground tokens and full-strength muted text are already strong.
- Dialog/sheet black scrims are intentional; do not mechanically replace every black/white utility.
- The Home banner already has separate light/dark foreground and overlay treatments.
- Decorative borders do not all need 3:1; focus stronger contrast on controls and meaningful visual indicators.
- No invite permissions, role semantics, backend behaviour or product flows are involved in this visual audit.

## Recommended implementation order

1. Add reusable contrast tests for default and representative branded palettes.
2. Correct light primary/destructive/status tokens and missing warning foreground; remove pressed-state opacity regression.
3. Make club-theme foreground selection contrast-based and ensure high-contrast mode wins.
4. Strengthen control boundaries independently of decorative separators.
5. Fix chat metadata, role badges, attendance figures and reward cards.
6. Address competition fields, message-action icons and charts.
7. Validate default/branded, light/dark and high-contrast combinations on phone and desktop, including hover/pressed/focus states and physical iPhone/Android screens.

## Acceptance criteria

- Normal text reaches 4.5:1; large text and essential graphical/control boundaries reach 3:1.
- Green primary links and white primary-button labels both pass, including tap/pressed states.
- Destructive actions, warning actions and toast controls have explicit readable foregrounds.
- Representative club palettes cannot select an unreadable foreground.
- Inputs, selects, textareas and unchecked switches remain identifiable without relying solely on placeholder text.
- Chat metadata, role names, attendance numbers and reward state remain readable at their actual font sizes.
- Dark mode retains its current strong contrast; high-contrast preferences override club branding.
- Signed-in member screens and physical phones receive a final visual pass when those sessions/devices are available.
