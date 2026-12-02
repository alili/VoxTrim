import { SubscriptionTier } from '../../../src/types/cloud';
import {
  activateUserSubscription,
  buildEntitlementsForTier,
  ensureBillingTables,
  getUserSubscription,
} from './billing';

export interface RechargePackage {
  id: string;
  packageKind: 'asr_minutes' | 'points';
  name: string;
  amountFen: number;
  asrMinutes: number;
  points: number;
  bonusPoints: number;
  badge?: string;
}

export interface SubscriptionPlanItem {
  id: string;
  tier: Exclude<SubscriptionTier, 'free'>;
  billingCycle: 'month' | 'year';
  name: string;
  amountFen: number;
  monthlyGrantAsrMinutes: number;
  monthlyGrantPoints: number;
  badge?: string;
}

export const RECHARGE_PACKAGES: RechargePackage[] = [
  {
    id: 'asr_2h',
    packageKind: 'asr_minutes',
    name: '2 小时转录包（赠 400 声望）',
    amountFen: 2900,
    asrMinutes: 120,
    points: 400,
    bonusPoints: 400,
    badge: '含 2h AI 配套',
  },
  {
    id: 'asr_5h',
    packageKind: 'asr_minutes',
    name: '5 小时转录包（赠 1,000 声望）',
    amountFen: 6900,
    asrMinutes: 300,
    points: 1000,
    bonusPoints: 1000,
    badge: '省 5% · 赠千点',
  },
  {
    id: 'asr_10h',
    packageKind: 'asr_minutes',
    name: '10 小时转录包（赠 2,000 声望）',
    amountFen: 13900,
    asrMinutes: 600,
    points: 2000,
    bonusPoints: 2000,
    badge: '高频推荐',
  },
  {
    id: 'pack_10',
    packageKind: 'points',
    name: 'AI 声望包 1,000 点',
    amountFen: 1000,
    asrMinutes: 0,
    points: 1000,
    bonusPoints: 0,
  },
  {
    id: 'pack_30',
    packageKind: 'points',
    name: 'AI 声望包 3,200 点',
    amountFen: 3000,
    asrMinutes: 0,
    points: 3200,
    bonusPoints: 200,
    badge: '多送 7%',
  },
  {
    id: 'pack_100',
    packageKind: 'points',
    name: 'AI 声望包 11,000 点',
    amountFen: 10000,
    asrMinutes: 0,
    points: 11000,
    bonusPoints: 1000,
    badge: '多送 10%',
  },
];

export const SUBSCRIPTION_PLANS: SubscriptionPlanItem[] = [
  {
    id: 'sub_pro_month',
    tier: 'pro',
    billingCycle: 'month',
    name: 'Pro 创作版（月付）',
    amountFen: 4900,
    monthlyGrantAsrMinutes: 180,
    monthlyGrantPoints: 600,
  },
  {
    id: 'sub_pro_year',
    tier: 'pro',
    billingCycle: 'year',
    name: 'Pro 创作版（年付）',
    amountFen: 49900,
    monthlyGrantAsrMinutes: 180,
    monthlyGrantPoints: 600,
    badge: '立省 15%',
  },
  {
    id: 'sub_studio_month',
    tier: 'studio',
    billingCycle: 'month',
    name: 'Ultra 专业版（月付）',
    amountFen: 12800,
    monthlyGrantAsrMinutes: 360,
    monthlyGrantPoints: 1800,
    badge: '6h 转录 + BYOK',
  },
  {
    id: 'sub_studio_year',
    tier: 'studio',
    billingCycle: 'year',
    name: 'Ultra 专业版（年付）',
    amountFen: 128800,
    monthlyGrantAsrMinutes: 360,
    monthlyGrantPoints: 1800,
    badge: '立省 16% + BYOK',
  },
];

export const WELCOME_BONUS_POINTS = 100;
export const WELCOME_BONUS_ASR_MINUTES = 30;

export interface UserWallet {
  userId: string;
  balancePoints: number;
  monthlyGrantPoints: number;
  monthlyGrantExpiresAt: string;
  bonusPoints: number;
  rechargedPoints: number;
  frozenPoints: number;
  balanceAsrMinutes: number;
  monthlyGrantAsrMinutes: number;
  bonusAsrMinutes: number;
  rechargedAsrMinutes: number;
  frozenAsrMinutes: number;
  totalSpentAsrMinutes: number;
  totalRechargedPoints: number;
  totalRechargedFen: number;
  totalSpentPoints: number;
  updatedAt: string;
}

export interface PointTransactionItem {
  id: string;
  userId: string;
  txType: 'bonus' | 'recharge' | 'spend' | 'adjust';
  pointsDelta: number;
  asrMinutesDelta: number;
  balanceAfter: number;
  amountFen: number;
  relatedId: string;
  feature: string;
  description: string;
  createdAt: string;
  projectName?: string;
}

export interface WechatPayOrderItem {
  outTradeNo: string;
  userId: string;
  packageId: string;
  orderType: 'points_pack' | 'subscription';
  subscriptionTier: string;
  billingCycle: string;
  amountFen: number;
  points: number;
  asrMinutes: number;
  status: 'pending' | 'paid' | 'closed' | 'failed';
  codeUrl: string;
  transactionId: string;
  paidAt: string;
  createdAt: string;
  updatedAt: string;
}

function generateId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

export async function ensurePointsTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_wallets (
        user_id TEXT PRIMARY KEY,
        balance_points INTEGER NOT NULL DEFAULT 0,
        monthly_grant_points INTEGER NOT NULL DEFAULT 0,
        monthly_grant_expires_at TEXT DEFAULT '',
        bonus_points INTEGER NOT NULL DEFAULT 0,
        recharged_points INTEGER NOT NULL DEFAULT 0,
        frozen_points INTEGER NOT NULL DEFAULT 0,
        total_recharged_points INTEGER NOT NULL DEFAULT 0,
        total_recharged_fen INTEGER NOT NULL DEFAULT 0,
        total_spent_points INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS wechat_pay_orders (
        out_trade_no TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        package_id TEXT NOT NULL,
        order_type TEXT NOT NULL DEFAULT 'points_pack',
        subscription_tier TEXT DEFAULT '',
        billing_cycle TEXT DEFAULT '',
        amount_fen INTEGER NOT NULL,
        points INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        code_url TEXT DEFAULT '',
        transaction_id TEXT DEFAULT '',
        paid_at TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_wechat_pay_orders_user ON wechat_pay_orders(user_id, created_at DESC)`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS point_transactions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        tx_type TEXT NOT NULL,
        points_delta INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        amount_fen INTEGER NOT NULL DEFAULT 0,
        related_id TEXT DEFAULT '',
        feature TEXT DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_point_tx_user ON point_transactions(user_id, created_at DESC)`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_point_tx_created ON point_transactions(created_at DESC)`
    ),
  ]);

  const alterStmts = [
    `ALTER TABLE user_wallets ADD COLUMN monthly_grant_points INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN monthly_grant_expires_at TEXT DEFAULT ''`,
    `ALTER TABLE user_wallets ADD COLUMN bonus_points INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN recharged_points INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN frozen_points INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN balance_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN monthly_grant_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN bonus_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN recharged_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN frozen_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE user_wallets ADD COLUMN total_spent_asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'points_pack'`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN subscription_tier TEXT DEFAULT ''`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN billing_cycle TEXT DEFAULT ''`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN asr_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE point_transactions ADD COLUMN asr_minutes_delta INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ai_request_logs ADD COLUMN user_id TEXT DEFAULT ''`,
    `ALTER TABLE ai_request_logs ADD COLUMN points_spent INTEGER NOT NULL DEFAULT 0`,
  ];
  for (const sql of alterStmts) {
    await db.prepare(sql).run().catch(() => {});
  }

  // 兼容老钱包记录：若 sub-buckets 全为 0 但 balance_points > 0，则迁入 recharged_points
  await db
    .prepare(
      `UPDATE user_wallets
       SET recharged_points = balance_points
       WHERE balance_points > 0
         AND monthly_grant_points = 0
         AND bonus_points = 0
         AND recharged_points = 0`
    )
    .run()
    .catch(() => {});

  await ensureBillingTables(db);
}

export function mapWalletRow(row: Record<string, unknown>): UserWallet {
  const monthlyGrantPoints = Math.max(0, Number(row.monthly_grant_points || 0));
  const bonusPoints = Math.max(0, Number(row.bonus_points || 0));
  const rechargedPoints = Math.max(0, Number(row.recharged_points || 0));
  const frozenPoints = Math.max(0, Number(row.frozen_points || 0));
  const rawBalance = Number(row.balance_points || 0);
  const computedAvailable = Math.max(
    0,
    monthlyGrantPoints + bonusPoints + rechargedPoints - frozenPoints
  );
  const balancePoints =
    monthlyGrantPoints + bonusPoints + rechargedPoints > 0
      ? computedAvailable
      : Math.max(0, rawBalance - frozenPoints);

  const monthlyGrantAsrMinutes = Math.max(0, Number(row.monthly_grant_asr_minutes || 0));
  const bonusAsrMinutes = Math.max(0, Number(row.bonus_asr_minutes || 0));
  const rechargedAsrMinutes = Math.max(0, Number(row.recharged_asr_minutes || 0));
  const frozenAsrMinutes = Math.max(0, Number(row.frozen_asr_minutes || 0));
  const rawAsrBalance = Number(row.balance_asr_minutes || 0);
  const computedAsrAvail = Math.max(
    0,
    monthlyGrantAsrMinutes + bonusAsrMinutes + rechargedAsrMinutes - frozenAsrMinutes
  );
  const balanceAsrMinutes =
    monthlyGrantAsrMinutes + bonusAsrMinutes + rechargedAsrMinutes > 0
      ? computedAsrAvail
      : Math.max(0, rawAsrBalance - frozenAsrMinutes);

  return {
    userId: String(row.user_id),
    balancePoints,
    monthlyGrantPoints,
    monthlyGrantExpiresAt: String(row.monthly_grant_expires_at || ''),
    bonusPoints,
    rechargedPoints,
    frozenPoints,
    balanceAsrMinutes,
    monthlyGrantAsrMinutes,
    bonusAsrMinutes,
    rechargedAsrMinutes,
    frozenAsrMinutes,
    totalSpentAsrMinutes: Number(row.total_spent_asr_minutes || 0),
    totalRechargedPoints: Number(row.total_recharged_points || 0),
    totalRechargedFen: Number(row.total_recharged_fen || 0),
    totalSpentPoints: Number(row.total_spent_points || 0),
    updatedAt: String(row.updated_at || ''),
  };
}

export function mapTransactionRow(row: Record<string, unknown>): PointTransactionItem {
  const txType = String(row.tx_type || 'spend');
  const rawProject = String(row.log_project_name || row.project_name || '').trim();
  return {
    id: String(row.id),
    userId: String(row.user_id),
    txType:
      txType === 'bonus' || txType === 'recharge' || txType === 'adjust' ? txType : 'spend',
    pointsDelta: Number(row.points_delta || 0),
    asrMinutesDelta: Number(row.asr_minutes_delta || 0),
    balanceAfter: Number(row.balance_after || 0),
    amountFen: Number(row.amount_fen || 0),
    relatedId: String(row.related_id || ''),
    feature: String(row.feature || ''),
    description: String(row.description || ''),
    createdAt: String(row.created_at || ''),
    ...(rawProject ? { projectName: rawProject } : {}),
  };
}

export function mapOrderRow(row: Record<string, unknown>): WechatPayOrderItem {
  const status = String(row.status || 'pending');
  return {
    outTradeNo: String(row.out_trade_no),
    userId: String(row.user_id),
    packageId: String(row.package_id),
    orderType: row.order_type === 'subscription' ? 'subscription' : 'points_pack',
    subscriptionTier: String(row.subscription_tier || ''),
    billingCycle: String(row.billing_cycle || ''),
    amountFen: Number(row.amount_fen || 0),
    points: Number(row.points || 0),
    asrMinutes: Number(row.asr_minutes || 0),
    status:
      status === 'paid' || status === 'closed' || status === 'failed' ? status : 'pending',
    codeUrl: String(row.code_url || ''),
    transactionId: String(row.transaction_id || ''),
    paidAt: String(row.paid_at || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function getMonthKeyAndEndIso(nowMs = Date.now()): { monthKey: string; expiresAtIso: string } {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const end = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0) - 1);
  return { monthKey, expiresAtIso: end.toISOString() };
}

async function releaseExpiredTicketsForUser(db: D1Database, userId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const { results } = await db
    .prepare(
      `SELECT id, frozen_points, frozen_minutes FROM asr_billing_tickets
       WHERE user_id = ? AND status = 'reserved' AND expires_at < ?`
    )
    .bind(userId, nowIso)
    .all<{ id: string; frozen_points: number; frozen_minutes?: number }>()
    .catch(() => ({ results: [] as Array<{ id: string; frozen_points: number; frozen_minutes?: number }> }));

  const expired = results || [];
  if (expired.length === 0) return;

  let totalToReleasePts = 0;
  let totalToReleaseMin = 0;
  for (const t of expired) {
    totalToReleasePts += Math.max(0, Number(t.frozen_points || 0));
    totalToReleaseMin += Math.max(0, Number(t.frozen_minutes || 0));
  }
  const stmts: D1PreparedStatement[] = expired.map((t) =>
    db
      .prepare(
        `UPDATE asr_billing_tickets
         SET status = 'expired', settled_at = ?
         WHERE id = ? AND status = 'reserved'`
      )
      .bind(nowIso, t.id)
  );
  if (totalToReleasePts > 0 || totalToReleaseMin > 0) {
    stmts.push(
      db
        .prepare(
          `UPDATE user_wallets
           SET frozen_points = MAX(0, frozen_points - ?),
               balance_points = MAX(0, monthly_grant_points + bonus_points + recharged_points - MAX(0, frozen_points - ?)),
               frozen_asr_minutes = MAX(0, frozen_asr_minutes - ?),
               balance_asr_minutes = MAX(0, monthly_grant_asr_minutes + bonus_asr_minutes + recharged_asr_minutes - MAX(0, frozen_asr_minutes - ?)),
               updated_at = ?
           WHERE user_id = ?`
        )
        .bind(totalToReleasePts, totalToReleasePts, totalToReleaseMin, totalToReleaseMin, nowIso, userId)
    );
  }
  await db.batch(stmts).catch(() => {});
}

export async function ensureUserWallet(db: D1Database, userId: string): Promise<UserWallet> {
  await ensurePointsTables(db);
  const existing = await db
    .prepare('SELECT * FROM user_wallets WHERE user_id = ?')
    .bind(userId)
    .first<Record<string, unknown>>();

  const nowIso = new Date().toISOString();
  if (!existing) {
    const txId = generateId('ptx');
    await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO user_wallets
           (user_id, balance_points, monthly_grant_points, monthly_grant_expires_at, bonus_points, recharged_points, frozen_points, balance_asr_minutes, monthly_grant_asr_minutes, bonus_asr_minutes, recharged_asr_minutes, frozen_asr_minutes, total_spent_asr_minutes, total_recharged_points, total_recharged_fen, total_spent_points, updated_at)
           VALUES (?, ?, 0, '', ?, 0, 0, ?, 0, ?, 0, 0, 0, 0, 0, 0, ?)`
        )
        .bind(
          userId,
          WELCOME_BONUS_POINTS,
          WELCOME_BONUS_POINTS,
          WELCOME_BONUS_ASR_MINUTES,
          WELCOME_BONUS_ASR_MINUTES,
          nowIso
        ),
      db
        .prepare(
          `INSERT INTO point_transactions
           (id, user_id, tx_type, points_delta, asr_minutes_delta, balance_after, amount_fen, related_id, feature, description, created_at)
           VALUES (?, ?, 'bonus', ?, ?, ?, 0, '', '', '新用户注册体验：30 分钟云端转录 + 100 AI 声望', ?)`
        )
        .bind(
          txId,
          userId,
          WELCOME_BONUS_POINTS,
          WELCOME_BONUS_ASR_MINUTES,
          WELCOME_BONUS_POINTS,
          nowIso
        ),
    ]);
  } else {
    // 清理过期冻结票据
    await releaseExpiredTicketsForUser(db, userId);

    // 清理已过期的月度赠点与月度转录时长
    const exp = String(existing.monthly_grant_expires_at || '');
    const monthlyPts = Number(existing.monthly_grant_points || 0);
    const monthlyMin = Number(existing.monthly_grant_asr_minutes || 0);
    if ((monthlyPts > 0 || monthlyMin > 0) && exp && Date.parse(exp) < Date.now()) {
      await db
        .prepare(
          `UPDATE user_wallets
           SET monthly_grant_points = 0,
               monthly_grant_asr_minutes = 0,
               monthly_grant_expires_at = '',
               balance_points = MAX(0, bonus_points + recharged_points - frozen_points),
               balance_asr_minutes = MAX(0, bonus_asr_minutes + recharged_asr_minutes - frozen_asr_minutes),
               updated_at = ?
           WHERE user_id = ?`
        )
        .bind(nowIso, userId)
        .run()
        .catch(() => {});
    }
  }

  // 检查是否需要为有效 Pro / Studio / Dev 订阅发放周期（Dev 为每日 100,000 声望，其余为每月）转录时长与 AI 声望
  const sub = await getUserSubscription(db, userId);
  if (sub.tier !== 'free' && sub.status === 'active') {
    const isDevDaily = sub.tier === 'dev';
    const { monthKey, expiresAtIso: monthExpiresAtIso } = getMonthKeyAndEndIso();
    const bjNow = new Date(Date.now() + 8 * 3600 * 1000);
    const dayKey = bjNow.toISOString().slice(0, 10);
    const dayExpiresAtIso = new Date(
      Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate(), 15, 59, 59, 999)
    ).toISOString();
    const grantKey = isDevDaily ? dayKey : monthKey;
    const expiresAtIso = isDevDaily ? dayExpiresAtIso : monthExpiresAtIso;
    if (sub.lastGrantMonth !== grantKey) {
      const ent = buildEntitlementsForTier(sub.tier);
      const grantPoints = isDevDaily ? 100_000 : ent.monthlyGrantPoints;
      const grantMinutes = ent.monthlyGrantAsrMinutes;
      if (grantPoints > 0 || grantMinutes > 0) {
        const curRow = await db
          .prepare('SELECT * FROM user_wallets WHERE user_id = ?')
          .bind(userId)
          .first<Record<string, unknown>>();
        const curWallet = curRow ? mapWalletRow(curRow) : null;
        const nextBalance =
          grantPoints +
          (curWallet?.bonusPoints ?? 0) +
          (curWallet?.rechargedPoints ?? 0) -
          (curWallet?.frozenPoints ?? 0);
        await db.batch([
          db
            .prepare(
              `UPDATE user_subscriptions SET last_grant_month = ?, updated_at = ? WHERE user_id = ?`
            )
            .bind(grantKey, nowIso, userId),
          db
            .prepare(
              `UPDATE user_wallets
               SET monthly_grant_points = ?,
                   monthly_grant_asr_minutes = ?,
                   monthly_grant_expires_at = ?,
                   balance_points = MAX(0, ? + bonus_points + recharged_points - frozen_points),
                   balance_asr_minutes = MAX(0, ? + bonus_asr_minutes + recharged_asr_minutes - frozen_asr_minutes),
                   updated_at = ?
               WHERE user_id = ?`
            )
            .bind(grantPoints, grantMinutes, expiresAtIso, grantPoints, grantMinutes, nowIso, userId),
          db
            .prepare(
              `INSERT INTO point_transactions
               (id, user_id, tx_type, points_delta, asr_minutes_delta, balance_after, amount_fen, related_id, feature, description, created_at)
               VALUES (?, ?, 'bonus', ?, ?, ?, 0, ?, '', ?, ?)`
            )
            .bind(
              generateId('ptx'),
              userId,
              grantPoints,
              grantMinutes,
              Math.max(0, nextBalance),
              grantKey,
              isDevDaily
                ? `Dev 会员 ${dayKey} 每日赠送：${grantPoints.toLocaleString()} AI 声望`
                : `${sub.tier === 'studio' ? 'Ultra' : 'Pro'} 会员 ${monthKey} 月度赠送：${grantMinutes} 分钟转录 + ${grantPoints} 声望`,
              nowIso
            ),
        ]);
      }
    }
  }

  const created = await db
    .prepare('SELECT * FROM user_wallets WHERE user_id = ?')
    .bind(userId)
    .first<Record<string, unknown>>();

  return created
    ? mapWalletRow(created)
    : {
        userId,
        balancePoints: WELCOME_BONUS_POINTS,
        monthlyGrantPoints: 0,
        monthlyGrantExpiresAt: '',
        bonusPoints: WELCOME_BONUS_POINTS,
        rechargedPoints: 0,
        frozenPoints: 0,
        balanceAsrMinutes: WELCOME_BONUS_ASR_MINUTES,
        monthlyGrantAsrMinutes: 0,
        bonusAsrMinutes: WELCOME_BONUS_ASR_MINUTES,
        rechargedAsrMinutes: 0,
        frozenAsrMinutes: 0,
        totalSpentAsrMinutes: 0,
        totalRechargedPoints: 0,
        totalRechargedFen: 0,
        totalSpentPoints: 0,
        updatedAt: nowIso,
      };
}

export async function freezeUserPoints(
  db: D1Database,
  userId: string,
  points: number
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, userId);
  const freeze = Math.max(0, Math.round(points));
  if (freeze === 0) return wallet;
  if (wallet.balancePoints < freeze) {
    throw new Error(`声望余额不足：需预冻 ${freeze} 声望，当前可用 ${wallet.balancePoints} 声望`);
  }
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE user_wallets
       SET frozen_points = frozen_points + ?,
           balance_points = MAX(0, monthly_grant_points + bonus_points + recharged_points - (frozen_points + ?)),
           updated_at = ?
       WHERE user_id = ?`
    )
    .bind(freeze, freeze, nowIso, userId)
    .run();
  return ensureUserWallet(db, userId);
}

export async function releaseFrozenPoints(
  db: D1Database,
  userId: string,
  points: number
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, userId);
  const release = Math.max(0, Math.round(points));
  if (release === 0) return wallet;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE user_wallets
       SET frozen_points = MAX(0, frozen_points - ?),
           balance_points = MAX(0, monthly_grant_points + bonus_points + recharged_points - MAX(0, frozen_points - ?)),
           updated_at = ?
       WHERE user_id = ?`
    )
    .bind(release, release, nowIso, userId)
    .run();
  return ensureUserWallet(db, userId);
}

export async function freezeUserAsrMinutes(
  db: D1Database,
  userId: string,
  minutes: number
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, userId);
  const freeze = Math.max(0, Math.round(minutes));
  if (freeze === 0) return wallet;
  if (wallet.balanceAsrMinutes < freeze) {
    throw new Error(`云端转录时长不足：需预冻 ${freeze} 分钟，当前可用 ${wallet.balanceAsrMinutes} 分钟`);
  }
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE user_wallets
       SET frozen_asr_minutes = frozen_asr_minutes + ?,
           balance_asr_minutes = MAX(0, monthly_grant_asr_minutes + bonus_asr_minutes + recharged_asr_minutes - (frozen_asr_minutes + ?)),
           updated_at = ?
       WHERE user_id = ?`
    )
    .bind(freeze, freeze, nowIso, userId)
    .run();
  return ensureUserWallet(db, userId);
}

export async function releaseFrozenAsrMinutes(
  db: D1Database,
  userId: string,
  minutes: number
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, userId);
  const release = Math.max(0, Math.round(minutes));
  if (release === 0) return wallet;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE user_wallets
       SET frozen_asr_minutes = MAX(0, frozen_asr_minutes - ?),
           balance_asr_minutes = MAX(0, monthly_grant_asr_minutes + bonus_asr_minutes + recharged_asr_minutes - MAX(0, frozen_asr_minutes - ?)),
           updated_at = ?
       WHERE user_id = ?`
    )
    .bind(release, release, nowIso, userId)
    .run();
  return ensureUserWallet(db, userId);
}

export async function spendUserAsrMinutes(
  db: D1Database,
  params: {
    userId: string;
    minutes: number;
    frozenToRelease?: number;
    relatedId?: string;
    feature?: string;
    description: string;
  }
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, params.userId);
  const deduct = Math.max(0, Math.round(params.minutes));
  const release = Math.max(0, Math.round(params.frozenToRelease || 0));
  if (deduct === 0 && release === 0) return wallet;

  let rem = deduct;
  const fromMonthly = Math.min(wallet.monthlyGrantAsrMinutes, rem);
  rem -= fromMonthly;
  const fromBonus = Math.min(wallet.bonusAsrMinutes, rem);
  rem -= fromBonus;
  const fromRecharged = Math.min(wallet.rechargedAsrMinutes, rem);
  rem -= fromRecharged;

  const actualDeduct = fromMonthly + fromBonus + fromRecharged;
  const nextMonthly = wallet.monthlyGrantAsrMinutes - fromMonthly;
  const nextBonus = wallet.bonusAsrMinutes - fromBonus;
  const nextRecharged = wallet.rechargedAsrMinutes - fromRecharged;
  const nextFrozen = Math.max(0, wallet.frozenAsrMinutes - release);
  const nextBalance = Math.max(0, nextMonthly + nextBonus + nextRecharged - nextFrozen);

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE user_wallets
         SET monthly_grant_asr_minutes = ?,
             bonus_asr_minutes = ?,
             recharged_asr_minutes = ?,
             frozen_asr_minutes = ?,
             balance_asr_minutes = ?,
             total_spent_asr_minutes = total_spent_asr_minutes + ?,
             updated_at = ?
         WHERE user_id = ?`
      )
      .bind(
        nextMonthly,
        nextBonus,
        nextRecharged,
        nextFrozen,
        nextBalance,
        actualDeduct,
        nowIso,
        params.userId
      ),
  ];

  if (actualDeduct > 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO point_transactions
           (id, user_id, tx_type, points_delta, asr_minutes_delta, balance_after, amount_fen, related_id, feature, description, created_at)
           VALUES (?, ?, 'spend', 0, ?, ?, 0, ?, ?, ?, ?)`
        )
        .bind(
          generateId('ptx'),
          params.userId,
          -actualDeduct,
          wallet.balancePoints,
          params.relatedId || '',
          params.feature || '',
          params.description.slice(0, 200),
          nowIso
        )
    );
  }

  await db.batch(stmts);
  return ensureUserWallet(db, params.userId);
}

export async function creditRechargeOrder(
  db: D1Database,
  params: { outTradeNo: string; transactionId?: string; paidAt?: string }
): Promise<{ order: WechatPayOrderItem; wallet: UserWallet } | null> {
  const orderRow = await db
    .prepare('SELECT * FROM wechat_pay_orders WHERE out_trade_no = ?')
    .bind(params.outTradeNo)
    .first<Record<string, unknown>>();
  if (!orderRow) return null;

  const currentOrder = mapOrderRow(orderRow);
  const wallet = await ensureUserWallet(db, currentOrder.userId);
  if (currentOrder.status === 'paid') {
    return { order: currentOrder, wallet };
  }

  const nowIso = new Date().toISOString();
  const paidAt = params.paidAt || nowIso;
  const transactionId = params.transactionId || currentOrder.transactionId || '';

  const updateRes = await db
    .prepare(
      `UPDATE wechat_pay_orders
       SET status = 'paid', transaction_id = ?, paid_at = ?, updated_at = ?
       WHERE out_trade_no = ? AND status != 'paid'`
    )
    .bind(transactionId, paidAt, nowIso, currentOrder.outTradeNo)
    .run();

  if (updateRes.meta.changes > 0) {
    if (currentOrder.orderType === 'subscription') {
      const targetTier =
        currentOrder.subscriptionTier === 'studio' ? 'studio' : 'pro';
      const cycle = currentOrder.billingCycle === 'year' ? 'year' : 'month';
      await activateUserSubscription(db, {
        userId: currentOrder.userId,
        tier: targetTier,
        billingCycle: cycle,
      });
      // 记一笔订阅开通流水（月度赠点由 ensureUserWallet 自动发放并记入 bonus 流水）
      await db
        .prepare(
          `INSERT INTO point_transactions
           (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
           VALUES (?, ?, 'recharge', 0, ?, ?, ?, '', ?, ?)`
        )
        .bind(
          generateId('ptx'),
          currentOrder.userId,
          wallet.balancePoints,
          currentOrder.amountFen,
          currentOrder.outTradeNo,
          `开通 ${targetTier === 'studio' ? 'Ultra 专业版' : 'Pro 创作版'}（${cycle === 'year' ? '年付' : '月付'}）`,
          nowIso
        )
        .run();
    } else {
      const pkg = RECHARGE_PACKAGES.find((p) => p.id === currentOrder.packageId);
      const addedMinutes = Math.max(0, currentOrder.asrMinutes || pkg?.asrMinutes || 0);
      const addedPoints = Math.max(0, currentOrder.points || pkg?.points || 0);
      const newBalance = wallet.balancePoints + addedPoints;

      if (addedMinutes > 0) {
        const desc = pkg
          ? `微信支付购买：${pkg.name}`
          : `微信支付购买 ${addedMinutes} 分钟云端转录${addedPoints > 0 ? `（赠 ${addedPoints} 声望）` : ''}`;
        await db.batch([
          db
            .prepare(
              `UPDATE user_wallets
               SET recharged_asr_minutes = recharged_asr_minutes + ?,
                   balance_asr_minutes = MAX(0, monthly_grant_asr_minutes + bonus_asr_minutes + (recharged_asr_minutes + ?) - frozen_asr_minutes),
                   bonus_points = bonus_points + ?,
                   balance_points = MAX(0, monthly_grant_points + (bonus_points + ?) + recharged_points - frozen_points),
                   total_recharged_points = total_recharged_points + ?,
                   total_recharged_fen = total_recharged_fen + ?,
                   updated_at = ?
               WHERE user_id = ?`
            )
            .bind(
              addedMinutes,
              addedMinutes,
              addedPoints,
              addedPoints,
              addedPoints,
              currentOrder.amountFen,
              nowIso,
              currentOrder.userId
            ),
          db
            .prepare(
              `INSERT INTO point_transactions
               (id, user_id, tx_type, points_delta, asr_minutes_delta, balance_after, amount_fen, related_id, feature, description, created_at)
               VALUES (?, ?, 'recharge', ?, ?, ?, ?, ?, '', ?, ?)`
            )
            .bind(
              generateId('ptx'),
              currentOrder.userId,
              addedPoints,
              addedMinutes,
              newBalance,
              currentOrder.amountFen,
              currentOrder.outTradeNo,
              desc,
              nowIso
            ),
        ]);
      } else {
        const desc = pkg
          ? `微信支付充值：${pkg.name}`
          : `微信支付充值 ${addedPoints} 声望`;

        await db.batch([
          db
            .prepare(
              `UPDATE user_wallets
               SET recharged_points = recharged_points + ?,
                   balance_points = MAX(0, monthly_grant_points + bonus_points + (recharged_points + ?) - frozen_points),
                   total_recharged_points = total_recharged_points + ?,
                   total_recharged_fen = total_recharged_fen + ?,
                   updated_at = ?
               WHERE user_id = ?`
            )
            .bind(
              addedPoints,
              addedPoints,
              addedPoints,
              currentOrder.amountFen,
              nowIso,
              currentOrder.userId
            ),
          db
            .prepare(
              `INSERT INTO point_transactions
               (id, user_id, tx_type, points_delta, asr_minutes_delta, balance_after, amount_fen, related_id, feature, description, created_at)
               VALUES (?, ?, 'recharge', ?, 0, ?, ?, ?, '', ?, ?)`
            )
            .bind(
              generateId('ptx'),
              currentOrder.userId,
              addedPoints,
              newBalance,
              currentOrder.amountFen,
              currentOrder.outTradeNo,
              desc,
              nowIso
            ),
        ]);
      }
    }
  }

  const [freshOrderRow, freshWallet] = await Promise.all([
    db
      .prepare('SELECT * FROM wechat_pay_orders WHERE out_trade_no = ?')
      .bind(currentOrder.outTradeNo)
      .first<Record<string, unknown>>(),
    ensureUserWallet(db, currentOrder.userId),
  ]);

  return {
    order: freshOrderRow
      ? mapOrderRow(freshOrderRow)
      : { ...currentOrder, status: 'paid', transactionId, paidAt },
    wallet: freshWallet,
  };
}

export async function spendUserPoints(
  db: D1Database,
  params: {
    userId: string;
    points: number;
    frozenToRelease?: number;
    relatedId?: string;
    feature?: string;
    description: string;
  }
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, params.userId);
  const deduct = Math.max(0, Math.round(params.points));
  const release = Math.max(0, Math.round(params.frozenToRelease || 0));
  if (deduct === 0 && release === 0) return wallet;

  let rem = deduct;
  const fromMonthly = Math.min(wallet.monthlyGrantPoints, rem);
  rem -= fromMonthly;
  const fromBonus = Math.min(wallet.bonusPoints, rem);
  rem -= fromBonus;
  const fromRecharged = Math.min(wallet.rechargedPoints, rem);
  rem -= fromRecharged;

  const actualDeduct = fromMonthly + fromBonus + fromRecharged;
  const nextMonthly = wallet.monthlyGrantPoints - fromMonthly;
  const nextBonus = wallet.bonusPoints - fromBonus;
  const nextRecharged = wallet.rechargedPoints - fromRecharged;
  const nextFrozen = Math.max(0, wallet.frozenPoints - release);
  const nextBalance = Math.max(0, nextMonthly + nextBonus + nextRecharged - nextFrozen);

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE user_wallets
         SET monthly_grant_points = ?,
             bonus_points = ?,
             recharged_points = ?,
             frozen_points = ?,
             balance_points = ?,
             total_spent_points = total_spent_points + ?,
             updated_at = ?
         WHERE user_id = ?`
      )
      .bind(
        nextMonthly,
        nextBonus,
        nextRecharged,
        nextFrozen,
        nextBalance,
        actualDeduct,
        nowIso,
        params.userId
      ),
  ];

  if (actualDeduct > 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO point_transactions
           (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
           VALUES (?, ?, 'spend', ?, ?, 0, ?, ?, ?, ?)`
        )
        .bind(
          generateId('ptx'),
          params.userId,
          -actualDeduct,
          nextBalance,
          params.relatedId || '',
          params.feature || '',
          params.description.slice(0, 200),
          nowIso
        )
    );
  }

  await db.batch(stmts);
  return ensureUserWallet(db, params.userId);
}

export async function adjustUserPoints(
  db: D1Database,
  params: { userId: string; pointsDelta: number; description: string }
): Promise<UserWallet> {
  const wallet = await ensureUserWallet(db, params.userId);
  const delta = Math.round(params.pointsDelta);
  if (delta === 0) {
    throw new Error('调整声望不能为 0');
  }

  let nextMonthly = wallet.monthlyGrantPoints;
  let nextBonus = wallet.bonusPoints;
  let nextRecharged = wallet.rechargedPoints;

  if (delta > 0) {
    nextRecharged += delta;
  } else {
    let rem = Math.abs(delta);
    const totalAvail = nextMonthly + nextBonus + nextRecharged - wallet.frozenPoints;
    if (totalAvail < rem) {
      throw new Error(`扣减后余额不能为负数（当前可用 ${wallet.balancePoints} 声望）`);
    }
    const dM = Math.min(nextMonthly, rem);
    nextMonthly -= dM;
    rem -= dM;
    const dB = Math.min(nextBonus, rem);
    nextBonus -= dB;
    rem -= dB;
    nextRecharged = Math.max(0, nextRecharged - rem);
  }

  const nextBalance = Math.max(
    0,
    nextMonthly + nextBonus + nextRecharged - wallet.frozenPoints
  );
  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `UPDATE user_wallets
         SET monthly_grant_points = ?,
             bonus_points = ?,
             recharged_points = ?,
             balance_points = ?,
             updated_at = ?
         WHERE user_id = ?`
      )
      .bind(nextMonthly, nextBonus, nextRecharged, nextBalance, nowIso, params.userId),
    db
      .prepare(
        `INSERT INTO point_transactions
         (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
         VALUES (?, ?, 'adjust', ?, ?, 0, '', '', ?, ?)`
      )
      .bind(
        generateId('ptx'),
        params.userId,
        delta,
        nextBalance,
        (params.description || (delta > 0 ? '管理员手动增加声望' : '管理员手动扣减声望')).slice(0, 200),
        nowIso
      ),
  ]);

  return ensureUserWallet(db, params.userId);
}
