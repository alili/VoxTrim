import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  computeEditingHeatmapStats,
  formatListeningDuration,
} from '../engine/editingHeatmap';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  ChevronDown,
  Clock,
  Cloud,
  Columns3,
  Copy,
  FastForward,
  FileText,
  Gauge,
  Headphones,
  Magnet,
  Maximize2,
  Minus,
  Music,
  PanelBottom,
  PanelTop,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rewind,
  RotateCcw,
  Rows3,
  Scissors,
  Search,
  ShieldAlert,
  Sparkles,
  Undo2,
  Volume2,
  VolumeX,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AUTO_CRUISE_DELAY_OPTIONS,
  AUTO_CRUISE_TARGET_RATE_OPTIONS,
  DEFAULT_AUTO_CRUISE_DELAY_SEC,
  DEFAULT_AUTO_CRUISE_TARGET_RATE,
} from '../engine/autoCruise';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard } from '../engine/tauriBridge';
import {
  AuxAudioSlot,
  BgmClipItem,
  BgmTrackAsset,
  DocumentProofreadAnnotation,
  HighlightClip,
  PodcastProjectState,
  WaveformSelectionMode,
} from '../types/podcast';
import {
  buildProofreadWaveformOverlays,
  resolveAnnotationMatchedTokenIds,
  resolveEffectiveAnnotationStatus,
} from '../engine/documentEditorHelpers';
import {
  computeEditedCoverageBands,
  computeTimelineCutIntervalSec,
  CUT_CATEGORY_META,
  CutCategory,
  CutPointItem,
  isPanoramaCutView,
  resolveCutMarkerRenderMode,
} from '../engine/cutAnalysisEngine';
import {
  getPlayheadSec,
  setActivePlaybackTarget,
  setPlayheadSec as setGlobalPlayheadSec,
  subscribePlayhead,
  useActiveBlockId,
  useActiveTokenId,
  usePlayheadSec,
} from '../engine/playheadStore';
import {
  buildParagraphHintSegments,
  buildVisibleWordTimelineAnnotations,
  coalesceChronologicalBlocks,
  computeAutoScrollViewStartRatio,
  computeBgmClipDurationSec,
  computeHorizontalDeckCardWidthPx,
  computeResizedSelectionRange,
  computeWaveformFocusViewport,
  buildBgmVoiceWindows,
  computeIntroBgmDuckMultiplier,
  computeWordGapSnapPointsSec,
  findParagraphHintAtSec,
  formatMmSs,
  hasBgmAssetAudio,
  hitTestSelectionEdge,
  isWordTimelineZoom,
  MappedTokenTimeline,
  resolveWaveformZoomShortcutAction,
  mergeCompactDeckTurnGroups,
  OverlapDecisionStatus,
  OverlapTimelineRegion,
  ParagraphHintSegment,
  PLAYHEAD_AUTO_SCROLL_ANCHOR,
  PlaybackSpan,
  projectSourceRangesMsToEditedRatios,
  resolveColdOpenClipWindows,
  resolveEffectiveBgmClips,
  resolveEffectiveHighlightGapSec,
  snapRangeToWordGaps,
  TimelineComputation,
  TimelineWordAnnotation,
  WORD_TIMELINE_MIN_ZOOM,
} from '../engine/timelineEngine';

export interface AnchoredZoomViewportInput {
  targetZoom: number;
  currentZoom: number;
  currentViewStartRatio: number;
  maxZoom: number;
  cursorAnchorRatio?: number | null;
  playheadRatio: number;
}

export interface AnchoredZoomViewportResult {
  zoom: number;
  viewStartRatio: number;
}

/**
 * 计算波形缩放后的新缩放倍数与视窗起点：
 * - 光标在工作区内（cursorAnchorRatio 为有效数字）时，保持光标在屏幕中的相对横坐标不变；
 * - 光标不在工作区内时，以播放游标 playheadRatio 为视窗中心进行缩放。
 */
export function computeAnchoredZoomViewport({
  targetZoom,
  currentZoom,
  currentViewStartRatio,
  maxZoom,
  cursorAnchorRatio,
  playheadRatio,
}: AnchoredZoomViewportInput): AnchoredZoomViewportResult {
  const safeMaxZoom = Math.max(1, maxZoom);
  const clampedZoom = Math.max(
    1,
    Math.min(safeMaxZoom, targetZoom < 10 ? Number(targetZoom.toFixed(2)) : Math.round(targetZoom))
  );
  if (clampedZoom <= 1.005) {
    return { zoom: 1, viewStartRatio: 0 };
  }

  const prevSpan = 1 / Math.max(1, currentZoom);
  const nextSpan = 1 / clampedZoom;
  const maxStart = Math.max(0, 1 - nextSpan);

  let nextStart: number;
  if (typeof cursorAnchorRatio === 'number' && Number.isFinite(cursorAnchorRatio)) {
    const anchor = Math.max(0, Math.min(1, cursorAnchorRatio));
    if (anchor >= currentViewStartRatio && anchor <= currentViewStartRatio + prevSpan) {
      const fracInView = (anchor - currentViewStartRatio) / prevSpan;
      nextStart = anchor - fracInView * nextSpan;
    } else {
      nextStart = anchor - nextSpan * 0.5;
    }
  } else {
    const safePlayhead = Number.isFinite(playheadRatio)
      ? Math.max(0, Math.min(1, playheadRatio))
      : 0;
    nextStart = safePlayhead - nextSpan * 0.5;
  }

  return {
    zoom: clampedZoom,
    viewStartRatio: Math.max(0, Math.min(maxStart, nextStart)),
  };
}
import {
  computeLegacyPeaksCalibration,
  computeSharedReferenceCeiling,
  computeTrackLinearGain,
  HiResWaveformEnvelope,
  loadTrackHiResEnvelope,
  sampleCalibratedWaveformPoint,
  SampledBipolarPoint,
  TrackAcousticCalibration,
} from '../engine/waveformEnvelopeLoader';
import { PLAYBACK_RATES } from './TopStudioBar';
import {
  audioPreview,
  resolveEditedPlayheadToSource,
  resolveUiPlaybackTarget,
  type AudioOutputDeviceOption,
} from '../engine/audioPreviewEngine';
import { computeHoverScrubRate, TimelineScrubSample } from '../engine/timelineScrubSpeed';

interface SpeakerDeckTurn {
  turnKey: string;
  blockIds: string[];
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  chapterTitle: string;
  coalescedAcrossCut: boolean;
  editedStartSec: number;
  editedEndSec: number;
  previewText: string;
  horizontalWidthPx: number;
  tokens: Array<{ mapped: MappedTokenTimeline; flatIndex: number }>;
  allWordTokenIds: string[];
  overlaps: OverlapTimelineRegion[];
}

interface WaveformEditorBarProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  playheadSec?: number;
  isPlaying: boolean;
  isMainStage?: boolean;
  selectedTokenIds?: Set<string>;
  activeBlockId?: string | null;
  activeTokenId?: string | null;
  canUndo?: boolean;
  rightPaneCollapsed?: boolean;
  onToggleRightPane?: () => void;
  speakerDeckPosition?: 'top' | 'bottom';
  onChangeSpeakerDeckPosition?: (pos: 'top' | 'bottom') => void;
  onSwitchToTranscriptView?: () => void;
  onTogglePlay: () => void;
  onStepPlayhead: (deltaSec: number) => void;
  onChangePlaybackRate: (rate: number) => void;
  onToggleAutoCruise?: () => void;
  onChangeAutoCruiseDelaySec?: (sec: number) => void;
  onChangeAutoCruiseTargetRate?: (rate: number) => void;
  onSeekToSec: (sec: number) => void;
  onHoverScrub?: (sec: number, rate: number) => void;
  onHoverScrubStop?: (keepPlayhead?: boolean) => void;
  onToggleProxyEditing?: () => void;
  onWaveformCutAction: (
    startSec: number,
    endSec: number,
    action: 'ripple_all' | 'mute_lane' | 'mute_other_lanes' | 'bleep_range' | 'add_highlight' | 'cancel_ducking',
    targetSpeakerId?: string
  ) => void;
  onToggleTrackSolo?: (trackId: string) => void;
  onToggleTrackMute?: (trackId: string) => void;
  onToggleBgmSolo?: () => void;
  onToggleBgmMute?: () => void;
  onImportBgm?: (slot: AuxAudioSlot) => void;
  onAddBgmClip?: () => void;
  onUpdateBgmAsset?: (slot: AuxAudioSlot, patch: Partial<BgmTrackAsset>) => void;
  onUpdateState?: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onOpenIntroEditor?: () => void;
  onInsertSilenceAtPlayhead?: (durationSec: number) => void;
  onNotify?: (message: string) => void;
  onRenameSpeakerTrack?: (trackId: string, newName?: string) => void;
  onSelectToken?: (tokenId: string, flatIndex: number, shiftKey: boolean, metaKey: boolean) => void;
  onSelectRange?: (startFlatIndex: number, endFlatIndex: number, additive: boolean) => void;
  focusRequest?: {
    startSec: number;
    endSec: number;
    speakerId?: string;
    anchorSec?: number;
    preserveHigherZoom?: boolean;
    seq: number;
  } | null;
  onClearSelection?: () => void;
  onRippleDeleteSelected?: () => void;
  onMuteTrackSelected?: () => void;
  onBleepSelected?: () => void;
  onAddSelectedToHighlight?: () => void;
  onUpdateHighlight?: (updated: HighlightClip) => void;
  onCancelDuckingSelected?: () => void;
  onShortenSilence?: (tokenId: string) => void;
  onDeleteTokenIds?: (tokenIds: string[]) => void;
  onMuteTokenIds?: (tokenIds: string[]) => void;
  onCleanFillers?: () => void;
  onApplyPreferenceSmartCut?: () => void;
  onCleanMouthClicks?: () => void;
  onUndo?: () => void;
  onRetranscribe?: () => void;
  onOpenAsrSettings?: () => void;
  onApplyManualCorrection?: (tokenId: string, newText: string, saveToGlossary: boolean) => void;
  onToggleOverlapMute?: (
    blockId: string,
    fallbackOv?: {
      speakerId: string;
      speakerName: string;
      text?: string;
      sourceStartMs: number;
      sourceEndMs: number;
    }
  ) => void;
  onToggleOverlapKeepFull?: (
    blockId: string,
    fallbackOv?: {
      speakerId: string;
      speakerName: string;
      text?: string;
      sourceStartMs: number;
      sourceEndMs: number;
    }
  ) => void;
  onSetWaveformSelectionMode?: (mode: WaveformSelectionMode) => void;
  onToggleCutPrerollEnabled?: () => void;
  onChangeCutPrerollSec?: (sec: number) => void;
  cutPoints?: CutPointItem[];
  cutOverviewActive?: boolean;
  cutCategoryFilter?: CutCategory | 'all';
  inspectedCutId?: string | null;
  onInspectCutPoint?: (cut: CutPointItem, anchorPos?: { x: number; y: number }) => void;
  onUndoCut?: (cut: CutPointItem) => void;
  onAuditionCut?: (cut: CutPointItem) => void;
  onOpenCutReportModal?: (tab?: 'cuts' | 'report' | 'profile') => void;
  onConfirmProofreadDelete?: (annotation: DocumentProofreadAnnotation) => void;
  onConfirmProofreadHighlight?: (annotation: DocumentProofreadAnnotation) => void;
  onDismissProofreadAnnotation?: (annotationId: string) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function lightenHex(hex: string, amount = 42): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  const r = Math.min(255, ((num >> 16) & 255) + amount);
  const g = Math.min(255, ((num >> 8) & 255) + amount);
  const b = Math.min(255, (num & 255) + amount);
  return `rgb(${r}, ${g}, ${b})`;
}

function mergeRanges(ranges: Array<[number, number]>, maxGap = 0.015): Array<[number, number]> {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1] + maxGap) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

function chooseTickSteps(visibleSec: number): {
  major: number;
  minor: number;
  decimals: 0 | 1 | 2;
} {
  if (visibleSec <= 1.2) return { major: 0.2, minor: 0.05, decimals: 2 };
  if (visibleSec <= 2.8) return { major: 0.5, minor: 0.1, decimals: 1 };
  if (visibleSec <= 6.5) return { major: 1, minor: 0.2, decimals: 1 };
  if (visibleSec <= 18) return { major: 2, minor: 0.5, decimals: 1 };
  if (visibleSec <= 38) return { major: 5, minor: 1, decimals: 0 };
  if (visibleSec <= 85) return { major: 10, minor: 2, decimals: 0 };
  if (visibleSec <= 180) return { major: 15, minor: 5, decimals: 0 };
  if (visibleSec <= 420) return { major: 30, minor: 5, decimals: 0 };
  if (visibleSec <= 900) return { major: 60, minor: 15, decimals: 0 };
  return { major: 120, minor: 30, decimals: 0 };
}

function formatPrecisionSec(sec: number, decimals: 0 | 1 | 2): string {
  const safe = Math.max(0, sec);
  if (decimals === 0) return formatMmSs(Math.round(safe));
  const whole = Math.floor(safe + 1e-6);
  const mm = String(Math.floor(whole / 60)).padStart(2, '0');
  const ss = String(whole % 60).padStart(2, '0');
  if (decimals === 1) {
    const tenths = Math.min(9, Math.floor(((safe - whole) + 1e-6) * 10));
    return `${mm}:${ss}.${tenths}`;
  }
  const hundredths = String(Math.min(99, Math.round((safe - whole) * 100))).padStart(2, '0');
  return `${mm}:${ss}.${hundredths}`;
}

const MIN_VISIBLE_SEC = 0.25;

function zoomToSliderVal(z: number, maxZ: number): number {
  if (maxZ <= 1) return 0;
  const clamped = Math.max(1, Math.min(maxZ, z));
  return Math.round((Math.log(clamped) / Math.log(maxZ)) * 1000);
}

function sliderValToZoom(val: number, maxZ: number): number {
  if (maxZ <= 1) return 1;
  const norm = Math.max(0, Math.min(1, val / 1000));
  const raw = Math.pow(maxZ, norm);
  return raw < 10 ? Number(raw.toFixed(1)) : Math.round(raw);
}

/**
 * Maps an edited timeline timestamp `tSec` back to the exact normalized `[0..1]` position
 * in the source audio file (`srcMs / trackDurationMs`) via O(log N) binary search, so zooming
 * to 100x–2000x renders true source audio transients aligned with every cut & Cold Open!
 */
function resolveEditedSecToSourceRatio(
  tSec: number,
  coldOpenEnabled: boolean,
  coldOpenDurationSec: number,
  introVoiceoverDurationSec: number,
  highlights: HighlightClip[],
  playbackSpans: PlaybackSpan[],
  mappedTokens: MappedTokenTimeline[],
  trackDurationMs: number,
  trackOffsetMs: number,
  gapSec: number = 0.65,
  introVoiceoverStartSec?: number
): number | null {
  if (trackDurationMs <= 0) return null;

  if (coldOpenEnabled && coldOpenDurationSec > 0 && tSec < coldOpenDurationSec) {
    const clipWindows = resolveColdOpenClipWindows(highlights, gapSec);
    for (const { highlight: hl, startSec, endSec } of clipWindows) {
      if (tSec >= startSec && tSec <= endSec) {
        const srcMs = hl.sourceStartMs + (tSec - startSec) * 1000 - trackOffsetMs;
        if (srcMs < 0 || srcMs > trackDurationMs) return null;
        return Math.max(0, Math.min(0.999999, srcMs / trackDurationMs));
      }
    }
    return null;
  }

  const voStart = introVoiceoverStartSec ?? coldOpenDurationSec;
  if (
    introVoiceoverDurationSec > 0 &&
    tSec >= voStart &&
    tSec < voStart + introVoiceoverDurationSec
  ) {
    return null;
  }

  // Primary: O(log N) lookup in continuous PlaybackSpans (covers all kept words AND natural uncut breaths 1:1!)
  if (playbackSpans.length > 0) {
    let lo = 0;
    let hi = playbackSpans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const sp = playbackSpans[mid];
      if (tSec < sp.editedStartSec - 0.001) {
        hi = mid - 1;
      } else if (tSec > sp.editedEndSec + 0.001) {
        lo = mid + 1;
      } else {
        const clampedT = Math.max(sp.editedStartSec, Math.min(sp.editedEndSec, tSec));
        const srcMs = (sp.sourceStartSec + (clampedT - sp.editedStartSec)) * 1000 - trackOffsetMs;
        if (srcMs < 0 || srcMs > trackDurationMs) return null;
        return Math.max(0, Math.min(0.999999, srcMs / trackDurationMs));
      }
    }
  }

  // Fallback: mappedTokens lookup
  let lo = 0;
  let hi = mappedTokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = mappedTokens[mid];
    if (tSec < item.editedStartSec) {
      hi = mid - 1;
    } else if (tSec > item.editedEndSec) {
      lo = mid + 1;
    } else {
      let k = mid;
      while (k > 0 && mappedTokens[k - 1].editedEndSec >= tSec) {
        k--;
      }
      for (; k < mappedTokens.length && mappedTokens[k].editedStartSec <= tSec; k++) {
        const m = mappedTokens[k];
        if (m.token.deleted) continue;
        if (tSec >= m.editedStartSec && tSec <= m.editedEndSec) {
          const srcMs =
            m.effectiveSourceStartSec * 1000 + (tSec - m.editedStartSec) * 1000 - trackOffsetMs;
          if (srcMs < 0 || srcMs > trackDurationMs) return null;
          return Math.max(0, Math.min(0.999999, srcMs / trackDurationMs));
        }
      }
      break;
    }
  }
  return null;
}

interface CutSeamZone {
  ratio: number;
  editedSec: number;
  prevSourceEndSec: number;
  currSourceStartSec: number;
}

const CUT_SEAM_HALF_SEC = 0.022;

/**
 * Samples calibrated bipolar Peak + RMS amplitude around an edited cut seam using symmetric
 * +/-22ms equal-power crossfade weighting between outgoing source tail and incoming source head.
 */
function sampleSeamBlendedWaveform(
  hiRes: HiResWaveformEnvelope | undefined,
  legacyPeaks: number[],
  seam: CutSeamZone,
  editedSec: number,
  trackDurMs: number,
  trackOffsetMs: number,
  halfSourceWindowRatio: number,
  gainLinear: number,
  calibration: TrackAcousticCalibration,
  sharedRefCeiling: number
): SampledBipolarPoint {
  const deltaSec = editedSec - seam.editedSec;
  const outSourceRatio = Math.max(
    0,
    Math.min(1, ((seam.prevSourceEndSec + deltaSec) * 1000 - trackOffsetMs) / trackDurMs)
  );
  const inSourceRatio = Math.max(
    0,
    Math.min(1, ((seam.currSourceStartSec + deltaSec) * 1000 - trackOffsetMs) / trackDurMs)
  );
  const outPt = sampleCalibratedWaveformPoint(
    hiRes,
    legacyPeaks,
    outSourceRatio,
    halfSourceWindowRatio,
    gainLinear,
    calibration,
    sharedRefCeiling
  );
  const inPt = sampleCalibratedWaveformPoint(
    hiRes,
    legacyPeaks,
    inSourceRatio,
    halfSourceWindowRatio,
    gainLinear,
    calibration,
    sharedRefCeiling
  );
  const t = Math.max(0, Math.min(1, (deltaSec + CUT_SEAM_HALF_SEC) / (2 * CUT_SEAM_HALF_SEC)));
  const theta = t * (Math.PI / 2);
  const wOut = Math.cos(theta);
  const wIn = Math.sin(theta);
  const rms = Math.hypot(outPt.rms * wOut, inPt.rms * wIn);
  const posPeak = Math.max(outPt.posPeak * wOut, inPt.posPeak * wIn, rms);
  const negPeak = Math.max(outPt.negPeak * wOut, inPt.negPeak * wIn, rms);
  const rawPeak = Math.max(outPt.rawPeak * wOut, inPt.rawPeak * wIn);
  return { posPeak, negPeak, rms, rawPeak };
}

/**
 * Fallback procedural envelope ONLY for synthetic unit-test fixtures that have no real audio peaks.
 */
function computeFallbackSynthEnvelope(
  normR: number,
  totalSec: number,
  seedIdx: number,
  boostFactor: number
): number {
  const tSec = normR * totalSec;
  const sylA = Math.abs(Math.sin(tSec * 13.8 + seedIdx * 1.9));
  const sylB = Math.abs(Math.cos(tSec * 6.4 + seedIdx * 1.1));
  const phrase = 0.66 + 0.34 * Math.sin(tSec * 1.85 + seedIdx * 2.4);
  const plosive = Math.pow(Math.abs(Math.sin(tSec * 29.5 + seedIdx * 3.3)), 4);
  const microDip = Math.abs(Math.sin(tSec * 3.1 + seedIdx * 0.8)) < 0.11 ? 0.34 : 1.0;
  return Math.min(
    0.95,
    Math.max(0.14, (0.22 + (sylA * 0.46 + sylB * 0.24 + plosive * 0.32) * phrase) * microDip * boostFactor)
  );
}

function computeFloorNoise(normR: number, totalSec: number, seedIdx: number): number {
  const tSec = normR * totalSec;
  return 0.025 + 0.035 * Math.abs(Math.sin(tSec * 17.3 + seedIdx * 2.7) * Math.cos(tSec * 9.1));
}

const DEFAULT_DOCK_HEIGHT = 148;
const DEFAULT_DECK_HEIGHT = 172; // 发言块文本区默认高度，可舒适完整展示 5 行文本
const MIN_DOCK_HEIGHT = 104;
const EMPTY_TOKEN_ID_SET = new Set<string>();

function getMaxDockHeight(): number {
  if (typeof window === 'undefined') return 560;
  return Math.max(200, Math.min(Math.floor(window.innerHeight * 0.68), window.innerHeight - 220));
}

function findTurnIndexAtSec(
  turns: SpeakerDeckTurn[],
  tSec: number,
  padSec: number,
  monotonic: boolean
): number {
  if (turns.length === 0) return -1;
  if (!monotonic) {
    return turns.findIndex(
      (t) => tSec >= t.editedStartSec - padSec && tSec <= t.editedEndSec + padSec
    );
  }
  let lo = 0;
  let hi = turns.length - 1;
  let firstCand = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (turns[mid].editedEndSec >= tSec - padSec) {
      firstCand = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (firstCand < 0) return -1;
  const t = turns[firstCand];
  return tSec >= t.editedStartSec - padSec && tSec <= t.editedEndSec + padSec ? firstCand : -1;
}

function findTurnIndexIntersecting(
  turns: SpeakerDeckTurn[],
  startSec: number,
  endSec: number,
  monotonic: boolean
): number {
  if (turns.length === 0) return -1;
  if (!monotonic) {
    return turns.findIndex((t) => t.editedEndSec > startSec && t.editedStartSec < endSec);
  }
  let lo = 0;
  let hi = turns.length - 1;
  let firstCand = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (turns[mid].editedEndSec > startSec) {
      firstCand = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (firstCand < 0) return -1;
  return turns[firstCand].editedStartSec < endSec ? firstCand : -1;
}

function findNearestTurnIndex(
  turns: SpeakerDeckTurn[],
  tSec: number,
  monotonic: boolean
): number {
  if (turns.length === 0) return -1;
  if (!monotonic) {
    let nearestIdx = 0;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      const dist =
        tSec < t.editedStartSec
          ? t.editedStartSec - tSec
          : tSec > t.editedEndSec
          ? tSec - t.editedEndSec
          : 0;
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = i;
      }
    }
    return nearestIdx;
  }
  let lo = 0;
  let hi = turns.length - 1;
  let cand = turns.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (turns[mid].editedEndSec >= tSec) {
      cand = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const candidates = cand > 0 ? [cand - 1, cand] : [cand];
  let nearestIdx = candidates[0];
  let nearestDist = Number.POSITIVE_INFINITY;
  for (const i of candidates) {
    const t = turns[i];
    const dist =
      tSec < t.editedStartSec
        ? t.editedStartSec - tSec
        : tSec > t.editedEndSec
        ? tSec - t.editedEndSec
        : 0;
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestIdx = i;
    }
  }
  return nearestIdx;
}

interface DeckOverlapFallback {
  speakerId: string;
  speakerName: string;
  text?: string;
  sourceStartMs: number;
  sourceEndMs: number;
}

interface DeckTurnCallbacks {
  registerTurnRef: (turnKey: string, el: HTMLDivElement | null) => void;
  onHoverTurn: (idx: number | null) => void;
  onSeekTurn: (turn: SpeakerDeckTurn) => void;
  onFocusTurnWaveform: (turn: SpeakerDeckTurn) => void;
  onTokenMouseDown: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: SpeakerDeckTurn,
    flatIndex: number,
    editedStartSec: number
  ) => void;
  onTokenMouseEnter: (flatIndex: number) => void;
  onTokenClick: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: SpeakerDeckTurn,
    tokenId: string,
    flatIndex: number,
    editedStartSec: number
  ) => void;
  onTokenBleepClick: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: SpeakerDeckTurn,
    tokenId: string,
    flatIndex: number,
    editedStartSec: number
  ) => void;
  onStartEditHint: (tokenId: string, text: string) => void;
  onDraftHintChange: (text: string) => void;
  onCommitHint: (tokenId: string) => void;
  onCancelHint: () => void;
  onToggleSaveToGlossary: (checked: boolean) => void;
  onShortenSilence: (tokenId: string) => void;
  onDeleteTurn: (tokenIds: string[]) => void;
  onMuteTurn: (tokenIds: string[]) => void;
  onToggleOverlapMute: (blockId: string, fallbackOv: DeckOverlapFallback) => void;
  onToggleOverlapKeepFull: (blockId: string, fallbackOv: DeckOverlapFallback) => void;
  onSelectOverlapRange: (startSec: number, endSec: number) => void;
  onCutOverlapRange: (startSec: number, endSec: number) => void;
}

const PlayheadTimeText: React.FC<{
  bodyOffsetSec: number;
  className?: string;
}> = React.memo(({ bodyOffsetSec, className }) => {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const update = () => {
      if (!spanRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      spanRef.current.textContent = `${formatMmSs(effSec)}.${Math.floor((effSec % 1) * 10)}`;
    };
    update();
    return subscribePlayhead(update);
  }, [bodyOffsetSec]);
  const initEff = Math.max(0, getPlayheadSec() - bodyOffsetSec);
  return (
    <span ref={spanRef} className={className}>
      {formatMmSs(initEff)}.{Math.floor((initEff % 1) * 10)}
    </span>
  );
});

const TopParagraphHintBand: React.FC<{
  segments: ParagraphHintSegment[];
  bodyOffsetSec: number;
  hoverSecListenersRef: React.MutableRefObject<Set<(sec: number | null) => void>>;
}> = React.memo(({ segments, bodyOffsetSec, hoverSecListenersRef }) => {
  const hoverSecRef = useRef<number | null>(null);
  const [hintState, setHintState] = useState<{
    segment: ParagraphHintSegment | null;
    isHover: boolean;
  }>(() => {
    const init = findParagraphHintAtSec(segments, getPlayheadSec());
    return { segment: init?.segment ?? null, isHover: false };
  });

  useEffect(() => {
    const syncHint = () => {
      const isHover = hoverSecRef.current !== null;
      const targetSec = hoverSecRef.current ?? getPlayheadSec();
      const matched = findParagraphHintAtSec(segments, targetSec);
      const nextSeg = matched?.segment ?? null;
      setHintState((prev) => {
        if (prev.segment?.id === nextSeg?.id && prev.segment?.text === nextSeg?.text && prev.isHover === isHover) {
          return prev;
        }
        return { segment: nextSeg, isHover };
      });
    };

    syncHint();
    const unsubPlayhead = subscribePlayhead(syncHint);
    const onHoverSec = (sec: number | null) => {
      hoverSecRef.current = sec;
      syncHint();
    };
    const listeners = hoverSecListenersRef.current;
    listeners.add(onHoverSec);

    return () => {
      unsubPlayhead();
      listeners.delete(onHoverSec);
    };
  }, [segments, hoverSecListenersRef]);

  const seg = hintState.segment;

  return (
    <div
      style={{ top: '14px', height: '30px' }}
      className="absolute left-0 right-0 z-10 pointer-events-none bg-[#0c0c11]/95 border-t border-b border-white/[0.08] px-2.5 flex items-center gap-2 overflow-hidden"
    >
      {seg ? (
        <>
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: seg.speakerColor }}
          />
          <span className="text-xs font-semibold text-zinc-300 shrink-0">
            {seg.speakerName}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-zinc-400 shrink-0">
            {formatMmSs(Math.max(0, seg.startSec - bodyOffsetSec))}–
            {formatMmSs(Math.max(0, seg.endSec - bodyOffsetSec))}
          </span>
          {hintState.isHover && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/25 text-[10px] text-sky-300 shrink-0 leading-none">
              悬停
            </span>
          )}
          <span className="text-sm text-zinc-100 truncate min-w-0 flex-1">
            {seg.text}
          </span>
        </>
      ) : (
        <span className="text-xs text-zinc-400 truncate">
          静音 / 空白片段（移动鼠标或播放以查看整段文字提示）
        </span>
      )}
    </div>
  );
});

const ScrubberProgressFill: React.FC<{
  totalSec: number;
  bodyOffsetSec: number;
}> = React.memo(({ totalSec, bodyOffsetSec }) => {
  const divRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const update = () => {
      if (!divRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      const pct = totalSec > 0.01 ? Math.max(0, Math.min(100, (effSec / totalSec) * 100)) : 0;
      divRef.current.style.width = `${pct}%`;
    };
    update();
    return subscribePlayhead(update);
  }, [totalSec, bodyOffsetSec]);
  return (
    <div
      ref={divRef}
      style={{ width: '0%' }}
      className="absolute inset-y-0 left-0 bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-400 rounded-full"
    />
  );
});

const ScrubberThumb: React.FC<{
  totalSec: number;
  bodyOffsetSec: number;
  scrubbing: boolean;
}> = React.memo(({ totalSec, bodyOffsetSec, scrubbing }) => {
  const divRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const update = () => {
      if (!divRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      const pct = totalSec > 0.01 ? Math.max(0, Math.min(100, (effSec / totalSec) * 100)) : 0;
      divRef.current.style.left = `${pct}%`;
    };
    update();
    return subscribePlayhead(update);
  }, [totalSec, bodyOffsetSec]);
  return (
    <div
      ref={divRef}
      style={{ left: '0%' }}
      className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white border-2 border-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.85)] pointer-events-none transition-transform ${
        scrubbing ? 'w-3.5 h-3.5 scale-110' : 'w-3 h-3 group-hover:scale-110'
      }`}
    />
  );
});

const ScrubberPercentText: React.FC<{
  totalSec: number;
  bodyOffsetSec: number;
}> = React.memo(({ totalSec, bodyOffsetSec }) => {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const update = () => {
      if (!spanRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      const pct = totalSec > 0.01 ? Math.max(0, Math.min(100, (effSec / totalSec) * 100)) : 0;
      spanRef.current.textContent = `${Math.round(pct)}%`;
    };
    update();
    return subscribePlayhead(update);
  }, [totalSec, bodyOffsetSec]);
  return <span ref={spanRef} className="ml-1 text-zinc-500">0%</span>;
});

const TurnCardProgressBar: React.FC<{
  editedStartSec: number;
  editedEndSec: number;
  bodyOffsetSec: number;
}> = React.memo(({ editedStartSec, editedEndSec, bodyOffsetSec }) => {
  const divRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const update = () => {
      if (!divRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      const span = Math.max(0.05, editedEndSec - editedStartSec);
      const ratio = Math.min(1, Math.max(0, (effSec - editedStartSec) / span));
      divRef.current.style.width = `${(ratio * 100).toFixed(1)}%`;
    };
    update();
    return subscribePlayhead(update);
  }, [editedStartSec, editedEndSec, bodyOffsetSec]);
  return (
    <div
      ref={divRef}
      className="pointer-events-none absolute top-0 left-0 h-[2.5px] bg-gradient-to-r from-emerald-400 via-sky-400 to-blue-400"
      style={{ width: '0%' }}
    />
  );
});

interface DeckTokenProofreadMeta {
  kind: DocumentProofreadAnnotation['kind'];
  markColor: DocumentProofreadAnnotation['markColor'];
  markStyle: DocumentProofreadAnnotation['markStyle'];
  authorName: string;
  note?: string;
}

const EMPTY_DECK_PROOFREAD_MAP = new Map<string, DeckTokenProofreadMeta>();

interface DeckTurnCardProps {
  turn: SpeakerDeckTurn;
  idx: number;
  relOffset: number | null;
  actionsAlwaysVisible: boolean;
  isRangeHit: boolean;
  showChapter: boolean;
  deckFlowMode: 'horizontal' | 'vertical';
  bodyOffsetSec: number;
  activeTokenIdInTurn: string | null;
  selectedTokenIdsInTurn: Set<string>;
  proofreadMapInTurn: Map<string, DeckTokenProofreadMeta>;
  waveRangeStartSec: number | null;
  waveRangeEndSec: number | null;
  editingTokenIdInTurn: string | null;
  draftHintTextInTurn: string;
  saveHintToGlossaryInTurn: boolean;
  renderInteractiveTokens: boolean;
  canDelete: boolean;
  canMute: boolean;
  canEditHint: boolean;
  canToggleOverlapMute: boolean;
  canToggleOverlapKeepFull: boolean;
  callbacks: DeckTurnCallbacks;
}

const DeckTurnCard: React.FC<DeckTurnCardProps> = React.memo(
  ({
    turn,
    idx,
    relOffset,
    actionsAlwaysVisible: _actionsAlwaysVisible,
    isRangeHit,
    showChapter,
    deckFlowMode,
    bodyOffsetSec,
    activeTokenIdInTurn,
    selectedTokenIdsInTurn,
    proofreadMapInTurn,
    waveRangeStartSec,
    waveRangeEndSec,
    editingTokenIdInTurn,
    draftHintTextInTurn,
    saveHintToGlossaryInTurn,
    renderInteractiveTokens,
    canDelete: _canDelete,
    canMute: _canMute,
    canEditHint,
    canToggleOverlapMute,
    canToggleOverlapKeepFull,
    callbacks,
  }) => {
    const isCurrent = relOffset === 0;
    const isNeighbor = relOffset !== null && relOffset !== 0;
    const isHorizontal = deckFlowMode === 'horizontal';
    const isNarrowHorizontal = isHorizontal && turn.horizontalWidthPx < 210;

    const cardRef = useCallback(
      (el: HTMLDivElement | null) => {
        callbacks.registerTurnRef(turn.turnKey, el);
      },
      [callbacks, turn.turnKey]
    );

    const cardStyle: React.CSSProperties | undefined = isHorizontal
      ? !isCurrent && !isNeighbor
        ? {
            width: `${turn.horizontalWidthPx}px`,
            contentVisibility: 'auto',
            containIntrinsicSize: `${turn.horizontalWidthPx}px 158px`,
            contain: 'layout style',
          }
        : { width: `${turn.horizontalWidthPx}px` }
      : !isCurrent && !isNeighbor
      ? { contentVisibility: 'auto', containIntrinsicSize: '0 104px', contain: 'layout style' }
      : undefined;

    return (
      <div
        ref={cardRef}
        style={cardStyle}
        onMouseEnter={() => callbacks.onHoverTurn(idx)}
        onMouseLeave={() => callbacks.onHoverTurn(null)}
        onClick={(e) => {
          if (
            (e.target as HTMLElement | null)?.closest(
              'button, input, label, select, a, [data-deck-token="1"]'
            )
          ) {
            return;
          }
          callbacks.onSeekTurn(turn);
        }}
        className={`group/turn rounded-lg border cursor-pointer transition-all relative overflow-hidden ${
          isHorizontal ? 'shrink-0 h-full flex flex-col px-2 py-1.5' : 'px-3 py-2'
        } ${
          isCurrent
            ? 'border-emerald-500/75 bg-emerald-950/30 ring-1 ring-emerald-400/35 shadow-sm'
            : isNeighbor
            ? 'border-zinc-700/85 bg-zinc-900/90 opacity-95'
            : 'border-zinc-800/70 bg-zinc-900/55 opacity-80 hover:opacity-100'
        }`}
      >
        {isCurrent && (
          <TurnCardProgressBar
            editedStartSec={turn.editedStartSec}
            editedEndSec={turn.editedEndSec}
            bodyOffsetSec={bodyOffsetSec}
          />
        )}
        <div
          className={`shrink-0 flex items-center justify-between gap-1 border-b border-zinc-800/60 ${
            isHorizontal ? 'pb-1 mb-1' : 'gap-1.5 pb-1.5 mb-1.5'
          }`}
        >
          <div className="flex items-center gap-1 min-w-0 overflow-hidden whitespace-nowrap">
            <span
              className="w-1.5 h-3.5 rounded-full shrink-0"
              style={{ backgroundColor: turn.speakerColor }}
            />
            <button
              type="button"
              onClick={() => callbacks.onSeekTurn(turn)}
              title="单击将播放游标跳转至此段开头（不改变波形缩放）"
              className={`text-xs font-semibold text-zinc-100 hover:text-blue-300 cursor-pointer truncate ${
                isNarrowHorizontal ? 'max-w-[74px]' : 'max-w-[96px]'
              }`}
            >
              {turn.speakerName}
            </button>
            <button
              type="button"
              onClick={() => callbacks.onSeekTurn(turn)}
              title={`起止 ${formatMmSs(turn.editedStartSec)}–${formatMmSs(turn.editedEndSec)}（单击跳转至此段开头，不缩放波形）`}
              className="text-[11px] font-mono tabular-nums text-zinc-400 hover:text-zinc-200 cursor-pointer shrink-0"
            >
              {isNarrowHorizontal
                ? formatMmSs(turn.editedStartSec)
                : `${formatMmSs(turn.editedStartSec)}–${formatMmSs(turn.editedEndSec)}`}
            </button>
            {isCurrent && (
              <span
                className={`px-1 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${
                  isRangeHit
                    ? 'bg-rose-500/20 border-rose-400/60 text-rose-200'
                    : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                }`}
              >
                {isRangeHit ? '✂️选区' : '🎯当前'}
              </span>
            )}
            {!isNarrowHorizontal && isNeighbor && relOffset !== null && (
              <span className="px-1 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px] font-mono shrink-0">
                {isHorizontal
                  ? relOffset < 0
                    ? `◀ -${-relOffset}`
                    : `+${relOffset} ▶`
                  : relOffset < 0
                  ? `上文 -${-relOffset}`
                  : `下文 +${relOffset}`}
              </span>
            )}
            {!isNarrowHorizontal && showChapter && (
              <span className="px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/25 text-blue-300 text-[10px] truncate max-w-[96px]">
                {turn.chapterTitle}
              </span>
            )}
            {turn.coalescedAcrossCut && !isNarrowHorizontal && (
              <span className="px-1 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px] shrink-0">
                已缝合
              </span>
            )}
          </div>
        </div>

        <div
          data-token-stream="1"
          className={`block tracking-[0.01em] break-words whitespace-normal select-none ${
            isHorizontal
              ? 'flex-1 min-h-0 overflow-y-auto pr-0.5 text-[13.5px] leading-[1.68]'
              : 'text-[14.5px] leading-[1.85]'
          }`}
        >
          {!renderInteractiveTokens ? (
            <span className="text-zinc-400/90">{turn.previewText}</span>
          ) : (
            (() => {
              let prevEndedAsciiAlnum = false;
              return turn.tokens.map(({ mapped: m, flatIndex }) => {
                const isActive =
                  activeTokenIdInTurn !== null && activeTokenIdInTurn === m.token.id;
                const isSelected = selectedTokenIdsInTurn.has(m.token.id);
                const isWaveRangeToken =
                  waveRangeStartSec !== null &&
                  waveRangeEndSec !== null &&
                  m.editedEndSec > waveRangeStartSec + 0.01 &&
                  m.editedStartSec < waveRangeEndSec - 0.01;
                const isEditing = editingTokenIdInTurn === m.token.id;

                if (isEditing) {
                  prevEndedAsciiAlnum = false;
                  return (
                    <span
                      key={m.token.id}
                      data-deck-token="1"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 bg-zinc-950 border border-blue-500 rounded px-1 py-0.5 mx-0.5 align-baseline"
                    >
                      <input
                        type="text"
                        value={draftHintTextInTurn}
                        onChange={(e) => callbacks.onDraftHintChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            callbacks.onCommitHint(m.token.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            callbacks.onCancelHint();
                          }
                        }}
                        onBlur={() => callbacks.onCommitHint(m.token.id)}
                        autoFocus
                        className="w-28 bg-transparent text-zinc-100 text-[14px] focus:outline-none"
                      />
                      <label className="text-[10px] text-zinc-400 flex items-center gap-0.5">
                        <input
                          type="checkbox"
                          checked={saveHintToGlossaryInTurn}
                          onChange={(e) => callbacks.onToggleSaveToGlossary(e.target.checked)}
                        />
                        词库
                      </label>
                    </span>
                  );
                }

                if (m.token.type === 'silence') {
                  prevEndedAsciiAlnum = false;
                  const isCleanedPause = Boolean(
                    m.token.mouthClickCleaned && m.token.trackMuted
                  );
                  return (
                    <span
                      key={m.token.id}
                      data-deck-token="1"
                      data-active-token={isActive ? '1' : undefined}
                      onMouseDown={(e) =>
                        callbacks.onTokenMouseDown(e, turn, flatIndex, m.editedStartSec)
                      }
                      onMouseEnter={() => callbacks.onTokenMouseEnter(flatIndex)}
                      onClick={(e) =>
                        callbacks.onTokenClick(e, turn, m.token.id, flatIndex, m.editedStartSec)
                      }
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        callbacks.onShortenSilence(m.token.id);
                      }}
                      title="单击跳转游标定位停顿（不缩放） · 双击压缩气口至 0.45s"
                      data-token-flat-idx={flatIndex}
                      className={`inline-block py-0 rounded leading-5 align-baseline cursor-pointer select-none ${
                        isHorizontal ? 'px-1 mx-0.5 text-[10.5px]' : 'px-1.5 mx-1 text-[11px]'
                      } ${
                        isWaveRangeToken
                          ? 'bg-rose-500/85 text-white font-semibold ring-1 ring-rose-300/85 shadow-xs'
                          : isSelected
                          ? 'bg-blue-500 text-white font-semibold ring-1 ring-sky-300/85 shadow-xs'
                          : isActive
                          ? 'bg-amber-400 text-zinc-950 font-bold ring-1 ring-amber-200 shadow-[0_0_8px_rgba(251,191,36,0.55)]'
                          : isCleanedPause
                          ? 'bg-teal-500/15 text-teal-300 hover:bg-teal-500/25'
                          : 'bg-zinc-800/80 text-zinc-400 hover:bg-zinc-700'
                      }`}
                    >
                      {isCleanedPause
                        ? `💧${m.token.durationSec.toFixed(1)}s`
                        : `⏸${m.token.durationSec.toFixed(1)}s`}
                    </span>
                  );
                }

                if (m.token.bleeped) {
                  prevEndedAsciiAlnum = false;
                  return (
                    <span
                      key={m.token.id}
                      data-deck-token="1"
                      data-active-token={isActive ? '1' : undefined}
                      onClick={(e) =>
                        callbacks.onTokenBleepClick(
                          e,
                          turn,
                          m.token.id,
                          flatIndex,
                          m.editedStartSec
                        )
                      }
                      className={`inline-block py-0 rounded leading-5 align-baseline cursor-pointer select-none ${
                        isHorizontal ? 'px-1 mx-0.5 text-[10.5px]' : 'px-1.5 mx-1 text-[11px]'
                      } ${
                        isSelected
                          ? 'bg-blue-500 text-white font-semibold ring-1 ring-sky-300/85 shadow-xs'
                          : isActive
                          ? 'bg-amber-400 text-zinc-950 font-bold ring-1 ring-amber-200 shadow-[0_0_8px_rgba(251,191,36,0.55)]'
                          : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      🚨消音
                    </span>
                  );
                }

                const needsAsciiSpace =
                  prevEndedAsciiAlnum && /^[A-Za-z0-9]/.test(m.token.text);
                prevEndedAsciiAlnum = /[A-Za-z0-9]$/.test(m.token.text);

                const prMeta = proofreadMapInTurn.get(m.token.id);
                const prClass = prMeta
                  ? prMeta.kind === 'suggest_delete'
                    ? 'bg-rose-500/20 text-rose-100 line-through decoration-rose-400/90 decoration-dashed rounded-[3px]'
                    : prMeta.kind === 'suggest_highlight'
                      ? 'bg-amber-400/15 underline decoration-amber-400/85 decoration-dashed decoration-2 underline-offset-2 rounded-[3px]'
                      : 'bg-sky-500/15 underline decoration-sky-400/80 underline-offset-2 rounded-[3px]'
                  : '';

                const tokenCls = [
                  'inline p-0 m-0 cursor-pointer select-none',
                  isWaveRangeToken
                    ? 'bg-rose-500/85 text-white rounded-[3px] shadow-[0_0_0_1.5px_rgba(253,164,175,0.85)]'
                    : isSelected
                    ? isActive
                      ? 'bg-amber-400 text-zinc-950 rounded-[3px] shadow-[0_0_0_2px_rgba(59,130,246,0.95),0_0_10px_rgba(251,191,36,0.75)]'
                      : 'bg-blue-500 text-white rounded-[3px] shadow-[0_0_0_1.5px_rgba(125,211,252,0.85)]'
                    : isActive
                    ? 'bg-amber-400 text-zinc-950 rounded-[3px] shadow-[0_0_0_2px_rgba(251,191,36,0.95),0_0_8px_rgba(251,191,36,0.65)]'
                    : prClass ||
                      (m.token.fillerTag === 'pure'
                        ? 'token-filler-wavy text-amber-200/95 hover:bg-zinc-800/80'
                        : 'text-zinc-100 hover:bg-zinc-800/75'),
                  m.token.trackMuted ? 'opacity-45 line-through' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                const tokenTooltip = prMeta
                  ? `${
                      prMeta.kind === 'suggest_delete'
                        ? '待确认建议删除（文稿校对淡红蒙版）'
                        : prMeta.kind === 'suggest_highlight'
                          ? '待确认建议金句'
                          : '校对标色/划线'
                    } · 提出人：${prMeta.authorName}${prMeta.note ? ` · ${prMeta.note}` : ''} | 单击跳至 ${formatMmSs(m.editedStartSec)}`
                  : `单击将游标跳至 ${formatMmSs(m.editedStartSec)}（不缩放） · 滑动选字剪辑 · 双击无损改字`;

                return (
                  <span
                    key={m.token.id}
                    data-deck-token="1"
                    data-token-id={m.token.id}
                    data-token-flat-idx={flatIndex}
                    data-active-token={isActive ? '1' : undefined}
                    onMouseDown={(e) =>
                      callbacks.onTokenMouseDown(e, turn, flatIndex, m.editedStartSec)
                    }
                    onMouseEnter={() => callbacks.onTokenMouseEnter(flatIndex)}
                    onClick={(e) =>
                      callbacks.onTokenClick(e, turn, m.token.id, flatIndex, m.editedStartSec)
                    }
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (canEditHint) {
                        callbacks.onStartEditHint(m.token.id, m.token.text);
                      }
                    }}
                    title={tokenTooltip}
                    className={tokenCls}
                  >
                    {needsAsciiSpace ? ` ${m.token.text}` : m.token.text}
                    {m.token.mouthClickCleaned && (
                      <span className="text-[10px] text-cyan-400 ml-0.5 align-baseline">💧</span>
                    )}
                    {m.token.subwordTrimmed && (
                      <span className="text-[10px] text-emerald-400 ml-0.5 align-baseline">⚡</span>
                    )}
                  </span>
                );
              });
            })()
          )}
        </div>
        {turn.overlaps.length > 0 && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="shrink-0 mt-1.5 pt-1 border-t border-purple-500/20 flex items-center justify-between gap-1.5 text-[10.5px]"
          >
            {turn.overlaps.slice(0, 1).map((ov) => (
              <React.Fragment key={ov.id}>
                <span className="inline-flex items-center gap-1 min-w-0">
                  <span className="text-purple-200 truncate">
                    🔀 副轨：{ov.secondarySpeakerName}
                  </span>
                  {ov.decisionStatus === 'muted_secondary' || ov.muted ? (
                    <span className="px-1 py-0.2 rounded bg-zinc-800 text-zinc-400 text-[9.5px] shrink-0">
                      ✓ 仅保主讲
                    </span>
                  ) : ov.decisionStatus === 'kept_both' || ov.keepFullVolume ? (
                    <span className="px-1 py-0.2 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[9.5px] shrink-0">
                      ✓ 保留双人
                    </span>
                  ) : ov.decisionStatus === 'auto_bleed_suppressed' ? (
                    <span
                      className="px-1 py-0.2 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[9.5px] shrink-0"
                      title={
                        typeof ov.waveformSimilarity === 'number'
                          ? `波形相似度 ${(ov.waveformSimilarity * 100).toFixed(0)}%，已自动压制串音只保主讲`
                          : '已自动压制串音只保主讲'
                      }
                    >
                      🔇 串音已抑
                    </span>
                  ) : (
                    <span
                      className="px-1 py-0.2 rounded bg-amber-500/20 border border-amber-500/45 text-amber-200 text-[9.5px] shrink-0"
                      title={
                        typeof ov.waveformSimilarity === 'number'
                          ? `波形相似度 ${(ov.waveformSimilarity * 100).toFixed(0)}%，识别为不同发言人，等待决策`
                          : '识别为不同发言人，等待决策'
                      }
                    >
                      ⚡ 待决策
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => callbacks.onSelectOverlapRange(ov.editedStartSec, ov.editedEndSec)}
                    title="在多轨波形中框选此重合段进行精剪"
                    className="px-1.5 py-0.2 rounded border bg-purple-900/40 border-purple-500/50 text-purple-200 hover:bg-purple-800/60 cursor-pointer"
                  >
                    剪辑
                  </button>
                  <button
                    type="button"
                    onClick={() => callbacks.onCutOverlapRange(ov.editedStartSec, ov.editedEndSec)}
                    title="一键切除全轨此语音重合区间"
                    className="px-1.5 py-0.2 rounded border bg-red-950/40 border-red-500/50 text-red-300 hover:bg-red-900/60 cursor-pointer"
                  >
                    剪掉
                  </button>
                  {canToggleOverlapMute && (
                    <button
                      type="button"
                      onClick={() =>
                        callbacks.onToggleOverlapMute(ov.blockId, {
                          speakerId: ov.secondarySpeakerId,
                          speakerName: ov.secondarySpeakerName,
                          text: ov.text,
                          sourceStartMs: ov.sourceStartMs,
                          sourceEndMs: ov.sourceEndMs,
                        })
                      }
                      className={`px-1.5 py-0.2 rounded border cursor-pointer ${
                        ov.muted
                          ? 'bg-red-500/30 border-red-400/60 text-red-100'
                          : 'bg-zinc-800 border-zinc-600 text-zinc-200 hover:bg-zinc-700'
                      }`}
                    >
                      {ov.muted ? '已静音' : '静音副轨'}
                    </button>
                  )}
                  {canToggleOverlapKeepFull && (
                    <button
                      type="button"
                      onClick={() =>
                        callbacks.onToggleOverlapKeepFull(ov.blockId, {
                          speakerId: ov.secondarySpeakerId,
                          speakerName: ov.secondarySpeakerName,
                          text: ov.text,
                          sourceStartMs: ov.sourceStartMs,
                          sourceEndMs: ov.sourceEndMs,
                        })
                      }
                      className={`px-1.5 py-0.2 rounded border cursor-pointer ${
                        ov.keepFullVolume
                          ? 'bg-emerald-500/30 border-emerald-400/60 text-emerald-100'
                          : 'bg-zinc-800 border-zinc-600 text-zinc-200 hover:bg-zinc-700'
                      }`}
                    >
                      {ov.keepFullVolume ? '已保留双人' : '保留双人'}
                    </button>
                  )}
                </span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
    );
  }
);

export const WaveformEditorBar: React.FC<WaveformEditorBarProps> = React.memo(({
  state,
  timeline: rawTimeline,
  playheadSec: rawPlayheadSec,
  isPlaying,
  isMainStage = false,
  selectedTokenIds,
  activeBlockId: activeBlockIdProp,
  activeTokenId: activeTokenIdProp,
  canUndo = false,
  rightPaneCollapsed = false,
  onToggleRightPane,
  speakerDeckPosition,
  onChangeSpeakerDeckPosition,
  onSwitchToTranscriptView,
  onTogglePlay,
  onStepPlayhead,
  onChangePlaybackRate,
  onToggleAutoCruise,
  onChangeAutoCruiseDelaySec,
  onChangeAutoCruiseTargetRate,
  onSeekToSec: onRawSeekToSec,
  onHoverScrub,
  onHoverScrubStop,
  onToggleProxyEditing,
  onWaveformCutAction: onRawWaveformCutAction,
  onToggleTrackSolo,
  onToggleTrackMute,
  onToggleBgmSolo,
  onToggleBgmMute,
  onImportBgm,
  onAddBgmClip,
  onRenameSpeakerTrack,
  onSelectToken,
  onSelectRange,
  focusRequest: rawFocusRequest,
  onClearSelection,
  onRippleDeleteSelected,
  onMuteTrackSelected,
  onBleepSelected,
  onAddSelectedToHighlight,
  onUpdateHighlight,
  onShortenSilence,
  onDeleteTokenIds,
  onMuteTokenIds,
  onCleanFillers,
  onApplyPreferenceSmartCut,
  onCleanMouthClicks,
  onUndo,
  onRetranscribe,
  onOpenAsrSettings,
  onApplyManualCorrection,
  onToggleOverlapMute,
  onToggleOverlapKeepFull,
  onCancelDuckingSelected,
  onSetWaveformSelectionMode,
  onToggleCutPrerollEnabled,
  onChangeCutPrerollSec,
  onUpdateBgmAsset,
  onUpdateState,
  onOpenIntroEditor,
  onInsertSilenceAtPlayhead,
  onNotify,
  cutPoints = [],
  cutOverviewActive = false,
  cutCategoryFilter = 'all',
  inspectedCutId = null,
  onInspectCutPoint,
  onUndoCut,
  onAuditionCut,
  onOpenCutReportModal,
  onConfirmProofreadDelete,
  onConfirmProofreadHighlight,
  onDismissProofreadAnnotation,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const storeActiveBlockId = useActiveBlockId();
  const storeActiveTokenId = useActiveTokenId();
  const activeBlockId = activeBlockIdProp ?? storeActiveBlockId;
  const activeTokenId = activeTokenIdProp ?? storeActiveTokenId;
  // 头尾模块已合并至剪辑主视图：时间轴统一从 00:00（片头金句/固定片头/片头BGM -> 正式内容 -> 正片 -> 片尾BGM）完整展示
  const bodyOffsetSec = 0;
  const timeline = rawTimeline;

  const getEffectivePlayheadSec = useCallback(
    () => Math.max(0, (rawPlayheadSec ?? getPlayheadSec()) - bodyOffsetSec),
    [rawPlayheadSec, bodyOffsetSec]
  );
  const onSeekToSec = (bodySec: number) => onRawSeekToSec(bodyOffsetSec + Math.max(0, bodySec));
  const lastDragAudioSeekPerfRef = useRef<number>(0);
  const [hoverScrubEnabled, setHoverScrubEnabled] = useState<boolean>(true);
  const [cmdKeyHeld, setCmdKeyHeld] = useState<boolean>(false);
  const hoverScrubRateRef = useRef<number | null>(null);
  const hoverScrubBtnLabelRef = useRef<HTMLSpanElement | null>(null);
  const hoverScrubSampleRef = useRef<TimelineScrubSample | null>(null);
  const hoverScrubIdleTimerRef = useRef<number | null>(null);

  // 音频输出设备切换状态
  const [outputMenuOpen, setOutputMenuOpen] = useState(false);
  const [outputDevices, setOutputDevices] = useState<AudioOutputDeviceOption[]>([]);
  const [outputLoading, setOutputLoading] = useState(false);
  const [selectedOutput, setSelectedOutput] = useState<{ id: string; name: string }>(() =>
    audioPreview.getPreferredOutputDevice()
  );
  const [outputMenuPos, setOutputMenuPos] = useState<{
    left: number;
    top: number;
    openUp: boolean;
  } | null>(null);
  const outputMenuRef = useRef<HTMLDivElement | null>(null);
  const outputDropdownRef = useRef<HTMLDivElement | null>(null);

  const [autoCruiseMenuOpen, setAutoCruiseMenuOpen] = useState(false);
  const [autoCruiseMenuPos, setAutoCruiseMenuPos] = useState<{
    left: number;
    top: number;
    openUp: boolean;
  } | null>(null);
  const autoCruiseMenuRef = useRef<HTMLDivElement | null>(null);
  const autoCruiseDropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoCruiseMenuOpen) {
      setAutoCruiseMenuPos(null);
      return;
    }
    const updatePos = () => {
      const btn = autoCruiseMenuRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = 248;
      const estHeight = 200;
      const openUp = rect.bottom + estHeight > window.innerHeight - 12 && rect.top > estHeight;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12));
      const top = openUp ? rect.top - 6 : rect.bottom + 6;
      setAutoCruiseMenuPos({ left, top, openUp });
    };
    updatePos();
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        autoCruiseMenuRef.current &&
        !autoCruiseMenuRef.current.contains(target) &&
        (!autoCruiseDropdownRef.current || !autoCruiseDropdownRef.current.contains(target))
      ) {
        setAutoCruiseMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', updatePos);
    };
  }, [autoCruiseMenuOpen]);

  const refreshOutputDevices = useCallback(async () => {
    setOutputLoading(true);
    try {
      const list = await audioPreview.listAudioOutputDevices();
      setOutputDevices(list);
    } finally {
      setOutputLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!outputMenuOpen) {
      setOutputMenuPos(null);
      return;
    }
    const updatePos = () => {
      const btn = outputMenuRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = 256;
      const estHeight = 260;
      const openUp = rect.bottom + estHeight > window.innerHeight - 12 && rect.top > estHeight;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12));
      const top = openUp ? rect.top - 6 : rect.bottom + 6;
      setOutputMenuPos({ left, top, openUp });
    };
    updatePos();
    void refreshOutputDevices();
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        outputMenuRef.current &&
        !outputMenuRef.current.contains(target) &&
        (!outputDropdownRef.current || !outputDropdownRef.current.contains(target))
      ) {
        setOutputMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', updatePos);
    };
  }, [outputMenuOpen, refreshOutputDevices]);

  useEffect(() => {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md?.addEventListener) return;
    const onDeviceChange = () => {
      if (outputMenuOpen) {
        void refreshOutputDevices();
      }
    };
    md.addEventListener('devicechange', onDeviceChange);
    return () => md.removeEventListener('devicechange', onDeviceChange);
  }, [outputMenuOpen, refreshOutputDevices]);

  const handleSelectOutputDevice = useCallback(
    async (dev: AudioOutputDeviceOption | null) => {
      setOutputMenuOpen(false);
      try {
        if (!dev) {
          await audioPreview.setAudioOutputDevice('', '');
          setSelectedOutput({ id: '', name: '' });
          onNotify?.('🔊 已恢复跟随系统默认音频输出设备');
          return;
        }
        await audioPreview.setAudioOutputDevice(dev.id, dev.name);
        setSelectedOutput({ id: dev.id, name: dev.name });
        onNotify?.(`🔊 已切换音频输出设备：${dev.name}`);
      } catch (err) {
        onNotify?.(`⚠️ 切换音频输出设备失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [onNotify]
  );

  const syncHoverScrubBtnLabel = useCallback(
    (rate: number | null) => {
      const el = hoverScrubBtnLabelRef.current;
      if (!el) return;
      if (!hoverScrubEnabled) {
        el.textContent = '划听已关';
      } else if (zoomRef.current < HOVER_SCRUB_MIN_ZOOM) {
        el.textContent = `⌘ 划听 (≥${HOVER_SCRUB_MIN_ZOOM}x)`;
      } else if (rate !== null) {
        el.textContent = `划听 ${rate.toFixed(1)}x`;
      } else if (cmdKeyHeld) {
        el.textContent = '⌘ 划听就绪';
      } else {
        el.textContent = '按住 ⌘ 划听';
      }
    },
    [hoverScrubEnabled, cmdKeyHeld]
  );

  const stopHoverScrub = useCallback(
    (keepPlayhead = false) => {
      if (hoverScrubIdleTimerRef.current !== null) {
        window.clearTimeout(hoverScrubIdleTimerRef.current);
        hoverScrubIdleTimerRef.current = null;
      }
      if (hoverScrubSampleRef.current !== null || hoverScrubRateRef.current !== null) {
        hoverScrubSampleRef.current = null;
        hoverScrubRateRef.current = null;
        syncHoverScrubBtnLabel(null);
        onHoverScrubStop?.(keepPlayhead);
      }
    },
    [onHoverScrubStop, syncHoverScrubBtnLabel]
  );

  const HOVER_SCRUB_MIN_ZOOM = 1;
  const zoomRef = useRef<number>(1);

  const triggerHoverScrubAtBodySec = useCallback(
    (bodySec: number): number | null => {
      if (
        !hoverScrubEnabled ||
        !onHoverScrub ||
        zoomRef.current < HOVER_SCRUB_MIN_ZOOM ||
        timeline.totalEditedDurationSec <= 0.01
      ) {
        return null;
      }
      audioPreview.resumeContextForUserGesture();
      const clampedBody = Math.max(0, Math.min(timeline.totalEditedDurationSec, bodySec));
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const { rate, nextSample } = computeHoverScrubRate(
        hoverScrubSampleRef.current,
        clampedBody,
        nowPerf
      );
      hoverScrubSampleRef.current = nextSample;
      hoverScrubRateRef.current = rate;
      syncHoverScrubBtnLabel(rate);
      onHoverScrub(bodyOffsetSec + clampedBody, rate);

      if (hoverScrubIdleTimerRef.current !== null) {
        window.clearTimeout(hoverScrubIdleTimerRef.current);
      }
      hoverScrubIdleTimerRef.current = window.setTimeout(() => {
        stopHoverScrub();
      }, 260);
      return rate;
    },
    [hoverScrubEnabled, onHoverScrub, timeline.totalEditedDurationSec, bodyOffsetSec, stopHoverScrub]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.key === 'Meta') {
        audioPreview.resumeContextForUserGesture();
        setCmdKeyHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || !e.metaKey) {
        setCmdKeyHeld(false);
        stopHoverScrub();
      }
    };
    const onBlur = () => {
      setCmdKeyHeld(false);
      stopHoverScrub();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (hoverScrubIdleTimerRef.current !== null) {
        window.clearTimeout(hoverScrubIdleTimerRef.current);
      }
    };
  }, [stopHoverScrub]);

  const seekDuringDrag = (bodySec: number) => {
    const clampedBody = Math.max(0, Math.min(timeline.totalEditedDurationSec, bodySec));
    const absSec = bodyOffsetSec + clampedBody;
    setGlobalPlayheadSec(absSec);
    const { activeBlockId: dragBlk, activeTokenId: dragTok } = resolveUiPlaybackTarget(
      state,
      timeline,
      absSec
    );
    setActivePlaybackTarget(dragBlk, dragTok);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastDragAudioSeekPerfRef.current >= 80) {
      lastDragAudioSeekPerfRef.current = now;
      onRawSeekToSec(absSec);
    }
  };
  const onWaveformCutAction = (
    startBodySec: number,
    endBodySec: number,
    op: 'ripple_all' | 'mute_lane' | 'mute_other_lanes' | 'bleep_range' | 'add_highlight' | 'cancel_ducking',
    trackId?: string
  ) => onRawWaveformCutAction(bodyOffsetSec + startBodySec, bodyOffsetSec + endBodySec, op, trackId);

  const focusRequest = useMemo(() => {
    if (!rawFocusRequest) return rawFocusRequest;
    if (bodyOffsetSec <= 0.001) return rawFocusRequest;
    return {
      ...rawFocusRequest,
      startSec: Math.max(0, rawFocusRequest.startSec - bodyOffsetSec),
      endSec: Math.max(0, rawFocusRequest.endSec - bodyOffsetSec),
      anchorSec:
        typeof rawFocusRequest.anchorSec === 'number'
          ? Math.max(0, rawFocusRequest.anchorSec - bodyOffsetSec)
          : undefined,
    };
  }, [rawFocusRequest, bodyOffsetSec]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCacheMetaRef = useRef({
    viewStartRatio: 0,
    zoom: 1,
    viewportW: 0,
    cacheW: 0,
    dpr: 1,
  });
  const visualViewStartRatioRef = useRef(0);
  const smoothScrollAnimRef = useRef<{
    active: boolean;
    fromRatio: number;
    toRatio: number;
    startPerfMs: number;
    durationMs: number;
    rafId: number | null;
  }>({
    active: false,
    fromRatio: 0,
    toRatio: 0,
    startPerfMs: 0,
    durationMs: 280,
    rafId: null,
  });
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const deckScrollRef = useRef<HTMLDivElement | null>(null);
  const turnItemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const manualScrollLockUntilRef = useRef<number>(0);
  const waveformManualPanUntilRef = useRef<number>(0);
  const prevIsPlayingRef = useRef<boolean>(isPlaying);
  const prevFocusedTurnIdxRef = useRef<number>(-1);
  const suppressAutoFollowOnceRef = useRef<boolean>(false);
  const focusPulseTimerRef = useRef<number | null>(null);
  const deckScrollRafRef = useRef<number | null>(null);
  const deckDragSelectRef = useRef<{
    active: boolean;
    moved: boolean;
    anchorIdx: number;
    lastEndIdx: number;
    additive: boolean;
    startX: number;
    startY: number;
  }>({
    active: false,
    moved: false,
    anchorIdx: 0,
    lastEndIdx: -1,
    additive: false,
    startX: 0,
    startY: 0,
  });
  const deckLastClickedIdxRef = useRef<number | null>(null);

  const [dockHeight, setDockHeight] = useState<number>(DEFAULT_DOCK_HEIGHT);
  const [insertSilenceSec, setInsertSilenceSec] = useState<number>(1.0);
  const [resizingHeight, setResizingHeight] = useState<boolean>(false);
  const [deckCollapsed, setDeckCollapsed] = useState<boolean>(false);
  const [deckFlowMode, setDeckFlowMode] = useState<'horizontal' | 'vertical'>('horizontal');
  const [deckHeight, setDeckHeight] = useState<number>(DEFAULT_DECK_HEIGHT);
  const [resizingDeck, setResizingDeck] = useState<boolean>(false);
  const [deckVisibleRange, setDeckVisibleRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 24,
  });
  const [hoveredTurnIdx, setHoveredTurnIdx] = useState<number | null>(null);
  const [focusedBlockOverlay, setFocusedBlockOverlay] = useState<{
    startSec: number;
    endSec: number;
    speakerId?: string;
  } | null>(null);
  const [waveformFocusPulse, setWaveformFocusPulse] = useState<boolean>(false);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [draftTrackName, setDraftTrackName] = useState<string>('');
  const [scrubbing, setScrubbing] = useState<boolean>(false);
  const [playheadDragging, setPlayheadDragging] = useState<boolean>(false);
  const [outroTrimDragging, setOutroTrimDragging] = useState<boolean>(false);
  const [draftOutroDurationSec, setDraftOutroDurationSec] = useState<number | null>(null);
  const [draftOutroStartSec, setDraftOutroStartSec] = useState<number | null>(null);
  const [draftIntroBgm, setDraftIntroBgm] = useState<{ startOffsetSec: number; durationSec: number } | null>(null);
  const [draftBgmClip, setDraftBgmClip] = useState<{
    clipId: string;
    startOffsetSec: number;
    durationSec: number;
  } | null>(null);
  const [draftMainContentStartSec, setDraftMainContentStartSec] = useState<number | null>(null);
  const [mainContentStartInput, setMainContentStartInput] = useState<string | null>(null);
  const [draftIntroVoStartSec, setDraftIntroVoStartSec] = useState<number | null>(null);
  const outroTrimActiveRef = useRef<boolean>(false);
  const bgmClipHitBoxesRef = useRef<
    Array<{ clip: BgmClipItem; x0: number; x1: number; startSec: number; durSec: number }>
  >([]);
  const hoveredBgmClipIdRef = useRef<string | null>(null);
  const draftBgmClipRef = useRef<{
    clipId: string;
    startOffsetSec: number;
    durationSec: number;
  } | null>(null);
  const bgmClipDragRef = useRef<{
    clip: BgmClipItem;
    mode: 'move' | 'left' | 'right';
    origStartSec: number;
    origDurSec: number;
    grabOffsetSec: number;
    origSourceStartSec: number;
    origSourceEndSec: number;
    origFileDurationSec: number;
  } | null>(null);
  const bgmDragRef = useRef<{
    slot: 'intro' | 'outro' | 'intro_vo' | 'main_start';
    mode: 'move' | 'left' | 'right';
    origStartSec: number;
    origDurSec: number;
    grabOffsetSec: number;
    origSourceStartSec?: number;
    origSourceEndSec?: number;
    origFileDurationSec?: number;
  } | null>(null);
  type HoverZoneType =
    | 'none'
    | 'playhead'
    | 'ruler'
    | 'outro_trim_handle'
    | 'outro_bgm_right'
    | 'outro_bgm_move'
    | 'intro_bgm_left'
    | 'intro_bgm_right'
    | 'intro_bgm_move'
    | 'bgm_clip_left'
    | 'bgm_clip_right'
    | 'bgm_clip_move'
    | 'intro_vo_move'
    | 'main_content_start'
    | 'cut_badge'
    | 'proofread_badge'
    | 'highlight_left'
    | 'highlight_right'
    | 'highlight_move'
    | 'cold_highlight_left'
    | 'cold_highlight_right'
    | 'cold_highlight_move'
    | 'cold_highlight_group_move'
    | 'selection_left'
    | 'selection_right';
  const hoverZoneRef = useRef<HoverZoneType>('none');
  const selEdgeDragRef = useRef<{ edge: 'left' | 'right'; fixedRatio: number } | null>(null);
  const syncCanvasCursor = useCallback(
    (zone: HoverZoneType, isPlayheadDrag = false, isOutroDrag = false) => {
      const c = canvasRef.current;
      if (!c) return;
      if (
        isPlayheadDrag ||
        selEdgeDragRef.current !== null ||
        zone === 'playhead' ||
        zone === 'selection_left' ||
        zone === 'selection_right' ||
        zone === 'highlight_left' ||
        zone === 'highlight_right' ||
        zone === 'cold_highlight_left' ||
        zone === 'cold_highlight_right' ||
        zone === 'main_content_start'
      ) {
        c.style.cursor = 'ew-resize';
      } else if (
        isOutroDrag ||
        zone === 'outro_trim_handle' ||
        zone === 'outro_bgm_right' ||
        zone === 'intro_bgm_left' ||
        zone === 'intro_bgm_right' ||
        zone === 'bgm_clip_left' ||
        zone === 'bgm_clip_right'
      ) {
        c.style.cursor = 'col-resize';
      } else if (
        zone === 'highlight_move' ||
        zone === 'cold_highlight_move' ||
        zone === 'cold_highlight_group_move' ||
        zone === 'outro_bgm_move' ||
        zone === 'intro_bgm_move' ||
        zone === 'bgm_clip_move' ||
        zone === 'intro_vo_move'
      ) {
        c.style.cursor =
          highlightDragRef.current ||
          bgmDragRef.current ||
          bgmClipDragRef.current ||
          coldHighlightDragRef.current ||
          coldGroupDragRef.current
            ? 'grabbing'
            : 'grab';
      } else if (zone === 'ruler' || zone === 'cut_badge' || zone === 'proofread_badge') {
        c.style.cursor = 'pointer';
      } else {
        c.style.cursor = 'crosshair';
      }
    },
    []
  );
  const setHoverZoneFast = useCallback(
    (nextZone: HoverZoneType) => {
      if (hoverZoneRef.current === nextZone) return;
      hoverZoneRef.current = nextZone;
      syncCanvasCursor(nextZone, playheadDragging, outroTrimDragging);
      scheduleOverlayDraw();
    },
    [playheadDragging, outroTrimDragging, syncCanvasCursor]
  );
  const cutBadgeHitBoxesRef = useRef<Array<{ x1: number; y1: number; x2: number; y2: number; editedSec: number; cutId?: string }>>([]);
  const proofreadBadgeHitBoxesRef = useRef<Array<{ annotation: DocumentProofreadAnnotation; x1: number; y1: number; x2: number; y2: number }>>([]);
  const hoveredProofreadIdRef = useRef<string | null>(null);
  const [showProofreadSuggestions, setShowProofreadSuggestions] = useState<boolean>(true);
  const [proofreadListOpen, setProofreadListOpen] = useState<boolean>(false);
  const [activeProofreadPopover, setActiveProofreadPopover] = useState<{
    annotation: DocumentProofreadAnnotation;
    x: number;
    y: number;
  } | null>(null);
  const highlightEdgeHitBoxesRef = useRef<Array<{ highlightId: string; x0: number; x1: number }>>([]);
  const highlightBadgeHitBoxesRef = useRef<Array<{ highlightId: string; x1: number; y1: number; x2: number; y2: number }>>([]);
  const coldHighlightEdgeHitBoxesRef = useRef<Array<{ highlightId: string; x0: number; x1: number }>>([]);
  const coldHighlightBadgeHitBoxesRef = useRef<Array<{ highlightId: string; x1: number; y1: number; x2: number; y2: number }>>([]);
  const coldGroupGrabHitBoxRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const introVoGrabHitBoxRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const introVoFallbackPeaksRef = useRef<{ key: string; peaks: number[] } | null>(null);
  const [introVoPeaksRev, setIntroVoPeaksRev] = useState(0);

  useEffect(() => {
    const vo = state.introVoiceover;
    if (!vo?.enabled) return;
    if (Array.isArray(vo.peaks) && vo.peaks.length >= 16) return;
    const key = `${vo.filePath || ''}|${vo.audioUrl || ''}`;
    if (!key || key === '|') return;
    if (introVoFallbackPeaksRef.current?.key === key && introVoFallbackPeaksRef.current.peaks.length >= 16) {
      return;
    }
    let cancelled = false;
    void audioPreview.getOrComputeAuxPeaks(vo.audioUrl, vo.filePath, 240).then((peaks) => {
      if (cancelled || !peaks || peaks.length < 16) return;
      introVoFallbackPeaksRef.current = { key, peaks };
      setIntroVoPeaksRev((r) => r + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [state.introVoiceover?.enabled, state.introVoiceover?.audioUrl, state.introVoiceover?.filePath, state.introVoiceover?.peaks]);
  const hoveredHighlightIdRef = useRef<string | null>(null);
  const coldGroupDragRef = useRef<{
    origItems: Array<{ highlight: HighlightClip; origStartSec: number }>;
    grabCursorSec: number;
  } | null>(null);
  const draftColdGroupStartsRef = useRef<Record<string, number> | null>(null);
  const coldHighlightDragRef = useRef<{
    highlight: HighlightClip;
    mode: 'left' | 'right' | 'move';
    origStartSec: number;
    origEndSec: number;
    origSourceStartMs: number;
    origSourceEndMs: number;
    grabOffsetSec: number;
  } | null>(null);
  const draftColdHighlightRef = useRef<{
    highlightId: string;
    startSec: number;
    endSec: number;
    sourceStartMs: number;
    sourceEndMs: number;
    introStartSec?: number;
  } | null>(null);
  const highlightDragRef = useRef<{
    highlight: HighlightClip;
    mode: 'left' | 'right' | 'move';
    origStartMs: number;
    origEndMs: number;
    grabOffsetMs: number;
  } | null>(null);
  const draftHighlightEditRef = useRef<{
    highlightId: string;
    sourceStartMs: number;
    sourceEndMs: number;
    startRatio: number;
    endRatio: number;
  } | null>(null);
  const scrubHoverTooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverRatioRef = useRef<number | null>(null);
  const overlayDrawRafRef = useRef<number | null>(null);
  const drawOverlayRef = useRef<() => void>(() => {});
  const scheduleOverlayDraw = useCallback(() => {
    if (overlayDrawRafRef.current !== null) return;
    overlayDrawRafRef.current = window.requestAnimationFrame(() => {
      overlayDrawRafRef.current = null;
      drawOverlayRef.current();
    });
  }, []);
  const [editingHintTokenId, setEditingHintTokenId] = useState<string | null>(null);
  const [draftHintText, setDraftHintText] = useState<string>('');
  const [saveHintToGlossary, setSaveHintToGlossary] = useState<boolean>(true);
  const waveformKeyActionsRef = useRef<{
    hasValidRange: boolean;
    rangeStartSec: number;
    rangeEndSec: number;
    isPlaying: boolean;
    canHoverMuteSelectedTokens: boolean;
    cutSelection: () => void;
    muteHoveredSelection: () => void;
    muteOtherLanesSelection: () => void;
    muteHoveredSelectedTokens: () => void;
    bleepSelection: () => void;
    clearSelection: () => void;
  }>({
    hasValidRange: false,
    rangeStartSec: 0,
    rangeEndSec: 0,
    isPlaying: false,
    canHoverMuteSelectedTokens: false,
    cutSelection: () => {},
    muteHoveredSelection: () => {},
    muteOtherLanesSelection: () => {},
    muteHoveredSelectedTokens: () => {},
    bleepSelection: () => {},
    clearSelection: () => {},
  });

  const commitWaveformTrackRename = (trackId: string) => {
    const trimmed = draftTrackName.trim();
    if (trimmed && onRenameSpeakerTrack) {
      onRenameSpeakerTrack(trackId, trimmed);
    }
    setEditingTrackId(null);
  };

  const [canvasMetrics, setCanvasMetrics] = useState<{
    width: number;
    height: number;
    dpr: number;
  }>({ width: 0, height: 0, dpr: 1 });

  const [zoom, setZoom] = useState<number>(1);
  zoomRef.current = zoom;
  const canHoverScrubAtZoom = zoom >= HOVER_SCRUB_MIN_ZOOM;

  useEffect(() => {
    if (!canHoverScrubAtZoom) {
      stopHoverScrub();
    }
  }, [canHoverScrubAtZoom, stopHoverScrub]);
  const [viewStartRatio, setViewStartRatio] = useState<number>(0);
  if (!smoothScrollAnimRef.current.active) {
    visualViewStartRatioRef.current = viewStartRatio;
  }
  const [dragging, setDragging] = useState(false);
  const dragRawStartRatioRef = useRef<number | null>(null);
  const rawSelRangeRef = useRef<[number, number] | null>(null);
  const [selStartRatio, setSelStartRatio] = useState<number | null>(null);
  const [selEndRatio, setSelEndRatio] = useState<number | null>(null);
  const draftSelRangeRef = useRef<[number, number] | null>(null);
  const [selLaneIdx, setSelLaneIdx] = useState<number>(0);
  const [hoverLaneIdx, setHoverLaneIdx] = useState<number | null>(null);
  const [overlapJumpIdx, setOverlapJumpIdx] = useState<number>(0);
  const [showCutMarkers, setShowCutMarkers] = useState<boolean>(() => {
    try {
      return localStorage.getItem('podcraft_show_cut_markers') !== 'false';
    } catch {
      return true;
    }
  });
  const toggleShowCutMarkers = useCallback(() => {
    setShowCutMarkers((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('podcraft_show_cut_markers', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const resolveCutPointAtCanvasPos = useCallback(
    (localX: number, localY: number): CutPointItem | null => {
      if (!showCutMarkers || cutPoints.length === 0) return null;
      const hitBox = cutBadgeHitBoxesRef.current.find(
        (b) => localX >= b.x1 && localX <= b.x2 && localY >= b.y1 && localY <= b.y2
      );
      if (!hitBox) return null;
      const candidateCuts =
        cutOverviewActive && cutCategoryFilter !== 'all'
          ? cutPoints.filter((c) => c.category === cutCategoryFilter)
          : cutPoints;
      const pool = candidateCuts.length > 0 ? candidateCuts : cutPoints;
      const exactMatch = hitBox.cutId ? pool.find((c) => c.id === hitBox.cutId) : undefined;
      if (exactMatch) return exactMatch;
      let best = pool[0];
      let bestDiff = Math.abs((best.editedSec - bodyOffsetSec) - hitBox.editedSec);
      for (const c of pool) {
        const diff = Math.abs((c.editedSec - bodyOffsetSec) - hitBox.editedSec);
        if (diff < bestDiff) {
          best = c;
          bestDiff = diff;
        }
      }
      return best;
    },
    [showCutMarkers, cutPoints, cutOverviewActive, cutCategoryFilter, bodyOffsetSec]
  );
  const [showHighlightZones, setShowHighlightZones] = useState<boolean>(() => {
    try {
      return localStorage.getItem('podcraft_show_highlight_zones') !== 'false';
    } catch {
      return true;
    }
  });
  const toggleShowHighlightZones = useCallback(() => {
    setShowHighlightZones((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('podcraft_show_highlight_zones', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const selectionMode: WaveformSelectionMode = state.waveformSelectionMode ?? 'snap';
  const wordGapSnapPoints = useMemo(() => computeWordGapSnapPointsSec(timeline), [timeline]);
  const prevSelectionModeRef = useRef<WaveformSelectionMode>(selectionMode);

  const speakerTracks = useMemo(
    () =>
      state.tracks.some((t) => !t.isRef)
        ? state.tracks.filter((t) => !t.isRef)
        : state.tracks,
    [state.tracks]
  );
  const bodyEndSec = Math.max(0.01, timeline.prefixDurationSec + timeline.editedBodyDurationSec);
  const effectiveBgmClips = useMemo(
    () =>
      resolveEffectiveBgmClips(state, bodyEndSec).filter(
        (c) => c.enabled && hasBgmAssetAudio(c)
      ),
    [state.bgmClips, state.introBgm, state.outroBgm, bodyEndSec]
  );
  const hasIntroBgm = Boolean(
    state.introBgm?.enabled &&
      ((state.introBgm.filePath && state.introBgm.filePath.trim().length > 0) ||
        (state.introBgm.audioUrl && state.introBgm.audioUrl.trim().length > 0))
  );
  const hasOutroBgm = Boolean(
    state.outroBgm?.enabled &&
      ((state.outroBgm.filePath && state.outroBgm.filePath.trim().length > 0) ||
        (state.outroBgm.audioUrl && state.outroBgm.audioUrl.trim().length > 0))
  );
  const hasBgmTrack = Boolean(state.tracks.length > 0 || effectiveBgmClips.length > 0);

  const anySolo = useMemo(
    () =>
      speakerTracks.some((t) => t.solo) ||
      effectiveBgmClips.some((c) => Boolean(c.solo)) ||
      Boolean(state.introBgm?.solo) ||
      Boolean(state.outroBgm?.solo),
    [speakerTracks, effectiveBgmClips, state.introBgm?.solo, state.outroBgm?.solo]
  );
  const isIntroDimmed = Boolean(state.introBgm?.muted || (anySolo && !state.introBgm?.solo));
  const isOutroDimmed = Boolean(state.outroBgm?.muted || (anySolo && !state.outroBgm?.solo));
  const isBgmDimmed =
    effectiveBgmClips.length > 0
      ? effectiveBgmClips.every((c) => Boolean(c.muted) || (anySolo && !c.solo))
      : hasIntroBgm
      ? isIntroDimmed
      : isOutroDimmed;
  const hiResEnvelopesRef = useRef<Map<string, HiResWaveformEnvelope>>(new Map());
  const [hiResEnvelopeRev, setHiResEnvelopeRev] = useState<number>(0);
  const getTrackEnvelopeKey = (tr: { id: string; filePath?: string; audioUrl?: string }) =>
    tr.filePath || tr.audioUrl || tr.id;

  useEffect(() => {
    let cancelled = false;
    speakerTracks.forEach((tr) => {
      if (!tr.filePath && !tr.audioUrl) return;
      const envKey = getTrackEnvelopeKey(tr);
      void loadTrackHiResEnvelope(tr).then((env) => {
        if (cancelled || !env) return;
        const prev = hiResEnvelopesRef.current.get(envKey);
        if (prev !== env) {
          hiResEnvelopesRef.current.set(envKey, env);
          setHiResEnvelopeRev((v) => v + 1);
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [speakerTracks]);

  const trackCalibrations = useMemo(() => {
    const items = speakerTracks.map((tr) => {
      const hiRes = hiResEnvelopesRef.current.get(getTrackEnvelopeKey(tr));
      const calibration = hiRes ?? computeLegacyPeaksCalibration(tr.peaks);
      const gainLinear = computeTrackLinearGain(tr.autoGainDb, state.loudnessAligned);
      return { id: tr.id, hiRes, calibration, gainLinear };
    });
    const sharedRefCeiling = computeSharedReferenceCeiling(
      items.map((it) => ({
        p992Peak: it.calibration.p992Peak,
        gainLinear: it.gainLinear,
      }))
    );
    const byId = new Map(items.map((it) => [it.id, it]));
    return { byId, sharedRefCeiling };
  }, [speakerTracks, state.loudnessAligned, hiResEnvelopeRev]);

  const totalSec = Math.max(0.01, timeline.totalEditedDurationSec);

  const heatmapStats = useMemo(
    () =>
      computeEditingHeatmapStats(
        state.listeningHeatmapBuckets,
        state.previewListenTotalSec ?? 0
      ),
    [state.listeningHeatmapBuckets, state.previewListenTotalSec]
  );

  // BGM 轨紧凑化高度（不用那么高，固定约 34px）
  const BGM_LANE_COMPACT_H = 34;

  // 片头 BGM 起始位置与长度（支持在 BGM 轨自行设定位置与长度）
  const introBgmStartSec =
    draftIntroBgm?.startOffsetSec ??
    (typeof state.introBgm?.startOffsetSec === 'number' && state.introBgm.startOffsetSec >= 0
      ? state.introBgm.startOffsetSec
      : 0);
  const introFixedDurationSec =
    draftIntroBgm?.durationSec ??
    (typeof state.introBgm?.customDurationSec === 'number' && state.introBgm.customDurationSec > 0
      ? state.introBgm.customDurationSec
      : timeline.introBgmDurationSec > 0
        ? timeline.introBgmDurationSec
        : state.coldOpenEnabled && timeline.coldOpenDurationSec > 0
          ? timeline.coldOpenDurationSec + 2.0
          : 15.0);
  const introBgmEndSec = Math.min(totalSec, introBgmStartSec + introFixedDurationSec);

  // 片尾 BGM：支持拖动位置（startOffsetSec）和设定长度（customDurationSec）
  const outroSliceStart = Math.max(0, state.outroBgm?.sourceStartSec ?? 0);
  const outroSliceEnd = Math.max(
    outroSliceStart + 0.5,
    state.outroBgm?.sourceEndSec ?? state.outroBgm?.durationSec ?? 0
  );
  const defaultOutroDurationSec =
    state.outroBgm?.enabled && (state.outroBgm?.durationSec || state.outroBgm?.sourceEndSec)
      ? Number(((outroSliceEnd - outroSliceStart) * 1.2).toFixed(1))
      : Math.min(25, Math.max(6, totalSec * 0.18));
  const effectiveOutroDurationSec =
    draftOutroDurationSec ??
    (typeof state.outroBgm?.customDurationSec === 'number' && state.outroBgm.customDurationSec > 0
      ? state.outroBgm.customDurationSec
      : defaultOutroDurationSec);
  const outroStartSec =
    draftOutroStartSec ??
    (typeof state.outroBgm?.startOffsetSec === 'number' && state.outroBgm.startOffsetSec >= 0
      ? state.outroBgm.startOffsetSec
      : Math.max(
          hasIntroBgm ? introBgmEndSec + 0.5 : 0,
          bodyEndSec - effectiveOutroDurationSec
        ));
  const outroEndSec = outroStartSec + effectiveOutroDurationSec;

  // 固定片头口播 & 正式内容开始时间
  const hasIntroVo = Boolean(
    state.introVoiceover?.enabled &&
      ((state.introVoiceover.filePath && state.introVoiceover.filePath.trim().length > 0) ||
        (state.introVoiceover.audioUrl && state.introVoiceover.audioUrl.trim().length > 0))
  );
  const introVoStartSec = draftIntroVoStartSec ?? timeline.introVoiceoverStartSec;
  const introVoEndSec = introVoStartSec + timeline.introVoiceoverDurationSec;
  const effectiveMainContentStartSec = draftMainContentStartSec ?? timeline.prefixDurationSec;

  const maxZoom = useMemo(
    () => Math.max(200, Math.min(2400, Math.ceil(totalSec / MIN_VISIBLE_SEC))),
    [totalSec]
  );
  const visibleWindowSec = totalSec / Math.max(1, zoom);
  const wordTimelineMode = isWordTimelineZoom(zoom);
  const hasLoadedTimeline = timeline.totalEditedDurationSec > 0.01;
  const paragraphHintSegments = useMemo<ParagraphHintSegment[]>(() => {
    if (!hasLoadedTimeline) return [];
    return buildParagraphHintSegments(state.blocks, timeline, speakerTracks);
  }, [hasLoadedTimeline, state.blocks, timeline, speakerTracks]);
  const showParagraphHintBand =
    !wordTimelineMode && hasLoadedTimeline && paragraphHintSegments.length > 0;
  const hasTwoBandRuler = wordTimelineMode || showParagraphHintBand;
  const rulerHeightPx = showParagraphHintBand ? 44 : wordTimelineMode ? 38 : 22;
  const hoverSecListenersRef = useRef<Set<(sec: number | null) => void>>(new Set());
  const notifyHoverSec = useCallback((sec: number | null) => {
    hoverSecListenersRef.current.forEach((fn) => fn(sec));
  }, []);

  const visibleWordAnnotations = useMemo<TimelineWordAnnotation[]>(() => {
    if (!wordTimelineMode || canvasMetrics.width <= 0) return [];
    const span = 1 / Math.max(1, zoom);
    const overscan = zoom > 1.005 ? 1.9 : 1;
    const viewStartSec = viewStartRatio * totalSec;
    const viewEndSec = Math.min(totalSec, (viewStartRatio + span * overscan) * totalSec);
    return buildVisibleWordTimelineAnnotations(timeline, {
      viewStartSec,
      viewEndSec,
      viewportWidthPx: canvasMetrics.width * overscan,
      totalSec,
      coldOpenEnabled: state.coldOpenEnabled,
      highlights: state.highlights,
      blocks: state.blocks,
      tracks: speakerTracks,
      hiResEnvelopes: hiResEnvelopesRef.current,
      recordingMode: state.recordingMode,
    });
  }, [
    wordTimelineMode,
    canvasMetrics.width,
    zoom,
    viewStartRatio,
    totalSec,
    timeline,
    state.coldOpenEnabled,
    state.highlights,
    state.blocks,
    speakerTracks,
    state.recordingMode,
    hiResEnvelopeRev,
  ]);
  const coldOpenPct = hasLoadedTimeline
    ? Math.max(0, Math.min(100, (timeline.coldOpenDurationSec / timeline.totalEditedDurationSec) * 100))
    : 0;
  const scrubberCoverageBands = useMemo(() => {
    if (!showCutMarkers || !hasLoadedTimeline || cutPoints.length === 0) return [];
    const filtered =
      cutOverviewActive && cutCategoryFilter !== 'all'
        ? cutPoints.filter((c) => c.category === cutCategoryFilter)
        : cutPoints;
    const mergeGapSec = Math.min(45, Math.max(10, totalSec * 0.015));
    return computeEditedCoverageBands(filtered, totalSec, bodyOffsetSec, mergeGapSec);
  }, [showCutMarkers, hasLoadedTimeline, cutPoints, cutOverviewActive, cutCategoryFilter, totalSec, bodyOffsetSec]);
  const introVoStartPct = hasLoadedTimeline
    ? Math.max(0, Math.min(100, ((timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec) / timeline.totalEditedDurationSec) * 100))
    : 0;
  const introVoPct = hasLoadedTimeline
    ? Math.max(
        0,
        Math.min(
          100 - introVoStartPct,
          (timeline.introVoiceoverDurationSec / timeline.totalEditedDurationSec) * 100
        )
      )
    : 0;

  const zoomViewRef = useRef({ zoom, viewStartRatio, maxZoom, totalSec, bodyOffsetSec });
  zoomViewRef.current = { zoom, viewStartRatio, maxZoom, totalSec, bodyOffsetSec };

  const cancelSmoothScrollAnim = useCallback(() => {
    const anim = smoothScrollAnimRef.current;
    if (anim.rafId !== null) {
      window.cancelAnimationFrame(anim.rafId);
      anim.rafId = null;
    }
    if (anim.active) {
      anim.active = false;
      visualViewStartRatioRef.current = viewStartRatioRef.current;
    }
  }, []);

  const applyZoomAtAnchor = (targetZoom: number, customAnchorRatio?: number) => {
    cancelSmoothScrollAnim();
    const {
      zoom: curZoom,
      viewStartRatio: curStart,
      maxZoom: curMaxZoom,
      totalSec: curTotalSec,
      bodyOffsetSec: curBodyOffsetSec,
    } = zoomViewRef.current;

    const cursorAnchorRatio =
      typeof customAnchorRatio === 'number' ? customAnchorRatio : hoverRatioRef.current;
    const playheadBodySec = Math.max(0, getPlayheadSec() - curBodyOffsetSec);
    const playheadRatio =
      curTotalSec > 0 ? Math.max(0, Math.min(1, playheadBodySec / curTotalSec)) : 0;

    const { zoom: clampedZoom, viewStartRatio: nextStart } = computeAnchoredZoomViewport({
      targetZoom,
      currentZoom: curZoom,
      currentViewStartRatio: curStart,
      maxZoom: curMaxZoom,
      cursorAnchorRatio,
      playheadRatio,
    });

    if (clampedZoom <= 1.005) {
      setZoom(1);
      setViewStartRatio(0);
      return;
    }

    waveformManualPanUntilRef.current = Date.now() + 900;
    setZoom(clampedZoom);
    setViewStartRatio(nextStart);
  };

  const seekFromScrubberClientX = (clientX: number, throttleAudio = false) => {
    const el = scrubberRef.current;
    if (!el || timeline.totalEditedDurationSec <= 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetBodySec = ratio * timeline.totalEditedDurationSec;
    if (throttleAudio) {
      seekDuringDrag(targetBodySec);
    } else {
      onSeekToSec(targetBodySec);
    }
  };

  const seekPlayheadWithoutZoom = (
    targetSec: number,
    overlay?: { startSec: number; endSec: number; speakerId?: string }
  ) => {
    const {
      zoom: curZoom,
      viewStartRatio: curStart,
      totalSec: curTotalSec,
    } = zoomViewRef.current;
    const safeTotal = Math.max(0.01, curTotalSec);
    const clampedSec = Math.max(0, Math.min(safeTotal, targetSec));
    const targetRatio = clampedSec / safeTotal;

    // Preserve current zoom strictly; only pan horizontally if user is already zoomed in and target is outside view
    waveformManualPanUntilRef.current = 0;
    if (curZoom > 1.005) {
      const span = 1 / curZoom;
      if (targetRatio < curStart + span * 0.04 || targetRatio > curStart + span * 0.94) {
        const maxStart = Math.max(0, 1 - span);
        const nextStart = Math.max(
          0,
          Math.min(maxStart, targetRatio - span * PLAYHEAD_AUTO_SCROLL_ANCHOR)
        );
        suppressAutoFollowOnceRef.current = true;
        setViewStartRatio(nextStart);
      }
    }

    if (overlay) {
      setFocusedBlockOverlay(overlay);
    }
    onSeekToSec(clampedSec);
  };

  const focusWaveformBlockRange = (
    startSec: number,
    endSec: number,
    speakerId?: string,
    anchorSec?: number,
    preserveHigherZoom = false,
    shouldSeek = true
  ) => {
    const {
      zoom: curZoom,
      viewStartRatio: curStart,
      maxZoom: curMaxZoom,
      totalSec: curTotalSec,
    } = zoomViewRef.current;

    const { zoom: nextZoom, viewStartRatio: nextStart, seekSec } = computeWaveformFocusViewport({
      blockStartSec: startSec,
      blockEndSec: endSec,
      totalSec: curTotalSec,
      maxZoom: curMaxZoom,
      anchorSec,
      currentZoom: curZoom,
      currentViewStartRatio: curStart,
      preserveHigherZoom,
    });

    suppressAutoFollowOnceRef.current = true;
    setZoom(nextZoom);
    setViewStartRatio(nextStart);
    setFocusedBlockOverlay({ startSec, endSec, speakerId });
    setWaveformFocusPulse(true);
    if (focusPulseTimerRef.current !== null) {
      window.clearTimeout(focusPulseTimerRef.current);
    }
    focusPulseTimerRef.current = window.setTimeout(() => {
      setWaveformFocusPulse(false);
      focusPulseTimerRef.current = null;
    }, 550);

    if (shouldSeek) {
      onSeekToSec(seekSec);
    }
  };

  useEffect(() => {
    let dragRafId: number | null = null;
    let pendingClientX = 0;
    let pendingClientY = 0;

    const resolveTokenIdxAtPoint = (clientX: number, clientY: number): number | null => {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const directToken = el?.closest<HTMLElement>('[data-token-flat-idx]');
      if (directToken?.dataset.tokenFlatIdx !== undefined) {
        const idx = Number(directToken.dataset.tokenFlatIdx);
        if (Number.isFinite(idx)) return idx;
      }
      const container = deckScrollRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      if (
        clientX < rect.left - 12 ||
        clientX > rect.right + 12 ||
        clientY < rect.top - 12 ||
        clientY > rect.bottom + 12
      ) {
        return null;
      }
      const clampedX = Math.max(rect.left + 4, Math.min(rect.right - 4, clientX));
      const clampedY = Math.max(rect.top + 4, Math.min(rect.bottom - 4, clientY));
      const tokenEls = container.querySelectorAll<HTMLElement>('[data-token-flat-idx]');
      let bestIdx: number | null = null;
      let bestDist = Infinity;
      for (let i = 0; i < tokenEls.length; i++) {
        const tEl = tokenEls[i];
        const r = tEl.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const dx = clampedX < r.left ? r.left - clampedX : clampedX > r.right ? clampedX - r.right : 0;
        const dy = clampedY < r.top ? r.top - clampedY : clampedY > r.bottom ? clampedY - r.bottom : 0;
        const dist = dy * 4 + dx;
        if (dist < bestDist) {
          bestDist = dist;
          const idx = Number(tEl.dataset.tokenFlatIdx);
          if (Number.isFinite(idx)) bestIdx = idx;
          if (dist === 0) break;
        }
      }
      return bestIdx;
    };

    const handleGlobalMouseMove = (e: MouseEvent) => {
      const drag = deckDragSelectRef.current;
      if (!drag.active) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) {
        return;
      }
      pendingClientX = e.clientX;
      pendingClientY = e.clientY;
      if (dragRafId !== null) return;
      dragRafId = window.requestAnimationFrame(() => {
        dragRafId = null;
        const curDrag = deckDragSelectRef.current;
        if (!curDrag.active) return;

        // 边缘自动滚动：拖到文本区边缘时平滑推进滚动条
        const container = deckScrollRef.current;
        if (container) {
          const rect = container.getBoundingClientRect();
          const edge = 28;
          if (container.scrollWidth > container.clientWidth) {
            if (pendingClientX < rect.left + edge) {
              container.scrollLeft -= Math.max(8, Math.round((rect.left + edge - pendingClientX) * 0.6));
            } else if (pendingClientX > rect.right - edge) {
              container.scrollLeft += Math.max(8, Math.round((pendingClientX - (rect.right - edge)) * 0.6));
            }
          }
          if (container.scrollHeight > container.clientHeight) {
            if (pendingClientY < rect.top + edge) {
              container.scrollTop -= Math.max(6, Math.round((rect.top + edge - pendingClientY) * 0.5));
            } else if (pendingClientY > rect.bottom - edge) {
              container.scrollTop += Math.max(6, Math.round((pendingClientY - (rect.bottom - edge)) * 0.5));
            }
          }
        }

        const idx = resolveTokenIdxAtPoint(pendingClientX, pendingClientY);
        if (idx !== null && (idx !== curDrag.lastEndIdx || !curDrag.moved)) {
          curDrag.moved = true;
          curDrag.lastEndIdx = idx;
          deckActionHandlersRef.current.onSelectRange?.(curDrag.anchorIdx, idx, curDrag.additive);
        }
      });
    };

    const handleGlobalMouseUp = () => {
      if (dragRafId !== null) {
        window.cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      if (deckDragSelectRef.current.active) {
        deckDragSelectRef.current.active = false;
        if (deckDragSelectRef.current.moved) {
          window.requestAnimationFrame(() => {
            deckDragSelectRef.current.moved = false;
          });
        }
      }
    };
    window.addEventListener('mousemove', handleGlobalMouseMove);
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => {
      if (dragRafId !== null) window.cancelAnimationFrame(dragRafId);
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      if (focusPulseTimerRef.current !== null) {
        window.clearTimeout(focusPulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!focusRequest || focusRequest.seq <= 0) return;
    manualScrollLockUntilRef.current = 0;
    focusWaveformBlockRange(
      focusRequest.startSec,
      focusRequest.endSec,
      focusRequest.speakerId,
      focusRequest.anchorSec,
      Boolean(focusRequest.preserveHigherZoom),
      false
    );
  }, [focusRequest?.seq]);

  // Clamp zoom & viewStartRatio when maxZoom or zoom changes
  useEffect(() => {
    if (zoom > maxZoom) {
      setZoom(maxZoom);
    }
    const maxStart = Math.max(0, 1 - 1 / Math.min(zoom, maxZoom));
    setViewStartRatio((prev) => Math.max(0, Math.min(maxStart, prev)));
  }, [zoom, maxZoom]);

  // Native non-passive wheel listener for smooth cursor-anchored pinch/⌘+wheel zoom & horizontal pan
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let zoomRafId: number | null = null;
    let pendingZoomFactor = 1;
    let pendingZoomAnchor: number | undefined = undefined;
    let panRafId: number | null = null;
    let pendingPanDeltaPx = 0;

    const handleNativeWheel = (e: WheelEvent) => {
      const { zoom: curZ, viewStartRatio: curStart } = zoomViewRef.current;

      // Trackpad two-finger pinch OR Ctrl/⌘ + mouse wheel -> RAF-coalesced cursor-anchored zoom!
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const localX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const normInView = rect.width > 0 ? localX / rect.width : 0.5;
        pendingZoomAnchor = Math.max(0, Math.min(1, curStart + normInView / curZ));
        pendingZoomFactor *= Math.exp(-e.deltaY * 0.0085);
        waveformManualPanUntilRef.current = Date.now() + 900;
        if (zoomRafId === null) {
          zoomRafId = window.requestAnimationFrame(() => {
            zoomRafId = null;
            const factor = pendingZoomFactor;
            const anchor = pendingZoomAnchor;
            pendingZoomFactor = 1;
            pendingZoomAnchor = undefined;
            applyZoomAtAnchor(zoomViewRef.current.zoom * factor, anchor);
          });
        }
        return;
      }

      // Horizontal pan when zoomed in (RAF-coalesced)
      if (curZ > 1) {
        const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (rawDelta !== 0) {
          e.preventDefault();
          waveformManualPanUntilRef.current = Date.now() + 2500;
          pendingPanDeltaPx += rawDelta;
          if (panRafId === null) {
            panRafId = window.requestAnimationFrame(() => {
              panRafId = null;
              const delta = pendingPanDeltaPx;
              pendingPanDeltaPx = 0;
              const latestZ = zoomViewRef.current.zoom;
              const maxStart = Math.max(0, 1 - 1 / latestZ);
              cancelSmoothScrollAnim();
              setViewStartRatio((prev) =>
                Math.max(0, Math.min(maxStart, prev + delta / 750 / latestZ))
              );
            });
          }
        }
      }
    };

    canvas.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleNativeWheel);
      if (zoomRafId !== null) window.cancelAnimationFrame(zoomRafId);
      if (panRafId !== null) window.cancelAnimationFrame(panRafId);
    };
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl+Shift+Delete ripple-deletes all tracks,
  // unmodified Delete mutes hovered track range, '+'/'='/'-'/'\\' zoom
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        target?.isContentEditable
      ) {
        return;
      }

      const isDeleteKey = e.key === 'Delete' || e.key === 'Backspace';
      if (isDeleteKey && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
        if (waveformKeyActionsRef.current.hasValidRange) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          waveformKeyActionsRef.current.cutSelection();
        }
        return;
      }

      if (isDeleteKey && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (waveformKeyActionsRef.current.hasValidRange) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          waveformKeyActionsRef.current.muteOtherLanesSelection();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      const zoomAction = resolveWaveformZoomShortcutAction(e);
      if (zoomAction) {
        if (document.querySelector('[data-intro-editor-modal="true"]')) {
          return;
        }
        e.preventDefault();
        applyZoomAtAnchor(
          zoomViewRef.current.zoom * (zoomAction === 'zoom_in' ? 1.5 : 1 / 1.5)
        );
      } else if (isDeleteKey && !e.shiftKey) {
        if (waveformKeyActionsRef.current.hasValidRange) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          waveformKeyActionsRef.current.muteHoveredSelection();
        } else if (waveformKeyActionsRef.current.canHoverMuteSelectedTokens) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          waveformKeyActionsRef.current.muteHoveredSelectedTokens();
        }
      } else if ((e.key === 'b' || e.key === 'B') && waveformKeyActionsRef.current.hasValidRange) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        waveformKeyActionsRef.current.bleepSelection();
      } else if (e.key === 'Escape' && waveformKeyActionsRef.current.hasValidRange) {
        e.preventDefault();
        e.stopPropagation();
        waveformKeyActionsRef.current.clearSelection();
      } else if (
        (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar') &&
        !e.repeat &&
        waveformKeyActionsRef.current.hasValidRange &&
        !waveformKeyActionsRef.current.isPlaying
      ) {
        const { rangeStartSec, rangeEndSec } = waveformKeyActionsRef.current;
        const curPlayhead = getEffectivePlayheadSec();
        if (curPlayhead < rangeStartSec - 0.05 || curPlayhead >= rangeEndSec - 0.05) {
          e.preventDefault();
          e.stopPropagation();
          if (target?.tagName === 'BUTTON') {
            target.blur();
          }
          onSeekToSec(rangeStartSec);
          onTogglePlay();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // Keep playhead anchored at left 25% via smooth half-screen scrolling
  const viewStartRatioRef = useRef(viewStartRatio);
  viewStartRatioRef.current = viewStartRatio;
  const lastAutoFollowCommitPerfRef = useRef<number>(0);

  const autoScrollSmoothMs = Math.max(0, Math.min(600, state.autoScrollSmoothMs ?? 280));
  const autoScrollMode = state.autoScrollMode ?? 'half_page';
  const autoScrollTriggerPct = Math.max(55, Math.min(95, state.autoScrollTriggerPct ?? 75));
  const autoScrollLandingPct = Math.max(5, Math.min(45, state.autoScrollLandingPct ?? 25));

  const startSmoothScrollTo = useCallback(
    (targetRatio: number) => {
      const baseMeta = baseCacheMetaRef.current;
      const span = 1 / Math.max(1, zoom);
      const maxStart = Math.max(0, 1 - span);
      const clampedTarget = Math.max(0, Math.min(maxStart, targetRatio));
      const sameZoom = Math.abs(baseMeta.zoom - zoom) < 1e-4;
      const withinOverscan =
        autoScrollSmoothMs > 0 &&
        sameZoom &&
        baseMeta.cacheW > baseMeta.viewportW &&
        clampedTarget > baseMeta.viewStartRatio + 1e-6 &&
        clampedTarget - baseMeta.viewStartRatio <= span * 0.88;

      if (!withinOverscan) {
        cancelSmoothScrollAnim();
        setViewStartRatio(clampedTarget);
        return;
      }

      const anim = smoothScrollAnimRef.current;
      if (anim.rafId !== null) {
        window.cancelAnimationFrame(anim.rafId);
        anim.rafId = null;
      }
      anim.active = true;
      anim.fromRatio = visualViewStartRatioRef.current;
      anim.toRatio = clampedTarget;
      anim.startPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      anim.durationMs = autoScrollSmoothMs;

      const step = (nowMs: number) => {
        if (!anim.active) return;
        const elapsed = Math.max(0, nowMs - anim.startPerfMs);
        const t = Math.min(1, elapsed / anim.durationMs);
        const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
        visualViewStartRatioRef.current =
          anim.fromRatio + (anim.toRatio - anim.fromRatio) * eased;
        drawOverlayRef.current();

        if (t < 1) {
          anim.rafId = window.requestAnimationFrame(step);
        } else {
          anim.active = false;
          anim.rafId = null;
          visualViewStartRatioRef.current = clampedTarget;
          viewStartRatioRef.current = clampedTarget;
          setViewStartRatio(clampedTarget);
        }
      };

      anim.rafId = window.requestAnimationFrame(step);
    },
    [zoom, autoScrollSmoothMs, cancelSmoothScrollAnim]
  );

  useEffect(() => () => cancelSmoothScrollAnim(), [cancelSmoothScrollAnim]);

  useEffect(() => {
    const checkAutoFollow = () => {
      if (smoothScrollAnimRef.current.active) return;
      const curViewStart = viewStartRatioRef.current;
      const wasPlaying = prevIsPlayingRef.current;
      prevIsPlayingRef.current = isPlaying;
      if (!wasPlaying && isPlaying) {
        waveformManualPanUntilRef.current = 0;
      }

      if (suppressAutoFollowOnceRef.current) {
        suppressAutoFollowOnceRef.current = false;
        if (!isPlaying) return;
      }
      if (zoom <= 1.005) {
        if (curViewStart !== 0) {
          cancelSmoothScrollAnim();
          setViewStartRatio(0);
        }
        return;
      }
      if (dragging || playheadDragging) return;
      if (!scrubbing && Date.now() < waveformManualPanUntilRef.current) return;

      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (isPlaying && !scrubbing && nowPerf - lastAutoFollowCommitPerfRef.current < 45) {
        return;
      }

      const curPlayhead = getEffectivePlayheadSec();
      const scrollInputMode =
        autoScrollMode === 'off'
          ? 'off'
          : autoScrollMode === 'continuous'
          ? 'continuous'
          : 'page';
      const triggerRightFraction =
        autoScrollMode === 'full_page' ? 0.9 : autoScrollTriggerPct / 100;
      const anchorFraction =
        autoScrollMode === 'full_page' ? 0.12 : autoScrollLandingPct / 100;

      const nextStart = computeAutoScrollViewStartRatio({
        playheadSec: curPlayhead,
        totalSec,
        zoom,
        currentViewStartRatio: curViewStart,
        isPlaying: isPlaying || scrubbing,
        viewportWidthPx: canvasMetrics.width,
        mode: scrollInputMode,
        triggerRightFraction,
        anchorFraction,
      });
      if (Math.abs(nextStart - curViewStart) > 0.0005) {
        lastAutoFollowCommitPerfRef.current = nowPerf;
        if (
          isPlaying &&
          !scrubbing &&
          nextStart > curViewStart &&
          (autoScrollMode === 'half_page' || autoScrollMode === 'full_page')
        ) {
          startSmoothScrollTo(nextStart);
        } else {
          cancelSmoothScrollAnim();
          setViewStartRatio(nextStart);
        }
      }
    };

    checkAutoFollow();
    return subscribePlayhead(checkAutoFollow);
  }, [
    getEffectivePlayheadSec,
    totalSec,
    zoom,
    isPlaying,
    scrubbing,
    dragging,
    playheadDragging,
    canvasMetrics.width,
    autoScrollMode,
    autoScrollTriggerPct,
    autoScrollLandingPct,
    startSmoothScrollTo,
    cancelSmoothScrollAnim,
  ]);

  // Observe exact CSS dimensions + Retina devicePixelRatio (including monitor DPI switches)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      setCanvasMetrics((prev) =>
        prev.width === w && prev.height === h && prev.dpr === dpr
          ? prev
          : { width: w, height: h, dpr }
      );
      setDockHeight((prev) => Math.min(prev, getMaxDockHeight()));
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    window.addEventListener('resize', updateSize);

    const dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprMedia.addEventListener?.('change', updateSize);

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateSize);
      dprMedia.removeEventListener?.('change', updateSize);
    };
  }, []);

  // Precompute active speech intervals (including Cold Open highlight clips!), laugh intervals & bleep intervals
  const timelineZones = useMemo(() => {
    const rawBySpeaker: Record<string, Array<[number, number]>> = {};
    const coldClipsBySpeaker: Record<string, Array<[number, number]>> = {};
    const tokenMutedRawBySpeaker: Record<string, Array<[number, number]>> = {};
    const laughRaw: Array<[number, number]> = [];
    const bleepRaw: Array<[number, number]> = [];
    const bleepSourceRangesMs: Array<{ sourceStartMs: number; sourceEndMs: number }> = [];

    // 片头高光已分离至独立片头编辑器，主音轨仅映射正文语段与停顿

    // 2. Map Body transcript tokens onto their exact speaker tracks
    timeline.mappedTokens.forEach((m) => {
      if (m.token.deleted) return;
      if (m.token.bleeped) {
        const effEndMs = m.token.subwordTrimmed
          ? Math.min(
              m.token.sourceEndMs,
              m.token.sourceStartMs + Math.round(m.token.durationSec * 1000)
            )
          : m.token.sourceEndMs;
        if (effEndMs > m.token.sourceStartMs) {
          bleepSourceRangesMs.push({
            sourceStartMs: m.token.sourceStartMs,
            sourceEndMs: effEndMs,
          });
        }
      }
      const r1 = m.editedStartSec / totalSec;
      const r2 = m.editedEndSec / totalSec;
      if (r2 <= r1) return;

      if (m.token.type === 'laughter') {
        laughRaw.push([r1, r2]);
      } else if (m.token.type === 'word' && !m.token.trackMuted) {
        if (!rawBySpeaker[m.speakerId]) rawBySpeaker[m.speakerId] = [];
        rawBySpeaker[m.speakerId].push([r1, r2]);
      }
      if (m.token.trackMuted && !m.token.mouthClickCleaned) {
        if (!tokenMutedRawBySpeaker[m.speakerId]) tokenMutedRawBySpeaker[m.speakerId] = [];
        tokenMutedRawBySpeaker[m.speakerId].push([r1, r2]);
      }
      if (m.token.bleeped) {
        bleepRaw.push([r1, r2]);
      }
    });

    const clipsBySpeaker: Record<string, Array<[number, number]>> = {};
    const sortedRawBySpeaker: Record<string, Array<[number, number]>> = {};
    const sortedColdBySpeaker: Record<string, Array<[number, number]>> = {};
    const allSpeakerIds = new Set([
      ...Object.keys(rawBySpeaker),
      ...Object.keys(coldClipsBySpeaker),
    ]);
    allSpeakerIds.forEach((spId) => {
      const sortedRaw = mergeRanges(rawBySpeaker[spId] ?? [], 0.0005);
      const sortedCold = mergeRanges(coldClipsBySpeaker[spId] ?? [], 0.0005);
      sortedRawBySpeaker[spId] = sortedRaw;
      sortedColdBySpeaker[spId] = sortedCold;
      const bodyMerged = mergeRanges(sortedRaw, 0.012);
      clipsBySpeaker[spId] = mergeRanges([...sortedCold, ...bodyMerged], 0);
    });

    const allOverlapZones: Array<{
      r1: number;
      r2: number;
      primarySpeakerId: string;
      primarySpeakerName: string;
      secondarySpeakerId: string;
      secondarySpeakerName: string;
      muted: boolean;
      keepFullVolume: boolean;
      text?: string;
      waveformSimilarity?: number;
      decisionStatus?: OverlapDecisionStatus;
    }> = [];
    const secondaryOverlapsBySpeaker: Record<
      string,
      Array<{
        r1: number;
        r2: number;
        muted: boolean;
        keepFullVolume: boolean;
        primarySpeakerName: string;
        text?: string;
        waveformSimilarity?: number;
        decisionStatus?: OverlapDecisionStatus;
      }>
    > = {};

    (timeline.overlapRegions ?? []).forEach((ov) => {
      const r1 = Math.max(0, Math.min(1, ov.editedStartSec / totalSec));
      const r2 = Math.max(0, Math.min(1, ov.editedEndSec / totalSec));
      if (r2 <= r1) return;
      allOverlapZones.push({
        r1,
        r2,
        primarySpeakerId: ov.primarySpeakerId,
        primarySpeakerName: ov.primarySpeakerName,
        secondarySpeakerId: ov.secondarySpeakerId,
        secondarySpeakerName: ov.secondarySpeakerName,
        muted: ov.muted,
        keepFullVolume: ov.keepFullVolume,
        text: ov.text,
        waveformSimilarity: ov.waveformSimilarity,
        decisionStatus: ov.decisionStatus,
      });
      if (!secondaryOverlapsBySpeaker[ov.secondarySpeakerId]) {
        secondaryOverlapsBySpeaker[ov.secondarySpeakerId] = [];
      }
      secondaryOverlapsBySpeaker[ov.secondarySpeakerId].push({
        r1,
        r2,
        muted: ov.muted,
        keepFullVolume: ov.keepFullVolume,
        primarySpeakerName: ov.primarySpeakerName,
        text: ov.text,
        waveformSimilarity: ov.waveformSimilarity,
        decisionStatus: ov.decisionStatus,
      });
    });

    // 3. Phrase-level clip captions for macro & medium zoom auxiliary text hints
    const clipCaptionsBySpeaker: Record<
      string,
      Array<{
        r1: number;
        r2: number;
        text: string;
        tokens: Array<{
          startSec: number;
          endSec: number;
          charStart: number;
          charEnd: number;
          text: string;
        }>;
      }>
    > = {};
    let openPhrase: {
      speakerId: string;
      startSec: number;
      endSec: number;
      charLen: number;
      parts: string[];
      tokens: Array<{
        startSec: number;
        endSec: number;
        charStart: number;
        charEnd: number;
        text: string;
      }>;
    } | null = null;
    const flushPhrase = () => {
      if (!openPhrase || openPhrase.parts.length === 0) return;
      const r1 = Math.max(0, Math.min(1, openPhrase.startSec / totalSec));
      const r2 = Math.max(0, Math.min(1, openPhrase.endSec / totalSec));
      if (r2 > r1) {
        if (!clipCaptionsBySpeaker[openPhrase.speakerId]) {
          clipCaptionsBySpeaker[openPhrase.speakerId] = [];
        }
        clipCaptionsBySpeaker[openPhrase.speakerId].push({
          r1,
          r2,
          text: openPhrase.parts.join(''),
          tokens: openPhrase.tokens,
        });
      }
      openPhrase = null;
    };
    timeline.mappedTokens.forEach((m) => {
      if (m.token.deleted || m.token.type !== 'word' || m.token.trackMuted) {
        return;
      }
      const cleanTxt = m.token.text.trim();
      if (!cleanTxt) return;
      if (
        openPhrase &&
        openPhrase.speakerId === m.speakerId &&
        m.editedStartSec - openPhrase.endSec <= 0.45 &&
        m.editedEndSec - openPhrase.startSec <= 8.0
      ) {
        const charStart = openPhrase.charLen;
        const charEnd = charStart + cleanTxt.length;
        openPhrase.endSec = m.editedEndSec;
        openPhrase.charLen = charEnd;
        openPhrase.parts.push(cleanTxt);
        openPhrase.tokens.push({
          startSec: m.editedStartSec,
          endSec: m.editedEndSec,
          charStart,
          charEnd,
          text: cleanTxt,
        });
      } else {
        flushPhrase();
        openPhrase = {
          speakerId: m.speakerId,
          startSec: m.editedStartSec,
          endSec: m.editedEndSec,
          charLen: cleanTxt.length,
          parts: [cleanTxt],
          tokens: [
            {
              startSec: m.editedStartSec,
              endSec: m.editedEndSec,
              charStart: 0,
              charEnd: cleanTxt.length,
              text: cleanTxt,
            },
          ],
        };
      }
    });
    flushPhrase();

    // 4. Cut seams where body playback spans jump across removed audio
    const cutSeams: CutSeamZone[] = [];
    for (let i = 1; i < timeline.playbackSpans.length; i++) {
      const prev = timeline.playbackSpans[i - 1];
      const curr = timeline.playbackSpans[i];
      if (
        Math.abs(curr.editedStartSec - prev.editedEndSec) < 0.05 &&
        Math.abs(curr.sourceStartSec - prev.sourceEndSec) > 0.03
      ) {
        cutSeams.push({
          ratio: Math.max(0, Math.min(1, curr.editedStartSec / totalSec)),
          editedSec: curr.editedStartSec,
          prevSourceEndSec: prev.sourceEndSec,
          currSourceStartSec: curr.sourceStartSec,
        });
      }
    }

    cutSeams.sort((a, b) => a.editedSec - b.editedSec);
    Object.values(secondaryOverlapsBySpeaker).forEach((arr) => {
      arr.sort((a, b) => a.r1 - b.r1);
    });

    const explicitMuteByTrack: Record<string, Array<{ sourceStartMs: number; sourceEndMs: number }>> = {};
    for (const tm of state.trackMuteRanges ?? []) {
      if (tm.sourceEndMs <= tm.sourceStartMs) continue;
      if (!explicitMuteByTrack[tm.trackId]) explicitMuteByTrack[tm.trackId] = [];
      explicitMuteByTrack[tm.trackId].push({
        sourceStartMs: tm.sourceStartMs,
        sourceEndMs: tm.sourceEndMs,
      });
    }
    const mutedRangesBySpeaker: Record<string, Array<[number, number]>> = {};
    const allMutedSpIds = new Set([
      ...Object.keys(tokenMutedRawBySpeaker),
      ...Object.keys(explicitMuteByTrack),
    ]);
    allMutedSpIds.forEach((spId) => {
      const projected = projectSourceRangesMsToEditedRatios(
        timeline,
        explicitMuteByTrack[spId] ?? [],
        totalSec
      ).map((r): [number, number] => [r.startRatio, r.endRatio]);
      mutedRangesBySpeaker[spId] = mergeRanges(
        [...(tokenMutedRawBySpeaker[spId] ?? []), ...projected],
        0.0005
      );
    });

    const highlightZones: Array<{
      highlight: HighlightClip;
      index: number;
      startRatio: number;
      endRatio: number;
    }> = [];
    (state.highlights ?? []).forEach((hl, idx) => {
      if (hl.sourceEndMs <= hl.sourceStartMs) return;
      const projected = projectSourceRangesMsToEditedRatios(
        timeline,
        [{ sourceStartMs: hl.sourceStartMs, sourceEndMs: hl.sourceEndMs }],
        totalSec
      );
      if (projected.length > 0) {
        highlightZones.push({
          highlight: hl,
          index: idx,
          startRatio: projected[0].startRatio,
          endRatio: projected[projected.length - 1].endRatio,
        });
      }
    });

    const projectedBleep = projectSourceRangesMsToEditedRatios(
      timeline,
      bleepSourceRangesMs,
      totalSec
    ).map((r): [number, number] => [r.startRatio, r.endRatio]);
    const bleepMergeRatio = totalSec > 0 ? 0.12 / totalSec : 0;
    const tokenBleepMerged = mergeRanges([...bleepRaw, ...projectedBleep], bleepMergeRatio);
    const exactBleepRatios = projectSourceRangesMsToEditedRatios(
      timeline,
      state.bleepRanges ?? [],
      totalSec
    ).map((r): [number, number] => [r.startRatio, r.endRatio]);

    const proofreadZones = buildProofreadWaveformOverlays(state, timeline, totalSec);

    return {
      rawBySpeaker: sortedRawBySpeaker,
      coldClipsBySpeaker: sortedColdBySpeaker,
      clipsBySpeaker,
      clipCaptionsBySpeaker,
      cutSeams,
      laughRanges: mergeRanges(laughRaw, 0.01),
      bleepRanges: mergeRanges([...tokenBleepMerged, ...exactBleepRatios], 0.0005),
      allOverlapZones,
      secondaryOverlapsBySpeaker,
      mutedRangesBySpeaker,
      highlightZones,
      proofreadZones,
    };
  }, [
    state.coldOpenEnabled,
    state.highlights,
    state.highlightGapSec,
    state.autoHighlightGap,
    state.targetTotalHighlightSec,
    state.documentAnnotations,
    state.trackMuteRanges,
    state.bleepRanges,
    state.blocks,
    state.tracks,
    state.recordingMode,
    timeline,
    totalSec,
  ]);

  // Layer 1: Cache Static HiDPI Multi-Track Waveform Layer onto Offscreen Canvas (0% CPU on playhead ticks!)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (canvasMetrics.width === 0 || canvasMetrics.height === 0) return;

    const { width: viewportW, height: H, dpr } = canvasMetrics;
    const W = zoom > 1.005 ? Math.round(viewportW * 1.9) : viewportW;
    const targetPhysW = Math.round(W * dpr);
    const targetPhysH = Math.round(H * dpr);

    let offCanvas = baseCacheCanvasRef.current;
    if (!offCanvas) {
      offCanvas = document.createElement('canvas');
      baseCacheCanvasRef.current = offCanvas;
    }
    if (offCanvas.width !== targetPhysW || offCanvas.height !== targetPhysH) {
      offCanvas.width = targetPhysW;
      offCanvas.height = targetPhysH;
    }

    const ctx = offCanvas.getContext('2d', { alpha: false }) ?? offCanvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const RULER_H = rulerHeightPx;
    const topRulerBandH = hasTwoBandRuler ? 14 : RULER_H;
    const topBadgeY = hasTwoBandRuler ? 1.5 : 3;
    const topBadgeH = hasTwoBandRuler ? 11 : RULER_H - 6;
    const topBadgeCenterY = hasTwoBandRuler ? 7 : RULER_H / 2 + 0.5;
    const BODY_H = Math.max(1, H - RULER_H);
    // BGM 轨高度紧凑化：不用那么高（固定约 34px），将充足的垂直空间留给人声音轨
    const bgmLaneH = hasBgmTrack ? Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(BODY_H * 0.2))) : 0;
    const speakerLaneH = (BODY_H - bgmLaneH) / Math.max(1, speakerTracks.length);
    const speakerAreaH = Math.max(1, speakerTracks.length * speakerLaneH);
    const speakerAreaBottom = RULER_H + speakerAreaH;
    const getLaneBounds = (idx: number) => {
      if (hasBgmTrack && idx === speakerTracks.length) {
        return {
          yTop: RULER_H + speakerTracks.length * speakerLaneH,
          laneH: bgmLaneH,
        };
      }
      return {
        yTop: RULER_H + idx * speakerLaneH,
        laneH: speakerLaneH,
      };
    };
    const laneH = speakerLaneH;
    const laneCount = Math.max(1, speakerTracks.length + (hasBgmTrack ? 1 : 0));
    const visibleSpan = 1 / zoom;
    const viewEndRatio = Math.min(1, viewStartRatio + (W / viewportW) * visibleSpan);

    const ratioToX = (r: number) => (r - viewStartRatio) * zoom * viewportW;
    const xToRatio = (x: number) => viewStartRatio + (x / viewportW) / zoom;

    // 1. Studio Canvas Background
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, W, H);

    // 2. Time Ruler Strip & Vertical Gridlines
    ctx.fillStyle = '#111115';
    ctx.fillRect(0, 0, W, topRulerBandH);

    const visibleSec = totalSec * visibleSpan;
    const panoramaCutMode = isPanoramaCutView(zoom, visibleSec);
    const { major, minor, decimals } = chooseTickSteps(visibleSec);
    const firstTickIdx = Math.max(0, Math.floor((viewStartRatio * totalSec) / minor));
    const lastTickIdx = Math.ceil((viewEndRatio * totalSec) / minor);
    const majorMultiple = Math.max(1, Math.round(major / minor));

    ctx.font = hasTwoBandRuler
      ? '500 9.5px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
      : '500 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    ctx.textBaseline = 'middle';

    for (let tickIdx = firstTickIdx; tickIdx <= lastTickIdx; tickIdx++) {
      const t = Number((tickIdx * minor).toFixed(4));
      const r = t / totalSec;
      if (r < viewStartRatio - 0.0005 || r > viewEndRatio + 0.0005) continue;
      const x = Math.round(ratioToX(r)) + 0.5;
      const isMajor = tickIdx % majorMultiple === 0;

      if (isMajor) {
        // Subtle vertical timeline gridline across lanes
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, H);
        ctx.stroke();

        // Major tick on clock ruler band
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
        ctx.beginPath();
        ctx.moveTo(x, topRulerBandH - (hasTwoBandRuler ? 4 : 6));
        ctx.lineTo(x, topRulerBandH);
        ctx.stroke();

        const label = formatPrecisionSec(t, decimals);
        if (x + 44 < W) {
          ctx.fillStyle = 'rgba(161, 161, 170, 0.92)';
          ctx.fillText(label, x + 4, hasTwoBandRuler ? 7.5 : topRulerBandH / 2 + 0.5);
        }
      } else {
        // Fine sub-division gridline when zoomed deeply for millisecond boundary editing
        if (visibleSec <= 12) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.016)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, RULER_H);
          ctx.lineTo(x, H);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, topRulerBandH - (hasTwoBandRuler ? 2.5 : 3.5));
        ctx.lineTo(x, topRulerBandH);
        ctx.stroke();
      }
    }

    // Chapter markers on ruler
    timeline.chapters.forEach((ch) => {
      const cr = ch.timeSec / totalSec;
      if (cr < viewStartRatio || cr > viewEndRatio) return;
      const cx = ratioToX(cr);
      const triH = hasTwoBandRuler ? 3.5 : 4;
      const triW = hasTwoBandRuler ? 2.5 : 3;
      ctx.fillStyle = ch.isColdOpen ? '#a855f7' : '#3b82f6';
      ctx.beginPath();
      ctx.moveTo(cx, topRulerBandH - 1);
      ctx.lineTo(cx - triW, topRulerBandH - 1 - triH);
      ctx.lineTo(cx + triW, topRulerBandH - 1 - triH);
      ctx.closePath();
      ctx.fill();
    });

    // 2b. >=100x Word/Character Annotated Timeline Band or <100x Paragraph Hint Band (y = 14.5 .. RULER_H)
    if (hasTwoBandRuler) {
      ctx.fillStyle = '#0c0c11';
      ctx.fillRect(0, topRulerBandH, W, RULER_H - topRulerBandH);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, topRulerBandH + 0.5);
      ctx.lineTo(W, topRulerBandH + 0.5);
      ctx.stroke();
    }
    if (wordTimelineMode) {

      const trackColorBySpeaker = new Map(speakerTracks.map((t) => [t.id, t.color]));
      const bandTop = topRulerBandH + 1;
      const bandBot = RULER_H - 1;
      const barTop = RULER_H - 3;
      const bandMidY = bandTop + (barTop - bandTop) * 0.5;

      let lastRulerLabelRightX = -999;
      let lastRulerGridTickX = -999;
      let prevAnn: { ax1: number; editedEndSec: number } | null = null;

      ctx.save();
      for (let idx = 0; idx < visibleWordAnnotations.length; idx++) {
        const ann = visibleWordAnnotations[idx];
        const ax0 = ratioToX(ann.editedStartSec / totalSec);
        const ax1 = ratioToX(ann.editedEndSec / totalSec);
        const nextAnn =
          idx + 1 < visibleWordAnnotations.length ? visibleWordAnnotations[idx + 1] : null;
        const nextAx0 = nextAnn ? ratioToX(nextAnn.editedStartSec / totalSec) : W + 200;
        const spColor = trackColorBySpeaker.get(ann.speakerId) ?? '#38bdf8';

        // Inter-word / inter-character silence gap readout when gap >= 15ms and >= 36px wide
        if (prevAnn !== null) {
          const gapSec = ann.editedStartSec - prevAnn.editedEndSec;
          const gapPx = ax0 - prevAnn.ax1;
          if (gapSec >= 0.015 && gapPx >= 36) {
            const gLabel =
              gapSec < 1 ? `${Math.round(gapSec * 1000)}ms` : `${gapSec.toFixed(2)}s`;
            ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textBaseline = 'middle';
            const gtw = ctx.measureText(gLabel).width;
            const gx = (Math.max(0, prevAnn.ax1) + Math.min(W, ax0)) * 0.5;
            const gxLeft = gx - gtw * 0.5;
            if (
              gtw + 8 <= gapPx &&
              gxLeft >= Math.max(prevAnn.ax1 + 3, lastRulerLabelRightX + 3) &&
              gx + gtw * 0.5 + 3 <= ax0 &&
              gx > 10 &&
              gx < W - 10
            ) {
              ctx.fillStyle = 'rgba(161, 161, 170, 0.78)';
              ctx.fillText(gLabel, gxLeft, bandMidY + 0.5);
              lastRulerLabelRightX = Math.max(lastRulerLabelRightX, gx + gtw * 0.5 + 2);
            }
          }
        }

        const visX0 = Math.max(0, ax0);
        const visX1 = Math.min(W, ax1);
        const visW = visX1 - visX0;

        if (visW >= 0.5) {
          ctx.fillStyle = hexToRgba(spColor, ann.isFiller ? 0.16 : 0.11);
          ctx.fillRect(visX0, bandTop, visW, Math.max(2, barTop - bandTop));

          ctx.fillStyle = hexToRgba(spColor, ann.isFiller ? 0.52 : 0.78);
          ctx.fillRect(visX0, barTop, visW, 2);
        }

        // Left onset tick (solid for token boundary, dashed [2,2] for proportional sub-char split)
        if (ax0 >= 0 && ax0 <= W) {
          const tickX = Math.round(ax0) + 0.5;
          if (!ann.isSubCharSplit && Math.abs(ax0 - lastRulerGridTickX) >= 8) {
            lastRulerGridTickX = ax0;
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(tickX, RULER_H);
            ctx.lineTo(tickX, H);
            ctx.stroke();
          }

          ctx.save();
          if (ann.isSubCharSplit) {
            ctx.setLineDash([2, 2]);
            ctx.strokeStyle = hexToRgba(spColor, 0.45);
          } else {
            ctx.strokeStyle = hexToRgba(spColor, 0.85);
          }
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(tickX, bandTop);
          ctx.lineTo(tickX, bandBot);
          ctx.stroke();
          ctx.restore();
        }

        // Right offset tick before silence gaps >= 12ms
        const nextGapSec = nextAnn ? nextAnn.editedStartSec - ann.editedEndSec : Infinity;
        if (ax1 >= 0 && ax1 <= W && nextGapSec >= 0.012) {
          const endTickX = Math.round(ax1) - 0.5;
          ctx.strokeStyle = hexToRgba(spColor, 0.55);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(endTickX, RULER_H - 9);
          ctx.lineTo(endTickX, bandBot);
          ctx.stroke();
        }

        // Collision-free 字/词 glyph placement
        const labelStartX = Math.max(2, ax0 + 2, lastRulerLabelRightX + 2);
        const spanReachX = Math.max(ax0 + 4, ax1 - 4);
        if (labelStartX < spanReachX && labelStartX < W - 10) {
          const nextGapPx = nextAnn ? nextAx0 - ax1 : Infinity;
          let maxRightX = W - 2;
          if (nextAnn && nextAnn.speakerId !== ann.speakerId) {
            maxRightX = Math.min(maxRightX, nextAx0 - 2);
          } else if (nextAnn && nextGapSec >= 0.015 && nextGapPx >= 18) {
            const gapCap =
              nextGapPx >= 36 ? nextAx0 - nextGapPx * 0.5 - 16 : nextAx0 - 2;
            maxRightX = Math.min(maxRightX, Math.max(ax1 + 4, gapCap));
          }

          const availW = maxRightX - labelStartX;
          if (availW >= 10) {
            const labelTxt = ann.isSubwordTrimmed ? `${ann.text}⚡` : ann.text;
            ctx.font =
              '600 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
            ctx.textBaseline = 'middle';
            const tWidth = ctx.measureText(labelTxt).width;
            const drawW = Math.min(availW, tWidth + 1);
            ctx.save();
            ctx.beginPath();
            ctx.rect(labelStartX, bandTop, drawW, barTop - bandTop);
            ctx.clip();
            ctx.fillStyle = ann.isFiller ? '#fde68a' : '#fafafa';
            ctx.fillText(labelTxt, labelStartX, bandMidY);
            ctx.restore();
            lastRulerLabelRightX = labelStartX + Math.min(tWidth, availW);
          }
        }

        prevAnn =
          prevAnn && prevAnn.editedEndSec > ann.editedEndSec
            ? prevAnn
            : { ax1, editedEndSec: ann.editedEndSec };
      }
      ctx.restore();
    }

    // Ruler bottom hairline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H + 0.5);
    ctx.lineTo(W, RULER_H + 0.5);
    ctx.stroke();

    // 3a/3b. 片头高光与固定口播已分离至独立片头编辑器，主音轨保持纯粹正文视图

    // 3d. 重复/重合处无需在波形上特地标注（保留自动降音/静音波形幅度效果）

    // 4. Multi-Track Lanes, DAW Clip Regions & True Audition Bipolar Peak + RMS Envelopes
    const stepPx = 1.0;

    speakerTracks.forEach((tr, idx) => {
      const yTop = RULER_H + idx * laneH;
      const yMid = yTop + laneH / 2;
      const maxHalfAmp = Math.max(5, laneH * 0.43);
      const isMutedOrUnsoloed = tr.muted || (anySolo && !tr.solo);
      const voiceBoost = tr.role === 'guest' && !state.loudnessAligned ? 0.76 : 0.96;

      // Subtle alternating lane background (hover highlight moved to Layer 2 overlay)
      if (idx % 2 === 1) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.012)';
        ctx.fillRect(0, yTop, W, laneH);
      }

      // Lane divider hairline
      if (idx > 0) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(yTop) + 0.5);
        ctx.lineTo(W, Math.round(yTop) + 0.5);
        ctx.stroke();
      }

      // Center 0-crossing horizontal axis
      ctx.strokeStyle = hexToRgba(tr.color, isMutedOrUnsoloed ? 0.1 : 0.24);
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yMid) + 0.5);
      ctx.lineTo(W, Math.round(yMid) + 0.5);
      ctx.stroke();

      // Exact -6 dBFS (0.50 linear) & -12 dBFS (0.25 linear) reference guides calibrated to maxHalfAmp
      if (laneH >= 58) {
        const subOffset = maxHalfAmp * 0.5;
        ctx.save();
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(yMid - subOffset) + 0.5);
        ctx.lineTo(W, Math.round(yMid - subOffset) + 0.5);
        ctx.moveTo(0, Math.round(yMid + subOffset) + 0.5);
        ctx.lineTo(W, Math.round(yMid + subOffset) + 0.5);
        if (laneH >= 88) {
          const qOffset = maxHalfAmp * 0.25;
          ctx.moveTo(0, Math.round(yMid - qOffset) + 0.5);
          ctx.lineTo(W, Math.round(yMid - qOffset) + 0.5);
          ctx.moveTo(0, Math.round(yMid + qOffset) + 0.5);
          ctx.lineTo(W, Math.round(yMid + qOffset) + 0.5);
        }
        ctx.stroke();
        ctx.restore();

        if (W >= 240) {
          ctx.save();
          ctx.font = '500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = 'rgba(161, 161, 170, 0.35)';
          ctx.textBaseline = 'middle';
          ctx.fillText('0dB', W - 22, yTop + 8);
          ctx.fillText('-6', W - 18, Math.round(yMid - subOffset));
          if (laneH >= 88) {
            ctx.fillText('-12', W - 22, Math.round(yMid - maxHalfAmp * 0.25));
          }
          ctx.restore();
        }
      }

      const clips = timelineZones.clipsBySpeaker[tr.id] ?? [];
      const rawWords = timelineZones.rawBySpeaker[tr.id] ?? [];
      const coldClips = timelineZones.coldClipsBySpeaker[tr.id] ?? [];
      const secOverlaps = timelineZones.secondaryOverlapsBySpeaker[tr.id] ?? [];
      const trackMutedZones = timelineZones.mutedRangesBySpeaker[tr.id] ?? [];

      // Draw DAW Speech Clip Region Containers (subtly tinted so dark inter-word gaps remain sharp)
      clips.forEach(([r1, r2]) => {
        if (r2 < viewStartRatio || r1 > viewEndRatio) return;
        const rx0 = Math.max(0, ratioToX(r1));
        const rx1 = Math.min(W, ratioToX(r2));
        const rw = rx1 - rx0;
        if (rw < 2) return;

        const clipPadY = 3;
        const clipH = Math.max(8, laneH - clipPadY * 2);

        ctx.fillStyle = hexToRgba(tr.color, isMutedOrUnsoloed ? 0.012 : 0.032);
        ctx.beginPath();
        ctx.roundRect(rx0, yTop + clipPadY, rw, clipH, 4.5);
        ctx.fill();

        ctx.strokeStyle = hexToRgba(tr.color, isMutedOrUnsoloed ? 0.06 : 0.15);
        ctx.lineWidth = 0.85;
        ctx.stroke();

        // Subtle top clip accent bar
        if (!isMutedOrUnsoloed && rw > 5) {
          ctx.fillStyle = hexToRgba(tr.color, 0.34);
          ctx.beginPath();
          ctx.roundRect(rx0 + 0.5, yTop + clipPadY, rw - 1, 1.5, [4, 4, 0, 0]);
          ctx.fill();
        }
      });

      const coreLineColor = lightenHex(tr.color, 36);
      const rmsCoreColor = lightenHex(tr.color, 68);

      const trCalInfo = trackCalibrations.byId.get(tr.id);
      const hiRes = trCalInfo?.hiRes;
      const calibration = trCalInfo?.calibration ?? computeLegacyPeaksCalibration(tr.peaks);
      const gainLinear =
        trCalInfo?.gainLinear ?? computeTrackLinearGain(tr.autoGainDb, state.loudnessAligned);
      const sharedRefCeiling = trackCalibrations.sharedRefCeiling;

      const rawTrackDurMs = (tr.durationMs ?? 0) > 0 ? tr.durationMs! : hiRes?.durationMs ?? 0;
      const trackDurMs = hiRes && hiRes.numBins > 0 ? hiRes.durationMs : rawTrackDurMs;
      const hasAuthenticSource = Boolean(
        trackDurMs > 0 && ((hiRes && hiRes.numBins >= 16) || tr.peaks.length >= 16)
      );
      const trackOffsetMs =
        state.recordingMode === 'same_room_sync' ? 0 : tr.syncOffsetMs || 0;
      const halfBarSec = ((stepPx * 0.5) / Math.max(1, W)) * visibleSec;
      const halfSourceWindowRatio = trackDurMs > 0 ? (halfBarSec * 1000) / trackDurMs : 0;

      interface WaveSamplePt {
        x: number;
        posAmpPx: number;
        negAmpPx: number;
        rmsAmpPx: number;
        yUpper: number;
        yLower: number;
        yRmsUpper: number;
        yRmsLower: number;
        isVoiced: boolean;
      }

      const waveSamples: WaveSamplePt[] = [];
      const gatePoints: Array<{ x: number; open: number }> = [];
      const sampledOut: SampledBipolarPoint = { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
      const laughRanges = timelineZones.laughRanges;
      const bleepZones = timelineZones.bleepRanges;
      const cutSeams = timelineZones.cutSeams;
      const playbackSpans = timeline.playbackSpans;
      let clipCur = 0;
      let wordCur = 0;
      let coldCur = 0;
      let laughCur = 0;
      let bleepCur = 0;
      let secOvCur = 0;
      let muteCur = 0;
      let seamCur = 0;
      let spanCur = 0;

      for (let x = 0; x <= W; x += stepPx) {
        const normR = Math.max(0, Math.min(1, xToRatio(x)));
        const editedSec = normR * totalSec;

        while (clipCur < clips.length && clips[clipCur][1] < normR) clipCur++;
        const inClip = clipCur < clips.length && clips[clipCur][0] <= normR;

        while (wordCur < rawWords.length && rawWords[wordCur][1] < normR) wordCur++;
        const inWord = wordCur < rawWords.length && rawWords[wordCur][0] <= normR;

        while (coldCur < coldClips.length && coldClips[coldCur][1] < normR) coldCur++;
        const inColdClip = coldCur < coldClips.length && coldClips[coldCur][0] <= normR;

        while (laughCur < laughRanges.length && laughRanges[laughCur][1] < normR) laughCur++;
        const inLaugh = laughCur < laughRanges.length && laughRanges[laughCur][0] <= normR;

        while (secOvCur < secOverlaps.length && secOverlaps[secOvCur].r2 < normR) secOvCur++;
        const activeSecOv =
          secOvCur < secOverlaps.length && secOverlaps[secOvCur].r1 <= normR
            ? secOverlaps[secOvCur]
            : undefined;

        while (muteCur < trackMutedZones.length && trackMutedZones[muteCur][1] < normR) muteCur++;
        const inManualMuteZone =
          muteCur < trackMutedZones.length && trackMutedZones[muteCur][0] <= normR;

        while (bleepCur < bleepZones.length && bleepZones[bleepCur][1] < normR) bleepCur++;
        const inBleepZone = bleepCur < bleepZones.length && bleepZones[bleepCur][0] <= normR;

        let posNorm = 0;
        let negNorm = 0;
        let rmsNorm = 0;
        let voicedByAcousticOrWord = false;

        if (hasAuthenticSource) {
          while (
            seamCur < cutSeams.length &&
            cutSeams[seamCur].editedSec < editedSec - CUT_SEAM_HALF_SEC
          ) {
            seamCur++;
          }
          const nearbySeam =
            seamCur < cutSeams.length &&
            Math.abs(editedSec - cutSeams[seamCur].editedSec) <= CUT_SEAM_HALF_SEC
              ? cutSeams[seamCur]
              : undefined;

          if (nearbySeam) {
            const pt = sampleSeamBlendedWaveform(
              hiRes,
              tr.peaks,
              nearbySeam,
              editedSec,
              trackDurMs,
              trackOffsetMs,
              halfSourceWindowRatio,
              gainLinear,
              calibration,
              sharedRefCeiling
            );
            posNorm = pt.posPeak;
            negNorm = pt.negPeak;
            rmsNorm = pt.rms;
          } else {
            let sourceRatio: number | null = null;
            const inColdOpenRegion =
              state.coldOpenEnabled &&
              timeline.coldOpenDurationSec > 0 &&
              editedSec < timeline.coldOpenDurationSec;
            const voStart = timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec;
            const inIntroVoRegion =
              timeline.introVoiceoverDurationSec > 0 &&
              editedSec >= voStart &&
              editedSec < voStart + timeline.introVoiceoverDurationSec;
            if (!inColdOpenRegion && !inIntroVoRegion && playbackSpans.length > 0) {
              while (
                spanCur < playbackSpans.length &&
                playbackSpans[spanCur].editedEndSec + 0.001 < editedSec
              ) {
                spanCur++;
              }
              if (
                spanCur < playbackSpans.length &&
                editedSec >= playbackSpans[spanCur].editedStartSec - 0.001
              ) {
                const sp = playbackSpans[spanCur];
                const clampedT = Math.max(sp.editedStartSec, Math.min(sp.editedEndSec, editedSec));
                const srcMs =
                  (sp.sourceStartSec + (clampedT - sp.editedStartSec)) * 1000 - trackOffsetMs;
                sourceRatio =
                  srcMs < 0 || srcMs > trackDurMs
                    ? null
                    : Math.max(0, Math.min(0.999999, srcMs / trackDurMs));
              } else {
                sourceRatio = resolveEditedSecToSourceRatio(
                  editedSec,
                  state.coldOpenEnabled,
                  timeline.coldOpenDurationSec,
                  timeline.introVoiceoverDurationSec,
                  state.highlights,
                  playbackSpans,
                  timeline.mappedTokens,
                  trackDurMs,
                  trackOffsetMs,
                  resolveEffectiveHighlightGapSec(state),
                  timeline.introVoiceoverStartSec
                );
              }
            } else {
              sourceRatio = resolveEditedSecToSourceRatio(
                editedSec,
                state.coldOpenEnabled,
                timeline.coldOpenDurationSec,
                timeline.introVoiceoverDurationSec,
                state.highlights,
                playbackSpans,
                timeline.mappedTokens,
                trackDurMs,
                trackOffsetMs,
                resolveEffectiveHighlightGapSec(state),
                timeline.introVoiceoverStartSec
              );
            }
            if (sourceRatio !== null) {
              const pt = sampleCalibratedWaveformPoint(
                hiRes,
                tr.peaks,
                sourceRatio,
                halfSourceWindowRatio,
                gainLinear,
                calibration,
                sharedRefCeiling,
                sampledOut
              );
              posNorm = pt.posPeak;
              negNorm = pt.negPeak;
              rmsNorm = pt.rms;
            }
          }

          // Cross-mic bleed visual suppression on idle speaker tracks when another track is active
          if (
            speakerTracks.length > 1 &&
            state.autoSoloMode !== 'off' &&
            !inWord &&
            !inColdClip &&
            !inLaugh &&
            !activeSecOv &&
            posNorm < 0.22 &&
            negNorm < 0.22
          ) {
            posNorm *= 0.25;
            negNorm *= 0.25;
            rmsNorm *= 0.25;
          }

          voicedByAcousticOrWord = Math.max(posNorm, negNorm) >= 0.018;
        } else {
          // Synthetic unit-test fallback when no real audio peaks exist
          const activeSynth = inWord || inColdClip || inLaugh || Boolean(activeSecOv);
          if (activeSynth) {
            const env = computeFallbackSynthEnvelope(
              normR,
              totalSec,
              idx + 1,
              inLaugh ? 1.05 : voiceBoost
            );
            posNorm = env;
            negNorm = env * 0.94;
            rmsNorm = env * 0.56;
          } else {
            const floor = computeFloorNoise(normR, totalSec, idx + 1) * (inClip ? 1.3 : 0.8);
            posNorm = floor * 0.35;
            negNorm = floor * 0.35;
            rmsNorm = floor * 0.18;
          }
          voicedByAcousticOrWord = activeSynth;
        }

        // Visually reflect Manual Single-Track Mutes, Bleep Redactions & Auto-Suppressed Bleed
        const secOvMuted =
          Boolean(activeSecOv?.muted) ||
          (state.autoSoloMode === 'hard_mute' &&
            activeSecOv?.decisionStatus === 'auto_bleed_suppressed' &&
            !activeSecOv?.keepFullVolume);

        if (secOvMuted || inManualMuteZone || inBleepZone) {
          posNorm *= 0.08;
          negNorm *= 0.08;
          rmsNorm *= 0.08;
        }

        const isVoiced =
          !isMutedOrUnsoloed &&
          !secOvMuted &&
          !inManualMuteZone &&
          !inBleepZone &&
          voicedByAcousticOrWord;

        let gateOpen =
          inClip || inLaugh || inColdClip || voicedByAcousticOrWord || activeSecOv ? 1 : 0;
        if (secOvMuted || inManualMuteZone || inBleepZone) {
          gateOpen = 0;
        }
        gatePoints.push({ x, open: gateOpen });

        const posAmpPx = posNorm * maxHalfAmp;
        const negAmpPx = negNorm * maxHalfAmp;
        const rmsAmpPx = Math.min(rmsNorm * maxHalfAmp, Math.max(posAmpPx, negAmpPx) * 0.92);

        waveSamples.push({
          x,
          posAmpPx,
          negAmpPx,
          rmsAmpPx,
          yUpper: yMid - posAmpPx,
          yLower: yMid + negAmpPx,
          yRmsUpper: yMid - rmsAmpPx,
          yRmsLower: yMid + rmsAmpPx,
          isVoiced,
        });
      }

      if (waveSamples.length >= 2) {
        // Pass 1: Subtle baseline vertical excursions for unvoiced/muted trace (silent gaps stay pure dark)
        ctx.save();
        ctx.strokeStyle = hexToRgba(tr.color, isMutedOrUnsoloed ? 0.18 : 0.24);
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        for (let i = 0; i < waveSamples.length; i++) {
          const p = waveSamples[i];
          if (p.posAmpPx > 0.35 || p.negAmpPx > 0.35) {
            const xAligned = Math.round(p.x) + 0.5;
            ctx.moveTo(xAligned, p.yUpper);
            ctx.lineTo(xAligned, p.yLower);
          }
        }
        ctx.stroke();
        ctx.restore();

        if (!isMutedOrUnsoloed) {
          // Pass 2: Voiced Audition Peak Transient Layer — segmented strictly per voiced syllable (never bridges gaps!)
          ctx.save();
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.strokeStyle = coreLineColor;
          ctx.globalAlpha = 0.78;
          ctx.lineWidth = 0.95;
          ctx.beginPath();
          let inPeakRun = false;
          for (let i = 0; i < waveSamples.length; i++) {
            const p = waveSamples[i];
            if (!p.isVoiced) {
              inPeakRun = false;
              continue;
            }
            const nextX =
              i + 1 < waveSamples.length
                ? (p.x + waveSamples[i + 1].x) * 0.5
                : p.x + stepPx * 0.5;
            const flip = (i & 1) === 0;
            if (!inPeakRun) {
              ctx.moveTo(p.x, flip ? p.yUpper : p.yLower);
              ctx.lineTo(nextX, flip ? p.yLower : p.yUpper);
              inPeakRun = true;
            } else {
              ctx.lineTo(p.x, flip ? p.yUpper : p.yLower);
              ctx.lineTo(nextX, flip ? p.yLower : p.yUpper);
            }
          }
          ctx.stroke();
          ctx.restore();

          // Pass 3: Voiced Audition Bright RMS Loudness Core — segmented per contiguous voiced syllable island
          ctx.save();
          let runStart = -1;
          const drawRmsIsland = (sIdx: number, eIdx: number) => {
            if (eIdx > sIdx) {
              ctx.fillStyle = rmsCoreColor;
              ctx.globalAlpha = 0.52;
              ctx.beginPath();
              for (let j = sIdx; j <= eIdx; j++) {
                const pt = waveSamples[j];
                if (j === sIdx) ctx.moveTo(pt.x, pt.yRmsUpper);
                else ctx.lineTo(pt.x, pt.yRmsUpper);
              }
              for (let j = eIdx; j >= sIdx; j--) {
                const pt = waveSamples[j];
                ctx.lineTo(pt.x, pt.yRmsLower);
              }
              ctx.closePath();
              ctx.fill();
            }

            ctx.strokeStyle = rmsCoreColor;
            ctx.globalAlpha = 0.85;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let j = sIdx; j <= eIdx; j++) {
              const pt = waveSamples[j];
              const rx = Math.round(pt.x) + 0.5;
              ctx.moveTo(rx, pt.yRmsUpper);
              ctx.lineTo(rx, pt.yRmsLower);
            }
            ctx.stroke();
          };

          for (let i = 0; i < waveSamples.length; i++) {
            const p = waveSamples[i];
            const rmsActive = p.isVoiced && p.rmsAmpPx >= 0.6;
            if (rmsActive) {
              if (runStart < 0) runStart = i;
            } else if (runStart >= 0) {
              drawRmsIsland(runStart, i - 1);
              runStart = -1;
            }
          }
          if (runStart >= 0) {
            drawRmsIsland(runStart, waveSamples.length - 1);
          }
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;

      // Subtle DAW Auto-Solo Gate Automation Envelope (toned down so it never obscures loudness or gaps)
      if (state.autoSoloMode !== 'off' && gatePoints.length > 2 && !isMutedOrUnsoloed && laneH >= 56) {
        const yOpen = yTop + 4.5;
        const yClosed =
          state.autoSoloMode === 'hard_mute' ? yTop + laneH - 3.5 : yTop + laneH - 7.5;

        const radius = 4;
        const nGate = gatePoints.length;
        let winSum = 0;
        let winLeft = 0;
        let winRight = -1;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.24)';
        ctx.lineWidth = 0.9;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < nGate; i++) {
          const targetLeft = Math.max(0, i - radius);
          const targetRight = Math.min(nGate - 1, i + radius);
          while (winRight < targetRight) {
            winRight++;
            winSum += gatePoints[winRight].open;
          }
          while (winLeft < targetLeft) {
            winSum -= gatePoints[winLeft].open;
            winLeft++;
          }
          const smoothOpen = Math.max(0, Math.min(1, winSum / (winRight - winLeft + 1)));
          const eased = smoothOpen * smoothOpen * (3 - 2 * smoothOpen);
          const gy = yClosed - eased * (yClosed - yOpen);
          if (i === 0) ctx.moveTo(gatePoints[i].x, gy);
          else ctx.lineTo(gatePoints[i].x, gy);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Explicit Manual Single-Track Mute Bands (Delete shortcut mute per track)
      if (showCutMarkers) {
        trackMutedZones.forEach(([mr1, mr2]) => {
          if (mr2 < viewStartRatio || mr1 > viewEndRatio) return;
          const mx0 = Math.max(0, ratioToX(mr1));
          const mx1 = Math.min(W, ratioToX(mr2));
          const mw = Math.max(3, mx1 - mx0);
          const padY = 3;
          const mh = Math.max(8, laneH - padY * 2);

          ctx.save();
          ctx.fillStyle = panoramaCutMode ? 'rgba(24, 24, 27, 0.28)' : 'rgba(24, 24, 27, 0.58)';
          ctx.beginPath();
          ctx.roundRect(mx0, yTop + padY, mw, mh, 3.5);
          ctx.fill();
          ctx.setLineDash([3, 2]);
          ctx.strokeStyle = panoramaCutMode ? 'rgba(148, 163, 184, 0.30)' : 'rgba(161, 161, 170, 0.58)';
          ctx.lineWidth = 1;
          ctx.stroke();

          if (!panoramaCutMode && mw >= 44 && laneH >= 28) {
            ctx.setLineDash([]);
            ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
            ctx.textBaseline = 'middle';
            const badgeTxt = '🔇 静音';
            const btw = Math.min(mw - 6, ctx.measureText(badgeTxt).width + 8);
            ctx.fillStyle = 'rgba(39, 39, 42, 0.92)';
            ctx.beginPath();
            ctx.roundRect(mx0 + 3, yTop + padY + 2, btw, 13, 2.5);
            ctx.fill();
            ctx.fillStyle = '#e4e4e7';
            ctx.fillText(badgeTxt, mx0 + 6, yTop + padY + 8.5);
          }
          ctx.restore();
        });
      }

      // Overlap speech decision markers on secondary tracks (distinct speech vs kept_both)
      if (!panoramaCutMode && secOverlaps.length > 0) {
        for (const ov of secOverlaps) {
          if (ov.r2 < viewStartRatio || ov.r1 > viewEndRatio) continue;
          if (ov.decisionStatus !== 'pending_decision' && ov.decisionStatus !== 'kept_both') {
            continue;
          }
          const ox0 = Math.max(0, ratioToX(ov.r1));
          const ox1 = Math.min(W, ratioToX(ov.r2));
          const ow = Math.max(4, ox1 - ox0);
          const padY = 3;
          const oh = Math.max(8, laneH - padY * 2);
          const isPending = ov.decisionStatus === 'pending_decision';

          ctx.save();
          ctx.fillStyle = isPending
            ? 'rgba(245, 158, 11, 0.14)'
            : 'rgba(16, 185, 129, 0.10)';
          ctx.beginPath();
          ctx.roundRect(ox0, yTop + padY, ow, oh, 3.5);
          ctx.fill();
          ctx.setLineDash([3, 2]);
          ctx.strokeStyle = isPending
            ? 'rgba(251, 191, 36, 0.65)'
            : 'rgba(52, 211, 153, 0.55)';
          ctx.lineWidth = 1;
          ctx.stroke();

          if (ow >= 56 && laneH >= 28) {
            ctx.setLineDash([]);
            ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
            ctx.textBaseline = 'middle';
            const badgeTxt = isPending ? '⚡ 不同发言·待决策' : '✓ 保留双人';
            const btw = Math.min(ow - 6, ctx.measureText(badgeTxt).width + 8);
            ctx.fillStyle = isPending
              ? 'rgba(120, 53, 15, 0.90)'
              : 'rgba(6, 78, 59, 0.90)';
            ctx.beginPath();
            ctx.roundRect(ox0 + 3, yTop + padY + 2, btw, 13, 2.5);
            ctx.fill();
            ctx.fillStyle = isPending ? '#fde68a' : '#a7f3d0';
            ctx.fillText(badgeTxt, ox0 + 6, yTop + padY + 8.5, Math.max(8, btw - 6));
          }
          ctx.restore();
        }
      }
    });

    // 4a-bgm. 统一等价 BGM 轨道（所有 BGM 片段均可拖动位置、前后拖动截取、超出片尾自动延长）
    bgmClipHitBoxesRef.current = [];
    if (hasBgmTrack) {
      const bgmLaneIdx = speakerTracks.length;
      const { yTop, laneH: bgmH } = getLaneBounds(bgmLaneIdx);
      const yMid = yTop + bgmH / 2;
      const maxHalfAmp = Math.max(4, bgmH * 0.40);
      const bgmColor = '#06b6d4';

      if (bgmLaneIdx % 2 === 1) {
        ctx.fillStyle = 'rgba(6, 182, 212, 0.02)';
        ctx.fillRect(0, yTop, W, bgmH);
      }

      ctx.strokeStyle = 'rgba(6, 182, 212, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yTop) + 0.5);
      ctx.lineTo(W, Math.round(yTop) + 0.5);
      ctx.stroke();

      ctx.strokeStyle = hexToRgba(bgmColor, isBgmDimmed ? 0.08 : 0.22);
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yMid) + 0.5);
      ctx.lineTo(W, Math.round(yMid) + 0.5);
      ctx.stroke();

      const clipPadY = 2;
      const clipH = Math.max(6, bgmH - clipPadY * 2);

      const coldClipWindows =
        state.coldOpenEnabled && state.highlights.length > 0
          ? resolveColdOpenClipWindows(state.highlights, resolveEffectiveHighlightGapSec(state))
          : [];
      const bgmVoiceWindows = buildBgmVoiceWindows({
        coldOpenEnabled: Boolean(state.coldOpenEnabled),
        coldClipWindows,
        introVoiceoverEnabled:
          Boolean(state.introVoiceover?.enabled) &&
          Boolean(state.introVoiceover?.audioUrl || state.introVoiceover?.filePath),
        introVoiceoverStartSec: timeline.introVoiceoverStartSec ?? timeline.coldOpenDurationSec,
        introVoiceoverDurationSec: timeline.introVoiceoverDurationSec,
        prefixDurationSec: timeline.prefixDurationSec,
        editedBodyDurationSec: timeline.editedBodyDurationSec,
      });

      const clipPalette = ['#06b6d4', '#10b981', '#8b5cf6', '#f59e0b'];
      effectiveBgmClips.forEach((clip, idx) => {
        const isDraggingThis = draftBgmClip?.clipId === clip.id;
        const cStart = isDraggingThis ? draftBgmClip.startOffsetSec : Math.max(0, clip.startOffsetSec ?? 0);
        const cDur = isDraggingThis ? draftBgmClip.durationSec : computeBgmClipDurationSec(clip);
        const cEnd = cStart + cDur;
        if (cEnd <= cStart) return;

        const r0 = totalSec > 0 ? cStart / totalSec : 0;
        const r1 = totalSec > 0 ? Math.min(1.0, cEnd / totalSec) : 0;
        const rawX0 = ratioToX(r0);
        const rawX1 = ratioToX(r1);
        bgmClipHitBoxesRef.current.push({
          clip,
          x0: rawX0,
          x1: rawX1,
          startSec: cStart,
          durSec: cDur,
        });

        if (r1 < viewStartRatio || r0 > viewEndRatio) return;

        const cx0 = Math.max(0, rawX0);
        const cx1 = Math.min(W, rawX1);
        const cw = cx1 - cx0;
        if (cw <= 2) return;

        const color = clipPalette[idx % clipPalette.length];
        const isDimmed = Boolean(clip.muted || (anySolo && !clip.solo));
        const isHovered = hoveredBgmClipIdRef.current === clip.id;

        ctx.save();
        ctx.fillStyle = hexToRgba(color, isDimmed ? 0.02 : isHovered || isDraggingThis ? 0.14 : 0.07);
        ctx.beginPath();
        ctx.roundRect(cx0, yTop + clipPadY, cw, clipH, 4);
        ctx.fill();

        ctx.strokeStyle = hexToRgba(color, isDimmed ? 0.12 : isHovered || isDraggingThis ? 0.85 : 0.45);
        ctx.lineWidth = isHovered || isDraggingThis ? 1.2 : 0.9;
        ctx.stroke();

        if (!isDimmed && cw > 6) {
          ctx.fillStyle = hexToRgba(color, 0.65);
          ctx.beginPath();
          ctx.roundRect(cx0 + 0.5, yTop + clipPadY, cw - 1, 1.5, [3, 3, 0, 0]);
          ctx.fill();
        }

        const fadeInSec = (clip.fadeInMs ?? 800) / 1000;
        const fadeOutSec = (clip.fadeOutMs ?? 800) / 1000;
        const peaks = clip.peaks ?? [];
        const hasPeaks = peaks.length >= 16;

        ctx.strokeStyle = hexToRgba(color, isDimmed ? 0.16 : 0.44);
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        for (let x = Math.max(0, cx0); x <= Math.min(W, cx1); x += stepPx) {
          const normR = Math.max(0, Math.min(1, xToRatio(x)));
          const tSec = normR * totalSec;
          if (tSec < cStart || tSec > cEnd) continue;

          const localT = tSec - cStart;
          const clipSpan = Math.max(0.1, cEnd - cStart);
          let fadeFactor = 1.0;
          if (fadeInSec > 0 && localT < fadeInSec) {
            fadeFactor = Math.sin((Math.max(0, localT / fadeInSec) * Math.PI) / 2);
          }
          if (fadeOutSec > 0 && localT > clipSpan - fadeOutSec) {
            fadeFactor = Math.min(
              fadeFactor,
              Math.sin((Math.max(0, (clipSpan - localT) / fadeOutSec) * Math.PI) / 2)
            );
          }

          const duckEnabled = clip.duckingEnabled !== false;
          const clipDuckDb =
            typeof clip.duckDb === 'number' && Number.isFinite(clip.duckDb)
              ? clip.duckDb
              : state.bgmDuckDb ?? -18;
          const duckRatio = Math.max(0.05, Math.pow(10, clipDuckDb / 20));
          const duckFactor = duckEnabled
            ? computeIntroBgmDuckMultiplier(
                tSec,
                bgmVoiceWindows,
                fadeInSec,
                fadeOutSec,
                duckRatio
              )
            : 1.0;
          const gain = fadeFactor * duckFactor;
          let ampNorm = 0;
          if (hasPeaks) {
            const pIdx = Math.min(
              peaks.length - 1,
              Math.max(0, Math.floor(((localT % clipSpan) / clipSpan) * peaks.length))
            );
            ampNorm = peaks[pIdx] * gain;
          } else {
            const kick = 0.55 + 0.35 * Math.abs(Math.sin(localT * 4.5 * Math.PI));
            ampNorm = 0.45 * kick * gain;
          }
          const ampPx = ampNorm * maxHalfAmp;
          if (ampPx > 0.4) {
            const xa = Math.round(x) + 0.5;
            ctx.moveTo(xa, yMid - ampPx);
            ctx.lineTo(xa, yMid + ampPx);
          }
        }
        ctx.stroke();

        if (cw >= 64 && bgmH >= 22) {
          ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.fillStyle = isDimmed ? '#a1a1aa' : '#e0f2fe';
          const shortName = clip.fileName.length > 14 ? `${clip.fileName.slice(0, 12)}…` : clip.fileName;
          ctx.fillText(
            `🎵 #${idx + 1} ${shortName} @${cStart.toFixed(1)}s · ${cDur.toFixed(1)}s`,
            cx0 + 8,
            yTop + clipPadY + 9
          );
        }

        const drawBgmHandle = (hx: number, active: boolean) => {
          ctx.fillStyle = active ? '#fde047' : color;
          ctx.beginPath();
          ctx.roundRect(Math.round(hx) - 2.5, yTop + clipPadY, 5, clipH, 2);
          ctx.fill();
          ctx.fillStyle = '#09090b';
          ctx.fillRect(Math.round(hx) - 1, yTop + clipPadY + clipH / 2 - 4, 0.9, 8);
          ctx.fillRect(Math.round(hx) + 0.5, yTop + clipPadY + clipH / 2 - 4, 0.9, 8);
        };
        if (r0 >= viewStartRatio && rawX0 >= -4 && rawX0 <= W + 4) {
          drawBgmHandle(rawX0, isHovered && hoverZoneRef.current === 'bgm_clip_left');
        }
        if (r1 <= viewEndRatio && rawX1 >= -4 && rawX1 <= W + 4) {
          drawBgmHandle(rawX1, isHovered && hoverZoneRef.current === 'bgm_clip_right');
        }
        ctx.restore();
      });
    }

    // 4a-bis. 剪辑处标注：受工具栏 showCutMarkers 开关统一控制；全景模式轻量展示「已剪辑覆盖带 + 顶边刻度」，放大精剪时展示精确接缝与胶囊
    cutBadgeHitBoxesRef.current = [];
    let lastGlobalBadgeRightX = -999;
    const lastLaneBadgeRightX = new Float64Array(Math.max(1, speakerTracks.length)).fill(-999);
    const drawnSeamXs: number[] = [];

    const drawMarkerPill = (
      centerX: number,
      py: number,
      label: string,
      accentColor: string,
      isHighlighted = false
    ): { px: number; pillW: number; pillH: number } => {
      ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const lw = ctx.measureText(label).width;
      const dotR = 2;
      const pillW = lw + 14;
      const pillH = 14;
      const px = Math.min(W - pillW - 4, Math.max(2, centerX - pillW / 2));

      ctx.fillStyle = isHighlighted ? accentColor : 'rgba(9, 12, 18, 0.88)';
      ctx.beginPath();
      ctx.roundRect(px, py, pillW, pillH, 4);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(accentColor, isHighlighted ? 1 : 0.78);
      ctx.lineWidth = isHighlighted ? 1.25 : 0.9;
      ctx.stroke();

      ctx.fillStyle = isHighlighted ? '#09090b' : accentColor;
      ctx.beginPath();
      ctx.arc(px + 6, py + pillH / 2, dotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isHighlighted ? '#09090b' : '#f4f4f5';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 10.5, py + pillH / 2 + 0.5);
      return { px, pillW, pillH };
    };

    const cutMarkerMode = resolveCutMarkerRenderMode(
      showCutMarkers,
      cutOverviewActive,
      cutPoints.length
    );
    if (cutMarkerMode === 'overview') {
      const speakerLaneIdxMap = new Map<string, number>();
      speakerTracks.forEach((tr, i) => speakerLaneIdxMap.set(tr.id, i));

      const filteredCuts = cutPoints.filter(
        (cut) => !(cutOverviewActive && cutCategoryFilter !== 'all' && cut.category !== cutCategoryFilter)
      );

      if (panoramaCutMode) {
        const bandH = 4;
        // 1. 顶部全片极浅基准底轨，衬托未剪辑空白区域
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
        ctx.fillRect(0, RULER_H, W, bandH);

        // 2. 柔和的「已剪辑覆盖带」，一眼分辨哪些区域已剪辑、哪些区域仍未剪辑
        const mergeGapSec = Math.min(45, Math.max(10, visibleSec * 0.015));
        const coverageBands = computeEditedCoverageBands(
          filteredCuts,
          totalSec,
          bodyOffsetSec,
          mergeGapSec
        );
        coverageBands.forEach((band) => {
          if (band.endRatio < viewStartRatio || band.startRatio > viewEndRatio) return;
          const bx0 = Math.max(0, ratioToX(band.startRatio));
          const bx1 = Math.min(W, ratioToX(band.endRatio));
          const bw = Math.max(2, bx1 - bx0);
          ctx.fillStyle = 'rgba(52, 211, 153, 0.36)';
          ctx.fillRect(bx0, RULER_H, bw, bandH);
          ctx.fillStyle = 'rgba(110, 231, 183, 0.55)';
          ctx.fillRect(bx0, RULER_H, bw, 1);
        });
        ctx.restore();

        // 3. 逐条绘制轻量顶部刻度与极轻细线；仅当前选中项高亮显示定位框与胶囊
        filteredCuts.forEach((cut) => {
          const meta = CUT_CATEGORY_META[cut.category];
          const isInspected = inspectedCutId === cut.id;
          const { startSec, endSec, isSpan } = computeTimelineCutIntervalSec(cut, bodyOffsetSec);
          const r1 = Math.max(0, Math.min(1, startSec / totalSec));
          const r2 = Math.max(r1, Math.min(1, endSec / totalSec));
          if (r2 < viewStartRatio - 0.02 || r1 > viewEndRatio + 0.02) return;

          const x1Raw = ratioToX(r1);
          const x2Raw = ratioToX(r2);
          const tickW = isSpan ? Math.max(2, x2Raw - x1Raw) : 1.5;
          const tickX = isSpan ? x1Raw : Math.round(x1Raw) - 0.5;

          let zoneTop = RULER_H + bandH;
          let zoneH = Math.max(1, speakerAreaBottom - zoneTop);
          if (cut.category === 'track_mute') {
            const laneIdx = speakerLaneIdxMap.get(cut.speakerId);
            if (laneIdx !== undefined) {
              zoneTop = Math.max(RULER_H + bandH, RULER_H + laneIdx * speakerLaneH + 1);
              zoneH = Math.max(1, RULER_H + (laneIdx + 1) * speakerLaneH - 1 - zoneTop);
            }
          }

          ctx.save();
          // 顶部 4px 精准分类刻度
          ctx.fillStyle = hexToRgba(meta.color, isInspected ? 1.0 : 0.78);
          ctx.fillRect(tickX, RULER_H, tickW, bandH);

          if (isInspected) {
            const spanW = isSpan ? Math.max(6, x2Raw - x1Raw) : 6;
            const boxX = isSpan ? x1Raw : x1Raw - 3;
            ctx.fillStyle = hexToRgba(meta.color, 0.24);
            ctx.fillRect(boxX, zoneTop, spanW, zoneH);
            ctx.strokeStyle = hexToRgba(meta.color, 0.98);
            ctx.lineWidth = 1.5;
            if (isSpan) {
              ctx.strokeRect(boxX + 0.5, zoneTop + 0.5, Math.max(1, spanW - 1), Math.max(1, zoneH - 1));
            } else {
              ctx.beginPath();
              ctx.moveTo(Math.round(x1Raw) + 0.5, zoneTop);
              ctx.lineTo(Math.round(x1Raw) + 0.5, zoneTop + zoneH);
              ctx.stroke();
            }

            if (x1Raw >= 4 && x1Raw <= W - 12) {
              const cutLabel = `✂️ ${meta.shortLabel}`;
              ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
              const lw = ctx.measureText(cutLabel).width;
              const pillW = lw + 8;
              const pillH = 14;
              const px = Math.min(W - pillW - 4, Math.max(2, (isSpan ? x1Raw + spanW / 2 : x1Raw) - pillW / 2));
              const py = RULER_H + 5;
              ctx.fillStyle = meta.color;
              ctx.beginPath();
              ctx.roundRect(px, py, pillW, pillH, 3);
              ctx.fill();
              ctx.strokeStyle = hexToRgba(meta.color, 1);
              ctx.lineWidth = 1.25;
              ctx.stroke();
              ctx.fillStyle = '#09090b';
              ctx.textBaseline = 'middle';
              ctx.fillText(cutLabel, px + 4, py + pillH / 2 + 0.5);
              cutBadgeHitBoxesRef.current.push({
                x1: Math.min(px - 2, tickX - 2),
                y1: RULER_H,
                x2: Math.max(px + pillW + 2, tickX + tickW + 2),
                y2: py + pillH + 2,
                editedSec: startSec,
                cutId: cut.id,
              });
            } else {
              cutBadgeHitBoxesRef.current.push({
                x1: tickX - 3,
                y1: RULER_H,
                x2: Math.max(tickX + 3, tickX + tickW + 3),
                y2: RULER_H + 10,
                editedSec: startSec,
                cutId: cut.id,
              });
            }
          } else {
            if (isSpan) {
              ctx.fillStyle = hexToRgba(meta.color, 0.06);
              ctx.fillRect(x1Raw, zoneTop, Math.max(2, x2Raw - x1Raw), zoneH);
            } else {
              ctx.strokeStyle = hexToRgba(meta.color, 0.18);
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(Math.round(x1Raw) + 0.5, zoneTop);
              ctx.lineTo(Math.round(x1Raw) + 0.5, zoneTop + zoneH);
              ctx.stroke();
            }
            cutBadgeHitBoxesRef.current.push({
              x1: tickX - 3,
              y1: RULER_H,
              x2: Math.max(tickX + 3, tickX + tickW + 3),
              y2: RULER_H + 10,
              editedSec: startSec,
              cutId: cut.id,
            });
          }
          ctx.restore();
        });
      } else {
        filteredCuts.forEach((cut) => {
          const meta = CUT_CATEGORY_META[cut.category];
          const isInspected = inspectedCutId === cut.id;
          const { startSec, endSec, isSpan } = computeTimelineCutIntervalSec(cut, bodyOffsetSec);
          const r1 = Math.max(0, Math.min(1, startSec / totalSec));
          const r2 = Math.max(r1, Math.min(1, endSec / totalSec));
          if (r2 < viewStartRatio - 0.02 || r1 > viewEndRatio + 0.02) return;

          const x1Raw = ratioToX(r1);
          const x2Raw = ratioToX(r2);
          const snapX = Math.round(x1Raw) + 0.5;
          const spanW = isSpan ? Math.max(2, x2Raw - x1Raw) : 0;
          const boxX = isSpan ? x1Raw : snapX - 2;
          const hitW = isSpan ? Math.max(4, spanW) : 4;
          const centerX = isSpan ? x1Raw + spanW / 2 : snapX;

          let zoneTop = RULER_H + 1;
          let zoneH = Math.max(1, speakerAreaH - 2);
          let trackLaneIdx: number | undefined;
          if (cut.category === 'track_mute') {
            trackLaneIdx = speakerLaneIdxMap.get(cut.speakerId);
            if (trackLaneIdx !== undefined) {
              zoneTop = RULER_H + trackLaneIdx * speakerLaneH + 1;
              zoneH = Math.max(1, speakerLaneH - 2);
            }
          }

          ctx.save();
          if (isSpan) {
            // 1. 区间着色填充（轻柔透明，不遮挡波形）
            ctx.fillStyle = hexToRgba(meta.color, isInspected ? 0.22 : 0.10);
            ctx.fillRect(x1Raw, zoneTop, spanW, zoneH);

            // 2. 顶部色标条 + 左右边界线（替代厚重四边框）
            ctx.fillStyle = hexToRgba(meta.color, isInspected ? 1.0 : 0.88);
            ctx.fillRect(x1Raw, RULER_H, spanW, 2.5);

            ctx.strokeStyle = hexToRgba(meta.color, isInspected ? 0.96 : 0.65);
            ctx.lineWidth = isInspected ? 1.5 : 1.0;
            ctx.beginPath();
            ctx.moveTo(Math.round(x1Raw) + 0.5, zoneTop);
            ctx.lineTo(Math.round(x1Raw) + 0.5, zoneTop + zoneH);
            ctx.moveTo(Math.round(x1Raw + spanW) + 0.5, zoneTop);
            ctx.lineTo(Math.round(x1Raw + spanW) + 0.5, zoneTop + zoneH);
            ctx.stroke();
          } else {
            // 0 秒剪辑接缝：精确像素对齐的细线 + 顶部倒三角锚点
            if (isInspected) {
              ctx.fillStyle = hexToRgba(meta.color, 0.18);
              ctx.fillRect(snapX - 2, zoneTop, 4, zoneH);
            }
            ctx.strokeStyle = hexToRgba(meta.color, isInspected ? 0.98 : 0.72);
            ctx.lineWidth = isInspected ? 1.75 : 1.05;
            if (!isInspected) ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(snapX, RULER_H + 1);
            ctx.lineTo(snapX, zoneTop + zoneH);
            ctx.stroke();
            ctx.setLineDash([]);

            // 顶部精确倒三角指针
            ctx.fillStyle = hexToRgba(meta.color, isInspected ? 1.0 : 0.9);
            ctx.beginPath();
            ctx.moveTo(snapX - 3, RULER_H);
            ctx.lineTo(snapX + 3, RULER_H);
            ctx.lineTo(snapX, RULER_H + 4.5);
            ctx.closePath();
            ctx.fill();
          }

          // 3. 统一微胶囊（单轨静音画在对应轨道内，其余画在全局顶行）
          const isLaneScoped = cut.category === 'track_mute' && trackLaneIdx !== undefined;
          const lastBadgeRight = isLaneScoped
            ? lastLaneBadgeRightX[trackLaneIdx!]
            : lastGlobalBadgeRightX;
          if (centerX >= 4 && centerX <= W - 12 && centerX > lastBadgeRight + 4) {
            const cutLabel = visibleSec <= 90 ? meta.shortLabel : '剪辑';
            const py = isLaneScoped ? zoneTop + 3 : RULER_H + 5;
            const { px, pillW, pillH } = drawMarkerPill(centerX, py, cutLabel, meta.color, isInspected);
            if (isLaneScoped) {
              lastLaneBadgeRightX[trackLaneIdx!] = px + pillW;
            } else {
              lastGlobalBadgeRightX = px + pillW;
            }
            cutBadgeHitBoxesRef.current.push({
              x1: Math.min(px - 2, boxX),
              y1: py - 2,
              x2: Math.max(px + pillW + 2, boxX + hitW),
              y2: py + pillH + 2,
              editedSec: startSec,
              cutId: cut.id,
            });
          } else {
            cutBadgeHitBoxesRef.current.push({
              x1: boxX,
              y1: zoneTop,
              x2: boxX + hitW,
              y2: zoneTop + 20,
              editedSec: startSec,
              cutId: cut.id,
            });
          }
          ctx.restore();
        });
      }
    } else if (cutMarkerMode === 'standard') {
      timelineZones.cutSeams.forEach((seam) => {
        if (seam.ratio < viewStartRatio || seam.ratio > viewEndRatio) return;
        const sx = ratioToX(seam.ratio);
        const snapX = Math.round(sx) + 0.5;
        drawnSeamXs.push(snapX);
        ctx.save();
        if (panoramaCutMode) {
          ctx.fillStyle = 'rgba(52, 211, 153, 0.72)';
          ctx.fillRect(Math.round(sx) - 0.5, RULER_H, 1.5, 4);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.20)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(snapX, RULER_H + 4);
          ctx.lineTo(snapX, speakerAreaBottom);
          ctx.stroke();
          ctx.restore();
          return;
        }
        const halfSeamPx = Math.max(
          2,
          Math.min(28, ((0.036 / 2) / Math.max(0.05, visibleSec)) * W)
        );
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(snapX, RULER_H + 1);
        ctx.lineTo(snapX, speakerAreaBottom - 1);
        ctx.stroke();
        ctx.setLineDash([]);

        // 顶部精确倒三角锚点
        ctx.fillStyle = 'rgba(52, 211, 153, 0.92)';
        ctx.beginPath();
        ctx.moveTo(snapX - 3, RULER_H);
        ctx.lineTo(snapX + 3, RULER_H);
        ctx.lineTo(snapX, RULER_H + 4.5);
        ctx.closePath();
        ctx.fill();

        if (visibleSec <= 45) {
          ctx.fillStyle = 'rgba(16, 185, 129, 0.10)';
          ctx.fillRect(snapX - halfSeamPx, RULER_H + 1, halfSeamPx * 2, speakerAreaH - 2);
          const envBot = speakerAreaBottom - 3;
          const envTop = Math.max(RULER_H + 4, speakerAreaBottom - Math.min(16, speakerAreaH - 4));
          ctx.strokeStyle = 'rgba(110, 231, 183, 0.78)';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(snapX - halfSeamPx, envTop);
          ctx.quadraticCurveTo(snapX, envTop, snapX + halfSeamPx, envBot);
          ctx.moveTo(snapX - halfSeamPx, envBot);
          ctx.quadraticCurveTo(snapX, envTop, snapX + halfSeamPx, envTop);
          ctx.stroke();
        }

        if (snapX >= 6 && snapX <= W - 18 && snapX > lastGlobalBadgeRightX + 6) {
          const py = RULER_H + 5;
          const { px, pillW, pillH } = drawMarkerPill(snapX, py, '剪辑', '#34d399', false);
          lastGlobalBadgeRightX = px + pillW;
          cutBadgeHitBoxesRef.current.push({
            x1: px - 2,
            y1: py - 2,
            x2: px + pillW + 2,
            y2: py + pillH + 2,
            editedSec: seam.editedSec,
          });
        }
        ctx.restore();
      });
    }

    // 4b. High-Zoom Precision Word Boundaries, Silence Labels & Ripple-Cut Seam Indicators (visibleSec <= 45s)
    if (visibleSec <= 45 && timeline.mappedTokens.length > 0) {
      const viewStartSec = viewStartRatio * totalSec;
      const viewEndSec = viewEndRatio * totalSec;
      const laneIndexBySpeaker = new Map<string, number>();
      speakerTracks.forEach((tr, idx) => laneIndexBySpeaker.set(tr.id, idx));
      const rightSafeX = laneH >= 58 && W >= 240 ? W - 28 : W - 3;

      // Binary search first mapped token intersecting [viewStartSec, viewEndSec]
      const arr = timeline.mappedTokens;
      let lo = 0;
      let hi = arr.length - 1;
      let startIdx = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid].editedEndSec < viewStartSec) {
          lo = mid + 1;
          startIdx = lo;
        } else {
          hi = mid - 1;
        }
      }

      let lastCutSeamX = -999;
      const lastWordPillRightByLane = new Float64Array(speakerTracks.length).fill(-999);
      ctx.save();

      for (let k = Math.max(0, startIdx - 1); k < arr.length; k++) {
        const m = arr[k];
        if (m.editedStartSec > viewEndSec) break;
        if (m.editedEndSec < viewStartSec) continue;

        if (m.token.deleted) {
          if (cutMarkerMode === 'standard') {
            const cutX = Math.round(ratioToX(m.editedStartSec / totalSec)) + 0.5;
            const overlapsRenderedSeam = drawnSeamXs.some((sx) => Math.abs(sx - cutX) < 10);
            if (
              !overlapsRenderedSeam &&
              cutX >= 0 &&
              cutX <= W &&
              Math.abs(cutX - lastCutSeamX) >= 6
            ) {
              lastCutSeamX = cutX;
              ctx.save();
              ctx.setLineDash([2, 3]);
              ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(cutX, RULER_H + 1);
              ctx.lineTo(cutX, speakerAreaBottom);
              ctx.stroke();
              ctx.setLineDash([]);
              if (cutX >= 6 && cutX <= W - 18 && cutX > lastGlobalBadgeRightX + 6) {
                const py = RULER_H + 5;
                const { px, pillW, pillH } = drawMarkerPill(cutX, py, '剪辑', '#22d3ee', false);
                lastGlobalBadgeRightX = px + pillW;
                cutBadgeHitBoxesRef.current.push({
                  x1: px - 2,
                  y1: py - 2,
                  x2: px + pillW + 2,
                  y2: py + pillH + 2,
                  editedSec: m.editedStartSec,
                });
              }
              ctx.restore();
            }
          }
          continue;
        }

        const x0 = ratioToX(m.editedStartSec / totalSec);
        const x1 = ratioToX(m.editedEndSec / totalSec);
        const tokW = x1 - x0;
        if (tokW < 4) continue;

        if (m.token.type === 'silence') {
          if ((wordTimelineMode || visibleSec <= 28) && tokW >= 38 && laneH >= 46) {
            const silLaneIdx = laneIndexBySpeaker.get(m.speakerId) ?? 0;
            const ySilTop = RULER_H + silLaneIdx * laneH;
            const silY = ySilTop + laneH - 17;
            const cx = Math.max(20, Math.min(rightSafeX - 18, (Math.max(0, x0) + Math.min(W, x1)) / 2));
            const silLabel =
              m.token.durationSec < 1
                ? `⏸ ${Math.round(m.token.durationSec * 1000)}ms`
                : `⏸ ${m.token.durationSec.toFixed(2)}s`;
            ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textBaseline = 'middle';
            const stw = ctx.measureText(silLabel).width;
            if (stw + 8 <= tokW) {
              ctx.fillStyle = 'rgba(24, 24, 27, 0.84)';
              ctx.beginPath();
              ctx.roundRect(cx - (stw + 8) / 2, silY, stw + 8, 14, 3);
              ctx.fill();
              ctx.fillStyle = 'rgba(161, 161, 170, 0.9)';
              ctx.fillText(silLabel, cx - stw / 2, silY + 7);
            }
          }
          continue;
        }
      }

      // Word/Character ticks & collision-free pills inside track lanes at >=100x, else phrase captions
      if (wordTimelineMode) {
        for (let idx = 0; idx < visibleWordAnnotations.length; idx++) {
          const ann = visibleWordAnnotations[idx];
          const spLaneIdx = laneIndexBySpeaker.get(ann.speakerId);
          if (spLaneIdx === undefined || spLaneIdx < 0 || spLaneIdx >= speakerTracks.length) {
            continue;
          }
          const yLaneTop = RULER_H + spLaneIdx * laneH;
          const x0 = ratioToX(ann.editedStartSec / totalSec);
          const x1 = ratioToX(ann.editedEndSec / totalSec);

          if (x0 >= 0 && x0 <= W) {
            ctx.save();
            if (ann.isSubCharSplit) {
              ctx.setLineDash([2, 2]);
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
            } else {
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
            }
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(x0) + 0.5, yLaneTop + 4);
            ctx.lineTo(Math.round(x0) + 0.5, yLaneTop + laneH - 4);
            ctx.stroke();
            ctx.restore();
          }

          if (laneH >= 40) {
            const clippedLeft = Math.max(2, x0 + 2, lastWordPillRightByLane[spLaneIdx] + 2);
            const spanReachX = Math.max(x0 + 4, x1 - 4);
            const availW = rightSafeX - clippedLeft;
            if (clippedLeft < spanReachX && availW >= 12) {
              const rawTxt = ann.isSubwordTrimmed ? `${ann.text}⚡` : ann.text;
              ctx.save();
              ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
              ctx.textBaseline = 'middle';
              const tWidth = ctx.measureText(rawTxt).width;
              const pillW = Math.min(availW, tWidth + 8);
              ctx.beginPath();
              ctx.rect(clippedLeft - 1, yLaneTop + 2, pillW + 2, 18);
              ctx.clip();
              ctx.fillStyle = 'rgba(9, 9, 11, 0.84)';
              ctx.beginPath();
              ctx.roundRect(clippedLeft, yLaneTop + 3, pillW, 16.5, 3.5);
              ctx.fill();
              ctx.fillStyle = ann.isFiller ? '#fde68a' : '#f4f4f5';
              ctx.fillText(rawTxt, clippedLeft + 4, yLaneTop + 11.5);
              ctx.restore();
              lastWordPillRightByLane[spLaneIdx] = clippedLeft + pillW;
            }
          }
        }
      } else if (laneH >= 40) {
        ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'middle';
        speakerTracks.forEach((tr, spIdx) => {
          const captions = timelineZones.clipCaptionsBySpeaker[tr.id] ?? [];
          const yLaneTop = RULER_H + spIdx * laneH;
          let lastCapRightX = -999;
          captions.forEach((cap) => {
            if (cap.r2 < viewStartRatio || cap.r1 > viewEndRatio) return;
            const x0 = Math.max(2, ratioToX(cap.r1), lastCapRightX + 4);
            const x1 = Math.min(rightSafeX, ratioToX(cap.r2));
            const availW = x1 - x0;
            if (availW < 44) return;

            ctx.save();
            const measuredW = ctx.measureText(cap.text).width;
            const pillW = Math.min(availW - 2, measuredW + 12);
            ctx.beginPath();
            ctx.rect(x0, yLaneTop + 2, pillW + 2, 18);
            ctx.clip();
            ctx.fillStyle = 'rgba(9, 9, 11, 0.82)';
            ctx.beginPath();
            ctx.roundRect(x0 + 1, yLaneTop + 3, pillW, 16.5, 3.5);
            ctx.fill();
            ctx.strokeStyle = hexToRgba(tr.color, 0.42);
            ctx.lineWidth = 0.75;
            ctx.stroke();
            ctx.fillStyle = '#f4f4f5';
            ctx.fillText(cap.text, x0 + 6, yLaneTop + 11.5);
            ctx.restore();
            lastCapRightX = x0 + 1 + pillW;
          });
        });
      }

      ctx.restore();
    }

    // 5. Bleep Redaction Caution Bands (精确对齐主音轨区域，不遮挡顶部标尺与底部 BGM)
    timelineZones.bleepRanges.forEach(([r1, r2]) => {
      if (r2 < viewStartRatio || r1 > viewEndRatio) return;
      const rawX0 = ratioToX(r1);
      const rawX1 = ratioToX(r2);
      const rawW = rawX1 - rawX0;
      const centerX = (rawX0 + rawX1) / 2;
      const drawX0 = rawW < 3 ? centerX - 1.5 : Math.max(0, rawX0);
      const drawX1 = rawW < 3 ? centerX + 1.5 : Math.min(W, rawX1);
      const drawW = Math.max(1, drawX1 - drawX0);
      const zoneTop = RULER_H + 1;
      const zoneH = Math.max(1, speakerAreaH - 2);

      ctx.save();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(drawX0, zoneTop, drawW, zoneH);

      // 顶部 2.5px 琥珀色标条
      ctx.fillStyle = 'rgba(245, 158, 11, 0.92)';
      ctx.fillRect(drawX0, RULER_H, drawW, 2.5);

      // 左右边界实线（仅在视口内绘制）
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (rawX0 >= 0 && rawX0 <= W) {
        const lx = Math.round(rawX0) + 0.5;
        ctx.moveTo(lx, zoneTop);
        ctx.lineTo(lx, zoneTop + zoneH);
      }
      if (rawX1 >= 0 && rawX1 <= W && rawW >= 3) {
        const rx = Math.round(rawX1) + 0.5;
        ctx.moveTo(rx, zoneTop);
        ctx.lineTo(rx, zoneTop + zoneH);
      }
      ctx.stroke();

      // 消音微胶囊置于主音轨顶部安全区（不侵入时间标尺）
      if (centerX >= 4 && centerX <= W - 12 && centerX > lastGlobalBadgeRightX + 4) {
        const py = RULER_H + 5;
        if (drawW >= 28) {
          const { px, pillW } = drawMarkerPill(centerX, py, '消音', '#f59e0b', false);
          lastGlobalBadgeRightX = px + pillW;
        } else {
          const dotX = Math.min(W - 6, Math.max(6, centerX));
          ctx.fillStyle = 'rgba(9, 12, 18, 0.88)';
          ctx.beginPath();
          ctx.arc(dotX, py + 7, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(dotX, py + 7, 2.2, 0, Math.PI * 2);
          ctx.fill();
          lastGlobalBadgeRightX = dotX + 5;
        }
      }
      ctx.restore();
    });

    ctx.restore();
    baseCacheMetaRef.current = {
      viewStartRatio,
      zoom,
      viewportW,
      cacheW: W,
      dpr,
    };
    drawOverlayRef.current();
  }, [
    canvasMetrics,
    speakerTracks,
    trackCalibrations,
    anySolo,
    state.loudnessAligned,
    state.autoSoloMode,
    state.duckAttenuationDb,
    state.recordingMode,
    state.coldOpenEnabled,
    state.highlights,
    timeline,
    timelineZones,
    totalSec,
    bodyOffsetSec,
    zoom,
    viewStartRatio,
    wordTimelineMode,
    hasTwoBandRuler,
    rulerHeightPx,
    visibleWordAnnotations,
    showCutMarkers,
    cutOverviewActive,
    cutCategoryFilter,
    inspectedCutId,
    cutPoints,
    hasBgmTrack,
    effectiveBgmClips,
    draftBgmClip,
    isBgmDimmed,
  ]);

  const minDragRatioSpan = Math.max(0.01 / totalSec, 0.004 / zoom);
  const hasValidRange =
    selStartRatio !== null &&
    selEndRatio !== null &&
    Math.abs(selEndRatio - selStartRatio) > minDragRatioSpan;

  const rangeStartSec = hasValidRange ? Math.min(selStartRatio!, selEndRatio!) * totalSec : 0;
  const rangeEndSec = hasValidRange ? Math.max(selStartRatio!, selEndRatio!) * totalSec : 0;
  const rangeSpanSec = rangeEndSec - rangeStartSec;

  useEffect(() => {
    const prevMode = prevSelectionModeRef.current;
    prevSelectionModeRef.current = selectionMode;
    if (prevMode !== 'snap' && selectionMode === 'snap' && hasValidRange && totalSec > 0) {
      const [snappedStartSec, snappedEndSec] = snapRangeToWordGaps(
        rangeStartSec,
        rangeEndSec,
        wordGapSnapPoints,
        minDragRatioSpan * totalSec
      );
      setSelStartRatio(snappedStartSec / totalSec);
      setSelEndRatio(snappedEndSec / totalSec);
    }
  }, [selectionMode, hasValidRange, totalSec, rangeStartSec, rangeEndSec, wordGapSnapPoints, minDragRatioSpan]);
  const effectiveTargetLaneIdx = hoverLaneIdx ?? selLaneIdx;
  const targetTrack = speakerTracks[effectiveTargetLaneIdx] ?? speakerTracks[selLaneIdx];

  const selectedTokensSpanSec = useMemo<{ startSec: number; endSec: number } | null>(() => {
    if (!selectedTokenIds || selectedTokenIds.size === 0) return null;
    let minS = Number.POSITIVE_INFINITY;
    let maxE = 0;
    for (const m of timeline.mappedTokens) {
      if (!m.token.deleted && selectedTokenIds.has(m.tokenId)) {
        minS = Math.min(minS, m.editedStartSec);
        maxE = Math.max(maxE, m.editedEndSec);
      }
    }
    return Number.isFinite(minS) && maxE > minS + 0.01 ? { startSec: minS, endSec: maxE } : null;
  }, [selectedTokenIds, timeline.mappedTokens]);

  const canHoverMuteSelectedTokens =
    hoverLaneIdx !== null && Boolean(speakerTracks[hoverLaneIdx]) && Boolean(selectedTokensSpanSec);

  const triggerRangeOp = (
    op: 'ripple_all' | 'mute_lane' | 'mute_other_lanes' | 'bleep_range' | 'add_highlight' | 'cancel_ducking',
    trackIdOverride?: string
  ) => {
    if (!hasValidRange) return;
    let opStartSec = rangeStartSec;
    let opEndSec = rangeEndSec;
    if (op === 'bleep_range' && rawSelRangeRef.current && totalSec > 0) {
      const [raw0, raw1] = rawSelRangeRef.current;
      if (Math.abs(raw1 - raw0) > minDragRatioSpan) {
        opStartSec = Math.min(raw0, raw1) * totalSec;
        opEndSec = Math.max(raw0, raw1) * totalSec;
      }
    }
    onWaveformCutAction(opStartSec, opEndSec, op, trackIdOverride ?? targetTrack?.id);
    if (op !== 'mute_lane' && op !== 'mute_other_lanes') {
      rawSelRangeRef.current = null;
      setSelStartRatio(null);
      setSelEndRatio(null);
    }
  };

  const isRangeAllFullVolume = useMemo(() => {
    if (!hasValidRange) return false;
    const selStart = Math.min(rangeStartSec, rangeEndSec);
    const selEnd = Math.max(rangeStartSec, rangeEndSec);
    const overlappingBlockIds = new Set<string>();
    for (const ov of timeline.overlapRegions) {
      if (ov.editedEndSec > selStart + 0.01 && ov.editedStartSec < selEnd - 0.01) {
        overlappingBlockIds.add(ov.blockId);
      }
    }
    const mapped = timeline.mappedTokens;
    let lo = 0;
    let hi = mapped.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (mapped[mid].editedEndSec <= selStart + 0.01) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < mapped.length; i++) {
      const m = mapped[i];
      if (m.editedStartSec >= selEnd - 0.01) break;
      if (!m.token.deleted && m.blockId) {
        overlappingBlockIds.add(m.blockId);
      }
    }
    if (overlappingBlockIds.size === 0) return false;
    let matchedCount = 0;
    for (const b of state.blocks) {
      if (overlappingBlockIds.has(b.blockId)) {
        matchedCount++;
        if (!b.overlapNote?.keepFullVolume) return false;
      }
    }
    return matchedCount > 0;
  }, [hasValidRange, rangeStartSec, rangeEndSec, timeline.overlapRegions, timeline.mappedTokens, state.blocks]);

  const isSelectedTokensAllFullVolume = useMemo(() => {
    if (!selectedTokenIds || selectedTokenIds.size === 0) return false;
    const selTokens = timeline.mappedTokens.filter(
      (m) => !m.token.deleted && selectedTokenIds.has(m.tokenId)
    );
    const blockIds = new Set(selTokens.map((m) => m.blockId).filter(Boolean));
    const relevantBlocks = state.blocks.filter((b) => blockIds.has(b.blockId));
    return (
      relevantBlocks.length > 0 &&
      relevantBlocks.every((b) => Boolean(b.overlapNote?.keepFullVolume))
    );
  }, [selectedTokenIds, timeline.mappedTokens, state.blocks]);

  waveformKeyActionsRef.current = {
    hasValidRange,
    rangeStartSec,
    rangeEndSec,
    isPlaying,
    canHoverMuteSelectedTokens,
    cutSelection: () => triggerRangeOp('ripple_all'),
    muteHoveredSelection: () => triggerRangeOp('mute_lane', targetTrack?.id),
    muteOtherLanesSelection: () => triggerRangeOp('mute_other_lanes', targetTrack?.id),
    muteHoveredSelectedTokens: () => {
      if (hoverLaneIdx === null || !selectedTokensSpanSec) return;
      const hoverTrack = speakerTracks[hoverLaneIdx];
      if (!hoverTrack) return;
      onWaveformCutAction(
        selectedTokensSpanSec.startSec,
        selectedTokensSpanSec.endSec,
        'mute_lane',
        hoverTrack.id
      );
    },
    bleepSelection: () => triggerRangeOp('bleep_range'),
    clearSelection: () => {
      rawSelRangeRef.current = null;
      setSelStartRatio(null);
      setSelEndRatio(null);
    },
  };

  const trackMetaBySpeakerId = useMemo(() => {
    const map = new Map<string, { name: string; color: string }>();
    state.tracks.forEach((t) => {
      map.set(t.id, { name: t.name, color: t.color });
    });
    return map;
  }, [state.tracks]);

  const {
    speakerDeckTurns,
    startSecByFlatIndex,
    turnIdxByTokenId,
    turnIdxByBlockId,
    turnsAreMonotonic,
  } = useMemo<{
    speakerDeckTurns: SpeakerDeckTurn[];
    startSecByFlatIndex: Map<number, number>;
    turnIdxByTokenId: Map<string, number>;
    turnIdxByBlockId: Map<string, number>;
    turnsAreMonotonic: boolean;
  }>(() => {
    const flatIndexByTokenId = new Map<string, number>();
    let idxCounter = 0;
    state.blocks.forEach((b) => {
      b.tokens.forEach((t) => {
        flatIndexByTokenId.set(t.id, idxCounter++);
      });
    });

    const secMap = new Map<number, number>();
    const mappedByTokenId = new Map<string, MappedTokenTimeline>();
    timeline.mappedTokens.forEach((m) => {
      mappedByTokenId.set(m.token.id, m);
      const fIdx = flatIndexByTokenId.get(m.token.id);
      if (fIdx !== undefined) {
        secMap.set(fIdx, m.editedStartSec);
      }
    });

    const tokIdxMap = new Map<string, number>();
    const overlapsByBlockId = new Map<string, OverlapTimelineRegion[]>();
    for (const ov of timeline.overlapRegions) {
      let arr = overlapsByBlockId.get(ov.blockId);
      if (!arr) {
        arr = [];
        overlapsByBlockId.set(ov.blockId, arr);
      }
      arr.push(ov);
    }
    const blkIdxMap = new Map<string, number>();

    if (!isMainStage) {
      return {
        speakerDeckTurns: [],
        startSecByFlatIndex: secMap,
        turnIdxByTokenId: tokIdxMap,
        turnIdxByBlockId: blkIdxMap,
        turnsAreMonotonic: true,
      };
    }

    const rawCoalesced = coalesceChronologicalBlocks(state.blocks);
    const coalesced =
      deckFlowMode === 'horizontal'
        ? mergeCompactDeckTurnGroups(rawCoalesced, mappedByTokenId)
        : rawCoalesced;
    const turns: SpeakerDeckTurn[] = [];
    const overlapRegions = timeline.overlapRegions ?? [];

    coalesced.forEach((grp) => {
      const tokens: Array<{ mapped: MappedTokenTimeline; flatIndex: number }> = [];
      const allWordTokenIds: string[] = [];
      const blockIdSet = new Set(grp.blocks.map((b) => b.blockId));
      const previewParts: string[] = [];
      let previewPrevAscii = false;

      grp.blocks.forEach((b, blkIdx) => {
        let blockAddedVisible = false;
        b.tokens.forEach((t) => {
          if (t.deleted) return;
          allWordTokenIds.push(t.id);
          if (t.bleeped) {
            previewParts.push(' 🚨消音');
            previewPrevAscii = false;
          } else if (t.type !== 'silence') {
            if (
              !blockAddedVisible &&
              blkIdx > 0 &&
              previewParts.length > 0 &&
              !/[，。？！、；：,.?!;:）》」』\]\)”’…—\s]$/.test(
                previewParts[previewParts.length - 1]
              )
            ) {
              const prevTokMapped = tokens.length > 0 ? tokens[tokens.length - 1].mapped : null;
              const curTokMapped = mappedByTokenId.get(t.id);
              if (
                prevTokMapped &&
                curTokMapped &&
                curTokMapped.editedStartSec - prevTokMapped.editedEndSec >= 0.35
              ) {
                previewParts.push(' ');
              }
            } else if (previewPrevAscii && /^[A-Za-z0-9]/.test(t.text)) {
              previewParts.push(' ');
            }
            previewParts.push(t.text);
            previewPrevAscii = /[A-Za-z0-9]$/.test(t.text);
            blockAddedVisible = true;
          }
          if (t.type === 'silence' && t.durationSec < 0.55 && !t.mouthClickCleaned) return;
          const mapped = mappedByTokenId.get(t.id);
          if (!mapped) return;
          tokens.push({
            mapped,
            flatIndex: flatIndexByTokenId.get(t.id) ?? 0,
          });
        });
      });

      if (tokens.length === 0) return;

      const editedStartSec = tokens[0].mapped.editedStartSec;
      const editedEndSec = tokens[tokens.length - 1].mapped.editedEndSec;
      const spMeta = trackMetaBySpeakerId.get(grp.speakerId);
      const chapterTitle = grp.blocks[0]?.chapterTitle ?? '';
      const previewText = previewParts.join('');

      let loOv = 0;
      let hiOv = overlapRegions.length;
      while (loOv < hiOv) {
        const midOv = (loOv + hiOv) >>> 1;
        if (overlapRegions[midOv].editedEndSec <= editedStartSec + 0.02) {
          loOv = midOv + 1;
        } else {
          hiOv = midOv;
        }
      }
      const overlaps: OverlapTimelineRegion[] = [];
      const seenOvIds = new Set<string>();
      for (const bid of blockIdSet) {
        const arr = overlapsByBlockId.get(bid);
        if (arr) {
          for (const ov of arr) {
            if (!seenOvIds.has(ov.id)) {
              seenOvIds.add(ov.id);
              overlaps.push(ov);
            }
          }
        }
      }
      for (let oi = loOv; oi < overlapRegions.length; oi++) {
        const ov = overlapRegions[oi];
        if (ov.editedStartSec >= editedEndSec - 0.02) break;
        if (!seenOvIds.has(ov.id)) {
          seenOvIds.add(ov.id);
          overlaps.push(ov);
        }
      }

      const horizontalWidthPx = computeHorizontalDeckCardWidthPx(
        previewText,
        overlaps.length > 0
      );

      const turnIndex = turns.length;
      grp.blocks.forEach((b) => {
        blkIdxMap.set(b.blockId, turnIndex);
        b.tokens.forEach((t) => {
          if (!t.deleted) tokIdxMap.set(t.id, turnIndex);
        });
      });

      turns.push({
        turnKey: grp.groupKey,
        blockIds: grp.blocks.map((b) => b.blockId),
        speakerId: grp.speakerId,
        speakerName: spMeta?.name ?? grp.speakerId,
        speakerColor: spMeta?.color ?? '#3b82f6',
        chapterTitle,
        coalescedAcrossCut: grp.coalescedAcrossCut,
        editedStartSec,
        editedEndSec,
        previewText,
        horizontalWidthPx,
        tokens,
        allWordTokenIds,
        overlaps,
      });
    });

    let monotonic = true;
    for (let i = 1; i < turns.length; i++) {
      if (
        turns[i].editedStartSec < turns[i - 1].editedStartSec ||
        turns[i].editedEndSec < turns[i - 1].editedEndSec
      ) {
        monotonic = false;
        break;
      }
    }

    return {
      speakerDeckTurns: turns,
      startSecByFlatIndex: secMap,
      turnIdxByTokenId: tokIdxMap,
      turnIdxByBlockId: blkIdxMap,
      turnsAreMonotonic: monotonic,
    };
  }, [
    isMainStage,
    deckFlowMode,
    state.blocks,
    timeline.mappedTokens,
    timeline.overlapRegions,
    trackMetaBySpeakerId,
  ]);

  const selectedTokensByTurn = useMemo(() => {
    const map = new Map<number, Set<string>>();
    if (!selectedTokenIds || selectedTokenIds.size === 0 || turnIdxByTokenId.size === 0) {
      return map;
    }
    selectedTokenIds.forEach((id) => {
      const tIdx = turnIdxByTokenId.get(id);
      if (tIdx === undefined) return;
      let bucket = map.get(tIdx);
      if (!bucket) {
        bucket = new Set<string>();
        map.set(tIdx, bucket);
      }
      bucket.add(id);
    });
    return map;
  }, [selectedTokenIds, turnIdxByTokenId]);

  const pendingProofreadByTurn = useMemo(() => {
    const map = new Map<number, Map<string, DeckTokenProofreadMeta>>();
    const anns = state.documentAnnotations ?? [];
    if (anns.length === 0 || turnIdxByTokenId.size === 0) return map;
    for (const ann of anns) {
      const eff = resolveEffectiveAnnotationStatus(ann, state.blocks, state.highlights);
      if (eff !== 'pending') continue;
      const matchedIds = resolveAnnotationMatchedTokenIds(ann, state.blocks);
      for (const tid of matchedIds) {
        const tIdx = turnIdxByTokenId.get(tid);
        if (tIdx === undefined) continue;
        let bucket = map.get(tIdx);
        if (!bucket) {
          bucket = new Map<string, DeckTokenProofreadMeta>();
          map.set(tIdx, bucket);
        }
        const existing = bucket.get(tid);
        if (!existing || ann.kind === 'suggest_delete') {
          bucket.set(tid, {
            kind: ann.kind,
            markColor: ann.markColor,
            markStyle: ann.markStyle,
            authorName: ann.authorName,
            note: ann.note,
          });
        }
      }
    }
    return map;
  }, [state.documentAnnotations, state.blocks, state.highlights, turnIdxByTokenId]);

  const editingTurnIdx = editingHintTokenId
    ? (turnIdxByTokenId.get(editingHintTokenId) ?? -1)
    : -1;
  const activeTokenTurnIdx = activeTokenId ? (turnIdxByTokenId.get(activeTokenId) ?? -1) : -1;

  const focusAnchorModeRef = useRef<'playhead' | 'range'>('playhead');
  const prevPlayheadForFocusRef = useRef(getEffectivePlayheadSec());
  const prevRangeKeyForFocusRef = useRef('');

  const rangeFocusKey = hasValidRange
    ? `${rangeStartSec.toFixed(3)}:${rangeEndSec.toFixed(3)}`
    : '';

  const computeFocusTurnIdx = useCallback(() => {
    const curPlayhead = getEffectivePlayheadSec();
    const playheadMovedForFocus = Math.abs(curPlayhead - prevPlayheadForFocusRef.current) > 0.002;
    const rangeChangedForFocus = rangeFocusKey !== prevRangeKeyForFocusRef.current;

    if (playheadDragging || scrubbing || isPlaying) {
      focusAnchorModeRef.current = 'playhead';
    } else if (dragging && hasValidRange) {
      focusAnchorModeRef.current = 'range';
    } else if (playheadMovedForFocus) {
      focusAnchorModeRef.current = 'playhead';
    } else if (rangeChangedForFocus && hasValidRange) {
      focusAnchorModeRef.current = 'range';
    } else if (!hasValidRange) {
      focusAnchorModeRef.current = 'playhead';
    }

    prevPlayheadForFocusRef.current = curPlayhead;
    prevRangeKeyForFocusRef.current = rangeFocusKey;
    const focusAnchorMode = focusAnchorModeRef.current;

    if (speakerDeckTurns.length === 0) return -1;

    if (focusAnchorMode === 'range' && hasValidRange) {
      const midSec = (rangeStartSec + rangeEndSec) * 0.5;
      const midIdx = findTurnIndexAtSec(speakerDeckTurns, midSec, 0, turnsAreMonotonic);
      if (midIdx >= 0) return midIdx;
      const intersectIdx = findTurnIndexIntersecting(
        speakerDeckTurns,
        rangeStartSec,
        rangeEndSec,
        turnsAreMonotonic
      );
      if (intersectIdx >= 0) return intersectIdx;
    }

    if (curPlayhead < timeline.prefixDurationSec - 0.02) {
      return -1;
    }

    const activeIdx = findTurnIndexAtSec(speakerDeckTurns, curPlayhead, 0.04, turnsAreMonotonic);
    if (playheadDragging || scrubbing) {
      if (activeIdx >= 0) return activeIdx;
      if (activeTokenTurnIdx >= 0) return activeTokenTurnIdx;
      return findNearestTurnIndex(speakerDeckTurns, curPlayhead, turnsAreMonotonic);
    }

    if (activeTokenTurnIdx >= 0 && (activeIdx < 0 || activeTokenTurnIdx === activeIdx)) {
      return activeTokenTurnIdx;
    }

    if (activeIdx >= 0) return activeIdx;

    if (activeBlockId) {
      const blkIdx = turnIdxByBlockId.get(activeBlockId);
      if (blkIdx !== undefined) return blkIdx;
    }

    return findNearestTurnIndex(speakerDeckTurns, curPlayhead, turnsAreMonotonic);
  }, [
    getEffectivePlayheadSec,
    speakerDeckTurns,
    turnsAreMonotonic,
    turnIdxByBlockId,
    rangeFocusKey,
    hasValidRange,
    rangeStartSec,
    rangeEndSec,
    playheadDragging,
    scrubbing,
    isPlaying,
    dragging,
    timeline.prefixDurationSec,
    activeBlockId,
    activeTokenTurnIdx,
  ]);

  const [focusTurnIdx, setFocusTurnIdx] = useState<number>(() => computeFocusTurnIdx());
  useEffect(() => {
    const syncFocusTurn = () => {
      const nextIdx = computeFocusTurnIdx();
      setFocusTurnIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    };
    syncFocusTurn();
    return subscribePlayhead(syncFocusTurn);
  }, [computeFocusTurnIdx]);

  const focusedTurn = focusTurnIdx >= 0 ? speakerDeckTurns[focusTurnIdx] : undefined;
  const activeDeckFocusSpan =
    isMainStage && focusedTurn
      ? {
          startSec: focusedTurn.editedStartSec,
          endSec: focusedTurn.editedEndSec,
          speakerId: focusedTurn.speakerId,
        }
      : focusedBlockOverlay;

  // Layer 2: Ultra-Fast 60fps Playhead, Hover & Selection Overlay (<0.15ms GPU Blit)
  const drawOverlayCanvas = useCallback(() => {
    const playheadSec = getEffectivePlayheadSec();
    const hoverRatio = hoverRatioRef.current;
    const canvas = canvasRef.current;
    const offCanvas = baseCacheCanvasRef.current;
    if (!canvas || !offCanvas || canvasMetrics.width === 0 || canvasMetrics.height === 0) return;

    const { width: W, height: H, dpr } = canvasMetrics;
    const targetPhysW = Math.round(W * dpr);
    const targetPhysH = Math.round(H * dpr);
    if (canvas.width !== targetPhysW || canvas.height !== targetPhysH) {
      canvas.width = targetPhysW;
      canvas.height = targetPhysH;
    }

    const ctx = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d');
    if (!ctx) return;

    const effViewStart = smoothScrollAnimRef.current.active
      ? visualViewStartRatioRef.current
      : viewStartRatio;
    const baseMeta = baseCacheMetaRef.current;
    const sameZoomForCache =
      Math.abs(baseMeta.zoom - zoom) < 1e-4 &&
      baseMeta.viewportW === W &&
      baseMeta.dpr === dpr;
    const shiftPhysPx = sameZoomForCache
      ? Math.round((baseMeta.viewStartRatio - effViewStart) * zoom * W * dpr)
      : 0;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, targetPhysW, targetPhysH);
    ctx.drawImage(offCanvas, shiftPhysPx, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const RULER_H = rulerHeightPx;
    const topRulerBandH = hasTwoBandRuler ? 14 : RULER_H;
    const topBadgeY = hasTwoBandRuler ? 1 : 3;
    const topBadgeH = hasTwoBandRuler ? 12 : RULER_H - 6;
    const topBadgeCenterY = hasTwoBandRuler ? 7.2 : RULER_H / 2 + 0.5;
    const BODY_H = Math.max(1, H - RULER_H);
    // BGM 轨高度紧凑化：不用那么高（固定约 34px），将充足的垂直空间留给人声音轨
    const bgmLaneH = hasBgmTrack ? Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(BODY_H * 0.2))) : 0;
    const speakerLaneH = (BODY_H - bgmLaneH) / Math.max(1, speakerTracks.length);
    const speakerAreaH = Math.max(1, speakerTracks.length * speakerLaneH);
    const speakerAreaBottom = RULER_H + speakerAreaH;
    const getLaneBounds = (idx: number) => {
      if (hasBgmTrack && idx === speakerTracks.length) {
        return {
          yTop: RULER_H + speakerTracks.length * speakerLaneH,
          laneH: bgmLaneH,
        };
      }
      return {
        yTop: RULER_H + idx * speakerLaneH,
        laneH: speakerLaneH,
      };
    };
    const laneH = speakerLaneH;
    const laneCount = Math.max(1, speakerTracks.length + (hasBgmTrack ? 1 : 0));
    const visibleSpan = 1 / zoom;
    const viewEndRatio = Math.min(1, effViewStart + visibleSpan);
    const ratioToX = (r: number) => (r - effViewStart) * zoom * W;

    if (hoverLaneIdx !== null && hoverLaneIdx >= 0 && hoverLaneIdx < laneCount) {
      const { yTop: hoverYTop, laneH: hoverH } = getLaneBounds(hoverLaneIdx);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.022)';
      ctx.fillRect(0, hoverYTop, W, hoverH);
    }

    // 5a. Golden Quote / Highlight Zones (toggleable gold background + draggable edges & badge)
    highlightEdgeHitBoxesRef.current = [];
    highlightBadgeHitBoxesRef.current = [];
    if (showHighlightZones && timelineZones.highlightZones.length > 0) {
      const draftHl = draftHighlightEditRef.current;
      for (const hz of timelineZones.highlightZones) {
        const isDraggingThis = draftHl?.highlightId === hz.highlight.id;
        const r1 = isDraggingThis ? draftHl.startRatio : hz.startRatio;
        const r2 = isDraggingThis ? draftHl.endRatio : hz.endRatio;
        if (r2 <= r1) continue;

        const rawX0 = ratioToX(r1);
        const rawX1 = ratioToX(r2);
        if (r1 >= effViewStart - 0.01 && r2 <= viewEndRatio + 0.01) {
          highlightEdgeHitBoxesRef.current.push({
            highlightId: hz.highlight.id,
            x0: rawX0,
            x1: rawX1,
          });
        } else if (r2 >= effViewStart && r1 <= viewEndRatio) {
          highlightEdgeHitBoxesRef.current.push({
            highlightId: hz.highlight.id,
            x0: rawX0,
            x1: rawX1,
          });
        }

        if (r2 < effViewStart || r1 > viewEndRatio) continue;

        const hx0 = Math.max(0, rawX0);
        const hx1 = Math.min(W, rawX1);
        const hw = Math.max(4, hx1 - hx0);
        const isHoveredThis = hoveredHighlightIdRef.current === hz.highlight.id;
        const isActive = isDraggingThis || isHoveredThis;

        ctx.save();
        // Gold translucent background
        ctx.fillStyle = isActive ? 'rgba(251, 191, 36, 0.22)' : 'rgba(251, 191, 36, 0.13)';
        ctx.fillRect(hx0, RULER_H, hw, BODY_H);

        // Top & bottom gold borders
        ctx.strokeStyle = isActive ? 'rgba(252, 211, 77, 0.9)' : 'rgba(251, 191, 36, 0.55)';
        ctx.lineWidth = isActive ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(hx0, RULER_H + 0.75);
        ctx.lineTo(hx1, RULER_H + 0.75);
        ctx.moveTo(hx0, H - 0.75);
        ctx.lineTo(hx1, H - 0.75);
        ctx.stroke();

        // Left & right edge drag handles (with dual grab lines)
        const handleMidY = RULER_H + BODY_H * 0.5;
        const drawEdgeHandle = (edgeX: number) => {
          const ex = Math.max(1, Math.min(W - 1, edgeX));
          ctx.fillStyle = isActive ? '#fde68a' : '#fbbf24';
          ctx.fillRect(ex - 1, RULER_H, 2, BODY_H);
          ctx.beginPath();
          ctx.roundRect(ex - 3, handleMidY - 12, 6, 24, 2.5);
          ctx.fill();
          ctx.strokeStyle = '#78350f';
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = '#78350f';
          ctx.fillRect(ex - 1.2, handleMidY - 5, 0.9, 10);
          ctx.fillRect(ex + 0.5, handleMidY - 5, 0.9, 10);
        };
        if (r1 >= effViewStart && rawX0 >= -4 && rawX0 <= W + 4) {
          drawEdgeHandle(rawX0);
        }
        if (r2 <= viewEndRatio && rawX1 >= -4 && rawX1 <= W + 4) {
          drawEdgeHandle(rawX1);
        }

        // Top gold badge pill (also draggable to move the whole highlight window)
        const activeStartMs = isDraggingThis ? draftHl.sourceStartMs : hz.highlight.sourceStartMs;
        const activeEndMs = isDraggingThis ? draftHl.sourceEndMs : hz.highlight.sourceEndMs;
        const durText = `${((activeEndMs - activeStartMs) / 1000).toFixed(1)}s`;
        const badgeLabel =
          hw >= 88
            ? `⭐ 金句${hz.index + 1} · ${durText}`
            : `⭐ 金句${hz.index + 1}`;
        ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'middle';
        const btw = ctx.measureText(badgeLabel).width;
        const badgeW = btw + 10;
        if (hw >= 28 && hx0 + badgeW <= W - 2) {
          const badgeX = hx0 + 4;
          const badgeY = RULER_H + 3;
          const badgeH = 15;
          ctx.fillStyle = isActive ? 'rgba(180, 83, 9, 0.95)' : 'rgba(146, 64, 14, 0.86)';
          ctx.beginPath();
          ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 3.5);
          ctx.fill();
          ctx.strokeStyle = isActive ? 'rgba(253, 224, 71, 0.9)' : 'rgba(251, 191, 36, 0.65)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.fillStyle = '#fef3c7';
          ctx.fillText(badgeLabel, badgeX + 5, badgeY + badgeH / 2 + 0.5);
          highlightBadgeHitBoxesRef.current.push({
            highlightId: hz.highlight.id,
            x1: badgeX,
            y1: badgeY,
            x2: badgeX + badgeW,
            y2: badgeY + badgeH,
          });
        }
        ctx.restore();
      }
    }

    // 5a-bis. Proofread Suggestion Overlays (淡红蒙版建议删除 / 虚线建议金句 / 重点标注，严格限定在主音轨高度内，不遮挡标尺和BGM)
    proofreadBadgeHitBoxesRef.current = [];
    if (showProofreadSuggestions && timelineZones.proofreadZones.length > 0) {
      const prZoneTop = RULER_H + 1;
      const prZoneH = Math.max(4, speakerAreaH - 2);
      for (const pz of timelineZones.proofreadZones) {
        const r1 = pz.startRatio;
        const r2 = pz.endRatio;
        if (r2 <= r1 || r2 < effViewStart || r1 > viewEndRatio) continue;
        const rawX0 = ratioToX(r1);
        const rawX1 = ratioToX(r2);
        const px0 = Math.max(0, rawX0);
        const px1 = Math.min(W, rawX1);
        const pw = Math.max(4, px1 - px0);
        const ann = pz.annotation;
        const isHovered = hoveredProofreadIdRef.current === ann.id;

        ctx.save();
        if (ann.kind === 'suggest_delete') {
          // 淡红色建议删除蒙版 + 红色虚线边框（仅作建议提示，未剪除音频）
          ctx.fillStyle = isHovered ? 'rgba(244, 63, 94, 0.24)' : 'rgba(244, 63, 94, 0.14)';
          ctx.fillRect(px0, prZoneTop, pw, prZoneH);
          ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
          ctx.fillRect(px0, RULER_H, pw, 2.5);
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isHovered ? 'rgba(253, 164, 175, 0.95)' : 'rgba(251, 113, 133, 0.72)';
          ctx.lineWidth = 1.1;
          ctx.strokeRect(px0 + 0.5, prZoneTop + 0.5, Math.max(1, pw - 1), Math.max(1, prZoneH - 1));
          ctx.setLineDash([]);
        } else if (ann.kind === 'suggest_highlight') {
          ctx.fillStyle = isHovered ? 'rgba(251, 191, 36, 0.16)' : 'rgba(251, 191, 36, 0.08)';
          ctx.fillRect(px0, prZoneTop, pw, prZoneH);
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isHovered ? 'rgba(253, 224, 71, 0.9)' : 'rgba(251, 191, 36, 0.65)';
          ctx.lineWidth = 1;
          ctx.strokeRect(px0 + 0.5, prZoneTop + 0.5, Math.max(1, pw - 1), Math.max(1, prZoneH - 1));
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = isHovered ? 'rgba(56, 189, 248, 0.14)' : 'rgba(56, 189, 248, 0.07)';
          ctx.fillRect(px0, prZoneTop, pw, prZoneH);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.72)';
          ctx.fillRect(px0, RULER_H, pw, 2);
        }

        const badgePrefix =
          ann.kind === 'suggest_delete'
            ? '建议删'
            : ann.kind === 'suggest_highlight'
              ? '待金句'
              : '标注';
        const shortAuthor = ann.authorName.length > 6 ? `${ann.authorName.slice(0, 6)}…` : ann.authorName;
        const badgeText = pw >= 68 ? `${badgePrefix}·${shortAuthor}` : badgePrefix;
        ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'middle';
        const btw = ctx.measureText(badgeText).width;
        const badgeW = btw + 10;
        const badgeH = 14;
        const badgeX = Math.max(2, Math.min(W - badgeW - 2, px0 + 3));
        const badgeY = Math.min(prZoneTop + prZoneH - badgeH - 2, prZoneTop + 19);

        if (pw >= 16 && prZoneH >= 20) {
          ctx.fillStyle =
            ann.kind === 'suggest_delete'
              ? isHovered
                ? 'rgba(159, 18, 57, 0.96)'
                : 'rgba(136, 19, 55, 0.88)'
              : ann.kind === 'suggest_highlight'
                ? 'rgba(120, 53, 15, 0.9)'
                : 'rgba(12, 74, 110, 0.9)';
          ctx.beginPath();
          ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 3.5);
          ctx.fill();
          ctx.setLineDash([2, 2]);
          ctx.strokeStyle =
            ann.kind === 'suggest_delete'
              ? 'rgba(253, 164, 175, 0.85)'
              : ann.kind === 'suggest_highlight'
                ? 'rgba(252, 211, 77, 0.8)'
                : 'rgba(125, 211, 252, 0.8)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#fef2f2';
          ctx.fillText(badgeText, badgeX + 5, badgeY + badgeH / 2 + 0.5);

          proofreadBadgeHitBoxesRef.current.push({
            annotation: ann,
            x1: badgeX,
            y1: badgeY,
            x2: badgeX + badgeW,
            y2: badgeY + badgeH,
          });
        }
        ctx.restore();
      }
    }

    // 5b. Active / Focused Speaker-Block Lane Highlight
    if (activeDeckFocusSpan && totalSec > 0) {
      const fr1 = Math.max(0, Math.min(1, activeDeckFocusSpan.startSec / totalSec));
      const fr2 = Math.max(fr1, Math.min(1, activeDeckFocusSpan.endSec / totalSec));
      if (fr2 > fr1 && fr2 >= effViewStart && fr1 <= viewEndRatio) {
        const bx0 = Math.max(0, ratioToX(fr1));
        const bx1 = Math.min(W, ratioToX(fr2));
        const bw = Math.max(2, bx1 - bx0);
        const targetLaneIdx = activeDeckFocusSpan.speakerId
          ? speakerTracks.findIndex((t) => t.id === activeDeckFocusSpan.speakerId)
          : -1;
        const trackColor = targetLaneIdx >= 0 ? speakerTracks[targetLaneIdx].color : '#34d399';
        const highlightTop = targetLaneIdx >= 0 ? RULER_H + targetLaneIdx * laneH : RULER_H;
        const highlightH = targetLaneIdx >= 0 ? laneH : BODY_H;

        ctx.save();
        ctx.fillStyle = hexToRgba(trackColor, 0.085);
        ctx.fillRect(bx0, highlightTop, bw, highlightH);

        ctx.strokeStyle = hexToRgba(trackColor, 0.62);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(bx0, highlightTop + 1);
        ctx.lineTo(bx0 + bw, highlightTop + 1);
        ctx.moveTo(bx0, highlightTop + highlightH - 1);
        ctx.lineTo(bx0 + bw, highlightTop + highlightH - 1);
        const bracketH = Math.min(8, Math.max(4, highlightH * 0.22));
        if (fr1 >= effViewStart) {
          ctx.moveTo(bx0 + 0.5, highlightTop + 1);
          ctx.lineTo(bx0 + 0.5, highlightTop + 1 + bracketH);
          ctx.moveTo(bx0 + 0.5, highlightTop + highlightH - 1);
          ctx.lineTo(bx0 + 0.5, highlightTop + highlightH - 1 - bracketH);
        }
        if (fr2 <= viewEndRatio) {
          ctx.moveTo(bx0 + bw - 0.5, highlightTop + 1);
          ctx.lineTo(bx0 + bw - 0.5, highlightTop + 1 + bracketH);
          ctx.moveTo(bx0 + bw - 0.5, highlightTop + highlightH - 1);
          ctx.lineTo(bx0 + bw - 0.5, highlightTop + highlightH - 1 - bracketH);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. Drag Range Selection Overlay (works down to 10ms / 4px at any zoom up to 2400x!)
    const minRatioSpan = Math.max(0.01 / totalSec, 0.004 / zoom);
    const visibleSecOverlay = totalSec * visibleSpan;
    const activeSel =
      draftSelRangeRef.current ??
      (selStartRatio !== null && selEndRatio !== null ? [selStartRatio, selEndRatio] : null);
    if (activeSel) {
      const r1 = Math.min(activeSel[0], activeSel[1]);
      const r2 = Math.max(activeSel[0], activeSel[1]);
      if (r2 - r1 > minRatioSpan && r2 >= effViewStart && r1 <= viewEndRatio) {
        const rawSx0 = ratioToX(r1);
        const rawSx1 = ratioToX(r2);
        const sx0 = Math.max(0, rawSx0);
        const sx1 = Math.min(W, rawSx1);
        const sw = Math.max(2, sx1 - sx0);
        const selTop = RULER_H + 1;
        const selH = Math.max(12, speakerAreaH - 2);
        const activeLaneIdx = Math.max(
          0,
          Math.min(Math.max(0, speakerTracks.length - 1), hoverLaneIdx ?? selLaneIdx)
        );
        const activeLaneTrack = speakerTracks[activeLaneIdx];
        const { yTop: rawLaneTop, laneH: activeLaneH } = getLaneBounds(activeLaneIdx);
        const activeLaneTop = Math.max(selTop, rawLaneTop);
        const clippedLaneH = Math.max(4, Math.min(activeLaneH, selTop + selH - activeLaneTop));

        ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
        ctx.fillRect(sx0, selTop, sw, selH);

        if (activeLaneTrack) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
          ctx.fillRect(sx0, activeLaneTop, sw, clippedLaneH);
        }

        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx0 + 0.5, selTop + 0.5, Math.max(1, sw - 1), selH - 1);

        if (activeLaneTrack) {
          ctx.save();
          ctx.setLineDash([4, 2]);
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
          ctx.lineWidth = 1.25;
          ctx.strokeRect(
            sx0 + 1,
            activeLaneTop + 1,
            Math.max(1, sw - 2),
            Math.max(1, clippedLaneH - 2)
          );
          ctx.restore();
        }

        const handleMidY = selTop + selH * 0.5;
        const handleH = Math.min(24, Math.max(14, selH * 0.42));
        const leftHandleActive =
          selEdgeDragRef.current?.edge === 'left' ||
          (!dragging && hoverZoneRef.current === 'selection_left');
        const rightHandleActive =
          selEdgeDragRef.current?.edge === 'right' ||
          (!dragging && hoverZoneRef.current === 'selection_right');
        const drawSelectionHandle = (edgeX: number, active: boolean) => {
          const ex = Math.max(3, Math.min(W - 3, edgeX));
          ctx.save();
          ctx.fillStyle = active ? '#93c5fd' : '#60a5fa';
          ctx.beginPath();
          ctx.roundRect(ex - 3, handleMidY - handleH * 0.5, 6, handleH, 2.5);
          ctx.fill();
          ctx.strokeStyle = active ? '#ffffff' : '#1e3a8a';
          ctx.lineWidth = active ? 1 : 0.8;
          ctx.stroke();
          ctx.fillStyle = '#0f172a';
          const gripH = Math.max(6, handleH - 10);
          ctx.fillRect(ex - 1.2, handleMidY - gripH * 0.5, 0.9, gripH);
          ctx.fillRect(ex + 0.4, handleMidY - gripH * 0.5, 0.9, gripH);
          ctx.restore();
        };
        if (r1 >= effViewStart && rawSx0 >= -4 && rawSx0 <= W + 4) {
          drawSelectionHandle(rawSx0, leftHandleActive);
        }
        if (r2 <= viewEndRatio && rawSx1 >= -4 && rawSx1 <= W + 4) {
          drawSelectionHandle(rawSx1, rightHandleActive);
        }

        if (!dragging && !selEdgeDragRef.current && activeLaneTrack && clippedLaneH >= 28 && sw >= 22) {
          const muteHint = `⌫ 静音 ${activeLaneTrack.name}`;
          ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.textBaseline = 'middle';
          const mtw = ctx.measureText(muteHint).width + 10;
          const pillW = Math.min(mtw, Math.max(46, W - 8));
          const pillX = Math.max(4, Math.min(W - pillW - 4, sx0 + sw / 2 - pillW / 2));
          const pillY = activeLaneTop + Math.max(2, Math.min(clippedLaneH - 17, clippedLaneH - 18));
          ctx.fillStyle = 'rgba(24, 24, 27, 0.92)';
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, 15, 3.5);
          ctx.fill();
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
          ctx.lineWidth = 0.85;
          ctx.stroke();
          ctx.save();
          ctx.beginPath();
          ctx.rect(pillX + 2, pillY, Math.max(0, pillW - 4), 15);
          ctx.clip();
          ctx.fillStyle = '#fde68a';
          ctx.fillText(muteHint, pillX + 5, pillY + 7.5);
          ctx.restore();
        }

        const selSec = (r2 - r1) * totalSec;
        const durLabel =
          selSec < 1
            ? `${Math.round(selSec * 1000)}ms`
            : selSec < 10 || visibleSecOverlay <= 25
            ? `${selSec.toFixed(2)}s`
            : `${selSec.toFixed(1)}s`;
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = 'middle';
        const dtw = ctx.measureText(durLabel).width;
        const badgeX = Math.max(2, Math.min(W - dtw - 12, sx0 + sw / 2 - (dtw + 10) / 2));
        ctx.fillStyle = '#2563eb';
        ctx.beginPath();
        ctx.roundRect(badgeX, topBadgeY, dtw + 10, topBadgeH, hasTwoBandRuler ? 3 : 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(durLabel, badgeX + 5, topBadgeCenterY);
      }
    }

    // 7. Hover Scrub / Final Cut Pro Skimmer Line & Timestamp Readout
    if (
      hoverRatio !== null &&
      !dragging &&
      hoverRatio >= effViewStart &&
      hoverRatio <= viewEndRatio
    ) {
      const isSkimmingVisual =
        hoverScrubEnabled && canHoverScrubAtZoom && (cmdKeyHeld || hoverScrubRateRef.current !== null);
      const hx = Math.round(ratioToX(hoverRatio)) + 0.5;
      ctx.save();
      if (isSkimmingVisual) {
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.32)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(hx, hasTwoBandRuler ? topRulerBandH - 0.5 : RULER_H);
        ctx.lineTo(hx, H);
        ctx.stroke();

        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.5;
      } else if (selectionMode === 'free') {
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.62)';
        ctx.lineWidth = 1.1;
      } else {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.52)';
        ctx.lineWidth = 1;
      }
      ctx.beginPath();
      ctx.moveTo(hx, RULER_H);
      ctx.lineTo(hx, H);
      ctx.stroke();
      ctx.restore();

      const hoverSec = hoverRatio * totalSec;
      const baseLabel = formatPrecisionSec(hoverSec, visibleSecOverlay <= 15 ? 2 : 1);
      const activeSkimRate = hoverScrubRateRef.current;
      const hLabel =
        isSkimmingVisual && activeSkimRate !== null
          ? `🎧 ${baseLabel} · ${activeSkimRate.toFixed(1)}x`
          : isSkimmingVisual
            ? `⌘ ${baseLabel}`
            : selectionMode === 'free'
              ? `✂ ${baseLabel}`
              : `🧲 ${baseLabel}`;
      ctx.font = hasTwoBandRuler
        ? '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace'
        : '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'middle';
      const htw = ctx.measureText(hLabel).width;
      const pillX = Math.max(2, Math.min(W - htw - 10, hx - (htw + 8) / 2));
      ctx.fillStyle = isSkimmingVisual
        ? 'rgba(8, 51, 68, 0.96)'
        : selectionMode === 'free'
          ? 'rgba(67, 20, 7, 0.92)'
          : 'rgba(23, 37, 84, 0.92)';
      ctx.beginPath();
      ctx.roundRect(pillX, topBadgeY, htw + 8, topBadgeH, hasTwoBandRuler ? 3 : 3.5);
      ctx.fill();
      ctx.strokeStyle = isSkimmingVisual
        ? 'rgba(34, 211, 238, 0.85)'
        : selectionMode === 'free'
          ? 'rgba(245, 158, 11, 0.78)'
          : 'rgba(59, 130, 246, 0.72)';
      ctx.lineWidth = isSkimmingVisual ? 1 : 0.85;
      ctx.stroke();
      ctx.fillStyle = isSkimmingVisual
        ? '#cffafe'
        : selectionMode === 'free'
          ? '#fed7aa'
          : '#dbeafe';
      ctx.fillText(hLabel, pillX + 4, topBadgeCenterY);
    }

    // 7b. 片头金句区（每条分段独立高光 + 左右缩放把手 + 顶部抓手与整体拖动）、固定片头口播与正式内容开始时间标记线
    coldHighlightEdgeHitBoxesRef.current = [];
    coldHighlightBadgeHitBoxesRef.current = [];
    coldGroupGrabHitBoxRef.current = null;
    introVoGrabHitBoxRef.current = null;
    if (isMainStage && totalSec > 0) {
      if (state.coldOpenEnabled && timeline.coldOpenDurationSec > 0) {
        const coEndR = Math.min(1, timeline.coldOpenDurationSec / totalSec);
        if (coEndR >= effViewStart) {
          const x0 = Math.max(0, ratioToX(0));
          const x1 = Math.min(W, ratioToX(coEndR));
          if (x1 > x0 + 2) {
            ctx.save();
            ctx.fillStyle = 'rgba(168, 85, 247, 0.06)';
            ctx.fillRect(x0, RULER_H, x1 - x0, speakerAreaH);
            ctx.restore();
          }
        }

        // 逐条绘制片头金句分段高光框、左右缩放把手与顶部整宽抓手
        const coldWins = resolveColdOpenClipWindows(
          state.highlights,
          resolveEffectiveHighlightGapSec(state)
        );
        const draftCold = draftColdHighlightRef.current;
        const draftGroup = draftColdGroupStartsRef.current;
        let minGroupX = Infinity;
        let maxGroupX = -Infinity;

        coldWins.forEach((cw, idx) => {
          const isDraggingThis = draftCold?.highlightId === cw.highlight.id;
          const groupStart = draftGroup?.[cw.highlight.id];
          const sSec = isDraggingThis
            ? draftCold.startSec
            : typeof groupStart === 'number'
              ? groupStart
              : cw.startSec;
          const eSec = isDraggingThis
            ? draftCold.endSec
            : typeof groupStart === 'number'
              ? groupStart + (cw.endSec - cw.startSec)
              : cw.endSec;
          const r0 = sSec / totalSec;
          const r1 = eSec / totalSec;
          if (r1 <= r0) return;
          const rawX0 = ratioToX(r0);
          const rawX1 = ratioToX(r1);
          minGroupX = Math.min(minGroupX, rawX0);
          maxGroupX = Math.max(maxGroupX, rawX1);
          if (r1 >= effViewStart - 0.01 && r0 <= viewEndRatio + 0.01) {
            coldHighlightEdgeHitBoxesRef.current.push({
              highlightId: cw.highlight.id,
              x0: rawX0,
              x1: rawX1,
            });
          }
          if (r1 < effViewStart || r0 > viewEndRatio) return;

          const cx0 = Math.max(0, rawX0);
          const cx1 = Math.min(W, rawX1);
          const cwPx = Math.max(4, cx1 - cx0);
          const isHovered = hoveredHighlightIdRef.current === cw.highlight.id;
          const isActive = isDraggingThis || isHovered || Boolean(draftGroup);

          ctx.save();
          // 分段高光背景（紫金高光）
          const grad = ctx.createLinearGradient(cx0, RULER_H, cx0, RULER_H + speakerAreaH);
          grad.addColorStop(0, isActive ? 'rgba(251, 191, 36, 0.24)' : 'rgba(192, 132, 252, 0.16)');
          grad.addColorStop(1, isActive ? 'rgba(168, 85, 247, 0.22)' : 'rgba(251, 191, 36, 0.12)');
          ctx.fillStyle = grad;
          ctx.fillRect(cx0, RULER_H, cwPx, speakerAreaH);

          ctx.strokeStyle = isActive ? '#fde047' : 'rgba(251, 191, 36, 0.72)';
          ctx.lineWidth = isActive ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(cx0, RULER_H + 0.75);
          ctx.lineTo(cx1, RULER_H + 0.75);
          ctx.moveTo(cx0, RULER_H + speakerAreaH - 0.75);
          ctx.lineTo(cx1, RULER_H + speakerAreaH - 0.75);
          ctx.stroke();

          // 顶部整宽抓手栏（可整体拖动该片头金句分段位置）
          const topBarH = 17;
          const topBarY = RULER_H + 1;
          ctx.fillStyle = isActive ? 'rgba(147, 51, 234, 0.94)' : 'rgba(107, 33, 168, 0.86)';
          ctx.beginPath();
          ctx.roundRect(cx0 + 1, topBarY, Math.max(4, cwPx - 2), topBarH, [3, 3, 0, 0]);
          ctx.fill();
          if (cwPx >= 18) {
            // 顶部抓手双横线纹理
            const gripW = Math.min(18, Math.max(8, cwPx * 0.25));
            const gripX = cx0 + cwPx / 2 - gripW / 2;
            ctx.fillStyle = 'rgba(253, 224, 71, 0.75)';
            ctx.fillRect(gripX, topBarY + 2.5, gripW, 1);
            ctx.fillRect(gripX, topBarY + 4.5, gripW, 1);
          }

          const durText = `${Math.max(0.1, eSec - sSec).toFixed(1)}s`;
          const segLabel = cwPx >= 82 ? `⭐ 金句${idx + 1} · ${durText}` : `⭐ ${idx + 1}`;
          ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.textBaseline = 'middle';
          if (cwPx >= 20) {
            ctx.fillStyle = '#fef3c7';
            ctx.fillText(segLabel, cx0 + 5, topBarY + 11.5);
          }
          coldHighlightBadgeHitBoxesRef.current.push({
            highlightId: cw.highlight.id,
            x1: cx0,
            y1: topBarY,
            x2: cx1,
            y2: topBarY + topBarH,
          });

          // 左右缩放把手
          const midY = RULER_H + speakerAreaH * 0.5;
          const drawColdHandle = (hx: number) => {
            const ex = Math.max(1, Math.min(W - 1, hx));
            ctx.fillStyle = isActive ? '#fef08a' : '#fbbf24';
            ctx.fillRect(ex - 1, RULER_H, 2, speakerAreaH);
            ctx.beginPath();
            ctx.roundRect(ex - 3, midY - 12, 6, 24, 2.5);
            ctx.fill();
            ctx.strokeStyle = '#78350f';
            ctx.lineWidth = 0.8;
            ctx.stroke();
            ctx.fillStyle = '#78350f';
            ctx.fillRect(ex - 1.2, midY - 5, 0.9, 10);
            ctx.fillRect(ex + 0.5, midY - 5, 0.9, 10);
          };
          if (r0 >= effViewStart && rawX0 >= -4 && rawX0 <= W + 4) {
            drawColdHandle(rawX0);
          }
          if (r1 <= viewEndRatio && rawX1 >= -4 && rawX1 <= W + 4) {
            drawColdHandle(rawX1);
          }
          ctx.restore();
        });

        // 头部金句整体拖动总抓手条（位于分段抓手下方一点或跨全组顶部）
        if (coldWins.length > 0 && maxGroupX > minGroupX) {
          const gx0 = Math.max(2, minGroupX);
          const gx1 = Math.min(W - 2, maxGroupX);
          if (gx1 > gx0 + 16) {
            const barY = RULER_H + 20;
            const barH = 14;
            const label = '⠿ 整体拖动金句组';
            ctx.save();
            ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
            const lw = Math.min(Math.max(58, gx1 - gx0), ctx.measureText(label).width + 14);
            const isGroupHover = hoverZoneRef.current === 'cold_highlight_group_move' || Boolean(draftGroup);
            ctx.fillStyle = isGroupHover ? 'rgba(217, 119, 6, 0.95)' : 'rgba(120, 53, 15, 0.85)';
            ctx.beginPath();
            ctx.roundRect(gx0, barY, lw, barH, 3);
            ctx.fill();
            ctx.strokeStyle = isGroupHover ? '#fde047' : 'rgba(251, 191, 36, 0.6)';
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = '#fef3c7';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, gx0 + 6, barY + barH / 2 + 0.5);
            ctx.restore();
            coldGroupGrabHitBoxRef.current = {
              x1: gx0,
              y1: barY,
              x2: gx0 + lw,
              y2: barY + barH,
            };
          }
        }
      }

      if (hasIntroVo && timeline.introVoiceoverDurationSec > 0) {
        const voR0 = Math.max(0, introVoStartSec / totalSec);
        const voR1 = Math.min(1, introVoEndSec / totalSec);
        if (voR1 >= effViewStart && voR0 <= viewEndRatio) {
          const vx0 = Math.max(0, ratioToX(voR0));
          const vx1 = Math.min(W, ratioToX(voR1));
          const fullVx0 = ratioToX(voR0);
          const fullVx1 = ratioToX(voR1);
          const fullVw = Math.max(1, fullVx1 - fullVx0);
          if (vx1 > vx0 + 2) {
            const isVoHover = hoverZoneRef.current === 'intro_vo_move' || draftIntroVoStartSec !== null;
            ctx.save();
            ctx.fillStyle = isVoHover ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.10)';
            ctx.fillRect(vx0, RULER_H, vx1 - vx0, speakerAreaH);
            ctx.strokeStyle = isVoHover ? '#fde047' : 'rgba(245, 158, 11, 0.6)';
            ctx.lineWidth = isVoHover ? 1.4 : 1;
            ctx.strokeRect(vx0 + 0.5, RULER_H + 0.5, Math.max(1, vx1 - vx0 - 1), speakerAreaH - 1);

            // 固定片头波形（优先使用 asset.peaks，缺失时使用异步解码缓存）
            const voKey = `${state.introVoiceover?.filePath || ''}|${state.introVoiceover?.audioUrl || ''}`;
            const rawVoPeaks =
              state.introVoiceover?.peaks && state.introVoiceover.peaks.length >= 16
                ? state.introVoiceover.peaks
                : introVoFallbackPeaksRef.current?.key === voKey
                ? introVoFallbackPeaksRef.current.peaks
                : [];
            const waveTop = RULER_H + 22;
            const waveBot = RULER_H + speakerAreaH - 5;
            if (waveBot > waveTop + 6) {
              const waveMid = (waveTop + waveBot) / 2;
              const maxHalf = (waveBot - waveTop) * 0.45;
              const hasRealVoPeaks = rawVoPeaks.length >= 16;
              ctx.strokeStyle = isVoHover ? 'rgba(253, 224, 71, 0.85)' : 'rgba(251, 191, 36, 0.72)';
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              for (let x = Math.floor(vx0) + 1; x < Math.ceil(vx1) - 1; x += 2) {
                const rel = Math.max(0, Math.min(1, (x - fullVx0) / fullVw));
                let amp = 0.18;
                if (hasRealVoPeaks) {
                  const pIdx = Math.min(
                    rawVoPeaks.length - 1,
                    Math.max(0, Math.floor(rel * rawVoPeaks.length))
                  );
                  amp = Math.max(0.06, Math.min(1, rawVoPeaks[pIdx] || 0));
                } else {
                  amp = 0.16 + 0.12 * Math.abs(Math.sin(rel * 18));
                }
                const hPx = Math.max(1, amp * maxHalf);
                const xa = x + 0.5;
                ctx.moveTo(xa, waveMid - hPx);
                ctx.lineTo(xa, waveMid + hPx);
              }
              ctx.stroke();
            }

            // 固定片头顶部抓手条（与片头金句抓手样式统一）
            const barY = RULER_H + 3;
            const barH = 16;
            const voLabel = `⠿ 固定片头 @${introVoStartSec.toFixed(1)}s`;
            ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
            const textW = ctx.measureText(voLabel).width + 14;
            const pillW = Math.min(Math.max(58, vx1 - vx0 - 4), textW);
            const pillX = Math.max(2, vx0 + 2);
            ctx.fillStyle = isVoHover ? 'rgba(217, 119, 6, 0.96)' : 'rgba(180, 83, 9, 0.88)';
            ctx.beginPath();
            ctx.roundRect(pillX, barY, pillW, barH, 3);
            ctx.fill();
            ctx.strokeStyle = isVoHover ? '#fde047' : 'rgba(251, 191, 36, 0.65)';
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = '#fffbeb';
            ctx.textBaseline = 'middle';
            ctx.save();
            ctx.beginPath();
            ctx.rect(pillX + 2, barY, Math.max(0, pillW - 4), barH);
            ctx.clip();
            ctx.fillText(voLabel, pillX + 6, barY + barH / 2 + 0.5);
            ctx.restore();
            introVoGrabHitBoxRef.current = {
              x1: pillX,
              y1: barY,
              x2: pillX + pillW,
              y2: barY + barH,
            };
            ctx.restore();
          }
        }
      }

      if (effectiveMainContentStartSec > 0.05 || typeof state.mainContentStartSec === 'number') {
        const msR = Math.max(0, Math.min(1, effectiveMainContentStartSec / totalSec));
        if (msR >= effViewStart && msR <= viewEndRatio) {
          const mx = Math.round(ratioToX(msR)) + 0.5;
          const isHovered = hoverZoneRef.current === 'main_content_start';
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isHovered ? '#38bdf8' : 'rgba(56, 189, 248, 0.8)';
          ctx.lineWidth = isHovered ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(mx, RULER_H);
          ctx.lineTo(mx, H);
          ctx.stroke();
          ctx.setLineDash([]);

          const label = `▶ 正式内容 ${formatMmSs(effectiveMainContentStartSec)}`;
          ctx.font = '600 9px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          const lw = ctx.measureText(label).width + 10;
          const lx = Math.max(2, Math.min(W - lw - 2, mx + 4));
          ctx.fillStyle = isHovered ? '#0284c7' : 'rgba(14, 116, 144, 0.92)';
          ctx.beginPath();
          ctx.roundRect(lx, RULER_H + 4, lw, 15, 3);
          ctx.fill();
          ctx.fillStyle = '#f0f9ff';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, lx + 5, RULER_H + 11.5);
          ctx.restore();
        }
      }
    }

    // 8. DAW Playhead Cursor (Distinct color & shape for Snap vs Free selection modes)
    const playRatio = playheadSec / totalSec;
    if (playRatio >= effViewStart - 0.002 && playRatio <= viewEndRatio + 0.002) {
      const px = Math.max(0.5, Math.min(W - 0.5, ratioToX(playRatio)));
      const headHighlighted = playheadDragging || hoverZoneRef.current === 'playhead';
      const lineStartY = hasTwoBandRuler ? topRulerBandH - 0.5 : RULER_H;
      const isFreeCursor = selectionMode === 'free';

      ctx.save();
      ctx.strokeStyle = isFreeCursor
        ? headHighlighted
          ? 'rgba(251, 146, 60, 0.48)'
          : 'rgba(249, 115, 22, 0.30)'
        : headHighlighted
          ? 'rgba(125, 211, 252, 0.48)'
          : 'rgba(56, 189, 248, 0.30)';
      ctx.lineWidth = headHighlighted ? 6 : 4;
      ctx.beginPath();
      ctx.moveTo(px, lineStartY);
      ctx.lineTo(px, H);
      ctx.stroke();

      if (isFreeCursor) {
        ctx.setLineDash([5, 3]);
      }
      ctx.strokeStyle = isFreeCursor
        ? headHighlighted
          ? '#fdba74'
          : '#fb923c'
        : headHighlighted
          ? '#7dd3fc'
          : '#38bdf8';
      ctx.lineWidth = headHighlighted ? 2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(px, hasTwoBandRuler ? topRulerBandH - 0.5 : RULER_H - 2);
      ctx.lineTo(px, H);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isFreeCursor
        ? headHighlighted
          ? '#fdba74'
          : '#f97316'
        : headHighlighted
          ? '#7dd3fc'
          : '#0ea5e9';
      ctx.beginPath();
      if (isFreeCursor) {
        // Free mode: sharp inverted triangle cap
        const capHalfW = hasTwoBandRuler
          ? headHighlighted
            ? 6
            : 5
          : headHighlighted
            ? 7
            : 6;
        const capBottomY = hasTwoBandRuler ? 13.5 : 18.5;
        ctx.moveTo(px - capHalfW, hasTwoBandRuler ? 1 : 2);
        ctx.lineTo(px + capHalfW, hasTwoBandRuler ? 1 : 2);
        ctx.lineTo(px, capBottomY);
      } else if (hasTwoBandRuler) {
        const capHalfW = headHighlighted ? 5.5 : 4.5;
        ctx.moveTo(px - capHalfW, 1);
        ctx.lineTo(px + capHalfW, 1);
        ctx.lineTo(px + capHalfW, 8.5);
        ctx.lineTo(px, 13.5);
        ctx.lineTo(px - capHalfW, 8.5);
      } else {
        ctx.moveTo(px - (headHighlighted ? 6.5 : 5.5), 2);
        ctx.lineTo(px + (headHighlighted ? 6.5 : 5.5), 2);
        ctx.lineTo(px + (headHighlighted ? 6.5 : 5.5), 12);
        ctx.lineTo(px, 19);
        ctx.lineTo(px - (headHighlighted ? 6.5 : 5.5), 12);
      }
      ctx.closePath();
      ctx.fill();

      if (headHighlighted) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }, [
    getEffectivePlayheadSec,
    canvasMetrics,
    speakerTracks,
    anySolo,
    state.loudnessAligned,
    state.autoSoloMode,
    state.duckAttenuationDb,
    timeline,
    timelineZones,
    totalSec,
    bodyOffsetSec,
    zoom,
    viewStartRatio,
    wordTimelineMode,
    hasTwoBandRuler,
    rulerHeightPx,
    visibleWordAnnotations,
    selectionMode,
    selStartRatio,
    selEndRatio,
    selLaneIdx,
    hoverLaneIdx,
    dragging,
    playheadDragging,
    outroTrimDragging,
    draftOutroDurationSec,
    draftOutroStartSec,
    draftIntroBgm,
    draftMainContentStartSec,
    draftIntroVoStartSec,
    introVoPeaksRev,
    hasIntroVo,
    introVoStartSec,
    introVoEndSec,
    effectiveMainContentStartSec,
    state.coldOpenEnabled,
    state.mainContentStartSec,
    showHighlightZones,
    showProofreadSuggestions,
    isMainStage,
    focusedTurn,
    focusedBlockOverlay,
  ]);

  drawOverlayRef.current = drawOverlayCanvas;

  useEffect(() => {
    drawOverlayCanvas();
  }, [drawOverlayCanvas]);

  useEffect(() => {
    const unsub = subscribePlayhead(() => {
      scheduleOverlayDraw();
    });
    return () => {
      unsub();
      if (overlayDrawRafRef.current !== null) {
        window.cancelAnimationFrame(overlayDrawRafRef.current);
        overlayDrawRafRef.current = null;
      }
    };
  }, []);

  const extractCanvasPos = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return {
        ratio: 0,
        laneIdx: 0,
        hoveredLaneIdx: null as number | null,
        localX: 0,
        localY: 0,
        rectWidth: 0,
        rectHeight: 0,
      };
    }
    const rect = canvas.getBoundingClientRect();
    const RULER_H = rulerHeightPx;
    const localX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const localY = Math.max(0, Math.min(rect.height, clientY - rect.top));

    const normInView = rect.width > 0 ? localX / rect.width : 0;
    const ratio = Math.max(0, Math.min(1, viewStartRatio + normInView / zoom));

    const bodyH = Math.max(1, rect.height - RULER_H);
    const bgmLaneH = hasBgmTrack ? Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(bodyH * 0.2))) : 0;
    const speakerLaneH = (bodyH - bgmLaneH) / Math.max(1, speakerTracks.length);

    let hoveredLaneIdx: number | null = null;
    if (localY < RULER_H) {
      hoveredLaneIdx = null;
    } else {
      const localYInBody = localY - RULER_H;
      const speakerAreaH = speakerTracks.length * speakerLaneH;
      if (hasBgmTrack && localYInBody >= speakerAreaH - 1) {
        hoveredLaneIdx = speakerTracks.length;
      } else {
        hoveredLaneIdx = Math.max(
          0,
          Math.min(speakerTracks.length - 1, Math.floor(localYInBody / Math.max(1, speakerLaneH)))
        );
      }
    }
    const laneIdx = hoveredLaneIdx ?? 0;

    return { ratio, laneIdx, hoveredLaneIdx, localX, localY, rectWidth: rect.width, rectHeight: rect.height };
  };

  const detectCanvasHoverZone = (
    localX: number,
    localY: number,
    rectWidth: number,
    rectHeight: number
  ): HoverZoneType => {
    hoveredHighlightIdRef.current = null;
    hoveredProofreadIdRef.current = null;
    hoveredBgmClipIdRef.current = null;

    // 1. 优先检测底部的 BGM 垫乐轨道（避免被上方音轨的金句边缘截胡）
    if (rectWidth > 0 && totalSec > 0 && hasBgmTrack && bgmClipHitBoxesRef.current.length > 0) {
      const bodyH = Math.max(1, rectHeight - rulerHeightPx);
      const bgmLaneH = Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(bodyH * 0.2)));
      const speakerLaneH = (bodyH - bgmLaneH) / Math.max(1, speakerTracks.length);
      const bgmTop = rulerHeightPx + speakerTracks.length * speakerLaneH;
      if (localY >= bgmTop - 2 && localY <= rectHeight + 2) {
        for (let bi = bgmClipHitBoxesRef.current.length - 1; bi >= 0; bi--) {
          const box = bgmClipHitBoxesRef.current[bi];
          if (Math.abs(localX - box.x0) <= 8) {
            hoveredBgmClipIdRef.current = box.clip.id;
            return 'bgm_clip_left';
          }
          if (Math.abs(localX - box.x1) <= 8) {
            hoveredBgmClipIdRef.current = box.clip.id;
            return 'bgm_clip_right';
          }
          if (localX >= box.x0 - 2 && localX <= box.x1 + 2) {
            hoveredBgmClipIdRef.current = box.clip.id;
            return 'bgm_clip_move';
          }
        }
        return 'none';
      }
    }

    if (showProofreadSuggestions && proofreadBadgeHitBoxesRef.current.length > 0) {
      for (const box of proofreadBadgeHitBoxesRef.current) {
        if (localX >= box.x1 && localX <= box.x2 && localY >= box.y1 && localY <= box.y2) {
          hoveredProofreadIdRef.current = box.annotation.id;
          return 'proofread_badge';
        }
      }
    }
    if (showCutMarkers && cutBadgeHitBoxesRef.current.length > 0) {
      for (const box of cutBadgeHitBoxesRef.current) {
        if (localX >= box.x1 && localX <= box.x2 && localY >= box.y1 && localY <= box.y2) {
          return 'cut_badge';
        }
      }
    }
    if (isMainStage && localY > rulerHeightPx) {
      const voGb = introVoGrabHitBoxRef.current;
      if (voGb && localX >= voGb.x1 && localX <= voGb.x2 && localY >= voGb.y1 && localY <= voGb.y2) {
        return 'intro_vo_move';
      }
    }
    if (isMainStage && state.coldOpenEnabled && localY > rulerHeightPx) {
      const gb = coldGroupGrabHitBoxRef.current;
      if (gb && localX >= gb.x1 && localX <= gb.x2 && localY >= gb.y1 && localY <= gb.y2) {
        return 'cold_highlight_group_move';
      }
      for (const box of coldHighlightBadgeHitBoxesRef.current) {
        if (localX >= box.x1 && localX <= box.x2 && localY >= box.y1 && localY <= box.y2) {
          hoveredHighlightIdRef.current = box.highlightId;
          return 'cold_highlight_move';
        }
      }
      for (const edge of coldHighlightEdgeHitBoxesRef.current) {
        if (Math.abs(localX - edge.x1) <= 6) {
          hoveredHighlightIdRef.current = edge.highlightId;
          return 'cold_highlight_right';
        }
        if (Math.abs(localX - edge.x0) <= 6) {
          hoveredHighlightIdRef.current = edge.highlightId;
          return 'cold_highlight_left';
        }
      }
    }
    if (showHighlightZones && localY > rulerHeightPx) {
      for (const box of highlightBadgeHitBoxesRef.current) {
        if (localX >= box.x1 && localX <= box.x2 && localY >= box.y1 && localY <= box.y2) {
          hoveredHighlightIdRef.current = box.highlightId;
          return 'highlight_move';
        }
      }
      for (const edge of highlightEdgeHitBoxesRef.current) {
        if (Math.abs(localX - edge.x1) <= 6) {
          hoveredHighlightIdRef.current = edge.highlightId;
          return 'highlight_right';
        }
        if (Math.abs(localX - edge.x0) <= 6) {
          hoveredHighlightIdRef.current = edge.highlightId;
          return 'highlight_left';
        }
      }
    }
    if (rectWidth > 0 && totalSec > 0) {
      const viewSpan = 1 / zoom;
      const playRatio = getEffectivePlayheadSec() / totalSec;
      if (playRatio >= viewStartRatio - 0.01 && playRatio <= viewStartRatio + viewSpan + 0.01) {
        const phPx = Math.max(
          0.5,
          Math.min(rectWidth - 0.5, ((playRatio - viewStartRatio) / viewSpan) * rectWidth)
        );
        const hitRadius = localY <= rulerHeightPx + 1 ? 9 : 6;
        if (Math.abs(localX - phPx) <= hitRadius) return 'playhead';
      }

      // 检测剪辑选区框左右抓手（限定在主音轨高度内）
      if (hasValidRange && selStartRatio !== null && selEndRatio !== null) {
        const bodyH = Math.max(1, rectHeight - rulerHeightPx);
        const bgmLaneH = hasBgmTrack
          ? Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(bodyH * 0.2)))
          : 0;
        const speakerAreaH = Math.max(1, bodyH - bgmLaneH);
        if (localY > rulerHeightPx && localY <= rulerHeightPx + speakerAreaH + 2) {
          const r1 = Math.min(selStartRatio, selEndRatio);
          const r2 = Math.max(selStartRatio, selEndRatio);
          const viewEnd = viewStartRatio + viewSpan;
          if (r2 >= viewStartRatio && r1 <= viewEnd) {
            const sx0 = ((r1 - viewStartRatio) / viewSpan) * rectWidth;
            const sx1 = ((r2 - viewStartRatio) / viewSpan) * rectWidth;
            const hitEdge = hitTestSelectionEdge(localX, sx0, sx1, 8);
            if (hitEdge === 'left' && r1 >= viewStartRatio - 0.005) {
              return 'selection_left';
            }
            if (hitEdge === 'right' && r2 <= viewEnd + 0.005) {
              return 'selection_right';
            }
          }
        }
      }

      // 检查正式内容开始时间线与固定片头块
      if (isMainStage && localY > rulerHeightPx) {
        if (effectiveMainContentStartSec > 0.05 || typeof state.mainContentStartSec === 'number') {
          const mainPx = ((effectiveMainContentStartSec / totalSec - viewStartRatio) / viewSpan) * rectWidth;
          if (Math.abs(localX - mainPx) <= 6) {
            return 'main_content_start';
          }
        }
        if (hasIntroVo && timeline.introVoiceoverDurationSec > 0 && localY <= rulerHeightPx + 42) {
          const voX0 = ((introVoStartSec / totalSec - viewStartRatio) / viewSpan) * rectWidth;
          const voX1 = ((introVoEndSec / totalSec - viewStartRatio) / viewSpan) * rectWidth;
          if (localX >= voX0 - 4 && localX <= voX1 + 4) {
            return 'intro_vo_move';
          }
        }
      }
    }
    return localY <= rulerHeightPx + 1 ? 'ruler' : 'none';
  };

  const resolveDragRatioWithAutoPan = (
    localX: number,
    rectWidth: number,
    fallbackRatio: number
  ): number => {
    if (zoom <= 1.01 || rectWidth <= 0) return fallbackRatio;
    const viewSpan = 1 / zoom;
    const maxStart = Math.max(0, 1 - viewSpan);
    const edgeThreshold = 18;
    if (localX < edgeThreshold && viewStartRatio > 0) {
      const factor = Math.max(0.2, (edgeThreshold - localX) / edgeThreshold);
      const nextStart = Math.max(0, viewStartRatio - Math.min(viewStartRatio, viewSpan * 0.03 * factor));
      setViewStartRatio(nextStart);
      return Math.max(0, Math.min(1, nextStart + (localX / rectWidth) * viewSpan));
    }
    if (localX > rectWidth - edgeThreshold && viewStartRatio < maxStart) {
      const factor = Math.max(0.2, (localX - (rectWidth - edgeThreshold)) / edgeThreshold);
      const nextStart = Math.min(
        maxStart,
        viewStartRatio + Math.min(maxStart - viewStartRatio, viewSpan * 0.03 * factor)
      );
      setViewStartRatio(nextStart);
      return Math.max(0, Math.min(1, nextStart + (localX / rectWidth) * viewSpan));
    }
    return fallbackRatio;
  };

  const centerFocusedTurnInDeck = (behavior: ScrollBehavior = 'smooth') => {
    if (!isMainStage || deckCollapsed || focusTurnIdx < 0) return;
    const focused = speakerDeckTurns[focusTurnIdx];
    const container = deckScrollRef.current;
    if (!focused || !container) return;
    const card = turnItemRefs.current.get(focused.turnKey);
    if (!card) return;

    const turnChanged = prevFocusedTurnIdxRef.current !== focusTurnIdx;
    prevFocusedTurnIdxRef.current = focusTurnIdx;

    // 仅在发言人轮次切换（一段一段跳过）或主动拖拽指针时调整外层卡片位置，播放时不随单字频繁抖动滚动
    if (turnChanged || playheadDragging || scrubbing) {
      if (deckFlowMode === 'horizontal') {
        const targetLeft = Math.max(
          0,
          card.offsetLeft - container.clientWidth * 0.5 + card.offsetWidth * 0.5
        );
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ left: targetLeft, behavior });
        } else {
          container.scrollLeft = targetLeft;
        }
      } else {
        const targetTop = Math.max(
          0,
          card.offsetTop - container.clientHeight * 0.5 + card.offsetHeight * 0.5
        );
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ top: targetTop, behavior });
        } else {
          container.scrollTop = targetTop;
        }
      }
    }

    const tokenStream = card.querySelector<HTMLElement>('[data-token-stream="1"]');
    const activeTokenEl = card.querySelector<HTMLElement>('[data-active-token="1"]');
    if (tokenStream && activeTokenEl && tokenStream.scrollHeight > tokenStream.clientHeight + 2) {
      const streamRect = tokenStream.getBoundingClientRect();
      const tokenRect = activeTokenEl.getBoundingClientRect();
      // 一段一段跳过：词在可见舒适区间内（上方留 10px，下方留 24px）保持静止，超出边界时才分段翻页跳过
      const isComfortablyVisible =
        tokenRect.top >= streamRect.top + 8 &&
        tokenRect.bottom <= streamRect.bottom - 20;

      if (!isComfortablyVisible || turnChanged) {
        const tokenOffsetInStream = tokenRect.top - streamRect.top + tokenStream.scrollTop;
        const desiredTop = Math.max(
          0,
          tokenOffsetInStream - tokenStream.clientHeight * 0.25
        );
        if (typeof tokenStream.scrollTo === 'function') {
          tokenStream.scrollTo({ top: desiredTop, behavior });
        } else {
          tokenStream.scrollTop = desiredTop;
        }
      }
    }
  };

  useEffect(() => {
    if (!isMainStage || deckCollapsed || focusTurnIdx < 0) return;
    if (!hasValidRange && !playheadDragging && !scrubbing && Date.now() < manualScrollLockUntilRef.current) {
      return;
    }
    centerFocusedTurnInDeck(playheadDragging || scrubbing ? 'auto' : 'smooth');
  }, [isMainStage, deckCollapsed, deckFlowMode, focusTurnIdx, activeTokenId, playheadDragging, scrubbing]);

  const resolveDeckRangeStartSec = (idxA: number, idxB: number, fallbackSec: number): number => {
    const lo = Math.min(idxA, idxB);
    const hi = Math.max(idxA, idxB);
    for (let k = lo; k <= hi; k++) {
      const sec = startSecByFlatIndex.get(k);
      if (typeof sec === 'number') return sec;
    }
    return fallbackSec;
  };

  const speakerDeckTurnsRef = useRef<SpeakerDeckTurn[]>([]);
  speakerDeckTurnsRef.current = speakerDeckTurns;
  const deckFlowModeRef = useRef(deckFlowMode);
  deckFlowModeRef.current = deckFlowMode;
  const editingHintTokenIdRef = useRef<string | null>(editingHintTokenId);
  editingHintTokenIdRef.current = editingHintTokenId;
  const cancelingHintRef = useRef<boolean>(false);
  const draftHintTextRef = useRef<string>(draftHintText);
  draftHintTextRef.current = draftHintText;
  const saveHintToGlossaryRef = useRef<boolean>(saveHintToGlossary);
  saveHintToGlossaryRef.current = saveHintToGlossary;

  const syncDeckVisibleRangeNow = useCallback(() => {
    const container = deckScrollRef.current;
    const turns = speakerDeckTurnsRef.current;
    if (!container || turns.length === 0) return;

    let nextStart = 0;
    let nextEnd = Math.min(turns.length - 1, 24);
    const buffer = 6;

    if (deckFlowModeRef.current === 'horizontal') {
      const left = container.scrollLeft;
      const width = Math.max(136, container.clientWidth > 0 ? container.clientWidth : 400);
      const right = left + width;
      const firstEl = turnItemRefs.current.get(turns[0].turnKey);
      if (firstEl) {
        let lo = 0;
        let hi = turns.length - 1;
        let firstVis = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const el = turnItemRefs.current.get(turns[mid].turnKey);
          if (!el) break;
          if (el.offsetLeft + el.offsetWidth >= left) {
            firstVis = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        lo = firstVis;
        hi = turns.length - 1;
        let lastVis = Math.min(turns.length - 1, firstVis + 16);
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const el = turnItemRefs.current.get(turns[mid].turnKey);
          if (!el) break;
          if (el.offsetLeft <= right) {
            lastVis = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        nextStart = Math.max(0, firstVis - 8);
        nextEnd = Math.min(turns.length - 1, lastVis + 8);
      } else {
        nextStart = Math.max(0, Math.floor(left / 260) - 8);
        nextEnd = Math.min(turns.length - 1, Math.ceil(right / 136) + 8);
      }
    } else {
      const top = container.scrollTop;
      const bottom = top + Math.max(120, container.clientHeight);
      const firstEl = turnItemRefs.current.get(turns[0].turnKey);
      if (firstEl) {
        let lo = 0;
        let hi = turns.length - 1;
        let firstVis = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const el = turnItemRefs.current.get(turns[mid].turnKey);
          if (!el) break;
          if (el.offsetTop + el.offsetHeight >= top) {
            firstVis = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        lo = firstVis;
        hi = turns.length - 1;
        let lastVis = Math.min(turns.length - 1, firstVis + 12);
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const el = turnItemRefs.current.get(turns[mid].turnKey);
          if (!el) break;
          if (el.offsetTop <= bottom) {
            lastVis = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        nextStart = Math.max(0, firstVis - buffer);
        nextEnd = Math.min(turns.length - 1, lastVis + buffer);
      }
    }

    setDeckVisibleRange((prev) =>
      prev.start === nextStart && prev.end === nextEnd
        ? prev
        : { start: nextStart, end: nextEnd }
    );
  }, []);

  useEffect(() => {
    if (!isMainStage || deckCollapsed || speakerDeckTurns.length === 0) return;
    if (deckScrollRafRef.current !== null) {
      window.cancelAnimationFrame(deckScrollRafRef.current);
    }
    deckScrollRafRef.current = window.requestAnimationFrame(() => {
      deckScrollRafRef.current = null;
      syncDeckVisibleRangeNow();
    });
  }, [
    isMainStage,
    deckCollapsed,
    deckFlowMode,
    focusTurnIdx,
    speakerDeckTurns.length,
    syncDeckVisibleRangeNow,
  ]);

  useEffect(() => {
    return () => {
      if (deckScrollRafRef.current !== null) {
        window.cancelAnimationFrame(deckScrollRafRef.current);
        deckScrollRafRef.current = null;
      }
    };
  }, []);

  const deckActionHandlersRef = useRef({
    seekTurn: (_turn: SpeakerDeckTurn) => {},
    focusTurnWaveform: (_turn: SpeakerDeckTurn) => {},
    seekToken: (_turn: SpeakerDeckTurn, _sec: number) => {},
    resolveRangeStartSec: resolveDeckRangeStartSec,
    onSelectRange,
    onSelectToken,
    onShortenSilence,
    onDeleteTokenIds,
    onMuteTokenIds,
    onApplyManualCorrection,
    onToggleOverlapMute,
    onToggleOverlapKeepFull,
  });

  deckActionHandlersRef.current = {
    seekTurn: (turn) => {
      manualScrollLockUntilRef.current = 0;
      seekPlayheadWithoutZoom(turn.editedStartSec, {
        startSec: turn.editedStartSec,
        endSec: turn.editedEndSec,
        speakerId: turn.speakerId,
      });
    },
    focusTurnWaveform: (turn) => {
      manualScrollLockUntilRef.current = 0;
      focusWaveformBlockRange(
        turn.editedStartSec,
        turn.editedEndSec,
        turn.speakerId,
        turn.editedStartSec,
        false,
        true
      );
    },
    seekToken: (turn, sec) => {
      manualScrollLockUntilRef.current = 0;
      seekPlayheadWithoutZoom(sec, {
        startSec: turn.editedStartSec,
        endSec: turn.editedEndSec,
        speakerId: turn.speakerId,
      });
    },
    resolveRangeStartSec: resolveDeckRangeStartSec,
    onSelectRange,
    onSelectToken,
    onShortenSilence,
    onDeleteTokenIds,
    onMuteTokenIds,
    onApplyManualCorrection,
    onToggleOverlapMute,
    onToggleOverlapKeepFull,
  };

  const deckCallbacks = useMemo<DeckTurnCallbacks>(
    () => ({
      registerTurnRef: (turnKey, el) => {
        if (el) turnItemRefs.current.set(turnKey, el);
        else turnItemRefs.current.delete(turnKey);
      },
      onHoverTurn: (idx) => {
        setHoveredTurnIdx((prev) => (prev === idx ? prev : idx));
      },
      onSeekTurn: (turn) => {
        deckActionHandlersRef.current.seekTurn(turn);
      },
      onFocusTurnWaveform: (turn) => {
        deckActionHandlersRef.current.focusTurnWaveform(turn);
      },
      onTokenMouseDown: (e, turn, flatIndex, editedStartSec) => {
        if (e.button !== 0 || e.shiftKey) return;
        if (e.altKey) {
          e.stopPropagation();
          deckActionHandlersRef.current.seekToken(turn, editedStartSec);
          return;
        }
        deckDragSelectRef.current = {
          active: true,
          moved: false,
          anchorIdx: flatIndex,
          lastEndIdx: flatIndex,
          additive: e.metaKey || e.ctrlKey,
          startX: e.clientX,
          startY: e.clientY,
        };
      },
      onTokenMouseEnter: (flatIndex) => {
        const drag = deckDragSelectRef.current;
        const rangeCb = deckActionHandlersRef.current.onSelectRange;
        if (drag.active && rangeCb) {
          if (drag.lastEndIdx === flatIndex && drag.moved) return;
          drag.moved = true;
          drag.lastEndIdx = flatIndex;
          rangeCb(drag.anchorIdx, flatIndex, drag.additive);
        }
      },
      onTokenClick: (e, turn, tokenId, flatIndex, editedStartSec) => {
        e.stopPropagation();
        if (e.altKey) return;
        manualScrollLockUntilRef.current = 0;
        if (deckDragSelectRef.current.moved) {
          deckDragSelectRef.current.moved = false;
          const startAnchorSec = deckActionHandlersRef.current.resolveRangeStartSec(
            deckDragSelectRef.current.anchorIdx,
            flatIndex,
            editedStartSec
          );
          deckActionHandlersRef.current.seekToken(turn, startAnchorSec);
          deckLastClickedIdxRef.current = flatIndex;
          return;
        }
        const jumpAnchorSec =
          e.shiftKey && deckLastClickedIdxRef.current !== null
            ? deckActionHandlersRef.current.resolveRangeStartSec(
                deckLastClickedIdxRef.current,
                flatIndex,
                editedStartSec
              )
            : editedStartSec;
        if (!e.metaKey && !e.ctrlKey) {
          deckActionHandlersRef.current.seekToken(turn, jumpAnchorSec);
        }
        deckLastClickedIdxRef.current = flatIndex;
        deckActionHandlersRef.current.onSelectToken?.(
          tokenId,
          flatIndex,
          e.shiftKey,
          e.metaKey || e.ctrlKey
        );
      },
      onTokenBleepClick: (e, turn, tokenId, flatIndex, editedStartSec) => {
        e.stopPropagation();
        deckActionHandlersRef.current.seekToken(turn, editedStartSec);
        deckLastClickedIdxRef.current = flatIndex;
        deckActionHandlersRef.current.onSelectToken?.(
          tokenId,
          flatIndex,
          e.shiftKey,
          e.metaKey || e.ctrlKey
        );
      },
      onStartEditHint: (tokenId, text) => {
        cancelingHintRef.current = false;
        editingHintTokenIdRef.current = tokenId;
        setEditingHintTokenId(tokenId);
        setDraftHintText(text);
      },
      onDraftHintChange: (text) => {
        setDraftHintText(text);
      },
      onCommitHint: (tokenId) => {
        if (editingHintTokenIdRef.current !== tokenId) return;
        editingHintTokenIdRef.current = null;
        const canceled = cancelingHintRef.current;
        cancelingHintRef.current = false;
        const trimmed = draftHintTextRef.current.trim();
        if (!canceled && trimmed && deckActionHandlersRef.current.onApplyManualCorrection) {
          deckActionHandlersRef.current.onApplyManualCorrection(
            tokenId,
            trimmed,
            saveHintToGlossaryRef.current
          );
        }
        setEditingHintTokenId(null);
      },
      onCancelHint: () => {
        cancelingHintRef.current = true;
        editingHintTokenIdRef.current = null;
        setEditingHintTokenId(null);
      },
      onToggleSaveToGlossary: (checked) => {
        setSaveHintToGlossary(checked);
      },
      onShortenSilence: (tokenId) => {
        deckActionHandlersRef.current.onShortenSilence?.(tokenId);
      },
      onDeleteTurn: (tokenIds) => {
        deckActionHandlersRef.current.onDeleteTokenIds?.(tokenIds);
      },
      onMuteTurn: (tokenIds) => {
        deckActionHandlersRef.current.onMuteTokenIds?.(tokenIds);
      },
      onToggleOverlapMute: (blockId, fallbackOv) => {
        deckActionHandlersRef.current.onToggleOverlapMute?.(blockId, fallbackOv);
      },
      onToggleOverlapKeepFull: (blockId, fallbackOv) => {
        deckActionHandlersRef.current.onToggleOverlapKeepFull?.(blockId, fallbackOv);
      },
      onSelectOverlapRange: (startSec, endSec) => {
        const r1 = Math.max(0, startSec / totalSec);
        const r2 = Math.min(1, endSec / totalSec);
        rawSelRangeRef.current = null;
        setSelStartRatio(r1);
        setSelEndRatio(r2);
        onSeekToSec(startSec);
      },
      onCutOverlapRange: (startSec, endSec) => {
        onWaveformCutAction(startSec, endSec, 'ripple_all');
      },
    }),
    []
  );

  const [localDeckPosition, setLocalDeckPosition] = useState<'top' | 'bottom'>('top');
  const effectiveDeckPosition = speakerDeckPosition ?? localDeckPosition;
  const toggleDeckPosition = () => {
    const nextPos: 'top' | 'bottom' = effectiveDeckPosition === 'top' ? 'bottom' : 'top';
    if (onChangeSpeakerDeckPosition) {
      onChangeSpeakerDeckPosition(nextPos);
    } else {
      setLocalDeckPosition(nextPos);
    }
  };

  const handleStartResizeDeckHeight = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = deckHeight;
    const dir = effectiveDeckPosition === 'bottom' ? -1 : 1;
    setResizingDeck(true);

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';

    let rafId: number | null = null;
    let pendingHeight: number | null = null;

    const onPointerMove = (ev: PointerEvent) => {
      const deltaY = (ev.clientY - startY) * dir;
      const maxDeckH =
        typeof window === 'undefined' ? 340 : Math.max(188, Math.floor(window.innerHeight * 0.44));
      pendingHeight = Math.round(Math.max(96, Math.min(maxDeckH, startHeight + deltaY)));
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (pendingHeight !== null) {
          setDeckHeight(pendingHeight);
        }
      });
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setResizingDeck(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const adjustZoomStep = (factor: number) => {
    applyZoomAtAnchor(zoom * factor);
  };

  const handleFocusPrecisionWindow = () => {
    // One-click jump into a >100x word/character annotated timeline window (further zoomable down to 0.25s)
    const targetSec = visibleWindowSec <= 5 ? Math.max(MIN_VISIBLE_SEC, visibleWindowSec / 2.5) : 4.0;
    const desiredZoom = Math.min(maxZoom, Math.max(WORD_TIMELINE_MIN_ZOOM, totalSec / targetSec));
    applyZoomAtAnchor(desiredZoom);
  };

  const handleStartResizeHeight = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = dockHeight;
    setResizingHeight(true);

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';

    let rafId: number | null = null;
    let pendingHeight: number | null = null;

    const onPointerMove = (ev: PointerEvent) => {
      const deltaY = startY - ev.clientY;
      pendingHeight = Math.round(
        Math.max(MIN_DOCK_HEIGHT, Math.min(getMaxDockHeight(), startHeight + deltaY))
      );
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (pendingHeight !== null) {
          setDockHeight(pendingHeight);
        }
      });
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setResizingHeight(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const OuterTag = isMainStage ? 'main' : 'footer';
  const outerClassName = isMainStage
    ? 'flex-1 min-w-0 relative flex flex-col h-full min-h-0 overflow-hidden bg-zinc-950 px-3.5 pt-2.5 pb-2.5 select-none'
    : 'relative shrink-0 border-t border-zinc-800/90 bg-zinc-900/95 px-4 pt-2.5 pb-2 select-none';
  const selectedCount = selectedTokenIds?.size ?? 0;

  return (
    <OuterTag className={outerClassName}>
      {/* Top Drag-Resize Splitter Handle (dock mode only) */}
      {!isMainStage && (
        <div
          onPointerDown={handleStartResizeHeight}
          onDoubleClick={() => setDockHeight(DEFAULT_DOCK_HEIGHT)}
          title="上下拖拽调节波形精剪台高度（双击恢复默认高度）"
          className="absolute inset-x-0 -top-1.5 h-3 z-20 cursor-ns-resize group flex items-center justify-center"
        >
          <div
            className={`w-full h-[2px] transition-colors ${
              resizingHeight
                ? 'bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.8)]'
                : 'bg-transparent group-hover:bg-blue-500/55'
            }`}
          />
          <div
            className={`absolute px-2.5 py-0.5 rounded-full border bg-zinc-900/95 flex items-center gap-1 transition ${
              resizingHeight
                ? 'border-blue-400 shadow-[0_0_10px_rgba(59,130,246,0.45)]'
                : 'border-zinc-700/85 group-hover:border-blue-400/70'
            }`}
          >
            <span
              className={`w-6 h-1 rounded-full transition-colors ${
                resizingHeight ? 'bg-blue-400' : 'bg-zinc-500 group-hover:bg-blue-400'
              }`}
            />
          </div>
        </div>
      )}

      {/* Audition Main Stage Scrollable Speaker-Block Focus & Quick-Edit Deck */}
      {isMainStage && (
        <section
          className={`shrink-0 rounded-xl border border-zinc-800/90 bg-zinc-900/85 overflow-hidden flex flex-col ${
            effectiveDeckPosition === 'bottom' ? 'order-3 mt-2' : 'mb-2'
          }`}
        >
          {!deckCollapsed && effectiveDeckPosition === 'bottom' && (
            <div
              onPointerDown={handleStartResizeDeckHeight}
              onDoubleClick={() => setDeckHeight(DEFAULT_DECK_HEIGHT)}
              title="上下拖拽调整发言块提示区高度（双击恢复默认高度）"
              className={`h-1.5 border-b border-zinc-800/80 cursor-ns-resize flex items-center justify-center transition-colors ${
                resizingDeck ? 'bg-blue-500/30' : 'bg-zinc-900/90 hover:bg-zinc-800'
              }`}
            >
              <span
                className={`w-8 h-0.5 rounded-full ${
                  resizingDeck ? 'bg-blue-400' : 'bg-zinc-600'
                }`}
              />
            </div>
          )}
          <div className="px-3 py-1.5 border-b border-zinc-800/80 bg-zinc-900 flex items-center justify-between gap-2 text-xs flex-wrap shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold shrink-0">
                💬 发言块滚动聚焦
              </span>
              {focusedTurn && (
                <>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-100 shrink-0">
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: focusedTurn.speakerColor }}
                    />
                    <span>{focusedTurn.speakerName}</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                    第 {focusTurnIdx + 1}/{speakerDeckTurns.length} 段
                  </span>
                  {focusedTurn.chapterTitle && (
                    <span className="text-[10px] text-zinc-400 truncate max-w-[130px]">
                      · {focusedTurn.chapterTitle}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      manualScrollLockUntilRef.current = 0;
                      centerFocusedTurnInDeck('smooth');
                    }}
                    title="将当前编辑发言块重新居中并显示前后发言人上下文"
                    className="px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 text-[10px] cursor-pointer shrink-0 transition"
                  >
                    定位当前段
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1 flex-wrap shrink-0">
              {onApplyPreferenceSmartCut && (
                <button
                  type="button"
                  onClick={onApplyPreferenceSmartCut}
                  title="执行对谈偏好精剪（消解口吃重说、剔除卡壳口癖、保护自然捧场词与紧凑停顿）"
                  className="px-2 py-0.5 rounded border border-purple-500/60 bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition shadow-xs"
                >
                  <Sparkles className="w-3 h-3 text-purple-300" />
                  <span>偏好精剪</span>
                </button>
              )}
              {onCleanMouthClicks && (
                <button
                  type="button"
                  onClick={onCleanMouthClicks}
                  title="去除气口咂嘴/口水音瞬态"
                  className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 text-[11px] cursor-pointer"
                >
                  💧 去口水音
                </button>
              )}
              {onOpenAsrSettings && (
                <button
                  type="button"
                  onClick={onOpenAsrSettings}
                  title="切换本地 SenseVoice / 配置 DeepSeek 语音识别 API Key"
                  className={`px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer transition ${
                    state.asrConfig?.provider === 'deepseek'
                      ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                      : 'border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700'
                  }`}
                >
                  <Cloud className="w-3 h-3 text-cyan-400" />
                  <span>
                    {state.asrConfig?.provider === 'deepseek' ? 'DeepSeek识别' : '本地识别'}
                  </span>
                </button>
              )}
              {onRetranscribe && (
                <button
                  type="button"
                  onClick={onRetranscribe}
                  title="使用当前语音识别引擎（本地或 DeepSeek ASR）重新识别全部音轨"
                  className="px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-600/20 hover:bg-cyan-600/35 text-cyan-100 text-[11px] inline-flex items-center gap-1 cursor-pointer transition"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>重识别</span>
                </button>
              )}
              {onUndo && (
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={!canUndo}
                  title="撤销上一步剪辑 (⌘Z)"
                  className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <Undo2 className="w-3 h-3" />
                  <span>撤销</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setDeckFlowMode((m) => (m === 'horizontal' ? 'vertical' : 'horizontal'))
                }
                title="切换发言块排列方式：横向时间轴卡片 / 纵向多行列表"
                className="px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {deckFlowMode === 'horizontal' ? (
                  <>
                    <Rows3 className="w-3 h-3 text-emerald-400" />
                    <span>竖排</span>
                  </>
                ) : (
                  <>
                    <Columns3 className="w-3 h-3 text-emerald-400" />
                    <span>横排</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={toggleDeckPosition}
                title={
                  effectiveDeckPosition === 'top'
                    ? '将发言块移动到音轨下方'
                    : '将发言块移动到音轨上方'
                }
                className="px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {effectiveDeckPosition === 'top' ? (
                  <>
                    <PanelBottom className="w-3 h-3 text-blue-400" />
                    <span>置于下方</span>
                  </>
                ) : (
                  <>
                    <PanelTop className="w-3 h-3 text-blue-400" />
                    <span>置于上方</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setDeckCollapsed((v) => !v)}
                className="px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
              >
                {deckCollapsed ? (
                  <>
                    <ArrowDown className="w-3 h-3" />
                    <span>展开发言块</span>
                  </>
                ) : (
                  <>
                    <ArrowUp className="w-3 h-3" />
                    <span>收起</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {!deckCollapsed && (
            <>
              <div
                ref={deckScrollRef}
                data-custom-context-menu="true"
                onContextMenu={(e) => {
                  const target = e.target as HTMLElement | null;
                  const tokenEl = target?.closest<HTMLElement>('[data-token-id]');
                  const tokenId = tokenEl?.dataset.tokenId;
                  const flatIdxRaw = tokenEl?.dataset.tokenFlatIdx;
                  let effectiveSelCount = selectedCount;
                  const effectiveIds = new Set<string>(selectedTokenIds ?? []);
                  if (
                    tokenId &&
                    flatIdxRaw !== undefined &&
                    onSelectToken &&
                    (!selectedTokenIds || !selectedTokenIds.has(tokenId))
                  ) {
                    const flatIdx = Number(flatIdxRaw);
                    if (Number.isFinite(flatIdx)) {
                      onSelectToken(tokenId, flatIdx, false, false);
                      effectiveIds.clear();
                      effectiveIds.add(tokenId);
                      effectiveSelCount = 1;
                    }
                  }
                  if (effectiveSelCount === 0) return;

                  const selectedMapped = timeline.mappedTokens.filter(
                    (m) => !m.token.deleted && effectiveIds.has(m.tokenId)
                  );
                  const firstToken = selectedMapped[0];
                  const selectedText = selectedMapped
                    .map((m) => (m.token.type === 'silence' ? '' : m.token.text))
                    .join('')
                    .trim();

                  const items: ContextMenuItem[] = [
                    {
                      type: 'header',
                      id: 'hdr-tokens',
                      label: `已选 ${effectiveSelCount} 词`,
                      meta: firstToken ? formatMmSs(firstToken.editedStartSec) : undefined,
                    },
                  ];
                  if (firstToken) {
                    items.push({
                      type: 'action',
                      id: 'play-token-start',
                      label: '从选中起点播放',
                      icon: Play,
                      tone: 'emerald',
                      onSelect: () => {
                        onSeekToSec(firstToken.editedStartSec);
                        if (!isPlaying) onTogglePlay();
                      },
                    });
                  }
                  if (selectedText) {
                    items.push({
                      type: 'action',
                      id: 'copy-tokens',
                      label: '复制选中文字',
                      icon: Copy,
                      onSelect: () => {
                        void copyTextToClipboard(selectedText).then((ok) => {
                          if (ok) onNotify?.('已复制选中文字');
                        });
                      },
                    });
                  }
                  if (
                    effectiveSelCount === 1 &&
                    firstToken &&
                    firstToken.token.type === 'word' &&
                    onApplyManualCorrection
                  ) {
                    items.push({
                      type: 'action',
                      id: 'correct-token',
                      label: '纠错改字…',
                      icon: Pencil,
                      tone: 'primary',
                      onSelect: () => {
                        cancelingHintRef.current = false;
                        editingHintTokenIdRef.current = firstToken.token.id;
                        setEditingHintTokenId(firstToken.token.id);
                        setDraftHintText(firstToken.token.text);
                      },
                    });
                  }
                  items.push({ type: 'separator', id: 'sep-tok-1' });
                  if (onAddSelectedToHighlight) {
                    items.push({
                      type: 'action',
                      id: 'add-highlight',
                      label: `加入金句 (${effectiveSelCount})`,
                      icon: Sparkles,
                      tone: 'purple',
                      onSelect: onAddSelectedToHighlight,
                    });
                  }
                  if (onRippleDeleteSelected) {
                    items.push({
                      type: 'action',
                      id: 'ripple-delete',
                      label: '切掉选中',
                      icon: Scissors,
                      shortcut: 'Delete',
                      tone: 'danger',
                      onSelect: onRippleDeleteSelected,
                    });
                  }
                  if (onMuteTrackSelected) {
                    items.push({
                      type: 'action',
                      id: 'mute-selected',
                      label: '静音选中',
                      icon: VolumeX,
                      onSelect: onMuteTrackSelected,
                    });
                  }
                  if (onBleepSelected) {
                    items.push({
                      type: 'action',
                      id: 'bleep-selected',
                      label: '哔声消音',
                      icon: ShieldAlert,
                      shortcut: 'B',
                      tone: 'amber',
                      onSelect: onBleepSelected,
                    });
                  }
                  if (onCancelDuckingSelected) {
                    items.push({
                      type: 'action',
                      id: 'toggle-ducking',
                      label: isSelectedTokensAllFullVolume
                        ? '恢复主发言避让'
                        : '切换原声 (取消避让)',
                      icon: Volume2,
                      tone: 'emerald',
                      onSelect: onCancelDuckingSelected,
                    });
                  }
                  if (onClearSelection) {
                    items.push({ type: 'separator', id: 'sep-tok-2' });
                    items.push({
                      type: 'action',
                      id: 'clear-selection',
                      label: '取消选中',
                      shortcut: 'Esc',
                      onSelect: onClearSelection,
                    });
                  }
                  openContextMenuFromEvent(e, items);
                }}
                onScroll={() => {
                  if (deckScrollRafRef.current !== null) return;
                  deckScrollRafRef.current = window.requestAnimationFrame(() => {
                    deckScrollRafRef.current = null;
                    syncDeckVisibleRangeNow();
                  });
                }}
                onWheel={(e) => {
                  manualScrollLockUntilRef.current = Date.now() + 3500;
                  if (
                    deckFlowMode === 'horizontal' &&
                    Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
                    e.currentTarget.scrollWidth > e.currentTarget.clientWidth
                  ) {
                    const target = e.target as HTMLElement | null;
                    const innerStream = target?.closest<HTMLElement>('[data-token-stream="1"]');
                    if (innerStream && innerStream.scrollHeight > innerStream.clientHeight + 2) {
                      return;
                    }
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
                style={{ height: `${deckHeight}px` }}
                className={
                  deckFlowMode === 'horizontal'
                    ? 'relative flex flex-row items-stretch gap-1 overflow-x-auto overflow-y-hidden px-1.5 py-1 bg-zinc-950/80'
                    : 'relative overflow-y-auto px-2 py-1.5 space-y-1 bg-zinc-950/75'
                }
              >
                {speakerDeckTurns.length === 0 ? (
                  <div className="h-full w-full flex items-center justify-center text-[11px] text-zinc-500">
                    暂无字幕或语音文字（可直接在下方多轨波形自由精剪，或导入音频/字幕后在此高亮浏览与快捷剪辑前后发言段）
                  </div>
                ) : (
                  speakerDeckTurns.map((turn, idx) => {
                    const dist = focusTurnIdx >= 0 ? Math.abs(idx - focusTurnIdx) : 99;
                    const isCurrent = idx === focusTurnIdx;
                    const isNeighbor = dist > 0 && dist <= 2;
                    const relOffset = isCurrent ? 0 : isNeighbor ? idx - focusTurnIdx : null;
                    const actionsAlwaysVisible = dist <= 1;
                    const isRangeHit =
                      hasValidRange &&
                      turn.editedEndSec > rangeStartSec + 0.01 &&
                      turn.editedStartSec < rangeEndSec - 0.01;
                    const prevChapter =
                      idx > 0 ? speakerDeckTurns[idx - 1].chapterTitle : undefined;
                    const showChapter = Boolean(
                      turn.chapterTitle && turn.chapterTitle !== prevChapter
                    );
                    const turnSelection = selectedTokensByTurn.get(idx) ?? EMPTY_TOKEN_ID_SET;
                    const renderInteractiveTokens =
                      speakerDeckTurns.length <= 36 ||
                      isCurrent ||
                      dist <= 4 ||
                      hoveredTurnIdx === idx ||
                      editingTurnIdx === idx ||
                      turnSelection.size > 0 ||
                      (idx >= deckVisibleRange.start && idx <= deckVisibleRange.end);

                    return (
                      <DeckTurnCard
                        key={turn.turnKey}
                        turn={turn}
                        idx={idx}
                        relOffset={relOffset}
                        actionsAlwaysVisible={actionsAlwaysVisible}
                        isRangeHit={isRangeHit}
                        showChapter={showChapter}
                        deckFlowMode={deckFlowMode}
                        bodyOffsetSec={bodyOffsetSec}
                        activeTokenIdInTurn={
                          idx === activeTokenTurnIdx ? (activeTokenId ?? null) : null
                        }
                        selectedTokenIdsInTurn={turnSelection}
                        proofreadMapInTurn={pendingProofreadByTurn.get(idx) ?? EMPTY_DECK_PROOFREAD_MAP}
                        waveRangeStartSec={isRangeHit ? rangeStartSec : null}
                        waveRangeEndSec={isRangeHit ? rangeEndSec : null}
                        editingTokenIdInTurn={idx === editingTurnIdx ? editingHintTokenId : null}
                        draftHintTextInTurn={idx === editingTurnIdx ? draftHintText : ''}
                        saveHintToGlossaryInTurn={
                          idx === editingTurnIdx ? saveHintToGlossary : true
                        }
                        renderInteractiveTokens={renderInteractiveTokens}
                        canDelete={Boolean(onDeleteTokenIds)}
                        canMute={Boolean(onMuteTokenIds)}
                        canEditHint={Boolean(onApplyManualCorrection)}
                        canToggleOverlapMute={Boolean(onToggleOverlapMute)}
                        canToggleOverlapKeepFull={Boolean(onToggleOverlapKeepFull)}
                        callbacks={deckCallbacks}
                      />
                    );
                  })
                )}
              </div>
              {effectiveDeckPosition === 'top' && (
                <div
                  onPointerDown={handleStartResizeDeckHeight}
                  onDoubleClick={() => setDeckHeight(DEFAULT_DECK_HEIGHT)}
                  title="上下拖拽调整发言块提示区高度（双击恢复默认高度）"
                  className={`h-1.5 border-t border-zinc-800/80 cursor-ns-resize flex items-center justify-center transition-colors ${
                    resizingDeck ? 'bg-blue-500/30' : 'bg-zinc-900/90 hover:bg-zinc-800'
                  }`}
                >
                  <span
                    className={`w-8 h-0.5 rounded-full ${
                      resizingDeck ? 'bg-blue-400' : 'bg-zinc-600'
                    }`}
                  />
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Single-line fixed-height top bar — prevents vertical height jumps when selecting ranges */}
      <div className="h-7 mb-1.5 flex items-center justify-between gap-2 text-xs overflow-x-auto shrink-0">
        <div className="flex items-center gap-2.5 shrink-0">
          {onSetWaveformSelectionMode && (
            <div
              className="inline-flex items-center rounded-md border border-zinc-700/90 bg-zinc-950 p-0.5 shrink-0"
              title="切换波形选区模式 (快捷键: N)：吸附模式会自动吸附到文字间隙；自由模式严格按照选区删除内容"
            >
              <button
                type="button"
                onClick={() => {
                  onSetWaveformSelectionMode('snap');
                  if (hasValidRange && totalSec > 0) {
                    const [snappedStartSec, snappedEndSec] = snapRangeToWordGaps(
                      rangeStartSec,
                      rangeEndSec,
                      wordGapSnapPoints,
                      minDragRatioSpan * totalSec
                    );
                    setSelStartRatio(snappedStartSec / totalSec);
                    setSelEndRatio(snappedEndSec / totalSec);
                  }
                }}
                title="吸附模式 (快捷键: N)：框选波形自动吸附到文字间隙，按字词边界智能剪辑"
                className={`px-1.5 py-0.5 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                  selectionMode === 'snap'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Magnet className="w-3 h-3" />
                <span>吸附</span>
              </button>
              <button
                type="button"
                onClick={() => onSetWaveformSelectionMode('free')}
                title="自由模式 (快捷键: N)：不吸附文字间隙，严格按照精确框选区间删除内容"
                className={`px-1.5 py-0.5 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                  selectionMode === 'free'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Scissors className="w-3 h-3" />
                <span>自由</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={toggleShowCutMarkers}
            title={showCutMarkers ? '点击隐藏波形上的剪辑处标注（全景下轻量显示已剪辑覆盖带以便识别未剪辑区域，放大后显示完整剪辑详情）' : '点击显示波形上的剪辑处标注'}
            className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
              showCutMarkers
                ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Scissors className="w-3 h-3" />
            <span>剪辑标注{cutPoints.length > 0 ? ` (${cutPoints.length})` : ''}</span>
          </button>

          {onToggleCutPrerollEnabled && (() => {
            const autoListenEnabled = state.cutPrerollEnabled ?? true;
            const curSec = state.cutPrerollSec ?? 1;
            const pauseJumpLabel = (state.pauseCutJumpEnabled ?? true) ? '暂停回跳:开' : '暂停回跳:关';
            const freeBlankLabel = (state.freeCutBlankPrerollEnabled ?? false) ? '自由空白回跳:开' : '自由空白回跳:关';
            return (
              <div className="inline-flex items-center rounded-md border border-zinc-700/80 bg-zinc-900 overflow-hidden">
                <button
                  type="button"
                  onClick={onToggleCutPrerollEnabled}
                  title={
                    autoListenEnabled
                      ? `已开启剪辑自动回听（快捷键: R · ${curSec}s · ${pauseJumpLabel} · ${freeBlankLabel} · 吸附剪辑默认均回跳）`
                      : '已关闭播放中剪辑自动回听（快捷键: R）'
                  }
                  className={`px-2 py-0.5 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                    autoListenEnabled
                      ? 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>剪辑自动回听</span>
                </button>
                {autoListenEnabled && onChangeCutPrerollSec && (
                  <select
                    value={curSec}
                    onChange={(e) => onChangeCutPrerollSec(Number(e.target.value))}
                    title="剪辑后向前倒退回听时长（秒）"
                    className="px-1.5 py-0.5 bg-zinc-950/70 border-l border-zinc-700/80 text-[11px] font-mono text-amber-200 focus:outline-none cursor-pointer"
                  >
                    {[0.5, 1, 2, 3, 5].map((sec) => (
                      <option key={sec} value={sec} className="bg-zinc-900 text-zinc-100">
                        {sec}s
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })()}

          <button
            type="button"
            onClick={toggleShowHighlightZones}
            title={
              showHighlightZones
                ? '点击隐藏波形上的金句金色高亮标定选区（可拖拽左右边缘或顶部标签调整范围）'
                : '点击显示波形上的金句金色高亮标定选区'
            }
            className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
              showHighlightZones
                ? 'bg-amber-400/20 border-amber-400/55 text-amber-200 hover:bg-amber-400/30'
                : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>金句标定{state.highlights.length > 0 ? ` (${state.highlights.length})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={() => setProofreadListOpen((v) => !v)}
            title="查看/管理来自文稿模式的校对建议（淡红蒙版建议删除 / 待确认金句 / 颜色标注）"
            className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
              timelineZones.proofreadZones.length > 0
                ? 'bg-rose-500/15 border-rose-400/55 text-rose-200 hover:bg-rose-500/25'
                : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <FileText className="w-3 h-3" />
            <span>
              校对建议{timelineZones.proofreadZones.length > 0 ? ` (${timelineZones.proofreadZones.length})` : ''}
            </span>
          </button>

          {onToggleProxyEditing && (
            <button
              type="button"
              onClick={onToggleProxyEditing}
              title={
                state.proxyEditingEnabled !== false
                  ? '已开启代理文件剪辑（16kHz 轻量代理音轨，划听与加载提速 6x；最终导出仍使用原音质无损母带）'
                  : '当前为原音质监听模式；点击切换为轻量代理文件剪辑以提升划听与多轨性能'
              }
              className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                state.proxyEditingEnabled !== false
                  ? 'bg-amber-500/15 border-amber-500/45 text-amber-300 hover:bg-amber-500/25'
                  : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>{state.proxyEditingEnabled !== false ? '代理剪辑' : '原音质'}</span>
            </button>
          )}

          {hasValidRange ? (
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-blue-500/15 border border-blue-500/40">
              <span className="text-blue-300 font-mono tabular-nums font-semibold">
                {formatPrecisionSec(rangeStartSec, rangeSpanSec < 10 || visibleWindowSec <= 25 ? 2 : 1)}
                –
                {formatPrecisionSec(rangeEndSec, rangeSpanSec < 10 || visibleWindowSec <= 25 ? 2 : 1)}{' '}
                (
                {rangeSpanSec < 1
                  ? `${Math.round(rangeSpanSec * 1000)}ms`
                  : `${rangeSpanSec.toFixed(2)}s`}
                )
              </span>
              <button
                onClick={() => triggerRangeOp('ripple_all')}
                title="删除所有轨道的框选区间并后续吸附"
                className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold flex items-center gap-1 cursor-pointer transition"
              >
                <Scissors className="w-3 h-3" />
                <span>全轨切除吸附</span>
              </button>
              <button
                onClick={() => triggerRangeOp('mute_lane')}
                title="仅静音当前鼠标悬停或选中的单条轨道区间，总时长保持不变"
                className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-600 flex items-center gap-1 cursor-pointer transition"
              >
                <VolumeX className="w-3 h-3" />
                <span>静音{targetTrack?.name ?? '此'}轨</span>
              </button>
              <button
                onClick={() => triggerRangeOp('bleep_range')}
                title="按精确框选时间区间替换为 1kHz「哔——」消音（不吸附文字边界）(按 B)"
                className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold flex items-center gap-1 cursor-pointer transition shadow-xs"
              >
                <ShieldAlert className="w-3 h-3" />
                <span>替换「哔」 (B)</span>
              </button>
              <button
                onClick={() => triggerRangeOp('add_highlight')}
                title="将波形框选片段加入左侧「金句列表」与右侧「高光片头」"
                className="px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold flex items-center gap-1 cursor-pointer transition"
              >
                <Sparkles className="w-3 h-3" />
                <span>加入金句</span>
              </button>
              <button
                onClick={() => {
                  setSelStartRatio(null);
                  setSelEndRatio(null);
                }}
                className="text-zinc-400 hover:text-white px-1 cursor-pointer"
                title="取消选区"
              >
                ✕
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-zinc-400">
              {resizingHeight && (
                <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/35 font-mono text-[11px] text-blue-300">
                  高度 {dockHeight}px
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* 快捷播放控制条 */}
          <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-zinc-950/90 border border-zinc-800">
            <button
              onClick={() => onSeekToSec(0)}
              title="回到片头 00:00 (快捷键: 0 / Home)"
              className="p-1 text-zinc-400 hover:text-zinc-100 rounded hover:bg-zinc-800 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
            <button
              onClick={() => onStepPlayhead(-5)}
              title="快退 5 秒 (快捷键: ← 或 J；Shift+← 快退 1s)"
              className="px-1.5 py-0.5 text-zinc-300 hover:text-white rounded hover:bg-zinc-800 flex items-center gap-0.5 font-mono text-[11px] cursor-pointer"
            >
              <Rewind className="w-3 h-3" />
              <span>5s</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                if (
                  !isPlaying &&
                  hasValidRange &&
                  (getEffectivePlayheadSec() < rangeStartSec - 0.05 ||
                    getEffectivePlayheadSec() >= rangeEndSec - 0.05)
                ) {
                  onSeekToSec(rangeStartSec);
                }
                onTogglePlay();
              }}
              title="播放 / 暂停 (快捷键: Space 空格 或 K)"
              className={`px-2 py-0.5 rounded font-semibold flex items-center gap-1 cursor-pointer transition ${
                isPlaying
                  ? 'bg-amber-500 text-zinc-950'
                  : 'bg-blue-600 hover:bg-blue-500 text-white'
              }`}
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{isPlaying ? '暂停' : '播放'}</span>
            </button>
            <button
              onClick={() => onStepPlayhead(5)}
              title="快进 5 秒 (快捷键: → 或 L；Shift+→ 快进 1s)"
              className="px-1.5 py-0.5 text-zinc-300 hover:text-white rounded hover:bg-zinc-800 flex items-center gap-0.5 font-mono text-[11px] cursor-pointer"
            >
              <span>5s</span>
              <FastForward className="w-3 h-3" />
            </button>
            <div
              title="倍速播放且锁定不变调（快捷键: [ / ]）"
              className="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 ml-0.5 rounded bg-zinc-900 border border-zinc-700/80 text-[11px] text-zinc-200"
            >
              <Gauge className="w-3 h-3 text-blue-400 shrink-0" />
              <select
                value={state.playbackRate || 1.0}
                disabled={!hasLoadedTimeline}
                onChange={(e) => onChangePlaybackRate(Number(e.target.value))}
                className="bg-transparent font-mono font-semibold text-[11px] text-zinc-100 focus:outline-none cursor-pointer disabled:opacity-40"
              >
                {PLAYBACK_RATES.map((r) => (
                  <option key={r} value={r} className="bg-zinc-900 text-zinc-100">
                    {r}x
                  </option>
                ))}
              </select>
            </div>

            {onToggleAutoCruise && (
              <div ref={autoCruiseMenuRef} className="relative inline-flex items-center ml-0.5">
                <div
                  className={`inline-flex items-center rounded border text-[11px] transition ${
                    state.autoCruiseEnabled
                      ? isPlaying && (state.playbackRate || 1.0) > 1.01
                        ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                        : 'bg-emerald-600/20 border-emerald-500/45 text-emerald-200'
                      : 'bg-zinc-900 border-zinc-700/80 text-zinc-300 hover:border-zinc-600'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!hasLoadedTimeline}
                    onClick={onToggleAutoCruise}
                    title={
                      state.autoCruiseEnabled
                        ? `自动挡扫听已开启：原速起步与剪辑回听，连续播放 ${state.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC}s 后自动加速至 ${state.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE}x（点击或按 \\ 关闭）`
                        : `开启自动挡扫听：原速起步与剪辑回听，连续播放 ${state.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC}s 后自动加速至 ${state.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE}x（快捷键 \\）`
                    }
                    className="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 font-medium cursor-pointer disabled:opacity-40"
                  >
                    <Zap
                      className={`w-3 h-3 shrink-0 ${
                        state.autoCruiseEnabled
                          ? isPlaying && (state.playbackRate || 1.0) > 1.01
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                          : 'text-zinc-400'
                      }`}
                    />
                    <span>
                      {state.autoCruiseEnabled && isPlaying && (state.playbackRate || 1.0) > 1.01
                        ? `自动 ${state.playbackRate}x`
                        : '自动挡'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!hasLoadedTimeline}
                    onClick={() => setAutoCruiseMenuOpen((v) => !v)}
                    title="配置自动挡触发时长与目标加速倍速"
                    className="px-1 py-0.5 border-l border-current/20 hover:bg-white/10 rounded-r cursor-pointer disabled:opacity-40"
                  >
                    <ChevronDown className="w-2.5 h-2.5" />
                  </button>
                </div>

                {autoCruiseMenuOpen &&
                  autoCruiseMenuPos &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={autoCruiseDropdownRef}
                      style={{
                        position: 'fixed',
                        left: autoCruiseMenuPos.left,
                        top: autoCruiseMenuPos.top,
                        transform: autoCruiseMenuPos.openUp ? 'translateY(-100%)' : 'none',
                        zIndex: 9999,
                      }}
                      className="w-[248px] rounded-lg border border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-2.5 text-xs text-zinc-200 space-y-2.5"
                    >
                      <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5">
                        <span className="font-semibold text-zinc-100 flex items-center gap-1.5">
                          <Zap className="w-3.5 h-3.5 text-emerald-400" />
                          <span>自动挡扫听设置</span>
                          <kbd className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-400">
                            \
                          </kbd>
                        </span>
                        <button
                          type="button"
                          onClick={onToggleAutoCruise}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer ${
                            state.autoCruiseEnabled
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-zinc-800 text-zinc-400 border border-zinc-700'
                          }`}
                        >
                          {state.autoCruiseEnabled ? '已开启' : '已关闭'}
                        </button>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[11px] text-zinc-400">连续播放多久后自动加速</div>
                        <div className="grid grid-cols-4 gap-1">
                          {AUTO_CRUISE_DELAY_OPTIONS.map((sec) => {
                            const active =
                              Math.abs(
                                (state.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC) - sec
                              ) < 0.05;
                            return (
                              <button
                                key={sec}
                                type="button"
                                onClick={() => onChangeAutoCruiseDelaySec?.(sec)}
                                className={`py-1 rounded text-[11px] font-mono cursor-pointer transition ${
                                  active
                                    ? 'bg-emerald-600/30 border border-emerald-500/60 text-emerald-200 font-semibold'
                                    : 'bg-zinc-800/80 border border-zinc-700/70 text-zinc-300 hover:bg-zinc-800'
                                }`}
                              >
                                {sec}s
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[11px] text-zinc-400">自动加速目标倍速</div>
                        <div className="grid grid-cols-5 gap-1">
                          {AUTO_CRUISE_TARGET_RATE_OPTIONS.map((rate) => {
                            const active =
                              Math.abs(
                                (state.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE) -
                                  rate
                              ) < 0.02;
                            return (
                              <button
                                key={rate}
                                type="button"
                                onClick={() => onChangeAutoCruiseTargetRate?.(rate)}
                                className={`py-1 rounded text-[11px] font-mono cursor-pointer transition ${
                                  active
                                    ? 'bg-amber-500/25 border border-amber-400/60 text-amber-200 font-semibold'
                                    : 'bg-zinc-800/80 border border-zinc-700/70 text-zinc-300 hover:bg-zinc-800'
                                }`}
                              >
                                {rate}x
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <p className="text-[10px] leading-relaxed text-zinc-400 pt-0.5 border-t border-zinc-800/80">
                        起播与剪辑回听均使用 1.0x 原速，连续播放满设定时长后自动加速，暂停或跳转后重置。
                      </p>
                    </div>,
                    document.body
                  )}
              </div>
            )}

            {/* 音频输出设备切换 */}
            <div ref={outputMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setOutputMenuOpen((v) => !v)}
                title={
                  selectedOutput.name
                    ? `当前音频输出设备：${selectedOutput.name}（点击切换）`
                    : '切换剪辑监听音频输出设备'
                }
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 ml-0.5 rounded border text-[11px] cursor-pointer transition ${
                  outputMenuOpen || selectedOutput.name
                    ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-200'
                    : 'bg-zinc-900 border-zinc-700/80 text-zinc-300 hover:text-white hover:border-zinc-600'
                }`}
              >
                <Headphones className="w-3 h-3 text-indigo-400 shrink-0" />
                <span className="max-w-[84px] truncate hidden xl:inline">
                  {selectedOutput.name || '输出设备'}
                </span>
              </button>

              {outputMenuOpen &&
                outputMenuPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={outputDropdownRef}
                    style={{
                      left: outputMenuPos.left,
                      top: outputMenuPos.top,
                      transform: outputMenuPos.openUp ? 'translateY(-100%)' : undefined,
                    }}
                    className="fixed z-[120] w-64 rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl p-1.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between px-2 py-1 border-b border-zinc-800">
                      <span className="text-[11px] font-semibold text-zinc-300">选择音频输出设备</span>
                      <button
                        type="button"
                        onClick={() => void refreshOutputDevices()}
                        className="text-[10px] text-zinc-400 hover:text-zinc-200 flex items-center gap-1 cursor-pointer"
                        title="刷新设备列表"
                      >
                        <RefreshCw className={`w-3 h-3 ${outputLoading ? 'animate-spin' : ''}`} />
                        <span>刷新</span>
                      </button>
                    </div>

                    {outputDevices.length === 0 ? (
                      <div className="px-2 py-3 text-[11px] text-zinc-500 text-center">
                        {outputLoading ? '正在扫描音频输出设备...' : '暂未检测到可切换的输出设备'}
                      </div>
                    ) : (
                      <div className="max-h-56 overflow-y-auto space-y-0.5">
                        {outputDevices.map((dev) => {
                          const isSelected = selectedOutput.id
                            ? selectedOutput.id === dev.id
                            : dev.isDefault;
                          return (
                            <button
                              key={dev.id}
                              type="button"
                              onClick={() => void handleSelectOutputDevice(dev)}
                              className={`w-full px-2 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                                isSelected
                                  ? 'bg-indigo-600/25 text-indigo-200'
                                  : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-[11px]">{dev.name}</div>
                                {dev.isDefault && (
                                  <div className="text-[10px] text-zinc-500">当前系统默认</div>
                                )}
                              </div>
                              {isSelected && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>,
                  document.body
                )}
            </div>
          </div>
        </div>
      </div>

      {/* 头尾与 BGM 合并编排条（指定金句区 / 固定片头 / 正式内容开始 / 片头与片尾 BGM 位置与长度） */}
      {isMainStage && hasLoadedTimeline && (
        <div className="mb-1.5 px-2.5 py-1 rounded-lg bg-zinc-950/85 border border-zinc-800/85 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] shrink-0">
          {/* 1. 指定金句区 */}
          <label
            className="inline-flex items-center gap-1 text-purple-200 cursor-pointer select-none"
            title="开启后将「金句标定」选中的片段拼装至片头 00:00"
          >
            <input
              type="checkbox"
              checked={state.coldOpenEnabled}
              onChange={(e) => onUpdateState?.((p) => ({ ...p, coldOpenEnabled: e.target.checked }))}
              className="rounded accent-purple-500"
            />
            <span className="font-medium">⭐ 金句区</span>
            <span className="text-[10px] font-mono text-purple-300/80">
              {state.highlights.length > 0
                ? `${state.highlights.length}段/${timeline.coldOpenDurationSec.toFixed(1)}s`
                : '未选'}
            </span>
          </label>

          <span className="text-zinc-700">|</span>

          {/* 2. 固定片头 */}
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => onImportBgm?.('intro_vo')}
              title="导入或更换固定片头口播音频"
              className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-[10px] font-medium cursor-pointer"
            >
              🎙️ {state.introVoiceover ? '更换固定片头' : '导入固定片头'}
            </button>
            {state.introVoiceover && (
              <>
                <label className="inline-flex items-center gap-1 text-[10px] text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={state.introVoiceover.enabled}
                    onChange={(e) =>
                      onUpdateBgmAsset?.('intro_vo', { enabled: e.target.checked })
                    }
                    className="rounded accent-amber-500"
                  />
                  <span>启用</span>
                </label>
                <span className="text-[10px] text-zinc-400">位置</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={Number(introVoStartSec.toFixed(1))}
                  onChange={(e) => {
                    const v = Math.max(0, Number(e.target.value) || 0);
                    onUpdateBgmAsset?.('intro_vo', { startOffsetSec: v, enabled: true });
                  }}
                  className="w-12 px-1 py-0.2 rounded bg-zinc-900 border border-zinc-700 text-[10px] font-mono text-amber-200 focus:outline-none"
                />
                <span className="text-[10px] text-zinc-500">s</span>
              </>
            )}
          </div>

          <span className="text-zinc-700">|</span>

          {/* 3. 设定正式内容开始时间 */}
          <div
            className="inline-flex items-center gap-1"
            title="设定正片正式内容开始的绝对时间（秒），也可在波形图上左右拖动蓝色虚线"
          >
            <span className="text-[10px] text-sky-300 font-medium">▶ 正式内容开始</span>
            <input
              type="number"
              min={0}
              step={0.1}
              value={
                mainContentStartInput !== null
                  ? mainContentStartInput
                  : String(Number(effectiveMainContentStartSec.toFixed(1)))
              }
              onFocus={(e) => {
                setMainContentStartInput(String(Number(effectiveMainContentStartSec.toFixed(1))));
                e.currentTarget.select();
              }}
              onChange={(e) => {
                const raw = e.target.value;
                setMainContentStartInput(raw);
                const trimmed = raw.trim();
                if (trimmed === '' || trimmed.endsWith('.') || trimmed === '-') return;
                const parsed = Number(trimmed);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  onUpdateState?.((p) => ({ ...p, mainContentStartSec: parsed }));
                }
              }}
              onBlur={() => {
                if (mainContentStartInput !== null) {
                  const trimmed = mainContentStartInput.trim();
                  const parsed = Number(trimmed);
                  if (trimmed !== '' && Number.isFinite(parsed) && parsed >= 0) {
                    onUpdateState?.((p) => ({ ...p, mainContentStartSec: parsed }));
                  }
                  setMainContentStartInput(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  setMainContentStartInput(null);
                  e.currentTarget.blur();
                }
              }}
              className="w-14 px-1 py-0.2 rounded bg-zinc-900 border border-zinc-700 text-[10px] font-mono text-sky-200 focus:outline-none focus:border-sky-500"
            />
            <span className="text-[10px] text-zinc-500">s</span>
            {typeof state.mainContentStartSec === 'number' && (
              <button
                type="button"
                onClick={() => onUpdateState?.((p) => ({ ...p, mainContentStartSec: undefined }))}
                className="px-1 py-0.2 rounded bg-zinc-800 hover:bg-zinc-700 text-[9px] text-zinc-300 cursor-pointer"
                title="恢复为按片头长度自动计算"
              >
                自动
              </button>
            )}
          </div>

          <span className="text-zinc-700">|</span>

          {/* 4. 统一等价 BGM 片段入口 */}
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => (onAddBgmClip ? onAddBgmClip() : onImportBgm?.('intro'))}
              title="添加一段 BGM 到当前播放游标位置（支持多段或同一 BGM 多次使用，可直接在 BGM 轨拖动位置与前后截取）"
              className="px-1.5 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 text-[10px] font-medium cursor-pointer"
            >
              🎵 + 添加 BGM
            </button>
            <span className="text-[10px] font-mono text-cyan-300/80">
              {effectiveBgmClips.length > 0 ? `${effectiveBgmClips.length} 段` : '未添加'}
            </span>
          </div>
        </div>
      )}

      {/* 全片播放进度条：点击文稿任意字词或直接点击/拖拽此进度条均可精准跳转播放位置 */}
      <div className="mb-1.5 px-2.5 py-1 rounded-lg bg-zinc-950/90 border border-zinc-800/85 flex items-center gap-2.5 select-none shrink-0">
        <PlayheadTimeText
          bodyOffsetSec={bodyOffsetSec}
          className="font-mono tabular-nums text-[11px] text-blue-300 font-semibold w-14 shrink-0"
        />

        <div
          ref={scrubberRef}
          role="slider"
          aria-label="播放进度条"
          aria-valuemin={0}
          aria-valuemax={Number(timeline.totalEditedDurationSec.toFixed(2))}
          title="全片播放进度条：单击或左右拖动可随时跳转，单击上方文字稿任意字词也会同步跳至此位置"
          onPointerDown={(e) => {
            if (!hasLoadedTimeline || e.button !== 0) return;
            audioPreview.resumeContextForUserGesture();
            stopHoverScrub(true);
            e.currentTarget.setPointerCapture(e.pointerId);
            manualScrollLockUntilRef.current = 0;
            waveformManualPanUntilRef.current = 0;
            setScrubbing(true);
            seekFromScrubberClientX(e.clientX, false);
          }}
          onPointerMove={(e) => {
            const el = scrubberRef.current;
            const tooltip = scrubHoverTooltipRef.current;
            if (el && hasLoadedTimeline) {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0) {
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const hoverTime = ratio * timeline.totalEditedDurationSec;
                let scrubRate: number | null = null;
                if (hoverScrubEnabled && (scrubbing || e.metaKey || cmdKeyHeld)) {
                  if (e.metaKey && !cmdKeyHeld) setCmdKeyHeld(true);
                  const targetBodySec = Math.max(0, hoverTime - bodyOffsetSec);
                  scrubRate = triggerHoverScrubAtBodySec(targetBodySec);
                } else if (!scrubbing && !e.metaKey && !cmdKeyHeld) {
                  stopHoverScrub();
                }
                if (tooltip) {
                  tooltip.style.display = 'block';
                  tooltip.style.left = `${ratio * 100}%`;
                  const baseTimeText = `${formatMmSs(hoverTime)}.${Math.floor((hoverTime % 1) * 10)}`;
                  tooltip.textContent =
                    scrubRate !== null ? `${baseTimeText} · 🎧 ${scrubRate.toFixed(1)}x` : baseTimeText;
                }
              }
            }
            if (scrubbing) {
              manualScrollLockUntilRef.current = 0;
              waveformManualPanUntilRef.current = 0;
              seekFromScrubberClientX(e.clientX, true);
            }
          }}
          onPointerUp={(e) => {
            if (scrubbing) {
              seekFromScrubberClientX(e.clientX, false);
              stopHoverScrub(true);
              setScrubbing(false);
            }
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            if (scrubbing) {
              onRawSeekToSec(getPlayheadSec());
            }
            setScrubbing(false);
            stopHoverScrub();
          }}
          onMouseLeave={() => {
            stopHoverScrub();
            if (!scrubbing && scrubHoverTooltipRef.current) {
              scrubHoverTooltipRef.current.style.display = 'none';
            }
          }}
          className={`relative flex-1 h-4 flex items-center group ${
            hasLoadedTimeline ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
          }`}
        >
          {/* 背景轨道槽 */}
          <div className="relative w-full h-1.5 group-hover:h-2 transition-all rounded-full bg-zinc-800/95 overflow-hidden">
            {/* Cold Open 高光先导段底色 */}
            {coldOpenPct > 0 && (
              <div
                style={{ left: '0%', width: `${coldOpenPct}%` }}
                className="absolute inset-y-0 bg-purple-500/35"
              />
            )}
            {/* 片头口播段底色 */}
            {introVoPct > 0 && (
              <div
                style={{ left: `${introVoStartPct}%`, width: `${introVoPct}%` }}
                className="absolute inset-y-0 bg-amber-500/35"
              />
            )}
            {/* 已播放进度条填充 */}
            <ScrubberProgressFill totalSec={timeline.totalEditedDurationSec} bodyOffsetSec={bodyOffsetSec} />
            {/* 轻量已剪辑覆盖带：放大精剪时也能在进度条上识别尚未剪辑的空白区段 */}
            {scrubberCoverageBands.map((band, idx) => (
              <span
                key={`scov_${idx}`}
                style={{
                  left: `${band.startRatio * 100}%`,
                  width: `${Math.max(0.4, (band.endRatio - band.startRatio) * 100)}%`,
                }}
                title={`已剪辑区域（含 ${band.cutCount} 处剪辑）`}
                className="absolute bottom-0 h-[2.5px] bg-emerald-400/55 pointer-events-none"
              />
            ))}
          </div>

          {/* 放大状态下在全片进度条上实时标出当前波形视窗范围 (Minimap Viewport Window) */}
          {hasLoadedTimeline && zoom > 1.02 && (
            <div
              style={{
                left: `${viewStartRatio * 100}%`,
                width: `${Math.max(0.6, Math.min(100 - viewStartRatio * 100, (1 / zoom) * 100))}%`,
              }}
              className="absolute top-1/2 -translate-y-1/2 h-3 rounded-sm border border-cyan-300/80 bg-cyan-400/15 shadow-[0_0_6px_rgba(34,211,238,0.35)] pointer-events-none"
            />
          )}

          {/* 章节锚点微标 */}
          {hasLoadedTimeline &&
            timeline.chapters.map((ch, idx) => {
              if (ch.timeSec <= 0 || ch.timeSec >= timeline.totalEditedDurationSec) return null;
              const pct = (ch.timeSec / timeline.totalEditedDurationSec) * 100;
              return (
                <span
                  key={`${ch.title}_${idx}`}
                  style={{ left: `${pct}%` }}
                  title={`章节：${ch.title} (${ch.timeFormatted})`}
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1 h-2 rounded-full bg-zinc-400/70 pointer-events-none"
                />
              );
            })}

          {/* 语音重合区进度条决策标尺 */}
          {hasLoadedTimeline &&
            (timeline.overlapRegions ?? []).map((ov) => {
              const leftPct = Math.max(
                0,
                Math.min(100, (ov.editedStartSec / timeline.totalEditedDurationSec) * 100)
              );
              const widthPct = Math.max(
                0.35,
                Math.min(
                  100 - leftPct,
                  ((ov.editedEndSec - ov.editedStartSec) / timeline.totalEditedDurationSec) * 100
                )
              );
              const simText =
                typeof ov.waveformSimilarity === 'number'
                  ? ` · 波形相似度 ${(ov.waveformSimilarity * 100).toFixed(0)}%`
                  : '';
              const statusText =
                ov.decisionStatus === 'pending_decision'
                  ? '不同发言·待决策'
                  : ov.decisionStatus === 'auto_bleed_suppressed'
                  ? '串音已抑（单人）'
                  : ov.decisionStatus === 'kept_both'
                  ? '已保留双人'
                  : '副轨已静音';
              const barColor =
                ov.decisionStatus === 'pending_decision'
                  ? 'bg-amber-400/85'
                  : ov.decisionStatus === 'auto_bleed_suppressed'
                  ? 'bg-cyan-500/45'
                  : ov.decisionStatus === 'kept_both'
                  ? 'bg-emerald-400/75'
                  : 'bg-purple-400/65';
              return (
                <span
                  key={ov.id}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  title={`语音重合（${statusText}${simText}）：主讲 ${ov.primarySpeakerName} + 副轨 ${ov.secondarySpeakerName}`}
                  className={`absolute top-1/2 -translate-y-1/2 h-2.5 rounded-sm pointer-events-none ${barColor}`}
                />
              );
            })}

          {/* 悬停时间预览浮标（直接 DOM 更新，零 React 重渲染） */}
          <div
            ref={scrubHoverTooltipRef}
            style={{ display: 'none' }}
            className="absolute -top-6 -translate-x-1/2 px-1.5 py-0.5 rounded bg-zinc-900/95 border border-zinc-700 text-[10px] font-mono tabular-nums text-zinc-100 shadow pointer-events-none whitespace-nowrap z-20"
          />

          {/* 播放滑块圆点 (Thumb) */}
          <ScrubberThumb
            totalSec={timeline.totalEditedDurationSec}
            bodyOffsetSec={bodyOffsetSec}
            scrubbing={scrubbing}
          />
        </div>

        <span className="font-mono tabular-nums text-[11px] text-zinc-400 w-20 text-right shrink-0">
          <span className="text-emerald-400 font-semibold">
            {formatMmSs(timeline.totalEditedDurationSec)}.
            {Math.floor((timeline.totalEditedDurationSec % 1) * 10)}
          </span>
          <ScrubberPercentText totalSec={timeline.totalEditedDurationSec} bodyOffsetSec={bodyOffsetSec} />
        </span>
      </div>

      {/* 剪辑热力图（时间轴底部：根据各位置监听次数着色，直观体现剪辑时长与进度） */}
      {hasLoadedTimeline && (
        <div
          className="mb-1 px-2.5 py-1 rounded-lg bg-zinc-950/85 border border-zinc-800/80 flex items-center gap-2.5 select-none shrink-0"
          title={`剪辑热力图：累计剪辑 ${formatListeningDuration(heatmapStats.totalListeningSec)} · 审听覆盖 ${heatmapStats.coveragePercent}%（点击热力格可快速跳转）`}
        >
          <span className="text-[10px] font-medium text-zinc-400 w-14 shrink-0 flex items-center gap-1">
            <span>热力图</span>
          </span>
          <div className="flex-1 h-2.5 flex items-stretch gap-[1px] rounded overflow-hidden">
            {heatmapStats.buckets.map((count, idx) => {
              const bucketStartSec =
                (idx / heatmapStats.buckets.length) * timeline.totalEditedDurationSec;
              const bucketEndSec =
                ((idx + 1) / heatmapStats.buckets.length) * timeline.totalEditedDurationSec;
              const colorCls =
                count === 0
                  ? 'bg-zinc-800/75 hover:bg-zinc-700'
                  : count === 1
                  ? 'bg-emerald-500/45 hover:bg-emerald-400/75'
                  : count === 2
                  ? 'bg-amber-400/70 hover:bg-amber-300/90'
                  : count <= 4
                  ? 'bg-orange-500/85 hover:bg-orange-400'
                  : 'bg-rose-500/90 hover:bg-rose-400';
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    const targetTime = (bucketStartSec + bucketEndSec) / 2;
                    onSeekToSec(Math.max(0, targetTime - bodyOffsetSec));
                  }}
                  title={`${formatMmSs(bucketStartSec)} - ${formatMmSs(bucketEndSec)} · ${
                    count > 0 ? `已监听 ${count} 次` : '尚未监听'
                  }`}
                  className={`flex-1 min-w-[2px] h-full transition-colors cursor-pointer ${colorCls}`}
                />
              );
            })}
          </div>
          <div className="w-20 shrink-0 flex items-center justify-end gap-1 text-[9.5px] font-mono text-zinc-400">
            <span className="inline-block w-1.5 h-1.5 rounded-xs bg-zinc-800" title="0次" />
            <span className="inline-block w-1.5 h-1.5 rounded-xs bg-emerald-500/60" title="1次" />
            <span className="inline-block w-1.5 h-1.5 rounded-xs bg-amber-400/80" title="2次" />
            <span className="inline-block w-1.5 h-1.5 rounded-xs bg-orange-500" title="3-4次" />
            <span className="inline-block w-1.5 h-1.5 rounded-xs bg-rose-500" title="5+次" />
            <span className="ml-0.5 text-amber-300 font-semibold">
              {heatmapStats.coveragePercent}%
            </span>
          </div>
        </div>
      )}

      {/* Studio Timeline Dock: Native Crisp DOM Track Headers + Retina HiDPI Waveform Canvas */}
      <div
        style={isMainStage ? undefined : { height: `${dockHeight}px` }}
        className={`${
          isMainStage ? 'flex-1 min-h-[210px]' : ''
        } flex rounded-xl border bg-zinc-950 overflow-hidden shadow-inner transition-all duration-300 ${
          waveformFocusPulse
            ? 'border-emerald-400/80 shadow-[0_0_16px_rgba(52,211,153,0.28)] ring-1 ring-emerald-400/40'
            : 'border-zinc-800/90'
        }`}
      >
        {/* Left Crisp DOM Track Header Column */}
        <div className="w-[176px] shrink-0 border-r border-zinc-800/90 bg-zinc-900/75 flex flex-col">
          <div
            style={{ height: `${rulerHeightPx}px` }}
            className="shrink-0 border-b border-zinc-800/80 px-2.5 flex flex-col justify-center text-[10px] font-mono tracking-wider text-zinc-500"
          >
            <div className="flex items-center justify-between leading-none">
              <span>TRACKS ({speakerTracks.length + (hasBgmTrack ? 1 : 0)})</span>
              <span>48kHz</span>
            </div>
            {wordTimelineMode ? (
              <div className="mt-1 flex items-center justify-between text-[9px] text-sky-300/90 leading-none">
                <span>字词时间轴</span>
                <span>{Math.round(zoom)}x</span>
              </div>
            ) : showParagraphHintBand ? (
              <div className="mt-1 flex items-center justify-between text-[9px] text-emerald-300/90 leading-none">
                <span>段落提示</span>
                <span>{zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}x</span>
              </div>
            ) : null}
          </div>

          <div className="flex-1 flex flex-col divide-y divide-zinc-800/60 min-h-0">
            {speakerTracks.map((tr, idx) => {
              const shortRole = tr.roleLabel.split(' ')[0];
              const dbText = state.loudnessAligned
                ? `${tr.autoGainDb >= 0 ? '+' : ''}${tr.autoGainDb.toFixed(1)}dB`
                : `${tr.rawLufs.toFixed(0)}LUFS`;
              const isDimmed = tr.muted || (anySolo && !tr.solo);

              return (
                <div
                  key={tr.id}
                  onMouseEnter={() => setHoverLaneIdx(idx)}
                  onMouseLeave={() => setHoverLaneIdx(null)}
                  onContextMenu={(e) => {
                    const items: ContextMenuItem[] = [
                      {
                        type: 'header',
                        id: `hdr-lane-${tr.id}`,
                        label: `音轨 · ${tr.name}`,
                        meta: shortRole,
                      },
                    ];
                    if (onToggleTrackSolo) {
                      items.push({
                        type: 'action',
                        id: 'lane-solo',
                        label: tr.solo ? '取消独奏' : '单轨独奏 (Solo)',
                        icon: Volume2,
                        shortcut: 'S',
                        tone: 'amber',
                        checked: tr.solo,
                        onSelect: () => onToggleTrackSolo(tr.id),
                      });
                    }
                    if (onToggleTrackMute) {
                      items.push({
                        type: 'action',
                        id: 'lane-mute',
                        label: tr.muted ? '取消静音' : '静音该轨 (Mute)',
                        icon: VolumeX,
                        shortcut: 'M',
                        tone: 'danger',
                        checked: tr.muted,
                        onSelect: () => onToggleTrackMute(tr.id),
                      });
                    }
                    if (onRenameSpeakerTrack) {
                      items.push({ type: 'separator', id: 'sep-lane-1' });
                      items.push({
                        type: 'action',
                        id: 'lane-rename',
                        label: '重命名发言人…',
                        icon: Pencil,
                        tone: 'primary',
                        onSelect: () => {
                          setEditingTrackId(tr.id);
                          setDraftTrackName(tr.name);
                        },
                      });
                    }
                    openContextMenuFromEvent(e, items);
                  }}
                  className={`flex-1 min-h-0 px-2.5 flex items-center justify-between gap-1.5 transition-colors ${
                    hoverLaneIdx === idx ? 'bg-zinc-800/45' : ''
                  } ${isDimmed ? 'opacity-55' : ''}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-1 h-5 rounded-full shrink-0"
                      style={{
                        backgroundColor: tr.color,
                        boxShadow: isDimmed ? 'none' : `0 0 8px ${hexToRgba(tr.color, 0.55)}`,
                      }}
                    />
                    <div className="min-w-0 leading-tight flex-1">
                      {editingTrackId === tr.id ? (
                        <div className="flex items-center gap-0.5">
                          <input
                            type="text"
                            value={draftTrackName}
                            onChange={(e) => setDraftTrackName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitWaveformTrackRename(tr.id);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingTrackId(null);
                              }
                            }}
                            onBlur={() => commitWaveformTrackRename(tr.id)}
                            autoFocus
                            placeholder="嘉宾/主播..."
                            className="w-full min-w-0 px-1 py-0.5 rounded border border-blue-500/70 bg-zinc-950 text-[11px] font-semibold text-zinc-100 focus:outline-none"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              commitWaveformTrackRename(tr.id);
                            }}
                            className="p-0.5 rounded bg-blue-600 text-white shrink-0 cursor-pointer"
                          >
                            <Check className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (!onRenameSpeakerTrack) return;
                            setEditingTrackId(tr.id);
                            setDraftTrackName(tr.name);
                          }}
                          title="点击设置该音轨对应的嘉宾/主播姓名"
                          className="group/wname inline-flex items-center gap-1 max-w-full text-left cursor-pointer"
                        >
                          <span className="text-xs font-semibold text-zinc-100 group-hover/wname:text-blue-300 truncate antialiased">
                            {tr.name}
                          </span>
                          {onRenameSpeakerTrack && (
                            <Pencil className="w-2.5 h-2.5 text-zinc-500 group-hover/wname:text-blue-400 shrink-0 opacity-70 group-hover/wname:opacity-100" />
                          )}
                        </button>
                      )}
                      <div
                        className="text-[10px] text-zinc-400/90 font-mono whitespace-nowrap"
                        title={
                          tr.isRef
                            ? '参考对照轨'
                            : `原始 ${tr.rawLufs.toFixed(1)} LUFS → 自动补偿 ${tr.autoGainDb >= 0 ? '+' : ''}${tr.autoGainDb.toFixed(1)} dB（目标 -16.0 LUFS）`
                        }
                      >
                        {shortRole} ·{' '}
                        <span className={state.loudnessAligned && !tr.isRef ? 'text-blue-400' : ''}>
                          {dbText}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {onToggleTrackSolo && (
                      <button
                        onClick={() => onToggleTrackSolo(tr.id)}
                        title={`独奏 ${tr.name} (Solo)`}
                        className={`w-[18px] h-[18px] rounded text-[10px] font-mono font-bold flex items-center justify-center transition cursor-pointer ${
                          tr.solo
                            ? 'bg-amber-500 text-zinc-950 shadow-xs'
                            : 'bg-zinc-800/90 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700'
                        }`}
                      >
                        S
                      </button>
                    )}
                    {onToggleTrackMute && (
                      <button
                        onClick={() => onToggleTrackMute(tr.id)}
                        title={`静音 ${tr.name} (Mute)`}
                        className={`w-[18px] h-[18px] rounded text-[10px] font-mono font-bold flex items-center justify-center transition cursor-pointer ${
                          tr.muted
                            ? 'bg-red-500/90 text-white shadow-xs'
                            : 'bg-zinc-800/90 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700'
                        }`}
                      >
                        M
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {hasBgmTrack && (
              <div
                style={{
                  height: `${BGM_LANE_COMPACT_H}px`,
                  minHeight: `${BGM_LANE_COMPACT_H}px`,
                  maxHeight: `${BGM_LANE_COMPACT_H}px`,
                }}
                onMouseEnter={() => setHoverLaneIdx(speakerTracks.length)}
                onMouseLeave={() => setHoverLaneIdx(null)}
                onContextMenu={(e) => {
                  const items: ContextMenuItem[] = [
                    {
                      type: 'header',
                      id: 'hdr-bgm-lane',
                      label: 'BGM 垫乐轨',
                      meta: `${effectiveBgmClips.length} 段`,
                    },
                  ];
                  if (onAddBgmClip) {
                    items.push({
                      type: 'action',
                      id: 'bgm-add-clip',
                      label: '添加一段 BGM',
                      icon: Plus,
                      tone: 'primary',
                      onSelect: onAddBgmClip,
                    });
                  }
                  if (onToggleBgmSolo) {
                    const isSolo = Boolean(state.introBgm?.solo || state.outroBgm?.solo);
                    items.push({
                      type: 'action',
                      id: 'bgm-solo',
                      label: isSolo ? '取消 BGM 独奏' : '独奏 BGM 垫乐',
                      icon: Volume2,
                      shortcut: 'S',
                      tone: 'amber',
                      checked: isSolo,
                      onSelect: onToggleBgmSolo,
                    });
                  }
                  if (onToggleBgmMute) {
                    const isMuted = Boolean(state.introBgm?.muted && state.outroBgm?.muted);
                    items.push({
                      type: 'action',
                      id: 'bgm-mute',
                      label: isMuted ? '取消 BGM 静音' : '静音 BGM 垫乐',
                      icon: VolumeX,
                      shortcut: 'M',
                      tone: 'danger',
                      checked: isMuted,
                      onSelect: onToggleBgmMute,
                    });
                  }
                  if (onOpenIntroEditor) {
                    items.push({ type: 'separator', id: 'sep-bgm-1' });
                    items.push({
                      type: 'action',
                      id: 'bgm-intro-editor',
                      label: '打开片头精编器…',
                      icon: Music,
                      onSelect: onOpenIntroEditor,
                    });
                  }
                  openContextMenuFromEvent(e, items);
                }}
                className={`px-2 flex items-center justify-between gap-1 transition-colors border-t border-cyan-500/20 ${
                  hoverLaneIdx === speakerTracks.length ? 'bg-cyan-950/30' : 'bg-cyan-950/10'
                } ${isBgmDimmed ? 'opacity-55' : ''}`}
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    className="w-1 h-3.5 rounded-full shrink-0 bg-cyan-400"
                    style={{
                      boxShadow: isBgmDimmed ? 'none' : '0 0 6px rgba(6, 182, 212, 0.65)',
                    }}
                  />
                  <div className="min-w-0 flex items-center gap-1.5 flex-1">
                    <span className="text-[11px] font-semibold text-cyan-200 truncate">
                      🎵 BGM 垫乐轨
                    </span>
                    <div className="flex items-center gap-1 text-[9px] font-mono text-cyan-400/80 shrink-0">
                      {effectiveBgmClips.length > 0 ? (
                        <span className="px-1 py-0.2 rounded bg-cyan-950/80 border border-cyan-500/30 text-cyan-300">
                          {effectiveBgmClips.length} 段
                        </span>
                      ) : (
                        <span className="text-zinc-500">可添加多段</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {onAddBgmClip && (
                    <button
                      type="button"
                      onClick={onAddBgmClip}
                      title="添加一段 BGM"
                      className="w-[16px] h-[16px] rounded text-[11px] font-mono font-bold flex items-center justify-center bg-cyan-600/25 hover:bg-cyan-600/45 text-cyan-200 cursor-pointer"
                    >
                      +
                    </button>
                  )}
                  {onToggleBgmSolo && (
                    <button
                      onClick={onToggleBgmSolo}
                      title="独奏 BGM 垫乐 (Solo)"
                      className={`w-[16px] h-[16px] rounded text-[9px] font-mono font-bold flex items-center justify-center transition cursor-pointer ${
                        state.introBgm?.solo || state.outroBgm?.solo
                          ? 'bg-amber-500 text-zinc-950 shadow-xs'
                          : 'bg-zinc-800/90 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700'
                      }`}
                    >
                      S
                    </button>
                  )}
                  {onToggleBgmMute && (
                    <button
                      onClick={onToggleBgmMute}
                      title="静音 BGM 垫乐 (Mute)"
                      className={`w-[16px] h-[16px] rounded text-[9px] font-mono font-bold flex items-center justify-center transition cursor-pointer ${
                        state.introBgm?.muted || state.outroBgm?.muted
                          ? 'bg-red-500/90 text-white shadow-xs'
                          : 'bg-zinc-800/90 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700'
                      }`}
                    >
                      M
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Retina HiDPI Canvas Viewport */}
        <div ref={containerRef} className="relative flex-1 h-full min-w-0">
          {showParagraphHintBand && (
            <TopParagraphHintBand
              segments={paragraphHintSegments}
              bodyOffsetSec={bodyOffsetSec}
              hoverSecListenersRef={hoverSecListenersRef}
            />
          )}
          <canvas
            ref={canvasRef}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const { ratio, laneIdx, hoveredLaneIdx, localX, localY, rectWidth, rectHeight } = extractCanvasPos(
                e.clientX,
                e.clientY
              );
              const zone = detectCanvasHoverZone(localX, localY, rectWidth, rectHeight);
              manualScrollLockUntilRef.current = 0;
              waveformManualPanUntilRef.current = 0;
              hoverRatioRef.current = ratio;
              notifyHoverSec(ratio * totalSec);
              setHoverLaneIdx((prev) => (prev === hoveredLaneIdx ? prev : hoveredLaneIdx));
              setHoverZoneFast(zone);
              scheduleOverlayDraw();
              e.currentTarget.setPointerCapture(e.pointerId);

              if (zone === 'proofread_badge') {
                const hitBox = proofreadBadgeHitBoxesRef.current.find(
                  (b) => localX >= b.x1 && localX <= b.x2 && localY >= b.y1 && localY <= b.y2
                );
                if (hitBox) {
                  setActiveProofreadPopover({
                    annotation: hitBox.annotation,
                    x: e.clientX,
                    y: e.clientY,
                  });
                  return;
                }
              }

              if (zone === 'cut_badge') {
                const matchedCut = resolveCutPointAtCanvasPos(localX, localY);
                if (matchedCut && onInspectCutPoint) {
                  onInspectCutPoint(matchedCut, { x: e.clientX, y: e.clientY });
                  return;
                }
              }

              if (
                (zone === 'bgm_clip_left' ||
                  zone === 'bgm_clip_right' ||
                  zone === 'bgm_clip_move') &&
                hoveredBgmClipIdRef.current
              ) {
                const hit = bgmClipHitBoxesRef.current.find(
                  (b) => b.clip.id === hoveredBgmClipIdRef.current
                );
                if (hit) {
                  const cursorSec = ratio * totalSec;
                  const mode =
                    zone === 'bgm_clip_left'
                      ? 'left'
                      : zone === 'bgm_clip_right'
                      ? 'right'
                      : 'move';
                  setOutroTrimDragging(true);
                  bgmClipDragRef.current = {
                    clip: hit.clip,
                    mode,
                    origStartSec: hit.startSec,
                    origDurSec: hit.durSec,
                    grabOffsetSec: cursorSec - hit.startSec,
                    origSourceStartSec: Math.max(0, hit.clip.sourceStartSec ?? 0),
                    origSourceEndSec:
                      hit.clip.sourceEndSec ?? hit.clip.durationSec ?? hit.durSec,
                    origFileDurationSec: Math.max(1, hit.clip.durationSec ?? 60),
                  };
                  syncCanvasCursor(zone, false, mode !== 'move');
                  return;
                }
              }

              if (zone === 'outro_trim_handle') {
                setOutroTrimDragging(true);
                outroTrimActiveRef.current = true;
                bgmDragRef.current = {
                  slot: 'outro',
                  mode: 'left',
                  origStartSec: outroStartSec,
                  origDurSec: effectiveOutroDurationSec,
                  grabOffsetSec: 0,
                  origSourceStartSec: Math.max(0, state.outroBgm?.sourceStartSec ?? 0),
                  origSourceEndSec: state.outroBgm?.sourceEndSec ?? state.outroBgm?.durationSec ?? effectiveOutroDurationSec,
                  origFileDurationSec: Math.max(1, state.outroBgm?.durationSec ?? 60),
                };
                return;
              }
              if (zone === 'outro_bgm_right' || zone === 'outro_bgm_move') {
                const cursorSec = ratio * totalSec;
                setOutroTrimDragging(true);
                outroTrimActiveRef.current = true;
                bgmDragRef.current = {
                  slot: 'outro',
                  mode: zone === 'outro_bgm_right' ? 'right' : 'move',
                  origStartSec: outroStartSec,
                  origDurSec: effectiveOutroDurationSec,
                  grabOffsetSec: cursorSec - outroStartSec,
                  origSourceStartSec: Math.max(0, state.outroBgm?.sourceStartSec ?? 0),
                  origSourceEndSec: state.outroBgm?.sourceEndSec ?? state.outroBgm?.durationSec ?? effectiveOutroDurationSec,
                  origFileDurationSec: Math.max(1, state.outroBgm?.durationSec ?? 60),
                };
                return;
              }
              if (zone === 'intro_bgm_left' || zone === 'intro_bgm_right' || zone === 'intro_bgm_move') {
                const cursorSec = ratio * totalSec;
                bgmDragRef.current = {
                  slot: 'intro',
                  mode:
                    zone === 'intro_bgm_left'
                      ? 'left'
                      : zone === 'intro_bgm_right'
                      ? 'right'
                      : 'move',
                  origStartSec: introBgmStartSec,
                  origDurSec: introFixedDurationSec,
                  grabOffsetSec: cursorSec - introBgmStartSec,
                  origSourceStartSec: Math.max(0, state.introBgm?.sourceStartSec ?? 0),
                  origSourceEndSec: state.introBgm?.sourceEndSec ?? state.introBgm?.durationSec ?? introFixedDurationSec,
                  origFileDurationSec: Math.max(1, state.introBgm?.durationSec ?? 60),
                };
                syncCanvasCursor(zone, false, false);
                return;
              }
              if (zone === 'main_content_start') {
                bgmDragRef.current = {
                  slot: 'main_start',
                  mode: 'move',
                  origStartSec: effectiveMainContentStartSec,
                  origDurSec: 0,
                  grabOffsetSec: 0,
                };
                syncCanvasCursor(zone, false, false);
                return;
              }
              if (zone === 'intro_vo_move') {
                const cursorSec = ratio * totalSec;
                bgmDragRef.current = {
                  slot: 'intro_vo',
                  mode: 'move',
                  origStartSec: introVoStartSec,
                  origDurSec: timeline.introVoiceoverDurationSec,
                  grabOffsetSec: cursorSec - introVoStartSec,
                };
                syncCanvasCursor(zone, false, false);
                return;
              }

              if (zone === 'cold_highlight_group_move') {
                const coldWins = resolveColdOpenClipWindows(
                  state.highlights,
                  resolveEffectiveHighlightGapSec(state)
                );
                if (coldWins.length > 0) {
                  coldGroupDragRef.current = {
                    origItems: coldWins.map((w) => ({
                      highlight: w.highlight,
                      origStartSec: w.startSec,
                    })),
                    grabCursorSec: Math.max(0, ratio * totalSec),
                  };
                  const initStarts: Record<string, number> = {};
                  coldWins.forEach((w) => {
                    initStarts[w.highlight.id] = w.startSec;
                  });
                  draftColdGroupStartsRef.current = initStarts;
                  syncCanvasCursor(zone, false, false);
                  scheduleOverlayDraw();
                  return;
                }
              }

              if (
                (zone === 'cold_highlight_left' ||
                  zone === 'cold_highlight_right' ||
                  zone === 'cold_highlight_move') &&
                hoveredHighlightIdRef.current
              ) {
                const coldWins = resolveColdOpenClipWindows(
                  state.highlights,
                  resolveEffectiveHighlightGapSec(state)
                );
                const cw = coldWins.find((w) => w.highlight.id === hoveredHighlightIdRef.current);
                if (cw) {
                  const cursorSec = Math.max(0, ratio * totalSec);
                  const mode =
                    zone === 'cold_highlight_left'
                      ? 'left'
                      : zone === 'cold_highlight_right'
                      ? 'right'
                      : 'move';
                  coldHighlightDragRef.current = {
                    highlight: cw.highlight,
                    mode,
                    origStartSec: cw.startSec,
                    origEndSec: cw.endSec,
                    origSourceStartMs: cw.highlight.sourceStartMs,
                    origSourceEndMs: cw.highlight.sourceEndMs,
                    grabOffsetSec: cursorSec - cw.startSec,
                  };
                  draftColdHighlightRef.current = {
                    highlightId: cw.highlight.id,
                    startSec: cw.startSec,
                    endSec: cw.endSec,
                    sourceStartMs: cw.highlight.sourceStartMs,
                    sourceEndMs: cw.highlight.sourceEndMs,
                    introStartSec: cw.highlight.introStartSec,
                  };
                  syncCanvasCursor(zone, false, false);
                  scheduleOverlayDraw();
                  return;
                }
              }

              if (
                (zone === 'highlight_left' ||
                  zone === 'highlight_right' ||
                  zone === 'highlight_move') &&
                hoveredHighlightIdRef.current
              ) {
                const hz = timelineZones.highlightZones.find(
                  (z) => z.highlight.id === hoveredHighlightIdRef.current
                );
                if (hz) {
                  const dragSec = Math.max(0, Math.min(totalSec, ratio * totalSec));
                  const resolved = resolveEditedPlayheadToSource(state, timeline, dragSec);
                  const cursorMs =
                    resolved.sourceSec !== null
                      ? Math.round(resolved.sourceSec * 1000)
                      : hz.highlight.sourceStartMs;
                  const mode =
                    zone === 'highlight_left'
                      ? 'left'
                      : zone === 'highlight_right'
                      ? 'right'
                      : 'move';
                  highlightDragRef.current = {
                    highlight: hz.highlight,
                    mode,
                    origStartMs: hz.highlight.sourceStartMs,
                    origEndMs: hz.highlight.sourceEndMs,
                    grabOffsetMs: cursorMs - hz.highlight.sourceStartMs,
                  };
                  draftHighlightEditRef.current = {
                    highlightId: hz.highlight.id,
                    sourceStartMs: hz.highlight.sourceStartMs,
                    sourceEndMs: hz.highlight.sourceEndMs,
                    startRatio: hz.startRatio,
                    endRatio: hz.endRatio,
                  };
                  syncCanvasCursor(zone, false, false);
                  scheduleOverlayDraw();
                  return;
                }
              }

              if (
                (zone === 'selection_left' || zone === 'selection_right') &&
                selStartRatio !== null &&
                selEndRatio !== null
              ) {
                const lo = Math.min(selStartRatio, selEndRatio);
                const hi = Math.max(selStartRatio, selEndRatio);
                const edge = zone === 'selection_left' ? 'left' : 'right';
                selEdgeDragRef.current = {
                  edge,
                  fixedRatio: edge === 'left' ? hi : lo,
                };
                setDragging(true);
                syncCanvasCursor(zone, false, false);
                scheduleOverlayDraw();
                return;
              }

              if (zone === 'playhead' || zone === 'ruler') {
                setPlayheadDragging(true);
                onSeekToSec(ratio * totalSec);
                return;
              }
              setDragging(true);
              dragRawStartRatioRef.current = ratio;
              rawSelRangeRef.current = [ratio, ratio];
              setSelStartRatio(ratio);
              setSelEndRatio(ratio);
              setSelLaneIdx(laneIdx);
            }}
            onPointerMove={(e) => {
              const { ratio, hoveredLaneIdx, localX, localY, rectWidth, rectHeight } = extractCanvasPos(
                e.clientX,
                e.clientY
              );
              const effectiveRatio =
                playheadDragging ||
                dragging ||
                selEdgeDragRef.current !== null ||
                outroTrimDragging ||
                highlightDragRef.current !== null ||
                coldHighlightDragRef.current !== null ||
                coldGroupDragRef.current !== null ||
                bgmClipDragRef.current !== null ||
                bgmDragRef.current !== null
                  ? resolveDragRatioWithAutoPan(localX, rectWidth, ratio)
                  : ratio;
              hoverRatioRef.current = effectiveRatio;
              notifyHoverSec(effectiveRatio * totalSec);
              setHoverLaneIdx((prev) => (prev === hoveredLaneIdx ? prev : hoveredLaneIdx));
              scheduleOverlayDraw();

              if (coldGroupDragRef.current) {
                const gd = coldGroupDragRef.current;
                const dragSec = Math.max(0, effectiveRatio * totalSec);
                const minOrigStart = Math.min(...gd.origItems.map((it) => it.origStartSec));
                const rawDelta = dragSec - gd.grabCursorSec;
                const clampedDelta = Math.max(-minOrigStart, rawDelta);
                const nextStarts: Record<string, number> = {};
                gd.origItems.forEach((it) => {
                  nextStarts[it.highlight.id] = Number(
                    Math.max(0, it.origStartSec + clampedDelta).toFixed(2)
                  );
                });
                draftColdGroupStartsRef.current = nextStarts;
                scheduleOverlayDraw();
                return;
              }

              if (coldHighlightDragRef.current) {
                const d = coldHighlightDragRef.current;
                const dragSec = Math.max(0, effectiveRatio * totalSec);
                const minDurSec = 0.3;
                const maxSourceMs = Math.max(
                  d.origSourceEndMs + 30_000,
                  ...state.tracks.map((t) => t.durationMs || 0)
                );
                let nextStartSec = d.origStartSec;
                let nextEndSec = d.origEndSec;
                let nextSrcStartMs = d.origSourceStartMs;
                let nextSrcEndMs = d.origSourceEndMs;
                let nextIntroStart = d.highlight.introStartSec;

                if (d.mode === 'left') {
                  const deltaSec = dragSec - d.origStartSec;
                  const maxLeftShift = (d.origSourceEndMs - d.origSourceStartMs) / 1000 - minDurSec;
                  const minLeftShift = -(d.origSourceStartMs / 1000);
                  const clampedDelta = Math.max(minLeftShift, Math.min(maxLeftShift, deltaSec));
                  nextSrcStartMs = Math.round(d.origSourceStartMs + clampedDelta * 1000);
                  nextStartSec = Math.max(0, d.origStartSec + clampedDelta);
                } else if (d.mode === 'right') {
                  const deltaSec = dragSec - d.origEndSec;
                  const minRightShift = -((d.origSourceEndMs - d.origSourceStartMs) / 1000 - minDurSec);
                  const maxRightShift = (maxSourceMs - d.origSourceEndMs) / 1000;
                  const clampedDelta = Math.max(minRightShift, Math.min(maxRightShift, deltaSec));
                  nextSrcEndMs = Math.round(d.origSourceEndMs + clampedDelta * 1000);
                  nextEndSec = Math.max(d.origStartSec + minDurSec, d.origEndSec + clampedDelta);
                } else {
                  const spanSec = d.origEndSec - d.origStartSec;
                  nextStartSec = Math.max(0, Number((dragSec - d.grabOffsetSec).toFixed(2)));
                  nextEndSec = nextStartSec + spanSec;
                  nextIntroStart = nextStartSec;
                }
                draftColdHighlightRef.current = {
                  highlightId: d.highlight.id,
                  startSec: nextStartSec,
                  endSec: nextEndSec,
                  sourceStartMs: nextSrcStartMs,
                  sourceEndMs: nextSrcEndMs,
                  introStartSec: nextIntroStart,
                };
                scheduleOverlayDraw();
                return;
              }

              if (highlightDragRef.current) {
                const drag = highlightDragRef.current;
                const dragSec = Math.max(0, Math.min(totalSec, effectiveRatio * totalSec));
                const resolved = resolveEditedPlayheadToSource(state, timeline, dragSec);
                const maxSourceMs = Math.max(
                  drag.origEndMs,
                  ...state.tracks.map((t) => t.durationMs || 0),
                  Math.round(totalSec * 1000)
                );
                const cursorMs =
                  resolved.sourceSec !== null
                    ? Math.round(resolved.sourceSec * 1000)
                    : Math.round(
                        drag.origStartMs +
                          (effectiveRatio - (draftHighlightEditRef.current?.startRatio ?? effectiveRatio)) *
                            totalSec *
                            1000
                      );
                let nextStartMs = drag.origStartMs;
                let nextEndMs = drag.origEndMs;
                if (drag.mode === 'left') {
                  nextStartMs = Math.max(0, Math.min(drag.origEndMs - 300, cursorMs));
                } else if (drag.mode === 'right') {
                  nextEndMs = Math.max(drag.origStartMs + 300, Math.min(maxSourceMs, cursorMs));
                } else {
                  const spanMs = Math.max(300, drag.origEndMs - drag.origStartMs);
                  nextStartMs = Math.max(
                    0,
                    Math.min(maxSourceMs - spanMs, cursorMs - drag.grabOffsetMs)
                  );
                  nextEndMs = nextStartMs + spanMs;
                }
                const projected = projectSourceRangesMsToEditedRatios(
                  timeline,
                  [{ sourceStartMs: nextStartMs, sourceEndMs: nextEndMs }],
                  totalSec
                );
                const fallbackStartRatio =
                  drag.mode === 'left'
                    ? Math.min(effectiveRatio, draftHighlightEditRef.current?.endRatio ?? effectiveRatio)
                    : draftHighlightEditRef.current?.startRatio ?? 0;
                const fallbackEndRatio =
                  drag.mode === 'right'
                    ? Math.max(effectiveRatio, draftHighlightEditRef.current?.startRatio ?? effectiveRatio)
                    : draftHighlightEditRef.current?.endRatio ?? 1;
                draftHighlightEditRef.current = {
                  highlightId: drag.highlight.id,
                  sourceStartMs: nextStartMs,
                  sourceEndMs: nextEndMs,
                  startRatio: projected.length > 0 ? projected[0].startRatio : fallbackStartRatio,
                  endRatio:
                    projected.length > 0
                      ? projected[projected.length - 1].endRatio
                      : fallbackEndRatio,
                };
                scheduleOverlayDraw();
                return;
              }

              if (bgmClipDragRef.current) {
                const d = bgmClipDragRef.current;
                const unclampedRatio =
                  rectWidth > 0 ? viewStartRatio + localX / rectWidth / zoom : effectiveRatio;
                const dragSec = Math.max(0, unclampedRatio * totalSec);
                if (d.mode === 'left') {
                  const origEnd = d.origStartSec + d.origDurSec;
                  const nextStart = Math.max(0, Math.min(origEnd - 1.5, dragSec));
                  const nextDur = Math.max(1.5, origEnd - nextStart);
                  const nextDraft = {
                    clipId: d.clip.id,
                    startOffsetSec: Number(nextStart.toFixed(1)),
                    durationSec: Number(nextDur.toFixed(1)),
                  };
                  draftBgmClipRef.current = nextDraft;
                  setDraftBgmClip(nextDraft);
                  setHoverZoneFast('bgm_clip_left');
                } else if (d.mode === 'right') {
                  const nextDur = Math.max(1.5, dragSec - d.origStartSec);
                  const nextDraft = {
                    clipId: d.clip.id,
                    startOffsetSec: Number(d.origStartSec.toFixed(1)),
                    durationSec: Number(nextDur.toFixed(1)),
                  };
                  draftBgmClipRef.current = nextDraft;
                  setDraftBgmClip(nextDraft);
                  setHoverZoneFast('bgm_clip_right');
                } else {
                  const nextStart = Math.max(0, dragSec - d.grabOffsetSec);
                  const nextDraft = {
                    clipId: d.clip.id,
                    startOffsetSec: Number(nextStart.toFixed(1)),
                    durationSec: Number(d.origDurSec.toFixed(1)),
                  };
                  draftBgmClipRef.current = nextDraft;
                  setDraftBgmClip(nextDraft);
                  setHoverZoneFast('bgm_clip_move');
                }
                return;
              }

              if (bgmDragRef.current) {
                const d = bgmDragRef.current;
                // 允许 BGM 向右拖出当前画布末尾以延长节目时长
                const unclampedRatio =
                  rectWidth > 0 ? viewStartRatio + localX / rectWidth / zoom : effectiveRatio;
                const dragSec = Math.max(0, unclampedRatio * totalSec);
                if (d.slot === 'outro') {
                  if (d.mode === 'left') {
                    const origEnd = d.origStartSec + d.origDurSec;
                    const nextStart = Math.max(0, Math.min(origEnd - 1.5, dragSec));
                    const nextDur = Math.max(1.5, origEnd - nextStart);
                    setDraftOutroStartSec(Number(nextStart.toFixed(1)));
                    setDraftOutroDurationSec(Number(nextDur.toFixed(1)));
                    setHoverZoneFast('outro_trim_handle');
                  } else if (d.mode === 'right') {
                    const nextDur = Math.max(1.5, dragSec - d.origStartSec);
                    setDraftOutroStartSec(Number(d.origStartSec.toFixed(1)));
                    setDraftOutroDurationSec(Number(nextDur.toFixed(1)));
                    setHoverZoneFast('outro_bgm_right');
                  } else {
                    const nextStart = Math.max(0, dragSec - d.grabOffsetSec);
                    setDraftOutroStartSec(Number(nextStart.toFixed(1)));
                    setDraftOutroDurationSec(Number(d.origDurSec.toFixed(1)));
                    setHoverZoneFast('outro_bgm_move');
                  }
                  return;
                }
                if (d.slot === 'intro') {
                  if (d.mode === 'left') {
                    const origEnd = d.origStartSec + d.origDurSec;
                    const nextStart = Math.max(0, Math.min(origEnd - 1.5, dragSec));
                    const nextDur = Math.max(1.5, origEnd - nextStart);
                    setDraftIntroBgm({
                      startOffsetSec: Number(nextStart.toFixed(1)),
                      durationSec: Number(nextDur.toFixed(1)),
                    });
                    setHoverZoneFast('intro_bgm_left');
                  } else if (d.mode === 'right') {
                    const nextDur = Math.max(1.5, dragSec - d.origStartSec);
                    setDraftIntroBgm({
                      startOffsetSec: Number(d.origStartSec.toFixed(1)),
                      durationSec: Number(nextDur.toFixed(1)),
                    });
                    setHoverZoneFast('intro_bgm_right');
                  } else {
                    const nextStart = Math.max(0, dragSec - d.grabOffsetSec);
                    setDraftIntroBgm({
                      startOffsetSec: Number(nextStart.toFixed(1)),
                      durationSec: Number(d.origDurSec.toFixed(1)),
                    });
                    setHoverZoneFast('intro_bgm_move');
                  }
                  return;
                }
                if (d.slot === 'main_start') {
                  const minMain = Math.max(
                    timeline.coldOpenDurationSec,
                    hasIntroVo ? introVoEndSec : 0
                  );
                  const nextMain = Math.max(minMain, dragSec);
                  setDraftMainContentStartSec(Number(nextMain.toFixed(1)));
                  setHoverZoneFast('main_content_start');
                  return;
                }
                if (d.slot === 'intro_vo') {
                  const nextVoStart = Math.max(0, dragSec - d.grabOffsetSec);
                  setDraftIntroVoStartSec(Number(nextVoStart.toFixed(1)));
                  setHoverZoneFast('intro_vo_move');
                  return;
                }
              }

              if (playheadDragging) {
                manualScrollLockUntilRef.current = 0;
                setHoverZoneFast('playhead');
                const targetBodySec = effectiveRatio * totalSec;
                seekDuringDrag(targetBodySec);
                if (hoverScrubEnabled && totalSec > 0) {
                  triggerHoverScrubAtBodySec(targetBodySec);
                }
                return;
              }
              if (selEdgeDragRef.current) {
                const { edge, fixedRatio } = selEdgeDragRef.current;
                const [nextLo, nextHi] = computeResizedSelectionRange(
                  edge,
                  fixedRatio,
                  effectiveRatio,
                  minDragRatioSpan * 1.05
                );
                rawSelRangeRef.current = [nextLo, nextHi];
                draftSelRangeRef.current = [nextLo, nextHi];
                scheduleOverlayDraw();
                setHoverZoneFast(edge === 'left' ? 'selection_left' : 'selection_right');
                return;
              }
              if (dragging) {
                const rawStart = dragRawStartRatioRef.current ?? ratio;
                rawSelRangeRef.current = [rawStart, effectiveRatio];
                if (
                  selectionMode === 'snap' &&
                  totalSec > 0 &&
                  Math.abs(effectiveRatio - rawStart) > minDragRatioSpan
                ) {
                  const [snappedStartSec, snappedEndSec] = snapRangeToWordGaps(
                    rawStart * totalSec,
                    effectiveRatio * totalSec,
                    wordGapSnapPoints,
                    minDragRatioSpan * totalSec
                  );
                  draftSelRangeRef.current = [
                    snappedStartSec / totalSec,
                    snappedEndSec / totalSec,
                  ];
                } else {
                  draftSelRangeRef.current = [rawStart, effectiveRatio];
                }
                scheduleOverlayDraw();
                return;
              }
              const nextZone = detectCanvasHoverZone(localX, localY, rectWidth, rectHeight);
              setHoverZoneFast(nextZone);
              if ((e.metaKey || cmdKeyHeld) && hoverScrubEnabled && totalSec > 0) {
                if (e.metaKey && !cmdKeyHeld) setCmdKeyHeld(true);
                triggerHoverScrubAtBodySec(effectiveRatio * totalSec);
                scheduleOverlayDraw();
              } else {
                stopHoverScrub();
              }
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
              const { ratio, localX, localY, rectWidth, rectHeight } = extractCanvasPos(e.clientX, e.clientY);

              if (coldGroupDragRef.current) {
                const gd = coldGroupDragRef.current;
                const draftStarts = draftColdGroupStartsRef.current;
                coldGroupDragRef.current = null;
                draftColdGroupStartsRef.current = null;
                if (draftStarts) {
                  onUpdateState?.((p) => ({
                    ...p,
                    highlights: p.highlights.map((h) =>
                      typeof draftStarts[h.id] === 'number'
                        ? { ...h, introStartSec: draftStarts[h.id] }
                        : h
                    ),
                  }));
                  const minNew = Math.min(...Object.values(draftStarts));
                  onNotify?.(`⭐ 已整体移动片头金句组至 @${minNew.toFixed(1)}s`);
                }
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }

              if (coldHighlightDragRef.current) {
                const drag = coldHighlightDragRef.current;
                const draft = draftColdHighlightRef.current;
                coldHighlightDragRef.current = null;
                draftColdHighlightRef.current = null;
                if (
                  draft &&
                  (draft.sourceStartMs !== drag.origSourceStartMs ||
                    draft.sourceEndMs !== drag.origSourceEndMs ||
                    draft.introStartSec !== drag.highlight.introStartSec)
                ) {
                  const matchedText = state.blocks
                    .flatMap((b) => b.tokens)
                    .filter(
                      (t) =>
                        !t.deleted &&
                        t.type !== 'silence' &&
                        t.sourceEndMs > draft.sourceStartMs + 20 &&
                        t.sourceStartMs < draft.sourceEndMs - 20
                    )
                    .map((t) => t.text)
                    .join('')
                    .trim();
                  const updated: HighlightClip = {
                    ...drag.highlight,
                    sourceStartMs: draft.sourceStartMs,
                    sourceEndMs: draft.sourceEndMs,
                    durationSec: Math.max(
                      0.1,
                      Number(((draft.sourceEndMs - draft.sourceStartMs) / 1000).toFixed(2))
                    ),
                    ...(typeof draft.introStartSec === 'number'
                      ? { introStartSec: draft.introStartSec }
                      : {}),
                    text: matchedText || drag.highlight.text,
                  };
                  onUpdateHighlight?.(updated);
                  onNotify?.(
                    `⭐ 已更新片头金句分段（${updated.durationSec.toFixed(1)}s）`
                  );
                }
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }

              if (highlightDragRef.current) {
                const drag = highlightDragRef.current;
                const draft = draftHighlightEditRef.current;
                highlightDragRef.current = null;
                draftHighlightEditRef.current = null;
                if (
                  draft &&
                  (draft.sourceStartMs !== drag.origStartMs || draft.sourceEndMs !== drag.origEndMs)
                ) {
                  const matchedText = state.blocks
                    .flatMap((b) => b.tokens)
                    .filter(
                      (t) =>
                        !t.deleted &&
                        t.type !== 'silence' &&
                        t.sourceEndMs > draft.sourceStartMs + 20 &&
                        t.sourceStartMs < draft.sourceEndMs - 20
                    )
                    .map((t) => t.text)
                    .join('')
                    .trim();
                  const updated: HighlightClip = {
                    ...drag.highlight,
                    sourceStartMs: draft.sourceStartMs,
                    sourceEndMs: draft.sourceEndMs,
                    durationSec: Math.max(
                      0.1,
                      Number(((draft.sourceEndMs - draft.sourceStartMs) / 1000).toFixed(2))
                    ),
                    text: matchedText || drag.highlight.text,
                  };
                  onUpdateHighlight?.(updated);
                }
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }

              if (bgmClipDragRef.current) {
                const d = bgmClipDragRef.current;
                const finalDraft = draftBgmClipRef.current ?? draftBgmClip;
                bgmClipDragRef.current = null;
                draftBgmClipRef.current = null;
                setOutroTrimDragging(false);
                setDraftBgmClip(null);
                if (finalDraft) {
                  const effStart = finalDraft.startOffsetSec;
                  const effDur = finalDraft.durationSec;
                  const fileDur = d.origFileDurationSec;
                  const baseSrcStart = d.origSourceStartSec;
                  const slicePatch: Partial<BgmClipItem> = {};
                  if (d.mode === 'left') {
                    const delta = effStart - d.origStartSec;
                    slicePatch.sourceStartSec = Number(
                      Math.max(0, Math.min(fileDur - 0.5, baseSrcStart + delta)).toFixed(2)
                    );
                  } else if (d.mode === 'right') {
                    slicePatch.sourceEndSec = Number(
                      Math.max(baseSrcStart + 0.5, Math.min(fileDur, baseSrcStart + effDur)).toFixed(2)
                    );
                  }
                  onUpdateState?.((prev) => {
                    const list = resolveEffectiveBgmClips(prev, bodyEndSec);
                    return {
                      ...prev,
                      bgmClips: list.map((c) =>
                        c.id === d.clip.id
                          ? {
                              ...c,
                              startOffsetSec: effStart,
                              customDurationSec: effDur,
                              ...slicePatch,
                              enabled: true,
                            }
                          : c
                      ),
                      introBgm: null,
                      outroBgm: null,
                      bgmWavPath: undefined,
                    };
                  });
                  const extendedNote =
                    effStart + effDur > bodyEndSec + 0.05
                      ? `（已延长节目至 ${formatMmSs(effStart + effDur)}）`
                      : '';
                  onNotify?.(
                    `🎵 已更新「${d.clip.fileName}」：@${effStart.toFixed(1)}s · 长度 ${effDur.toFixed(1)}s${extendedNote}`
                  );
                }
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }

              if (bgmDragRef.current) {
                const d = bgmDragRef.current;
                bgmDragRef.current = null;
                outroTrimActiveRef.current = false;
                setOutroTrimDragging(false);
                if (d.slot === 'outro') {
                  const finalStart = draftOutroStartSec;
                  const finalDur = draftOutroDurationSec;
                  setDraftOutroStartSec(null);
                  setDraftOutroDurationSec(null);
                  if (finalStart !== null || finalDur !== null) {
                    const effStart = finalStart ?? d.origStartSec;
                    const effDur = finalDur ?? d.origDurSec;
                    const fileDur = d.origFileDurationSec ?? 60;
                    const baseSrcStart = d.origSourceStartSec ?? 0;
                    const slicePatch: Partial<BgmTrackAsset> = {};
                    if (d.mode === 'left') {
                      const delta = effStart - d.origStartSec;
                      const nextSrcStart = Number(
                        Math.max(0, Math.min(fileDur - 0.5, baseSrcStart + delta)).toFixed(2)
                      );
                      slicePatch.sourceStartSec = nextSrcStart;
                    } else if (d.mode === 'right') {
                      const nextSrcEnd = Number(
                        Math.max(baseSrcStart + 0.5, Math.min(fileDur, baseSrcStart + effDur)).toFixed(2)
                      );
                      slicePatch.sourceEndSec = nextSrcEnd;
                    }
                    onUpdateBgmAsset?.('outro', {
                      ...(finalStart !== null ? { startOffsetSec: finalStart } : {}),
                      ...(finalDur !== null ? { customDurationSec: finalDur } : {}),
                      ...slicePatch,
                      enabled: true,
                    });
                    const extendedNote =
                      effStart + effDur > bodyEndSec + 0.05
                        ? `（已延长节目至 ${formatMmSs(effStart + effDur)}）`
                        : '';
                    onNotify?.(
                      `🎵 已更新片尾 BGM：@${effStart.toFixed(1)}s · 长度 ${effDur.toFixed(1)}s${extendedNote}`
                    );
                  }
                } else if (d.slot === 'intro') {
                  const finalIntro = draftIntroBgm;
                  setDraftIntroBgm(null);
                  if (finalIntro) {
                    const fileDur = d.origFileDurationSec ?? 60;
                    const baseSrcStart = d.origSourceStartSec ?? 0;
                    const slicePatch: Partial<BgmTrackAsset> = {};
                    if (d.mode === 'left') {
                      const delta = finalIntro.startOffsetSec - d.origStartSec;
                      slicePatch.sourceStartSec = Number(
                        Math.max(0, Math.min(fileDur - 0.5, baseSrcStart + delta)).toFixed(2)
                      );
                    } else if (d.mode === 'right') {
                      slicePatch.sourceEndSec = Number(
                        Math.max(baseSrcStart + 0.5, Math.min(fileDur, baseSrcStart + finalIntro.durationSec)).toFixed(2)
                      );
                    }
                    onUpdateBgmAsset?.('intro', {
                      startOffsetSec: finalIntro.startOffsetSec,
                      customDurationSec: finalIntro.durationSec,
                      ...slicePatch,
                      enabled: true,
                    });
                    const extendedNote =
                      finalIntro.startOffsetSec + finalIntro.durationSec > bodyEndSec + 0.05
                        ? `（已延长节目至 ${formatMmSs(finalIntro.startOffsetSec + finalIntro.durationSec)}）`
                        : '';
                    onNotify?.(
                      `🎬 已更新片头 BGM：@${finalIntro.startOffsetSec.toFixed(1)}s · 长度 ${finalIntro.durationSec.toFixed(1)}s${extendedNote}`
                    );
                  }
                } else if (d.slot === 'main_start') {
                  const finalMain = draftMainContentStartSec;
                  setDraftMainContentStartSec(null);
                  if (finalMain !== null) {
                    onUpdateState?.((p) => ({ ...p, mainContentStartSec: finalMain }));
                    onNotify?.(`▶ 已设定正式内容开始时间：${formatMmSs(finalMain)} (${finalMain.toFixed(1)}s)`);
                  }
                } else if (d.slot === 'intro_vo') {
                  const finalVo = draftIntroVoStartSec;
                  setDraftIntroVoStartSec(null);
                  if (finalVo !== null) {
                    onUpdateBgmAsset?.('intro_vo', { startOffsetSec: finalVo, enabled: true });
                    onNotify?.(`🎙️ 已更新固定片头位置：@${finalVo.toFixed(1)}s`);
                  }
                }
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }

              if (playheadDragging) {
                const effectiveRatio = resolveDragRatioWithAutoPan(localX, rectWidth, ratio);
                manualScrollLockUntilRef.current = 0;
                onSeekToSec(effectiveRatio * totalSec);
                stopHoverScrub(true);
                setPlayheadDragging(false);
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                return;
              }
              if (selEdgeDragRef.current) {
                selEdgeDragRef.current = null;
                if (draftSelRangeRef.current) {
                  setSelStartRatio(draftSelRangeRef.current[0]);
                  setSelEndRatio(draftSelRangeRef.current[1]);
                  draftSelRangeRef.current = null;
                }
                setDragging(false);
                setHoverZoneFast(detectCanvasHoverZone(localX, localY, rectWidth, rectHeight));
                scheduleOverlayDraw();
                return;
              }
              if (!dragging) return;
              setDragging(false);
              const committedDraft = draftSelRangeRef.current;
              draftSelRangeRef.current = null;
              const rawStart = dragRawStartRatioRef.current;
              dragRawStartRatioRef.current = null;
              const effectiveRatio = resolveDragRatioWithAutoPan(localX, rectWidth, ratio);
              const rawSpan =
                rawStart !== null ? Math.abs(effectiveRatio - rawStart) : 0;
              const finalLo = committedDraft ? committedDraft[0] : selStartRatio;
              const finalHi = committedDraft ? committedDraft[1] : selEndRatio;
              if (
                rawSpan <= minDragRatioSpan &&
                finalLo !== null &&
                finalHi !== null &&
                Math.abs(finalHi - finalLo) <= minDragRatioSpan
              ) {
                manualScrollLockUntilRef.current = 0;
                onSeekToSec((rawStart ?? finalLo) * totalSec);
                rawSelRangeRef.current = null;
                setSelStartRatio(null);
                setSelEndRatio(null);
              } else if (committedDraft) {
                setSelStartRatio(committedDraft[0]);
                setSelEndRatio(committedDraft[1]);
              }
              const rect = e.currentTarget.getBoundingClientRect();
              const pointerInsideCanvas =
                e.clientX >= rect.left &&
                e.clientX <= rect.right &&
                e.clientY >= rect.top &&
                e.clientY <= rect.bottom;
              if (!pointerInsideCanvas) {
                hoverRatioRef.current = null;
                notifyHoverSec(null);
                scheduleOverlayDraw();
                setHoverLaneIdx(null);
                setHoverZoneFast('none');
              }
            }}
            onPointerCancel={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
              if (draftSelRangeRef.current) {
                draftSelRangeRef.current = null;
                scheduleOverlayDraw();
              }
              if (coldGroupDragRef.current) {
                coldGroupDragRef.current = null;
                draftColdGroupStartsRef.current = null;
                scheduleOverlayDraw();
              }
              if (coldHighlightDragRef.current) {
                coldHighlightDragRef.current = null;
                draftColdHighlightRef.current = null;
                scheduleOverlayDraw();
              }
              if (highlightDragRef.current) {
                highlightDragRef.current = null;
                draftHighlightEditRef.current = null;
                scheduleOverlayDraw();
              }

              if (outroTrimActiveRef.current || bgmDragRef.current || bgmClipDragRef.current) {
                bgmClipDragRef.current = null;
                draftBgmClipRef.current = null;
                setDraftBgmClip(null);
                bgmDragRef.current = null;
                outroTrimActiveRef.current = false;
                setOutroTrimDragging(false);
                setDraftOutroDurationSec(null);
                setDraftOutroStartSec(null);
                setDraftIntroBgm(null);
                setDraftMainContentStartSec(null);
                setDraftIntroVoStartSec(null);
              }
              if (playheadDragging) {
                onRawSeekToSec(getPlayheadSec());
                stopHoverScrub(true);
              }
              setPlayheadDragging(false);
              setDragging(false);
              selEdgeDragRef.current = null;
              dragRawStartRatioRef.current = null;
              setHoverZoneFast('none');
            }}
            onPointerLeave={() => {
              stopHoverScrub();
              if (!playheadDragging && !dragging && !outroTrimActiveRef.current) {
                hoverRatioRef.current = null;
                notifyHoverSec(null);
                scheduleOverlayDraw();
                setHoverLaneIdx(null);
                setHoverZoneFast('none');
              }
            }}
            onContextMenu={(e) => {
              const {
                ratio,
                hoveredLaneIdx: ctxHoveredLaneIdx,
                laneIdx: ctxLaneIdx,
                localX,
                localY,
              } = extractCanvasPos(e.clientX, e.clientY);
              const hitCut = resolveCutPointAtCanvasPos(localX, localY);
              if (hitCut) {
                const cutMenuItems: ContextMenuItem[] = [
                  {
                    type: 'header',
                    id: 'hdr-cut-badge',
                    label: `✂️ ${hitCut.categoryLabel}`,
                    meta: hitCut.timeFormatted,
                  },
                ];
                if (onUndoCut) {
                  cutMenuItems.push({
                    type: 'action',
                    id: 'cut-badge-undo',
                    label: '撤销此剪辑',
                    icon: RotateCcw,
                    tone: 'emerald',
                    onSelect: () => onUndoCut(hitCut),
                  });
                }
                if (onAuditionCut) {
                  cutMenuItems.push({
                    type: 'action',
                    id: 'cut-badge-audition',
                    label: '试听衔接效果',
                    icon: Volume2,
                    onSelect: () => onAuditionCut(hitCut),
                  });
                }
                cutMenuItems.push({
                  type: 'action',
                  id: 'cut-badge-seek',
                  label: '定位到此处',
                  icon: Clock,
                  onSelect: () => onSeekToSec(Math.max(0, hitCut.editedSec - bodyOffsetSec)),
                });
                if (onInspectCutPoint) {
                  cutMenuItems.push({ type: 'separator', id: 'sep-cut-badge-1' });
                  cutMenuItems.push({
                    type: 'action',
                    id: 'cut-badge-inspect',
                    label: '查看剪辑详情',
                    icon: Scissors,
                    onSelect: () => onInspectCutPoint(hitCut, { x: e.clientX, y: e.clientY }),
                  });
                }
                openContextMenuFromEvent(e, cutMenuItems);
                return;
              }
              const cursorTrack =
                (ctxHoveredLaneIdx !== null ? speakerTracks[ctxHoveredLaneIdx] : undefined) ??
                targetTrack ??
                speakerTracks[ctxLaneIdx];
              const clickedSec = Math.max(0, Math.min(totalSec, ratio * totalSec));
              const hitOverlap = timeline.overlapRegions?.find(
                (ov) => clickedSec >= ov.editedStartSec - 0.02 && clickedSec <= ov.editedEndSec + 0.02
              );
              let nextHasRange = hasValidRange;
              let effectiveStartSec = rangeStartSec;
              let effectiveSpanSec = rangeSpanSec;

              if (hitOverlap && (!hasValidRange || Math.abs(rangeStartSec - hitOverlap.editedStartSec) > 0.5)) {
                const r1 = Math.max(0, hitOverlap.editedStartSec / totalSec);
                const r2 = Math.min(1, hitOverlap.editedEndSec / totalSec);
                rawSelRangeRef.current = null;
                setSelStartRatio(r1);
                setSelEndRatio(r2);
                nextHasRange = true;
                effectiveStartSec = hitOverlap.editedStartSec;
                effectiveSpanSec = Math.max(0, hitOverlap.editedEndSec - hitOverlap.editedStartSec);
              }

              if (nextHasRange) {
                const items: ContextMenuItem[] = [
                  {
                    type: 'header',
                    id: 'hdr-wave-range',
                    label: '波形选区',
                    meta: `${effectiveSpanSec.toFixed(2)}s`,
                  },
                  {
                    type: 'action',
                    id: 'wave-audition',
                    label: `试听选区 (${effectiveSpanSec.toFixed(2)}s)`,
                    icon: Play,
                    tone: 'primary',
                    onSelect: () => {
                      onSeekToSec(effectiveStartSec);
                      if (!isPlaying) onTogglePlay();
                    },
                  },
                  {
                    type: 'action',
                    id: 'wave-highlight',
                    label: '加入金句',
                    icon: Sparkles,
                    tone: 'amber',
                    onSelect: () => triggerRangeOp('add_highlight'),
                  },
                  { type: 'separator', id: 'sep-wave-1' },
                  {
                    type: 'action',
                    id: 'wave-mute-lane',
                    label: `静音${cursorTrack?.name ?? '此'}轨`,
                    icon: VolumeX,
                    shortcut: '⌫',
                    onSelect: () => triggerRangeOp('mute_lane', cursorTrack?.id),
                  },
                ];
                if (speakerTracks.length > 1 && cursorTrack) {
                  items.push({
                    type: 'action',
                    id: 'wave-mute-other-lanes',
                    label: `静音其他音轨选区（保留${cursorTrack.name}）`,
                    icon: VolumeX,
                    shortcut: '⌘⌫',
                    onSelect: () => triggerRangeOp('mute_other_lanes', cursorTrack.id),
                  });
                }
                items.push(
                  {
                    type: 'action',
                    id: 'wave-ripple-all',
                    label: '全轨切除吸附 (剪辑)',
                    icon: Scissors,
                    shortcut: '⌘⇧⌫',
                    tone: 'danger',
                    onSelect: () => triggerRangeOp('ripple_all'),
                  },
                  {
                    type: 'action',
                    id: 'wave-bleep',
                    label: '替换「哔」消音',
                    icon: ShieldAlert,
                    shortcut: 'B',
                    tone: 'danger',
                    onSelect: () => triggerRangeOp('bleep_range'),
                  },
                  {
                    type: 'action',
                    id: 'wave-ducking',
                    label: isRangeAllFullVolume ? '恢复主发言避让' : '切换原声 (取消避让)',
                    icon: Volume2,
                    tone: 'emerald',
                    onSelect: () => triggerRangeOp('cancel_ducking'),
                  },
                  { type: 'separator', id: 'sep-wave-2' },
                );
                if (onInsertSilenceAtPlayhead) {
                  items.push({
                    type: 'action',
                    id: 'wave-insert-silence-range',
                    label: '在选区起点插入 1s 静音',
                    icon: Clock,
                    onSelect: () => {
                      onSeekToSec(effectiveStartSec);
                      onInsertSilenceAtPlayhead(1);
                    },
                  });
                }
                items.push({
                  type: 'action',
                  id: 'wave-clear-range',
                  label: '取消选区',
                  shortcut: 'Esc',
                  onSelect: () => {
                    setSelStartRatio(null);
                    setSelEndRatio(null);
                  },
                });
                openContextMenuFromEvent(e, items);
                return;
              }

              // 无选区时间轴空白处右键菜单
              const autoListenEnabled = state.cutPrerollEnabled ?? true;
              const blankItems: ContextMenuItem[] = [
                {
                  type: 'header',
                  id: 'hdr-wave-blank',
                  label: '时间轴',
                  meta: formatMmSs(clickedSec),
                },
                {
                  type: 'action',
                  id: 'blank-play-here',
                  label: '从此处播放审听',
                  icon: Play,
                  tone: 'emerald',
                  onSelect: () => {
                    onSeekToSec(clickedSec);
                    if (!isPlaying) onTogglePlay();
                  },
                },
                {
                  type: 'action',
                  id: 'blank-seek-here',
                  label: '移动播放头至此',
                  icon: Clock,
                  onSelect: () => onSeekToSec(clickedSec),
                },
                { type: 'separator', id: 'sep-blank-1' },
              ];
              if (onInsertSilenceAtPlayhead) {
                blankItems.push({
                  type: 'action',
                  id: 'blank-insert-silence',
                  label: '在此处插入 1s 静音',
                  icon: Plus,
                  onSelect: () => {
                    onSeekToSec(clickedSec);
                    onInsertSilenceAtPlayhead(1);
                  },
                });
              }
              if (onUndo) {
                blankItems.push({
                  type: 'action',
                  id: 'blank-undo',
                  label: '撤销上一步编辑',
                  icon: Undo2,
                  shortcut: '⌘Z',
                  disabled: !canUndo,
                  onSelect: onUndo,
                });
              }
              blankItems.push({ type: 'separator', id: 'sep-blank-2' });
              if (onSetWaveformSelectionMode) {
                blankItems.push({
                  type: 'action',
                  id: 'blank-toggle-snap',
                  label: selectionMode === 'snap' ? '吸附模式（点击切为自由）' : '自由模式（点击切为吸附）',
                  icon: Magnet,
                  shortcut: 'N',
                  checked: selectionMode === 'snap',
                  onSelect: () =>
                    onSetWaveformSelectionMode(selectionMode === 'snap' ? 'free' : 'snap'),
                });
              }
              if (onToggleCutPrerollEnabled) {
                blankItems.push({
                  type: 'action',
                  id: 'blank-toggle-preroll',
                  label: '剪辑自动回听',
                  icon: RotateCcw,
                  shortcut: 'R',
                  checked: autoListenEnabled,
                  onSelect: onToggleCutPrerollEnabled,
                });
              }
              blankItems.push({
                type: 'submenu',
                id: 'blank-zoom-menu',
                label: '视图缩放',
                icon: ZoomIn,
                items: [
                  {
                    type: 'action',
                    id: 'zoom-in',
                    label: '放大波形',
                    icon: ZoomIn,
                    shortcut: '+',
                    onSelect: () => applyZoomAtAnchor(zoom * 1.5, ratio),
                  },
                  {
                    type: 'action',
                    id: 'zoom-out',
                    label: '缩小波形',
                    icon: ZoomOut,
                    shortcut: '-',
                    disabled: zoom <= 1.01,
                    onSelect: () => applyZoomAtAnchor(Math.max(1, zoom / 1.5), ratio),
                  },
                  {
                    type: 'action',
                    id: 'zoom-reset',
                    label: '重置全景 (1x)',
                    icon: Maximize2,
                    disabled: zoom <= 1.01,
                    onSelect: () => applyZoomAtAnchor(1),
                  },
                ],
              });
              openContextMenuFromEvent(e, blankItems);
            }}
            onDoubleClick={(e) => {
              const { ratio } = extractCanvasPos(e.clientX, e.clientY);
              const clickedSec = ratio * totalSec;
              const hitOverlap = timeline.overlapRegions?.find(
                (ov) => clickedSec >= ov.editedStartSec - 0.02 && clickedSec <= ov.editedEndSec + 0.02
              );
              if (hitOverlap) {
                const r1 = Math.max(0, hitOverlap.editedStartSec / totalSec);
                const r2 = Math.min(1, hitOverlap.editedEndSec / totalSec);
                rawSelRangeRef.current = null;
                setSelStartRatio(r1);
                setSelEndRatio(r2);
                onSeekToSec(hitOverlap.editedStartSec);
              }
            }}
            className={`block w-full h-full touch-none ${
              playheadDragging
                ? 'cursor-ew-resize'
                : outroTrimDragging
                ? 'cursor-col-resize'
                : 'cursor-crosshair'
            }`}
          />
        </div>
      </div>

      {/* 底部控制栏：按住划听、拖动比例（含 200x / 1000x）、剪辑时长与进度 */}
      <div className="mt-1.5 pt-1.5 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setHoverScrubEnabled((prev) => {
                const next = !prev;
                if (!next) stopHoverScrub();
                onNotify?.(
                  next
                    ? '🎧 已开启时间轴划听：按住 ⌘ Cmd 并在时间轴或进度条移动鼠标，即可按速度播放对应音频'
                    : '🔇 已关闭时间轴 ⌘ 划听'
                );
                return next;
              });
            }}
            title={
              canHoverScrubAtZoom
                ? '开启后，按住 ⌘ (Cmd) 并在底部进度条或波形时间轴上移动鼠标，将实时跟随鼠标位置与速度播放对应音频（松开 ⌘ 或停下自动暂停）'
                : `需放大至 ${HOVER_SCRUB_MIN_ZOOM}x 以上方可使用按住 ⌘ 划听（当前 ${Math.round(zoom)}x）`
            }
            className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
              hoverScrubEnabled && canHoverScrubAtZoom
                ? cmdKeyHeld
                  ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200 shadow-sm'
                  : 'bg-cyan-500/15 border-cyan-500/45 text-cyan-300 hover:bg-cyan-500/25'
                : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Volume2 className="w-3 h-3" />
            <span ref={hoverScrubBtnLabelRef}>
              {!hoverScrubEnabled
                ? '划听已关'
                : !canHoverScrubAtZoom
                  ? `⌘ 划听 (≥${HOVER_SCRUB_MIN_ZOOM}x)`
                  : cmdKeyHeld
                    ? '⌘ 划听就绪'
                    : '按住 ⌘ 划听'}
            </span>
          </button>
          {(() => {
            const pendingOverlaps = (timeline.overlapRegions ?? []).filter(
              (ov) => ov.decisionStatus === 'pending_decision'
            );
            if (pendingOverlaps.length === 0) return null;
            return (
              <button
                type="button"
                onClick={() => {
                  const idx = overlapJumpIdx % pendingOverlaps.length;
                  const target = pendingOverlaps[idx];
                  setOverlapJumpIdx((idx + 1) % pendingOverlaps.length);
                  const bodyTargetSec = Math.max(0, target.editedStartSec - bodyOffsetSec);
                  onSeekToSec(bodyTargetSec);
                  onNotify?.(
                    `⚡ 已定位第 ${idx + 1}/${pendingOverlaps.length} 处不同发言重叠（${target.primarySpeakerName} + ${target.secondarySpeakerName}），请决策保留双人或静音副轨`
                  );
                }}
                title="循环跳转到下一处「不同发言 · 待决策」的双人重叠区"
                className="px-2 py-0.5 rounded-md border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-medium text-amber-200 inline-flex items-center gap-1 cursor-pointer transition"
              >
                <Zap className="w-3 h-3 text-amber-400" />
                <span>重叠待决策 ({pendingOverlaps.length})</span>
              </button>
            );
          })()}
        </div>

        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-zinc-950/90 border border-zinc-800 text-zinc-400">
          <button
            onClick={() => applyZoomAtAnchor(1)}
            disabled={zoom <= 1.01}
            title="还原全片 1x 总览 (快捷键: \)"
            className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-900 hover:bg-zinc-800 text-zinc-300 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            全览
          </button>
          <button
            onClick={() => adjustZoomStep(1 / 1.5)}
            disabled={zoom <= 1}
            className="p-0.5 hover:text-zinc-100 disabled:opacity-35 cursor-pointer disabled:cursor-default"
            title="缩小波形时间轴 (快捷键: - 或 ⌘+滚轮向下)"
          >
            <Minus className="w-3 h-3" />
          </button>
          <input
            type="range"
            min={0}
            max={1000}
            step={1}
            value={zoomToSliderVal(zoom, maxZoom)}
            onChange={(e) => applyZoomAtAnchor(sliderValToZoom(Number(e.target.value), maxZoom))}
            onKeyDown={(e) => {
              if (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
                onTogglePlay();
              }
            }}
            title={`对数无级波形缩放（最高 ${maxZoom}x，最小视窗 ${MIN_VISIBLE_SEC}s）`}
            className="w-28 accent-blue-500 cursor-pointer"
          />
          <button
            onClick={() => adjustZoomStep(1.5)}
            disabled={zoom >= maxZoom}
            className="p-0.5 hover:text-zinc-100 disabled:opacity-35 cursor-pointer disabled:cursor-default"
            title="放大波形时间轴 (快捷键: +/= 或 ⌘+滚轮向上)"
          >
            <Plus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => applyZoomAtAnchor(Math.min(maxZoom, 200))}
            disabled={!hasLoadedTimeline}
            title="一键切换至 200x 缩放比例"
            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold cursor-pointer disabled:opacity-35 disabled:cursor-default transition ${
              zoom >= 180 && zoom < 600
                ? 'bg-sky-500/25 border-sky-400/60 text-sky-200'
                : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
            }`}
          >
            200x
          </button>
          <button
            type="button"
            onClick={() => applyZoomAtAnchor(Math.min(maxZoom, 1000))}
            disabled={!hasLoadedTimeline}
            title="一键切换至 1000x 精细缩放比例"
            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold cursor-pointer disabled:opacity-35 disabled:cursor-default transition ${
              zoom >= 600
                ? 'bg-blue-500/25 border-blue-400/60 text-blue-200'
                : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
            }`}
          >
            1000x
          </button>
          <span
            title={`当前放大倍数 ${zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}x · 当前可见时间窗 ${visibleWindowSec.toFixed(2)}s`}
            className="font-mono tabular-nums text-[11px] text-zinc-200 min-w-[78px] text-right"
          >
            {zoom < 10 ? `${zoom.toFixed(1)}x` : `${Math.round(zoom)}x`}
            <span className="text-zinc-500 ml-1">
              ({visibleWindowSec < 10 ? `${visibleWindowSec.toFixed(1)}s` : visibleWindowSec < 60 ? `${Math.round(visibleWindowSec)}s` : formatMmSs(visibleWindowSec)})
            </span>
          </span>
        </div>

        <div
          className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-zinc-950/90 border border-zinc-800 text-[10.5px] font-mono tabular-nums text-zinc-300"
          title={`累计剪辑/监听时长 ${formatListeningDuration(heatmapStats.totalListeningSec)} · 热力图审听进度 ${heatmapStats.coveragePercent}%（${heatmapStats.visitedBuckets}/${heatmapStats.buckets.length} 区间）`}
        >
          <Clock className="w-3 h-3 text-amber-300 shrink-0" />
          <span>剪辑 {formatListeningDuration(heatmapStats.totalListeningSec)}</span>
          <span className="text-zinc-600">·</span>
          <span className="text-amber-300 font-semibold">
            进度 {heatmapStats.coveragePercent}%
          </span>
        </div>
      </div>

      {/* 点击波形上的校对建议徽章弹出的单条处理卡片 */}
      {activeProofreadPopover && (
        <div
          className="fixed z-50 w-72 rounded-xl border border-zinc-700 bg-zinc-900/98 shadow-2xl p-3 text-xs space-y-2 backdrop-blur-md"
          style={{
            left: Math.min(window.innerWidth - 300, Math.max(12, activeProofreadPopover.x - 120)),
            top: Math.max(12, activeProofreadPopover.y - 160),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const ann = activeProofreadPopover.annotation;
            const kindText =
              ann.kind === 'suggest_delete'
                ? '建议删除（淡红蒙版 · 未剪辑）'
                : ann.kind === 'suggest_highlight'
                  ? '待确认金句建议'
                  : '文稿标色 / 划线重点';
            return (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                      ann.kind === 'suggest_delete'
                        ? 'bg-rose-500/20 text-rose-200 border border-dashed border-rose-400/60'
                        : ann.kind === 'suggest_highlight'
                          ? 'bg-amber-500/20 text-amber-200 border border-dashed border-amber-400/60'
                          : 'bg-sky-500/20 text-sky-200 border border-dashed border-sky-400/60'
                    }`}
                  >
                    {kindText}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveProofreadPopover(null)}
                    className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                  <span
                    className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                    style={{ backgroundColor: ann.authorColor }}
                  >
                    {ann.authorName.slice(0, 1)}
                  </span>
                  <span>提出人：{ann.authorName}</span>
                  <span className="ml-auto font-mono text-zinc-500">
                    {formatMmSs(ann.sourceStartMs / 1000)}
                  </span>
                </div>
                <div className="p-2 rounded bg-zinc-950/80 border-l-2 border-rose-400/70 text-zinc-200 line-clamp-3 leading-snug">
                  “{ann.quoteText}”
                </div>
                {ann.note && <div className="text-[11px] text-zinc-400">{ann.note}</div>}
                <div className="flex items-center justify-end gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const pz = timelineZones.proofreadZones.find(
                        (item) => item.annotation.id === ann.id
                      );
                      if (pz) onSeekToSec(pz.editedStartSec);
                      setActiveProofreadPopover(null);
                    }}
                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    定位
                  </button>
                  {onDismissProofreadAnnotation && (
                    <button
                      type="button"
                      onClick={() => {
                        onDismissProofreadAnnotation(ann.id);
                        setActiveProofreadPopover(null);
                      }}
                      className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      忽略
                    </button>
                  )}
                  {ann.kind === 'suggest_delete' && onConfirmProofreadDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        onConfirmProofreadDelete(ann);
                        setActiveProofreadPopover(null);
                      }}
                      className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                    >
                      确认剪除
                    </button>
                  )}
                  {ann.kind === 'suggest_highlight' && onConfirmProofreadHighlight && (
                    <button
                      type="button"
                      onClick={() => {
                        onConfirmProofreadHighlight(ann);
                        setActiveProofreadPopover(null);
                      }}
                      className="px-2.5 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
                    >
                      确认加入金句
                    </button>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* 工具栏「校对建议」清单浮层 */}
      {proofreadListOpen && (
        <div
          className="fixed right-6 bottom-24 z-50 w-80 max-h-[60vh] flex flex-col rounded-xl border border-zinc-700 bg-zinc-900/98 shadow-2xl text-xs backdrop-blur-md"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between">
            <span className="font-bold text-zinc-100">
              文稿校对建议 ({timelineZones.proofreadZones.length})
            </span>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showProofreadSuggestions}
                  onChange={(e) => setShowProofreadSuggestions(e.target.checked)}
                />
                <span>波形蒙版</span>
              </label>
              <button
                type="button"
                onClick={() => setProofreadListOpen(false)}
                className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
              >
                ×
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {timelineZones.proofreadZones.length === 0 ? (
              <div className="py-6 text-center text-zinc-500 text-[11px]">
                暂无待确认的文稿校对建议
              </div>
            ) : (
              timelineZones.proofreadZones.map((pz) => {
                const ann = pz.annotation;
                return (
                  <div
                    key={ann.id}
                    className={`p-2 rounded-lg border space-y-1.5 ${
                      ann.kind === 'suggest_delete'
                        ? 'border-dashed border-rose-400/50 bg-rose-500/8'
                        : ann.kind === 'suggest_highlight'
                          ? 'border-dashed border-amber-400/50 bg-amber-500/8'
                          : 'border-dashed border-sky-400/40 bg-sky-500/8'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="font-semibold text-zinc-200">
                        {ann.kind === 'suggest_delete'
                          ? '建议删除'
                          : ann.kind === 'suggest_highlight'
                            ? '待确认金句'
                            : '标色重点'}
                        {' · '}
                        {ann.authorName}
                      </span>
                      <span className="font-mono text-zinc-400">
                        {formatMmSs(pz.editedStartSec)}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-300 line-clamp-2">“{ann.quoteText}”</div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSeekToSec(pz.editedStartSec)}
                        className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[10px] cursor-pointer"
                      >
                        定位
                      </button>
                      {onDismissProofreadAnnotation && (
                        <button
                          type="button"
                          onClick={() => onDismissProofreadAnnotation(ann.id)}
                          className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 text-[10px] cursor-pointer"
                        >
                          忽略
                        </button>
                      )}
                      {ann.kind === 'suggest_delete' && onConfirmProofreadDelete && (
                        <button
                          type="button"
                          onClick={() => onConfirmProofreadDelete(ann)}
                          className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                        >
                          确认剪除
                        </button>
                      )}
                      {ann.kind === 'suggest_highlight' && onConfirmProofreadHighlight && (
                        <button
                          type="button"
                          onClick={() => onConfirmProofreadHighlight(ann)}
                          className="px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-500 text-white text-[10px] font-semibold cursor-pointer"
                        >
                          采纳金句
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </OuterTag>
  );
});
