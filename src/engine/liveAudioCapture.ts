import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { LiveAudioFormat } from '../types/liveSession';
import { isTauriRuntime } from './tauriBridge';

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
  channelCount?: number;
  sampleRate?: number;
  isNative?: boolean;
}

export interface AudioDeviceCapability {
  channelCount: number;
  sampleRate: number;
}

export interface MultitrackAudioFrame {
  channels: Array<{
    channelIndex: number;
    pcm: Int16Array;
    rms: number;
  }>;
  levels: number[];
}

export interface NativeTrackRecordingSpec {
  channelIndex: number;
  filePath: string;
}

export interface NativeTrackFileInfo {
  channelIndex: number;
  filePath: string;
  sampleRate: number;
  bitDepth: number;
  channels: number;
  format?: string;
  bitrateKbps?: number;
}

export interface LiveAudioCaptureHandle {
  stop: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  channelCount?: number;
  trackFiles?: NativeTrackFileInfo[];
}

export interface Downsampler {
  push: (input: Float32Array) => Int16Array;
  reset: () => void;
}

/**
 * Pure box-averaging fractional downsampler (e.g. 48kHz / 44.1kHz -> 16kHz Int16).
 */
export function createDownsampler(inRate: number, outRate = 16000): Downsampler {
  const safeIn = Math.max(8000, inRate);
  const ratio = safeIn / outRate;
  let pos = 0;
  let carry = new Float32Array(0);

  return {
    push(input: Float32Array): Int16Array {
      if (input.length === 0) return new Int16Array(0);
      const buf = new Float32Array(carry.length + input.length);
      buf.set(carry, 0);
      buf.set(input, carry.length);

      const maxOut = Math.floor((buf.length - pos) / ratio);
      if (maxOut <= 0) {
        carry = buf;
        return new Int16Array(0);
      }

      const out = new Int16Array(maxOut);
      let cursor = pos;
      for (let i = 0; i < maxOut; i++) {
        const nextCursor = cursor + ratio;
        const startIdx = Math.floor(cursor);
        const endIdx = Math.min(buf.length, Math.max(startIdx + 1, Math.floor(nextCursor)));
        let sum = 0;
        for (let k = startIdx; k < endIdx; k++) {
          sum += buf[k];
        }
        const sample = sum / (endIdx - startIdx);
        const clamped = Math.max(-1, Math.min(1, sample));
        out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        cursor = nextCursor;
      }

      const consumed = Math.floor(cursor);
      pos = cursor - consumed;
      carry = buf.slice(consumed);
      return out;
    },
    reset() {
      pos = 0;
      carry = new Float32Array(0);
    },
  };
}

export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

interface NativeAudioDeviceDto {
  name: string;
  channelCount: number;
  sampleRate: number;
  isDefault: boolean;
}

interface NativeCaptureInfo {
  deviceName: string;
  channelCount: number;
  sampleRate: number;
  trackFiles?: NativeTrackFileInfo[];
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceOption[]> {
  if (isTauriRuntime()) {
    try {
      const nativeList = await invoke<NativeAudioDeviceDto[]>('native_audio_list_devices');
      if (Array.isArray(nativeList) && nativeList.length > 0) {
        return nativeList.map((d) => ({
          deviceId: d.name,
          label: d.name,
          channelCount: d.channelCount,
          sampleRate: d.sampleRate,
          isNative: true,
        }));
      }
    } catch {
      // fallback to WebView enumerateDevices
    }
  }
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `麦克风 ${idx + 1}`,
    }));
}

async function resolveWebViewDeviceId(deviceId?: string): Promise<string | undefined> {
  const target = deviceId?.trim();
  if (!target || !navigator.mediaDevices?.enumerateDevices) return undefined;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
    const exactId = inputs.find((d) => d.deviceId === target);
    if (exactId) return exactId.deviceId;

    const lower = target.toLowerCase();
    const exactLabel = inputs.find((d) => d.label.trim().toLowerCase() === lower);
    if (exactLabel) return exactLabel.deviceId;

    const fuzzyLabel = inputs.find((d) => {
      const lbl = d.label.trim().toLowerCase();
      return lbl.length > 0 && (lbl.includes(lower) || lower.includes(lbl));
    });
    return fuzzyLabel?.deviceId;
  } catch {
    return undefined;
  }
}

function isConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as { name?: unknown }).name ?? '');
  const message = String((err as { message?: unknown }).message ?? '').toLowerCase();
  return (
    name === 'OverconstrainedError' ||
    name === 'ConstraintNotSatisfiedError' ||
    message.includes('invalid constraint') ||
    message.includes('overconstrained')
  );
}

async function getUserMediaWithFallback(
  baseConstraints: MediaTrackConstraints,
  requestedDeviceId?: string
): Promise<MediaStream> {
  const resolvedId = await resolveWebViewDeviceId(requestedDeviceId);
  const primary: MediaTrackConstraints = { ...baseConstraints };
  if (resolvedId) {
    primary.deviceId = { exact: resolvedId };
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: primary });
  } catch (err) {
    if (!isConstraintError(err)) throw err;
    // Retry without strict channelCount / processing constraints (e.g. WKWebView Invalid constraint)
    if (resolvedId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { ideal: resolvedId } },
        });
      } catch (err2) {
        if (!isConstraintError(err2)) throw err2;
      }
    }
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

/**
 * 轻量探测指定音频输入设备的真实硬件声道数与采样率。
 */
export async function probeAudioInputDevice(deviceId?: string): Promise<AudioDeviceCapability> {
  if (isTauriRuntime()) {
    try {
      const nativeList = await invoke<NativeAudioDeviceDto[]>('native_audio_list_devices');
      if (Array.isArray(nativeList) && nativeList.length > 0) {
        const matched =
          (deviceId && nativeList.find((d) => d.name === deviceId)) ||
          nativeList.find((d) => d.isDefault) ||
          nativeList[0];
        if (matched) {
          return {
            channelCount: Math.max(1, matched.channelCount),
            sampleRate: matched.sampleRate || 48000,
          };
        }
      }
    } catch {
      // fallback to WebView getUserMedia
    }
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return { channelCount: 1, sampleRate: 48000 };
  }
  const constraints: MediaTrackConstraints = {
    channelCount: { ideal: 16 },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  const stream = await getUserMediaWithFallback(constraints, deviceId);
  let ctx: AudioContext | null = null;
  try {
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const settingsCh = Number(settings.channelCount || 0);
    const sourceCh = Number(source.channelCount || 0);
    const channelCount = Math.max(1, settingsCh > 0 ? settingsCh : sourceCh);
    const sampleRate = Number(settings.sampleRate || ctx.sampleRate || 48000);
    try {
      source.disconnect();
    } catch {
      // ignore
    }
    return { channelCount, sampleRate };
  } finally {
    for (const t of stream.getTracks()) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }
    if (ctx) {
      await ctx.close().catch(() => {});
    }
  }
}

const WORKLET_CODE = `
class VoxTrimCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const outRate = (options.processorOptions && options.processorOptions.outRate) || 16000;
    this.ratio = sampleRate / outRate;
    this.pos = 0;
    this.carry = [];
    this.outBuf = new Int16Array(1600);
    this.outLen = 0;
    this.rmsSum = 0;
    this.rmsCnt = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || ch.length === 0) return true;
    const buf = this.carry.length ? new Float32Array(this.carry.length + ch.length) : ch;
    if (this.carry.length) {
      buf.set(this.carry, 0);
      buf.set(ch, this.carry.length);
    }
    let cursor = this.pos;
    while (cursor + this.ratio <= buf.length) {
      const next = cursor + this.ratio;
      const s0 = Math.floor(cursor);
      const s1 = Math.min(buf.length, Math.max(s0 + 1, Math.floor(next)));
      let sum = 0;
      for (let k = s0; k < s1; k++) sum += buf[k];
      const v = Math.max(-1, Math.min(1, sum / (s1 - s0)));
      this.rmsSum += v * v;
      this.rmsCnt += 1;
      this.outBuf[this.outLen++] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
      if (this.outLen >= 1600) {
        const copy = new Int16Array(this.outBuf);
        const rms = Math.sqrt(this.rmsSum / Math.max(1, this.rmsCnt));
        this.port.postMessage({ pcm: copy.buffer, rms }, [copy.buffer]);
        this.outLen = 0;
        this.rmsSum = 0;
        this.rmsCnt = 0;
      }
      cursor = next;
    }
    const consumed = Math.floor(cursor);
    this.pos = cursor - consumed;
    this.carry = Array.from(buf.subarray(consumed));
    return true;
  }
}
registerProcessor('voxtrim-capture-processor', VoxTrimCaptureProcessor);
`;

const MULTITRACK_WORKLET_CODE = `
class VoxTrimMultitrackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    const outRate = opts.outRate || 16000;
    this.channelCount = Math.max(1, opts.channelCount || 2);
    this.activeChannels = Array.isArray(opts.activeChannels) && opts.activeChannels.length > 0
      ? opts.activeChannels.filter((c) => c >= 0 && c < this.channelCount)
      : Array.from({ length: this.channelCount }, (_, i) => i);
    if (this.activeChannels.length === 0) this.activeChannels = [0];
    this.ratio = sampleRate / outRate;
    this.pos = 0;
    this.carries = Array.from({ length: this.channelCount }, () => []);
    this.outBufs = Array.from({ length: this.channelCount }, () => new Int16Array(1600));
    this.rmsSums = new Float64Array(this.channelCount);
    this.outLen = 0;
    this.rmsCnt = 0;
  }
  process(inputs) {
    const bus = inputs[0];
    if (!bus || bus.length === 0) return true;
    const frameLen = bus[0] ? bus[0].length : 0;
    if (frameLen === 0) return true;

    const bufs = new Array(this.channelCount);
    for (let c = 0; c < this.channelCount; c++) {
      const ch = bus[c];
      const carry = this.carries[c];
      if (ch && ch.length === frameLen) {
        if (carry.length) {
          const b = new Float32Array(carry.length + frameLen);
          b.set(carry, 0);
          b.set(ch, carry.length);
          bufs[c] = b;
        } else {
          bufs[c] = ch;
        }
      } else {
        bufs[c] = new Float32Array(carry.length + frameLen);
        if (carry.length) bufs[c].set(carry, 0);
      }
    }

    const totalLen = bufs[0].length;
    let cursor = this.pos;
    while (cursor + this.ratio <= totalLen) {
      const next = cursor + this.ratio;
      const s0 = Math.floor(cursor);
      const s1 = Math.min(totalLen, Math.max(s0 + 1, Math.floor(next)));
      const span = s1 - s0;
      for (let c = 0; c < this.channelCount; c++) {
        const b = bufs[c];
        let sum = 0;
        for (let k = s0; k < s1; k++) sum += b[k];
        const v = Math.max(-1, Math.min(1, sum / span));
        this.rmsSums[c] += v * v;
        this.outBufs[c][this.outLen] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
      }
      this.outLen += 1;
      this.rmsCnt += 1;

      if (this.outLen >= 1600) {
        const levels = new Array(this.channelCount);
        for (let c = 0; c < this.channelCount; c++) {
          levels[c] = Math.sqrt(this.rmsSums[c] / Math.max(1, this.rmsCnt));
          this.rmsSums[c] = 0;
        }
        const channelsPayload = [];
        const transferables = [];
        for (const c of this.activeChannels) {
          const copy = new Int16Array(this.outBufs[c]);
          channelsPayload.push({
            channelIndex: c,
            pcm: copy.buffer,
            rms: levels[c],
          });
          transferables.push(copy.buffer);
        }
        this.port.postMessage({ channels: channelsPayload, levels }, transferables);
        this.outLen = 0;
        this.rmsCnt = 0;
      }
      cursor = next;
    }

    const consumed = Math.floor(cursor);
    this.pos = cursor - consumed;
    for (let c = 0; c < this.channelCount; c++) {
      this.carries[c] = Array.from(bufs[c].subarray(consumed));
    }
    return true;
  }
}
registerProcessor('voxtrim-multitrack-processor', VoxTrimMultitrackProcessor);
`;

export async function startLiveAudioCapture(opts: {
  deviceId?: string;
  multiDeviceIds?: string[];
  captureMode?: 'mono' | 'multitrack';
  preferNative?: boolean;
  activeChannels?: number[];
  sessionId?: string;
  audioFormat?: LiveAudioFormat;
  trackRecordings?: NativeTrackRecordingSpec[];
  onChunk?: (pcm: Int16Array) => void;
  onMultitrackFrame?: (frame: MultitrackAudioFrame) => void;
  onLevel: (rms: number) => void;
  onChannelLevels?: (levels: number[]) => void;
  onDeviceInfo?: (info: AudioDeviceCapability) => void;
  onTrackFiles?: (files: NativeTrackFileInfo[]) => void;
  onRecordedMs?: (ms: number) => void;
}): Promise<LiveAudioCaptureHandle> {
  const isMultitrack = opts.captureMode === 'multitrack';
  const multiIds = (opts.multiDeviceIds ?? []).map((s) => s.trim()).filter(Boolean);
  const isMultiDevice = isMultitrack && multiIds.length >= 2;

  if (isTauriRuntime() && (isMultitrack || opts.preferNative)) {
    let stopped = false;
    const unlisten: UnlistenFn = await listen<{ levels: number[]; recordedMs?: number }>(
      'native-audio-levels',
      (ev) => {
        if (stopped) return;
        const levels = ev.payload?.levels ?? [];
        let maxRms = 0;
        for (const l of levels) {
          if (l > maxRms) maxRms = l;
        }
        opts.onLevel(maxRms);
        opts.onChannelLevels?.(levels);
        if (typeof ev.payload?.recordedMs === 'number') {
          opts.onRecordedMs?.(ev.payload.recordedMs);
        }
      }
    );

    try {
      const info = isMultiDevice
        ? await invoke<NativeCaptureInfo>('native_audio_start_multi_device_capture', {
            deviceNames: multiIds,
            sessionId: opts.sessionId ?? null,
            trackRecordings: opts.trackRecordings ?? null,
            audioFormat: opts.audioFormat ?? 'wav',
          })
        : await invoke<NativeCaptureInfo>('native_audio_start_capture', {
            deviceName: opts.deviceId ?? '',
            activeChannels: opts.activeChannels ?? [],
            sessionId: opts.sessionId ?? null,
            trackRecordings: opts.trackRecordings ?? null,
            audioFormat: opts.audioFormat ?? 'wav',
          });
      opts.onDeviceInfo?.({
        channelCount: info.channelCount,
        sampleRate: info.sampleRate,
      });
      if (info.trackFiles && info.trackFiles.length > 0) {
        opts.onTrackFiles?.(info.trackFiles);
      }
      return {
        channelCount: info.channelCount,
        trackFiles: info.trackFiles,
        pause() {
          void invoke('native_audio_pause_capture').catch(() => {});
        },
        resume() {
          void invoke('native_audio_resume_capture').catch(() => {});
        },
        async stop() {
          if (stopped) return;
          stopped = true;
          unlisten();
          await Promise.race([
            invoke('native_audio_stop_capture').catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, 20_000)),
          ]);
        },
      };
    } catch (err) {
      unlisten();
      throw err;
    }
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风采集 (getUserMedia)');
  }

  let stream: MediaStream;
  let extraStreams: MediaStream[] = [];
  const ctx = new AudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  let source: AudioNode;
  let actualChannelCount = 1;
  let sampleRate = ctx.sampleRate || 48000;

  if (isMultiDevice) {
    const streams = await Promise.all(
      multiIds.map((id) =>
        getUserMediaWithFallback(
          {
            channelCount: { ideal: 1 },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          id
        )
      )
    );
    stream = streams[0];
    extraStreams = streams.slice(1);
    const merger = ctx.createChannelMerger(streams.length);
    streams.forEach((s, idx) => {
      const srcNode = ctx.createMediaStreamSource(s);
      srcNode.connect(merger, 0, idx);
    });
    source = merger;
    actualChannelCount = streams.length;
  } else {
    const audioConstraints: MediaTrackConstraints = isMultitrack
      ? {
          channelCount: { ideal: 16 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      : {
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
        };

    stream = await getUserMediaWithFallback(audioConstraints, opts.deviceId);
    const mediaSource = ctx.createMediaStreamSource(stream);
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    const settingsCh = Number(settings.channelCount || 0);
    const sourceCh = Number(mediaSource.channelCount || 0);
    actualChannelCount = Math.max(1, settingsCh > 0 ? settingsCh : sourceCh);
    sampleRate = Number(settings.sampleRate || ctx.sampleRate || 48000);
    source = mediaSource;
  }
  opts.onDeviceInfo?.({
    channelCount: actualChannelCount,
    sampleRate,
  });

  let paused = false;
  let stopped = false;
  let cleanupNode: () => void = () => {};
  let workletAttached = false;

  if (ctx.audioWorklet && isMultitrack) {
    const blob = new Blob([MULTITRACK_WORKLET_CODE], { type: 'application/javascript' });
    const workletUrl = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'voxtrim-multitrack-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: actualChannelCount,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
        processorOptions: {
          outRate: 16000,
          channelCount: actualChannelCount,
          activeChannels: opts.activeChannels,
        },
      });
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      node.port.onmessage = (
        ev: MessageEvent<{
          channels: Array<{ channelIndex: number; pcm: ArrayBuffer; rms: number }>;
          levels: number[];
        }>
      ) => {
        if (paused || stopped) return;
        const levels = ev.data.levels || [];
        let maxRms = 0;
        for (const l of levels) {
          if (l > maxRms) maxRms = l;
        }
        opts.onLevel(maxRms);
        opts.onChannelLevels?.(levels);
        const channels = ev.data.channels.map((c) => ({
          channelIndex: c.channelIndex,
          pcm: new Int16Array(c.pcm),
          rms: c.rms,
        }));
        opts.onMultitrackFrame?.({ channels, levels });
        if (opts.onChunk && channels.length > 0) {
          // 兼容单轨回调：混音或首轨
          const len = channels[0].pcm.length;
          const mixed = new Int16Array(len);
          for (let i = 0; i < len; i++) {
            let sum = 0;
            for (let k = 0; k < channels.length; k++) {
              sum += channels[k].pcm[i];
            }
            mixed[i] = Math.max(-32768, Math.min(32767, sum));
          }
          opts.onChunk(mixed);
        }
      };
      source.connect(node);
      node.connect(silentGain);
      silentGain.connect(ctx.destination);
      workletAttached = true;
      cleanupNode = () => {
        node.port.onmessage = null;
        try {
          source.disconnect();
          node.disconnect();
          silentGain.disconnect();
        } catch {
          // ignore
        }
      };
    } catch {
      workletAttached = false;
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
  } else if (ctx.audioWorklet) {
    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
    const workletUrl = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'voxtrim-capture-processor', {
        processorOptions: { outRate: 16000 },
      });
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      node.port.onmessage = (ev: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        if (paused || stopped) return;
        const pcm = new Int16Array(ev.data.pcm);
        opts.onLevel(ev.data.rms);
        opts.onChannelLevels?.([ev.data.rms]);
        opts.onChunk?.(pcm);
      };
      source.connect(node);
      node.connect(silentGain);
      silentGain.connect(ctx.destination);
      workletAttached = true;
      cleanupNode = () => {
        node.port.onmessage = null;
        try {
          source.disconnect();
          node.disconnect();
          silentGain.disconnect();
        } catch {
          // ignore
        }
      };
    } catch {
      workletAttached = false;
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
  }

  if (!workletAttached) {
    // Fallback for environments without AudioWorklet or where blob AudioWorklet is blocked (e.g. WKWebView)
    const chCount = isMultitrack ? actualChannelCount : 1;
    const active = isMultitrack
      ? (opts.activeChannels && opts.activeChannels.length > 0
          ? opts.activeChannels.filter((c) => c >= 0 && c < chCount)
          : Array.from({ length: chCount }, (_, i) => i))
      : [0];
    const downsamplers = Array.from({ length: chCount }, () =>
      createDownsampler(ctx.sampleRate, 16000)
    );
    const accums: number[][] = Array.from({ length: chCount }, () => []);
    const proc = ctx.createScriptProcessor(4096, chCount, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    proc.onaudioprocess = (ev) => {
      if (paused || stopped) return;
      for (let c = 0; c < chCount; c++) {
        const input = ev.inputBuffer.getChannelData(c);
        const resampled = downsamplers[c].push(input);
        for (let i = 0; i < resampled.length; i++) {
          accums[c].push(resampled[i]);
        }
      }
      while (accums[0].length >= 1600) {
        const levels: number[] = new Array(chCount).fill(0);
        const frameChannels: Array<{ channelIndex: number; pcm: Int16Array; rms: number }> = [];
        for (let c = 0; c < chCount; c++) {
          const chunk = new Int16Array(accums[c].slice(0, 1600));
          accums[c] = accums[c].slice(1600);
          let sumSq = 0;
          for (let i = 0; i < chunk.length; i++) {
            const f = chunk[i] / 32768;
            sumSq += f * f;
          }
          const rms = Math.sqrt(sumSq / chunk.length);
          levels[c] = rms;
          if (active.includes(c)) {
            frameChannels.push({ channelIndex: c, pcm: chunk, rms });
          }
        }
        const maxRms = levels.reduce((m, v) => (v > m ? v : m), 0);
        opts.onLevel(maxRms);
        opts.onChannelLevels?.(levels);
        if (isMultitrack) {
          opts.onMultitrackFrame?.({ channels: frameChannels, levels });
        }
        if (opts.onChunk && frameChannels.length > 0) {
          if (frameChannels.length === 1) {
            opts.onChunk(frameChannels[0].pcm);
          } else {
            const mixed = new Int16Array(1600);
            for (let i = 0; i < 1600; i++) {
              let sum = 0;
              for (let k = 0; k < frameChannels.length; k++) sum += frameChannels[k].pcm[i];
              mixed[i] = Math.max(-32768, Math.min(32767, sum));
            }
            opts.onChunk(mixed);
          }
        }
      }
    };
    source.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    cleanupNode = () => {
      proc.onaudioprocess = null;
      try {
        source.disconnect();
        proc.disconnect();
        silentGain.disconnect();
      } catch {
        // ignore
      }
    };
  }

  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  return {
    channelCount: actualChannelCount,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      cleanupNode();
      for (const s of [stream, ...extraStreams]) {
        for (const track of s.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
      }
      try {
        await Promise.race([
          ctx.close(),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      } catch {
        // ignore
      }
    },
  };
}
