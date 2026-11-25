import { PodcastProjectState, SpeakerTrack } from '../types/podcast';
import { TimelineComputation } from './timelineEngine';
import {
  getCachedTrackHiResEnvelope,
  HiResWaveformEnvelope,
} from './waveformEnvelopeLoader';

const INV_U16_MAX = 1 / 65535;

function mapEditedRangeToSourceIntervalsSec(
  timeline: TimelineComputation,
  startSec: number,
  endSec: number
): Array<[number, number]> {
  const lo = Math.min(startSec, endSec);
  const hi = Math.max(startSec, endSec);
  if (!(hi > lo)) return [];

  const intervals: Array<[number, number]> = [];
  for (const span of timeline.playbackSpans) {
    if (span.editedEndSec <= lo) continue;
    if (span.editedStartSec >= hi) break;
    const overlapStart = Math.max(lo, span.editedStartSec);
    const overlapEnd = Math.min(hi, span.editedEndSec);
    if (overlapEnd <= overlapStart) continue;

    const srcStart = span.sourceStartSec + (overlapStart - span.editedStartSec);
    const srcEnd = span.sourceStartSec + (overlapEnd - span.editedStartSec);
    if (srcEnd > srcStart) {
      intervals.push([srcStart, srcEnd]);
    }
  }
  return intervals;
}

function computeTrackGainLinear(state: PodcastProjectState, track: SpeakerTrack): number {
  if (!state.loudnessAligned) return 1;
  const db = Math.max(-18, Math.min(24, track.autoGainDb || 0));
  return Math.pow(10, db / 20);
}

function hasOverlappingSpokenWordToken(
  timeline: TimelineComputation,
  loSec: number,
  hiSec: number,
  trackIds: Set<string>
): boolean {
  for (const m of timeline.mappedTokens) {
    if (m.token.deleted || m.token.type !== 'word' || m.token.trackMuted) continue;
    if (!trackIds.has(m.speakerId)) continue;
    const overlap = Math.min(hiSec, m.editedEndSec) - Math.max(loSec, m.editedStartSec);
    if (overlap >= 0.08) {
      return true;
    }
  }
  return false;
}

function isHiResIntervalSilent(
  env: HiResWaveformEnvelope,
  localStartMs: number,
  localEndMs: number,
  gainLinear: number,
  hasWordOverlap: boolean
): boolean {
  if (env.numBins <= 0 || env.binMs <= 0) return false;
  const startBin = Math.max(0, Math.floor(localStartMs / env.binMs));
  const endBin = Math.min(env.numBins - 1, Math.floor(localEndMs / env.binMs));
  if (endBin < startBin) return true;

  const calNoisePeak = env.noiseFloorPeak * gainLinear;
  const calNoiseRms = env.noiseFloorRms * gainLinear;
  const calP95Peak = env.p95Peak * gainLinear;

  const peakThreshold = Math.min(
    0.035,
    Math.max(0.012, calNoisePeak * 2.2, calP95Peak * 0.05)
  );
  const rmsThreshold = Math.min(
    0.015,
    Math.max(0.005, calNoiseRms * 2.2, calP95Peak * 0.025)
  );

  let maxPeak = 0;
  let sumRms = 0;
  let count = 0;
  const peaks: number[] = [];

  for (let b = startBin; b <= endBin; b += 1) {
    const base = b * 3;
    const pos = (env.triples[base] ?? 0) * INV_U16_MAX;
    const neg = (env.triples[base + 1] ?? 0) * INV_U16_MAX;
    const rms = (env.triples[base + 2] ?? 0) * INV_U16_MAX;
    const pk = Math.max(pos, neg) * gainLinear;
    if (pk > maxPeak) maxPeak = pk;
    sumRms += rms * gainLinear;
    count += 1;
    peaks.push(pk);
  }

  if (count === 0) return true;
  if (hasWordOverlap && maxPeak > Math.max(0.012, calNoisePeak * 1.6)) {
    return false;
  }
  if (maxPeak <= peakThreshold) return true;

  const avgRms = sumRms / count;
  peaks.sort((a, b) => a - b);
  const p90Idx = Math.max(0, Math.min(peaks.length - 1, Math.floor((peaks.length - 1) * 0.9)));
  const p90IntervalPeak = peaks[p90Idx];

  return (
    maxPeak <= peakThreshold * 1.6 &&
    avgRms <= rmsThreshold &&
    p90IntervalPeak <= peakThreshold
  );
}

function isLegacyPeaksIntervalSilent(
  track: SpeakerTrack,
  localStartMs: number,
  localEndMs: number,
  gainLinear: number,
  hasWordOverlap: boolean
): boolean | null {
  if (!track.peaks || track.peaks.length === 0) return null;
  const durMs = track.durationMs ?? 0;
  if (durMs <= 0) return null;

  const n = track.peaks.length;
  const startIdx = Math.max(0, Math.floor((localStartMs / durMs) * n));
  const endIdx = Math.min(n - 1, Math.floor((localEndMs / durMs) * n));
  if (endIdx < startIdx) return true;

  let maxPeak = 0;
  for (let i = startIdx; i <= endIdx; i += 1) {
    const v = Math.abs(track.peaks[i] ?? 0) * gainLinear;
    if (v > maxPeak) maxPeak = v;
  }
  if (hasWordOverlap && maxPeak > 0.015) {
    return false;
  }
  return maxPeak <= 0.03;
}

/**
 * 判断编辑时间线上的 [startSec, endSec] 区间在有效发言人音轨（或指定单轨）上是否均为低音量空白。
 */
export function isEditedRangeEffectivelySilent(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  startSec: number,
  endSec: number,
  getHiResEnvelope: (track: SpeakerTrack) => HiResWaveformEnvelope | null = getCachedTrackHiResEnvelope,
  options?: { targetTrackId?: string }
): boolean {
  const lo = Math.min(startSec, endSec);
  const hi = Math.max(startSec, endSec);
  const sourceIntervals = mapEditedRangeToSourceIntervalsSec(timeline, lo, hi);
  if (sourceIntervals.length === 0) return false;

  let activeTracks: SpeakerTrack[];
  if (options?.targetTrackId) {
    const target = state.tracks.find((tr) => tr.id === options.targetTrackId && !tr.isRef);
    activeTracks = target ? [target] : [];
  } else {
    const nonRefTracks = state.tracks.filter((tr) => !tr.isRef);
    const anySolo = nonRefTracks.some((tr) => tr.solo);
    activeTracks = nonRefTracks.filter((tr) => (anySolo ? tr.solo : !tr.muted));
  }
  if (activeTracks.length === 0) return false;

  const activeTrackIds = new Set(activeTracks.map((t) => t.id));
  const hasWordOverlap = hasOverlappingSpokenWordToken(timeline, lo, hi, activeTrackIds);

  let evaluatedTracks = 0;
  for (const tr of activeTracks) {
    const hiRes = getHiResEnvelope(tr);
    const hasLegacyPeaks = Boolean(tr.peaks && tr.peaks.length > 0 && (tr.durationMs ?? 0) > 0);
    if (!hiRes && !hasLegacyPeaks) {
      // 缺少波形包络与峰值数据时保守判定为非空白，避免误跳过
      return false;
    }
    evaluatedTracks += 1;
    const trackOffsetMs =
      state.recordingMode === 'same_room_sync' ? 0 : tr.syncOffsetMs || 0;
    const gainLinear = computeTrackGainLinear(state, tr);

    for (const [srcStartSec, srcEndSec] of sourceIntervals) {
      const localStartMs = srcStartSec * 1000 - trackOffsetMs;
      const localEndMs = srcEndSec * 1000 - trackOffsetMs;
      if (localEndMs <= 0) continue;

      if (hiRes) {
        if (!isHiResIntervalSilent(hiRes, localStartMs, localEndMs, gainLinear, hasWordOverlap)) {
          return false;
        }
      } else {
        const legacySilent = isLegacyPeaksIntervalSilent(
          tr,
          localStartMs,
          localEndMs,
          gainLinear,
          hasWordOverlap
        );
        if (legacySilent !== true) {
          return false;
        }
      }
    }
  }

  return evaluatedTracks > 0;
}

/**
 * 判断选中的字词/空白 token 集合是否全部为空白（纯 silence token 或音频音量极低）。
 */
export function areSelectedTokensEffectivelySilent(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  tokenIds: Set<string>,
  getHiResEnvelope: (track: SpeakerTrack) => HiResWaveformEnvelope | null = getCachedTrackHiResEnvelope
): boolean {
  if (tokenIds.size === 0) return false;
  const matched = timeline.mappedTokens.filter(
    (m) => !m.token.deleted && tokenIds.has(m.tokenId)
  );
  if (matched.length === 0) return false;

  if (matched.every((m) => m.token.type === 'silence')) {
    return true;
  }

  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = Number.NEGATIVE_INFINITY;
  for (const m of matched) {
    if (m.editedStartSec < minStart) minStart = m.editedStartSec;
    if (m.editedEndSec > maxEnd) maxEnd = m.editedEndSec;
  }
  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd) || maxEnd <= minStart) {
    return false;
  }

  return isEditedRangeEffectivelySilent(state, timeline, minStart, maxEnd, getHiResEnvelope);
}
