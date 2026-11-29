import { describe, expect, it } from 'vitest';
import { createInitialLiveSnapshot } from '../engine/liveSessionStore';
import { shouldShowPostRecordingPrompt } from '../components/RecordingCompleteModal';
import { LiveSessionSnapshot } from '../types/liveSession';

function makeSnapshot(overrides: Partial<LiveSessionSnapshot> = {}): LiveSessionSnapshot {
  return {
    ...createInitialLiveSnapshot(),
    sessionId: 'sess_prompt_test_1',
    phase: 'stopped',
    scenario: 'dialogue',
    title: '测试录制',
    wavPath: '/tmp/recordings/ep1/recording.m4a',
    elapsedMs: 12000,
    ...overrides,
  };
}

describe('shouldShowPostRecordingPrompt', () => {
  it('returns true when transitioning from active recording phases to stopped with wavPath', () => {
    const snap = makeSnapshot();
    expect(shouldShowPostRecordingPrompt('stopping', snap, null)).toBe(true);
    expect(shouldShowPostRecordingPrompt('recording', snap, null)).toBe(true);
    expect(shouldShowPostRecordingPrompt('paused', snap, null)).toBe(true);
    expect(shouldShowPostRecordingPrompt('starting', snap, null)).toBe(true);
  });

  it('returns true when multitrack trackFiles or trackWavPaths exist without wavPath', () => {
    const withTrackFiles = makeSnapshot({
      wavPath: null,
      trackFiles: [
        {
          channelIndex: 0,
          channelLabel: 'CH1',
          speakerId: 'spk_1',
          speakerName: '主播',
          fileName: '01.m4a',
          filePath: '/tmp/01.m4a',
          sampleRate: 48000,
          bitDepth: 16,
          channels: 1,
          format: 'm4a',
          recorder: 'native',
          status: 'saved',
        },
      ],
    });
    expect(shouldShowPostRecordingPrompt('stopping', withTrackFiles, null)).toBe(true);

    const withTrackWavPaths = makeSnapshot({
      wavPath: null,
      trackWavPaths: { '0': '/tmp/ch0.wav' },
    });
    expect(shouldShowPostRecordingPrompt('stopping', withTrackWavPaths, null)).toBe(true);
  });

  it('returns false when opening history from idle or refreshing already stopped session', () => {
    const snap = makeSnapshot();
    expect(shouldShowPostRecordingPrompt('idle', snap, null)).toBe(false);
    expect(shouldShowPostRecordingPrompt('stopped', snap, null)).toBe(false);
    expect(shouldShowPostRecordingPrompt('error', snap, null)).toBe(false);
  });

  it('returns false if the same sessionId was already prompted, and true for a new sessionId', () => {
    const snap1 = makeSnapshot({ sessionId: 'sess_a' });
    expect(shouldShowPostRecordingPrompt('stopping', snap1, 'sess_a')).toBe(false);

    const snap2 = makeSnapshot({ sessionId: 'sess_b' });
    expect(shouldShowPostRecordingPrompt('stopping', snap2, 'sess_a')).toBe(true);
  });

  it('returns false when target phase is not stopped or no audio files are available', () => {
    expect(
      shouldShowPostRecordingPrompt('stopping', makeSnapshot({ phase: 'error' }), null)
    ).toBe(false);
    expect(
      shouldShowPostRecordingPrompt('recording', makeSnapshot({ phase: 'stopping' }), null)
    ).toBe(false);
    expect(
      shouldShowPostRecordingPrompt('stopping', makeSnapshot({ phase: 'recording' }), null)
    ).toBe(false);
    expect(
      shouldShowPostRecordingPrompt(
        'stopping',
        makeSnapshot({ wavPath: null, trackFiles: [], trackWavPaths: null }),
        null
      )
    ).toBe(false);
  });
});
