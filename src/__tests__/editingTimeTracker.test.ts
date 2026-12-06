import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  applyEditingTimeDelta,
  EditingTimeTracker,
} from '../engine/editingTimeTracker';

describe('EditingTimeTracker', () => {
  it('does not count time without mouse or keyboard activity', () => {
    const t = new EditingTimeTracker();
    t.setForeground(true, 0);
    t.tick(1000);
    t.tick(2000);
    t.setForeground(false, 3000);
    t.tick(10000);
    expect(t.takePendingSec(10000)).toBe(0);
  });

  it('counts precise working time from activity until 3s idle timeout', () => {
    const t = new EditingTimeTracker();
    t.setForeground(true, 0);
    t.tick(1000);
    t.recordActivity(2000); // active from 2000
    t.recordActivity(3000); // extends to 6000
    for (let ms = 4000; ms <= 10000; ms += 1000) t.tick(ms);
    expect(t.takePendingSec(10000)).toBeCloseTo(4); // 2000 -> 6000
  });

  it('restarts window after idle gap and ignores activity in background', () => {
    const t = new EditingTimeTracker();
    t.setForeground(true, 0);
    t.recordActivity(0); // 0 -> 3000
    t.tick(5000);
    t.recordActivity(8000); // 8000 -> 11000
    t.tick(12000);
    t.setForeground(false, 12000);
    t.recordActivity(13000);
    t.tick(20000);
    expect(t.takePendingSec(20000)).toBeCloseTo(6);
  });

  it('caps a single tick gap to avoid counting system sleep', () => {
    const t = new EditingTimeTracker();
    t.setForeground(true, 0);
    t.recordActivity(0);
    t.tick(60000);
    // 挂起 60s 时单次 tick 仅回溯最后 5s，且活动早已超时，因此不计入
    expect(t.takePendingSec(60000)).toBe(0);

    const t2 = new EditingTimeTracker();
    t2.setForeground(true, 0);
    t2.recordActivity(0);
    t2.tick(5000);
    expect(t2.takePendingSec(5000)).toBeCloseTo(3);
  });

  it('applies deltas onto project state', () => {
    const s = createEmptyProjectState();
    const next = applyEditingTimeDelta(s, 1.5);
    const next2 = applyEditingTimeDelta(next, 0.5);
    expect(next2.editingPreciseSec).toBeCloseTo(2);
    expect(applyEditingTimeDelta(s, 0)).toBe(s);
  });

  it('reports precise activity state within the 3s timeout window', () => {
    const t = new EditingTimeTracker();
    expect(t.isPreciselyActive(1000)).toBe(false);
    t.setForeground(true, 1000);
    expect(t.isPreciselyActive(1000)).toBe(false);
    t.recordActivity(2000);
    expect(t.isPreciselyActive(4500)).toBe(true);
    expect(t.isPreciselyActive(5000)).toBe(true);
    expect(t.isPreciselyActive(5001)).toBe(false);
    t.setForeground(false, 4000);
    expect(t.isPreciselyActive(4000)).toBe(false);
  });
});
