import { getCloudBaseUrl } from './cloudSyncClient';
import type { UserSubscriptionInfo, UserWallet } from './accountAuth';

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

export type ModuleGateKey =
  | 'cloud_outline_share'
  | 'ai_interview_map'
  | 'multi_scenario_record'
  | 'hybrid_live_asr'
  | 'merged_track_asr'
  | 'ai_logic_map'
  | 'multi_device_align'
  | 'watermark_free_report'
  | 'style_profile_export'
  | 'broadcast_loudness_master'
  | 'reaper_export'
  | 'wavpub_publish'
  | 'flagship_models'
  | 'volcengine_asr'
  | 'byok'
  | 'wechat_article';

export const ECONOMY_MODELS_BY_PROVIDER: Record<string, string[]> = {
  deepseek: ['deepseek-chat'],
  gemini: ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-4-hydrogen'],
  openai: ['gpt-4o-mini'],
};

export function getEntitlementsForTier(
  tier: SubscriptionTier,
  periodEnd = ''
): UserEntitlements {
  if (tier === 'dev') {
    return {
      tier: 'dev',
      periodEnd,
      maxShows: 9999,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: true,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 9999,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: true,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: true,
      allowWechatArticle: true,
      maxVoiceprints: 9999,
      monthlyGrantAsrMinutes: 9999,
      monthlyGrantPoints: 100_000,
      pointsDiscount: 0.9,
    };
  }
  if (tier === 'studio') {
    return {
      tier: 'studio',
      periodEnd,
      maxShows: 9999,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: false,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 9999,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: true,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: true,
      allowWechatArticle: true,
      maxVoiceprints: 9999,
      monthlyGrantAsrMinutes: 360,
      monthlyGrantPoints: 1_800,
      pointsDiscount: 0.9,
    };
  }
  if (tier === 'pro') {
    return {
      tier: 'pro',
      periodEnd,
      maxShows: 1,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: false,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 10,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: false,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: false,
      allowWechatArticle: false,
      maxVoiceprints: 5,
      monthlyGrantAsrMinutes: 180,
      monthlyGrantPoints: 600,
      pointsDiscount: 1.0,
    };
  }
  return {
    tier: 'free',
    periodEnd: '',
    maxShows: 1,
    maxGuests: 10,
    maxPlans: 3,
    allowCloudOutlineShare: false,
    allowAiInterviewMap: false,
    maxRecordingDurationMin: 30,
    maxRecordingTracks: 2,
    allowMultiScenarioRecord: false,
    allowHybridLiveAsr: false,
    allowMergedTrackAsr: false,
    allowAiLogicMap: false,
    maxEditTracks: 2,
    allowMultiDeviceAlign: false,
    maxActiveDocShares: 1,
    allowWatermarkFreeReport: false,
    allowStyleProfileExport: false,
    allowBroadcastLoudnessMaster: false,
    allowReaperExport: false,
    allowWavpubPublish: false,
    allowFlagshipModels: false,
    allowVolcengineAsr: false,
    allowByok: false,
    allowWechatArticle: false,
    maxVoiceprints: 0,
    monthlyGrantAsrMinutes: 0,
    monthlyGrantPoints: 0,
    pointsDiscount: 1.0,
  };
}

export const DEFAULT_FREE_ENTITLEMENTS: UserEntitlements = getEntitlementsForTier('free');

export const CACHED_ENTITLEMENTS_KEY = 'podcraft.cachedEntitlements.v1';

/**
 * 读取本地缓存的会员权益（按 userId 隔离），用于新窗口首帧同步初始化，避免异步拉取前误判为 Free。
 */
export function loadCachedUserEntitlements(userId?: string): UserEntitlements {
  if (!userId) return DEFAULT_FREE_ENTITLEMENTS;
  try {
    const raw = localStorage.getItem(CACHED_ENTITLEMENTS_KEY);
    if (!raw) return DEFAULT_FREE_ENTITLEMENTS;
    const parsed = JSON.parse(raw) as { userId?: string; entitlements?: UserEntitlements };
    if (parsed.userId === userId && parsed.entitlements && typeof parsed.entitlements.tier === 'string') {
      return {
        ...getEntitlementsForTier(parsed.entitlements.tier, parsed.entitlements.periodEnd),
        ...parsed.entitlements,
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_FREE_ENTITLEMENTS;
}

/**
 * 持久化本地缓存的会员权益，或传 null 清除缓存。
 */
export function saveCachedUserEntitlements(
  entitlements: UserEntitlements | null,
  userId?: string
): void {
  try {
    if (!entitlements || !userId) {
      localStorage.removeItem(CACHED_ENTITLEMENTS_KEY);
      return;
    }
    localStorage.setItem(
      CACHED_ENTITLEMENTS_KEY,
      JSON.stringify({ userId, entitlements })
    );
  } catch {
    // ignore
  }
}

export function getRequiredTierForGate(key: ModuleGateKey): 'pro' | 'studio' | 'dev' {
  switch (key) {
    case 'multi_scenario_record':
      return 'dev';
    case 'byok':
    case 'wechat_article':
    case 'style_profile_export':
      return 'studio';
    default:
      return 'pro';
  }
}

export function normalizeUserEntitlements(
  rawEnt?: Partial<UserEntitlements> | null,
  fallbackTier?: SubscriptionTier,
  fallbackPeriodEnd?: string
): UserEntitlements {
  const isValidTier = (t: unknown): t is SubscriptionTier =>
    t === 'dev' || t === 'studio' || t === 'pro' || t === 'free';
  const tier: SubscriptionTier = isValidTier(rawEnt?.tier)
    ? rawEnt.tier
    : isValidTier(fallbackTier)
      ? fallbackTier
      : 'free';
  const periodEnd = rawEnt?.periodEnd || fallbackPeriodEnd || '';
  const base = getEntitlementsForTier(tier, periodEnd);
  if (!rawEnt) return base;
  const merged: UserEntitlements = { ...base };
  for (const [k, v] of Object.entries(rawEnt)) {
    if (v !== undefined && v !== null) {
      (merged as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return merged;
}

export function canUseModuleFeature(
  entitlements: UserEntitlements,
  key: ModuleGateKey
): boolean {
  const normalized = normalizeUserEntitlements(entitlements);
  switch (key) {
    case 'cloud_outline_share':
      return normalized.allowCloudOutlineShare;
    case 'ai_interview_map':
      return normalized.allowAiInterviewMap;
    case 'multi_scenario_record':
      return normalized.allowMultiScenarioRecord || normalized.tier === 'dev';
    case 'hybrid_live_asr':
      return (
        normalized.allowHybridLiveAsr ||
        normalized.tier === 'pro' ||
        normalized.tier === 'studio' ||
        normalized.tier === 'dev'
      );
    case 'merged_track_asr':
      return normalized.allowMergedTrackAsr;
    case 'ai_logic_map':
      return normalized.allowAiLogicMap;
    case 'multi_device_align':
      return normalized.allowMultiDeviceAlign;
    case 'watermark_free_report':
      return normalized.allowWatermarkFreeReport;
    case 'style_profile_export':
      return normalized.allowStyleProfileExport;
    case 'broadcast_loudness_master':
      return normalized.allowBroadcastLoudnessMaster;
    case 'reaper_export':
      return normalized.allowReaperExport;
    case 'wavpub_publish':
      return normalized.allowWavpubPublish;
    case 'flagship_models':
      return normalized.allowFlagshipModels;
    case 'volcengine_asr':
      return normalized.allowVolcengineAsr;
    case 'byok':
      return normalized.allowByok;
    case 'wechat_article':
      return normalized.allowWechatArticle;
  }
}

export function isModelAllowedByEntitlements(
  entitlements: UserEntitlements,
  provider: string,
  model: string
): boolean {
  if (entitlements.allowFlagshipModels) return true;
  if (provider === 'local_sensevoice' || provider === 'local_only') return true;
  if (provider === 'volcengine_doubao') return false;
  const allowed = ECONOMY_MODELS_BY_PROVIDER[provider] || [];
  const cleanModel = (model || '').trim().toLowerCase();
  if (!cleanModel) return true;
  return allowed.some((m) => m.toLowerCase() === cleanModel);
}

export const FEATURE_COMPLEXITY_PRICING: Record<
  string,
  { tierTag: 'S' | 'A' | 'B' | 'C'; featureMultiplier: number; minPoints: number; maxPointsCap: number }
> = {
  wechat_article_generate: { tierTag: 'S', featureMultiplier: 1.25, minPoints: 5, maxPointsCap: 240 },
  shownotes_generate: { tierTag: 'S', featureMultiplier: 1.2, minPoints: 4, maxPointsCap: 180 },
  episode_plan_generate: { tierTag: 'S', featureMultiplier: 1.15, minPoints: 3, maxPointsCap: 120 },
  transcript_analysis: { tierTag: 'A', featureMultiplier: 1.15, minPoints: 3, maxPointsCap: 150 },
  transcript_optimize: { tierTag: 'A', featureMultiplier: 1.1, minPoints: 2, maxPointsCap: 120 },
  live_minutes: { tierTag: 'A', featureMultiplier: 1.15, minPoints: 3, maxPointsCap: 120 },
  live_summary: { tierTag: 'A', featureMultiplier: 1.1, minPoints: 2, maxPointsCap: 80 },
  live_insight: { tierTag: 'B', featureMultiplier: 1.05, minPoints: 1, maxPointsCap: 25 },
  live_speaker_analysis: { tierTag: 'B', featureMultiplier: 1.05, minPoints: 1, maxPointsCap: 50 },
  live_correction: { tierTag: 'C', featureMultiplier: 1.0, minPoints: 1, maxPointsCap: 5 },
};

export function estimateLocalFeaturePoints(params: {
  feature: string;
  provider: string;
  model?: string;
  audioDurationSec?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  tierDiscount?: number;
}): number {
  const { feature, provider } = params;
  if (provider === 'local_sensevoice' || provider === 'local_only') return 0;
  const discount = Math.max(0.1, params.tierDiscount ?? 1.0);

  if (
    feature === 'asr_transcribe' ||
    feature === 'speaker_separation' ||
    feature === 'live_asr'
  ) {
    const billedSec = Math.max(10, Math.max(0, params.audioDurationSec ?? 60));
    const perMin =
      provider === 'volcengine_doubao'
        ? feature === 'speaker_separation'
          ? 18
          : feature === 'live_asr'
            ? 15
            : 12
        : provider === 'xfyun'
          ? feature === 'speaker_separation'
            ? 14
            : feature === 'live_asr'
              ? 12
              : 10
          : 10;
    return Math.max(1, Math.ceil((billedSec / 60) * perMin * discount));
  }

  const inTok = Math.max(0, params.estimatedInputTokens ?? 4000);
  const outTok = Math.max(0, params.estimatedOutputTokens ?? 1500);
  const m = (params.model || '').toLowerCase();
  // CNY per 1M tokens
  let inCny = 2.0;
  let outCny = 8.0;
  if (provider === 'gemini') {
    if (m.includes('pro') || m.includes('carbon')) {
      inCny = 9.0;
      outCny = 72.5;
    } else if (m.includes('argon') || m.includes('neon')) {
      inCny = 4.0;
      outCny = 16.0;
    } else {
      inCny = 1.1;
      outCny = 4.4;
    }
  } else if (provider === 'openai') {
    if (m.includes('gpt-4o') && !m.includes('mini')) {
      inCny = 18.1;
      outCny = 72.5;
    } else {
      inCny = 1.1;
      outCny = 4.4;
    }
  } else if (provider === 'deepseek' && m.includes('reasoner')) {
    inCny = 4.0;
    outCny = 16.0;
  }

  const costCny = (inTok / 1_000_000) * inCny + (outTok / 1_000_000) * outCny;
  const pricingRule = FEATURE_COMPLEXITY_PRICING[feature];
  const featureMult = pricingRule?.featureMultiplier ?? 1.0;
  const minPts = pricingRule?.minPoints ?? 1;
  const maxCap = pricingRule?.maxPointsCap ?? 500;
  const raw = Math.ceil(costCny * 3.35 * featureMult * discount * 100);
  return Math.min(maxCap, Math.max(minPts, raw));
}

export interface ParsedBillingError {
  kind: 'auth' | 'insufficient_points' | 'upgrade_required' | 'other';
  message: string;
}

export function parseBillingError(errMsg: string): ParsedBillingError {
  let msg = String(errMsg || '');
  const trimmed = msg.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        msg = parsed.error.trim();
      } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
        msg = parsed.message.trim();
      }
    } catch {
      // keep original message
    }
  }
  if (msg.includes('AUTH_401') || msg.includes('请先登录')) {
    return {
      kind: 'auth',
      message: msg.replace(/^.*AUTH_401:\s*/, '') || '请先登录声裁账号后使用云端 AI 服务',
    };
  }
  if (
    msg.includes('BILLING_402') ||
    msg.includes('Rep 余额不足') ||
    msg.includes('Rep余额不足') ||
    msg.includes('声望余额不足') ||
    msg.includes('声点余额不足') ||
    msg.includes('积分余额不足')
  ) {
    return {
      kind: 'insufficient_points',
      message: msg.replace(/^.*BILLING_402:\s*/, '') || '声望余额不足，请先充值或切换免费本地引擎',
    };
  }
  if (msg.includes('ENTITLEMENT_403') || msg.includes('专属')) {
    return {
      kind: 'upgrade_required',
      message: msg.replace(/^.*ENTITLEMENT_403:\s*/, '') || '当前会员等级暂不支持该功能，请升级套餐',
    };
  }
  return { kind: 'other', message: msg };
}

export async function fetchUserEntitlements(
  baseUrl: string | undefined,
  token: string
): Promise<{
  subscription: UserSubscriptionInfo;
  entitlements: UserEntitlements;
  wallet: UserWallet;
}> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先登录账号');
  }
  const base = (baseUrl || getCloudBaseUrl()).replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/entitlements`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${cleanToken}`,
    },
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(String(data.error || `获取会员权益失败 (${resp.status})`));
  }
  const sub = data.subscription as UserSubscriptionInfo;
  const normalizedEnt = normalizeUserEntitlements(
    data.entitlements as Partial<UserEntitlements> | undefined,
    sub?.tier,
    sub?.currentPeriodEnd
  );
  return {
    subscription: sub,
    entitlements: normalizedEnt,
    wallet: data.wallet as UserWallet,
  };
}

export interface PointsWorkloadEstimate {
  episodesLabel: string;
  asrHoursLabel: string;
  compactHoursLabel: string;
}

/**
 * 将声望额度换算为可感知的播客制作工作量参考：
 * 基准：1 期 60 分钟节目主要功能约 1,500 声望（Pro 3,000 声望/月 ≈ 2 期）；
 * 最完整全流程（含多轨高精度分轨 + 聊天/演讲副驾 + 摘要/Shownotes + 公众号长文生成）约 3,000 声望（¥30/期，Ultra 12,000 声望/月 ≈ 4 期）。
 */
export function estimatePointsWorkload(
  points: number,
  options?: { discount?: number; isMonthly?: boolean }
): PointsWorkloadEstimate {
  const safePts = Math.max(0, Math.round(points));
  const discount = Math.max(0.5, Math.min(1, options?.discount ?? 1));
  const effectivePts = Math.round(safePts / discount);

  if (safePts === 100) {
    return {
      episodesLabel: '约 1 期短节目 AI 体验',
      asrHoursLabel: '约 1~2 次文稿总结与 Shownotes',
      compactHoursLabel: '~1 期 AI',
    };
  }
  if (safePts === 300) {
    return {
      episodesLabel: '约 1~2 期 AI 创作',
      asrHoursLabel: '约 30 分钟云端转写或 2 期 AI 制作',
      compactHoursLabel: '~1.5 期 AI',
    };
  }
  if (safePts === 400) {
    return {
      episodesLabel: '配套 2 小时转录 AI 需求',
      asrHoursLabel: '约 2 期全套 AI 分析与 Shownotes',
      compactHoursLabel: '2h 配套 AI',
    };
  }
  if (safePts === 600) {
    return {
      episodesLabel: options?.isMonthly ? '约 3 期/月全套 AI 制作' : '约 3 期全套 AI 制作',
      asrHoursLabel: '配套 3 小时转录的策划/摘要/Shownotes',
      compactHoursLabel: '3h 配套 AI',
    };
  }
  if (safePts === 1000) {
    return {
      episodesLabel: options?.isMonthly ? '约 5 期/月 AI 制作' : '约 5 期全套 AI 制作',
      asrHoursLabel: '配套 5 小时转录 AI 需求（含总结/Shownotes）',
      compactHoursLabel: '5h 配套 AI',
    };
  }
  if (safePts === 1800) {
    return {
      episodesLabel: options?.isMonthly ? '约 6~9 期/月高阶 AI 创作' : '约 6~9 期高阶 AI 创作',
      asrHoursLabel: '配套 6 小时转录 + 公众号长文全流程',
      compactHoursLabel: '6h 配套 AI',
    };
  }
  if (safePts === 2000) {
    return {
      episodesLabel: '配套 10 小时转录 AI 需求',
      asrHoursLabel: '约 10 期全套 AI 分析与成稿',
      compactHoursLabel: '10h 配套 AI',
    };
  }
  if (safePts === 3200 || safePts === 3300) {
    return {
      episodesLabel: '约 16 期 AI 创作',
      asrHoursLabel: '约 16 期全套 AI 分析/Shownotes/长文',
      compactHoursLabel: '~16 期 AI',
    };
  }
  if (safePts === 11000 || safePts === 11500 || safePts === 12000) {
    return {
      episodesLabel: '约 50+ 期全套 AI 创作',
      asrHoursLabel: '高频团队 AI 成稿与深度分析储备',
      compactHoursLabel: '50+ 期 AI',
    };
  }

  const minutes = Math.max(0, Math.round(effectivePts / 10));
  if (effectivePts < 100) {
    return {
      episodesLabel: minutes > 0 ? `约 ${minutes} 分钟云端转写` : '余额较少，可使用免费本地识别',
      asrHoursLabel: `约 ${minutes} 分钟云端转写`,
      compactHoursLabel: `~${minutes}m 转写`,
    };
  }
  if (effectivePts < 1500) {
    const tenths = Math.max(1, Math.round((effectivePts / 1500) * 10));
    return {
      episodesLabel: `约 0.${tenths} 期主要功能（~${minutes}m 转写）`,
      asrHoursLabel: `约 ${minutes} 分钟云端转写 / AI 制作`,
      compactHoursLabel: `~${minutes}m 转写`,
    };
  }
  const eps = Math.max(1, Math.round(effectivePts / 1500));
  const hrs = Math.max(1, Math.round((minutes / 60) * 10) / 10);
  return {
    episodesLabel: `约可完成 ${eps} 期主要功能制作`,
    asrHoursLabel: `约 ${hrs} 小时云端转写`,
    compactHoursLabel: `~${hrs}h 转写`,
  };
}

export interface SubscriptionDisplayInfo {
  tierBadgeText: 'FREE' | 'PRO' | 'ULTRA' | 'DEV';
  tierNameCn: string;
  expiryDate: string | null;
  expiryLabel: string | null;
  daysRemaining: number | null;
  isExpired: boolean;
  isExpiringSoon: boolean;
  tooltipText: string;
}

/**
 * 格式化顶栏与账号面板的订阅等级与到期日期展示信息
 */
export function formatSubscriptionDisplay(params: {
  tier: SubscriptionTier;
  periodEnd?: string | null;
  status?: 'active' | 'expired' | null;
  nowMs?: number;
}): SubscriptionDisplayInfo {
  const { tier, periodEnd, status, nowMs = Date.now() } = params;
  const tierBadgeText =
    tier === 'dev' ? 'DEV' : tier === 'studio' ? 'ULTRA' : tier === 'pro' ? 'PRO' : 'FREE';
  const tierNameCn =
    tier === 'dev'
      ? 'Dev 会员'
      : tier === 'studio'
        ? 'Ultra 专业版'
        : tier === 'pro'
          ? 'Pro 创作版'
          : 'Free 免费版';

  const clean = typeof periodEnd === 'string' ? periodEnd.trim() : '';
  let expiryDate: string | null = null;
  let endMs = Number.NaN;

  if (clean) {
    if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
      const candidate = clean.slice(0, 10);
      const parsedFull = Date.parse(clean);
      const parsedDateOnly = Date.parse(`${candidate}T23:59:59Z`);
      if (Number.isFinite(parsedDateOnly)) {
        expiryDate = candidate;
        endMs = /^\d{4}-\d{2}-\d{2}$/.test(clean)
          ? parsedDateOnly
          : Number.isFinite(parsedFull)
            ? parsedFull
            : parsedDateOnly;
      }
    } else {
      const parsed = Date.parse(clean);
      if (Number.isFinite(parsed)) {
        expiryDate = new Date(parsed).toISOString().slice(0, 10);
        endMs = parsed;
      }
    }
  }

  const daysRemaining =
    expiryDate && Number.isFinite(endMs) ? Math.ceil((endMs - nowMs) / 86_400_000) : null;

  const isExpired = Boolean(
    expiryDate &&
      (status === 'expired' || (tier !== 'free' && daysRemaining !== null && daysRemaining <= 0))
  );

  const isExpiringSoon = Boolean(
    tier !== 'free' && !isExpired && daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 7
  );

  let expiryLabel: string | null = null;
  if (tier !== 'free' && expiryDate) {
    expiryLabel = `到期 ${expiryDate}`;
  } else if (tier === 'free' && status === 'expired' && expiryDate) {
    expiryLabel = `已到期 ${expiryDate}`;
  }

  let tooltipText = '当前订阅：Free 免费版（点击升级套餐）';
  if (tier !== 'free' && expiryDate) {
    tooltipText = isExpiringSoon
      ? `当前订阅：${tierNameCn} · 到期日期：${expiryDate}（剩余 ${daysRemaining} 天，即将到期）`
      : `当前订阅：${tierNameCn} · 到期日期：${expiryDate}`;
  } else if (tier !== 'free') {
    tooltipText = `当前订阅：${tierNameCn}`;
  } else if (status === 'expired' && expiryDate) {
    tooltipText = `订阅已于 ${expiryDate} 到期，当前为 Free 免费版（点击续费）`;
  }

  return {
    tierBadgeText,
    tierNameCn,
    expiryDate,
    expiryLabel,
    daysRemaining,
    isExpired,
    isExpiringSoon,
    tooltipText,
  };
}
