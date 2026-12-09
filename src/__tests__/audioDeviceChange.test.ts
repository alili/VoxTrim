import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { audioPreview } from '../engine/audioPreviewEngine';
import { computeEditedTimeline } from '../engine/timelineEngine';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

describe('AudioPreviewEngine device change recovery', () => {
  const originalWindow = globalThis.window;
  const originalAudio = globalThis.Audio;

  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    if (originalAudio === undefined) {
      delete (globalThis as Record<string, unknown>).Audio;
    } else {
      (globalThis as Record<string, unknown>).Audio = originalAudio;
    }
    vi.restoreAllMocks();
  });

  it('closes old AudioContext and recreates a fresh one when playing on device change', () => {
    const closeMock = vi.fn().mockResolvedValue(undefined);
    const resumeMock = vi.fn().mockResolvedValue(undefined);
    const addEventListenerMock = vi.fn();
    let createdCount = 0;

    class MockAudioContext {
      state = 'running';
      sampleRate = 48000;
      currentTime = 0;
      destination = {};
      close = closeMock;
      resume = resumeMock;
      addEventListener = addEventListenerMock;
      createBuffer = vi.fn(() => ({}));
      createBufferSource = vi.fn(() => ({
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
      }));
      constructor() {
        createdCount += 1;
      }
    }

    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockAudioContext,
    };

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      wasPlaying: boolean;
      forceSeekPending: boolean;
      ensureContext: () => AudioContext | null;
      handleAudioDeviceChange: () => void;
    };

    engine.ctx = null;
    engine.wasPlaying = true;
    engine.forceSeekPending = false;

    const firstCtx = engine.ensureContext();
    expect(firstCtx).toBeTruthy();
    expect(createdCount).toBe(1);

    engine.handleAudioDeviceChange();

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(engine.forceSeekPending).toBe(true);
    expect(createdCount).toBe(2);
    expect(engine.ctx).not.toBe(firstCtx);

    engine.wasPlaying = false;
    engine.ctx = null;
  });

  it('rebinds loaded HTMLAudioElements via setSinkId and load while preserving currentTime', () => {
    const setSinkIdMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    const loadMock = vi.fn();

    const fakeEl = {
      src: 'http://127.0.0.1:41234/audio?path=test.wav',
      readyState: 4,
      paused: false,
      ended: false,
      currentTime: 42.5,
      setSinkId: setSinkIdMock,
      pause: pauseMock,
      load: loadMock,
      getAttribute: vi.fn(() => 'http://127.0.0.1:41234/audio?path=test.wav'),
    } as unknown as HTMLAudioElement;

    const engine = audioPreview as unknown as {
      wasPlaying: boolean;
      trackElements: Map<
        string,
        {
          audio: HTMLAudioElement;
          pendingSeekSec: number | null;
          lastPlayRetryPerfMs: number;
        }
      >;
      handleAudioDeviceChange: () => void;
    };

    engine.wasPlaying = false;
    engine.trackElements.set('sp_test_dev', {
      audio: fakeEl,
      pendingSeekSec: null,
      lastPlayRetryPerfMs: 1000,
    });

    try {
      engine.handleAudioDeviceChange();
      const holder = engine.trackElements.get('sp_test_dev')!;
      expect(setSinkIdMock).toHaveBeenCalledWith('');
      expect(pauseMock).toHaveBeenCalledTimes(1);
      expect(loadMock).toHaveBeenCalledTimes(1);
      expect(holder.pendingSeekSec).toBe(42.5);
      expect(holder.lastPlayRetryPerfMs).toBe(0);
    } finally {
      engine.trackElements.delete('sp_test_dev');
    }
  });

  it('trips WebAudio stall fallback when running AudioContext currentTime stalls for >=380ms and advances playhead via HTMLAudio', () => {
    const closeMock = vi.fn().mockResolvedValue(undefined);
    const stopMock = vi.fn();
    const disconnectMock = vi.fn();

    class MockAudio {
      src = '';
      preload = 'auto';
      loop = false;
      volume = 0;
      muted = false;
      paused = true;
      ended = false;
      seeking = false;
      readyState = 4;
      duration = 30;
      currentTime = 0;
      playbackRate = 1;
      play = vi.fn(() => {
        this.paused = false;
        return Promise.resolve();
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
      load = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      removeAttribute = vi.fn();
      getAttribute = vi.fn(() => this.src);
    }

    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).Audio = MockAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 'sp_stall',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人',
          color: '#3b82f6',
          filePath: '',
          audioUrl: 'blob:http://localhost/mock_stall',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.5],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 'sp_stall',
          chapterTitle: '段落1',
          tokens: [
            {
              id: 'tok1',
              type: 'word' as const,
              text: 'Hello',
              sourceStartMs: 0,
              sourceEndMs: 5000,
              durationSec: 5,
              origDurationSec: 5,
            },
          ],
        },
      ],
    };
    const tl = computeEditedTimeline(state);

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      wasPlaying: boolean;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, unknown>;
      webAudioStalledUntilPerfMs: number;
      trackElements: Map<string, { audio: MockAudio }>;
      trySyncWebAudioMainTracks: (
        s: typeof state,
        t: typeof tl,
        playable: typeof state.tracks,
        mapped: {
          inColdOpen: boolean;
          inIntroOrGapSilence: boolean;
          sourceSec: number | null;
          spanIndex: number;
          activeSpeakerId: string | null;
          activeBlockId: string | null;
          activeTokenId: string | null;
          isBleeped: boolean;
          isTrackMuted: boolean;
          isMouthClickCleaned: boolean;
          mutedSpeakerId: string | null;
        },
        sourceSec: number,
        playheadSec: number,
        playbackRate: number,
        crossedCutOrScrub: boolean,
        anySolo: boolean,
        dominantSpeakerId: string | null,
        playableAutoGainDbs: number[],
        nowPerf: number
      ) => boolean;
      advanceAndSyncPlayback: typeof audioPreview.advanceAndSyncPlayback;
      stopAll: typeof audioPreview.stopAll;
    };

    const chunkUrl = 'blob:http://localhost/mock_stall';
    const stalledCtx = {
      state: 'running',
      currentTime: 12.0,
      sampleRate: 48000,
      destination: {},
      close: closeMock,
      resume: vi.fn().mockResolvedValue(undefined),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        playbackRate: { value: 1 },
        connect: vi.fn(() => ({ connect: vi.fn() })),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
        onended: null,
      })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
          setTargetAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
    } as unknown as AudioContext;

    engine.stopAll();
    engine.ctx = stalledCtx;
    engine.wasPlaying = true;
    engine.webAudioStalledUntilPerfMs = 0;
    engine.decodedAuxBuffers.set(chunkUrl, { duration: 30 } as AudioBuffer);
    engine.activeWebAudioMainTracks.set('sp_stall', {
      source: { stop: stopMock, disconnect: disconnectMock },
      gainNode: {
        gain: { value: 0.9, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() },
        disconnect: disconnectMock,
      },
      chunkIdx: 0,
      chunkUrl,
      playbackRate: 1,
      startedCtxTime: 10.0,
      startedInChunkSec: 0,
    });

    const mapped = {
      inColdOpen: false,
      inIntroOrGapSilence: false,
      sourceSec: 1.0,
      spanIndex: 0,
      activeSpeakerId: 'sp_stall',
      activeBlockId: null,
      activeTokenId: null,
      isBleeped: false,
      isTrackMuted: false,
      isMouthClickCleaned: false,
      mutedSpeakerId: null,
    };

    // First observation records baseline and remains healthy
    expect(
      engine.trySyncWebAudioMainTracks(state, tl, state.tracks, mapped, 1.0, 1.0, 1.0, false, false, 'sp_stall', [0], 1000)
    ).toBe(true);

    // 450ms later with identical currentTime => trips stall fallback, closes ctx, clears WebAudio tracks
    expect(
      engine.trySyncWebAudioMainTracks(state, tl, state.tracks, mapped, 1.45, 1.45, 1.0, false, false, 'sp_stall', [0], 1450)
    ).toBe(false);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(engine.ctx).toBeNull();
    expect(engine.activeWebAudioMainTracks.size).toBe(0);
    expect(engine.webAudioStalledUntilPerfMs).toBeGreaterThan(1450);

    // First fallback frame holds playhead while HTMLAudio is still paused/unconfirmed, and triggers audio.play()
    const resHold = engine.advanceAndSyncPlayback(state, tl, 1.45, 0.016);
    expect(resHold.nextPlayheadSec).toBe(1.45);
    expect(resHold.holdingForAudio).toBe(true);
    const stalledEl = engine.trackElements.get('sp_stall')?.audio as unknown as {
      paused: boolean;
      currentTime: number;
      play: ReturnType<typeof vi.fn>;
    };
    expect(stalledEl.play).toHaveBeenCalled();

    // Once HTMLAudio actually leaves paused and advances past baseline, playhead confirms and aligns
    stalledEl.paused = false;
    stalledEl.currentTime = 1.48;
    const res = engine.advanceAndSyncPlayback(state, tl, 1.45, 0.016);
    expect(res.nextPlayheadSec).toBeCloseTo(1.48, 2);
    expect(res.holdingForAudio).toBe(false);

    engine.stopAll();
    engine.decodedAuxBuffers.delete(chunkUrl);
    engine.webAudioStalledUntilPerfMs = 0;
  });

  it('suppresses redundant devicechange after setAudioOutputDevice, clears decoded buffers, and resumes main track on loadedmetadata', async () => {
    const metadataHandlers: Array<() => void> = [];
    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    const loadMock = vi.fn();

    class RebindAudio {
      src = 'http://127.0.0.1:19847/audio?path=host.wav';
      readyState = 4;
      paused = true;
      ended = false;
      currentTime = 15.25;
      duration = 60;
      volume = 0;
      playbackRate = 1;
      play = playMock;
      pause = pauseMock;
      load = loadMock;
      getAttribute = vi.fn(() => this.src);
      addEventListener = vi.fn((ev: string, cb: () => void) => {
        if (ev === 'loadedmetadata') metadataHandlers.push(cb);
      });
      removeEventListener = vi.fn();
      removeAttribute = vi.fn();
    }

    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {},
      AudioContext: class {
        state = 'running';
        sampleRate = 48000;
        currentTime = 0;
        destination = {};
        close = vi.fn().mockResolvedValue(undefined);
        resume = vi.fn().mockResolvedValue(undefined);
        addEventListener = vi.fn();
        createBuffer = vi.fn(() => ({}));
        createBufferSource = vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn() }));
      },
    };
    (globalThis as Record<string, unknown>).Audio = RebindAudio;

    const engine = audioPreview as unknown as {
      wasPlaying: boolean;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      trackElements: Map<string, Record<string, unknown>>;
      createManagedHolder: (
        rawUrl: string | undefined,
        filePath: string | undefined,
        label: string,
        playbackRate: number,
        loop?: boolean,
        fallbackFilePath?: string,
        isMainTrack?: boolean
      ) => Record<string, unknown> | null;
      handleDeviceChangeBound: () => void;
      setAudioOutputDevice: typeof audioPreview.setAudioOutputDevice;
      stopAll: typeof audioPreview.stopAll;
    };

    engine.stopAll();
    const holder = engine.createManagedHolder('http://127.0.0.1:19847/audio?path=host.wav', '/tmp/host.wav', 'Host', 1, false, undefined, true)!;
    holder.gestureUnlocked = true;
    engine.trackElements.set('sp_rebind', holder);
    engine.decodedAuxBuffers.set('cached_chunk', {} as AudioBuffer);
    engine.wasPlaying = true;
    loadMock.mockClear();
    pauseMock.mockClear();

    const switchPromise = engine.setAudioOutputDevice('MacBook Pro扬声器', 'MacBook Pro扬声器');
    await vi.advanceTimersByTimeAsync(150);
    await switchPromise;

    expect(invokeMock).toHaveBeenCalledWith('native_audio_set_default_output_device', {
      deviceName: 'MacBook Pro扬声器',
    });
    expect(engine.decodedAuxBuffers.size).toBe(0);
    expect(holder.gestureUnlocked).toBe(false);
    expect(holder.pendingPlayAfterRebind).toBe(true);
    expect(loadMock).toHaveBeenCalledTimes(1);

    // System fires a follow-up devicechange 220ms later -> must be suppressed
    engine.handleDeviceChangeBound();
    await vi.advanceTimersByTimeAsync(300);
    expect(loadMock).toHaveBeenCalledTimes(1);

    // Even if volume is currently 0, loadedmetadata must resume playback because pendingPlayAfterRebind was set
    for (const cb of metadataHandlers) cb();
    expect(playMock).toHaveBeenCalled();

    engine.stopAll();
    engine.trackElements.delete('sp_rebind');
  });

  it('does not pause pre-unlocked <audio> when ctx.state is suspended and WebAudio main tracks never started', async () => {
    let resolveUnlockPlay!: () => void;
    const pauseMock = vi.fn();

    class UnlockAudio {
      src = 'blob:http://localhost/mock_unlock';
      preload = 'auto';
      loop = false;
      volume = 0;
      paused = true;
      ended = false;
      seeking = false;
      readyState = 4;
      duration = 30;
      currentTime = 0;
      playbackRate = 1;
      play = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            this.paused = false;
            resolveUnlockPlay = resolve;
          })
      );
      pause = vi.fn(() => {
        this.paused = true;
        pauseMock();
      });
      load = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      removeAttribute = vi.fn();
      getAttribute = vi.fn(() => this.src);
    }

    const closeMock = vi.fn().mockResolvedValue(undefined);
    let ctxCreated = 0;
    class SuspendedAudioContext {
      state = 'suspended';
      sampleRate = 48000;
      currentTime = 0;
      destination = {};
      close = closeMock;
      resume = vi.fn(() => new Promise<void>(() => {})); // never resolves
      addEventListener = vi.fn();
      createBuffer = vi.fn(() => ({}));
      createBufferSource = vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn() }));
      constructor() {
        ctxCreated += 1;
        if (ctxCreated === 1) {
          this.state = 'interrupted';
        }
      }
    }

    (globalThis as Record<string, unknown>).window = {
      AudioContext: SuspendedAudioContext,
    };
    (globalThis as Record<string, unknown>).Audio = UnlockAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 'sp_unlock',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人',
          color: '#3b82f6',
          filePath: '',
          audioUrl: 'blob:http://localhost/mock_unlock',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.5],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 'sp_unlock',
          chapterTitle: '段落1',
          tokens: [
            {
              id: 'tok1',
              type: 'word' as const,
              text: 'Hello',
              sourceStartMs: 0,
              sourceEndMs: 5000,
              durationSec: 5,
              origDurationSec: 5,
            },
          ],
        },
      ],
    };
    const tl = computeEditedTimeline(state);

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, unknown>;
      startFromUserGesture: typeof audioPreview.startFromUserGesture;
      stopAll: typeof audioPreview.stopAll;
    };

    engine.stopAll();
    // Pre-populate an interrupted AudioContext so startFromUserGesture must close & replace it
    engine.ctx = new SuspendedAudioContext() as unknown as AudioContext;
    engine.decodedAuxBuffers.set('blob:http://localhost/mock_unlock', { duration: 30 } as AudioBuffer);

    engine.startFromUserGesture(state, tl, 0);

    // Interrupted ctx was closed and replaced with a fresh AudioContext
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(ctxCreated).toBe(2);

    // Resolve the pre-unlock <audio>.play() promise while activeWebAudioMainTracks is still empty
    pauseMock.mockClear();
    resolveUnlockPlay();
    await Promise.resolve();
    await Promise.resolve();
    expect(pauseMock).not.toHaveBeenCalled();

    engine.stopAll();
    engine.decodedAuxBuffers.delete('blob:http://localhost/mock_unlock');
    engine.ctx = null;
  });

  it('uses latest playbackRate on loadedmetadata after rebind and hands off WebAudio position + wired latency without stale 0s seek', () => {
    const metadataHandlers: Array<() => void> = [];
    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    const loadMock = vi.fn();

    class WiredHandoffAudio {
      src = 'http://127.0.0.1:19847/audio?path=wired.wav';
      readyState = 4;
      paused = true;
      ended = false;
      currentTime = 0; // <audio> remained paused at 0s while WebAudio drove playback
      duration = 60;
      volume = 0;
      playbackRate = 1.0;
      preservesPitch = true;
      play = playMock;
      pause = pauseMock;
      load = loadMock;
      getAttribute = vi.fn(() => this.src);
      addEventListener = vi.fn((ev: string, cb: () => void) => {
        if (ev === 'loadedmetadata') metadataHandlers.push(cb);
      });
      removeEventListener = vi.fn();
      removeAttribute = vi.fn();
    }

    const fakeCtx = {
      state: 'running',
      sampleRate: 48000,
      currentTime: 5.2,
      baseLatency: 0,
      outputLatency: 0,
      getOutputTimestamp: () => ({ contextTime: 5.0, performanceTime: 0 }),
      destination: {},
      close: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      createBufferSource: vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn() })),
    };

    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {},
      AudioContext: class {
        state = 'running';
        sampleRate = 48000;
        currentTime = 0;
        destination = {};
        close = vi.fn().mockResolvedValue(undefined);
        resume = vi.fn().mockResolvedValue(undefined);
        addEventListener = vi.fn();
      },
    };
    (globalThis as Record<string, unknown>).Audio = WiredHandoffAudio;

    const engine = audioPreview as unknown as {
      ctx: unknown;
      wasPlaying: boolean;
      lastRequestedPlaybackRate: number;
      nativeOutputLatencySec: number;
      trackElements: Map<string, Record<string, unknown>>;
      activeWebAudioMainTracks: Map<string, Record<string, unknown>>;
      createManagedHolder: (
        rawUrl: string | undefined,
        filePath: string | undefined,
        label: string,
        playbackRate: number,
        loop?: boolean,
        fallbackFilePath?: string,
        isMainTrack?: boolean
      ) => Record<string, unknown> | null;
      handleAudioDeviceChange: (knownLatencySec?: number) => void;
      stopAll: typeof audioPreview.stopAll;
    };

    engine.stopAll();
    const holder = engine.createManagedHolder(
      'http://127.0.0.1:19847/audio?path=wired.wav',
      '/tmp/wired.wav',
      'Host',
      1.0,
      false,
      undefined,
      true
    )!;
    engine.trackElements.set('sp_wired', holder);
    engine.ctx = fakeCtx;
    engine.wasPlaying = true;
    engine.lastRequestedPlaybackRate = 2.0;
    engine.nativeOutputLatencySec = 0.20; // old Bluetooth latency before plugging wired headphones

    // WebAudio started at ctx=3.0 (inChunk=8.5s) at 2.0x -> at audibleNow=5.0s, position is 8.5 + (5.0-3.0)*2.0 = 12.5s
    engine.activeWebAudioMainTracks.set('sp_wired', {
      chunkIdx: 0,
      chunkUrl: 'http://127.0.0.1:19847/audio?path=wired.wav&proxy=1&chunk=0',
      playbackRate: 2.0,
      startedCtxTime: 3.0,
      startedInChunkSec: 8.5,
      fadeOutLocked: false,
    });

    engine.handleAudioDeviceChange(0.011);

    // 1. Old 0.20s Bluetooth latency immediately replaced by wired 0.011s
    expect(engine.nativeOutputLatencySec).toBeCloseTo(0.011, 3);
    // 2. <audio> pendingSeekSec handed off to WebAudio's 12.5s instead of stale 0s
    expect(holder.pendingSeekSec).toBeCloseTo(12.5, 3);

    // 3. On loadedmetadata after rebind, <audio>.playbackRate adopts latest 2.0x (not creation-time 1.0x)
    for (const cb of metadataHandlers) cb();
    const audioObj = holder.audio as WiredHandoffAudio;
    expect(audioObj.playbackRate).toBe(2.0);
    expect(audioObj.currentTime).toBeCloseTo(12.5, 3);

    engine.stopAll();
    engine.trackElements.delete('sp_wired');
    engine.ctx = null;
  });
});
