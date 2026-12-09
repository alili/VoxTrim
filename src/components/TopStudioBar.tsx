import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatLiveMmSs } from '../engine/liveMinutesExporter';
import {
  computeEditingHeatmapStats,
  formatListeningDuration,
} from '../engine/editingHeatmap';
import { useLiveSession } from '../engine/liveSessionStore';
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Download,
  Droplets,
  Edit2,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderPlus,
  History,
  Home,
  Keyboard,
  KeyRound,
  Library,
  LocateFixed,
  Music,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Rocket,
  Save,
  Settings2,
  ShieldCheck,
  Sliders,
  Sparkles,
  User,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  AuxAudioSlot,
  PodcastProjectState,
  WaveformAutoScrollMode,
  WorkspaceLayoutMode,
} from '../types/podcast';
import {
  AUTO_CRUISE_DELAY_OPTIONS,
  AUTO_CRUISE_TARGET_RATE_OPTIONS,
  DEFAULT_AUTO_CRUISE_DELAY_SEC,
  DEFAULT_AUTO_CRUISE_TARGET_RATE,
} from '../engine/autoCruise';
import { AccountAuthSession, PointTransaction } from '../engine/accountAuth';
import { formatSubscriptionDisplay } from '../engine/billingClient';
import { AuxBgmConfigMenu } from './AuxBgmConfigMenu';
import { GlobalAiStatusDropdown } from './GlobalAiStatusDropdown';
import { RecentProjectItem, formatRecentDuration, formatRecentTime } from '../engine/recentProjects';
import {
  AI_FEATURES_CATALOG,
  AI_PROVIDERS_CATALOG,
  AiPlatformConfig,
  AiProviderId,
  hasProviderCredentials,
  isFeatureUsingProvider,
  toggleFeatureForProvider,
} from '../engine/aiPlatformConfig';

export const PLAYBACK_RATES = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0] as const;

function formatClockTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface TopStudioBarProps {
  state: PodcastProjectState;
  isHomeScreen?: boolean;
  isNewProjectLanding?: boolean;
  isDirty: boolean;
  savedDurationSec: number;
  isPlaying: boolean;
  autoSaveEnabled?: boolean;
  autoSaveIntervalSec?: number;
  lastAutoSavedAt?: number | null;
  onToggleAutoSave?: () => void;
  onChangeAutoSaveInterval?: (sec: number) => void;
  onRenameProjectTitle: (newTitle: string) => void;
  onNewEmptyProject: () => void;
  onOpenProjectFile: () => void;
  recentProjects?: RecentProjectItem[];
  onOpenRecentProject?: (filePath: string) => void;
  onClearRecentProjects?: () => void;
  onSaveProjectFile: (saveAs?: boolean) => void;
  onRegisterFileAssociation?: () => void;
  onSetWorkspaceLayout: (mode: WorkspaceLayoutMode) => void;
  onToggleRecordingMode: () => void;
  onCycleAutoSolo: () => void;
  onToggleLoudness: () => void;
  onCycleDeClick: () => void;
  onToggleStripSilence: () => void;
  onChangeStripSilenceParams?: (avgTargetSec: number, jitterSec: number) => void;
  onToggleCutPrerollEnabled?: () => void;
  onTogglePauseCutJumpEnabled?: () => void;
  onToggleFreeCutBlankPrerollEnabled?: () => void;
  onChangeCutPrerollSec?: (sec: number) => void;
  onToggleAutoCruise?: () => void;
  onChangeAutoCruiseDelaySec?: (sec: number) => void;
  onChangeAutoCruiseTargetRate?: (rate: number) => void;
  onTogglePlay: () => void;
  onChangePlaybackRate?: (rate: number) => void;
  onOpenImportModal: () => void;
  onQuickExportAudio: () => void;
  onOpenShownotes?: () => void;
  leftPaneCollapsed?: boolean;
  rightPaneCollapsed?: boolean;
  onToggleLeftPane?: () => void;
  onToggleRightPane?: () => void;
  speakerDeckPosition?: 'top' | 'bottom';
  onChangeSpeakerDeckPosition?: (pos: 'top' | 'bottom') => void;
  onOpenShortcuts?: () => void;
  onOpenGlobalAuxLibrary?: (slot?: AuxAudioSlot) => void;
  onOpenIntroEditor?: () => void;
  onOpenDepGuide?: () => void;
  onOpenAiPlatform?: () => void;
  appVersion?: string;
  availableUpdateVersion?: string | null;
  onOpenAppUpdate?: () => void;
  isAiUsagePageOpen?: boolean;
  onOpenAiUsagePage?: () => void;
  aiPlatformConfig?: AiPlatformConfig;
  allowByok?: boolean;
  onSaveAiPlatformConfig?: (nextConfig: AiPlatformConfig) => void | Promise<void>;
  aiConfiguredCount?: number;
  accountSession?: AccountAuthSession | null;
  walletBalancePoints?: number | null;
  pointsDiscount?: number;
  walletTransactions?: PointTransaction[];
  subscriptionTier?: 'free' | 'pro' | 'studio' | 'dev';
  subscriptionPeriodEnd?: string;
  subscriptionStatus?: 'active' | 'expired';
  onOpenAccountLogin?: () => void;
  onImportBgm?: (slot: AuxAudioSlot) => void;
  onToggleBgmEnabled?: (slot: AuxAudioSlot) => void;
  onRemoveBgm?: (slot: AuxAudioSlot) => void;
  onSaveSlotToGlobalLibrary?: (slot: AuxAudioSlot) => void;
  onUpdateState?: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onNotify?: (msg: string) => void;
}

export const TopStudioBar: React.FC<TopStudioBarProps> = React.memo(({
  state,
  isHomeScreen = false,
  isNewProjectLanding = false,
  isDirty,
  savedDurationSec,
  isPlaying,
  autoSaveEnabled = true,
  autoSaveIntervalSec = 60,
  lastAutoSavedAt = null,
  onToggleAutoSave,
  onChangeAutoSaveInterval,
  onRenameProjectTitle,
  onNewEmptyProject,
  onOpenProjectFile,
  recentProjects = [],
  onOpenRecentProject,
  onClearRecentProjects,
  onSaveProjectFile,
  onRegisterFileAssociation,
  onSetWorkspaceLayout,
  onToggleRecordingMode,
  onCycleAutoSolo,
  onToggleLoudness,
  onCycleDeClick,
  onToggleStripSilence,
  onChangeStripSilenceParams,
  onToggleCutPrerollEnabled,
  onTogglePauseCutJumpEnabled,
  onToggleFreeCutBlankPrerollEnabled,
  onChangeCutPrerollSec,
  onToggleAutoCruise,
  onChangeAutoCruiseDelaySec,
  onChangeAutoCruiseTargetRate,
  onTogglePlay,
  onOpenImportModal,
  onQuickExportAudio,
  onOpenShownotes,
  leftPaneCollapsed = false,
  rightPaneCollapsed = false,
  onToggleLeftPane,
  onToggleRightPane,
  speakerDeckPosition = 'top',
  onChangeSpeakerDeckPosition,
  onOpenShortcuts,
  onOpenGlobalAuxLibrary,
  onOpenIntroEditor,
  onOpenDepGuide,
  onOpenAiPlatform,
  appVersion,
  availableUpdateVersion,
  onOpenAppUpdate,
  isAiUsagePageOpen = false,
  onOpenAiUsagePage,
  aiPlatformConfig,
  allowByok,
  onSaveAiPlatformConfig,
  aiConfiguredCount = 0,
  accountSession = null,
  walletBalancePoints = null,
  pointsDiscount = 1.0,
  walletTransactions = [],
  subscriptionTier = 'free',
  subscriptionPeriodEnd = '',
  subscriptionStatus,
  onOpenAccountLogin,
  onImportBgm,
  onToggleBgmEnabled,
  onRemoveBgm,
  onSaveSlotToGlobalLibrary,
  onUpdateState,
  onNotify,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(state.projectTitle);
  const [openMenu, setOpenMenu] = useState<'file' | 'edit' | 'view' | 'tools' | null>(null);
  const [toolsSubAuxOpen, setToolsSubAuxOpen] = useState(false);
  const [toolsSubAiOpen, setToolsSubAiOpen] = useState(false);
  const menuBarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const hasContent = state.tracks.length > 0;
  const layoutMode = state.workspaceLayout ?? 'multitrack';
  const isPlanView = layoutMode === 'plan';
  const liveSnap = useLiveSession();
  const isLiveActive = liveSnap.phase === 'recording' || liveSnap.phase === 'paused';
  const subDisplay = formatSubscriptionDisplay({
    tier: subscriptionTier,
    periodEnd: subscriptionPeriodEnd,
    status: subscriptionStatus,
  });

  const soloLabel =
    state.autoSoloMode === 'natural_ducking'
      ? `非主讲抑回声降噪 (${state.duckAttenuationDb}dB)`
      : state.autoSoloMode === 'hard_mute'
      ? '主发言强力避让'
      : '抑回声降噪: 关';

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== state.projectTitle) {
      onRenameProjectTitle(trimmed);
    }
    setEditingTitle(false);
  };

  return (
    <header
      data-tauri-drag-region
      className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-zinc-900/95 border-b border-zinc-800 select-none"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <img src="/icon.svg" alt="声裁" className="w-4 h-4 rounded shrink-0 shadow-sm" />

          {/* 桌面应用菜单栏：文件 (File) | 编辑 (Edit) | 视图 (View) */}
          <nav ref={menuBarRef} className="flex items-center gap-0.5 ml-1">
            {/* File 菜单 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
                onMouseEnter={() => {
                  if (openMenu && openMenu !== 'file') setOpenMenu('file');
                }}
                className={`px-2 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  openMenu === 'file'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-zinc-800/60'
                }`}
              >
                文件
              </button>

              {openMenu === 'file' && (
                <div className="absolute left-0 mt-1 w-64 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-1.5 z-50 text-xs backdrop-blur-md space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onNewEmptyProject();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <FilePlus2 className="w-3.5 h-3.5 text-zinc-400" />
                      <span>新建空白工程</span>
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500">⌘N</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onOpenProjectFile();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
                      <span>打开工程...</span>
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500">⌘O</span>
                  </button>

                  {/* 最近打开的工程 */}
                  <div className="relative group/recents">
                    <button
                      type="button"
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <History className="w-3.5 h-3.5 text-indigo-400" />
                        <span>最近打开的工程</span>
                      </span>
                      <span className="text-[10px] text-zinc-500 flex items-center gap-1">
                        <span>{recentProjects.length > 0 ? `${recentProjects.length}个` : '空'}</span>
                        <ChevronRight className="w-3 h-3 text-zinc-500" />
                      </span>
                    </button>

                    {/* 二级悬浮面板 */}
                    <div className="hidden group-hover/recents:block absolute left-full top-0 ml-1 w-72 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-1.5 z-50 text-xs backdrop-blur-md space-y-1">
                      <div className="px-2 py-1 text-[10px] font-bold text-zinc-400 uppercase tracking-wider border-b border-zinc-800 flex items-center justify-between">
                        <span>近期工程文件</span>
                        {recentProjects.length > 0 && onClearRecentProjects && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onClearRecentProjects();
                            }}
                            className="text-[10px] text-red-400 hover:text-red-300 cursor-pointer font-normal"
                          >
                            清空记录
                          </button>
                        )}
                      </div>

                      <div className="max-h-64 overflow-y-auto space-y-0.5">
                        {recentProjects.length === 0 ? (
                          <div className="py-4 text-center text-zinc-500 text-[11px]">
                            暂无近期打开记录
                          </div>
                        ) : (
                          recentProjects.map((item) => (
                            <button
                              key={item.filePath}
                              type="button"
                              onClick={() => {
                                setOpenMenu(null);
                                onOpenRecentProject?.(item.filePath);
                              }}
                              className="w-full px-2 py-1.5 rounded-lg hover:bg-zinc-800 text-left transition flex items-start justify-between gap-1 group/item cursor-pointer"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-semibold text-zinc-200 truncate group-hover/item:text-indigo-300">
                                    {item.title}
                                  </span>
                                  {formatRecentDuration(item.durationSec) && (
                                    <span className="text-[10px] px-1 py-0.2 rounded bg-zinc-800 text-zinc-300 border border-zinc-700/70 font-mono shrink-0">
                                      {formatRecentDuration(item.durationSec)}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-zinc-500 truncate font-mono">
                                  {item.filePath}
                                </div>
                              </div>
                              <span className="text-[10px] text-zinc-500 shrink-0 mt-0.5 font-mono">
                                {formatRecentTime(item.lastOpenedAt)}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="my-1 border-t border-zinc-800" />

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onOpenImportModal();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <FolderPlus className="w-3.5 h-3.5 text-blue-400" />
                      <span>导入音频与 AI 识别...</span>
                    </span>
                  </button>

                  <div className="my-1 border-t border-zinc-800" />

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSaveProjectFile(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <Save className="w-3.5 h-3.5 text-emerald-400" />
                      <span>保存</span>
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500">⌘S</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSaveProjectFile(true);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <Save className="w-3.5 h-3.5 text-zinc-400" />
                      <span>另存为...</span>
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500">⇧⌘S</span>
                  </button>

                  <button
                    type="button"
                    disabled={!hasContent}
                    onClick={() => {
                      setOpenMenu(null);
                      onQuickExportAudio();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-200 flex items-center justify-between cursor-pointer transition"
                  >
                    <span className="flex items-center gap-2">
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>导出 MP3 成片 (-16 LUFS)</span>
                    </span>
                    <span className="text-[10px] font-mono text-zinc-500">⌘E</span>
                  </button>

                  {onRegisterFileAssociation && (
                    <>
                      <div className="my-1 border-t border-zinc-800" />
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onRegisterFileAssociation();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition text-left"
                      >
                        <span className="flex items-center gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-indigo-400" />
                          <span>注册 .podcraft 打开方式</span>
                        </span>
                        <span className="text-[10px] text-zinc-500">双击直达</span>
                      </button>
                    </>
                  )}

                  {onToggleAutoSave && (
                    <>
                      <div className="my-1 border-t border-zinc-800" />
                      <div className="px-2.5 py-2 rounded-lg bg-zinc-950/60 border border-zinc-800/80 text-[11px]">
                        <div className="flex items-center justify-between gap-1">
                          <span className="flex items-center gap-1.5 text-zinc-300">
                            <Clock
                              className={`w-3.5 h-3.5 ${
                                autoSaveEnabled ? 'text-emerald-400' : 'text-zinc-500'
                              }`}
                            />
                            <span>定时自动保存</span>
                          </span>
                          <button
                            type="button"
                            onClick={onToggleAutoSave}
                            className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                              autoSaveEnabled
                                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                                : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                            }`}
                          >
                            {autoSaveEnabled ? '已开启' : '已关闭'}
                          </button>
                        </div>
                        {autoSaveEnabled && onChangeAutoSaveInterval && (
                          <div className="mt-1.5 pt-1.5 border-t border-zinc-800/80 flex items-center justify-between text-[10px]">
                            <span className="text-zinc-500">间隔:</span>
                            <div className="flex items-center gap-1">
                              {[
                                { label: '30s', sec: 30 },
                                { label: '1分', sec: 60 },
                                { label: '2分', sec: 120 },
                                { label: '5分', sec: 300 },
                              ].map((item) => (
                                <button
                                  key={item.sec}
                                  type="button"
                                  onClick={() => onChangeAutoSaveInterval(item.sec)}
                                  className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                    autoSaveIntervalSec === item.sec
                                      ? 'bg-emerald-500/25 border border-emerald-500/60 text-emerald-200 font-medium'
                                      : 'bg-zinc-800/80 border border-zinc-700/60 text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Edit 菜单：剪辑策略与音频处理 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setToolsSubAuxOpen(false);
                  setOpenMenu(openMenu === 'edit' ? null : 'edit');
                }}
                onMouseEnter={() => {
                  if (openMenu && openMenu !== 'edit') {
                    setToolsSubAuxOpen(false);
                    setOpenMenu('edit');
                  }
                }}
                className={`px-2 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  openMenu === 'edit'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-zinc-800/60'
                }`}
              >
                编辑
              </button>

              {openMenu === 'edit' && (
                <div className="absolute left-0 mt-1 w-80 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-2 z-50 text-xs backdrop-blur-md space-y-2 max-h-[85vh] overflow-y-auto">
                  {/* 分组一：智能剪辑与审听 */}
                  <div className="space-y-1">
                    <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                      <span>✂️</span>
                      <span>智能剪辑与审听</span>
                    </div>

                    <div className="w-full px-2 py-1.5 rounded-lg bg-zinc-950/40 border border-zinc-800/80 text-xs text-zinc-200 space-y-1.5">
                      <button
                        type="button"
                        onClick={onToggleStripSilence}
                        disabled={!hasContent}
                        className="w-full hover:bg-zinc-800/70 rounded px-1 py-0.5 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between gap-2 cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2">
                          <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                          <span>智能缩短空白</span>
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[11px] ${
                            state.stripSilenceEnabled
                              ? 'border-purple-500/45 bg-purple-500/15 text-purple-300'
                              : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                          }`}
                        >
                          {state.stripSilenceEnabled ? '开' : '关'}
                        </span>
                      </button>
                      {onChangeStripSilenceParams && (() => {
                        const avgSec = state.stripSilenceTargetSec ?? 0.45;
                        const jitterSec = state.stripSilenceJitterSec ?? 0.15;
                        const minBound = Math.max(0.05, avgSec - jitterSec).toFixed(2);
                        const maxBound = (avgSec + jitterSec).toFixed(2);
                        return (
                          <div className="pt-1 border-t border-zinc-800/60 space-y-1 text-[10px] text-zinc-400">
                            <div className="flex items-center justify-between gap-2">
                              <span>平均间隔 (s)</span>
                              <input
                                type="number"
                                min={0.05}
                                max={3.0}
                                step={0.05}
                                value={avgSec}
                                onChange={(e) => {
                                  const next = parseFloat(e.target.value);
                                  if (Number.isFinite(next)) {
                                    onChangeStripSilenceParams(next, jitterSec);
                                  }
                                }}
                                className="w-16 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-right focus:outline-none focus:border-purple-400"
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span title={`实际保留停顿在 ${minBound}s ~ ${maxBound}s 之间随机波动`}>
                                上下波动 (±s)
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span className="text-[9px] text-zinc-500 font-mono">
                                  {minBound}~{maxBound}s
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  max={1.5}
                                  step={0.05}
                                  value={jitterSec}
                                  onChange={(e) => {
                                    const next = parseFloat(e.target.value);
                                    if (Number.isFinite(next)) {
                                      onChangeStripSilenceParams(avgSec, next);
                                    }
                                  }}
                                  className="w-16 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-right focus:outline-none focus:border-purple-400"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>

                    {onToggleCutPrerollEnabled && (() => {
                      const autoListenEnabled = state.cutPrerollEnabled ?? true;
                      const pauseJumpEnabled = state.pauseCutJumpEnabled ?? true;
                      const freeBlankJumpEnabled = state.freeCutBlankPrerollEnabled ?? false;
                      return (
                        <div className="w-full px-2 py-1.5 rounded-lg bg-zinc-950/40 border border-zinc-800/80 text-xs text-zinc-200 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={onToggleCutPrerollEnabled}
                              title="剪辑/删除后自动向前倒退指定秒数并播放接缝；吸附剪辑默认均回跳（快捷键: R）"
                              className="flex items-center gap-2 cursor-pointer flex-1 text-left"
                            >
                              <RotateCcw
                                className={`w-3.5 h-3.5 ${
                                  autoListenEnabled ? 'text-amber-400' : 'text-zinc-500'
                                }`}
                              />
                              <span>剪辑自动回听</span>
                              <kbd className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-400">
                                R
                              </kbd>
                            </button>
                            <button
                              type="button"
                              onClick={onToggleCutPrerollEnabled}
                              className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                autoListenEnabled
                                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                                  : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {autoListenEnabled ? `${state.cutPrerollSec ?? 1}s 开启` : '已关闭'}
                            </button>
                          </div>
                          {autoListenEnabled && onChangeCutPrerollSec && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span>回听时长:</span>
                              <div className="flex items-center gap-1">
                                {[0.5, 1, 2, 3, 5].map((sec) => (
                                  <button
                                    key={sec}
                                    type="button"
                                    onClick={() => onChangeCutPrerollSec(sec)}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      Math.abs((state.cutPrerollSec ?? 1) - sec) < 0.1
                                        ? 'bg-amber-500/25 border border-amber-500/60 text-amber-200 font-medium'
                                        : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {sec}s
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                          {onTogglePauseCutJumpEnabled && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span title="暂停状态下执行剪辑后，是否向前倒退回跳并自动播放">
                                暂停时回跳
                              </span>
                              <button
                                type="button"
                                onClick={onTogglePauseCutJumpEnabled}
                                className={`px-1.5 py-0.5 rounded border cursor-pointer transition ${
                                  pauseJumpEnabled
                                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                                    : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                                }`}
                              >
                                {pauseJumpEnabled ? '开' : '关'}
                              </button>
                            </div>
                          )}
                          {onToggleFreeCutBlankPrerollEnabled && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span title="自由模式下切除纯空白是否回跳；吸附剪辑默认都要回跳">
                                自由剪辑空白回跳
                              </span>
                              <button
                                type="button"
                                onClick={onToggleFreeCutBlankPrerollEnabled}
                                className={`px-1.5 py-0.5 rounded border cursor-pointer transition ${
                                  freeBlankJumpEnabled
                                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                                    : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                                }`}
                              >
                                {freeBlankJumpEnabled ? '开' : '关（吸附必回跳）'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* 波形选区模式 + N 快捷键 */}
                    {onUpdateState && (() => {
                      const selMode = state.waveformSelectionMode ?? 'snap';
                      return (
                        <div className="w-full px-2 py-1.5 rounded-lg bg-zinc-950/40 border border-zinc-800/80 text-xs text-zinc-200 flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            <Sliders className="w-3.5 h-3.5 text-sky-400" />
                            <span>波形选区模式</span>
                            <kbd className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-400">
                              N
                            </kbd>
                          </span>
                          <div className="flex items-center gap-1">
                            {(
                              [
                                { id: 'snap', label: '吸附文字' },
                                { id: 'free', label: '自由选区' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() =>
                                  onUpdateState((p) => ({ ...p, waveformSelectionMode: opt.id }))
                                }
                                className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                  selMode === opt.id
                                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-200 font-medium'
                                    : 'border-zinc-700 bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })()}

                    {/* 自动挡扫听 + \ 快捷键 */}
                    {onToggleAutoCruise && (() => {
                      const enabled = Boolean(state.autoCruiseEnabled);
                      const delaySec = state.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC;
                      const targetRate =
                        state.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE;
                      return (
                        <div className="w-full px-2 py-1.5 rounded-lg bg-zinc-950/40 border border-zinc-800/80 text-xs text-zinc-200 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={onToggleAutoCruise}
                              className="flex items-center gap-2 cursor-pointer flex-1 text-left"
                            >
                              <Zap
                                className={`w-3.5 h-3.5 ${
                                  enabled ? 'text-emerald-400' : 'text-zinc-500'
                                }`}
                              />
                              <span>倍速扫听</span>
                              <kbd className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-400">
                                \
                              </kbd>
                            </button>
                            <button
                              type="button"
                              onClick={onToggleAutoCruise}
                              className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                enabled
                                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                                  : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {enabled
                                ? `${delaySec <= 0 ? '全程 ' : `${delaySec}s→`}${targetRate}x`
                                : '已关闭'}
                            </button>
                          </div>
                          {onChangeAutoCruiseDelaySec && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span>触发时长:</span>
                              <div className="flex items-center gap-1">
                                {AUTO_CRUISE_DELAY_OPTIONS.map((sec) => (
                                  <button
                                    key={sec}
                                    type="button"
                                    title={sec === 0 ? '0s 不延迟，全程按目标倍速播放' : `连续播放 ${sec}s 后自动加速`}
                                    onClick={() => onChangeAutoCruiseDelaySec(sec)}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      Math.abs(delaySec - sec) < 0.05
                                        ? 'bg-emerald-500/25 border border-emerald-500/60 text-emerald-200 font-medium'
                                        : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {sec}s
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                          {onChangeAutoCruiseTargetRate && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span>目标倍速:</span>
                              <div className="flex items-center gap-1">
                                {AUTO_CRUISE_TARGET_RATE_OPTIONS.map((rate) => (
                                  <button
                                    key={rate}
                                    type="button"
                                    onClick={() => onChangeAutoCruiseTargetRate(rate)}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      Math.abs(targetRate - rate) < 0.02
                                        ? 'bg-amber-500/25 border border-amber-500/60 text-amber-200 font-medium'
                                        : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {rate}x
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* 播放自动滚动参数设置 */}
                    {onUpdateState && (() => {
                      const scrollMode: WaveformAutoScrollMode =
                        state.autoScrollMode ?? 'half_page';
                      const triggerPct = state.autoScrollTriggerPct ?? 82;
                      const landingPct = state.autoScrollLandingPct ?? 30;
                      const smoothMs = state.autoScrollSmoothMs ?? 280;
                      const editHoldEnabled = state.autoScrollEditHoldEnabled !== false;
                      const lookbackSec = state.autoScrollLookbackSec ?? 2.5;
                      return (
                        <div className="w-full px-2 py-1.5 rounded-lg bg-zinc-950/40 border border-zinc-800/80 text-xs text-zinc-200 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5">
                              <LocateFixed className="w-3.5 h-3.5 text-indigo-400" />
                              <span>播放自动滚动</span>
                            </span>
                            <div className="flex items-center gap-1">
                              {(
                                [
                                  { id: 'half_page', label: '半屏' },
                                  { id: 'full_page', label: '整屏' },
                                  { id: 'continuous', label: '连续' },
                                  { id: 'off', label: '关' },
                                ] as const
                              ).map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() =>
                                    onUpdateState((p) => ({ ...p, autoScrollMode: m.id }))
                                  }
                                  className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                    scrollMode === m.id
                                      ? 'border-indigo-500/60 bg-indigo-500/25 text-indigo-200 font-medium'
                                      : 'border-zinc-700 bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {m.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          {scrollMode === 'half_page' && (
                            <>
                              <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                                <span>触发位置:</span>
                                <div className="flex items-center gap-1">
                                  {[75, 82, 88].map((pct) => (
                                    <button
                                      key={pct}
                                      type="button"
                                      onClick={() =>
                                        onUpdateState((p) => ({
                                          ...p,
                                          autoScrollTriggerPct: pct,
                                        }))
                                      }
                                      className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                        triggerPct === pct
                                          ? 'bg-indigo-500/25 border border-indigo-500/60 text-indigo-200 font-medium'
                                          : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                      }`}
                                    >
                                      {pct}%
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                                <span>滚动落点:</span>
                                <div className="flex items-center gap-1">
                                  {[20, 30, 38].map((pct) => (
                                    <button
                                      key={pct}
                                      type="button"
                                      onClick={() =>
                                        onUpdateState((p) => ({
                                          ...p,
                                          autoScrollLandingPct: pct,
                                        }))
                                      }
                                      className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                        landingPct === pct
                                          ? 'bg-indigo-500/25 border border-indigo-500/60 text-indigo-200 font-medium'
                                          : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                      }`}
                                    >
                                      {pct}%
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </>
                          )}

                          {(scrollMode === 'half_page' || scrollMode === 'full_page') && (
                            <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                              <span>平滑时长:</span>
                              <div className="flex items-center gap-1">
                                {[
                                  { ms: 0, label: '瞬切' },
                                  { ms: 180, label: '180ms' },
                                  { ms: 280, label: '280ms' },
                                  { ms: 420, label: '420ms' },
                                ].map((opt) => (
                                  <button
                                    key={opt.ms}
                                    type="button"
                                    onClick={() =>
                                      onUpdateState((p) => ({
                                        ...p,
                                        autoScrollSmoothMs: opt.ms,
                                      }))
                                    }
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      smoothMs === opt.ms
                                        ? 'bg-indigo-500/25 border border-indigo-500/60 text-indigo-200 font-medium'
                                        : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {scrollMode !== 'off' && (
                            <>
                              <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                                <span title="翻页或跟随后游标左侧最少保留的听觉反应回看秒数，防止高倍精剪时刚听过的剪辑点被切出屏幕">
                                  左侧回看留白:
                                </span>
                                <div className="flex items-center gap-1">
                                  {[
                                    { sec: 0, label: '关' },
                                    { sec: 2, label: '2s' },
                                    { sec: 2.5, label: '2.5s' },
                                    { sec: 4, label: '4s' },
                                  ].map((opt) => (
                                    <button
                                      key={opt.sec}
                                      type="button"
                                      onClick={() =>
                                        onUpdateState((p) => ({
                                          ...p,
                                          autoScrollLookbackSec: opt.sec,
                                        }))
                                      }
                                      className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                        Math.abs(lookbackSec - opt.sec) < 0.05
                                          ? 'bg-indigo-500/25 border border-indigo-500/60 text-indigo-200 font-medium'
                                          : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1 border-t border-zinc-800/60">
                                <span title="播放中检测到鼠标瞄准波形/发言块、存在选区或手动滚轮回看时暂停自动滑动，防止剪辑点突然滑走">
                                  防滑走保护:
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateState((p) => ({
                                      ...p,
                                      autoScrollEditHoldEnabled: !editHoldEnabled,
                                    }))
                                  }
                                  className={`px-2 py-0.5 rounded border cursor-pointer transition ${
                                    editHoldEnabled
                                      ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200 font-medium'
                                      : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {editHoldEnabled ? '已开启' : '已关闭'}
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div className="border-t border-zinc-800/80 my-1" />

                  {/* 分组二：声学校准与母带处理 */}
                  <div className="space-y-1">
                    <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                      <span>🎚️</span>
                      <span>声学校准与母带处理</span>
                    </div>

                    <button
                      type="button"
                      onClick={onToggleRecordingMode}
                      title="同屋模式默认各轨等长 0ms 免校准直通；异地模式按合并参考轨执行 GCC-PHAT 互相关偏移校准"
                      className="w-full px-2 py-1.5 rounded-lg hover:bg-zinc-800/90 flex items-center justify-between gap-2 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        {state.recordingMode === 'same_room_sync' ? (
                          <Home className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Radio className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span>录音校准模式</span>
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300">
                        {state.recordingMode === 'same_room_sync' ? '同屋 0ms' : '多设备校准'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={onCycleAutoSolo}
                      title="主发言避让：强力模式下，波形相似的大音量串音仅保留单人，不同发言保留并标记待决策"
                      className="w-full px-2 py-1.5 rounded-lg hover:bg-zinc-800/90 flex items-center justify-between gap-2 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Sliders className="w-3.5 h-3.5 text-emerald-400" />
                        <span>非主讲抑回声</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[11px] ${
                          state.autoSoloMode !== 'off'
                            ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                            : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {soloLabel}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={onToggleLoudness}
                      className="w-full px-2 py-1.5 rounded-lg hover:bg-zinc-800/90 flex items-center justify-between gap-2 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Volume2 className="w-3.5 h-3.5 text-blue-400" />
                        <span>广播级响度标准化</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[11px] ${
                          state.loudnessAligned
                            ? 'border-blue-500/45 bg-blue-500/15 text-blue-300'
                            : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {state.loudnessAligned ? '-16 LUFS' : '关'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={onCycleDeClick}
                      title="实时审听与导出 MP3 自动抑制唇齿口水音、咂嘴瞬态与气口粘连杂音"
                      className="w-full px-2 py-1.5 rounded-lg hover:bg-zinc-800/90 flex items-center justify-between gap-2 text-xs text-zinc-200 cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Droplets className="w-3.5 h-3.5 text-teal-400" />
                        <span>去除口水音滤波</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[11px] ${
                          state.deClickEnabled
                            ? state.deClickStrength === 'strong'
                              ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-200'
                              : 'border-teal-500/45 bg-teal-500/15 text-teal-300'
                            : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {state.deClickEnabled
                          ? state.deClickStrength === 'strong'
                            ? '强力'
                            : '标准'
                          : '关'}
                      </span>
                    </button>
                  </div>

                  {onOpenShortcuts && (
                    <>
                      <div className="border-t border-zinc-800/80 my-1" />
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onOpenShortcuts();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2">
                          <Keyboard className="w-3.5 h-3.5 text-blue-400" />
                          <span>快捷键说明...</span>
                        </span>
                        <span className="text-[11px] font-mono text-zinc-500">?</span>
                      </button>
                    </>
                  )}
                  {/* 分组三：剪辑快捷键速查 */}
                  <div className="border-t border-zinc-800/80 my-1" />
                  <div className="space-y-1 px-2 py-1">
                    <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                      <span className="flex items-center gap-1">
                        <Keyboard className="w-3 h-3 text-zinc-400" />
                        <span>剪辑快捷键速查</span>
                      </span>
                      {onOpenShortcuts && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            onOpenShortcuts();
                          }}
                          className="text-[10px] font-normal normal-case text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          全部 (?)
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] text-zinc-400">
                      <div className="flex items-center justify-between">
                        <span>播放 / 暂停</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">Space / K</kbd>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>单轨静音 / 删词</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">Delete</kbd>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>全轨波纹切除</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">⌘⇧Del</kbd>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>哔声消音</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">B</kbd>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>减速 / 加速</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">[ / ]</kbd>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>撤销编辑</span>
                        <kbd className="px-1 rounded bg-zinc-800 border border-zinc-700 font-mono text-zinc-300">⌘Z</kbd>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* View 菜单：工作区模式与面板布局 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setToolsSubAuxOpen(false);
                  setOpenMenu(openMenu === 'view' ? null : 'view');
                }}
                onMouseEnter={() => {
                  if (openMenu && openMenu !== 'view') {
                    setToolsSubAuxOpen(false);
                    setOpenMenu('view');
                  }
                }}
                className={`px-2 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  openMenu === 'view'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-zinc-800/60'
                }`}
              >
                视图
              </button>

              {openMenu === 'view' && (
                <div className="absolute left-0 mt-1 w-68 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-1.5 z-50 text-xs backdrop-blur-md space-y-0.5">
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    工作区模式
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSetWorkspaceLayout('record');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between cursor-pointer transition ${
                      layoutMode === 'record'
                        ? 'bg-rose-500/15 text-rose-300 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>🎙️</span>
                      <span>录制视图</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-zinc-500">⌥ 5</span>
                      {layoutMode === 'record' && (
                        <Check className="w-3.5 h-3.5 text-rose-400" />
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSetWorkspaceLayout('transcript');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between cursor-pointer transition ${
                      layoutMode === 'transcript'
                        ? 'bg-blue-500/15 text-blue-300 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>📝</span>
                      <span>文稿</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-zinc-500">⌥ 2</span>
                      {layoutMode === 'transcript' && (
                        <Check className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSetWorkspaceLayout('multitrack');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between cursor-pointer transition ${
                      layoutMode === 'multitrack'
                        ? 'bg-emerald-500/15 text-emerald-300 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>🎛️</span>
                      <span>音轨主视图</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-zinc-500">⌥ 1</span>
                      {layoutMode === 'multitrack' && (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSetWorkspaceLayout('intro');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between cursor-pointer transition ${
                      layoutMode === 'intro'
                        ? 'bg-purple-500/15 text-purple-300 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>🎬</span>
                      <span>片头视图</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-zinc-500">⌥ 3</span>
                      {layoutMode === 'intro' && (
                        <Check className="w-3.5 h-3.5 text-purple-400" />
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onSetWorkspaceLayout('outro');
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between cursor-pointer transition ${
                      layoutMode === 'outro'
                        ? 'bg-emerald-500/15 text-emerald-300 font-medium'
                        : 'hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>🎵</span>
                      <span>片尾视图</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-zinc-500">⌥ 4</span>
                      {layoutMode === 'outro' && (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                    </div>
                  </button>

                  <div className="my-1 border-t border-zinc-800" />

                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    音轨区布局设置
                  </div>

                  {onChangeSpeakerDeckPosition && (
                    <div className="px-2 py-1.5 rounded-lg bg-zinc-950/60 border border-zinc-800/80 flex items-center justify-between gap-2">
                      <span className="text-zinc-300 text-[11px]">发言块位置</span>
                      <div className="inline-flex items-center rounded-md bg-zinc-900 border border-zinc-800 p-0.5 gap-0.5">
                        <button
                          type="button"
                          onClick={() => onChangeSpeakerDeckPosition('top')}
                          className={`px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1 cursor-pointer transition ${
                            speakerDeckPosition === 'top'
                              ? 'bg-blue-600 text-white font-medium'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <PanelTop className="w-3 h-3" />
                          <span>上方</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onChangeSpeakerDeckPosition('bottom')}
                          className={`px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1 cursor-pointer transition ${
                            speakerDeckPosition === 'bottom'
                              ? 'bg-blue-600 text-white font-medium'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <PanelBottom className="w-3 h-3" />
                          <span>下方</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {onToggleLeftPane && (
                    <button
                      type="button"
                      disabled={!hasContent || layoutMode === 'transcript'}
                      onClick={() => {
                        setOpenMenu(null);
                        onToggleLeftPane();
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-zinc-200 flex items-center justify-between cursor-pointer transition ${
                        !hasContent || layoutMode === 'transcript'
                          ? 'opacity-40 cursor-not-allowed text-zinc-500'
                          : 'hover:bg-zinc-800'
                      }`}
                      title={layoutMode === 'transcript' ? '文稿模式下已全宽替换左右侧边栏' : undefined}
                    >
                      <span className="flex items-center gap-2">
                        <PanelLeft className="w-3.5 h-3.5 text-zinc-400" />
                        <span>左侧音轨栏</span>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono text-zinc-500">⌘ [</span>
                        {layoutMode === 'transcript' ? (
                          <span className="text-[10px] text-zinc-500">文稿全宽</span>
                        ) : hasContent && !leftPaneCollapsed ? (
                          <span className="text-[10px] text-emerald-400 font-medium">显示</span>
                        ) : (
                          <span className="text-[10px] text-zinc-500">隐藏</span>
                        )}
                      </div>
                    </button>
                  )}

                  {onToggleRightPane && (
                    <button
                      type="button"
                      disabled={!hasContent || layoutMode === 'transcript'}
                      onClick={() => {
                        setOpenMenu(null);
                        onToggleRightPane();
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-zinc-200 flex items-center justify-between cursor-pointer transition ${
                        !hasContent || layoutMode === 'transcript'
                          ? 'opacity-40 cursor-not-allowed text-zinc-500'
                          : 'hover:bg-zinc-800'
                      }`}
                      title={layoutMode === 'transcript' ? '文稿模式下已全宽替换左右侧边栏' : undefined}
                    >
                      <span className="flex items-center gap-2">
                        <PanelRight className="w-3.5 h-3.5 text-zinc-400" />
                        <span>右侧 AI 工作台</span>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono text-zinc-500">⌘ ]</span>
                        {layoutMode === 'transcript' ? (
                          <span className="text-[10px] text-zinc-500">文稿全宽</span>
                        ) : hasContent && !rightPaneCollapsed ? (
                          <span className="text-[10px] text-emerald-400 font-medium">显示</span>
                        ) : (
                          <span className="text-[10px] text-zinc-500">隐藏</span>
                        )}
                      </div>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 工具菜单：折叠低频片头配置、素材库与引擎环境 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setToolsSubAuxOpen(false);
                  setToolsSubAiOpen(false);
                  setOpenMenu(openMenu === 'tools' ? null : 'tools');
                }}
                onMouseEnter={() => {
                  if (openMenu && openMenu !== 'tools') {
                    setToolsSubAuxOpen(false);
                    setToolsSubAiOpen(false);
                    setOpenMenu('tools');
                  }
                }}
                className={`px-2 py-1 rounded-md text-xs font-medium transition cursor-pointer flex items-center gap-1.5 ${
                  openMenu === 'tools'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-300 hover:text-white hover:bg-zinc-800/60'
                }`}
              >
                <span>工具</span>
              </button>

              {openMenu === 'tools' && (
                <div className="absolute left-0 mt-1 w-72 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-1.5 z-50 text-xs backdrop-blur-md space-y-0.5">
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    片头口播与素材管理
                  </div>

                  {/* 二级面板：片头口播与 BGM */}
                  <div
                    className="relative"
                    onMouseEnter={() => {
                      setToolsSubAiOpen(false);
                      setToolsSubAuxOpen(true);
                    }}
                    onMouseLeave={() => setToolsSubAuxOpen(false)}
                  >
                    <button
                      type="button"
                      onClick={() => setToolsSubAuxOpen((v) => !v)}
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Music className="w-3.5 h-3.5 text-blue-400" />
                        <span>片头口播与 BGM 设置</span>
                      </span>
                      <span className="text-[10px] text-zinc-400 flex items-center gap-1">
                        {((state.introVoiceover?.enabled ? 1 : 0) +
                          (state.introBgm?.enabled ? 1 : 0) +
                          (state.outroBgm?.enabled ? 1 : 0)) > 0 && (
                          <span className="text-blue-400">已启用</span>
                        )}
                        <ChevronRight className="w-3 h-3 text-zinc-500" />
                      </span>
                    </button>

                    {toolsSubAuxOpen && (
                      <div className="absolute left-full top-0 ml-1 z-50">
                        <AuxBgmConfigMenu
                          state={state}
                          onImportBgm={onImportBgm || (() => {})}
                          onToggleBgmEnabled={onToggleBgmEnabled || (() => {})}
                          onRemoveBgm={onRemoveBgm || (() => {})}
                          onSaveSlotToGlobalLibrary={onSaveSlotToGlobalLibrary}
                          onOpenGlobalAuxLibrary={onOpenGlobalAuxLibrary}
                          onUpdateState={onUpdateState || (() => {})}
                          onNotify={onNotify || (() => {})}
                          onClose={() => {
                            setToolsSubAuxOpen(false);
                            setOpenMenu(null);
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {onOpenIntroEditor && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenIntroEditor();
                      }}
                      title="打开独立片头多轨编辑器（移动/缩放金句、拖动口播位置、音轨段落静音、预览BGM避让）"
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-purple-500/15 text-purple-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                        <span>打开独立片头多轨编辑器</span>
                      </span>
                      {(state.coldOpenEnabled || state.introVoiceover?.enabled || state.introBgm?.enabled) && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                      )}
                    </button>
                  )}

                  {onOpenGlobalAuxLibrary && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenGlobalAuxLibrary();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 text-zinc-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Library className="w-3.5 h-3.5 text-purple-400" />
                        <span>固定口播 / 片头尾 BGM 库</span>
                      </span>
                      <span className="text-[10px] text-zinc-400">管理 →</span>
                    </button>
                  )}

                  <div className="my-1 border-t border-zinc-800" />

                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    内容交付与系统环境
                  </div>

                  {onOpenShownotes && (
                    <button
                      type="button"
                      disabled={!hasContent}
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenShownotes();
                      }}
                      title="剪辑完成后一键生成 Shownotes（含500字简介、嘉宾名片、时间轴、抽奖海报与听友福利）"
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <FileText className="w-3.5 h-3.5 text-amber-400" />
                        <span>生成 Shownotes</span>
                      </span>
                    </button>
                  )}

                  {(onOpenAiPlatform || aiPlatformConfig) && (
                    <div
                      className="relative"
                      onMouseEnter={() => {
                        setToolsSubAuxOpen(false);
                        setToolsSubAiOpen(true);
                      }}
                      onMouseLeave={() => setToolsSubAiOpen(false)}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (aiPlatformConfig) {
                            setToolsSubAiOpen((v) => !v);
                          } else if (onOpenAiPlatform) {
                            setOpenMenu(null);
                            onOpenAiPlatform();
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-emerald-500/15 text-emerald-200 flex items-center justify-between cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2">
                          <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                          <span>AI 后端快捷切换</span>
                        </span>
                        <span className="text-[10px] text-emerald-400/80 flex items-center gap-1">
                          <span>{aiConfiguredCount > 0 ? `${aiConfiguredCount} 项云端` : '本地离线'}</span>
                          <ChevronRight className="w-3 h-3 text-zinc-500" />
                        </span>
                      </button>

                      {toolsSubAiOpen && aiPlatformConfig && (
                        <div className="absolute left-full top-0 ml-1 w-80 rounded-xl border border-zinc-700/90 bg-zinc-900/98 shadow-2xl p-2.5 z-50 text-xs backdrop-blur-md space-y-2.5">
                          <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5">
                            <span className="text-[11px] font-bold text-zinc-200">
                              AI 后端快捷切换
                            </span>
                            <span className="text-[10px] text-zinc-500">统一后端密钥</span>
                          </div>

                          <div className="space-y-2">
                            {AI_FEATURES_CATALOG.map((feature) => {
                              const supportedProviders = AI_PROVIDERS_CATALOG.filter((p) =>
                                p.supportedFeatures.includes(feature.id)
                              );
                              return (
                                <div key={feature.id} className="space-y-1">
                                  <div className="text-[10px] font-medium text-zinc-400">
                                    {feature.shortLabel}
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {supportedProviders.map((prov) => {
                                      const active = isFeatureUsingProvider(
                                        aiPlatformConfig,
                                        feature.id,
                                        prov.id as AiProviderId
                                      );
                                      const shortName =
                                        prov.id === 'local_sensevoice'
                                          ? '本地离线'
                                          : prov.id === 'volcengine_doubao'
                                            ? '火山豆包'
                                            : prov.id === 'deepseek'
                                              ? 'DeepSeek'
                                              : prov.id === 'gemini'
                                                ? 'Gemini'
                                                : 'OpenAI';

                                      return (
                                        <button
                                          key={prov.id}
                                          type="button"
                                          onClick={() => {
                                            if (!onSaveAiPlatformConfig) return;
                                            const nextCfg = toggleFeatureForProvider(
                                              aiPlatformConfig,
                                              feature.id,
                                              prov.id
                                            );
                                            void onSaveAiPlatformConfig(nextCfg);
                                          }}
                                          title={`切换「${feature.shortLabel}」使用 ${prov.name}`}
                                          className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                            active
                                              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/60 font-semibold'
                                              : 'bg-zinc-800/80 text-zinc-300 border-zinc-700 hover:border-zinc-500'
                                          }`}
                                        >
                                          {shortName}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>

        {onOpenAiPlatform && (
                            <div className="pt-1.5 border-t border-zinc-800">
                              <button
                                type="button"
                                onClick={() => {
                                  setToolsSubAiOpen(false);
                                  setOpenMenu(null);
                                  onOpenAiPlatform();
                                }}
                                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-cyan-300 text-[11px] font-medium flex items-center justify-between cursor-pointer transition"
                              >
                                <span>打开 AI 后端配置（切换模型与后端）</span>
                                <span>→</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {onOpenDepGuide && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenDepGuide();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg hover:bg-cyan-500/15 text-cyan-200 flex items-center justify-between cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                        <span>AI 语音引擎与离线模型环境</span>
                      </span>
                      <span className="text-[10px] text-cyan-400/80">检测/下载 →</span>
                    </button>
                  )}

                  {onOpenAppUpdate && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenAppUpdate();
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                        availableUpdateVersion
                          ? 'bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200'
                          : 'hover:bg-zinc-800 text-zinc-200'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Rocket className={`w-3.5 h-3.5 ${availableUpdateVersion ? 'text-indigo-400' : 'text-zinc-400'}`} />
                        <span>检查客户端更新</span>
                      </span>
                      {availableUpdateVersion ? (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/30 border border-indigo-400/40 text-[10px] font-mono text-indigo-200">
                          新版本 v{availableUpdateVersion}
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-zinc-500">
                          {appVersion ? `v${appVersion}` : '检查 →'}
                        </span>
                      )}
                    </button>
                  )}

                  {onOpenAiUsagePage && (
                    <>
                      <div className="my-1 border-t border-zinc-800/80" />
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onOpenAiUsagePage();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-amber-500/15 text-amber-200 flex items-center justify-between cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2">
                          <Activity className="w-3.5 h-3.5 text-amber-400" />
                          <span>AI 用量中心（独立页面）</span>
                        </span>
                        <span className="text-[10px] text-amber-400/80">⌘⇧A</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </nav>

          {!isHomeScreen && !isNewProjectLanding && !isPlanView && (
            <>
              <div className="h-3.5 w-px bg-zinc-800 mx-1 shrink-0" />

              {isDirty ? (
                <span
                  title={state.projectFilePath ? `工程路径: ${state.projectFilePath}` : '尚未保存工程文件'}
                  className="px-2 py-0.5 text-[11px] rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-medium shrink-0 flex items-center gap-1"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block" />
                  未保存修改
                </span>
              ) : lastAutoSavedAt ? (
                <span
                  title={`自动保存于 ${formatClockTime(lastAutoSavedAt)}`}
                  className="px-2 py-0.5 text-[11px] rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium shrink-0 flex items-center gap-1"
                >
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span>自动保存 {formatClockTime(lastAutoSavedAt)}</span>
                </span>
              ) : state.lastSavedAt || state.projectFilePath ? (
                <span
                  title={state.projectFilePath ?? '工程已保存'}
                  className="px-2 py-0.5 text-[11px] rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700 font-medium shrink-0"
                >
                  ✓ 已保存
                </span>
              ) : null}

              {(state.mountedSubtitleInfo || state.subtitleFilePath) && (
                <span
                  title={
                    state.mountedSubtitleInfo
                      ? `已挂载同步字幕: ${state.mountedSubtitleInfo.filePath}（${state.mountedSubtitleInfo.cueCount} 条${
                          state.mountedSubtitleInfo.builtFromSrt
                            ? ' · 从 SRT 构建文稿'
                            : state.mountedSubtitleInfo.syncedChanges > 0
                            ? ` · 同步更新 ${state.mountedSubtitleInfo.syncedChanges} 处`
                            : ' · 已对齐'
                        }）`
                      : `关联字幕: ${state.subtitleFilePath}`
                  }
                  className="px-2 py-0.5 text-[11px] rounded-full bg-teal-500/15 text-teal-300 border border-teal-500/35 font-medium shrink-0 inline-flex items-center gap-1"
                >
                  <FileText className="w-3 h-3" />
                  <span>SRT 已挂载</span>
                </span>
              )}

              {hasContent && savedDurationSec > 0 && (
                <span className="px-2 py-0.5 text-[11px] rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium shrink-0">
                  已精简 {savedDurationSec.toFixed(1)}s
                </span>
              )}
            </>
          )}
        </div>

        {/* 顶部展开的视图控制工具组：规划 / 录制 / 文稿 / 音轨 / 发布主视图直接切换与侧边栏开关 */}
        {!isHomeScreen && !isNewProjectLanding && !isPlanView && (
          <div className="flex items-center gap-1.5 bg-zinc-950/80 p-0.5 rounded-lg border border-zinc-800 shadow-xs">
          <div className="flex items-center p-0.5 rounded-md bg-zinc-900 border border-zinc-700/60 shadow-inner">
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('plan')}
              className="px-2 py-1 rounded text-xs font-semibold flex items-center gap-1 transition cursor-pointer text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60"
              title="规划视图：加载 RSS、管理人物库、AI 选题与嘉宾大纲 (快捷键: ⌥6)"
            >
              <span>📋</span>
              <span>规划</span>
            </button>
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('record')}
              className={`relative px-2 py-1 rounded text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                layoutMode === 'record'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60'
              }`}
              title="录制视图：实时转写 + AI 提问助手 (快捷键: ⌥5)"
            >
              <span>🎙️</span>
              <span>录制</span>
              {isLiveActive && (
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('transcript')}
              className={`px-2 py-1 rounded text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                layoutMode === 'transcript'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60'
              }`}
              title="文稿 (快捷键: ⌥2)"
            >
              <span>📝</span>
              <span>文稿</span>
            </button>
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('multitrack')}
              className={`px-2 py-1 rounded text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                layoutMode === 'multitrack' || layoutMode === 'intro' || layoutMode === 'outro'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60'
              }`}
              title="剪辑主视图：包含片头金句、固定片头、正片多轨、BGM 轨与片尾剪辑 (快捷键: ⌥1)"
            >
              <span>🎛️</span>
              <span>剪辑</span>
            </button>
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('publish')}
              className={`px-2 py-1 rounded text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                layoutMode === 'publish'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60'
              }`}
              title="发布视图：编辑 Shownotes 并对接 wav.pub 后台发布 (快捷键: ⌥7)"
            >
              <span>🚀</span>
              <span>发布</span>
            </button>
          </div>
          {isLiveActive && layoutMode !== 'record' && (
            <button
              type="button"
              onClick={() => onSetWorkspaceLayout('record')}
              title="点击返回正在进行的录制视图"
              className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-[11px] font-mono text-rose-300 hover:bg-rose-500/30 flex items-center gap-1 cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
              <span>REC {formatLiveMmSs(liveSnap.elapsedMs)}</span>
            </button>
          )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {availableUpdateVersion && onOpenAppUpdate && (
          <button
            type="button"
            onClick={onOpenAppUpdate}
            title={`发现新版本 v${availableUpdateVersion}，点击查看更新日志并在线升级`}
            className="px-2.5 py-1.5 rounded-lg border border-indigo-400/50 bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer animate-pulse"
          >
            <Rocket className="w-3.5 h-3.5 text-indigo-300" />
            <span>升级 v{availableUpdateVersion}</span>
          </button>
        )}

        {onOpenAiPlatform && (
          <GlobalAiStatusDropdown
            onOpenAiPlatform={onOpenAiPlatform}
            aiPlatformConfig={aiPlatformConfig}
            allowByok={allowByok}
            aiConfiguredCount={aiConfiguredCount}
            walletBalancePoints={walletBalancePoints}
            pointsDiscount={pointsDiscount}
            cloudTransactions={walletTransactions}
            currentProjectName={!isHomeScreen && !isPlanView ? state.projectTitle : undefined}
            onOpenAiUsagePage={onOpenAiUsagePage}
            onOpenAccountLogin={onOpenAccountLogin}
          />
        )}

        {onOpenAccountLogin && (
          <button
            type="button"
            onClick={onOpenAccountLogin}
            title={
              accountSession
                ? `已登录账号：${accountSession.user.nickname} · ${subDisplay.tooltipText}（点击管理订阅与声望）`
                : '账号登录（邮箱 / GitHub）'
            }
            className={`px-2 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              !accountSession
                ? 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-200'
                : subscriptionTier === 'studio'
                  ? `bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/50 text-amber-200${
                      subDisplay.isExpiringSoon ? ' ring-1 ring-amber-400/60' : ''
                    }`
                  : subscriptionTier === 'pro'
                    ? `bg-purple-500/15 hover:bg-purple-500/25 border-purple-400/50 text-purple-200${
                        subDisplay.isExpiringSoon ? ' ring-1 ring-amber-400/60' : ''
                      }`
                    : subDisplay.isExpired
                      ? 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/40 text-rose-200'
                      : 'bg-emerald-500/12 hover:bg-emerald-500/20 border-emerald-500/35 text-emerald-200'
            }`}
          >
            {accountSession ? (
              <>
                {accountSession.user.avatarUrl ? (
                  <img
                    src={accountSession.user.avatarUrl}
                    alt={accountSession.user.nickname}
                    className="w-4 h-4 rounded-full object-cover"
                  />
                ) : (
                  <span
                    className={`w-4 h-4 rounded-full text-[10px] font-semibold flex items-center justify-center ${
                      subscriptionTier === 'studio'
                        ? 'bg-amber-500/30 text-amber-200'
                        : subscriptionTier === 'pro'
                          ? 'bg-purple-500/30 text-purple-200'
                          : subDisplay.isExpired
                            ? 'bg-rose-500/30 text-rose-200'
                            : 'bg-emerald-500/30 text-emerald-200'
                    }`}
                  >
                    {accountSession.user.nickname.slice(0, 1)}
                  </span>
                )}
                <span className="max-w-[56px] truncate">{accountSession.user.nickname}</span>
                <span
                  aria-label={subDisplay.tierBadgeText}
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    subscriptionTier === 'studio'
                      ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]'
                      : subscriptionTier === 'pro'
                        ? 'bg-purple-400 shadow-[0_0_6px_rgba(192,132,252,0.8)]'
                        : subDisplay.isExpired
                          ? 'bg-rose-400'
                          : 'bg-emerald-400'
                  }`}
                />
                {typeof walletBalancePoints === 'number' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-semibold text-amber-300 tabular-nums">
                    {walletBalancePoints.toLocaleString()} 声望
                  </span>
                )}
              </>
            ) : (
              <>
                <User className="w-3.5 h-3.5 text-indigo-400" />
                <span>登录</span>
              </>
            )}
          </button>
        )}
      </div>
    </header>
  );
});
