import {
  BgmClipItem,
  BgmTrackAsset,
  BleepRange,
  HighlightClip,
  PodcastProjectState,
  RecordingMode,
  SpeakerTrack,
  TrackMuteRange,
  TranscriptBlock,
  TranscriptToken,
  WaveformSelectionMode,
  WorkspaceLayoutMode,
} from '../types/podcast';
import { sampleTrackEnvelopeAtMs, buildAcousticProfileMap, hasAudibleVoiceInInterval } from './waveformAligner';
import { HiResWaveformEnvelope } from './waveformEnvelopeLoader';
import {
  computeTrackWaveformSimilarityInRange,
  hasStrongSecondaryVocalLevel,
  OverlapSpeechClassification,
} from './waveformSimilarity';

export interface MappedTokenTimeline {
  tokenId: string;
  blockId: string;
  speakerId: string;
  editedStartSec: number;
  editedEndSec: number;
  effectiveSourceStartSec: number;
  spanIndex: number;
  token: TranscriptToken;
}

export interface PlaybackSpan {
  spanIndex: number;
  editedStartSec: number;
  editedEndSec: number;
  sourceStartSec: number;
  sourceEndSec: number;
}

export type OverlapDecisionStatus =
  | 'pending_decision'
  | 'kept_both'
  | 'muted_secondary'
  | 'auto_bleed_suppressed';

export interface OverlapTimelineRegion {
  id: string;
  blockId: string;
  editedStartSec: number;
  editedEndSec: number;
  sourceStartMs: number;
  sourceEndMs: number;
  primarySpeakerId: string;
  primarySpeakerName: string;
  secondarySpeakerId: string;
  secondarySpeakerName: string;
  text?: string;
  muted: boolean;
  keepFullVolume: boolean;
  waveformSimilarity?: number;
  classification?: OverlapSpeechClassification;
  decisionStatus?: OverlapDecisionStatus;
}

export interface TimelineComputation {
  prefixDurationSec: number;
  coldOpenDurationSec: number;
  introBgmDurationSec: number;
  introVoiceoverDurationSec: number;
  introVoiceoverStartSec: number;
  rawBodyDurationSec: number;
  editedBodyDurationSec: number;
  savedDurationSec: number;
  totalEditedDurationSec: number;
  blockEditedStartsSec: Record<string, number>;
  chapters: Array<{ timeFormatted: string; timeSec: number; title: string; isColdOpen?: boolean }>;
  mappedTokens: MappedTokenTimeline[];
  playbackSpans: PlaybackSpan[];
  overlapRegions: OverlapTimelineRegion[];
}

export type EditedTimeline = TimelineComputation;

export interface EdlKeepSegmentDto {
  sourceStartMs: number;
  sourceEndMs: number;
  crossfadeMs: number;
  pauseAfterMs: number;
}

export function formatMmSs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
  const ss = String(clamped % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function resolveEffectiveHighlightGapSec(state: PodcastProjectState): number {
  if (state.highlights.length <= 1) {
    return state.highlightGapSec ?? 0.65;
  }
  if (state.autoHighlightGap) {
    const pureVoiceSec = state.highlights.reduce((acc, c) => acc + c.durationSec, 0);
    const targetSec = state.targetTotalHighlightSec || 30;
    const gapsCount = state.highlights.length - 1;
    if (targetSec > pureVoiceSec) {
      const perGap = (targetSec - pureVoiceSec) / gapsCount;
      return Number(Math.max(0.3, Math.min(2.5, perGap)).toFixed(2));
    }
    return 0.65;
  }
  return Number((state.highlightGapSec ?? 0.65).toFixed(2));
}

export interface ColdOpenClipWindow {
  highlight: HighlightClip;
  startSec: number;
  endSec: number;
}

export function resolveColdOpenClipWindows(
  highlights: HighlightClip[],
  gapSec: number
): ColdOpenClipWindow[] {
  const out: ColdOpenClipWindow[] = [];
  let cursor = 2.0;
  for (const hl of highlights) {
    const startSec =
      typeof hl.introStartSec === 'number' && Number.isFinite(hl.introStartSec)
        ? Math.max(0, hl.introStartSec)
        : cursor;
    const endSec = startSec + Math.max(0.05, hl.durationSec);
    out.push({ highlight: hl, startSec, endSec });
    cursor = endSec + gapSec;
  }
  return out;
}

export function computeColdOpenDurationSec(state: PodcastProjectState): number {
  if (!state.coldOpenEnabled || state.highlights.length === 0) {
    return 0;
  }
  const gapSec = resolveEffectiveHighlightGapSec(state);
  const hasCustomPos = state.highlights.some(
    (h) => typeof h.introStartSec === 'number' && Number.isFinite(h.introStartSec)
  );
  if (hasCustomPos) {
    const windows = resolveColdOpenClipWindows(state.highlights, gapSec);
    const maxEnd = windows.reduce((m, w) => Math.max(m, w.endSec), 2.0);
    return Number((maxEnd + 2.0).toFixed(2));
  }
  const clipsSum = state.highlights.reduce((acc, c) => acc + c.durationSec, 0);
  const gaps = Math.max(0, state.highlights.length - 1) * gapSec;
  // 2.0s intro swell + clips + gaps + 2.0s outro tail
  return Number((2.0 + clipsSum + gaps + 2.0).toFixed(2));
}

export interface EvenlyDistributedIntroLayout {
  highlightStartById: Record<string, number>;
  introVoiceoverStartSec?: number;
  gapSec: number;
  spanStartSec: number;
  spanEndSec: number;
  itemCount: number;
}

/**
 * Evenly distributes enabled intro highlights and intro voiceover across the intro span
 * (preferring the active intro BGM window when available).
 */
export function computeEvenlyDistributedIntroLayout(
  state: PodcastProjectState
): EvenlyDistributedIntroLayout {
  const gapDefault = resolveEffectiveHighlightGapSec(state);
  const coldEnabled = Boolean(state.coldOpenEnabled) && state.highlights.length > 0;
  const coldWins = coldEnabled ? resolveColdOpenClipWindows(state.highlights, gapDefault) : [];

  const voEnabled = Boolean(
    state.introVoiceover?.enabled &&
      ((state.introVoiceover.filePath && state.introVoiceover.filePath.trim().length > 0) ||
        (state.introVoiceover.audioUrl && state.introVoiceover.audioUrl.trim().length > 0))
  );
  const voDur = voEnabled
    ? Math.max(1, Number((state.introVoiceover?.durationSec ?? 5).toFixed(2)))
    : 0;
  const coldDur = computeColdOpenDurationSec(state);
  const voCurStart = voEnabled
    ? typeof state.introVoiceover?.startOffsetSec === 'number' &&
      Number.isFinite(state.introVoiceover.startOffsetSec) &&
      state.introVoiceover.startOffsetSec >= 0
      ? state.introVoiceover.startOffsetSec
      : coldDur
    : 0;

  type IntroItem =
    | { kind: 'highlight'; id: string; startSec: number; durationSec: number; order: number }
    | { kind: 'voiceover'; startSec: number; durationSec: number; order: number };

  const items: IntroItem[] = [];
  coldWins.forEach((w, idx) => {
    items.push({
      kind: 'highlight',
      id: w.highlight.id,
      startSec: w.startSec,
      durationSec: Math.max(0.05, w.endSec - w.startSec),
      order: idx,
    });
  });
  if (voEnabled) {
    items.push({
      kind: 'voiceover',
      startSec: voCurStart,
      durationSec: voDur,
      order: coldWins.length,
    });
  }

  if (items.length === 0) {
    return {
      highlightStartById: {},
      introVoiceoverStartSec: undefined,
      gapSec: 0,
      spanStartSec: 0,
      spanEndSec: 0,
      itemCount: 0,
    };
  }

  items.sort((a, b) => (a.startSec !== b.startSec ? a.startSec - b.startSec : a.order - b.order));

  const totalVoiceDur = items.reduce((sum, it) => sum + it.durationSec, 0);
  const bgmDur = computeIntroBgmDurationSec(state);
  const bgmStart = bgmDur > 0 ? Math.max(0, state.introBgm?.startOffsetSec ?? 0) : 0;
  const bgmEnd = bgmDur > 0 ? bgmStart + bgmDur : 0;

  let spanStartSec = 0;
  let spanEndSec = 0;
  let gapSec = 0;

  if (bgmDur > 0) {
    spanStartSec = bgmStart;
    if (bgmDur > totalVoiceDur) {
      spanEndSec = bgmEnd;
      gapSec = (bgmDur - totalVoiceDur) / (items.length + 1);
    } else {
      gapSec = items.length > 1 ? 0.5 : 0;
      spanEndSec = spanStartSec + totalVoiceDur + (items.length + 1) * gapSec;
    }
  } else {
    const currentVoiceEnd = Math.max(coldDur, voEnabled ? voCurStart + voDur : 0);
    const currentSpan = Math.max(
      currentVoiceEnd,
      typeof state.mainContentStartSec === 'number' && Number.isFinite(state.mainContentStartSec)
        ? state.mainContentStartSec
        : 0
    );
    spanStartSec = 0;
    if (currentSpan > totalVoiceDur + 0.2) {
      spanEndSec = currentSpan;
      gapSec = (currentSpan - totalVoiceDur) / (items.length + 1);
    } else {
      gapSec = 1.0;
      spanEndSec = totalVoiceDur + (items.length + 1) * gapSec;
    }
  }

  const highlightStartById: Record<string, number> = {};
  let introVoiceoverStartSec: number | undefined;
  let cursor = spanStartSec + gapSec;

  for (const item of items) {
    const assignedStart = Number(Math.max(0, cursor).toFixed(2));
    if (item.kind === 'highlight') {
      highlightStartById[item.id] = assignedStart;
    } else {
      introVoiceoverStartSec = assignedStart;
    }
    cursor += item.durationSec + gapSec;
  }

  return {
    highlightStartById,
    introVoiceoverStartSec,
    gapSec: Number(gapSec.toFixed(2)),
    spanStartSec: Number(spanStartSec.toFixed(2)),
    spanEndSec: Number(spanEndSec.toFixed(2)),
    itemCount: items.length,
  };
}

export function computeBgmClipDurationSec(clip: BgmTrackAsset): number {
  if (typeof clip.customDurationSec === 'number' && Number.isFinite(clip.customDurationSec) && clip.customDurationSec > 0) {
    return Number(clip.customDurationSec.toFixed(2));
  }
  const srcStart = Math.max(0, clip.sourceStartSec ?? 0);
  if (typeof clip.sourceEndSec === 'number' && Number.isFinite(clip.sourceEndSec) && clip.sourceEndSec > srcStart + 0.05) {
    return Number((clip.sourceEndSec - srcStart).toFixed(2));
  }
  if (typeof clip.durationSec === 'number' && Number.isFinite(clip.durationSec) && clip.durationSec > 0) {
    return Number(clip.durationSec.toFixed(2));
  }
  return 15;
}

export function hasBgmAssetAudio(asset?: BgmTrackAsset | null): boolean {
  if (!asset) return false;
  return Boolean(
    (asset.filePath && asset.filePath.trim().length > 0) ||
      (asset.audioUrl && asset.audioUrl.trim().length > 0)
  );
}

/**
 * Resolves the unified list of equivalent BGM clips for the project,
 * falling back to legacy introBgm/outroBgm fields for backward compatibility.
 */
export function resolveEffectiveBgmClips(
  state: PodcastProjectState,
  fallbackBodyEndSec = 0
): BgmClipItem[] {
  if (Array.isArray(state.bgmClips)) {
    return state.bgmClips;
  }
  const out: BgmClipItem[] = [];
  if (hasBgmAssetAudio(state.introBgm)) {
    out.push({
      ...state.introBgm!,
      id: 'legacy_intro_bgm',
      startOffsetSec:
        typeof state.introBgm!.startOffsetSec === 'number' && state.introBgm!.startOffsetSec >= 0
          ? state.introBgm!.startOffsetSec
          : 0,
      customDurationSec: computeBgmClipDurationSec(state.introBgm!),
    });
  }
  if (hasBgmAssetAudio(state.outroBgm)) {
    const dur = computeBgmClipDurationSec(state.outroBgm!);
    out.push({
      ...state.outroBgm!,
      id: 'legacy_outro_bgm',
      startOffsetSec:
        typeof state.outroBgm!.startOffsetSec === 'number' && state.outroBgm!.startOffsetSec >= 0
          ? state.outroBgm!.startOffsetSec
          : Math.max(0, fallbackBodyEndSec - dur),
      customDurationSec: dur,
    });
  }
  return out;
}

export function computeIntroBgmDurationSec(state: PodcastProjectState): number {
  if (!state.introBgm?.enabled) {
    return 0;
  }
  // 仅接受上传的音乐（有 filePath 或 audioUrl）
  const hasAudio = Boolean(
    (state.introBgm.filePath && state.introBgm.filePath.trim().length > 0) ||
    (state.introBgm.audioUrl && state.introBgm.audioUrl.trim().length > 0)
  );
  if (!hasAudio) {
    return 0;
  }
  if (typeof state.introBgm.customDurationSec === 'number' && state.introBgm.customDurationSec > 0) {
    return Number(state.introBgm.customDurationSec.toFixed(2));
  }
  if (typeof state.introBgm.sourceEndSec === 'number') {
    const srcStart = Math.max(0, state.introBgm.sourceStartSec ?? 0);
    if (state.introBgm.sourceEndSec > srcStart + 0.05) {
      return Number((state.introBgm.sourceEndSec - srcStart).toFixed(2));
    }
  }
  if (typeof state.introBgm.durationSec === 'number' && state.introBgm.durationSec > 0) {
    return Number(state.introBgm.durationSec.toFixed(2));
  }
  return 10;
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

const editedTimelineCache = new WeakMap<PodcastProjectState, TimelineComputation>();

/**
 * Returns a memoized TimelineComputation keyed by the immutable PodcastProjectState reference.
 * Callers that mutate state objects in-place (such as unit tests) should call computeEditedTimeline directly.
 */
export function getCachedEditedTimeline(state: PodcastProjectState): TimelineComputation {
  const hit = editedTimelineCache.get(state);
  if (hit) return hit;
  const tl = computeEditedTimeline(state);
  editedTimelineCache.set(state, tl);
  return tl;
}

export function computeEditedTimeline(state: PodcastProjectState): TimelineComputation {
  const coldOpenDurationSec = computeColdOpenDurationSec(state);
  const introVoiceoverDurationSec = state.introVoiceover?.enabled
    ? Math.max(1, Number((state.introVoiceover.durationSec ?? 5).toFixed(2)))
    : 0;
  // 片头口播指定开始时间（未显式指定时，默认紧随金句之后）
  const introVoiceoverStartSec = state.introVoiceover?.enabled
    ? (typeof state.introVoiceover.startOffsetSec === 'number' && state.introVoiceover.startOffsetSec >= 0
        ? Number(state.introVoiceover.startOffsetSec.toFixed(2))
        : coldOpenDurationSec)
    : coldOpenDurationSec;
  const introBgmDurationSec = computeIntroBgmDurationSec(state);
  const introBgmStartSec =
    introBgmDurationSec > 0 &&
    typeof state.introBgm?.startOffsetSec === 'number' &&
    Number.isFinite(state.introBgm.startOffsetSec) &&
    state.introBgm.startOffsetSec >= 0
      ? Number(state.introBgm.startOffsetSec.toFixed(2))
      : 0;
  const introBgmEndSec = introBgmDurationSec > 0 ? introBgmStartSec + introBgmDurationSec : 0;
  const voicePrefixEndSec = state.introVoiceover?.enabled
    ? introVoiceoverStartSec + introVoiceoverDurationSec
    : coldOpenDurationSec;
  const minVoicePrefixSec = Math.max(coldOpenDurationSec, voicePrefixEndSec);
  const prefixDurationSec =
    typeof state.mainContentStartSec === 'number' &&
    Number.isFinite(state.mainContentStartSec) &&
    state.mainContentStartSec >= 0
      ? Number(Math.max(minVoicePrefixSec, state.mainContentStartSec).toFixed(2))
      : Number(Math.max(minVoicePrefixSec, introBgmEndSec).toFixed(2));
  let rawBodyDurationSec = 0;
  let editedBodyDurationSec = 0;

  const blockEditedStartsSec: Record<string, number> = {};
  const mappedTokens: MappedTokenTimeline[] = [];
  const playbackSpans: PlaybackSpan[] = [];

  let currentSpanIndex = 0;
  let activeSpan: PlaybackSpan | null = null;
  let lastKeptSourceEndSec: number | null = null;
  let sawCutSinceLastKept = false;
  let lastKeptWasCompressed = false;

  for (const block of state.blocks) {
    // Include collapsed retake duration in raw savings calculation
    if (block.retakeAttempts && block.retakeAttempts.length > 1) {
      const discardedSum = block.retakeAttempts.reduce((acc, a, idx) => {
        const chosen = block.selectedRetakeIndex ?? block.retakeAttempts!.length - 1;
        return idx === chosen ? acc : acc + a.durationSec;
      }, 0);
      rawBodyDurationSec += discardedSum;
    }

    let recordedBlockStart = false;

    for (const tok of block.tokens) {
      rawBodyDurationSec += tok.origDurationSec;

      if (tok.deleted) {
        sawCutSinceLastKept = true;
        const startSec = prefixDurationSec + editedBodyDurationSec;
        if (!recordedBlockStart) {
          blockEditedStartsSec[block.blockId] = r3(startSec);
          recordedBlockStart = true;
        }
        mappedTokens.push({
          tokenId: tok.id,
          blockId: block.blockId,
          speakerId: block.speakerId,
          editedStartSec: r3(startSec),
          editedEndSec: r3(startSec),
          effectiveSourceStartSec: r3(tok.sourceStartMs / 1000),
          spanIndex: currentSpanIndex,
          token: tok,
        });
        continue;
      }

      // 手动插入的空白时长（sourceStartMs === sourceEndMs）：断开硬件连续播放跨度，形成纯静音区间
      if (tok.insertedSilence || (tok.type === 'silence' && tok.sourceEndMs <= tok.sourceStartMs && tok.durationSec > 0)) {
        if (activeSpan) {
          activeSpan = null;
          currentSpanIndex++;
        }
        const silStartSec = prefixDurationSec + editedBodyDurationSec;
        const silDur = Math.max(0.05, tok.durationSec);
        editedBodyDurationSec += silDur;
        mappedTokens.push({
          tokenId: tok.id,
          blockId: block.blockId,
          speakerId: block.speakerId,
          editedStartSec: r3(silStartSec),
          editedEndSec: r3(silStartSec + silDur),
          effectiveSourceStartSec: r3(tok.sourceStartMs / 1000),
          spanIndex: -1,
          token: tok,
        });
        lastKeptWasCompressed = true;
        continue;
      }

      const rawTokSrcStartSec = tok.sourceStartMs / 1000;
      const rawSpanSec = Math.max(0, (tok.sourceEndMs - tok.sourceStartMs) / 1000);
      const isCompressed =
        (tok.type === 'silence' || Boolean(tok.subwordTrimmed)) &&
        rawSpanSec - tok.durationSec > (tok.subwordTrimmed ? 0.004 : 0.045);
      const naturalTokDur =
        !isCompressed && tok.type !== 'silence' && !tok.subwordTrimmed && rawSpanSec >= 0.015
          ? rawSpanSec
          : tok.durationSec;

      const explicitGapBeforeSec =
        typeof tok.gapBeforeSec === 'number' && Number.isFinite(tok.gapBeforeSec)
          ? Math.max(0, tok.gapBeforeSec)
          : null;

      let effectiveSrcStartSec = rawTokSrcStartSec;
      let effDur = naturalTokDur;
      let preRollSec = 0;

      // Preserve ALL uncut regions between kept tokens as a SINGLE continuous hardware PlaybackSpan (zero seeks / zero blanks!):
      // 1) Positive uncut inter-token gaps (natural breaths, long pauses, or music segments) stay 1:1 in the same span.
      // 2) Negative uncut multi-speaker turn overlaps advance monotonically from lastKeptSourceEndSec
      //    without backward <audio> seeking or cumulative +15ms drift!
      if (lastKeptSourceEndSec !== null) {
        const srcGapSec = rawTokSrcStartSec - lastKeptSourceEndSec;
        const gapWasExplicitlyEdited =
          explicitGapBeforeSec !== null &&
          (srcGapSec < -0.001 || Math.abs(explicitGapBeforeSec - Math.max(0, srcGapSec)) > 0.002);
        const hasTrueEditBoundary =
          sawCutSinceLastKept || lastKeptWasCompressed || gapWasExplicitlyEdited || srcGapSec < -120.0;

        if (hasTrueEditBoundary) {
          currentSpanIndex++;
          activeSpan = null;
          if (!sawCutSinceLastKept && !lastKeptWasCompressed && srcGapSec > 0.001) {
            rawBodyDurationSec += srcGapSec;
          }
          if (explicitGapBeforeSec !== null && explicitGapBeforeSec > 0.001) {
            preRollSec = Math.min(rawTokSrcStartSec, explicitGapBeforeSec);
            editedBodyDurationSec += explicitGapBeforeSec;
          }
        } else if (srcGapSec > 0.001) {
          // Uncut natural gap between kept tokens -> include 1:1 with zero seek!
          rawBodyDurationSec += srcGapSec;
          editedBodyDurationSec += srcGapSec;
        } else if (srcGapSec < -0.001) {
          // Uncut natural turn overlap -> advance linearly from lastKeptSourceEndSec without re-seeking backward!
          const tokRawEndSec = rawTokSrcStartSec + naturalTokDur;
          effectiveSrcStartSec = lastKeptSourceEndSec;
          effDur = Math.max(0, tokRawEndSec - lastKeptSourceEndSec);
          // Adjust rawBodyDurationSec so overlap isn't double-counted as fake "saved" time
          rawBodyDurationSec = Math.max(0, rawBodyDurationSec - (tok.origDurationSec - effDur));
        }
      } else if (explicitGapBeforeSec !== null && explicitGapBeforeSec > 0.001) {
        preRollSec = Math.min(rawTokSrcStartSec, explicitGapBeforeSec);
        editedBodyDurationSec += explicitGapBeforeSec;
      }

      const startSec = prefixDurationSec + editedBodyDurationSec;
      if (!recordedBlockStart) {
        blockEditedStartsSec[block.blockId] = r3(startSec);
        recordedBlockStart = true;
      }
      const endSec = startSec + effDur;
      const tokSrcEndSec = effectiveSrcStartSec + effDur;

      if (!activeSpan) {
        activeSpan = {
          spanIndex: currentSpanIndex,
          editedStartSec: startSec - preRollSec,
          editedEndSec: endSec,
          sourceStartSec: effectiveSrcStartSec - preRollSec,
          sourceEndSec: tokSrcEndSec,
        };
        playbackSpans.push(activeSpan);
      } else {
        // Keep editedEndSec and sourceEndSec strictly 1:1 locked within a continuous span
        activeSpan.editedEndSec = endSec;
        activeSpan.sourceEndSec =
          activeSpan.sourceStartSec + (endSec - activeSpan.editedStartSec);
      }

      lastKeptSourceEndSec = tokSrcEndSec;
      sawCutSinceLastKept = false;
      lastKeptWasCompressed = isCompressed;

      mappedTokens.push({
        tokenId: tok.id,
        blockId: block.blockId,
        speakerId: block.speakerId,
        editedStartSec: r3(startSec),
        editedEndSec: r3(endSec),
        effectiveSourceStartSec: r3(effectiveSrcStartSec),
        spanIndex: currentSpanIndex,
        token: tok,
      });

      editedBodyDurationSec += effDur;
    }

    if (!recordedBlockStart) {
      blockEditedStartsSec[block.blockId] = r3(prefixDurationSec + editedBodyDurationSec);
    }
  }

  // 当尚未进行 ASR 识别或 blocks 为空时，若音轨已存在，正文时长兜底为音轨最大时长，确保纯音频/未识别状态下亦可正常播放审听
  if (editedBodyDurationSec === 0 && state.tracks.length > 0) {
    const maxTrackSec = Math.max(
      0,
      ...state.tracks.map((t) => (t.durationMs && t.durationMs > 0 ? t.durationMs / 1000 : 0))
    );
    if (maxTrackSec > 0.05) {
      rawBodyDurationSec = maxTrackSec;
      editedBodyDurationSec = maxTrackSec;
      if (playbackSpans.length === 0) {
        playbackSpans.push({
          spanIndex: 0,
          editedStartSec: prefixDurationSec,
          editedEndSec: prefixDurationSec + maxTrackSec,
          sourceStartSec: 0,
          sourceEndSec: maxTrackSec,
        });
      }
    }
  }

  const savedDurationSec = Math.max(0, Number((rawBodyDurationSec - editedBodyDurationSec).toFixed(2)));
  const bodyEndSec = prefixDurationSec + editedBodyDurationSec;
  let maxBgmEndSec = bodyEndSec;
  if (Array.isArray(state.bgmClips)) {
    for (const clip of state.bgmClips) {
      if (!clip.enabled || !hasBgmAssetAudio(clip)) continue;
      const startS = Math.max(0, clip.startOffsetSec ?? 0);
      const durS = computeBgmClipDurationSec(clip);
      maxBgmEndSec = Math.max(maxBgmEndSec, startS + durS);
    }
  } else {
    let outroEndSec = bodyEndSec;
    if (
      state.outroBgm?.enabled &&
      hasBgmAssetAudio(state.outroBgm) &&
      typeof state.outroBgm.startOffsetSec === 'number' &&
      Number.isFinite(state.outroBgm.startOffsetSec) &&
      state.outroBgm.startOffsetSec >= 0
    ) {
      const outroDur = computeBgmClipDurationSec(state.outroBgm);
      outroEndSec = state.outroBgm.startOffsetSec + outroDur;
    }
    maxBgmEndSec = Math.max(bodyEndSec, introBgmEndSec, outroEndSec);
  }
  const totalEditedDurationSec = Number(Math.max(bodyEndSec, maxBgmEndSec).toFixed(2));

  const chapters: TimelineComputation['chapters'] = [];
  if (coldOpenDurationSec > 0) {
    chapters.push({
      timeFormatted: '00:00',
      timeSec: 0,
      title: `🔥 本期高光抢先听 (${state.highlights.length}段精选 + BGM智能闪避)`,
      isColdOpen: true,
    });
  } else if (introBgmDurationSec > 0) {
    chapters.push({
      timeFormatted: '00:00',
      timeSec: 0,
      title: `🎵 片头音乐 (${introBgmDurationSec.toFixed(1)}s)`,
      isColdOpen: true,
    });
  }
  if (introVoiceoverDurationSec > 0) {
    chapters.push({
      timeFormatted: formatMmSs(introVoiceoverStartSec),
      timeSec: introVoiceoverStartSec,
      title: `🎙️ 片头固定口播 (${state.introVoiceover?.fileName ?? '片头口播'})`,
      isColdOpen: true,
    });
  }

  for (const block of state.blocks) {
    const hasRemaining = block.tokens.some((t) => !t.deleted);
    if (hasRemaining) {
      const tSec = blockEditedStartsSec[block.blockId] ?? 0;
      chapters.push({
        timeFormatted: formatMmSs(tSec),
        timeSec: tSec,
        title: block.chapterTitle,
      });
    }
  }

  const overlapRegions = computeOverlapTimelineRegions(state, playbackSpans);

  return {
    prefixDurationSec,
    coldOpenDurationSec,
    introBgmDurationSec,
    introVoiceoverDurationSec,
    introVoiceoverStartSec,
    rawBodyDurationSec: Number(rawBodyDurationSec.toFixed(2)),
    editedBodyDurationSec: Number(editedBodyDurationSec.toFixed(2)),
    savedDurationSec,
    totalEditedDurationSec,
    blockEditedStartsSec,
    chapters,
    mappedTokens,
    playbackSpans,
    overlapRegions,
  };
}

function mapSourceMsToEditedRange(
  srcStartMs: number,
  srcEndMs: number,
  playbackSpans: PlaybackSpan[],
  spansMonotonic = true
): [number, number] | null {
  const sSec = srcStartMs / 1000;
  const eSec = srcEndMs / 1000;
  if (eSec - sSec < 0.03 || playbackSpans.length === 0) return null;

  let startIdx = 0;
  if (spansMonotonic) {
    let lo = 0;
    let hi = playbackSpans.length - 1;
    startIdx = playbackSpans.length;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (playbackSpans[mid].sourceEndSec > sSec) {
        startIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
  }

  let minEdit = Number.POSITIVE_INFINITY;
  let maxEdit = Number.NEGATIVE_INFINITY;
  for (let i = startIdx; i < playbackSpans.length; i++) {
    const sp = playbackSpans[i];
    if (spansMonotonic && sp.sourceStartSec >= eSec) break;
    const ov0 = Math.max(sSec, sp.sourceStartSec);
    const ov1 = Math.min(eSec, sp.sourceEndSec);
    if (ov1 - ov0 >= 0.03) {
      const ed0 = sp.editedStartSec + (ov0 - sp.sourceStartSec);
      const ed1 = sp.editedStartSec + (ov1 - sp.sourceStartSec);
      if (ed0 < minEdit) minEdit = ed0;
      if (ed1 > maxEdit) maxEdit = ed1;
    }
  }
  if (!Number.isFinite(minEdit) || maxEdit <= minEdit) return null;
  return [Number(minEdit.toFixed(3)), Number(maxEdit.toFixed(3))];
}

function sampleTrackMaxPeakInRange(
  peaks: number[],
  durationMs: number | undefined,
  offsetMs: number,
  startMs: number,
  endMs: number
): number | null {
  if (!durationMs || durationMs <= 0 || peaks.length < 4) return null;
  const sAdj = Math.max(0, startMs - offsetMs);
  const eAdj = Math.min(durationMs, endMs - offsetMs);
  if (eAdj <= sAdj) return 0;
  const nBins = peaks.length;
  const i0 = Math.max(0, Math.min(nBins - 1, Math.floor((sAdj / durationMs) * nBins)));
  const i1 = Math.max(
    i0,
    Math.min(nBins - 1, Math.floor((Math.max(sAdj, eAdj - 0.001) / durationMs) * nBins))
  );
  let pk = 0;
  for (let i = i0; i <= i1; i++) {
    if (peaks[i] > pk) pk = peaks[i];
  }
  return pk;
}

function computeOverlapTimelineRegions(
  state: PodcastProjectState,
  playbackSpans: PlaybackSpan[]
): OverlapTimelineRegion[] {
  if (state.blocks.length === 0 || playbackSpans.length === 0) return [];

  let spansMonotonic = true;
  for (let i = 1; i < playbackSpans.length; i++) {
    if (
      playbackSpans[i].sourceStartSec < playbackSpans[i - 1].sourceStartSec ||
      playbackSpans[i].sourceEndSec < playbackSpans[i - 1].sourceEndSec
    ) {
      spansMonotonic = false;
      break;
    }
  }

  const trackById = new Map(state.tracks.map((t) => [t.id, t]));
  const activeSpeakerTracks = (
    state.tracks.some((t) => !t.isRef) ? state.tracks.filter((t) => !t.isRef) : state.tracks
  ).filter((t) => !t.muted);

  const vocalTokensByBlock = state.blocks.map((blk) =>
    blk.tokens.filter((t) => !t.deleted && t.type !== 'silence' && !t.trackMuted)
  );

  const sameRoom = state.recordingMode === 'same_room_sync';
  const regions: OverlapTimelineRegion[] = [];
  const regionsByKey = new Map<string, OverlapTimelineRegion[]>();

  const decisionPriority = (status?: OverlapDecisionStatus): number => {
    if (status === 'muted_secondary' || status === 'kept_both') return 3;
    if (status === 'pending_decision') return 2;
    return 1;
  };

  const classifyOverlapCandidate = (
    priTrack: SpeakerTrack | undefined,
    secTr: SpeakerTrack | undefined,
    sourceStartMs: number,
    sourceEndMs: number,
    muted: boolean,
    keepFullVolume: boolean
  ): {
    waveformSimilarity?: number;
    classification?: OverlapSpeechClassification;
    decisionStatus: OverlapDecisionStatus;
    isLoudSimilarBleed: boolean;
  } => {
    const sim = computeTrackWaveformSimilarityInRange(
      priTrack,
      secTr,
      sourceStartMs,
      sourceEndMs,
      state.recordingMode
    );
    const priPeakFallback = priTrack
      ? sampleTrackMaxPeakInRange(
          priTrack.peaks,
          priTrack.durationMs,
          sameRoom ? 0 : priTrack.syncOffsetMs || 0,
          sourceStartMs,
          sourceEndMs
        )
      : null;
    const secPeakFallback = secTr
      ? sampleTrackMaxPeakInRange(
          secTr.peaks,
          secTr.durationMs,
          sameRoom ? 0 : secTr.syncOffsetMs || 0,
          sourceStartMs,
          sourceEndMs
        )
      : null;
    const strongSecondaryVocal = hasStrongSecondaryVocalLevel({
      priPeak: sim.hasEnvelopeData ? sim.trackAMaxPeak : priPeakFallback,
      secPeak: sim.hasEnvelopeData ? sim.trackBMaxPeak : secPeakFallback,
      priRms: sim.trackARms,
      secRms: sim.trackBRms,
      hasEnvelopeData: sim.hasEnvelopeData,
    });
    const isLoudSimilarBleed =
      state.autoSoloMode === 'hard_mute' &&
      sim.sufficientData &&
      sim.classification === 'bleed_crosstalk';

    let decisionStatus: OverlapDecisionStatus;
    if (muted) {
      decisionStatus = 'muted_secondary';
    } else if (keepFullVolume) {
      decisionStatus = 'kept_both';
    } else if (isLoudSimilarBleed || !strongSecondaryVocal) {
      decisionStatus = 'auto_bleed_suppressed';
    } else {
      decisionStatus = 'pending_decision';
    }

    return {
      waveformSimilarity: sim.sufficientData ? sim.similarity : undefined,
      classification: sim.sufficientData ? sim.classification : undefined,
      decisionStatus,
      isLoudSimilarBleed,
    };
  };

  const pushOrMergeRegion = (cand: OverlapTimelineRegion) => {
    const key = `${cand.blockId}|${cand.secondarySpeakerId}`;
    const bucket = regionsByKey.get(key);
    if (bucket) {
      const existing = bucket.find(
        (r) =>
          cand.sourceStartMs <= r.sourceEndMs + 250 &&
          cand.sourceEndMs >= r.sourceStartMs - 250
      );
      if (existing) {
        existing.editedStartSec = Math.min(existing.editedStartSec, cand.editedStartSec);
        existing.editedEndSec = Math.max(existing.editedEndSec, cand.editedEndSec);
        existing.sourceStartMs = Math.min(existing.sourceStartMs, cand.sourceStartMs);
        existing.sourceEndMs = Math.max(existing.sourceEndMs, cand.sourceEndMs);
        if (!existing.text && cand.text) existing.text = cand.text;
        if (decisionPriority(cand.decisionStatus) > decisionPriority(existing.decisionStatus)) {
          existing.decisionStatus = cand.decisionStatus;
        }
        if (
          typeof cand.waveformSimilarity === 'number' &&
          (existing.waveformSimilarity === undefined ||
            cand.waveformSimilarity < existing.waveformSimilarity)
        ) {
          existing.waveformSimilarity = cand.waveformSimilarity;
          existing.classification = cand.classification;
        }
        return;
      }
      bucket.push(cand);
    } else {
      regionsByKey.set(key, [cand]);
    }
    regions.push(cand);
  };

  for (let bIdx = 0; bIdx < state.blocks.length; bIdx++) {
    const blk = state.blocks[bIdx];
    const vocalTokens = vocalTokensByBlock[bIdx];
    if (vocalTokens.length === 0) continue;

    const blkStartMs = vocalTokens[0].sourceStartMs;
    const blkEndMs = vocalTokens[vocalTokens.length - 1].sourceEndMs;
    const priTrack = trackById.get(blk.speakerId);
    const priSpeakerName = priTrack?.name || blk.speakerId;
    const priOffsetMs = sameRoom ? 0 : priTrack?.syncOffsetMs || 0;

    // 1. Explicit overlapNote attached to the block
    if (blk.overlapNote) {
      const ov = blk.overlapNote;
      const mapped = mapSourceMsToEditedRange(
        ov.sourceStartMs,
        ov.sourceEndMs,
        playbackSpans,
        spansMonotonic
      );
      if (mapped) {
        const secTr = trackById.get(ov.speakerId);
        const ovMuted = Boolean(ov.muted);
        const ovKeepFull = Boolean(ov.keepFullVolume);
        const cls = classifyOverlapCandidate(
          priTrack,
          secTr,
          ov.sourceStartMs,
          ov.sourceEndMs,
          ovMuted,
          ovKeepFull
        );
        pushOrMergeRegion({
          id: ov.id || `ov_${blk.blockId}`,
          blockId: blk.blockId,
          editedStartSec: mapped[0],
          editedEndSec: mapped[1],
          sourceStartMs: ov.sourceStartMs,
          sourceEndMs: ov.sourceEndMs,
          primarySpeakerId: blk.speakerId,
          primarySpeakerName: priSpeakerName,
          secondarySpeakerId: ov.speakerId,
          secondarySpeakerName: secTr?.name || ov.speakerName,
          text: ov.text,
          muted: ovMuted,
          keepFullVolume: ovKeepFull,
          waveformSimilarity: cls.waveformSimilarity,
          classification: cls.classification,
          decisionStatus: cls.decisionStatus,
        });
      }
    }

    // 2. Cross-block multi-speaker speech overlap (next speaker starts talking before current speaker's words finish)
    for (let nextIdx = bIdx + 1; nextIdx < state.blocks.length; nextIdx++) {
      const other = state.blocks[nextIdx];
      const otherVocal = vocalTokensByBlock[nextIdx];
      if (otherVocal.length === 0) continue;
      if (otherVocal[0].sourceStartMs >= blkEndMs - 60) break;
      if (other.speakerId === blk.speakerId) continue;

      const overlappedToks = otherVocal.filter(
        (t) => Math.min(blkEndMs, t.sourceEndMs) - Math.max(blkStartMs, t.sourceStartMs) >= 80
      );
      if (overlappedToks.length > 0) {
        const ovStartMs = Math.max(blkStartMs, overlappedToks[0].sourceStartMs);
        const ovEndMs = Math.min(blkEndMs, overlappedToks[overlappedToks.length - 1].sourceEndMs);
        if (ovEndMs - ovStartMs >= 80) {
          const mapped = mapSourceMsToEditedRange(
            ovStartMs,
            ovEndMs,
            playbackSpans,
            spansMonotonic
          );
          if (mapped) {
            const secTr = trackById.get(other.speakerId);
            const matchNote =
              blk.overlapNote && blk.overlapNote.speakerId === other.speakerId
                ? blk.overlapNote
                : undefined;
            const ovMuted = Boolean(matchNote?.muted);
            const ovKeepFull = Boolean(matchNote?.keepFullVolume);
            const cls = classifyOverlapCandidate(
              priTrack,
              secTr,
              ovStartMs,
              ovEndMs,
              ovMuted,
              ovKeepFull
            );
            pushOrMergeRegion({
              id: matchNote?.id || `ov_xturn_${blk.blockId}_${other.blockId}`,
              blockId: blk.blockId,
              editedStartSec: mapped[0],
              editedEndSec: mapped[1],
              sourceStartMs: ovStartMs,
              sourceEndMs: ovEndMs,
              primarySpeakerId: blk.speakerId,
              primarySpeakerName: priSpeakerName,
              secondarySpeakerId: other.speakerId,
              secondarySpeakerName: secTr?.name || other.speakerId,
              text: overlappedToks.map((t) => t.text).join('').trim(),
              muted: ovMuted,
              keepFullVolume: ovKeepFull,
              waveformSimilarity: cls.waveformSimilarity,
              classification: cls.classification,
              decisionStatus: cls.decisionStatus,
            });
          }
        }
      }
    }

    // 3. Acoustic VAD segment overlap on secondary tracks (captures untranscribed simultaneous speech while filtering room bleed)
    if (activeSpeakerTracks.length >= 2) {
      for (const secTr of activeSpeakerTracks) {
        const segs = secTr.detectedSegments;
        if (secTr.id === blk.speakerId || !segs?.length) continue;
        const secOffsetMs = sameRoom ? 0 : secTr.syncOffsetMs || 0;

        let sLo = 0;
        let sHi = segs.length - 1;
        let segStartIdx = segs.length;
        while (sLo <= sHi) {
          const mid = (sLo + sHi) >>> 1;
          if (segs[mid].endMs + secOffsetMs > blkStartMs + 120) {
            segStartIdx = mid;
            sHi = mid - 1;
          } else {
            sLo = mid + 1;
          }
        }

        for (let sIdx = segStartIdx; sIdx < segs.length; sIdx++) {
          const seg = segs[sIdx];
          if (seg.isSilence) continue;
          const segSrcStart = seg.startMs + secOffsetMs;
          const segSrcEnd = seg.endMs + secOffsetMs;
          if (segSrcEnd <= blkStartMs + 120) continue;
          if (segSrcStart >= blkEndMs - 120) break;

          // Verify overlap against actual voiced word tokens (not inside a long pause capsule!)
          let vtLo = 0;
          let vtHi = vocalTokens.length;
          while (vtLo < vtHi) {
            const vtMid = (vtLo + vtHi) >>> 1;
            if (vocalTokens[vtMid].sourceEndMs <= segSrcStart) {
              vtLo = vtMid + 1;
            } else {
              vtHi = vtMid;
            }
          }
          for (let vtIdx = vtLo; vtIdx < vocalTokens.length; vtIdx++) {
            const vt = vocalTokens[vtIdx];
            if (vt.sourceStartMs >= segSrcEnd) break;
            const ovS = Math.max(vt.sourceStartMs, segSrcStart);
            const ovE = Math.min(vt.sourceEndMs, segSrcEnd);
            if (ovE - ovS < 180) continue;

            const priPeak = priTrack
              ? sampleTrackMaxPeakInRange(priTrack.peaks, priTrack.durationMs, priOffsetMs, ovS, ovE)
              : null;
            const secPeak = sampleTrackMaxPeakInRange(
              secTr.peaks,
              secTr.durationMs,
              secOffsetMs,
              ovS,
              ovE
            );
            // Filter out room mic bleed: secondary track peak must be genuinely loud vocal energy
            const isVeryLoudSecVad =
              secPeak !== null && secPeak >= 0.42 && (priPeak === null || secPeak >= priPeak * 0.38);
            if (
              secPeak !== null &&
              !isVeryLoudSecVad &&
              (secPeak < 0.16 || (priPeak !== null && secPeak < priPeak * 0.52))
            ) {
              continue;
            }

            const mapped = mapSourceMsToEditedRange(ovS, ovE, playbackSpans, spansMonotonic);
            if (mapped) {
              const matchNote =
                blk.overlapNote && blk.overlapNote.speakerId === secTr.id
                  ? blk.overlapNote
                  : undefined;
              const ovMuted = Boolean(matchNote?.muted);
              const ovKeepFull = Boolean(matchNote?.keepFullVolume);
              const cls = classifyOverlapCandidate(
                priTrack,
                secTr,
                ovS,
                ovE,
                ovMuted,
                ovKeepFull
              );
              if (cls.isLoudSimilarBleed && !ovKeepFull && !ovMuted) {
                continue;
              }
              pushOrMergeRegion({
                id: matchNote?.id || `ov_vad_${blk.blockId}_${secTr.id}_${ovS}`,
                blockId: blk.blockId,
                editedStartSec: mapped[0],
                editedEndSec: mapped[1],
                sourceStartMs: ovS,
                sourceEndMs: ovE,
                primarySpeakerId: blk.speakerId,
                primarySpeakerName: priSpeakerName,
                secondarySpeakerId: secTr.id,
                secondarySpeakerName: secTr.name,
                text: matchNote?.text,
                muted: ovMuted,
                keepFullVolume: ovKeepFull,
                waveformSimilarity: cls.waveformSimilarity,
                classification: cls.classification,
                decisionStatus: cls.decisionStatus,
              });
            }
          }
        }
      }
    }
  }

  regions.sort((a, b) => a.editedStartSec - b.editedStartSec);
  return regions;
}

/**
 * Compiles non-deleted tokens into continuous EDL segments with adaptive equal-power crossfade
 * and smart cross-sentence natural micro-pause insertion.
 */
export function buildEdlKeepSegments(
  state: PodcastProjectState,
  options?: { hiResEnvelopes?: Map<string, HiResWaveformEnvelope> }
): EdlKeepSegmentDto[] {
  const segments: EdlKeepSegmentDto[] = [];
  let current: EdlKeepSegmentDto | null = null;
  let prevDeletedWasSentenceBreak = false;
  let sawCutSinceCurrent = false;
  let prevWasCompressed = false;
  let lastKeptText = '';
  const hasAcoustic = hasUsableAcousticEnvelope(state.tracks, options?.hiResEnvelopes);
  const candidates = hasAcoustic
    ? getAcousticCandidateTracks(state.tracks, undefined, options?.hiResEnvelopes)
    : [];
  const { noiseFloor, speechRef } = hasAcoustic
    ? resolveTrackCalibrationBounds(candidates, options?.hiResEnvelopes)
    : { noiseFloor: 0.012, speechRef: 0.38 };
  const activeSeamThresh = Math.max(
    noiseFloor * 1.6,
    noiseFloor + Math.max(0.02, speechRef - noiseFloor) * 0.18
  );
  const resolveAdaptiveSeamCrossfadeMs = (
    prevEndMs: number,
    nextStartMs: number,
    isSentenceBreak: boolean
  ): number => {
    if (isSentenceBreak) return 48;
    if (!hasAcoustic || candidates.length === 0) return 36;
    const prevAmp = sampleCombinedAcousticEnvelopeMs(
      candidates,
      state.recordingMode,
      Math.max(0, prevEndMs - 4),
      options?.hiResEnvelopes
    );
    const nextAmp = sampleCombinedAcousticEnvelopeMs(
      candidates,
      state.recordingMode,
      nextStartMs + 4,
      options?.hiResEnvelopes
    );
    return Math.max(prevAmp, nextAmp) >= activeSeamThresh ? 44 : 36;
  };

  for (const block of state.blocks) {
    for (const tok of block.tokens) {
      if (tok.deleted) {
        sawCutSinceCurrent = true;
        if (/[。？！!?]/.test(tok.text) || tok.type === 'silence') {
          prevDeletedWasWasBreak();
        }
        if (current) {
          // If both sides of a large deletion are sentence boundaries, add a 280ms natural breathing micro-pause
          if (/[。？！!?]$/.test(lastKeptText)) {
            current.pauseAfterMs = 280;
            current.crossfadeMs = 48;
          }
          segments.push(current);
          current = null;
        }
        continue;
      }

      if (tok.insertedSilence || (tok.type === 'silence' && tok.sourceEndMs <= tok.sourceStartMs && tok.durationSec > 0)) {
        const extraPauseMs = Math.max(50, Math.round(tok.durationSec * 1000));
        if (current) {
          current.pauseAfterMs += extraPauseMs;
          segments.push(current);
          current = null;
        } else if (segments.length > 0) {
          segments[segments.length - 1].pauseAfterMs += extraPauseMs;
        }
        sawCutSinceCurrent = true;
        continue;
      }

      const rawDurMs = Math.max(0, tok.sourceEndMs - tok.sourceStartMs);
      const isCompressed =
        (tok.type === 'silence' || Boolean(tok.subwordTrimmed)) &&
        rawDurMs - tok.durationSec * 1000 > (tok.subwordTrimmed ? 4 : 45);
      const effEndMs = isCompressed
        ? tok.sourceStartMs + Math.round(tok.durationSec * 1000)
        : tok.sourceEndMs;
      const explicitGapMs =
        typeof tok.gapBeforeSec === 'number' && Number.isFinite(tok.gapBeforeSec)
          ? Math.max(0, Math.round(tok.gapBeforeSec * 1000))
          : null;
      const preRollMs =
        explicitGapMs !== null ? Math.min(tok.sourceStartMs, explicitGapMs) : 0;

      if (!current) {
        let seamCrossfadeMs = prevDeletedWasSentenceBreak ? 48 : 36;
        if (explicitGapMs !== null && segments.length > 0) {
          segments[segments.length - 1].pauseAfterMs = 0;
        }
        const startMs = Math.max(0, tok.sourceStartMs - preRollMs);
        if (segments.length > 0) {
          seamCrossfadeMs = resolveAdaptiveSeamCrossfadeMs(
            segments[segments.length - 1].sourceEndMs,
            startMs,
            prevDeletedWasSentenceBreak
          );
        }
        current = {
          sourceStartMs: startMs,
          sourceEndMs: effEndMs,
          crossfadeMs: seamCrossfadeMs,
          pauseAfterMs: 0,
        };
        prevDeletedWasSentenceBreak = false;
      } else {
        const rawGapMs = tok.sourceStartMs - current.sourceEndMs;
        const gapExplicitlyEdited =
          explicitGapMs !== null &&
          (rawGapMs < -1 || Math.abs(explicitGapMs - Math.max(0, rawGapMs)) > 2);
        if (
          !sawCutSinceCurrent &&
          !prevWasCompressed &&
          !gapExplicitlyEdited &&
          rawGapMs >= -120000
        ) {
          // Uncut natural inter-word breath, long music/pause, or turn overlap -> keep as ONE continuous master segment!
          current.sourceEndMs = Math.max(current.sourceEndMs, effEndMs);
        } else {
          const startMs = Math.max(0, tok.sourceStartMs - preRollMs);
          const seamCrossfadeMs = resolveAdaptiveSeamCrossfadeMs(
            current.sourceEndMs,
            startMs,
            false
          );
          segments.push(current);
          current = {
            sourceStartMs: startMs,
            sourceEndMs: effEndMs,
            crossfadeMs: seamCrossfadeMs,
            pauseAfterMs: 0,
          };
        }
      }

      sawCutSinceCurrent = false;
      prevWasCompressed = isCompressed;
      if (tok.type === 'word') {
        lastKeptText = tok.text;
      }
    }
  }

  function prevDeletedWasWasBreak() {
    prevDeletedWasSentenceBreak = true;
  }

  if (current) {
    segments.push(current);
  }
  return segments;
}

/**
 * Coalesces adjacent blocks belonging to the same speaker when an intervening block's tokens were all deleted!
 */
export interface CoalescedTurnGroup {
  groupKey: string;
  speakerId: string;
  blocks: TranscriptBlock[];
  coalescedAcrossCut: boolean;
}

export function coalesceChronologicalBlocks(blocks: TranscriptBlock[]): CoalescedTurnGroup[] {
  const groups: CoalescedTurnGroup[] = [];
  let sawFullyDeletedIntervening = false;
  let lastActiveGroupIdx = -1;

  for (const block of blocks) {
    const isAllDeleted = block.tokens.every((t) => t.deleted);
    if (isAllDeleted) {
      groups.push({
        groupKey: block.blockId,
        speakerId: block.speakerId,
        blocks: [block],
        coalescedAcrossCut: false,
      });
      sawFullyDeletedIntervening = true;
      continue;
    }

    if (
      sawFullyDeletedIntervening &&
      lastActiveGroupIdx >= 0 &&
      groups[lastActiveGroupIdx].speakerId === block.speakerId
    ) {
      groups[lastActiveGroupIdx].blocks.push(block);
      groups[lastActiveGroupIdx].coalescedAcrossCut = true;
    } else {
      lastActiveGroupIdx = groups.length;
      groups.push({
        groupKey: block.blockId,
        speakerId: block.speakerId,
        blocks: [block],
        coalescedAcrossCut: false,
      });
    }
    sawFullyDeletedIntervening = false;
  }

  return groups;
}

/**
 * 计算文本去空白后的视觉字符数（中文/全角计 1，ASCII 计 0.55）。
 */
export function computeDeckVisualCharCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 32) continue; // 忽略空白字符
    count += code <= 0x7f ? 0.55 : 1;
  }
  return count;
}

/**
 * 根据预览文本视觉长度（及是否存在重合条、字号缩放）计算横向发言块卡片自适应宽度 (px)。
 */
export function computeHorizontalDeckCardWidthPx(
  previewText: string,
  hasOverlaps = false,
  fontScale = 1
): number {
  const vChars = computeDeckVisualCharCount(previewText);
  let width: number;
  if (vChars <= 6) {
    width = Math.max(132, Math.round(120 + vChars * 6));
  } else if (vChars <= 22) {
    width = Math.round(156 + (vChars - 6) * 4.0);
  } else if (vChars <= 55) {
    width = Math.round(220 + (vChars - 22) * 2.0);
  } else {
    width = Math.min(320, Math.round(286 + (vChars - 55) * 0.8));
  }
  const baseWidth = hasOverlaps ? Math.max(188, width) : width;
  if (fontScale <= 1) return baseWidth;
  return Math.min(440, Math.round(baseWidth * fontScale));
}

function getTurnGroupStats(
  group: CoalescedTurnGroup,
  mappedByTokenId: ReadonlyMap<string, MappedTokenTimeline>
): {
  hasVisibleTokens: boolean;
  startSec: number;
  endSec: number;
  visualChars: number;
} {
  let hasVisibleTokens = false;
  let startSec = Infinity;
  let endSec = -Infinity;
  let textAcc = '';

  for (const b of group.blocks) {
    for (const t of b.tokens) {
      if (t.deleted) continue;
      if (t.type !== 'silence') {
        textAcc += t.bleeped ? '消音' : t.text;
      }
      if (t.type === 'silence' && t.durationSec < 0.55 && !t.mouthClickCleaned) {
        continue;
      }
      const mapped = mappedByTokenId.get(t.id);
      if (!mapped) continue;
      hasVisibleTokens = true;
      if (mapped.editedStartSec < startSec) startSec = mapped.editedStartSec;
      if (mapped.editedEndSec > endSec) endSec = mapped.editedEndSec;
    }
  }

  return {
    hasVisibleTokens,
    startSec: Number.isFinite(startSec) ? startSec : 0,
    endSec: Number.isFinite(endSec) ? endSec : 0,
    visualChars: computeDeckVisualCharCount(textAcc),
  };
}

/**
 * 在横向布局下合并同一发言人连续且间隔较短的碎发言块，减少视觉碎片感与留白浪费。
 */
export function mergeCompactDeckTurnGroups(
  groups: CoalescedTurnGroup[],
  mappedByTokenId: ReadonlyMap<string, MappedTokenTimeline>,
  options?: { maxMergedChars?: number; maxGapSec?: number }
): CoalescedTurnGroup[] {
  const maxMergedChars = options?.maxMergedChars ?? 96;
  const maxGapSec = options?.maxGapSec ?? 4.0;

  const out: CoalescedTurnGroup[] = [];
  let lastActiveOutIdx = -1;
  let lastActiveStats: { endSec: number; visualChars: number } | null = null;
  let sawEmptyBetween = false;

  for (const grp of groups) {
    const stats = getTurnGroupStats(grp, mappedByTokenId);
    if (!stats.hasVisibleTokens) {
      out.push({
        groupKey: grp.groupKey,
        speakerId: grp.speakerId,
        blocks: [...grp.blocks],
        coalescedAcrossCut: grp.coalescedAcrossCut,
      });
      sawEmptyBetween = true;
      continue;
    }

    if (lastActiveOutIdx >= 0 && lastActiveStats !== null) {
      const prev = out[lastActiveOutIdx];
      if (prev.speakerId === grp.speakerId) {
        const gapSec = Math.max(0, stats.startSec - lastActiveStats.endSec);
        const totalChars: number = lastActiveStats.visualChars + stats.visualChars;
        const hasShortPiece = Math.min(lastActiveStats.visualChars, stats.visualChars) <= 10;

        if (
          gapSec <= maxGapSec &&
          (totalChars <= maxMergedChars || (hasShortPiece && totalChars <= 120))
        ) {
          prev.blocks.push(...grp.blocks);
          prev.coalescedAcrossCut =
            prev.coalescedAcrossCut || grp.coalescedAcrossCut || sawEmptyBetween;
          lastActiveStats = {
            endSec: Math.max(lastActiveStats.endSec, stats.endSec),
            visualChars: totalChars,
          };
          sawEmptyBetween = false;
          continue;
        }
      }
    }

    out.push({
      groupKey: grp.groupKey,
      speakerId: grp.speakerId,
      blocks: [...grp.blocks],
      coalescedAcrossCut: grp.coalescedAcrossCut,
    });
    lastActiveOutIdx = out.length - 1;
    lastActiveStats = {
      endSec: stats.endSec,
      visualChars: stats.visualChars,
    };
    sawEmptyBetween = false;
  }

  return out;
}

export interface WaveformCutOutcome {
  nextBlocks: TranscriptBlock[];
  fullDeletedCount: number;
  subwordTrimmedCount: number;
  affectedText: string;
  sourceRangeMs: [number, number] | null;
  newlyDeletedIds?: Set<string>;
  seamOptimizedCount?: number;
}

function getAcousticCandidateTracks(
  tracks: SpeakerTrack[],
  speakerId?: string,
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): SpeakerTrack[] {
  const isUsable = (t: SpeakerTrack): boolean => {
    if (t.muted) return false;
    const hr = hiResEnvelopes?.get(t.id);
    if (hr && hr.numBins >= 16) return true;
    return (t.durationMs ?? 0) > 0 && t.peaks.length >= 16;
  };
  if (speakerId) {
    const preferred = tracks.filter((t) => t.id === speakerId && isUsable(t));
    if (preferred.length > 0) return preferred;
  }
  return tracks.filter((t) => !t.isRef && isUsable(t));
}

function hasUsableAcousticEnvelope(
  tracks: SpeakerTrack[],
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): boolean {
  for (const t of tracks) {
    if (t.isRef || t.muted) continue;
    const hr = hiResEnvelopes?.get(t.id);
    if (hr && hr.numBins >= 32) return true;
    if ((t.durationMs ?? 0) > 0 && t.peaks.length >= 32 && t.durationMs! / t.peaks.length <= 60) {
      return true;
    }
  }
  return false;
}

function sampleCombinedAcousticEnvelopeMs(
  candidates: ReadonlyArray<SpeakerTrack>,
  recordingMode: RecordingMode,
  ms: number,
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): number {
  let peak = 0;
  for (let i = 0; i < candidates.length; i++) {
    const tr = candidates[i];
    const v = sampleTrackEnvelopeAtMs(tr, ms, recordingMode, hiResEnvelopes?.get(tr.id));
    if (v > peak) peak = v;
  }
  return peak;
}

function resolveTrackCalibrationBounds(
  candidates: ReadonlyArray<SpeakerTrack>,
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): { noiseFloor: number; speechRef: number } {
  let noiseFloor = 0.012;
  let speechRef = 0.38;
  let hasCalibrated = false;
  for (let i = 0; i < candidates.length; i++) {
    const hr = hiResEnvelopes?.get(candidates[i].id);
    if (hr && hr.numBins >= 32) {
      const nf = Math.max(0.003, Math.min(0.08, hr.noiseFloorPeak || 0.012));
      const sr = Math.max(nf + 0.05, hr.p95Peak || 0.35);
      if (!hasCalibrated) {
        noiseFloor = nf;
        speechRef = sr;
        hasCalibrated = true;
      } else {
        noiseFloor = Math.min(noiseFloor, nf);
        speechRef = Math.max(speechRef, sr);
      }
    }
  }
  return { noiseFloor, speechRef };
}

/**
 * 判断词元是否为不可从中间劈开的「原子单字 / 独立英文单词」。
 */
export function isAtomicIndivisibleWordToken(tok: TranscriptToken): boolean {
  if (tok.type !== 'word' && tok.type !== 'laughter') return false;
  const core = tok.text.replace(/[\s，。？！、；：“”‘’（）()【】\[\]《》,.?!;:'"~—\-…]+/g, '');
  if (core.length === 0) return false;
  if (core.length <= 1) return true;
  if (/^[A-Za-z0-9']+$/.test(core) && core.length <= 16) return true;
  return false;
}

/**
 * Snaps a candidate cut timestamp (in global timeline source milliseconds) within `±searchRadiusMs`
 * toward a local low-amplitude acoustic valley across the target or active tracks, preventing
 * harsh transient steps right on vowel peaks.
 */
export function snapSourceMsToWaveformValley(
  tracks: SpeakerTrack[],
  recordingMode: RecordingMode,
  targetSourceMs: number,
  speakerId?: string,
  searchRadiusMs = 26,
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): number {
  const safeTarget = Math.max(0, Math.round(targetSourceMs));
  const candidates = getAcousticCandidateTracks(tracks, speakerId, hiResEnvelopes);
  if (candidates.length === 0 || searchRadiusMs <= 0) {
    return safeTarget;
  }

  const hasAnyHiRes = Boolean(
    hiResEnvelopes && candidates.some((t) => (hiResEnvelopes.get(t.id)?.numBins ?? 0) >= 16)
  );
  const sameRoom = recordingMode === 'same_room_sync';
  const stepMs = 2;
  const minMs = Math.max(0, safeTarget - searchRadiusMs);
  const maxMs = safeTarget + searchRadiusMs;

  const sampleCombinedPeak = (ms: number): number => {
    if (hasAnyHiRes) {
      return sampleCombinedAcousticEnvelopeMs(candidates, recordingMode, ms, hiResEnvelopes);
    }
    let peak = 0;
    for (const tr of candidates) {
      const durMs = tr.durationMs!;
      const offsetMs = sameRoom ? 0 : tr.syncOffsetMs || 0;
      const localMs = Math.max(0, Math.min(durMs - 1, ms - offsetMs));
      const idx = Math.min(tr.peaks.length - 1, Math.max(0, Math.floor((localMs / durMs) * tr.peaks.length)));
      if (tr.peaks[idx] > peak) peak = tr.peaks[idx];
    }
    return peak;
  };

  let maxLocal = 0;
  const grid: Array<{ ms: number; amp: number }> = [];
  for (let ms = minMs; ms <= maxMs; ms += stepMs) {
    const amp = sampleCombinedPeak(ms);
    if (amp > maxLocal) maxLocal = amp;
    grid.push({ ms, amp });
  }
  if (maxLocal <= 0.005 || grid.length === 0) {
    return safeTarget;
  }

  let bestMs = safeTarget;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const pt of grid) {
    const distNorm = Math.abs(pt.ms - safeTarget) / Math.max(1, searchRadiusMs);
    const score = pt.amp + maxLocal * 0.24 * distNorm;
    if (score < bestScore) {
      bestScore = score;
      bestMs = pt.ms;
    }
  }
  return bestMs;
}

export interface SmartCutPointOptions {
  tracks: SpeakerTrack[];
  recordingMode: RecordingMode;
  targetSourceMs: number;
  role: 'left_keep_end' | 'right_keep_start';
  minBoundMs: number;
  maxBoundMs: number;
  speakerId?: string;
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>;
  maxEscapeMs?: number;
}

/**
 * 智能避字切口定位器：在 [minBoundMs, maxBoundMs] 合法边界内，结合 5ms HiRes 包络与本地峰谷，
 * 将落在活跃音节/元音内部的切口推向最近真实声学波谷，同时优先保护保留侧单字的声母起音与韵母尾音。
 */
export function optimizeSnapCutSourceMs(opts: SmartCutPointOptions): {
  sourceMs: number;
  shiftedMs: number;
  escapedActiveSyllable: boolean;
  seamEnergyRatio: number;
} {
  const {
    tracks,
    recordingMode,
    targetSourceMs,
    role,
    minBoundMs,
    maxBoundMs,
    speakerId,
    hiResEnvelopes,
    maxEscapeMs = 105,
  } = opts;
  const loBound = Math.max(0, Math.round(minBoundMs));
  const hiBound = Math.max(loBound, Math.round(maxBoundMs));
  const safeTarget = Math.max(loBound, Math.min(hiBound, Math.round(targetSourceMs)));

  if (hiBound - loBound < 4 || !hasUsableAcousticEnvelope(tracks, hiResEnvelopes)) {
    return {
      sourceMs: safeTarget,
      shiftedMs: 0,
      escapedActiveSyllable: false,
      seamEnergyRatio: 0,
    };
  }

  const candidates = getAcousticCandidateTracks(tracks, speakerId, hiResEnvelopes);
  if (candidates.length === 0) {
    return {
      sourceMs: safeTarget,
      shiftedMs: 0,
      escapedActiveSyllable: false,
      seamEnergyRatio: 0,
    };
  }

  const sample = (ms: number) =>
    sampleCombinedAcousticEnvelopeMs(candidates, recordingMode, ms, hiResEnvelopes);

  const { noiseFloor, speechRef } = resolveTrackCalibrationBounds(candidates, hiResEnvelopes);
  const localWinMin = Math.max(loBound, safeTarget - 140);
  const localWinMax = Math.min(hiBound, safeTarget + 140);
  const stepMs = localWinMax - localWinMin <= 40 ? 2 : 4;

  let localPeak = 0;
  for (let t = localWinMin; t <= localWinMax; t += stepMs) {
    const a = sample(t);
    if (a > localPeak) localPeak = a;
  }

  const effRef = Math.max(localPeak, speechRef * 0.55);
  const valleyThreshold = Math.max(
    noiseFloor * 1.45,
    noiseFloor + Math.max(0.02, effRef - noiseFloor) * 0.16
  );

  // 整片邻域均处于静音态：仅在 ±20ms 内选最安静点
  if (localPeak <= Math.max(0.008, noiseFloor * 1.3)) {
    const quietLo = Math.max(loBound, safeTarget - 20);
    const quietHi = Math.min(hiBound, safeTarget + 20);
    let bestMs = safeTarget;
    let bestAmp = sample(safeTarget);
    for (let t = quietLo; t <= quietHi; t += 2) {
      const a = sample(t);
      if (a < bestAmp - 1e-4) {
        bestAmp = a;
        bestMs = t;
      }
    }
    return {
      sourceMs: bestMs,
      shiftedMs: bestMs - safeTarget,
      escapedActiveSyllable: false,
      seamEnergyRatio: localPeak > 1e-5 ? Math.min(1, bestAmp / localPeak) : 0,
    };
  }

  const ampAtTarget = sample(safeTarget);
  const scanStep = 4;

  const scanDirectionForValley = (
    dir: 1 | -1,
    maxDistMs: number
  ): { ms: number; amp: number; distMs: number } | null => {
    if (maxDistMs < scanStep) return null;
    for (let d = scanStep; d <= maxDistMs; d += scanStep) {
      const t = safeTarget + dir * d;
      const a = sample(t);
      const nextA = sample(Math.max(loBound, Math.min(hiBound, t + dir * scanStep)));
      const isDeepValley =
        a < valleyThreshold || (a < ampAtTarget * 0.42 && nextA >= a - 0.004);
      if (isDeepValley) {
        // 给保留侧预留至多 12ms 自然释放/辅音起音余量，只要不重新抬升超过阈值
        let cushionMs = t;
        for (let extra = 4; extra <= 12; extra += 4) {
          const cand = t + dir * extra;
          if (cand < loBound || cand > hiBound) break;
          const ca = sample(cand);
          if (ca <= valleyThreshold && ca <= a * 1.25 + 0.004) {
            cushionMs = cand;
          } else {
            break;
          }
        }
        return {
          ms: cushionMs,
          amp: sample(cushionMs),
          distMs: Math.abs(cushionMs - safeTarget),
        };
      }
    }
    return null;
  };

  let bestMs = safeTarget;
  let escapedActiveSyllable = false;

  if (ampAtTarget >= valleyThreshold) {
    escapedActiveSyllable = true;
    const maxForward = Math.min(role === 'left_keep_end' ? maxEscapeMs : 65, hiBound - safeTarget);
    const maxBackward = Math.min(role === 'right_keep_start' ? maxEscapeMs : 65, safeTarget - loBound);
    const forwardHit = scanDirectionForValley(1, maxForward);
    const backwardHit = scanDirectionForValley(-1, maxBackward);

    if (role === 'left_keep_end') {
      if (forwardHit && !backwardHit) {
        bestMs = forwardHit.ms;
      } else if (!forwardHit && backwardHit) {
        bestMs = backwardHit.ms;
      } else if (forwardHit && backwardHit) {
        const slopeRising = sample(Math.min(hiBound, safeTarget + 8)) > ampAtTarget * 1.15;
        if (
          backwardHit.distMs <= 32 &&
          backwardHit.amp < valleyThreshold * 0.75 &&
          (forwardHit.distMs > 44 || slopeRising)
        ) {
          bestMs = backwardHit.ms;
        } else {
          bestMs = forwardHit.ms;
        }
      } else {
        // 双向均未跌破阈值：在搜索窗内选相对最低能量谷
        const sLo = Math.max(loBound, safeTarget - 45);
        const sHi = Math.min(hiBound, safeTarget + maxEscapeMs);
        let bestScore = Number.POSITIVE_INFINITY;
        for (let t = sLo; t <= sHi; t += scanStep) {
          const a = sample(t);
          const distNorm = Math.abs(t - safeTarget) / Math.max(1, maxEscapeMs);
          const dirBias = t >= safeTarget ? 0 : localPeak * 0.08;
          const score = a + localPeak * 0.14 * distNorm + dirBias;
          if (score < bestScore) {
            bestScore = score;
            bestMs = t;
          }
        }
      }
    } else {
      // role === 'right_keep_start'：镜像保护右侧保留字声母起音
      if (backwardHit && !forwardHit) {
        bestMs = backwardHit.ms;
      } else if (!backwardHit && forwardHit) {
        bestMs = forwardHit.ms;
      } else if (backwardHit && forwardHit) {
        const slopeFalling = sample(Math.max(loBound, safeTarget - 8)) > ampAtTarget * 1.15;
        if (
          forwardHit.distMs <= 32 &&
          forwardHit.amp < valleyThreshold * 0.75 &&
          (backwardHit.distMs > 44 || slopeFalling)
        ) {
          bestMs = forwardHit.ms;
        } else {
          bestMs = backwardHit.ms;
        }
      } else {
        const sLo = Math.max(loBound, safeTarget - maxEscapeMs);
        const sHi = Math.min(hiBound, safeTarget + 45);
        let bestScore = Number.POSITIVE_INFINITY;
        for (let t = sLo; t <= sHi; t += scanStep) {
          const a = sample(t);
          const distNorm = Math.abs(t - safeTarget) / Math.max(1, maxEscapeMs);
          const dirBias = t <= safeTarget ? 0 : localPeak * 0.08;
          const score = a + localPeak * 0.14 * distNorm + dirBias;
          if (score < bestScore) {
            bestScore = score;
            bestMs = t;
          }
        }
      }
    }
  } else {
    // 落点已处于低能量间隙：在 ±26ms 精细寻最平滑波谷
    const qLo = Math.max(loBound, safeTarget - 26);
    const qHi = Math.min(hiBound, safeTarget + 26);
    let bestScore = Number.POSITIVE_INFINITY;
    for (let t = qLo; t <= qHi; t += 2) {
      const a = sample(t);
      const prevA = sample(Math.max(loBound, t - 4));
      const nextA = sample(Math.min(hiBound, t + 4));
      const localSlope = Math.abs(nextA - prevA) * 0.5;
      const distNorm = Math.abs(t - safeTarget) / 26;
      const score = a + 0.35 * localSlope + localPeak * 0.14 * distNorm;
      if (score < bestScore) {
        bestScore = score;
        bestMs = t;
      }
    }
  }

  const finalAmp = sample(bestMs);
  return {
    sourceMs: bestMs,
    shiftedMs: bestMs - safeTarget,
    escapedActiveSyllable,
    seamEnergyRatio: localPeak > 1e-5 ? Math.min(1, finalAmp / localPeak) : 0,
  };
}

function findPlaybackSpanForEditedSec(
  spans: ReadonlyArray<PlaybackSpan>,
  editedSec: number
): PlaybackSpan | null {
  if (spans.length === 0) return null;
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sp = spans[mid];
    if (editedSec < sp.editedStartSec) {
      hi = mid - 1;
    } else if (editedSec > sp.editedEndSec) {
      lo = mid + 1;
    } else {
      return sp;
    }
  }
  return null;
}

const MAX_ACOUSTIC_VALLEY_SLOTS = 4;
const MAX_ACOUSTIC_VALLEY_ENTRIES_PER_SLOT = 65536;
const acousticValleyCacheSlots: Array<{
  key: string;
  refs: unknown[];
  cache: Map<string, number>;
}> = [];

function getAcousticValleyCache(
  candidates: ReadonlyArray<SpeakerTrack>,
  recordingMode: RecordingMode,
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>
): Map<string, number> {
  const refs: unknown[] = new Array(candidates.length);
  const keyParts: string[] = [recordingMode];
  for (let i = 0; i < candidates.length; i++) {
    const tr = candidates[i];
    refs[i] = hiResEnvelopes?.get(tr.id) ?? tr.peaks;
    keyParts.push(`${tr.id}:${tr.syncOffsetMs || 0}:${tr.durationMs ?? 0}`);
  }
  const slotKey = keyParts.join('|');

  for (let i = 0; i < acousticValleyCacheSlots.length; i++) {
    const slot = acousticValleyCacheSlots[i];
    if (slot.key === slotKey && slot.refs.length === refs.length) {
      let allMatch = true;
      for (let j = 0; j < refs.length; j++) {
        if (slot.refs[j] !== refs[j]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        if (slot.cache.size >= MAX_ACOUSTIC_VALLEY_ENTRIES_PER_SLOT) {
          slot.cache.clear();
        }
        return slot.cache;
      }
      // Same key but underlying envelope/peaks changed: invalidate in-place
      slot.refs = refs;
      slot.cache.clear();
      return slot.cache;
    }
  }

  const nextSlot = {
    key: slotKey,
    refs,
    cache: new Map<string, number>(),
  };
  if (acousticValleyCacheSlots.length >= MAX_ACOUSTIC_VALLEY_SLOTS) {
    acousticValleyCacheSlots.shift();
  }
  acousticValleyCacheSlots.push(nextSlot);
  return nextSlot.cache;
}

/**
 * Extracts sorted, deduplicated word-gap snap timestamps (in edited timeline seconds)
 * from non-deleted word tokens so "吸附模式" can magnetically snap selections to
 * inter-word gaps and speech/silence boundaries.
 */
export function computeWordGapSnapPointsSec(
  timeline: TimelineComputation,
  acousticOpts?: {
    tracks: SpeakerTrack[];
    recordingMode: RecordingMode;
    hiResEnvelopes?: Map<string, HiResWaveformEnvelope>;
  }
): number[] {
  const totalSec = Math.max(0, timeline.totalEditedDurationSec);
  const mapped = timeline.mappedTokens;
  const raw: number[] = [0];
  let prevWord: MappedTokenTimeline | null = null;
  let lastRaw = 0;
  let alreadySorted = true;

  const canRefineWithAudio = Boolean(
    acousticOpts &&
      timeline.playbackSpans.length > 0 &&
      hasUsableAcousticEnvelope(acousticOpts.tracks, acousticOpts.hiResEnvelopes)
  );
  const acousticCandidates = canRefineWithAudio
    ? getAcousticCandidateTracks(acousticOpts!.tracks, undefined, acousticOpts!.hiResEnvelopes)
    : [];
  const valleyCache =
    canRefineWithAudio && acousticCandidates.length > 0
      ? getAcousticValleyCache(
          acousticCandidates,
          acousticOpts!.recordingMode,
          acousticOpts!.hiResEnvelopes
        )
      : null;

  const spans = timeline.playbackSpans;
  let spanCursor = 0;

  const findSpanLinearOrBinary = (targetSec: number): PlaybackSpan | null => {
    const len = spans.length;
    if (len === 0) return null;
    if (spanCursor < len && targetSec < spans[spanCursor].editedStartSec) {
      return findPlaybackSpanForEditedSec(spans, targetSec);
    }
    while (spanCursor < len) {
      const sp = spans[spanCursor];
      if (targetSec < sp.editedEndSec - 1e-6) {
        return targetSec >= sp.editedStartSec - 1e-6 ? sp : null;
      }
      if (spanCursor === len - 1 && Math.abs(targetSec - sp.editedEndSec) <= 1e-3) {
        return sp;
      }
      spanCursor++;
    }
    return null;
  };

  const refineGapSecToAcousticValley = (
    targetSec: number,
    minBoundSec: number,
    maxBoundSec: number
  ): number => {
    if (!canRefineWithAudio || acousticCandidates.length === 0) return targetSec;
    if (maxBoundSec - minBoundSec < 0.008) return targetSec;
    const sp = findSpanLinearOrBinary(targetSec);
    if (!sp) return targetSec;
    const safeMinSec = Math.max(sp.editedStartSec, minBoundSec, targetSec - 0.05);
    const safeMaxSec = Math.min(sp.editedEndSec, maxBoundSec, targetSec + 0.05);
    if (safeMaxSec - safeMinSec < 0.008) return targetSec;

    const targetSrcMs = (sp.sourceStartSec + (targetSec - sp.editedStartSec)) * 1000;
    const minSrcMs = (sp.sourceStartSec + (safeMinSec - sp.editedStartSec)) * 1000;
    const maxSrcMs = (sp.sourceStartSec + (safeMaxSec - sp.editedStartSec)) * 1000;
    const cacheKey = `${Math.round(targetSrcMs)}:${Math.round(minSrcMs)}:${Math.round(maxSrcMs)}`;
    const cachedBestSrcMs = valleyCache?.get(cacheKey);
    if (cachedBestSrcMs !== undefined) {
      return sp.editedStartSec + (cachedBestSrcMs / 1000 - sp.sourceStartSec);
    }

    let bestSrcMs = targetSrcMs;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let ms = minSrcMs; ms <= maxSrcMs; ms += 4) {
      const amp = sampleCombinedAcousticEnvelopeMs(
        acousticCandidates,
        acousticOpts!.recordingMode,
        ms,
        acousticOpts!.hiResEnvelopes
      );
      const distNorm = Math.abs(ms - targetSrcMs) / 50;
      const score = amp + 0.015 * distNorm;
      if (score < bestScore) {
        bestScore = score;
        bestSrcMs = ms;
      }
    }
    valleyCache?.set(cacheKey, bestSrcMs);
    return sp.editedStartSec + (bestSrcMs / 1000 - sp.sourceStartSec);
  };

  const pushRaw = (v: number) => {
    if (v < lastRaw) alreadySorted = false;
    lastRaw = v;
    raw.push(v);
  };

  for (let i = 0; i < mapped.length; i++) {
    const curr = mapped[i];
    if (curr.token.deleted || curr.token.type !== 'word') continue;
    if (!prevWord) {
      if (curr.editedStartSec > 0.01) {
        pushRaw(
          refineGapSecToAcousticValley(
            curr.editedStartSec,
            Math.max(0, curr.editedStartSec - 0.05),
            Math.max(curr.editedStartSec, curr.editedEndSec - 0.04)
          )
        );
      }
    } else {
      const gapStart = prevWord.editedEndSec;
      const gapEnd = curr.editedStartSec;
      const gap = gapEnd - gapStart;
      if (gap <= 0.6) {
        const midSec = (gapStart + gapEnd) * 0.5;
        const minSafe = Math.min(midSec, prevWord.editedStartSec + 0.04);
        const maxSafe = Math.max(midSec, curr.editedEndSec - 0.04);
        pushRaw(refineGapSecToAcousticValley(midSec, minSafe, maxSafe));
      } else {
        pushRaw(
          refineGapSecToAcousticValley(
            gapStart,
            Math.max(prevWord.editedStartSec + 0.04, gapStart - 0.04),
            gapStart + 0.05
          )
        );
        pushRaw((gapStart + gapEnd) * 0.5);
        pushRaw(
          refineGapSecToAcousticValley(
            gapEnd,
            gapEnd - 0.05,
            Math.min(curr.editedEndSec - 0.04, gapEnd + 0.04)
          )
        );
      }
    }
    prevWord = curr;
  }

  if (!prevWord) {
    return totalSec > 0 ? [0, Number(totalSec.toFixed(3))] : [0];
  }

  pushRaw(
    refineGapSecToAcousticValley(
      prevWord.editedEndSec,
      Math.max(prevWord.editedStartSec + 0.04, prevWord.editedEndSec - 0.04),
      Math.min(totalSec, prevWord.editedEndSec + 0.05)
    )
  );
  if (totalSec > prevWord.editedEndSec + 0.01) {
    pushRaw(totalSec);
  }

  if (!alreadySorted) {
    raw.sort((a, b) => a - b);
  }
  const deduped: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const rounded = Number(Math.max(0, Math.min(totalSec, raw[i])).toFixed(3));
    if (deduped.length === 0 || rounded - deduped[deduped.length - 1] > 0.002) {
      deduped.push(rounded);
    }
  }
  return deduped;
}

function findNearestSnapPoint(points: number[], target: number): { idx: number; val: number } {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return { idx: 0, val: points[0] };
  const prevDist = Math.abs(target - points[lo - 1]);
  const currDist = Math.abs(points[lo] - target);
  return prevDist <= currDist
    ? { idx: lo - 1, val: points[lo - 1] }
    : { idx: lo, val: points[lo] };
}

/**
 * Snaps a raw waveform drag range [rawStartSec, rawEndSec] onto the nearest word-gap
 * snap points. If a non-trivial drag collapses onto a single point inside one word,
 * expands to the enclosing [leftGap, rightGap] pair so the word is cleanly selected.
 */
export function snapRangeToWordGaps(
  rawStartSec: number,
  rawEndSec: number,
  snapPoints: number[],
  minSpanSec = 0.02
): [number, number] {
  if (snapPoints.length < 2) {
    return [rawStartSec, rawEndSec];
  }
  const forward = rawEndSec >= rawStartSec;
  const lo = Math.min(rawStartSec, rawEndSec);
  const hi = Math.max(rawStartSec, rawEndSec);

  const leftSnap = findNearestSnapPoint(snapPoints, lo);
  const rightSnap = findNearestSnapPoint(snapPoints, hi);
  let snappedLo = leftSnap.val;
  let snappedHi = rightSnap.val;

  if (hi - lo >= minSpanSec && Math.abs(snappedHi - snappedLo) < 0.004) {
    const mid = (lo + hi) * 0.5;
    let sLo = 0;
    let sHi = snapPoints.length;
    while (sLo < sHi) {
      const sMid = (sLo + sHi) >>> 1;
      if (snapPoints[sMid] <= mid) {
        sLo = sMid + 1;
      } else {
        sHi = sMid;
      }
    }
    const upperIdx = sLo;
    const lowerIdx = Math.max(0, upperIdx - 1);
    const clampedUpper = Math.min(snapPoints.length - 1, Math.max(lowerIdx + 1, upperIdx));
    snappedLo = snapPoints[lowerIdx];
    snappedHi = snapPoints[clampedUpper];
  }

  return forward ? [snappedLo, snappedHi] : [snappedHi, snappedLo];
}

/**
 * 热区检测鼠标是否悬停在剪辑选区框的左/右抓手上。
 */
export function hitTestSelectionEdge(
  localX: number,
  sx0: number,
  sx1: number,
  hitRadius = 8
): 'left' | 'right' | null {
  const left = Math.min(sx0, sx1);
  const right = Math.max(sx0, sx1);
  const distL = Math.abs(localX - left);
  const distR = Math.abs(localX - right);
  const hitL = distL <= hitRadius;
  const hitR = distR <= hitRadius;
  if (!hitL && !hitR) return null;
  if (hitL && hitR) {
    if (Math.abs(distL - distR) < 1e-6) {
      return localX <= (left + right) * 0.5 ? 'left' : 'right';
    }
    return distL < distR ? 'left' : 'right';
  }
  return hitL ? 'left' : 'right';
}

/**
 * 根据正在拖拽的左/右抓手计算新的 [startRatio, endRatio]，保证不越界且不小于最小跨度。
 */
export function computeResizedSelectionRange(
  edge: 'left' | 'right',
  fixedRatio: number,
  nextRatio: number,
  minSpan: number
): [number, number] {
  const safeFixed = Math.max(0, Math.min(1, fixedRatio));
  const safeNext = Math.max(0, Math.min(1, nextRatio));
  const safeMin = Math.max(1e-6, Math.min(0.5, minSpan));
  if (edge === 'left') {
    const nextLeft = Math.max(0, Math.min(safeFixed - safeMin, safeNext));
    return [nextLeft, safeFixed];
  }
  const nextRight = Math.min(1, Math.max(safeFixed + safeMin, safeNext));
  return [safeFixed, nextRight];
}

/**
 * Applies a waveform drag selection [rangeStartSec, rangeEndSec] (in edited timeline coordinates)
 * bidirectionally onto transcript blocks/tokens.
 * - `mode === 'snap'` (default): Sub-Word Boundary Trim (<55% overlap) + waveform valley snapping.
 * - `mode === 'free'`: Strictly cuts the exact [rangeStartSec, rangeEndSec] selection without
 *   55% whole-token expansion or waveform valley snapping.
 */
function findFirstSpanIndexByEditedEnd(
  spans: PlaybackSpan[],
  targetSec: number
): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid].editedEndSec <= targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function applyWaveformSelectionToBlocks(
  state: PodcastProjectState,
  rangeStartSec: number,
  rangeEndSec: number,
  action: 'ripple_all' | 'mute_lane' | 'bleep_range',
  targetSpeakerId?: string,
  options?: {
    mode?: WaveformSelectionMode;
    operatorName?: string;
    hiResEnvelopes?: Map<string, HiResWaveformEnvelope>;
  }
): WaveformCutOutcome {
  const isFreeMode = options?.mode === 'free';
  const operatorName = options?.operatorName;
  const hiResEnvelopes = options?.hiResEnvelopes;
  const timeline = getCachedEditedTimeline(state);
  const start = Math.min(rangeStartSec, rangeEndSec);
  const end = Math.max(rangeStartSec, rangeEndSec);

  const affectedBlockIds = new Set<string>();
  const affectedMappedById = new Map<string, MappedTokenTimeline>();
  const oldPosById = new Map<string, { editedStartSec: number; editedEndSec: number }>();
  const minOvThresh = isFreeMode ? 0.002 : 0.008;

  for (let i = 0; i < timeline.mappedTokens.length; i++) {
    const m = timeline.mappedTokens[i];
    if (m.editedStartSec >= end) break;
    if (m.token.deleted) continue;
    if (m.editedEndSec <= start) continue;
    if (Math.min(end, m.editedEndSec) - Math.max(start, m.editedStartSec) > minOvThresh) {
      affectedBlockIds.add(m.blockId);
      affectedMappedById.set(m.tokenId, m);
      oldPosById.set(m.tokenId, {
        editedStartSec: m.editedStartSec,
        editedEndSec: m.editedEndSec,
      });
    }
  }

  const hasHighResPeaks = state.tracks.some(
    (t) => !t.isRef && t.peaks.length >= 32 && (t.durationMs ?? 0) > 0
  );
  const hasAcousticData =
    hasUsableAcousticEnvelope(state.tracks, hiResEnvelopes) || hasHighResPeaks;
  const acousticCandidates = hasAcousticData
    ? getAcousticCandidateTracks(state.tracks, undefined, hiResEnvelopes)
    : [];
  const { noiseFloor: globalNoiseFloor, speechRef: globalSpeechRef } = hasAcousticData
    ? resolveTrackCalibrationBounds(acousticCandidates, hiResEnvelopes)
    : { noiseFloor: 0.012, speechRef: 0.38 };
  const globalValleyThresh = Math.max(
    globalNoiseFloor * 1.45,
    globalNoiseFloor + Math.max(0.02, globalSpeechRef - globalNoiseFloor) * 0.16
  );

  let fullDeletedCount = 0;
  let subwordTrimmedCount = 0;
  let seamOptimizedCount = 0;
  const textParts: string[] = [];
  let minSrcMs = Number.MAX_SAFE_INTEGER;
  let maxSrcMs = 0;
  const newlyDeletedIds = new Set<string>();
  const leadingTrimmedIds = new Set<string>();
  let splitSeq = 0;

  const nextBlocks: TranscriptBlock[] = state.blocks.map((b) => {
    if (!affectedBlockIds.has(b.blockId)) {
      return b;
    }
    const nextTokens: TranscriptToken[] = [];
    let anyModified = false;
    for (let ti = 0; ti < b.tokens.length; ti++) {
      const tok = b.tokens[ti];
      if (tok.deleted) {
        nextTokens.push(tok);
        continue;
      }
      const mapped = affectedMappedById.get(tok.id);
      if (!mapped) {
        nextTokens.push(tok);
        continue;
      }

      const ovStart = Math.max(start, mapped.editedStartSec);
      const ovEnd = Math.min(end, mapped.editedEndSec);
      const ovDur = ovEnd - ovStart;
      if (ovDur <= minOvThresh) {
        nextTokens.push(tok);
        continue;
      }

      minSrcMs = Math.min(minSrcMs, tok.sourceStartMs);
      maxSrcMs = Math.max(maxSrcMs, tok.sourceEndMs);
      if (tok.type === 'word') textParts.push(tok.text);

      const mappedDur = Math.max(0.02, mapped.editedEndSec - mapped.editedStartSec);
      const effBaseSrcStartMs = Math.round(mapped.effectiveSourceStartSec * 1000);
      const coverage = ovDur / mappedDur;
      const trimsLeadingEdge =
        ovStart <= mapped.editedStartSec + 0.015 && ovEnd < mapped.editedEndSec - 0.015;

      if (action === 'ripple_all') {
        if (tok.type === 'silence') {
          const remDur = Number((tok.durationSec - ovDur).toFixed(3));
          const shouldDeleteSilence = isFreeMode
            ? remDur < 0.015
            : coverage >= 0.85 || remDur < 0.06;
          if (shouldDeleteSilence) {
            fullDeletedCount++;
            newlyDeletedIds.add(tok.id);
            anyModified = true;
            nextTokens.push({
              ...tok,
              deleted: true,
              cutByWaveform: true,
              ...(operatorName && !tok.deletedBy ? { deletedBy: operatorName } : {}),
            });
            continue;
          }
          subwordTrimmedCount++;
          if (trimsLeadingEdge) {
            leadingTrimmedIds.add(tok.id);
          }
          const rawStartMs = trimsLeadingEdge
            ? tok.sourceStartMs + Math.round((tok.durationSec - remDur) * 1000)
            : tok.sourceStartMs;
          const effSilEndMs = tok.subwordTrimmed
            ? Math.min(tok.sourceEndMs, tok.sourceStartMs + Math.round(tok.durationSec * 1000))
            : tok.sourceEndMs;
          const snappedStartMs =
            !isFreeMode && hasHighResPeaks && trimsLeadingEdge
              ? Math.max(
                  tok.sourceStartMs,
                  Math.min(
                    Math.max(tok.sourceStartMs, effSilEndMs - 60),
                    snapSourceMsToWaveformValley(
                      state.tracks,
                      state.recordingMode,
                      rawStartMs,
                      b.speakerId,
                      22
                    )
                  )
                )
              : rawStartMs;
          const nextRemDur = trimsLeadingEdge
            ? Math.max(
                isFreeMode ? 0.015 : 0.06,
                Number(((effSilEndMs - snappedStartMs) / 1000).toFixed(3))
              )
            : remDur;
          anyModified = true;
          nextTokens.push({
            ...tok,
            sourceStartMs: snappedStartMs,
            durationSec: nextRemDur,
            subwordTrimmed: true,
          });
          continue;
        }

        const isAtomicWord = !isFreeMode && isAtomicIndivisibleWordToken(tok);
        const marginLeftSec = ovStart - mapped.editedStartSec;
        const marginRightSec = mapped.editedEndSec - ovEnd;
        const minSplitMargin = isFreeMode ? 0.015 : 0.06;
        const minSplitCut = isFreeMode ? 0.005 : 0.02;
        if (
          !isAtomicWord &&
          marginLeftSec >= minSplitMargin &&
          marginRightSec >= minSplitMargin &&
          ovDur >= minSplitCut
        ) {
          splitSeq++;
          const baseSrcStartMs = Math.round(mapped.effectiveSourceStartSec * 1000);
          const tokSrcEndMs = baseSrcStartMs + Math.round(mappedDur * 1000);
          const rawCutStartMs = baseSrcStartMs + Math.round(marginLeftSec * 1000);
          const rawCutEndMs = baseSrcStartMs + Math.round((ovEnd - mapped.editedStartSec) * 1000);
          let cutStartMs = rawCutStartMs;
          let cutEndMs = rawCutEndMs;
          if (!isFreeMode && hasAcousticData) {
            const optStart = optimizeSnapCutSourceMs({
              tracks: state.tracks,
              recordingMode: state.recordingMode,
              targetSourceMs: rawCutStartMs,
              role: 'left_keep_end',
              minBoundMs: baseSrcStartMs + 50,
              maxBoundMs: Math.max(baseSrcStartMs + 50, rawCutEndMs - 20),
              speakerId: b.speakerId,
              hiResEnvelopes,
            });
            cutStartMs = optStart.sourceMs;
            if (optStart.shiftedMs !== 0) seamOptimizedCount++;

            const optEnd = optimizeSnapCutSourceMs({
              tracks: state.tracks,
              recordingMode: state.recordingMode,
              targetSourceMs: rawCutEndMs,
              role: 'right_keep_start',
              minBoundMs: Math.min(tokSrcEndMs - 50, cutStartMs + 20),
              maxBoundMs: tokSrcEndMs - 50,
              speakerId: b.speakerId,
              hiResEnvelopes,
            });
            cutEndMs = optEnd.sourceMs;
            if (optEnd.shiftedMs !== 0) seamOptimizedCount++;
          }
          const leftDur = Number(((cutStartMs - baseSrcStartMs) / 1000).toFixed(3));
          const cutDur = Number(((cutEndMs - cutStartMs) / 1000).toFixed(3));
          const rightDur = Number(((tokSrcEndMs - cutEndMs) / 1000).toFixed(3));
          const minKeepPart = isFreeMode ? 0.015 : 0.05;
          const minCutPart = isFreeMode ? 0.004 : 0.015;
          if (leftDur >= minKeepPart && cutDur >= minCutPart && rightDur >= minKeepPart) {
            subwordTrimmedCount++;
            const trimmedText = tok.text.trim();
            let leftText = tok.text;
            let rightText = tok.type === 'word' ? `${tok.text}(续)` : tok.text;
            if (tok.type === 'word' && trimmedText.length >= 2) {
              const totalSplitDur = Math.max(0.05, leftDur + cutDur + rightDur);
              const splitAt = Math.max(
                1,
                Math.min(
                  trimmedText.length - 1,
                  Math.round((trimmedText.length * leftDur) / totalSplitDur)
                )
              );
              leftText = trimmedText.slice(0, splitAt);
              rightText = trimmedText.slice(splitAt);
            }
            const midId = `${tok.id}__cut_${splitSeq}`;
            const rightId = `${tok.id}__tail_${splitSeq}`;
            oldPosById.set(tok.id, {
              editedStartSec: mapped.editedStartSec,
              editedEndSec: ovStart,
            });
            oldPosById.set(midId, {
              editedStartSec: ovStart,
              editedEndSec: ovEnd,
            });
            oldPosById.set(rightId, {
              editedStartSec: ovEnd,
              editedEndSec: mapped.editedEndSec,
            });
            newlyDeletedIds.add(midId);
            anyModified = true;
            nextTokens.push(
              {
                ...tok,
                text: leftText,
                sourceStartMs: baseSrcStartMs,
                sourceEndMs: cutStartMs,
                durationSec: leftDur,
                origDurationSec: leftDur,
                subwordTrimmed: true,
              },
              {
                ...tok,
                id: midId,
                text: '',
                sourceStartMs: cutStartMs,
                sourceEndMs: cutEndMs,
                durationSec: cutDur,
                origDurationSec: cutDur,
                deleted: true,
                cutByWaveform: true,
                ...(operatorName && !tok.deletedBy ? { deletedBy: operatorName } : {}),
              },
              {
                ...tok,
                id: rightId,
                text: rightText,
                sourceStartMs: cutEndMs,
                sourceEndMs: tokSrcEndMs,
                durationSec: rightDur,
                origDurationSec: rightDur,
                subwordTrimmed: true,
                gapBeforeSec: 0,
              }
            );
            continue;
          }
        }

        const shouldDeleteWholeToken = isFreeMode
          ? mappedDur - ovDur < 0.015
          : isAtomicWord
            ? coverage >= 0.45
            : coverage >= 0.55;
        if (shouldDeleteWholeToken) {
          fullDeletedCount++;
          newlyDeletedIds.add(tok.id);
          anyModified = true;
          nextTokens.push({
            ...tok,
            deleted: true,
            cutByWaveform: true,
            ...(operatorName && !tok.deletedBy ? { deletedBy: operatorName } : {}),
          });
          continue;
        } else {
          if (isAtomicWord) {
            let isPureSilenceMargin = false;
            if (hasAcousticData && acousticCandidates.length > 0) {
              const ovSrcStartMs = effBaseSrcStartMs + Math.round((ovStart - mapped.editedStartSec) * 1000);
              const ovSrcEndMs = effBaseSrcStartMs + Math.round((ovEnd - mapped.editedStartSec) * 1000);
              const effTokEndMs = effBaseSrcStartMs + Math.round(mappedDur * 1000);
              const spkCands = getAcousticCandidateTracks(state.tracks, b.speakerId, hiResEnvelopes);
              const cands = spkCands.length > 0 ? spkCands : acousticCandidates;
              let ovMaxAmp = 0;
              for (let ms = ovSrcStartMs; ms <= ovSrcEndMs; ms += 4) {
                const a = sampleCombinedAcousticEnvelopeMs(
                  cands,
                  state.recordingMode,
                  ms,
                  hiResEnvelopes
                );
                if (a > ovMaxAmp) ovMaxAmp = a;
              }
              let tokPeak = 0;
              for (let ms = effBaseSrcStartMs; ms <= effTokEndMs; ms += 8) {
                const a = sampleCombinedAcousticEnvelopeMs(
                  cands,
                  state.recordingMode,
                  ms,
                  hiResEnvelopes
                );
                if (a > tokPeak) tokPeak = a;
              }
              const localThresh = Math.max(
                globalValleyThresh,
                globalNoiseFloor + Math.max(0.02, tokPeak - globalNoiseFloor) * 0.16
              );
              isPureSilenceMargin = tokPeak > localThresh && ovMaxAmp < localThresh;
            }
            if (!isPureSilenceMargin) {
              // 原子单字被擦边覆盖 <45% 且选区已进入人声主体：保持单字完整不切半
              nextTokens.push(tok);
              continue;
            }
          }

          subwordTrimmedCount++;
          if (trimsLeadingEdge) {
            leadingTrimmedIds.add(tok.id);
          }
          const minTrimmedDur = isFreeMode ? 0.015 : 0.05;
          const trimmedDur = Math.max(minTrimmedDur, Number((mappedDur - ovDur).toFixed(3)));
          const actualCutMs = Math.max(0, Math.round((mappedDur - trimmedDur) * 1000));
          const rawStartMs = trimsLeadingEdge
            ? effBaseSrcStartMs + actualCutMs
            : effBaseSrcStartMs;
          const effTokEndMs = effBaseSrcStartMs + Math.round(mappedDur * 1000);
          let finalStartMs = rawStartMs;
          let finalDur = trimmedDur;
          if (!isFreeMode && hasAcousticData) {
            if (trimsLeadingEdge) {
              const optLead = optimizeSnapCutSourceMs({
                tracks: state.tracks,
                recordingMode: state.recordingMode,
                targetSourceMs: rawStartMs,
                role: 'right_keep_start',
                minBoundMs: effBaseSrcStartMs,
                maxBoundMs: Math.max(effBaseSrcStartMs, effTokEndMs - 50),
                speakerId: b.speakerId,
                hiResEnvelopes,
              });
              finalStartMs = optLead.sourceMs;
              if (optLead.shiftedMs !== 0) seamOptimizedCount++;
              finalDur = Math.max(
                0.05,
                Number(((effTokEndMs - finalStartMs) / 1000).toFixed(3))
              );
            } else {
              const rawKeepEndMs = rawStartMs + Math.round(trimmedDur * 1000);
              const optTail = optimizeSnapCutSourceMs({
                tracks: state.tracks,
                recordingMode: state.recordingMode,
                targetSourceMs: rawKeepEndMs,
                role: 'left_keep_end',
                minBoundMs: Math.min(effTokEndMs, rawStartMs + 50),
                maxBoundMs: effTokEndMs,
                speakerId: b.speakerId,
                hiResEnvelopes,
              });
              if (optTail.shiftedMs !== 0) seamOptimizedCount++;
              finalDur = Math.max(0.05, Number(((optTail.sourceMs - rawStartMs) / 1000).toFixed(3)));
            }
          }
          anyModified = true;
          nextTokens.push({
            ...tok,
            sourceStartMs: finalStartMs,
            durationSec: finalDur,
            subwordTrimmed: true,
          });
          continue;
        }
      } else if (action === 'mute_lane') {
        if ((!targetSpeakerId || b.speakerId === targetSpeakerId) && tok.type !== 'silence') {
          fullDeletedCount++;
          anyModified = true;
          nextTokens.push({ ...tok, trackMuted: true });
          continue;
        }
        nextTokens.push(tok);
      } else {
        if (tok.type !== 'silence') {
          const isPartial =
            ovStart > mapped.editedStartSec + 0.03 || ovEnd < mapped.editedEndSec - 0.03;
          if (isPartial) {
            const baseSrcStartMs = Math.round(mapped.effectiveSourceStartSec * 1000);
            const tokSrcEndMs = baseSrcStartMs + Math.round(mappedDur * 1000);
            const rawLeftDur = Math.max(0, ovStart - mapped.editedStartSec);
            const rawRightDur = Math.max(0, mapped.editedEndSec - ovEnd);
            const keepLeft = rawLeftDur >= 0.04;
            const keepRight = rawRightDur >= 0.04;
            const bleepStartMs = keepLeft
              ? baseSrcStartMs + Math.round(rawLeftDur * 1000)
              : baseSrcStartMs;
            const bleepEndMs = keepRight
              ? tokSrcEndMs - Math.round(rawRightDur * 1000)
              : tokSrcEndMs;
            const bleepDur = Number(((bleepEndMs - bleepStartMs) / 1000).toFixed(3));
            if ((keepLeft || keepRight) && bleepDur >= 0.04) {
              splitSeq++;
              fullDeletedCount++;
              const leftDur = keepLeft
                ? Number(((bleepStartMs - baseSrcStartMs) / 1000).toFixed(3))
                : 0;
              const rightDur = keepRight
                ? Number(((tokSrcEndMs - bleepEndMs) / 1000).toFixed(3))
                : 0;
              const totalSplitDur = Math.max(0.04, leftDur + bleepDur + rightDur);
              const trimmedText = tok.text.trim();
              let leftText = '';
              let bleepText = tok.text;
              let rightText = '';
              if (tok.type === 'word' && trimmedText.length >= 2) {
                const lChars = keepLeft
                  ? Math.max(
                      1,
                      Math.min(
                        trimmedText.length - 1,
                        Math.round((trimmedText.length * leftDur) / totalSplitDur)
                      )
                    )
                  : 0;
                const rChars = keepRight
                  ? Math.max(
                      1,
                      Math.min(
                        trimmedText.length - lChars - 1,
                        Math.round((trimmedText.length * rightDur) / totalSplitDur)
                      )
                    )
                  : 0;
                if (lChars + rChars < trimmedText.length) {
                  leftText = trimmedText.slice(0, lChars);
                  bleepText = trimmedText.slice(lChars, trimmedText.length - rChars);
                  rightText = rChars > 0 ? trimmedText.slice(trimmedText.length - rChars) : '';
                } else {
                  leftText = keepLeft ? `${trimmedText}(前)` : '';
                  bleepText = trimmedText;
                  rightText = keepRight ? `${trimmedText}(续)` : '';
                }
              }
              anyModified = true;
              if (keepLeft && leftDur >= 0.04) {
                nextTokens.push({
                  ...tok,
                  id: `${tok.id}__bleep_l_${splitSeq}`,
                  text: leftText || tok.text,
                  sourceStartMs: baseSrcStartMs,
                  sourceEndMs: bleepStartMs,
                  durationSec: leftDur,
                  origDurationSec: leftDur,
                  subwordTrimmed: true,
                });
              }
              nextTokens.push({
                ...tok,
                text: bleepText,
                sourceStartMs: bleepStartMs,
                sourceEndMs: bleepEndMs,
                durationSec: bleepDur,
                origDurationSec: bleepDur,
                subwordTrimmed: true,
                bleeped: true,
                bleepStyle: 'sine_1khz_bleep',
                gapBeforeSec: keepLeft ? 0 : tok.gapBeforeSec,
              });
              if (keepRight && rightDur >= 0.04) {
                nextTokens.push({
                  ...tok,
                  id: `${tok.id}__bleep_r_${splitSeq}`,
                  text: rightText || `${tok.text}(续)`,
                  sourceStartMs: bleepEndMs,
                  sourceEndMs: tokSrcEndMs,
                  durationSec: rightDur,
                  origDurationSec: rightDur,
                  subwordTrimmed: true,
                  gapBeforeSec: 0,
                });
              }
              continue;
            }
          }
          fullDeletedCount++;
          anyModified = true;
          nextTokens.push({ ...tok, bleeped: true, bleepStyle: 'sine_1khz_bleep' });
          continue;
        }
        nextTokens.push(tok);
      }
    }
    if (!anyModified) {
      return b;
    }
    return {
      ...b,
      tokens: nextTokens,
    };
  });

  if (action === 'ripple_all') {
    const rawRemoved: Array<{ s: number; e: number }> =
      end > start + 0.002 ? [{ s: start, e: end }] : [];
    for (const delId of newlyDeletedIds) {
      const pos = oldPosById.get(delId);
      if (pos && pos.editedEndSec > pos.editedStartSec + 0.001) {
        rawRemoved.push({ s: pos.editedStartSec, e: pos.editedEndSec });
      }
    }
    rawRemoved.sort((a, b) => a.s - b.s);
    const mergedRemoved: Array<{ s: number; e: number }> = [];
    for (const r of rawRemoved) {
      const prev = mergedRemoved[mergedRemoved.length - 1];
      if (!prev || r.s > prev.e + 0.002) {
        mergedRemoved.push({ ...r });
      } else {
        prev.e = Math.max(prev.e, r.e);
      }
    }

    if (mergedRemoved.length > 0 && nextBlocks.length > 0) {
      const removedMin = mergedRemoved[0].s;
      const removedMax = mergedRemoved[mergedRemoved.length - 1].e;

      const blockIdxById = new Map<string, number>();
      for (let bi = 0; bi < nextBlocks.length; bi++) {
        blockIdxById.set(nextBlocks[bi].blockId, bi);
      }

      let firstPass2BlockIdx = nextBlocks.length - 1;
      let lastPass2BlockIdx = 0;
      for (const bid of affectedBlockIds) {
        const bi = blockIdxById.get(bid);
        if (bi !== undefined) {
          if (bi < firstPass2BlockIdx) firstPass2BlockIdx = bi;
          if (bi > lastPass2BlockIdx) lastPass2BlockIdx = bi;
        }
      }

      let lastBeforeBlockIdx = -1;
      let firstAfterBlockIdx = -1;
      for (let i = 0; i < timeline.mappedTokens.length; i++) {
        const m = timeline.mappedTokens[i];
        if (m.token.deleted) continue;
        if (m.editedEndSec <= removedMin + 0.002) {
          const bi = blockIdxById.get(m.blockId);
          if (bi !== undefined) lastBeforeBlockIdx = bi;
        }
        if (m.editedEndSec >= removedMin - 0.05 && m.editedStartSec <= removedMax + 0.05) {
          if (!oldPosById.has(m.tokenId)) {
            oldPosById.set(m.tokenId, {
              editedStartSec: m.editedStartSec,
              editedEndSec: m.editedEndSec,
            });
          }
          const bi = blockIdxById.get(m.blockId);
          if (bi !== undefined) {
            if (bi < firstPass2BlockIdx) firstPass2BlockIdx = bi;
            if (bi > lastPass2BlockIdx) lastPass2BlockIdx = bi;
          }
        }
        if (m.editedStartSec > removedMax + 0.05) {
          const bi = blockIdxById.get(m.blockId);
          if (bi !== undefined) {
            firstAfterBlockIdx = bi;
            if (!oldPosById.has(m.tokenId)) {
              oldPosById.set(m.tokenId, {
                editedStartSec: m.editedStartSec,
                editedEndSec: m.editedEndSec,
              });
            }
          }
          break;
        }
      }

      if (lastBeforeBlockIdx >= 0 && lastBeforeBlockIdx < firstPass2BlockIdx) {
        firstPass2BlockIdx = lastBeforeBlockIdx;
      }
      if (firstAfterBlockIdx >= 0 && firstAfterBlockIdx > lastPass2BlockIdx) {
        lastPass2BlockIdx = firstAfterBlockIdx;
      }
      if (firstPass2BlockIdx > lastPass2BlockIdx) {
        firstPass2BlockIdx = 0;
        lastPass2BlockIdx = -1;
      }

      // 补充局部窗口内未进入 oldPosById 的非删除 token 映射，保证 prevKept 衔接完整
      if (firstPass2BlockIdx <= lastPass2BlockIdx) {
        const windowBlockIds = new Set<string>();
        for (let bi = firstPass2BlockIdx; bi <= lastPass2BlockIdx; bi++) {
          windowBlockIds.add(nextBlocks[bi].blockId);
        }
        for (let i = 0; i < timeline.mappedTokens.length; i++) {
          const m = timeline.mappedTokens[i];
          if (!m.token.deleted && windowBlockIds.has(m.blockId) && !oldPosById.has(m.tokenId)) {
            oldPosById.set(m.tokenId, {
              editedStartSec: m.editedStartSec,
              editedEndSec: m.editedEndSec,
            });
          }
        }
      }

      const sumRemovedOverlap = (a: number, b: number): number => {
        if (b <= a + 0.0005) return 0;
        let total = 0;
        for (const r of mergedRemoved) {
          if (r.e <= a) continue;
          if (r.s >= b) break;
          total += Math.min(b, r.e) - Math.max(a, r.s);
        }
        return total;
      };
      const mapEditedRangeToSourcePieces = (
        a: number,
        b: number
      ): Array<{ srcStartMs: number; durSec: number }> => {
        const out: Array<{ srcStartMs: number; durSec: number }> = [];
        const spans = timeline.playbackSpans;
        const startIdx = findFirstSpanIndexByEditedEnd(spans, a);
        for (let i = startIdx; i < spans.length; i++) {
          const sp = spans[i];
          if (sp.editedStartSec >= b) break;
          const s = Math.max(a, sp.editedStartSec);
          const e = Math.min(b, sp.editedEndSec);
          if (e - s >= 0.01) {
            out.push({
              srcStartMs: Math.round((sp.sourceStartSec + (s - sp.editedStartSec)) * 1000),
              durSec: Number((e - s).toFixed(3)),
            });
          }
        }
        return out;
      };
      const keptSubIntervals = (gs: number, ge: number): Array<{ s: number; e: number }> => {
        if (ge <= gs + 0.002) return [];
        const res: Array<{ s: number; e: number }> = [];
        let cur = gs;
        for (const r of mergedRemoved) {
          if (r.e <= cur + 0.0005) continue;
          if (r.s >= ge - 0.0005) break;
          if (r.s > cur + 0.002) {
            res.push({ s: cur, e: Math.min(ge, r.s) });
          }
          cur = Math.max(cur, r.e);
          if (cur >= ge - 0.002) break;
        }
        if (ge - cur > 0.002) {
          res.push({ s: cur, e: ge });
        }
        return res;
      };

      const clonedForPass2 = new Set<number>();
      const ensureMutableBlock = (bIdx: number): TranscriptBlock => {
        if (!clonedForPass2.has(bIdx)) {
          const cur = nextBlocks[bIdx];
          const cloned: TranscriptBlock = { ...cur, tokens: [...cur.tokens] };
          nextBlocks[bIdx] = cloned;
          clonedForPass2.add(bIdx);
          return cloned;
        }
        return nextBlocks[bIdx];
      };

      let prevKept: TranscriptToken | null = null;
      let sawNewlyDeletedBetween = false;

      for (let bIdx = firstPass2BlockIdx; bIdx <= lastPass2BlockIdx; bIdx++) {
        let blk = nextBlocks[bIdx];
        for (let tIdx = 0; tIdx < blk.tokens.length; tIdx++) {
          const tok = blk.tokens[tIdx];
          if (tok.deleted) {
            if (newlyDeletedIds.has(tok.id)) {
              sawNewlyDeletedBetween = true;
            }
            continue;
          }
          if (prevKept) {
            const oldPrev = oldPosById.get(prevKept.id);
            const oldCurr = oldPosById.get(tok.id);
            if (oldPrev && oldCurr) {
              const prevGapDur = Math.max(0, oldCurr.editedStartSec - oldPrev.editedEndSec);
              const cutOverlapDirect = Math.max(
                0,
                Math.min(end, oldCurr.editedStartSec) - Math.max(start, oldPrev.editedEndSec)
              );
              const shouldAssignExplicitGap =
                cutOverlapDirect > 0.002 ||
                sawNewlyDeletedBetween ||
                leadingTrimmedIds.has(tok.id) ||
                typeof tok.gapBeforeSec === 'number';
              if (shouldAssignExplicitGap) {
                const removedBetween = sumRemovedOverlap(
                  oldPrev.editedEndSec,
                  oldCurr.editedStartSec
                );
                const keptGapSec = Number(Math.max(0, prevGapDur - removedBetween).toFixed(3));
                if (cutOverlapDirect > 0.002 && fullDeletedCount === 0 && subwordTrimmedCount === 0) {
                  subwordTrimmedCount++;
                  const gapStartSrcMs = Math.max(
                    0,
                    prevKept.sourceEndMs +
                      Math.round(Math.max(0, start - oldPrev.editedEndSec) * 1000)
                  );
                  const gapEndSrcMs = Math.max(
                    gapStartSrcMs + 10,
                    gapStartSrcMs + Math.round(cutOverlapDirect * 1000)
                  );
                  if (minSrcMs === Number.MAX_SAFE_INTEGER) {
                    minSrcMs = gapStartSrcMs;
                    maxSrcMs = gapEndSrcMs;
                  } else {
                    minSrcMs = Math.min(minSrcMs, gapStartSrcMs);
                    maxSrcMs = Math.max(maxSrcMs, gapEndSrcMs);
                  }
                }
                const gs = oldPrev.editedEndSec;
                const ge = oldCurr.editedStartSec;
                const kept = keptSubIntervals(gs, ge);
                const lastKept = kept[kept.length - 1];
                const hasContiguousTail =
                  !!lastKept &&
                  Math.abs(lastKept.e - ge) <= 0.002 &&
                  !leadingTrimmedIds.has(tok.id);
                const tailGapSec = hasContiguousTail
                  ? Number((lastKept.e - lastKept.s).toFixed(3))
                  : 0;
                const nonTailKept = hasContiguousTail ? kept.slice(0, -1) : kept;
                if (nonTailKept.length === 0) {
                  if (tok.gapBeforeSec !== keptGapSec) {
                    blk = ensureMutableBlock(bIdx);
                    blk.tokens[tIdx] = { ...tok, gapBeforeSec: keptGapSec };
                  }
                } else {
                  const inserted: TranscriptToken[] = [];
                  for (const iv of nonTailKept) {
                    for (const piece of mapEditedRangeToSourcePieces(iv.s, iv.e)) {
                      splitSeq++;
                      inserted.push({
                        id: `${tok.id}__gapkeep_${splitSeq}`,
                        type: 'silence',
                        text: '',
                        sourceStartMs: piece.srcStartMs,
                        sourceEndMs: piece.srcStartMs + Math.round(piece.durSec * 1000),
                        durationSec: piece.durSec,
                        origDurationSec: piece.durSec,
                        gapBeforeSec: 0,
                      });
                    }
                  }
                  blk = ensureMutableBlock(bIdx);
                  blk.tokens[tIdx] = { ...tok, gapBeforeSec: tailGapSec };
                  if (inserted.length > 0) {
                    blk.tokens.splice(tIdx, 0, ...inserted);
                    tIdx += inserted.length;
                  }
                }
              }
            }
          } else if (typeof tok.gapBeforeSec === 'number' && tok.gapBeforeSec > 0) {
            const oldCurr = oldPosById.get(tok.id);
            if (oldCurr) {
              const gapWinStart = Math.max(
                timeline.prefixDurationSec,
                oldCurr.editedStartSec - tok.gapBeforeSec
              );
              const removedBefore = sumRemovedOverlap(gapWinStart, oldCurr.editedStartSec);
              if (removedBefore > 0.001) {
                blk = ensureMutableBlock(bIdx);
                blk.tokens[tIdx] = {
                  ...tok,
                  gapBeforeSec: Number(Math.max(0, tok.gapBeforeSec - removedBefore).toFixed(3)),
                };
              }
            }
          }
          prevKept = blk.tokens[tIdx];
          sawNewlyDeletedBetween = false;
        }
      }

      // Pass 3: 吸附剪辑切缝邻接保留字智能护边（仅限局部窗口，保护未删字不被 ASR 偏差切半）
      if (
        !isFreeMode &&
        hasAcousticData &&
        acousticCandidates.length > 0 &&
        newlyDeletedIds.size > 0 &&
        firstPass2BlockIdx <= lastPass2BlockIdx
      ) {
        let prevKeptRef: { bIdx: number; tIdx: number } | null = null;
        let sawNewlyDel = false;
        for (let bIdx = firstPass2BlockIdx; bIdx <= lastPass2BlockIdx; bIdx++) {
          const blk = nextBlocks[bIdx];
          for (let tIdx = 0; tIdx < blk.tokens.length; tIdx++) {
            const tok = blk.tokens[tIdx];
            if (tok.deleted) {
              if (newlyDeletedIds.has(tok.id)) sawNewlyDel = true;
              continue;
            }
            if (tok.type === 'silence') {
              continue;
            }
            if (prevKeptRef && sawNewlyDel) {
              const prevBlk = nextBlocks[prevKeptRef.bIdx];
              const prevTok = prevBlk.tokens[prevKeptRef.tIdx];
              if (prevTok.type !== 'silence') {
                const prevEffEndMs = prevTok.subwordTrimmed
                  ? Math.min(
                      prevTok.sourceEndMs,
                      prevTok.sourceStartMs + Math.round(prevTok.durationSec * 1000)
                    )
                  : prevTok.sourceEndMs;
                const currStartMs = tok.sourceStartMs;
                const currEffEndMs = tok.subwordTrimmed
                  ? Math.min(
                      tok.sourceEndMs,
                      tok.sourceStartMs + Math.round(tok.durationSec * 1000)
                    )
                  : tok.sourceEndMs;

                if (currStartMs - prevEffEndMs >= 40) {
                  const midMs = Math.round((prevEffEndMs + currStartMs) * 0.5);
                  let updatedPrevEndMs = prevEffEndMs;

                  // 左保留字尾音护边
                  const leftCands = getAcousticCandidateTracks(
                    state.tracks,
                    prevBlk.speakerId,
                    hiResEnvelopes
                  );
                  const leftEdgeAmp = sampleCombinedAcousticEnvelopeMs(
                    leftCands.length > 0 ? leftCands : acousticCandidates,
                    state.recordingMode,
                    prevEffEndMs,
                    hiResEnvelopes
                  );
                  if (leftEdgeAmp >= globalValleyThresh && prevEffEndMs - prevTok.sourceStartMs >= 70) {
                    const optLeft = optimizeSnapCutSourceMs({
                      tracks: state.tracks,
                      recordingMode: state.recordingMode,
                      targetSourceMs: prevEffEndMs,
                      role: 'left_keep_end',
                      minBoundMs: Math.max(prevTok.sourceStartMs + 55, prevEffEndMs - 30),
                      maxBoundMs: Math.min(midMs, prevEffEndMs + 90),
                      speakerId: prevBlk.speakerId,
                      hiResEnvelopes,
                    });
                    if (
                      optLeft.sourceMs !== prevEffEndMs &&
                      optLeft.sourceMs - prevTok.sourceStartMs >= 55
                    ) {
                      const mutPrevBlk = ensureMutableBlock(prevKeptRef.bIdx);
                      const newDur = Number(
                        ((optLeft.sourceMs - prevTok.sourceStartMs) / 1000).toFixed(3)
                      );
                      mutPrevBlk.tokens[prevKeptRef.tIdx] = {
                        ...prevTok,
                        sourceEndMs: optLeft.sourceMs,
                        durationSec: newDur,
                        subwordTrimmed: true,
                      };
                      updatedPrevEndMs = optLeft.sourceMs;
                      seamOptimizedCount++;
                    }
                  }

                  // 右保留字起音护边
                  const rightCands = getAcousticCandidateTracks(
                    state.tracks,
                    blk.speakerId,
                    hiResEnvelopes
                  );
                  const rightEdgeAmp = sampleCombinedAcousticEnvelopeMs(
                    rightCands.length > 0 ? rightCands : acousticCandidates,
                    state.recordingMode,
                    currStartMs,
                    hiResEnvelopes
                  );
                  if (rightEdgeAmp >= globalValleyThresh && currEffEndMs - currStartMs >= 70) {
                    const optRight = optimizeSnapCutSourceMs({
                      tracks: state.tracks,
                      recordingMode: state.recordingMode,
                      targetSourceMs: currStartMs,
                      role: 'right_keep_start',
                      minBoundMs: Math.max(updatedPrevEndMs + 10, currStartMs - 90),
                      maxBoundMs: Math.min(currEffEndMs - 55, currStartMs + 30),
                      speakerId: blk.speakerId,
                      hiResEnvelopes,
                    });
                    if (
                      optRight.sourceMs !== currStartMs &&
                      currEffEndMs - optRight.sourceMs >= 55
                    ) {
                      const deltaMs = currStartMs - optRight.sourceMs;
                      const mutCurrBlk = ensureMutableBlock(bIdx);
                      const newDur = Number(
                        ((currEffEndMs - optRight.sourceMs) / 1000).toFixed(3)
                      );
                      mutCurrBlk.tokens[tIdx] = {
                        ...tok,
                        sourceStartMs: optRight.sourceMs,
                        durationSec: newDur,
                        subwordTrimmed: true,
                        ...(typeof tok.gapBeforeSec === 'number'
                          ? {
                              gapBeforeSec: Number(
                                Math.max(0, tok.gapBeforeSec - deltaMs / 1000).toFixed(3)
                              ),
                            }
                          : {}),
                      };
                      seamOptimizedCount++;
                    }
                  }
                }
              }
            }
            prevKeptRef = { bIdx, tIdx };
            sawNewlyDel = false;
          }
        }
      }
    }
  }

  return {
    nextBlocks,
    fullDeletedCount,
    subwordTrimmedCount,
    affectedText: textParts.join(''),
    sourceRangeMs: minSrcMs < maxSrcMs ? [minSrcMs, maxSrcMs] : null,
    newlyDeletedIds,
    seamOptimizedCount,
  };
}

export interface WaveformFocusViewportInput {
  blockStartSec: number;
  blockEndSec: number;
  totalSec: number;
  maxZoom: number;
  anchorSec?: number;
  currentZoom?: number;
  currentViewStartRatio?: number;
  preserveHigherZoom?: boolean;
}

export interface WaveformFocusViewportResult {
  zoom: number;
  viewStartRatio: number;
  seekSec: number;
}

/**
 * Computes the target waveform zoom & horizontal scroll offset so clicking a speaker block
 * frames that block's acoustic waveform (keeping `visibleSec <= 24s` for word-level clarity)
 * while respecting higher user zoom when clicking an individual word.
 */
export function computeWaveformFocusViewport(
  input: WaveformFocusViewportInput
): WaveformFocusViewportResult {
  const safeTotal = Math.max(1, input.totalSec);
  const safeMaxZoom = Math.max(1, input.maxZoom);
  const startSec = Math.max(0, Math.min(safeTotal, input.blockStartSec));
  const endSec = Math.max(startSec + 0.05, Math.min(safeTotal, input.blockEndSec));
  const seekSec =
    typeof input.anchorSec === 'number'
      ? Math.max(0, Math.min(safeTotal, input.anchorSec))
      : startSec;
  const blockDurSec = Math.max(0.05, endSec - startSec);

  // Cap block-focus window at 24s so inline word boundaries & labels appear in the waveform canvas
  const idealWindowSec = Math.min(24.0, Math.max(4.2, blockDurSec * 1.45));
  const desiredZoomRaw = Math.max(1, Math.min(safeMaxZoom, safeTotal / idealWindowSec));

  if (
    input.preserveHigherZoom &&
    typeof input.currentZoom === 'number' &&
    input.currentZoom > desiredZoomRaw * 1.02
  ) {
    const finalZoom = Math.min(
      safeMaxZoom,
      input.currentZoom < 10 ? Number(input.currentZoom.toFixed(2)) : Math.round(input.currentZoom)
    );
    if (finalZoom <= 1.005) {
      return { zoom: 1, viewStartRatio: 0, seekSec };
    }
    const span = 1 / finalZoom;
    const seekRatio = seekSec / safeTotal;
    const maxStart = Math.max(0, 1 - span);
    const curStart = Math.max(0, Math.min(maxStart, input.currentViewStartRatio ?? 0));
    const viewStartRatio =
      seekRatio >= curStart + span * 0.12 && seekRatio <= curStart + span * 0.84
        ? curStart
        : Math.max(0, Math.min(maxStart, seekRatio - span * 0.25));
    return { zoom: finalZoom, viewStartRatio, seekSec };
  }

  if (desiredZoomRaw <= 1.005) {
    return { zoom: 1, viewStartRatio: 0, seekSec };
  }

  const finalZoom =
    desiredZoomRaw < 10 ? Number(desiredZoomRaw.toFixed(2)) : Math.round(desiredZoomRaw);
  const span = 1 / finalZoom;
  const windowSec = safeTotal * span;
  const seekRatio = seekSec / safeTotal;

  let adjustedStart =
    blockDurSec <= windowSec * 0.78
      ? ((startSec + endSec) * 0.5) / safeTotal - span * 0.5
      : seekRatio - span * 0.14;

  if (seekRatio < adjustedStart + span * 0.08) {
    adjustedStart = seekRatio - span * 0.08;
  } else if (seekRatio > adjustedStart + span * 0.88) {
    adjustedStart = seekRatio - span * 0.88;
  }

  const maxStart = Math.max(0, 1 - span);
  const viewStartRatio = Math.max(0, Math.min(maxStart, adjustedStart));

  return { zoom: finalZoom, viewStartRatio, seekSec };
}

export const PLAYHEAD_AUTO_SCROLL_ANCHOR = 1 / 3;
export const PAGE_SCROLL_TRIGGER_RIGHT = 0.75;
export const PAGE_SCROLL_TRIGGER_LEFT = 0.02;
export const PAGE_SCROLL_LANDING_ANCHOR = 0.25;

export interface WaveformAutoScrollInput {
  playheadSec: number;
  totalSec: number;
  zoom: number;
  currentViewStartRatio: number;
  isPlaying: boolean;
  viewportWidthPx?: number;
  anchorFraction?: number;
  triggerRightFraction?: number;
  mode?: 'page' | 'continuous' | 'off';
  /** 翻页/跟随后游标左侧最少保留的听觉回看秒数（默认 0 以保持历史直调 100% 兼容） */
  minLookbackSec?: number;
  /** 回看安全区最大占比上限，防止丢失前瞻视野（默认 0.45） */
  maxLandingFraction?: number;
  /** 刚从播放切换为暂停时为 true：若游标仍在视窗 [0, 1] 内禁止跳页 */
  justPaused?: boolean;
}

export type AutoScrollHoldReason = 'none' | 'selection' | 'manual_pan' | 'aiming';

export interface AutoScrollHoldInput {
  editHoldEnabled: boolean;
  isPlaying: boolean;
  scrubbing: boolean;
  hasSelectionOrEditLock: boolean;
  manualFollowPaused: boolean;
  nowMs: number;
  aimHoldUntilMs: number;
  hoveringInteractiveHandle?: boolean;
}

export function shouldHoldAutoScroll(
  input: AutoScrollHoldInput
): { held: boolean; reason: AutoScrollHoldReason } {
  if (input.scrubbing) return { held: false, reason: 'none' };
  if (input.hasSelectionOrEditLock) return { held: true, reason: 'selection' };
  if (input.manualFollowPaused) return { held: true, reason: 'manual_pan' };
  if (
    input.editHoldEnabled &&
    input.isPlaying &&
    (Boolean(input.hoveringInteractiveHandle) || input.nowMs < input.aimHoldUntilMs)
  ) {
    return { held: true, reason: 'aiming' };
  }
  return { held: false, reason: 'none' };
}

/**
 * 计算多轨波形自动滚动时的视窗起点比例：
 * 采用“半屏平滑推进”模式，避免随播放每一帧实时滚动导致视觉眼花。
 * 播放过程中，视窗保持静止，仅当游标到达右半屏触发线（>=75%）或跑出左边界（<2%）时，
 * 视窗向前推进半屏，并将游标置于新视窗左侧安全回看位置；
 * 暂停状态下仅在非刚暂停且游标落出可视安全区（<4% 或 >94%）时定位，刚按暂停瞬间保持静止不跳走。
 */
export function computeAutoScrollViewStartRatio(input: WaveformAutoScrollInput): number {
  if (!Number.isFinite(input.zoom) || input.zoom <= 1.005 || input.totalSec <= 0) {
    return 0;
  }

  const span = 1 / input.zoom;
  const maxStart = Math.max(0, 1 - span);
  const curStart = Math.max(0, Math.min(maxStart, input.currentViewStartRatio));
  const playRatio = Math.max(0, Math.min(1, input.playheadSec / input.totalSec));
  const landingAnchor = Math.max(0.05, Math.min(0.5, input.anchorFraction ?? PAGE_SCROLL_LANDING_ANCHOR));

  const windowSec = input.totalSec / input.zoom;
  const lookbackFrac =
    typeof input.minLookbackSec === 'number' && input.minLookbackSec > 0 && windowSec > 0
      ? input.minLookbackSec / windowSec
      : 0;
  const maxLanding = Math.max(landingAnchor, Math.min(0.5, input.maxLandingFraction ?? 0.45));
  const effectiveLanding = Math.min(maxLanding, Math.max(landingAnchor, lookbackFrac));
  const desiredStart = Math.max(0, Math.min(maxStart, playRatio - span * effectiveLanding));

  // 刚从播放按下空格暂停时，只要游标仍在当前可见视窗内就定格不动，防止临近右缘按暂停突然甩走
  if (
    !input.isPlaying &&
    input.justPaused &&
    playRatio >= curStart - 1e-6 &&
    playRatio <= curStart + span + 1e-6
  ) {
    return curStart;
  }

  if (input.mode === 'continuous') {
    const baseAnchor = Math.max(0.05, Math.min(0.9, input.anchorFraction ?? PLAYHEAD_AUTO_SCROLL_ANCHOR));
    const maxContinuousAnchor = Math.max(baseAnchor, Math.min(0.5, input.maxLandingFraction ?? 0.45));
    const anchor = Math.min(maxContinuousAnchor, Math.max(baseAnchor, lookbackFrac));
    const continuousDesired = Math.max(0, Math.min(maxStart, playRatio - span * anchor));
    if (input.isPlaying) {
      if (playRatio >= curStart + span * anchor || playRatio < curStart + span * 0.04) {
        const widthPx = Math.max(320, input.viewportWidthPx ?? 1200);
        const deltaPx = Math.abs(continuousDesired - curStart) * input.zoom * widthPx;
        if (deltaPx < 0.5 && continuousDesired > 0 && continuousDesired < maxStart) {
          return curStart;
        }
        return continuousDesired;
      }
      return curStart;
    }
    if (playRatio < curStart + span * 0.04 || playRatio > curStart + span * 0.94) {
      return continuousDesired;
    }
    return curStart;
  }

  // 默认 'page' 模式：一段一段推进
  const triggerRight = Math.max(
    0.5,
    Math.min(0.96, input.triggerRightFraction ?? PAGE_SCROLL_TRIGGER_RIGHT)
  );
  const effectiveTriggerRight = Math.min(0.96, Math.max(triggerRight, effectiveLanding + 0.15));

  if (input.mode === 'off') {
    if (!input.isPlaying && (playRatio < curStart + span * 0.04 || playRatio > curStart + span * 0.94)) {
      return desiredStart;
    }
    return curStart;
  }

  if (input.isPlaying) {
    if (
      playRatio >= curStart + span * effectiveTriggerRight ||
      playRatio < curStart + span * PAGE_SCROLL_TRIGGER_LEFT
    ) {
      return desiredStart;
    }
    return curStart;
  }

  // 暂停状态：当游标落出当前视窗安全区（<4% 或 >94%）时跳跃定位
  if (playRatio < curStart + span * 0.04 || playRatio > curStart + span * 0.94) {
    return desiredStart;
  }
  return curStart;
}

export const WORD_TIMELINE_MIN_ZOOM = 101;

export function isWordTimelineZoom(zoom: number): boolean {
  return Number.isFinite(zoom) && Math.round(zoom) >= WORD_TIMELINE_MIN_ZOOM;
}

export interface ParagraphHintSegment {
  id: string;
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Builds full-paragraph hint segments ordered chronologically for macro/medium zoom (<100x)
 * top-band display, coalescing adjacent turns of the same speaker across deleted blocks.
 */
export function buildParagraphHintSegments(
  blocks: TranscriptBlock[],
  timeline: TimelineComputation,
  tracks: SpeakerTrack[]
): ParagraphHintSegment[] {
  if (!blocks.length || !timeline.mappedTokens.length) return [];

  const mappedByTokenId = new Map<string, MappedTokenTimeline>();
  for (const m of timeline.mappedTokens) {
    mappedByTokenId.set(m.token.id, m);
  }
  const trackById = new Map<string, SpeakerTrack>();
  for (const tr of tracks) {
    trackById.set(tr.id, tr);
  }

  const coalesced = coalesceChronologicalBlocks(blocks);
  const segments: ParagraphHintSegment[] = [];

  for (const grp of coalesced) {
    let minStartSec = Infinity;
    let maxEndSec = -Infinity;
    const parts: string[] = [];
    let prevAscii = false;

    for (const blk of grp.blocks) {
      let blockAddedVisible = false;
      for (const tok of blk.tokens) {
        if (tok.deleted || tok.trackMuted) continue;
        const mapped = mappedByTokenId.get(tok.id);
        if (mapped) {
          minStartSec = Math.min(minStartSec, mapped.editedStartSec);
          maxEndSec = Math.max(maxEndSec, mapped.editedEndSec);
        }
        if (tok.bleeped) {
          parts.push(' 🚨消音');
          prevAscii = false;
          blockAddedVisible = true;
        } else if (tok.type !== 'silence') {
          if (
            !blockAddedVisible &&
            parts.length > 0 &&
            !/[，。？！、；：,.?!;:）》」』\]\)”’…—\s]$/.test(parts[parts.length - 1])
          ) {
            parts.push(' ');
          } else if (prevAscii && /^[A-Za-z0-9]/.test(tok.text)) {
            parts.push(' ');
          }
          parts.push(tok.text);
          prevAscii = /[A-Za-z0-9]$/.test(tok.text);
          blockAddedVisible = true;
        }
      }
    }

    const text = parts.join('').replace(/\s+/g, ' ').trim();
    if (
      !text ||
      !Number.isFinite(minStartSec) ||
      !Number.isFinite(maxEndSec) ||
      maxEndSec <= minStartSec
    ) {
      continue;
    }

    const tr = trackById.get(grp.speakerId);
    segments.push({
      id: grp.groupKey,
      speakerId: grp.speakerId,
      speakerName: tr?.name ?? grp.speakerId,
      speakerColor: tr?.color ?? '#38bdf8',
      startSec: minStartSec,
      endSec: maxEndSec,
      text,
    });
  }

  segments.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return segments;
}

/**
 * Finds the best-matching paragraph hint segment at `sec`, preferring strictly containing
 * segments and falling back to the nearest segment within `maxGapSec` (default 2.0s).
 */
export function findParagraphHintAtSec(
  segments: ParagraphHintSegment[],
  sec: number,
  maxGapSec = 2.0
): { segment: ParagraphHintSegment; index: number } | null {
  if (!segments.length || !Number.isFinite(sec)) return null;

  // Binary search for the first segment whose startSec > sec + 0.15
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].startSec <= sec + 0.15) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Scan backwards from hi for any overlapping/containing segment
  let bestMatch: { segment: ParagraphHintSegment; index: number; dist: number } | null = null;
  const startIdx = Math.min(segments.length - 1, lo);
  for (let i = startIdx; i >= 0; i--) {
    const seg = segments[i];
    if (sec >= seg.startSec - 0.15 && sec <= seg.endSec + 0.15) {
      const midSec = (seg.startSec + seg.endSec) * 0.5;
      const dist = Math.abs(sec - midSec);
      if (!bestMatch || dist < bestMatch.dist) {
        bestMatch = { segment: seg, index: i, dist };
      }
    }
    if (seg.endSec < sec - maxGapSec && (bestMatch || startIdx - i >= 8)) break;
    if (seg.startSec < sec - maxGapSec - 120) break;
  }
  if (bestMatch) {
    return { segment: bestMatch.segment, index: bestMatch.index };
  }

  // Fallback to nearest segment within maxGapSec
  let nearest: { segment: ParagraphHintSegment; index: number; gap: number } | null = null;
  for (const idx of [hi, hi + 1]) {
    if (idx < 0 || idx >= segments.length) continue;
    const seg = segments[idx];
    const gap = sec < seg.startSec ? seg.startSec - sec : sec > seg.endSec ? sec - seg.endSec : 0;
    if (gap <= maxGapSec && (!nearest || gap < nearest.gap)) {
      nearest = { segment: seg, index: idx, gap };
    }
  }
  return nearest ? { segment: nearest.segment, index: nearest.index } : null;
}

export interface TimelineWordAnnotation {
  id: string;
  tokenId: string;
  speakerId: string;
  text: string;
  editedStartSec: number;
  editedEndSec: number;
  isFiller?: boolean;
  isLaughter?: boolean;
  isSubwordTrimmed?: boolean;
  isSubCharSplit: boolean;
}

export interface BuildWordTimelineOptions {
  viewStartSec: number;
  viewEndSec: number;
  viewportWidthPx: number;
  totalSec: number;
  coldOpenEnabled?: boolean;
  highlights?: HighlightClip[];
  blocks?: TranscriptBlock[];
  charWidthPx?: number;
  tracks?: SpeakerTrack[];
  hiResEnvelopes?: Map<string, HiResWaveformEnvelope>;
  recordingMode?: RecordingMode;
}

/**
 * Splits a multi-character phrase/token into atomic lexical units (one unit per CJK character,
 * contiguous ASCII/Latin/digit word per unit) with trailing punctuation attached cleanly.
 */
export function splitLexicalUnits(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return [trimmed];
  }

  const units: string[] = [];
  let pendingPrefix = '';
  const tokenRe =
    /([\u3400-\u9fff\uf900-\ufaff]|[A-Za-z0-9_'-]+(?:\.[A-Za-z0-9_'-]+)*|[，。？！、；：,.?!…—”’）》】\s]+|.)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(trimmed)) !== null) {
    const part = match[1];
    if (/^[，。？！、；：,.?!…—”’）》】\s]+$/.test(part)) {
      const cleanPunct = part.replace(/\s+/g, '');
      if (cleanPunct) {
        if (units.length > 0) {
          units[units.length - 1] += cleanPunct;
        } else {
          pendingPrefix += cleanPunct;
        }
      }
    } else if (/^[\u3400-\u9fff\uf900-\ufaff]$|^[A-Za-z0-9_'-]+(?:\.[A-Za-z0-9_'-]+)*$/.test(part)) {
      units.push(pendingPrefix + part);
      pendingPrefix = '';
    } else {
      pendingPrefix += part;
    }
  }

  if (pendingPrefix) {
    if (units.length > 0) {
      units[units.length - 1] += pendingPrefix;
    } else {
      units.push(pendingPrefix);
    }
  }

  return units;
}

/**
 * Builds O(log N + K) visible word/character timeline annotations intersecting `[viewStartSec, viewEndSec]`,
 * keeping exact inter-word silence gaps intact and adaptively subdividing multi-character tokens at deep zoom.
 */
export function buildVisibleWordTimelineAnnotations(
  timeline: TimelineComputation,
  options: BuildWordTimelineOptions
): TimelineWordAnnotation[] {
  const totalSec = options.totalSec;
  if (
    !Number.isFinite(totalSec) ||
    totalSec <= 0 ||
    !Number.isFinite(options.viewStartSec) ||
    !Number.isFinite(options.viewEndSec) ||
    options.viewEndSec <= options.viewStartSec
  ) {
    return [];
  }

  interface RawAnnotationItem {
    tokenId: string;
    speakerId: string;
    text: string;
    editedStartSec: number;
    editedEndSec: number;
    sourceStartMs?: number;
    sourceEndMs?: number;
    isFiller?: boolean;
    isLaughter?: boolean;
    isSubwordTrimmed?: boolean;
  }

  const rawItems: RawAnnotationItem[] = [];

  // 1. Optional Cold Open highlight lexical mapping into [2.0s .. coldOpenDurationSec]
  if (
    options.coldOpenEnabled &&
    options.highlights &&
    options.highlights.length > 0 &&
    timeline.coldOpenDurationSec > 0 &&
    options.viewStartSec < timeline.coldOpenDurationSec
  ) {
    let cursorSec = 2.0;
    for (const hl of options.highlights) {
      const hlStart = cursorSec;
      const hlEnd = Math.min(timeline.coldOpenDurationSec, cursorSec + hl.durationSec);
      cursorSec += hl.durationSec + 0.65;
      if (hlEnd <= hlStart) continue;
      if (hlEnd < options.viewStartSec || hlStart > options.viewEndSec) continue;

      const hlSourceSpanMs = Math.max(1, hl.sourceEndMs - hl.sourceStartMs);
      const hlEditedSpanSec = hlEnd - hlStart;
      let matchedAny = false;

      if (options.blocks && options.blocks.length > 0) {
        for (const blk of options.blocks) {
          if (blk.speakerId !== hl.speakerId) continue;
          for (const tok of blk.tokens) {
            if (tok.deleted || tok.trackMuted || tok.type === 'silence') continue;
            if (tok.sourceEndMs <= hl.sourceStartMs || tok.sourceStartMs >= hl.sourceEndMs) {
              continue;
            }
            const clippedStartMs = Math.max(hl.sourceStartMs, tok.sourceStartMs);
            const clippedEndMs = Math.min(hl.sourceEndMs, tok.sourceEndMs);
            if (clippedEndMs <= clippedStartMs) continue;
            const es =
              hlStart + ((clippedStartMs - hl.sourceStartMs) / hlSourceSpanMs) * hlEditedSpanSec;
            const ee =
              hlStart + ((clippedEndMs - hl.sourceStartMs) / hlSourceSpanMs) * hlEditedSpanSec;
            const isLaughter = tok.type === 'laughter';
            const txt = isLaughter ? tok.text.trim() || '😂笑声' : tok.text;
            if (!txt.trim()) continue;
            matchedAny = true;
            if (ee < options.viewStartSec || es > options.viewEndSec) continue;
            rawItems.push({
              tokenId: `cold_${hl.id}_${tok.id}`,
              speakerId: hl.speakerId,
              text: txt,
              editedStartSec: es,
              editedEndSec: ee,
              sourceStartMs: clippedStartMs,
              sourceEndMs: clippedEndMs,
              isFiller: tok.fillerTag === 'pure',
              isLaughter,
              isSubwordTrimmed: tok.subwordTrimmed,
            });
          }
        }
      }

      if (!matchedAny && hl.text.trim()) {
        rawItems.push({
          tokenId: `cold_${hl.id}`,
          speakerId: hl.speakerId,
          text: hl.text.trim(),
          editedStartSec: hlStart,
          editedEndSec: hlEnd,
        });
      }
    }
  }

  // 2. Binary search mappedTokens for O(log N + K) body token slice
  const arr = timeline.mappedTokens;
  let lo = 0;
  let hi = arr.length - 1;
  let startIdx = arr.length;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].editedEndSec >= options.viewStartSec) {
      startIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  for (let k = startIdx; k < arr.length; k++) {
    const m = arr[k];
    if (m.editedStartSec > options.viewEndSec) break;
    if (m.token.deleted || m.token.trackMuted || m.token.type === 'silence') continue;
    if (m.editedEndSec <= m.editedStartSec) continue;

    const isLaughter = m.token.type === 'laughter';
    const txt = isLaughter ? m.token.text.trim() || '😂笑声' : m.token.text;
    if (!txt.trim()) continue;

    rawItems.push({
      tokenId: m.tokenId,
      speakerId: m.speakerId,
      text: txt,
      editedStartSec: m.editedStartSec,
      editedEndSec: m.editedEndSec,
      sourceStartMs: m.effectiveSourceStartSec * 1000,
      sourceEndMs: (m.effectiveSourceStartSec + (m.editedEndSec - m.editedStartSec)) * 1000,
      isFiller: m.token.fillerTag === 'pure',
      isLaughter,
      isSubwordTrimmed: m.token.subwordTrimmed,
    });
  }

  rawItems.sort((a, b) => a.editedStartSec - b.editedStartSec || a.editedEndSec - b.editedEndSec);

  // 3. Adaptively preserve word-level units vs. proportionally subdivide characters at deep zoom
  const visibleDur = Math.max(0.05, options.viewEndSec - options.viewStartSec);
  const pxPerSec = Math.max(1, options.viewportWidthPx) / visibleDur;
  const charW = options.charWidthPx ?? 11.5;
  const out: TimelineWordAnnotation[] = [];

  const trackMap = options.tracks
    ? new Map<string, SpeakerTrack>(options.tracks.map((t) => [t.id, t]))
    : null;
  const recMode = options.recordingMode ?? 'same_room_sync';

  for (const item of rawItems) {
    const units = item.isLaughter ? [item.text] : splitLexicalUnits(item.text);
    const tokenDur = Math.max(0.001, item.editedEndSec - item.editedStartSec);
    const tokenPx = tokenDur * pxPerSec;

    const shouldSubdivide =
      !item.isLaughter &&
      units.length >= 2 &&
      (tokenPx / units.length >= charW + 5.5 ||
        (units.length >= 4 && tokenPx < units.length * charW));

    if (!shouldSubdivide) {
      out.push({
        id: item.tokenId,
        tokenId: item.tokenId,
        speakerId: item.speakerId,
        text: item.text.trim(),
        editedStartSec: item.editedStartSec,
        editedEndSec: item.editedEndSec,
        isFiller: item.isFiller,
        isLaughter: item.isLaughter,
        isSubwordTrimmed: item.isSubwordTrimmed,
        isSubCharSplit: false,
      });
      continue;
    }

    const weights = units.map((u) => {
      const asciiMatch = u.match(/[A-Za-z0-9_'-]+(?:\.[A-Za-z0-9_'-]+)*/);
      if (asciiMatch && !/[\u3400-\u9fff\uf900-\ufaff]/.test(u)) {
        return Math.max(1.2, asciiMatch[0].length * 0.55);
      }
      return 1.0;
    });
    const totalWeight = weights.reduce((s, w) => s + w, 0) || units.length;

    // Build proportional split points, then refine internal boundaries to local acoustic valleys when waveform data exists
    const splitEdits: number[] = [item.editedStartSec];
    const tr = trackMap?.get(item.speakerId);
    const hiRes = options.hiResEnvelopes?.get(item.speakerId);
    const hasAcousticSource = Boolean(
      tr &&
        item.sourceStartMs !== undefined &&
        item.sourceEndMs !== undefined &&
        item.sourceEndMs - item.sourceStartMs >= 80 &&
        ((hiRes && hiRes.numBins >= 32) || (tr.peaks.length >= 32 && (tr.durationMs ?? 0) > 0))
    );

    if (hasAcousticSource && tr && item.sourceStartMs !== undefined && item.sourceEndMs !== undefined) {
      const srcStart = item.sourceStartMs;
      const srcEnd = item.sourceEndMs;
      const srcDur = srcEnd - srcStart;
      const avgUnitMs = srcDur / units.length;
      const minUnitMs = Math.max(25, Math.min(45, avgUnitMs * 0.42));
      const searchHalfMs = Math.max(15, avgUnitMs * 0.36);

      // Measure local peak across token to normalize the gentle proportional tie-breaker
      let localMax = 0;
      for (let t = srcStart; t <= srcEnd; t += 10) {
        const v = sampleTrackEnvelopeAtMs(tr, t, recMode, hiRes);
        if (v > localMax) localMax = v;
      }

      let acc = 0;
      let prevSrcMs = srcStart;
      for (let idx = 0; idx < units.length - 1; idx++) {
        acc += weights[idx];
        const estSrcMs = srcStart + (acc / totalWeight) * srcDur;
        const remainingUnits = units.length - 1 - idx;
        const winStart = Math.max(prevSrcMs + minUnitMs, estSrcMs - searchHalfMs);
        const winEnd = Math.min(srcEnd - remainingUnits * minUnitMs, estSrcMs + searchHalfMs);

        let chosenSrcMs = Math.max(winStart, Math.min(winEnd, estSrcMs));
        if (localMax > 0.015 && winEnd > winStart + 5) {
          let bestScore = Infinity;
          for (let t = winStart; t <= winEnd; t += 5) {
            const env = sampleTrackEnvelopeAtMs(tr, t, recMode, hiRes);
            const distPenalty = (0.04 * localMax * Math.abs(t - estSrcMs)) / Math.max(1, searchHalfMs);
            const score = env + distPenalty;
            if (score < bestScore) {
              bestScore = score;
              chosenSrcMs = t;
            }
          }
        }
        prevSrcMs = chosenSrcMs;
        splitEdits.push(item.editedStartSec + ((chosenSrcMs - srcStart) / srcDur) * tokenDur);
      }
    } else {
      let acc = 0;
      for (let idx = 0; idx < units.length - 1; idx++) {
        acc += weights[idx];
        splitEdits.push(item.editedStartSec + (acc / totalWeight) * tokenDur);
      }
    }
    splitEdits.push(item.editedEndSec);

    for (let idx = 0; idx < units.length; idx++) {
      const subStart = splitEdits[idx];
      const subEnd = splitEdits[idx + 1];
      if (subEnd < options.viewStartSec || subStart > options.viewEndSec) continue;

      out.push({
        id: `${item.tokenId}__${idx}`,
        tokenId: item.tokenId,
        speakerId: item.speakerId,
        text: units[idx],
        editedStartSec: subStart,
        editedEndSec: subEnd,
        isFiller: item.isFiller,
        isLaughter: false,
        isSubwordTrimmed: idx === units.length - 1 ? item.isSubwordTrimmed : false,
        isSubCharSplit: idx > 0,
      });
    }
  }

  return out;
}

/**
 * 将编辑态时间区间（秒）通过 playbackSpans 1:1 映射为指定音轨的源码毫秒区间。
 * 即使该区间横跨静音气口、未分词间隙或他人发言片段，仍能精确投影到原音轨位置。
 */
export function projectEditedRangeToSourceRangesMs(
  stateOrTimeline: PodcastProjectState | TimelineComputation,
  trackId: string,
  editedStartSec: number,
  editedEndSec: number,
  tracksOverride?: SpeakerTrack[]
): Array<{ sourceStartMs: number; sourceEndMs: number }> {
  const timeline =
    'playbackSpans' in stateOrTimeline ? stateOrTimeline : computeEditedTimeline(stateOrTimeline);
  const start = Math.max(0, Math.min(editedStartSec, editedEndSec));
  const end = Math.max(start, Math.max(editedStartSec, editedEndSec));
  if (end - start <= 0.005) return [];

  const tracksList =
    tracksOverride ?? ('tracks' in stateOrTimeline ? stateOrTimeline.tracks : undefined);
  const track = tracksList?.find((t) => t.id === trackId);
  const maxTrackMs =
    track && typeof track.durationMs === 'number' && track.durationMs > 0
      ? Math.round(track.durationMs)
      : Number.MAX_SAFE_INTEGER;

  const rawRanges: Array<{ sourceStartMs: number; sourceEndMs: number }> = [];
  const spans = timeline.playbackSpans;
  const startSpanIdx = findFirstSpanIndexByEditedEnd(spans, start);
  for (let i = startSpanIdx; i < spans.length; i++) {
    const span = spans[i];
    if (span.editedStartSec >= end) break;
    const ovStart = Math.max(start, span.editedStartSec);
    const ovEnd = Math.min(end, span.editedEndSec);
    if (ovEnd - ovStart <= 0.004) continue;
    const srcStartMs = Math.max(
      0,
      Math.round((span.sourceStartSec + (ovStart - span.editedStartSec)) * 1000)
    );
    const srcEndMs = Math.min(
      maxTrackMs,
      Math.round((span.sourceStartSec + (ovEnd - span.editedStartSec)) * 1000)
    );
    if (srcEndMs - srcStartMs >= 8) {
      rawRanges.push({ sourceStartMs: srcStartMs, sourceEndMs: srcEndMs });
    }
  }

  if (rawRanges.length <= 1) return rawRanges;
  rawRanges.sort((a, b) => a.sourceStartMs - b.sourceStartMs);
  const merged: Array<{ sourceStartMs: number; sourceEndMs: number }> = [];
  for (const r of rawRanges) {
    const prev = merged[merged.length - 1];
    if (!prev || r.sourceStartMs > prev.sourceEndMs + 4) {
      merged.push({ ...r });
    } else {
      prev.sourceEndMs = Math.max(prev.sourceEndMs, r.sourceEndMs);
    }
  }
  return merged;
}

/**
 * 将某条音轨的源码毫秒静音区间投影回当前编辑态全轴百分比 `[startRatio, endRatio]`，
 * 以便后续在全轴波纹剪辑后静音遮罩也能跟随后续音频前移而保持同步。
 */
interface SourceSortedSpanIndex {
  spansBySource: PlaybackSpan[];
  prefixMaxSourceEnd: Float64Array;
}

const sourceSortedSpanIndexCache = new WeakMap<TimelineComputation, SourceSortedSpanIndex>();

function getSourceSortedSpanIndex(timeline: TimelineComputation): SourceSortedSpanIndex {
  const cached = sourceSortedSpanIndexCache.get(timeline);
  if (cached) return cached;
  const spansBySource = [...timeline.playbackSpans].sort(
    (a, b) => a.sourceStartSec - b.sourceStartSec
  );
  const prefixMaxSourceEnd = new Float64Array(spansBySource.length);
  let maxEnd = -Infinity;
  for (let i = 0; i < spansBySource.length; i++) {
    if (spansBySource[i].sourceEndSec > maxEnd) {
      maxEnd = spansBySource[i].sourceEndSec;
    }
    prefixMaxSourceEnd[i] = maxEnd;
  }
  const idx: SourceSortedSpanIndex = { spansBySource, prefixMaxSourceEnd };
  sourceSortedSpanIndexCache.set(timeline, idx);
  return idx;
}

export function projectSourceRangesMsToEditedRatios(
  stateOrTimeline: PodcastProjectState | TimelineComputation,
  ranges: Array<{ sourceStartMs: number; sourceEndMs: number }>,
  totalSecOverride?: number
): Array<{ startRatio: number; endRatio: number }> {
  if (!ranges || ranges.length === 0) return [];
  const timeline =
    'playbackSpans' in stateOrTimeline ? stateOrTimeline : computeEditedTimeline(stateOrTimeline);
  const totalDur = Math.max(0, totalSecOverride ?? timeline.totalEditedDurationSec);
  if (totalDur <= 0.01) return [];

  const spans = timeline.playbackSpans;
  if (spans.length === 0) return [];

  const ratios: Array<{ startRatio: number; endRatio: number }> = [];
  if (spans.length <= 16) {
    for (const r of ranges) {
      const rStartSec = r.sourceStartMs / 1000;
      const rEndSec = r.sourceEndMs / 1000;
      if (rEndSec <= rStartSec) continue;
      for (const span of spans) {
        const ovSrcStart = Math.max(rStartSec, span.sourceStartSec);
        const ovSrcEnd = Math.min(rEndSec, span.sourceEndSec);
        if (ovSrcEnd - ovSrcStart <= 0.004) continue;
        const edStart = span.editedStartSec + (ovSrcStart - span.sourceStartSec);
        const edEnd = span.editedStartSec + (ovSrcEnd - span.sourceStartSec);
        const startRatio = Math.max(0, Math.min(1, edStart / totalDur));
        const endRatio = Math.max(startRatio, Math.min(1, edEnd / totalDur));
        if (endRatio - startRatio > 0.0001) {
          ratios.push({ startRatio, endRatio });
        }
      }
    }
  } else {
    const { spansBySource, prefixMaxSourceEnd } = getSourceSortedSpanIndex(timeline);

    for (const r of ranges) {
      const rStartSec = r.sourceStartMs / 1000;
      const rEndSec = r.sourceEndMs / 1000;
      if (rEndSec <= rStartSec) continue;

      let lo = 0;
      let hi = spansBySource.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (prefixMaxSourceEnd[mid] <= rStartSec) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }

      for (let i = lo; i < spansBySource.length; i++) {
        const span = spansBySource[i];
        if (span.sourceStartSec >= rEndSec) break;
        const ovSrcStart = Math.max(rStartSec, span.sourceStartSec);
        const ovSrcEnd = Math.min(rEndSec, span.sourceEndSec);
        if (ovSrcEnd - ovSrcStart <= 0.004) continue;
        const edStart = span.editedStartSec + (ovSrcStart - span.sourceStartSec);
        const edEnd = span.editedStartSec + (ovSrcEnd - span.sourceStartSec);
        const startRatio = Math.max(0, Math.min(1, edStart / totalDur));
        const endRatio = Math.max(startRatio, Math.min(1, edEnd / totalDur));
        if (endRatio - startRatio > 0.0001) {
          ratios.push({ startRatio, endRatio });
        }
      }
    }
  }

  if (ratios.length <= 1) return ratios;
  ratios.sort((a, b) => a.startRatio - b.startRatio);
  const merged: Array<{ startRatio: number; endRatio: number }> = [];
  for (const r of ratios) {
    const prev = merged[merged.length - 1];
    if (!prev || r.startRatio > prev.endRatio + 0.0005) {
      merged.push({ ...r });
    } else {
      prev.endRatio = Math.max(prev.endRatio, r.endRatio);
    }
  }
  return merged;
}

export interface TrackMuteOutcome {
  nextState: PodcastProjectState;
  addedRanges: TrackMuteRange[];
  mutedDurationSec: number;
  affectedTokenCount: number;
  targetTrackId: string;
}

/**
 * 仅对指定单轨（如当前鼠标 hover 的音轨）写入编辑选区对应的源码静音区间，
 * 保持其他音轨完整与总时长不变。
 */
export function applyTrackMuteSelectionToProject(
  state: PodcastProjectState,
  rangeStartSec: number,
  rangeEndSec: number,
  targetTrackId: string
): TrackMuteOutcome {
  const timeline = getCachedEditedTimeline(state);
  const start = Math.min(rangeStartSec, rangeEndSec);
  const end = Math.max(rangeStartSec, rangeEndSec);
  const mappedRanges = projectEditedRangeToSourceRangesMs(
    timeline,
    targetTrackId,
    start,
    end,
    state.tracks
  );

  if (mappedRanges.length === 0) {
    return {
      nextState: state,
      addedRanges: [],
      mutedDurationSec: 0,
      affectedTokenCount: 0,
      targetTrackId,
    };
  }

  const newEntries: TrackMuteRange[] = mappedRanges.map((r, idx) => ({
    id: `tm_${targetTrackId}_${r.sourceStartMs}_${r.sourceEndMs}_${Date.now().toString(36)}_${idx}`,
    trackId: targetTrackId,
    sourceStartMs: r.sourceStartMs,
    sourceEndMs: r.sourceEndMs,
  }));

  const combined = [...(state.trackMuteRanges ?? []), ...newEntries];
  // 按 trackId 分组排序并合并重叠/相邻区间（<= 15ms 间隙合并）
  const byTrack = new Map<string, TrackMuteRange[]>();
  for (const item of combined) {
    if (item.sourceEndMs <= item.sourceStartMs) continue;
    const arr = byTrack.get(item.trackId) ?? [];
    arr.push(item);
    byTrack.set(item.trackId, arr);
  }
  const mergedAll: TrackMuteRange[] = [];
  for (const [, list] of byTrack) {
    list.sort((a, b) => a.sourceStartMs - b.sourceStartMs);
    for (const item of list) {
      const prev = mergedAll[mergedAll.length - 1];
      if (!prev || prev.trackId !== item.trackId || item.sourceStartMs > prev.sourceEndMs + 15) {
        mergedAll.push({ ...item });
      } else {
        prev.sourceEndMs = Math.max(prev.sourceEndMs, item.sourceEndMs);
      }
    }
  }

  // 仅当同一说话人的非静音词被选区覆盖 >= 85% 时同步标记 tok.trackMuted（部分覆盖绝不整词静音）
  const targetTrack = state.tracks.find((t) => t.id === targetTrackId);
  const targetSpeakerId = targetTrack?.id ?? targetTrackId;
  const mappedById = new Map(timeline.mappedTokens.map((m) => [m.tokenId, m]));
  let affectedTokenCount = 0;
  const nextBlocks = state.blocks.map((b) => {
    if (b.speakerId !== targetSpeakerId) return b;
    let blockChanged = false;
    const nextTokens = b.tokens.map((tok) => {
      if (tok.deleted || tok.type === 'silence' || tok.trackMuted) return tok;
      const mapped = mappedById.get(tok.id);
      if (!mapped) return tok;
      const ovDur =
        Math.min(end, mapped.editedEndSec) - Math.max(start, mapped.editedStartSec);
      const coverage = ovDur / Math.max(0.02, tok.durationSec);
      if (ovDur > 0.008 && coverage >= 0.85) {
        affectedTokenCount++;
        blockChanged = true;
        return { ...tok, trackMuted: true };
      }
      return tok;
    });
    return blockChanged ? { ...b, tokens: nextTokens } : b;
  });

  const mutedDurationSec = Number(
    (mappedRanges.reduce((acc, r) => acc + (r.sourceEndMs - r.sourceStartMs), 0) / 1000).toFixed(
      3
    )
  );

  return {
    nextState: {
      ...state,
      blocks: nextBlocks,
      trackMuteRanges: mergedAll,
    },
    addedRanges: newEntries,
    mutedDurationSec,
    affectedTokenCount,
    targetTrackId,
  };
}

export function computeStripSilenceDurationSec(
  tokenId: string,
  origDurationSec: number,
  avgTargetSec: number,
  jitterSec: number
): number {
  const safeOrig = Math.max(0.05, Number.isFinite(origDurationSec) ? origDurationSec : 0.45);
  const safeAvg = Math.max(0.05, Math.min(3.0, Number.isFinite(avgTargetSec) ? avgTargetSec : 0.45));
  const safeJitter = Math.max(0, Math.min(1.5, Number.isFinite(jitterSec) ? jitterSec : 0));
  if (safeJitter <= 0.001) {
    return Number(Math.min(safeAvg, safeOrig).toFixed(3));
  }
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < tokenId.length; i++) {
    hash ^= tokenId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // 将无符号 32 位哈希映射到 [-1, 1]
  const unit = ((hash >>> 0) / 4294967295) * 2 - 1;
  const rawTarget = safeAvg + unit * safeJitter;
  const clamped = Math.max(0.05, Math.min(safeOrig, rawTarget));
  return Number(clamped.toFixed(3));
}

export function applyStripSilenceToBlocks(
  blocks: TranscriptBlock[],
  tracks: SpeakerTrack[],
  recordingMode: RecordingMode | undefined,
  enabled: boolean,
  avgTargetSec: number,
  jitterSec: number
): TranscriptBlock[] {
  const profiles = enabled ? buildAcousticProfileMap(tracks) : null;
  return blocks.map((b) => {
    let blockChanged = false;
    const nextTokens = b.tokens.map((t) => {
      if (t.type !== 'silence' || t.subwordTrimmed) return t;
      const nextDur =
        enabled &&
        profiles &&
        !hasAudibleVoiceInInterval(tracks, profiles, t.sourceStartMs, t.sourceEndMs, recordingMode)
          ? computeStripSilenceDurationSec(t.id, t.origDurationSec, avgTargetSec, jitterSec)
          : t.origDurationSec;
      if (nextDur === t.durationSec) return t;
      blockChanged = true;
      return {
        ...t,
        durationSec: nextDur,
      };
    });
    return blockChanged ? { ...b, tokens: nextTokens } : b;
  });
}

/**
 * 判定剪辑后是否跳过自动回跳审听：
 * - 单轨删除/静音（'mute_lane'）：不触发剪辑自动回听（始终返回 true）
 * - 吸附剪辑（'snap'）：默认均要回跳（返回 false）
 * - 自由剪辑（'free'）：当剪辑对象为有效空白且未开启「自由剪辑空白回跳」时跳过（返回 true）
 */
export function shouldSkipCutPreroll(
  state: Pick<PodcastProjectState, 'freeCutBlankPrerollEnabled'>,
  isSilentCut: boolean,
  selectionMode: WaveformSelectionMode,
  action?: 'ripple_all' | 'mute_lane'
): boolean {
  if (action === 'mute_lane') return true;
  if (selectionMode === 'snap') return false;
  return isSilentCut && !(state.freeCutBlankPrerollEnabled ?? false);
}

export interface BleepSelectionOutcome {
  nextState: PodcastProjectState;
  addedRanges: BleepRange[];
  bleepDurationSec: number;
}

/**
 * 将波形框选的精确时间区间直接映射为源码毫秒消音区间写入 `state.bleepRanges`：
 * 不吸附文字边界、不拆改 `blocks` 中的文字 token、不限制是否有文字，总时长保持不变。
 */
export function applyBleepSelectionToProject(
  state: PodcastProjectState,
  rangeStartSec: number,
  rangeEndSec: number
): BleepSelectionOutcome {
  const timeline = getCachedEditedTimeline(state);
  const start = Math.max(0, Math.min(rangeStartSec, rangeEndSec));
  const end = Math.max(start, Math.max(rangeStartSec, rangeEndSec));
  if (end - start <= 0.005) {
    return { nextState: state, addedRanges: [], bleepDurationSec: 0 };
  }

  let maxDurationMs = 0;
  for (const tr of state.tracks) {
    if (!tr.isRef && typeof tr.durationMs === 'number' && tr.durationMs > 0) {
      maxDurationMs = Math.max(maxDurationMs, Math.round(tr.durationMs));
    }
  }
  const maxAllowedMs = maxDurationMs > 0 ? maxDurationMs : Number.MAX_SAFE_INTEGER;

  const rawRanges: Array<{ sourceStartMs: number; sourceEndMs: number }> = [];
  const spans = timeline.playbackSpans;
  const startSpanIdx = findFirstSpanIndexByEditedEnd(spans, start);
  for (let i = startSpanIdx; i < spans.length; i++) {
    const span = spans[i];
    if (span.editedStartSec >= end) break;
    const ovStart = Math.max(start, span.editedStartSec);
    const ovEnd = Math.min(end, span.editedEndSec);
    if (ovEnd - ovStart <= 0.004) continue;
    const srcStartMs = Math.max(
      0,
      Math.round((span.sourceStartSec + (ovStart - span.editedStartSec)) * 1000)
    );
    const srcEndMs = Math.min(
      maxAllowedMs,
      Math.round((span.sourceStartSec + (ovEnd - span.editedStartSec)) * 1000)
    );
    if (srcEndMs - srcStartMs >= 8) {
      rawRanges.push({ sourceStartMs: srcStartMs, sourceEndMs: srcEndMs });
    }
  }

  if (rawRanges.length === 0) {
    return { nextState: state, addedRanges: [], bleepDurationSec: 0 };
  }

  const stamp = Date.now().toString(36);
  const addedRanges: BleepRange[] = rawRanges.map((r, idx) => ({
    id: `bleep_${r.sourceStartMs}_${r.sourceEndMs}_${stamp}_${idx}`,
    sourceStartMs: r.sourceStartMs,
    sourceEndMs: r.sourceEndMs,
    style: 'sine_1khz_bleep',
  }));

  const combined = [...(state.bleepRanges ?? []), ...addedRanges]
    .filter((r) => r.sourceEndMs > r.sourceStartMs)
    .sort((a, b) => a.sourceStartMs - b.sourceStartMs);

  const merged: BleepRange[] = [];
  for (const item of combined) {
    const prev = merged[merged.length - 1];
    if (!prev || item.sourceStartMs > prev.sourceEndMs + 15) {
      merged.push({ ...item });
    } else {
      prev.sourceEndMs = Math.max(prev.sourceEndMs, item.sourceEndMs);
    }
  }

  const bleepDurationSec = Number(
    (addedRanges.reduce((acc, r) => acc + (r.sourceEndMs - r.sourceStartMs), 0) / 1000).toFixed(3)
  );

  return {
    nextState: {
      ...state,
      bleepRanges: merged,
    },
    addedRanges,
    bleepDurationSec,
  };
}

/**
 * Maps `prevPlayheadSec` from `prevTimeline` to `nextTimeline` by anchoring on the
 * underlying original source content (`sourceStartSec`..`sourceEndSec`) rather than
 * raw edited timestamp, so deleting/compressing earlier audio keeps the playhead
 * on the same original content.
 */
export function remapPlayheadAfterTimelineEdit(
  prevTimeline: TimelineComputation,
  nextTimeline: TimelineComputation,
  prevPlayheadSec: number
): number {
  const nextTotal = Math.max(0, nextTimeline.totalEditedDurationSec);
  if (nextTotal <= 0) return 0;

  const clampedPrev = Math.max(0, prevPlayheadSec);
  const prevPrefixSec = prevTimeline.coldOpenDurationSec + prevTimeline.introVoiceoverDurationSec;
  if (clampedPrev < prevPrefixSec - 0.001) {
    return Math.min(clampedPrev, nextTotal);
  }

  const prevSpans = prevTimeline.playbackSpans;
  const nextSpans = nextTimeline.playbackSpans;
  if (prevSpans.length === 0 || nextSpans.length === 0) {
    return Math.min(clampedPrev, nextTotal);
  }

  // Find the last span in prevSpans with editedStartSec <= clampedPrev
  let lo = 0;
  let hi = prevSpans.length - 1;
  let matchIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (prevSpans[mid].editedStartSec <= clampedPrev + 0.0005) {
      matchIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  let targetSourceSec: number;
  if (matchIdx >= 0) {
    const s = prevSpans[matchIdx];
    if (clampedPrev <= s.editedEndSec + 0.0005) {
      const offset = Math.max(0, Math.min(s.editedEndSec - s.editedStartSec, clampedPrev - s.editedStartSec));
      targetSourceSec = s.sourceStartSec + offset;
    } else {
      targetSourceSec = s.sourceEndSec + (clampedPrev - s.editedEndSec);
    }
  } else {
    targetSourceSec = prevSpans[0].sourceStartSec;
  }

  // Locate targetSourceSec in nextSpans
  for (let i = 0; i < nextSpans.length; i++) {
    const ns = nextSpans[i];
    if (
      targetSourceSec >= ns.sourceStartSec - 0.0005 &&
      targetSourceSec <= ns.sourceEndSec + 0.0005
    ) {
      const offset = Math.max(
        0,
        Math.min(ns.sourceEndSec - ns.sourceStartSec, targetSourceSec - ns.sourceStartSec)
      );
      return Number(Math.max(0, Math.min(nextTotal, ns.editedStartSec + offset)).toFixed(3));
    }
    if (ns.sourceStartSec > targetSourceSec) {
      // targetSourceSec fell inside a deleted region; land on the cut seam right after it
      return Number(Math.max(0, Math.min(nextTotal, ns.editedStartSec)).toFixed(3));
    }
  }

  return Number(nextTotal.toFixed(3));
}

const HIGHLIGHT_PUNCT_RE = /[\s\u3000，。！？、；：“”‘’（）().,!?;:'"《》【】—…·]/g;

function normalizeHighlightMatchText(text: string): string {
  return text.replace(HIGHLIGHT_PUNCT_RE, '');
}

/**
 * 在全片非删除词元中跨段落精确检索指定文本对应的原始音源时间区间 [sourceStartMs, sourceEndMs]。
 * 若文本在多处重复出现，优先返回最接近 `preferSourceMs` 的位置。
 */
export function findSourceRangeByHighlightText(
  blocks: PodcastProjectState['blocks'],
  text: string,
  preferSourceMs?: number
): { sourceStartMs: number; sourceEndMs: number; speakerId: string } | null {
  const target = normalizeHighlightMatchText(text);
  if (!target || target.length < 2) return null;

  const flatTokens: Array<{
    speakerId: string;
    text: string;
    sourceStartMs: number;
    sourceEndMs: number;
  }> = [];
  for (const b of blocks) {
    for (const t of b.tokens) {
      if (!t.deleted && t.type === 'word' && t.text.trim().length > 0) {
        flatTokens.push({
          speakerId: b.speakerId,
          text: t.text,
          sourceStartMs: t.sourceStartMs,
          sourceEndMs: t.sourceEndMs,
        });
      }
    }
  }
  if (flatTokens.length === 0) return null;
  flatTokens.sort((a, b) => a.sourceStartMs - b.sourceStartMs);

  const charToTokenIdx: number[] = [];
  let fullNorm = '';
  for (let ti = 0; ti < flatTokens.length; ti++) {
    const normTok = normalizeHighlightMatchText(flatTokens[ti].text);
    for (let ci = 0; ci < normTok.length; ci++) {
      fullNorm += normTok[ci];
      charToTokenIdx.push(ti);
    }
  }

  let searchFrom = 0;
  let best: { sourceStartMs: number; sourceEndMs: number; speakerId: string; dist: number } | null = null;
  while (searchFrom <= fullNorm.length - target.length) {
    const idx = fullNorm.indexOf(target, searchFrom);
    if (idx === -1) break;
    const firstTok = flatTokens[charToTokenIdx[idx]];
    const lastTok = flatTokens[charToTokenIdx[idx + target.length - 1]];
    const sMs = firstTok.sourceStartMs;
    const eMs = Math.max(sMs + 100, lastTok.sourceEndMs);
    const dist = typeof preferSourceMs === 'number' ? Math.abs(sMs - preferSourceMs) : 0;
    if (!best || dist < best.dist) {
      best = { sourceStartMs: sMs, sourceEndMs: eMs, speakerId: firstTok.speakerId, dist };
    }
    searchFrom = idx + 1;
  }

  return best
    ? { sourceStartMs: best.sourceStartMs, sourceEndMs: best.sourceEndMs, speakerId: best.speakerId }
    : null;
}

/**
 * 将正片剪辑后时间轴秒数（editedSec）通过 playbackSpans 映射回原始音频毫秒（sourceMs）。
 */
export function mapEditedSecToSourceMs(
  timeline: TimelineComputation,
  editedSec: number
): number | null {
  const spans = timeline.playbackSpans;
  if (!spans || spans.length === 0) return null;
  const startIdx = findFirstSpanIndexByEditedEnd(spans, editedSec - 0.001);
  for (let i = startIdx; i < spans.length; i++) {
    const s = spans[i];
    if (editedSec >= s.editedStartSec - 0.001 && editedSec <= s.editedEndSec + 0.001) {
      const offset = Math.max(0, Math.min(s.editedEndSec - s.editedStartSec, editedSec - s.editedStartSec));
      return Math.round((s.sourceStartSec + offset) * 1000);
    }
    if (s.editedStartSec > editedSec) {
      return Math.round(s.sourceStartSec * 1000);
    }
  }
  const last = spans[spans.length - 1];
  return Math.round(last.sourceEndSec * 1000);
}

/**
 * 自动检测并修复历史工程中「文本正确、但 sourceStartMs/sourceEndMs 因误用了剪辑后时间而错位」的金句。
 */
export function repairMisalignedHighlights(
  highlights: HighlightClip[],
  blocks: PodcastProjectState['blocks']
): HighlightClip[] {
  if (!highlights || highlights.length === 0 || !blocks || blocks.length === 0) {
    return highlights;
  }
  return highlights.map((hl) => {
    const targetNorm = normalizeHighlightMatchText(hl.text || '');
    if (targetNorm.length < 6) return hl;

    let currentRangeText = '';
    for (const b of blocks) {
      for (const t of b.tokens) {
        if (!t.deleted && t.type === 'word' && t.sourceEndMs > hl.sourceStartMs - 100 && t.sourceStartMs < hl.sourceEndMs + 100) {
          currentRangeText += t.text;
        }
      }
    }
    const currentNorm = normalizeHighlightMatchText(currentRangeText);
    const probe = targetNorm.slice(0, Math.min(8, targetNorm.length));
    if (currentNorm.includes(probe)) {
      return hl; // 当前区间文本已匹配，无需修复
    }

    const matched = findSourceRangeByHighlightText(blocks, hl.text, hl.sourceStartMs);
    if (!matched) return hl;

    return {
      ...hl,
      sourceStartMs: matched.sourceStartMs,
      sourceEndMs: matched.sourceEndMs,
      durationSec: Math.max(0.1, Number(((matched.sourceEndMs - matched.sourceStartMs) / 1000).toFixed(2))),
    };
  });
}

export interface IntroBgmVoiceWindow {
  startSec: number;
  endSec: number;
}

export interface BgmVoiceWindowParams {
  coldOpenEnabled: boolean;
  coldClipWindows: Array<{ startSec: number; endSec: number }>;
  introVoiceoverEnabled: boolean;
  introVoiceoverStartSec: number;
  introVoiceoverDurationSec: number;
  prefixDurationSec: number;
  editedBodyDurationSec: number;
}

/**
 * 构建 BGM 避让人声时间窗列表：
 * - 片头金句逐段避让（金句之间的间隙允许 BGM 音量浮起）
 * - 固定片头口播整体避让
 * - 正式内容（正片）作为单一连续整体 `[prefixDurationSec, prefixDurationSec + editedBodyDurationSec]` 避让，
 *   内部哪怕存在静止/停顿也不会触发 BGM 音量抬升（不会被 ducking 填充）
 */
export function buildBgmVoiceWindows(params: BgmVoiceWindowParams): IntroBgmVoiceWindow[] {
  const wins: IntroBgmVoiceWindow[] = [];
  if (params.coldOpenEnabled && params.coldClipWindows.length > 0) {
    for (const w of params.coldClipWindows) {
      if (w.endSec > w.startSec) {
        wins.push({ startSec: w.startSec, endSec: w.endSec });
      }
    }
  }
  if (params.introVoiceoverEnabled && params.introVoiceoverDurationSec > 0) {
    wins.push({
      startSec: params.introVoiceoverStartSec,
      endSec: params.introVoiceoverStartSec + params.introVoiceoverDurationSec,
    });
  }
  if (params.editedBodyDurationSec > 0) {
    wins.push({
      startSec: params.prefixDurationSec,
      endSec: params.prefixDurationSec + params.editedBodyDurationSec,
    });
  }
  return wins;
}

/**
 * Computes the intro BGM ducking multiplier (between `duckRatio` and `1.0`) at `tSec`.
 * Ducks BEFORE each voice window begins over `fadeOutSec`, holds at `duckRatio` during the window,
 * and recovers AFTER the window ends over `fadeInSec`.
 */
export function computeIntroBgmDuckMultiplier(
  tSec: number,
  voiceWindows: IntroBgmVoiceWindow[],
  fadeInSec: number,
  fadeOutSec: number,
  duckRatio: number
): number {
  if (voiceWindows.length === 0) return 1.0;
  const safeFadeOut = Math.max(0.05, fadeOutSec);
  const safeFadeIn = Math.max(0.05, fadeInSec);
  const clampedDuck = Math.max(0, Math.min(1, duckRatio));
  let multiplier = 1.0;

  for (const w of voiceWindows) {
    if (w.endSec <= w.startSec) continue;
    let wMult = 1.0;
    if (tSec >= w.startSec && tSec <= w.endSec) {
      wMult = clampedDuck;
    } else if (tSec >= w.startSec - safeFadeOut && tSec < w.startSec) {
      const progress = (tSec - (w.startSec - safeFadeOut)) / safeFadeOut;
      wMult = 1.0 - progress * (1.0 - clampedDuck);
    } else if (tSec > w.endSec && tSec <= w.endSec + safeFadeIn) {
      const progress = (tSec - w.endSec) / safeFadeIn;
      wMult = clampedDuck + progress * (1.0 - clampedDuck);
    }
    if (wMult < multiplier) {
      multiplier = wMult;
    }
  }

  return multiplier;
}

/**
 * Inserts a synthetic silence/blank pause of `durationSec` at `playheadSec` on the edited timeline.
 * If `playheadSec` falls inside a kept word token, splits that token cleanly around the inserted silence.
 */
export function insertSilenceAtPlayhead(
  state: PodcastProjectState,
  playheadSec: number,
  durationSec: number
): PodcastProjectState {
  const safeDur = Number(Math.max(0.1, Math.min(60, durationSec)).toFixed(2));
  if (state.blocks.length === 0) return state;

  const timeline = getCachedEditedTimeline(state);
  const clampedPlayhead = Math.max(
    timeline.prefixDurationSec,
    Math.min(timeline.totalEditedDurationSec, playheadSec)
  );

  // 1. 查找游标所在的目标位置
  let targetBlockId: string | null = null;
  let targetTokenId: string | null = null;
  let splitInsideToken = false;
  let splitSourceMs = 0;

  for (const mt of timeline.mappedTokens) {
    if (mt.token.deleted) continue;
    if (
      mt.token.type === 'word' &&
      clampedPlayhead > mt.editedStartSec + 0.025 &&
      clampedPlayhead < mt.editedEndSec - 0.025
    ) {
      targetBlockId = mt.blockId;
      targetTokenId = mt.token.id;
      splitInsideToken = true;
      const offsetRatio =
        (clampedPlayhead - mt.editedStartSec) /
        Math.max(0.01, mt.editedEndSec - mt.editedStartSec);
      const tokSpanMs = Math.max(20, mt.token.sourceEndMs - mt.token.sourceStartMs);
      splitSourceMs = Math.round(mt.token.sourceStartMs + offsetRatio * tokSpanMs);
      break;
    }
    if (mt.editedStartSec >= clampedPlayhead - 0.02) {
      targetBlockId = mt.blockId;
      targetTokenId = mt.token.id;
      splitSourceMs = mt.token.sourceStartMs;
      break;
    }
  }

  const silenceTok: TranscriptToken = {
    id: `silence_ins_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: 'silence',
    text: `[空白 ${safeDur.toFixed(1)}s]`,
    sourceStartMs: splitSourceMs,
    sourceEndMs: splitSourceMs,
    durationSec: safeDur,
    origDurationSec: safeDur,
    insertedSilence: true,
  };

  if (!targetBlockId || !targetTokenId) {
    // 游标在末尾：追加到最后一个 block 的末尾
    const lastIdx = state.blocks.length - 1;
    const lastBlock = state.blocks[lastIdx];
    const lastTok = lastBlock.tokens[lastBlock.tokens.length - 1];
    const tailMs = lastTok ? lastTok.sourceEndMs : 0;
    const tailSilence: TranscriptToken = {
      ...silenceTok,
      sourceStartMs: tailMs,
      sourceEndMs: tailMs,
    };
    const nextBlocks = state.blocks.map((b, idx) =>
      idx === lastIdx ? { ...b, tokens: [...b.tokens, tailSilence] } : b
    );
    return { ...state, blocks: nextBlocks };
  }

  const nextBlocks = state.blocks.map((b) => {
    if (b.blockId !== targetBlockId) return b;
    const nextTokens: TranscriptToken[] = [];
    for (const tok of b.tokens) {
      if (tok.id !== targetTokenId) {
        nextTokens.push(tok);
        continue;
      }
      if (splitInsideToken) {
        const leftDur = Number(Math.max(0.02, (splitSourceMs - tok.sourceStartMs) / 1000).toFixed(3));
        const rightDur = Number(Math.max(0.02, (tok.sourceEndMs - splitSourceMs) / 1000).toFixed(3));
        nextTokens.push({
          ...tok,
          id: `${tok.id}_L`,
          sourceEndMs: splitSourceMs,
          durationSec: leftDur,
          origDurationSec: leftDur,
          subwordTrimmed: true,
        });
        nextTokens.push(silenceTok);
        nextTokens.push({
          ...tok,
          id: `${tok.id}_R`,
          sourceStartMs: splitSourceMs,
          durationSec: rightDur,
          origDurationSec: rightDur,
          subwordTrimmed: true,
        });
      } else {
        nextTokens.push(silenceTok);
        nextTokens.push(tok);
      }
    }
    return { ...b, tokens: nextTokens };
  });

  return { ...state, blocks: nextBlocks };
}

export type WaveformZoomShortcutAction = 'zoom_in' | 'zoom_out';

/**
 * 识别波形/片头/片尾编辑器的时间轴缩放快捷键（支持 +/=/-/ _ 及小键盘加减号，兼容中文输入法下的 e.code）。
 */
export function resolveWaveformZoomShortcutAction(e: {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}): WaveformZoomShortcutAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) {
    return null;
  }
  if (
    e.key === '=' ||
    e.key === '+' ||
    e.code === 'Equal' ||
    e.code === 'NumpadAdd'
  ) {
    return 'zoom_in';
  }
  if (
    e.key === '-' ||
    e.key === '_' ||
    e.code === 'Minus' ||
    e.code === 'NumpadSubtract'
  ) {
    return 'zoom_out';
  }
  return null;
}

/**
 * 判断切换工作区编辑模式时是否应自动暂停当前播放：
 * 仅「多轨音轨 ↔ 文稿阅读」共享同一正片时间轴时保持连续播放；
 * 离开或进入片头、片尾、录制、规划、发布等独立编辑模式时均自动暂停。
 */
export function shouldPausePlaybackOnLayoutChange(
  prevLayout: WorkspaceLayoutMode,
  nextLayout: WorkspaceLayoutMode
): boolean {
  if (prevLayout === nextLayout) return false;
  const sharedTimelinePair =
    (prevLayout === 'multitrack' && nextLayout === 'transcript') ||
    (prevLayout === 'transcript' && nextLayout === 'multitrack');
  return !sharedTimelinePair;
}

/**
 * 将金句的源码毫秒区间精确映射为当前编辑态时间轴上的起止秒数（含片头前缀偏移），
 * 以便点击左侧金句块时游标精准定位到金句开头并自动缩放聚焦波形。
 */
export function resolveHighlightEditedRangeSec(
  timeline: TimelineComputation,
  hl: Pick<HighlightClip, 'sourceStartMs' | 'sourceEndMs' | 'durationSec'>
): { startSec: number; endSec: number } {
  const totalSec = Math.max(0, timeline.totalEditedDurationSec || 0);
  if (totalSec > 0.01 && hl.sourceEndMs > hl.sourceStartMs) {
    const projected = projectSourceRangesMsToEditedRatios(
      timeline,
      [{ sourceStartMs: hl.sourceStartMs, sourceEndMs: hl.sourceEndMs }],
      totalSec
    );
    if (projected.length > 0) {
      const startSec = Number((projected[0].startRatio * totalSec).toFixed(3));
      const endSec = Number(
        Math.max(
          startSec + 0.05,
          projected[projected.length - 1].endRatio * totalSec
        ).toFixed(3)
      );
      return { startSec, endSec };
    }
  }

  const matched = timeline.mappedTokens.find(
    (m) => !m.token.deleted && m.token.sourceEndMs > hl.sourceStartMs
  );
  const rawFallbackStart = Math.max(
    timeline.prefixDurationSec || 0,
    (timeline.prefixDurationSec || 0) + hl.sourceStartMs / 1000
  );
  const startSec = matched
    ? matched.editedStartSec
    : Math.min(rawFallbackStart, Math.max(0, totalSec - 0.1));
  const fallbackDur = Math.max(
    0.05,
    hl.durationSec > 0 ? hl.durationSec : (hl.sourceEndMs - hl.sourceStartMs) / 1000
  );
  const endSec = Math.min(
    Math.max(startSec + 0.05, totalSec),
    startSec + fallbackDur
  );
  return {
    startSec: Number(startSec.toFixed(3)),
    endSec: Number(endSec.toFixed(3)),
  };
}
