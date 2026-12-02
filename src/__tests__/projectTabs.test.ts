import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  findBestTabForPlan,
  findExistingTabByFilePath,
  findFallbackEditingTabForPublish,
  hasEditableTranscriptContent,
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

  it('detects editable transcript content while ignoring placeholders and deleted/silence tokens', () => {
    const emptyProj = createEmptyProjectState();
    expect(hasEditableTranscriptContent(emptyProj)).toBe(false);

    const placeholderProj = createEmptyProjectState();
    placeholderProj.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '开场',
        tokens: [
          {
            id: 't1',
            type: 'word',
            text: '[语音 00:01.2]',
            sourceStartMs: 0,
            sourceEndMs: 1200,
            durationSec: 1.2,
            origDurationSec: 1.2,
          },
          {
            id: 't2',
            type: 'silence',
            text: '',
            sourceStartMs: 1200,
            sourceEndMs: 2000,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 't3',
            type: 'word',
            text: '被删除词',
            sourceStartMs: 2000,
            sourceEndMs: 2500,
            durationSec: 0.5,
            origDurationSec: 0.5,
            deleted: true,
          },
        ],
      },
    ];
    expect(hasEditableTranscriptContent(placeholderProj)).toBe(false);

    const validProj = createEmptyProjectState();
    validProj.blocks = [
      {
        blockId: 'b2',
        speakerId: 'sp_1',
        chapterTitle: '正片',
        tokens: [
          {
            id: 't4',
            type: 'word',
            text: '欢迎来到本期播客',
            sourceStartMs: 0,
            sourceEndMs: 1500,
            durationSec: 1.5,
            origDurationSec: 1.5,
          },
        ],
      },
    ];
    expect(hasEditableTranscriptContent(validProj)).toBe(true);
  });

  it('finds best matching tab for a plan by linkedProjectPath or linkedPlanId without matching blank plan tabs', () => {
    const blankPlanTab = makeTab('t_plan', '空白规划单');
    blankPlanTab.state.linkedPlanId = 'plan_1';
    blankPlanTab.state.workspaceLayout = 'plan';

    const editingTabByPlan = makeTab('t_edit', '正在剪辑的第1期');
    editingTabByPlan.state.linkedPlanId = 'plan_1';
    editingTabByPlan.state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '开场',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '大家好',
            sourceStartMs: 0,
            sourceEndMs: 800,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
        ],
      },
    ];

    const editingTabByPath = makeTab('t_path', '按路径关联的工程', '/tmp/ep2.podcraft');
    editingTabByPath.state.tracks = [
      {
        id: 'sp_1',
        name: '主播',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [],
        solo: false,
        muted: false,
      },
    ];

    const tabs = [blankPlanTab, editingTabByPlan, editingTabByPath];

    expect(findBestTabForPlan(tabs, { id: 'plan_1' })?.id).toBe('t_edit');
    expect(
      findBestTabForPlan(tabs, { id: 'plan_1', linkedProjectPath: '/tmp/ep2.podcraft' })?.id
    ).toBe('t_path');
    expect(findBestTabForPlan([blankPlanTab], { id: 'plan_1' })).toBeUndefined();
  });

  it('finds fallback editing tab for blank publish workspace only when unambiguous', () => {
    const publishTab = makeTab('t_pub', '空白发布页');
    publishTab.state.workspaceLayout = 'publish';

    const editTab1 = makeTab('t_edit_1', '剪辑工程 A');
    editTab1.state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '正片',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '正文内容',
            sourceStartMs: 0,
            sourceEndMs: 1000,
            durationSec: 1,
            origDurationSec: 1,
          },
        ],
      },
    ];

    const editTab2 = makeTab('t_edit_2', '剪辑工程 B');
    editTab2.state.blocks = editTab1.state.blocks;

    expect(
      findFallbackEditingTabForPublish([publishTab, editTab1], 't_pub', publishTab.state)?.id
    ).toBe('t_edit_1');
    expect(
      findFallbackEditingTabForPublish(
        [publishTab, editTab1, editTab2],
        't_pub',
        publishTab.state
      )
    ).toBeUndefined();

    publishTab.state.linkedPlanId = 'plan_b';
    editTab2.state.linkedPlanId = 'plan_b';
    expect(
      findFallbackEditingTabForPublish(
        [publishTab, editTab1, editTab2],
        't_pub',
        publishTab.state
      )?.id
    ).toBe('t_edit_2');
  });
});
