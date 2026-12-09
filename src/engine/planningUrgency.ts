import {
  EpisodeLifecycleStage,
  EpisodePlan,
  ShowProfile,
} from '../types/planningAndPublish';
import { PodcastProjectState } from '../types/podcast';
import {
  LIFECYCLE_STAGE_MAP,
  formatLocalDateKey,
  getLifecycleStageDependency,
  normalizePlanToLifecycleStage,
  parseToDateKey,
} from './planningCalendar';
import { getPlanFormattedTitle, resolveOperationForWorkspaceLayout } from './planningStore';
import { getShownotesStepProgress } from './shownotesGenerator';

export type PlanUrgencyLevel = 'critical' | 'high' | 'medium' | 'normal' | 'done';

export type PlanUrgencyBottleneck =
  | 'missing_outline'
  | 'polish_outline'
  | 'recording_due'
  | 'transcript_reserve_editing'
  | 'editing_due'
  | 'shownotes_due'
  | 'publish_due'
  | 'unscheduled'
  | 'reserved'
  | 'completed';

export interface PlanUrgencyAssessment {
  level: PlanUrgencyLevel;
  bottleneck: PlanUrgencyBottleneck;
  /** 当前单集最应立即推进的流程阶段 */
  stage: EpisodeLifecycleStage;
  /** 排期优先级梯队：0=有排期未完成，1=无排期未完成，2=已定时预订，3=已发布 */
  tier: 0 | 1 | 2 | 3;
  /** 综合排序分（越小越紧急、越靠前） */
  sortScore: number;
  /** 距目标节点的自然天数（可能为负） */
  daysToTarget: number | null;
  /** 扣除本阶段及后续必需前置耗时后的有效缓冲天数 */
  effectiveSlackDays: number | null;
  /** 建议前置准备天数 */
  requiredLeadDays: number;
  /** 卡片上展示的精简紧急度标签（仅在需要提醒时返回） */
  badgeLabel?: string;
  /** 悬停提示文案 */
  reason: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function diffDaysFromDate(rawDate?: string | null, now: Date = new Date()): number | null {
  const dateKey = parseToDateKey(rawDate ?? undefined);
  if (!dateKey) return null;
  const todayKey = formatLocalDateKey(now);
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const [py, pm, pd] = dateKey.split('-').map(Number);
  if (!ty || !tm || !td || !py || !pm || !pd) return null;
  const tMs = Date.UTC(ty, tm - 1, td);
  const pMs = Date.UTC(py, pm - 1, pd);
  return Math.round((pMs - tMs) / MS_PER_DAY);
}

function formatRemainingText(days: number): string {
  if (days < 0) return `已超期 ${Math.abs(days)} 天`;
  if (days === 0) return '就在今天';
  return `仅剩 ${days} 天`;
}

/**
 * 评估单张节目策划单的紧急程度。
 * 综合考虑：
 * 1. 距下阶段预订时间（录制日 / 剪辑日 / 发布日）的距离；
 * 2. 各工序耗时差异（剪辑最耗时需提前 3 天；对稿需预留剪辑+Shownotes共 5 天；提纲提前 2 天；Shownotes 较快提前 1 天）；
 * 3. 当前实际完成度（是否有提纲、录音文件、剪辑进度、Shownotes 确认步数）。
 */
export function assessPlanUrgency(
  plan: EpisodePlan,
  linkedProj?: PodcastProjectState | null,
  now: Date = new Date()
): PlanUrgencyAssessment {
  const statusStage = normalizePlanToLifecycleStage(plan.status);

  const hasQuestions = (plan.questions || []).length > 0;
  const hasMapNodes = (plan.interviewMap?.tracks || []).some((t) => (t.nodes || []).length > 0);
  const hasOutline = hasQuestions || hasMapNodes;

  const recFilesCount = (plan.linkedRecordingFiles || []).filter(Boolean).length;
  const hasRecordingEvidence =
    recFilesCount > 0 ||
    Boolean(plan.linkedRecordingDir?.trim()) ||
    (linkedProj
      ? (linkedProj.tracks?.length || 0) > 0
      : Boolean(plan.linkedProjectPath?.trim()));

  const projBlocks = linkedProj?.blocks || [];
  let totalTokens = 0;
  let deletedTokens = 0;
  for (const b of projBlocks) {
    for (const tok of b.tokens || []) {
      if (tok.type === 'word') totalTokens++;
      if (tok.deleted || tok.cutByWaveform) deletedTokens++;
    }
  }
  const hasTranscriptEvidence = totalTokens > 0;

  let editingPercent = 0;
  if (linkedProj) {
    let maxEndMs = 0;
    for (const t of linkedProj.tracks || []) {
      if (typeof t.durationMs === 'number' && t.durationMs > maxEndMs) {
        maxEndMs = t.durationMs;
      }
    }
    if (maxEndMs === 0 && projBlocks.length > 0) {
      const lastBlock = projBlocks[projBlocks.length - 1];
      const lastTok = lastBlock?.tokens?.[lastBlock.tokens.length - 1];
      if (lastTok?.sourceEndMs) maxEndMs = lastTok.sourceEndMs;
    }
    const totalDurationSec = maxEndMs / 1000;
    const playheadSec = Math.max(
      linkedProj.previewMaxReachedSec || 0,
      linkedProj.savedPlayheadSec || 0
    );
    if (totalDurationSec > 0 && playheadSec > 1) {
      editingPercent = Math.min(100, Math.round((playheadSec / totalDurationSec) * 100));
    } else {
      let score = 0;
      if ((linkedProj.tracks?.length || 0) > 0) score += 20;
      if (totalTokens > 0) score += 20;
      if (deletedTokens > 0) score += 30;
      if (
        linkedProj.loudnessAligned ||
        (linkedProj.bgmClips?.length || 0) > 0 ||
        (linkedProj.highlights?.length || 0) > 0
      ) {
        score += 30;
      }
      editingPercent = Math.min(100, score);
    }
  } else if (statusStage === 'editing') {
    editingPercent = 15;
  } else if (statusStage === 'review' || statusStage === 'published') {
    editingPercent = 100;
  }

  const shownotesProgress = getShownotesStepProgress(linkedProj?.shownotes);
  const hasEditedAudioFile = Boolean(
    linkedProj?.publishConfig?.episodeMeta?.audioFilePath?.trim() ||
      linkedProj?.mergedAudioPath?.trim()
  );
  const hasReviewEvidence = Boolean(hasEditedAudioFile || shownotesProgress.done > 0);

  const publishHistory = linkedProj?.publishConfig?.publishHistory || [];
  const latestSuccessPublish = publishHistory.find((h) => h.status === 'success');
  const isReservedPublish =
    latestSuccessPublish?.mode === 'schedule' ||
    (linkedProj?.publishConfig?.episodeMeta?.publishMode === 'schedule' &&
      Boolean(linkedProj?.publishConfig?.episodeMeta?.scheduledAt?.trim()) &&
      Boolean(latestSuccessPublish));
  const isPublishedSuccess = latestSuccessPublish?.mode === 'publish';

  const stageOrder: EpisodeLifecycleStage[] = [
    'outline',
    'recording',
    'transcript',
    'editing',
    'review',
    'published',
  ];
  let furthestIdx = stageOrder.indexOf(statusStage);
  if (hasRecordingEvidence) furthestIdx = Math.max(furthestIdx, 1);
  if (hasTranscriptEvidence) furthestIdx = Math.max(furthestIdx, 2);
  if (editingPercent > 0) furthestIdx = Math.max(furthestIdx, 3);
  if (hasReviewEvidence) furthestIdx = Math.max(furthestIdx, 4);
  if (isReservedPublish || isPublishedSuccess) furthestIdx = 5;

  const furthestStage = stageOrder[Math.max(0, furthestIdx)];

  const recordDateRaw = plan.plannedRecordDate || plan.lifecycleDates?.recording;
  const publishDateRaw = plan.plannedPublishDate || plan.lifecycleDates?.published;
  const recDiff = diffDaysFromDate(recordDateRaw, now);
  const pubDiff = diffDaysFromDate(publishDateRaw, now);

  // 1. 已发布完成
  if ((statusStage === 'published' && !isReservedPublish && !isPublishedSuccess && pubDiff === null) || isPublishedSuccess) {
    return {
      level: 'done',
      bottleneck: 'completed',
      stage: 'published',
      tier: 3,
      sortScore: 300000,
      daysToTarget: pubDiff,
      effectiveSlackDays: null,
      requiredLeadDays: 0,
      reason: '已完成发布',
    };
  }

  // 2. 已定时预订发布
  if (isReservedPublish) {
    const days = pubDiff ?? 999;
    return {
      level: 'done',
      bottleneck: 'reserved',
      stage: 'published',
      tier: 2,
      sortScore: 200000 + days * 100,
      daysToTarget: pubDiff,
      effectiveSlackDays: pubDiff,
      requiredLeadDays: 0,
      reason: pubDiff !== null ? `已定时预订发布（${formatRemainingText(pubDiff)}）` : '已定时预订发布',
    };
  }

  // 3. 确定当前最紧迫的工序卡点、目标天数与前置缓冲
  let bottleneck: PlanUrgencyBottleneck = 'unscheduled';
  let actionStage: EpisodeLifecycleStage = furthestStage;
  let daysToTarget: number | null = null;
  let requiredLeadDays = 1;
  let severityPenalty = 0; // 0 ~ 0.6，越大越优先
  let targetDesc = '下阶段';

  if (furthestStage === 'outline') {
    actionStage = 'outline';
    daysToTarget = recDiff ?? pubDiff;
    requiredLeadDays = 2; // 提纲建议提前 2 天打磨
    targetDesc = recDiff !== null ? '录制' : '发布';
    if (!hasOutline) {
      bottleneck = 'missing_outline';
      severityPenalty = 0.45;
    } else {
      bottleneck = 'polish_outline';
      severityPenalty = 0.15;
    }
  } else if (furthestStage === 'recording') {
    if (!hasRecordingEvidence) {
      actionStage = 'recording';
      bottleneck = 'recording_due';
      daysToTarget = recDiff ?? pubDiff;
      requiredLeadDays = 0.5;
      targetDesc = recDiff !== null ? '录制' : '发布';
      severityPenalty = 0.35;
    } else {
      // 已录完但尚未进入对稿/剪辑，需按剪辑+Shownotes预留时间评估
      const canEnterTranscript =
        getLifecycleStageDependency(plan, 'transcript').satisfied ||
        (linkedProj?.tracks?.length || 0) > 0;
      actionStage = canEnterTranscript ? 'transcript' : 'recording';
      const editPlanDiff = diffDaysFromDate(plan.lifecycleDates?.editing, now);
      if (editPlanDiff !== null) {
        daysToTarget = editPlanDiff;
        requiredLeadDays = 1;
        targetDesc = '计划剪辑';
      } else {
        daysToTarget = pubDiff ?? recDiff;
        requiredLeadDays = pubDiff !== null ? 5 : 1;
        targetDesc = pubDiff !== null ? '发布' : '下阶段';
      }
      bottleneck = 'transcript_reserve_editing';
      severityPenalty = 0.3;
    }
  } else if (furthestStage === 'transcript') {
    actionStage = 'transcript';
    const editPlanDiff = diffDaysFromDate(plan.lifecycleDates?.editing, now);
    if (editPlanDiff !== null) {
      daysToTarget = editPlanDiff;
      requiredLeadDays = 1; // 距计划剪辑日前 1 天收尾对稿
      targetDesc = '计划剪辑';
    } else {
      daysToTarget = pubDiff;
      requiredLeadDays = 5; // 对稿 1 天 + 剪辑 3 天 + Shownotes 1 天
      targetDesc = '发布';
    }
    bottleneck = 'transcript_reserve_editing';
    severityPenalty = 0.3;
  } else if (furthestStage === 'editing') {
    actionStage = 'editing';
    const reviewPlanDiff = diffDaysFromDate(plan.lifecycleDates?.review, now);
    daysToTarget = reviewPlanDiff ?? pubDiff;
    requiredLeadDays = 3; // 剪辑最耗时，需提前 3 天开始
    targetDesc = reviewPlanDiff !== null ? 'Shownotes节点' : '发布';
    bottleneck = 'editing_due';
    severityPenalty = ((100 - editingPercent) / 100) * 0.45;
  } else if (furthestStage === 'review') {
    if (!hasEditedAudioFile && editingPercent < 80 && linkedProj) {
      actionStage = 'editing';
      daysToTarget = pubDiff;
      requiredLeadDays = 3;
      targetDesc = '发布';
      bottleneck = 'editing_due';
      severityPenalty = ((100 - editingPercent) / 100) * 0.45;
    } else if (shownotesProgress.done < shownotesProgress.total) {
      actionStage = 'review';
      daysToTarget = pubDiff;
      requiredLeadDays = 1; // Shownotes 确认较快，提前 1 天即可
      targetDesc = '发布';
      bottleneck = 'shownotes_due';
      const missingRatio =
        (shownotesProgress.total - shownotesProgress.done) /
        Math.max(1, shownotesProgress.total);
      severityPenalty = missingRatio * 0.25;
    } else {
      actionStage = 'published';
      daysToTarget = pubDiff;
      requiredLeadDays = 0.5;
      targetDesc = '发布';
      bottleneck = 'publish_due';
      severityPenalty = 0.1;
    }
  } else {
    // furthestStage === 'published' 且尚未成功发布/预订
    actionStage = 'published';
    daysToTarget = pubDiff;
    requiredLeadDays = 0.5;
    targetDesc = '发布';
    bottleneck = 'publish_due';
    severityPenalty = 0.2;
  }

  // 4. 暂无排期日期
  if (daysToTarget === null) {
    return {
      level: 'normal',
      bottleneck: 'unscheduled',
      stage: actionStage,
      tier: 1,
      sortScore: 100000 - furthestIdx * 10 - severityPenalty * 10,
      daysToTarget: null,
      effectiveSlackDays: null,
      requiredLeadDays,
      reason: '暂未设置录制或发布排期日期',
    };
  }

  const effectiveSlackDays = daysToTarget - requiredLeadDays;
  const sortScore = effectiveSlackDays * 100 - severityPenalty * 100;

  let level: PlanUrgencyLevel = 'normal';
  if (effectiveSlackDays < 0) {
    level = 'critical';
  } else if (effectiveSlackDays <= 1) {
    level = 'high';
  } else if (effectiveSlackDays <= 2.5) {
    level = 'medium';
  }

  let badgeLabel: string | undefined;
  let reason = '';
  const remainStr = formatRemainingText(daysToTarget);

  switch (bottleneck) {
    case 'missing_outline':
      reason = `距${targetDesc}${remainStr}，尚无访谈提纲`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 缺提纲';
      break;
    case 'polish_outline':
      reason = `距${targetDesc}${remainStr}，建议尽快打磨提纲`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 完善提纲';
      break;
    case 'recording_due':
      reason = `距${targetDesc}${remainStr}，待录制或关联录音`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 待录制';
      break;
    case 'transcript_reserve_editing':
      reason =
        targetDesc === '发布'
          ? `距发布${remainStr}，尚在对稿阶段，需尽快收尾并预留剪辑时间`
          : `距${targetDesc}${remainStr}，需收尾对稿`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 预留剪辑';
      break;
    case 'editing_due':
      reason = `距${targetDesc}${remainStr}，剪辑耗时较长（当前 ${editingPercent}%），需抓紧推进`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 待剪辑';
      break;
    case 'shownotes_due':
      reason = `距${targetDesc}${remainStr}，Shownotes 已确认 ${shownotesProgress.done}/${shownotesProgress.total} 步`;
      if (level === 'critical' || level === 'high') badgeLabel = '补 Shownotes';
      break;
    case 'publish_due':
      reason = `距${targetDesc}${remainStr}，待确认发布或定时`;
      if (level === 'critical' || level === 'high') badgeLabel = '急 · 待发布';
      break;
    default:
      reason = `距${targetDesc}${remainStr}`;
      break;
  }

  return {
    level,
    bottleneck,
    stage: actionStage,
    tier: 0,
    sortScore,
    daysToTarget,
    effectiveSlackDays,
    requiredLeadDays,
    badgeLabel,
    reason,
  };
}

/**
 * 按紧急程度比较两张策划单（返回值 < 0 表示 a 更紧急，应排在前面）。
 */
export function comparePlansByUrgency(
  a: EpisodePlan,
  b: EpisodePlan,
  getLinkedProj?: (plan: EpisodePlan) => PodcastProjectState | null | undefined,
  now: Date = new Date()
): number {
  const ua = assessPlanUrgency(a, getLinkedProj ? getLinkedProj(a) : null, now);
  const ub = assessPlanUrgency(b, getLinkedProj ? getLinkedProj(b) : null, now);

  if (ua.tier !== ub.tier) return ua.tier - ub.tier;
  if (Math.abs(ua.sortScore - ub.sortScore) > 0.001) return ua.sortScore - ub.sortScore;

  const da = ua.daysToTarget ?? Number.MAX_SAFE_INTEGER;
  const db = ub.daysToTarget ?? Number.MAX_SAFE_INTEGER;
  if (da !== db) return da - db;

  return (b.createdAt || '').localeCompare(a.createdAt || '');
}

export interface ShowRecentTask {
  show: ShowProfile;
  plan: EpisodePlan;
  episodeTitle: string;
  stage: EpisodeLifecycleStage;
  stageLabel: string;
  actionLabel: string;
  operatedAt: string;
  operatedAtMs: number;
}

export type ShowNearestTask = ShowRecentTask;

function parseValidIsoMs(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function getFallbackActionLabelForStage(stage: EpisodeLifecycleStage): string {
  switch (stage) {
    case 'outline':
      return '编辑大纲';
    case 'recording':
      return '录制准备';
    case 'transcript':
      return '对稿整理';
    case 'editing':
      return '剪辑处理';
    case 'review':
      return '编辑 Shownotes';
    case 'published':
      return '发布单集';
  }
}

/**
 * 解析某档节目最近一次有实际操作（如保存剪辑、保存大纲、保存对稿、保存录制、确认 Shownotes、发布等）的任务。
 * 优先级：plan.lastOperation.at 与 linkedProj.lastSavedAt 中的最新时间；均缺失时回退至 updatedAt / createdAt。
 */
export function resolveShowRecentTask(
  show: ShowProfile,
  plans: EpisodePlan[],
  getLinkedProj?: (plan: EpisodePlan) => PodcastProjectState | null | undefined,
  now: Date = new Date()
): ShowRecentTask | null {
  if (!plans || plans.length === 0) {
    return null;
  }

  const candidates = plans.map((plan) => {
    const linkedProj = getLinkedProj ? getLinkedProj(plan) : null;
    const explicitMs = parseValidIsoMs(plan.lastOperation?.at);
    const projSavedMs = parseValidIsoMs(linkedProj?.lastSavedAt);

    let stage: EpisodeLifecycleStage;
    let actionLabel: string;
    let operatedAt: string;
    let operatedAtMs: number;

    if (explicitMs !== null || projSavedMs !== null) {
      if (
        projSavedMs !== null &&
        (explicitMs === null || projSavedMs >= explicitMs)
      ) {
        const urgencyStage = assessPlanUrgency(plan, linkedProj, now).stage;
        const resolved = resolveOperationForWorkspaceLayout(
          linkedProj?.workspaceLayout,
          urgencyStage
        );
        stage = resolved.stage;
        actionLabel = resolved.label;
        operatedAt = linkedProj!.lastSavedAt!;
        operatedAtMs = projSavedMs;
      } else {
        stage = plan.lastOperation!.stage;
        actionLabel = plan.lastOperation!.label;
        operatedAt = plan.lastOperation!.at;
        operatedAtMs = explicitMs!;
      }
    } else {
      const urgency = assessPlanUrgency(plan, linkedProj, now);
      stage = urgency.stage;
      actionLabel = getFallbackActionLabelForStage(stage);
      const fallbackRaw = plan.updatedAt || plan.createdAt || '';
      const fallbackMs = parseValidIsoMs(fallbackRaw);
      operatedAt = fallbackRaw;
      operatedAtMs = fallbackMs ?? 0;
    }

    return {
      plan,
      stage,
      actionLabel,
      operatedAt,
      operatedAtMs,
    };
  });

  candidates.sort((a, b) => {
    if (b.operatedAtMs !== a.operatedAtMs) {
      return b.operatedAtMs - a.operatedAtMs;
    }
    return (b.plan.updatedAt || b.plan.createdAt || '').localeCompare(
      a.plan.updatedAt || a.plan.createdAt || ''
    );
  });

  const best = candidates[0];
  return {
    show,
    plan: best.plan,
    episodeTitle: getPlanFormattedTitle(
      best.plan,
      show,
      best.plan.selectedTopicTitle || best.plan.title || '未命名规划'
    ),
    stage: best.stage,
    stageLabel: LIFECYCLE_STAGE_MAP[best.stage].label,
    actionLabel: best.actionLabel,
    operatedAt: best.operatedAt,
    operatedAtMs: best.operatedAtMs,
  };
}

export const resolveShowNearestTask = resolveShowRecentTask;
