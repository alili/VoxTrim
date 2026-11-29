import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Code,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Lock,
  Moon,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
} from 'lucide-react';
import { PodcastProjectState, PodcastShownotes } from '../types/podcast';
import { TimelineComputation } from '../engine/timelineEngine';
import {
  UserEntitlements,
  canUseModuleFeature,
  parseBillingError,
} from '../engine/billingClient';
import {
  WECHAT_THEME_PRESETS,
  WeChatThemePreset,
  compileMarkdownToWeChatHtml,
  copyWeChatRichHtml,
} from '../engine/wechatArticleCompiler';
import {
  WECHAT_ARTICLE_STYLES,
  WeChatArticleResult,
  WeChatArticleStyleId,
  WeChatOutlineResult,
  extractTranscriptForWeChat,
  generateWeChatArticleBody,
  generateWeChatArticleOutline,
  iterateWeChatArticle,
} from '../engine/wechatArticleGenerator';

interface WeChatArticleStudioPanelProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  shownotes: PodcastShownotes;
  entitlements: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onNotify: (msg: string) => void;
}

const ITERATE_QUICK_PROMPTS = [
  '开头更抓人更有网感',
  '把核心对比整理成表格',
  '语气更克制客观有深度',
  '整体精简 20% 更紧凑',
];

export const WeChatArticleStudioPanel: React.FC<WeChatArticleStudioPanelProps> = ({
  state,
  timeline,
  shownotes,
  entitlements,
  onRequestUpgrade,
  onNotify,
}) => {
  const isStudioUnlocked = canUseModuleFeature(entitlements, 'wechat_article');

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [styleId, setStyleId] = useState<WeChatArticleStyleId>('viral_media');
  const [themeId, setThemeId] = useState<WeChatThemePreset['id']>('amber');

  const defaultTranscript = useMemo(
    () => extractTranscriptForWeChat(state, timeline),
    [state, timeline]
  );
  const defaultAuthor = useMemo(
    () =>
      (state.tracks || [])
        .map((t) => t.name)
        .filter(Boolean)
        .slice(0, 2)
        .join(' & ') || '节目主理人',
    [state.tracks]
  );
  const defaultGuests = useMemo(
    () =>
      (shownotes.guests || [])
        .map((g) => [g.name, g.roleLabel, g.bio].filter(Boolean).join(' · '))
        .filter(Boolean)
        .join('\n'),
    [shownotes.guests]
  );

  const [podcastName, setPodcastName] = useState(state.projectTitle || '我的播客');
  const [authorName, setAuthorName] = useState(defaultAuthor);
  const [guestInfo, setGuestInfo] = useState(defaultGuests);
  const [titleInput, setTitleInput] = useState(shownotes.episodeTitle || state.projectTitle || '');
  const [podcastDesc, setPodcastDesc] = useState(shownotes.summary || '');
  const [ctaText, setCtaText] = useState('欢迎点击左下角或扫码收听完整播客音频，留言区聊聊你的看法。');
  const [transcript, setTranscript] = useState(defaultTranscript);

  const [bannerUrl, setBannerUrl] = useState('');
  const [qrcodeUrl, setQrcodeUrl] = useState('');

  const [generatingOutline, setGeneratingOutline] = useState(false);
  const [outlineData, setOutlineData] = useState<WeChatOutlineResult | null>(null);
  const [editableOutline, setEditableOutline] = useState('');

  const [generatingArticle, setGeneratingArticle] = useState(false);
  const [articleData, setArticleData] = useState<WeChatArticleResult | null>(null);
  const [selectedTitle, setSelectedTitle] = useState('');
  const [editableMarkdown, setEditableMarkdown] = useState('');

  const [feedbackInput, setFeedbackInput] = useState('');
  const [iterating, setIterating] = useState(false);
  const [versionHistory, setVersionHistory] = useState<WeChatArticleResult[]>([]);

  const [viewMode, setViewMode] = useState<'phone' | 'markdown' | 'html'>('phone');
  const [phoneTheme, setPhoneTheme] = useState<'light' | 'dark'>('light');
  const [copiedRich, setCopiedRich] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    if (!transcript && defaultTranscript) {
      setTranscript(defaultTranscript);
    }
  }, [defaultTranscript, transcript]);

  const compiledHtml = useMemo(() => {
    const md = editableMarkdown || articleData?.article_markdown || '';
    if (!md.trim()) return '';
    return compileMarkdownToWeChatHtml(md, {
      title: selectedTitle || articleData?.title || titleInput,
      digest: articleData?.digest || outlineData?.digest || '',
      authorName,
      podcastName,
      podcastDesc,
      guestInfo,
      episodeBannerUrl: bannerUrl,
      qrcodeUrl,
      ctaText: articleData?.cta_text || ctaText,
      themeId,
    });
  }, [
    editableMarkdown,
    articleData,
    selectedTitle,
    titleInput,
    outlineData,
    authorName,
    podcastName,
    podcastDesc,
    guestInfo,
    bannerUrl,
    qrcodeUrl,
    ctaText,
    themeId,
  ]);

  const ensureStudioOrUpgrade = (): boolean => {
    if (isStudioUnlocked) return true;
    const msg =
      '「公众号长文生成与排版」为 Ultra 专业版专属功能，升级 Ultra 可享每月 4 期最完整全流程创作能力';
    onNotify(`🔒 ${msg}`);
    onRequestUpgrade?.(msg, 'plans');
    return false;
  };

  const handleUploadImage = (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (url: string) => void
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setter(reader.result);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleGenerateOutline = async () => {
    if (!ensureStudioOrUpgrade()) return;
    if (!transcript.trim()) {
      onNotify('请先准备播客逐字文稿后再生成公众号大纲');
      return;
    }
    setGeneratingOutline(true);
    try {
      const res = await generateWeChatArticleOutline({
        state,
        transcript,
        title: titleInput,
        podcastName,
        authorName,
        guestInfo,
        styleId,
      });
      setOutlineData(res);
      setEditableOutline(res.outline_markdown);
      if (res.selected_title) setSelectedTitle(res.selected_title);
      setStep(2);
      onNotify('✅ 公众号长文大纲已生成，请审阅并可随时微调');
    } catch (err) {
      const parsed = parseBillingError(err instanceof Error ? err.message : String(err));
      onNotify(`❌ ${parsed.message}`);
      if (parsed.kind === 'upgrade_required' || parsed.kind === 'insufficient_points') {
        onRequestUpgrade?.(parsed.message, parsed.kind === 'insufficient_points' ? 'wallet' : 'plans');
      }
    } finally {
      setGeneratingOutline(false);
    }
  };

  const handleGenerateArticle = async (skipOutline = false) => {
    if (!ensureStudioOrUpgrade()) return;
    if (!transcript.trim()) {
      onNotify('请先准备播客逐字文稿后再生成长文');
      return;
    }
    setGeneratingArticle(true);
    try {
      const res = await generateWeChatArticleBody({
        state,
        transcript,
        outline: skipOutline ? undefined : editableOutline,
        title: selectedTitle || titleInput,
        podcastName,
        authorName,
        guestInfo,
        ctaText,
        styleId,
      });
      setArticleData(res);
      setSelectedTitle(res.title);
      setEditableMarkdown(res.article_markdown);
      setVersionHistory([res]);
      setStep(3);
      onNotify('🎉 公众号长文与微信内联排版已生成');
    } catch (err) {
      const parsed = parseBillingError(err instanceof Error ? err.message : String(err));
      onNotify(`❌ ${parsed.message}`);
      if (parsed.kind === 'upgrade_required' || parsed.kind === 'insufficient_points') {
        onRequestUpgrade?.(parsed.message, parsed.kind === 'insufficient_points' ? 'wallet' : 'plans');
      }
    } finally {
      setGeneratingArticle(false);
    }
  };

  const handleIterateArticle = async () => {
    if (!ensureStudioOrUpgrade()) return;
    if (!articleData || !feedbackInput.trim()) return;
    setIterating(true);
    try {
      const next = await iterateWeChatArticle({
        state,
        currentArticle: {
          ...articleData,
          title: selectedTitle || articleData.title,
          article_markdown: editableMarkdown || articleData.article_markdown,
        },
        feedback: feedbackInput,
        transcript,
        podcastName,
        authorName,
        styleId,
      });
      setArticleData(next);
      setSelectedTitle(next.title);
      setEditableMarkdown(next.article_markdown);
      setVersionHistory((prev) => [...prev, next]);
      setFeedbackInput('');
      onNotify(`✅ 已完成二次迭代：${next.changelog || '正文已更新'}`);
    } catch (err) {
      const parsed = parseBillingError(err instanceof Error ? err.message : String(err));
      onNotify(`❌ ${parsed.message}`);
    } finally {
      setIterating(false);
    }
  };

  const handleCopyRich = async () => {
    if (!compiledHtml) return;
    const ok = await copyWeChatRichHtml(compiledHtml);
    if (ok) {
      setCopiedRich(true);
      onNotify('📋 已复制公众号富文本！可直接到微信公众号后台粘贴（完整保留排版）');
      window.setTimeout(() => setCopiedRich(false), 2200);
    } else {
      onNotify('❌ 复制失败，请切换到 HTML 源码手动复制');
    }
  };

  const handleCopySource = async () => {
    const content = viewMode === 'html' ? compiledHtml : editableMarkdown;
    if (!content) return;
    await navigator.clipboard.writeText(content);
    setCopiedCode(true);
    onNotify(viewMode === 'html' ? '📋 已复制 HTML 源码' : '📋 已复制 Markdown 正文');
    window.setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleDownloadHtml = () => {
    if (!compiledHtml) return;
    const blob = new Blob(
      [
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${selectedTitle || '公众号长文'}</title></head><body style="margin:0;background:#f8fafc;">${compiledHtml}</body></html>`,
      ],
      { type: 'text/html;charset=utf-8' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(selectedTitle || podcastName || 'wechat_article').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.html`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('✅ 已导出微信公众号排版 HTML');
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Studio 专属横幅提示（非 Studio 时展示） */}
      {!isStudioUnlocked && (
        <div className="shrink-0 mx-4 mt-3 px-4 py-3 rounded-xl border border-amber-500/40 bg-amber-950/25 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <div className="font-semibold text-amber-200">
                公众号长文生成与一键排版（Ultra 专业版专属）
              </div>
              <div className="text-[11px] text-zinc-300 mt-0.5">
                内置 4 种爆款/专栏/故事/干货文风、大纲策划、2000 字长文改写、AI 二次迭代、手机深浅色预览与一键复制富文本直粘公众号后台。
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onRequestUpgrade?.(
                '升级 Ultra 专业版即可解锁公众号长文生成与排版，每月畅享 4 期最完整全流程创作',
                'plans'
              )
            }
            className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-bold cursor-pointer shrink-0 transition"
          >
            升级 Ultra 解锁
          </button>
        </div>
      )}

      {/* 顶部三步进度条 */}
      <div className="shrink-0 px-5 py-3 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3 bg-zinc-900/40">
        <div className="flex items-center gap-2 text-xs">
          {(
            [
              { id: 1, label: '1. 文稿与文风配置' },
              { id: 2, label: '2. 大纲策划确认' },
              { id: 3, label: '3. 排版预览与导出' },
            ] as const
          ).map((item, idx) => {
            const active = step === item.id;
            const clickable = item.id === 1 || (item.id === 2 && outlineData) || (item.id === 3 && articleData);
            return (
              <React.Fragment key={item.id}>
                <button
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && setStep(item.id)}
                  className={`px-3 py-1 rounded-full font-medium transition ${
                    active
                      ? 'bg-amber-500 text-zinc-950 font-bold'
                      : clickable
                        ? 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 cursor-pointer'
                        : 'bg-zinc-900 text-zinc-500 cursor-not-allowed'
                  }`}
                >
                  {item.label}
                </button>
                {idx < 2 && <span className="text-zinc-600">→</span>}
              </React.Fragment>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span>当前字数：{transcript.length.toLocaleString()} 字</span>
          <button
            type="button"
            onClick={() => {
              setTranscript(defaultTranscript);
              onNotify('✅ 已从当前剪辑工程重新同步最新文稿');
            }}
            className="px-2 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>同步最新剪辑稿</span>
          </button>
        </div>
      </div>

      {/* 主体内容区 */}
      <div className="flex-1 min-h-0 overflow-y-auto p-5">
        {step === 1 && (
          <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 左列：文风、主题色与基础信息 */}
            <div className="lg:col-span-5 space-y-4">
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-3">
                <div className="text-xs font-semibold text-zinc-200">选择公众号文章风格</div>
                <div className="grid grid-cols-1 gap-2">
                  {WECHAT_ARTICLE_STYLES.map((st) => {
                    const selected = styleId === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setStyleId(st.id)}
                        className={`p-2.5 rounded-lg border text-left transition cursor-pointer ${
                          selected
                            ? 'border-amber-400 bg-amber-500/10'
                            : 'border-zinc-800 bg-zinc-950/60 hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-100">{st.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                            {st.badge}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">{st.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-3 text-xs">
                <div className="font-semibold text-zinc-200">排版配色 & 播客落款</div>
                <div className="flex flex-wrap gap-2">
                  {WECHAT_THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setThemeId(preset.id)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] inline-flex items-center gap-1.5 cursor-pointer ${
                        themeId === preset.id
                          ? 'border-amber-400 bg-zinc-800 text-white'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: preset.accentColor }}
                      />
                      <span>{preset.name}</span>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-zinc-400">播客名称</label>
                    <input
                      type="text"
                      value={podcastName}
                      onChange={(e) => setPodcastName(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-zinc-400">主理人 / 作者</label>
                    <input
                      type="text"
                      value={authorName}
                      onChange={(e) => setAuthorName(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] text-zinc-400">参考主题 / 拟定标题（可选）</label>
                  <input
                    type="text"
                    value={titleInput}
                    onChange={(e) => setTitleInput(e.target.value)}
                    placeholder="留空则由 AI 自动提炼网感标题"
                    className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-zinc-400">特邀嘉宾介绍（可选）</label>
                  <textarea
                    rows={2}
                    value={guestInfo}
                    onChange={(e) => setGuestInfo(e.target.value)}
                    placeholder="无嘉宾请留空"
                    className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <label className="px-2.5 py-2 rounded-lg border border-dashed border-zinc-700 hover:border-amber-400/60 bg-zinc-950/60 text-[11px] text-zinc-300 flex items-center justify-center gap-1.5 cursor-pointer">
                    <ImageIcon className="w-3.5 h-3.5 text-amber-400" />
                    <span>{bannerUrl ? '更换顶部海报' : '上传顶部海报'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleUploadImage(e, setBannerUrl)}
                    />
                  </label>
                  <label className="px-2.5 py-2 rounded-lg border border-dashed border-zinc-700 hover:border-emerald-400/60 bg-zinc-950/60 text-[11px] text-zinc-300 flex items-center justify-center gap-1.5 cursor-pointer">
                    <QrCode className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{qrcodeUrl ? '更换收听二维码' : '上传收听二维码'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleUploadImage(e, setQrcodeUrl)}
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* 右列：逐字文稿与操作按钮 */}
            <div className="lg:col-span-7 flex flex-col gap-3">
              <div className="flex-1 p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-amber-400" />
                    <span>本期播客逐字文稿（自动同步剪辑结果，可直接微调）</span>
                  </span>
                  <span className="text-[11px] text-zinc-500">约 {transcript.length} 字</span>
                </div>
                <textarea
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  rows={16}
                  placeholder="当前工程尚无逐字稿，可先在「文本模式」转写或直接在此粘贴文字稿 / SRT 字幕..."
                  className="flex-1 w-full p-3 rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-200 text-xs leading-relaxed font-mono resize-none focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={generatingArticle || generatingOutline}
                  onClick={() => void handleGenerateArticle(true)}
                  className="px-4 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {generatingArticle ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>跳过大纲直接生成长文</span>
                </button>
                <button
                  type="button"
                  disabled={generatingOutline || generatingArticle}
                  onClick={() => void handleGenerateOutline()}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  {generatingOutline ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <BookOpen className="w-3.5 h-3.5" />
                  )}
                  <span>{generatingOutline ? '正在策划大纲...' : 'Step 1：AI 策划大纲'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {step === 2 && outlineData && (
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-amber-300">拟定标题与备选钩子（点击切换）</div>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="text-xs text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>返回修改文稿</span>
                </button>
              </div>
              <input
                type="text"
                value={selectedTitle}
                onChange={(e) => setSelectedTitle(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-950 text-sm font-bold text-zinc-100"
              />
              {outlineData.alternative_titles.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {[outlineData.selected_title, ...outlineData.alternative_titles]
                    .filter(Boolean)
                    .map((t, i) => (
                      <button
                        key={`${t}-${i}`}
                        type="button"
                        onClick={() => setSelectedTitle(t)}
                        className={`px-2.5 py-1 rounded-md border text-[11px] cursor-pointer transition ${
                          selectedTitle === t
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                </div>
              )}
              {outlineData.digest && (
                <div className="p-2.5 rounded-lg bg-zinc-950/80 border border-zinc-800 text-xs text-zinc-300">
                  <span className="text-amber-300 font-semibold mr-1.5">导读：</span>
                  {outlineData.digest}
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-2">
              <div className="text-xs font-semibold text-zinc-200">大纲草稿（可直接编辑调整章节逻辑）</div>
              <textarea
                value={editableOutline}
                onChange={(e) => setEditableOutline(e.target.value)}
                rows={14}
                className="w-full p-3 rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-200 text-xs leading-relaxed font-mono"
              />
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={generatingArticle}
                onClick={() => void handleGenerateArticle(false)}
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {generatingArticle ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>{generatingArticle ? '正在撰写公众号长文...' : 'Step 2：基于大纲生成长文'}</span>
              </button>
            </div>
          </div>
        )}

        {step === 3 && articleData && (
          <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 左列：标题切换、AI 二次迭代、Markdown 微调 */}
            <div className="lg:col-span-5 space-y-4">
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">主标题与版本</span>
                  {versionHistory.length > 1 && (
                    <div className="flex items-center gap-1">
                      {versionHistory.map((ver, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setArticleData(ver);
                            setSelectedTitle(ver.title);
                            setEditableMarkdown(ver.article_markdown);
                          }}
                          className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-300 cursor-pointer"
                        >
                          v{idx + 1}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input
                  type="text"
                  value={selectedTitle}
                  onChange={(e) => setSelectedTitle(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-xs font-bold text-zinc-100"
                />
                {articleData.alternative_titles.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {articleData.alternative_titles.map((t, i) => (
                      <button
                        key={`${t}-${i}`}
                        type="button"
                        onClick={() => setSelectedTitle(t)}
                        className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                          selectedTitle === t
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* AI 二次迭代框 */}
              <div className="p-4 rounded-xl border border-amber-500/30 bg-zinc-900/60 space-y-2.5">
                <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI 修改意见二次迭代</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ITERATE_QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setFeedbackInput(q)}
                      className="px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 hover:border-amber-500/40 text-[10px] text-zinc-300 cursor-pointer"
                    >
                      + {q}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={feedbackInput}
                    onChange={(e) => setFeedbackInput(e.target.value)}
                    placeholder="输入修改要求，如：第二段加个具体案例..."
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={iterating || !feedbackInput.trim()}
                    onClick={() => void handleIterateArticle()}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {iterating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>迭代</span>
                  </button>
                </div>
              </div>

              {/* Markdown 原文编辑 */}
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-200">正文 Markdown（实时重编译）</span>
                  <span className="text-[10px] text-zinc-500">{editableMarkdown.length} 字</span>
                </div>
                <textarea
                  value={editableMarkdown}
                  onChange={(e) => setEditableMarkdown(e.target.value)}
                  rows={14}
                  className="w-full p-2.5 rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-200 text-xs leading-relaxed font-mono"
                />
              </div>
            </div>

            {/* 右列：手机排版预览 & 一键复制富文本 */}
            <div className="lg:col-span-7 flex flex-col gap-3">
              <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-900/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode('phone')}
                    className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                      viewMode === 'phone' ? 'bg-amber-500 text-zinc-950 font-semibold' : 'text-zinc-400'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>手机预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('markdown')}
                    className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                      viewMode === 'markdown' ? 'bg-zinc-800 text-white' : 'text-zinc-400'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>MD</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('html')}
                    className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                      viewMode === 'html' ? 'bg-zinc-800 text-white' : 'text-zinc-400'
                    }`}
                  >
                    <Code className="w-3.5 h-3.5" />
                    <span>HTML</span>
                  </button>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {viewMode === 'phone' && (
                    <button
                      type="button"
                      onClick={() => setPhoneTheme((t) => (t === 'light' ? 'dark' : 'light'))}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {phoneTheme === 'light' ? (
                        <Moon className="w-3.5 h-3.5" />
                      ) : (
                        <Sun className="w-3.5 h-3.5 text-amber-400" />
                      )}
                      <span>{phoneTheme === 'light' ? '深色预览' : '浅色预览'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCopySource()}
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{viewMode === 'html' ? '复制 HTML' : '复制 MD'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadHtml}
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyRich()}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    {copiedRich ? <Check className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
                    <span>{copiedRich ? '已复制富文本' : '一键复制公众号富文本'}</span>
                  </button>
                </div>
              </div>

              {viewMode === 'phone' ? (
                <div className="flex justify-center py-2">
                  <div
                    className={`w-full max-w-[430px] rounded-[28px] border-4 border-zinc-800 shadow-2xl overflow-hidden ${
                      phoneTheme === 'dark' ? 'bg-zinc-900' : 'bg-white'
                    }`}
                  >
                    <div className="h-6 bg-zinc-900/90 border-b border-zinc-800 flex items-center justify-center text-[10px] text-zinc-400">
                      微信公众号阅读效果预览（{phoneTheme === 'dark' ? '深色模式' : '浅色模式'}）
                    </div>
                    <div
                      className={`max-h-[640px] overflow-y-auto ${
                        phoneTheme === 'dark' ? 'invert-[0.9] hue-rotate-180' : ''
                      }`}
                      dangerouslySetInnerHTML={{ __html: compiledHtml }}
                    />
                  </div>
                </div>
              ) : (
                <pre className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/80 text-[11px] font-mono text-zinc-300 overflow-auto max-h-[660px] whitespace-pre-wrap">
                  {viewMode === 'html' ? compiledHtml : editableMarkdown}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
