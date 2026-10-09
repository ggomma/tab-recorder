// 녹화에서 오디오만 꺼내 Ogg Opus 파일로 만든다(무손실 리먹싱).
// 다운로드("Audio only")와 보관 용량 줄이기("Keep audio only")가 함께 쓴다.

import * as db from './db.js';
import { readWebm, TRACK_AUDIO } from './webm-reader.js';
import { OggOpusWriter } from './ogg-opus.js';

export const OGG_MIME = 'audio/ogg; codecs=opus';

export const isOgg = (rec) => (rec?.mimeType || '').includes('ogg');

// onProgress(0~1) — 읽은 바이트 / 전체 크기
export async function extractAudio(rec, { onProgress } = {}) {
  if (isOgg(rec)) return db.getRecordingBlob(rec.id); // 이미 오디오만 있음

  const total = rec.size || 0;
  let readBytes = 0;
  let lastReport = 0;
  async function* source() {
    for await (const blob of db.iterateChunks(rec.id)) {
      readBytes += blob.size;
      if (onProgress && total && performance.now() - lastReport > 100) {
        lastReport = performance.now();
        onProgress(Math.min(0.99, readBytes / total));
      }
      yield new Uint8Array(await blob.arrayBuffer());
    }
  }

  let audio = null;
  let writer = null;
  await readWebm(source(), {
    onTracks(tracks) {
      if (audio) return;
      audio = tracks.find((t) => t.type === TRACK_AUDIO);
      if (!audio) throw new Error('This recording has no audio track.');
      if (audio.codecId !== 'A_OPUS') throw new Error(`Unsupported audio codec (${audio.codecId}).`);
      writer = new OggOpusWriter({
        opusHead: audio.codecPrivate,
        channels: audio.channels,
        title: rec.title,
      });
    },
    wantTrack: (n) => n === audio?.number,
    onFrame(frame) {
      writer.addPacket(frame);
    },
  });
  if (!writer || writer.granule === 0) throw new Error('No audio found in this recording.');
  onProgress?.(1);
  return writer.finish();
}
