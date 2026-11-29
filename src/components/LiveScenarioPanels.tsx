import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Brain,
  Briefcase,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Copy,
  FileText,
  GitBranch,
  Lightbulb,
  MessageSquare,
  Mic,
  Presentation,
  Quote,
  RefreshCw,
  Send,
  Sparkles,
  Target,
  Users,
} from 'lucide-react';
import {
  LiveOutlineItem,
  LiveQuestion,
  LiveSessionSnapshot,
  LiveSpeechAssistMode,
} from '../types/liveSession';
import {
  computeCurrentSpeakerTiming,
  computeOutlineProgress,
  computeSpeechCoachReport,
  LiveSpeechAnalyticsResult,
  LogicRelationType,
  resolveEvidenceSpeakerId,
} from '../engine/liveSpeechAnalytics';
import { formatLiveMmSs } from '../engine/liveMinutesExporter';
import {
  matchSpeechTeleprompterProgress,
  parseSpeechOutlineToSlides,
} from '../engine/speechSlidesParser';
import { LogicConnectionGraph } from './LogicConnectionGraph';

const SPEAKER_BAR_COLORS = [
  'bg-blue-500',
  'bg-emerald-500',
  'bg-amber-500',
  'bg-purple-500',
  'bg-cyan-500',
  'bg-rose-500',
];

const SPEAKER_DOT_COLORS = [
  'bg-blue-400',
  'bg-emerald-400',
  'bg-amber-400',
  'bg-purple-400',
  'bg-cyan-400',
  'bg-rose-400',
];

function rmsToDbLabel(rms: number): string {
  if (!rms || rms <= 0.0005) return '-60 dB';
  const db = Math.max(-60, Math.min(0, Math.round(20 * Math.log10(rms))));
  return `${db} dB`;
}

function nextOutlineStatus(cur: LiveOutlineItem['status']): LiveOutlineItem['status'] {
  if (cur === 'not_started') return 'partial';
  if (cur === 'partial') return 'covered';
  return 'not_started';
}

function outlineBadge(status: LiveOutlineItem['status']): { label: string; cls: string } {
  switch (status) {
    case 'covered':
      return {
        label: '已覆盖',
        cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
      };
    case 'partial':
      return {
        label: '讨论中',
        cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      };
    default:
      return {
        label: '待展开',
        cls: 'bg-zinc-800 text-zinc-400 border-zinc-700',
      };
  }
}

function questionTypeMeta(type: LiveQuestion['type']): { label: string; cls: string } {
  switch (type) {
    case 'follow_up':
      return { label: '追问', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30' };
    case 'deepen':
      return { label: '深挖', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/30' };
    case 'pivot':
      return { label: '转场', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
    case 'handle_objection':
      return { label: '化解异议', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };
    default:
      return { label: '推进', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
  }
}

// ============================================================================
// 1. 播客模式主控制台（零跳动多麦电平 + 发言比例与连续/累计计时 + 提问/总结 + 大纲完成度）
// ============================================================================

interface PodcastLivePanelProps {
  snap: LiveSessionSnapshot;
  nowMs: number;
  micLevel: number;
  liveChannelLevels: Record<number, number>;
  liveTrackStatus: {
    dominantChannel: number | null;
    activeChannels: number[];
    bleedChannels: number[];
  };
  onJumpToMs: (ms: number) => void;
  onOverrideOutline: (id: string, status: LiveOutlineItem['status']) => void;
  onQuestionAction?: (questionId: string, action: 'adopted' | 'dismissed') => void;
  onRequestInsight?: () => void;
  onNotify?: (msg: string) => void;
}

export const PodcastLivePanel: React.FC<PodcastLivePanelProps> = React.memo(
  ({
    snap,
    nowMs,
    micLevel,
    liveChannelLevels,
    liveTrackStatus,
    onJumpToMs,
    onOverrideOutline,
    onQuestionAction,
    onRequestInsight,
    onNotify,
  }) => {
    const [showRefMaterials, setShowRefMaterials] = useState(false);

    const timing = useMemo(
      () =>
        computeCurrentSpeakerTiming(snap, {
          dominantChannel: liveTrackStatus.dominantChannel,
          nowElapsedMs: snap.elapsedMs,
        }),
      [snap, liveTrackStatus.dominantChannel, nowMs]
    );

    const outlineProgress = useMemo(
      () => computeOutlineProgress(snap.outline),
      [snap.outline]
    );

    const activeTrackMappings = useMemo(
      () => (snap.trackMappings ?? []).filter((m) => m.enabled),
      [snap.trackMappings]
    );

    const pendingQuestions = useMemo(
      () => snap.questions.filter((q) => q.status === 'new').slice(0, 4),
      [snap.questions]
    );

    const recentSummaries = useMemo(
      () => snap.turnSummaries.slice(-4).reverse(),
      [snap.turnSummaries]
    );

    const refText = snap.prep?.referenceMaterials?.trim() || '';

    return (
      <div className="space-y-4">
        {/* 1.1 多麦克风与角色稳定电平区（零宽度跳动） */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mic className="w-4 h-4 text-rose-400 shrink-0" />
              <h3 className="text-xs font-bold text-zinc-100">
                {activeTrackMappings.length > 0 ? '多麦克风通道与角色电平' : '录制输入电平'}
              </h3>
              {snap.prep?.topic && (
                <span className="px-2 py-0.5 rounded bg-rose-500/10 border border-rose-500/30 text-[10.5px] text-rose-200 truncate max-w-[260px]">
                  核心主题：{snap.prep.topic}
                </span>
              )}
            </div>
            {refText && (
              <button
                type="button"
                onClick={() => setShowRefMaterials((v) => !v)}
                className="px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-[11px] text-emerald-200 inline-flex items-center gap-1 cursor-pointer transition"
              >
                <BookOpen className="w-3 h-3" />
                <span>{showRefMaterials ? '收起参考资料' : '查看参考资料'}</span>
              </button>
            )}
          </div>

          {showRefMaterials && refText && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-2.5 text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-40 overflow-y-auto">
              {refText}
            </div>
          )}

          {activeTrackMappings.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {activeTrackMappings.map((m) => {
                const rms = liveChannelLevels[m.channelIndex] ?? 0;
                const ratio = Math.min(1, Math.max(0.015, rms * 4.5));
                const isDom = liveTrackStatus.dominantChannel === m.channelIndex;
                const isActive = liveTrackStatus.activeChannels.includes(m.channelIndex);
                const isBleed = liveTrackStatus.bleedChannels.includes(m.channelIndex);
                const isOverlap = !isDom && isActive && liveTrackStatus.activeChannels.length > 1;
                const spkName =
                  snap.speakers.find((s) => s.id === m.speakerId)?.name ||
                  m.speakerName ||
                  m.channelLabel;
                const barCls =
                  ratio > 0.85
                    ? 'bg-rose-500'
                    : ratio > 0.62
                      ? 'bg-amber-400'
                      : isBleed
                        ? 'bg-amber-400/80'
                        : 'bg-emerald-400';

                return (
                  <div
                    key={m.channelIndex}
                    className={`rounded-lg border px-3 py-2 space-y-1.5 transition-colors ${
                      isDom
                        ? 'border-emerald-500/55 bg-emerald-950/25'
                        : 'border-zinc-800 bg-zinc-950/75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300 shrink-0">
                          {m.channelLabel}
                        </span>
                        <span className="text-xs font-semibold text-zinc-100 truncate">
                          {spkName}
                        </span>
                        <span className="text-[10px] text-zinc-500 shrink-0">
                          {m.role === 'self' ? '主持' : '嘉宾'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="w-14 text-right font-mono tabular-nums text-[10.5px] text-zinc-400">
                          {rmsToDbLabel(rms)}
                        </span>
                        <span
                          className={`w-14 text-center py-0.5 rounded text-[10px] font-medium border shrink-0 ${
                            isDom
                              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                              : isOverlap
                                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                                : isBleed
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                  : 'bg-zinc-900 text-zinc-500 border-zinc-800'
                          }`}
                        >
                          {isDom ? '发言中' : isOverlap ? '重叠' : isBleed ? '防串音' : '静音'}
                        </span>
                      </div>
                    </div>
                    <div className="w-full h-2 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className={`w-full h-full origin-left transition-transform duration-75 ${barCls}`}
                        style={{ transform: `scaleX(${ratio.toFixed(3)})` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/75 px-3 py-2.5 flex items-center gap-3">
              <span className="text-xs text-zinc-300 shrink-0">主麦克风</span>
              <div className="flex-1 h-2.5 rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className={`w-full h-full origin-left transition-transform duration-75 ${
                    micLevel * 4.5 > 0.85
                      ? 'bg-rose-500'
                      : micLevel * 4.5 > 0.62
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{
                    transform: `scaleX(${Math.min(1, Math.max(0.015, micLevel * 4.5)).toFixed(3)})`,
                  }}
                />
              </div>
              <span className="w-14 text-right font-mono tabular-nums text-[11px] text-zinc-400 shrink-0">
                {rmsToDbLabel(micLevel)}
              </span>
              <span className="w-14 text-center py-0.5 rounded text-[10px] font-medium border bg-zinc-900 text-zinc-300 border-zinc-800 shrink-0">
                {snap.phase === 'recording' ? '采集中' : '待机'}
              </span>
            </div>
          )}
        </section>

        {/* 1.2 发言比例 + 当前发言人连续/累计发言时间 */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="lg:col-span-7 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-blue-400" />
                <span>不同发言人发言比例</span>
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                累计有效发言 {formatLiveMmSs(timing.totalActiveMs)}
              </span>
            </div>

            {timing.totalActiveMs === 0 ? (
              <div className="h-14 rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 flex items-center justify-center text-xs text-zinc-500">
                发言开始后将实时统计各位角色发言占比…
              </div>
            ) : (
              <>
                <div className="h-3.5 rounded-full bg-zinc-800 overflow-hidden flex">
                  {timing.speakers.map((sp, idx) => (
                    <div
                      key={sp.speakerId}
                      style={{ width: `${Math.max(2, sp.sharePct)}%` }}
                      className={`${SPEAKER_BAR_COLORS[idx % SPEAKER_BAR_COLORS.length]} h-full transition-all duration-300`}
                      title={`${sp.speakerName}：${sp.sharePct}% (${formatLiveMmSs(sp.cumulativeMs)})`}
                    />
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {timing.speakers.map((sp, idx) => (
                    <div
                      key={sp.speakerId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 text-xs"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            SPEAKER_DOT_COLORS[idx % SPEAKER_DOT_COLORS.length]
                          }`}
                        />
                        <span className="text-zinc-200 font-medium truncate">{sp.speakerName}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-zinc-300 shrink-0">
                        {sp.sharePct}% · {formatLiveMmSs(sp.cumulativeMs)}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>

          <section
            className={`lg:col-span-5 rounded-xl border p-3.5 space-y-2.5 ${
              timing.isLongTurn
                ? 'border-amber-500/45 bg-amber-950/20'
                : 'border-zinc-800 bg-zinc-900/60'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-emerald-400" />
                <span>当前发言人计时</span>
              </h3>
              {timing.isLongTurn && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-[10px] text-amber-200">
                  连续较长，可适时互动
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3 py-2">
              <span className="text-sm font-semibold text-zinc-100 truncate">
                {timing.currentSpeakerName}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-zinc-300 shrink-0">
                {timing.currentSpeakerRole === 'self' ? '主持' : '嘉宾'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                <div className="text-[10px] text-zinc-400">当前连续发言</div>
                <div className="text-lg font-bold font-mono tabular-nums text-emerald-300">
                  {formatLiveMmSs(timing.continuousMs)}
                </div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                <div className="text-[10px] text-zinc-400">本场累计发言</div>
                <div className="text-lg font-bold font-mono tabular-nums text-blue-300">
                  {formatLiveMmSs(timing.cumulativeMs)}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* 1.3 当前内容提问/总结建议 + 采访大纲完成度 */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* 左：当前内容的提问或总结建议 */}
          <section className="lg:col-span-7 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>当前内容提问与总结建议</span>
              </h3>
              {onRequestInsight && (
                <button
                  type="button"
                  disabled={snap.llmStatus === 'disabled' || snap.llmStatus === 'thinking'}
                  onClick={onRequestInsight}
                  className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-45 text-[11px] text-zinc-200 cursor-pointer"
                >
                  {snap.llmStatus === 'thinking' ? '分析中…' : '刷新建议'}
                </button>
              )}
            </div>

            {snap.llmStatus === 'error' && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-950/25 px-2.5 py-2 text-[11px] text-rose-200">
                {snap.llmMessage || 'AI 洞察生成失败，请检查模型配置或网络后重试'}
              </div>
            )}

            {pendingQuestions.length > 0 ? (
              <div className="space-y-2">
                {pendingQuestions.map((q) => {
                  const meta = questionTypeMeta(q.type);
                  return (
                    <div
                      key={q.id}
                      className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] shrink-0 ${meta.cls}`}>
                            {meta.label}
                          </span>
                          {typeof q.evidenceMs === 'number' && q.evidenceMs >= 0 && (
                            <button
                              type="button"
                              onClick={() => onJumpToMs(q.evidenceMs!)}
                              title={`来自录音 ${formatLiveMmSs(q.evidenceMs)}，点击定位对应发言`}
                              className="px-1.5 py-0.5 rounded border border-blue-500/35 bg-blue-500/15 hover:bg-blue-500/25 text-[10px] font-mono text-blue-300 shrink-0 cursor-pointer transition"
                            >
                              来自 {formatLiveMmSs(q.evidenceMs)}
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(q.text);
                              onNotify?.('已复制提问建议');
                            }}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-300 cursor-pointer"
                          >
                            复制
                          </button>
                          {onQuestionAction && (
                            <>
                              <button
                                type="button"
                                onClick={() => onQuestionAction(q.id, 'adopted')}
                                className="px-1.5 py-0.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 text-[10px] text-emerald-300 cursor-pointer"
                              >
                                已问
                              </button>
                              <button
                                type="button"
                                onClick={() => onQuestionAction(q.id, 'dismissed')}
                                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-400 cursor-pointer"
                              >
                                忽略
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="text-xs font-medium text-zinc-100 leading-snug">{q.text}</p>
                      {q.why && <p className="text-[11px] text-zinc-400">{q.why}</p>}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-3 text-xs text-zinc-500">
                随着对话推进，将在此推荐最适合当下切入的追问或转场建议…
              </div>
            )}

            {(recentSummaries.length > 0 || snap.keyPoints.length > 0) && (
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-cyan-300">实时内容总结</div>
                {recentSummaries.map((ts, idx) => (
                  <button
                    key={`${ts.startMs}-${idx}`}
                    type="button"
                    onClick={() => onJumpToMs(ts.startMs)}
                    className="w-full text-left text-[11px] text-zinc-300 hover:text-white flex items-start gap-2 cursor-pointer"
                  >
                    <span className="font-mono text-blue-400 shrink-0">
                      [{formatLiveMmSs(ts.startMs)}]
                    </span>
                    <span className="leading-snug">{ts.summary}</span>
                  </button>
                ))}
                {recentSummaries.length === 0 &&
                  snap.keyPoints.slice(0, 3).map((kp, i) => (
                    <div key={i} className="text-[11px] text-zinc-300">
                      • {kp}
                    </div>
                  ))}
              </div>
            )}
          </section>

          {/* 右：采访大纲完成度 */}
          <section className="lg:col-span-5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
                <Target className="w-3.5 h-3.5 text-emerald-400" />
                <span>采访大纲完成度</span>
              </h3>
              {outlineProgress.total > 0 && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-mono tabular-nums text-emerald-300">
                  {outlineProgress.coveredCount}/{outlineProgress.total} · {outlineProgress.completionPct}%
                </span>
              )}
            </div>

            {outlineProgress.total > 0 ? (
              <>
                <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all duration-300"
                    style={{ width: `${outlineProgress.completionPct}%` }}
                  />
                </div>
                <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
                  {snap.outline.map((item) => {
                    const badge = outlineBadge(item.status);
                    return (
                      <div
                        key={item.id}
                        onClick={() => onOverrideOutline(item.id, nextOutlineStatus(item.status))}
                        title="点击手动切换大纲覆盖状态"
                        className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800/70 p-2 space-y-1 cursor-pointer transition"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs text-zinc-200 leading-snug">{item.text}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] shrink-0 ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        {item.note && <p className="text-[10.5px] text-zinc-400">{item.note}</p>}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-xs text-zinc-500 text-center">
                本次未设置采访大纲；可在会前准备中每行填写一条采访问题，实时跟踪覆盖进度。
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }
);
PodcastLivePanel.displayName = 'PodcastLivePanel';

// ============================================================================
// 2. 演讲模式主视图（演讲内容思维导图 + 演讲习惯总结与教练建议）
// ============================================================================

const RELATION_STYLE: Record<LogicRelationType, string> = {
  viewpoint: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
  story: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
  causal: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  contrast: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  progression: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  example: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40',
  conclusion: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  outline: 'bg-zinc-700/40 text-zinc-300 border-zinc-600/50',
};

interface SpeechMindMapCoachPanelProps {
  snap: LiveSessionSnapshot;
  analytics: LiveSpeechAnalyticsResult;
  onJumpToMs: (ms: number) => void;
  onQuestionAction?: (questionId: string, action: 'adopted' | 'dismissed') => void;
  onOverrideOutline?: (id: string, status: LiveOutlineItem['status']) => void;
  onGenerateAiLogicMap?: () => void;
  onNotify?: (msg: string) => void;
}

export const SpeechMindMapCoachPanel: React.FC<SpeechMindMapCoachPanelProps> = ({
  snap,
  analytics,
  onJumpToMs,
  onQuestionAction,
  onOverrideOutline,
  onGenerateAiLogicMap,
  onNotify,
}) => {
  const slides = useMemo(() => {
    if (snap.prep?.speechSlides && snap.prep.speechSlides.length > 0) {
      return snap.prep.speechSlides;
    }
    if (snap.outline.length > 0) {
      return parseSpeechOutlineToSlides(snap.outline.map((o) => o.text).join('\n'));
    }
    return [];
  }, [snap.prep?.speechSlides, snap.outline]);

  const initialMode: LiveSpeechAssistMode =
    snap.prep?.speechAssistMode === 'teleprompter' || snap.prep?.speechAssistMode === 'summary'
      ? snap.prep.speechAssistMode
      : 'both';
  const [viewMode, setViewMode] = useState<LiveSpeechAssistMode>(initialMode);
  const [currentSlideIdx, setCurrentSlideIdx] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);
  const [fontScale, setFontScale] = useState<'md' | 'lg' | 'xl'>('lg');

  useEffect(() => {
    setCurrentSlideIdx(0);
    setViewMode(
      snap.prep?.speechAssistMode === 'teleprompter' || snap.prep?.speechAssistMode === 'summary'
        ? snap.prep.speechAssistMode
        : 'both'
    );
  }, [snap.sessionId, snap.prep?.speechAssistMode]);

  const teleprompterMatch = useMemo(
    () =>
      matchSpeechTeleprompterProgress(
        slides,
        snap.utterances,
        snap.partial?.text ?? '',
        currentSlideIdx
      ),
    [slides, snap.utterances, snap.partial?.text, currentSlideIdx]
  );

  useEffect(() => {
    if (!autoFollow || slides.length === 0) return;
    if (teleprompterMatch.suggestedSlideIdx > currentSlideIdx) {
      setCurrentSlideIdx(teleprompterMatch.suggestedSlideIdx);
    }
  }, [autoFollow, slides.length, teleprompterMatch.suggestedSlideIdx, currentSlideIdx]);

  const coach = useMemo(
    () => computeSpeechCoachReport(analytics, snap),
    [analytics, snap]
  );

  const outlineProgress = useMemo(() => computeOutlineProgress(snap.outline), [snap.outline]);
  const showTeleprompter = viewMode === 'both' || viewMode === 'teleprompter';
  const showSummary = viewMode === 'both' || viewMode === 'summary';

  const safeSlideIdx = slides.length > 0 ? Math.min(currentSlideIdx, slides.length - 1) : 0;
  const currentSlide = slides[safeSlideIdx];
  const nextSlide = slides[safeSlideIdx + 1];

  const handleCopySpeechSummary = () => {
    const parts: string[] = [];
    if (snap.finalSummary?.overview) {
      parts.push(`【演讲总览】\n${snap.finalSummary.overview}`);
    }
    if (snap.keyPoints.length > 0) {
      parts.push(`【核心要点】\n${snap.keyPoints.map((k) => `- ${k}`).join('\n')}`);
    }
    if (snap.turnSummaries.length > 0) {
      parts.push(
        `【分节总结】\n${snap.turnSummaries
          .map((t) => `- [${formatLiveMmSs(t.startMs)}] ${t.summary}`)
          .join('\n')}`
      );
    }
    if (parts.length === 0) {
      onNotify?.('暂无可复制的演讲总结内容');
      return;
    }
    void navigator.clipboard.writeText(parts.join('\n\n'));
    onNotify?.('已复制演讲总结到剪贴板');
  };

  return (
    <div className="space-y-4">
      {/* 顶部模式切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-zinc-300">
          <Presentation className="w-4 h-4 text-purple-400" />
          <span className="font-semibold text-zinc-100">演讲辅助工作台</span>
          {snap.prep?.speechSourceFileName && (
            <span className="px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-[10.5px] text-purple-200 truncate max-w-[180px]">
              {snap.prep.speechSourceFileName}
            </span>
          )}
        </div>
        <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
          {(
            [
              { id: 'both', label: '全部视图' },
              { id: 'teleprompter', label: '专注提词' },
              { id: 'summary', label: '总结与导图' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewMode(tab.id)}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                viewMode === tab.id
                  ? 'bg-purple-600 text-white font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2.0 实时智能提词器 */}
      {showTeleprompter && (
        <section className="rounded-xl border border-indigo-500/35 bg-gradient-to-br from-indigo-950/30 via-zinc-900/80 to-zinc-950/90 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-indigo-400" />
              <h3 className="text-xs font-bold text-zinc-100">演讲提词器</h3>
              {slides.length > 0 && (
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 text-[11px] font-mono text-indigo-200">
                  第 {safeSlideIdx + 1} / {slides.length} 页
                </span>
              )}
            </div>

            {slides.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoFollow}
                    onChange={(e) => setAutoFollow(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-900 text-indigo-500 focus:ring-0"
                  />
                  <span>自动跟随</span>
                </label>

                <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[10.5px]">
                  {(
                    [
                      { id: 'md', label: '标准' },
                      { id: 'lg', label: '大' },
                      { id: 'xl', label: '超大' },
                    ] as const
                  ).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setFontScale(sz.id)}
                      className={`px-1.5 py-0.5 rounded cursor-pointer ${
                        fontScale === sz.id
                          ? 'bg-zinc-800 text-white font-medium'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>

                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safeSlideIdx <= 0}
                    onClick={() => {
                      setAutoFollow(false);
                      setCurrentSlideIdx((i) => Math.max(0, i - 1));
                    }}
                    className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-35 text-zinc-200 cursor-pointer"
                    title="上一页"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={safeSlideIdx >= slides.length - 1}
                    onClick={() => {
                      setAutoFollow(false);
                      setCurrentSlideIdx((i) => Math.min(slides.length - 1, i + 1));
                    }}
                    className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-35 text-zinc-200 cursor-pointer"
                    title="下一页"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {slides.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 py-5 px-3 text-center text-xs text-zinc-500">
              创建本次演讲时未导入 PPT 或大纲；下一次可在准备页导入 `.pptx` 或输入提词大纲以开启逐页提词。
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-purple-400 transition-all duration-300"
                  style={{
                    width: `${Math.round(((safeSlideIdx + 1) / Math.max(1, slides.length)) * 100)}%`,
                  }}
                />
              </div>

              <div className="rounded-xl border border-indigo-500/30 bg-zinc-950/85 p-4 space-y-3">
                <div
                  className={`font-bold text-white leading-snug ${
                    fontScale === 'xl'
                      ? 'text-xl'
                      : fontScale === 'lg'
                        ? 'text-base'
                        : 'text-sm'
                  }`}
                >
                  {currentSlide.title}
                </div>

                {currentSlide.bullets.length > 0 && (
                  <ul
                    className={`space-y-1.5 ${
                      fontScale === 'xl'
                        ? 'text-base'
                        : fontScale === 'lg'
                          ? 'text-sm'
                          : 'text-xs'
                    }`}
                  >
                    {currentSlide.bullets.map((b, bIdx) => {
                      const isCovered = teleprompterMatch.coveredBulletIndices.includes(bIdx);
                      return (
                        <li
                          key={bIdx}
                          className={`flex items-start gap-2 rounded-md px-2 py-1 transition ${
                            isCovered
                              ? 'bg-emerald-500/10 text-emerald-300'
                              : 'text-zinc-100'
                          }`}
                        >
                          <span className="mt-1 w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
                          <span className={isCovered ? 'line-through decoration-emerald-500/60' : ''}>
                            {b}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {currentSlide.speakerNotes && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 leading-relaxed">
                    <span className="font-semibold text-amber-300 mr-1.5">提词备注：</span>
                    {currentSlide.speakerNotes}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {slides.map((sl, idx) => (
                    <button
                      key={sl.id}
                      type="button"
                      onClick={() => {
                        setAutoFollow(false);
                        setCurrentSlideIdx(idx);
                      }}
                      title={sl.title}
                      className={`px-2 py-0.5 rounded text-[10.5px] font-mono cursor-pointer transition ${
                        idx === safeSlideIdx
                          ? 'bg-indigo-600 text-white font-semibold'
                          : idx < safeSlideIdx
                            ? 'bg-zinc-800/80 text-zinc-400 hover:text-zinc-200'
                            : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      P{sl.pageNumber}
                    </button>
                  ))}
                </div>
                {nextSlide && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoFollow(false);
                      setCurrentSlideIdx(safeSlideIdx + 1);
                    }}
                    className="text-[11px] text-zinc-400 hover:text-indigo-300 truncate max-w-[260px] cursor-pointer"
                  >
                    下一页预告：{nextSlide.title} →
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 2.0.5 演讲实时总结与大纲覆盖 */}
      {showSummary && (
        <section className="rounded-xl border border-cyan-500/30 bg-zinc-900/70 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-cyan-400" />
              <h3 className="text-xs font-bold text-zinc-100">演讲实时总结与要点</h3>
              {outlineProgress.total > 0 && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10.5px] font-mono text-emerald-300">
                  大纲覆盖 {outlineProgress.coveredCount}/{outlineProgress.total} ({outlineProgress.completionPct}%)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleCopySpeechSummary}
              className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[10.5px] text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              <span>复制总结</span>
            </button>
          </div>

          {snap.outline.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {snap.outline.map((item) => {
                const badge = outlineBadge(item.status);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      onOverrideOutline?.(item.id, nextOutlineStatus(item.status))
                    }
                    className={`px-2 py-1 rounded-lg border text-[11px] inline-flex items-center gap-1.5 cursor-pointer transition ${badge.cls}`}
                    title="点击切换该页/大纲覆盖状态"
                  >
                    <span className="truncate max-w-[200px]">{item.text}</span>
                    <span className="opacity-75 text-[10px]">· {badge.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {snap.keyPoints.length === 0 && snap.turnSummaries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 py-3 text-center text-xs text-zinc-500">
              演讲进行中将自动提炼关键要点与分节总结…
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {snap.keyPoints.length > 0 && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-cyan-300">关键要点</div>
                  <ul className="space-y-1 text-[11px] text-zinc-200 list-disc pl-4">
                    {snap.keyPoints.slice(0, 6).map((kp, i) => (
                      <li key={i}>{kp}</li>
                    ))}
                  </ul>
                </div>
              )}
              {snap.turnSummaries.length > 0 && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-1.5 max-h-40 overflow-y-auto">
                  <div className="text-[11px] font-semibold text-blue-300">分节总结</div>
                  {snap.turnSummaries.map((ts, idx) => (
                    <button
                      key={`${ts.startMs}-${idx}`}
                      type="button"
                      onClick={() => onJumpToMs(ts.startMs)}
                      className="w-full text-left text-[11px] text-zinc-300 hover:text-white flex items-start gap-1.5 cursor-pointer"
                    >
                      <span className="font-mono text-blue-400 shrink-0">
                        [{formatLiveMmSs(ts.startMs)}]
                      </span>
                      <span className="leading-snug">{ts.summary}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2.1 演讲内容思维导图 */}
      {showSummary && (
        <section className="rounded-xl border border-purple-500/35 bg-zinc-900/70 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-purple-400" />
            <h3 className="text-xs font-bold text-zinc-100">演讲内容思维导图</h3>
            <span className="text-[11px] text-zinc-400">
              自动提炼演讲主线、核心论点、案例支点与因果/转折/递进脉络
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {(
              [
                { label: '因果', count: analytics.logicMap.connectorCounts.causal, cls: RELATION_STYLE.causal },
                { label: '转折', count: analytics.logicMap.connectorCounts.contrast, cls: RELATION_STYLE.contrast },
                { label: '递进', count: analytics.logicMap.connectorCounts.progression, cls: RELATION_STYLE.progression },
                { label: '举例', count: analytics.logicMap.connectorCounts.example, cls: RELATION_STYLE.example },
                { label: '总结', count: analytics.logicMap.connectorCounts.conclusion, cls: RELATION_STYLE.conclusion },
              ] as const
            ).map((c) => (
              <span key={c.label} className={`px-1.5 py-0.5 rounded border ${c.cls}`}>
                {c.label} {c.count}
              </span>
            ))}
          </div>
        </div>

        {analytics.logicMap.nodes.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 py-6 px-4 text-center text-xs text-zinc-500 space-y-2.5">
            <p>演讲开始后，将自动梳理主题分支、核心论点与案例论据生成结构化思维导图…</p>
            {snap.utterances.length > 0 && onGenerateAiLogicMap && (
              <button
                type="button"
                onClick={onGenerateAiLogicMap}
                disabled={snap.logicMapStatus === 'generating'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-500/45 bg-purple-500/20 hover:bg-purple-500/30 text-purple-100 text-[11px] font-medium cursor-pointer transition disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {snap.logicMapStatus === 'generating'
                    ? 'AI 正在提炼思维导图…'
                    : '使用 AI 立即生成思维导图'}
                </span>
              </button>
            )}
          </div>
        ) : (
          <LogicConnectionGraph
            logicMap={analytics.logicMap}
            onJumpToMs={onJumpToMs}
            onQuestionAction={onQuestionAction}
            onGenerateAi={onGenerateAiLogicMap}
            isGeneratingAi={snap.logicMapStatus === 'generating'}
            aiError={snap.logicMapError}
            canGenerateAi={snap.utterances.length > 0}
          />
        )}
      </section>
      )}

      {/* 2.2 演讲习惯总结与教练建议 */}
      {showSummary && (
      <section className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-950/20 via-zinc-900/75 to-zinc-900/80 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
            <Brain className="w-4 h-4 text-emerald-400" />
            <span>演讲习惯总结与教练建议</span>
          </h3>
          <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200">
            表达风格：{analytics.habits.dominantPattern}
          </span>
        </div>

        <p className="text-xs text-zinc-200 leading-relaxed rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5">
          {coach.summary}
        </p>

        {coach.strengths.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {coach.strengths.map((st, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-200"
              >
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>{st}</span>
              </span>
            ))}
          </div>
        )}

        {coach.coachingAdvice.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {coach.coachingAdvice.map((item) => {
              const priCls =
                item.priority === 'high'
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                  : item.priority === 'medium'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    : 'bg-blue-500/15 text-blue-300 border-blue-500/35';
              const priLabel =
                item.priority === 'high' ? '重点改进' : item.priority === 'medium' ? '建议优化' : '进阶微调';
              return (
                <div
                  key={item.id}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5">
                      <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                      <span>{item.area}</span>
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] ${priCls}`}>
                      {priLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-snug">{item.observation}</p>
                  <p className="text-[11px] text-zinc-200 leading-snug">
                    <span className="text-emerald-300 font-medium">建议：</span>
                    {item.action}
                  </p>
                  <p className="text-[10.5px] text-cyan-300/90 leading-snug">
                    <span className="font-medium">练习：</span>
                    {item.drill}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}
    </div>
  );
};

// ============================================================================
// 3. 聊天模式主视图（AI 驱动 · 聊天有用信息收集箱：故事 / 观点 / 金句）
// ============================================================================

interface ChatDynamicsAndInfoPanelProps {
  snap: LiveSessionSnapshot;
  analytics?: LiveSpeechAnalyticsResult;
  totalUtteranceCount?: number;
  onRequestInsight?: () => void;
  onSendDiscussionAi?: (text: string) => Promise<{ ok: boolean; error?: string }>;
  onJumpToMs: (ms: number) => void;
  onNotify?: (msg: string) => void;
}

const CHAT_SPEAKER_BADGE_COLORS = [
  'bg-blue-500/15 text-blue-300 border-blue-500/35',
  'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  'bg-amber-500/15 text-amber-300 border-amber-500/35',
  'bg-purple-500/15 text-purple-300 border-purple-500/35',
  'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
];

export const ChatDynamicsAndInfoPanel: React.FC<ChatDynamicsAndInfoPanelProps> = ({
  snap,
  totalUtteranceCount,
  onRequestInsight,
  onSendDiscussionAi,
  onJumpToMs,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<'all' | 'stories' | 'viewpoints' | 'quotes'>('all');
  const [aiPromptInput, setAiPromptInput] = useState('');
  const [askingAiRole, setAskingAiRole] = useState(false);

  const stories = snap.profile.stories ?? [];
  const viewpoints = snap.profile.viewpoints ?? [];
  const quotes = snap.profile.quotes ?? [];
  const coreCount = stories.length + viewpoints.length + quotes.length;
  const capturedFields = (snap.targetFields ?? []).filter((tf) => tf.value);
  const hasSupplementary =
    snap.keyPoints.length > 0 ||
    snap.profile.background.length > 0 ||
    capturedFields.length > 0;

  const speakerBadgeLookup = useMemo(() => {
    const map = new Map<string, { name: string; cls: string }>();
    snap.speakers.forEach((sp, idx) => {
      map.set(sp.id, {
        name: sp.name,
        cls: CHAT_SPEAKER_BADGE_COLORS[idx % CHAT_SPEAKER_BADGE_COLORS.length],
      });
    });
    return map;
  }, [snap.speakers]);

  const getSpeakerBadge = (speakerId: string | undefined, evidenceMs: number) => {
    if (snap.speakers.length <= 1) return undefined;
    const resolvedId = resolveEvidenceSpeakerId(speakerId, evidenceMs, snap.utterances);
    return resolvedId ? speakerBadgeLookup.get(resolvedId) : undefined;
  };

  const copySingleItem = (text: string, label: string) => {
    void navigator.clipboard.writeText(text);
    onNotify?.(`已复制${label}`);
  };

  const handleCopyUsefulInfo = () => {
    const lines: string[] = [];
    if (stories.length > 0) {
      lines.push('【故事与案例】');
      stories.forEach((s) => {
        const spk = getSpeakerBadge(s.speakerId, s.evidenceMs);
        const spkTag = spk ? `（${spk.name}）` : '';
        lines.push(`- [${formatLiveMmSs(s.evidenceMs)}] ${s.title}${spkTag}：${s.gist}`);
      });
    }
    if (viewpoints.length > 0) {
      lines.push(`${lines.length > 0 ? '\n' : ''}【核心观点】`);
      viewpoints.forEach((v) => {
        const spk = getSpeakerBadge(v.speakerId, v.evidenceMs);
        const spkTag = spk ? `（${spk.name}）` : '';
        const sup = v.support ? `（论据：${v.support}）` : '';
        lines.push(
          `- [${formatLiveMmSs(v.evidenceMs)}] ${v.title ? `${v.title}：` : ''}${v.claim}${spkTag}${sup}`
        );
      });
    }
    if (quotes.length > 0) {
      lines.push(`${lines.length > 0 ? '\n' : ''}【精彩金句】`);
      quotes.forEach((q) => {
        const spk = getSpeakerBadge(q.speakerId, q.evidenceMs);
        const spkTag = spk ? `（${spk.name}）` : '';
        const ctx = q.context ? `（${q.context}）` : '';
        lines.push(`- [${formatLiveMmSs(q.evidenceMs)}] 「${q.text}」${spkTag}${ctx}`);
      });
    }
    if (snap.keyPoints.length > 0) {
      lines.push(`${lines.length > 0 ? '\n' : ''}【关键结论与要点】`);
      snap.keyPoints.forEach((kp) => lines.push(`- ${kp}`));
    }
    if (snap.profile.background.length > 0) {
      lines.push(`${lines.length > 0 ? '\n' : ''}【背景与事实线索】`);
      snap.profile.background.forEach((b) =>
        lines.push(`- [${formatLiveMmSs(b.evidenceMs)}] ${b.text}`)
      );
    }
    if (capturedFields.length > 0) {
      lines.push(`${lines.length > 0 ? '\n' : ''}【待确认信息收集】`);
      capturedFields.forEach((tf) => {
        lines.push(`- ${tf.label}：${tf.value}`);
      });
    }
    if (lines.length === 0) {
      onNotify?.('暂无已收集的有用信息');
      return;
    }
    void navigator.clipboard.writeText(lines.join('\n'));
    onNotify?.('已复制聊天有用信息到剪贴板');
  };

  const utteranceTotal = totalUtteranceCount ?? snap.utterances.length;
  const isAiDisabled = snap.llmStatus === 'disabled';
  const isAiThinking = snap.llmStatus === 'thinking';
  const canTriggerExtract =
    Boolean(onRequestInsight) && !isAiDisabled && !isAiThinking && utteranceTotal > 0;

  const showStories = activeTab === 'all' || activeTab === 'stories';
  const showViewpoints = activeTab === 'all' || activeTab === 'viewpoints';
  const showQuotes = activeTab === 'all' || activeTab === 'quotes';
  const aiRoleEnabled = Boolean(snap.prep?.aiParticipantEnabled);
  const aiRoleName = snap.prep?.aiParticipantRoleName?.trim() || '头脑风暴伙伴';
  const aiRoleMsgs = snap.discussionAiMessages ?? [];

  const handleAskAiRole = async (customText?: string) => {
    if (!onSendDiscussionAi || askingAiRole) return;
    const msg =
      (customText ?? aiPromptInput).trim() ||
      `请以「${aiRoleName}」的角度结合当前主题与讨论内容发表一条看法`;
    if (!customText) setAiPromptInput('');
    setAskingAiRole(true);
    try {
      const res = await onSendDiscussionAi(msg);
      if (!res.ok && res.error) {
        onNotify?.(res.error);
      }
    } finally {
      setAskingAiRole(false);
    }
  };

  return (
    <div className="space-y-4">
      {(aiRoleEnabled || aiRoleMsgs.length > 0) && (
        <section className="rounded-xl border border-indigo-500/35 bg-gradient-to-br from-indigo-950/25 via-zinc-900/75 to-zinc-900/85 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-300" />
              <h3 className="text-xs font-bold text-zinc-100">
                AI 参会角色：{aiRoleName}
              </h3>
              {snap.prep?.aiParticipantPersona && (
                <span className="text-[10px] text-zinc-400 truncate max-w-[260px]">
                  ({snap.prep.aiParticipantPersona})
                </span>
              )}
            </div>
            {onSendDiscussionAi && (
              <button
                type="button"
                disabled={askingAiRole}
                onClick={() => void handleAskAiRole(`请结合刚才大家的讨论，从「${aiRoleName}」视角补充一个新点子或反问`)}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-[11px] font-medium text-white cursor-pointer transition"
              >
                {askingAiRole ? '思考发言中…' : '请 AI 发言'}
              </button>
            )}
          </div>

          {aiRoleMsgs.length > 0 && (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {aiRoleMsgs.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-lg px-2.5 py-2 text-xs border ${
                    m.role === 'assistant'
                      ? 'bg-indigo-500/10 border-indigo-500/30 text-zinc-100'
                      : 'bg-zinc-900/80 border-zinc-800 text-zinc-300'
                  }`}
                >
                  <div className="text-[10px] font-semibold text-indigo-300 mb-0.5">
                    {m.role === 'assistant' ? m.roleName || aiRoleName : '现场提问'}
                  </div>
                  <p className="leading-relaxed">{m.text}</p>
                </div>
              ))}
            </div>
          )}

          {onSendDiscussionAi && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={aiPromptInput}
                onChange={(e) => setAiPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAskAiRole();
                  }
                }}
                placeholder={`向「${aiRoleName}」提问或指定讨论方向…`}
                className="flex-1 h-7 px-2.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                disabled={askingAiRole}
                onClick={() => void handleAskAiRole()}
                className="h-7 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer shrink-0"
              >
                发送
              </button>
            </div>
          )}
        </section>
      )}

      <section className="rounded-xl border border-cyan-500/30 bg-gradient-to-br from-cyan-950/20 via-zinc-900/75 to-zinc-900/80 p-3.5 space-y-3">
        {/* 顶栏：主标题 + AI 驱动标识 + 操作按钮 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="w-4 h-4 text-amber-400" />
            <h3 className="text-xs font-bold text-zinc-100">讨论有用信息收集箱</h3>
            <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[10px] text-cyan-200 inline-flex items-center gap-1">
              <Sparkles className="w-3 h-3" />
              <span>AI 分析驱动</span>
            </span>
            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300">
              {coreCount} 条核心沉淀
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onRequestInsight && (
              <button
                type="button"
                onClick={onRequestInsight}
                disabled={!canTriggerExtract}
                title={
                  isAiDisabled
                    ? '未配置或未启用 AI 大模型，无法执行智能提炼'
                    : utteranceTotal === 0
                      ? '等待发言内容后即可触发 AI 提炼'
                      : '立即调用 AI 分析对话并提炼故事、观点与金句'
                }
                className="px-2.5 py-1 rounded-lg bg-cyan-600/25 hover:bg-cyan-600/35 disabled:opacity-45 disabled:cursor-not-allowed border border-cyan-500/40 text-[11px] text-cyan-100 inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <RefreshCw className={`w-3 h-3 ${isAiThinking ? 'animate-spin' : ''}`} />
                <span>{isAiThinking ? 'AI 提炼中…' : '立即 AI 提炼'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyUsefulInfo}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-200 inline-flex items-center gap-1 cursor-pointer transition"
            >
              <Copy className="w-3 h-3" />
              <span>复制全部</span>
            </button>
          </div>
        </div>

        {/* AI 依赖状态提示条 */}
        {isAiDisabled && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>
              「聊天有用信息收集箱（故事 / 观点 / 金句）」依赖 AI 大模型实时语义分析。当前未启用或未配置 AI 模型（{snap.llmMessage || '请在 AI 平台配置中开启'}），仅执行语音转写。
            </span>
          </div>
        )}

        {snap.llmStatus === 'error' && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200 flex items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span>AI 分析异常：{snap.llmMessage || '请检查模型配置或网络状态后重试'}</span>
            </div>
            {onRequestInsight && utteranceTotal > 0 && (
              <button
                type="button"
                onClick={onRequestInsight}
                className="px-2 py-0.5 rounded border border-rose-400/40 bg-rose-500/20 hover:bg-rose-500/30 text-[10.5px] text-rose-100 shrink-0 cursor-pointer"
              >
                重试提炼
              </button>
            )}
          </div>
        )}

        {isAiThinking && (
          <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-[11px] text-cyan-200 flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-cyan-400 animate-pulse shrink-0" />
            <span>AI 正在分析最新聊天内容，提炼故事、观点与金句…</span>
          </div>
        )}

        {/* 分类筛选标签 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `全部 (${coreCount})` },
              { id: 'stories', label: `故事 (${stories.length})` },
              { id: 'viewpoints', label: `观点 (${viewpoints.length})` },
              { id: 'quotes', label: `金句 (${quotes.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] border cursor-pointer transition ${
                activeTab === tab.id
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/45 font-semibold'
                  : 'bg-zinc-950/60 text-zinc-400 border-zinc-800 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 三大核心分区：故事 / 观点 / 金句 */}
        {coreCount === 0 && !hasSupplementary ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 py-6 px-4 text-center text-xs text-zinc-400 space-y-1.5">
            <p className="text-zinc-300 font-medium">
              {isAiDisabled
                ? 'AI 分析未开启，暂无法自动提取故事、观点与金句'
                : '聊天展开后，AI 将自动沉淀对话中的故事、观点与金句…'}
            </p>
            <p className="text-[11px] text-zinc-500">
              {isAiDisabled
                ? '配置并启用 AI 模型后，可随时点击上方「立即 AI 提炼」生成收集箱内容。'
                : '支持点击时间戳回溯原声片段，或一键复制单条与全部收集结果。'}
            </p>
          </div>
        ) : (
          <div
            className={`grid gap-3 ${
              activeTab === 'all' ? 'grid-cols-1 lg:grid-cols-3' : 'grid-cols-1'
            }`}
          >
            {/* 1. 故事 */}
            {showStories && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/65 p-3 space-y-2 flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11.5px] font-semibold text-purple-300 flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5" />
                    <span>故事</span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500">{stories.length} 项</span>
                </div>
                {stories.length === 0 ? (
                  <div className="flex-1 rounded-md border border-dashed border-zinc-800/80 bg-zinc-900/40 py-4 px-2 text-center text-[11px] text-zinc-500">
                    暂未提取到故事或案例…
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {stories.map((st, i) => {
                      const spk = getSpeakerBadge(st.speakerId, st.evidenceMs);
                      return (
                        <div
                          key={i}
                          className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-xs font-semibold text-zinc-100 leading-snug">
                              {st.title}
                            </span>
                            <button
                              type="button"
                              onClick={() => copySingleItem(`${st.title}：${st.gist}`, '故事')}
                              title="复制该条故事"
                              className="text-zinc-500 hover:text-zinc-200 p-0.5 cursor-pointer shrink-0"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                          <p className="text-[11px] text-zinc-300 leading-relaxed">{st.gist}</p>
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => onJumpToMs(st.evidenceMs)}
                              className="text-[10px] font-mono text-blue-400 hover:underline cursor-pointer"
                            >
                              [{formatLiveMmSs(st.evidenceMs)}]
                            </button>
                            {spk && (
                              <span className={`px-1.5 py-0.2 rounded border text-[9.5px] ${spk.cls}`}>
                                {spk.name}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 2. 观点 */}
            {showViewpoints && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/65 p-3 space-y-2 flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11.5px] font-semibold text-blue-300 flex items-center gap-1.5">
                    <Compass className="w-3.5 h-3.5" />
                    <span>观点</span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500">{viewpoints.length} 项</span>
                </div>
                {viewpoints.length === 0 ? (
                  <div className="flex-1 rounded-md border border-dashed border-zinc-800/80 bg-zinc-900/40 py-4 px-2 text-center text-[11px] text-zinc-500">
                    暂未提取到核心观点…
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {viewpoints.map((vp, i) => {
                      const spk = getSpeakerBadge(vp.speakerId, vp.evidenceMs);
                      return (
                        <div
                          key={i}
                          className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-xs font-medium text-zinc-100 leading-snug">
                              {vp.title ? `${vp.title}：${vp.claim}` : vp.claim}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                copySingleItem(
                                  `${vp.title ? `${vp.title}：` : ''}${vp.claim}${vp.support ? `（论据：${vp.support}）` : ''}`,
                                  '观点'
                                )
                              }
                              title="复制该条观点"
                              className="text-zinc-500 hover:text-zinc-200 p-0.5 cursor-pointer shrink-0"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                          {vp.support && (
                            <p className="text-[11px] text-zinc-400 leading-relaxed">{vp.support}</p>
                          )}
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => onJumpToMs(vp.evidenceMs)}
                              className="text-[10px] font-mono text-blue-400 hover:underline cursor-pointer"
                            >
                              [{formatLiveMmSs(vp.evidenceMs)}]
                            </button>
                            {spk && (
                              <span className={`px-1.5 py-0.2 rounded border text-[9.5px] ${spk.cls}`}>
                                {spk.name}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. 金句 */}
            {showQuotes && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/65 p-3 space-y-2 flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11.5px] font-semibold text-amber-300 flex items-center gap-1.5">
                    <Quote className="w-3.5 h-3.5" />
                    <span>金句</span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-500">{quotes.length} 项</span>
                </div>
                {quotes.length === 0 ? (
                  <div className="flex-1 rounded-md border border-dashed border-zinc-800/80 bg-zinc-900/40 py-4 px-2 text-center text-[11px] text-zinc-500">
                    暂未提取到精彩金句…
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {quotes.map((qt, i) => {
                      const spk = getSpeakerBadge(qt.speakerId, qt.evidenceMs);
                      return (
                        <div
                          key={i}
                          className="rounded-lg border border-amber-500/25 bg-amber-950/15 p-2.5 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <p className="text-xs font-medium text-amber-100 leading-relaxed">
                              「{qt.text}」
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                copySingleItem(
                                  `「${qt.text}」${qt.context ? `（${qt.context}）` : ''}`,
                                  '金句'
                                )
                              }
                              title="复制该条金句"
                              className="text-zinc-500 hover:text-amber-200 p-0.5 cursor-pointer shrink-0"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          </div>
                          {qt.context && (
                            <p className="text-[10.5px] text-zinc-400 leading-snug">{qt.context}</p>
                          )}
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => onJumpToMs(qt.evidenceMs)}
                              className="text-[10px] font-mono text-blue-400 hover:underline cursor-pointer"
                            >
                              [{formatLiveMmSs(qt.evidenceMs)}]
                            </button>
                            {spk && (
                              <span className={`px-1.5 py-0.2 rounded border text-[9.5px] ${spk.cls}`}>
                                {spk.name}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 补充信息区：关键结论 / 背景线索 / 待确认信息 */}
        {hasSupplementary && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 pt-1 border-t border-zinc-800/70">
            {snap.keyPoints.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/55 p-2.5 space-y-1">
                <div className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  <span>关键结论与要点</span>
                </div>
                <ul className="space-y-1 text-[11px] text-zinc-300 list-disc pl-4">
                  {snap.keyPoints.map((kp, i) => (
                    <li key={i}>{kp}</li>
                  ))}
                </ul>
              </div>
            )}

            {snap.profile.background.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/55 p-2.5 space-y-1">
                <div className="text-[11px] font-semibold text-emerald-300">背景与事实线索</div>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {snap.profile.background.map((b, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => onJumpToMs(b.evidenceMs)}
                      className="w-full text-left text-[11px] text-zinc-300 hover:text-white flex items-start gap-1.5 cursor-pointer"
                    >
                      <span className="font-mono text-blue-400 shrink-0">
                        [{formatLiveMmSs(b.evidenceMs)}]
                      </span>
                      <span>{b.text}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {capturedFields.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/55 p-2.5 space-y-1">
                <div className="text-[11px] font-semibold text-amber-300">待确认信息收集</div>
                <div className="space-y-1 max-h-28 overflow-y-auto text-[11px]">
                  {capturedFields.map((tf) => (
                    <div key={tf.id} className="text-zinc-300">
                      <span className="text-zinc-400">{tf.label}：</span>
                      <span className="text-zinc-100">{tf.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};

// ---------------- 4. 声音日记模式专属实时引导与对话工作台 ----------------
export interface DiaryLivePanelProps {
  snap: LiveSessionSnapshot;
  analytics: LiveSpeechAnalyticsResult;
  onJumpToMs: (ms: number) => void;
  onOverrideOutline: (id: string, status: LiveOutlineItem['status']) => void;
  onQuestionAction?: (questionId: string, action: 'adopted' | 'dismissed') => void;
  onRequestInsight?: () => void;
  onSendDiaryChat?: (text: string) => Promise<{ ok: boolean; error?: string }>;
  onNotify?: (msg: string) => void;
}

export const DiaryLivePanel: React.FC<DiaryLivePanelProps> = ({
  snap,
  analytics,
  onJumpToMs,
  onOverrideOutline,
  onQuestionAction,
  onRequestInsight,
  onSendDiaryChat,
  onNotify,
}) => {
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);

  const diarySummary = snap.prep?.diarySummary?.trim() || '';
  const targetMinutes = snap.prep?.diaryTargetMinutes && snap.prep.diaryTargetMinutes > 0
    ? snap.prep.diaryTargetMinutes
    : 10;
  const targetMs = targetMinutes * 60 * 1000;
  const durationPct = Math.min(100, Math.round((snap.elapsedMs / targetMs) * 100));

  const outlineProgress = computeOutlineProgress(snap.outline);
  const completionPct =
    snap.outline.length > 0
      ? outlineProgress.completionPct
      : Math.min(100, Math.round((analytics.totalChars / 600) * 100));

  const pendingQuestions = snap.questions.filter((q) => q.status === 'new').slice(0, 4);
  const messages = snap.diaryMessages ?? [];
  const latestAiAdvice = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === 'assistant' && m.storyAdvice && m.storyAdvice.length > 0) {
        return m.storyAdvice;
      }
    }
    return [];
  }, [messages]);

  // 实时故事讲述建议（结合语速、结构要素、AI 对话反馈）
  const storySuggestions = useMemo(() => {
    const items: Array<{ label: string; detail: string; tone: 'good' | 'tip' | 'warn' }> = [];

    if (analytics.utteranceCount === 0) {
      items.push({
        label: '开场建议',
        detail: diarySummary
          ? '先从今天事情里最让你有情绪波动的那一幕说起，像和老朋友聊天一样自然开场。'
          : '先一句话交代今天的时间/地点/心情，再展开具体发生的事情。',
        tone: 'tip',
      });
    } else {
      if (analytics.pace.overallCpm > 310) {
        items.push({
          label: '放慢节奏',
          detail: `当前语速 ${analytics.pace.overallCpm} 字/分偏快，关键情绪或转折处可留白 1 秒。`,
          tone: 'warn',
        });
      } else if (analytics.pace.overallCpm > 0 && analytics.pace.overallCpm < 130) {
        items.push({
          label: '舒缓叙述',
          detail: `当前语速 ${analytics.pace.overallCpm} 字/分较从容，很适合细腻的深夜倾诉感。`,
          tone: 'good',
        });
      } else if (analytics.pace.overallCpm >= 130) {
        items.push({
          label: '节奏稳定',
          detail: `语速 ${analytics.pace.overallCpm} 字/分，口语表达自然流畅。`,
          tone: 'good',
        });
      }

      if (snap.profile.stories.length === 0 && analytics.totalChars > 120) {
        items.push({
          label: '补充细节',
          detail: '试着加入“当时看到了什么、对方说了哪句话”，能让日记更有画面感。',
          tone: 'tip',
        });
      }
      if (snap.profile.viewpoints.length === 0 && analytics.totalChars > 240) {
        items.push({
          label: '提炼感悟',
          detail: '事件讲完后，不妨用一两句话总结这件事带给你的启发或心情变化。',
          tone: 'tip',
        });
      }
    }

    for (const adv of latestAiAdvice.slice(0, 2)) {
      items.push({
        label: 'AI 教练',
        detail: adv,
        tone: 'tip',
      });
    }

    return items.slice(0, 4);
  }, [analytics, diarySummary, latestAiAdvice, snap.profile.stories.length, snap.profile.viewpoints.length]);

  const handleSend = async (rawText?: string) => {
    const text = (rawText ?? chatInput).trim();
    if (!text || !onSendDiaryChat || sendingChat) return;
    if (!rawText) setChatInput('');
    setSendingChat(true);
    try {
      const res = await onSendDiaryChat(text);
      if (!res.ok && res.error) {
        onNotify?.(res.error);
      }
    } finally {
      setSendingChat(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. 顶部三联卡：记录完成度 + 录制时长 + 故事讲述建议 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* 记录完成度 */}
        <section className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-amber-950/25 via-zinc-900/75 to-zinc-900/75 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-200">
              <Target className="w-3.5 h-3.5 text-amber-400" />
              <span>记录完成度</span>
            </span>
            <span className="text-base font-bold font-mono text-amber-300">{completionPct}%</span>
          </div>
          <div className="h-2 rounded-full bg-zinc-800 overflow-hidden border border-zinc-700/60">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-500"
              style={{ width: `${completionPct}%` }}
            />
          </div>
          {snap.outline.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {snap.outline.map((item) => {
                const isDone = item.status === 'covered';
                const isPart = item.status === 'partial';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      onOverrideOutline(
                        item.id,
                        isDone ? 'not_started' : isPart ? 'covered' : 'partial'
                      )
                    }
                    title="点击切换完成状态"
                    className={`px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition truncate max-w-[180px] ${
                      isDone
                        ? 'bg-emerald-500/20 border-emerald-500/45 text-emerald-200 line-through'
                        : isPart
                          ? 'bg-amber-500/20 border-amber-500/45 text-amber-200'
                          : 'bg-zinc-950/70 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {isDone ? '✓ ' : isPart ? '◐ ' : '○ '}
                    {item.text}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] text-zinc-400">
              已记录 {analytics.totalChars} 字 · 建议按「经过 → 感受 → 总结」完成今日日记
            </p>
          )}
        </section>

        {/* 录制时长 */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-100">
              <Clock className="w-3.5 h-3.5 text-cyan-400" />
              <span>录制时长</span>
            </span>
            <span className="text-[10.5px] font-mono text-zinc-400">
              目标 {targetMinutes}:00
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-cyan-300">
              {formatLiveMmSs(snap.elapsedMs)}
            </span>
            <span className="text-[11px] font-mono text-zinc-400">
              {analytics.utteranceCount} 段 · {analytics.totalChars} 字
            </span>
          </div>
          <div className="h-2 rounded-full bg-zinc-800 overflow-hidden border border-zinc-700/60">
            <div
              className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-400 transition-all duration-500"
              style={{ width: `${durationPct}%` }}
            />
          </div>
        </section>

        {/* 故事讲述建议 */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-100">
              <Lightbulb className="w-3.5 h-3.5 text-emerald-400" />
              <span>故事讲述建议</span>
            </span>
            <span className="text-[10px] text-zinc-500">{storySuggestions.length} 条</span>
          </div>
          <div className="space-y-1.5 max-h-28 overflow-y-auto pr-0.5">
            {storySuggestions.map((sg, idx) => (
              <div
                key={idx}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug ${
                  sg.tone === 'warn'
                    ? 'border-amber-500/35 bg-amber-950/25 text-amber-200'
                    : sg.tone === 'good'
                      ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-200'
                      : 'border-zinc-800 bg-zinc-950/70 text-zinc-300'
                }`}
              >
                <span className="font-semibold mr-1.5">[{sg.label}]</span>
                <span>{sg.detail}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* 2. 主交互区：左栏「AI 提问与实时总结」 + 右栏「与 AI 搭档对话」 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* 左栏：AI 提问 + 今日概要 & 实时总结 */}
        <section className="lg:col-span-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-3 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>引导提问与实时总结</span>
            </h3>
            {onRequestInsight && (
              <button
                type="button"
                disabled={
                  snap.llmStatus === 'disabled' ||
                  snap.llmStatus === 'thinking' ||
                  snap.utterances.length === 0
                }
                onClick={onRequestInsight}
                className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-45 text-[11px] text-zinc-200 cursor-pointer"
              >
                {snap.llmStatus === 'thinking' ? '思考中…' : '刷新提问与总结'}
              </button>
            )}
          </div>

          {diarySummary && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-950/15 px-3 py-2 space-y-1">
              <div className="text-[10.5px] font-semibold text-amber-300">今日事情概要</div>
              <p className="text-xs text-zinc-200 leading-relaxed">{diarySummary}</p>
            </div>
          )}

          {/* AI 引导提问 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-zinc-400">AI 引导提问</div>
            {pendingQuestions.length > 0 ? (
              <div className="space-y-1.5">
                {pendingQuestions.map((q) => (
                  <div
                    key={q.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5"
                  >
                    <p className="text-xs text-zinc-100 font-medium leading-snug">{q.text}</p>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {typeof q.evidenceMs === 'number' && q.evidenceMs >= 0 && (
                          <button
                            type="button"
                            onClick={() => onJumpToMs(q.evidenceMs!)}
                            title={`来自录音 ${formatLiveMmSs(q.evidenceMs)}，点击定位对应发言`}
                            className="px-1.5 py-0.5 rounded border border-blue-500/35 bg-blue-500/15 hover:bg-blue-500/25 text-[10px] font-mono text-blue-300 shrink-0 cursor-pointer transition"
                          >
                            来自 {formatLiveMmSs(q.evidenceMs)}
                          </button>
                        )}
                        {q.why && (
                          <span className="text-[10.5px] text-zinc-400 truncate">{q.why}</span>
                        )}
                      </div>
                      {onQuestionAction && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onQuestionAction(q.id, 'adopted')}
                            className="px-1.5 py-0.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/35 text-emerald-300 text-[10px] cursor-pointer"
                          >
                            已聊到
                          </button>
                          <button
                            type="button"
                            onClick={() => onQuestionAction(q.id, 'dismissed')}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 text-[10px] cursor-pointer"
                          >
                            跳过
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 py-3 px-3 text-[11px] text-zinc-500">
                开始讲述后，AI 会结合今日概要实时给出温柔追问，帮你把故事讲完整。
              </div>
            )}
          </div>

          {/* 实时总结与段落摘要 */}
          <div className="space-y-1.5 pt-1 border-t border-zinc-800/80">
            <div className="text-[11px] font-semibold text-zinc-400">实时日记总结</div>
            {snap.keyPoints.length > 0 ? (
              <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-4">
                {snap.keyPoints.slice(0, 5).map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            ) : snap.turnSummaries.length > 0 ? (
              <div className="space-y-1">
                {snap.turnSummaries.slice(-3).map((ts, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onJumpToMs(ts.startMs)}
                    className="w-full text-left text-xs text-zinc-300 hover:text-white flex items-start gap-1.5 cursor-pointer"
                  >
                    <span className="font-mono text-[10.5px] text-blue-400 shrink-0">
                      [{formatLiveMmSs(ts.startMs)}]
                    </span>
                    <span>{ts.summary}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-zinc-500">
                随着讲述推进，这里会实时汇总你的核心经历与情绪脉络。
              </p>
            )}
          </div>
        </section>

        {/* 右栏：与 AI 搭档对话，帮助完成录制 */}
        <section className="lg:col-span-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 flex flex-col space-y-2.5 min-h-[340px]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5 text-cyan-400" />
              <span>与 AI 搭档对话（协助完成录制）</span>
            </h3>
            <span className="text-[10px] text-zinc-500">随时提问或要灵感</span>
          </div>

          <div className="flex-1 min-h-[190px] max-h-[290px] overflow-y-auto space-y-2 pr-1">
            {messages.length === 0 ? (
              <div className="rounded-lg border border-cyan-500/25 bg-cyan-950/20 p-3 text-xs text-zinc-200 leading-relaxed space-y-1.5">
                <p className="font-semibold text-cyan-300">AI 搭档已就绪</p>
                <p>
                  {diarySummary
                    ? `我已了解你今天的事情概要：「${diarySummary.slice(0, 80)}${diarySummary.length > 80 ? '…' : ''}」。你可以直接开口录音，卡壳时也可以随时在下方和我聊天，我来帮你梳理或追问！`
                    : '你可以直接对着麦克风讲述今天发生的事。任何时候卡壳、想找切入点或想整理思路，都可以在下方和我对话！'}
                </p>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                    m.role === 'user'
                      ? 'ml-8 bg-blue-600/20 border border-blue-500/35 text-blue-100'
                      : 'mr-4 bg-zinc-950/85 border border-zinc-800 text-zinc-200'
                  }`}
                >
                  <div className="text-[10px] font-semibold mb-0.5 text-zinc-400">
                    {m.role === 'user' ? '主播' : 'AI 搭档'}
                  </div>
                  <p className="whitespace-pre-wrap">{m.text}</p>
                </div>
              ))
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              '给我一个开场切入点',
              '这段细节怎么讲更生动？',
              '帮我总结刚才这段话',
            ].map((quick) => (
              <button
                key={quick}
                type="button"
                disabled={sendingChat || !onSendDiaryChat}
                onClick={() => void handleSend(quick)}
                className="px-2 py-1 rounded-md border border-zinc-700/80 bg-zinc-950/70 hover:bg-zinc-800 disabled:opacity-45 text-[10.5px] text-zinc-300 cursor-pointer transition"
              >
                {quick}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="对 AI 搭档说点什么（如：接下来我该怎么收尾？）"
              className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              disabled={!chatInput.trim() || sendingChat || !onSendDiaryChat}
              onClick={() => void handleSend()}
              className="h-8 px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sendingChat ? '思考中…' : '发送'}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
