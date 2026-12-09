import { ENABLE_WECHAT_AUTH_FEATURE } from './wechatAuth';

export type CloudShareAccessMode = 'public' | 'login' | 'password';

export interface CloudShareRecord {
  shareId: string;
  editorToken: string;
  shareUrl: string;
  updatedAt: string;
  requireWechatAuth?: boolean;
  accessMode?: CloudShareAccessMode;
}

export interface ShareAccessRequestDto {
  id: string;
  shareId: string;
  visitorOpenId: string;
  visitorNickname: string;
  visitorAvatar: string;
  status: 'pending' | 'approved' | 'rejected';
  canEdit: boolean;
  requestedAt: string;
  decidedAt: string;
}

export interface CloudCommentDto {
  id: string;
  shareId: string;
  authorName: string;
  authorAvatar: string;
  authorColor: string;
  noteType: 'comment' | 'cut' | 'typo' | 'highlight';
  targetParagraphId: string;
  targetQuote: string;
  startSec: number;
  endSec: number;
  content: string;
  source: 'web' | 'desktop';
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiTelemetryEvent {
  projectName?: string;
  feature:
    | 'episode_plan_generate'
    | 'asr_transcribe'
    | 'speaker_separation'
    | 'live_asr'
    | 'live_correction'
    | 'transcript_optimize'
    | 'live_insight'
    | 'live_summary'
    | 'live_minutes'
    | 'transcript_analysis'
    | 'shownotes_generate'
    | 'live_speaker_analysis'
    | 'transcript_optimize';
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  audioDurationSec?: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string;
}

export const DEFAULT_CLOUD_WEB_URL = 'https://voxtrim.pages.dev';

const CLOUD_URL_STORAGE_KEY = 'tapwave_cloud_web_url';
const CLIENT_ID_STORAGE_KEY = 'tapwave_cloud_client_id';
const SHARE_MAP_STORAGE_KEY = 'tapwave_cloud_share_map_v1';

export function getCloudBaseUrl(): string {
  try {
    const saved = localStorage.getItem(CLOUD_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CLOUD_WEB_URL;
  return envUrl ? envUrl.trim().replace(/\/+$/, '') : DEFAULT_CLOUD_WEB_URL;
}

export function setCloudBaseUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(CLOUD_URL_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(CLOUD_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function getOrCreateCloudClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (!id) {
      id = `tw-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return 'tw-desktop';
  }
}

export function getSavedShareRecord(projectKey: string): CloudShareRecord | null {
  try {
    const raw = localStorage.getItem(SHARE_MAP_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, CloudShareRecord>;
    return map[projectKey] || null;
  } catch {
    return null;
  }
}

function saveShareRecord(projectKey: string, record: CloudShareRecord): void {
  try {
    const raw = localStorage.getItem(SHARE_MAP_STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, CloudShareRecord>) : {};
    map[projectKey] = record;
    localStorage.setItem(SHARE_MAP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export async function testCloudConnection(baseUrl?: string): Promise<{ ok: boolean; d1Bound?: boolean; message?: string }> {
  const target = (baseUrl ?? getCloudBaseUrl()).replace(/\/+$/, '');
  if (!target) {
    return { ok: false, message: '请先填写云端服务地址（例如 https://your-site.pages.dev）' };
  }
  try {
    const resp = await fetch(`${target}/api/health`);
    if (!resp.ok) {
      return { ok: false, message: `连接失败 (HTTP ${resp.status})` };
    }
    const data = (await resp.json()) as { ok?: boolean; d1Bound?: boolean };
    return { ok: Boolean(data.ok), d1Bound: data.d1Bound };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '网络请求失败' };
  }
}

export async function shareTranscriptToCloud(params: {
  projectKey: string;
  title: string;
  subtitle?: string;
  projectName?: string;
  ownerOpenId?: string;
  ownerNickname?: string;
  requireWechatAuth?: boolean;
  accessMode?: CloudShareAccessMode;
  accessPassword?: string;
  speakers: Array<{ id: string; name: string; color: string; role?: string }>;
  sections: unknown[];
  totalDurationSec: number;
  wordCount: number;
  initialComments?: Array<{
    id: string;
    authorName: string;
    authorAvatar: string;
    authorColor: string;
    noteType?: 'comment' | 'cut' | 'typo' | 'highlight';
    targetParagraphId: string;
    targetQuote: string;
    startSec?: number;
    endSec?: number;
    content: string;
    resolved: boolean;
  }>;
}): Promise<CloudShareRecord> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址，请先填写 Cloudflare Pages 部署地址');
  }

  const existing = getSavedShareRecord(params.projectKey);
  const requireWechatAuth = params.requireWechatAuth ?? ENABLE_WECHAT_AUTH_FEATURE;
  const accessMode: CloudShareAccessMode = params.accessMode ?? existing?.accessMode ?? 'public';
  const resp = await fetch(`${baseUrl}/api/shares`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shareId: existing?.shareId,
      editorToken: existing?.editorToken,
      ownerOpenId: params.ownerOpenId || '',
      ownerNickname: params.ownerNickname || '',
      requireWechatAuth,
      accessMode,
      accessPassword: params.accessPassword || '',
      title: params.title,
      subtitle: params.subtitle || '',
      projectName: params.projectName || params.title,
      speakers: params.speakers,
      sections: params.sections,
      totalDurationSec: params.totalDurationSec,
      wordCount: params.wordCount,
      initialComments: params.initialComments || [],
    }),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    shareId?: string;
    editorToken?: string;
    sharePath?: string;
    accessMode?: CloudShareAccessMode;
    updatedAt?: string;
    error?: string;
  };

  if (!resp.ok || !data.shareId || !data.editorToken) {
    throw new Error(data.error || `分享失败 (HTTP ${resp.status})`);
  }

  const record: CloudShareRecord = {
    shareId: data.shareId,
    editorToken: data.editorToken,
    shareUrl: `${baseUrl}${data.sharePath || `/s/${data.shareId}`}`,
    updatedAt: data.updatedAt || new Date().toISOString(),
    requireWechatAuth,
    accessMode: data.accessMode || accessMode,
  };
  saveShareRecord(params.projectKey, record);
  return record;
}

export async function fetchShareAccessRequests(projectKey: string): Promise<ShareAccessRequestDto[]> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const existing = getSavedShareRecord(projectKey);
  if (!existing) {
    return [];
  }

  const resp = await fetch(
    `${baseUrl}/api/shares/${encodeURIComponent(existing.shareId)}/access-requests?editorToken=${encodeURIComponent(existing.editorToken)}`
  );
  const data = (await resp.json().catch(() => ({}))) as {
    requests?: ShareAccessRequestDto[];
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || `获取微信授权列表失败 (HTTP ${resp.status})`);
  }
  return data.requests || [];
}

export async function decideShareAccessRequest(params: {
  projectKey: string;
  visitorOpenId: string;
  status: 'approved' | 'rejected';
  canEdit?: boolean;
}): Promise<void> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const existing = getSavedShareRecord(params.projectKey);
  if (!existing) {
    throw new Error('当前文稿尚未分享到云端');
  }

  const resp = await fetch(
    `${baseUrl}/api/shares/${encodeURIComponent(existing.shareId)}/access-decide`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        editorToken: existing.editorToken,
        visitorOpenId: params.visitorOpenId,
        status: params.status,
        canEdit: params.canEdit !== false,
      }),
    }
  );
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `更新授权状态失败 (HTTP ${resp.status})`);
  }
}

export async function syncCommentsFromCloud(projectKey: string): Promise<{
  shareId: string;
  updatedAt?: string;
  sections?: unknown[];
  comments: CloudCommentDto[];
}> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const existing = getSavedShareRecord(projectKey);
  if (!existing) {
    throw new Error('当前文稿尚未分享到云端，请先点击「分享文稿」');
  }

  const resp = await fetch(
    `${baseUrl}/api/shares/${encodeURIComponent(existing.shareId)}/sync?editorToken=${encodeURIComponent(existing.editorToken)}`
  );
  const data = (await resp.json().catch(() => ({}))) as {
    updatedAt?: string;
    sections?: unknown[];
    comments?: CloudCommentDto[];
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || `同步备注失败 (HTTP ${resp.status})`);
  }
  return {
    shareId: existing.shareId,
    updatedAt: data.updatedAt,
    sections: data.sections,
    comments: data.comments || [],
  };
}

export async function resolveCloudComment(
  projectKey: string,
  commentId: string,
  resolved: boolean
): Promise<void> {
  const baseUrl = getCloudBaseUrl();
  const existing = getSavedShareRecord(projectKey);
  if (!baseUrl || !existing) return;

  await fetch(
    `${baseUrl}/api/shares/${encodeURIComponent(existing.shareId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolved }),
    }
  ).catch(() => {});
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 2.2));
}

export function reportAiTelemetry(event: AiTelemetryEvent): void {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) return;

  const payload = {
    ...event,
    clientId: getOrCreateCloudClientId(),
  };

  void fetch(`${baseUrl}/api/telemetry/ai`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => {
    // 遥测上报静默失败，绝不干扰正常剪辑流程
  });
}

export async function shareEpisodeOutlineToCloud(params: {
  planId: string;
  title: string;
  subtitle?: string;
  speakers: Array<{ id: string; name: string; color: string; role?: string }>;
  sections: unknown[];
}): Promise<CloudShareRecord> {
  return shareTranscriptToCloud({
    projectKey: `plan_outline_${params.planId}`,
    title: params.title,
    subtitle: params.subtitle || '嘉宾录制大纲（可直接在网页批注反馈）',
    projectName: params.title,
    requireWechatAuth: false,
    speakers: params.speakers,
    sections: params.sections,
    totalDurationSec: 0,
    wordCount: 0,
  });
}

export async function fetchPlanningStudioFromCloud(token: string): Promise<{
  state: unknown | null;
  updatedAt: string | null;
}> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const resp = await fetch(`${baseUrl}/api/planning/studio`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = (await resp.json().catch(() => ({}))) as {
    state?: unknown | null;
    updatedAt?: string | null;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || `拉取云端节目规划失败 (HTTP ${resp.status})`);
  }
  return {
    state: data.state ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function compactPlanningStudioForCloud(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const raw = JSON.stringify({ state });
  // Cloudflare D1 单条 SQL 参数上限约 1MB，预留安全余量
  if (raw.length <= 850_000) return state;

  const clone = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;

  // 1. 优先裁剪往期节目的富文本 HTML 与过长摘要
  const trimEpisodes = (eps: unknown) => {
    if (!Array.isArray(eps)) return;
    for (const ep of eps) {
      if (ep && typeof ep === 'object') {
        const item = ep as Record<string, unknown>;
        if (typeof item.descriptionHtml === 'string' && item.descriptionHtml.length > 300) {
          delete item.descriptionHtml;
        }
        if (typeof item.summary === 'string' && item.summary.length > 400) {
          item.summary = `${item.summary.slice(0, 400)}…`;
        }
      }
    }
  };
  trimEpisodes(clone.pastEpisodes);
  if (Array.isArray(clone.shows)) {
    for (const s of clone.shows) {
      if (s && typeof s === 'object') {
        trimEpisodes((s as Record<string, unknown>).pastEpisodes);
      }
    }
  }
  if (JSON.stringify({ state: clone }).length <= 850_000) return clone;

  // 2. 若仍超限，清理单张超过 120KB 的内嵌 base64 大图，确保嘉宾库主体数据可正常同步
  const stripLargeDataUrl = (obj: Record<string, unknown>, key: string) => {
    const val = obj[key];
    if (typeof val === 'string' && val.startsWith('data:image/') && val.length > 120_000) {
      obj[key] = '';
    }
  };
  if (Array.isArray(clone.people)) {
    for (const p of clone.people) {
      if (p && typeof p === 'object') {
        stripLargeDataUrl(p as Record<string, unknown>, 'posterUrl');
        stripLargeDataUrl(p as Record<string, unknown>, 'avatarUrl');
      }
    }
  }
  if (Array.isArray(clone.shows)) {
    for (const s of clone.shows) {
      if (s && typeof s === 'object') {
        stripLargeDataUrl(s as Record<string, unknown>, 'coverUrl');
      }
    }
  }
  return clone;
}

export async function savePlanningStudioToCloud(
  token: string,
  state: unknown
): Promise<{ updatedAt: string }> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const safeState = compactPlanningStudioForCloud(state);
  const resp = await fetch(`${baseUrl}/api/planning/studio`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ state: safeState }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    updatedAt?: string;
    error?: string;
  };
  if (!resp.ok) {
    if (resp.status === 401) {
      throw new Error(data.error || '登录凭证已过期，请重新登录声裁账号');
    }
    throw new Error(data.error || `保存节目规划到云端失败 (HTTP ${resp.status})`);
  }
  return {
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}

async function compressImageFileToBlob(
  file: File,
  maxDim = 1200,
  quality = 0.84
): Promise<{ blob: Blob; mimeType: string; fileName: string }> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return { blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' };
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('读取本地图片失败'));
    reader.readAsDataURL(file);
  });
  if (!dataUrl) {
    return { blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' };
  }
  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' });
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(
          (blob) => {
            if (blob && blob.size > 0) {
              resolve({ blob, mimeType: 'image/jpeg', fileName: 'upload.jpg' });
            } else {
              resolve({ blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' });
            }
          },
          'image/jpeg',
          quality
        );
      } catch {
        resolve({ blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' });
      }
    };
    img.onerror = () =>
      resolve({ blob: file, mimeType: file.type || 'image/jpeg', fileName: file.name || 'image.jpg' });
    img.src = dataUrl;
  });
}

/**
 * 将本地图片压缩并上传到云端对象存储接口，返回可直接访问的 HTTP 图片 URL（避免内嵌 base64）。
 */
export async function uploadImageToCloud(
  file: File,
  options?: { maxDim?: number; quality?: number; token?: string | null }
): Promise<string> {
  const baseUrl = getCloudBaseUrl();
  if (!baseUrl) {
    throw new Error('尚未配置云端服务地址');
  }
  const { blob, fileName } = await compressImageFileToBlob(
    file,
    options?.maxDim ?? 1200,
    options?.quality ?? 0.84
  );
  const form = new FormData();
  form.append('file', blob, fileName);

  const headers: Record<string, string> = {};
  if (options?.token?.trim()) {
    headers.Authorization = `Bearer ${options.token.trim()}`;
  }

  const resp = await fetch(`${baseUrl}/api/media/upload`, {
    method: 'POST',
    headers,
    body: form,
  });
  const data = (await resp.json().catch(() => ({}))) as {
    url?: string;
    error?: string;
  };
  if (!resp.ok || !data.url) {
    throw new Error(data.error || `图片上传失败 (HTTP ${resp.status})`);
  }
  return data.url;
}

const DATA_IMAGE_URI_RE = /data:image\/([a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/g;

/**
 * 将 data:image/...;base64,... 字符串转为 File 并上传到云端图床，返回 HTTP URL；
 * 若非 data:image 格式则原样返回。
 */
export async function uploadDataUrlToCloud(
  maybeDataUrl: string,
  options?: { maxDim?: number; quality?: number; token?: string | null }
): Promise<string> {
  const trimmed = (maybeDataUrl || '').trim();
  if (!trimmed.startsWith('data:image/')) {
    return maybeDataUrl;
  }
  const match = trimmed.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (!match) {
    return maybeDataUrl;
  }
  const subtype = match[1].toLowerCase();
  const base64Body = match[2].replace(/\s+/g, '');
  const binary = atob(base64Body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext = subtype === 'jpeg' ? 'jpg' : subtype.replace(/[^a-z0-9]/g, '') || 'png';
  const mime = `image/${subtype}`;
  const file = new File([bytes], `inline-image.${ext}`, { type: mime });
  return uploadImageToCloud(file, options);
}

/**
 * 扫描文本（如 Markdown / HTML）中内嵌的 data:image/...;base64,... 图片，
 * 批量上传到云端图床并替换为短 HTTP URL（相同 data URI 自动去重复用）。
 */
export async function replaceInlineDataImagesInText(
  text: string,
  options?: { maxDim?: number; quality?: number; token?: string | null }
): Promise<string> {
  if (!text || !text.includes('data:image/')) {
    return text;
  }
  const matches = Array.from(text.matchAll(DATA_IMAGE_URI_RE));
  if (matches.length === 0) {
    return text;
  }
  const uniqueUris = Array.from(new Set(matches.map((m) => m[0])));
  const urlMap = new Map<string, string>();
  for (const uri of uniqueUris) {
    const uploaded = await uploadDataUrlToCloud(uri, options);
    urlMap.set(uri, uploaded);
  }
  return text.replace(DATA_IMAGE_URI_RE, (full) => urlMap.get(full) || full);
}
