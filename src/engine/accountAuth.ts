import { invoke } from '@tauri-apps/api/core';
import { getCloudBaseUrl } from './cloudSyncClient';

export type AccountAuthProvider = 'github' | 'email' | 'demo';
export type EmailCodePurpose = 'register' | 'reset_password' | 'bind_email' | 'verify_email';

export interface AccountUser {
  id: string;
  email?: string;
  emailVerified?: boolean;
  hasPassword?: boolean;
  githubLogin?: string;
  nickname: string;
  avatarUrl: string;
  authProvider: AccountAuthProvider;
}

export interface AccountAuthSession {
  user: AccountUser;
  token: string;
  loggedInAt: number;
  provider: AccountAuthProvider;
  expiresAt?: number;
}

export type GithubOAuthPollStatus = 'pending' | 'success' | 'expired' | 'error';

export interface GithubOAuthPollResult {
  status: GithubOAuthPollStatus;
  session?: AccountAuthSession;
  error?: string;
}

export interface StartGithubOAuthOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
  timeoutMs?: number;
  onStateCreated?: (state: string, authUrl: string) => void;
}

export const ACCOUNT_SESSION_STORAGE_KEY = 'tapwave_account_auth_session_v1';

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

/**
 * 规范化云端服务地址，默认回退到 getCloudBaseUrl()（https://voxtrim.pages.dev）
 */
export function resolveAuthBaseUrl(baseUrl?: string): string {
  const raw = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : getCloudBaseUrl();
  return raw.replace(/\/+$/, '');
}

/**
 * 规范化后端返回的 User 对象
 */
export function normalizeAccountUser(
  raw: unknown,
  fallbackProvider: AccountAuthProvider = 'email',
): AccountUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;

  const rawProvider = obj.authProvider ?? obj.auth_provider;
  const authProvider: AccountAuthProvider =
    rawProvider === 'github' || rawProvider === 'email' || rawProvider === 'demo'
      ? rawProvider
      : fallbackProvider;

  const email = typeof obj.email === 'string' && obj.email.trim() ? obj.email.trim() : undefined;
  const rawGithubLogin = obj.githubLogin ?? obj.github_login;
  const githubLogin =
    typeof rawGithubLogin === 'string' && rawGithubLogin.trim() ? rawGithubLogin.trim() : undefined;
  const rawNickname = typeof obj.nickname === 'string' ? obj.nickname.trim() : '';
  const nickname = rawNickname || githubLogin || (email ? email.split('@')[0] : '') || '声裁用户';
  const rawAvatar = obj.avatarUrl ?? obj.avatar_url;
  const avatarUrl = typeof rawAvatar === 'string' ? rawAvatar.trim() : '';

  const user: AccountUser = {
    id,
    email,
    githubLogin,
    nickname,
    avatarUrl,
    authProvider,
  };

  if ('emailVerified' in obj || 'email_verified' in obj) {
    const rawVerified = obj.emailVerified ?? obj.email_verified;
    user.emailVerified = rawVerified === true || rawVerified === 1;
  }
  if ('hasPassword' in obj || 'has_password' in obj) {
    const rawHasPwd = obj.hasPassword ?? obj.has_password;
    user.hasPassword = Boolean(rawHasPwd);
  }

  return user;
}

/**
 * 安全解析 3 段式 JWT payload 中的 exp（秒级时间戳转换为毫秒）。
 * 非 JWT 或格式异常时返回 undefined。
 */
export function decodeJwtExpMs(token: string): number | undefined {
  try {
    const parts = token.trim().split('.');
    if (parts.length !== 3) return undefined;
    const payloadPart = parts[1];
    if (!payloadPart) return undefined;
    const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '==='.slice((normalized.length + 3) % 4);
    let jsonStr = '';
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      jsonStr = new TextDecoder().decode(bytes);
    } else if (typeof Buffer !== 'undefined') {
      jsonStr = Buffer.from(padded, 'base64').toString('utf8');
    } else {
      return undefined;
    }
    const payload = JSON.parse(jsonStr) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
      return payload.exp * 1000;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * 规范化本地存储的会话对象
 */
export function normalizeAccountSession(raw: unknown): AccountAuthSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const token = typeof obj.token === 'string' ? obj.token.trim() : '';
  if (!token) return null;

  const rawProvider = obj.provider;
  const fallbackProvider: AccountAuthProvider =
    rawProvider === 'github' || rawProvider === 'email' || rawProvider === 'demo'
      ? rawProvider
      : 'email';

  const user = normalizeAccountUser(obj.user, fallbackProvider);
  if (!user) return null;

  const loggedInAt = typeof obj.loggedInAt === 'number' ? obj.loggedInAt : Date.now();
  const expiresAt =
    typeof obj.expiresAt === 'number' ? obj.expiresAt : decodeJwtExpMs(token);
  if (expiresAt && expiresAt <= Date.now()) {
    return null;
  }

  return {
    user,
    token,
    loggedInAt,
    provider: user.authProvider,
    expiresAt,
  };
}

/**
 * 从 localStorage 读取已保存的账号会话
 */
export function loadAccountSession(): AccountAuthSession | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(ACCOUNT_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const session = normalizeAccountSession(JSON.parse(raw));
    if (!session) {
      window.localStorage.removeItem(ACCOUNT_SESSION_STORAGE_KEY);
    }
    return session;
  } catch {
    return null;
  }
}

/**
 * 将账号会话持久化到 localStorage
 */
export function saveAccountSession(session: AccountAuthSession): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const normalized = normalizeAccountSession(session);
    if (!normalized) {
      window.localStorage.removeItem(ACCOUNT_SESSION_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(ACCOUNT_SESSION_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * 清除本地保存的账号会话
 */
export function clearAccountSession(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(ACCOUNT_SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * 生成本地演示账号会话（离线或免登录体验用）
 */
export function createDemoAccountSession(nickname = '声裁播客主理人'): AccountAuthSession {
  const now = Date.now();
  const cleanNickname = nickname.trim() || '声裁播客主理人';
  return {
    user: {
      id: `demo_${now.toString(36)}`,
      nickname: cleanNickname,
      avatarUrl: '',
      authProvider: 'demo',
    },
    token: `demo_token_${now.toString(36)}`,
    loggedInAt: now,
    provider: 'demo',
    expiresAt: now + 7 * 24 * 3600 * 1000,
  };
}

export function generateAuthState(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `vx_${ts}_${rand}`;
}

export async function openExternalAuthUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

async function parseAuthJsonResponse(resp: Response, defaultError: string): Promise<Record<string, unknown>> {
  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    // non-json response
  }
  if (!resp.ok) {
    const errMsg =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.message === 'string' && data.message) ||
      `${defaultError} (HTTP ${resp.status})`;
    throw new Error(errMsg);
  }
  return data;
}

/**
 * 邮箱 + 密码登录
 */
export async function loginWithEmail(
  baseUrl: string | undefined,
  email: string,
  password: string,
): Promise<AccountAuthSession> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('请输入有效的邮箱地址');
  }
  if (!password || password.length < 6) {
    throw new Error('密码长度至少为 6 位');
  }

  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ email: cleanEmail, password }),
  });

  const data = await parseAuthJsonResponse(resp, '邮箱登录失败');
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  const user = normalizeAccountUser(data.user, 'email');
  if (!token || !user) {
    throw new Error('服务端返回的用户会话数据不完整');
  }

  return {
    user,
    token,
    loggedInAt: Date.now(),
    provider: user.authProvider,
  };
}

/**
 * 发送邮箱验证码（注册 / 找回密码 / 绑定邮箱 / 补验证邮箱）
 */
export async function sendEmailVerificationCode(
  baseUrl: string | undefined,
  email: string,
  purpose: EmailCodePurpose,
  token?: string,
): Promise<{ cooldownSec: number; expiresInSec: number; provider?: string; devCode?: string }> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('请输入有效的邮箱地址');
  }

  const base = resolveAuthBaseUrl(baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  const resp = await fetch(`${base}/api/auth/send-code`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: cleanEmail, purpose }),
  });

  const data = await parseAuthJsonResponse(resp, '发送验证码失败');
  return {
    cooldownSec: typeof data.cooldownSec === 'number' ? data.cooldownSec : 60,
    expiresInSec: typeof data.expiresInSec === 'number' ? data.expiresInSec : 600,
    provider: typeof data.provider === 'string' ? data.provider : undefined,
    devCode: typeof data.devCode === 'string' ? data.devCode : undefined,
  };
}

/**
 * 邮箱注册新账号（需 6 位邮箱验证码）
 */
export async function registerWithEmail(
  baseUrl: string | undefined,
  email: string,
  password: string,
  nickname: string,
  code: string,
): Promise<AccountAuthSession> {
  const cleanEmail = email.trim();
  const cleanNickname = nickname.trim();
  const cleanCode = code.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('请输入有效的邮箱地址');
  }
  if (!password || password.length < 6) {
    throw new Error('密码长度至少为 6 位');
  }
  if (!cleanNickname) {
    throw new Error('请输入用户昵称');
  }
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('请输入 6 位数字邮箱验证码');
  }

  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      email: cleanEmail,
      password,
      nickname: cleanNickname,
      code: cleanCode,
    }),
  });

  const data = await parseAuthJsonResponse(resp, '邮箱注册失败');
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  const user = normalizeAccountUser(data.user, 'email');
  if (!token || !user) {
    throw new Error('服务端返回的注册会话数据不完整');
  }

  return {
    user,
    token,
    loggedInAt: Date.now(),
    provider: user.authProvider,
  };
}

/**
 * 通过邮箱验证码重置密码
 */
export async function resetPasswordWithEmail(
  baseUrl: string | undefined,
  email: string,
  code: string,
  newPassword: string,
): Promise<void> {
  const cleanEmail = email.trim();
  const cleanCode = code.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('请输入有效的邮箱地址');
  }
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('请输入 6 位数字验证码');
  }
  if (!newPassword || newPassword.length < 6) {
    throw new Error('新密码长度至少为 6 位');
  }

  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/reset-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      email: cleanEmail,
      code: cleanCode,
      newPassword,
    }),
  });

  await parseAuthJsonResponse(resp, '重置密码失败');
}

/**
 * 查询一次 GitHub OAuth 登录状态
 */
export async function pollGithubOAuthSession(
  baseUrl: string | undefined,
  state: string,
): Promise<GithubOAuthPollResult> {
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/session?state=${encodeURIComponent(state)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!resp.ok) {
    return {
      status: 'error',
      error: `查询 GitHub 登录状态失败 (HTTP ${resp.status})`,
    };
  }

  const data = (await resp.json()) as {
    status?: GithubOAuthPollStatus;
    token?: string;
    user?: unknown;
    error?: string;
    errorMessage?: string;
  };

  const status: GithubOAuthPollStatus = data.status || 'pending';
  if (status === 'success') {
    const token = typeof data.token === 'string' ? data.token.trim() : '';
    const user = normalizeAccountUser(data.user, 'github');
    if (!token || !user) {
      return { status: 'error', error: 'GitHub 登录返回的会话数据不完整' };
    }
    return {
      status: 'success',
      session: {
        user,
        token,
        loggedInAt: Date.now(),
        provider: 'github',
      },
    };
  }

  return {
    status,
    error: data.error || data.errorMessage,
  };
}

async function pollGithubSessionUntilDone(
  base: string,
  state: string,
  options: StartGithubOAuthOptions,
  actionLabel: string,
): Promise<AccountAuthSession> {
  const pollIntervalMs = options.pollIntervalMs ?? 1500;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      throw new Error(`已取消${actionLabel}`);
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, pollIntervalMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error(`已取消${actionLabel}`));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
    });

    if (options.signal?.aborted) {
      throw new Error(`已取消${actionLabel}`);
    }

    const result = await pollGithubOAuthSession(base, state);
    if (result.status === 'success' && result.session) {
      return result.session;
    }
    if (result.status === 'expired') {
      throw new Error(result.error || `${actionLabel}已过期，请重试`);
    }
    if (result.status === 'error') {
      throw new Error(result.error || `${actionLabel}失败`);
    }
  }

  throw new Error(`${actionLabel}超时，请重试`);
}

/**
 * 发起 GitHub 快捷登录：在外部浏览器打开 /auth/github/start?state=... 并轮询 /api/auth/session?state=...
 */
export async function startGithubOAuthLogin(
  baseUrl?: string,
  options: StartGithubOAuthOptions = {},
): Promise<AccountAuthSession> {
  const base = resolveAuthBaseUrl(baseUrl);
  const state = generateAuthState();
  const authUrl = `${base}/auth/github/start?state=${encodeURIComponent(state)}`;

  options.onStateCreated?.(state, authUrl);
  await openExternalAuthUrl(authUrl);

  return pollGithubSessionUntilDone(base, state, options, 'GitHub 登录');
}

/**
 * 为当前已登录账号发起 GitHub 绑定
 */
export async function startGithubAccountBind(
  baseUrl: string | undefined,
  token: string,
  options: StartGithubOAuthOptions = {},
): Promise<AccountAuthSession> {
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/github/bind/start`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await parseAuthJsonResponse(resp, '发起 GitHub 绑定失败');
  const state = typeof data.state === 'string' ? data.state.trim() : '';
  const authUrl = typeof data.authUrl === 'string' ? data.authUrl.trim() : '';
  if (!state || !authUrl) {
    throw new Error('服务端返回的 GitHub 绑定参数不完整');
  }

  options.onStateCreated?.(state, authUrl);
  await openExternalAuthUrl(authUrl);

  return pollGithubSessionUntilDone(base, state, options, 'GitHub 绑定');
}

/**
 * 解绑当前账号的 GitHub 关联
 */
export async function unbindGithubAccount(
  baseUrl: string | undefined,
  token: string,
): Promise<AccountUser> {
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/github/unbind`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await parseAuthJsonResponse(resp, '解绑 GitHub 失败');
  const user = normalizeAccountUser(data.user, 'email');
  if (!user) {
    throw new Error('服务端返回的用户信息无效');
  }
  return user;
}

/**
 * 为当前已登录账号绑定邮箱（并可设置登录密码）
 */
export async function bindEmailToAccount(
  baseUrl: string | undefined,
  token: string,
  email: string,
  code: string,
  password?: string,
): Promise<AccountUser> {
  const cleanEmail = email.trim();
  const cleanCode = code.trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('请输入有效的邮箱地址');
  }
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('请输入 6 位数字验证码');
  }
  if (password !== undefined && password.length > 0 && password.length < 6) {
    throw new Error('密码长度至少为 6 位');
  }

  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/bind-email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      email: cleanEmail,
      code: cleanCode,
      ...(password ? { password } : {}),
    }),
  });
  const data = await parseAuthJsonResponse(resp, '绑定邮箱失败');
  const user = normalizeAccountUser(data.user);
  if (!user) {
    throw new Error('服务端返回的用户信息无效');
  }
  return user;
}

/**
 * 验证当前账号已绑定的邮箱
 */
export async function verifyCurrentAccountEmail(
  baseUrl: string | undefined,
  token: string,
  code: string,
): Promise<AccountUser> {
  const cleanCode = code.trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('请输入 6 位数字验证码');
  }
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/verify-email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ code: cleanCode }),
  });
  const data = await parseAuthJsonResponse(resp, '验证邮箱失败');
  const user = normalizeAccountUser(data.user);
  if (!user) {
    throw new Error('服务端返回的用户信息无效');
  }
  return user;
}

/**
 * 使用 Bearer Token 拉取当前登录用户信息
 */
export async function fetchCurrentAccountUser(
  baseUrl: string | undefined,
  token: string,
): Promise<AccountUser> {
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/auth/me`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await parseAuthJsonResponse(resp, '获取账号信息失败');
  const user = normalizeAccountUser(data.user);
  if (!user) {
    throw new Error('账号信息格式无效');
  }
  return user;
}

export interface UserWallet {
  userId: string;
  balancePoints: number;
  monthlyGrantPoints?: number;
  monthlyGrantExpiresAt?: string;
  bonusPoints?: number;
  rechargedPoints?: number;
  frozenPoints?: number;
  balanceAsrMinutes?: number;
  monthlyGrantAsrMinutes?: number;
  bonusAsrMinutes?: number;
  rechargedAsrMinutes?: number;
  frozenAsrMinutes?: number;
  totalSpentAsrMinutes?: number;
  totalRechargedPoints: number;
  totalRechargedFen: number;
  totalSpentPoints: number;
  updatedAt: string;
}

export interface SubscriptionPlanInfo {
  id: string;
  tier: 'pro' | 'studio';
  billingCycle: 'month' | 'year';
  name: string;
  amountFen: number;
  monthlyGrantAsrMinutes?: number;
  monthlyGrantPoints: number;
  badge?: string;
}

export interface UserSubscriptionInfo {
  userId: string;
  tier: 'free' | 'pro' | 'studio';
  billingCycle: 'none' | 'month' | 'year';
  status: 'active' | 'expired';
  currentPeriodStart: string;
  currentPeriodEnd: string;
}

export interface RechargePackage {
  id: string;
  packageKind?: 'asr_minutes' | 'points';
  name: string;
  amountFen: number;
  asrMinutes?: number;
  points: number;
  bonusPoints?: number;
  badge?: string;
}

export interface PointTransaction {
  id: string;
  userId: string;
  txType: 'bonus' | 'recharge' | 'spend' | 'adjust' | string;
  pointsDelta: number;
  asrMinutesDelta?: number;
  balanceAfter: number;
  amountFen?: number;
  relatedId?: string;
  feature?: string;
  description: string;
  createdAt: string;
  projectName?: string;
}

export interface UserWalletOverview {
  wallet: UserWallet;
  packages: RechargePackage[];
  subscriptionPlans?: SubscriptionPlanInfo[];
  subscription?: UserSubscriptionInfo;
  transactions: PointTransaction[];
  wechatPayConfigured: boolean;
}

export interface WechatRechargeOrder {
  ok?: boolean;
  mode?: 'wechat_v3' | 'sandbox';
  outTradeNo: string;
  packageId: string;
  orderType?: 'subscription' | 'points_pack';
  subscriptionTier?: string;
  billingCycle?: string;
  packageName?: string;
  amountFen: number;
  points: number;
  codeUrl: string;
  status: 'pending' | 'paid' | 'failed' | 'expired' | string;
  paidAt?: string;
  createdAt?: string;
}

/**
 * 获取当前用户的积分钱包余额、充值套餐与最近流水明细
 */
export async function fetchUserWallet(
  baseUrl: string | undefined,
  token: string,
): Promise<UserWalletOverview> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先登录账号');
  }
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/wallet`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${cleanToken}`,
    },
  });
  const data = await parseAuthJsonResponse(resp, '获取积分钱包失败');
  return {
    wallet: data.wallet as UserWallet,
    packages: Array.isArray(data.packages) ? (data.packages as RechargePackage[]) : [],
    ...(Array.isArray(data.subscriptionPlans)
      ? { subscriptionPlans: data.subscriptionPlans as SubscriptionPlanInfo[] }
      : {}),
    ...(data.subscription ? { subscription: data.subscription as UserSubscriptionInfo } : {}),
    transactions: Array.isArray(data.transactions) ? (data.transactions as PointTransaction[]) : [],
    wechatPayConfigured: Boolean(data.wechatPayConfigured),
  };
}

/**
 * 创建微信 Native 扫码充值订单
 */
export async function createWechatRechargeOrder(
  baseUrl: string | undefined,
  token: string,
  packageId: string,
): Promise<WechatRechargeOrder> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先登录账号');
  }
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/pay/wechat/create`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${cleanToken}`,
    },
    body: JSON.stringify({ packageId }),
  });
  const data = await parseAuthJsonResponse(resp, '创建微信充值订单失败');
  return data as unknown as WechatRechargeOrder;
}

/**
 * 查询微信充值订单状态（若已支付则自动返回最新钱包余额）
 */
export async function queryWechatRechargeOrder(
  baseUrl: string | undefined,
  token: string,
  outTradeNo: string,
): Promise<{
  order: WechatRechargeOrder;
  wallet: UserWallet;
  subscription?: UserSubscriptionInfo;
  entitlements?: unknown;
}> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先登录账号');
  }
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(
    `${base}/api/pay/wechat/order?outTradeNo=${encodeURIComponent(outTradeNo)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${cleanToken}`,
      },
    },
  );
  const data = await parseAuthJsonResponse(resp, '查询微信充值订单失败');
  return {
    order: data.order as WechatRechargeOrder,
    wallet: data.wallet as UserWallet,
    ...(data.subscription ? { subscription: data.subscription as UserSubscriptionInfo } : {}),
    ...(data.entitlements ? { entitlements: data.entitlements } : {}),
  };
}

/**
 * 沙盒模式下模拟微信扫码支付完成并入账积分
 */
export async function confirmSandboxWechatOrder(
  baseUrl: string | undefined,
  token: string,
  outTradeNo: string,
): Promise<{ ok: boolean; order: WechatRechargeOrder; wallet: UserWallet }> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先登录账号');
  }
  const base = resolveAuthBaseUrl(baseUrl);
  const resp = await fetch(`${base}/api/pay/wechat/sandbox-confirm`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${cleanToken}`,
    },
    body: JSON.stringify({ outTradeNo }),
  });
  const data = await parseAuthJsonResponse(resp, '模拟支付入账失败');
  return {
    ok: Boolean(data.ok),
    order: data.order as WechatRechargeOrder,
    wallet: data.wallet as UserWallet,
  };
}

export const WALLET_BALANCE_CHANGED_EVENT = 'voxtrim:wallet-balance-changed';

export function notifyWalletBalanceChanged(balancePoints?: number): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  const detail =
    typeof balancePoints === 'number' && Number.isFinite(balancePoints)
      ? { balancePoints }
      : {};
  window.dispatchEvent(new CustomEvent(WALLET_BALANCE_CHANGED_EVENT, { detail }));
}

