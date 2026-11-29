import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Clock,
  Coins,
  Cpu,
  Download,
  Lock,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  AI_USAGE_UPDATED_EVENT,
  AiUsageFilter,
  AiUsageRecord,
  AiUsageTimeRange,
  aggregateAiUsage,
  buildAiUsageByProject,
  clearAiUsageRecords,
  estimateRecordCostCny,
  exportAiUsageCsv,
  filterAiUsageRecords,
  formatAiUsageDateKey,
  getFeatureLabel,
  getProviderLabel,
  loadAiUsageRecords,
  resolveDisplayProjectName,
} from '../engine/aiUsageStore';
import {
  AiPlatformConfig,
  fetchBackendAiProvidersStatus,
  getCachedAiPlatformConfig,
  getCachedAllowByok,
  isOpenAiEnabledInConfig,
} from '../engine/aiPlatformConfig';

export interface AiUsagePageProps {
  aiPlatformConfig?: AiPlatformConfig;
  allowByok?: boolean;
  onBackToStudio: () => void;
  onNotify?: (msg: string) => void;
}

function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${remM}m`;
}

function formatNumber(n: number): string {
  return n.toLocaleString('zh-CN');
}

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const AiUsagePage: React.FC<AiUsagePageProps> = ({
  aiPlatformConfig,
  allowByok,
  onBackToStudio,
  onNotify,
}) => {
  const [records, setRecords] = useState<AiUsageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [openAiBackendEnabled, setOpenAiBackendEnabled] = useState(false);
  const [filter, setFilter] = useState<AiUsageFilter>(() => {
    const today = formatAiUsageDateKey(Date.now());
    return {
      timeRange: '7d',
      startDate: today,
      endDate: today,
      projectName: 'all',
      provider: 'all',
      feature: 'all',
      status: 'all',
    };
  });
  const [trendMetric, setTrendMetric] = useState<'tokens' | 'calls' | 'cost'>('tokens');
  const [visibleRows, setVisibleRows] = useState(50);
  const [confirmClear, setConfirmClear] = useState(false);

  const refreshRecords = useCallback(async () => {
    setLoading(true);
    try {
      const list = await loadAiUsageRecords(5000);
      setRecords(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshRecords();
  }, [refreshRecords]);

  useEffect(() => {
    const onUpdated = () => {
      void refreshRecords();
    };
    window.addEventListener(AI_USAGE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AI_USAGE_UPDATED_EVENT, onUpdated);
  }, [refreshRecords]);

  useEffect(() => {
    let active = true;
    void fetchBackendAiProvidersStatus()
      .then((list) => {
        if (!active || !list) return;
        const openai = list.find((item) => item.provider === 'openai');
        setOpenAiBackendEnabled(Boolean(openai && openai.enabled && openai.configured));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const openAiEnabled =
    isOpenAiEnabledInConfig(
      aiPlatformConfig ?? getCachedAiPlatformConfig(),
      allowByok ?? getCachedAllowByok()
    ) || openAiBackendEnabled;

  const visibleRecords = useMemo(
    () => (openAiEnabled ? records : records.filter((r) => r.provider !== 'openai')),
    [records, openAiEnabled]
  );

  const availableProviders = useMemo(
    () => Array.from(new Set(visibleRecords.map((r) => r.provider))).sort(),
    [visibleRecords]
  );

  const availableFeatures = useMemo(
    () => Array.from(new Set(visibleRecords.map((r) => r.feature))).sort(),
    [visibleRecords]
  );

  const availableProjects = useMemo(
    () => buildAiUsageByProject(visibleRecords).map((p) => p.projectName),
    [visibleRecords]
  );

  const filteredRecords = useMemo(
    () => filterAiUsageRecords(visibleRecords, filter),
    [visibleRecords, filter]
  );

  const summary = useMemo(() => aggregateAiUsage(filteredRecords), [filteredRecords]);

  const handleExportCsv = () => {
    const csv = exportAiUsageCsv(filteredRecords);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `voxtrim-ai-usage-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.(`已导出 ${filteredRecords.length} 条 AI 用量明细 (CSV)`);
  };

  const handleClearAll = async () => {
    await clearAiUsageRecords();
    setRecords([]);
    setConfirmClear(false);
    onNotify?.('已清空本地 AI 用量日志');
  };

  const maxTrendValue = Math.max(
    1,
    ...summary.dailyTrend.map((d) =>
      trendMetric === 'tokens'
        ? d.totalTokens
        : trendMetric === 'calls'
          ? d.calls
          : d.estimatedCostCny
    )
  );

  const successRate =
    summary.totalCalls > 0
      ? ((summary.successCalls / summary.totalCalls) * 100).toFixed(1)
      : '100.0';

  return (
    <div className="flex-1 h-full min-h-0 bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden">
      {/* 顶部页头 */}
      <div className="shrink-0 px-6 py-4 border-b border-zinc-800/90 bg-zinc-900/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToStudio}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回工作台</span>
          </button>
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-amber-400" />
            <h1 className="text-base font-bold text-zinc-100">AI 用量中心</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshRecords()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredRecords.length === 0}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 CSV</span>
          </button>
          {confirmClear ? (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40">
              <span className="text-[11px] text-rose-200">确认清空全部日志？</span>
              <button
                type="button"
                onClick={() => void handleClearAll()}
                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-[11px] text-white font-medium cursor-pointer"
              >
                确认
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-2 py-0.5 rounded bg-zinc-800 text-[11px] text-zinc-300 cursor-pointer"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              disabled={records.length === 0}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-rose-950/60 border border-zinc-700 hover:border-rose-500/40 text-xs text-zinc-300 hover:text-rose-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清空记录</span>
            </button>
          )}
        </div>
      </div>

      {/* 主体滚动区 */}
      <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-6">
        {/* 筛选条 */}
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl px-4 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'today', label: '今天' },
                  { id: '7d', label: '近 7 天' },
                  { id: '30d', label: '近 30 天' },
                  { id: 'all', label: '全部' },
                  { id: 'custom', label: '自定义' },
                ] as { id: AiUsageTimeRange; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFilter((prev) => ({ ...prev, timeRange: opt.id }))}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                    filter.timeRange === opt.id
                      ? 'bg-amber-600 text-white'
                      : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={filter.projectName || 'all'}
                onChange={(e) => setFilter((prev) => ({ ...prev, projectName: e.target.value }))}
                className="max-w-[200px] px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 focus:outline-none"
              >
                <option value="all">全部项目</option>
                {availableProjects.map((proj) => (
                  <option key={proj} value={proj}>
                    {proj}
                  </option>
                ))}
              </select>

              <select
                value={filter.provider}
                onChange={(e) => setFilter((prev) => ({ ...prev, provider: e.target.value }))}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 focus:outline-none"
              >
                <option value="all">全部平台</option>
                {availableProviders.map((p) => (
                  <option key={p} value={p}>
                    {getProviderLabel(p)}
                  </option>
                ))}
              </select>

              <select
                value={filter.feature}
                onChange={(e) => setFilter((prev) => ({ ...prev, feature: e.target.value }))}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 focus:outline-none"
              >
                <option value="all">全部功能</option>
                {availableFeatures.map((f) => (
                  <option key={f} value={f}>
                    {getFeatureLabel(f)}
                  </option>
                ))}
              </select>

              <select
                value={filter.status}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    status: e.target.value as AiUsageFilter['status'],
                  }))
                }
                className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 focus:outline-none"
              >
                <option value="all">全部状态</option>
                <option value="success">仅成功</option>
                <option value="error">仅失败</option>
              </select>
            </div>
          </div>

          {filter.timeRange === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-800/70 text-xs">
              <span className="text-zinc-400">选择日期范围：</span>
              <input
                type="date"
                value={filter.startDate || ''}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setFilter((prev) => ({
                    ...prev,
                    startDate: nextStart,
                    endDate:
                      prev.endDate && nextStart && nextStart > prev.endDate
                        ? nextStart
                        : prev.endDate,
                  }));
                }}
                className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 font-mono text-xs focus:outline-none focus:border-amber-500"
              />
              <span className="text-zinc-500">至</span>
              <input
                type="date"
                value={filter.endDate || ''}
                onChange={(e) => setFilter((prev) => ({ ...prev, endDate: e.target.value }))}
                className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 font-mono text-xs focus:outline-none focus:border-amber-500"
              />
              <button
                type="button"
                onClick={() => {
                  const today = formatAiUsageDateKey(Date.now());
                  setFilter((prev) => ({ ...prev, startDate: today, endDate: today }));
                }}
                className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
              >
                仅看今天
              </button>
            </div>
          )}
        </div>

        {/* 4 张 KPI 卡片 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>总调用次数</span>
              <Activity className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-2xl font-bold font-mono text-zinc-100">
              {formatNumber(summary.totalCalls)}
            </div>
            <div className="text-[11px] text-zinc-500">
              成功率 {successRate}% · 失败 {summary.errorCalls} 次
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>LLM Token 总消耗</span>
              <Cpu className="w-4 h-4 text-cyan-400" />
            </div>
            <div className="text-2xl font-bold font-mono text-zinc-100">
              {formatNumber(summary.totalTokens)}
            </div>
            <div className="text-[11px] text-zinc-500">
              输入 {formatNumber(summary.totalPromptTokens)} · 输出 {formatNumber(summary.totalCompletionTokens)}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>ASR 转写总时长</span>
              <Clock className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-bold font-mono text-zinc-100">
              {formatDurationSec(summary.totalAudioDurationSec)}
            </div>
            <div className="text-[11px] text-zinc-500">
              累计处理音频 {summary.totalAudioDurationSec.toFixed(1)} 秒
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>预估总成本 (CNY)</span>
              <Coins className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-bold font-mono text-amber-300">
              ¥{summary.estimatedCostCny.toFixed(4)}
            </div>
            <div className="text-[11px] text-zinc-500">
              按公开参考单价估算，实际以平台账单为准
            </div>
          </div>
        </div>

        {/* 趋势与分布双栏 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 按日趋势 */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-200">按日趋势</h3>
              <div className="flex items-center gap-1 text-[11px]">
                {(
                  [
                    { id: 'tokens', label: 'Tokens' },
                    { id: 'calls', label: '调用数' },
                    { id: 'cost', label: '费用' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setTrendMetric(m.id)}
                    className={`px-2 py-0.5 rounded cursor-pointer ${
                      trendMetric === m.id
                        ? 'bg-amber-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {summary.dailyTrend.length === 0 ? (
              <div className="h-40 flex items-center justify-center text-xs text-zinc-500">
                当前筛选范围内暂无调用记录
              </div>
            ) : (
              <div className="h-44 flex items-end gap-2 pt-4">
                {summary.dailyTrend.slice(-14).map((pt) => {
                  const val =
                    trendMetric === 'tokens'
                      ? pt.totalTokens
                      : trendMetric === 'calls'
                        ? pt.calls
                        : pt.estimatedCostCny;
                  const pct = Math.max(4, Math.round((val / maxTrendValue) * 100));
                  const labelVal =
                    trendMetric === 'cost' ? `¥${val.toFixed(3)}` : formatNumber(val);
                  const isSelectedDay =
                    filter.timeRange === 'custom' &&
                    filter.startDate === pt.dateKey &&
                    filter.endDate === pt.dateKey;
                  return (
                    <div
                      key={pt.dateKey}
                      onClick={() =>
                        setFilter((prev) =>
                          prev.timeRange === 'custom' &&
                          prev.startDate === pt.dateKey &&
                          prev.endDate === pt.dateKey
                            ? { ...prev, timeRange: '7d' }
                            : {
                                ...prev,
                                timeRange: 'custom',
                                startDate: pt.dateKey,
                                endDate: pt.dateKey,
                              }
                        )
                      }
                      className="flex-1 min-w-[20px] flex flex-col items-center gap-1.5 group cursor-pointer"
                      title={`${pt.dateKey}: ${labelVal}（点击筛选/取消该日）`}
                    >
                      <span className="text-[10px] font-mono text-zinc-400 opacity-0 group-hover:opacity-100 transition">
                        {labelVal}
                      </span>
                      <div className="w-full h-28 flex items-end">
                        <div
                          style={{ height: `${pct}%` }}
                          className={`w-full rounded-t transition-all ${
                            isSelectedDay
                              ? 'bg-cyan-400 ring-2 ring-cyan-300/60'
                              : 'bg-amber-500/75 group-hover:bg-amber-400'
                          }`}
                        />
                      </div>
                      <span
                        className={`text-[10px] font-mono truncate max-w-full ${
                          isSelectedDay ? 'text-cyan-300 font-semibold' : 'text-zinc-500'
                        }`}
                      >
                        {pt.dateKey.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 平台与功能分布 */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-4">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-zinc-200">按平台分布</h3>
              {summary.byProvider.length === 0 ? (
                <div className="text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-2">
                  {summary.byProvider.map((item) => {
                    const ratio =
                      summary.totalCalls > 0
                        ? Math.round((item.calls / summary.totalCalls) * 100)
                        : 0;
                    return (
                      <div key={item.key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-200 font-medium">{item.label}</span>
                          <span className="font-mono text-zinc-400">
                            {item.calls} 次 · {formatNumber(item.totalTokens)} tok · ¥{item.estimatedCostCny.toFixed(4)}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            style={{ width: `${Math.max(3, ratio)}%` }}
                            className="h-full bg-cyan-500 rounded-full"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-zinc-800/80">
              <h3 className="text-xs font-semibold text-zinc-200">按功能分布</h3>
              {summary.byFeature.length === 0 ? (
                <div className="text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-2">
                  {summary.byFeature.slice(0, 6).map((item) => {
                    const ratio =
                      summary.totalCalls > 0
                        ? Math.round((item.calls / summary.totalCalls) * 100)
                        : 0;
                    return (
                      <div key={item.key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-200 font-medium">{item.label}</span>
                          <span className="font-mono text-zinc-400">
                            {item.calls} 次 ·{' '}
                            {item.audioDurationSec > 0 && item.totalTokens === 0
                              ? formatDurationSec(item.audioDurationSec)
                              : `${formatNumber(item.totalTokens)} tok`}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            style={{ width: `${Math.max(3, ratio)}%` }}
                            className="h-full bg-emerald-500 rounded-full"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="space-y-2 pt-2 border-t border-zinc-800/80">
              <h3 className="text-xs font-semibold text-zinc-200">按项目分布</h3>
              {summary.byProject.length === 0 ? (
                <div className="text-xs text-zinc-500">暂无数据</div>
              ) : (
                <div className="space-y-2">
                  {summary.byProject.slice(0, 6).map((item) => {
                    const ratio =
                      summary.totalCalls > 0
                        ? Math.round((item.calls / summary.totalCalls) * 100)
                        : 0;
                    const isSelectedProj = filter.projectName === item.key;
                    return (
                      <div
                        key={item.key}
                        onClick={() =>
                          setFilter((prev) => ({
                            ...prev,
                            projectName: prev.projectName === item.key ? 'all' : item.key,
                          }))
                        }
                        title="点击按此项目筛选 / 取消筛选"
                        className={`space-y-1 rounded-md px-1.5 py-1 -mx-1.5 cursor-pointer transition ${
                          isSelectedProj ? 'bg-cyan-500/15 ring-1 ring-cyan-500/40' : 'hover:bg-zinc-800/40'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] gap-2">
                          <span className="text-zinc-200 font-medium truncate">{item.label}</span>
                          <span className="font-mono text-zinc-400 shrink-0">
                            {item.calls} 次 ·{' '}
                            {item.audioDurationSec > 0 && item.totalTokens === 0
                              ? formatDurationSec(item.audioDurationSec)
                              : `${formatNumber(item.totalTokens)} tok`}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            style={{ width: `${Math.max(3, ratio)}%` }}
                            className="h-full bg-amber-500 rounded-full"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 最近调用明细表 */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-zinc-200">
              最近调用明细（共 {filteredRecords.length} 条）
            </h3>
          </div>
          {filteredRecords.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">
              暂无符合条件的 AI 调用记录，使用语音转写、文稿分析、Shownotes 或实时录制功能后将自动记录在此。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-[11px] text-zinc-400 bg-zinc-950/40">
                    <th className="py-2.5 px-3 font-medium">时间</th>
                    <th className="py-2.5 px-3 font-medium">项目</th>
                    <th className="py-2.5 px-3 font-medium">功能</th>
                    <th className="py-2.5 px-3 font-medium">平台 / 模型</th>
                    <th className="py-2.5 px-3 font-medium">用量</th>
                    <th className="py-2.5 px-3 font-medium">耗时</th>
                    <th className="py-2.5 px-3 font-medium">预估费用</th>
                    <th className="py-2.5 px-3 font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {filteredRecords.slice(0, visibleRows).map((rec) => {
                    const cost = estimateRecordCostCny(rec);
                    const projLabel = resolveDisplayProjectName(rec.projectName);
                    return (
                      <tr key={rec.id} className="hover:bg-zinc-800/30">
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                          {formatTimestamp(rec.timestampMs)}
                        </td>
                        <td className="py-2 px-3 text-zinc-300 whitespace-nowrap max-w-[160px] truncate" title={projLabel}>
                          {projLabel}
                        </td>
                        <td className="py-2 px-3 text-zinc-200 whitespace-nowrap">
                          {getFeatureLabel(rec.feature)}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span className="text-zinc-200">{getProviderLabel(rec.provider)}</span>
                          {rec.model && (
                            <span className="ml-1.5 text-[10px] font-mono text-zinc-500">
                              {rec.model}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                          {rec.category === 'asr' ? (
                            <span>{formatDurationSec(rec.audioDurationSec)}</span>
                          ) : (
                            <span>
                              {formatNumber(rec.totalTokens)} tok
                              <span className="ml-1 text-zinc-500">
                                ({rec.promptTokens}/{rec.completionTokens})
                              </span>
                              {rec.estimated && (
                                <span className="ml-1 text-[10px] text-amber-400/80" title="接口未返回 usage，按字符估算">
                                  估
                                </span>
                              )}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                          {rec.latencyMs} ms
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-amber-300 whitespace-nowrap">
                          ¥{cost.toFixed(4)}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {rec.status === 'error' ? (
                            <span
                              title={rec.errorMessage || '调用失败'}
                              className="inline-flex px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-[10px] text-rose-300"
                            >
                              失败
                            </span>
                          ) : (
                            <span className="inline-flex px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                              成功
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {filteredRecords.length > visibleRows && (
            <div className="p-3 border-t border-zinc-800 text-center">
              <button
                type="button"
                onClick={() => setVisibleRows((prev) => prev + 50)}
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300 cursor-pointer"
              >
                加载更多（还有 {filteredRecords.length - visibleRows} 条）
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
