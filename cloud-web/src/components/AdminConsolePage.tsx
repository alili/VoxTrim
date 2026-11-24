import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Coins,
  Cpu,
  DollarSign,
  Lock,
  LogOut,
  RefreshCw,
  Settings,
  ShieldCheck,
  Timer,
  X,
} from 'lucide-react';
import {
  adminLogin,
  fetchAdminMe,
  fetchAdminPricing,
  fetchAdminStats,
  getStoredAdminToken,
  setStoredAdminToken,
  updateAdminPricing,
} from '../api/client';
import { AdminStatsResponse, AiPricingRule } from '../types/cloud';

interface AdminConsolePageProps {
  onNavigateHome: () => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  volcengine_doubao: '火山引擎豆包',
  local_sensevoice: '本地 SenseVoice',
};

const FEATURE_LABELS: Record<string, string> = {
  asr_transcribe: '语音转写 ASR',
  speaker_separation: '说话人分离',
  live_correction: '录制流式纠错',
  transcript_analysis: '节目摘要分析',
  shownotes_generate: 'Shownotes 生成',
  live_speaker_analysis: '直播说话人分析',
};

export const AdminConsolePage: React.FC<AdminConsolePageProps> = ({ onNavigateHome }) => {
  const [token, setToken] = useState<string | null>(() => getStoredAdminToken());
  const [adminUser, setAdminUser] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [range, setRange] = useState('30d');
  const [providerFilter, setProviderFilter] = useState('all');
  const [featureFilter, setFeatureFilter] = useState('all');
  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);

  // 单价配置弹窗
  const [showPricingModal, setShowPricingModal] = useState(false);
  const [pricingRules, setPricingRules] = useState<AiPricingRule[]>([]);
  const [usdToCnyRate, setUsdToCnyRate] = useState(7.25);
  const [savingPricing, setSavingPricing] = useState(false);

  useEffect(() => {
    const verify = async () => {
      if (!token) {
        setCheckingAuth(false);
        return;
      }
      try {
        const me = await fetchAdminMe(token);
        setAdminUser(me.username);
      } catch {
        setStoredAdminToken(null);
        setToken(null);
        setAdminUser(null);
      } finally {
        setCheckingAuth(false);
      }
    };
    void verify();
  }, [token]);

  const loadStats = async () => {
    if (!token) return;
    setLoadingStats(true);
    try {
      const data = await fetchAdminStats(token, {
        range,
        provider: providerFilter,
        feature: featureFilter,
      });
      setStats(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    if (adminUser && token) {
      void loadStats();
    }
  }, [adminUser, token, range, providerFilter, featureFilter]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const res = await adminLogin(username.trim(), password);
      setToken(res.token);
      setAdminUser(res.username);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = () => {
    setStoredAdminToken(null);
    setToken(null);
    setAdminUser(null);
    setStats(null);
  };

  const openPricingModal = async () => {
    if (!token) return;
    try {
      const res = await fetchAdminPricing(token);
      setPricingRules(res.rules);
      setUsdToCnyRate(res.usdToCnyRate);
      setShowPricingModal(true);
    } catch (err) {
      alert(err instanceof Error ? err.message : '读取单价配置失败');
    }
  };

  const handleSavePricing = async () => {
    if (!token) return;
    setSavingPricing(true);
    try {
      await updateAdminPricing(token, { rules: pricingRules, usdToCnyRate });
      setShowPricingModal(false);
      void loadStats();
    } catch (err) {
      alert(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingPricing(false);
    }
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <RefreshCw className="w-6 h-6 animate-spin text-indigo-600" />
      </div>
    );
  }

  if (!adminUser || !token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
        <div className="max-w-sm w-full bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <button
            onClick={onNavigateHome}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 mb-4"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> 返回首页
          </button>

          <div className="flex items-center gap-2.5 mb-5">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">管理员控制台登录</h1>
              <p className="text-xs text-slate-500">查看 AI 请求调用量与成本统计</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">管理员账号</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">管理员密码</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入密码"
                required
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl outline-none focus:border-indigo-500"
              />
            </div>

            {loginError && (
              <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
            >
              {loggingIn ? '验证中...' : '登录控制台'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const maxDailyCost = Math.max(
    0.0001,
    ...(stats?.dailyTrend.map((d) => d.costCny) || [0.0001])
  );
  const totalProviderCost = Math.max(
    0.0001,
    ...(stats?.byProvider.map((p) => p.costCny) || [0.0001])
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* 顶部导航 */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 lg:px-8 py-3">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateHome}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-indigo-600" />
              <h1 className="text-base font-bold text-slate-900">TapWave AI 成本统计控制台</h1>
            </div>
            <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
              管理员: {adminUser}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={range}
              onChange={(e) => setRange(e.target.value)}
              className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
            >
              <option value="1d">最近 24 小时</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
              <option value="all">全部历史</option>
            </select>

            <select
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
            >
              <option value="all">全部服务商</option>
              {Object.entries(PROVIDER_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>

            <select
              value={featureFilter}
              onChange={(e) => setFeatureFilter(e.target.value)}
              className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
            >
              <option value="all">全部功能模块</option>
              {Object.entries(FEATURE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>

            <button
              onClick={() => void openPricingModal()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Settings className="w-3.5 h-3.5" />
              单价配置
            </button>

            <button
              onClick={() => void loadStats()}
              disabled={loadingStats}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
              刷新
            </button>

            <button
              onClick={handleLogout}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-500 hover:bg-slate-100 hover:text-rose-600"
            >
              <LogOut className="w-3.5 h-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 lg:p-8 space-y-6">
        {/* KPI 卡片 */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span>累计估算成本</span>
              <Coins className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-bold text-slate-900">
              ¥{(stats?.summary.totalCostCny ?? 0).toFixed(4)}
            </div>
            <div className="text-xs text-slate-400 mt-1 flex items-center gap-1">
              <DollarSign className="w-3 h-3" />
              约 ${(stats?.summary.totalCostUsd ?? 0).toFixed(4)} USD
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span>AI 请求总数</span>
              <Activity className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-2xl font-bold text-slate-900">
              {stats?.summary.totalRequests ?? 0}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              成功率 {stats?.summary.successRate ?? 100}%（失败 {stats?.summary.errorRequests ?? 0} 次）
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span>累计 Token 消耗</span>
              <Cpu className="w-4 h-4 text-emerald-500" />
            </div>
            <div className="text-2xl font-bold text-slate-900">
              {(
                ((stats?.summary.totalInputTokens ?? 0) + (stats?.summary.totalOutputTokens ?? 0)) /
                1000
              ).toFixed(1)}
              k
            </div>
            <div className="text-xs text-slate-400 mt-1">
              输入 {(stats?.summary.totalInputTokens ?? 0).toLocaleString()} / 输出{' '}
              {(stats?.summary.totalOutputTokens ?? 0).toLocaleString()}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
              <span>转写音频与平均耗时</span>
              <Timer className="w-4 h-4 text-sky-500" />
            </div>
            <div className="text-2xl font-bold text-slate-900">
              {((stats?.summary.totalAudioSec ?? 0) / 60).toFixed(1)} 分钟
            </div>
            <div className="text-xs text-slate-400 mt-1">
              平均响应 {stats?.summary.avgLatencyMs ?? 0} ms
            </div>
          </div>
        </section>

        {/* 图表与分布 */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* 每日成本趋势 */}
          <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-slate-900 mb-4">每日 AI 成本趋势 (CNY)</h2>
            {!stats || stats.dailyTrend.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                暂无请求数据
              </div>
            ) : (
              <div className="h-44 flex items-end gap-2 pt-4">
                {stats.dailyTrend.map((d) => {
                  const pct = Math.max(6, Math.round((d.costCny / maxDailyCost) * 100));
                  return (
                    <div
                      key={d.date}
                      className="flex-1 flex flex-col items-center gap-1.5 group min-w-[20px]"
                      title={`${d.date}: ¥${d.costCny.toFixed(4)} (${d.requests} 次请求)`}
                    >
                      <span className="text-[10px] text-slate-500 opacity-0 group-hover:opacity-100 transition">
                        ¥{d.costCny.toFixed(3)}
                      </span>
                      <div className="w-full bg-slate-100 rounded-t-md h-32 flex items-end overflow-hidden">
                        <div
                          className="w-full bg-indigo-500 group-hover:bg-indigo-600 rounded-t-md transition-all"
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-400 truncate max-w-full">
                        {d.date.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 按服务商与按功能成本分布 */}
          <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-slate-900 mb-4">按服务商统计</h2>
            <div className="space-y-3">
              {(!stats || stats.byProvider.length === 0) && (
                <p className="text-xs text-slate-400">暂无数据</p>
              )}
              {stats?.byProvider.map((item) => (
                <div key={item.provider}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700">
                      {PROVIDER_LABELS[item.provider] || item.provider}
                    </span>
                    <span className="text-slate-500 font-mono">
                      ¥{item.costCny.toFixed(4)} · {item.requests}次
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 rounded-full"
                      style={{
                        width: `${Math.max(4, Math.round((item.costCny / totalProviderCost) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-slate-900 mb-4">按功能模块统计</h2>
            <div className="space-y-2.5">
              {(!stats || stats.byFeature.length === 0) && (
                <p className="text-xs text-slate-400">暂无数据</p>
              )}
              {stats?.byFeature.map((item) => (
                <div
                  key={item.feature}
                  className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-0"
                >
                  <span className="text-slate-700 font-medium">
                    {FEATURE_LABELS[item.feature] || item.feature}
                  </span>
                  <span className="font-mono text-slate-600">
                    ¥{item.costCny.toFixed(4)} ({item.requests})
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 请求明细表格 */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">最近 AI 请求明细</h2>
            <span className="text-xs text-slate-400">最多显示最近 100 条</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <th className="py-2.5 px-4 font-medium">时间</th>
                  <th className="py-2.5 px-4 font-medium">项目</th>
                  <th className="py-2.5 px-4 font-medium">功能</th>
                  <th className="py-2.5 px-4 font-medium">服务商 / 模型</th>
                  <th className="py-2.5 px-4 font-medium">用量 (Token / 音频)</th>
                  <th className="py-2.5 px-4 font-medium">耗时</th>
                  <th className="py-2.5 px-4 font-medium">估算成本</th>
                  <th className="py-2.5 px-4 font-medium">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(!stats || stats.recentLogs.length === 0) && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      暂无 AI 请求上报记录
                    </td>
                  </tr>
                )}
                {stats?.recentLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 text-slate-500 font-mono whitespace-nowrap">
                      {log.createdAt.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-800 font-medium max-w-[160px] truncate">
                      {log.projectName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {FEATURE_LABELS[log.feature] || log.feature}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="font-medium text-slate-800">
                        {PROVIDER_LABELS[log.provider] || log.provider}
                      </span>
                      <span className="text-slate-400 ml-1">({log.model})</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {log.audioDurationSec > 0
                        ? `${log.audioDurationSec.toFixed(1)}s 音频`
                        : `${log.inputTokens}↑ / ${log.outputTokens}↓`}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{log.latencyMs}ms</td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                      ¥{log.estimatedCostCny.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-4">
                      {log.status === 'success' ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
                          成功
                        </span>
                      ) : (
                        <span
                          className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-medium"
                          title={log.errorMessage}
                        >
                          失败
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* 单价配置弹窗 */}
      {showPricingModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col shadow-xl border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">AI 模型单价与汇率配置</h3>
              <button
                onClick={() => setShowPricingModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="flex items-center gap-3 bg-slate-50 p-3 rounded-xl">
                <span className="font-medium text-slate-700">USD 兑换 CNY 汇率：</span>
                <input
                  type="number"
                  step="0.01"
                  value={usdToCnyRate}
                  onChange={(e) => setUsdToCnyRate(Number(e.target.value) || 7.25)}
                  className="w-24 px-2.5 py-1 border border-slate-200 rounded-lg bg-white"
                />
              </div>

              <div className="space-y-2.5">
                {pricingRules.map((rule, idx) => (
                  <div
                    key={rule.id}
                    className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center p-3 rounded-xl border border-slate-200"
                  >
                    <div className="sm:col-span-2">
                      <div className="font-semibold text-slate-800">{rule.displayName}</div>
                      <div className="text-slate-400 font-mono">{rule.id}</div>
                    </div>

                    {rule.unitType === 'audio_minute' ? (
                      <div className="sm:col-span-3 flex items-center gap-2">
                        <span className="text-slate-500">音频 $/分钟:</span>
                        <input
                          type="number"
                          step="0.0001"
                          value={rule.audioPriceUsdPerMin}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setPricingRules((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, audioPriceUsdPerMin: val } : r))
                            );
                          }}
                          className="w-28 px-2 py-1 border border-slate-200 rounded-lg"
                        />
                      </div>
                    ) : (
                      <>
                        <div>
                          <span className="text-slate-400 block">输入 $/1M</span>
                          <input
                            type="number"
                            step="0.01"
                            value={rule.inputPriceUsdPer1m}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              setPricingRules((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, inputPriceUsdPer1m: val } : r))
                              );
                            }}
                            className="w-full px-2 py-1 border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <span className="text-slate-400 block">输出 $/1M</span>
                          <input
                            type="number"
                            step="0.01"
                            value={rule.outputPriceUsdPer1m}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              setPricingRules((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, outputPriceUsdPer1m: val } : r))
                              );
                            }}
                            className="w-full px-2 py-1 border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div className="text-slate-400 text-right">按 Token 计费</div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button
                onClick={() => setShowPricingModal(false)}
                className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
              >
                取消
              </button>
              <button
                onClick={() => void handleSavePricing()}
                disabled={savingPricing}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingPricing ? '保存中...' : '保存配置'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
