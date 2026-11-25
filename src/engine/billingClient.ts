import { getCloudBaseUrl } from './cloudSyncClient';
import type { UserSubscriptionInfo, UserWallet } from './accountAuth';

export type SubscriptionTier = 'free' | 'pro' | 'studio';

export interface UserEntitlements {
  tier: SubscriptionTier;
  periodEnd: string;
  maxShows: number;
  maxGuests: number;
  maxPlans: number;
  allowCloudOutlineShare: boolean;
  maxRecordingDurationMin: number;
  maxRecordingTracks: number;
  allowMultiScenarioRecord: boolean;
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
  monthlyGrantPoints: number;
  pointsDiscount: number;
}

export type ModuleGateKey =
  | 'cloud_outline_share'
  | 'multi_scenario_record'
  | 'multi_device_align'
  | 'watermark_free_report'
  | 'style_profile_export'
  | 'broadcast_loudness_master'
  | 'reaper_export'
  | 'wavpub_publish'
  | 'flagship_models'
  | 'volcengine_asr'
  | 'byok';

export const ECONOMY_MODELS_BY_PROVIDER: Record<string, string[]> = {
  deepseek: ['deepseek-chat'],
  gemini: ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-4-hydrogen'],
  openai: ['gpt-4o-mini'],
};

export function getEntitlementsForTier(
  tier: SubscriptionTier,
  periodEnd = ''
): UserEntitlements {
  if (tier === 'studio') {
    return {
      tier: 'studio',
      periodEnd,
      maxShows: 9999,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: true,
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
      monthlyGrantPoints: 100_000,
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
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 20,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: true,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: false,
      monthlyGrantPoints: 30_000,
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
    maxRecordingDurationMin: 30,
    maxRecordingTracks: 2,
    allowMultiScenarioRecord: false,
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
    monthlyGrantPoints: 0,
    pointsDiscount: 1.0,
  };
}

export const DEFAULT_FREE_ENTITLEMENTS: UserEntitlements = getEntitlementsForTier('free');

export function canUseModuleFeature(
  entitlements: UserEntitlements,
  key: ModuleGateKey
): boolean {
  switch (key) {
    case 'cloud_outline_share':
      return entitlements.allowCloudOutlineShare;
    case 'multi_scenario_record':
      return entitlements.allowMultiScenarioRecord;
    case 'multi_device_align':
      return entitlements.allowMultiDeviceAlign;
    case 'watermark_free_report':
      return entitlements.allowWatermarkFreeReport;
    case 'style_profile_export':
      return entitlements.allowStyleProfileExport;
    case 'broadcast_loudness_master':
      return entitlements.allowBroadcastLoudnessMaster;
    case 'reaper_export':
      return entitlements.allowReaperExport;
    case 'wavpub_publish':
      return entitlements.allowWavpubPublish;
    case 'flagship_models':
      return entitlements.allowFlagshipModels;
    case 'volcengine_asr':
      return entitlements.allowVolcengineAsr;
    case 'byok':
      return entitlements.allowByok;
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
          ? 180
          : feature === 'live_asr'
            ? 150
            : 120
        : provider === 'xfyun'
          ? feature === 'speaker_separation'
            ? 140
            : feature === 'live_asr'
              ? 120
              : 100
          : 100;
    return Math.max(10, Math.ceil((billedSec / 60) * perMin * discount));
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
  const featureMult = feature === 'live_correction' ? 0.85 : 1.0;
  return Math.max(1, Math.ceil(costCny * 2.5 * featureMult * discount * 1000));
}

export interface ParsedBillingError {
  kind: 'auth' | 'insufficient_points' | 'upgrade_required' | 'other';
  message: string;
}

export function parseBillingError(errMsg: string): ParsedBillingError {
  const msg = String(errMsg || '');
  if (msg.includes('AUTH_401') || msg.includes('请先登录')) {
    return {
      kind: 'auth',
      message: msg.replace(/^.*AUTH_401:\s*/, '') || '请先登录声裁账号后使用云端 AI 服务',
    };
  }
  if (msg.includes('BILLING_402') || msg.includes('声点余额不足') || msg.includes('积分余额不足')) {
    return {
      kind: 'insufficient_points',
      message: msg.replace(/^.*BILLING_402:\s*/, '') || '声点余额不足，请先充值或切换免费本地引擎',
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
  return {
    subscription: data.subscription as UserSubscriptionInfo,
    entitlements: data.entitlements as UserEntitlements,
    wallet: data.wallet as UserWallet,
  };
}
