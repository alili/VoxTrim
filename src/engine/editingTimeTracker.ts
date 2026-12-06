import { useSyncExternalStore } from 'react';
import type { PodcastProjectState } from '../types/podcast';

/** 剪辑工作时长：最后一次鼠标/键盘活动后超过该时长无操作即停止计时 */
export const PRECISE_IDLE_TIMEOUT_MS = 3000;
/** 单次 tick 最大计入间隔，防止系统休眠/定时器挂起后一次性计入过长时间 */
export const MAX_TICK_GAP_MS = 5000;

/**
 * 剪辑工作时长统计器：
 * 仅在当前窗口可见、获得焦点且当前项目处于前台期间，统计存在鼠标/键盘活动的时长；
 * 最后一次活动后 3s 内无新活动即停止计时。
 */
export class EditingTimeTracker {
  private foreground = false;
  private lastTickMs: number | null = null;
  private activeSinceMs: number | null = null;
  private lastActivityMs: number | null = null;
  private pendingPreciseMs = 0;

  isForeground(): boolean {
    return this.foreground;
  }

  /** 当前是否处于前台且在活动超时窗口内（有近期鼠标/键盘交互） */
  isPreciselyActive(nowMs: number): boolean {
    return (
      this.foreground &&
      this.activeSinceMs !== null &&
      this.lastActivityMs !== null &&
      nowMs - this.lastActivityMs <= PRECISE_IDLE_TIMEOUT_MS
    );
  }

  /** 累计 [lastTickMs, nowMs] 区间内的有效剪辑工作时长 */
  tick(nowMs: number): void {
    if (this.lastTickMs !== null && this.foreground) {
      const dt = Math.min(MAX_TICK_GAP_MS, Math.max(0, nowMs - this.lastTickMs));
      if (dt > 0 && this.activeSinceMs !== null && this.lastActivityMs !== null) {
        const start = Math.max(nowMs - dt, this.activeSinceMs);
        const end = Math.min(nowMs, this.lastActivityMs + PRECISE_IDLE_TIMEOUT_MS);
        if (end > start) {
          this.pendingPreciseMs += end - start;
        }
      }
    }
    this.lastTickMs = nowMs;
  }

  setForeground(foreground: boolean, nowMs: number): void {
    if (foreground === this.foreground) return;
    this.tick(nowMs);
    this.foreground = foreground;
    if (!foreground) {
      this.activeSinceMs = null;
      this.lastActivityMs = null;
    }
  }

  recordActivity(nowMs: number): void {
    if (!this.foreground) return;
    this.tick(nowMs);
    if (this.lastActivityMs === null || nowMs - this.lastActivityMs > PRECISE_IDLE_TIMEOUT_MS) {
      this.activeSinceMs = nowMs;
    }
    this.lastActivityMs = nowMs;
  }

  peekPendingSec(): number {
    return this.pendingPreciseMs / 1000;
  }

  /** 结算并清空待写入工程状态的增量（秒） */
  takePendingSec(nowMs: number): number {
    this.tick(nowMs);
    const sec = this.peekPendingSec();
    this.pendingPreciseMs = 0;
    return sec;
  }
}

export function applyEditingTimeDelta(
  state: PodcastProjectState,
  deltaSec: number
): PodcastProjectState {
  if (deltaSec < 0.01) return state;
  return {
    ...state,
    editingPreciseSec: Number(((state.editingPreciseSec ?? 0) + deltaSec).toFixed(2)),
  };
}

export const editingTimeTracker = new EditingTimeTracker();

// ---- 实时展示用的轻量订阅 store（避免每秒触发整个 App 重渲染） ----
let livePendingSec = 0;
const liveListeners = new Set<() => void>();

export function publishLiveEditingTime(): void {
  const next = editingTimeTracker.peekPendingSec();
  if (Math.abs(next - livePendingSec) < 1e-3) return;
  livePendingSec = next;
  for (const l of liveListeners) l();
}

function subscribeLive(listener: () => void): () => void {
  liveListeners.add(listener);
  return () => {
    liveListeners.delete(listener);
  };
}

function getLiveSnapshot(): number {
  return livePendingSec;
}

/** 返回尚未写入工程状态的实时增量（秒） */
export function useLiveEditingTimePending(): number {
  return useSyncExternalStore(subscribeLive, getLiveSnapshot, getLiveSnapshot);
}
