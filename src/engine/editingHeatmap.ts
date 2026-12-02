export const HEATMAP_BUCKET_COUNT = 120;

export function createEmptyHeatmapBuckets(count = HEATMAP_BUCKET_COUNT): number[] {
  return new Array<number>(count).fill(0);
}

export function normalizeHeatmapBuckets(
  raw?: number[] | null,
  count = HEATMAP_BUCKET_COUNT
): number[] {
  const out = createEmptyHeatmapBuckets(count);
  if (!Array.isArray(raw)) return out;
  const limit = Math.min(count, raw.length);
  for (let i = 0; i < limit; i++) {
    const val = Number(raw[i]);
    out[i] = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
  }
  return out;
}

export function getHeatmapBucketIndex(
  editedSec: number,
  totalEditedSec: number,
  count = HEATMAP_BUCKET_COUNT
): number {
  if (!Number.isFinite(totalEditedSec) || totalEditedSec <= 0.01) return 0;
  const ratio = Math.max(0, Math.min(0.999999, Math.max(0, editedSec) / totalEditedSec));
  return Math.min(count - 1, Math.max(0, Math.floor(ratio * count)));
}

export interface HeatmapStats {
  buckets: number[];
  visitedBuckets: number;
  coveragePercent: number;
  maxCount: number;
  totalHits: number;
  totalListeningSec: number;
}

export function computeEditingHeatmapStats(
  rawBuckets?: number[] | null,
  totalListeningSec = 0,
  count = HEATMAP_BUCKET_COUNT
): HeatmapStats {
  const buckets = normalizeHeatmapBuckets(rawBuckets, count);
  let visitedBuckets = 0;
  let maxCount = 0;
  let totalHits = 0;
  for (const c of buckets) {
    if (c > 0) {
      visitedBuckets++;
      totalHits += c;
      if (c > maxCount) maxCount = c;
    }
  }
  const coveragePercent = count > 0 ? Math.round((visitedBuckets / count) * 100) : 0;
  return {
    buckets,
    visitedBuckets,
    coveragePercent,
    maxCount,
    totalHits,
    totalListeningSec:
      Number.isFinite(totalListeningSec) && totalListeningSec > 0 ? totalListeningSec : 0,
  };
}

export function formatListeningDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h${String(mins).padStart(2, '0')}m`;
  }
  if (mins > 0) {
    return `${mins}m${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}
