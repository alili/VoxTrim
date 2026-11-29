import type { PodcastProjectState } from '../types/podcast';

export const WELCOME_TAB_ID = '__welcome__';

export interface ProjectTabSnapshot {
  id: string;
  state: PodcastProjectState;
  isDirty: boolean;
  playheadSec: number;
  lastAutoSavedAt: number | null;
  undoStack: PodcastProjectState[];
  createdAtMs: number;
}

export function createProjectTabId(seq: number): string {
  return `proj_tab_${Date.now()}_${seq}`;
}

export function findExistingTabByFilePath(
  tabs: ProjectTabSnapshot[],
  filePath?: string | null
): ProjectTabSnapshot | undefined {
  const clean = (filePath ?? '').trim();
  if (!clean) return undefined;
  return tabs.find((t) => (t.state.projectFilePath ?? '').trim() === clean);
}

export function resolveNextTabAfterClose(
  tabs: ProjectTabSnapshot[],
  closingTabId: string,
  activeTabId: string
): { nextTabs: ProjectTabSnapshot[]; nextActiveTabId: string } {
  const idx = tabs.findIndex((t) => t.id === closingTabId);
  if (idx === -1) {
    return { nextTabs: tabs, nextActiveTabId: activeTabId };
  }
  const nextTabs = tabs.filter((t) => t.id !== closingTabId);
  if (activeTabId !== closingTabId) {
    return { nextTabs, nextActiveTabId: activeTabId };
  }
  if (nextTabs.length === 0) {
    return { nextTabs, nextActiveTabId: WELCOME_TAB_ID };
  }
  const fallbackIdx = Math.min(idx, nextTabs.length - 1);
  return { nextTabs, nextActiveTabId: nextTabs[fallbackIdx].id };
}
