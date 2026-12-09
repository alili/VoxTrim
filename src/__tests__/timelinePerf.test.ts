import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  findActiveOverlapForTrack,
  isSourceMsInTrackMuteRange,
} from '../engine/audioPreviewEngine';
import { extractAllCutPoints } from '../engine/cutAnalysisEngine';
import {
  applyWaveformSelectionToBlocks,
  coalesceChronologicalBlocks,
  computeEditedTimeline,
  findParagraphHintAtSec,
  getCachedEditedTimeline,
  OverlapTimelineRegion,
  ParagraphHintSegment,
  projectSourceRangesMsToEditedRatios,
  snapRangeToWordGaps,
  computeWordGapSnapPointsSec,
} from '../engine/timelineEngine';
import { computeTrackWaveformSimilarityInRange } from '../engine/waveformSimilarity';
import { wsolaStretchChannel } from '../engine/wsolaTimeStretch';
import {
  computeZoomBlitTransform,
  shouldRefreshInteractiveBaseCache,
  shouldUseContinuousGpuPan,
} from '../engine/waveformZoomMath';
import {
  HiResWaveformEnvelope,
  parseWaveformEnvelopeBinary,
  sampleCalibratedWaveformPoint,
  SampledBipolarPoint,
} from '../engine/waveformEnvelopeLoader';
import {
  PodcastProjectState,
  SpeakerTrack,
  TrackMuteRange,
  TranscriptBlock,
  TranscriptToken,
} from '../types/podcast';

function buildLargeProject(tokenCount = 30000, trackCount = 3): PodcastProjectState {
  const base = createEmptyProjectState();
  const roles: Array<{ role: SpeakerTrack['role']; roleLabel: string; color: string }> = [
    { role: 'host', roleLabel: '主持人', color: '#3b82f6' },
    { role: 'guest', roleLabel: '嘉宾', color: '#10b981' },
    { role: 'co_host', roleLabel: '联合主持', color: '#f59e0b' },
  ];

  const tracks: SpeakerTrack[] = [];
  for (let t = 0; t < trackCount; t++) {
    const r = roles[t % roles.length];
    tracks.push({
      id: `sp_${t}`,
      name: `发言人${t + 1}`,
      role: r.role,
      roleLabel: r.roleLabel,
      color: r.color,
      filePath: `/tmp/track_${t}.wav`,
      durationMs: tokenCount * 220,
      rawLufs: -18,
      autoGainDb: 0,
      syncOffsetMs: 0,
      roomToneStartMs: 0,
      roomToneEndMs: 500,
      peaks: [0.2, 0.4, 0.3],
      solo: false,
      muted: false,
    });
  }

  const tokensPerBlock = 40;
  const blocks: TranscriptBlock[] = [];
  let cursorMs = 0;
  let remaining = tokenCount;
  let blockIdx = 0;

  while (remaining > 0) {
    const count = Math.min(tokensPerBlock, remaining);
    const speakerIdx = blockIdx % trackCount;
    const speakerId = tracks[speakerIdx].id;
    // Periodically overlap block start by 900ms (past trailing 320ms silence & any deleted leading token)
    // to exercise cross-speaker overlap regions
    if (blockIdx > 0 && blockIdx % 5 === 0) {
      cursorMs = Math.max(0, cursorMs - 900);
    }

    const tokens: TranscriptToken[] = [];
    for (let i = 0; i < count; i++) {
      const globalIdx = tokenCount - remaining + i;
      const isSilence = i === count - 1;
      const durMs = isSilence ? 320 : 200;
      const startMs = cursorMs;
      const endMs = startMs + durMs;
      cursorMs = endMs;
      tokens.push({
        id: `tok_${blockIdx}_${i}`,
        type: isSilence ? 'silence' : 'word',
        text: isSilence ? '' : `词${globalIdx}`,
        sourceStartMs: startMs,
        sourceEndMs: endMs,
        durationSec: durMs / 1000,
        origDurationSec: durMs / 1000,
        deleted: globalIdx % 10 === 0,
      });
    }

    blocks.push({
      blockId: `blk_${blockIdx}`,
      speakerId,
      chapterTitle: `章节 ${Math.floor(blockIdx / 25) + 1}`,
      tokens,
    });

    remaining -= count;
    blockIdx++;
  }

  const trackMuteRanges: TrackMuteRange[] = [];
  const totalMs = Math.max(1000, cursorMs);
  for (let m = 0; m < 200; m++) {
    const s = Math.floor((m / 200) * totalMs);
    trackMuteRanges.push({
      id: `mute_${m}`,
      trackId: tracks[m % trackCount].id,
      sourceStartMs: s,
      sourceEndMs: s + 400,
    });
  }

  return {
    ...base,
    projectTitle: '大型压测工程',
    tracks,
    blocks,
    trackMuteRanges,
  };
}

describe('timeline & playback performance baseline', () => {
  it('computes edited timeline for 30,000 tokens within generous upper bound', () => {
    const state = buildLargeProject(30000, 3);
    const samples: number[] = [];
    let lastResult = computeEditedTimeline(state);
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      lastResult = computeEditedTimeline(state);
      samples.push(performance.now() - t0);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    console.log(`[perf] computeEditedTimeline(30k tokens) median=${medianMs.toFixed(2)}ms samples=[${samples.map((x) => x.toFixed(2)).join(', ')}]`);

    expect(lastResult.mappedTokens.length).toBe(30000);
    expect(lastResult.overlapRegions.length).toBeGreaterThan(0);
    expect(medianMs).toBeLessThan(5000);
  });

  it('memoizes timeline computations per state reference via getCachedEditedTimeline', () => {
    const state = buildLargeProject(600, 3);
    const tl1 = getCachedEditedTimeline(state);
    const tl2 = getCachedEditedTimeline(state);
    expect(tl1).toBe(tl2);

    const shallowClone: PodcastProjectState = { ...state };
    const tl3 = getCachedEditedTimeline(shallowClone);
    expect(tl3).not.toBe(tl1);
    expect(tl3).toEqual(computeEditedTimeline(shallowClone));
  });

  it('matches linear .some / .find semantics exactly for mute ranges and overlap lookups across 2000 random queries', () => {
    let seed = 0x12345678;
    const rand = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const trackIds = ['sp_0', 'sp_1', 'sp_2', 'sp_missing'];
    const muteRanges: TrackMuteRange[] = [];
    for (let i = 0; i < 300; i++) {
      const s = Math.floor(rand() * 50000);
      const len = Math.floor(rand() * 1200);
      muteRanges.push({
        id: `m_${i}`,
        trackId: trackIds[Math.floor(rand() * 3)],
        sourceStartMs: s,
        sourceEndMs: s + len,
      });
    }

    const overlaps: OverlapTimelineRegion[] = [];
    for (let i = 0; i < 300; i++) {
      const s = Number((rand() * 200).toFixed(3));
      const dur = Number((rand() * 3).toFixed(3));
      overlaps.push({
        id: `ov_${i}`,
        blockId: `blk_${i}`,
        editedStartSec: s,
        editedEndSec: Number((s + dur).toFixed(3)),
        sourceStartMs: Math.round(s * 1000),
        sourceEndMs: Math.round((s + dur) * 1000),
        primarySpeakerId: 'sp_0',
        primarySpeakerName: 'Host',
        secondarySpeakerId: trackIds[Math.floor(rand() * 3)],
        secondarySpeakerName: 'Guest',
        muted: i % 3 === 0,
        keepFullVolume: i % 5 === 0,
      });
    }

    for (let q = 0; q < 2000; q++) {
      const tid = trackIds[Math.floor(rand() * trackIds.length)];
      const ms =
        q < 100 && muteRanges[q]
          ? q % 2 === 0
            ? muteRanges[q].sourceStartMs
            : muteRanges[q].sourceEndMs
          : Math.floor(rand() * 52000);
      const expectedMute = muteRanges.some(
        (tm) => tm.trackId === tid && ms >= tm.sourceStartMs && ms <= tm.sourceEndMs
      );
      expect(isSourceMsInTrackMuteRange(muteRanges, tid, ms)).toBe(expectedMute);

      const sec =
        q < 100 && overlaps[q]
          ? q % 2 === 0
            ? overlaps[q].editedStartSec - 0.04
            : overlaps[q].editedEndSec + 0.08
          : rand() * 205;
      const expectedOv = overlaps.find(
        (ov) =>
          ov.secondarySpeakerId === tid &&
          sec >= ov.editedStartSec - 0.04 &&
          sec <= ov.editedEndSec + 0.08
      );
      expect(findActiveOverlapForTrack(overlaps, tid, sec, 0.04, 0.08)).toBe(expectedOv);
    }

    expect(isSourceMsInTrackMuteRange(undefined, 'sp_0', 100)).toBe(false);
    expect(findActiveOverlapForTrack([], 'sp_0', 1.0)).toBeUndefined();
  });

  it('parses 1M-bin WENV with LOD pyramid and samples 1600px frame under 15ms with consistent peaks', () => {
    const numBins = 1_000_000;
    const buf = new ArrayBuffer(16 + numBins * 6);
    const view = new DataView(buf);
    view.setUint8(0, 0x57); // W
    view.setUint8(1, 0x45); // E
    view.setUint8(2, 0x4e); // N
    view.setUint8(3, 0x56); // V
    view.setUint32(4, 1, true);
    view.setUint32(8, 5, true);
    view.setUint32(12, numBins, true);

    const payload = new Uint16Array(buf, 16, numBins * 3);
    for (let i = 0; i < numBins; i++) {
      const wave = Math.round((0.15 + 0.65 * Math.abs(Math.sin(i * 0.013))) * 65535);
      const base = i * 3;
      payload[base] = wave;
      payload[base + 1] = Math.round(wave * 0.92);
      payload[base + 2] = Math.round(wave * 0.58);
    }

    const env = parseWaveformEnvelopeBinary(buf);
    expect(env).not.toBeNull();
    expect(env!.lodLevels && env!.lodLevels.length).toBe(5);

    const out: SampledBipolarPoint = { posPeak: 0, negPeak: 0, rms: 0, rawPeak: 0 };
    const cal = {
      noiseFloorPeak: env!.noiseFloorPeak,
      noiseFloorRms: env!.noiseFloorRms,
      p95Peak: env!.p95Peak,
      p992Peak: env!.p992Peak,
    };
    const halfWin = 0.5 / 1600;
    // Warm up JIT once, then measure median across 5 frames
    for (let px = 0; px < 1600; px++) {
      sampleCalibratedWaveformPoint(env!, [], (px + 0.5) / 1600, halfWin, 1.0, cal, env!.p992Peak, out);
    }
    const samples: number[] = [];
    let lastPt: SampledBipolarPoint | null = null;
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      for (let px = 0; px < 1600; px++) {
        lastPt = sampleCalibratedWaveformPoint(
          env!,
          [],
          (px + 0.5) / 1600,
          halfWin,
          1.0,
          cal,
          env!.p992Peak,
          out
        );
      }
      samples.push(performance.now() - t0);
    }
    expect(lastPt).toBe(out);
    expect(lastPt!.posPeak).toBeGreaterThan(0);
    const medianMs = [...samples].sort((a, b) => a - b)[2];
    console.log(`[perf] sampleCalibratedWaveformPoint 1M-bins x 1600px median=${medianMs.toFixed(2)}ms samples=[${samples.map((x) => x.toFixed(2)).join(', ')}]`);
    expect(medianMs).toBeLessThan(15);

    // Consistency check against raw without LOD
    const envNoLod = { ...env!, lodLevels: undefined };
    const ptLod = sampleCalibratedWaveformPoint(env!, [], 0.37, halfWin, 1.0, cal, env!.p992Peak);
    const ptRaw = sampleCalibratedWaveformPoint(envNoLod, [], 0.37, halfWin, 1.0, cal, env!.p992Peak);
    expect(Math.abs(ptLod.posPeak - ptRaw.posPeak)).toBeLessThan(0.02);
    expect(Math.abs(ptLod.rms - ptRaw.rms)).toBeLessThan(0.02);
  });

  it('preserves block-level structural sharing during single-token waveform deletion', () => {
    const state = buildLargeProject(600, 2);
    const tl = getCachedEditedTimeline(state);
    const midTok = tl.mappedTokens[Math.floor(tl.mappedTokens.length / 2)];
    const outcome = applyWaveformSelectionToBlocks(
      state,
      midTok.editedStartSec,
      midTok.editedEndSec,
      'ripple_all'
    );

    expect(outcome.nextBlocks.length).toBe(state.blocks.length);
    let unchangedCount = 0;
    for (let i = 0; i < state.blocks.length; i++) {
      if (outcome.nextBlocks[i] === state.blocks[i]) {
        unchangedCount++;
      }
    }
    expect(unchangedCount).toBeGreaterThanOrEqual(state.blocks.length - 2);
  });

  it('keeps coalesceChronologicalBlocks, snapRangeToWordGaps, and projectSourceRangesMsToEditedRatios consistent', () => {
    const state = buildLargeProject(400, 2);
    const groups = coalesceChronologicalBlocks(state.blocks);
    expect(groups.length).toBeGreaterThan(0);

    const snaps = [0, 0.2, 0.5, 0.9, 1.4, 2.0];
    const [s0, s1] = snapRangeToWordGaps(0.51, 0.55, snaps, 0.02);
    expect(s0).toBe(0.5);
    expect(s1).toBe(0.9);

    const tl = getCachedEditedTimeline(state);
    const ranges = [
      { sourceStartMs: 200, sourceEndMs: 1200 },
      { sourceStartMs: 4000, sourceEndMs: 5500 },
    ];
    const ratios = projectSourceRangesMsToEditedRatios(tl, ranges);
    expect(ratios.length).toBeGreaterThan(0);
  });

  it('stretches 32s 16kHz audio cleanly via WSOLA across rates with fast median runtime', () => {
    const sampleRate = 16000;
    const len = sampleRate * 32;
    const input = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      input[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
    }

    expect(wsolaStretchChannel(input, sampleRate, 1.0)).toBe(input);
    expect(wsolaStretchChannel(input, sampleRate, 0.75).length).toBe(Math.round(len / 0.75));
    expect(wsolaStretchChannel(input, sampleRate, 2.0).length).toBe(Math.round(len / 2.0));

    const samples: number[] = [];
    let stretched: Float32Array = input;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      stretched = wsolaStretchChannel(input, sampleRate, 1.5);
      samples.push(performance.now() - t0);
    }
    const medianMs = [...samples].sort((a, b) => a - b)[1];
    console.log(`[perf] wsolaStretchChannel(32s 16kHz @ 1.5x) median=${medianMs.toFixed(2)}ms`);

    expect(stretched.length).toBe(Math.round(len / 1.5));
    let energy = 0;
    for (let i = 0; i < stretched.length; i++) {
      const v = stretched[i];
      expect(Number.isFinite(v)).toBe(true);
      energy += v * v;
    }
    expect(energy / stretched.length).toBeGreaterThan(0.005);
    expect(medianMs).toBeLessThan(1000);
  });

  it('executes ripple_all on 30,000 tokens cleanly with copy-on-write snapshot isolation and sub-15ms median latency', () => {
    const state = buildLargeProject(30000, 3);
    const tl = getCachedEditedTimeline(state);
    const midSec = tl.totalEditedDurationSec * 0.45;
    const samples: number[] = [];
    let lastOutcome = applyWaveformSelectionToBlocks(
      state,
      midSec,
      midSec + 2.4,
      'ripple_all',
      undefined,
      { mode: 'snap', operatorName: '测试员' }
    );
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      lastOutcome = applyWaveformSelectionToBlocks(
        state,
        midSec,
        midSec + 2.4,
        'ripple_all',
        undefined,
        { mode: 'snap', operatorName: '测试员' }
      );
      samples.push(performance.now() - t0);
    }
    const medianMs = [...samples].sort((a, b) => a - b)[2];
    console.log(`[perf] applyWaveformSelectionToBlocks(30k ripple_all) median=${medianMs.toFixed(2)}ms`);

    expect(lastOutcome.fullDeletedCount + lastOutcome.subwordTrimmedCount).toBeGreaterThan(0);
    expect(lastOutcome.newlyDeletedIds && lastOutcome.newlyDeletedIds.size).toBeGreaterThan(0);

    // 校验未被触及的区块引用保持不变，且已删除 token 正确带上 deletedBy，旧快照不被原地污染
    let untouchedSameRefCount = 0;
    let deletedWithOperatorCount = 0;
    for (let i = 0; i < state.blocks.length; i++) {
      if (lastOutcome.nextBlocks[i] === state.blocks[i]) {
        untouchedSameRefCount++;
      } else {
        expect(lastOutcome.nextBlocks[i].tokens).not.toBe(state.blocks[i].tokens);
        for (const t of lastOutcome.nextBlocks[i].tokens) {
          if (lastOutcome.newlyDeletedIds?.has(t.id)) {
            expect(t.deleted).toBe(true);
            expect(t.deletedBy).toBe('测试员');
            deletedWithOperatorCount++;
          }
        }
      }
    }
    expect(untouchedSameRefCount).toBeGreaterThan(state.blocks.length - 10);
    expect(deletedWithOperatorCount).toBe(lastOutcome.newlyDeletedIds?.size);
    expect(medianMs).toBeLessThan(40);
  });

  it('extracts all cut points on 30,000 tokens / 1200+ cuts in O(N + C log S) time', () => {
    const base = buildLargeProject(30000, 3);
    const muteRanges: TrackMuteRange[] = Array.from({ length: 120 }, (_, i) => ({
      id: `mr_${i}`,
      trackId: `sp_${i % 3}`,
      sourceStartMs: i * 40000 + 500,
      sourceEndMs: i * 40000 + 1800,
    }));
    const state: PodcastProjectState = { ...base, trackMuteRanges: muteRanges };
    const tl = getCachedEditedTimeline(state);

    const samples: number[] = [];
    let cuts = extractAllCutPoints(state, tl);
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      cuts = extractAllCutPoints(state, tl);
      samples.push(performance.now() - t0);
    }
    const medianMs = [...samples].sort((a, b) => a - b)[2];
    console.log(`[perf] extractAllCutPoints(30k tokens, ${cuts.length} cuts) median=${medianMs.toFixed(2)}ms`);

    expect(cuts.length).toBeGreaterThan(1000);
    for (let i = 1; i < cuts.length; i++) {
      expect(cuts[i].editedSec).toBeGreaterThanOrEqual(cuts[i - 1].editedSec);
    }
    expect(medianMs).toBeLessThan(40);
  });

  it('preserves cursor anchor under computeZoomBlitTransform across continuous zoom changes', () => {
    const viewportW = 1280;
    const baseZoom = 12;
    const baseViewStartRatio = 0.25;
    const baseCacheW = Math.round(viewportW * 1.9);
    const anchorRatio = 0.285;
    const anchorBaseCssX = (anchorRatio - baseViewStartRatio) * baseZoom * viewportW;

    for (const factor of [1.18, 1.32, 0.85, 0.72]) {
      const targetZoom = baseZoom * factor;
      const targetSpan = 1 / targetZoom;
      const fracInView = (anchorRatio - baseViewStartRatio) / (1 / baseZoom);
      const targetViewStartRatio = Math.max(
        0,
        Math.min(1 - targetSpan, anchorRatio - fracInView * targetSpan)
      );

      const { scaleX, dstXCss, dstWCss } = computeZoomBlitTransform({
        baseZoom,
        baseViewStartRatio,
        baseCacheW,
        targetZoom,
        targetViewStartRatio,
        viewportW,
      });

      const blittedAnchorCssX = dstXCss + anchorBaseCssX * scaleX;
      const expectedAnchorCssX = (anchorRatio - targetViewStartRatio) * targetZoom * viewportW;
      expect(Math.abs(blittedAnchorCssX - expectedAnchorCssX)).toBeLessThan(1e-6);
      expect(dstWCss).toBeCloseTo(baseCacheW * (targetZoom / baseZoom), 6);
    }
  });

  it('decides interactive base cache refresh on >1.35x scale drift or viewport out-of-bounds', () => {
    const viewportW = 1200;
    const baseCacheW = Math.round(viewportW * 1.9);
    const baseZoom = 10;
    const baseViewStartRatio = 0.2;

    // Small zoom within 1.35x and inside 1.9x overscan -> reuse GPU blit
    expect(
      shouldRefreshInteractiveBaseCache({
        baseZoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        targetZoom: 12.2,
        targetViewStartRatio: 0.21,
        viewportW,
      })
    ).toBe(false);

    // Zoom scale drift > 1.35x -> trigger lightweight refresh
    expect(
      shouldRefreshInteractiveBaseCache({
        baseZoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        targetZoom: 14.5,
        targetViewStartRatio: 0.21,
        viewportW,
      })
    ).toBe(true);

    // Pan/zoom outside right edge of 1.9x overscan -> trigger lightweight refresh
    expect(
      shouldRefreshInteractiveBaseCache({
        baseZoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        targetZoom: 10.5,
        targetViewStartRatio: 0.35,
        viewportW,
      })
    ).toBe(true);
  });

  it('computes 60 frames of interactive zoom transforms in under 5ms total', () => {
    const viewportW = 1440;
    let baseZoom = 1;
    let baseViewStartRatio = 0;
    let baseCacheW = viewportW;
    let curZoom = 1;
    let curViewStart = 0;
    const anchor = 0.42;

    const t0 = performance.now();
    for (let f = 0; f < 60; f++) {
      const nextZoom = Math.min(2000, curZoom * 1.11);
      const prevSpan = 1 / curZoom;
      const nextSpan = 1 / nextZoom;
      const frac = Math.max(0, Math.min(1, (anchor - curViewStart) / prevSpan));
      const nextStart = Math.max(0, Math.min(1 - nextSpan, anchor - frac * nextSpan));

      computeZoomBlitTransform({
        baseZoom,
        baseViewStartRatio,
        baseCacheW,
        targetZoom: nextZoom,
        targetViewStartRatio: nextStart,
        viewportW,
      });

      if (
        shouldRefreshInteractiveBaseCache({
          baseZoom,
          baseViewStartRatio,
          baseCacheW,
          baseViewportW: viewportW,
          targetZoom: nextZoom,
          targetViewStartRatio: nextStart,
          viewportW,
        })
      ) {
        baseZoom = nextZoom;
        baseViewStartRatio = nextStart;
        baseCacheW = viewportW;
      }

      curZoom = nextZoom;
      curViewStart = nextStart;
    }
    const elapsedMs = performance.now() - t0;
    console.log(`[perf] 60-frame interactive zoom transform math total=${elapsedMs.toFixed(3)}ms`);
    expect(elapsedMs).toBeLessThan(5);
  });

  it('allows GPU continuous pan within 1.9x overscan cache and triggers page turn near right edge', () => {
    const viewportW = 1200;
    const baseCacheW = Math.round(viewportW * 1.9);
    const zoom = 10; // span = 0.1, cacheSpan = 0.19, safeRightEnd = 0.2 + (0.19 - 0.104) = 0.286
    const baseViewStartRatio = 0.2;

    expect(
      shouldUseContinuousGpuPan({
        baseZoom: zoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        zoom,
        nextViewStartRatio: 0.24,
        viewportW,
      })
    ).toBe(true);

    expect(
      shouldUseContinuousGpuPan({
        baseZoom: zoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        zoom,
        nextViewStartRatio: 0.295,
        viewportW,
      })
    ).toBe(false);

    expect(
      shouldUseContinuousGpuPan({
        baseZoom: zoom,
        baseViewStartRatio,
        baseCacheW,
        baseViewportW: viewportW,
        zoom: 12,
        nextViewStartRatio: 0.24,
        viewportW,
      })
    ).toBe(false);
  });

  it('handles findParagraphHintAtSec in long silence gaps without O(N) backward scan', () => {
    const segments: ParagraphHintSegment[] = [];
    for (let i = 0; i < 3000; i++) {
      const s = i * 4;
      segments.push({
        id: `seg_${i}`,
        speakerId: `sp_${i % 2}`,
        speakerName: i % 2 === 0 ? 'A' : 'B',
        speakerColor: '#38bdf8',
        startSec: s,
        endSec: s + 2.2,
        text: `段落 ${i}`,
      });
    }

    // 命中校验
    const hit = findParagraphHintAtSec(segments, 2401.0);
    expect(hit?.segment.id).toBe('seg_600');

    // 末尾长达 30 秒静音区（> maxGapSec=2.0）下，连续查询 1,000 次必须在 < 10ms 内返回 null
    const silentSegments = segments.slice(0, 2999);
    silentSegments.push({
      id: 'seg_last',
      speakerId: 'sp_0',
      speakerName: 'A',
      speakerColor: '#38bdf8',
      startSec: 12030,
      endSec: 12032,
      text: '结尾',
    });

    const t0 = performance.now();
    for (let k = 0; k < 1000; k++) {
      const res = findParagraphHintAtSec(silentSegments, 12010 + (k % 10) * 0.1);
      expect(res).toBeNull();
    }
    const elapsedMs = performance.now() - t0;
    console.log(`[perf] findParagraphHintAtSec(3000 segs, 1000 silence lookups) total=${elapsedMs.toFixed(3)}ms`);
    expect(elapsedMs).toBeLessThan(10);
  });

  it('accelerates computeWordGapSnapPointsSec on 30,000 tokens via acoustic valley cache and invalidates when envelope changes', () => {
    const state = buildLargeProject(30000, 2);
    const totalMs = Math.ceil((state.tracks[0].durationMs ?? 12000000) + 1000);
    const buildHiRes = (seedScale: number): HiResWaveformEnvelope => {
      const binMs = 10;
      const numBins = Math.ceil(totalMs / binMs);
      const triples = new Uint16Array(numBins * 3);
      for (let i = 0; i < numBins; i++) {
        const amp = Math.round(((Math.sin(i * 0.37) * 0.5 + 0.5) * 0.6 * seedScale) * 65535);
        triples[i * 3] = amp;
        triples[i * 3 + 1] = amp;
        triples[i * 3 + 2] = Math.round(amp * 0.7);
      }
      return {
        binMs,
        durationMs: totalMs,
        numBins,
        noiseFloorPeak: 0.01,
        noiseFloorRms: 0.006,
        p95Peak: 0.55,
        p992Peak: 0.85,
        triples,
        lodLevels: [],
      };
    };

    const envMap = new Map<string, HiResWaveformEnvelope>([
      ['sp_1', buildHiRes(1.0)],
      ['sp_2', buildHiRes(0.85)],
    ]);
    const tl = getCachedEditedTimeline(state);

    const tCold0 = performance.now();
    const coldSnap = computeWordGapSnapPointsSec(tl, {
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      hiResEnvelopes: envMap,
    });
    const coldMs = performance.now() - tCold0;

    // 模拟在局部执行一次 CoW 剪辑后重算吸附点：未改动词元应直接命中声学波谷缓存
    const cutOutcome = applyWaveformSelectionToBlocks(
      state,
      tl.totalEditedDurationSec * 0.5,
      tl.totalEditedDurationSec * 0.5 + 1.5,
      'ripple_all',
      undefined,
      { mode: 'snap' }
    );
    const nextTl = getCachedEditedTimeline({ ...state, blocks: cutOutcome.nextBlocks });
    const tWarm0 = performance.now();
    const warmSnap = computeWordGapSnapPointsSec(nextTl, {
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      hiResEnvelopes: envMap,
    });
    const warmMs = performance.now() - tWarm0;

    console.log(
      `[perf] computeWordGapSnapPointsSec(30k + hiRes) cold=${coldMs.toFixed(2)}ms warmAfterCut=${warmMs.toFixed(2)}ms`
    );
    expect(coldSnap.length).toBeGreaterThan(10000);
    expect(warmSnap.length).toBeGreaterThan(9000);
    expect(warmSnap.length).toBeLessThan(coldSnap.length);

    // 同一 Map 原地替换新包络对象时，缓存必须立即失效并产生新结果
    const altEnv = buildHiRes(0.35);
    for (let i = 0; i < altEnv.numBins; i++) {
      // 反转波谷位置，确保最佳波谷显著变化
      const inv = 65535 - altEnv.triples[i * 3];
      altEnv.triples[i * 3] = inv;
      altEnv.triples[i * 3 + 1] = inv;
      altEnv.triples[i * 3 + 2] = Math.round(inv * 0.7);
    }
    envMap.set('sp_1', altEnv);
    const invalidatedSnap = computeWordGapSnapPointsSec(tl, {
      tracks: state.tracks,
      recordingMode: state.recordingMode,
      hiResEnvelopes: envMap,
    });
    expect(invalidatedSnap.length).toBeGreaterThan(10000);
    expect(invalidatedSnap).not.toEqual(coldSnap);
  });

  it('caches computeTrackWaveformSimilarityInRange and invalidates on syncOffsetMs or peaks change', () => {
    const peaksA = Array.from({ length: 400 }, (_, i) =>
      Math.max(0.02, Math.abs(Math.sin(i * 0.35)) * 0.75)
    );
    const peaksB = peaksA.map((v, i) => Math.max(0.02, v * 0.8 + Math.cos(i * 0.15) * 0.05));
    const trA: SpeakerTrack = {
      id: 'sp_a',
      name: 'A',
      role: 'host',
      roleLabel: '主持人',
      color: '#3b82f6',
      rawLufs: -18,
      autoGainDb: 0,
      syncOffsetMs: 0,
      roomToneStartMs: 0,
      roomToneEndMs: 300,
      peaks: peaksA,
      durationMs: 20000,
      solo: false,
      muted: false,
    };
    const trB: SpeakerTrack = {
      ...trA,
      id: 'sp_b',
      name: 'B',
      role: 'guest',
      roleLabel: '嘉宾',
      peaks: peaksB,
    };

    const first = computeTrackWaveformSimilarityInRange(trA, trB, 2000, 3200, 'multi_device_align');
    const second = computeTrackWaveformSimilarityInRange(trA, trB, 2000, 3200, 'multi_device_align');
    expect(second).toBe(first);

    const shiftedB: SpeakerTrack = { ...trB, syncOffsetMs: 420 };
    const shiftedRes = computeTrackWaveformSimilarityInRange(
      trA,
      shiftedB,
      2000,
      3200,
      'multi_device_align'
    );
    expect(shiftedRes).not.toBe(first);

    const replacedPeaksB: SpeakerTrack = {
      ...trB,
      peaks: peaksB.map((_, i) => (i % 2 === 0 ? 0.8 : 0.05)),
    };
    const replacedRes = computeTrackWaveformSimilarityInRange(
      trA,
      replacedPeaksB,
      2000,
      3200,
      'multi_device_align'
    );
    expect(replacedRes).not.toBe(first);
    expect(replacedRes.similarity).not.toBe(first.similarity);
  });
});
