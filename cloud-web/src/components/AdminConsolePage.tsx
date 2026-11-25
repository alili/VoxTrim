import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Coins,
  Cpu,
  DollarSign,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Timer,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  adjustAdminUserPoints,
  AdminAiKeyItem,
  adminLogin,
  fetchAdminAiKeys,
  fetchAdminBillingRules,
  fetchAdminMe,
  fetchAdminPointTransactions,
  fetchAdminPricing,
  fetchAdminStats,
  fetchAdminUsersPoints,
  getStoredAdminToken,
  setStoredAdminToken,
  testAdminAiKey,
  updateAdminAiKeys,
  updateAdminBillingRules,
  updateAdminPricing,
  updateAdminUserSubscription,
} from '../api/client';
import {
  AdminPointTransactionItem,
  AdminStatsResponse,
  AdminUserPointsItem,
  AdminUsersPointsResponse,
  AiFeatureBillingRule,
  AiPricingRule,
  SubscriptionTier,
} from '../types/cloud';

interface AdminConsolePageProps {
  onNavigateHome: () => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  volcengine_doubao: '火山引擎豆包',
  xfyun: '科大讯飞（听写 + 声纹）',
  local_sensevoice: '本地 SenseVoice',
};

const FEATURE_LABELS: Record<string, string> = {
  episode_plan_generate: 'AI 选题与访谈策划',
  asr_transcribe: '语音转写 ASR',
  speaker_separation: '说话人分离',
  live_asr: '实时录制转写',
  live_correction: '录制流式纠错',
  live_insight: '实时 AI 洞察',
  live_summary: '实时全场总结',
  live_minutes: '录制纪要分析',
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

  const [activeTab, setActiveTab] = useState<'stats' | 'points'>('stats');

  const [range, setRange] = useState('30d');
  const [providerFilter, setProviderFilter] = useState('all');
  const [featureFilter, setFeatureFilter] = useState('all');
  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);

  // 用户积分与充值视图状态
  const [pointsData, setPointsData] = useState<AdminUsersPointsResponse | null>(null);
  const [pointTransactions, setPointTransactions] = useState<AdminPointTransactionItem[]>([]);
  const [loadingPoints, setLoadingPoints] = useState(false);
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [txUserFilter, setTxUserFilter] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState('all');
  const [adjustTarget, setAdjustTarget] = useState<AdminUserPointsItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('100');
  const [adjustDesc, setAdjustDesc] = useState('');
  const [adjusting, setAdjusting] = useState(false);

  // 单价配置弹窗
  const [showPricingModal, setShowPricingModal] = useState(false);
  const [pricingRules, setPricingRules] = useState<AiPricingRule[]>([]);
  const [usdToCnyRate, setUsdToCnyRate] = useState(7.25);
  const [savingPricing, setSavingPricing] = useState(false);

  // 计费毛利与 Feature 规则配置弹窗
  const [showBillingModal, setShowBillingModal] = useState(false);
  const [marginMultiplier, setMarginMultiplier] = useState(2.5);
  const [featureBillingRules, setFeatureBillingRules] = useState<AiFeatureBillingRule[]>([]);
  const [savingBilling, setSavingBilling] = useState(false);

  // AI Key 管理弹窗
  const [showKeysModal, setShowKeysModal] = useState(false);
  const [aiKeys, setAiKeys] = useState<
    Array<AdminAiKeyItem & { draftKey: string; clearKey?: boolean; testResult?: string }>
  >([]);
  const [savingKeys, setSavingKeys] = useState(false);
  const [testingProvider, setTestingProvider] = useState<string | null>(null);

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

  const loadPointsData = async () => {
    if (!token) return;
    setLoadingPoints(true);
    try {
      const [usersRes, txRes] = await Promise.all([
        fetchAdminUsersPoints(token, { range, q: userSearchQuery }),
        fetchAdminPointTransactions(token, { userId: txUserFilter, type: txTypeFilter }),
      ]);
      setPointsData(usersRes);
      setPointTransactions(txRes.transactions);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingPoints(false);
    }
  };

  useEffect(() => {
    if (adminUser && token) {
      void loadStats();
    }
  }, [adminUser, token, range, providerFilter, featureFilter]);

  useEffect(() => {
    if (adminUser && token && activeTab === 'points') {
      void loadPointsData();
    }
  }, [adminUser, token, activeTab, range, userSearchQuery, txUserFilter, txTypeFilter]);

  const handleAdjustPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !adjustTarget) return;
    const delta = Math.round(Number(adjustDelta));
    if (!Number.isFinite(delta) || delta === 0) {
      alert('请输入非零整数积分值（正数为增加，负数为扣减）');
      return;
    }
    setAdjusting(true);
    try {
      await adjustAdminUserPoints(token, {
        userId: adjustTarget.id,
        pointsDelta: delta,
        description: adjustDesc.trim() || undefined,
      });
      setAdjustTarget(null);
      setAdjustDesc('');
      await loadPointsData();
    } catch (err) {
      alert(err instanceof Error ? err.message : '调整积分失败');
    } finally {
      setAdjusting(false);
    }
  };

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

  const openBillingModal = async () => {
    if (!token) return;
    try {
      const res = await fetchAdminBillingRules(token);
      setMarginMultiplier(res.marginMultiplier);
      setFeatureBillingRules(res.featureRules);
      setShowBillingModal(true);
    } catch (err) {
      alert(err instanceof Error ? err.message : '读取计费规则失败');
    }
  };

  const handleSaveBilling = async () => {
    if (!token) return;
    setSavingBilling(true);
    try {
      await updateAdminBillingRules(token, {
        marginMultiplier,
        featureRules: featureBillingRules,
      });
      setShowBillingModal(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : '保存计费规则失败');
    } finally {
      setSavingBilling(false);
    }
  };

  const handleSetUserTier = async (userId: string, tier: SubscriptionTier) => {
    if (!token) return;
    try {
      await updateAdminUserSubscription(token, { userId, tier, durationDays: 30 });
      await loadPointsData();
    } catch (err) {
      alert(err instanceof Error ? err.message : '调整订阅等级失败');
    }
  };

  const openKeysModal = async () => {
    if (!token) return;
    try {
      const res = await fetchAdminAiKeys(token);
      setAiKeys(res.items.map((item) => ({ ...item, draftKey: '', clearKey: false })));
      setShowKeysModal(true);
    } catch (err) {
      alert(err instanceof Error ? err.message : '读取 AI Key 配置失败');
    }
  };

  const handleSaveKeys = async () => {
    if (!token) return;
    setSavingKeys(true);
    try {
      await updateAdminAiKeys(
        token,
        aiKeys.map((k) => ({
          provider: k.provider,
          displayName: k.displayName,
          apiKey: k.draftKey.trim() || undefined,
          clearKey: k.clearKey,
          baseUrl: k.baseUrl,
          defaultModel: k.defaultModel,
          enabled: k.enabled,
        }))
      );
      setShowKeysModal(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : '保存 AI Key 失败');
    } finally {
      setSavingKeys(false);
    }
  };

  const handleTestKey = async (provider: string, draftKey: string) => {
    if (!token) return;
    setTestingProvider(provider);
    try {
      const res = await testAdminAiKey(token, {
        provider,
        apiKey: draftKey.trim() || undefined,
      });
      setAiKeys((prev) =>
        prev.map((k) => (k.provider === provider ? { ...k, testResult: `✓ ${res.message}` } : k))
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测试失败';
      setAiKeys((prev) =>
        prev.map((k) => (k.provider === provider ? { ...k, testResult: `✕ ${msg}` } : k))
      );
    } finally {
      setTestingProvider(null);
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
              <h1 className="text-base font-bold text-slate-900">声裁管理控制台</h1>
            </div>
            <div className="flex items-center bg-slate-100 p-0.5 rounded-xl text-xs">
              <button
                onClick={() => setActiveTab('stats')}
                className={`px-3 py-1.5 rounded-lg font-medium transition ${
                  activeTab === 'stats'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                AI 成本统计
              </button>
              <button
                onClick={() => setActiveTab('points')}
                className={`px-3 py-1.5 rounded-lg font-medium transition ${
                  activeTab === 'points'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                用户积分与充值
              </button>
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
              onClick={() => void openKeysModal()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <KeyRound className="w-3.5 h-3.5" />
              AI Key 管理
            </button>

            <button
              onClick={() => void openPricingModal()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Settings className="w-3.5 h-3.5" />
              单价配置
            </button>

            <button
              onClick={() => void openBillingModal()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100"
            >
              <Coins className="w-3.5 h-3.5" />
              计费毛利规则
            </button>

            <button
              onClick={() => void (activeTab === 'stats' ? loadStats() : loadPointsData())}
              disabled={activeTab === 'stats' ? loadingStats : loadingPoints}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  (activeTab === 'stats' ? loadingStats : loadingPoints) ? 'animate-spin' : ''
                }`}
              />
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
        {activeTab === 'points' ? (
          <>
            {/* 用户积分 KPI 卡片 */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                  <span>注册用户总数</span>
                  <Users className="w-4 h-4 text-indigo-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900">
                  {pointsData?.summary.totalUsers ?? 0}
                </div>
                <div className="text-xs text-slate-400 mt-1">支持邮箱注册与 GitHub 登录</div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                  <span>全站剩余积分</span>
                  <Wallet className="w-4 h-4 text-emerald-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900">
                  {(pointsData?.summary.totalBalancePoints ?? 0).toLocaleString()}
                </div>
                <div className="text-xs text-slate-400 mt-1">1 元 = 1,000 声点（1 声点 = 1 厘）</div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                  <span>累计微信充值</span>
                  <Coins className="w-4 h-4 text-amber-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900">
                  ¥{((pointsData?.summary.totalRechargedFen ?? 0) / 100).toFixed(2)}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  累计入账 {(pointsData?.summary.totalRechargedPoints ?? 0).toLocaleString()} 积分
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                  <span>累计 / 今日花销积分</span>
                  <Activity className="w-4 h-4 text-rose-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900">
                  {(pointsData?.summary.totalSpentPoints ?? 0).toLocaleString()}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  今日已花销 {(pointsData?.summary.todaySpentPoints ?? 0).toLocaleString()} 积分
                </div>
              </div>
            </section>

            {/* 每日花销与充值趋势 */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-sm font-bold text-slate-900">每日积分花销与充值趋势</h2>
                <div className="flex items-center gap-4 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-rose-500 inline-block" />
                    每日花销积分
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
                    每日充值积分
                  </span>
                </div>
              </div>

              {!pointsData || pointsData.dailyTrend.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                  暂无每日积分变动数据
                </div>
              ) : (
                (() => {
                  const maxPts = Math.max(
                    10,
                    ...pointsData.dailyTrend.map((d) => Math.max(d.spentPoints, d.rechargedPoints))
                  );
                  return (
                    <div className="h-48 flex items-end gap-2 pt-6 overflow-x-auto">
                      {pointsData.dailyTrend.map((d) => {
                        const spentPct =
                          d.spentPoints > 0 ? Math.max(6, Math.round((d.spentPoints / maxPts) * 100)) : 0;
                        const rechargePct =
                          d.rechargedPoints > 0
                            ? Math.max(6, Math.round((d.rechargedPoints / maxPts) * 100))
                            : 0;
                        return (
                          <div
                            key={d.date}
                            className="flex-1 min-w-[36px] flex flex-col items-center gap-1.5 group"
                            title={`${d.date} | 花销 ${d.spentPoints} 积分 (${d.spendCount} 次) | 充值 ${d.rechargedPoints} 积分 (¥${(d.rechargedFen / 100).toFixed(2)})`}
                          >
                            <span className="text-[10px] text-slate-500 opacity-0 group-hover:opacity-100 transition whitespace-nowrap">
                              -{d.spentPoints} / +{d.rechargedPoints}
                            </span>
                            <div className="w-full h-32 flex items-end justify-center gap-1 bg-slate-50 rounded-t-md px-1">
                              <div
                                className="w-2.5 bg-rose-500 rounded-t-sm transition-all"
                                style={{ height: `${spentPct}%` }}
                              />
                              <div
                                className="w-2.5 bg-emerald-500 rounded-t-sm transition-all"
                                style={{ height: `${rechargePct}%` }}
                              />
                            </div>
                            <span className="text-[10px] text-slate-400">{d.date.slice(5)}</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()
              )}
            </section>

            {/* 用户积分列表 */}
            <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-bold text-slate-900">
                  用户积分总览 ({pointsData?.users.length ?? 0})
                </h2>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={userSearchQuery}
                    onChange={(e) => setUserSearchQuery(e.target.value)}
                    placeholder="搜索昵称 / 邮箱 / GitHub..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-slate-100 border border-transparent focus:border-indigo-400 focus:bg-white rounded-lg outline-none w-56"
                  />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <th className="py-2.5 px-4 font-medium">用户</th>
                      <th className="py-2.5 px-4 font-medium">会员等级</th>
                      <th className="py-2.5 px-4 font-medium">可用声点 (含冻结)</th>
                      <th className="py-2.5 px-4 font-medium">累计充值</th>
                      <th className="py-2.5 px-4 font-medium">累计花销</th>
                      <th className="py-2.5 px-4 font-medium">今日花销</th>
                      <th className="py-2.5 px-4 font-medium">最近登录</th>
                      <th className="py-2.5 px-4 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(!pointsData || pointsData.users.length === 0) && (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-400">
                          暂无注册用户记录
                        </td>
                      </tr>
                    )}
                    {pointsData?.users.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-800">{u.nickname}</div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {u.email || (u.githubLogin ? `@${u.githubLogin}` : u.id)}
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          <select
                            value={u.tier || 'free'}
                            onChange={(e) => void handleSetUserTier(u.id, e.target.value as SubscriptionTier)}
                            className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700"
                          >
                            <option value="free">Free</option>
                            <option value="pro">Pro</option>
                            <option value="studio">Studio</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-4 font-mono font-bold text-indigo-700">
                          {u.balancePoints.toLocaleString()}
                          {(u.frozenPoints ?? 0) > 0 && (
                            <span className="text-[10px] text-amber-600 ml-1">
                              (冻 {u.frozenPoints})
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-emerald-700">
                          {u.totalRechargedPoints.toLocaleString()} 分 (¥
                          {(u.totalRechargedFen / 100).toFixed(2)})
                        </td>
                        <td className="py-2.5 px-4 font-mono text-rose-600">
                          {u.totalSpentPoints.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">
                          {u.todaySpentPoints.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-400 whitespace-nowrap">
                          {u.lastLoginAt ? u.lastLoginAt.replace('T', ' ').slice(0, 16) : '-'}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            onClick={() => setTxUserFilter(txUserFilter === u.id ? '' : u.id)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium ${
                              txUserFilter === u.id
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {txUserFilter === u.id ? '取消筛选' : '看流水'}
                          </button>
                          <button
                            onClick={() => {
                              setAdjustTarget(u);
                              setAdjustDelta('100');
                              setAdjustDesc('');
                            }}
                            className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-[11px] font-semibold hover:bg-indigo-100"
                          >
                            调整积分
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 积分明细流水 */}
            <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900">积分变动明细流水</h2>
                  {txUserFilter && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-mono">
                      已筛选用户: {txUserFilter}
                    </span>
                  )}
                </div>
                <select
                  value={txTypeFilter}
                  onChange={(e) => setTxTypeFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white"
                >
                  <option value="all">全部类型</option>
                  <option value="recharge">微信充值</option>
                  <option value="spend">AI 消费</option>
                  <option value="bonus">注册赠送</option>
                  <option value="adjust">管理员调账</option>
                </select>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <th className="py-2.5 px-4 font-medium">时间</th>
                      <th className="py-2.5 px-4 font-medium">用户</th>
                      <th className="py-2.5 px-4 font-medium">类型</th>
                      <th className="py-2.5 px-4 font-medium">积分变动</th>
                      <th className="py-2.5 px-4 font-medium">变动后余额</th>
                      <th className="py-2.5 px-4 font-medium">实付金额</th>
                      <th className="py-2.5 px-4 font-medium">说明</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pointTransactions.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          暂无积分流水记录
                        </td>
                      </tr>
                    )}
                    {pointTransactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {tx.createdAt.replace('T', ' ').slice(0, 19)}
                        </td>
                        <td className="py-2.5 px-4">
                          <span className="font-medium text-slate-800">{tx.userNickname}</span>
                          <span className="text-[11px] text-slate-400 ml-1">
                            ({tx.userEmail || (tx.userGithubLogin ? `@${tx.userGithubLogin}` : tx.userId)})
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full font-medium ${
                              tx.txType === 'recharge'
                                ? 'bg-emerald-50 text-emerald-700'
                                : tx.txType === 'spend'
                                  ? 'bg-rose-50 text-rose-700'
                                  : tx.txType === 'bonus'
                                    ? 'bg-sky-50 text-sky-700'
                                    : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {tx.txType === 'recharge'
                              ? '微信充值'
                              : tx.txType === 'spend'
                                ? 'AI 消费'
                                : tx.txType === 'bonus'
                                  ? '注册赠送'
                                  : '管理员调账'}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-4 font-mono font-bold ${
                            tx.pointsDelta >= 0 ? 'text-emerald-600' : 'text-rose-600'
                          }`}
                        >
                          {tx.pointsDelta >= 0 ? `+${tx.pointsDelta}` : tx.pointsDelta}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">
                          {tx.balanceAfter.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">
                          {tx.amountFen > 0 ? `¥${(tx.amountFen / 100).toFixed(2)}` : '-'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 max-w-[280px] truncate">
                          {tx.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        ) : (
          <>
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
          </>
        )}
      </main>

      {/* 管理员手动调整积分弹窗 */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleAdjustPoints}
            className="bg-white rounded-2xl max-w-md w-full shadow-xl border border-slate-200 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                调整用户积分 · {adjustTarget.nickname}
              </h3>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="bg-slate-50 rounded-xl p-3 flex items-center justify-between">
                <span className="text-slate-500">当前剩余积分</span>
                <span className="font-mono font-bold text-indigo-700 text-sm">
                  {adjustTarget.balancePoints.toLocaleString()}
                </span>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  增减积分（正数增加，负数扣减）
                </label>
                <input
                  type="number"
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">调账备注</label>
                <input
                  type="text"
                  value={adjustDesc}
                  onChange={(e) => setAdjustDesc(e.target.value)}
                  placeholder="例如：活动赠送 / 测试补偿"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl outline-none focus:border-indigo-500"
                />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={adjusting}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                {adjusting ? '提交中...' : '确认调整'}
              </button>
            </div>
          </form>
        </div>
      )}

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

      {/* AI Key 管理弹窗 */}
      {showKeysModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">云端 AI Key 托管配置</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  配置后，桌面端请求将通过 Cloudflare (/api/ai/chat) 转发并实时统计成本，无需在客户端暴露明文 Key。
                </p>
              </div>
              <button
                onClick={() => setShowKeysModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 text-xs">
              {aiKeys.map((item, idx) => (
                <div
                  key={item.provider}
                  className="p-3.5 rounded-xl border border-slate-200 space-y-2.5 bg-slate-50/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900 text-sm">{item.displayName}</span>
                      <span className="ml-2 text-[11px] font-mono text-slate-400">{item.provider}</span>
                      {item.hasKey && !item.clearKey ? (
                        <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-mono">
                          已配置: {item.maskedKey}
                        </span>
                      ) : (
                        <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">
                          未配置
                        </span>
                      )}
                    </div>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setAiKeys((prev) =>
                            prev.map((k, i) => (i === idx ? { ...k, enabled: checked } : k))
                          );
                        }}
                      />
                      启用
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <span className="text-slate-500 block mb-1">API Key（留空则保持原值）</span>
                      <input
                        type="password"
                        value={item.draftKey}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAiKeys((prev) =>
                            prev.map((k, i) =>
                              i === idx ? { ...k, draftKey: val, clearKey: false } : k
                            )
                          );
                        }}
                        placeholder={item.hasKey ? '已托管，如需更换请粘贴新 Key' : '输入 API Key'}
                        className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-mono"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">默认模型</span>
                      <input
                        type="text"
                        value={item.defaultModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAiKeys((prev) =>
                            prev.map((k, i) => (i === idx ? { ...k, defaultModel: val } : k))
                          );
                        }}
                        className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={item.baseUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAiKeys((prev) =>
                          prev.map((k, i) => (i === idx ? { ...k, baseUrl: val } : k))
                        );
                      }}
                      placeholder="Base URL"
                      className="flex-1 min-w-[200px] px-2.5 py-1 border border-slate-200 rounded-lg bg-white font-mono text-[11px]"
                    />
                    <div className="flex items-center gap-2">
                      {item.hasKey && (
                        <button
                          type="button"
                          onClick={() =>
                            setAiKeys((prev) =>
                              prev.map((k, i) =>
                                i === idx ? { ...k, draftKey: '', clearKey: !k.clearKey } : k
                              )
                            )
                          }
                          className="px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 hover:text-rose-600 bg-white"
                        >
                          {item.clearKey ? '撤销清空' : '清空 Key'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={testingProvider === item.provider}
                        onClick={() => void handleTestKey(item.provider, item.draftKey)}
                        className="px-2.5 py-1 rounded-lg border border-indigo-200 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        {testingProvider === item.provider ? '测试中...' : '测试连通'}
                      </button>
                    </div>
                  </div>

                  {item.testResult && (
                    <div
                      className={`text-[11px] font-medium ${
                        item.testResult.startsWith('✓') ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {item.testResult}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button
                onClick={() => setShowKeysModal(false)}
                className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveKeys()}
                disabled={savingKeys}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingKeys ? '保存中...' : '保存 AI Key'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 计费毛利与 Feature 规则弹窗 */}
      {showBillingModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">AI 流量计费毛利与功能规则 (1,000 声点 = ¥1.00)</h3>
              <button onClick={() => setShowBillingModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="flex items-center gap-3 p-3 rounded-xl bg-amber-50 border border-amber-200">
                <span className="font-semibold text-amber-900">全局毛利系数 (K_margin)：</span>
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  value={marginMultiplier}
                  onChange={(e) => setMarginMultiplier(Number(e.target.value) || 2.5)}
                  className="w-24 px-2.5 py-1 rounded-lg border border-amber-300 bg-white font-mono"
                />
                <span className="text-amber-700">推荐 2.5（兼顾最高 25% 充值赠点与支付手续费后净毛利 ≥ 46%）</span>
              </div>

              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <th className="py-2 px-3">功能 Feature</th>
                    <th className="py-2 px-3">模式</th>
                    <th className="py-2 px-3">业务倍率</th>
                    <th className="py-2 px-3">ASR 点/分</th>
                    <th className="py-2 px-3">最低点</th>
                    <th className="py-2 px-3">单次封顶</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {featureBillingRules.map((rule, idx) => (
                    <tr key={rule.feature}>
                      <td className="py-2 px-3 font-medium text-slate-800">{rule.displayName}</td>
                      <td className="py-2 px-3 text-slate-500">{rule.billingMode}</td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          step="0.05"
                          value={rule.featureMultiplier}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 1;
                            setFeatureBillingRules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, featureMultiplier: val } : item))
                            );
                          }}
                          className="w-16 px-2 py-1 rounded border border-slate-200 font-mono"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          value={rule.asrPointsPerMin}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setFeatureBillingRules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, asrPointsPerMin: val } : item))
                            );
                          }}
                          className="w-16 px-2 py-1 rounded border border-slate-200 font-mono"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          value={rule.minPoints}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 1);
                            setFeatureBillingRules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, minPoints: val } : item))
                            );
                          }}
                          className="w-16 px-2 py-1 rounded border border-slate-200 font-mono"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          value={rule.maxPointsCap}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 100);
                            setFeatureBillingRules((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, maxPointsCap: val } : item))
                            );
                          }}
                          className="w-20 px-2 py-1 rounded border border-slate-200 font-mono"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button
                onClick={() => setShowBillingModal(false)}
                className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveBilling()}
                disabled={savingBilling}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingBilling ? '保存中...' : '保存计费规则'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
