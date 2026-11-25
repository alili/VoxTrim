import { invoke } from '@tauri-apps/api/core';

export type AiUsageCategory = 'llm' | 'asr';

export type AiUsageFeature =
  | 'transcript_analysis'
  | 'shownotes_generate'
  | 'live_correction'
  | 'live_insight'
  | 'live_summary'
  | 'live_minutes'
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
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  audioDurationSec: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string;
  estimated?: boolean;
}

export type AiUsageTimeRange = 'today' | '7d' | '30d' | 'all';

export interface AiUsageFilter {
  timeRange: AiUsageTimeRange;
  provider: string;
  feature: string;
  status: 'all' | 'success' | 'error';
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
  dailyTrend: AiUsageDailyPoint[];
}

export const AI_USAGE_FEATURE_LABELS: Record<string, string> = {
  episode_plan_generate: 'AI 选题与访谈策划',
  transcript_analysis: '文稿摘要与诊断',
  shownotes_generate: 'Shownotes 生成',
  live_correction: '实时流式纠错',
  live_insight: '实时 AI 洞察',
  live_summary: '实时全场总结',
  live_minutes: '录制纪要分析',
  asr_transcribe: '离线语音转写',
  speaker_separation: '单文件说话人分离',
  live_asr: '实时录制转写',
  llm_call: '通用大模型调用',
};

export const AI_USAGE_PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Google Gemini',
  openai: 'OpenAI / 兼容网关',
  volcengine_doubao: '火山引擎豆包语音',
  xfyun: '科大讯飞（听写 + 声纹）',
  local_sensevoice: '本地离线引擎 (SenseVoice)',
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
    promptTokens,
    completionTokens,
    totalTokens,
    audioDurationSec: Math.max(0, Number(obj.audioDurationSec) || 0),
    latencyMs: Math.max(0, Math.round(Number(obj.latencyMs) || 0)),
    status: obj.status === 'error' ? 'error' : 'success',
    errorMessage: typeof obj.errorMessage === 'string' ? obj.errorMessage : '',
    estimated: Boolean(obj.estimated),
  };
}

export function filterAiUsageRecords(
  records: AiUsageRecord[],
  filter: AiUsageFilter,
  nowMs: number = Date.now()
): AiUsageRecord[] {
  let minTs = 0;
  if (filter.timeRange === 'today') {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    minTs = d.getTime();
  } else if (filter.timeRange === '7d') {
    minTs = nowMs - 7 * 24 * 60 * 60 * 1000;
  } else if (filter.timeRange === '30d') {
    minTs = nowMs - 30 * 24 * 60 * 60 * 1000;
  }

  return records.filter((rec) => {
    if (minTs > 0 && rec.timestampMs < minTs) return false;
    if (filter.provider !== 'all' && rec.provider !== filter.provider) return false;
    if (filter.feature !== 'all' && rec.feature !== filter.feature) return false;
    if (filter.status !== 'all' && rec.status !== filter.status) return false;
    return true;
  });
}

function formatDateKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function aggregateAiUsage(records: AiUsageRecord[]): AiUsageSummary {
  const providerMap = new Map<string, AiUsageGroupStats>();
  const featureMap = new Map<string, AiUsageGroupStats>();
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

    const dayKey = formatDateKey(rec.timestampMs);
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
    return;
  }
  window.localStorage.removeItem(BROWSER_USAGE_STORAGE_KEY);
}
