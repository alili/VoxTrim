import React, { useEffect } from 'react';
import {
  CheckCircle2,
  FileText,
  Loader2,
  Scissors,
  Sparkles,
  X,
} from 'lucide-react';
import { LiveSessionPhase, LiveSessionSnapshot } from '../types/liveSession';
import { formatLiveMmSs } from '../engine/liveMinutesExporter';
import { isLiveEditAssistSupported, summarizeLiveEditStats } from '../engine/liveEditAssistant';
import { buildTrackInputsFromLiveSession } from '../engine/liveToProjectBuilder';

export type PostRecordingTarget = 'transcript' | 'multitrack';

const ACTIVE_RECORDING_PHASES = new Set<LiveSessionPhase>([
  'starting',
  'recording',
  'paused',
  'stopping',
]);

/**
 * 判断是否应在本次录音结束进入 stopped 状态时弹出「进入文稿或剪辑」提示窗。
 * 仅当从真实录制/停止流程流转到 stopped、同一 session 未弹过且存在可导入音频时返回 true；
 * 从历史记录直接打开回看报告（idle -> stopped / stopped -> stopped）或自动保存刷新时不触发。
 */
export function shouldShowPostRecordingPrompt(
  prevPhase: LiveSessionPhase,
  nextSnap: LiveSessionSnapshot,
  lastPromptedSessionId?: string | null
): boolean {
  if (!ACTIVE_RECORDING_PHASES.has(prevPhase)) return false;
  if (nextSnap.phase !== 'stopped') return false;
  if (lastPromptedSessionId && lastPromptedSessionId === nextSnap.sessionId) return false;
  return buildTrackInputsFromLiveSession(nextSnap).length > 0;
}

interface RecordingCompleteModalProps {
  open: boolean;
  snap: LiveSessionSnapshot;
  importingTarget: PostRecordingTarget | null;
  onSelectTarget: (target: PostRecordingTarget) => void;
  onClose: () => void;
}

export const RecordingCompleteModal: React.FC<RecordingCompleteModalProps> = ({
  open,
  snap,
  importingTarget,
  onSelectTarget,
  onClose,
}) => {
  const isBusy = importingTarget !== null;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isBusy, onClose]);

  if (!open) return null;

  const isMultitrack = snap.captureMode === 'multitrack';
  const trackCount = buildTrackInputsFromLiveSession(snap).length;
  const isPodcast = isLiveEditAssistSupported(snap.scenario);
  const stats = isPodcast
    ? summarizeLiveEditStats(snap.editSuggestions ?? [], snap.goldenQuotes ?? [])
    : null;
  const hasStats = Boolean(
    stats &&
      (stats.activeRetakeCount > 0 ||
        stats.totalFillerCount > 0 ||
        stats.goldenQuoteCount > 0)
  );

  return (
    <div
      onClick={() => {
        if (!isBusy) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-zinc-700/90 bg-zinc-900 shadow-2xl overflow-hidden flex flex-col"
      >
        {/* 顶部状态头 */}
        <div className="px-5 py-4 flex items-start justify-between gap-3 border-b border-zinc-800 bg-zinc-900/95">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0 mt-0.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-bold text-zinc-100">录音已完成，选择下一步工作区</h2>
              <p className="text-xs text-zinc-400 truncate">
                {snap.title || '未命名录制'} · 时长 {formatLiveMmSs(snap.elapsedMs)} · 共{' '}
                {snap.utterances.length} 段发言
                {isMultitrack && trackCount > 1 ? ` · ${trackCount} 条独立分轨` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 transition cursor-pointer shrink-0"
            title="不进入下一步，返回欢迎页"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体选择区 */}
        <div className="p-5 space-y-4">
          {hasStats && stats && (
            <div className="px-3 py-2 rounded-xl border border-zinc-800 bg-zinc-950/70 flex flex-wrap items-center gap-2 text-[11px] text-zinc-300">
              <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
                <Sparkles className="w-3.5 h-3.5" />
                <span>已自动标记：</span>
              </span>
              {stats.activeRetakeCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-200">
                  重说待剪 {stats.activeRetakeCount} 处
                </span>
              )}
              {stats.totalFillerCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200">
                  口语词 {stats.totalFillerCount} 处
                </span>
              )}
              {stats.goldenQuoteCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">
                  金句 {stats.goldenQuoteCount} 条
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 进入文稿 */}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onSelectTarget('transcript')}
              className="group text-left p-4 rounded-xl border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 hover:border-blue-400/70 disabled:opacity-50 transition cursor-pointer flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between">
                <div className="w-9 h-9 rounded-lg bg-blue-500/20 border border-blue-400/40 flex items-center justify-center text-blue-300 group-hover:scale-105 transition-transform">
                  {importingTarget === 'transcript' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4" />
                  )}
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/20 text-blue-200 border border-blue-400/30">
                  文稿模式
                </span>
              </div>
              <div className="space-y-1">
                <div className="text-sm font-bold text-zinc-100 group-hover:text-white">
                  {importingTarget === 'transcript' ? '正在进入文稿…' : '进入文稿'}
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  阅读整理逐字成稿、标金句与云端分享
                </p>
              </div>
            </button>

            {/* 进入剪辑 */}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onSelectTarget('multitrack')}
              className="group text-left p-4 rounded-xl border border-teal-500/40 bg-teal-500/10 hover:bg-teal-500/20 hover:border-teal-400/70 disabled:opacity-50 transition cursor-pointer flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between">
                <div className="w-9 h-9 rounded-lg bg-teal-500/20 border border-teal-400/40 flex items-center justify-center text-teal-300 group-hover:scale-105 transition-transform">
                  {importingTarget === 'multitrack' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Scissors className="w-4 h-4" />
                  )}
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-500/20 text-teal-200 border border-teal-400/30">
                  {isMultitrack ? '多轨剪辑' : '剪辑台'}
                </span>
              </div>
              <div className="space-y-1">
                <div className="text-sm font-bold text-zinc-100 group-hover:text-white">
                  {importingTarget === 'multitrack' ? '正在进入剪辑…' : '进入剪辑'}
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  进入波形剪辑台精剪音频、处理口癖与重说
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* 底部次级操作 */}
        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-3">
          <span className="text-[11px] text-zinc-500">
            录音与纪要已自动保存，不进入下一步将返回欢迎页
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer transition shrink-0"
          >
            返回欢迎页
          </button>
        </div>
      </div>
    </div>
  );
};
