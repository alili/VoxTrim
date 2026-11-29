import { describe, expect, it } from 'vitest';
import type { PointTransaction } from '../engine/accountAuth';
import { analyzeWalletLedger, getTransactionTaskLabel } from '../engine/walletLedgerAnalytics';

function makeTx(overrides: Partial<PointTransaction>): PointTransaction {
  return {
    id: 'tx-1',
    userId: 'u-1',
    txType: 'spend',
    pointsDelta: -10,
    balanceAfter: 90,
    description: 'test',
    createdAt: '2026-11-26T09:30:00+08:00',
    ...overrides,
  };
}

describe('walletLedgerAnalytics', () => {
  const now = new Date('2026-11-26T16:25:00+08:00');

  it('separates spend and recharge views and aggregates today time slots', () => {
    const txs: PointTransaction[] = [
      makeTx({
        id: '1',
        txType: 'spend',
        feature: 'asr_transcribe',
        pointsDelta: -120,
        createdAt: '2026-11-26T09:15:00+08:00',
      }),
      makeTx({
        id: '2',
        txType: 'spend',
        feature: 'shownotes_generate',
        pointsDelta: -40,
        createdAt: '2026-11-26T14:20:00+08:00',
      }),
      makeTx({
        id: '3',
        txType: 'recharge',
        pointsDelta: 1000,
        description: '微信扫码充值',
        createdAt: '2026-11-26T10:00:00+08:00',
      }),
      makeTx({
        id: '4',
        txType: 'spend',
        feature: 'asr_transcribe',
        pointsDelta: -80,
        createdAt: '2026-11-25T21:00:00+08:00', // yesterday
      }),
    ];

    const spendToday = analyzeWalletLedger(txs, 'spend', 'today', now);
    expect(spendToday.todaySpendPoints).toBe(160);
    expect(spendToday.todaySpendCount).toBe(2);
    expect(spendToday.todayRechargePoints).toBe(1000);
    expect(spendToday.todayRechargeCount).toBe(1);
    expect(spendToday.filteredTransactions.map((t) => t.id)).toEqual(['1', '2']);
    expect(spendToday.todaySlots.find((s) => s.id === 'morning')?.points).toBe(120);
    expect(spendToday.todaySlots.find((s) => s.id === 'afternoon')?.points).toBe(40);
    expect(spendToday.pieSlices).toHaveLength(2);
    expect(spendToday.pieSlices[0].label).toBe('离线语音转写');
    expect(spendToday.pieSlices[0].percentage).toBe(75);
    expect(spendToday.pieSlices[1].label).toBe('Shownotes 生成');
    expect(spendToday.pieSlices[1].percentage).toBe(25);

    const rechargeToday = analyzeWalletLedger(txs, 'recharge', 'today', now);
    expect(rechargeToday.filteredTransactions.map((t) => t.id)).toEqual(['3']);
    expect(rechargeToday.pieSlices[0].label).toBe('微信充值购入');
    expect(rechargeToday.pieSlices[0].percentage).toBe(100);

    const spendAll = analyzeWalletLedger(txs, 'spend', 'all', now);
    expect(spendAll.filteredTransactions.map((t) => t.id)).toEqual(['1', '2', '4']);
    expect(spendAll.pieTotalPoints).toBe(240);
  });

  it('maps unknown descriptions to Chinese labels', () => {
    const tx = makeTx({ feature: '', description: '生成微信公众号图文' });
    expect(getTransactionTaskLabel(tx, 'spend')).toBe('公众号文章生成');
  });
});
