export type ShareNoteType = 'comment' | 'cut' | 'typo' | 'highlight';
export type ShareAccessMode = 'public' | 'login' | 'password';

export interface SharedSpeaker {
  id: string;
  name: string;
  color: string;
  role?: string;
}

export interface SharedParagraphSpan {
  id: string;
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  text: string;
  isFiller?: boolean;
  deleted?: boolean;
  bleeped?: boolean;
  trackMuted?: boolean;
  proofreadStatus?: 'pending' | 'confirmed';
  proofreadKind?: 'delete' | 'highlight' | 'mark';
  proofreadStyle?: 'underline' | 'highlight' | 'strikethrough';
  proofreadColor?: string;
  proofreadAuthor?: string;
  proofreadNote?: string;
  startSec: number;
  endSec: number;
}

export interface SharedParagraph {
  id: string;
  sectionId: string;
  startSec: number;
  endSec: number;
  spans: SharedParagraphSpan[];
  charCount: number;
}

export interface SharedSection {
  id: string;
  title: string;
  summary?: string;
  startSec: number;
  endSec: number;
  paragraphs: SharedParagraph[];
  wordCount: number;
}

export interface ShareCommentItem {
  id: string;
  shareId: string;
  authorName: string;
  authorAvatar: string;
  authorColor: string;
  noteType: ShareNoteType;
  targetParagraphId: string;
  targetQuote: string;
  startSec: number;
  endSec: number;
  content: string;
  source: 'web' | 'desktop';
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SharedDocumentPayload {
  id: string;
  title: string;
  subtitle: string;
  projectName: string;
  speakers: SharedSpeaker[];
  sections: SharedSection[];
  totalDurationSec: number;
  wordCount: number;
  accessMode?: ShareAccessMode;
  comments: ShareCommentItem[];
  createdAt: string;
  updatedAt: string;
}

export type AiFeatureId =
  | 'episode_plan_generate'
  | 'asr_transcribe'
  | 'speaker_separation'
  | 'live_asr'
  | 'live_correction'
  | 'live_insight'
  | 'live_summary'
  | 'live_minutes'
  | 'transcript_analysis'
  | 'shownotes_generate'
  | 'wechat_article_generate'
  | 'live_speaker_analysis';

export type SubscriptionTier = 'free' | 'pro' | 'studio' | 'dev';

export interface UserEntitlements {
  tier: SubscriptionTier;
  periodEnd: string;
  maxShows: number;
  maxGuests: number;
  maxPlans: number;
  allowCloudOutlineShare: boolean;
  allowAiInterviewMap: boolean;
  maxRecordingDurationMin: number;
  maxRecordingTracks: number;
  allowMultiScenarioRecord: boolean;
  allowHybridLiveAsr: boolean;
  allowMergedTrackAsr: boolean;
  allowAiLogicMap: boolean;
  maxEditTracks: number;
  allowMultiDeviceAlign: boolean;
  maxActiveDocShares: number;
  allowWatermarkFreeReport: boolean;
  allowStyleProfileExport: boolean;
  allowBroadcastLoudnessMaster: boolean;
  allowReaperExport: boolean;
  allowWavpubPublish: boolean;
  allowFlagshipModels: boolean;
  allowVolcengineAsr: boolean;
  allowByok: boolean;
  allowWechatArticle: boolean;
  maxVoiceprints: number;
  monthlyGrantAsrMinutes: number;
  monthlyGrantPoints: number;
  pointsDiscount: number;
}

export interface AiFeatureBillingRule {
  feature: AiFeatureId;
  displayName: string;
  billingMode: 'tokens' | 'audio_minute';
  featureMultiplier: number;
  asrPointsPerMin: number;
  minPoints: number;
  maxPointsCap: number;
  enabled: boolean;
  updatedAt: string;
}

export interface BillingConfigResponse {
  marginMultiplier: number;
  featureRules: AiFeatureBillingRule[];
}

export type AiProviderId =
  | 'local_sensevoice'
  | 'deepseek'
  | 'gemini'
  | 'openai'
  | 'volcengine_doubao'
  | 'xfyun';

export interface AiRequestLogItem {
  id: string;
  createdAt: string;
  clientId: string;
  projectName: string;
  feature: AiFeatureId;
  provider: AiProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  audioDurationSec: number;
  estimatedCostUsd: number;
  estimatedCostCny: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string;
}

export interface AiPricingRule {
  id: string;
  provider: AiProviderId;
  model: string;
  displayName: string;
  unitType: 'tokens' | 'audio_minute';
  inputPriceUsdPer1m: number;
  outputPriceUsdPer1m: number;
  audioPriceUsdPerMin: number;
  updatedAt: string;
}

export interface AdminStatsResponse {
  summary: {
    totalRequests: number;
    successRequests: number;
    errorRequests: number;
    successRate: number;
    totalCostUsd: number;
    totalCostCny: number;
    totalPointsSpent?: number;
    estimatedRevenueCny?: number;
    grossMarginPct?: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalAudioSec: number;
    avgLatencyMs: number;
  };
  dailyTrend: Array<{
    date: string;
    requests: number;
    costCny: number;
    costUsd: number;
    pointsSpent: number;
    revenueCny: number;
    grossProfitCny: number;
    grossMarginPct: number;
  }>;
  byProvider: Array<{
    provider: string;
    requests: number;
    costCny: number;
    costUsd: number;
    tokens: number;
    audioSec: number;
  }>;
  byFeature: Array<{
    feature: string;
    requests: number;
    costCny: number;
    costUsd: number;
  }>;
  recentLogs: AiRequestLogItem[];
  usdToCnyRate: number;
}

export interface AdminUserPointsItem {
  id: string;
  nickname: string;
  email: string;
  githubLogin: string;
  authProvider: 'github' | 'email';
  tier?: SubscriptionTier;
  periodEnd?: string;
  balancePoints: number;
  monthlyGrantPoints?: number;
  rechargedPoints?: number;
  frozenPoints?: number;
  balanceAsrMinutes?: number;
  monthlyGrantAsrMinutes?: number;
  rechargedAsrMinutes?: number;
  frozenAsrMinutes?: number;
  totalSpentAsrMinutes?: number;
  totalRechargedPoints: number;
  totalRechargedFen: number;
  totalSpentPoints: number;
  todaySpentPoints: number;
  lastLoginAt: string;
  createdAt: string;
}

export interface AdminPointsDailyTrendItem {
  date: string;
  spentPoints: number;
  rechargedPoints: number;
  rechargedFen: number;
  spendCount: number;
  rechargeCount: number;
}

export interface AdminUsersPointsResponse {
  summary: {
    totalUsers: number;
    totalBalancePoints: number;
    totalRechargedPoints: number;
    totalRechargedFen: number;
    totalSpentPoints: number;
    todaySpentPoints: number;
  };
  dailyTrend: AdminPointsDailyTrendItem[];
  users: AdminUserPointsItem[];
}

export interface AdminPointTransactionItem {
  id: string;
  userId: string;
  userNickname: string;
  userEmail: string;
  userGithubLogin: string;
  txType: 'bonus' | 'recharge' | 'spend' | 'adjust';
  pointsDelta: number;
  asrMinutesDelta?: number;
  balanceAfter: number;
  amountFen: number;
  relatedId: string;
  feature: string;
  description: string;
  createdAt: string;
}

export interface AdminUserDetailProfile extends AdminUserPointsItem {
  avatarUrl: string;
  emailVerified: boolean;
  bonusPoints: number;
  bonusAsrMinutes?: number;
  monthlyGrantExpiresAt: string;
  billingCycle: string;
  subscriptionStatus: string;
  currentPeriodStart: string;
}

export interface AdminUserDetailDailyTrendItem {
  date: string;
  spentPoints: number;
  rechargedPoints: number;
  bonusPoints: number;
  adjustPoints: number;
  spendCount: number;
  rechargeCount: number;
}

export interface AdminUserDetailFeatureItem {
  feature: string;
  requests: number;
  spentPoints: number;
  costCny: number;
}

export interface AdminUserDetailProviderItem {
  provider: string;
  requests: number;
  spentPoints: number;
  costCny: number;
  tokens: number;
  audioSec: number;
}

export interface AdminUserDetailProjectItem {
  projectName: string;
  requests: number;
  spentPoints: number;
  costCny: number;
  lastUsedAt: string;
}

export interface AdminUserDetailModelItem {
  provider: string;
  model: string;
  requests: number;
  spentPoints: number;
  costCny: number;
  tokens: number;
  audioSec: number;
}

export interface AdminUserDetailTransactionItem extends AdminPointTransactionItem {
  provider?: string;
  model?: string;
}

export interface AdminUserDetailTxTypeItem {
  txType: 'bonus' | 'recharge' | 'spend' | 'adjust';
  count: number;
  totalPoints: number;
}

export interface AdminUserDetailResponse {
  user: AdminUserDetailProfile;
  aiSummary: {
    totalRequests: number;
    successRequests: number;
    errorRequests: number;
    successRate: number;
    totalPointsSpent: number;
    totalCostCny: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalAudioSec: number;
    avgLatencyMs: number;
  };
  dailyTrend: AdminUserDetailDailyTrendItem[];
  byFeature: AdminUserDetailFeatureItem[];
  byProvider: AdminUserDetailProviderItem[];
  byModel: AdminUserDetailModelItem[];
  byProject: AdminUserDetailProjectItem[];
  byTxType: AdminUserDetailTxTypeItem[];
  recentTransactions: AdminUserDetailTransactionItem[];
  recentLogs: Array<AiRequestLogItem & { pointsSpent: number }>;
}

export interface AdminUserPaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AppReleaseItem {
  id: string;
  version: string;
  platform: string;
  channel: string;
  downloadUrl: string;
  dmgUrl: string;
  sha256: string;
  fileSize: number;
  releaseNotes: string;
  isMandatory: boolean;
  isActive: boolean;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
}
