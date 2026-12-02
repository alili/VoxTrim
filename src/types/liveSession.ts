export type LiveScenario = 'chat' | 'dialogue' | 'listen' | 'interview' | 'sales' | 'diary';
export type LiveSpeechAssistMode = 'both' | 'teleprompter' | 'summary';

export interface LiveSpeechSlide {
  id: string;
  pageNumber: number;
  title: string;
  bullets: string[];
  speakerNotes?: string;
  rawText: string;
}
export type LiveAsrEngineMode = 'auto' | 'hybrid' | 'volcengine' | 'xfyun' | 'local';
export type LiveCloudRefineProvider = 'auto' | 'xfyun' | 'volcengine_doubao';
export type LiveAudioFormat = 'm4a' | 'mp3' | 'wav';
export type LiveSpeakerRole = 'self' | 'counterpart';
export type LiveSpeakerKind =
  | 'host'
  | 'guest'
  | 'interviewer'
  | 'respondent'
  | 'keynote'
  | 'audience';
export type LiveSpeakerAnalysisMode = 'hybrid' | 'voiceprint' | 'content';
export type LiveSpeakerSource =
  | 'cloud'
  | 'voiceprint'
  | 'content'
  | 'hybrid'
  | 'track'
  | 'manual'
  | 'fallback';
export type LiveUtteranceUploadState = 'none' | 'pending' | 'uploading' | 'uploaded';

export interface LiveSpeaker {
  id: string;
  name: string;
  role: LiveSpeakerRole;
  speakerKind?: LiveSpeakerKind;
  /** 硬件多轨模式下绑定的通道索引与标签 */
  trackChannelIndex?: number;
  trackLabel?: string;
  /** 内容分析推断的建议姓名（如从自我介绍或他人称呼中提取） */
  inferredName?: string;
  /** 内容分析推断的身份/角色/立场视角 */
  inferredIdentity?: string;
  /** 内容身份推断的依据摘要 */
  identityEvidence?: string;
  /** 内容身份推断置信度 (0 ~ 1) */
  identityConfidence?: number;
}

export interface LiveOutlineItem {
  id: string;
  text: string;
  status: 'not_started' | 'partial' | 'covered';
  note?: string;
}

export interface LiveTargetFieldItem {
  id: string;
  label: string;
  status: 'missing' | 'partial' | 'captured';
  value?: string;
  evidenceMs?: number;
}

export interface LiveSessionPrep {
  scenario: LiveScenario;
  title: string;
  topic: string;
  goals: string;
  counterpartName: string;
  counterpartNames?: string[];
  counterpartBackground: string;
  selfName: string;
  speakerCount: number;
  firstSpeakerId: string;
  hasHost?: boolean;
  captureAudience?: boolean;
  asrEngine: LiveAsrEngineMode;
  cloudRefineProvider?: LiveCloudRefineProvider;
  audioFormat?: LiveAudioFormat;
  enableStreamCorrection?: boolean;
  enableRealtimeEditSuggestions?: boolean;
  enableRetakeAutoCut?: boolean;
  retakeKeywords?: string[];
  speakerAnalysisMode?: LiveSpeakerAnalysisMode;
  referenceMaterials?: string;
  chatParticipantMode?: 'fixed' | 'open';
  pinFirstSpeaker?: boolean;
  /** 聊天模式等事先指定的参与人名字列表（录制中作为快捷备选） */
  presetSpeakerNames?: string[];
  /** 演讲模式辅助功能：提词+总结 / 专注提词 / 专注总结 */
  speechAssistMode?: LiveSpeechAssistMode;
  /** 演讲模式导入或编辑的 PPT / 大纲分页结构 */
  speechSlides?: LiveSpeechSlide[];
  /** 演讲模式导入的源文件名（如 .pptx / .md / .txt） */
  speechSourceFileName?: string;
  /** 声音日记模式：今天的事情概要 */
  diarySummary?: string;
  /** 声音日记模式：目标录制时长（分钟） */
  diaryTargetMinutes?: number;
  /** 播客模式：关联的节目规划 ID 与标题 */
  linkedPlanId?: string;
  linkedPlanTitle?: string;
  /** 关联的本地文件夹（自定义录制保存根目录或直存目录） */
  linkedFolderDir?: string;
  /** 是否直接保存到关联文件夹根目录（默认 false，即在关联文件夹下按时间与标题新建子文件夹） */
  linkedFolderUseDirect?: boolean;
  /** 讨论模式：是否启用 AI 作为角色参与讨论 */
  aiParticipantEnabled?: boolean;
  aiParticipantRoleId?: string;
  aiParticipantRoleName?: string;
  aiParticipantPersona?: string;
  outline: Array<{ id: string; text: string }>;
  targetFields?: Array<{ id: string; label: string }>;
}

export interface LiveUtteranceWord {
  text: string;
  startMs: number;
  endMs: number;
  type?: 'word' | 'laughter';
}

export interface LiveTrackFileRecord {
  channelIndex: number;
  channelLabel: string;
  speakerId: string;
  speakerName: string;
  fileName: string;
  filePath: string;
  sampleRate: number;
  bitDepth: number;
  channels: number;
  format?: LiveAudioFormat;
  bitrateKbps?: number;
  recorder: 'native' | 'sidecar';
  status: 'recording' | 'saved';
}

export type LiveEditSuggestionKind = 'filler' | 'retake' | 'stutter' | 'manual_cut';
export type LiveEditSuggestionStatus = 'suggested' | 'auto_applied' | 'accepted' | 'dismissed';

export interface LiveEditTextSpan {
  utteranceId: string;
  charStart: number;
  charEnd: number;
  text: string;
  startMs: number;
  endMs: number;
  role: 'misspoken' | 'trigger' | 'filler' | 'stutter' | 'manual';
}

export interface LiveEditSuggestion {
  id: string;
  kind: LiveEditSuggestionKind;
  status: LiveEditSuggestionStatus;
  speakerId: string;
  speakerName?: string;
  trackChannelIndex?: number;
  /** 建议主句（触发句或口语词所在句） */
  utteranceId: string;
  /** 本条建议涉及的所有语句（按时间顺序） */
  affectedUtteranceIds: string[];
  spans: LiveEditTextSpan[];
  startMs: number;
  endMs: number;
  savedMs: number;
  title: string;
  reason: string;
  triggerWord?: string;
  fillerWord?: string;
  fillerCategory?: string;
  cutPreview: string;
  replacementUtteranceId?: string;
  replacementPreview?: string;
  createdAt: number;
}

export interface LiveGoldenQuote {
  id: string;
  utteranceIds: string[];
  speakerId: string;
  speakerName: string;
  trackChannelIndex?: number;
  text: string;
  startMs: number;
  endMs: number;
  note?: string;
  tag?: 'golden' | 'opening' | 'insight' | 'story' | 'funny';
  pendingBind?: boolean;
  markedAtMs: number;
  createdAt: number;
}

export interface LiveEditConfig {
  enableFillerSuggestions: boolean;
  enableRetakeAutoCut: boolean;
  retakeKeywords: string[];
  customHabitWords?: string[];
}

export interface LiveSpeakerSplitSuggestion {
  suggestedSpeakerId?: string;
  suggestedSpeakerName: string;
  isNewSpeaker: boolean;
  voiceprintDistance: number;
  voiceprintSimilarity: number;
  reason: string;
}

export interface LiveUtterance {
  id: string;
  text: string;
  rawText?: string;
  correctionStatus?: 'pending' | 'streaming' | 'done' | 'unchanged';
  streamingCorrectedText?: string;
  startMs: number;
  endMs: number;
  speakerId: string;
  speakerLabel?: string;
  speakerSource: LiveSpeakerSource;
  /** 词级时间戳（用于精确字符到毫秒映射与一键导入剪辑台） */
  words?: LiveUtteranceWord[];
  /** 该段语音保留的声纹簇标识（如 v0 / v1 / c1），手动修改发言人后仍保留 */
  voiceprintCluster?: string;
  /** 声纹匹配置信度 (0 ~ 1) */
  voiceprintConfidence?: number;
  /** 轻量声纹特征向量摘要，用于跨段声纹比对与建议 */
  voiceprintVector?: number[];
  /** 内容/语义分析置信度 (0 ~ 1) */
  contentConfidence?: number;
  /** 内容分析或融合判定的简短原因说明 */
  speakerReason?: string;
  /** 硬件多轨模式下的物理通道索引与主导占比 */
  trackChannelIndex?: number;
  trackDominanceRatio?: number;
  /** 固定发言人模式下检测到声纹差异过大时，建议分离给其他发言人 */
  splitSuggestion?: LiveSpeakerSplitSuggestion;
  /** 是否已由在线 API 精准识别异步精修替换 */
  refinedByCloud?: boolean;
  /** 精修所使用的云端 ASR 引擎名 */
  refineEngine?: string;
}

export interface LiveSpeakerSuggestionCandidate {
  utteranceId: string;
  reason: string;
  similarity?: number;
}

export interface LivePartial {
  text: string;
  startMs: number;
  endMs: number;
  speakerId?: string;
  /** 硬件多轨模式下对应的物理通道索引 */
  trackChannelIndex?: number;
  /** 多轨按轨道/发言人区分的唯一键（单轨为 'mono'） */
  key?: string;
}

export interface LiveProfileBackgroundItem {
  text: string;
  evidenceMs: number;
  speakerId?: string;
}

export interface LiveProfileStoryItem {
  title: string;
  gist: string;
  evidenceMs: number;
  speakerId?: string;
}

export interface LiveProfileViewpointItem {
  /** 可选：AI 提炼的卡片核心短标题（8~18字） */
  title?: string;
  claim: string;
  support: string;
  evidenceMs: number;
  speakerId?: string;
}

export interface LiveProfileQuoteItem {
  text: string;
  context?: string;
  evidenceMs: number;
  speakerId?: string;
}

export interface LiveSalesObjection {
  text: string;
  handled: boolean;
  evidenceMs: number;
}

export interface LiveSalesSignal {
  text: string;
  polarity: 'positive' | 'negative';
  evidenceMs: number;
}

export interface LiveSalesProfile {
  painPoints: string[];
  needs: string[];
  objections: LiveSalesObjection[];
  decisionSignals: LiveSalesSignal[];
}

export interface LiveProfile {
  background: LiveProfileBackgroundItem[];
  stories: LiveProfileStoryItem[];
  viewpoints: LiveProfileViewpointItem[];
  quotes?: LiveProfileQuoteItem[];
  sales?: LiveSalesProfile;
}

export type LiveQuestionType =
  | 'follow_up'
  | 'deepen'
  | 'pivot'
  | 'handle_objection'
  | 'advance';

export interface LiveQuestion {
  id: string;
  type: LiveQuestionType;
  text: string;
  why: string;
  relatedTo: string;
  targetField?: string;
  /** 触发该提问建议的录音时点（毫秒，允许为 0 表示 00:00） */
  evidenceMs?: number;
  status: 'new' | 'adopted' | 'dismissed';
  /** 生成该提问的 AI 洞察轮次序号 */
  insightSeq?: number;
  /** 首次生成时间戳 (ms) */
  createdAt?: number;
  /** 是否属于最新一轮 AI 推送（false 表示历史轮次保留） */
  isLatest?: boolean;
}

export interface LiveTurnSummary {
  speakerId: string;
  startMs: number;
  summary: string;
}

export interface LiveTopicFlowItem {
  id: string;
  topic: string;
  status: 'active' | 'ended';
  relevance: 'high' | 'medium' | 'off_topic';
  relevanceNote?: string;
  transitionFrom?: string;
  startMs: number;
  endMs?: number;
  speakers?: string[];
}

export interface LiveChatDynamicsDimension {
  score: number;
  reason?: string;
  dominantSpeaker?: string;
}

export interface LiveAiChatDynamics {
  trust?: LiveChatDynamicsDimension;
  relevance?: LiveChatDynamicsDimension;
  dominance?: LiveChatDynamicsDimension;
  stress?: LiveChatDynamicsDimension;
  summary?: string;
}

export type LiveAiLogicRelation =
  | 'viewpoint'
  | 'story'
  | 'causal'
  | 'contrast'
  | 'progression'
  | 'example'
  | 'conclusion'
  | 'outline';

export type LiveAiLogicNodeKind =
  | 'viewpoint'
  | 'story'
  | 'utterance'
  | 'support'
  | 'outline';

export type LiveAiLogicEdgeRelation =
  | 'causal'
  | 'contrast'
  | 'progression'
  | 'example'
  | 'conclusion'
  | 'echo'
  | 'support_of';

export interface LiveAiLogicNode {
  id: string;
  parentId?: string;
  kind: LiveAiLogicNodeKind;
  relation: LiveAiLogicRelation;
  relationLabel?: string;
  headline: string;
  summary: string;
  support?: string;
  evidenceMs: number;
  speakerId?: string;
  isRecurring?: boolean;
  questionHint?: string;
  questionReason?: string;
}

export interface LiveAiLogicEdge {
  source: string;
  target: string;
  relation: LiveAiLogicEdgeRelation;
  label: string;
  dashed?: boolean;
}

export interface LiveAiLogicMap {
  rootTopic: string;
  nodes: LiveAiLogicNode[];
  edges: LiveAiLogicEdge[];
  generatedAt?: number;
  engine?: string;
  basedOnUtteranceCount?: number;
}

export interface LiveFinalSummary {
  overview: string;
  keyTakeaways: string[];
  nextSteps: string[];
}

export type LiveAsrStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'paused' | 'error';
export type LiveLlmStatus = 'idle' | 'thinking' | 'disabled' | 'error';
export type LiveSessionPhase =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'error';

export interface LiveContentDuplicateHint {
  sourceSpeakerId: string;
  targetSpeakerId: string;
  confidence: number;
  reason: string;
}

export interface LiveDiaryChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  storyAdvice?: string[];
  roleName?: string;
  topic?: string;
}

export interface LiveSessionSnapshot {
  sessionId: string | null;
  phase: LiveSessionPhase;
  scenario: LiveScenario;
  title: string;
  prep: LiveSessionPrep | null;
  speakers: LiveSpeaker[];
  outputDir: string | null;
  audioFormat?: LiveAudioFormat;
  wavPath: string | null;
  trackWavPaths?: Record<string, string> | null;
  trackFiles?: LiveTrackFileRecord[];
  stoppingMessage?: string | null;
  audioSavedOnStop?: boolean;
  sessionJsonPath: string | null;
  minutesPath: string | null;
  reportPath?: string | null;
  projectFilePath?: string | null;
  srtPath?: string | null;
  asrEngine: string | null;
  engineNotice: string | null;
  asrStatus: LiveAsrStatus;
  asrMessage: string | null;
  llmStatus: LiveLlmStatus;
  llmMessage: string | null;
  elapsedMs: number;
  utterances: LiveUtterance[];
  editConfig?: LiveEditConfig;
  editSuggestions?: LiveEditSuggestion[];
  goldenQuotes?: LiveGoldenQuote[];
  partial: LivePartial | null;
  /** 多轨并发实时听写列表；partial 始终指向最近更新的一条活跃 partial */
  partials?: LivePartial[];
  profile: LiveProfile;
  questions: LiveQuestion[];
  turnSummaries: LiveTurnSummary[];
  keyPoints: string[];
  outline: LiveOutlineItem[];
  targetFields?: LiveTargetFieldItem[];
  currentTopic?: string;
  topicFlow?: LiveTopicFlowItem[];
  chatDynamics?: LiveAiChatDynamics | null;
  aiLogicMap?: LiveAiLogicMap | null;
  logicMapStatus?: 'idle' | 'generating' | 'error';
  logicMapError?: string | null;
  diaryMessages?: LiveDiaryChatMessage[];
  discussionAiMessages?: LiveDiaryChatMessage[];
  lastInsightAt: number | null;
  analyzingUpToUtteranceId: string | null;
  analyzedUpToUtteranceId: string | null;
  finalSummary: LiveFinalSummary | null;
  errorMessage: string | null;
  speakerAnalysisMode?: LiveSpeakerAnalysisMode;
  pinnedSpeakerId?: string | null;
  maxSpeakers?: number | null;
  contentDuplicateHints?: LiveContentDuplicateHint[];
  speakerAnalysisStatus?: 'idle' | 'analyzing' | 'done' | 'error';
  speakerAnalysisSummary?: string | null;
  captureMode?: 'mono' | 'multitrack';
  trackMappings?: Array<{
    channelIndex: number;
    channelLabel: string;
    enabled: boolean;
    speakerId: string;
    speakerName: string;
    role: LiveSpeakerRole;
  }>;
}

export interface SuspectedDuplicateSpeakerPair {
  sourceSpeakerId: string;
  targetSpeakerId: string;
  similarity: number;
  reason: string;
  source?: 'voiceprint' | 'content' | 'name' | 'hybrid';
  sourceUtteranceCount: number;
  targetUtteranceCount: number;
}

export interface RecentLiveSessionItem {
  sessionId: string;
  title: string;
  scenario: LiveScenario;
  outputDir: string | null;
  reportPath: string;
  wavPath: string | null;
  minutesPath: string | null;
  projectFilePath?: string | null;
  srtPath?: string | null;
  durationMs: number;
  utteranceCount: number;
  speakerCount: number;
  updatedAt: number;
}

export type LiveSidecarEvent =
  | {
      type: 'ready';
      asrEngine: string;
      audioFormat?: LiveAudioFormat;
      wavPath: string;
      outputDir: string;
      trackWavPaths?: Record<string, string> | null;
      trackFiles?: LiveTrackFileRecord[];
    }
  | {
      type: 'stopping_progress';
      stage: 'audio' | 'asr' | 'summary';
      message?: string;
      audioFormat?: LiveAudioFormat;
      wavPath?: string;
      trackWavPaths?: Record<string, string> | null;
      trackFiles?: LiveTrackFileRecord[];
    }
  | {
      type: 'engine';
      asrEngine: string;
      reason?: string;
    }
  | {
      type: 'status';
      asr?: LiveAsrStatus;
      llm?: LiveLlmStatus;
      message?: string;
    }
  | {
      type: 'partial';
      text: string;
      startMs: number;
      endMs: number;
      speakerId?: string;
      trackChannelIndex?: number;
    }
  | {
      type: 'final';
      utterance: LiveUtterance;
    }
  | {
      type: 'speaker_added';
      speaker: LiveSpeaker;
    }
  | {
      type: 'utterance_update';
      utteranceId: string;
      speakerId?: string;
      speakerSource?: LiveSpeakerSource;
      text?: string;
      rawText?: string;
      words?: LiveUtteranceWord[];
      refinedByCloud?: boolean;
      refineEngine?: string;
      voiceprintCluster?: string;
      contentConfidence?: number;
      speakerReason?: string;
      suggestedUtterances?: LiveSpeakerSuggestionCandidate[];
    }
  | {
      type: 'speaker_analysis';
      mode: 'realtime' | 'manual';
      engine: string;
      reassignments: Array<{
        utteranceId: string;
        speakerId: string;
        speakerSource: 'content' | 'hybrid';
        contentConfidence: number;
        reason: string;
      }>;
      speakerProfiles: Array<{
        speakerId: string;
        inferredName?: string;
        inferredIdentity?: string;
        evidence?: string;
        confidence?: number;
      }>;
      duplicateHints?: LiveContentDuplicateHint[];
      newSpeakers?: LiveSpeaker[];
      summary?: string;
    }
  | {
      type: 'utterance_correction';
      utteranceId: string;
      status: 'streaming' | 'done' | 'unchanged';
      correctedText: string;
      rawText?: string;
    }
  | {
      type: 'insight_request';
      upToUtteranceId: string;
    }
  | {
      type: 'insight';
      seq: number;
      profile: LiveProfile;
      questions: Array<Omit<LiveQuestion, 'status'>>;
      turnSummaries: LiveTurnSummary[];
      keyPoints: string[];
      outlineCoverage: Array<{
        id: string;
        status: 'covered' | 'partial' | 'not_started';
        note?: string;
      }>;
      targetFieldUpdates?: Array<{
        id: string;
        status: 'missing' | 'partial' | 'captured';
        value?: string;
        evidenceMs?: number;
      }>;
      currentTopic?: string;
      topicFlow?: LiveTopicFlowItem[];
      chatDynamics?: LiveAiChatDynamics | null;
      logicMap?: LiveAiLogicMap | null;
      basedOnUtteranceId?: string;
      generatedAt?: number;
    }
  | {
      type: 'final_summary';
      overview: string;
      keyTakeaways: string[];
      nextSteps: string[];
    }
  | {
      type: 'error';
      message: string;
      fatal: boolean;
    }
  | {
      type: 'stopped';
      audioFormat?: LiveAudioFormat;
      wavPath: string;
      trackWavPaths?: Record<string, string> | null;
      trackFiles?: LiveTrackFileRecord[];
      sessionJsonPath: string;
      projectFilePath?: string | null;
      srtPath?: string | null;
      durationMs: number;
    }
  | {
      type: 'track_status';
      dominantChannel: number | null;
      activeChannels: number[];
      bleedChannels: number[];
      lowLevelChannels?: number[];
    }
  | {
      type: 'voiceprint_enrolled';
      ok: boolean;
      speakerId: string;
      profile?: Record<string, unknown>;
      error?: string;
    }
  | {
      type: 'process_exit';
    };
