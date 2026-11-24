import {
  AdminStatsResponse,
  AiFeatureId,
  AiPricingRule,
  AiProviderId,
  AiRequestLogItem,
  ShareCommentItem,
  SharedDocumentPayload,
  ShareNoteType,
} from '../../src/types/cloud';
import { signAdminToken, verifyAdminToken } from './_lib/auth';
import { DEFAULT_PRICING_RULES, DEFAULT_USD_TO_CNY, estimateCostFromRules } from './_lib/pricing';

interface Env {
  DB?: D1Database;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_JWT_SECRET?: string;
  WECHAT_APP_ID?: string;
  WECHAT_APP_SECRET?: string;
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
    return jsonResponse({
      ok: true,
      service: 'tapwave-cloud',
      d1Bound: Boolean(env.DB),
      wechatConfigured: Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET),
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
    // 1. 创建/更新文稿分享
    if (path === '/api/shares' && request.method === 'POST') {
      const body = (await request.json()) as {
        shareId?: string;
        editorToken?: string;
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

      // 若提供了 shareId 和匹配的 editorToken，则更新已有分享
      if (body.shareId && body.editorToken) {
        const existing = await db
          .prepare('SELECT id, editor_token FROM shared_documents WHERE id = ?')
          .bind(body.shareId)
          .first<{ id: string; editor_token: string }>();

        if (existing && existing.editor_token === body.editorToken) {
          await db
            .prepare(
              `UPDATE shared_documents
               SET title = ?, subtitle = ?, project_name = ?, speakers_json = ?, sections_json = ?,
                   total_duration_sec = ?, word_count = ?, updated_at = ?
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
              now,
              existing.id
            )
            .run();

          return jsonResponse({
            shareId: existing.id,
            editorToken: existing.editor_token,
            sharePath: `/s/${existing.id}`,
            updatedAt: now,
          });
        }
      }

      const shareId = generateShortId('tw');
      const editorToken = generateSecretToken();

      await db
        .prepare(
          `INSERT INTO shared_documents
           (id, editor_token, title, subtitle, project_name, speakers_json, sections_json, total_duration_sec, word_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          now,
          now
        )
        .run();

      // 同步剪辑师本地已有备注到云端
      if (Array.isArray(body.initialComments) && body.initialComments.length > 0) {
        const stmt = db.prepare(
          `INSERT OR IGNORE INTO share_comments
           (id, share_id, author_name, author_avatar, author_color, note_type, target_paragraph_id, target_quote, start_sec, end_sec, content, source, resolved, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const batch = body.initialComments
          .filter((c) => c && c.content && c.targetParagraphId)
          .map((c) =>
            stmt.bind(
              c.id || generateShortId('cmt'),
              shareId,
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
      }

      return jsonResponse(
        {
          shareId,
          editorToken,
          sharePath: `/s/${shareId}`,
          createdAt: now,
          updatedAt: now,
        },
        201
      );
    }

    // 2. 获取公开分享文稿详情 & 备注
    const shareGetMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)$/);
    if (shareGetMatch && request.method === 'GET') {
      const shareId = shareGetMatch[1];
      const doc = await db
        .prepare('SELECT * FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<Record<string, unknown>>();

      if (!doc) {
        return errorResponse('未找到该分享文稿，链接可能已失效或不存在', 404);
      }

      const { results: commentRows } = await db
        .prepare('SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at DESC')
        .bind(shareId)
        .all<Record<string, unknown>>();

      const payload: SharedDocumentPayload = {
        id: String(doc.id),
        title: String(doc.title),
        subtitle: String(doc.subtitle || ''),
        projectName: String(doc.project_name || ''),
        speakers: JSON.parse(String(doc.speakers_json || '[]')),
        sections: JSON.parse(String(doc.sections_json || '[]')),
        totalDurationSec: Number(doc.total_duration_sec || 0),
        wordCount: Number(doc.word_count || 0),
        comments: (commentRows || []).map(mapCommentRow),
        createdAt: String(doc.created_at),
        updatedAt: String(doc.updated_at),
      };

      return jsonResponse(payload);
    }

    // 3. 网页端提交新备注
    const shareCommentsMatch = path.match(/^\/api\/shares\/([a-zA-Z0-9_-]+)\/comments$/);
    if (shareCommentsMatch && request.method === 'POST') {
      const shareId = shareCommentsMatch[1];
      const exists = await db
        .prepare('SELECT id FROM shared_documents WHERE id = ?')
        .bind(shareId)
        .first<{ id: string }>();
      if (!exists) {
        return errorResponse('分享文稿不存在', 404);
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
      const [, shareId, commentId] = commentPatchMatch;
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
      const provider = (body.provider || 'deepseek') as AiProviderId;
      const feature = (body.feature || 'transcript_analysis') as AiFeatureId;
      const model = (body.model || '').trim() || provider;
      const inputTokens = Math.max(0, Math.round(Number(body.inputTokens || 0)));
      const outputTokens = Math.max(0, Math.round(Number(body.outputTokens || 0)));
      const audioDurationSec = Math.max(0, Number(body.audioDurationSec || 0));
      const latencyMs = Math.max(0, Math.round(Number(body.latencyMs || 0)));
      const status = body.status === 'error' ? 'error' : 'success';

      const rules = await getPricingRules(db);
      const rate = await getUsdToCnyRate(db);

      const calc = estimateCostFromRules(
        { provider, model, inputTokens, outputTokens, audioDurationSec },
        rules,
        rate
      );

      // 若客户端未传成本或服务端有匹配规则，以服务端单价表为准（失败请求若未产生计费也可记录为0或按实际传值）
      const costUsd =
        status === 'error' && calc.costUsd === 0
          ? 0
          : calc.costUsd > 0
            ? calc.costUsd
            : Number(body.estimatedCostUsd || 0);
      const costCny =
        costUsd > 0 ? Number((costUsd * rate).toFixed(6)) : Number(body.estimatedCostCny || 0);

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
          (body.clientId || 'desktop').slice(0, 64),
          (body.projectName || '未命名项目').slice(0, 120),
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
          (body.errorMessage || '').slice(0, 300)
        )
        .run();

      return jsonResponse({ ok: true, id, estimatedCostUsd: costUsd, estimatedCostCny: costCny }, 201);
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
             COALESCE(SUM(estimated_cost_usd), 0) as cost_usd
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

      const response: AdminStatsResponse = {
        summary: {
          totalRequests: totalReq,
          successRequests: successReq,
          errorRequests: Number(summaryRow?.error_requests || 0),
          successRate: totalReq > 0 ? Number(((successReq / totalReq) * 100).toFixed(1)) : 100,
          totalCostUsd: Number(Number(summaryRow?.total_cost_usd || 0).toFixed(4)),
          totalCostCny: Number(Number(summaryRow?.total_cost_cny || 0).toFixed(4)),
          totalInputTokens: Number(summaryRow?.total_input_tokens || 0),
          totalOutputTokens: Number(summaryRow?.total_output_tokens || 0),
          totalAudioSec: Number(Number(summaryRow?.total_audio_sec || 0).toFixed(1)),
          avgLatencyMs: Math.round(Number(summaryRow?.avg_latency_ms || 0)),
        },
        dailyTrend: (dailyRows || []).map((r) => ({
          date: String(r.date),
          requests: Number(r.requests || 0),
          costCny: Number(Number(r.cost_cny || 0).toFixed(4)),
          costUsd: Number(Number(r.cost_usd || 0).toFixed(4)),
        })),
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

    return errorResponse('未找到对应的 API 路由', 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(`服务端处理失败: ${message}`, 500);
  }
};
