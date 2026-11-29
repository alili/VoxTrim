import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  DocumentProofreadAnnotation,
  HighlightClip,
  PodcastProjectState,
  ProofreadMarkColor,
  ProofreadMarkStyle,
  TranscriptBlock,
  TranscriptToken,
  SpeakerRole,
  ShownotesTimelineItem,
} from '../types/podcast';
import {
  TimelineComputation,
  formatMmSs,
  resolveHighlightEditedRangeSec,
} from '../engine/timelineEngine';
import {
  addProofreadAnnotation,
  applyOutlineTimelineToProject,
  buildDocumentTokenVisualMap,
  pickProofreadAuthorColor,
  removeOutlineSection,
  removeProofreadAnnotation,
  renameOutlineSection,
  resolveEffectiveAnnotationStatus,
  resolveSelectedTokensByBoundary,
  splitOutlineSectionAtTime,
  suggestOutlineTitleFromText,
} from '../engine/documentEditorHelpers';
import { buildTimelineItemsFromProject } from '../engine/shownotesGenerator';
import { useActiveTokenId } from '../engine/playheadStore';
import { HighlightEditModal } from './HighlightEditModal';
import { PLAYBACK_RATES } from './TopStudioBar';
import {
  ListTree,
  MessageSquare,
  Sparkles,
  RefreshCw,
  Check,
  X,
  Play,
  Pause,
  Gauge,
  Edit3,
  Eye,
  EyeOff,
  Palette,
  Users,
  MessageCircle,
  FileCheck,
  CheckCircle2,
  CornerDownRight,
  BookOpen,
  Volume2,
  Quote,
  Pencil,
  Trash2,
  RotateCcw,
  Scissors,
  ArrowUp,
  ArrowDown,
  Copy,
  Share2,
  Cloud,
  ExternalLink,
  Highlighter,
  UserCheck,
  SlidersHorizontal,
  Clock,
} from 'lucide-react';
import { useContextMenu, type ContextMenuItem } from './contextMenu';
import { copyTextToClipboard } from '../engine/tauriBridge';
import {
  getCloudBaseUrl,
  setCloudBaseUrl,
  getSavedShareRecord,
  shareTranscriptToCloud,
  syncCommentsFromCloud,
  resolveCloudComment,
  testCloudConnection,
  CloudShareRecord,
} from '../engine/cloudSyncClient';
import { AccountAuthSession } from '../engine/accountAuth';
import type { WechatAuthSession } from '../engine/wechatAuth';

export interface TextEditorReviewComment {
  id: string;
  authorName: string;
  authorAvatar: string;
  authorColor: string;
  targetQuote: string;
  targetParagraphId: string;
  content: string;
  createdAt: string;
  resolved: boolean;
  startSec?: number;
  noteType?: string;
  source?: 'web' | 'desktop';
}

export interface TextEditorSuggestion {
  id: string;
  authorName: string;
  authorColor: string;
  targetParagraphId: string;
  originalText: string;
  suggestedText: string;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
}

export interface FlatTokenItem {
  tokenId: string;
  blockId: string;
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  text: string;
  startSec: number;
  endSec: number;
  sourceStartMs: number;
  sourceEndMs: number;
  isFiller: boolean;
  deleted?: boolean;
  bleeped?: boolean;
  trackMuted?: boolean;
}

export interface InlineUtteranceSpan {
  id: string;
  tokenId?: string;
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  text: string;
  isFiller: boolean;
  startSec: number;
  endSec: number;
  tokens: FlatTokenItem[];
}

export interface NaturalParagraph {
  id: string;
  sectionId: string;
  startSec: number;
  endSec: number;
  spans: InlineUtteranceSpan[];
  tokens: FlatTokenItem[];
  charCount: number;
  fillerCount: number;
}

export interface DocumentSection {
  id: string;
  title: string;
  summary?: string;
  startSec: number;
  endSec: number;
  paragraphs: NaturalParagraph[];
  wordCount: number;
}

interface TextEditorModeWorkspaceProps {
  state: PodcastProjectState;
  timeline: TimelineComputation;
  hideDeleted: boolean;
  hideFillerWords: boolean;
  activeTokenId?: string | null;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onSeekAndPlay?: (sec: number) => void;
  onChangePlaybackRate?: (rate: number) => void;
  onToggleAutoCruise?: () => void;
  onToggleHideFillerWords: () => void;
  onSeekToSec: (sec: number) => void;
  onFocusWaveformBlock?: (
    startSec: number,
    endSec: number,
    speakerId: string,
    anchorSec?: number,
    preserveHigherZoom?: boolean
  ) => void;
  onApplyManualCorrection?: (tokenId: string, newText: string, saveToGlossary: boolean) => void;
  onRenameSpeakerTrack?: (trackId: string, newName?: string, newRole?: SpeakerRole) => void;
  onAddSelectedToHighlight?: (options?: {
    text?: string;
    startSec?: number;
    endSec?: number;
    speakerId?: string;
    isEditedTime?: boolean;
  }) => void;
  onDeleteTokenIds?: (tokenIds: string[]) => void;
  onRestoreTokens?: (tokenIds: string[]) => void;
  onToggleHideDeleted?: () => void;
  onRetranscribe?: () => void;
  onOpenAiTimeline?: () => void;
  onSeekToHighlight?: (hl: HighlightClip) => void;
  onRemoveHighlight?: (id: string) => void;
  onUpdateState?: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onAiAutoFillHighlights?: () => void;
  onCopyQuotes?: () => void;
  onNotify?: (msg: string) => void;
  onOpenHighlightEditModal?: (hl: HighlightClip) => void;
  onJumpToMultitrackSpan?: (startSec: number, endSec: number, speakerId?: string) => void;
  accountSession?: AccountAuthSession | null;
  onOpenAccountLogin?: () => void;
  /** @deprecated 保留兼容，请使用 accountSession */
  wechatSession?: WechatAuthSession | null;
  /** @deprecated 保留兼容，请使用 onOpenAccountLogin */
  onOpenWechatLogin?: () => void;
}

export const TextEditorModeWorkspace: React.FC<TextEditorModeWorkspaceProps> = React.memo(({
  state,
  timeline,
  hideDeleted,
  hideFillerWords,
  activeTokenId: activeTokenIdProp,
  isPlaying = false,
  onTogglePlay,
  onSeekAndPlay,
  onChangePlaybackRate,
  onToggleAutoCruise,
  onToggleHideFillerWords,
  onSeekToSec,
  onFocusWaveformBlock,
  onApplyManualCorrection,
  onRenameSpeakerTrack,
  onAddSelectedToHighlight,
  onDeleteTokenIds,
  onRestoreTokens,
  onToggleHideDeleted,
  onRetranscribe,
  onOpenAiTimeline,
  onSeekToHighlight,
  onRemoveHighlight,
  onUpdateState,
  onAiAutoFillHighlights,
  onCopyQuotes,
  onNotify,
  onOpenHighlightEditModal,
  onJumpToMultitrackSpan,
  accountSession = null,
  onOpenAccountLogin: _onOpenAccountLogin,
  wechatSession: _wechatSession = null,
  onOpenWechatLogin: _onOpenWechatLogin,
}) => {
  const storeActiveTokenId = useActiveTokenId();
  const activeTokenId = activeTokenIdProp ?? storeActiveTokenId;
  // 配色模式：彩色发言人字体 vs 沉浸纯黑字体
  const [colorMode, setColorMode] = useState<'colored' | 'monochrome'>('colored');
  // 侧边栏折叠状态：大纲与批注
  const [showOutline, setShowOutline] = useState<boolean>(true);
  const [showComments, setShowComments] = useState<boolean>(true);
  // 侧边栏 Tab 标签：大纲 vs 金句
  const [sidebarTab, setSidebarTab] = useState<'outline' | 'highlights'>('outline');
  const { openContextMenuFromEvent, closeContextMenu } = useContextMenu();
  // 独立波形弹窗编辑状态（当未从顶层传入 modal 时的本地自闭环支持）
  const [localEditingHighlight, setLocalEditingHighlight] = useState<HighlightClip | null>(null);

  // 文稿模式默认反向同步显示剪辑台已确认删除内容（独立开关，不破坏原字）
  const [showConfirmedEdits, setShowConfirmedEdits] = useState<boolean>(true);

  // 当前校对人（意见提出人）身份管理
  const [customAuthorName, setCustomAuthorName] = useState<string>(() => {
    try {
      return localStorage.getItem('podcraft_proofread_author_name') || '';
    } catch {
      return '';
    }
  });
  const [showAuthorPicker, setShowAuthorPicker] = useState(false);
  const [authorDraftInput, setAuthorDraftInput] = useState('');
  const currentAuthorName =
    customAuthorName.trim() ||
    accountSession?.user?.nickname?.trim() ||
    '我 (校对)';
  const currentAuthorColor = useMemo(
    () => pickProofreadAuthorColor(currentAuthorName),
    [currentAuthorName]
  );

  // 右侧校对意见栏筛选
  const [opinionStatusFilter, setOpinionStatusFilter] = useState<'all' | 'pending' | 'confirmed'>('all');
  const [opinionAuthorFilter, setOpinionAuthorFilter] = useState<string>('all');

  useEffect(() => {
    const handleCloseMenu = () => {
      setShowAuthorPicker(false);
    };
    window.addEventListener('click', handleCloseMenu);
    return () => window.removeEventListener('click', handleCloseMenu);
  }, []);

  // 统一跳转并播放处理（解决点击播放无反应问题）
  const handleJumpAndPlay = useCallback(
    (targetSec: number) => {
      if (onSeekAndPlay) {
        onSeekAndPlay(targetSec);
      } else {
        onSeekToSec(targetSec);
        if (!isPlaying && onTogglePlay) {
          onTogglePlay();
        }
      }
    },
    [onSeekAndPlay, onSeekToSec, isPlaying, onTogglePlay]
  );
  // 选中的发言人过滤
  const [selectedSpeakerFilter, setSelectedSpeakerFilter] = useState<string>('all');
  // 仅保留主发言（过滤重叠插入短句）
  const [hideOverlapBackchannels, setHideOverlapBackchannels] = useState<boolean>(() => {
    try {
      return localStorage.getItem('podcraft_hide_overlap_backchannels') !== 'false';
    } catch {
      return true;
    }
  });
  // 当前激活/定位的 Section 或段落
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);

  // 审阅批注列表
  const [comments, setComments] = useState<TextEditorReviewComment[]>([]);

  // 划词操作浮层状态（带精确时间段、源码毫秒区间、发言人与 tokenIds）
  const [selectionRange, setSelectionRange] = useState<{
    text: string;
    paragraphId: string;
    startSec: number;
    endSec: number;
    sourceStartMs: number;
    sourceEndMs: number;
    speakerId: string;
    tokenIds: string[];
    deletedTokenIds: string[];
    keptTokenIds: string[];
    x: number;
    y: number;
  } | null>(null);

  // 划分大纲模块弹窗状态
  const [outlineSplitModal, setOutlineSplitModal] = useState<{
    startSec: number;
    quote: string;
    titleDraft: string;
    summaryDraft: string;
  } | null>(null);

  // 大纲章节内联重命名状态
  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  const [editingSectionTitle, setEditingSectionTitle] = useState('');

  // 批注输入框弹窗状态
  const [draftCommentText, setDraftCommentText] = useState('');
  const [showCommentInput, setShowCommentInput] = useState(false);

  // 云端分享与备注同步状态
  const projectShareKey = state.projectTitle?.trim() || state.tracks[0]?.name || 'default-project';
  const [showShareModal, setShowShareModal] = useState(false);
  const [cloudUrlDraft, setCloudUrlDraft] = useState(() => getCloudBaseUrl());
  const [shareRecord, setShareRecord] = useState<CloudShareRecord | null>(() =>
    getSavedShareRecord(projectShareKey)
  );
  const [shareAccessMode, setShareAccessMode] = useState<'public' | 'login' | 'password'>(() => {
    const saved = getSavedShareRecord(projectShareKey);
    return saved?.accessMode || 'public';
  });
  const [shareAccessPassword, setShareAccessPassword] = useState('');
  const [isSharingToCloud, setIsSharingToCloud] = useState(false);
  const [isSyncingComments, setIsSyncingComments] = useState(false);
  const [shareStatusMsg, setShareStatusMsg] = useState<string | null>(null);
  const [shareErrorMsg, setShareErrorMsg] = useState<string | null>(null);

  // 发言人映射表
  const speakerMap = useMemo(() => {
    const map: Record<string, { name: string; color: string; role: string }> = {};
    for (const tr of state.tracks) {
      map[tr.id] = {
        name: tr.name || '发言人',
        color: tr.color || '#4f46e5',
        role: tr.role === 'host' ? '主讲人' : '嘉宾',
      };
    }
    return map;
  }, [state.tracks]);

  // 基于 Shownotes 算法自动划分 Section，并在 Section 内聚合成自然段
  const { documentSections, allFlatTokens, baseTimelineItems, deletedWordCount } = useMemo(() => {
    // 1. 获取基于 Shownotes 语义算法提取的章节列表（优先使用已有或AI生成的时间轴）
    let timelineItems: ShownotesTimelineItem[] = [];
    try {
      if (state.shownotes?.timeline && state.shownotes.timeline.length > 0) {
        timelineItems = state.shownotes.timeline;
      } else {
        timelineItems = buildTimelineItemsFromProject(state, timeline);
      }
    } catch (e) {
      console.warn('Shownotes section generation fallback:', e);
    }

    // 若未提取出，或无章节，提供默认开场 Section
    if (!timelineItems || timelineItems.length === 0) {
      timelineItems = [
        {
          id: 'sec_default_1',
          timeSec: 0,
          title: '全文通读与核心对谈',
          summary: '本期主要对话与探讨全览',
        },
      ];
    }

    // 2. 收集所有（按 showConfirmedEdits 决定是否保留剪辑台已确认删除）word tokens 并按时间排序
    // 始终保留原文文本（即使已消音也不替换文字本身）
    const flatTokens: FlatTokenItem[] = [];
    let deletedWords = 0;
    for (const m of timeline.mappedTokens) {
      if (m.token.type !== 'word') continue;
      if (m.token.deleted) {
        deletedWords++;
        if (!showConfirmedEdits) continue;
      }

      const sp = speakerMap[m.speakerId] || {
        name: '发言人',
        color: '#6366f1',
        role: '嘉宾',
      };

      flatTokens.push({
        tokenId: m.token.id,
        blockId: m.blockId,
        speakerId: m.speakerId,
        speakerName: sp.name,
        speakerColor: sp.color,
        text: m.token.text,
        startSec: Math.max(0, m.editedStartSec),
        endSec: Math.max(0, m.editedEndSec),
        sourceStartMs: m.token.sourceStartMs,
        sourceEndMs: m.token.sourceEndMs,
        isFiller: m.token.fillerTag === 'pure',
        deleted: Boolean(m.token.deleted),
        bleeped: Boolean(m.token.bleeped),
        trackMuted: Boolean(m.token.trackMuted),
      });
    }

    if (flatTokens.length === 0) {
      return {
        documentSections: [] as DocumentSection[],
        allFlatTokens: [] as FlatTokenItem[],
        baseTimelineItems: timelineItems,
        deletedWordCount: deletedWords,
      };
    }

    // 过滤与主发言重叠的副轨插入短句 (如附和词、时间被主发言包裹的零碎插话)
    const filterOverlapShortUtterances = (tokens: FlatTokenItem[]): FlatTokenItem[] => {
      if (tokens.length <= 1) return tokens;

      interface SpeakerTurn {
        speakerId: string;
        tokens: FlatTokenItem[];
        startSec: number;
        endSec: number;
        text: string;
      }

      const turns: SpeakerTurn[] = [];
      let currentTurn: SpeakerTurn | null = null;

      for (const tok of tokens) {
        if (
          !currentTurn ||
          currentTurn.speakerId !== tok.speakerId ||
          tok.startSec - currentTurn.endSec > 2.0
        ) {
          if (currentTurn) turns.push(currentTurn);
          currentTurn = {
            speakerId: tok.speakerId,
            tokens: [tok],
            startSec: tok.startSec,
            endSec: tok.endSec,
            text: tok.text,
          };
        } else {
          currentTurn.tokens.push(tok);
          currentTurn.endSec = Math.max(currentTurn.endSec, tok.endSec);
          currentTurn.text += tok.text;
        }
      }
      if (currentTurn) turns.push(currentTurn);

      const BACKCHANNEL_SHORT_RE =
        /^(对|对的|对对|对对对|没错|是的|是啊|确实|嗯|嗯嗯|好的|好|哈哈|是这样|对啊|原来如此|赞同|理解|原来是这样|OK|ok|yes|yeah|right)$/i;

      const ignoredTurnIndices = new Set<number>();

      for (let i = 0; i < turns.length; i++) {
        const turnA = turns[i];
        for (let j = 0; j < turns.length; j++) {
          if (i === j) continue;
          const turnB = turns[j];
          if (turnA.speakerId === turnB.speakerId) continue;

          // 检查 A 和 B 是否有时间重叠
          const ovStart = Math.max(turnA.startSec, turnB.startSec);
          const ovEnd = Math.min(turnA.endSec, turnB.endSec);
          if (ovEnd - ovStart >= 0.12) {
            const cleanB = turnB.text.replace(/\[[^\]]+\]/g, '').trim();
            const isBackchannelWord = BACKCHANNEL_SHORT_RE.test(cleanB);
            const isShortB = cleanB.length <= 8 || (turnB.endSec - turnB.startSec) <= 2.5;

            // 当 B 为短句/附和且 A 发言明显更长或为主发言时，忽略插入的短句 B，只保留主发言 A
            if (isShortB && (isBackchannelWord || turnA.tokens.length >= turnB.tokens.length * 2)) {
              ignoredTurnIndices.add(j);
            }
          }
        }
      }

      const result: FlatTokenItem[] = [];
      for (let i = 0; i < turns.length; i++) {
        if (!ignoredTurnIndices.has(i)) {
          result.push(...turns[i].tokens);
        }
      }
      return result;
    };

    const effectiveTokens = hideOverlapBackchannels
      ? filterOverlapShortUtterances(flatTokens)
      : flatTokens;

    // 3. 将 tokens 分配到各个 Section 中
    const sections: DocumentSection[] = [];
    for (let sIdx = 0; sIdx < timelineItems.length; sIdx++) {
      const curItem = timelineItems[sIdx];
      const nextItem = timelineItems[sIdx + 1];
      const secStartSec = curItem.timeSec;
      const secEndSec = nextItem ? nextItem.timeSec : Infinity;

      const secTokens = effectiveTokens.filter(
        (t) => t.startSec >= secStartSec && (nextItem ? t.startSec < secEndSec : true)
      );

      if (secTokens.length === 0 && sIdx > 0) continue;

      // 4. 在该 Section 内部，按照语义与篇章逻辑聚合成自然段（Natural Paragraphs）
      // 关键点：不再每个发言人一块，而是自然流畅成段！段内不同发言人用字体颜色直接区分
      const paragraphs: NaturalParagraph[] = [];
      let currentSpans: InlineUtteranceSpan[] = [];
      let currentTokens: FlatTokenItem[] = [];
      let curParaCharCount = 0;
      let curParaFillerCount = 0;
      let curParaStartSec = secTokens.length > 0 ? secTokens[0].startSec : secStartSec;
      let curParaEndSec = curParaStartSec;

      const flushParagraph = () => {
        if (currentSpans.length === 0) return;
        paragraphs.push({
          id: `p-${sections.length}-${paragraphs.length}`,
          sectionId: curItem.id,
          startSec: curParaStartSec,
          endSec: curParaEndSec,
          spans: currentSpans,
          tokens: currentTokens,
          charCount: curParaCharCount,
          fillerCount: curParaFillerCount,
        });
        currentSpans = [];
        currentTokens = [];
        curParaCharCount = 0;
        curParaFillerCount = 0;
      };

      for (let tIdx = 0; tIdx < secTokens.length; tIdx++) {
        const item = secTokens[tIdx];

        // 口水词过滤判断
        if (hideFillerWords && item.isFiller) {
          curParaFillerCount++;
          continue;
        }

        const prevToken = secTokens[tIdx - 1];
        const isTimeGap = prevToken && item.startSec - prevToken.endSec >= 3.5;
        const prevEndsWithPunct =
          currentSpans.length > 0 &&
          /[。！？!?\n]/.test(currentSpans[currentSpans.length - 1].text.slice(-1));
        const isCharLimitReached = curParaCharCount >= 180 && prevEndsWithPunct;
        const isHardCharLimit = curParaCharCount >= 320;

        // 起新自然段条件：停顿长、或者字数达到自然段并且刚好处在完整句末
        if ((isTimeGap || isCharLimitReached || isHardCharLimit) && currentSpans.length > 0) {
          flushParagraph();
          curParaStartSec = item.startSec;
        }

        curParaEndSec = Math.max(curParaEndSec, item.endSec);
        curParaCharCount += item.text.length;
        currentTokens.push(item);
        if (item.isFiller) curParaFillerCount++;

        // 检查能否合并进上一 span（同一发言人）
        const lastSpan = currentSpans[currentSpans.length - 1];
        if (lastSpan && lastSpan.speakerId === item.speakerId) {
          lastSpan.text += item.text;
          lastSpan.endSec = item.endSec;
          lastSpan.tokens.push(item);
        } else {
          currentSpans.push({
            id: `span-${item.tokenId}`,
            tokenId: item.tokenId,
            speakerId: item.speakerId,
            speakerName: item.speakerName,
            speakerColor: item.speakerColor,
            text: item.text,
            isFiller: item.isFiller,
            startSec: item.startSec,
            endSec: item.endSec,
            tokens: [item],
          });
        }
      }
      flushParagraph();

      const totalSecWords = paragraphs.reduce((sum, p) => sum + p.charCount, 0);

      sections.push({
        id: curItem.id,
        title: curItem.title || `第 ${sections.length + 1} 节`,
        summary: curItem.summary,
        startSec: secStartSec,
        endSec: nextItem ? nextItem.timeSec : timeline.totalEditedDurationSec,
        paragraphs,
        wordCount: totalSecWords,
      });
    }

    return {
      documentSections: sections,
      allFlatTokens: effectiveTokens,
      baseTimelineItems: timelineItems,
      deletedWordCount: deletedWords,
    };
  }, [state, timeline, showConfirmedEdits, hideFillerWords, hideOverlapBackchannels, speakerMap]);

  // 校对标注 & 剪辑台已确认状态的双向视觉映射
  const tokenVisualMap = useMemo(() => buildDocumentTokenVisualMap(state), [state]);

  const effectiveAnnotations = useMemo(() => {
    const list = state.documentAnnotations ?? [];
    return list
      .map((ann) => ({
        annotation: ann,
        effectiveStatus: resolveEffectiveAnnotationStatus(ann, state.blocks, state.highlights),
      }))
      .filter((item) => item.effectiveStatus !== 'dismissed');
  }, [state.documentAnnotations, state.blocks, state.highlights]);

  const pendingDeleteAnnotations = useMemo(
    () =>
      effectiveAnnotations
        .filter((x) => x.annotation.kind === 'suggest_delete' && x.effectiveStatus === 'pending')
        .map((x) => x.annotation),
    [effectiveAnnotations]
  );

  const pendingHighlightAnnotations = useMemo(
    () =>
      effectiveAnnotations
        .filter((x) => x.annotation.kind === 'suggest_highlight' && x.effectiveStatus === 'pending')
        .map((x) => x.annotation),
    [effectiveAnnotations]
  );

  // 从剪辑台反向同步的已确认删除连续片段摘要（用于右侧栏回显剪辑台操作）
  const syncedDeletedSummaries = useMemo(() => {
    const items: Array<{
      id: string;
      text: string;
      authorName: string;
      sourceStartMs: number;
      sourceEndMs: number;
      editedSec: number;
      speakerId: string;
    }> = [];
    let cur: {
      ids: string[];
      text: string;
      authorName: string;
      sourceStartMs: number;
      sourceEndMs: number;
      editedSec: number;
      speakerId: string;
    } | null = null;

    const flush = () => {
      if (!cur) return;
      items.push({
        id: `cdel_${cur.ids[0]}`,
        text: cur.text.trim(),
        authorName: cur.authorName,
        sourceStartMs: cur.sourceStartMs,
        sourceEndMs: cur.sourceEndMs,
        editedSec: cur.editedSec,
        speakerId: cur.speakerId,
      });
      cur = null;
    };

    for (const m of timeline.mappedTokens) {
      if (m.token.type !== 'word') continue;
      if (!m.token.deleted) {
        flush();
        continue;
      }
      const vis = tokenVisualMap.get(m.token.id);
      const author = vis?.confirmedDeletedBy || m.token.deletedBy || '剪辑台';
      if (cur && cur.speakerId === m.speakerId && cur.authorName === author) {
        cur.ids.push(m.token.id);
        cur.text += m.token.text;
        cur.sourceEndMs = Math.max(cur.sourceEndMs, m.token.sourceEndMs);
      } else {
        flush();
        cur = {
          ids: [m.token.id],
          text: m.token.text,
          authorName: author,
          sourceStartMs: m.token.sourceStartMs,
          sourceEndMs: m.token.sourceEndMs,
          editedSec: m.editedStartSec,
          speakerId: m.speakerId,
        };
      }
    }
    flush();
    return items;
  }, [timeline.mappedTokens, tokenVisualMap]);

  // 预计算全部金句的剪辑后时间区间，用于正文金句高亮标识
  const highlightIntervals = useMemo(() => {
    return state.highlights.map((hl) => {
      const range = resolveHighlightEditedRangeSec(timeline, hl);
      return {
        id: hl.id,
        startSec: range.startSec,
        endSec: range.endSec,
      };
    });
  }, [state.highlights, timeline]);

  const isTokenInHighlight = useCallback(
    (startSec: number, endSec: number): boolean => {
      if (highlightIntervals.length === 0) return false;
      const mid = (startSec + endSec) * 0.5;
      return highlightIntervals.some((iv) => mid >= iv.startSec - 0.02 && mid <= iv.endSec + 0.02);
    },
    [highlightIntervals]
  );

  // 智能解析用户在文稿中划选文本的精准时间段、源码毫秒区间、发言人与 tokenIds（支持跨段划选）
  const resolveSelectionTimeInfo = (
    para: NaturalParagraph | undefined,
    selectedText: string,
    selection: Selection | null
  ) => {
    const cleanSel = selectedText.trim();
    if (!cleanSel) {
      const fallbackTokens = para?.tokens ?? [];
      const minSrc = fallbackTokens.length > 0
        ? Math.min(...fallbackTokens.map((t) => t.sourceStartMs))
        : Math.round((para?.startSec ?? 0) * 1000);
      const maxSrc = fallbackTokens.length > 0
        ? Math.max(...fallbackTokens.map((t) => t.sourceEndMs))
        : Math.round((para?.endSec ?? 0.1) * 1000);
      return {
        text: '',
        startSec: para?.startSec ?? 0,
        endSec: para?.endSec ?? 0.1,
        sourceStartMs: minSrc,
        sourceEndMs: Math.max(minSrc + 100, maxSrc),
        speakerId: para?.spans[0]?.speakerId || '',
        tokenIds: fallbackTokens.map((t) => t.tokenId),
        deletedTokenIds: fallbackTokens.filter((t) => t.deleted).map((t) => t.tokenId),
        keptTokenIds: fallbackTokens.filter((t) => !t.deleted).map((t) => t.tokenId),
      };
    }

    // 1. 优先从 DOM Selection 范围提取首尾 [data-token-id]，通过 allFlatTokens 跨段精确定位
    if (selection && selection.rangeCount > 0) {
      try {
        const range = selection.getRangeAt(0);
        const startEl = (
          range.startContainer.nodeType === Node.ELEMENT_NODE
            ? (range.startContainer as HTMLElement)
            : range.startContainer.parentElement
        )?.closest<HTMLElement>('[data-token-id]');

        const endEl = (
          range.endContainer.nodeType === Node.ELEMENT_NODE
            ? (range.endContainer as HTMLElement)
            : range.endContainer.parentElement
        )?.closest<HTMLElement>('[data-token-id]');

        const startTokId = startEl?.dataset.tokenId;
        const endTokId = endEl?.dataset.tokenId;
        if (startTokId && endTokId) {
          const resolved = resolveSelectedTokensByBoundary(allFlatTokens, startTokId, endTokId);
          if (resolved) {
            return {
              ...resolved,
              text: cleanSel,
            };
          }
        }

        if (startEl && endEl) {
          const sSec = Number(startEl.dataset.startSec);
          const eSec = Number(endEl.dataset.endSec);
          const sMs = Number(startEl.dataset.sourceStartMs);
          const eMs = Number(endEl.dataset.sourceEndMs);
          const spId = startEl.dataset.speakerId || para?.spans[0]?.speakerId || '';
          if (Number.isFinite(sSec) && Number.isFinite(eSec) && eSec >= sSec) {
            const fallbackIds = startTokId && endTokId ? Array.from(new Set([startTokId, endTokId])) : [];
            const safeSrcS = Number.isFinite(sMs) ? sMs : Math.round(sSec * 1000);
            const safeSrcE = Number.isFinite(eMs) ? Math.max(safeSrcS + 100, eMs) : Math.max(safeSrcS + 100, Math.round(eSec * 1000));
            return {
              text: cleanSel,
              startSec: sSec,
              endSec: Math.max(sSec + 0.1, eSec),
              sourceStartMs: safeSrcS,
              sourceEndMs: safeSrcE,
              speakerId: spId,
              tokenIds: fallbackIds,
              deletedTokenIds: [],
              keptTokenIds: fallbackIds,
            };
          }
        }
      } catch (err) {
        console.debug('DOM range time detection fallback:', err);
      }
    }

    // 2. 基于 para.tokens 字符流精确子串对齐（算法鲁棒，无缝应对跨节点/不规范划选）
    if (para && para.tokens && para.tokens.length > 0) {
      let fullParaText = '';
      const tokenCharRanges: Array<{ token: FlatTokenItem; charStart: number; charEnd: number }> = [];
      for (const tok of para.tokens) {
        const charStart = fullParaText.length;
        fullParaText += tok.text;
        const charEnd = fullParaText.length;
        tokenCharRanges.push({ token: tok, charStart, charEnd });
      }

      const matchIdx = fullParaText.indexOf(cleanSel);
      if (matchIdx !== -1) {
        const matchEndIdx = matchIdx + cleanSel.length;
        const matched = tokenCharRanges.filter(
          (tr) => tr.charEnd > matchIdx && tr.charStart < matchEndIdx
        );
        if (matched.length > 0) {
          const matchedTokens = matched.map((m) => m.token);
          const sSec = matched[0].token.startSec;
          const eSec = matched[matched.length - 1].token.endSec;
          const minSrcMs = Math.min(...matchedTokens.map((t) => t.sourceStartMs));
          const maxSrcMs = Math.max(...matchedTokens.map((t) => t.sourceEndMs));
          const spId = matched[0].token.speakerId;
          return {
            text: cleanSel,
            startSec: sSec,
            endSec: Math.max(sSec + 0.1, eSec),
            sourceStartMs: minSrcMs,
            sourceEndMs: Math.max(minSrcMs + 100, maxSrcMs),
            speakerId: spId,
            tokenIds: matchedTokens.map((t) => t.tokenId),
            deletedTokenIds: matchedTokens.filter((t) => t.deleted).map((t) => t.tokenId),
            keptTokenIds: matchedTokens.filter((t) => !t.deleted).map((t) => t.tokenId),
          };
        }
      }
    }

    // 3. 后备方案：以整段的范围为准
    const paraTokens = para?.tokens ?? [];
    const fallbackStart = para?.startSec ?? 0;
    const fallbackEnd = para?.endSec ?? fallbackStart + 0.1;
    const minSrc = paraTokens.length > 0
      ? Math.min(...paraTokens.map((t) => t.sourceStartMs))
      : Math.round(fallbackStart * 1000);
    const maxSrc = paraTokens.length > 0
      ? Math.max(...paraTokens.map((t) => t.sourceEndMs))
      : Math.round(fallbackEnd * 1000);
    return {
      text: cleanSel || para?.spans.map((s) => s.text).join('') || '',
      startSec: fallbackStart,
      endSec: Math.max(fallbackStart + 0.1, fallbackEnd),
      sourceStartMs: minSrc,
      sourceEndMs: Math.max(minSrc + 100, maxSrc),
      speakerId: para?.spans[0]?.speakerId || '',
      tokenIds: paraTokens.map((t) => t.tokenId),
      deletedTokenIds: paraTokens.filter((t) => t.deleted).map((t) => t.tokenId),
      keptTokenIds: paraTokens.filter((t) => !t.deleted).map((t) => t.tokenId),
    };
  };

  // 处理文本选择弹出审阅/剪辑工具栏（支持单段及跨段划选）
  const handleDocumentMouseUp = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionRange(null);
      return;
    }

    const selectedText = selection.toString().trim();
    if (selectedText.length === 0) {
      setSelectionRange(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const startParaEl = (
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement
    )?.closest<HTMLElement>('[data-paragraph-id]');
    const paragraphId = startParaEl?.dataset.paragraphId || '';

    let targetPara: NaturalParagraph | undefined;
    if (paragraphId) {
      for (const sec of documentSections) {
        targetPara = sec.paragraphs.find((p) => p.id === paragraphId);
        if (targetPara) break;
      }
    }

    const timeInfo = resolveSelectionTimeInfo(targetPara, selectedText, selection);
    if (!targetPara && timeInfo.tokenIds.length === 0) {
      setSelectionRange(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    setSelectionRange({
      text: selectedText,
      paragraphId: paragraphId || documentSections[0]?.paragraphs[0]?.id || '',
      startSec: timeInfo.startSec,
      endSec: timeInfo.endSec,
      sourceStartMs: timeInfo.sourceStartMs,
      sourceEndMs: timeInfo.sourceEndMs,
      speakerId: timeInfo.speakerId,
      tokenIds: timeInfo.tokenIds,
      deletedTokenIds: timeInfo.deletedTokenIds,
      keptTokenIds: timeInfo.keptTokenIds,
      x: rect.left + rect.width / 2,
      y: Math.max(56, rect.top - 8),
    });
  };

  // 标注删除 / 恢复删除 / 划分大纲操作
  const clearNativeSelection = () => {
    setSelectionRange(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
  };

  // 非破坏性校对标注操作：建议删除（淡红蒙版+划线，不剪辑音频）、建议金句、标记颜色/划线、撤销标注
  const handleSelectProofreadAuthor = useCallback(
    (name: string) => {
      const clean = name.trim();
      setCustomAuthorName(clean);
      try {
        if (clean) {
          localStorage.setItem('podcraft_proofread_author_name', clean);
        } else {
          localStorage.removeItem('podcraft_proofread_author_name');
        }
      } catch {
        // ignore
      }
      setShowAuthorPicker(false);
    },
    []
  );

  const handleSuggestDeleteTokens = useCallback(
    (target: {
      keptTokenIds: string[];
      sourceStartMs: number;
      sourceEndMs: number;
      speakerId: string;
      text: string;
    }) => {
      if (target.keptTokenIds.length === 0 || !onUpdateState) return;
      onUpdateState((prev) =>
        addProofreadAnnotation(prev, {
          kind: 'suggest_delete',
          markStyle: 'strikethrough',
          markColor: 'rose',
          tokenIds: target.keptTokenIds,
          sourceStartMs: target.sourceStartMs,
          sourceEndMs: target.sourceEndMs,
          speakerId: target.speakerId,
          quoteText: target.text,
          authorName: currentAuthorName,
          authorColor: currentAuthorColor,
          source: 'desktop',
        }).nextState
      );
      clearNativeSelection();
      closeContextMenu();
      onNotify?.(
        `🖍️ 已标注「建议删除」（提出人：${currentAuthorName}），原文保留未改动，已在剪辑台显示淡红色建议蒙版`
      );
    },
    [onUpdateState, currentAuthorName, currentAuthorColor, onNotify]
  );

  const handleSuggestHighlightTokens = useCallback(
    (target: {
      tokenIds: string[];
      sourceStartMs: number;
      sourceEndMs: number;
      speakerId: string;
      text: string;
    }) => {
      if (target.tokenIds.length === 0 || !onUpdateState) return;
      onUpdateState((prev) =>
        addProofreadAnnotation(prev, {
          kind: 'suggest_highlight',
          markStyle: 'underline',
          markColor: 'amber',
          tokenIds: target.tokenIds,
          sourceStartMs: target.sourceStartMs,
          sourceEndMs: target.sourceEndMs,
          speakerId: target.speakerId,
          quoteText: target.text,
          authorName: currentAuthorName,
          authorColor: currentAuthorColor,
          source: 'desktop',
        }).nextState
      );
      clearNativeSelection();
      closeContextMenu();
      onNotify?.(
        `✨ 已标注「待确认金句」（提出人：${currentAuthorName}），可在剪辑台确认采纳`
      );
    },
    [onUpdateState, currentAuthorName, currentAuthorColor, onNotify]
  );

  const handleColorMarkTokens = useCallback(
    (
      target: {
        tokenIds: string[];
        sourceStartMs: number;
        sourceEndMs: number;
        speakerId: string;
        text: string;
      },
      markColor: ProofreadMarkColor,
      markStyle: ProofreadMarkStyle,
      label: string
    ) => {
      if (target.tokenIds.length === 0 || !onUpdateState) return;
      onUpdateState((prev) =>
        addProofreadAnnotation(prev, {
          kind: 'color_mark',
          markStyle,
          markColor,
          tokenIds: target.tokenIds,
          sourceStartMs: target.sourceStartMs,
          sourceEndMs: target.sourceEndMs,
          speakerId: target.speakerId,
          quoteText: target.text,
          authorName: currentAuthorName,
          authorColor: currentAuthorColor,
          source: 'desktop',
        }).nextState
      );
      clearNativeSelection();
      closeContextMenu();
      onNotify?.(`🎨 已添加「${label}」标记（提出人：${currentAuthorName}）`);
    },
    [onUpdateState, currentAuthorName, currentAuthorColor, onNotify]
  );

  const handleRemoveAnnotationById = useCallback(
    (annotationId: string) => {
      if (!onUpdateState) return;
      onUpdateState((prev) => removeProofreadAnnotation(prev, annotationId));
      clearNativeSelection();
      closeContextMenu();
      onNotify?.('↩️ 已撤销该条校对标注');
    },
    [onUpdateState, onNotify]
  );

  const handleRestoreDeletedTokens = useCallback(
    (deletedIds: string[]) => {
      if (deletedIds.length === 0 || !onRestoreTokens) return;
      onRestoreTokens(deletedIds);
      clearNativeSelection();
      closeContextMenu();
      onNotify?.(`♻️ 已恢复 ${deletedIds.length} 处剪辑台已删片段`);
    },
    [onRestoreTokens, onNotify]
  );

  const handleOpenSplitOutlineModal = (startSec: number, quote: string) => {
    setOutlineSplitModal({
      startSec,
      quote,
      titleDraft: suggestOutlineTitleFromText(quote, documentSections.length + 1),
      summaryDraft: '',
    });
    clearNativeSelection();
    closeContextMenu();
  };

  const handleConfirmSplitOutline = () => {
    if (!outlineSplitModal || !onUpdateState) return;
    const nextTimeline = splitOutlineSectionAtTime(
      baseTimelineItems,
      outlineSplitModal.startSec,
      outlineSplitModal.titleDraft,
      outlineSplitModal.summaryDraft
    );
    onUpdateState((prev) => applyOutlineTimelineToProject(prev, nextTimeline));
    onNotify?.(`📑 已划定大纲模块「${outlineSplitModal.titleDraft.trim() || '新大纲章节'}」@${formatMmSs(outlineSplitModal.startSec)}`);
    setOutlineSplitModal(null);
  };

  const handleConfirmRenameOutline = (sectionId: string) => {
    const trimmed = editingSectionTitle.trim();
    setEditingSectionId(null);
    if (!trimmed || !onUpdateState) return;
    const nextTimeline = renameOutlineSection(baseTimelineItems, sectionId, trimmed);
    onUpdateState((prev) => applyOutlineTimelineToProject(prev, nextTimeline));
    onNotify?.(`✏️ 已更新大纲标题为「${trimmed}」`);
  };

  const handleRemoveOutlineSplit = (sectionId: string, title: string) => {
    if (!onUpdateState || baseTimelineItems.length <= 1) return;
    const nextTimeline = removeOutlineSection(baseTimelineItems, sectionId);
    onUpdateState((prev) => applyOutlineTimelineToProject(prev, nextTimeline));
    onNotify?.(`🔗 已将大纲「${title}」合并至上一模块`);
  };

  // 选中文字后按 Delete / Backspace 一键标注「建议删除」（不剪辑音频，联动剪辑台淡红蒙版）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (showCommentInput || outlineSplitModal || editingSectionId || showAuthorPicker) return;
      const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || (document.activeElement as HTMLElement | null)?.isContentEditable) {
        return;
      }
      if (selectionRange && selectionRange.keptTokenIds.length > 0 && onUpdateState) {
        e.preventDefault();
        handleSuggestDeleteTokens(selectionRange);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectionRange,
    showCommentInput,
    outlineSplitModal,
    editingSectionId,
    showAuthorPicker,
    onUpdateState,
    handleSuggestDeleteTokens,
  ]);

  // 添加批注（同步写入工程级校对标注，保留提出人）
  const handleCreateComment = () => {
    if (!selectionRange || !draftCommentText.trim()) return;
    const noteText = draftCommentText.trim();
    const newCmt: TextEditorReviewComment = {
      id: `cmt-${Date.now()}`,
      authorName: currentAuthorName,
      authorAvatar: currentAuthorName.slice(0, 1),
      authorColor: currentAuthorColor,
      targetQuote: selectionRange.text,
      targetParagraphId: selectionRange.paragraphId,
      content: noteText,
      createdAt: '刚刚',
      resolved: false,
      startSec: selectionRange.startSec,
      source: 'desktop',
    };
    setComments([newCmt, ...comments]);
    if (onUpdateState && selectionRange.tokenIds.length > 0) {
      onUpdateState((prev) =>
        addProofreadAnnotation(prev, {
          kind: 'color_mark',
          markStyle: 'underline',
          markColor: 'sky',
          tokenIds: selectionRange.tokenIds,
          sourceStartMs: selectionRange.sourceStartMs,
          sourceEndMs: selectionRange.sourceEndMs,
          speakerId: selectionRange.speakerId,
          quoteText: selectionRange.text,
          note: noteText,
          authorName: currentAuthorName,
          authorColor: currentAuthorColor,
          source: 'desktop',
        }).nextState
      );
    }
    setDraftCommentText('');
    setShowCommentInput(false);
    setSelectionRange(null);
  };

  // 解决批注
  const handleResolveComment = (cmtId: string) => {
    const target = comments.find((c) => c.id === cmtId);
    const nextResolved = target ? !target.resolved : true;
    setComments(
      comments.map((c) => (c.id === cmtId ? { ...c, resolved: nextResolved } : c))
    );
    void resolveCloudComment(projectShareKey, cmtId, nextResolved);
  };

  // 分享文稿到 Cloudflare 网页端
  const handlePublishToCloud = async () => {
    setShareErrorMsg(null);
    setShareStatusMsg(null);
    if (cloudUrlDraft.trim()) {
      setCloudBaseUrl(cloudUrlDraft.trim());
    }
    setIsSharingToCloud(true);
    try {
      const speakers = state.tracks.map((tr) => ({
        id: tr.id,
        name: tr.name || '发言人',
        color: tr.color || '#4f46e5',
        role: tr.role,
      }));
      const totalDurationSec =
        documentSections.length > 0
          ? documentSections[documentSections.length - 1].endSec
          : 0;
      const wordCount = documentSections.reduce((sum, sec) => sum + sec.wordCount, 0);

      if (
        shareAccessMode === 'password' &&
        !shareAccessPassword.trim() &&
        shareRecord?.accessMode !== 'password'
      ) {
        setShareErrorMsg('密码模式请设置至少 4 位的访问密码');
        setIsSharingToCloud(false);
        return;
      }

      const serializedSections = documentSections.map((sec) => ({
        id: sec.id,
        title: sec.title,
        summary: sec.summary || '',
        startSec: sec.startSec,
        endSec: sec.endSec,
        wordCount: sec.wordCount,
        paragraphs: sec.paragraphs.map((p) => {
          type SerializedSpan = {
            id: string;
            speakerId: string;
            speakerName: string;
            speakerColor: string;
            text: string;
            isFiller: boolean;
            deleted?: boolean;
            bleeped?: boolean;
            trackMuted?: boolean;
            proofreadStatus?: 'pending' | 'confirmed';
            proofreadKind?: 'delete' | 'highlight' | 'mark';
            proofreadColor?: string;
            proofreadAuthor?: string;
            startSec: number;
            endSec: number;
          };
          const mergedSpans: SerializedSpan[] = [];
          for (const tok of p.tokens) {
            const vis = tokenVisualMap.get(tok.tokenId);
            const tokDeleted = Boolean(tok.deleted);
            const tokBleeped = Boolean(tok.bleeped);
            const tokMuted = Boolean(tok.trackMuted);
            let proofreadStatus: 'pending' | 'confirmed' | undefined;
            let proofreadKind: 'delete' | 'highlight' | 'mark' | undefined;
            let proofreadColor: string | undefined;
            let proofreadAuthor: string | undefined;

            if (vis?.confirmedDeleted || tokDeleted) {
              proofreadStatus = 'confirmed';
              proofreadKind = 'delete';
              proofreadAuthor = vis?.confirmedDeletedBy || '剪辑台';
            } else if (vis?.confirmedHighlight) {
              proofreadStatus = 'confirmed';
              proofreadKind = 'highlight';
            } else if (vis?.pendingDeleteAnnotation) {
              proofreadStatus = 'pending';
              proofreadKind = 'delete';
              proofreadAuthor = vis.pendingDeleteAnnotation.authorName;
            } else if (vis?.pendingHighlightAnnotation) {
              proofreadStatus = 'pending';
              proofreadKind = 'highlight';
              proofreadAuthor = vis.pendingHighlightAnnotation.authorName;
            } else if (vis?.colorMarkAnnotation) {
              proofreadStatus = 'pending';
              proofreadKind = 'mark';
              const mc = vis.colorMarkAnnotation.markColor;
              proofreadColor =
                mc === 'amber'
                  ? '#f59e0b'
                  : mc === 'emerald'
                    ? '#10b981'
                    : mc === 'rose'
                      ? '#f43f5e'
                      : mc === 'purple'
                        ? '#a855f7'
                        : '#0ea5e9';
              proofreadAuthor = vis.colorMarkAnnotation.authorName;
            }

            const prev = mergedSpans[mergedSpans.length - 1];
            if (
              prev &&
              prev.speakerId === tok.speakerId &&
              Boolean(prev.isFiller) === Boolean(tok.isFiller) &&
              Boolean(prev.deleted) === tokDeleted &&
              Boolean(prev.bleeped) === tokBleeped &&
              Boolean(prev.trackMuted) === tokMuted &&
              prev.proofreadStatus === proofreadStatus &&
              prev.proofreadKind === proofreadKind &&
              prev.proofreadColor === proofreadColor &&
              prev.proofreadAuthor === proofreadAuthor
            ) {
              prev.text += tok.text;
              prev.endSec = tok.endSec;
            } else {
              mergedSpans.push({
                id: `span-${tok.tokenId}`,
                speakerId: tok.speakerId,
                speakerName: tok.speakerName,
                speakerColor: tok.speakerColor,
                text: tok.text,
                isFiller: Boolean(tok.isFiller),
                ...(tokDeleted ? { deleted: true } : {}),
                ...(tokBleeped ? { bleeped: true } : {}),
                ...(tokMuted ? { trackMuted: true } : {}),
                ...(proofreadStatus ? { proofreadStatus } : {}),
                ...(proofreadKind ? { proofreadKind } : {}),
                ...(proofreadColor ? { proofreadColor } : {}),
                ...(proofreadAuthor ? { proofreadAuthor } : {}),
                startSec: tok.startSec,
                endSec: tok.endSec,
              });
            }
          }
          return {
            id: p.id,
            sectionId: p.sectionId,
            startSec: p.startSec,
            endSec: p.endSec,
            charCount: p.charCount,
            spans: mergedSpans,
          };
        }),
      }));

      const rec = await shareTranscriptToCloud({
        projectKey: projectShareKey,
        title: state.projectTitle || '未命名播客文稿',
        projectName: state.projectTitle || '未命名播客文稿',
        ownerOpenId: accountSession?.user.id || '',
        ownerNickname: accountSession?.user.nickname || '',
        requireWechatAuth: false,
        accessMode: shareAccessMode,
        accessPassword: shareAccessPassword.trim() || undefined,
        speakers,
        sections: serializedSections,
        totalDurationSec,
        wordCount,
        initialComments: comments.map((c) => ({
          id: c.id,
          authorName: c.authorName,
          authorAvatar: c.authorAvatar,
          authorColor: c.authorColor,
          targetParagraphId: c.targetParagraphId,
          targetQuote: c.targetQuote,
          content: c.content,
          resolved: c.resolved,
        })),
      });

      setShareRecord(rec);
      setShareStatusMsg(
        '已自动上传文稿到 Cloudflare 网页端！可将下方链接发给嘉宾或制作人在线查看与修改。'
      );
      onNotify?.('文稿已自动上传到 Cloudflare 网页端');
    } catch (err) {
      setShareErrorMsg(err instanceof Error ? err.message : '分享失败');
    } finally {
      setIsSharingToCloud(false);
    }
  };

  // 从网页端拉取最新备注同步回剪辑师（校对模式绝不改写文字本身，仅同步为校对标注与批注，保留提出人）
  const handleSyncCloudComments = async () => {
    setShareErrorMsg(null);
    setShareStatusMsg(null);
    setIsSyncingComments(true);
    try {
      const { comments: remoteComments } = await syncCommentsFromCloud(projectShareKey);
      const noteTypeLabel: Record<string, string> = {
        cut: '[建议删减] ',
        typo: '[错字标注] ',
        highlight: '[建议金句] ',
        comment: '',
      };

      // 将网页端建议标注映射写入工程 documentAnnotations（按时间区间对齐 tokenIds）
      if (onUpdateState && remoteComments.length > 0) {
        onUpdateState((prev) => {
          let next = prev;
          for (const rc of remoteComments) {
            if (rc.resolved) continue;
            const startMs = Math.max(0, Math.round((rc.startSec || 0) * 1000));
            const endMs = Math.max(startMs + 200, Math.round((rc.endSec || rc.startSec || 0) * 1000));
            const matchedIds: string[] = [];
            for (const b of prev.blocks) {
              for (const tok of b.tokens) {
                if (tok.type !== 'word') continue;
                const mid = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
                if (mid >= startMs - 50 && mid <= endMs + 50) {
                  matchedIds.push(tok.id);
                }
              }
            }
            if (matchedIds.length === 0) continue;
            const kind =
              rc.noteType === 'cut'
                ? 'suggest_delete'
                : rc.noteType === 'highlight'
                  ? 'suggest_highlight'
                  : 'color_mark';
            next = addProofreadAnnotation(next, {
              kind,
              markStyle:
                kind === 'suggest_delete'
                  ? 'strikethrough'
                  : kind === 'suggest_highlight'
                    ? 'underline'
                    : 'highlight',
              markColor:
                kind === 'suggest_delete'
                  ? 'rose'
                  : kind === 'suggest_highlight'
                    ? 'amber'
                    : 'sky',
              tokenIds: matchedIds,
              sourceStartMs: startMs,
              sourceEndMs: endMs,
              quoteText: rc.targetQuote,
              note: rc.content,
              authorName: rc.authorName || '网页协作者',
              authorColor: rc.authorColor || pickProofreadAuthorColor(rc.authorName || '网页协作者'),
              source: rc.source || 'web',
              externalId: rc.id,
            }).nextState;
          }
          return next;
        });
      }

      setComments((prev) => {
        const existingMap = new Map(prev.map((c) => [c.id, c]));
        let addedCount = 0;

        for (const rc of remoteComments) {
          const prefix = rc.source === 'web' ? noteTypeLabel[rc.noteType] || '' : '';
          const mapped: TextEditorReviewComment = {
            id: rc.id,
            authorName: rc.authorName,
            authorAvatar: rc.authorAvatar,
            authorColor: rc.authorColor,
            targetQuote: rc.targetQuote,
            targetParagraphId: rc.targetParagraphId,
            content: `${prefix}${rc.content}`,
            createdAt: rc.createdAt.replace('T', ' ').slice(5, 16),
            resolved: rc.resolved,
            startSec: rc.startSec,
            noteType: rc.noteType,
            source: rc.source,
          };
          if (!existingMap.has(rc.id)) {
            addedCount += 1;
          }
          existingMap.set(rc.id, mapped);
        }

        const merged = Array.from(existingMap.values());
        onNotify?.(
          addedCount > 0
            ? `已同步网页端最新批注：新增 ${addedCount} 条（共 ${merged.length} 条，原文保持未改字）`
            : `网页端批注已是最新（共 ${merged.length} 条）`
        );
        return merged;
      });
      setShowComments(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步备注失败';
      setShareErrorMsg(msg);
      onNotify?.(msg);
    } finally {
      setIsSyncingComments(false);
    }
  };

  // 平滑定位到指定章节
  const scrollToSection = (secId: string, startSec: number) => {
    setActiveSectionId(secId);
    onSeekToSec(startSec);
    const el = document.getElementById(secId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const formatSec = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const resolveHighlightEditedSec = (hl: HighlightClip): number => {
    const hlSrcSec = hl.sourceStartMs / 1000;
    const span = timeline.playbackSpans.find(
      (s) => hlSrcSec >= s.sourceStartSec - 0.05 && hlSrcSec <= s.sourceEndSec + 0.05
    );
    return span ? span.editedStartSec + Math.max(0, hlSrcSec - span.sourceStartSec) : hlSrcSec;
  };

  // 点击文字跳转下方播放台对应位置
  const handleWordClick = (
    e: React.MouseEvent,
    startSec: number,
    endSec: number,
    speakerId: string
  ) => {
    // 若用户正在划选文字（鼠标拖拽选区），则不触发单字跳转，保持划词气泡浮层正常操作
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      return;
    }
    e.stopPropagation();
    onSeekToSec(startSec);
    onFocusWaveformBlock?.(startSec, endSec, speakerId, startSec, true);
  };

  const totalChars = documentSections.reduce((sum, s) => sum + s.wordCount, 0);
  const unresolvedCommentsCount = comments.filter((c) => !c.resolved).length;

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-zinc-950 text-zinc-100 select-text">
      {/* 1. 左侧导航栏（支持 章节大纲 与 金句高光 切换） */}
      {showOutline && (
        <aside className="w-80 border-r border-zinc-800/80 bg-zinc-900/60 flex flex-col shrink-0">
          {/* 顶部 Tab 切换器 */}
          <div className="p-2.5 border-b border-zinc-800 bg-zinc-950/70 space-y-2">
            <div className="flex items-center gap-1 bg-zinc-900 p-1 rounded-lg border border-zinc-800">
              <button
                type="button"
                onClick={() => setSidebarTab('outline')}
                className={`flex-1 py-1 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  sidebarTab === 'outline'
                    ? 'bg-indigo-600/30 text-indigo-200 border border-indigo-500/40 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <ListTree className="w-3.5 h-3.5 text-indigo-400" />
                <span>章节大纲</span>
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('highlights')}
                className={`flex-1 py-1 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  sidebarTab === 'highlights'
                    ? 'bg-purple-600/30 text-purple-200 border border-purple-500/40 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Quote className="w-3.5 h-3.5 text-purple-400" />
                <span>金句高光</span>
                {state.highlights.length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-purple-500/25 text-purple-300 font-mono">
                    {state.highlights.length}
                  </span>
                )}
              </button>
            </div>

            {/* 对应 Tab 的功能按钮 */}
            <div className="flex items-center justify-between px-0.5">
              {sidebarTab === 'outline' ? (
                <>
                  <span className="text-[11px] font-bold text-zinc-300 uppercase tracking-wider">
                    Shownotes 章节 ({documentSections.length})
                  </span>
                  {onOpenAiTimeline ? (
                    <button
                      type="button"
                      onClick={onOpenAiTimeline}
                      className="text-[10px] text-amber-300 hover:text-amber-200 bg-amber-500/15 hover:bg-amber-500/25 px-2 py-0.5 rounded border border-amber-500/30 flex items-center gap-1 cursor-pointer transition font-medium shadow-xs"
                      title="点击打开 AI 时间轴编辑与智能提炼"
                    >
                      <Sparkles className="w-3 h-3 text-amber-400" />
                      <span>AI生成时间轴</span>
                    </button>
                  ) : (
                    <span className="text-[10px] text-indigo-400/90 bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20">
                      AI语义聚合
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className="text-[11px] font-bold text-zinc-300">
                    本期金句序列 ({state.highlights.length})
                  </span>
                  <div className="flex items-center gap-1">
                    {onCopyQuotes && state.highlights.length > 0 && (
                      <button
                        type="button"
                        onClick={onCopyQuotes}
                        className="text-[10px] text-zinc-400 hover:text-zinc-200 bg-zinc-800/80 hover:bg-zinc-700 px-1.5 py-0.5 rounded border border-zinc-700 flex items-center gap-1 cursor-pointer transition"
                        title="复制全部金句到剪贴板"
                      >
                        <Copy className="w-2.5 h-2.5" />
                        <span>复制</span>
                      </button>
                    )}
                    {onAiAutoFillHighlights && (
                      <button
                        type="button"
                        onClick={onAiAutoFillHighlights}
                        className="text-[10px] text-purple-300 hover:text-purple-200 bg-purple-500/15 hover:bg-purple-500/25 px-2 py-0.5 rounded border border-purple-500/30 flex items-center gap-1 cursor-pointer transition font-medium"
                        title="AI 智能自动提炼抓取本期爆点金句"
                      >
                        <Sparkles className="w-2.5 h-2.5 text-purple-400" />
                        <span>AI提炼</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Tab 1: 章节大纲列表 */}
          {sidebarTab === 'outline' && (
            <>
              <div className="flex-1 overflow-y-auto p-2 space-y-1">
                {documentSections.map((sec, idx) => {
                  const isSelected = activeSectionId === sec.id;
                  const hasReviewIssue = comments.some(
                    (c) => !c.resolved && c.targetQuote.includes(sec.title)
                  );

                  return (
                    <div
                      key={sec.id}
                      onClick={() => scrollToSection(sec.id, sec.startSec)}
                      onContextMenu={(e) => {
                        const items: ContextMenuItem[] = [
                          {
                            type: 'header',
                            id: `hdr-sec-${sec.id}`,
                            label: `大纲 · ${sec.title}`,
                            meta: formatSec(sec.startSec),
                          },
                          {
                            type: 'action',
                            id: 'sec-play',
                            label: '从章节起点播放',
                            icon: Play,
                            tone: 'emerald',
                            onSelect: () => handleJumpAndPlay(sec.startSec),
                          },
                          {
                            type: 'action',
                            id: 'sec-scroll',
                            label: '滚动定位到该章节',
                            icon: CornerDownRight,
                            onSelect: () => scrollToSection(sec.id, sec.startSec),
                          },
                          {
                            type: 'action',
                            id: 'sec-copy',
                            label: '复制章节标题与时间码',
                            icon: Copy,
                            onSelect: () => {
                              void copyTextToClipboard(
                                `${formatSec(sec.startSec)} ${sec.title}`
                              ).then((ok) => {
                                if (ok) onNotify?.('已复制章节标题与时间码');
                              });
                            },
                          },
                        ];
                        if (onUpdateState && editingSectionId !== sec.id) {
                          items.push({ type: 'separator', id: 'sep-sec-1' });
                          items.push({
                            type: 'action',
                            id: 'sec-rename',
                            label: '重命名大纲模块…',
                            icon: Pencil,
                            tone: 'primary',
                            onSelect: () => {
                              setEditingSectionId(sec.id);
                              setEditingSectionTitle(sec.title);
                            },
                          });
                          if (idx > 0 && baseTimelineItems.length > 1) {
                            items.push({
                              type: 'action',
                              id: 'sec-merge-prev',
                              label: '合并到上一大纲模块',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: () => handleRemoveOutlineSplit(sec.id, sec.title),
                            });
                          }
                        }
                        openContextMenuFromEvent(e, items);
                      }}
                      className={`px-2.5 py-2 rounded-lg text-xs cursor-pointer transition flex items-start justify-between group border ${
                        isSelected
                          ? 'bg-indigo-950/40 border-indigo-500/50 text-indigo-200'
                          : 'border-transparent hover:border-zinc-700/60 hover:bg-zinc-800/80 text-zinc-300'
                      }`}
                    >
                      <div className="min-w-0 flex-1 pr-1">
                        {editingSectionId === sec.id ? (
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              value={editingSectionTitle}
                              onChange={(e) => setEditingSectionTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleConfirmRenameOutline(sec.id);
                                if (e.key === 'Escape') setEditingSectionId(null);
                              }}
                              onBlur={() => handleConfirmRenameOutline(sec.id)}
                              autoFocus
                              className="w-full px-1.5 py-0.5 rounded bg-zinc-950 border border-indigo-500 text-xs text-zinc-100 outline-none"
                            />
                          </div>
                        ) : (
                          <div className="font-semibold truncate group-hover:text-indigo-300">
                            {idx + 1}. {sec.title}
                          </div>
                        )}
                        {sec.summary && (
                          <div className="text-[10px] text-zinc-500 truncate mt-0.5">
                            {sec.summary}
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-[10px] text-zinc-500 mt-1 font-mono">
                          <span>@{formatSec(sec.startSec)}</span>
                          <span>·</span>
                          <span>{sec.wordCount} 字</span>
                          <span>·</span>
                          <span>{sec.paragraphs.length} 段</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 mt-0.5">
                        {onUpdateState && editingSectionId !== sec.id && (
                          <div
                            className="hidden group-hover:flex items-center gap-0.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSectionId(sec.id);
                                setEditingSectionTitle(sec.title);
                              }}
                              title="重命名大纲模块"
                              className="p-1 rounded hover:bg-zinc-700 text-zinc-400 hover:text-indigo-300 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            {idx > 0 && baseTimelineItems.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveOutlineSplit(sec.id, sec.title)}
                                title="合并到上一大纲模块"
                                className="p-1 rounded hover:bg-zinc-700 text-zinc-400 hover:text-rose-300 cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}
                        {hasReviewIssue && (
                          <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" title="该节有待处理批注" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 发言人色板对照表 */}
              <div className="p-3 border-t border-zinc-800 bg-zinc-950/40 shrink-0">
                <div className="text-[11px] font-bold text-zinc-400 mb-2 flex items-center justify-between">
                  <span className="flex items-center gap-1">
                    <Users className="w-3 h-3 text-zinc-500" />
                    <span>发言人字体着色</span>
                  </span>
                  <span className="text-[10px] text-zinc-500">{state.tracks.length} 位角色</span>
                </div>
                <div className="space-y-1.5">
                  {state.tracks.map((tr) => (
                    <div key={tr.id} className="flex items-center justify-between text-xs px-1.5 py-1 rounded bg-zinc-900/40">
                      <div className="flex items-center gap-2 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0 shadow-xs"
                          style={{ backgroundColor: tr.color || '#6366f1' }}
                        />
                        <span
                          className="font-medium truncate"
                          style={{ color: colorMode === 'colored' ? tr.color || '#6366f1' : '#e4e4e7' }}
                        >
                          {tr.name}
                        </span>
                      </div>
                      <span className="text-[10px] text-zinc-500 shrink-0">
                        {tr.role === 'host' ? '主讲' : '嘉宾'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Tab 2: 金句高光列表（区分剪辑台已确认与文稿待确认建议） */}
          {sidebarTab === 'highlights' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
                {/* 待确认金句建议 */}
                {pendingHighlightAnnotations.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between px-1 text-[10px] font-semibold text-amber-300">
                      <span>待确认金句建议 ({pendingHighlightAnnotations.length})</span>
                      <span className="text-[9px] text-amber-400/80">需剪辑台采纳</span>
                    </div>
                    {pendingHighlightAnnotations.map((ann) => {
                      const sp = ann.speakerId ? speakerMap[ann.speakerId] : undefined;
                      const startFmt = formatMmSs(ann.sourceStartMs / 1000);
                      const endFmt = formatMmSs(ann.sourceEndMs / 1000);
                      const editedRange = resolveHighlightEditedRangeSec(timeline, {
                        sourceStartMs: ann.sourceStartMs,
                        sourceEndMs: ann.sourceEndMs,
                        durationSec: Math.max(0.1, (ann.sourceEndMs - ann.sourceStartMs) / 1000),
                      });
                      return (
                        <div
                          key={ann.id}
                          onClick={() => handleJumpAndPlay(editedRange.startSec)}
                          className="p-2 rounded-lg border border-dashed border-amber-400/60 bg-amber-500/8 hover:bg-amber-500/15 transition cursor-pointer space-y-1"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <div className="flex items-center gap-1 min-w-0">
                              <span
                                className="px-1 py-0.2 rounded border border-dashed border-amber-400/60 bg-amber-500/15 text-amber-200 font-medium shrink-0"
                              >
                                待金句
                              </span>
                              <span
                                className="px-1.5 py-0.2 rounded-full text-[9px] font-medium text-white shrink-0"
                                style={{ backgroundColor: ann.authorColor }}
                              >
                                {ann.authorName}
                              </span>
                              {sp && <span className="text-zinc-400 truncate">{sp.name}</span>}
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveAnnotationById(ann.id);
                              }}
                              title="撤销该金句建议"
                              className="p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                          <p className="text-xs text-amber-100/90 leading-snug line-clamp-2">
                            “{ann.quoteText}”
                          </p>
                          <div className="flex items-center justify-between text-[10px] text-zinc-500 font-mono">
                            <span>{startFmt} ~ {endFmt}</span>
                            {onJumpToMultitrackSpan && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onJumpToMultitrackSpan(editedRange.startSec, editedRange.endSec, ann.speakerId);
                                }}
                                className="text-amber-300 hover:text-amber-200 underline cursor-pointer font-sans"
                              >
                                去剪辑台确认
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* 剪辑台已确认金句 */}
                <div className="space-y-1.5">
                  {pendingHighlightAnnotations.length > 0 && (
                    <div className="px-1 text-[10px] font-semibold text-purple-300">
                      ✓ 剪辑台已确认金句 ({state.highlights.length})
                    </div>
                  )}
                  {state.highlights.length === 0 ? (
                    <div className="p-4 rounded-xl border border-dashed border-zinc-800 text-xs text-zinc-500 text-center leading-relaxed bg-zinc-950/40 my-2">
                      <Quote className="w-6 h-6 text-zinc-600 mx-auto mb-2 opacity-50" />
                      <p className="font-semibold text-zinc-400 mb-1">暂无已确认金句</p>
                      <p className="text-[11px] text-zinc-500">
                        在正文划选文字可标注「建议金句」，剪辑台确认采纳后将反向同步至此并标实线！
                      </p>
                    </div>
                  ) : (
                    state.highlights.map((hl, idx) => {
                      const sp = speakerMap[hl.speakerId];
                      const spColor = sp?.color || '#a855f7';
                      const spName = sp?.name || hl.speakerName;
                      const startFormatted = formatMmSs(hl.sourceStartMs / 1000);
                      const endFormatted = formatMmSs(hl.sourceEndMs / 1000);
                      const proposer =
                        hl.proposedBy || (hl.selectionSource === 'ai_auto' ? 'AI提炼' : '剪辑台');

                      return (
                        <div
                          key={hl.id}
                          onContextMenu={(e) => {
                            const items: ContextMenuItem[] = [
                              {
                                type: 'header',
                                id: `hdr-hl-${hl.id}`,
                                label: `金句 · ${spName}`,
                                meta: startFormatted,
                              },
                              {
                                type: 'action',
                                id: 'hl-play',
                                label: '跳转并试听金句',
                                icon: Play,
                                tone: 'emerald',
                                onSelect: () => handleJumpAndPlay(resolveHighlightEditedSec(hl)),
                              },
                              {
                                type: 'action',
                                id: 'hl-edit',
                                label: '波形精细编辑…',
                                icon: Pencil,
                                tone: 'purple',
                                onSelect: () => {
                                  if (onOpenHighlightEditModal) {
                                    onOpenHighlightEditModal(hl);
                                  } else {
                                    setLocalEditingHighlight(hl);
                                  }
                                },
                              },
                              {
                                type: 'action',
                                id: 'hl-copy',
                                label: '复制金句文案',
                                icon: Copy,
                                onSelect: () => {
                                  void copyTextToClipboard(hl.text).then((ok) => {
                                    if (ok) onNotify?.('已复制金句文案');
                                  });
                                },
                              },
                            ];
                            if (onRemoveHighlight) {
                              items.push({ type: 'separator', id: 'sep-hl-1' });
                              items.push({
                                type: 'action',
                                id: 'hl-remove',
                                label: '移出金句列表',
                                icon: Trash2,
                                tone: 'danger',
                                onSelect: () => onRemoveHighlight(hl.id),
                              });
                            }
                            openContextMenuFromEvent(e, items);
                          }}
                          className="group p-2.5 rounded-lg border border-purple-500/35 bg-zinc-900/90 hover:border-purple-400/70 transition space-y-1.5"
                        >
                          {/* 金句头部信息与操作栏 */}
                          <div className="flex items-center justify-between gap-1.5 text-[11px]">
                            <div
                              onClick={() => {
                                handleJumpAndPlay(resolveHighlightEditedSec(hl));
                              }}
                              title="点击定位并试听该条金句"
                              className="flex items-center gap-1.5 min-w-0 cursor-pointer flex-1"
                            >
                              <span className="px-1 py-0.2 rounded bg-purple-600/30 border border-purple-400/50 text-purple-200 text-[9px] font-semibold shrink-0">
                                ✓已确认
                              </span>
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: spColor }}
                              />
                              <span className="font-semibold text-zinc-100 truncate">
                                {spName}
                              </span>
                              <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-purple-500/15 text-purple-300 font-semibold shrink-0">
                                {startFormatted} ~ {endFormatted}
                              </span>
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleJumpAndPlay(resolveHighlightEditedSec(hl));
                                }}
                                title="立即试听播放该条金句"
                                className="p-1 rounded text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/20 transition cursor-pointer"
                              >
                                <Play className="w-3 h-3 fill-current" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (onOpenHighlightEditModal) {
                                    onOpenHighlightEditModal(hl);
                                  } else {
                                    setLocalEditingHighlight(hl);
                                  }
                                }}
                                title="点开波形弹窗，拖动各个音轨编辑"
                                className="p-1 rounded text-purple-400 hover:text-purple-200 hover:bg-purple-500/20 transition cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!onUpdateState || idx === 0) return;
                                  onUpdateState((p) => {
                                    const next = [...p.highlights];
                                    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                    return { ...p, highlights: next };
                                  });
                                }}
                                disabled={idx === 0}
                                title="上移顺序"
                                className="p-1 text-zinc-500 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!onUpdateState || idx >= state.highlights.length - 1) return;
                                  onUpdateState((p) => {
                                    const next = [...p.highlights];
                                    [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                    return { ...p, highlights: next };
                                  });
                                }}
                                disabled={idx >= state.highlights.length - 1}
                                title="下移顺序"
                                className="p-1 text-zinc-500 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (onRemoveHighlight) {
                                    onRemoveHighlight(hl.id);
                                  } else if (onUpdateState) {
                                    onUpdateState((p) => ({
                                      ...p,
                                      highlights: p.highlights.filter((h) => h.id !== hl.id),
                                    }));
                                  }
                                }}
                                title="从金句列表移除"
                                className="p-1 text-zinc-500 hover:text-red-400 transition cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          {/* 金句台词文本 */}
                          <p
                            onClick={() => {
                              if (onSeekToHighlight) {
                                onSeekToHighlight(hl);
                              } else {
                                onSeekToSec(resolveHighlightEditedSec(hl));
                              }
                            }}
                            className="text-xs text-zinc-200 leading-snug line-clamp-2 select-text cursor-pointer hover:text-purple-200"
                          >
                            “{hl.text}”
                          </p>
                          <div className="flex items-center justify-between text-[10px] text-zinc-500">
                            <span>提出人：{proposer}</span>
                            <span>{hl.durationSec.toFixed(1)}s</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* 金句统计与冷开场说明 */}
              {state.highlights.length > 0 && (
                <div className="p-3 border-t border-zinc-800 bg-zinc-950/60 shrink-0 text-[11px] text-zinc-400 space-y-1">
                  <div className="flex items-center justify-between">
                    <span>纯金句总时长</span>
                    <span className="font-mono text-zinc-200 font-bold">
                      {state.highlights.reduce((acc, h) => acc + h.durationSec, 0).toFixed(1)}s
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-zinc-500">
                    <span>高光片头预估 (含前后奏+间隔)</span>
                    <span className="font-mono text-purple-300 font-semibold">
                      {timeline.coldOpenDurationSec.toFixed(1)}s
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      )}

      {/* 2. 中间出版级沉浸正文画布（按 Section 组织，内容聚合成自然段） */}
      <main className="flex-1 flex flex-col min-w-0 bg-zinc-950 overflow-hidden">
        {/* 顶部轻量工具条 */}
        <div className="relative z-20 min-h-11 px-4 py-1.5 border-b border-zinc-800/80 bg-zinc-900/50 flex flex-wrap items-center justify-between shrink-0 gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            {/* 折叠/展开左侧大纲 */}
            <button
              onClick={() => setShowOutline((v) => !v)}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer transition ${
                showOutline
                  ? 'bg-zinc-800 text-zinc-200 border border-zinc-700'
                  : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/50'
              }`}
              title={showOutline ? '收起左侧章节大纲' : '展开左侧章节大纲'}
            >
              <ListTree className="w-3.5 h-3.5" />
            </button>

            {/* AI 生成时间轴按钮 */}
            {onOpenAiTimeline && (
              <button
                onClick={onOpenAiTimeline}
                className="px-3 py-1 rounded-lg text-xs font-semibold bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-white shadow-sm flex items-center gap-1.5 transition cursor-pointer"
                title="使用 AI 智能提取并生成全期节目精剪时间轴（含章节概括与小宇宙/Apple Podcasts标准格式导出）"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-100" />
                <span>AI 生成时间轴</span>
              </button>
            )}

            <div className="h-4 w-px bg-zinc-800 mx-0.5" />

            {(onTogglePlay || onChangePlaybackRate) && (
              <div className="inline-flex items-center gap-1 bg-zinc-950/90 px-1.5 py-0.5 rounded-lg border border-zinc-800">
                {onTogglePlay && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onTogglePlay();
                    }}
                    title="播放 / 暂停 (快捷键: Space)"
                    className={`px-2 py-0.5 rounded text-xs font-semibold flex items-center gap-1 cursor-pointer transition ${
                      isPlaying
                        ? 'bg-amber-500 text-zinc-950'
                        : 'bg-blue-600 hover:bg-blue-500 text-white'
                    }`}
                  >
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    <span>{isPlaying ? '暂停' : '播放'}</span>
                  </button>
                )}
                {onChangePlaybackRate && (
                  <div
                    title="倍速播放且锁定不变调（快捷键: [ / ]）"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700/80 text-[11px] text-zinc-200"
                  >
                    <Gauge className="w-3 h-3 text-blue-400 shrink-0" />
                    <select
                      value={state.playbackRate || 1.0}
                      disabled={state.tracks.length === 0}
                      onChange={(e) => onChangePlaybackRate(Number(e.target.value))}
                      className="bg-transparent font-mono font-semibold text-[11px] text-zinc-100 focus:outline-none cursor-pointer disabled:opacity-40"
                    >
                      {PLAYBACK_RATES.map((r) => (
                        <option key={r} value={r} className="bg-zinc-900 text-zinc-100">
                          {r}x
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {onToggleAutoCruise && (
                  <button
                    type="button"
                    disabled={state.tracks.length === 0}
                    onClick={onToggleAutoCruise}
                    title={
                      state.autoCruiseEnabled
                        ? `自动挡扫听已开启：原速起步与回听，连续播放 ${state.autoCruiseDelaySec ?? 5}s 后自动加速至 ${state.autoCruiseTargetRate ?? 1.5}x（点击关闭）`
                        : `开启自动挡扫听：原速起步与剪辑回听，连续播放 ${state.autoCruiseDelaySec ?? 5}s 后自动加速至 ${state.autoCruiseTargetRate ?? 1.5}x`
                    }
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition cursor-pointer disabled:opacity-40 ${
                      state.autoCruiseEnabled
                        ? isPlaying && (state.playbackRate || 1.0) > 1.01
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 shadow-sm'
                          : 'bg-emerald-600/20 border-emerald-500/45 text-emerald-200'
                        : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200 hover:border-zinc-600'
                    }`}
                  >
                    <span>
                      {state.autoCruiseEnabled && isPlaying && (state.playbackRate || 1.0) > 1.01
                        ? `⚡ 自动挡 ${state.playbackRate}x`
                        : '🚗 自动挡'}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* 色彩区分发言人切换 */}
            <button
              onClick={() => setColorMode(colorMode === 'colored' ? 'monochrome' : 'colored')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                colorMode === 'colored'
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                  : 'bg-zinc-800 text-zinc-400 border border-zinc-700'
              }`}
              title="切换按发言人着色字体 / 沉浸纯黑正文字体"
            >
              <Palette className="w-3.5 h-3.5" />
              <span>{colorMode === 'colored' ? '彩色发言人字' : '纯黑正文字'}</span>
            </button>

            {/* 隐藏口水词开关 */}
            <button
              onClick={onToggleHideFillerWords}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                hideFillerWords
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-zinc-200'
              }`}
              title={hideFillerWords ? '当前已隐藏全部语气词/口水词' : '点击隐藏口水词（嗯、啊、那个等）'}
            >
              {hideFillerWords ? <EyeOff className="w-3.5 h-3.5 text-amber-400" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{hideFillerWords ? '已过滤口水词' : '过滤口水词'}</span>
            </button>

            {/* 仅保留主发言开关 */}
            <button
              onClick={() => {
                setHideOverlapBackchannels((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem('podcraft_hide_overlap_backchannels', String(next));
                  } catch {}
                  return next;
                });
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                hideOverlapBackchannels
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                  : 'bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-zinc-200'
              }`}
              title={
                hideOverlapBackchannels
                  ? '当前已开启「仅保留主发言」：自动过滤重叠发言中副轨插入的附和短句，保持主发言连贯'
                  : '点击开启「仅保留主发言」，过滤副轨重叠插入的短句'
              }
            >
              <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
              <span>{hideOverlapBackchannels ? '仅保留主发言(已藏短句)' : '显示重叠短句'}</span>
            </button>

            {/* 显示/隐藏剪辑台已确认删除片段 */}
            <button
              type="button"
              onClick={() => setShowConfirmedEdits((v) => !v)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                showConfirmedEdits
                  ? 'bg-zinc-800 text-zinc-100 border border-zinc-600'
                  : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
              }`}
              title={
                showConfirmedEdits
                  ? '当前正在反向同步显示剪辑台已确认删除的文稿（实线删除线）；点击隐藏'
                  : '当前已隐藏剪辑台已确认删除的文稿；点击显示以便对照'
              }
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>{showConfirmedEdits ? '已同步剪辑台' : '已藏剪辑台'}</span>
              {deletedWordCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-zinc-700 text-zinc-200 font-mono">
                  {deletedWordCount}
                </span>
              )}
            </button>

            {/* 当前校对人（意见提出人）选择器 */}
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => {
                  setAuthorDraftInput(customAuthorName);
                  setShowAuthorPicker((v) => !v);
                }}
                className="px-2.5 py-1 rounded-md text-xs font-medium bg-zinc-800/90 hover:bg-zinc-800 text-zinc-200 border border-zinc-700 flex items-center gap-1.5 cursor-pointer transition"
                title="设置当前校对意见提出人（将标记在划线、批注与同步的剪辑建议上）"
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: currentAuthorColor }}
                />
                <UserCheck className="w-3.5 h-3.5 text-indigo-400" />
                <span className="max-w-[90px] truncate">{currentAuthorName}</span>
              </button>
              {showAuthorPicker && (
                <div className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl p-2.5 space-y-2 text-xs">
                  <div className="text-[11px] font-semibold text-zinc-300">选择或输入意见提出人</div>
                  <div className="flex flex-wrap gap-1">
                    {accountSession?.user?.nickname && (
                      <button
                        type="button"
                        onClick={() => handleSelectProofreadAuthor('')}
                        className="px-2 py-0.5 rounded-full bg-indigo-600/25 border border-indigo-500/40 text-indigo-200 text-[11px] cursor-pointer hover:bg-indigo-600/40"
                      >
                        {accountSession.user.nickname} (账号)
                      </button>
                    )}
                    {state.tracks.map((tr) => (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => handleSelectProofreadAuthor(tr.name)}
                        className="px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-zinc-200 text-[11px] cursor-pointer hover:border-zinc-500"
                      >
                        {tr.name}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={authorDraftInput}
                      onChange={(e) => setAuthorDraftInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSelectProofreadAuthor(authorDraftInput);
                      }}
                      placeholder="自定义校对人姓名..."
                      className="flex-1 px-2 py-1 rounded bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleSelectProofreadAuthor(authorDraftInput)}
                      className="px-2 py-1 rounded bg-indigo-600 text-white text-[11px] font-medium hover:bg-indigo-500 cursor-pointer"
                    >
                      确定
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <div className="text-xs text-zinc-400 font-mono hidden sm:block">
              全篇共 {documentSections.length} 节 · 约 {totalChars} 字
            </div>

            {/* 折叠/展开右侧批注 */}
            <button
              onClick={() => setShowComments((v) => !v)}
              className={`px-2 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                showComments
                  ? 'bg-zinc-800 text-zinc-200 border border-zinc-700'
                  : 'text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/50'
              }`}
              title={showComments ? '隐藏右侧批注栏' : '显示右侧批注栏'}
            >
              <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
              <span>批注 {comments.length > 0 ? `(${comments.length})` : ''}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShareErrorMsg(null);
                setShareStatusMsg(null);
                setShowShareModal(true);
                if (getCloudBaseUrl() || cloudUrlDraft.trim()) {
                  void handlePublishToCloud();
                }
              }}
              className="px-2.5 py-1 rounded-md text-xs font-medium bg-sky-600/20 hover:bg-sky-600/35 text-sky-300 border border-sky-500/40 flex items-center gap-1.5 cursor-pointer transition"
              title="点击后自动上传文稿到 Cloudflare 网页端并生成分享链接"
            >
              <Share2 className="w-3.5 h-3.5 text-sky-400" />
              <span>分享网页</span>
            </button>

            {shareRecord && (
              <button
                type="button"
                onClick={() => void handleSyncCloudComments()}
                disabled={isSyncingComments}
                className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
                title="从网页端拉取最新备注同步回剪辑师"
              >
                <Cloud className={`w-3.5 h-3.5 text-emerald-400 ${isSyncingComments ? 'animate-pulse' : ''}`} />
                <span>{isSyncingComments ? '同步中...' : '同步备注'}</span>
              </button>
            )}

            {onRetranscribe && (
              <button
                type="button"
                onClick={onRetranscribe}
                className="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-200 border border-indigo-500/40 flex items-center gap-1.5 cursor-pointer transition shadow-xs"
                title="指定模型重新识别语音并刷新文稿"
              >
                <RefreshCw className="w-3.5 h-3.5 text-indigo-400" />
                <span>重新识别</span>
              </button>
            )}
          </div>
        </div>

        {/* 页面正文滚动区：出版级长文宽幅排版 */}
        <div className="flex-1 overflow-y-auto p-4 md:p-8 flex justify-center">
          <div
            onMouseUp={handleDocumentMouseUp}
            className="w-full max-w-5xl xl:max-w-6xl bg-zinc-900/40 border border-zinc-800/80 rounded-2xl shadow-2xl p-6 md:p-12 min-h-full transition-all"
          >
            {/* 文章主标题 */}
            <div className="mb-10 pb-6 border-b border-zinc-800">
              <div className="flex items-center gap-2 flex-wrap mb-2">
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                  校对模式 · 原文只读不改字
                </span>
                <span className="text-xs text-zinc-500">
                  划选文字可划线/标色、标注建议删除（淡红蒙版联动剪辑台）或建议金句；剪辑台已确认操作自动反向同步
                </span>
              </div>
              <h1 className="text-2xl md:text-3xl font-bold text-zinc-100 tracking-tight mb-3">
                {state.projectTitle || '未命名节目文稿'}
              </h1>
              {/* 校对状态图例栏：直观区分「待确认」与「剪辑台已确认」 */}
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-400 pt-2 border-t border-zinc-800/60">
                <span className="inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.2 rounded-xs bg-rose-500/15 text-rose-200 line-through decoration-rose-400 decoration-dashed border border-dashed border-rose-400/50">
                    待确认建议删
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.2 rounded-xs bg-zinc-800 text-zinc-400 line-through decoration-red-500 decoration-solid border border-zinc-700">
                    ✓ 剪辑台已剪除
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.2 rounded-xs bg-amber-400/12 text-amber-200 underline decoration-amber-400 decoration-dashed underline-offset-4 border border-dashed border-amber-400/40">
                    待确认金句
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.2 rounded-xs bg-purple-500/22 text-purple-200 underline decoration-purple-400 decoration-solid underline-offset-4 border border-purple-500/40">
                    ✓ 剪辑台已确认金句
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.2 rounded-xs bg-sky-500/15 text-sky-200 underline decoration-sky-400 underline-offset-4">
                    标色 / 划线重点
                  </span>
                </span>
              </div>
            </div>

            {/* 按 Section 渲染自然段长文 */}
            <div className="space-y-12">
              {documentSections.map((sec, sIdx) => (
                <section key={sec.id} id={sec.id} className="space-y-5">
                  {/* Section 标题与时间跳转 */}
                  <div className="flex items-center justify-between border-b border-zinc-800/60 pb-2 group/sec">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="text-xs font-bold text-indigo-400 font-mono shrink-0">
                        {String(sIdx + 1).padStart(2, '0')}.
                      </span>
                      {editingSectionId === sec.id ? (
                        <input
                          type="text"
                          value={editingSectionTitle}
                          onChange={(e) => setEditingSectionTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleConfirmRenameOutline(sec.id);
                            if (e.key === 'Escape') setEditingSectionId(null);
                          }}
                          onBlur={() => handleConfirmRenameOutline(sec.id)}
                          autoFocus
                          className="flex-1 max-w-md px-2 py-0.5 rounded bg-zinc-950 border border-indigo-500 text-base font-bold text-zinc-100 outline-none"
                        />
                      ) : (
                        <h2 className="text-lg font-bold text-zinc-100 truncate">{sec.title}</h2>
                      )}
                      {onUpdateState && editingSectionId !== sec.id && (
                        <div className="opacity-0 group-hover/sec:opacity-100 transition flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSectionId(sec.id);
                              setEditingSectionTitle(sec.title);
                            }}
                            title="重命名大纲模块"
                            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-indigo-300 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {sIdx > 0 && baseTimelineItems.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveOutlineSplit(sec.id, sec.title)}
                              title="合并到上一大纲模块"
                              className="px-1.5 py-0.5 rounded hover:bg-zinc-800 text-[11px] text-zinc-400 hover:text-rose-300 cursor-pointer"
                            >
                              合并上节
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => handleJumpAndPlay(sec.startSec)}
                      className="text-xs font-mono text-zinc-400 hover:text-indigo-300 flex items-center gap-1.5 cursor-pointer transition px-2 py-0.5 rounded bg-zinc-900/60 border border-zinc-800 hover:border-zinc-700 shrink-0"
                      title="点击从本章节开始播放"
                    >
                      <Play className="w-3 h-3 fill-current text-indigo-400" />
                      <span>@{formatSec(sec.startSec)}</span>
                    </button>
                  </div>

                  {sec.summary && (
                    <div className="text-xs text-zinc-400 bg-zinc-950/40 p-2.5 rounded-lg border-l-2 border-indigo-500/60 italic">
                      “{sec.summary}”
                    </div>
                  )}

                  {/* 自然段列表（零字间距紧凑排版，像正常小说/出版物一样连贯阅读） */}
                  <div className="space-y-6 text-[16px] leading-[1.85] text-left font-sans select-text [letter-spacing:0] [word-spacing:0]">
                    {sec.paragraphs.map((para) => (
                      <div
                        key={para.id}
                        id={para.id}
                        data-paragraph-id={para.id}
                        data-custom-context-menu="true"
                        onContextMenu={(e) => {
                          const sel = window.getSelection();
                          const selText = sel && !sel.isCollapsed ? sel.toString().trim() : '';
                          const isTextSelected = selText.length > 0;
                          const timeInfo = resolveSelectionTimeInfo(
                            para,
                            isTextSelected ? selText : para.spans.map((s) => s.text).join(''),
                            isTextSelected ? sel : null
                          );
                          if (timeInfo.text.length === 0) return;
                          const spName =
                            speakerMap[timeInfo.speakerId]?.name ||
                            para.spans[0]?.speakerName ||
                            '发言人';

                          const items: ContextMenuItem[] = [
                            {
                              type: 'header',
                              id: `hdr-para-${para.id}`,
                              label: isTextSelected ? `选中文本 · ${spName}` : `当前段落 · ${spName}`,
                              meta: `@${formatSec(timeInfo.startSec)}`,
                            },
                            {
                              type: 'action',
                              id: 'para-play',
                              label: '从此处播放审听',
                              icon: Play,
                              tone: 'emerald',
                              onSelect: () => handleJumpAndPlay(timeInfo.startSec),
                            },
                          ];

                          if (onJumpToMultitrackSpan) {
                            items.push({
                              type: 'action',
                              id: 'para-locate-wave',
                              label: '在音轨波形中定位',
                              icon: Clock,
                              tone: 'primary',
                              onSelect: () =>
                                onJumpToMultitrackSpan(
                                  timeInfo.sourceStartMs / 1000,
                                  timeInfo.sourceEndMs / 1000,
                                  timeInfo.speakerId
                                ),
                            });
                          }

                          items.push(
                            { type: 'separator', id: 'sep-para-1' },
                            {
                              type: 'action',
                              id: 'para-copy-plain',
                              label: isTextSelected ? '复制选中纯文本' : '复制本段文本',
                              icon: Copy,
                              onSelect: () => {
                                void copyTextToClipboard(timeInfo.text).then((ok) => {
                                  if (ok) onNotify?.('已复制文本内容');
                                });
                              },
                            },
                            {
                              type: 'action',
                              id: 'para-copy-quote',
                              label: '复制带时间戳引文',
                              icon: Quote,
                              onSelect: () => {
                                const quoted = `[${formatSec(timeInfo.startSec)}] ${spName}：${timeInfo.text}`;
                                void copyTextToClipboard(quoted).then((ok) => {
                                  if (ok) onNotify?.('已复制带时间戳引文');
                                });
                              },
                            },
                            { type: 'separator', id: 'sep-para-2' }
                          );

                          if (timeInfo.keptTokenIds.length > 0 && onUpdateState) {
                            items.push({
                              type: 'action',
                              id: 'para-suggest-delete',
                              label: '建议删除（联动剪辑台）',
                              icon: Trash2,
                              tone: 'danger',
                              onSelect: () =>
                                handleSuggestDeleteTokens({
                                  keptTokenIds: timeInfo.keptTokenIds,
                                  sourceStartMs: timeInfo.sourceStartMs,
                                  sourceEndMs: timeInfo.sourceEndMs,
                                  speakerId: timeInfo.speakerId,
                                  text: timeInfo.text,
                                }),
                            });
                            items.push({
                              type: 'action',
                              id: 'para-suggest-highlight',
                              label: '建议金句（待剪辑台确认）',
                              icon: Sparkles,
                              tone: 'amber',
                              onSelect: () =>
                                handleSuggestHighlightTokens({
                                  tokenIds: timeInfo.keptTokenIds,
                                  sourceStartMs: timeInfo.sourceStartMs,
                                  sourceEndMs: timeInfo.sourceEndMs,
                                  speakerId: timeInfo.speakerId,
                                  text: timeInfo.text,
                                }),
                            });
                          }
                          if (onUpdateState) {
                            items.push({
                              type: 'action',
                              id: 'para-color-mark',
                              label: '标色 / 划线重点',
                              icon: Highlighter,
                              tone: 'primary',
                              onSelect: () =>
                                handleColorMarkTokens(
                                  {
                                    tokenIds: timeInfo.tokenIds,
                                    sourceStartMs: timeInfo.sourceStartMs,
                                    sourceEndMs: timeInfo.sourceEndMs,
                                    speakerId: timeInfo.speakerId,
                                    text: timeInfo.text,
                                  },
                                  'amber',
                                  'highlight',
                                  '重点标色'
                                ),
                            });
                            items.push({
                              type: 'action',
                              id: 'para-split-outline',
                              label: '从此划分大纲模块…',
                              icon: Scissors,
                              tone: 'amber',
                              onSelect: () =>
                                handleOpenSplitOutlineModal(timeInfo.startSec, timeInfo.text),
                            });
                          }
                          items.push({
                            type: 'action',
                            id: 'para-comment',
                            label: '添加批注…',
                            icon: MessageSquare,
                            onSelect: () => {
                              setSelectionRange({
                                text: timeInfo.text,
                                paragraphId: para.id,
                                startSec: timeInfo.startSec,
                                endSec: timeInfo.endSec,
                                sourceStartMs: timeInfo.sourceStartMs,
                                sourceEndMs: timeInfo.sourceEndMs,
                                speakerId: timeInfo.speakerId,
                                tokenIds: timeInfo.tokenIds,
                                deletedTokenIds: timeInfo.deletedTokenIds,
                                keptTokenIds: timeInfo.keptTokenIds,
                                x: e.clientX,
                                y: e.clientY,
                              });
                              setShowCommentInput(true);
                            },
                          });

                          openContextMenuFromEvent(e, items, { widthClass: 'min-w-[228px]' });
                        }}
                        className="group relative -mx-3 px-3 py-1.5 rounded-lg transition-colors hover:bg-zinc-800/25"
                      >
                        {/* 段落正文：段内不同发言人用字体颜色自然区分，字间距彻底归零 */}
                        <p className="select-text text-left font-sans p-0 m-0 [letter-spacing:0] [word-spacing:0]">
                          {para.spans.map((sp, spanIdx) => {
                            // 当跨发言人或者段首时，展示轻量的行内彩色发言人标签
                            const showSpeakerTag =
                              spanIdx === 0 ||
                              para.spans[spanIdx - 1]?.speakerId !== sp.speakerId;

                            const textColor =
                              colorMode === 'colored' ? sp.speakerColor : '#e4e4e7';

                            return (
                              <React.Fragment key={sp.id}>
                                {showSpeakerTag && (
                                  <span
                                    className="inline-flex items-center text-[12px] font-semibold mr-1 px-1.5 py-0.5 rounded-full select-none"
                                    style={{
                                      color: sp.speakerColor,
                                      backgroundColor: `${sp.speakerColor}18`,
                                    }}
                                    title={`发言人: ${sp.speakerName}`}
                                  >
                                    {sp.speakerName}
                                  </span>
                                )}

                                {/* 纯净成稿文字：携带高精度时间与发言人元数据，无多余字间距 */}
                                <span
                                  data-span-id={sp.id}
                                  data-speaker-id={sp.speakerId}
                                  data-start-sec={sp.startSec}
                                  data-end-sec={sp.endSec}
                                  style={{ color: textColor }}
                                  className="inline p-0 m-0 border-0 [letter-spacing:0] [word-spacing:0]"
                                >
                                  {sp.tokens && sp.tokens.length > 0 ? (
                                    sp.tokens.map((tok, tokIdx) => {
                                      const isPlayingWord =
                                        Boolean(activeTokenId && tok.tokenId === activeTokenId);
                                      const vis = tokenVisualMap.get(tok.tokenId);
                                      const nextTok =
                                        tokIdx + 1 < sp.tokens.length ? sp.tokens[tokIdx + 1] : null;
                                      const nextVis = nextTok
                                        ? tokenVisualMap.get(nextTok.tokenId)
                                        : undefined;
                                      const showEndAuthorTag = Boolean(
                                        vis?.primaryTagKey &&
                                          vis.primaryTagLabel &&
                                          nextVis?.primaryTagKey !== vis.primaryTagKey
                                      );

                                      const prevTok = tokIdx > 0 ? sp.tokens[tokIdx - 1] : null;
                                      let cleanText = tok.text;
                                      // 中文字符间多余空格剥离，确保汉字自然无缝连接
                                      if (
                                        prevTok &&
                                        /[\u4e00-\u9fa5]$/.test(prevTok.text) &&
                                        cleanText.startsWith(' ')
                                      ) {
                                        cleanText = cleanText.replace(/^ +/, '');
                                      }

                                      const colorMarkClass = (() => {
                                        const cm = vis?.colorMarkAnnotation;
                                        if (!cm) return '';
                                        const c = cm.markColor;
                                        if (cm.markStyle === 'underline') {
                                          if (c === 'amber') return 'underline decoration-amber-400 decoration-2 underline-offset-4';
                                          if (c === 'emerald') return 'underline decoration-emerald-400 decoration-2 underline-offset-4';
                                          if (c === 'rose') return 'underline decoration-rose-400 decoration-2 underline-offset-4';
                                          if (c === 'purple') return 'underline decoration-purple-400 decoration-2 underline-offset-4';
                                          return 'underline decoration-sky-400 decoration-2 underline-offset-4';
                                        }
                                        if (c === 'amber') return 'bg-amber-400/20 text-amber-100 rounded-xs';
                                        if (c === 'emerald') return 'bg-emerald-500/18 text-emerald-100 rounded-xs';
                                        if (c === 'rose') return 'bg-rose-500/18 text-rose-100 rounded-xs';
                                        if (c === 'purple') return 'bg-purple-500/18 text-purple-100 rounded-xs';
                                        return 'bg-sky-500/18 text-sky-100 rounded-xs';
                                      })();

                                      const tokenStateClass = vis?.confirmedDeleted
                                        ? 'bg-zinc-800/85 text-zinc-500 line-through decoration-red-500/90 decoration-solid rounded-xs px-0.5'
                                        : vis?.pendingDeleteAnnotation
                                          ? 'bg-rose-500/15 text-rose-100/95 line-through decoration-rose-400/90 decoration-dashed border-b border-dashed border-rose-400/60 rounded-xs hover:bg-rose-500/25'
                                          : isPlayingWord
                                            ? 'bg-indigo-500/40 text-white font-medium ring-1 ring-indigo-400/60 rounded-xs'
                                            : vis?.confirmedHighlight
                                              ? 'bg-purple-500/22 underline decoration-purple-400 decoration-solid decoration-2 underline-offset-4 hover:bg-purple-500/32 rounded-xs'
                                              : vis?.pendingHighlightAnnotation
                                                ? 'bg-amber-400/12 underline decoration-amber-400/85 decoration-dashed decoration-2 underline-offset-4 hover:bg-amber-400/22 rounded-xs'
                                                : vis?.confirmedBleeped
                                                  ? 'bg-amber-500/15 border-b border-amber-400/80 text-amber-100 rounded-xs'
                                                  : colorMarkClass || 'hover:text-white';

                                      const tokenTitle = vis?.confirmedDeleted
                                        ? `✓ 剪辑台已确认剪除 · 提出人：${vis.confirmedDeletedBy} @${formatSec(tok.startSec)}`
                                        : vis?.pendingDeleteAnnotation
                                          ? `待确认建议删除（未剪辑）· 提出人：${vis.pendingDeleteAnnotation.authorName} @${formatSec(tok.startSec)}`
                                          : vis?.confirmedHighlight
                                            ? `✓ 剪辑台已确认金句 · 提出人：${vis.confirmedHighlight.proposedBy || '剪辑台'} @${formatSec(tok.startSec)}`
                                            : vis?.pendingHighlightAnnotation
                                              ? `待确认建议金句 · 提出人：${vis.pendingHighlightAnnotation.authorName} @${formatSec(tok.startSec)}`
                                              : vis?.confirmedBleeped
                                                ? `✓ 剪辑台已消音（保留原文对照） @${formatSec(tok.startSec)}`
                                                : vis?.colorMarkAnnotation
                                                  ? `校对标注（提出人：${vis.colorMarkAnnotation.authorName}${vis.colorMarkAnnotation.note ? ` · ${vis.colorMarkAnnotation.note}` : ''}）@${formatSec(tok.startSec)}`
                                                  : `点击跳转下方播放台 @${formatSec(tok.startSec)}`;

                                      return (
                                        <React.Fragment key={tok.tokenId}>
                                          <span
                                            data-token-id={tok.tokenId}
                                            data-speaker-id={tok.speakerId}
                                            data-start-sec={tok.startSec}
                                            data-end-sec={tok.endSec}
                                            data-source-start-ms={tok.sourceStartMs}
                                            data-source-end-ms={tok.sourceEndMs}
                                            onClick={(e) => {
                                              const sel = window.getSelection();
                                              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                                                return;
                                              }
                                              handleWordClick(
                                                e,
                                                tok.startSec,
                                                tok.endSec,
                                                tok.speakerId
                                              );
                                            }}
                                            title={tokenTitle}
                                            className={`cursor-pointer inline p-0 m-0 border-0 ${tokenStateClass}`}
                                          >
                                            {cleanText}
                                          </span>
                                          {showEndAuthorTag && vis?.primaryTagLabel && (
                                            <sup
                                              className={`select-none inline-flex items-center ml-0.5 mr-1 px-1 py-0 rounded text-[9px] leading-[13px] font-medium align-super ${
                                                vis.primaryTagVariant === 'confirmed_delete'
                                                  ? 'bg-zinc-800 border border-zinc-600 text-zinc-300'
                                                  : vis.primaryTagVariant === 'pending_delete'
                                                    ? 'bg-rose-500/18 border border-dashed border-rose-400/75 text-rose-200'
                                                    : vis.primaryTagVariant === 'confirmed_highlight'
                                                      ? 'bg-purple-600/35 border border-purple-400/70 text-purple-100'
                                                      : vis.primaryTagVariant === 'pending_highlight'
                                                        ? 'bg-amber-500/18 border border-dashed border-amber-400/75 text-amber-200'
                                                        : vis.primaryTagVariant === 'confirmed_bleep'
                                                          ? 'bg-amber-600/30 border border-amber-400/70 text-amber-100'
                                                          : 'bg-sky-500/18 border border-dashed border-sky-400/70 text-sky-200'
                                              }`}
                                              title={tokenTitle}
                                            >
                                              {vis.primaryTagLabel}
                                            </sup>
                                          )}
                                        </React.Fragment>
                                      );
                                    })
                                  ) : (
                                    <span
                                      onClick={(e) =>
                                        handleWordClick(
                                          e,
                                          sp.startSec,
                                          sp.endSec,
                                          sp.speakerId
                                        )
                                      }
                                      className="cursor-pointer hover:text-white p-0 m-0 inline border-0"
                                      title={`点击跳转下方播放台 @${formatSec(sp.startSec)}`}
                                    >{sp.text}</span>
                                  )}
                                </span>
                              </React.Fragment>
                            );
                          })}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>
        </div>

        {/* 划选浮层气泡（非破坏性校对标注，不改动文字本身、不直接剪辑） */}
        {selectionRange && (() => {
          const hitAnns = effectiveAnnotations
            .filter(
              ({ effectiveStatus, annotation }) =>
                effectiveStatus === 'pending' &&
                annotation.tokenIds.some((id) => selectionRange.tokenIds.includes(id))
            )
            .map((x) => x.annotation);
          return (
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="fixed z-50 bg-zinc-900/98 border border-zinc-700 rounded-xl shadow-2xl p-1 flex items-center gap-0.5 transform -translate-x-1/2 -translate-y-full backdrop-blur-md"
              style={{ left: selectionRange.x, top: selectionRange.y }}
            >
              {selectionRange.keptTokenIds.length > 0 && onUpdateState && (
                <button
                  type="button"
                  onClick={() => handleSuggestDeleteTokens(selectionRange)}
                  className="px-2 py-1 rounded-lg text-xs text-rose-200 hover:bg-rose-900/40 flex items-center gap-1 cursor-pointer font-medium transition"
                  title="仅标注建议删除（淡红蒙版联动剪辑台，不修改文字、不直接剪音频，快捷键 Delete）"
                >
                  <Trash2 className="w-3 h-3 text-rose-400" />
                  <span>建议删除</span>
                </button>
              )}
              {selectionRange.keptTokenIds.length > 0 && onUpdateState && (
                <button
                  type="button"
                  onClick={() => handleSuggestHighlightTokens(selectionRange)}
                  className="px-2 py-1 rounded-lg text-xs text-amber-200 hover:bg-amber-900/35 flex items-center gap-1 cursor-pointer font-medium transition"
                  title="标注为待确认金句（虚线下划线，需剪辑台确认采纳）"
                >
                  <Sparkles className="w-3 h-3 text-amber-400" />
                  <span>建议金句</span>
                </button>
              )}
              {onUpdateState && (
                <div className="flex items-center gap-0.5 px-1 border-x border-zinc-800">
                  <button
                    type="button"
                    onClick={() => handleColorMarkTokens(selectionRange, 'amber', 'highlight', '黄底重点')}
                    title="黄色高亮标记"
                    className="w-5 h-5 rounded-md hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
                  >
                    <span className="w-3 h-3 rounded-full bg-amber-400/80 border border-amber-300" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleColorMarkTokens(selectionRange, 'sky', 'underline', '蓝线标注')}
                    title="蓝色下划线标记"
                    className="w-5 h-5 rounded-md hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
                  >
                    <span className="w-3 h-3 rounded-full bg-sky-400/80 border border-sky-300" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleColorMarkTokens(selectionRange, 'emerald', 'highlight', '绿底保留')}
                    title="绿色高亮标记"
                    className="w-5 h-5 rounded-md hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
                  >
                    <span className="w-3 h-3 rounded-full bg-emerald-400/80 border border-emerald-300" />
                  </button>
                </div>
              )}
              {hitAnns.length > 0 && onUpdateState && (
                <button
                  type="button"
                  onClick={() => handleRemoveAnnotationById(hitAnns[0].id)}
                  className="px-2 py-1 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800 flex items-center gap-1 cursor-pointer font-medium transition"
                  title="撤销该段待确认校对标注"
                >
                  <RotateCcw className="w-3 h-3 text-zinc-400" />
                  <span>撤销标注</span>
                </button>
              )}
              {onUpdateState && (
                <button
                  type="button"
                  onClick={() => handleOpenSplitOutlineModal(selectionRange.startSec, selectionRange.text)}
                  className="px-2 py-1 rounded-lg text-xs text-amber-200 hover:bg-amber-900/35 flex items-center gap-1 cursor-pointer font-medium transition"
                  title="从选中起始位置切分并新建大纲模块"
                >
                  <Scissors className="w-3 h-3 text-amber-400" />
                  <span>划分大纲</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCommentInput(true)}
                className="px-2 py-1 rounded-lg text-xs text-zinc-200 hover:bg-zinc-800 flex items-center gap-1 cursor-pointer transition"
              >
                <MessageSquare className="w-3 h-3 text-indigo-400" />
                <span>批注</span>
              </button>
            </div>
          );
        })()}

        {/* 批注快速输入弹窗框 */}
        {showCommentInput && selectionRange && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs">
            <div className="w-96 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-bold text-zinc-200">
                <span>添加审阅批注</span>
                <button
                  onClick={() => setShowCommentInput(false)}
                  className="text-zinc-500 hover:text-zinc-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-2 rounded bg-zinc-950 text-xs text-zinc-400 italic border-l-2 border-indigo-500">
                “{selectionRange.text}”
              </div>
              <textarea
                value={draftCommentText}
                onChange={(e) => setDraftCommentText(e.target.value)}
                placeholder="输入审阅批注，团队成员可在线查看与回复..."
                rows={3}
                autoFocus
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-2 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setShowCommentInput(false)}
                  className="px-3 py-1 rounded text-xs text-zinc-400 hover:bg-zinc-800"
                >
                  取消
                </button>
                <button
                  onClick={handleCreateComment}
                  className="px-3 py-1 rounded text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500"
                >
                  发表批注
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* 3. 右侧校对意见与剪辑台双向同步面板（只读不改字，区分待确认与已确认，标记提出人） */}
      {showComments && (() => {
        const pendingCount = effectiveAnnotations.filter((x) => x.effectiveStatus === 'pending').length;
        const confirmedAnnIds = new Set(
          effectiveAnnotations.filter((x) => x.effectiveStatus === 'confirmed').map((x) => x.annotation.id)
        );
        const allAuthors = Array.from(
          new Set([
            ...effectiveAnnotations.map((x) => x.annotation.authorName),
            ...syncedDeletedSummaries.map((d) => d.authorName),
            ...state.highlights.map((h) => h.proposedBy || '剪辑台'),
          ])
        ).filter(Boolean);

        const filteredAnns = effectiveAnnotations.filter(({ annotation, effectiveStatus }) => {
          if (opinionStatusFilter !== 'all' && effectiveStatus !== opinionStatusFilter) return false;
          if (opinionAuthorFilter !== 'all' && annotation.authorName !== opinionAuthorFilter) return false;
          return true;
        });

        const showSyncedDirectDeletes =
          (opinionStatusFilter === 'all' || opinionStatusFilter === 'confirmed') &&
          syncedDeletedSummaries.filter(
            (d) => opinionAuthorFilter === 'all' || d.authorName === opinionAuthorFilter
          );

        return (
          <aside className="w-80 border-l border-zinc-800/80 bg-zinc-900/60 flex flex-col shrink-0">
            <div className="p-3 border-b border-zinc-800 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-200 uppercase tracking-wider">
                  <Highlighter className="w-3.5 h-3.5 text-rose-400" />
                  <span>校对意见与同步</span>
                </div>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-500/12 text-rose-300 border border-rose-500/30">
                  {pendingCount} 条待确认
                </span>
              </div>

              {/* 状态筛选 + 提出人筛选 */}
              <div className="flex items-center gap-1.5">
                <div className="flex-1 flex items-center bg-zinc-950 p-0.5 rounded-lg border border-zinc-800 text-[10px]">
                  {(['all', 'pending', 'confirmed'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setOpinionStatusFilter(tab)}
                      className={`flex-1 py-0.5 rounded font-medium cursor-pointer transition ${
                        opinionStatusFilter === tab
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {tab === 'all' ? '全部' : tab === 'pending' ? '待确认' : '已确认'}
                    </button>
                  ))}
                </div>
                {allAuthors.length > 0 && (
                  <select
                    value={opinionAuthorFilter}
                    onChange={(e) => setOpinionAuthorFilter(e.target.value)}
                    className="max-w-[92px] bg-zinc-950 border border-zinc-800 rounded-lg px-1.5 py-1 text-[10px] text-zinc-300 outline-none"
                    title="按提出人筛选"
                  >
                    <option value="all">全部提出人</option>
                    {allAuthors.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {/* 校对标注列表（含建议删除、建议金句、标色划线） */}
              {filteredAnns.map(({ annotation: ann, effectiveStatus }) => {
                const isConfirmed = effectiveStatus === 'confirmed';
                const kindLabel =
                  ann.kind === 'suggest_delete'
                    ? isConfirmed
                      ? '✓ 已确认剪除'
                      : '待确认建议删除'
                    : ann.kind === 'suggest_highlight'
                      ? isConfirmed
                        ? '✓ 已确认金句'
                        : '待确认建议金句'
                      : '标色/划线重点';
                const cardStyle = isConfirmed
                  ? 'border-solid border-emerald-500/35 bg-zinc-900/90'
                  : ann.kind === 'suggest_delete'
                    ? 'border-dashed border-rose-400/55 bg-rose-500/6'
                    : ann.kind === 'suggest_highlight'
                      ? 'border-dashed border-amber-400/55 bg-amber-500/6'
                      : 'border-dashed border-sky-400/45 bg-sky-500/6';

                const editedRange = resolveHighlightEditedRangeSec(timeline, {
                  sourceStartMs: ann.sourceStartMs,
                  sourceEndMs: ann.sourceEndMs,
                  durationSec: Math.max(0.1, (ann.sourceEndMs - ann.sourceStartMs) / 1000),
                });

                return (
                  <div
                    key={ann.id}
                    onClick={() => handleJumpAndPlay(editedRange.startSec)}
                    className={`p-2.5 rounded-xl border transition cursor-pointer hover:border-indigo-400/60 space-y-1.5 ${cardStyle}`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          isConfirmed
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : ann.kind === 'suggest_delete'
                              ? 'bg-rose-500/20 text-rose-200 border border-dashed border-rose-400/60'
                              : ann.kind === 'suggest_highlight'
                                ? 'bg-amber-500/20 text-amber-200 border border-dashed border-amber-400/60'
                                : 'bg-sky-500/20 text-sky-200 border border-dashed border-sky-400/60'
                        }`}
                      >
                        {kindLabel}
                      </span>
                      <span className="text-[10px] font-mono text-zinc-500">
                        {formatMmSs(ann.sourceStartMs / 1000)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px]">
                      <div className="flex items-center gap-1.5 text-zinc-200 font-medium">
                        <span
                          className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                          style={{ backgroundColor: ann.authorColor }}
                        >
                          {ann.authorName.slice(0, 1)}
                        </span>
                        <span>提出人：{ann.authorName}</span>
                      </div>
                      {isConfirmed && ann.resolvedBy && (
                        <span className="text-[10px] text-emerald-400">确认：{ann.resolvedBy}</span>
                      )}
                    </div>

                    <div
                      className={`text-xs leading-snug line-clamp-2 pl-2 border-l-2 ${
                        ann.kind === 'suggest_delete'
                          ? 'border-rose-400/70 text-rose-100/90 line-through decoration-rose-400/80'
                          : 'border-indigo-400/60 text-zinc-200'
                      }`}
                    >
                      “{ann.quoteText}”
                    </div>

                    {ann.note && (
                      <div className="text-[11px] text-zinc-300 bg-zinc-950/60 rounded px-2 py-1">
                        {ann.note}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      {onJumpToMultitrackSpan && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpToMultitrackSpan(
                              editedRange.startSec,
                              editedRange.endSec,
                              ann.speakerId
                            );
                          }}
                          className="px-2 py-0.5 rounded text-[10px] bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 cursor-pointer"
                        >
                          去剪辑台{isConfirmed ? '查看' : '处理'}
                        </button>
                      )}
                      {!isConfirmed && onUpdateState && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveAnnotationById(ann.id);
                          }}
                          className="px-2 py-0.5 rounded text-[10px] text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                        >
                          撤回
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* 反向同步：剪辑台直接确认删除的片段（非源自已展示标注的） */}
              {Array.isArray(showSyncedDirectDeletes) &&
                showSyncedDirectDeletes
                  .filter((d) => !confirmedAnnIds.size || !effectiveAnnotations.some((ea) => ea.effectiveStatus === 'confirmed' && ea.annotation.kind === 'suggest_delete' && Math.abs(ea.annotation.sourceStartMs - d.sourceStartMs) < 100))
                  .map((d) => (
                    <div
                      key={d.id}
                      onClick={() => handleJumpAndPlay(d.editedSec)}
                      className="p-2.5 rounded-xl border border-zinc-700 bg-zinc-900/80 hover:border-zinc-500 transition cursor-pointer space-y-1"
                    >
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-600 font-semibold">
                          ✓ 剪辑台已剪除
                        </span>
                        <span className="font-mono text-zinc-500">{formatMmSs(d.sourceStartMs / 1000)}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400">操作人：{d.authorName}</div>
                      <div className="text-xs text-zinc-400 line-through decoration-red-500/80 line-clamp-2">
                        “{d.text}”
                      </div>
                    </div>
                  ))}

              {/* 审阅批注卡片列表 */}
              {comments.map((cmt) => (
                <div
                  key={cmt.id}
                  onClick={() => {
                    if (typeof cmt.startSec === 'number' && cmt.startSec > 0) {
                      onSeekToSec(cmt.startSec);
                    }
                  }}
                  className={`p-3 rounded-xl border transition-all ${
                    typeof cmt.startSec === 'number' && cmt.startSec > 0 ? 'cursor-pointer hover:border-indigo-500/50' : ''
                  } ${
                    cmt.resolved
                      ? 'border-zinc-800 bg-zinc-950/30 opacity-60'
                      : 'border-zinc-700 bg-zinc-900/90 shadow-xs'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                      <span
                        className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold text-white"
                        style={{ backgroundColor: cmt.authorColor }}
                      >
                        {cmt.authorAvatar}
                      </span>
                      <span>{cmt.authorName}</span>
                    </div>
                    <span className="text-[10px] text-zinc-500">{cmt.createdAt}</span>
                  </div>

                  <div className="text-[11px] text-zinc-400 italic border-l-2 border-indigo-500/60 pl-2 mb-2 line-clamp-2">
                    “{cmt.targetQuote}”
                  </div>

                  <div className="text-xs text-zinc-200 leading-relaxed mb-3">
                    {cmt.content}
                  </div>

                  <div className="flex justify-end">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleResolveComment(cmt.id);
                      }}
                      className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer transition ${
                        cmt.resolved
                          ? 'text-zinc-500 hover:text-zinc-300'
                          : 'text-emerald-400 hover:bg-emerald-500/10 border border-emerald-500/30'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{cmt.resolved ? '重新开启' : '标记已解决'}</span>
                    </button>
                  </div>
                </div>
              ))}

              {filteredAnns.length === 0 &&
                (!Array.isArray(showSyncedDirectDeletes) || showSyncedDirectDeletes.length === 0) &&
                unresolvedCommentsCount === 0 && (
                  <div className="py-12 text-center text-zinc-500 space-y-2">
                    <FileCheck className="w-8 h-8 mx-auto text-zinc-600" />
                    <div className="text-xs">暂无校对意见或剪辑同步记录</div>
                    <div className="text-[11px] text-zinc-600">
                      在正文划选文字可划线标色、标注建议删除/建议金句，均不改动原文
                    </div>
                  </div>
                )}
            </div>
          </aside>
        );
      })()}

      {/* 划分大纲模块弹窗 */}
      {outlineSplitModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs"
          onClick={() => setOutlineSplitModal(null)}
        >
          <div
            className="w-[420px] max-w-[92vw] bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between text-xs font-bold text-zinc-200">
              <span className="flex items-center gap-1.5">
                <Scissors className="w-3.5 h-3.5 text-amber-400" />
                <span>划分大纲模块 @{formatSec(outlineSplitModal.startSec)}</span>
              </span>
              <button
                type="button"
                onClick={() => setOutlineSplitModal(null)}
                className="text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {outlineSplitModal.quote && (
              <div className="p-2 rounded bg-zinc-950 text-xs text-zinc-400 italic border-l-2 border-amber-500 line-clamp-2">
                “{outlineSplitModal.quote}”
              </div>
            )}
            <div className="space-y-2">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">大纲模块标题</label>
                <input
                  type="text"
                  value={outlineSplitModal.titleDraft}
                  onChange={(e) =>
                    setOutlineSplitModal((prev) =>
                      prev ? { ...prev, titleDraft: e.target.value } : prev
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleConfirmSplitOutline();
                    if (e.key === 'Escape') setOutlineSplitModal(null);
                  }}
                  placeholder="例如：核心观点碰撞与案例拆解"
                  autoFocus
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">章节摘要（可选）</label>
                <textarea
                  value={outlineSplitModal.summaryDraft}
                  onChange={(e) =>
                    setOutlineSplitModal((prev) =>
                      prev ? { ...prev, summaryDraft: e.target.value } : prev
                    )
                  }
                  placeholder="简要概括该大纲模块的核心讨论内容..."
                  rows={2}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOutlineSplitModal(null)}
                className="px-3 py-1 rounded text-xs text-zinc-400 hover:bg-zinc-800 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmSplitOutline}
                className="px-3 py-1 rounded text-xs font-semibold bg-amber-600 text-white hover:bg-amber-500 cursor-pointer"
              >
                确认划定大纲
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 金句多轨波形编辑弹窗 (本地自闭环支持) */}
      {localEditingHighlight && (
        <HighlightEditModal
          open={Boolean(localEditingHighlight)}
          highlight={localEditingHighlight}
          tracks={state.tracks}
          onClose={() => setLocalEditingHighlight(null)}
          onSave={(updated) => {
            if (onUpdateState) {
              onUpdateState((prev) => ({
                ...prev,
                highlights: prev.highlights.map((h) => (h.id === updated.id ? updated : h)),
              }));
            }
            onNotify?.(`💾 已更新金句片段 @${formatMmSs(updated.sourceStartMs / 1000)} (${updated.durationSec.toFixed(1)}s)`);
            setLocalEditingHighlight(null);
          }}
        />
      )}

      {/* 云端文稿分享与同步弹窗 */}
      {showShareModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowShareModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-zinc-700 bg-zinc-900 shadow-2xl p-5 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2">
                <Share2 className="w-4 h-4 text-sky-400" />
                <span className="text-sm font-bold text-zinc-100">分享文稿到 Cloudflare 网页端</span>
              </div>
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-zinc-400 font-medium">
                Cloudflare 部署地址（同时用于 AI 成本上报）
              </label>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={cloudUrlDraft}
                  onChange={(e) => setCloudUrlDraft(e.target.value)}
                  placeholder="例如 https://voxtrim.pages.dev 或 http://127.0.0.1:8788"
                  className="flex-1 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 outline-none focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    setCloudBaseUrl(cloudUrlDraft);
                    const res = await testCloudConnection(cloudUrlDraft);
                    if (res.ok) {
                      setShareErrorMsg(null);
                      setShareStatusMsg(
                        res.d1Bound
                          ? '连接成功，D1 数据库已就绪'
                          : '服务可达，但 D1 数据库尚未绑定'
                      );
                    } else {
                      setShareStatusMsg(null);
                      setShareErrorMsg(res.message || '连接失败');
                    }
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 cursor-pointer shrink-0"
                >
                  测试连接
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-zinc-400 font-medium">网页版访问模式</label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'public', label: '公开链接', desc: '拿到链接即可查看' },
                    { id: 'login', label: '登录模式', desc: '需登录声裁账号' },
                    { id: 'password', label: '密码模式', desc: '输入访问密码解锁' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setShareAccessMode(opt.id)}
                    className={`p-2 rounded-lg border text-left transition cursor-pointer ${
                      shareAccessMode === opt.id
                        ? 'bg-sky-600/20 border-sky-500/60 text-sky-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    <div className="font-semibold text-[11px]">{opt.label}</div>
                    <div className="text-[10px] opacity-75 mt-0.5">{opt.desc}</div>
                  </button>
                ))}
              </div>
              {shareAccessMode === 'password' && (
                <input
                  type="password"
                  value={shareAccessPassword}
                  onChange={(e) => setShareAccessPassword(e.target.value)}
                  placeholder={
                    shareRecord?.accessMode === 'password'
                      ? '已设置密码；如需修改请输入新密码（至少 4 位）'
                      : '请设置访问密码（至少 4 位）'
                  }
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-zinc-200 outline-none focus:border-sky-500"
                />
              )}
            </div>

            {shareRecord && (
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-zinc-400">当前文稿分享链接：</div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={shareRecord.shareUrl}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-sky-300 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(shareRecord.shareUrl);
                      onNotify?.('已复制文稿分享链接');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    复制
                  </button>
                  <a
                    href={shareRecord.shareUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1.5 rounded-lg bg-sky-600/20 hover:bg-sky-600/35 text-sky-300 border border-sky-500/30 flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    打开
                  </a>
                </div>
              </div>
            )}

            {shareStatusMsg && (
              <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                {shareStatusMsg}
              </div>
            )}

            {shareErrorMsg && (
              <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300">
                {shareErrorMsg}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
              {cloudUrlDraft.trim() ? (
                <a
                  href={`${cloudUrlDraft.trim().replace(/\/+$/, '')}/admin`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-400 hover:text-indigo-300 flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  打开 AI 成本管理员控制台
                </a>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                {shareRecord && (
                  <button
                    type="button"
                    onClick={() => void handleSyncCloudComments()}
                    disabled={isSyncingComments}
                    className="px-3 py-2 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/40 font-medium cursor-pointer disabled:opacity-50"
                  >
                    {isSyncingComments ? '同步中...' : '拉取网页端备注'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handlePublishToCloud()}
                  disabled={isSharingToCloud}
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isSharingToCloud
                    ? '发布中...'
                    : shareRecord
                      ? '更新云端文稿'
                      : '生成分享链接'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
