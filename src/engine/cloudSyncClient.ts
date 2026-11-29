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
    | 'live_insight'
    | 'live_summary'
    | 'live_minutes'
    | 'transcript_analysis'
    | 'shownotes_generate'
    | 'live_speaker_analysis';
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
