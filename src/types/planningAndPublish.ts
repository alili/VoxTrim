import { GuestSocialAccount } from './podcast';

export type ShowCreationSource = 'scratch' | 'rss';

export interface EpisodeTitleTemplateItem {
  id: string;
  name: string;
  template: string;
}

export interface ShowProfile {
  id: string;
  title: string;
  subtitle?: string;
  description: string;
  author?: string;
  coverUrl?: string;
  rssUrl?: string;
  source: ShowCreationSource;
  hostIds: string[];
  pastEpisodes: RssEpisodeItem[];
  link?: string;
  language?: string;
  episodeTitleTemplate?: string;
  episodeTitleTemplates?: EpisodeTitleTemplateItem[];
  fetchedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RssShowInfo {
  rssUrl: string;
  title: string;
  description: string;
  author: string;
  imageUrl?: string;
  link?: string;
  language?: string;
  fetchedAt: string;
}

export interface RssEpisodeItem {
  id: string;
  guid: string;
  title: string;
  pubDate: string;
  durationText: string;
  durationSec: number;
  summary: string;
  descriptionHtml?: string;
  audioUrl?: string;
  link?: string;
  keywords: string[];
}

export type PersonRole = 'host' | 'co_host' | 'guest';

export interface PersonProfile {
  id: string;
  name: string;
  nickname?: string;
  role: PersonRole;
  title: string;
  organization: string;
  bio: string;
  avatarUrl?: string;
  posterUrl?: string;
  expertiseTags: string[];
  notableWorks: string;
  socialAccounts: GuestSocialAccount[];
  contact: string;
  notes: string;
  avatarColor: string;
  createdAt: string;
  updatedAt: string;
}

export type EpisodeLifecycleStage =
  | 'outline'
  | 'recording'
  | 'transcript'
  | 'editing'
  | 'review'
  | 'published';

export type EpisodePlanStatus =
  | 'draft'
  | 'outlined'
  | 'guest_shared'
  | 'ready_to_record'
  | 'recorded'
  | EpisodeLifecycleStage;

export interface PlanTopicSuggestion {
  id: string;
  title: string;
  angle: string;
  audienceHook: string;
  differentiation: string;
}

export type PlanQuestionStage = 'warmup' | 'core' | 'counterpoint' | 'closing';

export interface PlanQuestionItem {
  id: string;
  stage: PlanQuestionStage;
  question: string;
  intent: string;
  followUps: string[];
  estimatedMin: number;
  guestVisible: boolean;
}

export interface PlanInterviewTips {
  guestHighlights: string[];
  pastEpisodeOverlapNotes: string;
  pacingTips: string[];
  sensitiveAvoidances: string[];
  breakthroughTechniques: string[];
  hostDivisionTips: string[];
}

export type PlanMaterialType = 'article' | 'podcast' | 'book' | 'video' | 'note' | 'link';

export interface PlanMaterialItem {
  id: string;
  type: PlanMaterialType;
  title: string;
  url?: string;
  summary: string;
  tags: string[];
  addedAt: string;
}

export interface EpisodePlanShareRecord {
  shareUrl: string;
  shareId: string;
  updatedAt: string;
}

export type InterviewMapBranchTone = 'deepen' | 'pivot' | 'counter' | 'story';

export interface InterviewMapBranch {
  id: string;
  label: string;
  prompt: string;
  tone?: InterviewMapBranchTone;
}

export interface InterviewMapNode {
  id: string;
  title: string;
  goal: string;
  keyQuestion: string;
  branches: InterviewMapBranch[];
}

export interface InterviewMapTrack {
  id: string;
  name: string;
  summary?: string;
  color?: string;
  nodes: InterviewMapNode[];
}

export interface InterviewMapData {
  tracks: InterviewMapTrack[];
  notes?: string;
}

export interface PlanLastOperation {
  stage: EpisodeLifecycleStage;
  label: string;
  at: string; // ISO 时间戳
}

export interface EpisodePlan {
  id: string;
  showId?: string;
  titleTemplateId?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  title: string;
  status: EpisodePlanStatus;
  hostIds: string[];
  guestIds: string[];
  guestBackground?: string;
  initialIdea: string;
  targetAudience?: string;
  estimatedDurationMin?: number;
  plannedRecordDate: string;
  plannedPublishDate?: string;
  linkedRecordingDir?: string;
  linkedRecordingFiles?: string[];
  linkedProjectPath?: string;
  linkedProjectTitle?: string;
  lifecycleDates?: Partial<Record<EpisodeLifecycleStage, string>>;
  lifecycleNotes?: Partial<Record<EpisodeLifecycleStage, string>>;
  selectedTopicTitle?: string;
  topicSuggestions: PlanTopicSuggestion[];
  questions: PlanQuestionItem[];
  interviewMap?: InterviewMapData;
  tips: PlanInterviewTips;
  materials: PlanMaterialItem[];
  guestNotes: string;
  shareRecord?: EpisodePlanShareRecord;
  lastOperation?: PlanLastOperation;
  createdAt: string;
  updatedAt: string;
}

export interface PlanningStudioState {
  rssUrl: string;
  show: RssShowInfo | null;
  pastEpisodes: RssEpisodeItem[];
  shows?: ShowProfile[];
  activeShowId?: string | null;
  people: PersonProfile[];
  plans: EpisodePlan[];
  activePlanId: string | null;
  updatedAt?: string;
}

export type WavPubAuthMode = 'bearer_api_key' | 'cookie_session' | 'custom_header';

export interface WavPubConfig {
  baseUrl: string;
  authMode: WavPubAuthMode;
  apiKey: string;
  cookie: string;
  customHeaderName: string;
  customHeaderValue: string;
  podcastId: string;
  rssUrl: string;
  testEndpointPath: string;
  publishEndpointPath: string;
  defaultContentFormat: 'html' | 'markdown';
}

export type PublishMode = 'draft' | 'publish' | 'schedule';

export interface PublishEpisodeMeta {
  showTitle?: string;
  titleTemplate?: string;
  seasonNumber: string;
  episodeNumber: string;
  explicit: boolean;
  tags: string[];
  coverImageDataUrl?: string;
  coverImageFilePath?: string;
  audioFilePath?: string;
  publishMode: PublishMode;
  scheduledAt?: string;
  contentFormat: 'html' | 'markdown';
}

export interface PublishHistoryRecord {
  id: string;
  publishedAt: string;
  title: string;
  mode: PublishMode;
  status: 'success' | 'failed' | 'opened_web';
  endpoint: string;
  statusCode?: number;
  episodeId?: string;
  episodeUrl?: string;
  message: string;
  rawSnippet?: string;
}
