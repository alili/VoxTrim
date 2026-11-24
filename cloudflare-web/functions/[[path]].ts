interface Env {
  DB?: D1Database;
  ASSETS: Fetcher;
  WECHAT_APP_ID?: string;
  WECHAT_APP_SECRET?: string;
  SESSION_SECRET?: string;
}

interface WechatSessionUser {
  openId: string;
  nickname: string;
  avatarUrl: string;
  isDemo?: boolean;
}

const SESSION_COOKIE_NAME = 'tw_wx_session';

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Credentials': 'true',
  };
}

function jsonResponse(
  request: Request,
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder().encode(secret || 'tapwave-default-session-secret');
  return crypto.subtle.importKey('raw', enc, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

async function signSessionToken(user: WechatSessionUser, secret: string): Promise<string> {
  const payload = {
    user,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await getHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toBase64Url(sig)}`;
}

async function verifySessionToken(token: string, secret: string): Promise<WechatSessionUser | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  try {
    const key = await getHmacKey(secret);
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(sigB64),
      new TextEncoder().encode(payloadB64),
    );
    if (!ok) return null;
    const jsonStr = new TextDecoder().decode(fromBase64Url(payloadB64));
    const parsed = JSON.parse(jsonStr) as { user?: WechatSessionUser; exp?: number };
    if (!parsed.user?.openId || !parsed.exp || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed.user;
  } catch {
    return null;
  }
}

function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get('Cookie') || '';
  const map: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      map[k] = decodeURIComponent(v);
    }
  }
  return map;
}

async function getSessionUser(request: Request, env: Env): Promise<WechatSessionUser | null> {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  return verifySessionToken(token, env.SESSION_SECRET || 'tapwave-default-session-secret');
}

function buildSessionCookieHeader(token: string, request: Request): string {
  const isHttps = new URL(request.url).protocol === 'https:';
  const secure = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure}`;
}

function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  // 网页分享页路由 /s/:shareId
  if (request.method === 'GET' && /^\/s\/[^/]+$/.test(path)) {
    const shareUrl = new URL('/share.html', url.origin);
    return env.ASSETS.fetch(new Request(shareUrl.toString(), request));
  }

  // 健康检查
  if (request.method === 'GET' && path === '/api/health') {
    return jsonResponse(request, {
      ok: true,
      d1Bound: Boolean(env.DB),
      wechatConfigured: Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET),
    });
  }

  // 查询网页端微信登录配置
  if (request.method === 'GET' && path === '/api/auth/wechat/config') {
    return jsonResponse(request, {
      wechatConfigured: Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET),
      appId: env.WECHAT_APP_ID || '',
    });
  }

  // 获取当前已登录微信用户
  if (request.method === 'GET' && path === '/api/auth/wechat/me') {
    const user = await getSessionUser(request, env);
    return jsonResponse(request, { user });
  }

  // 退出微信登录
  if (request.method === 'POST' && path === '/api/auth/wechat/logout') {
    return jsonResponse(
      request,
      { ok: true },
      200,
      { 'Set-Cookie': clearSessionCookieHeader() },
    );
  }

  // 发起微信开放平台扫码登录
  if (request.method === 'GET' && path === '/api/auth/wechat/login') {
    if (!env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET) {
      return jsonResponse(request, { error: '服务端未配置 WECHAT_APP_ID / WECHAT_APP_SECRET' }, 400);
    }
    const redirectTarget = url.searchParams.get('redirect') || '/';
    const callbackUrl = `${url.origin}/api/auth/wechat/callback`;
    const state = toBase64Url(new TextEncoder().encode(JSON.stringify({ redirect: redirectTarget })));
    const wxUrl = new URL('https://open.weixin.qq.com/connect/qrconnect');
    wxUrl.searchParams.set('appid', env.WECHAT_APP_ID);
    wxUrl.searchParams.set('redirect_uri', callbackUrl);
    wxUrl.searchParams.set('response_type', 'code');
    wxUrl.searchParams.set('scope', 'snsapi_login');
    wxUrl.searchParams.set('state', state);
    return Response.redirect(`${wxUrl.toString()}#wechat_redirect`, 302);
  }

  // 微信 OAuth 回调
  if (request.method === 'GET' && path === '/api/auth/wechat/callback') {
    const code = url.searchParams.get('code');
    const stateRaw = url.searchParams.get('state') || '';
    let redirectTarget = '/';
    try {
      const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(stateRaw))) as { redirect?: string };
      if (parsed.redirect && parsed.redirect.startsWith('/')) {
        redirectTarget = parsed.redirect;
      }
    } catch {
      // ignore
    }

    if (!code || !env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET) {
      return Response.redirect(`${url.origin}${redirectTarget}?wx_error=missing_code`, 302);
    }

    const tokenResp = await fetch(
      `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(env.WECHAT_APP_ID)}&secret=${encodeURIComponent(env.WECHAT_APP_SECRET)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`,
    );
    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      openid?: string;
      errcode?: number;
      errmsg?: string;
    };
    if (!tokenData.access_token || !tokenData.openid) {
      return Response.redirect(`${url.origin}${redirectTarget}?wx_error=token_failed`, 302);
    }

    const userResp = await fetch(
      `https://api.weixin.qq.com/sns/userinfo?access_token=${encodeURIComponent(tokenData.access_token)}&openid=${encodeURIComponent(tokenData.openid)}&lang=zh_CN`,
    );
    const userData = (await userResp.json()) as {
      openid?: string;
      nickname?: string;
      headimgurl?: string;
    };

    const user: WechatSessionUser = {
      openId: userData.openid || tokenData.openid,
      nickname: userData.nickname || '微信用户',
      avatarUrl: userData.headimgurl || '',
    };
    const token = await signSessionToken(user, env.SESSION_SECRET || 'tapwave-default-session-secret');
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${url.origin}${redirectTarget}`,
        'Set-Cookie': buildSessionCookieHeader(token, request),
      },
    });
  }

  // 演示微信登录（当未配置微信开放平台时用于本地/预览验证）
  if (request.method === 'POST' && path === '/api/auth/wechat/demo-login') {
    const body = (await request.json().catch(() => ({}))) as { nickname?: string; openId?: string };
    const nickname = (body.nickname || '').trim() || '微信访客';
    const openId = (body.openId || '').trim() || randomId('oWxDemo');
    const user: WechatSessionUser = {
      openId,
      nickname,
      avatarUrl: '',
      isDemo: true,
    };
    const token = await signSessionToken(user, env.SESSION_SECRET || 'tapwave-default-session-secret');
    return jsonResponse(
      request,
      { ok: true, user },
      200,
      { 'Set-Cookie': buildSessionCookieHeader(token, request) },
    );
  }

  if (!env.DB) {
    if (path.startsWith('/api/')) {
      return jsonResponse(request, { error: 'Cloudflare D1 数据库 (DB) 尚未绑定' }, 500);
    }
    return env.ASSETS.fetch(request);
  }

  // 创建或更新分享文稿
  if (request.method === 'POST' && path === '/api/shares') {
    const body = (await request.json().catch(() => ({}))) as {
      shareId?: string;
      editorToken?: string;
      ownerOpenId?: string;
      ownerNickname?: string;
      requireWechatAuth?: boolean;
      title?: string;
      subtitle?: string;
      projectName?: string;
      speakers?: unknown[];
      sections?: unknown[];
      totalDurationSec?: number;
      wordCount?: number;
      initialComments?: Array<{
        id: string;
        authorName: string;
        authorAvatar: string;
        authorColor: string;
        targetParagraphId: string;
        targetQuote: string;
        content: string;
        resolved: boolean;
      }>;
    };

    const now = new Date().toISOString();
    let shareId = (body.shareId || '').trim();
    let editorToken = (body.editorToken || '').trim();

    if (shareId) {
      const existing = await env.DB.prepare('SELECT editor_token FROM shares WHERE share_id = ?')
        .bind(shareId)
        .first<{ editor_token: string }>();
      if (!existing || existing.editor_token !== editorToken) {
        shareId = '';
        editorToken = '';
      }
    }

    if (!shareId) {
      shareId = randomId('sh');
      editorToken = randomId('ed');
      await env.DB.prepare(
        `INSERT INTO shares (
          share_id, editor_token, owner_open_id, owner_nickname, title, subtitle, project_name,
          speakers_json, sections_json, total_duration_sec, word_count, require_wechat_auth, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          shareId,
          editorToken,
          body.ownerOpenId || '',
          body.ownerNickname || '',
          body.title || '未命名播客文稿',
          body.subtitle || '',
          body.projectName || body.title || '未命名播客文稿',
          JSON.stringify(body.speakers || []),
          JSON.stringify(body.sections || []),
          Number(body.totalDurationSec || 0),
          Number(body.wordCount || 0),
          body.requireWechatAuth === false ? 0 : 1,
          now,
          now,
        )
        .run();

      if (Array.isArray(body.initialComments)) {
        for (const c of body.initialComments) {
          await env.DB.prepare(
            `INSERT OR IGNORE INTO share_comments (
              id, share_id, author_name, author_avatar, author_color, note_type,
              target_paragraph_id, target_quote, content, source, resolved, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'comment', ?, ?, ?, 'desktop', ?, ?, ?)`,
          )
            .bind(
              c.id || randomId('cmt'),
              shareId,
              c.authorName || '剪辑师',
              c.authorAvatar || '',
              c.authorColor || '#10b981',
              c.targetParagraphId || '',
              c.targetQuote || '',
              c.content || '',
              c.resolved ? 1 : 0,
              now,
              now,
            )
            .run();
        }
      }
    } else {
      await env.DB.prepare(
        `UPDATE shares SET
          owner_open_id = COALESCE(NULLIF(?, ''), owner_open_id),
          owner_nickname = COALESCE(NULLIF(?, ''), owner_nickname),
          title = ?, subtitle = ?, project_name = ?,
          speakers_json = ?, sections_json = ?, total_duration_sec = ?, word_count = ?,
          require_wechat_auth = ?, updated_at = ?
        WHERE share_id = ? AND editor_token = ?`,
      )
        .bind(
          body.ownerOpenId || '',
          body.ownerNickname || '',
          body.title || '未命名播客文稿',
          body.subtitle || '',
          body.projectName || body.title || '未命名播客文稿',
          JSON.stringify(body.speakers || []),
          JSON.stringify(body.sections || []),
          Number(body.totalDurationSec || 0),
          Number(body.wordCount || 0),
          body.requireWechatAuth === false ? 0 : 1,
          now,
          shareId,
          editorToken,
        )
        .run();
    }

    return jsonResponse(request, {
      shareId,
      editorToken,
      sharePath: `/s/${shareId}`,
      updatedAt: now,
    });
  }

  // 客户端查询访客授权列表
  const accessReqMatch = path.match(/^\/api\/shares\/([^/]+)\/access-requests$/);
  if (request.method === 'GET' && accessReqMatch) {
    const shareId = decodeURIComponent(accessReqMatch[1]);
    const editorToken = url.searchParams.get('editorToken') || '';
    const share = await env.DB.prepare('SELECT editor_token FROM shares WHERE share_id = ?')
      .bind(shareId)
      .first<{ editor_token: string }>();
    if (!share || share.editor_token !== editorToken) {
      return jsonResponse(request, { error: '无权查看授权列表（editorToken 无效）' }, 403);
    }

    const rows = await env.DB.prepare(
      `SELECT id, share_id, visitor_open_id, visitor_nickname, visitor_avatar, status, can_edit, requested_at, decided_at
       FROM share_access_requests WHERE share_id = ? ORDER BY requested_at DESC`,
    )
      .bind(shareId)
      .all();

    return jsonResponse(request, {
      requests: (rows.results || []).map((r: Record<string, unknown>) => ({
        id: r.id,
        shareId: r.share_id,
        visitorOpenId: r.visitor_open_id,
        visitorNickname: r.visitor_nickname,
        visitorAvatar: r.visitor_avatar || '',
        status: r.status,
        canEdit: Boolean(r.can_edit),
        requestedAt: r.requested_at,
        decidedAt: r.decided_at || '',
      })),
    });
  }

  // 客户端审批访客授权
  const accessDecideMatch = path.match(/^\/api\/shares\/([^/]+)\/access-decide$/);
  if (request.method === 'POST' && accessDecideMatch) {
    const shareId = decodeURIComponent(accessDecideMatch[1]);
    const body = (await request.json().catch(() => ({}))) as {
      editorToken?: string;
      visitorOpenId?: string;
      status?: 'approved' | 'rejected';
      canEdit?: boolean;
    };
    const share = await env.DB.prepare('SELECT editor_token FROM shares WHERE share_id = ?')
      .bind(shareId)
      .first<{ editor_token: string }>();
    if (!share || share.editor_token !== body.editorToken) {
      return jsonResponse(request, { error: '无权审批授权（editorToken 无效）' }, 403);
    }
    if (!body.visitorOpenId || (body.status !== 'approved' && body.status !== 'rejected')) {
      return jsonResponse(request, { error: '缺少 visitorOpenId 或无效的 status' }, 400);
    }

    const now = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE share_access_requests
       SET status = ?, can_edit = ?, decided_at = ?
       WHERE share_id = ? AND visitor_open_id = ?`,
    )
      .bind(body.status, body.canEdit === false ? 0 : 1, now, shareId, body.visitorOpenId)
      .run();

    return jsonResponse(request, { ok: true, status: body.status, decidedAt: now });
  }

  // 网页端读取或修改文稿（强制校验微信登录 + 客户端授权）
  const docMatch = path.match(/^\/api\/shares\/([^/]+)\/document$/);
  if (docMatch) {
    const shareId = decodeURIComponent(docMatch[1]);
    const share = await env.DB.prepare('SELECT * FROM shares WHERE share_id = ?')
      .bind(shareId)
      .first<Record<string, unknown>>();
    if (!share) {
      return jsonResponse(request, { error: '分享文稿不存在或已失效' }, 404);
    }

    const requireWechatAuth = Number(share.require_wechat_auth) !== 0;
    const user = await getSessionUser(request, env);
    let canEdit = !requireWechatAuth;

    if (requireWechatAuth) {
      if (!user) {
        return jsonResponse(
          request,
          {
            code: 'WECHAT_LOGIN_REQUIRED',
            title: share.title,
            ownerNickname: share.owner_nickname || '',
            error: '请先使用微信登录后申请访问该文稿',
          },
          401,
        );
      }

      const isOwner = Boolean(share.owner_open_id && share.owner_open_id === user.openId);
      canEdit = isOwner;

      if (!isOwner) {
      const reqRow = await env.DB.prepare(
        'SELECT status, can_edit FROM share_access_requests WHERE share_id = ? AND visitor_open_id = ?',
      )
        .bind(shareId, user.openId)
        .first<{ status: string; can_edit: number }>();

      if (!reqRow) {
        const now = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO share_access_requests (
            id, share_id, visitor_open_id, visitor_nickname, visitor_avatar, status, can_edit, requested_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?)`,
        )
          .bind(randomId('req'), shareId, user.openId, user.nickname, user.avatarUrl || '', now)
          .run();

        return jsonResponse(
          request,
          {
            code: 'ACCESS_PENDING',
            status: 'pending',
            title: share.title,
            ownerNickname: share.owner_nickname || '',
            user,
            error: '已向客户端提交访问申请，等待作者在客户端授权通过',
          },
          403,
        );
      }

      if (reqRow.status !== 'approved') {
        return jsonResponse(
          request,
          {
            code: reqRow.status === 'rejected' ? 'ACCESS_REJECTED' : 'ACCESS_PENDING',
            status: reqRow.status,
            title: share.title,
            ownerNickname: share.owner_nickname || '',
            user,
            error:
              reqRow.status === 'rejected'
                ? '客户端作者已拒绝您的访问请求'
                : '等待客户端作者批准您的微信访问授权',
          },
          403,
        );
      }

      canEdit = Boolean(reqRow.can_edit);
      }
    }

    if (request.method === 'GET') {
      const commentsRows = await env.DB.prepare(
        'SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC',
      )
        .bind(shareId)
        .all();

      return jsonResponse(request, {
        shareId,
        title: share.title,
        subtitle: share.subtitle || '',
        ownerNickname: share.owner_nickname || '',
        speakers: JSON.parse(String(share.speakers_json || '[]')),
        sections: JSON.parse(String(share.sections_json || '[]')),
        totalDurationSec: share.total_duration_sec || 0,
        wordCount: share.word_count || 0,
        updatedAt: share.updated_at,
        requireWechatAuth,
        canEdit,
        user,
        comments: (commentsRows.results || []).map((c: Record<string, unknown>) => ({
          id: c.id,
          shareId: c.share_id,
          authorName: c.author_name,
          authorAvatar: c.author_avatar || '',
          authorColor: c.author_color || '#10b981',
          noteType: c.note_type || 'comment',
          targetParagraphId: c.target_paragraph_id,
          targetQuote: c.target_quote || '',
          startSec: c.start_sec || 0,
          endSec: c.end_sec || 0,
          content: c.content,
          source: c.source || 'web',
          resolved: Boolean(c.resolved),
          createdAt: c.created_at,
          updatedAt: c.updated_at,
        })),
      });
    }

    if (request.method === 'PUT') {
      if (!canEdit) {
        return jsonResponse(request, { error: '您当前仅拥有只读权限，无法修改文稿' }, 403);
      }
      const body = (await request.json().catch(() => ({}))) as {
        sections?: unknown[];
        wordCount?: number;
      };
      if (!Array.isArray(body.sections)) {
        return jsonResponse(request, { error: '缺少有效的 sections 数据' }, 400);
      }
      const now = new Date().toISOString();
      await env.DB.prepare(
        'UPDATE shares SET sections_json = ?, word_count = ?, updated_at = ? WHERE share_id = ?',
      )
        .bind(JSON.stringify(body.sections), Number(body.wordCount || share.word_count || 0), now, shareId)
        .run();

      return jsonResponse(request, { ok: true, updatedAt: now, editedBy: user?.nickname || '网页协作者' });
    }
  }

  // 网页端提交批注
  const commentsPostMatch = path.match(/^\/api\/shares\/([^/]+)\/comments$/);
  if (request.method === 'POST' && commentsPostMatch) {
    const shareId = decodeURIComponent(commentsPostMatch[1]);
    const user = await getSessionUser(request, env);
    if (!user) {
      return jsonResponse(request, { error: '请先微信登录后再添加批注' }, 401);
    }

    const share = await env.DB.prepare('SELECT owner_open_id FROM shares WHERE share_id = ?')
      .bind(shareId)
      .first<{ owner_open_id: string }>();
    if (!share) {
      return jsonResponse(request, { error: '文稿不存在' }, 404);
    }

    const isOwner = Boolean(share.owner_open_id && share.owner_open_id === user.openId);
    if (!isOwner) {
      const reqRow = await env.DB.prepare(
        'SELECT status FROM share_access_requests WHERE share_id = ? AND visitor_open_id = ?',
      )
        .bind(shareId, user.openId)
        .first<{ status: string }>();
      if (!reqRow || reqRow.status !== 'approved') {
        return jsonResponse(request, { error: '尚未获得客户端授权，无法提交批注' }, 403);
      }
    }

    const body = (await request.json().catch(() => ({}))) as {
      targetParagraphId?: string;
      targetQuote?: string;
      content?: string;
      noteType?: string;
    };
    const now = new Date().toISOString();
    const id = randomId('cmt');
    await env.DB.prepare(
      `INSERT INTO share_comments (
        id, share_id, author_name, author_avatar, author_color, note_type,
        target_paragraph_id, target_quote, content, source, resolved, created_at, updated_at
      ) VALUES (?, ?, ?, ?, '#10b981', ?, ?, ?, ?, 'web', 0, ?, ?)`,
    )
      .bind(
        id,
        shareId,
        user.nickname,
        user.avatarUrl || '',
        body.noteType || 'comment',
        body.targetParagraphId || '',
        body.targetQuote || '',
        body.content || '',
        now,
        now,
      )
      .run();

    return jsonResponse(request, { ok: true, id, createdAt: now });
  }

  // 客户端同步最新文稿和批注
  const syncMatch = path.match(/^\/api\/shares\/([^/]+)\/sync$/);
  if (request.method === 'GET' && syncMatch) {
    const shareId = decodeURIComponent(syncMatch[1]);
    const editorToken = url.searchParams.get('editorToken') || '';
    const share = await env.DB.prepare('SELECT editor_token, sections_json, updated_at FROM shares WHERE share_id = ?')
      .bind(shareId)
      .first<{ editor_token: string; sections_json: string; updated_at: string }>();
    if (!share || share.editor_token !== editorToken) {
      return jsonResponse(request, { error: '无权同步（editorToken 无效）' }, 403);
    }

    const commentsRows = await env.DB.prepare(
      'SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC',
    )
      .bind(shareId)
      .all();

    return jsonResponse(request, {
      shareId,
      updatedAt: share.updated_at,
      sections: JSON.parse(share.sections_json || '[]'),
      comments: (commentsRows.results || []).map((c: Record<string, unknown>) => ({
        id: c.id,
        shareId: c.share_id,
        authorName: c.author_name,
        authorAvatar: c.author_avatar || '',
        authorColor: c.author_color || '#10b981',
        noteType: c.note_type || 'comment',
        targetParagraphId: c.target_paragraph_id,
        targetQuote: c.target_quote || '',
        startSec: c.start_sec || 0,
        endSec: c.end_sec || 0,
        content: c.content,
        source: c.source || 'web',
        resolved: Boolean(c.resolved),
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      })),
    });
  }

  // 更新批注解决状态
  const commentPatchMatch = path.match(/^\/api\/shares\/([^/]+)\/comments\/([^/]+)$/);
  if (request.method === 'PATCH' && commentPatchMatch) {
    const shareId = decodeURIComponent(commentPatchMatch[1]);
    const commentId = decodeURIComponent(commentPatchMatch[2]);
    const body = (await request.json().catch(() => ({}))) as { resolved?: boolean };
    await env.DB.prepare('UPDATE share_comments SET resolved = ?, updated_at = ? WHERE id = ? AND share_id = ?')
      .bind(body.resolved ? 1 : 0, new Date().toISOString(), commentId, shareId)
      .run();
    return jsonResponse(request, { ok: true });
  }

  // AI 遥测上报
  if (request.method === 'POST' && path === '/api/telemetry/ai') {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    await env.DB.prepare(
      `INSERT INTO ai_telemetry (
        id, client_id, project_name, feature, provider, model, input_tokens, output_tokens,
        audio_duration_sec, latency_ms, status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        randomId('tel'),
        String(body.clientId || ''),
        String(body.projectName || ''),
        String(body.feature || ''),
        String(body.provider || ''),
        String(body.model || ''),
        Number(body.inputTokens || 0),
        Number(body.outputTokens || 0),
        Number(body.audioDurationSec || 0),
        Number(body.latencyMs || 0),
        String(body.status || 'success'),
        String(body.errorMessage || ''),
        new Date().toISOString(),
      )
      .run();
    return jsonResponse(request, { ok: true });
  }

  return env.ASSETS.fetch(request);
};
