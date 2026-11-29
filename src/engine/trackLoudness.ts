import type { SpeakerTrack } from '../types/podcast';

export const TARGET_PODCAST_LUFS = -16.0;
export const TRACK_AUTO_GAIN_MIN_DB = -12.0;
export const TRACK_AUTO_GAIN_MAX_DB = 18.0;

/**
 * 将单轨自动补偿增益钳位到 [-12.0, +18.0] dB 并保留 0.1 dB 精度。
 */
export function clampTrackAutoGainDb(gainDb: number): number {
  if (!Number.isFinite(gainDb)) return 0;
  const clamped = Math.max(TRACK_AUTO_GAIN_MIN_DB, Math.min(TRACK_AUTO_GAIN_MAX_DB, gainDb));
  return Number(clamped.toFixed(1));
}

/**
 * 根据实测积分响度（LUFS）计算对齐至 -16.0 LUFS 所需的单轨增益补偿（dB）。
 */
export function computeAutoGainDbFromLufs(rawLufs: number, isRef = false): number {
  if (isRef) return 0;
  if (!Number.isFinite(rawLufs) || rawLufs <= -68.0) return 0;
  return clampTrackAutoGainDb(TARGET_PODCAST_LUFS - rawLufs);
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * 计算任意采样率下 ITU-R BS.1770-4 两级 K-weighting IIR 滤波器系数。
 * Stage 1: High-shelf (~+4 dB @ >1.5 kHz)
 * Stage 2: High-pass (RLB ~38 Hz)
 */
function computeKWeightingBiquads(sampleRate: number): [BiquadCoeffs, BiquadCoeffs] {
  const fs = Math.max(4000, sampleRate || 48000);

  // Stage 1: High-shelf (ITU-R BS.1770-4 / De Man exact bilinear design)
  const f0Shelf = 1681.974450955533;
  const dbGain = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f0Shelf) / fs);
  const vh = Math.pow(10, dbGain / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0S1 = 1 + k1 / qShelf + k1 * k1;
  const s1: BiquadCoeffs = {
    b0: (vh + (vb * k1) / qShelf + k1 * k1) / a0S1,
    b1: (2 * (k1 * k1 - vh)) / a0S1,
    b2: (vh - (vb * k1) / qShelf + k1 * k1) / a0S1,
    a1: (2 * (k1 * k1 - 1)) / a0S1,
    a2: (1 - k1 / qShelf + k1 * k1) / a0S1,
  };

  // Stage 2: High-pass (RLB)
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f0Hp) / fs);
  const a0S2 = 1 + k2 / qHp + k2 * k2;
  const s2: BiquadCoeffs = {
    b0: 1 / a0S2,
    b1: -2 / a0S2,
    b2: 1 / a0S2,
    a1: (2 * (k2 * k2 - 1)) / a0S2,
    a2: (1 - k2 / qHp + k2 * k2) / a0S2,
  };

  return [s1, s2];
}

/**
 * 基于 ITU-R BS.1770-4 双阶 K-weighting 与双门限（-70 LUFS 绝对门限 + -10 LU 相对门限）
 * 测量单声道 PCM 样点的积分响度（LUFS）。无有效语音时返回 -70.0。
 */
export function measureGatedIntegratedLufs(samples: Float32Array, sampleRate: number): number {
  if (!samples || samples.length === 0) return -70.0;
  const sr = Math.max(4000, Math.round(sampleRate || 48000));
  const [s1, s2] = computeKWeightingBiquads(sr);

  const win100ms = Math.max(1, Math.round(sr * 0.1));
  const win100Energies: number[] = [];

  let x1S1 = 0;
  let x2S1 = 0;
  let y1S1 = 0;
  let y2S1 = 0;
  let x1S2 = 0;
  let x2S2 = 0;
  let y1S2 = 0;
  let y2S2 = 0;

  let accSq = 0;
  let accCnt = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const yS1 =
      s1.b0 * x + s1.b1 * x1S1 + s1.b2 * x2S1 - s1.a1 * y1S1 - s1.a2 * y2S1;
    x2S1 = x1S1;
    x1S1 = x;
    y2S1 = y1S1;
    y1S1 = yS1;

    const yS2 =
      s2.b0 * yS1 + s2.b1 * x1S2 + s2.b2 * x2S2 - s2.a1 * y1S2 - s2.a2 * y2S2;
    x2S2 = x1S2;
    x1S2 = yS1;
    y2S2 = y1S2;
    y1S2 = yS2;

    accSq += yS2 * yS2;
    accCnt++;
    if (accCnt >= win100ms) {
      win100Energies.push(accSq / accCnt);
      accSq = 0;
      accCnt = 0;
    }
  }

  if (accCnt > 0 && (win100Energies.length === 0 || accCnt >= win100ms * 0.4)) {
    win100Energies.push(accSq / accCnt);
  }
  if (win100Energies.length === 0) return -70.0;

  // 合成 400ms 重叠块（100ms 步进，4 个连续 100ms 均方平均）
  const blocks: Array<{ msq: number; lufs: number }> = [];
  if (win100Energies.length >= 4) {
    for (let i = 0; i <= win100Energies.length - 4; i++) {
      const msq =
        (win100Energies[i] +
          win100Energies[i + 1] +
          win100Energies[i + 2] +
          win100Energies[i + 3]) *
        0.25;
      const lufs = -0.691 + 10 * Math.log10(Math.max(1e-12, msq));
      blocks.push({ msq, lufs });
    }
  } else {
    const msq =
      win100Energies.reduce((sum, v) => sum + v, 0) / win100Energies.length;
    const lufs = -0.691 + 10 * Math.log10(Math.max(1e-12, msq));
    blocks.push({ msq, lufs });
  }

  // 1. 绝对门限：-70.0 LUFS
  const absBlocks = blocks.filter((b) => b.lufs > -70.0);
  if (absBlocks.length === 0) return -70.0;
  const avgAbs = absBlocks.reduce((sum, b) => sum + b.msq, 0) / absBlocks.length;
  const initialLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, avgAbs));
  if (initialLufs <= -68.0) return -70.0;

  // 2. 相对门限：initialLufs - 10.0 LU
  const relThreshold = initialLufs - 10.0;
  const relBlocks = absBlocks.filter((b) => b.lufs > relThreshold);
  const finalMsq =
    relBlocks.length > 0
      ? relBlocks.reduce((sum, b) => sum + b.msq, 0) / relBlocks.length
      : avgAbs;
  const finalLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, finalMsq));
  const clamped = Math.max(-45.0, Math.min(-5.0, finalLufs));
  return Number(clamped.toFixed(1));
}

/**
 * 判断音轨是否尚未完成真实响度测量或波形水合（包含占位默认值、旧版分离硬编码 0dB 等）。
 */
export function trackNeedsLoudnessMeasurement(
  track: Pick<SpeakerTrack, 'isRef' | 'filePath' | 'peaks' | 'rawLufs' | 'autoGainDb'>
): boolean {
  if (track.isRef || !track.filePath) return false;
  if (!track.peaks || track.peaks.length === 0) return true;
  if (!Number.isFinite(track.rawLufs) || !Number.isFinite(track.autoGainDb)) return true;
  if (Math.abs(track.rawLufs - -18) < 0.01 && Math.abs(track.autoGainDb) < 0.01) {
    return true;
  }
  if (track.rawLufs <= -55 && Math.abs(track.autoGainDb) < 0.01) {
    return true;
  }
  if (
    Math.abs(track.autoGainDb) < 0.01 &&
    Math.abs(computeAutoGainDbFromLufs(track.rawLufs, false)) >= 1.0
  ) {
    return true;
  }
  return false;
}

/**
 * 当无法重新解码本地文件时，根据已有有效 rawLufs 补全缺失的 autoGainDb。
 */
export function normalizeTrackLoudnessMetadata(track: SpeakerTrack): SpeakerTrack {
  if (track.isRef) return track;
  if (
    Math.abs(track.autoGainDb || 0) < 0.01 &&
    Number.isFinite(track.rawLufs) &&
    track.rawLufs > -55 &&
    Math.abs(track.rawLufs - -18) >= 0.01
  ) {
    return {
      ...track,
      autoGainDb: computeAutoGainDbFromLufs(track.rawLufs, false),
    };
  }
  return track;
}
