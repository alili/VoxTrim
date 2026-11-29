import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  GitBranch,
  Globe,
  LayoutGrid,
  Link2,
  Map as MapIcon,
  Mic,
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
  X,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard } from '../engine/tauriBridge';
import { PodcastProjectState } from '../types/podcast';
import {
  EpisodePlan,
  EpisodePlanStatus,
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
  buildGuestOutlineCloudSections,
  buildGuestOutlineHtml,
  buildLocalEpisodePlanAnalysis,
  buildLocalInterviewMap,
  createEmptyEpisodePlan,
  createEmptyInterviewMapBranch,
  createEmptyInterviewMapNode,
  createEmptyInterviewMapTrack,
  createPersonProfile,
  deleteShowFromState,
  formatGuestOutlineMarkdown,
  formatGuestOutlinePlainText,
  getActiveShow,
  getPlansForShow,
  importPeopleFromTracks,
  INTERVIEW_MAP_BRANCH_TONE_LABELS,
  INTERVIEW_MAP_TRACK_COLORS,
  loadPlanningStudioState,
  PERSON_ROLE_LABELS,
  QUESTION_STAGE_LABELS,
  savePlanningStudioState,
  selectActiveShow,
  updateShowInState,
} from '../engine/planningStore';
import {
  runPythonSidecarAnalyzeEpisodePlan,
  runPythonSidecarFetchRss,
  runPythonSidecarFetchUrlMeta,
} from '../engine/tauriBridge';
import {
  getCloudBaseUrl,
  setCloudBaseUrl,
  shareEpisodeOutlineToCloud,
} from '../engine/cloudSyncClient';
import {
  CreateRssShowPayload,
  CreateScratchShowPayload,
  PlanningCreateShowModal,
} from './PlanningCreateShowModal';
import { PlanningShowSelector } from './PlanningShowSelector';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  canUseModuleFeature,
} from '../engine/billingClient';

export type PlanningNavTab = 'plan' | 'rss' | 'people';
type TopLevelView = 'workspace' | 'people';
type WorkspaceSubView = 'plan' | 'rss';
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
    openCreateShow?: boolean;
  } | null;
  onSyncPlanToPublish: (payload: {
    plan: EpisodePlan;
    hosts: PersonProfile[];
    guests: PersonProfile[];
  }) => void;
  onNotify: (msg: string) => void;
}

const PLAN_STATUS_LABELS: Record<EpisodePlanStatus, string> = {
  draft: '构思草稿',
  outlined: '大纲已定',
  guest_shared: '已发嘉宾',
  ready_to_record: '待录制',
  recorded: '已录制',
};

const MATERIAL_TYPE_LABELS: Record<PlanMaterialType, string> = {
  article: '文章',
  podcast: '播客',
  book: '书籍',
  video: '视频',
  note: '调研笔记',
  link: '网页链接',
};

const STAGE_ORDER: PlanQuestionStage[] = ['warmup', 'core', 'counterpoint', 'closing'];

export const PlanningWorkspace: React.FC<PlanningWorkspaceProps> = ({
  projectState,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  initialTabRequest,
  onSyncPlanToPublish,
  onNotify,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const [studio, setStudio] = useState<PlanningStudioState>(() => {
    let loaded = loadPlanningStudioState();
    const shows = loaded.shows || [];
    if (initialTabRequest?.showId && shows.some((s) => s.id === initialTabRequest.showId)) {
      loaded = selectActiveShow(loaded, initialTabRequest.showId);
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

  // 顶层并列视图：'workspace'（选择界面 / 节目工作台） vs 'people'（全局嘉宾库）
  const [topView, setTopView] = useState<TopLevelView>(() =>
    initialTabRequest?.tab === 'people' ? 'people' : 'workspace'
  );
  const [workspaceSubView, setWorkspaceSubView] = useState<WorkspaceSubView>(() =>
    initialTabRequest?.tab === 'rss' ? 'rss' : 'plan'
  );
  const [showSelectorOpen, setShowSelectorOpen] = useState<boolean>(() => {
    if (initialTabRequest?.showId) return false;
    const shows = studio.shows || [];
    return shows.length === 0;
  });
  const [createShowModalOpen, setCreateShowModalOpen] = useState<boolean>(() =>
    Boolean(initialTabRequest?.openCreateShow)
  );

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
        return next;
      });
      setTopView('workspace');
      setWorkspaceSubView(initialTabRequest.tab === 'rss' ? 'rss' : 'plan');
      setShowSelectorOpen(false);
      setCreateShowModalOpen(false);
      return;
    }

    if (initialTabRequest.tab === 'people') {
      setTopView('people');
    } else if (initialTabRequest.tab === 'rss') {
      setTopView('workspace');
      setWorkspaceSubView('rss');
      if ((studio.shows || []).length > 0) {
        setShowSelectorOpen(false);
      } else {
        setCreateShowModalOpen(true);
      }
    } else {
      setTopView('workspace');
      setWorkspaceSubView('plan');
      if ((studio.shows || []).length > 0) {
        setShowSelectorOpen(false);
      }
    }
  }, [initialTabRequest, studio.shows]);

  const [planSubTab, setPlanSubTab] = useState<PlanDetailTab>('topics');

  // RSS 状态
  const [rssInput, setRssInput] = useState(() => studio.rssUrl || '');
  const [rssXmlOpen, setRssXmlOpen] = useState(false);
  const [rawXmlDraft, setRawXmlDraft] = useState('');
  const [rssLoading, setRssLoading] = useState(false);
  const [rssSearch, setRssSearch] = useState('');
  const [expandedEpisodeId, setExpandedEpisodeId] = useState<string | null>(null);

  // 人物库状态
  const [peopleFilter, setPeopleFilter] = useState<'all' | 'host' | 'guest'>('all');
  const [peopleSearch, setPeopleSearch] = useState('');
  const [editingPerson, setEditingPerson] = useState<PersonProfile | null>(null);
  const [personTagsDraft, setPersonTagsDraft] = useState('');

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

  useEffect(() => {
    savePlanningStudioState(studio);
  }, [studio]);

  const shows = useMemo(() => studio.shows || [], [studio.shows]);
  const activeShow = useMemo(() => getActiveShow(studio), [studio]);

  // 切换节目时同步 RSS 输入框
  useEffect(() => {
    setRssInput(activeShow?.rssUrl || studio.rssUrl || '');
  }, [activeShow?.id, activeShow?.rssUrl, studio.rssUrl]);

  const showPlans = useMemo(
    () => getPlansForShow(studio, activeShow?.id ?? null),
    [studio, activeShow?.id]
  );

  const activePlan = useMemo(() => {
    return (
      showPlans.find((p) => p.id === studio.activePlanId) ||
      showPlans[0] ||
      null
    );
  }, [showPlans, studio.activePlanId]);

  const updateActivePlan = (updater: (prev: EpisodePlan) => EpisodePlan) => {
    if (!activePlan) return;
    setStudio((prev) => ({
      ...prev,
      plans: prev.plans.map((p) =>
        p.id === activePlan.id
          ? { ...updater(p), updatedAt: new Date().toISOString() }
          : p
      ),
    }));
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

  const activePastEpisodes = useMemo(
    () => activeShow?.pastEpisodes ?? studio.pastEpisodes,
    [activeShow?.pastEpisodes, studio.pastEpisodes]
  );

  const filteredEpisodes = useMemo(() => {
    const q = rssSearch.trim().toLowerCase();
    if (!q) return activePastEpisodes;
    return activePastEpisodes.filter(
      (ep) =>
        ep.title.toLowerCase().includes(q) ||
        ep.summary.toLowerCase().includes(q)
    );
  }, [activePastEpisodes, rssSearch]);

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
    setShowSelectorOpen(false);
    setTopView('workspace');
    setWorkspaceSubView('plan');
  };

  const handleDeleteShow = (showId: string) => {
    const target = shows.find((s) => s.id === showId);
    setStudio((prev) => deleteShowFromState(prev, showId));
    if (shows.length <= 1) {
      setShowSelectorOpen(true);
    }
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
    setShowSelectorOpen(false);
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
    setShowSelectorOpen(false);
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

  const handleStartNewPerson = (role: PersonRole) => {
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
    const tags = personTagsDraft
      .split(/[,，、;；\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const saved: PersonProfile = {
      ...editingPerson,
      name: editingPerson.name.trim(),
      expertiseTags: tags,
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

  const handleDeletePerson = (personId: string) => {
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

  const handleCreateNewPlan = () => {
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

    setStudio((prev) =>
      addPlanToState(prev, {
        title: `新期节目规划 #${showPlans.length + 1}`,
        showId: activeShow?.id,
        hostIds: defaultHostIds,
      })
    );
    setTopView('workspace');
    setShowSelectorOpen(false);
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
      onNotify('请先在左侧选择至少一位嘉宾');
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
          updateActivePlan((prev) => ({
            ...prev,
            status: prev.status === 'draft' ? 'outlined' : prev.status,
            topicSuggestions: topics.length > 0 ? topics : prev.topicSuggestions,
            questions: questions.length > 0 ? questions : prev.questions,
            interviewMap: canUseModuleFeature(entitlements, 'ai_interview_map')
              ? generatedMap
              : prev.interviewMap,
            tips: {
              guestHighlights: a.guestHighlights || prev.tips.guestHighlights,
              pastEpisodeOverlapNotes:
                a.pastEpisodeOverlapNotes || prev.tips.pastEpisodeOverlapNotes,
              pacingTips: a.tips?.pacingTips || prev.tips.pacingTips,
              sensitiveAvoidances:
                a.tips?.sensitiveAvoidances || prev.tips.sensitiveAvoidances,
              breakthroughTechniques:
                a.tips?.breakthroughTechniques || prev.tips.breakthroughTechniques,
              hostDivisionTips:
                a.tips?.hostDivisionTips || prev.tips.hostDivisionTips,
            },
          }));
          appliedCloud = true;
          onNotify(`✨ 已由 ${res.engine || '云端 AI'} 生成切入方向、问题列表与采访地图`);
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
        updateActivePlan((prev) => ({
          ...prev,
          status: prev.status === 'draft' ? 'outlined' : prev.status,
          topicSuggestions: local.topicSuggestions,
          questions: local.questions,
          interviewMap: canUseModuleFeature(entitlements, 'ai_interview_map')
            ? local.interviewMap
            : prev.interviewMap,
          tips: local.tips,
        }));
        onNotify('✨ 已根据嘉宾背景与过往单集生成切入方向、问题列表与采访地图');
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
          {/* 顶层 Tab 1: 选择界面 / 节目工作台 */}
          <button
            type="button"
            onClick={() => {
              setTopView('workspace');
              if (shows.length === 0) setShowSelectorOpen(true);
            }}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              topView === 'workspace' && !showSelectorOpen
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>节目工作台</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTopView('workspace');
              setShowSelectorOpen((prev) => (topView === 'workspace' ? !prev : true));
            }}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer border ${
              topView === 'workspace' && showSelectorOpen
                ? 'bg-zinc-800 border-indigo-500/60 text-indigo-300'
                : 'border-zinc-800 text-zinc-300 hover:bg-zinc-800'
            }`}
            title="切换或管理全部节目"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>选择界面</span>
            <span className="px-1.5 py-0.2 rounded-full bg-zinc-800 text-[10px] text-zinc-400">
              {shows.length}
            </span>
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

        {/* 右侧：当前节目快速切换 + 创建节目 */}
        <div className="flex items-center gap-2.5 shrink-0">
          {shows.length > 0 && (
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-zinc-950 border border-zinc-800">
              <span className="text-[11px] text-zinc-500">当前节目:</span>
              <select
                value={activeShow?.id || ''}
                onChange={(e) => {
                  if (e.target.value) handleSelectShow(e.target.value);
                }}
                className="bg-transparent text-xs font-semibold text-zinc-100 focus:outline-none cursor-pointer max-w-[180px]"
              >
                {shows.map((s) => (
                  <option key={s.id} value={s.id} className="bg-zinc-900 text-zinc-100">
                    {s.title}
                  </option>
                ))}
              </select>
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
                    <span>主持人与嘉宾注册库（跨节目共享）</span>
                  </h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    维护常驻主持人与受邀嘉宾的背景、擅长领域与代表作，在任意节目中规划新单集时均可直接选用。
                  </p>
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
                    onClick={() => handleStartNewPerson('host')}
                    className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>注册主持人</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStartNewPerson('guest')}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>注册嘉宾</span>
                  </button>
                </div>
              </div>

              {editingPerson && (
                <div className="p-5 rounded-2xl border border-emerald-500/40 bg-zinc-900/90 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-zinc-100">
                      {studio.people.some((p) => p.id === editingPerson.id)
                        ? '编辑人物档案'
                        : `注册新${PERSON_ROLE_LABELS[editingPerson.role]}`}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setEditingPerson(null)}
                      className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      <label className="block text-[11px] text-zinc-400 mb-1">身份角色</label>
                      <select
                        value={editingPerson.role}
                        onChange={(e) =>
                          setEditingPerson({
                            ...editingPerson,
                            role: e.target.value as PersonRole,
                          })
                        }
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      >
                        <option value="host">主持人</option>
                        <option value="co_host">常驻主播</option>
                        <option value="guest">嘉宾</option>
                      </select>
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

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        擅长领域标签（逗号或空格分隔）
                      </label>
                      <input
                        type="text"
                        value={personTagsDraft}
                        onChange={(e) => setPersonTagsDraft(e.target.value)}
                        placeholder="例如：AI 产品、出海增长、内容创业"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      人物背景简介（AI 将基于此分析选题与提问）
                    </label>
                    <textarea
                      rows={3}
                      value={editingPerson.bio}
                      onChange={(e) =>
                        setEditingPerson({ ...editingPerson, bio: e.target.value })
                      }
                      placeholder="过往经历、核心观点、近期动态或反差经历..."
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">代表作 / 项目</label>
                      <input
                        type="text"
                        value={editingPerson.notableWorks}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, notableWorks: e.target.value })
                        }
                        placeholder="著作、代表产品或出圈文章"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">联系方式（仅内部可见）</label>
                      <input
                        type="text"
                        value={editingPerson.contact}
                        onChange={(e) =>
                          setEditingPerson({ ...editingPerson, contact: e.target.value })
                        }
                        placeholder="微信号 / 邮箱 / 经纪对接"
                        className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      内部采访备忘（不会导出到嘉宾大纲）
                    </label>
                    <input
                      type="text"
                      value={editingPerson.notes}
                      onChange={(e) =>
                        setEditingPerson({ ...editingPerson, notes: e.target.value })
                      }
                      placeholder="沟通禁忌、风格偏好等"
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
                            <div
                              style={{ backgroundColor: person.avatarColor }}
                              className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                            >
                              {person.name.slice(0, 1)}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-zinc-100">
                                  {person.name}
                                </span>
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
                                setPersonTagsDraft(person.expertiseTags.join('、'));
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

        {/* 视图 B: 选择界面 */}
        {topView === 'workspace' && (showSelectorOpen || !activeShow) && (
          <main className="flex-1 min-w-0 h-full overflow-y-auto p-6">
            <PlanningShowSelector
              shows={shows}
              activeShowId={activeShow?.id ?? null}
              plans={studio.plans}
              onSelectShow={handleSelectShow}
              onOpenCreateShow={() => setCreateShowModalOpen(true)}
              onDeleteShow={handleDeleteShow}
            />
          </main>
        )}

        {/* 视图 C: 当前节目工作台 */}
        {topView === 'workspace' && !showSelectorOpen && activeShow && (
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
                  <button
                    type="button"
                    onClick={() => setShowSelectorOpen(true)}
                    className="px-2 py-1 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-[10px] text-zinc-300 shrink-0 cursor-pointer"
                    title="切换节目"
                  >
                    切换
                  </button>
                </div>

                {/* 节目内子导航 */}
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setWorkspaceSubView('plan')}
                    className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                      workspaceSubView === 'plan'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4" />
                      <span>单集策划</span>
                    </span>
                    <span className="text-[11px] opacity-80">{showPlans.length}</span>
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
                    <span className="text-[11px] opacity-80">{activePastEpisodes.length}</span>
                  </button>
                </div>
              </div>

              {/* 规划单列表 */}
              <div className="p-3 flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  本期规划单
                </span>
                <button
                  type="button"
                  onClick={handleCreateNewPlan}
                  className="px-2 py-1 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>新建规划</span>
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1.5">
                {showPlans.map((pl) => {
                  const isActive = activePlan?.id === pl.id && workspaceSubView === 'plan';
                  return (
                    <div
                      key={pl.id}
                      onClick={() => {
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
                            label: `策划 · ${pl.selectedTopicTitle || pl.title}`,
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
                        if (showPlans.length > 1) {
                          items.push({ type: 'separator', id: 'sep-plan-1' });
                          items.push({
                            type: 'action',
                            id: 'plan-del',
                            label: '删除此策划',
                            icon: Trash2,
                            tone: 'danger',
                            onSelect: () => {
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
                      className={`group p-2.5 rounded-xl border transition cursor-pointer ${
                        isActive
                          ? 'bg-indigo-500/15 border-indigo-500/50'
                          : 'bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="text-xs font-semibold text-zinc-100 line-clamp-2">
                          {pl.selectedTopicTitle || pl.title}
                        </div>
                        {showPlans.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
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
                            className="opacity-0 group-hover:opacity-100 p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                            title="删除规划"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-400">
                        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                          {PLAN_STATUS_LABELS[pl.status]}
                        </span>
                        <span>
                          {pl.guestIds.length} 嘉宾 · {pl.questions.length} 题
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </aside>

            {/* 右侧主内容区 */}
            <main className="flex-1 min-w-0 h-full overflow-y-auto p-6">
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
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="relative flex-1 max-w-md">
                        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={rssSearch}
                          onChange={(e) => setRssSearch(e.target.value)}
                          placeholder="搜索过往单集标题或内容关键词..."
                          className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                        />
                      </div>
                      <span className="text-xs text-zinc-500">
                        显示 {filteredEpisodes.length} / {activePastEpisodes.length} 期
                      </span>
                    </div>

                    {filteredEpisodes.length === 0 ? (
                      <div className="p-10 rounded-2xl border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                        暂无过往单集记录，可在上方输入 RSS 地址并同步。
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
              )}

              {workspaceSubView === 'plan' && !activePlan && (
                <div className="max-w-3xl mx-auto p-10 rounded-2xl border border-dashed border-zinc-800 text-center space-y-4">
                  <div className="text-sm font-bold text-zinc-100">
                    「{activeShow.title}」暂无单集规划
                  </div>
                  <button
                    type="button"
                    onClick={handleCreateNewPlan}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>新建第一期单集规划</span>
                  </button>
                </div>
              )}

              {workspaceSubView === 'plan' && activePlan && (
                <div className="max-w-6xl mx-auto space-y-5">
                  {/* 顶部操作栏 */}
                  <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-1 min-w-[260px]">
                      <input
                        type="text"
                        value={activePlan.title}
                        onChange={(e) =>
                          updateActivePlan((prev) => ({ ...prev, title: e.target.value }))
                        }
                        className="flex-1 bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-1.5 text-sm font-bold text-zinc-100 focus:outline-none focus:border-indigo-500"
                      />
                      <select
                        value={activePlan.status}
                        onChange={(e) =>
                          updateActivePlan((prev) => ({
                            ...prev,
                            status: e.target.value as EpisodePlanStatus,
                          }))
                        }
                        className="px-2.5 py-1.5 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-200"
                      >
                        {Object.entries(PLAN_STATUS_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void handleAnalyzePlan()}
                        disabled={analyzingPlan}
                        className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-sm"
                      >
                        <Sparkles className={`w-3.5 h-3.5 ${analyzingPlan ? 'animate-spin' : ''}`} />
                        <span>{analyzingPlan ? 'AI 生成中...' : 'AI 生成切入方向 / 问题 / 地图'}</span>
                      </button>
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

                  {/* 参与人选择与本期核心设定 */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-bold text-zinc-200 flex items-center gap-1.5">
                          <Mic className="w-3.5 h-3.5 text-blue-400" />
                          <span>选择主持人与嘉宾</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setQuickAddRole((prev) => (prev === 'host' ? null : 'host'));
                              setQuickAddName('');
                              setQuickAddTitle('');
                              setQuickAddBio('');
                            }}
                            className="px-2 py-0.5 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-[11px] text-blue-300 cursor-pointer"
                          >
                            + 快速新增主持人
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickAddRole((prev) => (prev === 'guest' ? null : 'guest'));
                              setQuickAddName('');
                              setQuickAddTitle('');
                              setQuickAddBio('');
                            }}
                            className="px-2 py-0.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-[11px] text-emerald-300 cursor-pointer"
                          >
                            + 快速新增嘉宾
                          </button>
                          <button
                            type="button"
                            onClick={() => setTopView('people')}
                            className="text-[11px] text-zinc-400 hover:text-emerald-400 hover:underline cursor-pointer"
                          >
                            人物库
                          </button>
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

                      {studio.people.length === 0 ? (
                        <div className="text-xs text-zinc-500 py-3">
                          暂无已注册人物，可点击上方「+ 快速新增主持人 / 嘉宾」或前往「嘉宾库」。
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="text-[11px] text-zinc-400">主持人 / 常驻主播</div>
                          <div className="flex flex-wrap gap-1.5">
                            {studio.people
                              .filter((p) => p.role !== 'guest')
                              .map((h) => {
                                const checked = activePlan.hostIds.includes(h.id);
                                return (
                                  <button
                                    key={h.id}
                                    type="button"
                                    onClick={() =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        hostIds: checked
                                          ? prev.hostIds.filter((id) => id !== h.id)
                                          : [...prev.hostIds, h.id],
                                      }))
                                    }
                                    className={`px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                                      checked
                                        ? 'bg-blue-600/25 border-blue-500 text-blue-200 font-semibold'
                                        : 'bg-zinc-950 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {h.name}
                                  </button>
                                );
                              })}
                          </div>

                          <div className="text-[11px] text-zinc-400 pt-1">本期嘉宾</div>
                          <div className="flex flex-wrap gap-1.5">
                            {studio.people
                              .filter((p) => p.role === 'guest')
                              .map((g) => {
                                const checked = activePlan.guestIds.includes(g.id);
                                return (
                                  <button
                                    key={g.id}
                                    type="button"
                                    onClick={() =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        guestIds: checked
                                          ? prev.guestIds.filter((id) => id !== g.id)
                                          : [...prev.guestIds, g.id],
                                      }))
                                    }
                                    className={`px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                                      checked
                                        ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 font-semibold'
                                        : 'bg-zinc-950 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {g.name}
                                  </button>
                                );
                              })}
                          </div>
                        </div>
                      )}

                      {selectedGuests.length > 0 && (
                        <div className="pt-2 border-t border-zinc-800 space-y-1.5">
                          {selectedGuests.map((g) => (
                            <div
                              key={g.id}
                              className="p-2 rounded-lg bg-zinc-950/80 border border-zinc-800 text-[11px] text-zinc-300"
                            >
                              <span className="font-semibold text-emerald-300">{g.name}</span>
                              {g.title || g.organization
                                ? `（${[g.title, g.organization].filter(Boolean).join(' · ')}）`
                                : ''}
                              {g.bio ? `：${g.bio.slice(0, 100)}` : ''}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-3">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">拟定录制日期</label>
                        <input
                          type="date"
                          value={toDateInputValue(activePlan.plannedRecordDate)}
                          onChange={(e) =>
                            updateActivePlan((prev) => ({
                              ...prev,
                              plannedRecordDate: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-1.5 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 [color-scheme:dark]"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] text-zinc-400">嘉宾背景</label>
                          {selectedGuests.length > 0 && (
                            <button
                              type="button"
                              onClick={handleFillGuestBackgroundFromSelection}
                              className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
                            >
                              从所选嘉宾档案带入
                            </button>
                          )}
                        </div>
                        <textarea
                          rows={2}
                          value={activePlan.guestBackground || ''}
                          onChange={(e) =>
                            updateActivePlan((prev) => ({
                              ...prev,
                              guestBackground: e.target.value,
                            }))
                          }
                          placeholder="输入本期嘉宾的经历、代表作品、近期动态或适合追问的切入背景..."
                          className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          初步对谈想法
                        </label>
                        <textarea
                          rows={2}
                          value={activePlan.initialIdea}
                          onChange={(e) =>
                            updateActivePlan((prev) => ({ ...prev, initialIdea: e.target.value }))
                          }
                          placeholder="例如：聊聊独立开发者做 AI 硬件这两年的真实踩坑与现金流..."
                          className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                        />
                      </div>
                    </div>
                  </div>

                  {/* 子 Tab 切换 */}
                  <div className="flex items-center gap-1.5 border-b border-zinc-800 pb-2 flex-wrap">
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
                          暂无切入方向，可点击「AI 生成切入方向 / 问题 / 地图」或右上角「+ 添加切入方向」手动编写。
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                          {activePlan.topicSuggestions.map((t, idx) => {
                            const adopted = activePlan.selectedTopicTitle === t.title;
                            return (
                              <div
                                key={t.id}
                                className={`p-4 rounded-2xl border flex flex-col justify-between gap-3 ${
                                  adopted
                                    ? 'border-indigo-500 bg-indigo-500/10'
                                    : 'border-zinc-800 bg-zinc-900/60'
                                }`}
                              >
                                <div className="space-y-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                                      切入方向 #{idx + 1}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateActivePlan((prev) => ({
                                          ...prev,
                                          topicSuggestions: prev.topicSuggestions.filter(
                                            (item) => item.id !== t.id
                                          ),
                                        }))
                                      }
                                      className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                      title="删除该切入方向"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>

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
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateActivePlan((prev) => ({
                                      ...prev,
                                      selectedTopicTitle: adopted ? '' : t.title,
                                    }))
                                  }
                                  className={`w-full py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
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
                        <div className="space-y-2.5">
                          {activePlan.questions.map((q, idx) => (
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
                                    onSelect: () =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        questions: prev.questions.filter((item) => item.id !== q.id),
                                      })),
                                  },
                                ];
                                openContextMenuFromEvent(e, items);
                              }}
                              className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-2.5"
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-mono text-zinc-500">Q{idx + 1}</span>
                                  <select
                                    value={q.stage}
                                    onChange={(e) =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        questions: prev.questions.map((item) =>
                                          item.id === q.id
                                            ? { ...item, stage: e.target.value as PlanQuestionStage }
                                            : item
                                        ),
                                      }))
                                    }
                                    className="px-2 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-[11px] text-zinc-200"
                                  >
                                    {STAGE_ORDER.map((st) => (
                                      <option key={st} value={st}>
                                        {QUESTION_STAGE_LABELS[st]}
                                      </option>
                                    ))}
                                  </select>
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
                                    onClick={() => handleMoveQuestion(q.id, -1)}
                                    className="p-1 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                                  >
                                    <ArrowUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleMoveQuestion(q.id, 1)}
                                    className="p-1 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                                  >
                                    <ArrowDown className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        questions: prev.questions.filter((item) => item.id !== q.id),
                                      }))
                                    }
                                    className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              <textarea
                                rows={2}
                                value={q.question}
                                onChange={(e) =>
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    questions: prev.questions.map((item) =>
                                      item.id === q.id ? { ...item, question: e.target.value } : item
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
                                        item.id === q.id ? { ...item, intent: e.target.value } : item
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
                          ))}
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
                                      onClick={() =>
                                        updateInterviewMap((prevMap) => ({
                                          ...prevMap,
                                          tracks: prevMap.tracks.filter((tr) => tr.id !== track.id),
                                        }))
                                      }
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
                                                    onClick={() =>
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
                                                      }))
                                                    }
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
                                                        <select
                                                          value={br.tone || 'deepen'}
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
                                                                              branches:
                                                                                nd.branches.map(
                                                                                  (b) =>
                                                                                    b.id === br.id
                                                                                      ? {
                                                                                          ...b,
                                                                                          tone: e
                                                                                            .target
                                                                                            .value as InterviewMapBranchTone,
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
                                                          className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] text-amber-300"
                                                        >
                                                          {Object.entries(
                                                            INTERVIEW_MAP_BRANCH_TONE_LABELS
                                                          ).map(([k, v]) => (
                                                            <option key={k} value={k}>
                                                              {v}
                                                            </option>
                                                          ))}
                                                        </select>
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
                                                          }))
                                                        }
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
                          { key: 'pacingTips', label: '节奏与时长分配建议', color: 'text-blue-300' },
                          {
                            key: 'sensitiveAvoidances',
                            label: '避坑与敏感点提醒（仅内部可见）',
                            color: 'text-amber-300',
                          },
                          {
                            key: 'breakthroughTechniques',
                            label: '破冰与深度追问技巧',
                            color: 'text-emerald-300',
                          },
                          { key: 'hostDivisionTips', label: '主持人控场与分工建议', color: 'text-purple-300' },
                        ] as const
                      ).map((block) => (
                        <div
                          key={block.key}
                          className="p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-2"
                        >
                          <div className={`text-xs font-bold ${block.color}`}>{block.label}</div>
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
                        </div>
                      ))}

                      <div className="md:col-span-2 p-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 space-y-2">
                        <div className="text-xs font-bold text-zinc-200">
                          给嘉宾的录前温馨说明（会附带在嘉宾大纲顶部）
                        </div>
                        <textarea
                          rows={3}
                          value={activePlan.guestNotes}
                          onChange={(e) =>
                            updateActivePlan((prev) => ({ ...prev, guestNotes: e.target.value }))
                          }
                          placeholder="例如：本次录制节奏轻松，问题提纲供您提前熟悉，录音时支持随时口误重说或后期剪辑删除..."
                          className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-200"
                        />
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
                          <select
                            value={matType}
                            onChange={(e) => setMatType(e.target.value as PlanMaterialType)}
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
                          >
                            {Object.entries(MATERIAL_TYPE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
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
                                    onSelect: () =>
                                      updateActivePlan((prev) => ({
                                        ...prev,
                                        materials: prev.materials.filter((x) => x.id !== m.id),
                                      })),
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
                                onClick={() =>
                                  updateActivePlan((prev) => ({
                                    ...prev,
                                    materials: prev.materials.filter((x) => x.id !== m.id),
                                  }))
                                }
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
    </div>
  );
};
