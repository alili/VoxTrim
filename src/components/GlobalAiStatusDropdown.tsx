import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  ChevronDown,
  Coins,
  FolderKanban,
  Grid3X3,
  KeyRound,
  List,
  RefreshCw,
  Sliders,
  Wallet,
  X,
} from 'lucide-react';
import {
  AI_USAGE_UPDATED_EVENT,
  AiUsageRecord,
  AiUsageTimeRange,
  buildAiUsageByDate,
  buildAiUsageByProject,
  buildAiUsagePointsMatrix,
  filterAiUsageRecords,
  formatAiUsageDateKey,
  loadAiUsageRecords,
  mergeActualUsageRecords,
  normalizeProjectName,
  resolveDisplayProjectName,
} from '../engine/aiUsageStore';
import {
  AiPlatformConfig,
  fetchBackendAiProvidersStatus,
  getCachedAllowByok,
  isOpenAiEnabledInConfig,
} from '../engine/aiPlatformConfig';
import { PointTransaction, WALLET_BALANCE_CHANGED_EVENT } from '../engine/accountAuth';
import { useLiveSession } from '../engine/liveSessionStore';

export interface GlobalAiStatusDropdownProps {
  onOpenAiPlatform: () => void;
  aiPlatformConfig?: AiPlatformConfig;
  allowByok?: boolean;
  aiConfiguredCount?: number;
  walletBalancePoints?: number | null;
  pointsDiscount?: number;
  cloudTransactions?: PointTransaction[];
  currentProjectName?: string;
  onOpenAiUsagePage?: () => void;
  onOpenAccountLogin?: () => void;
}

function formatDurationCompact(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}m${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h${remM}m`;
}

function formatTokensCompact(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return tokens.toLocaleString('zh-CN');
}

export const GlobalAiStatusDropdown: React.FC<GlobalAiStatusDropdownProps> = ({
  onOpenAiPlatform,
  aiPlatformConfig,
  allowByok,
  aiConfiguredCount = 0,
  walletBalancePoints = null,
  pointsDiscount = 1.0,
  cloudTransactions = [],
  currentProjectName,
  onOpenAiUsagePage,
  onOpenAccountLogin,
}) => {
  const [open, setOpen] = useState(false);
  const [timeRange, setTimeRange] = useState<AiUsageTimeRange>('all');
  const [viewMode, setViewMode] = useState<'matrix' | 'detail' | 'by_date' | 'by_project'>('matrix');
  const [selectedDateStart, setSelectedDateStart] = useState<string>(() =>
    formatAiUsageDateKey(Date.now())
  );
  const [selectedDateEnd, setSelectedDateEnd] = useState<string>(() =>
    formatAiUsageDateKey(Date.now())
  );
  const normalizedCurrentProject = useMemo(
    () => normalizeProjectName(currentProjectName),
    [currentProjectName]
  );
  const [selectedProject, setSelectedProject] = useState<string>(
    () => normalizeProjectName(currentProjectName) || 'all'
  );

  useEffect(() => {
    if (normalizedCurrentProject) {
      setSelectedProject(normalizedCurrentProject);
    } else {
      setSelectedProject('all');
    }
  }, [normalizedCurrentProject]);
  const [localRecords, setLocalRecords] = useState<AiUsageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [deltaFlash, setDeltaFlash] = useState<number | null>(null);
  const [callDeltaFlash, setCallDeltaFlash] = useState<number | null>(null);
  const [openAiBackendEnabled, setOpenAiBackendEnabled] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevTotalPtsRef = useRef<number | null>(null);
  const prevTotalCallsRef = useRef<number | null>(null);
  const delayedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const liveSnap = useLiveSession();
  const isLiveActive = liveSnap.phase === 'recording' || liveSnap.phase === 'paused';

  const refreshRecords = useCallback(async () => {
    setLoading(true);
    try {
      const list = await loadAiUsageRecords(2000);
      setLocalRecords(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshRecords();
  }, [refreshRecords]);

  useEffect(() => {
    if (open) {
      void refreshRecords();
    }
  }, [open, refreshRecords]);

  useEffect(() => {
    const handleEvent = () => {
      void refreshRecords();
      if (delayedTimerRef.current) clearTimeout(delayedTimerRef.current);
      delayedTimerRef.current = setTimeout(() => {
        void refreshRecords();
      }, 800);
    };
    window.addEventListener(AI_USAGE_UPDATED_EVENT, handleEvent);
    window.addEventListener(WALLET_BALANCE_CHANGED_EVENT, handleEvent);
    return () => {
      window.removeEventListener(AI_USAGE_UPDATED_EVENT, handleEvent);
      window.removeEventListener(WALLET_BALANCE_CHANGED_EVENT, handleEvent);
      if (delayedTimerRef.current) clearTimeout(delayedTimerRef.current);
    };
  }, [refreshRecords]);

  useEffect(() => {
    if (!open && !isLiveActive) return;
    const intervalMs = isLiveActive ? 3000 : 4000;
    const id = setInterval(() => {
      void refreshRecords();
    }, intervalMs);
    return () => clearInterval(id);
  }, [open, isLiveActive, refreshRecords]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    let active = true;
    void fetchBackendAiProvidersStatus()
      .then((list) => {
        if (!active || !list) return;
        const openai = list.find((item) => item.provider === 'openai');
        setOpenAiBackendEnabled(Boolean(openai && openai.enabled && openai.configured));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  const openAiEnabled =
    isOpenAiEnabledInConfig(aiPlatformConfig, allowByok ?? getCachedAllowByok()) ||
    openAiBackendEnabled;

  const effectiveRecords = useMemo(() => {
    const merged = mergeActualUsageRecords(localRecords, cloudTransactions);
    return openAiEnabled ? merged : merged.filter((r) => r.provider !== 'openai');
  }, [localRecords, cloudTransactions, openAiEnabled]);

  const todayMatrix = useMemo(() => {
    const todayRecs = filterAiUsageRecords(effectiveRecords, {
      timeRange: 'today',
      provider: 'all',
      feature: 'all',
      status: 'all',
    });
    return buildAiUsagePointsMatrix(todayRecs, pointsDiscount);
  }, [effectiveRecords, pointsDiscount]);

  const availableProjects = useMemo(() => {
    const groups = buildAiUsageByProject(effectiveRecords, pointsDiscount);
    const names = groups.map((g) => g.projectName);
    if (normalizedCurrentProject && !names.includes(normalizedCurrentProject)) {
      return [normalizedCurrentProject, ...names];
    }
    if (normalizedCurrentProject) {
      return [
        normalizedCurrentProject,
        ...names.filter((n) => n !== normalizedCurrentProject),
      ];
    }
    return names;
  }, [effectiveRecords, pointsDiscount, normalizedCurrentProject]);

  const filteredRecords = useMemo(
    () =>
      filterAiUsageRecords(effectiveRecords, {
        timeRange,
        startDate: timeRange === 'custom' ? selectedDateStart : undefined,
        endDate: timeRange === 'custom' ? selectedDateEnd : undefined,
        projectName: selectedProject,
        provider: 'all',
        feature: 'all',
        status: 'all',
      }),
    [effectiveRecords, timeRange, selectedDateStart, selectedDateEnd, selectedProject]
  );

  const matrix = useMemo(
    () => buildAiUsagePointsMatrix(filteredRecords, pointsDiscount),
    [filteredRecords, pointsDiscount]
  );

  const dateGroups = useMemo(
    () => buildAiUsageByDate(filteredRecords, pointsDiscount),
    [filteredRecords, pointsDiscount]
  );

  const projectGroups = useMemo(
    () => buildAiUsageByProject(filteredRecords, pointsDiscount),
    [filteredRecords, pointsDiscount]
  );

  const allTimeTotalPoints = matrix.totalPoints;
  const allTimeTotalCalls = matrix.totalCalls;

  useEffect(() => {
    const prevPts = prevTotalPtsRef.current;
    const prevCalls = prevTotalCallsRef.current;
    prevTotalPtsRef.current = allTimeTotalPoints;
    prevTotalCallsRef.current = allTimeTotalCalls;
    if (prevPts === null || prevCalls === null) {
      return;
    }
    const diffPts = allTimeTotalPoints - prevPts;
    const diffCalls = allTimeTotalCalls - prevCalls;
    if (diffPts > 0) {
      setDeltaFlash(diffPts);
      setCallDeltaFlash(null);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => {
        setDeltaFlash(null);
      }, 5000);
    } else if (diffCalls > 0) {
      setCallDeltaFlash(diffCalls);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => {
        setCallDeltaFlash(null);
      }, 5000);
    }
  }, [allTimeTotalPoints, allTimeTotalCalls]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const todayDateKey = formatAiUsageDateKey(Date.now());
  const pillPrefix =
    timeRange === 'today'
      ? '今日'
      : timeRange === '7d'
        ? '7天'
        : timeRange === '30d'
          ? '30天'
          : timeRange === 'custom'
            ? selectedDateStart === selectedDateEnd && selectedDateStart
              ? selectedDateStart.slice(5)
              : '自定义'
            : '已耗';

  const projectTitleSuffix = selectedProject !== 'all' ? ` · 工程: ${selectedProject}` : '';
  const pillProjectLabel = selectedProject !== 'all' ? selectedProject : normalizedCurrentProject;

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      {/* Split-Button Pill */}
      <div className="inline-flex items-center rounded-lg border border-zinc-700 bg-zinc-800/95 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onOpenAiPlatform();
          }}
          title={
            aiConfiguredCount > 0
              ? `打开 AI 后端配置（当前已启用 ${aiConfiguredCount} 项云端 AI）`
              : '打开 AI 后端配置：切换各功能项使用的 AI 后端与模型'
          }
          className="px-2 py-1.5 hover:bg-zinc-700/80 text-zinc-200 text-xs font-medium flex items-center gap-1 transition cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span>AI</span>
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              aiConfiguredCount > 0 ? 'bg-emerald-400' : 'bg-zinc-500'
            }`}
          />
        </button>

        <div className="w-px h-4 bg-zinc-700 shrink-0" />

        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          title={`${pillPrefix}消耗 ${matrix.totalPoints.toLocaleString('zh-CN')} Rep${projectTitleSuffix}（点击查看各 AI 实时声望消耗表格）`}
          className={`px-1.5 py-1.5 text-xs font-medium flex items-center gap-1 transition cursor-pointer ${
            open
              ? 'bg-amber-500/20 text-amber-200'
              : 'hover:bg-zinc-700/80 text-zinc-300'
          }`}
        >
          {pillProjectLabel && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-medium text-cyan-200 max-w-[110px] truncate"
              title={`当前展示工程：${pillProjectLabel}`}
            >
              <FolderKanban className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
              <span className="truncate">{pillProjectLabel}</span>
            </span>
          )}
          <Coins className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="tabular-nums font-mono text-[11px] text-amber-300">
            {matrix.totalPoints.toLocaleString('zh-CN')}
          </span>
          {matrix.totalCalls > 0 && (
            <span className="tabular-nums text-[10px] text-zinc-400">
              · {matrix.totalCalls}次
            </span>
          )}
          {deltaFlash !== null && (
            <span className="px-1 py-0.2 rounded bg-rose-500/25 border border-rose-400/50 text-[10px] font-mono text-rose-300 animate-pulse tabular-nums">
              +{deltaFlash.toLocaleString('zh-CN')}
            </span>
          )}
          {deltaFlash === null && callDeltaFlash !== null && (
            <span className="px-1 py-0.2 rounded bg-emerald-500/25 border border-emerald-400/50 text-[10px] font-mono text-emerald-300 animate-pulse tabular-nums">
              +{callDeltaFlash}次
            </span>
          )}
          <ChevronDown
            className={`w-3 h-3 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {/* Dropdown Panel */}
      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-[min(740px,calc(100vw-24px))] z-50 rounded-2xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl backdrop-blur-md overflow-hidden text-xs">
          {/* Header */}
          <div className="px-4 py-2.5 border-b border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-zinc-100">AI 消耗实时监控</span>
              {selectedProject !== 'all' && (
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-[10.5px] font-medium text-cyan-200 max-w-[180px] truncate">
                  工程：{selectedProject}
                </span>
              )}
              {isLiveActive && (
                <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-[10px] text-rose-300">
                  录制实时刷新中
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <div className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-700/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('matrix')}
                  className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 cursor-pointer transition ${
                    viewMode === 'matrix'
                      ? 'bg-cyan-600 text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Grid3X3 className="w-3 h-3" />
                  <span>矩阵表</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('detail')}
                  className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 cursor-pointer transition ${
                    viewMode === 'detail'
                      ? 'bg-cyan-600 text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <List className="w-3 h-3" />
                  <span>明细表</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('by_date')}
                  className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 cursor-pointer transition ${
                    viewMode === 'by_date'
                      ? 'bg-cyan-600 text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Calendar className="w-3 h-3" />
                  <span>按日期</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('by_project')}
                  className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 cursor-pointer transition ${
                    viewMode === 'by_project'
                      ? 'bg-cyan-600 text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <FolderKanban className="w-3 h-3" />
                  <span>按项目</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => void refreshRecords()}
                disabled={loading}
                title="立即刷新消耗记录"
                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAiPlatform();
                }}
                className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-cyan-300 flex items-center gap-1 cursor-pointer"
              >
                <Sliders className="w-3 h-3" />
                <span>AI 配置</span>
              </button>
            </div>
          </div>

          {/* Filter & KPI Strip */}
          <div className="px-4 py-2 border-b border-zinc-800/80 bg-zinc-900/70 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'today', label: '今日' },
                    { id: '7d', label: '近7天' },
                    { id: '30d', label: '近30天' },
                    { id: 'all', label: '全部' },
                    { id: 'custom', label: '自定义' },
                  ] as Array<{ id: AiUsageTimeRange; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTimeRange(opt.id)}
                    className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition ${
                      timeRange === opt.id
                        ? 'bg-amber-600 text-white'
                        : 'bg-zinc-800/80 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  value={selectedProject}
                  onChange={(e) => setSelectedProject(e.target.value)}
                  title="按项目筛选消耗记录"
                  className="max-w-[190px] px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-700 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-500"
                >
                  <option value="all">全部项目</option>
                  {availableProjects.map((proj) => (
                    <option key={proj} value={proj}>
                      {normalizedCurrentProject && proj === normalizedCurrentProject
                        ? `当前项目：${proj}`
                        : proj}
                    </option>
                  ))}
                </select>
                {selectedProject !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setSelectedProject('all')}
                    title="清除项目筛选"
                    className="p-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {timeRange === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-zinc-800/60 text-[11px]">
                <span className="text-zinc-400">日期区间：</span>
                <input
                  type="date"
                  value={selectedDateStart}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setSelectedDateStart(nextStart);
                    if (nextStart && selectedDateEnd && nextStart > selectedDateEnd) {
                      setSelectedDateEnd(nextStart);
                    }
                  }}
                  className="px-2 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-zinc-200 font-mono text-[11px] focus:outline-none focus:border-amber-500"
                />
                <span className="text-zinc-500">至</span>
                <input
                  type="date"
                  value={selectedDateEnd}
                  onChange={(e) => setSelectedDateEnd(e.target.value)}
                  className="px-2 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-zinc-200 font-mono text-[11px] focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDateStart(todayDateKey);
                    setSelectedDateEnd(todayDateKey);
                  }}
                  className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                >
                  仅看当日
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-zinc-400">
                  今日消耗：
                  <strong className="font-mono text-amber-300">
                    {todayMatrix.totalPoints.toLocaleString('zh-CN')} Rep
                  </strong>
                  <span className="text-zinc-500 ml-1">({todayMatrix.totalCalls}次)</span>
                </span>
                <span className="text-zinc-400">
                  当前统计：
                  <strong className="font-mono text-zinc-100">
                    {matrix.totalPoints.toLocaleString('zh-CN')} Rep
                  </strong>
                  <span className="text-zinc-500 ml-1">({matrix.totalCalls}次)</span>
                </span>
                {typeof walletBalancePoints === 'number' && (
                  <span className="text-zinc-400">
                    可用余额：
                    <strong className="font-mono text-emerald-300">
                      {walletBalancePoints.toLocaleString('zh-CN')} Rep
                    </strong>
                  </span>
                )}
              </div>

              {(selectedProject !== 'all' || timeRange === 'custom') && (
                <div className="flex items-center gap-1.5">
                  {selectedProject !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setSelectedProject('all')}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[10px] text-cyan-300 hover:bg-cyan-500/25 cursor-pointer"
                    >
                      <span className="truncate max-w-[120px]">项目: {selectedProject}</span>
                      <X className="w-2.5 h-2.5 shrink-0" />
                    </button>
                  )}
                  {timeRange === 'custom' && (
                    <button
                      type="button"
                      onClick={() => setTimeRange('all')}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                    >
                      <span>
                        {selectedDateStart === selectedDateEnd
                          ? selectedDateStart
                          : `${selectedDateStart} ~ ${selectedDateEnd}`}
                      </span>
                      <X className="w-2.5 h-2.5 shrink-0" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Table Area */}
          <div className="max-h-[400px] overflow-auto">
            {matrix.totalCalls === 0 ? (
              <div className="p-6 text-center space-y-2.5">
                <div className="text-xs font-medium text-zinc-300">
                  当前筛选范围内暂无实际 AI 消耗记录
                </div>
                <p className="text-[11px] text-zinc-500 max-w-md mx-auto leading-relaxed">
                  执行语音转写、文稿分析、Shownotes、公众号生成或实时录制等 AI
                  任务后，此处将实时统计各 AI 在不同任务下的实际声望消耗。
                </p>
                {effectiveRecords.length > 0 && (timeRange !== 'all' || selectedProject !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setTimeRange('all');
                      setSelectedProject('all');
                    }}
                    className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] text-amber-300 cursor-pointer transition"
                  >
                    查看全部实际记录 ({effectiveRecords.length} 条)
                  </button>
                )}
              </div>
            ) : viewMode === 'matrix' ? (
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 z-10 bg-zinc-950/95 border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2 px-3 font-medium sticky left-0 bg-zinc-950/95 z-20 whitespace-nowrap">
                      任务 \ AI 平台
                    </th>
                    {matrix.providers.map((prov) => (
                      <th
                        key={prov.provider}
                        className="py-2 px-2.5 font-medium text-right whitespace-nowrap"
                        title={prov.label}
                      >
                        {prov.shortLabel}
                      </th>
                    ))}
                    <th className="py-2 px-3 font-semibold text-right text-amber-300 whitespace-nowrap">
                      任务合计
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {matrix.features.map((feat) => (
                    <tr key={feat.feature} className="hover:bg-zinc-800/30">
                      <td className="py-2 px-3 font-medium text-zinc-200 sticky left-0 bg-zinc-900/95 whitespace-nowrap">
                        {feat.label}
                      </td>
                      {matrix.providers.map((prov) => {
                        const cell = matrix.cells[feat.feature]?.[prov.provider];
                        if (!cell) {
                          return (
                            <td
                              key={prov.provider}
                              className="py-2 px-2.5 text-right text-zinc-600 font-mono"
                            >
                              —
                            </td>
                          );
                        }
                        const isFree =
                          cell.points === 0 &&
                          (prov.provider === 'local_sensevoice' || prov.provider === 'local_only');
                        const tooltip = [
                          cell.models.length > 0 ? `模型: ${cell.models.join(', ')}` : '',
                          cell.totalTokens > 0
                            ? `Token: ${cell.totalTokens.toLocaleString('zh-CN')}`
                            : '',
                          cell.audioDurationSec > 0
                            ? `音频: ${formatDurationCompact(cell.audioDurationSec)}`
                            : '',
                          cell.errorCalls > 0 ? `失败: ${cell.errorCalls}次` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <td
                            key={prov.provider}
                            title={tooltip || undefined}
                            className="py-2 px-2.5 text-right font-mono whitespace-nowrap"
                          >
                            <div
                              className={
                                isFree
                                  ? 'text-emerald-400 font-medium'
                                  : 'text-amber-300 font-medium'
                              }
                            >
                              {cell.points.toLocaleString('zh-CN')} Rep
                            </div>
                            <div className="text-[10px] text-zinc-500">{cell.calls}次</div>
                          </td>
                        );
                      })}
                      <td className="py-2 px-3 text-right font-mono whitespace-nowrap">
                        <div className="text-zinc-100 font-semibold">
                          {feat.totalPoints.toLocaleString('zh-CN')} Rep
                        </div>
                        <div className="text-[10px] text-zinc-500">{feat.totalCalls}次</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="sticky bottom-0 bg-zinc-950/95 border-t border-zinc-700/80 font-mono">
                  <tr>
                    <td className="py-2 px-3 font-semibold text-zinc-300 sticky left-0 bg-zinc-950/95 whitespace-nowrap font-sans">
                      各 AI 合计
                    </td>
                    {matrix.providers.map((prov) => (
                      <td
                        key={prov.provider}
                        className="py-2 px-2.5 text-right whitespace-nowrap"
                      >
                        <div className="text-zinc-100 font-semibold">
                          {prov.totalPoints.toLocaleString('zh-CN')} Rep
                        </div>
                        <div className="text-[10px] text-zinc-500">{prov.totalCalls}次</div>
                      </td>
                    ))}
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      <div className="text-amber-300 font-bold">
                        {matrix.totalPoints.toLocaleString('zh-CN')} Rep
                      </div>
                      <div className="text-[10px] text-zinc-400">{matrix.totalCalls}次</div>
                    </td>
                  </tr>
                </tfoot>
              </table>
            ) : viewMode === 'detail' ? (
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 z-10 bg-zinc-950/95 border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2 px-3 font-medium">AI 平台 / 模型</th>
                    <th className="py-2 px-2.5 font-medium">任务类型</th>
                    <th className="py-2 px-2.5 font-medium text-right">次数</th>
                    <th className="py-2 px-2.5 font-medium text-right">Token / 时长</th>
                    <th className="py-2 px-2.5 font-medium text-right">消耗 (Rep)</th>
                    <th className="py-2 px-3 font-medium text-right">占比</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {matrix.rows.map((row) => {
                    const pct =
                      matrix.totalPoints > 0
                        ? Math.round((row.points / matrix.totalPoints) * 100)
                        : 0;
                    const isFree =
                      row.points === 0 &&
                      (row.provider === 'local_sensevoice' || row.provider === 'local_only');
                    return (
                      <tr key={row.key} className="hover:bg-zinc-800/30">
                        <td className="py-2 px-3 whitespace-nowrap">
                          <div className="text-zinc-200 font-medium">{row.providerShortLabel}</div>
                          {row.model && row.model !== '-' && (
                            <div className="text-[10px] font-mono text-zinc-500 truncate max-w-[130px]">
                              {row.model}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-zinc-300 whitespace-nowrap">
                          {row.featureLabel}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-300 whitespace-nowrap">
                          {row.calls}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-400 whitespace-nowrap">
                          {row.audioDurationSec > 0 && row.totalTokens === 0
                            ? formatDurationCompact(row.audioDurationSec)
                            : row.totalTokens > 0
                              ? `${formatTokensCompact(row.totalTokens)} tok`
                              : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap">
                          <span className={isFree ? 'text-emerald-400' : 'text-amber-300 font-medium'}>
                            {row.points.toLocaleString('zh-CN')} Rep
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <div className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                              <div
                                style={{ width: `${Math.max(row.points > 0 ? 4 : 0, pct)}%` }}
                                className="h-full bg-amber-400 rounded-full"
                              />
                            </div>
                            <span className="font-mono text-[10px] text-zinc-400 w-7 text-right">
                              {pct}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="sticky bottom-0 bg-zinc-950/95 border-t border-zinc-700/80 font-mono">
                  <tr>
                    <td className="py-2 px-3 font-semibold text-zinc-300 font-sans" colSpan={2}>
                      合计
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-200 font-semibold">
                      {matrix.totalCalls}
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-400">
                      {matrix.totalTokens > 0
                        ? `${formatTokensCompact(matrix.totalTokens)} tok`
                        : matrix.totalAudioDurationSec > 0
                          ? formatDurationCompact(matrix.totalAudioDurationSec)
                          : '—'}
                    </td>
                    <td className="py-2 px-2.5 text-right text-amber-300 font-bold">
                      {matrix.totalPoints.toLocaleString('zh-CN')} Rep
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-400">100%</td>
                  </tr>
                </tfoot>
              </table>
            ) : viewMode === 'by_date' ? (
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 z-10 bg-zinc-950/95 border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2 px-3 font-medium">日期</th>
                    <th className="py-2 px-2.5 font-medium">涉及项目</th>
                    <th className="py-2 px-2.5 font-medium">主要任务</th>
                    <th className="py-2 px-2.5 font-medium text-right">次数</th>
                    <th className="py-2 px-2.5 font-medium text-right">Token / 时长</th>
                    <th className="py-2 px-2.5 font-medium text-right">消耗 (Rep)</th>
                    <th className="py-2 px-3 font-medium text-right">占比</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {dateGroups.map((row) => {
                    const pct =
                      matrix.totalPoints > 0
                        ? Math.round((row.points / matrix.totalPoints) * 100)
                        : 0;
                    const isToday = row.dateKey === todayDateKey;
                    const topFeat = row.topFeatures[0];
                    return (
                      <tr
                        key={row.dateKey}
                        onClick={() => {
                          setSelectedDateStart(row.dateKey);
                          setSelectedDateEnd(row.dateKey);
                          setTimeRange('custom');
                          setViewMode('matrix');
                        }}
                        title="点击查看该日消耗矩阵明细"
                        className="hover:bg-zinc-800/40 cursor-pointer"
                      >
                        <td className="py-2 px-3 font-mono whitespace-nowrap">
                          <span className="text-zinc-200 font-medium">{row.dateKey}</span>
                          {isToday && (
                            <span className="ml-1.5 px-1 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300 font-sans">
                              今天
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1 flex-wrap max-w-[180px]">
                            {row.projects.slice(0, 2).map((p) => (
                              <span
                                key={p}
                                className="px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-300 text-[10px] truncate max-w-[80px]"
                                title={p}
                              >
                                {p}
                              </span>
                            ))}
                            {row.projects.length > 2 && (
                              <span className="text-[10px] text-zinc-500">
                                +{row.projects.length - 2}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 text-zinc-400 whitespace-nowrap">
                          {topFeat ? topFeat.label : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-300 whitespace-nowrap">
                          {row.calls}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-400 whitespace-nowrap">
                          {row.totalTokens > 0
                            ? `${formatTokensCompact(row.totalTokens)} tok`
                            : row.audioDurationSec > 0
                              ? formatDurationCompact(row.audioDurationSec)
                              : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap text-amber-300 font-medium">
                          {row.points.toLocaleString('zh-CN')} Rep
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <div className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                              <div
                                style={{ width: `${Math.max(row.points > 0 ? 4 : 0, pct)}%` }}
                                className="h-full bg-amber-400 rounded-full"
                              />
                            </div>
                            <span className="font-mono text-[10px] text-zinc-400 w-7 text-right">
                              {pct}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="sticky bottom-0 bg-zinc-950/95 border-t border-zinc-700/80 font-mono">
                  <tr>
                    <td className="py-2 px-3 font-semibold text-zinc-300 font-sans" colSpan={3}>
                      合计（共 {dateGroups.length} 天）
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-200 font-semibold">
                      {matrix.totalCalls}
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-400">
                      {matrix.totalTokens > 0
                        ? `${formatTokensCompact(matrix.totalTokens)} tok`
                        : matrix.totalAudioDurationSec > 0
                          ? formatDurationCompact(matrix.totalAudioDurationSec)
                          : '—'}
                    </td>
                    <td className="py-2 px-2.5 text-right text-amber-300 font-bold">
                      {matrix.totalPoints.toLocaleString('zh-CN')} Rep
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-400">100%</td>
                  </tr>
                </tfoot>
              </table>
            ) : (
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 z-10 bg-zinc-950/95 border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2 px-3 font-medium">项目名称</th>
                    <th className="py-2 px-2.5 font-medium">主要 AI / 任务</th>
                    <th className="py-2 px-2.5 font-medium text-right">次数</th>
                    <th className="py-2 px-2.5 font-medium text-right">Token / 时长</th>
                    <th className="py-2 px-2.5 font-medium text-right">消耗 (Rep)</th>
                    <th className="py-2 px-3 font-medium text-right">占比</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {projectGroups.map((row) => {
                    const pct =
                      matrix.totalPoints > 0
                        ? Math.round((row.points / matrix.totalPoints) * 100)
                        : 0;
                    const isCurrent =
                      Boolean(normalizedCurrentProject) &&
                      row.projectName === normalizedCurrentProject;
                    const topProv = row.providers[0];
                    const topFeat = row.features[0];
                    return (
                      <tr
                        key={row.projectName}
                        onClick={() => {
                          setSelectedProject(row.projectName);
                          setViewMode('by_date');
                        }}
                        title="点击聚焦该项目并按日期查看消耗"
                        className="hover:bg-zinc-800/40 cursor-pointer"
                      >
                        <td className="py-2 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-medium truncate max-w-[160px] ${
                                row.isUnassigned ? 'text-zinc-400 italic' : 'text-zinc-200'
                              }`}
                              title={row.projectName}
                            >
                              {row.projectName}
                            </span>
                            {isCurrent && (
                              <span className="px-1 py-0.2 rounded bg-cyan-500/15 border border-cyan-500/30 text-[10px] text-cyan-300">
                                当前
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            活跃 {row.activeDays} 天 · 最近 {formatAiUsageDateKey(row.lastTimestampMs)}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 text-zinc-400 whitespace-nowrap">
                          <div className="text-zinc-300">{topProv ? topProv.shortLabel : '—'}</div>
                          {topFeat && (
                            <div className="text-[10px] text-zinc-500 truncate max-w-[140px]">
                              {topFeat.label}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-300 whitespace-nowrap">
                          {row.calls}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-zinc-400 whitespace-nowrap">
                          {row.totalTokens > 0
                            ? `${formatTokensCompact(row.totalTokens)} tok`
                            : row.audioDurationSec > 0
                              ? formatDurationCompact(row.audioDurationSec)
                              : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap text-amber-300 font-medium">
                          {row.points.toLocaleString('zh-CN')} Rep
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <div className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                              <div
                                style={{ width: `${Math.max(row.points > 0 ? 4 : 0, pct)}%` }}
                                className="h-full bg-cyan-400 rounded-full"
                              />
                            </div>
                            <span className="font-mono text-[10px] text-zinc-400 w-7 text-right">
                              {pct}%
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="sticky bottom-0 bg-zinc-950/95 border-t border-zinc-700/80 font-mono">
                  <tr>
                    <td className="py-2 px-3 font-semibold text-zinc-300 font-sans" colSpan={2}>
                      合计（共 {projectGroups.length} 个项目）
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-200 font-semibold">
                      {matrix.totalCalls}
                    </td>
                    <td className="py-2 px-2.5 text-right text-zinc-400">
                      {matrix.totalTokens > 0
                        ? `${formatTokensCompact(matrix.totalTokens)} tok`
                        : matrix.totalAudioDurationSec > 0
                          ? formatDurationCompact(matrix.totalAudioDurationSec)
                          : '—'}
                    </td>
                    <td className="py-2 px-2.5 text-right text-amber-300 font-bold">
                      {matrix.totalPoints.toLocaleString('zh-CN')} Rep
                    </td>
                    <td className="py-2 px-3 text-right text-zinc-400">100%</td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-2 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between text-[10px] text-zinc-500">
            <span>
              100 声望 (Rep) = ¥1.00 · 仅统计实际消耗
            </span>
            {onOpenAiUsagePage ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAiUsagePage();
                }}
                className="text-amber-300 hover:text-amber-200 font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Activity className="w-3 h-3" />
                <span>AI 用量中心 →</span>
              </button>
            ) : onOpenAccountLogin ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAccountLogin();
                }}
                className="text-cyan-300 hover:text-cyan-200 font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Wallet className="w-3 h-3" />
                <span>声望钱包 / 充值 →</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};
