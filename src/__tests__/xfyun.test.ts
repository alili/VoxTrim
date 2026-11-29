import { describe, expect, it, vi } from 'vitest';
import {
  buildUserVoiceprintGroupId,
  buildXfyunIatAuth,
  buildXfyunSignedUrl,
  callXfyunVoiceprint,
  ensureXfyunVoiceprintGroup,
  extractVoiceprintScoreList,
  generateVoiceprintFeatureId,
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

  it('generates valid groupId and featureId within xfyun limits', async () => {
    const g1 = await buildUserVoiceprintGroupId('user_1234567890');
    const g2 = await buildUserVoiceprintGroupId('user_1234567890');
    const g3 = await buildUserVoiceprintGroupId('user_other');
    expect(g1).toBe(g2);
    expect(g1).not.toBe(g3);
    expect(g1.length).toBeLessThanOrEqual(32);
    expect(g1).toMatch(/^[a-z0-9_]+$/);

    const fid = generateVoiceprintFeatureId();
    expect(fid.length).toBeLessThanOrEqual(32);
    expect(fid).toMatch(/^vp_[0-9a-f]{12}$/);
  });

  it('handles deleteFeature payload and ensureXfyunVoiceprintGroup idempotency', async () => {
    const creds = {
      appId: 'be1d3133',
      apiKey: 'test_api_key',
      apiSecret: 'test_api_secret',
    };
    const funcs: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        parameter?: { s782b4996?: { func?: string } };
      };
      const fn = body.parameter?.s782b4996?.func || '';
      funcs.push(fn);
      if (fn === 'createGroup') {
        return new Response(
          JSON.stringify({ header: { code: 10114, message: 'group already exists', sid: 's1' } }),
          { status: 200 }
        );
      }
      if (fn === 'queryFeatureList') {
        const resB64 = btoa(JSON.stringify({ featureList: [] }));
        return new Response(
          JSON.stringify({
            header: { code: 0, sid: 's2' },
            payload: { queryFeatureListRes: { text: resB64 } },
          }),
          { status: 200 }
        );
      }
      const resB64 = btoa(JSON.stringify({ featureId: 'vp_123' }));
      return new Response(
        JSON.stringify({
          header: { code: 0, sid: 's3' },
          payload: { [`${fn}Res`]: { text: resB64 } },
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await ensureXfyunVoiceprintGroup(creds, 'vt_u_1234567890abcdef');
      expect(funcs).toEqual(['createGroup', 'queryFeatureList']);

      const delRes = await callXfyunVoiceprint(creds, {
        func: 'deleteFeature',
        groupId: 'vt_u_1234567890abcdef',
        featureId: 'vp_123',
      });
      expect(delRes.ok).toBe(true);
      expect(delRes.func).toBe('deleteFeature');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('extracts and sorts voiceprint scoreList descending', () => {
    const sorted = extractVoiceprintScoreList({
      scoreList: [
        { featureId: 'vp_a', featureInfo: 'A', score: 0.41 },
        { featureId: 'vp_b', featureInfo: 'B', score: 0.91 },
        { featureId: 'vp_c', featureInfo: 'C', score: 0.72 },
      ],
    });
    expect(sorted.map((s) => s.featureId)).toEqual(['vp_b', 'vp_c', 'vp_a']);
    expect(sorted[0].score).toBe(0.91);
  });
});
