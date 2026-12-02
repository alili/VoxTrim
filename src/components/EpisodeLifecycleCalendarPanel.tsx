import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  GripVertical,
  Lock,
} from 'lucide-react';
import {
  EpisodeLifecycleStage,
  EpisodePlan,
  RssEpisodeItem,
} from '../types/planningAndPublish';
import {
  buildPlanningCalendarEvents,
  CalendarEventKind,
  EPISODE_LIFECYCLE_STAGES,
  formatLocalDateKey,
  formatRelativeScheduleDate,
  getLifecycleStageDependency,
  getMonthGridDays,
  getPlanStageRawDate,
  groupCalendarEventsByDate,
  LIFECYCLE_STAGE_MAP,
  normalizePlanToLifecycleStage,
  parseToDateKey,
  PlanningCalendarEvent,
  updatePlanStageDateTime,
} from '../engine/planningCalendar';

interface EpisodeLifecycleCalendarPanelProps {
  plan: EpisodePlan;
  allPlans?: EpisodePlan[];
  pastEpisodes?: RssEpisodeItem[];
  onUpdatePlan: (updater: (prev: EpisodePlan) => EpisodePlan) => void;
  onOpenGlobalCalendar: () => void;
  onDependencyBlocked?: (reason: string) => void;
  stageLitMap?: Partial<Record<EpisodeLifecycleStage, boolean>>;
  renderStageBody?: (stage: EpisodeLifecycleStage) => React.ReactNode;
  renderStageFooter?: (stage: EpisodeLifecycleStage) => React.ReactNode;
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const STAGE_FULL_TILE_CLS: Record<EpisodeLifecycleStage, string> = {
  outline:
    'bg-gradient-to-br from-indigo-500/25 via-indigo-500/12 to-indigo-950/40 border-indigo-400/45 text-indigo-100 hover:border-indigo-400/75',
  recording:
    'bg-gradient-to-br from-rose-500/25 via-rose-500/12 to-rose-950/40 border-rose-400/45 text-rose-100 hover:border-rose-400/75',
  transcript:
    'bg-gradient-to-br from-cyan-500/25 via-cyan-500/12 to-cyan-950/40 border-cyan-400/45 text-cyan-100 hover:border-cyan-400/75',
  editing:
    'bg-gradient-to-br from-orange-500/25 via-orange-500/12 to-orange-950/40 border-orange-400/45 text-orange-100 hover:border-orange-400/75',
  review:
    'bg-gradient-to-br from-purple-500/25 via-purple-500/12 to-purple-950/40 border-purple-400/45 text-purple-100 hover:border-purple-400/75',
  published:
    'bg-gradient-to-br from-amber-500/25 via-amber-500/12 to-amber-950/40 border-amber-400/50 text-amber-100 hover:border-amber-400/80',
};

const STAGE_PILL_CLS: Record<EpisodeLifecycleStage, string> = {
  outline: 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200 hover:bg-indigo-500/25',
  recording: 'bg-rose-500/15 border-rose-400/40 text-rose-200 hover:bg-rose-500/25',
  transcript: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/25',
  editing: 'bg-orange-500/15 border-orange-400/40 text-orange-200 hover:bg-orange-500/25',
  review: 'bg-purple-500/15 border-purple-400/40 text-purple-200 hover:bg-purple-500/25',
  published: 'bg-amber-500/15 border-amber-400/45 text-amber-200 hover:bg-amber-500/25',
};

const REF_EVENT_PILL_CLS: Record<CalendarEventKind, string> = {
  published_episode: 'bg-emerald-500/12 border-emerald-500/30 text-emerald-200/90',
  planned_publish: 'bg-amber-500/12 border-amber-500/35 text-amber-200/90',
  planned_record: 'bg-rose-500/12 border-rose-500/30 text-rose-200/90',
  lifecycle_milestone: 'bg-indigo-500/12 border-indigo-500/30 text-indigo-200/90',
};

const REF_EVENT_DOT_CLS: Record<CalendarEventKind, string> = {
  published_episode: 'bg-emerald-400/80',
  planned_publish: 'bg-amber-400/80',
  planned_record: 'bg-rose-400/80',
  lifecycle_milestone: 'bg-indigo-400/80',
};

function getRefEventBadgeLabel(ev: PlanningCalendarEvent): string {
  switch (ev.kind) {
    case 'published_episode':
      return '已播';
    case 'planned_publish':
      return '拟发';
    case 'planned_record':
      return '录制';
    case 'lifecycle_milestone':
      return ev.stage ? LIFECYCLE_STAGE_MAP[ev.stage].label : '节点';
  }
}

export const EpisodeLifecycleCalendarPanel: React.FC<EpisodeLifecycleCalendarPanelProps> = ({
  plan,
  allPlans,
  pastEpisodes,
  onUpdatePlan,
  onOpenGlobalCalendar,
  onDependencyBlocked,
  stageLitMap,
  renderStageBody,
  renderStageFooter,
}) => {
  const todayKey = useMemo(() => formatLocalDateKey(new Date()), []);
  const [showCalendarGrid, setShowCalendarGrid] = useState(true);
  const [crossMonthView, setCrossMonthView] = useState(true);
  const [showGlobalRef, setShowGlobalRef] = useState(true);
  const [dragOverDateKey, setDragOverDateKey] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    stage: EpisodeLifecycleStage;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const findLifecycleDateAtPoint = (clientX: number, clientY: number): string | null => {
    if (typeof document === 'undefined') return null;
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const el of elements) {
      const dateAttr = (el as HTMLElement).dataset?.lifecycleDate;
      if (dateAttr) return dateAttr;
    }
    return null;
  };

  useEffect(() => {
    if (!dragState) return;

    const handlePointerMove = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
      const nextActive = dragState.active || dist > 5;
      if (nextActive) {
        setDragOverDateKey(findLifecycleDateAtPoint(e.clientX, e.clientY));
      }
      setDragState((prev) =>
        prev
          ? {
              ...prev,
              currentX: e.clientX,
              currentY: e.clientY,
              active: nextActive,
            }
          : null
      );
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (dragState.active) {
        const targetDateKey = findLifecycleDateAtPoint(e.clientX, e.clientY);
        if (targetDateKey) {
          onUpdatePlan((prev) =>
            updatePlanStageDateTime(prev, dragState.stage, targetDateKey, '')
          );
        }
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 50);
      }
      setDragOverDateKey(null);
      setDragState(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [dragState, onUpdatePlan]);

  // 初始化日历月份：优先定位到本期已排期的录制/发布/首个节点月份，否则定位到本月
  const [cursorDate, setCursorDate] = useState(() => {
    const firstRaw =
      getPlanStageRawDate(plan, 'recording') ||
      getPlanStageRawDate(plan, 'published') ||
      EPISODE_LIFECYCLE_STAGES.map((s) => getPlanStageRawDate(plan, s.key)).find(Boolean) ||
      '';
    const key = parseToDateKey(firstRaw);
    if (key) {
      const [y, m] = key.split('-').map(Number);
      if (y && m) return { year: y, month: m - 1 };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  const currentLifecycle = normalizePlanToLifecycleStage(plan.status);
  const currentIdx = EPISODE_LIFECYCLE_STAGES.findIndex((s) => s.key === currentLifecycle);

  const stageNodesByDate = useMemo(() => {
    const map: Record<
      string,
      Array<{ stage: EpisodeLifecycleStage; dateKey: string }>
    > = {};
    for (const s of EPISODE_LIFECYCLE_STAGES) {
      const raw = getPlanStageRawDate(plan, s.key);
      const dateKey = parseToDateKey(raw);
      if (!dateKey) continue;
      if (!map[dateKey]) map[dateKey] = [];
      map[dateKey].push({ stage: s.key, dateKey });
    }
    return map;
  }, [plan]);

  const globalRefEventsByDate = useMemo(() => {
    const otherPlans = (allPlans || []).filter((p) => p.id !== plan.id);
    const episodes = pastEpisodes || [];
    if (otherPlans.length === 0 && episodes.length === 0) {
      return {} as Record<string, PlanningCalendarEvent[]>;
    }
    const events = buildPlanningCalendarEvents(episodes, otherPlans, {
      includeMilestones: true,
    });
    return groupCalendarEventsByDate(events);
  }, [allPlans, pastEpisodes, plan.id]);

  const visibleMonths = useMemo(() => {
    const first = { year: cursorDate.year, month: cursorDate.month };
    if (!crossMonthView) return [first];
    const second =
      cursorDate.month === 11
        ? { year: cursorDate.year + 1, month: 0 }
        : { year: cursorDate.year, month: cursorDate.month + 1 };
    return [first, second];
  }, [cursorDate.year, cursorDate.month, crossMonthView]);

  const monthGrids = useMemo(
    () =>
      visibleMonths.map((m) => ({
        ...m,
        days: getMonthGridDays(m.year, m.month, todayKey),
      })),
    [visibleMonths, todayKey]
  );

  return (
    <div className="p-3.5 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => setShowCalendarGrid((v) => !v)}
            className={`px-3.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition shadow-sm ${
              showCalendarGrid
                ? 'border-indigo-400/60 bg-indigo-500/20 text-indigo-100 hover:bg-indigo-500/30'
                : 'border-zinc-600 bg-zinc-800 text-zinc-100 hover:bg-zinc-700 hover:border-zinc-500'
            }`}
          >
            <CalendarIcon className="w-3.5 h-3.5 shrink-0" />
            <span>{showCalendarGrid ? '收起日历视图' : '展开日历视图'}</span>
            {showCalendarGrid ? (
              <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-80" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-80" />
            )}
          </button>
          <span className="text-xs font-bold text-zinc-200 flex items-center gap-2 flex-wrap">
            <span>节目全生命周期</span>
            <span className="text-[11px] font-normal text-zinc-400">
              拖动节点到下方日历即可排期
            </span>
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenGlobalCalendar}
          className="text-[11px] text-emerald-300 hover:underline flex items-center gap-1 cursor-pointer"
        >
          <CalendarIcon className="w-3 h-3" />
          <span>在全局节目日历中查看</span>
        </button>
      </div>

      {/* 6 阶段可拖拽节点卡片 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {EPISODE_LIFECYCLE_STAGES.map((stageMeta, idx) => {
          const isActive = stageMeta.key === currentLifecycle;
          const isDone = idx < currentIdx;
          const isLit = Boolean(stageLitMap?.[stageMeta.key]);
          const dep = getLifecycleStageDependency(plan, stageMeta.key);
          const rawDate = getPlanStageRawDate(plan, stageMeta.key);
          const stageDate = parseToDateKey(rawDate);

          return (
            <div
              key={stageMeta.key}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const target = e.target as HTMLElement;
                if (
                  target.closest('input, [role="button"]') ||
                  (target.closest('button') && !target.closest('[data-drag-handle="true"]'))
                ) {
                  return;
                }
                setDragState({
                  stage: stageMeta.key,
                  startX: e.clientX,
                  startY: e.clientY,
                  currentX: e.clientX,
                  currentY: e.clientY,
                  active: false,
                });
              }}
              className={`p-2.5 rounded-xl border transition select-none flex flex-col justify-between gap-2 cursor-grab active:cursor-grabbing ${
                isActive || isLit
                  ? stageMeta.ringCls
                  : isDone
                  ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200'
                  : !dep.satisfied
                  ? 'border-zinc-800/70 bg-zinc-950/40 text-zinc-500'
                  : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
              }`}
              title={`可拖动「${stageMeta.label}」到下方日历任意日期`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (suppressClickRef.current) return;
                      if (!dep.satisfied) {
                        onDependencyBlocked?.(dep.reason || '前序步骤尚未完成');
                        return;
                      }
                      onUpdatePlan((prev) => ({
                        ...prev,
                        status: stageMeta.key as EpisodeLifecycleStage,
                      }));
                    }}
                    className={`flex-1 text-left flex items-center gap-1 min-w-0 ${
                      dep.satisfied ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'
                    }`}
                    title={dep.satisfied ? stageMeta.shortDesc : dep.reason}
                  >
                    <span className="text-xs font-bold flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isActive || isDone || isLit ? stageMeta.dotCls : 'bg-zinc-600'
                        }`}
                      />
                      <span className="truncate">
                        {idx + 1}. {stageMeta.label}
                      </span>
                    </span>
                    {isDone || isLit ? (
                      <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : !dep.satisfied ? (
                      <Lock className="w-3 h-3 text-zinc-500 shrink-0" />
                    ) : null}
                  </button>
                  {stageDate && (
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-900/90 text-[10px] font-medium text-zinc-200 shrink-0"
                      title={`已排期：${stageDate}`}
                    >
                      {formatRelativeScheduleDate(stageDate, todayKey)}
                    </span>
                  )}
                  <span
                    data-drag-handle="true"
                    className="p-0.5 rounded hover:bg-white/10 cursor-grab active:cursor-grabbing shrink-0"
                    title="按住拖动到下方日历"
                  >
                    <GripVertical
                      className="w-3 h-3 text-zinc-400"
                      aria-label="拖动节点"
                    />
                  </span>
                </div>

                {renderStageBody?.(stageMeta.key)}
              </div>

              {renderStageFooter?.(stageMeta.key)}
            </div>
          );
        })}
      </div>

      {/* 内嵌全生命周期日历视图 */}
      {showCalendarGrid && (
        <div className="rounded-xl border border-zinc-800/90 bg-zinc-950/60 overflow-hidden">
          <div className="px-3 py-2 border-b border-zinc-800/80 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setCursorDate((prev) =>
                    prev.month === 0
                      ? { year: prev.year - 1, month: 11 }
                      : { year: prev.year, month: prev.month - 1 }
                  )
                }
                className="p-1 rounded-md border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                title="上个月"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-bold text-zinc-100 min-w-[116px] text-center">
                {visibleMonths.length === 2
                  ? `${visibleMonths[0].year}年${visibleMonths[0].month + 1}月 — ${
                      visibleMonths[1].year !== visibleMonths[0].year
                        ? `${visibleMonths[1].year}年`
                        : ''
                    }${visibleMonths[1].month + 1}月`
                  : `${cursorDate.year}年 ${cursorDate.month + 1}月`}
              </span>
              <button
                type="button"
                onClick={() =>
                  setCursorDate((prev) =>
                    prev.month === 11
                      ? { year: prev.year + 1, month: 0 }
                      : { year: prev.year, month: prev.month + 1 }
                  )
                }
                className="p-1 rounded-md border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                title="下个月"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const now = new Date();
                  setCursorDate({ year: now.getFullYear(), month: now.getMonth() });
                }}
                className="px-2 py-0.5 rounded-md border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-300 cursor-pointer"
              >
                今天
              </button>
              <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 ml-1">
                <button
                  type="button"
                  onClick={() => setCrossMonthView(true)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition ${
                    crossMonthView
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  跨月双月
                </button>
                <button
                  type="button"
                  onClick={() => setCrossMonthView(false)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition ${
                    !crossMonthView
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  单月
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowGlobalRef((v) => !v)}
                className={`px-2 py-0.5 rounded-md border text-[10px] font-medium flex items-center gap-1 cursor-pointer transition ml-1 ${
                  showGlobalRef
                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                }`}
                title="半透明显示其他单集排期与往期已播节目，作为当前节目排期参照"
              >
                {showGlobalRef ? (
                  <Eye className="w-3 h-3" />
                ) : (
                  <EyeOff className="w-3 h-3" />
                )}
                <span>整体日历参照</span>
              </button>
            </div>
            {showGlobalRef ? (
              <div className="flex items-center gap-3 flex-wrap text-[10px] text-zinc-400">
                <span className="text-zinc-500">整体参照图例：</span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-400/80" />
                  <span>已播</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-amber-400/80" />
                  <span>拟发</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-rose-400/80" />
                  <span>录制</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-indigo-400/80" />
                  <span>其他节点</span>
                </span>
              </div>
            ) : (
              <span className="text-[10.5px] text-zinc-500">
                提示：支持跨月拖动节点胶囊，录制与发布跨月也能一屏调整
              </span>
            )}
          </div>

          <div
            className={`grid gap-3 p-2 bg-zinc-950/50 ${
              crossMonthView ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {monthGrids.map((mGrid) => (
              <div
                key={`${mGrid.year}-${mGrid.month}`}
                className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 overflow-hidden"
              >
                {crossMonthView && (
                  <div className="px-3 py-1.5 border-b border-zinc-800/80 bg-zinc-900/80 text-[11px] font-bold text-zinc-200 flex items-center justify-between">
                    <span>
                      {mGrid.year}年 {mGrid.month + 1}月
                    </span>
                  </div>
                )}
                <div className="grid grid-cols-7 border-b border-zinc-800/80 bg-zinc-900/60">
                  {WEEKDAY_LABELS.map((w) => (
                    <div
                      key={w}
                      className="py-1.5 text-center text-[10px] font-semibold text-zinc-400"
                    >
                      {w}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1.5 p-2">
                  {mGrid.days.map((cell) => {
                    const dayNodes = stageNodesByDate[cell.dateKey] || [];
                    const primaryNode = dayNodes[0];
                    const isDragOver = dragOverDateKey === cell.dateKey;
                    const refEvents = showGlobalRef
                      ? globalRefEventsByDate[cell.dateKey] || []
                      : [];
                    const refTooltip =
                      refEvents.length > 0
                        ? `\n\n整体日历参照：\n${refEvents
                            .map(
                              (ev) =>
                                `• [${getRefEventBadgeLabel(ev)}] ${ev.title}`
                            )
                            .join('\n')}`
                        : '';

                    if (dayNodes.length === 1 && primaryNode) {
                      const meta = LIFECYCLE_STAGE_MAP[primaryNode.stage];
                      const stageIdx = EPISODE_LIFECYCLE_STAGES.findIndex(
                        (s) => s.key === primaryNode.stage
                      );
                      return (
                        <div
                          key={cell.dateKey}
                          data-lifecycle-date={cell.dateKey}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            setDragState({
                              stage: primaryNode.stage,
                              startX: e.clientX,
                              startY: e.clientY,
                              currentX: e.clientX,
                              currentY: e.clientY,
                              active: false,
                            });
                          }}
                          className={`min-h-[92px] p-1.5 rounded-xl border transition flex flex-col justify-between cursor-grab active:cursor-grabbing select-none shadow-xs ${
                            STAGE_FULL_TILE_CLS[primaryNode.stage]
                          } ${!cell.isCurrentMonth ? 'opacity-60' : ''} ${
                            isDragOver
                              ? 'ring-2 ring-emerald-400 scale-[1.01]'
                              : cell.isToday
                              ? 'ring-2 ring-amber-400/95 border-amber-300/80 shadow-[0_0_16px_rgba(251,191,36,0.25)]'
                              : ''
                          }`}
                          title={`${stageIdx + 1}. ${meta.label}（拖动可调整到其他日期）${refTooltip}`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1">
                              <span
                                className={`text-[10.5px] font-bold w-5 h-5 rounded-full flex items-center justify-center ${
                                  cell.isToday
                                    ? 'bg-amber-400 text-zinc-950 font-extrabold ring-2 ring-amber-200/80 shadow-sm'
                                    : 'bg-black/25 text-white/90'
                                }`}
                              >
                                {cell.day}
                              </span>
                              {cell.isToday && (
                                <span className="text-[8.5px] font-bold px-1 py-0.2 rounded bg-amber-400/25 border border-amber-300/60 text-amber-100">
                                  今日
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <GripVertical className="w-3 h-3 opacity-65" />
                            </div>
                          </div>

                          <div className="my-1 space-y-0.5">
                            <div className="flex items-center gap-1">
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotCls}`} />
                              <span className="text-[11px] font-bold tracking-tight truncate">
                                {stageIdx + 1}. {meta.label}
                              </span>
                            </div>
                            <p className="text-[9.5px] opacity-75 line-clamp-1 leading-tight">
                              {meta.shortDesc}
                            </p>
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-end gap-1 pt-1 border-t border-white/10 text-[9px] opacity-70">
                              <span>可拖动</span>
                            </div>
                            {refEvents.length > 0 && (
                              <div className="px-1 py-0.5 rounded bg-black/25 border border-white/10 opacity-55 flex items-center gap-1 text-[8.5px] min-w-0">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    REF_EVENT_DOT_CLS[refEvents[0].kind]
                                  }`}
                                />
                                <span className="truncate flex-1 min-w-0">
                                  {refEvents[0].title}
                                </span>
                                {refEvents.length > 1 && (
                                  <span className="shrink-0 opacity-80">
                                    +{refEvents.length - 1}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    }

                    if (dayNodes.length > 1) {
                      return (
                        <div
                          key={cell.dateKey}
                          data-lifecycle-date={cell.dateKey}
                          className={`min-h-[92px] p-1.5 rounded-xl border transition flex flex-col gap-1 select-none ${
                            cell.isCurrentMonth
                              ? 'border-zinc-700/80 bg-zinc-900/75'
                              : 'border-zinc-900/80 bg-zinc-950/55 opacity-60'
                          } ${
                            isDragOver
                              ? 'ring-2 ring-emerald-400 border-emerald-400/70 bg-emerald-500/15 scale-[1.01]'
                              : cell.isToday
                              ? 'ring-2 ring-amber-400/95 border-amber-400/80 bg-amber-500/12 shadow-[0_0_16px_rgba(251,191,36,0.22)]'
                              : ''
                          }`}
                          title={refTooltip ? refTooltip.trim() : undefined}
                        >
                          <div className="flex items-center justify-between gap-1 px-0.5">
                            <div className="flex items-center gap-1">
                              <span
                                className={`text-[10.5px] font-bold w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                                  cell.isToday
                                    ? 'bg-amber-400 text-zinc-950 font-extrabold ring-2 ring-amber-200/75 shadow-sm'
                                    : cell.isCurrentMonth
                                    ? 'bg-zinc-800/90 text-zinc-200'
                                    : 'bg-zinc-900/90 text-zinc-500'
                                }`}
                              >
                                {cell.day}
                              </span>
                              {cell.isToday && (
                                <span className="text-[8.5px] font-bold px-1 py-0.2 rounded bg-amber-400/20 border border-amber-400/50 text-amber-200 shrink-0">
                                  今日
                                </span>
                              )}
                            </div>
                            <span className="text-[9px] font-medium px-1 py-0.5 rounded bg-zinc-800/90 text-zinc-300 border border-zinc-700/70">
                              {dayNodes.length} 项
                            </span>
                          </div>

                          <div className="flex-1 flex flex-col gap-1 min-w-0">
                            {dayNodes.map((node) => {
                              const meta = LIFECYCLE_STAGE_MAP[node.stage];
                              const stageIdx = EPISODE_LIFECYCLE_STAGES.findIndex(
                                (s) => s.key === node.stage
                              );
                              return (
                                <div
                                  key={node.stage}
                                  onPointerDown={(e) => {
                                    if (e.button !== 0) return;
                                    e.stopPropagation();
                                    setDragState({
                                      stage: node.stage,
                                      startX: e.clientX,
                                      startY: e.clientY,
                                      currentX: e.clientX,
                                      currentY: e.clientY,
                                      active: false,
                                    });
                                  }}
                                  className={`px-1 py-0.5 rounded-lg border text-[9.5px] leading-tight flex items-center gap-1 min-w-0 cursor-grab active:cursor-grabbing transition ${STAGE_PILL_CLS[node.stage]}`}
                                  title={`${stageIdx + 1}. ${meta.label}（拖动可调整到其他日期）`}
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotCls}`} />
                                  <span className="font-bold truncate flex-1 min-w-0">
                                    {stageIdx + 1}. {meta.label}
                                  </span>
                                  <GripVertical className="w-2.5 h-2.5 opacity-60 shrink-0" />
                                </div>
                              );
                            })}
                            {refEvents.length > 0 && (
                              <div
                                className={`px-1 py-0.5 rounded border text-[8.5px] leading-tight flex items-center gap-1 min-w-0 opacity-45 pointer-events-none ${
                                  REF_EVENT_PILL_CLS[refEvents[0].kind]
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    REF_EVENT_DOT_CLS[refEvents[0].kind]
                                  }`}
                                />
                                <span className="truncate flex-1 min-w-0">
                                  {refEvents[0].title}
                                </span>
                                {refEvents.length > 1 && (
                                  <span className="shrink-0">+{refEvents.length - 1}</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={cell.dateKey}
                        data-lifecycle-date={cell.dateKey}
                        title={refTooltip ? refTooltip.trim() : undefined}
                        className={`group min-h-[92px] p-1.5 rounded-xl border transition flex flex-col justify-between select-none ${
                          cell.isCurrentMonth
                            ? 'border-zinc-800/80 bg-zinc-900/45 hover:border-zinc-700 hover:bg-zinc-900/75'
                            : 'border-zinc-900/80 bg-zinc-950/45 opacity-45'
                        } ${
                          isDragOver
                            ? 'ring-2 ring-emerald-400 border-emerald-400/70 bg-emerald-500/15'
                            : cell.isToday
                            ? 'ring-2 ring-amber-400/95 border-amber-400/80 bg-amber-500/12 shadow-[0_0_16px_rgba(251,191,36,0.22)] opacity-100'
                            : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1">
                            <span
                              className={`text-[10.5px] font-semibold w-5 h-5 rounded-full flex items-center justify-center ${
                                cell.isToday
                                  ? 'bg-amber-400 text-zinc-950 font-extrabold ring-2 ring-amber-200/75 shadow-sm'
                                  : cell.isCurrentMonth
                                  ? 'text-zinc-400'
                                  : 'text-zinc-600'
                              }`}
                            >
                              {cell.day}
                            </span>
                            {cell.isToday && (
                              <span className="text-[8.5px] font-bold px-1 py-0.2 rounded bg-amber-400/20 border border-amber-400/50 text-amber-200">
                                今日
                              </span>
                            )}
                          </div>
                          {refEvents.length > 0 && (
                            <span className="text-[8.5px] text-zinc-500 opacity-0 group-hover:opacity-100 transition border border-dashed border-zinc-700/80 rounded px-1 py-0.5">
                              拖入
                            </span>
                          )}
                        </div>

                        {refEvents.length > 0 ? (
                          <div className="flex-1 flex flex-col justify-end gap-1 pt-1 min-w-0 opacity-45 group-hover:opacity-75 transition pointer-events-none">
                            {refEvents.slice(0, 2).map((ev) => (
                              <div
                                key={ev.id}
                                className={`px-1 py-0.5 rounded-md border text-[9px] leading-tight flex items-center gap-1 min-w-0 ${
                                  REF_EVENT_PILL_CLS[ev.kind]
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    REF_EVENT_DOT_CLS[ev.kind]
                                  }`}
                                />
                                <span className="truncate flex-1 min-w-0">{ev.title}</span>
                              </div>
                            ))}
                            {refEvents.length > 2 && (
                              <div className="text-[8.5px] text-zinc-400 px-0.5 truncate">
                                +{refEvents.length - 2} 项整体排期
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="flex-1 flex items-center justify-center">
                            <span className="text-[9.5px] text-zinc-600 opacity-0 group-hover:opacity-100 transition border border-dashed border-zinc-700/80 rounded-lg px-1.5 py-0.5">
                              拖入节点
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {dragState?.active &&
        createPortal(
          <div
            style={{
              left: dragState.currentX + 12,
              top: dragState.currentY + 12,
            }}
            className="fixed z-[9999] pointer-events-none px-2.5 py-1.5 rounded-xl border border-emerald-400/70 bg-zinc-900/95 shadow-2xl text-xs text-emerald-100 flex items-center gap-1.5"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                LIFECYCLE_STAGE_MAP[dragState.stage].dotCls
              }`}
            />
            <span className="font-bold">{LIFECYCLE_STAGE_MAP[dragState.stage].label}</span>
            <span className="text-[10px] text-zinc-400">拖入目标日期</span>
          </div>,
          document.body
        )}
    </div>
  );
};
