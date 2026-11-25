import React, { useState } from 'react';
import {
  CheckCircle2,
  Mic,
  Radio,
  RefreshCw,
  Rss,
  Sparkles,
  X,
} from 'lucide-react';
import {
  PersonProfile,
  RssEpisodeItem,
  RssShowInfo,
} from '../types/planningAndPublish';
import { PERSON_ROLE_LABELS } from '../engine/planningStore';
import { runPythonSidecarFetchRss } from '../engine/tauriBridge';

export interface CreateRssShowPayload {
  rssUrl: string;
  title: string;
  description?: string;
  author?: string;
  coverUrl?: string;
  link?: string;
  language?: string;
  fetchedAt?: string;
  episodes: RssEpisodeItem[];
}

export interface CreateScratchShowPayload {
  title: string;
  subtitle?: string;
  description?: string;
  hostIds?: string[];
}

interface PlanningCreateShowModalProps {
  open: boolean;
  people: PersonProfile[];
  onClose: () => void;
  onCreateFromRss: (payload: CreateRssShowPayload) => void;
  onCreateFromScratch: (payload: CreateScratchShowPayload) => void;
  onNotify: (msg: string) => void;
}

export const PlanningCreateShowModal: React.FC<PlanningCreateShowModalProps> = ({
  open,
  people,
  onClose,
  onCreateFromRss,
  onCreateFromScratch,
  onNotify,
}) => {
  // RSS 创建状态
  const [rssUrl, setRssUrl] = useState('');
  const [useRawXml, setUseRawXml] = useState(false);
  const [rawXml, setRawXml] = useState('');
  const [rssLoading, setRssLoading] = useState(false);
  const [parsedShow, setParsedShow] = useState<RssShowInfo | null>(null);
  const [parsedEpisodes, setParsedEpisodes] = useState<RssEpisodeItem[]>([]);

  // 完全重新开始状态
  const [scratchTitle, setScratchTitle] = useState('');
  const [scratchSubtitle, setScratchSubtitle] = useState('');
  const [scratchDesc, setScratchDesc] = useState('');
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([]);

  if (!open) return null;

  const availableHosts = people.filter((p) => p.role !== 'guest');

  const handleFetchRssPreview = async () => {
    const cleanUrl = rssUrl.trim();
    const cleanXml = rawXml.trim();
    if (!useRawXml && !cleanUrl) {
      onNotify('请输入节目 RSS 订阅地址');
      return;
    }
    if (useRawXml && !cleanXml) {
      onNotify('请先粘贴 RSS XML 内容');
      return;
    }
    setRssLoading(true);
    try {
      const res = await runPythonSidecarFetchRss(
        cleanUrl,
        useRawXml ? cleanXml : undefined
      );
      if (!res.ok || !res.show) {
        onNotify(`❌ RSS 解析失败：${res.error || '未知错误'}`);
        return;
      }
      setParsedShow(res.show);
      setParsedEpisodes(res.episodes || []);
      onNotify(
        `✅ 已解析「${res.show.title}」，共 ${(res.episodes || []).length} 期过往单集`
      );
    } catch (err) {
      onNotify(
        `❌ RSS 解析失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setRssLoading(false);
    }
  };

  const handleConfirmRssCreate = () => {
    if (!parsedShow) {
      onNotify('请先点击「解析并预览」获取 RSS 节目信息');
      return;
    }
    onCreateFromRss({
      rssUrl: rssUrl.trim() || parsedShow.rssUrl || '',
      title: parsedShow.title,
      description: parsedShow.description,
      author: parsedShow.author,
      coverUrl: parsedShow.imageUrl,
      link: parsedShow.link,
      language: parsedShow.language,
      fetchedAt: parsedShow.fetchedAt,
      episodes: parsedEpisodes,
    });
    setParsedShow(null);
    setParsedEpisodes([]);
    setRssUrl('');
    setRawXml('');
  };

  const handleConfirmScratchCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scratchTitle.trim()) {
      onNotify('请输入新节目的名称');
      return;
    }
    onCreateFromScratch({
      title: scratchTitle.trim(),
      subtitle: scratchSubtitle.trim() || undefined,
      description: scratchDesc.trim() || undefined,
      hostIds: selectedHostIds,
    });
    setScratchTitle('');
    setScratchSubtitle('');
    setScratchDesc('');
    setSelectedHostIds([]);
  };

  const toggleHost = (hostId: string) => {
    setSelectedHostIds((prev) =>
      prev.includes(hostId) ? prev.filter((id) => id !== hostId) : [...prev, hostId]
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] rounded-2xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-800 bg-zinc-900/90 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-zinc-100 flex items-center gap-2">
              <Radio className="w-4 h-4 text-indigo-400" />
              <span>创建新节目</span>
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              选择通过已有播客 RSS 快速导入，或从零创建一个全新播客节目
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two side-by-side creation paths */}
        <div className="flex-1 overflow-y-auto p-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Path A: 通过 RSS 创建 */}
            <div className="p-5 rounded-2xl border border-amber-500/30 bg-zinc-900/60 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-semibold mb-2">
                      <Rss className="w-3 h-3" />
                      <span>方式一 · 导入已有节目</span>
                    </div>
                    <h3 className="text-sm font-bold text-zinc-100">通过 RSS 创建</h3>
                    <p className="text-xs text-zinc-400 mt-1">
                      自动读取节目名称、封面、简介与过往单集列表，后续 AI 选题将自动避重并引用往期内容。
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-medium text-zinc-300">
                      RSS 订阅地址
                    </label>
                    <button
                      type="button"
                      onClick={() => setUseRawXml((v) => !v)}
                      className="text-[11px] text-amber-400 hover:underline cursor-pointer"
                    >
                      {useRawXml ? '改用 URL 获取' : '或直接粘贴 RSS XML'}
                    </button>
                  </div>

                  <input
                    type="url"
                    value={rssUrl}
                    onChange={(e) => setRssUrl(e.target.value)}
                    placeholder="https://feed.xyzfm.space/... 或任意播客 RSS URL"
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                  />

                  {useRawXml && (
                    <textarea
                      rows={4}
                      value={rawXml}
                      onChange={(e) => setRawXml(e.target.value)}
                      placeholder="粘贴 <rss>...</rss> XML 内容..."
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-200 focus:outline-none focus:border-amber-500"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => void handleFetchRssPreview()}
                    disabled={rssLoading}
                    className="w-full py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${rssLoading ? 'animate-spin' : ''}`}
                    />
                    <span>{rssLoading ? '正在读取解析...' : '解析并预览节目信息'}</span>
                  </button>
                </div>

                {/* Parsed preview */}
                {parsedShow && (
                  <div className="p-3.5 rounded-xl border border-emerald-500/35 bg-zinc-950/90 space-y-2.5">
                    <div className="flex items-start gap-3">
                      {parsedShow.imageUrl ? (
                        <img
                          src={parsedShow.imageUrl}
                          alt={parsedShow.title}
                          className="w-14 h-14 rounded-lg object-cover border border-zinc-700 shrink-0"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                          <Rss className="w-6 h-6" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span className="text-xs font-bold text-zinc-100 truncate">
                            {parsedShow.title}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">
                          {parsedShow.author ? `主播：${parsedShow.author} · ` : ''}
                          共读取 {parsedEpisodes.length} 期单集
                        </div>
                        {parsedShow.description && (
                          <p className="text-[11px] text-zinc-400 line-clamp-2 mt-1">
                            {parsedShow.description}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleConfirmRssCreate}
                disabled={!parsedShow}
                className="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition cursor-pointer"
              >
                创建并进入节目工作台
              </button>
            </div>

            {/* Path B: 完全重新开始 */}
            <form
              onSubmit={handleConfirmScratchCreate}
              className="p-5 rounded-2xl border border-indigo-500/30 bg-zinc-900/60 flex flex-col justify-between gap-4"
            >
              <div className="space-y-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[11px] font-semibold mb-2">
                    <Sparkles className="w-3 h-3" />
                    <span>方式二 · 全新策划</span>
                  </div>
                  <h3 className="text-sm font-bold text-zinc-100">完全重新开始</h3>
                  <p className="text-xs text-zinc-400 mt-1">
                    设定新节目的名称、定位与默认常驻主播，立即开始第一期单集选题规划。
                  </p>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1">
                      节目名称 *
                    </label>
                    <input
                      type="text"
                      value={scratchTitle}
                      onChange={(e) => setScratchTitle(e.target.value)}
                      placeholder="例如：硬核产品茶话会"
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1">
                      一句话定位 / 副标题
                    </label>
                    <input
                      type="text"
                      value={scratchSubtitle}
                      onChange={(e) => setScratchSubtitle(e.target.value)}
                      placeholder="例如：聚焦 AI 硬件与独立开发者的深度对谈"
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1">
                      节目简介
                    </label>
                    <textarea
                      rows={3}
                      value={scratchDesc}
                      onChange={(e) => setScratchDesc(e.target.value)}
                      placeholder="节目核心风格、目标听众与更新频率..."
                      className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1.5 flex items-center gap-1.5">
                      <Mic className="w-3 h-3 text-blue-400" />
                      <span>选择默认主持人（来自全局嘉宾/主持人库，可选）</span>
                    </label>
                    {availableHosts.length === 0 ? (
                      <div className="text-[11px] text-zinc-500 px-3 py-2 rounded-xl bg-zinc-950/70 border border-zinc-800">
                        嘉宾库中暂无主持人，创建后可随时在「嘉宾库」注册并指派。
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {availableHosts.map((h) => {
                          const checked = selectedHostIds.includes(h.id);
                          return (
                            <button
                              key={h.id}
                              type="button"
                              onClick={() => toggleHost(h.id)}
                              className={`px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                                checked
                                  ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200 font-semibold'
                                  : 'bg-zinc-950 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {h.name} · {PERSON_ROLE_LABELS[h.role]}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer"
              >
                创建并进入节目工作台
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
