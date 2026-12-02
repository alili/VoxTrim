import { describe, expect, it, vi } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { resolveUiPlaybackTarget } from '../engine/audioPreviewEngine';
import {
  getActiveBlockId,
  getActiveTokenId,
  getPlayheadSec,
  setActivePlaybackTarget,
  setPlayheadSec,
  subscribeActiveTarget,
  subscribePlayhead,
} from '../engine/playheadStore';
import { computeEditedTimeline } from '../engine/timelineEngine';

describe('playheadStore', () => {
  it('updates playhead and notifies subscribers only when value meaningfully changes', () => {
    setPlayheadSec(0);
    const listener = vi.fn();
    const unsub = subscribePlayhead(listener);

    setPlayheadSec(12.345);
    expect(getPlayheadSec()).toBe(12.345);
    expect(listener).toHaveBeenCalledTimes(1);

    // Same value should not re-notify
    setPlayheadSec(12.345);
    expect(listener).toHaveBeenCalledTimes(1);

    // Negative values are clamped to 0
    setPlayheadSec(-5);
    expect(getPlayheadSec()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);

    // Non-finite values are ignored
    setPlayheadSec(Number.NaN);
    expect(getPlayheadSec()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
    setPlayheadSec(3.5);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('deduplicates active playback target updates in setActivePlaybackTarget', () => {
    setActivePlaybackTarget(null, null);
    const listener = vi.fn();
    const unsub = subscribeActiveTarget(listener);

    setActivePlaybackTarget('b1', 't1');
    expect(getActiveBlockId()).toBe('b1');
    expect(getActiveTokenId()).toBe('t1');
    expect(listener).toHaveBeenCalledTimes(1);

    setActivePlaybackTarget('b1', 't1');
    expect(listener).toHaveBeenCalledTimes(1);

    setActivePlaybackTarget('b1', 't2');
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });
});

describe('resolveUiPlaybackTarget', () => {
  it('matches visible words, falls back from short <0.55s silence to nearest visible word, preserves visible pauses, and clears prefix/cold-open', () => {
    const project = createEmptyProjectState();
    project.introVoiceover = {
      enabled: true,
      fileName: 'intro.wav',
      filePath: '/tmp/intro.wav',
      durationSec: 2.0,
    };
    project.tracks = [
      {
        id: 'sp_1',
        name: '主播',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        durationMs: 6000,
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 200,
        peaks: [],
        solo: false,
        muted: false,
      },
    ];
    project.blocks = [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '开场',
        tokens: [
          {
            id: 'w_1',
            type: 'word',
            text: '欢迎',
            sourceStartMs: 0,
            sourceEndMs: 800,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 'sil_short',
            type: 'silence',
            text: '',
            sourceStartMs: 800,
            sourceEndMs: 1200,
            durationSec: 0.4,
            origDurationSec: 0.4,
          },
          {
            id: 'w_2',
            type: 'word',
            text: '收听',
            sourceStartMs: 1200,
            sourceEndMs: 2000,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 'sil_long',
            type: 'silence',
            text: '',
            sourceStartMs: 2000,
            sourceEndMs: 2800,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 'w_3',
            type: 'word',
            text: '播客',
            sourceStartMs: 2800,
            sourceEndMs: 3600,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
        ],
      },
    ];

    const timeline = computeEditedTimeline(project);

    // 1. Inside intro prefix [0..2.0s] -> null
    expect(resolveUiPlaybackTarget(project, timeline, 1.0)).toEqual({
      activeBlockId: null,
      activeTokenId: null,
    });

    // 2. Inside word w_1 [2.0..2.8s] -> blk_1 / w_1
    expect(resolveUiPlaybackTarget(project, timeline, 2.3)).toEqual({
      activeBlockId: 'blk_1',
      activeTokenId: 'w_1',
    });

    // 3. Inside short invisible silence sil_short [2.8..3.2s] -> falls back to nearest visible word (w_1 or w_2, never sil_short)
    const shortSilNearStart = resolveUiPlaybackTarget(project, timeline, 2.85);
    expect(shortSilNearStart).toEqual({
      activeBlockId: 'blk_1',
      activeTokenId: 'w_1',
    });
    const shortSilNearEnd = resolveUiPlaybackTarget(project, timeline, 3.15);
    expect(shortSilNearEnd).toEqual({
      activeBlockId: 'blk_1',
      activeTokenId: 'w_2',
    });

    // 4. Inside long visible silence sil_long (>= 0.55s) [4.0..4.8s] -> keeps sil_long
    expect(resolveUiPlaybackTarget(project, timeline, 4.4)).toEqual({
      activeBlockId: 'blk_1',
      activeTokenId: 'sil_long',
    });
  });
});
