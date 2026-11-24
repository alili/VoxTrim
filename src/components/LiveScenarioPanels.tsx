import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Copy,
  FileText,
  Flame,
  GitBranch,
  HeartHandshake,
  Lightbulb,
  Mic,
  Presentation,
  ShieldAlert,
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
  computeChatDynamics,
  computeCurrentSpeakerTiming,
  computeOutlineProgress,
  computeSpeechCoachReport,
  LiveSpeechAnalyticsResult,
  LogicRelationType,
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
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] ${meta.cls}`}>
                          {meta.label}
                        </span>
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
  onNotify?: (msg: string) => void;
}

export const SpeechMindMapCoachPanel: React.FC<SpeechMindMapCoachPanelProps> = ({
  snap,
  analytics,
  onJumpToMs,
  onQuestionAction,
  onOverrideOutline,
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
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 py-6 text-center text-xs text-zinc-500">
            演讲开始后，将自动梳理主题分支、核心论点与案例论据生成结构化思维导图…
          </div>
        ) : (
          <LogicConnectionGraph
            logicMap={analytics.logicMap}
            onJumpToMs={onJumpToMs}
            onQuestionAction={onQuestionAction}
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
// 3. 聊天模式主视图（信任度/相关度/主导权/压力值 + 聊天有用信息收集箱）
// ============================================================================

interface ChatDynamicsAndInfoPanelProps {
  snap: LiveSessionSnapshot;
  analytics: LiveSpeechAnalyticsResult;
  onJumpToMs: (ms: number) => void;
  onNotify?: (msg: string) => void;
}

export const ChatDynamicsAndInfoPanel: React.FC<ChatDynamicsAndInfoPanelProps> = ({
  snap,
  analytics,
  onJumpToMs,
  onNotify,
}) => {
  const dynamics = useMemo(
    () => computeChatDynamics(snap, analytics),
    [snap, analytics]
  );

  // 构建四维趋势 SVG
  const chartW = 460;
  const chartH = 96;
  const padX = 10;
  const padY = 10;
  const toPolyline = (getter: (pt: typeof dynamics.timeline[number]) => number) => {
    const pts = dynamics.timeline;
    if (pts.length === 0) return '';
    return pts
      .map((p, idx) => {
        const x =
          pts.length === 1
            ? chartW / 2
            : padX + (idx / (pts.length - 1)) * (chartW - padX * 2);
        const val = Math.max(0, Math.min(100, getter(p)));
        const y = chartH - padY - (val / 100) * (chartH - padY * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const handleCopyUsefulInfo = () => {
    const lines: string[] = [];
    if (snap.keyPoints.length > 0) {
      lines.push('【关键结论与要点】');
      snap.keyPoints.forEach((kp) => lines.push(`- ${kp}`));
    }
    if (snap.profile.viewpoints.length > 0) {
      lines.push('\n【核心观点】');
      snap.profile.viewpoints.forEach((v) =>
        lines.push(`- [${formatLiveMmSs(v.evidenceMs)}] ${v.title ? `${v.title}：` : ''}${v.claim}`)
      );
    }
    if (snap.profile.background.length > 0) {
      lines.push('\n【背景与事实线索】');
      snap.profile.background.forEach((b) =>
        lines.push(`- [${formatLiveMmSs(b.evidenceMs)}] ${b.text}`)
      );
    }
    if (snap.profile.stories.length > 0) {
      lines.push('\n【案例与细节】');
      snap.profile.stories.forEach((s) =>
        lines.push(`- [${formatLiveMmSs(s.evidenceMs)}] ${s.title}：${s.gist}`)
      );
    }
    if ((snap.targetFields ?? []).some((tf) => tf.value)) {
      lines.push('\n【待确认信息收集】');
      (snap.targetFields ?? []).forEach((tf) => {
        if (tf.value) lines.push(`- ${tf.label}：${tf.value}`);
      });
    }
    if (lines.length === 0) {
      onNotify?.('暂无已收集的有用信息');
      return;
    }
    void navigator.clipboard.writeText(lines.join('\n'));
    onNotify?.('已复制聊天有用信息到剪贴板');
  };

  const usefulCount =
    snap.keyPoints.length +
    snap.profile.viewpoints.length +
    snap.profile.background.length +
    snap.profile.stories.length;

  return (
    <div className="space-y-4">
      {/* 3.1 四维聊天动态仪表盘：信任度 / 相关度 / 主导权 / 压力值 */}
      <section className="rounded-xl border border-cyan-500/30 bg-gradient-to-br from-cyan-950/20 via-zinc-900/75 to-zinc-900/80 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-400" />
            <h3 className="text-xs font-bold text-zinc-100">聊天四维动态分析</h3>
            <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300">
              {dynamics.source === 'ai_blended' ? 'AI + 声学融合' : '实时规则评估'}
            </span>
          </div>
          {snap.prep?.topic && (
            <span className="text-[11px] text-cyan-300/90 truncate max-w-[260px]">
              基准主题：{snap.prep.topic}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {/* 信任度 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] text-zinc-300 font-medium inline-flex items-center gap-1">
                <HeartHandshake className="w-3.5 h-3.5 text-emerald-400" />
                <span>信任度</span>
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {dynamics.trust.label}
              </span>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-xl font-bold font-mono tabular-nums text-emerald-300">
                {dynamics.trust.score}
              </span>
              <span className="text-[10px] text-zinc-500">/100</span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                style={{ width: `${dynamics.trust.score}%` }}
              />
            </div>
            <p className="text-[10.5px] text-zinc-400 leading-snug">{dynamics.trust.reason}</p>
          </div>

          {/* 相关度 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] text-zinc-300 font-medium inline-flex items-center gap-1">
                <Compass className="w-3.5 h-3.5 text-cyan-400" />
                <span>相关度</span>
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                {dynamics.relevance.label}
              </span>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-xl font-bold font-mono tabular-nums text-cyan-300">
                {dynamics.relevance.score}
              </span>
              <span className="text-[10px] text-zinc-500">/100</span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                style={{ width: `${dynamics.relevance.score}%` }}
              />
            </div>
            <p className="text-[10.5px] text-zinc-400 leading-snug">{dynamics.relevance.reason}</p>
          </div>

          {/* 主导权 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] text-zinc-300 font-medium inline-flex items-center gap-1">
                <Users className="w-3.5 h-3.5 text-indigo-400" />
                <span>主导权</span>
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                {dynamics.dominance.balanceLabel}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1">
              <div className="flex items-baseline gap-1">
                <span className="text-xl font-bold font-mono tabular-nums text-indigo-300">
                  {dynamics.dominance.score}
                </span>
                <span className="text-[10px] text-zinc-500">/100</span>
              </div>
              <span className="text-[10.5px] text-indigo-200 truncate max-w-[90px]">
                {dynamics.dominance.dominantSpeakerName}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-indigo-400 transition-all duration-300"
                style={{ width: `${dynamics.dominance.score}%` }}
              />
            </div>
            <p className="text-[10.5px] text-zinc-400 leading-snug">{dynamics.dominance.reason}</p>
          </div>

          {/* 压力值 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/75 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] text-zinc-300 font-medium inline-flex items-center gap-1">
                {dynamics.stress.level === 'high' ? (
                  <Flame className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>压力值</span>
              </span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded border ${
                  dynamics.stress.level === 'high'
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                    : dynamics.stress.level === 'medium'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                }`}
              >
                {dynamics.stress.label}
              </span>
            </div>
            <div className="flex items-baseline gap-1">
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  dynamics.stress.level === 'high'
                    ? 'text-rose-300'
                    : dynamics.stress.level === 'medium'
                      ? 'text-amber-300'
                      : 'text-zinc-200'
                }`}
              >
                {dynamics.stress.score}
              </span>
              <span className="text-[10px] text-zinc-500">/100</span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  dynamics.stress.level === 'high'
                    ? 'bg-rose-400'
                    : dynamics.stress.level === 'medium'
                      ? 'bg-amber-400'
                      : 'bg-zinc-400'
                }`}
                style={{ width: `${dynamics.stress.score}%` }}
              />
            </div>
            <p className="text-[10.5px] text-zinc-400 leading-snug">{dynamics.stress.reason}</p>
          </div>
        </div>

        {/* 四维演变趋势线 + 一句话氛围总结 */}
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-zinc-200 leading-snug">{dynamics.summary}</span>
            <div className="flex items-center gap-2.5 text-[10px] shrink-0">
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <span className="w-2 h-0.5 bg-emerald-400 inline-block" /> 信任
              </span>
              <span className="inline-flex items-center gap-1 text-cyan-300">
                <span className="w-2 h-0.5 bg-cyan-400 inline-block" /> 相关
              </span>
              <span className="inline-flex items-center gap-1 text-indigo-300">
                <span className="w-2 h-0.5 bg-indigo-400 inline-block" /> 主导
              </span>
              <span className="inline-flex items-center gap-1 text-rose-300">
                <span className="w-2 h-0.5 bg-rose-400 inline-block" /> 压力
              </span>
            </div>
          </div>

          {dynamics.timeline.length >= 2 && (
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-24 overflow-visible">
              <line
                x1={padX}
                y1={chartH / 2}
                x2={chartW - padX}
                y2={chartH / 2}
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <polyline
                fill="none"
                stroke="#34d399"
                strokeWidth="2"
                points={toPolyline((p) => p.trust)}
              />
              <polyline
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2"
                points={toPolyline((p) => p.relevance)}
              />
              <polyline
                fill="none"
                stroke="#818cf8"
                strokeWidth="2"
                points={toPolyline((p) => p.dominance)}
              />
              <polyline
                fill="none"
                stroke="#fb7185"
                strokeWidth="2"
                points={toPolyline((p) => p.stress)}
              />
            </svg>
          )}
        </div>
      </section>

      {/* 3.2 聊天有用信息收集箱 */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-amber-400" />
            <h3 className="text-xs font-bold text-zinc-100">聊天有用信息收集箱</h3>
            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300">
              {usefulCount} 条
            </span>
          </div>
          <button
            type="button"
            onClick={handleCopyUsefulInfo}
            className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            <span>复制全部有用信息</span>
          </button>
        </div>

        {usefulCount === 0 && !(snap.targetFields ?? []).some((tf) => tf.value) ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 py-5 text-center text-xs text-zinc-500">
            闲聊展开后，将自动沉淀对话中的关键结论、背景线索、观点分歧与待确认事实…
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {snap.keyPoints.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  <span>关键结论与要点</span>
                </div>
                <ul className="space-y-1 text-xs text-zinc-200 list-disc pl-4">
                  {snap.keyPoints.map((kp, i) => (
                    <li key={i}>{kp}</li>
                  ))}
                </ul>
              </div>
            )}

            {snap.profile.viewpoints.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-blue-300 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  <span>核心观点与立场</span>
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {snap.profile.viewpoints.map((vp, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => onJumpToMs(vp.evidenceMs)}
                      className="w-full text-left text-[11px] text-zinc-200 hover:text-white flex items-start gap-1.5 cursor-pointer"
                    >
                      <span className="font-mono text-blue-400 shrink-0">
                        [{formatLiveMmSs(vp.evidenceMs)}]
                      </span>
                      <span>{vp.title ? `${vp.title}：${vp.claim}` : vp.claim}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {snap.profile.background.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-emerald-300">背景与事实线索</div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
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

            {snap.profile.stories.length > 0 && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-purple-300">提及案例与细节</div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {snap.profile.stories.map((st, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => onJumpToMs(st.evidenceMs)}
                      className="w-full text-left text-[11px] text-zinc-300 hover:text-white flex items-start gap-1.5 cursor-pointer"
                    >
                      <span className="font-mono text-blue-400 shrink-0">
                        [{formatLiveMmSs(st.evidenceMs)}]
                      </span>
                      <span>
                        <span className="font-medium text-zinc-100">{st.title}：</span>
                        {st.gist}
                      </span>
                    </button>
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
