import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Filter,
  ListTree,
  MessageSquarePlus,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Type,
  Check,
  X,
} from 'lucide-react';
import {
  createShareComment,
  fetchSharedDocument,
  toggleShareCommentResolved,
} from '../api/client';
import {
  ShareCommentItem,
  SharedDocumentPayload,
  SharedParagraph,
  ShareNoteType,
} from '../types/cloud';

interface ShareReviewPageProps {
  shareId: string;
  onNavigateHome: () => void;
}

const NOTE_TYPE_META: Record<
  ShareNoteType,
  { label: string; badgeClass: string; icon: React.ReactNode }
> = {
  comment: {
    label: '一般备注',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200',
    icon: <MessageSquarePlus className="w-3 h-3" />,
  },
  cut: {
    label: '建议删减',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: <Scissors className="w-3 h-3" />,
  },
  typo: {
    label: '错字修正',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    icon: <Type className="w-3 h-3" />,
  },
  highlight: {
    label: '保留金句',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: <Sparkles className="w-3 h-3" />,
  },
};

const AUTHOR_COLORS = ['#0284c7', '#7c3aed', '#059669', '#d97706', '#e11d48'];

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ShareReviewPage: React.FC<ShareReviewPageProps> = ({ shareId, onNavigateHome }) => {
  const [doc, setDoc] = useState<SharedDocumentPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<string>('all');
  const [commentFilter, setCommentFilter] = useState<'all' | 'open' | 'resolved'>('all');

  const [authorName, setAuthorName] = useState<string>(() => {
    try {
      return localStorage.getItem('tapwave_reviewer_name') || '';
    } catch {
      return '';
    }
  });
  const [authorColor] = useState<string>(
    () => AUTHOR_COLORS[Math.floor(Math.random() * AUTHOR_COLORS.length)]
  );

  // 正在添加备注的目标段落
  const [draftTarget, setDraftTarget] = useState<{
    paragraph: SharedParagraph;
    quote: string;
  } | null>(null);
  const [draftNoteType, setDraftNoteType] = useState<ShareNoteType>('comment');
  const [draftContent, setDraftContent] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadDoc = async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await fetchSharedDocument(shareId);
      setDoc(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载文稿失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadDoc(false);
  }, [shareId]);

  const commentsByParagraph = useMemo(() => {
    const map = new Map<string, ShareCommentItem[]>();
    if (!doc) return map;
    for (const c of doc.comments) {
      const list = map.get(c.targetParagraphId) || [];
      list.push(c);
      map.set(c.targetParagraphId, list);
    }
    return map;
  }, [doc]);

  const filteredComments = useMemo(() => {
    if (!doc) return [];
    return doc.comments.filter((c) => {
      if (commentFilter === 'open') return !c.resolved;
      if (commentFilter === 'resolved') return c.resolved;
      return true;
    });
  }, [doc, commentFilter]);

  const handleOpenDraft = (paragraph: SharedParagraph) => {
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString().trim() : '';
    const fallbackQuote = paragraph.spans.map((s) => s.text).join('').slice(0, 60);
    setDraftTarget({
      paragraph,
      quote: selectedText || fallbackQuote,
    });
    setDraftNoteType('comment');
    setDraftContent('');
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTarget || !draftContent.trim()) return;
    const finalName = authorName.trim() || '协作成员';
    try {
      localStorage.setItem('tapwave_reviewer_name', finalName);
    } catch {
      // ignore
    }
    setSubmitting(true);
    try {
      const created = await createShareComment(shareId, {
        authorName: finalName,
        authorColor,
        noteType: draftNoteType,
        targetParagraphId: draftTarget.paragraph.id,
        targetQuote: draftTarget.quote,
        startSec: draftTarget.paragraph.startSec,
        endSec: draftTarget.paragraph.endSec,
        content: draftContent.trim(),
      });
      setDoc((prev) =>
        prev ? { ...prev, comments: [created, ...prev.comments] } : prev
      );
      setDraftTarget(null);
      setDraftContent('');
    } catch (err) {
      alert(err instanceof Error ? err.message : '提交备注失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleResolve = async (comment: ShareCommentItem) => {
    try {
      await toggleShareCommentResolved(shareId, comment.id, !comment.resolved);
      setDoc((prev) =>
        prev
          ? {
              ...prev,
              comments: prev.comments.map((c) =>
                c.id === comment.id ? { ...c, resolved: !c.resolved } : c
              ),
            }
          : prev
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : '更新状态失败');
    }
  };

  const scrollToElement = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-indigo-400');
      setTimeout(() => {
        el.classList.remove('ring-2', 'ring-indigo-400');
      }, 1500);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center space-y-3">
          <RefreshCw className="w-7 h-7 animate-spin text-indigo-600 mx-auto" />
          <p className="text-sm text-slate-500">正在加载云端播客文稿...</p>
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 text-center shadow-sm">
          <p className="text-base font-semibold text-slate-800 mb-2">无法打开分享文稿</p>
          <p className="text-sm text-slate-500 mb-5">{error || '文稿不存在'}</p>
          <button
            onClick={onNavigateHome}
            className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
          >
            返回首页
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* 顶部栏 */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200 px-4 lg:px-6 py-3">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={onNavigateHome}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              title="返回首页"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900 truncate">{doc.title}</h1>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium shrink-0">
                  文稿协同模式
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5">
                <span className="flex items-center gap-1">
                  <Clock className="w-3 h-3" /> {formatSec(doc.totalDurationSec)}
                </span>
                <span>{doc.wordCount} 字</span>
                <span>{doc.comments.length} 条备注</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索文稿关键词..."
                className="pl-8 pr-3 py-1.5 text-xs bg-slate-100 border border-transparent focus:border-indigo-400 focus:bg-white rounded-lg outline-none w-44"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-100 rounded-lg px-2 py-1">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={speakerFilter}
                onChange={(e) => setSpeakerFilter(e.target.value)}
                className="text-xs bg-transparent outline-none text-slate-700"
              >
                <option value="all">全部说话人</option>
                {doc.speakers.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={() => void loadDoc(true)}
              disabled={refreshing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              刷新备注
            </button>
          </div>
        </div>
      </header>

      {/* 主体三栏布局 */}
      <div className="flex-1 max-w-[1440px] w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 p-4 lg:p-6">
        {/* 左侧章节大纲 */}
        <aside className="hidden lg:block lg:col-span-3">
          <div className="sticky top-20 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs max-h-[calc(100vh-6rem)] overflow-y-auto">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
              <ListTree className="w-3.5 h-3.5" />
              章节大纲 ({doc.sections.length})
            </div>
            <nav className="space-y-1">
              {doc.sections.map((sec, idx) => (
                <button
                  key={sec.id}
                  onClick={() => scrollToElement(`sec-${sec.id}`)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-slate-50 transition group"
                >
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-0.5">
                    <span>第 {idx + 1} 节</span>
                    <span className="font-mono">{formatSec(sec.startSec)}</span>
                  </div>
                  <div className="text-sm font-medium text-slate-800 group-hover:text-indigo-600 line-clamp-2">
                    {sec.title}
                  </div>
                </button>
              ))}
            </nav>
          </div>
        </aside>

        {/* 中间文稿正文 */}
        <main className="lg:col-span-6 space-y-6">
          <div className="bg-indigo-50/70 border border-indigo-100 rounded-xl px-4 py-2.5 text-xs text-indigo-800 flex items-center justify-between">
            <span>提示：划选文稿文字或点击段落右侧「添加备注」，提交后剪辑师可在桌面端一键同步。</span>
          </div>

          {doc.sections.map((sec) => (
            <section
              key={sec.id}
              id={`sec-${sec.id}`}
              className="bg-white rounded-2xl border border-slate-200 p-5 lg:p-7 shadow-xs space-y-5"
            >
              <div className="border-b border-slate-100 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-slate-900">{sec.title}</h2>
                  <span className="text-xs font-mono text-slate-400 shrink-0">
                    {formatSec(sec.startSec)} - {formatSec(sec.endSec)}
                  </span>
                </div>
                {sec.summary && (
                  <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">{sec.summary}</p>
                )}
              </div>

              <div className="space-y-4">
                {sec.paragraphs.map((para) => {
                  const fullText = para.spans.map((s) => s.text).join('');
                  if (
                    searchQuery.trim() &&
                    !fullText.toLowerCase().includes(searchQuery.trim().toLowerCase())
                  ) {
                    return null;
                  }
                  if (
                    speakerFilter !== 'all' &&
                    !para.spans.some((s) => s.speakerId === speakerFilter)
                  ) {
                    return null;
                  }

                  const paraComments = commentsByParagraph.get(para.id) || [];
                  const primarySpeaker = para.spans[0];

                  return (
                    <div
                      key={para.id}
                      id={`para-${para.id}`}
                      className="group relative rounded-xl p-3 -mx-3 hover:bg-slate-50/90 transition"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                          {primarySpeaker && (
                            <span
                              className="inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-md"
                              style={{
                                backgroundColor: `${primarySpeaker.speakerColor}18`,
                                color: primarySpeaker.speakerColor,
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ backgroundColor: primarySpeaker.speakerColor }}
                              />
                              {primarySpeaker.speakerName}
                            </span>
                          )}
                          <span className="text-[11px] font-mono text-slate-400">
                            {formatSec(para.startSec)}
                          </span>
                          {paraComments.length > 0 && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-medium">
                              {paraComments.length} 条备注
                            </span>
                          )}
                        </div>

                        <button
                          onClick={() => handleOpenDraft(para)}
                          className="opacity-80 lg:opacity-0 group-hover:opacity-100 transition flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg"
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" />
                          添加备注
                        </button>
                      </div>

                      <p className="text-[15px] leading-7 text-slate-800 select-text">
                        {para.spans.map((span) => (
                          <span
                            key={span.id}
                            className={span.isFiller ? 'text-slate-400 underline decoration-dotted' : ''}
                          >
                            {span.text}
                          </span>
                        ))}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </main>

        {/* 右侧备注协同面板 */}
        <aside className="lg:col-span-3">
          <div className="sticky top-20 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col max-h-[calc(100vh-6rem)]">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-slate-900">
                协同备注 ({filteredComments.length})
              </h3>
              <div className="flex items-center gap-1 text-[11px] bg-slate-100 p-0.5 rounded-lg">
                {(['all', 'open', 'resolved'] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setCommentFilter(tab)}
                    className={`px-2 py-0.5 rounded-md font-medium ${
                      commentFilter === tab
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {tab === 'all' ? '全部' : tab === 'open' ? '待处理' : '已解决'}
                  </button>
                ))}
              </div>
            </div>

            {/* 新建备注表单 */}
            {draftTarget && (
              <form
                onSubmit={handleSubmitComment}
                className="mb-4 p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-indigo-900">
                    新增备注 · {formatSec(draftTarget.paragraph.startSec)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraftTarget(null)}
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {draftTarget.quote && (
                  <div className="text-xs text-slate-600 bg-white/80 rounded-lg px-2.5 py-1.5 border border-indigo-100 line-clamp-2 italic">
                    “{draftTarget.quote}”
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5">
                  {(Object.keys(NOTE_TYPE_META) as ShareNoteType[]).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setDraftNoteType(type)}
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition ${
                        draftNoteType === type
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {NOTE_TYPE_META[type].icon}
                      {NOTE_TYPE_META[type].label}
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  value={authorName}
                  onChange={(e) => setAuthorName(e.target.value)}
                  placeholder="你的署名（如：嘉宾张三 / 制作人）"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-indigo-400"
                />

                <textarea
                  rows={3}
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  placeholder="写下你的修改建议、删减意见或备注..."
                  required
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-indigo-400 resize-none"
                />

                <button
                  type="submit"
                  disabled={submitting || !draftContent.trim()}
                  className="w-full py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submitting ? '提交中...' : '提交备注并同步'}
                </button>
              </form>
            )}

            {/* 备注列表 */}
            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {filteredComments.length === 0 ? (
                <div className="text-center py-10 text-xs text-slate-400">
                  暂无备注，点击文稿段落即可添加
                </div>
              ) : (
                filteredComments.map((cmt) => {
                  const meta = NOTE_TYPE_META[cmt.noteType] || NOTE_TYPE_META.comment;
                  return (
                    <div
                      key={cmt.id}
                      onClick={() => scrollToElement(`para-${cmt.targetParagraphId}`)}
                      className={`p-3 rounded-xl border cursor-pointer transition ${
                        cmt.resolved
                          ? 'bg-slate-50 border-slate-200 opacity-70'
                          : 'bg-white border-slate-200 hover:border-indigo-300 shadow-2xs'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-5 h-5 rounded-full text-[10px] font-bold text-white flex items-center justify-center shrink-0"
                            style={{ backgroundColor: cmt.authorColor }}
                          >
                            {cmt.authorAvatar}
                          </span>
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {cmt.authorName}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                            {cmt.source === 'desktop' ? '剪辑端' : '网页端'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleResolve(cmt);
                          }}
                          className={`p-1 rounded-md text-xs ${
                            cmt.resolved
                              ? 'text-emerald-600 bg-emerald-50'
                              : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={cmt.resolved ? '重新打开' : '标记已解决'}
                        >
                          {cmt.resolved ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 mb-1.5">
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border font-medium ${meta.badgeClass}`}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {formatSec(cmt.startSec)}
                        </span>
                      </div>

                      {cmt.targetQuote && (
                        <div className="text-[11px] text-slate-500 bg-slate-50 rounded px-2 py-1 mb-1.5 line-clamp-2 border-l-2 border-slate-300">
                          {cmt.targetQuote}
                        </div>
                      )}

                      <p
                        className={`text-xs text-slate-700 leading-relaxed ${
                          cmt.resolved ? 'line-through' : ''
                        }`}
                      >
                        {cmt.content}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
