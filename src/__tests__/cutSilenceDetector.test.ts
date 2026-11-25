import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { computeEditedTimeline } from '../engine/timelineEngine';
import {
  areSelectedTokensEffectivelySilent,
  isEditedRangeEffectivelySilent,
} from '../engine/cutSilenceDetector';
import { HiResWaveformEnvelope } from '../engine/waveformEnvelopeLoader';
import { PodcastProjectState } from '../types/podcast';

function buildEnvelope(
  durationMs: number,
  binMs: number,
  activeRangesMs: Array<[number, number, number]>
): HiResWaveformEnvelope {
  const numBins = Math.ceil(durationMs / binMs);
  const triples = new Uint16Array(numBins * 3);
  for (let b = 0; b < numBins; b += 1) {
    const tMs = b * binMs;
    let level = 0.004; // noise floor
    for (const [s, e, amp] of activeRangesMs) {
      if (tMs >= s && tMs <= e) {
        level = Math.max(level, amp);
      }
    }
    const u16 = Math.min(65535, Math.round(level * 65535));
    const rms16 = Math.min(65535, Math.round(level * 0.6 * 65535));
    triples[b * 3] = u16;
    triples[b * 3 + 1] = u16;
    triples[b * 3 + 2] = rms16;
  }
  return {
    binMs,
    numBins,
    durationMs,
    noiseFloorPeak: 0.005,
    noiseFloorRms: 0.003,
    p95Peak: 0.65,
    p992Peak: 0.85,
    triples,
  };
}

function buildTwoTrackState(): PodcastProjectState {
  const base = createEmptyProjectState();
  const peaks = new Array(100).fill(0.01);
  // 2..3s has speech on track 1, 6..7s has speech on track 2, 4..5s is quiet on both
  for (let i = 20; i < 30; i += 1) peaks[i] = 0.6;
  const peaks2 = new Array(100).fill(0.01);
  for (let i = 60; i < 70; i += 1) peaks2[i] = 0.55;

  return {
    ...base,
    tracks: [
      {
        id: 't1',
        name: '主播',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        durationMs: 10000,
        rawLufs: -16,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 0,
        peaks,
        solo: false,
        muted: false,
      },
      {
        id: 't2',
        name: '嘉宾',
        role: 'guest',
        roleLabel: '嘉宾',
        color: '#10b981',
        durationMs: 10000,
        rawLufs: -16,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 0,
        peaks: peaks2,
        solo: false,
        muted: false,
      },
    ],
    blocks: [
      {
        blockId: 'b1',
        speakerId: 't1',
        chapterTitle: '章节1',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '你好',
            sourceStartMs: 2000,
            sourceEndMs: 3000,
            durationSec: 1,
            origDurationSec: 1,
          },
          {
            id: 's1',
            type: 'silence',
            text: '',
            sourceStartMs: 4000,
            sourceEndMs: 5000,
            durationSec: 1,
            origDurationSec: 1,
          },
          {
            id: 'w2',
            type: 'word',
            text: '世界',
            sourceStartMs: 6000,
            sourceEndMs: 7000,
            durationSec: 1,
            origDurationSec: 1,
          },
        ],
      },
    ],
  };
}

describe('cutSilenceDetector', () => {
  it('detects effectively silent vs voiced ranges using 5ms HiResWaveformEnvelope', () => {
    const state = buildTwoTrackState();
    const timeline = computeEditedTimeline(state);

    const envMap: Record<string, HiResWaveformEnvelope> = {
      t1: buildEnvelope(10000, 5, [[2000, 3000, 0.65]]),
      t2: buildEnvelope(10000, 5, [[6000, 7000, 0.55]]),
    };
    const getter = (tr: { id: string }) => envMap[tr.id] ?? null;

    const s1Span = timeline.mappedTokens.find((m) => m.tokenId === 's1')!;
    const w1Span = timeline.mappedTokens.find((m) => m.tokenId === 'w1')!;
    const w2Span = timeline.mappedTokens.find((m) => m.tokenId === 'w2')!;

    // s1 (source 4.0s .. 5.0s) is silent on both tracks
    expect(
      isEditedRangeEffectivelySilent(state, timeline, s1Span.editedStartSec, s1Span.editedEndSec, getter)
    ).toBe(true);
    // w1 (source 2.0s .. 3.0s) has voice on t1
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w1Span.editedStartSec, w1Span.editedEndSec, getter)
    ).toBe(false);
    // w2 (source 6.0s .. 7.0s) is silent on t1 but has voice on t2
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w2Span.editedStartSec, w2Span.editedEndSec, getter)
    ).toBe(false);
  });

  it('falls back to track.peaks when HiResWaveformEnvelope is absent', () => {
    const state = buildTwoTrackState();
    const timeline = computeEditedTimeline(state);
    const noEnv = () => null;
    const s1Span = timeline.mappedTokens.find((m) => m.tokenId === 's1')!;
    const w1Span = timeline.mappedTokens.find((m) => m.tokenId === 'w1')!;
    const w2Span = timeline.mappedTokens.find((m) => m.tokenId === 'w2')!;

    expect(
      isEditedRangeEffectivelySilent(state, timeline, s1Span.editedStartSec, s1Span.editedEndSec, noEnv)
    ).toBe(true);
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w1Span.editedStartSec, w1Span.editedEndSec, noEnv)
    ).toBe(false);
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w2Span.editedStartSec, w2Span.editedEndSec, noEnv)
    ).toBe(false);
  });

  it('detects pure silence tokens and silent word selections', () => {
    const state = buildTwoTrackState();
    const timeline = computeEditedTimeline(state);
    const noEnv = () => null;

    expect(areSelectedTokensEffectivelySilent(state, timeline, new Set(['s1']), noEnv)).toBe(true);
    expect(areSelectedTokensEffectivelySilent(state, timeline, new Set(['w1']), noEnv)).toBe(false);
  });

  it('supports targetTrackId for single-track mute and tolerates brief breath transients in silence', () => {
    const base = buildTwoTrackState();
    // Put w2 (6..7s) on speaker t2 so t1 is truly silent at 6..7s
    const state: PodcastProjectState = {
      ...base,
      blocks: [
        {
          ...base.blocks[0],
          tokens: base.blocks[0].tokens.slice(0, 2),
        },
        {
          blockId: 'b2',
          speakerId: 't2',
          chapterTitle: '章节1',
          tokens: [base.blocks[0].tokens[2]],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const envMap: Record<string, HiResWaveformEnvelope> = {
      // t1 has speech at 2..3s, and a single 5ms tiny click at 6.2s in an otherwise silent 6..7s
      t1: buildEnvelope(10000, 5, [
        [2000, 3000, 0.65],
        [6200, 6205, 0.045],
      ]),
      t2: buildEnvelope(10000, 5, [[6000, 7000, 0.55]]),
    };
    const getter = (tr: { id: string }) => envMap[tr.id] ?? null;
    const w2Span = timeline.mappedTokens.find((m) => m.tokenId === 'w2')!;

    // Muting t1 at 6..7s (silent on t1 except brief tiny click) -> true
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w2Span.editedStartSec, w2Span.editedEndSec, getter, {
        targetTrackId: 't1',
      })
    ).toBe(true);
    // Muting t2 at 6..7s (active speech on t2) -> false
    expect(
      isEditedRangeEffectivelySilent(state, timeline, w2Span.editedStartSec, w2Span.editedEndSec, getter, {
        targetTrackId: 't2',
      })
    ).toBe(false);
  });

  it('applies autoGainDb loudness boost and subtraction sign for syncOffsetMs', () => {
    const base = buildTwoTrackState();
    // Low-level raw recording (0.045 raw peak) boosted by +12 dB (x3.98 -> ~0.18 calibrated)
    // and shifted by syncOffsetMs = 1000ms (multi_device_align mode)
    const state: PodcastProjectState = {
      ...base,
      recordingMode: 'multi_device_align',
      loudnessAligned: true,
      tracks: [
        {
          ...base.tracks[0],
          autoGainDb: 12,
          syncOffsetMs: 1000,
        },
        base.tracks[1],
      ],
    };
    const timeline = computeEditedTimeline(state);
    // Source 2..3s maps to local (2000 - 1000)..(3000 - 1000) = 1000..2000ms
    const envMap: Record<string, HiResWaveformEnvelope> = {
      t1: buildEnvelope(10000, 5, [[1000, 2000, 0.045]]),
      t2: buildEnvelope(10000, 5, []),
    };
    const getter = (tr: { id: string }) => envMap[tr.id] ?? null;
    const w1Span = timeline.mappedTokens.find((m) => m.tokenId === 'w1')!;
    const s1Span = timeline.mappedTokens.find((m) => m.tokenId === 's1')!;

    expect(
      isEditedRangeEffectivelySilent(state, timeline, w1Span.editedStartSec, w1Span.editedEndSec, getter)
    ).toBe(false);
    expect(
      isEditedRangeEffectivelySilent(state, timeline, s1Span.editedStartSec, s1Span.editedEndSec, getter)
    ).toBe(true);
  });
});
