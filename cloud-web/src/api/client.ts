import {
  AdminPointTransactionItem,
  AdminStatsResponse,
  AdminUsersPointsResponse,
  AiPricingRule,
  BillingConfigResponse,
  ShareCommentItem,
  SharedDocumentPayload,
  ShareNoteType,
  SubscriptionTier,
} from '../types/cloud';

const ADMIN_TOKEN_KEY = 'tapwave_cloud_admin_token';

export function getStoredAdminToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredAdminToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  const data = (await resp.json().catch(() => ({}))) as { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data as T;
}

export async function fetchSharedDocument(shareId: string): Promise<SharedDocumentPayload> {
  return requestJson<SharedDocumentPayload>(`/api/shares/${encodeURIComponent(shareId)}`);
}

export async function createShareComment(
  shareId: string,
  payload: {
    authorName: string;
    authorColor: string;
    noteType: ShareNoteType;
    targetParagraphId: string;
    targetQuote: string;
    startSec: number;
    endSec: number;
    content: string;
  }
): Promise<ShareCommentItem> {
  const res = await requestJson<{ comment: ShareCommentItem }>(
    `/api/shares/${encodeURIComponent(shareId)}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, source: 'web' }),
    }
  );
  return res.comment;
}

export async function toggleShareCommentResolved(
  shareId: string,
  commentId: string,
  resolved: boolean
): Promise<void> {
  await requestJson(`/api/shares/${encodeURIComponent(shareId)}/comments/${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolved }),
  });
}

export async function adminLogin(username: string, password: string): Promise<{ token: string; username: string }> {
  const res = await requestJson<{ token: string; username: string }>('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  setStoredAdminToken(res.token);
  return res;
}

export async function fetchAdminMe(token: string): Promise<{ username: string }> {
  return requestJson<{ username: string }>('/api/admin/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function fetchAdminStats(
  token: string,
  params: { range: string; provider: string; feature: string }
): Promise<AdminStatsResponse> {
  const qs = new URLSearchParams(params).toString();
  return requestJson<AdminStatsResponse>(`/api/admin/stats?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function fetchAdminPricing(
  token: string
): Promise<{ rules: AiPricingRule[]; usdToCnyRate: number }> {
  return requestJson<{ rules: AiPricingRule[]; usdToCnyRate: number }>('/api/admin/pricing', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export interface AdminAiKeyItem {
  provider: string;
  displayName: string;
  hasKey: boolean;
  maskedKey: string;
  baseUrl: string;
  defaultModel: string;
  enabled: boolean;
  updatedAt: string;
}

export async function updateAdminPricing(
  token: string,
  payload: { rules: AiPricingRule[]; usdToCnyRate: number }
): Promise<void> {
  await requestJson('/api/admin/pricing', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminAiKeys(token: string): Promise<{ items: AdminAiKeyItem[] }> {
  return requestJson<{ items: AdminAiKeyItem[] }>('/api/admin/ai-keys', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function updateAdminAiKeys(
  token: string,
  items: Array<{
    provider: string;
    displayName?: string;
    apiKey?: string;
    clearKey?: boolean;
    baseUrl?: string;
    defaultModel?: string;
    enabled?: boolean;
  }>
): Promise<void> {
  await requestJson('/api/admin/ai-keys', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ items }),
  });
}

export async function testAdminAiKey(
  token: string,
  payload: { provider: string; apiKey?: string }
): Promise<{ ok: boolean; message: string }> {
  return requestJson<{ ok: boolean; message: string }>('/api/admin/ai-keys/test', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminUsersPoints(
  token: string,
  params: { range: string; q?: string }
): Promise<AdminUsersPointsResponse> {
  const qs = new URLSearchParams({ range: params.range });
  if (params.q?.trim()) qs.set('q', params.q.trim());
  return requestJson<AdminUsersPointsResponse>(`/api/admin/users-points?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function fetchAdminPointTransactions(
  token: string,
  params: { userId?: string; type?: string }
): Promise<{ transactions: AdminPointTransactionItem[] }> {
  const qs = new URLSearchParams();
  if (params.userId?.trim()) qs.set('userId', params.userId.trim());
  if (params.type && params.type !== 'all') qs.set('type', params.type);
  const query = qs.toString();
  return requestJson<{ transactions: AdminPointTransactionItem[] }>(
    `/api/admin/point-transactions${query ? `?${query}` : ''}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
}

export async function adjustAdminUserPoints(
  token: string,
  payload: { userId: string; pointsDelta: number; description?: string }
): Promise<{ ok: boolean; wallet: { userId: string; balancePoints: number } }> {
  return requestJson<{ ok: boolean; wallet: { userId: string; balancePoints: number } }>(
    '/api/admin/users-points/adjust',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchAdminBillingRules(token: string): Promise<BillingConfigResponse> {
  return requestJson<BillingConfigResponse>('/api/admin/billing-rules', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function updateAdminBillingRules(
  token: string,
  payload: BillingConfigResponse
): Promise<BillingConfigResponse> {
  return requestJson<BillingConfigResponse>('/api/admin/billing-rules', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function updateAdminUserSubscription(
  token: string,
  payload: { userId: string; tier: SubscriptionTier; durationDays?: number }
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/admin/users-subscription', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}
