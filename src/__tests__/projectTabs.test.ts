import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  findExistingTabByFilePath,
  ProjectTabSnapshot,
  resolveNextTabAfterClose,
  WELCOME_TAB_ID,
} from '../engine/projectTabs';

function makeTab(id: string, title: string, filePath?: string): ProjectTabSnapshot {
  return {
    id,
    state: {
      ...createEmptyProjectState(),
      projectTitle: title,
      projectFilePath: filePath,
    },
    isDirty: false,
    playheadSec: 0,
    lastAutoSavedAt: null,
    undoStack: [],
    createdAtMs: Date.now(),
  };
}

describe('projectTabs helpers', () => {
  it('finds existing open tab by matching projectFilePath', () => {
    const tabs = [
      makeTab('t1', '第1期', '/tmp/ep1.podcraft'),
      makeTab('t2', '第2期', '/tmp/ep2.podcraft'),
    ];
    expect(findExistingTabByFilePath(tabs, '/tmp/ep2.podcraft')?.id).toBe('t2');
    expect(findExistingTabByFilePath(tabs, ' /tmp/ep1.podcraft ')?.id).toBe('t1');
    expect(findExistingTabByFilePath(tabs, '/tmp/ep3.podcraft')).toBeUndefined();
    expect(findExistingTabByFilePath(tabs, '')).toBeUndefined();
  });

  it('resolves next active tab when closing active or inactive tabs', () => {
    const tabs = [
      makeTab('t1', '第1期'),
      makeTab('t2', '第2期'),
      makeTab('t3', '第3期'),
    ];

    // Closing inactive tab keeps activeTabId unchanged
    const res1 = resolveNextTabAfterClose(tabs, 't1', 't2');
    expect(res1.nextTabs.map((t) => t.id)).toEqual(['t2', 't3']);
    expect(res1.nextActiveTabId).toBe('t2');

    // Closing middle active tab selects neighbor
    const res2 = resolveNextTabAfterClose(tabs, 't2', 't2');
    expect(res2.nextTabs.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(res2.nextActiveTabId).toBe('t3');

    // Closing last remaining tab falls back to WELCOME_TAB_ID
    const res3 = resolveNextTabAfterClose([tabs[0]], 't1', 't1');
    expect(res3.nextTabs).toEqual([]);
    expect(res3.nextActiveTabId).toBe(WELCOME_TAB_ID);
  });
});
