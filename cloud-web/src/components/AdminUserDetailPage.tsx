import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Calendar,
  Coins,
  Cpu,
  FolderKanban,
  Layers,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  adjustAdminUserPoints,
  fetchAdminUserAiLogs,
  fetchAdminUserDetail,
  fetchAdminUserSpendTransactions,
  getStoredAdminToken,
} from '../api/client';
import {
  AdminUserDetailResponse,
  AdminUserDetailTransactionItem,
  AdminUserPaginatedResponse,
  AdminUserPointsItem,
  AiRequestLogItem,
} from '../types/cloud';
import {
  FEATURE_LABELS,
  formatLocalDateTime,
  getLocalTimezoneLabel,
  getModelCnDescription,
  PROVIDER_LABELS,
} from '../utils/adminFormat';
import { ProviderLogo } from './ProviderLogo';

interface AdminUserDetailPageProps {
  userId: string;
  onNavigateAdmin: () => void;
}

interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

const SvgDonutChart: React.FC<{
  slices: DonutSlice[];
  centerLabel: string;
  centerValue: string;
  size?: number;
}> = ({ slices, centerLabel, centerValue, size = 148 }) => {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const strokeWidth = 18;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#f1f5f9"
          strokeWidth={strokeWidth}
        />
        {total > 0 &&
          slices
            .filter((s) => s.value > 0)
            .map((slice) => {
              const pct = slice.value / total;
              const dashLength = pct * circumference;
              const dashArray = `${dashLength} ${circumference - dashLength}`;
              const dashOffset = -offset;
              offset += dashLength;
              return (
                <circle
                  key={slice.label}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dashArray}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                />
              );
            })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-3">
        <span className="text-[10px] text-slate-400 leading-tight">{centerLabel}</span>
        <span className="text-sm font-bold text-slate-900 font-mono mt-0.5 truncate max-w-full">
          {centerValue}
        </span>
      </div>
    </div>
  );
};

const TIER_BADGE: Record<string, { label: string; cls: string }> = {
  free: { label: 'Free', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  pro: { label: 'Pro', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  studio: { label: 'Ultra', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  dev: { label: 'Dev', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

const TX_TYPE_META: Record<string, { label: string; color: string; badgeCls: string }> = {
  spend: { label: 'AI 消费', color: '#f43f5e', badgeCls: 'bg-rose-50 text-rose-700' },
  recharge: { label: '微信充值', color: '#10b981', badgeCls: 'bg-emerald-50 text-emerald-700' },
  bonus: { label: '赠送声望', color: '#0ea5e9', badgeCls: 'bg-sky-50 text-sky-700' },
  adjust: { label: '管理员调账', color: '#f59e0b', badgeCls: 'bg-amber-50 text-amber-700' },
};

function toLocalDateIsoRange(
  startDate: string,
  endDate: string
): { startIso?: string; endIso?: string } {
  let startIso: string | undefined;
  let endIso: string | undefined;
  if (startDate) {
    const d = new Date(`${startDate}T00:00:00`);
    if (!Number.isNaN(d.getTime())) startIso = d.toISOString();
  }
  if (endDate) {
    const d = new Date(`${endDate}T23:59:59.999`);
    if (!Number.isNaN(d.getTime())) endIso = d.toISOString();
  }
  return { startIso, endIso };
}

const DateFilterToolbar: React.FC<{
  startDate: string;
  endDate: string;
  pageSize: number;
  onStartDateChange: (val: string) => void;
  onEndDateChange: (val: string) => void;
  onClearDates: () => void;
  onPageSizeChange: (size: number) => void;
}> = ({
  startDate,
  endDate,
  pageSize,
  onStartDateChange,
  onEndDateChange,
  onClearDates,
  onPageSizeChange,
}) => (
  <div className="px-5 py-2.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2 text-xs">
    <div className="flex flex-wrap items-center gap-1.5">
      <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      <input
        type="date"
        value={startDate}
        max={endDate || undefined}
        onChange={(e) => onStartDateChange(e.target.value)}
        aria-label="开始日期"
        className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] outline-none focus:border-indigo-500"
      />
      <span className="text-slate-400">至</span>
      <input
        type="date"
        value={endDate}
        min={startDate || undefined}
        onChange={(e) => onEndDateChange(e.target.value)}
        aria-label="结束日期"
        className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] outline-none focus:border-indigo-500"
      />
      {(startDate || endDate) && (
        <button
          type="button"
          onClick={onClearDates}
          className="px-2 py-1 rounded-lg text-[11px] text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 transition cursor-pointer"
        >
          清空
        </button>
      )}
    </div>
    <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
      <span>每页</span>
      <select
        value={pageSize}
        onChange={(e) => onPageSizeChange(Number(e.target.value))}
        className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 outline-none focus:border-indigo-500"
      >
        <option value={10}>10 条</option>
        <option value={15}>15 条</option>
        <option value={30}>30 条</option>
        <option value={50}>50 条</option>
      </select>
    </div>
  </div>
);

const TablePaginationFooter: React.FC<{
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  loading: boolean;
  onPageChange: (nextPage: number) => void;
}> = ({ page, pageSize, total, totalPages, loading, onPageChange }) => {
  if (total === 0) return null;
  const startIdx = (page - 1) * pageSize + 1;
  const endIdx = Math.min(page * pageSize, total);
  return (
    <div className="px-5 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50/50">
      <span>
        显示第 <strong className="text-slate-900">{startIdx}–{endIdx}</strong> 条 · 共{' '}
        <strong className="text-slate-900">{total}</strong> 条 · 第{' '}
        <strong className="text-slate-900">{page}</strong> / {totalPages} 页
      </span>
      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading || page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            上一页
          </button>
          <button
            type="button"
            disabled={loading || page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
};

export const AdminUserDetailPage: React.FC<AdminUserDetailPageProps> = ({
  userId,
  onNavigateAdmin,
}) => {
  const localTzLabel = getLocalTimezoneLabel();
  const [token] = useState<string | null>(() => getStoredAdminToken());
  const [activeTab, setActiveTab] = useState<'consume' | 'recharge'>('consume');
  const [range, setRange] = useState<'7d' | '30d' | '90d' | 'all'>('30d');
  const [trendMode, setTrendMode] = useState<'bar' | 'cumulative'>('bar');
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetailResponse | null>(null);

  // 调账弹窗
  const [adjustTarget, setAdjustTarget] = useState<AdminUserPointsItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('100');
  const [adjustDesc, setAdjustDesc] = useState('');
  const [adjusting, setAdjusting] = useState(false);

  // AI 消耗流水：按日期查询 + 分页
  const [spendStartDate, setSpendStartDate] = useState('');
  const [spendEndDate, setSpendEndDate] = useState('');
  const [spendPage, setSpendPage] = useState(1);
  const [spendPageSize, setSpendPageSize] = useState(15);
  const [spendData, setSpendData] =
    useState<AdminUserPaginatedResponse<AdminUserDetailTransactionItem> | null>(null);
  const [spendLoading, setSpendLoading] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);

  // 最近 AI 请求日志：按日期查询 + 分页
  const [logsStartDate, setLogsStartDate] = useState('');
  const [logsEndDate, setLogsEndDate] = useState('');
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState(15);
  const [logsData, setLogsData] =
    useState<AdminUserPaginatedResponse<AiRequestLogItem & { pointsSpent: number }> | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);

  const loadSpendTransactions = useCallback(async () => {
    if (!token) return;
    setSpendLoading(true);
    setSpendError(null);
    try {
      const { startIso, endIso } = toLocalDateIsoRange(spendStartDate, spendEndDate);
      const res = await fetchAdminUserSpendTransactions(token, {
        userId,
        page: spendPage,
        pageSize: spendPageSize,
        startIso,
        endIso,
      });
      setSpendData(res);
    } catch (err) {
      setSpendError(err instanceof Error ? err.message : '加载消耗流水失败');
    } finally {
      setSpendLoading(false);
    }
  }, [token, userId, spendPage, spendPageSize, spendStartDate, spendEndDate]);

  const loadAiLogs = useCallback(async () => {
    if (!token) return;
    setLogsLoading(true);
    setLogsError(null);
    try {
      const { startIso, endIso } = toLocalDateIsoRange(logsStartDate, logsEndDate);
      const res = await fetchAdminUserAiLogs(token, {
        userId,
        page: logsPage,
        pageSize: logsPageSize,
        startIso,
        endIso,
      });
      setLogsData(res);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : '加载请求日志失败');
    } finally {
      setLogsLoading(false);
    }
  }, [token, userId, logsPage, logsPageSize, logsStartDate, logsEndDate]);

  useEffect(() => {
    void loadSpendTransactions();
  }, [loadSpendTransactions]);

  useEffect(() => {
    void loadAiLogs();
  }, [loadAiLogs]);

  const loadDetail = async (targetRange = range) => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminUserDetail(token, { userId, range: targetRange });
      setDetail(res);
      document.title = `${res.user.nickname} · 用户图表详情 — 声裁控制台`;
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载用户详情失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail(range);
  }, [userId, range, token]);

  const handleAdjustPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !adjustTarget) return;
    const delta = Math.trunc(Number(adjustDelta));
    if (!Number.isFinite(delta) || delta === 0) return;
    setAdjusting(true);
    try {
      await adjustAdminUserPoints(token, {
        userId: adjustTarget.id,
        pointsDelta: delta,
        description: adjustDesc.trim() || undefined,
      });
      setAdjustTarget(null);
      setAdjustDesc('');
      await Promise.all([loadDetail(range), loadSpendTransactions(), loadAiLogs()]);
    } catch (err) {
      alert(err instanceof Error ? err.message : '调整积分失败');
    } finally {
      setAdjusting(false);
    }
  };

  const cumulativePoints = useMemo(() => {
    if (!detail) return [];
    let runningSpent = 0;
    return detail.dailyTrend.map((d) => {
      runningSpent += d.spentPoints;
      return { ...d, cumSpent: runningSpent };
    });
  }, [detail]);

  const walletSlices: DonutSlice[] = useMemo(() => {
    if (!detail) return [];
    const u = detail.user;
    return [
      { label: '充值声望', value: u.rechargedPoints ?? 0, color: '#10b981' },
      { label: '月度赠送', value: u.monthlyGrantPoints ?? 0, color: '#6366f1' },
      { label: '注册/活动赠送', value: u.bonusPoints ?? 0, color: '#0ea5e9' },
      { label: '冻结中', value: u.frozenPoints ?? 0, color: '#f59e0b' },
    ];
  }, [detail]);

  const rechargeSlices: DonutSlice[] = useMemo(() => {
    if (!detail) return [];
    return detail.byTxType
      .filter((t) => t.txType !== 'spend')
      .map((t) => ({
        label: TX_TYPE_META[t.txType]?.label || t.txType,
        value: t.totalPoints,
        color: TX_TYPE_META[t.txType]?.color || '#94a3b8',
      }));
  }, [detail]);

  const inboundTransactions = useMemo(
    () => (detail?.recentTransactions || []).filter((tx) => tx.txType !== 'spend'),
    [detail]
  );

  const hoveredTrendItem = useMemo(() => {
    if (!detail || !hoveredDate) return null;
    return detail.dailyTrend.find((d) => d.date === hoveredDate) || null;
  }, [detail, hoveredDate]);

  if (!token) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-lg p-6 max-w-sm w-full text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5" />
          </div>
          <h1 className="text-base font-bold text-slate-900">需要管理员登录态</h1>
          <p className="text-xs text-slate-500">请先在声裁管理控制台登录后，再查看用户图表详情页。</p>
          <button
            onClick={onNavigateAdmin}
            className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700"
          >
            前往管理控制台登录
          </button>
        </div>
      </div>
    );
  }

  const tierInfo = TIER_BADGE[detail?.user.tier || 'free'] || TIER_BADGE.free;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* 顶部导航与用户档案栏 */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => {
                if (window.opener) {
                  window.close();
                } else {
                  onNavigateAdmin();
                }
              }}
              className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 shrink-0"
              title="返回管理控制台"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            {detail?.user.avatarUrl ? (
              <img
                src={detail.user.avatarUrl}
                alt={detail.user.nickname}
                className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white font-bold flex items-center justify-center text-sm shrink-0">
                {(detail?.user.nickname || 'U').slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  {detail?.user.nickname || '加载中...'}
                </h1>
                {detail && (
                  <>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${tierInfo.cls}`}
                    >
                      {tierInfo.label}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      {detail.user.authProvider === 'github' ? 'GitHub 登录' : '邮箱登录'}
                    </span>
                  </>
                )}
              </div>
              <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5 font-mono">
                <span>
                  {detail?.user.email ||
                    (detail?.user.githubLogin ? `@${detail.user.githubLogin}` : userId)}
                </span>
                {detail?.user.createdAt && (
                  <span>注册: {formatLocalDateTime(detail.user.createdAt, false)}</span>
                )}
                {detail?.user.lastLoginAt && (
                  <span>最近登录: {formatLocalDateTime(detail.user.lastLoginAt, false)}</span>
                )}
                {detail?.user.periodEnd && detail.user.tier !== 'free' && (
                  <span className="text-indigo-600">
                    会员到期: {formatLocalDateTime(detail.user.periodEnd, false)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* 充值 / 消耗 双 Tab 切换 */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded-xl">
              <button
                onClick={() => setActiveTab('consume')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                  activeTab === 'consume'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                消耗分析
              </button>
              <button
                onClick={() => setActiveTab('recharge')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                  activeTab === 'recharge'
                    ? 'bg-white text-emerald-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Coins className="w-3.5 h-3.5" />
                充值与入账
              </button>
            </div>

            <select
              value={range}
              onChange={(e) => setRange(e.target.value as '7d' | '30d' | '90d' | 'all')}
              className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 outline-none focus:border-indigo-400"
            >
              <option value="7d">近 7 天</option>
              <option value="30d">近 30 天</option>
              <option value="90d">近 90 天</option>
              <option value="all">全部时间</option>
            </select>

            {detail && (
              <button
                onClick={() => {
                  setAdjustTarget(detail.user);
                  setAdjustDelta('100');
                  setAdjustDesc('');
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-semibold hover:bg-indigo-100 transition"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                调整积分
              </button>
            )}

            <button
              onClick={() => {
                void loadDetail(range);
                void loadSpendTransactions();
                void loadAiLogs();
              }}
              disabled={loading}
              className="p-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              title="刷新数据"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 lg:p-8 space-y-6">
        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl px-4 py-3">
            {error}
          </div>
        )}

        {loading && !detail ? (
          <div className="h-80 flex items-center justify-center text-sm text-slate-400">
            正在加载用户图表数据...
          </div>
        ) : detail ? (
          <>
            {/* 4 张核心 KPI 卡片 */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>可用声望 &amp; 转录时长</span>
                  <Wallet className="w-4 h-4 text-indigo-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono">
                  {detail.user.balancePoints.toLocaleString()} <span className="text-xs font-normal text-slate-500">声望</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  转录 {(detail.user.balanceAsrMinutes ?? 0).toLocaleString()} 分（月赠 {detail.user.monthlyGrantAsrMinutes ?? 0} 分） · 冻结 {detail.user.frozenPoints ?? 0}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>累计微信充值</span>
                  <Coins className="w-4 h-4 text-emerald-500" />
                </div>
                <div className="text-2xl font-bold text-emerald-700 font-mono">
                  ¥{(detail.user.totalRechargedFen / 100).toFixed(2)}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  累计入账 {detail.user.totalRechargedPoints.toLocaleString()} 声望
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>累计 / 今日消耗</span>
                  <Activity className="w-4 h-4 text-rose-500" />
                </div>
                <div className="text-2xl font-bold text-rose-600 font-mono">
                  {detail.user.totalSpentPoints.toLocaleString()}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  今日已消耗 {detail.user.todaySpentPoints.toLocaleString()} 声望
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>周期 AI 调用统计</span>
                  <Cpu className="w-4 h-4 text-sky-500" />
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono">
                  {detail.aiSummary.totalRequests.toLocaleString()} 次
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  成功率 {detail.aiSummary.successRate}% · 均耗时 {detail.aiSummary.avgLatencyMs}ms
                </div>
              </div>
            </section>

            {activeTab === 'consume' ? (
              /* ==================== 消耗分析 Tab ==================== */
              <>
                {/* 每日消耗趋势 + 声望钱包构成 */}
                <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div>
                        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <TrendingUp className="w-4 h-4 text-rose-500" />
                          每日声望消耗趋势
                        </h2>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {hoveredTrendItem
                            ? `${hoveredTrendItem.date}：消耗 ${hoveredTrendItem.spentPoints.toLocaleString()} 声望（${hoveredTrendItem.spendCount} 次调用）`
                            : '悬停柱条或节点查看单日消耗明细'}
                        </p>
                      </div>

                      <div className="flex items-center bg-slate-100 p-0.5 rounded-lg text-[11px]">
                        <button
                          onClick={() => setTrendMode('bar')}
                          className={`px-2.5 py-1 rounded-md font-medium ${
                            trendMode === 'bar'
                              ? 'bg-white text-slate-900 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          日消耗柱状图
                        </button>
                        <button
                          onClick={() => setTrendMode('cumulative')}
                          className={`px-2.5 py-1 rounded-md font-medium ${
                            trendMode === 'cumulative'
                              ? 'bg-white text-slate-900 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          累计消耗曲线
                        </button>
                      </div>
                    </div>

                    {detail.dailyTrend.length === 0 ? (
                      <div className="h-52 flex items-center justify-center text-xs text-slate-400">
                        当前时间范围内暂无消耗记录
                      </div>
                    ) : trendMode === 'bar' ? (
                      (() => {
                        const maxSpent = Math.max(
                          10,
                          ...detail.dailyTrend.map((d) => d.spentPoints)
                        );
                        return (
                          <div className="h-52 flex items-end gap-2 pt-6 overflow-x-auto pb-1">
                            {detail.dailyTrend.map((d) => {
                              const pct =
                                d.spentPoints > 0
                                  ? Math.max(6, Math.round((d.spentPoints / maxSpent) * 100))
                                  : 0;
                              return (
                                <div
                                  key={d.date}
                                  onMouseEnter={() => setHoveredDate(d.date)}
                                  onMouseLeave={() => setHoveredDate(null)}
                                  className="flex-1 min-w-[28px] flex flex-col items-center gap-1.5 group cursor-pointer"
                                >
                                  <span className="text-[10px] text-rose-600 opacity-0 group-hover:opacity-100 transition whitespace-nowrap font-mono">
                                    -{d.spentPoints}
                                  </span>
                                  <div className="w-full h-36 flex items-end justify-center bg-slate-50 group-hover:bg-slate-100/80 rounded-t-md px-1 transition">
                                    <div
                                      className="w-full max-w-[22px] bg-rose-500 group-hover:bg-rose-600 rounded-t-sm transition-all"
                                      style={{ height: `${pct}%` }}
                                    />
                                  </div>
                                  <span className="text-[10px] text-slate-400 font-mono">
                                    {d.date.slice(5)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()
                    ) : (
                      (() => {
                        const W = 640;
                        const H = 190;
                        const padX = 32;
                        const padY = 18;
                        const innerW = W - padX * 2;
                        const innerH = H - padY * 2;
                        const maxCum = Math.max(10, ...cumulativePoints.map((p) => p.cumSpent));
                        const n = cumulativePoints.length;
                        const getX = (idx: number) =>
                          n <= 1 ? padX + innerW / 2 : padX + (idx / (n - 1)) * innerW;
                        const getY = (val: number) => padY + innerH - (val / maxCum) * innerH;

                        const spentPath = cumulativePoints
                          .map(
                            (p, i) =>
                              `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(p.cumSpent).toFixed(1)}`
                          )
                          .join(' ');

                        return (
                          <div className="h-52 w-full flex flex-col justify-between">
                            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-44 overflow-visible">
                              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                                const y = padY + innerH * (1 - ratio);
                                return (
                                  <g key={ratio}>
                                    <line
                                      x1={padX}
                                      y1={y}
                                      x2={W - padX}
                                      y2={y}
                                      stroke="#f1f5f9"
                                      strokeWidth="1"
                                    />
                                    <text
                                      x={padX - 4}
                                      y={y + 3}
                                      textAnchor="end"
                                      fontSize="9"
                                      fill="#94a3b8"
                                    >
                                      {Math.round(maxCum * ratio)}
                                    </text>
                                  </g>
                                );
                              })}
                              <path
                                d={spentPath}
                                fill="none"
                                stroke="#f43f5e"
                                strokeWidth="2.5"
                                strokeLinejoin="round"
                              />
                              {cumulativePoints.map((p, idx) => (
                                <g
                                  key={p.date}
                                  onMouseEnter={() => setHoveredDate(p.date)}
                                  onMouseLeave={() => setHoveredDate(null)}
                                  className="cursor-pointer"
                                >
                                  <circle cx={getX(idx)} cy={getY(p.cumSpent)} r="3.5" fill="#f43f5e" />
                                  <title>{`${p.date} | 累计消耗 ${p.cumSpent.toLocaleString()} 声望`}</title>
                                </g>
                              ))}
                            </svg>
                            <div className="flex justify-between text-[10px] text-slate-400 font-mono px-6">
                              <span>{cumulativePoints[0]?.date}</span>
                              <span>{cumulativePoints[cumulativePoints.length - 1]?.date}</span>
                            </div>
                          </div>
                        );
                      })()
                    )}
                  </div>

                  {/* 声望钱包构成环形图 */}
                  <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col justify-between">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">声望钱包构成</h2>
                      <p className="text-[11px] text-slate-400 mt-0.5">当前账户各来源剩余声望分布</p>
                    </div>
                    <div className="my-4 flex items-center justify-center">
                      <SvgDonutChart
                        slices={walletSlices}
                        centerLabel="可用总声望"
                        centerValue={detail.user.balancePoints.toLocaleString()}
                        size={144}
                      />
                    </div>
                    <div className="space-y-2">
                      {walletSlices.map((s) => {
                        const totalW = walletSlices.reduce(
                          (acc, item) => acc + Math.max(0, item.value),
                          0
                        );
                        const pct = totalW > 0 ? Math.round((s.value / totalW) * 100) : 0;
                        return (
                          <div key={s.label} className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-2 text-slate-600">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: s.color }}
                              />
                              {s.label}
                            </span>
                            <span className="font-mono text-slate-800 font-medium">
                              {s.value.toLocaleString()}{' '}
                              <span className="text-slate-400">({pct}%)</span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* 消耗三维度聚合统计：场景 / 接口（模型） / 工程 */}
                <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  {/* 1. 按场景聚合 */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <Sparkles className="w-4 h-4 text-indigo-500" />
                          按场景消耗聚合
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          不同业务功能场景的声望消耗与占比
                        </p>
                      </div>
                      <span className="text-xs font-mono text-slate-500">
                        {detail.byFeature.length} 个场景
                      </span>
                    </div>

                    {detail.byFeature.length === 0 ? (
                      <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                        暂无场景消耗数据
                      </div>
                    ) : (
                      (() => {
                        const maxVal = Math.max(
                          1,
                          ...detail.byFeature.map((f) => f.spentPoints || f.requests)
                        );
                        const totalPts = detail.byFeature.reduce((s, f) => s + f.spentPoints, 0);
                        return (
                          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                            {detail.byFeature.map((item) => {
                              const metric = item.spentPoints || item.requests;
                              const widthPct = Math.max(6, Math.round((metric / maxVal) * 100));
                              const sharePct =
                                totalPts > 0 ? Math.round((item.spentPoints / totalPts) * 100) : 0;
                              return (
                                <div key={item.feature}>
                                  <div className="flex items-center justify-between text-xs mb-1">
                                    <span className="font-medium text-slate-700 truncate pr-2">
                                      {FEATURE_LABELS[item.feature] || item.feature}
                                    </span>
                                    <span className="font-mono text-slate-600 whitespace-nowrap">
                                      {item.spentPoints.toLocaleString()} 分 · {item.requests}次
                                      {totalPts > 0 && (
                                        <span className="text-slate-400 ml-1">({sharePct}%)</span>
                                      )}
                                    </span>
                                  </div>
                                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-indigo-500 rounded-full"
                                      style={{ width: `${widthPct}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()
                    )}
                  </div>

                  {/* 2. 按接口/模型聚合 */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <Layers className="w-4 h-4 text-sky-500" />
                          按接口 / 模型消耗聚合
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          各模型接口调用次数、Token 与消耗声望
                        </p>
                      </div>
                      <span className="text-xs font-mono text-slate-500">
                        {detail.byModel.length} 个接口
                      </span>
                    </div>

                    {detail.byModel.length === 0 ? (
                      <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                        暂无接口调用数据
                      </div>
                    ) : (
                      (() => {
                        const maxVal = Math.max(
                          1,
                          ...detail.byModel.map((m) => m.spentPoints || m.requests)
                        );
                        return (
                          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                            {detail.byModel.map((m) => {
                              const metric = m.spentPoints || m.requests;
                              const widthPct = Math.max(6, Math.round((metric / maxVal) * 100));
                              return (
                                <div
                                  key={`${m.provider}:${m.model}`}
                                  className="pb-2.5 border-b border-slate-100 last:border-0 last:pb-0"
                                >
                                  <div className="flex items-center justify-between gap-2 mb-1.5">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <ProviderLogo provider={m.provider} size="sm" />
                                      <div className="min-w-0">
                                        <div className="text-xs font-semibold text-slate-800 truncate">
                                          {getModelCnDescription(m.provider, m.model)}
                                        </div>
                                        <div className="text-[10px] text-slate-400 font-mono truncate">
                                          {m.tokens > 0
                                            ? `${m.tokens.toLocaleString()} tokens`
                                            : `${Math.round(m.audioSec)}s 音频`}
                                          {' · '}成本 ¥{m.costCny.toFixed(4)}
                                        </div>
                                      </div>
                                    </div>
                                    <div className="text-right font-mono shrink-0">
                                      <div className="text-xs font-bold text-rose-600">
                                        {m.spentPoints.toLocaleString()} 分
                                      </div>
                                      <div className="text-[10px] text-slate-400">{m.requests} 次</div>
                                    </div>
                                  </div>
                                  <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-sky-500 rounded-full"
                                      style={{ width: `${widthPct}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()
                    )}
                  </div>

                  {/* 3. 按工程聚合 */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <FolderKanban className="w-4 h-4 text-amber-500" />
                          按工程消耗聚合
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          按播客节目/剪辑工程汇总声望消耗
                        </p>
                      </div>
                      <span className="text-xs font-mono text-slate-500">
                        {detail.byProject.length} 个工程
                      </span>
                    </div>

                    {detail.byProject.length === 0 ? (
                      <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                        暂无工程消耗数据
                      </div>
                    ) : (
                      (() => {
                        const maxVal = Math.max(
                          1,
                          ...detail.byProject.map((p) => p.spentPoints || p.requests)
                        );
                        return (
                          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                            {detail.byProject.map((proj) => {
                              const metric = proj.spentPoints || proj.requests;
                              const widthPct = Math.max(6, Math.round((metric / maxVal) * 100));
                              return (
                                <div key={proj.projectName}>
                                  <div className="flex items-center justify-between text-xs mb-1 gap-2">
                                    <span className="font-medium text-slate-800 truncate">
                                      {proj.projectName}
                                    </span>
                                    <span className="font-mono text-slate-600 whitespace-nowrap">
                                      {proj.spentPoints.toLocaleString()} 分 · {proj.requests}次
                                    </span>
                                  </div>
                                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-amber-500 rounded-full"
                                      style={{ width: `${widthPct}%` }}
                                    />
                                  </div>
                                  <div className="flex items-center justify-between text-[10px] text-slate-400 mt-0.5 font-mono">
                                    <span>估算成本 ¥{proj.costCny.toFixed(4)}</span>
                                    <span>最近: {formatLocalDateTime(proj.lastUsedAt, false)}</span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()
                    )}
                  </div>
                </section>

                {/* 消耗流水 + AI 请求日志（带模型 Logo + 中文说明） */}
                <section className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                  <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col">
                    <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                      <h3 className="text-sm font-bold text-slate-900">
                        AI 消耗流水 ({spendData ? spendData.total : 0})
                      </h3>
                      <span className="text-[11px] text-slate-400">时区: {localTzLabel}</span>
                    </div>
                    <DateFilterToolbar
                      startDate={spendStartDate}
                      endDate={spendEndDate}
                      pageSize={spendPageSize}
                      onStartDateChange={(val) => {
                        setSpendStartDate(val);
                        setSpendPage(1);
                      }}
                      onEndDateChange={(val) => {
                        setSpendEndDate(val);
                        setSpendPage(1);
                      }}
                      onClearDates={() => {
                        setSpendStartDate('');
                        setSpendEndDate('');
                        setSpendPage(1);
                      }}
                      onPageSizeChange={(size) => {
                        setSpendPageSize(size);
                        setSpendPage(1);
                      }}
                    />
                    <div className="overflow-x-auto flex-1">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <th className="py-2.5 px-4 font-medium">时间</th>
                            <th className="py-2.5 px-4 font-medium">模型与中文说明</th>
                            <th className="py-2.5 px-4 font-medium">消耗</th>
                            <th className="py-2.5 px-4 font-medium">余额</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {spendError && (
                            <tr>
                              <td colSpan={4} className="py-8 text-center text-rose-500">
                                {spendError}
                              </td>
                            </tr>
                          )}
                          {!spendError && spendLoading && (!spendData || spendData.items.length === 0) && (
                            <tr>
                              <td colSpan={4} className="py-8 text-center text-slate-400">
                                加载中...
                              </td>
                            </tr>
                          )}
                          {!spendError && !spendLoading && (!spendData || spendData.items.length === 0) && (
                            <tr>
                              <td colSpan={4} className="py-8 text-center text-slate-400">
                                {spendStartDate || spendEndDate ? '所选日期范围内暂无 AI 消耗流水' : '暂无 AI 消耗流水'}
                              </td>
                            </tr>
                          )}
                          {(spendData?.items || []).map((tx) => (
                            <tr key={tx.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                                {formatLocalDateTime(tx.createdAt, true)}
                              </td>
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-2.5">
                                  <ProviderLogo provider={tx.provider} size="sm" />
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-800 truncate">
                                      {FEATURE_LABELS[tx.feature] || tx.feature || 'AI 服务调用'}
                                    </div>
                                    <div className="text-[11px] text-slate-500 truncate">
                                      {tx.provider || tx.model
                                        ? getModelCnDescription(tx.provider, tx.model)
                                        : tx.description || '云端 AI 计费'}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-4 font-mono font-bold text-rose-600 whitespace-nowrap">
                                {tx.pointsDelta}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                                {tx.balanceAfter.toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <TablePaginationFooter
                      page={spendData?.page || spendPage}
                      pageSize={spendData?.pageSize || spendPageSize}
                      total={spendData?.total || 0}
                      totalPages={spendData?.totalPages || 1}
                      loading={spendLoading}
                      onPageChange={setSpendPage}
                    />
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col">
                    <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                      <h3 className="text-sm font-bold text-slate-900">
                        最近 AI 请求日志 ({logsData ? logsData.total : 0})
                      </h3>
                      <span className="text-[11px] text-slate-400">时区: {localTzLabel}</span>
                    </div>
                    <DateFilterToolbar
                      startDate={logsStartDate}
                      endDate={logsEndDate}
                      pageSize={logsPageSize}
                      onStartDateChange={(val) => {
                        setLogsStartDate(val);
                        setLogsPage(1);
                      }}
                      onEndDateChange={(val) => {
                        setLogsEndDate(val);
                        setLogsPage(1);
                      }}
                      onClearDates={() => {
                        setLogsStartDate('');
                        setLogsEndDate('');
                        setLogsPage(1);
                      }}
                      onPageSizeChange={(size) => {
                        setLogsPageSize(size);
                        setLogsPage(1);
                      }}
                    />
                    <div className="overflow-x-auto flex-1">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <th className="py-2.5 px-4 font-medium">时间</th>
                            <th className="py-2.5 px-4 font-medium">模型与中文说明</th>
                            <th className="py-2.5 px-4 font-medium">工程</th>
                            <th className="py-2.5 px-4 font-medium">消耗 / 耗时</th>
                            <th className="py-2.5 px-4 font-medium">状态</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {logsError && (
                            <tr>
                              <td colSpan={5} className="py-8 text-center text-rose-500">
                                {logsError}
                              </td>
                            </tr>
                          )}
                          {!logsError && logsLoading && (!logsData || logsData.items.length === 0) && (
                            <tr>
                              <td colSpan={5} className="py-8 text-center text-slate-400">
                                加载中...
                              </td>
                            </tr>
                          )}
                          {!logsError && !logsLoading && (!logsData || logsData.items.length === 0) && (
                            <tr>
                              <td colSpan={5} className="py-8 text-center text-slate-400">
                                {logsStartDate || logsEndDate ? '所选日期范围内暂无 AI 请求日志' : '暂无 AI 请求日志'}
                              </td>
                            </tr>
                          )}
                          {(logsData?.items || []).map((log) => (
                            <tr key={log.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                                {formatLocalDateTime(log.createdAt, true)}
                              </td>
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-2.5">
                                  <ProviderLogo provider={log.provider} size="sm" />
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-800 truncate">
                                      {getModelCnDescription(log.provider, log.model)}
                                    </div>
                                    <div className="text-[11px] text-slate-500 truncate">
                                      {FEATURE_LABELS[log.feature] || log.feature} ·{' '}
                                      {PROVIDER_LABELS[log.provider] || log.provider}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-4 text-slate-600 max-w-[140px] truncate">
                                {log.projectName || '未命名工程'}
                              </td>
                              <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                                <span className="text-indigo-700 font-semibold">
                                  {log.pointsSpent.toLocaleString()} 分
                                </span>
                                <span className="text-slate-400 ml-1">· {log.latencyMs}ms</span>
                              </td>
                              <td className="py-2.5 px-4 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full font-medium ${
                                    log.status === 'success'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-rose-50 text-rose-700'
                                  }`}
                                >
                                  {log.status === 'success' ? '成功' : '失败'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <TablePaginationFooter
                      page={logsData?.page || logsPage}
                      pageSize={logsData?.pageSize || logsPageSize}
                      total={logsData?.total || 0}
                      totalPages={logsData?.totalPages || 1}
                      loading={logsLoading}
                      onPageChange={setLogsPage}
                    />
                  </div>
                </section>
              </>
            ) : (
              /* ==================== 充值与入账 Tab ==================== */
              <>
                <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* 每日充值与赠送趋势 */}
                  <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div>
                        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <Coins className="w-4 h-4 text-emerald-500" />
                          每日充值与入账趋势
                        </h2>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {hoveredTrendItem
                            ? `${hoveredTrendItem.date}：微信充值 +${hoveredTrendItem.rechargedPoints.toLocaleString()} (${hoveredTrendItem.rechargeCount}笔) · 赠送 +${hoveredTrendItem.bonusPoints.toLocaleString()} · 调账 ${hoveredTrendItem.adjustPoints >= 0 ? `+${hoveredTrendItem.adjustPoints}` : hoveredTrendItem.adjustPoints}`
                            : '悬停柱条查看单日充值与入账明细'}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
                          微信充值
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-sky-500 inline-block" />
                          赠送/调账
                        </span>
                      </div>
                    </div>

                    {detail.dailyTrend.length === 0 ? (
                      <div className="h-52 flex items-center justify-center text-xs text-slate-400">
                        当前时间范围内暂无充值或入账记录
                      </div>
                    ) : (
                      (() => {
                        const maxIn = Math.max(
                          10,
                          ...detail.dailyTrend.map((d) =>
                            Math.max(d.rechargedPoints, Math.max(0, d.bonusPoints + d.adjustPoints))
                          )
                        );
                        return (
                          <div className="h-52 flex items-end gap-2 pt-6 overflow-x-auto pb-1">
                            {detail.dailyTrend.map((d) => {
                              const otherIn = Math.max(0, d.bonusPoints + d.adjustPoints);
                              const rechargePct =
                                d.rechargedPoints > 0
                                  ? Math.max(6, Math.round((d.rechargedPoints / maxIn) * 100))
                                  : 0;
                              const otherPct =
                                otherIn > 0 ? Math.max(6, Math.round((otherIn / maxIn) * 100)) : 0;
                              return (
                                <div
                                  key={d.date}
                                  onMouseEnter={() => setHoveredDate(d.date)}
                                  onMouseLeave={() => setHoveredDate(null)}
                                  className="flex-1 min-w-[32px] flex flex-col items-center gap-1.5 group cursor-pointer"
                                >
                                  <span className="text-[10px] text-emerald-700 opacity-0 group-hover:opacity-100 transition whitespace-nowrap font-mono">
                                    +{d.rechargedPoints + otherIn}
                                  </span>
                                  <div className="w-full h-36 flex items-end justify-center gap-1 bg-slate-50 group-hover:bg-slate-100/80 rounded-t-md px-1 transition">
                                    <div
                                      className="w-2.5 bg-emerald-500 rounded-t-sm transition-all"
                                      style={{ height: `${rechargePct}%` }}
                                    />
                                    <div
                                      className="w-2.5 bg-sky-500 rounded-t-sm transition-all"
                                      style={{ height: `${otherPct}%` }}
                                    />
                                  </div>
                                  <span className="text-[10px] text-slate-400 font-mono">
                                    {d.date.slice(5)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()
                    )}
                  </div>

                  {/* 入账类型占比 */}
                  <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col justify-between">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">入账类型占比</h2>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        微信充值、系统赠送与管理员调账统计
                      </p>
                    </div>
                    <div className="my-4 flex items-center justify-center">
                      <SvgDonutChart
                        slices={rechargeSlices}
                        centerLabel="累计入账"
                        centerValue={rechargeSlices
                          .reduce((s, item) => s + item.value, 0)
                          .toLocaleString()}
                        size={144}
                      />
                    </div>
                    <div className="space-y-2">
                      {detail.byTxType
                        .filter((t) => t.txType !== 'spend')
                        .map((t) => {
                          const meta = TX_TYPE_META[t.txType];
                          return (
                            <div key={t.txType} className="flex items-center justify-between text-xs">
                              <span className="inline-flex items-center gap-2 text-slate-600">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: meta?.color || '#94a3b8' }}
                                />
                                {meta?.label || t.txType} ({t.count} 笔)
                              </span>
                              <span className="font-mono text-slate-800 font-semibold">
                                +{t.totalPoints.toLocaleString()} 分
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </section>

                {/* 充值与入账流水表格 */}
                <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">
                      充值与入账明细流水 ({inboundTransactions.length})
                    </h3>
                    <span className="text-[11px] text-slate-400">时区: {localTzLabel}</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                          <th className="py-2.5 px-4 font-medium">时间</th>
                          <th className="py-2.5 px-4 font-medium">渠道与中文说明</th>
                          <th className="py-2.5 px-4 font-medium">类型</th>
                          <th className="py-2.5 px-4 font-medium">实付金额</th>
                          <th className="py-2.5 px-4 font-medium">声望变动</th>
                          <th className="py-2.5 px-4 font-medium">变动后余额</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inboundTransactions.length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-10 text-center text-slate-400">
                              暂无充值或入账流水记录
                            </td>
                          </tr>
                        )}
                        {inboundTransactions.map((tx) => {
                          const meta = TX_TYPE_META[tx.txType] || {
                            label: tx.txType,
                            badgeCls: 'bg-slate-100 text-slate-600',
                          };
                          return (
                            <tr key={tx.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                                {formatLocalDateTime(tx.createdAt, true)}
                              </td>
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-2.5">
                                  <ProviderLogo txType={tx.txType} size="sm" />
                                  <span className="text-slate-800 font-medium">
                                    {tx.description || meta.label}
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 px-4 whitespace-nowrap">
                                <span className={`px-2 py-0.5 rounded-full font-medium ${meta.badgeCls}`}>
                                  {meta.label}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                                {tx.amountFen > 0 ? `¥${(tx.amountFen / 100).toFixed(2)}` : '-'}
                              </td>
                              <td
                                className={`py-2.5 px-4 font-mono font-bold whitespace-nowrap ${
                                  tx.pointsDelta >= 0 ? 'text-emerald-600' : 'text-rose-600'
                                }`}
                              >
                                {tx.pointsDelta >= 0 ? `+${tx.pointsDelta}` : tx.pointsDelta}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                                {tx.balanceAfter.toLocaleString()}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </>
        ) : null}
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
    </div>
  );
};
