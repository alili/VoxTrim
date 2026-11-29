import React from 'react';
import { Home, X } from 'lucide-react';
import { ProjectTabSnapshot, WELCOME_TAB_ID } from '../engine/projectTabs';
import { WorkspaceLayoutMode } from '../types/podcast';

export interface ProjectTabsBarProps {
  tabs: ProjectTabSnapshot[];
  activeTabId: string;
  currentState: {
    projectTitle: string;
    workspaceLayout?: WorkspaceLayoutMode;
    projectFilePath?: string;
  };
  currentIsDirty: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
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
}) => {
  const isWelcomeActive = activeTabId === WELCOME_TAB_ID;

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
          const title = isActive
            ? currentState.projectTitle || '未命名播客工程'
            : tab.state.projectTitle || '未命名播客工程';
          const layout = isActive ? currentState.workspaceLayout : tab.state.workspaceLayout;
          const dirty = isActive ? currentIsDirty : tab.isDirty;
          const filePath = isActive ? currentState.projectFilePath : tab.state.projectFilePath;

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
              title={filePath ? `${title}\n${filePath}` : title}
              className={`group h-7 pl-2.5 pr-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer border max-w-[220px] ${
                isActive
                  ? 'bg-zinc-800/95 text-zinc-100 border-blue-500/50 shadow-xs'
                  : 'bg-zinc-900/50 text-zinc-400 border-zinc-800/70 hover:bg-zinc-900 hover:text-zinc-200'
              }`}
            >
              <span className="text-[11px] leading-none shrink-0">{getLayoutEmoji(layout)}</span>
              <span className="truncate">{title}</span>
              {dirty && (
                <span
                  title="有未保存修改"
                  className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                />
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
