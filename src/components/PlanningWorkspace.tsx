import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { requestConfirm } from './ConfirmDialog';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  BookOpen,
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  GripVertical,
  Hash,
  History,
  LayoutGrid,
  Link2,
  Lock,
  Map as MapIcon,
  Mic,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Rss,
  Search,
  Send,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { copyTextToClipboard, isTauriRuntime, scanRecordingFolder } from '../engine/tauriBridge';
import { PodcastProjectState } from '../types/podcast';
import {
  EpisodeLifecycleStage,
  EpisodePlan,
  EpisodePlanStatus,
  EpisodeTitleTemplateItem,
  InterviewMapBranchTone,
  InterviewMapData,
  PersonProfile,
  PersonRole,
  PlanMaterialItem,
  PlanMaterialType,
  PlanQuestionItem,
  PlanQuestionStage,
  PlanTopicSuggestion,
  PlanningStudioState,
  RssEpisodeItem,
} from '../types/planningAndPublish';
import {
  addPlanToState,
  addRssShowToState,
  addScratchShowToState,
  ALL_TITLE_TEMPLATE_FILTER_ID,
  buildGuestOutlineCloudSections,
  buildGuestOutlineHtml,
  buildLocalEpisodePlanAnalysis,
  buildLocalInterviewMap,
  countPlansByTitleTemplate,
  createEmptyEpisodePlan,
  createEmptyInterviewMapBranch,
  createEmptyInterviewMapNode,
  createEmptyInterviewMapTrack,
  createPersonProfile,
  deleteShowFromState,
  EPISODE_TITLE_TEMPLATE_PRESETS,
  filterPlansByTitleTemplate,
  formatEpisodeTitleWithTemplate,
  formatGuestOutlineMarkdown,
  formatGuestOutlinePlainText,
  getActiveShow,
  getPlanEffectiveTemplate,
  getPlanFormattedTitle,
  getPlanningStudioLatestTimestamp,
  getPlansForShow,
  getShowTitleTemplates,
  importPeopleFromTracks,
  inferNextEpisodeNumber,
  INTERVIEW_MAP_BRANCH_TONE_LABELS,
  INTERVIEW_MAP_TRACK_COLORS,
  loadPlanningStudioState,
  migratePlanningStudioState,
  NO_TITLE_TEMPLATE_ID,
  PERSON_ROLE_LABELS,
  QUESTION_STAGE_LABELS,
  reorderShowPlansInState,
  savePlanningStudioState,
  selectActiveShow,
  updateShowInState,
} from '../engine/planningStore';
import {
  peekPodcraftProjectFromPathOrUrl,
  runPythonSidecarAnalyzeEpisodePlan,
  runPythonSidecarFetchRss,
  runPythonSidecarFetchUrlMeta,
} from '../engine/tauriBridge';
import {
  fetchPlanningStudioFromCloud,
  getCloudBaseUrl,
  savePlanningStudioToCloud,
  setCloudBaseUrl,
  shareEpisodeOutlineToCloud,
  uploadImageToCloud,
} from '../engine/cloudSyncClient';
import { loadAccountSession } from '../engine/accountAuth';
import {
  CreateRssShowPayload,
  CreateScratchShowPayload,
  PlanningCreateShowModal,
} from './PlanningCreateShowModal';
import { PlanningShowSelector } from './PlanningShowSelector';
import { PlanningCalendarView } from './PlanningCalendarView';
import { EpisodeLifecycleCalendarPanel } from './EpisodeLifecycleCalendarPanel';
import { RecentProjectsSection } from './RecentProjectsSection';
import type { RecentProjectItem } from '../engine/recentProjects';
import {
  CustomDatePicker,
  CustomSelect,
  MultiSelectPersonOption,
  PersonMultiSelect,
} from './PlanningCustomControls';
import {
  ALL_PLAN_STATUS_LABELS,
  EPISODE_LIFECYCLE_STAGES,
  formatLocalDateKey,
  getLifecycleStageDependency,
  getStudioPlanPublishDateKey,
  hasPlanRecordingFiles,
  normalizePlanToLifecycleStage,
  parseToDateKey,
  partitionStudioPlans,
} from '../engine/planningCalendar';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  canUseModuleFeature,
} from '../engine/billingClient';
import { getShownotesStepProgress } from '../engine/shownotesGenerator';
import { assessPlanUrgency, comparePlansByUrgency } from '../engine/planningUrgency';

export type PlanningNavTab = 'plan' | 'calendar' | 'rss' | 'people';
type TopLevelView = 'workspace' | 'people';
type WorkspaceSubView = 'plan' | 'calendar' | 'rss' | 'projects';
type PlanDetailTab = 'topics' | 'questions' | 'map' | 'materials' | 'tips';

function toDateInputValue(raw?: string): string {
  if (!raw) return '';
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

interface PlanningWorkspaceProps {
  projectState: PodcastProjectState;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  initialTabRequest?: {
    tab: PlanningNavTab;
    seq: number;
    showId?: string;
    planId?: string;
    openCreateShow?: boolean;
  } | null;
  onSyncPlanToPublish: (payload: {
    plan: EpisodePlan;
    hosts: PersonProfile[];
    guests: PersonProfile[];
  }) => void;
  onOpenLifecycleTarget?: (payload: {
    stage: EpisodeLifecycleStage;
    plan: EpisodePlan;
    hosts: PersonProfile[];
    guests: PersonProfile[];
    bindProjectFile?: (filePath: string, title?: string) => void;
    forcePickProjectFile?: boolean;
    transcriptAction?: 'transcribe' | 'upload';
    transcriptFile?: File;
  }) => void | Promise<void>;
  recentProjects?: RecentProjectItem[];
  onOpenProjectFilePath?: (filePath: string) => void;
  onLoadPlanProjectInBackground?: (filePath: string) => Promise<void>;
  onRemoveRecentProject?: (filePath: string) => void;
  onClearRecentProjects?: () => void;
  onSavePlanToProject?: (payload: {
    plan: EpisodePlan;
    hosts: PersonProfile[];
    guests: PersonProfile[];
  }) => void | Promise<void>;
  onNotify: (msg: string) => void;
}

const PLAN_STATUS_LABELS: Record<EpisodePlanStatus, string> = ALL_PLAN_STATUS_LABELS;

const MATERIAL_TYPE_LABELS: Record<PlanMaterialType, string> = {
  article: '文章',
  podcast: '播客',
  book: '书籍',
  video: '视频',
  note: '调研笔记',
  link: '网页链接',
};

const STAGE_ORDER: PlanQuestionStage[] = ['warmup', 'core', 'counterpoint', 'closing'];

function diffDateKeyFromToday(rawDate?: string | null): number | null {
  const dateKey = parseToDateKey(rawDate ?? undefined);
  if (!dateKey) return null;
  const todayKey = formatLocalDateKey(new Date());
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const [py, pm, pd] = dateKey.split('-').map(Number);
  if (!ty || !tm || !td || !py || !pm || !pd) return null;
  const tMs = Date.UTC(ty, tm - 1, td);
  const pMs = Date.UTC(py, pm - 1, pd);
  return Math.round((pMs - tMs) / (24 * 60 * 60 * 1000));
}

function formatDayOrWeekCountdown(diff: number): string {
  if (diff >= 7 && diff % 7 === 0) {
    return `${diff / 7}周后`;
  }
  return `${diff}天后`;
}

function computePlanSidebarStageBadge(
  pl: EpisodePlan,
  linkedProj?: PodcastProjectState | null
): { label: string; className: string } {
  const statusStage = normalizePlanToLifecycleStage(pl.status);
  const recFilesCount = (pl.linkedRecordingFiles || []).filter(Boolean).length;
  const hasRecordingEvidence =
    recFilesCount > 0 ||
    Boolean(pl.linkedRecordingDir?.trim()) ||
    (linkedProj
      ? (linkedProj.tracks?.length || 0) > 0
      : Boolean(pl.linkedProjectPath?.trim()));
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
  }

  const shownotesProgress = getShownotesStepProgress(linkedProj?.shownotes);
  const hasReviewEvidence = Boolean(
    linkedProj?.publishConfig?.episodeMeta?.audioFilePath?.trim() ||
      linkedProj?.mergedAudioPath?.trim() ||
      shownotesProgress.done > 0
  );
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
  const recDiff = diffDateKeyFromToday(pl.plannedRecordDate || pl.lifecycleDates?.recording);
  const pubDiff = diffDateKeyFromToday(pl.plannedPublishDate || pl.lifecycleDates?.published);

  if (furthestStage === 'published') {
    if ((statusStage === 'published' && !isReservedPublish) || isPublishedSuccess) {
      return {
        label: '已发布',
        className: 'bg-emerald-500/15 border border-emerald-400/40 text-emerald-200',
      };
    }
    if (isReservedPublish) {
      const suffix =
        pubDiff === null
          ? ''
          : pubDiff > 0
          ? ` · ${formatDayOrWeekCountdown(pubDiff)}`
          : pubDiff === 0
          ? ' · 今日播'
          : '';
      return {
        label: `已预订${suffix}`,
        className: 'bg-amber-500/15 border border-amber-400/40 text-amber-200',
      };
    }
    if (pubDiff !== null) {
      if (pubDiff < 0) {
        return {
          label: `发布超期 +${Math.abs(pubDiff)}天`,
          className: 'bg-rose-500/15 border border-rose-400/40 text-rose-200',
        };
      }
      return {
        label: pubDiff === 0 ? '待发布 · 今日' : `待发布 · ${formatDayOrWeekCountdown(pubDiff)}`,
        className: 'bg-amber-500/15 border border-amber-400/40 text-amber-200',
      };
    }
    return {
      label: '待发布',
      className: 'bg-amber-500/15 border border-amber-400/40 text-amber-200',
    };
  }

  if (furthestStage === 'review') {
    const suffix =
      pubDiff !== null && pubDiff > 0
        ? ` · ${formatDayOrWeekCountdown(pubDiff)}播`
        : pubDiff === 0
        ? ' · 今日播'
        : '';
    return {
      label:
        shownotesProgress.done > 0
          ? `Shownotes ${shownotesProgress.done}/${shownotesProgress.total}`
          : `Shownotes${suffix}`,
      className: 'bg-purple-500/15 border border-purple-400/40 text-purple-200',
    };
  }

  if (furthestStage === 'editing') {
    return {
      label: editingPercent > 0 ? `剪辑 ${editingPercent}%` : '剪辑中',
      className: 'bg-orange-500/15 border border-orange-400/40 text-orange-200',
    };
  }

  if (furthestStage === 'transcript') {
    return {
      label: pubDiff !== null && pubDiff > 0 ? `对稿 · ${pubDiff}天后发布` : '对稿中',
      className: 'bg-cyan-500/15 border border-cyan-400/40 text-cyan-200',
    };
  }

  if (furthestStage === 'recording') {
    const suffix =
      recDiff === null
        ? recFilesCount > 0
          ? ` · ${recFilesCount}轨`
          : ''
        : recDiff > 0
        ? ` · ${formatDayOrWeekCountdown(recDiff)}`
        : recDiff === 0
        ? ' · 今日录'
        : ` · 已过${Math.abs(recDiff)}天`;
    return {
      label: `录制${suffix}`,
      className: 'bg-rose-500/15 border border-rose-400/40 text-rose-200',
    };
  }

  const outlineSuffix =
    recDiff === null
      ? ''
      : recDiff > 0
      ? ` · ${formatDayOrWeekCountdown(recDiff)}录`
      : recDiff === 0
      ? ' · 今日录'
      : ' · 录制超期';
  return {
    label: `大纲${outlineSuffix}`,
    className: 'bg-indigo-500/15 border border-indigo-400/40 text-indigo-200',
  };
}

export const PlanningWorkspace: React.FC<PlanningWorkspaceProps> = ({
  projectState,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  initialTabRequest,
  onSyncPlanToPublish,
  onOpenLifecycleTarget,
  recentProjects = [],
  onOpenProjectFilePath,
  onLoadPlanProjectInBackground,
  onRemoveRecentProject,
  onClearRecentProjects,
  onSavePlanToProject,
  onNotify,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const [studio, setStudio] = useState<PlanningStudioState>(() => {
    let loaded = loadPlanningStudioState();
    const shows = loaded.shows || [];
    if (initialTabRequest?.showId && shows.some((s) => s.id === initialTabRequest.showId)) {
      loaded = selectActiveShow(loaded, initialTabRequest.showId);
    }
    if (
      initialTabRequest?.planId &&
      loaded.plans.some((p) => p.id === initialTabRequest.planId)
    ) {
      loaded = { ...loaded, activePlanId: initialTabRequest.planId };
    }
    const activeShow = getActiveShow(loaded);
    if (activeShow) {
      const showPlans = getPlansForShow(loaded, activeShow.id);
      if (showPlans.length === 0) {
        return addPlanToState(loaded, {
          title: '新期播客录制规划',
          showId: activeShow.id,
          hostIds: activeShow.hostIds,
        });
      }
    } else if (shows.length === 0 && loaded.plans.length === 0) {
      // 无节目时保持空状态，引导用户在选择界面创建节目
      return loaded;
    }
    return loaded;
  });

  // 顶层并列视图：'workspace'（节目工作台） vs 'people'（全局嘉宾库）
  const [topView, setTopView] = useState<TopLevelView>(() =>
    initialTabRequest?.tab === 'people' ? 'people' : 'workspace'
  );
  const [workspaceSubView, setWorkspaceSubView] = useState<WorkspaceSubView>(() =>
    initialTabRequest?.tab === 'rss'
      ? 'rss'
      : initialTabRequest?.tab === 'calendar'
      ? 'calendar'
      : 'plan'
  );
  const [createShowModalOpen, setCreateShowModalOpen] = useState<boolean>(() =>
    Boolean(initialTabRequest?.openCreateShow)
  );
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [editingTipKey, setEditingTipKey] = useState<string | null>(null);

  const lastTabRequestSeqRef = useRef<number | null>(initialTabRequest?.seq ?? null);

  useEffect(() => {
    if (!initialTabRequest) return;
    if (lastTabRequestSeqRef.current === initialTabRequest.seq) return;
    lastTabRequestSeqRef.current = initialTabRequest.seq;

    if (initialTabRequest.openCreateShow) {
      setTopView('workspace');
      setCreateShowModalOpen(true);
      return;
    }

    if (initialTabRequest.showId) {
      const targetShowId = initialTabRequest.showId;
      const targetPlanId = initialTabRequest.planId;
      setStudio((prev) => {
        const next = selectActiveShow(prev, targetShowId);
        const sp = getPlansForShow(next, targetShowId);
        if (sp.length === 0) {
          const targetShow = getActiveShow(next);
          return addPlanToState(next, {
            title: '新期播客录制规划',
            showId: targetShowId,
            hostIds: targetShow?.hostIds || [],
          });
        }
        if (targetPlanId && sp.some((p) => p.id === targetPlanId)) {
          return { ...next, activePlanId: targetPlanId };
        }
        return next;
      });
      setTopView('workspace');
      setWorkspaceSubView(
        initialTabRequest.tab === 'rss'
          ? 'rss'
          : initialTabRequest.tab === 'calendar'
          ? 'calendar'
          : 'plan'
      );
      setCreateShowModalOpen(false);
      return;
    }

    if (initialTabRequest.planId) {
      const targetPlanId = initialTabRequest.planId;
      setStudio((prev) =>
        prev.plans.some((p) => p.id === targetPlanId)
          ? { ...prev, activePlanId: targetPlanId }
          : prev
      );
    }

    if (initialTabRequest.tab === 'people') {
      setTopView('people');
    } else if (initialTabRequest.tab === 'rss') {
      setTopView('workspace');
      setWorkspaceSubView('rss');
      if ((studio.shows || []).length === 0) {
        setCreateShowModalOpen(true);
      }
    } else if (initialTabRequest.tab === 'calendar') {
      setTopView('workspace');
      setWorkspaceSubView('calendar');
    } else {
      setTopView('workspace');
      setWorkspaceSubView('plan');
    }
  }, [initialTabRequest, studio.shows]);

  const [planSubTab, setPlanSubTab] = useState<PlanDetailTab>('topics');
  const planningSectionRef = useRef<HTMLDivElement | null>(null);
  const [recordingFilePicker, setRecordingFilePicker] = useState<{
    dirPath: string;
    candidateFiles: string[];
    selectedFiles: string[];
    projectFiles: string[];
  } | null>(null);

  // RSS 状态
  const [rssInput, setRssInput] = useState(() => studio.rssUrl || '');
  const [rssXmlOpen, setRssXmlOpen] = useState(false);
  const [rawXmlDraft, setRawXmlDraft] = useState('');
  const [rssLoading, setRssLoading] = useState(false);
  const [rssSearch, setRssSearch] = useState('');
  const [pastPlansExpanded, setPastPlansExpanded] = useState(true);
  const [expandedEpisodeId, setExpandedEpisodeId] = useState<string | null>(null);

  // 人物库状态
  const [peopleFilter, setPeopleFilter] = useState<'all' | 'host' | 'guest'>('all');
  const [peopleSearch, setPeopleSearch] = useState('');
  const [editingPerson, setEditingPerson] = useState<PersonProfile | null>(null);
  const [personTagsDraft, setPersonTagsDraft] = useState('');
  const [draggedPersonTagIdx, setDraggedPersonTagIdx] = useState<number | null>(null);

  // 单集内快速新增主持人/嘉宾
  const [quickAddRole, setQuickAddRole] = useState<'host' | 'guest' | null>(null);
  const [quickAddName, setQuickAddName] = useState('');
  const [quickAddTitle, setQuickAddTitle] = useState('');
  const [quickAddBio, setQuickAddBio] = useState('');

  // AI 分析状态
  const [analyzingPlan, setAnalyzingPlan] = useState(false);

  // 资料收集状态
  const [matType, setMatType] = useState<PlanMaterialType>('link');
  const [matTitle, setMatTitle] = useState('');
  const [matUrl, setMatUrl] = useState('');
  const [matSummary, setMatSummary] = useState('');
  const [fetchingUrlMeta, setFetchingUrlMeta] = useState(false);

  // 发送大纲给嘉宾 Modal
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [cloudUrlDraft, setCloudUrlDraft] = useState(() => getCloudBaseUrl());
  const [sharingCloud, setSharingCloud] = useState(false);
  const [copiedOutlineKind, setCopiedOutlineKind] = useState<'url' | 'txt' | 'md' | null>(null);

  // 策划单排序、专辑系列筛选与管理状态
  const [planSortMenuOpen, setPlanSortMenuOpen] = useState(false);
  const [planSeriesFilter, setPlanSeriesFilter] = useState<string>(ALL_TITLE_TEMPLATE_FILTER_ID);
  const [titleTemplateOpen, setTitleTemplateOpen] = useState(false);
  const [planDragState, setPlanDragState] = useState<{
    planId: string;
    title: string;
    startY: number;
    currentY: number;
    active: boolean;
    targetPlanId: string | null;
    position: 'before' | 'after';
  } | null>(null);
  const suppressPlanClickRef = useRef(false);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const sortMenuPanelRef = useRef<HTMLDivElement | null>(null);
  const [sortMenuPos, setSortMenuPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 8,
  });
  const titleTemplateRef = useRef<HTMLDivElement | null>(null);

  // 云端存储同步状态
  const [cloudSyncStatus, setCloudSyncStatus] = useState<
    'idle' | 'syncing' | 'synced' | 'error' | 'offline'
  >(() => (loadAccountSession()?.token ? 'idle' : 'offline'));
  const [cloudLastSyncedAt, setCloudLastSyncedAt] = useState<string | null>(null);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const cloudPullDoneRef = useRef(false);
  const initialCloudPullSettledRef = useRef(false);
  const skipNextCloudUploadRef = useRef(true);
  const studioRef = useRef(studio);
  studioRef.current = studio;

  const handleSyncStudioToCloudNow = async (silent = false) => {
    const session = loadAccountSession();
    if (!session?.token) {
      setCloudSyncStatus('offline');
      if (!silent) {
        onNotify('请先在顶部账号区登录声裁账号，即可将节目规划同步至云端');
      }
      return;
    }
    setCloudSyncStatus('syncing');
    setCloudSyncError(null);
    try {
      const payloadWithTs: PlanningStudioState = {
        ...studioRef.current,
        updatedAt: new Date().toISOString(),
      };
      const res = await savePlanningStudioToCloud(session.token, payloadWithTs);
      setCloudSyncStatus('synced');
      setCloudLastSyncedAt(res.updatedAt);
      skipNextCloudUploadRef.current = true;
      setStudio((prev) => {
        const synced = { ...prev, updatedAt: res.updatedAt || payloadWithTs.updatedAt };
        savePlanningStudioState(synced);
        return synced;
      });
      if (!silent) {
        onNotify('☁️ 节目规划与嘉宾库已同步至云端');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudSyncStatus('error');
      setCloudSyncError(msg);
      if (!silent) {
        onNotify(`云端同步失败：${msg}`);
      }
    }
  };

  const isSelfSavingStorageRef = useRef(false);
  useEffect(() => {
    isSelfSavingStorageRef.current = true;
    savePlanningStudioState(studio);
    isSelfSavingStorageRef.current = false;
  }, [studio]);

  useEffect(() => {
    const onExternalUpdate = () => {
      if (isSelfSavingStorageRef.current) return;
      const latest = loadPlanningStudioState();
      const latestTs = getPlanningStudioLatestTimestamp(latest);
      const currTs = getPlanningStudioLatestTimestamp(studioRef.current);
      if (latestTs && (!currTs || latestTs.localeCompare(currTs) > 0)) {
        skipNextCloudUploadRef.current = true;
        setStudio(latest);
      }
    };
    window.addEventListener('podcraft:planning-studio-updated', onExternalUpdate);
    return () => {
      window.removeEventListener('podcraft:planning-studio-updated', onExternalUpdate);
    };
  }, []);

  // 首次挂载时从云端拉取最新规划（以云端或本地最新时间戳为准，防止首次挂载竞态覆盖云端）
  useEffect(() => {
    if (cloudPullDoneRef.current) return;
    cloudPullDoneRef.current = true;
    const session = loadAccountSession();
    if (!session?.token) {
      setCloudSyncStatus('offline');
      initialCloudPullSettledRef.current = true;
      return;
    }
    let cancelled = false;
    setCloudSyncStatus('syncing');
    void fetchPlanningStudioFromCloud(session.token)
      .then((res) => {
        if (cancelled) return;
        if (res.state && typeof res.state === 'object') {
          const cloudMigrated = migratePlanningStudioState(
            res.state as Partial<PlanningStudioState>
          );
          if (res.updatedAt && !cloudMigrated.updatedAt) {
            cloudMigrated.updatedAt = res.updatedAt;
          }
          const cloudLatest = getPlanningStudioLatestTimestamp(cloudMigrated, res.updatedAt);
          const localLatest = getPlanningStudioLatestTimestamp(studioRef.current);
          const localHasContent =
            (studioRef.current.shows?.length || 0) > 0 ||
            (studioRef.current.plans?.length || 0) > 0;
          if (
            !localHasContent ||
            (cloudLatest && (!localLatest || cloudLatest.localeCompare(localLatest) >= 0))
          ) {
            skipNextCloudUploadRef.current = true;
            setStudio(cloudMigrated);
            savePlanningStudioState(cloudMigrated);
            setCloudSyncStatus('synced');
            setCloudLastSyncedAt(res.updatedAt);
            initialCloudPullSettledRef.current = true;
            return;
          }
        }
        // 仅当本地明确比云端更新（或云端为空）时上传本地数据到云端
        return savePlanningStudioToCloud(session.token, studioRef.current).then((saved) => {
          if (cancelled) return;
          setCloudSyncStatus('synced');
          setCloudLastSyncedAt(saved.updatedAt);
          initialCloudPullSettledRef.current = true;
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setCloudSyncStatus('error');
          setCloudSyncError(err instanceof Error ? err.message : String(err));
          initialCloudPullSettledRef.current = true;
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 规划变更后防抖 1.5s 自动上传云端（首次挂载或云端拉取未完成前不触发）
  useEffect(() => {
    if (!initialCloudPullSettledRef.current) {
      return;
    }
    if (skipNextCloudUploadRef.current) {
      skipNextCloudUploadRef.current = false;
      return;
    }
    const session = loadAccountSession();
    if (!session?.token) {
      setCloudSyncStatus('offline');
      return;
    }
    const timer = window.setTimeout(() => {
      void handleSyncStudioToCloudNow(true);
    }, 1500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio]);

  const shows = useMemo(() => studio.shows || [], [studio.shows]);
  const activeShow = useMemo(() => getActiveShow(studio), [studio]);

  // 切换节目时同步 RSS 输入框
  useEffect(() => {
    setRssInput(activeShow?.rssUrl || studio.rssUrl || '');
  }, [activeShow?.id, activeShow?.rssUrl, studio.rssUrl]);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const parsedProjectCacheRef = useRef<Map<string, PodcastProjectState>>(new Map());
  const [loadedLinkedProject, setLoadedLinkedProject] = useState<PodcastProjectState | null>(null);
  const [peekedProjectRev, setPeekedProjectRev] = useState(0);

  const rawShowPlans = useMemo(
    () => getPlansForShow(studio, activeShow?.id ?? null),
    [studio, activeShow?.id]
  );

  const { showPlans, pastShowPlans } = useMemo(() => {
    const { activePlans, pastPlans } = partitionStudioPlans(
      rawShowPlans,
      (pl) => {
        const linkedPath = pl.linkedProjectPath?.trim() || '';
        const isCurrentEditorProj =
          projectState.linkedPlanId === pl.id ||
          (Boolean(linkedPath) && projectState.projectFilePath === linkedPath);
        return isCurrentEditorProj
          ? projectState
          : (linkedPath ? parsedProjectCacheRef.current.get(linkedPath) : null) ||
              (studio.activePlanId === pl.id ? loadedLinkedProject : null);
      },
      nowMs
    );
    return { showPlans: activePlans, pastShowPlans: pastPlans };
  }, [rawShowPlans, projectState, loadedLinkedProject, studio.activePlanId, nowMs, peekedProjectRev]);

  const activePlan = useMemo(() => {
    return (
      rawShowPlans.find((p) => p.id === studio.activePlanId) ||
      showPlans[0] ||
      pastShowPlans[0] ||
      null
    );
  }, [rawShowPlans, showPlans, pastShowPlans, studio.activePlanId]);

  // 选中策划单时，自动加载其关联的（本地/云端）工程文件到当前工作区，后续可直接打开各步骤配置
  useEffect(() => {
    const linkedPath = activePlan?.linkedProjectPath?.trim() || '';
    if (!linkedPath) {
      setLoadedLinkedProject(null);
      return;
    }
    const isAlreadyActiveInEditor =
      projectState.linkedPlanId === activePlan?.id ||
      projectState.projectFilePath === linkedPath;
    if (isAlreadyActiveInEditor) {
      parsedProjectCacheRef.current.set(linkedPath, projectState);
      setLoadedLinkedProject(projectState);
      return;
    }

    const cached = parsedProjectCacheRef.current.get(linkedPath);
    if (cached) {
      setLoadedLinkedProject(cached);
    }

    let cancelled = false;
    void peekPodcraftProjectFromPathOrUrl(linkedPath)
      .then((parsed) => {
        if (cancelled || !parsed) return;
        parsedProjectCacheRef.current.set(linkedPath, parsed);
        setLoadedLinkedProject(parsed);
      })
      .catch(() => {
        if (!cancelled && !cached) {
          setLoadedLinkedProject(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activePlan?.id, activePlan?.linkedProjectPath, projectState]);

  // 后台批量预读取所有关联 .podcraft 工程文件，确保左侧策划单列表进度无需逐一点选即可实时更新
  useEffect(() => {
    const pathsToPeek: string[] = [];
    for (const pl of rawShowPlans) {
      const lp = pl.linkedProjectPath?.trim() || '';
      if (!lp) continue;
      if (
        projectState.linkedPlanId === pl.id ||
        projectState.projectFilePath === lp
      ) {
        parsedProjectCacheRef.current.set(lp, projectState);
        continue;
      }
      if (!parsedProjectCacheRef.current.has(lp) && !pathsToPeek.includes(lp)) {
        pathsToPeek.push(lp);
      }
    }
    if (pathsToPeek.length === 0) return;
    let cancelled = false;
    void Promise.allSettled(
      pathsToPeek.map(async (p) => {
        const parsed = await peekPodcraftProjectFromPathOrUrl(p);
        if (!cancelled && parsed) {
          parsedProjectCacheRef.current.set(p, parsed);
          setPeekedProjectRev((r) => r + 1);
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [rawShowPlans, projectState.linkedPlanId, projectState.projectFilePath]);

  const effectiveProjectState = useMemo(() => {
    if (!activePlan) return projectState;
    const linkedPath = activePlan.linkedProjectPath?.trim() || '';
    if (
      projectState.linkedPlanId === activePlan.id ||
      (linkedPath && projectState.projectFilePath === linkedPath)
    ) {
      return projectState;
    }
    if (
      loadedLinkedProject &&
      (loadedLinkedProject.projectFilePath === linkedPath ||
        loadedLinkedProject.linkedPlanId === activePlan.id)
    ) {
      return loadedLinkedProject;
    }
    return projectState;
  }, [activePlan, projectState, loadedLinkedProject]);

  const updateActivePlan = (updater: (prev: EpisodePlan) => EpisodePlan) => {
    if (!activePlan) return;
    const nowIso = new Date().toISOString();
    setStudio((prev) => ({
      ...prev,
      updatedAt: nowIso,
      plans: prev.plans.map((p) => {
        if (p.id !== activePlan.id) return p;
        const next = updater(p);
        const linkedProjectChanged =
          (next.linkedProjectPath || '').trim() !== (p.linkedProjectPath || '').trim() &&
          Boolean((next.linkedProjectPath || '').trim());
        const recordingChanged =
          (next.linkedRecordingDir || '').trim() !== (p.linkedRecordingDir || '').trim() ||
          JSON.stringify(next.linkedRecordingFiles || []) !==
            JSON.stringify(p.linkedRecordingFiles || []);
        const op = linkedProjectChanged
          ? { stage: 'editing' as const, label: '关联工程', at: nowIso }
          : recordingChanged
          ? { stage: 'recording' as const, label: '关联录音', at: nowIso }
          : { stage: 'outline' as const, label: '保存大纲', at: nowIso };
        return {
          ...next,
          lastOperation: op,
          updatedAt: nowIso,
        };
      }),
    }));
  };

  const handlePickRecordingFolder = async () => {
    if (!activePlan) return;
    if (!isTauriRuntime()) {
      onNotify('请在桌面端应用中使用文件夹关联功能');
      return;
    }
    try {
      const selected = await openFileDialog({
        directory: true,
        multiple: false,
        title: '选择录制文件夹',
        defaultPath: activePlan.linkedRecordingDir?.trim() || undefined,
      });
      if (typeof selected !== 'string' || !selected.trim()) return;
      const scanRes = await scanRecordingFolder(selected.trim());
      updateActivePlan((prev) => ({
        ...prev,
        linkedRecordingDir: scanRes.dirPath,
        linkedRecordingFiles:
          prev.linkedRecordingDir === scanRes.dirPath
            ? prev.linkedRecordingFiles || []
            : [],
      }));
      if (scanRes.audioFiles.length > 0) {
        const preselected =
          activePlan.linkedRecordingDir === scanRes.dirPath &&
          (activePlan.linkedRecordingFiles || []).length > 0
            ? (activePlan.linkedRecordingFiles || []).filter((f) =>
                scanRes.audioFiles.includes(f)
              )
            : scanRes.audioFiles;
        setRecordingFilePicker({
          dirPath: scanRes.dirPath,
          candidateFiles: scanRes.audioFiles,
          selectedFiles:
            preselected.length > 0 ? preselected : scanRes.audioFiles,
          projectFiles: scanRes.projectFiles,
        });
      } else {
        onNotify('已关联录制文件夹，但暂未扫描到音频录制文件，后续步骤仍处于锁定状态');
      }
    } catch (err) {
      onNotify(
        `关联录制文件夹失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleSelectFilesInRecordingFolder = async () => {
    if (!activePlan) return;
    const recDir = activePlan.linkedRecordingDir?.trim();
    if (!recDir) {
      await handlePickRecordingFolder();
      return;
    }
    if (!isTauriRuntime()) {
      onNotify('请在桌面端应用中使用文件夹选文件功能');
      return;
    }
    try {
      const scanRes = await scanRecordingFolder(recDir);
      if (scanRes.audioFiles.length === 0) {
        onNotify('当前录制文件夹中暂无音频录制文件，请重新选择文件夹');
        return;
      }
      const existingSet = new Set(
        (activePlan.linkedRecordingFiles || []).filter(Boolean)
      );
      const preselected = scanRes.audioFiles.filter((f) => existingSet.has(f));
      setRecordingFilePicker({
        dirPath: scanRes.dirPath,
        candidateFiles: scanRes.audioFiles,
        selectedFiles:
          preselected.length > 0 ? preselected : scanRes.audioFiles,
        projectFiles: scanRes.projectFiles,
      });
    } catch (err) {
      onNotify(
        `读取录制文件夹失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleConfirmRecordingFilePicker = () => {
    if (!recordingFilePicker || !activePlan) return;
    const pickedFiles = recordingFilePicker.selectedFiles.filter(Boolean);
    const projectFiles = recordingFilePicker.projectFiles;
    updateActivePlan((prev) => {
      const nextProjectPath =
        prev.linkedProjectPath || projectFiles[0] || '';
      const nextProjectTitle =
        prev.linkedProjectTitle ||
        (nextProjectPath ? nextProjectPath.split(/[/\\]/).pop() || '' : '');
      const shouldAdvanceToRecording =
        pickedFiles.length > 0 &&
        normalizePlanToLifecycleStage(prev.status) === 'outline';
      return {
        ...prev,
        linkedRecordingDir: recordingFilePicker.dirPath,
        linkedRecordingFiles: pickedFiles,
        linkedProjectPath: nextProjectPath,
        linkedProjectTitle: nextProjectTitle,
        status: shouldAdvanceToRecording ? 'recording' : prev.status,
      };
    });
    setRecordingFilePicker(null);
    if (pickedFiles.length > 0) {
      onNotify(`✅ 已从录制文件夹选定 ${pickedFiles.length} 个录制文件`);
    } else {
      onNotify('未选中任何录制文件，后续步骤仍处于锁定状态');
    }
  };

  const lifecycleMetrics = useMemo(() => {
    if (!activePlan) return null;
    const isLinkedProject = Boolean(
      effectiveProjectState.linkedPlanId === activePlan.id ||
        (activePlan.linkedProjectPath &&
          effectiveProjectState.projectFilePath === activePlan.linkedProjectPath)
    );

    // 1. 大纲
    const questionCount = activePlan.questions.length;
    const materialCount = activePlan.materials.length;

    // 2. 录制
    const recFilesCount = (activePlan.linkedRecordingFiles || []).filter(Boolean).length;
    const trackCount = isLinkedProject ? effectiveProjectState.tracks.length : 0;
    const recordingCount = recFilesCount > 0 ? recFilesCount : trackCount;
    const hasRecordingEvidence =
      recordingCount > 0 ||
      Boolean(activePlan.linkedRecordingDir?.trim()) ||
      Boolean(activePlan.linkedProjectPath?.trim());

    // 3. 对稿：对稿人数 / 已修订个数 / 待确认个数
    const annotations = isLinkedProject ? effectiveProjectState.documentAnnotations || [] : [];
    const blocks = isLinkedProject ? effectiveProjectState.blocks || [] : [];
    const authorSet = new Set<string>();
    for (const ann of annotations) {
      if (ann.authorName?.trim()) authorSet.add(ann.authorName.trim());
    }
    let revisedTokens = 0;
    let pendingAiTokens = 0;
    let deletedTokensCount = 0;
    let totalTokensCount = 0;
    for (const b of blocks) {
      for (const tok of b.tokens || []) {
        if (tok.type === 'word') totalTokensCount++;
        if (tok.deleted || tok.cutByWaveform) deletedTokensCount++;
        if (tok.correctedStatus === 'ai_applied' || tok.correctedStatus === 'manual') {
          revisedTokens++;
        } else if (tok.aiSuggestedText && tok.aiSuggestedText !== tok.text) {
          pendingAiTokens++;
        }
      }
    }
    const resolvedAnnCount = annotations.filter((a) => a.status === 'confirmed').length;
    const openAnnCount = annotations.filter((a) => a.status === 'pending').length;
    const proofreadersCount =
      authorSet.size > 0
        ? authorSet.size
        : isLinkedProject && blocks.length > 0
        ? 1
        : 0;
    const revisedCount = revisedTokens + resolvedAnnCount;
    const pendingConfirmCount = openAnnCount + pendingAiTokens;

    // 4. 剪辑进度
    let editingPercent = 0;
    let editingDetail = '待进入剪辑';
    if (isLinkedProject) {
      let maxEndMs = 0;
      for (const t of effectiveProjectState.tracks || []) {
        if (typeof t.durationMs === 'number' && t.durationMs > maxEndMs) {
          maxEndMs = t.durationMs;
        }
      }
      if (maxEndMs === 0 && blocks.length > 0) {
        const lastBlock = blocks[blocks.length - 1];
        const lastTok = lastBlock?.tokens?.[lastBlock.tokens.length - 1];
        if (lastTok?.sourceEndMs) maxEndMs = lastTok.sourceEndMs;
      }
      const totalDurationSec = maxEndMs / 1000;
      const playheadSec = Math.max(
        effectiveProjectState.previewMaxReachedSec || 0,
        effectiveProjectState.savedPlayheadSec || 0
      );
      const totalListenSec = effectiveProjectState.previewListenTotalSec || 0;
      if (totalDurationSec > 0 && playheadSec > 1) {
        editingPercent = Math.min(100, Math.round((playheadSec / totalDurationSec) * 100));
        editingDetail = `已审听 ${Math.round(playheadSec / 60)}/${Math.max(
          1,
          Math.round(totalDurationSec / 60)
        )} 分钟${
          totalListenSec >= 60
            ? ` · 累计 ${Math.round(totalListenSec / 60)}m`
            : totalListenSec > 0
            ? ` · 累计 ${Math.round(totalListenSec)}s`
            : ''
        }`;
      } else {
        let score = 0;
        if ((effectiveProjectState.tracks?.length || 0) > 0) score += 20;
        if (totalTokensCount > 0) score += 20;
        if (deletedTokensCount > 0) score += 30;
        if (
          effectiveProjectState.loudnessAligned ||
          (effectiveProjectState.bgmClips?.length || 0) > 0 ||
          (effectiveProjectState.highlights?.length || 0) > 0
        ) {
          score += 30;
        }
        editingPercent = Math.min(100, score);
        editingDetail =
          deletedTokensCount > 0
            ? `已精剪 ${deletedTokensCount} 处`
            : (effectiveProjectState.tracks?.length || 0) > 0
            ? `${effectiveProjectState.tracks.length} 轨已就绪`
            : '已关联工程';
      }
    } else if (activePlan.linkedProjectPath) {
      editingPercent = normalizePlanToLifecycleStage(activePlan.status) === 'published' ? 100 : 15;
      editingDetail = '打开工程查看实时进度';
    }

    // 5. Shownotes：仅统计已手动确认的步骤（X/5）
    const sn = isLinkedProject ? effectiveProjectState.shownotes : undefined;
    const shownotesProgress = getShownotesStepProgress(sn);
    const shownotesDone = shownotesProgress.done;
    const shownotesTotal = shownotesProgress.total;
    const shownotesPercent = shownotesProgress.percent;

    const hasTranscript = isLinkedProject && totalTokensCount > 0;
    const hasEditingProgress = editingPercent > 0;
    const hasEditedAudioFile =
      isLinkedProject &&
      Boolean(
        effectiveProjectState.publishConfig?.episodeMeta?.audioFilePath?.trim() ||
          effectiveProjectState.mergedAudioPath?.trim()
      );
    const isShownotesComplete = shownotesPercent >= 100;

    // 6. 发布：倒数天数
    const pubDateKey = parseToDateKey(
      activePlan.plannedPublishDate || activePlan.lifecycleDates?.published
    );
    let publishDaysDiff: number | null = null;
    if (pubDateKey) {
      const todayKey = formatLocalDateKey(new Date());
      const [ty, tm, td] = todayKey.split('-').map(Number);
      const [py, pm, pd] = pubDateKey.split('-').map(Number);
      if (ty && tm && td && py && pm && pd) {
        const tMs = Date.UTC(ty, tm - 1, td);
        const pMs = Date.UTC(py, pm - 1, pd);
        publishDaysDiff = Math.round((pMs - tMs) / (24 * 60 * 60 * 1000));
      }
    }

    const publishHistory = isLinkedProject
      ? effectiveProjectState.publishConfig?.publishHistory || []
      : [];
    const latestSuccessPublish = publishHistory.find((h) => h.status === 'success');
    const isReservedPublish =
      latestSuccessPublish?.mode === 'schedule' ||
      (isLinkedProject &&
        effectiveProjectState.publishConfig?.episodeMeta?.publishMode === 'schedule' &&
        Boolean(effectiveProjectState.publishConfig?.episodeMeta?.scheduledAt?.trim()) &&
        Boolean(latestSuccessPublish));
    const isPublishedSuccess = latestSuccessPublish?.mode === 'publish';

    return {
      isLinkedProject,
      questionCount,
      materialCount,
      recordingCount,
      hasRecordingEvidence,
      proofreadersCount,
      revisedCount,
      pendingConfirmCount,
      editingPercent,
      editingDetail,
      shownotesDone,
      shownotesTotal,
      shownotesPercent,
      hasTranscript,
      hasEditingProgress,
      hasEditedAudioFile,
      isShownotesComplete,
      isReservedPublish,
      isPublishedSuccess,
      pubDateKey,
      publishDaysDiff,
    };
  }, [activePlan, effectiveProjectState]);

  const handleClearRecordingLinks = () => {
    if (!activePlan) return;
    updateActivePlan((prev) => ({
      ...prev,
      linkedRecordingDir: '',
      linkedRecordingFiles: [],
      status:
        normalizePlanToLifecycleStage(prev.status) === 'outline'
          ? prev.status
          : 'recording',
    }));
    onNotify('已清除关联的录制文件夹与录制文件');
  };

  const selectedHosts = useMemo(
    () =>
      activePlan
        ? studio.people.filter((p) => activePlan.hostIds.includes(p.id))
        : [],
    [studio.people, activePlan]
  );

  const selectedGuests = useMemo(
    () =>
      activePlan
        ? studio.people.filter((p) => activePlan.guestIds.includes(p.id))
        : [],
    [studio.people, activePlan]
  );

  const toPersonMultiSelectOption = (p: PersonProfile): MultiSelectPersonOption => ({
    id: p.id,
    label: p.nickname?.trim() || p.name,
    subtitle: [p.title, p.organization].filter(Boolean).join(' · '),
    avatarUrl: p.avatarUrl,
    avatarColor: p.avatarColor || (p.role === 'guest' ? '#10b981' : '#3b82f6'),
    searchText: [p.name, p.nickname, p.title, p.organization, p.bio]
      .filter(Boolean)
      .join(' '),
  });

  const hostMultiSelectOptions = useMemo<MultiSelectPersonOption[]>(
    () =>
      studio.people
        .filter((p) => p.role !== 'guest')
        .map(toPersonMultiSelectOption),
    [studio.people]
  );

  const guestMultiSelectOptions = useMemo<MultiSelectPersonOption[]>(
    () =>
      studio.people
        .filter((p) => p.role === 'guest')
        .map(toPersonMultiSelectOption),
    [studio.people]
  );

  const activePastEpisodes = useMemo(
    () => activeShow?.pastEpisodes ?? studio.pastEpisodes,
    [activeShow?.pastEpisodes, studio.pastEpisodes]
  );

  const showTitleTemplates = useMemo(
    () => getShowTitleTemplates(activeShow),
    [activeShow]
  );

  useEffect(() => {
    setPlanSeriesFilter(ALL_TITLE_TEMPLATE_FILTER_ID);
  }, [activeShow?.id]);

  useEffect(() => {
    if (
      planSeriesFilter !== ALL_TITLE_TEMPLATE_FILTER_ID &&
      planSeriesFilter !== NO_TITLE_TEMPLATE_ID &&
      !showTitleTemplates.some((t) => t.id === planSeriesFilter)
    ) {
      setPlanSeriesFilter(ALL_TITLE_TEMPLATE_FILTER_ID);
    }
  }, [planSeriesFilter, showTitleTemplates]);

  const planSeriesCounts = useMemo(
    () => countPlansByTitleTemplate(showPlans, activeShow),
    [showPlans, activeShow]
  );

  const filteredShowPlans = useMemo(
    () => filterPlansByTitleTemplate(showPlans, planSeriesFilter, activeShow),
    [showPlans, planSeriesFilter, activeShow]
  );

  const activeFilterTemplate = useMemo(
    () =>
      planSeriesFilter !== ALL_TITLE_TEMPLATE_FILTER_ID &&
      planSeriesFilter !== NO_TITLE_TEMPLATE_ID
        ? showTitleTemplates.find((t) => t.id === planSeriesFilter) ?? null
        : null,
    [planSeriesFilter, showTitleTemplates]
  );

  const activeEffectiveTemplate = useMemo(
    () => getPlanEffectiveTemplate(activePlan, activeShow),
    [activePlan, activeShow]
  );

  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);

  const nextSuggestedEpisodeNumber = useMemo(
    () => inferNextEpisodeNumber(activePastEpisodes, rawShowPlans, activeEffectiveTemplate),
    [activePastEpisodes, rawShowPlans, activeEffectiveTemplate]
  );

  const filterSuggestedEpisodeNumber = useMemo(
    () =>
      activeFilterTemplate
        ? inferNextEpisodeNumber(activePastEpisodes, rawShowPlans, activeFilterTemplate)
        : nextSuggestedEpisodeNumber,
    [activeFilterTemplate, activePastEpisodes, rawShowPlans, nextSuggestedEpisodeNumber]
  );

  useEffect(() => {
    if (!planSortMenuOpen) return;
    const updateSortMenuPosition = () => {
      const btn = sortMenuRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const panelRect = sortMenuPanelRef.current?.getBoundingClientRect();
      const menuWidth = panelRect?.width || 224;
      const menuHeight = panelRect?.height || 320;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < menuHeight + 12 && rect.top > menuHeight + 12;
      const top = openUpward
        ? Math.max(8, rect.top - menuHeight - 4)
        : Math.max(8, Math.min(window.innerHeight - menuHeight - 8, rect.bottom + 4));
      const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.left));
      setSortMenuPos({ top, left });
    };
    updateSortMenuPosition();
    const rafId = requestAnimationFrame(updateSortMenuPosition);
    window.addEventListener('resize', updateSortMenuPosition);
    window.addEventListener('scroll', updateSortMenuPosition, true);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateSortMenuPosition);
      window.removeEventListener('scroll', updateSortMenuPosition, true);
    };
  }, [planSortMenuOpen]);

  useEffect(() => {
    if (!planSortMenuOpen && !titleTemplateOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        planSortMenuOpen &&
        sortMenuRef.current &&
        !sortMenuRef.current.contains(target) &&
        !sortMenuPanelRef.current?.contains(target)
      ) {
        setPlanSortMenuOpen(false);
      }
      if (
        titleTemplateOpen &&
        titleTemplateRef.current &&
        !titleTemplateRef.current.contains(target)
      ) {
        setTitleTemplateOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [planSortMenuOpen, titleTemplateOpen]);

  useEffect(() => {
    if (!planDragState) return;
    const findPlanTargetAtY = (
      clientX: number,
      clientY: number
    ): { targetPlanId: string; position: 'before' | 'after' } | null => {
      if (typeof document === 'undefined') return null;
      const elements = document.elementsFromPoint(clientX, clientY);
      for (const el of elements) {
        const card = (el as HTMLElement).closest('[data-plan-sort-id]') as HTMLElement | null;
        const targetId = card?.dataset?.planSortId;
        if (targetId && targetId !== planDragState.planId) {
          const rect = card.getBoundingClientRect();
          const position: 'before' | 'after' =
            clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          return { targetPlanId: targetId, position };
        }
      }
      return null;
    };

    const handlePointerMove = (e: PointerEvent) => {
      const dist = Math.abs(e.clientY - planDragState.startY);
      const nextActive = planDragState.active || dist > 5;
      const hit = nextActive ? findPlanTargetAtY(e.clientX, e.clientY) : null;
      setPlanDragState((prev) =>
        prev
          ? {
              ...prev,
              currentY: e.clientY,
              active: nextActive,
              targetPlanId: hit?.targetPlanId ?? null,
              position: hit?.position ?? 'before',
            }
          : null
      );
    };

    const handlePointerUp = () => {
      if (planDragState.active && planDragState.targetPlanId && activeShow) {
        const ids = showPlans.map((p) => p.id);
        const fromIdx = ids.indexOf(planDragState.planId);
        const toIdx = ids.indexOf(planDragState.targetPlanId);
        if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
          const reordered = ids.filter((id) => id !== planDragState.planId);
          const insertBase = reordered.indexOf(planDragState.targetPlanId);
          const insertIdx = planDragState.position === 'after' ? insertBase + 1 : insertBase;
          reordered.splice(insertIdx, 0, planDragState.planId);
          setStudio((prev) => reorderShowPlansInState(prev, activeShow.id, reordered));
        }
        suppressPlanClickRef.current = true;
        window.setTimeout(() => {
          suppressPlanClickRef.current = false;
        }, 50);
      }
      setPlanDragState(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [planDragState, showPlans, activeShow]);

  const handleSortPlans = (
    mode:
      | 'smart_urgency'
      | 'schedule_asc'
      | 'schedule_desc'
      | 'episode_asc'
      | 'episode_desc'
      | 'stage'
      | 'created_desc'
  ) => {
    if (!activeShow || showPlans.length <= 1) return;
    const resolveLinkedProjForPlan = (pl: EpisodePlan): PodcastProjectState | null | undefined => {
      const lp = pl.linkedProjectPath?.trim() || '';
      const isCurrentEditorProj =
        projectState.linkedPlanId === pl.id ||
        (Boolean(lp) && projectState.projectFilePath === lp);
      if (isCurrentEditorProj) return projectState;
      if (lp && parsedProjectCacheRef.current.has(lp)) {
        return parsedProjectCacheRef.current.get(lp);
      }
      if (studio.activePlanId === pl.id) return loadedLinkedProject;
      return null;
    };
    const stageOrder = new Map<string, number>(
      EPISODE_LIFECYCLE_STAGES.map((s, idx) => [s.key, idx])
    );
    const getPlanDateSortKey = (p: EpisodePlan): string => {
      const raw =
        p.plannedPublishDate ||
        p.lifecycleDates?.published ||
        p.plannedRecordDate ||
        p.lifecycleDates?.recording ||
        '';
      return raw.trim();
    };
    const sorted = showPlans.slice().sort((a, b) => {
      if (mode === 'smart_urgency') {
        return comparePlansByUrgency(a, b, resolveLinkedProjForPlan);
      }
      if (mode === 'schedule_asc' || mode === 'schedule_desc') {
        const da = getPlanDateSortKey(a);
        const db = getPlanDateSortKey(b);
        if (!da && !db) return 0;
        if (!da) return 1;
        if (!db) return -1;
        return mode === 'schedule_asc' ? da.localeCompare(db) : db.localeCompare(da);
      }
      if (mode === 'episode_asc' || mode === 'episode_desc') {
        const na = typeof a.episodeNumber === 'number' ? a.episodeNumber : null;
        const nb = typeof b.episodeNumber === 'number' ? b.episodeNumber : null;
        if (na === null && nb === null) return 0;
        if (na === null) return 1;
        if (nb === null) return -1;
        return mode === 'episode_asc' ? na - nb : nb - na;
      }
      if (mode === 'stage') {
        const sa = stageOrder.get(normalizePlanToLifecycleStage(a.status)) ?? 99;
        const sb = stageOrder.get(normalizePlanToLifecycleStage(b.status)) ?? 99;
        return sa - sb;
      }
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
    setStudio((prev) =>
      reorderShowPlansInState(
        prev,
        activeShow.id,
        sorted.map((p) => p.id)
      )
    );
    setPlanSortMenuOpen(false);
    onNotify(
      mode === 'smart_urgency'
        ? '已按紧急程度智能重排节目策划单'
        : '已按所选规则重排节目策划单'
    );
  };

  const handleMovePlanInList = (planId: string, direction: 'up' | 'down' | 'top') => {
    if (!activeShow) return;
    const allIds = showPlans.map((p) => p.id);
    const visibleIds = filteredShowPlans.map((p) => p.id);
    const visibleIdx = visibleIds.indexOf(planId);
    if (visibleIdx === -1) return;

    const next = [...allIds];
    const currentAllIdx = next.indexOf(planId);
    if (currentAllIdx === -1) return;

    if (direction === 'top') {
      if (visibleIdx === 0) return;
      const firstVisibleId = visibleIds[0];
      next.splice(currentAllIdx, 1);
      const targetAllIdx = next.indexOf(firstVisibleId);
      next.splice(targetAllIdx === -1 ? 0 : targetAllIdx, 0, planId);
    } else if (direction === 'up') {
      if (visibleIdx === 0) return;
      const prevVisibleId = visibleIds[visibleIdx - 1];
      next.splice(currentAllIdx, 1);
      const targetAllIdx = next.indexOf(prevVisibleId);
      next.splice(targetAllIdx === -1 ? 0 : targetAllIdx, 0, planId);
    } else {
      if (visibleIdx === visibleIds.length - 1) return;
      const nextVisibleId = visibleIds[visibleIdx + 1];
      next.splice(currentAllIdx, 1);
      const targetAllIdx = next.indexOf(nextVisibleId);
      next.splice(targetAllIdx === -1 ? next.length : targetAllIdx + 1, 0, planId);
    }
    setStudio((prev) => reorderShowPlansInState(prev, activeShow.id, next));
  };

  const handleAutoNumberPlansByOrder = (startFrom: number) => {
    if (!activeShow || filteredShowPlans.length === 0) return;
    const startNum = Math.max(1, Math.floor(startFrom));
    const orderedIds = filteredShowPlans.map((p) => p.id);
    setStudio((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      plans: prev.plans.map((p) => {
        const idx = orderedIds.indexOf(p.id);
        if (idx === -1) return p;
        return {
          ...p,
          episodeNumber: startNum + idx,
        };
      }),
    }));
    setPlanSortMenuOpen(false);
    const seriesHint = activeFilterTemplate?.name ? `「${activeFilterTemplate.name}」` : '';
    onNotify(`已按当前${seriesHint}列表顺序从 #${startNum} 起顺延编号`);
  };

  const filteredEpisodes = useMemo(() => {
    const q = rssSearch.trim().toLowerCase();
    if (!q) return activePastEpisodes;
    return activePastEpisodes.filter(
      (ep) =>
        ep.title.toLowerCase().includes(q) ||
        ep.summary.toLowerCase().includes(q)
    );
  }, [activePastEpisodes, rssSearch]);

  const filteredPastShowPlans = useMemo(() => {
    const q = rssSearch.trim().toLowerCase();
    if (!q) return pastShowPlans;
    return pastShowPlans.filter((pl) => {
      const formatted = getPlanFormattedTitle(pl, activeShow).toLowerCase();
      const rawTitle = (pl.title || '').toLowerCase();
      const topic = (pl.selectedTopicTitle || '').toLowerCase();
      const notes = (pl.guestNotes || '').toLowerCase();
      const dateKey = getStudioPlanPublishDateKey(pl, null).toLowerCase();
      return (
        formatted.includes(q) ||
        rawTitle.includes(q) ||
        topic.includes(q) ||
        notes.includes(q) ||
        dateKey.includes(q)
      );
    });
  }, [pastShowPlans, rssSearch, activeShow]);

  const filteredPeople = useMemo(() => {
    const q = peopleSearch.trim().toLowerCase();
    return studio.people.filter((p) => {
      if (peopleFilter === 'host' && p.role === 'guest') return false;
      if (peopleFilter === 'guest' && p.role !== 'guest') return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.organization.toLowerCase().includes(q) ||
        p.title.toLowerCase().includes(q) ||
        p.expertiseTags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [studio.people, peopleFilter, peopleSearch]);

  // 节目管理操作
  const handleSelectShow = (showId: string) => {
    setStudio((prev) => {
      let next = selectActiveShow(prev, showId);
      const targetPlans = getPlansForShow(next, showId);
      if (targetPlans.length === 0) {
        const targetShow = (next.shows || []).find((s) => s.id === showId);
        next = addPlanToState(next, {
          title: `${targetShow?.title || '新节目'} · 第 1 期规划`,
          showId,
          hostIds: targetShow?.hostIds || [],
        });
      }
      return next;
    });
    setTopView('workspace');
    setWorkspaceSubView('plan');
  };

  const handleDeleteShow = (showId: string) => {
    const target = shows.find((s) => s.id === showId);
    setStudio((prev) => deleteShowFromState(prev, showId));
    onNotify(`已删除节目「${target?.title || '未命名'}」`);
  };

  const handleCreateShowFromRss = (payload: CreateRssShowPayload) => {
    if (shows.length >= entitlements.maxShows) {
      const tierLabel = entitlements.tier === 'pro' ? 'Pro 创作版' : 'Free 免费版';
      const msg = `${tierLabel}最多管理 ${entitlements.maxShows} 档节目，升级 Ultra 专业版可管理无限节目`;
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    setStudio((prev) => {
      const withShow = addRssShowToState(prev, payload);
      const newShowId = withShow.activeShowId;
      return addPlanToState(withShow, {
        title: `${payload.title} · 新一期策划`,
        showId: newShowId || undefined,
      });
    });
    setCreateShowModalOpen(false);
    setTopView('workspace');
    setWorkspaceSubView('plan');
    onNotify(`✅ 已通过 RSS 创建节目「${payload.title}」并进入工作台`);
  };

  const handleCreateShowFromScratch = (payload: CreateScratchShowPayload) => {
    if (shows.length >= entitlements.maxShows) {
      const tierLabel = entitlements.tier === 'pro' ? 'Pro 创作版' : 'Free 免费版';
      const msg = `${tierLabel}最多管理 ${entitlements.maxShows} 档节目，升级 Ultra 专业版可管理无限节目`;
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    setStudio((prev) => {
      const withShow = addScratchShowToState(prev, payload);
      const newShowId = withShow.activeShowId;
      return addPlanToState(withShow, {
        title: `${payload.title} · 第 1 期规划`,
        showId: newShowId || undefined,
        hostIds: payload.hostIds || [],
      });
    });
    setCreateShowModalOpen(false);
    setTopView('workspace');
    setWorkspaceSubView('plan');
    onNotify(`✅ 已创建新节目「${payload.title}」并进入工作台`);
  };

  const handleLoadRss = async (useRawXml = false) => {
    const url = rssInput.trim();
    const xml = rawXmlDraft.trim();
    if (!useRawXml && !url) {
      onNotify('请先输入节目 RSS 订阅地址');
      return;
    }
    if (useRawXml && !xml) {
      onNotify('请先粘贴 RSS XML 内容');
      return;
    }
    setRssLoading(true);
    try {
      const res = await runPythonSidecarFetchRss(url, useRawXml ? xml : undefined);
      if (!res.ok || !res.show) {
        onNotify(`❌ RSS 加载失败：${res.error || '未知错误'}`);
        return;
      }
      setStudio((prev) => {
        const currentShow = getActiveShow(prev);
        if (currentShow) {
          return updateShowInState(prev, currentShow.id, {
            rssUrl: url || currentShow.rssUrl,
            title: res.show!.title || currentShow.title,
            description: res.show!.description || currentShow.description,
            author: res.show!.author || currentShow.author,
            coverUrl: res.show!.imageUrl || currentShow.coverUrl,
            link: res.show!.link || currentShow.link,
            language: res.show!.language || currentShow.language,
            fetchedAt: res.show!.fetchedAt,
            pastEpisodes: res.episodes || [],
          });
        }
        return addRssShowToState(prev, {
          rssUrl: url || res.show!.rssUrl || '',
          title: res.show!.title,
          description: res.show!.description,
          author: res.show!.author,
          coverUrl: res.show!.imageUrl,
          link: res.show!.link,
          language: res.show!.language,
          fetchedAt: res.show!.fetchedAt,
          episodes: res.episodes || [],
        });
      });
      setRssXmlOpen(false);
      onNotify(
        `✅ 已同步「${res.show.title}」，共读取 ${(res.episodes || []).length} 期过往节目`
      );
    } catch (err) {
      onNotify(`❌ RSS 加载失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRssLoading(false);
    }
  };

  const handleAddEpisodeToMaterials = (ep: RssEpisodeItem) => {
    if (!activePlan) return;
    const item: PlanMaterialItem = {
      id: `mat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      type: 'podcast',
      title: `往期参考：${ep.title}`,
      url: ep.link || ep.audioUrl || undefined,
      summary: ep.summary.slice(0, 220),
      tags: ep.keywords.slice(0, 4),
      addedAt: new Date().toISOString(),
    };
    updateActivePlan((p) => ({
      ...p,
      materials: [item, ...p.materials],
    }));
    onNotify(`已将《${ep.title}》加入当前规划「${activePlan.title}」的参考资料`);
  };

  const handleStartNewPerson = (role: PersonRole = 'guest') => {
    const blank = createPersonProfile({ name: '', role });
    setEditingPerson(blank);
    setPersonTagsDraft('');
    setTopView('people');
  };

  const handleSavePerson = () => {
    if (!editingPerson) return;
    if (!editingPerson.name.trim()) {
      onNotify('请输入主持人或嘉宾姓名');
      return;
    }
    const draftTags = personTagsDraft
      .split(/[,，、;；\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const mergedTags = Array.from(
      new Set([...(editingPerson.expertiseTags || []), ...draftTags])
    );
    const saved: PersonProfile = {
      ...editingPerson,
      name: editingPerson.name.trim(),
      expertiseTags: mergedTags,
      updatedAt: new Date().toISOString(),
    };
    setStudio((prev) => {
      const exists = prev.people.some((p) => p.id === saved.id);
      if (
        !exists &&
        entitlements.maxGuests > 0 &&
        prev.people.length >= entitlements.maxGuests
      ) {
        const msg = `Free 免费版嘉宾库最多保存 ${entitlements.maxGuests} 位人物，升级 Pro 创作版可解锁无限嘉宾档案`;
        onNotify(`🔒 ${msg}`);
        onRequestUpgrade?.(msg, 'plans');
        return prev;
      }
      return {
        ...prev,
        people: exists
          ? prev.people.map((p) => (p.id === saved.id ? saved : p))
          : [saved, ...prev.people],
      };
    });
    setEditingPerson(null);
    onNotify(`✅ 已保存${PERSON_ROLE_LABELS[saved.role]}「${saved.name}」`);
  };

  const handleDeletePerson = async (personId: string) => {
    const target = studio.people.find((p) => p.id === personId);
    const ok = await requestConfirm({
      title: '确认删除人物',
      message: `确定要从嘉宾/主持人库中删除「${target?.name || '未命名人物'}」吗？删除后将同步从相关策划单移除。`,
    });
    if (!ok) return;
    setStudio((prev) => ({
      ...prev,
      people: prev.people.filter((p) => p.id !== personId),
      plans: prev.plans.map((pl) => ({
        ...pl,
        hostIds: pl.hostIds.filter((id) => id !== personId),
        guestIds: pl.guestIds.filter((id) => id !== personId),
      })),
    }));
    if (editingPerson?.id === personId) {
      setEditingPerson(null);
    }
    onNotify('已从嘉宾库移除');
  };

  const handleImportPeopleFromProject = () => {
    const nextPeople = importPeopleFromTracks(studio.people, projectState.tracks);
    const addedCount = nextPeople.length - studio.people.length;
    setStudio((prev) => ({ ...prev, people: nextPeople }));
    if (addedCount > 0) {
      onNotify(`✅ 已从当前工程音轨导入 ${addedCount} 位主持人/嘉宾`);
    } else {
      onNotify('当前工程音轨人物已全部在库中，或尚未导入音轨');
    }
  };

  const handleCreateNewPlan = (overrideTemplateId?: string) => {
    if (entitlements.maxPlans > 0 && studio.plans.length >= entitlements.maxPlans) {
      const msg = `Free 免费版最多创建 ${entitlements.maxPlans} 个单集策划，升级 Pro 创作版可解锁无限单集策划`;
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    const defaultHostIds =
      activeShow && activeShow.hostIds.length > 0
        ? activeShow.hostIds
        : studio.people
            .filter((p) => p.role === 'host' || p.role === 'co_host')
            .slice(0, 2)
            .map((p) => p.id);

    const effectiveFilterId =
      overrideTemplateId !== undefined
        ? overrideTemplateId
        : planSeriesFilter !== ALL_TITLE_TEMPLATE_FILTER_ID
        ? planSeriesFilter
        : undefined;

    const targetTemplate =
      effectiveFilterId === NO_TITLE_TEMPLATE_ID
        ? null
        : effectiveFilterId
        ? showTitleTemplates.find((t) => t.id === effectiveFilterId) ?? showTitleTemplates[0] ?? null
        : showTitleTemplates[0] ?? null;

    const nextTitleTemplateId =
      effectiveFilterId === NO_TITLE_TEMPLATE_ID
        ? NO_TITLE_TEMPLATE_ID
        : targetTemplate
        ? targetTemplate.id
        : null;

    setStudio((prev) =>
      addPlanToState(prev, {
        title: '',
        titleTemplateId: nextTitleTemplateId,
        episodeNumber: targetTemplate
          ? inferNextEpisodeNumber(activePastEpisodes, rawShowPlans, targetTemplate)
          : null,
        showId: activeShow?.id,
        hostIds: defaultHostIds,
      })
    );
    setTopView('workspace');
    setWorkspaceSubView('plan');
  };

  const handleQuickAddPerson = () => {
    if (!quickAddRole || !activePlan) return;
    if (entitlements.maxGuests > 0 && studio.people.length >= entitlements.maxGuests) {
      const msg = `Free 免费版嘉宾库最多保存 ${entitlements.maxGuests} 位人物，升级 Pro 创作版可解锁无限嘉宾档案`;
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    const cleanName = quickAddName.trim();
    if (!cleanName) {
      onNotify(`请输入${quickAddRole === 'host' ? '主持人' : '嘉宾'}姓名`);
      return;
    }
    const created = createPersonProfile({
      name: cleanName,
      role: quickAddRole,
      title: quickAddTitle.trim(),
      bio: quickAddBio.trim(),
    });
    setStudio((prev) => ({
      ...prev,
      people: [created, ...prev.people],
      plans: prev.plans.map((p) => {
        if (p.id !== activePlan.id) return p;
        const nextHostIds =
          quickAddRole === 'host' && !p.hostIds.includes(created.id)
            ? [...p.hostIds, created.id]
            : p.hostIds;
        const nextGuestIds =
          quickAddRole === 'guest' && !p.guestIds.includes(created.id)
            ? [...p.guestIds, created.id]
            : p.guestIds;
        const nextGuestBg =
          quickAddRole === 'guest' && quickAddBio.trim() && !(p.guestBackground || '').trim()
            ? `${created.name}${created.title ? `（${created.title}）` : ''}：${quickAddBio.trim()}`
            : p.guestBackground;
        return {
          ...p,
          hostIds: nextHostIds,
          guestIds: nextGuestIds,
          guestBackground: nextGuestBg,
          updatedAt: new Date().toISOString(),
        };
      }),
    }));
    setQuickAddName('');
    setQuickAddTitle('');
    setQuickAddBio('');
    setQuickAddRole(null);
    onNotify(`✅ 已新增并选中${quickAddRole === 'host' ? '主持人' : '嘉宾'}「${created.name}」`);
  };

  const handleFillGuestBackgroundFromSelection = () => {
    if (!activePlan || selectedGuests.length === 0) {
      onNotify('请先在大纲表单中选择至少一位嘉宾');
      return;
    }
    const summary = selectedGuests
      .map((g) => {
        const header = [g.name, g.title, g.organization].filter(Boolean).join(' · ');
        const details = [g.bio, g.notableWorks ? `代表作：${g.notableWorks}` : '']
          .filter(Boolean)
          .join('；');
        return details ? `${header}：${details}` : header;
      })
      .filter(Boolean)
      .join('\n');
    updateActivePlan((prev) => ({
      ...prev,
      guestBackground: summary,
    }));
    onNotify('✅ 已从所选嘉宾档案带入背景');
  };

  const updateInterviewMap = (updater: (prevMap: InterviewMapData) => InterviewMapData) => {
    updateActivePlan((prev) => ({
      ...prev,
      interviewMap: updater(prev.interviewMap || { tracks: [], notes: '' }),
    }));
  };

  const handleAddBlankTopicSuggestion = () => {
    const newTopic: PlanTopicSuggestion = {
      id: `topic_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      title: '新切入方向',
      angle: '',
      audienceHook: '',
      differentiation: '',
    };
    updateActivePlan((prev) => ({
      ...prev,
      topicSuggestions: [...prev.topicSuggestions, newTopic],
    }));
    setEditingTopicId(newTopic.id);
  };

  const handleGenerateInterviewMapOnly = () => {
    if (!activePlan) return;
    if (!canUseModuleFeature(entitlements, 'ai_interview_map')) {
      const msg = '「AI 多主线采访地图」为 Pro 创作版及以上专属功能，升级后可自动生成多主线与支线采访路线图';
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    const generated = buildLocalInterviewMap({
      plan: activePlan,
      hosts: selectedHosts,
      guests: selectedGuests,
      questions: activePlan.questions,
      topicSuggestions: activePlan.topicSuggestions,
    });
    updateActivePlan((prev) => ({
      ...prev,
      interviewMap: generated,
    }));
    onNotify('🗺️ 已根据当前嘉宾背景、想法与问题生成多主线采访地图');
  };

  const handleAnalyzePlan = async () => {
    if (!activePlan) return;
    setAnalyzingPlan(true);
    try {
      let appliedCloud = false;
      const combinedIdea = [
        activePlan.initialIdea.trim(),
        (activePlan.guestBackground || '').trim()
          ? `【嘉宾背景】${(activePlan.guestBackground || '').trim()}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      try {
        const res = await runPythonSidecarAnalyzeEpisodePlan({
          planTitle: activePlan.title,
          initialIdea: combinedIdea,
          targetAudience: activePlan.targetAudience || '',
          estimatedDurationMin: activePlan.estimatedDurationMin ?? 60,
          show: studio.show,
          hosts: selectedHosts,
          guests: selectedGuests,
          pastEpisodes: activePastEpisodes,
          materials: activePlan.materials,
          projectState,
        });
        if (res.ok && res.analysis) {
          const a = res.analysis;
          const topics = (a.recommendedTopics || []).map((t, i) => ({
            id: `topic_${Date.now()}_${i}`,
            title: t.title || `推荐选题 ${i + 1}`,
            angle: t.angle || '',
            audienceHook: t.audienceHook || '',
            differentiation: t.differentiation || '',
          }));
          const questions: PlanQuestionItem[] = (a.questions || []).map((q, i) => ({
            id: `q_${Date.now()}_${i}`,
            stage:
              q.stage === 'warmup' ||
              q.stage === 'core' ||
              q.stage === 'counterpoint' ||
              q.stage === 'closing'
                ? q.stage
                : 'core',
            question: q.question || '',
            intent: q.intent || '',
            followUps: Array.isArray(q.followUps) ? q.followUps : [],
            estimatedMin: Number(q.estimatedMin) > 0 ? Number(q.estimatedMin) : 6,
            guestVisible: q.guestVisible !== false,
          }));
          const generatedMap = buildLocalInterviewMap({
            plan: activePlan,
            hosts: selectedHosts,
            guests: selectedGuests,
            questions: questions.length > 0 ? questions : activePlan.questions,
            topicSuggestions: topics.length > 0 ? topics : activePlan.topicSuggestions,
          });
          const nextPlanPatch: EpisodePlan = {
            ...activePlan,
            status: activePlan.status === 'draft' ? 'outlined' : activePlan.status,
            topicSuggestions: topics.length > 0 ? topics : activePlan.topicSuggestions,
            questions: questions.length > 0 ? questions : activePlan.questions,
            interviewMap: canUseModuleFeature(entitlements, 'ai_interview_map')
              ? generatedMap
              : activePlan.interviewMap,
            tips: {
              guestHighlights: a.guestHighlights || activePlan.tips.guestHighlights,
              pastEpisodeOverlapNotes:
                a.pastEpisodeOverlapNotes || activePlan.tips.pastEpisodeOverlapNotes,
              pacingTips: a.tips?.pacingTips || activePlan.tips.pacingTips,
              sensitiveAvoidances:
                a.tips?.sensitiveAvoidances || activePlan.tips.sensitiveAvoidances,
              breakthroughTechniques:
                a.tips?.breakthroughTechniques || activePlan.tips.breakthroughTechniques,
              hostDivisionTips:
                a.tips?.hostDivisionTips || activePlan.tips.hostDivisionTips,
            },
          };
          updateActivePlan(() => nextPlanPatch);
          appliedCloud = true;
          void onSavePlanToProject?.({
            plan: nextPlanPatch,
            hosts: selectedHosts,
            guests: selectedGuests,
          });
          onNotify(`✨ 已由 ${res.engine || '云端 AI'} 生成规划并自动保存到工程`);
        }
      } catch {
        // 回退本地规则生成
      }

      if (!appliedCloud) {
        const local = buildLocalEpisodePlanAnalysis({
          plan: activePlan,
          hosts: selectedHosts,
          guests: selectedGuests,
          pastEpisodes: activePastEpisodes,
        });
        const nextPlanPatch: EpisodePlan = {
          ...activePlan,
          status: activePlan.status === 'draft' ? 'outlined' : activePlan.status,
          topicSuggestions: local.topicSuggestions,
          questions: local.questions,
          interviewMap: canUseModuleFeature(entitlements, 'ai_interview_map')
            ? local.interviewMap
            : activePlan.interviewMap,
          tips: local.tips,
        };
        updateActivePlan(() => nextPlanPatch);
        void onSavePlanToProject?.({
          plan: nextPlanPatch,
          hosts: selectedHosts,
          guests: selectedGuests,
        });
        onNotify('✨ 已生成规划并自动保存到工程');
      }
    } finally {
      setAnalyzingPlan(false);
    }
  };

  const handleFetchMaterialUrlMeta = async () => {
    const url = matUrl.trim();
    if (!url) {
      onNotify('请先输入资料网页链接');
      return;
    }
    setFetchingUrlMeta(true);
    try {
      const res = await runPythonSidecarFetchUrlMeta(url);
      if (res.ok) {
        if (res.title && !matTitle.trim()) setMatTitle(res.title);
        if (res.summary && !matSummary.trim()) setMatSummary(res.summary);
        onNotify('✅ 已自动提取网页标题与摘要');
      } else {
        onNotify(`⚠️ 提取失败：${res.error || '无法读取该网页'}`);
      }
    } catch (err) {
      onNotify(`⚠️ 提取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFetchingUrlMeta(false);
    }
  };

  const handleAddMaterial = () => {
    if (!matTitle.trim() && !matUrl.trim()) {
      onNotify('请至少填写资料标题或链接');
      return;
    }
    const item: PlanMaterialItem = {
      id: `mat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      type: matType,
      title: matTitle.trim() || matUrl.trim(),
      url: matUrl.trim() || undefined,
      summary: matSummary.trim(),
      tags: [],
      addedAt: new Date().toISOString(),
    };
    updateActivePlan((prev) => ({
      ...prev,
      materials: [item, ...prev.materials],
    }));
    setMatTitle('');
    setMatUrl('');
    setMatSummary('');
    onNotify('✅ 已添加节目相关资料');
  };

  const handleAddBlankQuestion = (stage: PlanQuestionStage) => {
    const q: PlanQuestionItem = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      stage,
      question: '请填写访谈问题...',
      intent: '',
      followUps: [],
      estimatedMin: 6,
      guestVisible: true,
    };
    updateActivePlan((prev) => ({
      ...prev,
      questions: [...prev.questions, q],
    }));
    setEditingQuestionId(q.id);
  };

  const handleMoveQuestion = (questionId: string, dir: -1 | 1) => {
    if (!activePlan) return;
    const idx = activePlan.questions.findIndex((q) => q.id === questionId);
    if (idx < 0) return;
    const target = idx + dir;
    if (target < 0 || target >= activePlan.questions.length) return;
    const next = [...activePlan.questions];
    const [removed] = next.splice(idx, 1);
    next.splice(target, 0, removed);
    updateActivePlan((prev) => ({ ...prev, questions: next }));
  };

  const handleShareOutlineToCloud = async () => {
    if (!activePlan) return;
    const cleanUrl = cloudUrlDraft.trim().replace(/\/+$/, '');
    if (!cleanUrl) {
      onNotify('请先填写声裁云端服务地址（例如 https://your-site.pages.dev），或使用下方本地导出 HTML / 复制文案');
      return;
    }
    setCloudBaseUrl(cleanUrl);
    setSharingCloud(true);
    try {
      const speakers = [
        ...selectedHosts.map((h) => ({
          id: h.id,
          name: h.name,
          color: h.avatarColor,
          role: 'host',
        })),
        ...selectedGuests.map((g) => ({
          id: g.id,
          name: g.name,
          color: g.avatarColor,
          role: 'guest',
        })),
      ];
      const showTitle = activeShow?.title || studio.show?.title;
      const sections = buildGuestOutlineCloudSections(
        activePlan,
        selectedHosts,
        selectedGuests,
        showTitle
      );
      if (!canUseModuleFeature(entitlements, 'cloud_outline_share')) {
        const msg = '「嘉宾云端大纲分享」为 Pro 创作版及以上专属功能（Free 版可使用本地导出 Markdown / HTML）';
        onNotify(`🔒 ${msg}`);
        onRequestUpgrade?.(msg, 'plans');
        return;
      }
      const record = await shareEpisodeOutlineToCloud({
        planId: activePlan.id,
        title: (activePlan.selectedTopicTitle || '').trim() || activePlan.title,
        subtitle: `${showTitle || '播客节目'} · 嘉宾录制大纲`,
        speakers:
          speakers.length > 0
            ? speakers
            : [{ id: 'host', name: '主持人', color: '#3b82f6', role: 'host' }],
        sections,
      });
      updateActivePlan((prev) => ({
        ...prev,
        status: 'guest_shared',
        shareRecord: {
          shareUrl: record.shareUrl,
          shareId: record.shareId,
          updatedAt: record.updatedAt,
        },
      }));
      onNotify('✅ 嘉宾大纲云端链接已生成，可直接复制发给嘉宾！');
    } catch (err) {
      onNotify(`❌ 生成云端链接失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSharingCloud(false);
    }
  };

  const handleCopyOutline = async (kind: 'url' | 'txt' | 'md') => {
    if (!activePlan) return;
    const showTitle = activeShow?.title || studio.show?.title;
    let content = '';
    if (kind === 'url') {
      content = activePlan.shareRecord?.shareUrl || '';
    } else if (kind === 'txt') {
      content = formatGuestOutlinePlainText(
        activePlan,
        selectedHosts,
        selectedGuests,
        showTitle
      );
    } else {
      content = formatGuestOutlineMarkdown(
        activePlan,
        selectedHosts,
        selectedGuests,
        showTitle
      );
    }
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedOutlineKind(kind);
      window.setTimeout(() => setCopiedOutlineKind(null), 1800);
      onNotify(
        kind === 'url'
          ? '已复制嘉宾大纲链接'
          : kind === 'txt'
          ? '已复制微信纯文本嘉宾大纲'
          : '已复制 Markdown 嘉宾大纲'
      );
    } catch {
      onNotify('剪贴板写入失败，请手动复制');
    }
  };

  const handleDownloadOutlineHtml = () => {
    if (!activePlan) return;
    const showTitle = activeShow?.title || studio.show?.title;
    const html = buildGuestOutlineHtml(
      activePlan,
      selectedHosts,
      selectedGuests,
      showTitle
    );
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = (activePlan.selectedTopicTitle || activePlan.title || '嘉宾大纲').replace(
      /[\\/:*?"<>|]/g,
      '_'
    );
    a.download = `${safeTitle}_嘉宾录制大纲.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify('📄 已导出独立嘉宾大纲网页 (.html)，可直接发给嘉宾打开');
  };

  return (
    <div className="flex-1 min-w-0 h-full min-h-0 flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* 顶层并列导航栏 */}
      <header className="shrink-0 h-13 px-4 border-b border-zinc-800 bg-zinc-900/80 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {/* 顶层 Tab 1: 节目工作台 */}
          <button
            type="button"
            onClick={() => setTopView('workspace')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              topView === 'workspace'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>节目工作台</span>
          </button>

          {/* 顶层 Tab 2: 并列嘉宾库 */}
          <button
            type="button"
            onClick={() => setTopView('people')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              topView === 'people'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>嘉宾库</span>
            <span className="px-1.5 py-0.2 rounded-full bg-black/25 text-[10px] opacity-90">
              {studio.people.length}
            </span>
          </button>
        </div>

        {/* 右侧：云端同步状态 + 当前节目快速切换 + 创建节目 */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleSyncStudioToCloudNow(false)}
            className={`px-2.5 py-1 rounded-xl border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
              cloudSyncStatus === 'synced'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                : cloudSyncStatus === 'syncing'
                ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200'
                : cloudSyncStatus === 'error'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
            }`}
            title={
              cloudSyncStatus === 'offline'
                ? '未登录账号，当前规划仅保存在本地（登录后自动同步至云端）'
                : cloudSyncStatus === 'error'
                ? `云端同步失败：${cloudSyncError || '请检查网络或重新登录后点击重试'}`
                : cloudLastSyncedAt
                ? `已同步至云端（${new Date(cloudLastSyncedAt).toLocaleTimeString()}），点击立即同步`
                : '点击立即将节目规划同步至云端'
            }
          >
            {cloudSyncStatus === 'offline' ? (
              <CloudOff className="w-3.5 h-3.5" />
            ) : (
              <Cloud
                className={`w-3.5 h-3.5 ${
                  cloudSyncStatus === 'syncing' ? 'animate-pulse' : ''
                }`}
              />
            )}
            <span className="hidden md:inline">
              {cloudSyncStatus === 'syncing'
                ? '云端同步中'
                : cloudSyncStatus === 'synced'
                ? '云端已同步'
                : cloudSyncStatus === 'error'
                ? '云端同步失败'
                : '本地存储'}
            </span>
          </button>

          {shows.length > 0 && (
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-zinc-950 border border-zinc-800">
              <span className="text-[11px] text-zinc-500 shrink-0">当前节目:</span>
              <CustomSelect
                size="xs"
                value={activeShow?.id || ''}
                options={shows.map((s) => ({ value: s.id, label: s.title }))}
                onChange={(val) => {
                  if (val) handleSelectShow(val);
                }}
                className="border-0 bg-transparent px-1 py-0 text-xs font-semibold max-w-[180px]"
                menuMinWidth={240}
                align="right"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => setCreateShowModalOpen(true)}
            className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>创建节目</span>
          </button>
        </div>
      </header>

      {/* 主体区域 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 视图 A: 并列全局嘉宾库 */}
        {topView === 'people' && (
          <main className="flex-1 min-w-0 h-full overflow-y-auto p-6">
            <div className="max-w-5xl mx-auto space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-bold text-zinc-100 flex items-center gap-2">
                    <Users className="w-5 h-5 text-emerald-400" />
                    <span>主播与嘉宾库</span>
                  </h1>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handleImportPeopleFromProject}
                    className="px-3 py-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer"
                  >
                    从当前音轨导入
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStartNewPerson('guest')}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>注册嘉宾</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStartNewPerson('host')}
                    className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>注册主播</span>
                  </button>
                </div>
              </div>

              {editingPerson && (
                <div className="p-5 rounded-2xl border border-emerald-500/40 bg-zinc-900/90 space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-3 flex-wrap">
                      <h2 className="text-sm font-bold text-zinc-100">
                        {studio.people.some((p) => p.id === editingPerson.id)
                          ? '编辑人物档案'
                          : `注册新${PERSON_ROLE_LABELS[editingPerson.role]}`}
                      </h2>
                      <div className="inline-flex items-center rounded-lg bg-zinc-950 border border-zinc-800 p-0.5">
                        {(
                          [
                            { value: 'guest', label: '嘉宾' },
                            { value: 'host', label: '主播' },
                          ] as const
                        ).map((opt) => {
                          const active =
                            (editingPerson.role === 'co_host' ? 'host' : editingPerson.role) ===
                            opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() =>
                                setEditingPerson({ ...editingPerson, role: opt.value })
                              }
                              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition ${
                                active
                                  ? opt.value === 'guest'
                                    ? 'bg-emerald-600 text-white shadow-xs'
                                    : 'bg-blue-600 text-white shadow-xs'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditingPerson(null)}
                      className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">姓名 *</label>
                      <input
                        type="text"
                        value={editingPerson.name}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, name: e.target.value })
                        }
                        placeholder="例如：张小北 / 李明"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        昵称（优先在 Shownotes 显示）
                      </label>
                      <input
                        type="text"
                        value={editingPerson.nickname || ''}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, nickname: e.target.value })
                        }
                        placeholder="选填；有昵称时优先显示"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">所属机构 / 播客</label>
                      <input
                        type="text"
                        value={editingPerson.organization}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, organization: e.target.value })
                        }
                        placeholder="公司、工作室或主理节目"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">头衔 / 职位</label>
                      <input
                        type="text"
                        value={editingPerson.title}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, title: e.target.value })
                        }
                        placeholder="例如：联合创始人 / 研究员"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                  </div>

                  {/* 人物标签多标签输入表单（支持拖拽排序） */}
                  <div className="space-y-1.5">
                    <label className="block text-[11px] text-zinc-400">人物标签</label>
                    <div className="p-2 rounded-lg bg-zinc-950 border border-zinc-700 focus-within:border-emerald-500 flex flex-wrap items-center gap-1.5">
                      {(editingPerson.expertiseTags || []).map((tag, tagIdx) => (
                        <span
                          key={tag}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', String(tagIdx));
                            e.dataTransfer.effectAllowed = 'move';
                            setDraggedPersonTagIdx(tagIdx);
                          }}
                          onDragEnter={(e) => {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const rawFrom = e.dataTransfer.getData('text/plain');
                            const fromIdx =
                              draggedPersonTagIdx !== null
                                ? draggedPersonTagIdx
                                : rawFrom !== ''
                                ? Number(rawFrom)
                                : NaN;
                            if (Number.isNaN(fromIdx) || fromIdx < 0 || fromIdx === tagIdx) {
                              setDraggedPersonTagIdx(null);
                              return;
                            }
                            const nextTags = [...(editingPerson.expertiseTags || [])];
                            const [moved] = nextTags.splice(fromIdx, 1);
                            if (moved !== undefined) {
                              nextTags.splice(tagIdx, 0, moved);
                              setEditingPerson({
                                ...editingPerson,
                                expertiseTags: nextTags,
                              });
                            }
                            setDraggedPersonTagIdx(null);
                          }}
                          onDragEnd={() => setDraggedPersonTagIdx(null)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] text-emerald-200 cursor-grab active:cursor-grabbing transition ${
                            draggedPersonTagIdx === tagIdx ? 'opacity-50 scale-95' : ''
                          }`}
                          title="拖动调整顺序"
                        >
                          <GripVertical className="w-2.5 h-2.5 text-emerald-300/60 pointer-events-none" />
                          <span>{tag}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingPerson({
                                ...editingPerson,
                                expertiseTags: (editingPerson.expertiseTags || []).filter(
                                  (t) => t !== tag
                                ),
                              })
                            }
                            className="text-emerald-300/70 hover:text-white cursor-pointer"
                            title="移除标签"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        value={personTagsDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (/[,，、;；]$/.test(val)) {
                            const newTag = val.slice(0, -1).trim();
                            if (
                              newTag &&
                              !(editingPerson.expertiseTags || []).includes(newTag)
                            ) {
                              setEditingPerson({
                                ...editingPerson,
                                expertiseTags: [...(editingPerson.expertiseTags || []), newTag],
                              });
                            }
                            setPersonTagsDraft('');
                          } else {
                            setPersonTagsDraft(val);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const newTag = personTagsDraft.trim();
                            if (
                              newTag &&
                              !(editingPerson.expertiseTags || []).includes(newTag)
                            ) {
                              setEditingPerson({
                                ...editingPerson,
                                expertiseTags: [...(editingPerson.expertiseTags || []), newTag],
                              });
                            }
                            setPersonTagsDraft('');
                          } else if (
                            e.key === 'Backspace' &&
                            !personTagsDraft &&
                            (editingPerson.expertiseTags || []).length > 0
                          ) {
                            setEditingPerson({
                              ...editingPerson,
                              expertiseTags: (editingPerson.expertiseTags || []).slice(0, -1),
                            });
                          }
                        }}
                        placeholder={
                          (editingPerson.expertiseTags || []).length === 0
                            ? '例如：AI 产品、出海增长、内容创业（按回车添加）'
                            : '继续输入标签...'
                        }
                        className="flex-1 min-w-[140px] bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none py-0.5 px-1"
                      />
                      {personTagsDraft.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            const newTag = personTagsDraft.trim();
                            if (
                              newTag &&
                              !(editingPerson.expertiseTags || []).includes(newTag)
                            ) {
                              setEditingPerson({
                                ...editingPerson,
                                expertiseTags: [...(editingPerson.expertiseTags || []), newTag],
                              });
                            }
                            setPersonTagsDraft('');
                          }}
                          className="px-2 py-0.5 rounded bg-emerald-600/25 border border-emerald-500/40 text-[10.5px] text-emerald-200 hover:bg-emerald-600/40 cursor-pointer"
                        >
                          + 添加
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
                    <div className="lg:col-span-6">
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        个人简介（AI 将基于此分析选题与提问，并用于 Shownotes）
                      </label>
                      <textarea
                        rows={5}
                        value={editingPerson.bio}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, bio: e.target.value })
                        }
                        placeholder="过往经历、核心观点、近期动态或反差经历..."
                        className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>

                    <div className="lg:col-span-3 space-y-1.5">
                      <label className="block text-[11px] text-zinc-400">
                        头像（图片）
                      </label>
                      <div className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 space-y-2">
                        {editingPerson.avatarUrl ? (
                          <div className="flex items-center gap-2.5">
                            <img
                              src={editingPerson.avatarUrl}
                              alt={editingPerson.nickname || editingPerson.name || '头像'}
                              className="w-12 h-12 rounded-full object-cover border border-zinc-700 shrink-0"
                            />
                            <div className="flex flex-col gap-1 min-w-0 flex-1">
                              <label className="px-2 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[10.5px] text-zinc-200 text-center cursor-pointer">
                                更换头像
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (!file) return;
                                    void uploadImageToCloud(file, {
                                      maxDim: 256,
                                      token: loadAccountSession()?.token,
                                    })
                                      .then((url) => {
                                        setEditingPerson((prev) =>
                                          prev ? { ...prev, avatarUrl: url } : prev
                                        );
                                        onNotify('✅ 头像已上传');
                                      })
                                      .catch((err) => {
                                        onNotify(`❌ 头像上传失败：${err instanceof Error ? err.message : String(err)}`);
                                      });
                                  }}
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingPerson({ ...editingPerson, avatarUrl: '' })
                                }
                                className="px-2 py-1 rounded-md border border-zinc-800 hover:border-rose-500/40 text-[10.5px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                              >
                                移除
                              </button>
                            </div>
                          </div>
                        ) : (
                          <label className="flex flex-col items-center justify-center py-2.5 px-2 rounded-lg border border-dashed border-zinc-700 hover:border-indigo-500/60 bg-zinc-900/40 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer transition">
                            <span>上传头像</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (!file) return;
                                void uploadImageToCloud(file, {
                                  maxDim: 256,
                                  token: loadAccountSession()?.token,
                                })
                                  .then((url) => {
                                    setEditingPerson((prev) =>
                                      prev ? { ...prev, avatarUrl: url } : prev
                                    );
                                    onNotify('✅ 头像已上传');
                                  })
                                  .catch((err) => {
                                    onNotify(`❌ 头像上传失败：${err instanceof Error ? err.message : String(err)}`);
                                  });
                              }}
                            />
                          </label>
                        )}
                        <input
                          type="text"
                          value={editingPerson.avatarUrl || ''}
                          onChange={(e) =>
                            setEditingPerson({ ...editingPerson, avatarUrl: e.target.value })
                          }
                          placeholder="或粘贴头像 URL..."
                          className="w-full px-2 py-1 rounded-md bg-zinc-900 border border-zinc-800 text-[10.5px] text-zinc-300"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-3 space-y-1.5">
                      <label className="block text-[11px] text-zinc-400">
                        个人海报（图片）
                      </label>
                      <div className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 space-y-2">
                        {editingPerson.posterUrl ? (
                          <div className="flex items-center gap-2.5">
                            <img
                              src={editingPerson.posterUrl}
                              alt={editingPerson.nickname || editingPerson.name || '个人海报'}
                              className="w-12 h-12 rounded-lg object-cover border border-zinc-700 shrink-0"
                            />
                            <div className="flex flex-col gap-1 min-w-0 flex-1">
                              <label className="px-2 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[10.5px] text-zinc-200 text-center cursor-pointer">
                                更换海报
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (!file) return;
                                    void uploadImageToCloud(file, {
                                      maxDim: 720,
                                      token: loadAccountSession()?.token,
                                    })
                                      .then((url) => {
                                        setEditingPerson((prev) =>
                                          prev ? { ...prev, posterUrl: url } : prev
                                        );
                                        onNotify('✅ 个人海报已上传');
                                      })
                                      .catch((err) => {
                                        onNotify(`❌ 海报上传失败：${err instanceof Error ? err.message : String(err)}`);
                                      });
                                  }}
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingPerson({ ...editingPerson, posterUrl: '' })
                                }
                                className="px-2 py-1 rounded-md border border-zinc-800 hover:border-rose-500/40 text-[10.5px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                              >
                                移除
                              </button>
                            </div>
                          </div>
                        ) : (
                          <label className="flex flex-col items-center justify-center py-2.5 px-2 rounded-lg border border-dashed border-zinc-700 hover:border-indigo-500/60 bg-zinc-900/40 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer transition">
                            <span>上传个人海报</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (!file) return;
                                void uploadImageToCloud(file, {
                                  maxDim: 720,
                                  token: loadAccountSession()?.token,
                                })
                                  .then((url) => {
                                    setEditingPerson((prev) =>
                                      prev ? { ...prev, posterUrl: url } : prev
                                    );
                                    onNotify('✅ 个人海报已上传');
                                  })
                                  .catch((err) => {
                                    onNotify(`❌ 海报上传失败：${err instanceof Error ? err.message : String(err)}`);
                                  });
                              }}
                            />
                          </label>
                        )}
                        <input
                          type="text"
                          value={editingPerson.posterUrl || ''}
                          onChange={(e) =>
                            setEditingPerson({ ...editingPerson, posterUrl: e.target.value })
                          }
                          placeholder="或粘贴海报 URL..."
                          className="w-full px-2 py-1 rounded-md bg-zinc-900 border border-zinc-800 text-[10.5px] text-zinc-300"
                        />
                      </div>
                    </div>
                  </div>

                  {/* 微信（独立字段，不与其他自媒体混同） */}
                  <div className="space-y-1.5">
                    <label className="block text-[11px] text-zinc-400">
                      微信号（独立字段，同步至 Shownotes 后永远优先显示在名字后面，不与自媒体混同）
                    </label>
                    <input
                      type="text"
                      value={editingPerson.contact || ''}
                      onChange={(e) =>
                        setEditingPerson({ ...editingPerson, contact: e.target.value })
                      }
                      placeholder="例如：wx_chenmo（选填）"
                      className="w-full sm:w-80 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  {/* 社交媒体（支持多个/支持链接） */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-start gap-2.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() =>
                          setEditingPerson({
                            ...editingPerson,
                            socialAccounts: [
                              ...(editingPerson.socialAccounts || []),
                              { platform: '', handle: '', url: '' },
                            ],
                          })
                        }
                        className="px-2.5 py-1 rounded-md border border-blue-500/40 bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        <span>添加社交媒体</span>
                      </button>
                      <label className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                        <Link2 className="w-3.5 h-3.5 text-blue-400" />
                        <span>社交媒体（支持多个账号与主页链接，同步至 Shownotes）</span>
                      </label>
                    </div>
                    {(editingPerson.socialAccounts || []).length === 0 ? (
                      <div className="px-3 py-2 rounded-lg border border-dashed border-zinc-800 text-[11px] text-zinc-500">
                        暂无社交媒体账号，点击左侧「添加社交媒体」可添加多个平台与链接
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {(editingPerson.socialAccounts || []).map((acc, accIdx) => (
                          <div
                            key={accIdx}
                            className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                          >
                            <input
                              type="text"
                              value={acc.platform}
                              onChange={(e) => {
                                const next = [...(editingPerson.socialAccounts || [])];
                                next[accIdx] = { ...next[accIdx], platform: e.target.value };
                                setEditingPerson({ ...editingPerson, socialAccounts: next });
                              }}
                              placeholder="平台（如 即刻/小红书/X）"
                              className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                            />
                            <input
                              type="text"
                              value={acc.handle}
                              onChange={(e) => {
                                const next = [...(editingPerson.socialAccounts || [])];
                                next[accIdx] = { ...next[accIdx], handle: e.target.value };
                                setEditingPerson({ ...editingPerson, socialAccounts: next });
                              }}
                              placeholder="账号名 / @handle"
                              className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                            />
                            <input
                              type="url"
                              value={acc.url || ''}
                              onChange={(e) => {
                                const next = [...(editingPerson.socialAccounts || [])];
                                next[accIdx] = { ...next[accIdx], url: e.target.value };
                                setEditingPerson({ ...editingPerson, socialAccounts: next });
                              }}
                              placeholder="主页链接 https://..."
                              className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await requestConfirm({
                                  title: '确认删除社交账号',
                                  message: '确定要删除这条社交账号记录吗？',
                                });
                                if (!ok) return;
                                const next = (editingPerson.socialAccounts || []).filter(
                                  (_, i) => i !== accIdx
                                );
                                setEditingPerson({ ...editingPerson, socialAccounts: next });
                              }}
                              className="sm:col-span-1 p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer flex items-center justify-center"
                              title="删除此社交账号"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] text-amber-300/90 mb-1">
                      采访备注（仅内部可见，不展示给嘉宾和 Shownotes）
                    </label>
                    <textarea
                      rows={2}
                      value={editingPerson.notes}
                      onChange={(e) =>
                        setEditingPerson({ ...editingPerson, notes: e.target.value })
                      }
                      placeholder="沟通禁忌、风格偏好、内部对接备忘（不会导出到大纲或 Shownotes）"
                      className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingPerson(null)}
                      className="px-3 py-1.5 rounded-lg border border-zinc-700 text-xs text-zinc-300 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleSavePerson}
                      className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      保存人物档案
                    </button>
                  </div>
                </div>
              )}

              {/* 筛选栏 */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  {(['all', 'host', 'guest'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setPeopleFilter(f)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                        peopleFilter === f
                          ? 'bg-zinc-800 text-white border border-zinc-600'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {f === 'all' ? '全部' : f === 'host' ? '主持人/主播' : '嘉宾'}
                    </button>
                  ))}
                </div>
                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={peopleSearch}
                    onChange={(e) => setPeopleSearch(e.target.value)}
                    placeholder="搜索姓名、机构或标签..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-100"
                  />
                </div>
              </div>

              {filteredPeople.length === 0 ? (
                <div className="p-10 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                  嘉宾库暂无记录，请点击右上角「注册主持人」或「注册嘉宾」。
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredPeople.map((person) => (
                    <div
                      key={person.id}
                      onContextMenu={(e) => {
                        const items: ContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-person-${person.id}`,
                            label: `${person.name} · ${PERSON_ROLE_LABELS[person.role]}`,
                          },
                          {
                            type: 'action',
                            id: 'person-edit',
                            label: '编辑资料…',
                            icon: FileText,
                            tone: 'primary',
                            onSelect: () => {
                              setEditingPerson(person);
                              setPersonTagsDraft(person.expertiseTags.join('、'));
                            },
                          },
                          {
                            type: 'action',
                            id: 'person-copy-bio',
                            label: '复制人物简介',
                            icon: Copy,
                            onSelect: () => {
                              const text = [
                                `${person.name}（${PERSON_ROLE_LABELS[person.role]}）`,
                                [person.title, person.organization].filter(Boolean).join(' @ '),
                                person.bio,
                              ]
                                .filter(Boolean)
                                .join('\n');
                              void copyTextToClipboard(text).then((ok) => {
                                if (ok) onNotify(`已复制「${person.name}」的简介`);
                              });
                            },
                          },
                          { type: 'separator', id: 'sep-person-1' },
                          {
                            type: 'action',
                            id: 'person-del',
                            label: '删除人物',
                            icon: Trash2,
                            tone: 'danger',
                            onSelect: () => handleDeletePerson(person.id),
                          },
                        ];
                        openContextMenuFromEvent(e, items);
                      }}
                      className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            {person.avatarUrl ? (
                              <img
                                src={person.avatarUrl}
                                alt={person.nickname || person.name}
                                className="w-10 h-10 rounded-full object-cover border border-zinc-700 shrink-0"
                              />
                            ) : (
                              <div
                                style={{ backgroundColor: person.avatarColor }}
                                className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                              >
                                {person.name.slice(0, 1)}
                              </div>
                            )}
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-zinc-100">
                                  {person.name}
                                </span>
                                {person.nickname && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] text-indigo-200">
                                    昵称: {person.nickname}
                                  </span>
                                )}
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-800 text-zinc-300">
                                  {PERSON_ROLE_LABELS[person.role]}
                                </span>
                              </div>
                              <div className="text-[11px] text-zinc-400">
                                {[person.title, person.organization].filter(Boolean).join(' @ ') ||
                                  '未填写头衔/机构'}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPerson(person);
                                setPersonTagsDraft('');
                              }}
                              className="px-2 py-1 rounded-md border border-zinc-700 text-[11px] text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeletePerson(person.id)}
                              className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                              title="删除"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {person.bio && (
                          <p className="text-xs text-zinc-300 line-clamp-3 leading-relaxed">
                            {person.bio}
                          </p>
                        )}
                        {person.expertiseTags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {person.expertiseTags.map((tag) => (
                              <span
                                key={tag}
                                className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-300"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </main>
        )}

        {/* 无节目时的空状态引导 */}
        {topView === 'workspace' && !activeShow && (
          <main className="flex-1 min-w-0 h-full overflow-y-auto p-6">
            <PlanningShowSelector
              shows={shows}
              activeShowId={null}
              plans={studio.plans}
              onSelectShow={handleSelectShow}
              onOpenCreateShow={() => setCreateShowModalOpen(true)}
              onDeleteShow={handleDeleteShow}
            />
            {onOpenProjectFilePath && (
              <div className="max-w-5xl mx-auto mt-6">
                <RecentProjectsSection
                  recentProjects={recentProjects}
                  onOpenProjectFilePath={onOpenProjectFilePath}
                  onRemoveRecentProject={onRemoveRecentProject}
                  onClearRecentProjects={onClearRecentProjects}
                  onNotify={onNotify}
                />
              </div>
            )}
          </main>
        )}

        {/* 视图 C: 当前节目工作台 */}
        {topView === 'workspace' && activeShow && (
          <>
            {/* 左侧导航与规划单列表 */}
            <aside className="w-72 shrink-0 border-r border-zinc-800 bg-zinc-900/70 flex flex-col min-h-0">
              {/* 当前节目概览卡片 */}
              <div className="p-3 border-b border-zinc-800 space-y-2.5">
                <div className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 flex items-center gap-2.5">
                  {activeShow.coverUrl ? (
                    <img
                      src={activeShow.coverUrl}
                      alt={activeShow.title}
                      className="w-10 h-10 rounded-lg object-cover shrink-0 border border-zinc-700"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                      <Radio className="w-5 h-5" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-zinc-100 truncate">
                      {activeShow.title}
                    </div>
                    <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                      {activeShow.source === 'rss' || activeShow.rssUrl
                        ? `RSS · ${activePastEpisodes.length} 期往期`
                        : '全新策划节目'}
                    </div>
                  </div>
                </div>

                {/* 节目内子导航 */}
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setWorkspaceSubView('calendar')}
                    className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                      workspaceSubView === 'calendar'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <CalendarIcon className="w-4 h-4" />
                      <span>节目日历</span>
                    </span>
                    <span className="text-[11px] opacity-80">
                      {activePastEpisodes.length + showPlans.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setWorkspaceSubView('rss')}
                    className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                      workspaceSubView === 'rss'
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Rss className="w-4 h-4" />
                      <span>节目 RSS 与过往单集</span>
                    </span>
                    <span className="text-[11px] opacity-80">
                      {pastShowPlans.length + activePastEpisodes.length}
                    </span>
                  </button>

                  {onOpenProjectFilePath && (
                    <button
                      type="button"
                      onClick={() => setWorkspaceSubView('projects')}
                      className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                        workspaceSubView === 'projects'
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <History className="w-4 h-4" />
                        <span>近期编辑工程</span>
                      </span>
                      <span className="text-[11px] opacity-80">{recentProjects.length}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 策划单列表 */}
              <div className="p-3 flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  节目策划单
                </span>
                <div className="flex items-center gap-1">
                  <div className="relative" ref={sortMenuRef}>
                    <button
                      type="button"
                      onClick={() => setPlanSortMenuOpen((v) => !v)}
                      disabled={showPlans.length <= 1}
                      className={`p-1 rounded-md border text-[11px] flex items-center gap-0.5 transition ${
                        showPlans.length <= 1
                          ? 'border-zinc-800/60 text-zinc-600 cursor-not-allowed'
                          : planSortMenuOpen
                          ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-200 cursor-pointer'
                          : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 cursor-pointer'
                      }`}
                      title="排序策划单（也支持按住卡片左侧把手上下拖动）"
                    >
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                    {planSortMenuOpen &&
                      createPortal(
                        <div
                          ref={sortMenuPanelRef}
                          style={{ top: sortMenuPos.top, left: sortMenuPos.left }}
                          className="fixed z-[9999] w-56 max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-md shadow-2xl py-1 text-[11px]"
                        >
                        <div className="px-2.5 py-1 text-[10px] font-semibold text-zinc-500 border-b border-zinc-800">
                          快捷排序（可拖拽微调）
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('smart_urgency')}
                          className="w-full text-left px-2.5 py-1.5 text-amber-200 hover:bg-amber-500/15 cursor-pointer border-b border-zinc-800/80"
                          title="根据距下阶段预订时间与各工序耗时（剪辑最耗时、对稿预留剪辑、提纲提前打磨、Shownotes较快）智能排序"
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            <Sparkles className="w-3 h-3 text-amber-300 shrink-0" />
                            <span>智能排序（按紧急程度）</span>
                          </div>
                          <div className="text-[10px] text-zinc-400 mt-0.5 pl-4.5 leading-tight">
                            综合排期与剪辑/提纲/Shownotes耗时
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('schedule_asc')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按排期时间（近 → 远）
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('schedule_desc')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按排期时间（远 → 近）
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('episode_asc')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按期号序号（小 → 大）
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('episode_desc')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按期号序号（大 → 小）
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('stage')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按生命周期阶段
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSortPlans('created_desc')}
                          className="w-full text-left px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          按创建时间（新 → 旧）
                        </button>
                        <div className="my-1 border-t border-zinc-800" />
                        <button
                          type="button"
                          onClick={() => handleAutoNumberPlansByOrder(1)}
                          className="w-full text-left px-2.5 py-1.5 text-indigo-300 hover:bg-indigo-500/15 cursor-pointer flex items-center gap-1.5"
                        >
                          <Wand2 className="w-3 h-3" />
                          <span>按当前顺序从 #1 重编号</span>
                        </button>
                        {filterSuggestedEpisodeNumber > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleAutoNumberPlansByOrder(filterSuggestedEpisodeNumber)
                            }
                            className="w-full text-left px-2.5 py-1.5 text-emerald-300 hover:bg-emerald-500/15 cursor-pointer flex items-center gap-1.5"
                          >
                            <Wand2 className="w-3 h-3" />
                            <span>从 #{filterSuggestedEpisodeNumber} 顺延编号</span>
                          </button>
                        )}
                      </div>,
                        document.body
                      )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCreateNewPlan()}
                    className="px-2 py-1 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新建规划</span>
                  </button>
                </div>
              </div>

              {showTitleTemplates.length > 0 && (
                <div className="px-3 pb-2 flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setPlanSeriesFilter(ALL_TITLE_TEMPLATE_FILTER_ID)}
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer ${
                      planSeriesFilter === ALL_TITLE_TEMPLATE_FILTER_ID
                        ? 'bg-indigo-600/25 border-indigo-500/70 text-indigo-100'
                        : 'bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                    }`}
                  >
                    全部 ({showPlans.length})
                  </button>
                  {showTitleTemplates.map((tpl) => {
                    const count = planSeriesCounts.byTemplateId[tpl.id] || 0;
                    const active = planSeriesFilter === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setPlanSeriesFilter(tpl.id)}
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer max-w-full truncate ${
                          active
                            ? 'bg-indigo-600/25 border-indigo-500/70 text-indigo-100'
                            : 'bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                        }`}
                        title={tpl.template}
                      >
                        {tpl.name || '未命名系列'} ({count})
                      </button>
                    );
                  })}
                  {(planSeriesCounts.unassigned > 0 ||
                    planSeriesFilter === NO_TITLE_TEMPLATE_ID) && (
                    <button
                      type="button"
                      onClick={() => setPlanSeriesFilter(NO_TITLE_TEMPLATE_ID)}
                      className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer ${
                        planSeriesFilter === NO_TITLE_TEMPLATE_ID
                          ? 'bg-zinc-700/60 border-zinc-500 text-zinc-100'
                          : 'bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                      }`}
                    >
                      无系列 ({planSeriesCounts.unassigned})
                    </button>
                  )}
                </div>
              )}

              <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
                {filteredShowPlans.length === 0 && showPlans.length > 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-2.5">
                    <div className="text-[11px] text-zinc-400">
                      当前专辑系列下暂无策划单
                    </div>
                    <div className="flex items-center justify-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleCreateNewPlan(planSeriesFilter)}
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer"
                      >
                        新建该系列规划
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlanSeriesFilter(ALL_TITLE_TEMPLATE_FILTER_ID)}
                        className="px-2.5 py-1 rounded-lg border border-zinc-700 hover:border-zinc-600 text-zinc-300 text-[11px] cursor-pointer"
                      >
                        查看全部
                      </button>
                    </div>
                  </div>
                ) : (
                  filteredShowPlans.map((pl, plIdx) => {
                  const isActive = activePlan?.id === pl.id && workspaceSubView === 'plan';
                  const displayTitle = getPlanFormattedTitle(pl, activeShow);
                  const plEffectiveTpl = getPlanEffectiveTemplate(pl, activeShow);
                  const plLinkedPath = pl.linkedProjectPath?.trim() || '';
                  const plLinkedProj =
                    projectState.linkedPlanId === pl.id ||
                    (plLinkedPath && projectState.projectFilePath === plLinkedPath)
                      ? projectState
                      : plLinkedPath
                      ? parsedProjectCacheRef.current.get(plLinkedPath)
                      : studio.activePlanId === pl.id
                      ? loadedLinkedProject
                      : undefined;
                  const stageBadge = computePlanSidebarStageBadge(pl, plLinkedProj);
                  const urgency = assessPlanUrgency(pl, plLinkedProj);
                  const isBeingDragged = planDragState?.active && planDragState.planId === pl.id;
                  const isDropBefore =
                    planDragState?.active &&
                    planDragState.targetPlanId === pl.id &&
                    planDragState.position === 'before';
                  const isDropAfter =
                    planDragState?.active &&
                    planDragState.targetPlanId === pl.id &&
                    planDragState.position === 'after';
                  return (
                    <div
                      key={pl.id}
                      data-plan-sort-id={pl.id}
                      onClick={() => {
                        if (suppressPlanClickRef.current) return;
                        setStudio((prev) => ({ ...prev, activePlanId: pl.id }));
                        setWorkspaceSubView('plan');
                      }}
                      onContextMenu={(e) => {
                        const planGuests = studio.people.filter((p) =>
                          pl.guestIds.includes(p.id)
                        );
                        const planHosts = studio.people.filter((p) =>
                          pl.hostIds.includes(p.id)
                        );
                        const items: ContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-plan-${pl.id}`,
                            label: `策划 · ${displayTitle}`,
                          },
                          {
                            type: 'action',
                            id: 'plan-open',
                            label: '打开此策划',
                            icon: FileText,
                            tone: 'primary',
                            onSelect: () => {
                              setStudio((prev) => ({ ...prev, activePlanId: pl.id }));
                              setWorkspaceSubView('plan');
                            },
                          },
                          {
                            type: 'submenu',
                            id: 'plan-copy-outline',
                            label: '复制嘉宾大纲',
                            icon: Copy,
                            items: [
                              {
                                type: 'action',
                                id: 'plan-copy-md',
                                label: '复制 Markdown 大纲',
                                onSelect: () => {
                                  const md = formatGuestOutlineMarkdown(pl, planHosts, planGuests);
                                  void copyTextToClipboard(md).then((ok) => {
                                    if (ok) onNotify('已复制 Markdown 格式嘉宾大纲');
                                  });
                                },
                              },
                              {
                                type: 'action',
                                id: 'plan-copy-txt',
                                label: '复制纯文本大纲',
                                onSelect: () => {
                                  const txt = formatGuestOutlinePlainText(pl, planHosts, planGuests);
                                  void copyTextToClipboard(txt).then((ok) => {
                                    if (ok) onNotify('已复制纯文本嘉宾大纲');
                                  });
                                },
                              },
                            ],
                          },
                        ];
                        if (onSyncPlanToPublish) {
                          items.push({
                            type: 'action',
                            id: 'plan-sync-pub',
                            label: '同步嘉宾与资料到发布台',
                            icon: Send,
                            tone: 'emerald',
                            onSelect: () =>
                              onSyncPlanToPublish({
                                plan: pl,
                                hosts: planHosts,
                                guests: planGuests,
                              }),
                          });
                        }
                        if (filteredShowPlans.length > 1) {
                          items.push({ type: 'separator', id: 'sep-plan-sort' });
                          if (plIdx > 0) {
                            items.push({
                              type: 'action',
                              id: 'plan-move-up',
                              label: '上移一位',
                              icon: ArrowUp,
                              onSelect: () => handleMovePlanInList(pl.id, 'up'),
                            });
                            items.push({
                              type: 'action',
                              id: 'plan-move-top',
                              label: '移至顶部',
                              icon: ArrowUp,
                              onSelect: () => handleMovePlanInList(pl.id, 'top'),
                            });
                          }
                          if (plIdx < filteredShowPlans.length - 1) {
                            items.push({
                              type: 'action',
                              id: 'plan-move-down',
                              label: '下移一位',
                              icon: ArrowDown,
                              onSelect: () => handleMovePlanInList(pl.id, 'down'),
                            });
                          }
                          items.push({ type: 'separator', id: 'sep-plan-1' });
                          items.push({
                            type: 'action',
                            id: 'plan-del',
                            label: '删除此策划',
                            icon: Trash2,
                            tone: 'danger',
                            onSelect: async () => {
                              const ok = await requestConfirm({
                                title: '确认删除策划单',
                                message: `确定要删除策划「${displayTitle}」吗？该操作不可恢复。`,
                              });
                              if (!ok) return;
                              setStudio((prev) => {
                                const restAll = prev.plans.filter((x) => x.id !== pl.id);
                                const restForShow = restAll.filter(
                                  (x) => !x.showId || x.showId === activeShow.id
                                );
                                return {
                                  ...prev,
                                  plans: restAll,
                                  activePlanId:
                                    prev.activePlanId === pl.id
                                      ? restForShow[0]?.id || null
                                      : prev.activePlanId,
                                };
                              });
                            },
                          });
                        }
                        openContextMenuFromEvent(e, items);
                      }}
                      className={`group relative p-2.5 rounded-xl border transition cursor-pointer ${
                        isActive
                          ? 'bg-indigo-500/15 border-indigo-500/50'
                          : 'bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700'
                      } ${isBeingDragged ? 'opacity-45 scale-[0.98]' : ''} ${
                        isDropBefore
                          ? 'border-t-2 border-t-indigo-400'
                          : isDropAfter
                          ? 'border-b-2 border-b-indigo-400'
                          : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex items-start gap-1.5 min-w-0 flex-1">
                          {filteredShowPlans.length > 1 && (
                            <button
                              type="button"
                              onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                setPlanDragState({
                                  planId: pl.id,
                                  title: displayTitle,
                                  startY: e.clientY,
                                  currentY: e.clientY,
                                  active: false,
                                  targetPlanId: null,
                                  position: 'before',
                                });
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="mt-0.5 p-0.5 -ml-1 rounded text-zinc-600 hover:text-zinc-300 opacity-60 group-hover:opacity-100 cursor-grab active:cursor-grabbing shrink-0"
                              title="按住上下拖动排序"
                            >
                              <GripVertical className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <div className="text-xs font-semibold text-zinc-100 line-clamp-2 flex-1 min-w-0">
                            {displayTitle}
                          </div>
                        </div>
                        {showPlans.length > 1 && (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const ok = await requestConfirm({
                                title: '确认删除策划单',
                                message: `确定要删除策划「${displayTitle}」吗？该操作不可恢复。`,
                              });
                              if (!ok) return;
                              setStudio((prev) => {
                                const restAll = prev.plans.filter((x) => x.id !== pl.id);
                                const restForShow = restAll.filter(
                                  (x) => !x.showId || x.showId === activeShow.id
                                );
                                return {
                                  ...prev,
                                  plans: restAll,
                                  activePlanId:
                                    prev.activePlanId === pl.id
                                      ? restForShow[0]?.id || null
                                      : prev.activePlanId,
                                };
                              });
                            }}
                            className="opacity-0 group-hover:opacity-100 p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer shrink-0"
                            title="删除规划"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[10px] text-zinc-400">
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded font-medium truncate ${stageBadge.className}`}
                            title={`当前最远进度：${stageBadge.label}`}
                          >
                            {stageBadge.label}
                          </span>
                          {urgency.badgeLabel && (
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold truncate border ${
                                urgency.level === 'critical'
                                  ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                                  : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                              }`}
                              title={urgency.reason}
                            >
                              {urgency.badgeLabel}
                            </span>
                          )}
                          {plEffectiveTpl && pl.episodeNumber == null && (
                            <span
                              className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 truncate max-w-[84px]"
                              title={`专辑系列：${plEffectiveTpl.name}`}
                            >
                              {plEffectiveTpl.name}
                            </span>
                          )}
                          {typeof pl.episodeNumber === 'number' && !plEffectiveTpl && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-mono">
                              #{pl.episodeNumber}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0">
                          {pl.guestIds.length} 嘉宾 · {pl.questions.length} 题
                        </span>
                      </div>
                    </div>
                  );
                }))}

                {pastShowPlans.length > 0 && (
                  <div className="pt-2 mt-2 border-t border-zinc-800/80 space-y-1.5">
                    <button
                      type="button"
                      onClick={() => setPastPlansExpanded((v) => !v)}
                      className="w-full px-1.5 py-1 rounded-lg hover:bg-zinc-900/70 flex items-center justify-between gap-1.5 text-[11px] font-semibold text-zinc-400 hover:text-zinc-200 cursor-pointer transition"
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <Archive className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span className="truncate">往期节目</span>
                        <span className="text-[10px] text-zinc-500 font-normal shrink-0">
                          工作台产出
                        </span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px]">
                          {pastShowPlans.length}
                        </span>
                        {pastPlansExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
                        )}
                      </span>
                    </button>

                    {pastPlansExpanded && (
                      <div className="space-y-1">
                        {pastShowPlans.map((pl) => {
                          const isActive =
                            activePlan?.id === pl.id && workspaceSubView === 'plan';
                          const displayTitle = getPlanFormattedTitle(pl, activeShow);
                          const lp = pl.linkedProjectPath?.trim() || '';
                          const linkedProj =
                            projectState.linkedPlanId === pl.id ||
                            (Boolean(lp) && projectState.projectFilePath === lp)
                              ? projectState
                              : (lp ? parsedProjectCacheRef.current.get(lp) : null) ||
                                (studio.activePlanId === pl.id ? loadedLinkedProject : null);
                          const pubDateKey = getStudioPlanPublishDateKey(pl, linkedProj);

                          return (
                            <div
                              key={pl.id}
                              onClick={() => {
                                setStudio((prev) => ({ ...prev, activePlanId: pl.id }));
                                setWorkspaceSubView('plan');
                              }}
                              className={`group p-2 rounded-xl border cursor-pointer transition ${
                                isActive
                                  ? 'bg-emerald-500/15 border-emerald-500/45 text-zinc-100'
                                  : 'bg-zinc-950/60 border-zinc-800/80 text-zinc-300 hover:bg-zinc-900/70 hover:border-zinc-700'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-1.5">
                                <div className="text-[11.5px] font-medium truncate flex-1">
                                  {displayTitle}
                                </div>
                                {rawShowPlans.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      const ok = await requestConfirm({
                                        title: '确认删除往期节目记录',
                                        message: `确定要删除工作台往期节目「${displayTitle}」吗？该操作不可恢复。`,
                                      });
                                      if (!ok) return;
                                      setStudio((prev) => {
                                        const restAll = prev.plans.filter((x) => x.id !== pl.id);
                                        const restForShow = restAll.filter(
                                          (x) => !x.showId || x.showId === activeShow.id
                                        );
                                        return {
                                          ...prev,
                                          plans: restAll,
                                          activePlanId:
                                            prev.activePlanId === pl.id
                                              ? restForShow[0]?.id || null
                                              : prev.activePlanId,
                                        };
                                      });
                                    }}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer shrink-0"
                                    title="删除记录"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                              <div className="mt-1 flex items-center justify-between gap-1.5 text-[10px] text-zinc-400">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 font-medium shrink-0">
                                    已发布
                                  </span>
                                  {Boolean(lp) && (
                                    <span className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-zinc-300 shrink-0">
                                      工程
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono text-zinc-500 shrink-0">
                                  {pubDateKey || '已归档'}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
              {planDragState?.active && (
                <div
                  style={{ top: planDragState.currentY + 10 }}
                  className="fixed left-4 z-[9999] pointer-events-none px-2.5 py-1.5 rounded-xl border border-indigo-400/70 bg-zinc-900/95 shadow-2xl text-xs text-indigo-100 flex items-center gap-1.5 max-w-[240px]"
                >
                  <GripVertical className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                  <span className="font-semibold truncate">{planDragState.title}</span>
                </div>
              )}
            </aside>

            {/* 右侧主内容区 */}
            <main className="flex-1 min-w-0 h-full overflow-y-auto p-4 xl:p-5">
              {workspaceSubView === 'calendar' && (
                <PlanningCalendarView
                  showTitle={activeShow.title}
                  pastEpisodes={activePastEpisodes}
                  plans={showPlans}
                  people={studio.people}
                  onOpenPlan={(planId) => {
                    setStudio((prev) => ({ ...prev, activePlanId: planId }));
                    setWorkspaceSubView('plan');
                  }}
                  onUpdatePlan={(planId, updater) => {
                    const nowIso = new Date().toISOString();
                    setStudio((prev) => ({
                      ...prev,
                      updatedAt: nowIso,
                      plans: prev.plans.map((p) =>
                        p.id === planId
                          ? {
                              ...updater(p),
                              lastOperation: {
                                stage: 'outline',
                                label: '更新排期',
                                at: nowIso,
                              },
                              updatedAt: nowIso,
                            }
                          : p
                      ),
                    }));
                  }}
                  onCreatePlanForDate={({
                    plannedPublishDate,
                    plannedRecordDate,
                    title,
                    initialIdea,
                  }) => {
                    setStudio((prev) =>
                      addPlanToState(prev, {
                        showId: activeShow.id,
                        hostIds: activeShow.hostIds,
                        title:
                          title ||
                          (plannedPublishDate
                            ? `预计 ${plannedPublishDate} 发布策划`
                            : plannedRecordDate
                            ? `拟 ${plannedRecordDate} 录制策划`
                            : '新期播客录制规划'),
                        initialIdea: initialIdea || '',
                        plannedPublishDate: plannedPublishDate || '',
                        plannedRecordDate: plannedRecordDate || '',
                        lifecycleDates: {
                          ...(plannedPublishDate ? { published: plannedPublishDate } : {}),
                          ...(plannedRecordDate ? { recording: plannedRecordDate } : {}),
                        },
                      })
                    );
                    setWorkspaceSubView('plan');
                    onNotify('已创建新期节目规划');
                  }}
                  onOpenLifecycleTarget={(stage, targetPlan, forcePick) => {
                    const targetHosts = studio.people.filter((p) =>
                      targetPlan.hostIds.includes(p.id)
                    );
                    const targetGuests = studio.people.filter((p) =>
                      targetPlan.guestIds.includes(p.id)
                    );
                    void onOpenLifecycleTarget?.({
                      stage,
                      plan: targetPlan,
                      hosts: targetHosts,
                      guests: targetGuests,
                      forcePickProjectFile: forcePick,
                      bindProjectFile: (filePath, title) => {
                        const nowIso = new Date().toISOString();
                        setStudio((prev) => ({
                          ...prev,
                          updatedAt: nowIso,
                          plans: prev.plans.map((p) =>
                            p.id === targetPlan.id
                              ? {
                                  ...p,
                                  linkedProjectPath: filePath,
                                  linkedProjectTitle:
                                    title ||
                                    filePath.split(/[/\\]/).pop() ||
                                    p.linkedProjectTitle,
                                  lastOperation: {
                                    stage: 'editing',
                                    label: '关联工程',
                                    at: nowIso,
                                  },
                                  updatedAt: nowIso,
                                }
                              : p
                          ),
                        }));
                      },
                    });
                  }}
                  onOpenRssView={() => setWorkspaceSubView('rss')}
                />
              )}

              {workspaceSubView === 'rss' && (
                <div className="max-w-5xl mx-auto space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h1 className="text-lg font-bold text-zinc-100 flex items-center gap-2">
                        <Rss className="w-5 h-5 text-amber-400" />
                        <span>节目 RSS 同步与过往单集库</span>
                      </h1>
                      <p className="text-xs text-zinc-400 mt-1">
                        关联或刷新「{activeShow.title}」的 RSS 后，系统会自动读取过往单集标题与简介，用于规划新节目时避重分析与引用参考资料。
                      </p>
                    </div>
                  </div>

                  {/* RSS 输入区 */}
                  <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 space-y-3">
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="url"
                        value={rssInput}
                        onChange={(e) => setRssInput(e.target.value)}
                        placeholder="输入节目 RSS 订阅地址（例如 https://feed.xyzfm.space/... 或 wav.pub RSS）"
                        className="flex-1 min-w-[260px] px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handleLoadRss(false)}
                        disabled={rssLoading}
                        className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${rssLoading ? 'animate-spin' : ''}`} />
                        <span>{rssLoading ? '加载解析中...' : '同步 RSS'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRssXmlOpen((v) => !v)}
                        className="px-3 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 cursor-pointer"
                      >
                        {rssXmlOpen ? '收起 XML 导入' : '粘贴 XML 导入'}
                      </button>
                    </div>

                    {rssXmlOpen && (
                      <div className="pt-2 border-t border-zinc-800 space-y-2">
                        <textarea
                          value={rawXmlDraft}
                          onChange={(e) => setRawXmlDraft(e.target.value)}
                          rows={5}
                          placeholder="如果目标 RSS 受网络/防盗链限制，可将 RSS XML 内容直接粘贴到此处解析..."
                          className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-200 focus:outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => void handleLoadRss(true)}
                          disabled={rssLoading}
                          className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          解析粘贴的 XML
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 节目头卡 */}
                  <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 flex flex-col sm:flex-row gap-4 items-start">
                    {activeShow.coverUrl && (
                      <img
                        src={activeShow.coverUrl}
                        alt={activeShow.title}
                        className="w-20 h-20 rounded-xl object-cover border border-zinc-700 shrink-0"
                      />
                    )}
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-base font-bold text-zinc-100">{activeShow.title}</h2>
                        {activeShow.author && (
                          <span className="px-2 py-0.5 rounded-full bg-zinc-800 text-[11px] text-zinc-300">
                            主播：{activeShow.author}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[11px]">
                          {activePastEpisodes.length} 期已同步
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 leading-relaxed line-clamp-3">
                        {activeShow.description || '暂无节目简介'}
                      </p>
                    </div>
                  </div>

                  {/* 单集搜索与列表 */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="relative flex-1 max-w-md">
                        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={rssSearch}
                          onChange={(e) => setRssSearch(e.target.value)}
                          placeholder="搜索工作台或 RSS 过往单集标题与关键词..."
                          className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                        />
                      </div>
                      <span className="text-xs text-zinc-500">
                        工作台 {filteredPastShowPlans.length}/{pastShowPlans.length} 期 · RSS{' '}
                        {filteredEpisodes.length}/{activePastEpisodes.length} 期
                      </span>
                    </div>

                    {pastShowPlans.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                            <Archive className="w-3.5 h-3.5" />
                            <span>工作台产出的往期节目</span>
                          </h3>
                          <span className="text-[11px] text-zinc-500">
                            {filteredPastShowPlans.length} / {pastShowPlans.length} 期
                          </span>
                        </div>
                        {filteredPastShowPlans.length === 0 ? (
                          <div className="p-6 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                            没有匹配当前搜索词的工作台往期节目。
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {filteredPastShowPlans.map((pl) => {
                              const displayTitle = getPlanFormattedTitle(pl, activeShow);
                              const lp = pl.linkedProjectPath?.trim() || '';
                              const linkedProj =
                                projectState.linkedPlanId === pl.id ||
                                (Boolean(lp) && projectState.projectFilePath === lp)
                                  ? projectState
                                  : (lp ? parsedProjectCacheRef.current.get(lp) : null) ||
                                    (studio.activePlanId === pl.id ? loadedLinkedProject : null);
                              const pubDateKey = getStudioPlanPublishDateKey(pl, linkedProj);

                              return (
                                <div
                                  key={pl.id}
                                  className="p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-950/15 hover:border-emerald-500/45 transition"
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <div
                                      onClick={() => {
                                        setStudio((prev) => ({ ...prev, activePlanId: pl.id }));
                                        setWorkspaceSubView('plan');
                                      }}
                                      className="flex-1 min-w-0 cursor-pointer"
                                    >
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-sm font-semibold text-zinc-100 hover:text-emerald-300">
                                          {displayTitle}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10.5px] font-medium">
                                          工作台产出
                                        </span>
                                      </div>
                                      <div className="mt-1 flex items-center gap-3 text-[11px] text-zinc-400 flex-wrap">
                                        {pubDateKey && <span>发布日期 {pubDateKey}</span>}
                                        <span>
                                          {pl.guestIds.length} 嘉宾 · {pl.questions.length} 题
                                        </span>
                                        {pl.linkedProjectTitle && (
                                          <span className="text-zinc-500 truncate max-w-[220px]">
                                            工程：{pl.linkedProjectTitle}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {lp && onOpenProjectFilePath && (
                                        <button
                                          type="button"
                                          onClick={() => onOpenProjectFilePath(lp)}
                                          className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-[11px] font-medium cursor-pointer"
                                        >
                                          打开工程
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setStudio((prev) => ({ ...prev, activePlanId: pl.id }));
                                          setWorkspaceSubView('plan');
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[11px] font-medium cursor-pointer"
                                      >
                                        查看策划与流程
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-2.5">
                      {pastShowPlans.length > 0 && (
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <h3 className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                            <Rss className="w-3.5 h-3.5" />
                            <span>RSS 同步的过往单集</span>
                          </h3>
                          <span className="text-[11px] text-zinc-500">
                            {filteredEpisodes.length} / {activePastEpisodes.length} 期
                          </span>
                        </div>
                      )}

                      {filteredEpisodes.length === 0 ? (
                        <div className="p-8 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                          {activePastEpisodes.length === 0
                            ? '暂无 RSS 过往单集记录，可在上方输入 RSS 地址并同步。'
                            : '没有匹配当前搜索词的 RSS 单集。'}
                        </div>
                      ) : (
                      <div className="space-y-2">
                        {filteredEpisodes.map((ep) => {
                          const expanded = expandedEpisodeId === ep.id;
                          return (
                            <div
                              key={ep.id}
                              className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-900/50 hover:border-zinc-700 transition"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div
                                  onClick={() => setExpandedEpisodeId(expanded ? null : ep.id)}
                                  className="flex-1 min-w-0 cursor-pointer"
                                >
                                  <div className="text-sm font-semibold text-zinc-100 hover:text-amber-300">
                                    {ep.title}
                                  </div>
                                  <div className="mt-1 flex items-center gap-3 text-[11px] text-zinc-400">
                                    {ep.pubDate && <span>{ep.pubDate}</span>}
                                    {ep.durationText && <span>时长 {ep.durationText}</span>}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {activePlan && (
                                    <button
                                      type="button"
                                      onClick={() => handleAddEpisodeToMaterials(ep)}
                                      className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 text-indigo-300 text-[11px] font-medium cursor-pointer"
                                    >
                                      + 引用为资料
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setExpandedEpisodeId(expanded ? null : ep.id)}
                                    className="px-2 py-1 rounded-lg border border-zinc-700 text-[11px] text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                                  >
                                    {expanded ? '收起' : '详情'}
                                  </button>
                                </div>
                              </div>
                              {expanded && (
                                <div className="mt-3 pt-3 border-t border-zinc-800 text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed">
                                  {ep.summary || '该单集暂无文本简介'}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    </div>
                  </div>
                </div>
              )}

              {workspaceSubView === 'projects' && onOpenProjectFilePath && (
                <div className="max-w-5xl mx-auto space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-zinc-100 flex items-center gap-2">
                      <History className="w-4 h-4 text-blue-400" />
                      <span>近期编辑工程</span>
                    </h2>
                    <p className="text-xs text-zinc-400 mt-1">
                      快速打开近期剪辑与校对过的 .podcraft 工程文件，并查看已分享云端文稿的反馈处理进度。
                    </p>
                  </div>
                  <RecentProjectsSection
                    recentProjects={recentProjects}
                    onOpenProjectFilePath={onOpenProjectFilePath}
                    onRemoveRecentProject={onRemoveRecentProject}
                    onClearRecentProjects={onClearRecentProjects}
                    onNotify={onNotify}
                  />
                </div>
              )}

              {workspaceSubView === 'plan' && !activePlan && (
                <div className="max-w-3xl mx-auto p-10 rounded-2xl border border-dashed border-zinc-800 text-center space-y-4">
                  <div className="text-sm font-bold text-zinc-100">
                    「{activeShow.title}」暂无单集规划
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCreateNewPlan()}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>新建第一期单集规划</span>
                  </button>
                </div>
              )}

              {workspaceSubView === 'plan' && activePlan && (
                <div className="w-full max-w-[1600px] mx-auto space-y-5">
                  {/* 顶部操作栏 */}
                  <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 flex-1 min-w-[280px] flex-wrap sm:flex-nowrap">
                        <div className="relative shrink-0" ref={titleTemplateRef}>
                          <CustomSelect
                            size="sm"
                            value={
                              activePlan.titleTemplateId === NO_TITLE_TEMPLATE_ID
                                ? NO_TITLE_TEMPLATE_ID
                                : activeEffectiveTemplate?.id || NO_TITLE_TEMPLATE_ID
                            }
                            options={[
                              ...showTitleTemplates.map((tpl) => ({
                                value: tpl.id,
                                label: tpl.name || '未命名系列',
                                dotCls: 'bg-indigo-400',
                              })),
                              {
                                value: NO_TITLE_TEMPLATE_ID,
                                label: '不归属系列',
                                dotCls: 'bg-zinc-500',
                              },
                              {
                                value: '__manage_title_templates__',
                                label:
                                  showTitleTemplates.length > 0
                                    ? `管理专辑系列 (${showTitleTemplates.length})…`
                                    : '配置专辑系列…',
                                dotCls: 'bg-amber-400',
                              },
                            ]}
                            onChange={(val) => {
                              if (val === '__manage_title_templates__') {
                                setTitleTemplateOpen(true);
                                return;
                              }
                              const nextTpl =
                                val === NO_TITLE_TEMPLATE_ID
                                  ? null
                                  : showTitleTemplates.find((t) => t.id === val) ?? null;
                              updateActivePlan((prev) => ({
                                ...prev,
                                titleTemplateId: val,
                                episodeNumber:
                                  prev.episodeNumber == null && nextTpl
                                    ? inferNextEpisodeNumber(activePastEpisodes, rawShowPlans, nextTpl)
                                    : prev.episodeNumber,
                              }));
                            }}
                            menuMinWidth={210}
                          />

                          {titleTemplateOpen && (
                            <div className="absolute left-0 top-full mt-2 w-[360px] max-w-[90vw] rounded-2xl border border-zinc-700 bg-zinc-900/95 backdrop-blur shadow-2xl p-3.5 z-50 space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <div>
                                  <div className="text-xs font-bold text-zinc-100">
                                    专辑系列管理
                                  </div>
                                  <div className="text-[10px] text-zinc-400">
                                    同一节目可配置多个专辑系列，按系列独立编号与命名
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const newId = `tpl_${Date.now()}_${Math.random()
                                      .toString(36)
                                      .slice(2, 5)}`;
                                    const nextList: EpisodeTitleTemplateItem[] = [
                                      ...showTitleTemplates,
                                      {
                                        id: newId,
                                        name: `系列 ${showTitleTemplates.length + 1}`,
                                        template: 'EP{num:02} | {title}',
                                      },
                                    ];
                                    setStudio((prev) =>
                                      updateShowInState(prev, activeShow.id, {
                                        episodeTitleTemplates: nextList,
                                        episodeTitleTemplate: nextList[0]?.template || '',
                                      })
                                    );
                                    setEditingTemplateId(newId);
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      titleTemplateId: newId,
                                    }));
                                  }}
                                  className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                                >
                                  <Plus className="w-3 h-3" />
                                  <span>新增系列</span>
                                </button>
                              </div>

                              {/* 已有模板列表 */}
                              {showTitleTemplates.length > 0 ? (
                                <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                                  {showTitleTemplates.map((tpl) => {
                                    const isCurrent = activeEffectiveTemplate?.id === tpl.id;
                                    return (
                                      <div
                                        key={tpl.id}
                                        className={`p-2 rounded-xl border space-y-1.5 transition ${
                                          isCurrent
                                            ? 'border-indigo-500/60 bg-indigo-500/10'
                                            : 'border-zinc-800 bg-zinc-950/70'
                                        }`}
                                      >
                                        <div className="flex items-center gap-1.5">
                                          <input
                                            type="text"
                                            value={tpl.name}
                                            onFocus={() => setEditingTemplateId(tpl.id)}
                                            onChange={(e) => {
                                              const val = e.target.value;
                                              const nextList = showTitleTemplates.map((item) =>
                                                item.id === tpl.id
                                                  ? { ...item, name: val }
                                                  : item
                                              );
                                              setStudio((prev) =>
                                                updateShowInState(prev, activeShow.id, {
                                                  episodeTitleTemplates: nextList,
                                                })
                                              );
                                            }}
                                            placeholder="专辑系列名（如 EP / SP / 专题）"
                                            className="flex-1 min-w-0 px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700/80 text-[11px] font-semibold text-zinc-100 focus:outline-none focus:border-indigo-500"
                                          />
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateActivePlan((prev) => ({
                                                ...prev,
                                                titleTemplateId: tpl.id,
                                              }))
                                            }
                                            className={`px-2 py-1 rounded-md text-[10px] font-medium cursor-pointer shrink-0 ${
                                              isCurrent
                                                ? 'bg-indigo-600 text-white'
                                                : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'
                                            }`}
                                          >
                                            {isCurrent ? '当前使用' : '选用'}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              const ok = await requestConfirm({
                                                title: '确认删除专辑系列',
                                                message: `确定要删除专辑系列「${tpl.name || tpl.template || '未命名系列'}」吗？`,
                                              });
                                              if (!ok) return;
                                              const nextList = showTitleTemplates.filter(
                                                (item) => item.id !== tpl.id
                                              );
                                              setStudio((prev) =>
                                                updateShowInState(prev, activeShow.id, {
                                                  episodeTitleTemplates: nextList,
                                                  episodeTitleTemplate:
                                                    nextList[0]?.template || '',
                                                })
                                              );
                                              if (activePlan.titleTemplateId === tpl.id) {
                                                updateActivePlan((prev) => ({
                                                  ...prev,
                                                  titleTemplateId: nextList[0]?.id ?? null,
                                                }));
                                              }
                                            }}
                                            className="p-1 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer shrink-0"
                                            title="删除此专辑系列"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        </div>
                                        <input
                                          type="text"
                                          value={tpl.template}
                                          onFocus={() => setEditingTemplateId(tpl.id)}
                                          onChange={(e) => {
                                            const val = e.target.value;
                                            const nextList = showTitleTemplates.map((item) =>
                                              item.id === tpl.id
                                                ? { ...item, template: val }
                                                : item
                                            );
                                            setStudio((prev) =>
                                              updateShowInState(prev, activeShow.id, {
                                                episodeTitleTemplates: nextList,
                                                episodeTitleTemplate:
                                                  nextList[0]?.template || '',
                                              })
                                            );
                                          }}
                                          placeholder="如：SP{num:02} | {title}"
                                          className="w-full px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-indigo-200 focus:outline-none focus:border-indigo-500"
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <div className="p-3 rounded-xl border border-dashed border-zinc-800 text-center text-[11px] text-zinc-500">
                                  暂无专辑系列，点击右上角「新增系列」或下方预设快速添加
                                </div>
                              )}

                              {/* 占位符快捷插入 */}
                              {showTitleTemplates.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {[
                                    { tag: '{num}', hint: '序号' },
                                    { tag: '{num:02}', hint: '01' },
                                    { tag: '{num:03}', hint: '001' },
                                    { tag: '{title}', hint: '节目名' },
                                    { tag: '{show}', hint: '播客名' },
                                  ].map((ph) => (
                                    <button
                                      key={ph.tag}
                                      type="button"
                                      onClick={() => {
                                        const targetId =
                                          (editingTemplateId &&
                                            showTitleTemplates.some(
                                              (t) => t.id === editingTemplateId
                                            ) &&
                                            editingTemplateId) ||
                                          activeEffectiveTemplate?.id ||
                                          showTitleTemplates[0]?.id;
                                        if (!targetId) return;
                                        const nextList = showTitleTemplates.map((item) =>
                                          item.id === targetId
                                            ? { ...item, template: item.template + ph.tag }
                                            : item
                                        );
                                        setStudio((prev) =>
                                          updateShowInState(prev, activeShow.id, {
                                            episodeTitleTemplates: nextList,
                                            episodeTitleTemplate: nextList[0]?.template || '',
                                          })
                                        );
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[10px] text-zinc-300 cursor-pointer"
                                      title={`插入 ${ph.hint} 到当前专辑系列格式`}
                                    >
                                      <span className="font-mono text-indigo-300">{ph.tag}</span>{' '}
                                      <span className="text-zinc-400">{ph.hint}</span>
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* 快速添加预设系列 */}
                              <div className="space-y-1">
                                <div className="text-[10px] font-semibold text-zinc-400">
                                  快速添加常见专辑系列
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {EPISODE_TITLE_TEMPLATE_PRESETS.map((preset) => {
                                    const exists = showTitleTemplates.some(
                                      (t) => t.template === preset.template
                                    );
                                    return (
                                      <button
                                        key={preset.template}
                                        type="button"
                                        onClick={() => {
                                          if (exists) {
                                            const hit = showTitleTemplates.find(
                                              (t) => t.template === preset.template
                                            );
                                            if (hit) {
                                              updateActivePlan((prev) => ({
                                                ...prev,
                                                titleTemplateId: hit.id,
                                              }));
                                            }
                                            return;
                                          }
                                          const newId = `tpl_${Date.now()}_${Math.random()
                                            .toString(36)
                                            .slice(2, 5)}`;
                                          const nextList: EpisodeTitleTemplateItem[] = [
                                            ...showTitleTemplates,
                                            {
                                              id: newId,
                                              name: preset.name,
                                              template: preset.template,
                                            },
                                          ];
                                          setStudio((prev) =>
                                            updateShowInState(prev, activeShow.id, {
                                              episodeTitleTemplates: nextList,
                                              episodeTitleTemplate: nextList[0]?.template || '',
                                            })
                                          );
                                          setEditingTemplateId(newId);
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            titleTemplateId: newId,
                                          }));
                                        }}
                                        className={`px-2 py-1 rounded-lg border text-[10.5px] cursor-pointer transition ${
                                          exists
                                            ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-200'
                                            : 'border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700'
                                        }`}
                                        title={
                                          exists
                                            ? `已存在「${preset.name}」，点击设为本期使用`
                                            : `添加「${preset.name}」并设为本期使用`
                                        }
                                      >
                                        {exists ? '✓ ' : '+ '}
                                        {preset.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="p-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] space-y-0.5">
                                <div className="text-[10px] text-zinc-500">
                                  本期成片效果预览
                                  {activeEffectiveTemplate
                                    ? `（${activeEffectiveTemplate.name}）`
                                    : ''}
                                </div>
                                <div className="font-semibold text-emerald-300 truncate">
                                  {activeEffectiveTemplate
                                    ? formatEpisodeTitleWithTemplate(
                                        activeEffectiveTemplate.template,
                                        {
                                          num:
                                            activePlan.episodeNumber ??
                                            nextSuggestedEpisodeNumber,
                                          title:
                                            activePlan.selectedTopicTitle ||
                                            activePlan.title ||
                                            '本期节目主题',
                                          showTitle: activeShow.title,
                                        }
                                      )
                                    : activePlan.selectedTopicTitle ||
                                      activePlan.title ||
                                      '当前未归属专辑系列，将直接显示原节目名'}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                        <div
                          className="flex items-center bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 focus-within:border-indigo-500 shrink-0"
                          title="本期节目序号（配合专辑系列自动生成完整节目名，发布时自动继承为集号）"
                        >
                          <Hash className="w-4 h-4 text-zinc-500 mr-1.5" />
                          <input
                            type="number"
                            min={1}
                            value={activePlan.episodeNumber ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              if (!raw) {
                                updateActivePlan((prev) => ({
                                  ...prev,
                                  episodeNumber: null,
                                }));
                                return;
                              }
                              const num = Number.parseInt(raw, 10);
                              if (Number.isFinite(num) && num >= 0) {
                                updateActivePlan((prev) => ({
                                  ...prev,
                                  episodeNumber: num,
                                }));
                              }
                            }}
                            placeholder={String(nextSuggestedEpisodeNumber)}
                            className="w-16 bg-transparent text-base font-mono font-bold text-indigo-300 placeholder:text-zinc-600 focus:outline-none"
                          />
                          {activePlan.episodeNumber == null && (
                            <button
                              type="button"
                              onClick={() =>
                                updateActivePlan((prev) => ({
                                  ...prev,
                                  episodeNumber: nextSuggestedEpisodeNumber,
                                }))
                              }
                              className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-500/15 hover:bg-indigo-500/30 text-[11px] text-indigo-300 cursor-pointer"
                              title={`填入建议序号 #${nextSuggestedEpisodeNumber}`}
                            >
                              自动
                            </button>
                          )}
                        </div>

                        <input
                          type="text"
                          value={activePlan.title}
                          onChange={(e) =>
                            updateActivePlan((prev) => ({ ...prev, title: e.target.value }))
                          }
                          placeholder="输入本期节目核心名称..."
                          className="flex-1 min-w-[180px] bg-zinc-950 border border-zinc-700 rounded-xl px-4 py-2 text-base sm:text-lg font-bold text-zinc-100 placeholder:text-zinc-500 placeholder:font-normal focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                    {activeEffectiveTemplate && (
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/80 text-[11px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-medium shrink-0">
                            {activeEffectiveTemplate.name} · 成片名
                          </span>
                          <span className="font-semibold text-emerald-300 truncate">
                            {getPlanFormattedTitle(activePlan, activeShow)}
                          </span>
                        </div>
                        {activePlan.episodeNumber == null && (
                          <span className="text-[10.5px] text-amber-300/90 shrink-0">
                            填写左侧序号后将自动套用专辑系列格式
                          </span>
                        )}
                      </div>
                    )}

                    {/* 工程文件信息栏（高一层级展示） */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/80 text-[11px] flex-wrap">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-medium shrink-0 flex items-center gap-1">
                          <FileText className="w-3 h-3" />
                          <span>工程文件</span>
                        </span>
                        {activePlan.linkedProjectPath ? (
                          <span
                            className="font-mono text-zinc-200 truncate"
                            title={activePlan.linkedProjectPath}
                          >
                            {activePlan.linkedProjectTitle ||
                              activePlan.linkedProjectPath.split(/[/\\]/).pop()}
                            <span className="text-zinc-500 ml-2 font-sans hidden md:inline">
                              ({activePlan.linkedProjectPath})
                            </span>
                          </span>
                        ) : (
                          <span className="text-zinc-500">
                            暂未关联 .podcraft 工程文件
                          </span>
                        )}
                      </div>
                      {onOpenLifecycleTarget && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {activePlan.linkedProjectPath ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void onOpenLifecycleTarget({
                                    stage: 'editing',
                                    plan: activePlan,
                                    hosts: selectedHosts,
                                    guests: selectedGuests,
                                    bindProjectFile: (filePath, title) => {
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        linkedProjectPath: filePath,
                                        linkedProjectTitle:
                                          title ||
                                          filePath.split(/[/\\]/).pop() ||
                                          prev.linkedProjectTitle,
                                        status:
                                          normalizePlanToLifecycleStage(prev.status) === 'outline'
                                            ? 'recording'
                                            : prev.status,
                                      }));
                                    },
                                  })
                                }
                                className="px-2 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-medium cursor-pointer flex items-center gap-1"
                              >
                                <span>打开工程</span>
                                <ArrowUpRight className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void onOpenLifecycleTarget({
                                    stage: 'editing',
                                    plan: activePlan,
                                    hosts: selectedHosts,
                                    guests: selectedGuests,
                                    forcePickProjectFile: true,
                                    bindProjectFile: (filePath, title) => {
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        linkedProjectPath: filePath,
                                        linkedProjectTitle:
                                          title ||
                                          filePath.split(/[/\\]/).pop() ||
                                          prev.linkedProjectTitle,
                                        status:
                                          normalizePlanToLifecycleStage(prev.status) === 'outline'
                                            ? 'recording'
                                            : prev.status,
                                      }));
                                    },
                                  })
                                }
                                className="px-2 py-0.5 rounded-md border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                              >
                                换绑
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    linkedProjectPath: '',
                                    linkedProjectTitle: '',
                                  }))
                                }
                                className="px-2 py-0.5 rounded-md border border-zinc-800 hover:border-zinc-700 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                              >
                                解绑
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void onOpenLifecycleTarget({
                                  stage: 'editing',
                                  plan: activePlan,
                                  hosts: selectedHosts,
                                  guests: selectedGuests,
                                  forcePickProjectFile: true,
                                  bindProjectFile: (filePath, title) => {
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      linkedProjectPath: filePath,
                                      linkedProjectTitle:
                                        title ||
                                        filePath.split(/[/\\]/).pop() ||
                                        prev.linkedProjectTitle,
                                    }));
                                  },
                                })
                              }
                              className="px-2 py-0.5 rounded-md border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                            >
                              关联工程
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 全生命周期进度条与可拖拽日历视图：大纲 -> 录制 -> 对稿 -> 剪辑 -> Shownotes -> 发布 */}
                  <EpisodeLifecycleCalendarPanel
                    key={activePlan.id}
                    plan={activePlan}
                    allPlans={showPlans}
                    pastEpisodes={activePastEpisodes}
                    onUpdatePlan={updateActivePlan}
                    onOpenGlobalCalendar={() => setWorkspaceSubView('calendar')}
                    onDependencyBlocked={(reason) => onNotify(`🔒 ${reason}`)}
                    stageLitMap={
                      lifecycleMetrics
                        ? {
                            outline:
                              lifecycleMetrics.hasRecordingEvidence ||
                              lifecycleMetrics.questionCount > 0 ||
                              Boolean(activePlan.initialIdea.trim()),
                            recording: lifecycleMetrics.hasRecordingEvidence,
                            transcript: lifecycleMetrics.hasTranscript,
                            editing: lifecycleMetrics.hasEditingProgress,
                            review:
                              lifecycleMetrics.hasEditedAudioFile ||
                              lifecycleMetrics.shownotesDone > 0,
                            published:
                              lifecycleMetrics.isShownotesComplete ||
                              lifecycleMetrics.isReservedPublish ||
                              lifecycleMetrics.isPublishedSuccess,
                          }
                        : undefined
                    }
                    renderStageBody={(stageKey) => {
                      if (!lifecycleMetrics) return null;
                      if (stageKey === 'outline') {
                        return (
                          <div className="py-1 flex items-baseline justify-between gap-2">
                            <div className="flex items-baseline gap-1">
                              <span className="text-xl font-extrabold font-mono text-indigo-200 leading-none">
                                {lifecycleMetrics.questionCount}
                              </span>
                              <span className="text-[10px] text-zinc-400">问题</span>
                            </div>
                            <span className="text-[10px] text-zinc-400 truncate">
                              {lifecycleMetrics.hasRecordingEvidence &&
                              lifecycleMetrics.questionCount === 0
                                ? '已有录音 · 无需提纲'
                                : `${lifecycleMetrics.materialCount} 资料`}
                            </span>
                          </div>
                        );
                      }
                      if (stageKey === 'recording') {
                        return (
                          <div className="py-1 flex items-baseline justify-between gap-2">
                            <div className="flex items-baseline gap-1">
                              <span className="text-xl font-extrabold font-mono text-rose-200 leading-none">
                                {lifecycleMetrics.recordingCount}
                              </span>
                              <span className="text-[10px] text-zinc-400">轨/文件</span>
                            </div>
                            <span className="text-[10px] text-zinc-400 truncate">
                              {lifecycleMetrics.recordingCount > 0
                                ? '已关联音频'
                                : '待录制'}
                            </span>
                          </div>
                        );
                      }
                      if (stageKey === 'transcript') {
                        return (
                          <div className="py-1 grid grid-cols-3 gap-1 text-center">
                            <div className="rounded-md bg-zinc-900/80 border border-zinc-800/80 px-1 py-1">
                              <div className="text-sm font-extrabold font-mono text-cyan-200 leading-tight">
                                {lifecycleMetrics.proofreadersCount}
                              </div>
                              <div className="text-[9px] text-zinc-400 truncate">对稿人</div>
                            </div>
                            <div className="rounded-md bg-zinc-900/80 border border-zinc-800/80 px-1 py-1">
                              <div className="text-sm font-extrabold font-mono text-emerald-300 leading-tight">
                                {lifecycleMetrics.revisedCount}
                              </div>
                              <div className="text-[9px] text-zinc-400 truncate">已修订</div>
                            </div>
                            <div className="rounded-md bg-zinc-900/80 border border-zinc-800/80 px-1 py-1">
                              <div className="text-sm font-extrabold font-mono text-amber-300 leading-tight">
                                {lifecycleMetrics.pendingConfirmCount}
                              </div>
                              <div className="text-[9px] text-zinc-400 truncate">待确认</div>
                            </div>
                          </div>
                        );
                      }
                      if (stageKey === 'editing') {
                        return (
                          <div className="py-1 space-y-1">
                            <div className="flex items-baseline justify-between gap-1.5">
                              <div className="flex items-baseline gap-0.5">
                                <span className="text-xl font-extrabold font-mono text-amber-200 leading-none">
                                  {lifecycleMetrics.editingPercent}
                                </span>
                                <span className="text-[10px] font-bold text-amber-300/80">%</span>
                              </div>
                              <span className="text-[10px] text-zinc-400 truncate">
                                {lifecycleMetrics.editingDetail}
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-zinc-800/90 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-amber-400 transition-all"
                                style={{ width: `${lifecycleMetrics.editingPercent}%` }}
                              />
                            </div>
                          </div>
                        );
                      }
                      if (stageKey === 'review') {
                        return (
                          <div className="py-1 space-y-1">
                            <div className="flex items-baseline justify-between gap-1.5">
                              <div className="flex items-baseline gap-0.5">
                                <span className="text-xl font-extrabold font-mono text-purple-200 leading-none">
                                  {lifecycleMetrics.shownotesPercent}
                                </span>
                                <span className="text-[10px] font-bold text-purple-300/80">%</span>
                              </div>
                              <span className="text-[10px] text-zinc-400 truncate">
                                已确认 {lifecycleMetrics.shownotesDone}/{lifecycleMetrics.shownotesTotal} 步
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-zinc-800/90 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-purple-400 transition-all"
                                style={{ width: `${lifecycleMetrics.shownotesPercent}%` }}
                              />
                            </div>
                          </div>
                        );
                      }
                      // published: 发布倒数天数
                      const isDonePublished =
                        normalizePlanToLifecycleStage(activePlan.status) === 'published';
                      const diff = lifecycleMetrics.publishDaysDiff;
                      return (
                        <div className="py-1 flex items-baseline justify-between gap-2">
                          {isDonePublished ? (
                            <>
                              <span className="text-base font-extrabold text-emerald-300 leading-none">
                                已上线
                              </span>
                              <span className="text-[10px] text-zinc-400">发布完成</span>
                            </>
                          ) : diff === null ? (
                            <>
                              <span className="text-xl font-extrabold font-mono text-zinc-500 leading-none">
                                --
                              </span>
                              <span className="text-[10px] text-zinc-400">待定发布日</span>
                            </>
                          ) : diff > 0 ? (
                            <>
                              <div className="flex items-baseline gap-1">
                                <span className="text-xl font-extrabold font-mono text-emerald-200 leading-none">
                                  {diff >= 7 && diff % 7 === 0 ? diff / 7 : diff}
                                </span>
                                <span className="text-[10px] text-zinc-400">
                                  {diff >= 7 && diff % 7 === 0 ? '周后' : '天后'}
                                </span>
                              </div>
                              <span className="text-[10px] text-emerald-300/85">距上线倒数</span>
                            </>
                          ) : diff === 0 ? (
                            <>
                              <span className="text-base font-extrabold text-amber-300 leading-none">
                                今天
                              </span>
                              <span className="text-[10px] text-amber-200/90">计划今日发布</span>
                            </>
                          ) : (
                            <>
                              <div className="flex items-baseline gap-0.5">
                                <span className="text-xl font-extrabold font-mono text-rose-300 leading-none">
                                  +{Math.abs(diff)}
                                </span>
                                <span className="text-[10px] text-rose-300/80">天</span>
                              </div>
                              <span className="text-[10px] text-rose-300/90">已超期</span>
                            </>
                          )}
                        </div>
                      );
                    }}
                    renderStageFooter={(stageKey) => {
                      if (stageKey === 'outline') {
                        return null;
                      }

                      if (stageKey === 'recording') {
                        const recDir = activePlan.linkedRecordingDir?.trim() || '';
                        return (
                          <div className="pt-1 border-t border-zinc-800/70 space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleSelectFilesInRecordingFolder()}
                                className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 hover:border-zinc-500 text-[11px] font-medium text-zinc-200 cursor-pointer transition flex items-center justify-center gap-1 whitespace-nowrap"
                                title={
                                  recDir
                                    ? `已关联文件夹：${recDir}（点击在文件夹中选择录音或换文件夹）`
                                    : '选择录制文件夹并在其中导入录音文件'
                                }
                              >
                                <FolderOpen className="w-3 h-3 text-rose-300 shrink-0" />
                                <span className="truncate">导入录音</span>
                              </button>
                              {onOpenLifecycleTarget && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void onOpenLifecycleTarget({
                                      stage: 'recording',
                                      plan: activePlan,
                                      hosts: selectedHosts,
                                      guests: selectedGuests,
                                    })
                                  }
                                  className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 transition shadow-xs cursor-pointer bg-rose-500/20 border-rose-400/50 text-rose-100 hover:bg-rose-500/35 hover:border-rose-300 whitespace-nowrap"
                                  title="进入录制工作台开始录音"
                                >
                                  <Mic className="w-3 h-3 shrink-0" />
                                  <span className="truncate">开始录音</span>
                                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      }

                      const dep = getLifecycleStageDependency(activePlan, stageKey);
                      if (!dep.satisfied) {
                        if (stageKey === 'editing' && onOpenLifecycleTarget) {
                          return (
                            <div className="pt-1 border-t border-zinc-800/70 flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void onOpenLifecycleTarget({
                                    stage: 'editing',
                                    plan: activePlan,
                                    hosts: selectedHosts,
                                    guests: selectedGuests,
                                    forcePickProjectFile: true,
                                    bindProjectFile: (filePath, title) => {
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        linkedProjectPath: filePath,
                                        linkedProjectTitle:
                                          title ||
                                          filePath.split(/[/\\]/).pop() ||
                                          prev.linkedProjectTitle,
                                        status:
                                          normalizePlanToLifecycleStage(prev.status) === 'outline'
                                            ? 'recording'
                                            : prev.status,
                                      }));
                                    },
                                  })
                                }
                                className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 transition shadow-xs cursor-pointer bg-amber-500/20 border-amber-400/50 text-amber-100 hover:bg-amber-500/35 hover:border-amber-300"
                                title="直接选择并关联已有的 .podcraft 剪辑工程文件"
                              >
                                <span className="truncate">关联 .podcraft 工程</span>
                                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                              </button>
                            </div>
                          );
                        }
                        return (
                          <div
                            className="pt-1 border-t border-zinc-800/70 flex items-center gap-1 text-[10px] text-zinc-500"
                            title={dep.reason}
                          >
                            <Lock className="w-3 h-3 shrink-0" />
                            <span className="truncate">需先关联录制或工程</span>
                          </div>
                        );
                      }

                      if (!onOpenLifecycleTarget) return null;
                      const ctaStyleMap: Record<Exclude<EpisodeLifecycleStage, 'outline' | 'recording'>, string> = {
                        transcript:
                          'bg-cyan-500/20 border-cyan-400/50 text-cyan-100 hover:bg-cyan-500/35 hover:border-cyan-300',
                        editing:
                          'bg-amber-500/20 border-amber-400/50 text-amber-100 hover:bg-amber-500/35 hover:border-amber-300',
                        review:
                          'bg-purple-500/20 border-purple-400/50 text-purple-100 hover:bg-purple-500/35 hover:border-purple-300',
                        published:
                          'bg-emerald-500/20 border-emerald-400/50 text-emerald-100 hover:bg-emerald-500/35 hover:border-emerald-300',
                      };
                      if (stageKey === 'transcript') {
                        return (
                          <div className="pt-1 border-t border-zinc-800/70 flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void onOpenLifecycleTarget({
                                  stage: 'transcript',
                                  transcriptAction: 'transcribe',
                                  plan: activePlan,
                                  hosts: selectedHosts,
                                  guests: selectedGuests,
                                  bindProjectFile: (filePath, title) => {
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      linkedProjectPath: filePath,
                                      linkedProjectTitle:
                                        title ||
                                        filePath.split(/[/\\]/).pop() ||
                                        prev.linkedProjectTitle,
                                    }));
                                  },
                                })
                              }
                              className={`flex-1 min-w-0 px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 transition shadow-xs cursor-pointer ${ctaStyleMap.transcript}`}
                              title="打开转录设置（分开或合并音轨、云端或本地转文字），确认后开始转换"
                            >
                              <span className="truncate">开始转录</span>
                            </button>
                            <label
                              className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 hover:border-zinc-500 text-[11px] font-semibold text-zinc-200 flex items-center justify-center gap-1 transition shadow-xs cursor-pointer"
                              title="上传已有文稿或字幕文件（.srt / .vtt / .txt / .lrc）"
                            >
                              <span className="truncate">上传文稿</span>
                              <input
                                type="file"
                                accept=".srt,.vtt,.txt,.lrc,.json"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!file) return;
                                  void onOpenLifecycleTarget({
                                    stage: 'transcript',
                                    transcriptAction: 'upload',
                                    transcriptFile: file,
                                    plan: activePlan,
                                    hosts: selectedHosts,
                                    guests: selectedGuests,
                                    bindProjectFile: (filePath, title) => {
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        linkedProjectPath: filePath,
                                        linkedProjectTitle:
                                          title ||
                                          filePath.split(/[/\\]/).pop() ||
                                          prev.linkedProjectTitle,
                                        status:
                                          normalizePlanToLifecycleStage(prev.status) === 'outline'
                                            ? 'recording'
                                            : prev.status,
                                      }));
                                    },
                                  });
                                }}
                              />
                            </label>
                          </div>
                        );
                      }

                      if (
                        stageKey === 'published' &&
                        (lifecycleMetrics?.isReservedPublish || lifecycleMetrics?.isPublishedSuccess)
                      ) {
                        return (
                          <div className="pt-1 border-t border-zinc-800/70 flex items-center gap-1.5">
                            <span
                              className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold shrink-0 ${
                                lifecycleMetrics.isReservedPublish
                                  ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                                  : 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200'
                              }`}
                            >
                              {lifecycleMetrics.isReservedPublish ? '已预订发布' : '已发布'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void onOpenLifecycleTarget({
                                  stage: 'published',
                                  plan: activePlan,
                                  hosts: selectedHosts,
                                  guests: selectedGuests,
                                  bindProjectFile: (filePath, title) => {
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      linkedProjectPath: filePath,
                                      linkedProjectTitle:
                                        title ||
                                        filePath.split(/[/\\]/).pop() ||
                                        prev.linkedProjectTitle,
                                    }));
                                  },
                                })
                              }
                              className={`flex-1 min-w-0 px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 transition shadow-xs cursor-pointer ${ctaStyleMap.published}`}
                              title="前往发布页修改定时发布时间或内容"
                            >
                              <span className="truncate">修改发布</span>
                              <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                            </button>
                          </div>
                        );
                      }

                      const ctaLabel =
                        stageKey === 'editing'
                          ? '进入剪辑'
                          : stageKey === 'review'
                          ? lifecycleMetrics?.isShownotesComplete
                            ? '查看 Shownotes'
                            : '生成 Shownotes'
                          : '发布';
                      return (
                        <div className="pt-1 border-t border-zinc-800/70 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void onOpenLifecycleTarget({
                                stage: stageKey,
                                plan: activePlan,
                                hosts: selectedHosts,
                                guests: selectedGuests,
                                bindProjectFile: (filePath, title) => {
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    linkedProjectPath: filePath,
                                    linkedProjectTitle:
                                      title ||
                                      filePath.split(/[/\\]/).pop() ||
                                      prev.linkedProjectTitle,
                                    status:
                                      normalizePlanToLifecycleStage(prev.status) === 'outline'
                                        ? 'recording'
                                        : prev.status,
                                  }));
                                },
                              })
                            }
                            className={`flex-1 min-w-0 px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 transition shadow-xs cursor-pointer ${ctaStyleMap[stageKey]}`}
                            title={
                              stageKey === 'editing' && activePlan.linkedProjectPath
                                ? `打开剪辑文件：${activePlan.linkedProjectPath}`
                                : ctaLabel
                            }
                          >
                            <span className="truncate">{ctaLabel}</span>
                            <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                          </button>
                        </div>
                      );
                    }}
                  />

                  {/* 采访大纲表单（内嵌主持人与嘉宾多选选择器） */}
                  <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-3.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <label className="text-xs font-bold text-zinc-200 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                          <span>采访大纲</span>
                        </label>
                        <span className="text-[10.5px] text-zinc-400">
                          {lifecycleMetrics?.hasRecordingEvidence
                            ? '已有录音 · 无需提纲（可选补充）'
                            : '作为 AI 生成规划的初始素材'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTopView('people')}
                        className="text-[11px] text-zinc-400 hover:text-emerald-400 hover:underline cursor-pointer"
                      >
                        嘉宾库 →
                      </button>
                    </div>

                    {/* 表单内嵌：主持人与嘉宾多选选择器 */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
                            <Mic className="w-3 h-3 text-blue-400" />
                            <span>主持人 / 常驻主播</span>
                            {selectedHosts.length > 0 && (
                              <span className="px-1.5 py-0.2 rounded-full bg-blue-500/15 text-blue-300 text-[10px] font-mono">
                                {selectedHosts.length}
                              </span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickAddRole((prev) => (prev === 'host' ? null : 'host'));
                              setQuickAddName('');
                              setQuickAddTitle('');
                              setQuickAddBio('');
                            }}
                            className="px-2 py-0.5 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-[10.5px] text-blue-300 cursor-pointer transition"
                          >
                            + 新增主持人
                          </button>
                        </div>
                        <PersonMultiSelect
                          values={activePlan.hostIds}
                          options={hostMultiSelectOptions}
                          onChange={(nextHostIds) =>
                            updateActivePlan((prev) => ({
                              ...prev,
                              hostIds: nextHostIds,
                            }))
                          }
                          placeholder="点击选择本期主持人（可多选）..."
                          emptyText="暂无已注册主持人，点击下方或右上角「+ 新增主持人」"
                          accent="blue"
                          quickAddLabel="新增主持人"
                          onQuickAdd={() => {
                            setQuickAddRole('host');
                            setQuickAddName('');
                            setQuickAddTitle('');
                            setQuickAddBio('');
                          }}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
                            <Users className="w-3 h-3 text-emerald-400" />
                            <span>本期嘉宾</span>
                            {selectedGuests.length > 0 && (
                              <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-mono">
                                {selectedGuests.length}
                              </span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickAddRole((prev) => (prev === 'guest' ? null : 'guest'));
                              setQuickAddName('');
                              setQuickAddTitle('');
                              setQuickAddBio('');
                            }}
                            className="px-2 py-0.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-[10.5px] text-emerald-300 cursor-pointer transition"
                          >
                            + 新增嘉宾
                          </button>
                        </div>
                        <PersonMultiSelect
                          values={activePlan.guestIds}
                          options={guestMultiSelectOptions}
                          onChange={(nextGuestIds) =>
                            updateActivePlan((prev) => ({
                              ...prev,
                              guestIds: nextGuestIds,
                            }))
                          }
                          placeholder="点击选择本期嘉宾（可多选）..."
                          emptyText="暂无已注册嘉宾，点击下方或右上角「+ 新增嘉宾」"
                          accent="emerald"
                          quickAddLabel="新增嘉宾"
                          onQuickAdd={() => {
                            setQuickAddRole('guest');
                            setQuickAddName('');
                            setQuickAddTitle('');
                            setQuickAddBio('');
                          }}
                        />
                      </div>
                    </div>

                    {quickAddRole && (
                      <div className="p-3 rounded-xl border border-indigo-500/40 bg-zinc-950/90 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-indigo-300">
                            快速新增{quickAddRole === 'host' ? '主持人' : '嘉宾'}（同步存入人物库并选中）
                          </span>
                          <button
                            type="button"
                            onClick={() => setQuickAddRole(null)}
                            className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={quickAddName}
                            onChange={(e) => setQuickAddName(e.target.value)}
                            placeholder="姓名 *"
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                          />
                          <input
                            type="text"
                            value={quickAddTitle}
                            onChange={(e) => setQuickAddTitle(e.target.value)}
                            placeholder="头衔 / 机构（可选）"
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                          />
                        </div>
                        <input
                          type="text"
                          value={quickAddBio}
                          onChange={(e) => setQuickAddBio(e.target.value)}
                          placeholder="人物简介 / 核心背景（可选）"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setQuickAddRole(null)}
                            className="px-2.5 py-1 rounded-lg border border-zinc-700 text-[11px] text-zinc-300 cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={handleQuickAddPerson}
                            className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            添加并选中
                          </button>
                        </div>
                      </div>
                    )}

                    {selectedGuests.length > 0 && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {selectedGuests.map((g) => {
                          const display = g.nickname?.trim() || g.name;
                          return (
                            <div
                              key={g.id}
                              className="p-2 rounded-xl bg-zinc-950/80 border border-zinc-800/90 text-[11px] text-zinc-300 flex items-start gap-2"
                            >
                              {g.avatarUrl?.trim() ? (
                                <img
                                  src={g.avatarUrl}
                                  alt={display}
                                  className="w-6 h-6 rounded-full object-cover border border-zinc-700 shrink-0 mt-0.5"
                                />
                              ) : (
                                <span
                                  className="w-6 h-6 rounded-full text-[10px] font-bold text-white flex items-center justify-center shrink-0 mt-0.5"
                                  style={{ backgroundColor: g.avatarColor || '#10b981' }}
                                >
                                  {display.slice(0, 1)}
                                </span>
                              )}
                              <div className="min-w-0 flex-1 leading-relaxed">
                                <span className="font-semibold text-emerald-300">{display}</span>
                                {g.title || g.organization
                                  ? `（${[g.title, g.organization].filter(Boolean).join(' · ')}）`
                                  : ''}
                                {g.bio ? `：${g.bio.slice(0, 100)}` : ''}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <textarea
                      value={activePlan.initialIdea}
                      onChange={(e) =>
                        updateActivePlan((prev) => ({ ...prev, initialIdea: e.target.value }))
                      }
                      placeholder="输入本期采访大纲、核心主题、真实踩坑、观点冲突或关键问题，AI 将据此生成切入方向、问题列表与采访地图..."
                      className="w-full min-h-[140px] px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 leading-relaxed focus:border-indigo-500 outline-none resize-y"
                    />

                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => void handleAnalyzePlan()}
                        disabled={analyzingPlan}
                        className="w-full sm:w-auto px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-sm transition"
                      >
                        <Sparkles className={`w-3.5 h-3.5 ${analyzingPlan ? 'animate-spin' : ''}`} />
                        <span>{analyzingPlan ? '生成中...' : 'AI 生成规划'}</span>
                      </button>
                    </div>
                  </div>

                  {/* 下方工作区：子 Tab 切换与核心操作按钮 */}
                  <div
                    ref={planningSectionRef}
                    className="flex items-center justify-between gap-3 border-b border-zinc-800 pb-2.5 flex-wrap scroll-mt-4"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(
                        [
                          { id: 'topics', label: `切入方向 (${activePlan.topicSuggestions.length})` },
                          { id: 'questions', label: `问题列表 (${activePlan.questions.length})` },
                          {
                            id: 'map',
                            label: `采访地图 (${activePlan.interviewMap?.tracks?.length || 0} 主线)`,
                          },
                          { id: 'materials', label: `相关资料 (${activePlan.materials.length})` },
                          { id: 'tips', label: '控场与录前说明' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setPlanSubTab(tab.id)}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                            planSubTab === tab.id
                              ? 'bg-indigo-600 text-white'
                              : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setShareModalOpen(true)}
                        className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>发送大纲给嘉宾</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSyncPlanToPublish({
                            plan: activePlan,
                            hosts: selectedHosts,
                            guests: selectedGuests,
                          })
                        }
                        className="px-3 py-1.5 rounded-xl border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
                      >
                        同步到发布页 →
                      </button>
                    </div>
                  </div>

                  {/* SubTab 1: 切入方向（AI 生成 + 手动编辑） */}
                  {planSubTab === 'topics' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-zinc-400">
                          支持由 AI 一键分析生成，也可手动添加或直接编辑每个切入方向的标题、角度与差异化。
                        </div>
                        <button
                          type="button"
                          onClick={handleAddBlankTopicSuggestion}
                          className="px-3 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>添加切入方向</span>
                        </button>
                      </div>

                      {activePlan.tips.pastEpisodeOverlapNotes && (
                        <div className="p-3.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-xs text-amber-200 leading-relaxed">
                          <span className="font-bold">过往单集避重分析：</span>
                          {activePlan.tips.pastEpisodeOverlapNotes}
                        </div>
                      )}

                      {activePlan.tips.guestHighlights.length > 0 && (
                        <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-2">
                          <div className="text-xs font-bold text-emerald-300">嘉宾背景挖掘亮点</div>
                          <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-4">
                            {activePlan.tips.guestHighlights.map((h, i) => (
                              <li key={i}>{h}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {activePlan.topicSuggestions.length === 0 ? (
                        <div className="p-10 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                          暂无切入方向，可点击上方「AI 生成规划」或右上角「+ 添加切入方向」手动编写。
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                          {activePlan.topicSuggestions.map((t, idx) => {
                            const adopted = activePlan.selectedTopicTitle === t.title;
                            const isEditing = editingTopicId === t.id;
                            return (
                              <div
                                key={t.id}
                                className={`p-4 rounded-2xl border flex flex-col justify-between gap-3 transition ${
                                  adopted
                                    ? 'border-indigo-500 bg-indigo-500/10 shadow-sm'
                                    : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
                                }`}
                              >
                                <div className="space-y-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                                      切入方向 #{idx + 1}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingTopicId(isEditing ? null : t.id)
                                        }
                                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium flex items-center gap-1 cursor-pointer transition ${
                                          isEditing
                                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                            : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                                        }`}
                                        title={isEditing ? '完成编辑' : '编辑该切入方向'}
                                      >
                                        {isEditing ? (
                                          <>
                                            <Check className="w-3 h-3" />
                                            <span>完成</span>
                                          </>
                                        ) : (
                                          <>
                                            <Pencil className="w-3 h-3" />
                                            <span>编辑</span>
                                          </>
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const ok = await requestConfirm({
                                            title: '确认删除切入方向',
                                            message: `确定要删除切入方向「${t.title || '未命名方向'}」吗？`,
                                          });
                                          if (!ok) return;
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            topicSuggestions: prev.topicSuggestions.filter(
                                              (item) => item.id !== t.id
                                            ),
                                          }));
                                        }}
                                        className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                        title="删除该切入方向"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>

                                  {isEditing ? (
                                    <div className="space-y-2">
                                      <input
                                        type="text"
                                        value={t.title}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            selectedTopicTitle:
                                              prev.selectedTopicTitle === t.title
                                                ? val
                                                : prev.selectedTopicTitle,
                                            topicSuggestions: prev.topicSuggestions.map((item) =>
                                              item.id === t.id ? { ...item, title: val } : item
                                            ),
                                          }));
                                        }}
                                        placeholder="切入方向标题"
                                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-bold text-zinc-100"
                                      />
                                      <div>
                                        <label className="block text-[10px] text-zinc-500 mb-0.5">
                                          切入角度
                                        </label>
                                        <textarea
                                          rows={2}
                                          value={t.angle}
                                          onChange={(e) =>
                                            updateActivePlan((prev) => ({
                                              ...prev,
                                              topicSuggestions: prev.topicSuggestions.map((item) =>
                                                item.id === t.id
                                                  ? { ...item, angle: e.target.value }
                                                  : item
                                              ),
                                            }))
                                          }
                                          placeholder="核心切入视角..."
                                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-zinc-500 mb-0.5">
                                          听众钩子
                                        </label>
                                        <input
                                          type="text"
                                          value={t.audienceHook}
                                          onChange={(e) =>
                                            updateActivePlan((prev) => ({
                                              ...prev,
                                              topicSuggestions: prev.topicSuggestions.map((item) =>
                                                item.id === t.id
                                                  ? { ...item, audienceHook: e.target.value }
                                                  : item
                                              ),
                                            }))
                                          }
                                          placeholder="为什么听众会点进来听..."
                                          className="w-full px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-300"
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-zinc-500 mb-0.5">
                                          差异化亮点
                                        </label>
                                        <input
                                          type="text"
                                          value={t.differentiation}
                                          onChange={(e) =>
                                            updateActivePlan((prev) => ({
                                              ...prev,
                                              topicSuggestions: prev.topicSuggestions.map((item) =>
                                                item.id === t.id
                                                  ? { ...item, differentiation: e.target.value }
                                                  : item
                                              ),
                                            }))
                                          }
                                          placeholder="与常规访谈的不同之处..."
                                          className="w-full px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-300"
                                        />
                                      </div>
                                    </div>
                                  ) : (
                                    <div
                                      onDoubleClick={() => setEditingTopicId(t.id)}
                                      className="space-y-2.5"
                                    >
                                      <h3 className="text-sm font-bold text-zinc-100 leading-snug">
                                        {t.title || '未命名切入方向'}
                                      </h3>
                                      {t.angle && (
                                        <p className="text-xs text-zinc-300 leading-relaxed">
                                          {t.angle}
                                        </p>
                                      )}
                                      {(t.audienceHook || t.differentiation) && (
                                        <div className="space-y-1.5 pt-1 border-t border-zinc-800/80 text-[11px]">
                                          {t.audienceHook && (
                                            <div className="flex items-start gap-1.5 text-amber-200/90">
                                              <span className="px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] shrink-0">
                                                听众钩子
                                              </span>
                                              <span className="leading-snug">{t.audienceHook}</span>
                                            </div>
                                          )}
                                          {t.differentiation && (
                                            <div className="flex items-start gap-1.5 text-emerald-200/90">
                                              <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] shrink-0">
                                                差异化
                                              </span>
                                              <span className="leading-snug">{t.differentiation}</span>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      selectedTopicTitle: adopted ? '' : t.title,
                                    }))
                                  }
                                  className={`w-full py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                                    adopted
                                      ? 'bg-indigo-600 text-white'
                                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                                  }`}
                                >
                                  {adopted ? '✓ 已设为本期主方向' : '设为本期主方向'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* SubTab 2: 问题列表 */}
                  {planSubTab === 'questions' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-zinc-400">
                          勾选「嘉宾可见」的问题会在发送给嘉宾的大纲中展示；取消勾选则仅主持人内部保留。
                        </div>
                        <div className="flex items-center gap-1.5">
                          {STAGE_ORDER.map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => handleAddBlankQuestion(st)}
                              className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer"
                            >
                              + {QUESTION_STAGE_LABELS[st]}
                            </button>
                          ))}
                        </div>
                      </div>

                      {activePlan.questions.length === 0 ? (
                        <div className="p-10 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                          暂无访谈问题，可点击上方按钮手动添加或运行「AI 分析选题与问题」。
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {activePlan.questions.map((q, idx) => {
                            const isEditing = editingQuestionId === q.id;
                            const stageBadgeCls =
                              q.stage === 'warmup'
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                : q.stage === 'core'
                                ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35'
                                : q.stage === 'counterpoint'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';

                            return (
                              <div
                                key={q.id}
                                onContextMenu={(e) => {
                                  const items: ContextMenuItem[] = [
                                    {
                                      type: 'header',
                                      id: `hdr-q-${q.id}`,
                                      label: `问题 Q${idx + 1} · ${QUESTION_STAGE_LABELS[q.stage]}`,
                                    },
                                    {
                                      type: 'action',
                                      id: 'q-edit',
                                      label: isEditing ? '完成编辑' : '编辑问题…',
                                      icon: Pencil,
                                      onSelect: () =>
                                        setEditingQuestionId(isEditing ? null : q.id),
                                    },
                                    {
                                      type: 'action',
                                      id: 'q-up',
                                      label: '上移问题',
                                      icon: ArrowUp,
                                      disabled: idx === 0,
                                      onSelect: () => handleMoveQuestion(q.id, -1),
                                    },
                                    {
                                      type: 'action',
                                      id: 'q-down',
                                      label: '下移问题',
                                      icon: ArrowDown,
                                      disabled: idx >= activePlan.questions.length - 1,
                                      onSelect: () => handleMoveQuestion(q.id, 1),
                                    },
                                    {
                                      type: 'submenu',
                                      id: 'q-stage',
                                      label: '切换提问阶段',
                                      icon: GitBranch,
                                      items: STAGE_ORDER.map((st) => ({
                                        type: 'action',
                                        id: `q-stage-${st}`,
                                        label: QUESTION_STAGE_LABELS[st],
                                        checked: q.stage === st,
                                        onSelect: () =>
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            questions: prev.questions.map((item) =>
                                              item.id === q.id ? { ...item, stage: st } : item
                                            ),
                                          })),
                                      })),
                                    },
                                    {
                                      type: 'action',
                                      id: 'q-copy',
                                      label: '复制问题文本',
                                      icon: Copy,
                                      onSelect: () => {
                                        void copyTextToClipboard(q.question).then((ok) => {
                                          if (ok) onNotify('已复制问题文本');
                                        });
                                      },
                                    },
                                    { type: 'separator', id: 'sep-q-1' },
                                    {
                                      type: 'action',
                                      id: 'q-del',
                                      label: '删除问题',
                                      icon: Trash2,
                                      tone: 'danger',
                                      onSelect: async () => {
                                        const ok = await requestConfirm({
                                          title: '确认删除问题',
                                          message: `确定要删除问题 Q${idx + 1}「${q.question || ''}」吗？`,
                                        });
                                        if (!ok) return;
                                        updateActivePlan((prev) => ({
                                          ...prev,
                                          questions: prev.questions.filter((item) => item.id !== q.id),
                                        }));
                                      },
                                    },
                                  ];
                                  openContextMenuFromEvent(e, items);
                                }}
                                className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 transition space-y-2.5"
                              >
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs font-mono font-bold text-zinc-400">
                                      Q{idx + 1}
                                    </span>
                                    {isEditing ? (
                                      <>
                                        <CustomSelect
                                          size="xs"
                                          value={q.stage}
                                          options={STAGE_ORDER.map((st) => ({
                                            value: st,
                                            label: QUESTION_STAGE_LABELS[st],
                                          }))}
                                          onChange={(val) =>
                                            updateActivePlan((prev) => ({
                                              ...prev,
                                              questions: prev.questions.map((item) =>
                                                item.id === q.id
                                                  ? { ...item, stage: val as PlanQuestionStage }
                                                  : item
                                              ),
                                            }))
                                          }
                                          menuMinWidth={120}
                                        />
                                        <label className="flex items-center gap-1 text-[11px] text-zinc-400">
                                          <span>预计</span>
                                          <input
                                            type="number"
                                            min={1}
                                            max={60}
                                            value={q.estimatedMin}
                                            onChange={(e) =>
                                              updateActivePlan((prev) => ({
                                                ...prev,
                                                questions: prev.questions.map((item) =>
                                                  item.id === q.id
                                                    ? {
                                                        ...item,
                                                        estimatedMin: Number(e.target.value) || 5,
                                                      }
                                                    : item
                                                ),
                                              }))
                                            }
                                            className="w-12 px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-zinc-100 text-center"
                                          />
                                          <span>分钟</span>
                                        </label>
                                      </>
                                    ) : (
                                      <>
                                        <span
                                          className={`px-2 py-0.5 rounded-md border text-[10.5px] font-semibold ${stageBadgeCls}`}
                                        >
                                          {QUESTION_STAGE_LABELS[q.stage]}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-md bg-zinc-800/80 text-[10.5px] font-mono text-zinc-300">
                                          约 {q.estimatedMin} 分钟
                                        </span>
                                      </>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateActivePlan((prev) => ({
                                          ...prev,
                                          questions: prev.questions.map((item) =>
                                            item.id === q.id
                                              ? { ...item, guestVisible: !item.guestVisible }
                                              : item
                                          ),
                                        }))
                                      }
                                      className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 border cursor-pointer ${
                                        q.guestVisible
                                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                          : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                                      }`}
                                    >
                                      {q.guestVisible ? (
                                        <>
                                          <Eye className="w-3 h-3" />
                                          <span>嘉宾可见</span>
                                        </>
                                      ) : (
                                        <>
                                          <EyeOff className="w-3 h-3" />
                                          <span>仅内部</span>
                                        </>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingQuestionId(isEditing ? null : q.id)
                                      }
                                      className={`px-2 py-0.5 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer transition ${
                                        isEditing
                                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                          : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                                      }`}
                                    >
                                      {isEditing ? (
                                        <>
                                          <Check className="w-3 h-3" />
                                          <span>完成</span>
                                        </>
                                      ) : (
                                        <>
                                          <Pencil className="w-3 h-3" />
                                          <span>编辑</span>
                                        </>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleMoveQuestion(q.id, -1)}
                                      className="p-1 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                                      title="上移"
                                    >
                                      <ArrowUp className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleMoveQuestion(q.id, 1)}
                                      className="p-1 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                                      title="下移"
                                    >
                                      <ArrowDown className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const ok = await requestConfirm({
                                          title: '确认删除问题',
                                          message: `确定要删除问题 Q${idx + 1}「${q.question || ''}」吗？`,
                                        });
                                        if (!ok) return;
                                        updateActivePlan((prev) => ({
                                          ...prev,
                                          questions: prev.questions.filter(
                                            (item) => item.id !== q.id
                                          ),
                                        }));
                                      }}
                                      className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                      title="删除"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {isEditing ? (
                                  <div className="space-y-2 pt-1">
                                    <textarea
                                      rows={2}
                                      value={q.question}
                                      onChange={(e) =>
                                        updateActivePlan((prev) => ({
                                          ...prev,
                                          questions: prev.questions.map((item) =>
                                            item.id === q.id
                                              ? { ...item, question: e.target.value }
                                              : item
                                          ),
                                        }))
                                      }
                                      className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                                    />
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                      <input
                                        type="text"
                                        value={q.intent}
                                        onChange={(e) =>
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            questions: prev.questions.map((item) =>
                                              item.id === q.id
                                                ? { ...item, intent: e.target.value }
                                                : item
                                            ),
                                          }))
                                        }
                                        placeholder="提问意图（内部参考）"
                                        className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300"
                                      />
                                      <input
                                        type="text"
                                        value={q.followUps.join(' / ')}
                                        onChange={(e) =>
                                          updateActivePlan((prev) => ({
                                            ...prev,
                                            questions: prev.questions.map((item) =>
                                              item.id === q.id
                                                ? {
                                                    ...item,
                                                    followUps: e.target.value
                                                      .split('/')
                                                      .map((s) => s.trim())
                                                      .filter(Boolean),
                                                  }
                                                : item
                                            ),
                                          }))
                                        }
                                        placeholder="追问方向（用 / 分隔）"
                                        className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300"
                                      />
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    onDoubleClick={() => setEditingQuestionId(q.id)}
                                    className="space-y-2"
                                  >
                                    <p className="text-[13px] font-semibold text-zinc-100 leading-relaxed">
                                      {q.question || '（点击右侧编辑填写问题）'}
                                    </p>
                                    {(q.intent || q.followUps.length > 0) && (
                                      <div className="space-y-1.5 pt-1.5 border-t border-zinc-800/70 text-[11px]">
                                        {q.intent && (
                                          <div className="text-zinc-400">
                                            <span className="text-zinc-500 font-medium">
                                              提问意图：
                                            </span>
                                            <span>{q.intent}</span>
                                          </div>
                                        )}
                                        {q.followUps.length > 0 && (
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-zinc-500 font-medium">追问：</span>
                                            {q.followUps.map((fu, fIdx) => (
                                              <span
                                                key={fIdx}
                                                className="px-2 py-0.5 rounded-md bg-zinc-800/80 border border-zinc-700/70 text-zinc-300"
                                              >
                                                {fu}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* SubTab 3: 采访地图（多主线 + 可能支线可视化路线图） */}
                  {planSubTab === 'map' && (
                    <div className="space-y-4">
                      <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-zinc-100 flex items-center gap-1.5">
                            <MapIcon className="w-4 h-4 text-indigo-400" />
                            <span>采访地图（多主线 + 可能支线）</span>
                          </div>
                          <p className="text-[11px] text-zinc-400 mt-0.5">
                            规划多条并行的对谈主线与关键节点，并为每个节点预设“如果嘉宾聊到……”的支线追问路径。
                          </p>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={handleGenerateInterviewMapOnly}
                            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>AI 生成/刷新路线图</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateInterviewMap((prevMap) => {
                                const idx = prevMap.tracks.length;
                                const newTrack = createEmptyInterviewMapTrack(
                                  {
                                    name: `主线 ${idx + 1}：新对谈主线`,
                                    nodes: [
                                      createEmptyInterviewMapNode({
                                        title: '起始节点',
                                        goal: '引出本主线核心话题',
                                      }),
                                    ],
                                  },
                                  idx
                                );
                                return { ...prevMap, tracks: [...prevMap.tracks, newTrack] };
                              })
                            }
                            className="px-3 py-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>新增主线</span>
                          </button>
                        </div>
                      </div>

                      <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-900/40 flex items-center gap-2">
                        <span className="text-[11px] font-semibold text-zinc-400 shrink-0">
                          路线图控场备注:
                        </span>
                        <input
                          type="text"
                          value={activePlan.interviewMap?.notes || ''}
                          onChange={(e) =>
                            updateInterviewMap((prevMap) => ({
                              ...prevMap,
                              notes: e.target.value,
                            }))
                          }
                          placeholder="例如：主线之间可根据嘉宾状态随时跳转，遇到高能故事优先走虚线支线..."
                          className="flex-1 bg-transparent text-xs text-zinc-200 focus:outline-none"
                        />
                      </div>

                      {!activePlan.interviewMap || activePlan.interviewMap.tracks.length === 0 ? (
                        <div className="p-10 rounded-2xl border border-dashed border-zinc-800 text-center space-y-3">
                          <div className="text-xs text-zinc-500">
                            暂无采访地图，可点击「AI 生成/刷新路线图」自动生成多主线与支线，或点击「+ 新增主线」手动绘制。
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {activePlan.interviewMap.tracks.map((track, trackIdx) => {
                            const trackColor =
                              track.color ||
                              INTERVIEW_MAP_TRACK_COLORS[
                                trackIdx % INTERVIEW_MAP_TRACK_COLORS.length
                              ];
                            return (
                              <div
                                key={track.id}
                                className="rounded-2xl border border-zinc-800 bg-zinc-900/50 overflow-hidden"
                              >
                                {/* 主线头部 */}
                                <div
                                  className="px-4 py-3 border-b border-zinc-800 bg-zinc-900/90 flex flex-wrap items-center justify-between gap-2"
                                  style={{ borderLeft: `4px solid ${trackColor}` }}
                                >
                                  <div className="flex items-center gap-2.5 flex-1 min-w-[240px]">
                                    <span
                                      className="w-2.5 h-2.5 rounded-full shrink-0"
                                      style={{ backgroundColor: trackColor }}
                                    />
                                    <input
                                      type="text"
                                      value={track.name}
                                      onChange={(e) =>
                                        updateInterviewMap((prevMap) => ({
                                          ...prevMap,
                                          tracks: prevMap.tracks.map((tr) =>
                                            tr.id === track.id
                                              ? { ...tr, name: e.target.value }
                                              : tr
                                          ),
                                        }))
                                      }
                                      className="flex-1 bg-zinc-950/80 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs font-bold text-zinc-100"
                                    />
                                    <input
                                      type="text"
                                      value={track.summary || ''}
                                      onChange={(e) =>
                                        updateInterviewMap((prevMap) => ({
                                          ...prevMap,
                                          tracks: prevMap.tracks.map((tr) =>
                                            tr.id === track.id
                                              ? { ...tr, summary: e.target.value }
                                              : tr
                                          ),
                                        }))
                                      }
                                      placeholder="主线脉络说明（可选）"
                                      className="hidden md:block flex-1 bg-zinc-950/60 border border-zinc-800 rounded-lg px-2.5 py-1 text-[11px] text-zinc-300"
                                    />
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <div className="flex items-center gap-1">
                                      {INTERVIEW_MAP_TRACK_COLORS.map((c) => (
                                        <button
                                          key={c}
                                          type="button"
                                          onClick={() =>
                                            updateInterviewMap((prevMap) => ({
                                              ...prevMap,
                                              tracks: prevMap.tracks.map((tr) =>
                                                tr.id === track.id ? { ...tr, color: c } : tr
                                              ),
                                            }))
                                          }
                                          style={{ backgroundColor: c }}
                                          className={`w-3.5 h-3.5 rounded-full cursor-pointer ${
                                            trackColor === c ? 'ring-2 ring-white/80' : 'opacity-50'
                                          }`}
                                          title="切换主线颜色"
                                        />
                                      ))}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateInterviewMap((prevMap) => ({
                                          ...prevMap,
                                          tracks: prevMap.tracks.map((tr) =>
                                            tr.id === track.id
                                              ? {
                                                  ...tr,
                                                  nodes: [
                                                    ...tr.nodes,
                                                    createEmptyInterviewMapNode({
                                                      title: `节点 ${tr.nodes.length + 1}`,
                                                    }),
                                                  ],
                                                }
                                              : tr
                                          ),
                                        }))
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 font-medium cursor-pointer"
                                    >
                                      + 添加节点
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const ok = await requestConfirm({
                                          title: '确认删除主线',
                                          message: '确定要删除该主线及其下所有节点吗？',
                                        });
                                        if (!ok) return;
                                        updateInterviewMap((prevMap) => ({
                                          ...prevMap,
                                          tracks: prevMap.tracks.filter((tr) => tr.id !== track.id),
                                        }));
                                      }}
                                      className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                      title="删除该主线"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {/* 主线节点可视化横向路线图 */}
                                <div className="p-4 overflow-x-auto">
                                  {track.nodes.length === 0 ? (
                                    <div className="py-6 text-center text-xs text-zinc-500">
                                      当前主线暂无节点，点击右上角「+ 添加节点」开始绘制。
                                    </div>
                                  ) : (
                                    <div className="flex items-start gap-3 min-w-max">
                                      {track.nodes.map((node, nodeIdx) => (
                                        <React.Fragment key={node.id}>
                                          <div className="w-80 shrink-0 space-y-2.5">
                                            {/* 主线节点卡片 */}
                                            <div
                                              className="p-3.5 rounded-xl border border-zinc-700/80 bg-zinc-950/90 space-y-2 shadow-sm"
                                              style={{ borderTop: `3px solid ${trackColor}` }}
                                            >
                                              <div className="flex items-center justify-between gap-1.5">
                                                <span
                                                  className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white"
                                                  style={{ backgroundColor: trackColor }}
                                                >
                                                  {String(nodeIdx + 1).padStart(2, '0')}
                                                </span>
                                                <input
                                                  type="text"
                                                  value={node.title}
                                                  onChange={(e) =>
                                                    updateInterviewMap((prevMap) => ({
                                                      ...prevMap,
                                                      tracks: prevMap.tracks.map((tr) =>
                                                        tr.id === track.id
                                                          ? {
                                                              ...tr,
                                                              nodes: tr.nodes.map((nd) =>
                                                                nd.id === node.id
                                                                  ? { ...nd, title: e.target.value }
                                                                  : nd
                                                              ),
                                                            }
                                                          : tr
                                                      ),
                                                    }))
                                                  }
                                                  placeholder="节点名称"
                                                  className="flex-1 min-w-0 bg-transparent border-b border-zinc-800 focus:border-indigo-500 px-1 py-0.5 text-xs font-bold text-zinc-100 focus:outline-none"
                                                />
                                                <div className="flex items-center gap-0.5 shrink-0">
                                                  {nodeIdx > 0 && (
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        updateInterviewMap((prevMap) => ({
                                                          ...prevMap,
                                                          tracks: prevMap.tracks.map((tr) => {
                                                            if (tr.id !== track.id) return tr;
                                                            const next = [...tr.nodes];
                                                            const [moved] = next.splice(nodeIdx, 1);
                                                            next.splice(nodeIdx - 1, 0, moved);
                                                            return { ...tr, nodes: next };
                                                          }),
                                                        }))
                                                      }
                                                      className="p-0.5 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                                      title="前移节点"
                                                    >
                                                      ←
                                                    </button>
                                                  )}
                                                  {nodeIdx < track.nodes.length - 1 && (
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        updateInterviewMap((prevMap) => ({
                                                          ...prevMap,
                                                          tracks: prevMap.tracks.map((tr) => {
                                                            if (tr.id !== track.id) return tr;
                                                            const next = [...tr.nodes];
                                                            const [moved] = next.splice(nodeIdx, 1);
                                                            next.splice(nodeIdx + 1, 0, moved);
                                                            return { ...tr, nodes: next };
                                                          }),
                                                        }))
                                                      }
                                                      className="p-0.5 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                                      title="后移节点"
                                                    >
                                                      →
                                                    </button>
                                                  )}
                                                  <button
                                                    type="button"
                                                    onClick={async () => {
                                                      const ok = await requestConfirm({
                                                        title: '确认删除节点',
                                                        message: `确定要删除节点「${node.title || '未命名节点'}」吗？`,
                                                      });
                                                      if (!ok) return;
                                                      updateInterviewMap((prevMap) => ({
                                                        ...prevMap,
                                                        tracks: prevMap.tracks.map((tr) =>
                                                          tr.id === track.id
                                                            ? {
                                                                ...tr,
                                                                nodes: tr.nodes.filter(
                                                                  (nd) => nd.id !== node.id
                                                                ),
                                                              }
                                                            : tr
                                                        ),
                                                      }));
                                                    }}
                                                    className="p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                                    title="删除节点"
                                                  >
                                                    <Trash2 className="w-3 h-3" />
                                                  </button>
                                                </div>
                                              </div>

                                              <input
                                                type="text"
                                                value={node.goal}
                                                onChange={(e) =>
                                                  updateInterviewMap((prevMap) => ({
                                                    ...prevMap,
                                                    tracks: prevMap.tracks.map((tr) =>
                                                      tr.id === track.id
                                                        ? {
                                                            ...tr,
                                                            nodes: tr.nodes.map((nd) =>
                                                              nd.id === node.id
                                                                ? { ...nd, goal: e.target.value }
                                                                : nd
                                                            ),
                                                          }
                                                        : tr
                                                    ),
                                                  }))
                                                }
                                                placeholder="节点目标 / 切入意图..."
                                                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300"
                                              />

                                              <textarea
                                                rows={2}
                                                value={node.keyQuestion}
                                                onChange={(e) =>
                                                  updateInterviewMap((prevMap) => ({
                                                    ...prevMap,
                                                    tracks: prevMap.tracks.map((tr) =>
                                                      tr.id === track.id
                                                        ? {
                                                            ...tr,
                                                            nodes: tr.nodes.map((nd) =>
                                                              nd.id === node.id
                                                                ? {
                                                                    ...nd,
                                                                    keyQuestion: e.target.value,
                                                                  }
                                                                : nd
                                                            ),
                                                          }
                                                        : tr
                                                    ),
                                                  }))
                                                }
                                                placeholder="核心主问题..."
                                                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 leading-snug"
                                              />

                                              <div className="flex items-center justify-between pt-0.5">
                                                <span className="text-[10px] text-zinc-500">
                                                  可能支线 ({node.branches.length})
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    updateInterviewMap((prevMap) => ({
                                                      ...prevMap,
                                                      tracks: prevMap.tracks.map((tr) =>
                                                        tr.id === track.id
                                                          ? {
                                                              ...tr,
                                                              nodes: tr.nodes.map((nd) =>
                                                                nd.id === node.id
                                                                  ? {
                                                                      ...nd,
                                                                      branches: [
                                                                        ...nd.branches,
                                                                        createEmptyInterviewMapBranch(),
                                                                      ],
                                                                    }
                                                                  : nd
                                                              ),
                                                            }
                                                          : tr
                                                      ),
                                                    }))
                                                  }
                                                  className="px-2 py-0.5 rounded border border-zinc-700 hover:border-indigo-500/50 bg-zinc-900 text-[10px] text-indigo-300 flex items-center gap-1 cursor-pointer"
                                                >
                                                  <GitBranch className="w-2.5 h-2.5" />
                                                  <span>+ 添加支线</span>
                                                </button>
                                              </div>
                                            </div>

                                            {/* 节点的可能支线列表 */}
                                            {node.branches.length > 0 && (
                                              <div className="pl-4 ml-3 border-l-2 border-dashed border-zinc-700 space-y-2">
                                                {node.branches.map((br) => (
                                                  <div
                                                    key={br.id}
                                                    className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-1.5 relative"
                                                  >
                                                    <div className="flex items-center justify-between gap-1.5">
                                                      <div className="flex items-center gap-1.5">
                                                        <GitBranch className="w-3 h-3 text-amber-400 shrink-0" />
                                                        <CustomSelect
                                                          size="xs"
                                                          value={br.tone || 'deepen'}
                                                          options={Object.entries(
                                                            INTERVIEW_MAP_BRANCH_TONE_LABELS
                                                          ).map(([k, v]) => ({
                                                            value: k as InterviewMapBranchTone,
                                                            label: v,
                                                          }))}
                                                          onChange={(val) =>
                                                            updateInterviewMap((prevMap) => ({
                                                              ...prevMap,
                                                              tracks: prevMap.tracks.map((tr) =>
                                                                tr.id === track.id
                                                                  ? {
                                                                      ...tr,
                                                                      nodes: tr.nodes.map((nd) =>
                                                                        nd.id === node.id
                                                                          ? {
                                                                              ...nd,
                                                                              branches:
                                                                                nd.branches.map(
                                                                                  (b) =>
                                                                                    b.id === br.id
                                                                                      ? {
                                                                                          ...b,
                                                                                          tone: val as InterviewMapBranchTone,
                                                                                        }
                                                                                      : b
                                                                                ),
                                                                            }
                                                                          : nd
                                                                      ),
                                                                    }
                                                                  : tr
                                                              ),
                                                            }))
                                                          }
                                                          menuMinWidth={112}
                                                        />
                                                      </div>
                                                      <button
                                                        type="button"
                                                        onClick={async () => {
                                                          const ok = await requestConfirm({
                                                            title: '确认删除支线',
                                                            message: `确定要删除支线「${br.label || '未命名支线'}」吗？`,
                                                          });
                                                          if (!ok) return;
                                                          updateInterviewMap((prevMap) => ({
                                                            ...prevMap,
                                                            tracks: prevMap.tracks.map((tr) =>
                                                              tr.id === track.id
                                                                ? {
                                                                    ...tr,
                                                                    nodes: tr.nodes.map((nd) =>
                                                                      nd.id === node.id
                                                                        ? {
                                                                            ...nd,
                                                                            branches:
                                                                              nd.branches.filter(
                                                                                (b) =>
                                                                                  b.id !== br.id
                                                                              ),
                                                                          }
                                                                        : nd
                                                                    ),
                                                                  }
                                                                : tr
                                                            ),
                                                          }));
                                                        }}
                                                        className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                                                        title="删除支线"
                                                      >
                                                        <X className="w-3 h-3" />
                                                      </button>
                                                    </div>
                                                    <input
                                                      type="text"
                                                      value={br.label}
                                                      onChange={(e) =>
                                                        updateInterviewMap((prevMap) => ({
                                                          ...prevMap,
                                                          tracks: prevMap.tracks.map((tr) =>
                                                            tr.id === track.id
                                                              ? {
                                                                  ...tr,
                                                                  nodes: tr.nodes.map((nd) =>
                                                                    nd.id === node.id
                                                                      ? {
                                                                          ...nd,
                                                                          branches: nd.branches.map(
                                                                            (b) =>
                                                                              b.id === br.id
                                                                                ? {
                                                                                    ...b,
                                                                                    label:
                                                                                      e.target
                                                                                        .value,
                                                                                  }
                                                                                : b
                                                                          ),
                                                                        }
                                                                      : nd
                                                                  ),
                                                                }
                                                              : tr
                                                          ),
                                                        }))
                                                      }
                                                      placeholder="触发条件（如：嘉宾聊到某争议）"
                                                      className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] font-medium text-zinc-200"
                                                    />
                                                    <textarea
                                                      rows={2}
                                                      value={br.prompt}
                                                      onChange={(e) =>
                                                        updateInterviewMap((prevMap) => ({
                                                          ...prevMap,
                                                          tracks: prevMap.tracks.map((tr) =>
                                                            tr.id === track.id
                                                              ? {
                                                                  ...tr,
                                                                  nodes: tr.nodes.map((nd) =>
                                                                    nd.id === node.id
                                                                      ? {
                                                                          ...nd,
                                                                          branches: nd.branches.map(
                                                                            (b) =>
                                                                              b.id === br.id
                                                                                ? {
                                                                                    ...b,
                                                                                    prompt:
                                                                                      e.target
                                                                                        .value,
                                                                                  }
                                                                                : b
                                                                          ),
                                                                        }
                                                                      : nd
                                                                  ),
                                                                }
                                                              : tr
                                                          ),
                                                        }))
                                                      }
                                                      placeholder="支线追问 / 展开方向..."
                                                      className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300"
                                                    />
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                          </div>

                                          {nodeIdx < track.nodes.length - 1 && (
                                            <div className="pt-12 text-zinc-500 font-bold text-base select-none shrink-0">
                                              →
                                            </div>
                                          )}
                                        </React.Fragment>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* SubTab 5: 提问建议与控场策略 */}
                  {planSubTab === 'tips' && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {(
                        [
                          { key: 'pacingTips', label: '节奏与时长分配建议', color: 'text-blue-300', dotCls: 'bg-blue-400' },
                          {
                            key: 'sensitiveAvoidances',
                            label: '避坑与敏感点提醒（仅内部可见）',
                            color: 'text-amber-300',
                            dotCls: 'bg-amber-400',
                          },
                          {
                            key: 'breakthroughTechniques',
                            label: '破冰与深度追问技巧',
                            color: 'text-emerald-300',
                            dotCls: 'bg-emerald-400',
                          },
                          { key: 'hostDivisionTips', label: '主持人控场与分工建议', color: 'text-purple-300', dotCls: 'bg-purple-400' },
                        ] as const
                      ).map((block) => {
                        const isEditing = editingTipKey === block.key;
                        const items = activePlan.tips[block.key].filter((line) => line.trim());
                        return (
                          <div
                            key={block.key}
                            className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className={`text-xs font-bold ${block.color}`}>{block.label}</div>
                              <button
                                type="button"
                                onClick={() => setEditingTipKey(isEditing ? null : block.key)}
                                className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium flex items-center gap-1 cursor-pointer transition ${
                                  isEditing
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                                }`}
                              >
                                {isEditing ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>完成</span>
                                  </>
                                ) : (
                                  <>
                                    <Pencil className="w-3 h-3" />
                                    <span>编辑</span>
                                  </>
                                )}
                              </button>
                            </div>
                            {isEditing ? (
                              <textarea
                                rows={5}
                                value={activePlan.tips[block.key].join('\n')}
                                onChange={(e) =>
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    tips: {
                                      ...prev.tips,
                                      [block.key]: e.target.value.split('\n'),
                                    },
                                  }))
                                }
                                placeholder="每行一条建议..."
                                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-200 leading-relaxed"
                              />
                            ) : items.length === 0 ? (
                              <div
                                onDoubleClick={() => setEditingTipKey(block.key)}
                                className="py-4 text-center text-[11px] text-zinc-500 border border-dashed border-zinc-800 rounded-xl"
                              >
                                暂无内容，点击右上角「编辑」或「AI 生成规划」自动填充
                              </div>
                            ) : (
                              <ul
                                onDoubleClick={() => setEditingTipKey(block.key)}
                                className="space-y-1.5 text-xs text-zinc-300 leading-relaxed"
                              >
                                {items.map((line, i) => (
                                  <li key={i} className="flex items-start gap-2">
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${block.dotCls}`}
                                    />
                                    <span>{line}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })}

                      <div className="md:col-span-2 p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-bold text-zinc-200">
                            给嘉宾的录前温馨说明（会附带在嘉宾大纲顶部）
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingTipKey(editingTipKey === 'guestNotes' ? null : 'guestNotes')
                            }
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium flex items-center gap-1 cursor-pointer transition ${
                              editingTipKey === 'guestNotes'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                            }`}
                          >
                            {editingTipKey === 'guestNotes' ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>完成</span>
                              </>
                            ) : (
                              <>
                                <Pencil className="w-3 h-3" />
                                <span>编辑</span>
                              </>
                            )}
                          </button>
                        </div>
                        {editingTipKey === 'guestNotes' ? (
                          <textarea
                            rows={3}
                            value={activePlan.guestNotes}
                            onChange={(e) =>
                              updateActivePlan((prev) => ({ ...prev, guestNotes: e.target.value }))
                            }
                            placeholder="例如：本次录制节奏轻松，问题提纲供您提前熟悉，录音时支持随时口误重说或后期剪辑删除..."
                            className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-200"
                          />
                        ) : activePlan.guestNotes?.trim() ? (
                          <p
                            onDoubleClick={() => setEditingTipKey('guestNotes')}
                            className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap"
                          >
                            {activePlan.guestNotes}
                          </p>
                        ) : (
                          <div
                            onDoubleClick={() => setEditingTipKey('guestNotes')}
                            className="py-3 text-center text-[11px] text-zinc-500 border border-dashed border-zinc-800 rounded-xl"
                          >
                            暂无录前说明，点击右上角「编辑」添加
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SubTab 4: 相关资料收集 */}
                  {planSubTab === 'materials' && (
                    <div className="space-y-4">
                      <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 space-y-3">
                        <div className="text-xs font-bold text-zinc-200 flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-amber-400" />
                          <span>收集节目相关资料（文章 / 书籍 / 播客 / 调研笔记）</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                          <CustomSelect
                            size="md"
                            value={matType}
                            options={Object.entries(MATERIAL_TYPE_LABELS).map(([k, v]) => ({
                              value: k as PlanMaterialType,
                              label: v,
                            }))}
                            onChange={(val) => setMatType(val as PlanMaterialType)}
                            className="w-full rounded-lg"
                          />
                          <div className="sm:col-span-3 flex gap-2">
                            <input
                              type="url"
                              value={matUrl}
                              onChange={(e) => setMatUrl(e.target.value)}
                              placeholder="资料链接 URL（可选，支持一键提取网页标题和摘要）"
                              className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                            />
                            <button
                              type="button"
                              onClick={() => void handleFetchMaterialUrlMeta()}
                              disabled={fetchingUrlMeta}
                              className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 shrink-0 cursor-pointer"
                            >
                              {fetchingUrlMeta ? '提取中...' : '抓取标题摘要'}
                            </button>
                          </div>
                        </div>
                        <input
                          type="text"
                          value={matTitle}
                          onChange={(e) => setMatTitle(e.target.value)}
                          placeholder="资料名称 / 书名 / 文章标题"
                          className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                        />
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={matSummary}
                            onChange={(e) => setMatSummary(e.target.value)}
                            placeholder="核心摘录 / 与本期节目的关联点..."
                            className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                          />
                          <button
                            type="button"
                            onClick={handleAddMaterial}
                            className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            + 添加资料
                          </button>
                        </div>
                      </div>

                      {activePlan.materials.length === 0 ? (
                        <div className="p-8 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                          暂无相关资料，可在上方添加链接、书籍或从「节目 RSS 与过往单集」引用往期节目。
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {activePlan.materials.map((m) => (
                            <div
                              key={m.id}
                              onContextMenu={(e) => {
                                const items: ContextMenuItem[] = [
                                  {
                                    type: 'header',
                                    id: `hdr-mat-${m.id}`,
                                    label: `资料 · ${m.title}`,
                                    meta: MATERIAL_TYPE_LABELS[m.type],
                                  },
                                ];
                                if (m.url) {
                                  items.push({
                                    type: 'action',
                                    id: 'mat-copy-url',
                                    label: '复制资料链接',
                                    icon: Link2,
                                    onSelect: () => {
                                      void copyTextToClipboard(m.url!).then((ok) => {
                                        if (ok) onNotify('已复制资料链接');
                                      });
                                    },
                                  });
                                }
                                items.push(
                                  {
                                    type: 'action',
                                    id: 'mat-copy-summary',
                                    label: '复制标题与摘要',
                                    icon: Copy,
                                    onSelect: () => {
                                      const text = [m.title, m.url, m.summary]
                                        .filter(Boolean)
                                        .join('\n');
                                      void copyTextToClipboard(text).then((ok) => {
                                        if (ok) onNotify('已复制资料内容');
                                      });
                                    },
                                  },
                                  { type: 'separator', id: 'sep-mat-1' },
                                  {
                                    type: 'action',
                                    id: 'mat-del',
                                    label: '移除参考资料',
                                    icon: Trash2,
                                    tone: 'danger',
                                    onSelect: async () => {
                                      const ok = await requestConfirm({
                                        title: '确认移除参考资料',
                                        message: `确定要移除参考资料「${m.title || '未命名资料'}」吗？`,
                                      });
                                      if (!ok) return;
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        materials: prev.materials.filter((x) => x.id !== m.id),
                                      }));
                                    },
                                  }
                                );
                                openContextMenuFromEvent(e, items);
                              }}
                              className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-900/50 flex items-start justify-between gap-3"
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-amber-300">
                                    {MATERIAL_TYPE_LABELS[m.type]}
                                  </span>
                                  <span className="text-xs font-semibold text-zinc-100 truncate">
                                    {m.title}
                                  </span>
                                </div>
                                {m.url && (
                                  <a
                                    href={m.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[11px] text-blue-400 hover:underline inline-flex items-center gap-1 break-all"
                                  >
                                    <Link2 className="w-3 h-3 shrink-0" />
                                    <span>{m.url}</span>
                                  </a>
                                )}
                                {m.summary && (
                                  <p className="text-xs text-zinc-400 leading-relaxed">{m.summary}</p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await requestConfirm({
                                    title: '确认移除参考资料',
                                    message: `确定要移除参考资料「${m.title || '未命名资料'}」吗？`,
                                  });
                                  if (!ok) return;
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    materials: prev.materials.filter((x) => x.id !== m.id),
                                  }));
                                }}
                                className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </main>
          </>
        )}
      </div>

      {/* 创建节目 Modal */}
      <PlanningCreateShowModal
        open={createShowModalOpen}
        people={studio.people}
        onClose={() => setCreateShowModalOpen(false)}
        onCreateFromRss={handleCreateShowFromRss}
        onCreateFromScratch={handleCreateShowFromScratch}
        onNotify={onNotify}
      />

      {/* 发送大纲给嘉宾 Modal */}
      {shareModalOpen && activePlan && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[90vh] rounded-2xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-900 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-zinc-100">发送嘉宾录制大纲</h3>
                <p className="text-[11px] text-zinc-400">
                  已自动隐藏「仅内部」问题、主持人避坑提醒与内部备注，只向嘉宾展示可见内容。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* 云端分享链接区 */}
              <div className="p-4 rounded-xl border border-emerald-500/35 bg-emerald-500/10 space-y-2.5">
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <Globe className="w-4 h-4" />
                  <span>生成在线大纲链接（嘉宾打开即可阅读与批注）</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="url"
                    value={cloudUrlDraft}
                    onChange={(e) => setCloudUrlDraft(e.target.value)}
                    placeholder="声裁云端服务地址，例如 https://your-site.pages.dev"
                    className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleShareOutlineToCloud()}
                    disabled={sharingCloud}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {sharingCloud
                      ? '生成中...'
                      : activePlan.shareRecord
                      ? '更新在线大纲链接'
                      : '生成大纲链接'}
                  </button>
                </div>

                {activePlan.shareRecord && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      readOnly
                      value={activePlan.shareRecord.shareUrl}
                      className="flex-1 px-2.5 py-1 rounded bg-zinc-950 border border-zinc-700 text-xs font-mono text-emerald-300"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyOutline('url')}
                      className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      {copiedOutlineKind === 'url' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>复制链接</span>
                    </button>
                    <a
                      href={activePlan.shareRecord.shareUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1.5 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                      title="在浏览器中打开"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}
              </div>

              {/* 本地导出与复制 */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyOutline('txt')}
                  className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5 text-blue-400" />
                  <span>{copiedOutlineKind === 'txt' ? '已复制纯文本' : '复制微信纯文本'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyOutline('md')}
                  className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-400" />
                  <span>{copiedOutlineKind === 'md' ? '已复制 Markdown' : '复制 Markdown'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadOutlineHtml}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出独立大纲网页 (.html)</span>
                </button>
              </div>

              {/* 嘉宾可见预览 */}
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-zinc-400">嘉宾可见大纲预览</div>
                <pre className="p-4 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-80 overflow-y-auto font-sans">
                  {formatGuestOutlineMarkdown(
                    activePlan,
                    selectedHosts,
                    selectedGuests,
                    activeShow?.title || studio.show?.title
                  )}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {recordingFilePicker && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-700 bg-zinc-950 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
            <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>在录制文件夹中选择文件</span>
                </h2>
                <p
                  className="text-[11px] text-zinc-400 truncate mt-0.5"
                  title={recordingFilePicker.dirPath}
                >
                  {recordingFilePicker.dirPath}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handlePickRecordingFolder()}
                  className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer"
                >
                  更换文件夹
                </button>
                <button
                  type="button"
                  onClick={() => setRecordingFilePicker(null)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-zinc-800/80 flex items-center justify-between text-xs text-zinc-400">
              <span>
                共扫描到 {recordingFilePicker.candidateFiles.length} 个音频文件，已选{' '}
                {recordingFilePicker.selectedFiles.length} 个
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setRecordingFilePicker((prev) =>
                      prev
                        ? { ...prev, selectedFiles: [...prev.candidateFiles] }
                        : null
                    )
                  }
                  className="text-sky-300 hover:underline cursor-pointer"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setRecordingFilePicker((prev) =>
                      prev ? { ...prev, selectedFiles: [] } : null
                    )
                  }
                  className="text-zinc-400 hover:text-zinc-200 hover:underline cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto space-y-1.5 flex-1">
              {recordingFilePicker.candidateFiles.map((filePath) => {
                const fileName = filePath.split(/[/\\]/).pop() || filePath;
                const checked = recordingFilePicker.selectedFiles.includes(filePath);
                return (
                  <label
                    key={filePath}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs cursor-pointer transition ${
                      checked
                        ? 'border-sky-500/45 bg-sky-500/10 text-zinc-100'
                        : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const isChecked = e.target.checked;
                        setRecordingFilePicker((prev) => {
                          if (!prev) return null;
                          const next = isChecked
                            ? Array.from(new Set([...prev.selectedFiles, filePath]))
                            : prev.selectedFiles.filter((f) => f !== filePath);
                          return { ...prev, selectedFiles: next };
                        });
                      }}
                      className="rounded border-zinc-600 bg-zinc-900 text-sky-500 focus:ring-sky-500"
                    />
                    <span className="truncate font-mono text-[11.5px]" title={filePath}>
                      {fileName}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="px-5 py-3 border-t border-zinc-800 flex items-center justify-end gap-2 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => setRecordingFilePicker(null)}
                className="px-3.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmRecordingFilePicker}
                className="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
              >
                确认选择 ({recordingFilePicker.selectedFiles.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
