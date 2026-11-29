import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileText,
  Plus,
  Radio,
  Rss,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { EpisodePlan, ShowProfile } from '../types/planningAndPublish';

interface PlanningShowSelectorProps {
  shows: ShowProfile[];
  activeShowId: string | null;
  plans: EpisodePlan[];
  onSelectShow: (showId: string) => void;
  onOpenCreateShow: () => void;
  onDeleteShow: (showId: string) => void;
}

export const PlanningShowSelector: React.FC<PlanningShowSelectorProps> = ({
  shows,
  activeShowId,
  plans,
  onSelectShow,
  onOpenCreateShow,
  onDeleteShow,
}) => {
  const [pendingDeleteShowId, setPendingDeleteShowId] = useState<string | null>(null);

  const pendingDeleteShow = pendingDeleteShowId
    ? shows.find((s) => s.id === pendingDeleteShowId) ?? null
    : null;
  const pendingDeletePlanCount = pendingDeleteShow
    ? plans.filter((p) => p.showId === pendingDeleteShow.id).length
    : 0;

  useEffect(() => {
    if (!pendingDeleteShow) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingDeleteShowId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pendingDeleteShow]);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-zinc-100 flex items-center gap-2">
            <Radio className="w-5 h-5 text-indigo-400" />
            <span>选择节目工作台</span>
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            选择要进入策划的播客节目，或新建一个节目（支持通过 RSS 导入或从零开始）。
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenCreateShow}
          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>创建节目</span>
        </button>
      </div>

      {shows.length === 0 ? (
        <div className="p-10 rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 mx-auto">
            <Radio className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-bold text-zinc-100">还没有播客节目</div>
            <p className="text-xs text-zinc-400 max-w-md mx-auto">
              你可以输入已有播客的 RSS 链接自动导入节目与往期单集，也可以从零开始创建一个全新播客节目。
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCreateShow}
            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>立即创建第一个节目</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {shows.map((show) => {
            const isActive = show.id === activeShowId;
            const showPlanCount = plans.filter((p) => p.showId === show.id).length;
            const isRssLinked = Boolean(show.rssUrl || show.source === 'rss');

            return (
              <div
                key={show.id}
                onClick={() => onSelectShow(show.id)}
                className={`group p-4 rounded-2xl border transition flex flex-col justify-between gap-4 cursor-pointer ${
                  isActive
                    ? 'border-indigo-500 bg-indigo-500/10 shadow-sm'
                    : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 hover:bg-zinc-900'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      {show.coverUrl ? (
                        <img
                          src={show.coverUrl}
                          alt={show.title}
                          className="w-12 h-12 rounded-xl object-cover border border-zinc-700 shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                          <Radio className="w-5 h-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-zinc-100 truncate">
                          {show.title}
                        </div>
                        {show.subtitle && (
                          <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {show.subtitle}
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDeleteShowId(show.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-1 text-zinc-500 hover:text-rose-400 transition cursor-pointer"
                      title="删除节目"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {show.description && (
                    <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                      {show.description}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isRssLinked ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300 font-medium">
                        <Rss className="w-2.5 h-2.5" />
                        <span>已关联 RSS</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] text-indigo-300 font-medium">
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>全新创建</span>
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-800 text-[10px] text-zinc-300">
                      <FileText className="w-2.5 h-2.5" />
                      <span>{showPlanCount} 期策划</span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-zinc-800 text-[10px] text-zinc-400">
                      {show.pastEpisodes.length} 期往期
                    </span>
                  </div>
                </div>

                <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between">
                  <span className="text-[11px] text-zinc-400">
                    {isActive ? '当前工作台' : '点击进入策划'}
                  </span>
                  <span
                    className={`px-3 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 ${
                      isActive
                        ? 'bg-indigo-600 text-white'
                        : 'bg-zinc-800 group-hover:bg-indigo-600 text-zinc-200 group-hover:text-white transition'
                    }`}
                  >
                    {isActive ? (
                      <>
                        <Check className="w-3 h-3" />
                        <span>进入策划</span>
                      </>
                    ) : (
                      <>
                        <span>设为当前</span>
                        <ArrowRight className="w-3 h-3" />
                      </>
                    )}
                  </span>
                </div>
              </div>
            );
          })}

          {/* 创建新节目快捷卡片 */}
          <button
            type="button"
            onClick={onOpenCreateShow}
            className="p-5 rounded-2xl border border-dashed border-zinc-700 hover:border-indigo-500/60 bg-zinc-900/30 hover:bg-indigo-500/5 transition flex flex-col items-center justify-center gap-2.5 min-h-[180px] cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Plus className="w-5 h-5" />
            </div>
            <div className="text-xs font-bold text-zinc-200">创建新节目</div>
            <div className="text-[11px] text-zinc-400 text-center">
              通过 RSS 导入或从零开始
            </div>
          </button>
        </div>
      )}

      {pendingDeleteShow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setPendingDeleteShowId(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-show-dialog-title"
            className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <h2
                  id="delete-show-dialog-title"
                  className="text-sm font-bold text-zinc-100"
                >
                  确认删除节目
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPendingDeleteShowId(null)}
                className="p-1 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                aria-label="关闭"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-2.5 text-xs text-zinc-300 leading-relaxed">
              <p>
                确定要删除节目
                <span className="font-semibold text-zinc-100">
                  「{pendingDeleteShow.title || '未命名'}」
                </span>
                吗？
              </p>
              <p className="text-zinc-400">
                {pendingDeletePlanCount > 0
                  ? `该节目下包含 ${pendingDeletePlanCount} 期策划单，删除节目将同时删除这些策划单，且操作不可恢复。`
                  : '删除后将移除该节目的配置与往期记录，且操作不可恢复。'}
              </p>
            </div>

            <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteShowId(null)}
                className="px-3.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = pendingDeleteShow.id;
                  setPendingDeleteShowId(null);
                  onDeleteShow(targetId);
                }}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white transition cursor-pointer"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
