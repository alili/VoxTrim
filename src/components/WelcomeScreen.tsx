import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileJson,
  FolderPlus,
  History,
  MessageSquare,
  Mic,
  Plus,
  Presentation,
  Radio,
  Rocket,
  Save,
  Scissors,
  Users,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import {
  getPlansForShow,
  loadPlanningStudioState,
  savePlanningStudioState,
  selectActiveShow,
} from '../engine/planningStore';
import { LIFECYCLE_STAGE_MAP } from '../engine/planningCalendar';
import { resolveShowNearestTask } from '../engine/planningUrgency';
import { peekPodcraftProjectFromPathOrUrl } from '../engine/tauriBridge';
import { loadRecentLiveSessions, useLiveSession } from '../engine/liveSessionStore';
import { formatLiveMmSs } from '../engine/liveMinutesExporter';
import type { EpisodeLifecycleStage, EpisodePlan } from '../types/planningAndPublish';
import type { PodcastProjectState } from '../types/podcast';
import type { PlanningNavTab } from './PlanningWorkspace';

export type RecordingScenarioMode = 'dialogue' | 'chat' | 'listen' | 'diary';

interface WelcomeScreenProps {
  allowMultiScenario?: boolean;
  openProjects?: PodcastProjectState[];
  onOpenPlanning: (
    tab?: PlanningNavTab,
    options?: { showId?: string; planId?: string; openCreateShow?: boolean }
  ) => void;
  onOpenNearestTask?: (payload: {
    showId: string;
    plan: EpisodePlan;
    stage: EpisodeLifecycleStage;
  }) => void | Promise<void>;
  onOpenRecordingMode: (scenario: RecordingScenarioMode) => void;
  onOpenRecordingHome: () => void;
  onImportAudioFiles: () => void;
  onOpenProjectFile: () => void;
  onOpenPublish: () => void;
  onDropFiles: (files: FileList) => void;
}

const RECORDING_MODE_OPTIONS: Array<{
  id: RecordingScenarioMode;
  title: string;
  badge: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  cardCls: string;
  iconCls: string;
  badgeCls: string;
}> = [
  {
    id: 'dialogue',
    title: '播客模式',
    badge: '分轨 + 专业剪辑',
    description: '多人深度对谈，硬件分轨录音与防串音，停录自动保存工程与 SRT',
    icon: Mic,
    cardCls:
      'border-rose-500/30 bg-rose-950/20 hover:border-rose-400/60 hover:bg-rose-950/35',
    iconCls: 'bg-rose-500/15 border-rose-500/35 text-rose-400',
    badgeCls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
  {
    id: 'chat',
    title: '讨论模式',
    badge: '信息收集 · AI 参会',
    description: '围绕主题头脑风暴与信息收集，支持选择 AI 作为角色参与讨论',
    icon: MessageSquare,
    cardCls:
      'border-cyan-500/30 bg-cyan-950/20 hover:border-cyan-400/60 hover:bg-cyan-950/35',
    iconCls: 'bg-cyan-500/15 border-cyan-500/35 text-cyan-400',
    badgeCls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  {
    id: 'listen',
    title: '演讲模式',
    badge: 'PPT 提词 + 导图',
    description: '导入 .pptx 或大纲，语音自动跟随提词器、实时总结与思维导图',
    icon: Presentation,
    cardCls:
      'border-purple-500/30 bg-purple-950/20 hover:border-purple-400/60 hover:bg-purple-950/35',
    iconCls: 'bg-purple-500/15 border-purple-500/35 text-purple-400',
    badgeCls: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  },
  {
    id: 'diary',
    title: '声音日记',
    badge: 'AI 搭档 · 日历',
    description: '录入今日概要，AI 搭档陪伴自述并给出故事建议（短视频后续规划）',
    icon: BookOpen,
    cardCls:
      'border-amber-500/30 bg-amber-950/20 hover:border-amber-400/60 hover:bg-amber-950/35',
    iconCls: 'bg-amber-500/15 border-amber-500/35 text-amber-400',
    badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
];

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  allowMultiScenario = false,
  openProjects = [],
  onOpenPlanning,
  onOpenNearestTask,
  onOpenRecordingMode,
  onOpenRecordingHome,
  onImportAudioFiles,
  onOpenProjectFile,
  onOpenPublish,
  onDropFiles,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const liveSnap = useLiveSession();
  const isLiveActive = liveSnap.phase === 'recording' || liveSnap.phase === 'paused';

  const [planningState, setPlanningState] = useState(() => loadPlanningStudioState());

  const planningSummary = useMemo(() => {
    const shows = [...(planningState.shows || [])]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .map((show) => {
        const plans = getPlansForShow(planningState, show.id);
        return {
          show,
          plans,
          planCount: plans.length,
          episodeCount: show.pastEpisodes.length,
        };
      });
    return {
      shows,
      planCount: planningState.plans.length,
      peopleCount: planningState.people.length,
    };
  }, [planningState]);

  const recentLiveCount = useMemo(() => loadRecentLiveSessions().length, []);
  const hasShows = planningSummary.shows.length > 0;
  const primaryShow = useMemo(() => {
    if (!hasShows) return undefined;
    if (planningState.activeShowId) {
      const matched = planningSummary.shows.find((s) => s.show.id === planningState.activeShowId);
      if (matched) return matched;
    }
    return planningSummary.shows[0];
  }, [hasShows, planningState.activeShowId, planningSummary.shows]);

  const [showPickerOpen, setShowPickerOpen] = useState(false);
  const showPickerRef = useRef<HTMLDivElement | null>(null);
  const peekedProjectsRef = useRef<Map<string, PodcastProjectState>>(new Map());
  const [peekedRev, setPeekedRev] = useState(0);

  useEffect(() => {
    const handleStudioUpdated = () => {
      setPlanningState(loadPlanningStudioState());
    };
    window.addEventListener('podcraft:planning-studio-updated', handleStudioUpdated);
    return () => {
      window.removeEventListener('podcraft:planning-studio-updated', handleStudioUpdated);
    };
  }, []);

  useEffect(() => {
    if (!primaryShow) return;
    const pathsToPeek: string[] = [];
    for (const pl of primaryShow.plans) {
      const lp = pl.linkedProjectPath?.trim() || '';
      if (!lp) continue;
      const inOpen = openProjects.some(
        (proj) => proj.linkedPlanId === pl.id || proj.projectFilePath === lp
      );
      if (inOpen) continue;
      if (!peekedProjectsRef.current.has(lp) && !pathsToPeek.includes(lp)) {
        pathsToPeek.push(lp);
      }
    }
    if (pathsToPeek.length === 0) return;
    let cancelled = false;
    void Promise.allSettled(
      pathsToPeek.map(async (p) => {
        const parsed = await peekPodcraftProjectFromPathOrUrl(p);
        if (!cancelled && parsed) {
          peekedProjectsRef.current.set(p, parsed);
          setPeekedRev((r) => r + 1);
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [primaryShow, openProjects]);

  const nearestTask = useMemo(() => {
    if (!primaryShow) return null;
    return resolveShowNearestTask(primaryShow.show, primaryShow.plans, (pl) => {
      const lp = pl.linkedProjectPath?.trim() || '';
      const openMatched = openProjects.find(
        (proj) => proj.linkedPlanId === pl.id || (Boolean(lp) && proj.projectFilePath === lp)
      );
      if (openMatched) return openMatched;
      return lp ? peekedProjectsRef.current.get(lp) : null;
    });
  }, [primaryShow, openProjects, peekedRev]);

  useEffect(() => {
    if (!showPickerOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (showPickerRef.current && !showPickerRef.current.contains(e.target as Node)) {
        setShowPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPickerOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showPickerOpen]);

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const dropped = e.dataTransfer.files;
        if (dropped && dropped.length > 0) {
          onDropFiles(dropped);
        }
      }}
      className="flex-1 min-w-0 h-full min-h-0 overflow-y-auto flex items-start justify-center p-5 lg:p-8 bg-zinc-950"
    >
      <div className="w-full max-w-6xl my-auto space-y-6">
        {/* 顶部栏：品牌头 + 右上角轻量节目切换 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-blue-500/15 border border-blue-500/30 text-blue-400 flex items-center justify-center shrink-0 shadow-lg shadow-blue-950/30">
              <img src="/icon.svg" alt="声裁" className="w-6 h-6 rounded-lg" />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-zinc-100 tracking-tight">
                欢迎使用 声裁
              </h1>
              <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">
                从选题筹备、现场录制到多轨精剪与发布的全流程播客工作台；支持直接拖放音频或{' '}
                <code className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200">.podcraft</code>{' '}
                工程文件到此处立即开剪。
              </p>
            </div>
          </div>

          {/* 右上角轻量节目切换器 */}
          <div ref={showPickerRef} className="relative flex items-center gap-2 shrink-0 self-start sm:self-center">
            {!primaryShow ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenPlanning('people')}
                  className="px-2.5 py-1.5 rounded-xl border border-zinc-800 bg-zinc-900/70 hover:bg-zinc-800 text-[11.5px] text-zinc-300 inline-flex items-center gap-1.5 cursor-pointer transition"
                  title="管理嘉宾库"
                >
                  <Users className="w-3.5 h-3.5 text-emerald-400" />
                  <span>嘉宾库 ({planningSummary.peopleCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenPlanning('plan', { openCreateShow: true })}
                  className="px-3 py-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-xs font-medium text-indigo-200 inline-flex items-center gap-1.5 cursor-pointer transition"
                >
                  <ClipboardList className="w-3.5 h-3.5 text-indigo-300" />
                  <span>规划新节目</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onOpenPlanning('plan', { showId: primaryShow.show.id })}
                  className="px-2.5 py-1.5 rounded-xl border border-indigo-500/35 bg-indigo-500/15 hover:bg-indigo-500/25 text-xs font-medium text-indigo-200 inline-flex items-center gap-1.5 cursor-pointer transition"
                  title="进入选题策划与新建节目规划"
                >
                  <ClipboardList className="w-3.5 h-3.5 text-indigo-300" />
                  <span>规划新节目</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPickerOpen((v) => !v)}
                  className="px-2.5 py-1.5 rounded-xl border border-zinc-800 bg-zinc-900/80 hover:border-indigo-500/45 hover:bg-zinc-900 text-left inline-flex items-center gap-2 cursor-pointer transition max-w-[260px]"
                  title="切换节目或进入选题策划"
                >
                  {primaryShow.show.coverUrl ? (
                    <img
                      src={primaryShow.show.coverUrl}
                      alt={primaryShow.show.title}
                      className="w-5 h-5 rounded-md object-cover border border-zinc-700 shrink-0"
                    />
                  ) : (
                    <div className="w-5 h-5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 flex items-center justify-center shrink-0">
                      <Radio className="w-3 h-3" />
                    </div>
                  )}
                  <span className="text-xs font-medium text-zinc-200 truncate">
                    {primaryShow.show.title}
                  </span>
                  {planningSummary.shows.length > 1 && (
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-zinc-800 text-zinc-400 shrink-0">
                      {planningSummary.shows.length}
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${
                      showPickerOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showPickerOpen && (
                  <div className="absolute right-0 top-full mt-2 w-72 rounded-2xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-2 z-50 space-y-1.5">
                    <div className="flex items-center justify-between px-2 py-1">
                      <span className="text-[11px] font-semibold text-zinc-400">
                        切换节目 · 选题策划
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowPickerOpen(false);
                          onOpenPlanning('people');
                        }}
                        className="text-[11px] text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer transition"
                      >
                        <Users className="w-3 h-3" />
                        <span>嘉宾库 ({planningSummary.peopleCount})</span>
                      </button>
                    </div>

                    <div className="max-h-60 overflow-y-auto space-y-1 pr-0.5">
                      {planningSummary.shows.map(({ show, planCount, episodeCount }) => {
                        const isSelected = primaryShow?.show.id === show.id;
                        return (
                        <div
                          key={show.id}
                          onClick={() => {
                            const next = selectActiveShow(planningState, show.id);
                            savePlanningStudioState(next);
                            setPlanningState(next);
                            setShowPickerOpen(false);
                          }}
                          onContextMenu={(e) => {
                            const items: ContextMenuItem[] = [
                              {
                                type: 'header',
                                id: `hdr-show-${show.id}`,
                                label: `节目 · ${show.title}`,
                                meta: `${planCount} 份规划`,
                              },
                              {
                                type: 'action',
                                id: 'show-open-plan',
                                label: '进入节目规划',
                                icon: ClipboardList,
                                tone: 'primary',
                                onSelect: () => {
                                  setShowPickerOpen(false);
                                  onOpenPlanning('plan', { showId: show.id });
                                },
                              },
                              {
                                type: 'action',
                                id: 'show-open-rss',
                                label: '查看往期 RSS 复盘',
                                icon: Radio,
                                onSelect: () => {
                                  setShowPickerOpen(false);
                                  onOpenPlanning('rss', { showId: show.id });
                                },
                              },
                              {
                                type: 'action',
                                id: 'show-open-people',
                                label: '管理嘉宾库',
                                icon: Users,
                                onSelect: () => {
                                  setShowPickerOpen(false);
                                  onOpenPlanning('people');
                                },
                              },
                            ];
                            openContextMenuFromEvent(e, items);
                          }}
                          className={`w-full px-2.5 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition cursor-pointer group ${
                            isSelected
                              ? 'border-indigo-500/45 bg-indigo-500/10'
                              : 'border-transparent hover:border-indigo-500/40 hover:bg-zinc-800/80'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {show.coverUrl ? (
                              <img
                                src={show.coverUrl}
                                alt={show.title}
                                className="w-7 h-7 rounded-lg object-cover border border-zinc-700 shrink-0"
                              />
                            ) : (
                              <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 flex items-center justify-center shrink-0">
                                <Radio className="w-3.5 h-3.5" />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-medium text-zinc-100 group-hover:text-white truncate">
                                  {show.title}
                                </span>
                                <span
                                  className={`px-1 py-0.2 rounded text-[9px] font-medium shrink-0 border ${
                                    show.source === 'rss'
                                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                      : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                  }`}
                                >
                                  {show.source === 'rss' ? 'RSS' : '自建'}
                                </span>
                              </div>
                              <div className="text-[10px] text-zinc-400 truncate">
                                {planCount} 份规划
                                {episodeCount > 0 ? ` · ${episodeCount} 期往期` : ''}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowPickerOpen(false);
                              onOpenPlanning('plan', { showId: show.id });
                            }}
                            className="px-1.5 py-0.5 rounded-md text-[10px] text-indigo-300 hover:bg-indigo-500/20 shrink-0 cursor-pointer"
                            title="进入节目策划"
                          >
                            策划 →
                          </button>
                        </div>
                        );
                      })}
                    </div>

                    <div className="pt-1 border-t border-zinc-800">
                      <button
                        type="button"
                        onClick={() => {
                          setShowPickerOpen(false);
                          onOpenPlanning('plan', { openCreateShow: true });
                        }}
                        className="w-full px-2.5 py-1.5 rounded-xl text-xs font-medium text-indigo-300 hover:text-indigo-200 hover:bg-indigo-500/15 flex items-center gap-1.5 cursor-pointer transition"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>新建 / 导入节目</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* 顶部节目栏：展示所有节目，支持新增节目、查看节目详情与进入节目规划 */}
        <section className="rounded-2xl border border-indigo-500/25 bg-zinc-900/55 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <Radio className="w-4 h-4 text-indigo-400" />
              <span className="text-xs font-bold text-zinc-100">我的节目</span>
              <span className="text-[11px] text-zinc-400">
                {hasShows ? `共 ${planningSummary.shows.length} 档节目` : '暂未创建节目'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenPlanning('people')}
                className="px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 text-[11px] text-zinc-300 inline-flex items-center gap-1 cursor-pointer transition"
              >
                <Users className="w-3 h-3 text-emerald-400" />
                <span>嘉宾库 ({planningSummary.peopleCount})</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenPlanning('plan', { openCreateShow: true })}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition shadow-sm"
              >
                <Plus className="w-3 h-3" />
                <span>新增节目</span>
              </button>
            </div>
          </div>

          {!hasShows ? (
            <div className="p-4 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-zinc-400">
                创建一个全新播客节目，或输入已有 RSS 链接导入往期单集，即可开启选题策划与节目日历排期。
              </p>
              <button
                type="button"
                onClick={() => onOpenPlanning('plan', { openCreateShow: true })}
                className="px-3 py-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-xs font-medium text-indigo-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>立即新增节目</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {planningSummary.shows.map(({ show, planCount, episodeCount }) => {
                const isActiveShow = primaryShow?.show.id === show.id;
                return (
                  <div
                    key={show.id}
                    onClick={() => {
                      const next = selectActiveShow(planningState, show.id);
                      savePlanningStudioState(next);
                      setPlanningState(next);
                      onOpenPlanning('plan', { showId: show.id });
                    }}
                    className={`group p-3 rounded-xl border transition cursor-pointer flex items-center gap-3 ${
                      isActiveShow
                        ? 'bg-indigo-950/25 border-indigo-500/45 hover:border-indigo-400/70'
                        : 'bg-zinc-950/70 border-zinc-800/80 hover:bg-zinc-800/80 hover:border-indigo-500/40'
                    }`}
                  >
                    {show.coverUrl ? (
                      <img
                        src={show.coverUrl}
                        alt={show.title}
                        className="w-11 h-11 rounded-lg object-cover border border-zinc-700 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 flex items-center justify-center shrink-0">
                        <Radio className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-zinc-100 group-hover:text-white truncate">
                          {show.title}
                        </span>
                        {isActiveShow && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-500/35 text-[9.5px] text-indigo-200 shrink-0">
                            当前
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px] text-zinc-400 truncate">
                        {episodeCount > 0 ? `${episodeCount} 期已发布` : '新策划节目'} · {planCount} 期规划
                      </div>
                      <div className="flex items-center gap-2 pt-0.5">
                        <span className="text-[10.5px] text-indigo-300 group-hover:text-indigo-200 font-medium">
                          进入规划 →
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = selectActiveShow(planningState, show.id);
                            savePlanningStudioState(next);
                            setPlanningState(next);
                            onOpenPlanning('calendar', { showId: show.id });
                          }}
                          className="text-[10.5px] text-emerald-300/90 hover:text-emerald-200 hover:underline cursor-pointer"
                        >
                          节目日历
                        </button>
                        {show.rssUrl && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const next = selectActiveShow(planningState, show.id);
                              savePlanningStudioState(next);
                              setPlanningState(next);
                              onOpenPlanning('rss', { showId: show.id });
                            }}
                            className="text-[10.5px] text-amber-300/90 hover:text-amber-200 hover:underline cursor-pointer"
                          >
                            节目详情
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {hasShows && primaryShow && (
            <div className="pt-2.5 border-t border-zinc-800/70">
              {nearestTask ? (
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenNearestTask) {
                      void onOpenNearestTask({
                        showId: primaryShow.show.id,
                        plan: nearestTask.plan,
                        stage: nearestTask.stage,
                      });
                    } else {
                      onOpenPlanning('plan', {
                        showId: primaryShow.show.id,
                        planId: nearestTask.plan.id,
                      });
                    }
                  }}
                  title={nearestTask.urgency.reason}
                  className="group w-full px-3 py-2 rounded-xl border border-indigo-500/25 bg-zinc-950/75 hover:bg-zinc-900 hover:border-indigo-400/50 text-left flex items-center justify-between gap-3 transition cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        LIFECYCLE_STAGE_MAP[nearestTask.stage].dotCls
                      }`}
                    />
                    <span className="text-[11px] text-zinc-400 shrink-0">最近任务</span>
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span className="text-xs font-semibold text-zinc-100 group-hover:text-white truncate">
                        {nearestTask.episodeTitle}
                      </span>
                      <span className="text-xs text-zinc-500 shrink-0">/</span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md border text-[10.5px] font-medium shrink-0 ${
                          LIFECYCLE_STAGE_MAP[nearestTask.stage].badgeCls
                        }`}
                      >
                        {nearestTask.stageLabel}
                      </span>
                    </div>
                    {nearestTask.urgency.badgeLabel ? (
                      <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded-full border border-rose-500/35 bg-rose-500/15 text-[10px] font-medium text-rose-200 shrink-0">
                        {nearestTask.urgency.badgeLabel}
                      </span>
                    ) : nearestTask.scheduleHint ? (
                      <span className="hidden sm:inline-flex text-[10.5px] text-zinc-400 shrink-0">
                        {nearestTask.scheduleHint}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-[11px] font-medium text-indigo-300 group-hover:text-indigo-200 inline-flex items-center gap-1 shrink-0">
                    <span>快速打开</span>
                    <ArrowUpRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenPlanning('plan', { showId: primaryShow.show.id })}
                  className="w-full px-3 py-2 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/45 hover:bg-zinc-900/70 hover:border-zinc-700 text-left flex items-center justify-between gap-2 transition cursor-pointer"
                >
                  <span className="text-[11px] text-zinc-400">
                    当前节目暂无待办任务
                  </span>
                  <span className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 shrink-0">
                    新建规划 →
                  </span>
                </button>
              )}
            </div>
          )}
        </section>

        {/* 下方主任务二选一：选择录制 或 已有音频直接剪辑 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* 左卡 · 录音频 */}
          <section className="rounded-3xl border border-rose-500/35 bg-gradient-to-b from-rose-950/25 via-zinc-900/75 to-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xl">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-400 flex items-center justify-center shrink-0">
                    <Mic className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-bold text-zinc-100">开始录制</h2>
                      {allowMultiScenario && (
                        <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                          4 种现场模式
                        </span>
                      )}
                    </div>
                    <p className="text-[11.5px] text-zinc-400 mt-0.5">
                      现场分轨录音 · 实时转写与 AI 现场助手
                    </p>
                  </div>
                </div>

                {isLiveActive && (
                  <button
                    type="button"
                    onClick={onOpenRecordingHome}
                    className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/45 text-[11px] font-mono text-rose-300 hover:bg-rose-500/30 flex items-center gap-1 cursor-pointer shrink-0"
                    title="点击返回正在进行的录制现场"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                    <span>{formatLiveMmSs(liveSnap.elapsedMs)}</span>
                  </button>
                )}
              </div>

              <div
                className={`grid gap-2.5 ${
                  allowMultiScenario ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {RECORDING_MODE_OPTIONS.filter(
                  (mode) => allowMultiScenario || mode.id === 'dialogue'
                ).map((mode) => {
                  const Icon = mode.icon;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => onOpenRecordingMode(mode.id)}
                      className={`w-full p-3 rounded-2xl border text-left transition cursor-pointer group flex flex-col justify-between ${mode.cardCls}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${mode.iconCls}`}
                          >
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-zinc-100 group-hover:text-white">
                                {mode.title}
                              </span>
                              {(mode.id === 'chat' || mode.id === 'listen' || mode.id === 'diary') && (
                                <span className="px-1.5 py-0.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 text-[10px] font-semibold text-emerald-300">
                                  Dev
                                </span>
                              )}
                            </div>
                            <span
                              className={`inline-block px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${mode.badgeCls}`}
                            >
                              {mode.badge}
                            </span>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-zinc-200 group-hover:translate-x-0.5 transition shrink-0 mt-1" />
                      </div>
                      <p className="text-[11px] text-zinc-300/85 leading-snug mt-2">
                        {mode.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-[11px]">
              <button
                type="button"
                onClick={onOpenRecordingHome}
                className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <History className="w-3.5 h-3.5 text-rose-400" />
                <span>
                  {recentLiveCount > 0
                    ? `进入录制页 / 历史报告 (${recentLiveCount})`
                    : '进入录制页 / 打开已有报告'}
                </span>
              </button>
              <span className="font-mono text-zinc-500">REC · 4 MODES</span>
            </div>
          </section>

          {/* 右卡 · 已有音频直接剪辑 */}
          <section className="rounded-3xl border border-blue-500/30 bg-gradient-to-b from-blue-950/25 via-zinc-900/75 to-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xl">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/35 text-blue-400 flex items-center justify-center shrink-0">
                    <Scissors className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-bold text-zinc-100">直接剪辑</h2>
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30">
                        已有音频
                      </span>
                    </div>
                    <p className="text-[11.5px] text-zinc-400 mt-0.5">
                      已经录好音频或已有工程？导入即可多轨对齐、文字精剪与发布
                    </p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onImportAudioFiles}
                className="w-full p-4 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white text-left space-y-1.5 shadow-lg shadow-blue-950/40 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between font-semibold text-sm">
                  <span className="flex items-center gap-2">
                    <FolderPlus className="w-4 h-4" />
                    <span>导入多轨播客音频</span>
                  </span>
                  <ChevronRight className="w-4 h-4 opacity-80 group-hover:translate-x-0.5 transition" />
                </div>
                <p className="text-xs text-blue-100/85 leading-snug">
                  支持 WAV / MP3 / M4A / FLAC 多选导入，流式提取波形峰值、响度与停顿胶囊
                </p>
              </button>

              <button
                type="button"
                onClick={onOpenProjectFile}
                className="w-full p-3.5 rounded-2xl border border-zinc-700/90 bg-zinc-800/75 hover:bg-zinc-800 text-zinc-100 text-left space-y-1 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between font-semibold text-xs">
                  <span className="flex items-center gap-2">
                    <FileJson className="w-4 h-4 text-amber-400" />
                    <span>打开已有工程 (.podcraft)</span>
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">⌘O</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  完整恢复音轨对齐、逐字修改、波纹剪切记录、片头高光篮与专属词库
                </p>
              </button>

              <button
                type="button"
                onClick={onOpenPublish}
                className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 hover:border-amber-500/45 hover:bg-zinc-900 text-left flex items-center justify-between gap-2 transition cursor-pointer group"
              >
                <span className="flex items-center gap-2 text-xs text-zinc-300 group-hover:text-white">
                  <Rocket className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>发布工作台：Shownotes & wav.pub</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 shrink-0" />
              </button>
            </div>

            <div className="pt-3 border-t border-zinc-800/80 text-[11px] text-zinc-500 flex items-center justify-between">
              <span>支持拖拽音频或工程文件到本页任意位置</span>
              <span className="font-mono text-zinc-400">EDIT</span>
            </div>
          </section>
        </div>

        {/* 底部核心特性提示条 */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 px-2 pt-2 border-t border-zinc-800/70 text-xs text-zinc-400">
          <div className="flex items-start gap-2">
            <Radio className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>同屋 0ms 免校准 / 异地参考轨 GCC-PHAT 自动对齐</span>
          </div>
          <div className="flex items-start gap-2">
            <Scissors className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
            <span>选字删全轨 + 下方波形框选精切 + 改字不伤音频</span>
          </div>
          <div className="flex items-start gap-2">
            <Save className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>支持 ⌘S 随时保存与二次导入修改 .podcraft 工程文件</span>
          </div>
        </div>
      </div>
    </div>
  );
};
