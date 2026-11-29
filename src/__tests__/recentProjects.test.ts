import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadRecentProjects,
  recordRecentProject,
  removeRecentProject,
  clearRecentProjects,
  formatRecentTime,
  formatRecentDuration,
  resolveRecentProjectDurationSec,
} from '../engine/recentProjects';
import type { PodcastProjectState } from '../types/podcast';

describe('recentProjects 单元测试', () => {
  let mockStore: Record<string, string> = {};

  beforeEach(() => {
    mockStore = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => mockStore[k] ?? null,
      setItem: (k: string, v: string) => {
        mockStore[k] = v;
      },
      removeItem: (k: string) => {
        delete mockStore[k];
      },
      clear: () => {
        mockStore = {};
      },
    };
  });

  it('初始状态下最近工程列表为空', () => {
    expect(loadRecentProjects()).toEqual([]);
  });

  it('正确记录最近工程并按最新打开置顶去重', () => {
    recordRecentProject('/Users/nemo/p1.podcraft', '节目第一期');
    recordRecentProject('/Users/nemo/p2.podcraft', '节目第二期');
    let recents = loadRecentProjects();
    expect(recents.length).toBe(2);
    expect(recents[0].title).toBe('节目第二期');

    // 再次打开第一期，第一期应被置顶
    recordRecentProject('/Users/nemo/p1.podcraft', '节目第一期-新标题');
    recents = loadRecentProjects();
    expect(recents.length).toBe(2);
    expect(recents[0].filePath).toBe('/Users/nemo/p1.podcraft');
    expect(recents[0].title).toBe('节目第一期-新标题');
  });

  it('支持删除单条与清空所有记录', () => {
    recordRecentProject('/Users/nemo/p1.podcraft', '项目1');
    recordRecentProject('/Users/nemo/p2.podcraft', '项目2');
    removeRecentProject('/Users/nemo/p1.podcraft');
    expect(loadRecentProjects().length).toBe(1);
    expect(loadRecentProjects()[0].filePath).toBe('/Users/nemo/p2.podcraft');

    clearRecentProjects();
    expect(loadRecentProjects()).toEqual([]);
  });

  it('格式化时间友好显示', () => {
    const now = Date.now();
    expect(formatRecentTime(now)).toBe('刚刚');
    expect(formatRecentTime(now - 120 * 1000)).toBe('2分钟前');
    expect(formatRecentTime(now - 3600 * 3 * 1000)).toBe('3小时前');
  });

  it('支持记录、保留并格式化工程时长', () => {
    recordRecentProject('/Users/nemo/p1.podcraft', '长对话工程', {
      tracksCount: 2,
      durationSec: 3725,
    });
    let recents = loadRecentProjects();
    expect(recents[0].tracksCount).toBe(2);
    expect(recents[0].durationSec).toBe(3725);
    expect(formatRecentDuration(recents[0].durationSec)).toBe('1:02:05');

    // 再次打开未传 durationSec 时，应保留原有工程时长
    recordRecentProject('/Users/nemo/p1.podcraft', '长对话工程', 2);
    recents = loadRecentProjects();
    expect(recents[0].durationSec).toBe(3725);

    expect(formatRecentDuration(undefined)).toBe('');
    expect(formatRecentDuration(0)).toBe('');
    expect(formatRecentDuration(-10)).toBe('');
    expect(formatRecentDuration(65)).toBe('01:05');
  });

  it('从工程状态解析工程时长（优先剪辑时间线，空时间线时回退音轨最大时长）', () => {
    const withBlocks = {
      tracks: [{ id: 't1', durationMs: 120_000 }],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 't1',
          speakerName: '主播',
          speakerColor: '#fff',
          tokens: [
            { id: 'w1', type: 'word', text: '你好', sourceStartMs: 0, sourceEndMs: 1200, durationSec: 1.2, origDurationSec: 1.2 },
            { id: 'w2', type: 'word', text: '世界', sourceStartMs: 1200, sourceEndMs: 2500, durationSec: 1.3, origDurationSec: 1.3 },
          ],
        },
      ],
      highlights: [],
      coldOpenEnabled: false,
    } as unknown as PodcastProjectState;
    expect(resolveRecentProjectDurationSec(withBlocks)).toBe(2.5);

    const emptyBlocks = {
      tracks: [
        { id: 't1', durationMs: 45_500 },
        { id: 't2', durationMs: 92_350 },
      ],
      blocks: [],
      highlights: [],
      coldOpenEnabled: false,
    } as unknown as PodcastProjectState;
    expect(resolveRecentProjectDurationSec(emptyBlocks)).toBe(92.35);
  });
});
