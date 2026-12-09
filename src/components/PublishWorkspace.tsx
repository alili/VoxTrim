import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Edit2,
  ExternalLink,
  Eye,
  FileText,
  FolderInput,
  FolderOpen,
  Globe,
  GripVertical,
  History,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Rocket,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard, isTauriRuntime } from '../engine/tauriBridge';
import {
  PodcastProjectState,
  PodcastShownotes,
  ShownotesGuest,
  ShownotesReferenceCategory,
  ShownotesReferenceItem,
  ShownotesStepKey,
} from '../types/podcast';
import {
  PublishEpisodeMeta,
  PublishHistoryRecord,
  PublishMode,
  WavPubAuthMode,
  WavPubConfig,
} from '../types/planningAndPublish';
import { TimelineComputation } from '../engine/timelineEngine';
import {
  buildGuestsFromPlanning,
  buildGuestsFromTracks,
  buildLocalShownotesStep,
  buildPureSrtTranscript,
  buildTimelineItemsFromProject,
  countSummaryChars,
  createEmptyShownotes,
  extractLocalReferences,
  formatShownotesMarkdown,
  formatShownotesPlainText,
  formatTimecode,
  GeneratableShownotesStepKey,
  getShownotesStepProgress,
  mergeCloudShownotesStep,
  REFERENCE_CATEGORY_LABELS,
} from '../engine/shownotesGenerator';
import { runPythonSidecarShownotes } from '../engine/tauriBridge';
import {
  buildLlmConfigForFeature,
  getCachedAiPlatformConfig,
} from '../engine/aiPlatformConfig';
import {
  appendPublishHistory,
  clearPublishHistory,
  extractWavPubPodcastId,
  formatShownotesHtml,
  loadPublishHistory,
  loadWavPubConfig,
  publishEpisodeToWavPub,
  renderMarkdownBlockToHtml,
  saveWavPubConfig,
  testWavPubConnection,
} from '../engine/wavpubClient';
import {
  formatEpisodeTitleWithTemplate,
  getPlanEffectiveTemplate,
  loadPlanningStudioState,
  personProfileToShownotesGuest,
  recordPlanOperation,
  savePlanningStudioState,
} from '../engine/planningStore';
import { formatPlanPublishDateToLocalInput } from '../engine/planningCalendar';
import {
  applyTemplateToShownotes,
  loadShownotesTemplates,
  saveShownotesTemplates,
  ShownotesModuleTemplate,
  ShownotesTemplateKind,
} from '../engine/shownotesTemplates';
import { uploadImageToCloud } from '../engine/cloudSyncClient';
import { loadAccountSession } from '../engine/accountAuth';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  canUseModuleFeature,
  parseBillingError,
} from '../engine/billingClient';
import { WeChatArticleStudioPanel } from './WeChatArticleStudioPanel';

interface PublishOpenEditingTabInfo {
  tabId: string;
  title: string;
  hasTranscript: boolean;
  tracksCount: number;
  filePath?: string;
  linkedPlanId?: string;
}

interface PublishWorkspaceProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  entitlements?: UserEntitlements;
  openEditingTabs?: PublishOpenEditingTabInfo[];
  onSwitchToEditingTabForPublish?: (tabId: string) => void;
  onActivatePlanProjectForPublish?: (planId: string) => Promise<boolean>;
  onResolveLinkedTranscript?: () => Promise<{ srt: string; sourceLabel: string } | null>;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onRequestLogin?: (reason?: string) => void;
  onUpdateState: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onSeekToSec: (sec: number) => void;
  onExportProjectAudio?: (format?: 'mp3' | 'wav') => Promise<string | null>;
  onNotify: (msg: string) => void;
}

type EditorSectionId = 'meta' | 'summary' | 'guests' | 'timeline' | 'references' | 'optional';
type MainPaneViewMode = 'split' | 'edit' | 'preview';

const PUBLISH_MODE_LABELS: Record<PublishMode, string> = {
  draft: '草稿模式',
  publish: '立即发布',
  schedule: '定时发布',
};

function resolvePlannedPublishDatetime(state: PodcastProjectState): string {
  const studio = loadPlanningStudioState();
  const targetId = state.linkedPlanId || state.planningSnapshot?.planId || studio.activePlanId;
  const plan =
    (targetId ? studio.plans.find((p) => p.id === targetId) : undefined) ||
    studio.plans[0];
  return formatPlanPublishDateToLocalInput(plan);
}

export const PublishWorkspace: React.FC<PublishWorkspaceProps> = ({
  state,
  timeline,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  openEditingTabs = [],
  onSwitchToEditingTabForPublish,
  onActivatePlanProjectForPublish,
  onResolveLinkedTranscript,
  onRequestUpgrade,
  onRequestLogin,
  onUpdateState,
  onSeekToSec,
  onExportProjectAudio,
  onNotify,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const [workspaceMode, setWorkspaceMode] = useState<'podcast' | 'wechat_article'>('podcast');
  const [activeSection, setActiveSection] = useState<EditorSectionId>('meta');
  const [mainViewMode, setMainViewMode] = useState<MainPaneViewMode>('split');
  const [previewFormat, setPreviewFormat] = useState<'html' | 'markdown'>('html');
  const [templates, setTemplates] = useState<ShownotesModuleTemplate[]>(() =>
    loadShownotesTemplates()
  );
  const [editingTemplate, setEditingTemplate] = useState<ShownotesModuleTemplate | null>(null);
  const [templateDropActive, setTemplateDropActive] = useState(false);
  const [editingOptionalModuleId, setEditingOptionalModuleId] = useState<string | null>(null);
  const [draggedOptionalModuleIdx, setDraggedOptionalModuleIdx] = useState<number | null>(null);
  const [generatingStep, setGeneratingStep] = useState<ShownotesStepKey | null>(null);
  const [exportingAudio, setExportingAudio] = useState(false);
  const [hideTitleOptions, setHideTitleOptions] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [uploadedSrt, setUploadedSrt] = useState<{ fileName: string; content: string } | null>(null);
  const [suggestedRefs, setSuggestedRefs] = useState<ShownotesReferenceItem[]>([]);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);
  const summaryTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<EditorSectionId, HTMLElement | null>>({
    meta: null,
    summary: null,
    guests: null,
    timeline: null,
    references: null,
    optional: null,
  });

  const handleSaveTemplate = (tpl: ShownotesModuleTemplate) => {
    setTemplates((prev) => {
      const exists = prev.some((t) => t.id === tpl.id);
      const next = exists
        ? prev.map((t) => (t.id === tpl.id ? tpl : t))
        : [...prev, tpl];
      saveShownotesTemplates(next);
      return next;
    });
    setEditingTemplate(null);
    onNotify(`✅ 已保存复用模板「${tpl.name}」`);
  };

  const handleDeleteTemplate = async (tplId: string) => {
    const target = templates.find((t) => t.id === tplId);
    const ok = await requestConfirm({
      title: '确认删除模板',
      message: `确定要删除模板「${target?.name || '未命名模板'}」吗？`,
    });
    if (!ok) return;
    setTemplates((prev) => {
      const next = prev.filter((t) => t.id !== tplId);
      saveShownotesTemplates(next);
      return next;
    });
    if (editingTemplate?.id === tplId) {
      setEditingTemplate(null);
    }
    onNotify('已删除模板');
  };

  // wav.pub 配置与发布状态（优先从工程 publishConfig 恢复，并与本地存储保持同步）
  const [wavConfig, setWavConfig] = useState<WavPubConfig>(() => {
    const local = loadWavPubConfig();
    const proj = state.publishConfig?.wavPubConfig;
    if (!proj) return local;
    return {
      ...local,
      ...proj,
      // 密钥类字段优先保留本地安全存储，不被工程文件中的空脱敏值覆盖
      apiKey: proj.apiKey?.trim() ? proj.apiKey : local.apiKey,
      cookie: proj.cookie?.trim() ? proj.cookie : local.cookie,
      customHeaderValue: proj.customHeaderValue?.trim()
        ? proj.customHeaderValue
        : local.customHeaderValue,
    };
  });
  const [configOpen, setConfigOpen] = useState(() => !loadWavPubConfig().apiKey.trim());
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<{
    ok: boolean;
    message: string;
    snippet?: string;
  } | null>(null);

  const projectPlanningInfo = useMemo(() => {
    const snap = state.planningSnapshot;
    const studio = loadPlanningStudioState();
    const matchedPlan =
      (state.linkedPlanId && studio.plans.find((p) => p.id === state.linkedPlanId)) ||
      (snap?.planId && studio.plans.find((p) => p.id === snap.planId)) ||
      undefined;
    const matchedShow =
      (snap?.showId && studio.shows?.find((s) => s.id === snap.showId)) ||
      (matchedPlan?.showId && studio.shows?.find((s) => s.id === matchedPlan.showId)) ||
      (studio.activeShowId && studio.shows?.find((s) => s.id === studio.activeShowId)) ||
      studio.shows?.[0];

    const showTitle = snap?.showTitle?.trim() || matchedShow?.title?.trim() || studio.show?.title?.trim() || '';
    const titleTemplates =
      (snap?.showTitleTemplates && snap.showTitleTemplates.length > 0
        ? snap.showTitleTemplates
        : matchedShow?.episodeTitleTemplates) || [];
    const effectiveTpl = getPlanEffectiveTemplate(
      {
        titleTemplateId: snap?.titleTemplateId ?? matchedPlan?.titleTemplateId ?? null,
      },
      {
        episodeTitleTemplate: snap?.showTitleTemplate || matchedShow?.episodeTitleTemplate,
        episodeTitleTemplates: titleTemplates,
      }
    );
    const titleTemplate =
      effectiveTpl?.template ||
      snap?.showTitleTemplate ||
      matchedShow?.episodeTitleTemplate ||
      '';
    const episodeNumber =
      snap?.episodeNumber != null
        ? String(snap.episodeNumber)
        : matchedPlan?.episodeNumber != null
        ? String(matchedPlan.episodeNumber)
        : '';
    const baseEpisodeTitle =
      snap?.selectedTopicTitle?.trim() ||
      snap?.planTitle?.trim() ||
      matchedPlan?.selectedTopicTitle?.trim() ||
      matchedPlan?.title?.trim() ||
      state.projectTitle?.trim() ||
      '';

    return {
      showTitle,
      titleTemplates,
      titleTemplate,
      episodeNumber,
      baseEpisodeTitle,
    };
  }, [state.planningSnapshot, state.linkedPlanId, state.projectTitle]);

  const [meta, setMeta] = useState<PublishEpisodeMeta>(() => {
    const projMeta = state.publishConfig?.episodeMeta;
    const snapEpisode =
      state.planningSnapshot?.episodeNumber != null
        ? String(state.planningSnapshot.episodeNumber)
        : '';
    return {
      showTitle: projMeta?.showTitle?.trim() || state.planningSnapshot?.showTitle?.trim() || '',
      titleTemplate:
        projMeta?.titleTemplate?.trim() || state.planningSnapshot?.showTitleTemplate?.trim() || '',
      seasonNumber: '',
      episodeNumber: projMeta?.episodeNumber?.trim() ? projMeta.episodeNumber : snapEpisode,
      explicit: projMeta?.explicit ?? false,
      tags: Array.isArray(projMeta?.tags) ? projMeta.tags : [],
      coverImageDataUrl: projMeta?.coverImageDataUrl,
      coverImageFilePath: projMeta?.coverImageFilePath,
      audioFilePath: projMeta?.audioFilePath ?? '',
      publishMode: projMeta?.publishMode ?? 'draft',
      scheduledAt: projMeta?.scheduledAt?.trim() || resolvePlannedPublishDatetime(state),
      contentFormat: projMeta?.contentFormat || 'html',
    };
  });
  const [tagsInput, setTagsInput] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishProgress, setPublishProgress] = useState<{
    active: boolean;
    percent: number;
    message: string;
  }>({ active: false, percent: 0, message: '' });
  const [history, setHistory] = useState<PublishHistoryRecord[]>(() => {
    const projHistory = state.publishConfig?.publishHistory;
    return Array.isArray(projHistory) && projHistory.length > 0
      ? projHistory
      : loadPublishHistory();
  });

  useEffect(() => {
    saveWavPubConfig(wavConfig);
  }, [wavConfig]);

  // 当打开新工程（projectFilePath 或 publishConfig 引用变化）时，从工程恢复发布配置
  const lastRestoredProjRef = useRef<string | undefined>(state.projectFilePath);
  useEffect(() => {
    if (state.projectFilePath !== lastRestoredProjRef.current) {
      lastRestoredProjRef.current = state.projectFilePath;
      const proj = state.publishConfig;
      if (proj?.episodeMeta) {
        setMeta((prev) => ({ ...prev, ...proj.episodeMeta }));
      }
      if (proj?.wavPubConfig) {
        setWavConfig((prev) => ({
          ...prev,
          ...proj.wavPubConfig,
          apiKey: proj.wavPubConfig?.apiKey?.trim() ? proj.wavPubConfig.apiKey : prev.apiKey,
          cookie: proj.wavPubConfig?.cookie?.trim() ? proj.wavPubConfig.cookie : prev.cookie,
          customHeaderValue: proj.wavPubConfig?.customHeaderValue?.trim()
            ? proj.wavPubConfig.customHeaderValue
            : prev.customHeaderValue,
        }));
      }
      if (Array.isArray(proj?.publishHistory) && proj.publishHistory.length > 0) {
        setHistory(proj.publishHistory);
      }
    }
  }, [state.projectFilePath, state.publishConfig]);

  // 从工程/规划同步节目名、序号模版与集号到发布页时实时继承（规划已去掉季号）
  useEffect(() => {
    const projMeta = state.publishConfig?.episodeMeta;
    const inheritedShowTitle =
      projMeta?.showTitle?.trim() || projectPlanningInfo.showTitle;
    const inheritedTemplate =
      projMeta?.titleTemplate?.trim() || projectPlanningInfo.titleTemplate;
    const inheritedEpisode =
      projMeta?.episodeNumber?.trim() || projectPlanningInfo.episodeNumber;
    if (!inheritedShowTitle && !inheritedTemplate && !inheritedEpisode) return;
    setMeta((prev) => {
      const nextShowTitle = inheritedShowTitle || prev.showTitle || '';
      const nextTemplate = inheritedTemplate || prev.titleTemplate || '';
      const nextEpisode = inheritedEpisode || prev.episodeNumber;
      if (
        nextShowTitle === (prev.showTitle || '') &&
        nextTemplate === (prev.titleTemplate || '') &&
        nextEpisode === prev.episodeNumber
      ) {
        return prev;
      }
      return {
        ...prev,
        showTitle: nextShowTitle,
        titleTemplate: nextTemplate,
        seasonNumber: '',
        episodeNumber: nextEpisode,
      };
    });
  }, [
    state.linkedPlanId,
    state.publishConfig?.episodeMeta?.showTitle,
    state.publishConfig?.episodeMeta?.titleTemplate,
    state.publishConfig?.episodeMeta?.episodeNumber,
    projectPlanningInfo.showTitle,
    projectPlanningInfo.titleTemplate,
    projectPlanningInfo.episodeNumber,
  ]);

  // 将发布阶段配置（脱敏后）同步回 PodcastProjectState，确保 .podcraft 工程保存完整发布信息
  const lastSyncedPublishJsonRef = useRef<string>('');
  useEffect(() => {
    const latestSuccess = history.find((h) => h.status === 'success');
    const nextPublishConfig = {
      episodeMeta: meta,
      wavPubConfig: {
        baseUrl: wavConfig.baseUrl,
        authMode: wavConfig.authMode,
        apiKey: '',
        cookie: '',
        customHeaderName: wavConfig.customHeaderName,
        customHeaderValue: '',
        podcastId: wavConfig.podcastId,
        rssUrl: wavConfig.rssUrl,
        testEndpointPath: wavConfig.testEndpointPath,
        publishEndpointPath: wavConfig.publishEndpointPath,
        defaultContentFormat: wavConfig.defaultContentFormat,
      },
      publishHistory: history.slice(0, 20),
      lastPublishStatus: latestSuccess
        ? meta.publishMode === 'schedule'
          ? ('scheduled' as const)
          : meta.publishMode === 'publish'
          ? ('published' as const)
          : ('draft' as const)
        : history[0]?.status === 'failed'
        ? ('failed' as const)
        : state.publishConfig?.lastPublishStatus,
      lastPublishedAt: latestSuccess?.publishedAt ?? state.publishConfig?.lastPublishedAt,
      lastPublishedUrl: latestSuccess?.episodeUrl ?? state.publishConfig?.lastPublishedUrl,
    };
    const serialized = JSON.stringify(nextPublishConfig);
    if (serialized === lastSyncedPublishJsonRef.current) return;
    if (JSON.stringify(state.publishConfig ?? null) === serialized) {
      lastSyncedPublishJsonRef.current = serialized;
      return;
    }
    lastSyncedPublishJsonRef.current = serialized;
    onUpdateState((prev) => ({
      ...prev,
      publishConfig: nextPublishConfig,
    }));
  }, [meta, wavConfig, history, state.publishConfig, onUpdateState]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [exportMenuOpen]);

  const shownotes: PodcastShownotes = useMemo(() => {
    if (state.shownotes) return state.shownotes;
    return createEmptyShownotes('');
  }, [state.shownotes]);

  const updateShownotes = useCallback(
    (updater: (prevSn: PodcastShownotes) => PodcastShownotes) => {
      onUpdateState((prev) => {
        const base = prev.shownotes ?? createEmptyShownotes('');
        return {
          ...prev,
          shownotes: updater(base),
        };
      });
    },
    [onUpdateState]
  );

  // 进入发布页或规划嘉宾/微信号更新时，自动同步规划中的主播与嘉宾（含微信号）
  const lastAutoSyncedGuestsSigRef = useRef<string>('');
  useEffect(() => {
    const planningBase = buildGuestsFromPlanning(state, []);
    if (planningBase.length === 0) return;
    const planningSig = JSON.stringify(
      planningBase.map((g) => [
        g.id,
        g.name,
        g.contact,
        g.socialAccounts,
        g.roleTitle,
        g.company,
        g.bio,
      ])
    );
    if (planningSig === lastAutoSyncedGuestsSigRef.current) return;
    lastAutoSyncedGuestsSigRef.current = planningSig;

    const synced = buildGuestsFromPlanning(state, shownotes.guests);
    if (synced.length === 0) return;

    const currentGuestsJson = JSON.stringify(
      shownotes.guests.map((g) => [
        g.id,
        g.name,
        g.contact,
        g.socialAccounts,
        g.roleTitle,
        g.company,
        g.bio,
      ])
    );
    const syncedGuestsJson = JSON.stringify(
      synced.map((g) => [
        g.id,
        g.name,
        g.contact,
        g.socialAccounts,
        g.roleTitle,
        g.company,
        g.bio,
      ])
    );
    if (currentGuestsJson === syncedGuestsJson) return;

    updateShownotes((sn) => ({
      ...sn,
      guests: buildGuestsFromPlanning(state, sn.guests),
    }));
  }, [
    state,
    shownotes.guests,
    updateShownotes,
  ]);

  const handleApplyTemplate = useCallback(
    (tpl: ShownotesModuleTemplate) => {
      updateShownotes((sn) => applyTemplateToShownotes(sn, tpl));
      onNotify(`✅ 已插入模板「${tpl.name}」到 Shownotes`);
    },
    [onNotify, updateShownotes]
  );

  const handleMoveGuest = useCallback(
    (idx: number, dir: -1 | 1) => {
      updateShownotes((sn) => {
        const target = idx + dir;
        if (target < 0 || target >= sn.guests.length) return sn;
        const next = [...sn.guests];
        const [moved] = next.splice(idx, 1);
        next.splice(target, 0, moved);
        return { ...sn, guests: next };
      });
    },
    [updateShownotes]
  );

  const cloudAvailability = useMemo(() => {
    const platformCfg = getCachedAiPlatformConfig();
    const routedLlm = platformCfg
      ? buildLlmConfigForFeature(platformCfg, 'shownotes_generate', state.llmConfig)
      : state.llmConfig;
    const forceLocalOnly = Boolean('forceLocalOnly' in routedLlm && routedLlm.forceLocalOnly);
    return {
      canUseCloud: !forceLocalOnly,
      provider: routedLlm.provider,
    };
  }, [state.llmConfig, state.asrConfig]);

  // 节目简介文本框自适应高度，避免出现内部滚动条
  useEffect(() => {
    const el = summaryTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(140, el.scrollHeight)}px`;
  }, [shownotes.summary, workspaceMode]);

  const handleSrtFileUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        onNotify('⚠️ 上传的 SRT 文件内容为空');
        return;
      }
      setUploadedSrt({ fileName: file.name, content });
      const extracted = extractLocalReferences(state, content);
      if (extracted.length > 0) {
        const existingTitles = new Set(
          (shownotes.references || []).map((r) => r.title.trim().toLowerCase())
        );
        setSuggestedRefs(
          extracted.filter((r) => !existingTitles.has(r.title.trim().toLowerCase()))
        );
      }
      onNotify(`✅ 已加载剪辑 SRT「${file.name}」，点击「AI 生成 Shownotes」将优先使用该字幕`);
    };
    reader.readAsText(file, 'utf-8');
  };

  const projectSrtTranscript = useMemo(
    () => buildPureSrtTranscript(state, timeline).trim(),
    [state, timeline]
  );
  const hasProjectTranscript = projectSrtTranscript.length > 0;

  const bestOpenEditingTab = useMemo(() => {
    if (openEditingTabs.length === 0) return null;
    const planId = (state.linkedPlanId || state.planningSnapshot?.planId || '').trim();
    if (planId) {
      const planTranscriptHit = openEditingTabs.find(
        (t) => t.linkedPlanId === planId && t.hasTranscript
      );
      if (planTranscriptHit) return planTranscriptHit;
      const planTrackHit = openEditingTabs.find((t) => t.linkedPlanId === planId);
      if (planTrackHit) return planTrackHit;
    }
    return (
      openEditingTabs.find((t) => t.hasTranscript) ||
      openEditingTabs.find((t) => t.tracksCount > 0) ||
      null
    );
  }, [openEditingTabs, state.linkedPlanId, state.planningSnapshot?.planId]);

  const handleExtractReferenceSuggestions = async () => {
    let srtSource = uploadedSrt?.content?.trim() || projectSrtTranscript;
    if (!srtSource && onResolveLinkedTranscript) {
      const linked = await onResolveLinkedTranscript();
      if (linked?.srt?.trim()) {
        srtSource = linked.srt.trim();
      }
    }
    const extracted = extractLocalReferences(state, srtSource || undefined);
    const existingTitles = new Set(
      (shownotes.references || []).map((r) => r.title.trim().toLowerCase())
    );
    const filtered = extracted.filter(
      (r) => !existingTitles.has(r.title.trim().toLowerCase())
    );
    setSuggestedRefs(filtered);
    if (filtered.length > 0) {
      onNotify(`💡 从字幕中提取到 ${filtered.length} 条参考资料建议，请按需采纳`);
    } else if (extracted.length > 0) {
      onNotify('ℹ️ 字幕中提及的参考资料均已添加到列表中');
    } else {
      onNotify('ℹ️ 暂未从当前字幕中识别到新的书影音/工具或链接');
    }
  };

  const resolveSrtForGeneration = async (): Promise<{
    srtTranscript: string;
    sourceLabel: string;
    customSrt: string;
  }> => {
    const customSrt = uploadedSrt?.content?.trim() || '';
    let srtTranscript = customSrt || projectSrtTranscript;
    let sourceLabel = customSrt
      ? `上传 SRT「${uploadedSrt?.fileName}」`
      : '剪辑字幕';

    if (!srtTranscript.trim() && onResolveLinkedTranscript) {
      const linked = await onResolveLinkedTranscript();
      if (linked?.srt?.trim()) {
        srtTranscript = linked.srt.trim();
        sourceLabel = linked.sourceLabel;
      }
    }
    return { srtTranscript, sourceLabel, customSrt };
  };

  const STEP_DISPLAY_LABELS: Record<ShownotesStepKey, string> = {
    meta: '基础信息与元数据',
    summary: '节目简介',
    guests: '嘉宾与主播',
    timeline: '时间轴章节',
    references: '参考资料',
  };

  const handleGenerateStep = async (step: GeneratableShownotesStepKey) => {
    setGeneratingStep(step);
    try {
      const { srtTranscript, sourceLabel, customSrt } = await resolveSrtForGeneration();
      const localStepPatch = buildLocalShownotesStep(
        step,
        state,
        timeline,
        shownotes,
        customSrt || undefined
      );

      if (!srtTranscript.trim()) {
        const mergedLocal = mergeCloudShownotesStep(shownotes, step, null, localStepPatch);
        onUpdateState((prev) => ({ ...prev, shownotes: mergedLocal }));
        if (step === 'meta') setHideTitleOptions(false);
        onNotify(
          state.tracks.length > 0
            ? `⚠️ 当前剪辑工程尚未转写且未上传 SRT，已基于本地数据生成「${STEP_DISPLAY_LABELS[step]}」，请核对后点击确认本步`
            : `⚠️ 当前未关联剪辑文稿且未上传 SRT，已基于本地数据生成「${STEP_DISPLAY_LABELS[step]}」，请核对后点击确认本步`
        );
        return;
      }

      if (cloudAvailability.canUseCloud) {
        try {
          const guestsForAi =
            shownotes.guests.length > 0
              ? shownotes.guests
              : buildGuestsFromPlanning(state, []);
          const res = await runPythonSidecarShownotes(
            state,
            srtTranscript,
            guestsForAi,
            step
          );
          if (res?.shownotes) {
            const hasStepPayload =
              (step === 'meta' &&
                (Boolean(res.shownotes.episodeTitle?.trim()) ||
                  (res.shownotes.titleOptions?.length ?? 0) > 0)) ||
              (step === 'summary' && Boolean(res.shownotes.summary?.trim())) ||
              (step === 'timeline' && (res.shownotes.timeline?.length ?? 0) > 0) ||
              (step === 'references' && Array.isArray(res.shownotes.references));

            if (hasStepPayload) {
              const merged = mergeCloudShownotesStep(
                shownotes,
                step,
                res.shownotes,
                localStepPatch
              );
              if (step === 'meta') setHideTitleOptions(false);
              onUpdateState((prev) => ({ ...prev, shownotes: merged }));
              if (step === 'references' && (res.shownotes.references?.length ?? 0) === 0) {
                onNotify(
                  `ℹ️ AI 在${sourceLabel}中未识别到明确书影音/工具资料，若无需补充可直接点击确认本步`
                );
              } else {
                onNotify(
                  `✨ 已由 ${cloudAvailability.provider} AI 生成「${STEP_DISPLAY_LABELS[step]}」，请核对后点击「确认本步」`
                );
              }
              return;
            }
          }
          if (res?.fallbackReason) {
            const mergedLocal = mergeCloudShownotesStep(shownotes, step, null, localStepPatch);
            if (step === 'meta') setHideTitleOptions(false);
            onUpdateState((prev) => ({ ...prev, shownotes: mergedLocal }));
            const parsedErr = parseBillingError(res.fallbackReason);
            if (parsedErr.kind === 'auth') {
              onNotify(
                `⚠️ 云端 AI 需要登录（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」，请先登录后重试`
              );
              onRequestLogin?.(parsedErr.message);
            } else if (parsedErr.kind === 'insufficient_points') {
              onNotify(
                `⚠️ 云端声望不足（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」，请充值后重试`
              );
              onRequestUpgrade?.(parsedErr.message, 'wallet');
            } else if (parsedErr.kind === 'upgrade_required') {
              onNotify(
                `⚠️ 当前套餐暂不支持（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」`
              );
              onRequestUpgrade?.(parsedErr.message, 'plans');
            } else {
              onNotify(
                `⚠️ 云端 AI 调用未生效（${parsedErr.message || res.fallbackReason}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」，请核对后确认`
              );
            }
            return;
          }
        } catch (err) {
          const mergedLocal = mergeCloudShownotesStep(shownotes, step, null, localStepPatch);
          if (step === 'meta') setHideTitleOptions(false);
          onUpdateState((prev) => ({ ...prev, shownotes: mergedLocal }));
          const rawErr = err instanceof Error ? err.message : String(err);
          const parsedErr = parseBillingError(rawErr);
          if (parsedErr.kind === 'auth') {
            onNotify(
              `⚠️ 云端 AI 需要登录（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」，请先登录后重试`
            );
            onRequestLogin?.(parsedErr.message);
          } else if (parsedErr.kind === 'insufficient_points') {
            onNotify(
              `⚠️ 云端声望不足（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」，请充值后重试`
            );
            onRequestUpgrade?.(parsedErr.message, 'wallet');
          } else if (parsedErr.kind === 'upgrade_required') {
            onNotify(
              `⚠️ 当前套餐暂不支持（${parsedErr.message}），已回退本地生成「${STEP_DISPLAY_LABELS[step]}」`
            );
            onRequestUpgrade?.(parsedErr.message, 'plans');
          } else {
            onNotify(
              `⚠️ 云端生成失败，已回退本地生成「${STEP_DISPLAY_LABELS[step]}」：${parsedErr.message || rawErr}`
            );
          }
          return;
        }
      }

      const mergedLocal = mergeCloudShownotesStep(shownotes, step, null, localStepPatch);
      if (step === 'meta') setHideTitleOptions(false);
      onUpdateState((prev) => ({ ...prev, shownotes: mergedLocal }));
      onNotify(
        `✨ 已基于${sourceLabel}在本地生成「${STEP_DISPLAY_LABELS[step]}」，请核对后点击「确认本步」`
      );
    } finally {
      setGeneratingStep(null);
    }
  };

  const handleImportMaterialsFromPlanning = () => {
    const planning = loadPlanningStudioState();
    const activePlan =
      (state.linkedPlanId && planning.plans.find((p) => p.id === state.linkedPlanId)) ||
      planning.plans.find((p) => p.id === planning.activePlanId) ||
      planning.plans[0];
    if (!activePlan) {
      onNotify('规划页暂无可用规划单');
      return;
    }
    const existingTitles = new Set(
      (shownotes.references || []).map((r) => r.title.trim().toLowerCase())
    );
    const importedRefs = activePlan.materials
      .filter((m) => m.title.trim() && !existingTitles.has(m.title.trim().toLowerCase()))
      .map((m) => ({
        id: `plan_mat_${m.id}`,
        category: (m.type === 'book'
          ? 'book'
          : m.type === 'video'
          ? 'movie'
          : m.type === 'article'
          ? 'article'
          : 'other') as ShownotesReferenceCategory,
        title: m.title.trim(),
        note: [m.summary, m.url].filter(Boolean).join(' '),
      }));

    if (importedRefs.length === 0) {
      onNotify('ℹ️ 当前关联规划单中暂无可新增导入的参考资料');
      return;
    }

    updateShownotes((prev) => ({
      ...prev,
      references: [...importedRefs, ...(prev.references || [])],
      confirmedSteps: {
        ...(prev.confirmedSteps || {}),
        references: false,
      },
    }));
    onNotify(`✅ 已从规划「${activePlan.title}」导入 ${importedRefs.length} 条参考资料，请核对后确认本步`);
  };

  const copyText = async (text: string, key: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
      onNotify(msg);
    } catch {
      onNotify('剪贴板写入失败，请手动复制');
    }
  };

  const handleDownloadMarkdown = () => {
    const md = formatShownotesMarkdown(shownotes);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(shownotes.episodeTitle || 'shownotes').replace(/[\\/:*?"<>|]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify('已导出 Shownotes Markdown 文件');
  };

  const handleCoverUpload = (file: File) => {
    void uploadImageToCloud(file, {
      maxDim: 1200,
      token: loadAccountSession()?.token,
    })
      .then((url) => {
        setMeta((prev) => ({ ...prev, coverImageDataUrl: url }));
        onNotify('✅ 单集封面已上传');
      })
      .catch((err) => {
        onNotify(`❌ 封面上传失败：${err instanceof Error ? err.message : String(err)}`);
      });
  };

  const handleTestWavPub = async () => {
    setTestingConn(true);
    setConnStatus(null);
    try {
      const res = await testWavPubConnection(wavConfig);
      setConnStatus({
        ok: res.ok,
        message: res.message,
        snippet: res.responseSnippet,
      });
      onNotify(res.ok ? `✅ ${res.message}` : `⚠️ ${res.message}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnStatus({ ok: false, message: msg });
      onNotify(`❌ 连接测试失败：${msg}`);
    } finally {
      setTestingConn(false);
    }
  };

  const handlePublishWavPub = async () => {
    if (!canUseModuleFeature(entitlements, 'wavpub_publish')) {
      const msg = '「wav.pub 一键自动发布」为 Pro 创作版及以上专属功能，Free 版可导出本地 Markdown/SRT';
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }
    if (!shownotes.episodeTitle.trim()) {
      onNotify('请先填写单集标题');
      return;
    }
    const cleanPid = wavConfig.podcastId.trim();
    if (wavConfig.baseUrl.includes('wav.pub') && !cleanPid) {
      setConfigOpen(true);
      onNotify('⚠️ 请先在「接口认证配置」中填写 Podcast ID（或粘贴 wav.pub/creator/... 链接）');
      return;
    }
    setPublishing(true);
    setPublishProgress({
      active: true,
      percent: 5,
      message: meta.audioFilePath?.trim()
        ? '正在准备推送至 wav.pub 并初始化音频上传...'
        : '正在向 wav.pub 提交单集信息与 Shownotes...',
    });
    let unlistenProgress: (() => void) | null = null;
    if (isTauriRuntime()) {
      try {
        unlistenProgress = await listen<{ percent?: number; message?: string }>(
          'load-progress',
          (event) => {
            const pct = typeof event.payload?.percent === 'number' ? event.payload.percent : undefined;
            const msg = typeof event.payload?.message === 'string' ? event.payload.message : undefined;
            setPublishProgress((prev) => ({
              active: true,
              percent: pct !== undefined ? Math.max(prev.percent, Math.min(100, pct)) : prev.percent,
              message: msg || prev.message,
            }));
          }
        );
      } catch {
        // ignore listener failure
      }
    }
    try {
      const { ok, record } = await publishEpisodeToWavPub(wavConfig, shownotes, meta);
      const nextHistory = loadPublishHistory();
      setHistory(nextHistory);
      if (ok) {
        onUpdateState((prev) => ({
          ...prev,
          publishConfig: {
            ...(prev.publishConfig || {}),
            wavPub: wavConfig,
            episodeMeta: meta,
            publishHistory: nextHistory,
          },
        }));
        if (meta.publishMode === 'schedule' || meta.publishMode === 'publish') {
          try {
            const studio = loadPlanningStudioState();
            const targetPlanId =
              state.linkedPlanId || state.planningSnapshot?.planId || studio.activePlanId;
            if (targetPlanId && studio.plans.some((p) => p.id === targetPlanId)) {
              const schedDate =
                meta.publishMode === 'schedule' && meta.scheduledAt?.trim()
                  ? meta.scheduledAt.trim().slice(0, 10)
                  : new Date().toISOString().slice(0, 10);
              const nowIso = new Date().toISOString();
              const nextPlans = studio.plans.map((p) => {
                if (p.id !== targetPlanId) return p;
                const resolvedDate =
                  meta.publishMode === 'schedule' && /^\d{4}-\d{2}-\d{2}$/.test(schedDate)
                    ? schedDate
                    : p.plannedPublishDate || schedDate;
                return {
                  ...p,
                  status: 'published' as const,
                  plannedPublishDate: resolvedDate,
                  lifecycleDates: {
                    ...(p.lifecycleDates || {}),
                    published: resolvedDate,
                  },
                  lastOperation: {
                    stage: 'published' as const,
                    label: meta.publishMode === 'schedule' ? '定时发布' : '发布单集',
                    at: nowIso,
                  },
                  updatedAt: nowIso,
                };
              });
              savePlanningStudioState({
                ...studio,
                plans: nextPlans,
                updatedAt: nowIso,
              });
            }
          } catch {
            // ignore planning sync error
          }
        }
      }
      onNotify(
        ok
          ? `🚀 已成功提交到 wav.pub 后台：${record.message}`
          : `⚠️ wav.pub 提交未成功：${record.message}${record.rawSnippet ? `（${record.rawSnippet.slice(0, 80)}）` : ''}`
      );
    } catch (err) {
      onNotify(`❌ 发布异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (unlistenProgress) {
        try {
          unlistenProgress();
        } catch {
          // ignore
        }
      }
      setPublishing(false);
      setPublishProgress({ active: false, percent: 0, message: '' });
    }
  };

  const handleCopyAndOpenWavPubWeb = async () => {
    const content =
      meta.contentFormat === 'html'
        ? formatShownotesHtml(shownotes)
        : formatShownotesMarkdown(shownotes);
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      // ignore clipboard failure
    }
    const target = wavConfig.baseUrl || 'https://wav.pub';
    window.open(target, '_blank', 'noopener,noreferrer');
    const rec: PublishHistoryRecord = {
      id: `pub_web_${Date.now()}`,
      publishedAt: new Date().toISOString(),
      title: shownotes.episodeTitle || '未命名单集',
      mode: meta.publishMode,
      status: 'opened_web',
      endpoint: target,
      message: '已复制 Shownotes 并打开 wav.pub 网页后台',
    };
    setHistory(appendPublishHistory(rec));
    onNotify('📋 已复制 Shownotes 并打开 wav.pub 后台，可直接粘贴发布');
  };

  const scrollToSection = useCallback((id: EditorSectionId) => {
    setActiveSection(id);
    const el = sectionRefs.current[id];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleEditorScroll = useCallback(() => {
    const container = editorScrollRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    const order: EditorSectionId[] = ['meta', 'summary', 'guests', 'timeline', 'references'];
    let current: EditorSectionId = 'meta';
    for (const id of order) {
      const el = sectionRefs.current[id];
      if (!el) continue;
      const offsetTop = el.getBoundingClientRect().top - containerTop;
      if (offsetTop <= 96) {
        current = id;
      }
    }
    setActiveSection(current);
  }, []);

  const summaryChars = countSummaryChars(shownotes.summary);
  const referenceCount = shownotes.references?.length || 0;

  const hasWavCredentials = useMemo(() => {
    if (wavConfig.authMode === 'bearer_api_key') return Boolean(wavConfig.apiKey.trim());
    if (wavConfig.authMode === 'cookie_session') return Boolean(wavConfig.cookie.trim());
    return Boolean(wavConfig.customHeaderName.trim() && wavConfig.customHeaderValue.trim());
  }, [wavConfig]);

  const previewText = useMemo(() => {
    if (previewFormat === 'html') return formatShownotesHtml(shownotes);
    return formatShownotesMarkdown(shownotes);
  }, [shownotes, previewFormat]);

  const shownotesProgress = useMemo(() => getShownotesStepProgress(shownotes), [shownotes]);
  const confirmedStepCount = shownotesProgress.done;

  const handleToggleConfirmStep = useCallback(
    (step: ShownotesStepKey, nextConfirmed: boolean) => {
      if (nextConfirmed) {
        if (step === 'meta' && !shownotes.episodeTitle.trim()) {
          onNotify('⚠️ 请先填写或生成单集标题后再确认第 1 步');
          return;
        }
        if (step === 'summary' && !shownotes.summary.trim()) {
          onNotify('⚠️ 请先生成或撰写节目简介后再确认第 2 步');
          return;
        }
        if (step === 'guests' && shownotes.guests.length === 0) {
          onNotify('⚠️ 请先同步或添加至少 1 位主播/嘉宾后再确认第 3 步');
          return;
        }
        if (step === 'timeline' && shownotes.timeline.length === 0) {
          onNotify('⚠️ 请先生成、复用或添加至少 1 个时间轴章节后再确认第 4 步');
          return;
        }
      }

      const nextSteps: Record<ShownotesStepKey, boolean> = {
        ...shownotesProgress.steps,
        [step]: nextConfirmed,
      };
      updateShownotes((sn) => ({
        ...sn,
        confirmedSteps: nextSteps,
      }));

      const stepOrder: ShownotesStepKey[] = ['meta', 'summary', 'guests', 'timeline', 'references'];
      const stepIndex = stepOrder.indexOf(step) + 1;
      const doneAfter = stepOrder.filter((k) => nextSteps[k]).length;

      if (nextConfirmed) {
        recordPlanOperation(
          {
            planId: state.linkedPlanId || state.planningSnapshot?.planId,
            projectFilePath: state.projectFilePath,
          },
          { stage: 'review', label: '确认 Shownotes' }
        );
        onNotify(`✅ 已确认第 ${stepIndex} 步「${STEP_DISPLAY_LABELS[step]}」（${doneAfter}/5）`);
        const nextUnconfirmed = stepOrder.find((k, i) => i >= stepIndex && !nextSteps[k])
          || stepOrder.find((k) => !nextSteps[k]);
        if (nextUnconfirmed && nextUnconfirmed !== step) {
          window.setTimeout(() => scrollToSection(nextUnconfirmed), 120);
        }
      } else {
        onNotify(`已取消第 ${stepIndex} 步「${STEP_DISPLAY_LABELS[step]}」确认`);
      }
    },
    [shownotes, shownotesProgress.steps, updateShownotes, onNotify, scrollToSection]
  );

  const renderStepConfirmControl = (step: ShownotesStepKey) => {
    const confirmed = shownotesProgress.steps[step];
    return (
      <button
        type="button"
        onClick={() => handleToggleConfirmStep(step, !confirmed)}
        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 transition ${
          confirmed
            ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
            : 'border-indigo-500/50 bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs'
        }`}
        title={confirmed ? '点击可取消确认并继续修改' : '确认本步骤内容无误'}
      >
        <Check className="w-3.5 h-3.5" />
        <span>{confirmed ? '已确认' : '确认本步'}</span>
      </button>
    );
  };

  const navItems = useMemo(
    () =>
      [
        {
          id: 'meta' as const,
          label: '基础信息与元数据',
          badge: shownotesProgress.steps.meta
            ? '已确认'
            : shownotes.episodeTitle.trim()
            ? '待确认'
            : '待生成',
          ready: shownotesProgress.steps.meta,
          isOptional: false,
          icon: <Sparkles className="w-3.5 h-3.5" />,
        },
        {
          id: 'summary' as const,
          label: '节目简介',
          badge: shownotesProgress.steps.summary ? '已确认' : `${summaryChars} 字`,
          ready: shownotesProgress.steps.summary,
          isOptional: false,
          icon: <FileText className="w-3.5 h-3.5" />,
        },
        {
          id: 'guests' as const,
          label: '嘉宾与主播',
          badge: shownotesProgress.steps.guests ? '已确认' : `${shownotes.guests.length} 人`,
          ready: shownotesProgress.steps.guests,
          isOptional: false,
          icon: <Users className="w-3.5 h-3.5" />,
        },
        {
          id: 'timeline' as const,
          label: '时间轴章节',
          badge: shownotesProgress.steps.timeline ? '已确认' : `${shownotes.timeline.length} 节`,
          ready: shownotesProgress.steps.timeline,
          isOptional: false,
          icon: <Clock className="w-3.5 h-3.5" />,
        },
        {
          id: 'references' as const,
          label: '参考资料',
          badge: shownotesProgress.steps.references ? '已确认' : `${referenceCount} 条`,
          ready: shownotesProgress.steps.references,
          isOptional: false,
          icon: <BookOpen className="w-3.5 h-3.5" />,
        },
        {
          id: 'optional' as const,
          label: '选填与模板',
          badge: '选填',
          ready: Boolean(
            (shownotes.optionalModules?.length || 0) > 0 ||
              (shownotes.benefits?.length || 0) > 0 ||
              shownotes.activity?.title?.trim() ||
              shownotes.activity?.description?.trim() ||
              shownotes.closingNote?.trim()
          ),
          isOptional: true,
          icon: <Tag className="w-3.5 h-3.5" />,
        },
      ] as const,
    [
      shownotesProgress.steps,
      shownotes.episodeTitle,
      summaryChars,
      shownotes.guests.length,
      shownotes.timeline.length,
      referenceCount,
      shownotes.optionalModules?.length,
      shownotes.benefits?.length,
      shownotes.activity?.title,
      shownotes.activity?.description,
      shownotes.closingNote,
    ]
  );

  const episodeCode = meta.episodeNumber.trim() ? `#${meta.episodeNumber.trim()}` : '';

  return (
    <div className="flex-1 min-w-0 h-full min-h-0 flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* 顶部工具栏 */}
      <header className="shrink-0 px-5 py-3 border-b border-zinc-800/90 bg-zinc-900/90 backdrop-blur flex flex-wrap items-center justify-between gap-3">
        {/* 左侧：单集标题与状态 */}
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center text-indigo-300 shrink-0">
            <Rocket className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm font-bold text-zinc-100 truncate">
                {shownotes.episodeTitle.trim() || '未命名单集'}
              </h1>
              {episodeCode && (
                <span className="px-1.5 py-0.5 rounded-md bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-300 shrink-0">
                  {episodeCode}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-medium text-indigo-300 shrink-0">
                {PUBLISH_MODE_LABELS[meta.publishMode]}
              </span>
              <span
                className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 border ${
                  connStatus?.ok
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : hasWavCredentials
                    ? 'bg-zinc-800/90 border-zinc-700 text-zinc-300'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    connStatus?.ok
                      ? 'bg-emerald-400'
                      : hasWavCredentials
                      ? 'bg-sky-400'
                      : 'bg-amber-400'
                  }`}
                />
                {connStatus?.ok
                  ? 'wav.pub 已连通'
                  : hasWavCredentials
                  ? 'wav.pub 已配置'
                  : '免 Key / 未配置'}
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 truncate mt-0.5">
              发布工作台 · Shownotes 已确认 {confirmedStepCount}/5 步 · 简介 {summaryChars} 字 ·{' '}
              {shownotes.guests.length} 位人物 · {shownotes.timeline.length} 个章节
            </p>
          </div>
        </div>

        {/* 右侧：核心动作组 */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <div className="p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 inline-flex items-center text-xs">
            <button
              type="button"
              onClick={() => setWorkspaceMode('podcast')}
              className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                workspaceMode === 'podcast'
                  ? 'bg-indigo-600 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              播客发布与 Shownotes
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceMode('wechat_article')}
              className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer inline-flex items-center gap-1.5 ${
                workspaceMode === 'wechat_article'
                  ? 'bg-amber-500 text-zinc-950 font-bold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span>公众号长文生成</span>
              <span
                className={`px-1 py-0.2 rounded text-[9px] font-bold ${
                  workspaceMode === 'wechat_article'
                    ? 'bg-zinc-950/20 text-zinc-950'
                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                }`}
              >
                Ultra
              </span>
            </button>
          </div>

          {workspaceMode === 'podcast' && (
            <>
          <div className="p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 inline-flex items-center text-[11px]">
            {(
              [
                { id: 'split', label: '分屏对照' },
                { id: 'edit', label: '仅编辑' },
                { id: 'preview', label: '实时预览' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMainViewMode(m.id)}
                className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                  mainViewMode === m.id
                    ? 'bg-zinc-800 text-zinc-100 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <input
            ref={srtInputRef}
            type="file"
            accept=".srt,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleSrtFileUpload(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => srtInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 hover:bg-zinc-700 text-xs font-medium text-zinc-200 flex items-center gap-1.5 cursor-pointer transition"
            title="上传剪辑后的 .srt 字幕文件，供 AI 生成 Shownotes 与提取参考资料"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            <span>{uploadedSrt ? '更换剪辑 SRT' : '上传剪辑 SRT'}</span>
          </button>
          {uploadedSrt && (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] text-amber-200 max-w-[160px]">
              <span className="truncate" title={uploadedSrt.fileName}>
                {uploadedSrt.fileName}
              </span>
              <button
                type="button"
                onClick={() => setUploadedSrt(null)}
                className="text-amber-300 hover:text-white cursor-pointer shrink-0"
                title="移除上传的 SRT，恢复使用工程剪辑字幕"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {!uploadedSrt && hasProjectTranscript && (
            <span
              className="hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-[11px] text-emerald-300 shrink-0"
              title={`已关联工程「${state.projectTitle || '未命名播客工程'}」的剪辑转写文稿`}
            >
              <Check className="w-3 h-3" />
              <span>已关联剪辑文稿</span>
            </span>
          )}
          {!uploadedSrt &&
            !hasProjectTranscript &&
            bestOpenEditingTab &&
            onSwitchToEditingTabForPublish && (
              <button
                type="button"
                onClick={() => onSwitchToEditingTabForPublish(bestOpenEditingTab.tabId)}
                className="px-2.5 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-[11px] font-medium text-sky-200 flex items-center gap-1.5 cursor-pointer transition max-w-[200px]"
                title={`切换到正在剪辑的工程「${bestOpenEditingTab.title}」并在发布页继续编辑`}
              >
                <FolderInput className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                <span className="truncate">关联剪辑工程：{bestOpenEditingTab.title}</span>
              </button>
            )}

          <div className="h-5 w-px bg-zinc-800 mx-0.5 hidden sm:block" />

          {/* 复制与导出组合 */}
          <div className="relative flex items-center" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() =>
                void copyText(formatShownotesMarkdown(shownotes), 'md', '已复制 Markdown')
              }
              className="px-3 py-1.5 rounded-l-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 flex items-center gap-1.5 cursor-pointer transition"
            >
              {copiedKey === 'md' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-zinc-400" />
              )}
              <span>复制 Markdown</span>
            </button>
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              aria-label="更多复制与导出选项"
              className="px-2 py-1.5 rounded-r-lg border border-l-0 border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer transition flex items-center"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${exportMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {exportMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-48 rounded-xl border border-zinc-700/90 bg-zinc-900 shadow-2xl py-1.5 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void copyText(formatShownotesHtml(shownotes), 'html', '已复制 HTML 富文本');
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Copy className="w-3.5 h-3.5 text-zinc-400" />
                    <span>复制 HTML 富文本</span>
                  </span>
                  {copiedKey === 'html' && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void copyText(formatShownotesPlainText(shownotes), 'text', '已复制纯文本');
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <FileText className="w-3.5 h-3.5 text-zinc-400" />
                    <span>复制纯文本</span>
                  </span>
                  {copiedKey === 'text' && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                </button>
                <div className="my-1 border-t border-zinc-800" />
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    handleDownloadMarkdown();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-blue-300 hover:bg-zinc-800 flex items-center gap-2 cursor-pointer font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 Markdown (.md)</span>
                </button>
              </div>
            )}
          </div>
            </>
          )}
        </div>
      </header>

      {workspaceMode === 'wechat_article' ? (
        <WeChatArticleStudioPanel
          state={state}
          timeline={timeline}
          shownotes={shownotes}
          entitlements={entitlements}
          onRequestUpgrade={onRequestUpgrade}
          onNotify={onNotify}
        />
      ) : (
        /* 主体工作室布局：左编辑（含分组目录）+ 右发布与预览 */
        <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左侧主编辑区 */}
        <div className="flex-1 min-w-0 flex flex-col lg:flex-row border-r border-zinc-800/90 overflow-hidden">
          {/* 分组导航：大屏左侧竖排目录，小屏顶部紧凑导航 */}
          <nav
            aria-label="Shownotes 内容模块导航"
            className="shrink-0 lg:w-52 border-b lg:border-b-0 lg:border-r border-zinc-800/80 bg-zinc-900/35 flex lg:flex-col justify-between overflow-x-auto lg:overflow-y-auto"
          >
            <div className="p-2.5 lg:p-3 flex lg:flex-col gap-1 min-w-max lg:min-w-0">
              <div className="hidden lg:block px-2.5 pt-1 pb-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                Shownotes 步骤 ({confirmedStepCount}/5)
              </div>
              {navItems.map((item, idx) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => scrollToSection(item.id)}
                    className={`px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between gap-2 cursor-pointer transition shrink-0 ${
                      isActive
                        ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/40'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-5 h-5 rounded-md text-[10px] font-bold flex items-center justify-center shrink-0 ${
                          isActive
                            ? 'bg-indigo-500 text-white'
                            : item.ready
                            ? 'bg-zinc-800 text-emerald-400'
                            : 'bg-zinc-800/80 text-zinc-500'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                        isActive
                          ? 'bg-indigo-500/30 text-indigo-100'
                          : 'bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      {item.badge}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 左侧导航底部：Shownotes 分步确认摘要（仅大屏显示） */}
            <div className="hidden lg:block p-3 border-t border-zinc-800/70">
              <div className="p-3 rounded-xl bg-zinc-950/70 border border-zinc-800/80 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-zinc-300">Shownotes 分步确认</span>
                  <span className="font-mono text-indigo-300">{confirmedStepCount}/5</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${(confirmedStepCount / 5) * 100}%` }}
                  />
                </div>
                <div className="space-y-1 pt-0.5">
                  {navItems
                    .filter((item) => !item.isOptional)
                    .map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between text-[10px] text-zinc-400"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <CheckCircle2
                            className={`w-3 h-3 shrink-0 ${
                              item.ready ? 'text-emerald-400' : 'text-zinc-700'
                            }`}
                          />
                          <span className={item.ready ? 'text-zinc-300' : 'text-zinc-500'}>
                            {item.label}
                          </span>
                        </span>
                        <span
                          className={`font-mono ${
                            item.ready ? 'text-emerald-400' : 'text-zinc-500'
                          }`}
                        >
                          {item.badge}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </nav>

          {/* 中间分段滚动编辑区 */}
          {mainViewMode !== 'preview' && (
          <div
            ref={editorScrollRef}
            onScroll={handleEditorScroll}
            className="flex-1 min-w-0 overflow-y-auto px-5 py-6 sm:px-7 space-y-6 scroll-smooth"
          >
            <div className="max-w-3xl mx-auto space-y-6 pb-10">
              {/* Shownotes 分步生成与确认引导条 */}
              <div
                className={`p-3.5 rounded-2xl border flex flex-col gap-2.5 ${
                  confirmedStepCount === 5
                    ? 'border-emerald-500/35 bg-emerald-500/10'
                    : 'border-indigo-500/30 bg-indigo-500/8'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {confirmedStepCount === 5 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-indigo-300 shrink-0" />
                    )}
                    <span className={confirmedStepCount === 5 ? 'text-emerald-200' : 'text-indigo-100'}>
                      {confirmedStepCount === 5
                        ? 'Shownotes 全部 5 步已手动确认完成'
                        : `Shownotes 分步生成与确认（已完成 ${confirmedStepCount}/5 步）`}
                    </span>
                  </div>
                  <span className="text-[11px] text-zinc-400">
                    每一步需手动触发生成/同步并点击「确认本步」后才计入进度
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {navItems
                    .filter((item) => !item.isOptional)
                    .map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => scrollToSection(item.id)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                          item.ready
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                            : activeSection === item.id
                            ? 'border-indigo-400/60 bg-indigo-500/20 text-indigo-100'
                            : 'border-zinc-700/80 bg-zinc-900/80 text-zinc-300 hover:border-zinc-600'
                        }`}
                      >
                        <span className="font-mono text-[10px] opacity-80">{idx + 1}.</span>
                        <span>{item.label}</span>
                        {item.ready && <Check className="w-3 h-3 text-emerald-400" />}
                      </button>
                    ))}
                </div>
              </div>

              {/* 1. 基础信息与元数据 */}
              <section
                ref={(el) => {
                  sectionRefs.current.meta = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0">
                      <Sparkles className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">1. 基础信息与元数据</h2>
                      <p className="text-[11px] text-zinc-400">
                        编辑单集标题、封面与发布成品 MP3 音频
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      disabled={generatingStep !== null}
                      onClick={() => void handleGenerateStep('meta')}
                      className="px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-50 text-xs font-medium text-indigo-200 flex items-center gap-1 cursor-pointer transition"
                    >
                      {generatingStep === 'meta' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{generatingStep === 'meta' ? '生成中...' : 'AI 生成备选标题'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMeta((prev) => ({
                          ...prev,
                          showTitle: projectPlanningInfo.showTitle || prev.showTitle || '',
                          titleTemplate:
                            projectPlanningInfo.titleTemplate || prev.titleTemplate || '',
                          seasonNumber: '',
                          episodeNumber: projectPlanningInfo.episodeNumber || prev.episodeNumber,
                        }));
                        if (projectPlanningInfo.baseEpisodeTitle) {
                          const formatted =
                            projectPlanningInfo.titleTemplate && projectPlanningInfo.episodeNumber
                              ? formatEpisodeTitleWithTemplate(projectPlanningInfo.titleTemplate, {
                                  num: Number(projectPlanningInfo.episodeNumber),
                                  title: projectPlanningInfo.baseEpisodeTitle,
                                  showTitle: projectPlanningInfo.showTitle,
                                })
                              : projectPlanningInfo.baseEpisodeTitle;
                          updateShownotes((sn) => ({
                            ...sn,
                            episodeTitle: formatted || sn.episodeTitle,
                            confirmedSteps: {
                              ...(sn.confirmedSteps || {}),
                              meta: false,
                            },
                          }));
                        }
                        onNotify('✅ 已从当前工程与规划同步单集标题与元数据，请核对后确认本步');
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer shrink-0 transition"
                    >
                      同步工程标题
                    </button>
                    {renderStepConfirmControl('meta')}
                  </div>
                </div>

                <div className="p-5 space-y-5">
                  <div>
                    <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                      单集标题 <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={shownotes.episodeTitle}
                      onChange={(e) =>
                        updateShownotes((sn) => ({ ...sn, episodeTitle: e.target.value }))
                      }
                      placeholder="输入高吸引力的单集标题..."
                      className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700/90 text-sm font-semibold text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 transition"
                    />
                  </div>

                  {!hideTitleOptions &&
                    shownotes.titleOptions &&
                    shownotes.titleOptions.length > 0 && (
                      <div className="p-3.5 rounded-xl border border-amber-500/25 bg-amber-500/5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>AI 备选标题（点击直接采用）</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setHideTitleOptions(true)}
                            title="关闭备选标题栏"
                            className="p-1 rounded-md text-amber-300/70 hover:text-amber-200 hover:bg-amber-500/15 cursor-pointer transition"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="space-y-1.5">
                          {shownotes.titleOptions.map((opt, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() =>
                                updateShownotes((sn) => ({ ...sn, episodeTitle: opt.title }))
                              }
                              className="w-full text-left px-3 py-2 rounded-lg bg-zinc-950/90 hover:bg-zinc-800 border border-zinc-800 text-xs flex items-center justify-between gap-2 cursor-pointer transition"
                            >
                              <span className="text-zinc-200">{opt.title}</span>
                              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-zinc-400 shrink-0">
                                {opt.label}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2.5">
                      <div className="text-xs font-semibold text-zinc-300">单集封面图</div>
                      {meta.coverImageDataUrl ? (
                        <div className="flex items-center gap-3">
                          <img
                            src={meta.coverImageDataUrl}
                            alt="单集封面"
                            className="w-16 h-16 rounded-lg object-cover border border-zinc-700 shrink-0"
                          />
                          <div className="space-y-1.5">
                            <div className="text-[11px] text-zinc-400">已加载封面预览</div>
                            <button
                              type="button"
                              onClick={() => setMeta({ ...meta, coverImageDataUrl: undefined })}
                              className="text-xs text-rose-400 hover:text-rose-300 hover:underline cursor-pointer"
                            >
                              移除封面
                            </button>
                          </div>
                        </div>
                      ) : (
                        <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/70 hover:bg-zinc-800 text-xs text-zinc-300 cursor-pointer transition">
                          <Upload className="w-3.5 h-3.5 text-zinc-400" />
                          <span>上传封面图片</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) handleCoverUpload(f);
                            }}
                          />
                        </label>
                      )}
                    </div>

                    <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-xs font-semibold text-zinc-300">
                          发布成品 MP3
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              if (!isTauriRuntime()) {
                                onNotify('请在桌面端应用中选择本地音频文件');
                                return;
                              }
                              try {
                                const selected = await openFileDialog({
                                  multiple: false,
                                  title: '选择发布成品音频',
                                  filters: [
                                    {
                                      name: '音频文件',
                                      extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'],
                                    },
                                  ],
                                });
                                if (typeof selected === 'string' && selected.trim()) {
                                  setMeta({ ...meta, audioFilePath: selected.trim() });
                                  onNotify(`✅ 已关联成品音频：${selected.trim().split(/[/\\]/).pop()}`);
                                }
                              } catch (err) {
                                onNotify(
                                  `选择音频文件失败：${err instanceof Error ? err.message : String(err)}`
                                );
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] font-medium text-zinc-200 flex items-center gap-1 cursor-pointer transition"
                          >
                            <FolderOpen className="w-3 h-3 text-sky-400" />
                            <span>选择文件</span>
                          </button>
                          {onExportProjectAudio && (
                            <button
                              type="button"
                              disabled={exportingAudio}
                              onClick={async () => {
                                if (state.tracks.length === 0) {
                                  onNotify('⚠️ 当前工程尚未加载剪辑音轨，请先打开或切到剪辑工程后再生成 MP3');
                                  return;
                                }
                                setExportingAudio(true);
                                try {
                                  const outPath = await onExportProjectAudio('mp3');
                                  if (outPath) {
                                    setMeta({ ...meta, audioFilePath: outPath });
                                    onNotify(
                                      `✅ 已从剪辑工程生成 MP3 并关联：${outPath.split(/[/\\]/).pop()}`
                                    );
                                  }
                                } finally {
                                  setExportingAudio(false);
                                }
                              }}
                              title={
                                state.tracks.length === 0
                                  ? '请先在剪辑工程中加载音轨，再点击生成 MP3'
                                  : '从当前剪辑工程合并导出成片 MP3 并自动关联'
                              }
                              className="px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 disabled:cursor-not-allowed text-[11px] font-medium text-emerald-200 flex items-center gap-1 cursor-pointer transition"
                            >
                              {exportingAudio ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Download className="w-3 h-3" />
                              )}
                              <span>{exportingAudio ? '生成 MP3 中...' : '从剪辑工程生成 MP3'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                      {meta.audioFilePath && (
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
                          <span className="truncate">
                            已关联：{meta.audioFilePath.split(/[/\\]/).pop() || '成品音频'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setMeta({ ...meta, audioFilePath: '' })}
                            className="p-0.5 rounded text-emerald-300/80 hover:text-emerald-100 hover:bg-emerald-500/20 cursor-pointer shrink-0"
                            title="清除已关联音频"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              {/* 2. 节目简介 */}
              <section
                ref={(el) => {
                  sectionRefs.current.summary = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300 shrink-0">
                      <FileText className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">2. 节目简介</h2>
                      <p className="text-[11px] text-zinc-400">
                        提炼本期核心看点、嘉宾观点与听众收获
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      disabled={generatingStep !== null}
                      onClick={() => void handleGenerateStep('summary')}
                      className="px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-50 text-xs font-medium text-indigo-200 flex items-center gap-1 cursor-pointer transition"
                      title={
                        cloudAvailability.canUseCloud
                          ? `使用 ${cloudAvailability.provider} 云端 AI 生成节目简介`
                          : '使用本地引擎生成节目简介'
                      }
                    >
                      {generatingStep === 'summary' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{generatingStep === 'summary' ? '生成中...' : 'AI 生成简介'}</span>
                    </button>
                    <label className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 flex items-center gap-1 cursor-pointer transition">
                      <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                      <span>添加图片</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (!f) return;
                          void uploadImageToCloud(f, {
                            maxDim: 1200,
                            token: loadAccountSession()?.token,
                          })
                            .then((url) => {
                              updateShownotes((sn) => ({
                                ...sn,
                                summaryImages: [
                                  ...(sn.summaryImages || []),
                                  { id: `sum_img_${Date.now()}`, url, caption: '' },
                                ],
                              }));
                              onNotify('✅ 简介配图已上传');
                            })
                            .catch((err) => {
                              onNotify(
                                `❌ 图片上传失败：${err instanceof Error ? err.message : String(err)}`
                              );
                            });
                        }}
                      />
                    </label>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono shrink-0 border ${
                        summaryChars >= 450 && summaryChars <= 580
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {summaryChars} 字（建议 450–580）
                    </span>
                    {renderStepConfirmControl('summary')}
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <textarea
                    ref={summaryTextareaRef}
                    value={shownotes.summary}
                    onChange={(e) => {
                      const el = e.target;
                      el.style.height = 'auto';
                      el.style.height = `${Math.max(140, el.scrollHeight)}px`;
                      updateShownotes((sn) => ({ ...sn, summary: el.value }));
                    }}
                    placeholder="撰写本期节目核心看点、嘉宾观点提炼与听众收获..."
                    className="w-full min-h-[140px] px-4 py-3 rounded-xl bg-zinc-950 border border-zinc-700/90 text-xs text-zinc-100 leading-relaxed placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 overflow-hidden resize-none"
                  />

                  {shownotes.summaryImages && shownotes.summaryImages.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      {shownotes.summaryImages.map((img) => (
                        <div
                          key={img.id}
                          className="p-2.5 rounded-xl border border-zinc-800 bg-zinc-950/70 flex items-center gap-3"
                        >
                          <img
                            src={img.url}
                            alt={img.caption || '节目配图'}
                            className="w-16 h-16 rounded-lg object-cover border border-zinc-700 shrink-0"
                          />
                          <div className="flex-1 min-w-0 space-y-1.5">
                            <input
                              type="text"
                              value={img.caption || ''}
                              onChange={(e) =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  summaryImages: (sn.summaryImages || []).map((item) =>
                                    item.id === img.id
                                      ? { ...item, caption: e.target.value }
                                      : item
                                  ),
                                }))
                              }
                              placeholder="图片说明（可选）"
                              className="w-full px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  summaryImages: (sn.summaryImages || []).filter(
                                    (item) => item.id !== img.id
                                  ),
                                }))
                              }
                              className="text-[11px] text-rose-400 hover:text-rose-300 hover:underline cursor-pointer"
                            >
                              移除图片
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* 3. 嘉宾与主播 */}
              <section
                ref={(el) => {
                  sectionRefs.current.guests = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300 shrink-0">
                      <Users className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">
                        3. 嘉宾与主播 ({shownotes.guests.length})
                      </h2>
                      <p className="text-[11px] text-zinc-400">
                        管理参与本期节目的主持人、常驻主播与飞行嘉宾介绍
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        const synced = buildGuestsFromPlanning(state, shownotes.guests);
                        if (synced.length === 0) {
                          onNotify('⚠️ 当前工程或规划中暂无关联的主播与嘉宾');
                          return;
                        }
                        updateShownotes((sn) => ({
                          ...sn,
                          guests: synced,
                          confirmedSteps: {
                            ...(sn.confirmedSteps || {}),
                            guests: false,
                          },
                        }));
                        onNotify(`✅ 已从规划同步 ${synced.length} 位主播与嘉宾，请核对后点击「确认本步」`);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-medium text-emerald-200 cursor-pointer transition"
                    >
                      从规划同步
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        updateShownotes((sn) => ({
                          ...sn,
                          guests: buildGuestsFromTracks(state.tracks, sn.guests),
                          confirmedSteps: {
                            ...(sn.confirmedSteps || {}),
                            guests: false,
                          },
                        }));
                        onNotify('✅ 已从当前音轨同步主播与嘉宾，请核对后确认本步');
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      从当前音轨同步
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((sn) => ({
                          ...sn,
                          guests: [
                            ...sn.guests,
                            {
                              id: `guest_${Date.now()}`,
                              name: '新嘉宾',
                              roleLabel: '飞行嘉宾',
                              bio: '',
                              contact: '',
                              socialAccount: '',
                              avatarStyle: 'mic',
                              avatarBgColor: '#3b82f6',
                              avatarSeed: String(Date.now()),
                            },
                          ],
                        }))
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-xs font-medium flex items-center gap-1 cursor-pointer transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加人物</span>
                    </button>
                    {renderStepConfirmControl('guests')}
                  </div>
                </div>

                <div className="p-5 space-y-3">
                  {shownotes.guests.length === 0 ? (
                    <div className="p-6 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-1.5">
                      <div className="text-xs font-medium text-zinc-400">暂无主持人或嘉宾记录</div>
                      <p className="text-[11px] text-zinc-500">
                        可点击右上角「从规划同步」、「从当前音轨同步」或「添加人物」后确认本步
                      </p>
                    </div>
                  ) : (
                    shownotes.guests.map((g, gIdx) => (
                      <div
                        key={g.id}
                        onContextMenu={(e) => {
                          const items: ContextMenuItem[] = [
                            {
                              type: 'header',
                              id: `hdr-pub-g-${g.id}`,
                              label: `嘉宾 · ${g.name || '未命名'}`,
                              meta: g.roleLabel,
                            },
                            {
                              type: 'action',
                              id: 'pub-g-up',
                              label: '上移',
                              icon: ArrowUp,
                              disabled: gIdx === 0,
                              onSelect: () => handleMoveGuest(gIdx, -1),
                            },
                            {
                              type: 'action',
                              id: 'pub-g-down',
                              label: '下移',
                              icon: ArrowDown,
                              disabled: gIdx >= shownotes.guests.length - 1,
                              onSelect: () => handleMoveGuest(gIdx, 1),
                            },
                            {
                              type: 'action',
                              id: 'pub-g-copy',
                              label: '复制嘉宾简介',
                              icon: Copy,
                              onSelect: () => {
                                const text = [
                                  `${g.name}（${g.roleLabel}）`,
                                  (g.tags || []).join(' / '),
                                  g.bio,
                                  g.contact || g.socialAccount,
                                ]
                                  .filter(Boolean)
                                  .join(' · ');
                                void copyTextToClipboard(text).then((ok) => {
                                  if (ok) onNotify('已复制嘉宾简介');
                                });
                              },
                            },
                            { type: 'separator', id: 'sep-pub-g-1' },
                            {
                              type: 'action',
                              id: 'pub-g-remove',
                              label: '移除该嘉宾',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: async () => {
                                const ok = await requestConfirm({
                                  title: '确认移除嘉宾',
                                  message: `确定要从本期 Shownotes 移除「${g.name || '该人物'}」吗？`,
                                });
                                if (!ok) return;
                                updateShownotes((sn) => ({
                                  ...sn,
                                  guests: sn.guests.filter((item) => item.id !== g.id),
                                }));
                              },
                            },
                          ];
                          openContextMenuFromEvent(e, items);
                        }}
                        className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          {g.id.startsWith('plan_person_') ? (
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                {g.customAvatarUrl && (
                                  <img
                                    src={g.customAvatarUrl}
                                    alt={`${g.name} 海报`}
                                    title="个人海报（用于 Shownotes 展示）"
                                    className="w-8 h-10 rounded-md object-cover border border-zinc-700 shrink-0"
                                  />
                                )}
                                <span className="text-xs font-semibold text-zinc-100">
                                  {g.name}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300">
                                  {g.roleLabel || '嘉宾'}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-[10px] text-emerald-300">
                                  来自规划（仅调序）
                                </span>
                                {g.contact?.trim() && (
                                  <span className="text-[11px] text-zinc-300">
                                    【
                                    {/^微信[:：]/.test(g.contact.trim())
                                      ? g.contact.trim()
                                      : `微信：${g.contact.trim()}`}
                                    】
                                  </span>
                                )}
                                {(g.socialAccounts || []).map((sa, saIdx) => {
                                  const platform = sa.platform?.trim();
                                  const val = sa.handle?.trim() || sa.url?.trim();
                                  if (!platform && !val) return null;
                                  return (
                                    <span
                                      key={`${platform}_${saIdx}`}
                                      className="text-[11px] text-zinc-300"
                                    >
                                      【{platform ? `${platform}：` : ''}
                                      {val}】
                                    </span>
                                  );
                                })}
                              </div>
                              {(g.roleTitle?.trim() || g.company?.trim()) && (
                                <div className="text-[11px] text-zinc-300">
                                  {[g.roleTitle?.trim(), g.company?.trim()]
                                    .filter(Boolean)
                                    .join('@')}
                                </div>
                              )}
                              {g.tags && g.tags.length > 0 && (
                                <div className="text-[11px] text-amber-200/90">
                                  {g.tags.join(' / ')}
                                </div>
                              )}
                              {g.bio?.trim() && (
                                <div className="text-[11px] text-zinc-400 leading-relaxed">
                                  {g.bio}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 flex-1">
                              <input
                                type="text"
                                value={g.name}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id ? { ...item, name: e.target.value } : item
                                    ),
                                  }))
                                }
                                placeholder="姓名"
                                className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs font-semibold text-zinc-100 focus:outline-none focus:border-indigo-500"
                              />
                              <select
                                value={g.roleLabel}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id ? { ...item, roleLabel: e.target.value } : item
                                    ),
                                  }))
                                }
                                aria-label="人物角色"
                                className="sm:col-span-2 px-2 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                              >
                                <option value="主播">主播</option>
                                <option value="嘉宾">嘉宾</option>
                                {g.roleLabel &&
                                  g.roleLabel !== '主播' &&
                                  g.roleLabel !== '嘉宾' && (
                                    <option value={g.roleLabel}>{g.roleLabel}</option>
                                  )}
                              </select>
                              <input
                                type="text"
                                value={g.contact || ''}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id ? { ...item, contact: e.target.value } : item
                                    ),
                                  }))
                                }
                                placeholder="嘉宾微信（优先显示在名字后）"
                                title="嘉宾微信（独立字段，永远优先显示在名字后面）"
                                className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                              />
                              <input
                                type="text"
                                value={g.socialAccount}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id
                                        ? { ...item, socialAccount: e.target.value }
                                        : item
                                    ),
                                  }))
                                }
                                placeholder="社交账号 / 即刻 / 公众号"
                                className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
                              />
                            </div>
                          )}
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={gIdx === 0}
                              onClick={() => handleMoveGuest(gIdx, -1)}
                              title="上移"
                              className="p-1.5 rounded-lg border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={gIdx >= shownotes.guests.length - 1}
                              onClick={() => handleMoveGuest(gIdx, 1)}
                              title="下移"
                              className="p-1.5 rounded-lg border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await requestConfirm({
                                  title: '确认删除人物',
                                  message: `确定要从本期 Shownotes 移除「${g.name || '该人物'}」吗？`,
                                });
                                if (!ok) return;
                                updateShownotes((sn) => ({
                                  ...sn,
                                  guests: sn.guests.filter((item) => item.id !== g.id),
                                }));
                              }}
                              aria-label={`删除 ${g.name || '人物'}`}
                              className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 cursor-pointer transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {!g.id.startsWith('plan_person_') && (
                          <>
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                              <input
                                type="text"
                                value={(g.tags || []).join(' / ')}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id
                                        ? {
                                            ...item,
                                            tags: e.target.value
                                              .split(/[/｜|、,，]+/)
                                              .map((s) => s.trim())
                                              .filter(Boolean),
                                          }
                                        : item
                                    ),
                                  }))
                                }
                                placeholder="标签（用 / 分隔，如：AI / 播客主理人）"
                                className="sm:col-span-5 px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-xs text-amber-200/90 focus:outline-none focus:border-indigo-500"
                              />
                              <input
                                type="text"
                                value={g.bio || ''}
                                onChange={(e) =>
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    guests: sn.guests.map((item) =>
                                      item.id === g.id ? { ...item, bio: e.target.value } : item
                                    ),
                                  }))
                                }
                                placeholder="个人简介（Shownotes 第三行显示）"
                                className="sm:col-span-7 px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
                              />
                            </div>
                            {((g.socialAccounts && g.socialAccounts.length > 0) || g.customAvatarUrl) && (
                              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-zinc-400">
                                {g.customAvatarUrl && (
                                  <img
                                    src={g.customAvatarUrl}
                                    alt={`${g.name} 海报`}
                                    title="个人海报（用于 Shownotes 展示）"
                                    className="w-8 h-10 rounded-md object-cover border border-zinc-700 shrink-0"
                                  />
                                )}
                                {(g.socialAccounts || []).map((sa, saIdx) => (
                                  <span
                                    key={`${sa.platform}_${saIdx}`}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300"
                                  >
                                    <Link2 className="w-2.5 h-2.5 text-emerald-400" />
                                    <span>
                                      {[sa.platform, sa.handle].filter(Boolean).join(' ') || sa.url}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* 4. 时间轴章节 */}
              <section
                ref={(el) => {
                  sectionRefs.current.timeline = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-300 shrink-0">
                      <Clock className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">
                        4. 时间轴章节 ({shownotes.timeline.length})
                      </h2>
                      <p className="text-[11px] text-zinc-400">
                        点击时间戳可直接跳转到精剪时间线试听核对
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      disabled={generatingStep !== null}
                      onClick={() => void handleGenerateStep('timeline')}
                      className="px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-50 text-xs font-medium text-indigo-200 flex items-center gap-1 cursor-pointer transition"
                    >
                      {generatingStep === 'timeline' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{generatingStep === 'timeline' ? '生成中...' : 'AI 生成时间轴'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextTimeline = buildTimelineItemsFromProject(state, timeline);
                        updateShownotes((sn) => ({
                          ...sn,
                          timeline: nextTimeline,
                          confirmedSteps: {
                            ...(sn.confirmedSteps || {}),
                            timeline: false,
                          },
                        }));
                        onNotify(`✅ 已复用文稿阶段章节（共 ${nextTimeline.length} 个节点），请核对后确认本步`);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      复用文稿章节
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((sn) => ({
                          ...sn,
                          timeline: [
                            ...sn.timeline,
                            {
                              id: `tl_${Date.now()}`,
                              timeSec: 0,
                              title: '新章节标题',
                              summary: '',
                            },
                          ],
                        }))
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium flex items-center gap-1 cursor-pointer transition border border-zinc-700"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加节点</span>
                    </button>
                    {renderStepConfirmControl('timeline')}
                  </div>
                </div>

                <div className="p-5 space-y-3">
                  {shownotes.timeline.length === 0 ? (
                    <div className="p-6 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-1.5">
                      <div className="text-xs font-medium text-zinc-400">暂无时间轴章节</div>
                      <p className="text-[11px] text-zinc-500">
                        可点击「从当前工程章节重建」自动提取，或手动添加章节节点
                      </p>
                    </div>
                  ) : (
                    shownotes.timeline.map((item) => (
                      <div
                        key={item.id}
                        onContextMenu={(e) => {
                          const items: ContextMenuItem[] = [
                            {
                              type: 'header',
                              id: `hdr-pub-tl-${item.id}`,
                              label: `章节 · ${item.title || '未命名章节'}`,
                              meta: formatTimecode(item.timeSec),
                            },
                            {
                              type: 'action',
                              id: 'pub-tl-seek',
                              label: '跳转到音频时间点',
                              icon: Clock,
                              tone: 'primary',
                              onSelect: () => onSeekToSec(item.timeSec),
                            },
                            {
                              type: 'action',
                              id: 'pub-tl-copy',
                              label: '复制单条时间戳',
                              icon: Copy,
                              onSelect: () => {
                                void copyTextToClipboard(
                                  `${formatTimecode(item.timeSec)} ${item.title}`
                                ).then((ok) => {
                                  if (ok) onNotify('已复制单条时间戳');
                                });
                              },
                            },
                            { type: 'separator', id: 'sep-pub-tl-1' },
                            {
                              type: 'action',
                              id: 'pub-tl-del',
                              label: '删除该章节节点',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: async () => {
                                const ok = await requestConfirm({
                                  title: '确认删除章节',
                                  message: `确定要删除章节「${item.title || formatTimecode(item.timeSec)}」吗？`,
                                });
                                if (!ok) return;
                                updateShownotes((sn) => ({
                                  ...sn,
                                  timeline: sn.timeline.filter((t) => t.id !== item.id),
                                }));
                              },
                            },
                          ];
                          openContextMenuFromEvent(e, items);
                        }}
                        className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 flex items-start gap-3"
                      >
                        <div className="flex flex-col gap-1.5 shrink-0 w-20">
                          <button
                            type="button"
                            onClick={() => onSeekToSec(item.timeSec)}
                            className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 font-mono text-xs text-blue-300 hover:border-blue-500 hover:bg-blue-500/10 cursor-pointer transition text-center"
                            title="点击跳转试听"
                          >
                            {formatTimecode(item.timeSec)}
                          </button>
                        </div>
                        <div className="flex-1 min-w-0 space-y-2">
                          <input
                            type="text"
                            value={item.title}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                timeline: sn.timeline.map((t) =>
                                  t.id === item.id ? { ...t, title: e.target.value } : t
                                ),
                              }))
                            }
                            placeholder="章节核心主题"
                            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs font-semibold text-zinc-100 focus:outline-none focus:border-indigo-500"
                          />
                          <input
                            type="text"
                            value={item.summary || ''}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                timeline: sn.timeline.map((t) =>
                                  t.id === item.id ? { ...t, summary: e.target.value } : t
                                ),
                              }))
                            }
                            placeholder="要点展开说明（可选）"
                            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await requestConfirm({
                              title: '确认删除章节',
                              message: `确定要删除章节「${item.title || formatTimecode(item.timeSec)}」吗？`,
                            });
                            if (!ok) return;
                            updateShownotes((sn) => ({
                              ...sn,
                              timeline: sn.timeline.filter((t) => t.id !== item.id),
                            }));
                          }}
                          aria-label="删除章节"
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 cursor-pointer shrink-0 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* 5. 参考资料 */}
              <section
                ref={(el) => {
                  sectionRefs.current.references = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300 shrink-0">
                      <BookOpen className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">
                        5. 参考资料 ({referenceCount})
                      </h2>
                      <p className="text-[11px] text-zinc-400">
                        整理节目中提及的书籍、影视、文章或工具链接
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      disabled={generatingStep !== null}
                      onClick={() => void handleGenerateStep('references')}
                      className="px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 disabled:opacity-50 text-xs font-medium text-indigo-200 flex items-center gap-1 cursor-pointer transition"
                    >
                      {generatingStep === 'references' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{generatingStep === 'references' ? '提取中...' : 'AI 提取资料'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleImportMaterialsFromPlanning}
                      className="px-2.5 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-medium text-emerald-200 flex items-center gap-1 cursor-pointer transition"
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      <span>从规划导入资料</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExtractReferenceSuggestions}
                      className="px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-xs font-medium text-amber-200 flex items-center gap-1 cursor-pointer transition"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>从字幕提取建议</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((sn) => ({
                          ...sn,
                          references: [
                            ...(sn.references || []),
                            {
                              id: `ref_${Date.now()}`,
                              category: 'book',
                              title: '',
                              note: '',
                            },
                          ],
                        }))
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加资料</span>
                    </button>
                    {renderStepConfirmControl('references')}
                  </div>
                </div>

                <div className="p-5 space-y-3">
                  {suggestedRefs.length > 0 && (
                    <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/8 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>字幕提取参考资料建议 ({suggestedRefs.length})</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              updateShownotes((sn) => ({
                                ...sn,
                                references: [
                                  ...(sn.references || []),
                                  ...suggestedRefs.map((sr, i) => ({
                                    ...sr,
                                    id: `ref_${Date.now()}_${i}`,
                                  })),
                                ],
                              }));
                              setSuggestedRefs([]);
                              onNotify(`✅ 已采纳全部 ${suggestedRefs.length} 条参考资料建议`);
                            }}
                            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-[11px] font-medium text-amber-200 cursor-pointer"
                          >
                            全部采纳
                          </button>
                          <button
                            type="button"
                            onClick={() => setSuggestedRefs([])}
                            className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                          >
                            清空建议
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        {suggestedRefs.map((sr) => (
                          <div
                            key={sr.id}
                            className="px-3 py-2 rounded-lg bg-zinc-950/90 border border-zinc-800 text-xs flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-amber-300 shrink-0">
                                {REFERENCE_CATEGORY_LABELS[sr.category] || '延伸资料'}
                              </span>
                              <span className="font-medium text-zinc-100 truncate">
                                {sr.title}
                              </span>
                              {sr.note && (
                                <span className="text-[11px] text-zinc-400 truncate">
                                  {sr.note}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  updateShownotes((sn) => ({
                                    ...sn,
                                    references: [
                                      ...(sn.references || []),
                                      { ...sr, id: `ref_${Date.now()}` },
                                    ],
                                  }));
                                  setSuggestedRefs((prev) =>
                                    prev.filter((item) => item.id !== sr.id)
                                  );
                                }}
                                className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer"
                              >
                                采纳
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSuggestedRefs((prev) =>
                                    prev.filter((item) => item.id !== sr.id)
                                  )
                                }
                                className="px-1.5 py-1 rounded text-zinc-400 hover:text-zinc-200 text-[11px] cursor-pointer"
                              >
                                忽略
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {referenceCount === 0 ? (
                    <div className="p-6 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-1.5">
                      <div className="text-xs font-medium text-zinc-400">暂无参考资料</div>
                      <p className="text-[11px] text-zinc-500">
                        可点击「从字幕提取建议」自动识别节目中提及的书籍、影视或工具链接，或手动添加资料与配图
                      </p>
                    </div>
                  ) : (
                    (shownotes.references || []).map((r) => (
                      <div
                        key={r.id}
                        className="p-3 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2.5"
                      >
                        <div className="flex items-center gap-2.5">
                          <select
                            value={r.category}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                references: (sn.references || []).map((item) =>
                                  item.id === r.id
                                    ? {
                                        ...item,
                                        category: e.target.value as ShownotesReferenceCategory,
                                      }
                                    : item
                                ),
                              }))
                            }
                            className="w-24 shrink-0 px-2 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                          >
                            {Object.entries(REFERENCE_CATEGORY_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={r.title}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                references: (sn.references || []).map((item) =>
                                  item.id === r.id ? { ...item, title: e.target.value } : item
                                ),
                              }))
                            }
                            placeholder="资料名称"
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-100 flex-1 min-w-0 focus:outline-none focus:border-indigo-500"
                          />
                          <input
                            type="text"
                            value={r.note || ''}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                references: (sn.references || []).map((item) =>
                                  item.id === r.id ? { ...item, note: e.target.value } : item
                                ),
                              }))
                            }
                            placeholder="备注 / 链接"
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-300 flex-1 min-w-0 focus:outline-none focus:border-indigo-500"
                          />
                          <label
                            className="p-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer shrink-0 transition"
                            title="为该参考资料添加配图"
                          >
                            <ImageIcon className="w-3.5 h-3.5 text-amber-400" />
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                e.target.value = '';
                                if (!f) return;
                                void uploadImageToCloud(f, {
                                  maxDim: 1000,
                                  token: loadAccountSession()?.token,
                                })
                                  .then((url) => {
                                    updateShownotes((sn) => ({
                                      ...sn,
                                      references: (sn.references || []).map((item) =>
                                        item.id === r.id ? { ...item, imageUrl: url } : item
                                      ),
                                    }));
                                    onNotify('✅ 参考资料配图已上传');
                                  })
                                  .catch((err) => {
                                    onNotify(
                                      `❌ 图片上传失败：${err instanceof Error ? err.message : String(err)}`
                                    );
                                  });
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await requestConfirm({
                                title: '确认删除参考资料',
                                message: `确定要删除参考资料「${r.title || '未命名资料'}」吗？`,
                              });
                              if (!ok) return;
                              updateShownotes((sn) => ({
                                ...sn,
                                references: (sn.references || []).filter((item) => item.id !== r.id),
                              }));
                            }}
                            aria-label="删除参考资料"
                            className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 cursor-pointer shrink-0 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {r.imageUrl && (
                          <div className="flex items-center gap-3 pl-1 pt-0.5">
                            <img
                              src={r.imageUrl}
                              alt={r.title || '参考资料配图'}
                              className="w-14 h-14 rounded-lg object-cover border border-zinc-700 shrink-0"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  references: (sn.references || []).map((item) =>
                                    item.id === r.id ? { ...item, imageUrl: undefined } : item
                                  ),
                                }))
                              }
                              className="text-[11px] text-rose-400 hover:text-rose-300 hover:underline cursor-pointer"
                            >
                              移除资料配图
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* 6. 选填模块与复用模板库（活动信息 / 听友福利 / 尾注） */}
              <section
                ref={(el) => {
                  sectionRefs.current.optional = el;
                }}
                className="rounded-2xl border border-zinc-800/90 bg-zinc-900/40 overflow-hidden scroll-mt-4"
              >
                <div className="px-5 py-3.5 border-b border-zinc-800/80 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300 shrink-0">
                      <Tag className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xs font-bold text-zinc-100">
                        6. 选填模块与复用模板库
                      </h2>
                      <p className="text-[11px] text-zinc-400">
                        纯 Markdown 模板，支持贴入或上传图片
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingTemplate({
                        id: `tpl_${Date.now()}`,
                        name: '新建复用模板',
                        content: '',
                        updatedAt: new Date().toISOString(),
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>新建模板</span>
                  </button>
                </div>

                <div className="p-5 space-y-4">
                  {/* 模板库列表（纯 Markdown，直接平铺，可拖拽、可编辑） */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {templates.map((tpl) => {
                        return (
                          <div
                            key={tpl.id}
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/plain', tpl.id);
                              e.dataTransfer.effectAllowed = 'copy';
                            }}
                            className="p-3 rounded-xl border border-zinc-800 bg-zinc-950/75 hover:border-indigo-500/45 transition space-y-2 cursor-grab active:cursor-grabbing"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <GripVertical className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="text-xs font-bold text-zinc-100 truncate">
                                  {tpl.name}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleApplyTemplate(tpl)}
                                  className="px-2 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white text-[10.5px] font-medium cursor-pointer"
                                  title="插入此模板到当前 Shownotes"
                                >
                                  + 插入
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingTemplate(tpl)}
                                  className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                                  title="编辑模板"
                                >
                                  <Edit2 className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteTemplate(tpl.id)}
                                  className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                                  title="删除模板"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                            <p className="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed font-mono">
                              {tpl.content || tpl.description || '暂无 Markdown 内容'}
                            </p>
                          </div>
                        );
                      })}
                  </div>

                  {/* 纯 Markdown 模板编辑器 */}
                  {editingTemplate && (
                    <div className="p-4 rounded-xl border border-indigo-500/40 bg-zinc-950 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-indigo-300">
                          编辑 Markdown 模板
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingTemplate(null)}
                          className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editingTemplate.name}
                          onChange={(e) =>
                            setEditingTemplate({ ...editingTemplate, name: e.target.value })
                          }
                          placeholder="模板名称"
                          className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                        />
                        <label className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer shrink-0">
                          <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
                          <span>插入图片</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (!f) return;
                              void uploadImageToCloud(f, {
                                maxDim: 1200,
                                token: loadAccountSession()?.token,
                              })
                                .then((url) => {
                                  setEditingTemplate((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          content: prev.content?.trim()
                                            ? `${prev.content.trimEnd()}\n\n![图片](${url})`
                                            : `![图片](${url})`,
                                        }
                                      : prev
                                  );
                                  onNotify('✅ 图片已插入模板');
                                })
                                .catch((err) => {
                                  onNotify(
                                    `❌ 图片上传失败：${err instanceof Error ? err.message : String(err)}`
                                  );
                                });
                            }}
                          />
                        </label>
                      </div>
                      <textarea
                        rows={5}
                        value={editingTemplate.content}
                        onChange={(e) =>
                          setEditingTemplate({
                            ...editingTemplate,
                            content: e.target.value,
                          })
                        }
                        onPaste={(e) => {
                          const items = Array.from(e.clipboardData?.items || []);
                          const imgItem = items.find((it) => it.type.startsWith('image/'));
                          if (!imgItem) return;
                          const file = imgItem.getAsFile();
                          if (!file) return;
                          e.preventDefault();
                          const ta = e.currentTarget;
                          const selStart = ta.selectionStart ?? editingTemplate.content.length;
                          const selEnd = ta.selectionEnd ?? selStart;
                          void uploadImageToCloud(file, {
                            maxDim: 1200,
                            token: loadAccountSession()?.token,
                          })
                            .then((url) => {
                              const mdImg = `![图片](${url})`;
                              setEditingTemplate((prev) => {
                                if (!prev) return prev;
                                const cur = prev.content || '';
                                return {
                                  ...prev,
                                  content: `${cur.slice(0, selStart)}${mdImg}${cur.slice(selEnd)}`,
                                };
                              });
                              onNotify('✅ 剪贴板图片已上传并插入');
                            })
                            .catch((err) => {
                              onNotify(
                                `❌ 图片上传失败：${err instanceof Error ? err.message : String(err)}`
                              );
                            });
                        }}
                        placeholder="输入纯 Markdown 内容（可直接 Ctrl/Cmd+V 粘贴图片）..."
                        className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-mono text-zinc-100 leading-relaxed"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingTemplate(null)}
                          className="px-3 py-1 rounded-lg border border-zinc-700 text-xs text-zinc-300 cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveTemplate({
                              ...editingTemplate,
                              updatedAt: new Date().toISOString(),
                            })
                          }
                          className="px-3.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          保存模板
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 拖放接收区 & 已插入的选填模块（整块渲染展示，支持拖动排序） */}
                  {(() => {
                    const optionalModules =
                      shownotes.optionalModules && shownotes.optionalModules.length > 0
                        ? shownotes.optionalModules
                        : shownotes.closingNote?.trim()
                        ? [
                            {
                              id: 'opt_legacy',
                              name: '自定义模块',
                              content: shownotes.closingNote.trim(),
                            },
                          ]
                        : [];

                    const setOptionalModules = (
                      nextList: Array<{ id: string; name: string; content: string }>
                    ) => {
                      updateShownotes((sn) => ({
                        ...sn,
                        optionalModules: nextList,
                        closingNote: nextList
                          .map((m) => m.content.trim())
                          .filter(Boolean)
                          .join('\n\n'),
                      }));
                    };

                    return (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          setTemplateDropActive(true);
                        }}
                        onDragLeave={() => setTemplateDropActive(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setTemplateDropActive(false);
                          const tplId = e.dataTransfer.getData('text/plain');
                          const hit = templates.find((t) => t.id === tplId);
                          if (hit) handleApplyTemplate(hit);
                        }}
                        className={`p-4 rounded-xl border-2 border-dashed transition space-y-3 ${
                          templateDropActive
                            ? 'border-indigo-400 bg-indigo-500/10'
                            : 'border-zinc-800 bg-zinc-950/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                          <span>已添加的选填模块（拖动卡片可调整顺序，点击编辑）</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                const newId = `opt_${Date.now()}`;
                                setOptionalModules([
                                  ...optionalModules,
                                  { id: newId, name: `自定义模块 ${optionalModules.length + 1}`, content: '' },
                                ]);
                                setEditingOptionalModuleId(newId);
                              }}
                              className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                            >
                              <Plus className="w-3 h-3 text-emerald-400" />
                              <span>新增模块</span>
                            </button>
                            {optionalModules.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOptionalModules([]);
                                  setEditingOptionalModuleId(null);
                                }}
                                className="text-[11px] text-rose-400 hover:underline cursor-pointer"
                              >
                                清空
                              </button>
                            )}
                          </div>
                        </div>

                        {optionalModules.length === 0 ? (
                          <div className="py-5 text-center text-[11px] text-zinc-500">
                            点击上方模板的「+ 插入」或直接拖入此处，也可以点击「新增模块」编写纯 Markdown 内容
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            {optionalModules.map((mod, modIdx) => {
                              const isEditingMod = editingOptionalModuleId === mod.id;
                              return (
                                <div
                                  key={mod.id}
                                  draggable={!isEditingMod}
                                  onDragStart={(e) => {
                                    if (isEditingMod) return;
                                    setDraggedOptionalModuleIdx(modIdx);
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onDragOver={(e) => {
                                    if (draggedOptionalModuleIdx !== null) {
                                      e.preventDefault();
                                    }
                                  }}
                                  onDrop={(e) => {
                                    if (
                                      draggedOptionalModuleIdx === null ||
                                      draggedOptionalModuleIdx === modIdx
                                    ) {
                                      setDraggedOptionalModuleIdx(null);
                                      return;
                                    }
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const next = [...optionalModules];
                                    const [moved] = next.splice(draggedOptionalModuleIdx, 1);
                                    if (moved) {
                                      next.splice(modIdx, 0, moved);
                                      setOptionalModules(next);
                                    }
                                    setDraggedOptionalModuleIdx(null);
                                  }}
                                  onDragEnd={() => setDraggedOptionalModuleIdx(null)}
                                  className={`p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/80 space-y-2.5 transition ${
                                    draggedOptionalModuleIdx === modIdx
                                      ? 'opacity-50 border-indigo-500/50'
                                      : 'hover:border-zinc-700'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0 flex-1">
                                      <span
                                        className="cursor-grab active:cursor-grabbing text-zinc-500 hover:text-zinc-300 shrink-0"
                                        title="拖动调整模块顺序"
                                      >
                                        <GripVertical className="w-3.5 h-3.5" />
                                      </span>
                                      {isEditingMod ? (
                                        <input
                                          type="text"
                                          value={mod.name}
                                          onChange={(e) =>
                                            setOptionalModules(
                                              optionalModules.map((m) =>
                                                m.id === mod.id
                                                  ? { ...m, name: e.target.value }
                                                  : m
                                              )
                                            )
                                          }
                                          placeholder="模块名称"
                                          className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-xs font-semibold text-zinc-100 min-w-0 flex-1 max-w-[220px]"
                                        />
                                      ) : (
                                        <span className="text-xs font-bold text-zinc-200 truncate">
                                          {mod.name || '自定义模块'}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {isEditingMod && (
                                        <label className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer">
                                          <ImageIcon className="w-3 h-3 text-emerald-400" />
                                          <span>贴入图片</span>
                                          <input
                                            type="file"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={(e) => {
                                              const f = e.target.files?.[0];
                                              e.target.value = '';
                                              if (!f) return;
                                              void uploadImageToCloud(f, {
                                                maxDim: 1200,
                                                token: loadAccountSession()?.token,
                                              })
                                                .then((url) => {
                                                  const cur = (mod.content || '').trimEnd();
                                                  setOptionalModules(
                                                    optionalModules.map((m) =>
                                                      m.id === mod.id
                                                        ? {
                                                            ...m,
                                                            content: cur
                                                              ? `${cur}\n\n![图片](${url})`
                                                              : `![图片](${url})`,
                                                          }
                                                        : m
                                                    )
                                                  );
                                                  onNotify('✅ 图片已插入模块');
                                                })
                                                .catch((err) => {
                                                  onNotify(
                                                    `❌ 图片上传失败：${
                                                      err instanceof Error ? err.message : String(err)
                                                    }`
                                                  );
                                                });
                                            }}
                                          />
                                        </label>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingOptionalModuleId(isEditingMod ? null : mod.id)
                                        }
                                        className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer"
                                      >
                                        {isEditingMod ? '完成' : '编辑'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const ok = await requestConfirm({
                                            title: '确认删除模块',
                                            message: `确定要删除选填模块「${mod.name || '未命名模块'}」吗？`,
                                          });
                                          if (!ok) return;
                                          setOptionalModules(
                                            optionalModules.filter((m) => m.id !== mod.id)
                                          );
                                          if (isEditingMod) setEditingOptionalModuleId(null);
                                        }}
                                        className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                        title="删除模块"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>

                                  {isEditingMod ? (
                                    <textarea
                                      rows={5}
                                      value={mod.content}
                                      onChange={(e) =>
                                        setOptionalModules(
                                          optionalModules.map((m) =>
                                            m.id === mod.id
                                              ? { ...m, content: e.target.value }
                                              : m
                                          )
                                        )
                                      }
                                      onPaste={(e) => {
                                        const items = Array.from(e.clipboardData?.items || []);
                                        const imgItem = items.find((it) =>
                                          it.type.startsWith('image/')
                                        );
                                        if (!imgItem) return;
                                        const file = imgItem.getAsFile();
                                        if (!file) return;
                                        e.preventDefault();
                                        const ta = e.currentTarget;
                                        const selStart = ta.selectionStart ?? mod.content.length;
                                        const selEnd = ta.selectionEnd ?? selStart;
                                        void uploadImageToCloud(file, {
                                          maxDim: 1200,
                                          token: loadAccountSession()?.token,
                                        })
                                          .then((url) => {
                                            const mdImg = `![图片](${url})`;
                                            setOptionalModules(
                                              optionalModules.map((m) => {
                                                if (m.id !== mod.id) return m;
                                                const cur = m.content || '';
                                                return {
                                                  ...m,
                                                  content: `${cur.slice(0, selStart)}${mdImg}${cur.slice(selEnd)}`,
                                                };
                                              })
                                            );
                                            onNotify('✅ 剪贴板图片已上传并插入');
                                          })
                                          .catch((err) => {
                                            onNotify(
                                              `❌ 图片上传失败：${
                                                err instanceof Error ? err.message : String(err)
                                              }`
                                            );
                                          });
                                      }}
                                      placeholder="输入纯 Markdown 内容（可直接 Ctrl/Cmd+V 粘贴图片）..."
                                      className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-mono text-zinc-100 leading-relaxed focus:outline-none focus:border-indigo-500"
                                    />
                                  ) : (
                                    <div
                                      onDoubleClick={() => setEditingOptionalModuleId(mod.id)}
                                      className="p-3 rounded-lg bg-zinc-900/50 border border-zinc-800/80 text-xs text-zinc-300 leading-relaxed space-y-2 [&_h3]:text-xs [&_h3]:font-bold [&_h3]:text-zinc-100 [&_h4]:text-xs [&_h4]:font-semibold [&_h4]:text-zinc-200 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_a]:text-indigo-400 [&_a]:underline [&_strong]:text-zinc-100 [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-sky-300 [&_code]:bg-zinc-900 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_img]:max-w-full [&_img]:max-h-56 [&_img]:rounded-lg [&_img]:border [&_img]:border-zinc-800 [&_img]:my-1.5"
                                      title="双击编辑 Markdown 内容"
                                      dangerouslySetInnerHTML={{
                                        __html:
                                          renderMarkdownBlockToHtml(mod.content) ||
                                          '<p><em>暂无内容，点击编辑</em></p>',
                                      }}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </section>
            </div>
          </div>
          )}

          {/* 主窗口内的 Shownotes 实时预览区（分屏对照或全屏预览） */}
          {(mainViewMode === 'split' || mainViewMode === 'preview') && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setTemplateDropActive(true);
              }}
              onDragLeave={() => setTemplateDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setTemplateDropActive(false);
                const tplId = e.dataTransfer.getData('text/plain');
                const hit = templates.find((t) => t.id === tplId);
                if (hit) handleApplyTemplate(hit);
              }}
              className={`${
                mainViewMode === 'preview'
                  ? 'flex-1'
                  : 'w-[360px] xl:w-[440px] shrink-0 border-l border-zinc-800/90'
              } flex flex-col min-h-0 p-4 space-y-3 bg-zinc-900/20 ${
                templateDropActive ? 'ring-2 ring-inset ring-indigo-400/70' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="text-xs font-bold text-zinc-200 shrink-0">Shownotes 实时预览</span>
                  {typeof shownotes.customMarkdown === 'string' && (
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((prev) => ({
                          ...prev,
                          customMarkdown: undefined,
                        }))
                      }
                      title="当前展示为手动编辑后的 Markdown，点击恢复根据左侧表单自动生成"
                      className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-300 hover:bg-amber-500/25 cursor-pointer transition truncate"
                    >
                      已手动编辑 · 恢复自动
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center gap-0.5">
                    {(['html', 'markdown'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setPreviewFormat(fmt)}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                          previewFormat === fmt
                            ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {fmt === 'html' ? 'HTML' : 'MD'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        previewText,
                        `preview_${previewFormat}`,
                        `已复制当前 ${previewFormat === 'html' ? 'HTML' : 'Markdown'} 预览`
                      )
                    }
                    className="px-2 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer transition"
                  >
                    {copiedKey === `preview_${previewFormat}` ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3 text-zinc-400" />
                    )}
                    <span>复制</span>
                  </button>
                </div>
              </div>
              {previewFormat === 'html' ? (
                <div
                  className="flex-1 overflow-y-auto p-5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 leading-relaxed space-y-2.5 [&_h3]:text-sm [&_h3]:font-bold [&_h3]:text-zinc-100 [&_h3]:pt-2 [&_h3]:first:pt-0 [&_h3]:border-b [&_h3]:border-zinc-800/80 [&_h3]:pb-1 [&_h4]:text-xs [&_h4]:font-bold [&_h4]:text-zinc-200 [&_p]:text-zinc-300 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1.5 [&_li]:text-zinc-300 [&_blockquote]:border-l-2 [&_blockquote]:border-indigo-500/60 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-400 [&_hr]:border-zinc-800 [&_strong]:text-zinc-100 [&_em]:italic [&_a]:text-indigo-400 [&_a:hover]:text-indigo-300 [&_a]:underline [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-sky-300 [&_code]:bg-zinc-900 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_img]:max-w-full [&_img]:max-h-60 [&_img]:rounded-lg [&_img]:border [&_img]:border-zinc-800 [&_img]:my-2"
                  dangerouslySetInnerHTML={{ __html: previewText }}
                />
              ) : (
                <textarea
                  value={previewText}
                  onChange={(e) => {
                    const nextMd = e.target.value;
                    updateShownotes((prev) => ({
                      ...prev,
                      customMarkdown: nextMd,
                    }));
                  }}
                  spellCheck={false}
                  placeholder="在此直接编辑 Markdown 格式的 Shownotes，切换回 HTML 即可实时预览渲染效果..."
                  className="flex-1 w-full resize-none overflow-y-auto p-4 rounded-xl bg-zinc-950 border border-zinc-800 focus:border-indigo-500/70 focus:outline-none text-xs text-zinc-200 leading-relaxed font-mono"
                />
              )}
            </div>
          )}
        </div>

        {/* 右侧栏：仅保留发布相关（wav.pub 后台发布） */}
        <aside className="w-[380px] xl:w-[410px] shrink-0 bg-zinc-900/45 flex flex-col min-h-0">
          <div className="shrink-0 px-4 py-3 border-b border-zinc-800/90 bg-zinc-900/70 flex items-center gap-2">
            <Rocket className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-xs font-bold text-zinc-100">wav.pub 后台发布</span>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* 1. 可折叠接口认证配置 */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setConfigOpen((v) => !v)}
                  className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-900/80 cursor-pointer transition"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Settings2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">接口认证配置</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        connStatus?.ok
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          : connStatus && !connStatus.ok
                          ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                          : hasWavCredentials
                          ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                          : 'bg-zinc-800 border-zinc-700 text-zinc-400'
                      }`}
                    >
                      {connStatus?.ok
                        ? '已连通'
                        : connStatus && !connStatus.ok
                        ? '连接异常'
                        : hasWavCredentials
                        ? '已配置'
                        : '未配置'}
                    </span>
                    <ChevronRight
                      className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${
                        configOpen ? 'rotate-90' : ''
                      }`}
                    />
                  </span>
                </button>

                {configOpen && (
                  <div className="p-3.5 border-t border-zinc-800/90 space-y-3 text-xs">
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        声湃服务地址 (Base URL)
                      </label>
                      <input
                        type="url"
                        value={wavConfig.baseUrl}
                        onChange={(e) =>
                          setWavConfig({ ...wavConfig, baseUrl: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">认证方式</label>
                      <select
                        value={wavConfig.authMode}
                        onChange={(e) =>
                          setWavConfig({
                            ...wavConfig,
                            authMode: e.target.value as WavPubAuthMode,
                          })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                      >
                        <option value="bearer_api_key">Partner API Key (Authorization Bearer)</option>
                        <option value="cookie_session">创作者后台 Cookie 会话</option>
                        <option value="custom_header">自定义认证 Header</option>
                      </select>
                    </div>

                    {wavConfig.authMode === 'bearer_api_key' && (
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          WAVPUB_ACCESS_KEY / Bearer Token
                        </label>
                        <input
                          type="password"
                          value={wavConfig.apiKey}
                          onChange={(e) =>
                            setWavConfig({ ...wavConfig, apiKey: e.target.value })
                          }
                          placeholder="输入声湃合作伙伴 API Key"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    )}

                    {wavConfig.authMode === 'cookie_session' && (
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          后台 Cookie 字符串
                        </label>
                        <input
                          type="password"
                          value={wavConfig.cookie}
                          onChange={(e) =>
                            setWavConfig({ ...wavConfig, cookie: e.target.value })
                          }
                          placeholder="粘贴 wav.pub 登录态 Cookie"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    )}

                    {wavConfig.authMode === 'custom_header' && (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={wavConfig.customHeaderName}
                          onChange={(e) =>
                            setWavConfig({ ...wavConfig, customHeaderName: e.target.value })
                          }
                          placeholder="Header 名称"
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                        <input
                          type="password"
                          value={wavConfig.customHeaderValue}
                          onChange={(e) =>
                            setWavConfig({ ...wavConfig, customHeaderValue: e.target.value })
                          }
                          placeholder="Header 值"
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">Podcast ID</label>
                        <input
                          type="text"
                          value={wavConfig.podcastId}
                          onChange={(e) =>
                            setWavConfig({
                              ...wavConfig,
                              podcastId: extractWavPubPodcastId(e.target.value),
                            })
                          }
                          placeholder="节目 UUID 或粘贴 creator URL"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">发布接口路径</label>
                        <input
                          type="text"
                          value={wavConfig.publishEndpointPath}
                          onChange={(e) =>
                            setWavConfig({
                              ...wavConfig,
                              publishEndpointPath: e.target.value,
                            })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleTestWavPub()}
                        disabled={testingConn}
                        className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer shrink-0 transition"
                      >
                        {testingConn ? '测试中...' : '测试连接'}
                      </button>
                      {connStatus && (
                        <span
                          className={`text-[11px] truncate ${
                            connStatus.ok ? 'text-emerald-400' : 'text-amber-300'
                          }`}
                          title={connStatus.message}
                        >
                          {connStatus.message}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. 发布模式与一键发布主按钮 */}
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-zinc-200">API 直连推送</span>
                  <span className="text-[11px] text-zinc-500">提交至 wav.pub 后台</span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">发布模式</label>
                    <select
                      value={meta.publishMode}
                      onChange={(e) => {
                        const nextMode = e.target.value as PublishMode;
                        const nextScheduledAt =
                          nextMode === 'schedule' && !meta.scheduledAt?.trim()
                            ? resolvePlannedPublishDatetime(state)
                            : meta.scheduledAt;
                        setMeta({
                          ...meta,
                          publishMode: nextMode,
                          scheduledAt: nextScheduledAt,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="draft">保存为草稿</option>
                      <option value="publish">立即发布上线</option>
                      <option value="schedule">定时发布</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">正文格式</label>
                    <select
                      value={meta.contentFormat}
                      onChange={(e) =>
                        setMeta({
                          ...meta,
                          contentFormat: e.target.value as 'html' | 'markdown',
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="html">HTML 富文本</option>
                      <option value="markdown">Markdown</option>
                    </select>
                  </div>
                </div>

                {meta.publishMode === 'schedule' && (() => {
                  const plannedDefault = resolvePlannedPublishDatetime(state);
                  const currentVal = meta.scheduledAt?.trim() || plannedDefault;
                  const [rawDate = '', rawTime = ''] = currentVal.split('T');
                  const cleanTime = rawTime.slice(0, 5);
                  const [hourPart = '07', minutePart = '00'] = cleanTime.includes(':')
                    ? cleanTime.split(':')
                    : ['07', '00'];
                  const safeHour = /^\d{2}$/.test(hourPart) ? hourPart : '07';
                  const safeMinute = /^\d{2}$/.test(minutePart) ? minutePart : '00';
                  const updateScheduled = (nextDate: string, nextHour: string, nextMin: string) => {
                    if (!nextDate) {
                      setMeta({ ...meta, scheduledAt: '' });
                      return;
                    }
                    setMeta({ ...meta, scheduledAt: `${nextDate}T${nextHour}:${nextMin}` });
                  };
                  return (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-[11px] text-zinc-400">定时发布时间</label>
                        {plannedDefault && (
                          <button
                            type="button"
                            onClick={() => setMeta({ ...meta, scheduledAt: plannedDefault })}
                            className="text-[10.5px] text-emerald-400 hover:text-emerald-300 cursor-pointer transition"
                            title={`读取规划发布日期：${plannedDefault.replace('T', ' ')}`}
                          >
                            读取规划日期
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-[1fr_auto] gap-1.5 items-center">
                        <input
                          type="date"
                          value={rawDate}
                          onChange={(e) => updateScheduled(e.target.value, safeHour, safeMinute)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                        <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1">
                          <select
                            aria-label="定时发布小时"
                            value={safeHour}
                            onChange={(e) => updateScheduled(rawDate, e.target.value, safeMinute)}
                            className="bg-transparent text-xs font-mono text-zinc-100 focus:outline-none cursor-pointer"
                          >
                            {Array.from({ length: 24 }, (_, i) => {
                              const h = String(i).padStart(2, '0');
                              return (
                                <option key={h} value={h} className="bg-zinc-900 text-zinc-100">
                                  {h}
                                </option>
                              );
                            })}
                          </select>
                          <span className="text-xs text-zinc-500 font-mono">:</span>
                          <select
                            aria-label="定时发布分钟"
                            value={safeMinute}
                            onChange={(e) => updateScheduled(rawDate, safeHour, e.target.value)}
                            className="bg-transparent text-xs font-mono text-zinc-100 focus:outline-none cursor-pointer"
                          >
                            {Array.from({ length: 60 }, (_, i) => {
                              const m = String(i).padStart(2, '0');
                              return (
                                <option key={m} value={m} className="bg-zinc-900 text-zinc-100">
                                  {m}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        {['07:00', '08:00', '12:00', '18:00', '20:00'].map((preset) => {
                          const active = `${safeHour}:${safeMinute}` === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                const [ph, pm] = preset.split(':');
                                updateScheduled(
                                  rawDate || plannedDefault.split('T')[0] || '',
                                  ph,
                                  pm
                                );
                              }}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition ${
                                active
                                  ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[10.5px] text-zinc-500">
                        默认读取规划日期 07:00，wav.pub 定时发布需选择至少 2 小时之后的时间
                      </p>
                    </div>
                  );
                })()}

                <button
                  type="button"
                  onClick={() => void handlePublishWavPub()}
                  disabled={publishing}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-sm transition"
                >
                  <Rocket className="w-4 h-4" />
                  <span>{publishing ? '正在推送至 wav.pub...' : '直连推送发布到 wav.pub 后台'}</span>
                </button>
              </div>

              {/* 3. 免 Key 快捷网页后台发布 */}
              <div className="p-4 rounded-xl border border-indigo-500/30 bg-indigo-500/8 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-indigo-200 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5" />
                    <span>网页后台快捷发布</span>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-[10px] text-indigo-300">
                    免 API Key
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyAndOpenWavPubWeb()}
                  className="w-full py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>复制 Shownotes 并打开 wav.pub 后台</span>
                </button>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(shownotes.episodeTitle, 'title', '已复制单集标题')
                    }
                    className="py-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900/90 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer flex items-center justify-center gap-1 transition"
                  >
                    {copiedKey === 'title' && <Check className="w-3 h-3 text-emerald-400" />}
                    <span>复制标题</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyText(shownotes.summary, 'sum', '已复制节目简介')}
                    className="py-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900/90 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer flex items-center justify-center gap-1 transition"
                  >
                    {copiedKey === 'sum' && <Check className="w-3 h-3 text-emerald-400" />}
                    <span>复制简介</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        shownotes.timeline
                          .map((t) => `${formatTimecode(t.timeSec)} ${t.title}`)
                          .join('\n'),
                        'tl',
                        '已复制时间轴'
                      )
                    }
                    className="py-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900/90 hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer flex items-center justify-center gap-1 transition"
                  >
                    {copiedKey === 'tl' && <Check className="w-3 h-3 text-emerald-400" />}
                    <span>复制时间轴</span>
                  </button>
                </div>
              </div>

              {/* 4. 精简的发布记录 */}
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-zinc-400 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5" />
                    <span>近期发布记录 ({history.length})</span>
                  </span>
                  {history.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        clearPublishHistory();
                        setHistory([]);
                      }}
                      className="text-[11px] text-zinc-500 hover:text-rose-400 cursor-pointer transition"
                    >
                      清空
                    </button>
                  )}
                </div>

                {history.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-zinc-800 text-center text-[11px] text-zinc-500">
                    暂无发布记录
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {history.slice(0, 10).map((item) => (
                      <div
                        key={item.id}
                        className="p-2.5 rounded-xl border border-zinc-800/90 bg-zinc-950/70 text-[11px] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-200 truncate">
                            {item.title}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                              item.status === 'success'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : item.status === 'opened_web'
                                ? 'bg-indigo-500/20 text-indigo-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {item.status === 'success'
                              ? '已推送'
                              : item.status === 'opened_web'
                              ? '网页后台'
                              : '失败'}
                          </span>
                        </div>
                        <div className="text-zinc-400 truncate">{item.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
        </aside>
      </div>
      )}

      {publishProgress.active && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-emerald-500/35 bg-zinc-900 shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-300 shrink-0">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-zinc-100 truncate">
                    正在推送发布至 wav.pub
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    请勿关闭窗口，大音频文件将自动分片上传
                  </div>
                </div>
              </div>
              <span className="text-sm font-mono font-bold text-emerald-300 shrink-0">
                {publishProgress.percent}%
              </span>
            </div>

            <div className="w-full h-2 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
                style={{ width: `${Math.max(4, Math.min(100, publishProgress.percent))}%` }}
              />
            </div>

            <div className="px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-300 leading-relaxed">
              {publishProgress.message || '正在处理请求...'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
