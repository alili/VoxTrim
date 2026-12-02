import {
  AiFeatureBillingRule,
  AiFeatureId,
  AiProviderId,
  SubscriptionTier,
  UserEntitlements,
} from '../../../src/types/cloud';
import { normalizeLegacy10xAiLogPoints } from './legacyBillingNormalization';

export { normalizeLegacy10xAiLogPoints };

export const DEFAULT_MARGIN_MULTIPLIER = 3.35;
export const POINTS_PER_CNY = 100;

export const ECONOMY_MODELS_BY_PROVIDER: Record<string, string[]> = {
  deepseek: ['deepseek-chat'],
  gemini: ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-4-hydrogen'],
  openai: ['gpt-4o-mini'],
};

export const DEFAULT_FEATURE_BILLING_RULES: AiFeatureBillingRule[] = [
  {
    feature: 'episode_plan_generate',
    displayName: 'AI 选题与访谈策划',
    billingMode: 'tokens',
    featureMultiplier: 1.15,
    asrPointsPerMin: 0,
    minPoints: 3,
    maxPointsCap: 120,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'asr_transcribe',
    displayName: '离线云端语音转写',
    billingMode: 'audio_minute',
    featureMultiplier: 1.0,
    asrPointsPerMin: 20,
    minPoints: 20,
    maxPointsCap: 6000,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'speaker_separation',
    displayName: '单文件说话人分离',
    billingMode: 'audio_minute',
    featureMultiplier: 1.0,
    asrPointsPerMin: 25,
    minPoints: 25,
    maxPointsCap: 9000,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_asr',
    displayName: '实时录制流式转写',
    billingMode: 'audio_minute',
    featureMultiplier: 1.0,
    asrPointsPerMin: 22,
    minPoints: 22,
    maxPointsCap: 7000,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_correction',
    displayName: '录制流式纠错',
    billingMode: 'tokens',
    featureMultiplier: 1.0,
    asrPointsPerMin: 0,
    minPoints: 1,
    maxPointsCap: 5,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_insight',
    displayName: '实时 AI 洞察',
    billingMode: 'tokens',
    featureMultiplier: 1.05,
    asrPointsPerMin: 0,
    minPoints: 1,
    maxPointsCap: 25,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_summary',
    displayName: '实时全场总结',
    billingMode: 'tokens',
    featureMultiplier: 1.1,
    asrPointsPerMin: 0,
    minPoints: 2,
    maxPointsCap: 80,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_minutes',
    displayName: '录制纪要分析',
    billingMode: 'tokens',
    featureMultiplier: 1.15,
    asrPointsPerMin: 0,
    minPoints: 3,
    maxPointsCap: 120,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'transcript_analysis',
    displayName: '文稿摘要与控场诊断',
    billingMode: 'tokens',
    featureMultiplier: 1.15,
    asrPointsPerMin: 0,
    minPoints: 3,
    maxPointsCap: 150,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'shownotes_generate',
    displayName: 'Shownotes 智能生成',
    billingMode: 'tokens',
    featureMultiplier: 1.2,
    asrPointsPerMin: 0,
    minPoints: 4,
    maxPointsCap: 180,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'wechat_article_generate',
    displayName: '公众号长文生成与排版',
    billingMode: 'tokens',
    featureMultiplier: 1.25,
    asrPointsPerMin: 0,
    minPoints: 5,
    maxPointsCap: 240,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
  {
    feature: 'live_speaker_analysis',
    displayName: '直播说话人分析',
    billingMode: 'tokens',
    featureMultiplier: 1.05,
    asrPointsPerMin: 0,
    minPoints: 1,
    maxPointsCap: 50,
    enabled: true,
    updatedAt: '2026-11-27T00:00:00Z',
  },
];

export interface UserSubscriptionRow {
  userId: string;
  tier: SubscriptionTier;
  billingCycle: 'none' | 'month' | 'year';
  status: 'active' | 'expired';
  currentPeriodStart: string;
  currentPeriodEnd: string;
  lastGrantMonth: string;
  updatedAt: string;
}

export function buildEntitlementsForTier(
  tier: SubscriptionTier,
  periodEnd = ''
): UserEntitlements {
  if (tier === 'dev') {
    return {
      tier: 'dev',
      periodEnd,
      maxShows: 9999,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: true,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 9999,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: true,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: true,
      allowWechatArticle: true,
      maxVoiceprints: 9999,
      monthlyGrantAsrMinutes: 9999,
      monthlyGrantPoints: 100_000,
      pointsDiscount: 0.9,
    };
  }
  if (tier === 'studio') {
    return {
      tier: 'studio',
      periodEnd,
      maxShows: 9999,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: false,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 9999,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: true,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: true,
      allowWechatArticle: true,
      maxVoiceprints: 9999,
      monthlyGrantAsrMinutes: 360,
      monthlyGrantPoints: 1_800,
      pointsDiscount: 0.9,
    };
  }
  if (tier === 'pro') {
    return {
      tier: 'pro',
      periodEnd,
      maxShows: 1,
      maxGuests: 9999,
      maxPlans: 9999,
      allowCloudOutlineShare: true,
      allowAiInterviewMap: true,
      maxRecordingDurationMin: 0,
      maxRecordingTracks: 9999,
      allowMultiScenarioRecord: false,
      allowHybridLiveAsr: true,
      allowMergedTrackAsr: true,
      allowAiLogicMap: true,
      maxEditTracks: 9999,
      allowMultiDeviceAlign: true,
      maxActiveDocShares: 10,
      allowWatermarkFreeReport: true,
      allowStyleProfileExport: false,
      allowBroadcastLoudnessMaster: true,
      allowReaperExport: true,
      allowWavpubPublish: true,
      allowFlagshipModels: true,
      allowVolcengineAsr: true,
      allowByok: false,
      allowWechatArticle: false,
      maxVoiceprints: 5,
      monthlyGrantAsrMinutes: 180,
      monthlyGrantPoints: 600,
      pointsDiscount: 1.0,
    };
  }
  return {
    tier: 'free',
    periodEnd: '',
    maxShows: 1,
    maxGuests: 10,
    maxPlans: 3,
    allowCloudOutlineShare: false,
    allowAiInterviewMap: false,
    maxRecordingDurationMin: 30,
    maxRecordingTracks: 2,
    allowMultiScenarioRecord: false,
    allowHybridLiveAsr: false,
    allowMergedTrackAsr: false,
    allowAiLogicMap: false,
    maxEditTracks: 2,
    allowMultiDeviceAlign: false,
    maxActiveDocShares: 1,
    allowWatermarkFreeReport: false,
    allowStyleProfileExport: false,
    allowBroadcastLoudnessMaster: false,
    allowReaperExport: false,
    allowWavpubPublish: false,
    allowFlagshipModels: false,
    allowVolcengineAsr: false,
    allowByok: false,
    allowWechatArticle: false,
    maxVoiceprints: 0,
    monthlyGrantAsrMinutes: 0,
    monthlyGrantPoints: 0,
    pointsDiscount: 1.0,
  };
}

export function isModelAllowedForTier(
  tier: SubscriptionTier,
  provider: string,
  model: string
): boolean {
  if (tier === 'pro' || tier === 'studio' || tier === 'dev') return true;
  if (provider === 'local_sensevoice' || provider === 'local_only' || provider === 'xfyun') return true;
  if (provider === 'volcengine_doubao') return false;
  const allowed = ECONOMY_MODELS_BY_PROVIDER[provider] || [];
  const m = (model || '').trim().toLowerCase();
  if (!m) return true;
  return allowed.some((item) => item.toLowerCase() === m);
}

export function calculateLlmBillingPoints(params: {
  costCny: number;
  marginMultiplier: number;
  featureRule?: AiFeatureBillingRule;
  tierDiscount: number;
}): number {
  const minPts = Math.max(1, params.featureRule?.minPoints ?? 1);
  const maxCap = Math.max(minPts, params.featureRule?.maxPointsCap ?? 500);
  const featureMult = params.featureRule?.featureMultiplier ?? 1.0;
  const raw =
    Math.max(0, params.costCny) *
    Math.max(1, params.marginMultiplier) *
    Math.max(0.1, featureMult) *
    Math.max(0.1, params.tierDiscount) *
    POINTS_PER_CNY;
  const rounded = Math.ceil(raw);
  return Math.min(maxCap, Math.max(minPts, rounded));
}

export function calculateAsrBillingMinutes(durationSec: number): number {
  return Math.max(1, Math.ceil(Math.max(0, durationSec) / 60));
}

export function calculateAsrBillingPoints(params: {
  provider: AiProviderId;
  feature: AiFeatureId;
  durationSec: number;
  featureRule?: AiFeatureBillingRule;
  tierDiscount: number;
}): number {
  if (params.provider === 'local_sensevoice') return 0;
  const billedSec = Math.max(10, Math.max(0, params.durationSec));
  let ratePerMin = params.featureRule?.asrPointsPerMin ?? 10;
  if (params.provider === 'volcengine_doubao') {
    if (params.feature === 'speaker_separation') {
      ratePerMin = Math.max(ratePerMin, 18);
    } else if (params.feature === 'live_asr') {
      ratePerMin = Math.max(ratePerMin, 15);
    } else {
      ratePerMin = Math.max(ratePerMin, 12);
    }
  } else if (params.provider === 'xfyun') {
    if (params.feature === 'speaker_separation') {
      ratePerMin = Math.max(ratePerMin, 14);
    } else if (params.feature === 'live_asr') {
      ratePerMin = Math.max(ratePerMin, 12);
    } else {
      ratePerMin = Math.max(ratePerMin, 10);
    }
  } else if (params.provider === 'deepseek') {
    ratePerMin = params.featureRule?.asrPointsPerMin || 10;
  }
  const raw = (billedSec / 60) * ratePerMin * Math.max(0.1, params.tierDiscount);
  const minPts = Math.max(1, params.featureRule?.minPoints ?? 1);
  const maxCap = Math.max(minPts, params.featureRule?.maxPointsCap ?? 8000);
  return Math.min(maxCap, Math.max(minPts, Math.ceil(raw)));
}

async function normalizeLegacy10xBillingData(db: D1Database): Promise<void> {
  const doneRow = await db
    .prepare(`SELECT value FROM cloud_settings WHERE key = 'billing_legacy_10x_normalized_v1'`)
    .first<{ value: string }>()
    .catch(() => null);
  if (doneRow?.value === '1') return;

  const { results: logRows } = await db
    .prepare(
      `SELECT id, feature, audio_duration_sec, estimated_cost_cny, points_spent, points_per_cny
       FROM ai_request_logs
       WHERE points_per_cny = 0 AND points_spent > 0`
    )
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  const legacyLogUpdates: D1PreparedStatement[] = [];
  for (const row of logRows || []) {
    const res = normalizeLegacy10xAiLogPoints({
      pointsSpent: Number(row.points_spent || 0),
      pointsPerCny: Number(row.points_per_cny || 0),
      estimatedCostCny: Number(row.estimated_cost_cny || 0),
      audioDurationSec: Number(row.audio_duration_sec || 0),
      feature: String(row.feature || ''),
    });
    if (res.wasLegacy10x) {
      legacyLogUpdates.push(
        db
          .prepare(`UPDATE ai_request_logs SET points_spent = ?, points_per_cny = ? WHERE id = ?`)
          .bind(res.normalizedPoints, POINTS_PER_CNY, String(row.id))
      );
    }
  }
  if (legacyLogUpdates.length > 0) {
    await db.batch(legacyLogUpdates).catch(() => {});
  }
  await db
    .prepare(`UPDATE ai_request_logs SET points_per_cny = ? WHERE points_per_cny = 0`)
    .bind(POINTS_PER_CNY)
    .run()
    .catch(() => {});

  // 归并历史 10 倍充值流水（amount_fen > 0 且按分换算 >= 8 点/分，即旧版 10 点/分）
  await db
    .prepare(
      `UPDATE point_transactions
       SET points_delta = MAX(1, CAST(ROUND(points_delta / 10.0) AS INTEGER)),
           balance_after = MAX(0, CAST(ROUND(balance_after / 10.0) AS INTEGER)),
           points_per_cny = ?
       WHERE points_per_cny = 0
         AND tx_type = 'recharge'
         AND amount_fen > 0
         AND (CAST(points_delta AS REAL) / amount_fen) >= 8.0`
    )
    .bind(POINTS_PER_CNY)
    .run()
    .catch(() => {});

  // 归并关联已折算 ai_request_logs 的历史 10 倍消费流水
  await db
    .prepare(
      `UPDATE point_transactions
       SET points_delta = -MAX(1, CAST(ROUND(ABS(points_delta) / 10.0) AS INTEGER)),
           balance_after = MAX(0, CAST(ROUND(balance_after / 10.0) AS INTEGER)),
           points_per_cny = ?
       WHERE points_per_cny = 0
         AND tx_type = 'spend'
         AND related_id IN (
           SELECT pt.related_id
           FROM point_transactions pt
           JOIN ai_request_logs l ON pt.related_id = l.id
           WHERE pt.points_per_cny = 0
             AND pt.tx_type = 'spend'
             AND l.points_spent > 0
             AND ABS(pt.points_delta) >= l.points_spent * 6
         )`
    )
    .bind(POINTS_PER_CNY)
    .run()
    .catch(() => {});

  await db
    .prepare(`UPDATE point_transactions SET points_per_cny = ? WHERE points_per_cny = 0`)
    .bind(POINTS_PER_CNY)
    .run()
    .catch(() => {});

  // 同步校准 user_wallets 累计统计列
  await db
    .prepare(
      `UPDATE user_wallets
       SET total_recharged_points = MAX(1, CAST(ROUND(total_recharged_points / 10.0) AS INTEGER))
       WHERE total_recharged_fen > 0
         AND (CAST(total_recharged_points AS REAL) / total_recharged_fen) >= 8.0`
    )
    .run()
    .catch(() => {});

  await db
    .prepare(
      `UPDATE user_wallets
       SET total_spent_points = COALESCE(
         (SELECT SUM(ABS(points_delta)) FROM point_transactions WHERE user_id = user_wallets.user_id AND tx_type = 'spend'),
         total_spent_points
       )
       WHERE EXISTS (
         SELECT 1 FROM point_transactions WHERE user_id = user_wallets.user_id AND tx_type = 'spend'
       )`
    )
    .run()
    .catch(() => {});

  await db
    .prepare(
      `INSERT INTO cloud_settings (key, value, updated_at)
       VALUES ('billing_legacy_10x_normalized_v1', '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(new Date().toISOString())
    .run()
    .catch(() => {});
}

export async function ensureBillingTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_subscriptions (
        user_id TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'free',
        billing_cycle TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'active',
        current_period_start TEXT DEFAULT '',
        current_period_end TEXT DEFAULT '',
        last_grant_month TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS ai_feature_billing_rules (
        feature TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        billing_mode TEXT NOT NULL DEFAULT 'tokens',
        feature_multiplier REAL NOT NULL DEFAULT 1.0,
        asr_points_per_min INTEGER NOT NULL DEFAULT 0,
        min_points INTEGER NOT NULL DEFAULT 1,
        max_points_cap INTEGER NOT NULL DEFAULT 500,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS asr_billing_tickets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        feature TEXT NOT NULL DEFAULT 'asr_transcribe',
        estimated_duration_sec REAL NOT NULL DEFAULT 0,
        billed_duration_sec REAL NOT NULL DEFAULT 0,
        estimated_points INTEGER NOT NULL DEFAULT 0,
        frozen_points INTEGER NOT NULL DEFAULT 0,
        settled_points INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'reserved',
        project_name TEXT DEFAULT '',
        error_message TEXT DEFAULT '',
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        settled_at TEXT DEFAULT ''
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_asr_tickets_user ON asr_billing_tickets(user_id, status, expires_at)`
    ),
  ]);

  await db
    .prepare(`ALTER TABLE ai_request_logs ADD COLUMN billing_status TEXT NOT NULL DEFAULT 'settled'`)
    .run()
    .catch(() => {});
  await db
    .prepare(`ALTER TABLE ai_request_logs ADD COLUMN margin_multiplier REAL NOT NULL DEFAULT 2.5`)
    .run()
    .catch(() => {});
  await db
    .prepare(`ALTER TABLE ai_request_logs ADD COLUMN tier_discount REAL NOT NULL DEFAULT 1.0`)
    .run()
    .catch(() => {});
  for (const sql of [
    `ALTER TABLE asr_billing_tickets ADD COLUMN billing_unit TEXT NOT NULL DEFAULT 'points'`,
    `ALTER TABLE asr_billing_tickets ADD COLUMN estimated_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE asr_billing_tickets ADD COLUMN frozen_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE asr_billing_tickets ADD COLUMN settled_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ai_request_logs ADD COLUMN points_per_cny INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE point_transactions ADD COLUMN points_per_cny INTEGER NOT NULL DEFAULT 0`,
  ]) {
    await db.prepare(sql).run().catch(() => {});
  }

  const cntRow = await db
    .prepare(`SELECT COUNT(*) as cnt FROM ai_feature_billing_rules`)
    .first<{ cnt: number }>();
  if ((cntRow?.cnt ?? 0) === 0) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO ai_feature_billing_rules
       (feature, display_name, billing_mode, feature_multiplier, asr_points_per_min, min_points, max_points_cap, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    await db.batch(
      DEFAULT_FEATURE_BILLING_RULES.map((r) =>
        stmt.bind(
          r.feature,
          r.displayName,
          r.billingMode,
          r.featureMultiplier,
          r.asrPointsPerMin,
          r.minPoints,
          r.maxPointsCap,
          r.enabled ? 1 : 0,
          r.updatedAt
        )
      )
    );
  } else {
    // 仅对尚未被管理员手动改过的旧版初始化默认规则执行平滑升级（含 100声望=1元 等比例缩小10倍）
    const migrateStmt = db.prepare(
      `UPDATE ai_feature_billing_rules
       SET feature_multiplier = ?, asr_points_per_min = ?, min_points = ?, max_points_cap = ?, updated_at = ?
       WHERE feature = ? AND updated_at IN ('2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', '2026-11-26T00:00:00Z')`
    );
    const updatedDefaults = DEFAULT_FEATURE_BILLING_RULES.filter(
      (r) => r.updatedAt === '2026-11-27T00:00:00Z'
    );
    if (updatedDefaults.length > 0) {
      const insertMissingStmt = db.prepare(
        `INSERT OR IGNORE INTO ai_feature_billing_rules
         (feature, display_name, billing_mode, feature_multiplier, asr_points_per_min, min_points, max_points_cap, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      await db.batch([
        ...updatedDefaults.map((r) =>
          insertMissingStmt.bind(
            r.feature,
            r.displayName,
            r.billingMode,
            r.featureMultiplier,
            r.asrPointsPerMin,
            r.minPoints,
            r.maxPointsCap,
            r.enabled ? 1 : 0,
            r.updatedAt
          )
        ),
        ...updatedDefaults.map((r) =>
          migrateStmt.bind(
            r.featureMultiplier,
            r.asrPointsPerMin,
            r.minPoints,
            r.maxPointsCap,
            r.updatedAt,
            r.feature
          )
        ),
      ]);
    }
  }

  await normalizeLegacy10xBillingData(db);
}

export async function getBillingSettings(db: D1Database): Promise<{
  marginMultiplier: number;
  featureRules: AiFeatureBillingRule[];
}> {
  await ensureBillingTables(db);
  const marginRow = await db
    .prepare(`SELECT value FROM cloud_settings WHERE key = 'billing_margin_multiplier'`)
    .first<{ value: string }>()
    .catch(() => null);
  const parsedMargin = marginRow ? Number(marginRow.value) : NaN;
  const marginMultiplier =
    Number.isFinite(parsedMargin) && parsedMargin >= 1 ? parsedMargin : DEFAULT_MARGIN_MULTIPLIER;

  const { results } = await db
    .prepare(`SELECT * FROM ai_feature_billing_rules ORDER BY feature`)
    .all<Record<string, unknown>>();

  const featureRules: AiFeatureBillingRule[] = (results || []).map((r) => ({
    feature: String(r.feature) as AiFeatureId,
    displayName: String(r.display_name || r.feature),
    billingMode: r.billing_mode === 'audio_minute' ? 'audio_minute' : 'tokens',
    featureMultiplier: Number(r.feature_multiplier ?? 1.0),
    asrPointsPerMin: Number(r.asr_points_per_min ?? 0),
    minPoints: Number(r.min_points ?? 1),
    maxPointsCap: Number(r.max_points_cap ?? 5000),
    enabled: Number(r.enabled ?? 1) !== 0,
    updatedAt: String(r.updated_at || ''),
  }));

  return { marginMultiplier, featureRules };
}

export async function getUserSubscription(
  db: D1Database,
  userId: string
): Promise<UserSubscriptionRow> {
  await ensureBillingTables(db);
  const row = await db
    .prepare(`SELECT * FROM user_subscriptions WHERE user_id = ?`)
    .bind(userId)
    .first<Record<string, unknown>>();
  const nowIso = new Date().toISOString();
  if (!row) {
    return {
      userId,
      tier: 'free',
      billingCycle: 'none',
      status: 'active',
      currentPeriodStart: '',
      currentPeriodEnd: '',
      lastGrantMonth: '',
      updatedAt: nowIso,
    };
  }
  let tier = (String(row.tier || 'free') as SubscriptionTier);
  const periodEnd = String(row.current_period_end || '');
  let status: 'active' | 'expired' = row.status === 'expired' ? 'expired' : 'active';
  if (tier !== 'free' && periodEnd && Date.parse(periodEnd) < Date.now()) {
    tier = 'free';
    status = 'expired';
    await db
      .prepare(`UPDATE user_subscriptions SET tier = 'free', status = 'expired', updated_at = ? WHERE user_id = ?`)
      .bind(nowIso, userId)
      .run()
      .catch(() => {});
  }
  return {
    userId,
    tier,
    billingCycle:
      row.billing_cycle === 'month' || row.billing_cycle === 'year' ? row.billing_cycle : 'none',
    status,
    currentPeriodStart: String(row.current_period_start || ''),
    currentPeriodEnd: periodEnd,
    lastGrantMonth: String(row.last_grant_month || ''),
    updatedAt: String(row.updated_at || nowIso),
  };
}

export async function getUserEntitlements(
  db: D1Database,
  userId: string
): Promise<{ subscription: UserSubscriptionRow; entitlements: UserEntitlements }> {
  const subscription = await getUserSubscription(db, userId);
  return {
    subscription,
    entitlements: buildEntitlementsForTier(subscription.tier, subscription.currentPeriodEnd),
  };
}

export async function activateUserSubscription(
  db: D1Database,
  params: {
    userId: string;
    tier: SubscriptionTier;
    billingCycle: 'month' | 'year' | 'none';
    durationDays?: number;
  }
): Promise<UserSubscriptionRow> {
  await ensureBillingTables(db);
  const current = await getUserSubscription(db, params.userId);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (params.tier === 'free') {
    await db
      .prepare(
        `INSERT INTO user_subscriptions (user_id, tier, billing_cycle, status, current_period_start, current_period_end, last_grant_month, updated_at)
         VALUES (?, 'free', 'none', 'active', '', '', '', ?)
         ON CONFLICT(user_id) DO UPDATE SET tier = 'free', billing_cycle = 'none', status = 'active', current_period_end = '', updated_at = excluded.updated_at`
      )
      .bind(params.userId, nowIso)
      .run();
    return getUserSubscription(db, params.userId);
  }

  const days = params.durationDays ?? (params.billingCycle === 'year' ? 365 : 30);
  const existingEndMs =
    current.tier === params.tier && current.currentPeriodEnd
      ? Math.max(nowMs, Date.parse(current.currentPeriodEnd) || nowMs)
      : nowMs;
  const nextEndIso = new Date(existingEndMs + days * 86400 * 1000).toISOString();
  const periodStart = current.tier === params.tier && current.currentPeriodStart ? current.currentPeriodStart : nowIso;

  await db
    .prepare(
      `INSERT INTO user_subscriptions (user_id, tier, billing_cycle, status, current_period_start, current_period_end, last_grant_month, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         tier = excluded.tier,
         billing_cycle = excluded.billing_cycle,
         status = 'active',
         current_period_start = excluded.current_period_start,
         current_period_end = excluded.current_period_end,
         last_grant_month = CASE WHEN user_subscriptions.tier != excluded.tier THEN '' ELSE user_subscriptions.last_grant_month END,
         updated_at = excluded.updated_at`
    )
    .bind(params.userId, params.tier, params.billingCycle, periodStart, nextEndIso, '', nowIso)
    .run();

  return getUserSubscription(db, params.userId);
}
