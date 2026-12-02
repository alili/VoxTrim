import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearPodcastPrepContent,
  DEFAULT_PREP_FORM,
  loadStoredPrep,
} from '../components/RecordingWorkspace';

const PREP_STORAGE_KEY = 'tapwave_live_prep_v1';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('recording prep form defaults', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('initializes podcast prep form without default episode content', () => {
    expect(DEFAULT_PREP_FORM.linkedPlanId).toBe('');
    expect(DEFAULT_PREP_FORM.linkedPlanTitle).toBe('');
    expect(DEFAULT_PREP_FORM.title).toBe('');
    expect(DEFAULT_PREP_FORM.topic).toBe('');
    expect(DEFAULT_PREP_FORM.goals).toBe('');
    expect(DEFAULT_PREP_FORM.selfName).toBe('');
    expect(DEFAULT_PREP_FORM.counterpartName).toBe('');
    expect(DEFAULT_PREP_FORM.counterpartBackground).toBe('');
    expect(DEFAULT_PREP_FORM.outlineText).toBe('');
    expect(DEFAULT_PREP_FORM.referenceMaterials).toBe('');
  });

  it('clears episode content while preserving recording hardware and folder preferences', () => {
    const dirty = {
      ...DEFAULT_PREP_FORM,
      linkedPlanId: 'plan_123',
      linkedPlanTitle: 'EP12 某期规划',
      title: 'EP12 深度对谈',
      topic: 'AI 音频工程',
      goals: '面向播客创作者',
      selfName: '林深',
      counterpartName: '默默',
      counterpartBackground: '硬件创始人',
      outlineText: '1. 为什么创业\n2. 下一步计划',
      referenceMaterials: '参考书籍《xxx》',
      audioFormat: 'wav' as const,
      asrEngine: 'local' as const,
      linkedFolderDir: '/Users/demo/Podcasts',
      linkedFolderUseDirect: true,
      speakerCount: 3,
      hasHost: false,
    };

    const cleaned = clearPodcastPrepContent(dirty);

    expect(cleaned.linkedPlanId).toBe('');
    expect(cleaned.linkedPlanTitle).toBe('');
    expect(cleaned.title).toBe('');
    expect(cleaned.topic).toBe('');
    expect(cleaned.goals).toBe('');
    expect(cleaned.selfName).toBe('');
    expect(cleaned.counterpartName).toBe('');
    expect(cleaned.counterpartBackground).toBe('');
    expect(cleaned.outlineText).toBe('');
    expect(cleaned.referenceMaterials).toBe('');

    expect(cleaned.audioFormat).toBe('wav');
    expect(cleaned.asrEngine).toBe('local');
    expect(cleaned.linkedFolderDir).toBe('/Users/demo/Podcasts');
    expect(cleaned.linkedFolderUseDirect).toBe(true);
    expect(cleaned.speakerCount).toBe(3);
    expect(cleaned.hasHost).toBe(false);
  });

  it('strips legacy cached episode content when loading from localStorage', () => {
    localStorage.setItem(
      PREP_STORAGE_KEY,
      JSON.stringify({
        scenario: 'dialogue',
        linkedPlanId: 'old_plan',
        linkedPlanTitle: '旧规划',
        title: '旧节目标题',
        topic: '旧主题',
        selfName: '旧主播',
        counterpartName: '旧嘉宾',
        counterpartBackground: '旧背景',
        outlineText: '旧大纲问题',
        referenceMaterials: '旧参考资料',
        audioFormat: 'mp3',
        linkedFolderDir: '/Users/demo/Recordings',
      })
    );

    const loaded = loadStoredPrep();
    expect(loaded.linkedPlanId).toBe('');
    expect(loaded.title).toBe('');
    expect(loaded.topic).toBe('');
    expect(loaded.selfName).toBe('');
    expect(loaded.counterpartName).toBe('');
    expect(loaded.counterpartBackground).toBe('');
    expect(loaded.outlineText).toBe('');
    expect(loaded.referenceMaterials).toBe('');
    expect(loaded.audioFormat).toBe('mp3');
    expect(loaded.linkedFolderDir).toBe('/Users/demo/Recordings');
  });
});
