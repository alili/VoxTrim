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

function isHiResIntervalSilent(
  env: HiResWaveformEnvelope,
  localStartMs: number,
  localEndMs: number
): boolean {
  if (env.numBins <= 0 || env.binMs <= 0) return false;
  const startBin = Math.max(0, Math.floor(localStartMs / env.binMs));
  const endBin = Math.min(env.numBins - 1, Math.floor(localEndMs / env.binMs));
  if (endBin < startBin) return true;

  const peakThreshold = Math.min(
    0.06,
    Math.max(0.025, env.noiseFloorPeak * 2.5, env.p95Peak * 0.08)
  );
  const rmsThreshold = Math.min(
    0.03,
    Math.max(0.012, env.noiseFloorRms * 2.5, env.p95Peak * 0.04)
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
    const pk = Math.max(pos, neg);
    if (pk > maxPeak) maxPeak = pk;
    sumRms += rms;
    count += 1;
    peaks.push(pk);
  }

  if (count === 0) return true;
  if (maxPeak <= peakThreshold) return true;

  const avgRms = sumRms / count;
  peaks.sort((a, b) => a - b);
  const p95Idx = Math.max(0, Math.min(peaks.length - 1, Math.floor((peaks.length - 1) * 0.95)));
  const p95IntervalPeak = peaks[p95Idx];

  return avgRms <= rmsThreshold && p95IntervalPeak <= peakThreshold * 1.2;
}

function isLegacyPeaksIntervalSilent(
  track: SpeakerTrack,
  localStartMs: number,
  localEndMs: number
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
    const v = Math.abs(track.peaks[i] ?? 0);
    if (v > maxPeak) maxPeak = v;
  }
  return maxPeak <= 0.045;
}

/**
 * 判断编辑时间线上的 [startSec, endSec] 区间在所有有效发言人音轨上是否均为低音量空白。
 */
export function isEditedRangeEffectivelySilent(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  startSec: number,
  endSec: number,
  getHiResEnvelope: (track: SpeakerTrack) => HiResWaveformEnvelope | null = getCachedTrackHiResEnvelope
): boolean {
  const sourceIntervals = mapEditedRangeToSourceIntervalsSec(timeline, startSec, endSec);
  if (sourceIntervals.length === 0) return false;

  const nonRefTracks = state.tracks.filter((tr) => !tr.isRef);
  const anySolo = nonRefTracks.some((tr) => tr.solo);
  const activeTracks = nonRefTracks.filter((tr) => (anySolo ? tr.solo : !tr.muted));
  if (activeTracks.length === 0) return false;

  let evaluatedTracks = 0;
  for (const tr of activeTracks) {
    const hiRes = getHiResEnvelope(tr);
    const hasLegacyPeaks = Boolean(tr.peaks && tr.peaks.length > 0 && (tr.durationMs ?? 0) > 0);
    if (!hiRes && !hasLegacyPeaks) {
      // 缺少波形包络与峰值数据时保守判定为非空白，避免误跳过
      return false;
    }
    evaluatedTracks += 1;
    const offsetMs = tr.syncOffsetMs || 0;

    for (const [srcStartSec, srcEndSec] of sourceIntervals) {
      const localStartMs = srcStartSec * 1000 + offsetMs;
      const localEndMs = srcEndSec * 1000 + offsetMs;
      if (localEndMs <= 0) continue;

      if (hiRes) {
        if (!isHiResIntervalSilent(hiRes, localStartMs, localEndMs)) {
          return false;
        }
      } else {
        const legacySilent = isLegacyPeaksIntervalSilent(tr, localStartMs, localEndMs);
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
