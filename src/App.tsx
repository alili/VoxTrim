import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PanelLeftOpen,
  PanelRightOpen,
} from 'lucide-react';
import { RecordingScenarioMode, WelcomeScreen } from './components/WelcomeScreen';
import type { PlanningNavTab } from './components/PlanningWorkspace';
import {
  clearRecentProjects,
  formatRecentTime,
  loadRecentProjects,
  recordRecentProject,
  removeRecentProject,
  resolveRecentProjectDurationSec,
  RecentProjectItem,
} from './engine/recentProjects';
import {
  computeAutoGainDbFromLufs,
  measureGatedIntegratedLufs,
  normalizeTrackLoudnessMetadata,
} from './engine/trackLoudness';
import {
  applyPreferenceSmartCut,
  isProtectedAffirmation,
  PreferenceSmartCutOutcome,
  SmartCutActionItem,
} from './engine/preferenceCutEngine';
import { SmartCutConfirmModal } from './components/SmartCutConfirmModal';
import { ConfirmDialogHost, requestConfirm } from './components/ConfirmDialog';
import { resolveTrackDisplayFileName } from './engine/trackOrder';
import { HighlightEditModal } from './components/HighlightEditModal';
import { CutDetailPopover } from './components/CutDetailPopover';
import {
  CutModalTab,
  CutReportAndProfileModal,
} from './components/CutReportAndProfileModal';
import {
  applyEditingHabitProfileConfig,
  CutCategory,
  CutPointItem,
  extractAllCutPoints,
  PodcraftEditingHabitConfig,
  undoCutPoint,
} from './engine/cutAnalysisEngine';
import {
  DEFAULT_PERSONAL_EDITING_PROFILE,
  PersonalEditingProfile,
  applyPersonalProfileDefaults,
} from './data/editingPreferenceProfile';
import {
  applySpeakerTrackProfileUpdate,
  buildPlanningSnapshotFromStudio,
  buildPodAudioUrl,
  createEmptyProjectState,
  formatDefaultUntitledProjectTitle,
  isDefaultUntitledProjectTitle,
  mergePlanningSnapshotIntoStudio,
  removeSpeakerTrackFromProject,
  SPEAKER_ROLE_LABELS,
} from './data/emptyProject';
import {
  getPlanFormattedTitle,
  getPlanningStudioLatestTimestamp,
  loadPlanningStudioState,
  migratePlanningStudioState,
  personProfileToShownotesGuest,
  recordPlanOperation,
  resolveOperationForWorkspaceLayout,
  savePlanningStudioState,
  selectActiveShow,
  syncRecordingArtifactsToPlan,
} from './engine/planningStore';
import type { EpisodeLifecycleStage, EpisodePlan } from './types/planningAndPublish';
import {
  formatPlanPublishDateToLocalInput,
  getLifecycleStageDependency,
} from './engine/planningCalendar';
import {
  applyBleepSelectionToProject,
  applyStripSilenceToBlocks,
  applyTrackMuteSelectionToProject,
  applyWaveformSelectionToBlocks,
  computeBgmClipDurationSec,
  findSourceRangeByHighlightText,
  formatMmSs,
  getCachedEditedTimeline,
  mapEditedSecToSourceMs,
  remapPlayheadAfterTimelineEdit,
  resolveEffectiveBgmClips,
  resolveHighlightEditedRangeSec,
  shouldPausePlaybackOnLayoutChange,
  shouldSkipCutPreroll,
  TimelineComputation,
  insertSilenceAtPlayhead,
} from './engine/timelineEngine';
import {
  getHeatmapBucketIndex,
  normalizeHeatmapSeconds,
} from './engine/editingHeatmap';
import {
  applyEditingTimeDelta,
  editingTimeTracker,
  publishLiveEditingTime,
} from './engine/editingTimeTracker';
import {
  buildTranscriptBlocksFromImportedTracks,
  inspectBrowserAudioFilesWithProgress,
} from './engine/transcriptBuilder';
import {
  buildLiveRecordingMetaFromSnapshot,
  buildPodcastProjectFromLiveSession,
  buildTrackInputsFromLiveSession,
  computeRelativePathFromDir,
  getParentDirPath,
} from './engine/liveToProjectBuilder';
import { isLiveEditAssistSupported } from './engine/liveEditAssistant';
import {
  clampAutoCruiseDelaySec,
  clampAutoCruiseTargetRate,
  DEFAULT_AUTO_CRUISE_DELAY_SEC,
  DEFAULT_AUTO_CRUISE_TARGET_RATE,
  resolveEffectivePlaybackRateOnPlayStart,
  shouldTriggerAutoCruiseBoost,
} from './engine/autoCruise';
import type { LiveSessionSnapshot } from './types/liveSession';
import { scanAndCleanMouthClicks } from './engine/mouthClickCleaner';
import {
  buildAcousticProfileMap,
  hasAudibleVoiceInInterval,
  refineProjectBlocksWithWaveform,
} from './engine/waveformAligner';
import {
  HiResWaveformEnvelope,
  loadTrackHiResEnvelope,
} from './engine/waveformEnvelopeLoader';
import {
  audioPreview,
  calibratePlayheadForStart,
  ResolvedPlayheadTarget,
  resolveEditedPlayheadToSource,
  resolveUiPlaybackTarget,
} from './engine/audioPreviewEngine';
import {
  getPlayheadSec as getGlobalPlayheadSec,
  setActivePlaybackTarget,
  setPlayheadSec as setGlobalPlayheadSec,
} from './engine/playheadStore';

const LazyShownotesModal = React.lazy(() =>
  import('./components/ShownotesModal').then((m) => ({ default: m.ShownotesModal }))
);
const LazyIntroEditorModal = React.lazy(() =>
  import('./components/IntroEditorModal').then((m) => ({ default: m.IntroEditorModal }))
);
const LazyOutroEditorView = React.lazy(() =>
  import('./components/OutroEditorView').then((m) => ({ default: m.OutroEditorView }))
);
const LazyRecordingWorkspace = React.lazy(() =>
  import('./components/RecordingWorkspace').then((m) => ({ default: m.RecordingWorkspace }))
);
const LazyPlanningWorkspace = React.lazy(() =>
  import('./components/PlanningWorkspace').then((m) => ({ default: m.PlanningWorkspace }))
);
const LazyPublishWorkspace = React.lazy(() =>
  import('./components/PublishWorkspace').then((m) => ({ default: m.PublishWorkspace }))
);
import { buildPureSrtTranscript, createEmptyShownotes } from './engine/shownotesGenerator';
import {
  ensureNativeAudioServerPort,
  exportMasteredPodcastAudio,
  hydrateSeparatedTracks,
  inspectAndAlignNativeTracks,
  isTauriRuntime,
  openPodcraftProjectNative,
  parseProjectWindowQuery,
  setCurrentWindowTitleNative,
  loadPodcraftProjectFromPath,
  getPendingOpenFileNative,
  registerFileAssociationNative,
  readPodcraftProjectBrowserFile,
  readSubtitleBrowserFile,
  runPythonSidecarAnalysis,
  runPythonSidecarTranscribe,
  cancelPythonSidecarTranscribe,
  enrollXfyunVoiceprintWithSidecar,
  identifyTracksWithXfyunVoiceprint,
  savePodcraftProject,
  peekPodcraftProjectFromPathOrUrl,
  SidecarTranscribeResponseDto,
  uploadBrowserAudioFilesForAsr,
  getDependenciesStatus,
} from './engine/tauriBridge';
import { XfyunVoiceprintLibraryModal } from './components/XfyunVoiceprintLibraryModal';
import {
  collectSpeakerSegmentsMsFromBlocks,
  deleteXfyunVoiceprintProfile,
  fetchXfyunVoiceprintLibrary,
  loadCachedXfyunVoiceprints,
  updateXfyunVoiceprintProfile,
  upsertCachedXfyunVoiceprint,
  XfyunVoiceprintProfile,
} from './engine/xfyunVoiceprintLibrary';
import { DependencyGuideModal } from './components/DependencyGuideModal';
import { AppUpdateModal } from './components/AppUpdateModal';
import {
  AppUpdateCheckResult,
  checkForAppUpdate,
  FALLBACK_CLIENT_VERSION,
  getAppVersionInfo,
  getSkippedUpdateVersion,
} from './engine/appUpdater';
import { AiConfigPlatformModal } from './components/AiConfigPlatformModal';
import { AccountLoginModal } from './components/AccountLoginModal';
import {
  areSelectedTokensEffectivelySilent,
  isEditedRangeEffectivelySilent,
} from './engine/cutSilenceDetector';
import { AiUsagePage } from './components/AiUsagePage';
import { ProjectTabsBar } from './components/ProjectTabsBar';
import {
  createProjectTabId,
  findBestTabForPlan,
  findExistingTabByFilePath,
  findFallbackEditingTabForPublish,
  hasEditableTranscriptContent,
  ProjectTabSnapshot,
  resolveNextTabAfterClose,
  WELCOME_TAB_ID,
} from './engine/projectTabs';
import {
  ACCOUNT_SESSION_STORAGE_KEY,
  AccountAuthSession,
  PointTransaction,
  UserSubscriptionInfo,
  clearAccountSession,
  fetchUserWallet,
  loadAccountSession,
  saveAccountSession,
  WALLET_BALANCE_CHANGED_EVENT,
} from './engine/accountAuth';
import { fetchPlanningStudioFromCloud, getCloudBaseUrl } from './engine/cloudSyncClient';
import {
  AiPlatformConfig,
  applyPlatformConfigToProjectState,
  countConfiguredProviders,
  createDefaultAiPlatformConfig,
  loadAiPlatformConfigLocal,
  saveAiPlatformConfigLocal,
  setCachedAllowByok,
} from './engine/aiPlatformConfig';
import {
  CACHED_ENTITLEMENTS_KEY,
  DEFAULT_FREE_ENTITLEMENTS,
  ModuleGateKey,
  UserEntitlements,
  canUseModuleFeature,
  fetchUserEntitlements,
  getEntitlementsForTier,
  getRequiredTierForGate,
  loadCachedUserEntitlements,
  parseBillingError,
  saveCachedUserEntitlements,
} from './engine/billingClient';
import { RetranscribeConfirmModal } from './components/RetranscribeConfirmModal';
import {
  buildTranscriptBlocksFromSubtitleDocument,
  parseSubtitleDocument,
} from './engine/subtitleAligner';
import {
  AsrConfig,
  AuxAudioSlot,
  BgmTrackAsset,
  DocumentProofreadAnnotation,
  HighlightClip,
  LoadingProgressState,
  PodcastProjectState,
  SpeakerRole,
  SpeakerTrack,
  TranscriptBlock,
  TranscriptToken,
  WaveformSelectionMode,
  WorkspaceLayoutMode,
} from './types/podcast';
import {
  confirmHighlightAnnotationToProject,
  dismissProofreadAnnotation,
  markDeleteAnnotationsConfirmedForTokens,
  resolveAnnotationMatchedTokenIds,
} from './engine/documentEditorHelpers';
import { PLAYBACK_RATES, TopStudioBar } from './components/TopStudioBar';
import { LeftTrackAndChapterPane } from './components/LeftTrackAndChapterPane';
import { TranscriptWorkspace } from './components/TranscriptWorkspace';
import { RightAiWorkbench } from './components/RightAiWorkbench';
import { WaveformEditorBar } from './components/WaveformEditorBar';
import { useContextMenu } from './components/contextMenu';
import {
  LoadingProgressModal,
  resolveAsrEngineDisplayLabel,
} from './components/LoadingProgressModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { GlobalAuxLibraryModal } from './components/GlobalAuxLibraryModal';
import {
  addGlobalAuxItem,
  getDefaultGlobalAuxAssets,
  GlobalAuxPresetItem,
  loadGlobalAuxLibrary,
  removeGlobalAuxItem,
  setDefaultGlobalAuxItem,
  toBgmTrackAsset,
} from './engine/globalAuxLibrary';

const LazyImportTracksModal = React.lazy(() =>
  import('./components/ImportTracksModal').then((m) => ({ default: m.ImportTracksModal }))
);
const LazySubtitleCorrectionModal = React.lazy(() =>
  import('./components/SubtitleCorrectionModal').then((m) => ({
    default: m.SubtitleCorrectionModal,
  }))
);
const LazyTranscriptOptimizeModal = React.lazy(() =>
  import('./components/TranscriptOptimizeModal').then((m) => ({
    default: m.TranscriptOptimizeModal,
  }))
);

const DEFAULT_LEFT_PANE_WIDTH = 300;
const MIN_LEFT_PANE_WIDTH = 220;
const MAX_LEFT_PANE_WIDTH = 520;
const DEFAULT_RIGHT_PANE_WIDTH = 360;
const MIN_RIGHT_PANE_WIDTH = 260;
const MAX_RIGHT_PANE_WIDTH = 580;
const MIN_CENTER_STAGE_WIDTH = 360;

function readStoredPaneNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        return Math.round(Math.max(min, Math.min(max, parsed)));
      }
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function readStoredPaneBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function useLatestCallback<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = useRef<T>(fn);
  ref.current = fn;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback(((...args: Parameters<T>) => ref.current(...args)) as T, []);
}

function createProjectWithGlobalDefaults(): PodcastProjectState {
  const base = createEmptyProjectState();
  const defaults = getDefaultGlobalAuxAssets();
  return {
    ...base,
    coldOpenEnabled: false,
    introVoiceover: null,
    introBgm: null,
    bgmWavPath: undefined,
    mainContentStartSec: undefined,
    outroBgm: defaults.outroBgm,
  };
}

function syncActiveTargetForPlayhead(
  targetState: PodcastProjectState,
  targetTimeline: TimelineComputation,
  targetSec: number,
  preResolved?: ResolvedPlayheadTarget | null
): void {
  const { activeBlockId, activeTokenId } = resolveUiPlaybackTarget(
    targetState,
    targetTimeline,
    targetSec,
    preResolved
  );
  setActivePlaybackTarget(activeBlockId, activeTokenId);
}

export const App: React.FC = () => {
  const { closeContextMenu } = useContextMenu();
  const [state, setState] = useState<PodcastProjectState>(() =>
    createProjectWithGlobalDefaults()
  );
  const [globalAuxItems, setGlobalAuxItems] = useState<GlobalAuxPresetItem[]>(() =>
    loadGlobalAuxLibrary()
  );
  const [auxLibraryModal, setAuxLibraryModal] = useState<{
    open: boolean;
    slot: AuxAudioSlot;
  }>({ open: false, slot: 'intro_vo' });
  const bgmImportToLibraryRef = useRef<boolean>(false);
  const [isDirty, setIsDirty] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProjectItem[]>(() =>
    loadRecentProjects()
  );
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(() =>
    readStoredPaneBool('podcraft.autoSaveEnabled', true)
  );
  const [autoSaveIntervalSec, setAutoSaveIntervalSec] = useState(() =>
    readStoredPaneNumber('podcraft.autoSaveIntervalSec', 60, 15, 600)
  );
  const [lastAutoSavedAt, setLastAutoSavedAt] = useState<number | null>(null);
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const isSavingRef = useRef(false);
  const launchParams = useMemo(
    () =>
      parseProjectWindowQuery(
        typeof window !== 'undefined' ? window.location.search : ''
      ),
    []
  );
  const [projectTabs, setProjectTabs] = useState<ProjectTabSnapshot[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>(() =>
    launchParams?.action === 'new_empty' || launchParams?.action === 'import_audio'
      ? createProjectTabId(0)
      : WELCOME_TAB_ID
  );
  const projectTabsRef = useRef<ProjectTabSnapshot[]>(projectTabs);
  projectTabsRef.current = projectTabs;
  const activeTabIdRef = useRef<string>(activeTabId);
  activeTabIdRef.current = activeTabId;
  const tabSeqRef = useRef(1);
  const [projectWindowActive, setProjectWindowActive] = useState<boolean>(
    () =>
      launchParams?.action === 'new_empty' ||
      launchParams?.action === 'import_audio'
  );
  const launchHandledRef = useRef(false);
  const isHomeScreenRef = useRef(true);
  const newEmptyProjectRef = useRef<() => void>(() => {});
  const closeProjectToWelcomeRef = useRef<() => void>(() => {});
  const [shownotesModal, setShownotesModal] = useState<{
    open: boolean;
    initialTab?: 'summary' | 'guests' | 'timeline' | 'activity' | 'benefits';
  }>({ open: false, initialTab: 'summary' });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [activeRightTab, setActiveRightTab] = useState<'coach' | 'cuts' | 'glossary'>('coach');
  const [rightCutCategoryFilter, setRightCutCategoryFilter] = useState<CutCategory | 'all'>('all');
  const [leftPaneCollapsed, setLeftPaneCollapsed] = useState(() =>
    readStoredPaneBool('podcraft.leftPaneCollapsed', false)
  );
  const [rightPaneCollapsed, setRightPaneCollapsed] = useState(() =>
    readStoredPaneBool('podcraft.rightPaneCollapsed', false)
  );
  const [speakerDeckPosition, setSpeakerDeckPosition] = useState<'top' | 'bottom'>(() => {
    try {
      return window.localStorage.getItem('podcraft.speakerDeckPosition') === 'bottom'
        ? 'bottom'
        : 'top';
    } catch {
      return 'top';
    }
  });
  const [leftPaneWidth, setLeftPaneWidth] = useState(() =>
    readStoredPaneNumber(
      'podcraft.leftPaneWidth',
      DEFAULT_LEFT_PANE_WIDTH,
      MIN_LEFT_PANE_WIDTH,
      MAX_LEFT_PANE_WIDTH
    )
  );
  const [rightPaneWidth, setRightPaneWidth] = useState(() =>
    readStoredPaneNumber(
      'podcraft.rightPaneWidth',
      DEFAULT_RIGHT_PANE_WIDTH,
      MIN_RIGHT_PANE_WIDTH,
      MAX_RIGHT_PANE_WIDTH
    )
  );
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const setPlayheadSec = setGlobalPlayheadSec;
  const previewListenLastTickMsRef = useRef<number | null>(null);

  const flushPreviewListenToState = useLatestCallback(() => {
    const lastMs = previewListenLastTickMsRef.current;
    if (lastMs == null) return;
    const nowMs = Date.now();
    const deltaSec = Math.max(0, (nowMs - lastMs) / 1000);
    previewListenLastTickMsRef.current = nowMs;
    const curPos = Math.max(0, playheadRef.current ?? 0);
    if (deltaSec <= 0.05 && curPos <= 0) return;
    setState((prev) => {
      if (prev.tracks.length === 0) return prev;
      return {
        ...prev,
        previewListenTotalSec: Number(
          ((prev.previewListenTotalSec ?? 0) + deltaSec).toFixed(2)
        ),
        previewMaxReachedSec: Number(
          Math.max(
            prev.previewMaxReachedSec ?? 0,
            prev.savedPlayheadSec ?? 0,
            curPos
          ).toFixed(2)
        ),
        previewLastPositionSec: Number(curPos.toFixed(2)),
      };
    });
  });

  useEffect(() => {
    if (!isPlaying) {
      flushPreviewListenToState();
      previewListenLastTickMsRef.current = null;
      return;
    }

    previewListenLastTickMsRef.current = Date.now();
    return () => {
      flushPreviewListenToState();
      previewListenLastTickMsRef.current = null;
    };
  }, [isPlaying, flushPreviewListenToState]);
  const [waveformFocusRequest, setWaveformFocusRequest] = useState<{
    startSec: number;
    endSec: number;
    speakerId?: string;
    anchorSec?: number;
    preserveHigherZoom?: boolean;
    seq: number;
  } | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [projectOpenRev, setProjectOpenRev] = useState(0);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [retranscribeModalOpen, setRetranscribeModalOpen] = useState(false);
  const [pendingImportFiles, setPendingImportFiles] = useState<
    { kind: 'native'; paths: string[] } | { kind: 'browser'; files: File[] } | null
  >(null);
  const [cloudAsrFallbackPrompt, setCloudAsrFallbackPrompt] = useState<{
    provider: AsrConfig['provider'];
    errorMessage: string;
  } | null>(null);
  const isRetranscribeAbortedRef = useRef(false);
  const [depGuideModalOpen, setDepGuideModalOpen] = useState(false);
  const [appVersion, setAppVersion] = useState(FALLBACK_CLIENT_VERSION);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);
  const [updateCheckResult, setUpdateCheckResult] = useState<AppUpdateCheckResult | null>(null);
  const [aiPlatformModalOpen, setAiPlatformModalOpen] = useState(false);
  const [accountLoginModalOpen, setAccountLoginModalOpen] = useState(false);
  const [accountSession, setAccountSession] = useState<AccountAuthSession | null>(() =>
    loadAccountSession()
  );
  const [voiceprintProfiles, setVoiceprintProfiles] = useState<XfyunVoiceprintProfile[]>(() =>
    loadCachedXfyunVoiceprints()
  );
  const [voiceprintModalOpen, setVoiceprintModalOpen] = useState(false);
  const [voiceprintLoading, setVoiceprintLoading] = useState(false);
  const [enrollingTrackId, setEnrollingTrackId] = useState<string | null>(null);
  const [identifyingVoiceprints, setIdentifyingVoiceprints] = useState(false);
  const [recalibratingLoudness, setRecalibratingLoudness] = useState(false);
  const [walletBalancePoints, setWalletBalancePoints] = useState<number | null>(null);
  const [walletTransactions, setWalletTransactions] = useState<PointTransaction[]>([]);
  const [entitlements, setEntitlements] = useState<UserEntitlements>(() =>
    accountSession && accountSession.provider !== 'demo' && accountSession.token
      ? loadCachedUserEntitlements(accountSession.user.id)
      : DEFAULT_FREE_ENTITLEMENTS
  );
  const [subscriptionInfo, setSubscriptionInfo] = useState<UserSubscriptionInfo | null>(null);
  const [accountModalTab, setAccountModalTab] = useState<'wallet' | 'plans'>('plans');
  const [accountBannerMsg, setAccountBannerMsg] = useState<string | null>(null);
  const [activeAdminPage, setActiveAdminPage] = useState<'none' | 'ai_usage'>('none');
  const [aiPlatformConfig, setAiPlatformConfig] = useState<AiPlatformConfig>(() =>
    createDefaultAiPlatformConfig()
  );
  const aiPlatformConfigRef = useRef<AiPlatformConfig>(aiPlatformConfig);
  aiPlatformConfigRef.current = aiPlatformConfig;
  const [globalEditingHighlight, setGlobalEditingHighlight] = useState<HighlightClip | null>(null);
  const [introEditorOpen, setIntroEditorOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [subtitleModalOpen, setSubtitleModalOpen] = useState(false);
  const [transcriptOptimizeModalOpen, setTranscriptOptimizeModalOpen] = useState(false);
  const [droppedSubtitle, setDroppedSubtitle] = useState<{
    fileName: string;
    content: string;
  } | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<LoadingProgressState>({
    active: false,
    title: '',
    stage: '',
    percent: 0,
    message: '',
  });
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [recordScenarioRequest, setRecordScenarioRequest] = useState<{
    scenario: RecordingScenarioMode;
    seq: number;
  } | null>(null);
  const [planTabRequest, setPlanTabRequest] = useState<{
    tab: PlanningNavTab;
    seq: number;
    showId?: string;
    planId?: string;
    openCreateShow?: boolean;
  } | null>(null);
  const welcomeNavSeqRef = useRef(0);

  const toastTimerRef = useRef<number | null>(null);
  const browserProjectInputRef = useRef<HTMLInputElement | null>(null);
  const browserAudioInputRef = useRef<HTMLInputElement | null>(null);
  const browserBgmInputRef = useRef<HTMLInputElement | null>(null);
  const bgmImportSlotRef = useRef<AuxAudioSlot | 'bgm_clip'>('intro');
  const undoStackRef = useRef<PodcastProjectState[]>([]);
  const hiResEnvelopesRef = useRef<Map<string, HiResWaveformEnvelope>>(new Map());
  const hiResRefinedSigRef = useRef<Set<string>>(new Set());
  const playheadRef = useRef<number>(0);
  const workspaceRowRef = useRef<HTMLDivElement | null>(null);
  const paneLayoutRef = useRef({
    leftPaneCollapsed,
    rightPaneCollapsed,
    leftPaneWidth,
    rightPaneWidth,
    hasContent: state.tracks.length > 0,
  });
  paneLayoutRef.current = {
    leftPaneCollapsed,
    rightPaneCollapsed,
    leftPaneWidth,
    rightPaneWidth,
    hasContent: state.tracks.length > 0,
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem('podcraft.leftPaneCollapsed', String(leftPaneCollapsed));
        window.localStorage.setItem('podcraft.rightPaneCollapsed', String(rightPaneCollapsed));
        window.localStorage.setItem('podcraft.leftPaneWidth', String(leftPaneWidth));
        window.localStorage.setItem('podcraft.rightPaneWidth', String(rightPaneWidth));
        window.localStorage.setItem('podcraft.autoSaveEnabled', String(autoSaveEnabled));
        window.localStorage.setItem('podcraft.autoSaveIntervalSec', String(autoSaveIntervalSec));
        window.localStorage.setItem('podcraft.speakerDeckPosition', speakerDeckPosition);
      } catch {
        // ignore storage errors
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [leftPaneCollapsed, rightPaneCollapsed, leftPaneWidth, rightPaneWidth, autoSaveEnabled, autoSaveIntervalSec, speakerDeckPosition]);

function attachLatestLifecycleSnapshots(baseState: PodcastProjectState): PodcastProjectState {
  try {
    const studio = loadPlanningStudioState();
    const latestPlanSnap = buildPlanningSnapshotFromStudio(studio, baseState.linkedPlanId);
    if (!latestPlanSnap) return baseState;
    return {
      ...baseState,
      linkedPlanId: latestPlanSnap.planId ?? baseState.linkedPlanId,
      planningSnapshot: latestPlanSnap,
    };
  } catch {
    return baseState;
  }
}

  // 定时自动保存引擎：当检测到工程有修改且满足时间间隔时，静默原地保存磁盘（已有路径）或缓存到本地存储快照
  useEffect(() => {
    if (!autoSaveEnabled || autoSaveIntervalSec <= 0) return;

    const intervalId = window.setInterval(async () => {
      if (!isDirtyRef.current || isSavingRef.current) return;
      const curState = stateRef.current;
      const hasLifecycleContent = Boolean(
        curState &&
          (curState.tracks.length > 0 ||
            curState.planningSnapshot ||
            curState.linkedPlanId ||
            curState.shownotes ||
            curState.liveRecordingMeta)
      );
      if (!curState || !hasLifecycleContent) return;

      isSavingRef.current = true;
      try {
        const currentPlayhead = Number((playheadRef.current ?? 0).toFixed(3));
        const stateToSave = attachLatestLifecycleSnapshots({
          ...curState,
          savedPlayheadSec: Math.max(0, currentPlayhead),
          previewMaxReachedSec: Math.max(
            curState.previewMaxReachedSec ?? 0,
            currentPlayhead
          ),
          previewLastPositionSec: Math.max(0, currentPlayhead),
        });

        if (curState.projectFilePath) {
          const res = await savePodcraftProject(stateToSave, false);
          if (res) {
            setState((prev) => ({
              ...prev,
              savedPlayheadSec: stateToSave.savedPlayheadSec,
              lastSavedAt: res.savedAt,
              subtitleFilePath: res.subtitleFilePath ?? prev.subtitleFilePath,
              subtitleRelativePath: res.subtitleRelativePath ?? prev.subtitleRelativePath,
              subtitleContentHash: res.subtitleContentHash ?? prev.subtitleContentHash,
              subtitleSyncedAt: res.subtitleSyncedAt ?? prev.subtitleSyncedAt,
              mountedSubtitleInfo:
                res.subtitleFilePath && res.subtitleSyncedAt
                  ? {
                      filePath: res.subtitleFilePath,
                      fileName: res.subtitleFilePath.split(/[/\\]/).pop() || res.subtitleFilePath,
                      cueCount: res.subtitleCueCount ?? prev.mountedSubtitleInfo?.cueCount ?? 0,
                      syncedChanges: 0,
                      builtFromSrt: false,
                      mountedAt: res.subtitleSyncedAt,
                    }
                  : prev.mountedSubtitleInfo,
            }));
            setIsDirty(false);
            setLastAutoSavedAt(Date.now());
            const op = resolveOperationForWorkspaceLayout(stateToSave.workspaceLayout);
            recordPlanOperation(
              {
                planId: stateToSave.linkedPlanId || stateToSave.planningSnapshot?.planId,
                projectFilePath: res.savedPath,
              },
              { ...op, at: res.savedAt }
            );
          }
        } else if (!isPlayingRef.current) {
          const persistDraft = () => {
            if (isPlayingRef.current) return;
            try {
              window.localStorage.setItem(
                'podcraft.autoSaveDraft',
                JSON.stringify({
                  savedAt: new Date().toISOString(),
                  state: stateToSave,
                })
              );
              setLastAutoSavedAt(Date.now());
            } catch (storageErr) {
              console.warn('Auto save draft storage warning:', storageErr);
            }
          };
          const winWithIdle = window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          };
          if (typeof winWithIdle.requestIdleCallback === 'function') {
            winWithIdle.requestIdleCallback(persistDraft, { timeout: 2000 });
          } else {
            window.setTimeout(persistDraft, 0);
          }
        }
      } catch (err) {
        console.warn('Auto save failed:', err);
      } finally {
        isSavingRef.current = false;
      }
    }, Math.max(10, autoSaveIntervalSec) * 1000);

    return () => window.clearInterval(intervalId);
  }, [autoSaveEnabled, autoSaveIntervalSec]);

  useEffect(() => {
    let depGuideSeen = false;
    let ffmpegGuideSeen = false;
    try {
      depGuideSeen = window.localStorage.getItem('tapwave_dep_guide_seen') === 'true';
      ffmpegGuideSeen = window.localStorage.getItem('tapwave_ffmpeg_guide_seen') === 'true';
    } catch {
      // ignore
    }
    if (depGuideSeen && ffmpegGuideSeen) return;
    const timer = setTimeout(() => {
      void getDependenciesStatus().then((status) => {
        if (!status) return;
        const needFfmpegPrompt = !status.hasFfmpeg && !ffmpegGuideSeen;
        const needModelPrompt = !status.modelsReady && !depGuideSeen;
        if (needFfmpegPrompt || needModelPrompt) {
          setDepGuideModalOpen(true);
        }
      });
    }, 1000);
    return () => clearTimeout(timer);
  }, []);

  const handleStartResizeSidePane = useCallback(
    (side: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const snap = paneLayoutRef.current;
      const wasCollapsed = side === 'left' ? snap.leftPaneCollapsed : snap.rightPaneCollapsed;
      const startWidth =
        side === 'left'
          ? wasCollapsed
            ? MIN_LEFT_PANE_WIDTH
            : snap.leftPaneWidth
          : wasCollapsed
          ? MIN_RIGHT_PANE_WIDTH
          : snap.rightPaneWidth;

      setResizingSide(side);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      let rafId: number | null = null;
      let lastClientX = startX;

      const applyResizeAt = (clientX: number) => {
        const cur = paneLayoutRef.current;
        const rowRect = workspaceRowRef.current?.getBoundingClientRect();
        const rowWidth = rowRect?.width ?? window.innerWidth;

        if (side === 'left') {
          const rawWidth = wasCollapsed
            ? clientX - (rowRect?.left ?? 0)
            : startWidth + (clientX - startX);
          if (rawWidth < 135) {
            setLeftPaneCollapsed(true);
            return;
          }
          const rightOccupied = cur.hasContent
            ? cur.rightPaneCollapsed
              ? 28
              : cur.rightPaneWidth
            : 0;
          const allowedMax = Math.min(
            MAX_LEFT_PANE_WIDTH,
            Math.max(MIN_LEFT_PANE_WIDTH, rowWidth - rightOccupied - MIN_CENTER_STAGE_WIDTH)
          );
          const nextW = Math.round(Math.max(MIN_LEFT_PANE_WIDTH, Math.min(allowedMax, rawWidth)));
          setLeftPaneCollapsed(false);
          setLeftPaneWidth(nextW);
        } else {
          const rowRight = rowRect?.right ?? window.innerWidth;
          const rawWidth = wasCollapsed
            ? rowRight - clientX
            : startWidth + (startX - clientX);
          if (rawWidth < 150) {
            setRightPaneCollapsed(true);
            return;
          }
          const leftOccupied = cur.hasContent
            ? cur.leftPaneCollapsed
              ? 28
              : cur.leftPaneWidth
            : 0;
          const allowedMax = Math.min(
            MAX_RIGHT_PANE_WIDTH,
            Math.max(MIN_RIGHT_PANE_WIDTH, rowWidth - leftOccupied - MIN_CENTER_STAGE_WIDTH)
          );
          const nextW = Math.round(Math.max(MIN_RIGHT_PANE_WIDTH, Math.min(allowedMax, rawWidth)));
          setRightPaneCollapsed(false);
          setRightPaneWidth(nextW);
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        lastClientX = ev.clientX;
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          applyResizeAt(lastClientX);
        });
      };

      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        setResizingSide(null);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    []
  );

  const notify = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3200);
  }, []);

  /** Wrapper around setState that marks project modified, optionally recording a 25-step undo snapshot */
  const mutateProject = useCallback(
    (updater: (prev: PodcastProjectState) => PodcastProjectState, recordUndo = false) => {
      setState((prev) => {
        if (recordUndo) {
          undoStackRef.current = [...undoStackRef.current.slice(-24), prev];
          setUndoDepth(undoStackRef.current.length);
        }
        return updater(prev);
      });
      setIsDirty(true);
    },
    []
  );

  const clearUndoHistory = useCallback(() => {
    undoStackRef.current = [];
    setUndoDepth(0);
  }, []);

  const handleUndoLastEdit = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const prevSnapshot = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    setUndoDepth(undoStackRef.current.length);
    const curRate = stateRef.current.playbackRate;
    const nextSnapshot =
      prevSnapshot.playbackRate === curRate
        ? prevSnapshot
        : { ...prevSnapshot, playbackRate: curRate };
    const prevTl = timelineRef.current;
    const nextTl = getCachedEditedTimeline(nextSnapshot);
    const nextSec = remapPlayheadAfterTimelineEdit(prevTl, nextTl, playheadRef.current);
    playheadRef.current = nextSec;
    setPlayheadSec(nextSec);
    syncActiveTargetForPlayhead(nextSnapshot, nextTl, nextSec);
    audioPreview.requestSeek();
    setState(nextSnapshot);
    setIsDirty(true);
    notify('↩ 已撤销上一步编辑，原文字与对应音频切片已恢复');
  }, [notify]);

  const timeline = useMemo(
    () => getCachedEditedTimeline(state),
    [
      state.coldOpenEnabled,
      state.highlights,
      state.highlightGapSec,
      state.autoHighlightGap,
      state.targetTotalHighlightSec,
      state.introBgm,
      state.outroBgm,
      state.bgmClips,
      state.mainContentStartSec,
      state.introVoiceover,
      state.blocks,
      state.tracks,
      state.recordingMode,
      state.autoSoloMode,
    ]
  );

  const stateRef = useRef(state);
  stateRef.current = state;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  // 剪辑工作时长统计：仅统计窗口前台且有鼠标/键盘活动的时长，3s 无活动即停止计时
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const tracker = editingTimeTracker;
    const computeForeground = () =>
      document.visibilityState === 'visible' &&
      document.hasFocus() &&
      activeTabIdRef.current !== WELCOME_TAB_ID &&
      stateRef.current.tracks.length > 0;
    // 记录增量所属的项目标签，防止切换/关闭项目后将旧项目的时长误计入新项目
    let pendingTabId = activeTabIdRef.current;
    const heatmapPendingSeconds = new Map<number, number>();
    let heatmapLastSampleMs = Date.now();

    const sampleHeatmapWorkTime = (nowMs: number) => {
      const dtSec = Math.min(5, Math.max(0, (nowMs - heatmapLastSampleMs) / 1000));
      heatmapLastSampleMs = nowMs;
      if (dtSec <= 0.01) return;
      if (activeTabIdRef.current !== pendingTabId) return;
      if (activeTabIdRef.current === WELCOME_TAB_ID) return;
      const totalEdited = timelineRef.current.totalEditedDurationSec;
      if (totalEdited <= 0.01 || stateRef.current.tracks.length === 0) return;

      const isActiveWork = isPlayingRef.current || tracker.isPreciselyActive(nowMs);
      if (!isActiveWork) return;

      const bucketIdx = getHeatmapBucketIndex(playheadRef.current ?? 0, totalEdited);
      heatmapPendingSeconds.set(
        bucketIdx,
        (heatmapPendingSeconds.get(bucketIdx) ?? 0) + dtSec
      );
    };

    const flushToState = () => {
      const nowMs = Date.now();
      sampleHeatmapWorkTime(nowMs);
      const deltaSec = tracker.takePendingSec(nowMs);
      publishLiveEditingTime();
      const pendingHeatmapEntries = Array.from(heatmapPendingSeconds.entries());
      heatmapPendingSeconds.clear();
      const tabNow = activeTabIdRef.current;
      if (tabNow !== pendingTabId) {
        pendingTabId = tabNow;
        return;
      }
      const hasTimeDelta = deltaSec >= 0.01;
      const hasHeatmapDelta = pendingHeatmapEntries.length > 0;
      if (!hasTimeDelta && !hasHeatmapDelta) return;
      if (tabNow === WELCOME_TAB_ID) return;
      setState((prev) => {
        if (prev.tracks.length === 0) return prev;
        let nextState = hasTimeDelta ? applyEditingTimeDelta(prev, deltaSec) : prev;
        if (hasHeatmapDelta) {
          const nextSeconds = normalizeHeatmapSeconds(prev.listeningHeatmapSeconds);
          for (const [bIdx, sec] of pendingHeatmapEntries) {
            if (bIdx >= 0 && bIdx < nextSeconds.length && sec > 0) {
              nextSeconds[bIdx] = Number((nextSeconds[bIdx] + sec).toFixed(2));
            }
          }
          nextState = {
            ...nextState,
            listeningHeatmapSeconds: nextSeconds,
          };
        }
        return nextState;
      });
    };
    const syncForeground = () => {
      const fg = computeForeground();
      const wasFg = tracker.isForeground();
      tracker.setForeground(fg, Date.now());
      if (wasFg && !fg) flushToState();
    };
    const onActivity = () => {
      if (!tracker.isForeground()) syncForeground();
      tracker.recordActivity(Date.now());
    };

    tracker.setForeground(computeForeground(), Date.now());
    const activityEvents: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'wheel',
      'keydown',
      'pointerdown',
      'touchstart',
    ];
    for (const ev of activityEvents) {
      window.addEventListener(ev, onActivity, { capture: true, passive: true });
    }
    window.addEventListener('focus', syncForeground);
    window.addEventListener('blur', syncForeground);
    document.addEventListener('visibilitychange', syncForeground);

    let ticks = 0;
    const intervalId = window.setInterval(() => {
      if (activeTabIdRef.current !== pendingTabId) {
        flushToState();
      }
      syncForeground();
      const nowMs = Date.now();
      tracker.tick(nowMs);
      sampleHeatmapWorkTime(nowMs);
      publishLiveEditingTime();
      ticks += 1;
      if (ticks % 15 === 0) flushToState();
    }, 1000);
    const onBeforeUnload = () => flushToState();
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      window.clearInterval(intervalId);
      for (const ev of activityEvents) {
        window.removeEventListener(ev, onActivity, { capture: true });
      }
      window.removeEventListener('focus', syncForeground);
      window.removeEventListener('blur', syncForeground);
      document.removeEventListener('visibilitychange', syncForeground);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushToState();
    };
  }, []);

  // 每当时间轴重算（例如波形包络加载完吸附词边界或任意剪辑重排）时，保持当前游标对应的文字高亮同步
  useEffect(() => {
    syncActiveTargetForPlayhead(state, timeline, playheadRef.current);
  }, [state, timeline]);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  const autoCruiseElapsedRealSecRef = useRef<number>(0);
  const autoCruiseBoostedRef = useRef<boolean>(false);

  const resetAutoCruiseTimerAndRestoreBaseRate = useCallback(
    (options?: { liveAudio?: boolean }) => {
      const curState = stateRef.current;
      const delaySec = clampAutoCruiseDelaySec(
        curState.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
      );
      const isImmediateBoost = Boolean(curState.autoCruiseEnabled) && delaySec <= 0;
      autoCruiseElapsedRealSecRef.current = 0;
      autoCruiseBoostedRef.current = isImmediateBoost;
      if (curState.autoCruiseEnabled) {
        const baseRate = resolveEffectivePlaybackRateOnPlayStart(curState);
        if (Math.abs((curState.playbackRate || 1.0) - baseRate) > 0.01) {
          stateRef.current = { ...curState, playbackRate: baseRate };
          if (options?.liveAudio && isPlayingRef.current) {
            audioPreview.setLivePlaybackRate(baseRate);
          }
          React.startTransition(() => {
            setState((prev) => {
              if (!prev.autoCruiseEnabled) return prev;
              const nextBaseRate = resolveEffectivePlaybackRateOnPlayStart(prev);
              return Math.abs((prev.playbackRate || 1.0) - nextBaseRate) > 0.01
                ? { ...prev, playbackRate: nextBaseRate }
                : prev;
            });
          });
        }
      }
    },
    []
  );

  const seekToSec = useCallback((sec: number) => {
    const maxDur = Math.max(0, timelineRef.current.totalEditedDurationSec);
    let targetSec = Math.max(0, Math.min(maxDur, Number(sec.toFixed(3))));
    if (hoverScrubActiveRef.current) {
      hoverScrubActiveRef.current = false;
      wasPlayingBeforeHoverScrubRef.current = false;
      lastFallbackSeekSecRef.current = -1;
      audioPreview.stopSkim(true);
    }
    resetAutoCruiseTimerAndRestoreBaseRate({ liveAudio: true });
    if (isPlayingRef.current) {
      targetSec = calibratePlayheadForStart(
        stateRef.current,
        timelineRef.current,
        targetSec
      ).calibratedPlayheadSec;
    }
    playheadRef.current = targetSec;
    audioPreview.requestSeek();
    if (isPlayingRef.current) {
      audioPreview.syncMultiTrackPlayback(
        stateRef.current,
        timelineRef.current,
        targetSec,
        true
      );
    } else {
      audioPreview.preSeekWhenPaused(
        stateRef.current,
        timelineRef.current,
        targetSec
      );
    }
    const resolved = resolveEditedPlayheadToSource(
      stateRef.current,
      timelineRef.current,
      targetSec
    );
    syncActiveTargetForPlayhead(
      stateRef.current,
      timelineRef.current,
      targetSec,
      resolved
    );
    setGlobalPlayheadSec(targetSec);
  }, [resetAutoCruiseTimerAndRestoreBaseRate]);

  const hoverScrubActiveRef = useRef<boolean>(false);
  const wasPlayingBeforeHoverScrubRef = useRef<boolean>(false);
  const preScrubPlayheadRef = useRef<number>(0);
  const lastSkimSecRef = useRef<number>(0);
  const lastFallbackSeekSecRef = useRef<number>(-1);
  const lastHoverScrubSeekPerfRef = useRef<number>(0);

  const handleHoverScrub = useCallback((sec: number, rate: number) => {
    const maxDur = Math.max(0, timelineRef.current.totalEditedDurationSec);
    if (maxDur <= 0) return;
    const clamped = Math.max(0, Math.min(maxDur, Number(sec.toFixed(3))));
    const safeRate = 1.0;
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (!hoverScrubActiveRef.current) {
      hoverScrubActiveRef.current = true;
      wasPlayingBeforeHoverScrubRef.current = isPlayingRef.current;
      preScrubPlayheadRef.current = playheadRef.current;
      lastSkimSecRef.current = clamped;
      lastHoverScrubSeekPerfRef.current = nowPerf;
      if (isPlayingRef.current) {
        audioPreview.pauseMultiTrackPlayback();
      }
      const handledByWebAudio = audioPreview.skimAtTimelineSec(
        stateRef.current,
        timelineRef.current,
        clamped,
        safeRate
      );
      if (!handledByWebAudio) {
        lastFallbackSeekSecRef.current = clamped;
        audioPreview.requestSeek();
        audioPreview.syncMultiTrackPlayback(
          { ...stateRef.current, playbackRate: safeRate },
          timelineRef.current,
          clamped,
          true
        );
        audioPreview.setLivePlaybackRate(safeRate);
      } else {
        lastFallbackSeekSecRef.current = -1;
      }
      return;
    }

    if (nowPerf - lastHoverScrubSeekPerfRef.current >= 16) {
      lastHoverScrubSeekPerfRef.current = nowPerf;
      lastSkimSecRef.current = clamped;
      const handledByWebAudio = audioPreview.skimAtTimelineSec(
        stateRef.current,
        timelineRef.current,
        clamped,
        safeRate
      );
      if (handledByWebAudio) {
        if (lastFallbackSeekSecRef.current >= 0) {
          audioPreview.pauseMultiTrackPlayback(true);
          lastFallbackSeekSecRef.current = -1;
        }
      } else {
        audioPreview.setLivePlaybackRate(safeRate);
        if (
          lastFallbackSeekSecRef.current < 0 ||
          Math.abs(clamped - lastFallbackSeekSecRef.current) >= 0.04
        ) {
          lastFallbackSeekSecRef.current = clamped;
          audioPreview.requestSeek();
          audioPreview.syncMultiTrackPlayback(
            { ...stateRef.current, playbackRate: safeRate },
            timelineRef.current,
            clamped,
            true
          );
        }
      }
    }
  }, []);

  const handleHoverScrubStop = useCallback((keepPlayhead = false) => {
    if (!hoverScrubActiveRef.current) return;
    hoverScrubActiveRef.current = false;
    lastFallbackSeekSecRef.current = -1;
    const wasPlayingBefore = wasPlayingBeforeHoverScrubRef.current;
    wasPlayingBeforeHoverScrubRef.current = false;
    audioPreview.stopSkim();
    const baseRate = stateRef.current.playbackRate || 1.0;
    // Note: if playback was started during/after hover scrub (e.g. post-cut preroll autoplay),
    // never pause or pre-seek back to the old pre-scrub position.
    if (isPlayingRef.current) {
      if (wasPlayingBefore) {
        audioPreview.requestSeek();
        audioPreview.syncMultiTrackPlayback(
          stateRef.current,
          timelineRef.current,
          playheadRef.current,
          true
        );
      }
      audioPreview.setLivePlaybackRate(baseRate);
    } else {
      audioPreview.pauseMultiTrackPlayback();
      audioPreview.setLivePlaybackRate(baseRate);
      audioPreview.preSeekWhenPaused(
        stateRef.current,
        timelineRef.current,
        keepPlayhead ? playheadRef.current : preScrubPlayheadRef.current
      );
    }
  }, []);

  useEffect(() => {
    if (state.tracks.length === 0) return;
    audioPreview.warmupTrackBuffersForSkim(
      state.tracks,
      state.proxyEditingEnabled !== false,
      playheadRef.current,
      state.loudnessAligned
    );
  }, [state.tracks, state.proxyEditingEnabled, state.loudnessAligned]);

  const applyRemappedPlayhead = useCallback(
    (nextState: PodcastProjectState) => {
      const nextTl = getCachedEditedTimeline(nextState);
      const nextSec = remapPlayheadAfterTimelineEdit(
        timelineRef.current,
        nextTl,
        playheadRef.current
      );
      playheadRef.current = nextSec;
      setPlayheadSec(nextSec);
      syncActiveTargetForPlayhead(nextState, nextTl, nextSec);
      audioPreview.requestSeek();
    },
    []
  );

  const stepPlayhead = useCallback(
    (deltaSec: number) => {
      seekToSec(playheadRef.current + deltaSec);
    },
    [seekToSec]
  );

  const lastCustomPlaybackRateRef = useRef<number>(
    state.playbackRate && Math.abs(state.playbackRate - 1.0) > 0.01
      ? state.playbackRate
      : 1.5
  );

  const handleChangePlaybackRate = useCallback(
    (rate: number) => {
      const clamped = Math.max(0.5, Math.min(3.5, rate));
      if (Math.abs(clamped - 1.0) > 0.01) {
        lastCustomPlaybackRateRef.current = clamped;
      }
      const wasAutoCruise = Boolean(stateRef.current.autoCruiseEnabled);
      autoCruiseElapsedRealSecRef.current = 0;
      autoCruiseBoostedRef.current = false;
      stateRef.current = {
        ...stateRef.current,
        playbackRate: clamped,
        autoCruiseEnabled: false,
      };
      if (isPlayingRef.current) {
        audioPreview.setLivePlaybackRate(clamped);
      }
      React.startTransition(() => {
        setState((prev) => ({
          ...prev,
          playbackRate: clamped,
          autoCruiseEnabled: false,
        }));
      });
      notify(
        wasAutoCruise
          ? `⏩ 已切换为固定 ${clamped}x 倍速（已关闭倍速扫听）`
          : `⏩ 播放倍速已切换为 ${clamped}x（保持原声声调不变）`
      );
    },
    [notify]
  );

  const handleToggleAutoCruise = useCallback(() => {
    const cur = stateRef.current;
    const nextEnabled = !cur.autoCruiseEnabled;
    const delaySec = clampAutoCruiseDelaySec(
      cur.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
    );
    const targetRate = clampAutoCruiseTargetRate(
      cur.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE
    );
    const immediateBoost = nextEnabled && delaySec <= 0;
    const nextRate = immediateBoost ? targetRate : 1.0;
    autoCruiseElapsedRealSecRef.current = 0;
    autoCruiseBoostedRef.current = immediateBoost;
    stateRef.current = {
      ...cur,
      autoCruiseEnabled: nextEnabled,
      playbackRate: nextRate,
    };
    if (isPlayingRef.current) {
      audioPreview.setLivePlaybackRate(nextRate);
    }
    React.startTransition(() => {
      setState((prev) => ({
        ...prev,
        autoCruiseEnabled: nextEnabled,
        autoCruiseDelaySec: prev.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC,
        autoCruiseTargetRate: prev.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE,
        playbackRate: nextRate,
      }));
    });
    notify(
      nextEnabled
        ? delaySec <= 0
          ? `🚗 已开启倍速扫听（不延迟，全程 ${targetRate}x 倍速扫听）`
          : `🚗 已开启倍速扫听（原速起步与回听，连续播放 ${delaySec}s 后自动加速至 ${targetRate}x）`
        : '⏹️ 已关闭倍速扫听（已恢复 1.0x 原速）'
    );
  }, [notify]);

  const handleChangeAutoCruiseDelaySec = useCallback(
    (sec: number) => {
      const clamped = clampAutoCruiseDelaySec(sec);
      const cur = stateRef.current;
      const prevDelay = clampAutoCruiseDelaySec(
        cur.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
      );
      if (cur.autoCruiseEnabled && clamped <= 0) {
        const targetRate = clampAutoCruiseTargetRate(
          cur.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE
        );
        autoCruiseElapsedRealSecRef.current = 0;
        autoCruiseBoostedRef.current = true;
        stateRef.current = { ...cur, autoCruiseDelaySec: clamped, playbackRate: targetRate };
        if (isPlayingRef.current) {
          audioPreview.setLivePlaybackRate(targetRate);
        }
        setState((prev) => ({ ...prev, autoCruiseDelaySec: clamped, playbackRate: targetRate }));
      } else if (cur.autoCruiseEnabled && prevDelay <= 0 && clamped > 0) {
        autoCruiseElapsedRealSecRef.current = 0;
        autoCruiseBoostedRef.current = false;
        stateRef.current = { ...cur, autoCruiseDelaySec: clamped, playbackRate: 1.0 };
        if (isPlayingRef.current) {
          audioPreview.setLivePlaybackRate(1.0);
        }
        setState((prev) => ({ ...prev, autoCruiseDelaySec: clamped, playbackRate: 1.0 }));
      } else {
        stateRef.current = { ...cur, autoCruiseDelaySec: clamped };
        setState((prev) => ({ ...prev, autoCruiseDelaySec: clamped }));
      }
      notify(
        clamped <= 0
          ? '⏱️ 倍速扫听延迟已设为 0s（不延迟，全程倍速扫听）'
          : `⏱️ 倍速扫听延迟已设为连续播放 ${clamped}s`
      );
    },
    [notify]
  );

  const handleChangeAutoCruiseTargetRate = useCallback(
    (rate: number) => {
      const clamped = clampAutoCruiseTargetRate(rate);
      const cur = stateRef.current;
      const isImmediateMode =
        clampAutoCruiseDelaySec(cur.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC) <= 0;
      if (cur.autoCruiseEnabled && (autoCruiseBoostedRef.current || isImmediateMode)) {
        stateRef.current = { ...cur, autoCruiseTargetRate: clamped, playbackRate: clamped };
        if (isPlayingRef.current) {
          audioPreview.setLivePlaybackRate(clamped);
        }
        setState((prev) => ({
          ...prev,
          autoCruiseTargetRate: clamped,
          playbackRate: clamped,
        }));
      } else {
        stateRef.current = { ...cur, autoCruiseTargetRate: clamped };
        setState((prev) => ({ ...prev, autoCruiseTargetRate: clamped }));
      }
      notify(`⚡ 倍速扫听目标倍速已设为 ${clamped}x`);
    },
    [notify]
  );

  const handleToggleCutPrerollEnabled = useCallback(() => {
    setState((prev) => {
      const currentEnabled = prev.cutPrerollEnabled ?? true;
      const nextVal = !currentEnabled;
      notify(
        nextVal
          ? `⏪ 已开启剪辑自动回听 (${prev.cutPrerollSec ?? 1}s)`
          : '⏹️ 已关闭剪辑自动回听'
      );
      return { ...prev, cutPrerollEnabled: nextVal };
    });
  }, [notify]);

  const handleTogglePauseCutJumpEnabled = useCallback(() => {
    setState((prev) => {
      const nextVal = !(prev.pauseCutJumpEnabled ?? true);
      notify(
        nextVal
          ? '📍 已开启暂停时剪辑回跳（删除后往前跳转并播放）'
          : '📍 已关闭暂停时剪辑回跳（暂停状态下删除保持游标原位）'
      );
      return { ...prev, pauseCutJumpEnabled: nextVal };
    });
  }, [notify]);

  const handleToggleFreeCutBlankPrerollEnabled = useCallback(() => {
    setState((prev) => {
      const nextVal = !(prev.freeCutBlankPrerollEnabled ?? false);
      notify(
        nextVal
          ? '🧲 已开启自由剪辑空白回跳（自由模式下删除空白也会回跳审听）'
          : '🧲 已关闭自由剪辑空白回跳（自由模式删除空白跳过回跳；吸附剪辑默认均回跳）'
      );
      return { ...prev, freeCutBlankPrerollEnabled: nextVal };
    });
  }, [notify]);

  const handleChangeCutPrerollSec = useCallback((sec: number) => {
    const clamped = Math.max(0.5, Math.min(15, Number(sec.toFixed(1))));
    setState((prev) => ({ ...prev, cutPrerollSec: clamped }));
    notify(`⏱️ 剪辑自动回听时长已设为 ${clamped}s`);
  }, [notify]);

  const handleChangeStripSilenceParams = useCallback(
    (avgTargetSec: number, jitterSec: number) => {
      const safeAvg = Math.max(0.05, Math.min(3.0, Number(avgTargetSec.toFixed(2))));
      const safeJitter = Math.max(0, Math.min(1.5, Number(jitterSec.toFixed(2))));
      mutateProject((p) => ({
        ...p,
        stripSilenceTargetSec: safeAvg,
        stripSilenceJitterSec: safeJitter,
        blocks: p.stripSilenceEnabled
          ? applyStripSilenceToBlocks(
              p.blocks,
              p.tracks,
              p.recordingMode,
              true,
              safeAvg,
              safeJitter
            )
          : p.blocks,
      }));
    },
    [mutateProject]
  );

  const reconcilePlayheadBeforePlay = useCallback(
    (
      targetState: PodcastProjectState,
      targetTimeline: TimelineComputation,
      rawSec: number
    ) => {
      const cal = calibratePlayheadForStart(
        targetState,
        targetTimeline,
        rawSec,
        getGlobalPlayheadSec()
      );
      playheadRef.current = cal.calibratedPlayheadSec;
      setGlobalPlayheadSec(cal.calibratedPlayheadSec);
      setActivePlaybackTarget(cal.uiTarget.activeBlockId, cal.uiTarget.activeTokenId);
      return cal;
    },
    []
  );

  const playFromCutSeamPreroll = useCallback(
    (
      nextState: PodcastProjectState,
      nextTimeline: TimelineComputation,
      seamSec: number,
      _fallbackPlayheadSec?: number,
      options?: { skipPreroll?: boolean }
    ) => {
      const prevTimeline = timelineRef.current;
      stateRef.current = nextState;
      timelineRef.current = nextTimeline;
      const maxDur = nextTimeline.totalEditedDurationSec;
      if (maxDur <= 0.05 || nextState.tracks.length === 0) {
        setIsPlaying(false);
        return;
      }
      const mappedSeamSec =
        prevTimeline.playbackSpans.length > 0
          ? remapPlayheadAfterTimelineEdit(prevTimeline, nextTimeline, seamSec)
          : seamSec;
      const clampedSeam = Math.max(0, Math.min(maxDur, mappedSeamSec));
      const skipPreroll = Boolean(options?.skipPreroll);

      // 若当前是暂停状态：
      // 根据 pauseCutJumpEnabled 与 skipPreroll 配置：
      // 开启且非空白剪辑时：删除后往前跳转并播放审听；
      // 关闭或剪辑内容为空白时：保持暂停，将旧游标重映射到新时间轴并同步文字高亮，不自动起播
      if (!isPlayingRef.current) {
        const isPauseCutJumpEnabled = nextState.pauseCutJumpEnabled ?? true;
        if (!isPauseCutJumpEnabled || skipPreroll) {
          const remapped =
            prevTimeline.playbackSpans.length > 0
              ? remapPlayheadAfterTimelineEdit(prevTimeline, nextTimeline, playheadRef.current)
              : playheadRef.current;
          const clamped = Math.max(0, Math.min(maxDur, remapped));
          playheadRef.current = clamped;
          setPlayheadSec(clamped);
          audioPreview.requestSeek();
          const resolved = resolveEditedPlayheadToSource(nextState, nextTimeline, clamped);
          syncActiveTargetForPlayhead(nextState, nextTimeline, clamped, resolved);
          return;
        }

        const backSec =
          typeof nextState.cutPrerollSec === 'number' && nextState.cutPrerollSec >= 0
            ? nextState.cutPrerollSec
            : 3.0;
        const prerollSec = Math.max(0, Number((clampedSeam - backSec).toFixed(3)));
        hoverScrubActiveRef.current = false;
        wasPlayingBeforeHoverScrubRef.current = false;
        audioPreview.stopSkim();
        const calPreroll = reconcilePlayheadBeforePlay(nextState, nextTimeline, prerollSec);
        const startPrerollSec = calPreroll.calibratedPlayheadSec;
        audioPreview.requestSeek();
        if (startPrerollSec >= maxDur - 0.05) {
          isPlayingRef.current = false;
          audioPreview.pauseMultiTrackPlayback();
          setIsPlaying(false);
          return;
        }
        isPlayingRef.current = true;
        autoCruiseElapsedRealSecRef.current = 0;
        autoCruiseBoostedRef.current =
          Boolean(nextState.autoCruiseEnabled) &&
          clampAutoCruiseDelaySec(
            nextState.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
          ) <= 0;
        const reviewRate = resolveEffectivePlaybackRateOnPlayStart(nextState);
        const reviewState =
          Math.abs((nextState.playbackRate || 1.0) - reviewRate) > 0.01
            ? { ...nextState, playbackRate: reviewRate }
            : nextState;
        stateRef.current = reviewState;
        if (reviewState !== nextState) {
          React.startTransition(() => {
            setState((prev) =>
              prev.autoCruiseEnabled ? { ...prev, playbackRate: reviewRate } : prev
            );
          });
        }
        lastLiveSyncedStateRef.current = reviewState;
        audioPreview.startFromUserGesture(reviewState, nextTimeline, startPrerollSec, notify);
        setIsPlaying(true);
        return;
      }

      // 若当前正在播放中：
      hoverScrubActiveRef.current = false;
      wasPlayingBeforeHoverScrubRef.current = false;
      audioPreview.stopSkim();
      const isPrerollEnabled = nextState.cutPrerollEnabled ?? true;
      if (!isPrerollEnabled || skipPreroll) {
        const remapped =
          prevTimeline.playbackSpans.length > 0
            ? remapPlayheadAfterTimelineEdit(prevTimeline, nextTimeline, playheadRef.current)
            : clampedSeam;
        const clamped = Math.max(0, Math.min(maxDur, remapped));
        const calCont = reconcilePlayheadBeforePlay(nextState, nextTimeline, clamped);
        const startContSec = calCont.calibratedPlayheadSec;
        audioPreview.requestSeek();
        if (startContSec >= maxDur - 0.05) {
          isPlayingRef.current = false;
          audioPreview.pauseMultiTrackPlayback();
          setIsPlaying(false);
          return;
        }
        lastLiveSyncedStateRef.current = nextState;
        audioPreview.startFromUserGesture(nextState, nextTimeline, startContSec, notify);
        setIsPlaying(true);
        return;
      }

      const backSec =
        typeof nextState.cutPrerollSec === 'number' && nextState.cutPrerollSec >= 0
          ? nextState.cutPrerollSec
          : 3.0;
      const prerollSec = Math.max(0, Number((clampedSeam - backSec).toFixed(3)));
      const calActivePreroll = reconcilePlayheadBeforePlay(nextState, nextTimeline, prerollSec);
      const startActivePrerollSec = calActivePreroll.calibratedPlayheadSec;
      audioPreview.requestSeek();
      if (startActivePrerollSec >= maxDur - 0.05) {
        isPlayingRef.current = false;
        audioPreview.pauseMultiTrackPlayback();
        setIsPlaying(false);
        return;
      }
      autoCruiseElapsedRealSecRef.current = 0;
      autoCruiseBoostedRef.current =
        Boolean(nextState.autoCruiseEnabled) &&
        clampAutoCruiseDelaySec(
          nextState.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
        ) <= 0;
      const reviewRate = resolveEffectivePlaybackRateOnPlayStart(nextState);
      const reviewState =
        Math.abs((nextState.playbackRate || 1.0) - reviewRate) > 0.01
          ? { ...nextState, playbackRate: reviewRate }
          : nextState;
      stateRef.current = reviewState;
      if (reviewState !== nextState) {
        React.startTransition(() => {
          setState((prev) =>
            prev.autoCruiseEnabled ? { ...prev, playbackRate: reviewRate } : prev
          );
        });
      }
      lastLiveSyncedStateRef.current = reviewState;
      audioPreview.startFromUserGesture(reviewState, nextTimeline, startActivePrerollSec, notify);
      setIsPlaying(true);
    },
    [notify, reconcilePlayheadBeforePlay]
  );

  const lastLiveSyncedStateRef = useRef<PodcastProjectState | null>(null);
  const lastTogglePlayTimeRef = useRef<number>(0);
  const spaceKeyHandledRef = useRef<boolean>(false);

  /**
   * Toggles playback synchronously inside the user's click / Space / K gesture so WebKit
   * WKWebView unlocks AudioContext and <audio> elements immediately without autoplay rejection.
   */
  const handleTogglePlay = useCallback(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastTogglePlayTimeRef.current < 160) {
      return;
    }
    lastTogglePlayTimeRef.current = now;

    if (isPlayingRef.current) {
      isPlayingRef.current = false;
      hoverScrubActiveRef.current = false;
      wasPlayingBeforeHoverScrubRef.current = false;
      audioPreview.pauseMultiTrackPlayback();
      setIsPlaying(false);
      return;
    }
    if (stateRef.current.tracks.length === 0) {
      notify('⚠️ 当前工程尚未导入音频轨道，请先点击「导入音频」或打开已有工程');
      return;
    }
    if (timelineRef.current.totalEditedDurationSec <= 0.05) {
      notify('⚠️ 当前工程可播放时长不足，请先导入音频');
      return;
    }
    const cal = reconcilePlayheadBeforePlay(
      stateRef.current,
      timelineRef.current,
      playheadRef.current
    );
    const startSec = cal.calibratedPlayheadSec;
    if (startSec >= timelineRef.current.totalEditedDurationSec - 0.05) {
      const endSec = Number(timelineRef.current.totalEditedDurationSec.toFixed(3));
      reconcilePlayheadBeforePlay(stateRef.current, timelineRef.current, endSec);
      notify('⏹ 已到达结尾（如需从头播放，请按 0 / Home 回到片头）');
      return;
    }
    hoverScrubActiveRef.current = false;
    wasPlayingBeforeHoverScrubRef.current = false;
    audioPreview.stopSkim();
    if (stateRef.current.autoCruiseEnabled) {
      const startRate = resolveEffectivePlaybackRateOnPlayStart(stateRef.current);
      const isImmediate =
        clampAutoCruiseDelaySec(
          stateRef.current.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
        ) <= 0;
      autoCruiseElapsedRealSecRef.current = 0;
      autoCruiseBoostedRef.current = isImmediate;
      if (Math.abs((stateRef.current.playbackRate || 1.0) - startRate) > 0.01) {
        stateRef.current = { ...stateRef.current, playbackRate: startRate };
        React.startTransition(() => {
          setState((prev) =>
            prev.autoCruiseEnabled ? { ...prev, playbackRate: startRate } : prev
          );
        });
      }
    }
    isPlayingRef.current = true;
    lastLiveSyncedStateRef.current = stateRef.current;
    audioPreview.startFromUserGesture(stateRef.current, timelineRef.current, startSec, notify);
    setIsPlaying(true);
  }, [notify, reconcilePlayheadBeforePlay]);

  const handleRenameSpeakerTrack = useCallback(
    (trackId: string, newName?: string, newRole?: SpeakerRole) => {
      const currTrack = stateRef.current.tracks.find((t) => t.id === trackId);
      if (!currTrack) return;
      const trimmed = newName !== undefined ? newName.trim() : undefined;
      const nameChanged = Boolean(trimmed && trimmed !== currTrack.name);
      const roleChanged = Boolean(newRole && newRole !== currTrack.role);
      if (!nameChanged && !roleChanged) return;

      mutateProject(
        (prev) => applySpeakerTrackProfileUpdate(prev, trackId, trimmed, newRole),
        true
      );

      if (nameChanged && trimmed) {
        notify(`🎙️ 已将音轨发言人姓名设为「${trimmed}」，文稿与金句已同步更新`);
      } else if (roleChanged && newRole) {
        notify(`🎙️ 已将「${currTrack.name}」角色设为「${SPEAKER_ROLE_LABELS[newRole]}」`);
      }
    },
    [mutateProject, notify]
  );

  const handleDeleteSpeakerTrack = useCallback(
    async (trackId: string) => {
      const target = stateRef.current.tracks.find((t) => t.id === trackId);
      if (!target) return;
      const displayFile = resolveTrackDisplayFileName(
        target.sourceFilePath || target.filePath,
        target.sourceFileName || target.name
      );
      const relatedBlocksCount = stateRef.current.blocks.filter(
        (b) => b.speakerId === trackId
      ).length;
      const relatedHighlightsCount = stateRef.current.highlights.filter(
        (h) => h.speakerId === trackId
      ).length;
      const isLastTrack = stateRef.current.tracks.length <= 1;

      const details: string[] = [];
      if (relatedBlocksCount > 0) {
        details.push(`${relatedBlocksCount} 段关联文稿`);
      }
      if (relatedHighlightsCount > 0) {
        details.push(`${relatedHighlightsCount} 条关联金句`);
      }
      const detailLine =
        details.length > 0 ? `\n将同步移除 ${details.join('与')}。` : '';
      const lastTrackHint = isLastTrack
        ? '\n这是工程中最后一条音轨，移除后工程音轨将清空。'
        : '';

      const confirmed = await requestConfirm({
        title: '确认删除文件与音轨',
        message: `确定要从当前工程中移除音轨「${target.name}」（文件：${displayFile}）吗？${detailLine}${lastTrackHint}\n\n不会删除磁盘上的原始音频文件，支持 ⌘/Ctrl+Z 撤销。`,
        confirmText: '确认移除',
        cancelText: '取消',
        danger: true,
      });
      if (!confirmed) return;

      const latestState = stateRef.current;
      const latestTarget = latestState.tracks.find((t) => t.id === trackId);
      if (!latestTarget) return;

      audioPreview.stopSkim();
      audioPreview.stopAll();
      isPlayingRef.current = false;
      setIsPlaying(false);
      hiResEnvelopesRef.current.delete(trackId);
      for (const sig of Array.from(hiResRefinedSigRef.current)) {
        if (sig.includes(`::${trackId}::`)) {
          hiResRefinedSigRef.current.delete(sig);
        }
      }
      setSelectedIds(new Set());
      setInspectedCutState(null);

      const nextStatePreview = removeSpeakerTrackFromProject(latestState, trackId);
      const nextTimeline = getCachedEditedTimeline(nextStatePreview);
      const clampedPlayhead = Math.max(
        0,
        Math.min(playheadRef.current, nextTimeline.totalEditedDurationSec)
      );

      mutateProject((prev) => removeSpeakerTrackFromProject(prev, trackId), true);

      if (playheadRef.current > nextTimeline.totalEditedDurationSec) {
        playheadRef.current = clampedPlayhead;
        setPlayheadSec(clampedPlayhead);
        const resolved = resolveEditedPlayheadToSource(
          nextStatePreview,
          nextTimeline,
          clampedPlayhead
        );
        syncActiveTargetForPlayhead(
          nextStatePreview,
          nextTimeline,
          clampedPlayhead,
          resolved
        );
      }
      audioPreview.requestSeek();
      notify(`🗑️ 已移除音轨「${latestTarget.name}」（${displayFile}），可按 ⌘/Ctrl+Z 撤销`);
    },
    [mutateProject, notify, syncActiveTargetForPlayhead]
  );

  // Load 5ms hi-res waveform envelopes and snap un-trimmed transcript tokens to real vocal onsets/offsets
  useEffect(() => {
    if (state.tracks.length === 0 || state.blocks.length === 0) return;
    let cancelled = false;
    const targets = state.tracks.filter((tr) => Boolean(tr.filePath || tr.audioUrl));
    if (targets.length === 0) return;

    Promise.all(
      targets.map(async (tr) => {
        const env = await loadTrackHiResEnvelope(tr);
        return { tr, env };
      })
    ).then((results) => {
      if (cancelled) return;
      let hasNewRefinementTarget = false;
      for (const { tr, env } of results) {
        if (!env || env.numBins < 32) continue;
        hiResEnvelopesRef.current.set(tr.id, env);
        const sig = `${state.projectTitle}::${tr.id}::${tr.filePath || tr.audioUrl || ''}::${env.numBins}`;
        if (!hiResRefinedSigRef.current.has(sig)) {
          hiResRefinedSigRef.current.add(sig);
          hasNewRefinementTarget = true;
        }
      }
      if (!hasNewRefinementTarget) return;
      setState((prev) => {
        if (prev.blocks.length === 0 || prev.tracks.length === 0) return prev;
        const refined = refineProjectBlocksWithWaveform(
          prev.blocks,
          prev.tracks,
          prev.recordingMode,
          hiResEnvelopesRef.current
        );
        return refined === prev.blocks ? prev : { ...prev, blocks: refined };
      });
    });

    return () => {
      cancelled = true;
    };
  }, [state.projectTitle, state.tracks, state.blocks.length]);

  // Pre-warm <audio> elements whenever imported tracks change so pressing Space starts with 0ms lag
  useEffect(() => {
    if (state.tracks.length > 0) {
      if (isTauriRuntime()) {
        void ensureNativeAudioServerPort().then(() => {
          audioPreview.preloadTracks(stateRef.current);
        });
      } else {
        audioPreview.preloadTracks(state);
      }
    } else {
      audioPreview.preloadTracks(state);
    }
  }, [
    state.tracks,
    state.proxyEditingEnabled,
    state.loudnessAligned,
    state.introBgm,
    state.outroBgm,
    state.introVoiceover,
    state.coldOpenEnabled,
    state.highlights,
  ]);

  // Subscribe to real-time Tauri backend "load-progress" events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void ensureNativeAudioServerPort();
    let unlistenFn: (() => void) | null = null;
    let unlistenCloseProjectFn: (() => void) | null = null;
    let unlistenExportMp3Fn: (() => void) | null = null;
    void import('@tauri-apps/api/event').then(({ listen }) => {
      void listen('close-project', () => {
        closeProjectToWelcomeRef.current?.();
      }).then((fn) => {
        unlistenCloseProjectFn = fn;
      });
      void listen('export-mp3', () => {
        stableQuickExportMp3();
      }).then((fn) => {
        unlistenExportMp3Fn = fn;
      });
      void listen<{ percent: number; stage: string; message: string }>(
        'load-progress',
        (event) => {
          setLoadingProgress((prev) =>
            prev.active
              ? (() => {
                  const rawPct = event.payload.percent;
                  const mappedPct =
                    event.payload.stage === 'asr_ai'
                      ? rawPct <= 60
                        ? 35
                        : rawPct >= 91
                        ? 92
                        : Math.round(35 + ((rawPct - 60) / (91 - 60)) * (92 - 35))
                      : rawPct;
                  return {
                    ...prev,
                    percent: Math.max(prev.percent, mappedPct),
                    stage: event.payload.stage,
                    message: event.payload.message,
                  };
                })()
              : prev
          );
        }
      ).then((fn) => {
        unlistenFn = fn;
      });
    });

    return () => {
      if (unlistenFn) unlistenFn();
      if (unlistenCloseProjectFn) unlistenCloseProjectFn();
      if (unlistenExportMp3Fn) unlistenExportMp3Fn();
    };
  }, []);

  // Hardware-locked 60fps requestAnimationFrame multi-track playback loop (zero stutter / zero pause-thrashing)
  useEffect(() => {
    if (!isPlaying) {
      audioPreview.pauseMultiTrackPlayback();
      resetAutoCruiseTimerAndRestoreBaseRate({ liveAudio: false });
      return;
    }
    if (timelineRef.current.totalEditedDurationSec <= 0.05) {
      setIsPlaying(false);
      return;
    }

    // 到达时间轴结尾时停留在结尾处，不再自动跳回片头 00:00
    if (playheadRef.current >= timelineRef.current.totalEditedDurationSec - 0.05) {
      const endSec = Number(timelineRef.current.totalEditedDurationSec.toFixed(3));
      playheadRef.current = endSec;
      setPlayheadSec(endSec);
      isPlayingRef.current = false;
      audioPreview.pauseMultiTrackPlayback();
      setIsPlaying(false);
      return;
    }

    let rafId = 0;
    let cancelled = false;
    let lastFrameMs = performance.now();

    const tick = (nowMs: number) => {
      if (cancelled || !isPlayingRef.current) {
        return;
      }
      const dtRealSec = Math.min(0.12, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      let curState = stateRef.current;
      const curTimeline = timelineRef.current;
      const {
        nextPlayheadSec: nextSec,
        resolved,
        holdingForAudio,
      } = audioPreview.advanceAndSyncPlayback(
        curState,
        curTimeline,
        playheadRef.current,
        dtRealSec
      );

      if (curState.autoCruiseEnabled && !hoverScrubActiveRef.current && !holdingForAudio) {
        autoCruiseElapsedRealSecRef.current += dtRealSec;
        if (
          shouldTriggerAutoCruiseBoost({
            enabled: true,
            alreadyBoosted: autoCruiseBoostedRef.current,
            elapsedRealSec: autoCruiseElapsedRealSecRef.current,
            delaySec: curState.autoCruiseDelaySec,
          })
        ) {
          autoCruiseBoostedRef.current = true;
          const targetRate = clampAutoCruiseTargetRate(
            curState.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE
          );
          curState = { ...curState, playbackRate: targetRate };
          stateRef.current = curState;
          audioPreview.setLivePlaybackRate(targetRate);
          React.startTransition(() => {
            setState((prev) =>
              prev.autoCruiseEnabled ? { ...prev, playbackRate: targetRate } : prev
            );
          });
        }
      }

      if (nextSec >= curTimeline.totalEditedDurationSec) {
        if (playheadRef.current >= curTimeline.totalEditedDurationSec - 0.08) {
          const endSec = Number(curTimeline.totalEditedDurationSec.toFixed(3));
          playheadRef.current = endSec;
          setGlobalPlayheadSec(endSec);
          const resolvedEnd = resolveEditedPlayheadToSource(curState, curTimeline, endSec);
          syncActiveTargetForPlayhead(curState, curTimeline, endSec, resolvedEnd);
          isPlayingRef.current = false;
          setIsPlaying(false);
          audioPreview.pauseMultiTrackPlayback();
          return;
        }
        playheadRef.current = Math.min(
          curTimeline.totalEditedDurationSec - 0.001,
          playheadRef.current + dtRealSec * (curState.playbackRate || 1.0)
        );
      } else {
        playheadRef.current = nextSec;
      }

      // Update global playheadStore at full 60fps without triggering App-wide React re-renders
      setGlobalPlayheadSec(playheadRef.current);

      const preResolved =
        resolved && Math.abs(playheadRef.current - nextSec) < 0.001 ? resolved : undefined;
      syncActiveTargetForPlayhead(curState, curTimeline, playheadRef.current, preResolved);

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  // Lightweight live playbackRate update (no seek / no AutoSolo re-eval / no buffer reset)
  useEffect(() => {
    if (isPlaying && isPlayingRef.current && !hoverScrubActiveRef.current) {
      audioPreview.setLivePlaybackRate(state.playbackRate || 1.0);
    }
  }, [isPlaying, state.playbackRate]);

  // Immediately update live track gains / BGM beds if user toggles Solo/Mute/Loudness/BGM while playing
  useEffect(() => {
    if (lastLiveSyncedStateRef.current === state) {
      lastLiveSyncedStateRef.current = null;
      return;
    }
    if (isPlaying && isPlayingRef.current) {
      audioPreview.syncMultiTrackPlayback(state, timeline, playheadRef.current, true);
    }
  }, [
    isPlaying,
    state.loudnessAligned,
    state.deClickEnabled,
    state.deClickStrength,
    state.autoSoloMode,
    state.duckAttenuationDb,
    state.tracks,
    state.blocks,
    state.trackMuteRanges,
    state.bleepRanges,
    state.introVoiceover,
    state.introBgm,
    state.outroBgm,
  ]);

  const handleGlobalKeyDown = useLatestCallback((e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    const isSliderOrCheckbox =
      target instanceof HTMLInputElement &&
      (target.type === 'range' || target.type === 'checkbox' || target.type === 'radio');
    const inInput =
      !isSliderOrCheckbox &&
      (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || target?.isContentEditable);

    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      closeProjectToWelcomeRef.current?.();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newEmptyProjectRef.current?.();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void handleSaveProjectFile(e.shiftKey);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      void handleOpenProjectFile();
      return;
    }
    if (
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      (e.key.toLowerCase() === 'e' || e.code === 'KeyE')
    ) {
      e.preventDefault();
      if (!loadingProgress.active) {
        if (state.tracks.length === 0) {
          notify('当前工程暂无可导出的音轨');
        } else {
          void handleExportMasterAudio(e.shiftKey ? 'wav' : 'mp3');
        }
      }
      return;
    }
    if (!inInput && (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      if (undoStackRef.current.length > 0) {
        e.preventDefault();
        handleUndoLastEdit();
      }
      return;
    }

    if (
      inInput ||
      importModalOpen ||
      retranscribeModalOpen ||
      pendingImportFiles !== null ||
      cloudAsrFallbackPrompt !== null ||
      depGuideModalOpen ||
      updateModalOpen ||
      aiPlatformModalOpen ||
      subtitleModalOpen ||
      transcriptOptimizeModalOpen ||
      auxLibraryModal.open ||
      loadingProgress.active ||
      globalEditingHighlight !== null
    )
      return;

    if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === '?' || (e.shiftKey && e.key === '/'))) {
      e.preventDefault();
      setShortcutsModalOpen((v) => !v);
      return;
    }

    if (shortcutsModalOpen) return;

    // 切换视图快捷键: ⌥ 1 (剪辑视图) / ⌥ 2 (文稿视图) / ⌥ 5 (录制视图) / ⌥ 6 (策划视图) / ⌥ 7 (发布视图)
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      if (e.key === '1' || e.key === '3' || e.key === '4') {
        e.preventDefault();
        mutateProject((p) => ({ ...p, workspaceLayout: 'multitrack' }));
        return;
      }
      if (e.key === '2') {
        e.preventDefault();
        mutateProject((p) => ({ ...p, workspaceLayout: 'transcript' }));
        return;
      }
      if (e.key === '5') {
        e.preventDefault();
        mutateProject((p) => ({ ...p, workspaceLayout: 'record' }));
        return;
      }
      if (e.key === '6') {
        e.preventDefault();
        mutateProject((p) => ({ ...p, workspaceLayout: 'plan' }));
        return;
      }
      if (e.key === '7') {
        e.preventDefault();
        mutateProject((p) => ({ ...p, workspaceLayout: 'publish' }));
        return;
      }
    }

    // 折叠区域快捷键: ⌘ [ (折叠/展开左侧音轨栏) / ⌘ ] (折叠/展开右侧AI栏)
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      if (e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setActiveAdminPage((prev) => (prev === 'ai_usage' ? 'none' : 'ai_usage'));
        return;
      }
      if (e.key === '[' || e.key === '【') {
        e.preventDefault();
        setLeftPaneCollapsed((v) => !v);
        return;
      }
      if (e.key === ']' || e.key === '】') {
        e.preventDefault();
        setRightPaneCollapsed((v) => !v);
        return;
      }
    }

    if (e.key === 'Escape' && selectedIds.size > 0) {
      e.preventDefault();
      setSelectedIds(new Set());
      return;
    }

    const isDeleteOrBackspace = e.key === 'Backspace' || e.key === 'Delete';
    const isPlainDelete =
      isDeleteOrBackspace && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const isCmdShiftDelete =
      isDeleteOrBackspace && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey;
    if ((isPlainDelete || isCmdShiftDelete) && selectedIds.size > 0) {
      e.preventDefault();
      handleRippleDeleteSelected();
      return;
    }

    const lower = e.key.toLowerCase();
    if (!e.metaKey && !e.ctrlKey && !e.altKey && lower === 'b' && selectedIds.size > 0) {
      e.preventDefault();
      handleBleepSelected();
      return;
    }

    const isSpaceKey =
      e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
    const isPlayToggleKey =
      isSpaceKey || (!e.metaKey && !e.ctrlKey && !e.altKey && lower === 'k');

    if (isPlayToggleKey) {
      const curLayout = stateRef.current.workspaceLayout ?? 'multitrack';
      if (curLayout === 'intro' || curLayout === 'outro' || introEditorOpen) {
        return;
      }
      e.preventDefault();
      if (e.repeat) return;
      if (isSpaceKey) {
        spaceKeyHandledRef.current = true;
      }
      if (target && (isSliderOrCheckbox || tag === 'BUTTON')) {
        target.blur();
      }
      if (
        document.activeElement instanceof HTMLElement &&
        (document.activeElement.tagName === 'BUTTON' ||
          (document.activeElement instanceof HTMLInputElement &&
            (document.activeElement.type === 'range' ||
              document.activeElement.type === 'checkbox' ||
              document.activeElement.type === 'radio')))
      ) {
        document.activeElement.blur();
      }
      handleTogglePlay();
      return;
    }

    if (state.tracks.length === 0) return; else if (e.key === 'ArrowLeft' || (!e.metaKey && !e.ctrlKey && lower === 'j')) {
      e.preventDefault();
      stepPlayhead(e.shiftKey ? -1 : -5);
    } else if (e.key === 'ArrowRight' || (!e.metaKey && !e.ctrlKey && lower === 'l')) {
      e.preventDefault();
      stepPlayhead(e.shiftKey ? 1 : 5);
    } else if (e.key === 'Home' || (!e.metaKey && !e.ctrlKey && e.key === '0')) {
      e.preventDefault();
      seekToSec(0);
    } else if (e.key === '[' || e.key === '【') {
      e.preventDefault();
      const curr = stateRef.current.playbackRate || 1.0;
      const prevIdx = Math.max(
        0,
        PLAYBACK_RATES.findIndex((r) => r >= curr - 0.01) - 1
      );
      handleChangePlaybackRate(PLAYBACK_RATES[prevIdx]);
    } else if (e.key === ']' || e.key === '】') {
      e.preventDefault();
      const curr = stateRef.current.playbackRate || 1.0;
      const curIdx = PLAYBACK_RATES.findIndex((r) => r >= curr - 0.01);
      const nextIdx = Math.min(
        PLAYBACK_RATES.length - 1,
        (curIdx === -1 ? 1 : curIdx) + 1
      );
      handleChangePlaybackRate(PLAYBACK_RATES[nextIdx]);
    } else if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.key === '\\' || e.key === '、' || e.code === 'Backslash')
    ) {
      e.preventDefault();
      handleToggleAutoCruise();
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && lower === 'n') {
      e.preventDefault();
      const nextMode: WaveformSelectionMode =
        (state.waveformSelectionMode ?? 'snap') === 'snap' ? 'free' : 'snap';
      stableSetWaveformSelectionMode(nextMode);
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && lower === 'r') {
      e.preventDefault();
      stableToggleCutPrerollEnabled();
    }
  });

  // Global keyboard shortcuts: Play/Pause (Space/K), Seek (←/→/J/L/0/Home), Speed ([/]), Undo (⌘Z), Save/Open, Delete
  useEffect(() => {
    const handleGlobalKeyUpCapture = (e: KeyboardEvent) => {
      const isSpace = e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
      if (isSpace && spaceKeyHandledRef.current) {
        spaceKeyHandledRef.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('keyup', handleGlobalKeyUpCapture, true);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      window.removeEventListener('keyup', handleGlobalKeyUpCapture, true);
    };
  }, [handleGlobalKeyDown]);

  // ==================== Local AI Platform Config (~/.tapwave/ai_config.json) ====================

  useEffect(() => {
    let cancelled = false;
    void loadAiPlatformConfigLocal().then((cfg) => {
      if (cancelled) return;
      setAiPlatformConfig(cfg);
      aiPlatformConfigRef.current = cfg;
      setState((prev) => applyPlatformConfigToProjectState(prev, cfg));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveAiPlatformConfig = useCallback(
    async (nextConfig: AiPlatformConfig) => {
      const { path, config: saved } = await saveAiPlatformConfigLocal(nextConfig);
      setAiPlatformConfig(saved);
      aiPlatformConfigRef.current = saved;
      setState((prev) => applyPlatformConfigToProjectState(prev, saved));
      notify(`🔐 AI 配置已保存到本地文件 (${path})，绝不会随工程上传`);
    },
    [notify]
  );

  const syncProjectAuthTokens = useCallback((nextToken?: string) => {
    const cleanToken = nextToken?.trim() || undefined;
    const patchProjectAuth = (proj: PodcastProjectState): PodcastProjectState => ({
      ...proj,
      llmConfig: proj.llmConfig ? { ...proj.llmConfig, authToken: cleanToken } : proj.llmConfig,
      asrConfig: proj.asrConfig ? { ...proj.asrConfig, authToken: cleanToken } : proj.asrConfig,
    });
    setState((prev) => patchProjectAuth(prev));
    setProjectTabs((prevTabs) => {
      const nextTabs = prevTabs.map((t) => ({
        ...t,
        state: patchProjectAuth(t.state),
      }));
      projectTabsRef.current = nextTabs;
      return nextTabs;
    });
  }, []);

  const handleAccountAuthExpired = useCallback(
    (reason?: string) => {
      clearAccountSession();
      setAccountSession(null);
      setWalletBalancePoints(null);
      setWalletTransactions([]);
      setEntitlements(DEFAULT_FREE_ENTITLEMENTS);
      setSubscriptionInfo(null);
      setCachedAllowByok(false);
      saveCachedUserEntitlements(null);
      syncProjectAuthTokens(undefined);
      const cleanReason =
        reason?.trim() || '登录状态已过期或未登录，请重新登录声裁账号后使用云端 AI 服务';
      setAccountModalTab('plans');
      setAccountBannerMsg(cleanReason);
      setAccountLoginModalOpen(true);
      notify(`🔐 ${cleanReason}`);
    },
    [notify, syncProjectAuthTokens]
  );

  useEffect(() => {
    let cancelled = false;
    if (!accountSession || accountSession.provider === 'demo' || !accountSession.token) {
      setWalletBalancePoints(null);
      setWalletTransactions([]);
      setEntitlements(DEFAULT_FREE_ENTITLEMENTS);
      setSubscriptionInfo(null);
      setCachedAllowByok(false);
      saveCachedUserEntitlements(null);
      return;
    }

    setState((prev) =>
      prev.llmConfig && prev.llmConfig.authToken !== accountSession.token
        ? { ...prev, llmConfig: { ...prev.llmConfig, authToken: accountSession.token } }
        : prev
    );

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let lastRefreshAt = 0;

    const refreshWallet = (allowRetry = false) => {
      lastRefreshAt = Date.now();
      void Promise.allSettled([
        fetchUserWallet(getCloudBaseUrl(), accountSession.token),
        fetchUserEntitlements(getCloudBaseUrl(), accountSession.token),
      ]).then(([walletRes, entRes]) => {
        if (cancelled) return;
        if (walletRes.status === 'fulfilled') {
          setWalletBalancePoints(walletRes.value.wallet.balancePoints);
          setWalletTransactions(walletRes.value.transactions || []);
        }
        if (entRes.status === 'fulfilled') {
          setEntitlements(entRes.value.entitlements);
          setSubscriptionInfo(entRes.value.subscription);
          setCachedAllowByok(entRes.value.entitlements.allowByok);
          saveCachedUserEntitlements(entRes.value.entitlements, accountSession.user.id);
          if (walletRes.status === 'rejected' && entRes.value.wallet) {
            setWalletBalancePoints(entRes.value.wallet.balancePoints);
          }
        } else if (walletRes.status === 'fulfilled' && walletRes.value.subscription) {
          const sub = walletRes.value.subscription;
          const derivedEnt = getEntitlementsForTier(sub.tier, sub.currentPeriodEnd);
          setSubscriptionInfo(sub);
          setEntitlements(derivedEnt);
          saveCachedUserEntitlements(derivedEnt, accountSession.user.id);
        } else if (walletRes.status === 'rejected' && entRes.status === 'rejected') {
          const wErr = parseBillingError(String(walletRes.reason || ''));
          const eErr = parseBillingError(String(entRes.reason || ''));
          if (wErr.kind === 'auth' || eErr.kind === 'auth') {
            handleAccountAuthExpired('登录状态已过期，请重新登录声裁账号');
            return;
          }
          if (allowRetry) {
            retryTimer = setTimeout(() => {
              if (!cancelled) {
                refreshWallet(false);
              }
            }, 2500);
          }
        } else if (allowRetry) {
          retryTimer = setTimeout(() => {
            if (!cancelled) {
              refreshWallet(false);
            }
          }, 2500);
        }
      });
    };

    refreshWallet(true);

    void fetchXfyunVoiceprintLibrary({
      cloudBaseUrl: getCloudBaseUrl(),
      authToken: accountSession.token,
    })
      .then((res) => {
        if (!cancelled) {
          setVoiceprintProfiles(res.profiles);
        }
      })
      .catch(() => {});

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleWalletChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ balancePoints?: number }>).detail;
      if (typeof detail?.balancePoints === 'number' && Number.isFinite(detail.balancePoints)) {
        if (!cancelled) {
          setWalletBalancePoints(detail.balancePoints);
        }
        return;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!cancelled) {
          refreshWallet(false);
        }
      }, 800);
    };

    const handleWindowFocusSync = () => {
      if (cancelled) return;
      const latestSession = loadAccountSession();
      if (
        (latestSession?.token || '') !== accountSession.token ||
        (latestSession?.user?.id || '') !== accountSession.user.id
      ) {
        setAccountSession(latestSession);
        return;
      }
      const cachedEnt = loadCachedUserEntitlements(accountSession.user.id);
      if (cachedEnt.tier !== 'free') {
        setEntitlements((prev) =>
          prev.tier === cachedEnt.tier && prev.periodEnd === cachedEnt.periodEnd ? prev : cachedEnt
        );
      }
      if (Date.now() - lastRefreshAt >= 15000) {
        refreshWallet(false);
      }
    };

    window.addEventListener(WALLET_BALANCE_CHANGED_EVENT, handleWalletChanged);
    window.addEventListener('focus', handleWindowFocusSync);
    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener(WALLET_BALANCE_CHANGED_EVENT, handleWalletChanged);
      window.removeEventListener('focus', handleWindowFocusSync);
    };
  }, [accountSession]);

  // 跨窗口同步登录会话与会员权益（例如在主窗口登录或升级套餐后，已打开的工程窗口立即同步）
  useEffect(() => {
    const syncFromLocalStorage = () => {
      const latestSession = loadAccountSession();
      setAccountSession((prev) => {
        if (
          (prev?.token || '') === (latestSession?.token || '') &&
          (prev?.user?.id || '') === (latestSession?.user?.id || '')
        ) {
          return prev;
        }
        return latestSession;
      });
      if (latestSession && latestSession.provider !== 'demo' && latestSession.token) {
        const cachedEnt = loadCachedUserEntitlements(latestSession.user.id);
        setEntitlements((prev) =>
          prev.tier === cachedEnt.tier && prev.periodEnd === cachedEnt.periodEnd ? prev : cachedEnt
        );
        setCachedAllowByok(cachedEnt.allowByok);
      } else {
        setEntitlements(DEFAULT_FREE_ENTITLEMENTS);
        setCachedAllowByok(false);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (
        e.key === ACCOUNT_SESSION_STORAGE_KEY ||
        e.key === CACHED_ENTITLEMENTS_KEY ||
        e.key === null
      ) {
        syncFromLocalStorage();
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', syncFromLocalStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', syncFromLocalStorage);
    };
  }, []);

  const applyMatchedVoiceprintsToTracks = useCallback(
    (
      tracks: SpeakerTrack[],
      matchedTracks?: SidecarTranscribeResponseDto['matchedTracks']
    ): SpeakerTrack[] => {
      if (!matchedTracks) return tracks;
      return tracks.map((tr) => {
        const hit = matchedTracks[tr.id];
        if (!hit) return tr;
        const matchedName = String(hit.speakerName || hit.name || '').trim();
        const role: SpeakerRole =
          hit.role === 'host' || hit.role === 'co_host' || hit.role === 'guest'
            ? hit.role
            : tr.role;
        return {
          ...tr,
          name: matchedName || tr.name,
          role,
          roleLabel:
            role === 'host'
              ? '主持人 Host'
              : role === 'co_host'
              ? '常驻主播 Co-Host'
              : role === 'guest'
              ? '飞行嘉宾 Guest'
              : tr.roleLabel,
          voiceprintProfileId: hit.profileId ?? tr.voiceprintProfileId,
          voiceprintFeatureId: hit.featureId ?? tr.voiceprintFeatureId,
          voiceprintMatchScore:
            typeof hit.score === 'number' ? hit.score : tr.voiceprintMatchScore,
        };
      });
    },
    []
  );

  // 启动或账号登录变更时，静默从云端预拉取最新节目策划单，避免首次打开看到过时本地缓存
  useEffect(() => {
    const token = accountSession?.token;
    if (!token || accountSession?.provider === 'demo') return;
    let cancelled = false;
    void fetchPlanningStudioFromCloud(token)
      .then((res) => {
        if (cancelled || !res.state || typeof res.state !== 'object') return;
        const cloudMigrated = migratePlanningStudioState(res.state as any);
        if (res.updatedAt && !cloudMigrated.updatedAt) {
          cloudMigrated.updatedAt = res.updatedAt;
        }
        const localStudio = loadPlanningStudioState();
        const cloudLatest = getPlanningStudioLatestTimestamp(cloudMigrated, res.updatedAt);
        const localLatest = getPlanningStudioLatestTimestamp(localStudio);
        const localHasContent =
          (localStudio.shows?.length || 0) > 0 || (localStudio.plans?.length || 0) > 0;
        if (
          !localHasContent ||
          (cloudLatest && (!localLatest || cloudLatest.localeCompare(localLatest) >= 0))
        ) {
          savePlanningStudioState(cloudMigrated);
        }
      })
      .catch(() => {
        // ignore background prefetch errors
      });
    return () => {
      cancelled = true;
    };
  }, [accountSession?.token, accountSession?.provider]);

  const handleRefreshVoiceprintLibrary = useCallback(async () => {
    if (!accountSession?.token) return;
    setVoiceprintLoading(true);
    try {
      const res = await fetchXfyunVoiceprintLibrary({
        cloudBaseUrl: getCloudBaseUrl(),
        authToken: accountSession.token,
      });
      setVoiceprintProfiles(res.profiles);
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步讯飞声纹库失败');
    } finally {
      setVoiceprintLoading(false);
    }
  }, [accountSession, notify]);

  const handleEnrollTrackVoiceprint = useCallback(
    async (trackId: string, existingProfileId?: string) => {
      if (!accountSession?.token || accountSession.provider === 'demo') {
        notify('请先登录声裁账号后再保存讯飞声纹特征');
        setAccountLoginModalOpen(true);
        return;
      }
      const tr = stateRef.current.tracks.find((t) => t.id === trackId);
      if (!tr || !tr.filePath) {
        notify('找不到该音轨对应的本地音频文件');
        return;
      }
      const cleanName = tr.name.trim();
      if (!cleanName) {
        notify('请先为该音轨确认发言人姓名后再保存声纹');
        return;
      }
      const existing =
        voiceprintProfiles.find((p) => p.id === (existingProfileId || tr.voiceprintProfileId)) ||
        voiceprintProfiles.find((p) => p.speakerName.trim() === cleanName);
      if (!existing) {
        if (entitlements.maxVoiceprints <= 0) {
          const msg = '「讯飞持久声纹库」为 Pro 创作版及以上专属功能，升级后可跨期保存发言人声纹';
          notify(`🔒 ${msg}`);
          openBillingUpgradeModal(msg, 'plans');
          return;
        }
        if (voiceprintProfiles.length >= entitlements.maxVoiceprints) {
          const msg = `当前套餐最多保存 ${entitlements.maxVoiceprints} 条持久声纹，升级 Ultra 专业版可解锁无限声纹库`;
          notify(`🔒 ${msg}`);
          openBillingUpgradeModal(msg, 'plans');
          return;
        }
      }
      const segmentsMs = collectSpeakerSegmentsMsFromBlocks(stateRef.current.blocks, tr.id);

      setEnrollingTrackId(trackId);
      try {
        const res = await enrollXfyunVoiceprintWithSidecar({
          filePath: tr.filePath,
          speakerName: cleanName,
          role: tr.role,
          segmentsMs: segmentsMs.length > 0 ? segmentsMs : undefined,
          sourceLabel: stateRef.current.projectTitle || tr.sourceFileName || tr.name,
          profileId: existing?.id,
          featureId: existing?.featureId || tr.voiceprintFeatureId,
          projectName: stateRef.current.projectTitle || '桌面端工程',
        });
        if (!res.ok || !res.profile) {
          throw new Error(res.error || '提取并保存讯飞声纹特征失败');
        }
        const saved = res.profile;
        setVoiceprintProfiles((prev) => upsertCachedXfyunVoiceprint(saved, prev));
        mutateProject(
          (prev) => ({
            ...prev,
            tracks: prev.tracks.map((item) =>
              item.id === trackId
                ? {
                    ...item,
                    voiceprintProfileId: saved.id,
                    voiceprintFeatureId: saved.featureId,
                  }
                : item
            ),
          }),
          false
        );
        notify(
          `✅ 已保存「${saved.speakerName}」的讯飞声纹特征（样本 ${(
            (res.sampleDurationMs || saved.sampleDurationMs || 0) / 1000
          ).toFixed(1)}s），后续工程将自动复用识别`
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : '保存讯飞声纹特征失败');
      } finally {
        setEnrollingTrackId(null);
      }
    },
    [accountSession, voiceprintProfiles, mutateProject, notify]
  );

  const handleIdentifyTracksByVoiceprint = useCallback(async () => {
    if (!accountSession?.token || accountSession.provider === 'demo') {
      notify('请先登录声裁账号后再使用声纹库识别');
      setAccountLoginModalOpen(true);
      return;
    }
    const candidateTracks = stateRef.current.tracks.filter(
      (t) => !t.isRef && Boolean(t.filePath)
    );
    if (candidateTracks.length === 0) {
      notify('当前工程没有可识别的独立发言人音轨');
      return;
    }
    setIdentifyingVoiceprints(true);
    try {
      const res = await identifyTracksWithXfyunVoiceprint({
        tracks: candidateTracks.map((t) => {
          const segs = collectSpeakerSegmentsMsFromBlocks(stateRef.current.blocks, t.id);
          return {
            id: t.id,
            filePath: t.filePath!,
            segmentsMs: segs.length > 0 ? segs : undefined,
          };
        }),
        projectName: stateRef.current.projectTitle || '桌面端工程',
      });
      const matches = res.matches || {};
      const hitEntries = Object.entries(matches);
      if (hitEntries.length === 0) {
        notify('未在已保存声纹库中匹配到高置信度发言人');
        return;
      }
      mutateProject(
        (prev) => ({
          ...prev,
          tracks: prev.tracks.map((tr) => {
            const hit = matches[tr.id];
            if (!hit || !hit.speakerName) return tr;
            const role: SpeakerRole =
              hit.role === 'host' || hit.role === 'co_host' || hit.role === 'guest'
                ? hit.role
                : tr.role;
            return {
              ...tr,
              name: hit.speakerName,
              role,
              roleLabel:
                role === 'host'
                  ? '主持人 Host'
                  : role === 'co_host'
                  ? '常驻主播 Co-Host'
                  : '飞行嘉宾 Guest',
              voiceprintProfileId: hit.profileId || tr.voiceprintProfileId,
              voiceprintFeatureId: hit.featureId || tr.voiceprintFeatureId,
              voiceprintMatchScore: hit.score,
            };
          }),
          highlights: prev.highlights.map((hl) => {
            const hit = matches[hl.speakerId];
            return hit?.speakerName ? { ...hl, speakerName: hit.speakerName } : hl;
          }),
          shownotes: prev.shownotes
            ? {
                ...prev.shownotes,
                guests: prev.shownotes.guests.map((g) => {
                  const hit = g.trackId ? matches[g.trackId] : undefined;
                  return hit?.speakerName ? { ...g, name: hit.speakerName } : g;
                }),
              }
            : prev.shownotes,
        }),
        true
      );
      const summary = hitEntries
        .map(([, m]) => `${m.speakerName}(${Math.round((m.score || 0) * 100)}%)`)
        .join('、');
      notify(`🎯 讯飞声纹库匹配成功 ${hitEntries.length}/${candidateTracks.length} 条音轨：${summary}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '讯飞声纹库匹配失败');
    } finally {
      setIdentifyingVoiceprints(false);
    }
  }, [accountSession, mutateProject, notify]);

  const handleUpdateVoiceprintProfile = useCallback(
    async (
      profileId: string,
      patch: { speakerName?: string; role?: SpeakerRole | string; notes?: string }
    ) => {
      if (!accountSession?.token) return;
      const updated = await updateXfyunVoiceprintProfile(profileId, patch, {
        cloudBaseUrl: getCloudBaseUrl(),
        authToken: accountSession.token,
      });
      setVoiceprintProfiles((prev) => upsertCachedXfyunVoiceprint(updated, prev));
      notify(`已更新声纹档案「${updated.speakerName}」`);
    },
    [accountSession, notify]
  );

  const handleDeleteVoiceprintProfile = useCallback(
    async (profileId: string) => {
      if (!accountSession?.token) return;
      await deleteXfyunVoiceprintProfile(profileId, {
        cloudBaseUrl: getCloudBaseUrl(),
        authToken: accountSession.token,
      });
      setVoiceprintProfiles((prev) => prev.filter((p) => p.id !== profileId));
      notify('已删除该讯飞声纹档案');
    },
    [accountSession, notify]
  );

  const openBillingUpgradeModal = useCallback(
    (reason: string, tab: 'plans' | 'wallet' = 'plans') => {
      setAccountModalTab(tab);
      setAccountBannerMsg(reason);
      setAccountLoginModalOpen(true);
    },
    []
  );

  const requireEntitlement = useCallback(
    (gateKey: ModuleGateKey, featureLabel: string): boolean => {
      if (canUseModuleFeature(entitlements, gateKey)) {
        return true;
      }
      const requiredTier = getRequiredTierForGate(gateKey);
      const tierLabel =
        requiredTier === 'dev'
          ? 'Dev 会员'
          : requiredTier === 'studio'
            ? 'Ultra 专业版'
            : 'Pro 创作版及以上';
      const msg = `「${featureLabel}」为${tierLabel}专属功能，请先升级套餐或登录已开通账号`;
      notify(`🔒 ${msg}`);
      openBillingUpgradeModal(msg, 'plans');
      return false;
    },
    [entitlements, notify, openBillingUpgradeModal]
  );

  const handleAccountLoginSuccess = useCallback(
    async (nextSession: AccountAuthSession) => {
      saveAccountSession(nextSession);
      setAccountSession(nextSession);
      syncProjectAuthTokens(nextSession.token);
      notify(`账号登录成功：欢迎回来，${nextSession.user.nickname}`);
    },
    [notify, syncProjectAuthTokens]
  );

  const handleAccountSessionUpdated = useCallback(
    async (nextSession: AccountAuthSession, toastMsg?: string) => {
      saveAccountSession(nextSession);
      setAccountSession(nextSession);
      if (toastMsg) {
        notify(toastMsg);
      }
    },
    [notify]
  );

  const handleAccountLogout = useCallback(async () => {
    clearAccountSession();
    setAccountSession(null);
    setWalletBalancePoints(null);
    setEntitlements(DEFAULT_FREE_ENTITLEMENTS);
    setSubscriptionInfo(null);
    setCachedAllowByok(false);
    saveCachedUserEntitlements(null);
    setAccountLoginModalOpen(false);
    syncProjectAuthTokens(undefined);
    notify('已退出账号登录');
  }, [notify, syncProjectAuthTokens]);

  // ==================== Project File Management (New / Open / Save / Save As) ====================

  const applyLoadedProject = useCallback(
    (loaded: PodcastProjectState) => {
      audioPreview.stopAll();
      setIsPlaying(false);
      const targetTl = getCachedEditedTimeline(loaded);
      const maxDur = targetTl.totalEditedDurationSec;
      const rawSaved = loaded.savedPlayheadSec ?? 0;
      const targetSec = Math.max(
        0,
        maxDur > 0 ? Math.min(maxDur, rawSaved) : rawSaved
      );
      const clampedTarget = Number(targetSec.toFixed(3));
      playheadRef.current = clampedTarget;
      setPlayheadSec(clampedTarget);
      const resolved = resolveEditedPlayheadToSource(loaded, targetTl, clampedTarget);
      syncActiveTargetForPlayhead(loaded, targetTl, clampedTarget, resolved);
      audioPreview.requestSeek();
      setSelectedIds(new Set());
      clearUndoHistory();
      if (loaded.planningSnapshot) {
        try {
          const currentStudio = loadPlanningStudioState();
          const hasLocalPlan = Boolean(
            (loaded.linkedPlanId &&
              currentStudio.plans.some((p) => p.id === loaded.linkedPlanId)) ||
              (loaded.planningSnapshot.planId &&
                currentStudio.plans.some((p) => p.id === loaded.planningSnapshot!.planId))
          );
          if (!hasLocalPlan) {
            const mergedStudio = mergePlanningSnapshotIntoStudio(
              currentStudio,
              loaded.planningSnapshot,
              loaded.linkedPlanId
            );
            savePlanningStudioState(mergedStudio);
          }
        } catch {
          // ignore planning storage sync error
        }
      }
      const normalizedLoaded =
        loaded.workspaceLayout === 'record' ||
        loaded.workspaceLayout === 'intro' ||
        loaded.workspaceLayout === 'outro'
          ? {
              ...loaded,
              workspaceLayout: (loaded.tracks.length > 0
                ? 'multitrack'
                : loaded.planningSnapshot
                ? 'plan'
                : 'multitrack') as 'multitrack' | 'plan',
            }
          : loaded;
      const nextApplied = applyPlatformConfigToProjectState(
        normalizedLoaded,
        aiPlatformConfigRef.current
      );
      stateRef.current = nextApplied;
      setState(nextApplied);
      setProjectOpenRev((v) => v + 1);
      setIsDirty(false);
      const subInfo = loaded.mountedSubtitleInfo;
      const subMsg = subInfo
        ? subInfo.builtFromSrt
          ? `，已自动挂载字幕 ${subInfo.fileName}（构建 ${subInfo.cueCount} 条文稿）`
          : subInfo.syncedChanges > 0
          ? `，已自动挂载并同步字幕 ${subInfo.fileName}（更新 ${subInfo.syncedChanges} 处）`
          : `，已自动挂载字幕 ${subInfo.fileName}（${subInfo.cueCount} 条）`
        : '';
      const planMsg = loaded.planningSnapshot?.planTitle
        ? `，已恢复规划「${loaded.planningSnapshot.planTitle}」`
        : '';
      if (clampedTarget > 0) {
        notify(
          `📂 已打开工程「${loaded.projectTitle}」（共 ${loaded.tracks.length} 轨${planMsg}${subMsg}，游标已重定位至 ${clampedTarget.toFixed(2)}s）`
        );
      } else {
        notify(`📂 已打开工程「${loaded.projectTitle}」（共 ${loaded.tracks.length} 轨${planMsg}${subMsg}）`);
      }
    },
    [clearUndoHistory, notify]
  );

  const snapshotCurrentTabToList = useCallback(
    (tabs: ProjectTabSnapshot[]): ProjectTabSnapshot[] => {
      const curId = activeTabIdRef.current;
      if (curId === WELCOME_TAB_ID) return tabs;
      const snap: ProjectTabSnapshot = {
        id: curId,
        state: applyEditingTimeDelta(stateRef.current, editingTimeTracker.takePendingSec(Date.now())),
        isDirty: isDirtyRef.current,
        playheadSec: playheadRef.current ?? 0,
        lastAutoSavedAt,
        undoStack: [...undoStackRef.current],
        createdAtMs: Date.now(),
      };
      const exists = tabs.some((t) => t.id === curId);
      return exists
        ? tabs.map((t) => (t.id === curId ? { ...t, ...snap, createdAtMs: t.createdAtMs } : t))
        : [...tabs, snap];
    },
    [lastAutoSavedAt]
  );

  const resetActiveWorkspaceForWelcome = useCallback(() => {
    setActiveTabId(WELCOME_TAB_ID);
    setProjectWindowActive(false);
    setState(createEmptyProjectState());
    setIsDirty(false);
    playheadRef.current = 0;
    setPlayheadSec(0);
    setActivePlaybackTarget(null, null);
    setLastAutoSavedAt(null);
    setSelectedIds(new Set());
    clearUndoHistory();
  }, [clearUndoHistory]);

  const handleSelectProjectTab = useCallback(
    (targetTabId: string) => {
      if (targetTabId === activeTabIdRef.current) return;
      audioPreview.stopAll();
      setIsPlaying(false);
      setActiveAdminPage('none');
      setIntroEditorOpen(false);
      const updatedTabs = snapshotCurrentTabToList(projectTabsRef.current);
      projectTabsRef.current = updatedTabs;
      setProjectTabs(updatedTabs);

      if (targetTabId === WELCOME_TAB_ID) {
        resetActiveWorkspaceForWelcome();
        return;
      }

      const target = updatedTabs.find((t) => t.id === targetTabId);
      if (!target) return;
      setActiveTabId(target.id);
      activeTabIdRef.current = target.id;
      setProjectWindowActive(true);
      stateRef.current = target.state;
      setState(target.state);
      setIsDirty(target.isDirty);
      playheadRef.current = target.playheadSec;
      setPlayheadSec(target.playheadSec);
      syncActiveTargetForPlayhead(
        target.state,
        getCachedEditedTimeline(target.state),
        target.playheadSec
      );
      setLastAutoSavedAt(target.lastAutoSavedAt);
      setSelectedIds(new Set());
      undoStackRef.current = [...target.undoStack];
      setUndoDepth(target.undoStack.length);
      audioPreview.requestSeek();
    },
    [resetActiveWorkspaceForWelcome, snapshotCurrentTabToList]
  );

  const openOrActivateProjectTab = useCallback(
    (
      nextState: PodcastProjectState,
      options?: { isDirty?: boolean; playheadSec?: number; openImport?: boolean }
    ) => {
      const existing = findExistingTabByFilePath(
        projectTabsRef.current,
        nextState.projectFilePath
      );
      if (existing) {
        handleSelectProjectTab(existing.id);
        notify(`📂 已切换到已打开的工程标签「${existing.state.projectTitle}」`);
        return;
      }
      audioPreview.stopAll();
      setIsPlaying(false);
      setActiveAdminPage('none');
      setIntroEditorOpen(false);
      const updatedTabs = snapshotCurrentTabToList(projectTabsRef.current);
      const newId = createProjectTabId(tabSeqRef.current++);
      const startPlayhead = options?.playheadSec ?? 0;
      const newSnap: ProjectTabSnapshot = {
        id: newId,
        state: nextState,
        isDirty: Boolean(options?.isDirty),
        playheadSec: startPlayhead,
        lastAutoSavedAt: null,
        undoStack: [],
        createdAtMs: Date.now(),
      };
      const nextTabs = [...updatedTabs, newSnap];
      projectTabsRef.current = nextTabs;
      setProjectTabs(nextTabs);
      activeTabIdRef.current = newId;
      setActiveTabId(newId);
      setProjectWindowActive(true);
      stateRef.current = nextState;
      setState(nextState);
      setIsDirty(Boolean(options?.isDirty));
      playheadRef.current = startPlayhead;
      setPlayheadSec(startPlayhead);
      syncActiveTargetForPlayhead(
        nextState,
        getCachedEditedTimeline(nextState),
        startPlayhead
      );
      setLastAutoSavedAt(null);
      setSelectedIds(new Set());
      clearUndoHistory();
      if (options?.openImport) {
        setImportModalOpen(true);
      }
    },
    [clearUndoHistory, handleSelectProjectTab, notify, snapshotCurrentTabToList]
  );

  const handleCloseProjectTab = useCallback(
    (closingTabId: string) => {
      if (closingTabId === WELCOME_TAB_ID) return;
      const updatedTabs = snapshotCurrentTabToList(projectTabsRef.current);
      const target = updatedTabs.find((t) => t.id === closingTabId);
      if (!target) return;
      const isPurePlanTab =
        (target.state.workspaceLayout ?? 'multitrack') === 'plan' &&
        target.state.tracks.length === 0;
      const hasContent =
        target.state.tracks.length > 0 ||
        Boolean(target.state.planningSnapshot?.planId || target.state.linkedPlanId);
      if (target.isDirty && hasContent && !isPurePlanTab) {
        const ok = window.confirm(
          `工程「${target.state.projectTitle || '未命名播客工程'}」有未保存的修改，确定关闭此标签页吗？`
        );
        if (!ok) return;
      }

      const { nextTabs, nextActiveTabId } = resolveNextTabAfterClose(
        updatedTabs,
        closingTabId,
        activeTabIdRef.current
      );
      setProjectTabs(nextTabs);

      if (closingTabId !== activeTabIdRef.current) {
        return;
      }

      audioPreview.stopAll();
      setIsPlaying(false);
      setActiveAdminPage('none');
      setIntroEditorOpen(false);

      if (nextActiveTabId === WELCOME_TAB_ID) {
        resetActiveWorkspaceForWelcome();
      } else {
        const nextTab = nextTabs.find((t) => t.id === nextActiveTabId);
        if (nextTab) {
          setActiveTabId(nextTab.id);
          setProjectWindowActive(true);
          setState(nextTab.state);
          setIsDirty(nextTab.isDirty);
          playheadRef.current = nextTab.playheadSec;
          setPlayheadSec(nextTab.playheadSec);
          syncActiveTargetForPlayhead(
            nextTab.state,
            getCachedEditedTimeline(nextTab.state),
            nextTab.playheadSec
          );
          setLastAutoSavedAt(nextTab.lastAutoSavedAt);
          setSelectedIds(new Set());
          undoStackRef.current = [...nextTab.undoStack];
          setUndoDepth(nextTab.undoStack.length);
        }
      }
    },
    [clearUndoHistory, resetActiveWorkspaceForWelcome, snapshotCurrentTabToList]
  );

  const handleNewEmptyProject = () => {
    const nextState = createProjectWithGlobalDefaults();
    openOrActivateProjectTab(nextState);
    const hasOutroDefault = globalAuxItems.some((it) => it.slot === 'outro' && it.isDefault);
    notify(
      hasOutroDefault
        ? '📄 已新建工程标签，并自动载入全局默认片尾 BGM'
        : '📄 已新建空白工程标签'
    );
  };
  newEmptyProjectRef.current = handleNewEmptyProject;

  const handleCloseProjectToWelcome = () => {
    if (activeTabIdRef.current === WELCOME_TAB_ID) return;
    handleCloseProjectTab(activeTabIdRef.current);
  };
  closeProjectToWelcomeRef.current = handleCloseProjectToWelcome;

  const handleSaveProjectFile = async (saveAs = false) => {
    try {
      const currentPlayhead = Number(
        (playheadRef.current ?? 0).toFixed(3)
      );
      const stateToSave = attachLatestLifecycleSnapshots({
        ...state,
        savedPlayheadSec: Math.max(0, currentPlayhead),
      });
      const res = await savePodcraftProject(stateToSave, saveAs);
      if (!res) return;
      setState((prev) => ({
        ...prev,
        linkedPlanId: stateToSave.linkedPlanId ?? prev.linkedPlanId,
        planningSnapshot: stateToSave.planningSnapshot ?? prev.planningSnapshot,
        savedPlayheadSec: stateToSave.savedPlayheadSec,
        projectFilePath: res.savedPath,
        lastSavedAt: res.savedAt,
        subtitleFilePath: res.subtitleFilePath ?? prev.subtitleFilePath,
        subtitleRelativePath: res.subtitleRelativePath ?? prev.subtitleRelativePath,
        subtitleContentHash: res.subtitleContentHash ?? prev.subtitleContentHash,
        subtitleSyncedAt: res.subtitleSyncedAt ?? prev.subtitleSyncedAt,
        mountedSubtitleInfo:
          res.subtitleFilePath && res.subtitleSyncedAt
            ? {
                filePath: res.subtitleFilePath,
                fileName: res.subtitleFilePath.split(/[/\\]/).pop() || res.subtitleFilePath,
                cueCount: res.subtitleCueCount ?? prev.mountedSubtitleInfo?.cueCount ?? 0,
                syncedChanges: 0,
                builtFromSrt: false,
                mountedAt: res.subtitleSyncedAt,
              }
            : prev.mountedSubtitleInfo,
      }));
      recordRecentProject(res.savedPath, stateToSave.projectTitle, {
        tracksCount: stateToSave.tracks?.length,
        durationSec: resolveRecentProjectDurationSec(stateToSave),
      });
      const op = resolveOperationForWorkspaceLayout(stateToSave.workspaceLayout);
      const planIdToSync =
        stateToSave.linkedPlanId || stateToSave.planningSnapshot?.planId;
      if (planIdToSync && res.savedPath) {
        syncRecordingArtifactsToPlan(planIdToSync, {
          projectFilePath: res.savedPath,
          projectTitle: stateToSave.projectTitle,
          operation: { ...op, at: res.savedAt },
        });
      } else if (res.savedPath) {
        recordPlanOperation(
          { projectFilePath: res.savedPath },
          { ...op, at: res.savedAt }
        );
      }
      setRecentProjects(loadRecentProjects());
      setIsDirty(false);
      const srtNote = res.subtitleFilePath
        ? `（已同步字幕 ${res.subtitleFilePath.split(/[/\\]/).pop()}）`
        : '';
      notify(
        currentPlayhead > 0
          ? `💾 工程已保存: ${res.savedPath}${srtNote}（游标已记录在 ${currentPlayhead.toFixed(2)}s）`
          : `💾 工程已保存: ${res.savedPath}${srtNote}`
      );
    } catch (err) {
      notify(`保存工程失败: ${String(err)}`);
    }
  };

  const handleOpenProjectFilePath = useCallback(
    async (filePath: string, options?: { stayInPlanView?: boolean }) => {
      if (!isTauriRuntime() && !/^https?:\/\//i.test(filePath)) return;
      const allTabs = snapshotCurrentTabToList(projectTabsRef.current);
      const existing = findExistingTabByFilePath(allTabs, filePath);
      if (existing) {
        handleSelectProjectTab(existing.id);
        if (options?.stayInPlanView) {
          setState((prev) => ({ ...prev, workspaceLayout: 'plan' }));
        } else {
          notify(`📂 已切换到已打开的工程标签「${existing.state.projectTitle}」`);
        }
        return;
      }
      try {
        if (!options?.stayInPlanView) {
          setLoadingProgress({
            active: true,
            title: '正在加载播客工程文件 (.podcraft)',
            stage: 'project_read',
            percent: 15,
            message: `正在读取 ${filePath.split(/[/\\]/).pop()}...`,
            startedAtMs: Date.now(),
          });
        }
        const loaded = /^https?:\/\//i.test(filePath)
          ? await peekPodcraftProjectFromPathOrUrl(filePath)
          : await loadPodcraftProjectFromPath(filePath);
        if (!loaded) return;
        const nextLoaded = options?.stayInPlanView
          ? { ...loaded, workspaceLayout: 'plan' as const }
          : loaded;
        if (!options?.stayInPlanView) {
          setLoadingProgress((prev) => ({
            ...prev,
            active: true,
            stage: 'restore_ui',
            percent: 100,
            message: '工程状态恢复完成！',
          }));
          await new Promise((r) => window.setTimeout(r, 140));
        }
        openOrActivateProjectTab(nextLoaded, { playheadSec: nextLoaded.savedPlayheadSec ?? 0 });
        applyLoadedProject(nextLoaded);
        recordRecentProject(filePath, nextLoaded.projectTitle, {
          tracksCount: nextLoaded.tracks?.length,
          durationSec: resolveRecentProjectDurationSec(nextLoaded),
        });
        setRecentProjects(loadRecentProjects());
      } catch (err) {
        if (!options?.stayInPlanView) {
          notify(`打开工程失败: ${String(err)}`);
        }
      } finally {
        setLoadingProgress((p) => ({ ...p, active: false }));
      }
    },
    [applyLoadedProject, handleSelectProjectTab, notify, openOrActivateProjectTab, snapshotCurrentTabToList]
  );

  const ensurePlanProjectActive = useCallback(
    async (
      plan: { id?: string; linkedProjectPath?: string | null },
      options?: { stayInPlanView?: boolean }
    ): Promise<boolean> => {
      const cur = stateRef.current;
      const cleanPath = (plan.linkedProjectPath ?? '').trim();
      const curHasContent = hasEditableTranscriptContent(cur) || cur.tracks.length > 0;
      const curMatchesPath = Boolean(cleanPath && (cur.projectFilePath ?? '').trim() === cleanPath);
      const curMatchesPlanWithContent = Boolean(
        plan.id &&
          (cur.linkedPlanId === plan.id || cur.planningSnapshot?.planId === plan.id) &&
          curHasContent
      );
      if (curMatchesPath || curMatchesPlanWithContent) {
        return true;
      }
      const allTabs = snapshotCurrentTabToList(projectTabsRef.current);
      const existingTab = findBestTabForPlan(allTabs, plan);
      if (existingTab) {
        handleSelectProjectTab(existingTab.id);
        return true;
      }
      if (cleanPath) {
        await handleOpenProjectFilePath(cleanPath, options);
        return true;
      }
      return false;
    },
    [handleOpenProjectFilePath, handleSelectProjectTab, snapshotCurrentTabToList]
  );

  const publishOpenEditingTabs = useMemo(
    () =>
      projectTabs
        .filter(
          (t) =>
            t.id !== activeTabId &&
            (hasEditableTranscriptContent(t.state) || t.state.tracks.length > 0)
        )
        .map((t) => ({
          tabId: t.id,
          title: t.state.projectTitle?.trim() || '未命名播客工程',
          hasTranscript: hasEditableTranscriptContent(t.state),
          tracksCount: t.state.tracks.length,
          filePath: t.state.projectFilePath,
          linkedPlanId: t.state.linkedPlanId || t.state.planningSnapshot?.planId,
        })),
    [projectTabs, activeTabId]
  );

  const handleRegisterFileAssociation = useCallback(async () => {
    if (!isTauriRuntime()) {
      notify('仅在 macOS 桌面端支持注册 .podcraft 系统打开方式');
      return;
    }
    try {
      const ok = await registerFileAssociationNative();
      if (ok) {
        notify('✓ 成功向 macOS 注册 .podcraft 文件关联！双击工程文件即可直达打开');
      } else {
        notify('⚠️ 未检测到系统 LaunchServices 注册命令，但已写入应用包关联配置');
      }
    } catch (err) {
      notify(`注册文件关联失败: ${String(err)}`);
    }
  }, [notify]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (launchParams) return;
    let unlisten: (() => void) | undefined;
    getPendingOpenFileNative()
      .then((pending) => {
        if (pending) {
          void handleOpenProjectFilePath(pending);
        }
      })
      .catch(console.error);

    import('@tauri-apps/api/event')
      .then(({ listen }) => {
        listen<string>('open-file', (event) => {
          if (event.payload) {
            void handleOpenProjectFilePath(event.payload);
          }
        }).then((un) => {
          unlisten = un;
        });
      })
      .catch(console.error);

    return () => {
      unlisten?.();
    };
  }, [handleOpenProjectFilePath, launchParams]);

  const handleOpenProjectFile = async () => {
    if (isTauriRuntime()) {
      try {
        setLoadingProgress({
          active: true,
          title: '正在加载播客工程文件 (.podcraft)',
          stage: 'open_dialog',
          percent: 8,
          message: '请选择要打开的 .podcraft 工程文件...',
          startedAtMs: Date.now(),
        });
        const loaded = await openPodcraftProjectNative();
        if (!loaded) {
          setLoadingProgress((p) => ({ ...p, active: false }));
          return;
        }
        const existing = findExistingTabByFilePath(
          projectTabsRef.current,
          loaded.projectFilePath
        );
        if (existing) {
          setLoadingProgress((p) => ({ ...p, active: false }));
          handleSelectProjectTab(existing.id);
          notify(`📂 已切换到已打开的工程标签「${existing.state.projectTitle}」`);
          return;
        }
        setLoadingProgress((prev) => ({
          ...prev,
          active: true,
          stage: 'restore_ui',
          percent: 100,
          message: '工程状态恢复完成！',
        }));
        await new Promise((r) => window.setTimeout(r, 140));
        openOrActivateProjectTab(loaded, { playheadSec: loaded.savedPlayheadSec ?? 0 });
        applyLoadedProject(loaded);
        if (loaded.projectFilePath) {
          recordRecentProject(loaded.projectFilePath, loaded.projectTitle, {
            tracksCount: loaded.tracks?.length,
            durationSec: resolveRecentProjectDurationSec(loaded),
          });
          setRecentProjects(loadRecentProjects());
        }
      } catch (err) {
        notify(`打开工程失败: ${String(err)}`);
      } finally {
        setLoadingProgress((p) => ({ ...p, active: false }));
      }
    } else {
      browserProjectInputRef.current?.click();
    }
  };

  const handleClearRecentProjects = useCallback(() => {
    clearRecentProjects();
    setRecentProjects([]);
    notify('已清空最近工程打开历史记录');
  }, [notify]);

  const handleBrowserProjectFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      setLoadingProgress({
        active: true,
        title: '正在加载播客工程文件 (.podcraft)',
        stage: 'browser_read',
        percent: 5,
        message: `准备读取 ${file.name}...`,
        subDetail: file.name,
        startedAtMs: Date.now(),
      });
      const loaded = await readPodcraftProjectBrowserFile(file, (pct, msg) => {
        setLoadingProgress((prev) => ({
          ...prev,
          active: true,
          percent: pct,
          message: msg,
        }));
      });
      await new Promise((r) => window.setTimeout(r, 140));
      applyLoadedProject(loaded);
    } catch (err) {
      notify(`工程文件解析失败: ${String(err)}`);
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  // ==================== Import Live Recording Session to Editor ====================

  const handleImportLiveSessionToEditor = async (
    liveSnap: LiveSessionSnapshot,
    targetLayout: 'transcript' | 'multitrack' = 'multitrack'
  ) => {
    audioPreview.stopAll();
    setIsPlaying(false);

    const isTranscriptTarget = targetLayout === 'transcript';
    const targetLabel = isTranscriptTarget ? '文稿视图' : '剪辑台';
    const inputs = buildTrackInputsFromLiveSession(liveSnap);
    if (inputs.length === 0) {
      notify('当前录制没有可导入的音频文件');
      return;
    }

    try {
      let alignedTracks: SpeakerTrack[] | null = null;
      if (isTauriRuntime()) {
        setLoadingProgress({
          active: true,
          title: isTranscriptTarget
            ? `正在导入 ${inputs.length} 条录制音轨并进入文稿`
            : `正在导入 ${inputs.length} 条录制音轨到剪辑台`,
          stage: 'live_import',
          percent: 25,
          message: '正在读取录制音频、测量响度与生成波形...',
          subDetail: inputs.map((i) => i.name).join(' · '),
          startedAtMs: Date.now(),
        });
        alignedTracks = await inspectAndAlignNativeTracks('same_room_sync', inputs);
      }

      const finalTracks: SpeakerTrack[] =
        alignedTracks && alignedTracks.length > 0
          ? alignedTracks
          : inputs.map((inp) => ({
              id: inp.id,
              name: inp.name,
              role: inp.role,
              roleLabel: inp.role === 'host' ? '主持人 Host' : '飞行嘉宾 Guest',
              color: inp.color,
              sourceFileName: inp.filePath.split(/[/\\]/).pop(),
              sourceFilePath: inp.filePath,
              filePath: inp.filePath,
              audioUrl: buildPodAudioUrl(inp.filePath, isTauriRuntime()),
              durationMs: Math.max(1000, liveSnap.elapsedMs),
              rawLufs: -18,
              autoGainDb: 0,
              syncOffsetMs: 0,
              roomToneStartMs: 0,
              roomToneEndMs: 500,
              peaks: Array.from({ length: 240 }, () => 0.25),
              solo: false,
              muted: false,
              isRef: false,
            }));

      const built = buildPodcastProjectFromLiveSession(
        liveSnap,
        finalTracks,
        state.glossary
      );

      playheadRef.current = 0;
      setPlayheadSec(0);
      setSelectedIds(new Set());
      clearUndoHistory();
      const podcastSessionLinked = isLiveEditAssistSupported(liveSnap.scenario);
      const linkedProjPath = podcastSessionLinked ? liveSnap.projectFilePath ?? undefined : undefined;
      const linkedSrtPath = podcastSessionLinked ? liveSnap.srtPath ?? undefined : undefined;
      const linkedProjDir = linkedProjPath
        ? getParentDirPath(linkedProjPath)
        : liveSnap.outputDir ?? undefined;
      const linkedTracks = built.tracks.map((tr) => ({
        ...tr,
        relativeFilePath:
          tr.relativeFilePath ??
          computeRelativePathFromDir(linkedProjDir, tr.filePath || tr.sourceFilePath),
      }));

      const liveLinkedPlanId = liveSnap.prep?.linkedPlanId?.trim() || undefined;
      setActiveAdminPage('none');
      setProjectOpenRev((v) => v + 1);
      setState((prev) => ({
        ...prev,
        linkedPlanId: liveLinkedPlanId ?? prev.linkedPlanId,
        projectTitle: built.projectTitle,
        projectFilePath: linkedProjPath ?? prev.projectFilePath,
        liveRecordingMeta: buildLiveRecordingMetaFromSnapshot(liveSnap),
        recordingMode: built.recordingMode,
        workspaceLayout: targetLayout,
        ...(isTranscriptTarget ? { groupingMode: 'text_editor' as const } : {}),
        tracks: linkedTracks,
        blocks: built.blocks,
        highlights: built.highlights,
        emotionCurve: built.emotionCurve,
        coldOpenEnabled: false,
        aiEpisodeSummary: liveSnap.finalSummary?.overview || undefined,
        mergedAudioPath: liveSnap.wavPath ?? prev.mergedAudioPath,
        mergedAudioRelativePath:
          computeRelativePathFromDir(linkedProjDir, liveSnap.wavPath) ??
          prev.mergedAudioRelativePath,
        subtitleFilePath: linkedSrtPath ?? prev.subtitleFilePath,
        subtitleRelativePath:
          computeRelativePathFromDir(linkedProjDir, linkedSrtPath) ?? prev.subtitleRelativePath,
      }));
      if (liveLinkedPlanId) {
        const recordingFiles = Array.from(
          new Set([
            ...(liveSnap.trackFiles?.map((tf) => tf.filePath).filter(Boolean) ?? []),
            ...Object.values(liveSnap.trackWavPaths ?? {}).filter(Boolean),
            ...(liveSnap.wavPath ? [liveSnap.wavPath] : []),
          ])
        );
        syncRecordingArtifactsToPlan(liveLinkedPlanId, {
          recordingDir: liveSnap.outputDir,
          recordingFiles,
          projectFilePath: linkedProjPath,
          projectTitle: built.projectTitle,
          advanceStageTo: isTranscriptTarget ? 'transcript' : 'editing',
          operation: { stage: 'editing', label: '导入录制工程' },
        });
      }
      if (linkedProjPath) {
        const nextForRecent = {
          ...state,
          projectTitle: built.projectTitle,
          projectFilePath: linkedProjPath,
          recordingMode: built.recordingMode,
          tracks: linkedTracks,
          blocks: built.blocks,
          highlights: built.highlights,
          coldOpenEnabled: false,
        };
        recordRecentProject(linkedProjPath, built.projectTitle, {
          tracksCount: linkedTracks.length,
          durationSec: resolveRecentProjectDurationSec(nextForRecent),
        });
        setRecentProjects(loadRecentProjects());
      }
      setIsDirty(!linkedProjPath);

      const s = built.summaryStats;
      notify(
        isLiveEditAssistSupported(liveSnap.scenario)
          ? `✓ 已导入 ${s.trackCount} 条独立音轨至${targetLabel}（重说自动剪除 ${s.appliedRetakes} 处，口语词标记 ${s.markedFillers} 处，金句 ${s.goldenQuotes} 条）`
          : `✓ 已导入 ${s.trackCount} 条音轨至${targetLabel}`
      );
    } catch (err) {
      notify(`导入${targetLabel}失败: ${String(err)}`);
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  // ==================== Multi-Track Audio Import with Progress Bar ====================

  const mapAsrProgressToBalancedPercent = (rawPct: number): number => {
    if (rawPct <= 60) return 35;
    if (rawPct >= 91) return 92;
    return Math.round(35 + ((rawPct - 60) / (91 - 60)) * (92 - 35));
  };

  const executeNativeAudioImport = async (paths: string[], selectedAsrConfig: AsrConfig) => {
    if (!isTauriRuntime() || paths.length === 0) return;
    try {
      audioPreview.stopAll();
      setIsPlaying(false);

      setLoadingProgress({
        active: true,
        title: `正在导入并识别 ${paths.length} 条音频轨道`,
        stage: 'dsp_inspect',
        percent: 3,
        message: '正在启动流式音频解码、响度测量与时钟对齐...',
        subDetail: paths.map((p) => p.split(/[/\\]/).pop()).join(' · '),
        startedAtMs: Date.now(),
        asrProvider: selectedAsrConfig.provider,
      });

      const colors = ['#3b82f6', '#10b981', '#a855f7', '#f59e0b', '#ec4899', '#06b6d4'];
      const designatedMixIdx =
        paths.length >= 2 &&
        typeof selectedAsrConfig.designatedMixTrackIndex === 'number' &&
        selectedAsrConfig.designatedMixTrackIndex >= 0 &&
        selectedAsrConfig.designatedMixTrackIndex < paths.length
          ? selectedAsrConfig.designatedMixTrackIndex
          : null;
      let nonRefIdx = 0;
      const inputs = paths.map((p, idx) => {
        const base = p.split(/[/\\]/).pop() ?? `Track_${idx + 1}`;
        // 多文件默认每个音轨为独立发言人，仅当用户显式指定某一轨为合并轨时标记 isRef
        const isRef = designatedMixIdx !== null && idx === designatedMixIdx;
        const role = isRef ? 'ref' : nonRefIdx++ === 0 ? 'host' : 'guest';
        return {
          id: isRef ? `ref_${idx + 1}` : `sp_${idx + 1}`,
          name: base.replace(/\.[^.]+$/, ''),
          role,
          color: isRef ? '#64748b' : colors[idx % colors.length],
          filePath: p,
          isRef,
        };
      });

      const alignedTracks = await inspectAndAlignNativeTracks(state.recordingMode, inputs);
      if (!alignedTracks || alignedTracks.length === 0) {
        throw new Error('未能解析所选音频轨道');
      }

      const isDeepSeekAsr = selectedAsrConfig.provider === 'deepseek';
      const isVolcAsr = selectedAsrConfig.provider === 'volcengine_doubao';
      const isXfyunAsr = selectedAsrConfig.provider === 'xfyun';
      const isLocalSenseVoice = selectedAsrConfig.provider === 'local_sensevoice';
      setLoadingProgress((prev) => ({
        ...prev,
        percent: Math.max(prev.percent, 34),
        stage: 'asr_transcribe',
        asrProvider: selectedAsrConfig.provider,
        message: isVolcAsr
          ? '正在调用火山引擎豆包语音说话人分离 (SSD) 识别并拆分子角色...'
          : isXfyunAsr
            ? '正在调用科大讯飞语音听写 (IAT v2) 与声纹识别并拆分子角色...'
            : isDeepSeekAsr
              ? '正在调用 DeepSeek 语音识别 API (/v1/tools/asr) 转写逐字文稿...'
              : isLocalSenseVoice
                ? '正在启动 SenseVoice + Silero VAD 神经网络识别语音文字与停顿空白...'
                : '正在启动语音识别引擎转写语音文字与停顿空白...',
      }));

      let sidecarRes: Awaited<ReturnType<typeof runPythonSidecarTranscribe>> = null;
      let asrErrText = '';
      try {
        sidecarRes = await runPythonSidecarTranscribe(
          alignedTracks,
          state.glossary,
          state.recordingMode,
          (pct, msg) => {
            setLoadingProgress((prev) => ({
              ...prev,
              active: true,
              stage: 'asr_ai',
              percent: Math.max(prev.percent, mapAsrProgressToBalancedPercent(pct)),
              message: msg,
            }));
          },
          { ...selectedAsrConfig, fallbackToLocal: false },
          state.projectTitle && state.projectTitle !== '未命名播客' ? state.projectTitle : undefined
        );
      } catch (asrErr) {
        asrErrText = String(asrErr);
        sidecarRes = null;
      }

      const hydratedTracks =
        sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
          ? hydrateSeparatedTracks(sidecarRes.separatedTracks, alignedTracks[0])
          : alignedTracks;
      const matchedFinalTracks = applyMatchedVoiceprintsToTracks(
        hydratedTracks,
        sidecarRes?.matchedTracks
      );
      const nonRefFinalTracks = matchedFinalTracks.filter((t) => !t.isRef);
      // 指定的合并轨仅用于文字识别与时钟对齐，不出现在剪辑泳道中
      const finalTracks = nonRefFinalTracks.length > 0 ? nonRefFinalTracks : matchedFinalTracks;

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 92,
        stage: 'timeline_build',
        message: '正在生成多轨波形、逐字对话段落与动态时间轴...',
      }));
      await new Promise((r) => window.setTimeout(r, 60));

      const { blocks, emotionCurve } = buildTranscriptBlocksFromImportedTracks(
        finalTracks,
        sidecarRes?.tracks ?? null,
        state.glossary,
        state.recordingMode
      );

      const firstStemName = alignedTracks[0]?.name ?? '多轨播客';
      const nextTitle =
        isDefaultUntitledProjectTitle(state.projectTitle)
          ? `${firstStemName} (${finalTracks.length}轨工程)`
          : state.projectTitle;

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 100,
        stage: 'done',
        message: '全部步骤完成：音轨对齐、逐字识别与波形时间轴已就绪！',
      }));
      await new Promise((r) => window.setTimeout(r, 260));

      playheadRef.current = 0;
      setPlayheadSec(0);
      setSelectedIds(new Set());
      clearUndoHistory();
      setState((prev) => ({
        ...prev,
        projectTitle: nextTitle,
        tracks: finalTracks.map(normalizeTrackLoudnessMetadata),
        blocks,
        highlights: [],
        bleepRanges: [],
        emotionCurve,
        loudnessAligned: true,
        coldOpenEnabled: false,
        aiEpisodeSummary: undefined,
      }));
      setIsDirty(true);

      const recognizedCount = Object.values(sidecarRes?.tracks ?? {}).reduce(
        (sum, tr) => sum + (tr.tokens?.length ?? 0),
        0
      );
      if (recognizedCount > 0) {
        const engineLabel = resolveAsrEngineDisplayLabel(
          sidecarRes?.engine || selectedAsrConfig.provider
        );
        const fallbackNote = sidecarRes?.fallbackUsed
          ? `（云端 API 不可用已自动回退本地模型: ${sidecarRes.fallbackReason || ''}）`
          : '';
        const sepNote =
          sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
            ? `，单文件已拆分为 ${finalTracks.length} 条独立角色音轨`
            : '';
        notify(
          `✓ 已导入 ${finalTracks.length} 条音轨，经 ${engineLabel} 识别 ${recognizedCount} 个逐字/词切片与空白胶囊${sepNote}${fallbackNote}`
        );
      } else if (asrErrText) {
        if (selectedAsrConfig.provider !== 'local_sensevoice') {
          setCloudAsrFallbackPrompt({
            provider: selectedAsrConfig.provider,
            errorMessage: asrErrText,
          });
        } else {
          notify(`⚠️ 音轨已导入，但语音识别异常: ${asrErrText}`);
        }
      } else {
        notify(
          `✓ 已导入 ${finalTracks.length} 条音轨（未检测到清晰人声，已生成声学空白区间）`
        );
      }
    } catch (err) {
      notify(`导入音频失败: ${String(err)}`);
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  const handlePickNativeAudioFiles = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
      const selected = await openDialog({
        multiple: true,
        filters: [
          {
            name: '播客音频轨道',
            extensions: ['wav', 'mp3', 'm4a', 'flac', 'aac', 'ogg', 'mp4'],
          },
        ],
      });
      if (!selected || (Array.isArray(selected) && selected.length === 0)) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const existingEditTracks = stateRef.current.tracks.filter(
        (t) => !t.isRef && Boolean(t.filePath || t.audioUrl)
      ).length;
      if (
        entitlements.maxEditTracks > 0 &&
        existingEditTracks + paths.length > entitlements.maxEditTracks
      ) {
        const msg = `Free 免费版最多支持 ${entitlements.maxEditTracks} 轨导入剪辑，当前将达到 ${existingEditTracks + paths.length} 轨，升级 Pro 创作版可解锁无限多轨剪辑`;
        notify(`🔒 ${msg}`);
        openBillingUpgradeModal(msg, 'plans');
        return;
      }
      setPendingImportFiles({ kind: 'native', paths });
    } catch (err) {
      notify(`选择音频文件失败: ${String(err)}`);
    }
  };

  const handlePickBrowserAudioFiles = (fileList: FileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const existingEditTracks = stateRef.current.tracks.filter(
      (t) => !t.isRef && Boolean(t.filePath || t.audioUrl)
    ).length;
    if (
      entitlements.maxEditTracks > 0 &&
      existingEditTracks + files.length > entitlements.maxEditTracks
    ) {
      const msg = `Free 免费版最多支持 ${entitlements.maxEditTracks} 轨导入剪辑，当前将达到 ${existingEditTracks + files.length} 轨，升级 Pro 创作版可解锁无限多轨剪辑`;
      notify(`🔒 ${msg}`);
      openBillingUpgradeModal(msg, 'plans');
      return;
    }
    setPendingImportFiles({ kind: 'browser', files });
  };

  const executeBrowserAudioImport = async (files: File[], selectedAsrConfig: AsrConfig) => {
    if (files.length === 0) return;

    audioPreview.stopAll();
    setIsPlaying(false);

    try {
      setLoadingProgress({
        active: true,
        title: `正在导入并识别 ${files.length} 条音频文件`,
        stage: 'web_decode',
        percent: 5,
        message: '正在初始化音频解码引擎...',
        subDetail: files.map((f) => f.name).join(' · '),
        startedAtMs: Date.now(),
        asrProvider: selectedAsrConfig.provider,
      });

      const inspectedTracks: SpeakerTrack[] = await inspectBrowserAudioFilesWithProgress(
        files,
        (pct, msg) => {
          const scaledPct = Math.round(5 + (Math.max(0, Math.min(100, pct)) / 100) * 17);
          setLoadingProgress((prev) => ({
            ...prev,
            active: true,
            percent: Math.max(prev.percent, scaledPct),
            message: msg,
          }));
        }
      );

      let tracksForProject = inspectedTracks;
      let sidecarRes: Awaited<ReturnType<typeof runPythonSidecarTranscribe>> = null;
      let asrErrText = '';

      try {
        const uploadedPaths = await uploadBrowserAudioFilesForAsr(files, (pct, msg) => {
          const scaledPct = Math.round(22 + (Math.max(0, Math.min(100, pct)) / 100) * 12);
          setLoadingProgress((prev) => ({
            ...prev,
            active: true,
            stage: 'asr_upload',
            percent: Math.max(prev.percent, scaledPct),
            message: msg,
          }));
        });
        const designatedMixIdx =
          files.length >= 2 &&
          typeof selectedAsrConfig.designatedMixTrackIndex === 'number' &&
          selectedAsrConfig.designatedMixTrackIndex >= 0 &&
          selectedAsrConfig.designatedMixTrackIndex < files.length
            ? selectedAsrConfig.designatedMixTrackIndex
            : null;
        if (uploadedPaths && uploadedPaths.length === inspectedTracks.length) {
          tracksForProject = inspectedTracks.map((tr, idx) => ({
            ...tr,
            filePath: uploadedPaths[idx],
            isRef: designatedMixIdx !== null && idx === designatedMixIdx,
          }));
        } else if (designatedMixIdx !== null) {
          tracksForProject = inspectedTracks.map((tr, idx) => ({
            ...tr,
            isRef: idx === designatedMixIdx,
          }));
        }

        const isDeepSeekAsr = selectedAsrConfig.provider === 'deepseek';
        const isVolcAsr = selectedAsrConfig.provider === 'volcengine_doubao';
        const isXfyunAsr = selectedAsrConfig.provider === 'xfyun';
        const isLocalSenseVoice = selectedAsrConfig.provider === 'local_sensevoice';
        setLoadingProgress((prev) => ({
          ...prev,
          active: true,
          stage: 'asr_transcribe',
          percent: Math.max(prev.percent, 35),
          asrProvider: selectedAsrConfig.provider,
          message: isVolcAsr
            ? '正在调用火山引擎豆包语音说话人分离 (SSD) 识别并拆分子角色...'
            : isXfyunAsr
            ? '正在调用科大讯飞语音听写 (IAT v2) 与声纹识别并拆分子角色...'
            : isDeepSeekAsr
            ? '正在调用 DeepSeek 语音识别 API (/v1/tools/asr) 转写逐字文稿...'
            : isLocalSenseVoice
            ? '正在运行本地 SenseVoice + Silero VAD 神经网络识别逐字中文/英文文稿...'
            : '正在运行语音识别引擎转写逐字中文/英文文稿...',
        }));

        sidecarRes = await runPythonSidecarTranscribe(
          tracksForProject,
          state.glossary,
          state.recordingMode,
          (pct, msg) => {
            setLoadingProgress((prev) => ({
              ...prev,
              active: true,
              stage: 'asr_ai',
              percent: Math.max(prev.percent, mapAsrProgressToBalancedPercent(pct)),
              message: msg,
            }));
          },
          { ...selectedAsrConfig, fallbackToLocal: false },
          state.projectTitle && state.projectTitle !== '未命名播客' ? state.projectTitle : undefined
        );
      } catch (asrErr) {
        asrErrText = String(asrErr);
        sidecarRes = null;
      }

      const hydratedTracksBrowser =
        sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
          ? hydrateSeparatedTracks(sidecarRes.separatedTracks, tracksForProject[0])
          : tracksForProject;
      const matchedFinalBrowser = applyMatchedVoiceprintsToTracks(
        hydratedTracksBrowser,
        sidecarRes?.matchedTracks
      );
      const nonRefFinalBrowser = matchedFinalBrowser.filter((t) => !t.isRef);
      const finalTracks =
        nonRefFinalBrowser.length > 0 ? nonRefFinalBrowser : matchedFinalBrowser;

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 94,
        stage: 'timeline_build',
        message: '正在组装逐字文稿、空白停顿胶囊与多轨对话时间轴...',
      }));
      await new Promise((r) => window.setTimeout(r, 80));

      const { blocks, emotionCurve } = buildTranscriptBlocksFromImportedTracks(
        finalTracks,
        sidecarRes?.tracks ?? null,
        state.glossary,
        state.recordingMode
      );

      const firstStemName = tracksForProject[0]?.name ?? '多轨播客';
      const nextTitle =
        isDefaultUntitledProjectTitle(state.projectTitle)
          ? `${firstStemName} (${finalTracks.length}轨工程)`
          : state.projectTitle;

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 100,
        stage: 'done',
        message: '全部步骤完成：音轨波形、逐字文稿与空白胶囊已就绪！',
      }));
      await new Promise((r) => window.setTimeout(r, 260));

      playheadRef.current = 0;
      setPlayheadSec(0);
      setSelectedIds(new Set());
      clearUndoHistory();
      setState((prev) => ({
        ...prev,
        projectTitle: nextTitle,
        tracks: finalTracks.map(normalizeTrackLoudnessMetadata),
        blocks,
        highlights: [],
        bleepRanges: [],
        emotionCurve,
        loudnessAligned: true,
        coldOpenEnabled: false,
        aiEpisodeSummary: undefined,
      }));
      setIsDirty(true);

      const recognizedCount = Object.values(sidecarRes?.tracks ?? {}).reduce(
        (sum, tr) => sum + (tr.tokens?.length ?? 0),
        0
      );
      if (recognizedCount > 0) {
        const engineLabel = resolveAsrEngineDisplayLabel(
          sidecarRes?.engine || selectedAsrConfig.provider
        );
        const fallbackNote = sidecarRes?.fallbackUsed
          ? `（云端 API 不可用已自动回退本地模型: ${sidecarRes.fallbackReason || ''}）`
          : '';
        const sepNote =
          sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
            ? `，单文件已拆分为 ${finalTracks.length} 条独立角色音轨`
            : '';
        notify(
          `✓ 已导入 ${finalTracks.length} 条音轨，经 ${engineLabel} 识别 ${recognizedCount} 个逐字/词切片与空白胶囊${sepNote}${fallbackNote}`
        );
      } else if (asrErrText) {
        if (selectedAsrConfig.provider !== 'local_sensevoice') {
          setCloudAsrFallbackPrompt({
            provider: selectedAsrConfig.provider,
            errorMessage: asrErrText,
          });
        } else {
          notify(`⚠️ 音轨已导入，但语音识别服务异常: ${asrErrText}`);
        }
      } else {
        notify(`✓ 已导入 ${finalTracks.length} 条音频轨道并提取空白区间`);
      }
    } catch (err) {
      notify(`解析音频失败: ${String(err)}`);
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  const handleCancelRetranscribe = async () => {
    isRetranscribeAbortedRef.current = true;
    try {
      await cancelPythonSidecarTranscribe();
    } catch (e) {
      console.warn('cancelPythonSidecarTranscribe failed:', e);
    }
    setLoadingProgress((p) => ({ ...p, active: false }));
    notify('已停止语音识别');
  };

  const handleRetranscribeCurrentTracks = async (overrideConfig?: AsrConfig) => {
    if (state.tracks.length === 0) {
      notify('请先导入音频轨道');
      return;
    }
    const tracksWithPaths = state.tracks.filter((t) => Boolean(t.filePath));
    if (tracksWithPaths.length === 0) {
      if (!isTauriRuntime()) {
        notify('当前工程缺少本地音频缓存路径，请重新选择音频文件导入并自动识别');
        browserAudioInputRef.current?.click();
      } else {
        notify('当前工程音轨未关联本地音频路径，请点击「导入音频」重新选择音轨');
      }
      return;
    }

    audioPreview.stopAll();
    setIsPlaying(false);
    isRetranscribeAbortedRef.current = false;

    const activeConfig = overrideConfig ?? state.asrConfig;

    try {
      const isDeepSeekAsr = activeConfig?.provider === 'deepseek';
      const isVolcAsr = activeConfig?.provider === 'volcengine_doubao';
      const isXfyunAsr = activeConfig?.provider === 'xfyun';
      const isLocalSenseVoice = activeConfig?.provider === 'local_sensevoice';
      setLoadingProgress({
        active: true,
        title: `正在重新识别 ${tracksWithPaths.length} 条音频轨道的语音文字`,
        stage: 'asr_retranscribe',
        percent: 28,
        message: isVolcAsr
          ? '正在调用火山引擎豆包语音说话人分离 (SSD) 重新识别与分角色...'
          : isXfyunAsr
          ? '正在调用科大讯飞语音听写 (IAT v2) 与声纹识别重新转写...'
          : isDeepSeekAsr
          ? '正在调用 DeepSeek 语音识别 API (/v1/tools/asr) 重新转写...'
          : isLocalSenseVoice
          ? '正在启动 SenseVoice + Silero VAD 本地神经网络转写引擎...'
          : '正在启动语音识别引擎重新转写...',
        startedAtMs: Date.now(),
        asrProvider: activeConfig?.provider,
      });

      const sidecarRes = await runPythonSidecarTranscribe(
        state.tracks,
        state.glossary,
        state.recordingMode,
        (pct, msg) => {
          if (isRetranscribeAbortedRef.current) return;
          setLoadingProgress((prev) => ({
            ...prev,
            active: true,
            stage: 'asr_ai',
            percent: Math.max(prev.percent, pct),
            message: msg,
          }));
        },
        activeConfig ? { ...activeConfig, fallbackToLocal: false } : undefined,
        state.projectTitle
      );

      if (isRetranscribeAbortedRef.current) {
        return;
      }

      const hydratedTracks =
        sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
          ? hydrateSeparatedTracks(sidecarRes.separatedTracks, state.tracks[0])
          : state.tracks;
      const finalTracks = applyMatchedVoiceprintsToTracks(
        hydratedTracks,
        sidecarRes?.matchedTracks
      );

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 94,
        stage: 'timeline_rebuild',
        message: '正在根据最新识别结果重建逐字对话流与空白胶囊...',
      }));
      await new Promise((r) => window.setTimeout(r, 80));

      if (isRetranscribeAbortedRef.current) {
        return;
      }

      const { blocks, emotionCurve } = buildTranscriptBlocksFromImportedTracks(
        finalTracks,
        sidecarRes?.tracks ?? null,
        state.glossary,
        state.recordingMode
      );

      setLoadingProgress((prev) => ({
        ...prev,
        percent: 100,
        stage: 'done',
        message: '语音重新识别全部完成！',
      }));
      await new Promise((r) => window.setTimeout(r, 240));

      if (isRetranscribeAbortedRef.current) {
        return;
      }

      setSelectedIds(new Set());
      mutateProject(
        (prev) => ({
          ...prev,
          tracks: finalTracks,
          blocks,
          emotionCurve,
        }),
        true
      );
      recordPlanOperation(
        {
          planId: stateRef.current.linkedPlanId || stateRef.current.planningSnapshot?.planId,
          projectFilePath: stateRef.current.projectFilePath,
        },
        { stage: 'transcript', label: '完成转写' }
      );

      const recognizedCount = Object.values(sidecarRes?.tracks ?? {}).reduce(
        (sum, tr) => sum + (tr.tokens?.length ?? 0),
        0
      );
      const engineLabel = resolveAsrEngineDisplayLabel(
        sidecarRes?.engine || activeConfig?.provider
      );
      const fallbackNote = sidecarRes?.fallbackUsed
        ? `（云端 API 不可用已自动回退本地模型: ${sidecarRes.fallbackReason || ''}）`
        : '';
      const sepNote =
        sidecarRes?.separatedTracks && sidecarRes.separatedTracks.length >= 2
          ? `，单文件已拆分为 ${finalTracks.length} 条独立角色音轨`
          : '';
      notify(
        recognizedCount > 0
          ? `🎙️ ${engineLabel} 重新识别完成：共生成 ${recognizedCount} 个逐字/词时间戳切片${sepNote}！${fallbackNote}`
          : '⚠️ 已完成扫描，但所选音轨未检测到清晰语音内容'
      );
    } catch (err: unknown) {
      if (isRetranscribeAbortedRef.current || (err instanceof Error && err.name === 'AbortError')) {
        notify('已停止语音识别');
      } else if (activeConfig?.provider && activeConfig.provider !== 'local_sensevoice') {
        setCloudAsrFallbackPrompt({
          provider: activeConfig.provider,
          errorMessage: String(err),
        });
      } else {
        notify(`语音识别失败: ${String(err)}`);
      }
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  // ==================== Editing Actions ====================

  const flatTokenIds = useMemo(() => {
    const ids: string[] = [];
    for (const b of state.blocks) {
      for (const t of b.tokens) {
        ids.push(t.id);
      }
    }
    return ids;
  }, [state.blocks]);

  const handleSelectToken = (
    tokenId: string,
    flatIndex: number,
    shiftKey: boolean,
    metaKey: boolean
  ) => {
    setSelectedIds((prev) => {
      const next = new Set(metaKey ? prev : []);
      if (shiftKey && lastClickedIdx !== null) {
        const [s, e] = [Math.min(lastClickedIdx, flatIndex), Math.max(lastClickedIdx, flatIndex)];
        for (let i = s; i <= e; i++) {
          const id = flatTokenIds[i];
          if (id) next.add(id);
        }
      } else {
        if (prev.has(tokenId) && prev.size === 1 && !metaKey) {
          return new Set();
        }
        next.add(tokenId);
        setLastClickedIdx(flatIndex);
      }
      return next;
    });
  };

  const handleSelectRange = (startFlatIndex: number, endFlatIndex: number, additive: boolean) => {
    const [s, e] = [Math.min(startFlatIndex, endFlatIndex), Math.max(startFlatIndex, endFlatIndex)];
    setSelectedIds((prev) => {
      const next = new Set(additive ? prev : []);
      for (let i = s; i <= e; i++) {
        const id = flatTokenIds[i];
        if (id) next.add(id);
      }
      if (next.size === prev.size) {
        let same = true;
        for (const id of next) {
          if (!prev.has(id)) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return next;
    });
    setLastClickedIdx((prev) => (prev === endFlatIndex ? prev : endFlatIndex));
  };

  const handleRippleDeleteSelected = () => {
    if (selectedIds.size === 0) {
      notify('请先在文稿中选中字词/空白胶囊，或在下方多轨波形拖拽框选切除！');
      return;
    }
    let earliestStartSec = Number.POSITIVE_INFINITY;
    let foundSelected = 0;
    const mapped = timelineRef.current.mappedTokens;
    for (let i = 0; i < mapped.length; i++) {
      const m = mapped[i];
      if (!m.token.deleted && selectedIds.has(m.tokenId)) {
        if (m.editedStartSec < earliestStartSec) {
          earliestStartSec = m.editedStartSec;
        }
        foundSelected++;
        if (foundSelected >= selectedIds.size) break;
      }
    }
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const nextState: PodcastProjectState = {
      ...state,
      blocks: state.blocks.map((b) => {
        let hasHit = false;
        for (let i = 0; i < b.tokens.length; i++) {
          if (selectedIds.has(b.tokens[i].id)) {
            hasHit = true;
            break;
          }
        }
        if (!hasHit) return b;
        return {
          ...b,
          tokens: b.tokens.map((t) =>
            selectedIds.has(t.id)
              ? { ...t, deleted: true, cutByWaveform: false, deletedBy: t.deletedBy || operatorName }
              : t
          ),
        };
      }),
      documentAnnotations: markDeleteAnnotationsConfirmedForTokens(
        state.documentAnnotations,
        selectedIds,
        state.blocks,
        operatorName
      ),
    };
    const nextTimeline = getCachedEditedTimeline(nextState);
    const seamSec = Number.isFinite(earliestStartSec)
      ? earliestStartSec
      : remapPlayheadAfterTimelineEdit(timelineRef.current, nextTimeline, playheadRef.current);

    const skipPreroll = false;
    const wasPlaying = isPlayingRef.current;
    mutateProject(() => nextState, true);
    setSelectedIds(new Set());
    playFromCutSeamPreroll(nextState, nextTimeline, seamSec, undefined, {
      skipPreroll,
    });
    const shouldPrerollPlay =
      !skipPreroll &&
      (wasPlaying
        ? (nextState.cutPrerollEnabled ?? true)
        : (nextState.pauseCutJumpEnabled ?? true));
    const backSec = nextState.cutPrerollSec ?? 3;
    notify(
      shouldPrerollPlay
        ? `✂️ 已删除并隐藏选中文字，全轨音频已同步缝合并从 ${backSec}s 前播放审听（按 ⌘Z 可撤销）`
        : '✂️ 已删除并隐藏选中文字，全轨音频已同步波纹缝合（按 ⌘Z 可撤销）'
    );
  };

  const handleMuteTrackSelected = () => {
    if (selectedIds.size === 0) {
      notify('请先选中需要单轨静音的片段（仅静音该发言人轨道，总时长不变）');
      return;
    }
    mutateProject(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => {
          let hasHit = false;
          for (let i = 0; i < b.tokens.length; i++) {
            const t = b.tokens[i];
            if (selectedIds.has(t.id) && t.type !== 'silence') {
              hasHit = true;
              break;
            }
          }
          if (!hasHit) return b;
          return {
            ...b,
            tokens: b.tokens.map((t) =>
              selectedIds.has(t.id) && t.type !== 'silence'
                ? { ...t, trackMuted: true }
                : t
            ),
          };
        }),
      }),
      true
    );
    notify('🔇 已对选中片段执行单轨静音填充底噪，多轨总时长保持不变');
  };

  const handleBleepSelected = () => {
    if (selectedIds.size === 0) {
      notify('请先在文稿中选中需要脱敏的字词或片段，再点击替换「哔」！');
      return;
    }

    let selCount = 0;
    let allBleeped = true;
    const mapped = timeline.mappedTokens;
    for (let i = 0; i < mapped.length; i++) {
      const m = mapped[i];
      if (!m.token.deleted && selectedIds.has(m.tokenId)) {
        if (m.token.type !== 'silence') {
          selCount++;
          if (!m.token.bleeped) allBleeped = false;
        }
        if (selCount >= selectedIds.size) break;
      }
    }
    const nextBleepVal = !(selCount > 0 && allBleeped);

    if (nextBleepVal) {
      audioPreview.playBleepTone();
    }
    mutateProject(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => {
          let hasHit = false;
          for (let i = 0; i < b.tokens.length; i++) {
            const t = b.tokens[i];
            if (selectedIds.has(t.id) && t.type !== 'silence') {
              hasHit = true;
              break;
            }
          }
          if (!hasHit) return b;
          return {
            ...b,
            tokens: b.tokens.map((t) =>
              selectedIds.has(t.id) && t.type !== 'silence'
                ? {
                    ...t,
                    bleeped: nextBleepVal,
                    bleepStyle: nextBleepVal ? ('sine_1khz_bleep' as const) : undefined,
                  }
                : t
            ),
          };
        }),
      }),
      true
    );
    setSelectedIds(new Set());
    notify(
      nextBleepVal
        ? '🚨 已将选区替换为 1kHz「哔——」消音脱敏'
        : '🔊 已取消选区「哔」消音并恢复原声'
    );
  };

  const joinHighlightTokenTexts = (parts: string[]): string => {
    let out = '';
    for (const raw of parts) {
      const text = raw;
      if (!text) continue;
      if (
        out.length > 0 &&
        /[A-Za-z0-9]$/.test(out) &&
        /^[A-Za-z0-9]/.test(text)
      ) {
        out += ' ';
      }
      out += text;
    }
    return out.trim();
  };

  const handleAddSelectedToHighlight = (directOptions?: {
    text?: string;
    startSec?: number;
    endSec?: number;
    speakerId?: string;
    isEditedTime?: boolean;
  }) => {
    // 1. 支持从文稿模式直接传入文本或范围
    if (directOptions && directOptions.text) {
      const cleanText = directOptions.text.trim();
      if (!cleanText) return;

      let spId = directOptions.speakerId;
      let startMs: number;
      let endMs: number;

      const hasExplicitRange =
        typeof directOptions.startSec === 'number' &&
        typeof directOptions.endSec === 'number' &&
        directOptions.endSec >= directOptions.startSec;

      const mappedStartMs = hasExplicitRange
        ? directOptions.isEditedTime
          ? mapEditedSecToSourceMs(timeline, directOptions.startSec!) ??
            Math.round(directOptions.startSec! * 1000)
          : Math.round(directOptions.startSec! * 1000)
        : undefined;
      const mappedEndMs = hasExplicitRange
        ? directOptions.isEditedTime
          ? mapEditedSecToSourceMs(timeline, directOptions.endSec!) ??
            Math.round(directOptions.endSec! * 1000)
          : Math.round(directOptions.endSec! * 1000)
        : undefined;

      // 优先按全文非删除词元跨段精确匹配原文，确保 sourceStartMs/sourceEndMs 100% 对准真实音频
      const matched = findSourceRangeByHighlightText(state.blocks, cleanText, mappedStartMs);
      if (matched) {
        startMs = matched.sourceStartMs;
        endMs = matched.sourceEndMs;
        if (!spId && matched.speakerId) spId = matched.speakerId;
      } else if (mappedStartMs !== undefined && mappedEndMs !== undefined) {
        startMs = mappedStartMs;
        endMs = mappedEndMs;
        if (endMs <= startMs) {
          endMs = startMs + Math.max(500, Math.round((cleanText.length / 4.5) * 1000));
        }
      } else {
        startMs =
          mapEditedSecToSourceMs(timeline, playheadRef.current) ??
          Math.round(playheadRef.current * 1000);
        endMs = startMs + Math.max(500, Math.round((cleanText.length / 4.5) * 1000));
      }

      if (!spId) {
        spId = state.tracks[0]?.id || 'sp_1';
      }
      const sp = state.tracks.find((tr) => tr.id === spId);
      const realDurSec = Math.max(0.1, Number(((endMs - startMs) / 1000).toFixed(2)));

      const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
      const nowIso = new Date().toISOString();
      mutateProject((prev) => ({
        ...prev,
        coldOpenEnabled: true,
        highlights: [
          ...prev.highlights,
          {
            id: `hl_manual_${Date.now()}`,
            speakerId: spId!,
            speakerName: sp?.name ?? '发言人',
            text: cleanText,
            sourceStartMs: startMs,
            sourceEndMs: endMs,
            durationSec: realDurSec,
            selectionSource: 'manual_pick',
            proposedBy: operatorName,
            confirmedBy: operatorName,
            confirmedAt: nowIso,
          },
        ],
      }));
      notify('✨ 已将所选文字加入左侧「高光片头与金句」（正文原处完整保留）');
      return;
    }

    // 2. 从多选选区 (selectedIds) 加入金句
    if (selectedIds.size === 0) {
      notify('请先在文稿中选中精彩文字再加入金句！');
      return;
    }
    const chosen: Array<{
      speakerId: string;
      text: string;
      startMs: number;
      endMs: number;
      dur: number;
    }> = [];
    state.blocks.forEach((b) =>
      b.tokens.forEach((t) => {
        if (selectedIds.has(t.id) && !t.deleted) {
          chosen.push({
            speakerId: b.speakerId,
            text: t.bleeped ? '[哔——]' : t.type === 'silence' ? '' : t.text,
            startMs: t.sourceStartMs,
            endMs: t.sourceEndMs,
            dur: t.durationSec,
          });
        }
      })
    );
    if (chosen.length === 0) return;

    // 按时间顺序对 chosen 进行排序
    chosen.sort((a, b) => a.startMs - b.startMs);

    const minStartMs = chosen[0].startMs;
    const maxEndMs = chosen[chosen.length - 1].endMs;
    const realDurSec = Math.max(0.1, Number(((maxEndMs - minStartMs) / 1000).toFixed(2)));
    const sp = state.tracks.find((tr) => tr.id === chosen[0].speakerId);
    const quoteText = joinHighlightTokenTexts(chosen.map((c) => c.text)) || '精选片段';

    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const nowIso = new Date().toISOString();
    mutateProject((prev) => ({
      ...prev,
      coldOpenEnabled: true,
      highlights: [
        ...prev.highlights,
        {
          id: `hl_manual_${Date.now()}`,
          speakerId: chosen[0].speakerId,
          speakerName: sp?.name ?? '发言人',
          text: quoteText,
          sourceStartMs: minStartMs,
          sourceEndMs: maxEndMs,
          durationSec: realDurSec,
          selectionSource: 'manual_pick',
          proposedBy: operatorName,
          confirmedBy: operatorName,
          confirmedAt: nowIso,
        },
      ],
    }));
    setSelectedIds(new Set());
    notify('✨ 已将所选文字加入左侧「高光片头与金句」（正文原处完整保留）');
  };

  const handleAcceptAllAiCorrections = () => {
    let fixedCount = 0;
    mutateProject(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => ({
          ...b,
          tokens: b.tokens.map((t) => {
            if (!t.deleted && t.aiSuggestedText && t.text !== t.aiSuggestedText) {
              fixedCount++;
              return { ...t, text: t.aiSuggestedText, correctedStatus: 'ai_applied' };
            }
            return t;
          }),
        })),
      }),
      true
    );
    notify(`✨ 已一键自动纠正 ${fixedCount} 处疑似错别字，原声时长毫发无损！`);
  };

  const handleApplyManualCorrection = (
    tokenId: string,
    newText: string,
    saveToGlossary: boolean
  ) => {
    let oldWord = '';
    state.blocks.forEach((b) =>
      b.tokens.forEach((t) => {
        if (t.id === tokenId) oldWord = t.text;
      })
    );

    mutateProject(
      (prev) => {
        const canBatchReplace =
          saveToGlossary &&
          oldWord &&
          !oldWord.startsWith('[语音 ') &&
          !oldWord.startsWith('[音轨片段');

        const nextBlocks = prev.blocks.map((b) => ({
          ...b,
          tokens: b.tokens.map((t) => {
            if (t.id === tokenId || (canBatchReplace && t.text === oldWord)) {
              return { ...t, text: newText, correctedStatus: 'manual' as const };
            }
            return t;
          }),
        }));

        const cleanGlossaryWord = newText.replace(/[，。？！、,.?!]/g, '').trim();
        const exists = prev.glossary.some((g) => g.word === cleanGlossaryWord);
        const nextGlossary =
          saveToGlossary && cleanGlossaryWord && !exists
            ? [
                { id: `g_${Date.now()}`, word: cleanGlossaryWord, type: 'hotword' as const },
                ...prev.glossary,
              ]
            : prev.glossary;

        return { ...prev, blocks: nextBlocks, glossary: nextGlossary };
      },
      true
    );

    notify(`✏️ 已无损改字「${oldWord} → ${newText}」，底层音频切片时长不变`);
  };

  const handleCleanSpeakerFillers = (speakerId: string) => {
    let removed = 0;
    let protectedCount = 0;
    const nextState: PodcastProjectState = {
      ...state,
      blocks: state.blocks.map((b) => {
        if (speakerId !== 'all' && b.speakerId !== speakerId) return b;
        return {
          ...b,
          tokens: b.tokens.map((t) => {
            if (t.fillerTag === 'pure' && !t.deleted) {
              // 尊重坚叔偏好：自动保护独立捧场词“嗯/对/啊”
              if (isProtectedAffirmation(t.text, b.tokens.length)) {
                protectedCount++;
                return t;
              }
              removed++;
              return { ...t, deleted: true, cutByWaveform: true };
            }
            return t;
          }),
        };
      }),
    };
    if (removed > 0) {
      applyRemappedPlayhead(nextState);
      mutateProject(() => nextState, true);
    }
    const targetName =
      speakerId === 'all'
        ? '全员'
        : state.tracks.find((x) => x.id === speakerId)?.name ?? '该发言人';
    notify(
      removed > 0
        ? `🧹 已按偏好精简${targetName}的 ${removed} 处卡壳口癖 (自动保留 ${protectedCount} 处自然附和捧场词)`
        : `${targetName}当前无待清理卡壳口癖 (已保护 ${protectedCount} 处自然附和)`
    );
  };

  const [smartCutModalOutcome, setSmartCutModalOutcome] = useState<PreferenceSmartCutOutcome | null>(null);
  const [auditioningCutItemId, setAuditioningCutItemId] = useState<string | null>(null);
  const auditioningCutItemIdRef = useRef<string | null>(null);
  auditioningCutItemIdRef.current = auditioningCutItemId;
  const cutAuditionTimerRef = useRef<number | null>(null);

  const handleStopCutAudition = useCallback(() => {
    const wasAuditioning =
      cutAuditionTimerRef.current !== null || auditioningCutItemIdRef.current !== null;
    if (cutAuditionTimerRef.current !== null) {
      window.clearTimeout(cutAuditionTimerRef.current);
      cutAuditionTimerRef.current = null;
    }
    setAuditioningCutItemId(null);
    if (wasAuditioning || isPlayingRef.current) {
      isPlayingRef.current = false;
      audioPreview.pauseMultiTrackPlayback();
      setIsPlaying(false);
    }
  }, []);

  const handleAuditionCutPoint = useCallback(
    (item: SmartCutActionItem) => {
      // 若当前正在收听同一项，再次点击则停止
      if (auditioningCutItemId === item.id && (isPlayingRef.current || cutAuditionTimerRef.current !== null)) {
        handleStopCutAudition();
        return;
      }

      if (cutAuditionTimerRef.current !== null) {
        window.clearTimeout(cutAuditionTimerRef.current);
        cutAuditionTimerRef.current = null;
      }

      // 剪辑点前留 0.8s 预听上下文
      const prerollSec = Math.max(0, Number((item.timeSec - 0.8).toFixed(3)));
      // 试听时长：前置 0.8s + 剪辑点自身时长 + 后续上下文 1.5s（至少 2.8s，至多 6.0s）
      const listenDurationSec = Math.min(
        6.0,
        Math.max(2.8, 0.8 + (item.durationSec || 0.4) + 1.5)
      );

      const calAudition = reconcilePlayheadBeforePlay(
        stateRef.current,
        timelineRef.current,
        prerollSec
      );
      const calibratedAuditionSec = calAudition.calibratedPlayheadSec;
      audioPreview.requestSeek();

      isPlayingRef.current = true;
      lastLiveSyncedStateRef.current = stateRef.current;
      audioPreview.startFromUserGesture(
        stateRef.current,
        timelineRef.current,
        calibratedAuditionSec,
        notify
      );
      setIsPlaying(true);
      setAuditioningCutItemId(item.id);

      // 到达预听时长后自动暂停并重置试听状态
      cutAuditionTimerRef.current = window.setTimeout(() => {
        isPlayingRef.current = false;
        audioPreview.pauseMultiTrackPlayback();
        setIsPlaying(false);
        setAuditioningCutItemId(null);
        cutAuditionTimerRef.current = null;
      }, Math.round(listenDurationSec * 1000));
    },
    [auditioningCutItemId, handleStopCutAudition, notify, reconcilePlayheadBeforePlay]
  );

  const handleCancelPreferenceSmartCut = useCallback(() => {
    handleStopCutAudition();
    setSmartCutModalOutcome(null);
  }, [handleStopCutAudition]);

  const [activePersonalProfile, setActivePersonalProfile] = useState<PersonalEditingProfile>(
    DEFAULT_PERSONAL_EDITING_PROFILE
  );
  const [inspectedCutState, setInspectedCutState] = useState<{
    cut: CutPointItem;
    anchor?: { x: number; y: number };
  } | null>(null);
  const [cutReportModal, setCutReportModal] = useState<{
    open: boolean;
    tab: CutModalTab;
  }>({ open: false, tab: 'cuts' });

  const allCutPoints = useMemo(
    () => extractAllCutPoints(state, timeline),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.blocks, state.tracks, state.trackMuteRanges, timeline]
  );

  const handleInspectCutPoint = useLatestCallback(
    (cut: CutPointItem, anchor?: { x: number; y: number }) => {
      setInspectedCutState({ cut, anchor });
      if (!anchor) {
        setRightPaneCollapsed(false);
        setActiveRightTab('cuts');
      }
    }
  );

  const handleOpenCutReportModal = useLatestCallback((tab: CutModalTab = 'report') => {
    setCutReportModal({ open: true, tab });
  });

  const handleUndoCutPoint = useLatestCallback((cut: CutPointItem) => {
    audioPreview.requestSeek();
    mutateProject((prev) => undoCutPoint(prev, cut), true);
    setInspectedCutState((prev) => (prev?.cut.id === cut.id ? null : prev));
    notify(`↺ 已撤销剪辑处（${cut.timeFormatted} · 恢复 ${cut.removedDurationSec.toFixed(2)}s）`);
  });

  const handleImportHabitConfig = useLatestCallback(
    (config: PodcraftEditingHabitConfig) => {
      const { nextState, appliedProfile } = applyEditingHabitProfileConfig(state, config);
      setActivePersonalProfile(appliedProfile);
      mutateProject(() => nextState, true);
    }
  );

  const handleApplyPreferenceSmartCutAction = () => {
    const outcome = applyPreferenceSmartCut(state, activePersonalProfile);
    if (
      outcome.hesitationsCut === 0 &&
      outcome.stuttersCut === 0 &&
      outcome.pausesTightened === 0 &&
      outcome.surgicalMutesAdded === 0
    ) {
      notify('✨ 当前对谈节奏已处于自然微创最佳状态，无需精剪');
      return;
    }
    // 打开精剪确认弹窗，展示剪辑明细
    setSmartCutModalOutcome(outcome);
  };

  const handleConfirmPreferenceSmartCut = () => {
    if (!smartCutModalOutcome) return;
    handleStopCutAudition();
    const outcome = smartCutModalOutcome;
    setSmartCutModalOutcome(null);

    applyRemappedPlayhead(outcome.nextState);
    mutateProject(() => outcome.nextState, true);

    const hintsStr =
      outcome.headTailHints.length > 0
        ? ` · 发现 ${outcome.headTailHints.map((h) => `${h.label}(${h.range})`).join('、')}`
        : '';
    notify(
      `✨ 已执行偏好风格精剪 (-${outcome.savedSec.toFixed(1)}s)：卡壳 -${outcome.hesitationsCut} · 口吃重说 -${outcome.stuttersCut} · 紧凑停顿 -${outcome.pausesTightened} · 单轨消音 +${outcome.surgicalMutesAdded} (保护捧场词 ${outcome.protectedBackchannels} 处)${hintsStr}`
    );
  };

  const handleCompressSpeakerSilence = (speakerId: string) => {
    let saved = 0;
    const profiles = buildAcousticProfileMap(state.tracks, hiResEnvelopesRef.current);
    const nextState: PodcastProjectState = {
      ...state,
      blocks: state.blocks.map((b) => {
        if (speakerId !== 'all' && b.speakerId !== speakerId) return b;
        return {
          ...b,
          tokens: b.tokens.map((t) => {
            if (
              t.type === 'silence' &&
              !t.deleted &&
              t.durationSec > 0.45 &&
              !hasAudibleVoiceInInterval(
                state.tracks,
                profiles,
                t.sourceStartMs,
                t.sourceEndMs,
                state.recordingMode,
                hiResEnvelopesRef.current
              )
            ) {
              saved += t.durationSec - 0.45;
              return { ...t, durationSec: 0.45 };
            }
            return t;
          }),
        };
      }),
    };
    if (saved > 0) {
      applyRemappedPlayhead(nextState);
      mutateProject(() => nextState, true);
    }
    notify(`⏩ 已按真实声学静音收紧停顿空白，共精简 ${saved.toFixed(1)}s`);
  };

  const handleCycleDeClick = () => {
    if (!state.deClickEnabled) {
      mutateProject((p) => {
        const scanned = scanAndCleanMouthClicks(p, 'all');
        // Top-bar toggle marks pause mouth-clicks non-destructively (keeps all word tokens intact)
        const nextBlocks = p.blocks.map((b, bi) => ({
          ...b,
          tokens: b.tokens.map((t, ti) => {
            const cand = scanned.nextBlocks[bi]?.tokens[ti];
            return t.type === 'silence' && cand?.mouthClickCleaned
              ? { ...t, trackMuted: true, mouthClickCleaned: true }
              : t;
          }),
        }));
        return { ...p, deClickEnabled: true, deClickStrength: 'medium', blocks: nextBlocks };
      });
      notify('💧 已开启「去口水音：标准」—— 自动静音停顿唇齿咂嘴声，并在导出 MP3 时启用瞬态去口水音');
    } else if (state.deClickStrength !== 'strong') {
      mutateProject((p) => ({ ...p, deClickEnabled: true, deClickStrength: 'strong' }));
      notify('💧 已切换为「去口水音：强力」—— 导出 MP3 时深度消除高频粘连口水音与呼吸咂嘴声');
    } else {
      mutateProject((p) => ({ ...p, deClickEnabled: false }));
      notify('已关闭实时气口去口水音与导出 DSP 滤波');
    }
  };

  const handleCleanMouthClicks = (speakerId = 'all') => {
    const res = scanAndCleanMouthClicks(state, speakerId);
    if (res.deletedMouthTokens > 0) {
      audioPreview.requestSeek();
    }
    mutateProject(
      (prev) => ({
        ...prev,
        deClickEnabled: true,
        blocks: res.nextBlocks,
      }),
      res.totalCleanedCount > 0
    );

    if (res.totalCleanedCount > 0) {
      notify(
        `💧 去口水音完成：已开启实时/导出瞬态修复滤波，并清理 ${res.totalCleanedCount} 处气口咂嘴与口水音片段（按 ⌘Z 可撤销）`
      );
    } else {
      notify('💧 已启用实时审听与导出 MP3 自回归去口水音滤波（当前停顿气口已处于干净状态）');
    }
  };

  const handleCancelDuckingForRange = (
    startSec: number,
    endSec: number,
    targetSpeakerId?: string
  ) => {
    const selStart = Math.min(startSec, endSec);
    const selEnd = Math.max(startSec, endSec);

    const matchedOverlaps = timeline.overlapRegions.filter(
      (ov) => ov.editedEndSec > selStart + 0.01 && ov.editedStartSec < selEnd - 0.01
    );

    const overlappingTokens = timeline.mappedTokens.filter(
      (m) =>
        !m.token.deleted &&
        m.editedEndSec > selStart + 0.01 &&
        m.editedStartSec < selEnd - 0.01
    );
    const overlappingBlockIds = new Set(
      overlappingTokens.map((m) => m.blockId).filter(Boolean)
    );

    const relevantBlocks = state.blocks.filter(
      (b) =>
        overlappingBlockIds.has(b.blockId) ||
        matchedOverlaps.some((ov) => ov.blockId === b.blockId)
    );

    if (relevantBlocks.length === 0 && matchedOverlaps.length === 0) {
      notify('选区内未发现语音内容或可避让音轨');
      return;
    }

    const allAreFull =
      relevantBlocks.length > 0 &&
      relevantBlocks.every((b) => Boolean(b.overlapNote?.keepFullVolume));

    const nextKeepFull = !allAreFull;

    mutateProject(
      (prev) => {
        const nextBlocks = prev.blocks.map((b) => {
          const matchedOv = matchedOverlaps.find((ov) => ov.blockId === b.blockId);
          const isOverlappingBlock = overlappingBlockIds.has(b.blockId);

          if (!matchedOv && !isOverlappingBlock) {
            return b;
          }

          if (b.overlapNote) {
            return {
              ...b,
              overlapNote: {
                ...b.overlapNote,
                keepFullVolume: nextKeepFull,
                muted: nextKeepFull ? false : b.overlapNote.muted,
              },
            };
          }

          if (matchedOv) {
            return {
              ...b,
              overlapNote: {
                id: `ov_${b.blockId}`,
                speakerId: matchedOv.secondarySpeakerId,
                speakerName: matchedOv.secondarySpeakerName,
                text: matchedOv.text || '[语音重合副轨]',
                sourceStartMs: matchedOv.sourceStartMs,
                sourceEndMs: matchedOv.sourceEndMs,
                muted: false,
                keepFullVolume: nextKeepFull,
              },
            };
          }

          const otherTrack =
            (targetSpeakerId && targetSpeakerId !== b.speakerId
              ? prev.tracks.find((t) => t.id === targetSpeakerId)
              : null) ??
            prev.tracks.find((t) => t.id !== b.speakerId && !t.isRef) ??
            prev.tracks[0];

          if (!otherTrack || otherTrack.id === b.speakerId) {
            return b;
          }

          const bTokens = timeline.mappedTokens.filter(
            (m) =>
              m.blockId === b.blockId &&
              !m.token.deleted &&
              m.editedEndSec > selStart + 0.01 &&
              m.editedStartSec < selEnd - 0.01
          );
          const sStart =
            bTokens.length > 0
              ? bTokens[0].token.sourceStartMs
              : Math.round(selStart * 1000);
          const sEnd =
            bTokens.length > 0
              ? bTokens[bTokens.length - 1].token.sourceEndMs
              : Math.round(selEnd * 1000);

          return {
            ...b,
            overlapNote: {
              id: `ov_${b.blockId}`,
              speakerId: otherTrack.id,
              speakerName: otherTrack.name,
              text: '[语音重合副轨]',
              sourceStartMs: sStart,
              sourceEndMs: sEnd,
              muted: false,
              keepFullVolume: nextKeepFull,
            },
          };
        });

        return { ...prev, blocks: nextBlocks };
      },
      true
    );

    notify(
      nextKeepFull
        ? '🔊 已取消选区主发言避让，副轨将保持全音量原声播放（按 ⌘Z 可撤销）'
        : '🔉 已恢复选区主发言避让（自动降音）（按 ⌘Z 可撤销）'
    );
  };

  const handleCancelDuckingSelected = () => {
    if (selectedIds.size === 0) {
      notify('请先在文稿中选中需要取消主发言避让的字句！');
      return;
    }
    const selectedMapped = timeline.mappedTokens.filter(
      (m) => !m.token.deleted && selectedIds.has(m.tokenId)
    );
    if (selectedMapped.length === 0) {
      notify('未找到有效的选中文字区间');
      return;
    }
    const minStartSec = Math.min(...selectedMapped.map((m) => m.editedStartSec));
    const maxEndSec = Math.max(...selectedMapped.map((m) => m.editedEndSec));
    handleCancelDuckingForRange(minStartSec, maxEndSec);
  };

  const handleWaveformCutAction = (
    startSec: number,
    endSec: number,
    action: 'ripple_all' | 'mute_lane' | 'mute_other_lanes' | 'bleep_range' | 'add_highlight' | 'cancel_ducking',
    targetSpeakerId?: string
  ) => {
    if (action === 'cancel_ducking') {
      handleCancelDuckingForRange(startSec, endSec, targetSpeakerId);
      return;
    }
    if (action === 'add_highlight') {
      const selStart = Math.min(startSec, endSec);
      const selEnd = Math.max(startSec, endSec);
      const overlappingWords = timeline.mappedTokens.filter(
        (m) =>
          !m.token.deleted &&
          m.token.type === 'word' &&
          m.editedEndSec > selStart + 0.01 &&
          m.editedStartSec < selEnd - 0.01
      );
      const speakerScopedWords = targetSpeakerId
        ? overlappingWords.filter((m) => m.speakerId === targetSpeakerId)
        : [];
      const chosenWords =
        speakerScopedWords.length > 0 ? speakerScopedWords : overlappingWords;

      // 按时间顺序对选中的词排序
      chosenWords.sort((a, b) => a.token.sourceStartMs - b.token.sourceStartMs);

      const fallbackSpId =
        chosenWords[0]?.speakerId ??
        targetSpeakerId ??
        state.tracks.find((t) => !t.isRef)?.id ??
        'speaker_1';
      const sp = state.tracks.find((t) => t.id === fallbackSpId);
      const extractedText = joinHighlightTokenTexts(
        chosenWords.map((m) => (m.token.bleeped ? '[哔——]' : m.token.text))
      );
      const sourceStartMs =
        chosenWords.length > 0
          ? chosenWords[0].token.sourceStartMs
          : Math.round(selStart * 1000);
      const sourceEndMs =
        chosenWords.length > 0
          ? chosenWords[chosenWords.length - 1].token.sourceEndMs
          : Math.round(selEnd * 1000);

      const realDurSec = Math.max(0.1, Number(((sourceEndMs - sourceStartMs) / 1000).toFixed(2)));

      const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
      const nowIso = new Date().toISOString();
      mutateProject((prev) => ({
        ...prev,
        coldOpenEnabled: true,
        highlights: [
          ...prev.highlights,
          {
            id: `hl_wave_${Date.now()}`,
            speakerId: fallbackSpId,
            speakerName: sp?.name ?? '波形选区',
            text:
              extractedText ||
              `波形框选片段 (${selStart.toFixed(1)}s - ${selEnd.toFixed(1)}s)`,
            sourceStartMs,
            sourceEndMs,
            durationSec: realDurSec,
            selectionSource: 'waveform_pick',
            proposedBy: operatorName,
            confirmedBy: operatorName,
            confirmedAt: nowIso,
          },
        ],
      }));
      notify('✨ 已将框选片段加入左侧「高光片头与金句」');
      return;
    }

    if (action === 'mute_lane') {
      const resolvedTrackId =
        targetSpeakerId ?? state.tracks.find((t) => !t.isRef)?.id ?? state.tracks[0]?.id;
      if (!resolvedTrackId) {
        notify('未找到可静音的目标音轨');
        return;
      }
      const muteOutcome = applyTrackMuteSelectionToProject(
        state,
        startSec,
        endSec,
        resolvedTrackId
      );
      if (muteOutcome.addedRanges.length === 0) {
        notify('当前选区过短或未落在有效音轨时长内，未执行静音');
        return;
      }
      const nextMuteState: PodcastProjectState = {
        ...state,
        blocks: muteOutcome.nextState.blocks,
        trackMuteRanges: muteOutcome.nextState.trackMuteRanges,
      };
      const skipPreroll = shouldSkipCutPreroll(
        nextMuteState,
        false,
        nextMuteState.waveformSelectionMode ?? 'snap',
        'mute_lane'
      );
      const nextMuteTimeline = getCachedEditedTimeline(nextMuteState);
      mutateProject(
        () => nextMuteState,
        true
      );
      playFromCutSeamPreroll(nextMuteState, nextMuteTimeline, Math.min(startSec, endSec), undefined, {
        skipPreroll,
      });
      const trackName =
        state.tracks.find((t) => t.id === resolvedTrackId)?.name ?? '当前悬停轨';
      notify(
        `🔇 已静音【${trackName}】选区 (${muteOutcome.mutedDurationSec.toFixed(2)}s)，多轨总时长保持不变（按 ⌘Z 可撤销）`
      );
      return;
    }

    if (action === 'mute_other_lanes') {
      const activeTrackId =
        targetSpeakerId ?? state.tracks.find((t) => !t.isRef)?.id ?? state.tracks[0]?.id;
      const otherTracks = state.tracks.filter((t) => !t.isRef && t.id !== activeTrackId);
      if (otherTracks.length === 0) {
        notify('没有其他发言人音轨可静音');
        return;
      }
      let workingState = state;
      let totalAddedCount = 0;
      let maxMutedDur = 0;
      for (const tr of otherTracks) {
        const muteOutcome = applyTrackMuteSelectionToProject(
          workingState,
          startSec,
          endSec,
          tr.id
        );
        if (muteOutcome.addedRanges.length > 0) {
          workingState = {
            ...workingState,
            blocks: muteOutcome.nextState.blocks,
            trackMuteRanges: muteOutcome.nextState.trackMuteRanges,
          };
          totalAddedCount += muteOutcome.addedRanges.length;
          maxMutedDur = Math.max(maxMutedDur, muteOutcome.mutedDurationSec);
        }
      }
      if (totalAddedCount === 0) {
        notify('当前选区过短或未落在其他音轨有效时长内，未执行静音');
        return;
      }
      const skipPreroll = shouldSkipCutPreroll(
        workingState,
        false,
        workingState.waveformSelectionMode ?? 'snap',
        'mute_lane'
      );
      const nextMuteTimeline = getCachedEditedTimeline(workingState);
      mutateProject(() => workingState, true);
      playFromCutSeamPreroll(workingState, nextMuteTimeline, Math.min(startSec, endSec), undefined, {
        skipPreroll,
      });
      const activeTrackName =
        state.tracks.find((t) => t.id === activeTrackId)?.name ?? '当前轨';
      notify(
        `🔇 已静音除【${activeTrackName}】外的 ${otherTracks.length} 条其他音轨选区 (${maxMutedDur.toFixed(2)}s)，多轨总时长保持不变（按 ⌘Z 可撤销）`
      );
      return;
    }

    if (action === 'bleep_range') {
      const bleepOutcome = applyBleepSelectionToProject(state, startSec, endSec);
      if (bleepOutcome.addedRanges.length === 0) {
        notify('当前选区过短或未落在有效音轨时长内，未执行消音');
        return;
      }
      audioPreview.playBleepTone();
      mutateProject(() => bleepOutcome.nextState, true);
      notify(
        `🚨 已按精确选区替换为 1kHz「哔——」消音 (${bleepOutcome.bleepDurationSec.toFixed(2)}s · 不吸附文字，按 ⌘Z 可撤销)`
      );
      return;
    }

    const selectionMode = state.waveformSelectionMode ?? 'snap';
    const outcome = applyWaveformSelectionToBlocks(
      state,
      startSec,
      endSec,
      action,
      targetSpeakerId,
      { mode: selectionMode, hiResEnvelopes: hiResEnvelopesRef.current }
    );

    const prevTotalSec = timeline.totalEditedDurationSec;
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const newlyDeletedIds = new Set<string>();
    const taggedBlocks = outcome.nextBlocks.map((b, bIdx) => {
      const prevBlk =
        state.blocks[bIdx]?.blockId === b.blockId
          ? state.blocks[bIdx]
          : state.blocks.find((x) => x.blockId === b.blockId);
      if (b === prevBlk) return b;
      const prevBlockDeletedIds = new Set<string>();
      if (prevBlk) {
        for (const pt of prevBlk.tokens) {
          if (pt.deleted) prevBlockDeletedIds.add(pt.id);
        }
      }
      let blockChanged = false;
      const nextTokens = b.tokens.map((t) => {
        if (t.deleted && !prevBlockDeletedIds.has(t.id)) {
          newlyDeletedIds.add(t.id);
          if (!t.deletedBy) {
            blockChanged = true;
            return { ...t, deletedBy: operatorName };
          }
        }
        return t;
      });
      return blockChanged ? { ...b, tokens: nextTokens } : b;
    });
    const nextState: PodcastProjectState = {
      ...state,
      blocks: taggedBlocks,
      documentAnnotations: markDeleteAnnotationsConfirmedForTokens(
        state.documentAnnotations,
        newlyDeletedIds,
        taggedBlocks,
        operatorName
      ),
    };
    const nextTimeline = getCachedEditedTimeline(nextState);
    const nextTotalSec = nextTimeline.totalEditedDurationSec;
    const removedSec = Math.max(0, Number((prevTotalSec - nextTotalSec).toFixed(3)));

    const isSilentCut = isEditedRangeEffectivelySilent(state, timeline, startSec, endSec);
    const skipPreroll = shouldSkipCutPreroll(nextState, isSilentCut, selectionMode);
    const wasPlaying = isPlayingRef.current;
    mutateProject(() => nextState, true);
    playFromCutSeamPreroll(nextState, nextTimeline, Math.min(startSec, endSec), undefined, {
      skipPreroll,
    });
    const shouldPrerollPlay =
      !skipPreroll &&
      (wasPlaying
        ? (nextState.cutPrerollEnabled ?? true)
        : (nextState.pauseCutJumpEnabled ?? true));
    const backSec = nextState.cutPrerollSec ?? 3;
    const smartSeamTag =
      selectionMode === 'snap' && (outcome.seamOptimizedCount ?? 0) > 0
        ? ' · 智能护字平滑切口'
        : '';
    notify(
      shouldPrerollPlay
        ? `✂️ 已删除全轨选区并自动从 ${backSec}s 前播放审听 (-${removedSec.toFixed(2)}s · 整段 ${outcome.fullDeletedCount} 项 / 边界与间隙 ${outcome.subwordTrimmedCount} 项${smartSeamTag})`
        : isSilentCut
          ? `✂️ 已删除空白选区 (-${removedSec.toFixed(2)}s · 空白不触发回听)`
          : `✂️ 已删除全轨选区并后续吸附 (-${removedSec.toFixed(2)}s · 整段 ${outcome.fullDeletedCount} 项 / 边界与间隙 ${outcome.subwordTrimmedCount} 项${smartSeamTag})`
    );
  };

  const handleAiAutoFillHighlights = async () => {
    if (state.blocks.length === 0) {
      notify('请先导入音频轨道后再挑选高光片段');
      return;
    }

    // Try Python sidecar analyzer first; otherwise score actual blocks locally
    try {
      const res = await runPythonSidecarAnalysis(state);
      const recommended = res?.recommendedHighlights as
        | Array<{
            speakerId: string;
            speakerName: string;
            text: string;
            sourceStartMs: number;
            sourceEndMs: number;
            durationSec: number;
          }>
        | undefined;
      if (recommended && recommended.length > 0) {
        const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
        const nowIso = new Date().toISOString();
        mutateProject((prev) => {
          const next = [...prev.highlights];
          let sum = next.reduce((a, c) => a + c.durationSec, 0);
          for (const c of recommended) {
            if (
              sum + c.durationSec <= prev.targetTotalHighlightSec + 2 &&
              !next.some((h) => h.sourceStartMs === c.sourceStartMs)
            ) {
              next.push({
                ...c,
                id: `hl_ai_${Math.random().toString(36).slice(2, 7)}`,
                selectionSource: 'ai_auto',
                proposedBy: 'AI 提炼',
                confirmedBy: operatorName,
                confirmedAt: nowIso,
              });
              sum += c.durationSec;
            }
          }
          return { ...prev, coldOpenEnabled: next.length > 0, highlights: next };
        });
        notify(
          `🤖 已从当前工程自动挑选符合 [${state.minClipSec}s–${state.maxClipSec}s] 约束的高光片段`
        );
        return;
      }
    } catch {
      // Fall through to deterministic local block scoring
    }

    const spMap = Object.fromEntries(state.tracks.map((t) => [t.id, t]));
    const localCandidates = state.blocks
      .map((b) => {
        const keptWords = b.tokens.filter((t) => !t.deleted && t.type === 'word');
        if (keptWords.length === 0) return null;
        const rawDur = keptWords.reduce((a, t) => a + t.durationSec, 0);
        if (rawDur < 1.5) return null;
        const startMs = keptWords[0].sourceStartMs;
        const clippedDur = Math.min(
          state.maxClipSec,
          Math.max(state.minClipSec, Number(rawDur.toFixed(1)))
        );
        const txt = keptWords.map((t) => (t.bleeped ? '[哔——]' : t.text)).join('');
        return {
          speakerId: b.speakerId,
          speakerName: spMap[b.speakerId]?.name ?? '发言人',
          text: txt.slice(0, 80),
          sourceStartMs: startMs,
          sourceEndMs: startMs + Math.round(clippedDur * 1000),
          durationSec: clippedDur,
        };
      })
      .filter(Boolean) as Array<{
      speakerId: string;
      speakerName: string;
      text: string;
      sourceStartMs: number;
      sourceEndMs: number;
      durationSec: number;
    }>;

    if (localCandidates.length === 0) {
      notify('当前工程有效语音时长较短，暂无可自动提取的高光候选');
      return;
    }

    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const nowIso = new Date().toISOString();
    mutateProject((prev) => {
      const next = [...prev.highlights];
      let sum = next.reduce((a, c) => a + c.durationSec, 0);
      for (const c of localCandidates) {
        if (
          sum + c.durationSec <= prev.targetTotalHighlightSec + 2 &&
          !next.some((h) => h.sourceStartMs === c.sourceStartMs)
        ) {
          next.push({
            ...c,
            id: `hl_ai_${Math.random().toString(36).slice(2, 7)}`,
            selectionSource: 'ai_auto',
            proposedBy: 'AI 提炼',
            confirmedBy: operatorName,
            confirmedAt: nowIso,
          });
          sum += c.durationSec;
        }
      }
      return { ...prev, coldOpenEnabled: next.length > 0, highlights: next };
    });
    notify(`🤖 已按 [${state.minClipSec}s–${state.maxClipSec}s] 约束挑选高光片段`);
  };

  const handleExportMasterAudio = async (
    format: 'mp3' | 'wav' = 'mp3'
  ): Promise<string | null> => {
    if (state.tracks.length === 0) {
      notify('当前工程暂无可导出的音轨');
      return null;
    }
    if (
      (format === 'wav' || state.loudnessAligned) &&
      !requireEntitlement('broadcast_loudness_master', '广播级 -16 LUFS 闭环母带与无损 WAV 导出')
    ) {
      return null;
    }
    try {
      setLoadingProgress({
        active: true,
        title: `正在合并音轨并二次标准化成片 (-16.0 LUFS)`,
        stage: 'export_init',
        percent: 15,
        message: isTauriRuntime()
          ? `请选择 ${format.toUpperCase()} 保存位置...`
          : `正在多轨合并合成、应用防串音门限并执行二次音量标准化 (-16.0 LUFS)...`,
      });
      const out = await exportMasteredPodcastAudio(state, format);
      notify(`🎧 ${format.toUpperCase()} 成片已完成多轨合并与二次音量标准化 (-16.0 LUFS): ${out}`);
      recordPlanOperation(
        {
          planId: state.linkedPlanId || state.planningSnapshot?.planId,
          projectFilePath: state.projectFilePath,
        },
        { stage: 'editing', label: format === 'wav' ? '导出 WAV' : '导出 MP3' }
      );
      return isTauriRuntime() && out ? out : null;
    } catch (err) {
      const msg = String(err);
      if (!msg.includes('取消')) {
        notify(`导出失败: ${msg}`);
      }
      return null;
    } finally {
      setLoadingProgress((p) => ({ ...p, active: false }));
    }
  };

  const measureAudioDurationSec = (url: string): Promise<number | undefined> =>
    new Promise((resolve) => {
      try {
        const el = new Audio();
        let settled = false;
        const finish = (val?: number) => {
          if (settled) return;
          settled = true;
          el.removeAttribute('src');
          resolve(val && Number.isFinite(val) && val > 0 ? Number(val.toFixed(1)) : undefined);
        };
        const timer = window.setTimeout(() => finish(undefined), 2500);
        el.preload = 'metadata';
        el.onloadedmetadata = () => {
          window.clearTimeout(timer);
          finish(el.duration);
        };
        el.onerror = () => {
          window.clearTimeout(timer);
          finish(undefined);
        };
        el.src = url;
      } catch {
        resolve(undefined);
      }
    });

  const getAuxSlotLabel = (slot: AuxAudioSlot | 'bgm_clip'): string =>
    slot === 'intro_vo'
      ? '片头固定口播'
      : slot === 'bgm_clip'
      ? 'BGM 垫乐'
      : slot === 'intro'
      ? '片头 BGM'
      : '片尾 BGM';

  const appendBgmClipToProject = useCallback(
    (asset: BgmTrackAsset) => {
      const dur = asset.durationSec && asset.durationSec > 0 ? asset.durationSec : 15;
      const startSec = Number(Math.max(0, playheadRef.current).toFixed(1));
      const clipDur = Number(Math.min(dur, 20).toFixed(1));
      const newClip = {
        ...asset,
        id: `bgm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        startOffsetSec: startSec,
        customDurationSec: clipDur,
        sourceStartSec: 0,
        sourceEndSec: Number(dur.toFixed(1)),
      };
      mutateProject((prev) => {
        const existing = resolveEffectiveBgmClips(prev);
        return {
          ...prev,
          bgmClips: [...existing, newClip],
          introBgm: null,
          outroBgm: null,
          bgmWavPath: undefined,
        };
      });
    },
    [mutateProject]
  );

  const handleImportBgm = async (slot: AuxAudioSlot | 'bgm_clip') => {
    const slotLabel = getAuxSlotLabel(slot);
    if (isTauriRuntime()) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const chosen = await open({
          title: `选择${slotLabel}音频文件`,
          multiple: false,
          filters: [
            {
              name: '音频文件',
              extensions: ['wav', 'mp3', 'm4a', 'flac', 'aac', 'ogg'],
            },
          ],
        });
        if (!chosen || Array.isArray(chosen)) return;
        await ensureNativeAudioServerPort();
        const fileName = chosen.split(/[/\\]/).pop() || chosen;
        const audioUrl = buildPodAudioUrl(chosen, true);
        const durationSec = audioUrl ? await measureAudioDurationSec(audioUrl) : undefined;
        const asset: BgmTrackAsset = {
          fileName,
          filePath: chosen,
          audioUrl,
          durationSec,
          enabled: true,
        };
        if (slot === 'bgm_clip') {
          appendBgmClipToProject(asset);
        } else {
          mutateProject((prev) => ({
            ...prev,
            ...(slot === 'intro_vo'
              ? { introVoiceover: asset }
              : slot === 'intro'
              ? { introBgm: asset, bgmWavPath: chosen }
              : { outroBgm: asset }),
          }));
        }
        notify(`${slot === 'intro_vo' ? '🎙️' : '🎵'} 已导入${slotLabel}：${fileName}`);
      } catch (err) {
        notify(`导入${slotLabel}失败: ${String(err)}`);
      }
    } else {
      bgmImportToLibraryRef.current = false;
      bgmImportSlotRef.current = slot;
      browserBgmInputRef.current?.click();
    }
  };

  const handleBrowserBgmFileSelected = async (file: File) => {
    const slot = bgmImportSlotRef.current;
    const toLibraryOnly = bgmImportToLibraryRef.current;
    bgmImportToLibraryRef.current = false;
    const slotLabel = getAuxSlotLabel(slot);
    const blobUrl = URL.createObjectURL(file);
    const durationSec = await measureAudioDurationSec(blobUrl);

    let uploadedPath: string | undefined;
    try {
      const paths = await uploadBrowserAudioFilesForAsr([file]);
      if (paths && paths.length > 0) {
        uploadedPath = paths[0];
      }
    } catch {
      // Optional server upload for FFmpeg export when running in browser dev mode
    }

    if (toLibraryOnly && slot !== 'bgm_clip') {
      setGlobalAuxItems((prev) =>
        addGlobalAuxItem(
          {
            slot,
            name: file.name,
            fileName: file.name,
            filePath: uploadedPath,
            durationSec,
          },
          prev
        )
      );
      notify(`📚 已添加到全局${slotLabel}库：${file.name}`);
      return;
    }

    const asset: BgmTrackAsset = {
      fileName: file.name,
      filePath: uploadedPath,
      audioUrl: blobUrl,
      durationSec,
      enabled: true,
    };

    if (slot === 'bgm_clip') {
      appendBgmClipToProject(asset);
    } else {
      mutateProject((prev) => ({
        ...prev,
        ...(slot === 'intro_vo'
          ? { introVoiceover: asset }
          : slot === 'intro'
          ? { introBgm: asset, bgmWavPath: uploadedPath ?? prev.bgmWavPath }
          : { outroBgm: asset }),
      }));
    }
    notify(`${slot === 'intro_vo' ? '🎙️' : '🎵'} 已导入${slotLabel}：${file.name}`);
  };

  const handleToggleBgmEnabled = (slot: AuxAudioSlot) => {
    mutateProject((prev) => {
      if (slot === 'intro_vo' && prev.introVoiceover) {
        return {
          ...prev,
          introVoiceover: { ...prev.introVoiceover, enabled: !prev.introVoiceover.enabled },
        };
      }
      if (slot === 'intro' && prev.introBgm) {
        const nextEnabled = !prev.introBgm.enabled;
        return {
          ...prev,
          introBgm: { ...prev.introBgm, enabled: nextEnabled },
        };
      }
      if (slot === 'outro' && prev.outroBgm) {
        const nextEnabled = !prev.outroBgm.enabled;
        return {
          ...prev,
          outroBgm: { ...prev.outroBgm, enabled: nextEnabled },
        };
      }
      return prev;
    });
  };

  const handleRemoveBgm = (slot: AuxAudioSlot) => {
    const slotLabel = getAuxSlotLabel(slot);
    mutateProject((prev) => ({
      ...prev,
      ...(slot === 'intro_vo'
        ? { introVoiceover: null }
        : slot === 'intro'
        ? { introBgm: null, bgmWavPath: undefined }
        : { outroBgm: null }),
    }));
    notify(`🗑️ 已移除${slotLabel}`);
  };

  const handleUpdateBgmAsset = useLatestCallback(
    (slot: AuxAudioSlot, patch: Partial<BgmTrackAsset>) => {
      mutateProject((prev) => {
        if (slot === 'intro') {
          const cur = prev.introBgm ?? { fileName: '片头 BGM', enabled: true };
          return {
            ...prev,
            introBgm: { ...cur, ...patch },
          };
        }
        if (slot === 'outro') {
          const cur = prev.outroBgm ?? { fileName: '片尾 BGM', enabled: true };
          return {
            ...prev,
            outroBgm: { ...cur, ...patch },
          };
        }
        if (slot === 'intro_vo') {
          const cur = prev.introVoiceover ?? { fileName: '片头固定口播', enabled: true };
          return {
            ...prev,
            introVoiceover: { ...cur, ...patch },
          };
        }
        return prev;
      });
    }
  );

  const handleAddFileToGlobalLibrary = async (slot: AuxAudioSlot) => {
    const slotLabel = getAuxSlotLabel(slot);
    if (isTauriRuntime()) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const chosen = await open({
          title: `添加${slotLabel}到全局库`,
          multiple: false,
          filters: [
            {
              name: '音频文件',
              extensions: ['wav', 'mp3', 'm4a', 'flac', 'aac', 'ogg'],
            },
          ],
        });
        if (!chosen || Array.isArray(chosen)) return;
        await ensureNativeAudioServerPort();
        const fileName = chosen.split(/[/\\]/).pop() || chosen;
        const audioUrl = buildPodAudioUrl(chosen, true);
        const durationSec = audioUrl ? await measureAudioDurationSec(audioUrl) : undefined;
        setGlobalAuxItems((prev) =>
          addGlobalAuxItem(
            {
              slot,
              name: fileName,
              fileName,
              filePath: chosen,
              durationSec,
            },
            prev
          )
        );
        notify(`📚 已添加到全局${slotLabel}库：${fileName}`);
      } catch (err) {
        notify(`添加${slotLabel}到全局库失败: ${String(err)}`);
      }
    } else {
      bgmImportToLibraryRef.current = true;
      bgmImportSlotRef.current = slot;
      browserBgmInputRef.current?.click();
    }
  };

  const handleSaveSlotToGlobalLibrary = useLatestCallback((slot: AuxAudioSlot) => {
    const asset =
      slot === 'intro_vo'
        ? state.introVoiceover
        : slot === 'intro'
        ? state.introBgm
        : state.outroBgm;
    if (!asset) return;
    const slotLabel = getAuxSlotLabel(slot);
    setGlobalAuxItems((prev) =>
      addGlobalAuxItem(
        {
          slot,
          name: asset.fileName,
          fileName: asset.fileName,
          filePath: asset.filePath,
          durationSec: asset.durationSec,
          sourceStartSec: asset.sourceStartSec,
          sourceEndSec: asset.sourceEndSec,
          customDurationSec: asset.customDurationSec,
          fadeInMs: asset.fadeInMs,
          fadeOutMs: asset.fadeOutMs,
        },
        prev
      )
    );
    notify(`📚 已将「${asset.fileName}」保存到全局${slotLabel}库`);
  });

  const stableOpenRecentProject = useLatestCallback((path: string) => {
    void handleOpenProjectFilePath(path);
  });
  const stableOpenShownotesSummary = useLatestCallback(() => {
    handleOpenShownotes('summary');
  });
  const stableOpenShortcutsModal = useLatestCallback(() => setShortcutsModalOpen(true));
  const stableOpenGlobalAuxLibrary = useLatestCallback((slot?: AuxAudioSlot) => {
    setAuxLibraryModal({ open: true, slot: slot || 'intro' });
  });
  const stableOpenDepGuideModal = useLatestCallback(() => setDepGuideModalOpen(true));
  const stableOpenAiPlatformModal = useLatestCallback(() => setAiPlatformModalOpen(true));
  const stableOpenAppUpdate = useLatestCallback(() => {
    void handleCheckAppUpdate(false);
  });
  const stableOpenAiUsagePage = useLatestCallback(() => setActiveAdminPage('ai_usage'));
  const stableOpenAccountLoginModal = useLatestCallback(() => {
    setAccountModalTab('plans');
    setAccountBannerMsg(null);
    setAccountLoginModalOpen(true);
  });
  const stableRecalibrateTrackLoudness = useLatestCallback(() => {
    void handleRecalibrateTrackLoudness();
  });
  const stableOpenVoiceprintLibrary = useLatestCallback(() => {
    setVoiceprintModalOpen(true);
    void handleRefreshVoiceprintLibrary();
  });
  const stableEnrollTrackVoiceprint = useLatestCallback((trackId: string) => {
    void handleEnrollTrackVoiceprint(trackId);
  });
  const stableIdentifyTracksByVoiceprint = useLatestCallback(() => {
    void handleIdentifyTracksByVoiceprint();
  });
  const stableSelectCut = useLatestCallback((cut: CutPointItem) => {
    setInspectedCutState({ cut });
  });
  const stableCloseInspectedCut = useLatestCallback(() => {
    setInspectedCutState(null);
  });
  const stableAuditionCut = useLatestCallback((cut: CutPointItem) => {
    audioPreview.playSpliceAudition(cut.speakerId);
  });

  const handleApplyGlobalAuxPreset = async (
    item: GlobalAuxPresetItem,
    targetSlot?: AuxAudioSlot
  ) => {
    const destSlot = targetSlot ?? item.slot;
    const isCrossSlot = Boolean(targetSlot && targetSlot !== item.slot);
    if (isTauriRuntime() && item.filePath) {
      await ensureNativeAudioServerPort();
    }
    const asset = toBgmTrackAsset(item, { resetTrim: isCrossSlot });
    mutateProject((prev) => ({
      ...prev,
      ...(destSlot === 'intro_vo'
        ? { introVoiceover: asset }
        : destSlot === 'intro'
        ? { introBgm: asset, bgmWavPath: asset.filePath ?? prev.bgmWavPath }
        : { outroBgm: asset }),
    }));
    const slotLabel = getAuxSlotLabel(destSlot);
    notify(
      isCrossSlot
        ? `✨ 已将「${item.name}」应用于${slotLabel}（已重置为独立剪辑长度）`
        : `✨ 已应用全局${slotLabel}：${item.name}`
    );
  };

  const handleToggleGlobalAuxDefault = (item: GlobalAuxPresetItem) => {
    const nextDefaultId = item.isDefault ? null : item.id;
    setGlobalAuxItems((prev) => setDefaultGlobalAuxItem(nextDefaultId, item.slot, prev));
    const slotLabel = getAuxSlotLabel(item.slot);
    notify(
      nextDefaultId
        ? `⭐ 已将「${item.name}」设为新建工程默认${slotLabel}`
        : `已取消「${item.name}」的默认${slotLabel}设置`
    );
  };

  const handleRemoveGlobalAuxItem = (item: GlobalAuxPresetItem) => {
    setGlobalAuxItems((prev) => removeGlobalAuxItem(item.id, prev));
    notify(`🗑️ 已从全局库移除：${item.name}`);
  };

  const handleSeekToHighlight = (hl: HighlightClip) => {
    const { startSec, endSec } = resolveHighlightEditedRangeSec(timeline, hl);
    seekToSec(startSec);
    stableFocusWaveformBlock(startSec, endSec, hl.speakerId, startSec, false);
    const bodySec = Math.max(0, startSec - (timeline.prefixDurationSec || 0));
    notify(`🎯 已定位并缩放至金句片段 @${formatMmSs(bodySec)}`);
  };

  const handleSeekAndPlay = useCallback(
    (targetSec: number) => {
      seekToSec(targetSec);
      if (stateRef.current.tracks.length === 0) {
        notify('⚠️ 当前工程尚未导入音频轨道，请先点击「导入音频」或打开已有工程');
        return;
      }
      if (timelineRef.current.totalEditedDurationSec <= 0.05) {
        notify('⚠️ 当前工程可播放时长不足，请先导入音频');
        return;
      }
      const cal = reconcilePlayheadBeforePlay(
        stateRef.current,
        timelineRef.current,
        playheadRef.current
      );
      const startSec = cal.calibratedPlayheadSec;
      if (!isPlayingRef.current) {
        hoverScrubActiveRef.current = false;
        wasPlayingBeforeHoverScrubRef.current = false;
        audioPreview.stopSkim();
        isPlayingRef.current = true;
        lastLiveSyncedStateRef.current = stateRef.current;
        audioPreview.startFromUserGesture(stateRef.current, timelineRef.current, startSec, notify);
        setIsPlaying(true);
      }
    },
    [seekToSec, notify, reconcilePlayheadBeforePlay]
  );

  const handleSaveHighlight = (updated: HighlightClip) => {
    mutateProject((prev) => ({
      ...prev,
      highlights: prev.highlights.map((h) => (h.id === updated.id ? updated : h)),
    }));
    notify(
      `💾 已保存金句修改 @${formatMmSs(updated.sourceStartMs / 1000)} (${updated.durationSec.toFixed(1)}s)`
    );
  };

  const handleCopyQuotes = () => {
    if (state.highlights.length === 0) return;
    const text = state.highlights
      .map(
        (hl, idx) =>
          `${idx + 1}. [${hl.speakerName} @${formatMmSs(hl.sourceStartMs / 1000)}] “${hl.text}”`
      )
      .join('\n');
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    notify(`📋 已复制全部 ${state.highlights.length} 条金句`);
  };

  const handleRestoreAllEdits = () => {
    if (state.blocks.length === 0) return;
    audioPreview.requestSeek();
    mutateProject(
      (prev) => ({
        ...prev,
        bleepRanges: [],
        blocks: prev.blocks.map((b) => ({
          ...b,
          tokens: b.tokens.map((t) => ({
            ...t,
            deleted: false,
            trackMuted: false,
            bleeped: false,
            cutByWaveform: false,
            subwordTrimmed: false,
            durationSec: t.origDurationSec,
          })),
        })),
      }),
      true
    );
    setSelectedIds(new Set());
    notify('↺ 已恢复当前工程全部已切除、静音与消音片段');
  };

  // Permanently stable callbacks so memoized panels NEVER re-render during playheadSec ticks!
  const stableRenameProjectTitle = useLatestCallback((newTitle: string) =>
    mutateProject((p) => ({ ...p, projectTitle: newTitle }))
  );
  const handleRenameProjectTab = useLatestCallback((tabId: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    if (tabId === activeTabIdRef.current) {
      stableRenameProjectTitle(trimmed);
      return;
    }
    setProjectTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? {
              ...t,
              isDirty: true,
              state: { ...t.state, projectTitle: trimmed },
            }
          : t
      )
    );
  });
  const stableNewEmptyProject = useLatestCallback(handleNewEmptyProject);
  const stableOpenProjectFile = useLatestCallback(() => void handleOpenProjectFile());
  const stableSaveProjectFile = useLatestCallback(
    (saveAs?: boolean) => void handleSaveProjectFile(Boolean(saveAs))
  );
  const stableToggleAutoSave = useLatestCallback(() => {
    setAutoSaveEnabled((prev) => {
      const next = !prev;
      notify(
        next
          ? `⏱️ 已开启定时自动保存（每 ${autoSaveIntervalSec} 秒）`
          : '⏸️ 已关闭定时自动保存'
      );
      return next;
    });
  });
  const stableChangeAutoSaveInterval = useLatestCallback((sec: number) => {
    setAutoSaveIntervalSec(sec);
    notify(`⏱️ 自动保存间隔已设置为 ${sec} 秒`);
  });
  const stableToggleRecordingMode = useLatestCallback(() => {
    if (
      stateRef.current.recordingMode === 'same_room_sync' &&
      !requireEntitlement('multi_device_align', '多设备独立录音自动对齐')
    ) {
      return;
    }
    mutateProject((p) => ({
      ...p,
      recordingMode:
        p.recordingMode === 'same_room_sync' ? 'multi_device_align' : 'same_room_sync',
    }));
  });
  const stableCycleAutoSolo = useLatestCallback(() => {
    const curMode = stateRef.current.autoSoloMode;
    const nextMode =
      curMode === 'natural_ducking'
        ? 'hard_mute'
        : curMode === 'hard_mute'
        ? 'off'
        : 'natural_ducking';
    mutateProject((p) => ({
      ...p,
      autoSoloMode: nextMode,
    }));
    notify(
      nextMode === 'hard_mute'
        ? '🛡️ 已开启主发言强力避让：相似波形大音量串音仅保单人，不同发言将保留并标记待决策'
        : nextMode === 'natural_ducking'
        ? '🔉 已切换为自然抑回声降噪模式'
        : '🔇 已关闭非主讲抑回声降噪'
    );
  });
  const stableToggleLoudness = useLatestCallback(() =>
    mutateProject((p) => ({ ...p, loudnessAligned: !p.loudnessAligned }))
  );

  const handleRecalibrateTrackLoudness = useLatestCallback(async () => {
    if (recalibratingLoudness) return;
    const current = stateRef.current;
    const nonRefTracks = current.tracks.filter((tr) => !tr.isRef);
    if (nonRefTracks.length === 0) {
      notify('当前工程暂无可校准的发言人音轨');
      return;
    }

    setRecalibratingLoudness(true);
    try {
      const updatedById = new Map<string, Partial<SpeakerTrack>>();

      if (isTauriRuntime()) {
        const inspectable = nonRefTracks.filter((tr) => Boolean(tr.filePath));
        if (inspectable.length > 0) {
          const inspected = await inspectAndAlignNativeTracks(
            current.recordingMode,
            inspectable.map((tr) => ({
              id: tr.id,
              name: tr.name,
              role: tr.role,
              color: tr.color,
              filePath: tr.filePath!,
              isRef: false,
            }))
          );
          if (inspected) {
            for (const hit of inspected) {
              const orig = current.tracks.find((t) => t.id === hit.id);
              const keepPeaks = Boolean(orig?.peaks && orig.peaks.length > 0);
              updatedById.set(hit.id, {
                rawLufs: hit.rawLufs,
                autoGainDb: hit.autoGainDb,
                durationMs: hit.durationMs || orig?.durationMs,
                peaks: keepPeaks ? orig!.peaks : hit.peaks,
                detectedSegments: keepPeaks ? orig!.detectedSegments : hit.detectedSegments,
                roomToneStartMs: keepPeaks ? orig!.roomToneStartMs : hit.roomToneStartMs,
                roomToneEndMs: keepPeaks ? orig!.roomToneEndMs : hit.roomToneEndMs,
              });
            }
          }
        }
      } else if (typeof window !== 'undefined') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          try {
            for (const tr of nonRefTracks) {
              const srcUrl = tr.audioUrl || (tr.filePath ? buildPodAudioUrl(tr.filePath, false) : '');
              if (!srcUrl) continue;
              const resp = await fetch(srcUrl);
              if (!resp.ok) continue;
              const arrBuf = await resp.arrayBuffer();
              const audioBuf = await ctx.decodeAudioData(arrBuf);
              const measuredLufs = measureGatedIntegratedLufs(
                audioBuf.getChannelData(0),
                audioBuf.sampleRate
              );
              if (measuredLufs > -68.0) {
                updatedById.set(tr.id, {
                  rawLufs: measuredLufs,
                  autoGainDb: computeAutoGainDbFromLufs(measuredLufs, false),
                });
              }
            }
          } finally {
            await ctx.close().catch(() => undefined);
          }
        }
      }

      if (updatedById.size === 0) {
        notify('未能重新测得各轨响度（请确认音频文件可访问）');
        return;
      }

      const nextTracks = current.tracks.map((tr) => {
        const patch = updatedById.get(tr.id);
        return patch ? { ...tr, ...patch } : tr;
      });
      mutateProject((p) => ({
        ...p,
        loudnessAligned: true,
        tracks: p.tracks.map((tr) => {
          const patch = updatedById.get(tr.id);
          return patch ? { ...tr, ...patch } : tr;
        }),
      }));
      audioPreview.requestSeek();

      const summary = nextTracks
        .filter((tr) => !tr.isRef)
        .map((tr) => `${tr.name} ${tr.autoGainDb >= 0 ? '+' : ''}${tr.autoGainDb.toFixed(1)}dB`)
        .join(' · ');
      notify(`✅ 已完成 ${updatedById.size} 条音轨音量标准化（目标 -16.0 LUFS）：${summary}`);
    } catch (err) {
      notify(`重新校准音轨响度失败: ${String(err)}`);
    } finally {
      setRecalibratingLoudness(false);
    }
  });
  const stableCycleDeClick = useLatestCallback(handleCycleDeClick);
  const stableToggleStripSilence = useLatestCallback(() => {
    audioPreview.requestSeek();
    mutateProject((p) => {
      const nextFlag = !p.stripSilenceEnabled;
      return {
        ...p,
        stripSilenceEnabled: nextFlag,
        blocks: applyStripSilenceToBlocks(
          p.blocks,
          p.tracks,
          p.recordingMode,
          nextFlag,
          p.stripSilenceTargetSec,
          p.stripSilenceJitterSec ?? 0.15
        ),
      };
    });
  });
  const stableTogglePlay = useLatestCallback(handleTogglePlay);
  const stableChangePlaybackRate = useLatestCallback(handleChangePlaybackRate);
  const stableToggleAutoCruise = useLatestCallback(handleToggleAutoCruise);
  const stableChangeAutoCruiseDelaySec = useLatestCallback(handleChangeAutoCruiseDelaySec);
  const stableChangeAutoCruiseTargetRate = useLatestCallback(handleChangeAutoCruiseTargetRate);
  const stableOpenImportModal = useLatestCallback(() => setImportModalOpen(true));
  const stableQuickExportMp3 = useLatestCallback(() => void handleExportMasterAudio('mp3'));

  const stableToggleTrackSolo = useLatestCallback((trackId: string) =>
    mutateProject((p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, solo: !t.solo } : t)),
    }))
  );
  const stableToggleTrackMute = useLatestCallback((trackId: string) =>
    mutateProject((p) => ({
      ...p,
      tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, muted: !t.muted } : t)),
    }))
  );
  const stableRenameSpeakerTrack = useLatestCallback(handleRenameSpeakerTrack);
  const stableDeleteSpeakerTrack = useLatestCallback((trackId: string) => {
    void handleDeleteSpeakerTrack(trackId);
  });
  const stableReorderBlocks = useLatestCallback((newBlocks: TranscriptBlock[]) => {
    mutateProject((p) => ({ ...p, blocks: newBlocks }));
  });
  const stableSeekToHighlight = useLatestCallback(handleSeekToHighlight);
  const stableSeekAndPlay = useLatestCallback(handleSeekAndPlay);
  const stableRemoveHighlight = useLatestCallback((highlightId: string) =>
    mutateProject((p) => ({
      ...p,
      highlights: p.highlights.filter((h) => h.id !== highlightId),
    }))
  );
  const stableAiAutoFillHighlights = useLatestCallback(() => void handleAiAutoFillHighlights());
  const stableCopyQuotes = useLatestCallback(handleCopyQuotes);
  const stableImportBgm = useLatestCallback((slot: AuxAudioSlot) => void handleImportBgm(slot));
  const stableAddBgmClip = useLatestCallback(() => void handleImportBgm('bgm_clip'));
  const stableToggleBgmEnabled = useLatestCallback(handleToggleBgmEnabled);
  const stableRemoveBgm = useLatestCallback(handleRemoveBgm);
  const stableToggleBgmSolo = useLatestCallback(() =>
    mutateProject((p) => {
      if (Array.isArray(p.bgmClips)) {
        const nextSolo = !p.bgmClips.some((c) => c.solo);
        return { ...p, bgmClips: p.bgmClips.map((c) => ({ ...c, solo: nextSolo })) };
      }
      const cur = p.introBgm ?? { fileName: '内置合成垫乐', enabled: true };
      return {
        ...p,
        introBgm: { ...cur, solo: !cur.solo },
      };
    })
  );
  const stableToggleBgmMute = useLatestCallback(() =>
    mutateProject((p) => {
      if (Array.isArray(p.bgmClips)) {
        const nextMuted = !p.bgmClips.every((c) => c.muted);
        return { ...p, bgmClips: p.bgmClips.map((c) => ({ ...c, muted: nextMuted })) };
      }
      const cur = p.introBgm ?? { fileName: '内置合成垫乐', enabled: true };
      return {
        ...p,
        introBgm: { ...cur, muted: !cur.muted },
      };
    })
  );

  const stableSelectToken = useLatestCallback(handleSelectToken);
  const stableSelectRange = useLatestCallback(handleSelectRange);
  const stableClearSelection = useLatestCallback(() => setSelectedIds(new Set()));
  const stableSeekToSec = useLatestCallback(seekToSec);
  const stableHoverScrub = useLatestCallback(handleHoverScrub);
  const stableHoverScrubStop = useLatestCallback(handleHoverScrubStop);
  const stableToggleProxyEditing = useLatestCallback(() => {
    const nextVal = stateRef.current.proxyEditingEnabled === false;
    mutateProject((p) => ({ ...p, proxyEditingEnabled: nextVal }));
    notify(
      nextVal
        ? '⚡ 已开启代理文件剪辑（16kHz 轻量代理音轨，划听与多轨加载提速 6x，最终导出仍用原音质）'
        : '🎧 已切换为原音质监听模式（直接加载原始高采样率音频）'
    );
  });
  const stableInsertSilenceAtPlayhead = useLatestCallback((durSec: number) => {
    const atSec = playheadRef.current;
    mutateProject((prev) => insertSilenceAtPlayhead(prev, atSec, durSec));
    notify(`⏸ 已在 ${atSec.toFixed(1)}s 游标处插入 ${durSec.toFixed(1)}s 空白时长`);
  });
  const stableSetGroupingMode = useLatestCallback(
    (mode: PodcastProjectState['groupingMode']) =>
      mutateProject((p) => ({ ...p, groupingMode: mode }))
  );
  const stableSetSpeakerFilter = useLatestCallback((spId: string) =>
    mutateProject((p) => ({ ...p, speakerFilter: spId }))
  );
  const stableSetInteractionMode = useLatestCallback(
    (mode: PodcastProjectState['interactionMode']) =>
      mutateProject((p) => ({ ...p, interactionMode: mode }))
  );
  const stableToggleHideDeleted = useLatestCallback(() =>
    mutateProject((p) => ({ ...p, hideDeletedTokens: !p.hideDeletedTokens }))
  );
  const stableRippleDeleteSelected = useLatestCallback(handleRippleDeleteSelected);
  const stableMuteTrackSelected = useLatestCallback(handleMuteTrackSelected);
  const stableBleepSelected = useLatestCallback(handleBleepSelected);
  const stableAddSelectedToHighlight = useLatestCallback(handleAddSelectedToHighlight);
  const stableSaveHighlight = useLatestCallback(handleSaveHighlight);
  const stableCancelDuckingSelected = useLatestCallback(handleCancelDuckingSelected);
  const stableRestoreTokens = useLatestCallback((tokenIds: string[]) => {
    const restoreSet = new Set(tokenIds);
    audioPreview.requestSeek();
    mutateProject(
      (p) => ({
        ...p,
        blocks: p.blocks.map((b) => ({
          ...b,
          tokens: b.tokens.map((t) =>
            restoreSet.has(t.id)
              ? {
                  ...t,
                  deleted: false,
                  trackMuted: false,
                  cutByWaveform: false,
                  mouthClickCleaned: false,
                }
              : t
          ),
        })),
      }),
      true
    );
  });
  const stableShortenSilence = useLatestCallback((tokenId: string) => {
    const targetMapped = timelineRef.current.mappedTokens.find(
      (m) => !m.token.deleted && m.tokenId === tokenId
    );
    const nextState: PodcastProjectState = {
      ...state,
      blocks: state.blocks.map((b) => ({
        ...b,
        tokens: b.tokens.map((t) =>
          t.id === tokenId && t.type === 'silence' ? { ...t, durationSec: 0.45 } : t
        ),
      })),
    };
    const nextTimeline = getCachedEditedTimeline(nextState);
    const seamSec = targetMapped
      ? targetMapped.editedStartSec
      : remapPlayheadAfterTimelineEdit(timelineRef.current, nextTimeline, playheadRef.current);
    mutateProject(() => nextState, true);
    playFromCutSeamPreroll(nextState, nextTimeline, seamSec, undefined, {
      skipPreroll: false,
    });
  });
  const stableAcceptAllAiCorrections = useLatestCallback(handleAcceptAllAiCorrections);
  const stableApplyManualCorrection = useLatestCallback(handleApplyManualCorrection);
  const stableApplyPreferenceSmartCut = useLatestCallback(handleApplyPreferenceSmartCutAction);
  const stableCleanSpeakerFillers = useLatestCallback(handleCleanSpeakerFillers);
  const stableCompressSpeakerSilence = useLatestCallback(handleCompressSpeakerSilence);
  const stableCleanMouthClicks = useLatestCallback(handleCleanMouthClicks);
  const stableToggleRetakeExpand = useLatestCallback((blockId: string) =>
    mutateProject((p) => ({
      ...p,
      blocks: p.blocks.map((b) =>
        b.blockId === blockId ? { ...b, retakeExpanded: !b.retakeExpanded } : b
      ),
    }))
  );
  const stableToggleOverlapMute = useLatestCallback(
    (
      blockId: string,
      fallbackOv?: {
        speakerId: string;
        speakerName: string;
        text?: string;
        sourceStartMs: number;
        sourceEndMs: number;
      }
    ) =>
      mutateProject((p) => ({
        ...p,
        blocks: p.blocks.map((b) => {
          if (b.blockId !== blockId) return b;
          if (b.overlapNote) {
            const nextMuted = !b.overlapNote.muted;
            return {
              ...b,
              overlapNote: {
                ...b.overlapNote,
                muted: nextMuted,
                keepFullVolume: nextMuted ? false : b.overlapNote.keepFullVolume,
              },
            };
          }
          if (!fallbackOv) return b;
          return {
            ...b,
            overlapNote: {
              id: `ov_${blockId}`,
              speakerId: fallbackOv.speakerId,
              speakerName: fallbackOv.speakerName,
              text: fallbackOv.text || '[语音重合副轨]',
              sourceStartMs: fallbackOv.sourceStartMs,
              sourceEndMs: fallbackOv.sourceEndMs,
              muted: true,
              keepFullVolume: false,
            },
          };
        }),
      }))
  );
  const stableToggleOverlapKeepFull = useLatestCallback(
    (
      blockId: string,
      fallbackOv?: {
        speakerId: string;
        speakerName: string;
        text?: string;
        sourceStartMs: number;
        sourceEndMs: number;
      }
    ) =>
      mutateProject((p) => ({
        ...p,
        blocks: p.blocks.map((b) => {
          if (b.blockId !== blockId) return b;
          if (b.overlapNote) {
            const nextKeep = !b.overlapNote.keepFullVolume;
            return {
              ...b,
              overlapNote: {
                ...b.overlapNote,
                keepFullVolume: nextKeep,
                muted: nextKeep ? false : b.overlapNote.muted,
              },
            };
          }
          if (!fallbackOv) return b;
          return {
            ...b,
            overlapNote: {
              id: `ov_${blockId}`,
              speakerId: fallbackOv.speakerId,
              speakerName: fallbackOv.speakerName,
              text: fallbackOv.text || '[语音重合副轨]',
              sourceStartMs: fallbackOv.sourceStartMs,
              sourceEndMs: fallbackOv.sourceEndMs,
              muted: false,
              keepFullVolume: true,
            },
          };
        }),
      }))
  );
  const stableUndo = useLatestCallback(handleUndoLastEdit);
  const stableToggleCutPrerollEnabled = useLatestCallback(handleToggleCutPrerollEnabled);
  const stableTogglePauseCutJumpEnabled = useLatestCallback(handleTogglePauseCutJumpEnabled);
  const stableToggleFreeCutBlankPrerollEnabled = useLatestCallback(
    handleToggleFreeCutBlankPrerollEnabled
  );
  const stableChangeCutPrerollSec = useLatestCallback(handleChangeCutPrerollSec);
  const stableChangeStripSilenceParams = useLatestCallback(handleChangeStripSilenceParams);
  const stableResetAllEdits = useLatestCallback(handleRestoreAllEdits);
  const handleConfirmRetranscribe = (selectedAsrConfig: AsrConfig) => {
    const pending = pendingImportFiles;
    setRetranscribeModalOpen(false);
    setPendingImportFiles(null);
    mutateProject((p) => ({ ...p, asrConfig: selectedAsrConfig }));
    if (pending) {
      if (pending.kind === 'native') {
        void executeNativeAudioImport(pending.paths, selectedAsrConfig);
      } else {
        void executeBrowserAudioImport(pending.files, selectedAsrConfig);
      }
      return;
    }
    void handleRetranscribeCurrentTracks(selectedAsrConfig);
  };
  const stableRetranscribe = useLatestCallback(() => {
    if (state.tracks.length === 0) {
      notify('请先导入音频轨道');
      return;
    }
    setRetranscribeModalOpen(true);
  });
  const stableOpenAsrSettings = useLatestCallback(() => setImportModalOpen(true));
  const stableOpenSubtitleCorrection = useLatestCallback(() => {
    setDroppedSubtitle(null);
    setSubtitleModalOpen(true);
  });
  const stableOpenTranscriptOptimize = useLatestCallback(() => {
    setTranscriptOptimizeModalOpen(true);
  });
  const stableDropSubtitleFile = useLatestCallback((file: File) => {
    void readSubtitleBrowserFile(file)
      .then((loadedSub) => {
        setDroppedSubtitle(loadedSub);
        setSubtitleModalOpen(true);
      })
      .catch((err) => notify(`读取字幕文件失败: ${String(err)}`));
  });
  const stableSeekByRatio = useLatestCallback((ratio: number) =>
    seekToSec(Math.max(0, Math.min(1, ratio)) * timeline.totalEditedDurationSec)
  );
  const stableFocusWaveformBlock = useLatestCallback(
    (
      startSec: number,
      endSec: number,
      speakerId?: string,
      anchorSec?: number,
      preserveHigherZoom = false
    ) =>
      setWaveformFocusRequest((prev) => ({
        startSec,
        endSec,
        speakerId,
        anchorSec,
        preserveHigherZoom,
        seq: (prev?.seq ?? 0) + 1,
      }))
  );
  const stableExportAudio = useLatestCallback(
    (fmt: 'mp3' | 'wav') => void handleExportMasterAudio(fmt)
  );
  const stableStepPlayhead = useLatestCallback(stepPlayhead);
  const stableWaveformCutAction = useLatestCallback(handleWaveformCutAction);
  const stableSetWorkspaceLayout = useLatestCallback((mode: WorkspaceLayoutMode) => {
    setActiveAdminPage('none');
    setRecordScenarioRequest(null);
    setPlanTabRequest(null);
    if (mode !== 'record' && stateRef.current.workspaceLayout === 'record') {
      setRecentProjects(loadRecentProjects());
    }
    mutateProject((p) => ({ ...p, workspaceLayout: mode }));
  });
  const handleOpenShownotes = useCallback(
    (tab?: 'summary' | 'guests' | 'timeline' | 'activity' | 'benefits') => {
      setShownotesModal({ open: false, initialTab: tab || 'summary' });
      stableSetWorkspaceLayout('publish');
    },
    [stableSetWorkspaceLayout]
  );
  const handleOpenRecordingMode = useLatestCallback(
    (
      scenario: RecordingScenarioMode,
      options?: { inCurrentWindow?: boolean; skipInitialGateCheck?: boolean }
    ) => {
      if (
        !options?.skipInitialGateCheck &&
        (scenario === 'chat' || scenario === 'listen' || scenario === 'diary') &&
        !canUseModuleFeature(entitlements, 'multi_scenario_record')
      ) {
        const scenarioLabel =
          scenario === 'listen'
            ? '演讲模式 (PPT 提词与导图)'
            : scenario === 'diary'
              ? '声音日记 (今日概要与 AI 搭档)'
              : '讨论模式 (信息收集与 AI 参会)';
        const msg = `「${scenarioLabel}」为 Dev 会员专属功能`;
        notify(`🔒 ${msg}`);
        openBillingUpgradeModal(msg, 'plans');
        return;
      }
      if (!options?.inCurrentWindow && activeTabIdRef.current === WELCOME_TAB_ID) {
        const nextState = {
          ...createProjectWithGlobalDefaults(),
          workspaceLayout: 'record' as const,
        };
        openOrActivateProjectTab(nextState);
      } else {
        mutateProject((p) => ({ ...p, workspaceLayout: 'record' }));
      }
      setActiveAdminPage('none');
      setPlanTabRequest(null);
      welcomeNavSeqRef.current += 1;
      setRecordScenarioRequest({ scenario, seq: welcomeNavSeqRef.current });
    }
  );
  const handleOpenPlanningTab = useLatestCallback(
    (
      tab: PlanningNavTab = 'plan',
      options?: { showId?: string; planId?: string; openCreateShow?: boolean; inCurrentWindow?: boolean }
    ) => {
      if (!options?.inCurrentWindow && activeTabIdRef.current === WELCOME_TAB_ID) {
        const nextState = {
          ...createProjectWithGlobalDefaults(),
          workspaceLayout: 'plan' as const,
        };
        openOrActivateProjectTab(nextState);
      } else {
        mutateProject((p) => ({ ...p, workspaceLayout: 'plan' }));
      }
      setActiveAdminPage('none');
      setRecordScenarioRequest(null);
      welcomeNavSeqRef.current += 1;
      setPlanTabRequest({
        tab,
        seq: welcomeNavSeqRef.current,
        showId: options?.showId,
        planId: options?.planId,
        openCreateShow: options?.openCreateShow,
      });
    }
  );
  const handleOpenWelcomeNearestTask = useLatestCallback(
    async ({
      showId,
      plan,
      stage,
    }: {
      showId: string;
      plan: EpisodePlan;
      stage: EpisodeLifecycleStage;
    }) => {
      const studio = loadPlanningStudioState();
      const targetShowId = plan.showId || showId;
      let nextStudio = selectActiveShow(studio, targetShowId);
      if (nextStudio.plans.some((p) => p.id === plan.id)) {
        nextStudio = { ...nextStudio, activePlanId: plan.id };
      }
      savePlanningStudioState(nextStudio);

      const linkedShow =
        nextStudio.shows?.find((s) => s.id === targetShowId) ?? nextStudio.shows?.[0];
      const formattedPlanTitle = getPlanFormattedTitle(
        plan,
        linkedShow,
        plan.selectedTopicTitle || plan.title || ''
      );

      if (stage === 'outline') {
        handleOpenPlanningTab('plan', { showId: targetShowId, planId: plan.id });
        return;
      }

      if (stage === 'recording') {
        setActiveAdminPage('none');
        setPlanTabRequest(null);
        setRecordScenarioRequest(null);
        if (activeTabIdRef.current === WELCOME_TAB_ID) {
          openOrActivateProjectTab({
            ...createProjectWithGlobalDefaults(),
            linkedPlanId: plan.id,
            ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
            workspaceLayout: 'record',
          });
        } else {
          mutateProject((prev) => ({
            ...prev,
            linkedPlanId: plan.id,
            ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
            workspaceLayout: 'record',
          }));
        }
        return;
      }

      const dep = getLifecycleStageDependency(plan, stage);
      if (!dep.satisfied) {
        handleOpenPlanningTab('plan', { showId: targetShowId, planId: plan.id });
        notify(`ℹ️ 「${formattedPlanTitle}」尚未关联录音或工程，已为你打开该期策划单`);
        return;
      }

      if (stage === 'transcript' || stage === 'editing') {
        const targetLayout = stage === 'transcript' ? 'transcript' : 'multitrack';
        await ensurePlanProjectActive(plan);

        if (
          activeTabIdRef.current !== WELCOME_TAB_ID &&
          (stateRef.current.tracks.length > 0 || stateRef.current.projectFilePath)
        ) {
          mutateProject((prev) => ({
            ...prev,
            linkedPlanId: plan.id,
            ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
            workspaceLayout: targetLayout,
          }));
          return;
        }

        if (plan.linkedRecordingFiles && plan.linkedRecordingFiles.length > 0) {
          if (activeTabIdRef.current === WELCOME_TAB_ID) {
            openOrActivateProjectTab({
              ...createProjectWithGlobalDefaults(),
              linkedPlanId: plan.id,
              ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
              workspaceLayout: targetLayout,
            });
          } else {
            mutateProject((prev) => ({
              ...prev,
              linkedPlanId: plan.id,
              ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
              workspaceLayout: targetLayout,
            }));
          }
          setPendingImportFiles({
            kind: 'native',
            paths: plan.linkedRecordingFiles,
          });
          return;
        }

        handleOpenPlanningTab('plan', { showId: targetShowId, planId: plan.id });
        return;
      }

      // stage === 'review' || stage === 'published'
      await ensurePlanProjectActive(plan);
      if (activeTabIdRef.current === WELCOME_TAB_ID) {
        openOrActivateProjectTab({
          ...createProjectWithGlobalDefaults(),
          linkedPlanId: plan.id,
          ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
          workspaceLayout: 'publish',
        });
      }
      mutateProject((prev) => {
        const prevMeta = prev.publishConfig?.episodeMeta;
        const nextSeason =
          plan.seasonNumber != null
            ? String(plan.seasonNumber)
            : prevMeta?.seasonNumber ?? '';
        const nextEpisode =
          plan.episodeNumber != null
            ? String(plan.episodeNumber)
            : prevMeta?.episodeNumber ?? '';
        return {
          ...prev,
          linkedPlanId: plan.id,
          ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
          workspaceLayout: 'publish',
          publishConfig: {
            ...(prev.publishConfig || {}),
            episodeMeta: {
              seasonNumber: nextSeason,
              episodeNumber: nextEpisode,
              explicit: prevMeta?.explicit ?? false,
              tags: prevMeta?.tags ?? [],
              coverImageDataUrl: prevMeta?.coverImageDataUrl,
              coverImageFilePath: prevMeta?.coverImageFilePath,
              audioFilePath: prevMeta?.audioFilePath ?? '',
              publishMode: prevMeta?.publishMode ?? 'draft',
              scheduledAt:
                prevMeta?.scheduledAt?.trim() ||
                formatPlanPublishDateToLocalInput(plan),
              contentFormat: prevMeta?.contentFormat ?? 'html',
            },
          },
          shownotes: prev.shownotes ?? createEmptyShownotes(''),
        };
      });
      notify(
        stage === 'review'
          ? '📝 已进入 Shownotes 分步生成页，请逐项生成并确认每一步'
          : `✅ 已同步规划「${formattedPlanTitle}」到发布页`
      );
    }
  );
  const welcomeOpenProjects = useMemo(() => projectTabs.map((t) => t.state), [projectTabs]);

  const stableSwitchToIntroView = useLatestCallback(() => {
    setActiveAdminPage('none');
    mutateProject((p) => ({ ...p, workspaceLayout: 'intro' }));
  });
  const stableSetWaveformSelectionMode = useLatestCallback((mode: WaveformSelectionMode) => {
    mutateProject((p) => ({ ...p, waveformSelectionMode: mode }));
    notify(
      mode === 'snap'
        ? '🧲 已切换至吸附模式：框选波形将自动吸附到文字间隙'
        : '✂️ 已切换至自由模式：将严格按照精确选区删除内容'
    );
  });
  const stableToggleLeftPane = useLatestCallback(() => setLeftPaneCollapsed((v) => !v));
  const stableToggleRightPane = useLatestCallback(() => setRightPaneCollapsed((v) => !v));
  const stableSwitchToTranscriptView = useLatestCallback(() => {
    setActiveAdminPage('none');
    mutateProject((p) => ({ ...p, workspaceLayout: 'transcript' }));
  });
  const stableCleanFillersAll = useLatestCallback(() => handleCleanSpeakerFillers('all'));
  const stableCleanMouthClicksAll = useLatestCallback(() => handleCleanMouthClicks('all'));
  const stableDeleteTokenIds = useLatestCallback((tokenIds: string[]) => {
    if (tokenIds.length === 0) return;
    const idSet = new Set(tokenIds);
    let earliestStartSec = Number.POSITIVE_INFINITY;
    for (const m of timelineRef.current.mappedTokens) {
      if (!m.token.deleted && idSet.has(m.tokenId)) {
        earliestStartSec = Math.min(earliestStartSec, m.editedStartSec);
      }
    }
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const nextState: PodcastProjectState = {
      ...state,
      blocks: state.blocks.map((b) => ({
        ...b,
        tokens: b.tokens.map((t) =>
          idSet.has(t.id)
            ? { ...t, deleted: true, cutByWaveform: false, deletedBy: t.deletedBy || operatorName }
            : t
        ),
      })),
      documentAnnotations: markDeleteAnnotationsConfirmedForTokens(
        state.documentAnnotations,
        idSet,
        state.blocks,
        operatorName
      ),
    };
    const nextTimeline = getCachedEditedTimeline(nextState);
    const seamSec = Number.isFinite(earliestStartSec)
      ? earliestStartSec
      : remapPlayheadAfterTimelineEdit(timelineRef.current, nextTimeline, playheadRef.current);

    mutateProject(() => nextState, true);
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      idSet.forEach((id) => next.delete(id));
      return next;
    });
    const skipPreroll = false;
    const wasPlaying = isPlayingRef.current;
    playFromCutSeamPreroll(nextState, nextTimeline, seamSec, undefined, {
      skipPreroll,
    });
    const shouldPrerollPlay =
      !skipPreroll &&
      (wasPlaying
        ? (nextState.cutPrerollEnabled ?? true)
        : (nextState.pauseCutJumpEnabled ?? true));
    const backSec = nextState.cutPrerollSec ?? 3;
    notify(
      shouldPrerollPlay
        ? `✂️ 已切除该发言段并自动从 ${backSec}s 前播放审听（按 ⌘Z 可撤销）`
        : '✂️ 已切除该发言段并同步缝合全轨音频（按 ⌘Z 可撤销）'
    );
  });

  const stableConfirmProofreadDelete = useLatestCallback((ann: DocumentProofreadAnnotation) => {
    const matchedIds = resolveAnnotationMatchedTokenIds(ann, state.blocks);
    if (matchedIds.length === 0) {
      notify('未找到对应的语音片段，请直接在波形拖拽选区剪除');
      return;
    }
    const idSet = new Set(matchedIds);
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    const nowIso = new Date().toISOString();
    let earliestStartSec = Number.POSITIVE_INFINITY;
    for (const m of timelineRef.current.mappedTokens) {
      if (!m.token.deleted && idSet.has(m.tokenId)) {
        earliestStartSec = Math.min(earliestStartSec, m.editedStartSec);
      }
    }
    const nextBlocks = state.blocks.map((b) => ({
      ...b,
      tokens: b.tokens.map((t) =>
        idSet.has(t.id)
          ? { ...t, deleted: true, cutByWaveform: false, deletedBy: ann.authorName || operatorName }
          : t
      ),
    }));
    const confirmedList = markDeleteAnnotationsConfirmedForTokens(
      state.documentAnnotations,
      idSet,
      nextBlocks,
      operatorName
    ).map((item) =>
      item.id === ann.id
        ? { ...item, status: 'confirmed' as const, resolvedBy: operatorName, resolvedAt: nowIso }
        : item
    );
    const nextState: PodcastProjectState = {
      ...state,
      blocks: nextBlocks,
      documentAnnotations: confirmedList,
    };
    const nextTimeline = getCachedEditedTimeline(nextState);
    const seamSec = Number.isFinite(earliestStartSec)
      ? earliestStartSec
      : remapPlayheadAfterTimelineEdit(timelineRef.current, nextTimeline, playheadRef.current);
    mutateProject(() => nextState, true);
    playFromCutSeamPreroll(nextState, nextTimeline, seamSec, undefined, { skipPreroll: false });
    notify(`✓ 已确认剪除「${ann.authorName}」的删除建议（文稿同步标为已确认）`);
  });

  const stableConfirmProofreadHighlight = useLatestCallback((ann: DocumentProofreadAnnotation) => {
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    mutateProject((prev) => confirmHighlightAnnotationToProject(prev, ann.id, operatorName).nextState, true);
    notify(`✓ 已确认采纳「${ann.authorName}」的金句建议，并同步更新文稿状态`);
  });

  const stableDismissProofreadAnnotation = useLatestCallback((annotationId: string) => {
    const operatorName = accountSession?.user?.nickname?.trim() || '剪辑台';
    mutateProject((prev) => dismissProofreadAnnotation(prev, annotationId, operatorName), true);
    notify('已忽略该条校对建议');
  });

  const stableJumpToMultitrackSpan = useLatestCallback(
    (startSec: number, endSec: number, speakerId?: string) => {
      setActiveAdminPage('none');
      mutateProject((p) => ({ ...p, workspaceLayout: 'multitrack' }));
      stableSeekToSec(startSec);
      stableFocusWaveformBlock(startSec, Math.max(startSec + 0.5, endSec), speakerId || '', startSec, false);
    }
  );
  const stableMuteTokenIds = useLatestCallback((tokenIds: string[]) => {
    if (tokenIds.length === 0) return;
    const idSet = new Set(tokenIds);
    mutateProject(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => ({
          ...b,
          tokens: b.tokens.map((t) =>
            idSet.has(t.id) && t.type !== 'silence' ? { ...t, trackMuted: true } : t
          ),
        })),
      }),
      true
    );
    notify('🔇 已对该发言段执行单轨静音（按 ⌘Z 可撤销）');
  });

  const hasWorkspaceContent = state.tracks.length > 0;
  const currentWorkspaceLayout = state.workspaceLayout ?? 'multitrack';
  const prevWorkspaceLayoutRef = useRef<WorkspaceLayoutMode>(currentWorkspaceLayout);
  const prevIntroModalOpenRef = useRef<boolean>(introEditorOpen);

  useEffect(() => {
    const prevLayout = prevWorkspaceLayoutRef.current;
    const prevIntroOpen = prevIntroModalOpenRef.current;
    prevWorkspaceLayoutRef.current = currentWorkspaceLayout;
    prevIntroModalOpenRef.current = introEditorOpen;

    const layoutChanged = shouldPausePlaybackOnLayoutChange(prevLayout, currentWorkspaceLayout);
    const introModalToggled = prevIntroOpen !== introEditorOpen;
    const enteringAdminPage = activeAdminPage !== 'none';

    if (layoutChanged || introModalToggled || enteringAdminPage) {
      if (
        isPlayingRef.current ||
        prevLayout === 'intro' ||
        prevLayout === 'outro' ||
        prevIntroOpen
      ) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        audioPreview.pauseMultiTrackPlayback();
      }
    }
  }, [currentWorkspaceLayout, introEditorOpen, activeAdminPage]);

  useEffect(() => {
    closeContextMenu();
  }, [currentWorkspaceLayout, activeAdminPage, closeContextMenu]);
  const isHomeScreen =
    activeTabId === WELCOME_TAB_ID &&
    activeAdminPage !== 'ai_usage' &&
    !projectWindowActive &&
    currentWorkspaceLayout !== 'plan' &&
    currentWorkspaceLayout !== 'publish' &&
    currentWorkspaceLayout !== 'record' &&
    !hasWorkspaceContent;
  isHomeScreenRef.current = isHomeScreen;
  const isNewProjectLanding =
    activeTabId !== WELCOME_TAB_ID &&
    !hasWorkspaceContent &&
    currentWorkspaceLayout === 'multitrack' &&
    activeAdminPage !== 'ai_usage';

  // 若从欢迎页通过拖放音频/工程或直接导入进入了工作区，自动分配并激活一个工程 Tab
  useEffect(() => {
    if (
      activeTabId === WELCOME_TAB_ID &&
      (hasWorkspaceContent ||
        currentWorkspaceLayout === 'plan' ||
        currentWorkspaceLayout === 'publish' ||
        currentWorkspaceLayout === 'record' ||
        projectWindowActive)
    ) {
      const newId = createProjectTabId(tabSeqRef.current++);
      const newSnap: ProjectTabSnapshot = {
        id: newId,
        state,
        isDirty,
        playheadSec: playheadRef.current ?? 0,
        lastAutoSavedAt,
        undoStack: [...undoStackRef.current],
        createdAtMs: Date.now(),
      };
      setProjectTabs((prev) => [...prev, newSnap]);
      setActiveTabId(newId);
    }
  }, [
    activeTabId,
    hasWorkspaceContent,
    currentWorkspaceLayout,
    projectWindowActive,
    state,
    isDirty,
    lastAutoSavedAt,
  ]);

  useEffect(() => {
    const devSuffix = import.meta.env.DEV ? '声裁（开发版）' : '声裁';
    const isPlanView = (state.workspaceLayout ?? 'multitrack') === 'plan';
    const cleanTitle = state.projectTitle?.trim();
    if (!isHomeScreen && !isPlanView && cleanTitle) {
      document.title = `${cleanTitle} - ${devSuffix}`;
      void setCurrentWindowTitleNative(cleanTitle);
    } else {
      document.title = devSuffix;
      void setCurrentWindowTitleNative('');
    }
  }, [isHomeScreen, state.workspaceLayout, state.projectTitle]);

  useEffect(() => {
    if (!launchParams || launchHandledRef.current) return;
    launchHandledRef.current = true;
    if (launchParams.action === 'new_empty') {
      openOrActivateProjectTab(createProjectWithGlobalDefaults());
    } else if (launchParams.action === 'open_project' && launchParams.projectPath) {
      void handleOpenProjectFilePath(launchParams.projectPath);
    } else if (launchParams.action === 'plan') {
      handleOpenPlanningTab((launchParams.planTab as PlanningNavTab) || 'plan', {
        showId: launchParams.showId,
        openCreateShow: launchParams.openCreateShow,
      });
    } else if (launchParams.action === 'record') {
      handleOpenRecordingMode(
        (launchParams.recordingMode as RecordingScenarioMode) || 'dialogue',
        { skipInitialGateCheck: true }
      );
    } else if (launchParams.action === 'publish') {
      openOrActivateProjectTab({
        ...createProjectWithGlobalDefaults(),
        workspaceLayout: 'publish',
      });
    } else if (launchParams.action === 'import_audio') {
      openOrActivateProjectTab(createProjectWithGlobalDefaults(), { openImport: true });
    }
  }, [
    launchParams,
    createProjectWithGlobalDefaults,
    handleOpenProjectFilePath,
    handleOpenPlanningTab,
    handleOpenRecordingMode,
    openOrActivateProjectTab,
  ]);

  const handleCheckAppUpdate = useCallback(async (silent = false) => {
    if (!silent) {
      setUpdateModalOpen(true);
    }
    setUpdateChecking(true);
    setUpdateCheckError(null);
    try {
      const res = await checkForAppUpdate();
      setAppVersion(res.currentVersion);
      setUpdateCheckResult(res);
      if (silent && res.hasUpdate && res.latest) {
        const skipped = getSkippedUpdateVersion();
        if (res.latest.isMandatory || skipped !== res.latest.version) {
          if (res.latest.isMandatory) {
            setUpdateModalOpen(true);
          }
        }
      }
    } catch (err) {
      if (!silent) {
        setUpdateCheckError(err instanceof Error ? err.message : '检查更新失败');
      }
    } finally {
      setUpdateChecking(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getAppVersionInfo()
      .then((info) => {
        if (!cancelled && info.version) {
          setAppVersion(info.version);
        }
      })
      .catch(() => {});

    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void handleCheckAppUpdate(true);
      }
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [handleCheckAppUpdate]);

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-zinc-950 text-zinc-100">
      {/* Hidden Browser File Inputs for .podcraft Open & Quick Audio Import */}
      <input
        ref={browserProjectInputRef}
        type="file"
        accept=".podcraft,.json,application/json"
        onChange={handleBrowserProjectFileSelected}
        className="hidden"
      />
      <input
        ref={browserAudioInputRef}
        type="file"
        multiple
        accept="audio/*,.wav,.mp3,.m4a,.flac"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handlePickBrowserAudioFiles(e.target.files);
            e.target.value = '';
          }
        }}
        className="hidden"
      />
      <input
        ref={browserBgmInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.flac,.aac,.ogg"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleBrowserBgmFileSelected(f);
            e.target.value = '';
          }
        }}
        className="hidden"
      />

      {toastMsg && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 text-xs font-semibold shadow-2xl border border-zinc-300">
          {toastMsg}
        </div>
      )}

      <LoadingProgressModal
        progress={loadingProgress}
        onCancel={handleCancelRetranscribe}
      />
      <RetranscribeConfirmModal
        open={retranscribeModalOpen || pendingImportFiles !== null}
        state={state}
        mode={pendingImportFiles ? 'import' : 'retranscribe'}
        walletBalancePoints={walletBalancePoints}
        entitlements={entitlements}
        onRequestUpgrade={openBillingUpgradeModal}
        pendingTrackNames={
          pendingImportFiles
            ? pendingImportFiles.kind === 'native'
              ? pendingImportFiles.paths.map((p) => p.split(/[/\\]/).pop() ?? p)
              : pendingImportFiles.files.map((f) => f.name)
            : undefined
        }
        pendingTrackPaths={
          pendingImportFiles?.kind === 'native' ? pendingImportFiles.paths : undefined
        }
        pendingBrowserFiles={
          pendingImportFiles?.kind === 'browser' ? pendingImportFiles.files : undefined
        }
        onClose={() => {
          setRetranscribeModalOpen(false);
          setPendingImportFiles(null);
        }}
        onRemovePendingTrack={
          pendingImportFiles
            ? (index) => {
                setPendingImportFiles((prev) => {
                  if (!prev) return null;
                  if (prev.kind === 'native') {
                    const nextPaths = prev.paths.filter((_, i) => i !== index);
                    return nextPaths.length > 0 ? { kind: 'native', paths: nextPaths } : null;
                  }
                  const nextFiles = prev.files.filter((_, i) => i !== index);
                  return nextFiles.length > 0 ? { kind: 'browser', files: nextFiles } : null;
                });
              }
            : undefined
        }
        onConfirm={handleConfirmRetranscribe}
      />

      {cloudAsrFallbackPrompt && (
        <div
          onClick={() => setCloudAsrFallbackPrompt(null)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-zinc-900 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 border-b border-zinc-800 bg-amber-950/20 flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 font-bold text-sm">
                !
              </div>
              <div>
                <h3 className="text-sm font-bold text-zinc-100">云端语音识别异常</h3>
                <p className="text-[11px] text-amber-300/90">
                  {cloudAsrFallbackPrompt.provider === 'xfyun'
                    ? '科大讯飞'
                    : cloudAsrFallbackPrompt.provider === 'volcengine_doubao'
                      ? '火山引擎豆包'
                      : 'DeepSeek ASR'}{' '}
                  转写未成功，请确认是否改用本地模型
                </p>
              </div>
            </div>

            <div className="p-5 space-y-3">
              <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-950/20 text-rose-200 leading-relaxed break-all max-h-36 overflow-y-auto">
                {cloudAsrFallbackPrompt.errorMessage}
              </div>
              <p className="text-zinc-300 leading-relaxed">
                您的音频轨道已完整保留。是否改用{' '}
                <strong className="text-emerald-300">本地 SenseVoice 离线模型</strong>{' '}
                继续进行语音识别？（本地识别永久 0 声望，无需网络或云端额度）
              </p>
            </div>

            <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloudAsrFallbackPrompt(null)}
                className="px-3.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-700 transition cursor-pointer"
              >
                暂不识别
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextCfg: AsrConfig = {
                    ...(state.asrConfig ?? {
                      provider: 'local_sensevoice',
                      apiKey: '',
                      baseUrl: 'https://api.deepseek.com',
                      model: '',
                      fallbackToLocal: true,
                    }),
                    provider: 'local_sensevoice',
                  };
                  setCloudAsrFallbackPrompt(null);
                  mutateProject((p) => ({ ...p, asrConfig: nextCfg }));
                  void handleRetranscribeCurrentTracks(nextCfg);
                }}
                className="px-4 py-1.5 rounded-lg font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg transition cursor-pointer"
              >
                确认使用本地模型识别
              </button>
            </div>
          </div>
        </div>
      )}
      <ShortcutsModal
        open={shortcutsModalOpen}
        onClose={() => setShortcutsModalOpen(false)}
      />
      <GlobalAuxLibraryModal
        open={auxLibraryModal.open}
        initialSlot={auxLibraryModal.slot}
        items={globalAuxItems}
        activeFiles={{
          intro_vo: state.introVoiceover?.fileName,
          intro: state.introBgm?.fileName,
          outro: state.outroBgm?.fileName,
        }}
        onClose={() => setAuxLibraryModal((prev) => ({ ...prev, open: false }))}
        onAddFileToLibrary={(slot) => void handleAddFileToGlobalLibrary(slot)}
        onApplyPreset={(item, targetSlot) => void handleApplyGlobalAuxPreset(item, targetSlot)}
        onToggleDefault={handleToggleGlobalAuxDefault}
        onRemoveItem={handleRemoveGlobalAuxItem}
      />

      <ProjectTabsBar
        tabs={projectTabs}
        activeTabId={activeTabId}
        currentState={state}
        currentIsDirty={isDirty}
        onSelectTab={handleSelectProjectTab}
        onCloseTab={handleCloseProjectTab}
        onRenameTab={handleRenameProjectTab}
      />

      <TopStudioBar
        state={state}
        isHomeScreen={isHomeScreen}
        isNewProjectLanding={isNewProjectLanding}
        isDirty={isDirty}
        savedDurationSec={timeline.savedDurationSec}
        isPlaying={isPlaying}
        autoSaveEnabled={autoSaveEnabled}
        autoSaveIntervalSec={autoSaveIntervalSec}
        lastAutoSavedAt={lastAutoSavedAt}
        onToggleAutoSave={stableToggleAutoSave}
        onChangeAutoSaveInterval={stableChangeAutoSaveInterval}
        onRenameProjectTitle={stableRenameProjectTitle}
        onNewEmptyProject={stableNewEmptyProject}
        onOpenProjectFile={stableOpenProjectFile}
        onSaveProjectFile={stableSaveProjectFile}
        recentProjects={recentProjects}
        onOpenRecentProject={stableOpenRecentProject}
        onClearRecentProjects={handleClearRecentProjects}
        onRegisterFileAssociation={handleRegisterFileAssociation}
        onSetWorkspaceLayout={stableSetWorkspaceLayout}
        onToggleRecordingMode={stableToggleRecordingMode}
        onCycleAutoSolo={stableCycleAutoSolo}
        onToggleLoudness={stableToggleLoudness}
        onCycleDeClick={stableCycleDeClick}
        onToggleStripSilence={stableToggleStripSilence}
        onChangeStripSilenceParams={stableChangeStripSilenceParams}
        onToggleCutPrerollEnabled={stableToggleCutPrerollEnabled}
        onTogglePauseCutJumpEnabled={stableTogglePauseCutJumpEnabled}
        onToggleFreeCutBlankPrerollEnabled={stableToggleFreeCutBlankPrerollEnabled}
        onChangeCutPrerollSec={stableChangeCutPrerollSec}
        onToggleAutoCruise={stableToggleAutoCruise}
        onChangeAutoCruiseDelaySec={stableChangeAutoCruiseDelaySec}
        onChangeAutoCruiseTargetRate={stableChangeAutoCruiseTargetRate}
        onTogglePlay={stableTogglePlay}
        onOpenImportModal={stableOpenImportModal}
        onQuickExportAudio={stableQuickExportMp3}
        onOpenShownotes={stableOpenShownotesSummary}
        leftPaneCollapsed={leftPaneCollapsed}
        rightPaneCollapsed={rightPaneCollapsed}
        onToggleLeftPane={stableToggleLeftPane}
        onToggleRightPane={stableToggleRightPane}
        speakerDeckPosition={speakerDeckPosition}
        onChangeSpeakerDeckPosition={setSpeakerDeckPosition}
        onOpenShortcuts={stableOpenShortcutsModal}
        onOpenGlobalAuxLibrary={stableOpenGlobalAuxLibrary}
        onOpenDepGuide={stableOpenDepGuideModal}
        onOpenAiPlatform={stableOpenAiPlatformModal}
        appVersion={appVersion}
        availableUpdateVersion={
          updateCheckResult?.hasUpdate && updateCheckResult.latest
            ? updateCheckResult.latest.version
            : null
        }
        onOpenAppUpdate={stableOpenAppUpdate}
        isAiUsagePageOpen={activeAdminPage === 'ai_usage'}
        onOpenAiUsagePage={stableOpenAiUsagePage}
        aiPlatformConfig={aiPlatformConfig}
        allowByok={entitlements.allowByok}
        onSaveAiPlatformConfig={handleSaveAiPlatformConfig}
        aiConfiguredCount={countConfiguredProviders(aiPlatformConfig)}
        accountSession={accountSession}
        walletBalancePoints={walletBalancePoints}
        pointsDiscount={entitlements.pointsDiscount}
        walletTransactions={walletTransactions}
        subscriptionTier={entitlements.tier}
        subscriptionPeriodEnd={subscriptionInfo?.currentPeriodEnd || entitlements.periodEnd || ''}
        subscriptionStatus={subscriptionInfo?.status}
        onOpenAccountLogin={stableOpenAccountLoginModal}
        onImportBgm={stableImportBgm}
        onToggleBgmEnabled={stableToggleBgmEnabled}
        onRemoveBgm={stableRemoveBgm}
        onSaveSlotToGlobalLibrary={handleSaveSlotToGlobalLibrary}
        onUpdateState={mutateProject}
        onNotify={notify}
      />

      <div ref={workspaceRowRef} className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* 左侧音轨与素材栏（仅在音轨视图展示；文稿/录制/规划/发布/管理员页面全宽替换左右侧边栏） */}
        {activeAdminPage !== 'ai_usage' &&
          hasWorkspaceContent &&
          (state.workspaceLayout ?? 'multitrack') !== 'transcript' &&
          (state.workspaceLayout ?? 'multitrack') !== 'record' &&
          (state.workspaceLayout ?? 'multitrack') !== 'plan' &&
          (state.workspaceLayout ?? 'multitrack') !== 'publish' &&
          (leftPaneCollapsed ? (
            <div className="relative w-7 shrink-0 border-r border-zinc-800 bg-zinc-900/90 flex flex-col items-center py-2.5 gap-2.5 select-none">
              <button
                type="button"
                onClick={stableToggleLeftPane}
                title="展开左侧音轨与素材栏（也可向右拖拽边缘拉出）"
                className="p-1 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 cursor-pointer transition"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
              </button>
              <span className="px-1 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300">
                {state.tracks.length}
              </span>
              <button
                type="button"
                onClick={stableToggleLeftPane}
                title="点击展开左侧音轨与素材栏"
                className="flex-1 flex items-center justify-center text-[11px] tracking-widest text-zinc-400 hover:text-zinc-200 cursor-pointer [writing-mode:vertical-rl]"
              >
                音轨与素材
              </button>
              <div
                onPointerDown={(e) => handleStartResizeSidePane('left', e)}
                title="向右拖拽拉出左侧音轨与素材栏"
                className="absolute inset-y-0 -right-1 w-2 cursor-col-resize hover:bg-blue-500/35 z-20 transition-colors"
              />
            </div>
          ) : (
            <>
              <div
                style={{ width: `${leftPaneWidth}px` }}
                className="shrink-0 h-full min-h-0 overflow-hidden"
              >
                <LeftTrackAndChapterPane
                  state={state}
                  onToggleTrackSolo={stableToggleTrackSolo}
                  onToggleTrackMute={stableToggleTrackMute}
                  onRenameSpeakerTrack={stableRenameSpeakerTrack}
                  onDeleteTrack={stableDeleteSpeakerTrack}
                  onSeekToHighlight={stableSeekToHighlight}
                  onRemoveHighlight={stableRemoveHighlight}
                  onAiAutoFillHighlights={stableAiAutoFillHighlights}
                  onCopyQuotes={stableCopyQuotes}
                  onOpenImportModal={stableOpenImportModal}
                  onImportBgm={stableImportBgm}
                  onAddBgmClip={stableAddBgmClip}
                  onSeekToSec={stableSeekToSec}
                  onToggleBgmEnabled={stableToggleBgmEnabled}
                  onRemoveBgm={stableRemoveBgm}
                  onOpenGlobalAuxLibrary={stableOpenGlobalAuxLibrary}
                  onSaveSlotToGlobalLibrary={handleSaveSlotToGlobalLibrary}
                  onUpdateState={mutateProject}
                  onNotify={notify}
                  onCollapsePane={stableToggleLeftPane}
                  onOpenHighlightEditModal={setGlobalEditingHighlight}
                  onOpenIntroEditor={stableSwitchToIntroView}
                  savedVoiceprintCount={voiceprintProfiles.length}
                  enrollingTrackId={enrollingTrackId}
                  identifyingVoiceprints={identifyingVoiceprints}
                  recalibratingLoudness={recalibratingLoudness}
                  onRecalibrateTrackLoudness={stableRecalibrateTrackLoudness}
                  onOpenVoiceprintLibrary={stableOpenVoiceprintLibrary}
                  onEnrollTrackVoiceprint={stableEnrollTrackVoiceprint}
                  onIdentifyTracksByVoiceprint={stableIdentifyTracksByVoiceprint}
                  onConfirmProofreadHighlight={stableConfirmProofreadHighlight}
                  onDismissProofreadAnnotation={stableDismissProofreadAnnotation}
                />
              </div>
              <div
                onPointerDown={(e) => handleStartResizeSidePane('left', e)}
                onDoubleClick={() => setLeftPaneWidth(DEFAULT_LEFT_PANE_WIDTH)}
                title="左右拖拽调整左侧栏宽度（拖至最左自动收起 · 双击恢复默认宽度）"
                className="w-1.5 shrink-0 relative z-20 cursor-col-resize group flex items-center justify-center bg-zinc-950 border-x border-zinc-800/80 hover:bg-blue-500/15 transition-colors"
              >
                <div
                  className={`w-[2px] h-10 rounded-full transition-colors ${
                    resizingSide === 'left'
                      ? 'bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.9)]'
                      : 'bg-zinc-700/70 group-hover:bg-blue-400/80'
                  }`}
                />
                {resizingSide === 'left' && (
                  <span className="pointer-events-none absolute top-3 left-2.5 px-1.5 py-0.5 rounded bg-zinc-900/95 border border-blue-500/60 font-mono text-[10px] text-blue-300 shadow-lg whitespace-nowrap">
                    {leftPaneWidth}px
                  </span>
                )}
              </div>
            </>
          ))}

        {activeAdminPage === 'ai_usage' ? (
          <AiUsagePage
            aiPlatformConfig={aiPlatformConfig}
            allowByok={entitlements.allowByok}
            onBackToStudio={() => setActiveAdminPage('none')}
            onNotify={notify}
          />
        ) : (state.workspaceLayout ?? 'multitrack') === 'plan' ? (
          <Suspense fallback={null}>
            <LazyPlanningWorkspace
              projectState={state}
              initialTabRequest={planTabRequest}
              entitlements={entitlements}
              onRequestUpgrade={openBillingUpgradeModal}
              recentProjects={recentProjects}
              onOpenProjectFilePath={(filePath) => void handleOpenProjectFilePath(filePath)}
              onLoadPlanProjectInBackground={(filePath) =>
                handleOpenProjectFilePath(filePath, { stayInPlanView: true })
              }
              onRemoveRecentProject={(filePath) => {
                setRecentProjects(removeRecentProject(filePath));
                notify('已从最近编辑记录中移除');
              }}
              onClearRecentProjects={handleClearRecentProjects}
              onSavePlanToProject={async ({ plan, hosts, guests }) => {
                const latestStudio = loadPlanningStudioState();
                const linkedShow =
                  (plan.showId
                    ? latestStudio.shows?.find((s) => s.id === plan.showId)
                    : undefined) ?? latestStudio.shows?.[0];
                const formattedTitle = getPlanFormattedTitle(
                  plan,
                  linkedShow,
                  plan.selectedTopicTitle || plan.title || ''
                );
                const baseSnap = buildPlanningSnapshotFromStudio(latestStudio, plan.id);
                const nextSnapshot = baseSnap
                  ? {
                      ...baseSnap,
                      planId: plan.id,
                      planTitle: plan.title,
                      selectedTopicTitle: plan.selectedTopicTitle,
                      initialIdea: plan.initialIdea,
                      topicSuggestions: plan.topicSuggestions,
                      questions: plan.questions,
                      interviewMap: plan.interviewMap,
                      tips: plan.tips,
                      hosts,
                      guests,
                    }
                  : undefined;

                let nextStateToPersist: PodcastProjectState | null = null;
                mutateProject((prev) => {
                  const isDefaultTitle =
                    !prev.projectTitle?.trim() ||
                    prev.projectTitle.startsWith('未命名播客工程');
                  const updated: PodcastProjectState = {
                    ...prev,
                    linkedPlanId: plan.id,
                    projectTitle:
                      isDefaultTitle && formattedTitle ? formattedTitle : prev.projectTitle,
                    ...(nextSnapshot ? { planningSnapshot: nextSnapshot } : {}),
                  };
                  nextStateToPersist = updated;
                  return updated;
                });

                const targetState = nextStateToPersist ?? stateRef.current;
                if (targetState?.projectFilePath && isTauriRuntime()) {
                  try {
                    const res = await savePodcraftProject(targetState, false);
                    if (res) {
                      setState((prev) => ({
                        ...prev,
                        projectFilePath: res.savedPath,
                        lastSavedAt: res.savedAt,
                      }));
                      setIsDirty(false);
                      recordPlanOperation(
                        { planId: plan.id, projectFilePath: res.savedPath },
                        { stage: 'outline', label: '保存大纲', at: res.savedAt }
                      );
                    }
                  } catch {
                    // 已写入工程状态，定时自动保存会兜底
                  }
                }
              }}
              onSyncPlanToPublish={async ({ plan }) => {
                await ensurePlanProjectActive(plan);

                const studio = loadPlanningStudioState();
                const linkedShow =
                  (plan.showId ? studio.shows?.find((s) => s.id === plan.showId) : undefined) ??
                  studio.shows?.[0];
                const formattedPlanTitle = getPlanFormattedTitle(
                  plan,
                  linkedShow,
                  plan.selectedTopicTitle || plan.title || ''
                );

                mutateProject((prev) => {
                  const prevMeta = prev.publishConfig?.episodeMeta;
                  const nextSeason =
                    plan.seasonNumber != null
                      ? String(plan.seasonNumber)
                      : prevMeta?.seasonNumber ?? '';
                  const nextEpisode =
                    plan.episodeNumber != null
                      ? String(plan.episodeNumber)
                      : prevMeta?.episodeNumber ?? '';
                  return {
                    ...prev,
                    linkedPlanId: plan.id,
                    ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                    workspaceLayout: 'publish',
                    publishConfig: {
                      ...(prev.publishConfig || {}),
                      episodeMeta: {
                        seasonNumber: nextSeason,
                        episodeNumber: nextEpisode,
                        explicit: prevMeta?.explicit ?? false,
                        tags: prevMeta?.tags ?? [],
                        coverImageDataUrl: prevMeta?.coverImageDataUrl,
                        coverImageFilePath: prevMeta?.coverImageFilePath,
                        audioFilePath: prevMeta?.audioFilePath ?? '',
                        publishMode: prevMeta?.publishMode ?? 'draft',
                        scheduledAt: prevMeta?.scheduledAt ?? '',
                        contentFormat: prevMeta?.contentFormat ?? 'html',
                      },
                    },
                    shownotes: prev.shownotes ?? createEmptyShownotes(''),
                  };
                });
                notify(`📝 已进入 Shownotes 分步生成页，请逐项生成并确认每一步`);
              }}
              onOpenLifecycleTarget={async ({
                stage,
                plan,
                hosts,
                guests,
                bindProjectFile,
                forcePickProjectFile,
                transcriptAction,
                transcriptFile,
              }) => {
                const resolveFormattedPlanTitle = () => {
                  const studio = loadPlanningStudioState();
                  const linkedShow =
                    (plan.showId ? studio.shows?.find((s) => s.id === plan.showId) : undefined) ??
                    studio.shows?.[0];
                  return getPlanFormattedTitle(
                    plan,
                    linkedShow,
                    plan.selectedTopicTitle || plan.title || ''
                  );
                };
                const formattedPlanTitle = resolveFormattedPlanTitle();

                const syncShownotesFromPlan = (targetLayout?: PodcastProjectState['workspaceLayout']) => {
                  const studio = loadPlanningStudioState();
                  const linkedShow =
                    (plan.showId ? studio.shows?.find((s) => s.id === plan.showId) : undefined) ??
                    studio.shows?.[0];
                  const formattedPlanTitle = getPlanFormattedTitle(
                    plan,
                    linkedShow,
                    plan.selectedTopicTitle || plan.title || ''
                  );

                  mutateProject((prev) => {
                    const prevMeta = prev.publishConfig?.episodeMeta;
                    const nextSeason =
                      plan.seasonNumber != null
                        ? String(plan.seasonNumber)
                        : prevMeta?.seasonNumber ?? '';
                    const nextEpisode =
                      plan.episodeNumber != null
                        ? String(plan.episodeNumber)
                        : prevMeta?.episodeNumber ?? '';
                    return {
                      ...prev,
                      linkedPlanId: plan.id,
                      ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                      ...(targetLayout ? { workspaceLayout: targetLayout } : {}),
                      publishConfig: {
                        ...(prev.publishConfig || {}),
                        episodeMeta: {
                          seasonNumber: nextSeason,
                          episodeNumber: nextEpisode,
                          explicit: prevMeta?.explicit ?? false,
                          tags: prevMeta?.tags ?? [],
                          coverImageDataUrl: prevMeta?.coverImageDataUrl,
                          coverImageFilePath: prevMeta?.coverImageFilePath,
                          audioFilePath: prevMeta?.audioFilePath ?? '',
                          publishMode: prevMeta?.publishMode ?? 'draft',
                          scheduledAt:
                            prevMeta?.scheduledAt?.trim() ||
                            formatPlanPublishDateToLocalInput(plan),
                          contentFormat: prevMeta?.contentFormat ?? 'html',
                        },
                      },
                      shownotes: prev.shownotes ?? createEmptyShownotes(''),
                    };
                  });
                };

                if (stage === 'recording') {
                  mutateProject((prev) => ({
                    ...prev,
                    linkedPlanId: plan.id,
                    ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                    workspaceLayout: 'record',
                  }));
                  return;
                }

                const dep = getLifecycleStageDependency(plan, stage);
                if (!dep.satisfied && !forcePickProjectFile) {
                  notify(`🔒 ${dep.reason || '需先完成录制并关联录制文件'}`);
                  return;
                }

                if (stage === 'review') {
                  await ensurePlanProjectActive(plan);
                  syncShownotesFromPlan('publish');
                  notify('📝 已进入 Shownotes 分步生成页，请逐项生成并确认每一步');
                  return;
                }

                if (stage === 'published') {
                  await ensurePlanProjectActive(plan);
                  syncShownotesFromPlan('publish');
                  notify(`✅ 已同步规划「${plan.title}」到发布页`);
                  return;
                }

                if (stage === 'transcript' || stage === 'editing') {
                  const targetLayout = stage === 'transcript' ? 'transcript' : 'multitrack';
                  if (forcePickProjectFile) {
                    await handleOpenProjectFile();
                    const openedPath = stateRef.current.projectFilePath;
                    if (openedPath) {
                      bindProjectFile?.(openedPath, formattedPlanTitle || stateRef.current.projectTitle);
                    }
                    mutateProject((prev) => ({
                      ...prev,
                      linkedPlanId: plan.id,
                      ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                      workspaceLayout: targetLayout,
                    }));
                    return;
                  }

                  await ensurePlanProjectActive(plan);

                  if (stage === 'transcript' && transcriptAction === 'transcribe') {
                    if (stateRef.current.tracks.length > 0) {
                      mutateProject((prev) => ({
                        ...prev,
                        linkedPlanId: plan.id,
                      }));
                      setRetranscribeModalOpen(true);
                      return;
                    }
                    if (plan.linkedRecordingFiles && plan.linkedRecordingFiles.length > 0) {
                      mutateProject((prev) => ({
                        ...prev,
                        linkedPlanId: plan.id,
                      }));
                      setPendingImportFiles({
                        kind: 'native',
                        paths: plan.linkedRecordingFiles,
                      });
                      return;
                    }
                    await handleOpenProjectFile();
                    if (stateRef.current.projectFilePath) {
                      bindProjectFile?.(
                        stateRef.current.projectFilePath,
                        stateRef.current.projectTitle
                      );
                    }
                    if (stateRef.current.tracks.length > 0) {
                      mutateProject((prev) => ({
                        ...prev,
                        linkedPlanId: plan.id,
                      }));
                      setRetranscribeModalOpen(true);
                    }
                    return;
                  }

                  if (stage === 'transcript' && transcriptAction === 'upload' && transcriptFile) {
                    const rawText = await transcriptFile.text();
                    const parsed = parseSubtitleDocument(rawText, transcriptFile.name);
                    const baseTracks =
                      stateRef.current.tracks.length > 0
                        ? stateRef.current.tracks
                        : [
                            {
                              id: 'sp_1',
                              name: hosts[0]?.name || '主播',
                              role: 'host' as const,
                              roleLabel: '主持人',
                              color: '#3b82f6',
                              rawLufs: -18,
                              autoGainDb: 0,
                              syncOffsetMs: 0,
                              roomToneStartMs: 0,
                              roomToneEndMs: 500,
                              peaks: [],
                              solo: false,
                              muted: false,
                            },
                          ];
                    const nextBlocks = buildTranscriptBlocksFromSubtitleDocument(
                      parsed,
                      baseTracks,
                      stateRef.current.glossary
                    );
                    if (nextBlocks.length === 0) {
                      notify(`⚠️ 未能从「${transcriptFile.name}」解析出有效文稿内容`);
                      return;
                    }
                    mutateProject((prev) => ({
                      ...prev,
                      linkedPlanId: plan.id,
                      tracks: prev.tracks.length > 0 ? prev.tracks : baseTracks,
                      blocks: nextBlocks,
                      workspaceLayout: 'transcript',
                    }));
                    notify(`✅ 已上传并解析文稿「${transcriptFile.name}」（共 ${nextBlocks.length} 段）`);
                    return;
                  }

                  if (stateRef.current.tracks.length > 0 || stateRef.current.projectFilePath) {
                    if (stateRef.current.projectFilePath && !plan.linkedProjectPath) {
                      bindProjectFile?.(
                        stateRef.current.projectFilePath,
                        formattedPlanTitle || stateRef.current.projectTitle
                      );
                    }
                    mutateProject((prev) => ({
                      ...prev,
                      linkedPlanId: plan.id,
                      ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                      workspaceLayout: targetLayout,
                    }));
                    return;
                  }

                  if (plan.linkedRecordingFiles && plan.linkedRecordingFiles.length > 0) {
                    mutateProject((prev) => ({
                      ...prev,
                      linkedPlanId: plan.id,
                      ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                      workspaceLayout: targetLayout,
                    }));
                    setPendingImportFiles({
                      kind: 'native',
                      paths: plan.linkedRecordingFiles,
                    });
                    return;
                  }

                  await handleOpenProjectFile();
                  const openedPath = stateRef.current.projectFilePath;
                  if (openedPath) {
                    bindProjectFile?.(openedPath, formattedPlanTitle || stateRef.current.projectTitle);
                  }
                  if (stateRef.current.tracks.length > 0 || openedPath) {
                    mutateProject((prev) => ({
                      ...prev,
                      linkedPlanId: plan.id,
                      ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                      workspaceLayout: targetLayout,
                    }));
                  }
                }
              }}
              onNotify={notify}
            />
          </Suspense>
        ) : (state.workspaceLayout ?? 'multitrack') === 'publish' ? (
          <Suspense fallback={null}>
            <LazyPublishWorkspace
              key={activeTabId}
              state={state}
              timeline={timeline}
              entitlements={entitlements}
              openEditingTabs={publishOpenEditingTabs}
              onSwitchToEditingTabForPublish={(tabId) => {
                handleSelectProjectTab(tabId);
                mutateProject((p) => ({ ...p, workspaceLayout: 'publish' }));
              }}
              onActivatePlanProjectForPublish={async (planId) => {
                const studio = loadPlanningStudioState();
                const plan = studio.plans.find((p) => p.id === planId);
                if (!plan) return false;
                const activated = await ensurePlanProjectActive(plan);
                if (!activated) return false;
                const linkedShow =
                  (plan.showId ? studio.shows?.find((s) => s.id === plan.showId) : undefined) ??
                  studio.shows?.[0];
                const formattedPlanTitle = getPlanFormattedTitle(
                  plan,
                  linkedShow,
                  plan.selectedTopicTitle || plan.title || ''
                );
                mutateProject((prev) => {
                  const prevMeta = prev.publishConfig?.episodeMeta;
                  const nextSeason =
                    plan.seasonNumber != null
                      ? String(plan.seasonNumber)
                      : prevMeta?.seasonNumber ?? '';
                  const nextEpisode =
                    plan.episodeNumber != null
                      ? String(plan.episodeNumber)
                      : prevMeta?.episodeNumber ?? '';
                  return {
                    ...prev,
                    linkedPlanId: plan.id,
                    ...(formattedPlanTitle ? { projectTitle: formattedPlanTitle } : {}),
                    workspaceLayout: 'publish',
                    publishConfig: {
                      ...(prev.publishConfig || {}),
                      episodeMeta: {
                        seasonNumber: nextSeason,
                        episodeNumber: nextEpisode,
                        explicit: prevMeta?.explicit ?? false,
                        tags: prevMeta?.tags ?? [],
                        coverImageDataUrl: prevMeta?.coverImageDataUrl,
                        coverImageFilePath: prevMeta?.coverImageFilePath,
                        audioFilePath: prevMeta?.audioFilePath ?? '',
                        publishMode: prevMeta?.publishMode ?? 'draft',
                        scheduledAt:
                          prevMeta?.scheduledAt?.trim() ||
                          formatPlanPublishDateToLocalInput(plan),
                        contentFormat: prevMeta?.contentFormat ?? 'html',
                      },
                    },
                    shownotes: prev.shownotes ?? createEmptyShownotes(''),
                  };
                });
                notify(`✅ 已关联剪辑工程，请在下方逐项生成并确认 Shownotes`);
                return true;
              }}
              onResolveLinkedTranscript={async () => {
                const cur = stateRef.current;
                const allTabs = snapshotCurrentTabToList(projectTabsRef.current);
                const studio = loadPlanningStudioState();
                const planId = cur.linkedPlanId || cur.planningSnapshot?.planId;
                const matchedPlan = planId
                  ? studio.plans.find((p) => p.id === planId)
                  : undefined;

                const tabHit =
                  findBestTabForPlan(allTabs, matchedPlan, {
                    excludeTabId: activeTabIdRef.current,
                  }) ||
                  findFallbackEditingTabForPublish(allTabs, activeTabIdRef.current, cur);

                if (tabHit) {
                  const srt = buildPureSrtTranscript(
                    tabHit.state,
                    getCachedEditedTimeline(tabHit.state)
                  ).trim();
                  if (srt) {
                    return {
                      srt,
                      sourceLabel: `工程「${tabHit.state.projectTitle || '未命名播客工程'}」剪辑字幕`,
                    };
                  }
                }

                const linkedPath = matchedPlan?.linkedProjectPath?.trim();
                if (linkedPath) {
                  try {
                    const loaded = await peekPodcraftProjectFromPathOrUrl(linkedPath);
                    if (loaded) {
                      const srt = buildPureSrtTranscript(
                        loaded,
                        getCachedEditedTimeline(loaded)
                      ).trim();
                      if (srt) {
                        return {
                          srt,
                          sourceLabel: `关联工程「${loaded.projectTitle || matchedPlan?.title || '已关联工程'}」剪辑字幕`,
                        };
                      }
                    }
                  } catch {
                    // ignore background peek error
                  }
                }

                return null;
              }}
              onRequestUpgrade={openBillingUpgradeModal}
              onRequestLogin={handleAccountAuthExpired}
              onUpdateState={mutateProject}
              onSeekToSec={stableSeekToSec}
              onExportProjectAudio={handleExportMasterAudio}
              onNotify={notify}
            />
          </Suspense>
        ) : (state.workspaceLayout ?? 'multitrack') === 'record' ? (
          <Suspense fallback={null}>
            <LazyRecordingWorkspace
              state={state}
              initialScenarioRequest={recordScenarioRequest}
              entitlements={entitlements}
              onRequestUpgrade={openBillingUpgradeModal}
              onOpenAiPlatform={() => setAiPlatformModalOpen(true)}
              onOpenDepGuide={() => setDepGuideModalOpen(true)}
              onNotify={notify}
              onImportLiveSessionToEditor={handleImportLiveSessionToEditor}
              onOpenProjectFilePath={handleOpenProjectFilePath}
              onRecentProjectsChanged={() => setRecentProjects(loadRecentProjects())}
              onReturnToWelcome={() => stableSetWorkspaceLayout('multitrack')}
            />
          </Suspense>
        ) : !hasWorkspaceContent && activeTabId !== WELCOME_TAB_ID ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 bg-zinc-950 text-zinc-200 overflow-y-auto">
            <div className="max-w-2xl w-full rounded-3xl border border-zinc-800/90 bg-zinc-900/75 p-6 sm:p-8 space-y-6 shadow-2xl">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[11px] font-medium text-blue-300">
                    新建工程
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    全局标签与 AI 消耗将实时同步该工程名
                  </span>
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="new-project-title-input"
                    className="block text-xs font-medium text-zinc-400"
                  >
                    工程名称
                  </label>
                  <input
                    id="new-project-title-input"
                    type="text"
                    value={state.projectTitle}
                    onChange={(e) => {
                      const val = e.target.value;
                      setState((prev) => ({ ...prev, projectTitle: val }));
                    }}
                    onBlur={() => {
                      if (!state.projectTitle.trim()) {
                        setState((prev) => ({
                          ...prev,
                          projectTitle: formatDefaultUntitledProjectTitle(),
                        }));
                      }
                    }}
                    placeholder="请输入播客工程名称..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-700 bg-zinc-950/90 text-sm font-semibold text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-blue-500 transition"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() =>
                    handleOpenPlanningTab('plan', { inCurrentWindow: true })
                  }
                  className="p-4 rounded-2xl border border-indigo-500/35 bg-indigo-950/25 hover:bg-indigo-950/45 hover:border-indigo-400/60 text-left transition cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
                    <span>📋</span>
                    <span>从节目创建</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    选择已有节目或新建节目，AI 策划选题并生成访谈大纲
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    handleOpenRecordingMode('dialogue', { inCurrentWindow: true })
                  }
                  className="p-4 rounded-2xl border border-rose-500/35 bg-rose-950/25 hover:bg-rose-950/45 hover:border-rose-400/60 text-left transition cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-rose-200">
                    <span>🎙️</span>
                    <span>从录制创建</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {canUseModuleFeature(entitlements, 'multi_scenario_record')
                      ? '进入录制工作台，支持播客 / 讨论 / 演讲 / 声音日记实时转写'
                      : '进入录制工作台，支持播客分轨录音与实时转写'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isTauriRuntime()) {
                      void handlePickNativeAudioFiles();
                    } else {
                      browserAudioInputRef.current?.click();
                    }
                  }}
                  className="p-4 rounded-2xl border border-blue-500/35 bg-blue-950/25 hover:bg-blue-950/45 hover:border-blue-400/60 text-left transition cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-blue-200">
                    <span>🎛️</span>
                    <span>从多轨文件创建</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    导入 WAV / MP3 / M4A / FLAC 多轨音频，自动对齐并生成文稿
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => void handleOpenProjectFile()}
                  className="p-4 rounded-2xl border border-amber-500/30 bg-zinc-800/50 hover:bg-zinc-800 hover:border-amber-400/50 text-left transition cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                    <span>📂</span>
                    <span>打开已有工程</span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    选择本地 .podcraft 工程文件，完整恢复音轨、文稿与剪辑进度
                  </p>
                </button>
              </div>
            </div>
          </div>
        ) : !hasWorkspaceContent ? (
          <WelcomeScreen
            allowMultiScenario={canUseModuleFeature(entitlements, 'multi_scenario_record')}
            openProjects={welcomeOpenProjects}
            onOpenPlanning={handleOpenPlanningTab}
            onOpenNearestTask={handleOpenWelcomeNearestTask}
            onOpenRecordingMode={handleOpenRecordingMode}
            onOpenRecordingHome={() => {
              if (activeTabIdRef.current === WELCOME_TAB_ID) {
                openOrActivateProjectTab({
                  ...createProjectWithGlobalDefaults(),
                  workspaceLayout: 'record',
                });
                return;
              }
              stableSetWorkspaceLayout('record');
            }}
            onImportAudioFiles={() => {
              if (activeTabIdRef.current === WELCOME_TAB_ID) {
                openOrActivateProjectTab(createProjectWithGlobalDefaults());
              }
              if (isTauriRuntime()) {
                void handlePickNativeAudioFiles();
              } else {
                browserAudioInputRef.current?.click();
              }
            }}
            onOpenProjectFile={() => void handleOpenProjectFile()}
            onOpenPublish={() => {
              if (activeTabIdRef.current === WELCOME_TAB_ID) {
                openOrActivateProjectTab({
                  ...createProjectWithGlobalDefaults(),
                  workspaceLayout: 'publish',
                });
                return;
              }
              stableSetWorkspaceLayout('publish');
            }}
            onDropFiles={(dropped) => {
              if (dropped[0].name.endsWith('.podcraft') || dropped[0].name.endsWith('.json')) {
                void readPodcraftProjectBrowserFile(dropped[0], (pct, msg) =>
                  setLoadingProgress({
                    active: true,
                    title: '正在加载播客工程文件',
                    stage: 'drop_project',
                    percent: pct,
                    message: msg,
                  })
                )
                  .then((loaded) => {
                    applyLoadedProject(loaded);
                  })
                  .catch((err) => notify(`打开工程失败: ${String(err)}`))
                  .finally(() => setLoadingProgress((p) => ({ ...p, active: false })));
              } else {
                void handlePickBrowserAudioFiles(dropped);
              }
            }}
          />
        ) : (state.workspaceLayout ?? 'multitrack') === 'transcript' ? (
          <TranscriptWorkspace
            state={state}
            timeline={timeline}
            selectedIds={selectedIds}
            canUndo={undoDepth > 0}
            onSelectToken={stableSelectToken}
            onSelectRange={stableSelectRange}
            onClearSelection={stableClearSelection}
            onSeekToSec={stableSeekToSec}
            onFocusWaveformBlock={stableFocusWaveformBlock}
            onSetGroupingMode={stableSetGroupingMode}
            onSetSpeakerFilter={stableSetSpeakerFilter}
            onSetInteractionMode={stableSetInteractionMode}
            onToggleHideDeleted={stableToggleHideDeleted}
            onRippleDeleteSelected={stableRippleDeleteSelected}
            onMuteTrackSelected={stableMuteTrackSelected}
            onBleepSelected={stableBleepSelected}
            onAddSelectedToHighlight={stableAddSelectedToHighlight}
            onDeleteTokenIds={stableDeleteTokenIds}
            onRestoreTokens={stableRestoreTokens}
            onShortenSilence={stableShortenSilence}
            onAcceptAllAiCorrections={stableAcceptAllAiCorrections}
            onApplyManualCorrection={stableApplyManualCorrection}
            onCleanSpeakerFillers={stableCleanSpeakerFillers}
            onCompressSpeakerSilence={stableCompressSpeakerSilence}
            onCleanMouthClicks={stableCleanMouthClicks}
            onToggleRetakeExpand={stableToggleRetakeExpand}
            onToggleOverlapMute={stableToggleOverlapMute}
            onToggleOverlapKeepFull={stableToggleOverlapKeepFull}
            onCancelDuckingSelected={stableCancelDuckingSelected}
            onWaveformCutAction={stableWaveformCutAction}
            onUndo={stableUndo}
            onResetAllEdits={stableResetAllEdits}
            onRetranscribe={stableRetranscribe}
            onOpenSubtitleCorrection={stableOpenSubtitleCorrection}
            onOpenTranscriptOptimize={stableOpenTranscriptOptimize}
            onDropSubtitleFile={stableDropSubtitleFile}
            onRenameSpeakerTrack={stableRenameSpeakerTrack}
            onReorderBlocks={stableReorderBlocks}
            onOpenShownotes={handleOpenShownotes}
            onSeekToHighlight={stableSeekToHighlight}
            onRemoveHighlight={stableRemoveHighlight}
            onUpdateState={mutateProject}
            onAiAutoFillHighlights={stableAiAutoFillHighlights}
            onCopyQuotes={stableCopyQuotes}
            onNotify={notify}
            onOpenHighlightEditModal={setGlobalEditingHighlight}
            isPlaying={isPlaying}
            onTogglePlay={stableTogglePlay}
            onSeekAndPlay={stableSeekAndPlay}
            onChangePlaybackRate={stableChangePlaybackRate}
            onToggleAutoCruise={stableToggleAutoCruise}
            accountSession={accountSession}
            onJumpToMultitrackSpan={stableJumpToMultitrackSpan}
          />
        ) : (
          <WaveformEditorBar
            isMainStage
            projectOpenRev={projectOpenRev}
            onInsertSilenceAtPlayhead={stableInsertSilenceAtPlayhead}
            state={state}
            timeline={timeline}
            isPlaying={isPlaying}
            selectedTokenIds={selectedIds}
            canUndo={undoDepth > 0}
            rightPaneCollapsed={rightPaneCollapsed}
            onToggleRightPane={stableToggleRightPane}
            speakerDeckPosition={speakerDeckPosition}
            onChangeSpeakerDeckPosition={setSpeakerDeckPosition}
            onSwitchToTranscriptView={stableSwitchToTranscriptView}
            onTogglePlay={stableTogglePlay}
            onStepPlayhead={stableStepPlayhead}
            onChangePlaybackRate={stableChangePlaybackRate}
            onToggleAutoCruise={stableToggleAutoCruise}
            onChangeAutoCruiseDelaySec={stableChangeAutoCruiseDelaySec}
            onChangeAutoCruiseTargetRate={stableChangeAutoCruiseTargetRate}
            onSeekToSec={stableSeekToSec}
            onHoverScrub={stableHoverScrub}
            onHoverScrubStop={stableHoverScrubStop}
            onToggleProxyEditing={stableToggleProxyEditing}
            onWaveformCutAction={stableWaveformCutAction}
            onToggleTrackSolo={stableToggleTrackSolo}
            onToggleTrackMute={stableToggleTrackMute}
            onDeleteTrack={stableDeleteSpeakerTrack}
            onToggleBgmSolo={stableToggleBgmSolo}
            onToggleBgmMute={stableToggleBgmMute}
            onImportBgm={stableImportBgm}
            onAddBgmClip={stableAddBgmClip}
            onRenameSpeakerTrack={stableRenameSpeakerTrack}
            onSelectToken={stableSelectToken}
            onSelectRange={stableSelectRange}
            focusRequest={waveformFocusRequest}
            onClearSelection={stableClearSelection}
            onRippleDeleteSelected={stableRippleDeleteSelected}
            onMuteTrackSelected={stableMuteTrackSelected}
            onBleepSelected={stableBleepSelected}
            onAddSelectedToHighlight={stableAddSelectedToHighlight}
            onShortenSilence={stableShortenSilence}
            onDeleteTokenIds={stableDeleteTokenIds}
            onMuteTokenIds={stableMuteTokenIds}
            onCleanFillers={stableCleanFillersAll}
            onApplyPreferenceSmartCut={stableApplyPreferenceSmartCut}
            onCleanMouthClicks={stableCleanMouthClicksAll}
            onUndo={stableUndo}
            onRetranscribe={stableRetranscribe}
            onOpenAsrSettings={stableOpenAsrSettings}
            onApplyManualCorrection={stableApplyManualCorrection}
            onToggleOverlapMute={stableToggleOverlapMute}
            onToggleOverlapKeepFull={stableToggleOverlapKeepFull}
            onCancelDuckingSelected={stableCancelDuckingSelected}
            onSetWaveformSelectionMode={stableSetWaveformSelectionMode}
            onToggleCutPrerollEnabled={stableToggleCutPrerollEnabled}
            onChangeCutPrerollSec={stableChangeCutPrerollSec}
            onUpdateBgmAsset={handleUpdateBgmAsset}
            onUpdateHighlight={stableSaveHighlight}
            onUpdateState={mutateProject}
            onOpenIntroEditor={stableSwitchToIntroView}
            onNotify={notify}
            cutPoints={allCutPoints}
            cutOverviewActive={!rightPaneCollapsed && activeRightTab === 'cuts'}
            cutCategoryFilter={rightCutCategoryFilter}
            inspectedCutId={inspectedCutState?.cut.id ?? null}
            onInspectCutPoint={handleInspectCutPoint}
            onUndoCut={handleUndoCutPoint}
            onAuditionCut={stableAuditionCut}
            onOpenCutReportModal={handleOpenCutReportModal}
            onConfirmProofreadDelete={stableConfirmProofreadDelete}
            onConfirmProofreadHighlight={stableConfirmProofreadHighlight}
            onDismissProofreadAnnotation={stableDismissProofreadAnnotation}
          />
        )}

        {/* 右侧 AI 栏（仅在音轨视图展示；文稿/录制/规划/发布/管理员页面全宽替换左右侧边栏） */}
        {activeAdminPage !== 'ai_usage' &&
          hasWorkspaceContent &&
          (state.workspaceLayout ?? 'multitrack') !== 'transcript' &&
          (state.workspaceLayout ?? 'multitrack') !== 'record' &&
          (state.workspaceLayout ?? 'multitrack') !== 'plan' &&
          (state.workspaceLayout ?? 'multitrack') !== 'publish' &&
          (rightPaneCollapsed ? (
            <div className="relative w-7 shrink-0 border-l border-zinc-800 bg-zinc-900/90 flex flex-col items-center py-2.5 gap-2.5 select-none">
              <div
                onPointerDown={(e) => handleStartResizeSidePane('right', e)}
                title="向左拖拽拉出右侧 AI 工作台"
                className="absolute inset-y-0 -left-1 w-2 cursor-col-resize hover:bg-blue-500/35 z-20 transition-colors"
              />
              <button
                type="button"
                onClick={stableToggleRightPane}
                title="展开右侧 AI 工作台（也可向左拖拽边缘拉出）"
                className="p-1 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 cursor-pointer transition"
              >
                <PanelRightOpen className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={stableToggleRightPane}
                title="点击展开右侧高光·曲线·导出工作台"
                className="flex-1 flex items-center justify-center text-[11px] tracking-widest text-zinc-400 hover:text-zinc-200 cursor-pointer [writing-mode:vertical-rl]"
              >
                高光·曲线·导出
              </button>
            </div>
          ) : (
            <>
              <div
                onPointerDown={(e) => handleStartResizeSidePane('right', e)}
                onDoubleClick={() => setRightPaneWidth(DEFAULT_RIGHT_PANE_WIDTH)}
                title="左右拖拽调整右侧工作台宽度（拖至最右自动收起 · 双击恢复默认宽度）"
                className="w-1.5 shrink-0 relative z-20 cursor-col-resize group flex items-center justify-center bg-zinc-950 border-x border-zinc-800/80 hover:bg-blue-500/15 transition-colors"
              >
                <div
                  className={`w-[2px] h-10 rounded-full transition-colors ${
                    resizingSide === 'right'
                      ? 'bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.9)]'
                      : 'bg-zinc-700/70 group-hover:bg-blue-400/80'
                  }`}
                />
                {resizingSide === 'right' && (
                  <span className="pointer-events-none absolute top-3 right-2.5 px-1.5 py-0.5 rounded bg-zinc-900/95 border border-blue-500/60 font-mono text-[10px] text-blue-300 shadow-lg whitespace-nowrap">
                    {rightPaneWidth}px
                  </span>
                )}
              </div>
              <div
                style={{ width: `${rightPaneWidth}px` }}
                className="shrink-0 h-full min-h-0 overflow-hidden"
              >
                <RightAiWorkbench
                  state={state}
                  timeline={timeline}
                  activeTab={activeRightTab}
                  onSwitchTab={setActiveRightTab}
                  onUpdateState={mutateProject}
                  onAiAutoFillHighlights={stableAiAutoFillHighlights}
                  onCleanSpeakerFillers={stableCleanSpeakerFillers}
                  onSeekByRatio={stableSeekByRatio}
                  onSeekToSec={stableSeekToSec}
                  onExportAudio={stableExportAudio}
                  onOpenShownotes={stableOpenShownotesSummary}
                  onOpenCutReportModal={handleOpenCutReportModal}
                  inspectedCut={inspectedCutState?.cut ?? null}
                  allCuts={allCutPoints}
                  cutCategoryFilter={rightCutCategoryFilter}
                  onChangeCutCategoryFilter={setRightCutCategoryFilter}
                  onSelectCut={stableSelectCut}
                  onCloseInspectedCut={stableCloseInspectedCut}
                  onUndoCut={handleUndoCutPoint}
                  onAuditionCut={stableAuditionCut}
                  onNotify={notify}
                  onCollapsePane={stableToggleRightPane}
                />
              </div>
            </>
          ))}
      </div>

      {activeAdminPage !== 'ai_usage' &&
        hasWorkspaceContent &&
        (state.workspaceLayout ?? 'multitrack') === 'transcript' && (
        <WaveformEditorBar
          projectOpenRev={projectOpenRev}
          state={state}
          timeline={timeline}
          isPlaying={isPlaying}
          focusRequest={waveformFocusRequest}
          onTogglePlay={stableTogglePlay}
          onStepPlayhead={stableStepPlayhead}
          onChangePlaybackRate={stableChangePlaybackRate}
          onToggleAutoCruise={stableToggleAutoCruise}
          onChangeAutoCruiseDelaySec={stableChangeAutoCruiseDelaySec}
          onChangeAutoCruiseTargetRate={stableChangeAutoCruiseTargetRate}
          onSeekToSec={stableSeekToSec}
          onHoverScrub={stableHoverScrub}
          onHoverScrubStop={stableHoverScrubStop}
          onToggleProxyEditing={stableToggleProxyEditing}
          onWaveformCutAction={stableWaveformCutAction}
          onToggleTrackSolo={stableToggleTrackSolo}
          onToggleTrackMute={stableToggleTrackMute}
          onDeleteTrack={stableDeleteSpeakerTrack}
          onToggleBgmSolo={stableToggleBgmSolo}
          onToggleBgmMute={stableToggleBgmMute}
          onImportBgm={stableImportBgm}
          onRenameSpeakerTrack={stableRenameSpeakerTrack}
          onSetWaveformSelectionMode={stableSetWaveformSelectionMode}
          onUpdateBgmAsset={handleUpdateBgmAsset}
          onUpdateHighlight={stableSaveHighlight}
          onNotify={notify}
          cutPoints={allCutPoints}
          inspectedCutId={inspectedCutState?.cut.id ?? null}
          onInspectCutPoint={handleInspectCutPoint}
          onUndoCut={handleUndoCutPoint}
          onAuditionCut={stableAuditionCut}
          onOpenCutReportModal={handleOpenCutReportModal}
          onConfirmProofreadDelete={stableConfirmProofreadDelete}
          onConfirmProofreadHighlight={stableConfirmProofreadHighlight}
          onDismissProofreadAnnotation={stableDismissProofreadAnnotation}
        />
      )}

      {importModalOpen && (
        <Suspense fallback={null}>
          <LazyImportTracksModal
            open={importModalOpen}
            state={state}
            entitlements={entitlements}
            onRequestUpgrade={openBillingUpgradeModal}
            onClose={() => setImportModalOpen(false)}
            onUpdateState={mutateProject}
            onDeleteTrack={stableDeleteSpeakerTrack}
            onPickNativeAudioFiles={() => void handlePickNativeAudioFiles()}
            onPickBrowserAudioFiles={(files) => void handlePickBrowserAudioFiles(files)}
            onOpenProjectFile={() => void handleOpenProjectFile()}
            onImportBgm={(slot) => void handleImportBgm(slot)}
            onOpenSubtitleCorrection={() => {
              setDroppedSubtitle(null);
              setSubtitleModalOpen(true);
            }}
            onRetranscribe={stableRetranscribe}
            onOpenDepGuide={() => setDepGuideModalOpen(true)}
            savedVoiceprintCount={voiceprintProfiles.length}
            onOpenVoiceprintLibrary={() => {
              setVoiceprintModalOpen(true);
              void handleRefreshVoiceprintLibrary();
            }}
          />
        </Suspense>
      )}

      {transcriptOptimizeModalOpen && (
        <Suspense fallback={null}>
          <LazyTranscriptOptimizeModal
            open={transcriptOptimizeModalOpen}
            state={state}
            onClose={() => setTranscriptOptimizeModalOpen(false)}
            onOpenAiConfig={() => {
              setTranscriptOptimizeModalOpen(false);
              setAiPlatformModalOpen(true);
            }}
            onApplyOptimization={(updater, summaryMsg) => {
              audioPreview.requestSeek();
              mutateProject((prev) => updater(prev), true);
              notify(summaryMsg);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {subtitleModalOpen && (
        <Suspense fallback={null}>
          <LazySubtitleCorrectionModal
            open={subtitleModalOpen}
            state={state}
            initialSubtitle={droppedSubtitle}
            onClose={() => {
              setSubtitleModalOpen(false);
              setDroppedSubtitle(null);
            }}
            onApplyCorrection={(updater) => {
              audioPreview.requestSeek();
              mutateProject((prev) => {
                const next = updater(prev);
                return {
                  ...next,
                  blocks: refineProjectBlocksWithWaveform(
                    next.blocks,
                    next.tracks,
                    next.recordingMode,
                    hiResEnvelopesRef.current
                  ),
                };
              }, true);
            }}
            onNotify={notify}
          />
        </Suspense>
      )}

      {shownotesModal.open && (
        <Suspense fallback={null}>
          <LazyShownotesModal
            open={shownotesModal.open}
            initialTab={shownotesModal.initialTab}
            state={state}
            timeline={timeline}
            onUpdateState={mutateProject}
            onSeekToSec={stableSeekToSec}
            onNotify={notify}
            onClose={() => setShownotesModal((p) => ({ ...p, open: false }))}
          />
        </Suspense>
      )}

      <DependencyGuideModal
        open={depGuideModalOpen}
        onClose={() => setDepGuideModalOpen(false)}
        state={state}
        onUpdateState={mutateProject}
        onNotify={notify}
      />

      <AppUpdateModal
        open={updateModalOpen}
        currentVersion={appVersion}
        checkResult={updateCheckResult}
        checking={updateChecking}
        checkError={updateCheckError}
        onRecheck={() => void handleCheckAppUpdate(false)}
        onClose={() => setUpdateModalOpen(false)}
        onNotify={notify}
      />

      <AiConfigPlatformModal
        open={aiPlatformModalOpen}
        config={aiPlatformConfig}
        entitlements={entitlements}
        onRequestUpgrade={openBillingUpgradeModal}
        onClose={() => setAiPlatformModalOpen(false)}
        onSaveConfig={handleSaveAiPlatformConfig}
        onOpenDepGuide={() => setDepGuideModalOpen(true)}
      />

      <AccountLoginModal
        open={accountLoginModalOpen}
        session={accountSession}
        entitlements={entitlements}
        initialTab={accountModalTab}
        bannerMessage={accountBannerMsg}
        onClose={() => {
          setAccountLoginModalOpen(false);
          setAccountBannerMsg(null);
        }}
        onLoginSuccess={handleAccountLoginSuccess}
        onLogout={handleAccountLogout}
        onWalletUpdated={(w) => setWalletBalancePoints(w.balancePoints)}
        onEntitlementsUpdated={(nextEnt, nextSub) => {
          setEntitlements(nextEnt);
          setCachedAllowByok(nextEnt.allowByok);
          saveCachedUserEntitlements(nextEnt, accountSession?.user?.id);
          if (nextSub) {
            setSubscriptionInfo(nextSub);
          }
        }}
      />

      <XfyunVoiceprintLibraryModal
        open={voiceprintModalOpen}
        profiles={voiceprintProfiles}
        tracks={state.tracks}
        isLoggedIn={Boolean(accountSession?.token && accountSession.provider !== 'demo')}
        loading={voiceprintLoading}
        enrollingTrackId={enrollingTrackId}
        identifying={identifyingVoiceprints}
        maxVoiceprints={entitlements.maxVoiceprints}
        tier={entitlements.tier}
        onRequestUpgrade={openBillingUpgradeModal}
        onClose={() => setVoiceprintModalOpen(false)}
        onRefresh={() => void handleRefreshVoiceprintLibrary()}
        onRequestLogin={() => setAccountLoginModalOpen(true)}
        onEnrollTrack={(trackId, existingProfileId) =>
          void handleEnrollTrackVoiceprint(trackId, existingProfileId)
        }
        onIdentifyTracks={() => void handleIdentifyTracksByVoiceprint()}
        onUpdateProfile={handleUpdateVoiceprintProfile}
        onDeleteProfile={handleDeleteVoiceprintProfile}
      />

      <SmartCutConfirmModal
        open={Boolean(smartCutModalOutcome)}
        outcome={smartCutModalOutcome}
        auditioningItemId={auditioningCutItemId}
        onAuditionCutPoint={handleAuditionCutPoint}
        onStopAudition={handleStopCutAudition}
        onConfirm={handleConfirmPreferenceSmartCut}
        onCancel={handleCancelPreferenceSmartCut}
        onSeekToSec={stableSeekToSec}
      />

      <CutReportAndProfileModal
        open={cutReportModal.open}
        initialTab={cutReportModal.tab}
        state={state}
        timeline={timeline}
        cuts={allCutPoints}
        entitlements={entitlements}
        onRequestUpgrade={openBillingUpgradeModal}
        onClose={() => setCutReportModal((prev) => ({ ...prev, open: false }))}
        onUndoCut={handleUndoCutPoint}
        onSeekToSec={stableSeekToSec}
        onImportHabitConfig={handleImportHabitConfig}
        onNotify={notify}
      />

      {globalEditingHighlight && (
        <HighlightEditModal
          open={Boolean(globalEditingHighlight)}
          highlight={globalEditingHighlight}
          tracks={state.tracks}
          onClose={() => setGlobalEditingHighlight(null)}
          onSave={handleSaveHighlight}
        />
      )}

      {introEditorOpen && (
        <Suspense fallback={null}>
          <LazyIntroEditorModal
            open={introEditorOpen}
            state={state}
            timeline={timeline}
            onClose={() => setIntroEditorOpen(false)}
            onUpdateState={mutateProject}
            onImportBgm={(slot) => void handleImportBgm(slot)}
            onSeekMainPlayhead={stableSeekToSec}
            onNotify={notify}
          />
        </Suspense>
      )}
      {inspectedCutState?.anchor && (
        <CutDetailPopover
          cut={inspectedCutState.cut}
          anchorPos={inspectedCutState.anchor}
          onClose={stableCloseInspectedCut}
          onUndoCut={handleUndoCutPoint}
          onSeekToSec={stableSeekToSec}
          onAudition={stableAuditionCut}
          onOpenAllCuts={() => handleOpenCutReportModal('cuts')}
        />
      )}
      <ConfirmDialogHost />
    </div>
  );
};
