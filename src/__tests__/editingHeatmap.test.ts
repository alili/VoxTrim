import { describe, expect, it } from 'vitest';
import {
  computeEditingHeatmapStats,
  createEmptyHeatmapBuckets,
  formatListeningDuration,
  getHeatmapBucketIndex,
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

  it('formats listening duration cleanly', () => {
    expect(formatListeningDuration(42)).toBe('42s');
    expect(formatListeningDuration(125)).toBe('2m05s');
    expect(formatListeningDuration(3720)).toBe('1h02m');
  });
});
