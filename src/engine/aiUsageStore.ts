import { invoke } from '@tauri-apps/api/core';
import type { PointTransaction } from './accountAuth';

export type AiUsageCategory = 'llm' | 'asr';

export type AiUsageFeature =
  | 'transcript_analysis'
  | 'shownotes_generate'
  | 'wechat_article_generate'
  | 'episode_plan_generate'
  | 'live_correction'
  | 'transcript_optimize'
  | 'live_insight'
  | 'live_summary'
  | 'live_minutes'
  | 'live_speaker_analysis'
  | 'asr_transcribe'
  | 'speaker_separation'
  | 'live_asr'
  | 'llm_call';

export interface AiUsageRecord {
  id: string;
  timestampMs: number;
  category: AiUsageCategory;
  feature: string;
  provider: string;
  model: string;
  projectName?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  audioDurationSec: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string;
  estimated?: boolean;
  pointsSpent?: number;
  pointsEstimated?: boolean;
}

export type AiUsageTimeRange = 'today' | '7d' | '30d' | 'all' | 'custom';

export interface AiUsageFilter {
  timeRange: AiUsageTimeRange;
  provider: string;
  feature: string;
  status: 'all' | 'success' | 'error';
  startDate?: string;
  endDate?: string;
  projectName?: string;
}

export interface AiUsageGroupStats {
  key: string;
  label: string;
  calls: number;
  successCalls: number;
  errorCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  audioDurationSec: number;
  estimatedCostCny: number;
}

export interface AiUsageDailyPoint {
  dateKey: string;
  calls: number;
  totalTokens: number;
  audioDurationSec: number;
  estimatedCostCny: number;
}

export interface AiUsageSummary {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalAudioDurationSec: number;
  estimatedCostCny: number;
  byProvider: AiUsageGroupStats[];
  byFeature: AiUsageGroupStats[];
  byProject: AiUsageGroupStats[];
  dailyTrend: AiUsageDailyPoint[];
}

export const UNASSIGNED_PROJECT_NAME = '未归属项目';

export function normalizeProjectName(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 120);
}

export function resolveDisplayProjectName(raw?: string): string {
  const clean = normalizeProjectName(raw);
  return clean || UNASSIGNED_PROJECT_NAME;
}

export function formatAiUsageDateKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const AI_USAGE_FEATURE_LABELS: Record<string, string> = {
  episode_plan_generate: 'AI 选题与访谈策划',
  transcript_analysis: '文稿摘要与诊断',
  shownotes_generate: 'Shownotes 生成',
  wechat_article_generate: '公众号长文生成',
  live_correction: '实时流式纠错',
  transcript_optimize: '文稿文字与时间戳精校',
  live_insight: '实时 AI 洞察',
  live_summary: '实时全场总结',
  live_minutes: '录制纪要分析',
  live_speaker_analysis: '发言人特征分析',
  asr_transcribe: '离线语音转写',
  speaker_separation: '单文件说话人分离',
  live_asr: '实时录制转写',
  llm_call: '通用大模型调用',
};

export const AI_USAGE_PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Google Gemini',
  openai: 'OpenAI / 兼容网关',
  anthropic: 'Anthropic Claude',
  volcengine_doubao: '火山引擎豆包语音',
  xfyun: '科大讯飞（听写 + 声纹）',
  local_sensevoice: '本地离线引擎 (SenseVoice)',
};

export const AI_USAGE_PROVIDER_SHORT_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  openai: 'OpenAI',
  anthropic: 'Claude',
  volcengine_doubao: '火山豆包',
  xfyun: '科大讯飞',
  local_sensevoice: '本地离线',
  local_only: '本地离线',
};

const BROWSER_USAGE_STORAGE_KEY = 'tapwave_ai_usage_records_v1';

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function getFeatureLabel(feature: string): string {
  return AI_USAGE_FEATURE_LABELS[feature] || feature || '未知功能';
}

export function getProviderLabel(provider: string): string {
  return AI_USAGE_PROVIDER_LABELS[provider] || provider || '未知平台';
}

export function getProviderShortLabel(provider: string): string {
  return AI_USAGE_PROVIDER_SHORT_LABELS[provider] || AI_USAGE_PROVIDER_LABELS[provider] || provider || '未知';
}

export function estimateRecordCostCny(record: AiUsageRecord): number {
  if (record.provider === 'local_sensevoice' || record.provider === 'local_only') {
    return 0;
  }
  if (record.category === 'asr') {
    const hours = Math.max(0, record.audioDurationSec) / 3600;
    if (record.provider === 'volcengine_doubao') {
      // 参考单价：约 1.8 元 / 小时
      return hours * 1.8;
    }
    if (record.provider === 'deepseek') {
      return hours * 1.2;
    }
    return 0;
  }

  const promptM = Math.max(0, record.promptTokens) / 1_000_000;
  const completionM = Math.max(0, record.completionTokens) / 1_000_000;
  if (record.provider === 'deepseek') {
    // DeepSeek 参考单价：输入约 2 元/百万 tokens，输出约 8 元/百万 tokens
    return promptM * 2.0 + completionM * 8.0;
  }
  if (record.provider === 'gemini') {
    // Gemini Flash 参考单价折合人民币：输入约 0.55 元/百万，输出约 2.2 元/百万
    return promptM * 0.55 + completionM * 2.2;
  }
  if (record.provider === 'openai') {
    // GPT-4o-mini 参考单价折合人民币：输入约 1.1 元/百万，输出约 4.4 元/百万
    return promptM * 1.1 + completionM * 4.4;
  }
  return 0;
}

export function normalizeAiUsageRecord(raw: unknown): AiUsageRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const ts = Number(obj.timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const promptTokens = Math.max(0, Math.round(Number(obj.promptTokens) || 0));
  const completionTokens = Math.max(0, Math.round(Number(obj.completionTokens) || 0));
  const totalTokensRaw = Math.max(0, Math.round(Number(obj.totalTokens) || 0));
  const totalTokens = totalTokensRaw > 0 ? totalTokensRaw : promptTokens + completionTokens;
  const rawPoints = obj.pointsSpent;
  const hasExplicitPoints =
    rawPoints !== undefined && rawPoints !== null && Number.isFinite(Number(rawPoints));
  const projectName = normalizeProjectName(obj.projectName);
  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `u_${ts}`,
    timestampMs: ts,
    category: obj.category === 'asr' ? 'asr' : 'llm',
    feature: typeof obj.feature === 'string' && obj.feature.trim() ? obj.feature.trim() : 'llm_call',
    provider:
      typeof obj.provider === 'string' && obj.provider.trim()
        ? obj.provider.trim()
        : 'local_sensevoice',
    model: typeof obj.model === 'string' ? obj.model.trim() : '',
    ...(projectName ? { projectName } : {}),
    promptTokens,
    completionTokens,
    totalTokens,
    audioDurationSec: Math.max(0, Number(obj.audioDurationSec) || 0),
    latencyMs: Math.max(0, Math.round(Number(obj.latencyMs) || 0)),
    status: obj.status === 'error' ? 'error' : 'success',
    errorMessage: typeof obj.errorMessage === 'string' ? obj.errorMessage : '',
    estimated: Boolean(obj.estimated),
    ...(hasExplicitPoints ? { pointsSpent: Math.max(0, Math.round(Number(rawPoints))) } : {}),
    ...(obj.pointsEstimated !== undefined ? { pointsEstimated: Boolean(obj.pointsEstimated) } : {}),
  };
}

function parseLocalDateBoundary(dateStr: string | undefined, endOfDay: boolean): number | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt = endOfDay
    ? new Date(year, month, day, 23, 59, 59, 999)
    : new Date(year, month, day, 0, 0, 0, 0);
  const ts = dt.getTime();
  return Number.isFinite(ts) ? ts : null;
}

export function filterAiUsageRecords(
  records: AiUsageRecord[],
  filter: AiUsageFilter,
  nowMs: number = Date.now()
): AiUsageRecord[] {
  let minTs = 0;
  let maxTs = Number.POSITIVE_INFINITY;
  if (filter.timeRange === 'today') {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    minTs = d.getTime();
  } else if (filter.timeRange === '7d') {
    minTs = nowMs - 7 * 24 * 60 * 60 * 1000;
  } else if (filter.timeRange === '30d') {
    minTs = nowMs - 30 * 24 * 60 * 60 * 1000;
  } else if (filter.timeRange === 'custom') {
    let startStr = filter.startDate;
    let endStr = filter.endDate;
    if (startStr && endStr && startStr > endStr) {
      [startStr, endStr] = [endStr, startStr];
    }
    const parsedStart = parseLocalDateBoundary(startStr, false);
    const parsedEnd = parseLocalDateBoundary(endStr, true);
    if (parsedStart !== null) minTs = parsedStart;
    if (parsedEnd !== null) maxTs = parsedEnd;
  }

  const targetProject =
    filter.projectName && filter.projectName !== 'all' ? filter.projectName : null;

  return records.filter((rec) => {
    if (minTs > 0 && rec.timestampMs < minTs) return false;
    if (maxTs < Number.POSITIVE_INFINITY && rec.timestampMs > maxTs) return false;
    if (filter.provider !== 'all' && rec.provider !== filter.provider) return false;
    if (filter.feature !== 'all' && rec.feature !== filter.feature) return false;
    if (filter.status !== 'all' && rec.status !== filter.status) return false;
    if (targetProject !== null && resolveDisplayProjectName(rec.projectName) !== targetProject) {
      return false;
    }
    return true;
  });
}

export function aggregateAiUsage(records: AiUsageRecord[]): AiUsageSummary {
  const providerMap = new Map<string, AiUsageGroupStats>();
  const featureMap = new Map<string, AiUsageGroupStats>();
  const projectMap = new Map<string, AiUsageGroupStats>();
  const dailyMap = new Map<string, AiUsageDailyPoint>();

  let successCalls = 0;
  let errorCalls = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;
  let totalAudioDurationSec = 0;
  let estimatedCostCny = 0;

  for (const rec of records) {
    const cost = estimateRecordCostCny(rec);
    if (rec.status === 'error') {
      errorCalls += 1;
    } else {
      successCalls += 1;
    }
    totalPromptTokens += rec.promptTokens;
    totalCompletionTokens += rec.completionTokens;
    totalTokens += rec.totalTokens;
    totalAudioDurationSec += rec.audioDurationSec;
    estimatedCostCny += cost;

    const pEntry = providerMap.get(rec.provider) || {
      key: rec.provider,
      label: getProviderLabel(rec.provider),
      calls: 0,
      successCalls: 0,
      errorCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 0,
      estimatedCostCny: 0,
    };
    pEntry.calls += 1;
    pEntry.successCalls += rec.status === 'error' ? 0 : 1;
    pEntry.errorCalls += rec.status === 'error' ? 1 : 0;
    pEntry.promptTokens += rec.promptTokens;
    pEntry.completionTokens += rec.completionTokens;
    pEntry.totalTokens += rec.totalTokens;
    pEntry.audioDurationSec += rec.audioDurationSec;
    pEntry.estimatedCostCny += cost;
    providerMap.set(rec.provider, pEntry);

    const fEntry = featureMap.get(rec.feature) || {
      key: rec.feature,
      label: getFeatureLabel(rec.feature),
      calls: 0,
      successCalls: 0,
      errorCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 0,
      estimatedCostCny: 0,
    };
    fEntry.calls += 1;
    fEntry.successCalls += rec.status === 'error' ? 0 : 1;
    fEntry.errorCalls += rec.status === 'error' ? 1 : 0;
    fEntry.promptTokens += rec.promptTokens;
    fEntry.completionTokens += rec.completionTokens;
    fEntry.totalTokens += rec.totalTokens;
    fEntry.audioDurationSec += rec.audioDurationSec;
    fEntry.estimatedCostCny += cost;
    featureMap.set(rec.feature, fEntry);

    const dayKey = formatAiUsageDateKey(rec.timestampMs);
    const dEntry = dailyMap.get(dayKey) || {
      dateKey: dayKey,
      calls: 0,
      totalTokens: 0,
      audioDurationSec: 0,
      estimatedCostCny: 0,
    };
    dEntry.calls += 1;
    dEntry.totalTokens += rec.totalTokens;
    dEntry.audioDurationSec += rec.audioDurationSec;
    dEntry.estimatedCostCny += cost;
    dailyMap.set(dayKey, dEntry);

    const projName = resolveDisplayProjectName(rec.projectName);
    const projEntry = projectMap.get(projName) || {
      key: projName,
      label: projName,
      calls: 0,
      successCalls: 0,
      errorCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec: 0,
      estimatedCostCny: 0,
    };
    projEntry.calls += 1;
    projEntry.successCalls += rec.status === 'error' ? 0 : 1;
    projEntry.errorCalls += rec.status === 'error' ? 1 : 0;
    projEntry.promptTokens += rec.promptTokens;
    projEntry.completionTokens += rec.completionTokens;
    projEntry.totalTokens += rec.totalTokens;
    projEntry.audioDurationSec += rec.audioDurationSec;
    projEntry.estimatedCostCny += cost;
    projectMap.set(projName, projEntry);
  }

  const sortByTokensThenCalls = (a: AiUsageGroupStats, b: AiUsageGroupStats) =>
    b.totalTokens - a.totalTokens || b.calls - a.calls;

  return {
    totalCalls: records.length,
    successCalls,
    errorCalls,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    totalAudioDurationSec,
    estimatedCostCny,
    byProvider: Array.from(providerMap.values()).sort(sortByTokensThenCalls),
    byFeature: Array.from(featureMap.values()).sort(sortByTokensThenCalls),
    byProject: Array.from(projectMap.values()).sort(sortByTokensThenCalls),
    dailyTrend: Array.from(dailyMap.values()).sort((a, b) =>
      a.dateKey.localeCompare(b.dateKey)
    ),
  };
}

function escapeCsvField(val: string): string {
  if (/[",\n\r]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export function exportAiUsageCsv(records: AiUsageRecord[]): string {
  const header = [
    '时间',
    '类别',
    '功能',
    '平台',
    '模型',
    '项目',
    '输入Tokens',
    '输出Tokens',
    '总Tokens',
    'ASR时长(秒)',
    '耗时(ms)',
    '预估费用(CNY)',
    '状态',
    '是否估算',
    '错误信息',
  ].join(',');

  const rows = records.map((r) => {
    const iso = new Date(r.timestampMs).toISOString();
    const cost = estimateRecordCostCny(r).toFixed(4);
    return [
      iso,
      r.category.toUpperCase(),
      getFeatureLabel(r.feature),
      getProviderLabel(r.provider),
      r.model || '-',
      resolveDisplayProjectName(r.projectName),
      String(r.promptTokens),
      String(r.completionTokens),
      String(r.totalTokens),
      r.audioDurationSec.toFixed(2),
      String(r.latencyMs),
      cost,
      r.status,
      r.estimated ? '是' : '否',
      r.errorMessage || '',
    ]
      .map(escapeCsvField)
      .join(',');
  });

  return `\uFEFF${[header, ...rows].join('\n')}`;
}

export const AI_USAGE_UPDATED_EVENT = 'voxtrim:ai-usage-updated';

export function notifyAiUsageUpdated(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new CustomEvent(AI_USAGE_UPDATED_EVENT));
}

export function isMockUsageRecord(record: Pick<AiUsageRecord, 'provider' | 'model'>): boolean {
  const model = (record.model || '').trim().toLowerCase();
  const provider = (record.provider || '').trim().toLowerCase();
  if (model === 'mock-asr' || model === 'mock-model' || model.startsWith('mock-')) {
    return true;
  }
  if (provider.startsWith('mock')) {
    return true;
  }
  return false;
}

export function resolveRecordPoints(
  record: AiUsageRecord,
  _tierDiscount = 1.0
): { points: number; estimated: boolean } {
  if (record.status === 'error') {
    return { points: 0, estimated: false };
  }
  if (typeof record.pointsSpent === 'number' && Number.isFinite(record.pointsSpent)) {
    return {
      points: Math.max(0, Math.round(record.pointsSpent)),
      estimated: false,
    };
  }
  return { points: 0, estimated: false };
}

export interface AiUsageMatrixCell {
  calls: number;
  successCalls: number;
  errorCalls: number;
  points: number;
  hasEstimatedPoints: boolean;
  totalTokens: number;
  audioDurationSec: number;
  models: string[];
}

export interface AiUsageProviderTaskRow {
  key: string;
  provider: string;
  providerLabel: string;
  providerShortLabel: string;
  model: string;
  feature: string;
  featureLabel: string;
  calls: number;
  successCalls: number;
  errorCalls: number;
  points: number;
  hasEstimatedPoints: boolean;
  totalTokens: number;
  audioDurationSec: number;
  lastTimestampMs: number;
}

export interface AiUsagePointsMatrix {
  providers: Array<{
    provider: string;
    label: string;
    shortLabel: string;
    totalPoints: number;
    totalCalls: number;
    totalTokens: number;
    totalAudioDurationSec: number;
  }>;
  features: Array<{
    feature: string;
    label: string;
    totalPoints: number;
    totalCalls: number;
    totalTokens: number;
    totalAudioDurationSec: number;
  }>;
  cells: Record<string, Record<string, AiUsageMatrixCell>>;
  rows: AiUsageProviderTaskRow[];
  totalPoints: number;
  totalCalls: number;
  totalTokens: number;
  totalAudioDurationSec: number;
  hasEstimatedPoints: boolean;
}

export function buildAiUsagePointsMatrix(
  records: AiUsageRecord[],
  tierDiscount = 1.0
): AiUsagePointsMatrix {
  const providerTotals = new Map<
    string,
    {
      provider: string;
      label: string;
      shortLabel: string;
      totalPoints: number;
      totalCalls: number;
      totalTokens: number;
      totalAudioDurationSec: number;
    }
  >();
  const featureTotals = new Map<
    string,
    {
      feature: string;
      label: string;
      totalPoints: number;
      totalCalls: number;
      totalTokens: number;
      totalAudioDurationSec: number;
    }
  >();
  const cells: Record<string, Record<string, AiUsageMatrixCell>> = {};
  const rowMap = new Map<string, AiUsageProviderTaskRow>();

  let totalPoints = 0;
  let totalCalls = 0;
  let totalTokens = 0;
  let totalAudioDurationSec = 0;
  let hasEstimatedPoints = false;

  for (const rec of records) {
    const { points, estimated } = resolveRecordPoints(rec, tierDiscount);
    if (estimated) hasEstimatedPoints = true;
    const isErr = rec.status === 'error';

    totalPoints += points;
    totalCalls += 1;
    totalTokens += rec.totalTokens;
    totalAudioDurationSec += rec.audioDurationSec;

    const pEntry = providerTotals.get(rec.provider) || {
      provider: rec.provider,
      label: getProviderLabel(rec.provider),
      shortLabel: getProviderShortLabel(rec.provider),
      totalPoints: 0,
      totalCalls: 0,
      totalTokens: 0,
      totalAudioDurationSec: 0,
    };
    pEntry.totalPoints += points;
    pEntry.totalCalls += 1;
    pEntry.totalTokens += rec.totalTokens;
    pEntry.totalAudioDurationSec += rec.audioDurationSec;
    providerTotals.set(rec.provider, pEntry);

    const fEntry = featureTotals.get(rec.feature) || {
      feature: rec.feature,
      label: getFeatureLabel(rec.feature),
      totalPoints: 0,
      totalCalls: 0,
      totalTokens: 0,
      totalAudioDurationSec: 0,
    };
    fEntry.totalPoints += points;
    fEntry.totalCalls += 1;
    fEntry.totalTokens += rec.totalTokens;
    fEntry.totalAudioDurationSec += rec.audioDurationSec;
    featureTotals.set(rec.feature, fEntry);

    if (!cells[rec.feature]) {
      cells[rec.feature] = {};
    }
    const cell = cells[rec.feature][rec.provider] || {
      calls: 0,
      successCalls: 0,
      errorCalls: 0,
      points: 0,
      hasEstimatedPoints: false,
      totalTokens: 0,
      audioDurationSec: 0,
      models: [],
    };
    cell.calls += 1;
    cell.successCalls += isErr ? 0 : 1;
    cell.errorCalls += isErr ? 1 : 0;
    cell.points += points;
    cell.hasEstimatedPoints = cell.hasEstimatedPoints || estimated;
    cell.totalTokens += rec.totalTokens;
    cell.audioDurationSec += rec.audioDurationSec;
    if (rec.model && !cell.models.includes(rec.model)) {
      cell.models.push(rec.model);
    }
    cells[rec.feature][rec.provider] = cell;

    const modelKey = rec.model || '-';
    const rowKey = `${rec.provider}::${modelKey}::${rec.feature}`;
    const rEntry = rowMap.get(rowKey) || {
      key: rowKey,
      provider: rec.provider,
      providerLabel: getProviderLabel(rec.provider),
      providerShortLabel: getProviderShortLabel(rec.provider),
      model: modelKey,
      feature: rec.feature,
      featureLabel: getFeatureLabel(rec.feature),
      calls: 0,
      successCalls: 0,
      errorCalls: 0,
      points: 0,
      hasEstimatedPoints: false,
      totalTokens: 0,
      audioDurationSec: 0,
      lastTimestampMs: 0,
    };
    rEntry.calls += 1;
    rEntry.successCalls += isErr ? 0 : 1;
    rEntry.errorCalls += isErr ? 1 : 0;
    rEntry.points += points;
    rEntry.hasEstimatedPoints = rEntry.hasEstimatedPoints || estimated;
    rEntry.totalTokens += rec.totalTokens;
    rEntry.audioDurationSec += rec.audioDurationSec;
    if (rec.timestampMs > rEntry.lastTimestampMs) {
      rEntry.lastTimestampMs = rec.timestampMs;
    }
    rowMap.set(rowKey, rEntry);
  }

  return {
    providers: Array.from(providerTotals.values()).sort(
      (a, b) => b.totalPoints - a.totalPoints || b.totalCalls - a.totalCalls
    ),
    features: Array.from(featureTotals.values()).sort(
      (a, b) => b.totalPoints - a.totalPoints || b.totalCalls - a.totalCalls
    ),
    cells,
    rows: Array.from(rowMap.values()).sort(
      (a, b) =>
        b.points - a.points ||
        b.calls - a.calls ||
        b.lastTimestampMs - a.lastTimestampMs
    ),
    totalPoints,
    totalCalls,
    totalTokens,
    totalAudioDurationSec,
    hasEstimatedPoints,
  };
}

export interface AiUsageDateGroup {
  dateKey: string;
  calls: number;
  successCalls: number;
  errorCalls: number;
  points: number;
  totalTokens: number;
  audioDurationSec: number;
  estimatedCostCny: number;
  projectCount: number;
  projects: string[];
  topFeatures: Array<{ feature: string; label: string; points: number; calls: number }>;
}

export interface AiUsageProjectGroup {
  projectName: string;
  isUnassigned: boolean;
  calls: number;
  successCalls: number;
  errorCalls: number;
  points: number;
  totalTokens: number;
  audioDurationSec: number;
  estimatedCostCny: number;
  lastTimestampMs: number;
  activeDays: number;
  providers: Array<{ provider: string; shortLabel: string; points: number; calls: number }>;
  features: Array<{ feature: string; label: string; points: number; calls: number }>;
}

export function buildAiUsageByDate(
  records: AiUsageRecord[],
  tierDiscount = 1.0
): AiUsageDateGroup[] {
  const dateMap = new Map<
    string,
    {
      dateKey: string;
      calls: number;
      successCalls: number;
      errorCalls: number;
      points: number;
      totalTokens: number;
      audioDurationSec: number;
      estimatedCostCny: number;
      projectStats: Map<string, { points: number; calls: number }>;
      featureStats: Map<string, { feature: string; label: string; points: number; calls: number }>;
    }
  >();

  for (const rec of records) {
    const dateKey = formatAiUsageDateKey(rec.timestampMs);
    const { points } = resolveRecordPoints(rec, tierDiscount);
    const cost = estimateRecordCostCny(rec);
    const isErr = rec.status === 'error';
    const projName = resolveDisplayProjectName(rec.projectName);

    let entry = dateMap.get(dateKey);
    if (!entry) {
      entry = {
        dateKey,
        calls: 0,
        successCalls: 0,
        errorCalls: 0,
        points: 0,
        totalTokens: 0,
        audioDurationSec: 0,
        estimatedCostCny: 0,
        projectStats: new Map(),
        featureStats: new Map(),
      };
      dateMap.set(dateKey, entry);
    }

    entry.calls += 1;
    entry.successCalls += isErr ? 0 : 1;
    entry.errorCalls += isErr ? 1 : 0;
    entry.points += points;
    entry.totalTokens += rec.totalTokens;
    entry.audioDurationSec += rec.audioDurationSec;
    entry.estimatedCostCny += cost;

    const pStat = entry.projectStats.get(projName) || { points: 0, calls: 0 };
    pStat.points += points;
    pStat.calls += 1;
    entry.projectStats.set(projName, pStat);

    const fStat = entry.featureStats.get(rec.feature) || {
      feature: rec.feature,
      label: getFeatureLabel(rec.feature),
      points: 0,
      calls: 0,
    };
    fStat.points += points;
    fStat.calls += 1;
    entry.featureStats.set(rec.feature, fStat);
  }

  return Array.from(dateMap.values())
    .map((entry) => {
      const projects = Array.from(entry.projectStats.entries())
        .sort((a, b) => b[1].points - a[1].points || b[1].calls - a[1].calls || a[0].localeCompare(b[0]))
        .map(([name]) => name);
      const topFeatures = Array.from(entry.featureStats.values()).sort(
        (a, b) => b.points - a.points || b.calls - a.calls
      );
      return {
        dateKey: entry.dateKey,
        calls: entry.calls,
        successCalls: entry.successCalls,
        errorCalls: entry.errorCalls,
        points: entry.points,
        totalTokens: entry.totalTokens,
        audioDurationSec: entry.audioDurationSec,
        estimatedCostCny: entry.estimatedCostCny,
        projectCount: projects.length,
        projects,
        topFeatures,
      };
    })
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

export function buildAiUsageByProject(
  records: AiUsageRecord[],
  tierDiscount = 1.0
): AiUsageProjectGroup[] {
  const projectMap = new Map<
    string,
    {
      projectName: string;
      isUnassigned: boolean;
      calls: number;
      successCalls: number;
      errorCalls: number;
      points: number;
      totalTokens: number;
      audioDurationSec: number;
      estimatedCostCny: number;
      lastTimestampMs: number;
      days: Set<string>;
      providerStats: Map<string, { provider: string; shortLabel: string; points: number; calls: number }>;
      featureStats: Map<string, { feature: string; label: string; points: number; calls: number }>;
    }
  >();

  for (const rec of records) {
    const cleanName = normalizeProjectName(rec.projectName);
    const projectName = cleanName || UNASSIGNED_PROJECT_NAME;
    const isUnassigned = !cleanName;
    const { points } = resolveRecordPoints(rec, tierDiscount);
    const cost = estimateRecordCostCny(rec);
    const isErr = rec.status === 'error';

    let entry = projectMap.get(projectName);
    if (!entry) {
      entry = {
        projectName,
        isUnassigned,
        calls: 0,
        successCalls: 0,
        errorCalls: 0,
        points: 0,
        totalTokens: 0,
        audioDurationSec: 0,
        estimatedCostCny: 0,
        lastTimestampMs: 0,
        days: new Set(),
        providerStats: new Map(),
        featureStats: new Map(),
      };
      projectMap.set(projectName, entry);
    }

    entry.calls += 1;
    entry.successCalls += isErr ? 0 : 1;
    entry.errorCalls += isErr ? 1 : 0;
    entry.points += points;
    entry.totalTokens += rec.totalTokens;
    entry.audioDurationSec += rec.audioDurationSec;
    entry.estimatedCostCny += cost;
    if (rec.timestampMs > entry.lastTimestampMs) {
      entry.lastTimestampMs = rec.timestampMs;
    }
    entry.days.add(formatAiUsageDateKey(rec.timestampMs));

    const provStat = entry.providerStats.get(rec.provider) || {
      provider: rec.provider,
      shortLabel: getProviderShortLabel(rec.provider),
      points: 0,
      calls: 0,
    };
    provStat.points += points;
    provStat.calls += 1;
    entry.providerStats.set(rec.provider, provStat);

    const featStat = entry.featureStats.get(rec.feature) || {
      feature: rec.feature,
      label: getFeatureLabel(rec.feature),
      points: 0,
      calls: 0,
    };
    featStat.points += points;
    featStat.calls += 1;
    entry.featureStats.set(rec.feature, featStat);
  }

  return Array.from(projectMap.values())
    .map((entry) => ({
      projectName: entry.projectName,
      isUnassigned: entry.isUnassigned,
      calls: entry.calls,
      successCalls: entry.successCalls,
      errorCalls: entry.errorCalls,
      points: entry.points,
      totalTokens: entry.totalTokens,
      audioDurationSec: entry.audioDurationSec,
      estimatedCostCny: entry.estimatedCostCny,
      lastTimestampMs: entry.lastTimestampMs,
      activeDays: entry.days.size,
      providers: Array.from(entry.providerStats.values()).sort(
        (a, b) => b.points - a.points || b.calls - a.calls
      ),
      features: Array.from(entry.featureStats.values()).sort(
        (a, b) => b.points - a.points || b.calls - a.calls
      ),
    }))
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.calls - a.calls ||
        b.lastTimestampMs - a.lastTimestampMs
    );
}

export function convertSpendTransactionsToUsageRecords(
  transactions: PointTransaction[]
): AiUsageRecord[] {
  const out: AiUsageRecord[] = [];
  for (const tx of transactions) {
    if (tx.txType !== 'spend' || tx.pointsDelta >= 0) continue;
    const desc = (tx.description || '').trim();
    // 匹配形如 "deepseek/deepseek-chat (shownotes_generate)" 或 "volcengine_doubao/ssd-200 (asr_transcribe, 180s)"
    const m = /^([^/\s]+)\/([^\s(]+)\s*\(([^,)]+)(?:,\s*(\d+(?:\.\d+)?)s)?\)/.exec(desc);
    const provider = m?.[1] || 'deepseek';
    const model = m?.[2] || '';
    const feature = (tx.feature || m?.[3] || 'llm_call').trim();
    const audioDurationSec = m?.[4] ? Math.max(0, Number(m[4]) || 0) : 0;
    const isAsr =
      feature === 'asr_transcribe' ||
      feature === 'speaker_separation' ||
      feature === 'live_asr';
    const parsedTs = Date.parse(tx.createdAt);
    const timestampMs = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now();
    const projectName = normalizeProjectName(tx.projectName);
    out.push({
      id: `tx_${tx.id}`,
      timestampMs,
      category: isAsr ? 'asr' : 'llm',
      feature,
      provider,
      model,
      ...(projectName ? { projectName } : {}),
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      audioDurationSec,
      latencyMs: 0,
      status: 'success',
      pointsSpent: Math.abs(Math.round(tx.pointsDelta)),
      pointsEstimated: false,
    });
  }
  return out;
}

export function mergeActualUsageRecords(
  localRecords: AiUsageRecord[],
  cloudTransactions: PointTransaction[]
): AiUsageRecord[] {
  const cloudRecords = convertSpendTransactionsToUsageRecords(cloudTransactions);
  const usedTxIndices = new Set<number>();
  const merged: AiUsageRecord[] = [];

  for (const rec of localRecords) {
    if (isMockUsageRecord(rec) || rec.status === 'error') continue;

    if (rec.provider === 'local_sensevoice' || rec.provider === 'local_only') {
      merged.push({ ...rec, pointsSpent: 0, pointsEstimated: false });
      continue;
    }

    let bestIdx = -1;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < cloudRecords.length; i++) {
      if (usedTxIndices.has(i)) continue;
      const tx = cloudRecords[i];
      if (tx.feature !== rec.feature || tx.provider !== rec.provider) continue;
      if (
        typeof rec.pointsSpent === 'number' &&
        Number.isFinite(rec.pointsSpent) &&
        rec.pointsSpent > 0 &&
        tx.pointsSpent !== Math.max(0, Math.round(rec.pointsSpent))
      ) {
        continue;
      }
      const diff = Math.abs(tx.timestampMs - rec.timestampMs);
      if (diff <= 30_000 && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      usedTxIndices.add(bestIdx);
      const mergedProj =
        normalizeProjectName(rec.projectName) ||
        normalizeProjectName(cloudRecords[bestIdx].projectName);
      merged.push({
        ...rec,
        ...(mergedProj ? { projectName: mergedProj } : {}),
        pointsSpent: cloudRecords[bestIdx].pointsSpent,
        pointsEstimated: false,
      });
    } else if (typeof rec.pointsSpent === 'number' && Number.isFinite(rec.pointsSpent)) {
      const localProj = normalizeProjectName(rec.projectName);
      merged.push({
        ...rec,
        ...(localProj ? { projectName: localProj } : {}),
        pointsSpent: Math.max(0, Math.round(rec.pointsSpent)),
        pointsEstimated: false,
      });
    }
  }

  for (let i = 0; i < cloudRecords.length; i++) {
    if (!usedTxIndices.has(i)) {
      merged.push(cloudRecords[i]);
    }
  }

  return merged.sort((a, b) => b.timestampMs - a.timestampMs);
}

export async function appendAiUsageRecord(
  input: Omit<AiUsageRecord, 'id' | 'timestampMs'> & { id?: string; timestampMs?: number }
): Promise<AiUsageRecord> {
  const ts =
    typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs) && input.timestampMs > 0
      ? Math.round(input.timestampMs)
      : Date.now();
  const id =
    typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `u_${ts}_${Math.random().toString(36).slice(2, 8)}`;
  const normalizedProj = normalizeProjectName(input.projectName);
  const normalized = normalizeAiUsageRecord({ ...input, id, timestampMs: ts }) || {
    id,
    timestampMs: ts,
    category: input.category === 'asr' ? 'asr' : 'llm',
    feature: input.feature || 'llm_call',
    provider: input.provider || 'local_sensevoice',
    model: input.model || '',
    ...(normalizedProj ? { projectName: normalizedProj } : {}),
    promptTokens: Math.max(0, Math.round(input.promptTokens || 0)),
    completionTokens: Math.max(0, Math.round(input.completionTokens || 0)),
    totalTokens: Math.max(0, Math.round(input.totalTokens || 0)),
    audioDurationSec: Math.max(0, Number(input.audioDurationSec) || 0),
    latencyMs: Math.max(0, Math.round(input.latencyMs || 0)),
    status: input.status === 'error' ? 'error' : 'success',
    errorMessage: input.errorMessage || '',
    estimated: Boolean(input.estimated),
    ...(typeof input.pointsSpent === 'number' && Number.isFinite(input.pointsSpent)
      ? { pointsSpent: Math.max(0, Math.round(input.pointsSpent)) }
      : {}),
    ...(input.pointsEstimated !== undefined ? { pointsEstimated: Boolean(input.pointsEstimated) } : {}),
  };

  if (isTauriRuntime()) {
    try {
      await invoke<boolean>('append_ai_usage_record', {
        recordJson: JSON.stringify(normalized),
      });
    } catch {
      // ignore write failure
    }
    notifyAiUsageUpdated();
    return normalized;
  }

  let wroteToApi = false;
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const resp = await fetch('/api/ai-usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized),
      });
      if (resp.ok) {
        wroteToApi = true;
      }
    } catch {
      // fallback to localStorage
    }
  }

  if (!wroteToApi && typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BROWSER_USAGE_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(parsed) ? parsed : [];
      list.unshift(normalized);
      window.localStorage.setItem(BROWSER_USAGE_STORAGE_KEY, JSON.stringify(list.slice(0, 2000)));
    } catch {
      // ignore storage quota errors
    }
  }

  notifyAiUsageUpdated();
  return normalized;
}

export async function loadAiUsageRecords(limit = 5000): Promise<AiUsageRecord[]> {
  if (isTauriRuntime()) {
    try {
      const raw = await invoke<string>('load_ai_usage_records', { limit });
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(normalizeAiUsageRecord)
        .filter((x): x is AiUsageRecord => x !== null)
        .sort((a, b) => b.timestampMs - a.timestampMs);
    } catch {
      return [];
    }
  }
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const resp = await fetch(`/api/ai-usage?limit=${encodeURIComponent(String(limit))}`);
      const ctype = resp.headers.get('content-type') || '';
      if (resp.ok && ctype.includes('application/json')) {
        const parsed = await resp.json();
        if (Array.isArray(parsed)) {
          return parsed
            .map(normalizeAiUsageRecord)
            .filter((x): x is AiUsageRecord => x !== null)
            .sort((a, b) => b.timestampMs - a.timestampMs)
            .slice(0, limit);
        }
      }
    } catch {
      // fallback to localStorage
    }
  }
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(BROWSER_USAGE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeAiUsageRecord)
      .filter((x): x is AiUsageRecord => x !== null)
      .sort((a, b) => b.timestampMs - a.timestampMs)
      .slice(0, limit);
  } catch {
    return [];
  }
}

export async function clearAiUsageRecords(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<boolean>('clear_ai_usage_records');
    notifyAiUsageUpdated();
    return;
  }
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      await fetch('/api/ai-usage', { method: 'DELETE' });
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(BROWSER_USAGE_STORAGE_KEY);
  }
  notifyAiUsageUpdated();
}
