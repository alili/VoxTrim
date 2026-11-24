import { describe, expect, it } from 'vitest';
import {
  buildWechatQrConnectUrl,
  createDemoWechatSession,
  maskOpenId,
  normalizeWechatAuthState,
  pollWechatLoginStatus,
  startWechatLoginSession,
  validateWechatAuthConfig,
} from '../engine/wechatAuth';

describe('wechatAuth engine', () => {
  it('normalizes invalid or expired persisted state safely', () => {
    const fallback = normalizeWechatAuthState(null);
    expect(fallback.version).toBe(1);
    expect(fallback.config.mode).toBe('demo');
    expect(fallback.session).toBeNull();

    const expired = normalizeWechatAuthState({
      version: 1,
      config: { mode: 'backend', backendBaseUrl: ' https://api.tapwave.test/ ' },
      session: {
        user: { openId: 'o1234567890', nickname: '测试号', avatarUrl: '' },
        mode: 'backend',
        loggedInAt: 1000,
        expiresAt: Date.now() - 1000,
      },
    });
    expect(expired.config.mode).toBe('backend');
    expect(expired.config.backendBaseUrl).toBe('https://api.tapwave.test/');
    expect(expired.session).toBeNull();

    const valid = normalizeWechatAuthState({
      version: 1,
      config: { mode: 'demo' },
      session: {
        user: { openId: 'o1234567890', nickname: '主播A', avatarUrl: '' },
        mode: 'demo',
        loggedInAt: 1000,
        expiresAt: Date.now() + 60_000,
      },
    });
    expect(valid.session?.user.nickname).toBe('主播A');
  });

  it('validates config by mode', () => {
    expect(
      validateWechatAuthConfig({
        mode: 'demo',
        backendBaseUrl: '',
        appId: '',
        appSecret: '',
      }),
    ).toBeNull();

    expect(
      validateWechatAuthConfig({
        mode: 'backend',
        backendBaseUrl: '',
        appId: '',
        appSecret: '',
      }),
    ).toContain('后端 OAuth 服务地址');

    expect(
      validateWechatAuthConfig({
        mode: 'backend',
        backendBaseUrl: 'ftp://invalid',
        appId: '',
        appSecret: '',
      }),
    ).toContain('http://');

    expect(
      validateWechatAuthConfig({
        mode: 'backend',
        backendBaseUrl: 'https://auth.tapwave.cn',
        appId: '',
        appSecret: '',
      }),
    ).toBeNull();

    expect(
      validateWechatAuthConfig({
        mode: 'direct_oauth',
        backendBaseUrl: '',
        appId: '',
        appSecret: '',
      }),
    ).toContain('AppID');
  });

  it('builds valid WeChat qrconnect URL and masks openId', () => {
    const url = buildWechatQrConnectUrl(
      'wx1234567890',
      'http://127.0.0.1:54321/wechat/callback',
      'tw_state_1',
    );
    expect(url).toContain('https://open.weixin.qq.com/connect/qrconnect?');
    expect(url).toContain('appid=wx1234567890');
    expect(url).toContain('scope=snsapi_login');
    expect(url).toContain('state=tw_state_1');
    expect(url.endsWith('#wechat_redirect')).toBe(true);

    expect(maskOpenId('o6_bmjrPTlm6_2sgVt7hMZOPfL2M')).toBe('o6_bmj****fL2M');
    expect(maskOpenId('short')).toBe('short');
  });

  it('starts demo login session and detects expired QR session', async () => {
    const qr = await startWechatLoginSession({
      mode: 'demo',
      backendBaseUrl: '',
      appId: '',
      appSecret: '',
    });
    expect(qr.mode).toBe('demo');
    expect(qr.qrUrl).toContain(encodeURIComponent(qr.state));

    const expiredPoll = await pollWechatLoginStatus(
      { mode: 'demo', backendBaseUrl: '', appId: '', appSecret: '' },
      { ...qr, expiresAt: Date.now() - 1 },
    );
    expect(expiredPoll.status).toBe('expired');

    const demoSession = createDemoWechatSession('点波测试用户');
    expect(demoSession.user.nickname).toBe('点波测试用户');
    expect(demoSession.mode).toBe('demo');
  });
});
