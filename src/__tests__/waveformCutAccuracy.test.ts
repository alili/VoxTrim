import { describe, expect, it } from 'vitest';
import {
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
  createEmptyProjectState,
} from '../data/emptyProject';
import {
  applyBleepSelectionToProject,
  applyWaveformSelectionToBlocks,
  computeEditedTimeline,
  computeResizedSelectionRange,
  hitTestSelectionEdge,
} from '../engine/timelineEngine';
import { resolveEditedPlayheadToSource } from '../engine/audioPreviewEngine';
import type { PodcastProjectState } from '../types/podcast';

type Interval = [number, number];

function mergeIntervals(intervals: Interval[]): Interval[] {
  const valid = intervals
    .filter(([s, e]) => e > s + 1e-6)
    .sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [s, e] of valid) {
    const prev = merged[merged.length - 1];
    if (!prev || s > prev[1] + 1e-4) {
      merged.push([s, e]);
    } else {
      prev[1] = Math.max(prev[1], e);
    }
  }
  return merged;
}

function sumIntervals(intervals: Interval[]): number {
  return intervals.reduce((acc, [s, e]) => acc + Math.max(0, e - s), 0);
}

function intersectIntervals(aList: Interval[], bList: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [as, ae] of aList) {
    for (const [bs, be] of bList) {
      const s = Math.max(as, bs);
      const e = Math.min(ae, be);
      if (e > s + 1e-6) out.push([s, e]);
    }
  }
  return mergeIntervals(out);
}

function buildLinearGapTestProject(): PodcastProjectState {
  const base = createEmptyProjectState();
  return {
    ...base,
    tracks: [
      {
        id: 'sp_1',
        name: 'Host',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '/tmp/host.wav',
        durationMs: 4000,
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 100,
        peaks: [0.2, 0.4, 0.3, 0.2],
        solo: false,
        muted: false,
      },
    ],
    blocks: [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '测试段落',
        tokens: [
          {
            id: 'tok_A',
            type: 'word',
            text: '开始',
            sourceStartMs: 0,
            sourceEndMs: 1000,
            durationSec: 1.0,
            origDurationSec: 1.0,
          },
          {
            id: 'tok_X',
            type: 'word',
            text: '中间',
            sourceStartMs: 1300,
            sourceEndMs: 2000,
            durationSec: 0.7,
            origDurationSec: 0.7,
          },
          {
            id: 'tok_B',
            type: 'word',
            text: '继续',
            sourceStartMs: 2000,
            sourceEndMs: 3000,
            durationSec: 1.0,
            origDurationSec: 1.0,
          },
          {
            id: 'tok_C',
            type: 'word',
            text: '结尾',
            sourceStartMs: 3300,
            sourceEndMs: 4000,
            durationSec: 0.7,
            origDurationSec: 0.7,
          },
        ],
      },
    ],
  };
}

function assertPlaysExactlyComplement(stateAfter: PodcastProjectState, s: number, e: number) {
  const tl = computeEditedTimeline(stateAfter);
  const playedUnion = mergeIntervals(
    tl.playbackSpans.map((sp) => [sp.sourceStartSec, sp.sourceEndSec] as Interval)
  );
  const expected: Interval[] = mergeIntervals([
    [0, s],
    [e, 4.0],
  ]);

  const overlapLen = sumIntervals(intersectIntervals(playedUnion, expected));
  const symDiff = sumIntervals(playedUnion) + sumIntervals(expected) - 2 * overlapLen;
  const leakedCutLen = sumIntervals(intersectIntervals(playedUnion, [[s, e]]));

  expect(symDiff).toBeLessThanOrEqual(0.03);
  expect(leakedCutLen).toBeLessThanOrEqual(0.02);
  expect(Math.abs(tl.totalEditedDurationSec - (4.0 - (e - s)))).toBeLessThanOrEqual(0.03);
}

describe('waveformCutAccuracy (free-mode source audio fidelity)', () => {
  it('starts with an identity 1:1 playbackSpan across [0, 4.0]', () => {
    const state = buildLinearGapTestProject();
    const tl = computeEditedTimeline(state);
    expect(tl.playbackSpans).toHaveLength(1);
    expect(tl.playbackSpans[0].editedStartSec).toBe(0);
    expect(tl.playbackSpans[0].editedEndSec).toBe(4.0);
    expect(tl.playbackSpans[0].sourceStartSec).toBe(0);
    expect(tl.playbackSpans[0].sourceEndSec).toBe(4.0);
    expect(tl.totalEditedDurationSec).toBe(4.0);
  });

  const cases: Array<{ name: string; s: number; e: number }> = [
    { name: 'trailing half of gap + leading edge of X [1.1, 1.5]', s: 1.1, e: 1.5 },
    { name: 'trailing half of gap + entire X before B [1.15, 2.0]', s: 1.15, e: 2.0 },
    { name: 'strictly inside natural gap [1.1, 1.2]', s: 1.1, e: 1.2 },
    { name: 'mid-word split inside B [2.3, 2.6]', s: 2.3, e: 2.6 },
    { name: 'tail of A + leading half of gap [0.8, 1.2]', s: 0.8, e: 1.2 },
  ];

  for (const tc of cases) {
    it(`plays exact complement [0, 4.0] \\ [${tc.s}, ${tc.e}] for ${tc.name}`, () => {
      const state = buildLinearGapTestProject();
      const outcome = applyWaveformSelectionToBlocks(
        state,
        tc.s,
        tc.e,
        'ripple_all',
        undefined,
        { mode: 'free' }
      );
      const nextState: PodcastProjectState = { ...state, blocks: outcome.nextBlocks };
      assertPlaysExactlyComplement(nextState, tc.s, tc.e);
    });
  }

  it('bleep_range 部分框选长词中段时精确拆分为左正常 + 中消音 + 右正常且总时长不变', () => {
    const state = buildLinearGapTestProject();
    // 词 B 位于 [2.0, 3.0]（1000ms），框选其中段 [2.25, 2.65] 进行消音
    const outcome = applyWaveformSelectionToBlocks(
      state,
      2.25,
      2.65,
      'bleep_range',
      undefined,
      { mode: 'free' }
    );
    const nextState: PodcastProjectState = { ...state, blocks: outcome.nextBlocks };
    const tl = computeEditedTimeline(nextState);
    expect(tl.totalEditedDurationSec).toBeCloseTo(4.0, 3);

    const bleepedTokens = outcome.nextBlocks
      .flatMap((b) => b.tokens)
      .filter((t) => t.bleeped);
    expect(bleepedTokens).toHaveLength(1);
    expect(bleepedTokens[0].sourceStartMs).toBe(2250);
    expect(bleepedTokens[0].sourceEndMs).toBe(2650);
    expect(bleepedTokens[0].durationSec).toBeCloseTo(0.4, 3);

    const wordTokensAroundB = outcome.nextBlocks[0].tokens.filter(
      (t) => t.sourceStartMs >= 2000 && t.sourceEndMs <= 3000
    );
    expect(wordTokensAroundB).toHaveLength(3);
    expect(Boolean(wordTokensAroundB[0].bleeped)).toBe(false);
    expect(Boolean(wordTokensAroundB[1].bleeped)).toBe(true);
    expect(Boolean(wordTokensAroundB[2].bleeped)).toBe(false);
  });

  it('applyBleepSelectionToProject 精确框选词中段时不拆改文字 token 且仅在精确区间触发消音', () => {
    const state = buildLinearGapTestProject();
    const outcome = applyBleepSelectionToProject(state, 2.25, 2.65);

    // 不修改 blocks 中的任何文字 token，也不改变总时长
    expect(outcome.nextState.blocks).toBe(state.blocks);
    expect(outcome.addedRanges).toHaveLength(1);
    expect(outcome.addedRanges[0].sourceStartMs).toBe(2250);
    expect(outcome.addedRanges[0].sourceEndMs).toBe(2650);
    expect(outcome.bleepDurationSec).toBeCloseTo(0.4, 3);

    const tl = computeEditedTimeline(outcome.nextState);
    expect(tl.totalEditedDurationSec).toBeCloseTo(4.0, 3);

    expect(resolveEditedPlayheadToSource(outcome.nextState, tl, 2.15).isBleeped).toBe(false);
    expect(resolveEditedPlayheadToSource(outcome.nextState, tl, 2.45).isBleeped).toBe(true);
    expect(resolveEditedPlayheadToSource(outcome.nextState, tl, 2.75).isBleeped).toBe(false);
  });

  it('applyBleepSelectionToProject 支持无文字纯空白区间与擦边选区且不吸附整词', () => {
    const state = buildLinearGapTestProject();
    // 1. 纯空白间隙 [1.05, 1.25]
    const gapRes = applyBleepSelectionToProject(state, 1.05, 1.25);
    expect(gapRes.addedRanges).toHaveLength(1);
    expect(gapRes.addedRanges[0].sourceStartMs).toBe(1050);
    expect(gapRes.addedRanges[0].sourceEndMs).toBe(1250);
    const gapTl = computeEditedTimeline(gapRes.nextState);
    expect(resolveEditedPlayheadToSource(gapRes.nextState, gapTl, 1.15).isBleeped).toBe(true);

    // 2. 仅擦边词 B 末尾 20ms [2.98, 3.15]：不会把词 B [2.0, 3.0] 整词吸附成消音
    const edgeRes = applyBleepSelectionToProject(gapRes.nextState, 2.98, 3.15);
    const edgeTl = computeEditedTimeline(edgeRes.nextState);
    expect(resolveEditedPlayheadToSource(edgeRes.nextState, edgeTl, 2.5).isBleeped).toBe(false);
    expect(resolveEditedPlayheadToSource(edgeRes.nextState, edgeTl, 3.05).isBleeped).toBe(true);

    // 3. .podcraft 序列化与解析往返保留 bleepRanges
    const json = serializeProjectToPodcraftJson(edgeRes.nextState);
    const reloaded = parsePodcraftProjectJson(json);
    expect(reloaded.bleepRanges).toEqual(edgeRes.nextState.bleepRanges);
  });

  it('hitTestSelectionEdge 与 computeResizedSelectionRange 支持左右抓手精确命中与不反转缩放', () => {
    expect(hitTestSelectionEdge(100, 100, 220, 8)).toBe('left');
    expect(hitTestSelectionEdge(106, 100, 220, 8)).toBe('left');
    expect(hitTestSelectionEdge(218, 100, 220, 8)).toBe('right');
    expect(hitTestSelectionEdge(160, 100, 220, 8)).toBeNull();

    // 窄选区（左右热区重叠）按更近一侧命中
    expect(hitTestSelectionEdge(101, 100, 110, 8)).toBe('left');
    expect(hitTestSelectionEdge(109, 100, 110, 8)).toBe('right');

    // 拖动左抓手收紧/拉宽
    expect(computeResizedSelectionRange('left', 0.6, 0.35, 0.01)).toEqual([0.35, 0.6]);
    // 拖过右固定端时保持最小跨度不反转
    expect(computeResizedSelectionRange('left', 0.6, 0.85, 0.02)).toEqual([0.58, 0.6]);

    // 拖动右抓手收紧/拉宽及越界钳位
    expect(computeResizedSelectionRange('right', 0.2, 0.75, 0.01)).toEqual([0.2, 0.75]);
    expect(computeResizedSelectionRange('right', 0.2, 0.1, 0.02)).toEqual([0.2, 0.22]);
    expect(computeResizedSelectionRange('right', 0.2, 1.2, 0.02)).toEqual([0.2, 1]);
    expect(computeResizedSelectionRange('left', 0.6, -0.3, 0.02)).toEqual([0, 0.6]);
  });
});
