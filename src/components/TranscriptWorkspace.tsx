import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Droplets,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  GripVertical,
  ListTree,
  Maximize2,
  Mic,
  Minimize2,
  RotateCcw,
  Scissors,
  ShieldAlert,
  Sparkles,
  Undo2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { TextEditorModeWorkspace } from './TextEditorModeWorkspace';
import { AccountAuthSession } from '../engine/accountAuth';
import { WechatAuthSession } from '../engine/wechatAuth';
import {
  EditInteractionMode,
  HighlightClip,
  PodcastProjectState,
  SpeakerRole,
  TranscriptBlock,
  TranscriptGroupingMode,
  TranscriptToken,
} from '../types/podcast';
import {
  coalesceChronologicalBlocks,
  formatMmSs,
  OverlapTimelineRegion,
  TimelineComputation,
} from '../engine/timelineEngine';
import { audioPreview } from '../engine/audioPreviewEngine';
import { useActiveBlockId, useActiveTokenId } from '../engine/playheadStore';
import {
  analyzeTranscriptOutlines,
  isSecondaryOverlapShortBlock,
  OutlineSection,
  reorderOutlineSections,
  syncOutlineTitlesToBlocks,
} from '../engine/outlineEngine';

interface TranscriptWorkspaceProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  selectedIds: Set<string>;
  activeBlockId?: string | null;
  activeTokenId?: string | null;
  canUndo?: boolean;
  onSelectToken: (tokenId: string, flatIndex: number, shiftKey: boolean, metaKey: boolean) => void;
  onSelectRange: (startFlatIndex: number, endFlatIndex: number, additive: boolean) => void;
  onClearSelection: () => void;
  onSeekToSec: (sec: number) => void;
  onFocusWaveformBlock?: (
    startSec: number,
    endSec: number,
    speakerId: string,
    anchorSec?: number,
    preserveHigherZoom?: boolean
  ) => void;
  onSetGroupingMode: (mode: TranscriptGroupingMode) => void;
  onSetSpeakerFilter: (speakerId: string) => void;
  onSetInteractionMode: (mode: EditInteractionMode) => void;
  onToggleHideDeleted: () => void;
  onRippleDeleteSelected: () => void;
  onMuteTrackSelected: () => void;
  onBleepSelected: () => void;
  onAddSelectedToHighlight: () => void;
  onCancelDuckingSelected?: () => void;
  onRestoreTokens: (tokenIds: string[]) => void;
  onShortenSilence: (tokenId: string) => void;
  onAcceptAllAiCorrections: () => void;
  onApplyManualCorrection: (tokenId: string, newText: string, saveToGlossary: boolean) => void;
  onCleanSpeakerFillers: (speakerId: string) => void;
  onCompressSpeakerSilence: (speakerId: string) => void;
  onCleanMouthClicks?: (speakerId?: string) => void;
  onToggleRetakeExpand: (blockId: string) => void;
  onToggleOverlapMute: (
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
  onWaveformCutAction?: (
    startSec: number,
    endSec: number,
    action: 'ripple_all' | 'mute_lane' | 'mute_other_lanes' | 'bleep_range' | 'add_highlight' | 'cancel_ducking',
    targetSpeakerId?: string
  ) => void;
  onUndo?: () => void;
  onResetAllEdits: () => void;
  onRetranscribe?: () => void;
  onOpenTranscriptOptimize?: () => void;
  onOpenSubtitleCorrection?: () => void;
  onDropSubtitleFile?: (file: File) => void;
  onRenameSpeakerTrack?: (trackId: string, newName?: string, newRole?: SpeakerRole) => void;
  onReorderBlocks?: (newBlocks: TranscriptBlock[]) => void;
  onOpenShownotes?: (tab?: 'summary' | 'guests' | 'timeline' | 'activity' | 'benefits') => void;
  onDeleteTokenIds?: (tokenIds: string[]) => void;
  onSeekToHighlight?: (hl: HighlightClip) => void;
  onRemoveHighlight?: (id: string) => void;
  onUpdateState?: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onAiAutoFillHighlights?: () => void;
  onCopyQuotes?: () => void;
  onNotify?: (msg: string) => void;
  onOpenHighlightEditModal?: (hl: HighlightClip) => void;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onSeekAndPlay?: (sec: number) => void;
  onChangePlaybackRate?: (rate: number) => void;
  onToggleAutoCruise?: () => void;
  accountSession?: AccountAuthSession | null;
  onJumpToMultitrackSpan?: (startSec: number, endSec: number, speakerId?: string) => void;
  wechatSession?: WechatAuthSession | null;
  onOpenWechatLogin?: () => void;
}

const EMPTY_TOKEN_SET = new Set<string>();

interface BlockTokenCallbacks {
  flatIndexById: Record<string, number>;
  dragSelectRef: React.MutableRefObject<{
    active: boolean;
    moved: boolean;
    anchorIdx: number;
    additive: boolean;
  }>;
  lastClickedIdxRef: React.MutableRefObject<number | null>;
  seekToTokenId: (tokenId?: string) => void;
  seekToRangeStart: (idxA: number, idxB: number) => void;
  onSelectToken: (tokenId: string, flatIndex: number, shiftKey: boolean, metaKey: boolean) => void;
  onSelectRange: (startFlatIndex: number, endFlatIndex: number, additive: boolean) => void;
  onRestoreTokens: (tokenIds: string[]) => void;
  onShortenSilence: (tokenId: string) => void;
  openEditorForToken: (tok: TranscriptToken) => void;
}

interface BlockTokenStreamProps {
  tokens: TranscriptToken[];
  speakerId: string;
  hideDeleted: boolean;
  interactionMode: EditInteractionMode;
  blockActiveTokenId: string | null;
  blockSelectionKey: string;
  overlapRangesKey?: string;
  callbacksRef: React.MutableRefObject<BlockTokenCallbacks>;
  isCompact?: boolean;
}

const ASCII_ALNUM_END_RE = /[A-Za-z0-9]$/;
const ASCII_ALNUM_START_RE = /^[A-Za-z0-9]/;

const BlockTokenStream: React.FC<BlockTokenStreamProps> = React.memo(
  ({
    tokens,
    speakerId,
    hideDeleted,
    interactionMode,
    blockActiveTokenId,
    blockSelectionKey,
    overlapRangesKey,
    callbacksRef,
    isCompact = true,
  }) => {
    const selectedSet = useMemo(
      () => (blockSelectionKey ? new Set(blockSelectionKey.split(',')) : EMPTY_TOKEN_SET),
      [blockSelectionKey]
    );

    const parsedOverlaps = useMemo(() => {
      if (!overlapRangesKey) return [] as Array<{ startMs: number; endMs: number; secName: string }>;
      return overlapRangesKey.split('|').map((part) => {
        const [s, e, ...nameParts] = part.split(':');
        return {
          startMs: Number(s) || 0,
          endMs: Number(e) || 0,
          secName: nameParts.join(':') || '副轨',
        };
      });
    }, [overlapRangesKey]);

    const elements: React.ReactNode[] = [];
    let i = 0;
    let prevWordEndedAsciiAlnum = false;

    while (i < tokens.length) {
      const tok = tokens[i];

      if (tok.deleted) {
        const deletedGroup: TranscriptToken[] = [];
        while (i < tokens.length && tokens[i].deleted) {
          deletedGroup.push(tokens[i]);
          i++;
        }
        if (hideDeleted) {
          continue;
        }
        prevWordEndedAsciiAlnum = false;

        const groupIds = deletedGroup.map((d) => d.id);
        const groupDur = deletedGroup.reduce((s, d) => s + d.origDurationSec, 0);
        const rawHiddenText = deletedGroup
          .map((d) => (d.type === 'silence' ? `[空白]` : d.text))
          .join('');
        const wasWaveCut = deletedGroup.some((d) => d.cutByWaveform);

        elements.push(
          <span
            key={`del_grp_${deletedGroup[0].id}`}
            data-transcript-token="1"
            className={`inline-flex items-center gap-1 ${
              isCompact ? 'px-1 py-0 mx-0.5 text-[11px] leading-4' : 'px-1.5 py-0 mx-0.5 text-xs leading-5'
            } rounded bg-red-500/15 text-red-400 border border-red-500/30 align-baseline`}
            title={`已隐藏原文字：「${rawHiddenText || '停顿空白'}」(${groupDur.toFixed(2)}s)`}
          >
            <button
              onClick={() => audioPreview.playSpliceAudition(speakerId)}
              className="hover:text-white cursor-pointer"
            >
              ✂ {wasWaveCut ? '波形切口' : `已删${deletedGroup.length}项`} ({groupDur.toFixed(1)}s)🔊
            </button>
            <button
              onClick={() => callbacksRef.current.onRestoreTokens(groupIds)}
              title="恢复此段已删除的文字与音频"
              className="text-zinc-300 hover:text-emerald-400 cursor-pointer pl-0.5 font-semibold"
            >
              ↺恢复
            </button>
          </span>
        );
        continue;
      }

      i++;
      const idx = callbacksRef.current.flatIndexById[tok.id] ?? 0;
      const isSelected = selectedSet.has(tok.id);
      const isActivePlayhead = blockActiveTokenId === tok.id;

      if (tok.bleeped) {
        prevWordEndedAsciiAlnum = false;
        elements.push(
          <span
            key={tok.id}
            data-transcript-token="1"
            onClick={(e) => {
              audioPreview.playBleepTone();
              callbacksRef.current.seekToTokenId(tok.id);
              callbacksRef.current.lastClickedIdxRef.current = idx;
              callbacksRef.current.onSelectToken(tok.id, idx, e.shiftKey, e.metaKey || e.ctrlKey);
            }}
            title="全轨已叠加 1kHz 哔声遮盖防串音泄密，节目摘要已同步打码（单击跳转播放进度条）"
            className={`inline-flex items-center ${
              isCompact ? 'px-1 py-0 mx-0.5 text-[11px] leading-4' : 'px-1.5 py-0 mx-0.5 text-xs leading-5'
            } rounded border align-baseline font-semibold cursor-pointer ${
              isSelected
                ? 'bg-blue-500/45 border-blue-400/70 text-white'
                : isActivePlayhead
                ? 'bg-amber-500/30 border-amber-400/70 text-amber-100'
                : 'bg-amber-500/20 border-amber-500/50 text-amber-300'
            }`}
          >
            🚨 [哔——已消音]
          </span>
        );
        continue;
      }

      if (tok.trackMuted && tok.type !== 'silence') {
        prevWordEndedAsciiAlnum = false;
        if (hideDeleted) {
          elements.push(
            <span
              key={tok.id}
              data-transcript-token="1"
              onClick={() => callbacksRef.current.onRestoreTokens([tok.id])}
              title={`单轨已静音（原文字「${tok.text}」已隐藏，点击恢复）`}
              className={`inline-flex items-center ${
                isCompact ? 'px-1 py-0 mx-0.5 text-[11px] leading-4' : 'px-1.5 py-0 mx-0.5 text-xs leading-5'
              } rounded border border-dashed border-zinc-700 text-zinc-500 align-baseline cursor-pointer hover:border-zinc-500`}
            >
              🔇 单轨静音 ↺
            </span>
          );
        } else {
          elements.push(
            <span
              key={tok.id}
              data-transcript-token="1"
              onClick={() => callbacksRef.current.onRestoreTokens([tok.id])}
              title="单轨已静音填充环境底噪，全局多轨总时长不变（点击恢复）"
              className={`inline-flex items-center ${
                isCompact ? 'px-1 py-0 mx-0.5 text-[11px] leading-4' : 'px-1.5 py-0 mx-0.5 text-xs leading-5'
              } rounded border border-dashed border-zinc-700 text-zinc-500 line-through align-baseline cursor-pointer hover:border-zinc-500`}
            >
              🔇 {tok.text}
            </span>
          );
        }
        continue;
      }

      if (tok.type === 'silence') {
        prevWordEndedAsciiAlnum = false;
        const isCleanedPause = Boolean(tok.mouthClickCleaned && tok.trackMuted);
        elements.push(
          <span
            key={tok.id}
            data-transcript-token="1"
            onMouseDown={(e) => {
              if (e.button !== 0 || interactionMode === 'text_proofread') return;
              if (e.altKey) {
                callbacksRef.current.seekToTokenId(tok.id);
                return;
              }
              if (e.shiftKey) return;
              callbacksRef.current.dragSelectRef.current = {
                active: true,
                moved: false,
                anchorIdx: idx,
                additive: e.metaKey || e.ctrlKey,
              };
            }}
            onMouseEnter={() => {
              if (callbacksRef.current.dragSelectRef.current.active) {
                callbacksRef.current.dragSelectRef.current.moved = true;
                callbacksRef.current.onSelectRange(
                  callbacksRef.current.dragSelectRef.current.anchorIdx,
                  idx,
                  callbacksRef.current.dragSelectRef.current.additive
                );
              }
            }}
            onClick={(e) => {
              if (e.altKey) return;
              const cb = callbacksRef.current;
              if (cb.dragSelectRef.current.moved) {
                cb.dragSelectRef.current.moved = false;
                cb.seekToRangeStart(cb.dragSelectRef.current.anchorIdx, idx);
                cb.lastClickedIdxRef.current = idx;
                return;
              }
              if (e.shiftKey && cb.lastClickedIdxRef.current !== null) {
                cb.seekToRangeStart(cb.lastClickedIdxRef.current, idx);
              } else if (!e.metaKey && !e.ctrlKey) {
                cb.seekToTokenId(tok.id);
              }
              cb.lastClickedIdxRef.current = idx;
              cb.onSelectToken(tok.id, idx, e.shiftKey, e.metaKey || e.ctrlKey);
            }}
            onDoubleClick={() => callbacksRef.current.onShortenSilence(tok.id)}
            title={
              isCleanedPause
                ? '已净音气口胶囊：该停顿内的口水音/咂嘴杂音已自动静音消除（双击缩短至 0.45s）'
                : '空白停顿胶囊：单击跳转进度条并选中（按 Delete 删除），双击直接缩短至 0.45s 自然气口'
            }
            className={`inline-flex items-center gap-0.5 ${
              isCompact ? 'px-1 py-0 mx-0.5 text-[10px] leading-4' : 'px-1.5 py-0 mx-0.5 text-[11px] leading-5'
            } rounded-full border cursor-pointer transition-colors select-none align-baseline ${
              isSelected
                ? 'bg-blue-500/45 border-blue-400/70 text-white'
                : isActivePlayhead
                ? 'bg-amber-500/25 border-amber-400/70 text-amber-100'
                : isCleanedPause
                ? 'bg-teal-500/15 border-teal-500/40 text-teal-300 hover:border-teal-400'
                : 'bg-zinc-800/85 border-zinc-700/85 text-zinc-400 hover:border-zinc-500'
            }`}
          >
            {isCleanedPause
              ? `💧 ${tok.durationSec.toFixed(2)}s`
              : `⏸ ${tok.durationSec.toFixed(2)}s`}
          </span>
        );
        continue;
      }

      if (tok.type === 'laughter') {
        prevWordEndedAsciiAlnum = false;
        elements.push(
          <span
            key={tok.id}
            data-transcript-token="1"
            onClick={(e) => {
              const cb = callbacksRef.current;
              if (e.shiftKey && cb.lastClickedIdxRef.current !== null) {
                cb.seekToRangeStart(cb.lastClickedIdxRef.current, idx);
              } else if (!e.metaKey && !e.ctrlKey) {
                cb.seekToTokenId(tok.id);
              }
              cb.lastClickedIdxRef.current = idx;
              cb.onSelectToken(tok.id, idx, e.shiftKey, e.metaKey || e.ctrlKey);
            }}
            className={`inline-flex items-center ${
              isCompact ? 'px-1 py-0 mx-0.5 text-[11px] leading-4' : 'px-1.5 py-0 mx-0.5 text-xs leading-5'
            } rounded border cursor-pointer transition-colors select-none align-baseline ${
              isSelected
                ? 'bg-blue-500/45 border-blue-400/70 text-white'
                : isActivePlayhead
                ? 'bg-amber-500/25 border-amber-400/70 text-amber-100'
                : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
            }`}
          >
            {tok.text}
          </span>
        );
        continue;
      }

      // Natural continuous prose spacing: zero gap between CJK tokens, single space only between two ASCII words
      const needsAsciiSpace =
        prevWordEndedAsciiAlnum && ASCII_ALNUM_START_RE.test(tok.text);
      prevWordEndedAsciiAlnum = ASCII_ALNUM_END_RE.test(tok.text);

      const matchedOverlap =
        parsedOverlaps.length > 0
          ? parsedOverlaps.find(
              (ov) =>
                Math.min(tok.sourceEndMs, ov.endMs) - Math.max(tok.sourceStartMs, ov.startMs) >= 40
            )
          : undefined;

      const hasPendingTypo = Boolean(tok.aiSuggestedText && tok.text !== tok.aiSuggestedText);
      // Pure background-color highlight on selection & playhead — zero ring, zero border box, zero width jitter!
      const cls = [
        isCompact
          ? 'inline p-0 text-[13.5px] leading-[1.5] cursor-pointer transition-colors select-none'
          : 'inline p-0 text-[15.5px] leading-[1.72] cursor-pointer transition-colors select-none',
        tok.fillerTag === 'pure' ? 'token-filler-wavy text-amber-200/95' : 'text-zinc-100',
        hasPendingTypo ? 'token-typo-dotted' : '',
        tok.correctedStatus ? 'token-corrected-solid' : '',
        tok.sensitiveHint
          ? 'border-b border-dashed border-amber-400'
          : matchedOverlap && !isSelected
          ? 'border-b border-violet-400/65'
          : '',
        isSelected
          ? isActivePlayhead
            ? 'bg-blue-500/55 text-amber-100'
            : 'bg-blue-500/45 text-white'
          : isActivePlayhead
          ? 'bg-amber-500/28 text-amber-100'
          : matchedOverlap
          ? 'bg-violet-500/10 hover:bg-zinc-800/85'
          : 'hover:bg-zinc-800/75',
      ]
        .filter(Boolean)
        .join(' ');

      const overlapTip = matchedOverlap
        ? ` · 🔀 与副轨「${matchedOverlap.secName}」语音重合（默认已降低副轨音量）`
        : '';
      const tooltip = hasPendingTypo
        ? `疑似同音错别字（AI建议改为「${tok.aiSuggestedText}」），单击跳转进度条，双击无损改字不伤音频${overlapTip}`
        : tok.fillerTag === 'pure'
        ? `AI识别：纯语流口癖（单击跳转进度条，可一键安全清理并隐藏）${overlapTip}`
        : tok.fillerTag === 'semantic_keep'
        ? `AI识别：语义实词（单击跳转进度条，自动锁定保护）${overlapTip}`
        : `${tok.durationSec.toFixed(2)}s · 单击直接跳转播放进度条 · 滑选修改背景色后按 Delete 删除 · 双击改错字${overlapTip}`;

      elements.push(
        <span
          key={tok.id}
          data-transcript-token="1"
          data-token-id={tok.id}
          data-token-flat-idx={idx}
          title={tooltip}
          onMouseDown={(e) => {
            if (e.button !== 0 || interactionMode === 'text_proofread') return;
            if (e.altKey) {
              callbacksRef.current.seekToTokenId(tok.id);
              return;
            }
            if (e.shiftKey) return;
            callbacksRef.current.dragSelectRef.current = {
              active: true,
              moved: false,
              anchorIdx: idx,
              additive: e.metaKey || e.ctrlKey,
            };
          }}
          onMouseEnter={() => {
            if (callbacksRef.current.dragSelectRef.current.active) {
              callbacksRef.current.dragSelectRef.current.moved = true;
              callbacksRef.current.onSelectRange(
                callbacksRef.current.dragSelectRef.current.anchorIdx,
                idx,
                callbacksRef.current.dragSelectRef.current.additive
              );
            }
          }}
          onClick={(e) => {
            if (e.altKey) return;
            const cb = callbacksRef.current;
            if (interactionMode === 'text_proofread') {
              cb.seekToTokenId(tok.id);
              cb.openEditorForToken(tok);
              return;
            }
            if (cb.dragSelectRef.current.moved) {
              cb.dragSelectRef.current.moved = false;
              cb.seekToRangeStart(cb.dragSelectRef.current.anchorIdx, idx);
              cb.lastClickedIdxRef.current = idx;
              return;
            }
            if (e.shiftKey && cb.lastClickedIdxRef.current !== null) {
              cb.seekToRangeStart(cb.lastClickedIdxRef.current, idx);
            } else if (!e.metaKey && !e.ctrlKey) {
              cb.seekToTokenId(tok.id);
            }
            cb.lastClickedIdxRef.current = idx;
            cb.onSelectToken(tok.id, idx, e.shiftKey, e.metaKey || e.ctrlKey);
          }}
          onDoubleClick={() => callbacksRef.current.openEditorForToken(tok)}
          className={cls}
        >
          {needsAsciiSpace ? ` ${tok.text}` : tok.text}
          {tok.subwordTrimmed && (
            <span className="text-blue-400 font-mono text-[11px] ml-0.5 align-baseline" title="波形亚字级边界修剪">
              ⚡
            </span>
          )}
        </span>
      );
    }

    return <>{elements}</>;
  }
);

export const TranscriptWorkspace: React.FC<TranscriptWorkspaceProps> = React.memo(
  ({
    state,
    timeline,
    selectedIds,
    activeBlockId: activeBlockIdProp,
    activeTokenId: activeTokenIdProp,
    canUndo,
    onSelectToken,
    onSelectRange,
    onClearSelection,
    onSeekToSec,
    onFocusWaveformBlock,
    onSetGroupingMode,
    onSetSpeakerFilter,
    onSetInteractionMode,
    onToggleHideDeleted,
    onRippleDeleteSelected,
    onMuteTrackSelected,
    onBleepSelected,
    onAddSelectedToHighlight,
    onRestoreTokens,
    onShortenSilence,
    onAcceptAllAiCorrections,
    onApplyManualCorrection,
    onCleanSpeakerFillers,
    onCompressSpeakerSilence,
    onCleanMouthClicks,
    onToggleRetakeExpand,
    onToggleOverlapMute,
    onToggleOverlapKeepFull,
    onCancelDuckingSelected,
    onWaveformCutAction,
    onUndo,
    onResetAllEdits,
    onRetranscribe,
    onOpenTranscriptOptimize,
    onOpenSubtitleCorrection,
    onDropSubtitleFile,
    onRenameSpeakerTrack,
    onReorderBlocks,
    onOpenShownotes,
    onDeleteTokenIds,
    onSeekToHighlight,
    onRemoveHighlight,
    onUpdateState,
    onAiAutoFillHighlights,
    onCopyQuotes,
    onNotify,
    onOpenHighlightEditModal,
    isPlaying = false,
    onTogglePlay,
    onSeekAndPlay,
    onChangePlaybackRate,
    onToggleAutoCruise,
    accountSession = null,
    onJumpToMultitrackSpan,
    wechatSession = null,
    onOpenWechatLogin,
  }) => {
    // 口水词过滤开关状态
    const [hideFillerWords, setHideFillerWords] = useState<boolean>(false);

    const stableToggleHideFillerWords = useCallback(() => {
      setHideFillerWords((v) => !v);
    }, []);

    const stableOpenAiTimeline = useCallback(() => {
      onOpenShownotes?.('timeline');
    }, [onOpenShownotes]);

    const hideDeleted = state.hideDeletedTokens !== false;

    return (
      <main
        onDragOver={(e) => {
          if (onDropSubtitleFile) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!onDropSubtitleFile) return;
          const f = e.dataTransfer.files?.[0];
          if (!f) return;
          const lower = f.name.toLowerCase();
          if (
            /\.(srt|vtt|ass|ssa|lrc|txt|md|bcc|json)$/i.test(lower) &&
            !lower.endsWith('.podcraft')
          ) {
            e.preventDefault();
            onDropSubtitleFile(f);
          }
        }}
        className="flex-1 min-w-0 bg-zinc-950 flex flex-col h-full min-h-0 overflow-hidden"
      >
        {/* 文档视图：只保留自然段成稿，不能改字 */}
        <TextEditorModeWorkspace
          state={state}
          timeline={timeline}
          hideDeleted={hideDeleted}
          hideFillerWords={hideFillerWords}
          onToggleHideFillerWords={stableToggleHideFillerWords}
          onSeekToSec={onSeekToSec}
          onFocusWaveformBlock={onFocusWaveformBlock}
          onApplyManualCorrection={onApplyManualCorrection}
          onRenameSpeakerTrack={onRenameSpeakerTrack}
          onAddSelectedToHighlight={onAddSelectedToHighlight}
          onDeleteTokenIds={onDeleteTokenIds}
          onRestoreTokens={onRestoreTokens}
          onToggleHideDeleted={onToggleHideDeleted}
          onRetranscribe={onRetranscribe}
          onOpenTranscriptOptimize={onOpenTranscriptOptimize}
          onOpenAiTimeline={stableOpenAiTimeline}
          onSeekToHighlight={onSeekToHighlight}
          onRemoveHighlight={onRemoveHighlight}
          onUpdateState={onUpdateState}
          onAiAutoFillHighlights={onAiAutoFillHighlights}
          onCopyQuotes={onCopyQuotes}
          onNotify={onNotify}
          onOpenHighlightEditModal={onOpenHighlightEditModal}
          isPlaying={isPlaying}
          onTogglePlay={onTogglePlay}
          onSeekAndPlay={onSeekAndPlay}
          onChangePlaybackRate={onChangePlaybackRate}
          onToggleAutoCruise={onToggleAutoCruise}
          accountSession={accountSession}
          onJumpToMultitrackSpan={onJumpToMultitrackSpan}
          wechatSession={wechatSession}
          onOpenWechatLogin={onOpenWechatLogin}
        />
      </main>
    );
  }
);
