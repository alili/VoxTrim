import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  Focus,
  PanelBottom,
  PanelTop,
  Rows3,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DocumentProofreadAnnotation,
  HighlightClip,
  WaveformSelectionMode,
} from '../types/podcast';
import { CutPointItem } from '../engine/cutAnalysisEngine';
import {
  BleepTokenRun,
  classifyCutMarkerVisual,
  computeCutSplicePreview,
  computePageVisualCenterInContainer,
  computeTokenRunPosition,
  DECK_FONT_SIZE_STEP_PX,
  DeckFlowMode,
  DeckMarkerVisibilityPrefs,
  DEFAULT_DECK_FONT_SIZE_PX,
  DEFAULT_DECK_MARKER_VISIBILITY_PREFS,
  EditingRadarKind,
  findHoverTokenSnapshot,
  HoverTokenSnapshot,
  MAX_DECK_FONT_SIZE_PX,
  MIN_DECK_FONT_SIZE_PX,
  RADAR_LONG_SILENCE_SEC,
  resolveDeckTypography,
  TokenRunPosition,
  TurnHudEnrichment,
} from '../engine/editingHudEngine';
import { getPlayheadSec, subscribePlayhead } from '../engine/playheadStore';
import {
  formatMmSs,
  MappedTokenTimeline,
  OverlapTimelineRegion,
} from '../engine/timelineEngine';

export interface HudSpeakerDeckTurn {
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

export interface HudDeckOverlapFallback {
  speakerId: string;
  speakerName: string;
  text?: string;
  sourceStartMs: number;
  sourceEndMs: number;
}

export interface HudDeckTokenProofreadMeta {
  kind: DocumentProofreadAnnotation['kind'];
  markColor: DocumentProofreadAnnotation['markColor'];
  markStyle: DocumentProofreadAnnotation['markStyle'];
  authorName: string;
  note?: string;
}

export interface HudDeckTurnCallbacks {
  registerTurnRef: (turnKey: string, el: HTMLDivElement | null) => void;
  onHoverTurn: (idx: number | null) => void;
  onSeekTurn: (turn: HudSpeakerDeckTurn) => void;
  onFocusTurnWaveform: (turn: HudSpeakerDeckTurn) => void;
  onTokenMouseDown: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: HudSpeakerDeckTurn,
    flatIndex: number,
    editedStartSec: number
  ) => void;
  onTokenMouseEnter: (flatIndex: number) => void;
  onTokenClick: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: HudSpeakerDeckTurn,
    tokenId: string,
    flatIndex: number,
    editedStartSec: number
  ) => void;
  onTokenBleepClick: (
    e: React.MouseEvent<HTMLSpanElement>,
    turn: HudSpeakerDeckTurn,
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
  onToggleOverlapMute: (blockId: string, fallbackOv: HudDeckOverlapFallback) => void;
  onToggleOverlapKeepFull: (blockId: string, fallbackOv: HudDeckOverlapFallback) => void;
  onSelectOverlapRange: (startSec: number, endSec: number) => void;
  onCutOverlapRange: (startSec: number, endSec: number) => void;
}

const RADAR_BADGE_META: Record<
  EditingRadarKind,
  { label: string; activeCls: string; idleCls: string }
> = {
  repetition: {
    label: '重复',
    activeCls: 'bg-fuchsia-500/25 border-fuchsia-400/70 text-fuchsia-200',
    idleCls: 'bg-zinc-900/90 border-zinc-700/80 text-fuchsia-300/90 hover:border-fuchsia-500/50',
  },
  filler: {
    label: '口癖',
    activeCls: 'bg-amber-500/25 border-amber-400/70 text-amber-200',
    idleCls: 'bg-zinc-900/90 border-zinc-700/80 text-amber-300/90 hover:border-amber-500/50',
  },
  long_silence: {
    label: '长气口',
    activeCls: 'bg-sky-500/25 border-sky-400/70 text-sky-200',
    idleCls: 'bg-zinc-900/90 border-zinc-700/80 text-sky-300/90 hover:border-sky-500/50',
  },
  overlap_pending: {
    label: '重叠待决',
    activeCls: 'bg-orange-500/25 border-orange-400/70 text-orange-200',
    idleCls: 'bg-zinc-900/90 border-zinc-700/80 text-orange-300/90 hover:border-orange-500/50',
  },
  proofread: {
    label: '校对',
    activeCls: 'bg-rose-500/25 border-rose-400/70 text-rose-200',
    idleCls: 'bg-zinc-900/90 border-zinc-700/80 text-rose-300/90 hover:border-rose-500/50',
  },
};

const RADAR_ORDER: EditingRadarKind[] = [
  'repetition',
  'overlap_pending',
  'long_silence',
  'filler',
  'proofread',
];

const FocusProgressBar: React.FC<{
  editedStartSec: number;
  editedEndSec: number;
  bodyOffsetSec: number;
}> = React.memo(({ editedStartSec, editedEndSec, bodyOffsetSec }) => {
  const divRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let lastScaled = -1;
    const update = () => {
      if (!divRef.current) return;
      const effSec = Math.max(0, getPlayheadSec() - bodyOffsetSec);
      const span = Math.max(0.05, editedEndSec - editedStartSec);
      const ratio = Math.min(1, Math.max(0, (effSec - editedStartSec) / span));
      const quantized = Math.round(ratio * 2000);
      if (quantized !== lastScaled) {
        lastScaled = quantized;
        divRef.current.style.transform = `scaleX(${ratio})`;
      }
    };
    update();
    return subscribePlayhead(update);
  }, [editedStartSec, editedEndSec, bodyOffsetSec]);

  return (
    <div
      ref={divRef}
      className="pointer-events-none absolute top-0 left-0 w-full origin-left will-change-transform h-[2.5px] bg-gradient-to-r from-emerald-400 via-sky-400 to-blue-400"
      style={{ transform: 'scaleX(0)' }}
    />
  );
});

const CutMarkerButton: React.FC<{
  cut: CutPointItem;
  onInspectCutPoint?: (cut: CutPointItem, anchorPos?: { x: number; y: number }) => void;
}> = React.memo(({ cut, onInspectCutPoint }) => {
  const { tier, durationLabel } = classifyCutMarkerVisual(cut);
  const tip = `已剪除 ${cut.removedDurationSec.toFixed(2)}s（${cut.removedText || cut.categoryLabel}）· 点击查看详情/撤销`;
  const openPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    onInspectCutPoint?.(cut, { x: rect.left + rect.width / 2, y: rect.bottom });
  };
  const tierCls =
    tier === 'subtle'
      ? 'px-0.5 bg-zinc-800/85 hover:bg-zinc-700/90 border-zinc-600/55 hover:border-cyan-400/60 text-zinc-400 hover:text-cyan-200'
      : tier === 'major'
        ? 'px-1 gap-0.5 bg-rose-500/18 hover:bg-rose-500/35 border-rose-400/50 text-rose-200'
        : 'px-1 bg-rose-500/15 hover:bg-rose-500/35 border-rose-400/40 text-rose-300';
  return (
    <button
      type="button"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={openPopover}
      onContextMenu={openPopover}
      title={tip}
      className={`inline-flex items-center justify-center mx-0.5 py-0 rounded border text-[0.65em] font-mono leading-tight align-middle cursor-pointer transition-colors select-none ${tierCls}`}
    >
      <Scissors className="w-[0.85em] h-[0.85em]" />
      {durationLabel && <span>{durationLabel}</span>}
    </button>
  );
});

const HighlightMarkerBadge: React.FC<{
  highlight: HighlightClip;
  editedStartSec: number;
  editedEndSec: number;
  speakerName: string;
  speakerColor: string;
  onInspectHighlight?: (
    highlight: HighlightClip,
    editedStartSec: number,
    editedEndSec: number,
    speakerName: string,
    speakerColor: string,
    anchorPos?: { x: number; y: number }
  ) => void;
}> = React.memo(
  ({ highlight, editedStartSec, editedEndSec, speakerName, speakerColor, onInspectHighlight }) => {
    const openPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      onInspectHighlight?.(
        highlight,
        editedStartSec,
        editedEndSec,
        speakerName,
        speakerColor,
        { x: rect.left + rect.width / 2, y: rect.bottom }
      );
    };
    return (
      <button
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={openPopover}
        onContextMenu={openPopover}
        title="片头金句 · 点击查看详情或取消"
        className="inline-flex items-center justify-center mr-0.5 px-0.5 py-0 rounded bg-amber-400/20 hover:bg-amber-400/40 border border-amber-400/55 text-amber-300 text-[0.65em] leading-tight align-middle cursor-pointer transition-colors select-none"
      >
        <Sparkles className="w-[0.88em] h-[0.88em]" />
      </button>
    );
  }
);

const BleepMarkerBadge: React.FC<{
  run: BleepTokenRun;
  onInspectBleepRun?: (run: BleepTokenRun, anchorPos?: { x: number; y: number }) => void;
}> = React.memo(({ run, onInspectBleepRun }) => {
  const openPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    onInspectBleepRun?.(run, { x: rect.left + rect.width / 2, y: rect.bottom });
  };
  return (
    <button
      type="button"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={openPopover}
      onContextMenu={openPopover}
      title={`已施加哔声消音 ${run.durationSec.toFixed(2)}s · 点击查看或取消哔声`}
      className="inline-flex items-center justify-center mr-0.5 px-0.5 py-0 rounded bg-red-500/22 hover:bg-red-500/40 border border-red-400/55 text-red-300 text-[0.65em] leading-tight align-middle cursor-pointer transition-colors select-none"
    >
      <VolumeX className="w-[0.88em] h-[0.88em]" />
    </button>
  );
});

export const TurnHeaderMarkerChips: React.FC<{
  enrichment?: TurnHudEnrichment;
  compact?: boolean;
}> = React.memo(({ enrichment, compact = false }) => {
  if (!enrichment) return null;
  const { highlightCount, bleepRunCount, cutCount } = enrichment;
  if (highlightCount === 0 && bleepRunCount === 0 && cutCount === 0) return null;
  return (
    <div className="inline-flex items-center gap-1 shrink-0 select-none">
      {highlightCount > 0 && (
        <span
          title={`本段包含 ${highlightCount} 处片头金句`}
          className="inline-flex items-center gap-0.5 px-1 py-0 rounded bg-amber-400/15 border border-amber-400/40 text-amber-300 text-[10px] font-mono leading-tight"
        >
          <Sparkles className="w-2.5 h-2.5" />
          {!compact && <span>{highlightCount}</span>}
        </span>
      )}
      {bleepRunCount > 0 && (
        <span
          title={`本段包含 ${bleepRunCount} 处哔声消音`}
          className="inline-flex items-center gap-0.5 px-1 py-0 rounded bg-red-500/15 border border-red-400/40 text-red-300 text-[10px] font-mono leading-tight"
        >
          <VolumeX className="w-2.5 h-2.5" />
          {!compact && <span>{bleepRunCount}</span>}
        </span>
      )}
      {cutCount > 0 && (
        <span
          title={`本段包含 ${cutCount} 处剪辑切点`}
          className="inline-flex items-center gap-0.5 px-1 py-0 rounded bg-rose-500/12 border border-rose-400/30 text-rose-300/90 text-[10px] font-mono leading-tight"
        >
          <Scissors className="w-2.5 h-2.5" />
          {!compact && <span>{cutCount}</span>}
        </span>
      )}
    </div>
  );
});

export const TurnOverlapRibbon: React.FC<{
  overlaps: OverlapTimelineRegion[];
  canToggleMute: boolean;
  canToggleKeepFull: boolean;
  callbacks: HudDeckTurnCallbacks;
  compact?: boolean;
}> = React.memo(
  ({ overlaps, canToggleMute, canToggleKeepFull, callbacks, compact = false }) => {
    if (overlaps.length === 0) return null;

    // 优先展示待决策重叠，否则展示第一条重叠
    const primaryOv =
      overlaps.find((o) => o.decisionStatus === 'pending_decision') ?? overlaps[0];
    const isPending = primaryOv.decisionStatus === 'pending_decision';
    const isMuted = primaryOv.muted || primaryOv.decisionStatus === 'muted_secondary';
    const isKeptFull =
      primaryOv.keepFullVolume || primaryOv.decisionStatus === 'kept_both';

    const fallbackOv: HudDeckOverlapFallback = {
      speakerId: primaryOv.secondarySpeakerId,
      speakerName: primaryOv.secondarySpeakerName,
      text: primaryOv.text,
      sourceStartMs: primaryOv.sourceStartMs,
      sourceEndMs: primaryOv.sourceEndMs,
    };

    return (
      <div
        onClick={(e) => {
          e.stopPropagation();
          callbacks.onSelectOverlapRange(primaryOv.editedStartSec, primaryOv.editedEndSec);
        }}
        title={`点击聚焦波形重叠区间（${formatMmSs(primaryOv.editedStartSec)}–${formatMmSs(primaryOv.editedEndSec)}）`}
        className={`flex items-center justify-between gap-1.5 rounded-md border px-2 py-0.5 text-[11px] cursor-pointer transition-colors select-none ${
          isPending
            ? 'bg-orange-500/15 border-orange-400/50 text-orange-200 hover:bg-orange-500/25'
            : isMuted
              ? 'bg-zinc-900/75 border-zinc-700/70 text-zinc-400 hover:bg-zinc-800/80'
              : 'bg-sky-500/10 border-sky-500/30 text-sky-200 hover:bg-sky-500/20'
        } ${compact ? 'mb-1' : 'mb-1.5'}`}
      >
        <div className="flex items-center gap-1.5 min-w-0 truncate">
          <span
            className={`px-1 py-0 rounded text-[10px] font-semibold shrink-0 ${
              isPending
                ? 'bg-orange-500/30 text-orange-100'
                : isMuted
                  ? 'bg-zinc-800 text-zinc-400'
                  : 'bg-sky-500/20 text-sky-200'
            }`}
          >
            {isPending ? '重叠待决' : isMuted ? '副轨已静音' : isKeptFull ? '保留双人' : '叠音'}
          </span>
          <span className="font-medium shrink-0">{primaryOv.secondarySpeakerName}</span>
          {primaryOv.text && (
            <span className="text-zinc-300/90 truncate">「{primaryOv.text}」</span>
          )}
          {overlaps.length > 1 && (
            <span className="text-[10px] text-zinc-400 shrink-0">+{overlaps.length - 1}</span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {canToggleMute && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                callbacks.onToggleOverlapMute(primaryOv.blockId, fallbackOv);
              }}
              title={isMuted ? '恢复副轨声音' : '静音副轨（保留主讲）'}
              className={`px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-0.5 cursor-pointer transition-colors ${
                isMuted
                  ? 'bg-zinc-700 text-zinc-200'
                  : 'bg-zinc-950/80 hover:bg-rose-500/30 text-zinc-300 hover:text-rose-200 border border-zinc-700/70'
              }`}
            >
              <VolumeX className="w-2.5 h-2.5" />
              {!compact && <span>{isMuted ? '已静音' : '静音副轨'}</span>}
            </button>
          )}
          {canToggleKeepFull && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                callbacks.onToggleOverlapKeepFull(primaryOv.blockId, fallbackOv);
              }}
              title="保留双人原声（取消避让）"
              className={`px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-0.5 cursor-pointer transition-colors ${
                isKeptFull
                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50'
                  : 'bg-zinc-950/80 hover:bg-emerald-500/25 text-zinc-300 hover:text-emerald-200 border border-zinc-700/70'
              }`}
            >
              <Volume2 className="w-2.5 h-2.5" />
              {!compact && <span>保留双人</span>}
            </button>
          )}
        </div>
      </div>
    );
  }
);

const RUN_ROUNDED_CLS: Record<TokenRunPosition, string> = {
  none: '',
  single: 'rounded-[4px]',
  start: 'rounded-l-[4px] rounded-r-none',
  middle: 'rounded-none',
  end: 'rounded-r-[4px] rounded-l-none',
};

export const DeckTokenStreamRenderer: React.FC<{
  turn: HudSpeakerDeckTurn;
  enrichment?: TurnHudEnrichment;
  selectedTokenIdsInTurn: Set<string>;
  proofreadMapInTurn: Map<string, HudDeckTokenProofreadMeta>;
  repeatedTokenIds: ReadonlySet<string>;
  waveRangeStartSec: number | null;
  waveRangeEndSec: number | null;
  editingTokenIdInTurn: string | null;
  draftHintTextInTurn: string;
  saveHintToGlossaryInTurn: boolean;
  canEditHint: boolean;
  markerPrefs?: DeckMarkerVisibilityPrefs;
  callbacks: HudDeckTurnCallbacks;
  onInspectCutPoint?: (cut: CutPointItem, anchorPos?: { x: number; y: number }) => void;
  onInspectBleepRun?: (run: BleepTokenRun, anchorPos?: { x: number; y: number }) => void;
  onInspectHighlight?: (
    highlight: HighlightClip,
    editedStartSec: number,
    editedEndSec: number,
    speakerName: string,
    speakerColor: string,
    anchorPos?: { x: number; y: number }
  ) => void;
}> = ({
  turn,
  enrichment,
  selectedTokenIdsInTurn,
  proofreadMapInTurn,
  repeatedTokenIds,
  waveRangeStartSec,
  waveRangeEndSec,
  editingTokenIdInTurn,
  draftHintTextInTurn,
  saveHintToGlossaryInTurn,
  canEditHint,
  markerPrefs = DEFAULT_DECK_MARKER_VISIBILITY_PREFS,
  callbacks,
  onInspectCutPoint,
  onInspectBleepRun,
  onInspectHighlight,
}) => {
  const showCuts = markerPrefs.showCuts;
  const showSilences = markerPrefs.showSilences;
  const showAssistHints = markerPrefs.showAssistHints;
  let prevEndedAsciiAlnum = false;

  const isVisibleTokenAt = (idx: number): boolean => {
    const t = turn.tokens[idx]?.mapped.token;
    if (!t) return false;
    return t.type !== 'silence' || (showSilences && t.durationSec >= 0.6);
  };

  const findAdjWordIndex = (idx: number, step: -1 | 1): number => {
    let j = idx + step;
    while (j >= 0 && j < turn.tokens.length) {
      const m = turn.tokens[j].mapped;
      if (m.token.type !== 'silence') {
        return j;
      }
      if (showSilences && m.token.durationSec >= 0.6) {
        return -1;
      }
      j += step;
    }
    return -1;
  };

  const checkWaveRange = (m: MappedTokenTimeline) =>
    waveRangeStartSec !== null &&
    waveRangeEndSec !== null &&
    m.editedEndSec > waveRangeStartSec + 0.01 &&
    m.editedStartSec < waveRangeEndSec - 0.01;

  const checkBleeped = (m: MappedTokenTimeline) =>
    Boolean(m.token.bleeped || enrichment?.bleepedTokenIds?.has(m.token.id));

  const checkHighlight = (m: MappedTokenTimeline) =>
    enrichment?.highlightTokenIds.has(m.token.id) ?? false;

  return (
    <>
      {showCuts &&
        enrichment?.leadingCuts.map((cut) => (
          <CutMarkerButton
            key={`lead_${cut.id}`}
            cut={cut}
            onInspectCutPoint={onInspectCutPoint}
          />
        ))}
      {turn.tokens.map(({ mapped: m, flatIndex }, tokIdx) => {
        const isSelected = selectedTokenIdsInTurn.has(m.token.id);
        const isWaveRangeToken = checkWaveRange(m);
        const isEditing = editingTokenIdInTurn === m.token.id;
        const cutsAfter = showCuts ? enrichment?.cutsAfterTokenId.get(m.token.id) : undefined;

        if (isEditing) {
          prevEndedAsciiAlnum = false;
          return (
            <React.Fragment key={m.token.id}>
              <span
                data-deck-token="1"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 bg-zinc-950 border border-blue-500 rounded px-1.5 py-0.5 mx-0.5 align-baseline"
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
                  className="w-32 bg-transparent text-zinc-100 text-[0.9em] focus:outline-none"
                />
                <label className="text-[11px] text-zinc-400 flex items-center gap-0.5">
                  <input
                    type="checkbox"
                    checked={saveHintToGlossaryInTurn}
                    onChange={(e) => callbacks.onToggleSaveToGlossary(e.target.checked)}
                  />
                  词库
                </label>
              </span>
              {cutsAfter?.map((cut) => (
                <CutMarkerButton
                  key={cut.id}
                  cut={cut}
                  onInspectCutPoint={onInspectCutPoint}
                />
              ))}
            </React.Fragment>
          );
        }

        if (m.token.type === 'silence') {
          prevEndedAsciiAlnum = false;
          if (!isVisibleTokenAt(tokIdx)) {
            return cutsAfter ? (
              <React.Fragment key={m.token.id}>
                {cutsAfter.map((cut) => (
                  <CutMarkerButton
                    key={cut.id}
                    cut={cut}
                    onInspectCutPoint={onInspectCutPoint}
                  />
                ))}
              </React.Fragment>
            ) : null;
          }

          const isLongSil = m.token.durationSec >= RADAR_LONG_SILENCE_SEC;
          const silCls = [
            'token-silence-pill border transition-colors',
            isWaveRangeToken
              ? 'bg-violet-500/80 border-violet-300 text-white'
              : isSelected
                ? 'bg-blue-500 border-sky-300 text-white'
                : isLongSil
                  ? 'bg-sky-500/15 border-sky-400/45 text-sky-300 hover:bg-sky-500/25'
                  : 'bg-zinc-800/75 border-zinc-600/50 text-zinc-400 hover:bg-zinc-700/80',
          ].join(' ');

          return (
            <React.Fragment key={m.token.id}>
              <span
                data-deck-token="1"
                data-silence-token="1"
                data-token-id={m.token.id}
                data-token-flat-idx={flatIndex}
                data-deck-selected={isSelected ? '1' : undefined}
                data-deck-waverange={isWaveRangeToken ? '1' : undefined}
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
                title={`停顿气口 ${m.token.durationSec.toFixed(2)}s · 单击定位 · 双击/右键缩短 · Delete 删除`}
                className={silCls}
              >
                ⎵ {m.token.durationSec.toFixed(1)}s
              </span>
              {cutsAfter?.map((cut) => (
                <CutMarkerButton
                  key={cut.id}
                  cut={cut}
                  onInspectCutPoint={onInspectCutPoint}
                />
              ))}
            </React.Fragment>
          );
        }

        const needsAsciiSpace =
          prevEndedAsciiAlnum && /^[A-Za-z0-9]/.test(m.token.text);
        prevEndedAsciiAlnum = /[A-Za-z0-9]$/.test(m.token.text);

        const isRepeated = showAssistHints && repeatedTokenIds.has(m.token.id);
        const isFiller = showAssistHints && m.token.fillerTag === 'pure';
        const isHighlight = checkHighlight(m);
        const isBleeped = checkBleeped(m);
        const hlClip = enrichment?.highlightByTokenId?.get(m.token.id);
        const bleepRun = enrichment?.bleepRunByTokenId?.get(m.token.id);

        const prevWordIdx = findAdjWordIndex(tokIdx, -1);
        const nextWordIdx = findAdjWordIndex(tokIdx, 1);
        const prevM = prevWordIdx >= 0 ? turn.tokens[prevWordIdx].mapped : null;
        const nextM = nextWordIdx >= 0 ? turn.tokens[nextWordIdx].mapped : null;

        const prevHlClip = prevM ? enrichment?.highlightByTokenId?.get(prevM.token.id) : undefined;
        const prevBleepRun = prevM ? enrichment?.bleepRunByTokenId?.get(prevM.token.id) : undefined;
        const isHighlightRunStart = Boolean(hlClip && prevHlClip?.id !== hlClip.id);
        const isBleepRunStart = Boolean(bleepRun && prevBleepRun?.id !== bleepRun.id);

        const runPos: TokenRunPosition = isWaveRangeToken
          ? computeTokenRunPosition(
              true,
              Boolean(prevM && checkWaveRange(prevM)),
              Boolean(nextM && checkWaveRange(nextM))
            )
          : isSelected
            ? computeTokenRunPosition(
                true,
                Boolean(prevM && selectedTokenIdsInTurn.has(prevM.token.id)),
                Boolean(nextM && selectedTokenIdsInTurn.has(nextM.token.id))
              )
            : isBleeped
              ? computeTokenRunPosition(
                  true,
                  Boolean(prevM && checkBleeped(prevM)),
                  Boolean(nextM && checkBleeped(nextM))
                )
              : isHighlight
                ? computeTokenRunPosition(
                    true,
                    Boolean(prevM && checkHighlight(prevM)),
                    Boolean(nextM && checkHighlight(nextM))
                  )
                : isRepeated
                  ? computeTokenRunPosition(
                      true,
                      Boolean(prevM && repeatedTokenIds.has(prevM.token.id)),
                      Boolean(nextM && repeatedTokenIds.has(nextM.token.id))
                    )
                  : 'none';

        const prMeta = proofreadMapInTurn.get(m.token.id);
        const prClass = prMeta
          ? prMeta.kind === 'suggest_delete'
            ? 'bg-rose-500/20 text-rose-100 line-through decoration-rose-400/90 decoration-dashed rounded-[3px]'
            : prMeta.kind === 'suggest_highlight'
              ? 'bg-amber-400/12 underline decoration-amber-400/80 decoration-dashed decoration-2 underline-offset-4 rounded-[3px]'
              : 'bg-sky-500/15 underline decoration-sky-400/80 underline-offset-4 rounded-[3px]'
          : '';

        const tokenCls = [
          'inline p-0 m-0 cursor-pointer select-none transition-colors duration-75',
          RUN_ROUNDED_CLS[runPos],
          isWaveRangeToken
            ? 'bg-violet-500/80 text-white shadow-[0_0_0_1.5px_rgba(196,181,253,0.85)]'
            : isSelected
              ? 'bg-blue-500 text-white shadow-[0_0_0_1.5px_rgba(125,211,252,0.85)]'
              : isBleeped
                ? 'bg-red-500/22 text-red-200 border-b-2 border-red-500/90 line-through decoration-red-400/95 hover:bg-red-500/32'
                : isHighlight
                  ? 'bg-amber-400/18 text-amber-100 border-b-2 border-amber-400/90 hover:bg-amber-400/30'
                  : prClass ||
                    (isRepeated
                      ? 'token-repeat-dashed text-fuchsia-100 hover:bg-fuchsia-500/22'
                      : isFiller
                        ? 'token-filler-pill text-zinc-200 hover:bg-orange-500/20'
                        : 'text-zinc-100 hover:bg-zinc-800/75'),
          m.token.trackMuted && !isBleeped ? 'opacity-45 line-through' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const tooltipParts: string[] = [];
        if (prMeta) {
          tooltipParts.push(
            `${
              prMeta.kind === 'suggest_delete'
                ? '待确认建议删除'
                : prMeta.kind === 'suggest_highlight'
                  ? '待确认建议金句'
                  : '校对标记'
            }（${prMeta.authorName}${prMeta.note ? `：${prMeta.note}` : ''}）`
          );
        }
        if (isBleeped) tooltipParts.push('已施加哔声消音（点击 🔇 徽章或右键可取消）');
        if (isRepeated) tooltipParts.push('连续重复/重说片段（建议试听切除）');
        if (isFiller) tooltipParts.push('口癖/垫词');
        if (isHighlight) tooltipParts.push('已选入片头金句（点击 ✨ 徽章可查看或取消）');
        tooltipParts.push(`单击跳至 ${formatMmSs(m.editedStartSec)} · 划词/Shift选字按 Delete · 双击改字`);

        return (
          <React.Fragment key={m.token.id}>
            {isHighlightRunStart && hlClip && (
              <HighlightMarkerBadge
                highlight={hlClip}
                editedStartSec={m.editedStartSec}
                editedEndSec={Math.max(m.editedEndSec, m.editedStartSec + (hlClip.sourceEndMs - hlClip.sourceStartMs) / 1000)}
                speakerName={turn.speakerName}
                speakerColor={turn.speakerColor}
                onInspectHighlight={onInspectHighlight}
              />
            )}
            {isBleepRunStart && bleepRun && (
              <BleepMarkerBadge
                run={bleepRun}
                onInspectBleepRun={onInspectBleepRun}
              />
            )}
            <span
              data-deck-token="1"
              data-token-id={m.token.id}
              data-token-flat-idx={flatIndex}
              data-deck-selected={isSelected ? '1' : undefined}
              data-deck-waverange={isWaveRangeToken ? '1' : undefined}
              data-deck-highlight={isHighlight ? '1' : undefined}
              data-deck-bleep={isBleeped ? '1' : undefined}
              onMouseDown={(e) =>
                callbacks.onTokenMouseDown(e, turn, flatIndex, m.editedStartSec)
              }
              onMouseEnter={() => callbacks.onTokenMouseEnter(flatIndex)}
              onClick={(e) =>
                callbacks.onTokenClick(e, turn, m.token.id, flatIndex, m.editedStartSec)
              }
              onContextMenu={(e) => {
                if (isBleeped && bleepRun && onInspectBleepRun) {
                  e.preventDefault();
                  e.stopPropagation();
                  onInspectBleepRun(bleepRun, { x: e.clientX, y: e.clientY });
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (canEditHint) {
                  callbacks.onStartEditHint(m.token.id, m.token.text);
                }
              }}
              title={tooltipParts.join(' | ')}
              className={tokenCls}
            >
              {needsAsciiSpace ? ` ${m.token.text}` : m.token.text}
            </span>
            {cutsAfter?.map((cut) => (
              <CutMarkerButton
                key={cut.id}
                cut={cut}
                onInspectCutPoint={onInspectCutPoint}
              />
            ))}
          </React.Fragment>
        );
      })}
    </>
  );
};

/**
 * 波形框选「切后无缝衔接预演」浮层（独立高频订阅，零父组件重渲染）
 */
export const CutSplicePreviewBar: React.FC<{
  mappedTokens: MappedTokenTimeline[];
  committedRange: [number, number] | null;
  selectionPreviewListenersRef: React.MutableRefObject<
    Set<(range: [number, number] | null) => void>
  >;
  selectionMode: WaveformSelectionMode;
  onClearSelection?: () => void;
}> = React.memo(
  ({
    mappedTokens,
    committedRange,
    selectionPreviewListenersRef,
    selectionMode,
    onClearSelection,
  }) => {
    const [liveRange, setLiveRange] = useState<[number, number] | null>(null);
    const rafRef = useRef<number | null>(null);
    const pendingRangeRef = useRef<[number, number] | null>(null);

    useEffect(() => {
      const listener = (range: [number, number] | null) => {
        pendingRangeRef.current = range;
        if (rafRef.current !== null) return;
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          const next = pendingRangeRef.current;
          setLiveRange((prev) => {
            if (!prev && !next) return prev;
            if (
              prev &&
              next &&
              Math.abs(prev[0] - next[0]) < 0.004 &&
              Math.abs(prev[1] - next[1]) < 0.004
            ) {
              return prev;
            }
            return next;
          });
        });
      };
      const set = selectionPreviewListenersRef.current;
      set.add(listener);
      return () => {
        set.delete(listener);
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      };
    }, [selectionPreviewListenersRef]);

    const activeRange = liveRange ?? committedRange;
    const preview = useMemo(() => {
      if (!activeRange) return null;
      return computeCutSplicePreview(mappedTokens, activeRange[0], activeRange[1]);
    }, [mappedTokens, activeRange]);

    if (!preview) return null;

    return (
      <div className="absolute inset-x-0 top-0 z-30 px-3 py-1.5 border-b border-rose-500/45 bg-zinc-950/95 backdrop-blur-md shadow-lg flex items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
          <span className="px-1.5 py-0.5 rounded bg-rose-500/25 border border-rose-400/50 text-rose-200 text-[10px] font-semibold shrink-0">
            切后衔接预演
          </span>
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden text-[15px] leading-snug">
            <span className="text-zinc-200 truncate max-w-[34%]">
              {preview.beforeText || '（开头）'}
            </span>
            <span
              title={`将切掉 ${preview.durationSec.toFixed(2)}s（${preview.removedText}）`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/25 border border-rose-400/55 text-rose-200 text-[12px] font-mono shrink-0 line-through decoration-rose-300/80"
            >
              <Scissors className="w-3 h-3 shrink-0" />
              <span>-{preview.durationSec.toFixed(2)}s</span>
              <span className="max-w-[140px] truncate font-sans no-underline text-rose-100/90">
                {preview.removedText}
              </span>
            </span>
            <span className="text-emerald-200 font-medium truncate max-w-[34%]">
              {preview.afterText || '（结尾）'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {preview.partialWordWarnings.length > 0 && (
            <span
              title="选区边缘落在字词内部，自由模式可能会切到半个字"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/60 text-amber-200 text-[11px] font-medium"
            >
              <AlertTriangle className="w-3 h-3 text-amber-300 shrink-0" />
              <span>
                切到「{preview.partialWordWarnings.map((w) => w.wordText).join(' / ')}」词中
              </span>
            </span>
          )}
          <span className="hidden xl:inline text-[10px] text-zinc-400">
            {selectionMode === 'snap' ? '吸附' : '自由'} · Delete静音 · ⌘⇧Delete全轨切 · B哔声
          </span>
          {onClearSelection && (
            <button
              type="button"
              onClick={onClearSelection}
              className="px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-[10px] cursor-pointer"
            >
              Esc 取消
            </button>
          )}
        </div>
      </div>
    );
  }
);

/**
 * 波形鼠标悬停实时透视（同段内 O(1) DOM 点亮，跨段时浮现青色大字透视条）
 */
export const HoverPeekBanner: React.FC<{
  mappedTokens: MappedTokenTimeline[];
  speakerMetaById: ReadonlyMap<string, { name: string; color: string }>;
  turnIdxByTokenId: ReadonlyMap<string, number>;
  deckContainerRef: React.RefObject<HTMLDivElement | null>;
  hoverSecListenersRef: React.MutableRefObject<Set<(sec: number | null) => void>>;
  suppressed?: boolean;
}> = React.memo(
  ({
    mappedTokens,
    speakerMetaById,
    turnIdxByTokenId,
    deckContainerRef,
    hoverSecListenersRef,
    suppressed = false,
  }) => {
    const [peek, setPeek] = useState<HoverTokenSnapshot | null>(null);
    const prevHoverElRef = useRef<HTMLElement | null>(null);
    const rafRef = useRef<number | null>(null);
    const pendingSecRef = useRef<number | null>(null);

    const latestPropsRef = useRef({
      mappedTokens,
      turnIdxByTokenId,
    });
    latestPropsRef.current = {
      mappedTokens,
      turnIdxByTokenId,
    };

    useEffect(() => {
      const clearDomHover = () => {
        if (prevHoverElRef.current) {
          prevHoverElRef.current.removeAttribute('data-hover-token');
          prevHoverElRef.current = null;
        }
      };

      const applyHoverSec = (hoverSec: number | null) => {
        const {
          mappedTokens: tokens,
          turnIdxByTokenId: tokTurnMap,
        } = latestPropsRef.current;

        if (hoverSec === null) {
          clearDomHover();
          setPeek((prev) => (prev === null ? prev : null));
          return;
        }

        const snap = findHoverTokenSnapshot(tokens, hoverSec, tokTurnMap);
        if (!snap || !snap.tokenId) {
          clearDomHover();
          setPeek((prev) => (prev === null ? prev : null));
          return;
        }

        const container = deckContainerRef.current;
        if (container) {
          const escapedId =
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
              ? CSS.escape(snap.tokenId)
              : snap.tokenId.replace(/["\\]/g, '\\$&');
          const el = container.querySelector<HTMLElement>(
            `[data-deck-token="1"][data-token-id="${escapedId}"]`
          );
          if (el && el.getClientRects().length > 0) {
            if (prevHoverElRef.current && prevHoverElRef.current !== el) {
              prevHoverElRef.current.removeAttribute('data-hover-token');
            }
            el.setAttribute('data-hover-token', '1');
            prevHoverElRef.current = el;
            setPeek((prev) => (prev === null ? prev : null));
            return;
          }
        }

        clearDomHover();
        setPeek((prev) => {
          if (
            prev &&
            prev.tokenId === snap.tokenId &&
            Math.abs(prev.hoverSec - snap.hoverSec) < 0.05
          ) {
            return prev;
          }
          return snap;
        });
      };

      const listener = (sec: number | null) => {
        pendingSecRef.current = sec;
        if (rafRef.current !== null) return;
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          applyHoverSec(pendingSecRef.current);
        });
      };

      const set = hoverSecListenersRef.current;
      set.add(listener);
      return () => {
        set.delete(listener);
        clearDomHover();
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      };
    }, [hoverSecListenersRef, deckContainerRef]);

    if (!peek || suppressed) return null;
    const sp = speakerMetaById.get(peek.speakerId);

    return (
      <div className="absolute inset-x-0 top-0 z-20 pointer-events-none px-3 py-1 border-b border-cyan-500/40 bg-zinc-950/92 backdrop-blur-md shadow-lg flex items-center gap-2 text-xs overflow-hidden">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/45 text-cyan-200 text-[10px] font-semibold shrink-0">
          <Eye className="w-3 h-3" />
          <span>波形悬停 {formatMmSs(peek.hoverSec)}</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200 shrink-0">
          <span
            className="w-2 h-2 rounded-full"
            style={{ backgroundColor: sp?.color ?? '#22d3ee' }}
          />
          <span>{sp?.name ?? peek.speakerId}</span>
        </span>
        <div className="flex items-center gap-1 min-w-0 flex-1 overflow-hidden text-[14.5px]">
          <span className="text-zinc-400 truncate">{peek.beforeCtx}</span>
          <span className="px-1.5 py-0 rounded bg-cyan-500/30 border border-cyan-400/65 text-cyan-100 font-semibold shrink-0">
            {peek.focusText}
          </span>
          <span className="text-zinc-300 truncate">{peek.afterCtx}</span>
        </div>
      </div>
    );
  }
);

/**
 * 基于文本视觉长度与目标高度纯数学计算自适应字号（零 DOM 回流、零副作用），
 * 设有严格最小字号兜底，确保任意用户设定字号都能精确生效且清晰可读。
 */
export function computeAutoFitTextStyle(
  textLengthHint: number,
  baseFontPx: number,
  targetMaxHeightPx: number,
  approxLineWidthPx: number,
  minFontPx = 15.5
): React.CSSProperties {
  const resolveLineHeight = (px: number) => (px <= 15.5 ? 1.52 : px >= 20 ? 1.66 : 1.58);
  if (textLengthHint <= 0) {
    return {
      fontSize: `${baseFontPx}px`,
      lineHeight: resolveLineHeight(baseFontPx),
    };
  }
  const maxH = Math.max(48, targetMaxHeightPx);
  const safeW = Math.max(120, approxLineWidthPx);
  const minPx = Math.max(14, Math.min(baseFontPx, minFontPx));

  const fitsAt = (px: number): boolean => {
    const lineHeight = resolveLineHeight(px);
    const charsPerLine = Math.max(8, Math.floor(safeW / (px * 1.04)));
    const lines = Math.ceil(textLengthHint / charsPerLine);
    return lines * px * lineHeight <= maxH;
  };

  if (fitsAt(baseFontPx)) {
    return {
      fontSize: `${baseFontPx}px`,
      lineHeight: resolveLineHeight(baseFontPx),
    };
  }

  let chosen = minPx;
  for (let px = baseFontPx - 0.5; px >= minPx; px -= 0.5) {
    chosen = px;
    if (fitsAt(px)) break;
  }
  return {
    fontSize: `${chosen}px`,
    lineHeight: resolveLineHeight(chosen),
  };
}

export const AutoFitTokenStream: React.FC<{
  dataTokenStream?: string;
  baseFontPx: number;
  minFontPx?: number;
  targetMaxHeightPx: number;
  approxLineWidthPx?: number;
  textLengthHint?: number;
  contentKey: string;
  centerVertically?: boolean;
  className: string;
  children: React.ReactNode;
}> = ({
  dataTokenStream,
  baseFontPx,
  minFontPx,
  targetMaxHeightPx,
  approxLineWidthPx = 360,
  textLengthHint = 0,
  centerVertically = false,
  className,
  children,
}) => {
  const style = useMemo(
    () =>
      computeAutoFitTextStyle(
        textLengthHint,
        baseFontPx,
        targetMaxHeightPx,
        approxLineWidthPx,
        minFontPx
      ),
    [textLengthHint, baseFontPx, targetMaxHeightPx, approxLineWidthPx, minFontPx]
  );

  return (
    <div data-token-stream={dataTokenStream} style={style} className={className}>
      {centerVertically ? (
        <div className="min-h-full flex flex-col justify-center">
          <div>{children}</div>
        </div>
      ) : (
        children
      )}
    </div>
  );
};

function collectTurnSignalLabels(
  enrichment?: TurnHudEnrichment
): Array<{ label: string; cls: string }> {
  if (!enrichment) return [];
  const labels: Array<{ label: string; cls: string }> = [];
  if (enrichment.signalCounts.repetition > 0) {
    labels.push({
      label: '重复',
      cls: 'bg-fuchsia-500/15 border-fuchsia-400/40 text-fuchsia-200',
    });
  }
  if (enrichment.signalCounts.overlapPending > 0) {
    labels.push({
      label: '重叠待决',
      cls: 'bg-orange-500/15 border-orange-400/40 text-orange-200',
    });
  }
  if (enrichment.signalCounts.longSilence > 0) {
    labels.push({
      label: '长气口',
      cls: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
    });
  }
  if (enrichment.signalCounts.proofread > 0) {
    labels.push({
      label: '校对',
      cls: 'bg-rose-500/15 border-rose-400/40 text-rose-200',
    });
  }
  return labels;
}

const FocusTeleprompterView: React.FC<{
  turns: HudSpeakerDeckTurn[];
  focusTurnIdx: number;
  bodyOffsetSec: number;
  effectiveDeckHeight: number;
  fontSizePx: number;
  turnEnrichments: ReadonlyMap<string, TurnHudEnrichment>;
  selectedTokensByTurn: ReadonlyMap<number, Set<string>>;
  pendingProofreadByTurn: ReadonlyMap<number, Map<string, HudDeckTokenProofreadMeta>>;
  repeatedTokenIds: ReadonlySet<string>;
  rangeStartSec: number;
  rangeEndSec: number;
  hasValidRange: boolean;
  editingTurnIdx: number;
  editingHintTokenId: string | null;
  draftHintText: string;
  saveHintToGlossary: boolean;
  canEditHint: boolean;
  canToggleOverlapMute: boolean;
  canToggleOverlapKeepFull: boolean;
  markerPrefs?: DeckMarkerVisibilityPrefs;
  callbacks: HudDeckTurnCallbacks;
  onInspectCutPoint?: (cut: CutPointItem, anchorPos?: { x: number; y: number }) => void;
  onInspectBleepRun?: (run: BleepTokenRun, anchorPos?: { x: number; y: number }) => void;
  onInspectHighlight?: (
    highlight: HighlightClip,
    editedStartSec: number,
    editedEndSec: number,
    speakerName: string,
    speakerColor: string,
    anchorPos?: { x: number; y: number }
  ) => void;
}> = React.memo(
  ({
    turns,
    focusTurnIdx,
    bodyOffsetSec,
    effectiveDeckHeight,
    fontSizePx,
    turnEnrichments,
    selectedTokensByTurn,
    pendingProofreadByTurn,
    repeatedTokenIds,
    rangeStartSec,
    rangeEndSec,
    hasValidRange,
    editingTurnIdx,
    editingHintTokenId,
    draftHintText,
    saveHintToGlossary,
    canEditHint,
    canToggleOverlapMute,
    canToggleOverlapKeepFull,
    markerPrefs,
    callbacks,
    onInspectCutPoint,
    onInspectBleepRun,
    onInspectHighlight,
  }) => {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const [containerGeo, setContainerGeo] = useState<{ left: number; width: number }>({
      left: 0,
      width: 0,
    });

    useLayoutEffect(() => {
      const el = rootRef.current;
      if (!el || typeof window === 'undefined') return;
      const measure = () => {
        const rect = el.getBoundingClientRect();
        setContainerGeo((prev) =>
          Math.abs(prev.left - rect.left) < 1 && Math.abs(prev.width - rect.width) < 1
            ? prev
            : { left: rect.left, width: rect.width }
        );
      };
      measure();
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
      ro?.observe(el);
      window.addEventListener('resize', measure);
      return () => {
        ro?.disconnect();
        window.removeEventListener('resize', measure);
      };
    }, [turns.length]);

    if (turns.length === 0) {
      return (
        <div
          ref={rootRef}
          className="h-full w-full flex items-center justify-center text-xs text-zinc-500 px-4 text-center"
        >
          暂无字幕或语音文字（可直接在下方多轨波形自由精剪，或导入音频/字幕后开启大字提词与雷达辅助）
        </div>
      );
    }

    const safeIdx = focusTurnIdx >= 0 && focusTurnIdx < turns.length ? focusTurnIdx : 0;
    const prev2Turn = safeIdx >= 2 ? turns[safeIdx - 2] : null;
    const prev1Turn = safeIdx >= 1 ? turns[safeIdx - 1] : null;
    const currentTurn = turns[safeIdx];
    const next1Turn = safeIdx + 1 < turns.length ? turns[safeIdx + 1] : null;
    const next2Turn = safeIdx + 2 < turns.length ? turns[safeIdx + 2] : null;

    const typo = resolveDeckTypography(fontSizePx);
    const targetStreamMaxHeightPx = Math.max(120, effectiveDeckHeight - 48);
    const emptySelection = new Set<string>();
    const emptyProofread = new Map<string, HudDeckTokenProofreadMeta>();

    const checkRangeHit = (t: HudSpeakerDeckTurn) =>
      hasValidRange && t.editedEndSec > rangeStartSec + 0.01 && t.editedStartSec < rangeEndSec - 0.01;

    const renderInteractiveTurnCard = (
      turn: HudSpeakerDeckTurn,
      turnIdx: number,
      role: 'prev1' | 'current' | 'next1'
    ) => {
      const isCurrent = role === 'current';
      const enrichment = turnEnrichments.get(turn.turnKey);
      const isRangeHit = checkRangeHit(turn);
      const signals = role === 'next1' ? collectTurnSignalLabels(enrichment) : [];
      const containerCls =
        role === 'current'
          ? 'relative w-full h-full rounded-xl border border-emerald-500/70 bg-emerald-950/20 ring-1 ring-emerald-400/25 px-3 py-1.5 flex flex-col overflow-hidden cursor-pointer'
          : role === 'prev1'
            ? 'relative hidden sm:flex flex-1 min-w-0 max-w-[300px] rounded-lg border border-zinc-800/80 bg-zinc-900/55 hover:bg-zinc-900/85 px-2.5 py-1.5 flex-col overflow-hidden cursor-pointer opacity-75 hover:opacity-100 transition-opacity'
            : 'relative hidden sm:flex flex-1 min-w-0 max-w-[300px] rounded-lg border border-zinc-800/85 bg-zinc-900/65 hover:bg-zinc-900/90 px-2.5 py-1.5 flex-col overflow-hidden cursor-pointer opacity-85 hover:opacity-100 transition-opacity';

      return (
        <div
          key={turn.turnKey}
          ref={isCurrent ? (el) => callbacks.registerTurnRef(turn.turnKey, el) : undefined}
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
          className={containerCls}
        >
          {isCurrent && (
            <FocusProgressBar
              editedStartSec={turn.editedStartSec}
              editedEndSec={turn.editedEndSec}
              bodyOffsetSec={bodyOffsetSec}
            />
          )}

          <div className="shrink-0 flex items-center justify-between gap-1.5 pb-1 mb-1 border-b border-zinc-800/70">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="w-1.5 h-3 rounded-full shrink-0"
                style={{ backgroundColor: turn.speakerColor }}
              />
              <span className="text-xs font-semibold text-zinc-100 truncate">
                {turn.speakerName}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-zinc-400 shrink-0">
                {formatMmSs(turn.editedStartSec)}
                {isCurrent ? `–${formatMmSs(turn.editedEndSec)}` : ''}
              </span>
              {isCurrent && turn.chapterTitle && (
                <span className="hidden lg:inline text-[11px] text-zinc-400 truncate max-w-[120px]">
                  · {turn.chapterTitle}
                </span>
              )}
            </div>

            {isCurrent ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <TurnHeaderMarkerChips enrichment={enrichment} />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    callbacks.onFocusTurnWaveform(turn);
                  }}
                  title="将下方多轨波形平滑缩放并居中聚焦到这一段"
                  className="px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-900/90 hover:bg-zinc-800 text-zinc-300 text-[10px] shrink-0 cursor-pointer"
                >
                  波形聚焦
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1 shrink-0">
                <TurnHeaderMarkerChips enrichment={enrichment} compact />
                {signals.slice(0, 2).map((sig) => (
                  <span
                    key={sig.label}
                    className={`px-1 py-0 rounded border text-[9px] ${sig.cls}`}
                  >
                    {sig.label}
                  </span>
                ))}
                <span className="text-[10px] text-zinc-500">
                  {role === 'prev1' ? '上段' : '下段'}
                </span>
              </div>
            )}
          </div>

          <TurnOverlapRibbon
            overlaps={turn.overlaps}
            canToggleMute={canToggleOverlapMute}
            canToggleKeepFull={canToggleOverlapKeepFull}
            callbacks={callbacks}
            compact={!isCurrent}
          />

          <AutoFitTokenStream
            dataTokenStream={isCurrent ? '1' : undefined}
            baseFontPx={isCurrent ? typo.focusBasePx : typo.neighborBasePx}
            minFontPx={isCurrent ? typo.focusMinPx : typo.neighborMinPx}
            targetMaxHeightPx={targetStreamMaxHeightPx}
            approxLineWidthPx={isCurrent ? 360 : 230}
            textLengthHint={turn.previewText.length}
            contentKey={`${turn.turnKey}:${turn.previewText.length}:${turn.tokens.length}`}
            centerVertically
            className="flex-1 min-h-0 overflow-y-auto pr-0.5 tracking-[0.012em] break-words whitespace-normal select-none"
          >
            <DeckTokenStreamRenderer
              turn={turn}
              enrichment={enrichment}
              selectedTokenIdsInTurn={selectedTokensByTurn.get(turnIdx) ?? emptySelection}
              proofreadMapInTurn={pendingProofreadByTurn.get(turnIdx) ?? emptyProofread}
              repeatedTokenIds={repeatedTokenIds}
              waveRangeStartSec={isRangeHit ? rangeStartSec : null}
              waveRangeEndSec={isRangeHit ? rangeEndSec : null}
              editingTokenIdInTurn={turnIdx === editingTurnIdx ? editingHintTokenId : null}
              draftHintTextInTurn={turnIdx === editingTurnIdx ? draftHintText : ''}
              saveHintToGlossaryInTurn={turnIdx === editingTurnIdx ? saveHintToGlossary : true}
              canEditHint={canEditHint}
              markerPrefs={markerPrefs}
              callbacks={callbacks}
              onInspectCutPoint={onInspectCutPoint}
              onInspectBleepRun={onInspectBleepRun}
              onInspectHighlight={onInspectHighlight}
            />
          </AutoFitTokenStream>
        </div>
      );
    };

    const next2Signals = next2Turn ? collectTurnSignalLabels(turnEnrichments.get(next2Turn.turnKey)) : [];

    const padX = 8;
    const hasMeasuredGeo = containerGeo.width > 0;
    const innerW = Math.max(0, containerGeo.width - padX * 2);
    const currentWidthPx = hasMeasuredGeo
      ? Math.max(220, Math.min(460, Math.round(innerW * 0.42), Math.max(220, innerW - 16)))
      : 360;
    const targetCenterInContainer = hasMeasuredGeo
      ? computePageVisualCenterInContainer({
          containerLeftPx: containerGeo.left,
          containerWidthPx: containerGeo.width,
          windowWidthPx: typeof window !== 'undefined' ? window.innerWidth : containerGeo.width,
          cardWidthPx: currentWidthPx,
          edgePaddingPx: padX,
        })
      : 0;
    const leftTrackPx = hasMeasuredGeo
      ? Math.max(0, Math.round(targetCenterInContainer - currentWidthPx * 0.5 - padX))
      : 0;
    const rightTrackPx = hasMeasuredGeo
      ? Math.max(0, Math.round(containerGeo.width - padX - (targetCenterInContainer + currentWidthPx * 0.5)))
      : 0;
    const showPrev1 = !hasMeasuredGeo || leftTrackPx >= 110;
    const showPrev2 = !hasMeasuredGeo || leftTrackPx >= 310;
    const showNext1 = !hasMeasuredGeo || rightTrackPx >= 110;
    const showNext2 = !hasMeasuredGeo || rightTrackPx >= 310;

    return (
      <div
        ref={rootRef}
        style={
          hasMeasuredGeo
            ? { gridTemplateColumns: `${leftTrackPx}px ${currentWidthPx}px ${rightTrackPx}px` }
            : undefined
        }
        className={`h-full w-full grid items-stretch px-2 py-1.5 bg-zinc-950/85 overflow-hidden ${
          hasMeasuredGeo ? '' : 'grid-cols-[minmax(0,1fr)_minmax(260px,460px)_minmax(0,1fr)]'
        }`}
      >
        <div className="flex items-stretch justify-end gap-2 pr-2 min-w-0 overflow-hidden">
          {showPrev2 && prev2Turn && (
            <button
              type="button"
              onClick={() => callbacks.onSeekTurn(prev2Turn)}
              title={`跳转至前第 2 段：${prev2Turn.speakerName}`}
              className="hidden 2xl:flex w-[140px] max-w-[180px] shrink-0 flex-col justify-between rounded-lg border border-zinc-800/65 bg-zinc-900/35 hover:bg-zinc-900/75 px-2.5 py-1.5 text-left opacity-50 hover:opacity-85 transition cursor-pointer overflow-hidden"
            >
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0 w-full">
                <span
                  className="w-1.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: prev2Turn.speakerColor }}
                />
                <span className="truncate font-medium">{prev2Turn.speakerName}</span>
                <span className="text-[10px] font-mono text-zinc-500 ml-auto shrink-0">
                  {formatMmSs(prev2Turn.editedStartSec)}
                </span>
              </div>
              <p
                style={{ fontSize: `${typo.farNeighborPx}px`, lineHeight: 1.52 }}
                className="text-zinc-300 line-clamp-4 break-words whitespace-normal"
              >
                {prev2Turn.previewText.length > 36
                  ? `…${prev2Turn.previewText.slice(-36)}`
                  : prev2Turn.previewText || '（静音段）'}
              </p>
            </button>
          )}

          {showPrev1 && prev1Turn && renderInteractiveTurnCard(prev1Turn, safeIdx - 1, 'prev1')}
        </div>

        <div className="min-w-0 h-full overflow-hidden">
          {renderInteractiveTurnCard(currentTurn, safeIdx, 'current')}
        </div>

        <div className="flex items-stretch justify-start gap-2 pl-2 min-w-0 overflow-hidden">
          {showNext1 && next1Turn && renderInteractiveTurnCard(next1Turn, safeIdx + 1, 'next1')}

          {showNext2 && next2Turn && (
            <button
              type="button"
              onClick={() => callbacks.onSeekTurn(next2Turn)}
              title={`前瞻后第 2 段：${next2Turn.speakerName}`}
              className="hidden 2xl:flex w-[140px] max-w-[180px] shrink-0 flex-col justify-between rounded-lg border border-zinc-800/70 bg-zinc-900/45 hover:bg-zinc-900/80 px-2.5 py-1.5 text-left opacity-60 hover:opacity-95 transition cursor-pointer overflow-hidden"
            >
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-300 shrink-0 w-full">
                <span
                  className="w-1.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: next2Turn.speakerColor }}
                />
                <span className="truncate font-medium">{next2Turn.speakerName}</span>
                <span className="text-[10px] font-mono text-zinc-500 ml-auto shrink-0">
                  {formatMmSs(next2Turn.editedStartSec)}
                </span>
              </div>
              <p
                style={{ fontSize: `${typo.farNeighborPx}px`, lineHeight: 1.52 }}
                className="text-zinc-200 line-clamp-3 break-words whitespace-normal my-0.5"
              >
                {next2Turn.previewText.length > 42
                  ? `${next2Turn.previewText.slice(0, 42)}…`
                  : next2Turn.previewText || '（静音段）'}
              </p>
              {next2Signals.length > 0 && (
                <div className="flex items-center gap-1 flex-wrap shrink-0">
                  {next2Signals.slice(0, 2).map((sig) => (
                    <span
                      key={sig.label}
                      className={`px-1 py-0 rounded border text-[9px] ${sig.cls}`}
                    >
                      {sig.label}
                    </span>
                  ))}
                </div>
              )}
            </button>
          )}
        </div>
      </div>
    );
  }
);

const MarkerLegendControl: React.FC<{
  prefs: DeckMarkerVisibilityPrefs;
  onChangePrefs: (next: DeckMarkerVisibilityPrefs) => void;
}> = React.memo(({ prefs, onChangePrefs }) => {
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<{ right: number; bottom: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const hasHidden = !prefs.showCuts || !prefs.showSilences || !prefs.showAssistHints;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchorRect({ right: rect.right, bottom: rect.bottom });
    }
    setOpen(true);
  };

  const panelW = 288;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const left = anchorRect
    ? Math.max(12, Math.min(vw - panelW - 12, anchorRect.right - panelW))
    : 12;
  const top = anchorRect ? anchorRect.bottom + 6 : 64;

  const toggleItem = (key: keyof DeckMarkerVisibilityPrefs) => {
    onChangePrefs({ ...prefs, [key]: !prefs[key] });
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggleOpen}
        title="控制文本块内切点/气口/口癖重复标记显隐，并查看色彩图例"
        className={`relative px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition shrink-0 ${
          open
            ? 'bg-zinc-800 border-zinc-500 text-zinc-100'
            : 'bg-zinc-950 border-zinc-700/80 text-zinc-300 hover:text-zinc-100 hover:border-zinc-600'
        }`}
      >
        <SlidersHorizontal className="w-3 h-3" />
        <span>标记</span>
        {hasHidden && (
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400" title="部分标记已隐藏" />
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            style={{ left, top, width: panelW }}
            onClick={(e) => e.stopPropagation()}
            className="fixed rounded-xl border border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-3 text-xs space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-zinc-200">文本块标记显示</span>
              {hasHidden && (
                <button
                  type="button"
                  onClick={() => onChangePrefs(DEFAULT_DECK_MARKER_VISIBILITY_PREFS)}
                  className="text-[10px] text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  全部显示
                </button>
              )}
            </div>

            <div className="space-y-1">
              {[
                { key: 'showCuts' as const, label: '显示剪辑切点 (✂️)' },
                { key: 'showSilences' as const, label: '显示停顿气口 (⎵)' },
                { key: 'showAssistHints' as const, label: '显示口癖与重复提示' },
              ].map((item) => {
                const checked = prefs[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => toggleItem(item.key)}
                    className="w-full flex items-center justify-between px-2 py-1 rounded-lg hover:bg-zinc-800/80 text-zinc-200 cursor-pointer transition"
                  >
                    <span className="text-[11px]">{item.label}</span>
                    <span
                      className={`w-4 h-4 rounded border flex items-center justify-center transition ${
                        checked
                          ? 'bg-emerald-500/25 border-emerald-400 text-emerald-300'
                          : 'bg-zinc-950 border-zinc-700 text-transparent'
                      }`}
                    >
                      <Check className="w-2.5 h-2.5" />
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="border-t border-zinc-800 pt-2 space-y-1.5">
              <div className="text-[10px] font-medium text-zinc-400">色彩语义图例</div>
              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-[#34d399] text-[#022c22] font-semibold">词</span>
                  <span>当前播放</span>
                </div>
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-amber-400/20 text-amber-100 border-b border-amber-400">✨ 词</span>
                  <span>已选金句</span>
                </div>
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-red-500/22 text-red-200 line-through border-b border-red-500">🔇 词</span>
                  <span>哔声消音</span>
                </div>
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-rose-500/20 text-rose-200 border border-rose-400/45 font-mono">✂</span>
                  <span>已剪切点</span>
                </div>
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-sky-500/15 text-sky-300 border border-sky-400/45 font-mono">⎵</span>
                  <span>长停顿气口</span>
                </div>
                <div className="flex items-center gap-1.5 text-zinc-200">
                  <span className="px-1 rounded bg-orange-500/10 text-zinc-200 underline decoration-dotted decoration-orange-400">嗯</span>
                  <span>口癖 /</span>
                  <span className="px-1 rounded bg-fuchsia-500/15 text-fuchsia-100 underline decoration-dashed decoration-fuchsia-400">重</span>
                  <span>重复</span>
                </div>
                <div className="col-span-2 flex items-center gap-2 text-zinc-300">
                  <span className="inline-flex items-center gap-1">
                    <span className="px-1 rounded bg-blue-500 text-white">词</span>
                    <span>划词选中</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="px-1 rounded bg-violet-500/80 text-white">词</span>
                    <span>波形框选</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
});

export interface EditingHudDeckProps {
  turns: HudSpeakerDeckTurn[];
  focusTurnIdx: number;
  focusedTurn?: HudSpeakerDeckTurn;
  bodyOffsetSec: number;
  deckCollapsed: boolean;
  onToggleCollapsed: () => void;
  deckFlowMode: DeckFlowMode;
  onChangeDeckFlowMode: (mode: DeckFlowMode) => void;
  fontSizePx: number;
  onChangeFontSizePx: (nextPx: number) => void;
  showHighlightZones?: boolean;
  highlightCount?: number;
  onToggleShowHighlightZones?: () => void;
  effectiveDeckPosition: 'top' | 'bottom';
  onToggleDeckPosition: () => void;
  deckHeight: number | null;
  measuredDeckHeight: number;
  resizingDeck: boolean;
  onStartResizeDeckHeight: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResetDeckHeight: () => void;
  selectedCount: number;
  radarCounts: Record<EditingRadarKind, number>;
  activeRadarKind: EditingRadarKind | 'all';
  onSelectRadarKind: (kind: EditingRadarKind | 'all') => void;
  onJumpRadar: (direction: 'prev' | 'next', overrideKind?: EditingRadarKind | 'all') => void;
  mappedTokens: MappedTokenTimeline[];
  speakerMetaById: ReadonlyMap<string, { name: string; color: string }>;
  turnIdxByTokenId: ReadonlyMap<string, number>;
  committedRange: [number, number] | null;
  selectionPreviewListenersRef: React.MutableRefObject<
    Set<(range: [number, number] | null) => void>
  >;
  selectionMode: WaveformSelectionMode;
  onClearSelection?: () => void;
  hoverSecListenersRef: React.MutableRefObject<Set<(sec: number | null) => void>>;
  deckScrollRef: React.RefObject<HTMLDivElement | null>;
  onDeckContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
  onDeckScroll: () => void;
  onDeckWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  onDeckPointerMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDeckPointerLeave?: () => void;
  showReturnToCurrentBtn?: boolean;
  onReturnToCurrentTurn?: () => void;
  turnEnrichments: ReadonlyMap<string, TurnHudEnrichment>;
  selectedTokensByTurn: ReadonlyMap<number, Set<string>>;
  pendingProofreadByTurn: ReadonlyMap<number, Map<string, HudDeckTokenProofreadMeta>>;
  repeatedTokenIds: ReadonlySet<string>;
  rangeStartSec: number;
  rangeEndSec: number;
  hasValidRange: boolean;
  editingTurnIdx: number;
  editingHintTokenId: string | null;
  draftHintText: string;
  saveHintToGlossary: boolean;
  canEditHint: boolean;
  canToggleOverlapMute: boolean;
  canToggleOverlapKeepFull: boolean;
  markerPrefs?: DeckMarkerVisibilityPrefs;
  onChangeMarkerPrefs?: (next: DeckMarkerVisibilityPrefs) => void;
  callbacks: HudDeckTurnCallbacks;
  onInspectCutPoint?: (cut: CutPointItem, anchorPos?: { x: number; y: number }) => void;
  onInspectBleepRun?: (run: BleepTokenRun, anchorPos?: { x: number; y: number }) => void;
  onInspectHighlight?: (
    highlight: HighlightClip,
    editedStartSec: number,
    editedEndSec: number,
    speakerName: string,
    speakerColor: string,
    anchorPos?: { x: number; y: number }
  ) => void;
  children?: React.ReactNode;
}

export const EditingHudDeck: React.FC<EditingHudDeckProps> = ({
  turns,
  focusTurnIdx,
  focusedTurn,
  bodyOffsetSec,
  deckCollapsed: _deckCollapsed,
  onToggleCollapsed: _onToggleCollapsed,
  deckFlowMode,
  onChangeDeckFlowMode: _onChangeDeckFlowMode,
  fontSizePx,
  onChangeFontSizePx,
  showHighlightZones = true,
  highlightCount = 0,
  onToggleShowHighlightZones,
  effectiveDeckPosition,
  onToggleDeckPosition: _onToggleDeckPosition,
  deckHeight,
  measuredDeckHeight,
  resizingDeck,
  onStartResizeDeckHeight,
  onResetDeckHeight,
  selectedCount,
  radarCounts: _radarCounts,
  activeRadarKind: _activeRadarKind,
  onSelectRadarKind: _onSelectRadarKind,
  onJumpRadar: _onJumpRadar,
  mappedTokens,
  speakerMetaById,
  turnIdxByTokenId,
  committedRange,
  selectionPreviewListenersRef,
  selectionMode,
  onClearSelection,
  hoverSecListenersRef,
  deckScrollRef,
  onDeckContextMenu,
  onDeckScroll,
  onDeckWheel,
  onDeckPointerMove,
  onDeckPointerLeave,
  showReturnToCurrentBtn,
  onReturnToCurrentTurn,
  turnEnrichments,
  selectedTokensByTurn,
  pendingProofreadByTurn,
  repeatedTokenIds,
  rangeStartSec,
  rangeEndSec,
  hasValidRange,
  editingTurnIdx,
  editingHintTokenId,
  draftHintText,
  saveHintToGlossary,
  canEditHint,
  canToggleOverlapMute,
  canToggleOverlapKeepFull,
  markerPrefs = DEFAULT_DECK_MARKER_VISIBILITY_PREFS,
  onChangeMarkerPrefs,
  callbacks,
  onInspectCutPoint,
  onInspectBleepRun,
  onInspectHighlight,
  children,
}) => {
  const effectiveDeckHeight = deckHeight ?? measuredDeckHeight;
  const isAutoEqualHeight = deckHeight === null;

  return (
    <section
      className={`${
        isAutoEqualHeight ? 'flex-1 min-h-[180px]' : 'shrink-0'
      } rounded-xl border border-zinc-800/90 bg-zinc-900/85 overflow-hidden flex flex-col ${
        effectiveDeckPosition === 'bottom' ? 'order-3 mt-2' : 'mb-2'
      }`}
    >
      {effectiveDeckPosition === 'bottom' && (
        <div
          onPointerDown={onStartResizeDeckHeight}
          onDoubleClick={onResetDeckHeight}
          title="上下拖拽调整文本块高度（双击恢复与波形等高）"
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

      <>
          {/* 字幕块超薄控制栏：发言段信息 + 回到当前句 + 金句标定 + 字号调节 */}
          <div className="h-7 px-2.5 border-b border-zinc-800/80 bg-zinc-900/95 flex items-center justify-between gap-2 text-xs shrink-0 overflow-x-auto">
            <div className="flex items-center gap-2 min-w-0 shrink-0">
              {focusedTurn ? (
                <>
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: focusedTurn.speakerColor }}
                  />
                  <span className="text-[11px] font-semibold text-zinc-100 truncate max-w-[120px]">
                    {focusedTurn.speakerName}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
                    第 {focusTurnIdx + 1}/{turns.length} 段
                  </span>
                  {focusedTurn.chapterTitle && (
                    <span className="hidden md:inline text-[10px] text-zinc-400 truncate max-w-[150px]">
                      · {focusedTurn.chapterTitle}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-[11px] font-medium text-zinc-400">字幕提词</span>
              )}
              {selectedCount > 0 && (
                <span className="text-[10px] text-sky-300 shrink-0">
                  已选 {selectedCount} 词（Delete 删）
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {showReturnToCurrentBtn && onReturnToCurrentTurn && (
                <button
                  type="button"
                  onClick={onReturnToCurrentTurn}
                  title="恢复发言块自动跟随并定位到当前朗读句"
                  className="px-2 py-0.5 rounded-full border border-indigo-500/50 bg-indigo-950/90 hover:bg-indigo-500/40 text-indigo-200 text-[10px] font-medium inline-flex items-center gap-1 cursor-pointer transition"
                >
                  <span>📍 回到当前句</span>
                </button>
              )}

              {onToggleShowHighlightZones && (
                <button
                  type="button"
                  onClick={onToggleShowHighlightZones}
                  title={
                    showHighlightZones
                      ? '点击隐藏波形上的金句金色高亮标定选区（可拖拽左右边缘或顶部标签调整范围）'
                      : '点击显示波形上的金句金色高亮标定选区'
                  }
                  className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                    showHighlightZones
                      ? 'bg-amber-400/20 border-amber-400/55 text-amber-200 hover:bg-amber-400/30'
                      : 'bg-zinc-950 border-zinc-700/80 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>金句标定{highlightCount > 0 ? ` (${highlightCount})` : ''}</span>
                </button>
              )}

              {onChangeMarkerPrefs && (
                <MarkerLegendControl prefs={markerPrefs} onChangePrefs={onChangeMarkerPrefs} />
              )}

              <div
                className="inline-flex items-center rounded-md border border-zinc-700/90 bg-zinc-950 p-0.5 shrink-0"
                title={`提词字号调节（当前 ${fontSizePx}px，范围 ${MIN_DECK_FONT_SIZE_PX}–${MAX_DECK_FONT_SIZE_PX}px · 点击中间数值恢复默认 ${DEFAULT_DECK_FONT_SIZE_PX}px）`}
              >
                <button
                  type="button"
                  disabled={fontSizePx <= MIN_DECK_FONT_SIZE_PX}
                  onClick={() => onChangeFontSizePx(fontSizePx - DECK_FONT_SIZE_STEP_PX)}
                  title="减小提词字号 (-2px)"
                  className="px-1.5 py-0 rounded text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => onChangeFontSizePx(DEFAULT_DECK_FONT_SIZE_PX)}
                  title={`点击恢复默认字号 (${DEFAULT_DECK_FONT_SIZE_PX}px)`}
                  className="px-1.5 py-0 rounded text-[11px] font-mono tabular-nums text-blue-300 hover:bg-zinc-800 cursor-pointer transition"
                >
                  {fontSizePx}px
                </button>
                <button
                  type="button"
                  disabled={fontSizePx >= MAX_DECK_FONT_SIZE_PX}
                  onClick={() => onChangeFontSizePx(fontSizePx + DECK_FONT_SIZE_STEP_PX)}
                  title="增大提词字号 (+2px)"
                  className="px-1.5 py-0 rounded text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition"
                >
                  A+
                </button>
              </div>
            </div>
          </div>

          <div className="relative flex-1 min-h-0 flex flex-col">
            <CutSplicePreviewBar
              mappedTokens={mappedTokens}
              committedRange={committedRange}
              selectionPreviewListenersRef={selectionPreviewListenersRef}
              selectionMode={selectionMode}
              onClearSelection={onClearSelection}
            />
            <HoverPeekBanner
              mappedTokens={mappedTokens}
              speakerMetaById={speakerMetaById}
              turnIdxByTokenId={turnIdxByTokenId}
              deckContainerRef={deckScrollRef}
              hoverSecListenersRef={hoverSecListenersRef}
              suppressed={hasValidRange}
            />

            <div
              ref={deckScrollRef}
              data-custom-context-menu="true"
              onContextMenu={onDeckContextMenu}
              onScroll={onDeckScroll}
              onWheel={onDeckWheel}
              onPointerMove={onDeckPointerMove}
              onPointerLeave={onDeckPointerLeave}
              style={isAutoEqualHeight ? undefined : { height: `${deckHeight}px` }}
              className={`${isAutoEqualHeight ? 'flex-1 min-h-0 ' : ''}${
                deckFlowMode === 'focus'
                  ? 'relative overflow-hidden bg-zinc-950/85'
                  : deckFlowMode === 'horizontal'
                    ? 'relative flex flex-row items-stretch gap-1 overflow-x-auto overflow-y-hidden px-1.5 py-1 bg-zinc-950/80'
                    : 'relative overflow-y-auto px-2 py-1.5 space-y-1 bg-zinc-950/75'
              }`}
            >
              {deckFlowMode === 'focus' ? (
                <FocusTeleprompterView
                  turns={turns}
                  focusTurnIdx={focusTurnIdx}
                  bodyOffsetSec={bodyOffsetSec}
                  effectiveDeckHeight={effectiveDeckHeight}
                  fontSizePx={fontSizePx}
                  turnEnrichments={turnEnrichments}
                  selectedTokensByTurn={selectedTokensByTurn}
                  pendingProofreadByTurn={pendingProofreadByTurn}
                  repeatedTokenIds={repeatedTokenIds}
                  rangeStartSec={rangeStartSec}
                  rangeEndSec={rangeEndSec}
                  hasValidRange={hasValidRange}
                  editingTurnIdx={editingTurnIdx}
                  editingHintTokenId={editingHintTokenId}
                  draftHintText={draftHintText}
                  saveHintToGlossary={saveHintToGlossary}
                  canEditHint={canEditHint}
                  canToggleOverlapMute={canToggleOverlapMute}
                  canToggleOverlapKeepFull={canToggleOverlapKeepFull}
                  markerPrefs={markerPrefs}
                  callbacks={callbacks}
                  onInspectCutPoint={onInspectCutPoint}
                  onInspectBleepRun={onInspectBleepRun}
                  onInspectHighlight={onInspectHighlight}
                />
              ) : (
                children
              )}
            </div>
          </div>

          {effectiveDeckPosition === 'top' && (
            <div
              onPointerDown={onStartResizeDeckHeight}
              onDoubleClick={onResetDeckHeight}
              title="上下拖拽调整文本块高度（双击恢复与波形等高）"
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
    </section>
  );
};
