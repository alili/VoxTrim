import React, { useEffect, useMemo, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  CheckCircle2,
  Copy,
  FileJson,
  FolderOpen,
  History,
  MessageCircle,
  Share2,
  Trash2,
} from 'lucide-react';
import {
  formatRecentDuration,
  formatRecentTime,
  RecentProjectItem,
} from '../engine/recentProjects';
import {
  CloudShareRecord,
  getSavedShareRecord,
  syncCommentsFromCloud,
} from '../engine/cloudSyncClient';
import {
  copyTextToClipboard,
  isTauriRuntime,
  revealPathInFileManager,
} from '../engine/tauriBridge';
import { useContextMenu, type ContextMenuItem } from './contextMenu';

interface RecentProjectsSectionProps {
  recentProjects: RecentProjectItem[];
  onOpenProjectFilePath: (filePath: string) => void;
  onRemoveRecentProject?: (filePath: string) => void;
  onClearRecentProjects?: () => void;
  onNotify?: (msg: string) => void;
  maxItems?: number;
  emptyHint?: string;
}

export const RecentProjectsSection: React.FC<RecentProjectsSectionProps> = ({
  recentProjects,
  onOpenProjectFilePath,
  onRemoveRecentProject,
  onClearRecentProjects,
  onNotify,
  maxItems = 12,
  emptyHint = '暂无近期编辑工程，导入音轨或打开 .podcraft 工程后会自动记录在这里',
}) => {
  const { openContextMenuFromEvent } = useContextMenu();

  const visibleRecentProjects = useMemo(
    () => recentProjects.slice(0, maxItems),
    [recentProjects, maxItems]
  );

  const sharedRecentMap = useMemo(() => {
    const map: Record<string, CloudShareRecord> = {};
    for (const proj of visibleRecentProjects) {
      const rec = getSavedShareRecord(proj.title);
      if (rec) {
        map[proj.filePath] = rec;
      }
    }
    return map;
  }, [visibleRecentProjects]);

  const [shareFeedbackMap, setShareFeedbackMap] = useState<
    Record<
      string,
      | { status: 'loading' }
      | { status: 'ready'; total: number; resolved: number; pending: number }
      | { status: 'error' }
    >
  >({});

  useEffect(() => {
    let cancelled = false;
    const targets = visibleRecentProjects.filter((p) => Boolean(sharedRecentMap[p.filePath]));
    if (targets.length === 0) {
      setShareFeedbackMap({});
      return;
    }

    const initial: Record<string, { status: 'loading' }> = {};
    for (const p of targets) {
      initial[p.filePath] = { status: 'loading' };
    }
    setShareFeedbackMap(initial);

    void Promise.all(
      targets.map(async (proj) => {
        try {
          const res = await syncCommentsFromCloud(proj.title);
          if (cancelled) return;
          const total = res.comments.length;
          const resolved = res.comments.filter((c) => c.resolved).length;
          setShareFeedbackMap((prev) => ({
            ...prev,
            [proj.filePath]: {
              status: 'ready',
              total,
              resolved,
              pending: total - resolved,
            },
          }));
        } catch {
          if (cancelled) return;
          setShareFeedbackMap((prev) => ({
            ...prev,
            [proj.filePath]: { status: 'error' },
          }));
        }
      })
    );

    return () => {
      cancelled = true;
    };
  }, [visibleRecentProjects, sharedRecentMap]);

  if (recentProjects.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-6 text-center space-y-2">
        <div className="w-9 h-9 rounded-xl bg-zinc-800/80 text-zinc-400 flex items-center justify-center mx-auto">
          <History className="w-4 h-4" />
        </div>
        <div className="text-xs font-medium text-zinc-300">近期编辑工程</div>
        <p className="text-[11px] text-zinc-500">{emptyHint}</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/55 p-4 space-y-3">
      <div className="flex items-center justify-between text-xs px-0.5">
        <span className="flex items-center gap-1.5 font-medium text-zinc-200">
          <History className="w-3.5 h-3.5 text-blue-400" />
          <span>近期编辑工程</span>
          <span className="text-[11px] text-zinc-500 font-normal">
            ({recentProjects.length})
          </span>
        </span>
        {onClearRecentProjects && (
          <button
            type="button"
            onClick={onClearRecentProjects}
            className="text-[11px] text-zinc-500 hover:text-zinc-300 hover:underline cursor-pointer"
          >
            清空记录
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-0.5">
        {visibleRecentProjects.map((proj) => {
          const shareRec = sharedRecentMap[proj.filePath];
          const feedbackState = shareFeedbackMap[proj.filePath];
          return (
            <div
              key={proj.filePath}
              onClick={() => onOpenProjectFilePath(proj.filePath)}
              onContextMenu={(e) => {
                const items: ContextMenuItem[] = [
                  {
                    type: 'header',
                    id: `hdr-recent-${proj.filePath}`,
                    label: `近期工程 · ${proj.title}`,
                  },
                  {
                    type: 'action',
                    id: 'recent-open',
                    label: '打开工程',
                    icon: FileJson,
                    tone: 'primary',
                    onSelect: () => onOpenProjectFilePath(proj.filePath),
                  },
                  ...(shareRec
                    ? [
                        {
                          type: 'action' as const,
                          id: 'recent-copy-share-url',
                          label: '复制分享文稿链接',
                          icon: Share2,
                          onSelect: () => {
                            void copyTextToClipboard(shareRec.shareUrl).then((ok) => {
                              if (ok) onNotify?.('已复制分享文稿链接');
                            });
                          },
                        },
                      ]
                    : []),
                  {
                    type: 'action',
                    id: 'recent-copy-path',
                    label: '复制工程路径',
                    icon: Copy,
                    onSelect: () => {
                      void copyTextToClipboard(proj.filePath).then((ok) => {
                        if (ok) onNotify?.('已复制工程文件路径');
                      });
                    },
                  },
                ];
                if (isTauriRuntime()) {
                  items.push({
                    type: 'action',
                    id: 'recent-reveal',
                    label: '在访达中显示 / 定位文件',
                    icon: FolderOpen,
                    onSelect: () => {
                      void revealPathInFileManager(proj.filePath).then((res) => {
                        if (!res.ok) onNotify?.(res.error || '定位文件失败');
                      });
                    },
                  });
                }
                if (onRemoveRecentProject || onClearRecentProjects) {
                  items.push({ type: 'separator', id: 'sep-recent-1' });
                }
                if (onRemoveRecentProject) {
                  items.push({
                    type: 'action',
                    id: 'recent-remove',
                    label: '从最近列表移除',
                    icon: Trash2,
                    tone: 'danger',
                    onSelect: async () => {
                      const ok = await requestConfirm({
                        title: '确认移除近期工程记录',
                        message: `确定要从最近列表中移除「${proj.title || proj.filePath}」吗？（不会删除磁盘原文件）`,
                      });
                      if (!ok) return;
                      onRemoveRecentProject(proj.filePath);
                    },
                  });
                }
                if (onClearRecentProjects) {
                  items.push({
                    type: 'action',
                    id: 'recent-clear-all',
                    label: '清空全部记录',
                    icon: Trash2,
                    tone: 'danger',
                    onSelect: async () => {
                      const ok = await requestConfirm({
                        title: '确认清空近期工程列表',
                        message: '确定要清空所有最近工程记录吗？（不会删除磁盘上的工程文件）',
                      });
                      if (!ok) return;
                      onClearRecentProjects();
                    },
                  });
                }
                openContextMenuFromEvent(e, items);
              }}
              className="group flex items-center justify-between p-2.5 rounded-xl bg-zinc-950/75 hover:bg-zinc-800/90 border border-zinc-800/80 hover:border-zinc-700 transition cursor-pointer text-left"
            >
              <div className="min-w-0 flex-1 pr-3">
                <div className="flex items-center gap-2">
                  <FileJson className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                  <span className="text-xs font-medium text-zinc-200 group-hover:text-white truncate">
                    {proj.title}
                  </span>
                  {typeof proj.tracksCount === 'number' && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700/60 shrink-0">
                      {proj.tracksCount} 轨
                    </span>
                  )}
                  {formatRecentDuration(proj.durationSec) && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/25 font-mono shrink-0">
                      {formatRecentDuration(proj.durationSec)}
                    </span>
                  )}
                </div>
                <p
                  className="text-[10px] text-zinc-500 truncate mt-0.5 font-mono"
                  title={proj.filePath}
                >
                  {proj.filePath}
                </p>
                {shareRec && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {!feedbackState || feedbackState.status === 'loading' ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-500/10 border border-indigo-500/25 text-[10px] text-indigo-300">
                        <Share2 className="w-2.5 h-2.5" />
                        <span>已分享文稿 · 同步反馈中…</span>
                      </span>
                    ) : feedbackState.status === 'error' ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-zinc-800/80 border border-zinc-700 text-[10px] text-zinc-400">
                        <Share2 className="w-2.5 h-2.5 text-indigo-400" />
                        <span>已分享文稿</span>
                      </span>
                    ) : feedbackState.total === 0 ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/25 text-[10px] text-blue-300">
                        <Share2 className="w-2.5 h-2.5" />
                        <span>已分享文稿 · 暂无反馈</span>
                      </span>
                    ) : feedbackState.pending === 0 ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-300">
                        <CheckCircle2 className="w-2.5 h-2.5" />
                        <span>
                          反馈已处理 ({feedbackState.resolved}/{feedbackState.total})
                        </span>
                      </span>
                    ) : (
                      <div className="inline-flex items-center gap-2 px-1.5 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-300">
                        <span className="inline-flex items-center gap-1">
                          <MessageCircle className="w-2.5 h-2.5" />
                          <span>
                            反馈进度 {feedbackState.resolved}/{feedbackState.total} ·{' '}
                            {feedbackState.pending} 条待处理
                          </span>
                        </span>
                        <span className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden shrink-0">
                          <span
                            className="block h-full rounded-full bg-amber-400 transition-all"
                            style={{
                              width: `${Math.round(
                                (feedbackState.resolved / feedbackState.total) * 100
                              )}%`,
                            }}
                          />
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[10px] text-zinc-400">
                  {formatRecentTime(proj.lastOpenedAt)}
                </span>
                <span className="text-xs text-blue-400 opacity-0 group-hover:opacity-100 transition font-medium">
                  打开 →
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
