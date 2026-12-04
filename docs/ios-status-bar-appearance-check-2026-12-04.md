# iOS status bar and safe-area appearance

## Diagnosis and repair

The iOS StatusBar configuration used a fixed light colour and `overlaysWebView: false`. Runtime appearance updates changed only the icons on iOS. The plugin therefore reserved a separate light native strip while the header also applied CSS safe-area padding. Capacitor also defaults WKWebView and its scroll view to the system background, independently of the app's selected appearance.

- Shared `statusBarControl` reads the actual `--background` token used by AppHeader, resolves its RGB colour, chooses light/dark system icons by relative luminance, and serializes native updates. Custom club background changes are observed even if light/dark mode is unchanged. Android's backdrop/overlay ordering stays unchanged; browsers call no native appearance methods.
- `IgniteAppearancePlugin` paints the native window, controller, WKWebView, scroll view and under-page background, with no changes to header markup or height. It saves only the last chrome colour/icon mode and app appearance preference in native defaults for the next WebView start. Viewer black is not persisted.
- The custom bridge restores native appearance after Capacitor's view-appearance reset. A document-start script initializes the root appearance from the existing app-theme preference before React. It is installed on the final WKWebView user-content controller, not the configuration controller that Capacitor replaces. A stored `system` preference follows iOS system changes; no new appearance selector was introduced.
- Both Codemagic iOS workflows run the repeatable preparation after document registration. The preparation patches **only generated iOS** StatusBar/SystemBars settings, enables controller-based status-bar appearance, removes a forced interface style, and keeps UIKit content-inset adjustment off. `viewport-fit=cover` supplies the real safe-area values; CSS remains their sole owner, without a guessed native inset floor.
- iOS 26 top scroll-edge shading is explicitly disabled through the public, availability-guarded `topEdgeEffect.isHidden` API. The screenshot does not establish that this effect was the cause; the fixed light native background is independently demonstrated by source.
- Firebase's existing preparation appended callbacks at the file's last closing brace, which belongs to a custom bridge once plugins are appended. It now finds AppDelegate's own class body, preserving push registration alongside document and appearance plugins.

## Validation completed

- 28 focused frontend tests passed in email mode and 28 in ICP mode: iOS colour/contrast updates, nonpersisted viewer treatment, native inset values including 59px, system preference transitions, Android dedup/backdrop ordering and bottom-navigation regressions.
- 12 Python preparation tests passed: repeatable generated iOS wiring, unchanged Android/Firebase settings, both Codemagic hooks, callback placement, native document export and Android setup.
- Chromium checked actual CSS-token resolution at 390×844 and 886×855. Default light resolved to `#f5f6f7` with dark icons, default dark to `#0d1210` with light icons, and a synthetic dark custom background in light mode to `#182125` with light icons. No page errors or horizontal overflow. Signed-out screens rendered; custom colour assertions are controlled browser checks, not a real club-theme session.
- Preview compilation reports success. No manual production build, deployment, database change or PROD merge was performed.

## What is not verified

This Linux environment has no Xcode/UIKit runtime, physical iPhone or authenticated member session. Swift compilation, actual WKWebView safe-area measurements, native launch storyboard/OS launch snapshot appearance, plugin callback ordering on physical devices, and absence of transient white frames cannot be certified by browser or Python checks. Native defaults improve WebView startup but cannot control an OS-cached launch snapshot. Codemagic must compile the committed changes in the next approved release before phone acceptance; no Codemagic build was started here.

## Physical iPhone acceptance after an approved build

1. Use a Dynamic Island iPhone. Select dark mode, fully quit and reopen. Confirm the top area matches the header, the clock/battery are readable, and no extra top gap or white frame appears after launch.
2. Repeat in light mode and with each existing club theme; switch clubs while staying on the same appearance mode.
3. Switch Home → Messages → Schedule → Media and open/close photos, system browser sign-in and document chooser; check return/resume and rotation without header overlap or extra padding.
4. If a stored system preference is available, change the phone's system appearance while the app is foregrounded and while backgrounded, then return.
5. Repeat on iOS 26 (scroll-edge API active) and an earlier supported iOS version; check header scroll behaviour and keyboard layout.
6. Verify native notification registration and a notification tap after the build, then sanity-check Android dark/light navigation and viewer recovery. Browser emulation is not physical Android/iOS acceptance.

References: installed Capacitor 8 StatusBar/CAPBridgeViewController/SystemBars sources; Apple documentation for [topEdgeEffect](https://developer.apple.com/documentation/uikit/uiscrollview/topedgeeffect) and [isHidden](https://developer.apple.com/documentation/uikit/uiscrolledgeeffect/ishidden).