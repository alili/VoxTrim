import React, { useEffect } from 'react';
import {
  Clock,
  Crosshair,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { HighlightClip } from '../types/podcast';
import { BleepTokenRun } from '../engine/editingHudEngine';
import { formatMmSs } from '../engine/timelineEngine';

export type InspectedTokenMarker =
  | {
      kind: 'bleep';
      run: BleepTokenRun;
      anchorPos?: { x: number; y: number };
    }
  | {
      kind: 'highlight';
      highlight: HighlightClip;
      editedStartSec: number;
      editedEndSec: number;
      speakerName: string;
      speakerColor: string;
      anchorPos?: { x: number; y: number };
    };

interface TokenMarkerPopoverProps {
  marker: InspectedTokenMarker | null;
  onClose: () => void;
  onCancelBleep: (run: BleepTokenRun) => void;
  onRemoveHighlight: (highlightId: string) => void;
  onSeekToSec?: (sec: number) => void;
  onAuditionRange?: (startSec: number, endSec: number) => void;
  onFocusRange?: (startSec: number, endSec: number) => void;
}

export const TokenMarkerPopover: React.FC<TokenMarkerPopoverProps> = ({
  marker,
  onClose,
  onCancelBleep,
  onRemoveHighlight,
  onSeekToSec,
  onAuditionRange,
  onFocusRange,
}) => {
  useEffect(() => {
    if (!marker) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [marker, onClose]);

  if (!marker) return null;

  const cardWidth = 348;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const anchorPos = marker.anchorPos;
  const left = anchorPos
    ? Math.max(12, Math.min(vw - cardWidth - 16, anchorPos.x - cardWidth / 2))
    : Math.max(12, (vw - cardWidth) / 2);
  const top = anchorPos
    ? anchorPos.y > vh * 0.55
      ? Math.max(16, anchorPos.y - 260)
      : Math.min(vh - 270, anchorPos.y + 12)
    : Math.max(80, vh * 0.25);

  const isBleep = marker.kind === 'bleep';
  const startSec = isBleep ? marker.run.editedStartSec : marker.editedStartSec;
  const endSec = isBleep ? marker.run.editedEndSec : marker.editedEndSec;
  const durationSec = isBleep
    ? marker.run.durationSec
    : Math.max(0.05, marker.editedEndSec - marker.editedStartSec);
  const speakerName = isBleep ? marker.run.speakerName : marker.speakerName;
  const speakerColor = isBleep ? marker.run.speakerColor : marker.speakerColor;

  return (
    <div
      className="fixed inset-0 z-50"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ left, top, width: cardWidth }}
        className="fixed rounded-2xl border border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md shadow-2xl overflow-hidden text-xs animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="px-3.5 py-2.5 bg-zinc-950/90 border-b border-zinc-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 ${
                isBleep
                  ? 'bg-red-500/15 border-red-500/40 text-red-300'
                  : 'bg-amber-400/15 border-amber-400/45 text-amber-300'
              }`}
            >
              {isBleep ? <VolumeX className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
            </span>
            <span className="font-semibold text-zinc-100 truncate">
              {isBleep ? '哔声消音' : '片头金句'}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] border shrink-0 ${
                isBleep
                  ? 'bg-red-500/18 text-red-200 border-red-400/45'
                  : 'bg-amber-400/18 text-amber-200 border-amber-400/45'
              }`}
            >
              {isBleep
                ? '1kHz 哔声'
                : marker.highlight.selectionSource === 'ai_auto'
                  ? 'AI 提炼'
                  : '剪辑台标定'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: speakerColor }}
              />
              <span className="font-medium text-zinc-200 truncate max-w-[120px]">
                {speakerName}
              </span>
              <button
                type="button"
                onClick={() => onSeekToSec?.(startSec)}
                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer transition shrink-0"
                title="点击定位到此标记起点"
              >
                {formatMmSs(startSec)}–{formatMmSs(endSec)}
              </button>
            </div>
            <span
              className={`font-mono font-semibold flex items-center gap-1 shrink-0 ${
                isBleep ? 'text-red-300' : 'text-amber-300'
              }`}
            >
              <Clock className="w-3 h-3" />
              {durationSec.toFixed(2)}s
            </span>
          </div>

          {isBleep ? (
            <div className="p-2.5 rounded-xl bg-zinc-950/90 border border-red-500/30 space-y-1">
              <div className="text-[10px] font-medium text-red-300/90">已消音脱敏原文</div>
              <div className="text-xs text-red-200 leading-relaxed break-words line-through decoration-red-400/90">
                {marker.run.text || '（片段）'}
              </div>
            </div>
          ) : (
            <div className="p-2.5 rounded-xl bg-zinc-950/90 border border-amber-400/35 space-y-1">
              <div className="text-[10px] font-medium text-amber-300/90">已选片头金句内容</div>
              <div className="text-xs text-amber-100 leading-relaxed break-words">
                「{marker.highlight.text || '（金句片段）'}」
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-3.5 py-2.5 bg-zinc-950/80 border-t border-zinc-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {onAuditionRange && (
              <button
                type="button"
                onClick={() =>
                  onAuditionRange(Math.max(0, startSec - (isBleep ? 0.5 : 0)), endSec + (isBleep ? 0.3 : 0))
                }
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1 cursor-pointer transition"
              >
                <Volume2 className="w-3 h-3 text-emerald-400" />
                <span>{isBleep ? '试听片段' : '试听金句'}</span>
              </button>
            )}
            {!isBleep && onFocusRange && (
              <button
                type="button"
                onClick={() => {
                  onFocusRange(startSec, endSec);
                  onClose();
                }}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1 cursor-pointer transition"
              >
                <Crosshair className="w-3 h-3 text-amber-300" />
                <span>波形聚焦</span>
              </button>
            )}
          </div>

          {isBleep ? (
            <button
              type="button"
              onClick={() => {
                onCancelBleep(marker.run);
                onClose();
              }}
              className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold flex items-center gap-1 cursor-pointer transition shadow-sm"
            >
              <RotateCcw className="w-3 h-3" />
              <span>取消哔声</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onRemoveHighlight(marker.highlight.id);
                onClose();
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold flex items-center gap-1 cursor-pointer transition shadow-sm"
            >
              <RotateCcw className="w-3 h-3" />
              <span>取消金句</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
