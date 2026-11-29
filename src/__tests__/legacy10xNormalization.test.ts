import { describe, expect, it } from 'vitest';
import { normalizeLegacy10xAiLogPoints } from '../../cloud-web/functions/api/_lib/legacyBillingNormalization';

describe('normalizeLegacy10xAiLogPoints', () => {
  it('normalizes legacy 10x ASR and LLM records to current 100 pts/CNY scale', () => {
    // 旧版 100~180 点/分 的 ASR 历史记录（例如 10 分钟耗 1,500 点）应折算为 150 点
    const legacyAsr = normalizeLegacy10xAiLogPoints({
      pointsSpent: 1500,
      pointsPerCny: 0,
      estimatedCostCny: 0.04,
      audioDurationSec: 600,
      feature: 'asr_transcribe',
    });
    expect(legacyAsr).toEqual({ normalizedPoints: 150, wasLegacy10x: true });

    // 旧版 25x（25000 点/元）LLM 历史记录（成本 ¥0.02 耗 500 点）应折算为 50 点
    const legacyLlm = normalizeLegacy10xAiLogPoints({
      pointsSpent: 500,
      pointsPerCny: 0,
      estimatedCostCny: 0.02,
      audioDurationSec: 0,
      feature: 'shownotes_generate',
    });
    expect(legacyLlm).toEqual({ normalizedPoints: 50, wasLegacy10x: true });

    // 显式记录旧汇率 1000 的记录也应按比例折算
    const explicitLegacy = normalizeLegacy10xAiLogPoints({
      pointsSpent: 320,
      pointsPerCny: 1000,
      estimatedCostCny: 0.01,
      audioDurationSec: 0,
      feature: 'transcript_analysis',
    });
    expect(explicitLegacy).toEqual({ normalizedPoints: 32, wasLegacy10x: true });
  });

  it('preserves current 100 pts/CNY records and skips already-normalized rows idempotently', () => {
    // 新版 3.35x ~ 4.2x 倍率（成本 ¥0.02 耗 8 点）不应被误判为 10 倍
    const currentLlm = normalizeLegacy10xAiLogPoints({
      pointsSpent: 8,
      pointsPerCny: 0,
      estimatedCostCny: 0.02,
      audioDurationSec: 0,
      feature: 'shownotes_generate',
    });
    expect(currentLlm).toEqual({ normalizedPoints: 8, wasLegacy10x: false });

    // 新版 10~25 点/分 的 ASR 记录（10 分钟耗 200 点）不应被误伤
    const currentAsr = normalizeLegacy10xAiLogPoints({
      pointsSpent: 200,
      pointsPerCny: 0,
      estimatedCostCny: 0.04,
      audioDurationSec: 600,
      feature: 'asr_transcribe',
    });
    expect(currentAsr).toEqual({ normalizedPoints: 200, wasLegacy10x: false });

    // 已标记 pointsPerCny = 100 的记录必须幂等跳过
    const alreadyTagged = normalizeLegacy10xAiLogPoints({
      pointsSpent: 1500,
      pointsPerCny: 100,
      estimatedCostCny: 0.02,
      audioDurationSec: 600,
      feature: 'asr_transcribe',
    });
    expect(alreadyTagged).toEqual({ normalizedPoints: 1500, wasLegacy10x: false });
  });
});
