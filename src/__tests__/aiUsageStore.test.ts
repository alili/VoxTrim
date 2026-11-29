import { describe, expect, it } from 'vitest';
import {
  AiUsageRecord,
  UNASSIGNED_PROJECT_NAME,
  aggregateAiUsage,
  appendAiUsageRecord,
  buildAiUsageByDate,
  buildAiUsageByProject,
  buildAiUsagePointsMatrix,
  convertSpendTransactionsToUsageRecords,
  estimateRecordCostCny,
  exportAiUsageCsv,
  filterAiUsageRecords,
  formatAiUsageDateKey,
  isMockUsageRecord,
  mergeActualUsageRecords,
  normalizeAiUsageRecord,
  normalizeProjectName,
  resolveDisplayProjectName,
  resolveRecordPoints,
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

  it('resolves strictly actual points without fabricating estimates', () => {
    const exact = resolveRecordPoints({
      ...sampleRecords[0],
      pointsSpent: 320,
    });
    expect(exact).toEqual({ points: 320, estimated: false });

    const errRec = resolveRecordPoints({
      ...sampleRecords[0],
      pointsSpent: 320,
      status: 'error',
    });
    expect(errRec).toEqual({ points: 0, estimated: false });

    const localRec = resolveRecordPoints(sampleRecords[2]);
    expect(localRec).toEqual({ points: 0, estimated: false });

    const unbilledLegacy = resolveRecordPoints(sampleRecords[0], 0.9);
    expect(unbilledLegacy).toEqual({ points: 0, estimated: false });
  });

  it('filters mock and error records and merges local records with cloud spend transactions', () => {
    expect(isMockUsageRecord({ provider: 'local_sensevoice', model: 'mock-asr' })).toBe(true);
    expect(isMockUsageRecord({ provider: 'openai', model: 'mock-model' })).toBe(true);
    expect(isMockUsageRecord({ provider: 'deepseek', model: 'deepseek-chat' })).toBe(false);

    const baseTs = Date.parse('2026-11-24T11:00:00.000Z');
    const local: AiUsageRecord[] = [
      { ...sampleRecords[0], id: 'l_mock', provider: 'openai', model: 'mock-model', timestampMs: baseTs },
      { ...sampleRecords[0], id: 'l_err', status: 'error', timestampMs: baseTs },
      { ...sampleRecords[0], id: 'l_legacy_matched', timestampMs: baseTs - 2000 },
      { ...sampleRecords[0], id: 'l_local_free', provider: 'local_sensevoice', model: 'sense_voice_int8', timestampMs: baseTs - 5000 },
      { ...sampleRecords[0], id: 'l_legacy_unbilled', timestampMs: baseTs - 3600_000 },
    ];
    const txs = [
      {
        id: 'tx_match',
        userId: 'u1',
        txType: 'spend',
        pointsDelta: -240,
        balanceAfter: 9760,
        feature: 'shownotes_generate',
        description: 'deepseek/deepseek-chat (shownotes_generate)',
        createdAt: '2026-11-24T11:00:00.000Z',
      },
      {
        id: 'tx_cloud_only',
        userId: 'u1',
        txType: 'spend',
        pointsDelta: -540,
        balanceAfter: 9220,
        feature: 'asr_transcribe',
        description: 'volcengine_doubao/ssd-200 (asr_transcribe, 180s)',
        createdAt: '2026-11-24T12:00:00.000Z',
      },
    ];

    const merged = mergeActualUsageRecords(local, txs);
    expect(merged.map((r) => r.id)).toEqual(['tx_tx_cloud_only', 'l_legacy_matched', 'l_local_free']);
    expect(merged.find((r) => r.id === 'l_legacy_matched')?.pointsSpent).toBe(240);
    expect(merged.find((r) => r.id === 'l_local_free')?.pointsSpent).toBe(0);
    expect(merged.find((r) => r.id === 'tx_tx_cloud_only')?.pointsSpent).toBe(540);
  });

  it('builds a provider x feature points matrix and granular model rows', () => {
    const matrixRecords: AiUsageRecord[] = [
      { ...sampleRecords[0], pointsSpent: 280 },
      {
        ...sampleRecords[0],
        id: 'u1b',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        pointsSpent: 190,
      },
      { ...sampleRecords[1], pointsSpent: 4500 },
      { ...sampleRecords[2], status: 'success', pointsSpent: 0 },
    ];

    const matrix = buildAiUsagePointsMatrix(matrixRecords);
    expect(matrix.totalCalls).toBe(4);
    expect(matrix.totalPoints).toBe(280 + 190 + 4500);
    expect(matrix.providers.map((p) => p.provider)).toEqual([
      'volcengine_doubao',
      'deepseek',
      'gemini',
      'local_sensevoice',
    ]);
    expect(matrix.features.map((f) => f.feature)).toEqual([
      'asr_transcribe',
      'shownotes_generate',
      'live_asr',
    ]);
    expect(matrix.cells.shownotes_generate.deepseek.points).toBe(280);
    expect(matrix.cells.shownotes_generate.gemini.points).toBe(190);
    expect(matrix.cells.asr_transcribe.volcengine_doubao.points).toBe(4500);
    expect(matrix.rows[0].points).toBe(4500);
  });

  it('converts cloud spend transactions to usage records and ignores recharges', () => {
    const converted = convertSpendTransactionsToUsageRecords([
      {
        id: 'tx1',
        userId: 'u1',
        txType: 'recharge',
        pointsDelta: 10000,
        balanceAfter: 10000,
        description: '充值',
        createdAt: '2026-11-24T10:00:00.000Z',
      },
      {
        id: 'tx2',
        userId: 'u1',
        txType: 'spend',
        pointsDelta: -240,
        balanceAfter: 9760,
        feature: 'shownotes_generate',
        description: 'deepseek/deepseek-chat (shownotes_generate)',
        createdAt: '2026-11-24T11:00:00.000Z',
      },
      {
        id: 'tx3',
        userId: 'u1',
        txType: 'spend',
        pointsDelta: -540,
        balanceAfter: 9220,
        feature: 'asr_transcribe',
        description: 'volcengine_doubao/ssd-200 (asr_transcribe, 180s)',
        createdAt: '2026-11-24T12:00:00.000Z',
      },
    ]);

    expect(converted).toHaveLength(2);
    expect(converted[0]).toMatchObject({
      category: 'llm',
      provider: 'deepseek',
      model: 'deepseek-chat',
      feature: 'shownotes_generate',
      pointsSpent: 240,
    });
    expect(converted[1]).toMatchObject({
      category: 'asr',
      provider: 'volcengine_doubao',
      model: 'ssd-200',
      feature: 'asr_transcribe',
      audioDurationSec: 180,
      pointsSpent: 540,
    });
  });

  it('appends AI usage records safely in Node environment without throwing', async () => {
    const rec = await appendAiUsageRecord({
      category: 'llm',
      feature: 'wechat_article_generate',
      provider: 'deepseek',
      model: 'deepseek-chat',
      projectName: '声裁测试单集',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      audioDurationSec: 0,
      latencyMs: 500,
      status: 'success',
      pointsSpent: 300,
    });
    expect(rec.pointsSpent).toBe(300);
    expect(rec.feature).toBe('wechat_article_generate');
    expect(rec.projectName).toBe('声裁测试单集');
  });

  it('normalizes projectName, filters by custom date range and projectName, and exports project column', () => {
    expect(normalizeProjectName('  播客第10期  ')).toBe('播客第10期');
    expect(resolveDisplayProjectName('')).toBe(UNASSIGNED_PROJECT_NAME);

    const d1 = new Date(2026, 10, 20, 10, 0, 0).getTime();
    const d2 = new Date(2026, 10, 22, 14, 30, 0).getTime();
    const d3 = new Date(2026, 10, 24, 9, 15, 0).getTime();

    const projRecords: AiUsageRecord[] = [
      { ...sampleRecords[0], id: 'p1', timestampMs: d1, projectName: '播客A', pointsSpent: 120 },
      { ...sampleRecords[0], id: 'p2', timestampMs: d2, projectName: '播客B', pointsSpent: 300 },
      { ...sampleRecords[1], id: 'p3', timestampMs: d2 + 3600_000, projectName: '播客A', pointsSpent: 200 },
      { ...sampleRecords[0], id: 'p4', timestampMs: d3, pointsSpent: 50 },
    ];

    const singleDay = filterAiUsageRecords(projRecords, {
      timeRange: 'custom',
      startDate: formatAiUsageDateKey(d2),
      endDate: formatAiUsageDateKey(d2),
      provider: 'all',
      feature: 'all',
      status: 'all',
    });
    expect(singleDay.map((r) => r.id)).toEqual(['p2', 'p3']);

    // Swapped start/end dates should still match
    const swappedRange = filterAiUsageRecords(projRecords, {
      timeRange: 'custom',
      startDate: formatAiUsageDateKey(d3),
      endDate: formatAiUsageDateKey(d2),
      provider: 'all',
      feature: 'all',
      status: 'all',
    });
    expect(swappedRange.map((r) => r.id)).toEqual(['p2', 'p3', 'p4']);

    const projectAOnly = filterAiUsageRecords(projRecords, {
      timeRange: 'all',
      projectName: '播客A',
      provider: 'all',
      feature: 'all',
      status: 'all',
    });
    expect(projectAOnly.map((r) => r.id)).toEqual(['p1', 'p3']);

    const unassignedOnly = filterAiUsageRecords(projRecords, {
      timeRange: 'all',
      projectName: UNASSIGNED_PROJECT_NAME,
      provider: 'all',
      feature: 'all',
      status: 'all',
    });
    expect(unassignedOnly.map((r) => r.id)).toEqual(['p4']);

    const byDate = buildAiUsageByDate(projRecords);
    expect(byDate.map((g) => g.dateKey)).toEqual([
      formatAiUsageDateKey(d3),
      formatAiUsageDateKey(d2),
      formatAiUsageDateKey(d1),
    ]);
    expect(byDate[1].points).toBe(500);
    expect(byDate[1].projects).toEqual(['播客B', '播客A']);

    const byProject = buildAiUsageByProject(projRecords);
    expect(byProject.map((g) => g.projectName)).toEqual(['播客A', '播客B', UNASSIGNED_PROJECT_NAME]);
    expect(byProject[0].points).toBe(320);
    expect(byProject[0].activeDays).toBe(2);
    expect(byProject[2].isUnassigned).toBe(true);

    const summary = aggregateAiUsage(projRecords);
    expect(summary.byProject.length).toBe(3);

    const csv = exportAiUsageCsv(projRecords);
    expect(csv.startsWith('\uFEFF时间,类别,功能')).toBe(true);
    expect(csv).toContain(',项目,');
    expect(csv).toContain('播客A');
    expect(csv).toContain(UNASSIGNED_PROJECT_NAME);
  });

  it('preserves and inherits projectName when merging local and cloud spend transactions', () => {
    const baseTs = Date.parse('2026-11-24T11:00:00.000Z');
    const local: AiUsageRecord[] = [
      { ...sampleRecords[0], id: 'l1', timestampMs: baseTs - 1000 },
    ];
    const txs = [
      {
        id: 'tx_1',
        userId: 'u1',
        txType: 'spend',
        pointsDelta: -180,
        balanceAfter: 9820,
        feature: 'shownotes_generate',
        description: 'deepseek/deepseek-chat (shownotes_generate)',
        createdAt: '2026-11-24T11:00:00.000Z',
        projectName: '云端归属项目',
      },
    ];
    const merged = mergeActualUsageRecords(local, txs);
    expect(merged).toHaveLength(1);
    expect(merged[0].projectName).toBe('云端归属项目');
    expect(merged[0].pointsSpent).toBe(180);
  });
});
