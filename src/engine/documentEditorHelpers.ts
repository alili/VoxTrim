import {
  DocumentProofreadAnnotation,
  HighlightClip,
  PodcastProjectState,
  ProofreadAnnotationKind,
  ProofreadAnnotationStatus,
  ProofreadMarkColor,
  ProofreadMarkStyle,
  ShownotesTimelineItem,
  TranscriptBlock,
  TranscriptToken,
} from '../types/podcast';
import { createDefaultActivityInfo } from './shownotesGenerator';
import { projectSourceRangesMsToEditedRatios, TimelineComputation } from './timelineEngine';

export interface DocumentFlatToken {
  tokenId: string;
  text: string;
  startSec: number;
  endSec: number;
  sourceStartMs?: number;
  sourceEndMs?: number;
  speakerId: string;
  deleted?: boolean;
}

export interface ResolvedDocumentTokenRange {
  tokenIds: string[];
  deletedTokenIds: string[];
  keptTokenIds: string[];
  text: string;
  startSec: number;
  endSec: number;
  sourceStartMs: number;
  sourceEndMs: number;
  speakerId: string;
}

/**
 * Resolves a contiguous token slice between two boundary token IDs in document order,
 * supporting both forward and backward (cross-paragraph) selections.
 */
export function resolveSelectedTokensByBoundary(
  allTokens: DocumentFlatToken[],
  startTokenId: string,
  endTokenId: string
): ResolvedDocumentTokenRange | null {
  if (!startTokenId || !endTokenId || allTokens.length === 0) return null;
  const idxA = allTokens.findIndex((t) => t.tokenId === startTokenId);
  const idxB = allTokens.findIndex((t) => t.tokenId === endTokenId);
  if (idxA === -1 || idxB === -1) return null;

  const lo = Math.min(idxA, idxB);
  const hi = Math.max(idxA, idxB);
  const slice = allTokens.slice(lo, hi + 1);
  if (slice.length === 0) return null;

  const tokenIds: string[] = [];
  const deletedTokenIds: string[] = [];
  const keptTokenIds: string[] = [];
  let text = '';
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;
  let minSrcMs = Number.POSITIVE_INFINITY;
  let maxSrcMs = 0;

  for (const tok of slice) {
    tokenIds.push(tok.tokenId);
    if (tok.deleted) {
      deletedTokenIds.push(tok.tokenId);
    } else {
      keptTokenIds.push(tok.tokenId);
    }
    text += tok.text;
    minStart = Math.min(minStart, tok.startSec);
    maxEnd = Math.max(maxEnd, tok.endSec);
    const srcS = typeof tok.sourceStartMs === 'number' ? tok.sourceStartMs : Math.round(tok.startSec * 1000);
    const srcE = typeof tok.sourceEndMs === 'number' ? tok.sourceEndMs : Math.round(tok.endSec * 1000);
    minSrcMs = Math.min(minSrcMs, srcS);
    maxSrcMs = Math.max(maxSrcMs, srcE);
  }

  const safeStart = Number.isFinite(minStart) ? Math.max(0, minStart) : 0;
  const safeEnd = Math.max(safeStart + 0.1, maxEnd);
  const safeSrcStart = Number.isFinite(minSrcMs) ? Math.max(0, Math.round(minSrcMs)) : Math.round(safeStart * 1000);
  const safeSrcEnd = Math.max(safeSrcStart + 100, Math.round(maxSrcMs));

  return {
    tokenIds,
    deletedTokenIds,
    keptTokenIds,
    text: text.trim(),
    startSec: safeStart,
    endSec: safeEnd,
    sourceStartMs: safeSrcStart,
    sourceEndMs: safeSrcEnd,
    speakerId: slice[0].speakerId,
  };
}

/**
 * Generates a concise default outline title from selected transcript text.
 */
export function suggestOutlineTitleFromText(selectedText: string, fallbackIndex = 1): string {
  const clean = selectedText.replace(/\s+/g, ' ').trim();
  if (!clean) return `第 ${fallbackIndex} 节`;
  return clean.length > 18 ? `${clean.slice(0, 18)}…` : clean;
}

/**
 * Splits or inserts an outline section at the given edited timeline timestamp.
 */
export function splitOutlineSectionAtTime(
  currentItems: ShownotesTimelineItem[],
  splitTimeSec: number,
  newTitle: string,
  summary?: string
): ShownotesTimelineItem[] {
  const safeTime = Math.max(0, Number(splitTimeSec.toFixed(2)));
  const trimmedTitle = newTitle.trim() || '新大纲章节';
  const trimmedSummary = summary?.trim();

  const sorted = [...currentItems]
    .map((item) => ({ ...item }))
    .sort((a, b) => a.timeSec - b.timeSec);

  if (sorted.length === 0) {
    sorted.push({
      id: 'sec_outline_0',
      timeSec: 0,
      title: '开场与引入',
    });
  }

  const nearIdx = sorted.findIndex((item) => Math.abs(item.timeSec - safeTime) < 0.5);
  if (nearIdx >= 0) {
    sorted[nearIdx] = {
      ...sorted[nearIdx],
      title: trimmedTitle,
      ...(trimmedSummary ? { summary: trimmedSummary } : {}),
    };
    return sorted;
  }

  sorted.push({
    id: `sec_outline_${Date.now()}_${Math.round(safeTime * 10)}`,
    timeSec: safeTime,
    title: trimmedTitle,
    ...(trimmedSummary ? { summary: trimmedSummary } : {}),
  });

  return sorted.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Renames an existing outline section title (and optional summary).
 */
export function renameOutlineSection(
  currentItems: ShownotesTimelineItem[],
  sectionId: string,
  newTitle: string,
  newSummary?: string
): ShownotesTimelineItem[] {
  const trimmed = newTitle.trim();
  if (!trimmed) return currentItems;
  return currentItems.map((item) =>
    item.id === sectionId
      ? {
          ...item,
          title: trimmed,
          ...(newSummary !== undefined ? { summary: newSummary.trim() || undefined } : {}),
        }
      : item
  );
}

/**
 * Removes an outline section split point (merging its content into the previous section),
 * while always preserving at least one outline section.
 */
export function removeOutlineSection(
  currentItems: ShownotesTimelineItem[],
  sectionId: string
): ShownotesTimelineItem[] {
  if (currentItems.length <= 1) return currentItems;
  const filtered = currentItems.filter((item) => item.id !== sectionId);
  return filtered.length > 0 ? filtered : currentItems;
}

/**
 * Persists an updated outline timeline into `state.shownotes.timeline`.
 */
export function applyOutlineTimelineToProject(
  prev: PodcastProjectState,
  nextTimeline: ShownotesTimelineItem[]
): PodcastProjectState {
  const episodeTitle = prev.shownotes?.episodeTitle || prev.projectTitle || '未命名节目';
  if (!prev.shownotes) {
    return {
      ...prev,
      shownotes: {
        generatedAt: new Date().toISOString(),
        episodeTitle,
        summary: '',
        guests: [],
        timeline: nextTimeline,
        activity: createDefaultActivityInfo(episodeTitle),
        benefits: [],
      },
    };
  }
  return {
    ...prev,
    shownotes: {
      ...prev.shownotes,
      timeline: nextTimeline,
    },
  };
}

// ============================================================================
// 文稿模式非破坏性校对标注 & 剪辑台双向同步引擎
// ============================================================================

const PROOFREAD_AUTHOR_PALETTE = [
  '#f43f5e', // rose
  '#0ea5e9', // sky
  '#f59e0b', // amber
  '#10b981', // emerald
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#14b8a6', // teal
];

/**
 * 根据提出人名称生成稳定且高可读性的头像/角标颜色。
 */
export function pickProofreadAuthorColor(authorName: string): string {
  const clean = authorName.trim();
  if (!clean) return PROOFREAD_AUTHOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return PROOFREAD_AUTHOR_PALETTE[hash % PROOFREAD_AUTHOR_PALETTE.length];
}

function buildTokenLookup(blocks: TranscriptBlock[]): Map<string, { block: TranscriptBlock; token: TranscriptToken }> {
  const map = new Map<string, { block: TranscriptBlock; token: TranscriptToken }>();
  for (const b of blocks) {
    for (const t of b.tokens) {
      map.set(t.id, { block: b, token: t });
    }
  }
  return map;
}

/**
 * 解析标注当前在 blocks 中对应的 token ID 列表：
 * 优先按原始 tokenIds 匹配；若因波形子词切分导致部分 token 被替换，则按源码毫秒区间中点回退匹配。
 */
export function resolveAnnotationMatchedTokenIds(
  annotation: DocumentProofreadAnnotation,
  blocks: TranscriptBlock[],
  tokenLookup?: Map<string, { block: TranscriptBlock; token: TranscriptToken }>
): string[] {
  const lookup = tokenLookup ?? buildTokenLookup(blocks);
  const direct = (annotation.tokenIds || []).filter((id) => lookup.has(id));
  if (direct.length > 0 && direct.length === (annotation.tokenIds || []).length) {
    return direct;
  }

  const matchedByTime: string[] = [...direct];
  const seen = new Set(direct);
  const sMs = annotation.sourceStartMs;
  const eMs = annotation.sourceEndMs;
  if (eMs > sMs) {
    for (const b of blocks) {
      if (annotation.speakerId && b.speakerId !== annotation.speakerId && direct.length === 0) {
        // 如果指定了说话人但时间窗里没有匹配到再放宽，先跳过不相关说话人仅用于优先匹配
      }
      for (const tok of b.tokens) {
        if (tok.type !== 'word' || seen.has(tok.id)) continue;
        const mid = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
        if (mid >= sMs - 20 && mid <= eMs + 20) {
          if (!annotation.speakerId || b.speakerId === annotation.speakerId) {
            seen.add(tok.id);
            matchedByTime.push(tok.id);
          }
        }
      }
    }
    if (matchedByTime.length === 0) {
      for (const b of blocks) {
        for (const tok of b.tokens) {
          if (tok.type !== 'word' || seen.has(tok.id)) continue;
          const mid = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
          if (mid >= sMs - 20 && mid <= eMs + 20) {
            seen.add(tok.id);
            matchedByTime.push(tok.id);
          }
        }
      }
    }
  }
  return matchedByTime;
}

function findMatchingHighlightForRange(
  sourceStartMs: number,
  sourceEndMs: number,
  highlights: HighlightClip[],
  linkedHighlightId?: string
): HighlightClip | null {
  if (linkedHighlightId) {
    const byId = highlights.find((h) => h.id === linkedHighlightId);
    if (byId) return byId;
  }
  const span = Math.max(1, sourceEndMs - sourceStartMs);
  let best: HighlightClip | null = null;
  let bestRatio = 0;
  for (const hl of highlights) {
    const ov = Math.min(sourceEndMs, hl.sourceEndMs) - Math.max(sourceStartMs, hl.sourceStartMs);
    if (ov <= 0) continue;
    const ratio = ov / Math.min(span, Math.max(1, hl.sourceEndMs - hl.sourceStartMs));
    if (ratio >= 0.6 && ratio > bestRatio) {
      bestRatio = ratio;
      best = hl;
    }
  }
  return best;
}

/**
 * 计算一条校对标注在当前工程状态下的有效状态：
 * - suggest_delete 若对应 tokens 已在剪辑台全部 deleted，则为 'confirmed'；若被撤销恢复则回退 'pending'
 * - suggest_highlight 若对应区间已正式加入 highlights，则为 'confirmed'；若金句被移出则回退 'pending'
 */
export function resolveEffectiveAnnotationStatus(
  annotation: DocumentProofreadAnnotation,
  blocks: TranscriptBlock[],
  highlights: HighlightClip[],
  tokenLookup?: Map<string, { block: TranscriptBlock; token: TranscriptToken }>
): ProofreadAnnotationStatus {
  if (annotation.status === 'dismissed') return 'dismissed';

  if (annotation.kind === 'suggest_delete') {
    const lookup = tokenLookup ?? buildTokenLookup(blocks);
    const matchedIds = resolveAnnotationMatchedTokenIds(annotation, blocks, lookup);
    if (matchedIds.length > 0) {
      const allDeleted = matchedIds.every((id) => Boolean(lookup.get(id)?.token.deleted));
      if (allDeleted) return 'confirmed';
      return 'pending';
    }
    return annotation.status;
  }

  if (annotation.kind === 'suggest_highlight') {
    const hl = findMatchingHighlightForRange(
      annotation.sourceStartMs,
      annotation.sourceEndMs,
      highlights,
      annotation.linkedHighlightId
    );
    return hl ? 'confirmed' : 'pending';
  }

  return annotation.status;
}

export type DocumentTokenPrimaryTagVariant =
  | 'pending_delete'
  | 'confirmed_delete'
  | 'pending_highlight'
  | 'confirmed_highlight'
  | 'color_mark'
  | 'confirmed_bleep';

export interface DocumentTokenVisualState {
  confirmedDeleted: boolean;
  confirmedDeletedBy: string;
  confirmedBleeped: boolean;
  confirmedTrackMuted: boolean;
  confirmedHighlight: HighlightClip | null;
  pendingDeleteAnnotation: DocumentProofreadAnnotation | null;
  pendingHighlightAnnotation: DocumentProofreadAnnotation | null;
  colorMarkAnnotation: DocumentProofreadAnnotation | null;
  annotations: DocumentProofreadAnnotation[];
  primaryTagKey: string | null;
  primaryTagLabel: string | null;
  primaryTagVariant: DocumentTokenPrimaryTagVariant | null;
  primaryTagColor?: string;
}

/**
 * 构建文稿模式每个 token 的视觉状态映射，严格区分「待确认」与「剪辑台已确认」，
 * 并绑定提出人与连续片段去重角标 key。
 */
export function buildDocumentTokenVisualMap(
  state: PodcastProjectState
): Map<string, DocumentTokenVisualState> {
  const result = new Map<string, DocumentTokenVisualState>();
  const lookup = buildTokenLookup(state.blocks);
  const annotations = state.documentAnnotations ?? [];
  const highlights = state.highlights ?? [];
  const bleepRanges = state.bleepRanges ?? [];

  const annotationsByToken = new Map<string, DocumentProofreadAnnotation[]>();
  const effectiveStatusById = new Map<string, ProofreadAnnotationStatus>();

  for (const ann of annotations) {
    const effStatus = resolveEffectiveAnnotationStatus(ann, state.blocks, highlights, lookup);
    effectiveStatusById.set(ann.id, effStatus);
    if (effStatus === 'dismissed') continue;

    const matchedIds = resolveAnnotationMatchedTokenIds(ann, state.blocks, lookup);
    for (const tid of matchedIds) {
      const list = annotationsByToken.get(tid);
      if (list) {
        list.push(ann);
      } else {
        annotationsByToken.set(tid, [ann]);
      }
    }
  }

  const findConfirmedHighlightForToken = (tok: TranscriptToken): HighlightClip | null => {
    if (highlights.length === 0) return null;
    const mid = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
    for (const hl of highlights) {
      if (mid >= hl.sourceStartMs - 20 && mid <= hl.sourceEndMs + 20) {
        return hl;
      }
    }
    return null;
  };

  const isTokenInBleepRanges = (tok: TranscriptToken): boolean => {
    if (bleepRanges.length === 0) return false;
    const mid = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
    const dur = tok.sourceEndMs - tok.sourceStartMs;
    for (const br of bleepRanges) {
      const overlap =
        Math.min(tok.sourceEndMs, br.sourceEndMs) -
        Math.max(tok.sourceStartMs, br.sourceStartMs);
      if (
        (mid >= br.sourceStartMs && mid <= br.sourceEndMs) ||
        (overlap > 0 && overlap >= Math.max(15, dur * 0.35))
      ) {
        return true;
      }
    }
    return false;
  };

  for (const b of state.blocks) {
    for (const tok of b.tokens) {
      if (tok.type !== 'word') continue;
      const covering = annotationsByToken.get(tok.id) ?? [];
      const confirmedDeleted = Boolean(tok.deleted);
      const confirmedBleeped = Boolean(tok.bleeped || isTokenInBleepRanges(tok));
      const confirmedTrackMuted = Boolean(tok.trackMuted);
      const confirmedHighlight = confirmedDeleted ? null : findConfirmedHighlightForToken(tok);

      let pendingDeleteAnnotation: DocumentProofreadAnnotation | null = null;
      let pendingHighlightAnnotation: DocumentProofreadAnnotation | null = null;
      let colorMarkAnnotation: DocumentProofreadAnnotation | null = null;
      let deleteProposer: string | null = null;

      for (const ann of covering) {
        const effStatus = effectiveStatusById.get(ann.id) ?? ann.status;
        if (ann.kind === 'suggest_delete') {
          if (!deleteProposer) deleteProposer = ann.authorName;
          if (!confirmedDeleted && effStatus === 'pending') {
            pendingDeleteAnnotation = ann;
          }
        } else if (ann.kind === 'suggest_highlight') {
          if (!confirmedHighlight && effStatus === 'pending') {
            pendingHighlightAnnotation = ann;
          }
        } else if (ann.kind === 'color_mark') {
          colorMarkAnnotation = ann;
        }
      }

      const confirmedDeletedBy = tok.deletedBy?.trim() || deleteProposer || '剪辑台';

      let primaryTagKey: string | null = null;
      let primaryTagLabel: string | null = null;
      let primaryTagVariant: DocumentTokenPrimaryTagVariant | null = null;
      let primaryTagColor: string | undefined;

      if (confirmedDeleted) {
        primaryTagKey = `cdel:${confirmedDeletedBy}`;
        primaryTagLabel = `✓已剪·${confirmedDeletedBy}`;
        primaryTagVariant = 'confirmed_delete';
      } else if (pendingDeleteAnnotation) {
        primaryTagKey = `pdel:${pendingDeleteAnnotation.id}`;
        primaryTagLabel = `待删·${pendingDeleteAnnotation.authorName}`;
        primaryTagVariant = 'pending_delete';
        primaryTagColor = pendingDeleteAnnotation.authorColor;
      } else if (confirmedHighlight) {
        const hlProposer =
          confirmedHighlight.proposedBy?.trim() ||
          (confirmedHighlight.selectionSource === 'ai_auto' ? 'AI提炼' : '剪辑台');
        primaryTagKey = `chl:${confirmedHighlight.id}`;
        primaryTagLabel = `✓金句·${hlProposer}`;
        primaryTagVariant = 'confirmed_highlight';
      } else if (pendingHighlightAnnotation) {
        primaryTagKey = `phl:${pendingHighlightAnnotation.id}`;
        primaryTagLabel = `待金句·${pendingHighlightAnnotation.authorName}`;
        primaryTagVariant = 'pending_highlight';
        primaryTagColor = pendingHighlightAnnotation.authorColor;
      } else if (confirmedBleeped) {
        primaryTagKey = `cblp:${b.blockId}`;
        primaryTagLabel = '✓已消音';
        primaryTagVariant = 'confirmed_bleep';
      } else if (colorMarkAnnotation) {
        primaryTagKey = `cmk:${colorMarkAnnotation.id}`;
        primaryTagLabel = `标注·${colorMarkAnnotation.authorName}`;
        primaryTagVariant = 'color_mark';
        primaryTagColor = colorMarkAnnotation.authorColor;
      }

      result.set(tok.id, {
        confirmedDeleted,
        confirmedDeletedBy,
        confirmedBleeped,
        confirmedTrackMuted,
        confirmedHighlight,
        pendingDeleteAnnotation,
        pendingHighlightAnnotation,
        colorMarkAnnotation,
        annotations: covering,
        primaryTagKey,
        primaryTagLabel,
        primaryTagVariant,
        primaryTagColor,
      });
    }
  }

  return result;
}

export interface AddProofreadAnnotationInput {
  kind: ProofreadAnnotationKind;
  markStyle?: ProofreadMarkStyle;
  markColor?: ProofreadMarkColor;
  tokenIds: string[];
  sourceStartMs: number;
  sourceEndMs: number;
  speakerId?: string;
  quoteText: string;
  note?: string;
  authorName: string;
  authorColor?: string;
  source?: 'desktop' | 'web';
  externalId?: string;
}

function sameTokenIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

/**
 * 向工程追加一条非破坏性校对标注：绝不改动 token.text、token.deleted 或 state.highlights。
 * 若已存在完全相同 tokenIds 集合且同类型待确认标注（或相同 externalId），则更新不重复堆叠。
 */
export function addProofreadAnnotation(
  prev: PodcastProjectState,
  input: AddProofreadAnnotationInput
): { nextState: PodcastProjectState; annotation: DocumentProofreadAnnotation } {
  const existing = prev.documentAnnotations ?? [];
  const cleanAuthor = input.authorName.trim() || '校对人';
  const authorColor = input.authorColor || pickProofreadAuthorColor(cleanAuthor);
  const defaultStyle: ProofreadMarkStyle =
    input.markStyle ??
    (input.kind === 'suggest_delete'
      ? 'strikethrough'
      : input.kind === 'suggest_highlight'
        ? 'underline'
        : 'highlight');
  const defaultColor: ProofreadMarkColor =
    input.markColor ??
    (input.kind === 'suggest_delete'
      ? 'rose'
      : input.kind === 'suggest_highlight'
        ? 'amber'
        : 'sky');

  const nowIso = new Date().toISOString();

  const dupIdx = existing.findIndex((item) => {
    if (input.externalId && item.externalId === input.externalId) return true;
    return (
      item.kind === input.kind &&
      item.status === 'pending' &&
      input.tokenIds.length > 0 &&
      sameTokenIdSet(item.tokenIds, input.tokenIds)
    );
  });

  if (dupIdx >= 0) {
    const updated: DocumentProofreadAnnotation = {
      ...existing[dupIdx],
      markStyle: defaultStyle,
      markColor: defaultColor,
      note: input.note !== undefined ? input.note : existing[dupIdx].note,
      authorName: cleanAuthor,
      authorColor,
      quoteText: input.quoteText || existing[dupIdx].quoteText,
    };
    const nextList = [...existing];
    nextList[dupIdx] = updated;
    return {
      nextState: {
        ...prev,
        documentAnnotations: nextList,
      },
      annotation: updated,
    };
  }

  const annotation: DocumentProofreadAnnotation = {
    id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    kind: input.kind,
    status: 'pending',
    markStyle: defaultStyle,
    markColor: defaultColor,
    tokenIds: Array.from(new Set(input.tokenIds)),
    sourceStartMs: Math.max(0, Math.round(input.sourceStartMs)),
    sourceEndMs: Math.max(Math.round(input.sourceStartMs) + 50, Math.round(input.sourceEndMs)),
    speakerId: input.speakerId,
    quoteText: input.quoteText.trim(),
    note: input.note?.trim() || undefined,
    authorName: cleanAuthor,
    authorColor,
    source: input.source ?? 'desktop',
    externalId: input.externalId,
    createdAt: nowIso,
  };

  return {
    nextState: {
      ...prev,
      documentAnnotations: [annotation, ...existing],
    },
    annotation,
  };
}

export function removeProofreadAnnotation(
  prev: PodcastProjectState,
  annotationId: string
): PodcastProjectState {
  const existing = prev.documentAnnotations ?? [];
  const next = existing.filter((a) => a.id !== annotationId);
  if (next.length === existing.length) return prev;
  return {
    ...prev,
    documentAnnotations: next,
  };
}

export function dismissProofreadAnnotation(
  prev: PodcastProjectState,
  annotationId: string,
  resolvedBy = '剪辑台'
): PodcastProjectState {
  const existing = prev.documentAnnotations ?? [];
  const nowIso = new Date().toISOString();
  return {
    ...prev,
    documentAnnotations: existing.map((a) =>
      a.id === annotationId
        ? { ...a, status: 'dismissed', resolvedBy, resolvedAt: nowIso }
        : a
    ),
  };
}

export function updateProofreadAnnotationNote(
  prev: PodcastProjectState,
  annotationId: string,
  note: string
): PodcastProjectState {
  const existing = prev.documentAnnotations ?? [];
  return {
    ...prev,
    documentAnnotations: existing.map((a) =>
      a.id === annotationId ? { ...a, note: note.trim() || undefined } : a
    ),
  };
}

/**
 * 剪辑台确认采纳文稿中的「建议金句」标注，正式写入 state.highlights 并保留原提出人。
 */
export function confirmHighlightAnnotationToProject(
  prev: PodcastProjectState,
  annotationId: string,
  confirmedBy = '剪辑台'
): { nextState: PodcastProjectState; createdHighlight: HighlightClip | null } {
  const existingAnns = prev.documentAnnotations ?? [];
  const target = existingAnns.find((a) => a.id === annotationId);
  if (!target) {
    return { nextState: prev, createdHighlight: null };
  }

  const nowIso = new Date().toISOString();
  const existingHl = findMatchingHighlightForRange(
    target.sourceStartMs,
    target.sourceEndMs,
    prev.highlights,
    target.linkedHighlightId
  );

  if (existingHl) {
    const nextHighlights = prev.highlights.map((h) =>
      h.id === existingHl.id
        ? {
            ...h,
            proposedBy: h.proposedBy || target.authorName,
            confirmedBy: h.confirmedBy || confirmedBy,
            confirmedAt: h.confirmedAt || nowIso,
          }
        : h
    );
    return {
      nextState: {
        ...prev,
        highlights: nextHighlights,
        documentAnnotations: existingAnns.map((a) =>
          a.id === annotationId
            ? {
                ...a,
                status: 'confirmed',
                linkedHighlightId: existingHl.id,
                resolvedBy: confirmedBy,
                resolvedAt: nowIso,
              }
            : a
        ),
      },
      createdHighlight: null,
    };
  }

  const spId = target.speakerId || prev.tracks[0]?.id || 'sp_1';
  const sp = prev.tracks.find((tr) => tr.id === spId);
  const durSec = Math.max(
    0.1,
    Number(((target.sourceEndMs - target.sourceStartMs) / 1000).toFixed(2))
  );

  const createdHighlight: HighlightClip = {
    id: `hl_proof_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    speakerId: spId,
    speakerName: sp?.name ?? '发言人',
    text: target.quoteText || '精选金句',
    sourceStartMs: target.sourceStartMs,
    sourceEndMs: target.sourceEndMs,
    durationSec: durSec,
    selectionSource: 'manual_pick',
    proposedBy: target.authorName,
    confirmedBy,
    confirmedAt: nowIso,
  };

  return {
    nextState: {
      ...prev,
      coldOpenEnabled: true,
      highlights: [...prev.highlights, createdHighlight],
      documentAnnotations: existingAnns.map((a) =>
        a.id === annotationId
          ? {
              ...a,
              status: 'confirmed',
              linkedHighlightId: createdHighlight.id,
              resolvedBy: confirmedBy,
              resolvedAt: nowIso,
            }
          : a
      ),
    },
    createdHighlight,
  };
}

/**
 * 当剪辑台删除了一批 tokens 后，自动将覆盖到的待确认 suggest_delete 标注标记为已确认。
 */
export function markDeleteAnnotationsConfirmedForTokens(
  annotations: DocumentProofreadAnnotation[] | undefined,
  deletedTokenIds: Set<string>,
  blocks: TranscriptBlock[],
  resolvedBy = '剪辑台'
): DocumentProofreadAnnotation[] {
  if (!annotations || annotations.length === 0 || deletedTokenIds.size === 0) {
    return annotations ?? [];
  }
  const lookup = buildTokenLookup(blocks);
  const nowIso = new Date().toISOString();

  return annotations.map((ann) => {
    if (ann.kind !== 'suggest_delete' || ann.status !== 'pending') return ann;
    const matchedIds = resolveAnnotationMatchedTokenIds(ann, blocks, lookup);
    if (matchedIds.length === 0) return ann;
    const allCovered = matchedIds.every(
      (id) => deletedTokenIds.has(id) || Boolean(lookup.get(id)?.token.deleted)
    );
    if (!allCovered) return ann;
    return {
      ...ann,
      status: 'confirmed',
      resolvedBy,
      resolvedAt: nowIso,
    };
  });
}

export interface ProofreadWaveformOverlayItem {
  annotation: DocumentProofreadAnnotation;
  startRatio: number;
  endRatio: number;
  editedStartSec: number;
  editedEndSec: number;
}

/**
 * 将文稿模式的「待确认」校对标注（如建议删除淡红蒙版、待确认金句等）投影到剪辑台波形编辑态时间轴。
 * 剪辑台确认删除或忽略后，不再生成待确认蒙版。
 */
export function buildProofreadWaveformOverlays(
  state: PodcastProjectState,
  timeline: TimelineComputation,
  totalSec: number
): ProofreadWaveformOverlayItem[] {
  const annotations = state.documentAnnotations ?? [];
  if (annotations.length === 0 || totalSec <= 0.01) return [];

  const lookup = buildTokenLookup(state.blocks);
  const overlays: ProofreadWaveformOverlayItem[] = [];

  for (const ann of annotations) {
    const effStatus = resolveEffectiveAnnotationStatus(ann, state.blocks, state.highlights, lookup);
    if (effStatus !== 'pending') continue;
    if (ann.sourceEndMs <= ann.sourceStartMs) continue;

    const projected = projectSourceRangesMsToEditedRatios(
      timeline,
      [{ sourceStartMs: ann.sourceStartMs, sourceEndMs: ann.sourceEndMs }],
      totalSec
    );
    if (projected.length === 0) continue;

    const startRatio = projected[0].startRatio;
    const endRatio = projected[projected.length - 1].endRatio;
    if (endRatio <= startRatio) continue;

    overlays.push({
      annotation: ann,
      startRatio,
      endRatio,
      editedStartSec: Number((startRatio * totalSec).toFixed(3)),
      editedEndSec: Number((endRatio * totalSec).toFixed(3)),
    });
  }

  return overlays;
}

export interface CloudSerializedSpan {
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
  proofreadStyle?: ProofreadMarkStyle;
  proofreadColor?: string;
  proofreadAuthor?: string;
  proofreadNote?: string;
  startSec: number;
  endSec: number;
}

export interface CloudSerializedParagraph {
  id: string;
  sectionId: string;
  startSec: number;
  endSec: number;
  charCount: number;
  spans: CloudSerializedSpan[];
}

export interface CloudSerializedSection {
  id: string;
  title: string;
  summary: string;
  startSec: number;
  endSec: number;
  wordCount: number;
  paragraphs: CloudSerializedParagraph[];
}

const PROOFREAD_COLOR_HEX: Record<ProofreadMarkColor, string> = {
  amber: '#f59e0b',
  emerald: '#10b981',
  rose: '#f43f5e',
  purple: '#a855f7',
  sky: '#0ea5e9',
};

/**
 * 将文稿章节与 tokenVisualMap 序列化为云端分享文稿结构，保留本地校对标注与剪辑台状态。
 */
export function serializeSectionsForCloud(
  sections: Array<{
    id: string;
    title: string;
    summary?: string;
    startSec: number;
    endSec: number;
    wordCount: number;
    paragraphs: Array<{
      id: string;
      sectionId: string;
      startSec: number;
      endSec: number;
      charCount: number;
      tokens: Array<{
        tokenId: string;
        speakerId: string;
        speakerName: string;
        speakerColor: string;
        text: string;
        isFiller?: boolean;
        deleted?: boolean;
        bleeped?: boolean;
        trackMuted?: boolean;
        startSec: number;
        endSec: number;
      }>;
    }>;
  }>,
  tokenVisualMap: Map<string, DocumentTokenVisualState>
): CloudSerializedSection[] {
  return sections.map((sec) => ({
    id: sec.id,
    title: sec.title,
    summary: sec.summary || '',
    startSec: sec.startSec,
    endSec: sec.endSec,
    wordCount: sec.wordCount,
    paragraphs: sec.paragraphs.map((p) => {
      const mergedSpans: CloudSerializedSpan[] = [];
      for (const tok of p.tokens) {
        const vis = tokenVisualMap.get(tok.tokenId);
        const tokDeleted = Boolean(tok.deleted);
        const tokBleeped = Boolean(tok.bleeped);
        const tokMuted = Boolean(tok.trackMuted);
        let proofreadStatus: 'pending' | 'confirmed' | undefined;
        let proofreadKind: 'delete' | 'highlight' | 'mark' | undefined;
        let proofreadStyle: ProofreadMarkStyle | undefined;
        let proofreadColor: string | undefined;
        let proofreadAuthor: string | undefined;
        let proofreadNote: string | undefined;

        if (vis?.confirmedDeleted || tokDeleted) {
          proofreadStatus = 'confirmed';
          proofreadKind = 'delete';
          proofreadAuthor = vis?.confirmedDeletedBy || '剪辑台';
        } else if (vis?.confirmedHighlight) {
          proofreadStatus = 'confirmed';
          proofreadKind = 'highlight';
          proofreadAuthor = vis.confirmedHighlight.confirmedBy || vis.confirmedHighlight.proposedBy;
        } else if (vis?.pendingDeleteAnnotation) {
          proofreadStatus = 'pending';
          proofreadKind = 'delete';
          proofreadStyle = vis.pendingDeleteAnnotation.markStyle || 'strikethrough';
          proofreadAuthor = vis.pendingDeleteAnnotation.authorName;
          proofreadNote = vis.pendingDeleteAnnotation.note;
        } else if (vis?.pendingHighlightAnnotation) {
          proofreadStatus = 'pending';
          proofreadKind = 'highlight';
          proofreadStyle = vis.pendingHighlightAnnotation.markStyle || 'underline';
          proofreadAuthor = vis.pendingHighlightAnnotation.authorName;
          proofreadNote = vis.pendingHighlightAnnotation.note;
        } else if (vis?.colorMarkAnnotation) {
          proofreadStatus = 'pending';
          proofreadKind = 'mark';
          proofreadStyle = vis.colorMarkAnnotation.markStyle || 'underline';
          proofreadColor =
            PROOFREAD_COLOR_HEX[vis.colorMarkAnnotation.markColor] || '#0ea5e9';
          proofreadAuthor = vis.colorMarkAnnotation.authorName;
          proofreadNote = vis.colorMarkAnnotation.note;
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
          prev.proofreadStyle === proofreadStyle &&
          prev.proofreadColor === proofreadColor &&
          prev.proofreadAuthor === proofreadAuthor &&
          prev.proofreadNote === proofreadNote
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
            ...(proofreadStyle ? { proofreadStyle } : {}),
            ...(proofreadColor ? { proofreadColor } : {}),
            ...(proofreadAuthor ? { proofreadAuthor } : {}),
            ...(proofreadNote ? { proofreadNote } : {}),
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
}
