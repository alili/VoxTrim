import { describe, expect, it } from 'vitest';
import {
  computeEditingHeatmapStats,
  computeEditingHeatmapWorkStats,
  createEmptyHeatmapBuckets,
  formatListeningDuration,
  getHeatmapBucketIndex,
  getHeatmapBucketVisualByCount,
  getHeatmapBucketVisualByRatio,
  HEATMAP_BUCKET_COUNT,
} from '../engine/editingHeatmap';

describe('editingHeatmap', () => {
  it('maps editedSec to the expected bucket index within bounds', () => {
    expect(getHeatmapBucketIndex(0, 120)).toBe(0);
    expect(getHeatmapBucketIndex(60, 120)).toBe(60);
    expect(getHeatmapBucketIndex(120, 120)).toBe(HEATMAP_BUCKET_COUNT - 1);
    expect(getHeatmapBucketIndex(-5, 120)).toBe(0);
    expect(getHeatmapBucketIndex(10, 0)).toBe(0);
  });

  it('computes coverage percentage, maxCount, and totalHits accurately', () => {
    const buckets = createEmptyHeatmapBuckets(10);
    buckets[0] = 1;
    buckets[1] = 3;
    buckets[5] = 2;

    const stats = computeEditingHeatmapStats(buckets, 185, 10);
    expect(stats.visitedBuckets).toBe(3);
    expect(stats.coveragePercent).toBe(30);
    expect(stats.maxCount).toBe(3);
    expect(stats.totalHits).toBe(6);
    expect(stats.totalListeningSec).toBe(185);
  });

  it('computes work-seconds ratios and falls back to legacy counts when seconds are empty', () => {
    // 总长 100s，分 10 桶，每桶 10s
    const workSeconds = createEmptyHeatmapBuckets(10);
    workSeconds[0] = 15; // 1.5x
    workSeconds[1] = 35; // 3.5x
    workSeconds[2] = 95; // 9.5x

    const stats = computeEditingHeatmapWorkStats(workSeconds, null, 100, 145, 10);
    expect(stats.mode).toBe('seconds');
    expect(stats.bucketDurationSec).toBe(10);
    expect(stats.visitedBuckets).toBe(3);
    expect(stats.coveragePercent).toBe(30);
    expect(stats.totalWorkSec).toBe(145);
    expect(stats.ratios[0]).toBeCloseTo(1.5);
    expect(stats.ratios[1]).toBeCloseTo(3.5);
    expect(stats.ratios[2]).toBeCloseTo(9.5);

    const legacyBuckets = createEmptyHeatmapBuckets(10);
    legacyBuckets[0] = 2;
    legacyBuckets[4] = 6;
    const legacyStats = computeEditingHeatmapWorkStats(null, legacyBuckets, 100, 60, 10);
    expect(legacyStats.mode).toBe('legacy_count');
    expect(legacyStats.visitedBuckets).toBe(2);
    expect(legacyStats.coveragePercent).toBe(20);
    expect(legacyStats.ratios[0]).toBe(2);
    expect(legacyStats.ratios[4]).toBe(6);
  });

  it('maps Plan A ratio and legacy count thresholds cleanly', () => {
    expect(getHeatmapBucketVisualByRatio(0).level).toBe(0);
    expect(getHeatmapBucketVisualByRatio(0.5).level).toBe(1);
    expect(getHeatmapBucketVisualByRatio(2).level).toBe(1);
    expect(getHeatmapBucketVisualByRatio(2.01).level).toBe(2);
    expect(getHeatmapBucketVisualByRatio(5).level).toBe(2);
    expect(getHeatmapBucketVisualByRatio(5.01).level).toBe(3);
    expect(getHeatmapBucketVisualByRatio(9).level).toBe(3);
    expect(getHeatmapBucketVisualByRatio(9.01).level).toBe(4);

    expect(getHeatmapBucketVisualByCount(0).level).toBe(0);
    expect(getHeatmapBucketVisualByCount(2).level).toBe(1);
    expect(getHeatmapBucketVisualByCount(5).level).toBe(2);
    expect(getHeatmapBucketVisualByCount(9).level).toBe(3);
    expect(getHeatmapBucketVisualByCount(10).level).toBe(4);
  });

  it('formats listening duration cleanly', () => {
    expect(formatListeningDuration(42)).toBe('42s');
    expect(formatListeningDuration(125)).toBe('2m05s');
    expect(formatListeningDuration(3720)).toBe('1h02m');
  });
});
