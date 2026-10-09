# Tab Recorder Privacy Policy

Last updated: October 9, 2026

Tab Recorder (the "extension") records the screen and audio of a browser tab
to the user's own computer.

## Data collected or transmitted: none

- The extension **never sends any data anywhere.** There are no remote servers,
  no analytics, and no advertising SDKs.
- Recordings (screen, tab audio, and optional microphone audio) are stored only
  inside the user's browser (IndexedDB). The user can play, download, and delete
  them at any time.
- The developer has no access to any account information, meeting content, or
  participant information.

## Feedback

The extension has "Send feedback" and "Report" links. They open a draft in your
own email app, addressed to the developer, with the extension version, Chrome
version and operating system filled in. Nothing is sent unless you send that
email yourself, and no recording content is included.

## Why each permission is used

| Permission | Purpose |
| --- | --- |
| `tabCapture` | Captures the screen and audio of the tab the user chose to record |
| `offscreen` | Runs the recording reliably in the background (MV3 requirement) |
| `storage` | Saves recording preferences and the list of recordings locally |
| `notifications` | Notifies the user when a recording has been saved |
| `activeTab` | Uses the current tab's title as the recording title |
| `scripting` | Shows an on-page recording timer (pause, save, discard) in the tab being recorded, only after recording starts |
| Microphone (optional) | Included in recordings only when the user turns it on |

## User responsibility

Whether meeting participants must be informed of or consent to a recording
depends on local law and organizational policy. Informing participants is the
user's responsibility.

## Contact

olivecode.dev@gmail.com
