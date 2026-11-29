import type { PointTransaction } from './accountAuth';
import { AI_USAGE_FEATURE_LABELS } from './aiUsageStore';

export type LedgerViewMode = 'spend' | 'recharge';
export type LedgerScopeMode = 'today' | 'all';

export interface TimeSlotSummary {
  id: 'dawn' | 'morning' | 'afternoon' | 'evening';
  label: string;
  rangeText: string;
  points: number;
  count: number;
}

export interface PieSliceItem {
  key: string;
  label: string;
  points: number;
  count: number;
  percentage: number;
  color: string;
}

export interface WalletLedgerSummary {
  todaySpendPoints: number;
  todaySpendCount: number;
  todayRechargePoints: number;
  todayRechargeCount: number;
  filteredTransactions: PointTransaction[];
  todaySlots: TimeSlotSummary[];
  pieSlices: PieSliceItem[];
  pieTotalPoints: number;
}

const PIE_COLORS = [
  '#f59e0b', // 琥珀金
  '#8b5cf6', // 紫色
  '#06b6d4', // 青色
  '#10b981', // 翠绿
  '#f43f5e', // 玫红
  '#3b82f6', // 蓝色
  '#ec4899', // 粉色
  '#84cc16', // 青柠
  '#64748b', // 石板灰
];

const EXTRA_FEATURE_LABELS: Record<string, string> = {
  ...AI_USAGE_FEATURE_LABELS,
  llm_call: 'AI 智能处理',
  asr: '语音转写',
  recharge: '微信充值购入',
  bonus: '赠送与活动奖励',
  adjust: '系统调整 / 返还',
  subscription: '会员订阅赠送',
  other_spend: '其他功能消费',
  other_recharge: '其他声望入账',
};

/**
 * 将英文 feature / txType 转换为简洁中文任务类型说明
 */
export function getTransactionTaskLabel(tx: PointTransaction, viewMode: LedgerViewMode): string {
  const feature = (tx.feature || '').trim();
  if (viewMode === 'spend') {
    if (feature && EXTRA_FEATURE_LABELS[feature]) {
      return EXTRA_FEATURE_LABELS[feature];
    }
    const desc = (tx.description || '').toLowerCase();
    if (desc.includes('转写') || desc.includes('asr') || desc.includes('transcrib')) {
      return '音频转写';
    }
    if (desc.includes('声纹') || desc.includes('speaker') || desc.includes('分离')) {
      return '声纹分离';
    }
    if (desc.includes('shownotes') || desc.includes('大纲') || desc.includes('笔记')) {
      return 'Shownotes 生成';
    }
    if (desc.includes('公众号') || desc.includes('wechat') || desc.includes('文章')) {
      return '公众号文章生成';
    }
    if (desc.includes('策划') || desc.includes('plan')) {
      return '单集策划生成';
    }
    if (desc.includes('逐字稿') || desc.includes('分析')) {
      return '逐字稿分析';
    }
    if (desc.includes('实时') || desc.includes('live')) {
      return '实时录音辅助';
    }
    return feature ? `其他 (${feature})` : '其他功能消费';
  }

  // 充值 / 入账视图
  if (tx.txType === 'recharge') return '微信充值购入';
  if (tx.txType === 'bonus') {
    const desc = (tx.description || '').toLowerCase();
    if (desc.includes('注册') || desc.includes('新人')) return '新人注册赠送';
    if (desc.includes('会员') || desc.includes('订阅') || desc.includes('pro') || desc.includes('ultra')) {
      return '会员订阅赠送';
    }
    return '赠送与活动奖励';
  }
  if (tx.txType === 'adjust') return '系统调整 / 返还';
  if (feature && EXTRA_FEATURE_LABELS[feature]) return EXTRA_FEATURE_LABELS[feature];
  return '其他声望入账';
}

export function getTxTypeChineseLabel(tx: PointTransaction): string {
  if (tx.txType === 'spend' || tx.pointsDelta < 0) return '消费扣减';
  if (tx.txType === 'recharge') return '充值入账';
  if (tx.txType === 'bonus') return '奖励赠送';
  if (tx.txType === 'adjust') return '系统调整';
  return '声望变动';
}

function isSameLocalDay(isoOrDate: string, now: Date): boolean {
  const parsed = new Date(isoOrDate);
  if (Number.isNaN(parsed.getTime())) return false;
  return (
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate()
  );
}

function getSlotIdByHour(hour: number): TimeSlotSummary['id'] {
  if (hour < 6) return 'dawn';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

/**
 * 聚合用户声望流水：区分消费/充值视图、当日时段总览与任务类型饼状图数据
 */
export function analyzeWalletLedger(
  transactions: ReadonlyArray<PointTransaction>,
  viewMode: LedgerViewMode,
  scopeMode: LedgerScopeMode = 'today',
  now: Date = new Date()
): WalletLedgerSummary {
  const isViewMatch = (tx: PointTransaction) =>
    viewMode === 'spend' ? tx.pointsDelta < 0 : tx.pointsDelta > 0;

  let todaySpendPoints = 0;
  let todaySpendCount = 0;
  let todayRechargePoints = 0;
  let todayRechargeCount = 0;

  const slotMap: Record<TimeSlotSummary['id'], TimeSlotSummary> = {
    dawn: { id: 'dawn', label: '凌晨', rangeText: '00:00-06:00', points: 0, count: 0 },
    morning: { id: 'morning', label: '上午', rangeText: '06:00-12:00', points: 0, count: 0 },
    afternoon: { id: 'afternoon', label: '下午', rangeText: '12:00-18:00', points: 0, count: 0 },
    evening: { id: 'evening', label: '晚间', rangeText: '18:00-24:00', points: 0, count: 0 },
  };

  for (const tx of transactions) {
    if (!isSameLocalDay(tx.createdAt, now)) continue;
    const absPoints = Math.abs(tx.pointsDelta);
    if (tx.pointsDelta < 0) {
      todaySpendPoints += absPoints;
      todaySpendCount += 1;
    } else if (tx.pointsDelta > 0) {
      todayRechargePoints += absPoints;
      todayRechargeCount += 1;
    }

    if (isViewMatch(tx)) {
      const dt = new Date(tx.createdAt);
      const slotId = getSlotIdByHour(dt.getHours());
      slotMap[slotId].points += absPoints;
      slotMap[slotId].count += 1;
    }
  }

  const viewTransactions = transactions.filter(isViewMatch);
  const scopedTransactions =
    scopeMode === 'today'
      ? viewTransactions.filter((tx) => isSameLocalDay(tx.createdAt, now))
      : viewTransactions;

  const groupMap = new Map<string, { label: string; points: number; count: number }>();
  let pieTotalPoints = 0;

  for (const tx of scopedTransactions) {
    const absPoints = Math.abs(tx.pointsDelta);
    if (absPoints <= 0) continue;
    const label = getTransactionTaskLabel(tx, viewMode);
    const existing = groupMap.get(label);
    if (existing) {
      existing.points += absPoints;
      existing.count += 1;
    } else {
      groupMap.set(label, { label, points: absPoints, count: 1 });
    }
    pieTotalPoints += absPoints;
  }

  const sortedGroups = Array.from(groupMap.values()).sort((a, b) => b.points - a.points);
  const pieSlices: PieSliceItem[] = sortedGroups.map((item, idx) => ({
    key: item.label,
    label: item.label,
    points: item.points,
    count: item.count,
    percentage: pieTotalPoints > 0 ? Math.round((item.points / pieTotalPoints) * 1000) / 10 : 0,
    color: PIE_COLORS[idx % PIE_COLORS.length],
  }));

  return {
    todaySpendPoints,
    todaySpendCount,
    todayRechargePoints,
    todayRechargeCount,
    filteredTransactions: scopedTransactions,
    todaySlots: [slotMap.dawn, slotMap.morning, slotMap.afternoon, slotMap.evening],
    pieSlices,
    pieTotalPoints,
  };
}
