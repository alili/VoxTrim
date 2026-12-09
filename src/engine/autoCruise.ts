import type { PodcastProjectState } from '../types/podcast';

export const DEFAULT_AUTO_CRUISE_DELAY_SEC = 5;
export const DEFAULT_AUTO_CRUISE_TARGET_RATE = 1.5;

export const AUTO_CRUISE_DELAY_OPTIONS = [0, 1, 2, 3, 5] as const;
export const AUTO_CRUISE_TARGET_RATE_OPTIONS = [1.25, 1.5, 1.75, 2.0, 2.5] as const;

export function clampAutoCruiseDelaySec(sec: number): number {
  if (!Number.isFinite(sec)) return DEFAULT_AUTO_CRUISE_DELAY_SEC;
  return Math.max(0, Math.min(30, Number(sec.toFixed(1))));
}

export function clampAutoCruiseTargetRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_AUTO_CRUISE_TARGET_RATE;
  return Math.max(1.1, Math.min(3.5, Number(rate.toFixed(2))));
}

export function shouldTriggerAutoCruiseBoost(params: {
  enabled: boolean;
  alreadyBoosted: boolean;
  elapsedRealSec: number;
  delaySec?: number;
}): boolean {
  if (!params.enabled || params.alreadyBoosted) return false;
  const threshold = clampAutoCruiseDelaySec(
    params.delaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
  );
  return params.elapsedRealSec >= threshold;
}

/**
 * 自动挡开启时：
 * - 若触发时长设为 0s（不延迟），起播与剪辑回听直接使用目标扫听倍速（全程倍速）；
 * - 若触发时长 > 0s，起播与剪辑自动回听均以 1.0x 原速开始；
 * 未开启自动挡时保留用户当前设定的 playbackRate。
 */
export function resolveEffectivePlaybackRateOnPlayStart(
  state: Pick<
    PodcastProjectState,
    'autoCruiseEnabled' | 'playbackRate' | 'autoCruiseDelaySec' | 'autoCruiseTargetRate'
  >
): number {
  if (state.autoCruiseEnabled) {
    const delaySec = clampAutoCruiseDelaySec(
      state.autoCruiseDelaySec ?? DEFAULT_AUTO_CRUISE_DELAY_SEC
    );
    if (delaySec <= 0) {
      return clampAutoCruiseTargetRate(
        state.autoCruiseTargetRate ?? DEFAULT_AUTO_CRUISE_TARGET_RATE
      );
    }
    return 1.0;
  }
  return state.playbackRate || 1.0;
}
