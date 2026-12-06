import { describe, expect, it, vi } from 'vitest';
import { audioPreview } from '../engine/audioPreviewEngine';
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
    expect(snapped.nextPlayheadSec).toBe(0.65);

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

      // Timeout guard: if audio never advances past 1500ms, playhead releases so UI never deadlocks
      audioPreview.stopAll();
      fakePerfMs = 5000;
      audioPreview.startFromUserGesture(state, timeline, 10.0);
      fakePerfMs = 6600;
      const timedOut = audioPreview.advanceAndSyncPlayback(state, timeline, 10.0, 0.016);
      expect(timedOut.nextPlayheadSec).toBeGreaterThan(10.0);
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
      // 旧节点应在精确切点 cutCtxTime = firstStartedAt + 0.10 安排 stop（含 2ms 淡出尾裕量）
      const expectedCutCtx = firstStartedAt + 0.10;
      expect(createdSources[0].stopAt).toBeCloseTo(expectedCutCtx + 0.002, 3);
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
});
