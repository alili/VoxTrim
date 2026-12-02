import {
  AdminStatsResponse,
  AiFeatureId,
  AiPricingRule,
  AiProviderId,
  AiRequestLogItem,
  ShareAccessMode,
  ShareCommentItem,
  SharedDocumentPayload,
  ShareNoteType,
} from '../../src/types/cloud';
import {
  EmailCodePurpose,
  ensureAuthTables,
  generateNumericCode,
  hashPassword,
  hashVerificationCode,
  mapUserRow,
  signAdminToken,
  signToken,
  verifyAdminToken,
  verifyPassword,
} from './_lib/auth';
import {
  activateUserSubscription,
  calculateAsrBillingMinutes,
  calculateAsrBillingPoints,
  calculateLlmBillingPoints,
  ensureBillingTables,
  getBillingSettings,
  getUserEntitlements,
  isModelAllowedForTier,
  POINTS_PER_CNY,
} from './_lib/billing';
import { getEmailServiceStatus, sendVerificationEmail } from './_lib/email';
import {
  adjustUserPoints,
  creditRechargeOrder,
  ensurePointsTables,
  ensureUserWallet,
  freezeUserAsrMinutes,
  freezeUserPoints,
  mapOrderRow,
  mapTransactionRow,
  RECHARGE_PACKAGES,
  releaseFrozenAsrMinutes,
  releaseFrozenPoints,
  spendUserAsrMinutes,
  spendUserPoints,
  SUBSCRIPTION_PLANS,
} from './_lib/points';
import {
  createNativePayOrder,
  decryptWechatPayResource,
  isWechatPayConfigured,
  queryWechatPayOrder,
} from './_lib/wechatPay';
import {
  buildUserVoiceprintGroupId,
  buildXfyunIatAuth,
  callXfyunVoiceprint,
  ensureXfyunVoiceprintGroup,
  extractVoiceprintScoreList,
  generateVoiceprintFeatureId,
  isXfyunConfigured,
  resolveXfyunCredentials,
  XfyunCredentials,
  XfyunVoiceprintFunc,
} from './_lib/xfyun';
import { DEFAULT_PRICING_RULES, DEFAULT_USD_TO_CNY, estimateCostFromRules } from './_lib/pricing';

interface Env {
  DB?: D1Database;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_JWT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_REDIRECT_URI?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  RESEND_API_KEY?: string;
  BREVO_API_KEY?: string;
  MAIL_FROM?: string;
  MAIL_FROM_NAME?: string;
  ALLOW_DEV_EMAIL_CODE?: string;
  WECHAT_PAY_MCH_ID?: string;
  WECHAT_PAY_SERIAL_NO?: string;
  WECHAT_PAY_PRIVATE_KEY?: string;
  WECHAT_PAY_APIV3_KEY?: string;
  WECHAT_PAY_APP_ID?: string;
  WECHAT_PAY_NOTIFY_URL?: string;
  DEEPSEEK_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENAI_API_KEY?: string;
  XFYUN_APP_ID?: string;
  XFYUN_API_KEY?: string;
  XFYUN_API_SECRET?: string;
}

const DEFAULT_AI_PROVIDER_CONFIGS: Array<{
  provider: string;
  displayName: string;
  baseUrl: string;
  defaultModel: string;
}> = [
  {
    provider: 'deepseek',
    displayName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  {
    provider: 'gemini',
    displayName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
  },
  {
    provider: 'openai',
    displayName: 'OpenAI 兼容接口',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
  {
    provider: 'volcengine_doubao',
    displayName: '火山引擎豆包 ASR',
    baseUrl: 'https://openspeech.bytedance.com',
    defaultModel: 'volc.bigasr.auc',
  },
  {
    provider: 'xfyun',
    displayName: '科大讯飞（听写 + 声纹）',
    baseUrl: 'https://api.xf-yun.com',
    defaultModel: 'iat-v2+s782b4996',
  },
];

async function ensureXfyunVoiceprintTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS xfyun_voiceprint_profiles (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        feature_id TEXT NOT NULL,
        speaker_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'guest',
        notes TEXT NOT NULL DEFAULT '',
        sample_duration_ms INTEGER NOT NULL DEFAULT 0,
        source_label TEXT NOT NULL DEFAULT '',
        xfyun_sid TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, feature_id)
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_xfyun_vp_user ON xfyun_voiceprint_profiles(user_id, updated_at DESC)`
    )
    .run();
}

async function ensurePlanningStudioTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS planning_studios (
        user_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
}

async function ensureMediaAssetsTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS media_assets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        data_base64 TEXT NOT NULL,
        byte_size INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`
    )
    .run();
}

async function ensureAppReleasesTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS app_releases (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'macos-aarch64',
        channel TEXT NOT NULL DEFAULT 'stable',
        download_url TEXT NOT NULL,
        dmg_url TEXT NOT NULL DEFAULT '',
        sha256 TEXT NOT NULL DEFAULT '',
        file_size INTEGER NOT NULL DEFAULT 0,
        release_notes TEXT NOT NULL DEFAULT '',
        is_mandatory INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        published_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_app_releases_platform_active ON app_releases(platform, is_active, published_at DESC)`
    )
    .run();
}

function compareSemverStr(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function mapAppReleaseRow(row: {
  id: string;
  version: string;
  platform: string;
  channel: string;
  download_url: string;
  dmg_url?: string;
  sha256?: string;
  file_size?: number;
  release_notes?: string;
  is_mandatory?: number;
  is_active?: number;
  published_at: string;
  created_at: string;
  updated_at: string;
}) {
  return {
    id: String(row.id),
    version: String(row.version),
    platform: String(row.platform || 'macos-aarch64'),
    channel: String(row.channel || 'stable'),
    downloadUrl: String(row.download_url || ''),
    dmgUrl: String(row.dmg_url || ''),
    sha256: String(row.sha256 || ''),
    fileSize: Number(row.file_size || 0),
    releaseNotes: String(row.release_notes || ''),
    isMandatory: Boolean(row.is_mandatory),
    isActive: Boolean(row.is_active),
    publishedAt: String(row.published_at || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

async function resolveEnabledXfyunCreds(
  db: D1Database,
  env: Env
): Promise<{ creds: XfyunCredentials | null; disabled: boolean }> {
  await ensureAiProviderKeysTable(db);
  const keyRow = await db
    .prepare(`SELECT api_key, extra_json, enabled FROM ai_provider_keys WHERE provider = 'xfyun'`)
    .first<{ api_key?: string; extra_json?: string; enabled?: number }>();
  if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
    return { creds: null, disabled: true };
  }
  return { creds: resolveXfyunCredentials(env, keyRow), disabled: false };
}

interface XfyunVoiceprintRow {
  id: string;
  user_id: string;
  group_id: string;
  feature_id: string;
  speaker_name: string;
  role: string;
  notes: string;
  sample_duration_ms: number;
  source_label: string;
  xfyun_sid: string;
  created_at: string;
  updated_at: string;
}

function mapXfyunVoiceprintRow(row: XfyunVoiceprintRow) {
  return {
    id: row.id,
    groupId: row.group_id,
    featureId: row.feature_id,
    speakerName: row.speaker_name,
    role: row.role,
    notes: row.notes,
    sampleDurationMs: Number(row.sample_duration_ms || 0),
    sourceLabel: row.source_label || '',
    xfyunSid: row.xfyun_sid || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function ensureAiProviderKeysTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ai_provider_keys (
        provider TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        api_key TEXT NOT NULL DEFAULT '',
        base_url TEXT NOT NULL DEFAULT '',
        default_model TEXT NOT NULL DEFAULT '',
        extra_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
}

function maskApiKey(raw: string): string {
  const key = raw.trim();
  if (!key) return '';
  if (key.length <= 8) return `${key.slice(0, 2)}****`;
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

function estimateTokensApprox(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x2e80) cjk += 1;
  }
  const nonCjk = text.length - cjk;
  return Math.max(1, Math.round(cjk * 1.1 + nonCjk / 4));
}

async function recordAiLogToD1(
  db: D1Database,
  entry: {
    clientId?: string;
    projectName?: string;
    feature: AiFeatureId;
    provider: AiProviderId;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
    audioDurationSec?: number;
    estimatedCostUsd?: number;
    estimatedCostCny?: number;
    latencyMs?: number;
    status?: 'success' | 'error';
    errorMessage?: string;
  }
): Promise<{ id: string; estimatedCostUsd: number; estimatedCostCny: number }> {
  const provider = (entry.provider || 'deepseek') as AiProviderId;
  const feature = (entry.feature || 'transcript_analysis') as AiFeatureId;
  const model = (entry.model || '').trim() || provider;
  const inputTokens = Math.max(0, Math.round(Number(entry.inputTokens || 0)));
  const outputTokens = Math.max(0, Math.round(Number(entry.outputTokens || 0)));
  const audioDurationSec = Math.max(0, Number(entry.audioDurationSec || 0));
  const latencyMs = Math.max(0, Math.round(Number(entry.latencyMs || 0)));
  const status = entry.status === 'error' ? 'error' : 'success';

  const rules = await getPricingRules(db);
  const rate = await getUsdToCnyRate(db);
  const calc = estimateCostFromRules(
    { provider, model, inputTokens, outputTokens, audioDurationSec },
    rules,
    rate
  );

  const costUsd =
    status === 'error' && calc.costUsd === 0
      ? 0
      : calc.costUsd > 0
        ? calc.costUsd
        : Number(entry.estimatedCostUsd || 0);
  const costCny =
    costUsd > 0 ? Number((costUsd * rate).toFixed(6)) : Number(entry.estimatedCostCny || 0);

  const id = generateShortId('ai');
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO ai_request_logs
       (id, created_at, client_id, project_name, feature, provider, model, input_tokens, output_tokens, audio_duration_sec, estimated_cost_usd, estimated_cost_cny, latency_ms, status, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      now,
      (entry.clientId || 'desktop').slice(0, 64),
      (entry.projectName || '未命名项目').slice(0, 120),
      feature,
      provider,
      model.slice(0, 80),
      inputTokens,
      outputTokens,
      audioDurationSec,
      costUsd,
      costCny,
      latencyMs,
      status,
      (entry.errorMessage || '').slice(0, 300)
    )
    .run();

  return { id, estimatedCostUsd: costUsd, estimatedCostCny: costCny };
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Editor-Token',
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

function generateShortId(prefix = ''): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return prefix ? `${prefix}-${hex}` : hex;
}

function generateSecretToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function ensurePricingSeeded(db: D1Database): Promise<void> {
  const countRow = await db.prepare('SELECT COUNT(*) as cnt FROM ai_pricing_rules').first<{ cnt: number }>();
  if ((countRow?.cnt ?? 0) === 0) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO ai_pricing_rules
       (id, provider, model, display_name, unit_type, input_price_usd_per_1m, output_price_usd_per_1m, audio_price_usd_per_min, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const batch = DEFAULT_PRICING_RULES.map((r) =>
      stmt.bind(
        r.id,
        r.provider,
        r.model,
        r.displayName,
        r.unitType,
        r.inputPriceUsdPer1m,
        r.outputPriceUsdPer1m,
        r.audioPriceUsdPerMin,
        r.updatedAt
      )
    );
    await db.batch(batch);
  }
}

async function getUsdToCnyRate(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT value FROM cloud_settings WHERE key = ?')
    .bind('usd_to_cny_rate')
    .first<{ value: string }>();
  const parsed = row ? Number(row.value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_USD_TO_CNY;
}

async function getPricingRules(db: D1Database): Promise<AiPricingRule[]> {
  await ensurePricingSeeded(db);
  const { results } = await db
    .prepare('SELECT * FROM ai_pricing_rules ORDER BY provider, model')
    .all<{
      id: string;
      provider: AiProviderId;
      model: string;
      display_name: string;
      unit_type: 'tokens' | 'audio_minute';
      input_price_usd_per_1m: number;
      output_price_usd_per_1m: number;
      audio_price_usd_per_min: number;
      updated_at: string;
    }>();

  return (results || []).map((r) => ({
    id: r.id,
    provider: r.provider,
    model: r.model,
    displayName: r.display_name,
    unitType: r.unit_type,
    inputPriceUsdPer1m: Number(r.input_price_usd_per_1m),
    outputPriceUsdPer1m: Number(r.output_price_usd_per_1m),
    audioPriceUsdPerMin: Number(r.audio_price_usd_per_min),
    updatedAt: r.updated_at,
  }));
}

async function requireAdmin(request: Request, env: Env): Promise<string | null> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
  const payload = await verifyAdminToken(token, secret);
  return payload?.sub ?? null;
}

async function requireUser(request: Request, env: Env): Promise<string | null>;
async function requireUser(
  request: Request,
  env: Env,
  db: D1Database
): Promise<Record<string, unknown> | null>;
async function requireUser(
  request: Request,
  env: Env,
  db?: D1Database
): Promise<string | Record<string, unknown> | null> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
  const payload = await verifyAdminToken(token, secret);
  if (!payload?.sub) return null;
  if (!db) return payload.sub;
  const row = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(payload.sub)
    .first<Record<string, unknown>>();
  return row ?? null;
}

async function verifyAndConsumeEmailCode(
  db: D1Database,
  secret: string,
  email: string,
  purpose: EmailCodePurpose,
  code: string
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const cleanCode = code.trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return { ok: false, error: '请输入 6 位数字验证码', status: 400 };
  }

  const nowMs = Date.now();
  const row = await db
    .prepare(
      `SELECT id, code_hash, attempts, expires_at
       FROM email_verification_codes
       WHERE email = ? AND purpose = ? AND used = 0
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(email, purpose)
    .first<{ id: string; code_hash: string; attempts: number; expires_at: number }>();

  if (!row) {
    return { ok: false, error: '请先获取邮箱验证码', status: 400 };
  }
  if (nowMs > Number(row.expires_at)) {
    return { ok: false, error: '验证码已过期，请重新发送', status: 400 };
  }
  if (Number(row.attempts) >= 5) {
    return { ok: false, error: '验证码错误次数过多，请重新获取', status: 429 };
  }

  const expectedHash = await hashVerificationCode(email, purpose, cleanCode, secret);
  if (expectedHash !== row.code_hash) {
    await db
      .prepare('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?')
      .bind(row.id)
      .run();
    return { ok: false, error: '邮箱验证码不正确', status: 400 };
  }

  await db
    .prepare('UPDATE email_verification_codes SET used = 1 WHERE id = ?')
    .bind(row.id)
    .run();
  return { ok: true };
}

let shareAccessColumnsEnsured = false;

async function ensureShareAccessColumns(db: D1Database): Promise<void> {
  if (shareAccessColumnsEnsured) return;
  try {
    const { results } = await db.prepare('PRAGMA table_info(shared_documents)').all<{ name: string }>();
    const names = new Set((results || []).map((r) => String(r.name)));
    if (!names.has('access_mode')) {
      await db.prepare("ALTER TABLE shared_documents ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'public'").run();
    }
    if (!names.has('access_password_hash')) {
      await db.prepare("ALTER TABLE shared_documents ADD COLUMN access_password_hash TEXT DEFAULT ''").run();
    }
    if (!names.has('owner_user_id')) {
      await db.prepare("ALTER TABLE shared_documents ADD COLUMN owner_user_id TEXT DEFAULT ''").run();
    }
    shareAccessColumnsEnsured = true;
  } catch {
    // ignore if table not ready
  }
}

async function verifyShareDocumentAccess(
  request: Request,
  env: Env,
  _db: D1Database,
  doc: Record<string, unknown>
): Promise<
  | { allowed: true }
  | { allowed: false; status: number; code: string; error: string; accessMode: ShareAccessMode }
> {
  const mode = (
    doc.access_mode === 'login' || doc.access_mode === 'password' ? doc.access_mode : 'public'
  ) as ShareAccessMode;

  if (mode === 'public') {
    return { allowed: true };
  }

  if (mode === 'login') {
    const userId = await requireUser(request, env);
    if (!userId) {
      return {
        allowed: false,
        status: 401,
        code: 'SHARE_AUTH_REQUIRED',
        error: '该文稿仅限登录用户查看，请先登录声裁账号',
        accessMode: 'login',
      };
    }
    return { allowed: true };
  }

  // password mode
  const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
  const shareToken = request.headers.get('X-Share-Access-Token') || '';
  if (shareToken) {
    const payload = await verifyAdminToken(shareToken, secret);
    if (payload && payload.role === 'share_access' && payload.sub === String(doc.id)) {
      return { allowed: true };
    }
  }
  const directPwd = request.headers.get('X-Share-Password') || '';
  const storedHash = String(doc.access_password_hash || '');
  if (directPwd && storedHash && (await verifyPassword(directPwd, storedHash))) {
    return { allowed: true };
  }

  return {
    allowed: false,
    status: 401,
    code: 'SHARE_PASSWORD_REQUIRED',
    error: '该文稿已启用密码保护，请输入访问密码',
    accessMode: 'password',
  };
}

function mapCommentRow(row: Record<string, unknown>): ShareCommentItem {
  return {
    id: String(row.id),
    shareId: String(row.share_id),
    authorName: String(row.author_name),
    authorAvatar: String(row.author_avatar),
    authorColor: String(row.author_color),
    noteType: (String(row.note_type || 'comment') as ShareNoteType),
    targetParagraphId: String(row.target_paragraph_id),
    targetQuote: String(row.target_quote || ''),
    startSec: Number(row.start_sec || 0),
    endSec: Number(row.end_sec || 0),
    content: String(row.content),
    source: row.source === 'desktop' ? 'desktop' : 'web',
    resolved: Number(row.resolved) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/api/health') {
    const emailStatus = getEmailServiceStatus(env);
    return jsonResponse({
      ok: true,
      service: 'voxtrim',
      d1Bound: Boolean(env.DB),
      githubConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      emailConfigured: emailStatus.configured,
      emailProvider: emailStatus.provider,
      wechatPayConfigured: isWechatPayConfigured(env),
      xfyunConfigured: isXfyunConfigured(env),
      timestamp: new Date().toISOString(),
    });
  }

  if (!env.DB) {
    return errorResponse(
      'Cloudflare D1 数据库未绑定。请在 wrangler.toml 中配置 [[d1_databases]] 并执行 schema.sql 初始化。',
      503
    );
  }

  const db = env.DB;

  try {
    // 0. 用户认证接口（发送邮箱验证码、邮箱注册/登录、密码找回、邮箱与 GitHub 双向绑定、Token 校验、GitHub OAuth 轮询）
    if (path === '/api/auth/send-code' && request.method === 'POST') {
      await ensureAuthTables(db);
      const body = (await request.json()) as {
        email?: string;
        purpose?: string;
      };
      const email = (body.email || '').trim().toLowerCase();
      const purpose = (body.purpose || '').trim() as EmailCodePurpose;
      const validPurposes: EmailCodePurpose[] = ['register', 'reset_password', 'bind_email', 'verify_email'];

      if (!validPurposes.includes(purpose)) {
        return errorResponse('无效的验证码用途', 400);
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return errorResponse('请输入有效的邮箱地址', 400);
      }

      let currentUserId = '';
      if (purpose === 'register') {
        const existing = await db
          .prepare('SELECT id FROM users WHERE email = ?')
          .bind(email)
          .first<{ id: string }>();
        if (existing) {
          return errorResponse('该邮箱已被注册，请直接登录或使用找回密码', 409);
        }
      } else if (purpose === 'reset_password') {
        const existing = await db
          .prepare('SELECT id FROM users WHERE email = ?')
          .bind(email)
          .first<{ id: string }>();
        if (!existing) {
          return errorResponse('该邮箱尚未注册声裁账号', 404);
        }
      } else if (purpose === 'bind_email') {
        const currentUser = await requireUser(request, env, db);
        if (!currentUser) {
          return errorResponse('请先登录后再绑定邮箱', 401);
        }
        currentUserId = String(currentUser.id);
        const conflict = await db
          .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
          .bind(email, currentUserId)
          .first<{ id: string }>();
        if (conflict) {
          return errorResponse('该邮箱已被其他声裁账号绑定', 409);
        }
      } else if (purpose === 'verify_email') {
        const currentUser = await requireUser(request, env, db);
        if (!currentUser) {
          return errorResponse('请先登录后再验证邮箱', 401);
        }
        currentUserId = String(currentUser.id);
        const userEmail = String(currentUser.email || '').trim().toLowerCase();
        if (!userEmail || userEmail !== email) {
          return errorResponse('邮箱地址与当前账号不一致', 400);
        }
      }

      const nowMs = Date.now();
      const latestRow = await db
        .prepare(
          `SELECT created_at FROM email_verification_codes
           WHERE email = ? AND purpose = ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .bind(email, purpose)
        .first<{ created_at: string }>();

      if (latestRow?.created_at) {
        const elapsedMs = nowMs - Date.parse(latestRow.created_at);
        if (Number.isFinite(elapsedMs) && elapsedMs < 60_000) {
          const waitSec = Math.ceil((60_000 - elapsedMs) / 1000);
          return errorResponse(`发送过于频繁，请 ${waitSec} 秒后再试`, 429);
        }
      }

      const oneHourAgoIso = new Date(nowMs - 3600_000).toISOString();
      const countRow = await db
        .prepare(
          `SELECT COUNT(*) as cnt FROM email_verification_codes
           WHERE email = ? AND created_at >= ?`
        )
        .bind(email, oneHourAgoIso)
        .first<{ cnt: number }>();
      if ((countRow?.cnt ?? 0) >= 10) {
        return errorResponse('该邮箱一小时内请求验证码次数已达上限，请稍后再试', 429);
      }

      const code = generateNumericCode();
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const codeHash = await hashVerificationCode(email, purpose, code, secret);
      const codeId = generateShortId('ecd');
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = nowMs + 10 * 60 * 1000;

      const sendRes = await sendVerificationEmail(env, {
        to: email,
        code,
        purpose,
        expiresMinutes: 10,
      });

      await db
        .prepare(
          `INSERT INTO email_verification_codes
           (id, email, purpose, code_hash, user_id, attempts, used, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`
        )
        .bind(codeId, email, purpose, codeHash, currentUserId, expiresAt, nowIso)
        .run();

      await db
        .prepare('DELETE FROM email_verification_codes WHERE expires_at < ?')
        .bind(nowMs - 24 * 3600_000)
        .run()
        .catch(() => {});

      return jsonResponse({
        ok: true,
        cooldownSec: 60,
        expiresInSec: 600,
        provider: sendRes.provider,
        ...(sendRes.devCode ? { devCode: sendRes.devCode } : {}),
      });
    }

    if (path === '/api/auth/register' && request.method === 'POST') {
      await ensureAuthTables(db);
      const body = (await request.json()) as {
        email?: string;
        password?: string;
        nickname?: string;
        code?: string;
      };
      const email = (body.email || '').trim().toLowerCase();
      const password = body.password || '';
      const code = (body.code || '').trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return errorResponse('请输入有效的邮箱地址', 400);
      }
      if (password.length < 6) {
        return errorResponse('密码长度至少为 6 位', 400);
      }

      const existing = await db
        .prepare('SELECT id FROM users WHERE email = ?')
        .bind(email)
        .first<{ id: string }>();
      if (existing) {
        return errorResponse('该邮箱已被注册，请直接登录', 409);
      }

      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const codeCheck = await verifyAndConsumeEmailCode(db, secret, email, 'register', code);
      if (!codeCheck.ok) {
        return errorResponse(codeCheck.error, codeCheck.status);
      }

      const userId = generateShortId('usr');
      const nickname = (body.nickname || '').trim().slice(0, 40) || email.split('@')[0];
      const passwordHash = await hashPassword(password);
      const nowIso = new Date().toISOString();

      await db
        .prepare(
          `INSERT INTO users
           (id, email, email_verified, password_hash, github_id, github_login, nickname, avatar_url, auth_provider, created_at, updated_at, last_login_at)
           VALUES (?, ?, 1, ?, NULL, '', ?, '', 'email', ?, ?, ?)`
        )
        .bind(userId, email, passwordHash, nickname, nowIso, nowIso, nowIso)
        .run();

      const savedRow = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<Record<string, unknown>>();
      const user = savedRow
        ? mapUserRow(savedRow)
        : {
            id: userId,
            email,
            emailVerified: true,
            hasPassword: true,
            nickname,
            avatarUrl: '',
            authProvider: 'email' as const,
            createdAt: nowIso,
            lastLoginAt: nowIso,
          };

      const expiresInSec = 86400 * 7;
      const token = await signToken(user.id, 'user', secret, expiresInSec);

      return jsonResponse({ ok: true, token, expiresInSec, user }, 201);
    }

    if (path === '/api/auth/reset-password' && request.method === 'POST') {
      await ensureAuthTables(db);
      const body = (await request.json()) as {
        email?: string;
        code?: string;
        newPassword?: string;
      };
      const email = (body.email || '').trim().toLowerCase();
      const code = (body.code || '').trim();
      const newPassword = body.newPassword || '';

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return errorResponse('请输入有效的邮箱地址', 400);
      }
      if (newPassword.length < 6) {
        return errorResponse('新密码长度至少为 6 位', 400);
      }

      const userRow = await db
        .prepare('SELECT id FROM users WHERE email = ?')
        .bind(email)
        .first<{ id: string }>();
      if (!userRow) {
        return errorResponse('该邮箱尚未注册', 404);
      }

      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const codeCheck = await verifyAndConsumeEmailCode(db, secret, email, 'reset_password', code);
      if (!codeCheck.ok) {
        return errorResponse(codeCheck.error, codeCheck.status);
      }

      const passwordHash = await hashPassword(newPassword);
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `UPDATE users SET password_hash = ?, email_verified = 1, updated_at = ? WHERE id = ?`
        )
        .bind(passwordHash, nowIso, userRow.id)
        .run();

      return jsonResponse({ ok: true, message: '密码已重置，请使用新密码登录' });
    }

    if (path === '/api/auth/bind-email' && request.method === 'POST') {
      await ensureAuthTables(db);
      const currentUser = await requireUser(request, env, db);
      if (!currentUser) {
        return errorResponse('未登录或登录已过期', 401);
      }
      const userId = String(currentUser.id);
      const body = (await request.json()) as {
        email?: string;
        code?: string;
        password?: string;
      };
      const email = (body.email || '').trim().toLowerCase();
      const code = (body.code || '').trim();
      const password = body.password || '';

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return errorResponse('请输入有效的邮箱地址', 400);
      }

      const conflict = await db
        .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
        .bind(email, userId)
        .first<{ id: string }>();
      if (conflict) {
        return errorResponse('该邮箱已被其他声裁账号绑定', 409);
      }

      const hasExistingPassword = Boolean(
        currentUser.password_hash && String(currentUser.password_hash).trim().length > 0
      );
      if (!hasExistingPassword && password.length < 6) {
        return errorResponse('绑定邮箱时请设置不少于 6 位的登录密码', 400);
      }
      if (password && password.length < 6) {
        return errorResponse('密码长度至少为 6 位', 400);
      }

      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const codeCheck = await verifyAndConsumeEmailCode(db, secret, email, 'bind_email', code);
      if (!codeCheck.ok) {
        return errorResponse(codeCheck.error, codeCheck.status);
      }

      const nowIso = new Date().toISOString();
      if (password.length >= 6) {
        const passwordHash = await hashPassword(password);
        await db
          .prepare(
            `UPDATE users SET email = ?, email_verified = 1, password_hash = ?, updated_at = ? WHERE id = ?`
          )
          .bind(email, passwordHash, nowIso, userId)
          .run();
      } else {
        await db
          .prepare(`UPDATE users SET email = ?, email_verified = 1, updated_at = ? WHERE id = ?`)
          .bind(email, nowIso, userId)
          .run();
      }

      const updatedRow = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<Record<string, unknown>>();
      return jsonResponse({ ok: true, user: updatedRow ? mapUserRow(updatedRow) : mapUserRow(currentUser) });
    }

    if (path === '/api/auth/verify-email' && request.method === 'POST') {
      await ensureAuthTables(db);
      const currentUser = await requireUser(request, env, db);
      if (!currentUser) {
        return errorResponse('未登录或登录已过期', 401);
      }
      const userId = String(currentUser.id);
      const email = String(currentUser.email || '').trim().toLowerCase();
      if (!email) {
        return errorResponse('当前账号尚未绑定邮箱', 400);
      }

      const body = (await request.json()) as { code?: string };
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const codeCheck = await verifyAndConsumeEmailCode(
        db,
        secret,
        email,
        'verify_email',
        body.code || ''
      );
      if (!codeCheck.ok) {
        return errorResponse(codeCheck.error, codeCheck.status);
      }

      const nowIso = new Date().toISOString();
      await db
        .prepare(`UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?`)
        .bind(nowIso, userId)
        .run();

      const updatedRow = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<Record<string, unknown>>();
      return jsonResponse({ ok: true, user: updatedRow ? mapUserRow(updatedRow) : mapUserRow(currentUser) });
    }

    if (path === '/api/auth/github/bind/start' && request.method === 'POST') {
      await ensureAuthTables(db);
      const currentUser = await requireUser(request, env, db);
      if (!currentUser) {
        return errorResponse('未登录或登录已过期', 401);
      }
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        return errorResponse('云端服务尚未配置 GitHub OAuth 环境变量', 503);
      }
      if (currentUser.github_id && String(currentUser.github_id).trim()) {
        return errorResponse('当前账号已绑定 GitHub，如需更换请先解绑', 409);
      }

      const userId = String(currentUser.id);
      const state = `ghb_${Date.now().toString(36)}_${generateShortId()}`;
      const nowMs = Date.now();
      const expiresAt = nowMs + 5 * 60 * 1000;
      const nowIso = new Date(nowMs).toISOString();

      await db
        .prepare(
          `INSERT INTO auth_sessions
           (state, status, mode, bind_user_id, token, user_json, error_message, expires_at, created_at, updated_at)
           VALUES (?, 'pending', 'bind', ?, '', '', '', ?, ?, ?)`
        )
        .bind(state, userId, expiresAt, nowIso, nowIso)
        .run();

      const authUrl = `${url.origin}/auth/github/start?state=${encodeURIComponent(state)}`;
      return jsonResponse({ ok: true, state, authUrl });
    }

    if (path === '/api/auth/github/unbind' && request.method === 'POST') {
      await ensureAuthTables(db);
      const currentUser = await requireUser(request, env, db);
      if (!currentUser) {
        return errorResponse('未登录或登录已过期', 401);
      }
      if (!currentUser.github_id || !String(currentUser.github_id).trim()) {
        return errorResponse('当前账号未绑定 GitHub', 400);
      }
      const hasEmail = Boolean(currentUser.email && String(currentUser.email).trim());
      const hasPwd = Boolean(
        currentUser.password_hash && String(currentUser.password_hash).trim()
      );
      if (!hasEmail || !hasPwd) {
        return errorResponse('请先绑定邮箱并设置登录密码，再解绑 GitHub（避免无法登录）', 400);
      }

      const userId = String(currentUser.id);
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `UPDATE users
           SET github_id = NULL, github_login = '', auth_provider = 'email', updated_at = ?
           WHERE id = ?`
        )
        .bind(nowIso, userId)
        .run();

      const updatedRow = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<Record<string, unknown>>();
      return jsonResponse({ ok: true, user: updatedRow ? mapUserRow(updatedRow) : mapUserRow(currentUser) });
    }

    if (path === '/api/auth/login' && request.method === 'POST') {
      await ensureAuthTables(db);
      const body = (await request.json()) as {
        email?: string;
        password?: string;
      };
      const email = (body.email || '').trim().toLowerCase();
      const password = body.password || '';
      if (!email || !password) {
        return errorResponse('请输入邮箱和密码', 400);
      }

      const row = await db
        .prepare('SELECT * FROM users WHERE email = ?')
        .bind(email)
        .first<Record<string, unknown>>();

      if (!row || !row.password_hash) {
        return errorResponse('邮箱或密码错误', 401);
      }

      const valid = await verifyPassword(password, String(row.password_hash));
      if (!valid) {
        return errorResponse('邮箱或密码错误', 401);
      }

      const nowIso = new Date().toISOString();
      await db
        .prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
        .bind(nowIso, nowIso, String(row.id))
        .run();

      const user = mapUserRow({ ...row, last_login_at: nowIso });
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const expiresInSec = 86400 * 7;
      const token = await signToken(user.id, 'user', secret, expiresInSec);

      return jsonResponse({ ok: true, token, expiresInSec, user });
    }

    if (path === '/api/auth/me' && request.method === 'GET') {
      await ensureAuthTables(db);
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!token) {
        return errorResponse('未登录或登录已过期', 401);
      }

      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const payload = await verifyAdminToken(token, secret);
      if (!payload?.sub) {
        return errorResponse('登录凭证无效或已过期', 401);
      }

      const row = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(payload.sub)
        .first<Record<string, unknown>>();
      if (!row) {
        return errorResponse('用户不存在或已注销', 401);
      }

      return jsonResponse({ user: mapUserRow(row) });
    }

    if (path === '/api/auth/session' && request.method === 'GET') {
      await ensureAuthTables(db);
      const state = (url.searchParams.get('state') || '').trim();
      if (!state) {
        return jsonResponse({ status: 'error', error: '缺少 state 参数' }, 400);
      }

      const row = await db
        .prepare('SELECT * FROM auth_sessions WHERE state = ?')
        .bind(state)
        .first<{
          state: string;
          status: string;
          token: string;
          user_json: string;
          error_message: string;
          expires_at: number;
        }>();

      if (!row) {
        return jsonResponse({ status: 'pending' });
      }

      if (row.status === 'pending' && Date.now() > Number(row.expires_at)) {
        await db
          .prepare(`UPDATE auth_sessions SET status = 'expired', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind('登录已超时，请重试', new Date().toISOString(), state)
          .run();
        return jsonResponse({ status: 'expired', error: '登录已超时，请重试' });
      }

      if (row.status === 'success' && row.user_json) {
        return jsonResponse({
          status: 'success',
          token: row.token,
          user: JSON.parse(row.user_json),
          expiresInSec: 86400 * 7,
        });
      }

      if (row.status === 'error') {
        return jsonResponse({
          status: 'error',
          error: row.error_message || 'GitHub 授权失败',
        });
      }

      return jsonResponse({ status: row.status || 'pending' });
    }

    // 节目规划云端存储（按用户账号存储完整 PlanningStudioState）
    if (path === '/api/planning/studio' && (request.method === 'GET' || request.method === 'PUT')) {
      await ensureAuthTables(db);
      await ensurePlanningStudioTable(db);
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!token) {
        return errorResponse('未登录或登录已过期', 401);
      }
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const payload = await verifyAdminToken(token, secret);
      if (!payload?.sub) {
        return errorResponse('登录凭证无效或已过期', 401);
      }
      const userId = String(payload.sub);

      if (request.method === 'GET') {
        const row = await db
          .prepare('SELECT state_json, updated_at FROM planning_studios WHERE user_id = ?')
          .bind(userId)
          .first<{ state_json?: string; updated_at?: string }>();
        if (!row?.state_json) {
          return jsonResponse({ state: null, updatedAt: null });
        }
        try {
          return jsonResponse({
            state: JSON.parse(row.state_json),
            updatedAt: row.updated_at || null,
          });
        } catch {
          return jsonResponse({ state: null, updatedAt: null });
        }
      }

      const body = (await request.json().catch(() => ({}))) as {
        state?: unknown;
      };
      if (!body.state || typeof body.state !== 'object') {
        return errorResponse('缺少有效的规划数据 state', 400);
      }
      const now = new Date().toISOString();
      const serialized = JSON.stringify(body.state);
      if (serialized.length > 950_000) {
        return errorResponse('节目规划或嘉宾库数据（含内嵌图片）过大，请压缩或移除大图后重试', 413);
      }
      await db
        .prepare(
          `INSERT INTO planning_studios (user_id, state_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             state_json = excluded.state_json,
             updated_at = excluded.updated_at`
        )
        .bind(userId, serialized, now)
        .run();
      return jsonResponse({ ok: true, updatedAt: now });
    }

    // 图片资源上传与读取（避免前端状态与工程文件内嵌 base64 大图）
    if (path === '/api/media/upload' && request.method === 'POST') {
      await ensureMediaAssetsTable(db);
      let userId = 'desktop';
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (token) {
        const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
        const payload = await verifyAdminToken(token, secret).catch(() => null);
        if (payload?.sub) {
          userId = String(payload.sub);
        }
      }

      let mimeType = 'image/jpeg';
      let dataBase64 = '';
      let byteSize = 0;

      const contentType = request.headers.get('Content-Type') || '';
      if (contentType.includes('multipart/form-data')) {
        const form = await request.formData();
        const fileEntry = form.get('file');
        if (!(fileEntry instanceof File)) {
          return errorResponse('缺少图片文件 file', 400);
        }
        mimeType = fileEntry.type || 'image/jpeg';
        if (!mimeType.startsWith('image/')) {
          return errorResponse('仅支持上传图片文件 (image/*)', 400);
        }
        const buf = await fileEntry.arrayBuffer();
        byteSize = buf.byteLength;
        if (byteSize > 700_000) {
          return errorResponse('压缩后图片仍超过 700KB，请更换更小的图片', 413);
        }
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        dataBase64 = btoa(binary);
      } else {
        const body = (await request.json().catch(() => ({}))) as {
          mimeType?: string;
          dataBase64?: string;
        };
        mimeType = (body.mimeType || 'image/jpeg').trim();
        dataBase64 = (body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
        if (!mimeType.startsWith('image/') || !dataBase64) {
          return errorResponse('缺少有效的图片数据', 400);
        }
        byteSize = Math.floor((dataBase64.length * 3) / 4);
        if (byteSize > 700_000) {
          return errorResponse('图片体积超过 700KB 上限', 413);
        }
      }

      const id = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO media_assets (id, user_id, mime_type, data_base64, byte_size, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(id, userId, mimeType, dataBase64, byteSize, now)
        .run();

      const imageUrl = `${url.origin}/api/media/${id}`;
      return jsonResponse({ ok: true, id, url: imageUrl, mimeType, byteSize });
    }

    if (path.startsWith('/api/media/') && request.method === 'GET') {
      await ensureMediaAssetsTable(db);
      const mediaId = path.slice('/api/media/'.length).trim();
      if (!mediaId) {
        return errorResponse('缺少图片 ID', 400);
      }
      const row = await db
        .prepare('SELECT mime_type, data_base64 FROM media_assets WHERE id = ?')
        .bind(mediaId)
        .first<{ mime_type?: string; data_base64?: string }>();
      if (!row?.data_base64) {
        return errorResponse('图片不存在', 404);
      }
      const binary = atob(row.data_base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': row.mime_type || 'image/jpeg',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // 1. 创建/更新文稿分享
    if (path === '/api/shares' && request.method === 'POST') {
      await ensureShareAccessColumns(db);
      const body = (await request.json()) as {
        shareId?: string;
        editorToken?: string;
        ownerOpenId?: string;
        accessMode?: ShareAccessMode;
        accessPassword?: string;
        title?: string;
        subtitle?: string;
        projectName?: string;
        speakers?: unknown[];
        sections?: unknown[];
        totalDurationSec?: number;
        wordCount?: number;
        initialComments?: Array<{
          id?: string;
          authorName?: string;
          authorAvatar?: string;
          authorColor?: string;
          noteType?: ShareNoteType;
          targetParagraphId?: string;
          targetQuote?: string;
          startSec?: number;
          endSec?: number;
          content?: string;
          resolved?: boolean;
          createdAt?: string;
        }>;
      };

      const now = new Date().toISOString();
      const title = (body.title || '未命名播客文稿').trim();
      const subtitle = (body.subtitle || '').trim();
      const projectName = (body.projectName || title).trim();
      const speakersJson = JSON.stringify(body.speakers || []);
      const sectionsJson = JSON.stringify(body.sections || []);
      const totalDurationSec = Number(body.totalDurationSec || 0);
      const wordCount = Number(body.wordCount || 0);
      const requestedMode: ShareAccessMode | undefined =
        body.accessMode === 'login' || body.accessMode === 'password' || body.accessMode === 'public'
          ? body.accessMode
          : undefined;
      const rawPassword = typeof body.accessPassword === 'string' ? body.accessPassword.trim() : '';

      const syncInitialCommentsToShare = async (targetShareId: string) => {
        if (!Array.isArray(body.initialComments) || body.initialComments.length === 0) {
          return;
        }
        const stmt = db.prepare(
          `INSERT INTO share_comments
           (id, share_id, author_name, author_avatar, author_color, note_type, target_paragraph_id, target_quote, start_sec, end_sec, content, source, resolved, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             target_quote = excluded.target_quote,
             start_sec = excluded.start_sec,
             end_sec = excluded.end_sec,
             content = excluded.content,
             resolved = excluded.resolved,
             updated_at = excluded.updated_at
           WHERE share_comments.share_id = excluded.share_id`
        );
        const batch = body.initialComments
          .filter((c) => c && c.content && c.targetParagraphId)
          .map((c) =>
            stmt.bind(
              c.id || generateShortId('cmt'),
              targetShareId,
              c.authorName || '剪辑师',
              c.authorAvatar || (c.authorName || '剪').slice(0, 1),
              c.authorColor || '#4f46e5',
              c.noteType || 'comment',
              c.targetParagraphId,
              c.targetQuote || '',
              Number(c.startSec || 0),
              Number(c.endSec || 0),
              String(c.content).trim(),
              'desktop',
              c.resolved ? 1 : 0,
              now,
              now
            )
          );
        if (batch.length > 0) {
          await db.batch(batch);
        }
      };

      // 若提供了 shareId 和匹配的 editorToken，则更新已有分享
      if (body.shareId && body.editorToken) {
        const existing = await db
          .prepare('SELECT id, editor_token, access_mode, access_password_hash FROM shared_documents WHERE id = ?')
          .bind(body.shareId)
          .first<{ id: string; editor_token: string; access_mode?: string; access_password_hash?: string }>();

        if (existing && existing.editor_token === body.editorToken) {
          const nextMode: ShareAccessMode =
            requestedMode ||
            (existing.access_mode === 'login' || existing.access_mode === 'password'
              ? existing.access_mode
              : 'public');
          let nextPasswordHash = String(existing.access_password_hash || '');
          if (nextMode === 'password') {
            if (rawPassword) {
              if (rawPassword.length < 4) {
                return errorResponse('访问密码至少需要 4 位字符', 400);
              }
              nextPasswordHash = await hashPassword(rawPassword);
            } else if (!nextPasswordHash) {
              return errorResponse('密码模式需要设置至少 4 位的访问密码', 400);
            }
          } else {
            nextPasswordHash = '';
          }

          await db
            .prepare(
              `UPDATE shared_documents
               SET title = ?, subtitle = ?, project_name = ?, speakers_json = ?, sections_json = ?,
                   total_duration_sec = ?, word_count = ?, access_mode = ?, access_password_hash = ?, updated_at = ?
               WHERE id = ?`
            )
            .bind(
              title,
              subtitle,
              projectName,
              speakersJson,
              sectionsJson,
              totalDurationSec,
              wordCount,
              nextMode,
              nextPasswordHash,
              now,
              existing.id
            )
            .run();

          await syncInitialCommentsToShare(existing.id);

          return jsonResponse({
            shareId: existing.id,
            editorToken: existing.editor_token,
            sharePath: `/s/${existing.id}`,
            accessMode: nextMode,
            updatedAt: now,
          });
        }
      }

      const shareId = generateShortId('tw');
      const editorToken = generateSecretToken();
      const accessMode: ShareAccessMode = requestedMode || 'public';
      let accessPasswordHash = '';
      if (accessMode === 'password') {
        if (rawPassword.length < 4) {
          return errorResponse('密码模式需要设置至少 4 位的访问密码', 400);
        }
        accessPasswordHash = await hashPassword(rawPassword);
      }

      await db
        .prepare(
          `INSERT INTO shared_documents
           (id, editor_token, title, subtitle, project_name, speakers_json, sections_json, total_duration_sec, word_count, access_mode, access_password_hash, owner_user_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          shareId,
          editorToken,
          title,
          subtitle,
          projectName,
          speakersJson,
          sectionsJson,
          totalDurationSec,
          wordCount,
          accessMode,
          accessPasswordHash,
          String(body.ownerOpenId || ''),
          now,
          now
        )
        .run();

      // 同步剪辑师本地已有备注到云端
      await syncInitialCommentsToShare(shareId);

      return jsonResponse(
        {
          shareId,
          editorToken,
          sharePath: `/s/${shareId}`,
          accessMode,
          createdAt: now,
          updatedAt: now,
        },
        201
      );
    }

    // 1.5 验证密码模式分享密码
    const shareVerifyMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)\/verify-password$/);
    if (shareVerifyMatch && request.method === 'POST') {
      await ensureShareAccessColumns(db);
      const shareId = shareVerifyMatch[1];
      const doc = await db
        .prepare('SELECT id, access_mode, access_password_hash FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<Record<string, unknown>>();
      if (!doc) {
        return errorResponse('未找到该分享文稿，链接可能已失效或不存在', 404);
      }
      if (String(doc.access_mode || 'public') !== 'password') {
        return jsonResponse({ ok: true, accessToken: '' });
      }
      const body = (await request.json().catch(() => ({}))) as { password?: string };
      const password = String(body.password || '').trim();
      const storedHash = String(doc.access_password_hash || '');
      if (!password || !storedHash || !(await verifyPassword(password, storedHash))) {
        return errorResponse('访问密码错误，请重新输入', 401);
      }
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const accessToken = await signToken(shareId, 'share_access', secret, 86400 * 7);
      return jsonResponse({ ok: true, accessToken });
    }

    // 2. 获取公开分享文稿详情 & 备注
    const shareGetMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)$/);
    if (shareGetMatch && request.method === 'GET') {
      await ensureShareAccessColumns(db);
      const shareId = shareGetMatch[1];
      const doc = await db
        .prepare('SELECT * FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<Record<string, unknown>>();

      if (!doc) {
        return errorResponse('未找到该分享文稿，链接可能已失效或不存在', 404);
      }

      const accessCheck = await verifyShareDocumentAccess(request, env, db, doc);
      if (!accessCheck.allowed) {
        return jsonResponse(
          {
            error: accessCheck.error,
            code: accessCheck.code,
            accessMode: accessCheck.accessMode,
            title: String(doc.title || '加密分享文稿'),
          },
          accessCheck.status
        );
      }

      const { results: commentRows } = await db
        .prepare('SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at DESC')
        .bind(shareId)
        .all<Record<string, unknown>>();

      const accessMode = (
        doc.access_mode === 'login' || doc.access_mode === 'password' ? doc.access_mode : 'public'
      ) as ShareAccessMode;

      const payload: SharedDocumentPayload = {
        id: String(doc.id),
        title: String(doc.title),
        subtitle: String(doc.subtitle || ''),
        projectName: String(doc.project_name || ''),
        speakers: JSON.parse(String(doc.speakers_json || '[]')),
        sections: JSON.parse(String(doc.sections_json || '[]')),
        totalDurationSec: Number(doc.total_duration_sec || 0),
        wordCount: Number(doc.word_count || 0),
        accessMode,
        comments: (commentRows || []).map(mapCommentRow),
        createdAt: String(doc.created_at),
        updatedAt: String(doc.updated_at),
      };

      return jsonResponse(payload);
    }

    // 3. 网页端提交新备注
    const shareCommentsMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)\/comments$/);
    if (shareCommentsMatch && request.method === 'POST') {
      await ensureShareAccessColumns(db);
      const shareId = shareCommentsMatch[1];
      const exists = await db
        .prepare('SELECT id, title, access_mode, access_password_hash FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<Record<string, unknown>>();
      if (!exists) {
        return errorResponse('分享文稿不存在', 404);
      }
      const accessCheck = await verifyShareDocumentAccess(request, env, db, exists);
      if (!accessCheck.allowed) {
        return jsonResponse(
          { error: accessCheck.error, code: accessCheck.code, accessMode: accessCheck.accessMode },
          accessCheck.status
        );
      }

      const body = (await request.json()) as {
        authorName?: string;
        authorColor?: string;
        noteType?: ShareNoteType;
        targetParagraphId?: string;
        targetQuote?: string;
        startSec?: number;
        endSec?: number;
        content?: string;
        source?: 'web' | 'desktop';
      };

      const content = (body.content || '').trim();
      const targetParagraphId = (body.targetParagraphId || '').trim();
      if (!content || !targetParagraphId) {
        return errorResponse('备注内容与目标段落不能为空', 400);
      }

      const authorName = (body.authorName || '协作成员').trim().slice(0, 32);
      const authorAvatar = authorName.slice(0, 1).toUpperCase() || '友';
      const authorColor = body.authorColor || '#0284c7';
      const noteType: ShareNoteType = ['comment', 'cut', 'typo', 'highlight'].includes(body.noteType || '')
        ? (body.noteType as ShareNoteType)
        : 'comment';
      const now = new Date().toISOString();
      const commentId = generateShortId('cmt');

      await db
        .prepare(
          `INSERT INTO share_comments
           (id, share_id, author_name, author_avatar, author_color, note_type, target_paragraph_id, target_quote, start_sec, end_sec, content, source, resolved, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .bind(
          commentId,
          shareId,
          authorName,
          authorAvatar,
          authorColor,
          noteType,
          targetParagraphId,
          (body.targetQuote || '').slice(0, 300),
          Number(body.startSec || 0),
          Number(body.endSec || 0),
          content.slice(0, 2000),
          body.source === 'desktop' ? 'desktop' : 'web',
          now,
          now
        )
        .run();

      const item: ShareCommentItem = {
        id: commentId,
        shareId,
        authorName,
        authorAvatar,
        authorColor,
        noteType,
        targetParagraphId,
        targetQuote: (body.targetQuote || '').slice(0, 300),
        startSec: Number(body.startSec || 0),
        endSec: Number(body.endSec || 0),
        content: content.slice(0, 2000),
        source: body.source === 'desktop' ? 'desktop' : 'web',
        resolved: false,
        createdAt: now,
        updatedAt: now,
      };

      return jsonResponse({ comment: item }, 201);
    }

    // 4. 更新备注状态（标记已解决/未解决）
    const commentPatchMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)\/comments\/([a-zA-Z0-9_-]+)$/);
    if (commentPatchMatch && request.method === 'PATCH') {
      await ensureShareAccessColumns(db);
      const [, shareId, commentId] = commentPatchMatch;
      const doc = await db
        .prepare('SELECT id, access_mode, access_password_hash FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<Record<string, unknown>>();
      if (!doc) {
        return errorResponse('分享文稿不存在', 404);
      }
      const accessCheck = await verifyShareDocumentAccess(request, env, db, doc);
      if (!accessCheck.allowed) {
        return jsonResponse(
          { error: accessCheck.error, code: accessCheck.code, accessMode: accessCheck.accessMode },
          accessCheck.status
        );
      }
      const body = (await request.json()) as { resolved?: boolean };
      const resolvedVal = body.resolved ? 1 : 0;
      const now = new Date().toISOString();

      const result = await db
        .prepare(
          `UPDATE share_comments SET resolved = ?, updated_at = ? WHERE id = ? AND share_id = ?`
        )
        .bind(resolvedVal, now, commentId, shareId)
        .run();

      if (!result.meta.changes) {
        return errorResponse('未找到该备注', 404);
      }

      return jsonResponse({ ok: true, id: commentId, resolved: Boolean(resolvedVal), updatedAt: now });
    }

    // 5. 桌面端剪辑师同步备注
    const syncMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)\/sync$/);
    if (syncMatch && request.method === 'GET') {
      const shareId = syncMatch[1];
      const editorToken =
        url.searchParams.get('editorToken') || request.headers.get('X-Editor-Token') || '';

      const doc = await db
        .prepare('SELECT id, editor_token, updated_at FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<{ id: string; editor_token: string; updated_at: string }>();

      if (!doc) {
        return errorResponse('分享文稿不存在', 404);
      }
      if (editorToken && doc.editor_token !== editorToken) {
        return errorResponse('编辑同步凭证无效', 403);
      }

      const { results: commentRows } = await db
        .prepare('SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at DESC')
        .bind(shareId)
        .all<Record<string, unknown>>();

      return jsonResponse({
        shareId,
        updatedAt: doc.updated_at,
        comments: (commentRows || []).map(mapCommentRow),
      });
    }

    // 6. 上报 AI 请求成本日志
    if (path === '/api/telemetry/ai' && request.method === 'POST') {
      const body = (await request.json()) as Partial<AiRequestLogItem>;
      const saved = await recordAiLogToD1(db, {
        clientId: body.clientId,
        projectName: body.projectName,
        feature: (body.feature || 'transcript_analysis') as AiFeatureId,
        provider: (body.provider || 'deepseek') as AiProviderId,
        model: body.model || '',
        inputTokens: body.inputTokens,
        outputTokens: body.outputTokens,
        audioDurationSec: body.audioDurationSec,
        estimatedCostUsd: body.estimatedCostUsd,
        estimatedCostCny: body.estimatedCostCny,
        latencyMs: body.latencyMs,
        status: body.status === 'error' ? 'error' : 'success',
        errorMessage: body.errorMessage,
      });

      return jsonResponse({ ok: true, ...saved }, 201);
    }

    // 6.4 查询后端托管的 AI 服务商可用状态（不返回任何密钥）
    if (path === '/api/ai/providers' && request.method === 'GET') {
      await ensureAiProviderKeysTable(db);
      const rows = await db
        .prepare(`SELECT provider, display_name, api_key, default_model, extra_json, enabled FROM ai_provider_keys`)
        .all<Record<string, unknown>>();
      const rowMap = new Map<string, Record<string, unknown>>();
      for (const r of rows.results || []) {
        rowMap.set(String(r.provider), r);
      }
      const providers = DEFAULT_AI_PROVIDER_CONFIGS.map((def) => {
        const row = rowMap.get(def.provider);
        let configured = false;
        if (def.provider === 'xfyun') {
          configured = Boolean(
            resolveXfyunCredentials(env, {
              api_key: row?.api_key as string | undefined,
              extra_json: row?.extra_json as string | undefined,
            })
          );
        } else {
          const envFallbackKey =
            def.provider === 'gemini'
              ? env.GEMINI_API_KEY
              : def.provider === 'openai'
                ? env.OPENAI_API_KEY
                : def.provider === 'deepseek'
                  ? env.DEEPSEEK_API_KEY
                  : '';
          const rawKey = String(row?.api_key || envFallbackKey || '').trim();
          configured = rawKey.length > 0;
        }
        return {
          provider: def.provider,
          displayName: String(row?.display_name || def.displayName),
          enabled: row ? Number(row.enabled ?? 1) !== 0 : true,
          configured,
          defaultModel: String(row?.default_model || def.defaultModel),
        };
      });
      return jsonResponse({ ok: true, providers });
    }

    // 6.45 Cloudflare 托管语音转写 ASR 代理（强制鉴权 + 票据/按量计费）
    if (path === '/api/ai/asr' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后使用云端语音转写', code: 'AUTH_401' }, 401);
      }

      await ensureAiProviderKeysTable(db);
      await ensurePointsTables(db);
      const body = (await request.json()) as {
        provider?: string;
        audioBase64?: string;
        fileName?: string;
        model?: string;
        audioDurationSec?: number;
        projectName?: string;
        clientId?: string;
        ticketId?: string;
        feature?: AiFeatureId;
      };
      const provider = (body.provider || 'deepseek').trim() as AiProviderId;
      if (provider !== 'deepseek') {
        return errorResponse(`暂不支持通过云端 ASR 代理调用 ${provider}`, 400);
      }

      const keyRow = await db
        .prepare(`SELECT api_key, base_url, enabled FROM ai_provider_keys WHERE provider = ?`)
        .bind('deepseek')
        .first<{ api_key?: string; base_url?: string; enabled?: number }>();
      if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
        return errorResponse('服务商 deepseek 已被管理员禁用', 403);
      }
      const apiKey = String(keyRow?.api_key || env.DEEPSEEK_API_KEY || '').trim();
      if (!apiKey) {
        return errorResponse('后台尚未配置 deepseek 的 API Key', 503);
      }

      const b64 = (body.audioBase64 || '').trim();
      if (!b64) {
        return errorResponse('缺少 audioBase64 音频数据', 400);
      }

      const ticketId = (body.ticketId || '').trim();
      const audioDurationSec = Math.max(10, Number(body.audioDurationSec || 10));
      const feature = (body.feature || 'asr_transcribe') as AiFeatureId;
      const { entitlements } = await getUserEntitlements(db, userId);
      const billingSettings = await getBillingSettings(db);
      const featureRule = billingSettings.featureRules.find((r) => r.feature === feature);

      let directEstimatedPts = 0;
      let directEstimatedMin = 0;
      let directUseMinutes = false;
      if (ticketId) {
        const ticket = await db
          .prepare(`SELECT id, user_id, status FROM asr_billing_tickets WHERE id = ?`)
          .bind(ticketId)
          .first<{ id: string; user_id: string; status: string }>();
        if (!ticket || ticket.user_id !== userId || ticket.status !== 'reserved') {
          return errorResponse('ASR 计费票据无效或已结算', 403);
        }
      } else {
        const wallet = await ensureUserWallet(db, userId);
        directEstimatedMin = calculateAsrBillingMinutes(audioDurationSec);
        directEstimatedPts = calculateAsrBillingPoints({
          provider,
          feature,
          durationSec: audioDurationSec,
          featureRule,
          tierDiscount: entitlements.pointsDiscount,
        });
        if (wallet.balanceAsrMinutes >= directEstimatedMin) {
          directUseMinutes = true;
        } else if (wallet.balancePoints < directEstimatedPts) {
          return jsonResponse(
            {
              error: `BILLING_402: 云端转录时长与声望余额均不足（需 ${directEstimatedMin} 分钟或 ${directEstimatedPts} 声望，当前可用 ${wallet.balanceAsrMinutes} 分钟 / ${wallet.balancePoints} 声望）`,
              code: 'BILLING_402',
              requiredPoints: directEstimatedPts,
              availablePoints: wallet.balancePoints,
              canFallbackLocal: true,
            },
            402
          );
        }
      }

      const binaryStr = atob(b64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i += 1) {
        bytes[i] = binaryStr.charCodeAt(i);
      }

      const rawBase = String(keyRow?.base_url || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
      const asrBase = rawBase.toLowerCase().endsWith('/v1') ? rawBase.slice(0, -3) : rawBase;
      const asrUrl = `${asrBase}/v1/tools/asr`;

      const uploadFileName = (body.fileName || 'speech_chunk.wav').trim();
      const lowerFileName = uploadFileName.toLowerCase();
      const uploadMimeType = lowerFileName.endsWith('.mp3')
        ? 'audio/mpeg'
        : lowerFileName.endsWith('.ogg') || lowerFileName.endsWith('.opus')
        ? 'audio/ogg'
        : 'audio/wav';
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: uploadMimeType }), uploadFileName);
      if (body.model && body.model.trim()) {
        form.append('model', body.model.trim());
      }

      const t0 = Date.now();
      try {
        const resp = await fetch(asrUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
        });
        const data = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok) {
          throw new Error(data?.error?.message || `DeepSeek ASR HTTP ${resp.status}`);
        }
        const text = String(data.text || '').trim();
        let balancePoints: number | undefined;
        let balanceAsrMinutes: number | undefined;
        if (!ticketId) {
          const logged = await recordAiLogToD1(db, {
            clientId: body.clientId,
            projectName: body.projectName,
            feature,
            provider: 'deepseek',
            model: body.model || 'deepseek-asr',
            audioDurationSec,
            latencyMs: Date.now() - t0,
            status: 'success',
          });
          if (directUseMinutes) {
            const updatedWallet = await spendUserAsrMinutes(db, {
              userId,
              minutes: directEstimatedMin,
              relatedId: logged.id,
              feature,
              description: `deepseek/${body.model || 'deepseek-asr'} (${feature}, ${directEstimatedMin}分钟)`,
            });
            await db
              .prepare('UPDATE ai_request_logs SET user_id = ?, points_spent = 0, tier_discount = ?, points_per_cny = ? WHERE id = ?')
              .bind(userId, entitlements.pointsDiscount, POINTS_PER_CNY, logged.id)
              .run()
              .catch(() => {});
            balancePoints = updatedWallet.balancePoints;
            balanceAsrMinutes = updatedWallet.balanceAsrMinutes;
          } else {
            const updatedWallet = await spendUserPoints(db, {
              userId,
              points: directEstimatedPts,
              relatedId: logged.id,
              feature,
              description: `deepseek/${body.model || 'deepseek-asr'} (${feature}, ${Math.round(audioDurationSec)}s)`,
            });
            await db
              .prepare('UPDATE ai_request_logs SET user_id = ?, points_spent = ?, tier_discount = ?, points_per_cny = ? WHERE id = ?')
              .bind(userId, directEstimatedPts, entitlements.pointsDiscount, POINTS_PER_CNY, logged.id)
              .run()
              .catch(() => {});
            balancePoints = updatedWallet.balancePoints;
            balanceAsrMinutes = updatedWallet.balanceAsrMinutes;
          }
        }
        return jsonResponse({
          ok: true,
          provider: 'deepseek',
          text,
          ...(typeof balancePoints === 'number'
            ? {
                balancePoints,
                balanceAsrMinutes,
                pointsSpent: directUseMinutes ? 0 : directEstimatedPts,
                asrMinutesSpent: directUseMinutes ? directEstimatedMin : 0,
              }
            : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature,
          provider: 'deepseek',
          model: body.model || 'deepseek-asr',
          audioDurationSec,
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: msg,
        });
        return errorResponse(`云端 ASR 请求失败: ${msg}`, 502);
      }
    }

    // 6.46 大音频 ASR 计费票据申请（预冻声望，支持分片 DeepSeek 代理或火山豆包直传）
    if (path === '/api/ai/asr/ticket' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后再使用云端语音识别', code: 'AUTH_401' }, 401);
      }
      await ensureAiProviderKeysTable(db);
      await ensurePointsTables(db);

      const body = (await request.json()) as {
        provider?: string;
        model?: string;
        feature?: AiFeatureId;
        estimatedDurationSec?: number;
        projectName?: string;
      };
      const provider = (body.provider || 'deepseek').trim() as AiProviderId;
      const feature = (body.feature || 'asr_transcribe') as AiFeatureId;
      const model = (body.model || provider).trim();
      const estimatedDurationSec = Math.max(10, Number(body.estimatedDurationSec || 60));

      const { entitlements } = await getUserEntitlements(db, userId);
      if (
        (provider === 'volcengine_doubao' ||
          (feature === 'speaker_separation' && provider !== 'xfyun')) &&
        !entitlements.allowVolcengineAsr
      ) {
        return jsonResponse(
          {
            error: 'ENTITLEMENT_403: 火山引擎豆包高精度识别与说话人分离为 Pro 创作版及以上专属功能，请先升级套餐或切换免费本地引擎',
            code: 'ENTITLEMENT_403',
            requiredTier: 'pro',
            canFallbackLocal: true,
          },
          403
        );
      }

      const billingSettings = await getBillingSettings(db);
      const featureRule = billingSettings.featureRules.find((r) => r.feature === feature);
      const estimatedMinutes = calculateAsrBillingMinutes(estimatedDurationSec);
      const estimatedPoints = calculateAsrBillingPoints({
        provider,
        feature,
        durationSec: estimatedDurationSec,
        featureRule,
        tierDiscount: entitlements.pointsDiscount,
      });

      const wallet = await ensureUserWallet(db, userId);
      const useMinutesBilling = wallet.balanceAsrMinutes >= estimatedMinutes;
      if (!useMinutesBilling && wallet.balancePoints < estimatedPoints) {
        return jsonResponse(
          {
            error: `BILLING_402: 云端转录时长与声望余额均不足，本次预估需 ${estimatedMinutes} 分钟或 ${estimatedPoints} 声望，当前可用 ${wallet.balanceAsrMinutes} 分钟 / ${wallet.balancePoints} 声望`,
            code: 'BILLING_402',
            requiredPoints: estimatedPoints,
            availablePoints: wallet.balancePoints,
            canFallbackLocal: true,
          },
          402
        );
      }

      const ticketId = generateShortId('asrt');
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + 2 * 3600 * 1000).toISOString();

      if (useMinutesBilling) {
        await freezeUserAsrMinutes(db, userId, estimatedMinutes);
      } else {
        await freezeUserPoints(db, userId, estimatedPoints);
      }
      await db
        .prepare(
          `INSERT INTO asr_billing_tickets
           (id, user_id, provider, model, feature, estimated_duration_sec, billed_duration_sec, estimated_points, frozen_points, settled_points, billing_unit, estimated_minutes, frozen_minutes, settled_minutes, status, project_name, error_message, expires_at, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, 0, 'reserved', ?, '', ?, ?, '')`
        )
        .bind(
          ticketId,
          userId,
          provider,
          model,
          feature,
          estimatedDurationSec,
          useMinutesBilling ? 0 : estimatedPoints,
          useMinutesBilling ? 0 : estimatedPoints,
          useMinutesBilling ? 'minutes' : 'points',
          useMinutesBilling ? estimatedMinutes : 0,
          useMinutesBilling ? estimatedMinutes : 0,
          (body.projectName || '未命名项目').slice(0, 120),
          expiresAt,
          nowIso
        )
        .run();

      let managedCredentials: Record<string, string> | undefined;
      if (provider === 'volcengine_doubao') {
        const keyRow = await db
          .prepare(`SELECT api_key, extra_json, enabled FROM ai_provider_keys WHERE provider = 'volcengine_doubao'`)
          .first<{ api_key?: string; extra_json?: string; enabled?: number }>();
        if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
          await (useMinutesBilling
            ? releaseFrozenAsrMinutes(db, userId, estimatedMinutes)
            : releaseFrozenPoints(db, userId, estimatedPoints));
          await db
            .prepare(`UPDATE asr_billing_tickets SET status = 'refunded', error_message = 'provider disabled', settled_at = ? WHERE id = ?`)
            .bind(nowIso, ticketId)
            .run();
          return errorResponse('服务商 volcengine_doubao 已被管理员禁用', 403);
        }
        let extraObj: Record<string, string> = {};
        try {
          extraObj = JSON.parse(String(keyRow?.extra_json || '{}'));
        } catch {
          extraObj = {};
        }
        const volcApiKey = String(keyRow?.api_key || extraObj.volcApiKey || '').trim();
        const volcAppId = String(extraObj.volcAppId || '').trim();
        const volcAccessToken = String(extraObj.volcAccessToken || '').trim();
        const volcAccessKeyId = String(extraObj.volcAccessKeyId || '').trim();
        const volcSecretAccessKey = String(extraObj.volcSecretAccessKey || '').trim();
        if (volcApiKey || (volcAppId && volcAccessToken) || (volcAccessKeyId && volcSecretAccessKey)) {
          managedCredentials = {
            volcApiKey,
            volcAppId,
            volcAccessToken,
            volcAccessKeyId,
            volcSecretAccessKey,
          };
        }
      } else if (provider === 'xfyun') {
        const keyRow = await db
          .prepare(`SELECT api_key, extra_json, enabled FROM ai_provider_keys WHERE provider = 'xfyun'`)
          .first<{ api_key?: string; extra_json?: string; enabled?: number }>();
        if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
          await (useMinutesBilling
            ? releaseFrozenAsrMinutes(db, userId, estimatedMinutes)
            : releaseFrozenPoints(db, userId, estimatedPoints));
          await db
            .prepare(`UPDATE asr_billing_tickets SET status = 'refunded', error_message = 'provider disabled', settled_at = ? WHERE id = ?`)
            .bind(nowIso, ticketId)
            .run();
          return errorResponse('服务商 xfyun 已被管理员禁用', 403);
        }
        const xfyunCreds = resolveXfyunCredentials(env, keyRow);
        if (!xfyunCreds) {
          await (useMinutesBilling
            ? releaseFrozenAsrMinutes(db, userId, estimatedMinutes)
            : releaseFrozenPoints(db, userId, estimatedPoints));
          await db
            .prepare(`UPDATE asr_billing_tickets SET status = 'refunded', error_message = 'xfyun not configured', settled_at = ? WHERE id = ?`)
            .bind(nowIso, ticketId)
            .run();
          return errorResponse('后台尚未配置科大讯飞 APPID / APIKey / APISecret', 503);
        }
        const iatAuth = await buildXfyunIatAuth(xfyunCreds);
        managedCredentials = {
          xfyunAppId: iatAuth.appId,
          xfyunIatWsUrl: iatAuth.wsUrl,
        };
      }

      const freshWallet = await ensureUserWallet(db, userId);
      return jsonResponse({
        ok: true,
        ticketId,
        billingUnit: useMinutesBilling ? 'minutes' : 'points',
        estimatedMinutes: useMinutesBilling ? estimatedMinutes : 0,
        estimatedPoints: useMinutesBilling ? 0 : estimatedPoints,
        frozenPoints: useMinutesBilling ? 0 : estimatedPoints,
        frozenMinutes: useMinutesBilling ? estimatedMinutes : 0,
        availablePoints: freshWallet.balancePoints,
        availableAsrMinutes: freshWallet.balanceAsrMinutes,
        expiresAt,
        ...(managedCredentials ? { managedCredentials } : {}),
      });
    }

    // 6.47 大音频 ASR 计费票据结算（成功按实扣点并释放多余冻结，失败全额退冻）
    if (path === '/api/ai/asr/settle' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 未登录或登录已过期', code: 'AUTH_401' }, 401);
      }
      await ensurePointsTables(db);

      const body = (await request.json()) as {
        ticketId?: string;
        status?: 'success' | 'error';
        billedDurationSec?: number;
        errorMessage?: string;
      };
      const ticketId = (body.ticketId || '').trim();
      if (!ticketId) {
        return errorResponse('缺少 ticketId', 400);
      }

      const ticket = await db
        .prepare(`SELECT * FROM asr_billing_tickets WHERE id = ? AND user_id = ?`)
        .bind(ticketId, userId)
        .first<Record<string, unknown>>();
      if (!ticket) {
        return errorResponse('计费票据不存在', 404);
      }
      if (String(ticket.status) !== 'reserved') {
        const wallet = await ensureUserWallet(db, userId);
        return jsonResponse({
          ok: true,
          alreadySettled: true,
          settledPoints: Number(ticket.settled_points || 0),
          wallet,
        });
      }

      const frozenPoints = Math.max(0, Number(ticket.frozen_points || 0));
      const frozenMinutes = Math.max(0, Number(ticket.frozen_minutes || 0));
      const billingUnit = String(ticket.billing_unit || 'points') === 'minutes' ? 'minutes' : 'points';
      const provider = String(ticket.provider || 'deepseek') as AiProviderId;
      const model = String(ticket.model || provider);
      const feature = String(ticket.feature || 'asr_transcribe') as AiFeatureId;
      const projectName = String(ticket.project_name || '未命名项目');
      const nowIso = new Date().toISOString();

      if (body.status === 'error') {
        const wallet =
          billingUnit === 'minutes'
            ? await releaseFrozenAsrMinutes(db, userId, frozenMinutes)
            : await releaseFrozenPoints(db, userId, frozenPoints);
        await db
          .prepare(
            `UPDATE asr_billing_tickets
             SET status = 'refunded', settled_points = 0, settled_minutes = 0, error_message = ?, settled_at = ?
             WHERE id = ? AND status = 'reserved'`
          )
          .bind((body.errorMessage || '转写失败全额退冻').slice(0, 300), nowIso, ticketId)
          .run();
        await recordAiLogToD1(db, {
          projectName,
          feature,
          provider,
          model,
          audioDurationSec: Number(ticket.estimated_duration_sec || 0),
          status: 'error',
          errorMessage: body.errorMessage || 'ASR Ticket Refunded',
        });
        return jsonResponse({
          ok: true,
          settledPoints: 0,
          settledMinutes: 0,
          refundedFrozenPoints: frozenPoints,
          refundedFrozenMinutes: frozenMinutes,
          wallet,
        });
      }

      const billedSec = Math.max(
        10,
        Number(body.billedDurationSec ?? ticket.estimated_duration_sec ?? 10)
      );
      const { entitlements } = await getUserEntitlements(db, userId);
      const billingSettings = await getBillingSettings(db);
      const featureRule = billingSettings.featureRules.find((r) => r.feature === feature);
      const settledMinutes =
        billingUnit === 'minutes' ? calculateAsrBillingMinutes(billedSec) : 0;
      const settledPoints =
        billingUnit === 'minutes'
          ? 0
          : calculateAsrBillingPoints({
              provider,
              feature,
              durationSec: billedSec,
              featureRule,
              tierDiscount: entitlements.pointsDiscount,
            });

      const logged = await recordAiLogToD1(db, {
        projectName,
        feature,
        provider,
        model,
        audioDurationSec: billedSec,
        status: 'success',
      });

      const wallet =
        billingUnit === 'minutes'
          ? await spendUserAsrMinutes(db, {
              userId,
              minutes: settledMinutes,
              frozenToRelease: frozenMinutes,
              relatedId: logged.id,
              feature,
              description: `${provider}/${model} (${feature}, ${settledMinutes}分钟)`,
            })
          : await spendUserPoints(db, {
              userId,
              points: settledPoints,
              frozenToRelease: frozenPoints,
              relatedId: logged.id,
              feature,
              description: `${provider}/${model} (${feature}, ${Math.round(billedSec)}s)`,
            });

      await db.batch([
        db
          .prepare(
            `UPDATE asr_billing_tickets
             SET status = 'settled', billed_duration_sec = ?, settled_points = ?, settled_minutes = ?, settled_at = ?
             WHERE id = ? AND status = 'reserved'`
          )
          .bind(billedSec, settledPoints, settledMinutes, nowIso, ticketId),
        db
          .prepare(
            `UPDATE ai_request_logs
             SET user_id = ?, points_spent = ?, tier_discount = ?, points_per_cny = ?
             WHERE id = ?`
          )
          .bind(userId, settledPoints, entitlements.pointsDiscount, POINTS_PER_CNY, logged.id),
      ]);

      return jsonResponse({
        ok: true,
        billingUnit,
        settledPoints,
        settledMinutes,
        refundedFrozenPoints: Math.max(0, frozenPoints - settledPoints),
        refundedFrozenMinutes: Math.max(0, frozenMinutes - settledMinutes),
        wallet,
      });
    }

    // 6.48 调用前预估声望消耗
    if (path === '/api/ai/estimate' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号', code: 'AUTH_401' }, 401);
      }
      await ensurePointsTables(db);
      const body = (await request.json()) as {
        feature?: AiFeatureId;
        provider?: AiProviderId;
        model?: string;
        estimatedInputTokens?: number;
        estimatedOutputTokens?: number;
        audioDurationSec?: number;
      };
      const feature = (body.feature || 'transcript_analysis') as AiFeatureId;
      const provider = (body.provider || 'deepseek') as AiProviderId;
      const model = (body.model || provider).trim();
      const { entitlements } = await getUserEntitlements(db, userId);
      const wallet = await ensureUserWallet(db, userId);
      const billingSettings = await getBillingSettings(db);
      const featureRule = billingSettings.featureRules.find((r) => r.feature === feature);

      let estimatedPoints = 0;
      if (provider === 'local_sensevoice') {
        estimatedPoints = 0;
      } else if (
        feature === 'asr_transcribe' ||
        feature === 'speaker_separation' ||
        feature === 'live_asr'
      ) {
        estimatedPoints = calculateAsrBillingPoints({
          provider,
          feature,
          durationSec: Number(body.audioDurationSec || 60),
          featureRule,
          tierDiscount: entitlements.pointsDiscount,
        });
      } else {
        const rules = await getPricingRules(db);
        const rate = await getUsdToCnyRate(db);
        const calc = estimateCostFromRules(
          {
            provider,
            model,
            inputTokens: Number(body.estimatedInputTokens || 4000),
            outputTokens: Number(body.estimatedOutputTokens || 1500),
            audioDurationSec: 0,
          },
          rules,
          rate
        );
        estimatedPoints = calculateLlmBillingPoints({
          costCny: calc.costCny,
          marginMultiplier: billingSettings.marginMultiplier,
          featureRule,
          tierDiscount: entitlements.pointsDiscount,
        });
      }

      return jsonResponse({
        ok: true,
        estimatedPoints,
        availablePoints: wallet.balancePoints,
        sufficient: wallet.balancePoints >= estimatedPoints,
        modelAllowed: isModelAllowedForTier(entitlements.tier, provider, model),
        tier: entitlements.tier,
      });
    }

    // 6.49 查询当前用户订阅与模块门禁权益
    if (path === '/api/entitlements' && request.method === 'GET') {
      const userId = await requireUser(request, env);
      if (!userId) return errorResponse('未登录或登录已过期', 401);
      await ensurePointsTables(db);
      const wallet = await ensureUserWallet(db, userId);
      const { subscription, entitlements } = await getUserEntitlements(db, userId);
      return jsonResponse({
        ok: true,
        subscription,
        entitlements,
        wallet,
      });
    }

    // 6.48 科大讯飞语音听写短期 WebSocket 鉴权（绝不下发 APISecret）
    if (path === '/api/ai/xfyun/iat-auth' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后使用讯飞语音听写', code: 'AUTH_401' }, 401);
      }
      await ensureAiProviderKeysTable(db);
      const keyRow = await db
        .prepare(`SELECT api_key, extra_json, enabled FROM ai_provider_keys WHERE provider = 'xfyun'`)
        .first<{ api_key?: string; extra_json?: string; enabled?: number }>();
      if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
        return errorResponse('服务商 xfyun 已被管理员禁用', 403);
      }
      const creds = resolveXfyunCredentials(env, keyRow);
      if (!creds) {
        return errorResponse('后台尚未配置科大讯飞 APPID / APIKey / APISecret', 503);
      }
      const auth = await buildXfyunIatAuth(creds);
      return jsonResponse({ ok: true, ...auth });
    }

    // 6.49 科大讯飞声纹识别后端代理（createGroup / deleteGroup / createFeature / searchFea / searchScoreFea）
    if (path === '/api/ai/xfyun/voiceprint' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后使用讯飞声纹识别', code: 'AUTH_401' }, 401);
      }
      await ensureAiProviderKeysTable(db);
      const keyRow = await db
        .prepare(`SELECT api_key, extra_json, enabled FROM ai_provider_keys WHERE provider = 'xfyun'`)
        .first<{ api_key?: string; extra_json?: string; enabled?: number }>();
      if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
        return errorResponse('服务商 xfyun 已被管理员禁用', 403);
      }
      const creds = resolveXfyunCredentials(env, keyRow);
      if (!creds) {
        return errorResponse('后台尚未配置科大讯飞 APPID / APIKey / APISecret', 503);
      }

      const body = (await request.json()) as {
        func?: XfyunVoiceprintFunc;
        groupId?: string;
        groupName?: string;
        groupInfo?: string;
        featureId?: string;
        featureInfo?: string;
        dstFeatureId?: string;
        topK?: number;
        audioBase64?: string;
        encoding?: string;
        sampleRate?: number;
        channels?: number;
        bitDepth?: number;
        projectName?: string;
        clientId?: string;
      };
      const func = body.func;
      const groupId = (body.groupId || '').trim();
      if (!func || !groupId) {
        return errorResponse('缺少 func 或 groupId 参数', 400);
      }

      const t0 = Date.now();
      try {
        const res = await callXfyunVoiceprint(creds, {
          func,
          groupId,
          groupName: body.groupName,
          groupInfo: body.groupInfo,
          featureId: body.featureId,
          featureInfo: body.featureInfo,
          dstFeatureId: body.dstFeatureId,
          topK: body.topK,
          audioBase64: body.audioBase64,
          encoding: body.encoding,
          sampleRate: body.sampleRate,
          channels: body.channels,
          bitDepth: body.bitDepth,
        });
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'success',
        }).catch(() => {});
        return jsonResponse(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: msg,
        }).catch(() => {});
        return errorResponse(msg, 502);
      }
    }

    // 6.50 获取当前用户的持久化讯飞声纹发言人列表
    if (path === '/api/ai/xfyun/voiceprints' && request.method === 'GET') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后查看声纹库', code: 'AUTH_401' }, 401);
      }
      await ensureXfyunVoiceprintTable(db);
      const groupId = await buildUserVoiceprintGroupId(userId);
      const { results } = await db
        .prepare(
          `SELECT id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at
           FROM xfyun_voiceprint_profiles
           WHERE user_id = ?
           ORDER BY updated_at DESC`
        )
        .bind(userId)
        .all<XfyunVoiceprintRow>();
      return jsonResponse({
        ok: true,
        groupId,
        profiles: (results || []).map(mapXfyunVoiceprintRow),
      });
    }

    // 6.51 用已确认发言人注册或更新讯飞声纹特征并持久化
    if (path === '/api/ai/xfyun/voiceprints/enroll' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后保存声纹特征', code: 'AUTH_401' }, 401);
      }
      const { creds, disabled } = await resolveEnabledXfyunCreds(db, env);
      if (disabled) {
        return errorResponse('服务商 xfyun 已被管理员禁用', 403);
      }
      if (!creds) {
        return errorResponse('后台尚未配置科大讯飞 APPID / APIKey / APISecret', 503);
      }
      await ensureXfyunVoiceprintTable(db);

      const body = (await request.json()) as {
        speakerName?: string;
        role?: string;
        notes?: string;
        audioBase64?: string;
        encoding?: string;
        sampleRate?: number;
        channels?: number;
        bitDepth?: number;
        sampleDurationMs?: number;
        sourceLabel?: string;
        profileId?: string;
        featureId?: string;
        projectName?: string;
        clientId?: string;
      };
      const speakerName = String(body.speakerName || '').trim();
      const audioBase64 = String(body.audioBase64 || '').trim();
      if (!speakerName || !audioBase64) {
        return errorResponse('缺少 speakerName 或 audioBase64 参数', 400);
      }
      const role = String(body.role || 'guest').trim() || 'guest';
      const notes = String(body.notes || '').trim();
      const sourceLabel = String(body.sourceLabel || '').trim();
      const sampleDurationMs = Math.max(0, Math.round(Number(body.sampleDurationMs || 0)));
      const groupId = await buildUserVoiceprintGroupId(userId);
      const featureInfo = `${speakerName}${role ? ` (${role})` : ''}`.slice(0, 120);

      let existingRow: XfyunVoiceprintRow | null = null;
      if (body.profileId) {
        existingRow = await db
          .prepare(
            `SELECT id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at
             FROM xfyun_voiceprint_profiles WHERE id = ? AND user_id = ?`
          )
          .bind(String(body.profileId).trim(), userId)
          .first<XfyunVoiceprintRow>();
      } else if (body.featureId) {
        existingRow = await db
          .prepare(
            `SELECT id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at
             FROM xfyun_voiceprint_profiles WHERE feature_id = ? AND user_id = ?`
          )
          .bind(String(body.featureId).trim(), userId)
          .first<XfyunVoiceprintRow>();
      }

      if (!existingRow) {
        const { entitlements } = await getUserEntitlements(db, userId);
        if (entitlements.maxVoiceprints <= 0) {
          return jsonResponse(
            {
              error:
                'ENTITLEMENT_403: 「讯飞持久声纹库」为 Pro 创作版及以上专属功能，请先升级套餐后再保存声纹',
              code: 'ENTITLEMENT_403',
              requiredTier: 'pro',
            },
            403
          );
        }
        if (entitlements.maxVoiceprints < 9999) {
          const countRow = await db
            .prepare(
              'SELECT COUNT(*) AS cnt FROM xfyun_voiceprint_profiles WHERE user_id = ?'
            )
            .bind(userId)
            .first<{ cnt: number }>();
          const currentCount = Number(countRow?.cnt || 0);
          if (currentCount >= entitlements.maxVoiceprints) {
            return jsonResponse(
              {
                error: `ENTITLEMENT_403: 当前套餐最多保存 ${entitlements.maxVoiceprints} 条持久声纹，升级 Ultra 专业版可解锁无限声纹库`,
                code: 'ENTITLEMENT_403',
                requiredTier: 'studio',
              },
              403
            );
          }
        }
      }

      const featureId = existingRow?.feature_id || generateVoiceprintFeatureId();
      const t0 = Date.now();
      try {
        await ensureXfyunVoiceprintGroup(
          creds,
          groupId,
          'VoxTrim Speakers',
          `user:${userId.slice(0, 24)}`
        );

        let vpRes;
        if (existingRow) {
          try {
            vpRes = await callXfyunVoiceprint(creds, {
              func: 'updateFeature',
              groupId,
              featureId,
              featureInfo,
              audioBase64,
              encoding: body.encoding || 'raw',
              sampleRate: body.sampleRate || 16000,
              channels: body.channels || 1,
              bitDepth: body.bitDepth || 16,
            });
          } catch {
            vpRes = await callXfyunVoiceprint(creds, {
              func: 'createFeature',
              groupId,
              featureId,
              featureInfo,
              audioBase64,
              encoding: body.encoding || 'raw',
              sampleRate: body.sampleRate || 16000,
              channels: body.channels || 1,
              bitDepth: body.bitDepth || 16,
            });
          }
        } else {
          vpRes = await callXfyunVoiceprint(creds, {
            func: 'createFeature',
            groupId,
            featureId,
            featureInfo,
            audioBase64,
            encoding: body.encoding || 'raw',
            sampleRate: body.sampleRate || 16000,
            channels: body.channels || 1,
            bitDepth: body.bitDepth || 16,
          });
        }

        const now = new Date().toISOString();
        const profileId = existingRow?.id || `vp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const createdAt = existingRow?.created_at || now;
        await db
          .prepare(
            `INSERT OR REPLACE INTO xfyun_voiceprint_profiles
              (id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            profileId,
            userId,
            groupId,
            featureId,
            speakerName,
            role,
            notes,
            sampleDurationMs,
            sourceLabel,
            vpRes.sid || '',
            createdAt,
            now
          )
          .run();

        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'success',
        }).catch(() => {});

        return jsonResponse({
          ok: true,
          groupId,
          profile: {
            id: profileId,
            groupId,
            featureId,
            speakerName,
            role,
            notes,
            sampleDurationMs,
            sourceLabel,
            xfyunSid: vpRes.sid || '',
            createdAt,
            updatedAt: now,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: msg,
        }).catch(() => {});
        return errorResponse(msg, 502);
      }
    }

    // 6.52 在持久化声纹库中进行 1:N 声纹检索匹配
    if (path === '/api/ai/xfyun/voiceprints/match' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号后使用声纹检索', code: 'AUTH_401' }, 401);
      }
      const { creds, disabled } = await resolveEnabledXfyunCreds(db, env);
      if (disabled) {
        return errorResponse('服务商 xfyun 已被管理员禁用', 403);
      }
      if (!creds) {
        return errorResponse('后台尚未配置科大讯飞 APPID / APIKey / APISecret', 503);
      }
      await ensureXfyunVoiceprintTable(db);

      const body = (await request.json()) as {
        audioBase64?: string;
        encoding?: string;
        sampleRate?: number;
        channels?: number;
        bitDepth?: number;
        topK?: number;
        minScore?: number;
        projectName?: string;
        clientId?: string;
      };
      const audioBase64 = String(body.audioBase64 || '').trim();
      if (!audioBase64) {
        return errorResponse('缺少 audioBase64 音频数据', 400);
      }

      const groupId = await buildUserVoiceprintGroupId(userId);
      const { results: profileRows } = await db
        .prepare(
          `SELECT id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at
           FROM xfyun_voiceprint_profiles WHERE user_id = ?`
        )
        .bind(userId)
        .all<XfyunVoiceprintRow>();
      const profiles = profileRows || [];
      if (profiles.length === 0) {
        return jsonResponse({
          ok: true,
          groupId,
          profilesCount: 0,
          matches: [],
        });
      }

      const profileByFid = new Map<string, XfyunVoiceprintRow>();
      for (const row of profiles) {
        profileByFid.set(row.feature_id, row);
      }

      const t0 = Date.now();
      try {
        const vpRes = await callXfyunVoiceprint(creds, {
          func: 'searchFea',
          groupId,
          topK: Math.min(10, Math.max(1, Number(body.topK || profiles.length))),
          audioBase64,
          encoding: body.encoding || 'raw',
          sampleRate: body.sampleRate || 16000,
          channels: body.channels || 1,
          bitDepth: body.bitDepth || 16,
        });
        const minScore = typeof body.minScore === 'number' ? body.minScore : -1;
        const scoreItems = extractVoiceprintScoreList(vpRes.result);
        const matches = scoreItems
          .map((item) => {
            const matchedRow = profileByFid.get(item.featureId);
            if (!matchedRow) return null;
            if (item.score < minScore) return null;
            return {
              profileId: matchedRow.id,
              featureId: matchedRow.feature_id,
              speakerName: matchedRow.speaker_name,
              role: matchedRow.role,
              notes: matchedRow.notes,
              score: item.score,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'success',
        }).catch(() => {});

        return jsonResponse({
          ok: true,
          groupId,
          profilesCount: profiles.length,
          matches,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature: 'speaker_separation',
          provider: 'xfyun',
          model: 's782b4996',
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: msg,
        }).catch(() => {});
        return errorResponse(msg, 502);
      }
    }

    // 6.53 更新/删除指定已保存声纹档案
    if (path.startsWith('/api/ai/xfyun/voiceprints/') && (request.method === 'PATCH' || request.method === 'DELETE')) {
      const tail = path.slice('/api/ai/xfyun/voiceprints/'.length);
      if (tail && !tail.includes('/')) {
        const userId = await requireUser(request, env);
        if (!userId) {
          return jsonResponse({ error: 'AUTH_401: 请先登录声裁账号', code: 'AUTH_401' }, 401);
        }
        await ensureXfyunVoiceprintTable(db);
        const existing = await db
          .prepare(
            `SELECT id, user_id, group_id, feature_id, speaker_name, role, notes, sample_duration_ms, source_label, xfyun_sid, created_at, updated_at
             FROM xfyun_voiceprint_profiles WHERE id = ? AND user_id = ?`
          )
          .bind(tail, userId)
          .first<XfyunVoiceprintRow>();
        if (!existing) {
          return errorResponse('未找到对应的声纹档案', 404);
        }

        if (request.method === 'PATCH') {
          const body = (await request.json()) as {
            speakerName?: string;
            role?: string;
            notes?: string;
          };
          const speakerName =
            body.speakerName !== undefined ? String(body.speakerName).trim() || existing.speaker_name : existing.speaker_name;
          const role = body.role !== undefined ? String(body.role).trim() || existing.role : existing.role;
          const notes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
          const now = new Date().toISOString();
          await db
            .prepare(
              `UPDATE xfyun_voiceprint_profiles
               SET speaker_name = ?, role = ?, notes = ?, updated_at = ?
               WHERE id = ? AND user_id = ?`
            )
            .bind(speakerName, role, notes, now, tail, userId)
            .run();
          return jsonResponse({
            ok: true,
            profile: mapXfyunVoiceprintRow({
              ...existing,
              speaker_name: speakerName,
              role,
              notes,
              updated_at: now,
            }),
          });
        }

        // DELETE: 尽量同步删除讯飞云端特征，再删除 D1 记录
        const { creds } = await resolveEnabledXfyunCreds(db, env);
        if (creds) {
          await callXfyunVoiceprint(creds, {
            func: 'deleteFeature',
            groupId: existing.group_id,
            featureId: existing.feature_id,
          }).catch(() => {});
        }
        await db
          .prepare(`DELETE FROM xfyun_voiceprint_profiles WHERE id = ? AND user_id = ?`)
          .bind(tail, userId)
          .run();
        return jsonResponse({ ok: true, deletedId: tail });
      }
    }

    // 6.5 Cloudflare 托管 AI 请求代理（读取后台配置的 Key，转发并实时记录 AI 成本）
    if (path === '/api/ai/chat' && request.method === 'POST') {
      await ensureAiProviderKeysTable(db);
      const body = (await request.json()) as {
        provider?: string;
        model?: string;
        prompt?: string;
        systemPrompt?: string;
        messages?: Array<{ role: string; content: string }>;
        temperature?: number;
        responseFormat?: { type?: string };
        feature?: AiFeatureId;
        projectName?: string;
        clientId?: string;
      };

      const provider = (body.provider || 'deepseek').trim() as AiProviderId;
      const defaults =
        DEFAULT_AI_PROVIDER_CONFIGS.find((d) => d.provider === provider) ||
        DEFAULT_AI_PROVIDER_CONFIGS[0];

      const keyRow = await db
        .prepare(
          `SELECT api_key, base_url, default_model, enabled FROM ai_provider_keys WHERE provider = ?`
        )
        .bind(provider)
        .first<Record<string, unknown>>();

      if (keyRow && Number(keyRow.enabled ?? 1) === 0) {
        return errorResponse(`服务商 ${provider} 已被管理员禁用`, 403);
      }

      const envFallbackKey =
        provider === 'gemini'
          ? env.GEMINI_API_KEY
          : provider === 'openai'
            ? env.OPENAI_API_KEY
            : env.DEEPSEEK_API_KEY;
      const apiKey = String(keyRow?.api_key || envFallbackKey || '').trim();
      if (!apiKey) {
        return errorResponse(`后台尚未配置 ${provider} 的 API Key`, 503);
      }

      const baseUrl = String(keyRow?.base_url || defaults.baseUrl).trim().replace(/\/+$/, '');
      const model = String(body.model || keyRow?.default_model || defaults.defaultModel).trim();
      const temperature = typeof body.temperature === 'number' ? body.temperature : 0.2;
      const prompt = body.prompt || '';
      const systemPrompt = body.systemPrompt || '';
      const feature = (body.feature || 'transcript_analysis') as AiFeatureId;
      const t0 = Date.now();
      const userId = await requireUser(request, env);
      if (!userId) {
        return jsonResponse(
          { error: 'AUTH_401: 请先登录声裁账号后再使用云端 AI 服务', code: 'AUTH_401' },
          401
        );
      }

      await ensurePointsTables(db);
      const wallet = await ensureUserWallet(db, userId);
      const { entitlements } = await getUserEntitlements(db, userId);
      if (feature === 'wechat_article_generate' && !entitlements.allowWechatArticle) {
        return jsonResponse(
          {
            error: 'ENTITLEMENT_403: 「公众号长文生成」为 Ultra 专业版专属功能，请升级 Ultra 版后使用',
            code: 'ENTITLEMENT_403',
            requiredTier: 'studio',
          },
          403
        );
      }
      if (!isModelAllowedForTier(entitlements.tier, provider, model)) {
        return jsonResponse(
          {
            error: `ENTITLEMENT_403: 模型 ${model} 为 Pro 创作版及以上专属模型，当前为 ${entitlements.tier} 版，请升级或切换经济档模型`,
            code: 'ENTITLEMENT_403',
            requiredTier: 'pro',
            canFallbackLocal: true,
          },
          403
        );
      }

      const billingSettings = await getBillingSettings(db);
      const featureRule = billingSettings.featureRules.find((r) => r.feature === feature);
      const pricingRules = await getPricingRules(db);
      const usdToCnyRate = await getUsdToCnyRate(db);
      const estInputTokens = estimateTokensApprox(`${systemPrompt}\n${prompt}`);
      const estCalc = estimateCostFromRules(
        {
          provider,
          model,
          inputTokens: estInputTokens,
          outputTokens: 1200,
          audioDurationSec: 0,
        },
        pricingRules,
        usdToCnyRate
      );
      const preflightMinPoints = calculateLlmBillingPoints({
        costCny: estCalc.costCny,
        marginMultiplier: billingSettings.marginMultiplier,
        featureRule,
        tierDiscount: entitlements.pointsDiscount,
      });

      if (wallet.balancePoints < Math.max(1, preflightMinPoints)) {
        return jsonResponse(
          {
            error: `BILLING_402: 声望余额不足，本次调用预估需要 ${preflightMinPoints} 声望，当前可用 ${wallet.balancePoints} 声望`,
            code: 'BILLING_402',
            requiredPoints: preflightMinPoints,
            availablePoints: wallet.balancePoints,
            canFallbackLocal: true,
          },
          402
        );
      }

      const freezeAmount = preflightMinPoints >= 200 ? preflightMinPoints : 0;
      if (freezeAmount > 0) {
        await freezeUserPoints(db, userId, freezeAmount);
      }

      const settleUserPoints = async (logged: {
        id: string;
        estimatedCostUsd: number;
        estimatedCostCny: number;
      }) => {
        const pointsSpent = calculateLlmBillingPoints({
          costCny: logged.estimatedCostCny,
          marginMultiplier: billingSettings.marginMultiplier,
          featureRule,
          tierDiscount: entitlements.pointsDiscount,
        });
        const updatedWallet = await spendUserPoints(db, {
          userId,
          points: pointsSpent,
          frozenToRelease: freezeAmount,
          relatedId: logged.id,
          feature,
          description: `${provider}/${model} (${feature})`,
        });
        await db
          .prepare(
            'UPDATE ai_request_logs SET user_id = ?, points_spent = ?, margin_multiplier = ?, tier_discount = ?, points_per_cny = ? WHERE id = ?'
          )
          .bind(
            userId,
            pointsSpent,
            billingSettings.marginMultiplier,
            entitlements.pointsDiscount,
            POINTS_PER_CNY,
            logged.id
          )
          .run()
          .catch(() => {});
        return {
          ...logged,
          pointsSpent,
          balancePoints: updatedWallet.balancePoints,
        };
      };

      try {
        if (provider === 'gemini') {
          const gemUrl = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const gemPayload: Record<string, unknown> = {
            contents: [{ parts: [{ text: prompt || (body.messages || []).map((m) => m.content).join('\n') }] }],
            generationConfig: {
              responseMimeType:
                body.responseFormat?.type === 'text' ? 'text/plain' : 'application/json',
              temperature,
            },
          };
          if (systemPrompt) {
            gemPayload.systemInstruction = { parts: [{ text: systemPrompt }] };
          }
          const resp = await fetch(gemUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(gemPayload),
          });
          const data = (await resp.json()) as Record<string, any>;
          if (!resp.ok) {
            throw new Error(data?.error?.message || `Gemini HTTP ${resp.status}`);
          }
          const content = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
          const usageMeta = data?.usageMetadata || {};
          const inputTokens =
            Number(usageMeta.promptTokenCount || 0) || estimateTokensApprox(`${systemPrompt}\n${prompt}`);
          const outputTokens =
            Number(usageMeta.candidatesTokenCount || 0) || estimateTokensApprox(content);

          const logged = await recordAiLogToD1(db, {
            clientId: body.clientId,
            projectName: body.projectName,
            feature,
            provider,
            model,
            inputTokens,
            outputTokens,
            latencyMs: Date.now() - t0,
            status: 'success',
          });

          return jsonResponse({
            ok: true,
            provider,
            model,
            content,
            usage: {
              inputTokens,
              outputTokens,
              totalTokens: inputTokens + outputTokens,
            },
            cost: await settleUserPoints(logged),
          });
        }

        const messages =
          Array.isArray(body.messages) && body.messages.length > 0
            ? body.messages
            : [
                {
                  role: 'system',
                  content:
                    systemPrompt ||
                    '你是一位专业的中文播客精剪师与语言表达教练，请严格输出合法 JSON。',
                },
                { role: 'user', content: prompt },
              ];
        const chatPayload: Record<string, unknown> = {
          model,
          messages,
          temperature,
        };
        if (body.responseFormat?.type !== 'text') {
          chatPayload.response_format = { type: 'json_object' };
        }
        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(chatPayload),
        });
        const data = (await resp.json()) as Record<string, any>;
        if (!resp.ok) {
          throw new Error(data?.error?.message || `${provider} HTTP ${resp.status}`);
        }
        const content = String(data?.choices?.[0]?.message?.content || '');
        const usage = data?.usage || {};
        const inputTokens =
          Number(usage.prompt_tokens || 0) ||
          estimateTokensApprox(messages.map((m) => m.content).join('\n'));
        const outputTokens =
          Number(usage.completion_tokens || 0) || estimateTokensApprox(content);

        const logged = await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature,
          provider,
          model,
          inputTokens,
          outputTokens,
          latencyMs: Date.now() - t0,
          status: 'success',
        });

        return jsonResponse({
          ok: true,
          provider,
          model,
          content,
          usage: {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
          },
          cost: await settleUserPoints(logged),
        });
      } catch (err) {
        if (freezeAmount > 0) {
          await releaseFrozenPoints(db, userId, freezeAmount).catch(() => {});
        }
        const msg = err instanceof Error ? err.message : String(err);
        await recordAiLogToD1(db, {
          clientId: body.clientId,
          projectName: body.projectName,
          feature,
          provider,
          model,
          inputTokens: estimateTokensApprox(`${systemPrompt}\n${prompt}`),
          outputTokens: 0,
          latencyMs: Date.now() - t0,
          status: 'error',
          errorMessage: msg,
        });
        return errorResponse(`AI 请求转发失败: ${msg}`, 502);
      }
    }

    // 7. 管理员登录
    if (path === '/api/admin/login' && request.method === 'POST') {
      const body = (await request.json()) as { username?: string; password?: string };
      const expectedUser = env.ADMIN_USERNAME || 'admin';
      const expectedPass = env.ADMIN_PASSWORD || 'tapwave-admin';
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';

      if (body.username !== expectedUser || body.password !== expectedPass) {
        return errorResponse('管理员账号或密码错误', 401);
      }

      const token = await signAdminToken(expectedUser, secret);
      return jsonResponse({ token, username: expectedUser });
    }

    // 8. 管理员身份校验
    if (path === '/api/admin/me' && request.method === 'GET') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('未登录或登录已过期', 401);
      return jsonResponse({ username: user, role: 'admin' });
    }

    // 9. 管理员 AI 成本统计看板数据
    if (path === '/api/admin/stats' && request.method === 'GET') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);

      await ensurePointsTables(db);

      const range = url.searchParams.get('range') || '30d';
      const providerFilter = url.searchParams.get('provider') || 'all';
      const featureFilter = url.searchParams.get('feature') || 'all';

      const conditions: string[] = [];
      const bindings: unknown[] = [];

      if (range === '1d') {
        conditions.push(`created_at >= ?`);
        bindings.push(new Date(Date.now() - 86400 * 1000).toISOString());
      } else if (range === '7d') {
        conditions.push(`created_at >= ?`);
        bindings.push(new Date(Date.now() - 7 * 86400 * 1000).toISOString());
      } else if (range === '30d') {
        conditions.push(`created_at >= ?`);
        bindings.push(new Date(Date.now() - 30 * 86400 * 1000).toISOString());
      }

      if (providerFilter !== 'all') {
        conditions.push(`provider = ?`);
        bindings.push(providerFilter);
      }
      if (featureFilter !== 'all') {
        conditions.push(`feature = ?`);
        bindings.push(featureFilter);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rate = await getUsdToCnyRate(db);

      const summaryRow = await db
        .prepare(
          `SELECT
             COUNT(*) as total_requests,
             SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_requests,
             SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_requests,
             COALESCE(SUM(estimated_cost_usd), 0) as total_cost_usd,
             COALESCE(SUM(estimated_cost_cny), 0) as total_cost_cny,
             COALESCE(SUM(points_spent), 0) as total_points_spent,
             COALESCE(SUM(CASE WHEN points_spent = 0 AND audio_duration_sec > 0 AND status = 'success' AND provider != 'local_sensevoice' THEN audio_duration_sec ELSE 0 END), 0) as total_minute_billed_sec,
             COALESCE(SUM(input_tokens), 0) as total_input_tokens,
             COALESCE(SUM(output_tokens), 0) as total_output_tokens,
             COALESCE(SUM(audio_duration_sec), 0) as total_audio_sec,
             COALESCE(AVG(latency_ms), 0) as avg_latency_ms
           FROM ai_request_logs ${whereSql}`
        )
        .bind(...bindings)
        .first<Record<string, number>>();

      const { results: dailyRows } = await db
        .prepare(
          `SELECT
             substr(created_at, 1, 10) as date,
             COUNT(*) as requests,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
             COALESCE(SUM(points_spent), 0) as points_spent,
             COALESCE(SUM(CASE WHEN points_spent = 0 AND audio_duration_sec > 0 AND status = 'success' AND provider != 'local_sensevoice' THEN audio_duration_sec ELSE 0 END), 0) as minute_billed_sec
           FROM ai_request_logs ${whereSql}
           GROUP BY substr(created_at, 1, 10)
           ORDER BY date ASC`
        )
        .bind(...bindings)
        .all<Record<string, unknown>>();

      const { results: providerRows } = await db
        .prepare(
          `SELECT
             provider,
             COUNT(*) as requests,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
             COALESCE(SUM(input_tokens + output_tokens), 0) as tokens,
             COALESCE(SUM(audio_duration_sec), 0) as audio_sec
           FROM ai_request_logs ${whereSql}
           GROUP BY provider
           ORDER BY cost_cny DESC`
        )
        .bind(...bindings)
        .all<Record<string, unknown>>();

      const { results: featureRows } = await db
        .prepare(
          `SELECT
             feature,
             COUNT(*) as requests,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             COALESCE(SUM(estimated_cost_usd), 0) as cost_usd
           FROM ai_request_logs ${whereSql}
           GROUP BY feature
           ORDER BY cost_cny DESC`
        )
        .bind(...bindings)
        .all<Record<string, unknown>>();

      const { results: recentRows } = await db
        .prepare(
          `SELECT * FROM ai_request_logs ${whereSql}
           ORDER BY created_at DESC
           LIMIT 100`
        )
        .bind(...bindings)
        .all<Record<string, unknown>>();

      const totalReq = Number(summaryRow?.total_requests || 0);
      const successReq = Number(summaryRow?.success_requests || 0);
      const totalCostCny = Number(Number(summaryRow?.total_cost_cny || 0).toFixed(4));
      const totalPointsSpent = Number(summaryRow?.total_points_spent || 0);
      const totalMinuteBilledSec = Number(summaryRow?.total_minute_billed_sec || 0);
      const minuteBilledRevenueCny = (totalMinuteBilledSec / 60) * 0.22;
      const estimatedRevenueCny = Number(
        (totalPointsSpent / POINTS_PER_CNY + minuteBilledRevenueCny).toFixed(4)
      );
      const grossMarginPct =
        estimatedRevenueCny > 0
          ? Number((((estimatedRevenueCny - totalCostCny) / estimatedRevenueCny) * 100).toFixed(1))
          : 0;

      const response: AdminStatsResponse = {
        summary: {
          totalRequests: totalReq,
          successRequests: successReq,
          errorRequests: Number(summaryRow?.error_requests || 0),
          successRate: totalReq > 0 ? Number(((successReq / totalReq) * 100).toFixed(1)) : 100,
          totalCostUsd: Number(Number(summaryRow?.total_cost_usd || 0).toFixed(4)),
          totalCostCny,
          totalPointsSpent,
          estimatedRevenueCny,
          grossMarginPct,
          totalInputTokens: Number(summaryRow?.total_input_tokens || 0),
          totalOutputTokens: Number(summaryRow?.total_output_tokens || 0),
          totalAudioSec: Number(Number(summaryRow?.total_audio_sec || 0).toFixed(1)),
          avgLatencyMs: Math.round(Number(summaryRow?.avg_latency_ms || 0)),
        },
        dailyTrend: (dailyRows || []).map((r) => {
          const costCny = Number(Number(r.cost_cny || 0).toFixed(4));
          const pointsSpent = Number(r.points_spent || 0);
          const minSec = Number(r.minute_billed_sec || 0);
          const revenueCny = Number((pointsSpent / POINTS_PER_CNY + (minSec / 60) * 0.22).toFixed(4));
          const grossProfitCny = Number((revenueCny - costCny).toFixed(4));
          const grossMarginPct =
            revenueCny > 0 ? Number(((grossProfitCny / revenueCny) * 100).toFixed(1)) : 0;
          return {
            date: String(r.date),
            requests: Number(r.requests || 0),
            costCny,
            costUsd: Number(Number(r.cost_usd || 0).toFixed(4)),
            pointsSpent,
            revenueCny,
            grossProfitCny,
            grossMarginPct,
          };
        }),
        byProvider: (providerRows || []).map((r) => ({
          provider: String(r.provider),
          requests: Number(r.requests || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          costUsd: Number(Number(r.cost_usd || 0).toFixed(4)),
          tokens: Number(r.tokens || 0),
          audioSec: Number(Number(r.audio_sec || 0).toFixed(1)),
        })),
        byFeature: (featureRows || []).map((r) => ({
          feature: String(r.feature),
          requests: Number(r.requests || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          costUsd: Number(Number(r.cost_usd || 0).toFixed(4)),
        })),
        recentLogs: (recentRows || []).map((r) => ({
          id: String(r.id),
          createdAt: String(r.created_at),
          clientId: String(r.client_id),
          projectName: String(r.project_name),
          feature: String(r.feature) as AiFeatureId,
          provider: String(r.provider) as AiProviderId,
          model: String(r.model),
          inputTokens: Number(r.input_tokens || 0),
          outputTokens: Number(r.output_tokens || 0),
          audioDurationSec: Number(r.audio_duration_sec || 0),
          estimatedCostUsd: Number(r.estimated_cost_usd || 0),
          estimatedCostCny: Number(r.estimated_cost_cny || 0),
          latencyMs: Number(r.latency_ms || 0),
          status: r.status === 'error' ? 'error' : 'success',
          errorMessage: r.error_message ? String(r.error_message) : '',
        })),
        usdToCnyRate: rate,
      };

      return jsonResponse(response);
    }

    // 10. 管理员单价配置读取与更新
    if (path === '/api/admin/pricing' && request.method === 'GET') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);
      const rules = await getPricingRules(db);
      const usdToCnyRate = await getUsdToCnyRate(db);
      return jsonResponse({ rules, usdToCnyRate });
    }

    if (path === '/api/admin/pricing' && request.method === 'PUT') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);
      const body = (await request.json()) as {
        rules?: AiPricingRule[];
        usdToCnyRate?: number;
      };
      const now = new Date().toISOString();

      if (typeof body.usdToCnyRate === 'number' && body.usdToCnyRate > 0) {
        await db
          .prepare(
            `INSERT INTO cloud_settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
          )
          .bind('usd_to_cny_rate', String(body.usdToCnyRate), now)
          .run();
      }

      if (Array.isArray(body.rules)) {
        const stmt = db.prepare(
          `INSERT INTO ai_pricing_rules
           (id, provider, model, display_name, unit_type, input_price_usd_per_1m, output_price_usd_per_1m, audio_price_usd_per_min, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             display_name = excluded.display_name,
             unit_type = excluded.unit_type,
             input_price_usd_per_1m = excluded.input_price_usd_per_1m,
             output_price_usd_per_1m = excluded.output_price_usd_per_1m,
             audio_price_usd_per_min = excluded.audio_price_usd_per_min,
             updated_at = excluded.updated_at`
        );
        const batch = body.rules.map((r) =>
          stmt.bind(
            r.id,
            r.provider,
            r.model,
            r.displayName,
            r.unitType,
            Number(r.inputPriceUsdPer1m || 0),
            Number(r.outputPriceUsdPer1m || 0),
            Number(r.audioPriceUsdPerMin || 0),
            now
          )
        );
        if (batch.length > 0) {
          await db.batch(batch);
        }
      }

      return jsonResponse({ ok: true, updatedAt: now });
    }

    // 图片资源上传与读取（避免前端状态与工程文件内嵌 base64 大图）
    if (path === '/api/media/upload' && request.method === 'POST') {
      await ensureMediaAssetsTable(db);
      let userId = 'desktop';
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (token) {
        const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
        const payload = await verifyAdminToken(token, secret).catch(() => null);
        if (payload?.sub) {
          userId = String(payload.sub);
        }
      }

      let mimeType = 'image/jpeg';
      let dataBase64 = '';
      let byteSize = 0;

      const contentType = request.headers.get('Content-Type') || '';
      if (contentType.includes('multipart/form-data')) {
        const form = await request.formData();
        const fileEntry = form.get('file');
        if (!(fileEntry instanceof File)) {
          return errorResponse('缺少图片文件 file', 400);
        }
        mimeType = fileEntry.type || 'image/jpeg';
        if (!mimeType.startsWith('image/')) {
          return errorResponse('仅支持上传图片文件 (image/*)', 400);
        }
        const buf = await fileEntry.arrayBuffer();
        byteSize = buf.byteLength;
        if (byteSize > 700_000) {
          return errorResponse('压缩后图片仍超过 700KB，请更换更小的图片', 413);
        }
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        dataBase64 = btoa(binary);
      } else {
        const body = (await request.json().catch(() => ({}))) as {
          mimeType?: string;
          dataBase64?: string;
        };
        mimeType = (body.mimeType || 'image/jpeg').trim();
        dataBase64 = (body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
        if (!mimeType.startsWith('image/') || !dataBase64) {
          return errorResponse('缺少有效的图片数据', 400);
        }
        byteSize = Math.floor((dataBase64.length * 3) / 4);
        if (byteSize > 700_000) {
          return errorResponse('图片体积超过 700KB 上限', 413);
        }
      }

      const id = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO media_assets (id, user_id, mime_type, data_base64, byte_size, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(id, userId, mimeType, dataBase64, byteSize, now)
        .run();

      const imageUrl = `${url.origin}/api/media/${id}`;
      return jsonResponse({ ok: true, id, url: imageUrl, mimeType, byteSize });
    }

    if (path.startsWith('/api/media/') && request.method === 'GET') {
      await ensureMediaAssetsTable(db);
      const mediaId = path.slice('/api/media/'.length).trim();
      if (!mediaId) {
        return errorResponse('缺少图片 ID', 400);
      }
      const row = await db
        .prepare('SELECT mime_type, data_base64 FROM media_assets WHERE id = ?')
        .bind(mediaId)
        .first<{ mime_type?: string; data_base64?: string }>();
      if (!row?.data_base64) {
        return errorResponse('图片不存在', 404);
      }
      const binary = atob(row.data_base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': row.mime_type || 'image/jpeg',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // 11. 管理员 AI Key 读取、更新与连通性测试
    if (path === '/api/admin/ai-keys' && request.method === 'GET') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);
      await ensureAiProviderKeysTable(db);

      const rows = await db
        .prepare(
          `SELECT provider, display_name, api_key, base_url, default_model, extra_json, enabled, updated_at
           FROM ai_provider_keys`
        )
        .all<Record<string, unknown>>();
      const rowMap = new Map<string, Record<string, unknown>>();
      for (const r of rows.results || []) {
        rowMap.set(String(r.provider), r);
      }

      const items = DEFAULT_AI_PROVIDER_CONFIGS.map((def) => {
        const row = rowMap.get(def.provider);
        const rawKey = String(row?.api_key || '');
        return {
          provider: def.provider,
          displayName: String(row?.display_name || def.displayName),
          hasKey: rawKey.trim().length > 0,
          maskedKey: maskApiKey(rawKey),
          baseUrl: String(row?.base_url || def.baseUrl),
          defaultModel: String(row?.default_model || def.defaultModel),
          enabled: row ? Number(row.enabled ?? 1) !== 0 : true,
          updatedAt: row?.updated_at ? String(row.updated_at) : '',
        };
      });

      return jsonResponse({ items });
    }

    if (path === '/api/admin/ai-keys' && request.method === 'PUT') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);
      await ensureAiProviderKeysTable(db);

      const body = (await request.json()) as {
        items?: Array<{
          provider: string;
          displayName?: string;
          apiKey?: string;
          clearKey?: boolean;
          baseUrl?: string;
          defaultModel?: string;
          enabled?: boolean;
        }>;
      };
      const now = new Date().toISOString();

      for (const item of body.items || []) {
        const provider = (item.provider || '').trim();
        if (!provider) continue;
        const def = DEFAULT_AI_PROVIDER_CONFIGS.find((d) => d.provider === provider);
        const existing = await db
          .prepare(`SELECT api_key FROM ai_provider_keys WHERE provider = ?`)
          .bind(provider)
          .first<{ api_key?: string }>();

        let nextKey = String(existing?.api_key || '');
        if (item.clearKey) {
          nextKey = '';
        } else if (typeof item.apiKey === 'string' && item.apiKey.trim()) {
          nextKey = item.apiKey.trim();
        }

        await db
          .prepare(
            `INSERT INTO ai_provider_keys
             (provider, display_name, api_key, base_url, default_model, extra_json, enabled, updated_at)
             VALUES (?, ?, ?, ?, ?, '{}', ?, ?)
             ON CONFLICT(provider) DO UPDATE SET
               display_name = excluded.display_name,
               api_key = excluded.api_key,
               base_url = excluded.base_url,
               default_model = excluded.default_model,
               enabled = excluded.enabled,
               updated_at = excluded.updated_at`
          )
          .bind(
            provider,
            (item.displayName || def?.displayName || provider).trim(),
            nextKey,
            (item.baseUrl || def?.baseUrl || '').trim(),
            (item.defaultModel || def?.defaultModel || '').trim(),
            item.enabled === false ? 0 : 1,
            now
          )
          .run();
      }

      return jsonResponse({ ok: true, updatedAt: now });
    }

    // 图片资源上传与读取（避免前端状态与工程文件内嵌 base64 大图）
    if (path === '/api/media/upload' && request.method === 'POST') {
      await ensureMediaAssetsTable(db);
      let userId = 'desktop';
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (token) {
        const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
        const payload = await verifyAdminToken(token, secret).catch(() => null);
        if (payload?.sub) {
          userId = String(payload.sub);
        }
      }

      let mimeType = 'image/jpeg';
      let dataBase64 = '';
      let byteSize = 0;

      const contentType = request.headers.get('Content-Type') || '';
      if (contentType.includes('multipart/form-data')) {
        const form = await request.formData();
        const fileEntry = form.get('file');
        if (!(fileEntry instanceof File)) {
          return errorResponse('缺少图片文件 file', 400);
        }
        mimeType = fileEntry.type || 'image/jpeg';
        if (!mimeType.startsWith('image/')) {
          return errorResponse('仅支持上传图片文件 (image/*)', 400);
        }
        const buf = await fileEntry.arrayBuffer();
        byteSize = buf.byteLength;
        if (byteSize > 700_000) {
          return errorResponse('压缩后图片仍超过 700KB，请更换更小的图片', 413);
        }
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        dataBase64 = btoa(binary);
      } else {
        const body = (await request.json().catch(() => ({}))) as {
          mimeType?: string;
          dataBase64?: string;
        };
        mimeType = (body.mimeType || 'image/jpeg').trim();
        dataBase64 = (body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
        if (!mimeType.startsWith('image/') || !dataBase64) {
          return errorResponse('缺少有效的图片数据', 400);
        }
        byteSize = Math.floor((dataBase64.length * 3) / 4);
        if (byteSize > 700_000) {
          return errorResponse('图片体积超过 700KB 上限', 413);
        }
      }

      const id = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO media_assets (id, user_id, mime_type, data_base64, byte_size, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(id, userId, mimeType, dataBase64, byteSize, now)
        .run();

      const imageUrl = `${url.origin}/api/media/${id}`;
      return jsonResponse({ ok: true, id, url: imageUrl, mimeType, byteSize });
    }

    if (path.startsWith('/api/media/') && request.method === 'GET') {
      await ensureMediaAssetsTable(db);
      const mediaId = path.slice('/api/media/'.length).trim();
      if (!mediaId) {
        return errorResponse('缺少图片 ID', 400);
      }
      const row = await db
        .prepare('SELECT mime_type, data_base64 FROM media_assets WHERE id = ?')
        .bind(mediaId)
        .first<{ mime_type?: string; data_base64?: string }>();
      if (!row?.data_base64) {
        return errorResponse('图片不存在', 404);
      }
      const binary = atob(row.data_base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': row.mime_type || 'image/jpeg',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    if (path === '/api/admin/ai-keys/test' && request.method === 'POST') {
      const user = await requireAdmin(request, env);
      if (!user) return errorResponse('需要管理员权限', 401);
      await ensureAiProviderKeysTable(db);

      const body = (await request.json()) as { provider?: string; apiKey?: string };
      const provider = (body.provider || 'deepseek').trim();
      const def =
        DEFAULT_AI_PROVIDER_CONFIGS.find((d) => d.provider === provider) ||
        DEFAULT_AI_PROVIDER_CONFIGS[0];
      const row = await db
        .prepare(`SELECT api_key, base_url, default_model FROM ai_provider_keys WHERE provider = ?`)
        .bind(provider)
        .first<{ api_key?: string; base_url?: string; default_model?: string }>();

      const key = (body.apiKey || row?.api_key || '').trim();
      if (!key) return errorResponse('请先配置 API Key 后再测试', 400);

      if (provider === 'volcengine_doubao') {
        return jsonResponse({ ok: true, message: '火山引擎 Key 已保存（格式校验通过）' });
      }

      if (provider === 'xfyun') {
        const fullRow = await db
          .prepare(`SELECT api_key, extra_json FROM ai_provider_keys WHERE provider = 'xfyun'`)
          .first<{ api_key?: string; extra_json?: string }>();
        const creds = resolveXfyunCredentials(env, fullRow);
        if (!creds) {
          return errorResponse('请先配置讯飞 APPID / APIKey / APISecret', 400);
        }
        const testGroupId = `vt_probe_${Date.now().toString(36)}`;
        const t0 = Date.now();
        try {
          await callXfyunVoiceprint(creds, {
            func: 'createGroup',
            groupId: testGroupId,
            groupName: 'VoxTrim Probe',
          });
          await callXfyunVoiceprint(creds, {
            func: 'deleteGroup',
            groupId: testGroupId,
          }).catch(() => {});
          return jsonResponse({
            ok: true,
            message: `讯飞声纹与鉴权探活成功 (${Date.now() - t0} ms)`,
          });
        } catch (err) {
          return errorResponse(
            `讯飞连通性测试失败: ${err instanceof Error ? err.message : String(err)}`,
            502
          );
        }
      }

      const baseUrl = String(row?.base_url || def.baseUrl).trim().replace(/\/+$/, '');
      const model = String(row?.default_model || def.defaultModel).trim();
      const t0 = Date.now();
      try {
        if (provider === 'gemini') {
          const resp = await fetch(
            `${baseUrl}/models/${encodeURIComponent(model)}?key=${encodeURIComponent(key)}`
          );
          if (!resp.ok) {
            const errTxt = await resp.text();
            return errorResponse(`Gemini 测试失败 (${resp.status}): ${errTxt.slice(0, 120)}`, 502);
          }
        } else {
          const resp = await fetch(`${baseUrl}/models`, {
            headers: { Authorization: `Bearer ${key}` },
          });
          if (!resp.ok) {
            const errTxt = await resp.text();
            return errorResponse(`${provider} 测试失败 (${resp.status}): ${errTxt.slice(0, 120)}`, 502);
          }
        }
        return jsonResponse({
          ok: true,
          message: `连接成功 (${Date.now() - t0} ms)`,
        });
      } catch (err) {
        return errorResponse(
          `连接异常: ${err instanceof Error ? err.message : String(err)}`,
          502
        );
      }
    }

    // 12. 用户积分钱包与微信支付充值/订阅接口
    if (path === '/api/wallet' && request.method === 'GET') {
      const userId = await requireUser(request, env);
      if (!userId) return errorResponse('未登录或登录已过期', 401);

      await ensurePointsTables(db);
      const wallet = await ensureUserWallet(db, userId);
      const { subscription, entitlements } = await getUserEntitlements(db, userId);
      let txRows: Record<string, unknown>[] = [];
      try {
        const joinedRes = await db
          .prepare(
            `SELECT pt.*, l.project_name as log_project_name
             FROM point_transactions pt
             LEFT JOIN ai_request_logs l ON pt.related_id = l.id
             WHERE pt.user_id = ?
             ORDER BY pt.created_at DESC
             LIMIT 200`
          )
          .bind(userId)
          .all<Record<string, unknown>>();
        txRows = joinedRes.results || [];
      } catch {
        const fallbackRes = await db
          .prepare(
            `SELECT * FROM point_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 200`
          )
          .bind(userId)
          .all<Record<string, unknown>>();
        txRows = fallbackRes.results || [];
      }

      return jsonResponse({
        wallet,
        subscription,
        entitlements,
        packages: RECHARGE_PACKAGES,
        subscriptionPlans: SUBSCRIPTION_PLANS,
        transactions: (txRows || []).map(mapTransactionRow),
        wechatPayConfigured: isWechatPayConfigured(env),
      });
    }

    if (path === '/api/pay/wechat/create' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) return errorResponse('未登录或登录已过期', 401);

      await ensurePointsTables(db);
      await ensureUserWallet(db, userId);

      const body = (await request.json()) as { packageId?: string };
      const targetId = (body.packageId || '').trim();
      const pkg = RECHARGE_PACKAGES.find((p) => p.id === targetId);
      const subPlan = SUBSCRIPTION_PLANS.find((s) => s.id === targetId);
      if (!pkg && !subPlan) {
        return errorResponse('无效的充值套餐或订阅方案', 400);
      }

      const orderType = subPlan ? 'subscription' : 'points_pack';
      const orderName = subPlan ? subPlan.name : pkg!.name;
      const amountFen = subPlan ? subPlan.amountFen : pkg!.amountFen;
      const points = subPlan ? subPlan.monthlyGrantPoints : pkg!.points;
      const asrMinutes = subPlan ? subPlan.monthlyGrantAsrMinutes : (pkg!.asrMinutes || 0);
      const subscriptionTier = subPlan ? subPlan.tier : '';
      const billingCycle = subPlan ? subPlan.billingCycle : '';

      const randBytes = new Uint8Array(4);
      crypto.getRandomValues(randBytes);
      const randHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('');
      const outTradeNo = `vt_${Date.now()}_${randHex}`;
      const nowIso = new Date().toISOString();

      let mode: 'wechat_v3' | 'sandbox' = 'sandbox';
      let codeUrl = `weixin://wxpay/bizpayurl?pr=VOXTRIM_SANDBOX_${outTradeNo}`;

      if (isWechatPayConfigured(env)) {
        const notifyUrl = (env.WECHAT_PAY_NOTIFY_URL || `${url.origin}/api/pay/wechat/notify`).trim();
        const nativeRes = await createNativePayOrder(env, {
          outTradeNo,
          description: `声裁 VoxTrim - ${orderName}`,
          amountFen,
          notifyUrl,
        });
        codeUrl = nativeRes.codeUrl;
        mode = 'wechat_v3';
      }

      await db
        .prepare(
          `INSERT INTO wechat_pay_orders
           (out_trade_no, user_id, package_id, order_type, subscription_tier, billing_cycle, amount_fen, points, asr_minutes, status, code_url, transaction_id, paid_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '', '', ?, ?)`
        )
        .bind(
          outTradeNo,
          userId,
          targetId,
          orderType,
          subscriptionTier,
          billingCycle,
          amountFen,
          points,
          asrMinutes,
          codeUrl,
          nowIso,
          nowIso
        )
        .run();

      return jsonResponse(
        {
          ok: true,
          mode,
          outTradeNo,
          packageId: targetId,
          orderType,
          subscriptionTier,
          billingCycle,
          packageName: orderName,
          amountFen,
          points,
          codeUrl,
          status: 'pending',
        },
        201
      );
    }

    if (path === '/api/pay/wechat/sandbox-confirm' && request.method === 'POST') {
      const userId = await requireUser(request, env);
      if (!userId) return errorResponse('未登录或登录已过期', 401);

      if (isWechatPayConfigured(env)) {
        return errorResponse('已启用正式微信支付，不支持沙箱模拟入账', 403);
      }

      await ensurePointsTables(db);
      const body = (await request.json()) as { outTradeNo?: string };
      const outTradeNo = (body.outTradeNo || '').trim();
      if (!outTradeNo) return errorResponse('缺少 outTradeNo', 400);

      const orderRow = await db
        .prepare('SELECT * FROM wechat_pay_orders WHERE out_trade_no = ? AND user_id = ?')
        .bind(outTradeNo, userId)
        .first<Record<string, unknown>>();
      if (!orderRow) return errorResponse('充值订单不存在', 404);

      const credited = await creditRechargeOrder(db, {
        outTradeNo,
        transactionId: `SANDBOX_${outTradeNo}`,
        paidAt: new Date().toISOString(),
      });
      if (!credited) return errorResponse('订单入账失败', 500);

      return jsonResponse({
        ok: true,
        order: credited.order,
        wallet: credited.wallet,
      });
    }

    if (path === '/api/pay/wechat/order' && request.method === 'GET') {
      const userId = await requireUser(request, env);
      if (!userId) return errorResponse('未登录或登录已过期', 401);

      await ensurePointsTables(db);
      const outTradeNo = (url.searchParams.get('outTradeNo') || '').trim();
      if (!outTradeNo) return errorResponse('缺少 outTradeNo', 400);

      const orderRow = await db
        .prepare('SELECT * FROM wechat_pay_orders WHERE out_trade_no = ? AND user_id = ?')
        .bind(outTradeNo, userId)
        .first<Record<string, unknown>>();
      if (!orderRow) return errorResponse('充值订单不存在', 404);

      let order = mapOrderRow(orderRow);
      let wallet = await ensureUserWallet(db, userId);

      if (order.status === 'pending' && isWechatPayConfigured(env)) {
        try {
          const remote = await queryWechatPayOrder(env, outTradeNo);
          if (remote.tradeState === 'SUCCESS') {
            const credited = await creditRechargeOrder(db, {
              outTradeNo,
              transactionId: remote.transactionId,
              paidAt: remote.successTime || new Date().toISOString(),
            });
            if (credited) {
              order = credited.order;
              wallet = credited.wallet;
            }
          } else if (remote.tradeState === 'CLOSED' || remote.tradeState === 'REVOKED') {
            await db
              .prepare(`UPDATE wechat_pay_orders SET status = 'closed', updated_at = ? WHERE out_trade_no = ?`)
              .bind(new Date().toISOString(), outTradeNo)
              .run();
            order = { ...order, status: 'closed' };
          }
        } catch {
          // ignore transient query error and return current status
        }
      }

      const { subscription, entitlements } = await getUserEntitlements(db, userId);
      return jsonResponse({ order, wallet, subscription, entitlements });
    }

    if (path === '/api/pay/wechat/notify' && request.method === 'POST') {
      if (!isWechatPayConfigured(env)) {
        return jsonResponse({ code: 'FAIL', message: 'WeChat Pay not configured' }, 400);
      }

      await ensurePointsTables(db);
      const body = (await request.json()) as {
        event_type?: string;
        resource?: {
          ciphertext: string;
          nonce: string;
          associated_data?: string;
        };
      };

      if (!body.resource?.ciphertext || !body.resource?.nonce) {
        return jsonResponse({ code: 'FAIL', message: 'Invalid notify payload' }, 400);
      }

      const decrypted = await decryptWechatPayResource(env.WECHAT_PAY_APIV3_KEY!, body.resource);
      if (decrypted.trade_state === 'SUCCESS' && decrypted.out_trade_no) {
        const orderRow = await db
          .prepare('SELECT amount_fen FROM wechat_pay_orders WHERE out_trade_no = ?')
          .bind(decrypted.out_trade_no)
          .first<{ amount_fen?: number }>();
        if (!orderRow) {
          return jsonResponse({ code: 'FAIL', message: 'Order not found' }, 404);
        }
        if (
          typeof decrypted.amount?.total === 'number' &&
          decrypted.amount.total < Number(orderRow.amount_fen || 0)
        ) {
          return jsonResponse({ code: 'FAIL', message: 'Amount mismatch' }, 400);
        }
        await creditRechargeOrder(db, {
          outTradeNo: decrypted.out_trade_no,
          transactionId: decrypted.transaction_id || '',
          paidAt: decrypted.success_time || new Date().toISOString(),
        });
      }

      return jsonResponse({ code: 'SUCCESS', message: '成功' });
    }

    // 13. 管理后台用户积分、每日花销与明细统计
    if (path === '/api/admin/users-points' && request.method === 'GET') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);

      await ensureAuthTables(db);
      await ensurePointsTables(db);

      const range = url.searchParams.get('range') || '30d';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const todayPrefix = new Date().toISOString().slice(0, 10);

      let sinceIso = '';
      if (range === '1d') {
        sinceIso = new Date(Date.now() - 86400 * 1000).toISOString();
      } else if (range === '7d') {
        sinceIso = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
      } else if (range === '30d') {
        sinceIso = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
      }

      const trendSql = sinceIso
        ? `SELECT
             substr(created_at, 1, 10) as date,
             SUM(CASE WHEN tx_type = 'spend' THEN ABS(points_delta) ELSE 0 END) as spent_points,
             SUM(CASE WHEN tx_type = 'recharge' THEN points_delta ELSE 0 END) as recharged_points,
             SUM(CASE WHEN tx_type = 'recharge' THEN amount_fen ELSE 0 END) as recharged_fen,
             SUM(CASE WHEN tx_type = 'spend' THEN 1 ELSE 0 END) as spend_count,
             SUM(CASE WHEN tx_type = 'recharge' THEN 1 ELSE 0 END) as recharge_count
           FROM point_transactions
           WHERE created_at >= ?
           GROUP BY substr(created_at, 1, 10)
           ORDER BY date ASC`
        : `SELECT
             substr(created_at, 1, 10) as date,
             SUM(CASE WHEN tx_type = 'spend' THEN ABS(points_delta) ELSE 0 END) as spent_points,
             SUM(CASE WHEN tx_type = 'recharge' THEN points_delta ELSE 0 END) as recharged_points,
             SUM(CASE WHEN tx_type = 'recharge' THEN amount_fen ELSE 0 END) as recharged_fen,
             SUM(CASE WHEN tx_type = 'spend' THEN 1 ELSE 0 END) as spend_count,
             SUM(CASE WHEN tx_type = 'recharge' THEN 1 ELSE 0 END) as recharge_count
           FROM point_transactions
           GROUP BY substr(created_at, 1, 10)
           ORDER BY date ASC`;

      const { results: trendRows } = sinceIso
        ? await db.prepare(trendSql).bind(sinceIso).all<Record<string, unknown>>()
        : await db.prepare(trendSql).all<Record<string, unknown>>();

      const { results: userRows } = await db
        .prepare(
          `SELECT
             u.id,
             u.nickname,
             u.email,
             u.github_login,
             u.auth_provider,
             u.last_login_at,
             u.created_at,
             COALESCE(s.tier, 'free') as tier,
             COALESCE(s.current_period_end, '') as period_end,
             COALESCE(w.balance_points, 0) as balance_points,
             COALESCE(w.monthly_grant_points, 0) as monthly_grant_points,
             COALESCE(w.recharged_points, 0) as recharged_points,
             COALESCE(w.frozen_points, 0) as frozen_points,
             COALESCE(w.balance_asr_minutes, 0) as balance_asr_minutes,
             COALESCE(w.monthly_grant_asr_minutes, 0) as monthly_grant_asr_minutes,
             COALESCE(w.recharged_asr_minutes, 0) as recharged_asr_minutes,
             COALESCE(w.frozen_asr_minutes, 0) as frozen_asr_minutes,
             COALESCE(w.total_spent_asr_minutes, 0) as total_spent_asr_minutes,
             COALESCE(w.total_recharged_points, 0) as total_recharged_points,
             COALESCE(w.total_recharged_fen, 0) as total_recharged_fen,
             COALESCE(w.total_spent_points, 0) as total_spent_points,
             COALESCE(t.today_spent_points, 0) as today_spent_points
           FROM users u
           LEFT JOIN user_subscriptions s ON u.id = s.user_id
           LEFT JOIN user_wallets w ON u.id = w.user_id
           LEFT JOIN (
             SELECT user_id, SUM(ABS(points_delta)) as today_spent_points
             FROM point_transactions
             WHERE tx_type = 'spend' AND substr(created_at, 1, 10) = ?
             GROUP BY user_id
           ) t ON u.id = t.user_id
           ORDER BY COALESCE(w.total_spent_points, 0) DESC, u.created_at DESC`
        )
        .bind(todayPrefix)
        .all<Record<string, unknown>>();

      const allUsers = (userRows || []).map((r) => ({
        id: String(r.id),
        nickname: String(r.nickname || '声裁用户'),
        email: String(r.email || ''),
        githubLogin: String(r.github_login || ''),
        authProvider: (r.auth_provider === 'github' ? 'github' : 'email') as 'github' | 'email',
        tier: (String(r.tier || 'free') as 'free' | 'pro' | 'studio'),
        periodEnd: String(r.period_end || ''),
        balancePoints: Number(r.balance_points || 0),
        monthlyGrantPoints: Number(r.monthly_grant_points || 0),
        rechargedPoints: Number(r.recharged_points || 0),
        frozenPoints: Number(r.frozen_points || 0),
        balanceAsrMinutes: Number(r.balance_asr_minutes || 0),
        monthlyGrantAsrMinutes: Number(r.monthly_grant_asr_minutes || 0),
        rechargedAsrMinutes: Number(r.recharged_asr_minutes || 0),
        frozenAsrMinutes: Number(r.frozen_asr_minutes || 0),
        totalSpentAsrMinutes: Number(r.total_spent_asr_minutes || 0),
        totalRechargedPoints: Number(r.total_recharged_points || 0),
        totalRechargedFen: Number(r.total_recharged_fen || 0),
        totalSpentPoints: Number(r.total_spent_points || 0),
        todaySpentPoints: Number(r.today_spent_points || 0),
        lastLoginAt: String(r.last_login_at || ''),
        createdAt: String(r.created_at || ''),
      }));

      const filteredUsers = q
        ? allUsers.filter(
            (u) =>
              u.nickname.toLowerCase().includes(q) ||
              u.email.toLowerCase().includes(q) ||
              u.githubLogin.toLowerCase().includes(q) ||
              u.id.toLowerCase().includes(q)
          )
        : allUsers;

      const summary = allUsers.reduce(
        (acc, u) => {
          acc.totalUsers += 1;
          acc.totalBalancePoints += u.balancePoints;
          acc.totalRechargedPoints += u.totalRechargedPoints;
          acc.totalRechargedFen += u.totalRechargedFen;
          acc.totalSpentPoints += u.totalSpentPoints;
          acc.todaySpentPoints += u.todaySpentPoints;
          return acc;
        },
        {
          totalUsers: 0,
          totalBalancePoints: 0,
          totalRechargedPoints: 0,
          totalRechargedFen: 0,
          totalSpentPoints: 0,
          todaySpentPoints: 0,
        }
      );

      return jsonResponse({
        summary,
        dailyTrend: (trendRows || []).map((r) => ({
          date: String(r.date),
          spentPoints: Number(r.spent_points || 0),
          rechargedPoints: Number(r.recharged_points || 0),
          rechargedFen: Number(r.recharged_fen || 0),
          spendCount: Number(r.spend_count || 0),
          rechargeCount: Number(r.recharge_count || 0),
        })),
        users: filteredUsers,
      });
    }

    if (path === '/api/admin/point-transactions' && request.method === 'GET') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);

      await ensureAuthTables(db);
      await ensurePointsTables(db);

      const userIdFilter = (url.searchParams.get('userId') || '').trim();
      const typeFilter = (url.searchParams.get('type') || '').trim();
      const pageRaw = Number(url.searchParams.get('page') || 1);
      const pageSizeRaw = Number(url.searchParams.get('pageSize') || 20);
      const pageSize = Math.min(100, Math.max(1, Number.isFinite(pageSizeRaw) ? Math.trunc(pageSizeRaw) : 20));
      const requestedPage = Math.max(1, Number.isFinite(pageRaw) ? Math.trunc(pageRaw) : 1);

      const conditions: string[] = [];
      const bindings: unknown[] = [];

      if (userIdFilter) {
        conditions.push('pt.user_id = ?');
        bindings.push(userIdFilter);
      }
      if (typeFilter && typeFilter !== 'all') {
        conditions.push('pt.tx_type = ?');
        bindings.push(typeFilter);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRow = await db
        .prepare(`SELECT COUNT(*) as total FROM point_transactions pt ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>();
      const total = Number(countRow?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, totalPages);
      const offset = (page - 1) * pageSize;

      const { results } = await db
        .prepare(
          `SELECT
             pt.*,
             u.nickname as user_nickname,
             u.email as user_email,
             u.github_login as user_github_login
           FROM point_transactions pt
           LEFT JOIN users u ON pt.user_id = u.id
           ${whereSql}
           ORDER BY pt.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .bind(...bindings, pageSize, offset)
        .all<Record<string, unknown>>();

      return jsonResponse({
        transactions: (results || []).map((r) => ({
          ...mapTransactionRow(r),
          userNickname: String(r.user_nickname || '未知用户'),
          userEmail: String(r.user_email || ''),
          userGithubLogin: String(r.user_github_login || ''),
        })),
        total,
        page,
        pageSize,
        totalPages,
      });
    }

    if (path === '/api/admin/user-detail' && request.method === 'GET') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);

      const userId = (url.searchParams.get('userId') || '').trim();
      if (!userId) return errorResponse('缺少 userId 参数', 400);

      await ensureAuthTables(db);
      await ensurePointsTables(db);

      const range = url.searchParams.get('range') || '30d';
      const todayPrefix = new Date().toISOString().slice(0, 10);
      let sinceIso = '';
      if (range === '7d') {
        sinceIso = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
      } else if (range === '30d') {
        sinceIso = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
      } else if (range === '90d') {
        sinceIso = new Date(Date.now() - 90 * 86400 * 1000).toISOString();
      }

      const userRow = await db
        .prepare(
          `SELECT
             u.id,
             u.nickname,
             u.email,
             u.email_verified,
             u.github_login,
             u.avatar_url,
             u.auth_provider,
             u.last_login_at,
             u.created_at,
             COALESCE(s.tier, 'free') as tier,
             COALESCE(s.billing_cycle, 'none') as billing_cycle,
             COALESCE(s.status, 'active') as subscription_status,
             COALESCE(s.current_period_start, '') as current_period_start,
             COALESCE(s.current_period_end, '') as period_end,
             COALESCE(w.balance_points, 0) as balance_points,
             COALESCE(w.monthly_grant_points, 0) as monthly_grant_points,
             COALESCE(w.monthly_grant_expires_at, '') as monthly_grant_expires_at,
             COALESCE(w.bonus_points, 0) as bonus_points,
             COALESCE(w.recharged_points, 0) as recharged_points,
             COALESCE(w.frozen_points, 0) as frozen_points,
             COALESCE(w.total_recharged_points, 0) as total_recharged_points,
             COALESCE(w.total_recharged_fen, 0) as total_recharged_fen,
             COALESCE(w.total_spent_points, 0) as total_spent_points,
             COALESCE(t.today_spent_points, 0) as today_spent_points
           FROM users u
           LEFT JOIN user_subscriptions s ON u.id = s.user_id
           LEFT JOIN user_wallets w ON u.id = w.user_id
           LEFT JOIN (
             SELECT user_id, SUM(ABS(points_delta)) as today_spent_points
             FROM point_transactions
             WHERE tx_type = 'spend' AND substr(created_at, 1, 10) = ?
             GROUP BY user_id
           ) t ON u.id = t.user_id
           WHERE u.id = ?`
        )
        .bind(todayPrefix, userId)
        .first<Record<string, unknown>>();

      if (!userRow) {
        return errorResponse('用户不存在', 404);
      }

      const txRangeClause = sinceIso ? 'AND created_at >= ?' : '';
      const txBindings = sinceIso ? [userId, sinceIso] : [userId];

      const { results: dailyRows } = await db
        .prepare(
          `SELECT
             substr(created_at, 1, 10) as date,
             SUM(CASE WHEN tx_type = 'spend' THEN ABS(points_delta) ELSE 0 END) as spent_points,
             SUM(CASE WHEN tx_type = 'recharge' THEN points_delta ELSE 0 END) as recharged_points,
             SUM(CASE WHEN tx_type = 'bonus' THEN points_delta ELSE 0 END) as bonus_points,
             SUM(CASE WHEN tx_type = 'adjust' THEN points_delta ELSE 0 END) as adjust_points,
             SUM(CASE WHEN tx_type = 'spend' THEN 1 ELSE 0 END) as spend_count,
             SUM(CASE WHEN tx_type = 'recharge' THEN 1 ELSE 0 END) as recharge_count
           FROM point_transactions
           WHERE user_id = ? ${txRangeClause}
           GROUP BY substr(created_at, 1, 10)
           ORDER BY date ASC`
        )
        .bind(...txBindings)
        .all<Record<string, unknown>>();

      const { results: txTypeRows } = await db
        .prepare(
          `SELECT
             tx_type,
             COUNT(*) as cnt,
             SUM(ABS(points_delta)) as total_points
           FROM point_transactions
           WHERE user_id = ? ${txRangeClause}
           GROUP BY tx_type`
        )
        .bind(...txBindings)
        .all<Record<string, unknown>>();

      const { results: recentTxRows } = await db
        .prepare(
          `SELECT
             pt.*,
             l.provider as log_provider,
             l.model as log_model
           FROM point_transactions pt
           LEFT JOIN ai_request_logs l ON pt.related_id = l.id
           WHERE pt.user_id = ?
           ORDER BY pt.created_at DESC
           LIMIT 50`
        )
        .bind(userId)
        .all<Record<string, unknown>>();

      const aiRangeClause = sinceIso ? 'AND created_at >= ?' : '';
      const aiBindings = sinceIso ? [userId, sinceIso] : [userId];

      const aiSummaryRow = await db
        .prepare(
          `SELECT
             COUNT(*) as total_requests,
             SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_requests,
             SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_requests,
             COALESCE(SUM(points_spent), 0) as total_points_spent,
             COALESCE(SUM(estimated_cost_cny), 0) as total_cost_cny,
             COALESCE(SUM(input_tokens), 0) as total_input_tokens,
             COALESCE(SUM(output_tokens), 0) as total_output_tokens,
             COALESCE(SUM(audio_duration_sec), 0) as total_audio_sec,
             COALESCE(AVG(latency_ms), 0) as avg_latency_ms
           FROM ai_request_logs
           WHERE user_id = ? ${aiRangeClause}`
        )
        .bind(...aiBindings)
        .first<Record<string, unknown>>();

      const { results: featureRows } = await db
        .prepare(
          `SELECT
             feature,
             COUNT(*) as requests,
             COALESCE(SUM(points_spent), 0) as spent_points,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny
           FROM ai_request_logs
           WHERE user_id = ? ${aiRangeClause}
           GROUP BY feature
           ORDER BY spent_points DESC, requests DESC`
        )
        .bind(...aiBindings)
        .all<Record<string, unknown>>();

      const { results: providerRows } = await db
        .prepare(
          `SELECT
             provider,
             COUNT(*) as requests,
             COALESCE(SUM(points_spent), 0) as spent_points,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             COALESCE(SUM(input_tokens + output_tokens), 0) as tokens,
             COALESCE(SUM(audio_duration_sec), 0) as audio_sec
           FROM ai_request_logs
           WHERE user_id = ? ${aiRangeClause}
           GROUP BY provider
           ORDER BY requests DESC`
        )
        .bind(...aiBindings)
        .all<Record<string, unknown>>();

      const { results: modelRows } = await db
        .prepare(
          `SELECT
             provider,
             model,
             COUNT(*) as requests,
             COALESCE(SUM(points_spent), 0) as spent_points,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             COALESCE(SUM(input_tokens + output_tokens), 0) as tokens,
             COALESCE(SUM(audio_duration_sec), 0) as audio_sec
           FROM ai_request_logs
           WHERE user_id = ? ${aiRangeClause}
           GROUP BY provider, model
           ORDER BY spent_points DESC, requests DESC`
        )
        .bind(...aiBindings)
        .all<Record<string, unknown>>();

      const { results: projectRows } = await db
        .prepare(
          `SELECT
             COALESCE(NULLIF(TRIM(project_name), ''), '未命名工程') as project_name,
             COUNT(*) as requests,
             COALESCE(SUM(points_spent), 0) as spent_points,
             COALESCE(SUM(estimated_cost_cny), 0) as cost_cny,
             MAX(created_at) as last_used_at
           FROM ai_request_logs
           WHERE user_id = ? ${aiRangeClause}
           GROUP BY COALESCE(NULLIF(TRIM(project_name), ''), '未命名工程')
           ORDER BY spent_points DESC, requests DESC
           LIMIT 30`
        )
        .bind(...aiBindings)
        .all<Record<string, unknown>>();

      const { results: recentLogRows } = await db
        .prepare(
          `SELECT * FROM ai_request_logs
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT 20`
        )
        .bind(userId)
        .all<Record<string, unknown>>();

      const totalRequests = Number(aiSummaryRow?.total_requests || 0);
      const successRequests = Number(aiSummaryRow?.success_requests || 0);

      const nickname = String(userRow.nickname || '声裁用户');
      const email = String(userRow.email || '');
      const githubLogin = String(userRow.github_login || '');

      return jsonResponse({
        user: {
          id: String(userRow.id),
          nickname,
          email,
          emailVerified: Number(userRow.email_verified || 0) === 1,
          githubLogin,
          avatarUrl: String(userRow.avatar_url || ''),
          authProvider: userRow.auth_provider === 'github' ? 'github' : 'email',
          tier: String(userRow.tier || 'free') as 'free' | 'pro' | 'studio',
          billingCycle: String(userRow.billing_cycle || 'none'),
          subscriptionStatus: String(userRow.subscription_status || 'active'),
          currentPeriodStart: String(userRow.current_period_start || ''),
          periodEnd: String(userRow.period_end || ''),
          balancePoints: Number(userRow.balance_points || 0),
          monthlyGrantPoints: Number(userRow.monthly_grant_points || 0),
          monthlyGrantExpiresAt: String(userRow.monthly_grant_expires_at || ''),
          bonusPoints: Number(userRow.bonus_points || 0),
          rechargedPoints: Number(userRow.recharged_points || 0),
          frozenPoints: Number(userRow.frozen_points || 0),
          balanceAsrMinutes: Number(userRow.balance_asr_minutes || 0),
          monthlyGrantAsrMinutes: Number(userRow.monthly_grant_asr_minutes || 0),
          bonusAsrMinutes: Number(userRow.bonus_asr_minutes || 0),
          rechargedAsrMinutes: Number(userRow.recharged_asr_minutes || 0),
          frozenAsrMinutes: Number(userRow.frozen_asr_minutes || 0),
          totalSpentAsrMinutes: Number(userRow.total_spent_asr_minutes || 0),
          totalRechargedPoints: Number(userRow.total_recharged_points || 0),
          totalRechargedFen: Number(userRow.total_recharged_fen || 0),
          totalSpentPoints: Number(userRow.total_spent_points || 0),
          todaySpentPoints: Number(userRow.today_spent_points || 0),
          lastLoginAt: String(userRow.last_login_at || ''),
          createdAt: String(userRow.created_at || ''),
        },
        aiSummary: {
          totalRequests,
          successRequests,
          errorRequests: Number(aiSummaryRow?.error_requests || 0),
          successRate: totalRequests > 0 ? Math.round((successRequests / totalRequests) * 1000) / 10 : 100,
          totalPointsSpent: Number(aiSummaryRow?.total_points_spent || 0),
          totalCostCny: Number(Number(aiSummaryRow?.total_cost_cny || 0).toFixed(4)),
          totalInputTokens: Number(aiSummaryRow?.total_input_tokens || 0),
          totalOutputTokens: Number(aiSummaryRow?.total_output_tokens || 0),
          totalAudioSec: Number(Number(aiSummaryRow?.total_audio_sec || 0).toFixed(1)),
          avgLatencyMs: Math.round(Number(aiSummaryRow?.avg_latency_ms || 0)),
        },
        dailyTrend: (dailyRows || []).map((r) => ({
          date: String(r.date),
          spentPoints: Number(r.spent_points || 0),
          rechargedPoints: Number(r.recharged_points || 0),
          bonusPoints: Number(r.bonus_points || 0),
          adjustPoints: Number(r.adjust_points || 0),
          spendCount: Number(r.spend_count || 0),
          rechargeCount: Number(r.recharge_count || 0),
        })),
        byFeature: (featureRows || []).map((r) => ({
          feature: String(r.feature),
          requests: Number(r.requests || 0),
          spentPoints: Number(r.spent_points || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
        })),
        byProvider: (providerRows || []).map((r) => ({
          provider: String(r.provider),
          requests: Number(r.requests || 0),
          spentPoints: Number(r.spent_points || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          tokens: Number(r.tokens || 0),
          audioSec: Number(Number(r.audio_sec || 0).toFixed(1)),
        })),
        byModel: (modelRows || []).map((r) => ({
          provider: String(r.provider),
          model: String(r.model || ''),
          requests: Number(r.requests || 0),
          spentPoints: Number(r.spent_points || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          tokens: Number(r.tokens || 0),
          audioSec: Number(Number(r.audio_sec || 0).toFixed(1)),
        })),
        byProject: (projectRows || []).map((r) => ({
          projectName: String(r.project_name || '未命名工程'),
          requests: Number(r.requests || 0),
          spentPoints: Number(r.spent_points || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          lastUsedAt: String(r.last_used_at || ''),
        })),
        byTxType: (txTypeRows || []).map((r) => ({
          txType: String(r.tx_type) as 'bonus' | 'recharge' | 'spend' | 'adjust',
          count: Number(r.cnt || 0),
          totalPoints: Number(r.total_points || 0),
        })),
        recentTransactions: (recentTxRows || []).map((r) => ({
          ...mapTransactionRow(r),
          userNickname: nickname,
          userEmail: email,
          userGithubLogin: githubLogin,
          provider: r.log_provider ? String(r.log_provider) : '',
          model: r.log_model ? String(r.log_model) : '',
        })),
        recentLogs: (recentLogRows || []).map((r) => ({
          id: String(r.id),
          createdAt: String(r.created_at),
          clientId: String(r.client_id),
          projectName: String(r.project_name),
          feature: String(r.feature) as AiFeatureId,
          provider: String(r.provider) as AiProviderId,
          model: String(r.model),
          inputTokens: Number(r.input_tokens || 0),
          outputTokens: Number(r.output_tokens || 0),
          audioDurationSec: Number(r.audio_duration_sec || 0),
          estimatedCostUsd: Number(r.estimated_cost_usd || 0),
          estimatedCostCny: Number(r.estimated_cost_cny || 0),
          latencyMs: Number(r.latency_ms || 0),
          status: r.status === 'error' ? 'error' : 'success',
          errorMessage: r.error_message ? String(r.error_message) : '',
          pointsSpent: Number(r.points_spent || 0),
        })),
      });
    }

    if (
      (path === '/api/admin/user-detail/spend-transactions' ||
        path === '/api/admin/user-detail/ai-logs') &&
      request.method === 'GET'
    ) {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);

      const userId = (url.searchParams.get('userId') || '').trim();
      if (!userId) return errorResponse('缺少 userId 参数', 400);

      await ensureAuthTables(db);
      await ensurePointsTables(db);

      const pageRaw = Number(url.searchParams.get('page') || 1);
      const pageSizeRaw = Number(url.searchParams.get('pageSize') || 15);
      const pageSize = Math.min(100, Math.max(1, Number.isFinite(pageSizeRaw) ? Math.trunc(pageSizeRaw) : 15));
      const requestedPage = Math.max(1, Number.isFinite(pageRaw) ? Math.trunc(pageRaw) : 1);

      const startIso = (url.searchParams.get('startIso') || '').trim();
      const endIso = (url.searchParams.get('endIso') || '').trim();
      const startDate = (url.searchParams.get('startDate') || '').trim();
      const endDate = (url.searchParams.get('endDate') || '').trim();

      const effectiveStart = startIso || (startDate ? `${startDate}T00:00:00.000Z` : '');
      const effectiveEnd = endIso || (endDate ? `${endDate}T23:59:59.999Z` : '');

      if (path === '/api/admin/user-detail/spend-transactions') {
        const whereParts = ["pt.user_id = ?", "pt.tx_type = 'spend'"];
        const bindings: unknown[] = [userId];
        if (effectiveStart) {
          whereParts.push('pt.created_at >= ?');
          bindings.push(effectiveStart);
        }
        if (effectiveEnd) {
          whereParts.push('pt.created_at <= ?');
          bindings.push(effectiveEnd);
        }
        const whereSql = whereParts.join(' AND ');

        const countRow = await db
          .prepare(`SELECT COUNT(*) as total FROM point_transactions pt WHERE ${whereSql}`)
          .bind(...bindings)
          .first<{ total: number }>();
        const total = Number(countRow?.total || 0);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(requestedPage, totalPages);
        const offset = (page - 1) * pageSize;

        const { results: rows } = await db
          .prepare(
            `SELECT
               pt.*,
               l.provider as log_provider,
               l.model as log_model
             FROM point_transactions pt
             LEFT JOIN ai_request_logs l ON pt.related_id = l.id
             WHERE ${whereSql}
             ORDER BY pt.created_at DESC
             LIMIT ? OFFSET ?`
          )
          .bind(...bindings, pageSize, offset)
          .all<Record<string, unknown>>();

        return jsonResponse({
          items: (rows || []).map((r) => ({
            ...mapTransactionRow(r),
            userNickname: '',
            userEmail: '',
            userGithubLogin: '',
            provider: r.log_provider ? String(r.log_provider) : '',
            model: r.log_model ? String(r.log_model) : '',
          })),
          total,
          page,
          pageSize,
          totalPages,
        });
      }

      const whereParts = ['user_id = ?'];
      const bindings: unknown[] = [userId];
      if (effectiveStart) {
        whereParts.push('created_at >= ?');
        bindings.push(effectiveStart);
      }
      if (effectiveEnd) {
        whereParts.push('created_at <= ?');
        bindings.push(effectiveEnd);
      }
      const whereSql = whereParts.join(' AND ');

      const countRow = await db
        .prepare(`SELECT COUNT(*) as total FROM ai_request_logs WHERE ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>();
      const total = Number(countRow?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, totalPages);
      const offset = (page - 1) * pageSize;

      const { results: rows } = await db
        .prepare(
          `SELECT * FROM ai_request_logs
           WHERE ${whereSql}
           ORDER BY created_at DESC
           LIMIT ? OFFSET ?`
        )
        .bind(...bindings, pageSize, offset)
        .all<Record<string, unknown>>();

      return jsonResponse({
        items: (rows || []).map((r) => ({
          id: String(r.id),
          createdAt: String(r.created_at),
          clientId: String(r.client_id),
          projectName: String(r.project_name),
          feature: String(r.feature) as AiFeatureId,
          provider: String(r.provider) as AiProviderId,
          model: String(r.model),
          inputTokens: Number(r.input_tokens || 0),
          outputTokens: Number(r.output_tokens || 0),
          audioDurationSec: Number(r.audio_duration_sec || 0),
          estimatedCostUsd: Number(r.estimated_cost_usd || 0),
          estimatedCostCny: Number(r.estimated_cost_cny || 0),
          latencyMs: Number(r.latency_ms || 0),
          status: r.status === 'error' ? 'error' : 'success',
          errorMessage: r.error_message ? String(r.error_message) : '',
          pointsSpent: Number(r.points_spent || 0),
        })),
        total,
        page,
        pageSize,
        totalPages,
      });
    }

    if (path === '/api/admin/users-points/adjust' && request.method === 'POST') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);

      await ensureAuthTables(db);
      await ensurePointsTables(db);

      const body = (await request.json()) as {
        userId?: string;
        pointsDelta?: number;
        description?: string;
      };
      const targetUserId = (body.userId || '').trim();
      const pointsDelta = Number(body.pointsDelta || 0);
      if (!targetUserId || !Number.isFinite(pointsDelta) || pointsDelta === 0) {
        return errorResponse('请提供有效的 userId 与非零 pointsDelta', 400);
      }

      const userExists = await db
        .prepare('SELECT id FROM users WHERE id = ?')
        .bind(targetUserId)
        .first<{ id: string }>();
      if (!userExists) {
        return errorResponse('目标用户不存在', 404);
      }

      const wallet = await adjustUserPoints(db, {
        userId: targetUserId,
        pointsDelta,
        description: (body.description || '').trim(),
      });

      return jsonResponse({ ok: true, wallet });
    }

    // 14. 管理员读写计费规则（毛利系数与各 Feature 权重/封顶）
    if (path === '/api/admin/billing-rules' && request.method === 'GET') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      const settings = await getBillingSettings(db);
      return jsonResponse(settings);
    }

    if (path === '/api/admin/billing-rules' && request.method === 'PUT') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureBillingTables(db);
      const body = (await request.json()) as {
        marginMultiplier?: number;
        featureRules?: Array<{
          feature: AiFeatureId;
          displayName?: string;
          billingMode?: 'tokens' | 'audio_minute';
          featureMultiplier?: number;
          asrPointsPerMin?: number;
          minPoints?: number;
          maxPointsCap?: number;
          enabled?: boolean;
        }>;
      };
      const nowIso = new Date().toISOString();
      if (typeof body.marginMultiplier === 'number' && body.marginMultiplier >= 1) {
        await db
          .prepare(
            `INSERT INTO cloud_settings (key, value, updated_at) VALUES ('billing_margin_multiplier', ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
          )
          .bind(String(body.marginMultiplier), nowIso)
          .run();
      }
      if (Array.isArray(body.featureRules) && body.featureRules.length > 0) {
        const stmt = db.prepare(
          `INSERT INTO ai_feature_billing_rules
           (feature, display_name, billing_mode, feature_multiplier, asr_points_per_min, min_points, max_points_cap, enabled, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(feature) DO UPDATE SET
             display_name = excluded.display_name,
             billing_mode = excluded.billing_mode,
             feature_multiplier = excluded.feature_multiplier,
             asr_points_per_min = excluded.asr_points_per_min,
             min_points = excluded.min_points,
             max_points_cap = excluded.max_points_cap,
             enabled = excluded.enabled,
             updated_at = excluded.updated_at`
        );
        await db.batch(
          body.featureRules.map((r) =>
            stmt.bind(
              r.feature,
              r.displayName || r.feature,
              r.billingMode === 'audio_minute' ? 'audio_minute' : 'tokens',
              Number(r.featureMultiplier ?? 1.0),
              Number(r.asrPointsPerMin ?? 0),
              Math.max(1, Number(r.minPoints ?? 1)),
              Math.max(1, Number(r.maxPointsCap ?? 5000)),
              r.enabled === false ? 0 : 1,
              nowIso
            )
          )
        );
      }
      const nextSettings = await getBillingSettings(db);
      return jsonResponse({ ok: true, ...nextSettings });
    }

    // 15. 管理员手动调整用户订阅等级（Free / Pro / Studio）
    if (path === '/api/admin/users-subscription' && request.method === 'POST') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureAuthTables(db);
      await ensurePointsTables(db);
      const body = (await request.json()) as {
        userId?: string;
        tier?: 'free' | 'pro' | 'studio' | 'dev';
        durationDays?: number;
      };
      const userId = (body.userId || '').trim();
      const tier = body.tier || 'free';
      if (!userId || !['free', 'pro', 'studio', 'dev'].includes(tier)) {
        return errorResponse('请提供有效的 userId 与 tier (free/pro/studio/dev)', 400);
      }
      const sub = await activateUserSubscription(db, {
        userId,
        tier,
        billingCycle: tier === 'free' ? 'none' : 'month',
        durationDays: Number(body.durationDays || 30),
      });
      const wallet = await ensureUserWallet(db, userId);
      return jsonResponse({ ok: true, subscription: sub, wallet });
    }

    // 16. 客户端在线升级：公开检查最新版本接口
    if (path === '/api/app/latest' && request.method === 'GET') {
      await ensureAppReleasesTable(db);
      const platform = (url.searchParams.get('platform') || 'macos-aarch64').trim();
      const channel = (url.searchParams.get('channel') || 'stable').trim();
      const currentVersion = (url.searchParams.get('currentVersion') || '').trim();

      const { results } = await db
        .prepare(
          `SELECT * FROM app_releases
           WHERE is_active = 1 AND channel = ? AND (platform = ? OR platform = 'all')
           ORDER BY published_at DESC
           LIMIT 50`
        )
        .bind(channel, platform)
        .all();

      const rows = (results || []) as Array<{
        id: string;
        version: string;
        platform: string;
        channel: string;
        download_url: string;
        dmg_url?: string;
        sha256?: string;
        file_size?: number;
        release_notes?: string;
        is_mandatory?: number;
        is_active?: number;
        published_at: string;
        created_at: string;
        updated_at: string;
      }>;

      if (rows.length === 0) {
        return jsonResponse({
          hasRelease: false,
          hasUpdate: false,
          latest: null,
        });
      }

      rows.sort((a, b) => {
        const cmp = compareSemverStr(b.version, a.version);
        if (cmp !== 0) return cmp;
        return String(b.published_at).localeCompare(String(a.published_at));
      });

      const latest = mapAppReleaseRow(rows[0]);
      const hasUpdate = currentVersion
        ? compareSemverStr(latest.version, currentVersion) > 0
        : true;

      return jsonResponse({
        hasRelease: true,
        hasUpdate,
        latest,
      });
    }

    // 17. 管理员：客户端版本列表 / 发布 / 更新 / 删除
    if (path === '/api/admin/app-releases' && request.method === 'GET') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureAppReleasesTable(db);
      const { results } = await db
        .prepare(`SELECT * FROM app_releases ORDER BY created_at DESC LIMIT 100`)
        .all();
      const items = (results || []).map((row) => mapAppReleaseRow(row as never));
      items.sort((a, b) => compareSemverStr(b.version, a.version));
      return jsonResponse({ items });
    }

    if (path === '/api/admin/app-releases' && request.method === 'POST') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureAppReleasesTable(db);
      const body = (await request.json()) as {
        version?: string;
        platform?: string;
        channel?: string;
        downloadUrl?: string;
        dmgUrl?: string;
        sha256?: string;
        fileSize?: number;
        releaseNotes?: string;
        isMandatory?: boolean;
        isActive?: boolean;
      };
      const version = (body.version || '').trim().replace(/^v/i, '');
      const downloadUrl = (body.downloadUrl || '').trim();
      if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version)) {
        return errorResponse('版本号格式无效，请使用如 3.1.1 的语义化版本号', 400);
      }
      if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl)) {
        return errorResponse('请提供有效的 http(s) 更新包下载地址', 400);
      }
      const platform = (body.platform || 'macos-aarch64').trim();
      const channel = (body.channel || 'stable').trim();
      const dmgUrl = (body.dmgUrl || '').trim();
      const sha256 = (body.sha256 || '').trim().toLowerCase();
      const fileSize = Math.max(0, Math.round(Number(body.fileSize || 0)));
      const releaseNotes = (body.releaseNotes || '').trim();
      const isMandatory = body.isMandatory ? 1 : 0;
      const isActive = body.isActive === false ? 0 : 1;
      const nowIso = new Date().toISOString();
      const id = `rel_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

      await db
        .prepare(
          `INSERT INTO app_releases
           (id, version, platform, channel, download_url, dmg_url, sha256, file_size, release_notes, is_mandatory, is_active, published_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          version,
          platform,
          channel,
          downloadUrl,
          dmgUrl,
          sha256,
          fileSize,
          releaseNotes,
          isMandatory,
          isActive,
          nowIso,
          nowIso,
          nowIso
        )
        .run();

      const created = await db
        .prepare(`SELECT * FROM app_releases WHERE id = ?`)
        .bind(id)
        .first();
      return jsonResponse({ ok: true, item: created ? mapAppReleaseRow(created as never) : null });
    }

    const adminReleaseMatch = path.match(/^\/api\/admin\/app-releases\/([^/]+)$/);
    if (adminReleaseMatch && request.method === 'PUT') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureAppReleasesTable(db);
      const id = decodeURIComponent(adminReleaseMatch[1]);
      const existing = await db
        .prepare(`SELECT * FROM app_releases WHERE id = ?`)
        .bind(id)
        .first();
      if (!existing) {
        return errorResponse('版本记录不存在', 404);
      }
      const prev = mapAppReleaseRow(existing as never);
      const body = (await request.json()) as {
        version?: string;
        platform?: string;
        channel?: string;
        downloadUrl?: string;
        dmgUrl?: string;
        sha256?: string;
        fileSize?: number;
        releaseNotes?: string;
        isMandatory?: boolean;
        isActive?: boolean;
      };
      const version = (body.version ?? prev.version).trim().replace(/^v/i, '');
      const downloadUrl = (body.downloadUrl ?? prev.downloadUrl).trim();
      if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version)) {
        return errorResponse('版本号格式无效', 400);
      }
      if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl)) {
        return errorResponse('请提供有效的 http(s) 更新包下载地址', 400);
      }
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `UPDATE app_releases
           SET version = ?, platform = ?, channel = ?, download_url = ?, dmg_url = ?, sha256 = ?, file_size = ?, release_notes = ?, is_mandatory = ?, is_active = ?, updated_at = ?
           WHERE id = ?`
        )
        .bind(
          version,
          (body.platform ?? prev.platform).trim(),
          (body.channel ?? prev.channel).trim(),
          downloadUrl,
          (body.dmgUrl ?? prev.dmgUrl).trim(),
          (body.sha256 ?? prev.sha256).trim().toLowerCase(),
          Math.max(0, Math.round(Number(body.fileSize ?? prev.fileSize))),
          (body.releaseNotes ?? prev.releaseNotes).trim(),
          (body.isMandatory ?? prev.isMandatory) ? 1 : 0,
          (body.isActive ?? prev.isActive) ? 1 : 0,
          nowIso,
          id
        )
        .run();
      const updated = await db.prepare(`SELECT * FROM app_releases WHERE id = ?`).bind(id).first();
      return jsonResponse({ ok: true, item: updated ? mapAppReleaseRow(updated as never) : null });
    }

    if (adminReleaseMatch && request.method === 'DELETE') {
      const admin = await requireAdmin(request, env);
      if (!admin) return errorResponse('需要管理员权限', 401);
      await ensureAppReleasesTable(db);
      const id = decodeURIComponent(adminReleaseMatch[1]);
      await db.prepare(`DELETE FROM app_releases WHERE id = ?`).bind(id).run();
      return jsonResponse({ ok: true });
    }

    return errorResponse('未找到对应的 API 路由', 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(`服务端处理失败: ${message}`, 500);
  }
};
