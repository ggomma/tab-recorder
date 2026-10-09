// 스트리밍 WebM(Matroska) 디먹서 — 녹화 청크를 앞에서부터 흘려 읽으며 트랙 정보와
// 원하는 트랙의 프레임만 꺼낸다. 영상 블록은 앞 몇 바이트(트랙 번호)만 보고 건너뛰므로
// 1GB짜리 녹화도 메모리에는 청크 몇 개 분량만 올라간다.
//
// MediaRecorder 출력 구조: EBML 헤더 → Segment(unknown-size) → Info → Tracks → Cluster…
// 클러스터도 unknown-size 일 수 있어, 컨테이너(Segment/Cluster/BlockGroup)는 "들어가기"만 하고
// 나머지는 크기만큼 건너뛰는 평탄한 루프로 읽는다. 엘리먼트 ID는 레벨 간에 겹치지 않는다.

const ID = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMECODE_SCALE: 0x2ad7b1,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_TYPE: 0x83,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  AUDIO: 0xe1,
  SAMPLING_FREQUENCY: 0xb5,
  CHANNELS: 0x9f,
  CLUSTER: 0x1f43b675,
  TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
};
const CONTAINERS = new Set([ID.SEGMENT, ID.CLUSTER, ID.BLOCK_GROUP]);

export const TRACK_VIDEO = 1;
export const TRACK_AUDIO = 2;

function vintLength(first) {
  if (!first) return 9; // 선행 0이 8개 — 잘못된 데이터
  let len = 1;
  for (let mask = 0x80; !(first & mask); mask >>= 1) len++;
  return len;
}

// 버퍼에서 vint 하나 읽기. { value, len, unknown } — value 는 마커 비트를 뗀 값.
function vintAt(u8, pos, keepMarker = false) {
  const len = vintLength(u8[pos]);
  if (len > 8 || pos + len > u8.length) return null;
  let value = keepMarker ? u8[pos] : u8[pos] & (0xff >> len);
  let allOnes = (u8[pos] & (0xff >> len)) === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + u8[pos + i];
    allOnes = allOnes && u8[pos + i] === 0xff;
  }
  return { value, len, unknown: allOnes };
}

function readUint(u8) {
  let v = 0;
  for (let i = 0; i < u8.length; i++) v = v * 256 + u8[i];
  return v;
}
function readFloat(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length === 4) return dv.getFloat32(0);
  if (u8.length === 8) return dv.getFloat64(0);
  return 0;
}

// Uint8Array 청크 이터레이터 위의 순차 바이트 리더.
class ByteReader {
  constructor(iter) {
    this.iter = iter;
    this.buf = new Uint8Array(0);
    this.pos = 0;
    this.base = 0; // buf[0] 의 절대 오프셋
    this.eof = false;
  }
  get offset() {
    return this.base + this.pos;
  }
  get available() {
    return this.buf.length - this.pos;
  }
  async fill(n) {
    while (this.available < n && !this.eof) {
      const { value, done } = await this.iter.next();
      if (done) {
        this.eof = true;
        break;
      }
      if (!value?.length) continue;
      if (this.available === 0) {
        this.base += this.buf.length;
        this.buf = value;
      } else {
        const rest = this.buf.subarray(this.pos);
        const next = new Uint8Array(rest.length + value.length);
        next.set(rest);
        next.set(value, rest.length);
        this.base += this.pos;
        this.buf = next;
      }
      this.pos = 0;
    }
    return this.available >= n;
  }
  async read(n) {
    if (!(await this.fill(n))) return null;
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  async skip(n) {
    while (n > 0) {
      if (this.available >= n) {
        this.pos += n;
        return true;
      }
      n -= this.available;
      this.pos = this.buf.length;
      if (!(await this.fill(1))) return false;
    }
    return true;
  }
  async header() {
    if (!(await this.fill(1))) return null;
    const idLen = vintLength(this.buf[this.pos]);
    if (idLen > 4) throw new Error('Corrupt WebM data');
    if (!(await this.fill(idLen + 1))) return null;
    const sizeLen = vintLength(this.buf[this.pos + idLen]);
    if (sizeLen > 8) throw new Error('Corrupt WebM data');
    if (!(await this.fill(idLen + sizeLen))) return null;
    const id = vintAt(this.buf, this.pos, true).value;
    const size = vintAt(this.buf, this.pos + idLen);
    this.pos += idLen + sizeLen;
    return { id, size: size.value, unknown: size.unknown };
  }
}

// 이미 메모리에 있는 엘리먼트 본문(Info/Tracks)의 자식들을 순회.
function* children(u8) {
  let pos = 0;
  while (pos < u8.length) {
    const id = vintAt(u8, pos, true);
    if (!id) return;
    const size = vintAt(u8, pos + id.len);
    if (!size || size.unknown) return;
    const start = pos + id.len + size.len;
    yield { id: id.value, data: u8.subarray(start, Math.min(u8.length, start + size.value)) };
    pos = start + size.value;
  }
}

function parseTracks(u8) {
  const tracks = [];
  for (const entry of children(u8)) {
    if (entry.id !== ID.TRACK_ENTRY) continue;
    const t = { number: 0, type: 0, codecId: '', codecPrivate: null, channels: 0, sampleRate: 0 };
    for (const c of children(entry.data)) {
      if (c.id === ID.TRACK_NUMBER) t.number = readUint(c.data);
      else if (c.id === ID.TRACK_TYPE) t.type = readUint(c.data);
      else if (c.id === ID.CODEC_ID) t.codecId = new TextDecoder().decode(c.data);
      else if (c.id === ID.CODEC_PRIVATE) t.codecPrivate = c.data.slice();
      else if (c.id === ID.AUDIO) {
        for (const a of children(c.data)) {
          if (a.id === ID.CHANNELS) t.channels = readUint(a.data);
          else if (a.id === ID.SAMPLING_FREQUENCY) t.sampleRate = readFloat(a.data);
        }
      }
    }
    tracks.push(t);
  }
  return tracks;
}

// (Simple)Block 본문 → 프레임 배열. 레이싱(Xiph/EBML/고정) 모두 지원.
function blockFrames(u8, headerLen) {
  const flags = u8[headerLen + 2];
  const lacing = (flags >> 1) & 3;
  let p = headerLen + 3;
  if (lacing === 0) return [u8.subarray(p)];
  const count = u8[p++] + 1;
  const sizes = [];
  if (lacing === 1) {
    for (let i = 0; i < count - 1; i++) {
      let s = 0;
      let b;
      do {
        b = u8[p++];
        s += b;
      } while (b === 255);
      sizes.push(s);
    }
  } else if (lacing === 3) {
    const first = vintAt(u8, p);
    p += first.len;
    sizes.push(first.value);
    for (let i = 1; i < count - 1; i++) {
      const d = vintAt(u8, p);
      p += d.len;
      sizes.push(sizes[i - 1] + d.value - (2 ** (7 * d.len - 1) - 1));
    }
  } else {
    const each = Math.floor((u8.length - p) / count);
    for (let i = 0; i < count - 1; i++) sizes.push(each);
  }
  const frames = [];
  for (const s of sizes) {
    frames.push(u8.subarray(p, p + s));
    p += s;
  }
  frames.push(u8.subarray(p));
  return frames;
}

/**
 * WebM 스트림을 끝까지 읽는다.
 *  chunks   : Uint8Array 를 내는 (비동기) 이터러블
 *  onTracks : (tracks[]) => void — 첫 클러스터 전에 한 번 호출
 *  wantTrack: (trackNumber) => boolean — true 인 트랙의 프레임만 꺼낸다
 *  onFrame  : (frame: Uint8Array, trackNumber, timeNs) => void
 * 잘린 파일(크래시 복구본)은 읽을 수 있는 데까지 처리하고 정상 종료한다.
 */
export async function readWebm(chunks, { onTracks, wantTrack, onFrame }) {
  const r = new ByteReader(chunks[Symbol.asyncIterator] ? chunks[Symbol.asyncIterator]() : chunks[Symbol.iterator]());
  let timecodeScale = 1_000_000;
  let clusterTime = 0;
  for (;;) {
    const h = await r.header();
    if (!h) return;
    if (CONTAINERS.has(h.id)) continue; // 자식으로 들어감
    if (h.unknown) return; // 크기를 모르는 비컨테이너 — 더 읽을 수 없음
    switch (h.id) {
      case ID.INFO: {
        const body = await r.read(h.size);
        if (!body) return;
        for (const c of children(body)) {
          if (c.id === ID.TIMECODE_SCALE) timecodeScale = readUint(c.data) || timecodeScale;
        }
        break;
      }
      case ID.TRACKS: {
        const body = await r.read(h.size);
        if (!body) return;
        onTracks?.(parseTracks(body));
        break;
      }
      case ID.TIMECODE: {
        const body = await r.read(h.size);
        if (!body) return;
        clusterTime = readUint(body);
        break;
      }
      case ID.SIMPLE_BLOCK:
      case ID.BLOCK: {
        // 트랙 번호만 먼저 엿보고, 필요 없는 트랙(영상)은 본문을 읽지 않고 건너뛴다.
        if (!(await r.fill(Math.min(h.size, 8)))) return;
        const track = vintAt(r.buf, r.pos);
        if (!track || !wantTrack(track.value)) {
          if (!(await r.skip(h.size))) return;
          break;
        }
        const body = await r.read(h.size);
        if (!body) return;
        const rel = new DataView(body.buffer, body.byteOffset + track.len, 2).getInt16(0);
        const timeNs = (clusterTime + rel) * timecodeScale;
        for (const f of blockFrames(body, track.len)) onFrame(f, track.value, timeNs);
        break;
      }
      default:
        if (!(await r.skip(h.size))) return;
    }
  }
}
