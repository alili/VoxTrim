import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkForAppUpdate,
  compareSemver,
  FALLBACK_CLIENT_VERSION,
  formatUpdateBytes,
  getSkippedUpdateVersion,
  setSkippedUpdateVersion,
} from '../engine/appUpdater';

describe('appUpdater', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('compareSemver 正确比较语义化版本号', () => {
    expect(compareSemver('3.1.1', '3.1.0')).toBe(1);
    expect(compareSemver('v3.2.0', '3.1.9')).toBe(1);
    expect(compareSemver('4.0.0', '3.9.9')).toBe(1);
    expect(compareSemver('3.1.0', '3.1.0')).toBe(0);
    expect(compareSemver('v3.1.0', '3.1.0')).toBe(0);
    expect(compareSemver('3.0.9', '3.1.0')).toBe(-1);
    expect(compareSemver('3.1.1', '3.1.1-beta.1')).toBe(1);
    expect(compareSemver('3.1.1-beta.1', '3.1.1')).toBe(-1);
  });

  it('checkForAppUpdate 能正确识别云端新版本与无更新状态', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        hasRelease: true,
        hasUpdate: true,
        latest: {
          id: 'rel_1',
          version: '9.9.9',
          platform: 'macos-aarch64',
          channel: 'stable',
          downloadUrl: 'https://cdn.example.com/voxtrim_9.9.9.zip',
          dmgUrl: 'https://cdn.example.com/voxtrim_9.9.9.dmg',
          sha256: 'abc123',
          fileSize: 52428800,
          releaseNotes: '- 新增在线升级',
          isMandatory: false,
          publishedAt: '2026-11-26T12:00:00.000Z',
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await checkForAppUpdate({ baseUrl: 'https://voxtrim.pages.dev' });
    expect(res.currentVersion).toBe(FALLBACK_CLIENT_VERSION);
    expect(res.hasUpdate).toBe(true);
    expect(res.latest?.version).toBe('9.9.9');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/app/latest?');

    // 当云端版本等于当前版本时，hasUpdate 为 false
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        hasRelease: true,
        hasUpdate: false,
        latest: {
          id: 'rel_same',
          version: FALLBACK_CLIENT_VERSION,
          platform: 'macos-aarch64',
          channel: 'stable',
          downloadUrl: 'https://cdn.example.com/same.zip',
          dmgUrl: '',
          sha256: '',
          fileSize: 1000,
          releaseNotes: '',
          isMandatory: false,
          publishedAt: '2026-11-26T12:00:00.000Z',
        },
      }),
    });
    const resSame = await checkForAppUpdate({ baseUrl: 'https://voxtrim.pages.dev' });
    expect(resSame.hasUpdate).toBe(false);
  });

  it('setSkippedUpdateVersion / getSkippedUpdateVersion 正常读写跳过版本', () => {
    if (typeof localStorage === 'undefined') {
      const store = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      });
    }
    expect(getSkippedUpdateVersion()).toBe('');
    setSkippedUpdateVersion('v3.1.2');
    expect(getSkippedUpdateVersion()).toBe('3.1.2');
    setSkippedUpdateVersion(null);
    expect(getSkippedUpdateVersion()).toBe('');
  });

  it('formatUpdateBytes 格式化文件大小', () => {
    expect(formatUpdateBytes(0)).toBe('未知大小');
    expect(formatUpdateBytes(512 * 1024)).toBe('512.0 KB');
    expect(formatUpdateBytes(52 * 1024 * 1024)).toBe('52.0 MB');
  });
});
