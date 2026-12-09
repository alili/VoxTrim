import React, { useEffect, useMemo, useRef, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Download,
  FileText,
  Fingerprint,
  FolderOpen,
  GitMerge,
  History,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  BookOpen,
  Presentation,
  RefreshCw,
  Scissors,
  Settings2,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard } from '../engine/tauriBridge';
import { buildPodAudioUrl } from '../data/emptyProject';
import { PodcastProjectState } from '../types/podcast';
import {
  LiveAsrEngineMode,
  LiveCloudRefineProvider,
  LiveAudioFormat,
  LiveQuestion,
  LiveQuestionType,
  LiveSessionPhase,
  LiveSessionSnapshot,
  LiveSpeakerSuggestionCandidate,
  LiveScenario,
  LiveSessionPrep,
  LiveSpeaker,
  LiveSpeakerAnalysisMode,
  LiveSpeakerRole,
  LiveSpeechAssistMode,
  LiveSpeechSlide,
  LiveUtterance,
  RecentLiveSessionItem,
} from '../types/liveSession';
import {
  buildAsrConfigFromPlatform,
  buildLlmConfigForFeature,
  createDefaultAiPlatformConfig,
  fetchBackendAiProvidersStatus,
  getCachedAiPlatformConfig,
  LlmFeatureProvider,
} from '../engine/aiPlatformConfig';
import {
  AudioInputDeviceOption,
  listAudioInputDevices,
  probeAudioInputDevice,
  startLiveAudioCapture,
} from '../engine/liveAudioCapture';
import {
  buildDefaultTrackMappings,
  DetectedHardwareProfile,
  identifyAudioHardware,
  resolveTrackDisplaySpeakerName,
  syncTrackMappingsToSpeakerCount,
  TrackSpeakerMapping,
} from '../engine/audioHardwareProfiles';
import { getLiveScenarioCapabilities } from '../engine/liveScenarioCapabilities';
import { loadPlanningStudioState } from '../engine/planningStore';
import { EpisodePlan, PlanningStudioState } from '../types/planningAndPublish';
import { CustomSelect } from './PlanningCustomControls';
import { buildLiveSessionMarkdown, formatLiveMmSs } from '../engine/liveMinutesExporter';
import {
  addAndAssignLivePartialSpeaker,
  addAndAssignLiveSpeaker,
  addLiveSpeaker,
  addManualCutSuggestion,
  adjustLiveRetakeScope,
  applyInferredSpeakerName,
  applySplitSpeakerSuggestion,
  assignLivePartialSpeaker,
  assignLiveSpeaker,
  batchAddAndAssignLiveSpeaker,
  batchAssignLiveSpeaker,
  batchSetLiveFillerSuggestionsStatus,
  computeUtteranceUploadStates,
  dismissInferredSpeakerName,
  dismissLiveEngineNotice,
  dismissRecoverableCrashSession,
  dismissSplitSpeakerSuggestion,
  enrollLiveSpeakerVoiceprint,
  expandLiveGoldenQuote,
  findSpeakerReassignSuggestions,
  findSuspectedDuplicateSpeakers,
  forceFinishStopLiveSession,
  getActiveLivePartials,
  getLivePartialKey,
  getRecoverableCrashSession,
  isLiveSpeakerNamed,
  loadRecentLiveSessions,
  markLiveGoldenQuote,
  mergeLiveSpeakers,
  openLiveSessionFromJsonText,
  openLiveSessionFromPath,
  recoverCrashSession,
  RecoverableLiveSession,
  sendDiaryChatMessage,
  sendDiscussionAiMessage,
  setLiveMaxSpeakers,
  overrideLiveOutline,
  pauseLiveSession,
  removeLiveGoldenQuote,
  removeLiveSpeaker,
  removeRecentLiveSession,
  renameLiveSpeaker,
  requestLiveAiLogicMap,
  requestLiveInsight,
  requestLiveSpeakerContentAnalysis,
  resetLiveSession,
  resumeLiveSession,
  revertLiveUtteranceCorrection,
  saveLiveReportAndMinutes,
  setLiveEditSuggestionStatus,
  setLivePinnedSpeaker,
  setLiveQuestionStatus,
  setLiveSpeakerAnalysisMode,
  startLiveSession,
  stopLiveSession,
  switchLiveAsrEngine,
  updateLiveEditConfig,
  updateLiveLlmService,
  updateLiveSpeaker,
  updateLiveGoldenQuote,
  updateLiveTrackMappings,
  useLiveChannelLevels,
  useLiveMicLevel,
  useLiveSession,
  useLiveTrackStatus,
} from '../engine/liveSessionStore';
import { loadCachedXfyunVoiceprints } from '../engine/xfyunVoiceprintLibrary';
import {
  buildUtteranceRenderSegments,
  DEFAULT_RETAKE_KEYWORDS,
  isLiveEditAssistSupported,
  summarizeLiveEditStats,
} from '../engine/liveEditAssistant';
import {
  checkSidecarCapabilities,
  decodeSubtitleBytes,
  getDependenciesStatus,
  isTauriRuntime,
  openSpeechMaterialFileNative,
  saveTextOrJsonFile,
} from '../engine/tauriBridge';
import {
  formatSpeechSlidesToEditableText,
  parsePptxBytesToSlides,
  parseSpeechOutlineToSlides,
} from '../engine/speechSlidesParser';
import { LiveAnalyticsCenterPane } from './LiveAnalyticsCenterPane';
import {
  computeLiveSpeechAnalytics,
  inferDynamicCurrentTopic,
  resolveEvidenceSpeakerId,
} from '../engine/liveSpeechAnalytics';
import {
  aggregateLiveUtterances,
  AggregatedUtteranceBlock,
  buildSingleUtteranceBlock,
  separatorBetweenUtterances,
} from '../engine/liveTranscriptAggregator';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  canUseModuleFeature,
} from '../engine/billingClient';
import { buildTrackInputsFromLiveSession } from '../engine/liveToProjectBuilder';
import {
  PostRecordingTarget,
  RecordingCompleteModal,
  shouldShowPostRecordingPrompt,
} from './RecordingCompleteModal';

const PREP_STORAGE_KEY = 'tapwave_live_prep_v1';

function rmsToMeterPercent(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0.0002) return 0;
  const db = 20 * Math.log10(rms);
  const norm = (db + 54) / 51;
  return Math.min(100, Math.max(4, Math.round(norm * 100)));
}

interface RecordingWorkspaceProps {
  state: PodcastProjectState;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  initialScenarioRequest?: {
    scenario: 'dialogue' | 'chat' | 'listen' | 'diary';
    seq: number;
  } | null;
  onOpenAiPlatform: () => void;
  onOpenDepGuide: () => void;
  onNotify: (msg: string) => void;
  onImportLiveSessionToEditor?: (
    snap: LiveSessionSnapshot,
    targetLayout?: 'transcript' | 'multitrack'
  ) => Promise<void> | void;
  onOpenProjectFilePath?: (filePath: string) => Promise<void> | void;
  onRecentProjectsChanged?: () => void;
  onReturnToWelcome?: () => void;
}

interface StoredPrepForm {
  scenario: LiveScenario;
  title: string;
  topic: string;
  goals: string;
  counterpartName: string;
  counterpartBackground: string;
  referenceMaterials: string;
  chatParticipantMode: 'fixed' | 'open';
  chatParticipantNames: string[];
  chatOpenPresetCount: number;
  chatPinFirstSpeaker: boolean;
  selfName: string;
  speakerCount: number;
  hasHost: boolean;
  captureAudience: boolean;
  asrEngine: LiveAsrEngineMode;
  cloudRefineProvider: LiveCloudRefineProvider;
  audioFormat: LiveAudioFormat;
  enableStreamCorrection: boolean;
  enableRealtimeEditSuggestions: boolean;
  enableRetakeAutoCut: boolean;
  retakeKeywordsText: string;
  speakerAnalysisMode: LiveSpeakerAnalysisMode;
  outlineText: string;
  targetFieldsText: string;
  volcStreamResourceId: string;
  speechAssistMode: LiveSpeechAssistMode;
  speechMaterialText: string;
  speechSourceFileName: string;
  diarySummary: string;
  diaryTargetMinutes: number;
  linkedPlanId: string;
  linkedPlanTitle: string;
  linkedFolderDir: string;
  linkedFolderUseDirect: boolean;
  aiParticipantEnabled: boolean;
  aiParticipantRoleId: string;
  aiParticipantRoleName: string;
  aiParticipantPersona: string;
}

export const DEFAULT_PREP_FORM: StoredPrepForm = {
  scenario: 'dialogue',
  title: '',
  topic: '',
  goals: '',
  counterpartName: '',
  counterpartBackground: '',
  referenceMaterials: '',
  chatParticipantMode: 'open',
  chatParticipantNames: ['', ''],
  chatOpenPresetCount: 0,
  chatPinFirstSpeaker: false,
  selfName: '',
  speakerCount: 2,
  hasHost: true,
  captureAudience: true,
  asrEngine: 'hybrid',
  cloudRefineProvider: 'auto',
  audioFormat: 'm4a',
  enableStreamCorrection: true,
  enableRealtimeEditSuggestions: false,
  enableRetakeAutoCut: false,
  retakeKeywordsText: DEFAULT_RETAKE_KEYWORDS.slice(0, 8).join(', '),
  speakerAnalysisMode: 'hybrid',
  outlineText: '',
  targetFieldsText: '',
  volcStreamResourceId: '',
  speechAssistMode: 'both',
  speechMaterialText: '',
  speechSourceFileName: '',
  diarySummary: '',
  diaryTargetMinutes: 10,
  linkedPlanId: '',
  linkedPlanTitle: '',
  linkedFolderDir: '',
  linkedFolderUseDirect: false,
  aiParticipantEnabled: false,
  aiParticipantRoleId: 'brainstormer',
  aiParticipantRoleName: '头脑风暴伙伴',
  aiParticipantPersona: '围绕主题提供发散创意、补充反方视角并帮助沉淀关键结论',
};

/**
 * 清空录制准备表单中的单集内容字段（关联规划、标题、主题、嘉宾、背景、大纲、参考资料等），
 * 仅保留录音格式、识别引擎、关联保存目录等硬件/环境偏好。
 */
export function clearPodcastPrepContent(form: StoredPrepForm): StoredPrepForm {
  return {
    ...form,
    linkedPlanId: '',
    linkedPlanTitle: '',
    title: '',
    topic: '',
    goals: '',
    selfName: '',
    counterpartName: '',
    counterpartBackground: '',
    outlineText: '',
    referenceMaterials: '',
  };
}

export function loadStoredPrep(): StoredPrepForm {
  try {
    const raw = localStorage.getItem(PREP_STORAGE_KEY);
    if (!raw) return clearPodcastPrepContent(DEFAULT_PREP_FORM);
    const obj = JSON.parse(raw) as Partial<StoredPrepForm>;
    const scenario: LiveScenario =
      obj.scenario === 'dialogue' ||
      obj.scenario === 'listen' ||
      obj.scenario === 'chat' ||
      obj.scenario === 'diary'
        ? obj.scenario
        : 'dialogue';
    const rawCount = Math.max(1, Math.min(6, Number(obj.speakerCount) || 2));
    const rawChatNames = Array.isArray(obj.chatParticipantNames)
      ? obj.chatParticipantNames.map((n) => (typeof n === 'string' ? n : ''))
      : [];
    const rawOpenPresetCount = Math.max(
      0,
      Math.min(6, Number.isFinite(Number(obj.chatOpenPresetCount)) ? Number(obj.chatOpenPresetCount) : 0)
    );
    return clearPodcastPrepContent({
      ...DEFAULT_PREP_FORM,
      ...obj,
      scenario,
      chatParticipantMode: obj.chatParticipantMode === 'fixed' ? 'fixed' : 'open',
      chatParticipantNames: rawChatNames.length > 0 ? rawChatNames : ['', ''],
      chatOpenPresetCount: rawOpenPresetCount === 1 ? 2 : rawOpenPresetCount,
      chatPinFirstSpeaker: Boolean(obj.chatPinFirstSpeaker),
      referenceMaterials: typeof obj.referenceMaterials === 'string' ? obj.referenceMaterials : '',
      hasHost: typeof obj.hasHost === 'boolean' ? obj.hasHost : true,
      captureAudience: typeof obj.captureAudience === 'boolean' ? obj.captureAudience : true,
      asrEngine: obj.asrEngine === 'local' ? 'local' : 'hybrid',
      cloudRefineProvider:
        obj.cloudRefineProvider === 'xfyun' || obj.asrEngine === 'xfyun'
          ? 'xfyun'
          : obj.cloudRefineProvider === 'volcengine_doubao' || obj.asrEngine === 'volcengine'
            ? 'volcengine_doubao'
            : 'auto',
      audioFormat:
        obj.audioFormat === 'mp3' || obj.audioFormat === 'wav' ? obj.audioFormat : 'm4a',
      speakerAnalysisMode:
        obj.speakerAnalysisMode === 'voiceprint' || obj.speakerAnalysisMode === 'content'
          ? obj.speakerAnalysisMode
          : 'hybrid',
      speechAssistMode:
        obj.speechAssistMode === 'teleprompter' || obj.speechAssistMode === 'summary'
          ? obj.speechAssistMode
          : 'both',
      speechMaterialText: typeof obj.speechMaterialText === 'string' ? obj.speechMaterialText : '',
      speechSourceFileName:
        typeof obj.speechSourceFileName === 'string' ? obj.speechSourceFileName : '',
      diarySummary: typeof obj.diarySummary === 'string' ? obj.diarySummary : '',
      diaryTargetMinutes:
        typeof obj.diaryTargetMinutes === 'number' && obj.diaryTargetMinutes > 0
          ? obj.diaryTargetMinutes
          : 10,
      linkedFolderDir: typeof obj.linkedFolderDir === 'string' ? obj.linkedFolderDir : '',
      linkedFolderUseDirect: Boolean(obj.linkedFolderUseDirect),
      speakerCount: scenario === 'listen' || scenario === 'diary' ? 1 : Math.max(2, rawCount),
    });
  } catch {
    return clearPodcastPrepContent(DEFAULT_PREP_FORM);
  }
}

const FORM_INPUT_CLS =
  'w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-blue-500';
const FORM_SELECT_CLS =
  'w-full h-9 pl-2.5 pr-7 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-blue-500 appearance-none cursor-pointer disabled:opacity-45';

const SPEAKER_COLORS = [
  { badge: 'bg-blue-500/20 text-blue-300 border-blue-500/40', border: 'border-blue-500/30' },
  {
    badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    border: 'border-emerald-500/30',
  },
  { badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40', border: 'border-amber-500/30' },
  { badge: 'bg-purple-500/20 text-purple-300 border-purple-500/40', border: 'border-purple-500/30' },
];

function questionTypeMeta(
  t: LiveQuestionType,
  isListen = false
): { label: string; cls: string } {
  switch (t) {
    case 'deepen':
      return {
        label: isListen ? '原理深挖' : '深挖',
        cls: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
      };
    case 'pivot':
      return {
        label: isListen ? '应用拓展' : '转场',
        cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      };
    case 'handle_objection':
      return { label: '化解异议', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40' };
    case 'advance':
      return { label: '推进下一步', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' };
    default:
      return {
        label: isListen ? '延伸追问' : '追问',
        cls: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
      };
  }
}

function applyEpisodePlanToForm(
  prev: StoredPrepForm,
  plan: EpisodePlan,
  planningStudio: PlanningStudioState
): StoredPrepForm {
  const peopleMap = new Map(
    (planningStudio.people ?? []).map((p) => [p.id, p])
  );
  const hostNames = (plan.hostIds ?? [])
    .map((id) => peopleMap.get(id)?.name?.trim())
    .filter((n): n is string => Boolean(n));
  const guestProfiles = (plan.guestIds ?? [])
    .map((id) => peopleMap.get(id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  const guestNames = guestProfiles
    .map((g) => g.name?.trim())
    .filter((n): n is string => Boolean(n));

  const outlineLines = (plan.questions ?? [])
    .map((q) => q.question.trim())
    .filter(Boolean);
  if (plan.interviewMap?.tracks) {
    for (const tr of plan.interviewMap.tracks) {
      for (const nd of tr.nodes ?? []) {
        const label = (nd.keyQuestion || nd.title || '').trim();
        if (label && !outlineLines.includes(label)) {
          outlineLines.push(label);
        }
      }
    }
  }
  const matLines = (plan.materials ?? [])
    .map((m) => [m.title, m.summary, m.url].filter(Boolean).join(' · ').trim())
    .filter(Boolean);
  if (plan.guestNotes?.trim()) {
    matLines.push(`嘉宾备注：${plan.guestNotes.trim()}`);
  }
  const profileGuestBg = guestProfiles
    .map((g) =>
      `${g.name}${g.title ? `（${g.title}）` : ''}${
        g.bio || g.notableWorks ? `：${g.bio || g.notableWorks}` : ''
      }`
    )
    .filter(Boolean)
    .join('\n');
  const guestBg = [plan.guestBackground?.trim(), profileGuestBg.trim()]
    .filter(Boolean)
    .join('\n');

  return {
    ...prev,
    linkedPlanId: plan.id,
    linkedPlanTitle: plan.title,
    title: plan.selectedTopicTitle?.trim() || plan.title || '',
    topic: plan.selectedTopicTitle?.trim() || plan.initialIdea?.trim() || '',
    goals: plan.targetAudience?.trim()
      ? `面向听众：${plan.targetAudience.trim()}`
      : '',
    selfName: hostNames[0] || '',
    counterpartName: guestNames.join(', '),
    counterpartBackground: guestBg,
    outlineText: outlineLines.join('\n'),
    referenceMaterials: matLines.join('\n'),
  };
}

export const RecordingWorkspace: React.FC<RecordingWorkspaceProps> = ({
  state,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  initialScenarioRequest,
  onOpenAiPlatform,
  onOpenDepGuide,
  onNotify,
  onImportLiveSessionToEditor,
  onOpenProjectFilePath,
  onRecentProjectsChanged,
  onReturnToWelcome,
}) => {
  const snap = useLiveSession();
  const micLevel = useLiveMicLevel();
  const liveChannelLevels = useLiveChannelLevels();
  const liveTrackStatus = useLiveTrackStatus();

  const canUseMultiScenario = canUseModuleFeature(entitlements, 'multi_scenario_record');

  const [form, setForm] = useState<StoredPrepForm>(() => {
    const base = loadStoredPrep();
    const rawTarget = initialScenarioRequest ? initialScenarioRequest.scenario : base.scenario;
    const target = canUseMultiScenario ? rawTarget : 'dialogue';
    return {
      ...base,
      scenario: target,
      speakerCount: target === 'listen' || target === 'diary' ? 1 : Math.max(2, base.speakerCount <= 1 ? 2 : base.speakerCount),
    };
  });
  const [prepStep, setPrepStep] = useState<'pick_type' | 'configure'>(() =>
    initialScenarioRequest ? 'configure' : 'pick_type'
  );
  const lastScenarioSeqRef = useRef<number | null>(initialScenarioRequest?.seq ?? null);

  useEffect(() => {
    if (snap.phase === 'idle' && !canUseMultiScenario && form.scenario !== 'dialogue') {
      setForm((f) => ({
        ...f,
        scenario: 'dialogue',
        speakerCount: Math.max(2, f.speakerCount <= 1 ? 2 : f.speakerCount),
      }));
    }
  }, [canUseMultiScenario, form.scenario, snap.phase]);

  useEffect(() => {
    if (!initialScenarioRequest) return;
    if (lastScenarioSeqRef.current === initialScenarioRequest.seq) return;
    lastScenarioSeqRef.current = initialScenarioRequest.seq;
    if (snap.phase === 'idle') {
      const target = canUseMultiScenario ? initialScenarioRequest.scenario : 'dialogue';
      setForm((f) => {
        const nextBase = target === 'dialogue' ? clearPodcastPrepContent(f) : f;
        return {
          ...nextBase,
          scenario: target,
          speakerCount:
            target === 'listen' ? 1 : Math.max(2, nextBase.speakerCount <= 1 ? 2 : nextBase.speakerCount),
        };
      });
      if (target === 'dialogue') {
        setTrackMappings((prev) => prev.map((m) => ({ ...m, speakerName: '' })));
      }
      setPrepStep('configure');
    }
  }, [initialScenarioRequest, snap.phase]);

  const syncedPlanIdRef = useRef<string | null>(null);
  useEffect(() => {
    const targetPlanId = state.linkedPlanId?.trim();
    if (!targetPlanId || snap.phase !== 'idle') return;
    if (syncedPlanIdRef.current === targetPlanId) {
      return;
    }
    const studio = loadPlanningStudioState();
    const matchedPlan = (studio.plans ?? []).find((p) => p.id === targetPlanId);
    if (!matchedPlan) return;
    syncedPlanIdRef.current = targetPlanId;
    setForm((f) => ({
      ...applyEpisodePlanToForm(f, matchedPlan, studio),
      scenario: 'dialogue',
      speakerCount: Math.max(2, f.speakerCount <= 1 ? 2 : f.speakerCount),
    }));
    setPrepStep('configure');
  }, [state.linkedPlanId, snap.phase]);
  const [importingSpeechFile, setImportingSpeechFile] = useState(false);
  const speechFileInputRef = useRef<HTMLInputElement | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showEditMarks, setShowEditMarks] = useState(true);
  const [auditionTrackPath, setAuditionTrackPath] = useState<string | null>(null);
  const [importingTarget, setImportingTarget] = useState<PostRecordingTarget | null>(null);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const prevPhaseRef = useRef<LiveSessionPhase>(snap.phase);
  const promptedSessionIdRef = useRef<string | null>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [stoppingElapsedSec, setStoppingElapsedSec] = useState(0);
  const [devices, setDevices] = useState<AudioInputDeviceOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [probedChannelCount, setProbedChannelCount] = useState<number>(0);
  const [enableTrackRoleSplit, setEnableTrackRoleSplit] = useState<boolean>(true);
  const [trackMappings, setTrackMappings] = useState<TrackSpeakerMapping[]>([]);
  const [testChannelLevels, setTestChannelLevels] = useState<number[]>([]);
  const [testPeakLevels, setTestPeakLevels] = useState<number[]>([]);
  const [editingLiveTrackCh, setEditingLiveTrackCh] = useState<number | null>(null);
  const [testingMic, setTestingMic] = useState(false);
  const [testLevel, setTestLevel] = useState(0);
  const [testSilenceWarning, setTestSilenceWarning] = useState(false);
  const testHandleRef = useRef<{ stop: () => Promise<void> } | null>(null);
  const testHasSignalRef = useRef(false);
  const maxDurationStoppedSessionRef = useRef<string | null>(null);

  const [localModelsReady, setLocalModelsReady] = useState<boolean | null>(null);
  const [volcEnvConfigured, setVolcEnvConfigured] = useState(false);
  const [volcBackendConfigured, setVolcBackendConfigured] = useState<boolean | null>(null);

  // Recent live sessions & reopen state
  const [recentSessions, setRecentSessions] = useState<RecentLiveSessionItem[]>(() =>
    loadRecentLiveSessions()
  );
  const [recoverableCrash, setRecoverableCrash] = useState<RecoverableLiveSession | null>(() =>
    getRecoverableCrashSession()
  );
  const [recoveringCrash, setRecoveringCrash] = useState(false);
  const reportFileInputRef = useRef<HTMLInputElement | null>(null);

  // Speaker profile switching & merge state
  const [selectedProfileSpeakerId, setSelectedProfileSpeakerId] = useState<string | null>(null);
  const [showManualMerge, setShowManualMerge] = useState(false);
  const [manualMergeSourceId, setManualMergeSourceId] = useState<string>('');
  const [manualMergeTargetId, setManualMergeTargetId] = useState<string>('');
  const [swappedDupPairs, setSwappedDupPairs] = useState<Record<string, boolean>>({});
  const [showAddSpeaker, setShowAddSpeaker] = useState(false);
  const [addSpeakerName, setAddSpeakerName] = useState('');
  const [addSpeakerRole, setAddSpeakerRole] = useState<LiveSpeakerRole>('counterpart');
  const [editingProfileSpeakerId, setEditingProfileSpeakerId] = useState<string | null>(null);
  const [editSpeakerName, setEditSpeakerName] = useState('');
  const [editSpeakerRole, setEditSpeakerRole] = useState<LiveSpeakerRole>('counterpart');
  const [deletingProfileSpeakerId, setDeletingProfileSpeakerId] = useState<string | null>(null);
  const [deleteReassignTargetId, setDeleteReassignTargetId] = useState<string>('');

  // Audio playback state (for stopped / review mode)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [audioCurrentMs, setAudioCurrentMs] = useState(0);
  const [audioDurationMs, setAudioDurationMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);

  const [enrollingLiveVpSpeakerId, setEnrollingLiveVpSpeakerId] = useState<string | null>(null);
  const [showLiveAiMenu, setShowLiveAiMenu] = useState(false);
  const [liveAiVersion, setLiveAiVersion] = useState(0);
  const liveAiMenuRef = useRef<HTMLDivElement | null>(null);
  const [showLiveAsrMenu, setShowLiveAsrMenu] = useState(false);
  const liveAsrMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showLiveAiMenu && !showLiveAsrMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (liveAiMenuRef.current && !liveAiMenuRef.current.contains(e.target as Node)) {
        setShowLiveAiMenu(false);
      }
      if (liveAsrMenuRef.current && !liveAsrMenuRef.current.contains(e.target as Node)) {
        setShowLiveAsrMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [showLiveAiMenu, showLiveAsrMenu]);

  useEffect(() => {
    const onVpEnrolled = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          ok?: boolean;
          speakerId?: string;
          profile?: { speakerName?: string };
          error?: string;
        }>
      ).detail;
      setEnrollingLiveVpSpeakerId(null);
      if (detail?.ok && detail.profile?.speakerName) {
        onNotify(`✅ 已保存「${detail.profile.speakerName}」的讯飞声纹特征，后续将自动复用`);
      } else if (detail && !detail.ok) {
        onNotify(detail.error || '保存讯飞声纹特征失败');
      }
    };
    window.addEventListener('voxtrim:voiceprint-enrolled', onVpEnrolled);
    return () => window.removeEventListener('voxtrim:voiceprint-enrolled', onVpEnrolled);
  }, [onNotify]);

  useEffect(() => {
    if (snap.phase === 'idle' || snap.phase === 'stopped') {
      setRecentSessions(loadRecentLiveSessions());
    }
    if (snap.phase === 'idle') {
      setRecoverableCrash(getRecoverableCrashSession());
    } else {
      setRecoverableCrash(null);
    }
    if (snap.phase !== 'stopped') {
      setIsPlayingAudio(false);
      setAudioCurrentMs(0);
    }
  }, [snap.phase, snap.reportPath]);

  useEffect(() => {
    if (
      (snap.phase === 'recording' || snap.phase === 'paused') &&
      entitlements.maxRecordingDurationMin > 0 &&
      snap.elapsedMs >= entitlements.maxRecordingDurationMin * 60_000 &&
      maxDurationStoppedSessionRef.current !== snap.sessionId
    ) {
      maxDurationStoppedSessionRef.current = snap.sessionId;
      const msg = `Free 免费版单次最长录制 ${entitlements.maxRecordingDurationMin} 分钟，已自动保存当前录制，升级 Pro 创作版可解锁不限时长录制`;
      onNotify(`⏱️ ${msg}`);
      void stopLiveSession().finally(() => {
        onRequestUpgrade?.(msg, 'plans');
      });
    }
  }, [
    snap.phase,
    snap.elapsedMs,
    snap.sessionId,
    entitlements.maxRecordingDurationMin,
    onNotify,
    onRequestUpgrade,
  ]);

  useEffect(() => {
    if (
      onImportLiveSessionToEditor &&
      shouldShowPostRecordingPrompt(prevPhaseRef.current, snap, promptedSessionIdRef.current)
    ) {
      promptedSessionIdRef.current = snap.sessionId;
      setShowCompleteModal(true);
    } else if (snap.phase !== 'stopped') {
      setShowCompleteModal(false);
    }
    prevPhaseRef.current = snap.phase;
  }, [
    snap.phase,
    snap.sessionId,
    snap.wavPath,
    snap.trackFiles,
    snap.trackWavPaths,
    onImportLiveSessionToEditor,
  ]);

  const handleImportToWorkspace = (target: PostRecordingTarget) => {
    if (!onImportLiveSessionToEditor || importingTarget !== null) return;
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    setImportingTarget(target);
    void Promise.resolve(onImportLiveSessionToEditor(snap, target)).finally(() => {
      setImportingTarget(null);
      setShowCompleteModal(false);
    });
  };

  useEffect(() => {
    if (snap.phase !== 'stopping') {
      setStoppingElapsedSec(0);
      return;
    }
    setStoppingElapsedSec(0);
    const t = window.setInterval(() => {
      setStoppingElapsedSec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(t);
  }, [snap.phase]);

  useEffect(() => {
    if (snap.speakers.length === 0) {
      setSelectedProfileSpeakerId(null);
      return;
    }
    const stillExists =
      selectedProfileSpeakerId &&
      snap.speakers.some((s) => s.id === selectedProfileSpeakerId);
    if (!stillExists) {
      const def =
        snap.speakers.find((s) => s.role === 'counterpart') ?? snap.speakers[0];
      setSelectedProfileSpeakerId(def.id);
    }
  }, [snap.speakers, selectedProfileSpeakerId]);

  // Transcript scroll & speaker popover state
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [highlightedUttId, setHighlightedUttId] = useState<string | null>(null);
  const [editingUttId, setEditingUttId] = useState<string | null>(null);
  const [applyToLabel, setApplyToLabel] = useState(true);
  const [renamingSpeakerId, setRenamingSpeakerId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [speakerSuggestion, setSpeakerSuggestion] = useState<{
    targetSpeakerId: string;
    targetSpeakerName: string;
    sourceUtteranceId: string;
    candidates: LiveSpeakerSuggestionCandidate[];
    selectedIds: string[];
  } | null>(null);

  const triggerSpeakerSuggestion = (
    utteranceId: string,
    targetSpeakerId: string,
    targetSpeakerName: string
  ) => {
    const candidates = findSpeakerReassignSuggestions(
      snap.utterances,
      utteranceId,
      targetSpeakerId,
      snap.speakers
    );
    if (candidates.length > 0) {
      setSpeakerSuggestion({
        targetSpeakerId,
        targetSpeakerName,
        sourceUtteranceId: utteranceId,
        candidates,
        selectedIds: candidates.map((c) => c.utteranceId),
      });
    } else {
      setSpeakerSuggestion(null);
    }
  };
  const [showAdoptedDrawer, setShowAdoptedDrawer] = useState(false);
  const [showHistoryQuestionsDrawer, setShowHistoryQuestionsDrawer] = useState(true);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [aggregateTranscript, setAggregateTranscript] = useState(true);

  useEffect(() => {
    setSelectedTopicId(null);
    setAuditionTrackPath(null);
  }, [snap.sessionId]);

  const isPodcastSession = isLiveEditAssistSupported(snap.scenario);
  const quickPresetNames = useMemo(() => {
    const raw = snap.prep?.presetSpeakerNames ?? [];
    return Array.from(new Set(raw.map((n) => n.trim()).filter(Boolean)));
  }, [snap.prep?.presetSpeakerNames]);
  const unusedPresetNames = useMemo(() => {
    const existingNames = new Set(snap.speakers.map((s) => s.name.trim()));
    return quickPresetNames.filter((n) => !existingNames.has(n));
  }, [quickPresetNames, snap.speakers]);

  const handleQuickMarkGoldenQuote = (utteranceId?: string) => {
    if (!isPodcastSession) return;
    const res = markLiveGoldenQuote({ utteranceId });
    if (res.action === 'removed') {
      onNotify('已取消该句金句标注');
    } else if (res.action === 'pending') {
      onNotify('⭐ 已打点，待当前句子说完自动锁定金句');
    } else if (res.quote) {
      const preview = res.quote.text.slice(0, 20);
      onNotify(
        `⭐ 已标注金句 [${formatLiveMmSs(res.quote.startMs)}] ${res.quote.speakerName}：${preview}${
          res.quote.text.length > 20 ? '…' : ''
        }`
      );
    }
  };

  useEffect(() => {
    if (!isPodcastSession) return;
    if (snap.phase !== 'recording' && snap.phase !== 'paused') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      const isHotkey =
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'g') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'm');
      if (!isHotkey) return;
      e.preventDefault();
      handleQuickMarkGoldenQuote();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snap.phase, isPodcastSession]);
  const { openContextMenuFromEvent } = useContextMenu();

  const openSpeakerCtxMenu = (
    e: React.MouseEvent,
    target:
      | { kind: 'utterance'; utteranceId: string }
      | { kind: 'partial'; startMs: number; partialKey?: string }
  ) => {
    const activePartialsNow =
      snap.partials && snap.partials.length > 0
        ? snap.partials
        : snap.partial
          ? [snap.partial]
          : [];
    const targetUtt =
      target.kind === 'utterance'
        ? snap.utterances.find((x) => x.id === target.utteranceId)
        : undefined;
    if (target.kind === 'utterance' && !targetUtt) return;

    const targetPartial =
      target.kind === 'partial'
        ? ((target.partialKey
            ? activePartialsNow.find(
                (p) => getLivePartialKey(p, snap.captureMode) === target.partialKey
              )
            : undefined) ?? snap.partial)
        : undefined;

    const displayStartMs =
      target.kind === 'utterance'
        ? targetUtt!.startMs
        : (targetPartial?.startMs ?? target.startMs);
    const bodyText =
      target.kind === 'utterance' ? targetUtt!.text : (targetPartial?.text ?? '');
    const spkId =
      target.kind === 'utterance' ? targetUtt!.speakerId : (targetPartial?.speakerId ?? '');
    const spkName = speakerMap.get(spkId)?.speaker.name ?? '发言人';

    const items: ContextMenuItem[] = [
      {
        type: 'header',
        id: 'hdr-live-speaker',
        label: target.kind === 'utterance' ? '发言记录 · 切换发言人' : '实时听写 · 切换发言人',
        meta: formatLiveMmSs(displayStartMs),
      },
      {
        type: 'custom',
        id: 'live-speaker-picker',
        render: ({ close }) => (
          <LiveSpeakerContextSection
            target={target}
            unusedPresetNames={unusedPresetNames}
            selfNameInput={form.selfName}
            allowAddSpeakerInLive={scenarioCaps.allowAddSpeakerInLive}
            initialApplyToLabel={applyToLabel}
            onChangeApplyToLabel={setApplyToLabel}
            onTriggerSpeakerSuggestion={triggerSpeakerSuggestion}
            onNotify={onNotify}
            onClose={close}
          />
        ),
      },
    ];

    if (bodyText.trim()) {
      items.push(
        { type: 'separator', id: 'sep-live-copy' },
        {
          type: 'action',
          id: 'live-copy-text',
          label: '复制本句内容',
          icon: ClipboardCopy,
          onSelect: () => {
            void copyTextToClipboard(bodyText).then((ok) => {
              if (ok) onNotify('已复制本句内容');
            });
          },
        },
        {
          type: 'action',
          id: 'live-copy-ts-text',
          label: '复制带时间码文本',
          icon: FileText,
          onSelect: () => {
            const line = `[${formatLiveMmSs(displayStartMs)}] ${spkName}：${bodyText}`;
            void copyTextToClipboard(line).then((ok) => {
              if (ok) onNotify('已复制带时间码文本');
            });
          },
        }
      );
    }

    if (isPodcastSession && target.kind === 'utterance' && targetUtt) {
      items.push(
        { type: 'separator', id: 'sep-live-golden' },
        {
          type: 'action',
          id: 'live-mark-golden',
          label: '标记本句为高光金句',
          icon: Star,
          tone: 'amber',
          onSelect: () => handleQuickMarkGoldenQuote(targetUtt.id),
        }
      );
    }

    openContextMenuFromEvent(e, items, { widthClass: 'w-64' });
  };

  useEffect(() => {
    try {
      localStorage.setItem(PREP_STORAGE_KEY, JSON.stringify(clearPodcastPrepContent(form)));
    } catch {
      // ignore storage errors
    }
  }, [form]);

  useEffect(() => {
    let active = true;
    const refreshDevices = () => {
      void listAudioInputDevices()
        .then((list) => {
          if (!active) return;
          setDevices(list);
          setSelectedDeviceId((prev) => {
            if (prev && list.some((d) => d.deviceId === prev)) return prev;
            return list[0]?.deviceId ?? '';
          });
        })
        .catch(() => {
          // ignore
        });
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);

    void fetchBackendAiProvidersStatus()
      .then((list) => {
        if (!active) return;
        if (!list) {
          setVolcBackendConfigured(false);
          return;
        }
        const volc = list.find((item) => item.provider === 'volcengine_doubao');
        setVolcBackendConfigured(Boolean(volc && volc.enabled && volc.configured));
      })
      .catch(() => {
        if (active) setVolcBackendConfigured(false);
      });

    if (isTauriRuntime()) {
      void getDependenciesStatus()
        .then((st) => {
          if (active && st) setLocalModelsReady(Boolean(st.modelsReady));
        })
        .catch(() => {});
    } else {
      void checkSidecarCapabilities()
        .then((cap) => {
          if (!active || !cap) return;
          const eng = cap.engines ?? {};
          const ready = Boolean(cap.asrReady && eng.silero_vad);
          setLocalModelsReady(ready);
          if (cap.volcEnvConfigured) setVolcEnvConfigured(true);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
      if (testHandleRef.current) {
        void testHandleRef.current.stop();
        testHandleRef.current = null;
      }
    };
  }, []);

  const selectedDeviceOption = useMemo(
    () => devices.find((d) => d.deviceId === selectedDeviceId) ?? devices[0] ?? null,
    [devices, selectedDeviceId]
  );

  // 切换音频设备时探测真实硬件声道数
  useEffect(() => {
    let active = true;
    if (selectedDeviceOption?.channelCount && selectedDeviceOption.channelCount > 0) {
      setProbedChannelCount(selectedDeviceOption.channelCount);
      return;
    }
    if (!selectedDeviceId && devices.length === 0) {
      setProbedChannelCount(1);
      return;
    }
    void probeAudioInputDevice(selectedDeviceId || undefined)
      .then((cap) => {
        if (!active) return;
        setProbedChannelCount(cap.channelCount);
      })
      .catch(() => {
        if (active) setProbedChannelCount(0);
      });
    return () => {
      active = false;
    };
  }, [selectedDeviceId, devices.length, selectedDeviceOption?.channelCount]);

  const hardwareProfile: DetectedHardwareProfile = useMemo(
    () => identifyAudioHardware(selectedDeviceOption?.label ?? '', probedChannelCount),
    [selectedDeviceOption?.label, probedChannelCount]
  );

  // 当识别到的硬件档案或声道数变化时，刷新音轨角色映射（播客模式下按所选人数同步启用音轨数）
  useEffect(() => {
    if (!hardwareProfile.supportsMultitrack) {
      setTrackMappings([]);
      return;
    }
    const base = buildDefaultTrackMappings(hardwareProfile, []);
    const next =
      form.scenario === 'dialogue'
        ? syncTrackMappingsToSpeakerCount(base, form.speakerCount, { hasHost: form.hasHost })
        : base;
    setTrackMappings(next);
    setEnableTrackRoleSplit(true);
    setTestPeakLevels([]);
  }, [
    hardwareProfile.kind,
    hardwareProfile.detectedChannels,
    hardwareProfile.supportsMultitrack,
  ]);

  // 切换到播客模式时，将当前多轨启用数量对齐到所选人数
  useEffect(() => {
    if (form.scenario !== 'dialogue' || !hardwareProfile.supportsMultitrack) return;
    setTrackMappings((prev) =>
      prev.length > 0
        ? syncTrackMappingsToSpeakerCount(prev, form.speakerCount, { hasHost: form.hasHost })
        : prev
    );
  }, [form.scenario]);

  const applyDialogueTrackMappingsUpdate = (
    updater: (prev: TrackSpeakerMapping[]) => TrackSpeakerMapping[]
  ) => {
    setTrackMappings((prev) => {
      const next = updater(prev);
      if (form.scenario === 'dialogue' && enableTrackRoleSplit) {
        const enabledCount = next.filter((m) => m.enabled).length;
        if (enabledCount >= 2 && enabledCount <= 6) {
          setForm((f) => (f.speakerCount === enabledCount ? f : { ...f, speakerCount: enabledCount }));
        }
      }
      return next;
    });
  };

  const handleDialogueSpeakerCountChange = (nextCount: number) => {
    setForm((f) => ({ ...f, speakerCount: nextCount }));
    if (form.scenario !== 'dialogue') return;
    if (hardwareProfile.supportsMultitrack && enableTrackRoleSplit && trackMappings.length > 0) {
      setTrackMappings((prev) =>
        syncTrackMappingsToSpeakerCount(prev, nextCount, { hasHost: form.hasHost })
      );
    }
  };

  const handleDialogueHasHostChange = (nextHasHost: boolean) => {
    setForm((f) => ({ ...f, hasHost: nextHasHost }));
    if (
      form.scenario === 'dialogue' &&
      hardwareProfile.supportsMultitrack &&
      enableTrackRoleSplit &&
      trackMappings.length > 0
    ) {
      setTrackMappings((prev) => {
        let enabledRank = 0;
        return prev.map((m) => {
          if (!m.enabled) return m;
          const rank = enabledRank;
          enabledRank += 1;
          return {
            ...m,
            role: nextHasHost && rank === 0 ? 'self' : 'counterpart',
          };
        });
      });
    }
  };

  const activePartials = useMemo(
    () => getActiveLivePartials(snap).filter((p) => p.text.trim().length > 0),
    [snap.partials, snap.partial]
  );
  const partialsScrollSig = activePartials.map((p) => `${p.key ?? ''}:${p.text}`).join('|');

  // Auto-scroll transcript when new utterances or partial arrive
  useEffect(() => {
    if (!autoScroll) return;
    const el = transcriptScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [snap.utterances.length, partialsScrollSig, autoScroll]);

  const effectiveConfigs = useMemo(() => {
    const platformCfg = getCachedAiPlatformConfig();
    const asr = platformCfg
      ? buildAsrConfigFromPlatform(platformCfg, state.asrConfig)
      : state.asrConfig;
    const llm = platformCfg
      ? buildLlmConfigForFeature(platformCfg, 'transcript_analysis', state.llmConfig)
      : state.llmConfig;
    return { asr, llm };
  }, [state.asrConfig, state.llmConfig]);

  const hasLocalVolcCreds = useMemo(() => {
    const a = effectiveConfigs.asr;
    return Boolean(
      a.volcApiKey?.trim() ||
        (a.volcAppId?.trim() && a.volcAccessToken?.trim()) ||
        (a.volcAccessKeyId?.trim() && a.volcSecretAccessKey?.trim()) ||
        volcEnvConfigured
    );
  }, [effectiveConfigs.asr, volcEnvConfigured]);

  const hasVolcCreds = hasLocalVolcCreds || volcBackendConfigured === true;

  const hasLlmCreds = useMemo(() => {
    const l = effectiveConfigs.llm as { provider?: string; forceLocalOnly?: boolean };
    return Boolean(!l.forceLocalOnly && l.provider !== 'local_only');
  }, [effectiveConfigs.llm]);

  const canStart = useMemo(() => {
    if (form.asrEngine === 'hybrid') return localModelsReady !== false || hasVolcCreds;
    if (form.asrEngine === 'volcengine') return hasVolcCreds;
    if (form.asrEngine === 'xfyun') return true;
    if (form.asrEngine === 'local') return localModelsReady !== false;
    return hasVolcCreds || localModelsReady !== false;
  }, [form.asrEngine, hasVolcCreds, localModelsReady]);

  const handleToggleTestMic = async () => {
    if (testingMic && testHandleRef.current) {
      await testHandleRef.current.stop();
      testHandleRef.current = null;
      setTestingMic(false);
      setTestLevel(0);
      setTestChannelLevels([]);
      setTestSilenceWarning(false);
      return;
    }
    try {
      setTestPeakLevels([]);
      setTestSilenceWarning(false);
      testHasSignalRef.current = false;
      const useMultitrack = hardwareProfile.supportsMultitrack;
      const handle = await startLiveAudioCapture({
        deviceId: selectedDeviceId || undefined,
        captureMode: useMultitrack ? 'multitrack' : 'mono',
        preferNative: true,
        onLevel: (rms) => {
          setTestLevel(rms);
          if (rms > 0.0002) {
            testHasSignalRef.current = true;
            setTestSilenceWarning(false);
          }
        },
        onChannelLevels: (levels) => {
          setTestChannelLevels(levels);
          setTestPeakLevels((prev) =>
            levels.map((v, i) => Math.max(prev[i] ?? 0, v))
          );
          if (levels.some((v) => v > 0.0002)) {
            testHasSignalRef.current = true;
            setTestSilenceWarning(false);
          }
        },
        onDeviceInfo: (info) => {
          if (info.channelCount > 0 && info.channelCount !== probedChannelCount) {
            setProbedChannelCount(info.channelCount);
          }
        },
      });
      testHandleRef.current = handle;
      setTestingMic(true);
      setTimeout(() => {
        if (testHandleRef.current === handle && !testHasSignalRef.current) {
          setTestSilenceWarning(true);
        }
      }, 2200);
    } catch (err) {
      setTestingMic(false);
      setTestLevel(0);
      setTestChannelLevels([]);
      setTestSilenceWarning(false);
      onNotify(`麦克风测试失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const promptStudioScenarioUpgrade = (scenario: 'chat' | 'listen' | 'diary') => {
    const label =
      scenario === 'listen'
        ? '演讲模式 (PPT 提词与导图)'
        : scenario === 'diary'
          ? '声音日记 (今日概要与 AI 搭档)'
          : '讨论模式 (信息收集与 AI 参会)';
    const msg = `「${label}」为 Dev 会员专属功能`;
    onNotify(`🔒 ${msg}`);
    onRequestUpgrade?.(msg, 'plans');
  };

  const handleStartRecording = async () => {
    if (
      (form.scenario === 'chat' || form.scenario === 'listen' || form.scenario === 'diary') &&
      !canUseMultiScenario
    ) {
      promptStudioScenarioUpgrade(form.scenario);
      return;
    }

    if (testingMic && testHandleRef.current) {
      await testHandleRef.current.stop();
      testHandleRef.current = null;
      setTestingMic(false);
    }

    const counterpartDefault =
      form.scenario === 'listen' ? '主讲人' : form.scenario === 'chat' ? '参与者' : '嘉宾';
    const selfDefault = form.scenario === 'dialogue' ? '主持人' : '我';
    const selfName = form.selfName.trim() || selfDefault;
    const parsedCounterparts = form.counterpartName
      .split(/[,，、/]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const primaryCounterpartName = parsedCounterparts[0] || counterpartDefault;

    let speakers: LiveSpeaker[] = [];
    let effectiveSpeakerCount = form.speakerCount;
    let firstSpeakerId = 'spk_self';

    const rawActiveTrackMappings =
      hardwareProfile.supportsMultitrack && enableTrackRoleSplit
        ? trackMappings.filter((m) => m.enabled)
        : [];

    if (
      entitlements.maxRecordingTracks > 0 &&
      rawActiveTrackMappings.length > entitlements.maxRecordingTracks
    ) {
      const msg = `Free 免费版单次最多录制 ${entitlements.maxRecordingTracks} 轨，当前勾选了 ${rawActiveTrackMappings.length} 轨，升级 Pro 创作版可解锁不限轨数专业硬件直录`;
      onNotify(`🔒 ${msg}`);
      onRequestUpgrade?.(msg, 'plans');
      return;
    }

    let guestAutoIdx = 0;
    const activeTrackMappings = rawActiveTrackMappings.map((m) => {
      const isGuest = !(m.role === 'self' && form.hasHost);
      const guestIdx = isGuest ? guestAutoIdx++ : 0;
      return {
        ...m,
        speakerName: resolveTrackDisplaySpeakerName(m, guestIdx, {
          hasHost: form.hasHost,
          selfName: form.selfName,
          counterpartNames: parsedCounterparts,
        }),
      };
    });

    if (activeTrackMappings.length > 0) {
      const seenSpk = new Set<string>();
      speakers = [];
      for (const m of activeTrackMappings) {
        if (seenSpk.has(m.speakerId)) continue;
        seenSpk.add(m.speakerId);
        speakers.push({
          id: m.speakerId,
          name: m.speakerName.trim() || m.channelLabel,
          role: m.role,
          speakerKind: m.role === 'self' ? 'host' : 'guest',
          trackChannelIndex: m.channelIndex,
          trackLabel: m.channelLabel,
        });
      }
      effectiveSpeakerCount = speakers.length;
      firstSpeakerId = speakers[0]?.id ?? 'spk_self';
    } else if (form.scenario === 'diary') {
      speakers = [
        {
          id: 'spk_self',
          name: selfName,
          role: 'self',
          speakerKind: 'host',
        },
      ];
      effectiveSpeakerCount = 1;
      firstSpeakerId = 'spk_self';
    } else if (form.scenario === 'listen') {
      // 演讲模式：1 位主讲人 + 可选分离现场提问/私下讨论槽位
      speakers = [
        {
          id: 'spk_other_1',
          name: primaryCounterpartName,
          role: 'counterpart',
          speakerKind: 'keynote',
        },
      ];
      if (form.captureAudience) {
        speakers.push({
          id: 'spk_audience',
          name: '提问/私下讨论',
          role: 'self',
          speakerKind: 'audience',
        });
      }
      effectiveSpeakerCount = speakers.length;
      firstSpeakerId = 'spk_other_1';
    } else if (form.scenario === 'dialogue') {
      // 对谈模式：固定人数，有或者没有主持人
      const fixedCount = Math.max(2, Math.min(6, form.speakerCount));
      effectiveSpeakerCount = fixedCount;
      if (form.hasHost) {
        speakers.push({
          id: 'spk_self',
          name: selfName,
          role: 'self',
          speakerKind: 'host',
        });
        for (let i = 1; i < fixedCount; i++) {
          const guestName =
            parsedCounterparts[i - 1] ||
            (fixedCount === 2 ? primaryCounterpartName : `${counterpartDefault}${i}`);
          speakers.push({
            id: `spk_other_${i}`,
            name: guestName,
            role: 'counterpart',
            speakerKind: 'guest',
          });
        }
        firstSpeakerId = 'spk_self';
      } else {
        for (let i = 1; i <= fixedCount; i++) {
          const guestName = parsedCounterparts[i - 1] || `${counterpartDefault}${i}`;
          speakers.push({
            id: `spk_other_${i}`,
            name: guestName,
            role: 'counterpart',
            speakerKind: 'guest',
          });
        }
        firstSpeakerId = 'spk_other_1';
      }
    } else {
      // 聊天模式：支持固定人数或不确定人数（自由闲聊）
      if (form.chatParticipantMode === 'fixed') {
        const fixedCount = Math.max(2, Math.min(6, form.speakerCount));
        effectiveSpeakerCount = fixedCount;
        const myChatName =
          form.chatParticipantNames[0]?.trim() || form.selfName.trim() || '我';
        speakers.push({
          id: 'spk_self',
          name: myChatName,
          role: 'self',
          speakerKind: 'guest',
        });
        for (let i = 1; i < fixedCount; i++) {
          const guestName =
            form.chatParticipantNames[i]?.trim() ||
            parsedCounterparts[i - 1] ||
            `参与者${i}`;
          speakers.push({
            id: `spk_other_${i}`,
            name: guestName,
            role: 'counterpart',
            speakerKind: 'guest',
          });
        }
        firstSpeakerId = 'spk_self';
      } else {
        effectiveSpeakerCount = 0;
        speakers = [
          {
            id: 'spk_1',
            name: '发言人 1',
            role: 'counterpart',
            speakerKind: 'guest',
          },
        ];
        firstSpeakerId = 'spk_1';
      }
    }

    const rawSpeechOutlineText = form.speechMaterialText.trim() || form.outlineText.trim();
    const speechSlides: LiveSpeechSlide[] | undefined =
      form.scenario === 'listen' && rawSpeechOutlineText
        ? parseSpeechOutlineToSlides(rawSpeechOutlineText)
        : undefined;

    const baseOutline = form.outlineText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: `ol_${idx + 1}`, text }));

    const outline =
      form.scenario === 'listen' && baseOutline.length === 0 && speechSlides && speechSlides.length > 0
        ? speechSlides.map((sl, idx) => ({ id: `ol_${idx + 1}`, text: sl.title }))
        : baseOutline;

    const targetFields =
      form.scenario === 'chat' || form.scenario === 'interview'
        ? form.targetFieldsText
            .split(/\r?\n|[,，、]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 12)
            .map((label, idx) => ({ id: `tf_${idx + 1}`, label }))
        : undefined;

    const counterpartNames = speakers
      .filter((s) => s.role === 'counterpart')
      .map((s) => s.name);

    const isChatScenario = form.scenario === 'chat';
    const isOpenChat = isChatScenario && form.chatParticipantMode === 'open';
    const isPodcastForm = isLiveEditAssistSupported(form.scenario);

    const presetSpeakerNames = isChatScenario
      ? (() => {
          const countLimit =
            form.chatParticipantMode === 'fixed'
              ? Math.max(2, Math.min(6, form.speakerCount))
              : Math.max(0, Math.min(6, form.chatOpenPresetCount));
          const rawList: string[] = [];
          for (let i = 0; i < countLimit; i += 1) {
            const v = form.chatParticipantNames[i]?.trim();
            if (v) rawList.push(v);
          }
          if (form.chatParticipantMode === 'fixed') {
            if (form.selfName.trim()) rawList.push(form.selfName.trim());
            parsedCounterparts.forEach((n) => rawList.push(n));
            speakers.forEach((s) => {
              if (s.name.trim()) rawList.push(s.name.trim());
            });
          }
          return Array.from(new Set(rawList.map((s) => s.trim()).filter(Boolean)));
        })()
      : undefined;

    const rawDiaryOutline =
      form.scenario === 'diary' && !form.outlineText.trim() && form.diarySummary.trim()
        ? form.diarySummary
            .split(/[\r\n。；;]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 2)
            .slice(0, 6)
            .map((text, idx) => ({ id: `diary_pt_${idx + 1}`, text }))
        : [];
    const mergedOutline =
      outline.length > 0 ? outline : rawDiaryOutline;

    const prep: LiveSessionPrep = {
      scenario: form.scenario,
      title: form.title.trim() || form.topic.trim() || '未命名录制',
      topic: form.topic.trim(),
      goals: form.goals.trim(),
      counterpartName: isOpenChat ? '' : primaryCounterpartName,
      counterpartNames: isOpenChat ? [] : counterpartNames,
      counterpartBackground: form.counterpartBackground.trim(),
      referenceMaterials:
        form.scenario === 'dialogue' && form.referenceMaterials.trim()
          ? form.referenceMaterials.trim()
          : undefined,
      chatParticipantMode: isChatScenario ? form.chatParticipantMode : undefined,
      pinFirstSpeaker: isChatScenario ? form.chatPinFirstSpeaker : undefined,
      presetSpeakerNames:
        presetSpeakerNames && presetSpeakerNames.length > 0 ? presetSpeakerNames : undefined,
      selfName: isOpenChat ? '' : selfName,
      speakerCount: effectiveSpeakerCount,
      firstSpeakerId,
      hasHost: form.scenario === 'dialogue' ? form.hasHost : undefined,
      captureAudience: form.scenario === 'listen' ? form.captureAudience : undefined,
      asrEngine:
        form.asrEngine === 'hybrid' && !canUseModuleFeature(entitlements, 'hybrid_live_asr')
          ? 'local'
          : form.asrEngine,
      cloudRefineProvider:
        form.asrEngine === 'hybrid' && canUseModuleFeature(entitlements, 'hybrid_live_asr')
          ? form.cloudRefineProvider
          : undefined,
      audioFormat: form.audioFormat,
      enableStreamCorrection: form.enableStreamCorrection,
      enableRealtimeEditSuggestions: false,
      enableRetakeAutoCut: false,
      retakeKeywords: isPodcastForm
        ? form.retakeKeywordsText
            .split(/[,，、\s]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 2)
        : [],
      speakerAnalysisMode: form.speakerAnalysisMode,
      speechAssistMode: form.scenario === 'listen' ? form.speechAssistMode : undefined,
      speechSlides: speechSlides && speechSlides.length > 0 ? speechSlides : undefined,
      speechSourceFileName:
        form.scenario === 'listen' && form.speechSourceFileName.trim()
          ? form.speechSourceFileName.trim()
          : undefined,
      diarySummary:
        form.scenario === 'diary' && form.diarySummary.trim()
          ? form.diarySummary.trim()
          : undefined,
      diaryTargetMinutes:
        form.scenario === 'diary' ? Math.max(1, form.diaryTargetMinutes || 10) : undefined,
      linkedPlanId:
        isPodcastForm && form.linkedPlanId ? form.linkedPlanId : undefined,
      linkedPlanTitle:
        isPodcastForm && form.linkedPlanTitle ? form.linkedPlanTitle : undefined,
      linkedFolderDir: form.linkedFolderDir.trim() || undefined,
      linkedFolderUseDirect: Boolean(
        form.linkedFolderDir.trim() && form.linkedFolderUseDirect
      ),
      aiParticipantEnabled:
        form.scenario === 'chat' ? Boolean(form.aiParticipantEnabled) : undefined,
      aiParticipantRoleId:
        form.scenario === 'chat' && form.aiParticipantEnabled
          ? form.aiParticipantRoleId
          : undefined,
      aiParticipantRoleName:
        form.scenario === 'chat' && form.aiParticipantEnabled
          ? form.aiParticipantRoleName.trim() || '头脑风暴伙伴'
          : undefined,
      aiParticipantPersona:
        form.scenario === 'chat' && form.aiParticipantEnabled
          ? form.aiParticipantPersona.trim() || undefined
          : undefined,
      outline: mergedOutline,
      targetFields: targetFields && targetFields.length > 0 ? targetFields : undefined,
    };

    const projectWithOverride: PodcastProjectState = form.volcStreamResourceId.trim()
      ? {
          ...state,
          asrConfig: {
            ...state.asrConfig,
            volcStreamResourceId: form.volcStreamResourceId.trim(),
          },
        }
      : state;

    await startLiveSession({
      prep,
      speakers,
      deviceId: selectedDeviceId || undefined,
      trackMappings: activeTrackMappings.length > 0 ? activeTrackMappings : undefined,
      projectState: projectWithOverride,
    });
  };

  const scrollToUtteranceMs = (ms: number) => {
    if (snap.phase === 'stopped' && audioRef.current) {
      const sec = Math.max(0, ms / 1000);
      audioRef.current.currentTime = sec;
      setAudioCurrentMs(ms);
    }
    const hit = snap.utterances.find((u) => u.endMs >= ms) ?? snap.utterances[0];
    if (!hit) return;
    setAutoScroll(false);
    setHighlightedUttId(hit.id);
    const el = document.getElementById(`live-utt-${hit.id}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => {
      setHighlightedUttId((cur) => (cur === hit.id ? null : cur));
    }, 1600);
  };

  const applySpeechMaterialBytes = async (
    fileName: string,
    ext: string,
    bytes: Uint8Array
  ) => {
    setImportingSpeechFile(true);
    try {
      let slides: LiveSpeechSlide[] = [];
      let editableText = '';
      if (ext === 'pptx') {
        slides = await parsePptxBytesToSlides(bytes, fileName);
        editableText = formatSpeechSlidesToEditableText(slides);
      } else {
        const text = decodeSubtitleBytes(bytes);
        slides = parseSpeechOutlineToSlides(text);
        editableText = text.trim();
      }
      setForm((f) => ({
        ...f,
        speechMaterialText: editableText,
        speechSourceFileName: fileName,
        title: f.title.trim() ? f.title : fileName.replace(/\.[^.]+$/, ''),
      }));
      onNotify(`已导入「${fileName}」，解析出 ${slides.length} 页演讲内容`);
    } catch (err) {
      onNotify(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportingSpeechFile(false);
    }
  };

  const handleImportSpeechMaterial = async () => {
    if (isTauriRuntime()) {
      try {
        const picked = await openSpeechMaterialFileNative();
        if (!picked) return;
        await applySpeechMaterialBytes(picked.fileName, picked.ext, picked.bytes);
      } catch (err) {
        onNotify(`导入失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      speechFileInputRef.current?.click();
    }
  };

  const handleBrowserSpeechFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const buf = await file.arrayBuffer();
    await applySpeechMaterialBytes(file.name, ext, new Uint8Array(buf));
  };

  const handlePickLinkedFolder = async () => {
    if (isTauriRuntime()) {
      try {
        const selected = await openFileDialog({
          directory: true,
          multiple: false,
          title: '选择录制关联文件夹',
          defaultPath: form.linkedFolderDir.trim() || undefined,
        });
        if (typeof selected === 'string' && selected.trim()) {
          const clean = selected.trim();
          setForm((f) => ({ ...f, linkedFolderDir: clean }));
          onNotify(`已关联文件夹：${clean}`);
        }
      } catch (err) {
        onNotify(`选择文件夹失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      onNotify('浏览器预览模式请在输入框直接填写或粘贴文件夹绝对路径');
    }
  };

  const handleOpenReportFile = async () => {
    if (isTauriRuntime()) {
      try {
        const selected = await openFileDialog({
          multiple: false,
          title: '打开录制分析报告 (analysis-report.json / session.json)',
          filters: [{ name: '录制报告 JSON', extensions: ['json'] }],
        });
        if (typeof selected === 'string' && selected.trim()) {
          const restored = await openLiveSessionFromPath(selected.trim());
          onNotify(`已打开录制报告：${restored.title}`);
        }
      } catch (err) {
        onNotify(`打开报告失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      reportFileInputRef.current?.click();
    }
  };

  const handleWebReportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const restored = await openLiveSessionFromJsonText(text, file.name);
      onNotify(`已打开录制报告：${restored.title}`);
    } catch (err) {
      onNotify(`解析报告失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTogglePlayAudio = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch((err) => {
        onNotify(`音频播放失败：${err instanceof Error ? err.message : String(err)}`);
      });
    } else {
      audio.pause();
    }
  };

  const handleCyclePlaybackRate = () => {
    const rates = [1, 1.25, 1.5, 2];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const suspectedDuplicates = useMemo(
    () => findSuspectedDuplicateSpeakers(snap),
    [snap.speakers, snap.utterances]
  );

  const handleExportMarkdown = async () => {
    const md = buildLiveSessionMarkdown(snap);
    const baseName = (snap.title || '录制纪要').replace(/[\\/:*?"<>|]/g, '_');
    const saved = await saveTextOrJsonFile(`${baseName}-纪要.md`, md, 'Markdown 纪要', ['md']);
    if (saved) {
      onNotify(`纪要已导出：${saved}`);
    }
  };

  const handleCopyMarkdown = async () => {
    const md = buildLiveSessionMarkdown(snap);
    await navigator.clipboard.writeText(md);
    onNotify('已复制完整 Markdown 纪要到剪贴板');
  };

  const speakerMap = useMemo(() => {
    const m = new Map<string, { speaker: LiveSpeaker; idx: number }>();
    snap.speakers.forEach((s, idx) => m.set(s.id, { speaker: s, idx }));
    return m;
  }, [snap.speakers]);

  const summariesAfterUtt = useMemo(() => {
    const m = new Map<string, Array<{ speakerId: string; startMs: number; summary: string }>>();
    if (snap.utterances.length === 0) return m;
    for (const ts of snap.turnSummaries) {
      let target: LiveUtterance | undefined;
      for (const u of snap.utterances) {
        if (u.startMs >= ts.startMs) {
          target = u;
          break;
        }
      }
      const key = (target ?? snap.utterances[snap.utterances.length - 1]).id;
      const arr = m.get(key) ?? [];
      arr.push(ts);
      m.set(key, arr);
    }
    return m;
  }, [snap.turnSummaries, snap.utterances]);

  const uploadStates = useMemo(
    () => computeUtteranceUploadStates(snap),
    [
      snap.utterances,
      snap.analyzedUpToUtteranceId,
      snap.analyzingUpToUtteranceId,
      snap.llmStatus,
    ]
  );

  const pendingStats = useMemo(() => {
    let count = 0;
    let chars = 0;
    for (const u of snap.utterances) {
      if (uploadStates.get(u.id) === 'pending') {
        count += 1;
        chars += u.text.length;
      }
    }
    return { count, chars };
  }, [snap.utterances, uploadStates]);

  const displayBlocks = useMemo<AggregatedUtteranceBlock[]>(() => {
    if (!aggregateTranscript) {
      return snap.utterances.map((u) => buildSingleUtteranceBlock(u));
    }
    return aggregateLiveUtterances(snap.utterances);
  }, [snap.utterances, aggregateTranscript]);

  const resetForNewRecording = () => {
    syncedPlanIdRef.current = state.linkedPlanId?.trim() || '__manual_new__';
    setForm((f) => clearPodcastPrepContent(f));
    setTrackMappings((prev) => prev.map((m) => ({ ...m, speakerName: '' })));
    setPrepStep('pick_type');
    void resetLiveSession();
  };

  // ---------------- 1. IDLE (PREP FORM) ----------------
  if (snap.phase === 'idle') {
    const isListenForm = form.scenario === 'listen';
    const isDialogueForm = form.scenario === 'dialogue';
    const isChatForm = form.scenario === 'chat';
    const isDiaryForm = form.scenario === 'diary';
    const parsedSpeechSlidesPreview =
      isListenForm && form.speechMaterialText.trim()
        ? parseSpeechOutlineToSlides(form.speechMaterialText)
        : [];
    const counterpartLabel = isListenForm
      ? '主讲人 / 演讲者'
      : isDialogueForm
        ? form.hasHost
          ? '对谈嘉宾称呼（多位用逗号分隔）'
          : '对谈参与者称呼（多位用逗号分隔）'
        : '参与人称呼（多位用逗号分隔）';
    const bgPlaceholder = isListenForm
      ? '例如：面向技术团队的年度架构分享，希望突出成本控制与落地难点'
      : isChatForm
        ? '例如：产品、研发与设计同事一起脑暴 Q4 AI 功能优先级'
        : '例如：前某大厂架构师，目前创业做开源音视频工具';

    const selectScenarioAndContinue = (target: 'dialogue' | 'chat' | 'listen' | 'diary') => {
      if ((target === 'chat' || target === 'listen' || target === 'diary') && !canUseMultiScenario) {
        promptStudioScenarioUpgrade(target);
        return;
      }
      setForm((f) => {
        const nextBase = target === 'dialogue' ? clearPodcastPrepContent(f) : f;
        return {
          ...nextBase,
          scenario: target,
          speakerCount:
            target === 'listen' || target === 'diary'
              ? 1
              : Math.max(2, nextBase.speakerCount <= 1 ? 2 : nextBase.speakerCount),
        };
      });
      if (target === 'dialogue') {
        setTrackMappings((prev) => prev.map((m) => ({ ...m, speakerName: '' })));
      }
      setPrepStep('configure');
    };

    const recentSessionsSection = recentSessions.length > 0 && (
      <div className="pt-4 border-t border-zinc-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-blue-400" />
            <span>最近录制与分析报告</span>
          </h3>
          <span className="text-[11px] text-zinc-500">
            点击可直接重新打开录音与分析报告
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-48 overflow-y-auto pr-0.5">
          {recentSessions.map((item) => {
            const scLabel =
              item.scenario === 'listen'
                ? '演讲'
                : item.scenario === 'dialogue'
                  ? '播客'
                  : item.scenario === 'chat'
                    ? '聊天'
                    : '采访';
            return (
              <div
                key={item.reportPath}
                className="group rounded-xl border border-zinc-800 bg-zinc-950/70 hover:border-blue-500/45 hover:bg-zinc-900/90 p-2.5 flex items-start justify-between gap-2 transition"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!isTauriRuntime()) {
                      onNotify('浏览器预览模式请通过「打开已有录音/报告」选择本地 JSON 文件');
                      return;
                    }
                    void openLiveSessionFromPath(item.reportPath)
                      .then((restored) => {
                        onNotify(`已打开录制报告：${restored.title}`);
                      })
                      .catch((err) => {
                        onNotify(
                          `打开失败（文件可能已移动）：${err instanceof Error ? err.message : String(err)}`
                        );
                      });
                  }}
                  className="min-w-0 flex-1 text-left space-y-1 cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-[10px] text-blue-300 shrink-0">
                      {scLabel}
                    </span>
                    <span className="text-xs font-semibold text-zinc-100 truncate">
                      {item.title}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-2 font-mono">
                    <span>{formatLiveMmSs(item.durationMs)}</span>
                    <span>·</span>
                    <span>{item.utteranceCount} 段</span>
                    <span>·</span>
                    <span>{item.speakerCount} 人</span>
                    <span>·</span>
                    <span className="text-zinc-500">
                      {new Date(item.updatedAt).toLocaleDateString('zh-CN')}
                    </span>
                  </div>
                </button>
                <button
                  type="button"
                  title="从最近列表移除"
                  onClick={async () => {
                    const ok = await requestConfirm({
                      title: '确认移除录制记录',
                      message: `确定要从最近录制记录中移除「${item.title || '未命名录制'}」吗？`,
                    });
                    if (!ok) return;
                    setRecentSessions(removeRecentLiveSession(item.reportPath));
                  }}
                  className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 opacity-0 group-hover:opacity-100 transition cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );

    if (prepStep === 'pick_type') {
      const MODE_CARDS = [
        {
          id: 'dialogue' as const,
          title: '播客模式',
          subtitle: '多人深度对谈 · 独立分轨与剪辑工程',
          icon: Mic,
          accentBorder: 'hover:border-rose-500/60 border-rose-500/25',
          accentBg: 'from-rose-950/35 via-zinc-900/80 to-zinc-950/90',
          iconCls: 'bg-rose-500/15 border-rose-500/35 text-rose-400',
          badgeCls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
          badgeText: '自动保存 .podcraft + .srt',
          features: [
            '支持硬件多轨分角色录音与防串音',
            '停录同步保存分轨、合并音频、剪辑工程与 SRT 字幕',
            '实时采访大纲追踪、精准声纹/内容分轨与 AI 追问提示',
          ],
        },
        {
          id: 'chat' as const,
          title: '讨论模式',
          subtitle: '信息收集 · 主题头脑风暴 · AI 角色参会',
          icon: MessageSquare,
          accentBorder: 'hover:border-cyan-500/60 border-cyan-500/25',
          accentBg: 'from-cyan-950/30 via-zinc-900/80 to-zinc-950/90',
          iconCls: 'bg-cyan-500/15 border-cyan-500/35 text-cyan-400',
          badgeCls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
          badgeText: '信息收集 · AI 参会',
          features: [
            '围绕主题头脑风暴，支持自由人数或固定人数讨论',
            '可选择 AI 作为特定角色参与讨论，实时发散与回应观点',
            '沉淀有用信息收集箱：故事、观点、金句与待采集字段',
          ],
        },
        {
          id: 'listen' as const,
          title: '演讲模式',
          subtitle: 'PPT 提词 · 实时总结 · 思维导图',
          icon: Presentation,
          accentBorder: 'hover:border-purple-500/60 border-purple-500/25',
          accentBg: 'from-purple-950/35 via-zinc-900/80 to-zinc-950/90',
          iconCls: 'bg-purple-500/15 border-purple-500/35 text-purple-400',
          badgeCls: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
          badgeText: '支持导入 .pptx / 大纲',
          features: [
            '创建时导入 PPT (.pptx) 或演讲大纲，自动分页提取备注',
            '录制中提供智能提词器（语音自动跟随 + 大字号提词）',
            '实时分节与全场总结、结构化思维导图与演讲教练建议',
          ],
        },
        {
          id: 'diary' as const,
          title: '声音日记',
          subtitle: '今日概要录入 · AI 搭档对话 · 故事建议',
          icon: BookOpen,
          accentBorder: 'hover:border-amber-500/60 border-amber-500/25',
          accentBg: 'from-amber-950/35 via-zinc-900/80 to-zinc-950/90',
          iconCls: 'bg-amber-500/15 border-amber-500/35 text-amber-400',
          badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
          badgeText: '单人自述 · AI 对话陪伴',
          features: [
            '开录前录入今天的事情概要，自动拆解记录要点',
            '主界面 AI 实时提问、总结并与主播随时对话协助录制',
            '实时追踪记录完成度、时长，并给出故事讲述建议',
          ],
        },
      ];

      return (
        <div className="flex-1 min-w-0 h-full overflow-y-auto bg-zinc-950 p-4 lg:p-6 flex items-start justify-center">
          <div className="w-full max-w-5xl rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-2xl space-y-6 my-auto">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 shrink-0 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center">
                  <Mic className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-zinc-100">
                    {canUseMultiScenario ? '创建实时录制 · 选择录制模式' : '创建实时录制'}
                  </h2>
                  <p className="text-xs text-zinc-400">
                    {canUseMultiScenario
                      ? '请先选择本次录制分类，下一步将进入该模式专属的准备与设备配置流程'
                      : '进入播客模式准备与设备配置流程'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={reportFileInputRef}
                  type="file"
                  accept=".json"
                  onChange={(e) => void handleWebReportFileChange(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => void handleOpenReportFile()}
                  className="px-3.5 py-2 rounded-xl border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
                  <span>打开已有录音/报告</span>
                </button>
              </div>
            </div>

            <div
              className={`grid gap-4 ${
                canUseMultiScenario
                  ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-4'
                  : 'grid-cols-1 max-w-md'
              }`}
            >
              {MODE_CARDS.filter(
                (card) => canUseMultiScenario || card.id === 'dialogue'
              ).map((card) => {
                const Icon = card.icon;
                const isLastSelected = form.scenario === card.id;
                const isDevOnly = card.id === 'chat' || card.id === 'listen' || card.id === 'diary';
                const isLocked = isDevOnly && !canUseMultiScenario;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => selectScenarioAndContinue(card.id)}
                    className={`group text-left rounded-2xl border bg-gradient-to-b ${card.accentBg} ${card.accentBorder} p-5 flex flex-col justify-between gap-4 transition-all cursor-pointer shadow-lg hover:-translate-y-0.5 ${
                      isLastSelected ? 'ring-1 ring-white/15' : ''
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div
                          className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${card.iconCls}`}
                        >
                          <Icon className="w-5 h-5" />
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10.5px] font-medium ${card.badgeCls}`}
                        >
                          {card.badgeText}
                        </span>
                      </div>

                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-zinc-100">{card.title}</h3>
                          {isDevOnly && (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-semibold text-emerald-300">
                              Dev 专属
                            </span>
                          )}
                          {isLastSelected && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400">
                              上次使用
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-zinc-400 mt-0.5">{card.subtitle}</p>
                      </div>

                      <ul className="space-y-1.5 text-[11.5px] text-zinc-300 pt-1">
                        {card.features.map((ft, idx) => (
                          <li key={idx} className="flex items-start gap-1.5 leading-snug">
                            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{ft}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div
                      className={`pt-3 border-t border-zinc-800/80 flex items-center justify-between text-xs font-semibold ${
                        isLocked
                          ? 'text-amber-300 group-hover:text-amber-200'
                          : 'text-zinc-200 group-hover:text-white'
                      }`}
                    >
                      <span>{isLocked ? '升级 Ultra 解锁' : `进入${card.title}配置`}</span>
                      <ChevronRight
                        className={`w-4 h-4 group-hover:translate-x-0.5 transition ${
                          isLocked
                            ? 'text-amber-300 group-hover:text-amber-200'
                            : 'text-zinc-400 group-hover:text-white'
                        }`}
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {recoverableCrash && (
              <div className="rounded-xl border border-amber-500/45 bg-amber-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>检测到上次录制异常中断，已为您实时保存临时进度</span>
                  </div>
                  <p className="text-[11px] text-zinc-300 truncate">
                    「{recoverableCrash.title}」 · 已实时落盘 {recoverableCrash.utteranceCount} 段发言 · 更新于{' '}
                    {new Date(recoverableCrash.updatedAt).toLocaleTimeString()}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={recoveringCrash}
                    onClick={() => {
                      setRecoveringCrash(true);
                      void recoverCrashSession()
                        .then((restored) => {
                          setRecoverableCrash(null);
                          if (restored) {
                            onNotify(`✅ 已从实时缓存恢复「${restored.title}」`);
                          } else {
                            onNotify('未找到可恢复的录制进度');
                          }
                        })
                        .catch((err) => {
                          onNotify(
                            err instanceof Error
                              ? `恢复失败：${err.message}（音频文件仍在 ${recoverableCrash.outputDir}）`
                              : '恢复录制进度失败'
                          );
                        })
                        .finally(() => setRecoveringCrash(false));
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs cursor-pointer transition"
                  >
                    {recoveringCrash ? '正在恢复…' : '立即恢复录制内容'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      dismissRecoverableCrashSession();
                      setRecoverableCrash(null);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs cursor-pointer transition"
                  >
                    忽略
                  </button>
                </div>
              </div>
            )}

            {recentSessionsSection}
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 min-w-0 h-full overflow-y-auto bg-zinc-950 p-4 lg:p-6 flex items-start justify-center">
        <div className="w-full max-w-6xl rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 lg:p-6 shadow-2xl space-y-5 my-auto">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setPrepStep('pick_type')}
                className="h-9 px-2.5 rounded-xl border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer shrink-0 transition"
                title="返回选择录制模式"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>切换类型</span>
              </button>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-zinc-100">
                  {isListenForm
                    ? '演讲模式 · PPT 提词与实时总结配置'
                    : isDialogueForm
                      ? '播客模式 · 关联规划与多轨大纲配置'
                      : isDiaryForm
                        ? '声音日记 · 今日概要与 AI 搭档配置'
                        : '讨论模式 · 信息收集与头脑风暴配置'}
                </h2>
                <p className="text-xs text-zinc-400">
                  {isListenForm
                    ? '导入 PPT 或编写演讲大纲，录制中提供智能提词器、实时总结与思维导图'
                    : isDialogueForm
                      ? '可关联节目规划大纲与参考资料，音轨与发言人固定对应，右侧专注剪辑标记'
                      : isDiaryForm
                        ? '录入今日事情概要与目标时长，AI 搭档陪伴自述并给出故事建议'
                        : '围绕主题开展头脑风暴与信息收集，支持选择 AI 作为角色参与讨论'}
                </p>
              </div>
            </div>

            {canUseMultiScenario && (
              <div className="flex items-center bg-zinc-950 p-1 rounded-lg border border-zinc-800 shrink-0">
                {(
                  [
                    { id: 'dialogue', label: '播客' },
                    { id: 'chat', label: '聊天' },
                    { id: 'listen', label: '演讲' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if ((item.id === 'chat' || item.id === 'listen') && !canUseMultiScenario) {
                        promptStudioScenarioUpgrade(item.id);
                        return;
                      }
                      setForm((f) => ({
                        ...f,
                        scenario: item.id,
                        speakerCount:
                          item.id === 'listen'
                            ? 1
                            : Math.max(2, f.speakerCount <= 1 ? 2 : f.speakerCount),
                      }));
                    }}
                    className={`px-3 py-1 rounded-md text-xs font-semibold transition cursor-pointer inline-flex items-center ${
                      form.scenario === item.id
                        ? 'bg-rose-600 text-white shadow'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 主体横向两栏 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-0 items-stretch">
            {/* 左栏：录制内容与提纲 */}
            <div className="flex flex-col gap-3.5 lg:pr-6 lg:border-r lg:border-zinc-800/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-zinc-300">录制内容与提纲</h3>
                <span className="text-[11px] text-zinc-500">
                  用于引导 AI 精准总结、追踪议题与推荐提问
                </span>
              </div>

              {isDialogueForm && (() => {
                const planningStudio = loadPlanningStudioState();
                const availablePlans = planningStudio.plans ?? [];
                if (availablePlans.length === 0) return null;
                return (
                  <div className="rounded-lg border border-rose-500/25 bg-rose-950/15 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-rose-200 font-medium">
                        关联节目规划（可选，选中自动带入大纲、嘉宾与资料）
                      </span>
                      {form.linkedPlanId && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => clearPodcastPrepContent(f))
                          }
                          className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                        >
                          取消关联
                        </button>
                      )}
                    </div>
                    <CustomSelect
                      value={form.linkedPlanId}
                      onChange={(pid) => {
                        if (!pid) {
                          setForm((f) => clearPodcastPrepContent(f));
                          return;
                        }
                        const plan = availablePlans.find((p) => p.id === pid);
                        if (!plan) return;
                        setForm((f) => applyEpisodePlanToForm(f, plan, planningStudio));
                        onNotify(`已关联规划「${plan.title || '未命名规划'}」并自动填充大纲与资料`);
                      }}
                      placeholder="不关联规划（直接录制，手动填写以下信息）"
                      options={[
                        { value: '', label: '不关联规划（直接录制）' },
                        ...availablePlans.map((p) => ({
                          value: p.id,
                          label: p.title || '未命名规划',
                          hint: p.plannedRecordDate ? p.plannedRecordDate : undefined,
                        })),
                      ]}
                    />
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">录制标题（可选）</label>
                  <input
                    type="text"
                    value={form.title}
                    onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                    placeholder={
                      isListenForm
                        ? '例如：AI Agent 工程化实践分享'
                        : isChatForm
                          ? '例如：产品周会 / 多人头脑风暴'
                          : '例如：EP24 深度对谈'
                    }
                    className={FORM_INPUT_CLS}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-zinc-400">
                    {isListenForm ? '演讲主题 / 关注目标' : isChatForm ? '核心主题 / 讨论主线' : '核心主题'}
                  </label>
                  <input
                    type="text"
                    value={form.topic}
                    onChange={(e) => setForm((f) => ({ ...f, topic: e.target.value }))}
                    placeholder={
                      isListenForm
                        ? '例如：2026 年度架构演进、了解成本控制与落地难点'
                        : isChatForm
                          ? '例如：Q4 产品规划与 AI 功能落地（用于评估相关度）'
                          : '例如：复盘创业转折点、技术选型与行业观察'
                    }
                    className={FORM_INPUT_CLS}
                  />
                </div>
              </div>

              {isChatForm && (
                <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/15 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs text-cyan-200 font-medium">
                        AI 作为角色参与讨论
                      </div>
                      <div className="text-[10.5px] text-zinc-400">
                        开启后可在讨论中随时请 AI 以特定角色发言、补充观点与激发头脑风暴
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          aiParticipantEnabled: !f.aiParticipantEnabled,
                        }))
                      }
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition shrink-0 ${
                        form.aiParticipantEnabled
                          ? 'bg-cyan-600 border-cyan-500 text-white'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {form.aiParticipantEnabled ? '已启用' : '未启用'}
                    </button>
                  </div>
                  {form.aiParticipantEnabled && (
                    <div className="space-y-2 pt-1 border-t border-cyan-500/20">
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          {
                            id: 'brainstormer',
                            name: '头脑风暴伙伴',
                            persona: '围绕主题提供发散创意、类比案例与新奇切入点',
                          },
                          {
                            id: 'devils_advocate',
                            name: '反方质疑者',
                            persona: '专门寻找方案盲区、潜在风险与反面论证，避免群体盲从',
                          },
                          {
                            id: 'summarizer',
                            name: '结构化总结官',
                            persona: '帮大家把零散观点归纳为清晰结论、待办与待收集字段',
                          },
                          {
                            id: 'user_voice',
                            name: '真实用户代表',
                            persona: '站在终端用户立场提问，关注实际体验、成本与痛点',
                          },
                        ].map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                aiParticipantRoleId: preset.id,
                                aiParticipantRoleName: preset.name,
                                aiParticipantPersona: preset.persona,
                              }))
                            }
                            className={`px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer transition ${
                              form.aiParticipantRoleId === preset.id
                                ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100 font-medium'
                                : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500'
                            }`}
                          >
                            {preset.name}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={form.aiParticipantRoleName}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, aiParticipantRoleName: e.target.value }))
                          }
                          placeholder="AI 角色名称"
                          className={FORM_INPUT_CLS}
                        />
                        <input
                          type="text"
                          value={form.aiParticipantPersona}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, aiParticipantPersona: e.target.value }))
                          }
                          placeholder="AI 角色定位/人设"
                          className={FORM_INPUT_CLS}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isChatForm && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-zinc-300 font-medium">参与人数与预设名字</span>
                    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, chatParticipantMode: 'open' }))}
                        className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                          form.chatParticipantMode === 'open'
                            ? 'bg-rose-600 text-white font-medium'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        不确定人数（自由闲聊）
                      </button>
                      <button
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, chatParticipantMode: 'fixed' }))}
                        className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                          form.chatParticipantMode === 'fixed'
                            ? 'bg-rose-600 text-white font-medium'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        固定人数
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const isFixedChat = form.chatParticipantMode === 'fixed';
                    const activeCount = isFixedChat
                      ? Math.max(2, Math.min(6, form.speakerCount))
                      : Math.max(0, Math.min(6, form.chatOpenPresetCount));
                    const updateCount = (nextCount: number) => {
                      setForm((f) => {
                        const nextNames = [...f.chatParticipantNames];
                        while (nextNames.length < nextCount) nextNames.push('');
                        if (isFixedChat) {
                          return {
                            ...f,
                            speakerCount: nextCount,
                            chatParticipantNames: nextNames,
                          };
                        }
                        return {
                          ...f,
                          chatOpenPresetCount: nextCount,
                          chatParticipantNames: nextNames,
                        };
                      });
                    };
                    const updateNameAt = (idx: number, val: string) => {
                      setForm((f) => {
                        const nextNames = [...f.chatParticipantNames];
                        while (nextNames.length <= idx) nextNames.push('');
                        nextNames[idx] = val;
                        const firstSelf = nextNames[0]?.trim() || f.selfName;
                        const others = nextNames
                          .slice(1, Math.max(2, activeCount))
                          .map((s) => s.trim())
                          .filter(Boolean);
                        return {
                          ...f,
                          chatParticipantNames: nextNames,
                          selfName: idx === 0 && val.trim() ? val : firstSelf,
                          counterpartName: others.join(', '),
                        };
                      });
                    };

                    return (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-zinc-400">
                            {isFixedChat
                              ? '修改参与人数并指定不同名字（录制中同步作为发言人及快捷备选）'
                              : '可预先指定人数与名字，开始录制后放入快捷备选以便一键切换'}
                          </span>
                          <div className="relative w-28 shrink-0">
                            <select
                              value={activeCount}
                              onChange={(e) => updateCount(Number(e.target.value))}
                              className={FORM_SELECT_CLS}
                            >
                              {!isFixedChat && <option value={0}>不预设名字</option>}
                              <option value={2}>2 人</option>
                              <option value={3}>3 人</option>
                              <option value={4}>4 人</option>
                              <option value={5}>5 人</option>
                              <option value={6}>6 人</option>
                            </select>
                            <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                          </div>
                        </div>

                        {activeCount > 0 && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {Array.from({ length: activeCount }).map((_, idx) => {
                              const rawVal = form.chatParticipantNames[idx] ?? '';
                              const label =
                                isFixedChat && idx === 0
                                  ? '第 1 位（我）'
                                  : isFixedChat
                                    ? `参与人 ${idx}`
                                    : `备选人 ${idx + 1}`;
                              const ph =
                                isFixedChat && idx === 0
                                  ? form.selfName.trim() || '我'
                                  : isFixedChat
                                    ? `例如：${['小张', '老王', '小李', '小陈', '小周'][idx - 1] ?? `参与者${idx}`}`
                                    : `例如：${['我', '小张', '老王', '小李', '小陈', '小周'][idx] ?? `参与者${idx + 1}`}`;
                              return (
                                <div key={idx} className="space-y-1">
                                  <label className="text-[10.5px] text-zinc-400 block truncate">
                                    {label}
                                  </label>
                                  <input
                                    type="text"
                                    value={rawVal}
                                    onChange={(e) => updateNameAt(idx, e.target.value)}
                                    placeholder={ph}
                                    className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-blue-500"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  <label className="flex items-center gap-2 pt-1 border-t border-zinc-800/70 text-[11px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.chatPinFirstSpeaker}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, chatPinFirstSpeaker: e.target.checked }))
                      }
                      className="rounded border-zinc-700 bg-zinc-900 text-rose-500 focus:ring-0"
                    />
                    <span>默认固定当前发言人（更倾向不切换，仅声纹差异过大时建议分离）</span>
                  </label>
                </div>
              )}

              {isDiaryForm && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-3 space-y-2.5">
                  <div className="space-y-1">
                    <label className="text-xs text-amber-200 font-medium">
                      今天的事情概要（用于 AI 提问、追踪完成度与故事讲述建议）
                    </label>
                    <textarea
                      rows={4}
                      value={form.diarySummary}
                      onChange={(e) => setForm((f) => ({ ...f, diarySummary: e.target.value }))}
                      placeholder="例如：上午在咖啡馆和老友聊了创业近况；下午项目上线遇到一个小插曲但顺利解决；晚上散步时想清楚了接下来的计划。"
                      className="w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500 resize-y"
                    />
                    <p className="text-[10.5px] text-zinc-400">
                      提示：用句号或换行分隔不同事件，将自动生成「今日记录完成度」清单。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs text-zinc-400">主播称呼（可选）</label>
                      <input
                        type="text"
                        value={form.selfName}
                        onChange={(e) => setForm((f) => ({ ...f, selfName: e.target.value }))}
                        placeholder="默认：我"
                        className={FORM_INPUT_CLS}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-zinc-400">目标录制时长</label>
                      <select
                        value={form.diaryTargetMinutes}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            diaryTargetMinutes: Number(e.target.value) || 10,
                          }))
                        }
                        className={FORM_INPUT_CLS}
                      >
                        {[5, 10, 15, 20, 30].map((m) => (
                          <option key={m} value={m}>
                            {m} 分钟
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {!isChatForm &&
                !isDiaryForm &&
                (isListenForm ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs text-zinc-400 block truncate" title={counterpartLabel}>
                        {counterpartLabel}
                      </label>
                      <input
                        type="text"
                        value={form.counterpartName}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, counterpartName: e.target.value }))
                        }
                        placeholder="主讲人姓名"
                        className={FORM_INPUT_CLS}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-zinc-400 block truncate">现场声道分离</label>
                      <label
                        className="w-full h-9 flex items-center gap-2.5 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 cursor-pointer"
                        title="仅重点提炼主讲人信息，自动过滤旁听私下闲聊"
                      >
                        <input
                          type="checkbox"
                          checked={form.captureAudience}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, captureAudience: e.target.checked }))
                          }
                          className="rounded border-zinc-600 bg-zinc-900 text-rose-500 shrink-0"
                        />
                        <span className="font-medium text-zinc-100 truncate">
                          分离现场提问 / 私下讨论
                        </span>
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-5 space-y-1">
                      <label className="text-xs text-zinc-400 block truncate" title={counterpartLabel}>
                        {counterpartLabel}
                      </label>
                      <input
                        type="text"
                        value={form.counterpartName}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, counterpartName: e.target.value }))
                        }
                        placeholder="例如：嘉宾A, 嘉宾B"
                        className={FORM_INPUT_CLS}
                      />
                    </div>
                    <div className="sm:col-span-4 space-y-1">
                      <label className="text-xs text-zinc-400 block truncate">
                        {isDialogueForm
                          ? form.hasHost
                            ? '主持人称呼'
                            : '对谈结构'
                          : '我的称呼'}
                      </label>
                      {isDialogueForm && !form.hasHost ? (
                        <button
                          type="button"
                          onClick={() => handleDialogueHasHostChange(true)}
                          className="w-full h-9 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-amber-300 hover:border-amber-500/50 transition cursor-pointer text-left truncate"
                          title="点击切换为有主持人模式"
                        >
                          无主持人 (点击切换)
                        </button>
                      ) : (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={form.selfName}
                            onChange={(e) => setForm((f) => ({ ...f, selfName: e.target.value }))}
                            placeholder={isDialogueForm ? '例如：主播 / 我' : '例如：我'}
                            className="w-full min-w-0 h-9 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-blue-500"
                          />
                          {isDialogueForm && (
                            <button
                              type="button"
                              onClick={() => handleDialogueHasHostChange(false)}
                              className="shrink-0 h-9 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                              title="切换为无主持人平等对谈"
                            >
                              去主持
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="sm:col-span-3 space-y-1">
                      <label className="text-xs text-zinc-400 block truncate">
                        {isDialogueForm ? '固定人数' : '讨论人数'}
                      </label>
                      <div className="relative">
                        <select
                          value={Math.max(2, form.speakerCount)}
                          onChange={(e) => handleDialogueSpeakerCountChange(Number(e.target.value))}
                          className={FORM_SELECT_CLS}
                        >
                          <option value={2}>2 人对谈</option>
                          <option value={3}>3 人对谈</option>
                          <option value={4}>4 人对谈</option>
                          <option value={5}>5 人对谈</option>
                          <option value={6}>6 人对谈</option>
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>
                  </div>
                ))}

              {isDialogueForm && (() => {
                const enabledTracks =
                  hardwareProfile.supportsMultitrack && enableTrackRoleSplit
                    ? trackMappings.filter((m) => m.enabled)
                    : [];
                const parsedGuests = form.counterpartName
                  .split(/[,，、/]+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                let guestCursor = 0;

                return (
                  <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-2 space-y-1.5">
                    {enabledTracks.length > 0 ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="text-emerald-300 font-medium">
                            已对应 {enabledTracks.length} 条设备音轨
                            {form.speakerCount > trackMappings.length
                              ? `（当前设备最多 ${trackMappings.length} 轨，其余由 AI 区分）`
                              : ''}
                          </span>
                          <span className="text-zinc-500">右侧可微调通道与名称</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {enabledTracks.map((m, idx) => {
                            const isGuest = !(m.role === 'self' && form.hasHost);
                            const gIdx = isGuest ? guestCursor++ : 0;
                            const resolved = resolveTrackDisplaySpeakerName(m, gIdx, {
                              hasHost: form.hasHost,
                              selfName: form.selfName,
                              counterpartNames: parsedGuests,
                            });
                            return (
                              <span
                                key={m.channelIndex}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-[10.5px] text-zinc-300"
                              >
                                <span className="text-zinc-500 font-mono">{idx + 1}.</span>
                                <span className="font-mono text-emerald-300/90">{m.channelLabel}</span>
                                <span className="text-zinc-500">→</span>
                                <span className="text-zinc-100 truncate max-w-[84px]">{resolved}</span>
                              </span>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-zinc-400">
                          {hardwareProfile.supportsMultitrack && !enableTrackRoleSplit
                            ? `已关闭按音轨分角色，将由 AI 声纹区分 ${form.speakerCount} 位发言人`
                            : `当前为单声道设备（1 轨），将由 AI 声纹区分 ${form.speakerCount} 位发言人`}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {isListenForm ? (
                <>
                  <div className="rounded-lg border border-purple-500/25 bg-purple-950/15 p-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-purple-200">演讲辅助方式</span>
                      <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
                        {(
                          [
                            { id: 'both', label: '提词 + 总结（推荐）' },
                            { id: 'teleprompter', label: '专注提词' },
                            { id: 'summary', label: '专注总结' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setForm((f) => ({ ...f, speechAssistMode: opt.id }))}
                            className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                              form.speechAssistMode === opt.id
                                ? 'bg-purple-600 text-white font-medium'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs text-zinc-300 font-medium">
                        PPT 内容 / 演讲提词大纲（支持导入 .pptx / .md / .txt）
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          ref={speechFileInputRef}
                          type="file"
                          accept=".pptx,.md,.txt"
                          onChange={(e) => void handleBrowserSpeechFileChange(e)}
                          className="hidden"
                        />
                        {parsedSpeechSlidesPreview.length > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-purple-500/15 border border-purple-500/35 text-[10.5px] text-purple-200 font-mono">
                            已解析 {parsedSpeechSlidesPreview.length} 页
                          </span>
                        )}
                        {form.speechMaterialText.trim() && (
                          <button
                            type="button"
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                speechMaterialText: '',
                                speechSourceFileName: '',
                              }))
                            }
                            className="px-2 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                          >
                            清空
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={importingSpeechFile}
                          onClick={() => void handleImportSpeechMaterial()}
                          className="px-2.5 py-1 rounded-md border border-purple-500/45 bg-purple-600/20 hover:bg-purple-600/35 disabled:opacity-50 text-[11px] font-medium text-purple-200 inline-flex items-center gap-1 cursor-pointer transition"
                        >
                          {importingSpeechFile ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Upload className="w-3 h-3" />
                          )}
                          <span>导入 PPT / 大纲</span>
                        </button>
                      </div>
                    </div>
                    {form.speechSourceFileName && (
                      <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                        <FileText className="w-3 h-3 text-purple-400 shrink-0" />
                        <span className="truncate">已载入：{form.speechSourceFileName}</span>
                      </div>
                    )}
                    <textarea
                      rows={6}
                      value={form.speechMaterialText}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, speechMaterialText: e.target.value }))
                      }
                      placeholder={
                        '支持三种方式输入，也可直接点击右上角导入 .pptx 文件：\n# 第1页：开场与背景\n- 为什么要做这件事\n备注：这里放开场金句或数字提醒\n\n# 第2页：核心架构与成果\n- 延迟降低 40%\n- 成本下降一半'
                      }
                      className="w-full flex-1 min-h-[140px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-purple-500 resize-none font-mono leading-relaxed"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs text-zinc-400">
                      演讲备注 / 听众关注重点（可选，帮助 AI 提炼总结与提问）
                    </label>
                    <textarea
                      rows={2}
                      value={form.counterpartBackground}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, counterpartBackground: e.target.value }))
                      }
                      placeholder={bgPlaceholder}
                      className="w-full min-h-[58px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-blue-500 resize-none"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex-1 flex flex-col gap-1">
                    <label className="text-xs text-zinc-400">
                      {isChatForm
                        ? '参与方背景 / 讨论上下文（帮助 AI 评估议题相关性）'
                        : '对方背景资料（帮助 AI 更好追问）'}
                    </label>
                    <textarea
                      rows={3}
                      value={form.counterpartBackground}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, counterpartBackground: e.target.value }))
                      }
                      placeholder={bgPlaceholder}
                      className="w-full flex-1 min-h-[76px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-blue-500 resize-none"
                    />
                  </div>

                  <div className="flex-1 flex flex-col gap-1">
                    <label className="text-xs text-zinc-400">
                      {isChatForm
                        ? '参考议题 / 关注方向（可选，每行一条，用于对照流转）'
                        : '采访大纲（每行一个问题，实时追踪完成度）'}
                    </label>
                    <textarea
                      rows={3}
                      value={form.outlineText}
                      onChange={(e) => setForm((f) => ({ ...f, outlineText: e.target.value }))}
                      placeholder={
                        isChatForm
                          ? '目前最大的卡点在哪里？\n各自对方案优先级的看法？\n下一步分工与时间节点？'
                          : '为什么决定做这件事？\n当时遇到的最大阻力是什么？\n接下来的规划？'
                      }
                      className="w-full flex-1 min-h-[72px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-blue-500 resize-none"
                    />
                  </div>
                </>
              )}

              {isDialogueForm && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs text-zinc-400">
                      参考资料（可选，如嘉宾简介、数据事实或背景笔记）
                    </label>
                    <span className="text-[11px] text-emerald-400/90">
                      AI 追问与总结时实时参考
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={form.referenceMaterials}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, referenceMaterials: e.target.value }))
                    }
                    placeholder="粘贴节目参考资料、嘉宾文章摘要、关键时间线或想核对的事实细节…"
                    className="w-full min-h-[60px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500 resize-none"
                  />
                </div>
              )}

              {isChatForm && (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <label className="text-xs text-zinc-400">
                      希望聊透的关键信息 / 待确认事项（可选）
                    </label>
                    <span className="text-[11px] text-cyan-400/90">
                      录制中实时追踪并提醒提问
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={form.targetFieldsText}
                    onChange={(e) => setForm((f) => ({ ...f, targetFieldsText: e.target.value }))}
                    placeholder="例如：核心结论、责任人分工、预算范围、排期节点（每行一项或逗号分隔）"
                    className="w-full min-h-[56px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-cyan-500 resize-none"
                  />
                </div>
              )}
            </div>

            {/* 右栏：音频设备 + 识别引擎 */}
            <div className="flex flex-col gap-4 lg:pl-6">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-zinc-300">音频设备</h3>
                  <span className="text-[11px] text-zinc-500">
                    选择输入麦克风、测试电平与多轨分角色
                  </span>
                </div>

                {/* 麦克风选择与电平测试 + 多轨硬件识别 */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Volume2 className="w-4 h-4 text-zinc-400 shrink-0" />
                    <div className="relative flex-1 min-w-[160px]">
                      <select
                        value={selectedDeviceId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSelectedDeviceId(nextId);
                          if (testingMic && testHandleRef.current) {
                            void testHandleRef.current.stop();
                            testHandleRef.current = null;
                            setTestingMic(false);
                            setTestLevel(0);
                            setTestChannelLevels([]);
                          }
                        }}
                        className="w-full h-9 pl-3 pr-7 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-blue-500 appearance-none cursor-pointer truncate"
                      >
                        {devices.length === 0 ? (
                          <option value="">默认系统麦克风</option>
                        ) : (
                          devices.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label}
                            </option>
                          ))
                        )}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleTestMic()}
                      className="h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer inline-flex items-center shrink-0"
                    >
                      {testingMic ? '停止测试' : '测试电平'}
                    </button>
                    <div className="flex-1 min-w-[96px] h-2 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-75"
                        style={{ width: `${rmsToMeterPercent(testLevel)}%` }}
                      />
                    </div>
                    <span
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border shrink-0 ${
                        hardwareProfile.supportsMultitrack
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                          : 'border-zinc-700 bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      {hardwareProfile.badgeText}
                    </span>
                  </div>

                  {testingMic && testSilenceWarning && (
                    <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                      暂未检测到有效输入信号：请确认麦克风未静音，且已在 macOS「系统设置 → 隐私与安全性 → 麦克风」中允许本应用（或运行它的终端/IDE）访问麦克风。
                    </div>
                  )}

                  {hardwareProfile.note && (
                    <div className="text-[11px] text-zinc-400 px-0.5">{hardwareProfile.note}</div>
                  )}

                  {/* 录音保存格式选择 */}
                  <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-300">录音保存格式</span>
                      <div className="flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800">
                        {(
                          [
                            { id: 'm4a', label: 'M4A 压缩（推荐）' },
                            { id: 'mp3', label: 'MP3 压缩' },
                            { id: 'wav', label: 'WAV 无损' },
                          ] as const
                        ).map((fmtOpt) => (
                          <button
                            key={fmtOpt.id}
                            type="button"
                            onClick={() => setForm((f) => ({ ...f, audioFormat: fmtOpt.id }))}
                            className={`px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer ${
                              form.audioFormat === fmtOpt.id
                                ? 'bg-blue-600 text-white'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {fmtOpt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      {form.audioFormat === 'm4a'
                        ? 'AAC 实时压缩，文件体积约为 WAV 的 1/8（分轨约 0.7 MB/分钟），停录保存极快且原生可剪辑'
                        : form.audioFormat === 'mp3'
                          ? 'MP3 实时流式编码，文件体积约为 WAV 的 1/8，跨平台通用兼容'
                          : '16-bit 无损原声 WAV，文件较大（分轨约 5.8 MB/分钟），适合极致无损母带留存'}
                    </p>
                  </div>

                  {/* 关联文件夹（自定义保存目录） */}
                  <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-300">
                        关联文件夹（保存目录）
                      </span>
                      {form.linkedFolderDir.trim() && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              linkedFolderDir: '',
                              linkedFolderUseDirect: false,
                            }))
                          }
                          className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                        >
                          取消关联
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={form.linkedFolderDir}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, linkedFolderDir: e.target.value }))
                        }
                        placeholder="默认保存至 ~/TapWave Recordings/日期-标题"
                        title={form.linkedFolderDir || undefined}
                        className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 font-mono placeholder:font-sans placeholder:text-zinc-600 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickLinkedFolder()}
                        className="h-8 px-2.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
                        <span>选择文件夹</span>
                      </button>
                    </div>
                    {form.linkedFolderDir.trim() ? (
                      <div className="space-y-1">
                        <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.linkedFolderUseDirect}
                            onChange={(e) =>
                              setForm((f) => ({
                                ...f,
                                linkedFolderUseDirect: e.target.checked,
                              }))
                            }
                            className="rounded border-zinc-700 bg-zinc-900 text-blue-500 focus:ring-0"
                          />
                          <span>直接保存在该文件夹根目录（不新建子文件夹）</span>
                        </label>
                        <p className="text-[11px] text-zinc-400">
                          {form.linkedFolderUseDirect
                            ? '录音音频、转写报告与工程文件将直接写入所选文件夹'
                            : '将在所选文件夹下自动新建「日期-标题」子文件夹，避免覆盖历史录制'}
                        </p>
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-400">
                        可关联本地项目或播客专栏文件夹，本次录制的音频、报告与工程文件将集中归档到该目录
                      </p>
                    )}
                  </div>

                  {hardwareProfile.supportsMultitrack && trackMappings.length > 0 && (
                    <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <label className="inline-flex items-center gap-2 text-xs text-zinc-200 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enableTrackRoleSplit}
                            onChange={(e) => setEnableTrackRoleSplit(e.target.checked)}
                            className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-0"
                          />
                          <span>录制时自动按硬件音轨分角色</span>
                        </label>
                        <div className="flex items-center gap-2">
                          {testPeakLevels.some((v) => v >= 0.012) && (
                            <button
                              type="button"
                              onClick={() => {
                                applyDialogueTrackMappingsUpdate((prev) =>
                                  prev.map((item) => ({
                                    ...item,
                                    enabled: (testPeakLevels[item.channelIndex] ?? 0) >= 0.012,
                                  }))
                                );
                              }}
                              className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-[10.5px] text-emerald-200 cursor-pointer transition"
                              title="自动取消勾选测试期间未检测到语音的闲置通道"
                            >
                              仅启用已发声通道
                            </button>
                          )}
                          <span className="text-[11px] text-zinc-500">
                            已探测 {probedChannelCount || hardwareProfile.expectedChannels} 声道 · 将同步保存独立分轨（{form.audioFormat.toUpperCase()}）
                          </span>
                        </div>
                      </div>

                      {enableTrackRoleSplit && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 max-h-[216px] overflow-y-auto pr-0.5">
                          {(() => {
                            const parsedGuests = form.counterpartName
                              .split(/[,，、/]+/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            let guestOrder = 0;
                            return trackMappings.map((m, idx) => {
                              const chRms = testChannelLevels[m.channelIndex] ?? 0;
                              const isGuestSlot = m.enabled && !(m.role === 'self' && form.hasHost);
                              const currentGuestOrder = isGuestSlot ? guestOrder++ : 0;
                              const defaultSpeakerLabel = resolveTrackDisplaySpeakerName(
                                { ...m, speakerName: '' },
                                currentGuestOrder,
                                {
                                  hasHost: form.hasHost,
                                  selfName: form.selfName,
                                  counterpartNames: parsedGuests,
                                }
                              );
                              return (
                                <div
                                  key={m.channelIndex}
                                  className={`flex flex-col gap-1.5 p-2 rounded-lg border text-xs ${
                                    m.enabled
                                      ? 'border-zinc-700/80 bg-zinc-950/80 text-zinc-200'
                                      : 'border-zinc-800/60 bg-zinc-950/30 text-zinc-500 opacity-70'
                                  }`}
                                >
                                  <div className="flex items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={m.enabled}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        applyDialogueTrackMappingsUpdate((prev) =>
                                          prev.map((item, i) =>
                                            i === idx ? { ...item, enabled: checked } : item
                                          )
                                        );
                                      }}
                                      className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-0 shrink-0"
                                    />
                                    <span className="truncate font-mono text-[11px] font-medium text-zinc-300">
                                      {m.channelLabel}
                                    </span>
                                    <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden min-w-8">
                                      <div
                                        className="h-full bg-emerald-400 transition-all duration-75"
                                        style={{ width: `${rmsToMeterPercent(chRms)}%` }}
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      disabled={!m.enabled}
                                      onClick={() => {
                                        setTrackMappings((prev) =>
                                          prev.map((item, i) =>
                                            i === idx
                                              ? {
                                                  ...item,
                                                  role: item.role === 'self' ? 'counterpart' : 'self',
                                                }
                                              : item
                                          )
                                        );
                                      }}
                                      className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer shrink-0 ${
                                        m.role === 'self'
                                          ? 'border-blue-500/40 bg-blue-500/15 text-blue-300'
                                          : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                                      }`}
                                    >
                                      {m.role === 'self' ? '主控' : '嘉宾'}
                                    </button>
                                  </div>
                                  <input
                                    type="text"
                                    disabled={!m.enabled}
                                    value={m.speakerName}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setTrackMappings((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, speakerName: val } : item
                                        )
                                      );
                                    }}
                                    placeholder={`发言人名称（默认 ${defaultSpeakerLabel}）`}
                                    className="w-full h-7 px-2 rounded bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500 disabled:opacity-50"
                                  />
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-zinc-800/70 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-zinc-300">识别引擎</h3>
                  <div className="flex items-center gap-3">
                    {localModelsReady === false && (
                      <button
                        type="button"
                        onClick={onOpenDepGuide}
                        className="text-xs text-blue-400 hover:underline cursor-pointer"
                      >
                        打开依赖向导
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onOpenAiPlatform}
                      className="text-xs text-blue-400 hover:underline cursor-pointer"
                    >
                      配置 AI 平台
                    </button>
                  </div>
                </div>

                {/* 识别引擎与状态提示：默认均开启本地快显，选择是否加云端精修 */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-zinc-300">实时语音识别引擎</span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300">
                        默认本地 SenseVoice 快显
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center bg-zinc-900 p-0.5 rounded-lg border border-zinc-800">
                      {(
                        [
                          { id: 'hybrid', label: '本地快显 + 云端精修 (推荐)' },
                          { id: 'local', label: '仅本地快显 (0 消耗)' },
                        ] as const
                      ).map((eng) => (
                        <button
                          key={eng.id}
                          type="button"
                          onClick={() => {
                            if (
                              eng.id === 'hybrid' &&
                              !canUseModuleFeature(entitlements, 'hybrid_live_asr')
                            ) {
                              const msg =
                                '「本地快显+云端精修实时识别」为 Pro 创作版及以上专属功能';
                              onNotify(`🔒 ${msg}`);
                              onRequestUpgrade?.(msg, 'plans');
                              return;
                            }
                            setForm((f) => ({ ...f, asrEngine: eng.id }));
                          }}
                          className={`px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer ${
                            form.asrEngine === eng.id
                              ? 'bg-blue-600 text-white'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {eng.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {form.asrEngine === 'hybrid' && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-zinc-400">云端精修通道</span>
                        <div className="flex items-center bg-zinc-900 p-0.5 rounded-lg border border-zinc-800">
                          {(
                            [
                              { id: 'auto', label: '自动优选' },
                              { id: 'xfyun', label: '讯飞云端' },
                              { id: 'volcengine_doubao', label: '火山云端' },
                            ] as const
                          ).map((prov) => (
                            <button
                              key={prov.id}
                              type="button"
                              onClick={() =>
                                setForm((f) => ({ ...f, cloudRefineProvider: prov.id }))
                              }
                              className={`px-2 py-0.5 rounded text-[11px] font-medium transition cursor-pointer ${
                                form.cloudRefineProvider === prov.id
                                  ? 'bg-emerald-600 text-white'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {prov.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {form.cloudRefineProvider === 'xfyun' && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-[11px] text-indigo-200 flex items-center gap-1.5">
                          <Fingerprint className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          <span>
                            已自动复用声纹库中 {loadCachedXfyunVoiceprints().length} 位发言人特征
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-1.5 border-t border-zinc-800/80">
                    <label className="flex items-start gap-2 text-xs text-zinc-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.enableStreamCorrection}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, enableStreamCorrection: e.target.checked }))
                        }
                        className="mt-0.5 rounded border-zinc-600 bg-zinc-900 text-cyan-500 shrink-0"
                      />
                      <span className="leading-snug">
                        启用云端流式辅助纠正
                        <span className="block text-[11px] text-zinc-400 mt-0.5">
                          本地模型秒出字 + 云端大模型后台流式纠正错别字与热词
                        </span>
                      </span>
                    </label>
                  </div>

                  {!isListenForm && (
                    <div className="space-y-1.5 pt-1.5 border-t border-zinc-800/80">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-300">发言人分析方式</span>
                        <div className="flex items-center bg-zinc-900 p-0.5 rounded-lg border border-zinc-800">
                          {(
                            [
                              { id: 'hybrid', label: '声纹 + 内容（推荐）' },
                              { id: 'voiceprint', label: '仅声纹' },
                              { id: 'content', label: '内容优先' },
                            ] as const
                          ).map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => setForm((f) => ({ ...f, speakerAnalysisMode: m.id }))}
                              className={`px-2.5 py-1 rounded text-xs font-medium transition cursor-pointer ${
                                form.speakerAnalysisMode === m.id
                                  ? 'bg-emerald-600 text-white'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        结合声纹特征与对话上下文（问答逻辑、称呼点名、角色视角）辨别与纠偏发言人，并推断身份姓名
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 border-t border-zinc-800/80 text-[11px]">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        hasVolcCreds
                          ? 'text-emerald-400'
                          : volcBackendConfigured === null
                            ? 'text-zinc-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {hasLocalVolcCreds
                        ? '✓ 火山凭证已配置'
                        : volcBackendConfigured === true
                          ? '✓ 火山云端托管已就绪'
                          : volcBackendConfigured === null
                            ? '… 检测火山云端状态'
                            : '○ 未配置火山凭证'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 ${
                        localModelsReady === true
                          ? 'text-emerald-400'
                          : localModelsReady === false
                            ? 'text-amber-400'
                            : 'text-zinc-400'
                      }`}
                    >
                      {localModelsReady === true
                        ? '✓ 本地 SenseVoice 模型就绪'
                        : localModelsReady === false
                          ? '○ 本地模型未下载'
                          : '… 检测本地模型'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 ${
                        hasLlmCreds ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {hasLlmCreds ? '✓ 大模型 AI 洞察已启用' : '○ 未配置大模型 Key（仅转写）'}
                    </span>
                  </div>
                </div>

                {/* 高级选项折叠 */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="text-xs text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    <span>{showAdvanced ? '收起高级选项' : '高级选项（流式 Resource ID 等）'}</span>
                  </button>
                  {showAdvanced && (
                    <div className="mt-2 p-3 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                      <div className="space-y-1">
                        <label className="text-xs text-zinc-400">
                          火山流式 Resource ID（留空则依次尝试 volc.bigasr.sauc.duration / volc.seedasr.sauc.duration）
                        </label>
                        <input
                          type="text"
                          value={form.volcStreamResourceId}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, volcStreamResourceId: e.target.value }))
                          }
                          placeholder="volc.bigasr.sauc.duration"
                          className="w-full h-9 px-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 font-mono focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>
                  )}
                </div>

              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-zinc-800">
            <div className="flex items-center gap-2">
              <input
                ref={reportFileInputRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleWebReportFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => void handleOpenReportFile()}
                className="px-3.5 py-2 rounded-xl border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <FolderOpen className="w-3.5 h-3.5 text-blue-400" />
                <span>打开已有录音/报告</span>
              </button>
            </div>

            <div className="flex items-center gap-3">
              {!canStart && (
                <span className="text-xs text-amber-400">
                  当前所选识别引擎缺少凭证或本地模型，请先配置后再开始
                </span>
              )}
              <button
                type="button"
                disabled={!canStart}
                onClick={() => void handleStartRecording()}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center gap-2 shadow-lg cursor-pointer transition"
              >
                <Mic className="w-4 h-4" />
                <span>开始录制</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---------------- 2. FATAL ERROR (NO UTTERANCES) ----------------
  if (snap.phase === 'error' && snap.utterances.length === 0) {
    const isListenSummary = snap.scenario === 'listen';
    return (
      <div className="flex-1 min-w-0 h-full overflow-y-auto bg-zinc-950 p-6 flex items-start justify-center">
        <div className="w-full max-w-3xl rounded-2xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-2xl space-y-5 my-auto">
          <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {snap.phase === 'error' ? (
                  <AlertTriangle className="w-5 h-5 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                )}
                <h2 className="text-base font-bold text-zinc-100">
                  {snap.phase === 'error' ? '录制异常中断' : '录制已结束'} · {snap.title}
                </h2>
              </div>
              <p className="text-xs text-zinc-400">
                时长 {formatLiveMmSs(snap.elapsedMs)} · 共 {snap.utterances.length} 段发言
              </p>
              {snap.outputDir && (
                <p className="text-[11px] text-zinc-500 font-mono break-all">
                  保存目录：{snap.outputDir}
                </p>
              )}
              {snap.minutesPath && (
                <p className="text-[11px] text-emerald-400 font-mono break-all">
                  已自动保存纪要：{snap.minutesPath}
                </p>
              )}
              {snap.projectFilePath && (
                <p className="text-[11px] text-teal-400 font-mono break-all">
                  已同步保存剪辑工程：{snap.projectFilePath}
                </p>
              )}
              {snap.srtPath && (
                <p className="text-[11px] text-blue-400 font-mono break-all">
                  已同步保存字幕文件：{snap.srtPath}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={resetForNewRecording}
              className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>新建录制</span>
            </button>
          </div>

          {snap.errorMessage && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {snap.errorMessage}
            </div>
          )}

          {snap.finalSummary ? (
            <div className="space-y-4">
              {snap.finalSummary.overview && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-1.5">
                  <h3 className="text-xs font-semibold text-zinc-300">全场总结</h3>
                  <p className="text-xs text-zinc-200 leading-relaxed">
                    {snap.finalSummary.overview}
                  </p>
                </div>
              )}

              {snap.finalSummary.keyTakeaways.length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-zinc-300">
                    {isListenSummary ? '关键收获' : '关键要点'}
                  </h3>
                  <ul className="space-y-1 text-xs text-zinc-200 list-disc pl-4">
                    {snap.finalSummary.keyTakeaways.map((k, i) => (
                      <li key={i}>{k}</li>
                    ))}
                  </ul>
                </div>
              )}

              {snap.finalSummary.nextSteps.length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-zinc-300">
                    {isListenSummary ? '延伸思考与行动' : '下一步行动'}
                  </h3>
                  <ul className="space-y-1 text-xs text-emerald-300 list-disc pl-4">
                    {snap.finalSummary.nextSteps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            snap.keyPoints.length > 0 && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-2">
                <h3 className="text-xs font-semibold text-zinc-300">过程关键要点</h3>
                <ul className="space-y-1 text-xs text-zinc-200 list-disc pl-4">
                  {snap.keyPoints.map((k, i) => (
                    <li key={i}>{k}</li>
                  ))}
                </ul>
              </div>
            )
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              className="px-4 py-2 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              <span>复制纪要</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportMarkdown()}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出纪要 Markdown</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------------- 3. RECORDING / PAUSED / STARTING / STOPPING ----------------
  const scenarioCaps = getLiveScenarioCapabilities(snap.scenario, {
    captureAudience: snap.prep?.captureAudience,
  });
  const isListenMode = snap.scenario === 'listen';
  const handleRequestInsightClick = () => {
    if (snap.llmStatus === 'disabled') {
      onNotify(snap.llmMessage || '当前未启用云端 AI 大模型，无法生成建议');
      return;
    }
    if (snap.llmStatus === 'thinking') {
      return;
    }
    if (snap.utterances.length === 0) {
      onNotify('暂无已定稿的对话内容，请先说话后再生成建议');
      return;
    }
    const sent = requestLiveInsight();
    if (!sent) {
      onNotify('当前未处于实时录制连接中，无法生成建议');
    }
  };
  const activeQuestions = snap.questions.filter((q) => q.status === 'new');
  const latestQuestions = activeQuestions.filter((q) => q.isLatest !== false);
  const historyPendingQuestions = activeQuestions.filter((q) => q.isLatest === false);
  const adoptedQuestions = snap.questions.filter((q) => q.status === 'adopted');
  const engineLabel =
    snap.asrEngine === 'local_hybrid'
      ? snap.prep?.cloudRefineProvider === 'xfyun'
        ? '本地快显 + 讯飞精修'
        : snap.prep?.cloudRefineProvider === 'volcengine_doubao'
          ? '本地快显 + 火山精修'
          : '本地快显 + 云端精修'
      : snap.asrEngine === 'local_sensevoice'
        ? '纯本地快显'
        : snap.asrEngine === 'volcengine_sauc_bigmodel'
          ? '火山云端'
          : snap.asrEngine === 'xfyun_iat'
            ? '讯飞云端'
            : '准备中';
  const modeBadge =
    snap.scenario === 'listen'
      ? snap.prep?.captureAudience !== false
        ? '演讲 · 主讲+提问分离'
        : '演讲 · 单主讲人'
      : snap.scenario === 'dialogue'
        ? `${snap.prep?.hasHost === false ? '播客 · 无主持' : '播客 · 有主持'} · ${snap.speakers.length}人`
        : snap.scenario === 'chat'
          ? `讨论 · ${snap.prep?.chatParticipantMode === 'fixed' ? '固定' : '自由'}${snap.speakers.length}人`
          : snap.scenario === 'diary'
            ? '声音日记 · AI 搭档陪伴'
            : `采访 · 1问${Math.max(1, snap.speakers.length - 1)}答`;

  return (
    <div className="relative flex-1 min-w-0 h-full flex flex-col bg-zinc-950 overflow-hidden">
      {/* 停止收尾遮罩 */}
      {snap.phase === 'stopping' && (
        <div className="absolute inset-0 z-40 bg-zinc-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 px-6 py-5 flex flex-col items-center gap-3 shadow-2xl max-w-sm w-full text-center">
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 text-blue-400 animate-spin shrink-0" />
              <span className="text-sm font-medium text-zinc-100">
                {snap.stoppingMessage || '正在封存录音文件并收尾会话…'}
              </span>
            </div>
            <div className="text-[11px] text-zinc-400">
              {snap.audioSavedOnStop
                ? '录音文件已安全保存'
                : '正在封装音频文件'}
              {stoppingElapsedSec > 0 ? ` · 已等待 ${stoppingElapsedSec}s` : ''}
            </div>
            {(snap.audioSavedOnStop || stoppingElapsedSec >= 3) && (
              <button
                type="button"
                onClick={() => void forceFinishStopLiveSession()}
                className="mt-1 px-3.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer transition"
              >
                跳过总结，立即完成
              </button>
            )}
          </div>
        </div>
      )}

      {/* 顶部控制条 */}
      {(() => {
        const isReviewMode = snap.phase === 'stopped' || snap.phase === 'error';
        const activeAudioPath = auditionTrackPath || snap.wavPath;
        const wavUrl = activeAudioPath
          ? buildPodAudioUrl(activeAudioPath, isTauriRuntime())
          : undefined;
        const effectiveDurationMs =
          audioDurationMs > 0 ? audioDurationMs : snap.elapsedMs;
        const goldenCount = isPodcastSession ? (snap.goldenQuotes ?? []).length : 0;
        const trackChoices =
          snap.trackFiles && snap.trackFiles.length > 0
            ? snap.trackFiles.map((tf) => ({
                path: tf.filePath,
                label: `${tf.speakerName} (${tf.channelLabel})`,
              }))
            : Object.entries(snap.trackWavPaths ?? {}).map(([ch, fp]) => ({
                path: fp,
                label: `音轨 ${Number(ch) + 1}`,
              }));

        return (
          <div className="shrink-0 min-h-12 px-4 py-1.5 border-b border-zinc-800 bg-zinc-900/90 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-3 min-w-0">
              {isReviewMode ? (
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border shrink-0 ${
                    snap.phase === 'error'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                  }`}
                >
                  {snap.phase === 'error' ? (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>{snap.phase === 'error' ? '异常中断 · 回看' : '已保存 · 回看报告'}</span>
                  <span className="font-mono">{formatLiveMmSs(snap.elapsedMs)}</span>
                </span>
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border shrink-0 ${
                      snap.phase === 'starting'
                        ? 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                        : snap.phase === 'paused'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                          : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                    }`}
                  >
                    {snap.phase === 'starting' ? (
                      <Loader2 className="w-3 h-3 animate-spin text-blue-400" />
                    ) : (
                      <span
                        className={`w-2 h-2 rounded-full ${
                          snap.phase === 'paused' ? 'bg-amber-400' : 'bg-rose-500 animate-pulse'
                        }`}
                      />
                    )}
                    <span>
                      {snap.phase === 'starting'
                        ? '正在启动麦克风…'
                        : snap.phase === 'paused'
                          ? '已暂停'
                          : 'REC'}
                    </span>
                    {snap.phase !== 'starting' && (
                      <span className="font-mono tabular-nums">{formatLiveMmSs(snap.elapsedMs)}</span>
                    )}
                  </span>

                  {/* 音量条（固定宽度 + scaleX 防止布局跳动） */}
                  <div className="w-20 h-2 rounded-full bg-zinc-800 overflow-hidden shrink-0" title="麦克风输入电平">
                    <div
                      className="w-full h-full bg-emerald-400 origin-left transition-transform duration-75"
                      style={{
                        transform: `scaleX(${Math.min(1, Math.max(0.02, micLevel * 4.5)).toFixed(3)})`,
                      }}
                    />
                  </div>
                </>
              )}

              <span className="text-xs font-medium text-zinc-200 truncate max-w-[220px]" title={snap.title}>
                {snap.title}
              </span>
            </div>

            {/* 回看模式音频播放器 */}
            {isReviewMode && wavUrl && (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-xl border border-zinc-800 bg-zinc-950/80">
                <audio
                  ref={audioRef}
                  src={wavUrl}
                  onPlay={() => setIsPlayingAudio(true)}
                  onPause={() => setIsPlayingAudio(false)}
                  onEnded={() => setIsPlayingAudio(false)}
                  onTimeUpdate={(e) => {
                    setAudioCurrentMs(Math.round(e.currentTarget.currentTime * 1000));
                  }}
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) {
                      setAudioDurationMs(Math.round(dur * 1000));
                    }
                    e.currentTarget.playbackRate = playbackRate;
                  }}
                />
                <button
                  type="button"
                  onClick={handleTogglePlayAudio}
                  className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer shrink-0"
                  title={isPlayingAudio ? '暂停录音' : '播放录音'}
                >
                  {isPlayingAudio ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5 ml-0.5" />
                  )}
                </button>
                <span className="text-[11px] font-mono text-zinc-300 shrink-0">
                  {formatLiveMmSs(audioCurrentMs)} / {formatLiveMmSs(effectiveDurationMs)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1000, effectiveDurationMs)}
                  value={Math.min(audioCurrentMs, Math.max(1000, effectiveDurationMs))}
                  onChange={(e) => {
                    const ms = Number(e.target.value);
                    setAudioCurrentMs(ms);
                    if (audioRef.current) {
                      audioRef.current.currentTime = ms / 1000;
                    }
                  }}
                  className="w-28 sm:w-36 accent-blue-500 cursor-pointer"
                />
                <button
                  type="button"
                  onClick={handleCyclePlaybackRate}
                  className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-mono text-zinc-300 cursor-pointer"
                  title="切换播放倍速"
                >
                  {playbackRate}x
                </button>
                {trackChoices.length > 0 && (
                  <select
                    value={auditionTrackPath ?? ''}
                    onChange={(e) => {
                      const nextPath = e.target.value || null;
                      const prevTime = audioRef.current?.currentTime ?? 0;
                      const wasPlaying = audioRef.current && !audioRef.current.paused;
                      setAuditionTrackPath(nextPath);
                      window.setTimeout(() => {
                        if (audioRef.current) {
                          audioRef.current.currentTime = prevTime;
                          if (wasPlaying) void audioRef.current.play().catch(() => {});
                        }
                      }, 80);
                    }}
                    className="h-6 pl-2 pr-5 rounded bg-zinc-900 border border-zinc-700 text-[10.5px] text-zinc-200 cursor-pointer"
                    title="切换试听混音参考或独立单轨音频"
                  >
                    <option value="">混音参考</option>
                    {trackChoices.map((tc) => (
                      <option key={tc.path} value={tc.path}>
                        单轨：{tc.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              <span className="px-2 py-0.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
                {modeBadge}
              </span>

              {!isReviewMode ? (
                <>
                  {(() => {
                    const canSwitchLiveAsr =
                      snap.phase === 'starting' ||
                      snap.phase === 'recording' ||
                      snap.phase === 'paused';
                    const curAsrMode: LiveAsrEngineMode =
                      snap.prep?.asrEngine ??
                      (snap.asrEngine === 'local_sensevoice' ? 'local' : 'hybrid');
                    const curRefineProvider: LiveCloudRefineProvider =
                      snap.prep?.cloudRefineProvider ?? 'auto';
                    const asrChoices: Array<{
                      id: LiveAsrEngineMode;
                      refine: LiveCloudRefineProvider;
                      label: string;
                      sub: string;
                    }> = [
                      {
                        id: 'hybrid',
                        refine: 'auto',
                        label: '本地快显 + 云端精修（自动）',
                        sub: 'SenseVoice 毫秒上屏 + 自动优选云端精修',
                      },
                      {
                        id: 'hybrid',
                        refine: 'xfyun',
                        label: '本地快显 + 讯飞精修',
                        sub: 'SenseVoice 毫秒上屏 + 科大讯飞云端精修',
                      },
                      {
                        id: 'hybrid',
                        refine: 'volcengine_doubao',
                        label: '本地快显 + 火山精修',
                        sub: 'SenseVoice 毫秒上屏 + 火山豆包云端精修',
                      },
                      {
                        id: 'local',
                        refine: 'auto',
                        label: '纯本地快显（无云端精修）',
                        sub: 'SenseVoice 毫秒上屏，0 云端消耗',
                      },
                    ];

                    return (
                      <div ref={liveAsrMenuRef} className="relative">
                        <button
                          type="button"
                          onClick={() => {
                            if (canSwitchLiveAsr) {
                              setShowLiveAsrMenu((v) => !v);
                              setShowLiveAiMenu(false);
                            }
                          }}
                          title={
                            canSwitchLiveAsr
                              ? '点击切换录制时的语音识别引擎（含云端/本地）'
                              : undefined
                          }
                          className={`px-2 py-0.5 rounded-md bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 inline-flex items-center gap-1 transition ${
                            canSwitchLiveAsr
                              ? 'hover:bg-zinc-700/80 hover:border-zinc-600 cursor-pointer'
                              : ''
                          }`}
                        >
                          <span>引擎：{engineLabel}</span>
                          {canSwitchLiveAsr && (
                            <ChevronDown
                              className={`w-3 h-3 text-zinc-400 transition-transform ${
                                showLiveAsrMenu ? 'rotate-180' : ''
                              }`}
                            />
                          )}
                        </button>

                        {showLiveAsrMenu && canSwitchLiveAsr && (
                          <div className="absolute right-0 mt-1.5 w-64 rounded-xl border border-zinc-700 bg-zinc-900/95 backdrop-blur shadow-2xl z-50 py-1.5 text-[11px]">
                            <div className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 flex items-center justify-between">
                              <span>切换语音识别引擎</span>
                              <span className="text-zinc-500">实时生效</span>
                            </div>
                            <div className="py-0.5">
                              {asrChoices.map((ch) => {
                                const isActive =
                                  ch.id === 'local'
                                    ? curAsrMode === 'local'
                                    : curAsrMode !== 'local' && curRefineProvider === ch.refine;
                                return (
                                  <button
                                    key={`${ch.id}_${ch.refine}`}
                                    type="button"
                                    onClick={() => {
                                      if (
                                        ch.id === 'hybrid' &&
                                        !canUseModuleFeature(entitlements, 'hybrid_live_asr')
                                      ) {
                                        const msg =
                                          '「本地快显+云端精修实时识别」为 Pro 创作版及以上专属功能';
                                        onNotify(`🔒 ${msg}`);
                                        onRequestUpgrade?.(msg, 'plans');
                                        return;
                                      }
                                      switchLiveAsrEngine(ch.id, ch.refine);
                                      setShowLiveAsrMenu(false);
                                      onNotify(`已切换识别引擎为「${ch.label}」`);
                                    }}
                                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer transition ${
                                      isActive
                                        ? 'bg-blue-500/15 text-blue-200'
                                        : 'text-zinc-200 hover:bg-zinc-800/90'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <div className="font-medium truncate">{ch.label}</div>
                                      <div className="text-[10px] text-zinc-400 truncate">
                                        {ch.sub}
                                      </div>
                                    </div>
                                    {isActive && (
                                      <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <span
                    title={snap.asrMessage ?? undefined}
                    className={`px-2 py-0.5 rounded-md border text-[11px] ${
                      snap.asrStatus === 'connected'
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                        : snap.asrStatus === 'error'
                          ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                          : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                    }`}
                  >
                    ASR: {snap.asrStatus}
                  </span>

                  {(() => {
                    const aiCfg =
                      getCachedAiPlatformConfig() ?? createDefaultAiPlatformConfig();
                    const curProvider = aiCfg.routing.analysisProvider;
                    const customGw = (aiCfg.customGateways ?? []).find(
                      (g) => g.id === curProvider
                    );
                    const curProviderLabel =
                      curProvider === 'local_only'
                        ? '纯本地'
                        : curProvider === 'deepseek'
                          ? 'DeepSeek'
                          : curProvider === 'gemini'
                            ? 'Gemini'
                            : curProvider === 'openai'
                              ? 'OpenAI'
                              : customGw?.name || '自定义';
                    const aiStatusLabel =
                      snap.llmStatus === 'thinking'
                        ? '分析中'
                        : snap.llmStatus === 'disabled'
                          ? '未启用'
                          : snap.llmStatus === 'error'
                            ? '异常'
                            : '就绪';
                    const canSwitchLiveAi =
                      snap.phase === 'starting' ||
                      snap.phase === 'recording' ||
                      snap.phase === 'paused';
                    const builtinChoices: Array<{
                      id: LlmFeatureProvider;
                      label: string;
                      sub: string;
                    }> = [
                      {
                        id: 'deepseek',
                        label: 'DeepSeek',
                        sub: aiCfg.providers.deepseek.model || 'deepseek-chat',
                      },
                      {
                        id: 'gemini',
                        label: 'Google Gemini',
                        sub: aiCfg.providers.gemini.model || 'gemini-2.5-flash',
                      },
                      {
                        id: 'openai',
                        label: 'OpenAI',
                        sub: aiCfg.providers.openai.model || 'gpt-4o-mini',
                      },
                    ];
                    const customChoices = (aiCfg.customGateways ?? []).map((gw) => ({
                      id: gw.id as LlmFeatureProvider,
                      label: gw.name,
                      sub: gw.model || gw.type,
                    }));
                    const allChoices: Array<{
                      id: LlmFeatureProvider;
                      label: string;
                      sub: string;
                    }> = [
                      ...builtinChoices,
                      ...customChoices,
                      {
                        id: 'local_only',
                        label: '纯本地模式',
                        sub: '关闭云端大模型，仅保留实时转写',
                      },
                    ];

                    return (
                      <div ref={liveAiMenuRef} className="relative" data-ai-ver={liveAiVersion}>
                        <button
                          type="button"
                          onClick={() => {
                            if (canSwitchLiveAi) {
                              setShowLiveAiMenu((v) => !v);
                            } else {
                              onOpenAiPlatform();
                            }
                          }}
                          title={
                            snap.llmMessage ||
                            (canSwitchLiveAi
                              ? '点击切换录制时的后端 AI 服务'
                              : '点击打开 AI 平台配置')
                          }
                          className={`px-2 py-0.5 rounded-md border text-[11px] inline-flex items-center gap-1 cursor-pointer transition ${
                            snap.llmStatus === 'error'
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-200 hover:bg-rose-500/25'
                              : snap.llmStatus === 'disabled'
                                ? 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:border-zinc-600'
                                : 'bg-zinc-800 border-zinc-700 text-zinc-200 hover:bg-zinc-700/80 hover:border-zinc-600'
                          }`}
                        >
                          {snap.llmStatus === 'thinking' ? (
                            <Loader2 className="w-3 h-3 animate-spin text-blue-400" />
                          ) : (
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                snap.llmStatus === 'error'
                                  ? 'bg-rose-400'
                                  : snap.llmStatus === 'disabled'
                                    ? 'bg-zinc-500'
                                    : 'bg-emerald-400'
                              }`}
                            />
                          )}
                          <span>
                            AI: {curProviderLabel} · {aiStatusLabel}
                          </span>
                          {canSwitchLiveAi && (
                            <ChevronDown
                              className={`w-3 h-3 text-zinc-400 transition-transform ${
                                showLiveAiMenu ? 'rotate-180' : ''
                              }`}
                            />
                          )}
                        </button>

                        {showLiveAiMenu && canSwitchLiveAi && (
                          <div className="absolute right-0 mt-1.5 w-64 rounded-xl border border-zinc-700 bg-zinc-900/95 backdrop-blur shadow-2xl z-50 py-1.5 text-[11px]">
                            <div className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 flex items-center justify-between">
                              <span>切换录制后端 AI 服务</span>
                              <span className="text-zinc-500">实时生效</span>
                            </div>
                            <div className="max-h-60 overflow-y-auto py-0.5">
                              {allChoices.map((ch) => {
                                const isActive = curProvider === ch.id;
                                return (
                                  <button
                                    key={ch.id}
                                    type="button"
                                    onClick={() => {
                                      const res = updateLiveLlmService(ch.id);
                                      setLiveAiVersion((v) => v + 1);
                                      setShowLiveAiMenu(false);
                                      if (res.isLocalOnly) {
                                        onNotify('已切换为纯本地模式（关闭云端 AI 分析与纠错）');
                                      } else {
                                        onNotify(`已切换录制后端 AI 服务为「${ch.label}」`);
                                      }
                                    }}
                                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer transition ${
                                      isActive
                                        ? 'bg-blue-500/15 text-blue-200'
                                        : 'text-zinc-200 hover:bg-zinc-800/90'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <div className="font-medium truncate">{ch.label}</div>
                                      <div className="text-[10px] text-zinc-400 truncate">
                                        {ch.sub}
                                      </div>
                                    </div>
                                    {isActive && (
                                      <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="border-t border-zinc-800 mt-1 pt-1 px-1.5 flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  const res = updateLiveLlmService();
                                  setLiveAiVersion((v) => v + 1);
                                  setShowLiveAiMenu(false);
                                  onNotify(
                                    res.isLocalOnly
                                      ? '已同步全局 AI 配置（纯本地模式）'
                                      : '已同步最新全局 AI 平台配置到当前录制'
                                  );
                                }}
                                className="flex-1 px-2 py-1 rounded-md hover:bg-zinc-800 text-zinc-300 text-[10.5px] inline-flex items-center justify-center gap-1 cursor-pointer"
                                title="若刚在全局配置中修改了密钥或模型，点击立即同步到当前录制"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>同步配置</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setShowLiveAiMenu(false);
                                  onOpenAiPlatform();
                                }}
                                className="flex-1 px-2 py-1 rounded-md hover:bg-zinc-800 text-cyan-300 text-[10.5px] inline-flex items-center justify-center gap-1 cursor-pointer"
                              >
                                <Settings2 className="w-3 h-3" />
                                <span>平台配置…</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {snap.phase === 'recording' ? (
                    <button
                      type="button"
                      onClick={pauseLiveSession}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>暂停</span>
                    </button>
                  ) : snap.phase === 'paused' ? (
                    <button
                      type="button"
                      onClick={resumeLiveSession}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>继续</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => void stopLiveSession()}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>结束</span>
                  </button>
                </>
              ) : (
                <>
                  {onImportLiveSessionToEditor &&
                    buildTrackInputsFromLiveSession(snap).length > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={importingTarget !== null}
                          onClick={() => handleImportToWorkspace('transcript')}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer shadow"
                          title="将录音音频与逐字稿导入项目并直接进入文稿视图"
                        >
                          {importingTarget === 'transcript' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FileText className="w-3.5 h-3.5" />
                          )}
                          <span>进入文稿</span>
                        </button>
                        <button
                          type="button"
                          disabled={importingTarget !== null}
                          onClick={() => handleImportToWorkspace('multitrack')}
                          className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer shadow"
                          title={
                            isPodcastSession
                              ? '将独立分轨音频、重说剪辑、口语词标记与金句直接导入主剪辑台精剪'
                              : '将录音音频与逐字稿直接导入主剪辑台精剪'
                          }
                        >
                          {importingTarget === 'multitrack' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Scissors className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {snap.captureMode === 'multitrack' ? '导入多轨剪辑台' : '导入剪辑台'}
                          </span>
                        </button>
                      </>
                    )}
                  {isTauriRuntime() && snap.outputDir && (
                    <button
                      type="button"
                      disabled={savingReport}
                      onClick={() => {
                        if (savingReport) return;
                        setSavingReport(true);
                        void saveLiveReportAndMinutes(snap)
                          .then((res) => {
                            onRecentProjectsChanged?.();
                            const extras: string[] = [];
                            if (res.projectFilePath) {
                              extras.push(`工程 ${res.projectFilePath.split(/[/\\]/).pop()}`);
                            }
                            if (res.srtPath) {
                              extras.push(`字幕 ${res.srtPath.split(/[/\\]/).pop()}`);
                            }
                            const extraText = extras.length > 0 ? `（含 ${extras.join('、')}）` : '';
                            onNotify(
                              `已保存${isPodcastSession ? '工程与报告' : '报告与纪要'}：${res.reportPath || res.minutesPath || snap.outputDir}${extraText}`
                            );
                          })
                          .catch((err) => {
                            onNotify(
                              `保存失败：${err instanceof Error ? err.message : String(err)}`
                            );
                          })
                          .finally(() => {
                            setSavingReport(false);
                          });
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-60 border border-emerald-500/40 text-xs font-medium text-emerald-200 inline-flex items-center gap-1 cursor-pointer"
                      title={snap.reportPath ?? snap.outputDir ?? undefined}
                    >
                      {savingReport ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileText className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {savingReport
                          ? '保存中…'
                          : isPodcastSession
                            ? '保存工程与报告'
                            : '保存报告'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown()}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    <span>复制纪要</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportMarkdown()}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出纪要</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetForNewRecording}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>新建录制</span>
                  </button>
                  {onReturnToWelcome && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowCompleteModal(false);
                        resetForNewRecording();
                        onReturnToWelcome();
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>返回欢迎页</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })()}

      {/* 回退/非致命通知横幅 */}
      {snap.engineNotice && (
        <div className="shrink-0 px-4 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-xs text-amber-200 flex items-center justify-between gap-2">
          <span>{snap.engineNotice}</span>
          <button
            type="button"
            onClick={dismissLiveEngineNotice}
            className="p-0.5 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 多路麦克风实时状态条（多轨/多麦模式可见） */}
      {snap.captureMode === 'multitrack' &&
        snap.trackMappings &&
        snap.trackMappings.length > 0 &&
        snap.phase !== 'stopped' && (
          <div className="shrink-0 px-4 py-1.5 border-b border-zinc-800/80 bg-zinc-900/55 flex flex-wrap items-center gap-2">
            <span className="text-[10.5px] font-semibold text-teal-300 shrink-0">
              多轨通道监控
            </span>
            {snap.trackMappings
              .filter((m) => m.enabled)
              .map((m) => {
                const rms = liveChannelLevels[m.channelIndex] ?? 0;
                const isDom = liveTrackStatus.dominantChannel === m.channelIndex;
                const isActive = liveTrackStatus.activeChannels.includes(m.channelIndex);
                const isBleed = liveTrackStatus.bleedChannels.includes(m.channelIndex);
                const isLowLevel =
                  !isActive &&
                  !isBleed &&
                  (liveTrackStatus.lowLevelChannels.includes(m.channelIndex) ||
                    (rms > 0.0015 && rms < 0.015));
                const isOverlap = !isDom && isActive && liveTrackStatus.activeChannels.length > 1;
                const isEditing = editingLiveTrackCh === m.channelIndex;
                const spkName =
                  snap.speakers.find((s) => s.id === m.speakerId)?.name ||
                  m.speakerName ||
                  m.channelLabel;
                const trackFile = snap.trackFiles?.find(
                  (tf) => tf.channelIndex === m.channelIndex
                );
                return (
                  <div
                    key={m.channelIndex}
                    title={
                      isLowLevel
                        ? '低电平内容已弱化，不进行文字转录'
                        : isBleed
                          ? '检测到串音已抑制，不进行文字转录'
                          : undefined
                    }
                    className={`relative w-[240px] shrink-0 flex items-center gap-2 px-2 py-1 rounded-lg border text-[11px] transition-colors ${
                      isDom
                        ? 'border-emerald-500/60 bg-emerald-950/40 text-emerald-100'
                        : isOverlap
                          ? 'border-cyan-500/50 bg-cyan-950/30 text-cyan-100'
                          : isBleed
                            ? 'border-amber-500/40 bg-amber-950/20 text-amber-200'
                            : isLowLevel
                              ? 'border-zinc-800/70 bg-zinc-950/40 text-zinc-400 opacity-75'
                              : 'border-zinc-800 bg-zinc-950/70 text-zinc-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setEditingLiveTrackCh(isEditing ? null : m.channelIndex)
                      }
                      className="inline-flex items-center gap-1.5 cursor-pointer min-w-0 flex-1"
                      title="点击现场切换该音轨对应的发言人"
                    >
                      <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                        {m.channelLabel}
                      </span>
                      <span className="font-semibold truncate">{spkName}</span>
                    </button>
                    <div className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden shrink-0">
                      <div
                        className={`w-full h-full origin-left transition-transform duration-75 ${
                          isBleed
                            ? 'bg-amber-400/70'
                            : isLowLevel
                              ? 'bg-zinc-500/70'
                              : 'bg-emerald-400'
                        }`}
                        style={{
                          transform: `scaleX(${Math.min(
                            1,
                            Math.max(0.02, rms * (isLowLevel ? 1.5 : 4.5))
                          ).toFixed(3)})`,
                        }}
                      />
                    </div>
                    <span
                      className={`w-12 text-center py-0.2 rounded text-[9.5px] font-medium shrink-0 ${
                        isDom
                          ? 'bg-emerald-500/25 text-emerald-200'
                          : isOverlap
                            ? 'bg-cyan-500/20 text-cyan-200'
                            : isBleed
                              ? 'bg-amber-500/20 text-amber-300'
                              : isLowLevel
                                ? 'bg-zinc-900/60 text-zinc-500'
                                : 'bg-zinc-900/80 text-zinc-500'
                      }`}
                    >
                      {isDom ? '发言中' : isOverlap ? '重叠' : isBleed ? '防串音' : isLowLevel ? '低电平' : '待机'}
                    </span>
                    {trackFile && (
                      <span
                        className="hidden 2xl:inline-flex items-center gap-1 px-1 py-0.2 rounded bg-zinc-900/90 border border-zinc-700/80 text-[9px] font-mono text-zinc-400 max-w-[100px] truncate shrink-0"
                        title={`独立记录文件：${trackFile.filePath}`}
                      >
                        {Math.round(trackFile.sampleRate / 1000)}k
                      </span>
                    )}

                    {isEditing && (
                      <div className="absolute left-0 top-full mt-1 z-30 w-44 rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl p-1 space-y-0.5">
                        <div className="px-2 py-0.5 text-[10px] text-zinc-400">
                          切换 {m.channelLabel} 绑定人
                        </div>
                        {snap.speakers.map((sp) => (
                          <button
                            key={sp.id}
                            type="button"
                            onClick={() => {
                              const next = (snap.trackMappings ?? []).map((tm) =>
                                tm.channelIndex === m.channelIndex
                                  ? {
                                      ...tm,
                                      speakerId: sp.id,
                                      speakerName: sp.name,
                                      role: sp.role,
                                    }
                                  : tm
                              );
                              updateLiveTrackMappings(next);
                              setEditingLiveTrackCh(null);
                              onNotify(`已将 ${m.channelLabel} 切换为「${sp.name}」`);
                            }}
                            className={`w-full text-left px-2 py-1 rounded text-[11px] cursor-pointer flex items-center justify-between ${
                              sp.id === m.speakerId
                                ? 'bg-blue-600/25 text-blue-200'
                                : 'hover:bg-zinc-800 text-zinc-200'
                            }`}
                          >
                            <span className="truncate">{sp.name}</span>
                            {sp.id === m.speakerId && <Check className="w-3 h-3 text-blue-400" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        )}

      {/* 三栏主区域 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左栏：按场景能力矩阵裁剪（声音日记模式下隐藏以聚焦中栏 AI 搭档对话） */}
        {(scenarioCaps.showLeftSpeakerCard || scenarioCaps.showLeftQuestionPanel) && (
        <aside className="w-[330px] xl:w-[350px] shrink-0 border-r border-zinc-800 bg-zinc-900/40 flex flex-col overflow-hidden">
          {/* 左上：讲者/发言人基本情况（支持切换不同人 & 按场景控制新增与合并） */}
          {scenarioCaps.showLeftSpeakerCard && (
          <div
            className={`${
              scenarioCaps.showLeftQuestionPanel
                ? 'max-h-[48%] min-h-[190px] border-b border-zinc-800'
                : 'flex-1 min-h-0'
            } overflow-y-auto p-3.5 space-y-2.5`}
          >
            {(() => {
              const primaryCounterpart =
                snap.speakers.find((s) => s.role === 'counterpart') ?? snap.speakers[0];
              const activeSpeaker =
                snap.speakers.find((s) => s.id === selectedProfileSpeakerId) ??
                primaryCounterpart ??
                snap.speakers[0] ??
                null;
              const activeSpeakerIdx = activeSpeaker
                ? Math.max(0, snap.speakers.findIndex((s) => s.id === activeSpeaker.id))
                : 0;
              const speakerDisplayName =
                activeSpeaker?.name ||
                snap.prep?.counterpartName?.trim() ||
                '待识别';
              const speakerKindLabel =
                activeSpeaker?.speakerKind === 'host'
                  ? '主持人'
                  : activeSpeaker?.speakerKind === 'guest'
                    ? '嘉宾'
                    : activeSpeaker?.speakerKind === 'keynote'
                      ? '主讲人'
                      : activeSpeaker?.speakerKind === 'audience'
                        ? '现场提问'
                        : activeSpeaker?.role === 'self'
                          ? '我方视角'
                          : '对方发言人';
              const spkBgItems = activeSpeaker
                ? snap.profile.background.filter(
                    (b) =>
                      resolveEvidenceSpeakerId(b.speakerId, b.evidenceMs, snap.utterances) ===
                      activeSpeaker.id
                  )
                : snap.profile.background;
              const spkStoryItems = activeSpeaker
                ? snap.profile.stories.filter(
                    (s) =>
                      resolveEvidenceSpeakerId(s.speakerId, s.evidenceMs, snap.utterances) ===
                      activeSpeaker.id
                  )
                : snap.profile.stories;
              const spkVpItems = activeSpeaker
                ? snap.profile.viewpoints.filter(
                    (v) =>
                      resolveEvidenceSpeakerId(v.speakerId, v.evidenceMs, snap.utterances) ===
                      activeSpeaker.id
                  )
                : snap.profile.viewpoints;

              const roleBackground =
                activeSpeaker?.inferredIdentity?.trim() ||
                (activeSpeaker?.role === 'self'
                  ? `${speakerKindLabel}${snap.prep?.selfName ? ` · ${snap.prep.selfName}` : ''}`
                  : activeSpeaker?.id === primaryCounterpart?.id
                    ? snap.prep?.counterpartBackground?.trim() ||
                      spkBgItems[0]?.text ||
                      snap.profile.background[0]?.text ||
                      speakerKindLabel
                    : spkBgItems[0]?.text || speakerKindLabel);
              const dynamicTopicInfo = inferDynamicCurrentTopic(snap);
              const topicLabel = dynamicTopicInfo.topic;

              // 随收听分析动态计算当前选中发言人画像字段
              const targetSpeakerId = activeSpeaker?.id ?? null;
              const speakerAnalytics = computeLiveSpeechAnalytics(snap, targetSpeakerId);
              const speakerShare = speakerAnalytics.speakers.find(
                (s) => s.speakerId === targetSpeakerId
              );
              const isChatMono = snap.scenario === 'chat' && snap.captureMode !== 'multitrack';
              const isActiveSpeakerPinned = Boolean(
                isChatMono && activeSpeaker && snap.pinnedSpeakerId === activeSpeaker.id
              );

              const dynamicFields: Array<{
                key: string;
                label: string;
                value: React.ReactNode;
              }> = [];

              dynamicFields.push({
                key: 'share',
                label: '发言占比',
                value:
                  speakerShare && speakerShare.utteranceCount > 0 ? (
                    <span className="text-zinc-200 font-mono">
                      {speakerShare.sharePct}% · {speakerShare.charCount} 字 ·{' '}
                      {speakerShare.utteranceCount} 段
                    </span>
                  ) : (
                    <span className="text-zinc-500">0% · 暂未发言</span>
                  ),
              });

              dynamicFields.push({
                key: 'pace',
                label: '语速',
                value:
                  speakerAnalytics.pace.overallCpm > 0 ? (
                    <span className="text-zinc-200">
                      <span className="font-mono">{speakerAnalytics.pace.overallCpm}</span> 字/分 ·{' '}
                      <span className="text-blue-300">{speakerAnalytics.pace.paceLabel}</span>
                    </span>
                  ) : (
                    <span className="text-zinc-500">-- 字/分 · 待统计</span>
                  ),
              });

              dynamicFields.push({
                key: 'fillers',
                label: '口癖',
                value:
                  speakerAnalytics.fillers.topWords.length > 0 ? (
                    <span className="text-amber-300">
                      {speakerAnalytics.fillers.topWords
                        .slice(0, 3)
                        .map((w) => `${w.word}×${w.count}`)
                        .join(' · ')}
                      <span className="text-zinc-400 font-mono ml-1.5">
                        ({speakerAnalytics.fillers.perMin}次/分)
                      </span>
                    </span>
                  ) : speakerAnalytics.utteranceCount > 0 ? (
                    <span className="text-emerald-300/90">暂未检出</span>
                  ) : (
                    <span className="text-zinc-500">待统计</span>
                  ),
              });

              dynamicFields.push({
                key: 'pattern',
                label: '表达风格',
                value:
                  speakerAnalytics.utteranceCount >= 1 ? (
                    <span className="text-emerald-300 font-medium">
                      {speakerAnalytics.habits.dominantPattern}
                    </span>
                  ) : (
                    <span className="text-zinc-500">等待发言</span>
                  ),
              });

              const useGlobalCounts =
                snap.speakers.length <= 1 ||
                (spkBgItems.length === 0 && spkStoryItems.length === 0 && spkVpItems.length === 0);
              const dispBgCount = useGlobalCounts ? snap.profile.background.length : spkBgItems.length;
              const dispStoryCount = useGlobalCounts ? snap.profile.stories.length : spkStoryItems.length;
              const dispVpCount = useGlobalCounts ? snap.profile.viewpoints.length : spkVpItems.length;

              if (
                dispVpCount > 0 ||
                dispStoryCount > 0 ||
                dispBgCount > 0
              ) {
                dynamicFields.push({
                  key: 'extracted',
                  label: '内容沉淀',
                  value: (
                    <span className="text-zinc-300 font-mono">
                      背景 {dispBgCount} · 案例 {dispStoryCount} · 观点{' '}
                      {dispVpCount}
                    </span>
                  ),
                });
              }

              const handleSwitchSpeakerStep = (delta: number) => {
                if (snap.speakers.length <= 1) return;
                const nextIdx =
                  (activeSpeakerIdx + delta + snap.speakers.length) % snap.speakers.length;
                setSelectedProfileSpeakerId(snap.speakers[nextIdx].id);
              };

              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <h3 className="text-xs font-bold text-zinc-200 flex items-center gap-1.5 whitespace-nowrap shrink-0">
                      <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>{isListenMode ? '讲者基本情况' : '发言人基本情况'}</span>
                    </h3>
                    <div className="flex flex-wrap items-center gap-1">
                      {snap.speakers.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSwitchSpeakerStep(-1)}
                            title="上一位发言人"
                            className="p-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="text-[10px] font-mono text-zinc-400 px-1">
                            {activeSpeakerIdx + 1}/{snap.speakers.length}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleSwitchSpeakerStep(1)}
                            title="下一位发言人"
                            className="p-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <label className="inline-flex items-center gap-1 text-[10px] text-zinc-400 shrink-0" title="设定发言人人数上限（超过后不再自动新增或手动新增）">
                        <span>上限</span>
                        <select
                          aria-label="发言人人数上限"
                          value={snap.maxSpeakers && snap.maxSpeakers > 0 ? snap.maxSpeakers : 0}
                          onChange={(e) => {
                            const nextVal = Number(e.target.value) || 0;
                            setLiveMaxSpeakers(nextVal > 0 ? nextVal : null);
                            if (nextVal > 0) {
                              if (snap.speakers.length >= nextVal) {
                                setShowAddSpeaker(false);
                              }
                              if (snap.speakers.length > nextVal) {
                                onNotify(
                                  `已设定人数上限为 ${nextVal} 人（当前已有 ${snap.speakers.length} 位，可通过「合并」精简）`
                                );
                              } else {
                                onNotify(`已设定发言人人数上限为 ${nextVal} 人`);
                              }
                            } else {
                              onNotify('已取消发言人人数上限');
                            }
                          }}
                          className="h-5 px-1 rounded bg-zinc-800 border border-zinc-700 text-zinc-200 text-[10px] focus:outline-none focus:border-emerald-500 cursor-pointer"
                        >
                          <option value={0}>不限</option>
                          {[2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                            <option key={n} value={n}>
                              {n}人
                            </option>
                          ))}
                        </select>
                      </label>
                      {scenarioCaps.allowAddSpeakerInLive && (() => {
                        const isAtLimit = Boolean(
                          snap.maxSpeakers &&
                            snap.maxSpeakers > 0 &&
                            snap.speakers.length >= snap.maxSpeakers
                        );
                        return (
                          <button
                            type="button"
                            disabled={isAtLimit}
                            onClick={() => {
                              setShowAddSpeaker((v) => {
                                const next = !v;
                                if (next) {
                                  setShowManualMerge(false);
                                  setDeletingProfileSpeakerId(null);
                                  setAddSpeakerName('');
                                  setAddSpeakerRole('counterpart');
                                }
                                return next;
                              });
                            }}
                            title={
                              isAtLimit
                                ? `已达人数上限（${snap.maxSpeakers} 人）`
                                : '新增发言人'
                            }
                            className={`ml-1 px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 transition ${
                              isAtLimit
                                ? 'bg-zinc-900 border-zinc-800 text-zinc-500 opacity-50 cursor-not-allowed'
                                : showAddSpeaker
                                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200 cursor-pointer'
                                  : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-300 cursor-pointer'
                            }`}
                          >
                            <UserPlus className="w-3 h-3" />
                            <span>新增</span>
                          </button>
                        );
                      })()}
                      {scenarioCaps.showLeftSpeakerMerge && snap.speakers.length >= 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowManualMerge((v) => {
                              const next = !v;
                              if (next && snap.speakers.length >= 2) {
                                setShowAddSpeaker(false);
                                const defTarget =
                                  (activeSpeaker && isLiveSpeakerNamed(activeSpeaker)
                                    ? activeSpeaker.id
                                    : snap.speakers.find((s) => isLiveSpeakerNamed(s))?.id) ??
                                  activeSpeaker?.id ??
                                  snap.speakers[0].id;
                                const defSrc =
                                  snap.speakers.find(
                                    (s) => s.id !== defTarget && !isLiveSpeakerNamed(s)
                                  )?.id ??
                                  snap.speakers.find((s) => s.id !== defTarget)?.id ??
                                  '';
                                setManualMergeTargetId(defTarget);
                                setManualMergeSourceId(defSrc);
                              }
                              return next;
                            });
                          }}
                          title="手动合并发言人"
                          className={`ml-1 px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer ${
                            showManualMerge
                              ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                              : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-300'
                          }`}
                        >
                          <GitMerge className="w-3 h-3" />
                          <span>合并</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 疑似相同发言人自动合并提示 */}
                  {suspectedDuplicates.length > 0 && (
                    <div className="rounded-lg border border-amber-500/45 bg-amber-950/25 p-2 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-1 text-amber-200 font-semibold">
                        <span className="inline-flex items-center gap-1">
                          <GitMerge className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>检测到疑似相同发言人 ({suspectedDuplicates.length})</span>
                        </span>
                      </div>
                      <div className="space-y-1">
                        {suspectedDuplicates.slice(0, 3).map((pair) => {
                          const pairKey = `${pair.sourceSpeakerId}->${pair.targetSpeakerId}`;
                          const swapped = Boolean(swappedDupPairs[pairKey]);
                          const srcId = swapped ? pair.targetSpeakerId : pair.sourceSpeakerId;
                          const tgtId = swapped ? pair.sourceSpeakerId : pair.targetSpeakerId;
                          const srcSpk = snap.speakers.find((s) => s.id === srcId);
                          const tgtSpk = snap.speakers.find((s) => s.id === tgtId);
                          if (!srcSpk || !tgtSpk) return null;
                          if (
                            isLiveSpeakerNamed(srcSpk) &&
                            srcSpk.name.trim() !== tgtSpk.name.trim()
                          ) {
                            return null;
                          }
                          const canSwapDirection =
                            swapped ||
                            (!isLiveSpeakerNamed(tgtSpk) && !isLiveSpeakerNamed(srcSpk)) ||
                            srcSpk.name.trim() === tgtSpk.name.trim();
                          return (
                            <div
                              key={pairKey}
                              className="rounded border border-zinc-800 bg-zinc-950/75 px-2 py-1.5 flex items-center justify-between gap-1.5"
                            >
                              <div className="min-w-0">
                                <div className="text-zinc-100 truncate flex items-center gap-1">
                                  <span className="font-medium text-amber-200">{srcSpk.name}</span>
                                  <span className="text-zinc-500">→</span>
                                  <span className="font-medium text-emerald-300">{tgtSpk.name}</span>
                                  {pair.source && (
                                    <span className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[9px] text-zinc-300 shrink-0">
                                      {pair.source === 'hybrid'
                                        ? '声纹+内容'
                                        : pair.source === 'content'
                                          ? '内容'
                                          : pair.source === 'name'
                                            ? '同名'
                                            : '声纹'}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-zinc-400 truncate">
                                  {pair.reason}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {canSwapDirection && (
                                  <button
                                    type="button"
                                    title="交换保留的发言人名称"
                                    onClick={() =>
                                      setSwappedDupPairs((prev) => ({
                                        ...prev,
                                        [pairKey]: !prev[pairKey],
                                      }))
                                    }
                                    className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                                  >
                                    <ArrowLeftRight className="w-3 h-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (mergeLiveSpeakers(srcId, tgtId)) {
                                      setSelectedProfileSpeakerId(tgtId);
                                      onNotify(
                                        `已将「${srcSpk.name}」合并至「${tgtSpk.name}」`
                                      );
                                    }
                                  }}
                                  className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-[10px] cursor-pointer"
                                >
                                  合并
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 新增发言人面板 */}
                  {showAddSpeaker && (
                    <div className="rounded-lg border border-emerald-500/40 bg-zinc-950/85 p-2.5 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between text-emerald-200 font-medium">
                        <span>新增发言人</span>
                        <button
                          type="button"
                          onClick={() => setShowAddSpeaker(false)}
                          className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={addSpeakerName}
                          onChange={(e) => setAddSpeakerName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const created = addLiveSpeaker(addSpeakerName, addSpeakerRole);
                              if (!created) {
                                onNotify(`已达人数上限（${snap.maxSpeakers} 人），无法继续新增`);
                                setShowAddSpeaker(false);
                                return;
                              }
                              setSelectedProfileSpeakerId(created.id);
                              setShowAddSpeaker(false);
                              setAddSpeakerName('');
                              onNotify(`已新增发言人「${created.name}」`);
                            } else if (e.key === 'Escape') {
                              setShowAddSpeaker(false);
                            }
                          }}
                          placeholder="输入新发言人名称，如 嘉宾B"
                          className="flex-1 h-7 px-2 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-[11px] focus:outline-none focus:border-emerald-500"
                          autoFocus
                        />
                        <div className="inline-flex items-center rounded bg-zinc-900 border border-zinc-700 p-0.5 shrink-0">
                          {(
                            [
                              { id: 'counterpart', label: '对方' },
                              { id: 'self', label: '我方' },
                            ] as const
                          ).map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => setAddSpeakerRole(r.id)}
                              className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer transition ${
                                addSpeakerRole === r.id
                                  ? 'bg-emerald-600 text-white font-medium'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {r.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowAddSpeaker(false)}
                          className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px] cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const created = addLiveSpeaker(addSpeakerName, addSpeakerRole);
                            if (!created) {
                              onNotify(`已达人数上限（${snap.maxSpeakers} 人），无法继续新增`);
                              setShowAddSpeaker(false);
                              return;
                            }
                            setSelectedProfileSpeakerId(created.id);
                            setShowAddSpeaker(false);
                            setAddSpeakerName('');
                            onNotify(`已新增发言人「${created.name}」`);
                          }}
                          className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-[11px] cursor-pointer"
                        >
                          确认新增
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 手动合并面板 */}
                  {showManualMerge && snap.speakers.length >= 2 && (() => {
                    const manualSrcSpk = snap.speakers.find((s) => s.id === manualMergeSourceId);
                    const manualTgtSpk = snap.speakers.find((s) => s.id === manualMergeTargetId);
                    const blockedByNamedSource = Boolean(
                      manualSrcSpk &&
                        manualTgtSpk &&
                        isLiveSpeakerNamed(manualSrcSpk) &&
                        manualSrcSpk.name.trim() !== manualTgtSpk.name.trim()
                    );
                    return (
                    <div className="rounded-lg border border-zinc-700 bg-zinc-950/85 p-2.5 space-y-2 text-[11px]">
                      <div className="flex items-center justify-between text-zinc-300 font-medium">
                        <span>手动合并发言人</span>
                        <button
                          type="button"
                          onClick={() => setShowManualMerge(false)}
                          className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                        <select
                          value={manualMergeSourceId}
                          onChange={(e) => setManualMergeSourceId(e.target.value)}
                          className="h-7 px-1.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 text-[11px] min-w-0"
                        >
                          {snap.speakers.map((s) => {
                            const namedProtected =
                              isLiveSpeakerNamed(s) &&
                              (!manualTgtSpk || s.name.trim() !== manualTgtSpk.name.trim());
                            return (
                              <option key={s.id} value={s.id} disabled={namedProtected}>
                                移出: {s.name}
                                {namedProtected ? ' (已命名)' : ''}
                              </option>
                            );
                          })}
                        </select>
                        <span className="text-zinc-500">→</span>
                        <select
                          value={manualMergeTargetId}
                          onChange={(e) => setManualMergeTargetId(e.target.value)}
                          className="h-7 px-1.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 text-[11px] min-w-0"
                        >
                          {snap.speakers.map((s) => (
                            <option key={s.id} value={s.id}>
                              保留: {s.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      {blockedByNamedSource && (
                        <div className="text-[10px] text-amber-300/90">
                          已命名的发言人「{manualSrcSpk?.name}」不会合并到其他人，请选择未命名发言人作为移出项
                        </div>
                      )}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={
                            !manualMergeSourceId ||
                            !manualMergeTargetId ||
                            manualMergeSourceId === manualMergeTargetId ||
                            blockedByNamedSource
                          }
                          onClick={() => {
                            if (blockedByNamedSource) return;
                            const srcName = manualSrcSpk?.name ?? '';
                            const tgtName = manualTgtSpk?.name ?? '';
                            if (mergeLiveSpeakers(manualMergeSourceId, manualMergeTargetId)) {
                              setSelectedProfileSpeakerId(manualMergeTargetId);
                              setShowManualMerge(false);
                              onNotify(`已将「${srcName}」合并至「${tgtName}」`);
                            }
                          }}
                          className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white font-medium text-[11px] cursor-pointer"
                        >
                          确认合并
                        </button>
                      </div>
                    </div>
                    );
                  })()}

                  <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 divide-y divide-zinc-800/80 text-[11px]">
                    <div className="grid grid-cols-[76px_1fr] items-start gap-2 px-2.5 py-1.5 bg-zinc-900/35">
                      <span className="text-zinc-500 font-medium shrink-0 pt-0.5">切换席位</span>
                      <div className="flex flex-wrap gap-1">
                        {snap.speakers.map((sp, sIdx) => {
                          const c = SPEAKER_COLORS[sIdx % SPEAKER_COLORS.length];
                          const isSelected = sp.id === activeSpeaker?.id;
                          const isPinnedSpk = isChatMono && snap.pinnedSpeakerId === sp.id;
                          return (
                            <button
                              key={sp.id}
                              type="button"
                              onClick={() => setSelectedProfileSpeakerId(sp.id)}
                              title={`点击切换查看「${sp.name}」的基本情况`}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                                isSelected
                                  ? `${c.badge} ring-1 ring-white/50 shadow-sm`
                                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                              }`}
                            >
                              {isPinnedSpk && <Pin className="w-2.5 h-2.5 text-amber-300 shrink-0" />}
                              <span className="font-semibold">{sp.name}</span>
                              <span className="opacity-75">
                                ({sp.role === 'self' ? '我方' : '对方'})
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="grid grid-cols-[76px_1fr] items-center gap-2 px-2.5 py-1.5">
                      <span className="text-zinc-500 font-medium shrink-0">
                        {isListenMode ? '当前讲者' : '当前查看'}
                      </span>
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-zinc-100 font-semibold truncate">
                              {speakerDisplayName}
                            </span>
                            {activeSpeaker && (
                              <span className="px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400 text-[10px] shrink-0">
                                {activeSpeaker.role === 'self' ? '我方' : '对方'}
                              </span>
                            )}
                          </div>
                          {isChatMono && activeSpeaker && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextId = isActiveSpeakerPinned ? null : activeSpeaker.id;
                                setLivePinnedSpeaker(nextId);
                                onNotify(
                                  nextId
                                    ? `已固定发言人「${activeSpeaker.name}」（更倾向不切换，声纹差异过大时将提示分离）`
                                    : '已取消固定发言人，恢复自动识别'
                                );
                              }}
                              title={
                                isActiveSpeakerPinned
                                  ? '点击取消固定发言人'
                                  : '固定为当前发言人：更倾向不切换，仅声纹差异过大时建议分离'
                              }
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer shrink-0 transition ${
                                isActiveSpeakerPinned
                                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 font-semibold'
                                  : 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300'
                              }`}
                            >
                              {isActiveSpeakerPinned ? (
                                <>
                                  <PinOff className="w-2.5 h-2.5" />
                                  <span>已固定</span>
                                </>
                              ) : (
                                <>
                                  <Pin className="w-2.5 h-2.5" />
                                  <span>固定</span>
                                </>
                              )}
                            </button>
                          )}
                          {activeSpeaker && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProfileSpeakerId(activeSpeaker.id);
                                setEditSpeakerName(activeSpeaker.name);
                                setEditSpeakerRole(activeSpeaker.role);
                                setDeletingProfileSpeakerId(null);
                              }}
                              title="修改当前发言人名称或角色"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-200 cursor-pointer shrink-0 transition"
                            >
                              <Pencil className="w-2.5 h-2.5 text-cyan-400" />
                              <span>修改</span>
                            </button>
                          )}
                          {activeSpeaker && (
                            <button
                              type="button"
                              disabled={snap.speakers.length <= 1}
                              onClick={() => {
                                const defTarget =
                                  snap.speakers.find((s) => s.id !== activeSpeaker.id)?.id ?? '';
                                setDeleteReassignTargetId(defTarget);
                                setDeletingProfileSpeakerId(activeSpeaker.id);
                                setEditingProfileSpeakerId(null);
                              }}
                              title={
                                snap.speakers.length <= 1
                                  ? '至少需保留 1 位发言人'
                                  : `删除发言人「${activeSpeaker.name}」`
                              }
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-[10px] text-rose-300 cursor-pointer shrink-0 transition"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                              <span>删除</span>
                            </button>
                          )}
                          {activeSpeaker && (
                            <button
                              type="button"
                              disabled={enrollingLiveVpSpeakerId === activeSpeaker.id}
                              onClick={() => {
                                setEnrollingLiveVpSpeakerId(activeSpeaker.id);
                                void enrollLiveSpeakerVoiceprint(activeSpeaker.id)
                                  .then((res) => {
                                    if (res.queued) {
                                      onNotify(`正在从实时缓冲提取「${activeSpeaker.name}」的讯飞声纹...`);
                                      return;
                                    }
                                    setEnrollingLiveVpSpeakerId(null);
                                    if (res.ok && res.profile) {
                                      onNotify(
                                        `✅ 已保存「${res.profile.speakerName}」的讯飞声纹特征，后续工程将自动复用`
                                      );
                                    } else {
                                      onNotify(res.error || '保存讯飞声纹特征失败');
                                    }
                                  })
                                  .catch((err) => {
                                    setEnrollingLiveVpSpeakerId(null);
                                    onNotify(
                                      err instanceof Error ? err.message : '保存讯飞声纹特征失败'
                                    );
                                  });
                              }}
                              title="使用该已确认发言人的语音片段提取并保存讯飞声纹特征，后续录制/剪辑自动识人"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-[10px] text-indigo-200 cursor-pointer disabled:opacity-50 shrink-0 transition"
                            >
                              {enrollingLiveVpSpeakerId === activeSpeaker.id ? (
                                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                              ) : (
                                <Fingerprint className="w-2.5 h-2.5" />
                              )}
                              <span>
                                {enrollingLiveVpSpeakerId === activeSpeaker.id ? '提取中' : '存声纹'}
                              </span>
                            </button>
                          )}
                        </div>
                        {activeSpeaker && editingProfileSpeakerId === activeSpeaker.id && (
                          <div className="rounded border border-cyan-500/40 bg-zinc-900/90 p-1.5 space-y-1.5 mt-1">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={editSpeakerName}
                                onChange={(e) => setEditSpeakerName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    const nextName = editSpeakerName.trim() || activeSpeaker.name;
                                    updateLiveSpeaker(activeSpeaker.id, {
                                      name: nextName,
                                      role: editSpeakerRole,
                                    });
                                    setEditingProfileSpeakerId(null);
                                    onNotify(`已更新发言人「${nextName}」`);
                                  } else if (e.key === 'Escape') {
                                    setEditingProfileSpeakerId(null);
                                  }
                                }}
                                placeholder="输入发言人名称"
                                className="flex-1 h-6 px-2 rounded bg-zinc-950 border border-zinc-700 text-zinc-100 text-[11px] focus:outline-none focus:border-cyan-500 min-w-0"
                                autoFocus
                              />
                              <div className="inline-flex items-center rounded bg-zinc-950 border border-zinc-700 p-0.5 shrink-0">
                                {(
                                  [
                                    { id: 'counterpart', label: '对方' },
                                    { id: 'self', label: '我方' },
                                  ] as const
                                ).map((r) => (
                                  <button
                                    key={r.id}
                                    type="button"
                                    onClick={() => setEditSpeakerRole(r.id)}
                                    className={`px-1.5 py-0.2 rounded text-[10px] cursor-pointer transition ${
                                      editSpeakerRole === r.id
                                        ? 'bg-cyan-600 text-white font-medium'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {r.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="flex justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingProfileSpeakerId(null)}
                                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" />
                                <span>取消</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const nextName = editSpeakerName.trim() || activeSpeaker.name;
                                  updateLiveSpeaker(activeSpeaker.id, {
                                    name: nextName,
                                    role: editSpeakerRole,
                                  });
                                  setEditingProfileSpeakerId(null);
                                  onNotify(`已更新发言人「${nextName}」`);
                                }}
                                className="px-2 py-0.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white font-medium text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>保存</span>
                              </button>
                            </div>
                          </div>
                        )}
                        {activeSpeaker && deletingProfileSpeakerId === activeSpeaker.id && snap.speakers.length > 1 && (() => {
                          const uttCount = snap.utterances.filter(
                            (u) => u.speakerId === activeSpeaker.id
                          ).length;
                          const otherSpeakers = snap.speakers.filter((s) => s.id !== activeSpeaker.id);
                          return (
                            <div className="rounded border border-rose-500/45 bg-rose-950/30 p-2 space-y-1.5 mt-1">
                              {uttCount > 0 ? (
                                <div className="space-y-1">
                                  <div className="text-[10px] text-rose-200">
                                    「{activeSpeaker.name}」已有 {uttCount} 条发言，删除后归入：
                                  </div>
                                  <select
                                    value={deleteReassignTargetId}
                                    onChange={(e) => setDeleteReassignTargetId(e.target.value)}
                                    className="w-full h-6 px-1.5 rounded bg-zinc-950 border border-zinc-700 text-zinc-200 text-[10px]"
                                  >
                                    {otherSpeakers.map((s) => (
                                      <option key={s.id} value={s.id}>
                                        {s.name} ({s.role === 'self' ? '我方' : '对方'})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <div className="text-[10px] text-rose-200">
                                  确认删除发言人「{activeSpeaker.name}」？
                                </div>
                              )}
                              <div className="flex justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => setDeletingProfileSpeakerId(null)}
                                  className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[10px] cursor-pointer"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const fallbackId =
                                      deleteReassignTargetId || otherSpeakers[0]?.id || '';
                                    const deletedName = activeSpeaker.name;
                                    if (removeLiveSpeaker(activeSpeaker.id, fallbackId)) {
                                      setSelectedProfileSpeakerId(fallbackId || null);
                                      setDeletingProfileSpeakerId(null);
                                      onNotify(`已删除发言人「${deletedName}」`);
                                    }
                                  }}
                                  className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium text-[10px] cursor-pointer"
                                >
                                  确认删除
                                </button>
                              </div>
                            </div>
                          );
                        })()}
                        {activeSpeaker && unusedPresetNames.length > 0 && (
                          <div className="flex items-center gap-1 flex-wrap pt-0.5">
                            <span className="text-[10px] text-zinc-500">快捷备选：</span>
                            {unusedPresetNames.map((pname) => (
                              <button
                                key={pname}
                                type="button"
                                onClick={() => {
                                  renameLiveSpeaker(activeSpeaker.id, pname);
                                  onNotify(`已将「${activeSpeaker.name}」更名为「${pname}」`);
                                }}
                                title={`点击将当前发言人更名为「${pname}」`}
                                className="px-1.5 py-0.2 rounded border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[10px] text-cyan-200 cursor-pointer transition"
                              >
                                {pname}
                              </button>
                            ))}
                          </div>
                        )}
                        {activeSpeaker?.inferredName &&
                          activeSpeaker.inferredName !== activeSpeaker.name && (
                            <div className="flex items-center gap-1.5 flex-wrap text-[10px] text-cyan-300">
                              <span>内容识别可能是「{activeSpeaker.inferredName}」</span>
                              <button
                                type="button"
                                onClick={() => {
                                  applyInferredSpeakerName(activeSpeaker.id);
                                  onNotify(`已采纳改名为「${activeSpeaker.inferredName}」`);
                                }}
                                className="px-1.5 py-0.2 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 cursor-pointer"
                              >
                                采纳改名
                              </button>
                              <button
                                type="button"
                                onClick={() => dismissInferredSpeakerName(activeSpeaker.id)}
                                className="px-1 py-0.2 rounded text-zinc-400 hover:text-zinc-200 cursor-pointer"
                              >
                                忽略
                              </button>
                            </div>
                          )}
                      </div>
                    </div>
                    <div className="grid grid-cols-[76px_1fr] items-start gap-2 px-2.5 py-1.5">
                      <span className="text-zinc-500 font-medium shrink-0">身份定位</span>
                      <div className="min-w-0 space-y-0.5">
                        <span className={roleBackground ? 'text-zinc-200 leading-snug block' : 'text-zinc-500 block'}>
                          {roleBackground || '待从发言中自动识别…'}
                        </span>
                        {activeSpeaker?.inferredIdentity && activeSpeaker.identityEvidence && (
                          <span className="text-[10px] text-zinc-400 block truncate" title={activeSpeaker.identityEvidence}>
                            依据：{activeSpeaker.identityEvidence}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-[76px_1fr] items-start gap-2 px-2.5 py-1.5">
                      <span className="text-zinc-500 font-medium shrink-0 pt-0.5">当前议题</span>
                      <div className="min-w-0 flex items-center gap-1">
                        <span className="text-zinc-200 truncate font-medium" title={topicLabel}>
                          {topicLabel}
                        </span>
                        {dynamicTopicInfo.isDynamic && (
                          <span className="px-1 py-0.2 rounded bg-cyan-500/15 border border-cyan-500/35 text-[9px] text-cyan-300 shrink-0">
                            {dynamicTopicInfo.source === 'ai' ? 'AI' : '实时'}
                          </span>
                        )}
                      </div>
                    </div>
                    {dynamicFields.map((field) => (
                      <div
                        key={field.key}
                        className="grid grid-cols-[76px_1fr] items-center gap-2 px-2.5 py-1.5 bg-zinc-900/30"
                      >
                        <span className="text-zinc-400 font-medium shrink-0">{field.label}</span>
                        <div className="truncate">{field.value}</div>
                      </div>
                    ))}
                  </div>
                </>
              );
            })()}

            {/* 目标信息 / 字段采集清单（采访模式） */}
            {(snap.targetFields?.length ?? 0) > 0 && (
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-semibold text-cyan-300">
                    待获取信息 / 字段清单
                  </span>
                  <span className="text-[10px] font-mono text-cyan-300/90">
                    {snap.targetFields!.filter((f) => f.status === 'captured').length}/
                    {snap.targetFields!.length} 已获取
                  </span>
                </div>
                <div className="space-y-1.5">
                  {snap.targetFields!.map((tf) => (
                    <div
                      key={tf.id}
                      className="rounded border border-zinc-800/90 bg-zinc-950/75 px-2 py-1.5 text-xs space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-zinc-100">{tf.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] border ${
                            tf.status === 'captured'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                              : tf.status === 'partial'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                : 'bg-zinc-800 text-zinc-400 border-zinc-700'
                          }`}
                        >
                          {tf.status === 'captured'
                            ? '已获取'
                            : tf.status === 'partial'
                              ? '部分提及'
                              : '待提问'}
                        </span>
                      </div>
                      {tf.value && (
                        <div className="flex items-center justify-between gap-2 text-[11px] text-emerald-300/95">
                          <span className="leading-snug">{tf.value}</span>
                          {typeof tf.evidenceMs === 'number' && tf.evidenceMs > 0 && (
                            <button
                              type="button"
                              onClick={() => scrollToUtteranceMs(tf.evidenceMs!)}
                              className="shrink-0 text-[10px] font-mono text-blue-400 hover:underline cursor-pointer"
                            >
                              [{formatLiveMmSs(tf.evidenceMs)}]
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

          </div>
          )}

          {/* 右下：原提问区 */}
          {scenarioCaps.showLeftQuestionPanel && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-zinc-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>{isListenMode ? 'Q&A 提问建议' : '推动提问建议'}</span>
                  {historyPendingQuestions.length > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[9.5px] font-mono text-zinc-300">
                      最新 {latestQuestions.length} · 历史 {historyPendingQuestions.length}
                    </span>
                  )}
                </h3>
                {snap.lastInsightAt && (
                  <p className="text-[10px] text-zinc-500">
                    更新于 {new Date(snap.lastInsightAt).toLocaleTimeString('zh-CN')}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={snap.llmStatus === 'disabled' || snap.llmStatus === 'thinking'}
                onClick={handleRequestInsightClick}
                className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-45 border border-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {snap.llmStatus === 'thinking' && (
                  <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
                )}
                <span>{snap.llmStatus === 'thinking' ? '生成中…' : '立即生成建议'}</span>
              </button>
            </div>

            {snap.llmStatus === 'error' && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-950/25 p-2.5 text-xs text-rose-200 flex items-center justify-between gap-2">
                <span className="leading-snug">
                  {snap.llmMessage || 'AI 洞察生成失败，请检查模型配置或网络后重试'}
                </span>
                <button
                  type="button"
                  onClick={handleRequestInsightClick}
                  className="shrink-0 px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[11px] text-rose-100 cursor-pointer"
                >
                  重试
                </button>
              </div>
            )}

            {(() => {
              const renderQuestionCard = (q: LiveQuestion, isHistory: boolean) => {
                const meta = questionTypeMeta(q.type, isListenMode);
                return (
                  <div
                    key={q.id}
                    className={`rounded-xl border p-3 space-y-2 ${
                      isHistory
                        ? 'border-zinc-800/80 bg-zinc-900/50'
                        : 'border-zinc-800 bg-zinc-900/85'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] shrink-0 ${meta.cls}`}>
                          {meta.label}
                        </span>
                        {typeof q.evidenceMs === 'number' && q.evidenceMs >= 0 && (
                          <button
                            type="button"
                            onClick={() => scrollToUtteranceMs(q.evidenceMs!)}
                            title={`来自录音 ${formatLiveMmSs(q.evidenceMs)}，点击定位对应发言`}
                            className="px-1.5 py-0.5 rounded border border-blue-500/35 bg-blue-500/15 hover:bg-blue-500/25 text-[10px] font-mono text-blue-300 shrink-0 cursor-pointer transition"
                          >
                            来自 {formatLiveMmSs(q.evidenceMs)}
                          </button>
                        )}
                        {isHistory && (
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[9.5px] text-zinc-400 shrink-0">
                            {q.insightSeq ? `第${q.insightSeq}轮` : '历史保留'}
                          </span>
                        )}
                        {q.targetField && (
                          <span
                            className="px-1.5 py-0.5 rounded border bg-cyan-500/15 text-cyan-300 border-cyan-500/35 text-[10px] font-medium truncate"
                            title={`该提问可获取「${q.targetField}」信息`}
                          >
                            可获取：{q.targetField}
                          </span>
                        )}
                      </div>
                      {q.relatedTo && (
                        <span className="text-[10px] text-zinc-500 truncate shrink-0 max-w-[110px]">
                          {q.relatedTo}
                        </span>
                      )}
                    </div>
                    <p
                      className={`text-sm font-medium leading-snug ${
                        isHistory ? 'text-zinc-200' : 'text-zinc-100'
                      }`}
                    >
                      {q.text}
                    </p>
                    {q.why && <p className="text-[11px] text-zinc-400">{q.why}</p>}
                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(q.text);
                          onNotify('已复制提问到剪贴板');
                        }}
                        className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-300 cursor-pointer"
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        onClick={() => setLiveQuestionStatus(q.id, 'dismissed')}
                        className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-400 cursor-pointer"
                      >
                        ✕ 忽略
                      </button>
                      <button
                        type="button"
                        onClick={() => setLiveQuestionStatus(q.id, 'adopted')}
                        className="px-2 py-1 rounded bg-emerald-600/80 hover:bg-emerald-500 text-[11px] text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>已问</span>
                      </button>
                    </div>
                  </div>
                );
              };

              if (activeQuestions.length === 0) {
                return (
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-500">
                    {snap.llmStatus === 'disabled'
                      ? '当前已切换为纯本地模式或后端大模型不可用，仅保留实时转写。'
                      : isListenMode
                        ? '讲座内容积累到一定程度后，AI 会自动提炼总结并给出 Q&A 提问建议…'
                        : '对话积累到一定内容后，AI 会自动给出追问/深挖建议…'}
                  </div>
                );
              }

              return (
                <div className="space-y-3">
                  {latestQuestions.length > 0 ? (
                    <div className="space-y-2.5">
                      {latestQuestions.map((q) => renderQuestionCard(q, false))}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-900/40 px-3 py-2 text-[11px] text-zinc-400">
                      本轮建议已全部处理，下方保留历史待问问题
                    </div>
                  )}

                  {historyPendingQuestions.length > 0 && (
                    <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                      <button
                        type="button"
                        onClick={() => setShowHistoryQuestionsDrawer((v) => !v)}
                        className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
                      >
                        {showHistoryQuestionsDrawer
                          ? `▾ 历史保留问题 (${historyPendingQuestions.length})`
                          : `▸ 历史保留问题 (${historyPendingQuestions.length})`}
                      </button>
                      {showHistoryQuestionsDrawer && (
                        <div className="space-y-2">
                          {historyPendingQuestions.map((q) => renderQuestionCard(q, true))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 已问过的问题 */}
            {adoptedQuestions.length > 0 && (
              <div className="pt-3 border-t border-zinc-800 space-y-2">
                <button
                  type="button"
                  onClick={() => setShowAdoptedDrawer((v) => !v)}
                  className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  {showAdoptedDrawer
                    ? `▾ 收起已问过的问题 (${adoptedQuestions.length})`
                    : `▸ 已问过的问题 (${adoptedQuestions.length})`}
                </button>
                {showAdoptedDrawer && (
                  <div className="space-y-1.5">
                    {adoptedQuestions.map((q) => (
                      <div
                        key={q.id}
                        className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-2 text-xs text-zinc-400 flex items-start gap-2"
                      >
                        {typeof q.evidenceMs === 'number' && q.evidenceMs >= 0 && (
                          <button
                            type="button"
                            onClick={() => scrollToUtteranceMs(q.evidenceMs!)}
                            title={`来自录音 ${formatLiveMmSs(q.evidenceMs)}，点击定位对应发言`}
                            className="shrink-0 font-mono text-[10px] text-blue-400 hover:underline cursor-pointer mt-0.5"
                          >
                            [{formatLiveMmSs(q.evidenceMs)}]
                          </button>
                        )}
                        <span className="line-through">{q.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          )}
        </aside>
        )}

        {/* 中栏主视图：提取的内容（发言习惯分析、语速、口语词、信息密度、逻辑连接导图等） */}
        <LiveAnalyticsCenterPane
          snap={snap}
          isListenMode={isListenMode}
          micLevel={micLevel}
          liveChannelLevels={liveChannelLevels}
          liveTrackStatus={liveTrackStatus}
          onRequestInsight={handleRequestInsightClick}
          onSendDiaryChat={
            snap.scenario === 'diary'
              ? (text) => sendDiaryChatMessage(text, state)
              : undefined
          }
          onSendDiscussionAi={
            snap.scenario === 'chat'
              ? (text) => sendDiscussionAiMessage(text, state)
              : undefined
          }
          onGenerateAiLogicMap={() => {
            if (!canUseModuleFeature(entitlements, 'ai_logic_map')) {
              const msg =
                '「AI 逻辑连接导图」为 Pro 创作版及以上专属功能，升级后可自动提炼内容逻辑关系图';
              onNotify(`🔒 ${msg}`);
              onRequestUpgrade?.(msg, 'plans');
              return;
            }
            void requestLiveAiLogicMap(state).then((res) => {
              if (res.ok) {
                onNotify('AI 逻辑连接导图已更新');
              } else if (res.error) {
                onNotify(res.error);
              }
            });
          }}
          onNotify={onNotify}
          onJumpToMs={scrollToUtteranceMs}
          onOverrideOutline={overrideLiveOutline}
          onQuestionAction={setLiveQuestionStatus}
          selectedTopicId={selectedTopicId}
          onSelectTopicId={setSelectedTopicId}
          onMarkGoldenQuote={isPodcastSession ? () => handleQuickMarkGoldenQuote() : undefined}
          onSetSuggestionStatus={isPodcastSession ? setLiveEditSuggestionStatus : undefined}
          onBatchFillers={isPodcastSession ? batchSetLiveFillerSuggestionsStatus : undefined}
          onAdjustRetakeScope={isPodcastSession ? adjustLiveRetakeScope : undefined}
          onUpdateGoldenQuote={isPodcastSession ? updateLiveGoldenQuote : undefined}
          onExpandGoldenQuote={isPodcastSession ? expandLiveGoldenQuote : undefined}
          onRemoveGoldenQuote={isPodcastSession ? removeLiveGoldenQuote : undefined}
          onUpdateEditConfig={isPodcastSession ? updateLiveEditConfig : undefined}
          auditioningTrackPath={auditionTrackPath}
          onOpenProjectFile={
            onOpenProjectFilePath
              ? (fp) => {
                  void onOpenProjectFilePath(fp);
                }
              : undefined
          }
          onAuditionTrack={(filePath) => {
            const prevTime = audioRef.current?.currentTime ?? 0;
            setAuditionTrackPath((cur) => (cur === filePath ? null : filePath));
            window.setTimeout(() => {
              if (audioRef.current) {
                audioRef.current.currentTime = prevTime;
                void audioRef.current.play().catch(() => {});
              }
            }, 80);
          }}
        />

        {/* 右栏：流式文本原文 */}
        <aside className="relative w-[360px] xl:w-[400px] shrink-0 border-l border-zinc-800 flex flex-col bg-zinc-950 overflow-hidden">
          {(() => {
            return (
              <div className="shrink-0 px-3 py-1.5 border-b border-zinc-800 bg-zinc-900/60 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 text-zinc-400">
                  <span className="w-2 h-2 rounded-full bg-zinc-500 animate-pulse" />
                  <span>识别中</span>
                </span>
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>待上传</span>
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>已上传</span>
                </span>

                <div className="ml-auto flex items-center gap-1.5">
              {(() => {
                const isMultitrackSnap = snap.captureMode === 'multitrack';
                const curMode = snap.speakerAnalysisMode ?? 'hybrid';
                const nextMode: LiveSpeakerAnalysisMode =
                  curMode === 'hybrid'
                    ? 'content'
                    : curMode === 'content'
                      ? 'voiceprint'
                      : 'hybrid';
                const modeLabel =
                  curMode === 'hybrid'
                    ? '声纹+内容'
                    : curMode === 'content'
                      ? '内容优先'
                      : '仅声纹';
                const isAnalyzingSpeakers = snap.speakerAnalysisStatus === 'analyzing';
                return (
                  <>
                    {isMultitrackSnap ? (
                      <span
                        className="px-1.5 py-0.5 rounded border border-teal-500/40 bg-teal-500/15 text-[10px] text-teal-200 font-medium"
                        title="多路硬件分轨防串音识别已启用，各通道独立锁定发言人"
                      >
                        多轨硬分离
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setLiveSpeakerAnalysisMode(nextMode)}
                        className="px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[10px] text-zinc-300 cursor-pointer transition"
                        title="点击切换发言人分析方式（声纹+内容 / 内容优先 / 仅声纹）"
                      >
                        {modeLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={snap.utterances.length === 0 || isAnalyzingSpeakers}
                      onClick={() => {
                        void requestLiveSpeakerContentAnalysis(state).then((res) => {
                          if (!res.ok) {
                            onNotify(res.error || '内容辨人失败');
                            return;
                          }
                          if (res.mode === 'live') {
                            onNotify(isMultitrackSnap ? '已触发发言人身份画像提取…' : '已触发实时内容辨人分析…');
                          } else {
                            onNotify(
                              res.summary ||
                                `内容辨人完成（优化 ${res.reassignedCount ?? 0} 段）`
                            );
                          }
                        });
                      }}
                      className="px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 text-[10px] text-emerald-200 font-medium inline-flex items-center gap-1 cursor-pointer transition"
                      title={
                        isMultitrackSnap
                          ? '从对话内容中推断各硬件席位的真实姓名与身份画像（不改写音轨归属）'
                          : '结合对话内容、问答逻辑与自我介绍重新辨别发言人并推断身份姓名'
                      }
                    >
                      {isAnalyzingSpeakers && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                      <span>{isMultitrackSnap ? '身份提取' : '内容辨人'}</span>
                    </button>
                    {snap.scenario === 'chat' && !isMultitrackSnap && (() => {
                      const pinnedSpk = snap.pinnedSpeakerId
                        ? snap.speakers.find((s) => s.id === snap.pinnedSpeakerId)
                        : null;
                      const fallbackPinTarget =
                        snap.speakers.find((s) => s.id === selectedProfileSpeakerId) ??
                        (snap.utterances.length > 0
                          ? snap.speakers.find(
                              (s) => s.id === snap.utterances[snap.utterances.length - 1].speakerId
                            )
                          : undefined) ??
                        snap.speakers[0];
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            if (pinnedSpk) {
                              setLivePinnedSpeaker(null);
                              onNotify('已取消固定发言人，恢复自动识别');
                            } else if (fallbackPinTarget) {
                              setLivePinnedSpeaker(fallbackPinTarget.id);
                              onNotify(
                                `已固定当前发言人「${fallbackPinTarget.name}」（更倾向不切换，声纹差异过大时将建议分离）`
                              );
                            }
                          }}
                          title={
                            pinnedSpk
                              ? `当前已固定「${pinnedSpk.name}」（更倾向不切换），点击取消固定`
                              : '固定当前发言人：更倾向不切换，仅声纹差异过大时建议分离其他发言人'
                          }
                          className={`px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer transition ${
                            pinnedSpk
                              ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 font-medium'
                              : 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300'
                          }`}
                        >
                          {pinnedSpk ? (
                            <>
                              <PinOff className="w-2.5 h-2.5" />
                              <span className="max-w-[84px] truncate">已固定:{pinnedSpk.name}</span>
                            </>
                          ) : (
                            <>
                              <Pin className="w-2.5 h-2.5" />
                              <span>固定发言人</span>
                            </>
                          )}
                        </button>
                      );
                    })()}
                  </>
                );
              })()}
              <button
                type="button"
                onClick={() => setAggregateTranscript((v) => !v)}
                className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition ${
                  aggregateTranscript
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200 font-medium'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
                title="在确认发言人后自动聚合连续同发言人短句，避免过短内容独占区块"
              >
                {aggregateTranscript ? '已聚合' : '逐句'}
              </button>
              {snap.llmStatus === 'disabled' ? (
                <span className="text-zinc-500">仅实时转写</span>
              ) : (
                <>
                  <span className="text-zinc-400">
                    待传 <strong className="text-amber-300">{pendingStats.count}</strong>段/
                    <strong className="text-amber-300">{pendingStats.chars}</strong>字
                  </span>
                  {pendingStats.count > 0 && snap.llmStatus !== 'thinking' && (
                    <button
                      type="button"
                      onClick={handleRequestInsightClick}
                      className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[10px] font-medium cursor-pointer transition"
                    >
                      立即分析
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
            );
          })()}

          {speakerSuggestion && speakerSuggestion.candidates.length > 0 && (
            <div className="shrink-0 mx-3 mt-2.5 rounded-xl border border-amber-500/45 bg-amber-950/25 p-2.5 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold text-amber-200 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      已改为「{speakerSuggestion.targetSpeakerName}」，建议同步修改其他关联发言人
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-200/75">
                    检测到 {speakerSuggestion.candidates.length} 段声纹或内容关联的历史语音：
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSpeakerSuggestion(null)}
                  className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer shrink-0"
                >
                  忽略
                </button>
              </div>

              <div className="max-h-32 overflow-y-auto space-y-1 pr-0.5">
                {speakerSuggestion.candidates.map((cand) => {
                  const candUtt = snap.utterances.find((x) => x.id === cand.utteranceId);
                  if (!candUtt) return null;
                  const checked = speakerSuggestion.selectedIds.includes(cand.utteranceId);
                  const oldName = speakerMap.get(candUtt.speakerId)?.speaker.name ?? '发言人';
                  return (
                    <label
                      key={cand.utteranceId}
                      className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-950/75 px-2 py-1.5 cursor-pointer hover:border-zinc-700"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSpeakerSuggestion((prev) => {
                            if (!prev) return null;
                            const nextIds = e.target.checked
                              ? [...prev.selectedIds, cand.utteranceId]
                              : prev.selectedIds.filter((id) => id !== cand.utteranceId);
                            return { ...prev, selectedIds: nextIds };
                          });
                        }}
                        className="mt-0.5 shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-1.5 text-[10px]">
                          <span className="text-zinc-400">
                            <span className="font-mono text-blue-400 mr-1">
                              [{formatLiveMmSs(candUtt.startMs)}]
                            </span>
                            原：{oldName}
                          </span>
                          <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            {cand.reason}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-200 truncate">{candUtt.text}</p>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setSpeakerSuggestion(null)}
                  className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-300 cursor-pointer"
                >
                  暂不修改
                </button>
                <button
                  type="button"
                  disabled={speakerSuggestion.selectedIds.length === 0}
                  onClick={() => {
                    const count = speakerSuggestion.selectedIds.length;
                    batchAssignLiveSpeaker(
                      speakerSuggestion.selectedIds,
                      speakerSuggestion.targetSpeakerId,
                      applyToLabel
                    );
                    onNotify(
                      `已将 ${count} 段关联语音同步修改为「${speakerSuggestion.targetSpeakerName}」`
                    );
                    setSpeakerSuggestion(null);
                  }}
                  className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-zinc-950 font-semibold text-[11px] cursor-pointer"
                >
                  一键全部修改 ({speakerSuggestion.selectedIds.length})
                </button>
              </div>
            </div>
          )}

          <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={transcriptScrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
              setAutoScroll(atBottom);
            }}
            className="flex-1 overflow-y-auto p-3 space-y-2.5"
          >
            {snap.utterances.length === 0 && activePartials.length === 0 && (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500 text-center px-4">
                {isListenMode
                  ? '正在实时聆听讲座/分享，开口即实时显示听到的文字…'
                  : '正在实时聆听对话，开口说话即实时显示听到的文字…'}
              </div>
            )}

            {displayBlocks.map((block) => {
              const spkInfo = speakerMap.get(block.speakerId);
              const color = SPEAKER_COLORS[(spkInfo?.idx ?? 0) % SPEAKER_COLORS.length];
              const spkName = spkInfo?.speaker.name ?? '发言人';
              const uncertain = block.isUncertain;
              const blockSummaries = block.utteranceIds.flatMap(
                (id) => summariesAfterUtt.get(id) ?? []
              );
              const blockStates = block.utteranceIds.map(
                (id) => uploadStates.get(id) ?? 'none'
              );
              const uploadState = blockStates.includes('uploading')
                ? 'uploading'
                : blockStates.includes('pending')
                  ? 'pending'
                  : blockStates.includes('uploaded')
                    ? 'uploaded'
                    : 'none';
              const isHighlighted = block.utteranceIds.includes(highlightedUttId ?? '');
              const firstUtt = block.utterances[0];
              const correctedUtts = block.utterances.filter(
                (u) => u.correctionStatus === 'done' && u.rawText && u.rawText !== u.text
              );
              const streamingUtt = block.utterances.find(
                (u) => u.correctionStatus === 'streaming'
              );
              const blockQuotes = isPodcastSession
                ? (snap.goldenQuotes ?? []).filter(
                    (gq) =>
                      !gq.pendingBind &&
                      gq.utteranceIds.some((id) => block.utteranceIds.includes(id))
                  )
                : [];
              const isBlockGolden = blockQuotes.length > 0;
              const blockActiveRetakes = isPodcastSession
                ? (snap.editSuggestions ?? []).filter(
                    (s) =>
                      s.kind === 'retake' &&
                      s.status !== 'dismissed' &&
                      s.affectedUtteranceIds.some((id) => block.utteranceIds.includes(id))
                  )
                : [];

              const cardStyle = isBlockGolden
                ? 'border border-amber-400/65 bg-amber-950/15 shadow-[0_0_0_1px_rgba(251,191,36,0.18)]'
                : uploadState === 'uploading'
                  ? 'border border-blue-500/50 bg-blue-500/5'
                  : uploadState === 'pending'
                    ? 'border border-dashed border-amber-500/50 bg-amber-500/5'
                    : `border ${color.border} bg-zinc-900/60`;

              return (
                <React.Fragment key={block.id}>
                  <div
                    onContextMenu={(e) =>
                      openSpeakerCtxMenu(e, { kind: 'utterance', utteranceId: firstUtt.id })
                    }
                    title={
                      block.utterances.length > 1
                        ? '已聚合连续同发言人段落（点击发言人改全段，右键单句可单独拆分修改）'
                        : '右键可切换或新建发言人'
                    }
                    className={`relative rounded-xl ${cardStyle} ${
                      isHighlighted ? 'ring-2 ring-cyan-400/80 transition-shadow' : ''
                    } p-2.5 space-y-1.5`}
                  >
                    <div className="flex items-center gap-1.5 text-xs flex-wrap">
                      <button
                        type="button"
                        onClick={() =>
                          setEditingUttId(editingUttId === block.id ? null : block.id)
                        }
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer ${color.badge}`}
                        title="点击纠正发言人"
                      >
                        {spkName}
                        {uncertain ? ' ?' : ''}
                      </button>
                      {uncertain && (
                        <button
                          type="button"
                          onClick={() => {
                            batchAssignLiveSpeaker(
                              block.utteranceIds,
                              block.speakerId,
                              applyToLabel
                            );
                            triggerSpeakerSuggestion(
                              firstUtt.id,
                              block.speakerId,
                              spkName
                            );
                          }}
                          className="px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[10px] text-emerald-300 cursor-pointer transition"
                          title="确认该发言人归属，并自动聚合相邻同发言人段落"
                        >
                          确认
                        </button>
                      )}
                      <span className="text-[10px] font-mono text-zinc-500">
                        {block.utterances.length > 1
                          ? `${formatLiveMmSs(block.startMs)} - ${formatLiveMmSs(block.endMs)}`
                          : formatLiveMmSs(block.startMs)}
                      </span>
                      {block.utterances.length > 1 && (
                        <span className="px-1.5 py-0.2 rounded bg-zinc-800/90 border border-zinc-700/80 text-[9.5px] font-mono text-zinc-400">
                          合 {block.utterances.length} 段
                        </span>
                      )}
                      {block.voiceprintCluster && (
                        <span
                          title={
                            block.voiceprintConfidence
                              ? `声纹标识：${block.voiceprintCluster} · 匹配度 ${Math.round(
                                  block.voiceprintConfidence * 100
                                )}%`
                              : `声纹标识：${block.voiceprintCluster}`
                          }
                          className="px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-950/70 text-[10px] font-mono text-zinc-400"
                        >
                          声纹 {block.voiceprintCluster}
                          {typeof block.voiceprintConfidence === 'number'
                            ? ` · ${Math.round(block.voiceprintConfidence * 100)}%`
                            : ''}
                        </span>
                      )}
                      {block.speakerSource === 'track' && (
                        <span
                          title={block.speakerReason || '由硬件独立音轨自动分角色'}
                          className="px-1.5 py-0.5 rounded border border-teal-500/40 bg-teal-500/15 text-[10px] text-teal-300"
                        >
                          音轨分角色
                        </span>
                      )}
                      {block.speakerSource === 'hybrid' && (
                        <span
                          title={block.speakerReason || '声纹特征与对话内容交叉印证'}
                          className="px-1.5 py-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 text-[10px] text-emerald-300"
                        >
                          声纹+内容
                        </span>
                      )}
                      {block.speakerSource === 'content' && (
                        <span
                          title={block.speakerReason || '基于对话内容与上下文分析'}
                          className="px-1.5 py-0.5 rounded border border-cyan-500/35 bg-cyan-500/10 text-[10px] text-cyan-300"
                        >
                          内容分析
                          {typeof block.contentConfidence === 'number'
                            ? ` · ${Math.round(block.contentConfidence * 100)}%`
                            : ''}
                        </span>
                      )}

                      <div className="ml-auto flex items-center gap-1.5">
                        {streamingUtt && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px]">
                            <Sparkles className="w-2.5 h-2.5 animate-pulse" />
                            <span>纠错中…</span>
                          </span>
                        )}
                        {block.utterances.some((u) => u.refinedByCloud) && (
                          <span
                            title="已由在线 API 完成二次精准识别替换"
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300"
                          >
                            <Sparkles className="w-2.5 h-2.5" />
                            <span>云端精修</span>
                          </span>
                        )}
                        {correctedUtts.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              correctedUtts.forEach((u) =>
                                revertLiveUtteranceCorrection(u.id)
                              );
                            }}
                            title={`原识别文本：${correctedUtts
                              .map((u) => u.rawText)
                              .join(' ')}\n点击还原为原始识别文本`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 text-[10px] cursor-pointer transition"
                          >
                            <Sparkles className="w-2.5 h-2.5" />
                            <span>已纠错 · 还原</span>
                          </button>
                        )}
                        {uploadState === 'uploaded' && (
                          <span className="text-[10px] text-emerald-400/90">✓ 已上传</span>
                        )}
                        {uploadState === 'uploading' && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-blue-300">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>分析中</span>
                          </span>
                        )}
                        {uploadState === 'pending' && (
                          <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-300 text-[10px]">
                            待上传
                          </span>
                        )}
                      </div>
                    </div>

                    {block.splitSuggestion && (
                      <div className="rounded-lg border border-amber-500/45 bg-amber-950/30 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-amber-200 leading-snug">
                          {block.splitSuggestion.reason}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              const res = applySplitSpeakerSuggestion(firstUtt.id);
                              if (res) {
                                triggerSpeakerSuggestion(firstUtt.id, res.speakerId, res.speakerName);
                                onNotify(`已分离为「${res.speakerName}」`);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-[10px] cursor-pointer transition"
                          >
                            一键分离
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              dismissSplitSpeakerSuggestion(firstUtt.id);
                              onNotify('已保持归属当前发言人');
                            }}
                            className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-[10px] cursor-pointer transition"
                          >
                            保持当前
                          </button>
                        </div>
                      </div>
                    )}

                    {editingUttId === block.id && (
                      <div className="mt-1 p-2.5 rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl space-y-2">
                        {block.utterances.length > 1 && (
                          <div className="text-[10.5px] text-cyan-300/90">
                            将同步修改本聚合块内 {block.utterances.length} 段发言（右键单句可单独拆分修改）
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {snap.speakers.map((sp) => (
                            <div key={sp.id} className="inline-flex items-center gap-1">
                              {renamingSpeakerId === sp.id ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    const nextName = renameDraft.trim();
                                    if (nextName) {
                                      renameLiveSpeaker(sp.id, nextName);
                                      if (block.speakerId !== sp.id) {
                                        if (block.utterances.length > 1) {
                                          batchAssignLiveSpeaker(
                                            block.utteranceIds,
                                            sp.id,
                                            applyToLabel
                                          );
                                        } else {
                                          assignLiveSpeaker(
                                            firstUtt.id,
                                            sp.id,
                                            applyToLabel
                                          );
                                        }
                                      }
                                      triggerSpeakerSuggestion(
                                        firstUtt.id,
                                        sp.id,
                                        nextName
                                      );
                                      onNotify(`已将发言人更名为「${nextName}」`);
                                    }
                                    setRenamingSpeakerId(null);
                                    setEditingUttId(null);
                                  }}
                                  className="inline-flex items-center gap-1"
                                >
                                  <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    autoFocus
                                    placeholder="输入新名字"
                                    className="w-24 px-1.5 py-0.5 rounded bg-zinc-950 border border-blue-500 text-xs text-zinc-100 outline-none"
                                  />
                                  <button
                                    type="submit"
                                    className="px-1.5 py-0.5 rounded bg-blue-600 text-[10px] text-white cursor-pointer"
                                  >
                                    保存
                                  </button>
                                  {unusedPresetNames.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1 ml-1">
                                      {unusedPresetNames.map((pname) => (
                                        <button
                                          key={pname}
                                          type="button"
                                          onClick={() => {
                                            renameLiveSpeaker(sp.id, pname);
                                            if (block.speakerId !== sp.id) {
                                              if (block.utterances.length > 1) {
                                                batchAssignLiveSpeaker(
                                                  block.utteranceIds,
                                                  sp.id,
                                                  applyToLabel
                                                );
                                              } else {
                                                assignLiveSpeaker(
                                                  firstUtt.id,
                                                  sp.id,
                                                  applyToLabel
                                                );
                                              }
                                            }
                                            triggerSpeakerSuggestion(firstUtt.id, sp.id, pname);
                                            onNotify(`已将发言人更名为「${pname}」`);
                                            setRenamingSpeakerId(null);
                                            setEditingUttId(null);
                                          }}
                                          className="px-1.5 py-0.5 rounded border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[10px] text-cyan-200 cursor-pointer"
                                        >
                                          {pname}
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </form>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (block.utterances.length > 1) {
                                        batchAssignLiveSpeaker(
                                          block.utteranceIds,
                                          sp.id,
                                          applyToLabel
                                        );
                                      } else {
                                        assignLiveSpeaker(
                                          firstUtt.id,
                                          sp.id,
                                          applyToLabel
                                        );
                                      }
                                      triggerSpeakerSuggestion(
                                        firstUtt.id,
                                        sp.id,
                                        sp.name
                                      );
                                      setEditingUttId(null);
                                    }}
                                    className={`px-2 py-1 rounded text-xs cursor-pointer border ${
                                      sp.id === block.speakerId
                                        ? 'bg-blue-600 text-white border-blue-500'
                                        : 'bg-zinc-800 text-zinc-200 border-zinc-700 hover:bg-zinc-700'
                                    }`}
                                  >
                                    {sp.name}
                                  </button>
                                  <button
                                    type="button"
                                    title={`修改「${sp.name}」的名字`}
                                    onClick={() => {
                                      setRenamingSpeakerId(sp.id);
                                      setRenameDraft(sp.name);
                                    }}
                                    className="px-1 py-0.5 rounded text-[10px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                                  >
                                    改名
                                  </button>
                                </>
                              )}
                            </div>
                          ))}
                        </div>
                        {unusedPresetNames.length > 0 && (
                          <div className="pt-1 border-t border-zinc-800/80 space-y-1">
                            <div className="text-[10px] text-zinc-400">快捷备选（点击新建并切换）</div>
                            <div className="flex flex-wrap gap-1.5">
                              {unusedPresetNames.map((pname) => (
                                <button
                                  key={pname}
                                  type="button"
                                  onClick={() => {
                                    const roleGuess: LiveSpeakerRole =
                                      pname === '我' || pname === form.selfName.trim()
                                        ? 'self'
                                        : 'counterpart';
                                    const added =
                                      block.utterances.length > 1
                                        ? batchAddAndAssignLiveSpeaker(
                                            block.utteranceIds,
                                            pname,
                                            roleGuess,
                                            applyToLabel
                                          )
                                        : addAndAssignLiveSpeaker(
                                            firstUtt.id,
                                            pname,
                                            roleGuess,
                                            applyToLabel
                                          );
                                    triggerSpeakerSuggestion(firstUtt.id, added.id, added.name);
                                    onNotify(`已选择「${added.name}」并切换当前发言`);
                                    setEditingUttId(null);
                                  }}
                                  className="px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 cursor-pointer transition"
                                >
                                  + {pname}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        <label className="flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={applyToLabel}
                            onChange={(e) => setApplyToLabel(e.target.checked)}
                          />
                          <span>此后同一声纹都归为此人</span>
                        </label>
                      </div>
                    )}

                    <p
                      className={`text-[13px] leading-relaxed ${
                        uploadState === 'pending' ? 'text-zinc-200' : 'text-zinc-100'
                      }`}
                    >
                      {block.utterances.map((u, uIdx) => {
                        const prevU = uIdx > 0 ? block.utterances[uIdx - 1] : null;
                        const sep = prevU
                          ? separatorBetweenUtterances(prevU.text, u.text)
                          : '';
                        const isUttHighlighted = highlightedUttId === u.id;
                        return (
                          <React.Fragment key={u.id}>
                            {sep}
                            <span
                              id={`live-utt-${u.id}`}
                              onContextMenu={(e) =>
                                openSpeakerCtxMenu(e, {
                                  kind: 'utterance',
                                  utteranceId: u.id,
                                })
                              }
                              title={
                                isPodcastSession
                                  ? block.utterances.length > 1
                                    ? `右键可单独拆分修改此句发言人或标金句 [${formatLiveMmSs(u.startMs)}]`
                                    : '右键可切换发言人、标金句或标记剪辑'
                                  : block.utterances.length > 1
                                    ? `右键可单独拆分修改此句发言人 [${formatLiveMmSs(u.startMs)}]`
                                    : '右键可切换或新建发言人'
                              }
                              className={
                                isUttHighlighted
                                  ? 'bg-cyan-500/25 text-cyan-50 rounded px-0.5'
                                  : undefined
                              }
                            >
                              {isPodcastSession && showEditMarks
                                ? buildUtteranceRenderSegments(u, snap.editSuggestions ?? []).map(
                                    (seg, sIdx) => {
                                      if (
                                        seg.kind === 'retake_cut' ||
                                        seg.kind === 'retake_trigger' ||
                                        seg.kind === 'manual_cut'
                                      ) {
                                        return (
                                          <span
                                            key={sIdx}
                                            className="line-through text-zinc-500 bg-rose-950/35 decoration-rose-400/80 rounded px-0.5"
                                            title={seg.suggestion?.title || '重说剪辑建议（仅标记，未实际剪辑）'}
                                          >
                                            {seg.text}
                                          </span>
                                        );
                                      }
                                      if (seg.kind === 'filler_suggested') {
                                        return (
                                          <button
                                            key={sIdx}
                                            type="button"
                                            onClick={() => {
                                              if (seg.suggestion) {
                                                setLiveEditSuggestionStatus(
                                                  seg.suggestion.id,
                                                  'accepted'
                                                );
                                              }
                                            }}
                                            title={`${seg.suggestion?.fillerCategory || '口语词'}：点击标记剪掉`}
                                            className="mx-0.5 px-1 rounded bg-amber-500/15 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 cursor-pointer transition"
                                          >
                                            {seg.text}
                                          </button>
                                        );
                                      }
                                      if (seg.kind === 'filler_accepted') {
                                        return (
                                          <button
                                            key={sIdx}
                                            type="button"
                                            onClick={() => {
                                              if (seg.suggestion) {
                                                setLiveEditSuggestionStatus(
                                                  seg.suggestion.id,
                                                  'suggested'
                                                );
                                              }
                                            }}
                                            title="已采纳剪辑建议（仅做标记，未实际剪辑）：点击恢复为待定"
                                            className="mx-0.5 px-1 rounded bg-rose-500/15 border border-rose-500/40 text-rose-300 line-through cursor-pointer transition"
                                          >
                                            {seg.text}
                                          </button>
                                        );
                                      }
                                      return <React.Fragment key={sIdx}>{seg.text}</React.Fragment>;
                                    }
                                  )
                                : u.text}
                            </span>
                          </React.Fragment>
                        );
                      })}
                    </p>
                    {streamingUtt && streamingUtt.streamingCorrectedText && (
                      <div className="mt-1 px-2.5 py-1.5 rounded-lg bg-cyan-950/35 border border-cyan-500/25 text-xs text-cyan-200 leading-relaxed flex items-start gap-1.5">
                        <Sparkles className="w-3 h-3 text-cyan-400 shrink-0 mt-0.5 animate-pulse" />
                        <span>
                          {streamingUtt.streamingCorrectedText}
                          <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-cyan-400/80 animate-pulse" />
                        </span>
                      </div>
                    )}
                  </div>

                  {blockSummaries.map((ts, idx) => (
                    <div
                      key={`${block.id}-sum-${idx}`}
                      className="mx-1 px-2.5 py-1.5 rounded-lg bg-zinc-900/90 border border-zinc-800 text-[11px] text-zinc-400 flex items-center gap-2"
                    >
                      <Sparkles className="w-3 h-3 text-blue-400 shrink-0" />
                      <span>
                        <strong className="text-zinc-300">
                          {speakerMap.get(ts.speakerId)?.speaker.name ?? '发言'}小结：
                        </strong>
                        {ts.summary}
                      </span>
                    </div>
                  ))}
                </React.Fragment>
              );
            })}

            {snap.captureMode !== 'multitrack' && activePartials.length > 0 && (
              <div
                onContextMenu={(e) =>
                  openSpeakerCtxMenu(e, {
                    kind: 'partial',
                    startMs: activePartials[0].startMs,
                    partialKey: getLivePartialKey(activePartials[0], snap.captureMode),
                  })
                }
                title="右键可切换或新建发言人"
                className="rounded-xl border border-cyan-500/40 bg-cyan-950/20 p-2.5 space-y-1.5 shadow-sm"
              >
                <div className="flex items-center gap-2 text-xs">
                  {activePartials[0].speakerId && speakerMap.get(activePartials[0].speakerId) && (
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                        SPEAKER_COLORS[
                          (speakerMap.get(activePartials[0].speakerId)!.idx) % SPEAKER_COLORS.length
                        ].badge
                      }`}
                    >
                      {speakerMap.get(activePartials[0].speakerId)!.speaker.name}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1.5 text-[10px] text-cyan-300 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                    <span>实时听写中…</span>
                  </span>
                </div>
                <p className="text-[13px] text-zinc-100 leading-relaxed">
                  {activePartials[0].text}
                  <span className="inline-block w-1.5 h-4 ml-0.5 align-middle bg-cyan-400/80 animate-pulse" />
                </p>
              </div>
            )}
          </div>

          {!autoScroll && (
            <button
              type="button"
              onClick={() => {
                setAutoScroll(true);
                const el = transcriptScrollRef.current;
                if (el) el.scrollTop = el.scrollHeight;
              }}
              className="absolute bottom-4 right-4 px-3 py-1.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium shadow-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5" />
              <span>回到最新</span>
            </button>
          )}
          </div>

          {snap.captureMode === 'multitrack' &&
            (snap.phase === 'recording' ||
              snap.phase === 'paused' ||
              activePartials.length > 0) && (() => {
              const enabledLiveTracks = (snap.trackMappings ?? []).filter((m) => m.enabled);
              const partialsByCh = new Map<number, typeof activePartials[number]>();
              const extraPartials: typeof activePartials = [];
              for (const p of activePartials) {
                if (
                  typeof p.trackChannelIndex === 'number' &&
                  enabledLiveTracks.some((tm) => tm.channelIndex === p.trackChannelIndex)
                ) {
                  partialsByCh.set(p.trackChannelIndex, p);
                } else {
                  extraPartials.push(p);
                }
              }
              const activeWritingCount = activePartials.length;
              return (
                <div className="shrink-0 border-t border-zinc-800 bg-zinc-950/95 p-2.5 space-y-2 max-h-[44%] overflow-y-auto">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          activeWritingCount > 0 ? 'bg-cyan-400 animate-pulse' : 'bg-zinc-600'
                        }`}
                      />
                      <span>多轨并行录入</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${
                        activeWritingCount >= 2
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : activeWritingCount === 1
                            ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                            : 'bg-zinc-900 border-zinc-800 text-zinc-500'
                      }`}
                    >
                      {activeWritingCount > 0
                        ? `${activeWritingCount} 轨同时录入中`
                        : '等待各轨发言'}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    {enabledLiveTracks.map((tm) => {
                      const p = partialsByCh.get(tm.channelIndex);
                      const spkId = p?.speakerId || tm.speakerId;
                      const spkInfo = speakerMap.get(spkId);
                      const color =
                        SPEAKER_COLORS[(spkInfo?.idx ?? tm.channelIndex) % SPEAKER_COLORS.length];
                      const spkName = spkInfo?.speaker.name ?? tm.speakerName;
                      const chLevel = liveChannelLevels[tm.channelIndex] ?? 0;
                      const isActive = liveTrackStatus.activeChannels.includes(tm.channelIndex);
                      const isBleed = !p && liveTrackStatus.bleedChannels.includes(tm.channelIndex);
                      const isLowLevel =
                        !p &&
                        !isActive &&
                        !isBleed &&
                        (liveTrackStatus.lowLevelChannels.includes(tm.channelIndex) ||
                          (chLevel > 0.0015 && chLevel < 0.015));
                      const pKey = p
                        ? getLivePartialKey(p, snap.captureMode)
                        : `ch_${tm.channelIndex}`;
                      return (
                        <div
                          key={`mt-box-${tm.channelIndex}`}
                          onContextMenu={(e) => {
                            if (p) {
                              openSpeakerCtxMenu(e, {
                                kind: 'partial',
                                startMs: p.startMs,
                                partialKey: pKey,
                              });
                            }
                          }}
                          title={
                            p
                              ? '正在实时录入本轨文字（右键可切换发言人）'
                              : isLowLevel
                                ? `轨 ${tm.channelIndex + 1} (${tm.channelLabel}) 低电平内容已弱化，不进行文字转录`
                                : isBleed
                                  ? `轨 ${tm.channelIndex + 1} (${tm.channelLabel}) 串音已抑制，不进行文字转录`
                                  : `轨 ${tm.channelIndex + 1} (${tm.channelLabel}) 待机中`
                          }
                          className={`rounded-xl border p-2 transition ${
                            p
                              ? `${color.border} bg-zinc-900/90 shadow-sm`
                              : isLowLevel || isBleed
                                ? 'border-zinc-800/60 bg-zinc-900/25 opacity-65'
                                : 'border-zinc-800/80 bg-zinc-900/40'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="px-1 py-0.2 rounded bg-zinc-800 border border-zinc-700 text-[9.5px] font-mono text-zinc-400 shrink-0">
                                轨 {tm.channelIndex + 1}
                              </span>
                              <span
                                className={`px-1.5 py-0.2 rounded border text-[10.5px] font-semibold truncate ${color.badge}`}
                              >
                                {spkName}
                              </span>
                              <span
                                className="w-8 h-1 rounded-full bg-zinc-800 overflow-hidden shrink-0"
                                title={isLowLevel ? '低电平已弱化' : '当前音轨电平'}
                              >
                                <span
                                  className={`block h-full transition-all duration-75 ${
                                    isLowLevel
                                      ? 'bg-zinc-500/70'
                                      : isBleed
                                        ? 'bg-amber-400/70'
                                        : 'bg-emerald-400'
                                  }`}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round(chLevel * (isLowLevel ? 50 : 140))
                                    )}%`,
                                  }}
                                />
                              </span>
                            </div>
                            {p ? (
                              <span className="inline-flex items-center gap-1 text-[10px] text-cyan-300 font-mono shrink-0">
                                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                                <span>{formatLiveMmSs(p.startMs)} 录入中</span>
                              </span>
                            ) : isBleed ? (
                              <span className="text-[10px] text-amber-400/80 shrink-0">防串音</span>
                            ) : isLowLevel ? (
                              <span className="text-[10px] text-zinc-500 shrink-0">低电平跳过</span>
                            ) : (
                              <span className="text-[10px] text-zinc-500 shrink-0">待机</span>
                            )}
                          </div>
                          {p ? (
                            <p className="text-[12.5px] text-zinc-100 leading-relaxed break-words">
                              {p.text}
                              <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-cyan-400/80 animate-pulse" />
                            </p>
                          ) : (
                            <p className="text-[11px] text-zinc-600">
                              {isBleed
                                ? '串音已抑制，不进行文字转录'
                                : isLowLevel
                                  ? '低电平信号已弱化，不进行文字转录'
                                  : '等待发言…'}
                            </p>
                          )}
                        </div>
                      );
                    })}

                    {extraPartials.map((p, idx) => {
                      const pKey = getLivePartialKey(p, snap.captureMode);
                      const spkInfo = p.speakerId ? speakerMap.get(p.speakerId) : undefined;
                      const color =
                        SPEAKER_COLORS[(spkInfo?.idx ?? idx) % SPEAKER_COLORS.length];
                      return (
                        <div
                          key={`mt-extra-${pKey}-${idx}`}
                          onContextMenu={(e) =>
                            openSpeakerCtxMenu(e, {
                              kind: 'partial',
                              startMs: p.startMs,
                              partialKey: pKey,
                            })
                          }
                          className={`rounded-xl border ${color.border} bg-zinc-900/90 p-2 shadow-sm`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                            <span
                              className={`px-1.5 py-0.2 rounded border text-[10.5px] font-semibold ${color.badge}`}
                            >
                              {spkInfo?.speaker.name ?? '发言人'}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[10px] text-cyan-300 font-mono">
                              <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                              <span>{formatLiveMmSs(p.startMs)} 录入中</span>
                            </span>
                          </div>
                          <p className="text-[12.5px] text-zinc-100 leading-relaxed break-words">
                            {p.text}
                            <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-cyan-400/80 animate-pulse" />
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

        </aside>
      </div>

      <RecordingCompleteModal
        open={showCompleteModal && snap.phase === 'stopped'}
        snap={snap}
        importingTarget={importingTarget}
        onSelectTarget={handleImportToWorkspace}
        onClose={() => {
          setShowCompleteModal(false);
          resetForNewRecording();
          onReturnToWelcome?.();
        }}
      />
    </div>
  );
};

interface LiveSpeakerContextSectionProps {
  target:
    | { kind: 'utterance'; utteranceId: string }
    | { kind: 'partial'; startMs: number; partialKey?: string };
  unusedPresetNames: string[];
  selfNameInput: string;
  allowAddSpeakerInLive: boolean;
  initialApplyToLabel: boolean;
  onChangeApplyToLabel: (next: boolean) => void;
  onTriggerSpeakerSuggestion: (uttId: string, speakerId: string, speakerName: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const LiveSpeakerContextSection: React.FC<LiveSpeakerContextSectionProps> = ({
  target,
  unusedPresetNames,
  selfNameInput,
  allowAddSpeakerInLive,
  initialApplyToLabel,
  onChangeApplyToLabel,
  onTriggerSpeakerSuggestion,
  onNotify,
  onClose,
}) => {
  const snap = useLiveSession();
  const [applyToLabel, setApplyToLabel] = useState(initialApplyToLabel);
  const [creatingNewSpeaker, setCreatingNewSpeaker] = useState(false);
  const [newSpeakerName, setNewSpeakerName] = useState('');
  const [newSpeakerRole, setNewSpeakerRole] = useState<LiveSpeakerRole>('counterpart');

  const activePartials =
    snap.partials && snap.partials.length > 0
      ? snap.partials
      : snap.partial
        ? [snap.partial]
        : [];
  const targetUtt =
    target.kind === 'utterance'
      ? snap.utterances.find((x) => x.id === target.utteranceId)
      : undefined;
  const targetPartial =
    target.kind === 'partial'
      ? ((target.partialKey
          ? activePartials.find(
              (p) => getLivePartialKey(p, snap.captureMode) === target.partialKey
            )
          : undefined) ?? snap.partial)
      : undefined;
  const currentSpeakerId =
    target.kind === 'utterance'
      ? (targetUtt?.speakerId ?? '')
      : (targetPartial?.speakerId ?? '');

  const updateApplyToLabel = (next: boolean) => {
    setApplyToLabel(next);
    onChangeApplyToLabel(next);
  };

  const handleCreateAndAssign = () => {
    const trimmed = newSpeakerName.trim();
    if (!trimmed) return;
    if (target.kind === 'utterance' && targetUtt) {
      const added = addAndAssignLiveSpeaker(
        targetUtt.id,
        trimmed,
        newSpeakerRole,
        applyToLabel
      );
      onTriggerSpeakerSuggestion(targetUtt.id, added.id, added.name);
      onNotify(`已新建发言人「${added.name}」并切换当前语句`);
    } else if (target.kind === 'partial') {
      const { speaker: added, assignedUtteranceId } = addAndAssignLivePartialSpeaker(
        trimmed,
        newSpeakerRole,
        applyToLabel,
        target.startMs,
        target.partialKey
      );
      if (assignedUtteranceId) {
        onTriggerSpeakerSuggestion(assignedUtteranceId, added.id, added.name);
      }
      onNotify(`已新建发言人「${added.name}」并切换当前听写`);
    }
    onClose();
  };

  return (
    <div className="px-1 py-0.5 space-y-1">
      <div className="max-h-44 overflow-y-auto space-y-0.5">
        {snap.speakers.map((sp, sIdx) => {
          const c = SPEAKER_COLORS[sIdx % SPEAKER_COLORS.length];
          const isCurrent = sp.id === currentSpeakerId;
          return (
            <button
              key={sp.id}
              type="button"
              onClick={() => {
                if (target.kind === 'utterance' && targetUtt) {
                  assignLiveSpeaker(targetUtt.id, sp.id, applyToLabel);
                  onTriggerSpeakerSuggestion(targetUtt.id, sp.id, sp.name);
                } else if (target.kind === 'partial') {
                  const assignedUttId = assignLivePartialSpeaker(
                    sp.id,
                    applyToLabel,
                    target.startMs,
                    target.partialKey
                  );
                  if (assignedUttId) {
                    onTriggerSpeakerSuggestion(assignedUttId, sp.id, sp.name);
                  }
                }
                onClose();
              }}
              className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 cursor-pointer transition ${
                isCurrent
                  ? 'bg-blue-600/20 text-blue-200 border border-blue-500/40'
                  : 'hover:bg-zinc-800 text-zinc-200 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 border ${c.badge}`} />
                <span className="truncate font-medium">{sp.name}</span>
                <span className="text-[10px] text-zinc-500 shrink-0">
                  {sp.role === 'self' ? '我方' : '对方'}
                </span>
              </span>
              {isCurrent && <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />}
            </button>
          );
        })}
      </div>

      {unusedPresetNames.length > 0 && (
        <>
          <div className="my-1 border-t border-zinc-800" />
          <div className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cyan-400/90">
            快捷备选
          </div>
          <div className="flex flex-wrap gap-1 px-1 pb-0.5">
            {unusedPresetNames.map((pname) => (
              <button
                key={pname}
                type="button"
                onClick={() => {
                  const roleGuess: LiveSpeakerRole =
                    pname === '我' || pname === selfNameInput.trim() ? 'self' : 'counterpart';
                  if (target.kind === 'utterance' && targetUtt) {
                    const added = addAndAssignLiveSpeaker(
                      targetUtt.id,
                      pname,
                      roleGuess,
                      applyToLabel
                    );
                    onTriggerSpeakerSuggestion(targetUtt.id, added.id, added.name);
                    onNotify(`已选择备选「${added.name}」并切换当前语句`);
                  } else if (target.kind === 'partial') {
                    const { speaker: added, assignedUtteranceId } =
                      addAndAssignLivePartialSpeaker(
                        pname,
                        roleGuess,
                        applyToLabel,
                        target.startMs,
                        target.partialKey
                      );
                    if (assignedUtteranceId) {
                      onTriggerSpeakerSuggestion(assignedUtteranceId, added.id, added.name);
                    }
                    onNotify(`已选择备选「${added.name}」并切换当前听写`);
                  }
                  onClose();
                }}
                className="px-2 py-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 cursor-pointer transition"
              >
                + {pname}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="my-1 border-t border-zinc-800" />
      <label className="px-1.5 py-1 flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
        <input
          type="checkbox"
          checked={applyToLabel}
          onChange={(e) => updateApplyToLabel(e.target.checked)}
        />
        <span>此后同一声纹都归为此人</span>
      </label>

      {allowAddSpeakerInLive && (
        <>
          <div className="my-1 border-t border-zinc-800" />
          {!creatingNewSpeaker ? (
            <button
              type="button"
              onClick={() => setCreatingNewSpeaker(true)}
              className="w-full px-2 py-1.5 rounded-lg hover:bg-emerald-500/15 text-emerald-300 flex items-center gap-1.5 font-medium cursor-pointer transition"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>新建发言人并切换…</span>
            </button>
          ) : (
            <div className="p-1.5 space-y-2 bg-zinc-950/70 rounded-lg border border-zinc-800">
              <input
                type="text"
                autoFocus
                value={newSpeakerName}
                onChange={(e) => setNewSpeakerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCreateAndAssign();
                  }
                }}
                placeholder="输入新发言人姓名..."
                className="w-full h-7 px-2 rounded border border-zinc-700 bg-zinc-900 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
              <div className="flex items-center justify-between gap-1.5">
                <div className="relative">
                  <select
                    value={newSpeakerRole}
                    onChange={(e) => setNewSpeakerRole(e.target.value as LiveSpeakerRole)}
                    className="h-7 pl-2 pr-6 rounded border border-zinc-700 bg-zinc-900 text-[11px] text-zinc-200 appearance-none cursor-pointer focus:outline-none focus:border-emerald-500"
                  >
                    <option value="counterpart">嘉宾 / 对方</option>
                    <option value="self">主持人 / 我方</option>
                  </select>
                  <ChevronDown className="w-3 h-3 text-zinc-400 pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2" />
                </div>
                <button
                  type="button"
                  disabled={!newSpeakerName.trim()}
                  onClick={handleCreateAndAssign}
                  className="h-7 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-semibold cursor-pointer inline-flex items-center"
                >
                  创建并切换
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
