import { SubscriptionTier } from '../../../src/types/cloud';
import {
  activateUserSubscription,
  buildEntitlementsForTier,
  ensureBillingTables,
  getUserSubscription,
} from './billing';

export interface RechargePackage {
  id: string;
  name: string;
  amountFen: number;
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
  monthlyGrantPoints: number;
  badge?: string;
}

export const RECHARGE_PACKAGES: RechargePackage[] = [
  {
    id: 'pack_10',
    name: '体验加油包 10,000 声点',
    amountFen: 1000,
    points: 10000,
    bonusPoints: 0,
  },
  {
    id: 'pack_30',
    name: '创作加油包 33,000 声点',
    amountFen: 3000,
    points: 33000,
    bonusPoints: 3000,
    badge: '多送 10%',
  },
  {
    id: 'pack_100',
    name: '专业加油包 120,000 声点',
    amountFen: 10000,
    points: 120000,
    bonusPoints: 20000,
    badge: '多送 20%',
  },
  {
    id: 'pack_300',
    name: '工作室大包 375,000 声点',
    amountFen: 30000,
    points: 375000,
    bonusPoints: 75000,
    badge: '多送 25%',
  },
];

export const SUBSCRIPTION_PLANS: SubscriptionPlanItem[] = [
  {
    id: 'sub_pro_month',
    tier: 'pro',
    billingCycle: 'month',
    name: 'Pro 创作版（月付）',
    amountFen: 3900,
    monthlyGrantPoints: 30000,
  },
  {
    id: 'sub_pro_year',
    tier: 'pro',
    billingCycle: 'year',
    name: 'Pro 创作版（年付）',
    amountFen: 32800,
    monthlyGrantPoints: 30000,
    badge: '立省 30%',
  },
  {
    id: 'sub_studio_month',
    tier: 'studio',
    billingCycle: 'month',
    name: 'Studio 工作室版（月付）',
    amountFen: 9900,
    monthlyGrantPoints: 100000,
    badge: '开放 BYOK + 9 折',
  },
  {
    id: 'sub_studio_year',
    tier: 'studio',
    billingCycle: 'year',
    name: 'Studio 工作室版（年付）',
    amountFen: 88800,
    monthlyGrantPoints: 100000,
    badge: '开放 BYOK + 9 折',
  },
];

export const WELCOME_BONUS_POINTS = 3000;

export interface UserWallet {
  userId: string;
  balancePoints: number;
  monthlyGrantPoints: number;
  monthlyGrantExpiresAt: string;
  bonusPoints: number;
  rechargedPoints: number;
  frozenPoints: number;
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
  balanceAfter: number;
  amountFen: number;
  relatedId: string;
  feature: string;
  description: string;
  createdAt: string;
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
    `ALTER TABLE wechat_pay_orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'points_pack'`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN subscription_tier TEXT DEFAULT ''`,
    `ALTER TABLE wechat_pay_orders ADD COLUMN billing_cycle TEXT DEFAULT ''`,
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

  return {
    userId: String(row.user_id),
    balancePoints,
    monthlyGrantPoints,
    monthlyGrantExpiresAt: String(row.monthly_grant_expires_at || ''),
    bonusPoints,
    rechargedPoints,
    frozenPoints,
    totalRechargedPoints: Number(row.total_recharged_points || 0),
    totalRechargedFen: Number(row.total_recharged_fen || 0),
    totalSpentPoints: Number(row.total_spent_points || 0),
    updatedAt: String(row.updated_at || ''),
  };
}

export function mapTransactionRow(row: Record<string, unknown>): PointTransactionItem {
  const txType = String(row.tx_type || 'spend');
  return {
    id: String(row.id),
    userId: String(row.user_id),
    txType:
      txType === 'bonus' || txType === 'recharge' || txType === 'adjust' ? txType : 'spend',
    pointsDelta: Number(row.points_delta || 0),
    balanceAfter: Number(row.balance_after || 0),
    amountFen: Number(row.amount_fen || 0),
    relatedId: String(row.related_id || ''),
    feature: String(row.feature || ''),
    description: String(row.description || ''),
    createdAt: String(row.created_at || ''),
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
      `SELECT id, frozen_points FROM asr_billing_tickets
       WHERE user_id = ? AND status = 'reserved' AND expires_at < ?`
    )
    .bind(userId, nowIso)
    .all<{ id: string; frozen_points: number }>()
    .catch(() => ({ results: [] as Array<{ id: string; frozen_points: number }> }));

  const expired = results || [];
  if (expired.length === 0) return;

  let totalToRelease = 0;
  for (const t of expired) {
    totalToRelease += Math.max(0, Number(t.frozen_points || 0));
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
  if (totalToRelease > 0) {
    stmts.push(
      db
        .prepare(
          `UPDATE user_wallets
           SET frozen_points = MAX(0, frozen_points - ?),
               balance_points = MAX(0, monthly_grant_points + bonus_points + recharged_points - MAX(0, frozen_points - ?)),
               updated_at = ?
           WHERE user_id = ?`
        )
        .bind(totalToRelease, totalToRelease, nowIso, userId)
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
           (user_id, balance_points, monthly_grant_points, monthly_grant_expires_at, bonus_points, recharged_points, frozen_points, total_recharged_points, total_recharged_fen, total_spent_points, updated_at)
           VALUES (?, ?, 0, '', ?, 0, 0, 0, 0, 0, ?)`
        )
        .bind(userId, WELCOME_BONUS_POINTS, WELCOME_BONUS_POINTS, nowIso),
      db
        .prepare(
          `INSERT INTO point_transactions
           (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
           VALUES (?, ?, 'bonus', ?, ?, 0, '', '', '新用户注册体验声点 (1000点=1元)', ?)`
        )
        .bind(txId, userId, WELCOME_BONUS_POINTS, WELCOME_BONUS_POINTS, nowIso),
    ]);
  } else {
    // 清理过期冻结票据
    await releaseExpiredTicketsForUser(db, userId);

    // 清理已过期的月度赠点
    const exp = String(existing.monthly_grant_expires_at || '');
    const monthlyPts = Number(existing.monthly_grant_points || 0);
    if (monthlyPts > 0 && exp && Date.parse(exp) < Date.now()) {
      await db
        .prepare(
          `UPDATE user_wallets
           SET monthly_grant_points = 0,
               monthly_grant_expires_at = '',
               balance_points = MAX(0, bonus_points + recharged_points - frozen_points),
               updated_at = ?
           WHERE user_id = ?`
        )
        .bind(nowIso, userId)
        .run()
        .catch(() => {});
    }
  }

  // 检查是否需要为有效 Pro / Studio 订阅发放当月赠点
  const sub = await getUserSubscription(db, userId);
  if (sub.tier !== 'free' && sub.status === 'active') {
    const { monthKey, expiresAtIso } = getMonthKeyAndEndIso();
    if (sub.lastGrantMonth !== monthKey) {
      const grantPoints = buildEntitlementsForTier(sub.tier).monthlyGrantPoints;
      if (grantPoints > 0) {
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
            .bind(monthKey, nowIso, userId),
          db
            .prepare(
              `UPDATE user_wallets
               SET monthly_grant_points = ?,
                   monthly_grant_expires_at = ?,
                   balance_points = MAX(0, ? + bonus_points + recharged_points - frozen_points),
                   updated_at = ?
               WHERE user_id = ?`
            )
            .bind(grantPoints, expiresAtIso, grantPoints, nowIso, userId),
          db
            .prepare(
              `INSERT INTO point_transactions
               (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
               VALUES (?, ?, 'bonus', ?, ?, 0, ?, '', ?, ?)`
            )
            .bind(
              generateId('ptx'),
              userId,
              grantPoints,
              Math.max(0, nextBalance),
              monthKey,
              `${sub.tier === 'studio' ? 'Studio' : 'Pro'} 会员 ${monthKey} 月度赠送声点`,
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
    throw new Error(`声点余额不足：需预冻 ${freeze} 点，当前可用 ${wallet.balancePoints} 点`);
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
          `开通 ${targetTier === 'studio' ? 'Studio 工作室版' : 'Pro 创作版'}（${cycle === 'year' ? '年付' : '月付'}）`,
          nowIso
        )
        .run();
    } else {
      const newBalance = wallet.balancePoints + currentOrder.points;
      const pkg = RECHARGE_PACKAGES.find((p) => p.id === currentOrder.packageId);
      const desc = pkg
        ? `微信支付充值：${pkg.name}`
        : `微信支付充值 ${currentOrder.points} 声点`;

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
            currentOrder.points,
            currentOrder.points,
            currentOrder.points,
            currentOrder.amountFen,
            nowIso,
            currentOrder.userId
          ),
        db
          .prepare(
            `INSERT INTO point_transactions
             (id, user_id, tx_type, points_delta, balance_after, amount_fen, related_id, feature, description, created_at)
             VALUES (?, ?, 'recharge', ?, ?, ?, ?, '', ?, ?)`
          )
          .bind(
            generateId('ptx'),
            currentOrder.userId,
            currentOrder.points,
            newBalance,
            currentOrder.amountFen,
            currentOrder.outTradeNo,
            desc,
            nowIso
          ),
      ]);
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
    throw new Error('调整声点不能为 0');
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
      throw new Error(`扣减后余额不能为负数（当前可用 ${wallet.balancePoints} 声点）`);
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
        (params.description || (delta > 0 ? '管理员手动增加声点' : '管理员手动扣减声点')).slice(0, 200),
        nowIso
      ),
  ]);

  return ensureUserWallet(db, params.userId);
}
