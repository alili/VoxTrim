export type ShareNoteType = 'comment' | 'cut' | 'typo' | 'highlight';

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
  comments: ShareCommentItem[];
  createdAt: string;
  updatedAt: string;
}

export type AiFeatureId =
  | 'asr_transcribe'
  | 'speaker_separation'
  | 'live_correction'
  | 'transcript_analysis'
  | 'shownotes_generate'
  | 'live_speaker_analysis';

export type AiProviderId =
  | 'local_sensevoice'
  | 'deepseek'
  | 'gemini'
  | 'openai'
  | 'volcengine_doubao';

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
