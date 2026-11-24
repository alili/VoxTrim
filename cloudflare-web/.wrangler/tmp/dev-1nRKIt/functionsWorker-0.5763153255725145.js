// .wrangler/tmp/bundle-LwkvUl/checked-fetch.js
var urls = /* @__PURE__ */ new Set();
function checkURL(request, init) {
  const url = request instanceof URL ? request : new URL(
    (typeof request === "string" ? new Request(request, init) : request).url
  );
  if (url.port && url.port !== "443" && url.protocol === "https:") {
    if (!urls.has(url.toString())) {
      urls.add(url.toString());
      console.warn(
        `WARNING: known issue with \`fetch()\` requests to custom HTTPS ports in published Workers:
 - ${url.toString()} - the custom port will be ignored when the Worker is published using the \`wrangler deploy\` command.
`
      );
    }
  }
}
globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(target, thisArg, argArray) {
    const [request, init] = argArray;
    checkURL(request, init);
    return Reflect.apply(target, thisArg, argArray);
  }
});

// .wrangler/tmp/pages-TIIJOf/functionsWorker-0.5763153255725145.mjs
var urls2 = /* @__PURE__ */ new Set();
function checkURL2(request, init) {
  const url = request instanceof URL ? request : new URL(
    (typeof request === "string" ? new Request(request, init) : request).url
  );
  if (url.port && url.port !== "443" && url.protocol === "https:") {
    if (!urls2.has(url.toString())) {
      urls2.add(url.toString());
      console.warn(
        `WARNING: known issue with \`fetch()\` requests to custom HTTPS ports in published Workers:
 - ${url.toString()} - the custom port will be ignored when the Worker is published using the \`wrangler deploy\` command.
`
      );
    }
  }
}
globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(target, thisArg, argArray) {
    const [request, init] = argArray;
    checkURL2(request, init);
    return Reflect.apply(target, thisArg, argArray);
  }
});
var SESSION_COOKIE_NAME = "tw_wx_session";
function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Credentials": "true"
  };
}
function jsonResponse(request, body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request),
      ...extraHeaders
    }
  });
}
function randomId(prefix) {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}
function toBase64Url(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(input) {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
async function getHmacKey(secret) {
  const enc = new TextEncoder().encode(secret || "tapwave-default-session-secret");
  return crypto.subtle.importKey("raw", enc, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify"
  ]);
}
async function signSessionToken(user, secret) {
  const payload = {
    user,
    exp: Date.now() + 7 * 24 * 3600 * 1e3
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await getHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toBase64Url(sig)}`;
}
async function verifySessionToken(token, secret) {
  const parts = token.split(".");
  if (parts.length !== 2)
    return null;
  const [payloadB64, sigB64] = parts;
  try {
    const key = await getHmacKey(secret);
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!ok)
      return null;
    const jsonStr = new TextDecoder().decode(fromBase64Url(payloadB64));
    const parsed = JSON.parse(jsonStr);
    if (!parsed.user?.openId || !parsed.exp || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed.user;
  } catch {
    return null;
  }
}
function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const map = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      map[k] = decodeURIComponent(v);
    }
  }
  return map;
}
async function getSessionUser(request, env) {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token)
    return null;
  return verifySessionToken(token, env.SESSION_SECRET || "tapwave-default-session-secret");
}
function buildSessionCookieHeader(token, request) {
  const isHttps = new URL(request.url).protocol === "https:";
  const secure = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure}`;
}
function clearSessionCookieHeader() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
var onRequest = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method === "GET" && /^\/s\/[^/]+$/.test(path)) {
    const shareUrl = new URL("/share.html", url.origin);
    return env.ASSETS.fetch(new Request(shareUrl.toString(), request));
  }
  if (request.method === "GET" && path === "/api/health") {
    return jsonResponse(request, {
      ok: true,
      d1Bound: Boolean(env.DB),
      wechatConfigured: Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET)
    });
  }
  if (request.method === "GET" && path === "/api/auth/wechat/config") {
    return jsonResponse(request, {
      wechatConfigured: Boolean(env.WECHAT_APP_ID && env.WECHAT_APP_SECRET),
      appId: env.WECHAT_APP_ID || ""
    });
  }
  if (request.method === "GET" && path === "/api/auth/wechat/me") {
    const user = await getSessionUser(request, env);
    return jsonResponse(request, { user });
  }
  if (request.method === "POST" && path === "/api/auth/wechat/logout") {
    return jsonResponse(
      request,
      { ok: true },
      200,
      { "Set-Cookie": clearSessionCookieHeader() }
    );
  }
  if (request.method === "GET" && path === "/api/auth/wechat/login") {
    if (!env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET) {
      return jsonResponse(request, { error: "\u670D\u52A1\u7AEF\u672A\u914D\u7F6E WECHAT_APP_ID / WECHAT_APP_SECRET" }, 400);
    }
    const redirectTarget = url.searchParams.get("redirect") || "/";
    const callbackUrl = `${url.origin}/api/auth/wechat/callback`;
    const state = toBase64Url(new TextEncoder().encode(JSON.stringify({ redirect: redirectTarget })));
    const wxUrl = new URL("https://open.weixin.qq.com/connect/qrconnect");
    wxUrl.searchParams.set("appid", env.WECHAT_APP_ID);
    wxUrl.searchParams.set("redirect_uri", callbackUrl);
    wxUrl.searchParams.set("response_type", "code");
    wxUrl.searchParams.set("scope", "snsapi_login");
    wxUrl.searchParams.set("state", state);
    return Response.redirect(`${wxUrl.toString()}#wechat_redirect`, 302);
  }
  if (request.method === "GET" && path === "/api/auth/wechat/callback") {
    const code = url.searchParams.get("code");
    const stateRaw = url.searchParams.get("state") || "";
    let redirectTarget = "/";
    try {
      const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(stateRaw)));
      if (parsed.redirect && parsed.redirect.startsWith("/")) {
        redirectTarget = parsed.redirect;
      }
    } catch {
    }
    if (!code || !env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET) {
      return Response.redirect(`${url.origin}${redirectTarget}?wx_error=missing_code`, 302);
    }
    const tokenResp = await fetch(
      `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(env.WECHAT_APP_ID)}&secret=${encodeURIComponent(env.WECHAT_APP_SECRET)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`
    );
    const tokenData = await tokenResp.json();
    if (!tokenData.access_token || !tokenData.openid) {
      return Response.redirect(`${url.origin}${redirectTarget}?wx_error=token_failed`, 302);
    }
    const userResp = await fetch(
      `https://api.weixin.qq.com/sns/userinfo?access_token=${encodeURIComponent(tokenData.access_token)}&openid=${encodeURIComponent(tokenData.openid)}&lang=zh_CN`
    );
    const userData = await userResp.json();
    const user = {
      openId: userData.openid || tokenData.openid,
      nickname: userData.nickname || "\u5FAE\u4FE1\u7528\u6237",
      avatarUrl: userData.headimgurl || ""
    };
    const token = await signSessionToken(user, env.SESSION_SECRET || "tapwave-default-session-secret");
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${url.origin}${redirectTarget}`,
        "Set-Cookie": buildSessionCookieHeader(token, request)
      }
    });
  }
  if (request.method === "POST" && path === "/api/auth/wechat/demo-login") {
    const body = await request.json().catch(() => ({}));
    const nickname = (body.nickname || "").trim() || "\u5FAE\u4FE1\u8BBF\u5BA2";
    const openId = (body.openId || "").trim() || randomId("oWxDemo");
    const user = {
      openId,
      nickname,
      avatarUrl: "",
      isDemo: true
    };
    const token = await signSessionToken(user, env.SESSION_SECRET || "tapwave-default-session-secret");
    return jsonResponse(
      request,
      { ok: true, user },
      200,
      { "Set-Cookie": buildSessionCookieHeader(token, request) }
    );
  }
  if (!env.DB) {
    if (path.startsWith("/api/")) {
      return jsonResponse(request, { error: "Cloudflare D1 \u6570\u636E\u5E93 (DB) \u5C1A\u672A\u7ED1\u5B9A" }, 500);
    }
    return env.ASSETS.fetch(request);
  }
  if (request.method === "POST" && path === "/api/shares") {
    const body = await request.json().catch(() => ({}));
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let shareId = (body.shareId || "").trim();
    let editorToken = (body.editorToken || "").trim();
    if (shareId) {
      const existing = await env.DB.prepare("SELECT editor_token FROM shares WHERE share_id = ?").bind(shareId).first();
      if (!existing || existing.editor_token !== editorToken) {
        shareId = "";
        editorToken = "";
      }
    }
    if (!shareId) {
      shareId = randomId("sh");
      editorToken = randomId("ed");
      await env.DB.prepare(
        `INSERT INTO shares (
          share_id, editor_token, owner_open_id, owner_nickname, title, subtitle, project_name,
          speakers_json, sections_json, total_duration_sec, word_count, require_wechat_auth, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        shareId,
        editorToken,
        body.ownerOpenId || "",
        body.ownerNickname || "",
        body.title || "\u672A\u547D\u540D\u64AD\u5BA2\u6587\u7A3F",
        body.subtitle || "",
        body.projectName || body.title || "\u672A\u547D\u540D\u64AD\u5BA2\u6587\u7A3F",
        JSON.stringify(body.speakers || []),
        JSON.stringify(body.sections || []),
        Number(body.totalDurationSec || 0),
        Number(body.wordCount || 0),
        body.requireWechatAuth === false ? 0 : 1,
        now,
        now
      ).run();
      if (Array.isArray(body.initialComments)) {
        for (const c of body.initialComments) {
          await env.DB.prepare(
            `INSERT OR IGNORE INTO share_comments (
              id, share_id, author_name, author_avatar, author_color, note_type,
              target_paragraph_id, target_quote, content, source, resolved, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'comment', ?, ?, ?, 'desktop', ?, ?, ?)`
          ).bind(
            c.id || randomId("cmt"),
            shareId,
            c.authorName || "\u526A\u8F91\u5E08",
            c.authorAvatar || "",
            c.authorColor || "#10b981",
            c.targetParagraphId || "",
            c.targetQuote || "",
            c.content || "",
            c.resolved ? 1 : 0,
            now,
            now
          ).run();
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
        WHERE share_id = ? AND editor_token = ?`
      ).bind(
        body.ownerOpenId || "",
        body.ownerNickname || "",
        body.title || "\u672A\u547D\u540D\u64AD\u5BA2\u6587\u7A3F",
        body.subtitle || "",
        body.projectName || body.title || "\u672A\u547D\u540D\u64AD\u5BA2\u6587\u7A3F",
        JSON.stringify(body.speakers || []),
        JSON.stringify(body.sections || []),
        Number(body.totalDurationSec || 0),
        Number(body.wordCount || 0),
        body.requireWechatAuth === false ? 0 : 1,
        now,
        shareId,
        editorToken
      ).run();
    }
    return jsonResponse(request, {
      shareId,
      editorToken,
      sharePath: `/s/${shareId}`,
      updatedAt: now
    });
  }
  const accessReqMatch = path.match(/^\/api\/shares\/([^/]+)\/access-requests$/);
  if (request.method === "GET" && accessReqMatch) {
    const shareId = decodeURIComponent(accessReqMatch[1]);
    const editorToken = url.searchParams.get("editorToken") || "";
    const share = await env.DB.prepare("SELECT editor_token FROM shares WHERE share_id = ?").bind(shareId).first();
    if (!share || share.editor_token !== editorToken) {
      return jsonResponse(request, { error: "\u65E0\u6743\u67E5\u770B\u6388\u6743\u5217\u8868\uFF08editorToken \u65E0\u6548\uFF09" }, 403);
    }
    const rows = await env.DB.prepare(
      `SELECT id, share_id, visitor_open_id, visitor_nickname, visitor_avatar, status, can_edit, requested_at, decided_at
       FROM share_access_requests WHERE share_id = ? ORDER BY requested_at DESC`
    ).bind(shareId).all();
    return jsonResponse(request, {
      requests: (rows.results || []).map((r) => ({
        id: r.id,
        shareId: r.share_id,
        visitorOpenId: r.visitor_open_id,
        visitorNickname: r.visitor_nickname,
        visitorAvatar: r.visitor_avatar || "",
        status: r.status,
        canEdit: Boolean(r.can_edit),
        requestedAt: r.requested_at,
        decidedAt: r.decided_at || ""
      }))
    });
  }
  const accessDecideMatch = path.match(/^\/api\/shares\/([^/]+)\/access-decide$/);
  if (request.method === "POST" && accessDecideMatch) {
    const shareId = decodeURIComponent(accessDecideMatch[1]);
    const body = await request.json().catch(() => ({}));
    const share = await env.DB.prepare("SELECT editor_token FROM shares WHERE share_id = ?").bind(shareId).first();
    if (!share || share.editor_token !== body.editorToken) {
      return jsonResponse(request, { error: "\u65E0\u6743\u5BA1\u6279\u6388\u6743\uFF08editorToken \u65E0\u6548\uFF09" }, 403);
    }
    if (!body.visitorOpenId || body.status !== "approved" && body.status !== "rejected") {
      return jsonResponse(request, { error: "\u7F3A\u5C11 visitorOpenId \u6216\u65E0\u6548\u7684 status" }, 400);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await env.DB.prepare(
      `UPDATE share_access_requests
       SET status = ?, can_edit = ?, decided_at = ?
       WHERE share_id = ? AND visitor_open_id = ?`
    ).bind(body.status, body.canEdit === false ? 0 : 1, now, shareId, body.visitorOpenId).run();
    return jsonResponse(request, { ok: true, status: body.status, decidedAt: now });
  }
  const docMatch = path.match(/^\/api\/shares\/([^/]+)\/document$/);
  if (docMatch) {
    const shareId = decodeURIComponent(docMatch[1]);
    const share = await env.DB.prepare("SELECT * FROM shares WHERE share_id = ?").bind(shareId).first();
    if (!share) {
      return jsonResponse(request, { error: "\u5206\u4EAB\u6587\u7A3F\u4E0D\u5B58\u5728\u6216\u5DF2\u5931\u6548" }, 404);
    }
    const requireWechatAuth = Number(share.require_wechat_auth) !== 0;
    const user = await getSessionUser(request, env);
    let canEdit = !requireWechatAuth;
    if (requireWechatAuth) {
      if (!user) {
        return jsonResponse(
          request,
          {
            code: "WECHAT_LOGIN_REQUIRED",
            title: share.title,
            ownerNickname: share.owner_nickname || "",
            error: "\u8BF7\u5148\u4F7F\u7528\u5FAE\u4FE1\u767B\u5F55\u540E\u7533\u8BF7\u8BBF\u95EE\u8BE5\u6587\u7A3F"
          },
          401
        );
      }
      const isOwner = Boolean(share.owner_open_id && share.owner_open_id === user.openId);
      canEdit = isOwner;
      if (!isOwner) {
        const reqRow = await env.DB.prepare(
          "SELECT status, can_edit FROM share_access_requests WHERE share_id = ? AND visitor_open_id = ?"
        ).bind(shareId, user.openId).first();
        if (!reqRow) {
          const now = (/* @__PURE__ */ new Date()).toISOString();
          await env.DB.prepare(
            `INSERT INTO share_access_requests (
            id, share_id, visitor_open_id, visitor_nickname, visitor_avatar, status, can_edit, requested_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?)`
          ).bind(randomId("req"), shareId, user.openId, user.nickname, user.avatarUrl || "", now).run();
          return jsonResponse(
            request,
            {
              code: "ACCESS_PENDING",
              status: "pending",
              title: share.title,
              ownerNickname: share.owner_nickname || "",
              user,
              error: "\u5DF2\u5411\u5BA2\u6237\u7AEF\u63D0\u4EA4\u8BBF\u95EE\u7533\u8BF7\uFF0C\u7B49\u5F85\u4F5C\u8005\u5728\u5BA2\u6237\u7AEF\u6388\u6743\u901A\u8FC7"
            },
            403
          );
        }
        if (reqRow.status !== "approved") {
          return jsonResponse(
            request,
            {
              code: reqRow.status === "rejected" ? "ACCESS_REJECTED" : "ACCESS_PENDING",
              status: reqRow.status,
              title: share.title,
              ownerNickname: share.owner_nickname || "",
              user,
              error: reqRow.status === "rejected" ? "\u5BA2\u6237\u7AEF\u4F5C\u8005\u5DF2\u62D2\u7EDD\u60A8\u7684\u8BBF\u95EE\u8BF7\u6C42" : "\u7B49\u5F85\u5BA2\u6237\u7AEF\u4F5C\u8005\u6279\u51C6\u60A8\u7684\u5FAE\u4FE1\u8BBF\u95EE\u6388\u6743"
            },
            403
          );
        }
        canEdit = Boolean(reqRow.can_edit);
      }
    }
    if (request.method === "GET") {
      const commentsRows = await env.DB.prepare(
        "SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC"
      ).bind(shareId).all();
      return jsonResponse(request, {
        shareId,
        title: share.title,
        subtitle: share.subtitle || "",
        ownerNickname: share.owner_nickname || "",
        speakers: JSON.parse(String(share.speakers_json || "[]")),
        sections: JSON.parse(String(share.sections_json || "[]")),
        totalDurationSec: share.total_duration_sec || 0,
        wordCount: share.word_count || 0,
        updatedAt: share.updated_at,
        requireWechatAuth,
        canEdit,
        user,
        comments: (commentsRows.results || []).map((c) => ({
          id: c.id,
          shareId: c.share_id,
          authorName: c.author_name,
          authorAvatar: c.author_avatar || "",
          authorColor: c.author_color || "#10b981",
          noteType: c.note_type || "comment",
          targetParagraphId: c.target_paragraph_id,
          targetQuote: c.target_quote || "",
          startSec: c.start_sec || 0,
          endSec: c.end_sec || 0,
          content: c.content,
          source: c.source || "web",
          resolved: Boolean(c.resolved),
          createdAt: c.created_at,
          updatedAt: c.updated_at
        }))
      });
    }
    if (request.method === "PUT") {
      if (!canEdit) {
        return jsonResponse(request, { error: "\u60A8\u5F53\u524D\u4EC5\u62E5\u6709\u53EA\u8BFB\u6743\u9650\uFF0C\u65E0\u6CD5\u4FEE\u6539\u6587\u7A3F" }, 403);
      }
      const body = await request.json().catch(() => ({}));
      if (!Array.isArray(body.sections)) {
        return jsonResponse(request, { error: "\u7F3A\u5C11\u6709\u6548\u7684 sections \u6570\u636E" }, 400);
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await env.DB.prepare(
        "UPDATE shares SET sections_json = ?, word_count = ?, updated_at = ? WHERE share_id = ?"
      ).bind(JSON.stringify(body.sections), Number(body.wordCount || share.word_count || 0), now, shareId).run();
      return jsonResponse(request, { ok: true, updatedAt: now, editedBy: user?.nickname || "\u7F51\u9875\u534F\u4F5C\u8005" });
    }
  }
  const commentsPostMatch = path.match(/^\/api\/shares\/([^/]+)\/comments$/);
  if (request.method === "POST" && commentsPostMatch) {
    const shareId = decodeURIComponent(commentsPostMatch[1]);
    const user = await getSessionUser(request, env);
    if (!user) {
      return jsonResponse(request, { error: "\u8BF7\u5148\u5FAE\u4FE1\u767B\u5F55\u540E\u518D\u6DFB\u52A0\u6279\u6CE8" }, 401);
    }
    const share = await env.DB.prepare("SELECT owner_open_id FROM shares WHERE share_id = ?").bind(shareId).first();
    if (!share) {
      return jsonResponse(request, { error: "\u6587\u7A3F\u4E0D\u5B58\u5728" }, 404);
    }
    const isOwner = Boolean(share.owner_open_id && share.owner_open_id === user.openId);
    if (!isOwner) {
      const reqRow = await env.DB.prepare(
        "SELECT status FROM share_access_requests WHERE share_id = ? AND visitor_open_id = ?"
      ).bind(shareId, user.openId).first();
      if (!reqRow || reqRow.status !== "approved") {
        return jsonResponse(request, { error: "\u5C1A\u672A\u83B7\u5F97\u5BA2\u6237\u7AEF\u6388\u6743\uFF0C\u65E0\u6CD5\u63D0\u4EA4\u6279\u6CE8" }, 403);
      }
    }
    const body = await request.json().catch(() => ({}));
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const id = randomId("cmt");
    await env.DB.prepare(
      `INSERT INTO share_comments (
        id, share_id, author_name, author_avatar, author_color, note_type,
        target_paragraph_id, target_quote, content, source, resolved, created_at, updated_at
      ) VALUES (?, ?, ?, ?, '#10b981', ?, ?, ?, ?, 'web', 0, ?, ?)`
    ).bind(
      id,
      shareId,
      user.nickname,
      user.avatarUrl || "",
      body.noteType || "comment",
      body.targetParagraphId || "",
      body.targetQuote || "",
      body.content || "",
      now,
      now
    ).run();
    return jsonResponse(request, { ok: true, id, createdAt: now });
  }
  const syncMatch = path.match(/^\/api\/shares\/([^/]+)\/sync$/);
  if (request.method === "GET" && syncMatch) {
    const shareId = decodeURIComponent(syncMatch[1]);
    const editorToken = url.searchParams.get("editorToken") || "";
    const share = await env.DB.prepare("SELECT editor_token, sections_json, updated_at FROM shares WHERE share_id = ?").bind(shareId).first();
    if (!share || share.editor_token !== editorToken) {
      return jsonResponse(request, { error: "\u65E0\u6743\u540C\u6B65\uFF08editorToken \u65E0\u6548\uFF09" }, 403);
    }
    const commentsRows = await env.DB.prepare(
      "SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC"
    ).bind(shareId).all();
    return jsonResponse(request, {
      shareId,
      updatedAt: share.updated_at,
      sections: JSON.parse(share.sections_json || "[]"),
      comments: (commentsRows.results || []).map((c) => ({
        id: c.id,
        shareId: c.share_id,
        authorName: c.author_name,
        authorAvatar: c.author_avatar || "",
        authorColor: c.author_color || "#10b981",
        noteType: c.note_type || "comment",
        targetParagraphId: c.target_paragraph_id,
        targetQuote: c.target_quote || "",
        startSec: c.start_sec || 0,
        endSec: c.end_sec || 0,
        content: c.content,
        source: c.source || "web",
        resolved: Boolean(c.resolved),
        createdAt: c.created_at,
        updatedAt: c.updated_at
      }))
    });
  }
  const commentPatchMatch = path.match(/^\/api\/shares\/([^/]+)\/comments\/([^/]+)$/);
  if (request.method === "PATCH" && commentPatchMatch) {
    const shareId = decodeURIComponent(commentPatchMatch[1]);
    const commentId = decodeURIComponent(commentPatchMatch[2]);
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare("UPDATE share_comments SET resolved = ?, updated_at = ? WHERE id = ? AND share_id = ?").bind(body.resolved ? 1 : 0, (/* @__PURE__ */ new Date()).toISOString(), commentId, shareId).run();
    return jsonResponse(request, { ok: true });
  }
  if (request.method === "POST" && path === "/api/telemetry/ai") {
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare(
      `INSERT INTO ai_telemetry (
        id, client_id, project_name, feature, provider, model, input_tokens, output_tokens,
        audio_duration_sec, latency_ms, status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      randomId("tel"),
      String(body.clientId || ""),
      String(body.projectName || ""),
      String(body.feature || ""),
      String(body.provider || ""),
      String(body.model || ""),
      Number(body.inputTokens || 0),
      Number(body.outputTokens || 0),
      Number(body.audioDurationSec || 0),
      Number(body.latencyMs || 0),
      String(body.status || "success"),
      String(body.errorMessage || ""),
      (/* @__PURE__ */ new Date()).toISOString()
    ).run();
    return jsonResponse(request, { ok: true });
  }
  return env.ASSETS.fetch(request);
};
var routes = [
  {
    routePath: "/:path*",
    mountPath: "/",
    method: "",
    middlewares: [],
    modules: [onRequest]
  }
];
function lexer(str) {
  var tokens = [];
  var i = 0;
  while (i < str.length) {
    var char = str[i];
    if (char === "*" || char === "+" || char === "?") {
      tokens.push({ type: "MODIFIER", index: i, value: str[i++] });
      continue;
    }
    if (char === "\\") {
      tokens.push({ type: "ESCAPED_CHAR", index: i++, value: str[i++] });
      continue;
    }
    if (char === "{") {
      tokens.push({ type: "OPEN", index: i, value: str[i++] });
      continue;
    }
    if (char === "}") {
      tokens.push({ type: "CLOSE", index: i, value: str[i++] });
      continue;
    }
    if (char === ":") {
      var name = "";
      var j = i + 1;
      while (j < str.length) {
        var code = str.charCodeAt(j);
        if (
          // `0-9`
          code >= 48 && code <= 57 || // `A-Z`
          code >= 65 && code <= 90 || // `a-z`
          code >= 97 && code <= 122 || // `_`
          code === 95
        ) {
          name += str[j++];
          continue;
        }
        break;
      }
      if (!name)
        throw new TypeError("Missing parameter name at ".concat(i));
      tokens.push({ type: "NAME", index: i, value: name });
      i = j;
      continue;
    }
    if (char === "(") {
      var count = 1;
      var pattern = "";
      var j = i + 1;
      if (str[j] === "?") {
        throw new TypeError('Pattern cannot start with "?" at '.concat(j));
      }
      while (j < str.length) {
        if (str[j] === "\\") {
          pattern += str[j++] + str[j++];
          continue;
        }
        if (str[j] === ")") {
          count--;
          if (count === 0) {
            j++;
            break;
          }
        } else if (str[j] === "(") {
          count++;
          if (str[j + 1] !== "?") {
            throw new TypeError("Capturing groups are not allowed at ".concat(j));
          }
        }
        pattern += str[j++];
      }
      if (count)
        throw new TypeError("Unbalanced pattern at ".concat(i));
      if (!pattern)
        throw new TypeError("Missing pattern at ".concat(i));
      tokens.push({ type: "PATTERN", index: i, value: pattern });
      i = j;
      continue;
    }
    tokens.push({ type: "CHAR", index: i, value: str[i++] });
  }
  tokens.push({ type: "END", index: i, value: "" });
  return tokens;
}
function parse(str, options) {
  if (options === void 0) {
    options = {};
  }
  var tokens = lexer(str);
  var _a = options.prefixes, prefixes = _a === void 0 ? "./" : _a, _b = options.delimiter, delimiter = _b === void 0 ? "/#?" : _b;
  var result = [];
  var key = 0;
  var i = 0;
  var path = "";
  var tryConsume = function(type) {
    if (i < tokens.length && tokens[i].type === type)
      return tokens[i++].value;
  };
  var mustConsume = function(type) {
    var value2 = tryConsume(type);
    if (value2 !== void 0)
      return value2;
    var _a2 = tokens[i], nextType = _a2.type, index = _a2.index;
    throw new TypeError("Unexpected ".concat(nextType, " at ").concat(index, ", expected ").concat(type));
  };
  var consumeText = function() {
    var result2 = "";
    var value2;
    while (value2 = tryConsume("CHAR") || tryConsume("ESCAPED_CHAR")) {
      result2 += value2;
    }
    return result2;
  };
  var isSafe = function(value2) {
    for (var _i = 0, delimiter_1 = delimiter; _i < delimiter_1.length; _i++) {
      var char2 = delimiter_1[_i];
      if (value2.indexOf(char2) > -1)
        return true;
    }
    return false;
  };
  var safePattern = function(prefix2) {
    var prev = result[result.length - 1];
    var prevText = prefix2 || (prev && typeof prev === "string" ? prev : "");
    if (prev && !prevText) {
      throw new TypeError('Must have text between two parameters, missing text after "'.concat(prev.name, '"'));
    }
    if (!prevText || isSafe(prevText))
      return "[^".concat(escapeString(delimiter), "]+?");
    return "(?:(?!".concat(escapeString(prevText), ")[^").concat(escapeString(delimiter), "])+?");
  };
  while (i < tokens.length) {
    var char = tryConsume("CHAR");
    var name = tryConsume("NAME");
    var pattern = tryConsume("PATTERN");
    if (name || pattern) {
      var prefix = char || "";
      if (prefixes.indexOf(prefix) === -1) {
        path += prefix;
        prefix = "";
      }
      if (path) {
        result.push(path);
        path = "";
      }
      result.push({
        name: name || key++,
        prefix,
        suffix: "",
        pattern: pattern || safePattern(prefix),
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    var value = char || tryConsume("ESCAPED_CHAR");
    if (value) {
      path += value;
      continue;
    }
    if (path) {
      result.push(path);
      path = "";
    }
    var open = tryConsume("OPEN");
    if (open) {
      var prefix = consumeText();
      var name_1 = tryConsume("NAME") || "";
      var pattern_1 = tryConsume("PATTERN") || "";
      var suffix = consumeText();
      mustConsume("CLOSE");
      result.push({
        name: name_1 || (pattern_1 ? key++ : ""),
        pattern: name_1 && !pattern_1 ? safePattern(prefix) : pattern_1,
        prefix,
        suffix,
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    mustConsume("END");
  }
  return result;
}
function match(str, options) {
  var keys = [];
  var re = pathToRegexp(str, keys, options);
  return regexpToFunction(re, keys, options);
}
function regexpToFunction(re, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.decode, decode = _a === void 0 ? function(x) {
    return x;
  } : _a;
  return function(pathname) {
    var m = re.exec(pathname);
    if (!m)
      return false;
    var path = m[0], index = m.index;
    var params = /* @__PURE__ */ Object.create(null);
    var _loop_1 = function(i2) {
      if (m[i2] === void 0)
        return "continue";
      var key = keys[i2 - 1];
      if (key.modifier === "*" || key.modifier === "+") {
        params[key.name] = m[i2].split(key.prefix + key.suffix).map(function(value) {
          return decode(value, key);
        });
      } else {
        params[key.name] = decode(m[i2], key);
      }
    };
    for (var i = 1; i < m.length; i++) {
      _loop_1(i);
    }
    return { path, index, params };
  };
}
function escapeString(str) {
  return str.replace(/([.+*?=^!:${}()[\]|/\\])/g, "\\$1");
}
function flags(options) {
  return options && options.sensitive ? "" : "i";
}
function regexpToRegexp(path, keys) {
  if (!keys)
    return path;
  var groupsRegex = /\((?:\?<(.*?)>)?(?!\?)/g;
  var index = 0;
  var execResult = groupsRegex.exec(path.source);
  while (execResult) {
    keys.push({
      // Use parenthesized substring match if available, index otherwise
      name: execResult[1] || index++,
      prefix: "",
      suffix: "",
      modifier: "",
      pattern: ""
    });
    execResult = groupsRegex.exec(path.source);
  }
  return path;
}
function arrayToRegexp(paths, keys, options) {
  var parts = paths.map(function(path) {
    return pathToRegexp(path, keys, options).source;
  });
  return new RegExp("(?:".concat(parts.join("|"), ")"), flags(options));
}
function stringToRegexp(path, keys, options) {
  return tokensToRegexp(parse(path, options), keys, options);
}
function tokensToRegexp(tokens, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.strict, strict = _a === void 0 ? false : _a, _b = options.start, start = _b === void 0 ? true : _b, _c = options.end, end = _c === void 0 ? true : _c, _d = options.encode, encode = _d === void 0 ? function(x) {
    return x;
  } : _d, _e = options.delimiter, delimiter = _e === void 0 ? "/#?" : _e, _f = options.endsWith, endsWith = _f === void 0 ? "" : _f;
  var endsWithRe = "[".concat(escapeString(endsWith), "]|$");
  var delimiterRe = "[".concat(escapeString(delimiter), "]");
  var route = start ? "^" : "";
  for (var _i = 0, tokens_1 = tokens; _i < tokens_1.length; _i++) {
    var token = tokens_1[_i];
    if (typeof token === "string") {
      route += escapeString(encode(token));
    } else {
      var prefix = escapeString(encode(token.prefix));
      var suffix = escapeString(encode(token.suffix));
      if (token.pattern) {
        if (keys)
          keys.push(token);
        if (prefix || suffix) {
          if (token.modifier === "+" || token.modifier === "*") {
            var mod = token.modifier === "*" ? "?" : "";
            route += "(?:".concat(prefix, "((?:").concat(token.pattern, ")(?:").concat(suffix).concat(prefix, "(?:").concat(token.pattern, "))*)").concat(suffix, ")").concat(mod);
          } else {
            route += "(?:".concat(prefix, "(").concat(token.pattern, ")").concat(suffix, ")").concat(token.modifier);
          }
        } else {
          if (token.modifier === "+" || token.modifier === "*") {
            throw new TypeError('Can not repeat "'.concat(token.name, '" without a prefix and suffix'));
          }
          route += "(".concat(token.pattern, ")").concat(token.modifier);
        }
      } else {
        route += "(?:".concat(prefix).concat(suffix, ")").concat(token.modifier);
      }
    }
  }
  if (end) {
    if (!strict)
      route += "".concat(delimiterRe, "?");
    route += !options.endsWith ? "$" : "(?=".concat(endsWithRe, ")");
  } else {
    var endToken = tokens[tokens.length - 1];
    var isEndDelimited = typeof endToken === "string" ? delimiterRe.indexOf(endToken[endToken.length - 1]) > -1 : endToken === void 0;
    if (!strict) {
      route += "(?:".concat(delimiterRe, "(?=").concat(endsWithRe, "))?");
    }
    if (!isEndDelimited) {
      route += "(?=".concat(delimiterRe, "|").concat(endsWithRe, ")");
    }
  }
  return new RegExp(route, flags(options));
}
function pathToRegexp(path, keys, options) {
  if (path instanceof RegExp)
    return regexpToRegexp(path, keys);
  if (Array.isArray(path))
    return arrayToRegexp(path, keys, options);
  return stringToRegexp(path, keys, options);
}
var escapeRegex = /[.+?^${}()|[\]\\]/g;
function* executeRequest(request) {
  const requestPath = new URL(request.url).pathname;
  for (const route of [...routes].reverse()) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath);
    const mountMatchResult = mountMatcher(requestPath);
    if (matchResult && mountMatchResult) {
      for (const handler of route.middlewares.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path: mountMatchResult.path
        };
      }
    }
  }
  for (const route of routes) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: true
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath);
    const mountMatchResult = mountMatcher(requestPath);
    if (matchResult && mountMatchResult && route.modules.length) {
      for (const handler of route.modules.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path: matchResult.path
        };
      }
      break;
    }
  }
}
var pages_template_worker_default = {
  async fetch(originalRequest, env, workerContext) {
    let request = originalRequest;
    const handlerIterator = executeRequest(request);
    let data = {};
    let isFailOpen = false;
    const next = async (input, init) => {
      if (input !== void 0) {
        let url = input;
        if (typeof input === "string") {
          url = new URL(input, request.url).toString();
        }
        request = new Request(url, init);
      }
      const result = handlerIterator.next();
      if (result.done === false) {
        const { handler, params, path } = result.value;
        const context = {
          request: new Request(request.clone()),
          functionPath: path,
          next,
          params,
          get data() {
            return data;
          },
          set data(value) {
            if (typeof value !== "object" || value === null) {
              throw new Error("context.data must be an object");
            }
            data = value;
          },
          env,
          waitUntil: workerContext.waitUntil.bind(workerContext),
          passThroughOnException: () => {
            isFailOpen = true;
          }
        };
        const response = await handler(context);
        if (!(response instanceof Response)) {
          throw new Error("Your Pages function should return a Response");
        }
        return cloneResponse(response);
      } else if ("ASSETS") {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      } else {
        const response = await fetch(request);
        return cloneResponse(response);
      }
    };
    try {
      return await next();
    } catch (error) {
      if (isFailOpen) {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      }
      throw error;
    }
  }
};
var cloneResponse = (response) => (
  // https://fetch.spec.whatwg.org/#null-body-status
  new Response(
    [101, 204, 205, 304].includes(response.status) ? null : response.body,
    response
  )
);
var drainBody = async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
};
var middleware_ensure_req_body_drained_default = drainBody;
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
var jsonError = async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    return Response.json(error, {
      status: 500,
      headers: { "MF-Experimental-Error-Stack": "true" }
    });
  }
};
var middleware_miniflare3_json_error_default = jsonError;
pages_template_worker_default.middleware = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default,
  ...pages_template_worker_default.middleware ?? []
].filter(Boolean);
var middleware_insertion_facade_default = pages_template_worker_default;
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
var __Facade_ScheduledController__ = class {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof __Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (worker.middleware === void 0 || worker.middleware.length === 0) {
    return worker;
  }
  for (const middleware of worker.middleware) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  };
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      };
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
function wrapWorkerEntrypoint(klass) {
  if (klass.middleware === void 0 || klass.middleware.length === 0) {
    return klass;
  }
  for (const middleware of klass.middleware) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = (request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    };
    #dispatcher = (type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    };
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;

// ../../../../../../../usr/local/lib/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody2 = async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
};
var middleware_ensure_req_body_drained_default2 = drainBody2;

// ../../../../../../../usr/local/lib/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError2(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError2(e.cause)
  };
}
var jsonError2 = async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError2(e);
    return Response.json(error, {
      status: 500,
      headers: { "MF-Experimental-Error-Stack": "true" }
    });
  }
};
var middleware_miniflare3_json_error_default2 = jsonError2;

// .wrangler/tmp/bundle-LwkvUl/middleware-insertion-facade.js
middleware_loader_entry_default.middleware = [
  middleware_ensure_req_body_drained_default2,
  middleware_miniflare3_json_error_default2,
  ...middleware_loader_entry_default.middleware ?? []
].filter(Boolean);
var middleware_insertion_facade_default2 = middleware_loader_entry_default;

// ../../../../../../../usr/local/lib/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__2 = [];
function __facade_register__2(...args) {
  __facade_middleware__2.push(...args.flat());
}
function __facade_invokeChain__2(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__2(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
function __facade_invoke__2(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__2(request, env, ctx, dispatch, [
    ...__facade_middleware__2,
    finalMiddleware
  ]);
}

// .wrangler/tmp/bundle-LwkvUl/middleware-loader.entry.ts
var __Facade_ScheduledController__2 = class {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof __Facade_ScheduledController__2)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler2(worker) {
  if (worker.middleware === void 0 || worker.middleware.length === 0) {
    return worker;
  }
  for (const middleware of worker.middleware) {
    __facade_register__2(middleware);
  }
  const fetchDispatcher = function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  };
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__2(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      };
      return __facade_invoke__2(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
function wrapWorkerEntrypoint2(klass) {
  if (klass.middleware === void 0 || klass.middleware.length === 0) {
    return klass;
  }
  for (const middleware of klass.middleware) {
    __facade_register__2(middleware);
  }
  return class extends klass {
    #fetchDispatcher = (request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    };
    #dispatcher = (type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__2(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    };
    fetch(request) {
      return __facade_invoke__2(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
var WRAPPED_ENTRY2;
if (typeof middleware_insertion_facade_default2 === "object") {
  WRAPPED_ENTRY2 = wrapExportedHandler2(middleware_insertion_facade_default2);
} else if (typeof middleware_insertion_facade_default2 === "function") {
  WRAPPED_ENTRY2 = wrapWorkerEntrypoint2(middleware_insertion_facade_default2);
}
var middleware_loader_entry_default2 = WRAPPED_ENTRY2;
export {
  middleware_loader_entry_default2 as default
};
//# sourceMappingURL=functionsWorker-0.5763153255725145.js.map
