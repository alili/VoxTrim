import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeAudioInputDevice, startLiveAudioCapture } from '../engine/liveAudioCapture';

function setupAudioContextMock(opts?: { settingsChannelCount?: number; sourceChannelCount?: number }) {
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ channelCount: opts?.settingsChannelCount ?? 1, sampleRate: 48000 }),
  };
  const fakeStream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;

  const fakeNode = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as unknown,
  };
  const fakeSource = {
    channelCount: opts?.sourceChannelCount ?? 1,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const fakeGain = {
    gain: { value: 0 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  class FakeAudioContext {
    state = 'running';
    sampleRate = 48000;
    destination = {};
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    createMediaStreamSource = vi.fn(() => fakeSource);
    createScriptProcessor = vi.fn(() => fakeNode);
    createGain = vi.fn(() => fakeGain);
  }

  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { fakeStream };
}

describe('liveAudioCapture WebView constraints fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('maps native device label to WebView MediaDeviceInfo.deviceId', async () => {
    const { fakeStream } = setupAudioContextMock();
    const getUserMedia = vi.fn(async (_constraints?: MediaStreamConstraints) => fakeStream);
    const enumerateDevices = vi.fn(async () => [
      {
        kind: 'audioinput',
        deviceId: 'webview-hash-123',
        label: 'MacBook Pro 麦克风',
        groupId: 'g1',
      },
    ]);

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices },
    });

    const handle = await startLiveAudioCapture({
      deviceId: 'MacBook Pro 麦克风',
      captureMode: 'mono',
      onLevel: () => {},
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const callArg = getUserMedia.mock.calls[0][0] as MediaStreamConstraints;
    expect((callArg.audio as MediaTrackConstraints).deviceId).toEqual({
      exact: 'webview-hash-123',
    });
    expect((callArg.audio as MediaTrackConstraints).channelCount).toEqual({ ideal: 1 });
    await handle.stop();
  });

  it('falls back to relaxed constraints when getUserMedia throws Invalid constraint', async () => {
    const { fakeStream } = setupAudioContextMock();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Invalid constraint'), { name: 'OverconstrainedError' }))
      .mockResolvedValueOnce(fakeStream);
    const enumerateDevices = vi.fn(async () => []);

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices },
    });

    const handle = await startLiveAudioCapture({
      deviceId: 'Unknown Native Mic',
      captureMode: 'mono',
      onLevel: () => {},
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia.mock.calls[1][0]).toEqual({ audio: true });
    await handle.stop();
  });

  it('prefers track settings channelCount=1 over AudioNode default source.channelCount=2', async () => {
    const { fakeStream } = setupAudioContextMock({
      settingsChannelCount: 1,
      sourceChannelCount: 2,
    });
    const getUserMedia = vi.fn(async () => fakeStream);
    const enumerateDevices = vi.fn(async () => [
      {
        kind: 'audioinput',
        deviceId: 'built-in-mic',
        label: 'MacBook Pro 麦克风',
        groupId: 'g1',
      },
    ]);

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices },
    });

    const cap = await probeAudioInputDevice('built-in-mic');
    expect(cap.channelCount).toBe(1);
  });
});
