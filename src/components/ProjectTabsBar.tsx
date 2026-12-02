import React, { useEffect, useState } from 'react';
import { Home, Pencil, Radio, X } from 'lucide-react';
import { ProjectTabSnapshot, WELCOME_TAB_ID } from '../engine/projectTabs';
import { PodcastProjectState, WorkspaceLayoutMode } from '../types/podcast';
import { getActiveShow, loadPlanningStudioState } from '../engine/planningStore';
import { PlanningStudioState, ShowProfile } from '../types/planningAndPublish';

export interface ProjectTabsBarProps {
  tabs: ProjectTabSnapshot[];
  activeTabId: string;
  currentState: {
    projectTitle: string;
    workspaceLayout?: WorkspaceLayoutMode;
    projectFilePath?: string;
    linkedPlanId?: string;
    planningSnapshot?: PodcastProjectState['planningSnapshot'];
  };
  currentIsDirty: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onRenameTab?: (tabId: string, newTitle: string) => void;
}

export interface ResolvedTabDisplay {
  title: string;
  isPlanTab: boolean;
  showLogoUrl?: string;
}

function findShowForPlanTab(
  tabState: ProjectTabsBarProps['currentState'],
  studio: PlanningStudioState
): { title?: string; coverUrl?: string; imageUrl?: string } | null {
  const shows: ShowProfile[] = studio.shows || [];
  const snapshotShowId = tabState.planningSnapshot?.showId;
  if (snapshotShowId) {
    const matched = shows.find((s) => s.id === snapshotShowId);
    if (matched) return matched;
  }
  if (tabState.linkedPlanId) {
    const plan = studio.plans.find((p) => p.id === tabState.linkedPlanId);
    if (plan?.showId) {
      const matched = shows.find((s) => s.id === plan.showId);
      if (matched) return matched;
    }
  }
  const activeShow = getActiveShow(studio);
  if (activeShow) return activeShow;
  if (studio.show?.title) {
    return { title: studio.show.title, coverUrl: studio.show.imageUrl };
  }
  return null;
}

export function resolveProjectTabDisplay(
  tabState: ProjectTabsBarProps['currentState'],
  studio: PlanningStudioState
): ResolvedTabDisplay {
  if (tabState.workspaceLayout === 'plan') {
    const matchedShow = findShowForPlanTab(tabState, studio);
    const showTitle =
      matchedShow?.title?.trim() ||
      tabState.planningSnapshot?.showTitle?.trim() ||
      '';
    return {
      title: showTitle || '节目策划',
      isPlanTab: true,
      showLogoUrl:
        matchedShow?.coverUrl?.trim() ||
        matchedShow?.imageUrl?.trim() ||
        undefined,
    };
  }
  return {
    title: tabState.projectTitle || '未命名播客工程',
    isPlanTab: false,
  };
}

function getLayoutEmoji(layout?: WorkspaceLayoutMode): string {
  switch (layout) {
    case 'plan':
      return '📋';
    case 'record':
      return '🎙️';
    case 'transcript':
      return '📝';
    case 'publish':
      return '🚀';
    default:
      return '🎛️';
  }
}

export const ProjectTabsBar: React.FC<ProjectTabsBarProps> = ({
  tabs,
  activeTabId,
  currentState,
  currentIsDirty,
  onSelectTab,
  onCloseTab,
  onRenameTab,
}) => {
  const isWelcomeActive = activeTabId === WELCOME_TAB_ID;
  const [planningStudio, setPlanningStudio] = useState<PlanningStudioState>(() =>
    loadPlanningStudioState()
  );
  const [failedLogoUrls, setFailedLogoUrls] = useState<Record<string, boolean>>({});
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitleDraft, setEditingTitleDraft] = useState('');

  const startRenameTab = (tabId: string, currentTitle: string) => {
    if (!onRenameTab) return;
    setEditingTabId(tabId);
    setEditingTitleDraft(currentTitle);
  };

  const commitRenameTab = (tabId: string, originalTitle: string) => {
    const trimmed = editingTitleDraft.trim();
    setEditingTabId(null);
    if (trimmed && trimmed !== originalTitle && onRenameTab) {
      onRenameTab(tabId, trimmed);
    }
  };

  useEffect(() => {
    const refresh = () => {
      setPlanningStudio(loadPlanningStudioState());
    };
    window.addEventListener('podcraft:planning-studio-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('podcraft:planning-studio-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  return (
    <div className="h-9 shrink-0 bg-zinc-950 border-b border-zinc-800/90 px-2 flex items-center gap-1 select-none overflow-x-auto no-scrollbar">
      {/* 常驻欢迎页 Tab */}
      <button
        type="button"
        onClick={() => onSelectTab(WELCOME_TAB_ID)}
        title="返回欢迎页（已打开的工程标签将保留）"
        className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer border ${
          isWelcomeActive
            ? 'bg-zinc-800 text-zinc-100 border-zinc-600/80 shadow-xs'
            : 'bg-transparent text-zinc-400 border-transparent hover:bg-zinc-900 hover:text-zinc-200'
        }`}
      >
        <Home className="w-3.5 h-3.5 text-blue-400 shrink-0" />
        <span>欢迎页</span>
      </button>

      {tabs.length > 0 && <div className="w-px h-4 bg-zinc-800 mx-0.5 shrink-0" />}

      {/* 已打开的工程 Tab 列表 */}
      <div className="flex items-center gap-1 min-w-0">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const tabState = isActive ? currentState : tab.state;
          const display = resolveProjectTabDisplay(tabState, planningStudio);
          const layout = tabState.workspaceLayout;
          const dirty = isActive ? currentIsDirty : tab.isDirty;
          const filePath = tabState.projectFilePath;
          const showLogoUrl =
            display.showLogoUrl && !failedLogoUrls[display.showLogoUrl]
              ? display.showLogoUrl
              : undefined;

          return (
            <div
              key={tab.id}
              onClick={() => onSelectTab(tab.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              title={
                display.isPlanTab
                  ? display.title
                  : filePath
                  ? `${display.title}\n${filePath}`
                  : display.title
              }
              className={`group h-7 pl-2.5 pr-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer border max-w-[220px] ${
                isActive
                  ? 'bg-zinc-800/95 text-zinc-100 border-blue-500/50 shadow-xs'
                  : 'bg-zinc-900/50 text-zinc-400 border-zinc-800/70 hover:bg-zinc-900 hover:text-zinc-200'
              }`}
            >
              {display.isPlanTab ? (
                showLogoUrl ? (
                  <img
                    src={showLogoUrl}
                    alt={display.title}
                    onError={() =>
                      setFailedLogoUrls((prev) => ({
                        ...prev,
                        [showLogoUrl]: true,
                      }))
                    }
                    className="w-4 h-4 rounded object-cover shrink-0 border border-zinc-700/70"
                  />
                ) : (
                  <Radio className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                )
              ) : (
                <span className="text-[11px] leading-none shrink-0">{getLayoutEmoji(layout)}</span>
              )}
              {editingTabId === tab.id ? (
                <input
                  type="text"
                  value={editingTitleDraft}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => setEditingTitleDraft(e.target.value)}
                  onBlur={() => commitRenameTab(tab.id, display.title)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      commitRenameTab(tab.id, display.title);
                    } else if (e.key === 'Escape') {
                      setEditingTabId(null);
                    }
                  }}
                  className="px-1.5 py-0.5 rounded border border-blue-500 bg-zinc-950 text-xs font-medium text-zinc-100 w-36 focus:outline-none"
                />
              ) : (
                <span
                  onDoubleClick={(e) => {
                    if (!display.isPlanTab && onRenameTab) {
                      e.stopPropagation();
                      startRenameTab(tab.id, display.title);
                    }
                  }}
                  title={!display.isPlanTab && onRenameTab ? '双击修改工程文件名' : undefined}
                  className="truncate"
                >
                  {display.title}
                </span>
              )}
              {dirty && (
                <span
                  title="有未保存修改"
                  className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                />
              )}
              {!display.isPlanTab && onRenameTab && editingTabId !== tab.id && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startRenameTab(tab.id, display.title);
                  }}
                  title="修改工程文件名"
                  className={`p-0.5 rounded hover:bg-zinc-700 text-zinc-500 hover:text-blue-300 transition cursor-pointer shrink-0 ${
                    isActive ? 'opacity-80' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <Pencil className="w-2.5 h-2.5" />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                title="关闭工程标签"
                className={`p-0.5 rounded hover:bg-zinc-700 text-zinc-500 hover:text-zinc-100 transition cursor-pointer shrink-0 ${
                  isActive ? 'opacity-90' : 'opacity-60 group-hover:opacity-100'
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
