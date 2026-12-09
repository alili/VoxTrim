import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { getCloudBaseUrl } from './cloudSyncClient';
import { isTauriRuntime } from './tauriBridge';

export interface AppVersionInfo {
  version: string;
  platform: string;
  os: string;
  arch: string;
  appBundlePath: string | null;
  canSelfUpdate: boolean;
  cannotSelfUpdateReason: string | null;
}

export interface RemoteAppRelease {
  id: string;
  version: string;
  platform: string;
  channel: string;
  downloadUrl: string;
  dmgUrl: string;
  sha256: string;
  fileSize: number;
  releaseNotes: string;
  isMandatory: boolean;
  publishedAt: string;
}

export interface AppUpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  versionInfo: AppVersionInfo;
  latest: RemoteAppRelease | null;
  checkedAt: string;
}

export interface AppUpdateProgress {
  stage:
    | 'downloading'
    | 'verifying'
    | 'extracting'
    | 'installing'
    | 'completed'
    | 'error'
    | 'cancelled';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  isDone: boolean;
  error: string | null;
}

const SKIPPED_VERSION_STORAGE_KEY = 'voxtrim_skipped_update_version';
export const FALLBACK_CLIENT_VERSION = '0.11.0';

export function compareSemver(a: string, b: string): number {
  const normalize = (v: string) => {
    const clean = v.trim().replace(/^v/i, '');
    const [main, pre = ''] = clean.split('-');
    const nums = main.split('.').map((n) => parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = normalize(a);
  const pb = normalize(b);
  const len = Math.max(pa.nums.length, pb.nums.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa.nums[i] ?? 0;
    const db = pb.nums[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre && pb.pre) return pa.pre.localeCompare(pb.pre);
  return 0;
}

export function getSkippedUpdateVersion(): string {
  try {
    return localStorage.getItem(SKIPPED_VERSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setSkippedUpdateVersion(version: string | null): void {
  try {
    if (version) {
      localStorage.setItem(SKIPPED_VERSION_STORAGE_KEY, version.replace(/^v/i, ''));
    } else {
      localStorage.removeItem(SKIPPED_VERSION_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export async function getAppVersionInfo(): Promise<AppVersionInfo> {
  if (!isTauriRuntime()) {
    return {
      version: FALLBACK_CLIENT_VERSION,
      platform: 'macos-aarch64',
      os: 'macos',
      arch: 'aarch64',
      appBundlePath: null,
      canSelfUpdate: false,
      cannotSelfUpdateReason: '当前在浏览器中运行，仅桌面客户端支持应用内自动替换升级',
    };
  }
  return invoke<AppVersionInfo>('get_app_version_info');
}

export async function checkForAppUpdate(options?: {
  channel?: 'stable' | 'beta';
  baseUrl?: string;
}): Promise<AppUpdateCheckResult> {
  const versionInfo = await getAppVersionInfo();
  const baseUrl = (options?.baseUrl || getCloudBaseUrl()).replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('未配置云端服务地址');
  }

  const channel = options?.channel || 'stable';
  const qs = new URLSearchParams({
    platform: versionInfo.platform,
    channel,
    currentVersion: versionInfo.version,
  });

  const resp = await fetch(`${baseUrl}/api/app/latest?${qs.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!resp.ok) {
    throw new Error(`检查更新失败 (${resp.status})`);
  }

  const data = (await resp.json()) as {
    hasRelease?: boolean;
    hasUpdate?: boolean;
    latest?: RemoteAppRelease | null;
  };

  const latest = data.latest || null;
  const hasUpdate = Boolean(
    latest && compareSemver(latest.version, versionInfo.version) > 0
  );

  return {
    hasUpdate,
    currentVersion: versionInfo.version,
    versionInfo,
    latest,
    checkedAt: new Date().toISOString(),
  };
}

export async function startDownloadAndInstallUpdate(
  release: RemoteAppRelease,
  onProgress: (progress: AppUpdateProgress) => void
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面端支持应用内自动升级');
  }

  let unlisten: UnlistenFn | null = null;
  try {
    unlisten = await listen<AppUpdateProgress>('app-update-progress', (event) => {
      if (event.payload) {
        onProgress(event.payload);
      }
    });

    const msg = await invoke<string>('download_and_install_update', {
      downloadUrl: release.downloadUrl,
      expectedSha256: release.sha256 || null,
      knownFileSize: release.fileSize > 0 ? release.fileSize : null,
      targetVersion: release.version,
    });
    return msg;
  } finally {
    if (unlisten) {
      unlisten();
    }
  }
}

export async function cancelAppUpdateDownload(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_app_update');
}

export async function openExternalDownloadUrl(url: string): Promise<void> {
  if (!url) return;
  if (isTauriRuntime()) {
    try {
      await invoke('open_external_url', { url });
      return;
    } catch {
      // fallback
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function formatUpdateBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '未知大小';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
