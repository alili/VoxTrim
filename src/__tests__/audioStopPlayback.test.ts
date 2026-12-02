import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { audioPreview } from '../engine/audioPreviewEngine';
import { computeEditedTimeline, shouldPausePlaybackOnLayoutChange } from '../engine/timelineEngine';

describe('AudioPreviewEngine stop & pause guarantees', () => {
  const originalWindow = globalThis.window;
  const originalAudio = globalThis.Audio;

  afterEach(() => {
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

  it('immediately stops active Web Audio skim, main, aux, activeNodes, and BGM preview on pauseMultiTrackPlayback', () => {
    const stopMainMock = vi.fn();
    const stopAuxMock = vi.fn();
    const stopSkimMock = vi.fn();
    const stopOscMock = vi.fn();
    const disconnectMock = vi.fn();
    const bgmPauseMock = vi.fn();
    const bgmRemoveAttrMock = vi.fn();
    const bgmLoadMock = vi.fn();

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      wasPlaying: boolean;
      activeNodes: AudioNode[];
      activeSkimTracks: Map<string, { source: AudioBufferSourceNode; gainNode: GainNode; startedCtxTime: number; startedSourceSec: number; playbackRate: number }>;
      activeWebAudioMainTracks: Map<string, { source: AudioBufferSourceNode; gainNode: GainNode; chunkIdx: number; playbackRate: number; startedCtxTime: number; startedInChunkSec: number }>;
      activeWebAudioAux: Map<'intro_bgm' | 'outro_bgm' | 'intro_vo', { url: string; source: AudioBufferSourceNode; gainNode: GainNode; startedCtxTime: number; startOffsetSec: number; playbackRate: number; loop: boolean }>;
      bgmPreviewAudio: HTMLAudioElement | null;
      bgmPreviewSlot: string | null;
      pauseMultiTrackPlayback: () => void;
    };

    engine.ctx = { currentTime: 10 } as AudioContext;
    engine.wasPlaying = true;
    engine.activeNodes = [
      { stop: stopOscMock, disconnect: disconnectMock } as unknown as AudioNode,
    ];
    engine.activeSkimTracks.set('tr1', {
      source: { stop: stopSkimMock, disconnect: disconnectMock } as unknown as AudioBufferSourceNode,
      gainNode: { gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, disconnect: disconnectMock } as unknown as GainNode,
      startedCtxTime: 0,
      startedSourceSec: 0,
      playbackRate: 1,
    });
    engine.activeWebAudioMainTracks.set('tr1', {
      source: { stop: stopMainMock, disconnect: disconnectMock } as unknown as AudioBufferSourceNode,
      gainNode: { gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, disconnect: disconnectMock } as unknown as GainNode,
      chunkIdx: 0,
      playbackRate: 1,
      startedCtxTime: 0,
      startedInChunkSec: 0,
    });
    engine.activeWebAudioAux.set('intro_bgm', {
      url: 'test.mp3',
      source: { stop: stopAuxMock, disconnect: disconnectMock } as unknown as AudioBufferSourceNode,
      gainNode: { disconnect: disconnectMock } as unknown as GainNode,
      startedCtxTime: 0,
      startOffsetSec: 0,
      playbackRate: 1,
      loop: true,
    });
    engine.bgmPreviewAudio = {
      pause: bgmPauseMock,
      removeAttribute: bgmRemoveAttrMock,
      load: bgmLoadMock,
    } as unknown as HTMLAudioElement;
    engine.bgmPreviewSlot = 'intro';

    engine.pauseMultiTrackPlayback();

    expect(engine.wasPlaying).toBe(false);
    expect(stopSkimMock).toHaveBeenCalledWith();
    expect(stopMainMock).toHaveBeenCalledWith();
    expect(stopAuxMock).toHaveBeenCalledWith();
    expect(stopOscMock).toHaveBeenCalledTimes(1);
    expect(bgmPauseMock).toHaveBeenCalledTimes(1);
    expect(bgmRemoveAttrMock).toHaveBeenCalledWith('src');
    expect(bgmLoadMock).toHaveBeenCalledTimes(1);
    expect(engine.bgmPreviewAudio).toBeNull();
    expect(engine.activeNodes).toHaveLength(0);
    engine.ctx = null;
  });

  it('immediately stops WebAudio sources when AudioContext is suspended/interrupted so no ghost audio plays on resume', () => {
    const stopMock = vi.fn();
    const disconnectMock = vi.fn();
    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      activeWebAudioMainTracks: Map<
        string,
        {
          source: AudioBufferSourceNode;
          gainNode: GainNode;
          chunkIdx: number;
          chunkUrl: string;
          playbackRate: number;
          startedCtxTime: number;
          startedInChunkSec: number;
        }
      >;
      stopWebAudioMainTracks: (immediate?: boolean) => void;
    };

    engine.ctx = { state: 'suspended', currentTime: 5 } as unknown as AudioContext;
    engine.activeWebAudioMainTracks.set('tr_ghost', {
      source: { stop: stopMock, disconnect: disconnectMock } as unknown as AudioBufferSourceNode,
      gainNode: {
        gain: { value: 0.9, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        disconnect: disconnectMock,
      } as unknown as GainNode,
      chunkIdx: 0,
      chunkUrl: 'chunk0',
      playbackRate: 1,
      startedCtxTime: 0,
      startedInChunkSec: 0,
    });

    // 非 immediate 模式下，如果 ctx.state !== 'running'，也必须立即 stop() 而非挂起延迟定时
    engine.stopWebAudioMainTracks(false);

    expect(stopMock).toHaveBeenCalledWith();
    expect(disconnectMock).toHaveBeenCalled();
    expect(engine.activeWebAudioMainTracks.size).toBe(0);
    engine.ctx = null;
  });

  it('prevents stopped BGM preview from restarting on late onerror or play() resolution', async () => {
    let createdEl: {
      src: string;
      preload: string;
      volume: number;
      paused: boolean;
      onerror: (() => void) | null;
      onended: (() => void) | null;
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      load: ReturnType<typeof vi.fn>;
      removeAttribute: ReturnType<typeof vi.fn>;
    } | null = null;

    let resolvePlay!: () => void;
    class MockAudio {
      src: string;
      preload = '';
      volume = 1;
      paused = false;
      onerror: (() => void) | null = null;
      onended: (() => void) | null = null;
      play = vi.fn(
        () =>
          new Promise<void>((res) => {
            resolvePlay = res;
          })
      );
      pause = vi.fn(() => {
        this.paused = true;
      });
      load = vi.fn();
      removeAttribute = vi.fn();
      constructor(url = '') {
        this.src = url;
        createdEl = this;
      }
    }

    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).Audio = MockAudio;

    const started = audioPreview.toggleBgmSlotPreview('intro', 'http://127.0.0.1:41234/audio?path=bgm.mp3');
    expect(started).toBe(true);
    expect(createdEl).not.toBeNull();

    // User clicks stop before play() resolves or before an error fires
    audioPreview.stopBgmPreview();
    expect(createdEl!.pause).toHaveBeenCalledTimes(1);

    // Late play() resolution should immediately re-pause
    resolvePlay();
    await Promise.resolve();
    expect(createdEl!.pause).toHaveBeenCalledTimes(2);

    // Late onerror should not reload fallback or call play() a second time
    createdEl!.onerror?.();
    expect(createdEl!.play).toHaveBeenCalledTimes(1);
  });

  it('immediately stops and disconnects retired WebAudio sources when AudioContext is suspended/interrupted', () => {
    const stopMock = vi.fn();
    const disconnectMock = vi.fn();
    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      activeWebAudioMainTracks: Map<
        string,
        {
          source: AudioBufferSourceNode;
          gainNode: GainNode;
          chunkIdx: number;
          chunkUrl: string;
          playbackRate: number;
          startedCtxTime: number;
          startedInChunkSec: number;
        }
      >;
      stopWebAudioMainTracks: (immediate?: boolean) => void;
    };

    engine.ctx = { state: 'suspended', currentTime: 5 } as unknown as AudioContext;
    engine.activeWebAudioMainTracks.set('tr_susp', {
      source: { stop: stopMock, disconnect: disconnectMock } as unknown as AudioBufferSourceNode,
      gainNode: {
        gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        disconnect: disconnectMock,
      } as unknown as GainNode,
      chunkIdx: 0,
      chunkUrl: 'chunk0',
      playbackRate: 1,
      startedCtxTime: 0,
      startedInChunkSec: 0,
    });

    // 非 immediate 模式下，由于 ctx.state !== 'running'，必须立即调用无参 stop() 并断开，不能挂起定时 stop
    engine.stopWebAudioMainTracks(false);
    expect(stopMock).toHaveBeenCalledWith();
    expect(disconnectMock).toHaveBeenCalled();
    engine.ctx = null;
  });
});

describe('shouldPausePlaybackOnLayoutChange', () => {
  it('pauses when leaving or entering intro, outro, record, plan, or publish modes', () => {
    expect(shouldPausePlaybackOnLayoutChange('intro', 'multitrack')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('intro', 'transcript')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('intro', 'outro')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('outro', 'multitrack')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('outro', 'intro')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'intro')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'outro')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'record')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'plan')).toBe(true);
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'publish')).toBe(true);
  });

  it('keeps playback when switching between multitrack and transcript or staying in same mode', () => {
    expect(shouldPausePlaybackOnLayoutChange('multitrack', 'transcript')).toBe(false);
    expect(shouldPausePlaybackOnLayoutChange('transcript', 'multitrack')).toBe(false);
    expect(shouldPausePlaybackOnLayoutChange('intro', 'intro')).toBe(false);
    expect(shouldPausePlaybackOnLayoutChange('outro', 'outro')).toBe(false);
  });

  it('pauses stale main-track <audio>.play() promises when seeked or switched to WebAudio main tracks', async () => {
    let resolvePlay!: () => void;
    const playPromise = new Promise<void>((resolve) => {
      resolvePlay = resolve;
    });
    const pauseMock = vi.fn();
    const fakeEl = {
      src: 'http://localhost:3000/track.wav',
      volume: 1,
      paused: true,
      getAttribute: () => 'http://localhost:3000/track.wav',
      play: vi.fn(() => playPromise),
      pause: pauseMock,
    } as unknown as HTMLAudioElement;

    const engine = audioPreview as unknown as {
      wasPlaying: boolean;
      playbackGeneration: number;
      activeWebAudioMainTracks: Map<string, unknown>;
      safePlayElement: (
        el: HTMLAudioElement,
        gen: number,
        onError?: (err: unknown) => void,
        options?: { isMainTrackElement?: boolean }
      ) => void;
      requestSeek: () => void;
    };

    engine.wasPlaying = true;
    engine.activeWebAudioMainTracks.clear();
    engine.safePlayElement(fakeEl, engine.playbackGeneration, undefined, {
      isMainTrackElement: true,
    });

    // Simulate user clicking transcript to seek while playback is active
    engine.requestSeek();
    resolvePlay();
    await Promise.resolve();
    await Promise.resolve();

    expect(fakeEl.volume).toBe(0);
    expect(pauseMock).toHaveBeenCalledTimes(1);

    // Simulate switching to WebAudio main tracks before an already-pending <audio>.play() resolves
    let resolvePlay2!: () => void;
    const playPromise2 = new Promise<void>((resolve) => {
      resolvePlay2 = resolve;
    });
    const pauseMock2 = vi.fn();
    const fakeEl2 = {
      src: 'http://localhost:3000/track2.wav',
      volume: 1,
      paused: true,
      getAttribute: () => 'http://localhost:3000/track2.wav',
      play: vi.fn(() => playPromise2),
      pause: pauseMock2,
    } as unknown as HTMLAudioElement;

    engine.safePlayElement(fakeEl2, engine.playbackGeneration, undefined, {
      isMainTrackElement: true,
    });
    engine.activeWebAudioMainTracks.set('tr1', {});
    resolvePlay2();
    await Promise.resolve();
    await Promise.resolve();

    expect(fakeEl2.volume).toBe(0);
    expect(pauseMock2).toHaveBeenCalledTimes(1);

    engine.activeWebAudioMainTracks.clear();
    engine.wasPlaying = false;
  });

  it('does not pause or mute a newer safePlayElement call on the same element when an older play() resolves late', async () => {
    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    const pauseMock = vi.fn();
    let callIdx = 0;
    const fakeEl = {
      src: 'http://localhost:3000/track_race.wav',
      volume: 0.9,
      paused: true,
      getAttribute: () => 'http://localhost:3000/track_race.wav',
      play: vi.fn(() =>
        new Promise<void>((res) => {
          callIdx += 1;
          if (callIdx === 1) resolveFirst = res;
          else resolveSecond = res;
        })
      ),
      pause: pauseMock,
    } as unknown as HTMLAudioElement;

    const engine = audioPreview as unknown as {
      wasPlaying: boolean;
      playbackGeneration: number;
      activeWebAudioMainTracks: Map<string, unknown>;
      safePlayElement: (
        el: HTMLAudioElement,
        gen: number,
        onError?: (err: unknown) => void,
        options?: { isMainTrackElement?: boolean }
      ) => void;
      requestSeek: () => void;
    };

    engine.wasPlaying = true;
    engine.activeWebAudioMainTracks.clear();
    const firstGen = engine.playbackGeneration;
    engine.safePlayElement(fakeEl, firstGen, undefined, { isMainTrackElement: true });

    // Simulate rapid second cut/preroll on the same <audio> element
    engine.requestSeek();
    engine.playbackGeneration += 1;
    engine.safePlayElement(fakeEl, engine.playbackGeneration, undefined, { isMainTrackElement: true });

    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();
    // Older promise resolving late must NOT pause or mute the element because a newer play token owns it
    expect(pauseMock).not.toHaveBeenCalled();
    expect(fakeEl.volume).toBe(0.9);

    resolveSecond();
    await Promise.resolve();
    await Promise.resolve();
    expect(pauseMock).not.toHaveBeenCalled();

    engine.wasPlaying = false;
  });

  it('returns false from trySyncWebAudioMainTracks when audible track falls at chunk tail boundary and leaves no active WebAudio tracks', () => {
    (globalThis as Record<string, unknown>).window = {};
    const state = createEmptyProjectState();
    state.tracks = [
      {
        id: 'sp_0',
        name: 'Host',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '',
        audioUrl: 'blob:http://localhost/mock_sp0_tail',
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
    ];
    state.loudnessAligned = false;
    const tl = computeEditedTimeline(state);

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, unknown>;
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
    };

    const mockCtx = {
      state: 'running',
      currentTime: 10,
      destination: {},
    } as unknown as AudioContext;
    engine.ctx = mockCtx;
    engine.activeWebAudioMainTracks.clear();
    // Chunk 0 duration = 29.98s, sourceSec = 29.975s -> inChunkSec >= buf.duration - 0.02
    const tailChunkUrl = 'blob:http://localhost/mock_sp0_tail';
    engine.decodedAuxBuffers.set(tailChunkUrl, { duration: 29.98 } as AudioBuffer);

    const ok = engine.trySyncWebAudioMainTracks(
      state,
      tl,
      state.tracks,
      {
        inColdOpen: false,
        inIntroOrGapSilence: false,
        sourceSec: 29.975,
        spanIndex: 0,
        activeSpeakerId: 'sp_0',
        activeBlockId: null,
        activeTokenId: null,
        isBleeped: false,
        isTrackMuted: false,
        isMouthClickCleaned: false,
        mutedSpeakerId: null,
      },
      29.975,
      29.975,
      1.0,
      true,
      false,
      'sp_0',
      [0],
      100
    );

    expect(ok).toBe(false);
    expect(engine.activeWebAudioMainTracks.size).toBe(0);
    engine.decodedAuxBuffers.delete(tailChunkUrl);
    engine.ctx = null;
  });

  it('cancels scheduled gain automation before unmuting an existing WebAudio main track', () => {
    (globalThis as Record<string, unknown>).window = {};
    const state = createEmptyProjectState();
    state.tracks = [
      {
        id: 'sp_0',
        name: 'Host',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '',
        audioUrl: 'blob:http://localhost/mock_sp0_gain',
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
    ];
    state.loudnessAligned = false;
    const tl = computeEditedTimeline(state);

    const cancelScheduledValues = vi.fn();
    const setTargetAtTime = vi.fn();

    const engine = audioPreview as unknown as {
      ctx: AudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<
        string,
        {
          source: AudioBufferSourceNode;
          gainNode: GainNode;
          chunkIdx: number;
          chunkUrl: string;
          playbackRate: number;
          startedCtxTime: number;
          startedInChunkSec: number;
          startedSilent?: boolean;
        }
      >;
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
    };

    const chunkUrl = 'blob:http://localhost/mock_sp0_gain';
    engine.ctx = { state: 'running', currentTime: 10.002 } as unknown as AudioContext;
    engine.decodedAuxBuffers.set(chunkUrl, { duration: 30 } as AudioBuffer);
    engine.activeWebAudioMainTracks.set('sp_0', {
      source: { stop: vi.fn(), disconnect: vi.fn() } as unknown as AudioBufferSourceNode,
      gainNode: {
        gain: { value: 0, cancelScheduledValues, setTargetAtTime },
        disconnect: vi.fn(),
      } as unknown as GainNode,
      chunkIdx: 0,
      chunkUrl,
      playbackRate: 1,
      startedCtxTime: 10.0,
      startedInChunkSec: 1.0,
      startedSilent: true,
    });

    const ok = engine.trySyncWebAudioMainTracks(
      state,
      tl,
      state.tracks,
      {
        inColdOpen: false,
        inIntroOrGapSilence: false,
        sourceSec: 1.002,
        spanIndex: 0,
        activeSpeakerId: 'sp_0',
        activeBlockId: null,
        activeTokenId: null,
        isBleeped: false,
        isTrackMuted: false,
        isMouthClickCleaned: false,
        mutedSpeakerId: null,
      },
      1.002,
      1.002,
      1.0,
      false,
      false,
      'sp_0',
      [0],
      100
    );

    expect(ok).toBe(true);
    expect(cancelScheduledValues).toHaveBeenCalledWith(10.002);
    expect(setTargetAtTime).toHaveBeenCalled();

    engine.activeWebAudioMainTracks.clear();
    engine.decodedAuxBuffers.delete(chunkUrl);
    engine.ctx = null;
  });
});
