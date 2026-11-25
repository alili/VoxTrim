import { ensureAuthTables, mapUserRow, signToken } from '../../api/_lib/auth';

interface Env {
  DB?: D1Database;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_REDIRECT_URI?: string;
  ADMIN_JWT_SECRET?: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateState(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `gh_${Date.now().toString(36)}_${hex}`;
}

function generateUserId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `usr-${hex}`;
}

function renderStatusPage(params: {
  ok: boolean;
  title: string;
  message: string;
  detailHtml?: string;
  userLabel?: string;
}): string {
  const badgeBg = params.ok ? '#10b981' : '#ef4444';
  const icon = params.ok ? '✓' : '!';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title)} — 声裁 VoxTrim</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; box-sizing: border-box; }
    .card { max-width: 460px; width: 100%; background: #1e293b; border: 1px solid #334155; border-radius: 20px; padding: 34px 28px; text-align: center; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35); }
    .brand { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #94a3b8; margin-bottom: 18px; font-weight: 600; }
    .badge { width: 54px; height: 54px; border-radius: 999px; background: ${badgeBg}; color: #fff; font-size: 24px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 16px; }
    h1 { font-size: 20px; margin: 0 0 10px; color: #f8fafc; }
    p { font-size: 14px; color: #cbd5e1; line-height: 1.65; margin: 0; }
    .user { margin-top: 16px; display: inline-block; padding: 8px 14px; border-radius: 999px; background: #0f172a; border: 1px solid #334155; font-size: 13px; font-weight: 600; color: #e2e8f0; }
    .detail { margin-top: 18px; text-align: left; background: #0f172a; border: 1px solid #334155; border-radius: 12px; padding: 14px 16px; font-size: 12.5px; color: #cbd5e1; line-height: 1.7; }
    .detail code { background: #1e293b; padding: 2px 6px; border-radius: 5px; color: #38bdf8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">声裁 VoxTrim</div>
    <div class="badge">${icon}</div>
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.message)}</p>
    ${params.userLabel ? `<div class="user">已登录账号：${escapeHtml(params.userLabel)}</div>` : ''}
    ${params.detailHtml ? `<div class="detail">${params.detailHtml}</div>` : ''}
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

  if (path === '/auth/github/start' && request.method === 'GET') {
    const clientId = (env.GITHUB_CLIENT_ID || '').trim();
    const clientSecret = (env.GITHUB_CLIENT_SECRET || '').trim();
    const callbackUrl = (env.GITHUB_REDIRECT_URI || `${url.origin}/auth/github/callback`).trim();

    if (!clientId || !clientSecret) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: '尚未配置 GitHub OAuth',
          message: '当前云端服务尚未配置 GitHub OAuth 环境变量，无法发起 GitHub 快捷登录。',
          detailHtml: `请前往 Cloudflare Pages 控制台 → <strong>Settings → Environment variables</strong> 添加以下变量：<br/>
            1. <code>GITHUB_CLIENT_ID</code><br/>
            2. <code>GITHUB_CLIENT_SECRET</code><br/>
            并在 GitHub OAuth App 中将 Authorization callback URL 设置为：<br/>
            <code>${escapeHtml(callbackUrl)}</code>`,
        }),
        503
      );
    }

    if (!env.DB) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: '数据库未绑定',
          message: 'Cloudflare D1 数据库未绑定，请先在 wrangler.toml 或 Pages 设置中绑定 D1。',
        }),
        503
      );
    }

    const db = env.DB;
    await ensureAuthTables(db);

    const state = (url.searchParams.get('state') || '').trim() || generateState();
    const nowMs = Date.now();
    const expiresAt = nowMs + 5 * 60 * 1000;
    const nowIso = new Date(nowMs).toISOString();

    const existingSession = await db
      .prepare('SELECT state, mode, bind_user_id, expires_at FROM auth_sessions WHERE state = ?')
      .bind(state)
      .first<{ state: string; mode?: string; bind_user_id?: string; expires_at: number }>();

    if (
      existingSession &&
      existingSession.mode === 'bind' &&
      existingSession.bind_user_id &&
      nowMs <= Number(existingSession.expires_at)
    ) {
      await db
        .prepare(`UPDATE auth_sessions SET status = 'pending', updated_at = ? WHERE state = ?`)
        .bind(nowIso, state)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO auth_sessions
           (state, status, mode, bind_user_id, token, user_json, error_message, expires_at, created_at, updated_at)
           VALUES (?, 'pending', 'login', '', '', '', '', ?, ?, ?)
           ON CONFLICT(state) DO UPDATE SET
             status = 'pending',
             mode = 'login',
             bind_user_id = '',
             token = '',
             user_json = '',
             error_message = '',
             expires_at = excluded.expires_at,
             updated_at = excluded.updated_at`
        )
        .bind(state, expiresAt, nowIso, nowIso)
        .run();
    }

    await db
      .prepare('DELETE FROM auth_sessions WHERE expires_at < ?')
      .bind(nowMs - 3600 * 1000)
      .run()
      .catch(() => {});

    const authorizeParams = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      scope: 'read:user user:email',
      state,
    });
    return Response.redirect(
      `https://github.com/login/oauth/authorize?${authorizeParams.toString()}`,
      302
    );
  }

  if (path === '/auth/github/callback' && request.method === 'GET') {
    if (!env.DB) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: '数据库未绑定',
          message: 'Cloudflare D1 数据库未绑定，无法完成登录。',
        }),
        503
      );
    }

    const db = env.DB;
    await ensureAuthTables(db);

    const code = (url.searchParams.get('code') || '').trim();
    const state = (url.searchParams.get('state') || '').trim();
    const ghError = (url.searchParams.get('error') || '').trim();
    const ghErrorDesc = (url.searchParams.get('error_description') || '').trim();

    if (!state) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: 'GitHub 授权参数缺失',
          message: '缺少 state 参数，请回到声裁桌面端重新发起 GitHub 登录。',
        }),
        400
      );
    }

    const sessionRow = await db
      .prepare('SELECT state, status, mode, bind_user_id, expires_at FROM auth_sessions WHERE state = ?')
      .bind(state)
      .first<{
        state: string;
        status: string;
        mode?: string;
        bind_user_id?: string;
        expires_at: number;
      }>();

    if (!sessionRow) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: '登录会话不存在或已失效',
          message: '请回到声裁桌面端重新发起 GitHub 快捷登录。',
        }),
        404
      );
    }

    if (Date.now() > Number(sessionRow.expires_at)) {
      await db
        .prepare(`UPDATE auth_sessions SET status = 'expired', error_message = ?, updated_at = ? WHERE state = ?`)
        .bind('GitHub 登录会话已过期', new Date().toISOString(), state)
        .run();
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: '登录已超时',
          message: '本次 GitHub 登录已过期，请返回声裁桌面端重新点击登录。',
        }),
        410
      );
    }

    if (ghError || !code) {
      const msg = ghErrorDesc || ghError || '用户取消了 GitHub 授权';
      await db
        .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
        .bind(msg, new Date().toISOString(), state)
        .run();
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: 'GitHub 授权未完成',
          message: msg,
        }),
        400
      );
    }

    const clientId = (env.GITHUB_CLIENT_ID || '').trim();
    const clientSecret = (env.GITHUB_CLIENT_SECRET || '').trim();
    const callbackUrl = (env.GITHUB_REDIRECT_URI || `${url.origin}/auth/github/callback`).trim();

    if (!clientId || !clientSecret) {
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: 'GitHub OAuth 未配置',
          message: '服务端缺少 GITHUB_CLIENT_ID 或 GITHUB_CLIENT_SECRET 环境变量。',
        }),
        503
      );
    }

    try {
      const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: callbackUrl,
        }),
      });
      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenResp.ok || tokenData.error || !tokenData.access_token) {
        const errMsg =
          tokenData.error_description ||
          tokenData.error ||
          `换取 GitHub access_token 失败 (${tokenResp.status})`;
        await db
          .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind(errMsg, new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderStatusPage({
            ok: false,
            title: 'GitHub 登录失败',
            message: errMsg,
          }),
          502
        );
      }

      const ghHeaders = {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VoxTrim-Cloud',
      };

      const userResp = await fetch('https://api.github.com/user', { headers: ghHeaders });
      const ghUser = (await userResp.json()) as {
        id?: number;
        login?: string;
        name?: string;
        email?: string | null;
        avatar_url?: string;
        message?: string;
      };

      if (!userResp.ok || !ghUser.id || !ghUser.login) {
        const errMsg = ghUser.message || `获取 GitHub 用户信息失败 (${userResp.status})`;
        await db
          .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
          .bind(errMsg, new Date().toISOString(), state)
          .run();
        return htmlResponse(
          renderStatusPage({
            ok: false,
            title: '获取 GitHub 资料失败',
            message: errMsg,
          }),
          502
        );
      }

      let resolvedEmail = ghUser.email ? ghUser.email.trim().toLowerCase() : '';
      if (!resolvedEmail) {
        try {
          const emailResp = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
          if (emailResp.ok) {
            const emails = (await emailResp.json()) as Array<{
              email: string;
              primary: boolean;
              verified: boolean;
            }>;
            const primary =
              emails.find((e) => e.primary && e.verified) ||
              emails.find((e) => e.verified) ||
              emails[0];
            if (primary?.email) {
              resolvedEmail = primary.email.trim().toLowerCase();
            }
          }
        } catch {
          // ignore email fetch failure
        }
      }

      const githubId = String(ghUser.id);
      const githubLogin = ghUser.login;
      const nickname = (ghUser.name || ghUser.login || 'GitHub 用户').trim();
      const avatarUrl = ghUser.avatar_url || '';
      const nowIso = new Date().toISOString();

      let userId: string;
      const isBindMode = sessionRow.mode === 'bind' && Boolean((sessionRow.bind_user_id || '').trim());

      if (isBindMode) {
        const targetUserId = String(sessionRow.bind_user_id).trim();
        const targetUser = await db
          .prepare('SELECT * FROM users WHERE id = ?')
          .bind(targetUserId)
          .first<Record<string, unknown>>();
        if (!targetUser) {
          const errMsg = '目标声裁账号不存在或已注销，无法绑定 GitHub';
          await db
            .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
            .bind(errMsg, nowIso, state)
            .run();
          return htmlResponse(
            renderStatusPage({
              ok: false,
              title: '绑定 GitHub 失败',
              message: errMsg,
            }),
            404
          );
        }

        const conflict = await db
          .prepare('SELECT id FROM users WHERE github_id = ? AND id != ?')
          .bind(githubId, targetUserId)
          .first<{ id: string }>();
        if (conflict) {
          const errMsg = `GitHub 账号 @${githubLogin} 已绑定到其他声裁账号`;
          await db
            .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
            .bind(errMsg, nowIso, state)
            .run();
          return htmlResponse(
            renderStatusPage({
              ok: false,
              title: 'GitHub 已被占用',
              message: errMsg,
            }),
            409
          );
        }

        userId = targetUserId;
        const currentAvatar = String(targetUser.avatar_url || '').trim();
        await db
          .prepare(
            `UPDATE users
             SET github_id = ?, github_login = ?,
                 avatar_url = ?,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(githubId, githubLogin, currentAvatar || avatarUrl, nowIso, userId)
          .run();
      } else {
        let existingRow = await db
          .prepare('SELECT * FROM users WHERE github_id = ?')
          .bind(githubId)
          .first<Record<string, unknown>>();

        if (!existingRow && resolvedEmail) {
          existingRow = await db
            .prepare('SELECT * FROM users WHERE email = ?')
            .bind(resolvedEmail)
            .first<Record<string, unknown>>();
        }

        if (existingRow) {
          userId = String(existingRow.id);
          const existingNickname = String(existingRow.nickname || '').trim();
          const existingAvatar = String(existingRow.avatar_url || '').trim();
          await db
            .prepare(
              `UPDATE users
               SET github_id = ?, github_login = ?,
                   email = COALESCE(email, ?),
                   email_verified = CASE WHEN email_verified = 1 OR ? != '' THEN 1 ELSE 0 END,
                   nickname = ?, avatar_url = ?,
                   updated_at = ?, last_login_at = ?
               WHERE id = ?`
            )
            .bind(
              githubId,
              githubLogin,
              resolvedEmail || null,
              resolvedEmail,
              existingNickname || nickname,
              existingAvatar || avatarUrl,
              nowIso,
              nowIso,
              userId
            )
            .run();
        } else {
          userId = generateUserId();
          await db
            .prepare(
              `INSERT INTO users
               (id, email, email_verified, password_hash, github_id, github_login, nickname, avatar_url, auth_provider, created_at, updated_at, last_login_at)
               VALUES (?, ?, ?, '', ?, ?, ?, ?, 'github', ?, ?, ?)`
            )
            .bind(
              userId,
              resolvedEmail || null,
              resolvedEmail ? 1 : 0,
              githubId,
              githubLogin,
              nickname,
              avatarUrl,
              nowIso,
              nowIso,
              nowIso
            )
            .run();
        }
      }

      const savedRow = await db
        .prepare('SELECT * FROM users WHERE id = ?')
        .bind(userId)
        .first<Record<string, unknown>>();

      const userProfile = savedRow
        ? mapUserRow(savedRow)
        : {
            id: userId,
            email: resolvedEmail || undefined,
            emailVerified: Boolean(resolvedEmail),
            hasPassword: false,
            githubLogin,
            nickname,
            avatarUrl,
            authProvider: 'github' as const,
            createdAt: nowIso,
            lastLoginAt: nowIso,
          };

      const secret = env.ADMIN_JWT_SECRET || 'tapwave-dev-secret-change-me';
      const ttlSec = 86400 * 7;
      const sessionToken = await signToken(userProfile.id, 'user', secret, ttlSec);

      await db
        .prepare(
          `UPDATE auth_sessions
           SET status = 'success', token = ?, user_json = ?, error_message = '', updated_at = ?
           WHERE state = ?`
        )
        .bind(sessionToken, JSON.stringify(userProfile), nowIso, state)
        .run();

      return htmlResponse(
        renderStatusPage({
          ok: true,
          title: isBindMode ? 'GitHub 账号绑定成功' : 'GitHub 登录成功',
          message: isBindMode
            ? `已成功将 GitHub 账号 @${githubLogin} 绑定到您的声裁账号，请返回桌面端继续使用。`
            : '授权已完成，请返回声裁 VoxTrim 桌面端继续使用，可安全关闭此页面。',
          userLabel: `${userProfile.nickname} (@${githubLogin})`,
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db
        .prepare(`UPDATE auth_sessions SET status = 'error', error_message = ?, updated_at = ? WHERE state = ?`)
        .bind(msg, new Date().toISOString(), state)
        .run()
        .catch(() => {});
      return htmlResponse(
        renderStatusPage({
          ok: false,
          title: 'GitHub 登录服务异常',
          message: msg,
        }),
        500
      );
    }
  }

  return htmlResponse(
    renderStatusPage({
      ok: false,
      title: '未找到 GitHub 登录路由',
      message: '请检查访问路径是否正确。',
    }),
    404
  );
};
