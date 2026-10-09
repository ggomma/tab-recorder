# Chrome Web Store listing — copy & paste

Upload file: `dist/tab-recorder-1.2.1.zip`
Image assets: `dist/store-assets/` (4 screenshots 1280×800, promo tile 440×280, marquee 1400×560).
Promo video: `dist/tab-recorder-demo.mp4` (1080p, 42 s) — the store takes a YouTube URL, so upload it there first.

Regenerate from the real UI: `python3 scripts/store-shots.py` (images), `python3 scripts/demo-video.py`
(video, needs ffmpeg), `python3 scripts/render-icons.py` (icons from `design/icon*.svg`).

---

## ① Store listing tab

**Description**

```
Never lose what was said in a meeting again.
Tab Recorder captures any browser tab — built with Google Meet calls in mind.

How it works
1. Open the tab you want to record — a Google Meet call, for example
2. Click the Tab Recorder icon next to the address bar
3. Start recording — finished recordings land in your library

Features
• One-click recording — screen + audio or audio only, with optional microphone
• Live level meter and file size — see that sound is being captured
• Discard a recording mid-way — nothing is kept if you change your mind
• Space-efficient quality presets — each one shows how much an hour takes
  (Standard 720p is about 480 MB per hour; audio only about 30 MB)
• Download the audio on its own — a small Ogg file that opens in most players
• Keep audio only — remove the video from old recordings to free space
• Library — grid or list, organized by date, searchable, thumbnails, renaming,
  and undo for deletes
• Playback — 1× to 2× speed, skip back and forward, keyboard shortcuts
• Auto-save — even if the tab closes or the browser quits, everything up to
  that moment is kept
• Keyboard shortcut — Alt+Shift+R starts and stops from anywhere

Privacy
Every recording stays inside your browser, on your computer.
No uploads, no account, no analytics, no ads.

Note
Informing meeting participants that you are recording is your responsibility.
Check your local laws and your organization's policies.
```

**Category**: Productivity → Communication

**Language**: English

**Graphic assets**
- Store icon 128×128: `icons/icon-128.png`
- Screenshots (1280×800):
  1. `dist/store-assets/screenshot-1-start.png`
  2. `dist/store-assets/screenshot-2-recording.png`
  3. `dist/store-assets/screenshot-3-library.png`
  4. `dist/store-assets/screenshot-4-audio.png`
- Small promo tile 440×280: `dist/store-assets/promo-tile-440x280.png`
- Marquee promo tile 1400×560: `dist/store-assets/promo-marquee-1400x560.png`
- Global promo video: YouTube URL of `dist/tab-recorder-demo.mp4`

**Other fields**: Official URL / Homepage URL / Support URL — optional, can be left empty

---

## ② Privacy practices tab

**Single purpose description**

```
Records the screen and audio of a user-selected browser tab locally, and lets
the user play back, download, and delete saved recordings. All data stays on
the user's device.
```

**Permission justifications** — paste into each field:

- `tabCapture`
```
Required to capture the video and audio of the tab the user explicitly chose
to record. Captured media is stored locally (IndexedDB) only and never uploaded.
```

- `offscreen`
```
MV3 service workers cannot run getUserMedia/MediaRecorder. An offscreen
document performs the actual recording and plays the captured tab audio back
to the user (tab capture mutes the original tab).
```

- `storage`
```
Stores the user's recording preferences (quality, microphone on/off),
recording metadata, and in-progress session state locally.
```

- `notifications`
```
Notifies the user when a recording has finished saving.
```

- `activeTab`
```
Identifies the tab the user invoked the extension on and uses its title to
name the recording.
```

- `scripting`
```
Injects a small on-page recording indicator (a timer with pause/save/discard controls)
into the tab being recorded, only after the user starts a recording on that
tab (activeTab). Does not read or modify page content.
```

**Remote code**: No, I am not using remote code (everything ships in the package)

**Data usage**
- Types of data collected: **check nothing** (no personal communications,
  location, web history, etc. — nothing is collected)
- Check all three certification boxes:
  - I do not sell or transfer user data to third parties, outside of the approved use cases
  - I do not use or transfer user data for purposes that are unrelated to my item's single purpose
  - I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL**: host the contents of `PRIVACY.md` at a public URL and
paste it here. Fastest route — upload PRIVACY.md as a GitHub Gist and use the
file's URL. (The Account tab also requires a verified contact email:
olivecode.dev@gmail.com)

---

## ③ Distribution tab

- Payments: **Free**
- Visibility: **Public**
- Regions: **All regions**

---

## Submission order

1. https://chrome.google.com/webstore/devconsole → register a developer account ($5, one-time)
2. Account tab → enter and verify the contact email
3. "New item" → upload `dist/tab-recorder-1.2.1.zip`
4. Paste sections ①②③ above into the matching tabs
5. Submit for review — typically 1–3 days; capture/microphone permissions can
   stretch it to 1–2 weeks

## Packaging the next version

```bash
zip -r dist/tab-recorder-<version>.zip manifest.json icons src -x "*.DS_Store"
```
(Bump `version` in manifest.json first — the store rejects re-uploads of the same version.)
