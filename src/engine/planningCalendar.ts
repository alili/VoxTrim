import {
  EpisodeLifecycleStage,
  EpisodePlan,
  EpisodePlanStatus,
  RssEpisodeItem,
} from '../types/planningAndPublish';

export interface LifecycleStageMeta {
  key: EpisodeLifecycleStage;
  label: string;
  shortDesc: string;
  badgeCls: string;
  dotCls: string;
  ringCls: string;
}

export const EPISODE_LIFECYCLE_STAGES: LifecycleStageMeta[] = [
  {
    key: 'outline',
    label: '大纲',
    shortDesc: '选题策划、访谈提纲与嘉宾沟通',
    badgeCls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
    dotCls: 'bg-indigo-400',
    ringCls: 'border-indigo-500/50 bg-indigo-500/10 text-indigo-200',
  },
  {
    key: 'recording',
    label: '录制',
    shortDesc: '排期录制、多轨采集与现场标记',
    badgeCls: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
    dotCls: 'bg-rose-400',
    ringCls: 'border-rose-500/50 bg-rose-500/10 text-rose-200',
  },
  {
    key: 'transcript',
    label: '对稿',
    shortDesc: '语音转录、说话人校对与内容梳理',
    badgeCls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
    dotCls: 'bg-cyan-400',
    ringCls: 'border-cyan-500/50 bg-cyan-500/10 text-cyan-200',
  },
  {
    key: 'editing',
    label: '剪辑',
    shortDesc: '音频精剪、去气口、BGM 与响度平衡',
    badgeCls: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
    dotCls: 'bg-orange-400',
    ringCls: 'border-orange-500/50 bg-orange-500/10 text-orange-200',
  },
  {
    key: 'review',
    label: 'Shownotes',
    shortDesc: '分步生成并逐项确认 Shownotes（标题、简介、嘉宾、时间轴、参考资料）',
    badgeCls: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
    dotCls: 'bg-purple-400',
    ringCls: 'border-purple-500/50 bg-purple-500/10 text-purple-200',
  },
  {
    key: 'published',
    label: '发布',
    shortDesc: '正式上线或定时发布完成',
    badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
    dotCls: 'bg-amber-400',
    ringCls: 'border-amber-500/50 bg-amber-500/10 text-amber-200',
  },
];

export const LIFECYCLE_STAGE_MAP: Record<EpisodeLifecycleStage, LifecycleStageMeta> =
  EPISODE_LIFECYCLE_STAGES.reduce(
    (acc, item) => {
      acc[item.key] = item;
      return acc;
    },
    {} as Record<EpisodeLifecycleStage, LifecycleStageMeta>
  );

export const ALL_PLAN_STATUS_LABELS: Record<EpisodePlanStatus, string> = {
  draft: '构思草稿',
  outlined: '大纲已定',
  guest_shared: '已发嘉宾',
  ready_to_record: '待录制',
  recorded: '已录制',
  outline: '大纲',
  recording: '录制',
  transcript: '对稿',
  editing: '剪辑',
  review: 'Shownotes',
  published: '发布',
};

export function normalizePlanToLifecycleStage(
  status?: EpisodePlanStatus
): EpisodeLifecycleStage {
  switch (status) {
    case 'outline':
    case 'draft':
    case 'outlined':
    case 'guest_shared':
      return 'outline';
    case 'recording':
    case 'ready_to_record':
    case 'recorded':
      return 'recording';
    case 'transcript':
      return 'transcript';
    case 'editing':
      return 'editing';
    case 'review':
      return 'review';
    case 'published':
      return 'published';
    default:
      return 'outline';
  }
}

export function getLifecycleStageIndex(stage: EpisodeLifecycleStage): number {
  return EPISODE_LIFECYCLE_STAGES.findIndex((s) => s.key === stage);
}

export function getNextLifecycleStage(
  stage: EpisodeLifecycleStage
): EpisodeLifecycleStage | null {
  const idx = getLifecycleStageIndex(stage);
  if (idx < 0 || idx >= EPISODE_LIFECYCLE_STAGES.length - 1) return null;
  return EPISODE_LIFECYCLE_STAGES[idx + 1].key;
}

export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 格式化排期日期展示：今天与未来日期显示相对日期（今天/明天/后天/N天后/N周后/N个月后），
 * 过去日期显示 MM-DD。
 */
export function formatRelativeScheduleDate(
  rawDate: string,
  todayKey: string = formatLocalDateKey(new Date())
): string {
  const dateKey = parseToDateKey(rawDate);
  if (!dateKey) return '';
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const [dy, dm, dd] = dateKey.split('-').map(Number);
  if (!ty || !tm || !td || !dy || !dm || !dd) return dateKey.slice(5);

  const todayMs = Date.UTC(ty, tm - 1, td);
  const targetMs = Date.UTC(dy, dm - 1, dd);
  const diffDays = Math.round((targetMs - todayMs) / 86400000);

  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '明天';
  if (diffDays === 2) return '后天';
  if (diffDays >= 3 && diffDays <= 13) return `${diffDays}天后`;
  if (diffDays >= 14 && diffDays <= 59) return `${Math.floor(diffDays / 7)}周后`;
  if (diffDays >= 60) return `${Math.floor(diffDays / 30)}个月后`;
  return dateKey.slice(5);
}

/**
 * 将日期字符串解析为 YYYY-MM-DD。
 * 若本身以 YYYY-MM-DD 开头（且无时间或为标准日期输入），直接提取以避免时区偏移。
 */
export function parseToDateKey(raw?: string): string {
  if (!raw || !raw.trim()) return '';
  const trimmed = raw.trim();
  const dateWithOptionalTime = trimmed.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::\d{2})?)?$/
  );
  if (dateWithOptionalTime) {
    const [, y, m, d] = dateWithOptionalTime;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const isoDateOnly = trimmed.match(/^(\d{4}-\d{2}-\d{2})T00:00:00/);
  if (isoDateOnly) {
    return isoDateOnly[1];
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return formatLocalDateKey(parsed);
  }
  const fallbackMatch = trimmed.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (fallbackMatch) {
    const [, y, m, d] = fallbackMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return '';
}

/**
 * 从日期时间字符串中提取 HH:mm（若有有效时间部分，忽略 00:00:00 纯日期占位）。
 */
export function parseToTimePart(raw?: string): string {
  if (!raw || !raw.trim()) return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T00:00:00/.test(trimmed)) return '';
  const m = trimmed.match(/^\d{4}-\d{1,2}-\d{1,2}[T\s](\d{1,2}):(\d{2})/);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function combineDateAndTime(dateKey: string, timePart?: string): string {
  const cleanDate = parseToDateKey(dateKey);
  if (!cleanDate) return '';
  const cleanTime = (timePart || '').trim();
  if (/^\d{2}:\d{2}$/.test(cleanTime)) {
    return `${cleanDate} ${cleanTime}`;
  }
  return cleanDate;
}

export function getPlanStageRawDate(
  plan: EpisodePlan,
  stage: EpisodeLifecycleStage
): string {
  if (stage === 'recording') {
    return plan.plannedRecordDate || plan.lifecycleDates?.recording || '';
  }
  if (stage === 'published') {
    return plan.plannedPublishDate || plan.lifecycleDates?.published || '';
  }
  return plan.lifecycleDates?.[stage] || '';
}

export function updatePlanStageDateTime(
  plan: EpisodePlan,
  stage: EpisodeLifecycleStage,
  dateKey: string,
  timePart?: string
): EpisodePlan {
  const existingRaw = getPlanStageRawDate(plan, stage);
  const resolvedTime = timePart !== undefined ? timePart : parseToTimePart(existingRaw);
  const nextVal = dateKey ? combineDateAndTime(dateKey, resolvedTime) : '';
  return {
    ...plan,
    ...(stage === 'recording' ? { plannedRecordDate: nextVal } : {}),
    ...(stage === 'published' ? { plannedPublishDate: nextVal } : {}),
    lifecycleDates: {
      ...(plan.lifecycleDates || {}),
      [stage]: nextVal,
    },
  };
}

export interface CalendarGridCell {
  dateKey: string;
  year: number;
  month: number; // 0-indexed
  day: number;
  isCurrentMonth: boolean;
  isToday: boolean;
}

/**
 * 生成月历 42 天网格（周一为每周第一天）。
 */
export function getMonthGridDays(
  year: number,
  monthIndex0: number,
  todayKey = formatLocalDateKey(new Date())
): CalendarGridCell[] {
  const firstDayOfMonth = new Date(year, monthIndex0, 1);
  // JS getDay(): 0=Sun, 1=Mon... 转为周一=0 .. 周日=6
  const startOffset = (firstDayOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);

  const cells: CalendarGridCell[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i
    );
    const dateKey = formatLocalDateKey(cur);
    cells.push({
      dateKey,
      year: cur.getFullYear(),
      month: cur.getMonth(),
      day: cur.getDate(),
      isCurrentMonth: cur.getFullYear() === year && cur.getMonth() === monthIndex0,
      isToday: dateKey === todayKey,
    });
  }
  return cells;
}

export type CalendarEventKind =
  | 'published_episode'
  | 'planned_publish'
  | 'planned_record'
  | 'lifecycle_milestone';

export interface PlanningCalendarEvent {
  id: string;
  dateKey: string;
  timePart?: string;
  kind: CalendarEventKind;
  title: string;
  subtitle?: string;
  stage?: EpisodeLifecycleStage;
  rssEpisode?: RssEpisodeItem;
  plan?: EpisodePlan;
}

export function buildPlanningCalendarEvents(
  pastEpisodes: RssEpisodeItem[],
  plans: EpisodePlan[],
  options?: { includeMilestones?: boolean }
): PlanningCalendarEvent[] {
  const events: PlanningCalendarEvent[] = [];
  const includeMilestones = options?.includeMilestones ?? true;

  // 1. 已有节目（RSS 往期单集）
  for (const ep of pastEpisodes) {
    const dateKey = parseToDateKey(ep.pubDate);
    if (!dateKey) continue;
    events.push({
      id: `rss_${ep.id}_${dateKey}`,
      dateKey,
      kind: 'published_episode',
      title: ep.title,
      subtitle: ep.durationText ? `已发布 · ${ep.durationText}` : '已发布节目',
      stage: 'published',
      rssEpisode: ep,
    });
  }

  // 2. 预计发布节目与全生命周期节点（来自规划单）
  for (const plan of plans) {
    const stage = normalizePlanToLifecycleStage(plan.status);
    const displayTitle = plan.selectedTopicTitle || plan.title || '未命名规划';
    const publishRaw = plan.plannedPublishDate || plan.lifecycleDates?.published;
    const recordRaw = plan.plannedRecordDate || plan.lifecycleDates?.recording;
    const publishDateKey = parseToDateKey(publishRaw);
    const publishTimePart = parseToTimePart(publishRaw);
    const recordDateKey = parseToDateKey(recordRaw);
    const recordTimePart = parseToTimePart(recordRaw);

    if (publishDateKey) {
      events.push({
        id: `pub_${plan.id}_${publishDateKey}`,
        dateKey: publishDateKey,
        ...(publishTimePart ? { timePart: publishTimePart } : {}),
        kind: 'planned_publish',
        title: displayTitle,
        subtitle: `预计发布 · ${LIFECYCLE_STAGE_MAP[stage].label}`,
        stage: 'published',
        plan,
      });
    }

    if (recordDateKey) {
      events.push({
        id: `rec_${plan.id}_${recordDateKey}`,
        dateKey: recordDateKey,
        ...(recordTimePart ? { timePart: recordTimePart } : {}),
        kind: 'planned_record',
        title: displayTitle,
        subtitle: '拟定录制',
        stage: 'recording',
        plan,
      });
    }

    if (includeMilestones && plan.lifecycleDates) {
      const milestoneStages: EpisodeLifecycleStage[] = [
        'outline',
        'transcript',
        'editing',
        'review',
      ];
      for (const mStage of milestoneStages) {
        const mRaw = plan.lifecycleDates[mStage];
        const mDateKey = parseToDateKey(mRaw);
        if (!mDateKey) continue;
        const mTimePart = parseToTimePart(mRaw);
        events.push({
          id: `ms_${plan.id}_${mStage}_${mDateKey}`,
          dateKey: mDateKey,
          ...(mTimePart ? { timePart: mTimePart } : {}),
          kind: 'lifecycle_milestone',
          title: displayTitle,
          subtitle: `${LIFECYCLE_STAGE_MAP[mStage].label}节点`,
          stage: mStage,
          plan,
        });
      }
    }
  }

  // 同一天内按优先级排序：预计发布 -> 已发布节目 -> 拟定录制 -> 其他节点
  const kindOrder: Record<CalendarEventKind, number> = {
    planned_publish: 0,
    published_episode: 1,
    planned_record: 2,
    lifecycle_milestone: 3,
  };
  events.sort((a, b) => {
    if (a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey);
    return kindOrder[a.kind] - kindOrder[b.kind];
  });

  return events;
}

export function groupCalendarEventsByDate(
  events: PlanningCalendarEvent[]
): Record<string, PlanningCalendarEvent[]> {
  const map: Record<string, PlanningCalendarEvent[]> = {};
  for (const ev of events) {
    if (!map[ev.dateKey]) map[ev.dateKey] = [];
    map[ev.dateKey].push(ev);
  }
  return map;
}

export function getUnscheduledPlans(plans: EpisodePlan[]): EpisodePlan[] {
  return plans.filter((p) => {
    const pub = parseToDateKey(p.plannedPublishDate || p.lifecycleDates?.published);
    const rec = parseToDateKey(p.plannedRecordDate || p.lifecycleDates?.recording);
    return !pub && !rec;
  });
}

export interface LifecycleDependencyResult {
  satisfied: boolean;
  reason?: string;
}

/**
 * 判断规划单的录制阶段是否已关联至少一个有效录制文件。
 */
export function hasPlanRecordingFiles(plan: Pick<EpisodePlan, 'linkedRecordingFiles'>): boolean {
  return Boolean(plan.linkedRecordingFiles?.some((f) => Boolean(f && f.trim())));
}

/**
 * 全生命周期后续步骤对前序阶段的依赖校验：
 * - 大纲 (outline)、录制 (recording)：不依赖录制产物，可随时进入
 * - 对稿 (transcript)、剪辑 (editing)、Shownotes (review)、发布 (published)：
 *   必须先存在录制阶段对应的录制文件（未关联录制文件时，不展示剪辑等后续操作按钮，也不可直接推进）
 */
export function getLifecycleStageDependency(
  plan: Pick<EpisodePlan, 'linkedRecordingDir' | 'linkedRecordingFiles' | 'linkedProjectPath'>,
  stage: EpisodeLifecycleStage
): LifecycleDependencyResult {
  if (stage === 'outline' || stage === 'recording') {
    return { satisfied: true };
  }
  const hasRecordingOrProject =
    hasPlanRecordingFiles(plan) || Boolean(plan.linkedProjectPath?.trim());
  if (!hasRecordingOrProject) {
    return {
      satisfied: false,
      reason: '需先完成录制或关联 .podcraft 工程文件',
    };
  }
  return { satisfied: true };
}

/**
 * 将规划单中的预计发布日期（plannedPublishDate / lifecycleDates.published）
 * 格式化为 datetime-local 控件所需的 `YYYY-MM-DDTHH:mm` 字符串（无时间部分时默认 07:00）。
 */
export function formatPlanPublishDateToLocalInput(
  plan?: Pick<EpisodePlan, 'plannedPublishDate' | 'lifecycleDates'> | null
): string {
  if (!plan) return '';
  const raw = (plan.plannedPublishDate || plan.lifecycleDates?.published || '').trim();
  const dateKey = parseToDateKey(raw);
  if (!dateKey) return '';
  const timePart = parseToTimePart(raw) || '07:00';
  return `${dateKey}T${timePart}`;
}

function parseLocalDateTimeMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateKey = parseToDateKey(trimmed);
  const timePart = parseToTimePart(trimmed);
  if (dateKey && timePart) {
    const dt = new Date(`${dateKey}T${timePart}:00`);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }
  if (/Z$|[+-]\d{2}:\d{2}$/.test(trimmed)) {
    const ts = Date.parse(trimmed);
    return Number.isNaN(ts) ? null : ts;
  }
  return null;
}

/**
 * 判断策划单是否已过发布时间：
 * 1. 若关联工程设置了精确预订发布时间（scheduledAt）或策划单发布时间带 HH:mm，当前时间超过该时刻即视为已过发布时间；
 * 2. 若仅设置了纯日期（YYYY-MM-DD）：当本地今天日期已严格晚于该日期，或今天日期等于该日期且状态为已发布，视为已过发布时间。
 */
export function isPlanPastPublishTime(
  plan: Pick<EpisodePlan, 'status' | 'plannedPublishDate' | 'lifecycleDates'>,
  linkedProj?: {
    publishConfig?: {
      episodeMeta?: { scheduledAt?: string };
      publishHistory?: Array<{ status?: string; mode?: string }>;
    };
  } | null,
  nowMs: number = Date.now()
): boolean {
  const scheduledRaw = linkedProj?.publishConfig?.episodeMeta?.scheduledAt?.trim() || '';
  if (scheduledRaw) {
    const scheduledMs = parseLocalDateTimeMs(scheduledRaw);
    if (scheduledMs !== null) {
      return nowMs > scheduledMs;
    }
  }

  const rawPub = (plan.plannedPublishDate || plan.lifecycleDates?.published || '').trim();
  if (!rawPub) return false;

  const exactPubMs = parseLocalDateTimeMs(rawPub);
  if (exactPubMs !== null) {
    return nowMs > exactPubMs;
  }

  const dateKey = parseToDateKey(rawPub);
  if (!dateKey) return false;
  const todayKey = formatLocalDateKey(new Date(nowMs));
  if (todayKey > dateKey) {
    return true;
  }
  const hasPublishedSuccess = Boolean(
    linkedProj?.publishConfig?.publishHistory?.some(
      (h) => h.status === 'success' && h.mode === 'publish'
    )
  );
  if (todayKey === dateKey && (plan.status === 'published' || hasPublishedSuccess)) {
    return true;
  }
  return false;
}

export interface StudioPlanLinkedProjectLike {
  publishConfig?: {
    episodeMeta?: { scheduledAt?: string };
    publishHistory?: Array<{ status?: string; mode?: string; publishedAt?: string }>;
  };
}

/**
 * 判断策划单是否属于「工作台产出的往期节目」（已完成发布或已过发布时间）：
 * 1. 已过发布时间（isPlanPastPublishTime）；
 * 2. 关联工程已有 mode='publish' 且 status='success' 的正式发布记录；
 * 3. 状态为 'published' 且不存在严格晚于当前时间的未来定时/预计发布时间。
 */
export function isStudioPastPlan(
  plan: Pick<EpisodePlan, 'status' | 'plannedPublishDate' | 'lifecycleDates'>,
  linkedProj?: StudioPlanLinkedProjectLike | null,
  nowMs: number = Date.now()
): boolean {
  if (isPlanPastPublishTime(plan, linkedProj, nowMs)) {
    return true;
  }
  const hasPublishedSuccess = Boolean(
    linkedProj?.publishConfig?.publishHistory?.some(
      (h) => h.status === 'success' && h.mode === 'publish'
    )
  );
  if (hasPublishedSuccess) {
    return true;
  }
  if (plan.status === 'published') {
    const scheduledRaw = linkedProj?.publishConfig?.episodeMeta?.scheduledAt?.trim() || '';
    if (scheduledRaw) {
      const scheduledMs = parseLocalDateTimeMs(scheduledRaw);
      if (scheduledMs !== null && scheduledMs > nowMs) {
        return false;
      }
      const scheduledKey = parseToDateKey(scheduledRaw);
      if (scheduledKey && scheduledKey > formatLocalDateKey(new Date(nowMs))) {
        return false;
      }
    }
    const rawPub = (plan.plannedPublishDate || plan.lifecycleDates?.published || '').trim();
    if (rawPub) {
      const exactPubMs = parseLocalDateTimeMs(rawPub);
      if (exactPubMs !== null && exactPubMs > nowMs) {
        return false;
      }
      const pubKey = parseToDateKey(rawPub);
      if (pubKey && pubKey > formatLocalDateKey(new Date(nowMs))) {
        return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * 提取工作台产出的往期节目发布日期键（YYYY-MM-DD），用于展示与倒序排序。
 */
export function getStudioPlanPublishDateKey(
  plan: Pick<
    EpisodePlan,
    'plannedPublishDate' | 'plannedRecordDate' | 'lifecycleDates' | 'createdAt' | 'updatedAt'
  >,
  linkedProj?: StudioPlanLinkedProjectLike | null
): string {
  const successRecord = linkedProj?.publishConfig?.publishHistory?.find(
    (h) => h.status === 'success'
  );
  const candidates = [
    successRecord?.publishedAt,
    linkedProj?.publishConfig?.episodeMeta?.scheduledAt,
    plan.plannedPublishDate,
    plan.lifecycleDates?.published,
    plan.plannedRecordDate,
    plan.lifecycleDates?.recording,
    plan.updatedAt,
    plan.createdAt,
  ];
  for (const raw of candidates) {
    const key = parseToDateKey(raw);
    if (key) return key;
  }
  return '';
}

/**
 * 将策划单拆分为进行中（activePlans）与工作台产出的往期节目（pastPlans，按发布日期倒序）。
 */
export function partitionStudioPlans(
  plans: EpisodePlan[],
  getLinkedProj?: (plan: EpisodePlan) => StudioPlanLinkedProjectLike | null | undefined,
  nowMs: number = Date.now()
): { activePlans: EpisodePlan[]; pastPlans: EpisodePlan[] } {
  const activePlans: EpisodePlan[] = [];
  const pastWithKey: Array<{ plan: EpisodePlan; dateKey: string }> = [];

  for (const pl of plans) {
    const linkedProj = getLinkedProj ? getLinkedProj(pl) : null;
    if (isStudioPastPlan(pl, linkedProj, nowMs)) {
      pastWithKey.push({
        plan: pl,
        dateKey: getStudioPlanPublishDateKey(pl, linkedProj),
      });
    } else {
      activePlans.push(pl);
    }
  }

  pastWithKey.sort((a, b) => {
    if (a.dateKey !== b.dateKey) {
      return b.dateKey.localeCompare(a.dateKey);
    }
    return (b.plan.updatedAt || b.plan.createdAt || '').localeCompare(
      a.plan.updatedAt || a.plan.createdAt || ''
    );
  });

  return {
    activePlans,
    pastPlans: pastWithKey.map((item) => item.plan),
  };
}

