import type { RecordingMode, SpeakerTrack } from '../types/podcast';
import { getCachedTrackHiResEnvelope } from './waveformEnvelopeLoader';

export type OverlapSpeechClassification = 'bleed_crosstalk' | 'distinct_speech';

export interface WaveformSimilarityResult {
  /** 0..1 综合波形相似度，越高越可能是同一声源串音 */
  similarity: number;
  /** 是否有足够有效的局部起伏包络样本做判断 */
  sufficientData: boolean;
  /** 分类结论：大音量串音 vs 不同发言 */
  classification: OverlapSpeechClassification;
  /** 次轨相对主轨的最大峰值比 (0..1) */
  amplitudeRatio: number;
  /** 主轨区间最大包络峰值 (0..1) */
  trackAMaxPeak: number;
  /** 次轨区间最大包络峰值 (0..1) */
  trackBMaxPeak: number;
  /** 主轨区间包络 RMS (0..1) */
  trackARms: number;
  /** 次轨区间包络 RMS (0..1) */
  trackBRms: number;
  /** 次轨相对主轨的 RMS 电平比 (0..1) */
  rmsRatio: number;
  /** 是否采样到了双轨有效包络向量 */
  hasEnvelopeData: boolean;
}

const MIN_EVAL_WINDOW_MS = 240;
const BLEED_SIMILARITY_THRESHOLD = 0.72;

export const PENDING_DECISION_MIN_SEC_PEAK = 0.24;
export const PENDING_DECISION_MIN_SEC_RMS = 0.09;
export const PENDING_DECISION_MIN_PEAK_RATIO = 0.55;
export const PENDING_DECISION_MIN_RMS_RATIO = 0.50;
export const PENDING_DECISION_HIGH_LEVEL_SEC_PEAK = 0.42;
export const PENDING_DECISION_HIGH_LEVEL_SEC_RMS = 0.16;
export const PENDING_DECISION_HIGH_LEVEL_MIN_RATIO = 0.38;

function sampleFromNormalizedBins(
  binValueAt: (idx: number) => number,
  numBins: number,
  durationMs: number,
  localStartMs: number,
  localEndMs: number,
  sampleCount: number
): number[] {
  const out = new Array<number>(sampleCount);
  const maxIdx = numBins - 1;
  const spanMs = Math.max(1, localEndMs - localStartMs);
  for (let i = 0; i < sampleCount; i++) {
    const t = sampleCount === 1 ? 0.5 : i / (sampleCount - 1);
    const ms = Math.max(0, Math.min(durationMs, localStartMs + t * spanMs));
    const exactIdx = Math.max(0, Math.min(maxIdx, (ms / durationMs) * maxIdx));
    const i0 = Math.floor(exactIdx);
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = exactIdx - i0;
    const v0 = binValueAt(i0);
    const v1 = binValueAt(i1);
    out[i] = v0 + (v1 - v0) * frac;
  }
  return out;
}

function sampleEnvelopeVector(
  track: SpeakerTrack | undefined,
  startMs: number,
  endMs: number,
  sampleCount: number,
  recordingMode: RecordingMode,
  preloadedHiRes?: ReturnType<typeof getCachedTrackHiResEnvelope>
): number[] | null {
  if (!track) return null;
  const offsetMs = recordingMode === 'same_room_sync' ? 0 : track.syncOffsetMs || 0;
  const localStartMs = startMs - offsetMs;
  const localEndMs = endMs - offsetMs;

  const hiRes = preloadedHiRes !== undefined ? preloadedHiRes : getCachedTrackHiResEnvelope(track);
  if (hiRes && hiRes.numBins >= 16 && hiRes.durationMs > 0) {
    return sampleFromNormalizedBins(
      (idx) => {
        const base = idx * 3;
        const pos = hiRes.triples[base] / 65535;
        const neg = hiRes.triples[base + 1] / 65535;
        const rms = hiRes.triples[base + 2] / 65535;
        return Math.max(rms, Math.max(pos, neg) * 0.75);
      },
      hiRes.numBins,
      hiRes.durationMs,
      localStartMs,
      localEndMs,
      sampleCount
    );
  }

  const durMs = track.durationMs ?? 0;
  if (durMs > 0 && track.peaks && track.peaks.length >= 16) {
    const peaks = track.peaks;
    return sampleFromNormalizedBins(
      (idx) => peaks[idx] ?? 0,
      peaks.length,
      durMs,
      localStartMs,
      localEndMs,
      sampleCount
    );
  }

  return null;
}

function computeStats(vec: number[]): { mean: number; rms: number; variance: number; maxPeak: number } {
  let sum = 0;
  let sumSq = 0;
  let maxPeak = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    sum += v;
    sumSq += v * v;
    if (v > maxPeak) maxPeak = v;
  }
  const mean = sum / vec.length;
  const rms = Math.sqrt(sumSq / vec.length);
  let sq = 0;
  for (let i = 0; i < vec.length; i++) {
    const d = vec[i] - mean;
    sq += d * d;
  }
  return {
    mean,
    rms,
    variance: sq / vec.length,
    maxPeak,
  };
}

function pearsonCorrWithLag(a: number[], b: number[], lag: number): number {
  const startA = Math.max(0, -lag);
  const startB = Math.max(0, lag);
  const len = Math.min(a.length - startA, b.length - startB);
  if (len < 6) return 0;

  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < len; i++) {
    sumA += a[startA + i];
    sumB += b[startB + i];
  }
  const meanA = sumA / len;
  const meanB = sumB / len;

  let dot = 0;
  let energyA = 0;
  let energyB = 0;
  for (let i = 0; i < len; i++) {
    const da = a[startA + i] - meanA;
    const db = b[startB + i] - meanB;
    dot += da * db;
    energyA += da * da;
    energyB += db * db;
  }
  if (energyA <= 1e-10 || energyB <= 1e-10) return 0;
  return dot / Math.sqrt(energyA * energyB);
}

function toFirstDiff(vec: number[]): number[] {
  const out = new Array<number>(Math.max(0, vec.length - 1));
  for (let i = 0; i < out.length; i++) {
    out[i] = vec[i + 1] - vec[i];
  }
  return out;
}

/**
 * 比较两条音轨在指定源码时间区间内的包络波形相似度，区分「大音量同源串音」与「不同发言人同时说话」。
 */
const MAX_SIMILARITY_CACHE_ENTRIES_PER_PAIR = 4096;
const similarityCacheBySources = new WeakMap<
  object,
  WeakMap<object, Map<string, WaveformSimilarityResult>>
>();

function getSimilarityPairCache(
  sourceA: object,
  sourceB: object
): Map<string, WaveformSimilarityResult> {
  let inner = similarityCacheBySources.get(sourceA);
  if (!inner) {
    inner = new WeakMap<object, Map<string, WaveformSimilarityResult>>();
    similarityCacheBySources.set(sourceA, inner);
  }
  let map = inner.get(sourceB);
  if (!map) {
    map = new Map<string, WaveformSimilarityResult>();
    inner.set(sourceB, map);
  } else if (map.size >= MAX_SIMILARITY_CACHE_ENTRIES_PER_PAIR) {
    map.clear();
  }
  return map;
}

export function computeTrackWaveformSimilarityInRange(
  trackA: SpeakerTrack | undefined,
  trackB: SpeakerTrack | undefined,
  startMs: number,
  endMs: number,
  recordingMode: RecordingMode
): WaveformSimilarityResult {
  const hiResA = trackA ? getCachedTrackHiResEnvelope(trackA) : undefined;
  const hiResB = trackB ? getCachedTrackHiResEnvelope(trackB) : undefined;
  const usableHiResA = hiResA && hiResA.numBins >= 16 && hiResA.durationMs > 0 ? hiResA : undefined;
  const usableHiResB = hiResB && hiResB.numBins >= 16 && hiResB.durationMs > 0 ? hiResB : undefined;
  const sourceRefA = usableHiResA ?? trackA?.peaks;
  const sourceRefB = usableHiResB ?? trackB?.peaks;

  let pairCache: Map<string, WaveformSimilarityResult> | null = null;
  let cacheKey = '';
  if (trackA && trackB && sourceRefA && sourceRefB) {
    const offsetA = recordingMode === 'same_room_sync' ? 0 : trackA.syncOffsetMs || 0;
    const offsetB = recordingMode === 'same_room_sync' ? 0 : trackB.syncOffsetMs || 0;
    cacheKey = `${recordingMode}|${offsetA}|${offsetB}|${trackA.durationMs ?? 0}|${trackB.durationMs ?? 0}|${Math.round(startMs)}|${Math.round(endMs)}`;
    pairCache = getSimilarityPairCache(sourceRefA, sourceRefB);
    const cached = pairCache.get(cacheKey);
    if (cached) return cached;
  }

  const rawSpanMs = Math.max(0, endMs - startMs);
  let evalStartMs = Math.max(0, startMs);
  let evalEndMs = Math.max(evalStartMs + 1, endMs);

  if (rawSpanMs < MIN_EVAL_WINDOW_MS) {
    const mid = (startMs + endMs) / 2;
    evalStartMs = Math.max(0, mid - MIN_EVAL_WINDOW_MS / 2);
    evalEndMs = evalStartMs + MIN_EVAL_WINDOW_MS;
  }

  const evalSpanMs = evalEndMs - evalStartMs;
  const sampleCount = Math.max(12, Math.min(48, Math.round(evalSpanMs / 16)));

  const vecA = sampleEnvelopeVector(
    trackA,
    evalStartMs,
    evalEndMs,
    sampleCount,
    recordingMode,
    usableHiResA ?? null
  );
  const vecB = sampleEnvelopeVector(
    trackB,
    evalStartMs,
    evalEndMs,
    sampleCount,
    recordingMode,
    usableHiResB ?? null
  );

  if (!vecA || !vecB) {
    const res: WaveformSimilarityResult = {
      similarity: 0,
      sufficientData: false,
      classification: 'distinct_speech',
      amplitudeRatio: 0,
      trackAMaxPeak: 0,
      trackBMaxPeak: 0,
      trackARms: 0,
      trackBRms: 0,
      rmsRatio: 0,
      hasEnvelopeData: false,
    };
    pairCache?.set(cacheKey, res);
    return res;
  }

  const statsA = computeStats(vecA);
  const statsB = computeStats(vecB);
  const maxPeak = Math.max(statsA.maxPeak, statsB.maxPeak);
  const amplitudeRatio =
    maxPeak > 1e-6 ? Math.min(statsA.maxPeak, statsB.maxPeak) / maxPeak : 0;
  const maxRms = Math.max(statsA.rms, statsB.rms);
  const rmsRatio = maxRms > 1e-6 ? Math.min(statsA.rms, statsB.rms) / maxRms : 0;

  if (
    statsA.variance < 1e-6 ||
    statsB.variance < 1e-6 ||
    statsA.maxPeak < 0.02 ||
    statsB.maxPeak < 0.02
  ) {
    const res: WaveformSimilarityResult = {
      similarity: 0,
      sufficientData: false,
      classification: 'distinct_speech',
      amplitudeRatio,
      trackAMaxPeak: statsA.maxPeak,
      trackBMaxPeak: statsB.maxPeak,
      trackARms: statsA.rms,
      trackBRms: statsB.rms,
      rmsRatio,
      hasEnvelopeData: true,
    };
    pairCache?.set(cacheKey, res);
    return res;
  }

  const diffA = toFirstDiff(vecA);
  const diffB = toFirstDiff(vecB);

  let bestPearson = -1;
  let bestDiffCorr = -1;
  for (const lag of [-1, 0, 1]) {
    const p = pearsonCorrWithLag(vecA, vecB, lag);
    if (p > bestPearson) bestPearson = p;
    const d = pearsonCorrWithLag(diffA, diffB, lag);
    if (d > bestDiffCorr) bestDiffCorr = d;
  }

  const rawSim = Math.max(bestPearson, 0.6 * bestPearson + 0.4 * bestDiffCorr);
  const similarity = Math.max(0, Math.min(1, Number(rawSim.toFixed(4))));

  const res: WaveformSimilarityResult = {
    similarity,
    sufficientData: true,
    classification:
      similarity >= BLEED_SIMILARITY_THRESHOLD ? 'bleed_crosstalk' : 'distinct_speech',
    amplitudeRatio,
    trackAMaxPeak: statsA.maxPeak,
    trackBMaxPeak: statsB.maxPeak,
    trackARms: statsA.rms,
    trackBRms: statsB.rms,
    rmsRatio,
    hasEnvelopeData: true,
  };
  pairCache?.set(cacheKey, res);
  return res;
}

/**
 * 严格判定次轨是否具有足够高的有效电平（并计入极高电平的洪亮人声），
 * 只有满足该门槛的不同发言才值得进入 pending_decision，避免低电平串音/底噪误触发待决策。
 */
export function hasStrongSecondaryVocalLevel(params: {
  priPeak: number | null;
  secPeak: number | null;
  priRms?: number;
  secRms?: number;
  hasEnvelopeData: boolean;
}): boolean {
  const { priPeak, secPeak, priRms = 0, secRms = 0, hasEnvelopeData } = params;
  if (!hasEnvelopeData && secPeak === null) {
    return true;
  }

  const effSecPeak = secPeak ?? 0;
  const effPriPeak = priPeak ?? 0;

  if (effSecPeak < PENDING_DECISION_MIN_SEC_PEAK) {
    return false;
  }
  if (hasEnvelopeData && secRms < PENDING_DECISION_MIN_SEC_RMS) {
    return false;
  }

  const isVeryLoudSecondary =
    effSecPeak >= PENDING_DECISION_HIGH_LEVEL_SEC_PEAK &&
    (!hasEnvelopeData || secRms >= PENDING_DECISION_HIGH_LEVEL_SEC_RMS);

  if (isVeryLoudSecondary) {
    const peakRatioOk =
      effPriPeak <= 1e-6 || effSecPeak >= effPriPeak * PENDING_DECISION_HIGH_LEVEL_MIN_RATIO;
    const rmsRatioOk = hasEnvelopeData && priRms > 1e-6 && secRms >= priRms * 0.35;
    return peakRatioOk || rmsRatioOk;
  }

  const peakRatioOk =
    effPriPeak <= 1e-6 || effSecPeak >= effPriPeak * PENDING_DECISION_MIN_PEAK_RATIO;
  const rmsRatioOk =
    hasEnvelopeData && priRms > 1e-6 && secRms >= priRms * PENDING_DECISION_MIN_RMS_RATIO;
  return peakRatioOk || rmsRatioOk;
}

/**
 * 实时播放点位串音相似度评估（以当前点为中心取 320ms 窗口）。
 */
export function computeRealtimePointBleedSimilarity(
  trackA: SpeakerTrack | undefined,
  trackB: SpeakerTrack | undefined,
  sourceMs: number,
  recordingMode: RecordingMode
): WaveformSimilarityResult {
  const startMs = Math.max(0, sourceMs - 160);
  const endMs = sourceMs + 160;
  return computeTrackWaveformSimilarityInRange(trackA, trackB, startMs, endMs, recordingMode);
}
