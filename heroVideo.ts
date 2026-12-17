import { ASSETS, COLORS, HERO_SPLIT, clamp, getHeroFrameRect, type ViewportMetrics } from './constants';

const ENCODER_WORKER_SRC = `
let cv = null;
let ctx = null;
self.onmessage = async (e) => {
  const { clip, idx, bmp } = e.data;
  try {
    if (!cv) {
      cv = new OffscreenCanvas(bmp.width, bmp.height);
      ctx = cv.getContext('2d', { willReadFrequently: true });
    } else if (cv.width !== bmp.width || cv.height !== bmp.height) {
      cv.width = bmp.width;
      cv.height = bmp.height;
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    self.postMessage({ clip, idx, blob });
  } catch (err) {
    try { bmp.close(); } catch (_) {}
    self.postMessage({ clip, idx, error: String(err) });
  }
};
`;

const DECODER_WORKER_SRC = `
const ENC_SRC = ${JSON.stringify(ENCODER_WORKER_SRC)};
const encBlobUrl = URL.createObjectURL(new Blob([ENC_SRC], { type: 'application/javascript' }));

function u32(dv, o) { return dv.getUint32(o, false); }
function u64(dv, o) { return dv.getUint32(o, false) * 4294967296 + dv.getUint32(o + 4, false); }
function str4(u8, o) {
  return String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
}
function hex2(n) { return n.toString(16).padStart(2, '0'); }

function iterBoxes(u8, dv, start, end, cb) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32(dv, pos);
    const type = str4(u8, pos + 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = u64(dv, pos + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    cb(type, pos + hdr, pos + size, pos, size);
    pos += size;
  }
}

function findBox(u8, dv, start, end, target) {
  let found = null;
  iterBoxes(u8, dv, start, end, (type, bodyStart, bodyEnd, boxStart, boxSize) => {
    if (!found && type === target) {
      found = { bodyStart, bodyEnd, boxStart, boxSize };
    }
  });
  return found;
}

function parseMoov(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const end = u8.byteLength;
  const moov = findBox(u8, dv, 0, end, 'moov');
  if (!moov) return null;

  let result = null;
  iterBoxes(u8, dv, moov.bodyStart, moov.bodyEnd, (type, tStart, tEnd) => {
    if (result || type !== 'trak') return;
    const mdia = findBox(u8, dv, tStart, tEnd, 'mdia');
    if (!mdia) return;

    const hdlr = findBox(u8, dv, mdia.bodyStart, mdia.bodyEnd, 'hdlr');
    if (hdlr && hdlr.bodyStart + 12 <= hdlr.bodyEnd) {
      const handler = str4(u8, hdlr.bodyStart + 8);
      if (handler !== 'vide') return;
    }

    const mdhd = findBox(u8, dv, mdia.bodyStart, mdia.bodyEnd, 'mdhd');
    let timescale = 60000;
    if (mdhd) {
      const ver = u8[mdhd.bodyStart];
      timescale = ver === 1 ? u32(dv, mdhd.bodyStart + 20) : u32(dv, mdhd.bodyStart + 12);
    }

    const minf = findBox(u8, dv, mdia.bodyStart, mdia.bodyEnd, 'minf');
    if (!minf) return;
    const stbl = findBox(u8, dv, minf.bodyStart, minf.bodyEnd, 'stbl');
    if (!stbl) return;

    // stsd -> avc1/avc3/hvc1/hev1 -> avcC/hvcC
    const stsd = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stsd');
    if (!stsd) return;
    let codec = null;
    let description = null;
    let width = 1920;
    let height = 1080;

    // stsd has 4 byte version/flags + 4 byte entry count
    iterBoxes(u8, dv, stsd.bodyStart + 8, stsd.bodyEnd, (entryType, eStart, eEnd) => {
      if (codec) return;
      if (entryType === 'avc1' || entryType === 'avc3' || entryType === 'hvc1' || entryType === 'hev1') {
        width = dv.getUint16(eStart + 24, false);
        height = dv.getUint16(eStart + 26, false);
        // VisualSampleEntry header is 78 bytes after box header
        const childStart = eStart + 78;
        iterBoxes(u8, dv, childStart, eEnd, (cType, cStart, cEnd) => {
          if (cType === 'avcC' && !codec) {
            const p = u8[cStart + 1];
            const c = u8[cStart + 2];
            const l = u8[cStart + 3];
            codec = 'avc1.' + hex2(p) + hex2(c) + hex2(l);
            description = u8.slice(cStart, cEnd);
          } else if (cType === 'hvcC' && !codec) {
            const profileSpace = (u8[cStart + 1] >> 6) & 3;
            const tierFlag = (u8[cStart + 1] >> 5) & 1;
            const profileIdc = u8[cStart + 1] & 31;
            const compat = u32(dv, cStart + 2);
            const levelIdc = u8[cStart + 12];
            const sp = ['', 'A', 'B', 'C'][profileSpace] || '';
            codec = entryType + '.' + sp + profileIdc + '.' + compat.toString(16) + '.' + (tierFlag ? 'H' : 'L') + levelIdc + '.B0';
            description = u8.slice(cStart, cEnd);
          }
        });
      }
    });
    if (!codec || !description) return;

    // stsz
    const stsz = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stsz');
    if (!stsz) return;
    const defaultSize = u32(dv, stsz.bodyStart + 4);
    const sampleCount = u32(dv, stsz.bodyStart + 8);
    const sizes = new Uint32Array(sampleCount);
    if (defaultSize !== 0) {
      sizes.fill(defaultSize);
    } else {
      for (let i = 0; i < sampleCount; i++) {
        sizes[i] = u32(dv, stsz.bodyStart + 12 + i * 4);
      }
    }

    // stco / co64
    const stco = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stco');
    const co64 = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'co64');
    let chunkOffsets = [];
    if (stco) {
      const cnt = u32(dv, stco.bodyStart + 4);
      chunkOffsets = new Array(cnt);
      for (let i = 0; i < cnt; i++) chunkOffsets[i] = u32(dv, stco.bodyStart + 8 + i * 4);
    } else if (co64) {
      const cnt = u32(dv, co64.bodyStart + 4);
      chunkOffsets = new Array(cnt);
      for (let i = 0; i < cnt; i++) chunkOffsets[i] = u64(dv, co64.bodyStart + 8 + i * 8);
    } else {
      return;
    }

    // stsc
    const stsc = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stsc');
    if (!stsc) return;
    const stscCount = u32(dv, stsc.bodyStart + 4);
    const stscEntries = [];
    for (let i = 0; i < stscCount; i++) {
      const base = stsc.bodyStart + 8 + i * 12;
      stscEntries.push({
        firstChunk: u32(dv, base),
        samplesPerChunk: u32(dv, base + 4),
      });
    }

    // stss (keyframes)
    const stss = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stss');
    const keySet = new Set();
    let hasStss = false;
    if (stss) {
      hasStss = true;
      const cnt = u32(dv, stss.bodyStart + 4);
      for (let i = 0; i < cnt; i++) keySet.add(u32(dv, stss.bodyStart + 8 + i * 4) - 1);
    }

    // stts (dts)
    const stts = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'stts');
    const dtsArr = new Float64Array(sampleCount);
    if (stts) {
      const cnt = u32(dv, stts.bodyStart + 4);
      let sIdx = 0;
      let curDts = 0;
      for (let i = 0; i < cnt && sIdx < sampleCount; i++) {
        const sc = u32(dv, stts.bodyStart + 8 + i * 8);
        const sd = u32(dv, stts.bodyStart + 12 + i * 8);
        for (let j = 0; j < sc && sIdx < sampleCount; j++) {
          dtsArr[sIdx++] = curDts;
          curDts += sd;
        }
      }
    } else {
      for (let i = 0; i < sampleCount; i++) dtsArr[i] = i;
    }

    // ctts (pts offset)
    const ctts = findBox(u8, dv, stbl.bodyStart, stbl.bodyEnd, 'ctts');
    const ptsArr = new Float64Array(sampleCount);
    ptsArr.set(dtsArr);
    if (ctts) {
      const ver = u8[ctts.bodyStart];
      const cnt = u32(dv, ctts.bodyStart + 4);
      let sIdx = 0;
      for (let i = 0; i < cnt && sIdx < sampleCount; i++) {
        const sc = u32(dv, ctts.bodyStart + 8 + i * 8);
        const off = ver === 1 ? dv.getInt32(ctts.bodyStart + 12 + i * 8, false) : u32(dv, ctts.bodyStart + 12 + i * 8);
        for (let j = 0; j < sc && sIdx < sampleCount; j++) {
          ptsArr[sIdx++] += off;
        }
      }
    }

    // Map each sample to its byte offset
    const samples = new Array(sampleCount);
    let sampleIdx = 0;
    for (let c = 0; c < chunkOffsets.length && sampleIdx < sampleCount; c++) {
      const chunkNum = c + 1;
      let spc = 1;
      for (let e = 0; e < stscEntries.length; e++) {
        if (stscEntries[e].firstChunk <= chunkNum) spc = stscEntries[e].samplesPerChunk;
        else break;
      }
      let offset = chunkOffsets[c];
      for (let k = 0; k < spc && sampleIdx < sampleCount; k++) {
        const size = sizes[sampleIdx];
        const ptsUs = Math.round((ptsArr[sampleIdx] / timescale) * 1e6);
        samples[sampleIdx] = {
          decodeIdx: sampleIdx,
          offset,
          size,
          isKey: hasStss ? keySet.has(sampleIdx) : true,
          pts: ptsUs,
        };
        offset += size;
        sampleIdx++;
      }
    }

    // Assign presentation order index for B-frame safety
    const byPts = samples.slice().sort((a, b) => a.pts - b.pts || a.decodeIdx - b.decodeIdx);
    const ptsToIdx = new Map();
    for (let i = 0; i < byPts.length; i++) {
      byPts[i].presIdx = i;
      ptsToIdx.set(byPts[i].pts, i);
    }

    result = { codec, description, width, height, samples, ptsToIdx };
  });

  return result;
}

function findMoovSlice(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // Scan for 'moov' signature from valid box boundary or anywhere in tail buffer
  for (let i = 4; i + 4 <= u8.byteLength; i++) {
    if (u8[i] === 0x6d && u8[i + 1] === 0x6f && u8[i + 2] === 0x6f && u8[i + 3] === 0x76) {
      const boxStart = i - 4;
      const boxSize = u32(dv, boxStart);
      if (boxSize >= 8 && boxStart + boxSize <= u8.byteLength) {
        const parsed = parseMoov(u8.subarray(boxStart, boxStart + boxSize));
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

async function fetchMoov(url) {
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) throw new Error('HEAD failed: ' + head.status);
  const totalLen = Number(head.headers.get('content-length') || 0);
  if (!totalLen) throw new Error('Missing content-length');

  // 1. Try last 256 KB (moov atom is at end of file)
  const tailStart = Math.max(0, totalLen - 262144);
  const tailResp = await fetch(url, { headers: { Range: 'bytes=' + tailStart + '-' + (totalLen - 1) } });
  const tailBuf = new Uint8Array(await tailResp.arrayBuffer());
  let parsed = findMoovSlice(tailBuf);
  if (parsed) return { parsed, totalLen };

  // 2. Fallback: check first 256 KB if moov is fast-start
  const headResp = await fetch(url, { headers: { Range: 'bytes=0-' + Math.min(262143, totalLen - 1) } });
  const headBuf = new Uint8Array(await headResp.arrayBuffer());
  parsed = findMoovSlice(headBuf);
  if (parsed) return { parsed, totalLen };

  // 3. Fallback: try last 1 MB
  const bigStart = Math.max(0, totalLen - 1048576);
  const bigResp = await fetch(url, { headers: { Range: 'bytes=' + bigStart + '-' + (totalLen - 1) } });
  const bigBuf = new Uint8Array(await bigResp.arrayBuffer());
  parsed = findMoovSlice(bigBuf);
  if (parsed) return { parsed, totalLen };

  throw new Error('Could not locate moov atom');
}

const encWorkers = [new Worker(encBlobUrl), new Worker(encBlobUrl), new Worker(encBlobUrl)];
let pendingEnc = 0;
let encIdleResolvers = [];

for (const w of encWorkers) {
  w.onmessage = (e) => {
    const { clip, idx, blob } = e.data;
    pendingEnc--;
    if (blob) {
      self.postMessage({ type: 'frame', clip, idx, blob });
    }
    if (pendingEnc === 0 && encIdleResolvers.length > 0) {
      const list = encIdleResolvers.splice(0);
      for (const r of list) r();
    }
  };
}

function waitEncodersIdle() {
  if (pendingEnc <= 0) return Promise.resolve();
  return new Promise((resolve) => encIdleResolvers.push(resolve));
}

async function decodeClip(clipIndex, url) {
  if (typeof VideoDecoder === 'undefined') {
    throw new Error('WebCodecs VideoDecoder unavailable');
  }
  const { parsed } = await fetchMoov(url);
  const { codec, description, samples, ptsToIdx } = parsed;
  const total = samples.length;
  self.postMessage({ type: 'meta', clip: clipIndex, total });

  let minOff = Infinity;
  let maxEnd = 0;
  for (let i = 0; i < total; i++) {
    if (samples[i].offset < minOff) minOff = samples[i].offset;
    const e = samples[i].offset + samples[i].size;
    if (e > maxEnd) maxEnd = e;
  }

  let decodeErr = null;
  let fallbackIdx = 0;
  let inFlightBitmaps = 0;

  const decoder = new VideoDecoder({
    output: (frame) => {
      const idx = ptsToIdx.has(frame.timestamp) ? ptsToIdx.get(frame.timestamp) : fallbackIdx;
      fallbackIdx++;
      inFlightBitmaps++;
      createImageBitmap(frame, {
        resizeWidth: 1440,
        resizeHeight: 810,
        resizeQuality: 'high',
      })
        .then((bmp) => {
          frame.close();
          inFlightBitmaps--;
          pendingEnc++;
          const w = encWorkers[idx % 3];
          w.postMessage({ clip: clipIndex, idx, bmp }, [bmp]);
        })
        .catch(() => {
          try { frame.close(); } catch (_) {}
          inFlightBitmaps--;
        });
    },
    error: (err) => {
      decodeErr = err;
    },
  });

  decoder.configure({
    codec,
    description,
    optimizeForLatency: false,
  });

  const resp = await fetch(url, {
    headers: { Range: 'bytes=' + minOff + '-' + (maxEnd - 1) },
  });
  if (!resp.ok || !resp.body) throw new Error('Body range fetch failed: ' + resp.status);

  const reader = resp.body.getReader();
  const chunks = [];
  let bufStart = minOff;
  let bufLen = 0;
  let nextSample = 0;

  function flattenUpTo(neededEnd) {
    // Combine chunks into one Uint8Array starting at bufStart
    if (chunks.length === 1) return chunks[0];
    const merged = new Uint8Array(bufLen);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], pos);
      pos += chunks[i].byteLength;
    }
    chunks.length = 0;
    chunks.push(merged);
    return merged;
  }

  function discardBefore(filePos) {
    let toDrop = filePos - bufStart;
    if (toDrop <= 0) return;
    while (chunks.length > 0 && toDrop > 0) {
      const first = chunks[0];
      if (first.byteLength <= toDrop) {
        chunks.shift();
        toDrop -= first.byteLength;
        bufStart += first.byteLength;
        bufLen -= first.byteLength;
      } else {
        chunks[0] = first.subarray(toDrop);
        bufStart += toDrop;
        bufLen -= toDrop;
        toDrop = 0;
      }
    }
  }

  async function drainReadySamples() {
    while (nextSample < total) {
      if (decodeErr) throw decodeErr;
      const s = samples[nextSample];
      const sEnd = s.offset + s.size;
      if (sEnd > bufStart + bufLen) break;

      // Backpressure: no more than 12 frames in flight
      while (decoder.decodeQueueSize + inFlightBitmaps >= 12) {
        if (decodeErr) throw decodeErr;
        await new Promise((r) => setTimeout(r, 4));
      }

      const merged = flattenUpTo(sEnd);
      const relStart = s.offset - bufStart;
      const payload = merged.subarray(relStart, relStart + s.size);

      decoder.decode(
        new EncodedVideoChunk({
          type: s.isKey ? 'key' : 'delta',
          timestamp: s.pts,
          data: payload,
        })
      );

      nextSample++;
      if (nextSample < total) {
        const upcomingMin = samples[nextSample].offset;
        if (upcomingMin > bufStart + 65536) {
          discardBefore(upcomingMin);
        }
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (value && value.byteLength > 0) {
      chunks.push(value);
      bufLen += value.byteLength;
      await drainReadySamples();
    }
    if (done) break;
  }

  await drainReadySamples();
  await decoder.flush();
  decoder.close();

  // Wait for in-flight createImageBitmap and JPEG encoder workers to finish
  while (inFlightBitmaps > 0) {
    await new Promise((r) => setTimeout(r, 8));
  }
  await waitEncodersIdle();
  self.postMessage({ type: 'clipDone', clip: clipIndex });
}

self.onmessage = async (e) => {
  const { clipA, clipB } = e.data;
  try {
    await decodeClip(0, clipA);
    await decodeClip(1, clipB);
    self.postMessage({ type: 'allDone' });
  } catch (err) {
    self.postMessage({ type: 'fallback', reason: String(err) });
  }
};
`;

export class HeroVideoPipeline {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private posterImg: HTMLImageElement;
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private destroyed = false;

  private clipTotals: [number, number] = [310, 310];
  private blobs: [Array<Blob | undefined>, Array<Blob | undefined>] = [[], []];
  private bitmaps = new Map<number, ImageBitmap>();
  private inFlight = new Set<number>();

  private lastDrawnGlobal = -1;
  private lastVW = 0;
  private lastVH = 0;
  private hasDrawnAny = false;
  private fallbackStarted = false;

  private onFrameAvailable: () => void;

  constructor(canvas: HTMLCanvasElement, posterImg: HTMLImageElement, onFrameAvailable: () => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D context unavailable for #heroCv');
    this.ctx = ctx;
    this.posterImg = posterImg;
    this.onFrameAvailable = onFrameAvailable;
  }

  start(): void {
    if (typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      this.startFallback25();
      return;
    }

    try {
      this.workerUrl = URL.createObjectURL(
        new Blob([DECODER_WORKER_SRC], { type: 'application/javascript' })
      );
      this.worker = new Worker(this.workerUrl);
      this.worker.onmessage = (e) => {
        if (this.destroyed) return;
        const msg = e.data;
        if (msg.type === 'meta') {
          this.clipTotals[msg.clip] = msg.total;
        } else if (msg.type === 'frame') {
          this.blobs[msg.clip][msg.idx] = msg.blob;
          this.onFrameAvailable();
        } else if (msg.type === 'fallback') {
          this.startFallback25();
        }
      };
      this.worker.onerror = () => {
        if (!this.destroyed) this.startFallback25();
      };
      this.worker.postMessage({
        clipA: ASSETS.clipA60,
        clipB: ASSETS.clipB60,
      });
    } catch {
      this.startFallback25();
    }
  }

  private async startFallback25(): Promise<void> {
    if (this.fallbackStarted || this.destroyed) return;
    this.fallbackStarted = true;
    this.terminateWorker();

    this.clipTotals = [130, 130];
    this.blobs = [[], []];
    this.clearBitmaps();

    await this.captureVideo25(0, ASSETS.clipA25, 130);
    if (!this.destroyed) {
      await this.captureVideo25(1, ASSETS.clipB25, 130);
    }
  }

  private async captureVideo25(clipIdx: number, url: string, expectedFrames: number): Promise<void> {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;

    await new Promise<void>((resolve) => {
      const done = () => resolve();
      video.addEventListener('loadedmetadata', done, { once: true });
      video.addEventListener('error', done, { once: true });
    });
    if (this.destroyed || !video.duration) return;

    const total = Math.max(1, Math.round(video.duration * 25) || expectedFrames);
    this.clipTotals[clipIdx] = total;

    const capCv = document.createElement('canvas');
    capCv.width = 1440;
    capCv.height = 810;
    const capCtx = capCv.getContext('2d');
    if (!capCtx) return;

    const captureAt = (idx: number) => {
      if (this.destroyed || this.blobs[clipIdx][idx]) return;
      capCtx.drawImage(video, 0, 0, 1440, 810);
      capCv.toBlob(
        (blob) => {
          if (blob && !this.destroyed) {
            this.blobs[clipIdx][idx] = blob;
            this.onFrameAvailable();
          }
        },
        'image/jpeg',
        0.85
      );
    };

    const rVFC = (video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
    }).requestVideoFrameCallback;

    if (typeof rVFC === 'function') {
      video.playbackRate = 2.0;
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          resolve();
        };
        const onFrame = (_now: number, meta: { mediaTime: number }) => {
          if (this.destroyed || finished) return;
          const idx = clamp(Math.round((meta.mediaTime / video.duration) * (total - 1)), 0, total - 1);
          captureAt(idx);
          if (!video.ended) {
            rVFC.call(video, onFrame);
          } else {
            finish();
          }
        };
        video.addEventListener('ended', finish, { once: true });
        rVFC.call(video, onFrame);
        video.play().catch(finish);
      });
    }

    // Fill any gaps by seeking
    video.pause();
    for (let i = 0; i < total && !this.destroyed; i++) {
      if (this.blobs[clipIdx][i]) continue;
      const targetTime = (i / Math.max(1, total - 1)) * Math.max(0.01, video.duration - 0.02);
      await new Promise<void>((resolve) => {
        const onSeeked = () => resolve();
        video.addEventListener('seeked', onSeeked, { once: true });
        video.currentTime = targetTime;
        setTimeout(resolve, 180);
      });
      if (!this.destroyed) captureAt(i);
    }

    video.src = '';
    video.load();
  }

  private mapProgressToGlobal(p: number): number {
    const nA = this.clipTotals[0];
    const nB = this.clipTotals[1];
    if (p < HERO_SPLIT) {
      const local = Math.round((clamp(p, 0, HERO_SPLIT) / HERO_SPLIT) * (nA - 1));
      return clamp(local, 0, nA - 1);
    }
    const local = Math.round(((clamp(p, HERO_SPLIT, 1) - HERO_SPLIT) / (1 - HERO_SPLIT)) * (nB - 1));
    return nA + clamp(local, 0, nB - 1);
  }

  private getBlob(globalIdx: number): Blob | undefined {
    const nA = this.clipTotals[0];
    if (globalIdx < nA) return this.blobs[0][globalIdx];
    return this.blobs[1][globalIdx - nA];
  }

  private getTotalFrames(): number {
    return this.clipTotals[0] + this.clipTotals[1];
  }

  private scheduleDecodes(curIdx: number, tgtIdx: number): void {
    const total = this.getTotalFrames();
    const dir = tgtIdx >= curIdx ? 1 : -1;
    const dist = Math.abs(tgtIdx - curIdx);
    const ahead = Math.min(28, Math.max(dist, 6));
    const behind = 2;

    const wanted: number[] = [];
    // Prioritize current frame first, then sweep toward target up to 28 ahead, then 2 behind
    wanted.push(curIdx);
    for (let step = 1; step <= ahead; step++) {
      const idx = curIdx + step * dir;
      if (idx >= 0 && idx < total) wanted.push(idx);
    }
    for (let step = 1; step <= behind; step++) {
      const idx = curIdx - step * dir;
      if (idx >= 0 && idx < total) wanted.push(idx);
    }

    for (let i = 0; i < wanted.length; i++) {
      if (this.inFlight.size >= 10) break;
      const g = wanted[i];
      if (this.bitmaps.has(g) || this.inFlight.has(g)) continue;
      const blob = this.getBlob(g);
      if (!blob) continue;

      this.inFlight.add(g);
      createImageBitmap(blob)
        .then((bmp) => {
          this.inFlight.delete(g);
          if (this.destroyed) {
            bmp.close();
            return;
          }
          this.bitmaps.set(g, bmp);
          this.evictFarBitmaps(curIdx);
          this.onFrameAvailable();
        })
        .catch(() => {
          this.inFlight.delete(g);
        });
    }
  }

  private evictFarBitmaps(anchorIdx: number): void {
    if (this.bitmaps.size <= 40) return;
    const keys = Array.from(this.bitmaps.keys());
    keys.sort((a, b) => Math.abs(b - anchorIdx) - Math.abs(a - anchorIdx));
    while (this.bitmaps.size > 40 && keys.length > 0) {
      const farKey = keys.shift()!;
      const bmp = this.bitmaps.get(farKey);
      if (bmp) {
        bmp.close();
        this.bitmaps.delete(farKey);
      }
    }
  }

  private findNearestReadyBitmap(targetGlobal: number): { idx: number; bmp: ImageBitmap } | null {
    if (this.bitmaps.has(targetGlobal)) {
      return { idx: targetGlobal, bmp: this.bitmaps.get(targetGlobal)! };
    }
    let bestIdx = -1;
    let bestDist = Infinity;
    for (const key of this.bitmaps.keys()) {
      const d = Math.abs(key - targetGlobal);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = key;
      }
    }
    if (bestIdx >= 0) {
      return { idx: bestIdx, bmp: this.bitmaps.get(bestIdx)! };
    }
    return null;
  }

  update(heroP: number, heroTarget: number, T: number, vp: ViewportMetrics): void {
    const visible = T < 0.45;
    this.canvas.style.visibility = visible ? 'visible' : 'hidden';
    this.posterImg.style.visibility = visible && !this.hasDrawnAny ? 'visible' : 'hidden';

    if (!visible) return;

    const total = this.getTotalFrames();
    const curGlobal = T > 0 ? total - 1 : this.mapProgressToGlobal(heroP);
    const tgtGlobal = T > 0 ? total - 1 : this.mapProgressToGlobal(heroTarget);

    this.scheduleDecodes(curGlobal, tgtGlobal);

    // If needed frame isn't in bitmap cache yet, also trigger decode on nearest cached blob
    if (!this.bitmaps.has(curGlobal) && !this.inFlight.has(curGlobal)) {
      const nearestBlobIdx = this.findNearestCachedBlob(curGlobal);
      if (nearestBlobIdx >= 0 && !this.bitmaps.has(nearestBlobIdx) && !this.inFlight.has(nearestBlobIdx) && this.inFlight.size < 10) {
        const b = this.getBlob(nearestBlobIdx);
        if (b) {
          this.inFlight.add(nearestBlobIdx);
          createImageBitmap(b)
            .then((bmp) => {
              this.inFlight.delete(nearestBlobIdx);
              if (this.destroyed) {
                bmp.close();
                return;
              }
              this.bitmaps.set(nearestBlobIdx, bmp);
              this.onFrameAvailable();
            })
            .catch(() => {
              this.inFlight.delete(nearestBlobIdx);
            });
        }
      }
    }

    const ready = this.findNearestReadyBitmap(curGlobal);
    const resized = vp.VW !== this.lastVW || vp.VH !== this.lastVH;

    if (resized) {
      this.syncPosterLayout(vp);
    }

    if (!ready) return;
    if (ready.idx === this.lastDrawnGlobal && !resized) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(vp.VW * dpr));
    const ch = Math.max(1, Math.round(vp.VH * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rect = getHeroFrameRect(vp);

    if (vp.isMobile) {
      ctx.fillStyle = COLORS.hero;
      ctx.fillRect(0, 0, vp.VW, vp.VH);
      ctx.drawImage(ready.bmp, rect.dx, rect.dy, rect.dw, rect.dh);

      // 90px linear fades into #DED5C4 at the frame's top and bottom edges
      const fadeH = 90;
      const topGrad = ctx.createLinearGradient(0, rect.dy, 0, rect.dy + fadeH);
      topGrad.addColorStop(0, COLORS.hero);
      topGrad.addColorStop(1, 'rgba(222, 213, 196, 0)');
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, rect.dy - 1, vp.VW, fadeH + 2);

      const botGrad = ctx.createLinearGradient(0, rect.dy + rect.dh - fadeH, 0, rect.dy + rect.dh);
      botGrad.addColorStop(0, 'rgba(222, 213, 196, 0)');
      botGrad.addColorStop(1, COLORS.hero);
      ctx.fillStyle = botGrad;
      ctx.fillRect(0, rect.dy + rect.dh - fadeH - 1, vp.VW, fadeH + 2);
    } else {
      ctx.drawImage(ready.bmp, rect.dx, rect.dy, rect.dw, rect.dh);
    }

    this.lastDrawnGlobal = ready.idx;
    this.lastVW = vp.VW;
    this.lastVH = vp.VH;
    if (!this.hasDrawnAny) {
      this.hasDrawnAny = true;
      this.posterImg.style.visibility = 'hidden';
    }
  }

  private findNearestCachedBlob(targetGlobal: number): number {
    const total = this.getTotalFrames();
    for (let offset = 0; offset < total; offset++) {
      const up = targetGlobal + offset;
      if (up < total && this.getBlob(up)) return up;
      const down = targetGlobal - offset;
      if (down >= 0 && this.getBlob(down)) return down;
    }
    return -1;
  }

  syncPosterLayout(vp: ViewportMetrics): void {
    if (vp.isMobile) {
      const rect = getHeroFrameRect(vp);
      this.posterImg.style.objectFit = 'fill';
      this.posterImg.style.width = `${rect.dw}px`;
      this.posterImg.style.height = `${rect.dh}px`;
      this.posterImg.style.left = `${rect.dx}px`;
      this.posterImg.style.top = `${rect.dy}px`;
      this.posterImg.style.maskImage =
        'linear-gradient(to bottom, transparent 0px, black 90px, black calc(100% - 90px), transparent 100%)';
      this.posterImg.style.webkitMaskImage =
        'linear-gradient(to bottom, transparent 0px, black 90px, black calc(100% - 90px), transparent 100%)';
    } else {
      this.posterImg.style.objectFit = 'cover';
      this.posterImg.style.width = '100%';
      this.posterImg.style.height = '100%';
      this.posterImg.style.left = '0';
      this.posterImg.style.top = '0';
      this.posterImg.style.maskImage = '';
      this.posterImg.style.webkitMaskImage = '';
    }
  }

  private clearBitmaps(): void {
    for (const bmp of this.bitmaps.values()) {
      bmp.close();
    }
    this.bitmaps.clear();
    this.inFlight.clear();
  }

  private terminateWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
  }

  dispose(): void {
    this.destroyed = true;
    this.terminateWorker();
    this.clearBitmaps();
  }
}
