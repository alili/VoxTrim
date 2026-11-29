import { describe, expect, it } from 'vitest';
import {
  createEmptyProjectState,
  formatDefaultUntitledProjectTitle,
  isDefaultUntitledProjectTitle,
} from '../data/emptyProject';
import {
  buildProjectWindowQuery,
  parseProjectWindowQuery,
} from '../engine/tauriBridge';

describe('projectWindowLaunch query helpers', () => {
  it('builds and parses new_empty window launch params', () => {
    const q = buildProjectWindowQuery({
      action: 'new_empty',
      projectTitle: '未命名播客工程',
    });
    const parsed = parseProjectWindowQuery(`?${q}`);
    expect(parsed).toEqual({
      action: 'new_empty',
      projectPath: undefined,
      projectTitle: '未命名播客工程',
      recordingMode: undefined,
      planTab: undefined,
      showId: undefined,
      openCreateShow: undefined,
    });
  });

  it('builds and parses open_project params with file path', () => {
    const q = buildProjectWindowQuery({
      action: 'open_project',
      projectPath: '/Users/demo/Podcast/ep12.podcraft',
      projectTitle: '第12期对谈',
    });
    const parsed = parseProjectWindowQuery(q);
    expect(parsed).toEqual({
      action: 'open_project',
      projectPath: '/Users/demo/Podcast/ep12.podcraft',
      projectTitle: '第12期对谈',
      recordingMode: undefined,
      planTab: undefined,
      showId: undefined,
      openCreateShow: undefined,
    });
  });

  it('builds and parses planning and recording window params', () => {
    const planQ = buildProjectWindowQuery({
      action: 'plan',
      planTab: 'plan',
      showId: 'show_01',
      openCreateShow: true,
    });
    expect(parseProjectWindowQuery(planQ)).toMatchObject({
      action: 'plan',
      planTab: 'plan',
      showId: 'show_01',
      openCreateShow: true,
    });

    const recQ = buildProjectWindowQuery({
      action: 'record',
      recordingMode: 'dialogue',
      projectTitle: '播客录制工程',
    });
    expect(parseProjectWindowQuery(recQ)).toMatchObject({
      action: 'record',
      recordingMode: 'dialogue',
      projectTitle: '播客录制工程',
    });
  });

  it('returns null for empty or unrelated search strings', () => {
    expect(parseProjectWindowQuery('')).toBeNull();
    expect(parseProjectWindowQuery('?foo=bar')).toBeNull();
  });

  it('formats default untitled project title with MMDDHHmm 8-digit suffix', () => {
    const sampleDate = new Date(2026, 10, 28, 19, 30, 5);
    const title = formatDefaultUntitledProjectTitle(sampleDate);
    expect(title).toBe('未命名播客工程_11281930');
    expect(isDefaultUntitledProjectTitle(title)).toBe(true);
    expect(isDefaultUntitledProjectTitle('未命名播客工程')).toBe(true);
    expect(isDefaultUntitledProjectTitle('第12期对谈')).toBe(false);

    const emptyState = createEmptyProjectState();
    expect(emptyState.projectTitle).toMatch(/^未命名播客工程_\d{8}$/);
    expect(isDefaultUntitledProjectTitle(emptyState.projectTitle)).toBe(true);
  });
});
