// Opus 패킷을 Ogg 컨테이너(.ogg, RFC 7845)로 감싸는 최소 먹서.
// 재인코딩 없이 패킷을 그대로 옮기므로 음질 손실이 없고 즉시 끝난다.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function crc32(u8) {
  let c = 0;
  for (let i = 0; i < u8.length; i++) c = ((c << 8) ^ CRC_TABLE[((c >>> 24) ^ u8[i]) & 0xff]) >>> 0;
  return c;
}

// TOC 바이트로 패킷이 담은 샘플 수(48kHz 기준)를 계산 — granule position 용.
export function opusPacketSamples(pkt) {
  if (!pkt.length) return 0;
  const toc = pkt[0];
  const config = toc >> 3;
  let frameSamples;
  if (config < 12) frameSamples = [480, 960, 1920, 2880][config & 3];
  else if (config < 16) frameSamples = [480, 960][config & 1];
  else frameSamples = [120, 240, 480, 960][config & 3];
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (pkt[1] ?? 0) & 0x3f : 2;
  return frameSamples * frames;
}

const ascii = (s) => new TextEncoder().encode(s);

export function buildOpusHead({ channels = 2, preSkip = 312, sampleRate = 48000 } = {}) {
  const u8 = new Uint8Array(19);
  u8.set(ascii('OpusHead'));
  const dv = new DataView(u8.buffer);
  u8[8] = 1; // version
  u8[9] = channels;
  dv.setUint16(10, preSkip, true);
  dv.setUint32(12, sampleRate, true);
  dv.setInt16(16, 0, true); // output gain
  u8[18] = 0; // mapping family (mono/stereo)
  return u8;
}

function buildOpusTags(title) {
  const vendor = ascii('Tab Recorder');
  const comments = title ? [ascii(`TITLE=${title}`)] : [];
  const len = 8 + 4 + vendor.length + 4 + comments.reduce((a, c) => a + 4 + c.length, 0);
  const u8 = new Uint8Array(len);
  const dv = new DataView(u8.buffer);
  u8.set(ascii('OpusTags'));
  let p = 8;
  dv.setUint32(p, vendor.length, true);
  u8.set(vendor, p + 4);
  p += 4 + vendor.length;
  dv.setUint32(p, comments.length, true);
  p += 4;
  for (const c of comments) {
    dv.setUint32(p, c.length, true);
    u8.set(c, p + 4);
    p += 4 + c.length;
  }
  return u8;
}

const isOpusHead = (u8) =>
  u8 && u8.length >= 19 && new TextDecoder().decode(u8.subarray(0, 8)) === 'OpusHead';

export class OggOpusWriter {
  constructor({ opusHead, channels, title } = {}) {
    this.serial = (Math.random() * 0xffffffff) >>> 0;
    this.seq = 0;
    this.parts = [];
    this.granule = 0;
    this.pending = [];
    this.pendingSegs = 0;
    this.pageStartGranule = 0;
    const head = isOpusHead(opusHead) ? opusHead : buildOpusHead({ channels: channels || 2 });
    this.writePage([head], 0, 0x02); // BOS
    this.writePage([buildOpusTags(title)], 0, 0);
  }

  addPacket(pkt) {
    const segs = Math.floor(pkt.length / 255) + 1;
    // 페이지당 세그먼트 255개 한도, 그리고 약 1초 단위로 페이지를 끊는다(시크 정밀도).
    if (
      this.pending.length &&
      (this.pendingSegs + segs > 255 || this.granule - this.pageStartGranule >= 48000)
    ) {
      this.flush(0);
    }
    this.pending.push(pkt);
    this.pendingSegs += segs;
    this.granule += opusPacketSamples(pkt);
  }

  flush(flags) {
    this.writePage(this.pending, this.granule, flags);
    this.pending = [];
    this.pendingSegs = 0;
    this.pageStartGranule = this.granule;
  }

  writePage(packets, granule, flags) {
    const lacing = [];
    let dataLen = 0;
    for (const p of packets) {
      for (let n = p.length; n >= 255; n -= 255) lacing.push(255);
      lacing.push(p.length % 255);
      dataLen += p.length;
    }
    const page = new Uint8Array(27 + lacing.length + dataLen);
    const dv = new DataView(page.buffer);
    page.set(ascii('OggS'));
    page[4] = 0; // version
    page[5] = flags;
    dv.setBigUint64(6, BigInt(granule), true);
    dv.setUint32(14, this.serial, true);
    dv.setUint32(18, this.seq++, true);
    page[26] = lacing.length;
    page.set(lacing, 27);
    let o = 27 + lacing.length;
    for (const p of packets) {
      page.set(p, o);
      o += p.length;
    }
    dv.setUint32(22, crc32(page), true);
    this.parts.push(page);
  }

  // 남은 패킷을 EOS 페이지로 내보내고 완성된 Blob 반환.
  finish() {
    this.flush(0x04);
    return new Blob(this.parts, { type: 'audio/ogg; codecs=opus' });
  }

  get durationSeconds() {
    return this.granule / 48000;
  }
}
