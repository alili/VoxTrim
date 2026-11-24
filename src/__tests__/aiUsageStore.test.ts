import { describe, expect, it } from 'vitest';
import {
  AiUsageRecord,
  aggregateAiUsage,
  estimateRecordCostCny,
  exportAiUsageCsv,
  filterAiUsageRecords,
  normalizeAiUsageRecord,
} from '../engine/aiUsageStore';

describe('aiUsageStore', () => {
  const now = new Date('2026-11-24T15:00:00.000Z').getTime();

  const sampleRecords: AiUsageRecord[] = [
    {
      id: 'u1',
      timestampMs: now - 3600_000,
      category: 'llm',
      feature: 'shownotes_generate',
      provider: 'deepseek',
      model: 'deepseek-chat',
      promptTokens: 2000,
      completionTokens: 500,
      totalTokens: 2500,
      audioDurationSec: 0,
      latencyMs: 1200,
      status: 'success',
    },
    {
      id: 'u2',
      timestampMs: now - 3 * 86400_000,
      category: 'asr',
      feature: 'asr_transcribe',
      provider: 'volcengine_doubao',
      model: 'ssd-200',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 1800,
      latencyMs: 4200,
      status: 'success',
    },
    {
      id: 'u3',
      timestampMs: now - 15 * 86400_000,
      category: 'asr',
      feature: 'live_asr',
      provider: 'local_sensevoice',
      model: 'sense_voice_int8',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 600,
      latencyMs: 600000,
      status: 'error',
      errorMessage: '模拟超时',
    },
  ];

  it('normalizes valid and invalid records safely', () => {
    expect(normalizeAiUsageRecord(null)).toBeNull();
    expect(normalizeAiUsageRecord({ timestampMs: 0 })).toBeNull();
    const norm = normalizeAiUsageRecord({
      timestampMs: 1700000000000,
      category: 'llm',
      feature: 'live_correction',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      promptTokens: 100,
      completionTokens: 50,
    });
    expect(norm).not.toBeNull();
    expect(norm?.totalTokens).toBe(150);
  });

  it('filters records by timeRange, provider, feature and status', () => {
    const todayOnly = filterAiUsageRecords(
      sampleRecords,
      { timeRange: 'today', provider: 'all', feature: 'all', status: 'all' },
      now
    );
    expect(todayOnly.map((r) => r.id)).toEqual(['u1']);

    const sevenDays = filterAiUsageRecords(
      sampleRecords,
      { timeRange: '7d', provider: 'all', feature: 'all', status: 'all' },
      now
    );
    expect(sevenDays.map((r) => r.id)).toEqual(['u1', 'u2']);

    const errorsOnly = filterAiUsageRecords(
      sampleRecords,
      { timeRange: 'all', provider: 'all', feature: 'all', status: 'error' },
      now
    );
    expect(errorsOnly.map((r) => r.id)).toEqual(['u3']);
  });

  it('aggregates totals, cost estimates, provider/feature groups and CSV export', () => {
    expect(estimateRecordCostCny(sampleRecords[2])).toBe(0);
    expect(estimateRecordCostCny(sampleRecords[1])).toBeCloseTo(0.9, 5);

    const summary = aggregateAiUsage(sampleRecords);
    expect(summary.totalCalls).toBe(3);
    expect(summary.successCalls).toBe(2);
    expect(summary.errorCalls).toBe(1);
    expect(summary.totalTokens).toBe(2500);
    expect(summary.totalAudioDurationSec).toBe(2400);
    expect(summary.estimatedCostCny).toBeGreaterThan(0.9);
    expect(summary.byProvider.length).toBe(3);
    expect(summary.byFeature.length).toBe(3);
    expect(summary.dailyTrend.length).toBe(3);

    const csv = exportAiUsageCsv(sampleRecords);
    expect(csv.startsWith('\uFEFF时间,类别,功能')).toBe(true);
    expect(csv).toContain('Shownotes 生成');
    expect(csv).toContain('火山引擎豆包语音');
  });
});
