import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Highlighter,
  ListTree,
  Lock,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Quote,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Type,
  Check,
  X,
} from 'lucide-react';
import {
  LightContextMenuProvider,
  useLightContextMenu,
  type LightContextMenuItem,
} from './LightContextMenu';
import {
  ApiRequestError,
  createShareComment,
  fetchSharedDocument,
  setStoredUserToken,
  toggleShareCommentResolved,
  userLogin,
  verifySharePassword,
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

const CLOUD_MARK_COLORS = [
  { id: 'sky', label: '蓝线标注', color: '#0ea5e9', style: 'underline' as const },
  { id: 'emerald', label: '绿线标注', color: '#10b981', style: 'underline' as const },
  { id: 'purple', label: '紫线标注', color: '#a855f7', style: 'underline' as const },
  { id: 'rose', label: '红线标注', color: '#f43f5e', style: 'underline' as const },
] as const;

function renderSpanTextWithCloudComments(
  text: string,
  baseClass: string,
  baseStyle: React.CSSProperties | undefined,
  baseTitle: string | undefined,
  openComments: ShareCommentItem[]
): React.ReactNode {
  if (!text || openComments.length === 0) {
    return (
      <span className={baseClass} style={baseStyle} title={baseTitle}>
        {text}
      </span>
    );
  }

  // 在当前 span 文本中匹配第一条命中的云端未解决标注（按出现位置拆分渲染）
  let matchedComment: ShareCommentItem | null = null;
  let matchIdx = -1;
  for (const cmt of openComments) {
    const quote = (cmt.targetQuote || '').trim();
    if (!quote) continue;
    const idx = text.indexOf(quote);
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx;
      matchedComment = cmt;
    }
  }

  if (!matchedComment || matchIdx === -1) {
    return (
      <span className={baseClass} style={baseStyle} title={baseTitle}>
        {text}
      </span>
    );
  }

  const quote = matchedComment.targetQuote.trim();
  const before = text.slice(0, matchIdx);
  const hit = text.slice(matchIdx, matchIdx + quote.length);
  const after = text.slice(matchIdx + quote.length);

  const cmtColor = matchedComment.authorColor || '#0ea5e9';
  let hitClass = baseClass;
  let hitStyle: React.CSSProperties | undefined = baseStyle;

  if (matchedComment.noteType === 'cut') {
    hitClass = 'bg-rose-50 text-rose-700 line-through decoration-rose-500 px-0.5 rounded';
    hitStyle = undefined;
  } else if (matchedComment.noteType === 'highlight') {
    hitClass = 'bg-amber-50 text-amber-950 underline decoration-amber-400 underline-offset-4 px-0.5 rounded';
    hitStyle = undefined;
  } else if (matchedComment.noteType === 'typo') {
    hitClass = 'bg-amber-50/80 text-amber-900 underline decoration-wavy decoration-amber-500 underline-offset-4 px-0.5 rounded';
    hitStyle = undefined;
  } else if (matchedComment.content.startsWith('[荧光高亮]')) {
    hitClass = 'px-0.5 rounded';
    hitStyle = {
      backgroundColor: `${cmtColor}33`,
      borderBottom: `2px solid ${cmtColor}`,
    };
  } else {
    hitClass = 'underline underline-offset-4 px-0.5 rounded';
    hitStyle = {
      textDecorationColor: cmtColor,
      backgroundColor: `${cmtColor}18`,
    };
  }

  const hitTitle = `${matchedComment.authorName || '协作成员'}：${matchedComment.content}`;

  return (
    <>
      {before && (
        <span className={baseClass} style={baseStyle} title={baseTitle}>
          {before}
        </span>
      )}
      <span className={hitClass} style={hitStyle} title={hitTitle}>
        {hit}
      </span>
      {after && renderSpanTextWithCloudComments(after, baseClass, baseStyle, baseTitle, openComments)}
    </>
  );
}

export const ShareReviewPage: React.FC<ShareReviewPageProps> = (props) => (
  <LightContextMenuProvider>
    <ShareReviewPageInner {...props} />
  </LightContextMenuProvider>
);

const ShareReviewPageInner: React.FC<ShareReviewPageProps> = ({ shareId, onNavigateHome }) => {
  const { openContextMenuFromEvent } = useLightContextMenu();
  const draftTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [doc, setDoc] = useState<SharedDocumentPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [commentFilter, setCommentFilter] = useState<'all' | 'open' | 'resolved'>('all');
  // 默认隐藏口水词，并默认同步显示已有剪辑状态
  const [hideFillerWords, setHideFillerWords] = useState(true);
  const [showEditedMarks, setShowEditedMarks] = useState(true);

  // 登录模式 / 密码模式访问控制状态
  const [authGate, setAuthGate] = useState<{ mode: 'login' | 'password'; title: string } | null>(null);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [sharePassword, setSharePassword] = useState('');
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateSubmitting, setGateSubmitting] = useState(false);

  // 划词浮动标注条状态
  const [selectionToolbar, setSelectionToolbar] = useState<{
    paragraph: SharedParagraph;
    quote: string;
    x: number;
    y: number;
  } | null>(null);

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
    setGateError(null);
    try {
      const data = await fetchSharedDocument(shareId);
      setDoc(data);
      setAuthGate(null);
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.code === 'SHARE_AUTH_REQUIRED' || err.code === 'SHARE_PASSWORD_REQUIRED')
      ) {
        setAuthGate({
          mode: err.code === 'SHARE_AUTH_REQUIRED' ? 'login' : 'password',
          title: err.title || '受保护的播客文稿',
        });
        setDoc(null);
      } else {
        setError(err instanceof Error ? err.message : '加载文稿失败');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginEmail.trim() || !loginPassword) return;
    setGateSubmitting(true);
    setGateError(null);
    try {
      const res = await userLogin(loginEmail.trim(), loginPassword);
      if (res.user?.nickname && !authorName) {
        setAuthorName(res.user.nickname);
      }
      await loadDoc(false);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : '登录失败，请检查邮箱与密码');
    } finally {
      setGateSubmitting(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sharePassword.trim()) return;
    setGateSubmitting(true);
    setGateError(null);
    try {
      await verifySharePassword(shareId, sharePassword.trim());
      await loadDoc(false);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : '访问密码错误');
    } finally {
      setGateSubmitting(false);
    }
  };

  useEffect(() => {
    void loadDoc(false);
  }, [shareId]);

  useEffect(() => {
    const clearToolbarOnOutside = () => {
      const sel = window.getSelection();
      if (!sel || !sel.toString().trim()) {
        setSelectionToolbar(null);
      }
    };
    document.addEventListener('selectionchange', clearToolbarOnOutside);
    return () => document.removeEventListener('selectionchange', clearToolbarOnOutside);
  }, []);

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

  const copyText = (text: string) => {
    if (!text) return;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  };

  const handleParagraphMouseUp = (paragraph: SharedParagraph) => {
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString().trim() : '';
    if (!selectedText || !sel || sel.rangeCount === 0) {
      setSelectionToolbar(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionToolbar(null);
      return;
    }
    setSelectionToolbar({
      paragraph,
      quote: selectedText.slice(0, 200),
      x: Math.min(window.innerWidth - 180, Math.max(180, rect.left + rect.width / 2)),
      y: Math.max(64, rect.top - 10),
    });
  };

  const handleOpenDraft = (
    paragraph: SharedParagraph,
    presetType: ShareNoteType = 'comment',
    presetQuote?: string
  ) => {
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString().trim() : '';
    const fallbackQuote = paragraph.spans
      .filter((s) => !(hideFillerWords && s.isFiller))
      .map((s) => s.text)
      .join('')
      .slice(0, 60);
    setDraftTarget({
      paragraph,
      quote: presetQuote ?? (selectedText || fallbackQuote),
    });
    setDraftNoteType(presetType);
    setDraftContent('');
    setSelectionToolbar(null);
    setTimeout(() => {
      draftTextareaRef.current?.focus();
    }, 30);
  };

  const [quickMarking, setQuickMarking] = useState(false);

  const handleQuickColorMark = async (
    paragraph: SharedParagraph,
    quote: string,
    opts: { noteType: ShareNoteType; color: string; label: string }
  ) => {
    const cleanQuote = quote.trim();
    if (!cleanQuote || quickMarking) return;
    const finalName = authorName.trim() || '网页协作者';
    try {
      localStorage.setItem('tapwave_reviewer_name', finalName);
    } catch {
      // ignore
    }
    setQuickMarking(true);
    setSelectionToolbar(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    try {
      const created = await createShareComment(shareId, {
        authorName: finalName,
        authorColor: opts.color,
        noteType: opts.noteType,
        targetParagraphId: paragraph.id,
        targetQuote: cleanQuote,
        startSec: paragraph.startSec,
        endSec: paragraph.endSec,
        content: `[${opts.label}]`,
      });
      setDoc((prev) =>
        prev ? { ...prev, comments: [created, ...prev.comments] } : prev
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : '添加颜色划线标注失败');
    } finally {
      setQuickMarking(false);
    }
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

  if (authGate) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              {authGate.mode === 'login' ? <LogIn className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <p className="text-base font-bold text-slate-900 truncate">{authGate.title}</p>
              <p className="text-xs text-slate-500">
                {authGate.mode === 'login'
                  ? '该文稿已启用登录模式，请使用声裁账号登录后查看'
                  : '该文稿已启用密码保护，请输入访问密码解锁'}
              </p>
            </div>
          </div>

          {gateError && (
            <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {gateError}
            </div>
          )}

          {authGate.mode === 'login' ? (
            <form onSubmit={handleLoginSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">账号邮箱</label>
                <input
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="请输入注册邮箱"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">登录密码</label>
                <input
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="请输入密码"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="px-3 py-2 rounded-lg text-xs text-slate-500 hover:bg-slate-100"
                >
                  返回首页
                </button>
                <button
                  type="submit"
                  disabled={gateSubmitting}
                  className="px-5 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {gateSubmitting ? '登录中...' : '登录并打开文稿'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handlePasswordSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">访问密码</label>
                <input
                  type="password"
                  required
                  autoFocus
                  value={sharePassword}
                  onChange={(e) => setSharePassword(e.target.value)}
                  placeholder="请输入分享者提供的访问密码"
                  className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={onNavigateHome}
                  className="px-3 py-2 rounded-lg text-xs text-slate-500 hover:bg-slate-100"
                >
                  返回首页
                </button>
                <button
                  type="submit"
                  disabled={gateSubmitting}
                  className="px-5 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {gateSubmitting ? '验证中...' : '解锁文稿'}
                </button>
              </div>
            </form>
          )}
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

            <button
              type="button"
              onClick={() => setHideFillerWords((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition ${
                hideFillerWords
                  ? 'border-amber-200 bg-amber-50 text-amber-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title={hideFillerWords ? '当前已隐藏口水词，点击显示' : '点击隐藏口水词'}
            >
              {hideFillerWords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{hideFillerWords ? '已隐藏口水词' : '显示口水词'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowEditedMarks((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition ${
                showEditedMarks
                  ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title={showEditedMarks ? '当前同步显示已有剪辑标记，点击隐藏已剪除内容' : '点击对照显示已有剪辑标记'}
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>{showEditedMarks ? '同步已有剪辑' : '隐藏已剪除'}</span>
            </button>

            {doc.accessMode === 'login' && (
              <button
                type="button"
                onClick={() => {
                  setStoredUserToken(null);
                  void loadDoc(false);
                }}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 hover:bg-slate-50"
                title="退出当前声裁账号"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出登录</span>
              </button>
            )}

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
                  onContextMenu={(e) => {
                    const items: LightContextMenuItem[] = [
                      {
                        type: 'header',
                        id: `hdr-csec-${sec.id}`,
                        label: `第 ${idx + 1} 节 · ${sec.title}`,
                        meta: formatSec(sec.startSec),
                      },
                      {
                        type: 'action',
                        id: 'csec-jump',
                        label: '跳转到该章节',
                        icon: ListTree,
                        tone: 'primary',
                        onSelect: () => scrollToElement(`sec-${sec.id}`),
                      },
                      {
                        type: 'action',
                        id: 'csec-copy',
                        label: '复制章节标题与时间码',
                        icon: Copy,
                        onSelect: () => copyText(`${formatSec(sec.startSec)} ${sec.title}`),
                      },
                    ];
                    openContextMenuFromEvent(e, items);
                  }}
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
            <span>提示：划选文稿文字、点击段落右侧「添加备注」，或在段落/章节/备注上点击右键，提交后剪辑师可在桌面端一键同步。</span>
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

                  const paraComments = commentsByParagraph.get(para.id) || [];
                  const openParaComments = paraComments.filter((c) => !c.resolved);
                  const primarySpeaker = para.spans[0];

                  return (
                    <div
                      key={para.id}
                      id={`para-${para.id}`}
                      data-custom-context-menu="true"
                      onContextMenu={(e) => {
                        const selText = window.getSelection()?.toString().trim() || '';
                        const targetText = selText || fullText;
                        const speakerName = primarySpeaker?.speakerName || '发言人';
                        const items: LightContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-cpara-${para.id}`,
                            label: `${selText ? '选中文本' : '当前段落'} · ${speakerName}`,
                            meta: formatSec(para.startSec),
                          },
                          {
                            type: 'action',
                            id: 'cpara-comment',
                            label: '添加一般备注…',
                            icon: MessageSquarePlus,
                            tone: 'primary',
                            onSelect: () => handleOpenDraft(para, 'comment', targetText.slice(0, 120)),
                          },
                          {
                            type: 'action',
                            id: 'cpara-cut',
                            label: '标记「建议删减」…',
                            icon: Scissors,
                            tone: 'rose',
                            onSelect: () => handleOpenDraft(para, 'cut', targetText.slice(0, 120)),
                          },
                          {
                            type: 'action',
                            id: 'cpara-typo',
                            label: '标记「错字修正」…',
                            icon: Type,
                            tone: 'amber',
                            onSelect: () => handleOpenDraft(para, 'typo', targetText.slice(0, 120)),
                          },
                          {
                            type: 'action',
                            id: 'cpara-hl',
                            label: '标记「保留金句」…',
                            icon: Sparkles,
                            tone: 'emerald',
                            onSelect: () => handleOpenDraft(para, 'highlight', targetText.slice(0, 120)),
                          },
                          { type: 'separator', id: 'sep-cpara-1' },
                          {
                            type: 'action',
                            id: 'cpara-copy',
                            label: selText ? '复制选中文本' : '复制本段内容',
                            icon: Copy,
                            onSelect: () => copyText(targetText),
                          },
                          {
                            type: 'action',
                            id: 'cpara-copy-quote',
                            label: '复制带时间码引文',
                            icon: Quote,
                            onSelect: () =>
                              copyText(`[${formatSec(para.startSec)}] ${speakerName}：${targetText}`),
                          },
                        ];
                        openContextMenuFromEvent(e, items);
                      }}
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

                      <p
                        onMouseUp={() => handleParagraphMouseUp(para)}
                        className="text-[15px] leading-7 text-slate-800 select-text"
                      >
                        {para.spans.map((span) => {
                          if (hideFillerWords && span.isFiller) {
                            return null;
                          }
                          const isConfirmedDeleted =
                            Boolean(span.deleted) ||
                            (span.proofreadStatus === 'confirmed' && span.proofreadKind === 'delete');
                          if (isConfirmedDeleted && !showEditedMarks) {
                            return null;
                          }

                          let spanClass = '';
                          let spanStyle: React.CSSProperties | undefined;
                          let spanTitle: string | undefined;

                          const noteSuffix = span.proofreadNote ? `：${span.proofreadNote}` : '';
                          if (isConfirmedDeleted) {
                            spanClass =
                              'line-through decoration-rose-500 bg-slate-100 text-slate-400 px-0.5 rounded';
                            spanTitle = `${span.proofreadAuthor || '剪辑台'}已剪除${noteSuffix}`;
                          } else if (span.bleeped) {
                            spanClass =
                              'bg-violet-50 text-violet-700 underline decoration-violet-400 decoration-dashed px-0.5 rounded';
                            spanTitle = `剪辑台已消音${noteSuffix}`;
                          } else if (span.proofreadKind === 'delete' && span.proofreadStatus === 'pending') {
                            spanClass =
                              'bg-rose-50 text-rose-700 line-through decoration-rose-400 decoration-dashed px-0.5 rounded';
                            spanTitle = `${span.proofreadAuthor || '校对'}建议删减${noteSuffix}`;
                          } else if (span.proofreadKind === 'highlight') {
                            spanClass =
                              'bg-amber-50 text-amber-900 underline decoration-amber-400 underline-offset-4 px-0.5 rounded';
                            spanTitle = `${span.proofreadAuthor ? `${span.proofreadAuthor}标注金句` : '金句高光'}${noteSuffix}`;
                          } else if (span.proofreadKind === 'mark') {
                            const markColor = span.proofreadColor || '#6366f1';
                            if (span.proofreadStyle === 'highlight') {
                              spanClass = 'px-0.5 rounded';
                              spanStyle = {
                                backgroundColor: `${markColor}30`,
                                borderBottom: `2px solid ${markColor}`,
                              };
                            } else if (span.proofreadStyle === 'strikethrough') {
                              spanClass = 'line-through px-0.5 rounded';
                              spanStyle = {
                                textDecorationColor: markColor,
                                backgroundColor: `${markColor}14`,
                              };
                            } else {
                              spanClass = 'underline underline-offset-4 px-0.5 rounded';
                              spanStyle = {
                                textDecorationColor: markColor,
                                backgroundColor: `${markColor}18`,
                              };
                            }
                            spanTitle = `${span.proofreadAuthor ? `${span.proofreadAuthor}标注` : '校对标注'}${noteSuffix}`;
                          } else if (span.isFiller) {
                            spanClass = 'text-slate-400 underline decoration-dotted';
                            spanTitle = '口水词';
                          }

                          return (
                            <React.Fragment key={span.id}>
                              {renderSpanTextWithCloudComments(
                                span.text,
                                spanClass,
                                spanStyle,
                                spanTitle,
                                openParaComments
                              )}
                            </React.Fragment>
                          );
                        })}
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
                  ref={draftTextareaRef}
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
                      onContextMenu={(e) => {
                        const items: LightContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-cmt-${cmt.id}`,
                            label: `备注 · ${cmt.authorName}`,
                            meta: formatSec(cmt.startSec),
                          },
                          {
                            type: 'action',
                            id: 'cmt-jump',
                            label: '定位到关联段落',
                            icon: ListTree,
                            tone: 'primary',
                            onSelect: () => scrollToElement(`para-${cmt.targetParagraphId}`),
                          },
                          {
                            type: 'action',
                            id: 'cmt-resolve',
                            label: cmt.resolved ? '重新打开为待处理' : '标记为已解决',
                            icon: CheckCircle2,
                            tone: 'emerald',
                            onSelect: () => void handleToggleResolve(cmt),
                          },
                          {
                            type: 'action',
                            id: 'cmt-copy',
                            label: '复制备注内容',
                            icon: Copy,
                            onSelect: () => copyText(cmt.content),
                          },
                        ];
                        openContextMenuFromEvent(e, items);
                      }}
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

      {/* 划词浮动标注条（颜色与划线标注 + 备注） */}
      {selectionToolbar && (
        <div
          style={{ left: selectionToolbar.x, top: selectionToolbar.y }}
          onMouseDown={(e) => e.preventDefault()}
          className="fixed z-50 -translate-x-1/2 -translate-y-full bg-white border border-slate-200 rounded-xl shadow-xl p-1 flex items-center gap-0.5 flex-wrap max-w-[92vw]"
        >
          <button
            type="button"
            disabled={quickMarking}
            onClick={() =>
              void handleQuickColorMark(selectionToolbar.paragraph, selectionToolbar.quote, {
                noteType: 'cut',
                color: '#f43f5e',
                label: '建议删减',
              })
            }
            className="px-2 py-1 rounded-lg text-xs font-medium text-rose-700 hover:bg-rose-50 flex items-center gap-1 transition cursor-pointer"
            title="红线划删建议（不改原文，同步回剪辑台）"
          >
            <Scissors className="w-3 h-3" />
            <span className="line-through decoration-rose-500">建议删减</span>
          </button>

          <button
            type="button"
            disabled={quickMarking}
            onClick={() =>
              void handleQuickColorMark(selectionToolbar.paragraph, selectionToolbar.quote, {
                noteType: 'highlight',
                color: '#f59e0b',
                label: '建议金句',
              })
            }
            className="px-2 py-1 rounded-lg text-xs font-medium text-amber-800 hover:bg-amber-50 flex items-center gap-1 transition cursor-pointer"
            title="金句下划线标注"
          >
            <Sparkles className="w-3 h-3 text-amber-500" />
            <span className="underline decoration-amber-400 underline-offset-2">金句</span>
          </button>

          <button
            type="button"
            disabled={quickMarking}
            onClick={() =>
              void handleQuickColorMark(selectionToolbar.paragraph, selectionToolbar.quote, {
                noteType: 'comment',
                color: '#f59e0b',
                label: '荧光高亮',
              })
            }
            className="px-2 py-1 rounded-lg text-xs font-medium text-amber-900 bg-amber-100/70 hover:bg-amber-200/70 flex items-center gap-1 transition cursor-pointer"
            title="黄色荧光高亮标注"
          >
            <Highlighter className="w-3 h-3 text-amber-600" />
            <span>高亮</span>
          </button>

          <div className="w-px h-4 bg-slate-200 mx-0.5" />

          <div className="flex items-center gap-1 px-1" title="颜色划线标注">
            {CLOUD_MARK_COLORS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={quickMarking}
                onClick={() =>
                  void handleQuickColorMark(selectionToolbar.paragraph, selectionToolbar.quote, {
                    noteType: 'comment',
                    color: item.color,
                    label: item.label,
                  })
                }
                title={item.label}
                className="w-5 h-5 rounded-md hover:bg-slate-100 flex flex-col items-center justify-center transition cursor-pointer"
              >
                <span
                  className="text-[11px] font-bold leading-none"
                  style={{ color: item.color }}
                >
                  A
                </span>
                <span
                  className="w-3 h-[2px] rounded-full mt-0.5"
                  style={{ backgroundColor: item.color }}
                />
              </button>
            ))}
          </div>

          <div className="w-px h-4 bg-slate-200 mx-0.5" />

          <button
            type="button"
            onClick={() =>
              handleOpenDraft(selectionToolbar.paragraph, 'comment', selectionToolbar.quote)
            }
            className="px-2 py-1 rounded-lg text-xs font-medium text-sky-700 hover:bg-sky-50 flex items-center gap-1 transition cursor-pointer"
            title="填写详细文字备注"
          >
            <MessageSquarePlus className="w-3 h-3" />
            <span>写备注</span>
          </button>

          <button
            type="button"
            onClick={() => {
              copyText(selectionToolbar.quote);
              setSelectionToolbar(null);
            }}
            className="px-2 py-1 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 flex items-center gap-1 transition cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            <span>复制</span>
          </button>
        </div>
      )}
    </div>
  );
};
