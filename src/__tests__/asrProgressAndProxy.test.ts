import { describe, expect, it, vi } from 'vitest';
import {
  formatElapsedClock,
  getPipelineSteps,
  resolveAsrEngineDisplayLabel,
  resolveAsrStageLabel,
} from '../components/LoadingProgressModal';
import { compressBrowserAudioFileForAsr } from '../engine/tauriBridge';

describe('LoadingProgressModal ASR dynamic copy & XX:XX timer', () => {
  it('formats elapsed seconds strictly as XX:XX (MM:SS)', () => {
    expect(formatElapsedClock(0)).toBe('00:00');
    expect(formatElapsedClock(12.9)).toBe('00:12');
    expect(formatElapsedClock(65)).toBe('01:05');
    expect(formatElapsedClock(600)).toBe('10:00');
    expect(formatElapsedClock(-5)).toBe('00:00');
  });

  it('maps ASR provider and engine names dynamically including xf_iat without defaulting to SenseVoice', () => {
    expect(resolveAsrEngineDisplayLabel('volcengine_doubao')).toContain('火山引擎豆包');
    expect(resolveAsrEngineDisplayLabel('deepseek')).toBe('DeepSeek ASR');
    expect(resolveAsrEngineDisplayLabel('deepseek_asr')).toBe('DeepSeek ASR');
    expect(resolveAsrEngineDisplayLabel('xfyun')).toContain('科大讯飞');
    expect(resolveAsrEngineDisplayLabel('xfyun_iat')).toContain('科大讯飞');
    expect(resolveAsrEngineDisplayLabel('xf_iat')).toContain('科大讯飞');
    expect(resolveAsrEngineDisplayLabel('local_sensevoice')).toBe('本地 SenseVoice');
    expect(resolveAsrEngineDisplayLabel(undefined)).not.toContain('SenseVoice');
    expect(resolveAsrEngineDisplayLabel('unknown_engine')).not.toContain('SenseVoice');
  });

  it('renders stage labels and pipeline steps dynamically by provider', () => {
    expect(resolveAsrStageLabel('asr_ai', 'volcengine_doubao')).toContain('火山引擎');
    expect(resolveAsrStageLabel('asr_ai', 'deepseek')).toContain('DeepSeek');
    expect(resolveAsrStageLabel('asr_ai', 'xf_iat')).toContain('科大讯飞');
    expect(resolveAsrStageLabel('asr_ai', 'local_sensevoice')).toContain('SenseVoice');
    expect(resolveAsrStageLabel('asr_ai')).not.toContain('SenseVoice');

    const volcSteps = getPipelineSteps('asr_ai', '导入音频', 'volcengine_doubao');
    expect(volcSteps[2].label).toContain('火山引擎豆包');
    expect(volcSteps[2].label).not.toContain('SenseVoice');

    const genericSteps = getPipelineSteps('asr_ai', '导入音频');
    expect(genericSteps[2].label).not.toContain('SenseVoice');
  });
});

describe('compressBrowserAudioFileForAsr', () => {
  it('falls back to original file when Web Audio API is unavailable', async () => {
    const raw = new Uint8Array(2048);
    const file = new File([raw], 'interview.wav', { type: 'audio/wav' });
    const result = await compressBrowserAudioFileForAsr(file);
    expect(result.compressed).toBe(false);
    expect(result.fileName).toBe('interview.wav');
    expect(result.blob).toBe(file);
  });

  it('downmixes large lossless audio to 16kHz mono 16-bit WAV proxy when smaller', async () => {
    // Simulate a large 48kHz stereo WAV (~384 KB for 2s) -> 16kHz mono 16-bit WAV (~64 KB)
    const largeBytes = new Uint8Array(384_000);
    const file = new File([largeBytes], 'episode_master.wav', { type: 'audio/wav' });

    const fakeDecoded = { duration: 2.0 };
    const fakeRendered = {
      getChannelData: () => new Float32Array(32000).fill(0.1),
    };

    const closeMock = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      decodeAudioData = vi.fn().mockResolvedValue(fakeDecoded);
      close = closeMock;
    }
    class FakeOfflineAudioContext {
      destination = {};
      createBufferSource = vi.fn(() => ({
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
      }));
      startRendering = vi.fn().mockResolvedValue(fakeRendered);
    }

    vi.stubGlobal('window', {
      AudioContext: FakeAudioContext,
      OfflineAudioContext: FakeOfflineAudioContext,
    });

    try {
      const result = await compressBrowserAudioFileForAsr(file);
      expect(result.compressed).toBe(true);
      expect(result.fileName).toBe('episode_master.asr_proxy.wav');
      expect(result.blob.size).toBe(44 + 32000 * 2);
      expect(result.blob.size).toBeLessThan(file.size);
      expect(closeMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
