import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bindEmailToAccount,
  clearAccountSession,
  confirmSandboxWechatOrder,
  createDemoAccountSession,
  createWechatRechargeOrder,
  decodeJwtExpMs,
  fetchCurrentAccountUser,
  fetchUserWallet,
  loadAccountSession,
  loginWithEmail,
  normalizeAccountSession,
  normalizeAccountUser,
  pollGithubOAuthSession,
  queryWechatRechargeOrder,
  registerWithEmail,
  resetPasswordWithEmail,
  resolveAuthBaseUrl,
  saveAccountSession,
  sendEmailVerificationCode,
  startGithubAccountBind,
  startGithubOAuthLogin,
  unbindGithubAccount,
  verifyCurrentAccountEmail,
} from '../engine/accountAuth';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('accountAuth engine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resolves default cloud base URL and strips trailing slashes', () => {
    expect(resolveAuthBaseUrl(undefined)).toBe('https://voxtrim.pages.dev');
    expect(resolveAuthBaseUrl('  https://custom.voxtrim.test/// ')).toBe('https://custom.voxtrim.test');
  });

  it('normalizes user and session objects and rejects expired sessions', () => {
    expect(normalizeAccountUser(null)).toBeNull();
    expect(normalizeAccountUser({ id: '   ' })).toBeNull();

    const ghUser = normalizeAccountUser({
      id: 'u_1',
      github_login: 'octocat',
      avatar_url: 'https://avatars.githubusercontent.com/u/1',
      auth_provider: 'github',
    });
    expect(ghUser).toEqual({
      id: 'u_1',
      email: undefined,
      githubLogin: 'octocat',
      nickname: 'octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      authProvider: 'github',
    });

    const expired = normalizeAccountSession({
      token: 'jwt_123',
      provider: 'email',
      user: { id: 'u_2', email: 'host@voxtrim.dev' },
      loggedInAt: 1000,
      expiresAt: Date.now() - 1000,
    });
    expect(expired).toBeNull();

    const valid = normalizeAccountSession({
      token: 'jwt_456',
      provider: 'email',
      user: { id: 'u_2', email: 'host@voxtrim.dev', nickname: '主播小声' },
      loggedInAt: 2000,
      expiresAt: Date.now() + 60_000,
    });
    expect(valid?.user.nickname).toBe('主播小声');
    expect(valid?.provider).toBe('email');
  });

  it('persists, loads, and clears account session in localStorage', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });

    expect(loadAccountSession()).toBeNull();

    const demo = createDemoAccountSession('测试主理人');
    expect(demo.provider).toBe('demo');
    expect(demo.user.nickname).toBe('测试主理人');

    saveAccountSession(demo);
    const loaded = loadAccountSession();
    expect(loaded).not.toBeNull();
    expect(loaded?.token).toBe(demo.token);
    expect(loaded?.user.nickname).toBe('测试主理人');

    clearAccountSession();
    expect(loadAccountSession()).toBeNull();
  });

  it('decodes JWT exp and automatically rejects/clears expired JWT sessions', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });

    const encodePart = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
    const expiredExp = Math.floor(Date.now() / 1000) - 60;
    const validExp = Math.floor(Date.now() / 1000) + 3600;
    const expiredJwt = `${encodePart({ alg: 'HS256', typ: 'JWT' })}.${encodePart({
      sub: 'u_exp',
      exp: expiredExp,
    })}.sig`;
    const validJwt = `${encodePart({ alg: 'HS256', typ: 'JWT' })}.${encodePart({
      sub: 'u_ok',
      exp: validExp,
    })}.sig`;

    expect(decodeJwtExpMs(expiredJwt)).toBe(expiredExp * 1000);
    expect(decodeJwtExpMs('non_jwt_token')).toBeUndefined();

    localStorage.setItem(
      'tapwave_account_auth_session_v1',
      JSON.stringify({
        token: expiredJwt,
        provider: 'email',
        loggedInAt: Date.now() - 86400_000,
        user: { id: 'u_exp', email: 'a@b.com', nickname: '过期用户' },
      })
    );
    expect(loadAccountSession()).toBeNull();
    expect(localStorage.getItem('tapwave_account_auth_session_v1')).toBeNull();

    const validSess = normalizeAccountSession({
      token: validJwt,
      provider: 'email',
      loggedInAt: Date.now(),
      user: { id: 'u_ok', email: 'a@b.com', nickname: '有效用户' },
    });
    expect(validSess?.expiresAt).toBe(validExp * 1000);
    expect(validSess?.token).toBe(validJwt);
  });

  it('validates email/password/nickname before sending login or register requests', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(loginWithEmail(undefined, 'invalid-email', '123456')).rejects.toThrow('邮箱');
    await expect(loginWithEmail(undefined, 'a@b.com', '123')).rejects.toThrow('6 位');

    await expect(registerWithEmail(undefined, 'invalid', '123456', '昵称', '123456')).rejects.toThrow('邮箱');
    await expect(registerWithEmail(undefined, 'a@b.com', '123', '昵称', '123456')).rejects.toThrow('6 位');
    await expect(registerWithEmail(undefined, 'a@b.com', '123456', '   ', '123456')).rejects.toThrow('昵称');
    await expect(registerWithEmail(undefined, 'a@b.com', '123456', '昵称', '12')).rejects.toThrow('6 位');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends expected payloads and parses sessions for email login and registration', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            token: 'tok_reg_1',
            user: {
              id: 'usr_1',
              email: 'creator@voxtrim.dev',
              nickname: '声裁主播',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            token: 'tok_login_1',
            user: {
              id: 'usr_1',
              email: 'creator@voxtrim.dev',
              nickname: '声裁主播',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: {
              id: 'usr_1',
              email: 'creator@voxtrim.dev',
              nickname: '声裁主播',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    vi.stubGlobal('fetch', fetchMock);

    const regSession = await registerWithEmail(
      'https://voxtrim.pages.dev/',
      ' creator@voxtrim.dev ',
      'secret123',
      ' 声裁主播 ',
      '654321',
    );
    expect(regSession.token).toBe('tok_reg_1');
    expect(regSession.user.email).toBe('creator@voxtrim.dev');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://voxtrim.pages.dev/api/auth/register',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'creator@voxtrim.dev',
          password: 'secret123',
          nickname: '声裁主播',
          code: '654321',
        }),
      }),
    );

    const loginSession = await loginWithEmail(undefined, 'creator@voxtrim.dev', 'secret123');
    expect(loginSession.token).toBe('tok_login_1');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://voxtrim.pages.dev/api/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'creator@voxtrim.dev',
          password: 'secret123',
        }),
      }),
    );

    const me = await fetchCurrentAccountUser(undefined, 'tok_login_1');
    expect(me.id).toBe('usr_1');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://voxtrim.pages.dev/api/auth/me',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok_login_1',
        }),
      }),
    );
  });

  it('polls GitHub OAuth session status across pending, success, expired, and error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'pending' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            token: 'gh_jwt_1',
            user: {
              id: 'gh_1',
              githubLogin: 'voxtrim-dev',
              nickname: 'VoxTrim Dev',
              avatarUrl: 'https://avatars.githubusercontent.com/u/42',
              authProvider: 'github',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'expired', error: '会话已过期' }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }));

    vi.stubGlobal('fetch', fetchMock);

    const pending = await pollGithubOAuthSession(undefined, 'state_1');
    expect(pending.status).toBe('pending');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://voxtrim.pages.dev/api/auth/session?state=state_1',
      expect.objectContaining({ method: 'GET' }),
    );

    const success = await pollGithubOAuthSession(undefined, 'state_1');
    expect(success.status).toBe('success');
    expect(success.session?.provider).toBe('github');
    expect(success.session?.token).toBe('gh_jwt_1');
    expect(success.session?.user.githubLogin).toBe('voxtrim-dev');

    const expired = await pollGithubOAuthSession(undefined, 'state_1');
    expect(expired.status).toBe('expired');
    expect(expired.error).toBe('会话已过期');

    const httpErr = await pollGithubOAuthSession(undefined, 'state_1');
    expect(httpErr.status).toBe('error');
    expect(httpErr.error).toContain('HTTP 500');
  });

  it('runs startGithubOAuthLogin by opening browser URL and polling until success', async () => {
    const openMock = vi.fn();
    vi.stubGlobal('window', { open: openMock });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'pending' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            token: 'gh_jwt_final',
            user: {
              id: 'gh_2',
              githubLogin: 'podcaster',
              nickname: 'Podcaster',
              avatarUrl: '',
              authProvider: 'github',
            },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    let capturedState = '';
    let capturedUrl = '';
    const session = await startGithubOAuthLogin('https://voxtrim.pages.dev', {
      pollIntervalMs: 5,
      timeoutMs: 2000,
      onStateCreated: (state, authUrl) => {
        capturedState = state;
        capturedUrl = authUrl;
      },
    });

    expect(capturedState).toMatch(/^vx_/);
    expect(capturedUrl).toBe(
      `https://voxtrim.pages.dev/auth/github/start?state=${encodeURIComponent(capturedState)}`,
    );
    expect(openMock).toHaveBeenCalledWith(capturedUrl, '_blank', 'noopener,noreferrer');
    expect(session.token).toBe('gh_jwt_final');
    expect(session.user.githubLogin).toBe('podcaster');
  });

  it('supports email verification code, password reset, email binding, and GitHub bind/unbind', async () => {
    const openMock = vi.fn();
    vi.stubGlobal('window', { open: openMock });

    const fetchMock = vi
      .fn()
      // 1. sendEmailVerificationCode
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, cooldownSec: 60, expiresInSec: 600, provider: 'resend' }), {
          status: 200,
        }),
      )
      // 2. resetPasswordWithEmail
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      // 3. bindEmailToAccount
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'gh_2',
              email: 'bound@voxtrim.dev',
              emailVerified: true,
              hasPassword: true,
              githubLogin: 'podcaster',
              nickname: 'Podcaster',
              avatarUrl: '',
              authProvider: 'github',
            },
          }),
          { status: 200 },
        ),
      )
      // 4. verifyCurrentAccountEmail
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'gh_2',
              email: 'bound@voxtrim.dev',
              emailVerified: true,
              hasPassword: true,
              nickname: 'Podcaster',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 200 },
        ),
      )
      // 5. startGithubAccountBind -> POST /api/auth/github/bind/start
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            state: 'ghb_test_1',
            authUrl: 'https://voxtrim.pages.dev/auth/github/start?state=ghb_test_1',
          }),
          { status: 200 },
        ),
      )
      // 6. startGithubAccountBind -> poll /api/auth/session
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            token: 'jwt_bound_gh',
            user: {
              id: 'usr_1',
              email: 'bound@voxtrim.dev',
              emailVerified: true,
              hasPassword: true,
              githubLogin: 'octo-pod',
              nickname: '声裁主播',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 200 },
        ),
      )
      // 7. unbindGithubAccount
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'usr_1',
              email: 'bound@voxtrim.dev',
              emailVerified: true,
              hasPassword: true,
              nickname: '声裁主播',
              avatarUrl: '',
              authProvider: 'email',
            },
          }),
          { status: 200 },
        ),
      );

    vi.stubGlobal('fetch', fetchMock);

    const codeRes = await sendEmailVerificationCode(undefined, 'bound@voxtrim.dev', 'register');
    expect(codeRes.cooldownSec).toBe(60);
    expect(codeRes.provider).toBe('resend');

    await resetPasswordWithEmail(undefined, 'bound@voxtrim.dev', '123456', 'newpass123');

    const boundEmailUser = await bindEmailToAccount(
      undefined,
      'tok_1',
      'bound@voxtrim.dev',
      '123456',
      'pass123',
    );
    expect(boundEmailUser.email).toBe('bound@voxtrim.dev');
    expect(boundEmailUser.emailVerified).toBe(true);
    expect(boundEmailUser.hasPassword).toBe(true);

    const verifiedUser = await verifyCurrentAccountEmail(undefined, 'tok_1', '654321');
    expect(verifiedUser.emailVerified).toBe(true);

    const boundGhSession = await startGithubAccountBind('https://voxtrim.pages.dev', 'tok_1', {
      pollIntervalMs: 5,
      timeoutMs: 2000,
    });
    expect(openMock).toHaveBeenCalledWith(
      'https://voxtrim.pages.dev/auth/github/start?state=ghb_test_1',
      '_blank',
      'noopener,noreferrer',
    );
    expect(boundGhSession.user.githubLogin).toBe('octo-pod');
    expect(boundGhSession.token).toBe('jwt_bound_gh');

    const unboundUser = await unbindGithubAccount(undefined, 'jwt_bound_gh');
    expect(unboundUser.githubLogin).toBeUndefined();
    expect(unboundUser.email).toBe('bound@voxtrim.dev');
  });

  it('fetches user wallet, creates WeChat recharge order, queries order, and confirms sandbox order', async () => {
    await expect(fetchUserWallet(undefined, '   ')).rejects.toThrow('请先登录');
    await expect(createWechatRechargeOrder(undefined, '', 'pack_10')).rejects.toThrow('请先登录');

    const walletPayload = {
      wallet: {
        userId: 'usr_1',
        balancePoints: 100,
        totalRechargedPoints: 0,
        totalRechargedFen: 0,
        totalSpentPoints: 0,
        updatedAt: '2026-11-25T12:00:00Z',
      },
      packages: [
        { id: 'pack_10', name: '10元体验包', amountFen: 1000, points: 1000 },
        { id: 'pack_30', name: '30元进阶包', amountFen: 3000, points: 3300, bonusPoints: 300 },
      ],
      transactions: [
        {
          id: 'tx_1',
          userId: 'usr_1',
          txType: 'bonus',
          pointsDelta: 100,
          balanceAfter: 100,
          description: '新用户注册体验积分',
          createdAt: '2026-11-25T12:00:00Z',
        },
      ],
      wechatPayConfigured: false,
    };

    const orderPayload = {
      ok: true,
      mode: 'sandbox',
      outTradeNo: 'vxpay_test_1',
      packageId: 'pack_10',
      packageName: '10元体验包',
      amountFen: 1000,
      points: 1000,
      codeUrl: 'weixin://wxpay/bizpayurl?pr=sandbox_vxpay_test_1',
      status: 'pending',
    };

    const paidWallet = {
      ...walletPayload.wallet,
      balancePoints: 1100,
      totalRechargedPoints: 1000,
      totalRechargedFen: 1000,
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(walletPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(orderPayload), { status: 201 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ order: { ...orderPayload, status: 'pending' }, wallet: walletPayload.wallet }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, order: { ...orderPayload, status: 'paid' }, wallet: paidWallet }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const overview = await fetchUserWallet(undefined, 'tok_user_1');
    expect(overview.wallet.balancePoints).toBe(100);
    expect(overview.packages).toHaveLength(2);
    expect(overview.wechatPayConfigured).toBe(false);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://voxtrim.pages.dev/api/wallet',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer tok_user_1' }),
      }),
    );

    const created = await createWechatRechargeOrder(undefined, 'tok_user_1', 'pack_10');
    expect(created.outTradeNo).toBe('vxpay_test_1');
    expect(created.mode).toBe('sandbox');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://voxtrim.pages.dev/api/pay/wechat/create',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ packageId: 'pack_10' }),
      }),
    );

    const queried = await queryWechatRechargeOrder(undefined, 'tok_user_1', 'vxpay_test_1');
    expect(queried.order.status).toBe('pending');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://voxtrim.pages.dev/api/pay/wechat/order?outTradeNo=vxpay_test_1',
      expect.objectContaining({ method: 'GET' }),
    );

    const confirmed = await confirmSandboxWechatOrder(undefined, 'tok_user_1', 'vxpay_test_1');
    expect(confirmed.order.status).toBe('paid');
    expect(confirmed.wallet.balancePoints).toBe(1100);
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'https://voxtrim.pages.dev/api/pay/wechat/sandbox-confirm',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ outTradeNo: 'vxpay_test_1' }),
      }),
    );
  });

  it('支持微信订阅下单与查单返回订阅权限', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            mode: 'sandbox',
            outTradeNo: 'vt_123456_abcdef',
            packageId: 'sub_pro_year',
            orderType: 'subscription',
            packageName: 'Pro 创作版（年付）',
            amountFen: 32800,
            points: 30000,
            codeUrl: 'weixin://wxpay/bizpayurl?pr=VOXTRIM_SANDBOX_vt_123456_abcdef',
            status: 'pending',
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            order: {
              outTradeNo: 'vt_123456_abcdef',
              packageId: 'sub_pro_year',
              orderType: 'subscription',
              amountFen: 32800,
              points: 30000,
              codeUrl: 'weixin://wxpay/bizpayurl?pr=VOXTRIM_SANDBOX_vt_123456_abcdef',
              status: 'paid',
            },
            wallet: {
              userId: 'usr_abc',
              balancePoints: 33000,
              totalRechargedPoints: 0,
              totalRechargedFen: 0,
              totalSpentPoints: 0,
              updatedAt: '2026-11-25T10:00:00Z',
            },
            subscription: {
              userId: 'usr_abc',
              tier: 'pro',
              billingCycle: 'year',
              status: 'active',
              currentPeriodStart: '2026-11-25T10:00:00Z',
              currentPeriodEnd: '2027-11-25T10:00:00Z',
            },
            entitlements: { tier: 'pro' },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const created = await createWechatRechargeOrder(undefined, 'tok_user_1', 'sub_pro_year');
    expect(created.mode).toBe('sandbox');
    expect(created.orderType).toBe('subscription');
    expect(created.codeUrl).toContain('weixin://wxpay/bizpayurl');

    const queried = await queryWechatRechargeOrder(undefined, 'tok_user_1', 'vt_123456_abcdef');
    expect(queried.order.status).toBe('paid');
    expect(queried.subscription?.tier).toBe('pro');
    expect((queried.entitlements as { tier?: string })?.tier).toBe('pro');
  });

  it('支持微信支付 Native v3 (wechat_native) 下单与查单', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            mode: 'wechat_v3',
            outTradeNo: 'vtnative001',
            packageId: 'sub_pro_month',
            orderType: 'subscription',
            packageName: 'Pro 创作版（月付）',
            amountFen: 3900,
            points: 30000,
            codeUrl: 'weixin://wxpay/bizpayurl?pr=NativeTest123',
            status: 'pending',
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            order: {
              outTradeNo: 'vtnative001',
              packageId: 'sub_pro_month',
              orderType: 'subscription',
              amountFen: 3900,
              points: 30000,
              codeUrl: 'weixin://wxpay/bizpayurl?pr=NativeTest123',
              status: 'paid',
            },
            wallet: {
              userId: 'usr_native',
              balancePoints: 30000,
              totalRechargedPoints: 0,
              totalRechargedFen: 0,
              totalSpentPoints: 0,
              updatedAt: '2026-11-25T14:30:00Z',
            },
            subscription: {
              userId: 'usr_native',
              tier: 'pro',
              billingCycle: 'month',
              status: 'active',
              currentPeriodStart: '2026-11-25T14:30:00Z',
              currentPeriodEnd: '2026-12-25T14:30:00Z',
            },
            entitlements: { tier: 'pro' },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const created = await createWechatRechargeOrder(undefined, 'tok_user_1', 'sub_pro_month');
    expect(created.mode).toBe('wechat_v3');
    expect(created.codeUrl).toBe('weixin://wxpay/bizpayurl?pr=NativeTest123');

    const queried = await queryWechatRechargeOrder(undefined, 'tok_user_1', 'vtnative001');
    expect(queried.order.status).toBe('paid');
    expect(queried.subscription?.tier).toBe('pro');
  });

  it('dispatches wallet balance changed event via notifyWalletBalanceChanged', async () => {
    const { notifyWalletBalanceChanged, WALLET_BALANCE_CHANGED_EVENT } = await import(
      '../engine/accountAuth'
    );
    const fakeWindow = new EventTarget();
    vi.stubGlobal('window', fakeWindow);
    const received: Array<number | undefined> = [];
    const handler = (ev: Event) => {
      received.push((ev as CustomEvent<{ balancePoints?: number }>).detail?.balancePoints);
    };
    fakeWindow.addEventListener(WALLET_BALANCE_CHANGED_EVENT, handler);
    notifyWalletBalanceChanged(8800);
    notifyWalletBalanceChanged();
    fakeWindow.removeEventListener(WALLET_BALANCE_CHANGED_EVENT, handler);
    expect(received).toEqual([8800, undefined]);
  });
});
