export const CURRENT_POINTS_PER_CNY = 100;

/**
 * 将历史 10 倍点数倍率（POINTS_PER_CNY = 1000）的 AI 请求日志点数归并到当前 100 声望 = ¥1.00 口径。
 */
export function normalizeLegacy10xAiLogPoints(params: {
  pointsSpent: number;
  pointsPerCny?: number | null;
  estimatedCostCny: number;
  audioDurationSec: number;
  feature?: string;
}): { normalizedPoints: number; wasLegacy10x: boolean } {
  const pts = Math.max(0, Math.round(Number(params.pointsSpent || 0)));
  const recordedRate = Number(params.pointsPerCny || 0);
  if (pts <= 0 || recordedRate === CURRENT_POINTS_PER_CNY) {
    return { normalizedPoints: pts, wasLegacy10x: false };
  }
  if (recordedRate >= 1000) {
    return {
      normalizedPoints: Math.max(1, Math.round((pts * CURRENT_POINTS_PER_CNY) / recordedRate)),
      wasLegacy10x: true,
    };
  }
  const feat = String(params.feature || '');
  const isAsr =
    params.audioDurationSec > 0 ||
    feat === 'asr_transcribe' ||
    feat === 'speaker_separation' ||
    feat === 'live_asr';
  if (isAsr) {
    const mins = Math.max(10 / 60, Math.max(0, Number(params.audioDurationSec || 0)) / 60);
    if (pts / mins >= 60) {
      return { normalizedPoints: Math.max(1, Math.round(pts / 10)), wasLegacy10x: true };
    }
    return { normalizedPoints: pts, wasLegacy10x: false };
  }
  const costCny = Number(params.estimatedCostCny || 0);
  if (costCny > 0 && pts >= 10) {
    const impliedMultiplier = pts / CURRENT_POINTS_PER_CNY / costCny;
    if (impliedMultiplier >= 12) {
      return { normalizedPoints: Math.max(1, Math.round(pts / 10)), wasLegacy10x: true };
    }
  }
  return { normalizedPoints: pts, wasLegacy10x: false };
}
