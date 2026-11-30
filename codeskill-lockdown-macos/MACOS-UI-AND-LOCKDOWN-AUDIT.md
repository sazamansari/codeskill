# macOS UI and lockdown audit

## Findings

- The packaged window is a single Tauri WKWebView loading the self-contained `index.html`; there is no React root or external stylesheet in the macOS package. Its startup styling is inline, so there was no missing local CSS asset or duplicate React mount to repair.
- The startup page and the Tauri hardening plugin both mounted a floating control bar. The startup bar was anchored left and the Shadow DOM bar right. The result was a duplicate status/exit surface, with different styling and behavior. The plugin now leaves the bundled startup page to its own integrated status dock and retains its isolated dock on portal pages.
- Deep links move the WKWebView from the bundled page to the CodeSkill portal's `/lockdown-system-check` or assessment route. The diagnostic page is therefore portal-rendered React, not a component in this package. The new startup screen uses no remote CSS, while the portal continues to use the shared Next.js stylesheet.
- Before this change, macOS kiosk activation did not check Apple Preview. The process watchdog also did not classify Preview by its native bundle identifier. A kiosk activation error in the assessment route was logged and ignored, allowing the exam surface to continue without confirmed native isolation.

## Changes

- Replaced the minimal spinner page with a responsive navy startup screen, clear session state, styled launch and diagnostics actions, and a compact status footer. The existing utility dock continues to provide Wi-Fi, battery, clock, audio, logs, and secure exit controls.
- Added native Preview identification through `NSWorkspace` / `NSRunningApplication`. Before kiosk activation, the app requests graceful termination and verifies process exit. If the user declines, a document prevents exit, or Preview stays alive, kiosk activation returns an actionable error and the exam route does not reveal the assessment surface.
- During an active macOS kiosk session, the watchdog checks Preview, requests graceful termination if it appears, and records a diagnostic and flight-recorder security event with the outcome. It does not force-kill Preview.
- The diagnostics route no longer displays an additional Exit button while the Tauri status dock is present. Even its existing “close all detected apps” action treats Preview as a graceful close request, so an unsaved document can block it safely.
- The macOS assessment route now propagates kiosk activation failures instead of continuing into the exam view.

## macOS permissions and enforcement limits

- `Entitlements.plist` declares Automatic Assessment Configuration, camera, and microphone capabilities. The declaration alone does not grant the restricted Automatic Assessment Configuration entitlement: Apple approval and a correctly signed distribution profile are required. See [Apple's Automatic Assessment Configuration overview](https://developer.apple.com/documentation/automaticassessmentconfiguration) and [entitlement documentation](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.automatic-assessment-configuration).
- If the Apple assessment session cannot start, this app currently falls back to Cocoa presentation options and keyboard event interception. Accessibility/Input Monitoring consent may be needed for system-wide event handling. macOS privacy prompts remain controlled by the user and the operating system.
- The fallback is not full operating-system kiosk isolation. It cannot guarantee blocking every system shortcut, recovery path, or external device action. Do not represent the fallback as equivalent to Apple's active assessment session. For managed deployments, administrators should provision and validate the approved Apple assessment entitlement and device policy before high-stakes use; MDM policy does not replace Apple's entitlement approval.
- Preview termination is cooperative. The app asks Preview to quit and verifies its process state; it does not force-terminate unrelated or system-critical applications. An unsaved document, a termination prompt, or macOS policy can cause the request to fail, in which case exam lockdown is refused.

## Verification

- Bundled-page JavaScript syntax check: passed.
- Frontend TypeScript check: passed.
- Frontend Jest suite: 98 suites and 731 tests passed (Jest reported an open-handle warning after the suites finished, then exited successfully).
- Frontend production build: passed; `/lockdown-system-check` and the assessment route were included.
- Targeted ESLint: 0 errors; 46 pre-existing warnings across the two affected React pages.
- `git diff --check`: passed.
- Rust formatting/checks/tests and the macOS Tauri build could not run in this environment: Rust `cargo` is absent, and the macOS package's Tauri CLI is not installed. The build attempt returned `tauri: command not found`; Rust verification returned `cargo: command not found`.
- Runtime checks requiring macOS (Preview already running, termination refusal, Accessibility consent, app relaunch, and multiple display sizes) remain unverified here.
