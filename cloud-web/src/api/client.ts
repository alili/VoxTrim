import {
  AdminPointTransactionItem,
  AdminStatsResponse,
  AdminUserDetailResponse,
  AdminUserDetailTransactionItem,
  AdminUserPaginatedResponse,
  AdminUsersPointsResponse,
  AiPricingRule,
  AiRequestLogItem,
  BillingConfigResponse,
  AppReleaseItem,
  ShareAccessMode,
  ShareCommentItem,
  SharedDocumentPayload,
  ShareNoteType,
  SubscriptionTier,
} from '../types/cloud';

const ADMIN_TOKEN_KEY = 'tapwave_cloud_admin_token';
const USER_TOKEN_KEY = 'tapwave_cloud_user_token';
const SHARE_ACCESS_PREFIX = 'tapwave_share_access_';

export class ApiRequestError extends Error {
  status: number;
  code?: string;
  accessMode?: ShareAccessMode;
  title?: string;

  constructor(
    message: string,
    opts?: { status?: number; code?: string; accessMode?: ShareAccessMode; title?: string }
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = opts?.status ?? 500;
    this.code = opts?.code;
    this.accessMode = opts?.accessMode;
    this.title = opts?.title;
  }
}

export function getStoredUserToken(): string | null {
  try {
    return localStorage.getItem(USER_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredUserToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(USER_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(USER_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

export function getStoredShareAccessToken(shareId: string): string | null {
  try {
    return localStorage.getItem(`${SHARE_ACCESS_PREFIX}${shareId}`);
  } catch {
    return null;
  }
}

export function setStoredShareAccessToken(shareId: string, token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(`${SHARE_ACCESS_PREFIX}${shareId}`, token);
    } else {
      localStorage.removeItem(`${SHARE_ACCESS_PREFIX}${shareId}`);
    }
  } catch {
    // ignore
  }
}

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
  const data = (await resp.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    accessMode?: ShareAccessMode;
    title?: string;
  };
  if (!resp.ok) {
    throw new ApiRequestError(data.error || `请求失败 (${resp.status})`, {
      status: resp.status,
      code: data.code,
      accessMode: data.accessMode,
      title: data.title,
    });
  }
  return data as T;
}

function buildShareAuthHeaders(shareId: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const userToken = getStoredUserToken();
  if (userToken) {
    headers.Authorization = `Bearer ${userToken}`;
  }
  const shareToken = getStoredShareAccessToken(shareId);
  if (shareToken) {
    headers['X-Share-Access-Token'] = shareToken;
  }
  return headers;
}

export async function userLogin(
  email: string,
  password: string
): Promise<{ token: string; user: { id: string; email?: string; nickname?: string } }> {
  const res = await requestJson<{
    ok: boolean;
    token: string;
    user: { id: string; email?: string; nickname?: string };
  }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  setStoredUserToken(res.token);
  return { token: res.token, user: res.user };
}

export async function verifySharePassword(shareId: string, password: string): Promise<string> {
  const res = await requestJson<{ ok: boolean; accessToken: string }>(
    `/api/shares/${encodeURIComponent(shareId)}/verify-password`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }
  );
  if (res.accessToken) {
    setStoredShareAccessToken(shareId, res.accessToken);
  }
  return res.accessToken;
}

export async function fetchSharedDocument(shareId: string): Promise<SharedDocumentPayload> {
  return requestJson<SharedDocumentPayload>(`/api/shares/${encodeURIComponent(shareId)}`, {
    headers: buildShareAuthHeaders(shareId),
  });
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
      headers: buildShareAuthHeaders(shareId, { 'Content-Type': 'application/json' }),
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
  await requestJson(
    `/api/shares/${encodeURIComponent(shareId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PATCH',
      headers: buildShareAuthHeaders(shareId, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ resolved }),
    }
  );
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

export async function fetchAdminUserDetail(
  token: string,
  params: { userId: string; range?: string }
): Promise<AdminUserDetailResponse> {
  const qs = new URLSearchParams({ userId: params.userId });
  if (params.range) qs.set('range', params.range);
  return requestJson<AdminUserDetailResponse>(`/api/admin/user-detail?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export interface AdminUserDatePageParams {
  userId: string;
  page?: number;
  pageSize?: number;
  startIso?: string;
  endIso?: string;
}

function buildAdminUserDatePageQuery(params: AdminUserDatePageParams): string {
  const qs = new URLSearchParams({ userId: params.userId });
  if (params.page && params.page > 0) qs.set('page', String(params.page));
  if (params.pageSize && params.pageSize > 0) qs.set('pageSize', String(params.pageSize));
  if (params.startIso) qs.set('startIso', params.startIso);
  if (params.endIso) qs.set('endIso', params.endIso);
  return qs.toString();
}

export async function fetchAdminUserSpendTransactions(
  token: string,
  params: AdminUserDatePageParams
): Promise<AdminUserPaginatedResponse<AdminUserDetailTransactionItem>> {
  return requestJson<AdminUserPaginatedResponse<AdminUserDetailTransactionItem>>(
    `/api/admin/user-detail/spend-transactions?${buildAdminUserDatePageQuery(params)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
}

export async function fetchAdminUserAiLogs(
  token: string,
  params: AdminUserDatePageParams
): Promise<AdminUserPaginatedResponse<AiRequestLogItem & { pointsSpent: number }>> {
  return requestJson<AdminUserPaginatedResponse<AiRequestLogItem & { pointsSpent: number }>>(
    `/api/admin/user-detail/ai-logs?${buildAdminUserDatePageQuery(params)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
}

export interface AdminPointTransactionsResponse {
  transactions: AdminPointTransactionItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export async function fetchAdminPointTransactions(
  token: string,
  params: { userId?: string; type?: string; page?: number; pageSize?: number }
): Promise<AdminPointTransactionsResponse> {
  const qs = new URLSearchParams();
  if (params.userId?.trim()) qs.set('userId', params.userId.trim());
  if (params.type && params.type !== 'all') qs.set('type', params.type);
  if (params.page && params.page > 0) qs.set('page', String(params.page));
  if (params.pageSize && params.pageSize > 0) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return requestJson<AdminPointTransactionsResponse>(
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

export async function fetchAdminAppReleases(
  token: string
): Promise<{ items: AppReleaseItem[] }> {
  return requestJson<{ items: AppReleaseItem[] }>('/api/admin/app-releases', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function createAdminAppRelease(
  token: string,
  payload: {
    version: string;
    platform: string;
    channel: string;
    downloadUrl: string;
    dmgUrl?: string;
    sha256?: string;
    fileSize?: number;
    releaseNotes?: string;
    isMandatory?: boolean;
    isActive?: boolean;
  }
): Promise<{ ok: boolean; item: AppReleaseItem }> {
  return requestJson<{ ok: boolean; item: AppReleaseItem }>('/api/admin/app-releases', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}

export async function updateAdminAppRelease(
  token: string,
  id: string,
  payload: Partial<{
    version: string;
    platform: string;
    channel: string;
    downloadUrl: string;
    dmgUrl: string;
    sha256: string;
    fileSize: number;
    releaseNotes: string;
    isMandatory: boolean;
    isActive: boolean;
  }>
): Promise<{ ok: boolean; item: AppReleaseItem }> {
  return requestJson<{ ok: boolean; item: AppReleaseItem }>(
    `/api/admin/app-releases/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteAdminAppRelease(token: string, id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/admin/app-releases/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
}
