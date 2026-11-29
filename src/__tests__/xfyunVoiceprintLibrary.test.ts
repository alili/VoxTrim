import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectSpeakerSegmentsMsFromBlocks,
  deleteXfyunVoiceprintProfile,
  fetchXfyunVoiceprintLibrary,
  loadCachedXfyunVoiceprints,
  removeCachedXfyunVoiceprint,
  saveCachedXfyunVoiceprints,
  updateXfyunVoiceprintProfile,
  upsertCachedXfyunVoiceprint,
  XfyunVoiceprintProfile,
} from '../engine/xfyunVoiceprintLibrary';
import { TranscriptBlock } from '../types/podcast';

function makeProfile(overrides: Partial<XfyunVoiceprintProfile> = {}): XfyunVoiceprintProfile {
  return {
    id: 'vp_prof_1',
    groupId: 'vt_u_0123456789abcdef',
    featureId: 'vp_abcdef123456',
    speakerName: '张三',
    role: 'host',
    notes: '',
    sampleDurationMs: 4200,
    sourceLabel: '第1期',
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
    ...overrides,
  };
}

describe('xfyunVoiceprintLibrary', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
  });

  it('persists, upserts, and removes cached voiceprint profiles', () => {
    const p1 = makeProfile();
    saveCachedXfyunVoiceprints([p1]);
    expect(loadCachedXfyunVoiceprints()).toHaveLength(1);

    const p2 = makeProfile({
      id: 'vp_prof_2',
      featureId: 'vp_999999999999',
      speakerName: '李四',
      role: 'guest',
    });
    const afterAdd = upsertCachedXfyunVoiceprint(p2);
    expect(afterAdd).toHaveLength(2);
    expect(afterAdd[0].speakerName).toBe('李四');

    const afterUpdate = upsertCachedXfyunVoiceprint(
      makeProfile({ id: 'vp_prof_1', speakerName: '张三（主播）' })
    );
    expect(afterUpdate).toHaveLength(2);
    expect(afterUpdate.find((x) => x.id === 'vp_prof_1')?.speakerName).toBe('张三（主播）');

    const afterRemove = removeCachedXfyunVoiceprint('vp_prof_2');
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].id).toBe('vp_prof_1');
  });

  it('collects and merges valid speaker segments from transcript blocks', () => {
    const blocks: TranscriptBlock[] = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '',
        tokens: [
          {
            id: 't1',
            type: 'word',
            text: '大家好',
            sourceStartMs: 1000,
            sourceEndMs: 1800,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 't2',
            type: 'word',
            text: '欢迎收听',
            sourceStartMs: 1950,
            sourceEndMs: 3200,
            durationSec: 1.25,
            origDurationSec: 1.25,
          },
          {
            id: 't3',
            type: 'word',
            text: '口误删除',
            deleted: true,
            sourceStartMs: 3300,
            sourceEndMs: 4500,
            durationSec: 1.2,
            origDurationSec: 1.2,
          },
          {
            id: 't4',
            type: 'silence',
            text: '[停顿]',
            sourceStartMs: 4500,
            sourceEndMs: 5500,
            durationSec: 1.0,
            origDurationSec: 1.0,
          },
          {
            id: 't5',
            type: 'word',
            text: '本期节目',
            sourceStartMs: 5600,
            sourceEndMs: 6900,
            durationSec: 1.3,
            origDurationSec: 1.3,
          },
        ],
      },
      {
        blockId: 'b2',
        speakerId: 'sp_2',
        chapterTitle: '',
        tokens: [
          {
            id: 't6',
            type: 'word',
            text: '谢谢邀请',
            sourceStartMs: 7200,
            sourceEndMs: 8500,
            durationSec: 1.3,
            origDurationSec: 1.3,
          },
        ],
      },
    ];

    const segs = collectSpeakerSegmentsMsFromBlocks(blocks, 'sp_1');
    expect(segs).toEqual([
      [1000, 3200],
      [5600, 6900],
    ]);
  });

  it('fetches, updates, and deletes profiles via cloud REST API', async () => {
    const p1 = makeProfile();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'GET' && url.endsWith('/api/ai/xfyun/voiceprints')) {
        return new Response(
          JSON.stringify({ ok: true, groupId: p1.groupId, profiles: [p1] }),
          { status: 200 }
        );
      }
      if (init?.method === 'PATCH' && url.includes('/api/ai/xfyun/voiceprints/vp_prof_1')) {
        return new Response(
          JSON.stringify({ ok: true, profile: { ...p1, speakerName: '老张' } }),
          { status: 200 }
        );
      }
      if (init?.method === 'DELETE' && url.includes('/api/ai/xfyun/voiceprints/vp_prof_1')) {
        return new Response(JSON.stringify({ ok: true, deletedId: 'vp_prof_1' }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const listRes = await fetchXfyunVoiceprintLibrary({
        cloudBaseUrl: 'https://voxtrim.pages.dev',
        authToken: 'tok_1',
      });
      expect(listRes.profiles).toHaveLength(1);
      expect(loadCachedXfyunVoiceprints()).toHaveLength(1);

      const updated = await updateXfyunVoiceprintProfile(
        'vp_prof_1',
        { speakerName: '老张' },
        { cloudBaseUrl: 'https://voxtrim.pages.dev', authToken: 'tok_1' }
      );
      expect(updated.speakerName).toBe('老张');
      expect(loadCachedXfyunVoiceprints()[0].speakerName).toBe('老张');

      await deleteXfyunVoiceprintProfile('vp_prof_1', {
        cloudBaseUrl: 'https://voxtrim.pages.dev',
        authToken: 'tok_1',
      });
      expect(loadCachedXfyunVoiceprints()).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
