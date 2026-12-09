import { describe, expect, it } from 'vitest';
import {
  AUTO_CRUISE_DELAY_OPTIONS,
  clampAutoCruiseDelaySec,
  clampAutoCruiseTargetRate,
  DEFAULT_AUTO_CRUISE_DELAY_SEC,
  DEFAULT_AUTO_CRUISE_TARGET_RATE,
  resolveEffectivePlaybackRateOnPlayStart,
  shouldTriggerAutoCruiseBoost,
} from '../engine/autoCruise';

describe('autoCruise helpers', () => {
  it('exposes 0s/1s/2s/3s/5s delay options', () => {
    expect([...AUTO_CRUISE_DELAY_OPTIONS]).toEqual([0, 1, 2, 3, 5]);
  });
  it('clamps delay seconds and target rate into safe bounds', () => {
    expect(clampAutoCruiseDelaySec(5)).toBe(5);
    expect(clampAutoCruiseDelaySec(0)).toBe(0);
    expect(clampAutoCruiseDelaySec(-2)).toBe(0);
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

    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: true,
        alreadyBoosted: false,
        elapsedRealSec: 1.0,
        delaySec: 1,
      })
    ).toBe(true);

    expect(
      shouldTriggerAutoCruiseBoost({
        enabled: true,
        alreadyBoosted: false,
        elapsedRealSec: 0,
        delaySec: 0,
      })
    ).toBe(true);
  });

  it('forces 1.0x original speed when delay > 0s and target rate immediately when delay is 0s', () => {
    expect(
      resolveEffectivePlaybackRateOnPlayStart({
        autoCruiseEnabled: true,
        autoCruiseDelaySec: 3,
        autoCruiseTargetRate: 1.75,
        playbackRate: 1.75,
      })
    ).toBe(1.0);

    expect(
      resolveEffectivePlaybackRateOnPlayStart({
        autoCruiseEnabled: true,
        autoCruiseDelaySec: 0,
        autoCruiseTargetRate: 2.0,
        playbackRate: 1.0,
      })
    ).toBe(2.0);

    expect(
      resolveEffectivePlaybackRateOnPlayStart({
        autoCruiseEnabled: false,
        playbackRate: 1.5,
      })
    ).toBe(1.5);
  });
});
