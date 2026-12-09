import { invoke } from '@tauri-apps/api/core';
import { ensureNativeAudioServerPort, isTauriRuntime } from './tauriBridge';
import {
  buildAudioMixEndpoints,
  extractFilePathFromPodAudioUrl,
  normalizePlayableAudioUrl,
} from '../data/emptyProject';
import {
  AuxAudioSlot,
  BleepRange,
  HighlightClip,
  HighlightMuteInterval,
  PodcastProjectState,
  RecordingMode,
  SpeakerTrack,
  TrackMuteRange,
} from '../types/podcast';
import {
  buildBgmVoiceWindows,
  computeIntroBgmDuckMultiplier,
  IntroBgmVoiceWindow,
  MappedTokenTimeline,
  OverlapTimelineRegion,
  PlaybackSpan,
  resolveColdOpenClipWindows,
  resolveEffectiveHighlightGapSec,
  TimelineComputation,
} from './timelineEngine';
import {
  buildAcousticProfileMap,
  sampleNormalizedVocalActivity,
  TrackAcousticProfile,
} from './waveformAligner';
import { timeStretchAudioBufferWsola } from './wsolaTimeStretch';
import { clampTrackAutoGainDb } from './trackLoudness';
import { computeRealtimePointBleedSimilarity } from './waveformSimilarity';

export function buildEqualPowerFadeCurve(
  fromGain: number,
  toGain: number,
  direction: 'in' | 'out',
  steps = 32
): Float32Array {
  const n = Math.max(4, Math.round(steps));
  const curve = new Float32Array(n);
  const safeFrom = Math.max(0.0001, fromGain);
  const safeTo = Math.max(0.0001, toGain);
  for (let i = 0; i < n; i++) {
    const p = i / (n - 1);
    const theta = p * Math.PI * 0.5;
    if (direction === 'out') {
      curve[i] = i === n - 1 ? 0.0001 : Math.max(0.0001, safeFrom * Math.cos(theta));
    } else {
      curve[i] = i === n - 1 ? safeTo : Math.max(0.0001, safeTo * Math.sin(theta));
    }
  }
  return curve;
}

function applyEqualPowerGainCurve(
  gainParam: AudioParam,
  curve: Float32Array,
  startTime: number,
  durationSec: number,
  fallbackTarget: number
): void {
  const safeDur = Math.max(0.004, durationSec);
  if (typeof gainParam.setValueCurveAtTime === 'function') {
    try {
      gainParam.setValueCurveAtTime(curve, startTime, safeDur);
      return;
    } catch {
      // Fallback if overlapping automation or mock AudioParam rejects curve
    }
  }
  gainParam.setValueAtTime(curve[0], startTime);
  gainParam.linearRampToValueAtTime(Math.max(0.0001, fallbackTarget), startTime + safeDur);
}

/**
 * Computes a relative linear gain in (0, 0.94] for previewing multi-track audio via HTMLAudioElement.
 * Because HTMLAudioElement.volume cannot exceed 1.0, tracks are normalized relative to the
 * highest positive autoGainDb among all playable tracks so quieter and louder speakers align
 * accurately during editing without clipping.
 */
export function computePreviewTrackLoudnessScale(
  trackAutoGainDb: number,
  allPlayableAutoGainDbs: number[],
  loudnessAligned: boolean
): number {
  if (!loudnessAligned) return 0.92;
  const clampedSelf = Math.min(18, Math.max(-12, trackAutoGainDb || 0));
  const maxPositiveGainDb = allPlayableAutoGainDbs.reduce(
    (maxDb, db) => Math.max(maxDb, Math.min(18, Math.max(-12, db || 0))),
    0
  );
  const relativeDb = clampedSelf - maxPositiveGainDb;
  const linear = Math.pow(10, relativeDb / 20);
  return Math.max(0.05, Math.min(1.0, 0.94 * linear));
}

export interface PreviewVocalTrackGainInput {
  track: Pick<SpeakerTrack, 'id' | 'autoGainDb' | 'muted' | 'solo'>;
  playableAutoGainDbs: number[];
  playableTrackCount: number;
  loudnessAligned: boolean;
  hasBakedProxyGain: boolean;
  anySolo: boolean;
  autoSoloMode: PodcastProjectState['autoSoloMode'];
  duckAttenuationDb: number;
  recordingMode?: RecordingMode;
  dominantSpeakerId: string | null | undefined;
  trackRecentlyOrSoonSpeaking: boolean;
  activeOverlap?: OverlapTimelineRegion;
  isBleeped?: boolean;
  inHighlightTrackMute?: boolean;
  inExplicitMuteRange?: boolean;
  isTokenTrackMuted?: boolean;
}

/**
 * 统一计算片头金句与主轨道的人声预览增益：
 * 保持响度对齐缩放、自动避让衰减底线、同室防回声压制、单轨静音与重合区规则完全一致。
 */
export function computePreviewVocalTrackGain(
  input: PreviewVocalTrackGainInput
): number {
  const {
    track,
    playableAutoGainDbs,
    playableTrackCount,
    loudnessAligned,
    hasBakedProxyGain,
    anySolo,
    autoSoloMode,
    duckAttenuationDb,
    recordingMode,
    dominantSpeakerId,
    trackRecentlyOrSoonSpeaking,
    activeOverlap,
    isBleeped = false,
    inHighlightTrackMute = false,
    inExplicitMuteRange = false,
    isTokenTrackMuted = false,
  } = input;

  if (track.muted || (anySolo && !track.solo)) return 0.0;
  if (isBleeped || inHighlightTrackMute || inExplicitMuteRange || isTokenTrackMuted) {
    return 0.0;
  }
  if (activeOverlap?.muted) return 0.0;

  let gain = hasBakedProxyGain
    ? 0.94
    : computePreviewTrackLoudnessScale(
        track.autoGainDb,
        playableAutoGainDbs,
        loudnessAligned
      );

  const allowOverlapPass = Boolean(
    activeOverlap &&
      !(
        autoSoloMode === 'hard_mute' &&
        activeOverlap.decisionStatus === 'auto_bleed_suppressed' &&
        !activeOverlap.keepFullVolume
      )
  );

  if (
    playableTrackCount > 1 &&
    autoSoloMode !== 'off' &&
    dominantSpeakerId &&
    dominantSpeakerId !== track.id &&
    (!trackRecentlyOrSoonSpeaking || !allowOverlapPass && Boolean(activeOverlap)) &&
    !allowOverlapPass
  ) {
    if (autoSoloMode === 'hard_mute') {
      gain *= 0.06;
    } else {
      const baseDuck = Math.max(
        0.02,
        Math.min(0.50, Math.pow(10, duckAttenuationDb / 20))
      );
      const silentTurnDuck =
        recordingMode === 'same_room_sync'
          ? Math.min(baseDuck, 0.04)
          : baseDuck;
      gain *= silentTurnDuck;
    }
  }

  return gain;
}

function isProxyStreamUrl(resolvedUrl: string | undefined): boolean {
  return Boolean(
    resolvedUrl &&
      (resolvedUrl.startsWith('/api/audio-stream') || resolvedUrl.startsWith('http://127.0.0.1:'))
  );
}

export function resolveProxyGainDb(
  track: Pick<SpeakerTrack, 'autoGainDb' | 'isRef'>,
  loudnessAligned: boolean
): number {
  if (!loudnessAligned || track.isRef) return 0;
  return clampTrackAutoGainDb(track.autoGainDb || 0);
}

function appendProxyParamIfEnabled(
  resolvedUrl: string | undefined,
  useProxy: boolean,
  gainDb = 0
): string | undefined {
  if (!resolvedUrl) return resolvedUrl;
  if (!useProxy && Math.abs(gainDb) < 0.05) return resolvedUrl;
  if (isProxyStreamUrl(resolvedUrl)) {
    let out = resolvedUrl;
    if (useProxy && !out.includes('proxy=')) {
      out = `${out}${out.includes('?') ? '&' : '?'}proxy=1`;
    }
    if (Math.abs(gainDb) >= 0.05 && !out.includes('gainDb=')) {
      const safeGain = clampTrackAutoGainDb(gainDb).toFixed(1);
      out = `${out}${out.includes('?') ? '&' : '?'}gainDb=${safeGain}`;
    }
    return out;
  }
  return resolvedUrl;
}

const SKIM_CHUNK_DURATION_SEC = 30;

function appendProxyChunkUrl(
  baseUrl: string | undefined,
  chunkIdx: number,
  gainDb = 0
): string | undefined {
  if (!baseUrl) return undefined;
  if (isProxyStreamUrl(baseUrl)) {
    const withProxy = appendProxyParamIfEnabled(baseUrl, true, gainDb)!;
    return `${withProxy}&chunk=${chunkIdx}`;
  }
  return baseUrl;
}

function hasServerBakedProxyGain(
  baseUrl: string | undefined,
  _useProxy: boolean,
  loudnessAligned: boolean
): boolean {
  return Boolean(loudnessAligned && isProxyStreamUrl(baseUrl));
}

function hashSpeakerPitch(speakerId: string): number {
  let h = 0;
  for (let i = 0; i < speakerId.length; i++) {
    h = (h * 31 + speakerId.charCodeAt(i)) | 0;
  }
  return 125 + (Math.abs(h) % 85);
}

export interface ResolvedPlayheadTarget {
  inColdOpen: boolean;
  inIntroOrGapSilence: boolean;
  spanIndex: number;
  sourceSec: number | null;
  activeSpeakerId: string | null;
  mutedSpeakerId: string | null;
  activeBlockId: string | null;
  activeTokenId: string | null;
  isSilenceToken: boolean;
  isLaughter: boolean;
  isTrackMuted: boolean;
  isMouthClickCleaned: boolean;
  isBleeped: boolean;
  activeHighlight?: HighlightClip | null;
}

interface ColdOpenTokenEntry {
  m: MappedTokenTimeline;
  startSec: number;
  endSec: number;
}

interface ColdOpenSpeakerIndex {
  entries: ColdOpenTokenEntry[];
  maxEndPrefix: number[];
}

const coldOpenSpeakerIndexCache = new WeakMap<
  TimelineComputation,
  Map<string, ColdOpenSpeakerIndex>
>();

function getColdOpenSpeakerIndex(
  timeline: TimelineComputation
): Map<string, ColdOpenSpeakerIndex> {
  const cached = coldOpenSpeakerIndexCache.get(timeline);
  if (cached) return cached;

  const grouped = new Map<string, ColdOpenTokenEntry[]>();
  for (const m of timeline.mappedTokens) {
    if (m.token.deleted) continue;
    const startSec = m.effectiveSourceStartSec;
    const endSec = Math.max(
      startSec,
      startSec + Math.max(0, m.editedEndSec - m.editedStartSec),
      m.token.sourceEndMs / 1000
    );
    let list = grouped.get(m.speakerId);
    if (!list) {
      list = [];
      grouped.set(m.speakerId, list);
    }
    list.push({ m, startSec, endSec });
  }

  const indexMap = new Map<string, ColdOpenSpeakerIndex>();
  grouped.forEach((entries, spId) => {
    let sorted = true;
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].startSec < entries[i - 1].startSec) {
        sorted = false;
        break;
      }
    }
    if (!sorted) {
      entries.sort((a, b) => a.startSec - b.startSec);
    }
    const maxEndPrefix = new Array<number>(entries.length);
    let runMax = -Infinity;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].endSec > runMax) runMax = entries[i].endSec;
      maxEndPrefix[i] = runMax;
    }
    indexMap.set(spId, { entries, maxEndPrefix });
  });

  coldOpenSpeakerIndexCache.set(timeline, indexMap);
  return indexMap;
}

const bleepSourceRangesCache = new WeakMap<
  TimelineComputation,
  { bleepRangesRef: BleepRange[] | undefined; ranges: Array<{ startSec: number; endSec: number }> }
>();

function getMergedBleepSourceRanges(
  state: PodcastProjectState,
  timeline: TimelineComputation
): Array<{ startSec: number; endSec: number }> {
  const cached = bleepSourceRangesCache.get(timeline);
  if (cached && cached.bleepRangesRef === state.bleepRanges) return cached.ranges;

  const tokenRaw: Array<{ startSec: number; endSec: number }> = [];
  for (const m of timeline.mappedTokens) {
    if (m.token.deleted || !m.token.bleeped) continue;
    const startSec = m.token.sourceStartMs / 1000;
    const rawEndSec = m.token.sourceEndMs / 1000;
    const endSec = m.token.subwordTrimmed
      ? Math.min(rawEndSec, startSec + Math.max(0, m.token.durationSec))
      : rawEndSec;
    if (endSec > startSec) {
      tokenRaw.push({ startSec, endSec });
    }
  }
  tokenRaw.sort((a, b) => a.startSec - b.startSec);

  const tokenMerged: Array<{ startSec: number; endSec: number }> = [];
  for (const r of tokenRaw) {
    const prev = tokenMerged[tokenMerged.length - 1];
    if (!prev || r.startSec > prev.endSec + 0.12) {
      tokenMerged.push({ ...r });
    } else {
      prev.endSec = Math.max(prev.endSec, r.endSec);
    }
  }

  const exactRanges = (state.bleepRanges ?? [])
    .filter((r) => r.sourceEndMs > r.sourceStartMs)
    .map((r) => ({
      startSec: r.sourceStartMs / 1000,
      endSec: r.sourceEndMs / 1000,
    }));

  const combined = [...tokenMerged, ...exactRanges].sort((a, b) => a.startSec - b.startSec);
  const merged: Array<{ startSec: number; endSec: number }> = [];
  for (const r of combined) {
    const prev = merged[merged.length - 1];
    if (!prev || r.startSec > prev.endSec + 0.015) {
      merged.push({ ...r });
    } else {
      prev.endSec = Math.max(prev.endSec, r.endSec);
    }
  }
  bleepSourceRangesCache.set(timeline, { bleepRangesRef: state.bleepRanges, ranges: merged });
  return merged;
}

function isSourceSecInBleepRanges(
  ranges: Array<{ startSec: number; endSec: number }>,
  srcSec: number
): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const r = ranges[mid];
    if (srcSec < r.startSec) {
      hi = mid - 1;
    } else if (srcSec > r.endSec) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function findBodyPlaybackSpan(
  spans: PlaybackSpan[],
  playheadSec: number
): { span: PlaybackSpan; arrayIdx: number } | null {
  if (!spans || spans.length === 0) return null;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const sp = spans[mid];
    if (playheadSec < sp.editedStartSec - 0.0005) {
      hi = mid - 1;
    } else if (playheadSec > sp.editedEndSec + 0.002) {
      lo = mid + 1;
    } else {
      // If sitting right on a splice boundary between two spans, prefer the forward span
      if (
        mid + 1 < spans.length &&
        playheadSec >= sp.editedEndSec - 0.0005 &&
        playheadSec >= spans[mid + 1].editedStartSec - 0.0005
      ) {
        return { span: spans[mid + 1], arrayIdx: mid + 1 };
      }
      return { span: sp, arrayIdx: mid };
    }
  }
  if (playheadSec <= spans[0].editedStartSec) {
    return { span: spans[0], arrayIdx: 0 };
  }
  const lastIdx = spans.length - 1;
  return { span: spans[lastIdx], arrayIdx: lastIdx };
}

/**
 * Maps an edited timeline playhead position (in seconds) back to source audio timestamp (in seconds)
 * using continuous PlaybackSpans + O(log N) binary search over tokens.
 * Guarantees 100% linear, monotonic sourceSec without boundary dropouts or spanIndex flicker!
 */
export function resolveEditedPlayheadToSource(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  playheadSec: number
): ResolvedPlayheadTarget {
  const bleepRanges = getMergedBleepSourceRanges(state, timeline);
  // 1. Check Cold Open region [0 .. coldOpenDurationSec]
  if (
    state.coldOpenEnabled &&
    state.highlights.length > 0 &&
    playheadSec < timeline.coldOpenDurationSec
  ) {
    const gapSec = resolveEffectiveHighlightGapSec(state);
    const clipWindows = resolveColdOpenClipWindows(state.highlights, gapSec);
    const firstClipStart = clipWindows.length > 0 ? Math.min(2.0, clipWindows[0].startSec) : 2.0;
    if (playheadSec < firstClipStart) {
      return {
        inColdOpen: true,
        inIntroOrGapSilence: true,
        spanIndex: -100,
        sourceSec: null,
        activeSpeakerId: null,
        mutedSpeakerId: null,
        activeBlockId: null,
        activeTokenId: null,
        isSilenceToken: true,
        isLaughter: false,
        isTrackMuted: false,
        isMouthClickCleaned: false,
        isBleeped: false,
      };
    }
    for (let hlIdx = 0; hlIdx < clipWindows.length; hlIdx++) {
      const { highlight: hl, startSec: clipStart, endSec: end } = clipWindows[hlIdx];
      if (playheadSec >= clipStart && playheadSec <= end) {
        const offsetInClip = playheadSec - clipStart;
        const srcSec = hl.sourceStartMs / 1000 + offsetInClip;
        const hlStartSec = hl.sourceStartMs / 1000;
        const hlEndSec = hl.sourceEndMs / 1000;
        let coldMatch: (typeof timeline.mappedTokens)[number] | null = null;
        let bestDist = Infinity;
        const speakerIndex = getColdOpenSpeakerIndex(timeline).get(hl.speakerId);
        if (speakerIndex && speakerIndex.entries.length > 0) {
          const { entries, maxEndPrefix } = speakerIndex;
          const minWindowSec = Math.min(hlStartSec - 0.25, srcSec - 0.05);
          const maxWindowSec = Math.max(hlEndSec + 0.25, srcSec + 0.05);

          let lo = 0;
          let hi = entries.length - 1;
          let startIdx = entries.length;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (maxEndPrefix[mid] >= minWindowSec) {
              startIdx = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }

          for (let i = startIdx; i < entries.length; i++) {
            const entry = entries[i];
            if (entry.startSec > maxWindowSec) break;
            const tokStartSec = entry.startSec;
            const tokEndSec = entry.endSec;
            if (srcSec >= tokStartSec - 0.05 && srcSec <= tokEndSec + 0.05) {
              coldMatch = entry.m;
              if (srcSec <= tokEndSec) break;
            } else if (tokEndSec >= hlStartSec - 0.25 && tokStartSec <= hlEndSec + 0.25) {
              const d = srcSec < tokStartSec ? tokStartSec - srcSec : srcSec - tokEndSec;
              if (d < bestDist) {
                bestDist = d;
                coldMatch = entry.m;
              }
            }
          }
        }
        const isExactColdTok = Boolean(
          coldMatch &&
            srcSec >= coldMatch.token.sourceStartMs / 1000 - 0.02 &&
            srcSec <= coldMatch.token.sourceEndMs / 1000 + 0.02
        );
        const coldTokMuted = Boolean(isExactColdTok && coldMatch?.token.trackMuted);
        return {
          inColdOpen: true,
          inIntroOrGapSilence: false,
          spanIndex: -(hlIdx + 1),
          sourceSec: srcSec,
          activeSpeakerId: hl.speakerId,
          mutedSpeakerId: coldTokMuted ? coldMatch!.speakerId : null,
          activeBlockId: coldMatch?.blockId ?? null,
          activeTokenId: coldMatch?.token.id ?? null,
          isSilenceToken: false,
          isLaughter: false,
          isTrackMuted: coldTokMuted,
          isMouthClickCleaned: Boolean(isExactColdTok && coldMatch?.token.mouthClickCleaned),
          isBleeped: Boolean(
            (isExactColdTok && coldMatch?.token.bleeped) ||
              isSourceSecInBleepRanges(bleepRanges, srcSec)
          ),
          activeHighlight: hl,
        };
      }
      const nextStart = hlIdx + 1 < clipWindows.length ? clipWindows[hlIdx + 1].startSec : end;
      if (playheadSec > end && playheadSec < nextStart) {
        return {
          inColdOpen: true,
          inIntroOrGapSilence: true,
          spanIndex: -101 - hlIdx,
          sourceSec: null,
          activeSpeakerId: null,
          mutedSpeakerId: null,
          activeBlockId: null,
          activeTokenId: null,
          isSilenceToken: true,
          isLaughter: false,
          isTrackMuted: false,
          isMouthClickCleaned: false,
          isBleeped: false,
          activeHighlight: hl,
        };
      }
    }
    return {
      inColdOpen: true,
      inIntroOrGapSilence: true,
      spanIndex: -199,
      sourceSec: null,
      activeSpeakerId: null,
      mutedSpeakerId: null,
      activeBlockId: null,
      activeTokenId: null,
      isSilenceToken: true,
      isLaughter: false,
      isTrackMuted: false,
      isMouthClickCleaned: false,
      isBleeped: false,
    };
  }

  // 1b. Check Fixed Intro Voiceover region
  const voStart = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
  const voEnd = voStart + timeline.introVoiceoverDurationSec;
  if (
    timeline.introVoiceoverDurationSec > 0 &&
    playheadSec >= voStart &&
    playheadSec < voEnd
  ) {
    return {
      inColdOpen: false,
      inIntroOrGapSilence: true,
      spanIndex: -200,
      sourceSec: null,
      activeSpeakerId: null,
      mutedSpeakerId: null,
      activeBlockId: null,
      activeTokenId: null,
      isSilenceToken: true,
      isLaughter: false,
      isTrackMuted: false,
      isMouthClickCleaned: false,
      isBleeped: false,
    };
  }

  // 1c. Check Intro BGM / Prefix Gap region
  if (playheadSec < (timeline.prefixDurationSec ?? 0)) {
    return {
      inColdOpen: false,
      inIntroOrGapSilence: true,
      spanIndex: -300,
      sourceSec: null,
      activeSpeakerId: null,
      mutedSpeakerId: null,
      activeBlockId: null,
      activeTokenId: null,
      isSilenceToken: true,
      isLaughter: false,
      isTrackMuted: false,
      isMouthClickCleaned: false,
      isBleeped: false,
    };
  }

  // 2. Body region: resolve continuous PlaybackSpan first so sourceSec & spanIndex NEVER flicker
  const spanHit = findBodyPlaybackSpan(timeline.playbackSpans, playheadSec);

  const arr = timeline.mappedTokens;
  let lo = 0;
  let hi = arr.length - 1;
  let matchedToken: (typeof arr)[number] | null = null;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = arr[mid];
    if (playheadSec < item.editedStartSec) {
      hi = mid - 1;
    } else if (playheadSec > item.editedEndSec + 0.002) {
      lo = mid + 1;
    } else {
      let left = mid;
      while (left > 0 && arr[left - 1].editedEndSec >= playheadSec - 0.004) {
        left--;
      }
      for (let k = left; k < arr.length && arr[k].editedStartSec <= playheadSec + 0.004; k++) {
        const m = arr[k];
        if (m.token.deleted) continue;
        if (playheadSec >= m.editedStartSec && playheadSec <= m.editedEndSec) {
          matchedToken = m;
          if (playheadSec < m.editedEndSec) break;
        } else if (
          !matchedToken &&
          playheadSec >= m.editedStartSec - 0.002 &&
          playheadSec <= m.editedEndSec + 0.004
        ) {
          matchedToken = m;
        }
      }
      break;
    }
  }

  if (matchedToken) {
    const offsetSec = Math.max(0, playheadSec - matchedToken.editedStartSec);
    const srcSec = matchedToken.effectiveSourceStartSec + offsetSec;
    const isSilence = matchedToken.token.type === 'silence';
    const isMuted = Boolean(matchedToken.token.trackMuted);
    return {
      inColdOpen: false,
      inIntroOrGapSilence: false,
      spanIndex: matchedToken.spanIndex,
      sourceSec: srcSec,
      activeSpeakerId: isSilence ? null : matchedToken.speakerId,
      mutedSpeakerId: isMuted ? matchedToken.speakerId : null,
      activeBlockId: matchedToken.blockId,
      activeTokenId: matchedToken.token.id,
      isSilenceToken: isSilence,
      isLaughter: matchedToken.token.type === 'laughter',
      isTrackMuted: isMuted,
      isMouthClickCleaned: Boolean(matchedToken.token.mouthClickCleaned),
      isBleeped: Boolean(
        matchedToken.token.bleeped || isSourceSecInBleepRanges(bleepRanges, srcSec)
      ),
    };
  }

  // Find nearest non-deleted transcript token around inter-word breath gaps so UI focus stays continuous
  let nearestToken: (typeof arr)[number] | null = null;
  if (arr.length > 0) {
    const isVisibleWord = (m: (typeof arr)[number]) =>
      !m.token.deleted && (m.token.type !== 'silence' || m.token.durationSec >= 0.55 || Boolean(m.token.mouthClickCleaned));
    let prevTok: (typeof arr)[number] | null = null;
    for (let i = Math.min(arr.length - 1, Math.max(0, hi)); i >= 0; i--) {
      if (isVisibleWord(arr[i])) {
        prevTok = arr[i];
        break;
      }
    }
    let nextTok: (typeof arr)[number] | null = null;
    for (let i = Math.max(0, Math.min(arr.length - 1, lo)); i < arr.length; i++) {
      if (isVisibleWord(arr[i])) {
        nextTok = arr[i];
        break;
      }
    }
    if (prevTok && nextTok) {
      const prevDist = Math.abs(playheadSec - prevTok.editedEndSec);
      const nextDist = Math.abs(nextTok.editedStartSec - playheadSec);
      nearestToken = prevDist <= nextDist ? prevTok : nextTok;
    } else {
      nearestToken = prevTok ?? nextTok;
    }
  }

  // Playhead is inside a preserved natural inter-word breath within `spanHit`
  if (spanHit) {
    const clampedInSpan = Math.max(
      spanHit.span.editedStartSec,
      Math.min(spanHit.span.editedEndSec, playheadSec)
    );
    const srcSec =
      spanHit.span.sourceStartSec + (clampedInSpan - spanHit.span.editedStartSec);
    return {
      inColdOpen: false,
      inIntroOrGapSilence: false,
      spanIndex: spanHit.span.spanIndex,
      sourceSec: srcSec,
      activeSpeakerId: null,
      mutedSpeakerId: null,
      activeBlockId: nearestToken?.blockId ?? null,
      activeTokenId: nearestToken?.token.id ?? null,
      isSilenceToken: false,
      isLaughter: false,
      isTrackMuted: false,
      isMouthClickCleaned: false,
      isBleeped: isSourceSecInBleepRanges(bleepRanges, srcSec),
    };
  }

  return {
    inColdOpen: false,
    inIntroOrGapSilence: false,
    spanIndex: 0,
    sourceSec: Math.max(
      0,
      playheadSec - (timeline.prefixDurationSec ?? (timeline.coldOpenDurationSec + timeline.introVoiceoverDurationSec))
    ),
    activeSpeakerId: null,
    mutedSpeakerId: null,
    activeBlockId: nearestToken?.blockId ?? null,
    activeTokenId: nearestToken?.token.id ?? null,
    isSilenceToken: false,
    isLaughter: false,
    isTrackMuted: false,
    isMouthClickCleaned: false,
    isBleeped: false,
  };
}

/**
 * 将编辑后时间轴游标解析为 UI 可见的高亮目标（`activeBlockId` 与 `activeTokenId`）。
 * 当游标恰好落在不渲染的短静音（< 0.55s 且未标为清理气口）内时，自动回落到时间上最接近的可见词，
 * 避免播放或拖拽经过短停顿时文字高亮闪烁或丢失。
 */
export function resolveUiPlaybackTarget(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  playheadSec: number,
  preResolved?: ResolvedPlayheadTarget | null
): { activeBlockId: string | null; activeTokenId: string | null } {
  const resolved = preResolved ?? resolveEditedPlayheadToSource(state, timeline, playheadSec);
  if (resolved.inColdOpen || resolved.inIntroOrGapSilence) {
    return { activeBlockId: null, activeTokenId: null };
  }

  const arr = timeline.mappedTokens;
  if (!resolved.isSilenceToken || !resolved.activeTokenId || arr.length === 0) {
    return {
      activeBlockId: resolved.activeBlockId,
      activeTokenId: resolved.activeTokenId,
    };
  }

  // 检查当前命中的静音 token 是否属于 UI 可见停顿（>= 0.55s 或 mouthClickCleaned）
  const isVisibleToken = (m: (typeof arr)[number]) =>
    !m.token.deleted &&
    (m.token.type !== 'silence' ||
      m.token.durationSec >= 0.55 ||
      Boolean(m.token.mouthClickCleaned));

  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].editedEndSec < playheadSec) {
      lo = mid + 1;
    } else if (arr[mid].editedStartSec > playheadSec) {
      hi = mid - 1;
    } else {
      lo = mid;
      hi = mid;
      break;
    }
  }

  for (let i = Math.max(0, lo - 2); i <= Math.min(arr.length - 1, lo + 2); i++) {
    if (arr[i].token.id === resolved.activeTokenId) {
      if (isVisibleToken(arr[i])) {
        return {
          activeBlockId: resolved.activeBlockId,
          activeTokenId: resolved.activeTokenId,
        };
      }
      break;
    }
  }

  let prevTok: (typeof arr)[number] | null = null;
  for (let i = Math.min(arr.length - 1, Math.max(0, lo)); i >= 0; i--) {
    if (isVisibleToken(arr[i])) {
      prevTok = arr[i];
      break;
    }
  }
  let nextTok: (typeof arr)[number] | null = null;
  for (let i = Math.max(0, Math.min(arr.length - 1, lo)); i < arr.length; i++) {
    if (isVisibleToken(arr[i])) {
      nextTok = arr[i];
      break;
    }
  }

  if (prevTok && nextTok) {
    const prevDist = Math.abs(playheadSec - prevTok.editedEndSec);
    const nextDist = Math.abs(nextTok.editedStartSec - playheadSec);
    const nearest = prevDist <= nextDist ? prevTok : nextTok;
    return { activeBlockId: nearest.blockId, activeTokenId: nearest.token.id };
  }
  const fallback = prevTok ?? nextTok;
  if (fallback) {
    return { activeBlockId: fallback.blockId, activeTokenId: fallback.token.id };
  }

  return {
    activeBlockId: resolved.activeBlockId,
    activeTokenId: resolved.activeTokenId,
  };
}

export interface PlaybackStartCalibrationResult {
  calibratedPlayheadSec: number;
  resolved: ResolvedPlayheadTarget;
  uiTarget: { activeBlockId: string | null; activeTokenId: string | null };
  adjusted: boolean;
  reason?: 'nan_or_negative' | 'past_end' | 'store_mismatch' | 'span_boundary';
}

/**
 * 每次点击播放前对游标位置、时间轴区间与文字高亮目标进行强一致性校对：
 * - 修复 NaN/越界游标并夹紧到合法区间或正文 PlaybackSpan 内；
 * - 检测调用方游标与全局 store 游标之间的偏差；
 * - 返回对齐后的游标位置、源码映射与 UI 高亮目标。
 */
export function calibratePlayheadForStart(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  rawPlayheadSec: number,
  storePlayheadSec?: number
): PlaybackStartCalibrationResult {
  const maxDur = Math.max(0, timeline.totalEditedDurationSec || 0);
  let adjusted = false;
  let reason: PlaybackStartCalibrationResult['reason'];

  let sec: number;
  if (Number.isFinite(rawPlayheadSec)) {
    sec = rawPlayheadSec;
  } else if (typeof storePlayheadSec === 'number' && Number.isFinite(storePlayheadSec)) {
    sec = storePlayheadSec;
    adjusted = true;
    reason = 'nan_or_negative';
  } else {
    sec = 0;
    adjusted = true;
    reason = 'nan_or_negative';
  }

  if (sec < 0) {
    sec = 0;
    adjusted = true;
    reason = 'nan_or_negative';
  } else if (sec > maxDur) {
    sec = maxDur;
    adjusted = true;
    reason = 'past_end';
  }

  const prefixSec =
    timeline.prefixDurationSec ??
    timeline.coldOpenDurationSec + timeline.introVoiceoverDurationSec;
  if (sec >= prefixSec && timeline.playbackSpans.length > 0) {
    const hit = findBodyPlaybackSpan(timeline.playbackSpans, sec);
    if (hit) {
      if (sec < hit.span.editedStartSec - 0.0005) {
        sec = hit.span.editedStartSec;
        adjusted = true;
        reason = 'span_boundary';
      } else if (sec > hit.span.editedEndSec + 0.0005) {
        sec = hit.span.editedEndSec;
        adjusted = true;
        reason = 'span_boundary';
      }
    }
  }

  if (
    !adjusted &&
    typeof storePlayheadSec === 'number' &&
    Number.isFinite(storePlayheadSec) &&
    Math.abs(storePlayheadSec - sec) > 0.002
  ) {
    adjusted = true;
    reason = 'store_mismatch';
  }

  const resolved = resolveEditedPlayheadToSource(state, timeline, sec);
  const uiTarget = resolveUiPlaybackTarget(state, timeline, sec, resolved);

  return {
    calibratedPlayheadSec: sec,
    resolved,
    uiTarget,
    adjusted,
    reason,
  };
}

function applyPitchPreservingPlaybackRate(el: HTMLAudioElement, rate: number): void {
  const safeRate = Math.max(0.5, Math.min(3.5, rate || 1.0));
  if (Math.abs(el.playbackRate - safeRate) > 0.008) {
    el.playbackRate = safeRate;
  }
  const anyEl = el as HTMLAudioElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
    mozPreservesPitch?: boolean;
  };
  if (anyEl.preservesPitch !== true) anyEl.preservesPitch = true;
  if (anyEl.webkitPreservesPitch !== true) anyEl.webkitPreservesPitch = true;
  if (anyEl.mozPreservesPitch !== true) anyEl.mozPreservesPitch = true;
}

const playableTracksCache = new WeakMap<SpeakerTrack[], SpeakerTrack[]>();

function selectPlayableTracks(state: PodcastProjectState): SpeakerTrack[] {
  const cached = playableTracksCache.get(state.tracks);
  if (cached) return cached;
  const result = state.tracks.some((t) => !t.isRef)
    ? state.tracks.filter((t) => !t.isRef)
    : state.tracks;
  playableTracksCache.set(state.tracks, result);
  return result;
}

const muteIndexCache = new WeakMap<
  TrackMuteRange[],
  Map<string, { starts: number[]; ends: number[]; maxEndPrefix: number[] }>
>();

function getMuteIndexMap(
  ranges: TrackMuteRange[]
): Map<string, { starts: number[]; ends: number[]; maxEndPrefix: number[] }> {
  const cached = muteIndexCache.get(ranges);
  if (cached) return cached;
  const grouped = new Map<string, TrackMuteRange[]>();
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    let list = grouped.get(r.trackId);
    if (!list) {
      list = [];
      grouped.set(r.trackId, list);
    }
    list.push(r);
  }
  const indexMap = new Map<
    string,
    { starts: number[]; ends: number[]; maxEndPrefix: number[] }
  >();
  grouped.forEach((list, tid) => {
    list.sort((a, b) => a.sourceStartMs - b.sourceStartMs);
    const n = list.length;
    const starts = new Array<number>(n);
    const ends = new Array<number>(n);
    const maxEndPrefix = new Array<number>(n);
    let runMax = -Infinity;
    for (let i = 0; i < n; i++) {
      starts[i] = list[i].sourceStartMs;
      ends[i] = list[i].sourceEndMs;
      if (ends[i] > runMax) runMax = ends[i];
      maxEndPrefix[i] = runMax;
    }
    indexMap.set(tid, { starts, ends, maxEndPrefix });
  });
  muteIndexCache.set(ranges, indexMap);
  return indexMap;
}

/**
 * Checks whether `ms` falls within any explicit TrackMuteRange for `trackId`
 * in O(log M) using a WeakMap-cached interval index.
 */
export function isSourceMsInTrackMuteRange(
  ranges: TrackMuteRange[] | undefined,
  trackId: string,
  ms: number
): boolean {
  if (!ranges || ranges.length === 0) return false;
  const bucket = getMuteIndexMap(ranges).get(trackId);
  if (!bucket || bucket.starts.length === 0) return false;
  const { starts, ends, maxEndPrefix } = bucket;
  let lo = 0;
  let hi = starts.length - 1;
  let startIdx = starts.length;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (maxEndPrefix[mid] >= ms - 1e-9) {
      startIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  for (let i = startIdx; i < starts.length; i++) {
    if (starts[i] > ms + 1e-9) break;
    if (ms >= starts[i] && ms <= ends[i]) return true;
  }
  return false;
}

const overlapIndexCache = new WeakMap<
  OverlapTimelineRegion[],
  Map<
    string,
    {
      entries: Array<{ region: OverlapTimelineRegion; origIdx: number }>;
      maxEndPrefix: number[];
    }
  >
>();

function getOverlapIndexMap(
  regions: OverlapTimelineRegion[]
): Map<
  string,
  {
    entries: Array<{ region: OverlapTimelineRegion; origIdx: number }>;
    maxEndPrefix: number[];
  }
> {
  const cached = overlapIndexCache.get(regions);
  if (cached) return cached;
  const grouped = new Map<
    string,
    Array<{ region: OverlapTimelineRegion; origIdx: number }>
  >();
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    let list = grouped.get(r.secondarySpeakerId);
    if (!list) {
      list = [];
      grouped.set(r.secondarySpeakerId, list);
    }
    list.push({ region: r, origIdx: i });
  }
  const indexMap = new Map<
    string,
    {
      entries: Array<{ region: OverlapTimelineRegion; origIdx: number }>;
      maxEndPrefix: number[];
    }
  >();
  grouped.forEach((entries, spId) => {
    entries.sort(
      (a, b) => a.region.editedStartSec - b.region.editedStartSec || a.origIdx - b.origIdx
    );
    const maxEndPrefix = new Array<number>(entries.length);
    let runMax = -Infinity;
    for (let i = 0; i < entries.length; i++) {
      const end = entries[i].region.editedEndSec;
      if (end > runMax) runMax = end;
      maxEndPrefix[i] = runMax;
    }
    indexMap.set(spId, { entries, maxEndPrefix });
  });
  overlapIndexCache.set(regions, indexMap);
  return indexMap;
}

/**
 * Finds the first OverlapTimelineRegion (in original array order) active for `trackId`
 * around `playheadSec` in O(log R) via a WeakMap-cached interval index.
 */
export function findActiveOverlapForTrack(
  regions: OverlapTimelineRegion[],
  trackId: string,
  playheadSec: number,
  lead = 0.04,
  tail = 0.08
): OverlapTimelineRegion | undefined {
  if (!regions || regions.length === 0) return undefined;
  const bucket = getOverlapIndexMap(regions).get(trackId);
  if (!bucket || bucket.entries.length === 0) return undefined;
  const { entries, maxEndPrefix } = bucket;

  let lo = 0;
  let hi = entries.length - 1;
  let startIdx = entries.length;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (maxEndPrefix[mid] >= playheadSec - tail - 1e-9) {
      startIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  let best: { region: OverlapTimelineRegion; origIdx: number } | undefined;
  for (let i = startIdx; i < entries.length; i++) {
    const item = entries[i];
    if (item.region.editedStartSec > playheadSec + lead + 1e-9) break;
    if (
      playheadSec >= item.region.editedStartSec - lead &&
      playheadSec <= item.region.editedEndSec + tail
    ) {
      if (!best || item.origIdx < best.origIdx) {
        best = item;
      }
    }
  }
  return best?.region;
}

/**
 * 按源码毫秒（而非正片 editedSec）查找指定音轨在重合区中的匹配项，
 * 用于片头金句等基于源码区间播放的场景。
 */
export function findActiveOverlapForTrackBySourceMs(
  regions: OverlapTimelineRegion[],
  trackId: string,
  sourceMs: number,
  leadMs = 40,
  tailMs = 80
): OverlapTimelineRegion | undefined {
  if (!regions || regions.length === 0) return undefined;
  const bucket = getOverlapIndexMap(regions).get(trackId);
  if (!bucket || bucket.entries.length === 0) return undefined;
  let best: { region: OverlapTimelineRegion; origIdx: number } | undefined;
  for (const item of bucket.entries) {
    if (
      sourceMs >= item.region.sourceStartMs - leadMs &&
      sourceMs <= item.region.sourceEndMs + tailMs
    ) {
      if (!best || item.origIdx < best.origIdx) {
        best = item;
      }
    }
  }
  return best?.region;
}

function pickPrimarySyncTrack(playableTracks: SpeakerTrack[]): SpeakerTrack | undefined {
  let best: SpeakerTrack | undefined;
  for (let i = 0; i < playableTracks.length; i++) {
    const t = playableTracks[i];
    if (!best) {
      best = t;
      continue;
    }
    const tMuted = t.muted ? 1 : 0;
    const bMuted = best.muted ? 1 : 0;
    if (
      tMuted < bMuted ||
      (tMuted === bMuted && Math.abs(t.syncOffsetMs || 0) < Math.abs(best.syncOffsetMs || 0))
    ) {
      best = t;
    }
  }
  return best;
}

interface ManagedAudioHolder {
  sourceKey: string;
  url: string;
  filePath?: string;
  fallbackFilePath?: string;
  label: string;
  audio: HTMLAudioElement;
  smoothedVolume: number;
  pendingSeekSec: number | null;
  lastSeekPerfMs: number;
  lastPlayRetryPerfMs: number;
  retriedSourcePath: boolean;
  retriedTranscode: boolean;
  failedFatal: boolean;
  gestureUnlocked?: boolean;
  isMainTrack?: boolean;
  pendingPlayAfterRebind?: boolean;
  retriedPortRefresh?: boolean;
}

interface LiveMixPayloadResult {
  mixHash: string;
  spec: {
    clientRev: number;
    recordingMode: string;
    loudnessAligned: boolean;
    autoSoloMode: string;
    duckAttenuationDb: number;
    deClickEnabled: boolean;
    deClickStrength: string;
    bgmDuckDb: number;
    highlightGapSec?: number;
    coldOpenEnabled: boolean;
    coldOpenDurationSec: number;
    introVoiceoverDurationSec: number;
    totalEditedDurationSec: number;
    tracks: Array<{
      id: string;
      filePath: string;
      syncOffsetMs: number;
      autoGainDb: number;
      muted: boolean;
      solo: boolean;
    }>;
    playbackSpans: Array<{
      editedStartSec: number;
      editedEndSec: number;
      sourceStartSec: number;
      sourceEndSec: number;
    }>;
    highlights: Array<{ speakerId: string; sourceStartMs: number; durationSec: number }>;
    introVoiceover: { filePath: string; durationSec: number; enabled: boolean } | null;
    introBgm: { filePath: string; durationSec: number; enabled: boolean } | null;
    outroBgm: { filePath: string; durationSec: number; enabled: boolean } | null;
    activeIntervals: Array<{ trackId: string; startMs: number; endMs: number }>;
    primaryIntervals: Array<{ trackId: string; startMs: number; endMs: number }>;
    laughterRanges: Array<{ startMs: number; endMs: number }>;
    trackMutes: Array<{ trackId: string; startMs: number; endMs: number }>;
    mouthClickRanges: Array<{ trackId: string; startMs: number; endMs: number }>;
    bleepRanges: Array<{ startMs: number; endMs: number }>;
  };
}

function fnv1aHashString(input: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export interface AudioOutputDeviceOption {
  id: string;
  name: string;
  isDefault: boolean;
  source: 'native' | 'web';
}

const PREFERRED_AUDIO_OUTPUT_KEY = 'podcraft_preferred_audio_output';

class AudioPreviewEngine {
  private ctx: AudioContext | null = null;
  private preferredSinkId: string = '';
  private preferredOutputName: string = '';
  private activeNodes: AudioNode[] = [];
  private trackElements: Map<string, ManagedAudioHolder> = new Map();
  private mixHolder: {
    audio: HTMLAudioElement;
    pendingSeekSec: number | null;
    pendingPlayAfterLoad: boolean;
    lastSeekPerfMs: number;
    rev: number;
    failed: boolean;
  } | null = null;
  private mixClientRev = 0;
  private activeMixHash = '';
  private inFlightMixHash = '';
  private readyMixRev = 0;
  private serverMixFailed = false;
  private lastKnownPlayheadSec = 0;
  private bgmPreviewAudio: HTMLAudioElement | null = null;
  private bgmPreviewSlot: AuxAudioSlot | null = null;
  private bgmTimelineElements: Record<'intro' | 'outro', ManagedAudioHolder | null> = {
    intro: null,
    outro: null,
  };
  private introVoiceoverTimelineEl: ManagedAudioHolder | null = null;
  private forceSeekPending = true;
  private wasPlaying = false;
  private playbackGeneration = 0;
  private mainElementSeekGen = 0;
  private elPlayTokenMap = new WeakMap<HTMLAudioElement, number>();
  private elPlayTokenSeq = 0;
  private playStartPerfMs = 0;
  private playStartConfirmed = false;
  private awaitingWebAudioResume = false;
  private awaitingWebAudioChunkDecode = false;
  private htmlAudioLockedSpanIndex: number | null = null;
  private trackStartBaselineSec: Map<string, number> = new Map();
  private trackStartTargetSec: Map<string, number> = new Map();
  private lastStartupRecalibratePerfMs = 0;
  private lastStallRecalibratePerfMs = 0;
  private startupTargetPlayheadSec = 0;
  private seekStallStartPerfMs = 0;
  private lastSpanIndex: number | null = null;
  private lastHeldSpeakerId: string | null = null;
  private speakerHoldUntilPerfMs: Map<string, number> = new Map();
  private cachedTracksRef: SpeakerTrack[] | null = null;
  private cachedAcousticProfiles: Map<string, TrackAcousticProfile> = new Map();
  private onPlaybackError: ((msg: string) => void) | null = null;
  private reportedErrorKeys: Set<string> = new Set();
  private deviceChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private ctxClockSampleCtx: AudioContext | null = null;
  private ctxClockLastTime = 0;
  private ctxClockLastAdvancePerfMs = 0;
  private audibleClockCtx: AudioContext | null = null;
  private audibleClockLastSec = 0;
  private nativeOutputLatencySec = 0;
  private nativeOutputLatencyFetchedPerfMs = 0;
  private nativeOutputLatencyInFlight: Promise<number> | null = null;
  private nativeOutputListenerBound = false;
  private webAudioStalledUntilPerfMs = 0;
  private suppressDeviceChangeUntilPerfMs = 0;
  private readonly handleDeviceChangeBound = () => {
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowPerf < this.suppressDeviceChangeUntilPerfMs) {
      return;
    }
    if (this.deviceChangeTimer) {
      clearTimeout(this.deviceChangeTimer);
    }
    this.deviceChangeTimer = setTimeout(() => {
      this.deviceChangeTimer = null;
      const fireNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (fireNow < this.suppressDeviceChangeUntilPerfMs) {
        return;
      }
      this.handleAudioDeviceChange();
    }, 220);
  };

  constructor() {
    if (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.addEventListener === 'function'
    ) {
      try {
        navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChangeBound);
      } catch {
        // Ignore environments that disallow mediaDevices listeners
      }
    }
  }

  private resolveLocalFilePath(rawUrl?: string, filePath?: string): string | undefined {
    if (filePath && filePath.trim().length > 0) return filePath;
    return extractFilePathFromPodAudioUrl(rawUrl);
  }

  private buildLiveMixPayload(
    state: PodcastProjectState,
    timeline: TimelineComputation
  ): LiveMixPayloadResult | null {
    const playable = selectPlayableTracks(state);
    if (playable.length === 0) return null;

    const mixTracks: LiveMixPayloadResult['spec']['tracks'] = [];
    for (const tr of playable) {
      const fp = this.resolveLocalFilePath(tr.audioUrl, tr.filePath);
      if (!fp) return null;
      mixTracks.push({
        id: tr.id,
        filePath: fp,
        syncOffsetMs: tr.syncOffsetMs || 0,
        autoGainDb: tr.autoGainDb || 0,
        muted: Boolean(tr.muted),
        solo: Boolean(tr.solo),
      });
    }

    const resolveAux = (aux?: PodcastProjectState['introVoiceover']) => {
      if (!aux || !aux.enabled) return null;
      const fp = this.resolveLocalFilePath(aux.audioUrl, aux.filePath);
      if (!fp) return null;
      return { filePath: fp, durationSec: aux.durationSec || 0, enabled: Boolean(aux.enabled) };
    };

    const rawActiveBySp = new Map<string, Array<{ startMs: number; endMs: number }>>();
    const rawPrimaryBySp = new Map<string, Array<{ startMs: number; endMs: number }>>();
    const pushRange = (
      map: Map<string, Array<{ startMs: number; endMs: number }>>,
      spId: string,
      startMs: number,
      endMs: number
    ) => {
      if (endMs <= startMs) return;
      let list = map.get(spId);
      if (!list) {
        list = [];
        map.set(spId, list);
      }
      list.push({ startMs, endMs });
    };

    const laughterRanges: Array<{ startMs: number; endMs: number }> = [];
    const trackMutes: Array<{ trackId: string; startMs: number; endMs: number }> = [];
    const mouthClickRanges: Array<{ trackId: string; startMs: number; endMs: number }> = [];
    const bleepRanges: Array<{ startMs: number; endMs: number }> = [];

    if (state.coldOpenEnabled) {
      for (const hl of state.highlights) {
        pushRange(rawPrimaryBySp, hl.speakerId, hl.sourceStartMs, hl.sourceEndMs);
      }
    }

    for (const tm of state.trackMuteRanges ?? []) {
      if (tm.sourceEndMs > tm.sourceStartMs) {
        trackMutes.push({
          trackId: tm.trackId,
          startMs: tm.sourceStartMs,
          endMs: tm.sourceEndMs,
        });
      }
    }
    for (const br of state.bleepRanges ?? []) {
      if (br.sourceEndMs > br.sourceStartMs) {
        bleepRanges.push({ startMs: br.sourceStartMs, endMs: br.sourceEndMs });
      }
    }

    for (const b of state.blocks) {
      if (b.overlapNote?.muted) {
        trackMutes.push({
          trackId: b.overlapNote.speakerId,
          startMs: b.overlapNote.sourceStartMs,
          endMs: b.overlapNote.sourceEndMs,
        });
      } else if (b.overlapNote) {
        pushRange(
          rawPrimaryBySp,
          b.speakerId,
          b.overlapNote.sourceStartMs,
          b.overlapNote.sourceEndMs
        );
        if (b.overlapNote.keepFullVolume) {
          pushRange(
            rawPrimaryBySp,
            b.overlapNote.speakerId,
            b.overlapNote.sourceStartMs,
            b.overlapNote.sourceEndMs
          );
        }
      }
      for (const tok of b.tokens) {
        if (tok.deleted) continue;
        if (tok.bleeped) {
          bleepRanges.push({ startMs: tok.sourceStartMs, endMs: tok.sourceEndMs });
        }
        if (tok.trackMuted) {
          if (tok.mouthClickCleaned) {
            mouthClickRanges.push({
              trackId: b.speakerId,
              startMs: tok.sourceStartMs,
              endMs: tok.sourceEndMs,
            });
          } else {
            trackMutes.push({
              trackId: b.speakerId,
              startMs: tok.sourceStartMs,
              endMs: tok.sourceEndMs,
            });
          }
          continue;
        }
        if (tok.type === 'laughter') {
          laughterRanges.push({ startMs: tok.sourceStartMs, endMs: tok.sourceEndMs });
        }
        if (tok.type === 'word' || tok.type === 'laughter') {
          pushRange(rawActiveBySp, b.speakerId, tok.sourceStartMs, tok.sourceEndMs);
          pushRange(rawPrimaryBySp, b.speakerId, tok.sourceStartMs, tok.sourceEndMs);
        }
      }
    }

    for (const ov of timeline.overlapRegions) {
      if (ov.muted) {
        trackMutes.push({
          trackId: ov.secondarySpeakerId,
          startMs: ov.sourceStartMs,
          endMs: ov.sourceEndMs,
        });
      } else if (ov.keepFullVolume) {
        pushRange(rawPrimaryBySp, ov.secondarySpeakerId, ov.sourceStartMs, ov.sourceEndMs);
      } else if (ov.decisionStatus === 'auto_bleed_suppressed') {
        pushRange(rawPrimaryBySp, ov.primarySpeakerId, ov.sourceStartMs, ov.sourceEndMs);
      } else {
        pushRange(rawPrimaryBySp, ov.primarySpeakerId, ov.sourceStartMs, ov.sourceEndMs);
      }
    }

    const collapseIntervals = (
      map: Map<string, Array<{ startMs: number; endMs: number }>>,
      mergeGapMs: number
    ): Array<{ trackId: string; startMs: number; endMs: number }> => {
      const out: Array<{ trackId: string; startMs: number; endMs: number }> = [];
      for (const [trackId, ranges] of map.entries()) {
        ranges.sort((a, b) => a.startMs - b.startMs);
        let curS = -1;
        let curE = -1;
        for (const r of ranges) {
          if (curS < 0) {
            curS = r.startMs;
            curE = r.endMs;
          } else if (r.startMs <= curE + mergeGapMs) {
            curE = Math.max(curE, r.endMs);
          } else {
            out.push({ trackId, startMs: curS, endMs: curE });
            curS = r.startMs;
            curE = r.endMs;
          }
        }
        if (curS >= 0) {
          out.push({ trackId, startMs: curS, endMs: curE });
        }
      }
      return out;
    };

    const activeIntervals = collapseIntervals(rawActiveBySp, 350);
    const primaryIntervals = collapseIntervals(rawPrimaryBySp, 220);

    const introVoiceover = resolveAux(state.introVoiceover);
    const introBgm = resolveAux(state.introBgm);
    const outroBgm = resolveAux(state.outroBgm);

    const spansCompact = timeline.playbackSpans.map((s) => ({
      editedStartSec: s.editedStartSec,
      editedEndSec: s.editedEndSec,
      sourceStartSec: s.sourceStartSec,
      sourceEndSec: s.sourceEndSec,
    }));
    const highlightsCompact = state.coldOpenEnabled
      ? state.highlights.map((h) => ({
          speakerId: h.speakerId,
          sourceStartMs: h.sourceStartMs,
          durationSec: h.durationSec,
        }))
      : [];

    const hashSig = fnv1aHashString(
      JSON.stringify([
        state.recordingMode,
        state.loudnessAligned,
        state.autoSoloMode,
        state.duckAttenuationDb,
        state.deClickEnabled !== false,
        state.deClickStrength,
        state.bgmDuckDb,
        state.coldOpenEnabled,
        timeline.coldOpenDurationSec,
        timeline.introVoiceoverDurationSec,
        timeline.totalEditedDurationSec,
        mixTracks,
        spansCompact,
        highlightsCompact,
        introVoiceover,
        introBgm,
        outroBgm,
        activeIntervals.length,
        primaryIntervals,
        laughterRanges.length,
        trackMutes,
        mouthClickRanges.length,
        bleepRanges,
      ])
    );

    return {
      mixHash: hashSig,
      spec: {
        clientRev: this.mixClientRev + 1,
        recordingMode: state.recordingMode || 'same_room_sync',
        loudnessAligned: state.loudnessAligned !== false,
        autoSoloMode: state.autoSoloMode || 'natural_ducking',
        duckAttenuationDb: state.duckAttenuationDb ?? -16,
        deClickEnabled: state.deClickEnabled !== false,
        deClickStrength: state.deClickStrength || 'medium',
        bgmDuckDb: state.bgmDuckDb ?? -18,
        highlightGapSec: resolveEffectiveHighlightGapSec(state),
        coldOpenEnabled: Boolean(state.coldOpenEnabled),
        coldOpenDurationSec: timeline.coldOpenDurationSec,
        introVoiceoverDurationSec: timeline.introVoiceoverDurationSec,
        totalEditedDurationSec: timeline.totalEditedDurationSec,
        tracks: mixTracks,
        playbackSpans: spansCompact,
        highlights: highlightsCompact,
        introVoiceover,
        introBgm,
        outroBgm,
        activeIntervals,
        primaryIntervals,
        laughterRanges,
        trackMutes,
        mouthClickRanges,
        bleepRanges,
      },
    };
  }

  /**
   * Starts an HTMLAudioElement guarded by `playbackGeneration` so any async `play()` Promise
   * resolving after `pauseMultiTrackPlayback()` immediately re-pauses the element.
   */
  private safePlayElement(
    el: HTMLAudioElement,
    gen: number,
    onError?: (err: unknown) => void,
    options?: { isMainTrackElement?: boolean }
  ): void {
    const isMainTrack = Boolean(options?.isMainTrackElement);
    if (gen !== this.playbackGeneration || !this.wasPlaying) return;
    if (isMainTrack && this.activeWebAudioMainTracks.size > 0) return;
    if (typeof el.getAttribute === 'function' && !el.getAttribute('src') && !el.src) return;
    const capturedMainGen = this.mainElementSeekGen;
    const myElToken = ++this.elPlayTokenSeq;
    this.elPlayTokenMap.set(el, myElToken);
    try {
      const p = el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          const noSrc = typeof el.getAttribute === 'function' && !el.getAttribute('src') && !el.src;
          const staleMain =
            isMainTrack &&
            (this.activeWebAudioMainTracks.size > 0 || capturedMainGen !== this.mainElementSeekGen);
          const mustAlwaysStop =
            !this.wasPlaying || noSrc || (isMainTrack && this.activeWebAudioMainTracks.size > 0);
          const supersededByNewPlay = this.elPlayTokenMap.get(el) !== myElToken;
          if (mustAlwaysStop || (!supersededByNewPlay && (gen !== this.playbackGeneration || staleMain))) {
            try {
              el.volume = 0;
              el.pause();
            } catch {
              // Ignore pause errors
            }
          }
        }).catch((err) => {
          onError?.(err);
        });
      }
    } catch (err) {
      onError?.(err);
    }
  }

  private ensureMixAudioHolder(): NonNullable<AudioPreviewEngine['mixHolder']> | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (this.mixHolder) return this.mixHolder;

    const el = new Audio();
    el.preload = 'auto';
    el.volume = 1.0;

    const holder: NonNullable<AudioPreviewEngine['mixHolder']> = {
      audio: el,
      pendingSeekSec: null,
      pendingPlayAfterLoad: false,
      lastSeekPerfMs: 0,
      rev: 0,
      failed: false,
    };

    el.addEventListener('loadedmetadata', () => {
      if (holder.pendingSeekSec !== null) {
        const target = holder.pendingSeekSec;
        holder.pendingSeekSec = null;
        try {
          const maxDur =
            el.duration && Number.isFinite(el.duration) ? Math.max(0, el.duration - 0.02) : target;
          el.currentTime = Math.max(0, Math.min(target, maxDur));
        } catch {
          // Ignore transient seek race
        }
      }
      if (holder.pendingPlayAfterLoad && this.wasPlaying && el.paused) {
        holder.pendingPlayAfterLoad = false;
        this.safePlayElement(el, this.playbackGeneration);
      }
    });

    el.addEventListener('error', () => {
      // Ignore spurious errors when src wasn't assigned yet (idle pre-warm)
      if (!el.getAttribute('src')) return;
      holder.failed = true;
      this.serverMixFailed = true;
    });

    this.mixHolder = holder;
    return holder;
  }

  public prepareLiveMix(_state: PodcastProjectState, _timeline: TimelineComputation): void {
    // 实时预览统一采用原生零延迟多轨 HTMLAudioElement 硬件流式播放：
    // 1. 避免后台动态 WAV 合成流在 macOS WKWebView / AVFoundation Range 跳转中引发缓冲断流或自动暂停；
    // 2. 避免脱离用户手势异步切换音频源导致 NotAllowedError；
    // 3. 避免大工程几万个 Token 在主线程序列化阻塞帧率。
  }

  private isReadyServerMixActive(_state: PodcastProjectState): boolean {
    return false;
  }

  private getAcousticProfiles(tracks: SpeakerTrack[]): Map<string, TrackAcousticProfile> {
    if (this.cachedTracksRef !== tracks) {
      this.cachedTracksRef = tracks;
      this.cachedAcousticProfiles = buildAcousticProfileMap(tracks);
    }
    return this.cachedAcousticProfiles;
  }

  private coldOpenClipElements = new Map<string, ManagedAudioHolder>();
  private lastAutoSoloEvalPerfMs = 0;
  private lastPllAdjustPerfMs = 0;
  private decodedAuxBuffers = new Map<string, AudioBuffer>();
  private decodedAuxGainCache = new Map<string, number>();
  private decodingAuxUrls = new Set<string>();
  private activeWebAudioAux = new Map<
    string,
    {
      url: string;
      source: AudioBufferSourceNode;
      gainNode: GainNode;
      startedCtxTime: number;
      startOffsetSec: number;
      playbackRate: number;
      loop: boolean;
      sliceStartSec: number;
      sliceEndSec: number;
    }
  >();

  private setDecodedBufferWithLru(url: string, audioBuf: AudioBuffer): void {
    this.decodedAuxBuffers.delete(url);
    this.decodedAuxBuffers.set(url, audioBuf);

    const MAX_CACHED_BUFFERS = 24;
    const MAX_CACHED_BYTES = 512 * 1024 * 1024;
    const estimateBytes = (b: AudioBuffer) => b.length * b.numberOfChannels * 4;

    let totalBytes = 0;
    for (const b of this.decodedAuxBuffers.values()) {
      totalBytes += estimateBytes(b);
    }

    const pinnedUrls = new Set<string>();
    for (const active of this.activeWebAudioMainTracks.values()) {
      pinnedUrls.add(active.chunkUrl);
    }
    for (const sched of this.scheduledNextSpanTracks.values()) {
      pinnedUrls.add(sched.chunkUrl);
    }

    while (
      this.decodedAuxBuffers.size > 1 &&
      (this.decodedAuxBuffers.size > MAX_CACHED_BUFFERS || totalBytes > MAX_CACHED_BYTES)
    ) {
      let evictKey: string | undefined;
      for (const k of this.decodedAuxBuffers.keys()) {
        if (k !== url && !pinnedUrls.has(k)) {
          evictKey = k;
          break;
        }
      }
      if (!evictKey) break;
      const oldestBuf = this.decodedAuxBuffers.get(evictKey);
      this.decodedAuxBuffers.delete(evictKey);
      if (oldestBuf) {
        totalBytes -= estimateBytes(oldestBuf);
      }
    }
  }

  private preloadDecodedUrl(resolvedUrl: string | undefined): void {
    if (!resolvedUrl) return;
    if (this.decodedAuxBuffers.has(resolvedUrl) || this.decodingAuxUrls.has(resolvedUrl)) return;
    const ctx = this.ensureContext();
    if (!ctx || typeof fetch === 'undefined') return;
    this.decodingAuxUrls.add(resolvedUrl);
    void fetch(resolvedUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((arr) => ctx.decodeAudioData(arr))
      .then((audioBuf) => {
        this.setDecodedBufferWithLru(resolvedUrl, audioBuf);
        if (
          this.wasPlaying &&
          this.ctx &&
          Math.abs(this.lastRequestedPlaybackRate - 1.0) > 0.015
        ) {
          this.scheduleStretchedChunkPrewarm(
            this.ctx,
            resolvedUrl,
            this.lastRequestedPlaybackRate
          );
        }
      })
      .catch(() => {
        // Fallback smoothly to HTMLAudioElement if decode fails
      })
      .finally(() => {
        this.decodingAuxUrls.delete(resolvedUrl);
      });
  }

  private preloadDecodedAuxBuffer(
    rawUrl: string | undefined,
    filePath: string | undefined,
    useProxy = false
  ): void {
    const baseUrl = normalizePlayableAudioUrl(rawUrl, filePath, false);
    const resolvedUrl = appendProxyParamIfEnabled(baseUrl, useProxy);
    this.preloadDecodedUrl(resolvedUrl);
  }

  public async getOrComputeAuxPeaks(
    rawUrl: string | undefined,
    filePath: string | undefined,
    numBins = 240
  ): Promise<number[] | null> {
    const resolvedUrl = normalizePlayableAudioUrl(rawUrl, filePath, false);
    if (!resolvedUrl) return null;
    let buffer = this.decodedAuxBuffers.get(resolvedUrl);
    if (!buffer) {
      const ctx = this.ensureContext();
      if (!ctx || typeof fetch === 'undefined') return null;
      try {
        const res = await fetch(resolvedUrl);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        buffer = await ctx.decodeAudioData(arr);
        this.setDecodedBufferWithLru(resolvedUrl, buffer);
      } catch {
        return null;
      }
    }
    if (!buffer || buffer.length === 0) return null;
    const bins = Math.max(16, Math.min(1024, Math.floor(numBins)));
    const totalLen = buffer.length;
    const chCount = Math.max(1, buffer.numberOfChannels);
    const channels: Float32Array[] = [];
    for (let ch = 0; ch < chCount; ch += 1) {
      channels.push(buffer.getChannelData(ch));
    }
    const rawPeaks = new Array<number>(bins).fill(0);
    let maxPeak = 0;
    for (let b = 0; b < bins; b += 1) {
      const i0 = Math.floor((b * totalLen) / bins);
      const i1 = Math.max(i0 + 1, Math.floor(((b + 1) * totalLen) / bins));
      const stride = Math.max(1, Math.floor((i1 - i0) / 32));
      let p = 0;
      for (let i = i0; i < i1; i += stride) {
        for (let ch = 0; ch < chCount; ch += 1) {
          const v = Math.abs(channels[ch][i] || 0);
          if (v > p) p = v;
        }
      }
      rawPeaks[b] = p;
      if (p > maxPeak) maxPeak = p;
    }
    const norm = maxPeak > 1e-4 ? maxPeak : 1;
    return rawPeaks.map((v) => Number(Math.min(1, v / norm).toFixed(4)));
  }

  private computeAuxLoudnessGain(
    rawUrl: string | undefined,
    filePath: string | undefined,
    targetLufs = -16.0,
    sliceStartSec?: number,
    sliceEndSec?: number
  ): number {
    const resolvedUrl = normalizePlayableAudioUrl(rawUrl, filePath, false);
    if (!resolvedUrl) return 1.0;
    const buffer = this.decodedAuxBuffers.get(resolvedUrl);
    if (!buffer || buffer.length === 0) return 1.0;

    const startS = Math.max(0, sliceStartSec ?? 0);
    const endS =
      typeof sliceEndSec === 'number' && sliceEndSec > startS + 0.05
        ? Math.min(buffer.duration, sliceEndSec)
        : buffer.duration;
    const cacheKey = `${resolvedUrl}|${targetLufs}|${startS.toFixed(2)}|${endS.toFixed(2)}`;
    const cached = this.decodedAuxGainCache.get(cacheKey);
    if (typeof cached === 'number') return cached;

    const sr = buffer.sampleRate || 48000;
    const i0 = Math.max(0, Math.floor(startS * sr));
    const i1 = Math.min(buffer.length, Math.max(i0 + 1, Math.floor(endS * sr)));
    const stride = Math.max(1, Math.floor((i1 - i0) / 16000));
    let sumSq = 0;
    let activeCount = 0;
    let peak = 0;
    const chCount = Math.max(1, buffer.numberOfChannels);
    for (let ch = 0; ch < chCount; ch += 1) {
      const data = buffer.getChannelData(ch);
      for (let i = i0; i < i1; i += stride) {
        const s = Math.abs(data[i]);
        if (s > peak) peak = s;
        if (s > 0.008) {
          sumSq += s * s;
          activeCount += 1;
        }
      }
    }
    if (activeCount < 8 || sumSq <= 1e-10) {
      this.decodedAuxGainCache.set(cacheKey, 1.0);
      return 1.0;
    }
    const rms = Math.sqrt(sumSq / activeCount);
    const estLufs = 20 * Math.log10(Math.max(1e-6, rms)) - 0.691;
    const deltaDb = Math.max(-10, Math.min(10, targetLufs - estLufs));
    let gain = Math.pow(10, deltaDb / 20);
    if (peak > 0.001) {
      gain = Math.min(gain, 0.89 / peak);
    }
    const clamped = Math.max(0.25, Math.min(3.16, Number(gain.toFixed(3))));
    this.decodedAuxGainCache.set(cacheKey, clamped);
    return clamped;
  }

  private stopWebAudioAux(slot: string): void {
    const active = this.activeWebAudioAux.get(slot);
    if (!active) return;
    this.activeWebAudioAux.delete(slot);
    try {
      active.source.stop();
    } catch {
      // Ignore already stopped source
    }
    try {
      active.source.disconnect();
      active.gainNode.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }

  private stopAllWebAudioBgm(): void {
    for (const key of Array.from(this.activeWebAudioAux.keys())) {
      if (key !== 'intro_vo') {
        this.stopWebAudioAux(key);
      }
    }
  }

  private syncWebAudioAux(
    slot: string,
    rawUrl: string | undefined,
    filePath: string | undefined,
    activeWindow: boolean,
    offsetSec: number,
    playbackRate: number,
    targetGain: number,
    loop: boolean,
    forceRestart: boolean,
    loopStartSec?: number,
    loopEndSec?: number
  ): boolean {
    if (!activeWindow) {
      this.stopWebAudioAux(slot);
      return false;
    }
    const resolvedUrl = normalizePlayableAudioUrl(rawUrl, filePath, false);
    if (!resolvedUrl) {
      this.stopWebAudioAux(slot);
      return false;
    }
    const buffer = this.decodedAuxBuffers.get(resolvedUrl);
    if (!buffer) {
      this.preloadDecodedAuxBuffer(rawUrl, filePath);
      return false;
    }
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state !== 'running') {
      void ctx.resume();
      return false;
    }
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!this.isWebAudioContextHealthy(ctx, nowPerf)) {
      this.stopWebAudioAux(slot);
      return false;
    }

    const dur = Math.max(0.05, buffer.duration);
    const hasCustomSlice =
      typeof loopStartSec === 'number' || typeof loopEndSec === 'number';
    const effStart = hasCustomSlice
      ? Math.max(0, Math.min(dur - 0.05, loopStartSec ?? 0))
      : 0;
    const effEnd = hasCustomSlice
      ? Math.max(effStart + 0.05, Math.min(dur, loopEndSec ?? dur))
      : dur;
    const hasCustomLoop = loop && hasCustomSlice && effEnd > effStart + 0.05;
    const effSpan = Math.max(0.05, effEnd - effStart);

    const desiredOffset = loop
      ? effStart + ((((offsetSec - effStart) % effSpan) + effSpan) % effSpan)
      : Math.max(effStart, offsetSec);
    if (!loop && desiredOffset >= effEnd - 0.02) {
      this.stopWebAudioAux(slot);
      return true;
    }

    const now = ctx.currentTime;
    const existing = this.activeWebAudioAux.get(slot);
    if (
      existing &&
      existing.url === resolvedUrl &&
      !forceRestart &&
      Math.abs(existing.sliceStartSec - effStart) <= 0.02 &&
      Math.abs(existing.sliceEndSec - effEnd) <= 0.02
    ) {
      const elapsed = Math.max(0, now - existing.startedCtxTime) * existing.playbackRate;
      const curPos = loop
        ? effStart + (((existing.startOffsetSec - effStart + elapsed) % effSpan + effSpan) % effSpan)
        : existing.startOffsetSec + elapsed;
      const drift = Math.abs(curPos - desiredOffset);
      const wrapDrift = loop ? Math.min(drift, effSpan - drift) : drift;
      if (wrapDrift <= 1.2) {
        if (Math.abs(existing.playbackRate - playbackRate) > 0.005) {
          existing.startOffsetSec = curPos;
          existing.startedCtxTime = now;
          existing.playbackRate = playbackRate;
          existing.source.playbackRate.setTargetAtTime(playbackRate, now, 0.02);
        }
        existing.gainNode.gain.setTargetAtTime(Math.max(0, Math.min(1, targetGain)), now, 0.045);
        return true;
      }
    }

    this.stopWebAudioAux(slot);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    if (hasCustomLoop) {
      source.loopStart = effStart;
      source.loopEnd = effEnd;
    }
    source.playbackRate.value = playbackRate;
    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(Math.max(0, Math.min(1, targetGain)), now);
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    if (loop) {
      source.start(0, desiredOffset);
    } else {
      source.start(0, desiredOffset, Math.max(0.02, effEnd - desiredOffset));
    }

    this.activeWebAudioAux.set(slot, {
      url: resolvedUrl,
      source,
      gainNode,
      startedCtxTime: now,
      startOffsetSec: desiredOffset,
      playbackRate,
      loop,
      sliceStartSec: effStart,
      sliceEndSec: effEnd,
    });
    return true;
  }

  private unlockContextOnGesture(ctx: AudioContext): void {
    try {
      const stateStr = ctx.state as string;
      if (stateStr === 'suspended' || stateStr === 'interrupted') {
        void ctx.resume();
      }
      const buf = ctx.createBuffer(1, 1, Math.max(8000, ctx.sampleRate || 22050));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore unlock failures
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.ctx && (this.ctx.state as string) === 'closed') {
      this.ctx = null;
    }
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        const created = new Ctx();
        created.addEventListener?.('statechange', () => {
          if (this.ctx !== created) return;
          const st = created.state as string;
          if ((st === 'suspended' || st === 'interrupted') && this.wasPlaying) {
            void created.resume().catch(() => {});
          } else if (st === 'closed') {
            this.ctx = null;
          }
        });
        this.ctx = created;
        this.ensureNativeOutputEventListener();
        void this.refreshNativeOutputLatency(false);
        if (this.preferredSinkId && !isTauriRuntime()) {
          const sinkCtx = created as AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
          if (typeof sinkCtx.setSinkId === 'function') {
            void sinkCtx.setSinkId(this.preferredSinkId).catch(() => {
              this.preferredSinkId = '';
              void sinkCtx.setSinkId?.('').catch(() => {});
            });
          }
        }
      }
    }
    if (this.ctx) {
      const st = this.ctx.state as string;
      if (st === 'suspended' || st === 'interrupted') {
        void this.ctx.resume().catch(() => {});
      }
    }
    return this.ctx;
  }

  private resetWebAudioClockMonitor(): void {
    this.ctxClockSampleCtx = null;
    this.ctxClockLastTime = 0;
    this.ctxClockLastAdvancePerfMs = 0;
    this.audibleClockCtx = null;
    this.audibleClockLastSec = 0;
  }

  private tripWebAudioStallFallback(nowPerf: number): void {
    this.webAudioStalledUntilPerfMs = nowPerf + 3000;
    this.stopSkim(true);
    this.stopWebAudioMainTracks(true);
    this.stopAllWebAudioBgm();
    this.stopWebAudioAux('intro_vo');
    this.stopContinuousBleepTone(true);
    this.resetWebAudioClockMonitor();
    if (this.ctx) {
      const oldCtx = this.ctx;
      this.ctx = null;
      try {
        void oldCtx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
    }
    this.forceSeekPending = true;
    this.awaitingWebAudioResume = false;
    this.awaitingWebAudioChunkDecode = false;
    this.htmlAudioLockedSpanIndex = null;
    this.playStartConfirmed = false;
    this.playStartPerfMs = nowPerf;
    this.lastStartupRecalibratePerfMs = nowPerf;
    this.lastStallRecalibratePerfMs = 0;
    this.seekStallStartPerfMs = 0;
    this.trackStartBaselineSec.clear();
    this.trackStartTargetSec.clear();
  }

  private isWebAudioContextHealthy(ctx: AudioContext | null, nowPerf: number): boolean {
    if (nowPerf < this.webAudioStalledUntilPerfMs || !ctx || ctx.state !== 'running') {
      return false;
    }
    if (this.ctxClockSampleCtx !== ctx) {
      this.ctxClockSampleCtx = ctx;
      this.ctxClockLastTime = ctx.currentTime;
      this.ctxClockLastAdvancePerfMs = nowPerf;
      return true;
    }
    if (ctx.currentTime > this.ctxClockLastTime + 0.002) {
      this.ctxClockLastTime = ctx.currentTime;
      this.ctxClockLastAdvancePerfMs = nowPerf;
      return true;
    }
    const stallThresholdMs =
      this.activeWebAudioMainTracks.size === 0 &&
      this.playStartPerfMs > 0 &&
      nowPerf >= this.playStartPerfMs &&
      nowPerf - this.playStartPerfMs < 750
        ? 650
        : 380;
    if (nowPerf - this.ctxClockLastAdvancePerfMs >= stallThresholdMs) {
      this.tripWebAudioStallFallback(nowPerf);
      return false;
    }
    return true;
  }

  private ensureNativeOutputEventListener(): void {
    if (this.nativeOutputListenerBound || !isTauriRuntime()) {
      return;
    }
    this.nativeOutputListenerBound = true;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ latencySec?: number }>('native-audio-output-device-changed', (ev) => {
          const rawLat = ev?.payload?.latencySec;
          const lat =
            typeof rawLat === 'number' && Number.isFinite(rawLat)
              ? Math.max(0, Math.min(0.8, rawLat))
              : undefined;
          const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (lat !== undefined) {
            this.nativeOutputLatencySec = lat;
            this.nativeOutputLatencyFetchedPerfMs = nowPerf;
          }
          if (nowPerf < this.suppressDeviceChangeUntilPerfMs) {
            return;
          }
          this.suppressDeviceChangeUntilPerfMs = nowPerf + 500;
          this.handleAudioDeviceChange(lat);
        })
      )
      .catch(() => {
        this.nativeOutputListenerBound = false;
      });
  }

  private rebindAudioElementForDeviceChange(
    el: HTMLAudioElement,
    holder?: ManagedAudioHolder | null,
    options?: { isMainTrack?: boolean; hadActiveWebAudioMain?: boolean; resumeSec?: number }
  ): void {
    const sinkEl = el as HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };
    if (typeof sinkEl.setSinkId === 'function') {
      const targetSink = isTauriRuntime() ? '' : this.preferredSinkId || '';
      void sinkEl.setSinkId(targetSink).catch(() => {
        if (!isTauriRuntime() && targetSink !== '') {
          this.preferredSinkId = '';
          void sinkEl.setSinkId?.('').catch(() => {});
        }
      });
    }

    if (holder) {
      holder.gestureUnlocked = false;
    }

    const hasSource = Boolean(el.getAttribute('src') || el.src);
    if (!hasSource || el.readyState === 0) {
      if (holder && this.wasPlaying && options?.isMainTrack) {
        holder.pendingPlayAfterRebind = true;
      }
      return;
    }

    const wasActive = !el.paused && !el.ended;
    const curTime =
      typeof options?.resumeSec === 'number' && Number.isFinite(options.resumeSec)
        ? Math.max(0, options.resumeSec)
        : Number.isFinite(el.currentTime)
          ? Math.max(0, el.currentTime)
          : 0;

    if (holder) {
      holder.pendingPlayAfterRebind =
        wasActive || Boolean(options?.isMainTrack && (this.wasPlaying || options?.hadActiveWebAudioMain));
      holder.pendingSeekSec = curTime;
      holder.lastPlayRetryPerfMs = 0;
      try {
        el.pause();
      } catch {
        // Ignore pause errors
      }
      try {
        el.load();
      } catch {
        // Ignore load errors
      }
      return;
    }

    // Standalone HTMLAudioElement (e.g. bgmPreviewAudio)
    try {
      el.pause();
    } catch {
      // Ignore pause errors
    }
    const onReloaded = () => {
      el.removeEventListener('loadedmetadata', onReloaded);
      try {
        const maxDur =
          el.duration && Number.isFinite(el.duration) ? Math.max(0, el.duration - 0.02) : curTime;
        el.currentTime = Math.max(0, Math.min(curTime, maxDur));
      } catch {
        // Ignore seek errors
      }
      if (wasActive) {
        void el.play().catch(() => {});
      }
    };
    el.addEventListener('loadedmetadata', onReloaded);
    try {
      el.load();
    } catch {
      el.removeEventListener('loadedmetadata', onReloaded);
    }
  }

  public handleAudioDeviceChange(knownLatencySec?: number): void {
    const hadActiveWebAudioMain = this.activeWebAudioMainTracks.size > 0;
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const webAudioResumeSecByTrackId = new Map<string, number>();
    if (hadActiveWebAudioMain && this.ctx) {
      const audibleNow = this.getAudibleCtxTime(this.ctx);
      for (const [trackId, entry] of this.activeWebAudioMainTracks.entries()) {
        if (entry.fadeOutLocked) continue;
        const inChunkSec = this.computeWebAudioEntryInChunkSec(entry, audibleNow);
        const absSec = Math.max(0, entry.chunkIdx * SKIM_CHUNK_DURATION_SEC + inChunkSec);
        webAudioResumeSecByTrackId.set(trackId, absSec);
      }
    }

    if (typeof knownLatencySec === 'number' && Number.isFinite(knownLatencySec)) {
      this.nativeOutputLatencySec = Math.max(0, Math.min(0.8, knownLatencySec));
      this.nativeOutputLatencyFetchedPerfMs = nowPerf;
    } else {
      this.nativeOutputLatencySec = 0;
      this.nativeOutputLatencyFetchedPerfMs = 0;
      void this.refreshNativeOutputLatency(true);
    }

    // 1. Tear down active WebAudio nodes & recreate AudioContext so OS audio unit binds to new output device
    this.stopSkim(true);
    this.stopWebAudioMainTracks(true);
    this.stopAllWebAudioBgm();
    this.stopWebAudioAux('intro_vo');
    this.stopContinuousBleepTone(true);
    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.activeNodes = [];
    this.stretchedChunkCache.clear();
    this.decodedAuxBuffers.clear();
    this.decodingAuxUrls.clear();
    this.resetWebAudioClockMonitor();
    this.webAudioStalledUntilPerfMs = 0;
    this.playStartConfirmed = false;
    this.awaitingWebAudioResume = false;
    this.awaitingWebAudioChunkDecode = false;
    this.htmlAudioLockedSpanIndex = null;
    this.playStartPerfMs = nowPerf;
    this.lastStartupRecalibratePerfMs = nowPerf;
    this.lastStallRecalibratePerfMs = 0;
    this.trackStartBaselineSec.clear();
    this.trackStartTargetSec.clear();

    if (this.ctx) {
      const oldCtx = this.ctx;
      this.ctx = null;
      try {
        void oldCtx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
    }

    // 2. Rebind native HTMLAudioElements to the new OS default output device
    for (const [trackId, holder] of this.trackElements.entries()) {
      this.rebindAudioElementForDeviceChange(holder.audio, holder, {
        isMainTrack: true,
        hadActiveWebAudioMain,
        resumeSec: webAudioResumeSecByTrackId.get(trackId),
      });
    }
    for (const clipHolder of this.coldOpenClipElements.values()) {
      this.rebindAudioElementForDeviceChange(clipHolder.audio, clipHolder);
    }
    for (const slot of ['intro', 'outro'] as const) {
      const b = this.bgmTimelineElements[slot];
      if (b) {
        this.rebindAudioElementForDeviceChange(b.audio, b);
      }
    }
    if (this.introVoiceoverTimelineEl) {
      this.rebindAudioElementForDeviceChange(
        this.introVoiceoverTimelineEl.audio,
        this.introVoiceoverTimelineEl
      );
    }
    if (this.mixHolder) {
      const el = this.mixHolder.audio;
      const sinkEl = el as HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };
      if (typeof sinkEl.setSinkId === 'function') {
        const targetSink = isTauriRuntime() ? '' : this.preferredSinkId || '';
        void sinkEl.setSinkId(targetSink).catch(() => {});
      }
      if (el.getAttribute('src') && el.readyState > 0) {
        const curTime = Number.isFinite(el.currentTime) ? Math.max(0, el.currentTime) : 0;
        this.mixHolder.pendingSeekSec = curTime;
        this.mixHolder.pendingPlayAfterLoad = this.wasPlaying;
        try {
          el.pause();
          el.load();
        } catch {
          // Ignore reload errors
        }
      }
    }
    if (this.bgmPreviewAudio) {
      this.rebindAudioElementForDeviceChange(this.bgmPreviewAudio, null);
    }

    // 3. Re-arm AudioContext & force next sync frame to re-sync playback smoothly if currently playing
    if (this.wasPlaying) {
      this.forceSeekPending = true;
      const nextCtx = this.ensureContext();
      if (nextCtx) {
        this.unlockContextOnGesture(nextCtx);
      }
    }
  }

  public refreshNativeOutputLatency(force = false): Promise<number> {
    if (!isTauriRuntime()) {
      return Promise.resolve(0);
    }
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      !force &&
      this.nativeOutputLatencyFetchedPerfMs > 0 &&
      nowPerf - this.nativeOutputLatencyFetchedPerfMs < 1200
    ) {
      return Promise.resolve(this.nativeOutputLatencySec);
    }
    if (this.nativeOutputLatencyInFlight) {
      return this.nativeOutputLatencyInFlight;
    }
    this.nativeOutputLatencyInFlight = Promise.resolve(
      invoke<{ latencySec?: number }>('native_audio_get_output_latency_sec')
    )
      .then((res) => {
        const raw = res && typeof res.latencySec === 'number' ? res.latencySec : 0;
        if (Number.isFinite(raw)) {
          this.nativeOutputLatencySec = Math.max(0, Math.min(0.8, raw));
        }
        this.nativeOutputLatencyFetchedPerfMs =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        return this.nativeOutputLatencySec;
      })
      .catch(() => this.nativeOutputLatencySec)
      .finally(() => {
        this.nativeOutputLatencyInFlight = null;
      });
    return this.nativeOutputLatencyInFlight;
  }

  public getPreferredOutputDevice(): { id: string; name: string } {
    if (!this.preferredSinkId && !this.preferredOutputName && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(PREFERRED_AUDIO_OUTPUT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { id?: string; name?: string };
          this.preferredSinkId = parsed.id || '';
          this.preferredOutputName = parsed.name || '';
        }
      } catch {
        // ignore
      }
    }
    return { id: this.preferredSinkId, name: this.preferredOutputName };
  }

  public async listAudioOutputDevices(): Promise<AudioOutputDeviceOption[]> {
    if (isTauriRuntime()) {
      try {
        const nativeList = await invoke<
          Array<{ name: string; channelCount: number; sampleRate: number; isDefault: boolean }>
        >('native_audio_list_output_devices');
        return (nativeList || []).map((d) => ({
          id: d.name,
          name: d.name,
          isDefault: Boolean(d.isDefault),
          source: 'native' as const,
        }));
      } catch {
        // fallback to web enumerateDevices below
      }
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({
          id: d.deviceId,
          name:
            d.label ||
            (d.deviceId === 'default' ? '系统默认输出设备' : `音频输出设备 ${idx + 1}`),
          isDefault: d.deviceId === 'default',
          source: 'web' as const,
        }));
    } catch {
      return [];
    }
  }

  public async setAudioOutputDevice(deviceId: string, deviceName?: string): Promise<void> {
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.suppressDeviceChangeUntilPerfMs = nowPerf + 1200;
    if (this.deviceChangeTimer) {
      clearTimeout(this.deviceChangeTimer);
      this.deviceChangeTimer = null;
    }

    this.preferredSinkId = deviceId;
    this.preferredOutputName = deviceName || '';
    if (typeof localStorage !== 'undefined') {
      try {
        if (deviceId || deviceName) {
          localStorage.setItem(
            PREFERRED_AUDIO_OUTPUT_KEY,
            JSON.stringify({ id: deviceId, name: deviceName || '' })
          );
        } else {
          localStorage.removeItem(PREFERRED_AUDIO_OUTPUT_KEY);
        }
      } catch {
        // ignore
      }
    }

    if (isTauriRuntime() && deviceName) {
      await invoke('native_audio_set_default_output_device', { deviceName });
      await new Promise((resolve) => setTimeout(resolve, 140));
      const postSwitchPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.suppressDeviceChangeUntilPerfMs = postSwitchPerf + 900;
    }

    this.handleAudioDeviceChange();
  }

  private emitPlaybackErrorOnce(key: string, message: string): void {
    if (this.reportedErrorKeys.has(key)) return;
    this.reportedErrorKeys.add(key);
    this.onPlaybackError?.(message);
  }

  /**
   * Pure native OS HTMLAudioElement (NO createMediaElementSource / NO crossOrigin).
   * Keeps CoreAudio / AVFoundation / Chromium hardware ring-buffer streaming 100% isolated
   * from main-thread JS renders, preventing WebKit pull-resampler underruns & skips!
   */
  private createManagedHolder(
    rawUrl: string | undefined,
    filePath: string | undefined,
    label: string,
    playbackRate: number,
    loop = false,
    fallbackFilePath?: string,
    isMainTrack = false
  ): ManagedAudioHolder | null {
    const resolvedUrl =
      normalizePlayableAudioUrl(rawUrl, filePath, false) ||
      (fallbackFilePath ? normalizePlayableAudioUrl(undefined, fallbackFilePath, false) : undefined);
    if (!resolvedUrl) return null;

    const sourceKey = `${rawUrl ?? ''}|${filePath ?? ''}|${fallbackFilePath ?? ''}`;
    const el = new Audio();
    el.preload = 'auto';
    el.loop = loop;
    applyPitchPreservingPlaybackRate(el, playbackRate);

    const holder: ManagedAudioHolder = {
      sourceKey,
      url: resolvedUrl,
      filePath,
      fallbackFilePath,
      label,
      audio: el,
      smoothedVolume: 0.9,
      pendingSeekSec: null,
      lastSeekPerfMs: 0,
      lastPlayRetryPerfMs: 0,
      retriedSourcePath: false,
      retriedTranscode: false,
      failedFatal: false,
      isMainTrack,
      pendingPlayAfterRebind: false,
      retriedPortRefresh: false,
    };

    el.addEventListener('loadedmetadata', () => {
      applyPitchPreservingPlaybackRate(el, this.lastRequestedPlaybackRate);
      if (holder.pendingSeekSec !== null) {
        const target = holder.pendingSeekSec;
        holder.pendingSeekSec = null;
        try {
          const maxDur =
            el.duration && Number.isFinite(el.duration) ? Math.max(0, el.duration - 0.02) : target;
          el.currentTime = Math.max(0, Math.min(target, maxDur));
        } catch {
          // Ignore transient seek race
        }
      }
      const shouldResumeAfterRebind = Boolean(holder.pendingPlayAfterRebind);
      holder.pendingPlayAfterRebind = false;
      if (
        this.wasPlaying &&
        el.paused &&
        !el.ended &&
        (!holder.isMainTrack || this.activeWebAudioMainTracks.size === 0) &&
        (shouldResumeAfterRebind || el.volume > 0.001)
      ) {
        this.safePlayElement(el, this.playbackGeneration, undefined, {
          isMainTrackElement: Boolean(holder.isMainTrack),
        });
      }
    });

    const runFallbackErrorChain = () => {
      // 1. 优先尝试回退到原始导入音频路径（防止 /tmp 会话归一化缓存被系统清理后工程无法播放）
      if (!holder.retriedSourcePath && fallbackFilePath && fallbackFilePath !== filePath) {
        const altSourceUrl = normalizePlayableAudioUrl(undefined, fallbackFilePath, false);
        if (altSourceUrl && altSourceUrl !== holder.url) {
          holder.retriedSourcePath = true;
          holder.filePath = fallbackFilePath;
          holder.url = altSourceUrl;
          el.src = altSourceUrl;
          el.load();
          if (this.wasPlaying && (!holder.isMainTrack || this.activeWebAudioMainTracks.size === 0)) {
            this.safePlayElement(el, this.playbackGeneration, undefined, {
              isMainTrackElement: Boolean(holder.isMainTrack),
            });
          }
          return;
        }
      }
      // 2. 尝试通过服务端 FFmpeg 实时转码为标准 48kHz WAV 流
      if (!holder.retriedTranscode) {
        const activePath = holder.filePath || fallbackFilePath || filePath;
        const fallbackWavUrl = normalizePlayableAudioUrl(rawUrl, activePath, true);
        if (fallbackWavUrl && fallbackWavUrl !== holder.url) {
          holder.retriedTranscode = true;
          holder.url = fallbackWavUrl;
          el.src = fallbackWavUrl;
          el.load();
          if (this.wasPlaying && (!holder.isMainTrack || this.activeWebAudioMainTracks.size === 0)) {
            this.safePlayElement(el, this.playbackGeneration, undefined, {
              isMainTrackElement: Boolean(holder.isMainTrack),
            });
          }
          return;
        }
      }
      holder.failedFatal = true;
      this.emitPlaybackErrorOnce(
        sourceKey,
        `⚠️ 音轨「${label}」音频流加载失败，请检查本地音频文件是否仍存在或重新导入音频`
      );
    };

    el.addEventListener('error', () => {
      if (
        isTauriRuntime() &&
        !holder.retriedPortRefresh &&
        holder.url.startsWith('http://127.0.0.1:')
      ) {
        holder.retriedPortRefresh = true;
        void ensureNativeAudioServerPort(true)
          .then((freshPort) => {
            if (holder.failedFatal) return;
            const refreshedUrl =
              freshPort > 0
                ? holder.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, `http://127.0.0.1:${freshPort}`)
                : holder.url;
            if (freshPort > 0 && refreshedUrl !== holder.url) {
              holder.url = refreshedUrl;
              el.src = refreshedUrl;
              el.load();
              if (this.wasPlaying && (!holder.isMainTrack || this.activeWebAudioMainTracks.size === 0)) {
                this.safePlayElement(el, this.playbackGeneration, undefined, {
                  isMainTrackElement: Boolean(holder.isMainTrack),
                });
              }
              return;
            }
            runFallbackErrorChain();
          })
          .catch(() => {
            runFallbackErrorChain();
          });
        return;
      }
      runFallbackErrorChain();
    });

    el.src = resolvedUrl;
    el.load();
    return holder;
  }

  private disposeHolder(holder: ManagedAudioHolder | null | undefined): void {
    if (!holder) return;
    holder.failedFatal = true;
    try {
      holder.audio.volume = 0;
      holder.audio.muted = true;
      holder.audio.pause();
      holder.audio.removeAttribute('src');
      holder.audio.load();
    } catch {
      // Ignore cleanup errors
    }
  }

  private applySlewedVolume(
    holder: ManagedAudioHolder,
    targetGain: number,
    immediate: boolean
  ): void {
    const clamped = Math.max(0, Math.min(1, targetGain));
    if (immediate) {
      holder.smoothedVolume = clamped;
    } else if (clamped >= holder.smoothedVolume) {
      // Fast smooth attack (~50ms) so speech onsets are never clipped
      holder.smoothedVolume += (clamped - holder.smoothedVolume) * 0.42;
      if (clamped - holder.smoothedVolume < 0.008) holder.smoothedVolume = clamped;
    } else {
      // Gentle natural release (~220ms) so Auto-Solo ducking never pumps or clicks
      holder.smoothedVolume += (clamped - holder.smoothedVolume) * 0.12;
      if (holder.smoothedVolume - clamped < 0.006) holder.smoothedVolume = clamped;
    }

    const nextVol = Math.max(0, Math.min(1, holder.smoothedVolume));
    if (
      Math.abs(holder.audio.volume - nextVol) > 0.004 ||
      (nextVol === 0 && holder.audio.volume !== 0)
    ) {
      holder.audio.volume = nextVol;
    }
  }

  /**
   * Seeks immediately on initial Play start, manual user scrub, or crossing an edit splice (`forceSeek === true`).
   * During continuous uncut playback (`forceSeek === false`), avoids touching `el.currentTime` unless a track
   * drifted beyond 0.38s, keeping OS CoreAudio / AVFoundation ring-buffers uninterrupted!
   */
  private seekHolderOnSpliceOnly(
    holder: ManagedAudioHolder,
    targetSec: number,
    forceSeek: boolean,
    maxContinuousDriftSec = 0.9,
    cooldownMs = 1000
  ): void {
    const clampedTarget = Math.max(0, targetSec);
    const el = holder.audio;
    if (el.readyState === 0) {
      holder.pendingSeekSec = clampedTarget;
      return;
    }

    const drift = Math.abs(el.currentTime - clampedTarget);
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (forceSeek || this.forceSeekPending) {
      const minForceDelta = this.forceSeekPending ? 0.015 : 0.025;
      if (drift > minForceDelta || el.ended) {
        holder.pendingSeekSec = null;
        holder.lastSeekPerfMs = nowPerf;
        try {
          const maxDur =
            el.duration && Number.isFinite(el.duration) && el.duration > 0
              ? Math.max(0, el.duration - 0.02)
              : clampedTarget;
          el.currentTime = Math.min(clampedTarget, maxDur);
        } catch {
          holder.pendingSeekSec = clampedTarget;
        }
      }
      return;
    }

    // Continuous uncut playback: keep primary clock smooth while tightly locking follower tracks (<65ms) to prevent echo
    if (el.seeking || nowPerf - holder.lastSeekPerfMs < cooldownMs) {
      return;
    }
    if (drift > maxContinuousDriftSec) {
      holder.pendingSeekSec = null;
      holder.lastSeekPerfMs = nowPerf;
      try {
        const maxDur =
          el.duration && Number.isFinite(el.duration) && el.duration > 0
            ? Math.max(0, el.duration - 0.02)
            : clampedTarget;
        el.currentTime = Math.min(clampedTarget, maxDur);
      } catch {
        holder.pendingSeekSec = clampedTarget;
      }
    }
  }

  /** Marks that the user manually scrubbed/jumped playhead so next sync seeks immediately */
  public requestSeek(): void {
    this.forceSeekPending = true;
    this.mainElementSeekGen += 1;
    this.clearScheduledNextSpanTracks(true);
    this.htmlAudioLockedSpanIndex = null;
    this.audibleClockLastSec = 0;
    this.playStartPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.wasPlaying) {
      this.playStartConfirmed = false;
      this.awaitingWebAudioResume = false;
      this.awaitingWebAudioChunkDecode = false;
      this.lastStartupRecalibratePerfMs = this.playStartPerfMs;
      this.lastStallRecalibratePerfMs = 0;
      this.trackStartBaselineSec.clear();
      this.trackStartTargetSec.clear();
    }
  }

  public getPlaybackAlignmentState(): {
    wasPlaying: boolean;
    playStartConfirmed: boolean;
    targetPlayheadSec: number;
    awaitingWebAudio: boolean;
  } {
    return {
      wasPlaying: this.wasPlaying,
      playStartConfirmed: this.playStartConfirmed,
      targetPlayheadSec: this.startupTargetPlayheadSec,
      awaitingWebAudio: this.awaitingWebAudioResume || this.awaitingWebAudioChunkDecode,
    };
  }

  private alignElementForStart(
    holder: ManagedAudioHolder,
    trackKey: string,
    targetSec: number,
    playbackRate: number
  ): void {
    const el = holder.audio;
    const clampedTarget = Math.max(0, targetSec);
    applyPitchPreservingPlaybackRate(el, playbackRate);

    if (el.readyState === 0) {
      holder.pendingSeekSec = clampedTarget;
    } else if (Math.abs(el.currentTime - clampedTarget) > 0.004 || el.ended) {
      holder.pendingSeekSec = null;
      holder.lastSeekPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        const maxDur =
          el.duration && Number.isFinite(el.duration) && el.duration > 0
            ? Math.max(0, el.duration - 0.02)
            : clampedTarget;
        el.currentTime = Math.min(clampedTarget, maxDur);
      } catch {
        holder.pendingSeekSec = clampedTarget;
      }
    }

    this.trackStartTargetSec.set(trackKey, clampedTarget);
    const postSeekObserved =
      el.readyState > 0 && Number.isFinite(el.currentTime) ? el.currentTime : clampedTarget;
    const baselineSec =
      Math.abs(postSeekObserved - clampedTarget) <= 0.12
        ? Math.max(clampedTarget, postSeekObserved)
        : clampedTarget;
    this.trackStartBaselineSec.set(trackKey, baselineSec);
  }

  /** Pre-warms <audio> elements as soon as tracks are loaded so pressing Space starts immediately */
  public preloadTracks(state: PodcastProjectState): void {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
    const playable = selectPlayableTracks(state);
    const playableIds = new Set(playable.map((t) => t.id));
    if (playable.length === 0) {
      this.activeMixHash = '';
      this.inFlightMixHash = '';
      this.readyMixRev = 0;
      if (this.mixHolder) {
        this.mixHolder.audio.pause();
        this.mixHolder.audio.removeAttribute('src');
        this.mixHolder.rev = 0;
      }
    }

    for (const [id, entry] of this.trackElements.entries()) {
      if (!playableIds.has(id)) {
        this.disposeHolder(entry);
        this.trackElements.delete(id);
      }
    }
    for (const id of this.trackStartBaselineSec.keys()) {
      if (!playableIds.has(id)) {
        this.trackStartBaselineSec.delete(id);
      }
    }
    for (const id of this.speakerHoldUntilPerfMs.keys()) {
      if (!playableIds.has(id)) {
        this.speakerHoldUntilPerfMs.delete(id);
      }
    }
    for (const id of this.cachedAcousticProfiles.keys()) {
      if (!playableIds.has(id)) {
        this.cachedAcousticProfiles.delete(id);
      }
    }

    const useProxy = state.proxyEditingEnabled !== false;
    this.ensureNativeOutputEventListener();
    void this.refreshNativeOutputLatency(false);
    this.warmupTrackBuffersForSkim(
      playable,
      useProxy,
      0,
      state.loudnessAligned,
      state.recordingMode
    );
    const rate = state.playbackRate || 1.0;
    for (const tr of playable) {
      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const sourceKey = `${tr.audioUrl ?? ''}|${tr.filePath ?? ''}|${tr.sourceFilePath ?? ''}|proxy=${useProxy ? 1 : 0}|gain=${proxyGainDb.toFixed(1)}`;
      const existing = this.trackElements.get(tr.id);
      if (!existing || existing.sourceKey !== sourceKey || existing.failedFatal) {
        if (existing) {
          this.disposeHolder(existing);
          this.trackElements.delete(tr.id);
        }
        const previewAudioUrl = appendProxyParamIfEnabled(
          normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false),
          useProxy,
          proxyGainDb
        );
        const created = this.createManagedHolder(
          previewAudioUrl ?? tr.audioUrl,
          tr.filePath,
          tr.name,
          rate,
          false,
          tr.sourceFilePath,
          true
        );
        if (created) {
          created.sourceKey = sourceKey;
          this.trackElements.set(tr.id, created);
        }
      }
    }

    // Pre-warm dedicated Cold Open highlight clip elements for all speaker tracks (multi-track slice per highlight)
    const activeColdOpenKeys = new Set<string>();
    const playableColdTracks = selectPlayableTracks(state);
    if (state.coldOpenEnabled && state.highlights.length > 0) {
      for (const hl of state.highlights) {
        for (const tr of playableColdTracks) {
          const clipElemId = `${hl.id}::${tr.id}`;
          activeColdOpenKeys.add(clipElemId);
          const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
          const clipStartSec = Math.max(0, hl.sourceStartMs / 1000 - effOffset);
          // 金句区统一对齐到 -16 LUFS，不受全局 loudnessAligned 开关影响
          const proxyGainDb = resolveProxyGainDb(tr, true);
          const rawBaseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
          const clipKey = `${clipElemId}|${tr.audioUrl ?? ''}|${tr.filePath ?? ''}|${tr.sourceFilePath ?? ''}|${clipStartSec.toFixed(3)}|proxy=${useProxy ? 1 : 0}|gain=${proxyGainDb.toFixed(1)}`;
          const existing = this.coldOpenClipElements.get(clipElemId);
          if (!existing || existing.sourceKey !== clipKey || existing.failedFatal) {
            if (existing) {
              this.disposeHolder(existing);
              this.coldOpenClipElements.delete(clipElemId);
            }
            const previewAudioUrl = appendProxyParamIfEnabled(
              rawBaseUrl,
              useProxy,
              proxyGainDb
            );
            const created = this.createManagedHolder(
              previewAudioUrl ?? tr.audioUrl,
              tr.filePath,
              `片头金句_${tr.name}`,
              rate,
              false,
              tr.sourceFilePath
            );
            if (created) {
              created.sourceKey = clipKey;
              this.seekHolderOnSpliceOnly(created, clipStartSec, true);
              this.coldOpenClipElements.set(clipElemId, created);
            }
          }
        }
      }
    }
    for (const [clipElemId, holder] of this.coldOpenClipElements.entries()) {
      if (!activeColdOpenKeys.has(clipElemId)) {
        this.disposeHolder(holder);
        this.coldOpenClipElements.delete(clipElemId);
      }
    }

    // Pre-warm fixed intro voiceover element & Web Audio buffer so entering intro voiceover starts with 0ms lag
    if (
      state.introVoiceover?.enabled &&
      (state.introVoiceover.audioUrl || state.introVoiceover.filePath)
    ) {
      this.preloadDecodedAuxBuffer(state.introVoiceover.audioUrl, state.introVoiceover.filePath);
      const voKey = `${state.introVoiceover.audioUrl ?? ''}|${state.introVoiceover.filePath ?? ''}|`;
      if (
        !this.introVoiceoverTimelineEl ||
        this.introVoiceoverTimelineEl.sourceKey !== voKey ||
        this.introVoiceoverTimelineEl.failedFatal
      ) {
        this.disposeHolder(this.introVoiceoverTimelineEl);
        this.introVoiceoverTimelineEl = this.createManagedHolder(
          state.introVoiceover.audioUrl,
          state.introVoiceover.filePath,
          '片头固定口播',
          rate,
          false
        );
      }
    }

    // Pre-warm Intro & Outro BGM elements & Web Audio buffers so BGM plays with zero stutter
    const playbackRate = Math.max(0.5, Math.min(3.5, state.playbackRate || 1.0));
    this.lastRequestedPlaybackRate = playbackRate;
    for (const [slot, asset, label] of [
      ['intro', state.introBgm, '片头 BGM'],
      ['outro', state.outroBgm, '片尾 BGM'],
    ] as const) {
      const effectivePath = asset?.filePath || (slot === 'intro' ? state.bgmWavPath : undefined);
      if (asset?.enabled && (asset.audioUrl || effectivePath)) {
        this.preloadDecodedAuxBuffer(asset.audioUrl, effectivePath);
        const bgmKey = `${asset.audioUrl ?? ''}|${effectivePath ?? ''}|`;
        const existing = this.bgmTimelineElements[slot];
        if (!existing || existing.sourceKey !== bgmKey || existing.failedFatal) {
          this.disposeHolder(existing);
          this.bgmTimelineElements[slot] = this.createManagedHolder(
            asset.audioUrl,
            effectivePath,
            label,
            playbackRate,
            true
          );
        }
      }
    }
  }

  /**
   * Pre-seeks audio elements while paused so subsequent Play starts with zero decoder buffering lag.
   */
  public preSeekWhenPaused(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playheadSec: number
  ): void {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
    if (this.wasPlaying) return;
    this.lastKnownPlayheadSec = playheadSec;
    this.forceSeekPending = true;

    const playable = selectPlayableTracks(state);
    if (playable.length === 0) return;

    const mapped = resolveEditedPlayheadToSource(state, timeline, playheadSec);
    this.warmupTrackBuffersForSkim(
      playable,
      state.proxyEditingEnabled !== false,
      mapped.sourceSec ?? 0,
      state.loudnessAligned,
      state.recordingMode
    );
    if (mapped.sourceSec !== null && !mapped.inIntroOrGapSilence) {
      for (const tr of playable) {
        const holder = this.trackElements.get(tr.id);
        if (!holder || holder.failedFatal) continue;
        const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
        const targetSec = Math.max(0, mapped.sourceSec - effOffset);
        this.seekHolderOnSpliceOnly(holder, targetSec, true);
      }
    }

    if (mapped.inColdOpen && !mapped.inIntroOrGapSilence && mapped.activeHighlight) {
      const hl = mapped.activeHighlight;
      for (const tr of playable) {
        const clipHolder = this.coldOpenClipElements.get(`${hl.id}::${tr.id}`);
        if (!clipHolder || clipHolder.failedFatal) continue;
        const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
        const clipTarget =
          mapped.sourceSec !== null
            ? Math.max(0, mapped.sourceSec - effOffset)
            : Math.max(0, hl.sourceStartMs / 1000 - effOffset);
        this.seekHolderOnSpliceOnly(clipHolder, clipTarget, true);
      }
    }
  }

  /**
   * Must be invoked synchronously inside a click / keydown event handler when starting playback!
   * Unlocks WebKit's user-gesture autoplay policy and starts native hardware streaming.
   */
  public startFromUserGesture(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playheadSec: number,
    onError?: (msg: string) => void
  ): void {
    if (onError) {
      this.onPlaybackError = onError;
    }
    this.playbackGeneration += 1;
    const playGen = this.playbackGeneration;
    const wasPlayingWebAudio = this.wasPlaying && this.activeWebAudioMainTracks.size > 0;
    this.wasPlaying = true;
    // 起播前立即清理可能残留的悬停速览、旧 WebAudio 分块与哔声，防止多音源并发叠响
    this.stopSkim(true);
    this.stopWebAudioMainTracks(!wasPlayingWebAudio);
    this.stopContinuousBleepTone(true);
    this.stopBgmPreview();
    const safePlayheadSec = calibratePlayheadForStart(state, timeline, playheadSec).calibratedPlayheadSec;
    const playbackRate = Math.max(0.5, Math.min(3.5, state.playbackRate || 1.0));
    this.lastRequestedPlaybackRate = playbackRate;
    this.reportedErrorKeys.clear();
    this.lastKnownPlayheadSec = safePlayheadSec;
    this.startupTargetPlayheadSec = safePlayheadSec;
    this.playStartConfirmed = false;
    this.awaitingWebAudioResume = false;
    this.awaitingWebAudioChunkDecode = false;
    this.htmlAudioLockedSpanIndex = null;
    this.trackStartBaselineSec.clear();
    this.trackStartTargetSec.clear();
    this.resetWebAudioClockMonitor();
    this.audibleClockLastSec = 0;
    if (this.ctx && (this.ctx.state as string) === 'interrupted') {
      const deadCtx = this.ctx;
      this.ctx = null;
      try {
        void deadCtx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
    }
    const ctx = this.ensureContext();
    void this.refreshNativeOutputLatency(false);
    if (ctx && ctx.state !== 'running') {
      this.unlockContextOnGesture(ctx);
    }
    const playable = selectPlayableTracks(state);
    const needsTrackWarmup = playable.some((tr) => !this.trackElements.has(tr.id));
    if (needsTrackWarmup) {
      this.preloadTracks(state);
    }
    this.forceSeekPending = true;
    this.playStartPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastStartupRecalibratePerfMs = this.playStartPerfMs;
    this.lastStallRecalibratePerfMs = 0;
    this.seekStallStartPerfMs = 0;
    this.lastSpanIndex = null;
    this.lastHeldSpeakerId = null;
    this.speakerHoldUntilPerfMs.clear();

    const prefixTotalSec =
      timeline.prefixDurationSec ??
      timeline.coldOpenDurationSec + timeline.introVoiceoverDurationSec;
    const inIntroOnlyStart = safePlayheadSec < Math.max(0, prefixTotalSec - 1.5);

    // Seek BEFORE play() synchronously inside user gesture so AVPlayer unlocks needed stems.
    // Skip <audio> seek+play if WebAudio main tracks already have all current chunks decoded and ready,
    // avoiding a redundant seek -> play -> immediate-pause media pipeline thrash.
    const mapped = resolveEditedPlayheadToSource(state, timeline, safePlayheadSec);
    const useProxy = state.proxyEditingEnabled !== false;
    const anySolo = state.tracks.some((t) => t.solo) || Boolean(state.introBgm?.solo);
    const canUseWebAudioPath =
      useProxy &&
      this.playStartPerfMs >= this.webAudioStalledUntilPerfMs &&
      Boolean(ctx) &&
      !mapped.inColdOpen &&
      !mapped.inIntroOrGapSilence &&
      mapped.sourceSec !== null &&
      playable.length > 0;
    let webAudioChunksReady = canUseWebAudioPath;
    const missingProxyChunkUrls: string[] = [];
    let canWaitForProxyChunkDecode = canUseWebAudioPath && typeof fetch === 'function';
    if (canUseWebAudioPath && mapped.sourceSec !== null) {
      for (const tr of playable) {
        if (tr.muted || (anySolo && !tr.solo)) continue;
        const effOffset =
          state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
        const rawTrAbsSec = mapped.sourceSec - effOffset;
        if (rawTrAbsSec < -0.005) continue;
        const trAbsSec = Math.max(0, rawTrAbsSec);
        const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
        const isProxy = isProxyStreamUrl(baseUrl);
        const chunkIdx = isProxy
          ? Math.max(0, Math.floor(trAbsSec / SKIM_CHUNK_DURATION_SEC))
          : 0;
        const chunkUrl = appendProxyChunkUrl(
          baseUrl,
          chunkIdx,
          resolveProxyGainDb(tr, state.loudnessAligned)
        );
        if (!chunkUrl || !this.decodedAuxBuffers.has(chunkUrl)) {
          webAudioChunksReady = false;
          if (isProxy && chunkUrl) {
            missingProxyChunkUrls.push(chunkUrl);
          } else {
            canWaitForProxyChunkDecode = false;
          }
        }
      }
    }

    if (!webAudioChunksReady && canWaitForProxyChunkDecode && missingProxyChunkUrls.length > 0) {
      for (const missingUrl of missingProxyChunkUrls) {
        this.preloadDecodedUrl(missingUrl);
      }
      if (missingProxyChunkUrls.some((u) => this.decodingAuxUrls.has(u))) {
        this.awaitingWebAudioChunkDecode = true;
      }
    }

    const webAudioMainReady = webAudioChunksReady && ctx?.state === 'running';
    const webAudioPendingResume = webAudioChunksReady && Boolean(ctx && ctx.state !== 'running');
    const deferHtmlAudioForWebAudioStart =
      webAudioMainReady || webAudioPendingResume || this.awaitingWebAudioChunkDecode;

    if (webAudioPendingResume && ctx) {
      this.awaitingWebAudioResume = true;
      void ctx
        .resume()
        .then(() => {
          if (
            this.wasPlaying &&
            playGen === this.playbackGeneration &&
            this.awaitingWebAudioResume
          ) {
            this.awaitingWebAudioResume = false;
            this.forceSeekPending = true;
            this.syncMultiTrackPlayback(state, timeline, this.lastKnownPlayheadSec, true);
          }
        })
        .catch(() => {
          if (playGen === this.playbackGeneration) {
            this.awaitingWebAudioResume = false;
          }
        });
    }

    if (deferHtmlAudioForWebAudioStart) {
      // 即使当前由 WebAudio 驱动，也在用户手势上下文中预解锁尚未解锁的 <audio>，防止后续切 chunk 未缓存回退时被 NotAllowedError 静音
      if (!inIntroOnlyStart) {
        for (const tr of playable) {
          const holder = this.trackElements.get(tr.id);
          if (!holder || holder.failedFatal || holder.gestureUnlocked || !holder.audio.paused) continue;
          try {
            const unlockToken = ++this.elPlayTokenSeq;
            this.elPlayTokenMap.set(holder.audio, unlockToken);
            holder.audio.volume = 0;
            const p = holder.audio.play();
            if (p && typeof p.then === 'function') {
              p.then(() => {
                holder.gestureUnlocked = true;
                if (
                  this.elPlayTokenMap.get(holder.audio) === unlockToken &&
                  (!this.wasPlaying || this.activeWebAudioMainTracks.size > 0)
                ) {
                  try {
                    holder.audio.pause();
                  } catch {
                    // ignore
                  }
                }
              }).catch(() => {});
            } else {
              holder.gestureUnlocked = true;
              holder.audio.pause();
            }
          } catch {
            // ignore
          }
        }
      }
    } else {
      for (const tr of playable) {
        const holder = this.trackElements.get(tr.id);
        if (!holder || holder.failedFatal) continue;
        const effOffset =
          state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
        const rawTargetSec =
          mapped.sourceSec !== null && !mapped.inIntroOrGapSilence
            ? mapped.sourceSec - effOffset
            : 0;
        if (rawTargetSec < -0.005) {
          holder.audio.volume = 0;
          if (!holder.audio.paused) {
            holder.audio.pause();
          }
          continue;
        }
        const targetSec = Math.max(0, rawTargetSec);
        this.alignElementForStart(holder, tr.id, targetSec, playbackRate);
        if (!inIntroOnlyStart && (holder.audio.paused || holder.audio.ended)) {
          holder.audio.volume = 0;
          holder.lastPlayRetryPerfMs = this.playStartPerfMs;
          this.safePlayElement(
            holder.audio,
            playGen,
            undefined,
            { isMainTrackElement: true }
          );
          holder.gestureUnlocked = true;
        }
      }
    }

    if (mapped.inColdOpen) {
      for (const [clipElemId, clipHolder] of this.coldOpenClipElements.entries()) {
        if (clipHolder.failedFatal) continue;
        const [hlId, trackId] = clipElemId.split('::');
        const isCurrentHl =
          mapped.inColdOpen && !mapped.inIntroOrGapSilence && mapped.activeHighlight?.id === hlId;
        const hl = state.highlights.find((h) => h.id === hlId);
        const tr = state.tracks.find((t) => t.id === trackId);
        const effOffset =
          tr && state.recordingMode !== 'same_room_sync' ? (tr.syncOffsetMs || 0) / 1000 : 0;
        const clipTarget =
          isCurrentHl && mapped.sourceSec !== null
            ? Math.max(0, mapped.sourceSec - effOffset)
            : hl
            ? Math.max(0, hl.sourceStartMs / 1000 - effOffset)
            : 0;
        if (isCurrentHl) {
          this.alignElementForStart(clipHolder, clipElemId, clipTarget, playbackRate);
        } else {
          this.seekHolderOnSpliceOnly(clipHolder, clipTarget, true);
        }
        const clipEl = clipHolder.audio;
        if (isCurrentHl && (clipEl.paused || clipEl.ended)) {
          clipEl.volume = 0;
          clipHolder.lastPlayRetryPerfMs = this.playStartPerfMs;
          this.safePlayElement(clipEl, playGen);
        }
      }
    }

    const voStart = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
    const voEnd = voStart + timeline.introVoiceoverDurationSec;
    const inVoNow =
      Boolean(state.introVoiceover?.enabled) &&
      timeline.introVoiceoverDurationSec > 0 &&
      safePlayheadSec >= voStart &&
      safePlayheadSec < voEnd;
    if (inVoNow) {
      const voResolvedUrl = normalizePlayableAudioUrl(
        state.introVoiceover?.audioUrl,
        state.introVoiceover?.filePath,
        false
      );
      const voHasWebAudio = Boolean(voResolvedUrl && this.decodedAuxBuffers.has(voResolvedUrl));
      if (
        !voHasWebAudio &&
        this.introVoiceoverTimelineEl &&
        !this.introVoiceoverTimelineEl.failedFatal
      ) {
        const voTarget = Math.max(0, safePlayheadSec - voStart);
        const voEl = this.introVoiceoverTimelineEl.audio;
        this.alignElementForStart(this.introVoiceoverTimelineEl, '__intro_vo__', voTarget, playbackRate);
        if (voEl.paused || voEl.ended) {
          voEl.volume = 0;
          this.introVoiceoverTimelineEl.lastPlayRetryPerfMs = this.playStartPerfMs;
          this.safePlayElement(voEl, playGen);
        }
      }
    }

    const voStartForBgm = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
    if (Array.isArray(state.bgmClips)) {
      for (const clip of state.bgmClips) {
        if (clip.enabled && (clip.audioUrl || clip.filePath)) {
          this.preloadDecodedAuxBuffer(clip.audioUrl, clip.filePath);
        }
      }
    } else {

    const voiceEndForBgm = Math.max(
      timeline.coldOpenDurationSec,
      state.introVoiceover?.enabled && timeline.introVoiceoverDurationSec > 0
        ? voStartForBgm + timeline.introVoiceoverDurationSec
        : 0
    );
    const customIntroBgmSec = state.introBgm?.customDurationSec;
    const rawIntroBgmSec =
      timeline.introBgmDurationSec && timeline.introBgmDurationSec > 0
        ? timeline.introBgmDurationSec
        : voiceEndForBgm > 0
        ? voiceEndForBgm
        : Math.min(10, timeline.totalEditedDurationSec * 0.35);
    const introBgmStartSec = Math.max(0, state.introBgm?.startOffsetSec ?? 0);
    const introBgmDurSec =
      customIntroBgmSec && customIntroBgmSec > 0
        ? customIntroBgmSec
        : voiceEndForBgm > 0
        ? Math.min(rawIntroBgmSec, voiceEndForBgm)
        : rawIntroBgmSec;
    const introEndSec = introBgmStartSec + introBgmDurSec;
    const customOutroSec = state.outroBgm?.customDurationSec;
    const outroSliceDur =
      state.outroBgm?.enabled && (state.outroBgm?.durationSec || state.outroBgm?.sourceEndSec)
        ? Math.max(
            0.5,
            (state.outroBgm.sourceEndSec ?? state.outroBgm.durationSec ?? 15) -
              (state.outroBgm.sourceStartSec ?? 0)
          ) * 1.2
        : 0;
    const outroWindowSec =
      typeof customOutroSec === 'number' && customOutroSec > 0
        ? customOutroSec
        : outroSliceDur > 0
        ? Number(outroSliceDur.toFixed(1))
        : Math.min(20, Math.max(6, timeline.totalEditedDurationSec * 0.18));
    const outroStartSec =
      typeof state.outroBgm?.startOffsetSec === 'number' && state.outroBgm.startOffsetSec >= 0
        ? state.outroBgm.startOffsetSec
        : Math.max(introEndSec + 0.5, timeline.totalEditedDurationSec - outroWindowSec);
    const outroEndSec = outroStartSec + outroWindowSec;

    for (const slot of ['intro', 'outro'] as const) {
      const asset = slot === 'intro' ? state.introBgm : state.outroBgm;
      const effectivePath = asset?.filePath || (slot === 'intro' ? state.bgmWavPath : undefined);
      const resolvedBgmUrl = normalizePlayableAudioUrl(asset?.audioUrl, effectivePath, false);
      const hasWebAudio = Boolean(resolvedBgmUrl && this.decodedAuxBuffers.has(resolvedBgmUrl));
      const bgmHolder = this.bgmTimelineElements[slot];
      if (!hasWebAudio && bgmHolder && !bgmHolder.failedFatal) {
        const bgmEl = bgmHolder.audio;
        applyPitchPreservingPlaybackRate(bgmEl, playbackRate);
        const inWindowNow =
          slot === 'intro'
            ? Boolean(state.introBgm?.enabled) &&
              safePlayheadSec >= introBgmStartSec &&
              safePlayheadSec <= introEndSec
            : Boolean(state.outroBgm?.enabled) &&
              timeline.totalEditedDurationSec > 3 &&
              safePlayheadSec >= outroStartSec &&
              safePlayheadSec <= outroEndSec;
        const rawOffsetSec =
          slot === 'intro'
            ? Math.max(0, safePlayheadSec - introBgmStartSec)
            : Math.max(0, safePlayheadSec - outroStartSec);
        const sliceStart = Math.max(0, asset?.sourceStartSec ?? 0);
        const totalElDur =
          bgmEl.duration && Number.isFinite(bgmEl.duration) ? bgmEl.duration : undefined;
        const sliceEnd =
          typeof asset?.sourceEndSec === 'number' && asset.sourceEndSec > sliceStart + 0.05
            ? totalElDur
              ? Math.min(totalElDur, asset.sourceEndSec)
              : asset.sourceEndSec
            : totalElDur;
        const bgmTarget = inWindowNow
          ? slot === 'intro' && sliceEnd !== undefined
            ? sliceStart + (rawOffsetSec % Math.max(0.05, sliceEnd - sliceStart))
            : sliceEnd !== undefined
            ? Math.min(sliceEnd, sliceStart + rawOffsetSec)
            : sliceStart + rawOffsetSec
          : sliceStart;
        if (inWindowNow) {
          this.alignElementForStart(bgmHolder, `__bgm_${slot}__`, bgmTarget, playbackRate);
        } else {
          this.seekHolderOnSpliceOnly(bgmHolder, bgmTarget, true);
        }
        if (inWindowNow && (bgmEl.paused || bgmEl.ended)) {
          bgmEl.volume = 0;
          bgmHolder.lastPlayRetryPerfMs = this.playStartPerfMs;
          this.safePlayElement(bgmEl, playGen);
        }
      }
    }
    }

    if (webAudioPendingResume || this.awaitingWebAudioChunkDecode) {
      return;
    }

    this.syncMultiTrackPlayback(state, timeline, safePlayheadSec, true);
  }

  public stopAll(): void {
    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.activeNodes = [];
    this.clearPrewarmStretchQueue();
    this.stopBgmPreview();
    this.pauseMultiTrackPlayback();
    if (!isTauriRuntime()) {
      this.nativeOutputLatencySec = 0;
      this.nativeOutputLatencyFetchedPerfMs = 0;
    }
  }

  public stopBgmPreview(): void {
    if (this.bgmPreviewAudio) {
      try {
        this.bgmPreviewAudio.pause();
        this.bgmPreviewAudio.removeAttribute('src');
        this.bgmPreviewAudio.load();
      } catch {
        // Ignore cleanup errors
      }
      this.bgmPreviewAudio = null;
    }
    this.bgmPreviewSlot = null;
  }

  public toggleBgmSlotPreview(
    slot: AuxAudioSlot,
    audioUrl?: string,
    filePath?: string,
    onEnded?: () => void
  ): boolean {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') {
      return false;
    }
    const resolvedUrl = normalizePlayableAudioUrl(audioUrl, filePath, false);
    if (!resolvedUrl) return false;

    if (this.bgmPreviewAudio && this.bgmPreviewSlot === slot && !this.bgmPreviewAudio.paused) {
      this.stopBgmPreview();
      return false;
    }
    this.stopBgmPreview();

    const el = new Audio(resolvedUrl);
    el.preload = 'auto';
    el.volume = slot === 'intro_vo' ? 0.94 : 0.78;
    let retried = false;
    const playPreviewEl = () => {
      try {
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (this.bgmPreviewAudio !== el) {
              try {
                el.pause();
              } catch {
                // Ignore pause errors
              }
            }
          }).catch(() => {
            if (this.bgmPreviewAudio === el) {
              this.stopBgmPreview();
              onEnded?.();
            }
          });
        }
      } catch {
        if (this.bgmPreviewAudio === el) {
          this.stopBgmPreview();
          onEnded?.();
        }
      }
    };
    el.onerror = () => {
      if (this.bgmPreviewAudio !== el) return;
      if (!retried) {
        const fallback = normalizePlayableAudioUrl(audioUrl, filePath, true);
        if (fallback && fallback !== resolvedUrl) {
          retried = true;
          el.src = fallback;
          el.load();
          playPreviewEl();
          return;
        }
      }
      this.stopBgmPreview();
      onEnded?.();
    };
    el.onended = () => {
      if (this.bgmPreviewAudio !== el) return;
      this.bgmPreviewSlot = null;
      this.bgmPreviewAudio = null;
      onEnded?.();
    };
    this.bgmPreviewAudio = el;
    this.bgmPreviewSlot = slot;
    playPreviewEl();
    return true;
  }

  /**
   * 仅即时更新所有活跃音轨与 BGM 的倍速，不触发 seek、不重算 AutoSolo、不打断缓冲。
   */
  public setLivePlaybackRate(rate: number): void {
    const safeRate = Math.max(0.5, Math.min(3.5, rate || 1.0));
    const prevRate = this.lastRequestedPlaybackRate;
    this.lastRequestedPlaybackRate = safeRate;
    if (Math.abs(safeRate - prevRate) > 0.015) {
      this.lastRateChangePerfMs = performance.now();
    }
    if (this.mixHolder && !this.mixHolder.failed) {
      applyPitchPreservingPlaybackRate(this.mixHolder.audio, safeRate);
    }
    for (const entry of this.trackElements.values()) {
      if (!entry.failedFatal) {
        applyPitchPreservingPlaybackRate(entry.audio, safeRate);
      }
    }
    for (const entry of this.coldOpenClipElements.values()) {
      if (!entry.failedFatal) {
        applyPitchPreservingPlaybackRate(entry.audio, safeRate);
      }
    }
    if (this.introVoiceoverTimelineEl && !this.introVoiceoverTimelineEl.failedFatal) {
      applyPitchPreservingPlaybackRate(this.introVoiceoverTimelineEl.audio, safeRate);
    }
    for (const slot of ['intro', 'outro'] as const) {
      const h = this.bgmTimelineElements[slot];
      if (h && !h.failedFatal) {
        applyPitchPreservingPlaybackRate(h.audio, safeRate);
      }
    }
    const ctxNow = this.ctx && this.ctx.state === 'running' ? this.ctx.currentTime : null;
    for (const active of this.activeWebAudioAux.values()) {
      if (ctxNow !== null) {
        const elapsed = Math.max(0, ctxNow - active.startedCtxTime) * active.playbackRate;
        active.startOffsetSec += elapsed;
        active.startedCtxTime = ctxNow;
        active.playbackRate = safeRate;
        active.source.playbackRate.setTargetAtTime(safeRate, ctxNow, 0.015);
      } else {
        active.playbackRate = safeRate;
      }
    }
  }

  public pauseMultiTrackPlayback(preserveSkim = false): void {
    this.playbackGeneration += 1;
    this.wasPlaying = false;
    this.forceSeekPending = true;
    this.playStartPerfMs = 0;
    this.lastRateChangePerfMs = 0;
    this.playStartConfirmed = false;
    this.awaitingWebAudioResume = false;
    this.awaitingWebAudioChunkDecode = false;
    this.htmlAudioLockedSpanIndex = null;
    this.trackStartBaselineSec.clear();
    this.trackStartTargetSec.clear();
    this.lastStartupRecalibratePerfMs = 0;
    this.lastStallRecalibratePerfMs = 0;
    this.seekStallStartPerfMs = 0;
    this.lastSpanIndex = null;
    this.clearPrewarmStretchQueue();
    this.resetWebAudioClockMonitor();
    if (!preserveSkim) {
      this.stopSkim(true);
    }
    this.stopWebAudioMainTracks(true);
    this.stopContinuousBleepTone(true);
    this.stopBgmPreview();
    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    this.activeNodes = [];
    if (this.mixHolder) {
      this.mixHolder.pendingPlayAfterLoad = false;
      try {
        this.mixHolder.audio.pause();
      } catch {
        // Ignore pause errors
      }
    }
    for (const entry of this.trackElements.values()) {
      try {
        entry.audio.pause();
      } catch {
        // Ignore pause errors
      }
    }
    for (const clipEntry of this.coldOpenClipElements.values()) {
      try {
        clipEntry.audio.pause();
      } catch {
        // Ignore pause errors
      }
    }
    if (this.introVoiceoverTimelineEl) {
      try {
        this.introVoiceoverTimelineEl.audio.pause();
      } catch {
        // Ignore pause errors
      }
    }
    this.stopAllWebAudioBgm();
    this.stopWebAudioAux('intro_vo');
    for (const slot of ['intro', 'outro'] as const) {
      const b = this.bgmTimelineElements[slot];
      if (b) {
        try {
          b.audio.pause();
        } catch {
          // Ignore pause errors
        }
      }
    }
  }

  /**
   * Returns the AudioContext time corresponding to the audio frame currently audible at
   * the hardware output (compensating for outputLatency + baseLatency so the visual
   * playhead stays tightly locked to what the listener actually hears).
   */
  private getAudibleCtxTime(ctx: AudioContext): number {
    if (this.audibleClockCtx !== ctx) {
      this.audibleClockCtx = ctx;
      this.audibleClockLastSec = 0;
    }
    const rawNow = ctx.currentTime;
    const baseLat =
      typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
    const outLat =
      typeof ctx.outputLatency === 'number' && Number.isFinite(ctx.outputLatency)
        ? ctx.outputLatency
        : 0;
    const reportedLatency = Math.max(0, Math.min(0.8, baseLat + outLat));
    const nativeTotalLatency =
      this.nativeOutputLatencySec > 0
        ? Math.max(0, Math.min(0.8, baseLat + this.nativeOutputLatencySec))
        : 0;
    const effectiveLatency = Math.max(reportedLatency, nativeTotalLatency);
    let computed = Math.max(0, rawNow - effectiveLatency);

    if (typeof ctx.getOutputTimestamp === 'function') {
      const ts = ctx.getOutputTimestamp();
      if (ts && typeof ts.contextTime === 'number' && Number.isFinite(ts.contextTime)) {
        if (ts.contextTime > 0) {
          const perfNow = typeof performance !== 'undefined' ? performance.now() : 0;
          const perfTime = ts.performanceTime;
          const hasValidPerfTime =
            typeof perfTime === 'number' &&
            Number.isFinite(perfTime) &&
            perfTime > 0 &&
            perfNow > 0 &&
            Math.abs(perfNow - perfTime) <= 1500;
          const tsAudible = hasValidPerfTime
            ? Math.min(rawNow, Math.max(0, ts.contextTime + (perfNow - perfTime) / 1000))
            : ts.contextTime;
          if (tsAudible >= 0 && tsAudible <= rawNow && rawNow - tsAudible <= 0.8) {
            computed =
              nativeTotalLatency > 0
                ? Math.min(tsAudible, Math.max(0, rawNow - nativeTotalLatency))
                : tsAudible;
          }
        } else if (ts.contextTime === 0 && rawNow > 0) {
          // CoreAudio 冷启动或暂停再播初期 DAC 尚未给出非零 contextTime 时，使用显式保底延迟补偿避免游标抢跑
          const coldLatency = Math.max(0.04, effectiveLatency);
          computed = Math.max(0, rawNow - coldLatency);
        }
      }
    }

    // 保证单调不回退：防止 CoreAudio 时间戳抖动导致 expectedInChunk 回跳触发重播死循环
    const monotonic = Math.max(this.audibleClockLastSec, computed);
    this.audibleClockLastSec = monotonic;
    return monotonic;
  }

  /**
   * Pure Audio-Master Timeline Progression:
   * - In Unified Server Mix mode (all local WAV/MP3/M4A sessions), drives playhead 1:1 from ONE single
   *   sample-accurate 48kHz WAV mix stream (`mixHolder`), eliminating inter-track phase skew, cut seeks, and volume pumping!
   * - In ephemeral blob: fallback mode, uses primary track hardware clock + splice-only sync.
   */
  public advanceAndSyncPlayback(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    currentPlayheadSec: number,
    dtRealSec: number
  ): {
    nextPlayheadSec: number;
    resolved: ResolvedPlayheadTarget | null;
    playbackConfirmed: boolean;
    holdingForAudio: boolean;
  } {
    if (!this.wasPlaying) {
      return {
        nextPlayheadSec: currentPlayheadSec,
        resolved: null,
        playbackConfirmed: false,
        holdingForAudio: false,
      };
    }
    this.lastKnownPlayheadSec = currentPlayheadSec;
    const playbackRate = Math.max(0.5, Math.min(3.5, state.playbackRate || 1.0));
    this.lastRequestedPlaybackRate = playbackRate;
    const prefixSec =
      timeline.prefixDurationSec ??
      timeline.coldOpenDurationSec + timeline.introVoiceoverDurationSec;
    const stepSec = dtRealSec * playbackRate;
    let nextPlayheadSec = currentPlayheadSec + stepSec;
    let holdingForAudio = false;
    const nowPerfOuter = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const waitingWebAudioResumeOuter =
      this.activeWebAudioMainTracks.size === 0 &&
      this.awaitingWebAudioResume &&
      Boolean(this.ctx && this.ctx.state !== 'running') &&
      nowPerfOuter - this.playStartPerfMs < 280;
    const waitingWebAudioChunkDecodeOuter =
      this.activeWebAudioMainTracks.size === 0 &&
      this.awaitingWebAudioChunkDecode &&
      nowPerfOuter - this.playStartPerfMs < 260;

    let timedOutWebAudioResume = false;
    if (
      this.awaitingWebAudioResume &&
      (!this.ctx || this.ctx.state !== 'running') &&
      nowPerfOuter - this.playStartPerfMs >= 280
    ) {
      this.awaitingWebAudioResume = false;
      this.playStartPerfMs = nowPerfOuter;
      this.lastStartupRecalibratePerfMs = nowPerfOuter;
      this.playStartConfirmed = false;
      this.trackStartBaselineSec.clear();
      this.trackStartTargetSec.clear();
      this.forceSeekPending = true;
      timedOutWebAudioResume = true;
    }

    let timedOutWebAudioChunkDecode = false;
    if (this.awaitingWebAudioChunkDecode && nowPerfOuter - this.playStartPerfMs >= 260) {
      this.awaitingWebAudioChunkDecode = false;
      this.playStartPerfMs = nowPerfOuter;
      this.lastStartupRecalibratePerfMs = nowPerfOuter;
      this.playStartConfirmed = false;
      this.trackStartBaselineSec.clear();
      this.trackStartTargetSec.clear();
      this.forceSeekPending = true;
      timedOutWebAudioChunkDecode = true;
    }

    if (
      waitingWebAudioResumeOuter ||
      waitingWebAudioChunkDecodeOuter ||
      timedOutWebAudioChunkDecode ||
      timedOutWebAudioResume ||
      this.forceSeekPending
    ) {
      nextPlayheadSec = currentPlayheadSec;
      holdingForAudio = true;
    } else if (this.wasPlaying) {
      const nowPerf = nowPerfOuter;
      const voStartSec = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
      const voEndSec = voStartSec + timeline.introVoiceoverDurationSec;

      if (currentPlayheadSec < prefixSec - 0.002) {
        if (this.ctx?.state === 'suspended' && nowPerf - this.playStartPerfMs < 280) {
          nextPlayheadSec = currentPlayheadSec;
          holdingForAudio = true;
        } else {
          // Prefix region: lock playhead tightly to sample-accurate Web Audio hardware clock or confirmed <audio>
          const preMapped = resolveEditedPlayheadToSource(state, timeline, currentPlayheadSec);
          const webAudioVo = this.activeWebAudioAux.get('intro_vo');
          let webAudioBgm = this.activeWebAudioAux.get('intro_bgm');
          if (!webAudioBgm && Array.isArray(state.bgmClips)) {
            for (const clip of state.bgmClips) {
              const cand = this.activeWebAudioAux.get(`bgm:${clip.id}`);
              if (cand) {
                webAudioBgm = cand;
                break;
              }
            }
          }
          const ctxNow =
            this.ctx && this.ctx.state === 'running' ? this.getAudibleCtxTime(this.ctx) : null;

          if (
            state.introVoiceover?.enabled &&
            timeline.introVoiceoverDurationSec > 0 &&
            currentPlayheadSec >= voStartSec &&
            currentPlayheadSec < voEndSec
          ) {
            if (webAudioVo && ctxNow !== null) {
              if (ctxNow <= webAudioVo.startedCtxTime + 0.0001) {
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
              } else {
                this.playStartConfirmed = true;
                const hwEditedSec =
                  voStartSec +
                  webAudioVo.startOffsetSec +
                  Math.max(0, ctxNow - webAudioVo.startedCtxTime) * webAudioVo.playbackRate;
                if (hwEditedSec >= voStartSec && hwEditedSec <= voEndSec) {
                  const drift = hwEditedSec - nextPlayheadSec;
                  if (Math.abs(drift) > 0.002 && Math.abs(drift) < 0.8) {
                    nextPlayheadSec = Math.max(voStartSec, Math.min(voEndSec, hwEditedSec));
                  }
                }
              }
            } else {
              const voHolder = this.introVoiceoverTimelineEl;
              if (voHolder && !voHolder.failedFatal) {
                const voEl = voHolder.audio;
                const voTarget = Math.max(0, currentPlayheadSec - voStartSec);
                const isVoReady =
                  !voEl.paused && !voEl.ended && !voEl.seeking && voEl.readyState >= 2;
                if (!this.playStartConfirmed) {
                  const baseline = this.trackStartBaselineSec.get('__intro_vo__') ?? voTarget;
                  const expectedStart = this.trackStartTargetSec.get('__intro_vo__') ?? voTarget;
                  const alignMin = Math.min(baseline, expectedStart, voTarget) - 0.12;
                  const alignMax =
                    Math.max(baseline, expectedStart, voTarget) + 0.6 * Math.max(1, playbackRate);
                  if (
                    isVoReady &&
                    voEl.currentTime >= alignMin &&
                    voEl.currentTime <= alignMax &&
                    voEl.currentTime - baseline >= 0.006
                  ) {
                    this.playStartConfirmed = true;
                    nextPlayheadSec = Math.max(
                      voStartSec,
                      Math.min(voEndSec, voStartSec + voEl.currentTime)
                    );
                  } else {
                    nextPlayheadSec = currentPlayheadSec;
                    holdingForAudio = true;
                    if (
                      nowPerf - this.playStartPerfMs >= 350 &&
                      nowPerf - this.lastStartupRecalibratePerfMs >= 400
                    ) {
                      this.lastStartupRecalibratePerfMs = nowPerf;
                      if (
                        voEl.readyState >= 1 &&
                        !voEl.seeking &&
                        (Math.abs(voEl.currentTime - voTarget) > 0.08 || voEl.ended)
                      ) {
                        this.alignElementForStart(voHolder, '__intro_vo__', voTarget, playbackRate);
                      }
                      if ((voEl.paused || voEl.ended) && !voEl.seeking) {
                        voHolder.lastPlayRetryPerfMs = nowPerf;
                        this.safePlayElement(voEl, this.playbackGeneration);
                      }
                    }
                  }
                } else if (!isVoReady) {
                  nextPlayheadSec = currentPlayheadSec;
                  holdingForAudio = true;
                } else {
                  const hwEditedSec = voStartSec + voEl.currentTime;
                  if (hwEditedSec >= voStartSec && hwEditedSec <= voEndSec) {
                    const drift = hwEditedSec - nextPlayheadSec;
                    if (Math.abs(drift) > 0.015 && Math.abs(drift) < 1.0) {
                      nextPlayheadSec =
                        drift < -0.025 * Math.max(1, playbackRate)
                          ? Math.max(voStartSec, hwEditedSec)
                          : Math.max(
                              voStartSec,
                              Math.min(voEndSec, nextPlayheadSec + drift * 0.75)
                            );
                    }
                  }
                }
              }
            }
          } else if (
            preMapped.inColdOpen &&
            !preMapped.inIntroOrGapSilence &&
            preMapped.activeSpeakerId &&
            preMapped.activeHighlight &&
            preMapped.sourceSec !== null
          ) {
            const clipElemId = `${preMapped.activeHighlight.id}::${preMapped.activeSpeakerId}`;
            const clipHolder =
              this.coldOpenClipElements.get(clipElemId) ??
              this.trackElements.get(preMapped.activeSpeakerId);
            const clipTrack = state.tracks.find((t) => t.id === preMapped.activeSpeakerId);
            if (clipHolder && !clipHolder.failedFatal && clipTrack) {
              const el = clipHolder.audio;
              const offsetSec =
                state.recordingMode === 'same_room_sync'
                  ? 0
                  : (clipTrack.syncOffsetMs || 0) / 1000;
              const targetClipSec = Math.max(0, preMapped.sourceSec - offsetSec);
              const isClipReadyPlaying =
                !el.paused && !el.ended && !el.seeking && el.readyState >= 2;
              if (!this.playStartConfirmed) {
                const baseline = this.trackStartBaselineSec.get(clipElemId) ?? targetClipSec;
                const expectedStart = this.trackStartTargetSec.get(clipElemId) ?? targetClipSec;
                const alignMin = Math.min(baseline, expectedStart, targetClipSec) - 0.12;
                const alignMax =
                  Math.max(baseline, expectedStart, targetClipSec) +
                  0.6 * Math.max(1, playbackRate);
                if (
                  isClipReadyPlaying &&
                  el.currentTime >= alignMin &&
                  el.currentTime <= alignMax &&
                  el.currentTime - baseline >= 0.006
                ) {
                  this.playStartConfirmed = true;
                  const actualSourceSec = el.currentTime + offsetSec;
                  const hlStartSrc = preMapped.activeHighlight.sourceStartMs / 1000;
                  const hlEndSrc = preMapped.activeHighlight.sourceEndMs / 1000;
                  if (actualSourceSec >= hlStartSrc - 0.02 && actualSourceSec <= hlEndSrc + 0.02) {
                    nextPlayheadSec = Math.max(
                      0,
                      currentPlayheadSec + (actualSourceSec - preMapped.sourceSec)
                    );
                  }
                } else {
                  nextPlayheadSec = currentPlayheadSec;
                  holdingForAudio = true;
                  if (
                    nowPerf - this.playStartPerfMs >= 350 &&
                    nowPerf - this.lastStartupRecalibratePerfMs >= 400
                  ) {
                    this.lastStartupRecalibratePerfMs = nowPerf;
                    if (
                      el.readyState >= 1 &&
                      !el.seeking &&
                      (Math.abs(el.currentTime - targetClipSec) > 0.08 || el.ended)
                    ) {
                      this.alignElementForStart(clipHolder, clipElemId, targetClipSec, playbackRate);
                    }
                    if ((el.paused || el.ended) && !el.seeking) {
                      clipHolder.lastPlayRetryPerfMs = nowPerf;
                      this.safePlayElement(clipHolder.audio, this.playbackGeneration);
                    }
                  }
                }
              } else if (!isClipReadyPlaying) {
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
              } else {
                const actualSourceSec = el.currentTime + offsetSec;
                const hlStartSrc = preMapped.activeHighlight.sourceStartMs / 1000;
                const hlEndSrc = preMapped.activeHighlight.sourceEndMs / 1000;
                if (actualSourceSec >= hlStartSrc - 0.02 && actualSourceSec <= hlEndSrc + 0.02) {
                  const hwEditedSec = currentPlayheadSec + (actualSourceSec - preMapped.sourceSec);
                  const drift = hwEditedSec - nextPlayheadSec;
                  if (Math.abs(drift) > 0.015 && Math.abs(drift) < 1.2) {
                    nextPlayheadSec =
                      drift < -0.025 * Math.max(1, playbackRate)
                        ? Math.max(0, hwEditedSec)
                        : Math.max(0, nextPlayheadSec + drift * 0.75);
                  }
                }
              }
            }
          } else if (webAudioBgm && ctxNow !== null) {
            if (ctxNow <= webAudioBgm.startedCtxTime + 0.0001) {
              nextPlayheadSec = currentPlayheadSec;
              holdingForAudio = true;
            } else {
              this.playStartConfirmed = true;
              if (webAudioBgm.loop) {
                const bufDur = Math.max(0.05, webAudioBgm.source.buffer?.duration ?? 9999);
                const hwBgmSec =
                  webAudioBgm.startOffsetSec +
                  Math.max(0, ctxNow - webAudioBgm.startedCtxTime) * webAudioBgm.playbackRate;
                if (hwBgmSec < bufDur - 0.05) {
                  const drift = hwBgmSec - nextPlayheadSec;
                  if (Math.abs(drift) > 0.002 && Math.abs(drift) < 0.8) {
                    nextPlayheadSec = Math.max(currentPlayheadSec, hwBgmSec);
                  }
                }
              }
            }
          } else {
            const bgmHolder = this.bgmTimelineElements.intro;
            const hasLegacyIntroBgm =
              !Array.isArray(state.bgmClips) &&
              Boolean(state.introBgm?.enabled) &&
              Boolean(state.introBgm?.audioUrl || state.introBgm?.filePath || state.bgmWavPath);
            if (hasLegacyIntroBgm && bgmHolder && !bgmHolder.failedFatal) {
              const bgmEl = bgmHolder.audio;
              if (bgmEl.paused || bgmEl.ended || bgmEl.seeking || bgmEl.readyState < 2) {
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
              } else {
                this.playStartConfirmed = true;
              }
            } else {
              this.playStartConfirmed = true;
            }
          }
        }
      } else if (
        state.tracks.length > 0 &&
        currentPlayheadSec >= prefixSec - 0.002 &&
        timeline.playbackSpans.length > 0
      ) {
        const spanHit = findBodyPlaybackSpan(timeline.playbackSpans, currentPlayheadSec);
        const playable = selectPlayableTracks(state);
        const anySolo = state.tracks.some((t) => t.solo) || Boolean(state.introBgm?.solo);

        if (this.activeWebAudioMainTracks.size > 0) {
          const webAudioHealthy = this.isWebAudioContextHealthy(this.ctx, nowPerf);
          if (!webAudioHealthy) {
            nextPlayheadSec = currentPlayheadSec;
            holdingForAudio = true;
          } else if (spanHit && this.lastSpanIndex === spanHit.span.spanIndex) {
            const ctxNow = this.getAudibleCtxTime(this.ctx!);
            const { span } = spanHit;
            const primaryClockTrack = pickPrimarySyncTrack(playable);
            const orderedClockTracks =
              primaryClockTrack && !primaryClockTrack.muted
                ? [primaryClockTrack, ...playable.filter((t) => t.id !== primaryClockTrack.id)]
                : playable;
            let matchedClock = false;
            for (const tr of orderedClockTracks) {
              const entry = this.activeWebAudioMainTracks.get(tr.id);
              if (!entry) continue;
              if (entry.spanIndex !== span.spanIndex) continue;
              matchedClock = true;
              const hasPrevRateSegments = Boolean(
                entry.prevRateSegments && entry.prevRateSegments.length > 0
              );
              if (!hasPrevRateSegments && ctxNow <= entry.startedCtxTime + 0.0001) {
                // 硬件可听时钟尚未到达 startAt（DAC 热身/输出延迟窗口内）：严格锁定游标不抢跑
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
              } else {
                this.playStartConfirmed = true;
                this.awaitingWebAudioResume = false;
                const effOffset =
                  state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
                const hwInChunkSec = this.computeWebAudioEntryInChunkSec(entry, ctxNow);
                const hwSourceSec =
                  entry.chunkIdx * SKIM_CHUNK_DURATION_SEC + hwInChunkSec + effOffset;
                const hwEditedSec = span.editedStartSec + (hwSourceSec - span.sourceStartSec);
                const rateScale = Math.max(1, playbackRate);
                if (
                  hwEditedSec < span.editedStartSec - 0.06 ||
                  (!entry.fadeOutLocked && hwEditedSec > span.editedEndSec + 0.12)
                ) {
                  // WebAudio 活跃缓冲声部与当前时间线片段严重脱节时，锁住游标并触发重新对齐
                  nextPlayheadSec = currentPlayheadSec;
                  holdingForAudio = true;
                  this.forceSeekPending = true;
                } else if (hwEditedSec >= span.editedStartSec - 0.02) {
                  if (hwEditedSec <= span.editedEndSec) {
                    // 严格锁定单调硬件可听时钟，消除 <40ms*rate 死区导致游标持续超前的问题
                    nextPlayheadSec = Math.max(span.editedStartSec, hwEditedSec);
                  } else if (
                    entry.fadeOutLocked &&
                    this.scheduledNextSpanIndex !== null &&
                    hwEditedSec <= span.editedEndSec + Math.max(0.35, 0.25 * rateScale)
                  ) {
                    nextPlayheadSec = Math.max(currentPlayheadSec, span.editedEndSec + 0.001);
                  }
                }
              }
              break;
            }
            if (!matchedClock) {
              nextPlayheadSec = currentPlayheadSec;
              holdingForAudio = true;
              this.forceSeekPending = true;
            }
          } else if (
            spanHit &&
            this.scheduledNextSpanIndex === spanHit.span.spanIndex &&
            this.scheduledNextSpanTracks.size > 0
          ) {
            const ctxNow = this.getAudibleCtxTime(this.ctx!);
            const { span } = spanHit;
            const primaryClockTrack = pickPrimarySyncTrack(playable);
            const orderedClockTracks =
              primaryClockTrack && !primaryClockTrack.muted
                ? [primaryClockTrack, ...playable.filter((t) => t.id !== primaryClockTrack.id)]
                : playable;
            let matchedSched = false;
            for (const tr of orderedClockTracks) {
              const schedEntry = this.scheduledNextSpanTracks.get(tr.id);
              if (!schedEntry || schedEntry.spanIndex !== span.spanIndex) continue;
              matchedSched = true;
              if (ctxNow <= schedEntry.startedCtxTime + 0.0001) {
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
              } else {
                const effOffset =
                  state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
                const hwInChunkSec = this.computeWebAudioEntryInChunkSec(schedEntry, ctxNow);
                const hwSourceSec =
                  schedEntry.chunkIdx * SKIM_CHUNK_DURATION_SEC + hwInChunkSec + effOffset;
                const hwEditedSec = span.editedStartSec + (hwSourceSec - span.sourceStartSec);
                nextPlayheadSec = Math.max(
                  span.editedStartSec,
                  Math.min(span.editedEndSec, hwEditedSec)
                );
              }
              break;
            }
            if (!matchedSched) {
              nextPlayheadSec = currentPlayheadSec;
              holdingForAudio = true;
            }
          } else if (!this.playStartConfirmed || (spanHit && this.lastSpanIndex !== spanHit.span.spanIndex)) {
            nextPlayheadSec = currentPlayheadSec;
            holdingForAudio = true;
          }
        } else {
          const waitingWebAudioResume =
            this.awaitingWebAudioResume &&
            Boolean(this.ctx && this.ctx.state !== 'running') &&
            nowPerf - this.playStartPerfMs < 280;
          if (waitingWebAudioResume) {
            nextPlayheadSec = currentPlayheadSec;
            holdingForAudio = true;
          } else {
            if (
              this.awaitingWebAudioResume &&
              (!this.ctx || this.ctx.state === 'running' || nowPerf - this.playStartPerfMs >= 280)
            ) {
              this.awaitingWebAudioResume = false;
            }

            // 1. 严格起播确认门控（强一致性，无盲目超时抢跑）：
            //    在 <audio> 真正离开暂停/缓冲、位于起播对齐窗口内且相对起播基准向前推进 >=6ms 前，
            //    游标绝不提前移动；若延迟或错位则定期自动重校准并重试起播。
            if (!this.playStartConfirmed) {
              const rateScale = Math.max(1, playbackRate);
              const mappedSourceSec = spanHit
                ? spanHit.span.sourceStartSec +
                  Math.max(0, currentPlayheadSec - spanHit.span.editedStartSec)
                : null;
              let hasAnyExpectedTrack = false;
              let hasAnyFatalExpectedTrack = false;
              let confirmedHwEditedSec: number | null = null;
              const expectedTracksToRetry: Array<{
                tr: SpeakerTrack;
                h: ManagedAudioHolder;
                targetSec: number;
              }> = [];

              for (let i = 0; i < playable.length; i++) {
                const tr = playable[i];
                if (tr.muted || (anySolo && !tr.solo)) continue;
                const h = this.trackElements.get(tr.id);
                if (!h) continue;
                const effOffset =
                  state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
                const rawTargetSec = mappedSourceSec !== null ? mappedSourceSec - effOffset : 0;
                if (rawTargetSec < -0.005) continue;
                const targetSec = Math.max(0, rawTargetSec);
                const decodedDurSec =
                  h.audio.duration && Number.isFinite(h.audio.duration) && h.audio.duration > 0.1
                    ? h.audio.duration
                    : tr.durationMs && tr.durationMs > 100
                    ? tr.durationMs / 1000
                    : Infinity;
                if (targetSec >= decodedDurSec - 0.05) continue;
                if (h.failedFatal) {
                  hasAnyFatalExpectedTrack = true;
                  continue;
                }
                hasAnyExpectedTrack = true;
                expectedTracksToRetry.push({ tr, h, targetSec });
                if (
                  !h.audio.paused &&
                  !h.audio.ended &&
                  !h.audio.seeking &&
                  h.audio.readyState >= 2
                ) {
                  const baseline = this.trackStartBaselineSec.get(tr.id) ?? targetSec;
                  const expectedStart = this.trackStartTargetSec.get(tr.id) ?? targetSec;
                  const alignMin = Math.min(baseline, expectedStart, targetSec) - 0.12;
                  const alignMax =
                    Math.max(baseline, expectedStart, targetSec) + 0.6 * rateScale;
                  if (
                    h.audio.currentTime >= alignMin &&
                    h.audio.currentTime <= alignMax &&
                    h.audio.currentTime - baseline >= 0.006
                  ) {
                    if (spanHit) {
                      const actualSourceSec = h.audio.currentTime + effOffset;
                      const hwEdited =
                        spanHit.span.editedStartSec +
                        (actualSourceSec - spanHit.span.sourceStartSec);
                      confirmedHwEditedSec = Math.max(
                        spanHit.span.editedStartSec,
                        Math.min(spanHit.span.editedEndSec, hwEdited)
                      );
                    } else {
                      confirmedHwEditedSec = currentPlayheadSec + (h.audio.currentTime - targetSec);
                    }
                    break;
                  }
                }
              }

              if (!hasAnyExpectedTrack && !hasAnyFatalExpectedTrack) {
                this.playStartConfirmed = true;
              } else if (confirmedHwEditedSec !== null) {
                this.playStartConfirmed = true;
                this.seekStallStartPerfMs = 0;
                nextPlayheadSec = confirmedHwEditedSec;
              } else {
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
                if (
                  hasAnyExpectedTrack &&
                  nowPerf - this.playStartPerfMs >= 350 &&
                  nowPerf - this.lastStartupRecalibratePerfMs >= 400
                ) {
                  this.lastStartupRecalibratePerfMs = nowPerf;
                  for (const { tr, h, targetSec } of expectedTracksToRetry) {
                    const el = h.audio;
                    if (
                      el.readyState >= 1 &&
                      !el.seeking &&
                      (Math.abs(el.currentTime - targetSec) > 0.08 || el.ended)
                    ) {
                      this.alignElementForStart(h, tr.id, targetSec, playbackRate);
                    }
                    if ((el.paused || el.ended) && !el.seeking) {
                      h.lastPlayRetryPerfMs = nowPerf;
                      applyPitchPreservingPlaybackRate(el, playbackRate);
                      this.safePlayElement(el, this.playbackGeneration, undefined, {
                        isMainTrackElement: true,
                      });
                    }
                  }
                }
                if (hasAnyExpectedTrack && nowPerf - this.playStartPerfMs >= 4000) {
                  this.emitPlaybackErrorOnce(
                    'startup_stall',
                    '⏳ 音频缓冲加载较慢，游标已等待声音就绪后再同步推进'
                  );
                }
              }
            }

            if (
              this.playStartConfirmed &&
              spanHit &&
              this.lastSpanIndex !== spanHit.span.spanIndex
            ) {
              // 跨切点进入新 span 时先锁住游标，待 syncMultiTrackPlayback 发起新片段对齐后再随声推进
              nextPlayheadSec = currentPlayheadSec;
              holdingForAudio = true;
            }

            // 2. 连续播放阶段：若硬件缓冲/seek 阻断则保持游标等待（不盲目放行），就绪后与真实声音双向锁定
            if (
              this.playStartConfirmed &&
              spanHit &&
              this.lastSpanIndex === spanHit.span.spanIndex &&
              nextPlayheadSec > currentPlayheadSec
            ) {
              const { span } = spanHit;
              const mappedSourceSec =
                span.sourceStartSec + Math.max(0, currentPlayheadSec - span.editedStartSec);
              const anyTrackSeekingOrBuffering = playable.some((t) => {
                if (t.muted || (anySolo && !t.solo)) return false;
                const h = this.trackElements.get(t.id);
                if (!h || h.failedFatal) return false;
                const effOffset =
                  state.recordingMode === 'same_room_sync' ? 0 : (t.syncOffsetMs || 0) / 1000;
                const rawTargetSec = mappedSourceSec - effOffset;
                if (rawTargetSec < -0.005) return false;
                const decodedDurSec =
                  h.audio.duration && Number.isFinite(h.audio.duration) && h.audio.duration > 0.1
                    ? h.audio.duration
                    : t.durationMs && t.durationMs > 100
                    ? t.durationMs / 1000
                    : Infinity;
                if (Math.max(0, rawTargetSec) >= decodedDurSec - 0.05) return false;
                return h.audio.seeking || h.audio.readyState < 2 || h.audio.paused;
              });
              const hasAnyReadyPlayingTrack = playable.some((t) => {
                if (t.muted || (anySolo && !t.solo)) return false;
                const h = this.trackElements.get(t.id);
                return (
                  h &&
                  !h.failedFatal &&
                  !h.audio.paused &&
                  !h.audio.ended &&
                  !h.audio.seeking &&
                  h.audio.readyState >= 2
                );
              });

              if (!hasAnyReadyPlayingTrack && anyTrackSeekingOrBuffering) {
                if (this.seekStallStartPerfMs === 0) {
                  this.seekStallStartPerfMs = nowPerf;
                }
                nextPlayheadSec = currentPlayheadSec;
                holdingForAudio = true;
                if (nowPerf - this.lastStallRecalibratePerfMs >= 450) {
                  this.lastStallRecalibratePerfMs = nowPerf;
                  for (const t of playable) {
                    if (t.muted || (anySolo && !t.solo)) continue;
                    const h = this.trackElements.get(t.id);
                    if (!h || h.failedFatal) continue;
                    const effOffset =
                      state.recordingMode === 'same_room_sync' ? 0 : (t.syncOffsetMs || 0) / 1000;
                    const rawTargetSec = mappedSourceSec - effOffset;
                    if (rawTargetSec < -0.005) continue;
                    const targetSec = Math.max(0, rawTargetSec);
                    const el = h.audio;
                    if (
                      el.readyState >= 1 &&
                      !el.seeking &&
                      (Math.abs(el.currentTime - targetSec) > 0.15 || el.ended)
                    ) {
                      this.seekHolderOnSpliceOnly(h, targetSec, true);
                    }
                    if ((el.paused || el.ended) && !el.seeking) {
                      h.lastPlayRetryPerfMs = nowPerf;
                      applyPitchPreservingPlaybackRate(el, playbackRate);
                      this.safePlayElement(el, this.playbackGeneration, undefined, {
                        isMainTrackElement: true,
                      });
                    }
                  }
                }
              } else {
                this.seekStallStartPerfMs = 0;
              }

              const insideSafeBody =
                !holdingForAudio &&
                currentPlayheadSec >= span.editedStartSec &&
                currentPlayheadSec <= span.editedEndSec - 0.02;
              if (insideSafeBody) {
                const activeClockTrack = playable
                  .filter((t) => {
                    const h = this.trackElements.get(t.id);
                    return (
                      h &&
                      !h.failedFatal &&
                      !h.audio.paused &&
                      !h.audio.ended &&
                      !h.audio.seeking &&
                      h.audio.readyState >= 2
                    );
                  })
                  .sort(
                    (a, b) =>
                      (a.muted ? 1 : 0) - (b.muted ? 1 : 0) ||
                      Math.abs(a.syncOffsetMs || 0) - Math.abs(b.syncOffsetMs || 0)
                  )[0];

                if (activeClockTrack) {
                  const holder = this.trackElements.get(activeClockTrack.id);
                  if (holder) {
                    const el = holder.audio;
                    const offsetSec =
                      state.recordingMode === 'same_room_sync'
                        ? 0
                        : (activeClockTrack.syncOffsetMs || 0) / 1000;
                    const actualSourceSec = el.currentTime + offsetSec;
                    const sourceOffset = actualSourceSec - span.sourceStartSec;
                    if (sourceOffset >= -0.02 && actualSourceSec <= span.sourceEndSec + 0.02) {
                      const hwEditedSec = span.editedStartSec + sourceOffset;
                      const clampedHwEditedSec = Math.max(
                        span.editedStartSec,
                        Math.min(span.editedEndSec, hwEditedSec)
                      );
                      const drift = clampedHwEditedSec - nextPlayheadSec;
                      const rateScale = Math.max(1, playbackRate);
                      if (Math.abs(drift) > 0.012 * rateScale) {
                        if (drift > 0.04 * rateScale || drift < -0.025 * rateScale) {
                          // 真实声音超前或游标超前 >25ms*rate：直接双向对齐到真实播放位置
                          nextPlayheadSec = clampedHwEditedSec;
                        } else {
                          nextPlayheadSec = Math.max(
                            span.editedStartSec,
                            Math.min(span.editedEndSec, nextPlayheadSec + drift * 0.75)
                          );
                        }
                      }
                    } else if (Math.abs(actualSourceSec - mappedSourceSec) > 0.18) {
                      // 硬件播放位置已偏离当前有效片段且超出容差，暂停游标推进并触发强制重校准
                      nextPlayheadSec = currentPlayheadSec;
                      holdingForAudio = true;
                      this.forceSeekPending = true;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    if (!holdingForAudio && nextPlayheadSec >= timeline.totalEditedDurationSec) {
      if (currentPlayheadSec >= timeline.totalEditedDurationSec - 0.15) {
        return {
          nextPlayheadSec: timeline.totalEditedDurationSec,
          resolved: null,
          playbackConfirmed: this.playStartConfirmed,
          holdingForAudio: false,
        };
      } else {
        nextPlayheadSec = Math.min(
          timeline.totalEditedDurationSec - 0.001,
          currentPlayheadSec + stepSec
        );
      }
    }

    const resolved = this.syncMultiTrackPlayback(state, timeline, nextPlayheadSec, true);
    return {
      nextPlayheadSec,
      resolved,
      playbackConfirmed: this.playStartConfirmed && !holdingForAudio,
      holdingForAudio,
    };
  }

  /**
   * Synchronizes multi-track <audio> elements without interrupting continuous playback:
   * - Never calls preloadTracks() in a hot loop if tracks already exist
   * - Only seeks when crossing an actual edit splice (`spanIndex` change) or manual scrub
   * - Uses lookahead + holdover Auto-Solo smoothing so speech never pumps or chops!
   */
  public syncMultiTrackPlayback(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playheadSec: number,
    isPlaying: boolean
  ): ResolvedPlayheadTarget | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;

    if (!isPlaying || state.tracks.length === 0) {
      this.pauseMultiTrackPlayback();
      return null;
    }

    const playbackRate = Math.max(0.5, Math.min(3.5, state.playbackRate || 1.0));
    this.lastRequestedPlaybackRate = playbackRate;
    const mapped = resolveEditedPlayheadToSource(state, timeline, playheadSec);
    this.lastKnownPlayheadSec = playheadSec;

    const anySolo = state.tracks.some((t) => t.solo) || Boolean(state.introBgm?.solo);

    // Deterministic splice check: ONLY true on initial start, manual user seek, or real cut boundary!
    const crossedCutOrScrub =
      this.forceSeekPending || !this.wasPlaying || mapped.spanIndex !== this.lastSpanIndex;
    if (crossedCutOrScrub) {
      this.htmlAudioLockedSpanIndex = null;
    }

    const playableTracks = selectPlayableTracks(state);
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

    // 1. Transcript-guided lookahead (220ms) + holdover (480ms)
    if (mapped.activeSpeakerId) {
      this.lastHeldSpeakerId = mapped.activeSpeakerId;
      this.speakerHoldUntilPerfMs.set(mapped.activeSpeakerId, nowPerf + 480);
    }
    const shouldEvalAutoSolo =
      crossedCutOrScrub || nowPerf - this.lastAutoSoloEvalPerfMs >= 65;
    if (shouldEvalAutoSolo && playableTracks.length > 1 && state.autoSoloMode !== 'off') {
      this.lastAutoSoloEvalPerfMs = nowPerf;
      const acousticProfiles = this.getAcousticProfiles(state.tracks);
      const lookahead = resolveEditedPlayheadToSource(
        state,
        timeline,
        Math.min(timeline.totalEditedDurationSec, playheadSec + 0.22 * playbackRate)
      );
      if (lookahead.activeSpeakerId) {
        this.speakerHoldUntilPerfMs.set(lookahead.activeSpeakerId, nowPerf + 480);
      }

      // 2. Waveform-Volume-Guided Acoustic Activity Override:
      // If ANY speaker track's real waveform volume shows active speech right now or 140ms ahead,
      // keep that mic open even if ASR missed or mis-timed a word -> zero blank/muffled words!
      if (mapped.sourceSec !== null) {
        const curSrcMs = mapped.sourceSec * 1000;
        const aheadSrcMs = curSrcMs + 140 * playbackRate;
        let loudestActiveId: string | null = null;
        let loudestTrack: SpeakerTrack | undefined;
        let loudestNorm = 0;

        const samples: Array<{ track: SpeakerTrack; id: string; normNow: number; normAhead: number }> = [];
        for (const tr of playableTracks) {
          if (tr.muted || tr.peaks.length === 0) continue;
          const prof = acousticProfiles.get(tr.id);
          const normNow = sampleNormalizedVocalActivity(
            tr,
            prof,
            curSrcMs,
            state.recordingMode,
            55
          );
          const normAhead = sampleNormalizedVocalActivity(
            tr,
            prof,
            aheadSrcMs,
            state.recordingMode,
            55
          );
          samples.push({ track: tr, id: tr.id, normNow, normAhead });
          if (normNow > loudestNorm) {
            loudestNorm = normNow;
            loudestActiveId = tr.id;
            loudestTrack = tr;
          }
        }
        for (const s of samples) {
          // Cross-mic room echo/bleed filter: ignore secondary track residual below 52% of dominant track
          const notBleed = loudestNorm < 0.25 || s.normNow >= loudestNorm * 0.52 || s.normAhead >= loudestNorm * 0.55;
          if (notBleed && (s.normNow >= 0.24 || s.normAhead >= 0.28)) {
            if (
              state.autoSoloMode === 'hard_mute' &&
              loudestTrack &&
              s.id !== loudestTrack.id &&
              loudestNorm >= 0.25
            ) {
              const sim = computeRealtimePointBleedSimilarity(
                loudestTrack,
                s.track,
                curSrcMs,
                state.recordingMode
              );
              if (sim.sufficientData && sim.classification === 'bleed_crosstalk') {
                continue;
              }
            }
            this.speakerHoldUntilPerfMs.set(s.id, nowPerf + 420);
          }
        }
        if (!mapped.activeSpeakerId && loudestActiveId && loudestNorm >= 0.28) {
          this.lastHeldSpeakerId = loudestActiveId;
        }
      }
    }

    const dominantSpeakerId = mapped.activeSpeakerId ?? this.lastHeldSpeakerId;
    const playableAutoGainDbs = playableTracks.map((t) => t.autoGainDb || 0);
    const useProxy = state.proxyEditingEnabled !== false;

    // Dedicated Cold Open multi-track highlight playback (all tracks stay phase-locked at highlight source range)
    const inOrNearColdOpen =
      state.coldOpenEnabled &&
      state.highlights.length > 0 &&
      playheadSec <= timeline.coldOpenDurationSec + 0.8;
    const coldClipWindows = inOrNearColdOpen
      ? resolveColdOpenClipWindows(state.highlights, resolveEffectiveHighlightGapSec(state))
      : [];
    const activeColdHighlight =
      mapped.inColdOpen && !mapped.inIntroOrGapSilence ? mapped.activeHighlight : undefined;
    if (!inOrNearColdOpen) {
      for (const clipHolder of this.coldOpenClipElements.values()) {
        if (!clipHolder.failedFatal && !clipHolder.audio.paused) {
          this.applySlewedVolume(clipHolder, 0, true);
          clipHolder.audio.pause();
        }
      }
    } else {
      if (activeColdHighlight) {
        for (const tr of playableTracks) {
          const clipElemId = `${activeColdHighlight.id}::${tr.id}`;
          const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
          const clipStartSec = Math.max(0, activeColdHighlight.sourceStartMs / 1000 - effOffset);
          // 金句区统一对齐到 -16 LUFS，不受全局 loudnessAligned 开关影响
          const proxyGainDb = resolveProxyGainDb(tr, true);
          const rawBaseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
          const clipKey = `${clipElemId}|${tr.audioUrl ?? ''}|${tr.filePath ?? ''}|${tr.sourceFilePath ?? ''}|${clipStartSec.toFixed(3)}|proxy=${useProxy ? 1 : 0}|gain=${proxyGainDb.toFixed(1)}`;
          const existing = this.coldOpenClipElements.get(clipElemId);
          if (!existing || existing.sourceKey !== clipKey || existing.failedFatal) {
            if (existing) {
              this.disposeHolder(existing);
              this.coldOpenClipElements.delete(clipElemId);
            }
            const previewAudioUrl = appendProxyParamIfEnabled(rawBaseUrl, useProxy, proxyGainDb);
            const created = this.createManagedHolder(
              previewAudioUrl ?? tr.audioUrl,
              tr.filePath,
              `片头金句_${tr.name}`,
              playbackRate,
              false,
              tr.sourceFilePath
            );
            if (created) {
              created.sourceKey = clipKey;
              this.seekHolderOnSpliceOnly(created, clipStartSec, true);
              this.coldOpenClipElements.set(clipElemId, created);
            }
          }
        }
      }
      for (const [clipElemId, clipHolder] of this.coldOpenClipElements.entries()) {
        if (clipHolder.failedFatal) continue;
        const [hlId, trackId] = clipElemId.split('::');
        const clipEl = clipHolder.audio;
        if (!activeColdHighlight || activeColdHighlight.id !== hlId || mapped.sourceSec === null) {
          this.applySlewedVolume(clipHolder, 0, true);
          if (!clipEl.paused) {
            clipEl.pause();
          }
          // Pre-seek upcoming highlight within 0.6s so entry starts instantaneously on cue
          const upcomingWin = coldClipWindows.find((w) => w.highlight.id === hlId);
          if (upcomingWin && upcomingWin.startSec > playheadSec && upcomingWin.startSec - playheadSec <= 0.6) {
            const upTr = state.tracks.find((t) => t.id === trackId);
            const upOffset =
              upTr && state.recordingMode !== 'same_room_sync' ? (upTr.syncOffsetMs || 0) / 1000 : 0;
            const upStartSec = Math.max(0, upcomingWin.highlight.sourceStartMs / 1000 - upOffset);
            this.seekHolderOnSpliceOnly(clipHolder, upStartSec, false, 0.05, 500);
          }
          continue;
        }
        const tr = state.tracks.find((t) => t.id === trackId);
        const effOffset =
          tr && state.recordingMode !== 'same_room_sync' ? (tr.syncOffsetMs || 0) / 1000 : 0;
        const targetClipSec = Math.max(0, mapped.sourceSec - effOffset);
        const masterSrcMs = mapped.sourceSec * 1000;
        const inHighlightTrackMute = Boolean(
          activeColdHighlight.mutedTrackIds?.includes(trackId) ||
            activeColdHighlight.partiallyMutedRanges?.some(
              (pm: HighlightMuteInterval) =>
                pm.trackId === trackId &&
                masterSrcMs >= pm.sourceStartMs &&
                masterSrcMs <= pm.sourceEndMs
            )
        );
        const inExplicitMuteRange = isSourceMsInTrackMuteRange(
          state.trackMuteRanges,
          trackId,
          masterSrcMs
        );
        const isTokenTrackMuted = Boolean(
          mapped.isTrackMuted &&
            !mapped.isMouthClickCleaned &&
            mapped.mutedSpeakerId === trackId
        );
        const rawBaseUrl = tr
          ? normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false)
          : undefined;
        const dominantColdSpeakerId = mapped.activeSpeakerId ?? activeColdHighlight.speakerId;
        const trackRecentlyOrSoonSpeaking =
          (this.speakerHoldUntilPerfMs.get(trackId) ?? 0) > nowPerf;
        const activeOvForTrack = findActiveOverlapForTrackBySourceMs(
          timeline.overlapRegions,
          trackId,
          masterSrcMs,
          40,
          80
        );
        const clipGain = tr
          ? computePreviewVocalTrackGain({
              track: tr,
              playableAutoGainDbs,
              playableTrackCount: playableTracks.length,
              loudnessAligned: true,
              hasBakedProxyGain: hasServerBakedProxyGain(rawBaseUrl, useProxy, true),
              anySolo,
              autoSoloMode: state.autoSoloMode,
              duckAttenuationDb: state.duckAttenuationDb,
              recordingMode: state.recordingMode,
              dominantSpeakerId: dominantColdSpeakerId,
              trackRecentlyOrSoonSpeaking,
              activeOverlap: activeOvForTrack,
              isBleeped: mapped.isBleeped,
              inHighlightTrackMute,
              inExplicitMuteRange,
              isTokenTrackMuted,
            })
          : 0.0;
        const isPrimaryHlTrack = trackId === activeColdHighlight.speakerId;
        applyPitchPreservingPlaybackRate(clipEl, playbackRate);
        this.seekHolderOnSpliceOnly(
          clipHolder,
          targetClipSec,
          crossedCutOrScrub,
          isPrimaryHlTrack ? 0.18 : 0.25,
          isPrimaryHlTrack ? 900 : 1200
        );
        this.applySlewedVolume(
          clipHolder,
          clipGain,
          !this.wasPlaying || this.forceSeekPending || mapped.isBleeped
        );
        if ((clipEl.paused || clipEl.ended) && nowPerf - clipHolder.lastPlayRetryPerfMs > 240) {
          clipHolder.lastPlayRetryPerfMs = nowPerf;
          this.safePlayElement(clipEl, this.playbackGeneration);
        }
      }
    }

    // 选用稳定的主时钟音轨（不随发言人切换而跳变，避免主副轨角色互换引发 Seek 抖动和回音）
    const primarySyncTrack = pickPrimarySyncTrack(playableTracks);
    const primarySyncTrackId = primarySyncTrack?.id;
    let primaryActualSourceSec: number | null = null;
    if (
      !crossedCutOrScrub &&
      primarySyncTrack &&
      primarySyncTrackId &&
      !primarySyncTrack.muted &&
      mapped.sourceSec !== null &&
      !mapped.inColdOpen &&
      !mapped.inIntroOrGapSilence
    ) {
      const pHolder = this.trackElements.get(primarySyncTrackId);
      if (
        pHolder &&
        !pHolder.failedFatal &&
        !pHolder.audio.paused &&
        !pHolder.audio.seeking &&
        pHolder.audio.readyState >= 2
      ) {
        const pOffset =
          state.recordingMode === 'same_room_sync'
            ? 0
            : (primarySyncTrack.syncOffsetMs || 0) / 1000;
        const cand = pHolder.audio.currentTime + pOffset;
        if (Math.abs(cand - mapped.sourceSec) <= 0.35) {
          primaryActualSourceSec = cand;
        }
      }
    }

    const lockedOnHtmlAudioForSpan =
      this.htmlAudioLockedSpanIndex !== null &&
      this.htmlAudioLockedSpanIndex === mapped.spanIndex &&
      !crossedCutOrScrub;

    const canUseWebAudioMain =
      useProxy &&
      !lockedOnHtmlAudioForSpan &&
      !mapped.inColdOpen &&
      !mapped.inIntroOrGapSilence &&
      mapped.sourceSec !== null &&
      this.trySyncWebAudioMainTracks(
        state,
        timeline,
        playableTracks,
        mapped,
        mapped.sourceSec,
        playheadSec,
        playbackRate,
        crossedCutOrScrub,
        anySolo,
        dominantSpeakerId,
        playableAutoGainDbs,
        nowPerf
      );

    if (canUseWebAudioMain) {
      this.awaitingWebAudioResume = false;
      this.awaitingWebAudioChunkDecode = false;
      this.htmlAudioLockedSpanIndex = null;
      // 确保主播放期间不存在残留的悬停速览或 <audio> 主轨/冷开场音轨同时发声
      this.mainElementSeekGen += 1;
      this.stopSkim(true);
      for (const entry of this.trackElements.values()) {
        entry.audio.volume = 0;
        if (!entry.audio.paused) {
          entry.audio.pause();
        }
      }
      if (!inOrNearColdOpen) {
        for (const clipHolder of this.coldOpenClipElements.values()) {
          if (!clipHolder.audio.paused) {
            this.applySlewedVolume(clipHolder, 0, true);
            clipHolder.audio.pause();
          }
        }
      }
      // 依然保留 BGM / 辅助轨同步
      this.syncTimelineAuxBeds(
        state,
        timeline,
        playheadSec,
        playbackRate,
        mapped,
        anySolo,
        crossedCutOrScrub,
        dominantSpeakerId,
        coldClipWindows,
        nowPerf
      );
      this.syncContinuousBleepTone(Boolean(mapped.isBleeped && !mapped.inIntroOrGapSilence));
      this.wasPlaying = true;
      this.forceSeekPending = false;
      this.lastSpanIndex = mapped.spanIndex;
      return mapped;
    }

    const stillWaitingWebAudioResume =
      this.awaitingWebAudioResume &&
      Boolean(this.ctx && this.ctx.state !== 'running') &&
      nowPerf - this.playStartPerfMs < 280;
    const stillWaitingChunkDecode =
      this.awaitingWebAudioChunkDecode && nowPerf - this.playStartPerfMs < 260;
    if (stillWaitingWebAudioResume || stillWaitingChunkDecode) {
      return mapped;
    }
    this.awaitingWebAudioChunkDecode = false;

    const wasUsingWebAudioMain = this.activeWebAudioMainTracks.size > 0;
    this.stopSkim(true);
    this.stopWebAudioMainTracks(true);
    if (wasUsingWebAudioMain) {
      this.playStartConfirmed = false;
      this.playStartPerfMs = nowPerf;
      this.lastStartupRecalibratePerfMs = nowPerf;
      this.trackStartBaselineSec.clear();
      this.trackStartTargetSec.clear();
    }

    for (const tr of playableTracks) {
      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const rawBaseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      const sourceKey = `${tr.audioUrl ?? ''}|${tr.filePath ?? ''}|${tr.sourceFilePath ?? ''}|proxy=${useProxy ? 1 : 0}|gain=${proxyGainDb.toFixed(1)}`;
      let holder = this.trackElements.get(tr.id);
      if (!holder || holder.sourceKey !== sourceKey) {
        if (holder) this.disposeHolder(holder);
        const previewAudioUrl = appendProxyParamIfEnabled(
          rawBaseUrl,
          useProxy,
          proxyGainDb
        );
        const created = this.createManagedHolder(
          previewAudioUrl ?? tr.audioUrl,
          tr.filePath,
          tr.name,
          playbackRate,
          false,
          tr.sourceFilePath,
          true
        );
        if (!created) continue;
        created.sourceKey = sourceKey;
        holder = created;
        this.trackElements.set(tr.id, holder);
      }
      if (holder.failedFatal) continue;

      const audioEl = holder.audio;

      if (mapped.inColdOpen || mapped.sourceSec === null || mapped.inIntroOrGapSilence) {
        applyPitchPreservingPlaybackRate(audioEl, playbackRate);
        this.applySlewedVolume(holder, 0, !this.wasPlaying);
        // 静默区间保持音量为 0，不强行 pause audioEl，防止失去用户手势授权导致后续切回人声时被浏览器自动播放策略拦截
        continue;
      }

      const effectiveOffsetSec =
        state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
      const isPrimarySyncTrack = tr.id === primarySyncTrackId;
      // 副轨直接锁定主轨真实 <audio>.currentTime，消除浏览器解码/Seek 偏差导致的跨轨回音
      const baseSourceSec =
        !isPrimarySyncTrack && primaryActualSourceSec !== null
          ? primaryActualSourceSec
          : mapped.sourceSec;
      const rawTargetTrackSec = baseSourceSec - effectiveOffsetSec;
      if (rawTargetTrackSec < -0.005) {
        applyPitchPreservingPlaybackRate(audioEl, playbackRate);
        this.applySlewedVolume(holder, 0, true);
        if (!audioEl.paused) {
          audioEl.pause();
        }
        continue;
      }
      const targetTrackSec = Math.max(0, rawTargetTrackSec);

      if (
        isPrimarySyncTrack ||
        primaryActualSourceSec === null ||
        audioEl.paused ||
        audioEl.seeking ||
        crossedCutOrScrub ||
        Math.abs(playbackRate - 1.0) > 0.02
      ) {
        applyPitchPreservingPlaybackRate(audioEl, playbackRate);
      } else {
        // PLL 相位锁定（节流 + 10ms~25ms 区间）：紧锁主轨相位，消除多轨不同步产生的回声，同时避免每帧重置 WSOLA
        const signedDrift = targetTrackSec - audioEl.currentTime;
        if (Math.abs(signedDrift) <= 0.01) {
          applyPitchPreservingPlaybackRate(audioEl, playbackRate);
        } else if (Math.abs(signedDrift) < 0.08 && nowPerf - this.lastPllAdjustPerfMs >= 120) {
          this.lastPllAdjustPerfMs = nowPerf;
          const nudge = Math.max(-0.035, Math.min(0.035, signedDrift * 1.2));
          applyPitchPreservingPlaybackRate(audioEl, playbackRate * (1 + nudge));
        } else if (Math.abs(signedDrift) >= 0.08) {
          applyPitchPreservingPlaybackRate(audioEl, playbackRate);
        }
      }

      const masterSrcMs = mapped.sourceSec * 1000;
      const inExplicitMuteRange = isSourceMsInTrackMuteRange(
        state.trackMuteRanges,
        tr.id,
        masterSrcMs
      );
      const trackRecentlyOrSoonSpeaking =
        (this.speakerHoldUntilPerfMs.get(tr.id) ?? 0) > nowPerf;
      const activeOvForTrack = findActiveOverlapForTrack(
        timeline.overlapRegions,
        tr.id,
        playheadSec,
        0.04,
        0.08
      );
      const gain = computePreviewVocalTrackGain({
        track: tr,
        playableAutoGainDbs,
        playableTrackCount: playableTracks.length,
        loudnessAligned: state.loudnessAligned,
        hasBakedProxyGain: hasServerBakedProxyGain(rawBaseUrl, useProxy, state.loudnessAligned),
        anySolo,
        autoSoloMode: state.autoSoloMode,
        duckAttenuationDb: state.duckAttenuationDb,
        recordingMode: state.recordingMode,
        dominantSpeakerId,
        trackRecentlyOrSoonSpeaking,
        activeOverlap: activeOvForTrack,
        isBleeped: mapped.isBleeped,
        inExplicitMuteRange,
        isTokenTrackMuted: Boolean(
          mapped.isTrackMuted &&
            !mapped.isMouthClickCleaned &&
            mapped.mutedSpeakerId === tr.id
        ),
      });

      // 跨切点时主同步轨及任意漂移 >40ms 的音轨必须立即 seek，连续播放漂移超过阈值即时校准；
      // 但在起播保护期内（首帧未确认出声前 < 1.5s），跳过非强制漂移校准 seek，防止刚出声被二次 re-seek 切断
      const inStartupGrace =
        !this.playStartConfirmed &&
        !crossedCutOrScrub &&
        nowPerf - this.playStartPerfMs < 1500;
      const needsStartBaselineAlign =
        !this.playStartConfirmed &&
        (this.forceSeekPending ||
          wasUsingWebAudioMain ||
          !this.trackStartBaselineSec.has(tr.id));
      const shouldForceSpliceSeek =
        this.forceSeekPending ||
        !this.wasPlaying ||
        wasUsingWebAudioMain ||
        (crossedCutOrScrub &&
          (isPrimarySyncTrack ||
            gain > 0.05 ||
            Math.abs(audioEl.currentTime - targetTrackSec) > 0.04));
      const inRateChangeGrace = nowPerf - this.lastRateChangePerfMs < 700;
      const skipPrimaryRateChangeSeek =
        isPrimarySyncTrack &&
        !shouldForceSpliceSeek &&
        !audioEl.paused &&
        !audioEl.seeking &&
        audioEl.readyState >= 2 &&
        inRateChangeGrace;
      if (needsStartBaselineAlign) {
        this.alignElementForStart(holder, tr.id, targetTrackSec, playbackRate);
      } else if ((!inStartupGrace || shouldForceSpliceSeek) && !skipPrimaryRateChangeSeek) {
        const secondaryContinuousDriftSec =
          primaryActualSourceSec !== null ? 0.08 : 0.22;
        const secondaryCooldownMs =
          primaryActualSourceSec !== null ? 450 : 500;
        this.seekHolderOnSpliceOnly(
          holder,
          targetTrackSec,
          shouldForceSpliceSeek,
          isPrimarySyncTrack
            ? 0.25 * Math.max(1, playbackRate)
            : gain > 0.05
            ? secondaryContinuousDriftSec
            : 0.25,
          isPrimarySyncTrack ? 400 : secondaryCooldownMs
        );
      }
      this.applySlewedVolume(
        holder,
        gain,
        !this.wasPlaying || this.forceSeekPending || mapped.isBleeped
      );

      const decodedDurSec =
        audioEl.duration && Number.isFinite(audioEl.duration) && audioEl.duration > 0.1
          ? audioEl.duration
          : tr.durationMs && tr.durationMs > 100
          ? tr.durationMs / 1000
          : Infinity;

      if (
        (audioEl.paused || audioEl.ended) &&
        targetTrackSec < decodedDurSec - 0.05 &&
        (crossedCutOrScrub || wasUsingWebAudioMain || nowPerf - holder.lastPlayRetryPerfMs > 240)
      ) {
        holder.lastPlayRetryPerfMs = nowPerf;
        if (
          !needsStartBaselineAlign &&
          !audioEl.seeking &&
          (audioEl.ended || Math.abs(audioEl.currentTime - targetTrackSec) > 0.015)
        ) {
          try {
            audioEl.currentTime = targetTrackSec;
          } catch {
            // ignore
          }
        }
        this.safePlayElement(
          audioEl,
          this.playbackGeneration,
          (err) => {
            if (String(err).includes('NotAllowedError')) {
              this.emitPlaybackErrorOnce(
                `autoplay_${tr.id}`,
                '🔊 浏览器拦截了自动播放，请再次点击播放按钮解锁音频输出'
              );
            }
          },
          { isMainTrackElement: true }
        );
      }
    }

    this.syncTimelineAuxBeds(
      state,
      timeline,
      playheadSec,
      playbackRate,
      mapped,
      anySolo,
      crossedCutOrScrub,
      dominantSpeakerId,
      coldClipWindows,
      nowPerf
    );

    this.syncContinuousBleepTone(Boolean(mapped.isBleeped && !mapped.inIntroOrGapSilence));
    if (
      this.playStartConfirmed &&
      !mapped.inColdOpen &&
      !mapped.inIntroOrGapSilence &&
      mapped.sourceSec !== null
    ) {
      this.htmlAudioLockedSpanIndex = mapped.spanIndex;
    }
    this.wasPlaying = true;
    this.forceSeekPending = false;
    this.lastSpanIndex = mapped.spanIndex;
    return mapped;
  }

  private stretchedChunkCache = new Map<string, AudioBuffer>();

  private getOrCreateStretchedChunk(
    ctx: AudioContext,
    chunkUrl: string,
    rawBuf: AudioBuffer,
    playbackRate: number
  ): { buf: AudioBuffer; effectiveRate: number; requestedRate: number } {
    const safeRate = Math.max(0.5, Math.min(3.5, playbackRate || 1.0));
    if (Math.abs(safeRate - 1.0) <= 0.015) {
      return { buf: rawBuf, effectiveRate: 1.0, requestedRate: 1.0 };
    }
    const rateKey = safeRate.toFixed(2);
    const requestedRate = Number(rateKey);
    const cacheKey = `${chunkUrl}|${rateKey}`;
    const cached = this.stretchedChunkCache.get(cacheKey);
    if (cached) {
      this.stretchedChunkCache.delete(cacheKey);
      this.stretchedChunkCache.set(cacheKey, cached);
      const effectiveRate =
        rawBuf.length > 0 && cached.length > 0 ? rawBuf.length / cached.length : requestedRate;
      return { buf: cached, effectiveRate, requestedRate };
    }

    const stretched = timeStretchAudioBufferWsola(ctx, rawBuf, requestedRate);
    this.stretchedChunkCache.set(cacheKey, stretched);
    const MAX_STRETCHED_CHUNKS = 16;
    while (this.stretchedChunkCache.size > MAX_STRETCHED_CHUNKS) {
      const oldestKey = this.stretchedChunkCache.keys().next().value;
      if (!oldestKey || oldestKey === cacheKey) break;
      this.stretchedChunkCache.delete(oldestKey);
    }
    const effectiveRate =
      rawBuf.length > 0 && stretched.length > 0 ? rawBuf.length / stretched.length : requestedRate;
    return { buf: stretched, effectiveRate, requestedRate };
  }

  private lastRequestedPlaybackRate = 1.0;
  private lastRateChangePerfMs = 0;
  private prewarmStretchQueue = new Set<string>();
  private prewarmStretchOrder: Array<{
    ctx: AudioContext;
    chunkUrl: string;
    rate: number;
    cacheKey: string;
  }> = [];
  private prewarmStretchTimer: ReturnType<typeof setTimeout> | null = null;

  private clearPrewarmStretchQueue(): void {
    if (this.prewarmStretchTimer !== null) {
      clearTimeout(this.prewarmStretchTimer);
      this.prewarmStretchTimer = null;
    }
    this.prewarmStretchQueue.clear();
    this.prewarmStretchOrder = [];
  }

  private pumpPrewarmStretchQueue(): void {
    this.prewarmStretchTimer = null;
    while (this.prewarmStretchOrder.length > 0) {
      const next = this.prewarmStretchOrder.shift()!;
      this.prewarmStretchQueue.delete(next.cacheKey);
      if (!this.wasPlaying || this.ctx !== next.ctx) continue;
      if (this.stretchedChunkCache.has(next.cacheKey)) continue;
      const buf = this.decodedAuxBuffers.get(next.chunkUrl);
      if (!buf) continue;
      this.getOrCreateStretchedChunk(next.ctx, next.chunkUrl, buf, next.rate);
      break;
    }
    if (this.prewarmStretchOrder.length > 0 && this.wasPlaying) {
      if (typeof setTimeout === 'function') {
        this.prewarmStretchTimer = setTimeout(() => this.pumpPrewarmStretchQueue(), 12);
      } else {
        this.pumpPrewarmStretchQueue();
      }
    }
  }

  private scheduleStretchedChunkPrewarm(
    ctx: AudioContext,
    chunkUrl: string | undefined,
    playbackRate: number
  ): void {
    const safeRate = Math.max(0.5, Math.min(3.5, playbackRate || 1.0));
    if (Math.abs(safeRate - 1.0) <= 0.015 || !chunkUrl) return;
    const rawBuf = this.decodedAuxBuffers.get(chunkUrl);
    if (!rawBuf) return;
    const rateKey = safeRate.toFixed(2);
    const cacheKey = `${chunkUrl}|${rateKey}`;
    if (this.stretchedChunkCache.has(cacheKey) || this.prewarmStretchQueue.has(cacheKey)) {
      return;
    }
    this.prewarmStretchQueue.add(cacheKey);
    this.prewarmStretchOrder.push({ ctx, chunkUrl, rate: safeRate, cacheKey });
    if (this.prewarmStretchTimer === null) {
      if (typeof setTimeout === 'function') {
        this.prewarmStretchTimer = setTimeout(() => this.pumpPrewarmStretchQueue(), 12);
      } else {
        this.pumpPrewarmStretchQueue();
      }
    }
  }

  private activeWebAudioMainTracks: Map<
    string,
    {
      source: AudioBufferSourceNode;
      gainNode: GainNode;
      chunkIdx: number;
      chunkUrl: string;
      playbackRate: number;
      requestedRate?: number;
      startedCtxTime: number;
      startedInChunkSec: number;
      startedSilent?: boolean;
      spanIndex: number;
      spanEndEditedSec: number;
      spanEndCtxTime: number;
      fadeOutLocked?: boolean;
      lastDriftResyncPerfMs?: number;
      prevRateSegments?: Array<{
        startedCtxTime: number;
        startedInChunkSec: number;
        playbackRate: number;
        endCtxTime: number;
      }>;
    }
  > = new Map();

  private scheduledNextSpanTracks: Map<
    string,
    {
      source: AudioBufferSourceNode;
      gainNode: GainNode;
      chunkIdx: number;
      chunkUrl: string;
      playbackRate: number;
      requestedRate?: number;
      startedCtxTime: number;
      startedInChunkSec: number;
      startedSilent?: boolean;
      spanIndex: number;
      spanEndEditedSec: number;
      spanEndCtxTime: number;
    }
  > = new Map();
  private scheduledNextSpanIndex: number | null = null;

  private computeWebAudioEntryInChunkSec(
    entry: {
      startedCtxTime: number;
      startedInChunkSec: number;
      playbackRate: number;
      prevRateSegments?: Array<{
        startedCtxTime: number;
        startedInChunkSec: number;
        playbackRate: number;
        endCtxTime: number;
      }>;
    },
    ctxTimeSec: number
  ): number {
    if (
      ctxTimeSec < entry.startedCtxTime &&
      entry.prevRateSegments &&
      entry.prevRateSegments.length > 0
    ) {
      for (let i = 0; i < entry.prevRateSegments.length; i++) {
        const seg = entry.prevRateSegments[i];
        if (ctxTimeSec < seg.endCtxTime) {
          return seg.startedInChunkSec + Math.max(0, ctxTimeSec - seg.startedCtxTime) * seg.playbackRate;
        }
      }
      return entry.startedInChunkSec;
    }
    return entry.startedInChunkSec + Math.max(0, ctxTimeSec - entry.startedCtxTime) * entry.playbackRate;
  }

  private clearScheduledNextSpanTracks(immediate = true): void {
    if (this.scheduledNextSpanTracks.size === 0) {
      this.scheduledNextSpanIndex = null;
      return;
    }
    const ctx = this.ctx;
    const entries = Array.from(this.scheduledNextSpanTracks.values());
    this.scheduledNextSpanTracks.clear();
    this.scheduledNextSpanIndex = null;
    for (const entry of entries) {
      this.retireSkimTrack(entry, ctx, 0.008, immediate);
    }
  }

  private stopWebAudioMainTracks(immediate = false): void {
    this.clearScheduledNextSpanTracks(true);
    if (this.activeWebAudioMainTracks.size === 0) return;
    const ctx = this.ctx;
    const entries = Array.from(this.activeWebAudioMainTracks.values());
    this.activeWebAudioMainTracks.clear();
    for (const entry of entries) {
      this.retireSkimTrack(entry, ctx, 0.012, immediate);
    }
  }

  private trySyncWebAudioMainTracks(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playableTracks: SpeakerTrack[],
    mapped: ResolvedPlayheadTarget,
    sourceSec: number,
    playheadSec: number,
    playbackRate: number,
    crossedCutOrScrub: boolean,
    anySolo: boolean,
    dominantSpeakerId: string | null,
    playableAutoGainDbs: number[],
    nowPerf: number
  ): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state !== 'running') {
      void ctx.resume();
      this.stopWebAudioMainTracks(true);
      return false;
    }
    if (!this.isWebAudioContextHealthy(ctx, nowPerf)) {
      this.stopWebAudioMainTracks(true);
      return false;
    }

    const preloadTriggerInChunkSec = Math.max(
      6,
      SKIM_CHUNK_DURATION_SEC - 12 * Math.max(1, playbackRate)
    );
    const curSpanHit = findBodyPlaybackSpan(timeline.playbackSpans, playheadSec);
    const nextSpan =
      curSpanHit && curSpanHit.arrayIdx + 1 < timeline.playbackSpans.length
        ? timeline.playbackSpans[curSpanHit.arrayIdx + 1]
        : null;
    const shouldPreloadNextSpan =
      Boolean(nextSpan) &&
      Boolean(curSpanHit) &&
      curSpanHit!.span.editedEndSec - playheadSec <= 8 * Math.max(1, playbackRate);

    // Verify all non-muted tracks' current 30s chunk is decoded (pre-fetching any missing chunks)
    let allReady = true;
    for (const tr of playableTracks) {
      if (tr.muted || (anySolo && !tr.solo)) continue;
      const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
      const rawTrAbsSec = sourceSec - effOffset;
      if (rawTrAbsSec < -0.005) continue;
      const trAbsSec = Math.max(0, rawTrAbsSec);
      const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      const isProxy = isProxyStreamUrl(baseUrl);
      const chunkIdx = isProxy
        ? Math.max(0, Math.floor(trAbsSec / SKIM_CHUNK_DURATION_SEC))
        : 0;
      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const chunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx, proxyGainDb);
      if (!chunkUrl || !this.decodedAuxBuffers.has(chunkUrl)) {
        this.preloadDecodedUrl(chunkUrl);
        allReady = false;
      } else if (isProxy) {
        const inChunkPosSec = trAbsSec - chunkIdx * SKIM_CHUNK_DURATION_SEC;
        if (chunkIdx > 0 && inChunkPosSec < 8) {
          const prevChunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx - 1, proxyGainDb);
          this.preloadDecodedUrl(prevChunkUrl);
          this.scheduleStretchedChunkPrewarm(ctx, prevChunkUrl, playbackRate);
        }
        if (inChunkPosSec > preloadTriggerInChunkSec) {
          const nextChunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx + 1, proxyGainDb);
          this.preloadDecodedUrl(nextChunkUrl);
          this.scheduleStretchedChunkPrewarm(ctx, nextChunkUrl, playbackRate);
        }
        if (shouldPreloadNextSpan && nextSpan) {
          const nextTrAbsSec = Math.max(0, nextSpan.sourceStartSec - effOffset);
          const nextChunkIdx = Math.max(0, Math.floor(nextTrAbsSec / SKIM_CHUNK_DURATION_SEC));
          if (nextChunkIdx !== chunkIdx) {
            const nextSpanChunkUrl = appendProxyChunkUrl(baseUrl, nextChunkIdx, proxyGainDb);
            this.preloadDecodedUrl(nextSpanChunkUrl);
            this.scheduleStretchedChunkPrewarm(ctx, nextSpanChunkUrl, playbackRate);
          }
        }
      }
    }
    if (!allReady) return false;

    const now = ctx.currentTime;
    const masterSrcMs = sourceSec * 1000;
    const activeIds = new Set<string>();
    let expectedAudibleTracks = 0;

    // 切点样本级预排期晋升：若此前已精确在 cutCtxTime 预调度下一 span，则直接无损接管，0ms 泄漏与吞字头
    if (
      crossedCutOrScrub &&
      !this.forceSeekPending &&
      this.scheduledNextSpanIndex === mapped.spanIndex &&
      this.scheduledNextSpanTracks.size > 0
    ) {
      let allPromotable = true;
      let expectedPromoteCount = 0;
      for (const tr of playableTracks) {
        if (tr.muted || (anySolo && !tr.solo)) continue;
        const effOffset =
          state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
        const rawTargetAbsSec = sourceSec - effOffset;
        if (rawTargetAbsSec < -0.005) continue;
        const targetAbsSec = Math.max(0, rawTargetAbsSec);
        const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
        const isProxy = isProxyStreamUrl(baseUrl);
        const chunkIdx = isProxy
          ? Math.max(0, Math.floor(targetAbsSec / SKIM_CHUNK_DURATION_SEC))
          : 0;
        const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
        const chunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx, proxyGainDb);
        const sched = this.scheduledNextSpanTracks.get(tr.id);
        expectedPromoteCount += 1;
        if (
          !sched ||
          sched.chunkIdx !== chunkIdx ||
          sched.chunkUrl !== chunkUrl ||
          Math.abs((sched.requestedRate ?? sched.playbackRate) - Math.max(0.5, Math.min(3.5, playbackRate || 1.0))) > 0.02 ||
          sched.startedCtxTime > now + 0.28
        ) {
          allPromotable = false;
          break;
        }
      }
      if (allPromotable && expectedPromoteCount > 0) {
        for (const [id, oldEntry] of this.activeWebAudioMainTracks.entries()) {
          if (!oldEntry.fadeOutLocked) {
            this.retireSkimTrack(oldEntry, ctx, 0.006);
          }
          this.activeWebAudioMainTracks.delete(id);
        }
        for (const [id, schedEntry] of this.scheduledNextSpanTracks.entries()) {
          this.activeWebAudioMainTracks.set(id, {
            ...schedEntry,
            fadeOutLocked: false,
          });
        }
        this.scheduledNextSpanTracks.clear();
        this.scheduledNextSpanIndex = null;
        crossedCutOrScrub = false;
      } else {
        this.clearScheduledNextSpanTracks(true);
      }
    } else if (crossedCutOrScrub) {
      this.clearScheduledNextSpanTracks(true);
    }

    type RateSegment = {
      startedCtxTime: number;
      startedInChunkSec: number;
      playbackRate: number;
      endCtxTime: number;
    };
    type PendingWebAudioStart = {
      trackId: string;
      chunkIdx: number;
      chunkUrl: string;
      activeBuf: AudioBuffer;
      effectiveRate: number;
      requestedRate: number;
      rawBufDuration: number;
      effOffset: number;
      stretchedOffsetSec: number;
      inChunkSec: number;
      gain: number;
      lastDriftResyncPerfMs?: number;
      isLiveRateChange: boolean;
      oldEntry?: {
        source: AudioBufferSourceNode;
        gainNode: GainNode;
        startedCtxTime: number;
        startedInChunkSec: number;
        playbackRate: number;
        fadeOutLocked?: boolean;
        prevRateSegments?: RateSegment[];
      };
    };
    const pendingStarts: PendingWebAudioStart[] = [];

    // Pass 1：完成增益计算、WSOLA 拉伸（可能耗时）与已有节点复用，不提前采集调度时间戳
    for (const tr of playableTracks) {
      if (tr.muted || (anySolo && !tr.solo)) {
        const old = this.activeWebAudioMainTracks.get(tr.id);
        if (old) {
          this.activeWebAudioMainTracks.delete(tr.id);
          this.retireSkimTrack(old, ctx, 0.01);
        }
        continue;
      }

      const effOffset = state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
      const rawTargetAbsSec = sourceSec - effOffset;
      if (rawTargetAbsSec < -0.005) {
        const old = this.activeWebAudioMainTracks.get(tr.id);
        if (old) {
          this.activeWebAudioMainTracks.delete(tr.id);
          this.retireSkimTrack(old, ctx, 0.01);
        }
        continue;
      }
      expectedAudibleTracks += 1;
      const targetAbsSec = Math.max(0, rawTargetAbsSec);
      const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      const isProxy = isProxyStreamUrl(baseUrl);
      const chunkIdx = isProxy
        ? Math.max(0, Math.floor(targetAbsSec / SKIM_CHUNK_DURATION_SEC))
        : 0;
      const inChunkSec = targetAbsSec - chunkIdx * SKIM_CHUNK_DURATION_SEC;

      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const chunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx, proxyGainDb);
      const buf = chunkUrl ? this.decodedAuxBuffers.get(chunkUrl) : undefined;
      if (!buf || inChunkSec < 0 || inChunkSec >= buf.duration - 0.02) {
        const old = this.activeWebAudioMainTracks.get(tr.id);
        if (old) {
          this.activeWebAudioMainTracks.delete(tr.id);
          this.retireSkimTrack(old, ctx, 0.01);
        }
        continue;
      }

      // Compute exact track gain (loudness alignment + mute ranges + Auto-Solo ducking)
      const inExplicitMuteRange = isSourceMsInTrackMuteRange(
        state.trackMuteRanges,
        tr.id,
        masterSrcMs
      );
      const trackRecentlyOrSoonSpeaking =
        (this.speakerHoldUntilPerfMs.get(tr.id) ?? 0) > nowPerf;
      const activeOvForTrack = findActiveOverlapForTrack(
        timeline.overlapRegions,
        tr.id,
        playheadSec,
        0.04,
        0.08
      );
      const gain = computePreviewVocalTrackGain({
        track: tr,
        playableAutoGainDbs,
        playableTrackCount: playableTracks.length,
        loudnessAligned: state.loudnessAligned,
        hasBakedProxyGain: hasServerBakedProxyGain(baseUrl, true, state.loudnessAligned),
        anySolo,
        autoSoloMode: state.autoSoloMode,
        duckAttenuationDb: state.duckAttenuationDb,
        recordingMode: state.recordingMode,
        dominantSpeakerId,
        trackRecentlyOrSoonSpeaking,
        activeOverlap: activeOvForTrack,
        isBleeped: mapped.isBleeped,
        inExplicitMuteRange,
        isTokenTrackMuted: Boolean(
          mapped.isTrackMuted &&
            !mapped.isMouthClickCleaned &&
            mapped.mutedSpeakerId === tr.id
        ),
      });

      const { buf: activeBuf, effectiveRate, requestedRate } = this.getOrCreateStretchedChunk(
        ctx,
        chunkUrl!,
        buf,
        playbackRate
      );
      const stretchedOffsetSec = Math.max(
        0,
        Math.min(activeBuf.duration - 0.01, inChunkSec / effectiveRate)
      );

      const existing = this.activeWebAudioMainTracks.get(tr.id);
      let nextDriftResyncPerfMs = existing?.lastDriftResyncPerfMs;
      let isLiveRateChange = false;
      if (existing) {
        const requestedRateDiff =
          Math.abs((existing.requestedRate ?? existing.playbackRate) - requestedRate) > 0.015;
        if (existing.fadeOutLocked && this.scheduledNextSpanIndex !== null) {
          if (!crossedCutOrScrub && !requestedRateDiff) {
            activeIds.add(tr.id);
            continue;
          }
          this.clearScheduledNextSpanTracks(true);
        }
        const audibleNow = this.getAudibleCtxTime(ctx);
        const hasPrevRateSegments = Boolean(
          existing.prevRateSegments && existing.prevRateSegments.length > 0
        );
        const inOutputWarmup = audibleNow < existing.startedCtxTime && !hasPrevRateSegments;
        const expectedInChunk = this.computeWebAudioEntryInChunkSec(existing, audibleNow);
        const drift = Math.abs(inChunkSec - expectedInChunk);
        const driftThreshold = Math.min(0.24, Math.max(0.11, 0.11 * Math.max(1, effectiveRate)));
        const driftCooldownOk = nowPerf - (existing.lastDriftResyncPerfMs ?? 0) >= 600;
        const inStartupDriftGrace = nowPerf - this.playStartPerfMs < 600;
        const inRateChangeGrace = nowPerf - this.lastRateChangePerfMs < 700;
        const driftExceeded =
          !inOutputWarmup &&
          !inStartupDriftGrace &&
          !inRateChangeGrace &&
          drift > driftThreshold &&
          driftCooldownOk;
        isLiveRateChange = Boolean(
          !crossedCutOrScrub &&
            existing.chunkIdx === chunkIdx &&
            existing.chunkUrl === chunkUrl &&
            requestedRateDiff
        );
        const needsResync =
          crossedCutOrScrub ||
          existing.chunkIdx !== chunkIdx ||
          existing.chunkUrl !== chunkUrl ||
          requestedRateDiff ||
          driftExceeded;
        if (!needsResync) {
          if (!existing.fadeOutLocked) {
            if (gain <= 0.0001) {
              existing.gainNode.gain.cancelScheduledValues(now);
              existing.gainNode.gain.setTargetAtTime(0, now, 0.003);
              existing.startedSilent = true;
            } else if (existing.startedSilent || now > existing.startedCtxTime + 0.008) {
              existing.gainNode.gain.cancelScheduledValues(now);
              existing.gainNode.gain.setTargetAtTime(gain, now, 0.015);
              existing.startedSilent = false;
            }
          }
          activeIds.add(tr.id);
          continue;
        }
        if (driftExceeded) {
          nextDriftResyncPerfMs = nowPerf;
        }
        this.activeWebAudioMainTracks.delete(tr.id);
      }

      pendingStarts.push({
        trackId: tr.id,
        chunkIdx,
        chunkUrl: chunkUrl!,
        activeBuf,
        effectiveRate,
        requestedRate,
        rawBufDuration: buf.duration,
        effOffset,
        stretchedOffsetSec,
        inChunkSec,
        gain,
        lastDriftResyncPerfMs: nextDriftResyncPerfMs,
        isLiveRateChange,
        oldEntry: existing,
      });
    }

    // Pass 2：所有 WSOLA 计算完成后，统一采样 ctx.currentTime 并带 12ms 前瞻精确调度，保证多轨同帧起播且 startedCtxTime 准确
    if (pendingStarts.length > 0) {
      if (pendingStarts.some((p) => p.isLiveRateChange)) {
        this.clearScheduledNextSpanTracks(true);
        this.lastRateChangePerfMs = nowPerf;
      }
      const scheduleNow = ctx.currentTime;
      const startAt = scheduleNow + 0.012;
      for (const item of pendingStarts) {
        let actualInChunkSec = item.inChunkSec;
        let actualStretchedOffsetSec = item.stretchedOffsetSec;
        let prevRateSegments: RateSegment[] | undefined;

        if (item.isLiveRateChange && item.oldEntry) {
          let handoffInChunkSec = this.computeWebAudioEntryInChunkSec(item.oldEntry, startAt);
          const maxBufInChunk = Math.max(0, item.rawBufDuration - 0.02);
          let upperBound = maxBufInChunk;
          if (curSpanHit) {
            const spanEndInChunk =
              curSpanHit.span.sourceEndSec -
              item.effOffset -
              item.chunkIdx * SKIM_CHUNK_DURATION_SEC;
            if (spanEndInChunk > 0.02) {
              upperBound = Math.min(maxBufInChunk, spanEndInChunk);
            }
          }
          handoffInChunkSec = Math.max(0, Math.min(upperBound, handoffInChunkSec));
          actualInChunkSec = handoffInChunkSec;
          actualStretchedOffsetSec = Math.max(
            0,
            Math.min(item.activeBuf.duration - 0.01, handoffInChunkSec / item.effectiveRate)
          );

          const retainedPrev = (item.oldEntry.prevRateSegments ?? []).filter(
            (seg) => seg.endCtxTime > scheduleNow - 0.8 && seg.startedCtxTime < startAt
          );
          if (item.oldEntry.startedCtxTime >= startAt) {
            // 快速连续变速时旧节点尚未开始发声，直接丢弃旧节点，仅保留截断到 startAt 的历史段
            prevRateSegments = retainedPrev.map((seg) =>
              seg.endCtxTime > startAt ? { ...seg, endCtxTime: startAt } : seg
            );
            this.retireSkimTrack(item.oldEntry, ctx, 0.004, true);
          } else {
            retainedPrev.push({
              startedCtxTime: item.oldEntry.startedCtxTime,
              startedInChunkSec: item.oldEntry.startedInChunkSec,
              playbackRate: item.oldEntry.playbackRate,
              endCtxTime: startAt,
            });
            prevRateSegments = retainedPrev;
            item.oldEntry.fadeOutLocked = true;
            const xfSec = item.isLiveRateChange ? 0.01 : 0.014;
            try {
              const curVal = Math.max(0.0001, item.oldEntry.gainNode.gain.value);
              const outCurve = buildEqualPowerFadeCurve(curVal, 0.0001, 'out');
              item.oldEntry.gainNode.gain.cancelScheduledValues(startAt);
              applyEqualPowerGainCurve(
                item.oldEntry.gainNode.gain,
                outCurve,
                startAt,
                xfSec,
                0.0001
              );
              item.oldEntry.source.stop(startAt + xfSec + 0.004);
            } catch {
              // Ignore already stopped source
            }
          }
          if (prevRateSegments.length > 4) {
            prevRateSegments = prevRateSegments.slice(-4);
          }
        } else if (item.oldEntry) {
          this.retireSkimTrack(item.oldEntry, ctx, 0.012);
        }

        const source = ctx.createBufferSource();
        source.buffer = item.activeBuf;
        source.playbackRate.value = 1.0;

        const gainNode = ctx.createGain();
        const startedSilent = item.gain <= 0.0001;
        if (startedSilent) {
          gainNode.gain.setValueAtTime(0, startAt);
        } else {
          const inXfSec = item.isLiveRateChange ? 0.01 : 0.014;
          const inCurve = buildEqualPowerFadeCurve(0.0001, item.gain, 'in');
          gainNode.gain.setValueAtTime(0.0001, startAt);
          applyEqualPowerGainCurve(gainNode.gain, inCurve, startAt, inXfSec, item.gain);
        }

        source.connect(gainNode).connect(ctx.destination);
        source.start(startAt, actualStretchedOffsetSec);

        const actualSourceSec =
          item.chunkIdx * SKIM_CHUNK_DURATION_SEC + actualInChunkSec + item.effOffset;
        const actualEditedSec = curSpanHit
          ? curSpanHit.span.editedStartSec + (actualSourceSec - curSpanHit.span.sourceStartSec)
          : playheadSec;

        const entry = {
          source,
          gainNode,
          chunkIdx: item.chunkIdx,
          chunkUrl: item.chunkUrl,
          playbackRate: item.effectiveRate,
          requestedRate: item.requestedRate,
          startedCtxTime: startAt,
          startedInChunkSec: actualInChunkSec,
          startedSilent,
          spanIndex: curSpanHit ? curSpanHit.span.spanIndex : mapped.spanIndex,
          spanEndEditedSec: curSpanHit ? curSpanHit.span.editedEndSec : playheadSec,
          spanEndCtxTime: curSpanHit
            ? startAt + Math.max(0, (curSpanHit.span.editedEndSec - actualEditedSec) / item.effectiveRate)
            : startAt,
          fadeOutLocked: false,
          lastDriftResyncPerfMs: item.lastDriftResyncPerfMs,
          prevRateSegments: prevRateSegments && prevRateSegments.length > 0 ? prevRateSegments : undefined,
        };
        this.activeWebAudioMainTracks.set(item.trackId, entry);
        activeIds.add(item.trackId);

        source.onended = () => {
          if (this.activeWebAudioMainTracks.get(item.trackId) === entry && !entry.fadeOutLocked) {
            this.activeWebAudioMainTracks.delete(item.trackId);
          }
          try {
            source.disconnect();
            gainNode.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        };
      }
    }

    for (const [id, entry] of this.activeWebAudioMainTracks.entries()) {
      if (!activeIds.has(id)) {
        this.activeWebAudioMainTracks.delete(id);
        this.retireSkimTrack(entry, ctx, 0.008);
      }
    }

    if (expectedAudibleTracks > 0 && activeIds.size === 0) {
      this.stopWebAudioMainTracks(true);
      return false;
    }

    // 样本级硬件前瞻切点预排期：按硬件时钟提前 <= 240ms 且下一段 chunk 已解码时，在精确硬件切点停旧起新
    if (
      !crossedCutOrScrub &&
      curSpanHit &&
      nextSpan &&
      Math.abs(nextSpan.editedStartSec - curSpanHit.span.editedEndSec) < 0.05 &&
      this.scheduledNextSpanIndex !== nextSpan.spanIndex
    ) {
      let refTrack: SpeakerTrack | null = null;
      let refEntry:
        | {
            source: AudioBufferSourceNode;
            gainNode: GainNode;
            chunkIdx: number;
            chunkUrl: string;
            playbackRate: number;
            startedCtxTime: number;
            startedInChunkSec: number;
            startedSilent?: boolean;
            spanIndex: number;
            spanEndEditedSec: number;
            spanEndCtxTime: number;
            fadeOutLocked?: boolean;
          }
        | undefined;
      for (const tr of playableTracks) {
        const e = this.activeWebAudioMainTracks.get(tr.id);
        if (e && !e.fadeOutLocked) {
          refTrack = tr;
          refEntry = e;
          break;
        }
      }

      if (refTrack && refEntry) {
        const refEffOffset =
          state.recordingMode === 'same_room_sync' ? 0 : (refTrack.syncOffsetMs || 0) / 1000;
        const endInChunkRef =
          curSpanHit.span.sourceEndSec -
          refEffOffset -
          refEntry.chunkIdx * SKIM_CHUNK_DURATION_SEC;
        const refBuf = this.decodedAuxBuffers.get(refEntry.chunkUrl);
        const rawCutCtxTime =
          refEntry.startedCtxTime +
          (endInChunkRef - refEntry.startedInChunkSec) / refEntry.playbackRate;
        const hwRemainingSec = rawCutCtxTime - ctx.currentTime;
        if (
          refBuf &&
          endInChunkRef > 0 &&
          endInChunkRef <= refBuf.duration + 0.05 &&
          hwRemainingSec > -0.02 &&
          hwRemainingSec <= 0.24
        ) {
          type NextSpanPrepItem = {
            trackId: string;
            chunkIdx: number;
            chunkUrl: string;
            activeBuf: AudioBuffer;
            effectiveRate: number;
            requestedRate: number;
            stretchedOffsetSec: number;
            inChunkSec: number;
            gain: number;
          };
          const nextPrepItems: NextSpanPrepItem[] = [];
          let nextAllReady = true;
          const nextMapped = resolveEditedPlayheadToSource(
            state,
            timeline,
            nextSpan.editedStartSec + 0.001
          );
          const nextDominantSpeakerId = nextMapped.activeSpeakerId ?? dominantSpeakerId;
          const nextSrcMs = nextSpan.sourceStartSec * 1000;

          for (const tr of playableTracks) {
            if (tr.muted || (anySolo && !tr.solo)) continue;
            const effOffset =
              state.recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
            const rawNextAbsSec = nextSpan.sourceStartSec - effOffset;
            if (rawNextAbsSec < -0.005) continue;
            const nextAbsSec = Math.max(0, rawNextAbsSec);
            const nextBaseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
            const nextIsProxy = isProxyStreamUrl(nextBaseUrl);
            const nextChunkIdx = nextIsProxy
              ? Math.max(0, Math.floor(nextAbsSec / SKIM_CHUNK_DURATION_SEC))
              : 0;
            const nextInChunkSec = nextAbsSec - nextChunkIdx * SKIM_CHUNK_DURATION_SEC;
            const nextProxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
            const nextChunkUrl = appendProxyChunkUrl(nextBaseUrl, nextChunkIdx, nextProxyGainDb);
            const nextBuf = nextChunkUrl ? this.decodedAuxBuffers.get(nextChunkUrl) : undefined;
            if (!nextBuf || nextInChunkSec < 0 || nextInChunkSec >= nextBuf.duration - 0.02) {
              if (nextChunkUrl && !nextBuf) {
                this.preloadDecodedUrl(nextChunkUrl);
              }
              nextAllReady = false;
              break;
            }
            const {
              buf: nextActiveBuf,
              effectiveRate: nextEffRate,
              requestedRate: nextReqRate,
            } = this.getOrCreateStretchedChunk(ctx, nextChunkUrl!, nextBuf, playbackRate);
            const nextStretchedOffsetSec = Math.max(
              0,
              Math.min(nextActiveBuf.duration - 0.01, nextInChunkSec / nextEffRate)
            );
            const inExplicitMuteRange = isSourceMsInTrackMuteRange(
              state.trackMuteRanges,
              tr.id,
              nextSrcMs
            );
            const nextTrackSpeaking = nextDominantSpeakerId === tr.id;
            const nextActiveOv = findActiveOverlapForTrack(
              timeline.overlapRegions,
              tr.id,
              nextSpan.editedStartSec + 0.001,
              0.04,
              0.08
            );
            const nextGain = computePreviewVocalTrackGain({
              track: tr,
              playableAutoGainDbs,
              playableTrackCount: playableTracks.length,
              loudnessAligned: state.loudnessAligned,
              hasBakedProxyGain: hasServerBakedProxyGain(nextBaseUrl, true, state.loudnessAligned),
              anySolo,
              autoSoloMode: state.autoSoloMode,
              duckAttenuationDb: state.duckAttenuationDb,
              recordingMode: state.recordingMode,
              dominantSpeakerId: nextDominantSpeakerId,
              trackRecentlyOrSoonSpeaking: nextTrackSpeaking,
              activeOverlap: nextActiveOv,
              isBleeped: nextMapped.isBleeped,
              inExplicitMuteRange,
              isTokenTrackMuted: Boolean(
                nextMapped.isTrackMuted &&
                  !nextMapped.isMouthClickCleaned &&
                  nextMapped.mutedSpeakerId === tr.id
              ),
            });
            nextPrepItems.push({
              trackId: tr.id,
              chunkIdx: nextChunkIdx,
              chunkUrl: nextChunkUrl!,
              activeBuf: nextActiveBuf,
              effectiveRate: nextEffRate,
              requestedRate: nextReqRate,
              stretchedOffsetSec: nextStretchedOffsetSec,
              inChunkSec: nextInChunkSec,
              gain: nextGain,
            });
          }

          if (nextAllReady && nextPrepItems.length > 0) {
            const cutCtxTime = Math.max(ctx.currentTime + 0.006, rawCutCtxTime);
            const availOutSec = Math.max(
              0.008,
              (refBuf.duration - endInChunkRef) / Math.max(0.5, refEntry.playbackRate)
            );
            const nextSpanDurSec = Math.max(
              0.024,
              (nextSpan.editedEndSec - nextSpan.editedStartSec) / Math.max(0.5, playbackRate)
            );
            const xfSec = Math.min(0.036, Math.max(0.008, Math.min(availOutSec, nextSpanDurSec / 3)));

            this.clearScheduledNextSpanTracks(true);
            for (const activeEntry of this.activeWebAudioMainTracks.values()) {
              activeEntry.fadeOutLocked = true;
              try {
                const curVal = Math.max(0.0001, activeEntry.gainNode.gain.value);
                const outCurve = buildEqualPowerFadeCurve(curVal, 0.0001, 'out');
                activeEntry.gainNode.gain.cancelScheduledValues(cutCtxTime);
                applyEqualPowerGainCurve(
                  activeEntry.gainNode.gain,
                  outCurve,
                  cutCtxTime,
                  xfSec,
                  0.0001
                );
                activeEntry.source.stop(cutCtxTime + xfSec + 0.004);
              } catch {
                // Ignore already stopped source
              }
            }

            this.scheduledNextSpanIndex = nextSpan.spanIndex;
            for (const item of nextPrepItems) {
              const source = ctx.createBufferSource();
              source.buffer = item.activeBuf;
              source.playbackRate.value = 1.0;

              const gainNode = ctx.createGain();
              const startedSilent = item.gain <= 0.0001;
              if (startedSilent) {
                gainNode.gain.setValueAtTime(0, cutCtxTime);
              } else {
                const inCurve = buildEqualPowerFadeCurve(0.0001, item.gain, 'in');
                gainNode.gain.setValueAtTime(0.0001, cutCtxTime);
                applyEqualPowerGainCurve(gainNode.gain, inCurve, cutCtxTime, xfSec, item.gain);
              }

              source.connect(gainNode).connect(ctx.destination);
              source.start(cutCtxTime, item.stretchedOffsetSec);

              const schedEntry = {
                source,
                gainNode,
                chunkIdx: item.chunkIdx,
                chunkUrl: item.chunkUrl,
                playbackRate: item.effectiveRate,
                requestedRate: item.requestedRate,
                startedCtxTime: cutCtxTime,
                startedInChunkSec: item.inChunkSec,
                startedSilent,
                spanIndex: nextSpan.spanIndex,
                spanEndEditedSec: nextSpan.editedEndSec,
                spanEndCtxTime:
                  cutCtxTime +
                  Math.max(0, (nextSpan.editedEndSec - nextSpan.editedStartSec) / item.effectiveRate),
              };
              this.scheduledNextSpanTracks.set(item.trackId, schedEntry);

              source.onended = () => {
                if (this.scheduledNextSpanTracks.get(item.trackId) === schedEntry) {
                  this.scheduledNextSpanTracks.delete(item.trackId);
                }
                const active = this.activeWebAudioMainTracks.get(item.trackId);
                if (active && active.source === source && !active.fadeOutLocked) {
                  this.activeWebAudioMainTracks.delete(item.trackId);
                }
                try {
                  source.disconnect();
                  gainNode.disconnect();
                } catch {
                  // Ignore disconnect errors
                }
              };
            }
          }
        }
      }
    }

    return true;
  }

  private syncTimelineAuxBeds(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playheadSec: number,
    playbackRate: number,
    mapped: ResolvedPlayheadTarget,
    anySolo: boolean,
    crossedCutOrScrub: boolean,
    dominantSpeakerId: string | null,
    coldClipWindows: ReturnType<typeof resolveColdOpenClipWindows>,
    nowPerf: number
  ): void {
    // Sync Fixed Intro Voiceover
    const voStartSec = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
    const voEndSec = voStartSec + timeline.introVoiceoverDurationSec;
    const inFixedIntroVo =
      Boolean(state.introVoiceover?.enabled) &&
      Boolean(state.introVoiceover?.audioUrl || state.introVoiceover?.filePath) &&
      timeline.introVoiceoverDurationSec > 0 &&
      playheadSec >= voStartSec &&
      playheadSec < voEndSec;

    if (inFixedIntroVo && state.introVoiceover) {
      const offsetInVo = Math.max(0, playheadSec - voStartSec);
      const voNormGain = this.computeAuxLoudnessGain(
        state.introVoiceover.audioUrl,
        state.introVoiceover.filePath,
        -16.0
      );
      const handledByWebAudio = this.syncWebAudioAux(
        'intro_vo',
        state.introVoiceover.audioUrl,
        state.introVoiceover.filePath,
        true,
        offsetInVo,
        playbackRate,
        Math.min(1.8, 0.90 * voNormGain),
        false,
        this.forceSeekPending || !this.wasPlaying
      );
      if (handledByWebAudio) {
        if (this.introVoiceoverTimelineEl && !this.introVoiceoverTimelineEl.audio.paused) {
          this.introVoiceoverTimelineEl.audio.pause();
        }
      } else {
        const voKey = `${state.introVoiceover.audioUrl ?? ''}|${state.introVoiceover.filePath ?? ''}|`;
        if (!this.introVoiceoverTimelineEl || this.introVoiceoverTimelineEl.sourceKey !== voKey) {
          this.disposeHolder(this.introVoiceoverTimelineEl);
          this.introVoiceoverTimelineEl = this.createManagedHolder(
            state.introVoiceover.audioUrl,
            state.introVoiceover.filePath,
            '片头固定口播',
            playbackRate,
            false
          );
        }
        const voHolder = this.introVoiceoverTimelineEl;
        if (voHolder && !voHolder.failedFatal) {
          const voEl = voHolder.audio;
          applyPitchPreservingPlaybackRate(voEl, playbackRate);
          this.applySlewedVolume(voHolder, 0.94, !this.wasPlaying);
          const voNeedInitialSeek =
            this.forceSeekPending || !this.wasPlaying || Math.abs(voEl.currentTime - offsetInVo) > 0.15;
          this.seekHolderOnSpliceOnly(voHolder, offsetInVo, voNeedInitialSeek && crossedCutOrScrub, 0.9, 1200);
          if (voEl.paused && !voEl.ended && !voEl.seeking && nowPerf - voHolder.lastPlayRetryPerfMs > 300) {
            voHolder.lastPlayRetryPerfMs = nowPerf;
            this.safePlayElement(voEl, this.playbackGeneration);
          }
        }
      }
    } else {
      this.stopWebAudioAux('intro_vo');
      if (this.introVoiceoverTimelineEl) {
        this.applySlewedVolume(this.introVoiceoverTimelineEl, 0, true);
        if (!this.introVoiceoverTimelineEl.audio.paused) {
          this.introVoiceoverTimelineEl.audio.pause();
        }
        if (playheadSec < voStartSec) {
          this.seekHolderOnSpliceOnly(this.introVoiceoverTimelineEl, 0, false, 0.25, 450);
        }
      }
    }

    // Sync imported Intro BGM & Outro BGM with smooth auto-ducking
    const syncBgmBed = (
      slot: 'intro' | 'outro',
      bgmUrl: string | undefined,
      bgmPath: string | undefined,
      enabled: boolean,
      activeWindow: boolean,
      offsetSecInBgm: number,
      fadeFactor: number,
      customDuckMultiplier?: number,
      sourceSlice?: { startSec?: number; endSec?: number }
    ) => {
      const webAudioSlot = slot === 'intro' ? 'intro_bgm' : 'outro_bgm';
      let holder = this.bgmTimelineElements[slot];
      if (!enabled || (!bgmUrl && !bgmPath) || !activeWindow) {
        this.stopWebAudioAux(webAudioSlot);
        if (holder && !holder.audio.paused) {
          holder.audio.pause();
        }
        return;
      }

      const baseBedVol = 0.50; // -6.0 dB 广播垫乐基准，与导出 normalGainDb=-6.0 一致
      let targetVol: number;
      if (typeof customDuckMultiplier === 'number') {
        targetVol = Math.max(0, Math.min(1, baseBedVol * customDuckMultiplier * fadeFactor));
      } else {
        const voiceSpeaking =
          (Boolean(dominantSpeakerId) && !mapped.inIntroOrGapSilence) ||
          inFixedIntroVo;
        const duckedBedVol = baseBedVol * Math.pow(10, (state.bgmDuckDb || -18) / 20);
        targetVol = Math.max(
          0,
          Math.min(1, (voiceSpeaking ? duckedBedVol : baseBedVol) * fadeFactor)
        );
      }

      const sliceStart = Math.max(0, sourceSlice?.startSec ?? 0);
      const sliceEnd =
        typeof sourceSlice?.endSec === 'number' && sourceSlice.endSec > sliceStart + 0.05
          ? sourceSlice.endSec
          : undefined;
      const shouldLoop = slot === 'intro';
      const effectiveOffsetInBgm = sliceStart + offsetSecInBgm;
      if (!shouldLoop && sliceEnd !== undefined && effectiveOffsetInBgm >= sliceEnd - 0.02) {
        this.stopWebAudioAux(webAudioSlot);
        if (holder && !holder.audio.paused) {
          holder.audio.pause();
        }
        return;
      }

      // Primary: glitch-free Web Audio AudioBufferSourceNode + GainNode
      const handledByWebAudio = this.syncWebAudioAux(
        webAudioSlot,
        bgmUrl,
        bgmPath,
        true,
        effectiveOffsetInBgm,
        playbackRate,
        targetVol,
        shouldLoop,
        this.forceSeekPending || !this.wasPlaying,
        sliceStart,
        sliceEnd
      );
      if (handledByWebAudio) {
        if (holder && !holder.audio.paused) {
          holder.audio.pause();
        }
        return;
      }

      const bgmKey = `${bgmUrl ?? ''}|${bgmPath ?? ''}|`;
      if (!holder || holder.sourceKey !== bgmKey) {
        this.disposeHolder(holder);
        holder = this.createManagedHolder(
          bgmUrl,
          bgmPath,
          slot === 'intro' ? '片头 BGM' : '片尾 BGM',
          playbackRate,
          true
        );
        this.bgmTimelineElements[slot] = holder;
      }
      if (!holder || holder.failedFatal) return;
      applyPitchPreservingPlaybackRate(holder.audio, playbackRate);

      this.applySlewedVolume(holder, targetVol, !this.wasPlaying);
      if (holder.audio.duration && Number.isFinite(holder.audio.duration)) {
        const totalElDur = Math.max(0.05, holder.audio.duration);
        const effEnd = sliceEnd !== undefined ? Math.min(totalElDur, sliceEnd) : totalElDur;
        const effStart = Math.min(effEnd - 0.05, sliceStart);
        const effSpan = Math.max(0.05, effEnd - effStart);
        const targetTime = shouldLoop
          ? effStart + (offsetSecInBgm % effSpan)
          : Math.min(effEnd, effStart + offsetSecInBgm);
        const manualSeekOrStart = this.forceSeekPending || !this.wasPlaying;
        this.seekHolderOnSpliceOnly(holder, targetTime, manualSeekOrStart, 2.0, 2500);
      }
      if (
        holder.audio.paused &&
        !holder.audio.ended &&
        !holder.audio.seeking &&
        nowPerf - holder.lastPlayRetryPerfMs > 300
      ) {
        holder.lastPlayRetryPerfMs = nowPerf;
        this.safePlayElement(holder.audio, this.playbackGeneration);
      }
    };

    if (Array.isArray(state.bgmClips)) {
      this.stopWebAudioAux('intro_bgm');
      this.stopWebAudioAux('outro_bgm');
      for (const legacySlot of ['intro', 'outro'] as const) {
        const legacyHolder = this.bgmTimelineElements[legacySlot];
        if (legacyHolder && !legacyHolder.audio.paused) {
          this.applySlewedVolume(legacyHolder, 0, true);
          legacyHolder.audio.pause();
        }
      }
      const activeClipKeys = new Set<string>();
      const effectiveColdWindows =
        coldClipWindows.length > 0
          ? coldClipWindows
          : state.coldOpenEnabled && state.highlights.length > 0
          ? resolveColdOpenClipWindows(state.highlights, resolveEffectiveHighlightGapSec(state))
          : [];
      const introVoiceWindows = buildBgmVoiceWindows({
        coldOpenEnabled: Boolean(state.coldOpenEnabled),
        coldClipWindows: effectiveColdWindows,
        introVoiceoverEnabled:
          Boolean(state.introVoiceover?.enabled) &&
          Boolean(state.introVoiceover?.audioUrl || state.introVoiceover?.filePath),
        introVoiceoverStartSec: voStartSec,
        introVoiceoverDurationSec: timeline.introVoiceoverDurationSec,
        prefixDurationSec: timeline.prefixDurationSec,
        editedBodyDurationSec: timeline.editedBodyDurationSec,
      });
      const duckRatio = Math.pow(10, (state.bgmDuckDb || -18) / 20);

      for (const clip of state.bgmClips) {
        const key = `bgm:${clip.id}`;
        const hasAudio = Boolean(
          (clip.audioUrl && clip.audioUrl.trim()) || (clip.filePath && clip.filePath.trim())
        );
        const clipStart = Math.max(0, clip.startOffsetSec ?? 0);
        const srcStart = Math.max(0, clip.sourceStartSec ?? 0);
        const srcEnd =
          typeof clip.sourceEndSec === 'number' && clip.sourceEndSec > srcStart + 0.05
            ? clip.sourceEndSec
            : typeof clip.durationSec === 'number' && clip.durationSec > srcStart + 0.05
            ? clip.durationSec
            : undefined;
        const clipDur =
          typeof clip.customDurationSec === 'number' && clip.customDurationSec > 0
            ? clip.customDurationSec
            : srcEnd !== undefined
            ? srcEnd - srcStart
            : clip.durationSec && clip.durationSec > 0
            ? clip.durationSec
            : 15;
        const clipEnd = clipStart + clipDur;
        const inWindow = playheadSec >= clipStart && playheadSec <= clipEnd;
        const clipActive = Boolean(clip.enabled) && !clip.muted && (!anySolo || Boolean(clip.solo));

        if (!hasAudio || !clipActive || !inWindow) {
          this.stopWebAudioAux(key);
          continue;
        }
        activeClipKeys.add(key);

        const fadeInSec = (clip.fadeInMs ?? 800) / 1000;
        const fadeOutSec = (clip.fadeOutMs ?? 800) / 1000;
        const elapsed = playheadSec - clipStart;
        let fade = 1.0;
        if (fadeInSec > 0 && elapsed < fadeInSec) {
          fade = Math.min(1.0, Math.max(0, elapsed / Math.max(0.05, fadeInSec)));
        } else if (clipDur > fadeOutSec && playheadSec > clipEnd - fadeOutSec) {
          fade = Math.max(0, (clipEnd - playheadSec) / Math.max(0.05, fadeOutSec));
        }

        const clipDuckEnabled = clip.duckingEnabled !== false;
        const clipDuckDb =
          typeof clip.duckDb === 'number' && Number.isFinite(clip.duckDb)
            ? clip.duckDb
            : state.bgmDuckDb ?? -18;
        const clipDuckRatio = Math.pow(10, clipDuckDb / 20);
        const duckMult = clipDuckEnabled
          ? computeIntroBgmDuckMultiplier(
              playheadSec,
              introVoiceWindows,
              fadeInSec,
              fadeOutSec,
              clipDuckRatio
            )
          : 1.0;
        const normGain = this.computeAuxLoudnessGain(
          clip.audioUrl,
          clip.filePath,
          -16.0,
          clip.sourceStartSec,
          clip.sourceEndSec
        );
        const gainDbMult =
          typeof clip.gainDb === 'number' && Number.isFinite(clip.gainDb)
            ? Math.pow(10, clip.gainDb / 20)
            : 1.0;
        const targetVol = Math.max(0, Math.min(1.5, 0.50 * duckMult * normGain * gainDbMult * fade));

        this.syncWebAudioAux(
          key,
          clip.audioUrl,
          clip.filePath,
          true,
          Math.max(0, elapsed),
          playbackRate,
          targetVol,
          true,
          this.forceSeekPending || !this.wasPlaying,
          srcStart,
          srcEnd
        );
      }
      // 停掉已删除或已失活的等价 BGM 实例以及旧版 intro/outro BGM 残留
      this.stopWebAudioAux('intro_bgm');
      this.stopWebAudioAux('outro_bgm');
      for (const legacySlot of ['intro', 'outro'] as const) {
        const legacyHolder = this.bgmTimelineElements[legacySlot];
        if (legacyHolder && !legacyHolder.audio.paused) {
          legacyHolder.audio.pause();
        }
      }
      for (const k of Array.from(this.activeWebAudioAux.keys())) {
        if (k.startsWith('bgm:') && !activeClipKeys.has(k)) {
          this.stopWebAudioAux(k);
        }
      }
      return;
    }

    const voiceEndForBgm = Math.max(
      timeline.coldOpenDurationSec,
      state.introVoiceover?.enabled && timeline.introVoiceoverDurationSec > 0
        ? voStartSec + timeline.introVoiceoverDurationSec
        : 0
    );
    const customIntroBgmSec = state.introBgm?.customDurationSec;
    const rawIntroBgmSec =
      timeline.introBgmDurationSec && timeline.introBgmDurationSec > 0
        ? timeline.introBgmDurationSec
        : voiceEndForBgm > 0
        ? voiceEndForBgm
        : Math.min(10, timeline.totalEditedDurationSec * 0.35);
    const introBgmStartSec = Math.max(0, state.introBgm?.startOffsetSec ?? 0);
    const introBgmDurSec =
      customIntroBgmSec && customIntroBgmSec > 0
        ? customIntroBgmSec
        : voiceEndForBgm > 0
        ? Math.min(rawIntroBgmSec, voiceEndForBgm)
        : rawIntroBgmSec;
    const introEndSec = introBgmStartSec + introBgmDurSec;
    const inIntroBed = playheadSec >= introBgmStartSec && playheadSec <= introEndSec;

    // 默认淡入淡出时间 800ms (0.8s)
    const introFadeInSec = (state.introBgm?.fadeInMs ?? 800) / 1000;
    const introFadeOutSec = (state.introBgm?.fadeOutMs ?? 800) / 1000;
    let introFade = 1.0;
    const introElapsed = playheadSec - introBgmStartSec;
    if (introElapsed < introFadeInSec) {
      introFade = Math.min(1.0, Math.max(0, introElapsed / Math.max(0.05, introFadeInSec)));
    } else if (introEndSec - introBgmStartSec > introFadeOutSec && playheadSec > introEndSec - introFadeOutSec) {
      introFade = Math.max(0, (introEndSec - playheadSec) / Math.max(0.05, introFadeOutSec));
    }

    const isIntroBgmMuted = Boolean(state.introBgm?.muted);
    const isIntroBgmSolo = Boolean(state.introBgm?.solo);
    const introBgmActive = Boolean(state.introBgm?.enabled) && !isIntroBgmMuted && (!anySolo || isIntroBgmSolo);

    const effectiveColdWindows =
      coldClipWindows.length > 0
        ? coldClipWindows
        : state.coldOpenEnabled && state.highlights.length > 0
        ? resolveColdOpenClipWindows(state.highlights, resolveEffectiveHighlightGapSec(state))
        : [];
    const legacyBgmVoiceWindows = buildBgmVoiceWindows({
      coldOpenEnabled: Boolean(state.coldOpenEnabled),
      coldClipWindows: effectiveColdWindows,
      introVoiceoverEnabled:
        Boolean(state.introVoiceover?.enabled) &&
        Boolean(state.introVoiceover?.audioUrl || state.introVoiceover?.filePath),
      introVoiceoverStartSec: voStartSec,
      introVoiceoverDurationSec: timeline.introVoiceoverDurationSec,
      prefixDurationSec: timeline.prefixDurationSec,
      editedBodyDurationSec: timeline.editedBodyDurationSec,
    });

    let introDuckMultiplier = 1.0;
    if (inIntroBed && introBgmActive) {
      // 金句间隙放大 BGM 音量；固定口播与正式内容作为整体持续避让
      const introDuckRatio = Math.pow(10, (state.bgmDuckDb || -18) / 20);
      introDuckMultiplier = computeIntroBgmDuckMultiplier(
        playheadSec,
        legacyBgmVoiceWindows,
        introFadeInSec,
        introFadeOutSec,
        introDuckRatio
      );
    }

    const introBgmNormGain = this.computeAuxLoudnessGain(
      state.introBgm?.audioUrl,
      state.introBgm?.filePath || state.bgmWavPath,
      -16.0,
      state.introBgm?.sourceStartSec,
      state.introBgm?.sourceEndSec
    );
    syncBgmBed(
      'intro',
      state.introBgm?.audioUrl,
      state.introBgm?.filePath || state.bgmWavPath,
      introBgmActive,
      inIntroBed,
      Math.max(0, playheadSec - introBgmStartSec),
      introFade,
      introDuckMultiplier * introBgmNormGain,
      {
        startSec: state.introBgm?.sourceStartSec,
        endSec: state.introBgm?.sourceEndSec,
      }
    );

    const isOutroBgmMuted = Boolean(state.outroBgm?.muted);
    const isOutroBgmSolo = Boolean(state.outroBgm?.solo);
    const outroBgmActive =
      Boolean(state.outroBgm?.enabled) && !isOutroBgmMuted && (!anySolo || isOutroBgmSolo);

    const customOutroSec = state.outroBgm?.customDurationSec;
    const outroSliceDur =
      state.outroBgm?.enabled && (state.outroBgm?.durationSec || state.outroBgm?.sourceEndSec)
        ? Math.max(
            0.5,
            (state.outroBgm.sourceEndSec ?? state.outroBgm.durationSec ?? 15) -
              (state.outroBgm.sourceStartSec ?? 0)
          ) * 1.2
        : 0;
    const outroWindowSec =
      typeof customOutroSec === 'number' && customOutroSec > 0
        ? customOutroSec
        : outroSliceDur > 0
        ? Number(outroSliceDur.toFixed(1))
        : Math.min(20, Math.max(6, timeline.totalEditedDurationSec * 0.18));
    const outroStartSec =
      typeof state.outroBgm?.startOffsetSec === 'number' && state.outroBgm.startOffsetSec >= 0
        ? state.outroBgm.startOffsetSec
        : Math.max(introEndSec + 0.5, timeline.totalEditedDurationSec - outroWindowSec);
    const outroEndSec = outroStartSec + outroWindowSec;
    const inOutroBed =
      timeline.totalEditedDurationSec > 3 &&
      playheadSec >= outroStartSec &&
      playheadSec <= outroEndSec;

    // 片尾 BGM 淡入与淡出平滑包络（自动适应音量）
    const outroFadeInSec = (state.outroBgm?.fadeInMs ?? 1000) / 1000;
    const outroFadeOutSec = (state.outroBgm?.fadeOutMs ?? 2000) / 1000;
    let outroFade = 1.0;
    if (playheadSec - outroStartSec < outroFadeInSec) {
      outroFade = Math.min(1.0, Math.max(0, (playheadSec - outroStartSec) / Math.max(0.05, outroFadeInSec)));
    } else if (outroEndSec - outroStartSec > outroFadeOutSec && playheadSec > outroEndSec - outroFadeOutSec) {
      outroFade = Math.max(0, (outroEndSec - playheadSec) / Math.max(0.05, outroFadeOutSec));
    }

    let outroDuckMultiplier = 1.0;
    if (inOutroBed && outroBgmActive) {
      const outroDuckRatio = Math.pow(10, (state.bgmDuckDb || -18) / 20);
      outroDuckMultiplier = computeIntroBgmDuckMultiplier(
        playheadSec,
        legacyBgmVoiceWindows,
        outroFadeInSec,
        outroFadeOutSec,
        outroDuckRatio
      );
    }
    const outroBgmNormGain = this.computeAuxLoudnessGain(
      state.outroBgm?.audioUrl,
      state.outroBgm?.filePath,
      -16.0,
      state.outroBgm?.sourceStartSec,
      state.outroBgm?.sourceEndSec
    );

    syncBgmBed(
      'outro',
      state.outroBgm?.audioUrl,
      state.outroBgm?.filePath,
      outroBgmActive,
      inOutroBed,
      Math.max(0, playheadSec - outroStartSec),
      outroFade,
      outroDuckMultiplier * outroBgmNormGain,
      {
        startSec: state.outroBgm?.sourceStartSec,
        endSec: state.outroBgm?.sourceEndSec,
      }
    );
  }

  private continuousBleep: { osc: OscillatorNode; gain: GainNode } | null = null;

  private stopContinuousBleepTone(immediate = false): void {
    const active = this.continuousBleep;
    if (!active) return;
    this.continuousBleep = null;
    const { osc, gain } = active;
    const ctx = this.ctx;
    try {
      if (ctx) {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        if (immediate) {
          gain.gain.setValueAtTime(0, now);
          osc.stop();
          osc.disconnect();
          gain.disconnect();
        } else {
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
          gain.gain.linearRampToValueAtTime(0.0001, now + 0.012);
          osc.stop(now + 0.015);
          osc.onended = () => {
            try {
              osc.disconnect();
              gain.disconnect();
            } catch {
              // Ignore disconnect errors
            }
          };
        }
      } else {
        osc.stop();
        osc.disconnect();
        gain.disconnect();
      }
    } catch {
      // Ignore already stopped oscillator
    }
  }

  private syncContinuousBleepTone(active: boolean): void {
    if (!active) {
      this.stopContinuousBleepTone(false);
      return;
    }
    if (this.continuousBleep) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state !== 'running') {
      void ctx.resume();
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1000, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.085, now + 0.01);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    this.continuousBleep = { osc, gain };
  }

  /** Plays standard broadcast 1000Hz Bleep (-14dBFS) with 10ms smooth cosine ramp */
  public playBleepTone(durationSec = 0.34): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1000, now);

    gain.gain.setValueAtTime(0.0005, now);
    gain.gain.linearRampToValueAtTime(0.085, now + 0.012);
    gain.gain.setValueAtTime(0.085, now + Math.max(0.03, durationSec - 0.015));
    gain.gain.exponentialRampToValueAtTime(0.0005, now + durationSec);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
    this.activeNodes.push(osc, gain);
  }

  /** Auditions a 1.75s splice point: left phrase -> 25ms equal-power crossfade -> right phrase */
  public playSpliceAudition(speakerId: string): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const baseFreq = hashSpeakerPitch(speakerId);
    const now = ctx.currentTime;

    const makePhrase = (startOffset: number, dur: number, f0: number) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f0, now + startOffset);
      osc.frequency.linearRampToValueAtTime(f0 * 1.08, now + startOffset + dur * 0.5);
      osc.frequency.linearRampToValueAtTime(f0 * 0.96, now + startOffset + dur);

      g.gain.setValueAtTime(0.0005, now + startOffset);
      g.gain.linearRampToValueAtTime(0.06, now + startOffset + 0.025);
      g.gain.setValueAtTime(0.055, now + startOffset + dur - 0.03);
      g.gain.linearRampToValueAtTime(0.0005, now + startOffset + dur);

      osc.connect(g).connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
      this.activeNodes.push(osc, g);
    };

    makePhrase(0.0, 0.85, baseFreq);
    makePhrase(0.825, 0.9, baseFreq * 1.04);
  }

  private activeSkimTracks: Map<
    string,
    {
      source: AudioBufferSourceNode;
      gainNode: GainNode;
      startedCtxTime: number;
      startedSourceSec: number;
      playbackRate: number;
    }
  > = new Map();

  private retireSkimTrack(
    entry: {
      source: AudioBufferSourceNode;
      gainNode: GainNode;
    },
    ctx: AudioContext | null,
    fadeSec = 0.014,
    immediate = false
  ): void {
    if (immediate) {
      try {
        entry.source.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        entry.source.disconnect();
        entry.gainNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      return;
    }
    try {
      if (ctx && ctx.state === 'running') {
        const now = ctx.currentTime;
        entry.gainNode.gain.cancelScheduledValues(now);
        entry.gainNode.gain.setValueAtTime(Math.max(0.0001, entry.gainNode.gain.value), now);
        entry.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
        entry.source.stop(now + fadeSec + 0.004);
      } else {
        entry.source.stop();
        entry.source.disconnect();
        entry.gainNode.disconnect();
      }
    } catch {
      try {
        entry.source.stop();
      } catch {
        // Ignore already-stopped source
      }
    }
  }

  /** Resumes Web AudioContext on user gesture (keydown / pointerdown) so skimming never stays muted */
  public resumeContextForUserGesture(): void {
    const ctx = this.ensureContext();
    void this.refreshNativeOutputLatency(false);
    if (ctx && ctx.state !== 'running') {
      this.unlockContextOnGesture(ctx);
    }
  }

  /** Pre-decodes the active 30s proxy chunk of each track in the background for instant playback & skimming */
  public warmupTrackBuffersForSkim(
    tracks: SpeakerTrack[],
    useProxy = true,
    aroundSec = 0,
    loudnessAligned = true,
    recordingMode?: RecordingMode
  ): void {
    const baseAroundSec = Math.max(0, aroundSec);
    for (const tr of tracks) {
      if (tr.isRef) continue;
      const effOffset =
        recordingMode === 'same_room_sync' ? 0 : (tr.syncOffsetMs || 0) / 1000;
      const trAbsSec = Math.max(0, baseAroundSec - effOffset);
      const chunkIdx = Math.max(0, Math.floor(trAbsSec / SKIM_CHUNK_DURATION_SEC));
      const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      if (useProxy) {
        const gainDb = resolveProxyGainDb(tr, loudnessAligned);
        const chunkUrl = appendProxyChunkUrl(baseUrl, chunkIdx, gainDb);
        this.preloadDecodedUrl(chunkUrl);
        const inChunkPos = trAbsSec - chunkIdx * SKIM_CHUNK_DURATION_SEC;
        if (chunkIdx > 0 && inChunkPos < 8) {
          this.preloadDecodedUrl(appendProxyChunkUrl(baseUrl, chunkIdx - 1, gainDb));
        }
        if (inChunkPos > SKIM_CHUNK_DURATION_SEC - 8) {
          this.preloadDecodedUrl(appendProxyChunkUrl(baseUrl, chunkIdx + 1, gainDb));
        }
      } else {
        this.preloadDecodedAuxBuffer(tr.audioUrl, tr.filePath, false);
      }
    }
  }

  /** Smoothly fades out and stops all active Web Audio skim sources */
  public stopSkim(immediate = false): void {
    if (this.activeSkimTracks.size === 0) return;
    const ctx = this.ctx;
    const entries = Array.from(this.activeSkimTracks.values());
    this.activeSkimTracks.clear();
    for (const entry of entries) {
      this.retireSkimTrack(entry, ctx, 0.018, immediate);
    }
  }

  /**
   * Continuous Phase-Steered Web Audio Skimmer (Final Cut Pro style):
   * Maintains one continuous AudioBufferSourceNode per track while skimming forward and steers
   * playbackRate smoothly to stay locked to the mouse cursor with zero grain stutter.
   * Crossfades cleanly only on backward scrub or >55ms jumps.
   */
  public skimAtTimelineSec(
    state: PodcastProjectState,
    timeline: TimelineComputation,
    playheadSec: number,
    playbackRate: number
  ): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state !== 'running') {
      void ctx.resume();
      return false;
    }
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!this.isWebAudioContextHealthy(ctx, nowPerf)) {
      this.stopSkim();
      return false;
    }

    const useProxy = state.proxyEditingEnabled !== false;
    const playableTracks = state.tracks.filter((t) => !t.isRef);
    if (playableTracks.length === 0) return false;

    const mapped = resolveEditedPlayheadToSource(state, timeline, playheadSec);
    if (mapped.sourceSec === null || mapped.inIntroOrGapSilence || mapped.isBleeped) {
      this.stopSkim();
      return true;
    }

    let anyDecoded = false;
    for (const tr of playableTracks) {
      const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      const trSec = Math.max(0, mapped.sourceSec - (tr.syncOffsetMs || 0) / 1000);
      const chunkIdx = Math.max(0, Math.floor(trSec / SKIM_CHUNK_DURATION_SEC));
      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const url = useProxy
        ? appendProxyChunkUrl(baseUrl, chunkIdx, proxyGainDb)
        : appendProxyParamIfEnabled(baseUrl, false, proxyGainDb);
      if (url && this.decodedAuxBuffers.has(url)) {
        anyDecoded = true;
        if (useProxy && trSec - chunkIdx * SKIM_CHUNK_DURATION_SEC > 20) {
          this.preloadDecodedUrl(appendProxyChunkUrl(baseUrl, chunkIdx + 1, proxyGainDb));
        }
      } else {
        this.preloadDecodedUrl(url);
      }
    }
    if (!anyDecoded) return false;

    const now = ctx.currentTime;
    const safeRate = 1.0;
    const anySolo = playableTracks.some((t) => t.solo);
    const playableAutoGainDbs = playableTracks.map((t) => t.autoGainDb || 0);
    const dominantSpeakerId = mapped.activeSpeakerId ?? this.lastHeldSpeakerId;
    const acousticProfiles = this.getAcousticProfiles(state.tracks);
    const activeIds = new Set<string>();

    for (const tr of playableTracks) {
      if (tr.muted || (anySolo && !tr.solo)) {
        const old = this.activeSkimTracks.get(tr.id);
        if (old) {
          this.activeSkimTracks.delete(tr.id);
          this.retireSkimTrack(old, ctx, 0.012);
        }
        continue;
      }

      const baseUrl = normalizePlayableAudioUrl(tr.audioUrl, tr.filePath, false);
      const targetAbsSec = mapped.sourceSec - (tr.syncOffsetMs || 0) / 1000;
      if (targetAbsSec < 0) continue;
      const chunkIdx = useProxy ? Math.max(0, Math.floor(targetAbsSec / SKIM_CHUNK_DURATION_SEC)) : 0;
      const proxyGainDb = resolveProxyGainDb(tr, state.loudnessAligned);
      const url = useProxy
        ? appendProxyChunkUrl(baseUrl, chunkIdx, proxyGainDb)
        : appendProxyParamIfEnabled(baseUrl, false, proxyGainDb);
      if (!url) continue;
      const buf = this.decodedAuxBuffers.get(url);
      if (!buf) continue;

      const targetSec = useProxy ? targetAbsSec - chunkIdx * SKIM_CHUNK_DURATION_SEC : targetAbsSec;
      if (targetSec < 0 || targetSec >= buf.duration - 0.02) {
        const old = this.activeSkimTracks.get(tr.id);
        if (old) {
          this.activeSkimTracks.delete(tr.id);
          this.retireSkimTrack(old, ctx, 0.012);
        }
        continue;
      }

      let gain = hasServerBakedProxyGain(baseUrl, useProxy, state.loudnessAligned)
        ? 0.94
        : computePreviewTrackLoudnessScale(
            tr.autoGainDb,
            playableAutoGainDbs,
            state.loudnessAligned
          );
      const skimVocalActivity = sampleNormalizedVocalActivity(
        tr,
        acousticProfiles.get(tr.id),
        mapped.sourceSec * 1000,
        state.recordingMode,
        55
      );
      if (
        playableTracks.length > 1 &&
        state.autoSoloMode !== 'off' &&
        dominantSpeakerId &&
        dominantSpeakerId !== tr.id &&
        skimVocalActivity < 0.24
      ) {
        if (state.autoSoloMode === 'hard_mute') {
          gain *= 0.06;
        } else {
          const baseDuck = Math.max(
            0.1,
            Math.pow(10, (state.duckAttenuationDb ?? -20) / 20)
          );
          gain *= baseDuck;
        }
      }

      const existing = this.activeSkimTracks.get(tr.id);
      if (existing) {
        const expectedSec =
          existing.startedSourceSec + (now - existing.startedCtxTime) * existing.playbackRate;
        const drift = targetSec - expectedSec;
        if (drift >= -0.025 && drift <= 0.055 && expectedSec < buf.duration - 0.05) {
          existing.startedSourceSec = expectedSec;
          existing.startedCtxTime = now;
          existing.playbackRate = safeRate;
          existing.source.playbackRate.setTargetAtTime(safeRate, now, 0.015);
          existing.gainNode.gain.setTargetAtTime(Math.max(0.0001, gain), now, 0.015);
          activeIds.add(tr.id);
          continue;
        }
        this.activeSkimTracks.delete(tr.id);
        this.retireSkimTrack(existing, ctx, 0.012);
      }

      if (gain <= 0.002) continue;

      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.playbackRate.value = safeRate;

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0.0001, now);
      gainNode.gain.linearRampToValueAtTime(gain, now + 0.01);

      source.connect(gainNode).connect(ctx.destination);
      source.start(now, targetSec);

      const entry = {
        source,
        gainNode,
        startedCtxTime: now,
        startedSourceSec: targetSec,
        playbackRate: safeRate,
      };
      this.activeSkimTracks.set(tr.id, entry);
      activeIds.add(tr.id);

      source.onended = () => {
        if (this.activeSkimTracks.get(tr.id) === entry) {
          this.activeSkimTracks.delete(tr.id);
        }
        try {
          source.disconnect();
          gainNode.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
    }

    for (const [id, entry] of this.activeSkimTracks.entries()) {
      if (!activeIds.has(id)) {
        this.activeSkimTracks.delete(id);
        this.retireSkimTrack(entry, ctx, 0.012);
      }
    }

    return true;
  }

  /** Auditions Cold Open BGM swell -> Auto-Ducking drop (-18dB) when speaker enters -> Outro swell */
  public playColdOpenDuckingPreview(
    bgmStyle: PodcastProjectState['bgmStyle'],
    duckDb: number
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const chord =
      bgmStyle === 'pulse'
        ? [196.0, 246.94, 293.66, 392.0]
        : bgmStyle === 'acoustic'
        ? [164.81, 207.65, 246.94, 329.63]
        : [220.0, 261.63, 329.63, 392.0];

    const normalAmp = 0.045;
    const duckLinear = normalAmp * Math.pow(10, duckDb / 20);

    chord.forEach((freq) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);

      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(normalAmp, now + 0.35);
      g.gain.setValueAtTime(normalAmp, now + 0.8);
      g.gain.linearRampToValueAtTime(duckLinear, now + 1.1);
      g.gain.setValueAtTime(duckLinear, now + 2.25);
      g.gain.linearRampToValueAtTime(normalAmp, now + 2.65);
      g.gain.exponentialRampToValueAtTime(0.0005, now + 3.25);

      osc.connect(g).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 3.3);
      this.activeNodes.push(osc, g);
    });

    const voiceOsc = ctx.createOscillator();
    const voiceGain = ctx.createGain();
    voiceOsc.type = 'triangle';
    voiceOsc.frequency.setValueAtTime(146, now + 1.05);
    voiceOsc.frequency.linearRampToValueAtTime(168, now + 1.65);
    voiceOsc.frequency.linearRampToValueAtTime(138, now + 2.25);

    voiceGain.gain.setValueAtTime(0.0005, now + 1.05);
    voiceGain.gain.linearRampToValueAtTime(0.075, now + 1.12);
    voiceGain.gain.setValueAtTime(0.07, now + 2.15);
    voiceGain.gain.exponentialRampToValueAtTime(0.0005, now + 2.28);

    voiceOsc.connect(voiceGain).connect(ctx.destination);
    voiceOsc.start(now + 1.05);
    voiceOsc.stop(now + 2.3);
    this.activeNodes.push(voiceOsc, voiceGain);
  }
}

export const audioPreview = new AudioPreviewEngine();
