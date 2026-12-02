import type { PodcastProjectState } from '../types/podcast';
import { stripTranscriptTagsForAi } from './shownotesGenerator';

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

/**
 * 判断工程是否包含至少一条有效的非占位转写文稿词。
 */
export function hasEditableTranscriptContent(state: PodcastProjectState): boolean {
  for (const block of state.blocks || []) {
    for (const t of block.tokens || []) {
      if (t.deleted || t.bleeped || t.type === 'silence' || t.type === 'laughter') {
        continue;
      }
      if (stripTranscriptTagsForAi(t.text).trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

function scoreProjectTabForPlan(tab: ProjectTabSnapshot): number {
  let score = 0;
  if (hasEditableTranscriptContent(tab.state)) score += 4;
  if ((tab.state.tracks?.length ?? 0) > 0) score += 2;
  if ((tab.state.blocks?.length ?? 0) > 0) score += 1;
  return score;
}

/**
 * 根据策划单的关联工程路径或 planId，在已打开标签中查找最匹配的剪辑/文稿标签。
 * 仅按 planId 匹配时要求目标标签至少包含有效转写文稿或音轨，避免误命中空白规划标签。
 */
export function findBestTabForPlan(
  tabs: ProjectTabSnapshot[],
  plan: { id?: string; linkedProjectPath?: string | null } | null | undefined,
  options?: { excludeTabId?: string }
): ProjectTabSnapshot | undefined {
  if (!plan) return undefined;
  const candidates = options?.excludeTabId
    ? tabs.filter((t) => t.id !== options.excludeTabId)
    : tabs;

  const cleanPath = (plan.linkedProjectPath ?? '').trim();
  if (cleanPath) {
    const pathMatches = candidates
      .filter((t) => (t.state.projectFilePath ?? '').trim() === cleanPath)
      .sort((a, b) => scoreProjectTabForPlan(b) - scoreProjectTabForPlan(a));
    if (pathMatches.length > 0) {
      return pathMatches[0];
    }
  }

  const cleanPlanId = (plan.id ?? '').trim();
  if (cleanPlanId) {
    const planMatches = candidates
      .filter(
        (t) =>
          (t.state.linkedPlanId === cleanPlanId ||
            t.state.planningSnapshot?.planId === cleanPlanId) &&
          (hasEditableTranscriptContent(t.state) || (t.state.tracks?.length ?? 0) > 0)
      )
      .sort((a, b) => scoreProjectTabForPlan(b) - scoreProjectTabForPlan(a));
    if (planMatches.length > 0) {
      return planMatches[0];
    }
  }

  return undefined;
}

/**
 * 当发布页处于空白工程时，兜底查找可关联的剪辑标签：
 * 1. 若当前发布页有关联规划 ID，优先匹配同一规划下包含内容/音轨的标签；
 * 2. 否则仅当其他标签中恰好只有 1 个包含有效转写文稿时才返回，避免多工程并存时误猜。
 */
export function findFallbackEditingTabForPublish(
  tabs: ProjectTabSnapshot[],
  currentTabId: string,
  currentState: PodcastProjectState
): ProjectTabSnapshot | undefined {
  const planId = (currentState.linkedPlanId || currentState.planningSnapshot?.planId || '').trim();
  if (planId) {
    const matched = findBestTabForPlan(tabs, { id: planId }, { excludeTabId: currentTabId });
    if (matched) return matched;
  }

  const transcriptTabs = tabs.filter(
    (t) => t.id !== currentTabId && hasEditableTranscriptContent(t.state)
  );
  if (transcriptTabs.length === 1) {
    return transcriptTabs[0];
  }
  return undefined;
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
