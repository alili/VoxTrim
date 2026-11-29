import { describe, expect, it } from 'vitest';
import {
  clampTrackAutoGainDb,
  computeAutoGainDbFromLufs,
  measureGatedIntegratedLufs,
  normalizeTrackLoudnessMetadata,
  TARGET_PODCAST_LUFS,
  trackNeedsLoudnessMeasurement,
} from '../engine/trackLoudness';
import { hydrateSeparatedTracks } from '../engine/tauriBridge';

function makeToneWithSilence(
  sampleRate: number,
  speechSec: number,
  silenceSec: number,
  speechAmp: number,
  bleedAmp = 0
): Float32Array {
  const total = Math.round((speechSec + silenceSec) * sampleRate);
  const speechSamples = Math.round(speechSec * sampleRate);
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate;
    const amp = i < speechSamples ? speechAmp : bleedAmp;
    out[i] = Math.sin(2 * Math.PI * 440 * t) * amp;
  }
  return out;
}

describe('trackLoudness', () => {
  it('measures gated integrated LUFS without being dragged down by long silence or low bleed', () => {
    const sr = 48000;
    const pureSpeech = makeToneWithSilence(sr, 2.0, 0, 0.25);
    const sparseSpeech = makeToneWithSilence(sr, 2.0, 8.0, 0.25, 0.005);

    const pureLufs = measureGatedIntegratedLufs(pureSpeech, sr);
    const sparseLufs = measureGatedIntegratedLufs(sparseSpeech, sr);

    expect(pureLufs).toBeGreaterThan(-25);
    expect(Math.abs(pureLufs - sparseLufs)).toBeLessThan(0.5);
  });

  it('computes accurate 12 dB autoGainDb difference between loud and quiet tracks', () => {
    const sr = 48000;
    const loud = makeToneWithSilence(sr, 2.5, 1.5, 0.4);
    const quiet = makeToneWithSilence(sr, 2.5, 1.5, 0.1); // -12.04 dB

    const loudLufs = measureGatedIntegratedLufs(loud, sr);
    const quietLufs = measureGatedIntegratedLufs(quiet, sr);

    const loudGain = computeAutoGainDbFromLufs(loudLufs, false);
    const quietGain = computeAutoGainDbFromLufs(quietLufs, false);

    expect(Math.abs(quietGain - loudGain - 12.0)).toBeLessThan(0.3);
    expect(loudLufs + loudGain).toBeCloseTo(TARGET_PODCAST_LUFS, 0);
  });

  it('clamps autoGainDb within [-12, 18] and keeps ref/silent tracks at 0', () => {
    expect(clampTrackAutoGainDb(25)).toBe(18);
    expect(clampTrackAutoGainDb(-20)).toBe(-12);
    expect(clampTrackAutoGainDb(6.34)).toBe(6.3);
    expect(computeAutoGainDbFromLufs(-28, true)).toBe(0);
    expect(computeAutoGainDbFromLufs(-70, false)).toBe(0);
  });

  it('detects tracks needing loudness measurement and normalizes missing autoGainDb metadata', () => {
    expect(
      trackNeedsLoudnessMeasurement({
        isRef: false,
        filePath: '/tmp/a.wav',
        peaks: [0.1, 0.2],
        rawLufs: -18,
        autoGainDb: 0,
      })
    ).toBe(true);

    expect(
      trackNeedsLoudnessMeasurement({
        isRef: false,
        filePath: '/tmp/a.wav',
        peaks: [0.1, 0.2],
        rawLufs: -28.0,
        autoGainDb: 0,
      })
    ).toBe(true);

    expect(
      trackNeedsLoudnessMeasurement({
        isRef: false,
        filePath: '/tmp/a.wav',
        peaks: [0.1, 0.2],
        rawLufs: -22.5,
        autoGainDb: 6.5,
      })
    ).toBe(false);

    const normalized = normalizeTrackLoudnessMetadata({
      id: 'sp_1',
      name: 'Guest',
      role: 'guest',
      roleLabel: '飞行嘉宾 Guest',
      color: '#3b82f6',
      rawLufs: -26.4,
      autoGainDb: 0,
      syncOffsetMs: 0,
      roomToneStartMs: 0,
      roomToneEndMs: 500,
      peaks: [0.2],
      solo: false,
      muted: false,
    });
    expect(normalized.autoGainDb).toBe(10.4);
  });

  it('auto-computes autoGainDb during hydrateSeparatedTracks when backend returns 0 for quiet track', () => {
    const hydrated = hydrateSeparatedTracks([
      {
        id: 'sp_1',
        name: '主持人',
        role: 'host',
        roleLabel: '主持人 Host',
        color: '#3b82f6',
        filePath: '/tmp/sp_1.wav',
        durationMs: 10000,
        rawLufs: -27.5,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.2],
      },
    ]);
    expect(hydrated[0].autoGainDb).toBe(11.5);
  });
});
