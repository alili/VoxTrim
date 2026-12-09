import { extractFilePathFromPodAudioUrl, getNativeAudioServerPort } from '../data/emptyProject';
import { SpeakerTrack } from '../types/podcast';

export interface TrackAcousticCalibration {
  noiseFloorPeak: number;
  noiseFloorRms: number;
  p95Peak: number;
  p992Peak: number;
}

export interface WaveformLodLevel {
  factor: number;
  numBins: number;
  /** Interleaved [posPeak16, negPeak16, rms16] per bin, length = numBins * 3 */
  triples: Uint16Array;
}

export interface HiResWaveformEnvelope extends TrackAcousticCalibration {
  binMs: number;
  numBins: number;
  durationMs: number;
  /** Interleaved [posPeak16, negPeak16, rms16] per bin, length = numBins * 3 */
  triples: Uint16Array;
  /** Multi-level 4x mipmap pyramid for O(1)-per-pixel overview/mid-zoom sampling */
  lodLevels?: WaveformLodLevel[];
}

export interface SampledBipolarPoint {
  posPeak: number; // calibrated [0..0.98]
  negPeak: number; // calibrated [0..0.98]
  rms: number; // calibrated [0..0.92]
  rawPeak: number; // uncalibrated [0..1]
}

const INV_U16_MAX = 1 / 65535;
const MAX_ENVELOPE_CACHE_ENTRIES = 16;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const envelopeCache = new Map<string, HiResWaveformEnvelope>();
const inFlightMap = new Map<string, Promise<HiResWaveformEnvelope | null>>();

function setEnvelopeCacheEntry(key: string, value: HiResWaveformEnvelope): void {
  if (envelopeCache.has(key)) {
    envelopeCache.delete(key);
  }
  envelopeCache.set(key, value);
  while (envelopeCache.size > MAX_ENVELOPE_CACHE_ENTRIES) {
    const oldestKey = envelopeCache.keys().next().value;
    if (oldestKey === undefined) break;
    envelopeCache.delete(oldestKey);
  }
}

export function buildWaveformLodPyramid(
  triples: Uint16Array,
  numBins: number
): WaveformLodLevel[] {
  const levels: WaveformLodLevel[] = [];
  let prevTriples = triples;
  let prevBins = numBins;
  let factor = 1;

  for (let depth = 0; depth < 5; depth++) {
    if (prevBins < 64) break;
    factor *= 4;
    const nextBins = Math.ceil(prevBins / 4);
    const nextTriples = new Uint16Array(nextBins * 3);

    for (let i = 0; i < nextBins; i++) {
      const start = i * 4;
      const end = Math.min(prevBins, start + 4);
      let posMax = 0;
      let negMax = 0;
      let sumRmsSq = 0;
      const count = end - start;
      for (let j = start; j < end; j++) {
        const b = j * 3;
        const p = prevTriples[b];
        const n = prevTriples[b + 1];
        const r = prevTriples[b + 2];
        if (p > posMax) posMax = p;
        if (n > negMax) negMax = n;
        sumRmsSq += r * r;
      }
      const outBase = i * 3;
      nextTriples[outBase] = posMax;
      nextTriples[outBase + 1] = negMax;
      nextTriples[outBase + 2] = Math.min(
        65535,
        Math.round(Math.sqrt(sumRmsSq / Math.max(1, count)))
      );
    }

    levels.push({ factor, numBins: nextBins, triples: nextTriples });
    prevTriples = nextTriples;
    prevBins = nextBins;
  }

  return levels;
}

function sortedPercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function calibrateBins(peakSamples: number[], rmsSamples: number[]): TrackAcousticCalibration {
  if (peakSamples.length === 0) {
    return {
      noiseFloorPeak: 0.01,
      noiseFloorRms: 0.006,
      p95Peak: 0.55,
      p992Peak: 0.72,
    };
  }
  const sortedPeak = [...peakSamples].sort((a, b) => a - b);
  const sortedRms = [...rmsSamples].sort((a, b) => a - b);

  const noiseFloorPeak = sortedPercentile(sortedPeak, 0.18);
  const noiseFloorRms = sortedPercentile(sortedRms, 0.18);
  const voiceGate = Math.max(0.01, noiseFloorPeak * 2.4);
  const voicedSorted = sortedPeak.filter((v) => v > voiceGate);

  const p95Peak =
    voicedSorted.length >= 8
      ? sortedPercentile(voicedSorted, 0.95)
      : Math.max(0.05, sortedPercentile(sortedPeak, 0.95));
  const p992Peak =
    voicedSorted.length >= 8
      ? Math.max(p95Peak, sortedPercentile(voicedSorted, 0.988))
      : Math.max(0.08, p95Peak, sortedPercentile(sortedPeak, 0.988));

  return {
    noiseFloorPeak,
    noiseFloorRms,
    p95Peak,
    p992Peak,
  };
}

/**
 * Parses a binary WENV v1 stream:
 *   Header (16B LE): "WENV", version=1 (u32), bin_ms (u32), num_bins (u32)
 *   Payload (num_bins * 6B LE): interleaved [pos_u16, neg_u16, rms_u16]
 */
export function parseWaveformEnvelopeBinary(buffer: ArrayBuffer): HiResWaveformEnvelope | null {
  if (buffer.byteLength < 22) return null;
  const view = new DataView(buffer);
  // Magic ASCII "WENV"
  if (
    view.getUint8(0) !== 0x57 ||
    view.getUint8(1) !== 0x45 ||
    view.getUint8(2) !== 0x4e ||
    view.getUint8(3) !== 0x56
  ) {
    return null;
  }
  const version = view.getUint32(4, true);
  const binMs = view.getUint32(8, true);
  const numBins = view.getUint32(12, true);
  if (version !== 1 || binMs === 0 || numBins === 0) return null;
  if (buffer.byteLength < 16 + numBins * 6) return null;

  const triples = new Uint16Array(numBins * 3);
  const sampleStride = Math.max(1, Math.floor(numBins / 8192));
  const peakSamples: number[] = [];
  const rmsSamples: number[] = [];

  if (IS_LITTLE_ENDIAN) {
    const srcView = new Uint16Array(buffer, 16, numBins * 3);
    triples.set(srcView);
    for (let i = 0; i < numBins; i += sampleStride) {
      const base = i * 3;
      const posU16 = triples[base];
      const negU16 = triples[base + 1];
      const rmsU16 = triples[base + 2];
      peakSamples.push(Math.max(posU16, negU16) * INV_U16_MAX);
      rmsSamples.push(rmsU16 * INV_U16_MAX);
    }
  } else {
    for (let i = 0; i < numBins; i++) {
      const byteOff = 16 + i * 6;
      const posU16 = view.getUint16(byteOff, true);
      const negU16 = view.getUint16(byteOff + 2, true);
      const rmsU16 = view.getUint16(byteOff + 4, true);
      const base = i * 3;
      triples[base] = posU16;
      triples[base + 1] = negU16;
      triples[base + 2] = rmsU16;

      if (i % sampleStride === 0) {
        peakSamples.push(Math.max(posU16, negU16) * INV_U16_MAX);
        rmsSamples.push(rmsU16 * INV_U16_MAX);
      }
    }
  }

  const cal = calibrateBins(peakSamples, rmsSamples);
  const lodLevels = buildWaveformLodPyramid(triples, numBins);
  return {
    ...cal,
    binMs,
    numBins,
    durationMs: numBins * binMs,
    triples,
    lodLevels,
  };
}

export function computeLegacyPeaksCalibration(peaks: number[]): TrackAcousticCalibration {
  if (!peaks || peaks.length === 0) {
    return calibrateBins([], []);
  }
  const stride = Math.max(1, Math.floor(peaks.length / 8192));
  const peakSamples: number[] = [];
  const rmsSamples: number[] = [];
  for (let i = 0; i < peaks.length; i += stride) {
    const v = Math.max(0, Math.min(1, peaks[i] || 0));
    peakSamples.push(v);
    rmsSamples.push(v * 0.62);
  }
  return calibrateBins(peakSamples, rmsSamples);
}

function buildWaveformEnvelopeUrl(localPath: string): string {
  const qs = `path=${encodeURIComponent(localPath)}`;
  const port = getNativeAudioServerPort();
  if (port > 0) {
    return `http://127.0.0.1:${port}/waveform-envelope?${qs}`;
  }
  if (
    typeof window !== 'undefined' &&
    (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return `/api/waveform-envelope?${qs}`;
  }
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    return `http://127.0.0.1:19847/waveform-envelope?${qs}`;
  }
  return `/api/waveform-envelope?${qs}`;
}

async function decodeBlobToHiResEnvelope(
  blobUrl: string,
  binMs = 5
): Promise<HiResWaveformEnvelope | null> {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  const resp = await fetch(blobUrl);
  if (!resp.ok) return null;
  const arrBuf = await resp.arrayBuffer();
  const ctx = new AudioCtx();
  try {
    const audioBuf = await ctx.decodeAudioData(arrBuf);
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : null;
    const samplesPerBinExact = (audioBuf.sampleRate * binMs) / 1000;
    const numBins = Math.max(1, Math.ceil(ch0.length / samplesPerBinExact));
    const triples = new Uint16Array(numBins * 3);
    const sampleStride = Math.max(1, Math.floor(numBins / 8192));
    const peakSamples: number[] = [];
    const rmsSamples: number[] = [];

    for (let b = 0; b < numBins; b++) {
      const start = Math.min(ch0.length, Math.round(b * samplesPerBinExact));
      const end = Math.min(
        ch0.length,
        Math.max(start + 1, Math.round((b + 1) * samplesPerBinExact))
      );
      let posMax = 0;
      let negMax = 0;
      let sumSq = 0;
      const cnt = Math.max(1, end - start);
      for (let i = start; i < end; i++) {
        const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
        if (s > posMax) posMax = s;
        if (-s > negMax) negMax = -s;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / cnt);
      const base = b * 3;
      triples[base] = Math.min(65535, Math.max(0, Math.round(posMax * 65535)));
      triples[base + 1] = Math.min(65535, Math.max(0, Math.round(negMax * 65535)));
      triples[base + 2] = Math.min(65535, Math.max(0, Math.round(rms * 65535)));
      if (b % sampleStride === 0) {
        peakSamples.push(Math.max(posMax, negMax));
        rmsSamples.push(rms);
      }
    }

    const cal = calibrateBins(peakSamples, rmsSamples);
    const lodLevels = buildWaveformLodPyramid(triples, numBins);
    return {
      ...cal,
      binMs,
      numBins,
      durationMs: Math.round(audioBuf.duration * 1000),
      triples,
      lodLevels,
    };
  } finally {
    if (ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  }
}

export function getCachedTrackHiResEnvelope(
  track: Pick<SpeakerTrack, 'id' | 'filePath' | 'audioUrl' | 'durationMs'>
): HiResWaveformEnvelope | null {
  const localPath = track.filePath || extractFilePathFromPodAudioUrl(track.audioUrl);
  const cacheKey = localPath || track.audioUrl;
  if (!cacheKey) return null;
  const cached = envelopeCache.get(cacheKey);
  if (!cached) return null;
  envelopeCache.delete(cacheKey);
  envelopeCache.set(cacheKey, cached);
  return cached;
}

export async function loadTrackHiResEnvelope(
  track: Pick<SpeakerTrack, 'id' | 'filePath' | 'audioUrl' | 'durationMs'>
): Promise<HiResWaveformEnvelope | null> {
  const localPath = track.filePath || extractFilePathFromPodAudioUrl(track.audioUrl);
  const cacheKey = localPath || track.audioUrl;
  if (!cacheKey) return null;

  const cached = envelopeCache.get(cacheKey);
  if (cached) {
    envelopeCache.delete(cacheKey);
    envelopeCache.set(cacheKey, cached);
    return cached;
  }

  const pending = inFlightMap.get(cacheKey);
  if (pending) return pending;

  const job = (async (): Promise<HiResWaveformEnvelope | null> => {
    try {
      if (localPath) {
        const url = buildWaveformEnvelopeUrl(localPath);
        const resp = await fetch(url);
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          const parsed = parseWaveformEnvelopeBinary(buf);
          if (parsed) {
            if (parsed.durationMs <= 0 && track.durationMs && track.durationMs > 0) {
              parsed.durationMs = track.durationMs;
            }
            setEnvelopeCacheEntry(cacheKey, parsed);
            return parsed;
          }
        }
      }
      if (track.audioUrl?.startsWith('blob:')) {
        const env = await decodeBlobToHiResEnvelope(track.audioUrl, 5);
        if (env) {
          setEnvelopeCacheEntry(cacheKey, env);
          return env;
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightMap.delete(cacheKey);
    }
  })();

  inFlightMap.set(cacheKey, job);
  return job;
}

export function computeTrackLinearGain(autoGainDb: number, loudnessAligned: boolean): number {
  if (!loudnessAligned) return 1.0;
  return Math.pow(10, Math.max(-12, Math.min(18, autoGainDb || 0)) / 20);
}

export function computeSharedReferenceCeiling(
  items: Array<{ p992Peak: number; gainLinear: number }>
): number {
  const maxScaled = items.reduce(
    (mx, it) => Math.max(mx, Math.max(0, it.p992Peak) * Math.max(0, it.gainLinear)),
    0
  );
  return Math.max(0.16, maxScaled * 1.06);
}

/**
 * Downward noise-floor expander + proportional linear loudness scaling + soft upper shoulder (>0.88).
 * Collapses room hiss / reverb tails into flat gaps while preserving 1:1 relative speech dynamics.
 */
export function mapCalibratedAmplitude(
  rawVal: number,
  gainLinear: number,
  noiseFloor: number,
  sharedRefCeiling: number
): number {
  const safeVal = Math.max(0, rawVal);
  if (safeVal <= 0) return 0;

  const kneeLow = Math.max(0.0025, noiseFloor * 1.3);
  const kneeHigh = Math.max(0.006, noiseFloor * 2.8);

  let gated: number;
  if (safeVal <= kneeLow) {
    gated = safeVal * 0.05;
  } else if (safeVal < kneeHigh && kneeHigh > kneeLow) {
    const t = (safeVal - kneeLow) / (kneeHigh - kneeLow);
    gated = safeVal * (0.05 + 0.95 * t * t);
  } else {
    gated = safeVal;
  }

  const norm = (gated * gainLinear) / Math.max(0.05, sharedRefCeiling);
  if (norm <= 0.88) return norm;
  return 0.88 + 0.1 * Math.tanh((norm - 0.88) / 0.18);
}

/**
 * Valley-preserving bipolar waveform + true RMS sampler supporting both 5ms `WENV` binary
 * envelopes (preferred) and legacy `peaks` arrays.
 */
export function sampleCalibratedWaveformPoint(
  hiRes: HiResWaveformEnvelope | undefined,
  legacyPeaks: number[],
  sourceRatio: number,
  halfWindowRatio: number,
  gainLinear: number,
  calibration: TrackAcousticCalibration,
  sharedRefCeiling: number,
  out?: SampledBipolarPoint
): SampledBipolarPoint {
  const target = out ?? { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
  const useHiRes = Boolean(hiRes && hiRes.numBins > 0);
  const numBins = useHiRes ? hiRes!.numBins : legacyPeaks.length;
  if (numBins === 0) {
    target.posPeak = 0;
    target.negPeak = 0;
    target.rms = 0;
    target.rawPeak = 0;
    return target;
  }

  const maxIdx = numBins - 1;
  const center = Math.max(0, Math.min(0.999999, sourceRatio)) * maxIdx;
  const halfBins = Math.max(0, halfWindowRatio * maxIdx);

  let rawPos = 0;
  let rawNeg = 0;
  let rawRms = 0;

  if (halfBins <= 0.65) {
    // Sub-bin / character zoom: strict linear interpolation, never dilating neighbor bins
    const i0 = Math.floor(center);
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = center - i0;
    if (useHiRes) {
      const t = hiRes!.triples;
      const b0 = i0 * 3;
      const b1 = i1 * 3;
      rawPos = (t[b0] * (1 - frac) + t[b1] * frac) * INV_U16_MAX;
      rawNeg = (t[b0 + 1] * (1 - frac) + t[b1 + 1] * frac) * INV_U16_MAX;
      rawRms = (t[b0 + 2] * (1 - frac) + t[b1 + 2] * frac) * INV_U16_MAX;
    } else {
      const v = legacyPeaks[i0] * (1 - frac) + legacyPeaks[i1] * frac;
      rawPos = v;
      rawNeg = v;
      rawRms = v * 0.62;
    }
  } else {
    // Multi-bin / sentence & overview zoom: non-overlapping pixel bin range
    const b0 = Math.max(0, Math.min(maxIdx, Math.round(center - halfBins)));
    const b1 = Math.max(
      b0,
      Math.min(maxIdx, Math.round(center + halfBins) - (halfBins >= 1 ? 1 : 0))
    );
    let minPeak = Infinity;
    let sumRmsSq = 0;
    let cnt = 0;

    if (useHiRes) {
      const lodLevels = hiRes!.lodLevels;
      let selectedLod: WaveformLodLevel | undefined;
      if (halfBins > 5.5 && lodLevels && lodLevels.length > 0) {
        for (let l = lodLevels.length - 1; l >= 0; l--) {
          if (lodLevels[l].factor <= halfBins) {
            selectedLod = lodLevels[l];
            break;
          }
        }
      }

      if (selectedLod) {
        const t = selectedLod.triples;
        const l0 = Math.max(0, Math.min(selectedLod.numBins - 1, Math.floor(b0 / selectedLod.factor)));
        const l1 = Math.max(
          l0,
          Math.min(selectedLod.numBins - 1, Math.floor(b1 / selectedLod.factor))
        );
        for (let b = l0; b <= l1; b++) {
          const base = b * 3;
          const p = t[base] * INV_U16_MAX;
          const n = t[base + 1] * INV_U16_MAX;
          const r = t[base + 2] * INV_U16_MAX;
          if (p > rawPos) rawPos = p;
          if (n > rawNeg) rawNeg = n;
          sumRmsSq += r * r;
          cnt++;
        }
      } else {
        const t = hiRes!.triples;
        for (let b = b0; b <= b1; b++) {
          const base = b * 3;
          const p = t[base] * INV_U16_MAX;
          const n = t[base + 1] * INV_U16_MAX;
          const r = t[base + 2] * INV_U16_MAX;
          if (p > rawPos) rawPos = p;
          if (n > rawNeg) rawNeg = n;
          const binPk = p > n ? p : n;
          if (binPk < minPeak) minPeak = binPk;
          sumRmsSq += r * r;
          cnt++;
        }
      }
    } else {
      for (let b = b0; b <= b1; b++) {
        const v = Math.max(0, legacyPeaks[b] || 0);
        if (v > rawPos) rawPos = v;
        if (v > rawNeg) rawNeg = v;
        if (v < minPeak) minPeak = v;
        const r = v * 0.62;
        sumRmsSq += r * r;
        cnt++;
      }
    }

    rawRms = cnt > 0 ? Math.sqrt(sumRmsSq / cnt) : 0;

    // Sub-pixel gap straddle notch: carve inter-character closures that span part of a column
    const maxPeak = Math.max(rawPos, rawNeg);
    if (halfBins <= 5.5 && maxPeak > 1e-5 && Number.isFinite(minPeak)) {
      const valleyRatio = minPeak / maxPeak;
      if (valleyRatio < 0.25) {
        const weight = (0.25 - valleyRatio) / 0.25;
        const notchKeep = 0.34 + 0.66 * Math.min(1, (rawRms / maxPeak) * 1.15);
        const scale = 1 - weight + weight * notchKeep;
        rawPos *= scale;
        rawNeg *= scale;
      }
    }
  }

  const rawPeak = Math.max(rawPos, rawNeg);
  const posPeak = mapCalibratedAmplitude(
    rawPos,
    gainLinear,
    calibration.noiseFloorPeak,
    sharedRefCeiling
  );
  const negPeak = mapCalibratedAmplitude(
    rawNeg,
    gainLinear,
    calibration.noiseFloorPeak,
    sharedRefCeiling
  );
  const rmsMapped = mapCalibratedAmplitude(
    rawRms,
    gainLinear,
    calibration.noiseFloorRms,
    sharedRefCeiling
  );
  const rms = Math.min(rmsMapped, Math.max(posPeak, negPeak) * 0.92);

  target.posPeak = posPeak;
  target.negPeak = negPeak;
  target.rms = rms;
  target.rawPeak = rawPeak;
  return target;
}

/**
 * 精确毫秒区间波形采样：直接按 [srcStartMs, srcEndMs] 映射到 WENV 5ms bin（中心对齐插值），
 * 消除 `sourceRatio * (numBins - 1)` 的 0.5-bin 偏移与百分比折算误差。
 */
export function sampleCalibratedWaveformRangeMs(
  hiRes: HiResWaveformEnvelope | undefined,
  legacyPeaks: number[],
  srcStartMs: number,
  srcEndMs: number,
  trackDurMs: number,
  gainLinear: number,
  calibration: TrackAcousticCalibration,
  sharedRefCeiling: number,
  out?: SampledBipolarPoint
): SampledBipolarPoint {
  const target = out ?? { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
  const clampedStart = Math.max(0, Math.min(srcStartMs, srcEndMs));
  const clampedEnd = Math.max(clampedStart, srcEndMs);

  const useHiRes = Boolean(hiRes && hiRes.numBins > 0);
  const numBins = useHiRes ? hiRes!.numBins : legacyPeaks.length;
  if (numBins === 0) {
    target.posPeak = 0;
    target.negPeak = 0;
    target.rms = 0;
    target.rawPeak = 0;
    return target;
  }

  const maxIdx = numBins - 1;
  let fStart = 0;
  let fEnd = 0;
  if (useHiRes) {
    const binMs = hiRes!.binMs;
    const totalMs = numBins * binMs;
    if (clampedStart >= totalMs || clampedEnd <= 0) {
      target.posPeak = 0;
      target.negPeak = 0;
      target.rms = 0;
      target.rawPeak = 0;
      return target;
    }
    fStart = Math.max(0, clampedStart / binMs);
    fEnd = Math.min(numBins, clampedEnd / binMs);
  } else {
    if (trackDurMs <= 0 || clampedStart >= trackDurMs || clampedEnd <= 0) {
      target.posPeak = 0;
      target.negPeak = 0;
      target.rms = 0;
      target.rawPeak = 0;
      return target;
    }
    fStart = Math.max(0, (clampedStart / trackDurMs) * numBins);
    fEnd = Math.min(numBins, (clampedEnd / trackDurMs) * numBins);
  }

  const spanBins = Math.max(0, fEnd - fStart);
  let rawPos = 0;
  let rawNeg = 0;
  let rawRms = 0;

  if (spanBins <= 1.3) {
    // 精细放大：以区间中心对齐 bin 中心 (idx + 0.5) 进行严格线性插值，并钳位到合法区间尾 bin 防止越界混入邻 bin
    const minAllowedIdx = Math.max(0, Math.min(maxIdx, Math.floor(fStart)));
    const maxAllowedIdx = Math.max(minAllowedIdx, Math.min(maxIdx, Math.ceil(fEnd) - 1));
    const center = Math.max(minAllowedIdx, Math.min(maxAllowedIdx, (fStart + fEnd) * 0.5 - 0.5));
    const i0 = Math.floor(center);
    const i1 = Math.min(maxAllowedIdx, i0 + 1);
    const frac = center - i0;
    if (useHiRes) {
      const t = hiRes!.triples;
      const b0 = i0 * 3;
      const b1 = i1 * 3;
      rawPos = (t[b0] * (1 - frac) + t[b1] * frac) * INV_U16_MAX;
      rawNeg = (t[b0 + 1] * (1 - frac) + t[b1 + 1] * frac) * INV_U16_MAX;
      rawRms = (t[b0 + 2] * (1 - frac) + t[b1 + 2] * frac) * INV_U16_MAX;
    } else {
      const v = (legacyPeaks[i0] || 0) * (1 - frac) + (legacyPeaks[i1] || 0) * frac;
      rawPos = v;
      rawNeg = v;
      rawRms = v * 0.62;
    }
  } else {
    const b0 = Math.max(0, Math.min(maxIdx, Math.floor(fStart)));
    const b1 = Math.max(b0, Math.min(maxIdx, Math.ceil(fEnd) - 1));
    const halfBins = spanBins * 0.5;
    let minPeak = Infinity;
    let sumRmsSq = 0;
    let cnt = 0;

    if (useHiRes) {
      const lodLevels = hiRes!.lodLevels;
      let selectedLod: WaveformLodLevel | undefined;
      if (halfBins > 5.5 && lodLevels && lodLevels.length > 0) {
        for (let l = lodLevels.length - 1; l >= 0; l--) {
          if (lodLevels[l].factor <= halfBins) {
            selectedLod = lodLevels[l];
            break;
          }
        }
      }

      if (selectedLod) {
        const t = selectedLod.triples;
        const l0 = Math.max(0, Math.min(selectedLod.numBins - 1, Math.floor(b0 / selectedLod.factor)));
        const l1 = Math.max(
          l0,
          Math.min(selectedLod.numBins - 1, Math.floor(b1 / selectedLod.factor))
        );
        for (let b = l0; b <= l1; b++) {
          const base = b * 3;
          const p = t[base] * INV_U16_MAX;
          const n = t[base + 1] * INV_U16_MAX;
          const r = t[base + 2] * INV_U16_MAX;
          if (p > rawPos) rawPos = p;
          if (n > rawNeg) rawNeg = n;
          sumRmsSq += r * r;
          cnt++;
        }
      } else {
        const t = hiRes!.triples;
        for (let b = b0; b <= b1; b++) {
          const base = b * 3;
          const p = t[base] * INV_U16_MAX;
          const n = t[base + 1] * INV_U16_MAX;
          const r = t[base + 2] * INV_U16_MAX;
          if (p > rawPos) rawPos = p;
          if (n > rawNeg) rawNeg = n;
          const binPk = p > n ? p : n;
          if (binPk < minPeak) minPeak = binPk;
          sumRmsSq += r * r;
          cnt++;
        }
      }
    } else {
      for (let b = b0; b <= b1; b++) {
        const v = Math.max(0, legacyPeaks[b] || 0);
        if (v > rawPos) rawPos = v;
        if (v > rawNeg) rawNeg = v;
        if (v < minPeak) minPeak = v;
        const r = v * 0.62;
        sumRmsSq += r * r;
        cnt++;
      }
    }

    rawRms = cnt > 0 ? Math.sqrt(sumRmsSq / cnt) : 0;

    const maxPeak = Math.max(rawPos, rawNeg);
    if (halfBins <= 5.5 && maxPeak > 1e-5 && Number.isFinite(minPeak)) {
      const valleyRatio = minPeak / maxPeak;
      if (valleyRatio < 0.25) {
        const weight = (0.25 - valleyRatio) / 0.25;
        const notchKeep = 0.34 + 0.66 * Math.min(1, (rawRms / maxPeak) * 1.15);
        const scale = 1 - weight + weight * notchKeep;
        rawPos *= scale;
        rawNeg *= scale;
      }
    }
  }

  const rawPeak = Math.max(rawPos, rawNeg);
  const posPeak = mapCalibratedAmplitude(
    rawPos,
    gainLinear,
    calibration.noiseFloorPeak,
    sharedRefCeiling
  );
  const negPeak = mapCalibratedAmplitude(
    rawNeg,
    gainLinear,
    calibration.noiseFloorPeak,
    sharedRefCeiling
  );
  const rmsMapped = mapCalibratedAmplitude(
    rawRms,
    gainLinear,
    calibration.noiseFloorRms,
    sharedRefCeiling
  );
  const rms = Math.min(rmsMapped, Math.max(posPeak, negPeak) * 0.92);

  target.posPeak = posPeak;
  target.negPeak = negPeak;
  target.rms = rms;
  target.rawPeak = rawPeak;
  return target;
}

export interface EditedIntervalWaveformSpan {
  editedStartSec: number;
  editedEndSec: number;
  sourceStartSec: number;
  sourceEndSec: number;
}

export interface EditedIntervalColdClipWindow {
  startSec: number;
  endSec: number;
  highlight: { sourceStartMs: number; sourceEndMs: number };
}

export interface SampleEditedIntervalWaveformParams {
  hiRes: HiResWaveformEnvelope | undefined;
  legacyPeaks: number[];
  trackDurMs: number;
  trackOffsetMs: number;
  colStartSec: number;
  colEndSec: number;
  playbackSpans: ReadonlyArray<EditedIntervalWaveformSpan>;
  coldOpenEnabled: boolean;
  coldOpenDurationSec: number;
  coldClipWindows: ReadonlyArray<EditedIntervalColdClipWindow>;
  introVoiceoverStartSec: number;
  introVoiceoverDurationSec: number;
  gainLinear: number;
  calibration: TrackAcousticCalibration;
  sharedRefCeiling: number;
  spanCursorRef?: { idx: number };
  out?: SampledBipolarPoint;
  scratch?: SampledBipolarPoint;
}

/**
 * Span-Clamped 区间波形采样：严格仅在保留的 playbackSpans 与片头金句窗口内采样，
 * 绝不向已删除音频区间越界读取，彻底消除剪辑接缝处的“幽灵波峰”。
 */
export function sampleEditedIntervalWaveform(
  params: SampleEditedIntervalWaveformParams
): SampledBipolarPoint {
  const {
    hiRes,
    legacyPeaks,
    trackDurMs,
    trackOffsetMs,
    colStartSec,
    colEndSec,
    playbackSpans,
    coldOpenEnabled,
    coldOpenDurationSec,
    coldClipWindows,
    introVoiceoverStartSec,
    introVoiceoverDurationSec,
    gainLinear,
    calibration,
    sharedRefCeiling,
    spanCursorRef,
  } = params;

  const target = params.out ?? { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
  target.posPeak = 0;
  target.negPeak = 0;
  target.rms = 0;
  target.rawPeak = 0;

  if (trackDurMs <= 0 || colEndSec <= colStartSec) {
    return target;
  }

  const subOut = params.scratch ?? { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
  let maxPos = 0;
  let maxNeg = 0;
  let maxRaw = 0;
  let sumRmsSqDur = 0;
  let totalMatchedDur = 0;

  // 1. 片头金句区间交集
  if (coldOpenEnabled && coldOpenDurationSec > 0 && colStartSec < coldOpenDurationSec) {
    const coldColEnd = Math.min(colEndSec, coldOpenDurationSec);
    for (let i = 0; i < coldClipWindows.length; i++) {
      const w = coldClipWindows[i];
      if (w.endSec <= colStartSec || w.startSec >= coldColEnd) continue;
      const subS = Math.max(colStartSec, w.startSec);
      const subE = Math.min(coldColEnd, w.endSec);
      if (subE <= subS) continue;
      const srcStartMs = w.highlight.sourceStartMs + (subS - w.startSec) * 1000 - trackOffsetMs;
      const srcEndMs = w.highlight.sourceStartMs + (subE - w.startSec) * 1000 - trackOffsetMs;
      if (srcEndMs <= 0 || srcStartMs >= trackDurMs) continue;
      const pt = sampleCalibratedWaveformRangeMs(
        hiRes,
        legacyPeaks,
        srcStartMs,
        srcEndMs,
        trackDurMs,
        gainLinear,
        calibration,
        sharedRefCeiling,
        subOut
      );
      const dur = subE - subS;
      if (pt.posPeak > maxPos) maxPos = pt.posPeak;
      if (pt.negPeak > maxNeg) maxNeg = pt.negPeak;
      if (pt.rawPeak > maxRaw) maxRaw = pt.rawPeak;
      sumRmsSqDur += pt.rms * pt.rms * dur;
      totalMatchedDur += dur;
    }
  }

  // 2. 跳过固定片头口播静音窗口，在正片 playbackSpans 内聚合交集
  const voEndSec =
    introVoiceoverDurationSec > 0 ? introVoiceoverStartSec + introVoiceoverDurationSec : -1;
  const bodyMinSec = Math.max(
    coldOpenEnabled && coldOpenDurationSec > 0 ? coldOpenDurationSec : 0,
    voEndSec > 0 ? voEndSec : 0
  );

  if (colEndSec > bodyMinSec && playbackSpans.length > 0) {
    let idx = spanCursorRef ? spanCursorRef.idx : 0;
    if (idx >= playbackSpans.length) idx = Math.max(0, playbackSpans.length - 1);
    while (idx > 0 && playbackSpans[idx].editedStartSec > colStartSec) {
      idx--;
    }
    while (idx < playbackSpans.length && playbackSpans[idx].editedEndSec <= colStartSec) {
      idx++;
    }
    if (spanCursorRef) {
      spanCursorRef.idx = idx;
    }

    for (let i = idx; i < playbackSpans.length; i++) {
      const sp = playbackSpans[i];
      if (sp.editedStartSec >= colEndSec) break;
      if (sp.editedEndSec <= bodyMinSec) continue;
      const subS = Math.max(colStartSec, bodyMinSec, sp.editedStartSec);
      const subE = Math.min(colEndSec, sp.editedEndSec);
      if (subE <= subS) continue;
      const clampedSrcStartSec = Math.max(
        sp.sourceStartSec,
        Math.min(sp.sourceEndSec, sp.sourceStartSec + (subS - sp.editedStartSec))
      );
      const clampedSrcEndSec = Math.max(
        clampedSrcStartSec,
        Math.min(sp.sourceEndSec, sp.sourceStartSec + (subE - sp.editedStartSec))
      );
      const srcStartMs = clampedSrcStartSec * 1000 - trackOffsetMs;
      const srcEndMs = clampedSrcEndSec * 1000 - trackOffsetMs;
      if (srcEndMs <= 0 || srcStartMs >= trackDurMs) continue;
      const pt = sampleCalibratedWaveformRangeMs(
        hiRes,
        legacyPeaks,
        srcStartMs,
        srcEndMs,
        trackDurMs,
        gainLinear,
        calibration,
        sharedRefCeiling,
        subOut
      );
      const dur = subE - subS;
      if (pt.posPeak > maxPos) maxPos = pt.posPeak;
      if (pt.negPeak > maxNeg) maxNeg = pt.negPeak;
      if (pt.rawPeak > maxRaw) maxRaw = pt.rawPeak;
      sumRmsSqDur += pt.rms * pt.rms * dur;
      totalMatchedDur += dur;
    }
  }

  target.posPeak = maxPos;
  target.negPeak = maxNeg;
  target.rawPeak = maxRaw;
  target.rms = totalMatchedDur > 0 ? Math.sqrt(sumRmsSqDur / totalMatchedDur) : 0;
  return target;
}

const _seamTmpPos = new Float32Array(32);
const _seamTmpNeg = new Float32Array(32);
const _seamTmpRms = new Float32Array(32);

/**
 * 在剪辑接缝（cutSeams）对应的窄交叉淡化视觉窗口内，对包络幅值施加升余弦平滑核，
 * 消除放大检视切口时的锯齿断崖感，而不影响窗口外的任何原始采样点。
 */
export function applyWaveformSeamSmoothing(params: {
  sampleCount: number;
  posAmp: Float32Array;
  negAmp: Float32Array;
  rmsAmp: Float32Array;
  seamIndices: ReadonlyArray<number>;
  halfRadiusCols: number;
}): void {
  const { sampleCount, posAmp, negAmp, rmsAmp, seamIndices, halfRadiusCols } = params;
  if (sampleCount < 4 || seamIndices.length === 0) return;

  const r = Math.max(1, Math.min(8, Math.round(halfRadiusCols)));
  const kernelRadius = Math.max(1, Math.min(4, Math.ceil(r * 0.55)));

  for (let s = 0; s < seamIndices.length; s++) {
    const center = Math.round(seamIndices[s]);
    if (center < 0 || center >= sampleCount) continue;

    const winStart = Math.max(0, center - r);
    const winEnd = Math.min(sampleCount - 1, center + r);
    const copyStart = Math.max(0, winStart - kernelRadius);
    const copyEnd = Math.min(sampleCount - 1, winEnd + kernelRadius);
    const copyLen = copyEnd - copyStart + 1;
    if (copyLen > _seamTmpPos.length || copyLen < 3) continue;

    for (let i = 0; i < copyLen; i++) {
      _seamTmpPos[i] = posAmp[copyStart + i];
      _seamTmpNeg[i] = negAmp[copyStart + i];
      _seamTmpRms[i] = rmsAmp[copyStart + i];
    }

    for (let col = winStart; col <= winEnd; col++) {
      const distNorm = Math.abs(col - center) / Math.max(1, r);
      const blend = 0.5 * (1 + Math.cos(Math.PI * Math.min(1, distNorm)));
      if (blend <= 0.01) continue;

      let sumW = 0;
      let accPos = 0;
      let accNeg = 0;
      let accRms = 0;
      for (let d = -kernelRadius; d <= kernelRadius; d++) {
        const idx = col + d;
        if (idx < copyStart || idx > copyEnd) continue;
        const w = 0.5 * (1 + Math.cos((Math.PI * d) / (kernelRadius + 1)));
        const localIdx = idx - copyStart;
        sumW += w;
        accPos += _seamTmpPos[localIdx] * w;
        accNeg += _seamTmpNeg[localIdx] * w;
        accRms += _seamTmpRms[localIdx] * w;
      }
      if (sumW <= 1e-6) continue;

      const avgPos = accPos / sumW;
      const avgNeg = accNeg / sumW;
      const avgRms = accRms / sumW;
      const origLocal = col - copyStart;

      const nextPos = _seamTmpPos[origLocal] * (1 - blend) + avgPos * blend;
      const nextNeg = _seamTmpNeg[origLocal] * (1 - blend) + avgNeg * blend;
      const nextRms = Math.min(
        _seamTmpRms[origLocal] * (1 - blend) + avgRms * blend,
        Math.max(nextPos, nextNeg) * 0.92
      );
      posAmp[col] = nextPos;
      negAmp[col] = nextNeg;
      rmsAmp[col] = nextRms;
    }
  }
}
