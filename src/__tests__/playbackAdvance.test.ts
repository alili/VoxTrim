import { describe, expect, it, vi } from 'vitest';
import { audioPreview, calibratePlayheadForStart } from '../engine/audioPreviewEngine';
import { createEmptyProjectState, parsePodcraftProjectJson, serializeProjectToPodcraftJson } from '../data/emptyProject';
import { computeEditedTimeline } from '../engine/timelineEngine';
import { parseWaveformEnvelopeBinary } from '../engine/waveformEnvelopeLoader';

describe('Multi-Track Playback Continuity & Splice Resilience', () => {
  it('advances smoothly across tight cuts even with laggy seeking or stalled/ended hardware clock', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const seekHistory: number[] = [];

    class RealisticWebKitAudio {
      _currentTime = 0;
      duration = 30;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      listeners: Record<string, Array<() => void>> = {};

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        seekHistory.push(Number(val.toFixed(3)));
        this._currentTime = val;
        this.ended = false;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener(ev: string, cb: () => void) {
        this.listeners[ev] = this.listeners[ev] || [];
        this.listeners[ev].push(cb);
      }
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = RealisticWebKitAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      tracks: [
        {
          id: 't1',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/host.wav',
          sourceFilePath: '/orig/host.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 1000,
          peaks: [0.1, 0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 't1',
          chapterTitle: '第一段',
          tokens: [
            {
              id: 'tok1',
              type: 'word' as const,
              text: 'Word1',
              sourceStartMs: 0,
              sourceEndMs: 500,
              durationSec: 0.5,
              origDurationSec: 0.5,
            },
            {
              id: 'tok2',
              type: 'word' as const,
              text: 'DeletedCut',
              deleted: true,
              sourceStartMs: 500,
              sourceEndMs: 2500,
              durationSec: 2.0,
              origDurationSec: 2.0,
            },
            {
              id: 'tok3',
              type: 'word' as const,
              text: 'Word2',
              sourceStartMs: 2500,
              sourceEndMs: 2600, // Tight 100ms span (<120ms!)
              durationSec: 0.1,
              origDurationSec: 0.1,
            },
            {
              id: 'tok4',
              type: 'word' as const,
              text: 'DeletedCut2',
              deleted: true,
              sourceStartMs: 2600,
              sourceEndMs: 4000,
              durationSec: 1.4,
              origDurationSec: 1.4,
            },
            {
              id: 'tok5',
              type: 'word' as const,
              text: 'Word3',
              sourceStartMs: 4000,
              sourceEndMs: 6000,
              durationSec: 2.0,
              origDurationSec: 2.0,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    expect(timeline.totalEditedDurationSec).toBe(2.6);

    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 0);

    let playhead = 0;
    let reachedEndAtFrame = -1;

    for (let frame = 0; frame < 220; frame++) {
      const holder = (audioPreview as unknown as { trackElements: Map<string, { audio: RealisticWebKitAudio }> }).trackElements.get('t1');
      // Simulate hardware clock stalling near the end of Span 0 (0.48s) to ensure playhead never deadlocks at span.editedEndSec - 0.001
      if (holder && !holder.audio.paused) {
        if (Math.abs(holder.audio._currentTime - 0.48) > 0.005) {
          holder.audio._currentTime += 0.016;
        }
      }

      const { nextPlayheadSec } = audioPreview.advanceAndSyncPlayback(
        state,
        timeline,
        playhead,
        0.016
      );

      expect(nextPlayheadSec).toBeGreaterThan(playhead);
      playhead = nextPlayheadSec;

      if (nextPlayheadSec >= timeline.totalEditedDurationSec) {
        reachedEndAtFrame = frame;
        break;
      }
    }

    // Must not stop prematurely in first second, and must cleanly finish near ~162 frames (2.6s / 0.016s)
    expect(reachedEndAtFrame).toBeGreaterThan(140);
    expect(playhead).toBe(timeline.totalEditedDurationSec);
    // Must have sought across BOTH cut boundaries (to ~2.5s and ~4.0s) despite the 100ms short middle span!
    expect(seekHistory.some((s) => s >= 2.49 && s <= 2.55)).toBe(true);
    expect(seekHistory.some((s) => s >= 3.99 && s <= 4.05)).toBe(true);
  });

  it('falls back to sourceFilePath if cached normalized filePath fails on load', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const loadedUrls: string[] = [];

    class FallbackTestAudio {
      _currentTime = 0;
      duration = 10;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      listeners: Record<string, Array<() => void>> = {};

      load() {
        loadedUrls.push(this.src);
        if (this.src.includes('missing_tmp.wav')) {
          (this.listeners['error'] || []).forEach((fn) => fn());
        }
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      addEventListener(ev: string, cb: () => void) {
        this.listeners[ev] = this.listeners[ev] || [];
        this.listeners[ev].push(cb);
      }
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = FallbackTestAudio;

    const base = createEmptyProjectState();
    const rawState = {
      ...base,
      tracks: [
        {
          id: 'sp_fallback',
          name: 'Guest',
          role: 'guest' as const,
          roleLabel: '飞行嘉宾 Guest',
          color: '#10b981',
          filePath: '/tmp/podcraft_active_session/missing_tmp.wav',
          sourceFilePath: '/Users/demo/orig_guest.wav',
          durationMs: 10000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.4],
          solo: false,
          muted: false,
        },
      ],
    };

    const json = serializeProjectToPodcraftJson(rawState);
    const rehydrated = parsePodcraftProjectJson(json, undefined, true);
    audioPreview.stopAll();
    audioPreview.preloadTracks(rehydrated);

    expect(loadedUrls.some((u) => u.includes('orig_guest.wav'))).toBe(true);
  });

  it('keeps audio paused when pauseMultiTrackPlayback is called before async play() resolves or a stale rAF frame fires', async () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const pendingResolvers: Array<() => void> = [];

    class DeferredPlayAudio {
      currentTime = 0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      play() {
        return new Promise<void>((resolve) => {
          pendingResolvers.push(() => {
            this.paused = false;
            resolve();
          });
        });
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = DeferredPlayAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      tracks: [
        {
          id: 't_race',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/race_host.wav',
          sourceFilePath: '/orig/race_host.wav',
          durationMs: 20000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.1, 0.2],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_race',
          speakerId: 't_race',
          chapterTitle: '第一段',
          tokens: [
            {
              id: 'tok_r1',
              type: 'word' as const,
              text: 'Hello',
              sourceStartMs: 0,
              sourceEndMs: 2000,
              durationSec: 2,
              origDurationSec: 2,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 0);

    // User immediately hits Stop before deferred play() settles
    audioPreview.pauseMultiTrackPlayback();

    // A stale rAF frame arriving right after stop must not restart playback
    const staleRes = audioPreview.advanceAndSyncPlayback(state, timeline, 0.1, 0.016);
    expect(staleRes.nextPlayheadSec).toBe(0.1);
    expect(staleRes.resolved).toBeNull();

    // Resolve the deferred play() promise; generation guard must immediately re-pause it
    for (const r of pendingResolvers) r();
    await Promise.resolve();
    await Promise.resolve();

    const holder = (
      audioPreview as unknown as { trackElements: Map<string, { audio: DeferredPlayAudio }> }
    ).trackElements.get('t_race');
    expect(holder?.audio.paused).toBe(true);
  });

  it('holds visual playhead while <audio> is seeking and locks back onto hardware currentTime immediately once settled', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class SeekLagAudio {
      currentTime = 0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = SeekLagAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      tracks: [
        {
          id: 't_seek',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/seek_host.wav',
          sourceFilePath: '/orig/seek_host.wav',
          durationMs: 20000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.1, 0.2],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_seek',
          speakerId: 't_seek',
          chapterTitle: '第一段',
          tokens: [
            {
              id: 'tok_s1',
              type: 'word' as const,
              text: 'ContinuousSpeech',
              sourceStartMs: 0,
              sourceEndMs: 4000,
              durationSec: 4,
              origDurationSec: 4,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 0.5);

    const holder = (
      audioPreview as unknown as { trackElements: Map<string, { audio: SeekLagAudio }> }
    ).trackElements.get('t_seek')!;
    expect(holder).toBeDefined();

    // Simulate browser still seeking across cut splice
    holder.audio.seeking = true;
    const held1 = audioPreview.advanceAndSyncPlayback(state, timeline, 0.5, 0.016);
    expect(held1.nextPlayheadSec).toBe(0.5);

    // Once seek finishes, audio is at 0.52s while playhead is at 0.65s -> should snap to hardware 0.52s
    holder.audio.seeking = false;
    holder.audio.currentTime = 0.52;
    const snapped = audioPreview.advanceAndSyncPlayback(state, timeline, 0.65, 0.016);
    expect(snapped.nextPlayheadSec).toBeCloseTo(0.52, 2);

    // And when playhead is behind hardware clock (e.g. hardware at 0.72s while playhead at 0.52s), it catches up immediately
    holder.audio.currentTime = 0.72;
    const caughtUp = audioPreview.advanceAndSyncPlayback(state, timeline, 0.52, 0.016);
    expect(caughtUp.nextPlayheadSec).toBeCloseTo(0.72, 2);
  });

  it('forces splice seek on ducked primary sync track so secondary speaking track is never dragged back', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class MultiTrackSpliceAudio {
      _currentTime = 0;
      duration = 30;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
        this.ended = false;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = MultiTrackSpliceAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      autoSoloMode: 'hard_mute' as const,
      tracks: [
        {
          id: 't_primary',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/host.wav',
          durationMs: 30000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
        {
          id: 't_guest',
          name: 'Guest',
          role: 'guest' as const,
          roleLabel: '嘉宾 Guest',
          color: '#10b981',
          filePath: '/path/guest.wav',
          durationMs: 30000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 't_primary',
          chapterTitle: '段1',
          tokens: [
            {
              id: 'p1',
              type: 'word' as const,
              text: '开场',
              sourceStartMs: 0,
              sourceEndMs: 800,
              durationSec: 0.8,
              origDurationSec: 0.8,
            },
            {
              id: 'p_del',
              type: 'word' as const,
              text: '删掉',
              deleted: true,
              sourceStartMs: 800,
              sourceEndMs: 2800,
              durationSec: 2.0,
              origDurationSec: 2.0,
            },
          ],
        },
        {
          blockId: 'b2',
          speakerId: 't_guest',
          chapterTitle: '段2',
          tokens: [
            {
              id: 'g1',
              type: 'word' as const,
              text: '嘉宾接话',
              sourceStartMs: 2800,
              sourceEndMs: 5000,
              durationSec: 2.2,
              origDurationSec: 2.2,
            },
          ],
        },
      ],
    };

    const timeline = computeEditedTimeline(state);
    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 0.75);
    audioPreview.syncMultiTrackPlayback(state, timeline, 0.78, true);

    // 跨过 0.8s 切点到达 0.82s（源码 2.82s）：此时主同步轨 t_primary 被 Auto-Solo 压低（<=0.06）
    audioPreview.syncMultiTrackPlayback(state, timeline, 0.82, true);

    const elements = (
      audioPreview as unknown as { trackElements: Map<string, { audio: MultiTrackSpliceAudio }> }
    ).trackElements;
    expect(elements.get('t_primary')!.audio.currentTime).toBeCloseTo(2.82, 2);
    expect(elements.get('t_guest')!.audio.currentTime).toBeCloseTo(2.82, 2);

    // 下一帧不能因为主轨没对齐把副轨拉回旧位置
    audioPreview.syncMultiTrackPlayback(state, timeline, 0.85, true);
    expect(elements.get('t_guest')!.audio.currentTime).toBeGreaterThanOrEqual(2.82);
  });

  it('keeps tracks with positive syncOffsetMs silent before their start time and starts on cue', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class OffsetAudio {
      _currentTime = 0;
      duration = 30;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
        this.ended = false;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = OffsetAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      recordingMode: 'multi_device_align' as const,
      tracks: [
        {
          id: 't_ref',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/host.wav',
          durationMs: 10000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
        {
          id: 't_late',
          name: 'LateGuest',
          role: 'guest' as const,
          roleLabel: '嘉宾 Guest',
          color: '#10b981',
          filePath: '/path/late_guest.wav',
          durationMs: 10000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 2000,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 't_ref',
          chapterTitle: '段1',
          tokens: [
            {
              id: 'w1',
              type: 'word' as const,
              text: '前面两秒嘉宾还没开始录',
              sourceStartMs: 0,
              sourceEndMs: 5000,
              durationSec: 5.0,
              origDurationSec: 5.0,
            },
          ],
        },
      ],
    };

    const timeline = computeEditedTimeline(state);
    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 0.5);
    audioPreview.syncMultiTrackPlayback(state, timeline, 0.5, true);

    const lateEl = (
      audioPreview as unknown as { trackElements: Map<string, { audio: OffsetAudio }> }
    ).trackElements.get('t_late')!.audio;
    expect(lateEl.paused).toBe(true);
    expect(lateEl.volume).toBe(0);

    // 到达 2.5s 后，LateGuest 应从自身 0.5s 处起播
    audioPreview.syncMultiTrackPlayback(state, timeline, 2.5, true);
    expect(lateEl.paused).toBe(false);
    expect(lateEl.currentTime).toBeCloseTo(0.5, 2);
  });

  it('keeps WENV binary envelope authentic durationMs (numBins * binMs)', () => {
    const numBins = 200;
    const binMs = 5;
    const buf = new ArrayBuffer(16 + numBins * 6);
    const view = new DataView(buf);
    view.setUint8(0, 'W'.charCodeAt(0));
    view.setUint8(1, 'E'.charCodeAt(0));
    view.setUint8(2, 'N'.charCodeAt(0));
    view.setUint8(3, 'V'.charCodeAt(0));
    view.setUint32(4, 1, true);
    view.setUint32(8, binMs, true);
    view.setUint32(12, numBins, true);

    const parsed = parseWaveformEnvelopeBinary(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.durationMs).toBe(1000);
  });

  it('holds playhead at start until <audio> actually leaves paused/buffering and advances from baseline, with 1500ms timeout guard', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class StartupLagAudio {
      _currentTime = 50.0; // Simulate stale position before seek completes
      duration = 60;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
        this.ended = false;
      }
      play() {
        // Simulate async CoreAudio startup delay: stays paused until explicitly unpaused
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = StartupLagAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_startup',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/startup_host.wav',
          durationMs: 60000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_startup',
          speakerId: 't_startup',
          chapterTitle: '第一段',
          tokens: [
            {
              id: 'tok_start_1',
              type: 'word' as const,
              text: '开场语音',
              sourceStartMs: 0,
              sourceEndMs: 30000,
              durationSec: 30,
              origDurationSec: 30,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    audioPreview.stopAll();
    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;
    try {
      audioPreview.startFromUserGesture(state, timeline, 10.0);
      const holder = (
        audioPreview as unknown as { trackElements: Map<string, { audio: StartupLagAudio }> }
      ).trackElements.get('t_startup')!;

      // Even if currentTime was temporarily 50.0 or paused=true, playhead must stay at 10.0
      holder.audio._currentTime = 50.0;
      holder.audio.paused = true;
      fakePerfMs = 1100;
      expect(audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016).nextPlayheadSec).toBe(10.0);

      // Even after seek sets currentTime=10.0 and paused=false, if hardware hasn't moved (>=6ms) at 700ms, still hold
      holder.audio._currentTime = 10.0;
      holder.audio.paused = false;
      fakePerfMs = 1700;
      expect(audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016).nextPlayheadSec).toBe(10.0);

      // Once audio actually moves forward to 10.025s, playhead confirms startup and advances!
      holder.audio._currentTime = 10.025;
      fakePerfMs = 1725;
      const confirmed = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(confirmed.nextPlayheadSec).toBeGreaterThan(10.0);

      // Strong consistency guard: even past 1500ms, if audio has NOT started advancing, playhead MUST still hold
      audioPreview.stopAll();
      fakePerfMs = 5000;
      audioPreview.startFromUserGesture(state, timeline, 10.0);
      fakePerfMs = 6600;
      const stillHolding = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(stillHolding.nextPlayheadSec).toBe(10.0);
      expect(stillHolding.holdingForAudio).toBe(true);

      // The instant audio actually starts playing and advances past baseline, playhead confirms and aligns
      const holderAfter = (
        audioPreview as unknown as { trackElements: Map<string, { audio: StartupLagAudio }> }
      ).trackElements.get('t_startup')!;
      holderAfter.audio.paused = false;
      holderAfter.audio._currentTime = 10.03;
      fakePerfMs = 6630;
      const aligned = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(aligned.nextPlayheadSec).toBeCloseTo(10.03, 2);
      expect(aligned.holdingForAudio).toBe(false);
    } finally {
      performance.now = realPerfNow;
      audioPreview.stopAll();
    }
  });

  it('uses 2-pass WebAudio scheduling so WSOLA stretch time does not make startedCtxTime lead audio, and holds during output warmup', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    const scheduledStarts: Array<{ when: number; offset: number }> = [];
    let mockCtxTime = 0;
    let mockOutputCtxTime = 0;

    class MockGainNode {
      gain = {
        value: 1,
        setValueAtTime: () => {},
        linearRampToValueAtTime: () => {},
        setTargetAtTime: () => {},
        cancelScheduledValues: () => {},
      };
      connect() {
        return this;
      }
      disconnect() {}
    }

    class MockBufferSource {
      buffer: AudioBuffer | null = null;
      playbackRate = { value: 1, setTargetAtTime: () => {} };
      onended: (() => void) | null = null;
      connect() {
        return new MockGainNode();
      }
      disconnect() {}
      start(when = 0, offset = 0) {
        scheduledStarts.push({ when, offset });
      }
      stop() {}
    }

    class MockAudioContext {
      state: AudioContextState = 'running';
      sampleRate = 48000;
      baseLatency = 0.01;
      outputLatency = 0.02;
      get currentTime() {
        return mockCtxTime;
      }
      getOutputTimestamp() {
        return { contextTime: mockOutputCtxTime, performanceTime: 0 };
      }
      resume() {
        this.state = 'running';
        return Promise.resolve();
      }
      createBuffer(ch: number, len: number, sr: number) {
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          duration: len / sr,
          getChannelData: () => new Float32Array(len),
        } as unknown as AudioBuffer;
      }
      createBufferSource() {
        return new MockBufferSource();
      }
      createGain() {
        return new MockGainNode();
      }
      addEventListener() {}
    }

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = MockAudioContext;

    const engineAny = audioPreview as unknown as {
      ctx: MockAudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      getOrCreateStretchedChunk: (
        ctx: AudioContext,
        url: string,
        buf: AudioBuffer,
        rate: number
      ) => { buf: AudioBuffer; effectiveRate: number };
      activeWebAudioMainTracks: Map<string, { startedCtxTime: number; startedInChunkSec: number }>;
    };
    const origGetStretched = engineAny.getOrCreateStretchedChunk.bind(audioPreview);

    try {
      audioPreview.stopAll();
      engineAny.ctx = new MockAudioContext();

      const base = createEmptyProjectState();
      const state = {
        ...base,
        proxyEditingEnabled: true,
        loudnessAligned: false,
        playbackRate: 1.5,
        tracks: [
          {
            id: 't_wa',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Fwa.wav',
            filePath: '/tmp/wa.wav',
            durationMs: 20000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_wa',
            speakerId: 't_wa',
            chapterTitle: '段1',
            tokens: [
              {
                id: 'w_wa',
                type: 'word' as const,
                text: '测试倍速同步',
                sourceStartMs: 0,
                sourceEndMs: 10000,
                durationSec: 10,
                origDurationSec: 10,
              },
            ],
          },
        ],
      };
      const timeline = computeEditedTimeline(state);
      const fakeBuf = {
        numberOfChannels: 1,
        length: 16000 * 10,
        sampleRate: 16000,
        duration: 10,
        getChannelData: () => new Float32Array(16000 * 10),
      } as unknown as AudioBuffer;
      const chunkUrl = '/api/audio-stream?path=%2Ftmp%2Fwa.wav&proxy=1&chunk=0';
      engineAny.decodedAuxBuffers.set(chunkUrl, fakeBuf);

      // Simulate WSOLA stretching taking 350ms of AudioContext time during Pass 1
      engineAny.getOrCreateStretchedChunk = (ctx, url, buf, rate) => {
        mockCtxTime += 0.35;
        return { buf, effectiveRate: rate };
      };

      audioPreview.startFromUserGesture(state, timeline, 0);
      expect(scheduledStarts.length).toBe(1);
      // Pass 2 must sample ctx.currentTime AFTER WSOLA (+0.35s) and schedule at +0.012s
      expect(scheduledStarts[0].when).toBeCloseTo(0.362, 3);
      const activeEntry = engineAny.activeWebAudioMainTracks.get('t_wa');
      expect(activeEntry?.startedCtxTime).toBeCloseTo(0.362, 3);

      // While audible output time is still behind startedCtxTime (warmup), playhead must not race ahead
      mockCtxTime = 0.365;
      mockOutputCtxTime = 0.34;
      const warmupAdvance = audioPreview.advanceAndSyncPlayback(state, timeline, 0, 0.016);
      expect(warmupAdvance.nextPlayheadSec).toBe(0);

      // Once audible output passes startedCtxTime by 0.1s at 1.5x, playhead locks to 0.15s
      mockCtxTime = 0.48;
      mockOutputCtxTime = 0.462;
      const activeAdvance = audioPreview.advanceAndSyncPlayback(state, timeline, 0, 0.016);
      expect(activeAdvance.nextPlayheadSec).toBeCloseTo(0.15, 3);
    } finally {
      engineAny.getOrCreateStretchedChunk = origGetStretched;
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('waits cleanly for suspended AudioContext resume when proxy chunks are decoded instead of thrashing <audio>', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    let htmlAudioPlayCalls = 0;

    class NoThrashAudio {
      _currentTime = 0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        htmlAudioPlayCalls += 1;
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = NoThrashAudio;

    class SuspendedAudioContext {
      state: AudioContextState = 'suspended';
      sampleRate = 48000;
      currentTime = 0;
      resume() {
        return new Promise<void>(() => {
          // Remain pending during initial frames
        });
      }
      createBuffer(ch: number, len: number, sr: number) {
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          duration: len / sr,
          getChannelData: () => new Float32Array(len),
        } as unknown as AudioBuffer;
      }
      createBufferSource() {
        return {
          buffer: null,
          connect: () => {},
          start: () => {},
        };
      }
      addEventListener() {}
    }

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = SuspendedAudioContext;

    const engineAny = audioPreview as unknown as {
      ctx: SuspendedAudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = new SuspendedAudioContext();

      const base = createEmptyProjectState();
      const state = {
        ...base,
        proxyEditingEnabled: true,
        loudnessAligned: false,
        tracks: [
          {
            id: 't_susp',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Fsusp.wav',
            filePath: '/tmp/susp.wav',
            durationMs: 20000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_susp',
            speakerId: 't_susp',
            chapterTitle: '段1',
            tokens: [
              {
                id: 'w_susp',
                type: 'word' as const,
                text: '等待唤醒',
                sourceStartMs: 0,
                sourceEndMs: 10000,
                durationSec: 10,
                origDurationSec: 10,
              },
            ],
          },
        ],
      };
      const timeline = computeEditedTimeline(state);
      const fakeBuf = {
        numberOfChannels: 1,
        length: 16000 * 10,
        sampleRate: 16000,
        duration: 10,
        getChannelData: () => new Float32Array(16000 * 10),
      } as unknown as AudioBuffer;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fsusp.wav&proxy=1&chunk=0',
        fakeBuf
      );

      audioPreview.startFromUserGesture(state, timeline, 1.0);
      // Only unlock call (if any), never full playback thrash; and playhead holds while suspended
      const held = audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.016);
      expect(held.nextPlayheadSec).toBe(1.0);
      expect(htmlAudioPlayCalls).toBeLessThanOrEqual(1);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('does not repeatedly resync WebAudio buffer near chunk/buffer tail or prematurely flip spanIndex before a splice', () => {
    let sourceStartCount = 0;
    class RunningAudioContext {
      state = 'running';
      currentTime = 10.0;
      baseLatency = 0;
      outputLatency = 0;
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      getOutputTimestamp() {
        return { contextTime: this.currentTime, performanceTime: performance.now() };
      }
      createGain() {
        return {
          gain: {
            value: 1,
            setValueAtTime: () => {},
            linearRampToValueAtTime: () => {},
            setTargetAtTime: () => {},
            cancelScheduledValues: () => {},
          },
          connect: () => this.destination,
          disconnect: () => {},
        };
      }
      createBufferSource() {
        return {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect: () => ({ connect: () => {} }),
          disconnect: () => {},
          start: () => {
            sourceStartCount += 1;
          },
          stop: () => {},
        };
      }
    }

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = RunningAudioContext;

    const engineAny = audioPreview as unknown as {
      ctx: RunningAudioContext | null;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      webAudioStalledUntilPerfMs: number;
    };

    try {
      audioPreview.stopAll();
      const mockCtx = new RunningAudioContext();
      engineAny.ctx = mockCtx;
      engineAny.webAudioStalledUntilPerfMs = 0;

      const base = createEmptyProjectState();
      const state = {
        ...base,
        proxyEditingEnabled: true,
        loudnessAligned: false,
        tracks: [
          {
            id: 't_tail',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Ftail.wav',
            filePath: '/tmp/tail.wav',
            durationMs: 12000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_tail',
            speakerId: 't_tail',
            chapterTitle: '段1',
            tokens: [
              { id: 'w1', type: 'word' as const, text: '一', sourceStartMs: 0, sourceEndMs: 3000, durationSec: 3, origDurationSec: 3 },
              { id: 'w_del1', type: 'word' as const, text: '删1', sourceStartMs: 3000, sourceEndMs: 4000, durationSec: 1, origDurationSec: 1, deleted: true },
              { id: 'w2', type: 'word' as const, text: '二', sourceStartMs: 4000, sourceEndMs: 7000, durationSec: 3, origDurationSec: 3 },
              { id: 'w_del2', type: 'word' as const, text: '删2', sourceStartMs: 7000, sourceEndMs: 8000, durationSec: 1, origDurationSec: 1, deleted: true },
              { id: 'w3', type: 'word' as const, text: '三', sourceStartMs: 8000, sourceEndMs: 10000, durationSec: 2, origDurationSec: 2 },
            ],
          },
        ],
      };

      const timeline = computeEditedTimeline(state);
      const fakeBuf = {
        numberOfChannels: 1,
        length: 16000 * 10,
        sampleRate: 16000,
        duration: 10,
        getChannelData: () => new Float32Array(16000 * 10),
      } as unknown as AudioBuffer;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Ftail.wav&proxy=1&chunk=0',
        fakeBuf
      );

      // Play right before buffer tail [9.965..9.978] (within last 40ms of buffer)
      audioPreview.startFromUserGesture(state, timeline, 7.965);
      expect(sourceStartCount).toBe(1);

      // Advance clock slightly into the tail (< buf.duration - 0.02); must NOT re-trigger start()
      mockCtx.currentTime = 10.020;
      audioPreview.advanceAndSyncPlayback(state, timeline, 7.965, 0.008);
      mockCtx.currentTime = 10.026;
      audioPreview.advanceAndSyncPlayback(state, timeline, 7.973, 0.006);
      expect(sourceStartCount).toBe(1);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('does not repeatedly re-seek secondary <audio> track on small keyframe drift when primary sync track is muted', () => {
    const seekCounts = new WeakMap<TrackableFakeAudio, number>();

    class TrackableFakeAudio {
      _currentTime = 0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(v: number) {
        seekCounts.set(this, (seekCounts.get(this) ?? 0) + 1);
        this._currentTime = v;
        this.ended = false;
      }
      setCurrentTimeRaw(v: number) {
        this._currentTime = v;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }

    // @ts-expect-error test mock
    globalThis.Audio = TrackableFakeAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_pri',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: 'blob:t_pri',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: true,
        },
        {
          id: 't_sec',
          name: 'Guest',
          role: 'guest' as const,
          roleLabel: '嘉宾 Guest',
          color: '#10b981',
          audioUrl: 'blob:t_sec',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_1',
          speakerId: 't_sec',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '你好', sourceStartMs: 0, sourceEndMs: 5000, durationSec: 5, origDurationSec: 5 },
          ],
        },
      ],
    };

    const timeline = computeEditedTimeline(state);
    audioPreview.stopAll();
    audioPreview.startFromUserGesture(state, timeline, 1.0);
    const trackElements = (
      audioPreview as unknown as {
        trackElements: Map<string, { audio: TrackableFakeAudio }>;
      }
    ).trackElements;
    const secAudio = trackElements.get('t_sec')!.audio;
    secAudio.paused = false;
    secAudio.seeking = false;
    secAudio.readyState = 4;

    const initialSeeks = seekCounts.get(secAudio) ?? 0;
    // Simulate typical 60ms keyframe/decode offset on <audio> after 350ms playback (> old 280ms cooldown & 35ms threshold)
    const nowSpy = vi.spyOn(performance, 'now');
    try {
      let t = performance.now();
      nowSpy.mockImplementation(() => t);
      t += 350;
      secAudio.setCurrentTimeRaw(1.30); // 60ms behind target 1.36s
      audioPreview.syncMultiTrackPlayback(state, timeline, 1.36, true);
      t += 350;
      secAudio.setCurrentTimeRaw(1.65); // 60ms behind target 1.71s
      audioPreview.syncMultiTrackPlayback(state, timeline, 1.71, true);
      expect(seekCounts.get(secAudio) ?? 0).toBe(initialSeeks);
    } finally {
      nowSpy.mockRestore();
      audioPreview.stopAll();
    }
  });

  it('keeps audible clock monotonic and avoids replaying WebAudio source when getOutputTimestamp jitters', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    let sourceStartCount = 0;
    let reportedOutputTime = 9.95;

    const mockCtx = {
      state: 'running',
      currentTime: 10.0,
      sampleRate: 48000,
      baseLatency: 0.02,
      outputLatency: 0.03,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: reportedOutputTime, performanceTime: 0 }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 10, length: 480000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        playbackRate: { value: 1 },
        connect: vi.fn(() => ({ connect: vi.fn() })),
        start: vi.fn(() => {
          sourceStartCount += 1;
        }),
        stop: vi.fn(),
        disconnect: vi.fn(),
        onended: null,
      })),
    };

    const prevAudioCtx = (globalThis as Record<string, unknown>).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_jitter',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人',
          color: '#3b82f6',
          filePath: '/tmp/jitter.wav',
          durationMs: 20000,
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
          speakerId: 't_jitter',
          chapterTitle: '段落',
          tokens: [
            {
              id: 'w1',
              type: 'word' as const,
              text: '测试不重播',
              sourceStartMs: 0,
              sourceEndMs: 10000,
              durationSec: 10,
              origDurationSec: 10,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fjitter.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      audioPreview.startFromUserGesture(state, timeline, 2.0);
      expect(sourceStartCount).toBe(1);

      // Advance normally by 200ms
      mockCtx.currentTime = 10.20;
      reportedOutputTime = 10.15;
      const r1 = audioPreview.advanceAndSyncPlayback(state, timeline, 2.0, 0.2);

      // Simulate CoreAudio getOutputTimestamp() suddenly dropping backward by 400ms
      mockCtx.currentTime = 10.25;
      reportedOutputTime = 9.75;
      audioPreview.advanceAndSyncPlayback(state, timeline, r1.nextPlayheadSec, 0.05);

      // Must NOT restart/replay the WebAudio source
      expect(sourceStartCount).toBe(1);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('pre-schedules sample-accurate cut stop & zero-offset next span start and promotes seamlessly across splice', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const createdSources: Array<{
      startAt: number;
      startOffset: number;
      stopAt: number | null;
    }> = [];

    const mockCtx = {
      state: 'running',
      currentTime: 10.0,
      sampleRate: 48000,
      baseLatency: 0,
      outputLatency: 0,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: mockCtx.currentTime, performanceTime: 0 }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => {
        const record = { startAt: -1, startOffset: -1, stopAt: null as number | null };
        createdSources.push(record);
        return {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect: vi.fn((node: unknown) => node),
          disconnect: vi.fn(),
          start: vi.fn((when = 0, offset = 0) => {
            record.startAt = when;
            record.startOffset = offset;
          }),
          stop: vi.fn((when = 0) => {
            record.stopAt = when;
          }),
        };
      }),
    };

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_splice',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fsplice_sched.wav',
          filePath: '/tmp/splice_sched.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_splice',
          speakerId: 't_splice',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '前段', sourceStartMs: 0, sourceEndMs: 2000, durationSec: 2, origDurationSec: 2 },
            { id: 'w_del', type: 'word' as const, text: '删掉', sourceStartMs: 2000, sourceEndMs: 8000, durationSec: 6, origDurationSec: 6, deleted: true },
            { id: 'w2', type: 'word' as const, text: '后段', sourceStartMs: 8000, sourceEndMs: 12000, durationSec: 4, origDurationSec: 4 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, { startedCtxTime: number; startedInChunkSec: number }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fsplice_sched.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      // 起播在 1.90s（距切点 2.00s 还有 100ms）
      audioPreview.startFromUserGesture(state, timeline, 1.90);
      expect(createdSources).toHaveLength(1);
      const firstStartedAt = createdSources[0].startAt; // 10.012

      // 推进到 1.96s（距切点 2.00s 剩余 40ms <= 85ms 窗口），触发前瞻预排期
      mockCtx.currentTime = firstStartedAt + 0.06;
      const r1 = audioPreview.advanceAndSyncPlayback(state, timeline, 1.90, 0.06);
      expect(r1.nextPlayheadSec).toBeCloseTo(1.96, 3);
      expect(createdSources).toHaveLength(2);
      // 旧节点应在切点 cutCtxTime = firstStartedAt + 0.10 起执行 36ms 等功率交叉淡出并延后 4ms 尾裕量停止
      const expectedCutCtx = firstStartedAt + 0.10;
      expect(createdSources[0].stopAt).toBeCloseTo(expectedCutCtx + 0.04, 3);
      // 下一段节点应在同一 cutCtxTime 从 nextSpan.sourceStartSec = 8.0s（0ms 偏移）起播
      expect(createdSources[1].startAt).toBeCloseTo(expectedCutCtx, 3);
      expect(createdSources[1].startOffset).toBeCloseTo(8.0, 3);

      // 跨过切点进入 2.02s：直接晋升预排期节点，绝不重复创建第 3 个 AudioBufferSourceNode
      mockCtx.currentTime = expectedCutCtx + 0.02;
      const r2 = audioPreview.advanceAndSyncPlayback(state, timeline, r1.nextPlayheadSec, 0.06);
      expect(r2.nextPlayheadSec).toBeGreaterThan(2.0);
      expect(createdSources).toHaveLength(2);
      const promoted = engineAny.activeWebAudioMainTracks.get('t_splice');
      expect(promoted?.startedInChunkSec).toBeCloseTo(8.0, 3);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('prevents old span replay when outputLatency is 120ms and source.onended fires early at cutCtxTime', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const createdSources: Array<{
      startAt: number;
      startOffset: number;
      stopAt: number | null;
      triggerEnded: () => void;
    }> = [];

    const mockCtx = {
      state: 'running',
      currentTime: 10.0,
      sampleRate: 48000,
      baseLatency: 0.02,
      outputLatency: 0.10,
      destination: {},
      getOutputTimestamp: () => ({
        contextTime: Math.max(0, mockCtx.currentTime - 0.12),
        performanceTime: 0,
      }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => {
        const ref: {
          startAt: number;
          startOffset: number;
          stopAt: number | null;
          onended: (() => void) | null;
          triggerEnded: () => void;
        } = {
          startAt: -1,
          startOffset: -1,
          stopAt: null,
          onended: null,
          triggerEnded: () => {
            ref.onended?.();
          },
        };
        createdSources.push(ref);
        return {
          buffer: null,
          playbackRate: { value: 1 },
          set onended(fn: (() => void) | null) {
            ref.onended = fn;
          },
          get onended() {
            return ref.onended;
          },
          connect: vi.fn((node: unknown) => node),
          disconnect: vi.fn(),
          start: vi.fn((when = 0, offset = 0) => {
            ref.startAt = when;
            ref.startOffset = offset;
          }),
          stop: vi.fn((when = 0) => {
            ref.stopAt = when;
          }),
        };
      }),
    };

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_lat',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Flat_sched.wav',
          filePath: '/tmp/lat_sched.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_lat',
          speakerId: 't_lat',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '前段', sourceStartMs: 0, sourceEndMs: 2000, durationSec: 2, origDurationSec: 2 },
            { id: 'w_del', type: 'word' as const, text: '删掉', sourceStartMs: 2000, sourceEndMs: 8000, durationSec: 6, origDurationSec: 6, deleted: true },
            { id: 'w2', type: 'word' as const, text: '后段', sourceStartMs: 8000, sourceEndMs: 12000, durationSec: 4, origDurationSec: 4 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, { startedCtxTime: number; startedInChunkSec: number }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Flat_sched.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      // 在 1.70s 起播（距切点 2.00s 还有 300ms）
      audioPreview.startFromUserGesture(state, timeline, 1.70);
      expect(createdSources).toHaveLength(1);
      const firstStartedAt = createdSources[0].startAt; // 10.012
      const expectedCutCtx = firstStartedAt + 0.30; // 10.312

      // 硬件推进到 10.18（可听仅 10.06 -> playhead ~1.75s，距切点仍有 250ms），但硬件距切点 132ms <= 240ms，应提前无损排期
      mockCtx.currentTime = 10.18;
      const r1 = audioPreview.advanceAndSyncPlayback(state, timeline, 1.70, 0.05);
      expect(createdSources).toHaveLength(2);
      expect(createdSources[1].startAt).toBeCloseTo(expectedCutCtx, 3);

      // 硬件到达切点 + 2ms，旧段 source.onended 提前触发，但此时可听时间仍在旧段（1.90s < 2.00s）
      mockCtx.currentTime = expectedCutCtx + 0.005;
      createdSources[0].triggerEnded();

      // 继续推进可听帧：绝不能删除 fadeOutLocked 条目或重建第 3 个旧段源
      const r2 = audioPreview.advanceAndSyncPlayback(state, timeline, r1.nextPlayheadSec, 0.05);
      expect(createdSources).toHaveLength(2);

      // 当可听时间跨过 2.00s 后，无缝晋升第 2 个源，依然总共只有 2 个源
      mockCtx.currentTime = expectedCutCtx + 0.14;
      const r3 = audioPreview.advanceAndSyncPlayback(state, timeline, r2.nextPlayheadSec, 0.05);
      expect(r3.nextPlayheadSec).toBeGreaterThan(2.0);
      expect(createdSources).toHaveLength(2);
      const promoted = engineAny.activeWebAudioMainTracks.get('t_lat');
      expect(promoted?.startedInChunkSec).toBeCloseTo(8.0, 3);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('preloads previous 30s chunk (chunkIdx - 1) when warming up near start of a chunk for backward preroll', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const fetchedUrls: string[] = [];
    const prevFetch = globalThis.fetch;
    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    const mockCtx = {
      state: 'running',
      currentTime: 0,
      sampleRate: 48000,
      decodeAudioData: vi.fn().mockResolvedValue({ duration: 30, length: 480000, numberOfChannels: 1 }),
    };
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };
    globalThis.fetch = vi.fn((url: string | URL | Request) => {
      fetchedUrls.push(String(url));
      return Promise.resolve({
        ok: true,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
      } as Response);
    }) as unknown as typeof fetch;

    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      decodingAuxUrls: Set<string>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.clear();
      engineAny.decodingAuxUrls.clear();

      audioPreview.warmupTrackBuffersForSkim(
        [
          {
            id: 't_chunk',
            name: 'Host',
            role: 'host',
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Fchunk_back.wav',
            filePath: '/tmp/chunk_back.wav',
            durationMs: 90000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        true,
        31.0,
        false
      );

      expect(fetchedUrls).toContain('/api/audio-stream?path=%2Ftmp%2Fchunk_back.wav&proxy=1&chunk=1');
      expect(fetchedUrls).toContain('/api/audio-stream?path=%2Ftmp%2Fchunk_back.wav&proxy=1&chunk=0');
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.decodingAuxUrls.clear();
      engineAny.ctx = null;
      globalThis.fetch = prevFetch;
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('uses smooth fadeout instead of 0ms hard cut when preroll restarts during active WebAudio playback', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const stopCalls: Array<{ idx: number; when: number | undefined }> = [];
    let srcCounter = 0;

    const mockCtx = {
      state: 'running',
      currentTime: 5.0,
      sampleRate: 48000,
      baseLatency: 0,
      outputLatency: 0,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: mockCtx.currentTime, performanceTime: 0 }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 0.9,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => {
        const myIdx = srcCounter++;
        return {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect: vi.fn((node: unknown) => node),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn((when?: number) => {
            stopCalls.push({ idx: myIdx, when });
          }),
        };
      }),
    };

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_smooth',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fsmooth_preroll.wav',
          filePath: '/tmp/smooth_preroll.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_smooth',
          speakerId: 't_smooth',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '测试自动回听平滑过渡', sourceStartMs: 0, sourceEndMs: 12000, durationSec: 12, origDurationSec: 12 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fsmooth_preroll.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      audioPreview.startFromUserGesture(state, timeline, 5.0);
      mockCtx.currentTime = 5.5;
      // 模拟播放中删词后触发自动回听起播
      audioPreview.startFromUserGesture(state, timeline, 2.0);

      // 第 0 个源应通过平滑淡出在 currentTime + fadeOutSec + 0.006 停止，而非 immediate 硬切 stop(0)/stop()
      const firstStop = stopCalls.find((s) => s.idx === 0);
      expect(firstStop).toBeDefined();
      expect(firstStop!.when).toBeGreaterThan(5.5 + 0.01);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('holds playhead and skips <audio>抢播 while AudioContext is suspended during webAudioPendingResume, then starts WebAudio once on resume', async () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const htmlAudioPlayVolumes: number[] = [];
    class ResumeGateAudio {
      _currentTime = 0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 0;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        htmlAudioPlayVolumes.push(this.volume);
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    const prevAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
    // @ts-expect-error test mock
    globalThis.Audio = ResumeGateAudio;

    let webAudioStartCount = 0;
    let resolveResume!: () => void;
    const resumePromise = new Promise<void>((r) => {
      resolveResume = () => {
        mockCtx.state = 'running';
        r();
      };
    });
    const mockCtx = {
      state: 'suspended' as AudioContextState,
      currentTime: 0,
      sampleRate: 48000,
      baseLatency: 0.01,
      outputLatency: 0.02,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
      resume: vi.fn(() => resumePromise),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect: vi.fn((n: unknown) => n),
        disconnect: vi.fn(),
        start: vi.fn((when = 0) => {
          if (when > 0) webAudioStartCount++;
        }),
        stop: vi.fn(),
      })),
    };
    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_resume_gate',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fresume_gate.wav',
          filePath: '/tmp/resume_gate.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_rg',
          speakerId: 't_resume_gate',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '测试唤醒门控', sourceStartMs: 0, sourceEndMs: 12000, durationSec: 12, origDurationSec: 12 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, unknown>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fresume_gate.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      audioPreview.startFromUserGesture(state, timeline, 2.0);
      // 等待 resume 期间：不应以非零音量抢播 <audio>，也不应创建 WebAudio 主轨源
      expect(htmlAudioPlayVolumes.every((v) => v === 0)).toBe(true);
      expect(webAudioStartCount).toBe(0);

      // 即使期间 rAF 触发 advanceAndSyncPlayback，游标也必须锁定在 2.0 不抢跑
      const whileSuspended = audioPreview.advanceAndSyncPlayback(state, timeline, 2.0, 0.05);
      expect(whileSuspended.nextPlayheadSec).toBe(2.0);
      expect(webAudioStartCount).toBe(0);

      // ctx.resume() 完成后只起播一次 WebAudio 源
      resolveResume();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(webAudioStartCount).toBe(1);
      expect(engineAny.activeWebAudioMainTracks.size).toBe(1);
    } finally {
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
      // @ts-expect-error restore
      globalThis.Audio = prevAudio;
    }
  });

  it('defers <audio> during 260ms uncached proxy decode window and locks span on <audio> if timeout occurs so WebAudio will not hijack mid-span', async () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const prevFetch = globalThis.fetch;
    const prevAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    class FallbackLockAudio {
      _currentTime = 1.0;
      duration = 20;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 0;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = FallbackLockAudio;

    let webAudioStartCount = 0;
    const mockCtx = {
      state: 'running' as AudioContextState,
      currentTime: 10.0,
      sampleRate: 48000,
      baseLatency: 0,
      outputLatency: 0,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: mockCtx.currentTime, performanceTime: 0 }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      decodeAudioData: vi.fn().mockResolvedValue({ duration: 20, length: 320000, numberOfChannels: 1 }),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect: vi.fn((n: unknown) => n),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          webAudioStartCount++;
        }),
        stop: vi.fn(),
      })),
    };
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    let resolveFetch!: (res: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((r) => {
          resolveFetch = r;
        })
    ) as unknown as typeof fetch;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_decode_lock',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fdecode_lock.wav',
          filePath: '/tmp/decode_lock.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_dl',
          speakerId: 't_decode_lock',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '前段', sourceStartMs: 0, sourceEndMs: 5000, durationSec: 5, origDurationSec: 5 },
            { id: 'w_del', type: 'word' as const, text: '删掉', sourceStartMs: 5000, sourceEndMs: 7000, durationSec: 2, origDurationSec: 2, deleted: true },
            { id: 'w2', type: 'word' as const, text: '后段', sourceStartMs: 7000, sourceEndMs: 15000, durationSec: 8, origDurationSec: 8 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      decodingAuxUrls: Set<string>;
      trackElements: Map<string, { audio: FallbackLockAudio }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.clear();
      engineAny.decodingAuxUrls.clear();

      // 点击播放在未缓存分片处：前 260ms 内不以可听音量抢播 <audio>（仅允许 volume===0 的手势预解锁）且锁定游标
      audioPreview.startFromUserGesture(state, timeline, 1.0);
      const holder = engineAny.trackElements.get('t_decode_lock')!;
      expect(holder.audio.volume).toBe(0);

      fakePerfMs = 1120;
      const rWaiting = audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.05);
      expect(rWaiting.nextPlayheadSec).toBe(1.0);
      expect(holder.audio.volume).toBe(0);

      // 超过 260ms 仍未解码完，回退到 <audio> 并确认出声（volume > 0）
      fakePerfMs = 1300;
      const rFallback = audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.05);
      expect(rFallback.nextPlayheadSec).toBe(1.0);
      expect(holder.audio.paused).toBe(false);
      expect(holder.audio.volume).toBeGreaterThan(0);

      // <audio> 开始推进（> 6ms）确认出声，锁定当前 spanIndex=0
      fakePerfMs = 1360;
      holder.audio._currentTime = 1.06;
      const rConfirmed = audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.05);
      expect(rConfirmed.nextPlayheadSec).toBeGreaterThan(1.0);

      // 此时即使 chunk=0 解码完成，也不应在 span 0 说话中途掐断 <audio> 切回 WebAudio
      resolveFetch({
        ok: true,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
      } as Response);
      await new Promise((r) => setTimeout(r, 0));

      fakePerfMs = 1420;
      holder.audio._currentTime = 1.12;
      audioPreview.advanceAndSyncPlayback(state, timeline, rConfirmed.nextPlayheadSec, 0.05);
      expect(webAudioStartCount).toBe(0);
      expect(holder.audio.paused).toBe(false);

      // 跨入下一 span（5.05s）后，平滑切回 WebAudio
      fakePerfMs = 1480;
      audioPreview.advanceAndSyncPlayback(state, timeline, 5.05, 0.05);
      expect(webAudioStartCount).toBe(1);
      expect(holder.audio.paused).toBe(true);
    } finally {
      performance.now = realPerfNow;
      engineAny.decodedAuxBuffers.clear();
      engineAny.decodingAuxUrls.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      globalThis.fetch = prevFetch;
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
      // @ts-expect-error restore
      globalThis.Audio = prevAudio;
    }
  });

  it('applies fallback latency compensation when resuming with rawNow > 0.8s and contextTime === 0, without startup drift replay', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 2000;
    performance.now = () => fakePerfMs;

    let webAudioStartCount = 0;
    const mockCtx = {
      state: 'running' as AudioContextState,
      currentTime: 25.0,
      sampleRate: 48000,
      baseLatency: 0.02,
      outputLatency: 0.08,
      destination: {},
      getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createBuffer: vi.fn(() => ({ duration: 20, length: 320000, numberOfChannels: 1 })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: vi.fn(() => mockCtx.destination),
        disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect: vi.fn((n: unknown) => n),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          webAudioStartCount++;
        }),
        stop: vi.fn(),
      })),
    };
    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_resume_lat',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fresume_lat.wav',
          filePath: '/tmp/resume_lat.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_rl',
          speakerId: 't_resume_lat',
          chapterTitle: '段1',
          tokens: [
            { id: 'w1', type: 'word' as const, text: '测试暂停再播延迟补偿', sourceStartMs: 0, sourceEndMs: 12000, durationSec: 12, origDurationSec: 12 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fresume_lat.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      // 在 currentTime=25.0 起播（startAt=25.012），由于延迟 100ms，前 100ms 尚未出声，游标必须锁在 2.00s
      audioPreview.startFromUserGesture(state, timeline, 2.0);
      expect(webAudioStartCount).toBe(1);

      fakePerfMs = 2050;
      mockCtx.currentTime = 25.05; // audibleNow = 25.05 - 0.10 = 24.95 < 25.012
      const rWarmup = audioPreview.advanceAndSyncPlayback(state, timeline, 2.0, 0.05);
      expect(rWarmup.nextPlayheadSec).toBe(2.0);
      expect(webAudioStartCount).toBe(1);

      // 300ms 后模拟较大步长帧推进，起播 600ms 保护期内绝不触发二次重播
      fakePerfMs = 2350;
      mockCtx.currentTime = 25.35;
      const rPlaying = audioPreview.advanceAndSyncPlayback(state, timeline, rWarmup.nextPlayheadSec, 0.30);
      expect(rPlaying.nextPlayheadSec).toBeCloseTo(2.0 + (25.25 - 25.012), 2);
      expect(webAudioStartCount).toBe(1);
    } finally {
      performance.now = realPerfNow;
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('hands off WebAudio hardware clock seamlessly across live playbackRate changes (1.0x -> 1.8x -> 1.0x) with 0ms outputLatency drift', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    const scheduledStarts: Array<{ when: number; offset: number; rateHint: number }> = [];
    let currentRateHint = 1.0;

    class MockGainNode {
      gain = {
        value: 1,
        setValueAtTime: () => {},
        linearRampToValueAtTime: () => {},
        setTargetAtTime: () => {},
        cancelScheduledValues: () => {},
      };
      connect() {
        return this;
      }
      disconnect() {}
    }

    class MockBufferSource {
      buffer: AudioBuffer | null = null;
      playbackRate = { value: 1, setTargetAtTime: () => {} };
      onended: (() => void) | null = null;
      connect() {
        return new MockGainNode();
      }
      disconnect() {}
      start(when = 0, offset = 0) {
        scheduledStarts.push({ when, offset, rateHint: currentRateHint });
      }
      stop() {}
    }

    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 16000,
      baseLatency: 0,
      outputLatency: 0.10,
      currentTime: 10.0,
      getOutputTimestamp() {
        return {
          contextTime: Math.max(0, this.currentTime - 0.10),
          performanceTime: 0,
        };
      },
      resume: () => Promise.resolve(),
      createBuffer(ch: number, len: number, sr: number) {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          duration: len / sr,
          getChannelData: (c: number) => channels[c] ?? channels[0],
          copyToChannel: (src: Float32Array, c: number) => {
            channels[c]?.set(src.subarray(0, len));
          },
        } as unknown as AudioBuffer;
      },
      createBufferSource: () => new MockBufferSource(),
      createGain: () => new MockGainNode(),
      addEventListener: () => {},
    };

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      playbackRate: 1.0,
      tracks: [
        {
          id: 't_rate',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Frate_test.wav',
          filePath: '/tmp/rate_test.wav',
          durationMs: 25000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_rate',
          speakerId: 't_rate',
          chapterTitle: '段1',
          tokens: [
            {
              id: 'w_rate',
              type: 'word' as const,
              text: '变速无缝衔接测试',
              sourceStartMs: 0,
              sourceEndMs: 20000,
              durationSec: 20,
              origDurationSec: 20,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, { startedCtxTime: number; startedInChunkSec: number; playbackRate: number }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Frate_test.wav&proxy=1&chunk=0',
        {
          duration: 25,
          length: 25 * 16000,
          sampleRate: 16000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(25 * 16000),
        } as unknown as AudioBuffer
      );

      // 1. 起播 1.0x（startAt = 10.012, startedInChunkSec = 2.0）
      currentRateHint = 1.0;
      audioPreview.startFromUserGesture(state, timeline, 2.0);
      expect(scheduledStarts).toHaveLength(1);

      // 推进到 11.10s，audibleNow = 11.00s，可听位置 = 2.0 + (11.00 - 10.012) = 2.988s
      fakePerfMs = 2100;
      mockCtx.currentTime = 11.10;
      const r1 = audioPreview.advanceAndSyncPlayback(state, timeline, 2.98, 0.016);
      expect(r1.nextPlayheadSec).toBeCloseTo(2.988, 3);
      expect(scheduledStarts).toHaveLength(1);

      // 2. 在 11.10s 实时切换到 1.8x（新节点将在 startAt = 11.112 启动）
      currentRateHint = 1.8;
      const fastState = { ...state, playbackRate: 1.8 };
      audioPreview.setLivePlaybackRate(1.8);
      fakePerfMs = 2116;
      mockCtx.currentTime = 11.10;
      const rSwitch = audioPreview.advanceAndSyncPlayback(fastState, timeline, r1.nextPlayheadSec, 0.016);
      expect(scheduledStarts).toHaveLength(2);
      const entryFast = engineAny.activeWebAudioMainTracks.get('t_rate')!;
      const expectedHandoff = 2.0 + (11.112 - 10.012) * 1.0; // 3.100s
      expect(entryFast.startedInChunkSec).toBeCloseTo(expectedHandoff, 3);
      expect(scheduledStarts[1].offset * entryFast.playbackRate).toBeCloseTo(expectedHandoff, 2);

      // 在 outputLatency 过渡窗内（ctx.currentTime=11.15 -> audibleNow=11.05 < 11.112）：仍按旧速 1.0x 对齐
      expect(rSwitch.nextPlayheadSec).toBeCloseTo(2.988, 3);
      fakePerfMs = 2150;
      mockCtx.currentTime = 11.15;
      const rInWindow = audioPreview.advanceAndSyncPlayback(fastState, timeline, rSwitch.nextPlayheadSec, 0.034);
      expect(rInWindow.nextPlayheadSec).toBeCloseTo(2.0 + (11.05 - 10.012) * 1.0, 3);

      // 跨过 startAt（ctx.currentTime=11.50 -> audibleNow=11.40 > 11.112）：按新速 1.8x 对齐，无重播
      fakePerfMs = 2500;
      mockCtx.currentTime = 11.50;
      const rFast = audioPreview.advanceAndSyncPlayback(fastState, timeline, rInWindow.nextPlayheadSec, 0.35);
      const expectedFastPos = expectedHandoff + (11.40 - 11.112) * entryFast.playbackRate;
      expect(rFast.nextPlayheadSec).toBeCloseTo(expectedFastPos, 3);
      expect(scheduledStarts).toHaveLength(2);

      // 3. 切回 1.0x（ctx.currentTime=12.00 -> startAt = 12.012），同样连续无重播
      currentRateHint = 1.0;
      audioPreview.setLivePlaybackRate(1.0);
      fakePerfMs = 3000;
      mockCtx.currentTime = 12.00;
      const rBack = audioPreview.advanceAndSyncPlayback(state, timeline, rFast.nextPlayheadSec, 0.50);
      expect(scheduledStarts).toHaveLength(3);
      const entryBack = engineAny.activeWebAudioMainTracks.get('t_rate')!;
      const expectedBackHandoff = expectedHandoff + (12.012 - 11.112) * entryFast.playbackRate;
      expect(entryBack.startedInChunkSec).toBeCloseTo(expectedBackHandoff, 3);
      expect(rBack.nextPlayheadSec).toBeCloseTo(expectedHandoff + (11.90 - 11.112) * entryFast.playbackRate, 3);
    } finally {
      performance.now = realPerfNow;
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('bidirectionally aligns playhead back to WebAudio audible clock even for small (0.35s) or large (>1.5s) lead drift', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class MockGainNode {
      gain = {
        value: 1,
        setValueAtTime: () => {},
        linearRampToValueAtTime: () => {},
        setTargetAtTime: () => {},
        cancelScheduledValues: () => {},
      };
      connect() {
        return this;
      }
      disconnect() {}
    }

    class MockBufferSource {
      buffer: AudioBuffer | null = null;
      playbackRate = { value: 1, setTargetAtTime: () => {} };
      onended: (() => void) | null = null;
      connect() {
        return new MockGainNode();
      }
      disconnect() {}
      start() {}
      stop() {}
    }

    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 16000,
      baseLatency: 0,
      outputLatency: 0.05,
      currentTime: 5.0,
      getOutputTimestamp() {
        return { contextTime: Math.max(0, this.currentTime - 0.05), performanceTime: 0 };
      },
      resume: () => Promise.resolve(),
      createBuffer(ch: number, len: number, sr: number) {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          duration: len / sr,
          getChannelData: (c: number) => channels[c] ?? channels[0],
          copyToChannel: (src: Float32Array, c: number) => {
            channels[c]?.set(src.subarray(0, len));
          },
        } as unknown as AudioBuffer;
      },
      createBufferSource: () => new MockBufferSource(),
      createGain: () => new MockGainNode(),
      addEventListener: () => {},
    };

    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return mockCtx;
    };

    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      playbackRate: 1.5,
      tracks: [
        {
          id: 't_bi_wa',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Fbi_wa.wav',
          filePath: '/tmp/bi_wa.wav',
          durationMs: 25000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_bi_wa',
          speakerId: 't_bi_wa',
          chapterTitle: '段1',
          tokens: [
            {
              id: 'w_bi_wa',
              type: 'word' as const,
              text: '双向自动对齐测试',
              sourceStartMs: 0,
              sourceEndMs: 20000,
              durationSec: 20,
              origDurationSec: 20,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      activeWebAudioMainTracks: Map<string, { playbackRate: number }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = mockCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Fbi_wa.wav&proxy=1&chunk=0',
        {
          duration: 25,
          length: 25 * 16000,
          sampleRate: 16000,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array(25 * 16000),
        } as unknown as AudioBuffer
      );

      audioPreview.startFromUserGesture(state, timeline, 2.0);
      const effRate = engineAny.activeWebAudioMainTracks.get('t_bi_wa')!.playbackRate;

      // audibleNow = 5.55 - 0.05 = 5.50; hwEditedSec = 2.0 + (5.50 - 5.012) * effRate
      fakePerfMs = 1550;
      mockCtx.currentTime = 5.55;
      const expectedHw1 = 2.0 + (5.50 - 5.012) * effRate;

      // 场景 A：游标人为超前真实声音 0.35s -> 必须自动回正到 expectedHw1
      const rSmallLead = audioPreview.advanceAndSyncPlayback(state, timeline, expectedHw1 + 0.35, 0.016);
      expect(rSmallLead.nextPlayheadSec).toBeCloseTo(expectedHw1, 2);

      // 场景 B：游标人为超前真实声音 2.20s（> 旧版 1.5s 放弃门槛）-> 仍必须自动回正到 expectedHw1
      const rLargeLead = audioPreview.advanceAndSyncPlayback(state, timeline, expectedHw1 + 2.20, 0.016);
      expect(rLargeLead.nextPlayheadSec).toBeCloseTo(expectedHw1, 2);
    } finally {
      performance.now = realPerfNow;
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
    }
  });

  it('bidirectionally aligns playhead to <audio> clock after playbackRate change without re-seeking primary track', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const seekLog: number[] = [];

    class BiHtmlAudio {
      _currentTime = 0;
      duration = 30;
      paused = false;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        seekLog.push(val);
        this._currentTime = val;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = BiHtmlAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      playbackRate: 2.0,
      tracks: [
        {
          id: 't_bi_html',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/bi_html.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_bi_html',
          speakerId: 't_bi_html',
          chapterTitle: '段1',
          tokens: [
            {
              id: 'w_bi_html',
              type: 'word' as const,
              text: 'HTML音频变速双向对齐',
              sourceStartMs: 0,
              sourceEndMs: 25000,
              durationSec: 25,
              origDurationSec: 25,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    try {
      audioPreview.stopAll();
      audioPreview.startFromUserGesture(state, timeline, 2.0);
      const holder = (
        audioPreview as unknown as { trackElements: Map<string, { audio: BiHtmlAudio }> }
      ).trackElements.get('t_bi_html')!;

      // 确认起播
      fakePerfMs = 1050;
      holder.audio._currentTime = 2.05;
      audioPreview.advanceAndSyncPlayback(state, timeline, 2.0, 0.016);

      // 触发实时变速到 2.0x，清空之前的 seek 记录
      fakePerfMs = 1200;
      audioPreview.setLivePlaybackRate(2.0);
      seekLog.length = 0;

      // 场景 A：游标超前 <audio>.currentTime 0.45s -> 游标自动回正到 3.00s 且主轨不被反向 seek
      holder.audio._currentTime = 3.0;
      fakePerfMs = 1300;
      const r1 = audioPreview.advanceAndSyncPlayback(state, timeline, 3.45, 0.016);
      expect(r1.nextPlayheadSec).toBeCloseTo(3.0, 2);
      expect(seekLog).toHaveLength(0);

      // 场景 B：游标超前 <audio>.currentTime 2.50s（> 旧版 1.8s*rate 门槛附近或大漂移）-> 仍自动回正到 3.10s
      holder.audio._currentTime = 3.1;
      fakePerfMs = 1400;
      const r2 = audioPreview.advanceAndSyncPlayback(state, timeline, 5.6, 0.016);
      expect(r2.nextPlayheadSec).toBeCloseTo(3.1, 2);
      expect(seekLog).toHaveLength(0);
    } finally {
      performance.now = realPerfNow;
      audioPreview.stopAll();
    }
  });

  it('calibrates playhead and active UI target on every start via calibratePlayheadForStart', () => {
    const base = createEmptyProjectState();
    const state = {
      ...base,
      tracks: [
        {
          id: 't_cal',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/cal.wav',
          durationMs: 20000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_cal',
          speakerId: 't_cal',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_cal_1', type: 'word' as const, text: '第一句', sourceStartMs: 0, sourceEndMs: 3000, durationSec: 3, origDurationSec: 3 },
            { id: 'w_cal_2', type: 'word' as const, text: '第二句', sourceStartMs: 3000, sourceEndMs: 6000, durationSec: 3, origDurationSec: 3 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    const nanCal = calibratePlayheadForStart(state, timeline, Number.NaN, 3.5);
    expect(nanCal.calibratedPlayheadSec).toBe(3.5);
    expect(nanCal.adjusted).toBe(true);
    expect(nanCal.uiTarget).toEqual({ activeBlockId: 'b_cal', activeTokenId: 'w_cal_2' });

    const pastEndCal = calibratePlayheadForStart(state, timeline, 99.0);
    expect(pastEndCal.calibratedPlayheadSec).toBe(timeline.totalEditedDurationSec);
    expect(pastEndCal.adjusted).toBe(true);
    expect(pastEndCal.reason).toBe('past_end');

    const mismatchCal = calibratePlayheadForStart(state, timeline, 1.2, 4.0);
    expect(mismatchCal.calibratedPlayheadSec).toBe(1.2);
    expect(mismatchCal.adjusted).toBe(true);
    expect(mismatchCal.reason).toBe('store_mismatch');
    expect(mismatchCal.uiTarget).toEqual({ activeBlockId: 'b_cal', activeTokenId: 'w_cal_1' });
  });

  it('prevents false startup confirmation when <audio> sits 10ms ahead of target and remains frozen, and self-recalibrates stale positions', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class AntiFalsePositiveAudio {
      _currentTime = 10.01;
      duration = 30;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
        this.ended = false;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = AntiFalsePositiveAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_afp',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/afp.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_afp',
          speakerId: 't_afp',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_afp', type: 'word' as const, text: '防误判测试', sourceStartMs: 0, sourceEndMs: 25000, durationSec: 25, origDurationSec: 25 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    try {
      audioPreview.stopAll();
      audioPreview.startFromUserGesture(state, timeline, 10.0);
      const holder = (
        audioPreview as unknown as { trackElements: Map<string, { audio: AntiFalsePositiveAudio }> }
      ).trackElements.get('t_afp')!;

      // Frozen at 10.01s (not advancing past post-seek baseline) -> MUST hold playhead at 10.0s
      fakePerfMs = 1100;
      const rFrozen = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(rFrozen.nextPlayheadSec).toBe(10.0);
      expect(rFrozen.holdingForAudio).toBe(true);

      // Stale seek jump to 22.0s while unconfirmed -> after 350ms, engine self-recalibrates back to 10.0s
      holder.audio._currentTime = 22.0;
      fakePerfMs = 1450;
      const rRecal = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(rRecal.nextPlayheadSec).toBe(10.0);
      expect(rRecal.holdingForAudio).toBe(true);
      expect(holder.audio._currentTime).toBeCloseTo(10.0, 2);

      // Once <audio> actually advances past 10.0s to 10.025s, playhead confirms and aligns
      holder.audio._currentTime = 10.025;
      fakePerfMs = 1480;
      const rConfirmed = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(rConfirmed.nextPlayheadSec).toBeCloseTo(10.025, 2);
      expect(rConfirmed.holdingForAudio).toBe(false);
    } finally {
      performance.now = realPerfNow;
      audioPreview.stopAll();
    }
  });

  it('holds playhead across awaitingWebAudioResume timeout and forceSeekPending until fallback <audio> confirms', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    const prevAudioCtx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    const prevAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    class ResumeTimeoutAudio {
      _currentTime = 0;
      duration = 30;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 0;
      src = '';
      playbackRate = 1;
      preservesPitch = true;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }

    const stuckCtx = {
      state: 'suspended' as AudioContextState,
      currentTime: 0,
      sampleRate: 48000,
      resume: () => new Promise<void>(() => {}),
      createBuffer: () => ({ duration: 1, length: 1, numberOfChannels: 1 }),
      createBufferSource: () => ({ buffer: null, connect: () => {}, start: () => {} }),
      addEventListener: () => {},
    };
    // @ts-expect-error test mock
    globalThis.Audio = ResumeTimeoutAudio;
    // @ts-expect-error test mock
    globalThis.AudioContext = function () {
      return stuckCtx;
    };

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: true,
      loudnessAligned: false,
      tracks: [
        {
          id: 't_rt',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          audioUrl: '/api/audio-stream?path=%2Ftmp%2Frt.wav',
          filePath: '/tmp/rt.wav',
          durationMs: 20000,
          rawLufs: -16,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.3, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_rt',
          speakerId: 't_rt',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_rt', type: 'word' as const, text: '超时回退不抢跑', sourceStartMs: 0, sourceEndMs: 12000, durationSec: 12, origDurationSec: 12 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const engineAny = audioPreview as unknown as {
      ctx: unknown;
      decodedAuxBuffers: Map<string, AudioBuffer>;
      trackElements: Map<string, { audio: ResumeTimeoutAudio }>;
    };

    try {
      audioPreview.stopAll();
      engineAny.ctx = stuckCtx;
      engineAny.decodedAuxBuffers.set(
        '/api/audio-stream?path=%2Ftmp%2Frt.wav&proxy=1&chunk=0',
        { duration: 20, length: 320000, numberOfChannels: 1 } as unknown as AudioBuffer
      );

      audioPreview.startFromUserGesture(state, timeline, 3.0);

      // At 320ms, awaitingWebAudioResume times out -> MUST hold playhead at 3.0 while falling back to <audio>
      fakePerfMs = 1320;
      const rTimeout = audioPreview.advanceAndSyncPlayback(state, timeline, 3.0, 0.05);
      expect(rTimeout.nextPlayheadSec).toBe(3.0);
      expect(rTimeout.holdingForAudio).toBe(true);

      // Still hold while fallback <audio> hasn't advanced past 3.0
      const holder = engineAny.trackElements.get('t_rt')!;
      holder.audio._currentTime = 3.0;
      fakePerfMs = 1350;
      const rStillHold = audioPreview.advanceAndSyncPlayback(state, timeline, 3.0, 0.03);
      expect(rStillHold.nextPlayheadSec).toBe(3.0);
      expect(rStillHold.holdingForAudio).toBe(true);

      // Once fallback <audio> advances to 3.03s, playhead confirms and locks to 3.03s
      holder.audio.paused = false;
      holder.audio._currentTime = 3.03;
      fakePerfMs = 1380;
      const rReady = audioPreview.advanceAndSyncPlayback(state, timeline, 3.0, 0.03);
      expect(rReady.nextPlayheadSec).toBeCloseTo(3.03, 2);
      expect(rReady.holdingForAudio).toBe(false);
    } finally {
      performance.now = realPerfNow;
      engineAny.decodedAuxBuffers.clear();
      engineAny.ctx = null;
      audioPreview.stopAll();
      // @ts-expect-error restore
      globalThis.AudioContext = prevAudioCtx;
      // @ts-expect-error restore
      globalThis.Audio = prevAudio;
    }
  });

  it('holds playhead and forces re-seek when playing <audio> drifts outside active span (misalignment guard)', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class MisalignAudio {
      _currentTime = 1.0;
      duration = 30;
      paused = false;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = MisalignAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_mis',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/mis.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_mis',
          speakerId: 't_mis',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_m1', type: 'word' as const, text: '前段', sourceStartMs: 0, sourceEndMs: 5000, durationSec: 5, origDurationSec: 5 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    const realPerfNow = performance.now.bind(performance);
    let fakePerfMs = 1000;
    performance.now = () => fakePerfMs;

    try {
      audioPreview.stopAll();
      audioPreview.startFromUserGesture(state, timeline, 1.0);
      const holder = (
        audioPreview as unknown as { trackElements: Map<string, { audio: MisalignAudio }> }
      ).trackElements.get('t_mis')!;

      // Confirm startup
      fakePerfMs = 1040;
      holder.audio._currentTime = 1.04;
      audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.016);

      // Hardware jumps out of span to 12.0s while playhead is at 1.04s -> must hold and force re-seek back to ~1.04s
      fakePerfMs = 1060;
      holder.audio._currentTime = 12.0;
      const res = audioPreview.advanceAndSyncPlayback(state, timeline, 1.04, 0.016);
      expect(res.nextPlayheadSec).toBe(1.04);
      expect(res.holdingForAudio).toBe(true);
      expect(holder.audio._currentTime).toBeCloseTo(1.04, 2);
    } finally {
      performance.now = realPerfNow;
      audioPreview.stopAll();
    }
  });

  it('holds playhead in Intro Voiceover prefix region while HTMLAudio is paused/buffering and aligns once playing', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;

    class VoLagAudio {
      _currentTime = 0;
      duration = 10;
      paused = true;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1;
      preservesPitch = true;

      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      play() {
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = VoLagAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      introVoiceover: {
        enabled: true,
        fileName: 'intro_vo.wav',
        filePath: '/path/intro_vo.wav',
        durationSec: 5.0,
      },
      tracks: [
        {
          id: 't_vo',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/vo_host.wav',
          durationMs: 10000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_vo',
          speakerId: 't_vo',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_vo', type: 'word' as const, text: '正文', sourceStartMs: 0, sourceEndMs: 5000, durationSec: 5, origDurationSec: 5 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    try {
      audioPreview.stopAll();
      audioPreview.preloadTracks(state);
      audioPreview.startFromUserGesture(state, timeline, 0.5);

      const voEl = (
        audioPreview as unknown as { introVoiceoverTimelineEl: { audio: VoLagAudio } | null }
      ).introVoiceoverTimelineEl!.audio;

      // While VO <audio> is paused, playhead holds at 0.5
      const rHold = audioPreview.advanceAndSyncPlayback(state, timeline, 0.5, 0.05);
      expect(rHold.nextPlayheadSec).toBe(0.5);
      expect(rHold.holdingForAudio).toBe(true);

      // Once VO <audio> starts and advances to 0.54s, playhead confirms and aligns
      voEl.paused = false;
      voEl._currentTime = 0.54;
      const rGo = audioPreview.advanceAndSyncPlayback(state, timeline, 0.5, 0.05);
      expect(rGo.nextPlayheadSec).toBeCloseTo(0.54, 2);
      expect(rGo.holdingForAudio).toBe(false);
    } finally {
      audioPreview.stopAll();
    }
  });

  it('resets playStartConfirmed and aligns <audio> baseline when falling back from WebAudio main tracks', () => {
    class FallbackTrackAudio {
      src = '';
      _currentTime = 0;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      playbackRate = 1;
      preservesPitch = true;
      volume = 1;
      paused = true;
      ended = false;
      seeking = false;
      readyState = 4;
      duration = 30;
      play() {
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = FallbackTrackAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_fb',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/fb_host.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_fb',
          speakerId: 't_fb',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_fb', type: 'word' as const, text: '回退对齐测试', sourceStartMs: 0, sourceEndMs: 12000, durationSec: 12, origDurationSec: 12 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    try {
      audioPreview.stopAll();
      audioPreview.preloadTracks(state);
      const priv = audioPreview as unknown as {
        playStartConfirmed: boolean;
        activeWebAudioMainTracks: Map<string, unknown>;
        trackStartBaselineSec: Map<string, number>;
        trackElements: Map<string, { audio: FallbackTrackAudio }>;
      };

      // Simulate active WebAudio playback that already confirmed start
      priv.playStartConfirmed = true;
      priv.activeWebAudioMainTracks.set('t_fb', {
        trackId: 't_fb',
        chunkIdx: 0,
        spanIndex: 0,
        startedCtxTime: 0,
        startInChunkSec: 0,
        playbackRate: 1,
        fadeOutLocked: false,
        stop: () => {},
      });

      // Fallback to <audio> via syncMultiTrackPlayback at 4.0s
      audioPreview.syncMultiTrackPlayback(state, timeline, 4.0, true);
      expect(priv.activeWebAudioMainTracks.size).toBe(0);
      expect(priv.playStartConfirmed).toBe(false);
      expect(priv.trackStartBaselineSec.get('t_fb')).toBeCloseTo(4.0, 2);

      // While <audio> is paused at 4.0s, playhead holds
      const rHold = audioPreview.advanceAndSyncPlayback(state, timeline, 4.0, 0.05);
      expect(rHold.holdingForAudio).toBe(true);
      expect(rHold.nextPlayheadSec).toBe(4.0);

      // Once <audio> starts playing and advances past baseline + 0.02s, playhead confirms
      const el = priv.trackElements.get('t_fb')!.audio;
      el.paused = false;
      el._currentTime = 4.05;
      const rGo = audioPreview.advanceAndSyncPlayback(state, timeline, 4.0, 0.05);
      expect(rGo.holdingForAudio).toBe(false);
      expect(rGo.nextPlayheadSec).toBeCloseTo(4.05, 2);
    } finally {
      audioPreview.stopAll();
    }
  });

  it('re-establishes <audio> start baseline on requestSeek + syncMultiTrackPlayback so stale currentTime cannot pull playhead back', () => {
    class SeekBaselineAudio {
      src = '';
      _currentTime = 1.0;
      get currentTime() {
        return this._currentTime;
      }
      set currentTime(val: number) {
        this._currentTime = val;
      }
      playbackRate = 1;
      preservesPitch = true;
      volume = 1;
      paused = false;
      ended = false;
      seeking = false;
      readyState = 4;
      duration = 30;
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = SeekBaselineAudio;

    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_sk',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/sk_host.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_sk',
          speakerId: 't_sk',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_sk', type: 'word' as const, text: '跳转基线测试', sourceStartMs: 0, sourceEndMs: 15000, durationSec: 15, origDurationSec: 15 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    try {
      audioPreview.stopAll();
      audioPreview.preloadTracks(state);
      const priv = audioPreview as unknown as {
        trackStartBaselineSec: Map<string, number>;
        trackElements: Map<string, { audio: SeekBaselineAudio }>;
        wasPlaying: boolean;
      };
      priv.wasPlaying = true;

      // Request seek to 8.0s while playing
      audioPreview.requestSeek();
      audioPreview.syncMultiTrackPlayback(state, timeline, 8.0, true);

      // Baseline must be aligned to 8.0s immediately
      expect(priv.trackStartBaselineSec.get('t_sk')).toBeCloseTo(8.0, 2);

      // Even if element lags at 8.0s before advancing, playhead holds at 8.0s instead of snapping back
      const el = priv.trackElements.get('t_sk')!.audio;
      el._currentTime = 8.0;
      const rHold = audioPreview.advanceAndSyncPlayback(state, timeline, 8.0, 0.05);
      expect(rHold.holdingForAudio).toBe(true);
      expect(rHold.nextPlayheadSec).toBe(8.0);

      // Once element advances to 8.05s, playhead confirms and follows
      el._currentTime = 8.05;
      const rGo = audioPreview.advanceAndSyncPlayback(state, timeline, 8.0, 0.05);
      expect(rGo.holdingForAudio).toBe(false);
      expect(rGo.nextPlayheadSec).toBeCloseTo(8.05, 2);
    } finally {
      audioPreview.stopAll();
    }
  });

  it('holds playhead and requests resync when active WebAudio entry spanIndex mismatches or hwEditedSec derails outside span', () => {
    const base = createEmptyProjectState();
    const state = {
      ...base,
      proxyEditingEnabled: false,
      tracks: [
        {
          id: 't_wa',
          name: 'Host',
          role: 'host' as const,
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          filePath: '/path/wa_host.wav',
          durationMs: 30000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 200,
          peaks: [0.2, 0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b_wa',
          speakerId: 't_wa',
          chapterTitle: '段1',
          tokens: [
            { id: 'w_wa', type: 'word' as const, text: '片段对齐测试', sourceStartMs: 0, sourceEndMs: 10000, durationSec: 10, origDurationSec: 10 },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);

    try {
      audioPreview.stopAll();
      const priv = audioPreview as unknown as {
        wasPlaying: boolean;
        playStartConfirmed: boolean;
        forceSeekPending: boolean;
        lastSpanIndex: number | null;
        activeWebAudioMainTracks: Map<string, Record<string, unknown>>;
        ctx: {
          state: string;
          currentTime: number;
          outputLatency: number;
          getOutputTimestamp: () => { contextTime: number; performanceTime: number };
        } | null;
      };

      priv.ctx = {
        state: 'running',
        currentTime: 2.0,
        outputLatency: 0,
        getOutputTimestamp: () => ({ contextTime: 2.0, performanceTime: 0 }),
      };
      priv.wasPlaying = true;
      priv.lastSpanIndex = 0;
      priv.playStartConfirmed = true;

      let observedForceSeekDuringSync = false;
      const syncSpy = vi
        .spyOn(audioPreview, 'syncMultiTrackPlayback')
        .mockImplementation(() => {
          observedForceSeekDuringSync = priv.forceSeekPending;
          return null;
        });

      // Case 1: entry.spanIndex (1) !== current span.spanIndex (0)
      priv.activeWebAudioMainTracks.set('t_wa', {
        trackId: 't_wa',
        chunkIdx: 0,
        spanIndex: 1,
        startedCtxTime: 1.0,
        startedInChunkSec: 0,
        playbackRate: 1,
        fadeOutLocked: false,
        stop: () => {},
      });
      const rMismatch = audioPreview.advanceAndSyncPlayback(state, timeline, 1.0, 0.05);
      expect(rMismatch.holdingForAudio).toBe(true);
      expect(rMismatch.nextPlayheadSec).toBe(1.0);
      expect(observedForceSeekDuringSync).toBe(true);

      // Case 2: entry matches spanIndex 0, but hwEditedSec (10.5s) is far past span.editedEndSec (10.0s) without fadeOutLocked
      observedForceSeekDuringSync = false;
      priv.forceSeekPending = false;
      priv.activeWebAudioMainTracks.set('t_wa', {
        trackId: 't_wa',
        chunkIdx: 0,
        spanIndex: 0,
        startedCtxTime: 1.0,
        startedInChunkSec: 9.5,
        playbackRate: 1,
        fadeOutLocked: false,
        stop: () => {},
      });
      const rDerail = audioPreview.advanceAndSyncPlayback(state, timeline, 9.8, 0.05);
      expect(rDerail.holdingForAudio).toBe(true);
      expect(rDerail.nextPlayheadSec).toBe(9.8);
      expect(observedForceSeekDuringSync).toBe(true);
      syncSpy.mockRestore();
    } finally {
      audioPreview.stopAll();
    }
  });

  it('eliminates small (<40ms) WebAudio playhead lead and holds when crossing into unscheduled next span', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    try {
      audioPreview.stopAll();
      const base = createEmptyProjectState();
      const state = {
        ...base,
        proxyEditingEnabled: true,
        playbackRate: 2.0,
        tracks: [
          {
            id: 't_lead',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Flead.wav',
            filePath: '/tmp/lead.wav',
            durationMs: 20000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_lead',
            speakerId: 't_lead',
            chapterTitle: '段1',
            tokens: [
              {
                id: 'w1',
                type: 'word' as const,
                text: '第一段',
                sourceStartMs: 0,
                sourceEndMs: 5000,
                durationSec: 5,
                origDurationSec: 5,
              },
              {
                id: 'w_del',
                type: 'word' as const,
                text: '删掉',
                deleted: true,
                sourceStartMs: 5000,
                sourceEndMs: 8000,
                durationSec: 3,
                origDurationSec: 3,
              },
              {
                id: 'w2',
                type: 'word' as const,
                text: '第二段',
                sourceStartMs: 8000,
                sourceEndMs: 15000,
                durationSec: 7,
                origDurationSec: 7,
              },
            ],
          },
        ],
      };
      const timeline = computeEditedTimeline(state);
      const priv = audioPreview as unknown as {
        ctx: {
          state: string;
          currentTime: number;
          baseLatency: number;
          outputLatency: number;
          getOutputTimestamp: () => { contextTime: number; performanceTime: number };
        };
        wasPlaying: boolean;
        playStartConfirmed: boolean;
        lastSpanIndex: number | null;
        forceSeekPending: boolean;
        audibleClockCtx: unknown;
        audibleClockLastSec: number;
        scheduledNextSpanIndex: number | null;
        scheduledNextSpanTracks: Map<string, unknown>;
        activeWebAudioMainTracks: Map<string, unknown>;
      };

      let reportedOutputCtxTime = 2.0;
      const mockCtx = {
        state: 'running',
        currentTime: 2.05,
        baseLatency: 0,
        outputLatency: 0,
        getOutputTimestamp: () => ({ contextTime: reportedOutputCtxTime, performanceTime: 0 }),
      };

      priv.ctx = mockCtx;
      priv.wasPlaying = true;
      priv.playStartConfirmed = true;
      priv.lastSpanIndex = 0;
      priv.forceSeekPending = false;
      priv.audibleClockCtx = mockCtx;
      priv.audibleClockLastSec = 0;
      priv.scheduledNextSpanIndex = null;
      priv.scheduledNextSpanTracks.clear();
      priv.activeWebAudioMainTracks.set('t_lead', {
        trackId: 't_lead',
        chunkIdx: 0,
        chunkUrl: '/api/audio-stream?path=%2Ftmp%2Flead.wav&proxy=1&chunk=0',
        spanIndex: 0,
        startedCtxTime: 1.0,
        startedInChunkSec: 0,
        playbackRate: 2.0,
        fadeOutLocked: false,
      });

      const syncSpy = vi.spyOn(audioPreview, 'syncMultiTrackPlayback').mockReturnValue(null);

      // Hardware audible clock is at (2.0 - 1.0) * 2.0 = 2.00s, while playhead is 2.05s (50ms lead < 40ms*2.0=80ms)
      const rAlign = audioPreview.advanceAndSyncPlayback(state, timeline, 2.05, 0.016);
      expect(rAlign.holdingForAudio).toBe(false);
      expect(rAlign.nextPlayheadSec).toBeCloseTo(2.0, 3);

      // Crossing into span 1 (5.05s) while lastSpanIndex is still 0 and no scheduledNextSpanTracks -> must hold playhead
      reportedOutputCtxTime = 3.51;
      mockCtx.currentTime = 3.55;
      const rCross = audioPreview.advanceAndSyncPlayback(state, timeline, 5.05, 0.016);
      expect(rCross.holdingForAudio).toBe(true);
      expect(rCross.nextPlayheadSec).toBe(5.05);

      syncSpy.mockRestore();
    } finally {
      audioPreview.stopAll();
    }
  });

  it('re-aligns small (<50ms) playhead lead on <audio> path and holds across unaligned splice', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    let fakeCurrentTime = 1.0;
    class LeadTestAudio {
      duration = 20;
      paused = false;
      readyState = 4;
      ended = false;
      seeking = false;
      volume = 1;
      src = '';
      playbackRate = 1.5;
      preservesPitch = true;
      get currentTime() {
        return fakeCurrentTime;
      }
      set currentTime(v: number) {
        fakeCurrentTime = v;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      load() {}
      addEventListener() {}
      removeEventListener() {}
      removeAttribute() {}
    }
    // @ts-expect-error test mock
    globalThis.Audio = LeadTestAudio;

    try {
      audioPreview.stopAll();
      const base = createEmptyProjectState();
      const state = {
        ...base,
        proxyEditingEnabled: false,
        playbackRate: 1.5,
        tracks: [
          {
            id: 't_html_lead',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            filePath: '/tmp/html_lead.wav',
            durationMs: 20000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_html_lead',
            speakerId: 't_html_lead',
            chapterTitle: '段1',
            tokens: [
              {
                id: 'hw1',
                type: 'word' as const,
                text: '第一段',
                sourceStartMs: 0,
                sourceEndMs: 5000,
                durationSec: 5,
                origDurationSec: 5,
              },
              {
                id: 'hw_del',
                type: 'word' as const,
                text: '删掉',
                deleted: true,
                sourceStartMs: 5000,
                sourceEndMs: 8000,
                durationSec: 3,
                origDurationSec: 3,
              },
              {
                id: 'hw2',
                type: 'word' as const,
                text: '第二段',
                sourceStartMs: 8000,
                sourceEndMs: 15000,
                durationSec: 7,
                origDurationSec: 7,
              },
            ],
          },
        ],
      };
      const timeline = computeEditedTimeline(state);
      const priv = audioPreview as unknown as {
        wasPlaying: boolean;
        playStartConfirmed: boolean;
        lastSpanIndex: number | null;
        forceSeekPending: boolean;
        trackElements: Map<string, { audio: LeadTestAudio; failedFatal?: boolean }>;
      };

      const fakeAudio = new LeadTestAudio();
      fakeCurrentTime = 1.0;
      priv.wasPlaying = true;
      priv.playStartConfirmed = true;
      priv.lastSpanIndex = 0;
      priv.forceSeekPending = false;
      priv.trackElements.set('t_html_lead', { audio: fakeAudio, failedFatal: false });

      const syncSpy = vi.spyOn(audioPreview, 'syncMultiTrackPlayback').mockReturnValue(null);

      // Playhead is at 1.045s (45ms ahead of audio 1.00s, < 50ms*1.5=75ms): must pull back to 1.00s instead of holding lead
      const rAlign = audioPreview.advanceAndSyncPlayback(state, timeline, 1.045, 0.016);
      expect(rAlign.holdingForAudio).toBe(false);
      expect(rAlign.nextPlayheadSec).toBeCloseTo(1.0, 3);

      // Crossing into span 1 (5.05s) while lastSpanIndex is still 0 -> must hold playhead
      const rCross = audioPreview.advanceAndSyncPlayback(state, timeline, 5.05, 0.016);
      expect(rCross.holdingForAudio).toBe(true);
      expect(rCross.nextPlayheadSec).toBe(5.05);

      syncSpy.mockRestore();
    } finally {
      audioPreview.stopAll();
    }
  });

  it('compensates future getOutputTimestamp().performanceTime (WebKit CoreAudio Bluetooth/DAC latency) at 1.0x and 2.0x without double counting', () => {
    // @ts-expect-error test mock
    globalThis.window = globalThis;
    try {
      audioPreview.stopAll();
      const base = createEmptyProjectState();
      const makeState = (rate: number) => ({
        ...base,
        proxyEditingEnabled: true,
        playbackRate: rate,
        tracks: [
          {
            id: 't_perf',
            name: 'Host',
            role: 'host' as const,
            roleLabel: '主持人 Host',
            color: '#3b82f6',
            audioUrl: '/api/audio-stream?path=%2Ftmp%2Fperf_lat.wav',
            filePath: '/tmp/perf_lat.wav',
            durationMs: 20000,
            rawLufs: -16,
            autoGainDb: 0,
            syncOffsetMs: 0,
            roomToneStartMs: 0,
            roomToneEndMs: 200,
            peaks: [0.3, 0.3],
            solo: false,
            muted: false,
          },
        ],
        blocks: [
          {
            blockId: 'b_perf',
            speakerId: 't_perf',
            chapterTitle: '段1',
            tokens: [
              {
                id: 'wp1',
                type: 'word' as const,
                text: '蓝牙延迟校准',
                sourceStartMs: 0,
                sourceEndMs: 12000,
                durationSec: 12,
                origDurationSec: 12,
              },
            ],
          },
        ],
      });

      const state1x = makeState(1.0);
      const state2x = makeState(2.0);
      const timeline1x = computeEditedTimeline(state1x);
      const timeline2x = computeEditedTimeline(state2x);

      const priv = audioPreview as unknown as {
        ctx: {
          state: string;
          currentTime: number;
          baseLatency: number;
          outputLatency: number;
          getOutputTimestamp: () => { contextTime: number; performanceTime: number };
        };
        wasPlaying: boolean;
        playStartConfirmed: boolean;
        lastSpanIndex: number | null;
        forceSeekPending: boolean;
        audibleClockCtx: unknown;
        audibleClockLastSec: number;
        nativeOutputLatencySec: number;
        activeWebAudioMainTracks: Map<string, unknown>;
      };

      const perfNowSpy = vi.spyOn(performance, 'now').mockReturnValue(10_000);
      const syncSpy = vi.spyOn(audioPreview, 'syncMultiTrackPlayback').mockReturnValue(null);

      let ctxTime = 1.05;
      let tsPerfTime = 10_180; // 180ms in the future (WebKit CoreAudio mHostTime)
      const mockCtx = {
        state: 'running',
        get currentTime() {
          return ctxTime;
        },
        baseLatency: 0.005,
        outputLatency: 0,
        getOutputTimestamp: () => ({ contextTime: ctxTime, performanceTime: tsPerfTime }),
      };

      priv.ctx = mockCtx;
      priv.wasPlaying = true;
      priv.playStartConfirmed = false;
      priv.lastSpanIndex = 0;
      priv.forceSeekPending = false;
      priv.audibleClockCtx = mockCtx;
      priv.audibleClockLastSec = 0;
      priv.nativeOutputLatencySec = 0;
      priv.activeWebAudioMainTracks.set('t_perf', {
        trackId: 't_perf',
        chunkIdx: 0,
        chunkUrl: '/api/audio-stream?path=%2Ftmp%2Fperf_lat.wav&proxy=1&chunk=0',
        spanIndex: 0,
        startedCtxTime: 1.0,
        startedInChunkSec: 0,
        playbackRate: 1.0,
        fadeOutLocked: false,
      });

      // Audio frame 1.05 was rendered, but won't hit speakers for 180ms -> audible = 1.05 - 0.18 = 0.87 <= startedCtxTime (1.0): must hold!
      const rHold = audioPreview.advanceAndSyncPlayback(state1x, timeline1x, 0, 0.016);
      expect(rHold.holdingForAudio).toBe(true);
      expect(rHold.nextPlayheadSec).toBe(0);

      // Once ctxTime reaches 1.40 -> audible = 1.40 - 0.18 = 1.22 -> 0.22s at 1.0x
      ctxTime = 1.40;
      const r1x = audioPreview.advanceAndSyncPlayback(state1x, timeline1x, 0, 0.016);
      expect(r1x.holdingForAudio).toBe(false);
      expect(r1x.nextPlayheadSec).toBeCloseTo(0.22, 3);

      // At 2.0x with ctxTime = 1.60 -> audible = 1.60 - 0.18 = 1.42 -> (1.42 - 1.0) * 2.0 = 0.84s
      priv.audibleClockLastSec = 0;
      priv.activeWebAudioMainTracks.set('t_perf', {
        trackId: 't_perf',
        chunkIdx: 0,
        chunkUrl: '/api/audio-stream?path=%2Ftmp%2Fperf_lat.wav&proxy=1&chunk=0',
        spanIndex: 0,
        startedCtxTime: 1.0,
        startedInChunkSec: 0,
        playbackRate: 2.0,
        fadeOutLocked: false,
      });
      ctxTime = 1.60;
      const r2x = audioPreview.advanceAndSyncPlayback(state2x, timeline2x, 0.5, 0.016);
      expect(r2x.holdingForAudio).toBe(false);
      expect(r2x.nextPlayheadSec).toBeCloseTo(0.84, 3);

      // Scenario B: nativeOutputLatencySec (0.20) + WebKit already reporting 210ms via performanceTime -> take min (210ms), NOT 410ms
      priv.audibleClockLastSec = 0;
      priv.nativeOutputLatencySec = 0.20;
      tsPerfTime = 10_210; // 210ms future
      ctxTime = 1.60; // 1.60 - 0.21 = 1.39 (vs native 1.60 - 0.20 = 1.40) -> min is 1.39 -> (1.39 - 1.0)*2.0 = 0.78s
      const rNoDouble = audioPreview.advanceAndSyncPlayback(state2x, timeline2x, 0.5, 0.016);
      expect(rNoDouble.holdingForAudio).toBe(false);
      expect(rNoDouble.nextPlayheadSec).toBeCloseTo(0.78, 3);

      // Scenario A: WebKit under-reports latency (outputLatency=0, perfTime lag only 5ms), nativeOutputLatencySec=0.20 (+ baseLatency 0.005 = 0.205s)
      priv.audibleClockLastSec = 0;
      priv.nativeOutputLatencySec = 0.20;
      tsPerfTime = 10_005;
      ctxTime = 1.60; // rawNow - (0.005 + 0.20) = 1.395 -> (1.395 - 1.0) * 2.0 = 0.79s
      const rNativeFallback = audioPreview.advanceAndSyncPlayback(state2x, timeline2x, 0.95, 0.016);
      expect(rNativeFallback.holdingForAudio).toBe(false);
      expect(rNativeFallback.nextPlayheadSec).toBeCloseTo(0.79, 3);

      syncSpy.mockRestore();
      perfNowSpy.mockRestore();
    } finally {
      audioPreview.stopAll();
    }
  });
});
