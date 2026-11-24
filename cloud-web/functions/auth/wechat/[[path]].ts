import { signToken } from '../../api/_lib/auth';

interface Env {
  DB?: D1Database;
  WECHAT_APP_ID?: string;
  WECHAT_APP_SECRET?: string;
  WECHAT_REDIRECT_URI?: string;
  ADMIN_JWT_SECRET?: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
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

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
    },
  });
}

function generateState(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `tw_${Date.now().toString(36)}_${hex}`;
}

function renderCallbackPage(params: {
  ok: boolean;
  title: string;
  message: string;
  nickname?: string;
}): string {
  const badgeColor = params.ok ? '#10b981' : '#ef4444';
  const icon = params.ok ? '✓' : '!';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${params.title} — 点波 TapWave</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { max-width: 420px; width: 90%; background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 32px 24px; text-align: center; box-shadow: 0 10px 30px rgba(15,23,42,0.06); }
    .badge { width: 52px; height: 52px; border-radius: 999px; background: ${badgeColor}; color: #fff; font-size: 24px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 16px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #64748b; line-height: 1.6; margin: 0; }
    .user { margin-top: 14px; font-size: 13px; font-weight: 600; color: #334155; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${icon}</div>
    <h1>${params.title}</h1>
    <p>${params.message}</p>
    ${params.nickname ? `<div class="user">当前登录微信：${params.nickname}</div>` : ''}
  </div>
</body>
</html>`;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');

  if (!env.DB) {
    return jsonResponse(
      { error: 'Cloudflare D1 数据库未绑定，无法使用微信登录会话存储' },
      503
    );
  }
  const db = env.DB;

  try {
    // 1. 获取微信扫码登录二维码链接
    if (path === '/auth/wechat/qrcode' && request.method === 'GET') {
      const appId = (env.WECHAT_APP_ID || '').trim();
      const appSecret = (env.WECHAT_APP_SECRET || '').trim();
      if (!appId || !appSecret) {
        return jsonResponse(
          {
            error:
              '尚未配置微信开放平台环境变量 WECHAT_APP_ID 与 WECHAT_APP_SECRET，请在 Cloudflare Pages Settings 中配置。',
          },
          503
        );
      }

      const state = generateState();
      const expiresInSec = 180;
      const nowMs = Date.now();
      const expiresAt = nowMs + expiresInSec * 1000;
      const nowIso = new Date(nowMs).toISOString();

      await db
        .prepare(
          `INSERT INTO wechat_auth_sessions
           (state, status, token, user_json, error_message, expires_at, created_at, updated_at)
           VALUES (?, 'pending', '', '', '', ?, ?, ?)`
        )
        .bind(state, expiresAt, nowIso, nowIso)
        .run();

      // 顺带清理已过期超过 1 小时的旧会话
      await db
        .prepare('DELETE FROM wechat_auth_sessions WHERE expires_at < ?')
        .bind(nowMs - 3600 * 1000)
        .run()
        .catch(() => {});

      const redirectUri = (env.WECHAT_REDIRECT_URI || `${url.origin}/auth/wechat/callback`).trim();
      const params = new URLSearchParams({
        appid: appId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'snsapi_login',
        state,
      });
      const qrUrl = `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}#wechat_redirect`;

      return jsonResponse({
        state,
        qrUrl,
        expiresInSec,
      });
    }

    // 2. 微信开放平台 OAuth 回调
    if (path === '/auth/wechat/callback' && request.method === 'GET') {
      const code = (url.searchParams.get('code') || '').trim();
      const state = (url.searchParams.get('state') || '').trim();

      if (!state) {
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '微信授权参数缺失',
            message: '缺少 state 参数，请回到点波 TapWave 重新发起微信扫码登录。',
          }),
          400
        );
      }

      const sessionRow = await db
        .prepare('SELECT state, status, expires_at FROM wechat_auth_sessions WHERE state = ?')
        .bind(state)
        .first<{ state: string; status: string; expires_at: number }>();

      if (!sessionRow) {
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '登录会话不存在或已失效',
            message: '请回到点波 TapWave 桌面端刷新二维码后重试。',
          }),
          404
        );
      }

      if (Date.now() > Number(sessionRow.expires_at)) {
        await db
          .prepare(`UPDATE wechat_auth_sessions SET status = 'expired', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind('二维码已过期', new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '二维码已过期',
            message: '本次微信登录二维码已超时，请返回点波 TapWave 刷新二维码。',
          }),
          410
        );
      }

      if (!code) {
        await db
          .prepare(`UPDATE wechat_auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind('用户取消微信授权', new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '已取消微信授权',
            message: '你已取消本次授权，可关闭此页面。',
          }),
          400
        );
      }

      const appId = (env.WECHAT_APP_ID || '').trim();
      const appSecret = (env.WECHAT_APP_SECRET || '').trim();
      const tokenUrl = new URL('https://api.weixin.qq.com/sns/oauth2/access_token');
      tokenUrl.searchParams.set('appid', appId);
      tokenUrl.searchParams.set('secret', appSecret);
      tokenUrl.searchParams.set('code', code);
      tokenUrl.searchParams.set('grant_type', 'authorization_code');

      const tokenResp = await fetch(tokenUrl.toString());
      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        openid?: string;
        unionid?: string;
        errcode?: number;
        errmsg?: string;
      };

      if (!tokenResp.ok || tokenData.errcode || !tokenData.access_token || !tokenData.openid) {
        const errMsg = tokenData.errmsg || `换取微信 access_token 失败 (${tokenData.errcode || tokenResp.status})`;
        await db
          .prepare(`UPDATE wechat_auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind(errMsg, new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '微信登录失败',
            message: errMsg,
          }),
          502
        );
      }

      const userInfoUrl = new URL('https://api.weixin.qq.com/sns/userinfo');
      userInfoUrl.searchParams.set('access_token', tokenData.access_token);
      userInfoUrl.searchParams.set('openid', tokenData.openid);
      userInfoUrl.searchParams.set('lang', 'zh_CN');

      const userResp = await fetch(userInfoUrl.toString());
      const userData = (await userResp.json()) as {
        openid?: string;
        unionid?: string;
        nickname?: string;
        headimgurl?: string;
        sex?: number;
        province?: string;
        city?: string;
        country?: string;
        errcode?: number;
        errmsg?: string;
      };

      if (!userResp.ok || userData.errcode) {
        const errMsg = userData.errmsg || `获取微信用户信息失败 (${userData.errcode || userResp.status})`;
        await db
          .prepare(`UPDATE wechat_auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind(errMsg, new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderCallbackPage({
            ok: false,
            title: '获取微信资料失败',
            message: errMsg,
          }),
          502
        );
      }

      const userProfile = {
        openId: userData.openid || tokenData.openid,
        unionId: userData.unionid || tokenData.unionid || undefined,
        nickname: userData.nickname || '微信用户',
        avatarUrl: userData.headimgurl || '',
        sex: typeof userData.sex === 'number' ? userData.sex : undefined,
        province: userData.province || undefined,
        city: userData.city || undefined,
        country: userData.country || undefined,
      };

      const nowIso = new Date().toISOString();
      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const ttlSec = 86400 * 7;
      const sessionToken = await signToken(userProfile.openId, 'user', secret, ttlSec);

      await db
        .prepare(
          `INSERT INTO wechat_users
           (open_id, union_id, nickname, avatar_url, sex, province, city, country, last_login_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(open_id) DO UPDATE SET
             union_id = excluded.union_id,
             nickname = excluded.nickname,
             avatar_url = excluded.avatar_url,
             sex = excluded.sex,
             province = excluded.province,
             city = excluded.city,
             country = excluded.country,
             last_login_at = excluded.last_login_at`
        )
        .bind(
          userProfile.openId,
          userProfile.unionId || '',
          userProfile.nickname,
          userProfile.avatarUrl,
          userProfile.sex ?? 0,
          userProfile.province || '',
          userProfile.city || '',
          userProfile.country || '',
          nowIso,
          nowIso
        )
        .run();

      await db
        .prepare(
          `UPDATE wechat_auth_sessions
           SET status = 'success', token = ?, user_json = ?, error_message = '', updated_at = ?
           WHERE state = ?`
        )
        .bind(sessionToken, JSON.stringify(userProfile), nowIso, state)
        .run();

      return htmlResponse(
        renderCallbackPage({
          ok: true,
          title: '微信登录成功',
          message: '授权已完成，请返回点波 TapWave 桌面端继续使用，可安全关闭此页面。',
          nickname: userProfile.nickname,
        })
      );
    }

    // 3. 桌面端轮询扫码状态
    if (path === '/auth/wechat/status' && request.method === 'GET') {
      const state = (url.searchParams.get('state') || '').trim();
      if (!state) {
        return jsonResponse({ status: 'error', error: '缺少 state 参数' }, 400);
      }

      const row = await db
        .prepare('SELECT * FROM wechat_auth_sessions WHERE state = ?')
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
        return jsonResponse({ status: 'expired', error: '登录会话不存在或已过期' });
      }

      if (row.status === 'pending' && Date.now() > Number(row.expires_at)) {
        await db
          .prepare(`UPDATE wechat_auth_sessions SET status = 'expired', updated_at = ? WHERE state = ?`)
          .bind(new Date().toISOString(), state)
          .run();
        return jsonResponse({ status: 'expired', error: '二维码已过期，请刷新重试' });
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
          error: row.error_message || '微信授权失败',
        });
      }

      return jsonResponse({ status: row.status || 'pending' });
    }

    return jsonResponse({ error: '未找到对应的微信登录接口' }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ status: 'error', error: `微信登录服务异常: ${message}` }, 500);
  }
};
