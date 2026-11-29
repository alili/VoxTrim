export interface XfyunEnv {
  XFYUN_APP_ID?: string;
  XFYUN_API_KEY?: string;
  XFYUN_API_SECRET?: string;
}

export interface XfyunCredentials {
  appId: string;
  apiKey: string;
  apiSecret: string;
}

export type XfyunVoiceprintFunc =
  | 'createGroup'
  | 'deleteGroup'
  | 'createFeature'
  | 'updateFeature'
  | 'deleteFeature'
  | 'queryFeatureList'
  | 'searchFea'
  | 'searchScoreFea';

export interface XfyunVoiceprintParams {
  func: XfyunVoiceprintFunc;
  groupId: string;
  groupName?: string;
  groupInfo?: string;
  featureId?: string;
  featureInfo?: string;
  dstFeatureId?: string;
  topK?: number;
  audioBase64?: string;
  encoding?: string;
  sampleRate?: number;
  channels?: number;
  bitDepth?: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function resolveXfyunCredentials(
  env: XfyunEnv,
  keyRow?: { api_key?: string | null; extra_json?: string | null } | null
): XfyunCredentials | null {
  let extra: Record<string, string> = {};
  if (keyRow?.extra_json) {
    try {
      const parsed = JSON.parse(String(keyRow.extra_json));
      if (parsed && typeof parsed === 'object') {
        extra = parsed as Record<string, string>;
      }
    } catch {
      extra = {};
    }
  }
  const appId = String(extra.appId || extra.xfyunAppId || env.XFYUN_APP_ID || '').trim();
  const apiKey = String(keyRow?.api_key || extra.apiKey || extra.xfyunApiKey || env.XFYUN_API_KEY || '').trim();
  const apiSecret = String(extra.apiSecret || extra.xfyunApiSecret || env.XFYUN_API_SECRET || '').trim();

  if (!appId || !apiKey || !apiSecret) {
    return null;
  }
  return { appId, apiKey, apiSecret };
}

export function isXfyunConfigured(env: XfyunEnv): boolean {
  return Boolean(
    env.XFYUN_APP_ID?.trim() &&
      env.XFYUN_API_KEY?.trim() &&
      env.XFYUN_API_SECRET?.trim()
  );
}

export async function buildXfyunSignedUrl(params: {
  protocol: 'wss' | 'https';
  host: string;
  path: string;
  method: 'GET' | 'POST';
  apiKey: string;
  apiSecret: string;
  date?: string;
}): Promise<string> {
  const date = params.date || new Date().toUTCString();
  const signatureOrigin = `host: ${params.host}\ndate: ${date}\n${params.method} ${params.path} HTTP/1.1`;

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(params.apiSecret.trim()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    encoder.encode(signatureOrigin)
  );
  const signature = bytesToBase64(new Uint8Array(signatureBuffer));
  const authorizationOrigin = `api_key="${params.apiKey.trim()}", algorithm="hmac-sha256", headers="host date request-line", signature="${signature}"`;
  const authorization = bytesToBase64(encoder.encode(authorizationOrigin));

  const query = new URLSearchParams({
    authorization,
    date,
    host: params.host,
  });
  return `${params.protocol}://${params.host}${params.path}?${query.toString()}`;
}

export async function buildXfyunIatAuth(creds: XfyunCredentials): Promise<{
  appId: string;
  wsUrl: string;
  expiresInSec: number;
}> {
  const wsUrl = await buildXfyunSignedUrl({
    protocol: 'wss',
    host: 'iat-api.xfyun.cn',
    path: '/v2/iat',
    method: 'GET',
    apiKey: creds.apiKey,
    apiSecret: creds.apiSecret,
  });
  return {
    appId: creds.appId,
    wsUrl,
    expiresInSec: 240,
  };
}

export async function callXfyunVoiceprint(
  creds: XfyunCredentials,
  params: XfyunVoiceprintParams
): Promise<{
  ok: boolean;
  sid: string;
  func: XfyunVoiceprintFunc;
  rawHeader: Record<string, unknown>;
  result: unknown;
}> {
  const signedUrl = await buildXfyunSignedUrl({
    protocol: 'https',
    host: 'api.xf-yun.com',
    path: '/v1/private/s782b4996',
    method: 'POST',
    apiKey: creds.apiKey,
    apiSecret: creds.apiSecret,
  });

  const s782Param: Record<string, unknown> = {
    func: params.func,
    groupId: params.groupId,
  };

  if (params.groupName) s782Param.groupName = params.groupName;
  if (params.groupInfo) s782Param.groupInfo = params.groupInfo;
  if (params.featureId) s782Param.featureId = params.featureId;
  if (params.featureInfo) s782Param.featureInfo = params.featureInfo;
  if (params.dstFeatureId) s782Param.dstFeatureId = params.dstFeatureId;
  if (typeof params.topK === 'number') {
    s782Param.topK = Math.max(1, Math.min(10, Math.round(params.topK)));
  }

  const resFormat = {
    encoding: 'utf8',
    compress: 'raw',
    format: 'json',
  };
  s782Param[`${params.func}Res`] = resFormat;

  const requestBody: Record<string, unknown> = {
    header: {
      app_id: creds.appId,
      status: 3,
    },
    parameter: {
      s782b4996: s782Param,
    },
  };

  const needsAudio =
    params.func === 'createFeature' ||
    params.func === 'updateFeature' ||
    params.func === 'searchFea' ||
    params.func === 'searchScoreFea';

  if (needsAudio) {
    if (!params.audioBase64?.trim()) {
      throw new Error(`讯飞声纹 ${params.func} 缺少 audioBase64 音频数据`);
    }
    requestBody.payload = {
      resource: {
        encoding: params.encoding || 'raw',
        sample_rate: params.sampleRate || 16000,
        channels: params.channels || 1,
        bit_depth: params.bitDepth || 16,
        status: 3,
        audio: params.audioBase64.trim(),
      },
    };
  }

  const resp = await fetch(signedUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(requestBody),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    header?: Record<string, unknown>;
    payload?: Record<string, { text?: string }>;
  };

  const rawHeader = data.header || {};
  const code = Number(rawHeader.code ?? -1);
  if (!resp.ok || code !== 0) {
    const msg = String(rawHeader.message || `HTTP ${resp.status}`);
    throw new Error(`讯飞声纹接口失败 (code=${code}): ${msg}`);
  }

  const resKey = `${params.func}Res`;
  const resTextB64 = data.payload?.[resKey]?.text;
  let parsedResult: unknown = {};
  if (resTextB64) {
    try {
      const decodedStr = decoder.decode(base64ToBytes(resTextB64));
      parsedResult = JSON.parse(decodedStr);
    } catch {
      parsedResult = resTextB64;
    }
  }

  return {
    ok: true,
    sid: String(rawHeader.sid || ''),
    func: params.func,
    rawHeader,
    result: parsedResult,
  };
}

export async function buildUserVoiceprintGroupId(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(userId.trim()));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `vt_u_${hex}`;
}

export function generateVoiceprintFeatureId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `vp_${hex}`;
}

export async function ensureXfyunVoiceprintGroup(
  creds: XfyunCredentials,
  groupId: string,
  groupName = 'VoxTrim Speakers',
  groupInfo = 'Persistent speaker voiceprints'
): Promise<void> {
  try {
    await callXfyunVoiceprint(creds, {
      func: 'createGroup',
      groupId,
      groupName: groupName.slice(0, 64),
      groupInfo: groupInfo.slice(0, 128),
    });
  } catch (createErr) {
    try {
      await callXfyunVoiceprint(creds, {
        func: 'queryFeatureList',
        groupId,
      });
    } catch {
      throw createErr;
    }
  }
}

export function extractVoiceprintScoreList(
  result: unknown
): Array<{ featureId: string; featureInfo: string; score: number }> {
  if (!result || typeof result !== 'object') return [];
  const rawList = (result as { scoreList?: unknown }).scoreList;
  if (!Array.isArray(rawList)) return [];
  const items: Array<{ featureId: string; featureInfo: string; score: number }> = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const featureId = String(obj.featureId || '').trim();
    if (!featureId) continue;
    const scoreNum = Number(obj.score);
    items.push({
      featureId,
      featureInfo: String(obj.featureInfo || '').trim(),
      score: Number.isFinite(scoreNum) ? scoreNum : 0,
    });
  }
  items.sort((a, b) => b.score - a.score);
  return items;
}
