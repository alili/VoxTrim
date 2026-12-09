import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  canUseModuleFeature,
  estimateLocalFeaturePoints,
  estimatePointsWorkload,
  formatSubscriptionDisplay,
  getEntitlementsForTier,
  getRequiredTierForGate,
  isModelAllowedByEntitlements,
  normalizeUserEntitlements,
  parseBillingError,
} from '../engine/billingClient';

describe('billingClient entitlements and 100 points = 1 CNY rules', () => {
  it('enforces Free vs Pro vs Studio module entitlements including Studio-only BYOK', () => {
    const free = DEFAULT_FREE_ENTITLEMENTS;
    expect(free.maxShows).toBe(1);
    expect(free.maxRecordingDurationMin).toBe(30);
    expect(free.maxRecordingTracks).toBe(2);
    expect(free.maxEditTracks).toBe(2);
    expect(free.maxActiveDocShares).toBe(1);
    expect(free.maxVoiceprints).toBe(0);
    expect(canUseModuleFeature(free, 'cloud_outline_share')).toBe(false);
    expect(canUseModuleFeature(free, 'ai_interview_map')).toBe(false);
    expect(canUseModuleFeature(free, 'multi_scenario_record')).toBe(false);
    expect(canUseModuleFeature(free, 'hybrid_live_asr')).toBe(false);
    expect(canUseModuleFeature(free, 'merged_track_asr')).toBe(false);
    expect(canUseModuleFeature(free, 'ai_logic_map')).toBe(false);
    expect(canUseModuleFeature(free, 'style_profile_export')).toBe(false);
    expect(canUseModuleFeature(free, 'broadcast_loudness_master')).toBe(false);
    expect(canUseModuleFeature(free, 'wavpub_publish')).toBe(false);
    expect(canUseModuleFeature(free, 'byok')).toBe(false);
    expect(canUseModuleFeature(free, 'wechat_article')).toBe(false);

    const pro = getEntitlementsForTier('pro', '2026-12-31T00:00:00Z');
    expect(pro.maxShows).toBe(1);
    expect(pro.maxRecordingTracks).toBeGreaterThanOrEqual(9999);
    expect(pro.maxEditTracks).toBeGreaterThanOrEqual(9999);
    expect(pro.maxActiveDocShares).toBe(10);
    expect(pro.maxVoiceprints).toBe(5);
    expect(pro.monthlyGrantAsrMinutes).toBe(180);
    expect(pro.monthlyGrantPoints).toBe(600);
    expect(pro.pointsDiscount).toBe(1.0);
    expect(canUseModuleFeature(pro, 'cloud_outline_share')).toBe(true);
    expect(canUseModuleFeature(pro, 'ai_interview_map')).toBe(true);
    expect(canUseModuleFeature(pro, 'multi_scenario_record')).toBe(false);
    expect(canUseModuleFeature(pro, 'hybrid_live_asr')).toBe(true);
    expect(canUseModuleFeature(pro, 'merged_track_asr')).toBe(true);
    expect(canUseModuleFeature(pro, 'ai_logic_map')).toBe(true);
    expect(canUseModuleFeature(pro, 'style_profile_export')).toBe(false);
    expect(canUseModuleFeature(pro, 'broadcast_loudness_master')).toBe(true);
    expect(canUseModuleFeature(pro, 'reaper_export')).toBe(true);
    expect(canUseModuleFeature(pro, 'wavpub_publish')).toBe(true);
    expect(canUseModuleFeature(pro, 'volcengine_asr')).toBe(true);
    expect(canUseModuleFeature(pro, 'byok')).toBe(false);
    expect(canUseModuleFeature(pro, 'wechat_article')).toBe(false);

    const studio = getEntitlementsForTier('studio', '2026-12-31T00:00:00Z');
    expect(studio.maxShows).toBeGreaterThanOrEqual(9999);
    expect(studio.maxRecordingTracks).toBeGreaterThanOrEqual(9999);
    expect(studio.maxEditTracks).toBeGreaterThanOrEqual(9999);
    expect(studio.maxActiveDocShares).toBeGreaterThanOrEqual(9999);
    expect(studio.maxVoiceprints).toBeGreaterThanOrEqual(9999);
    expect(studio.monthlyGrantAsrMinutes).toBe(360);
    expect(studio.monthlyGrantPoints).toBe(1_800);
    expect(studio.pointsDiscount).toBe(0.9);
    expect(canUseModuleFeature(studio, 'multi_scenario_record')).toBe(false);
    expect(canUseModuleFeature(studio, 'style_profile_export')).toBe(true);
    expect(canUseModuleFeature(studio, 'byok')).toBe(true);
    expect(canUseModuleFeature(studio, 'wechat_article')).toBe(true);
    expect(getRequiredTierForGate('style_profile_export')).toBe('studio');
    expect(getRequiredTierForGate('ai_logic_map')).toBe('pro');
    expect(getRequiredTierForGate('multi_scenario_record')).toBe('dev');

    const dev = getEntitlementsForTier('dev', '2026-12-31T00:00:00Z');
    expect(dev.monthlyGrantPoints).toBe(100_000);
    expect(canUseModuleFeature(dev, 'multi_scenario_record')).toBe(true);
    expect(canUseModuleFeature(dev, 'style_profile_export')).toBe(true);
    expect(canUseModuleFeature(dev, 'byok')).toBe(true);
    expect(canUseModuleFeature(dev, 'wechat_article')).toBe(true);
  });

  it('restricts Free tier to local and economy models while allowing Pro/Studio full access', () => {
    const free = getEntitlementsForTier('free');
    const pro = getEntitlementsForTier('pro');

    expect(isModelAllowedByEntitlements(free, 'local_sensevoice', 'sensevoice')).toBe(true);
    expect(isModelAllowedByEntitlements(free, 'deepseek', 'deepseek-chat')).toBe(true);
    expect(isModelAllowedByEntitlements(free, 'gemini', 'gemini-4-hydrogen')).toBe(true);
    expect(isModelAllowedByEntitlements(free, 'gemini', 'gemini-4-carbon')).toBe(false);
    expect(isModelAllowedByEntitlements(free, 'volcengine_doubao', 'volcengine-asr')).toBe(false);

    expect(isModelAllowedByEntitlements(pro, 'gemini', 'gemini-4-carbon')).toBe(true);
    expect(isModelAllowedByEntitlements(pro, 'volcengine_doubao', 'volcengine-asr')).toBe(true);
  });

  it('estimates LLM and ASR points accurately on 100 points = 1 CNY scale', () => {
    expect(
      estimateLocalFeaturePoints({
        feature: 'asr_transcribe',
        provider: 'local_sensevoice',
        audioDurationSec: 3600,
      })
    ).toBe(0);

    // 60 min DeepSeek ASR = 60 * 10 = 600 points (6.00 CNY)
    expect(
      estimateLocalFeaturePoints({
        feature: 'asr_transcribe',
        provider: 'deepseek',
        audioDurationSec: 3600,
      })
    ).toBe(600);

    // 60 min Volcengine speaker separation with Studio 0.9 discount = 60 * 18 * 0.9 = 972 points
    expect(
      estimateLocalFeaturePoints({
        feature: 'speaker_separation',
        provider: 'volcengine_doubao',
        audioDurationSec: 3600,
        tierDiscount: 0.9,
      })
    ).toBe(972);

    // live_correction micro-call should not suffer floor distortion
    const microPts = estimateLocalFeaturePoints({
      feature: 'live_correction',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 600,
      estimatedOutputTokens: 200,
    });
    expect(microPts).toBeGreaterThanOrEqual(1);
    expect(microPts).toBeLessThanOrEqual(5);

    // Complexity-tiered margins: S (shownotes / plan) > A (analysis) > B (insight) > C (correction)
    const shownotesPts = estimateLocalFeaturePoints({
      feature: 'shownotes_generate',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 4000,
      estimatedOutputTokens: 1500,
    });
    const wechatArticlePts = estimateLocalFeaturePoints({
      feature: 'wechat_article_generate',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 4000,
      estimatedOutputTokens: 1500,
    });
    const planPts = estimateLocalFeaturePoints({
      feature: 'episode_plan_generate',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 4000,
      estimatedOutputTokens: 1500,
    });
    const analysisPts = estimateLocalFeaturePoints({
      feature: 'transcript_analysis',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 4000,
      estimatedOutputTokens: 1500,
    });
    const insightPts = estimateLocalFeaturePoints({
      feature: 'live_insight',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 4000,
      estimatedOutputTokens: 1500,
    });
    expect(wechatArticlePts).toBeGreaterThanOrEqual(5);
    expect(wechatArticlePts).toBeGreaterThanOrEqual(shownotesPts);
    expect(shownotesPts).toBeGreaterThanOrEqual(4);
    expect(planPts).toBeGreaterThanOrEqual(3);
    expect(analysisPts).toBeGreaterThanOrEqual(3);
    expect(shownotesPts).toBeGreaterThanOrEqual(planPts);
    expect(planPts).toBeGreaterThanOrEqual(analysisPts);
    expect(analysisPts).toBeGreaterThanOrEqual(insightPts);
    expect(insightPts).toBeGreaterThan(microPts);
  });

  it('parses structured billing error codes AUTH_401 / BILLING_402 / ENTITLEMENT_403', () => {
    expect(parseBillingError('AUTH_401: 请先登录').kind).toBe('auth');
    expect(parseBillingError('BILLING_402: Rep 余额不足').kind).toBe('insufficient_points');
    expect(parseBillingError('Rep 余额不足').kind).toBe('insufficient_points');
    expect(parseBillingError('BILLING_402: 声望余额不足').kind).toBe('insufficient_points');
    expect(parseBillingError('声点余额不足').kind).toBe('insufficient_points');
    expect(parseBillingError('ENTITLEMENT_403: Pro+ 专属').kind).toBe('upgrade_required');

    const jsonErr = parseBillingError(
      '{"error":"AUTH_401: 请先登录声裁账号后再使用云端 AI 服务","code":"AUTH_401"}'
    );
    expect(jsonErr.kind).toBe('auth');
    expect(jsonErr.message).toBe('请先登录声裁账号后再使用云端 AI 服务');
  });

  it('estimates podcast production workload for tiers, packs, and wallet balances', () => {
    expect(estimatePointsWorkload(100).episodesLabel).toContain('1 期短节目');
    expect(estimatePointsWorkload(600, { isMonthly: true }).episodesLabel).toBe(
      '约 3 期/月全套 AI 制作'
    );
    expect(estimatePointsWorkload(1800, { discount: 0.9, isMonthly: true }).episodesLabel).toBe(
      '约 6~9 期/月高阶 AI 创作'
    );
    expect(estimatePointsWorkload(400).episodesLabel).toBe('配套 2 小时转录 AI 需求');
    expect(estimatePointsWorkload(1000).episodesLabel).toBe('约 5 期全套 AI 制作');
    expect(estimatePointsWorkload(3200).episodesLabel).toBe('约 16 期 AI 创作');
    expect(estimatePointsWorkload(11000).episodesLabel).toBe('约 50+ 期全套 AI 创作');
    expect(estimatePointsWorkload(4500).episodesLabel).toContain('主要功能制作');
  });

  it('formats subscription tier and expiry date for top bar display', () => {
    const nowMs = Date.parse('2026-11-26T00:00:00Z');

    const proActive = formatSubscriptionDisplay({
      tier: 'pro',
      periodEnd: '2027-11-25T10:00:00Z',
      status: 'active',
      nowMs,
    });
    expect(proActive.tierBadgeText).toBe('PRO');
    expect(proActive.expiryDate).toBe('2027-11-25');
    expect(proActive.expiryLabel).toBe('到期 2027-11-25');
    expect(proActive.isExpired).toBe(false);
    expect(proActive.isExpiringSoon).toBe(false);
    expect(proActive.tooltipText).toContain('Pro 创作版');
    expect(proActive.tooltipText).toContain('2027-11-25');

    const studioSoon = formatSubscriptionDisplay({
      tier: 'studio',
      periodEnd: '2026-11-30T12:00:00Z',
      status: 'active',
      nowMs,
    });
    expect(studioSoon.tierBadgeText).toBe('ULTRA');
    expect(studioSoon.expiryLabel).toBe('到期 2026-11-30');
    expect(studioSoon.isExpired).toBe(false);
    expect(studioSoon.isExpiringSoon).toBe(true);
    expect(studioSoon.tooltipText).toContain('即将到期');

    const expiredFree = formatSubscriptionDisplay({
      tier: 'free',
      periodEnd: '2026-10-01T00:00:00Z',
      status: 'expired',
      nowMs,
    });
    expect(expiredFree.tierBadgeText).toBe('FREE');
    expect(expiredFree.expiryLabel).toBe('已到期 2026-10-01');
    expect(expiredFree.isExpired).toBe(true);
    expect(expiredFree.tooltipText).toContain('2026-10-01');

    const normalFree = formatSubscriptionDisplay({
      tier: 'free',
      periodEnd: '',
      status: 'active',
      nowMs,
    });
    expect(normalFree.tierBadgeText).toBe('FREE');
    expect(normalFree.expiryLabel).toBeNull();
    expect(normalFree.isExpired).toBe(false);

    const invalidDate = formatSubscriptionDisplay({
      tier: 'pro',
      periodEnd: 'invalid-date-string',
      status: 'active',
      nowMs,
    });
    expect(invalidDate.expiryDate).toBeNull();
    expect(invalidDate.expiryLabel).toBeNull();
  });

  it('normalizes partial studio/pro entitlements missing allowHybridLiveAsr', () => {
    const partialStudio = {
      tier: 'studio',
      allowByok: true,
    } as unknown as ReturnType<typeof getEntitlementsForTier>;
    expect(canUseModuleFeature(partialStudio, 'hybrid_live_asr')).toBe(true);
    expect(normalizeUserEntitlements(partialStudio).allowHybridLiveAsr).toBe(true);

    const partialPro = {
      tier: 'pro',
    } as unknown as ReturnType<typeof getEntitlementsForTier>;
    expect(canUseModuleFeature(partialPro, 'hybrid_live_asr')).toBe(true);
    expect(normalizeUserEntitlements(partialPro).allowHybridLiveAsr).toBe(true);
  });
});
