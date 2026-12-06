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

export function normalizeHeatmapSeconds(
  raw?: number[] | null,
  count = HEATMAP_BUCKET_COUNT
): number[] {
  const out = createEmptyHeatmapBuckets(count);
  if (!Array.isArray(raw)) return out;
  const limit = Math.min(count, raw.length);
  for (let i = 0; i < limit; i++) {
    const val = Number(raw[i]);
    out[i] = Number.isFinite(val) && val > 0 ? Number(val.toFixed(2)) : 0;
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

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatmapBucketVisual {
  level: HeatmapLevel;
  colorClass: string;
  legendColorClass: string;
  label: string;
}

const HEATMAP_VISUAL_LEVELS: Record<HeatmapLevel, Omit<HeatmapBucketVisual, 'label'>> = {
  0: {
    level: 0,
    colorClass: 'bg-zinc-800/75 hover:bg-zinc-700',
    legendColorClass: 'bg-zinc-800',
  },
  1: {
    level: 1,
    colorClass: 'bg-emerald-500/45 hover:bg-emerald-400/75',
    legendColorClass: 'bg-emerald-500/60',
  },
  2: {
    level: 2,
    colorClass: 'bg-amber-400/70 hover:bg-amber-300/90',
    legendColorClass: 'bg-amber-400/80',
  },
  3: {
    level: 3,
    colorClass: 'bg-orange-500/85 hover:bg-orange-400',
    legendColorClass: 'bg-orange-500',
  },
  4: {
    level: 4,
    colorClass: 'bg-rose-500/90 hover:bg-rose-400',
    legendColorClass: 'bg-rose-500',
  },
};

export interface HeatmapLegendItem {
  level: HeatmapLevel;
  legendColorClass: string;
  title: string;
}

export const HEATMAP_RATIO_LEGEND_ITEMS: HeatmapLegendItem[] = [
  { level: 0, legendColorClass: HEATMAP_VISUAL_LEVELS[0].legendColorClass, title: '未停留 (0)' },
  { level: 1, legendColorClass: HEATMAP_VISUAL_LEVELS[1].legendColorClass, title: '常规审听 (≤2倍时长)' },
  { level: 2, legendColorClass: HEATMAP_VISUAL_LEVELS[2].legendColorClass, title: '复听打磨 (2-5倍时长)' },
  { level: 3, legendColorClass: HEATMAP_VISUAL_LEVELS[3].legendColorClass, title: '重点精修 (5-9倍时长)' },
  { level: 4, legendColorClass: HEATMAP_VISUAL_LEVELS[4].legendColorClass, title: '深度反复 (9倍以上)' },
];

export const HEATMAP_COUNT_LEGEND_ITEMS: HeatmapLegendItem[] = [
  { level: 0, legendColorClass: HEATMAP_VISUAL_LEVELS[0].legendColorClass, title: '0次' },
  { level: 1, legendColorClass: HEATMAP_VISUAL_LEVELS[1].legendColorClass, title: '1-2次' },
  { level: 2, legendColorClass: HEATMAP_VISUAL_LEVELS[2].legendColorClass, title: '3-5次' },
  { level: 3, legendColorClass: HEATMAP_VISUAL_LEVELS[3].legendColorClass, title: '6-9次' },
  { level: 4, legendColorClass: HEATMAP_VISUAL_LEVELS[4].legendColorClass, title: '10+次' },
];

/**
 * 方案 A（按工作停留时长 / 区间时长倍数）：
 * 0: 未停留 | (0, 2]: 常规(绿) | (2, 5]: 复听(黄) | (5, 9]: 精修(橙) | >9: 深度(红)
 */
export function getHeatmapBucketVisualByRatio(ratio: number): HeatmapBucketVisual {
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 0;
  if (safe <= 0) {
    return { ...HEATMAP_VISUAL_LEVELS[0], label: '尚未停留' };
  }
  if (safe <= 2) {
    return { ...HEATMAP_VISUAL_LEVELS[1], label: '常规审听' };
  }
  if (safe <= 5) {
    return { ...HEATMAP_VISUAL_LEVELS[2], label: '复听打磨' };
  }
  if (safe <= 9) {
    return { ...HEATMAP_VISUAL_LEVELS[3], label: '重点精修' };
  }
  return { ...HEATMAP_VISUAL_LEVELS[4], label: '深度反复' };
}

/** 兼容旧版按次数的工程数据（同步放宽至方案 A：0 / 1-2 / 3-5 / 6-9 / 10+） */
export function getHeatmapBucketVisualByCount(count: number): HeatmapBucketVisual {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (safe === 0) {
    return { ...HEATMAP_VISUAL_LEVELS[0], label: '尚未监听' };
  }
  if (safe <= 2) {
    return { ...HEATMAP_VISUAL_LEVELS[1], label: '常规审听' };
  }
  if (safe <= 5) {
    return { ...HEATMAP_VISUAL_LEVELS[2], label: '复听打磨' };
  }
  if (safe <= 9) {
    return { ...HEATMAP_VISUAL_LEVELS[3], label: '重点精修' };
  }
  return { ...HEATMAP_VISUAL_LEVELS[4], label: '深度反复' };
}

export interface HeatmapWorkStats {
  mode: 'seconds' | 'legacy_count';
  workSeconds: number[];
  ratios: number[];
  legacyCounts: number[];
  bucketDurationSec: number;
  visitedBuckets: number;
  coveragePercent: number;
  totalWorkSec: number;
  totalListeningSec: number;
}

export function computeEditingHeatmapWorkStats(
  rawSeconds?: number[] | null,
  rawBuckets?: number[] | null,
  totalEditedSec = 0,
  totalListeningSec = 0,
  count = HEATMAP_BUCKET_COUNT
): HeatmapWorkStats {
  const workSeconds = normalizeHeatmapSeconds(rawSeconds, count);
  const legacyCounts = normalizeHeatmapBuckets(rawBuckets, count);
  const hasSecondsData = workSeconds.some((s) => s > 0);
  const hasLegacyData = legacyCounts.some((c) => c > 0);
  const mode: 'seconds' | 'legacy_count' =
    hasSecondsData || !hasLegacyData ? 'seconds' : 'legacy_count';

  const safeTotalEdited =
    Number.isFinite(totalEditedSec) && totalEditedSec > 0.01 ? totalEditedSec : 0;
  const bucketDurationSec = count > 0 && safeTotalEdited > 0 ? safeTotalEdited / count : 0;

  let visitedBuckets = 0;
  let totalWorkSec = 0;
  const ratios = new Array<number>(count).fill(0);

  if (mode === 'seconds') {
    for (let i = 0; i < count; i++) {
      const sec = workSeconds[i];
      if (sec > 0) {
        visitedBuckets++;
        totalWorkSec += sec;
        ratios[i] = bucketDurationSec > 0 ? sec / bucketDurationSec : 1;
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const c = legacyCounts[i];
      if (c > 0) {
        visitedBuckets++;
        ratios[i] = c;
      }
    }
  }

  const coveragePercent = count > 0 ? Math.round((visitedBuckets / count) * 100) : 0;
  return {
    mode,
    workSeconds,
    ratios,
    legacyCounts,
    bucketDurationSec,
    visitedBuckets,
    coveragePercent,
    totalWorkSec: Number(totalWorkSec.toFixed(2)),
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
