import { describe, expect, it } from 'vitest';
import {
  clampAutoCruiseDelaySec,
  clampAutoCruiseTargetRate,
  DEFAULT_AUTO_CRUISE_DELAY_SEC,
  DEFAULT_AUTO_CRUISE_TARGET_RATE,
  resolveEffectivePlaybackRateOnPlayStart,
  shouldTriggerAutoCruiseBoost,
} from '../engine/autoCruise';

describe('autoCruise helpers', () => {
  it('clamps delay seconds and target rate into safe bounds', () => {
    expect(clampAutoCruiseDelaySec(5)).toBe(5);
    expect(clampAutoCruiseDelaySec(0.2)).toBe(1);
    expect(clampAutoCruiseDelaySec(99)).toBe(30);
    expect(clampAutoCruiseDelaySec(Number.NaN)).toBe(DEFAULT_AUTO_CRUISE_DELAY_SEC);

    expect(clampAutoCruiseTargetRate(1.5)).toBe(1.5);
    expect(clampAutoCruiseTargetRate(0.5)).toBe(1.1);
    expect(clampAutoCruiseTargetRate(5.0)).toBe(3.5);
    expect(clampAutoCruiseTargetRate(Number.NaN)).toBe(DEFAULT_AUTO_CRUISE_TARGET_RATE);
  });

  it('triggers boost only when enabled, not yet boosted, and elapsed reaches threshold', () => {
    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: false,
        alreadyBoosted: false,
        elapsedRealSec: 10,
        delaySec: 5,
      })
    ).toBe(false);

    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: true,
        alreadyBoosted: true,
        elapsedRealSec: 10,
        delaySec: 5,
      })
    ).toBe(false);

    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: true,
        alreadyBoosted: false,
        elapsedRealSec: 4.99,
        delaySec: 5,
      })
    ).toBe(false);

    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: true,
        alreadyBoosted: false,
        elapsedRealSec: 5.0,
        delaySec: 5,
      })
    ).toBe(true);
  });

  it('forces 1.0x original speed on play start / edit review when autoCruise is enabled', () => {
    expect(
      resolveEffectivePlaybackRateOnPlayStart({
        autoCruiseEnabled: true,
        playbackRate: 1.75,
      })
    ).toBe(1.0);

    expect(
      resolveEffectivePlaybackRateOnPlayStart({
        autoCruiseEnabled: false,
        playbackRate: 1.5,
      })
    ).toBe(1.5);
  });
});
