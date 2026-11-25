import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  canUseModuleFeature,
  estimateLocalFeaturePoints,
  getEntitlementsForTier,
  isModelAllowedByEntitlements,
  parseBillingError,
} from '../engine/billingClient';

describe('billingClient entitlements and 1000 points = 1 CNY rules', () => {
  it('enforces Free vs Pro vs Studio module entitlements including Studio-only BYOK', () => {
    const free = DEFAULT_FREE_ENTITLEMENTS;
    expect(free.maxShows).toBe(1);
    expect(free.maxRecordingDurationMin).toBe(30);
    expect(free.maxRecordingTracks).toBe(2);
    expect(free.maxEditTracks).toBe(2);
    expect(canUseModuleFeature(free, 'cloud_outline_share')).toBe(false);
    expect(canUseModuleFeature(free, 'multi_scenario_record')).toBe(false);
    expect(canUseModuleFeature(free, 'broadcast_loudness_master')).toBe(false);
    expect(canUseModuleFeature(free, 'wavpub_publish')).toBe(false);
    expect(canUseModuleFeature(free, 'byok')).toBe(false);

    const pro = getEntitlementsForTier('pro', '2026-12-31T00:00:00Z');
    expect(pro.maxShows).toBe(1);
    expect(pro.maxRecordingTracks).toBeGreaterThanOrEqual(9999);
    expect(pro.maxEditTracks).toBeGreaterThanOrEqual(9999);
    expect(pro.monthlyGrantPoints).toBe(30_000);
    expect(pro.pointsDiscount).toBe(1.0);
    expect(canUseModuleFeature(pro, 'cloud_outline_share')).toBe(true);
    expect(canUseModuleFeature(pro, 'multi_scenario_record')).toBe(true);
    expect(canUseModuleFeature(pro, 'broadcast_loudness_master')).toBe(true);
    expect(canUseModuleFeature(pro, 'reaper_export')).toBe(true);
    expect(canUseModuleFeature(pro, 'wavpub_publish')).toBe(true);
    expect(canUseModuleFeature(pro, 'volcengine_asr')).toBe(true);
    expect(canUseModuleFeature(pro, 'byok')).toBe(false);

    const studio = getEntitlementsForTier('studio', '2026-12-31T00:00:00Z');
    expect(studio.maxShows).toBeGreaterThanOrEqual(9999);
    expect(studio.maxRecordingTracks).toBeGreaterThanOrEqual(9999);
    expect(studio.maxEditTracks).toBeGreaterThanOrEqual(9999);
    expect(studio.monthlyGrantPoints).toBe(100_000);
    expect(studio.pointsDiscount).toBe(0.9);
    expect(canUseModuleFeature(studio, 'byok')).toBe(true);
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

  it('estimates LLM and ASR points accurately on 1000 points = 1 CNY scale', () => {
    expect(
      estimateLocalFeaturePoints({
        feature: 'asr_transcribe',
        provider: 'local_sensevoice',
        audioDurationSec: 3600,
      })
    ).toBe(0);

    // 60 min DeepSeek ASR = 60 * 100 = 6000 points (6.00 CNY)
    expect(
      estimateLocalFeaturePoints({
        feature: 'asr_transcribe',
        provider: 'deepseek',
        audioDurationSec: 3600,
      })
    ).toBe(6000);

    // 60 min Volcengine speaker separation with Studio 0.9 discount = 60 * 180 * 0.9 = 9720 points
    expect(
      estimateLocalFeaturePoints({
        feature: 'speaker_separation',
        provider: 'volcengine_doubao',
        audioDurationSec: 3600,
        tierDiscount: 0.9,
      })
    ).toBe(9720);

    // live_correction micro-call should not suffer 20x floor distortion
    const microPts = estimateLocalFeaturePoints({
      feature: 'live_correction',
      provider: 'deepseek',
      model: 'deepseek-chat',
      estimatedInputTokens: 600,
      estimatedOutputTokens: 200,
    });
    expect(microPts).toBeGreaterThanOrEqual(1);
    expect(microPts).toBeLessThanOrEqual(15);
  });

  it('parses structured billing error codes AUTH_401 / BILLING_402 / ENTITLEMENT_403', () => {
    expect(parseBillingError('AUTH_401: 请先登录').kind).toBe('auth');
    expect(parseBillingError('BILLING_402: 声点余额不足').kind).toBe('insufficient_points');
    expect(parseBillingError('ENTITLEMENT_403: Pro+ 专属').kind).toBe('upgrade_required');
  });
});
