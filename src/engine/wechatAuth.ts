import { invoke } from '@tauri-apps/api/core';

/**
 * 微信登录与网页端授权鉴权总开关（暂时隐藏，后续改为 true 即可放出）
 */
export const ENABLE_WECHAT_AUTH_FEATURE = false;

export type WechatAuthMode = 'backend' | 'direct_oauth' | 'demo';

export interface WechatUserProfile {
  openId: string;
  unionId?: string;
  nickname: string;
  avatarUrl: string;
  sex?: number;
  province?: string;
  city?: string;
  country?: string;
}

export interface WechatAuthConfig {
  mode: WechatAuthMode;
  backendBaseUrl: string;
  appId: string;
  appSecret: string;
}

export interface WechatAuthSession {
  user: WechatUserProfile;
  token?: string;
  mode: WechatAuthMode;
  loggedInAt: number;
  expiresAt?: number;
}

export interface WechatAuthPersistedState {
  version: 1;
  config: WechatAuthConfig;
  session: WechatAuthSession | null;
}

export interface WechatQrSession {
  state: string;
  qrUrl: string;
  expiresAt: number;
  mode: WechatAuthMode;
  listenerPort?: number;
}

export type WechatLoginPollStatus = 'idle' | 'pending' | 'scanned' | 'success' | 'expired' | 'error';

export interface WechatLoginPollResult {
  status: WechatLoginPollStatus;
  session?: WechatAuthSession;
  error?: string;
}

interface TauriCallbackStatus {
  status: 'pending' | 'success' | 'error' | 'timeout' | 'cancelled';
  code?: string | null;
  state?: string | null;
  error?: string | null;
}

const LOCAL_STORAGE_KEY = 'tapwave_wechat_auth_state_v1';

export const DEFAULT_WECHAT_AUTH_CONFIG: WechatAuthConfig = {
  mode: 'demo',
  backendBaseUrl: '',
  appId: '',
  appSecret: '',
};

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export function createDefaultWechatAuthState(): WechatAuthPersistedState {
  return {
    version: 1,
    config: { ...DEFAULT_WECHAT_AUTH_CONFIG },
    session: null,
  };
}

export function normalizeWechatAuthState(raw: unknown): WechatAuthPersistedState {
  const defaults = createDefaultWechatAuthState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const obj = raw as Partial<WechatAuthPersistedState>;
  const rawConfig: Partial<WechatAuthConfig> = obj.config && typeof obj.config === 'object' ? obj.config : {};
  const mode: WechatAuthMode =
    rawConfig.mode === 'backend' || rawConfig.mode === 'direct_oauth' || rawConfig.mode === 'demo'
      ? rawConfig.mode
      : defaults.config.mode;

  const config: WechatAuthConfig = {
    mode,
    backendBaseUrl: typeof rawConfig.backendBaseUrl === 'string' ? rawConfig.backendBaseUrl.trim() : '',
    appId: typeof rawConfig.appId === 'string' ? rawConfig.appId.trim() : '',
    appSecret: typeof rawConfig.appSecret === 'string' ? rawConfig.appSecret.trim() : '',
  };

  let session: WechatAuthSession | null = null;
  if (obj.session && typeof obj.session === 'object' && obj.session.user && typeof obj.session.user === 'object') {
    const rawUser = obj.session.user;
    if (typeof rawUser.openId === 'string' && rawUser.openId.trim()) {
      session = {
        user: {
          openId: rawUser.openId.trim(),
          unionId: typeof rawUser.unionId === 'string' ? rawUser.unionId : undefined,
          nickname: typeof rawUser.nickname === 'string' && rawUser.nickname.trim() ? rawUser.nickname.trim() : '微信用户',
          avatarUrl: typeof rawUser.avatarUrl === 'string' ? rawUser.avatarUrl : '',
          sex: typeof rawUser.sex === 'number' ? rawUser.sex : undefined,
          province: typeof rawUser.province === 'string' ? rawUser.province : undefined,
          city: typeof rawUser.city === 'string' ? rawUser.city : undefined,
          country: typeof rawUser.country === 'string' ? rawUser.country : undefined,
        },
        token: typeof obj.session.token === 'string' ? obj.session.token : undefined,
        mode:
          obj.session.mode === 'backend' || obj.session.mode === 'direct_oauth' || obj.session.mode === 'demo'
            ? obj.session.mode
            : mode,
        loggedInAt: typeof obj.session.loggedInAt === 'number' ? obj.session.loggedInAt : Date.now(),
        expiresAt: typeof obj.session.expiresAt === 'number' ? obj.session.expiresAt : undefined,
      };
      if (session.expiresAt && session.expiresAt <= Date.now()) {
        session = null;
      }
    }
  }

  return {
    version: 1,
    config,
    session,
  };
}

export async function loadWechatAuthState(): Promise<WechatAuthPersistedState> {
  if (isTauriRuntime()) {
    try {
      const jsonStr = await invoke<string>('load_wechat_auth_state');
      if (!jsonStr || jsonStr.trim() === '{}' || jsonStr.trim() === '') {
        return createDefaultWechatAuthState();
      }
      return normalizeWechatAuthState(JSON.parse(jsonStr));
    } catch {
      return createDefaultWechatAuthState();
    }
  }

  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return createDefaultWechatAuthState();
    return normalizeWechatAuthState(JSON.parse(raw));
  } catch {
    return createDefaultWechatAuthState();
  }
}

export async function saveWechatAuthState(state: WechatAuthPersistedState): Promise<void> {
  const normalized = normalizeWechatAuthState(state);
  const serialized = JSON.stringify(normalized, null, 2);
  if (isTauriRuntime()) {
    await invoke<string>('save_wechat_auth_state', { stateJson: serialized });
    return;
  }
  window.localStorage.setItem(LOCAL_STORAGE_KEY, serialized);
}

export function generateOAuthState(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `tw_${ts}_${rand}`;
}

export function buildWechatQrConnectUrl(appId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    appid: appId.trim(),
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'snsapi_login',
    state,
  });
  return `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}#wechat_redirect`;
}

export function maskOpenId(openId: string): string {
  const trimmed = openId.trim();
  if (trimmed.length <= 8) return trimmed;
  return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`;
}

export function normalizeBackendBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export function validateWechatAuthConfig(config: WechatAuthConfig): string | null {
  if (config.mode === 'backend') {
    const base = normalizeBackendBaseUrl(config.backendBaseUrl);
    if (!base) {
      return '请填写后端 OAuth 服务地址（例如 https://api.example.com）';
    }
    if (!base.startsWith('https://') && !base.startsWith('http://')) {
      return '后端服务地址需以 http:// 或 https:// 开头';
    }
    return null;
  }
  if (config.mode === 'direct_oauth') {
    if (!config.appId.trim()) {
      return '请填写微信开放平台网站应用的 AppID';
    }
    if (!config.appSecret.trim()) {
      return '直连模式需要填写 AppSecret 用于本地换取用户信息（生产环境建议使用后端 OAuth 模式）';
    }
    return null;
  }
  return null;
}

export async function startWechatLoginSession(config: WechatAuthConfig): Promise<WechatQrSession> {
  const err = validateWechatAuthConfig(config);
  if (err) {
    throw new Error(err);
  }

  const now = Date.now();
  if (config.mode === 'backend') {
    const base = normalizeBackendBaseUrl(config.backendBaseUrl);
    const resp = await fetch(`${base}/auth/wechat/qrcode`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) {
      throw new Error(`获取微信登录二维码失败 (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as {
      state?: string;
      qrUrl?: string;
      expiresInSec?: number;
    };
    if (!data.state || !data.qrUrl) {
      throw new Error('后端返回的二维码数据缺少 state 或 qrUrl 字段');
    }
    const expiresInSec = typeof data.expiresInSec === 'number' && data.expiresInSec > 0 ? data.expiresInSec : 180;
    return {
      state: data.state,
      qrUrl: data.qrUrl,
      expiresAt: now + expiresInSec * 1000,
      mode: 'backend',
    };
  }

  if (config.mode === 'direct_oauth') {
    if (!isTauriRuntime()) {
      throw new Error('微信开放平台直连回调模式仅支持在 Tauri 桌面客户端中运行');
    }
    const state = generateOAuthState();
    const port = await invoke<number>('start_wechat_oauth_listener', { expectedState: state });
    const redirectUri = `http://127.0.0.1:${port}/wechat/callback`;
    const qrUrl = buildWechatQrConnectUrl(config.appId, redirectUri, state);
    return {
      state,
      qrUrl,
      expiresAt: now + 180 * 1000,
      mode: 'direct_oauth',
      listenerPort: port,
    };
  }

  // demo 模式
  const state = generateOAuthState();
  return {
    state,
    qrUrl: `https://tapwave.studio/auth/wechat/demo?state=${encodeURIComponent(state)}`,
    expiresAt: now + 180 * 1000,
    mode: 'demo',
  };
}

export async function pollWechatLoginStatus(
  config: WechatAuthConfig,
  qrSession: WechatQrSession,
): Promise<WechatLoginPollResult> {
  if (Date.now() >= qrSession.expiresAt) {
    return { status: 'expired', error: '二维码已过期，请点击刷新' };
  }

  if (qrSession.mode === 'backend') {
    const base = normalizeBackendBaseUrl(config.backendBaseUrl);
    const resp = await fetch(`${base}/auth/wechat/status?state=${encodeURIComponent(qrSession.state)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) {
      return { status: 'error', error: `查询扫码状态失败 (HTTP ${resp.status})` };
    }
    const data = (await resp.json()) as {
      status?: WechatLoginPollStatus;
      token?: string;
      user?: WechatUserProfile;
      expiresInSec?: number;
      error?: string;
    };
    const status = data.status || 'pending';
    if (status === 'success' && data.user?.openId) {
      const now = Date.now();
      return {
        status: 'success',
        session: {
          user: data.user,
          token: data.token,
          mode: 'backend',
          loggedInAt: now,
          expiresAt: typeof data.expiresInSec === 'number' ? now + data.expiresInSec * 1000 : undefined,
        },
      };
    }
    return {
      status,
      error: data.error,
    };
  }

  if (qrSession.mode === 'direct_oauth') {
    const cb = await invoke<TauriCallbackStatus | null>('poll_wechat_oauth_callback');
    if (!cb || cb.status === 'pending') {
      return { status: 'pending' };
    }
    if (cb.status === 'timeout') {
      return { status: 'expired', error: cb.error || '微信扫码授权超时' };
    }
    if (cb.status === 'cancelled' || cb.status === 'error') {
      return { status: 'error', error: cb.error || '微信授权未完成' };
    }
    if (cb.status === 'success' && cb.code) {
      const user = await invoke<WechatUserProfile>('exchange_wechat_oauth_code', {
        appId: config.appId,
        appSecret: config.appSecret,
        code: cb.code,
      });
      return {
        status: 'success',
        session: {
          user,
          mode: 'direct_oauth',
          loggedInAt: Date.now(),
        },
      };
    }
  }

  return { status: 'pending' };
}

export function createDemoWechatSession(nickname = '点波播客主理人'): WechatAuthSession {
  const now = Date.now();
  return {
    user: {
      openId: `oDemo_TapWave_${now.toString(36).slice(-6)}`,
      unionId: 'uDemo_TapWave_Studio',
      nickname,
      avatarUrl: '',
      province: '上海',
      city: '徐汇',
      country: '中国',
    },
    token: `demo_token_${now.toString(36)}`,
    mode: 'demo',
    loggedInAt: now,
    expiresAt: now + 7 * 24 * 3600 * 1000,
  };
}

export async function openWechatExternalBrowser(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function cancelWechatLoginSession(mode: WechatAuthMode): Promise<void> {
  if (mode === 'direct_oauth' && isTauriRuntime()) {
    try {
      await invoke('stop_wechat_oauth_listener');
    } catch {
      // ignore
    }
  }
}
