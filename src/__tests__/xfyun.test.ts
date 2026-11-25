import { describe, expect, it } from 'vitest';
import {
  buildXfyunIatAuth,
  buildXfyunSignedUrl,
  isXfyunConfigured,
  resolveXfyunCredentials,
} from '../../cloud-web/functions/api/_lib/xfyun';
import {
  buildAsrConfigFromPlatform,
  createDefaultAiPlatformConfig,
  isFeatureUsingProvider,
  toggleFeatureForProvider,
} from '../engine/aiPlatformConfig';

describe('iFLYTEK (xfyun) backend helpers & frontend routing', () => {
  it('validates isXfyunConfigured and resolveXfyunCredentials', () => {
    const env = {
      XFYUN_APP_ID: 'be1d3133',
      XFYUN_API_KEY: 'test_api_key',
      XFYUN_API_SECRET: 'test_api_secret',
    };
    expect(isXfyunConfigured(env)).toBe(true);
    expect(isXfyunConfigured({ ...env, XFYUN_APP_ID: '' })).toBe(false);
    expect(resolveXfyunCredentials(env)).toEqual({
      appId: 'be1d3133',
      apiKey: 'test_api_key',
      apiSecret: 'test_api_secret',
    });
  });

  it('builds a valid HMAC-SHA256 signed wss URL for iFLYTEK IAT', async () => {
    const urlStr = await buildXfyunSignedUrl({
      protocol: 'wss',
      host: 'iat-api.xfyun.cn',
      path: '/v2/iat',
      method: 'GET',
      apiKey: 'test_api_key',
      apiSecret: 'test_api_secret',
      date: 'Wed, 25 Nov 2026 14:00:00 GMT',
    });
    const parsed = new URL(urlStr);
    expect(parsed.protocol).toBe('wss:');
    expect(parsed.hostname).toBe('iat-api.xfyun.cn');
    expect(parsed.pathname).toBe('/v2/iat');
    expect(parsed.searchParams.get('host')).toBe('iat-api.xfyun.cn');
    expect(parsed.searchParams.get('date')).toBe('Wed, 25 Nov 2026 14:00:00 GMT');
    const authB64 = parsed.searchParams.get('authorization') || '';
    const authDecoded = atob(authB64);
    expect(authDecoded).toContain('api_key="test_api_key"');
    expect(authDecoded).toContain('algorithm="hmac-sha256"');
    expect(authDecoded).toContain('headers="host date request-line"');

    const iatAuth = await buildXfyunIatAuth({
      appId: 'be1d3133',
      apiKey: 'test_api_key',
      apiSecret: 'test_api_secret',
    });
    expect(iatAuth.appId).toBe('be1d3133');
    expect(iatAuth.wsUrl.startsWith('wss://iat-api.xfyun.cn/v2/iat?')).toBe(true);
    expect(iatAuth.expiresInSec).toBe(240);
  });

  it('supports switching asr_transcribe and speaker_separation to xfyun', () => {
    let cfg = createDefaultAiPlatformConfig();
    cfg = toggleFeatureForProvider(cfg, 'asr_transcribe', 'xfyun');
    expect(cfg.routing.asrProvider).toBe('xfyun');
    expect(isFeatureUsingProvider(cfg, 'asr_transcribe', 'xfyun')).toBe(true);
    expect(isFeatureUsingProvider(cfg, 'speaker_separation', 'xfyun')).toBe(true);

    const asrCfg = buildAsrConfigFromPlatform(cfg);
    expect(asrCfg.provider).toBe('xfyun');
    expect(asrCfg.xfyunAccent).toBe('mandarin');
  });
});
