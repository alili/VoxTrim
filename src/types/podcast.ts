import type {
  EpisodeLifecycleStage,
  EpisodePlanShareRecord,
  EpisodePlanStatus,
  EpisodeTitleTemplateItem,
  InterviewMapData,
  PersonProfile,
  PlanInterviewTips,
  PlanMaterialItem,
  PlanQuestionItem,
  PlanTopicSuggestion,
  PublishEpisodeMeta,
  PublishHistoryRecord,
  WavPubConfig,
} from './planningAndPublish';

export type RecordingMode = 'same_room_sync' | 'multi_device_align';
export type AutoSoloMode = 'natural_ducking' | 'hard_mute' | 'off';
export type DeClickStrength = 'medium' | 'strong';
export type TranscriptGroupingMode = 'text_editor' | 'chronological' | 'by_speaker' | 'outline';
export type EditInteractionMode = 'audio_cut' | 'text_proofread';
export type WorkspaceLayoutMode =
  | 'plan'
  | 'record'
  | 'transcript'
  | 'intro'
  | 'multitrack'
  | 'outro'
  | 'publish';
export type WaveformSelectionMode = 'snap' | 'free';
export type SpeakerRole = 'host' | 'co_host' | 'guest' | 'ref' | 'bgm';

export interface DetectedSpeechSegmentDto {
  startMs: number;
  endMs: number;
  isSilence: boolean;
}

export interface SpeakerTrack {
  id: string;
  name: string;
  role: SpeakerRole;
  roleLabel: string;
  color: string;
  sourceFileName?: string;
  sourceFilePath?: string;
  filePath?: string;
  /** 相对于 .podcraft 工程文件所在目录的路径（统一使用 '/' 分隔符） */
  relativeFilePath?: string;
  audioUrl?: string; // Runtime streaming URL (podaudio:// in Tauri or blob: in Browser)
  durationMs?: number;
  rawLufs: number;
  autoGainDb: number;
  syncOffsetMs: number;
  roomToneStartMs: number;
  roomToneEndMs: number;
  peaks: number[];
  detectedSegments?: DetectedSpeechSegmentDto[];
  solo: boolean;
  muted: boolean;
  isRef?: boolean;
  voiceprintProfileId?: string;
  voiceprintFeatureId?: string;
  voiceprintMatchScore?: number;
}

export interface RetakeAttempt {
  id: string;
  label: string;
  text: string;
  durationSec: number;
  sourceStartMs: number;
  sourceEndMs: number;
}

export interface TranscriptToken {
  id: string;
  type: 'word' | 'silence' | 'laughter';
  text: string;
  origAsrText?: string;
  aiSuggestedText?: string;
  correctedStatus?: 'ai_applied' | 'manual' | null;
  sourceStartMs: number;
  sourceEndMs: number;
  durationSec: number;
  origDurationSec: number;
  fillerTag?: 'pure' | 'semantic_keep';
  sensitiveHint?: boolean;
  deleted?: boolean;
  deletedBy?: string;
  cutByWaveform?: boolean;
  subwordTrimmed?: boolean;
  mouthClickCleaned?: boolean;
  trackMuted?: boolean;
  /**
   * 波形精剪后记录“紧邻前一个保留词之后的显式保留间隙（秒）”。
   * 未设置时，时间线沿用相邻保留词之间的自然源码间隔。
   */
  gapBeforeSec?: number;
  bleeped?: boolean;
  bleepStyle?: 'sine_1khz_bleep' | 'reverse_blur' | 'room_tone_mute';
  /** 是否为用户在音轨视图游标处手动插入的空白时长 */
  insertedSilence?: boolean;
}

export interface OverlapSideNote {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  sourceStartMs: number;
  sourceEndMs: number;
  muted: boolean;
  /** When true, overrides default non-primary auto-ducking and keeps secondary voice at full volume */
  keepFullVolume?: boolean;
}

export interface TranscriptBlock {
  blockId: string;
  speakerId: string;
  chapterTitle: string;
  emotionBadge?: string;
  retakeAttempts?: RetakeAttempt[];
  selectedRetakeIndex?: number;
  retakeExpanded?: boolean;
  tokens: TranscriptToken[];
  overlapNote?: OverlapSideNote;
}

/**
 * 单轨波形静音区间（按源码毫秒记录，支持静音气口或他人发言底噪区间）。
 */
export interface TrackMuteRange {
  id: string;
  trackId: string;
  sourceStartMs: number;
  sourceEndMs: number;
}

export interface HighlightMuteInterval {
  id: string;
  trackId: string;
  sourceStartMs: number;
  sourceEndMs: number;
  label?: string;
}

export interface BleepRange {
  id: string;
  sourceStartMs: number;
  sourceEndMs: number;
  style?: 'sine_1khz_bleep';
}

export type ProofreadAnnotationKind = 'suggest_delete' | 'suggest_highlight' | 'color_mark';
export type ProofreadMarkColor = 'rose' | 'amber' | 'sky' | 'emerald' | 'purple';
export type ProofreadMarkStyle = 'strikethrough' | 'underline' | 'highlight';
export type ProofreadAnnotationStatus = 'pending' | 'confirmed' | 'dismissed';

export interface DocumentProofreadAnnotation {
  id: string;
  kind: ProofreadAnnotationKind;
  status: ProofreadAnnotationStatus;
  markStyle: ProofreadMarkStyle;
  markColor: ProofreadMarkColor;
  tokenIds: string[];
  sourceStartMs: number;
  sourceEndMs: number;
  speakerId?: string;
  quoteText: string;
  note?: string;
  authorName: string;
  authorColor: string;
  source?: 'desktop' | 'web';
  externalId?: string;
  linkedHighlightId?: string;
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface HighlightClip {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  sourceStartMs: number;
  sourceEndMs: number;
  durationSec: number;
  /** 片头编辑器中自定义的起始时间（秒，相对于 00:00）；未设置时按默认顺序自动拼接 */
  introStartSec?: number;
  selectionSource: 'ai_auto' | 'manual_pick' | 'waveform_pick';
  /** 意见提出人（文稿校对建议或手动/AI 提出） */
  proposedBy?: string;
  /** 剪辑台确认采纳人 */
  confirmedBy?: string;
  /** 剪辑台确认采纳时间 */
  confirmedAt?: string;
  /** 在该金句区间被完全静音的音轨 ID 列表 */
  mutedTrackIds?: string[];
  /** 在该金句区间内部，某些音轨的部分时间片段静音区间 */
  partiallyMutedRanges?: HighlightMuteInterval[];
}

export interface GlossaryItem {
  id: string;
  word: string;
  type: 'hotword' | 'habit' | 'sensitive';
}

export interface SpeakerCoachReport {
  speakerId: string;
  cpm: number;
  fillerPerMin: number;
  trailingDropDb: number;
  speakingSec: number;
  speakingPct: number;
  tips: string[];
}

export interface EmotionMarker {
  timeRatio: number;
  energyScore: number;
  tag?: 'climax' | 'laughter' | 'low_energy';
  label?: string;
}

export type AsrProvider = 'local_sensevoice' | 'deepseek' | 'volcengine_doubao' | 'xfyun';

export interface AsrConfig {
  provider: AsrProvider;
  apiKey: string;
  baseUrl: string;
  model?: string;
  fallbackToLocal: boolean;
  xfyunAccent?: string;
  volcUsername?: string;
  volcAccountId?: string;
  volcAccessKeyId?: string;
  volcSecretAccessKey?: string;
  volcApiKey?: string;
  volcAppId?: string;
  volcAccessToken?: string;
  volcResourceId?: string;
  volcSsdVersion?: '200' | '300';
  volcStreamResourceId?: string;
  enableSingleFileSpeakerSep?: boolean;
  maxSpeakers?: number;
  mergedTrackAsr?: boolean;
  designatedMixTrackIndex?: number | null;
  useSavedXfyunVoiceprints?: boolean;
  cloudProxyUrl?: string;
  authToken?: string;
  allowByok?: boolean;
  customGatewayName?: string;
}

export interface LlmConfig {
  provider: 'gemini' | 'openai' | 'deepseek' | 'anthropic';
  apiKey: string;
  baseUrl: string;
  model: string;
  cloudProxyUrl?: string;
  preferCloudProxy?: boolean;
  authToken?: string;
  allowByok?: boolean;
  customGatewayName?: string;
}

export interface LoadingProgressState {
  active: boolean;
  title: string;
  stage: string;
  percent: number;
  message: string;
  subDetail?: string;
  startedAtMs?: number;
  asrProvider?: AsrProvider | string;
}

export type AuxAudioSlot = 'intro_vo' | 'intro' | 'outro';

export const DEFAULT_BGM_FADE_MS = 800;

export interface BgmTrackAsset {
  fileName: string;
  filePath?: string;
  audioUrl?: string;
  durationSec?: number;
  enabled: boolean;
  /** 自定义/指定播放时长（秒，用于片头/片尾 BGM 等） */
  customDurationSec?: number;
  /** 自定义/指定开始播放时间（秒，用于片头固定口播及片头/片尾 BGM 时间轴起止偏移） */
  startOffsetSec?: number;
  /** 从 BGM 音频文件内部截取的起始时间（秒，默认 0） */
  sourceStartSec?: number;
  /** 从 BGM 音频文件内部截取的结束时间（秒，默认等于文件总时长） */
  sourceEndSec?: number;
  /** 默认淡入时间（毫秒，默认 800ms） */
  fadeInMs?: number;
  /** 默认淡出时间（毫秒，默认 800ms） */
  fadeOutMs?: number;
  /** 伴奏轨音量增益 (dB) */
  gainDb?: number;
  /** 是否开启人声避让（默认 true） */
  duckingEnabled?: boolean;
  /** 该 BGM 实例独立避让深度（dB，未设置时沿用全局 bgmDuckDb，默认 -18dB） */
  duckDb?: number;
  /** 是否静音该 BGM 轨 */
  muted?: boolean;
  /** 是否独奏该 BGM 轨 */
  solo?: boolean;
  /** 波形峰值采样缓存 */
  peaks?: number[];
}

export interface BgmClipItem extends BgmTrackAsset {
  /** 唯一实例 ID（支持同一 BGM 文件多次添加，各自独立位置与截取长度） */
  id: string;
}

export type CartoonAvatarStyle = 'mic' | 'glasses' | 'headphones' | 'spark' | 'cat' | 'astro';

export type LotteryDrawCondition =
  | 'comment_like'
  | 'keyword_reply'
  | 'random_comment'
  | 'share_screenshot';

export type PosterTheme =
  | 'amber_studio'
  | 'midnight_neon'
  | 'emerald_fresh'
  | 'editorial_cream';

export interface GuestSocialAccount {
  platform: string;
  handle: string;
  url?: string;
}

export interface ShownotesGuest {
  id: string;
  trackId?: string;
  name: string;
  roleLabel: string;
  roleTitle?: string;
  company?: string;
  bio?: string;
  contact: string;
  socialAccount: string;
  socialAccounts?: GuestSocialAccount[];
  tags?: string[];
  avatarStyle: CartoonAvatarStyle;
  avatarBgColor: string;
  avatarSeed: string;
  customAvatarUrl?: string;
}

export interface ShownotesTimelineItem {
  id: string;
  timeSec: number;
  title: string;
  summary?: string;
}

export interface LotteryRuleConfig {
  enabled: boolean;
  prizeName: string;
  winnerCount: number;
  drawCondition: LotteryDrawCondition;
  participationMethod: string;
  keyword?: string;
  deadline: string;
  announcementChannel: string;
}

export interface ShownotesActivityInfo {
  title: string;
  description: string;
  eventTime: string;
  locationOrPlatform: string;
  posterTheme: PosterTheme;
  posterSlogan: string;
  lottery: LotteryRuleConfig;
}

export interface ListenerBenefitItem {
  id: string;
  title: string;
  codeOrLink: string;
  description: string;
  imageUrl?: string;
}

export interface ShownotesTitleOption {
  style: 'pain_point' | 'insight' | 'narrative';
  label: string;
  title: string;
}

export type ShownotesReferenceCategory =
  | 'book'
  | 'movie'
  | 'article'
  | 'tool'
  | 'person'
  | 'other';

export interface ShownotesReferenceItem {
  id: string;
  category: ShownotesReferenceCategory;
  title: string;
  note?: string;
  imageUrl?: string;
}

export interface ShownotesSummaryImage {
  id: string;
  url: string;
  caption?: string;
}

export interface ShownotesOptionalModule {
  id: string;
  name: string;
  content: string;
}

export type ShownotesStepKey = 'meta' | 'summary' | 'guests' | 'timeline' | 'references';

export interface PodcastShownotes {
  generatedAt?: string;
  episodeTitle: string;
  titleOptions?: ShownotesTitleOption[];
  summary: string;
  summaryImages?: ShownotesSummaryImage[];
  guests: ShownotesGuest[];
  timeline: ShownotesTimelineItem[];
  references?: ShownotesReferenceItem[];
  activity: ShownotesActivityInfo;
  benefits: ListenerBenefitItem[];
  optionalModules?: ShownotesOptionalModule[];
  closingNote?: string;
  /** 用户在实时预览 MD 模式下手动编辑覆盖的完整 Markdown 文本 */
  customMarkdown?: string;
  /** 各步骤手动确认状态（未手动确认的步骤不计入全生命周期 Shownotes 完成度） */
  confirmedSteps?: Partial<Record<ShownotesStepKey, boolean>>;
}

export interface MountedSubtitleInfo {
  filePath: string;
  fileName: string;
  cueCount: number;
  syncedChanges: number;
  builtFromSrt: boolean;
  mountedAt: string;
}

export interface ProjectPlanningSnapshot {
  showId?: string | null;
  showTitle?: string;
  showSubtitle?: string;
  showRssUrl?: string;
  showDescription?: string;
  showCoverUrl?: string;
  showTitleTemplate?: string;
  showTitleTemplates?: EpisodeTitleTemplateItem[];
  planId?: string;
  planTitle?: string;
  titleTemplateId?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  planStatus?: EpisodePlanStatus;
  plannedRecordDate?: string;
  plannedPublishDate?: string;
  lifecycleDates?: Partial<Record<EpisodeLifecycleStage, string>>;
  lifecycleNotes?: Partial<Record<EpisodeLifecycleStage, string>>;
  linkedRecordingDir?: string;
  linkedRecordingFiles?: string[];
  linkedProjectPath?: string;
  linkedProjectTitle?: string;
  shareRecord?: EpisodePlanShareRecord;
  hostIds?: string[];
  guestIds?: string[];
  /** 关联的主持人与嘉宾人物库快照 */
  people?: PersonProfile[];
  /** 初步对谈想法 */
  initialIdea?: string;
  /** 嘉宾背景 */
  guestBackground?: string;
  /** 嘉宾背景 / 采访笔记 */
  guestNotes?: string;
  /** 切入方向（选定方向与候选建议） */
  selectedTopicTitle?: string;
  topicSuggestions?: PlanTopicSuggestion[];
  /** 问题列表 */
  questions?: PlanQuestionItem[];
  /** 访谈提示 */
  tips?: PlanInterviewTips;
  /** 采访地图（多主线与支线结构，兼容扩展） */
  interviewMap?: InterviewMapData;
  /** 相关资料 */
  materials?: PlanMaterialItem[];
  /** 向后兼容旧版字段 */
  targetAudience?: string;
  estimatedDurationMin?: number;
  updatedAt?: string;
}

export interface ProjectLiveTrackSummary {
  channelIndex: number;
  speakerId: string;
  speakerName: string;
  fileName: string;
  filePath: string;
}

export interface ProjectLiveRecordingMeta {
  sessionId?: string | null;
  scenario?: string;
  title?: string;
  audioFormat?: string;
  outputDir?: string | null;
  wavPath?: string | null;
  sessionJsonPath?: string | null;
  minutesPath?: string | null;
  reportPath?: string | null;
  srtPath?: string | null;
  elapsedMs?: number;
  utteranceCount?: number;
  goldenQuoteCount?: number;
  speakerNames?: string[];
  trackFiles?: ProjectLiveTrackSummary[];
  recordedAt?: string;
}

export interface ProjectPublishConfig {
  episodeMeta?: PublishEpisodeMeta;
  wavPubConfig?: Partial<WavPubConfig>;
  publishHistory?: PublishHistoryRecord[];
  lastPublishStatus?: 'draft' | 'published' | 'scheduled' | 'failed';
  lastPublishedAt?: string;
  lastPublishedUrl?: string;
}

export type WaveformAutoScrollMode = 'half_page' | 'full_page' | 'continuous' | 'off';

export interface PodcastProjectState {
  projectTitle: string;
  projectFilePath?: string;
  linkedPlanId?: string;
  /** 规划阶段全量快照（关联节目、本期策划、主持人/嘉宾、切入方向、问题列表、采访地图、相关资料等） */
  planningSnapshot?: ProjectPlanningSnapshot;
  /** 录制阶段会话摘要与快照元数据 */
  liveRecordingMeta?: ProjectLiveRecordingMeta;
  /** 发布阶段配置、封面/季集元数据、wav.pub 配置（脱敏）与发布状态 */
  publishConfig?: ProjectPublishConfig;
  lastSavedAt?: string;
  savedPlayheadSec?: number;
  /** 剪辑预览累计收听时长（秒） */
  previewListenTotalSec?: number;
  /** 剪辑预览最远收听位置（秒，基于剪辑后时间轴） */
  previewMaxReachedSec?: number;
  /** 最近一次预览收听时的游标位置（秒） */
  previewLastPositionSec?: number;
  /** 剪辑热力图分桶计数（记录时间轴各区间被监听/回听的次数，兼容旧工程） */
  listeningHeatmapBuckets?: number[];
  /** 剪辑热力图分桶工作时长（秒）：播放指示器在各区间停留的播放及活动暂停累计秒数 */
  listeningHeatmapSeconds?: number[];
  /** 剪辑工作时长（秒）：窗口前台且有鼠标/键盘活动的时长，3s 无活动即停止计时 */
  editingPreciseSec?: number;
  workDir?: string;
  bgmWavPath?: string;
  subtitleFilePath?: string;
  subtitleRelativePath?: string;
  subtitleContentHash?: string;
  subtitleSyncedAt?: string;
  mountedSubtitleInfo?: MountedSubtitleInfo;
  mergedAudioPath?: string;
  mergedAudioRelativePath?: string;
  introVoiceover?: BgmTrackAsset | null;
  introBgm?: BgmTrackAsset | null;
  outroBgm?: BgmTrackAsset | null;
  /** 统一等价的 BGM 片段列表（不区分片头/片尾，可添加多个或同一 BGM 复用多次，各自独立位置与截取长度） */
  bgmClips?: BgmClipItem[];
  /** 手动设定的正式内容开始时间（秒，相对于 00:00）；未设置时由片头金句/口播/片头BGM自动决定 */
  mainContentStartSec?: number;
  aiEpisodeSummary?: string;
  shownotes?: PodcastShownotes;
  playbackRate: number;
  /** 是否开启自动挡扫听模式（原速起步/回听，连续播放指定秒数后自动加速） */
  autoCruiseEnabled?: boolean;
  /** 自动挡触发加速的连续播放时长（秒），默认 5 */
  autoCruiseDelaySec?: number;
  /** 自动挡触发后的目标扫听倍速，默认 1.5 */
  autoCruiseTargetRate?: number;
  /** 波形自动滚动模式：half_page(半屏) / full_page(整屏) / continuous(连续跟随) / off(关闭) */
  autoScrollMode?: 'half_page' | 'full_page' | 'continuous' | 'off';
  /** 半屏滚动触发位置百分比（55~95，默认 75） */
  autoScrollTriggerPct?: number;
  /** 滚动后游标落点位置百分比（5~45，默认 25） */
  autoScrollLandingPct?: number;
  /** 平滑滚动过渡时长（ms，0~600，默认 280） */
  autoScrollSmoothMs?: number;
  /** 播放中检测到光标瞄准、已有选区或手动回看时自动暂停跟随，防止剪辑点滑走（默认 true） */
  autoScrollEditHoldEnabled?: boolean;
  /** 自动翻页/跟随后游标左侧最少保留的听觉回看秒数（0~6，默认 2.5） */
  autoScrollLookbackSec?: number;
  hideDeletedTokens: boolean;
  recordingMode: RecordingMode;
  autoSoloMode: AutoSoloMode;
  duckAttenuationDb: number;
  loudnessAligned: boolean;
  proxyEditingEnabled?: boolean;
  deClickEnabled: boolean;
  deClickStrength: DeClickStrength;
  stripSilenceEnabled: boolean;
  stripSilenceThresholdSec: number;
  stripSilenceTargetSec: number;
  /** 智能缩短空白的上下随机波动值（秒），默认 0.15s */
  stripSilenceJitterSec?: number;
  groupingMode: TranscriptGroupingMode;
  speakerFilter: string; // 'all' | speakerId
  interactionMode: EditInteractionMode;
  workspaceLayout?: WorkspaceLayoutMode;
  waveformSelectionMode?: WaveformSelectionMode;
  cutPrerollEnabled?: boolean;
  cutPrerollSec?: number;
  pauseCutJumpEnabled?: boolean;
  /** 自由剪辑空白区间是否触发回跳，默认 false；吸附剪辑默认均回跳 */
  freeCutBlankPrerollEnabled?: boolean;
  coldOpenEnabled: boolean;
  minClipSec: number;
  maxClipSec: number;
  targetTotalHighlightSec: number;
  highlightGapSec?: number;
  autoHighlightGap?: boolean;
  bgmStyle: 'lofi' | 'pulse' | 'acoustic';
  bgmDuckDb: number;
  tracks: SpeakerTrack[];
  blocks: TranscriptBlock[];
  highlights: HighlightClip[];
  documentAnnotations?: DocumentProofreadAnnotation[];
  trackMuteRanges?: TrackMuteRange[];
  bleepRanges?: BleepRange[];
  glossary: GlossaryItem[];
  emotionCurve: EmotionMarker[];
  llmConfig: LlmConfig;
  asrConfig: AsrConfig;
}

export interface PodCraftProjectFileEnvelope {
  format: 'podcraft-project';
  version: '2.2' | '2.3' | string;
  savedAt: string;
  project: PodcastProjectState;
}
