import { loadAccountSession } from './accountAuth';
import { getCloudBaseUrl } from './cloudSyncClient';
import { SpeakerRole, TranscriptBlock } from '../types/podcast';

export interface XfyunVoiceprintProfile {
  id: string;
  groupId: string;
  featureId: string;
  speakerName: string;
  role: SpeakerRole | string;
  notes: string;
  sampleDurationMs: number;
  sourceLabel: string;
  xfyunSid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface XfyunVoiceprintMatchItem {
  profileId: string;
  featureId: string;
  speakerName: string;
  role: SpeakerRole | string;
  notes?: string;
  score: number;
}

const STORAGE_KEY = 'podcraft.xfyunVoiceprints.v1';

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore
  }
  return null;
}

export function loadCachedXfyunVoiceprints(): XfyunVoiceprintProfile[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is XfyunVoiceprintProfile =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.featureId === 'string' &&
        typeof item.speakerName === 'string'
    );
  } catch {
    return [];
  }
}

export function saveCachedXfyunVoiceprints(items: XfyunVoiceprintProfile[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

export function upsertCachedXfyunVoiceprint(
  profile: XfyunVoiceprintProfile,
  currentItems?: XfyunVoiceprintProfile[]
): XfyunVoiceprintProfile[] {
  const list = currentItems ? [...currentItems] : loadCachedXfyunVoiceprints();
  const idx = list.findIndex(
    (it) => it.id === profile.id || (it.featureId && it.featureId === profile.featureId)
  );
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...profile };
  } else {
    list.unshift(profile);
  }
  saveCachedXfyunVoiceprints(list);
  return list;
}

export function removeCachedXfyunVoiceprint(
  profileId: string,
  currentItems?: XfyunVoiceprintProfile[]
): XfyunVoiceprintProfile[] {
  const list = currentItems ? [...currentItems] : loadCachedXfyunVoiceprints();
  const next = list.filter((it) => it.id !== profileId);
  saveCachedXfyunVoiceprints(next);
  return next;
}

function resolveCloudAuth(options?: { cloudBaseUrl?: string; authToken?: string }): {
  baseUrl: string;
  token: string;
} {
  const baseUrl = (options?.cloudBaseUrl || getCloudBaseUrl()).trim().replace(/\/+$/, '');
  const token = (options?.authToken || loadAccountSession()?.token || '').trim();
  return { baseUrl, token };
}

export async function fetchXfyunVoiceprintLibrary(options?: {
  cloudBaseUrl?: string;
  authToken?: string;
}): Promise<{ groupId: string; profiles: XfyunVoiceprintProfile[] }> {
  const { baseUrl, token } = resolveCloudAuth(options);
  if (!baseUrl || !token) {
    throw new Error('请先登录声裁账号后查看讯飞声纹库');
  }
  const resp = await fetch(`${baseUrl}/api/ai/xfyun/voiceprints`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    groupId?: string;
    profiles?: XfyunVoiceprintProfile[];
    error?: string;
  };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `获取讯飞声纹库失败 (${resp.status})`);
  }
  const profiles = Array.isArray(data.profiles) ? data.profiles : [];
  saveCachedXfyunVoiceprints(profiles);
  return {
    groupId: String(data.groupId || ''),
    profiles,
  };
}

export async function updateXfyunVoiceprintProfile(
  profileId: string,
  patch: { speakerName?: string; role?: SpeakerRole | string; notes?: string },
  options?: { cloudBaseUrl?: string; authToken?: string }
): Promise<XfyunVoiceprintProfile> {
  const { baseUrl, token } = resolveCloudAuth(options);
  if (!baseUrl || !token) {
    throw new Error('请先登录声裁账号');
  }
  const resp = await fetch(
    `${baseUrl}/api/ai/xfyun/voiceprints/${encodeURIComponent(profileId)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    }
  );
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    profile?: XfyunVoiceprintProfile;
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.profile) {
    throw new Error(data.error || `更新声纹档案失败 (${resp.status})`);
  }
  upsertCachedXfyunVoiceprint(data.profile);
  return data.profile;
}

export async function deleteXfyunVoiceprintProfile(
  profileId: string,
  options?: { cloudBaseUrl?: string; authToken?: string }
): Promise<void> {
  const { baseUrl, token } = resolveCloudAuth(options);
  if (!baseUrl || !token) {
    throw new Error('请先登录声裁账号');
  }
  const resp = await fetch(
    `${baseUrl}/api/ai/xfyun/voiceprints/${encodeURIComponent(profileId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `删除声纹档案失败 (${resp.status})`);
  }
  removeCachedXfyunVoiceprint(profileId);
}

/**
 * 从文稿块中收集指定发言人未被删除且非静音的有效语音时间段 [startMs, endMs]。
 * 相邻间隔 < 350ms 的语段会自动合并，并过滤短于 300ms 的碎片。
 */
export function collectSpeakerSegmentsMsFromBlocks(
  blocks: TranscriptBlock[],
  speakerId: string
): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  for (const blk of blocks) {
    if (blk.speakerId !== speakerId) continue;
    for (const tok of blk.tokens) {
      if (tok.deleted || tok.trackMuted || tok.type === 'silence') continue;
      const s = Math.max(0, Math.round(tok.sourceStartMs));
      const e = Math.max(s, Math.round(tok.sourceEndMs));
      if (e > s) {
        raw.push([s, e]);
      }
    }
  }
  if (raw.length === 0) return [];
  raw.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [s, e] of raw) {
    if (merged.length > 0 && s - merged[merged.length - 1][1] <= 350) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged.filter(([s, e]) => e - s >= 300);
}
