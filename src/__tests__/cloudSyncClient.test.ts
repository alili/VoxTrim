import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideShareAccessRequest,
  fetchShareAccessRequests,
  setCloudBaseUrl,
  shareTranscriptToCloud,
  syncCommentsFromCloud,
} from '../engine/cloudSyncClient';

describe('cloudSyncClient share & WeChat authorization', () => {
  const storageMap = new Map<string, string>();

  beforeEach(() => {
    storageMap.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    });
    setCloudBaseUrl('https://tapwave-cloud.pages.dev');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads transcript with requireWechatAuth and owner info, then returns shareUrl', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        shareId: 'sh_abc123',
        editorToken: 'ed_secret999',
        sharePath: '/s/sh_abc123',
        updatedAt: '2026-11-24T13:45:00.000Z',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const record = await shareTranscriptToCloud({
      projectKey: 'proj-1',
      title: '第 12 期播客文稿',
      ownerOpenId: 'oOwner_123',
      ownerNickname: '主理人',
      requireWechatAuth: true,
      speakers: [{ id: 's1', name: '主理人', color: '#10b981' }],
      sections: [{ id: 'sec1', title: '开场', paragraphs: [] }],
      totalDurationSec: 120,
      wordCount: 500,
    });

    expect(record.shareId).toBe('sh_abc123');
    expect(record.shareUrl).toBe('https://tapwave-cloud.pages.dev/s/sh_abc123');
    expect(record.requireWechatAuth).toBe(true);

    const [, reqInit] = fetchMock.mock.calls[0];
    const sentBody = JSON.parse(String(reqInit.body));
    expect(sentBody.requireWechatAuth).toBe(true);
    expect(sentBody.ownerOpenId).toBe('oOwner_123');
    expect(sentBody.ownerNickname).toBe('主理人');
  });

  it('fetches and decides WeChat visitor access requests, and syncs edited sections', async () => {
    const fetchMock = vi
      .fn()
      // 1. shareTranscriptToCloud
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          shareId: 'sh_xyz',
          editorToken: 'ed_xyz',
          sharePath: '/s/sh_xyz',
          updatedAt: '2026-11-24T13:46:00.000Z',
        }),
      })
      // 2. fetchShareAccessRequests
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          requests: [
            {
              id: 'req_1',
              shareId: 'sh_xyz',
              visitorOpenId: 'oGuest_888',
              visitorNickname: '嘉宾小李',
              visitorAvatar: '',
              status: 'pending',
              canEdit: true,
              requestedAt: '2026-11-24T13:46:10.000Z',
              decidedAt: '',
            },
          ],
        }),
      })
      // 3. decideShareAccessRequest
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, status: 'approved' }),
      })
      // 4. syncCommentsFromCloud
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          updatedAt: '2026-11-24T13:47:00.000Z',
          sections: [{ id: 'sec1', paragraphs: [{ id: 'p1', spans: [{ id: 'sp1', text: '网页端修改后文本' }] }] }],
          comments: [],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await shareTranscriptToCloud({
      projectKey: 'proj-2',
      title: '测试文稿',
      speakers: [],
      sections: [],
      totalDurationSec: 60,
      wordCount: 100,
    });

    const requests = await fetchShareAccessRequests('proj-2');
    expect(requests).toHaveLength(1);
    expect(requests[0].visitorNickname).toBe('嘉宾小李');
    expect(requests[0].status).toBe('pending');

    await decideShareAccessRequest({
      projectKey: 'proj-2',
      visitorOpenId: 'oGuest_888',
      status: 'approved',
      canEdit: true,
    });

    const decideBody = JSON.parse(String(fetchMock.mock.calls[2][1].body));
    expect(decideBody.editorToken).toBe('ed_xyz');
    expect(decideBody.visitorOpenId).toBe('oGuest_888');
    expect(decideBody.status).toBe('approved');
    expect(decideBody.canEdit).toBe(true);

    const synced = await syncCommentsFromCloud('proj-2');
    expect(synced.sections).toHaveLength(1);
  });
});
