import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Clock,
  Cpu,
  RefreshCw,
  Settings2,
  Sparkles,
  Square,
  Type,
  Wand2,
  X,
} from 'lucide-react';
import { LlmConfig, PodcastProjectState, TranscriptToken } from '../types/podcast';
import {
  buildLlmConfigForFeature,
  getCachedAiPlatformConfig,
} from '../engine/aiPlatformConfig';
import {
  OptimizedBlockDiff,
  runPythonSidecarOptimizeTranscript,
  TranscriptOptimizeMode,
  TranscriptOptimizeResponse,
} from '../engine/tauriBridge';
import { formatMmSs } from '../engine/timelineEngine';

interface TranscriptOptimizeModalProps {
  open: boolean;
  state: PodcastProjectState;
  onClose: () => void;
  onOpenAiConfig?: () => void;
  onApplyOptimization: (
    updater: (prev: PodcastProjectState) => PodcastProjectState,
    summaryMsg: string
  ) => void;
  onNotify: (msg: string) => void;
}

const MODE_OPTIONS: Array<{
  id: TranscriptOptimizeMode;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'both',
    label: '文字 + 时间戳联合优化',
    desc: '在线大模型纠错断句 + 16kHz 声学包络毫秒级对齐',
    icon: <Wand2 className="w-3.5 h-3.5 text-emerald-400" />,
  },
  {
    id: 'text_only',
    label: '仅优化文字准确性',
    desc: '纠正同音错字、专有名词与标点，保留原词段锚点',
    icon: <Type className="w-3.5 h-3.5 text-sky-400" />,
  },
  {
    id: 'timestamp_only',
    label: '仅精校时间戳',
    desc: '基于声学起音/尾音包络收紧字词起止时间，不改动文字',
    icon: <Clock className="w-3.5 h-3.5 text-amber-400" />,
  },
];

function formatMsTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const sec = safe / 1000;
  const base = formatMmSs(Math.floor(sec));
  const frac = String(safe % 1000).padStart(3, '0');
  return `${base}.${frac}`;
}

export const TranscriptOptimizeModal: React.FC<TranscriptOptimizeModalProps> = ({
  open,
  state,
  onClose,
  onOpenAiConfig,
  onApplyOptimization,
  onNotify,
}) => {
  const [mode, setMode] = useState<TranscriptOptimizeMode>('both');
  const [targetTrackId, setTargetTrackId] = useState<string>('all');
  const [skipManualCorrected, setSkipManualCorrected] = useState<boolean>(true);
  const [providerOverride, setProviderOverride] = useState<'default' | 'deepseek' | 'gemini' | 'openai'>('default');
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [result, setResult] = useState<TranscriptOptimizeResponse | null>(null);
  const [selectedBlockIds, setSelectedBlockIds] = useState<Set<string>>(new Set());

  const activeLlmLabel = useMemo(() => {
    if (providerOverride !== 'default') {
      return providerOverride === 'deepseek'
        ? 'DeepSeek（本次覆盖）'
        : providerOverride === 'gemini'
          ? 'Google Gemini（本次覆盖）'
          : 'OpenAI / 兼容网关（本次覆盖）';
    }
    const cfg = getCachedAiPlatformConfig();
    if (!cfg) return state.llmConfig.provider || 'deepseek';
    const resolved = buildLlmConfigForFeature(cfg, 'transcript_optimize', state.llmConfig);
    if (resolved.forceLocalOnly) return '仅本地模式（未启用在线大模型）';
    return `${resolved.provider}${resolved.model ? ` · ${resolved.model}` : ''}`;
  }, [providerOverride, state.llmConfig, open]);

  if (!open) return null;

  const editableTracks = state.tracks.filter((t) => !t.isRef);

  const handleRunOptimize = async () => {
    if (state.blocks.length === 0) {
      onNotify('当前工程暂无转写文稿，请先导入音频并完成转写');
      return;
    }
    setIsRunning(true);
    try {
      let llmOverride: (LlmConfig & { forceLocalOnly?: boolean }) | undefined;
      if (providerOverride !== 'default') {
        const cfg = getCachedAiPlatformConfig();
        const base = cfg
          ? buildLlmConfigForFeature(cfg, 'transcript_optimize', state.llmConfig)
          : state.llmConfig;
        llmOverride = {
          ...base,
          provider: providerOverride,
          model:
            providerOverride === 'gemini'
              ? cfg?.providers.gemini.model || 'gemini-2.5-flash'
              : providerOverride === 'openai'
                ? cfg?.providers.openai.model || 'gpt-4o-mini'
                : cfg?.providers.deepseek.model || 'deepseek-chat',
          forceLocalOnly: false,
        };
      }

      const res = await runPythonSidecarOptimizeTranscript(state, {
        mode,
        targetTrackId,
        skipManualCorrected,
        llmOverride,
      });
      setResult(res);
      setSelectedBlockIds(new Set(res.diffs.map((d) => d.blockId)));
      if (res.diffs.length === 0) {
        onNotify('✓ 精校检查完成，当前文稿文字与时间戳均已处于较优状态');
      } else {
        onNotify(
          `✨ 精校完成：发现 ${res.diffs.length} 处可优化段落（文字 ${res.textOptimizedCount} 处 · 时间戳 ${res.timestampOptimizedCount} 处）`
        );
      }
    } catch (err) {
      onNotify(`文稿精校失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsRunning(false);
    }
  };

  const toggleBlock = (blockId: string) => {
    setSelectedBlockIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  };

  const toggleAll = () => {
    if (!result) return;
    if (selectedBlockIds.size === result.diffs.length) {
      setSelectedBlockIds(new Set());
    } else {
      setSelectedBlockIds(new Set(result.diffs.map((d) => d.blockId)));
    }
  };

  const handleApply = () => {
    if (!result || selectedBlockIds.size === 0) return;
    const diffMap = new Map<string, OptimizedBlockDiff>();
    for (const d of result.diffs) {
      if (selectedBlockIds.has(d.blockId)) {
        diffMap.set(d.blockId, d);
      }
    }
    if (diffMap.size === 0) return;

    let appliedTextCount = 0;
    let appliedTsCount = 0;

    onApplyOptimization((prev) => {
      const nextBlocks = prev.blocks.map((blk) => {
        const diff = diffMap.get(blk.blockId);
        if (!diff) return blk;
        if (diff.textChanged) appliedTextCount += 1;
        if (diff.timestampChanged) appliedTsCount += 1;

        const oldById = new Map(blk.tokens.map((t) => [t.id, t]));
        const nextTokens: TranscriptToken[] = diff.optimizedTokens.map((ot) => {
          const prevTok = oldById.get(ot.id);
          return {
            ...(prevTok ?? {}),
            id: ot.id,
            type: ot.type || 'word',
            text: ot.text,
            origAsrText: ot.origAsrText ?? prevTok?.origAsrText ?? (diff.textChanged ? prevTok?.text : undefined),
            correctedStatus: ot.correctedStatus ?? prevTok?.correctedStatus ?? (diff.textChanged ? 'ai_applied' : null),
            sourceStartMs: ot.sourceStartMs,
            sourceEndMs: ot.sourceEndMs,
            durationSec: ot.durationSec,
            origDurationSec: prevTok?.origDurationSec ?? ot.origDurationSec ?? ot.durationSec,
            deleted: ot.deleted ?? prevTok?.deleted,
            bleeped: ot.bleeped ?? prevTok?.bleeped,
            fillerTag: ot.fillerTag ?? prevTok?.fillerTag,
          };
        });

        return {
          ...blk,
          tokens: nextTokens,
        };
      });

      return {
        ...prev,
        blocks: nextBlocks,
      };
    }, `✨ 已应用 ${diffMap.size} 处在线大模型精校（文字 ${appliedTextCount} 处 · 时间戳 ${appliedTsCount} 处）`);

    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[88vh] bg-zinc-900 border border-zinc-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-100">
                在线大模型 · 文字与时间戳精校
              </h2>
              <p className="text-[11px] text-zinc-400">
                结合在线大模型语义纠错与 16kHz 声学包络对齐，提升逐字稿准确度与音字同步精度
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Config Bar */}
        <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/70 space-y-3">
          {/* Mode selector */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {MODE_OPTIONS.map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  disabled={isRunning}
                  className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'bg-emerald-500/12 border-emerald-500/50 text-zinc-100'
                      : 'bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    {opt.icon}
                    <span>{opt.label}</span>
                  </div>
                  <div className="mt-1 text-[10px] text-zinc-400 leading-relaxed">
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Model + Track + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-300">
                <Cpu className="w-3.5 h-3.5 text-indigo-400" />
                <span className="text-[11px] text-zinc-400">模型:</span>
                <select
                  value={providerOverride}
                  onChange={(e) =>
                    setProviderOverride(
                      e.target.value as 'default' | 'deepseek' | 'gemini' | 'openai'
                    )
                  }
                  disabled={isRunning}
                  className="bg-transparent text-zinc-100 text-xs font-medium outline-none cursor-pointer"
                >
                  <option value="default" className="bg-zinc-900">
                    跟随配置 ({activeLlmLabel})
                  </option>
                  <option value="deepseek" className="bg-zinc-900">
                    DeepSeek 在线大模型
                  </option>
                  <option value="gemini" className="bg-zinc-900">
                    Google Gemini 在线大模型
                  </option>
                  <option value="openai" className="bg-zinc-900">
                    OpenAI / 兼容网关
                  </option>
                </select>
              </div>

              {onOpenAiConfig && (
                <button
                  type="button"
                  onClick={onOpenAiConfig}
                  className="px-2 py-1.5 rounded-lg bg-zinc-800/80 hover:bg-zinc-800 text-zinc-300 border border-zinc-700/60 flex items-center gap-1 text-[11px] cursor-pointer"
                >
                  <Settings2 className="w-3 h-3" />
                  <span>AI 配置</span>
                </button>
              )}

              <select
                value={targetTrackId}
                onChange={(e) => setTargetTrackId(e.target.value)}
                disabled={isRunning}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 text-xs outline-none cursor-pointer"
              >
                <option value="all" className="bg-zinc-900">
                  全部说话人轨道
                </option>
                {editableTracks.map((tr) => (
                  <option key={tr.id} value={tr.id} className="bg-zinc-900">
                    仅：{tr.name || tr.roleLabel}
                  </option>
                ))}
              </select>

              <label className="flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={skipManualCorrected}
                  onChange={(e) => setSkipManualCorrected(e.target.checked)}
                  disabled={isRunning}
                  className="rounded border-zinc-700 bg-zinc-950 text-emerald-500"
                />
                <span>跳过已手动校对段落</span>
              </label>
            </div>

            <button
              type="button"
              onClick={() => void handleRunOptimize()}
              disabled={isRunning}
              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRunning ? 'animate-spin' : ''}`} />
              <span>{isRunning ? '大模型精校中...' : result ? '重新分析精校' : '开始智能精校'}</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3 bg-zinc-950/40">
          {result?.fallbackReason && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs">
              {result.fallbackReason}
            </div>
          )}

          {!result && !isRunning && (
            <div className="py-16 text-center space-y-2">
              <Sparkles className="w-8 h-8 text-emerald-400/70 mx-auto" />
              <div className="text-sm font-medium text-zinc-200">
                点击「开始智能精校」，获取文字与时间戳优化建议
              </div>
              <div className="text-xs text-zinc-500 max-w-md mx-auto">
                将先由在线大模型结合项目专有名词词库纠错与优化断句，再与本地声学包络协同精校词级起止时间戳；所有修改均可逐条预览后再决定是否应用。
              </div>
            </div>
          )}

          {isRunning && (
            <div className="py-16 text-center space-y-3">
              <RefreshCw className="w-7 h-7 text-emerald-400 animate-spin mx-auto" />
              <div className="text-sm font-medium text-zinc-200">
                正在调用在线大模型与声学包络引擎精校文稿...
              </div>
              <div className="text-xs text-zinc-500">
                长音频将分批进行语义上下文纠错与词级时间轴重对齐，请稍候
              </div>
            </div>
          )}

          {result && !isRunning && (
            <>
              {/* Summary Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs">
                <div className="flex flex-wrap items-center gap-3 text-zinc-300">
                  <span>扫描段落: <b>{result.totalBlocks}</b></span>
                  <span className="text-emerald-300">文字优化: <b>{result.textOptimizedCount}</b></span>
                  <span className="text-amber-300">时间戳精校: <b>{result.timestampOptimizedCount}</b></span>
                  {result.avgTimestampShiftMs > 0 && (
                    <span className="text-sky-300">
                      平均时间轴校准: <b>±{result.avgTimestampShiftMs}ms</b>
                    </span>
                  )}
                  {result.acousticRefined && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px]">
                      16kHz 声学包络已对齐
                    </span>
                  )}
                </div>
                {result.diffs.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAll}
                    className="flex items-center gap-1.5 text-zinc-300 hover:text-white cursor-pointer"
                  >
                    {selectedBlockIds.size === result.diffs.length ? (
                      <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {selectedBlockIds.size === result.diffs.length ? '取消全选' : '全选建议'}
                    </span>
                  </button>
                )}
              </div>

              {/* Diff Cards */}
              {result.diffs.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-400">
                  未检测到需要调整的错别字或明显偏移的时间戳。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {result.diffs.map((diff) => {
                    const checked = selectedBlockIds.has(diff.blockId);
                    return (
                      <div
                        key={diff.blockId}
                        onClick={() => toggleBlock(diff.blockId)}
                        className={`p-3 rounded-xl border transition cursor-pointer ${
                          checked
                            ? 'bg-zinc-900/90 border-emerald-500/40'
                            : 'bg-zinc-950/60 border-zinc-800/80 opacity-65'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div className="flex items-center gap-2 text-xs">
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-zinc-500 shrink-0" />
                            )}
                            <span className="font-semibold text-zinc-200">{diff.speakerName}</span>
                            {diff.textChanged && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px]">
                                文字优化
                              </span>
                            )}
                            {diff.timestampChanged && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
                                时间戳 ±{diff.avgShiftMs}ms
                              </span>
                            )}
                            {diff.reason && (
                              <span className="text-[11px] text-zinc-400">{diff.reason}</span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-400">
                            {diff.timestampChanged ? (
                              <span>
                                <span className="line-through text-zinc-500">
                                  {formatMsTimestamp(diff.originalStartMs)}–{formatMsTimestamp(diff.originalEndMs)}
                                </span>
                                {' → '}
                                <span className="text-amber-300">
                                  {formatMsTimestamp(diff.optimizedStartMs)}–{formatMsTimestamp(diff.optimizedEndMs)}
                                </span>
                              </span>
                            ) : (
                              <span>
                                {formatMsTimestamp(diff.originalStartMs)}–{formatMsTimestamp(diff.originalEndMs)}
                              </span>
                            )}
                          </div>
                        </div>

                        {diff.textChanged ? (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                            <div className="p-2 rounded-lg bg-rose-500/8 border border-rose-500/20 text-rose-200/85 leading-relaxed">
                              <span className="text-[10px] text-rose-400 block mb-0.5">原识别文本</span>
                              {diff.originalText}
                            </div>
                            <div className="p-2 rounded-lg bg-emerald-500/8 border border-emerald-500/25 text-emerald-100 leading-relaxed">
                              <span className="text-[10px] text-emerald-400 block mb-0.5">大模型精校文本</span>
                              {diff.optimizedText}
                            </div>
                          </div>
                        ) : (
                          <div className="p-2 rounded-lg bg-zinc-950/70 border border-zinc-800/80 text-xs text-zinc-300 leading-relaxed">
                            {diff.optimizedText}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/70 flex items-center justify-between">
          <div className="text-[11px] text-zinc-500">
            应用后支持 Ctrl/Cmd+Z 随时撤销，且完整保留原始音频与已消音/口癖标记
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={!result || selectedBlockIds.size === 0 || isRunning}
              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>应用选中优化 ({selectedBlockIds.size})</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
