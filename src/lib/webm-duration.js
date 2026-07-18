// MediaRecorder가 만드는 WebM은 헤더에 Duration이 없어 재생 시 길이가 Infinity로 표시되고
// 시크바가 스트리밍처럼 동작한다. 첫 청크의 EBML을 파싱해 Segment > Info 에
// Duration 엘리먼트를 주입한다.
//
// MediaRecorder 출력은 Segment 가 unknown-size 라 Info 의 크기만 다시 쓰면 되고,
// 상위 엘리먼트 크기 갱신이 필요 없다. 구조가 예상과 다르면 null 을 반환해
// 호출부가 원본을 그대로 쓰게 한다.

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_CLUSTER = 0x1f43b675;

function vintLength(firstByte) {
  if (!firstByte) return -1; // 선행 0이 8개 이상 — EBML 위반
  let len = 1;
  let mask = 0x80;
  while (!(firstByte & mask)) {
    mask >>= 1;
    len++;
  }
  return len;
}

// 엘리먼트 ID — 마커 비트를 포함한 값으로 비교한다.
function readId(u8, pos) {
  if (pos >= u8.length) return null;
  const len = vintLength(u8[pos]);
  if (len < 1 || len > 4 || pos + len > u8.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + u8[pos + i];
  return { id, len };
}

// 엘리먼트 크기 — 마커 비트를 제거한 값. 값 비트가 전부 1이면 unknown-size.
function readSize(u8, pos) {
  if (pos >= u8.length) return null;
  const len = vintLength(u8[pos]);
  if (len < 1 || len > 8 || pos + len > u8.length) return null;
  let value = u8[pos] & (0xff >> len);
  let unknown = value === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + u8[pos + i];
    unknown = unknown && u8[pos + i] === 0xff;
  }
  return { value, len, unknown };
}

function encodeSize(n) {
  for (let len = 1; len <= 8; len++) {
    if (n <= 2 ** (7 * len) - 2) {
      // 전부 1인 패턴은 unknown-size 로 예약되어 제외
      const bytes = new Uint8Array(len);
      let v = n;
      for (let i = len - 1; i > 0; i--) {
        bytes[i] = v & 0xff;
        v = Math.floor(v / 256);
      }
      bytes[0] = v | (0x80 >> (len - 1));
      return bytes;
    }
  }
  return null;
}

function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

// buffer(첫 청크의 ArrayBuffer)에 durationMs 를 주입한 새 Uint8Array 를 반환.
// 주입할 수 없으면(이미 있음/구조가 다름/파싱 실패) null.
export function patchWebmDuration(buffer, durationMs) {
  try {
    const u8 = new Uint8Array(buffer);
    let pos = 0;
    while (pos < u8.length) {
      const id = readId(u8, pos);
      if (!id) return null;
      const size = readSize(u8, pos + id.len);
      if (!size) return null;
      const start = pos + id.len + size.len;
      if (id.id === ID_SEGMENT) {
        const end = size.unknown ? u8.length : Math.min(u8.length, start + size.value);
        return patchSegment(u8, start, end, durationMs);
      }
      if (size.unknown) return null;
      pos = start + size.value;
    }
    return null;
  } catch {
    return null;
  }
}

function patchSegment(u8, from, to, durationMs) {
  let pos = from;
  while (pos < to) {
    const id = readId(u8, pos);
    if (!id) return null;
    const size = readSize(u8, pos + id.len);
    if (!size || size.unknown) return null;
    const start = pos + id.len + size.len;
    if (id.id === ID_INFO) {
      return rebuildInfo(u8, pos, id.len, start, size.value, durationMs);
    }
    if (id.id === ID_CLUSTER) return null; // Info 를 만나기 전에 미디어 데이터 시작 — 포기
    pos = start + size.value;
  }
  return null;
}

function rebuildInfo(u8, infoPos, infoIdLen, contentStart, contentSize, durationMs) {
  const contentEnd = contentStart + contentSize;
  if (contentEnd > u8.length) return null;

  let timecodeScale = 1_000_000; // 기본값: 1ms 단위
  let pos = contentStart;
  while (pos < contentEnd) {
    const id = readId(u8, pos);
    if (!id) return null;
    const size = readSize(u8, pos + id.len);
    if (!size || size.unknown) return null;
    const start = pos + id.len + size.len;
    if (id.id === ID_DURATION) return null; // 이미 있음 — 손대지 않음
    if (id.id === ID_TIMECODE_SCALE) {
      let v = 0;
      for (let i = 0; i < size.value; i++) v = v * 256 + u8[start + i];
      if (v > 0) timecodeScale = v;
    }
    pos = start + size.value;
  }

  // Duration 은 TimecodeScale 단위의 float64
  const el = new Uint8Array(11);
  el[0] = 0x44;
  el[1] = 0x89;
  el[2] = 0x88; // size = 8
  new DataView(el.buffer).setFloat64(3, (durationMs * 1_000_000) / timecodeScale);

  const newSize = encodeSize(contentSize + el.length);
  if (!newSize) return null;
  return concat(
    u8.subarray(0, infoPos + infoIdLen),
    newSize,
    u8.subarray(contentStart, contentEnd),
    el,
    u8.subarray(contentEnd),
  );
}
