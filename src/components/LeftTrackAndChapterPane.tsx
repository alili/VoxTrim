import React, { useEffect, useMemo, useRef, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileAudio,
  FileJson,
  Fingerprint,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Headphones,
  Layers,
  Library,
  Loader2,
  Mic,
  Music,
  PanelLeftClose,
  Pause,
  Pencil,
  Play,
  Plus,
  Quote,
  Radio,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import {
  copyTextToClipboard,
  isTauriRuntime,
  revealPathInFileManager,
} from '../engine/tauriBridge';
import {
  AuxAudioSlot,
  BgmClipItem,
  BgmTrackAsset,
  DocumentProofreadAnnotation,
  HighlightClip,
  HighlightMuteInterval,
  PodcastProjectState,
  SpeakerRole,
} from '../types/podcast';
import { resolveEffectiveAnnotationStatus } from '../engine/documentEditorHelpers';
import {
  computeBgmClipDurationSec,
  formatMmSs,
  resolveColdOpenClipWindows,
  resolveEffectiveBgmClips,
  resolveEffectiveHighlightGapSec,
} from '../engine/timelineEngine';
import { audioPreview } from '../engine/audioPreviewEngine';
import { reorderItems, resolveTrackDisplayFileName } from '../engine/trackOrder';

const formatSecHms = (totalSec: number): string => {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};

const HmsPositionInputs: React.FC<{
  valueSec: number;
  onChangeSec: (nextSec: number) => void;
}> = ({ valueSec, onChangeSec }) => {
  const total = Math.max(0, valueSec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Number((total % 60).toFixed(1));

  const commitParts = (nh: number, nm: number, ns: number) => {
    const clampedH = Math.max(0, Math.min(99, Math.floor(nh)));
    const clampedM = Math.max(0, Math.min(59, Math.floor(nm)));
    const clampedS = Math.max(0, Math.min(59.9, ns));
    onChangeSec(Number((clampedH * 3600 + clampedM * 60 + clampedS).toFixed(1)));
  };

  return (
    <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono bg-zinc-900/80 border border-zinc-800 rounded px-2 py-1">
      <span className="text-zinc-400 shrink-0">位置 (时:分:秒)</span>
      <div className="flex items-center gap-0.5 text-cyan-200">
        <input
          type="number"
          min={0}
          max={99}
          value={h}
          onChange={(e) => commitParts(Number(e.target.value) || 0, m, s)}
          aria-label="小时"
          className="w-7 bg-zinc-950/90 border border-zinc-700/80 rounded px-0.5 text-center focus:outline-none focus:border-cyan-400"
        />
        <span className="text-zinc-500">:</span>
        <input
          type="number"
          min={0}
          max={59}
          value={m}
          onChange={(e) => commitParts(h, Number(e.target.value) || 0, s)}
          aria-label="分钟"
          className="w-7 bg-zinc-950/90 border border-zinc-700/80 rounded px-0.5 text-center focus:outline-none focus:border-cyan-400"
        />
        <span className="text-zinc-500">:</span>
        <input
          type="number"
          min={0}
          max={59.9}
          step={0.5}
          value={s}
          onChange={(e) => commitParts(h, m, Number(e.target.value) || 0)}
          aria-label="秒"
          className="w-10 bg-zinc-950/90 border border-zinc-700/80 rounded px-0.5 text-center focus:outline-none focus:border-cyan-400"
        />
      </div>
    </div>
  );
};

const BgmTrimSlider: React.FC<{
  fileDurationSec: number;
  sourceStartSec: number;
  sourceEndSec: number;
  onCommit: (next: { sourceStartSec: number; sourceEndSec: number; customDurationSec: number }) => void;
}> = ({ fileDurationSec, sourceStartSec, sourceEndSec, onCommit }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: 'left' | 'right' | 'move';
    startClientX: number;
    origStart: number;
    origEnd: number;
    trackW: number;
  } | null>(null);
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null);
  const draftRef = useRef<{ start: number; end: number } | null>(null);

  const safeDur = Math.max(1, fileDurationSec);
  const effStart = draft ? draft.start : Math.max(0, Math.min(safeDur - 0.5, sourceStartSec));
  const effEnd = draft ? draft.end : Math.max(effStart + 0.5, Math.min(safeDur, sourceEndSec));
  const lenSec = Math.max(0.5, effEnd - effStart);
  const leftPct = (effStart / safeDur) * 100;
  const widthPct = Math.max(2, ((effEnd - effStart) / safeDur) * 100);

  const startDrag = (mode: 'left' | 'right' | 'move', e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startClientX: e.clientX,
      origStart: effStart,
      origEnd: effEnd,
      trackW: rect.width,
    };
    const initDraft = { start: effStart, end: effEnd };
    draftRef.current = initDraft;
    setDraft(initDraft);
  };

  const handleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const deltaSec = ((e.clientX - d.startClientX) / d.trackW) * safeDur;
    let ns = d.origStart;
    let ne = d.origEnd;
    if (d.mode === 'left') {
      ns = Math.max(0, Math.min(d.origEnd - 0.5, d.origStart + deltaSec));
    } else if (d.mode === 'right') {
      ne = Math.min(safeDur, Math.max(d.origStart + 0.5, d.origEnd + deltaSec));
    } else {
      const span = d.origEnd - d.origStart;
      ns = Math.max(0, Math.min(safeDur - span, d.origStart + deltaSec));
      ne = ns + span;
    }
    const nextDraft = { start: Number(ns.toFixed(1)), end: Number(ne.toFixed(1)) };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    const latest = draftRef.current ?? draft;
    draftRef.current = null;
    setDraft(null);
    if (latest) {
      const dur = Number(Math.max(0.5, latest.end - latest.start).toFixed(1));
      onCommit({
        sourceStartSec: latest.start,
        sourceEndSec: latest.end,
        customDurationSec: dur,
      });
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
        <span>
          起止 <span className="text-zinc-200">{formatSecHms(effStart)}</span> ~{' '}
          <span className="text-zinc-200">{formatSecHms(effEnd)}</span>
        </span>
        <span className="text-cyan-300 font-semibold">长度 {lenSec.toFixed(1)}s</span>
      </div>
      <div
        ref={trackRef}
        className="relative h-6 rounded bg-zinc-950/90 border border-zinc-800 overflow-hidden select-none"
        title="拖动左右抓手调整起止和长度，拖动中间可平移截取窗口"
      >
        <div
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          onPointerDown={(e) => startDrag('move', e)}
          onPointerMove={handleMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          className="absolute inset-y-0 bg-cyan-500/20 border-y border-cyan-400/70 cursor-grab active:cursor-grabbing flex items-center justify-between"
        >
          {/* 左抓手 */}
          <div
            onPointerDown={(e) => startDrag('left', e)}
            onPointerMove={handleMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            title="拖动左抓手调整截取起点与长度"
            className="h-full w-2.5 bg-cyan-400 hover:bg-amber-300 cursor-col-resize flex items-center justify-center shrink-0"
          >
            <span className="w-[1px] h-3 bg-zinc-950 rounded-full" />
          </div>
          {/* 右抓手 */}
          <div
            onPointerDown={(e) => startDrag('right', e)}
            onPointerMove={handleMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            title="拖动右抓手调整截取终点与长度"
            className="h-full w-2.5 bg-cyan-400 hover:bg-amber-300 cursor-col-resize flex items-center justify-center shrink-0"
          >
            <span className="w-[1px] h-3 bg-zinc-950 rounded-full" />
          </div>
        </div>
      </div>
    </div>
  );
};

interface LeftTrackAndChapterPaneProps {
  state: PodcastProjectState;
  onToggleTrackSolo: (trackId: string) => void;
  onToggleTrackMute: (trackId: string) => void;
  onRenameSpeakerTrack: (trackId: string, newName?: string, newRole?: SpeakerRole) => void;
  onDeleteTrack?: (trackId: string) => void;
  onSeekToHighlight: (hl: HighlightClip) => void;
  onRemoveHighlight: (highlightId: string) => void;
  onAiAutoFillHighlights: () => void;
  onCopyQuotes: () => void;
  onOpenImportModal: () => void;
  onImportBgm: (slot: AuxAudioSlot) => void;
  onAddBgmClip?: () => void;
  onSeekToSec?: (sec: number) => void;
  onToggleBgmEnabled: (slot: AuxAudioSlot) => void;
  onRemoveBgm: (slot: AuxAudioSlot) => void;
  onOpenGlobalAuxLibrary?: (slot: AuxAudioSlot) => void;
  onSaveSlotToGlobalLibrary?: (slot: AuxAudioSlot) => void;
  onUpdateState: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onNotify: (msg: string) => void;
  onCollapsePane?: () => void;
  onOpenHighlightEditModal?: (hl: HighlightClip) => void;
  onOpenIntroEditor?: () => void;
  savedVoiceprintCount?: number;
  enrollingTrackId?: string | null;
  identifyingVoiceprints?: boolean;
  recalibratingLoudness?: boolean;
  onRecalibrateTrackLoudness?: () => void;
  onOpenVoiceprintLibrary?: () => void;
  onEnrollTrackVoiceprint?: (trackId: string) => void;
  onIdentifyTracksByVoiceprint?: () => void;
  onConfirmProofreadHighlight?: (annotation: DocumentProofreadAnnotation) => void;
  onDismissProofreadAnnotation?: (annotationId: string) => void;
}

export const LeftTrackAndChapterPane: React.FC<LeftTrackAndChapterPaneProps> = React.memo(({
  state,
  onToggleTrackSolo,
  onToggleTrackMute,
  onRenameSpeakerTrack,
  onDeleteTrack,
  onSeekToHighlight,
  onRemoveHighlight,
  onAiAutoFillHighlights,
  onCopyQuotes,
  onOpenImportModal,
  onImportBgm,
  onAddBgmClip,
  onSeekToSec,
  onToggleBgmEnabled,
  onRemoveBgm,
  onOpenGlobalAuxLibrary,
  onSaveSlotToGlobalLibrary,
  onUpdateState,
  onNotify,
  onCollapsePane,
  onOpenHighlightEditModal,
  onOpenIntroEditor,
  savedVoiceprintCount = 0,
  enrollingTrackId = null,
  identifyingVoiceprints = false,
  recalibratingLoudness = false,
  onRecalibrateTrackLoudness,
  onOpenVoiceprintLibrary,
  onEnrollTrackVoiceprint,
  onIdentifyTracksByVoiceprint,
  onConfirmProofreadHighlight,
  onDismissProofreadAnnotation,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const pendingHls = useMemo(
    () =>
      (state.documentAnnotations ?? []).filter(
        (ann) =>
          ann.kind === 'suggest_highlight' &&
          resolveEffectiveAnnotationStatus(ann, state.blocks, state.highlights) === 'pending'
      ),
    [state.documentAnnotations, state.blocks, state.highlights]
  );
  const totalHighlightsDurationSec = useMemo(
    () =>
      state.highlights.reduce(
        (sum, hl) => sum + Math.max(0, hl.durationSec || 0),
        0
      ),
    [state.highlights]
  );
  const [openSections, setOpenSections] = useState<{
    files: boolean;
    bgm: boolean;
    quotes: boolean;
  }>({
    files: true,
    bgm: true,
    quotes: true,
  });

  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [draftSpeakerName, setDraftSpeakerName] = useState('');
  const [dragTrackIndex, setDragTrackIndex] = useState<number | null>(null);
  const [dragOverTrackIndex, setDragOverTrackIndex] = useState<number | null>(null);
  const [dragIntroItemKey, setDragIntroItemKey] = useState<string | null>(null);
  const [dragOverIntroItemKey, setDragOverIntroItemKey] = useState<string | null>(null);
  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);
  const [trimStartSec, setTrimStartSec] = useState<number>(0);
  const [trimEndSec, setTrimEndSec] = useState<number>(0);
  const [trimText, setTrimText] = useState<string>('');
  const [trimMutedTrackIds, setTrimMutedTrackIds] = useState<string[]>([]);
  const [trimPartiallyMutedRanges, setTrimPartiallyMutedRanges] = useState<HighlightMuteInterval[]>([]);
  const [newPartialMuteTrackId, setNewPartialMuteTrackId] = useState<string>('');
  const [newPartialMuteOffsetStartSec, setNewPartialMuteOffsetStartSec] = useState<number>(0);
  const [newPartialMuteOffsetEndSec, setNewPartialMuteOffsetEndSec] = useState<number>(1);

  const handleMoveTrack = (fromIndex: number, toIndex: number) => {
    onUpdateState((prev) => {
      const nextTracks = reorderItems(prev.tracks, fromIndex, toIndex);
      if (nextTracks === prev.tracks) return prev;
      return { ...prev, tracks: nextTracks };
    });
  };

  const beginEditSpeakerName = (trackId: string, currentName: string) => {
    setEditingTrackId(trackId);
    setDraftSpeakerName(currentName);
  };

  const commitEditSpeakerName = (trackId: string) => {
    const trimmed = draftSpeakerName.trim();
    if (trimmed) {
      onRenameSpeakerTrack(trackId, trimmed);
    }
    setEditingTrackId(null);
  };

  useEffect(() => {
    return () => {
      audioPreview.stopBgmPreview();
    };
  }, []);

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const speakerCount = state.tracks.filter((t) => !t.isRef).length;
  const refCount = state.tracks.filter((t) => t.isRef).length;
  const speakerMap = Object.fromEntries(state.tracks.map((t) => [t.id, t]));

  return (
    <aside className="w-full bg-zinc-900/70 p-3 flex flex-col gap-3 overflow-y-auto overflow-x-hidden h-full min-h-0 select-none">
      {/* ==================== 1. 当前导入的文件与音轨 ==================== */}
      <div>
        <div className="flex items-center justify-between gap-1.5 mb-2">
          <button
            onClick={() => toggleSection('files')}
            className="flex items-center gap-1 min-w-0 text-xs font-semibold uppercase tracking-wider text-zinc-300 hover:text-white cursor-pointer"
          >
            {openSections.files ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            <span className="truncate">
              导入文件与音轨 ({speakerCount} 独立轨{refCount > 0 ? ` + ${refCount} 参考轨` : ''})
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {onOpenVoiceprintLibrary && (
              <button
                type="button"
                onClick={onOpenVoiceprintLibrary}
                title="管理已保存的讯飞声纹发言人特征库"
                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-indigo-600/30 border border-zinc-700 hover:border-indigo-500/50 text-[11px] text-indigo-300 font-medium flex items-center gap-1 cursor-pointer transition"
              >
                <Fingerprint className="w-3 h-3" />
                <span>声纹库{savedVoiceprintCount > 0 ? `(${savedVoiceprintCount})` : ''}</span>
              </button>
            )}
            {onIdentifyTracksByVoiceprint && speakerCount > 0 && savedVoiceprintCount > 0 && (
              <button
                type="button"
                disabled={identifyingVoiceprints}
                onClick={onIdentifyTracksByVoiceprint}
                title="使用已保存讯飞声纹库自动识别当前音轨发言人"
                className="px-1.5 py-0.5 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-[11px] text-indigo-200 font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50 transition"
              >
                {identifyingVoiceprints ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Search className="w-3 h-3" />
                )}
                <span>识人</span>
              </button>
            )}
            <button
              onClick={onOpenImportModal}
              className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-blue-300 font-medium flex items-center gap-1 cursor-pointer transition"
            >
              <FolderPlus className="w-3 h-3" />
              <span>导入/管理</span>
            </button>
            {onCollapsePane && (
              <button
                type="button"
                onClick={onCollapsePane}
                title="收起左侧音轨与素材栏（可拖拽右边缘调整宽度）"
                className="p-1 rounded bg-zinc-800/90 hover:bg-zinc-700 border border-zinc-700 text-zinc-400 hover:text-zinc-100 cursor-pointer transition"
              >
                <PanelLeftClose className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {openSections.files && (
          <div className="space-y-2">
            {state.projectFilePath && (
              <div
                title={state.projectFilePath}
                className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 text-amber-200 font-mono truncate">
                  <FileJson className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    {state.projectFilePath.split(/[/\\]/).pop()}
                  </span>
                </span>
                <span className="text-amber-400/90 shrink-0">工程文件</span>
              </div>
            )}

            <div className="flex items-center justify-between px-1 text-[11px] text-zinc-400">
              <span>
                {state.recordingMode === 'same_room_sync'
                  ? '🏠 同屋录制模式'
                  : '🌐 异地多设备校准'}
              </span>
              <span className="text-emerald-400 font-medium">
                {state.recordingMode === 'same_room_sync' ? '✓ 0ms 等长锁定' : '⚡ GCC-PHAT已对齐'}
              </span>
            </div>

            {state.tracks.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-[11px] bg-zinc-900/70 px-2.5 py-1.5 rounded-lg border border-zinc-800/80">
                <span className={state.loudnessAligned ? 'text-blue-300 font-medium' : 'text-zinc-400'}>
                  {state.loudnessAligned
                    ? '✓ 剪辑各轨已标准化 (-16.0 LUFS)'
                    : '音量标准化已关闭（原始响度）'}
                </span>
                {onRecalibrateTrackLoudness && (
                  <button
                    type="button"
                    disabled={recalibratingLoudness}
                    onClick={onRecalibrateTrackLoudness}
                    title="重新按 ITU-R BS.1770-4 测量各轨响度并统一校准至 -16.0 LUFS"
                    className="px-2 py-0.5 rounded border border-blue-500/35 bg-blue-500/15 text-blue-300 hover:bg-blue-500/25 disabled:opacity-50 text-[10px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer transition"
                  >
                    {recalibratingLoudness ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Volume2 className="w-2.5 h-2.5" />
                    )}
                    <span>{recalibratingLoudness ? '校准中' : '重新校准'}</span>
                  </button>
                )}
              </div>
            )}

            {state.tracks.length === 0 ? (
              <div className="p-3 rounded-lg border border-dashed border-zinc-800 bg-zinc-950/60 text-[11px] text-zinc-500 leading-relaxed text-center">
                暂未导入发言人音轨，点击右上角「导入/管理」选择多轨音频文件
              </div>
            ) : (
              state.tracks.map((tr, trackIdx) => {
                const offsetLabel =
                  state.recordingMode === 'same_room_sync'
                    ? '偏移 0ms'
                    : tr.isRef
                    ? '全局基准时钟'
                    : `校准 ${tr.syncOffsetMs >= 0 ? '+' : ''}${tr.syncOffsetMs}ms`;

                const lufsLabel = tr.isRef
                  ? 'A/B 对照审听轨'
                  : state.loudnessAligned
                  ? `-16.0 LUFS (${tr.autoGainDb >= 0 ? '+' : ''}${tr.autoGainDb.toFixed(1)}dB)`
                  : `${tr.rawLufs.toFixed(1)} LUFS (原始)`;

                const displayFile = resolveTrackDisplayFileName(
                  tr.sourceFilePath || tr.filePath,
                  tr.sourceFileName || tr.name
                );
                const fullPathTooltip = tr.sourceFilePath || tr.filePath || displayFile;
                const canReorder = state.tracks.length > 1 && editingTrackId !== tr.id;
                const isDragOver = dragOverTrackIndex === trackIdx && dragTrackIndex !== trackIdx;

                return (
                  <div
                    key={tr.id}
                    draggable={canReorder}
                    onDragStart={(e) => {
                      if (!canReorder) return;
                      setDragTrackIndex(trackIdx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', tr.id);
                    }}
                    onDragOver={(e) => {
                      if (dragTrackIndex === null) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverTrackIndex !== trackIdx) {
                        setDragOverTrackIndex(trackIdx);
                      }
                    }}
                    onDrop={(e) => {
                      if (dragTrackIndex === null) return;
                      e.preventDefault();
                      handleMoveTrack(dragTrackIndex, trackIdx);
                      setDragTrackIndex(null);
                      setDragOverTrackIndex(null);
                    }}
                      onDragEnd={() => {
                        setDragTrackIndex(null);
                        setDragOverTrackIndex(null);
                      }}
                      onContextMenu={(e) => {
                        const rawPath = tr.sourceFilePath || tr.filePath || '';
                        const items: ContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-tr-${tr.id}`,
                            label: `音轨 · ${tr.name}`,
                            meta: tr.durationMs ? formatMmSs(tr.durationMs / 1000) : undefined,
                          },
                          {
                            type: 'action',
                            id: 'tr-rename',
                            label: '重命名主播/嘉宾…',
                            icon: Pencil,
                            tone: 'primary',
                            onSelect: () => beginEditSpeakerName(tr.id, tr.name),
                          },
                          {
                            type: 'submenu',
                            id: 'tr-role',
                            label: '切换角色',
                            icon: Users,
                            items: (
                              [
                                { id: 'host', label: '主持人' },
                                { id: 'co_host', label: '常驻主播' },
                                { id: 'guest', label: '飞行嘉宾' },
                                { id: 'ref', label: '参考轨' },
                              ] as const
                            ).map((r) => ({
                              type: 'action',
                              id: `tr-role-${r.id}`,
                              label: r.label,
                              checked: tr.role === r.id,
                              onSelect: () => onRenameSpeakerTrack(tr.id, undefined, r.id),
                            })),
                          },
                          { type: 'separator', id: 'sep-tr-1' },
                          {
                            type: 'action',
                            id: 'tr-solo',
                            label: tr.solo ? '取消独奏' : '单轨独奏 (Solo)',
                            icon: Headphones,
                            shortcut: 'S',
                            tone: 'amber',
                            checked: tr.solo,
                            onSelect: () => onToggleTrackSolo(tr.id),
                          },
                          {
                            type: 'action',
                            id: 'tr-mute',
                            label: tr.muted ? '取消静音' : '静音该轨道 (Mute)',
                            icon: VolumeX,
                            shortcut: 'M',
                            tone: 'danger',
                            checked: tr.muted,
                            onSelect: () => onToggleTrackMute(tr.id),
                          },
                        ];
                        if (state.tracks.length > 1) {
                          items.push(
                            {
                              type: 'action',
                              id: 'tr-up',
                              label: '上移音轨',
                              icon: ArrowUp,
                              disabled: trackIdx === 0,
                              onSelect: () => handleMoveTrack(trackIdx, trackIdx - 1),
                            },
                            {
                              type: 'action',
                              id: 'tr-down',
                              label: '下移音轨',
                              icon: ArrowDown,
                              disabled: trackIdx === state.tracks.length - 1,
                              onSelect: () => handleMoveTrack(trackIdx, trackIdx + 1),
                            }
                          );
                        }
                        if (rawPath) {
                          items.push(
                            { type: 'separator', id: 'sep-tr-2' },
                            {
                              type: 'action',
                              id: 'tr-copy-path',
                              label: '复制源文件路径',
                              icon: Copy,
                              onSelect: () => {
                                void copyTextToClipboard(rawPath).then((ok) => {
                                  if (ok) onNotify?.('已复制音轨源文件路径');
                                });
                              },
                            }
                          );
                          if (isTauriRuntime()) {
                            items.push({
                              type: 'action',
                              id: 'tr-reveal',
                              label: '在访达中显示 / 定位文件',
                              icon: FolderOpen,
                              tone: 'primary',
                              onSelect: () => {
                                void revealPathInFileManager(rawPath).then((res) => {
                                  if (!res.ok) onNotify?.(res.error || '定位文件失败');
                                });
                              },
                            });
                          }
                        }
                        if (onEnrollTrackVoiceprint && !tr.isRef) {
                          items.push(
                            { type: 'separator', id: 'sep-tr-3' },
                            {
                              type: 'action',
                              id: 'tr-voiceprint',
                              label: '注册到声纹库',
                              icon: Fingerprint,
                              tone: 'purple',
                              onSelect: () => onEnrollTrackVoiceprint(tr.id),
                            }
                          );
                        }
                        if (onDeleteTrack) {
                          items.push(
                            { type: 'separator', id: 'sep-tr-del' },
                            {
                              type: 'action',
                              id: 'tr-delete',
                              label: '删除该文件与音轨…',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: () => onDeleteTrack(tr.id),
                            }
                          );
                        }
                        openContextMenuFromEvent(e, items);
                      }}
                      className={`p-2.5 rounded-lg border transition ${
                      isDragOver
                        ? 'border-blue-400 ring-1 ring-blue-400/50 bg-blue-500/10'
                        : tr.solo
                        ? 'border-amber-500/60 bg-amber-500/10'
                        : tr.muted
                        ? 'border-zinc-800 bg-zinc-900/40 opacity-65'
                        : 'border-zinc-800 bg-zinc-900'
                    } ${dragTrackIndex === trackIdx ? 'opacity-50' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        {state.tracks.length > 1 && (
                          <span
                            title="拖拽调整音轨顺序"
                            className="text-zinc-500 hover:text-zinc-300 cursor-grab active:cursor-grabbing shrink-0"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </span>
                        )}
                        <span
                          className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                          style={{ backgroundColor: tr.color }}
                        />
                        {editingTrackId === tr.id ? (
                          <div className="flex items-center gap-1 flex-1 min-w-0">
                            <input
                              type="text"
                              value={draftSpeakerName}
                              onChange={(e) => setDraftSpeakerName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitEditSpeakerName(tr.id);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingTrackId(null);
                                }
                              }}
                              onBlur={() => commitEditSpeakerName(tr.id)}
                              autoFocus
                              placeholder="主播/嘉宾姓名..."
                              className="w-full min-w-0 px-1.5 py-0.5 rounded border border-blue-500/70 bg-zinc-950 text-xs font-semibold text-zinc-100 focus:outline-none"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                commitEditSpeakerName(tr.id);
                              }}
                              title="保存嘉宾/主播姓名"
                              className="p-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white shrink-0 cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => beginEditSpeakerName(tr.id, tr.name)}
                              title="点击设置该音轨对应的主播/嘉宾姓名"
                              className="group/name inline-flex items-center gap-1 min-w-0 text-left hover:text-blue-300 cursor-pointer transition"
                            >
                              <span className="text-xs font-semibold text-zinc-100 group-hover/name:text-blue-300 truncate">
                                {tr.name}
                              </span>
                              <Pencil className="w-2.5 h-2.5 text-zinc-500 group-hover/name:text-blue-400 shrink-0" />
                            </button>
                            <select
                              value={tr.role}
                              onChange={(e) =>
                                onRenameSpeakerTrack(
                                  tr.id,
                                  undefined,
                                  e.target.value as SpeakerRole
                                )
                              }
                              title="设置该音轨身份角色（主持人 / 常驻主播 / 飞行嘉宾 / 参考轨）"
                              className="px-1 py-0.5 rounded bg-zinc-950/90 border border-zinc-800 hover:border-zinc-700 text-[10px] text-zinc-300 shrink-0 focus:outline-none cursor-pointer"
                            >
                              <option value="host">主持人</option>
                              <option value="co_host">常驻主播</option>
                              <option value="guest">飞行嘉宾</option>
                              <option value="ref">参考轨</option>
                            </select>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {state.tracks.length > 1 && (
                          <>
                            <button
                              type="button"
                              disabled={trackIdx === 0}
                              onClick={() => handleMoveTrack(trackIdx, trackIdx - 1)}
                              title="上移音轨"
                              className="p-0.5 rounded bg-zinc-800 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={trackIdx === state.tracks.length - 1}
                              onClick={() => handleMoveTrack(trackIdx, trackIdx + 1)}
                              title="下移音轨"
                              className="p-0.5 rounded bg-zinc-800 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => onToggleTrackSolo(tr.id)}
                          title="单轨独奏检听 (Solo)"
                          className={`px-1.5 py-0.5 rounded text-xs font-mono font-bold cursor-pointer ${
                            tr.solo
                              ? 'bg-amber-500 text-zinc-950'
                              : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          S
                        </button>
                        <button
                          onClick={() => onToggleTrackMute(tr.id)}
                          title="静音该轨道 (Mute)"
                          className={`px-1.5 py-0.5 rounded text-xs font-mono font-bold cursor-pointer ${
                            tr.muted
                              ? 'bg-red-500/80 text-white'
                              : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {tr.muted ? <VolumeX className="w-3 h-3 inline" /> : 'M'}
                        </button>
                        {onDeleteTrack && (
                          <button
                            type="button"
                            onClick={() => {
                              if (editingTrackId === tr.id) {
                                setEditingTrackId(null);
                              }
                              onDeleteTrack(tr.id);
                            }}
                            title="删除该文件与音轨（不删磁盘原文件）"
                            className="p-1 rounded bg-zinc-800/80 text-zinc-400 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer transition"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 当前导入的源音频文件名与时长 */}
                    <div
                      title={fullPathTooltip}
                      className="mt-1.5 px-2 py-1 rounded bg-zinc-950/80 border border-zinc-800/80 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0 text-zinc-300 font-mono truncate">
                        <FileAudio className="w-3 h-3 text-blue-400 shrink-0" />
                        <span className="truncate">{displayFile}</span>
                      </span>
                      {tr.durationMs ? (
                        <span className="font-mono text-zinc-500 shrink-0">
                          {formatMmSs(tr.durationMs / 1000)}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-zinc-400 mt-1.5 gap-1.5">
                      <span>{offsetLabel}</span>
                      <div className="flex items-center gap-1.5">
                        {!tr.isRef && onEnrollTrackVoiceprint && tr.filePath && (
                          <button
                            type="button"
                            disabled={enrollingTrackId === tr.id}
                            onClick={() => onEnrollTrackVoiceprint(tr.id)}
                            title={
                              tr.voiceprintFeatureId
                                ? `已关联声纹 (${tr.voiceprintFeatureId})，点击更新特征`
                                : '用当前已确认的发言人提取并保存讯飞声纹特征'
                            }
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition ${
                              tr.voiceprintFeatureId
                                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25'
                                : 'bg-indigo-500/15 border-indigo-500/35 text-indigo-300 hover:bg-indigo-500/25'
                            }`}
                          >
                            {enrollingTrackId === tr.id ? (
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            ) : (
                              <Fingerprint className="w-2.5 h-2.5" />
                            )}
                            <span>
                              {enrollingTrackId === tr.id
                                ? '提取中'
                                : tr.voiceprintFeatureId
                                ? '更新声纹'
                                : '存声纹'}
                            </span>
                          </button>
                        )}
                        <span
                          title={
                            tr.isRef
                              ? '参考对照轨（保持原始响度）'
                              : `原始 ${tr.rawLufs.toFixed(1)} LUFS → 自动补偿 ${tr.autoGainDb >= 0 ? '+' : ''}${tr.autoGainDb.toFixed(1)} dB（目标 -16.0 LUFS）`
                          }
                          className={
                            state.loudnessAligned && !tr.isRef ? 'text-blue-400 font-medium' : ''
                          }
                        >
                          {tr.isRef ? (
                            <span className="inline-flex items-center gap-1">
                              <Headphones className="w-3 h-3" /> {lufsLabel}
                            </span>
                          ) : (
                            lufsLabel
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

          </div>
        )}
      </div>


      {/* ==================== BGM 垫乐栏（等价多段，支持同一 BGM 多次使用与独立截取） ==================== */}
      <div className="border-t border-zinc-800 pt-3">
        <div className="flex items-center justify-between gap-1.5 mb-2">
          <button
            onClick={() => toggleSection('bgm')}
            className="flex items-center gap-1 min-w-0 text-xs font-semibold uppercase tracking-wider text-zinc-300 hover:text-white cursor-pointer"
          >
            {openSections.bgm ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            <Music className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="truncate">BGM 垫乐 ({resolveEffectiveBgmClips(state).length})</span>
          </button>

          {onAddBgmClip && (
            <button
              type="button"
              onClick={onAddBgmClip}
              title="添加一段 BGM 到当前播放游标位置（可添加多个或重复添加同一 BGM）"
              className="px-2 py-0.5 rounded bg-cyan-600/20 hover:bg-cyan-600/35 border border-cyan-500/40 text-cyan-200 text-[10px] font-semibold flex items-center gap-1 cursor-pointer shrink-0 transition"
            >
              <Plus className="w-3 h-3" />
              <span>添加 BGM</span>
            </button>
          )}
        </div>

        {openSections.bgm && (() => {
          const bgmList = resolveEffectiveBgmClips(state);
          const updateBgmClip = (clipId: string, patch: Partial<BgmClipItem>) => {
            onUpdateState((prev) => {
              const current = resolveEffectiveBgmClips(prev);
              return {
                ...prev,
                bgmClips: current.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
                introBgm: null,
                outroBgm: null,
                bgmWavPath: undefined,
              };
            });
          };
          const duplicateBgmClip = (clip: BgmClipItem) => {
            const dur = computeBgmClipDurationSec(clip);
            const nextStart = Number(((clip.startOffsetSec ?? 0) + dur + 2).toFixed(1));
            const cloned: BgmClipItem = {
              ...clip,
              id: `bgm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              startOffsetSec: nextStart,
              enabled: true,
            };
            onUpdateState((prev) => {
              const current = resolveEffectiveBgmClips(prev);
              return {
                ...prev,
                bgmClips: [...current, cloned],
                introBgm: null,
                outroBgm: null,
                bgmWavPath: undefined,
              };
            });
            onNotify(`🎵 已复用添加 BGM「${clip.fileName}」至 @${nextStart.toFixed(1)}s`);
          };
          const removeBgmClip = (clipId: string) => {
            onUpdateState((prev) => {
              const current = resolveEffectiveBgmClips(prev);
              return {
                ...prev,
                bgmClips: current.filter((c) => c.id !== clipId),
                introBgm: null,
                outroBgm: null,
                bgmWavPath: undefined,
              };
            });
            onNotify('🗑️ 已移除该段 BGM');
          };

          if (bgmList.length === 0) {
            return (
              <div className="p-2.5 rounded-lg border border-dashed border-zinc-800 text-[11px] text-zinc-500 text-center bg-zinc-950/40">
                暂无 BGM，点击「+ 添加 BGM」可添加多段或复用同一音乐
              </div>
            );
          }

          return (
            <div className="space-y-1.5">
              {/* 全局默认避让参数 */}
              <div className="px-2 py-1.5 rounded-lg border border-zinc-800/80 bg-zinc-900/60 flex items-center justify-between gap-2 text-[10px]">
                <span className="text-zinc-400 shrink-0" title="有说话声时 BGM 默认压低的音量">
                  默认避让
                </span>
                <input
                  type="range"
                  min={-30}
                  max={0}
                  step={1}
                  value={state.bgmDuckDb}
                  onChange={(e) => {
                    const nextDb = Number(e.target.value);
                    onUpdateState((prev) => ({ ...prev, bgmDuckDb: nextDb }));
                  }}
                  className="flex-1 h-1 accent-cyan-500 cursor-pointer"
                />
                <span className="font-mono text-cyan-300 w-11 text-right shrink-0">
                  {state.bgmDuckDb} dB
                </span>
              </div>

              {bgmList.map((clip, idx) => {
                const startS = Math.max(0, clip.startOffsetSec ?? 0);
                const durS = computeBgmClipDurationSec(clip);
                const fileDur = Math.max(1, clip.durationSec ?? durS);
                const srcStartS = Math.max(0, clip.sourceStartSec ?? 0);
                const srcEndS = Math.max(srcStartS + 0.5, Math.min(fileDur, clip.sourceEndSec ?? fileDur));
                const clipDuckEnabled = clip.duckingEnabled !== false;
                const effClipDuckDb =
                  typeof clip.duckDb === 'number' && Number.isFinite(clip.duckDb)
                    ? clip.duckDb
                    : state.bgmDuckDb;
                const fadeInSecVal = Number(((clip.fadeInMs ?? 800) / 1000).toFixed(1));
                const fadeOutSecVal = Number(((clip.fadeOutMs ?? 800) / 1000).toFixed(1));
                return (
                  <div
                    key={clip.id}
                    onContextMenu={(e) => {
                      const items: ContextMenuItem[] = [
                        {
                          type: 'header',
                          id: `hdr-bgm-${clip.id}`,
                          label: `BGM #${idx + 1} · ${clip.fileName}`,
                          meta: `@${startS.toFixed(1)}s`,
                        },
                        {
                          type: 'action',
                          id: 'bgm-seek',
                          label: '跳转至起始位置',
                          icon: Clock,
                          tone: 'primary',
                          onSelect: () => onSeekToSec?.(startS),
                        },
                        {
                          type: 'action',
                          id: 'bgm-toggle',
                          label: clip.enabled ? '禁用此段 BGM' : '启用此段 BGM',
                          icon: Check,
                          checked: clip.enabled,
                          onSelect: () => updateBgmClip(clip.id, { enabled: !clip.enabled }),
                        },
                        {
                          type: 'action',
                          id: 'bgm-dup',
                          label: '复制出一段新 BGM',
                          icon: Copy,
                          onSelect: () => duplicateBgmClip(clip),
                        },
                      ];
                      if (onOpenIntroEditor) {
                        items.push({
                          type: 'action',
                          id: 'bgm-intro-ed',
                          label: '打开片头精编器…',
                          icon: Music,
                          onSelect: onOpenIntroEditor,
                        });
                      }
                      if (clip.filePath) {
                        const clipPath = clip.filePath;
                        items.push(
                          { type: 'separator', id: 'sep-bgm-1' },
                          {
                            type: 'action',
                            id: 'bgm-copy-path',
                            label: '复制文件路径',
                            icon: Copy,
                            onSelect: () => {
                              void copyTextToClipboard(clipPath).then((ok) => {
                                if (ok) onNotify?.('已复制 BGM 文件路径');
                              });
                            },
                          }
                        );
                        if (isTauriRuntime()) {
                          items.push({
                            type: 'action',
                            id: 'bgm-reveal',
                            label: '在访达中显示 / 定位文件',
                            icon: FolderOpen,
                            onSelect: () => {
                              void revealPathInFileManager(clipPath).then((res) => {
                                if (!res.ok) onNotify?.(res.error || '定位文件失败');
                              });
                            },
                          });
                        }
                      }
                      items.push(
                        { type: 'separator', id: 'sep-bgm-2' },
                        {
                          type: 'action',
                          id: 'bgm-del',
                          label: '删除该段 BGM',
                          icon: Trash2,
                          tone: 'danger',
                          onSelect: async () => {
                            const ok = await requestConfirm({
                              title: '确认删除 BGM 片段',
                              message: `确定要删除 BGM「${clip.fileName || '未命名 BGM'}」吗？`,
                            });
                            if (!ok) return;
                            removeBgmClip(clip.id);
                          },
                        }
                      );
                      openContextMenuFromEvent(e, items);
                    }}
                    className={`p-2 rounded-lg border text-[11px] space-y-1.5 transition ${
                      clip.enabled
                        ? 'border-cyan-500/30 bg-cyan-950/15 hover:border-cyan-400/50'
                        : 'border-zinc-800 bg-zinc-900/50 opacity-65'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={clip.enabled}
                          onChange={(e) => updateBgmClip(clip.id, { enabled: e.target.checked })}
                          title="启用/停用该段 BGM"
                          className="rounded accent-cyan-500 cursor-pointer shrink-0"
                        />
                        <button
                          type="button"
                          onClick={() => onSeekToSec?.(startS)}
                          title={`点击跳转至 @${startS.toFixed(1)}s`}
                          className="text-left font-medium text-cyan-200 hover:text-white truncate cursor-pointer"
                        >
                          #{idx + 1} {clip.fileName}
                        </button>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => duplicateBgmClip(clip)}
                          title="同一 BGM 再次使用（复制出一段新位置与截取）"
                          className="p-1 text-zinc-400 hover:text-cyan-300 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await requestConfirm({
                              title: '确认删除 BGM 片段',
                              message: `确定要删除 BGM「${clip.fileName || '未命名 BGM'}」吗？`,
                            });
                            if (!ok) return;
                            removeBgmClip(clip.id);
                          }}
                          title="删除该段 BGM"
                          className="p-1 text-zinc-500 hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <HmsPositionInputs
                      valueSec={startS}
                      onChangeSec={(nextSec) =>
                        updateBgmClip(clip.id, {
                          startOffsetSec: nextSec,
                          enabled: true,
                        })
                      }
                    />

                    <BgmTrimSlider
                      fileDurationSec={fileDur}
                      sourceStartSec={srcStartS}
                      sourceEndSec={srcEndS}
                      onCommit={(next) =>
                        updateBgmClip(clip.id, {
                          sourceStartSec: next.sourceStartSec,
                          sourceEndSec: next.sourceEndSec,
                          customDurationSec: next.customDurationSec,
                          enabled: true,
                        })
                      }
                    />

                    {/* 单段避让与淡入淡出参数 */}
                    <div className="pt-1 border-t border-zinc-800/70 space-y-1 text-[10px]">
                      <div className="flex items-center justify-between gap-1.5">
                        <label className="flex items-center gap-1 text-zinc-300 cursor-pointer shrink-0">
                          <input
                            type="checkbox"
                            checked={clipDuckEnabled}
                            onChange={(e) =>
                              updateBgmClip(clip.id, { duckingEnabled: e.target.checked })
                            }
                            className="rounded accent-cyan-500 cursor-pointer"
                          />
                          <span>人声避让</span>
                        </label>
                        {clipDuckEnabled ? (
                          <div className="flex items-center gap-1.5 flex-1 min-w-0">
                            <input
                              type="range"
                              min={-30}
                              max={0}
                              step={1}
                              value={effClipDuckDb}
                              onChange={(e) =>
                                updateBgmClip(clip.id, { duckDb: Number(e.target.value) })
                              }
                              className="flex-1 h-1 accent-cyan-500 cursor-pointer"
                            />
                            <span className="font-mono text-cyan-300 w-10 text-right shrink-0">
                              {effClipDuckDb}dB
                            </span>
                            {typeof clip.duckDb === 'number' && (
                              <button
                                type="button"
                                onClick={() => updateBgmClip(clip.id, { duckDb: undefined })}
                                title="恢复跟随全局避让深度"
                                className="text-[9px] text-zinc-400 hover:text-cyan-300 shrink-0 cursor-pointer"
                              >
                                重置
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-zinc-500">已关闭（保持原音量）</span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-zinc-400">
                        <label className="flex items-center gap-1">
                          <span>淡入</span>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            step={0.1}
                            value={fadeInSecVal}
                            onChange={(e) => {
                              const sec = Math.max(0, Math.min(10, Number(e.target.value) || 0));
                              updateBgmClip(clip.id, { fadeInMs: Math.round(sec * 1000) });
                            }}
                            className="w-11 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 font-mono text-right"
                          />
                          <span>s</span>
                        </label>
                        <label className="flex items-center gap-1">
                          <span>淡出</span>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            step={0.1}
                            value={fadeOutSecVal}
                            onChange={(e) => {
                              const sec = Math.max(0, Math.min(10, Number(e.target.value) || 0));
                              updateBgmClip(clip.id, { fadeOutMs: Math.round(sec * 1000) });
                            }}
                            className="w-11 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 font-mono text-right"
                          />
                          <span>s</span>
                        </label>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>

      {/* ==================== 2. 高光片头与金句列表 ==================== */}
      <div className="border-t border-zinc-800 pt-3 flex-1 flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <button
            onClick={() => toggleSection('quotes')}
            className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-zinc-300 hover:text-white cursor-pointer"
          >
            {openSections.quotes ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
            )}
            <span>高光片头与金句 ({state.highlights.length})</span>
            {state.highlights.length > 0 && (
              <span
                className="ml-1 px-1.5 py-0.2 rounded font-mono text-[10px] font-semibold bg-purple-500/15 text-purple-300 border border-purple-500/30 normal-case tracking-normal"
                title="所有金句片段加和总长度"
              >
                共 {totalHighlightsDurationSec.toFixed(1)}s
              </span>
            )}
          </button>

          <div className="flex items-center gap-1.5">
            {state.highlights.length > 0 && (
              <button
                onClick={onCopyQuotes}
                title="复制全部金句文本"
                className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-0.5 font-medium cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>复制</span>
              </button>
            )}
          </div>
        </div>

        {openSections.quotes && (() => {
          const targetTotalSec = state.targetTotalHighlightSec || 30;
          const effectiveGapSec = resolveEffectiveHighlightGapSec(state);
          const coldWindows = resolveColdOpenClipWindows(state.highlights, effectiveGapSec);
          const hasIntroVo = Boolean(state.introVoiceover);
          const introVoDurSec = state.introVoiceover?.durationSec || 5;
          const coldEndFallback =
            coldWindows.length > 0
              ? coldWindows[coldWindows.length - 1].endSec + effectiveGapSec
              : 2.0;
          const introVoStart =
            typeof state.introVoiceover?.startOffsetSec === 'number'
              ? state.introVoiceover.startOffsetSec
              : coldEndFallback;

          type IntroSeqItem =
            | {
                kind: 'highlight';
                key: string;
                sortStart: number;
                durSec: number;
                hl: HighlightClip;
                hlIndex: number;
              }
            | {
                kind: 'intro_vo';
                key: string;
                sortStart: number;
                durSec: number;
              };

          const introSequenceItems: IntroSeqItem[] = [
            ...coldWindows.map((w, idx) => ({
              kind: 'highlight' as const,
              key: `hl:${w.highlight.id}`,
              sortStart: w.startSec,
              durSec: Math.max(0.1, w.highlight.durationSec),
              hl: w.highlight,
              hlIndex: idx,
            })),
            ...(hasIntroVo
              ? [
                  {
                    kind: 'intro_vo' as const,
                    key: 'intro_vo',
                    sortStart: introVoStart,
                    durSec: introVoDurSec,
                  },
                ]
              : []),
          ].sort((a, b) => a.sortStart - b.sortStart);

          const applySequenceOrderAndTiming = (
            orderedItems: IntroSeqItem[],
            gapSec: number,
            leadSec = 2.0
          ) => {
            let cursor = leadSec;
            const nextStartMap = new Map<string, number>();
            const nextHighlights: HighlightClip[] = [];
            let nextVoStart: number | undefined;

            for (const item of orderedItems) {
              const s = Number(cursor.toFixed(2));
              nextStartMap.set(item.key, s);
              if (item.kind === 'highlight') {
                nextHighlights.push({ ...item.hl, introStartSec: s });
              } else {
                nextVoStart = s;
              }
              cursor = s + item.durSec + gapSec;
            }

            onUpdateState((p) => ({
              ...p,
              highlights: nextHighlights,
              highlightGapSec: gapSec,
              autoHighlightGap: false,
              ...(p.introVoiceover && typeof nextVoStart === 'number'
                ? {
                    introVoiceover: {
                      ...p.introVoiceover,
                      startOffsetSec: nextVoStart,
                    },
                  }
                : {}),
            }));
          };

          const handleTriggerAutoGap = () => {
            if (introSequenceItems.length === 0) return;
            const totalSpeech = introSequenceItems.reduce((acc, it) => acc + it.durSec, 0);
            const lead = targetTotalSec > totalSpeech + 4.0 ? 2.0 : 0.5;
            const tail = targetTotalSec > totalSpeech + 4.0 ? 2.0 : 0.5;
            const gapsCount = Math.max(1, introSequenceItems.length - 1);
            const rawGap =
              introSequenceItems.length > 1
                ? (targetTotalSec - lead - tail - totalSpeech) / gapsCount
                : 0.65;
            const nextGap = Number(Math.max(0.2, Math.min(8.0, rawGap)).toFixed(2));
            applySequenceOrderAndTiming(introSequenceItems, nextGap, lead);
          };

          const handleDropIntroItem = (targetKey: string) => {
            if (!dragIntroItemKey || dragIntroItemKey === targetKey) {
              setDragIntroItemKey(null);
              setDragOverIntroItemKey(null);
              return;
            }
            const fromIdx = introSequenceItems.findIndex((it) => it.key === dragIntroItemKey);
            const toIdx = introSequenceItems.findIndex((it) => it.key === targetKey);
            setDragIntroItemKey(null);
            setDragOverIntroItemKey(null);
            if (fromIdx < 0 || toIdx < 0) return;
            const reordered = reorderItems(introSequenceItems, fromIdx, toIdx);
            const gap = Number(Math.max(0.2, state.highlightGapSec ?? effectiveGapSec).toFixed(2));
            applySequenceOrderAndTiming(reordered, gap, 2.0);
          };

          return (
            <div className="space-y-3 min-w-0">
              {/* 片头长度设定与手动触发自动间隔 */}
              <div className="p-3 rounded-lg border border-zinc-800 bg-zinc-950/85 space-y-2.5 text-[11px] min-w-0">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
                  <label className="flex items-center gap-1.5 text-zinc-200 font-medium cursor-pointer hover:text-white transition">
                    <input
                      type="checkbox"
                      checked={state.coldOpenEnabled}
                      onChange={(e) =>
                        onUpdateState((p) => ({ ...p, coldOpenEnabled: e.target.checked }))
                      }
                      className="rounded accent-purple-500"
                    />
                    <span>挂载至片头 (00:00)</span>
                  </label>
                  <button
                    type="button"
                    disabled={introSequenceItems.length === 0}
                    onClick={handleTriggerAutoGap}
                    title="按设定片头长度自动均分排列金句与固定片头间隔"
                    className="px-2 py-0.5 rounded bg-purple-600/25 hover:bg-purple-600/40 disabled:opacity-40 border border-purple-500/45 text-purple-200 text-[10px] font-semibold cursor-pointer transition shrink-0"
                  >
                    ✨ 自动间隔
                  </button>
                </div>

                {/* 片头长度设定 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-zinc-300 font-medium shrink-0">片头长度</span>
                    <span className="font-mono text-zinc-400 text-[10px]">
                      当前间隔 {effectiveGapSec.toFixed(2)}s · 共 {introSequenceItems.length} 段
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {[15, 30, 45, 60].map((presetSec) => (
                      <button
                        key={presetSec}
                        type="button"
                        onClick={() =>
                          onUpdateState((p) => ({ ...p, targetTotalHighlightSec: presetSec }))
                        }
                        className={`flex-1 py-1 rounded text-[10px] font-mono font-medium border transition cursor-pointer ${
                          targetTotalSec === presetSec
                            ? 'bg-purple-600/30 text-purple-200 border-purple-500/60'
                            : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:border-zinc-700 hover:text-zinc-200'
                        }`}
                      >
                        {presetSec}s
                      </button>
                    ))}
                    <div className="w-16 shrink-0">
                      <input
                        type="number"
                        value={targetTotalSec}
                        min={5}
                        max={300}
                        onChange={(e) =>
                          onUpdateState((p) => ({
                            ...p,
                            targetTotalHighlightSec: Math.max(5, Number(e.target.value) || 30),
                          }))
                        }
                        className="w-full px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-100 font-mono text-[11px] text-center"
                        title="自定义片头长度（秒）"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 可拖动排序的金句与固定片头序列列表 */}
              {introSequenceItems.length === 0 ? (
                <div className="p-3 rounded-lg border border-dashed border-zinc-800 text-xs text-zinc-500 text-center bg-zinc-950/40">
                  暂无片头内容，可在文稿/波形「加入金句」或导入固定片头
                </div>
              ) : (
                <div className="space-y-1.5 min-w-0">
                  {introSequenceItems.map((item) => {
                    const isDragOver =
                      dragOverIntroItemKey === item.key && dragIntroItemKey !== item.key;

                    if (item.kind === 'intro_vo') {
                      const vo = state.introVoiceover!;
                      return (
                        <div
                          key={item.key}
                          draggable
                          onDragStart={(e) => {
                            setDragIntroItemKey(item.key);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (dragOverIntroItemKey !== item.key) {
                              setDragOverIntroItemKey(item.key);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            handleDropIntroItem(item.key);
                          }}
                          onDragEnd={() => {
                            setDragIntroItemKey(null);
                            setDragOverIntroItemKey(null);
                          }}
                          onContextMenu={(e) => {
                            const items: ContextMenuItem[] = [
                              {
                                type: 'header',
                                id: 'hdr-intro-vo',
                                label: `固定片头 · ${vo.fileName}`,
                                meta: `@${item.sortStart.toFixed(1)}s`,
                              },
                              {
                                type: 'action',
                                id: 'vo-toggle',
                                label: vo.enabled ? '停用固定片头' : '启用固定片头',
                                icon: Check,
                                checked: vo.enabled,
                                onSelect: () => onToggleBgmEnabled('intro_vo'),
                              },
                            ];
                            if (onOpenIntroEditor) {
                              items.push({
                                type: 'action',
                                id: 'vo-intro-ed',
                                label: '打开片头精编器…',
                                icon: Music,
                                tone: 'primary',
                                onSelect: onOpenIntroEditor,
                              });
                            }
                            if (onOpenGlobalAuxLibrary) {
                              items.push({
                                type: 'action',
                                id: 'vo-replace-lib',
                                label: '从全局素材库替换…',
                                icon: Library,
                                onSelect: () => onOpenGlobalAuxLibrary('intro_vo'),
                              });
                            }
                            if (onSaveSlotToGlobalLibrary) {
                              items.push({
                                type: 'action',
                                id: 'vo-save-lib',
                                label: '保存到全局素材库',
                                icon: Upload,
                                onSelect: () => onSaveSlotToGlobalLibrary('intro_vo'),
                              });
                            }
                            if (vo.filePath) {
                              const voPath = vo.filePath;
                              items.push(
                                { type: 'separator', id: 'sep-vo-1' },
                                {
                                  type: 'action',
                                  id: 'vo-copy-path',
                                  label: '复制文件路径',
                                  icon: Copy,
                                  onSelect: () => {
                                    void copyTextToClipboard(voPath).then((ok) => {
                                      if (ok) onNotify?.('已复制片头文件路径');
                                    });
                                  },
                                }
                              );
                              if (isTauriRuntime()) {
                                items.push({
                                  type: 'action',
                                  id: 'vo-reveal',
                                  label: '在访达中显示 / 定位文件',
                                  icon: FolderOpen,
                                  onSelect: () => {
                                    void revealPathInFileManager(voPath).then((res) => {
                                      if (!res.ok) onNotify?.(res.error || '定位文件失败');
                                    });
                                  },
                                });
                              }
                            }
                            items.push(
                              { type: 'separator', id: 'sep-vo-2' },
                              {
                                type: 'action',
                                id: 'vo-remove',
                                label: '移除固定片头',
                                icon: Trash2,
                                tone: 'danger',
                                onSelect: async () => {
                                  const ok = await requestConfirm({
                                    title: '确认移除固定片头',
                                    message: `确定要移除固定片头「${state.introVoiceover?.fileName || '片头语音'}」吗？`,
                                  });
                                  if (!ok) return;
                                  onRemoveBgm('intro_vo');
                                },
                              }
                            );
                            openContextMenuFromEvent(e, items);
                          }}
                          className={`p-2.5 rounded-lg border transition space-y-1 cursor-grab active:cursor-grabbing ${
                            isDragOver
                              ? 'border-amber-400 bg-amber-950/35'
                              : 'border-amber-500/35 bg-amber-950/15 hover:border-amber-400/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5 text-[11px]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <GripVertical className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                              <Mic className="w-3 h-3 text-amber-400 shrink-0" />
                              <span className="font-semibold text-amber-200 truncate">
                                固定片头 · {vo.fileName}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-amber-500/20 text-amber-300 font-semibold">
                                @{item.sortStart.toFixed(1)}s ({item.durSec.toFixed(1)}s)
                              </span>
                              <input
                                type="checkbox"
                                checked={vo.enabled}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  onToggleBgmEnabled('intro_vo');
                                }}
                                title="启用/停用固定片头"
                                className="rounded accent-amber-500 cursor-pointer"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    }

                    const hl = item.hl;
                    const idx = item.hlIndex;
                    const spColor = speakerMap[hl.speakerId]?.color ?? '#a855f7';
                    const spDisplayName = speakerMap[hl.speakerId]?.name ?? hl.speakerName;
                    const isEditing = editingHighlightId === hl.id;
                    const startFormatted = formatMmSs(hl.sourceStartMs / 1000);
                    const endFormatted = formatMmSs(hl.sourceEndMs / 1000);

                    return (
                      <div
                        key={hl.id}
                        draggable={!isEditing}
                        onDragStart={(e) => {
                          setDragIntroItemKey(item.key);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dragOverIntroItemKey !== item.key) {
                            setDragOverIntroItemKey(item.key);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropIntroItem(item.key);
                        }}
                        onDragEnd={() => {
                          setDragIntroItemKey(null);
                          setDragOverIntroItemKey(null);
                        }}
                        onClick={() => onSeekToHighlight(hl)}
                        onContextMenu={(e) => {
                          const items: ContextMenuItem[] = [
                            {
                              type: 'header',
                              id: `hdr-hl-pane-${hl.id}`,
                              label: `金句 #${idx + 1} · ${spDisplayName}`,
                              meta: `${startFormatted}~${endFormatted}`,
                            },
                            {
                              type: 'action',
                              id: 'hl-pane-seek',
                              label: '跳转定位试听',
                              icon: Play,
                              tone: 'emerald',
                              onSelect: () => onSeekToHighlight(hl),
                            },
                            {
                              type: 'action',
                              id: 'hl-pane-edit',
                              label: '波形精细裁剪…',
                              icon: Pencil,
                              tone: 'purple',
                              onSelect: () => {
                                if (onOpenHighlightEditModal) {
                                  onOpenHighlightEditModal(hl);
                                  return;
                                }
                                setEditingHighlightId(hl.id);
                                setTrimStartSec(Number((hl.sourceStartMs / 1000).toFixed(2)));
                                setTrimEndSec(Number((hl.sourceEndMs / 1000).toFixed(2)));
                                setTrimText(hl.text);
                                setTrimMutedTrackIds(hl.mutedTrackIds ? [...hl.mutedTrackIds] : []);
                                setTrimPartiallyMutedRanges(
                                  hl.partiallyMutedRanges ? [...hl.partiallyMutedRanges] : []
                                );
                              },
                            },
                            {
                              type: 'action',
                              id: 'hl-pane-copy',
                              label: '复制本条金句',
                              icon: Copy,
                              onSelect: () => {
                                void copyTextToClipboard(`${spDisplayName}：${hl.text}`).then((ok) => {
                                  if (ok) onNotify?.('已复制金句文本');
                                });
                              },
                            },
                            { type: 'separator', id: 'sep-hl-pane-1' },
                            {
                              type: 'action',
                              id: 'hl-pane-up',
                              label: '上移顺序',
                              icon: ArrowUp,
                              disabled: idx === 0,
                              onSelect: () => {
                                onUpdateState((p) => {
                                  if (idx === 0) return p;
                                  const next = [...p.highlights];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  return { ...p, highlights: next };
                                });
                              },
                            },
                            {
                              type: 'action',
                              id: 'hl-pane-down',
                              label: '下移顺序',
                              icon: ArrowDown,
                              disabled: idx >= state.highlights.length - 1,
                              onSelect: () => {
                                onUpdateState((p) => {
                                  if (idx >= p.highlights.length - 1) return p;
                                  const next = [...p.highlights];
                                  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                  return { ...p, highlights: next };
                                });
                              },
                            },
                            { type: 'separator', id: 'sep-hl-pane-2' },
                            {
                              type: 'action',
                              id: 'hl-pane-remove',
                              label: '移出金句篮',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: async () => {
                                const ok = await requestConfirm({
                                  title: '确认移出金句篮',
                                  message: '确定要从片头金句列表移除这条金句吗？',
                                });
                                if (!ok) return;
                                onRemoveHighlight(hl.id);
                              },
                            },
                          ];
                          openContextMenuFromEvent(e, items);
                        }}
                        title="拖动左侧抓手可排序；点击定位到该金句开头并缩放波形"
                        className={`group p-2.5 rounded-lg border transition space-y-1.5 cursor-pointer ${
                          isDragOver
                            ? 'border-purple-400 bg-purple-950/35'
                            : 'border-zinc-800 bg-zinc-900/90 hover:border-purple-500/50 hover:bg-zinc-850'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <GripVertical className="w-3.5 h-3.5 text-zinc-500 group-hover:text-purple-300 shrink-0 cursor-grab" />
                            <Quote className="w-3 h-3 text-purple-400 shrink-0" />
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: spColor }}
                            />
                            <span className="font-semibold text-zinc-100 truncate">
                              {spDisplayName}
                            </span>
                            <span
                              className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-purple-500/15 text-purple-300 font-semibold shrink-0"
                              title="金句时长"
                            >
                              {hl.durationSec.toFixed(1)}s
                            </span>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (onOpenHighlightEditModal) {
                                  onOpenHighlightEditModal(hl);
                                  return;
                                }
                                if (isEditing) {
                                  setEditingHighlightId(null);
                                } else {
                                  setEditingHighlightId(hl.id);
                                  setTrimStartSec(Number((hl.sourceStartMs / 1000).toFixed(2)));
                                  setTrimEndSec(Number((hl.sourceEndMs / 1000).toFixed(2)));
                                  setTrimText(hl.text);
                                  setTrimMutedTrackIds(hl.mutedTrackIds ? [...hl.mutedTrackIds] : []);
                                  setTrimPartiallyMutedRanges(hl.partiallyMutedRanges ? [...hl.partiallyMutedRanges] : []);
                                  setNewPartialMuteTrackId(state.tracks.length > 0 ? state.tracks[0].id : '');
                                  setNewPartialMuteOffsetStartSec(0);
                                  setNewPartialMuteOffsetEndSec(Math.min(1.0, Number(hl.durationSec.toFixed(2))));
                                }
                              }}
                              title="点开波形弹窗，拖动各个音轨编辑"
                              className={`p-1 rounded text-xs transition cursor-pointer ${
                                isEditing
                                  ? 'text-purple-300 bg-purple-600/30'
                                  : 'text-purple-400 hover:text-purple-200 hover:bg-purple-500/20'
                              }`}
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateState((p) => {
                                  if (idx === 0) return p;
                                  const next = [...p.highlights];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  return { ...p, highlights: next };
                                });
                              }}
                              title="上移顺序"
                              className="p-1 text-zinc-500 hover:text-zinc-200 transition cursor-pointer"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateState((p) => {
                                  if (idx >= p.highlights.length - 1) return p;
                                  const next = [...p.highlights];
                                  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                  return { ...p, highlights: next };
                                });
                              }}
                              title="下移顺序"
                              className="p-1 text-zinc-500 hover:text-zinc-200 transition cursor-pointer"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const ok = await requestConfirm({
                                  title: '确认移出金句列表',
                                  message: '确定要从片头金句列表移除这条金句吗？',
                                });
                                if (!ok) return;
                                onRemoveHighlight(hl.id);
                              }}
                              title="从金句列表移除"
                              className="p-1 text-zinc-500 hover:text-red-400 transition cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {/* 金句台词文本 */}
                        <p className="text-xs text-zinc-200 leading-snug line-clamp-2 select-text group-hover:text-purple-200">
                          “{hl.text}”
                        </p>
                        {hl.proposedBy && (
                          <div className="text-[10px] text-zinc-500">
                            提出人：<span className="text-purple-300/90">{hl.proposedBy}</span>
                          </div>
                        )}

                        {/* 起止时间段微调与音轨部分静音二次编辑展开卡片 */}
                        {isEditing && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="p-2.5 rounded bg-zinc-950 border border-purple-500/40 space-y-2.5 mt-1"
                          >
                            <div className="text-[10px] text-zinc-400 flex items-center justify-between border-b border-zinc-800/80 pb-1.5">
                              <span className="font-semibold text-purple-300 flex items-center gap-1">
                                <Sparkles className="w-3 h-3 text-purple-400" />
                                <span>金句二次编辑与起止点微调</span>
                              </span>
                              <span className="font-mono text-zinc-400">
                                当前时长: <strong className="text-zinc-100">{Math.max(0.1, Number((trimEndSec - trimStartSec).toFixed(2)))}s</strong>
                              </span>
                            </div>

                            {/* 台词文本微调 */}
                            <div className="space-y-1">
                              <label className="text-[10px] text-zinc-400 block font-medium">金句台词 (可编辑修正)</label>
                              <textarea
                                value={trimText}
                                onChange={(e) => setTrimText(e.target.value)}
                                rows={2}
                                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-[11px] focus:outline-none focus:border-purple-500 leading-snug resize-none"
                                placeholder="输入或微调金句台词"
                              />
                            </div>

                            {/* 起止时间点精确微调 (带步进按钮) */}
                            <div className="space-y-2">
                              {/* 开始时间 */}
                              <div className="space-y-1">
                                <div className="flex items-center justify-between text-[10px]">
                                  <label className="text-zinc-400 font-medium">开始时间点 (s)</label>
                                  <span className="font-mono text-purple-300 font-semibold">{formatMmSs(trimStartSec)}</span>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setTrimStartSec((p) => Number(Math.max(0, p - 0.5).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="提前 0.5 秒"
                                  >
                                    -0.5s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setTrimStartSec((p) => Number(Math.max(0, p - 0.1).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="提前 0.1 秒"
                                  >
                                    -0.1s
                                  </button>
                                  <input
                                    type="number"
                                    step="0.1"
                                    value={trimStartSec}
                                    onChange={(e) => setTrimStartSec(Number(e.target.value))}
                                    className="flex-1 px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-100 font-mono text-[11px] text-center"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setTrimStartSec((p) => Number((p + 0.1).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="延后 0.1 秒"
                                  >
                                    +0.1s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setTrimStartSec((p) => Number((p + 0.5).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="延后 0.5 秒"
                                  >
                                    +0.5s
                                  </button>
                                </div>
                              </div>

                              {/* 结束时间 */}
                              <div className="space-y-1">
                                <div className="flex items-center justify-between text-[10px]">
                                  <label className="text-zinc-400 font-medium">结束时间点 (s)</label>
                                  <span className="font-mono text-purple-300 font-semibold">{formatMmSs(trimEndSec)}</span>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setTrimEndSec((p) => Number(Math.max(0, p - 0.5).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="提前 0.5 秒"
                                  >
                                    -0.5s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setTrimEndSec((p) => Number(Math.max(0, p - 0.1).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="提前 0.1 秒"
                                  >
                                    -0.1s
                                  </button>
                                  <input
                                    type="number"
                                    step="0.1"
                                    value={trimEndSec}
                                    onChange={(e) => setTrimEndSec(Number(e.target.value))}
                                    className="flex-1 px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-100 font-mono text-[11px] text-center"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setTrimEndSec((p) => Number((p + 0.1).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="延后 0.1 秒"
                                  >
                                    +0.1s
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setTrimEndSec((p) => Number((p + 0.5).toFixed(2)))}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-400 border border-zinc-800 cursor-pointer"
                                    title="延后 0.5 秒"
                                  >
                                    +0.5s
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* 对某音轨做整句消音与部分静音处理 */}
                            <div className="p-2 rounded bg-zinc-900/90 border border-zinc-800 space-y-2">
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="font-semibold text-zinc-200 flex items-center gap-1">
                                  <VolumeX className="w-3 h-3 text-amber-400" />
                                  <span>音轨静音与部分静音处理</span>
                                </span>
                                <span className="text-zinc-500">消除该段抢话/杂音/呼吸</span>
                              </div>

                              {/* 音轨状态列表 */}
                              <div className="space-y-1">
                                {state.tracks.map((tr) => {
                                  const isMuted = trimMutedTrackIds.includes(tr.id);
                                  const partials = trimPartiallyMutedRanges.filter((m) => m.trackId === tr.id);
                                  return (
                                    <div
                                      key={tr.id}
                                      className={`p-1.5 rounded border text-[11px] space-y-1 transition ${
                                        isMuted
                                          ? 'bg-red-950/20 border-red-500/30'
                                          : 'bg-zinc-950 border-zinc-800/80'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-1.5">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: tr.color }}
                                          />
                                          <span className="font-medium text-zinc-200 truncate">
                                            {tr.name}
                                          </span>
                                        </div>
                                        <label className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-white cursor-pointer shrink-0">
                                          <input
                                            type="checkbox"
                                            checked={isMuted}
                                            onChange={(e) => {
                                              if (e.target.checked) {
                                                setTrimMutedTrackIds((prev) => [...prev, tr.id]);
                                              } else {
                                                setTrimMutedTrackIds((prev) =>
                                                  prev.filter((id) => id !== tr.id)
                                                );
                                              }
                                            }}
                                            className="rounded accent-red-500"
                                          />
                                          <span className={isMuted ? 'text-red-300 font-semibold' : ''}>
                                            {isMuted ? '整句静音' : '整句静音'}
                                          </span>
                                        </label>
                                      </div>

                                      {/* 展示该轨已有的部分静音片段 */}
                                      {partials.length > 0 && (
                                        <div className="flex flex-wrap gap-1 pt-0.5">
                                          {partials.map((pm) => {
                                            const relStart = Math.max(
                                              0,
                                              Number(((pm.sourceStartMs - hl.sourceStartMs) / 1000).toFixed(1))
                                            );
                                            const relEnd = Math.max(
                                              relStart + 0.1,
                                              Number(((pm.sourceEndMs - hl.sourceStartMs) / 1000).toFixed(1))
                                            );
                                            return (
                                              <span
                                                key={pm.id}
                                                className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-[9px] text-amber-300 font-mono"
                                              >
                                                <span>+{relStart}s ~ +{relEnd}s 静音</span>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setTrimPartiallyMutedRanges((prev) =>
                                                      prev.filter((m) => m.id !== pm.id)
                                                    )
                                                  }
                                                  className="hover:text-red-300 cursor-pointer ml-0.5"
                                                  title="移除该静音片段"
                                                >
                                                  ×
                                                </button>
                                              </span>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>

                              {/* 添加部分静音片段小工具 */}
                              <div className="p-1.5 rounded bg-zinc-950/60 border border-zinc-800/80 space-y-1.5">
                                <div className="text-[10px] text-zinc-400 font-medium flex items-center justify-between">
                                  <span>+ 添加音轨部分时间段静音</span>
                                  <span className="text-[9px] text-zinc-500 font-mono">相对金句开头 (0s)</span>
                                </div>
                                <div className="flex items-center gap-1 text-[10px]">
                                  <select
                                    value={newPartialMuteTrackId || (state.tracks[0]?.id ?? '')}
                                    onChange={(e) => setNewPartialMuteTrackId(e.target.value)}
                                    className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 text-[10px] flex-1 min-w-0"
                                  >
                                    {state.tracks.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name}
                                      </option>
                                    ))}
                                  </select>
                                  <span className="text-zinc-500">+</span>
                                  <input
                                    type="number"
                                    step="0.1"
                                    min={0}
                                    max={Math.max(0.1, Number((trimEndSec - trimStartSec).toFixed(1)))}
                                    value={newPartialMuteOffsetStartSec}
                                    onChange={(e) => setNewPartialMuteOffsetStartSec(Number(e.target.value))}
                                    className="w-12 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[10px] text-center"
                                    title="片段相对开始秒数"
                                  />
                                  <span className="text-zinc-500">~</span>
                                  <input
                                    type="number"
                                    step="0.1"
                                    min={0.1}
                                    max={Math.max(0.1, Number((trimEndSec - trimStartSec).toFixed(1)))}
                                    value={newPartialMuteOffsetEndSec}
                                    onChange={(e) => setNewPartialMuteOffsetEndSec(Number(e.target.value))}
                                    className="w-12 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[10px] text-center"
                                    title="片段相对结束秒数"
                                  />
                                  <span className="text-zinc-500">s</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const tid = newPartialMuteTrackId || (state.tracks[0]?.id ?? '');
                                      if (!tid) return;
                                      if (newPartialMuteOffsetEndSec <= newPartialMuteOffsetStartSec) {
                                        onNotify('静音结束时间必须大于开始时间');
                                        return;
                                      }
                                      const startMs = Math.round((trimStartSec + newPartialMuteOffsetStartSec) * 1000);
                                      const endMs = Math.round((trimStartSec + newPartialMuteOffsetEndSec) * 1000);
                                      const newInterval: HighlightMuteInterval = {
                                        id: `pm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                                        trackId: tid,
                                        sourceStartMs: startMs,
                                        sourceEndMs: endMs,
                                      };
                                      setTrimPartiallyMutedRanges((prev) => [...prev, newInterval]);
                                      onNotify(`✓ 已为音轨添加静音区间: +${newPartialMuteOffsetStartSec}s ~ +${newPartialMuteOffsetEndSec}s`);
                                    }}
                                    className="px-2 py-0.5 rounded bg-amber-600/30 hover:bg-amber-600/40 text-amber-200 border border-amber-500/40 text-[10px] font-medium cursor-pointer shrink-0"
                                  >
                                    添加
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* 底部操作条：试听当前选区、取消、保存调整 */}
                            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-zinc-800/80">
                              <button
                                type="button"
                                onClick={() => {
                                  const previewHl: HighlightClip = {
                                    ...hl,
                                    text: trimText,
                                    sourceStartMs: Math.round(trimStartSec * 1000),
                                    sourceEndMs: Math.round(trimEndSec * 1000),
                                    durationSec: Number((trimEndSec - trimStartSec).toFixed(2)),
                                    mutedTrackIds: trimMutedTrackIds,
                                    partiallyMutedRanges: trimPartiallyMutedRanges,
                                  };
                                  onSeekToHighlight(previewHl);
                                }}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-purple-300 text-[10px] flex items-center gap-1 cursor-pointer font-medium"
                              >
                                <Play className="w-3 h-3 text-purple-400" />
                                <span>试听调整片段</span>
                              </button>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingHighlightId(null)}
                                  className="px-2 py-1 text-[10px] rounded text-zinc-400 hover:text-zinc-200 cursor-pointer"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (trimEndSec <= trimStartSec + 0.1) {
                                      onNotify('结束时间必须大于开始时间');
                                      return;
                                    }
                                    onUpdateState((p) => {
                                      const next = p.highlights.map((item) => {
                                        if (item.id !== hl.id) return item;
                                        return {
                                          ...item,
                                          text: trimText.trim() || item.text,
                                          sourceStartMs: Math.round(trimStartSec * 1000),
                                          sourceEndMs: Math.round(trimEndSec * 1000),
                                          durationSec: Number((trimEndSec - trimStartSec).toFixed(2)),
                                          mutedTrackIds: trimMutedTrackIds,
                                          partiallyMutedRanges: trimPartiallyMutedRanges,
                                        };
                                      });
                                      return { ...p, highlights: next };
                                    });
                                    setEditingHighlightId(null);
                                    onNotify(`✓ 已更新金句起止点及音轨消音设置 (${trimStartSec}s ~ ${trimEndSec}s)`);
                                  }}
                                  className="px-2.5 py-1 text-[10px] rounded bg-purple-600 hover:bg-purple-500 text-white font-medium cursor-pointer"
                                >
                                  保存调整
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 文稿模式待确认金句建议（虚线提示，需剪辑台确认采纳） */}
              {pendingHls.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-zinc-800/80 space-y-1.5">
                    <div className="text-[10px] font-semibold text-amber-300 flex items-center justify-between px-0.5">
                      <span>文稿待确认金句建议 ({pendingHls.length})</span>
                      <span className="text-[9px] text-zinc-500">未加入片头</span>
                    </div>
                    {pendingHls.map((ann) => (
                      <div
                        key={ann.id}
                        className="p-2 rounded-lg border border-dashed border-amber-400/55 bg-amber-500/8 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-amber-200 font-medium">
                            提出人：{ann.authorName}
                          </span>
                          <span className="font-mono text-zinc-400">
                            {Math.max(0.1, (ann.sourceEndMs - ann.sourceStartMs) / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <p className="text-[11px] text-amber-100/90 line-clamp-2 leading-snug">
                          “{ann.quoteText}”
                        </p>
                        <div className="flex items-center justify-end gap-1.5">
                          {onDismissProofreadAnnotation && (
                            <button
                              type="button"
                              onClick={() => onDismissProofreadAnnotation(ann.id)}
                              className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-400 text-[10px] cursor-pointer"
                            >
                              忽略
                            </button>
                          )}
                          {onConfirmProofreadHighlight && (
                            <button
                              type="button"
                              onClick={() => onConfirmProofreadHighlight(ann)}
                              className="px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-500 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              确认加入金句
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
              )}
            </div>
          );
        })()}
      </div>
    </aside>
  );
});
