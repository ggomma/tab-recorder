# Meet Record — 구글 미트 녹화 크롬 확장프로그램 기획서

> 브라우저에서 진행하는 Google Meet 회의의 화면/음성을 **상대방 알림 없이** 로컬로 녹화하고, 저장·재생·관리하는 개인용 크롬 확장프로그램.

---

## 1. 개요 & 목표

| 항목 | 내용 |
|------|------|
| 목적 | 본인이 참여한 Meet 회의를 개인 기록용으로 녹화·보관 |
| 사용자 | 개발자 본인 (1인, 개인 소장용) |
| 플랫폼 | Chrome (Manifest V3 확장) |
| 저장 위치 | 로컬 (IndexedDB → 다운로드), 클라우드 없음 |
| 핵심 원칙 | 간단함(MVP), 로컬 완결, 대용량/장시간 안정성 |

**핵심 가치 제안:** Meet 내장 녹화는 ①상대에게 알림이 가고 ②호스트 권한/유료 플랜이 필요할 수 있고 ③파일이 주최자 Drive로 감. 이 확장은 **브라우저 탭 레벨에서 캡처**하므로 이 세 가지 제약이 모두 사라지고 파일이 내 로컬에만 남는다.

---

## 2. "동의 알림"에 대한 사실 정리 (설계의 출발점)

**Google Meet의 녹화 알림은 Meet *내장 녹화 기능*을 사용할 때만 상대방에게 표시된다.**
탭/OS 레벨 캡처(`tabCapture`, `getDisplayMedia`, QuickTime, OBS 등)는 **Meet 외부에서** 화면 픽셀과 탭 오디오를 가져오는 것이라, Meet 입장에서는 녹화가 일어나는지 알 방법이 없다 → **알림이 가지 않는다.**

즉, 우리가 별도의 "알림 회피" 기능을 만드는 게 아니라, **외부 캡처 방식은 원래부터 알림이 없다.** 이 확장은 그 표준 동작을 편하게 쓰도록 감싸는 도구일 뿐이다.

### 법적/윤리적 유의 (한 번만 짚고 넘어감)
- **한국:** 통신비밀보호법은 *타인 간의 대화*를 몰래 녹음하는 것을 금지한다. **본인이 대화 당사자로 참여한** 회의의 녹음/녹화는 합법이다. → 개인 기록용으로 문제없음.
- **해외 참가자가 있는 경우:** 미국 일부 주(캘리포니아·워싱턴 등)나 일부 국가는 *전원 동의(all-party consent)* 를 요구한다. 상대 관할에 따라 달라질 수 있으니 참고.
- **관계/윤리:** 법과 별개로, 녹화 사실을 상대가 모르면 신뢰 문제가 될 수 있다. 개인 판단의 영역이며, 이 문서는 기술 설계에 집중한다.

---

## 3. 캡처 방식 선택

| 방식 | 알림 | UX | 캡처 범위 | 채택 |
|------|------|-----|-----------|------|
| Meet 내장 녹화 | **감** | - | Meet 전체 | ✗ (목적에 반함) |
| `chrome.tabCapture` | 안 감 | 원클릭, 자동으로 Meet 탭 캡처 | 해당 탭 A/V | ✅ **주력** |
| `getDisplayMedia()` | 안 감 | 매번 "공유 대상 선택" 팝업 | 탭/창/전체화면 | 보조(폴백) |
| `chrome.desktopCapture` | 안 감 | 선택 팝업 | 화면/창/탭 | 보조 |

**결론:** `chrome.tabCapture` 를 주력으로. 아이콘 클릭 한 번이면 현재 Meet 탭을 바로 캡처(대상 선택 팝업 없음). 화면 전체나 다른 창까지 담고 싶은 경우를 대비해 `getDisplayMedia` 모드를 옵션으로 남겨둔다.

---

## 4. 아키텍처

Manifest V3에서는 서비스 워커에 DOM/미디어 API가 없으므로 `MediaRecorder`·`getUserMedia`를 **오프스크린 문서(Offscreen Document)** 에서 돌려야 한다. 이게 MV3 녹화 확장의 표준 구조다.

```
┌─────────────┐   start/stop    ┌──────────────────────┐
│   Popup     │ ───────────────▶│   Service Worker      │
│ (제어 UI)   │◀─── 상태 ───────│  - tabCapture         │
└─────────────┘                 │    .getMediaStreamId()│
                                │  - offscreen 생성/종료 │
                                │  - 녹화 상태 관리      │
                                └───────────┬───────────┘
                                            │ streamId 전달
                                            ▼
                          ┌──────────────────────────────────┐
                          │        Offscreen Document          │
                          │  ① tab 스트림 (streamId→getUserMedia)│
                          │  ② mic 스트림 (getUserMedia)        │
                          │  ③ Web Audio 믹싱(tab+mic)          │
                          │     + 탭오디오 스피커 재연결        │
                          │  ④ MediaRecorder(합성 스트림)       │
                          │     timeslice로 청크 방출           │
                          │  ⑤ 청크 → IndexedDB 스트리밍 저장    │
                          └───────────────┬────────────────────┘
                                          │
                    ┌─────────────────────┴───────────┐
                    ▼                                  ▼
         ┌────────────────────┐            ┌────────────────────┐
         │   IndexedDB        │            │  Content Script     │
         │  - meta 스토어      │            │  (Meet 페이지)       │
         │  - chunks 스토어    │            │  - 녹화 인디케이터   │
         └─────────┬──────────┘            │  - 회의 제목 추출    │
                   │                       └────────────────────┘
                   ▼
         ┌────────────────────┐
         │  Library 페이지     │
         │  목록/재생/다운/삭제 │
         └────────────────────┘
```

**핵심 원칙:** 녹화 상태와 실제 녹화는 서비스 워커/오프스크린에 산다. 팝업은 열릴 때 상태를 읽어와 표시만 한다(팝업은 닫히면 죽으므로 녹화 주체가 될 수 없음).

---

## 5. 주요 기술 이슈 & 해결책

### 5-1. 오디오 믹싱 (가장 중요)
탭 오디오에는 **상대방 목소리**만 담기고 **내 마이크**는 안 담긴다(나는 내 목소리를 탭에서 듣지 않으므로). 완전한 회의 녹음을 하려면 둘을 Web Audio API로 합쳐야 한다.

```js
const ctx = new AudioContext();
const tab = ctx.createMediaStreamSource(tabStream);   // 상대 목소리
const mic = ctx.createMediaStreamSource(micStream);   // 내 목소리
const dest = ctx.createMediaStreamDestination();
tab.connect(dest);
mic.connect(dest);
tab.connect(ctx.destination);   // ★ 필수: 탭 오디오를 스피커로 재연결
                                //   안 하면 녹화 중 내가 상대 소리를 못 듣게 됨
const mixedAudio = dest.stream.getAudioTracks();
```

> **함정:** `tabCapture`로 탭 오디오를 가져가면 기본적으로 스피커 출력이 "소비"되어 사용자가 소리를 못 듣게 된다. 반드시 `ctx.destination`에 재연결.

영상+합성오디오 합치기:
```js
const combined = new MediaStream([...videoStream.getVideoTracks(), ...mixedAudio]);
```

### 5-2. 대용량 / 장시간 안정성
1시간 회의면 수백 MB~GB. 전체를 메모리에 들고 있으면 위험.
- `MediaRecorder.start(timeslice)` 로 주기적(예 3초) 청크 방출 → **바로 IndexedDB에 스트리밍 저장**.
- 종료 시 청크들을 `new Blob(chunks, {type})` 로 조립 → 재생/다운로드.
- 매우 긴 녹화용 확장 옵션: **File System Access API**(`showSaveFilePicker` → `WritableStream`)로 디스크에 직접 스트리밍 기록(로드맵 Phase 2).

### 5-3. MV3 오프스크린 문서
```js
await chrome.offscreen.createDocument({
  url: 'offscreen.html',
  reasons: ['USER_MEDIA', 'DISPLAY_MEDIA'],
  justification: 'Meet 탭 오디오/영상 녹화',
});
```
- 동시에 하나만 존재 가능 → 생성/종료 라이프사이클 관리.
- tabCapture 흐름: SW에서 `chrome.tabCapture.getMediaStreamId({targetTabId})` → 오프스크린으로 `streamId` 전달 → 오프스크린에서
```js
navigator.mediaDevices.getUserMedia({
  audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
});
```

### 5-4. 서비스 워커 수명
녹화는 오프스크린에서 계속되지만, SW가 유휴 시 종료될 수 있음 → 녹화 세션 동안 SW↔오프스크린 간 **포트 연결(`chrome.runtime.connect`)** 유지 또는 `chrome.alarms`로 살려둔다.

### 5-5. 저장 용량 관리
- `navigator.storage.persist()` 로 IndexedDB 데이터 축출 방지 요청.
- `navigator.storage.estimate()` 로 사용량/여유 표시.
- Library에서 오래된 녹화 정리 유도.

### 5-6. 코덱/포맷
- 영상: `video/webm;codecs=vp9,opus` (호환성 우선 시 `vp8,opus`).
- 음성만: `audio/webm;codecs=opus` (파일 매우 작음).
- 다운로드 파일명: `{회의제목}_{YYYY-MM-DD_HHmm}.webm`.

---

## 6. 기능 명세

### MVP (Phase 0)
- [ ] `tabCapture` 기반 Meet 탭 화면+오디오 녹화
- [ ] 내 마이크 포함/제외 토글 + 오디오 믹싱
- [ ] 녹화 모드: **화면+음성** / **음성만**
- [ ] 팝업 제어: 시작 / 정지 / 경과 시간 표시
- [ ] IndexedDB 청크 스트리밍 저장
- [ ] Library 페이지: 목록 / 재생 / 다운로드 / 삭제 / 이름변경
- [ ] 아이콘 배지에 녹화 중(REC) 표시

### Phase 1 — 편의성
- [ ] Meet 페이지 내 **녹화 인디케이터 오버레이**(경과시간 + 정지 버튼)
- [ ] **회의 제목 자동 추출**로 녹화물 자동 명명 (Meet DOM, 실패 시 타임스탬프)
- [ ] 일시정지 / 재개
- [ ] 저장 용량 표시 + `storage.persist()`
- [ ] 화질/비트레이트 선택

### Phase 2 — 고급
- [ ] File System Access API로 대용량 디스크 직접 스트리밍
- [ ] 청크 기반 **크래시 복구**(중단된 녹화 복원/조립)
- [ ] 로컬 자막/요약 (Web Speech API 또는 Whisper WASM)
- [ ] 회의 중 북마크/구간 마커
- [ ] 녹화물 검색 / 태그
- [ ] 스크린샷 캡처

---

## 7. UI/UX 흐름

**녹화 시작**
1. Meet 통화 중 확장 아이콘 클릭 → 팝업
2. 옵션 선택: `[화면+음성 | 음성만]`, `[내 마이크 포함 ☑]`, `[화질 ▾]`
3. `● 녹화 시작` 클릭
4. 팝업: `⏱ 00:03:12  ■ 정지` / 아이콘 배지 `REC` / (Phase1) Meet 화면에 인디케이터

**녹화 종료**
1. `■ 정지` (팝업 또는 인디케이터)
2. 오프스크린이 청크 마무리 → IndexedDB 확정 → 오프스크린 종료
3. 알림 "녹화 저장됨" → Library로 이동 링크

**관리 (Library 페이지)**
- 카드/리스트: 썸네일, 제목, 날짜, 길이, 용량
- 액션: ▶ 재생(인라인 플레이어) · ⬇ 다운로드 · ✏ 이름변경 · 🗑 삭제
- 상단: 총 사용량 표시

---

## 8. 데이터 모델 (IndexedDB)

**DB:** `meet-record`

`recordings` (메타)
```
{
  id: string (uuid),
  title: string,
  createdAt: number (epoch ms),
  duration: number (sec),
  size: number (bytes),
  mimeType: string,
  kind: 'video' | 'audio',
  status: 'recording' | 'complete' | 'interrupted'
}
```

`chunks` (미디어 청크, 스트리밍 저장)
```
{
  key: [recordingId, seq],   // 복합키
  recordingId: string,
  seq: number,
  blob: Blob
}
```
재생/다운로드 시: `recordingId`의 모든 청크 순서대로 읽어 `new Blob(chunks, {type: mimeType})` → `URL.createObjectURL`.

---

## 9. 권한 (manifest.json 발췌)

```json
{
  "manifest_version": 3,
  "name": "Meet Record",
  "version": "0.1.0",
  "permissions": ["tabCapture", "offscreen", "storage", "downloads", "activeTab", "scripting", "notifications"],
  "host_permissions": ["https://meet.google.com/*"],
  "background": { "service_worker": "src/background/service-worker.js", "type": "module" },
  "action": { "default_popup": "src/popup/popup.html" },
  "content_scripts": [{ "matches": ["https://meet.google.com/*"], "js": ["src/content/indicator.js"] }]
}
```
- `tabCapture`: 탭 A/V 캡처 · `offscreen`: 녹화 실행 컨텍스트 · `storage`: 설정 · `downloads`: 파일 저장 · `scripting`/content_scripts: 인디케이터·제목 추출 · `notifications`: 저장 완료 알림.

---

## 10. 파일 구조

```
meet-record/
├── manifest.json
├── src/
│   ├── background/service-worker.js   # 오케스트레이션, streamId, offscreen 생명주기, 상태
│   ├── offscreen/
│   │   ├── offscreen.html
│   │   └── offscreen.js               # getUserMedia, 오디오 믹싱, MediaRecorder, 청크 저장
│   ├── popup/{popup.html, popup.js}   # 시작·정지·모드 선택·상태
│   ├── content/indicator.js           # 인디케이터 오버레이 + 제목 추출
│   ├── library/{library.html, library.js}  # 목록·재생·다운로드·삭제
│   └── lib/{db.js, messaging.js, audio-mixer.js}
└── icons/
```

**기술 스택:** MVP는 바닐라 JS로 충분. 규모가 커지면 **Vite + CRXJS(+ TypeScript)** 로 HMR/번들 도입 권장. 클라우드/배포 없음(전부 클라이언트).

---

## 11. 개발 단계

1. **골격:** manifest + 팝업 + 서비스워커 + 오프스크린 왕복 메시지 (녹화 없이 연결만 확인)
2. **캡처:** tabCapture streamId → 오프스크린 getUserMedia로 탭 A/V 획득, MediaRecorder로 짧게 녹화 → 다운로드로 검증
3. **오디오 믹싱:** 마이크 추가 + Web Audio 믹싱 + 스피커 재연결
4. **저장:** IndexedDB 청크 스트리밍 + 조립
5. **Library:** 목록/재생/다운로드/삭제
6. **음성 전용 모드** + 배지/알림
7. Phase 1 편의 기능 → Phase 2 고급

---

## 12. 리스크 & 한계

| 리스크 | 대응 |
|--------|------|
| Meet DOM 변경으로 제목 추출 실패 | best-effort, 실패 시 타임스탬프 폴백 |
| 장시간 녹화 메모리/용량 | 청크 스트리밍 + File System Access(Phase2) |
| 브라우저 크래시로 녹화 유실 | 청크 즉시 저장 + `interrupted` 상태 복구 |
| 탭 오디오 소비로 소리 안 들림 | Web Audio로 스피커 재연결(필수) |
| 스토어 배포 시 정책 심사 | 개인 소장이면 **개발자 모드 로컬 로드**로 충분(심사 불필요) |
| IndexedDB 축출 | `storage.persist()` 요청 |
```
