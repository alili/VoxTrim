import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  applyWaveformSelectionToBlocks,
  buildEdlKeepSegments,
  computeEditedTimeline,
  computeWordGapSnapPointsSec,
  isAtomicIndivisibleWordToken,
  optimizeSnapCutSourceMs,
} from '../engine/timelineEngine';
import {
  applyWaveformSeamSmoothing,
  buildWaveformLodPyramid,
  HiResWaveformEnvelope,
} from '../engine/waveformEnvelopeLoader';
import { buildEqualPowerFadeCurve } from '../engine/audioPreviewEngine';
import type { PodcastProjectState } from '../types/podcast';

function buildSyntheticHiResEnvelope(
  durationMs: number,
  binMs: number,
  ampAtMs: (ms: number) => number
): HiResWaveformEnvelope {
  const numBins = Math.ceil(durationMs / binMs);
  const triples = new Uint16Array(numBins * 3);
  for (let i = 0; i < numBins; i++) {
    const tMs = (i + 0.5) * binMs;
    const amp = Math.max(0, Math.min(1, ampAtMs(tMs)));
    const u16 = Math.round(amp * 65535);
    const rmsU16 = Math.round(amp * 0.65 * 65535);
    triples[i * 3] = u16;
    triples[i * 3 + 1] = u16;
    triples[i * 3 + 2] = rmsU16;
  }
  return {
    binMs,
    numBins,
    durationMs,
    triples,
    lodLevels: buildWaveformLodPyramid(triples, numBins),
    noiseFloorPeak: 0.01,
    noiseFloorRms: 0.006,
    p95Peak: 0.8,
    p992Peak: 0.9,
  };
}

function buildSingleWordTestState(durationMs = 3000): PodcastProjectState {
  const base = createEmptyProjectState();
  return {
    ...base,
    coldOpenEnabled: false,
    tracks: [
      {
        id: 'sp_1',
        name: 'Host',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '/tmp/host.wav',
        durationMs,
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 100,
        peaks: Array.from({ length: Math.round(durationMs / 10) }, () => 0.5),
        solo: false,
        muted: false,
      },
    ],
    blocks: [],
  };
}

describe('smartSnapCut & seam waveform smoothing', () => {
  it('identifies atomic single-character Chinese and single English word tokens correctly', () => {
    expect(
      isAtomicIndivisibleWordToken({
        id: 'a1',
        type: 'word',
        text: '好，',
        sourceStartMs: 0,
        sourceEndMs: 300,
        durationSec: 0.3,
        origDurationSec: 0.3,
      })
    ).toBe(true);
    expect(
      isAtomicIndivisibleWordToken({
        id: 'a2',
        type: 'word',
        text: 'podcast',
        sourceStartMs: 0,
        sourceEndMs: 400,
        durationSec: 0.4,
        origDurationSec: 0.4,
      })
    ).toBe(true);
    expect(
      isAtomicIndivisibleWordToken({
        id: 'a3',
        type: 'word',
        text: '今天天气',
        sourceStartMs: 0,
        sourceEndMs: 800,
        durationSec: 0.8,
        origDurationSec: 0.8,
      })
    ).toBe(false);
  });

  it('prevents cutting an atomic single-char word in half in snap mode while preserving free mode exact cut', () => {
    const state = buildSingleWordTestState(2000);
    // 单字「好」在 [500ms..900ms]（400ms），全段都是人声活跃能量
    const hiRes = buildSyntheticHiResEnvelope(2000, 5, (ms) =>
      ms >= 510 && ms <= 890 ? 0.72 : 0.008
    );
    state.blocks = [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '单字防切半',
        tokens: [
          {
            id: 'w_pre',
            type: 'word',
            text: '嗯',
            sourceStartMs: 0,
            sourceEndMs: 450,
            durationSec: 0.45,
            origDurationSec: 0.45,
          },
          {
            id: 'w_hao',
            type: 'word',
            text: '好',
            sourceStartMs: 500,
            sourceEndMs: 900,
            durationSec: 0.4,
            origDurationSec: 0.4,
          },
          {
            id: 'w_post',
            type: 'word',
            text: '啊',
            sourceStartMs: 950,
            sourceEndMs: 1400,
            durationSec: 0.45,
            origDurationSec: 0.45,
          },
        ],
      },
    ];
    const envMap = new Map([['sp_1', hiRes]]);

    // 1. snap 模式下框选落入「好」的中段（或覆盖 < 45% 的人声主体）：不许切半，完整保留「好」
    const midSnap = applyWaveformSelectionToBlocks(
      state,
      0.62,
      0.76,
      'ripple_all',
      undefined,
      { mode: 'snap', hiResEnvelopes: envMap }
    );
    const haoMid = midSnap.nextBlocks[0].tokens.find((t) => t.id === 'w_hao');
    expect(haoMid?.deleted).toBeFalsy();
    expect(haoMid?.sourceStartMs).toBe(500);
    expect(haoMid?.durationSec).toBeCloseTo(0.4, 3);
    expect(midSnap.nextBlocks[0].tokens.some((t) => t.id.includes('__tail_'))).toBe(false);

    // 2. snap 模式下覆盖 >= 45%（例如 [0.50..0.72]，占 55%）：整字干净删除
    const majorSnap = applyWaveformSelectionToBlocks(
      state,
      0.5,
      0.72,
      'ripple_all',
      undefined,
      { mode: 'snap', hiResEnvelopes: envMap }
    );
    const haoMajor = majorSnap.nextBlocks[0].tokens.find((t) => t.id === 'w_hao');
    expect(haoMajor?.deleted).toBe(true);

    // 3. free 模式下中段框选 [0.62..0.76]：依然严格精确切分
    const freeCut = applyWaveformSelectionToBlocks(
      state,
      0.62,
      0.76,
      'ripple_all',
      undefined,
      { mode: 'free', hiResEnvelopes: envMap }
    );
    expect(freeCut.nextBlocks[0].tokens.some((t) => t.id.includes('__tail_'))).toBe(true);
  });

  it('optimizes cut endpoints away from active vowel peaks into nearby acoustic valleys', () => {
    const state = buildSingleWordTestState(3000);
    // 音节1活跃在 [200..660ms]，低谷在 [660..730ms]，音节2活跃在 [730..1200ms]
    const hiRes = buildSyntheticHiResEnvelope(3000, 5, (ms) => {
      if (ms >= 200 && ms <= 655) return 0.76;
      if (ms >= 735 && ms <= 1200) return 0.78;
      return 0.008;
    });
    const envMap = new Map([['sp_1', hiRes]]);

    // left_keep_end：切点 620ms 落在音节1尾音中，应向后逃逸至波谷（>= 660ms）保全音节1
    const leftOpt = optimizeSnapCutSourceMs({
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      targetSourceMs: 620,
      role: 'left_keep_end',
      minBoundMs: 550,
      maxBoundMs: 720,
      speakerId: 'sp_1',
      hiResEnvelopes: envMap,
    });
    expect(leftOpt.escapedActiveSyllable).toBe(true);
    expect(leftOpt.sourceMs).toBeGreaterThanOrEqual(660);
    expect(leftOpt.sourceMs).toBeLessThanOrEqual(685);

    // right_keep_start：切点 775ms 落在音节2起音中，应向前逃逸至波谷（<= 735ms）保全音节2声母
    const rightOpt = optimizeSnapCutSourceMs({
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      targetSourceMs: 775,
      role: 'right_keep_start',
      minBoundMs: 680,
      maxBoundMs: 850,
      speakerId: 'sp_1',
      hiResEnvelopes: envMap,
    });
    expect(rightOpt.escapedActiveSyllable).toBe(true);
    expect(rightOpt.sourceMs).toBeLessThanOrEqual(735);
    expect(rightOpt.sourceMs).toBeGreaterThanOrEqual(710);
  });

  it('Pass 3 protects adjacent kept words when ASR timestamps slightly clip their edges', () => {
    const state = buildSingleWordTestState(3000);
    // 「今天」实际声学结束于 760ms（ASR 误标为 720ms）；「呃」在 790..1100ms；「我们」实际声学始于 1140ms（ASR 误标为 1180ms）
    const hiRes = buildSyntheticHiResEnvelope(3000, 5, (ms) => {
      if (ms >= 100 && ms <= 755) return 0.74; // 「今天」尾音延伸到 755ms
      if (ms >= 820 && ms <= 1070) return 0.65; // 口癖「呃」
      if (ms >= 1145 && ms <= 1800) return 0.76; // 「我们」声母提前至 1145ms
      return 0.008;
    });
    state.blocks = [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '护边测试',
        tokens: [
          {
            id: 'w_left',
            type: 'word',
            text: '今天',
            sourceStartMs: 100,
            sourceEndMs: 720,
            durationSec: 0.62,
            origDurationSec: 0.62,
          },
          {
            id: 'w_filler',
            type: 'word',
            text: '呃',
            sourceStartMs: 790,
            sourceEndMs: 1100,
            durationSec: 0.31,
            origDurationSec: 0.31,
          },
          {
            id: 'w_right',
            type: 'word',
            text: '我们',
            sourceStartMs: 1180,
            sourceEndMs: 1800,
            durationSec: 0.62,
            origDurationSec: 0.62,
          },
        ],
      },
    ];

    const outcome = applyWaveformSelectionToBlocks(
      state,
      0.8,
      1.09,
      'ripple_all',
      undefined,
      { mode: 'snap', hiResEnvelopes: new Map([['sp_1', hiRes]]) }
    );
    expect(outcome.seamOptimizedCount).toBeGreaterThanOrEqual(2);
    const keptLeft = outcome.nextBlocks[0].tokens.find((t) => t.id === 'w_left')!;
    const keptRight = outcome.nextBlocks[0].tokens.find((t) => t.id === 'w_right')!;
    expect(keptLeft.sourceEndMs).toBeGreaterThanOrEqual(755);
    expect(keptRight.sourceStartMs).toBeLessThanOrEqual(1145);

    const edl = buildEdlKeepSegments(
      { ...state, blocks: outcome.nextBlocks },
      { hiResEnvelopes: new Map([['sp_1', hiRes]]) }
    );
    expect(edl.length).toBeGreaterThanOrEqual(2);
  });

  it('refines computeWordGapSnapPointsSec toward acoustic valley when hiResEnvelopes are provided', () => {
    const state = buildSingleWordTestState(2500);
    // w1: [0..1000ms], w2: [1100..2000ms] (中点 1.05s)，真实声学最低谷在 1020ms
    const hiRes = buildSyntheticHiResEnvelope(2500, 5, (ms) => {
      if (ms < 995) return 0.7;
      if (ms >= 1005 && ms <= 1030) return 0.006; // 最低谷在 ~1018ms
      if (ms >= 1040 && ms <= 1085) return 0.18; // 气息噪点
      return 0.7;
    });
    state.blocks = [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '吸附微调',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '第一',
            sourceStartMs: 0,
            sourceEndMs: 1000,
            durationSec: 1.0,
            origDurationSec: 1.0,
          },
          {
            id: 'w2',
            type: 'word',
            text: '第二',
            sourceStartMs: 1100,
            sourceEndMs: 2000,
            durationSec: 0.9,
            origDurationSec: 0.9,
          },
        ],
      },
    ];
    const tl = computeEditedTimeline(state);

    // 不传声学参数：保持旧行为中点 1.05
    expect(computeWordGapSnapPointsSec(tl)).toEqual([0, 1.05, 2]);

    // 传入声学参数：自动向 1.015~1.025 真实波谷偏移
    const refined = computeWordGapSnapPointsSec(tl, {
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      hiResEnvelopes: new Map([['sp_1', hiRes]]),
    });
    expect(refined.length).toBe(3);
    expect(refined[1]).toBeGreaterThanOrEqual(1.005);
    expect(refined[1]).toBeLessThanOrEqual(1.032);
  });

  it('applyWaveformSeamSmoothing smooths step discontinuities at cut seams without altering outside columns', () => {
    const n = 40;
    const posAmp = new Float32Array(n);
    const negAmp = new Float32Array(n);
    const rmsAmp = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = i < 20 ? 10 : 30;
      posAmp[i] = v;
      negAmp[i] = v;
      rmsAmp[i] = v * 0.6;
    }
    applyWaveformSeamSmoothing({
      sampleCount: n,
      posAmp,
      negAmp,
      rmsAmp,
      seamIndices: [20],
      halfRadiusCols: 3,
    });
    // 窗口外保持完全不变
    expect(posAmp[0]).toBe(10);
    expect(posAmp[15]).toBe(10);
    expect(posAmp[25]).toBe(30);
    expect(posAmp[39]).toBe(30);
    // 接缝处的跳变被平滑过渡（不再是 10 -> 30 陡崖）
    expect(posAmp[19]).toBeGreaterThan(10);
    expect(posAmp[20]).toBeLessThan(30);
    expect(posAmp[20]).toBeGreaterThan(15);
    expect(rmsAmp[20]).toBeLessThanOrEqual(Math.max(posAmp[20], negAmp[20]) * 0.92 + 1e-4);
  });

  it('buildEqualPowerFadeCurve preserves constant equal-power sum (cos^2 + sin^2 == gain^2)', () => {
    const targetGain = 0.85;
    const outCurve = buildEqualPowerFadeCurve(targetGain, 0.0001, 'out', 32);
    const inCurve = buildEqualPowerFadeCurve(0.0001, targetGain, 'in', 32);
    expect(outCurve.length).toBe(32);
    expect(inCurve.length).toBe(32);
    expect(outCurve[0]).toBeCloseTo(targetGain, 4);
    expect(outCurve[31]).toBeCloseTo(0.0001, 4);
    expect(inCurve[0]).toBeCloseTo(0.0001, 4);
    expect(inCurve[31]).toBeCloseTo(targetGain, 4);
    for (let i = 1; i < 31; i++) {
      const sumSq = outCurve[i] * outCurve[i] + inCurve[i] * inCurve[i];
      expect(sumSq).toBeCloseTo(targetGain * targetGain, 3);
      expect(outCurve[i]).toBeLessThanOrEqual(outCurve[i - 1]);
      expect(inCurve[i]).toBeGreaterThanOrEqual(inCurve[i - 1]);
    }
  });
});
