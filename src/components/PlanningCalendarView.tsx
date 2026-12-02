import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  GripVertical,
  Kanban,
  Mic,
  Plus,
  Radio,
  Sparkles,
} from 'lucide-react';
import {
  EpisodeLifecycleStage,
  EpisodePlan,
  PersonProfile,
  RssEpisodeItem,
} from '../types/planningAndPublish';
import {
  buildPlanningCalendarEvents,
  CalendarEventKind,
  EPISODE_LIFECYCLE_STAGES,
  formatLocalDateKey,
  getLifecycleStageDependency,
  getMonthGridDays,
  getNextLifecycleStage,
  getPlanStageRawDate,
  groupCalendarEventsByDate,
  LIFECYCLE_STAGE_MAP,
  normalizePlanToLifecycleStage,
  parseToDateKey,
  parseToTimePart,
  PlanningCalendarEvent,
  updatePlanStageDateTime,
} from '../engine/planningCalendar';
import { CustomDatePicker } from './PlanningCustomControls';

type CalendarDisplayMode = 'month' | 'lifecycle';
type CalendarFilterKind = 'all' | 'published_episode' | 'planned_publish' | 'production';

interface PlanningCalendarViewProps {
  showTitle: string;
  pastEpisodes: RssEpisodeItem[];
  plans: EpisodePlan[];
  people: PersonProfile[];
  onOpenPlan: (planId: string) => void;
  onUpdatePlan: (planId: string, updater: (prev: EpisodePlan) => EpisodePlan) => void;
  onCreatePlanForDate: (payload: {
    plannedPublishDate?: string;
    plannedRecordDate?: string;
    title?: string;
    initialIdea?: string;
  }) => void;
  onOpenLifecycleTarget?: (stage: EpisodeLifecycleStage, plan: EpisodePlan, forcePick?: boolean) => void;
  onOpenRssView: () => void;
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export const PlanningCalendarView: React.FC<PlanningCalendarViewProps> = ({
  showTitle,
  pastEpisodes,
  plans,
  people,
  onOpenPlan,
  onUpdatePlan,
  onCreatePlanForDate,
  onOpenLifecycleTarget,
  onOpenRssView,
}) => {
  const todayKey = useMemo(() => formatLocalDateKey(new Date()), []);
  const [displayMode, setDisplayMode] = useState<CalendarDisplayMode>('month');
  const [crossMonthView, setCrossMonthView] = useState(true);
  const [filterKind, setFilterKind] = useState<CalendarFilterKind>('all');
  const [cursorDate, setCursorDate] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayKey);
  const [focusedEventId, setFocusedEventId] = useState<string | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [dragOverDateKey, setDragOverDateKey] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    planId: string;
    stage: EpisodeLifecycleStage;
    badge: string;
    title: string;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const findCalendarDateAtPoint = (clientX: number, clientY: number): string | null => {
    if (typeof document === 'undefined') return null;
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const el of elements) {
      const dateAttr = (el as HTMLElement).dataset?.calendarDate;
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
        const hoverDate = findCalendarDateAtPoint(e.clientX, e.clientY);
        setDragOverDateKey(hoverDate);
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
        const targetDateKey = findCalendarDateAtPoint(e.clientX, e.clientY);
        if (targetDateKey) {
          onUpdatePlan(dragState.planId, (prev) =>
            updatePlanStageDateTime(prev, dragState.stage, targetDateKey)
          );
          setSelectedDateKey(targetDateKey);
          setSelectedPlanId(dragState.planId);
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

  const peopleMap = useMemo(() => {
    const map = new Map<string, PersonProfile>();
    for (const p of people) map.set(p.id, p);
    return map;
  }, [people]);

  const allEvents = useMemo(
    () => buildPlanningCalendarEvents(pastEpisodes, plans, { includeMilestones: true }),
    [pastEpisodes, plans]
  );

  const filteredEvents = useMemo(() => {
    if (filterKind === 'all') return allEvents;
    if (filterKind === 'published_episode') {
      return allEvents.filter((e) => e.kind === 'published_episode');
    }
    if (filterKind === 'planned_publish') {
      return allEvents.filter((e) => e.kind === 'planned_publish');
    }
    return allEvents.filter(
      (e) => e.kind === 'planned_record' || e.kind === 'lifecycle_milestone'
    );
  }, [allEvents, filterKind]);

  const eventsByDate = useMemo(
    () => groupCalendarEventsByDate(filteredEvents),
    [filteredEvents]
  );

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
        prefix: `${m.year}-${String(m.month + 1).padStart(2, '0')}-`,
        days: getMonthGridDays(m.year, m.month, todayKey),
      })),
    [visibleMonths, todayKey]
  );

  const monthStats = useMemo(() => {
    const prefixes = monthGrids.map((m) => m.prefix);
    let publishedCount = 0;
    let plannedPublishCount = 0;
    let productionCount = 0;
    for (const ev of allEvents) {
      if (!prefixes.some((p) => ev.dateKey.startsWith(p))) continue;
      if (ev.kind === 'published_episode') publishedCount++;
      else if (ev.kind === 'planned_publish') plannedPublishCount++;
      else productionCount++;
    }
    return { publishedCount, plannedPublishCount, productionCount };
  }, [allEvents, monthGrids]);

  const plansByStage = useMemo(() => {
    const grouped: Record<EpisodeLifecycleStage, EpisodePlan[]> = {
      outline: [],
      recording: [],
      transcript: [],
      editing: [],
      review: [],
      published: [],
    };
    for (const pl of plans) {
      const st = normalizePlanToLifecycleStage(pl.status);
      grouped[st].push(pl);
    }
    return grouped;
  }, [plans]);

  const handlePrevMonth = () => {
    setCursorDate((prev) =>
      prev.month === 0
        ? { year: prev.year - 1, month: 11 }
        : { year: prev.year, month: prev.month - 1 }
    );
  };

  const handleNextMonth = () => {
    setCursorDate((prev) =>
      prev.month === 11
        ? { year: prev.year + 1, month: 0 }
        : { year: prev.year, month: prev.month + 1 }
    );
  };

  const handleGoToday = () => {
    const now = new Date();
    setCursorDate({ year: now.getFullYear(), month: now.getMonth() });
    setSelectedDateKey(todayKey);
  };

  const handleSetStage = (planId: string, stage: EpisodeLifecycleStage) => {
    onUpdatePlan(planId, (prev) => ({
      ...prev,
      status: stage,
    }));
  };

  const getEventTileStyle = (ev: PlanningCalendarEvent): string => {
    switch (ev.kind) {
      case 'published_episode':
        return 'bg-gradient-to-br from-emerald-500/22 via-emerald-500/10 to-emerald-950/35 border-emerald-400/45 text-emerald-100 hover:border-emerald-400/75';
      case 'planned_publish':
        return 'bg-gradient-to-br from-amber-500/24 via-amber-500/12 to-amber-950/35 border-amber-400/50 text-amber-100 hover:border-amber-400/80';
      case 'planned_record':
        return 'bg-gradient-to-br from-rose-500/24 via-rose-500/12 to-rose-950/35 border-rose-400/45 text-rose-100 hover:border-rose-400/75';
      case 'lifecycle_milestone':
        return 'bg-gradient-to-br from-indigo-500/24 via-indigo-500/12 to-indigo-950/35 border-indigo-400/45 text-indigo-100 hover:border-indigo-400/75';
    }
  };

  const getEventPillStyle = (ev: PlanningCalendarEvent): string => {
    switch (ev.kind) {
      case 'published_episode':
        return 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/25';
      case 'planned_publish':
        return 'bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25';
      case 'planned_record':
        return 'bg-rose-500/15 border-rose-500/35 text-rose-200 hover:bg-rose-500/25';
      case 'lifecycle_milestone':
        return 'bg-indigo-500/15 border-indigo-500/35 text-indigo-200 hover:bg-indigo-500/25';
    }
  };

  const getEventDotStyle = (ev: PlanningCalendarEvent): string => {
    switch (ev.kind) {
      case 'published_episode':
        return 'bg-emerald-400';
      case 'planned_publish':
        return 'bg-amber-400';
      case 'planned_record':
        return 'bg-rose-400';
      case 'lifecycle_milestone':
        return 'bg-indigo-400';
    }
  };

  const getEventBadgeLabel = (ev: PlanningCalendarEvent): string => {
    const kindTag: Record<CalendarEventKind, string> = {
      published_episode: '已播',
      planned_publish: '拟发',
      planned_record: '录制',
      lifecycle_milestone: ev.stage ? LIFECYCLE_STAGE_MAP[ev.stage].label : '节点',
    };
    return kindTag[ev.kind];
  };

  const renderPlanNames = (plan: EpisodePlan) => {
    const guests = plan.guestIds
      .map((id) => peopleMap.get(id)?.name)
      .filter(Boolean) as string[];
    const hosts = plan.hostIds
      .map((id) => peopleMap.get(id)?.name)
      .filter(Boolean) as string[];
    return { guests, hosts };
  };

  return (
    <div className="w-full max-w-[1680px] mx-auto space-y-4">
      {/* 顶部控制栏 */}
      <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div>
            <h2 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-indigo-400" />
              <span>{showTitle} · 节目排期与全生命周期</span>
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              统筹已有已发布节目、预计发布排期与「大纲 → 录制 → 对稿 → 剪辑 → Shownotes → 发布」全流程
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-xl bg-zinc-950 border border-zinc-800 p-0.5">
            <button
              type="button"
              onClick={() => setDisplayMode('month')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                displayMode === 'month'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <CalendarIcon className="w-3.5 h-3.5" />
              <span>日历视图</span>
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode('lifecycle')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                displayMode === 'lifecycle'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Kanban className="w-3.5 h-3.5" />
              <span>全生命周期看板</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onCreatePlanForDate({
                plannedPublishDate: selectedDateKey || todayKey,
              })
            }
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建预计发布</span>
          </button>
        </div>
      </div>

      {displayMode === 'month' && (
        <>
          {/* 月份切换与筛选 */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrevMonth}
                className="p-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                title="上个月"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-bold text-zinc-100 min-w-[128px] text-center">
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
                onClick={handleNextMonth}
                className="p-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                title="下个月"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleGoToday}
                className="px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 cursor-pointer"
              >
                今天
              </button>
              <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
                <button
                  type="button"
                  onClick={() => setCrossMonthView(true)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer transition ${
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
                  className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer transition ${
                    !crossMonthView
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  单月
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: 'all', label: '全部', dotCls: '' },
                  {
                    id: 'published_episode',
                    label: `已有节目 (${monthStats.publishedCount})`,
                    dotCls: 'bg-emerald-400',
                  },
                  {
                    id: 'planned_publish',
                    label: `预计发布 (${monthStats.plannedPublishCount})`,
                    dotCls: 'bg-amber-400',
                  },
                  {
                    id: 'production',
                    label: `录制/制作节点 (${monthStats.productionCount})`,
                    dotCls: 'bg-rose-400',
                  },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilterKind(item.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition inline-flex items-center gap-1.5 ${
                    filterKind === item.id
                      ? 'bg-zinc-800 border-indigo-500/60 text-zinc-100'
                      : 'bg-zinc-900/60 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {item.dotCls && (
                    <span className={`w-2 h-2 rounded-full shrink-0 ${item.dotCls}`} />
                  )}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 表头颜色图例 */}
          <div className="px-4 py-1.5 rounded-xl border border-zinc-800/80 bg-zinc-900/40 flex items-center justify-between gap-3 flex-wrap text-[11px] text-zinc-400">
            <div className="flex items-center gap-4 flex-wrap">
              <span className="text-zinc-500 font-medium">颜色图例：</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                <span className="text-emerald-200/90">已播节目</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                <span className="text-amber-200/90">拟定发布</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                <span className="text-rose-200/90">拟定录制</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-400" />
                <span className="text-indigo-200/90">大纲 / 对稿 / 剪辑 / Shownotes 节点</span>
              </span>
            </div>
            <span className="text-[10.5px] text-zinc-500">悬停日历卡片可查看详情，支持拖拽改期</span>
          </div>

          {/* 主体：双月横排或单月全宽月历 */}
          <div className="space-y-4">
            {/* 月历网格（支持单月与跨月双月横排连续排期） */}
            <div
              className={
                crossMonthView
                  ? 'grid grid-cols-1 lg:grid-cols-2 gap-3'
                  : 'space-y-4'
              }
            >
              {monthGrids.map((mGrid) => (
                <div
                  key={`${mGrid.year}-${mGrid.month}`}
                  className="rounded-2xl border border-zinc-800 bg-zinc-900/50 overflow-hidden"
                >
                  {crossMonthView && (
                    <div className="px-3.5 py-2 border-b border-zinc-800 bg-zinc-950/80 text-xs font-bold text-zinc-200 flex items-center justify-between">
                      <span>
                        {mGrid.year}年 {mGrid.month + 1}月
                      </span>
                      <span className="text-[10px] font-normal text-zinc-500">
                        支持跨月直接拖动排期卡片
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-7 border-b border-zinc-800 bg-zinc-950/60">
                    {WEEKDAY_LABELS.map((w) => (
                      <div
                        key={w}
                        className="py-2 text-center text-[11px] font-semibold text-zinc-400"
                      >
                        {w}
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-7 gap-1.5 p-2 bg-zinc-950/50">
                    {mGrid.days.map((cell) => {
                  const dayEvents = eventsByDate[cell.dateKey] || [];
                  const primaryEv = dayEvents[0];
                  const isSelected = cell.dateKey === selectedDateKey;
                  const isDragOver = dragOverDateKey === cell.dateKey;

                  if (dayEvents.length === 1 && primaryEv) {
                    const canDrag = Boolean(
                      primaryEv.plan && primaryEv.stage && primaryEv.kind !== 'published_episode'
                    );
                    const isDirectFocused = focusedEventId === primaryEv.id;
                    const isSameEpisode = Boolean(
                      selectedPlanId && primaryEv.plan?.id === selectedPlanId
                    );
                    const isDimmedBySelection = Boolean(selectedPlanId && !isSameEpisode);
                    return (
                      <div
                        key={cell.dateKey}
                        data-calendar-date={cell.dateKey}
                        role="button"
                        tabIndex={0}
                        onPointerDown={(e) => {
                          if (!canDrag || !primaryEv.plan || !primaryEv.stage || e.button !== 0) return;
                          e.stopPropagation();
                          setDragState({
                            planId: primaryEv.plan.id,
                            stage: primaryEv.stage,
                            badge: getEventBadgeLabel(primaryEv),
                            title: primaryEv.title,
                            startX: e.clientX,
                            startY: e.clientY,
                            currentX: e.clientX,
                            currentY: e.clientY,
                            active: false,
                          });
                        }}
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          setSelectedDateKey(cell.dateKey);
                          setFocusedEventId(primaryEv.id);
                          setSelectedPlanId(primaryEv.plan?.id || null);
                        }}
                        className={`min-h-[112px] p-2 rounded-xl border transition flex flex-col justify-between select-none shadow-xs ${
                          canDrag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                        } ${getEventTileStyle(primaryEv)} ${
                          isDimmedBySelection
                            ? 'opacity-50 hover:opacity-95'
                            : !cell.isCurrentMonth
                            ? 'opacity-65'
                            : ''
                        } ${
                          isDragOver
                            ? 'ring-2 ring-emerald-400 scale-[1.01]'
                            : isDirectFocused
                            ? 'ring-2 ring-white shadow-lg shadow-indigo-500/25 scale-[1.01]'
                            : isSameEpisode
                            ? 'ring-2 ring-amber-300/95 shadow-md shadow-amber-500/20 scale-[1.01]'
                            : isSelected
                            ? 'ring-2 ring-white/75'
                            : cell.isToday
                            ? 'ring-2 ring-amber-400/95 border-amber-300/80 shadow-[0_0_18px_rgba(251,191,36,0.28)]'
                            : ''
                        }`}
                        title={`${getEventBadgeLabel(primaryEv)}${
                          primaryEv.timePart ? ` ${primaryEv.timePart}` : ''
                        } · ${primaryEv.title}${canDrag ? '（可拖动到其他日期调整）' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-[11px] font-bold w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                                cell.isToday
                                  ? 'bg-amber-400 text-zinc-950 font-extrabold ring-2 ring-amber-200/80 shadow-sm'
                                  : 'bg-black/25 text-white/90'
                              }`}
                            >
                              {cell.day}
                            </span>
                            {cell.isToday && (
                              <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-400/25 border border-amber-300/60 text-amber-100 shrink-0 whitespace-nowrap">
                                今日
                              </span>
                            )}
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${getEventDotStyle(
                                primaryEv
                              )}`}
                            />
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {isSameEpisode && !isDirectFocused && (
                              <span
                                className="px-1 py-0.2 rounded bg-amber-300/25 border border-amber-300/60 text-[8.5px] font-bold text-amber-100"
                                title="同一期节目的其他节点"
                              >
                                同期
                              </span>
                            )}
                            {canDrag && <GripVertical className="w-3 h-3 opacity-65" />}
                          </div>
                        </div>

                        <div className="my-1.5 flex-1 flex flex-col justify-center">
                          <div className="text-[11.5px] font-semibold leading-snug line-clamp-2 text-white">
                            {primaryEv.title}
                          </div>
                          {primaryEv.subtitle && (
                            <div className="text-[9.5px] opacity-75 truncate mt-0.5">
                              {primaryEv.subtitle}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1 pt-1 border-t border-white/10 text-[10px] opacity-90">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Clock className="w-2.5 h-2.5 opacity-80" />
                            <span>{primaryEv.timePart || '全天'}</span>
                          </span>
                          {canDrag && <span className="text-[9px] opacity-65">可拖动</span>}
                        </div>
                      </div>
                    );
                  }

                  if (dayEvents.length > 1) {
                    const maxVisibleEvents = 4;
                    const visibleEvents = dayEvents.slice(0, maxVisibleEvents);
                    const hiddenCount = dayEvents.length - visibleEvents.length;
                    const hasSameEpisodeInCell = Boolean(
                      selectedPlanId && dayEvents.some((ev) => ev.plan?.id === selectedPlanId)
                    );

                    return (
                      <div
                        key={cell.dateKey}
                        data-calendar-date={cell.dateKey}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          setSelectedDateKey(cell.dateKey);
                          if (!dayEvents.some((ev) => ev.id === focusedEventId)) {
                            setFocusedEventId(dayEvents[0].id);
                            setSelectedPlanId(dayEvents[0].plan?.id || null);
                          }
                        }}
                        className={`min-h-[112px] p-1.5 rounded-xl border transition flex flex-col gap-1 select-none cursor-pointer ${
                          cell.isCurrentMonth
                            ? 'border-zinc-700/80 bg-zinc-900/75 hover:border-zinc-600'
                            : 'border-zinc-900/80 bg-zinc-950/55 opacity-60'
                        } ${
                          isDragOver
                            ? 'ring-2 ring-emerald-400 border-emerald-400/70 bg-emerald-500/15 scale-[1.01]'
                            : hasSameEpisodeInCell && !isSelected
                            ? 'ring-2 ring-amber-300/80 border-amber-400/60'
                            : isSelected
                            ? 'ring-2 ring-indigo-500 border-indigo-500/60 bg-indigo-950/20'
                            : cell.isToday
                            ? 'ring-2 ring-amber-400/95 border-amber-400/80 bg-amber-500/12 shadow-[0_0_18px_rgba(251,191,36,0.22)]'
                            : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <div className="flex items-center gap-1">
                            <span
                              className={`text-[11px] font-bold w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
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
                              <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-400/20 border border-amber-400/50 text-amber-200 shrink-0">
                                今日
                              </span>
                            )}
                          </div>
                          <span className="text-[9.5px] font-medium px-1.5 py-0.5 rounded-md bg-zinc-800/90 text-zinc-300 border border-zinc-700/70">
                            {dayEvents.length} 项
                          </span>
                        </div>

                        <div className="flex-1 flex flex-col gap-1 min-w-0">
                          {visibleEvents.map((ev) => {
                            const canDrag = Boolean(
                              ev.plan && ev.stage && ev.kind !== 'published_episode'
                            );
                            const isFocused = focusedEventId === ev.id;
                            const isSameEpisode = Boolean(
                              selectedPlanId && ev.plan?.id === selectedPlanId
                            );
                            const isDimmedBySelection = Boolean(selectedPlanId && !isSameEpisode);
                            return (
                              <div
                                key={ev.id}
                                role="button"
                                tabIndex={0}
                                onPointerDown={(e) => {
                                  if (!canDrag || !ev.plan || !ev.stage || e.button !== 0) return;
                                  e.stopPropagation();
                                  setDragState({
                                    planId: ev.plan.id,
                                    stage: ev.stage,
                                    badge: getEventBadgeLabel(ev),
                                    title: ev.title,
                                    startX: e.clientX,
                                    startY: e.clientY,
                                    currentX: e.clientX,
                                    currentY: e.clientY,
                                    active: false,
                                  });
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (suppressClickRef.current) return;
                                  setSelectedDateKey(cell.dateKey);
                                  setFocusedEventId(ev.id);
                                  setSelectedPlanId(ev.plan?.id || null);
                                }}
                                className={`px-1.5 py-1 rounded-lg border text-[10px] leading-tight flex items-center gap-1 min-w-0 transition ${
                                  canDrag
                                    ? 'cursor-grab active:cursor-grabbing'
                                    : 'cursor-pointer'
                                } ${getEventPillStyle(ev)} ${
                                  isFocused
                                    ? 'ring-1 ring-white/90 shadow-xs'
                                    : isSameEpisode
                                    ? 'ring-1 ring-amber-300/90 shadow-xs'
                                    : isDimmedBySelection
                                    ? 'opacity-45 hover:opacity-100'
                                    : ''
                                }`}
                                title={`${getEventBadgeLabel(ev)}${
                                  ev.timePart ? ` ${ev.timePart}` : ''
                                } · ${ev.title}${canDrag ? '（可拖动到其他日期调整）' : ''}`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${getEventDotStyle(
                                    ev
                                  )}`}
                                />
                                {ev.timePart && (
                                  <span className="shrink-0 font-mono text-[9px] opacity-80">
                                    {ev.timePart}
                                  </span>
                                )}
                                <span className="truncate font-medium flex-1 min-w-0">
                                  {ev.title}
                                </span>
                                {canDrag && (
                                  <GripVertical className="w-2.5 h-2.5 opacity-60 shrink-0" />
                                )}
                              </div>
                            );
                          })}
                          {hiddenCount > 0 && (
                            <div className="text-[9.5px] text-zinc-400 text-center py-0.5 rounded bg-zinc-800/60 hover:bg-zinc-800 transition">
                              +{hiddenCount} 项 · 右侧查看
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={cell.dateKey}
                      data-calendar-date={cell.dateKey}
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        setSelectedDateKey(cell.dateKey);
                        setFocusedEventId(null);
                        setSelectedPlanId(null);
                      }}
                      className={`group min-h-[112px] p-2 rounded-xl border cursor-pointer transition flex flex-col justify-between select-none ${
                        cell.isCurrentMonth
                          ? 'border-zinc-800/80 bg-zinc-900/40 hover:border-zinc-700 hover:bg-zinc-900/75'
                          : 'border-zinc-900/80 bg-zinc-950/45 opacity-45'
                      } ${
                        isDragOver
                          ? 'ring-2 ring-emerald-400 border-emerald-400/70 bg-emerald-500/15'
                          : isSelected
                          ? 'ring-2 ring-indigo-500 border-indigo-500/60 bg-indigo-950/20'
                          : cell.isToday
                          ? 'ring-2 ring-amber-400/95 border-amber-400/80 bg-amber-500/12 shadow-[0_0_18px_rgba(251,191,36,0.22)] opacity-100'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1">
                          <span
                            className={`text-[11px] font-semibold w-5 h-5 rounded-full flex items-center justify-center ${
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
                            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-400/20 border border-amber-400/50 text-amber-200">
                              今日
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex-1 flex items-center justify-center">
                        <span className="text-[10px] text-zinc-600 opacity-0 group-hover:opacity-100 transition border border-dashed border-zinc-700/80 rounded-lg px-2 py-1">
                          排期 / 拖入
                        </span>
                      </div>
                    </div>
                  );
                })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {displayMode === 'lifecycle' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            {EPISODE_LIFECYCLE_STAGES.map((stageMeta) => {
              const stagePlans = plansByStage[stageMeta.key];
              const nextStage = getNextLifecycleStage(stageMeta.key);
              return (
                <div
                  key={stageMeta.key}
                  className="rounded-2xl border border-zinc-800 bg-zinc-900/50 flex flex-col min-h-[380px]"
                >
                  <div className="p-3 border-b border-zinc-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${stageMeta.dotCls}`} />
                      <span className="text-xs font-bold text-zinc-100 truncate">
                        {stageMeta.label}
                      </span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-zinc-300 font-semibold">
                      {stagePlans.length}
                    </span>
                  </div>
                  <div className="px-3 py-1.5 text-[10px] text-zinc-500 border-b border-zinc-800/60">
                    {stageMeta.shortDesc}
                  </div>

                  <div className="p-2.5 space-y-2.5 flex-1 overflow-y-auto">
                    {stagePlans.length === 0 ? (
                      <div className="py-8 text-center text-[11px] text-zinc-600">
                        暂无处于「{stageMeta.label}」的节目
                      </div>
                    ) : (
                      stagePlans.map((pl) => {
                        const rec = parseToDateKey(
                          pl.plannedRecordDate || pl.lifecycleDates?.recording
                        );
                        const pub = parseToDateKey(
                          pl.plannedPublishDate || pl.lifecycleDates?.published
                        );
                        const { guests } = renderPlanNames(pl);
                        return (
                          <div
                            key={pl.id}
                            className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 hover:border-zinc-700 space-y-2"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenPlan(pl.id)}
                              className="text-xs font-semibold text-zinc-100 hover:text-indigo-300 text-left leading-snug line-clamp-2 cursor-pointer"
                            >
                              {pl.selectedTopicTitle || pl.title || '未命名规划'}
                            </button>

                            {guests.length > 0 && (
                              <div className="text-[10px] text-zinc-400 truncate">
                                嘉宾：{guests.join('、')}
                              </div>
                            )}

                            <div className="space-y-0.5 text-[10px] text-zinc-500">
                              {rec && (
                                <div className="flex items-center gap-1 text-rose-300/80">
                                  <Mic className="w-2.5 h-2.5" />
                                  <span>录：{rec}</span>
                                </div>
                              )}
                              {pub && (
                                <div className="flex items-center gap-1 text-amber-300/90">
                                  <CalendarIcon className="w-2.5 h-2.5" />
                                  <span>发：{pub}</span>
                                </div>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-zinc-800/80">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onOpenPlan(pl.id)}
                                  className="text-[10px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                                >
                                  详情
                                </button>
                                {onOpenLifecycleTarget &&
                                  (stageMeta.key === 'transcript' ||
                                    stageMeta.key === 'editing' ||
                                    stageMeta.key === 'review') &&
                                  getLifecycleStageDependency(pl, stageMeta.key).satisfied && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenLifecycleTarget(stageMeta.key, pl)
                                      }
                                      className="text-[10px] text-emerald-300 hover:text-emerald-200 hover:underline cursor-pointer"
                                    >
                                      {stageMeta.key === 'transcript'
                                        ? '文稿页'
                                        : stageMeta.key === 'editing'
                                        ? '剪辑文件'
                                        : 'Shownotes'}
                                    </button>
                                  )}
                              </div>
                              {nextStage && (() => {
                                const nextDep = getLifecycleStageDependency(pl, nextStage);
                                return (
                                  <button
                                    type="button"
                                    disabled={!nextDep.satisfied}
                                    onClick={() => handleSetStage(pl.id, nextStage)}
                                    title={nextDep.satisfied ? `推进到${LIFECYCLE_STAGE_MAP[nextStage].label}` : nextDep.reason}
                                    className={`px-2 py-0.5 rounded border text-[10px] font-medium flex items-center gap-0.5 ${
                                      nextDep.satisfied
                                        ? 'bg-indigo-500/15 hover:bg-indigo-500/25 border-indigo-500/35 text-indigo-200 cursor-pointer'
                                        : 'bg-zinc-800/60 border-zinc-700/60 text-zinc-500 cursor-not-allowed'
                                    }`}
                                  >
                                    <span>推进到{LIFECYCLE_STAGE_MAP[nextStage].label}</span>
                                    <ArrowRight className="w-2.5 h-2.5" />
                                  </button>
                                );
                              })()}
                              {!nextStage && (
                                <span className="text-[10px] text-emerald-400 flex items-center gap-0.5">
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>已完成</span>
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {pastEpisodes.length > 0 && (
            <div className="p-3.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>
                  RSS 已有已发布节目共 <strong>{pastEpisodes.length}</strong> 期，可在日历视图中按发布日期回溯查看。
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDisplayMode('month')}
                className="px-3 py-1 rounded-lg bg-emerald-600/80 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
              >
                切换到日历视图查看
              </button>
            </div>
          )}
        </div>
      )}

      {dragState?.active &&
        createPortal(
          <div
            style={{
              left: dragState.currentX + 12,
              top: dragState.currentY + 12,
            }}
            className="fixed z-[9999] pointer-events-none px-2.5 py-1 rounded-lg border border-emerald-400/70 bg-zinc-900/95 shadow-2xl text-[11px] text-emerald-100 flex items-center gap-1.5 max-w-[220px]"
          >
            <span className="font-bold text-emerald-300 shrink-0">{dragState.badge}</span>
            <span className="truncate">{dragState.title}</span>
          </div>,
          document.body
        )}
    </div>
  );
};
