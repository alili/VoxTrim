import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderInput,
  Globe,
  History,
  Plus,
  RefreshCw,
  Rocket,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard } from '../engine/tauriBridge';
import {
  PodcastProjectState,
  PodcastShownotes,
  ShownotesGuest,
  ShownotesReferenceCategory,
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
  buildGuestsFromTracks,
  buildLocalShownotes,
  buildPureSrtTranscript,
  buildTimelineItemsFromProject,
  countSummaryChars,
  formatShownotesMarkdown,
  formatShownotesPlainText,
  formatTimecode,
  mergeCloudShownotes,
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
  formatShownotesHtml,
  loadPublishHistory,
  loadWavPubConfig,
  publishEpisodeToWavPub,
  saveWavPubConfig,
  testWavPubConnection,
} from '../engine/wavpubClient';
import { loadPlanningStudioState } from '../engine/planningStore';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  canUseModuleFeature,
} from '../engine/billingClient';
import { WeChatArticleStudioPanel } from './WeChatArticleStudioPanel';

interface PublishWorkspaceProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onUpdateState: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onSeekToSec: (sec: number) => void;
  onNotify: (msg: string) => void;
}

type EditorSectionId = 'meta' | 'summary' | 'guests' | 'timeline' | 'references';
type RightPaneMode = 'wavpub' | 'preview';

const PUBLISH_MODE_LABELS: Record<PublishMode, string> = {
  draft: '草稿模式',
  publish: '立即发布',
  schedule: '定时发布',
};

export const PublishWorkspace: React.FC<PublishWorkspaceProps> = ({
  state,
  timeline,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  onUpdateState,
  onSeekToSec,
  onNotify,
}) => {
  const { openContextMenuFromEvent } = useContextMenu();
  const [workspaceMode, setWorkspaceMode] = useState<'podcast' | 'wechat_article'>('podcast');
  const [activeSection, setActiveSection] = useState<EditorSectionId>('meta');
  const [rightMode, setRightMode] = useState<RightPaneMode>('wavpub');
  const [previewFormat, setPreviewFormat] = useState<'markdown' | 'html' | 'text'>('markdown');
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<EditorSectionId, HTMLElement | null>>({
    meta: null,
    summary: null,
    guests: null,
    timeline: null,
    references: null,
  });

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

  const [meta, setMeta] = useState<PublishEpisodeMeta>(() => {
    const projMeta = state.publishConfig?.episodeMeta;
    return {
      seasonNumber: projMeta?.seasonNumber ?? '',
      episodeNumber: projMeta?.episodeNumber ?? '',
      explicit: projMeta?.explicit ?? false,
      tags: Array.isArray(projMeta?.tags) ? projMeta.tags : [],
      coverImageDataUrl: projMeta?.coverImageDataUrl,
      coverImageFilePath: projMeta?.coverImageFilePath,
      audioFilePath: projMeta?.audioFilePath ?? '',
      publishMode: projMeta?.publishMode ?? 'draft',
      scheduledAt: projMeta?.scheduledAt ?? '',
      contentFormat:
        projMeta?.contentFormat ?? (loadWavPubConfig().defaultContentFormat || 'html'),
    };
  });
  const [tagsInput, setTagsInput] = useState('');
  const [publishing, setPublishing] = useState(false);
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
    return buildLocalShownotes(state, timeline);
  }, [state, timeline]);

  useEffect(() => {
    if (!state.shownotes) {
      const initial = buildLocalShownotes(state, timeline);
      onUpdateState((prev) => ({
        ...prev,
        shownotes: prev.shownotes ?? initial,
      }));
    }
  }, [state, timeline, onUpdateState]);

  const updateShownotes = useCallback(
    (updater: (prevSn: PodcastShownotes) => PodcastShownotes) => {
      onUpdateState((prev) => {
        const base = prev.shownotes ?? buildLocalShownotes(prev, timeline);
        return {
          ...prev,
          shownotes: updater(base),
        };
      });
    },
    [onUpdateState, timeline]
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

  const handleGenerateShownotes = async () => {
    setGenerating(true);
    try {
      const localDraft = buildLocalShownotes(state, timeline, state.shownotes);
      const srtTranscript = buildPureSrtTranscript(state, timeline);

      if (!srtTranscript.trim()) {
        onUpdateState((prev) => ({ ...prev, shownotes: localDraft }));
        onNotify('⚠️ 当前工程暂无转写文字稿，已基于章节与音轨生成本地基础 Shownotes，已经保存');
        return;
      }

      if (cloudAvailability.canUseCloud) {
        try {
          const res = await runPythonSidecarShownotes(state, srtTranscript, localDraft.guests);
          if (
            res?.shownotes &&
            (res.shownotes.summary?.trim() || (res.shownotes.timeline?.length ?? 0) > 0)
          ) {
            const merged = mergeCloudShownotes(localDraft, res.shownotes);
            onUpdateState((prev) => ({ ...prev, shownotes: merged }));
            onNotify(`✨ 已由 ${cloudAvailability.provider} AI 生成完整 Shownotes，已经保存！`);
            return;
          }
        } catch (err) {
          onNotify(`⚠️ 云端生成失败，已回退本地生成：${String(err)}`);
        }
      }

      onUpdateState((prev) => ({ ...prev, shownotes: localDraft }));
      onNotify('✨ 已基于当前精剪文稿与时间轴在本地生成 Shownotes，已经保存！');
    } finally {
      setGenerating(false);
    }
  };

  const handleImportFromPlanning = () => {
    const planning = loadPlanningStudioState();
    const activePlan =
      (state.linkedPlanId && planning.plans.find((p) => p.id === state.linkedPlanId)) ||
      planning.plans.find((p) => p.id === planning.activePlanId) ||
      planning.plans[0];
    if (!activePlan) {
      onNotify('规划页暂无可用规划单');
      return;
    }
    const hosts = planning.people.filter((p) => activePlan.hostIds.includes(p.id));
    const guests = planning.people.filter((p) => activePlan.guestIds.includes(p.id));
    const importedGuests: ShownotesGuest[] = [...hosts, ...guests].map((p, idx) => ({
      id: `plan_person_${p.id}`,
      name: p.name,
      roleLabel: p.role === 'host' ? '主持人' : p.role === 'co_host' ? '常驻主播' : '飞行嘉宾',
      bio: [p.title, p.organization, p.bio].filter(Boolean).join(' · '),
      contact: p.contact || '',
      socialAccount: p.socialAccounts[0]?.handle || '',
      socialAccounts: p.socialAccounts,
      avatarStyle: 'mic',
      avatarBgColor: p.avatarColor || '#3b82f6',
      avatarSeed: `${p.name}_${idx}`,
    }));
    const importedRefs = activePlan.materials.map((m) => ({
      id: `plan_mat_${m.id}`,
      category: (m.type === 'book'
        ? 'book'
        : m.type === 'video'
        ? 'movie'
        : m.type === 'article'
        ? 'article'
        : 'other') as ShownotesReferenceCategory,
      title: m.title,
      note: [m.summary, m.url].filter(Boolean).join(' '),
    }));

    updateShownotes((prev) => ({
      ...prev,
      episodeTitle:
        prev.episodeTitle === '未命名播客' || !prev.episodeTitle.trim()
          ? activePlan.selectedTopicTitle || activePlan.title
          : prev.episodeTitle,
      guests: importedGuests.length > 0 ? importedGuests : prev.guests,
      references: [...importedRefs, ...(prev.references || [])],
    }));

    if (planning.rssUrl && !wavConfig.rssUrl) {
      setWavConfig((prev) => ({ ...prev, rssUrl: planning.rssUrl }));
    }
    onNotify(
      `✅ 已从规划「${activePlan.title}」导入 ${importedGuests.length} 位人物与 ${importedRefs.length} 条资料`
    );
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
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : undefined;
      if (dataUrl) {
        setMeta((prev) => ({ ...prev, coverImageDataUrl: dataUrl }));
      }
    };
    reader.readAsDataURL(file);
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
    setPublishing(true);
    try {
      const { ok, record } = await publishEpisodeToWavPub(wavConfig, shownotes, meta);
      setHistory(loadPublishHistory());
      onNotify(
        ok
          ? `🚀 已成功提交到 wav.pub 后台：${record.message}`
          : `⚠️ wav.pub 提交未成功：${record.message}`
      );
    } catch (err) {
      onNotify(`❌ 发布异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPublishing(false);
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
    if (previewFormat === 'text') return formatShownotesPlainText(shownotes);
    return formatShownotesMarkdown(shownotes);
  }, [shownotes, previewFormat]);

  const navItems = useMemo(
    () =>
      [
        {
          id: 'meta' as const,
          label: '基础信息与元数据',
          badge: shownotes.episodeTitle.trim() ? '已填' : '待填',
          ready: Boolean(shownotes.episodeTitle.trim()),
          icon: <Sparkles className="w-3.5 h-3.5" />,
        },
        {
          id: 'summary' as const,
          label: '节目简介',
          badge: `${summaryChars} 字`,
          ready: summaryChars > 0,
          icon: <FileText className="w-3.5 h-3.5" />,
        },
        {
          id: 'guests' as const,
          label: '嘉宾与主播',
          badge: `${shownotes.guests.length}`,
          ready: shownotes.guests.length > 0,
          icon: <Users className="w-3.5 h-3.5" />,
        },
        {
          id: 'timeline' as const,
          label: '时间轴章节',
          badge: `${shownotes.timeline.length}`,
          ready: shownotes.timeline.length > 0,
          icon: <Clock className="w-3.5 h-3.5" />,
        },
        {
          id: 'references' as const,
          label: '参考资料',
          badge: `${referenceCount}`,
          ready: referenceCount > 0,
          icon: <BookOpen className="w-3.5 h-3.5" />,
        },
      ] as const,
    [shownotes.episodeTitle, summaryChars, shownotes.guests.length, shownotes.timeline.length, referenceCount]
  );

  const completedSectionCount = navItems.filter((item) => item.ready).length;
  const episodeCode = [
    meta.seasonNumber.trim() ? `S${meta.seasonNumber.trim()}` : '',
    meta.episodeNumber.trim() ? `E${meta.episodeNumber.trim()}` : '',
  ]
    .filter(Boolean)
    .join(' ');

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
              发布工作台 · 内容完成度 {completedSectionCount}/5 · 简介 {summaryChars} 字 ·{' '}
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
          <button
            type="button"
            onClick={() => void handleGenerateShownotes()}
            disabled={generating}
            className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-sm transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
            <span>{generating ? '生成中...' : 'AI 生成 Shownotes'}</span>
          </button>

          <button
            type="button"
            onClick={handleImportFromPlanning}
            className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/90 hover:bg-zinc-700 text-xs font-medium text-zinc-200 flex items-center gap-1.5 cursor-pointer transition"
          >
            <FolderInput className="w-3.5 h-3.5 text-zinc-400" />
            <span>从规划页导入</span>
          </button>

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
                内容模块 ({completedSectionCount}/5)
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

            {/* 左侧导航底部：发布前检查摘要（仅大屏显示） */}
            <div className="hidden lg:block p-3 border-t border-zinc-800/70">
              <div className="p-3 rounded-xl bg-zinc-950/70 border border-zinc-800/80 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-zinc-300">发布前检查</span>
                  <span className="font-mono text-indigo-300">{completedSectionCount}/5</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all duration-300"
                    style={{ width: `${(completedSectionCount / 5) * 100}%` }}
                  />
                </div>
                <div className="space-y-1 pt-0.5">
                  {navItems.map((item) => (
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
                      <span className="font-mono text-zinc-500">{item.badge}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </nav>

          {/* 中间分段滚动编辑区 */}
          <div
            ref={editorScrollRef}
            onScroll={handleEditorScroll}
            className="flex-1 overflow-y-auto px-5 py-6 sm:px-7 space-y-6 scroll-smooth"
          >
            <div className="max-w-3xl mx-auto space-y-6 pb-10">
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
                        设置单集标题、季/集编号、标签、封面与成品音频路径
                      </p>
                    </div>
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

                  {shownotes.titleOptions && shownotes.titleOptions.length > 0 && (
                    <div className="p-3.5 rounded-xl border border-amber-500/25 bg-amber-500/5 space-y-2">
                      <div className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI 备选标题（点击直接采用）</span>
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

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                        季号 (Season)
                      </label>
                      <input
                        type="text"
                        value={meta.seasonNumber}
                        onChange={(e) => setMeta({ ...meta, seasonNumber: e.target.value })}
                        placeholder="例如：1"
                        className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700/90 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                        集号 (Episode)
                      </label>
                      <input
                        type="text"
                        value={meta.episodeNumber}
                        onChange={(e) => setMeta({ ...meta, episodeNumber: e.target.value })}
                        placeholder="例如：42"
                        className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700/90 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div className="flex items-end">
                      <label className="w-full px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-950/60 flex items-center gap-2 text-xs text-zinc-300 cursor-pointer hover:border-zinc-700 transition">
                        <input
                          type="checkbox"
                          checked={meta.explicit}
                          onChange={(e) => setMeta({ ...meta, explicit: e.target.checked })}
                          className="rounded border-zinc-600 accent-indigo-500"
                        />
                        <span className="truncate">敏感内容 (Explicit)</span>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-zinc-400">
                      单集标签（逗号、顿号或空格分隔）
                    </label>
                    <input
                      type="text"
                      value={tagsInput}
                      onChange={(e) => {
                        setTagsInput(e.target.value);
                        setMeta({
                          ...meta,
                          tags: e.target.value
                            .split(/[,，、\s]+/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        });
                      }}
                      placeholder="例如：创业、AI、产品设计"
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700/90 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                    {meta.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {meta.tags.map((tag, idx) => (
                          <span
                            key={`${tag}_${idx}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300"
                          >
                            <Tag className="w-2.5 h-2.5 text-zinc-400" />
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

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
                      <div className="text-xs font-semibold text-zinc-300">
                        待发布成品音频路径（可选）
                      </div>
                      <input
                        type="text"
                        value={meta.audioFilePath || ''}
                        onChange={(e) => setMeta({ ...meta, audioFilePath: e.target.value })}
                        placeholder="例如：/Users/.../episode_42.mp3"
                        className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs font-mono text-zinc-200 focus:outline-none focus:border-indigo-500"
                      />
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
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-mono shrink-0 border ${
                      summaryChars >= 450 && summaryChars <= 580
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {summaryChars} 字（建议 450–580）
                  </span>
                </div>

                <div className="p-5">
                  <textarea
                    rows={10}
                    value={shownotes.summary}
                    onChange={(e) =>
                      updateShownotes((sn) => ({ ...sn, summary: e.target.value }))
                    }
                    placeholder="撰写本期节目核心看点、嘉宾观点提炼与听众收获..."
                    className="w-full px-4 py-3 rounded-xl bg-zinc-950 border border-zinc-700/90 text-xs text-zinc-100 leading-relaxed placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 resize-y"
                  />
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
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((sn) => ({
                          ...sn,
                          guests: buildGuestsFromTracks(state.tracks, sn.guests),
                        }))
                      }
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
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加人物</span>
                    </button>
                  </div>
                </div>

                <div className="p-5 space-y-3">
                  {shownotes.guests.length === 0 ? (
                    <div className="p-6 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-1.5">
                      <div className="text-xs font-medium text-zinc-400">暂无主持人或嘉宾记录</div>
                      <p className="text-[11px] text-zinc-500">
                        可点击右上角「从当前音轨同步」、「添加人物」或顶部「从规划页导入」
                      </p>
                    </div>
                  ) : (
                    shownotes.guests.map((g) => (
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
                              id: 'pub-g-copy',
                              label: '复制嘉宾简介',
                              icon: Copy,
                              onSelect: () => {
                                const text = [
                                  `${g.name}（${g.roleLabel}）`,
                                  g.bio,
                                  g.socialAccount,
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
                              onSelect: () =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  guests: sn.guests.filter((item) => item.id !== g.id),
                                })),
                            },
                          ];
                          openContextMenuFromEvent(e, items);
                        }}
                        className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2.5"
                      >
                        <div className="flex items-center gap-2">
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
                              className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs font-semibold text-zinc-100 focus:outline-none focus:border-indigo-500"
                            />
                            <input
                              type="text"
                              value={g.roleLabel}
                              onChange={(e) =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  guests: sn.guests.map((item) =>
                                    item.id === g.id ? { ...item, roleLabel: e.target.value } : item
                                  ),
                                }))
                              }
                              placeholder="角色（如主持人/嘉宾）"
                              className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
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
                              className="sm:col-span-5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700/90 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              updateShownotes((sn) => ({
                                ...sn,
                                guests: sn.guests.filter((item) => item.id !== g.id),
                              }))
                            }
                            aria-label={`删除 ${g.name || '人物'}`}
                            className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 cursor-pointer shrink-0 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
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
                          placeholder="嘉宾头衔与一句话背景介绍"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-xs text-zinc-300 focus:outline-none focus:border-indigo-500"
                        />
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
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        updateShownotes((sn) => ({
                          ...sn,
                          timeline: buildTimelineItemsFromProject(state, timeline),
                        }))
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      从当前工程章节重建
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
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加节点</span>
                    </button>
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
                              onSelect: () =>
                                updateShownotes((sn) => ({
                                  ...sn,
                                  timeline: sn.timeline.filter((t) => t.id !== item.id),
                                })),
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
                          <input
                            type="number"
                            min={0}
                            value={item.timeSec}
                            onChange={(e) =>
                              updateShownotes((sn) => ({
                                ...sn,
                                timeline: sn.timeline.map((t) =>
                                  t.id === item.id
                                    ? { ...t, timeSec: Math.max(0, Number(e.target.value) || 0) }
                                    : t
                                ),
                              }))
                            }
                            className="w-full px-2 py-1 rounded-md bg-zinc-900/80 border border-zinc-800 text-[11px] font-mono text-zinc-400 text-center focus:outline-none focus:border-indigo-500"
                            title="秒数"
                          />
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
                          onClick={() =>
                            updateShownotes((sn) => ({
                              ...sn,
                              timeline: sn.timeline.filter((t) => t.id !== item.id),
                            }))
                          }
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
                    className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加资料</span>
                  </button>
                </div>

                <div className="p-5 space-y-3">
                  {referenceCount === 0 ? (
                    <div className="p-6 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center space-y-1.5">
                      <div className="text-xs font-medium text-zinc-400">暂无参考资料</div>
                      <p className="text-[11px] text-zinc-500">
                        添加书籍、文章或工具链接，方便听众在 Shownotes 中延伸阅读
                      </p>
                    </div>
                  ) : (
                    (shownotes.references || []).map((r) => (
                      <div
                        key={r.id}
                        className="p-3 rounded-xl border border-zinc-800 bg-zinc-950/60 flex items-center gap-2.5"
                      >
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
                        <button
                          type="button"
                          onClick={() =>
                            updateShownotes((sn) => ({
                              ...sn,
                              references: (sn.references || []).filter((item) => item.id !== r.id),
                            }))
                          }
                          aria-label="删除参考资料"
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 cursor-pointer shrink-0 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>

        {/* 右侧栏：wav.pub 后台发布 & Shownotes 实时预览 */}
        <aside className="w-[400px] xl:w-[440px] shrink-0 bg-zinc-900/45 flex flex-col min-h-0">
          {/* 右侧顶部模式切换 */}
          <div className="shrink-0 p-3 border-b border-zinc-800/90 bg-zinc-900/70">
            <div className="p-1 rounded-xl bg-zinc-950 border border-zinc-800 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => setRightMode('wavpub')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
                  rightMode === 'wavpub'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                }`}
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>wav.pub 后台发布</span>
              </button>
              <button
                type="button"
                onClick={() => setRightMode('preview')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition ${
                  rightMode === 'preview'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Shownotes 实时预览</span>
              </button>
            </div>
          </div>

          {rightMode === 'preview' ? (
            /* Shownotes 实时预览 */
            <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="p-0.5 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center gap-0.5">
                  {(['markdown', 'html', 'text'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setPreviewFormat(fmt)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                        previewFormat === fmt
                          ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {fmt === 'markdown' ? 'Markdown' : fmt === 'html' ? 'HTML' : '纯文本'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      previewText,
                      `preview_${previewFormat}`,
                      `已复制当前 ${
                        previewFormat === 'markdown'
                          ? 'Markdown'
                          : previewFormat === 'html'
                          ? 'HTML'
                          : '纯文本'
                      } 预览`
                    )
                  }
                  className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer transition"
                >
                  {copiedKey === `preview_${previewFormat}` ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3 text-zinc-400" />
                  )}
                  <span>复制当前内容</span>
                </button>
              </div>
              <pre className="flex-1 overflow-y-auto p-4 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed font-sans">
                {previewText}
              </pre>
            </div>
          ) : (
            /* wav.pub 后台发布 */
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
                            setWavConfig({ ...wavConfig, podcastId: e.target.value })
                          }
                          placeholder="节目 ID（可选）"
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
                      onChange={(e) =>
                        setMeta({ ...meta, publishMode: e.target.value as PublishMode })
                      }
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

                {meta.publishMode === 'schedule' && (
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">定时发布时间</label>
                    <input
                      type="datetime-local"
                      value={meta.scheduledAt || ''}
                      onChange={(e) => setMeta({ ...meta, scheduledAt: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                )}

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
          )}
        </aside>
      </div>
      )}
    </div>
  );
};
