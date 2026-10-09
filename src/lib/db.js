// IndexedDB 저장 계층. 오프스크린 문서(쓰기)와 라이브러리 페이지(읽기/삭제)가 공유한다.
// 확장 origin 단위로 DB가 공유되므로 서로 다른 문서에서 열어도 같은 데이터를 본다.
//
// 스토어
//   recordings : 메타데이터 { id, title, createdAt, duration, size, mimeType, kind, status, hasMic,
//                thumb?, deletedAt?(실행취소 대기 중인 소프트 삭제) }
//   chunks     : 미디어 청크 { recordingId, seq, blob }  (복합키 [recordingId, seq])

import { patchWebmDuration } from './webm-duration.js';

const DB_NAME = 'meet-record';
const DB_VERSION = 1;
const STORE_META = 'recordings';
const STORE_CHUNKS = 'chunks';

let dbPromise = null;

function getDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          const s = db.createObjectStore(STORE_META, { keyPath: 'id' });
          s.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
          db.createObjectStore(STORE_CHUNKS, { keyPath: ['recordingId', 'seq'] });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function store(db, name, mode) {
  return db.transaction(name, mode).objectStore(name);
}

function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function chunkRange(id) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

export async function createRecording(meta) {
  const db = await getDB();
  await promisify(store(db, STORE_META, 'readwrite').put(meta));
  return meta;
}

export async function appendChunk(recordingId, seq, blob) {
  const db = await getDB();
  await promisify(store(db, STORE_CHUNKS, 'readwrite').put({ recordingId, seq, blob }));
}

export async function updateRecording(id, patch) {
  const db = await getDB();
  const s = store(db, STORE_META, 'readwrite');
  const cur = await promisify(s.get(id));
  if (!cur) return null;
  const next = { ...cur, ...patch };
  await promisify(s.put(next));
  return next;
}

export async function getRecording(id) {
  const db = await getDB();
  return promisify(store(db, STORE_META, 'readonly').get(id));
}

export async function listRecordings() {
  const db = await getDB();
  const all = await promisify(store(db, STORE_META, 'readonly').getAll());
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

// 청크들을 순서대로 합쳐 재생/다운로드용 Blob 생성.
// MediaRecorder 출력에는 길이 정보가 없어 시크가 안 되므로, 첫 청크의 WebM 헤더에
// Duration 을 주입한다(실패 시 원본 그대로 — 재생은 되고 시크만 예전처럼 동작).
export async function getRecordingBlob(id) {
  const db = await getDB();
  const meta = await promisify(store(db, STORE_META, 'readonly').get(id));
  if (!meta) return null;
  const chunks = await promisify(store(db, STORE_CHUNKS, 'readonly').getAll(chunkRange(id)));
  chunks.sort((a, b) => a.seq - b.seq);
  const parts = chunks.map((c) => c.blob);
  const durationMs = meta.durationMs || (meta.duration || 0) * 1000;
  const isWebm = !meta.mimeType || meta.mimeType.includes('webm'); // Ogg 등은 패치 대상 아님
  if (isWebm && parts.length && durationMs > 0) {
    try {
      const patched = patchWebmDuration(await parts[0].arrayBuffer(), durationMs);
      if (patched) parts[0] = patched;
    } catch {}
  }
  return new Blob(parts, { type: meta.mimeType || 'video/webm' });
}

// 앞쪽 청크 몇 개만 읽기 — 썸네일 생성용(전체 blob 조립 없이 첫 3~6초면 충분).
export async function getFirstChunks(id, count = 2) {
  const db = await getDB();
  const rows = await promisify(store(db, STORE_CHUNKS, 'readonly').getAll(chunkRange(id), count));
  rows.sort((a, b) => a.seq - b.seq);
  return rows.map((r) => r.blob);
}

// 청크를 순서대로 몇 개씩 끊어 읽는 비동기 이터레이터 — 큰 녹화를 메모리에 다 올리지 않고
// 처음부터 끝까지 훑을 때(오디오 추출 등) 사용한다.
export async function* iterateChunks(id, batch = 16) {
  let next = 0;
  for (;;) {
    const db = await getDB();
    const range = IDBKeyRange.bound([id, next], [id, Number.MAX_SAFE_INTEGER]);
    const rows = await promisify(store(db, STORE_CHUNKS, 'readonly').getAll(range, batch));
    if (!rows.length) return;
    for (const r of rows) yield r.blob;
    next = rows[rows.length - 1].seq + 1;
  }
}

// 녹화의 미디어를 통째로 교체(예: 영상 제거 후 오디오만 보관). 청크 삭제·새 청크 기록·메타 갱신을
// 하나의 트랜잭션으로 묶어, 중간에 실패해도 원본이 반쯤 지워진 상태로 남지 않게 한다.
export async function replaceMedia(id, blob, patch) {
  const db = await getDB();
  const cur = await getRecording(id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  const tx = db.transaction([STORE_META, STORE_CHUNKS], 'readwrite');
  const chunks = tx.objectStore(STORE_CHUNKS);
  chunks.delete(chunkRange(id));
  chunks.put({ recordingId: id, seq: 0, blob });
  tx.objectStore(STORE_META).put(next);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
  return next;
}

// 전체 blob을 메모리에 올리지 않고 청크 개수/총 크기만 계산(크래시 복구용).
export async function getRecordingStats(id) {
  const db = await getDB();
  const s = store(db, STORE_CHUNKS, 'readonly');
  return new Promise((resolve, reject) => {
    let count = 0;
    let size = 0;
    const req = s.openCursor(chunkRange(id));
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) {
        count += 1;
        size += cur.value.blob?.size || 0;
        cur.continue();
      } else {
        resolve({ count, size });
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRecording(id) {
  const db = await getDB();
  const tx = db.transaction([STORE_META, STORE_CHUNKS], 'readwrite');
  tx.objectStore(STORE_META).delete(id);
  tx.objectStore(STORE_CHUNKS).delete(chunkRange(id));
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

export async function getUsage() {
  if (navigator.storage?.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota };
  }
  return { usage: 0, quota: 0 };
}
