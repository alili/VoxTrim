import {
  BleepRange,
  DocumentProofreadAnnotation,
  HighlightClip,
  PodcastProjectState,
  SpeakerTrack,
  TranscriptBlock,
} from '../types/podcast';
import { CutPointItem } from './cutAnalysisEngine';
import {
  resolveAnnotationMatchedTokenIds,
  resolveEffectiveAnnotationStatus,
} from './documentEditorHelpers';
import {
  MappedTokenTimeline,
  OverlapTimelineRegion,
  TimelineComputation,
} from './timelineEngine';

export type DeckFlowMode = 'focus' | 'horizontal' | 'vertical';
export type DeckFontSizePreset = 'md' | 'lg' | 'xl';
export type EditingRadarKind =
  | 'repetition'
  | 'filler'
  | 'long_silence'
  | 'overlap_pending'
  | 'proofread';

export const MIN_DECK_FONT_SIZE_PX = 14;
export const MAX_DECK_FONT_SIZE_PX = 32;
export const DEFAULT_DECK_FONT_SIZE_PX = 21;
export const DECK_FONT_SIZE_STEP_PX = 2;

export function clampDeckFontSizePx(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_DECK_FONT_SIZE_PX;
  const clamped = Math.max(MIN_DECK_FONT_SIZE_PX, Math.min(MAX_DECK_FONT_SIZE_PX, px));
  return Math.round(clamped * 2) / 2;
}

export interface DeckTypographySpec {
  focusBasePx: number;
  focusMinPx: number;
  neighborBasePx: number;
  neighborMinPx: number;
  farNeighborPx: number;
  cardBasePx: number;
  cardMinPx: number;
  horizontalFontScale: number;
}

export function resolveDeckTypography(fontSizePx: number): DeckTypographySpec {
  const safePx = clampDeckFontSizePx(fontSizePx);
  return {
    focusBasePx: safePx,
    focusMinPx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.84 * 2) / 2),
    neighborBasePx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.84 * 2) / 2),
    neighborMinPx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.74 * 2) / 2),
    farNeighborPx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.72)),
    cardBasePx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.92 * 2) / 2),
    cardMinPx: Math.max(MIN_DECK_FONT_SIZE_PX, Math.round(safePx * 0.8 * 2) / 2),
    horizontalFontScale: Math.max(1, Number((safePx / 17.5).toFixed(2))),
  };
}

export const DECK_FONT_SIZE_CONFIG: Record<
  DeckFontSizePreset,
  {
    label: string;
    focusTextClass: string;
    cardTextClass: string;
    horizontalFontScale: number;
  }
> = {
  md: {
    label: '标准 18px',
    focusTextClass: 'text-[18px] leading-[1.68]',
    cardTextClass: 'text-[17px] leading-[1.65]',
    horizontalFontScale: 1.06,
  },
  lg: {
    label: '大字 21px',
    focusTextClass: 'text-[21px] leading-[1.72]',
    cardTextClass: 'text-[19px] leading-[1.68]',
    horizontalFontScale: 1.2,
  },
  xl: {
    label: '特大 24px',
    focusTextClass: 'text-[24px] leading-[1.75]',
    cardTextClass: 'text-[22px] leading-[1.7]',
    horizontalFontScale: 1.36,
  },
};

export const RADAR_LONG_SILENCE_SEC = 0.85;

export interface RepeatedTokenGroup {
  id: string;
  speakerId: string;
  startSec: number;
  endSec: number;
  tokenIds: string[];
  repeatedText: string;
  summary: string;
}

export interface CutSplicePartialWordWarning {
  side: 'left' | 'right';
  wordText: string;
}

export interface CutSplicePreview {
  startSec: number;
  endSec: number;
  durationSec: number;
  beforeText: string;
  removedText: string;
  afterText: string;
  removedWordCount: number;
  isPureSilence: boolean;
  partialWordWarnings: CutSplicePartialWordWarning[];
}

export interface HoverTokenSnapshot {
  hoverSec: number;
  tokenId: string | null;
  turnIdx: number;
  speakerId: string;
  isSilence: boolean;
  silenceDurationSec: number;
  beforeCtx: string;
  focusText: string;
  afterCtx: string;
}

export interface EditingRadarItem {
  id: string;
  kind: EditingRadarKind;
  startSec: number;
  endSec: number;
  speakerId: string;
  speakerName: string;
  speakerColor: string;
  label: string;
  detail: string;
  tokenIds?: string[];
  blockId?: string;
}

export interface TurnSignalCounts {
  repetition: number;
  filler: number;
  longSilence: number;
  overlapPending: number;
  proofread: number;
}

export interface BleepTokenRun {
  id: string;
  tokenIds: string[];
  bleepRangeIds: string[];
  sourceStartMs: number;
  sourceEndMs: number;
  editedStartSec: number;
  editedEndSec: number;
  durationSec: number;
  text: string;
  speakerName: string;
  speakerColor: string;
}

export interface DeckMarkerVisibilityPrefs {
  showCuts: boolean;
  showSilences: boolean;
  showAssistHints: boolean;
}

export const DEFAULT_DECK_MARKER_VISIBILITY_PREFS: DeckMarkerVisibilityPrefs = {
  showCuts: true,
  showSilences: true,
  showAssistHints: true,
};

export const DECK_MARKER_PREFS_STORAGE_KEY = 'voxtrim_deck_marker_prefs_v1';

export type TokenRunPosition = 'none' | 'single' | 'start' | 'middle' | 'end';

export type CutMarkerVisualTier = 'subtle' | 'standard' | 'major';

export function computeTokenRunPosition(
  isActive: boolean,
  prevSame: boolean,
  nextSame: boolean
): TokenRunPosition {
  if (!isActive) return 'none';
  if (!prevSame && !nextSame) return 'single';
  if (!prevSame && nextSame) return 'start';
  if (prevSame && nextSame) return 'middle';
  return 'end';
}

export function classifyCutMarkerVisual(cut: CutPointItem): {
  tier: CutMarkerVisualTier;
  durationLabel: string | null;
} {
  if (
    cut.category === 'pause_tighten' ||
    (cut.removedWordCount === 0 && cut.removedDurationSec < 1.0)
  ) {
    return { tier: 'subtle', durationLabel: null };
  }
  if (cut.removedDurationSec >= 1.0) {
    return { tier: 'major', durationLabel: `-${cut.removedDurationSec.toFixed(1)}s` };
  }
  return { tier: 'standard', durationLabel: null };
}

/**
 * 取消指定连续哔声片段的消音：同步清理命中的 token.bleeped 与 state.bleepRanges（支持局部差集裁剪）。
 */
export function clearBleepRunFromState(
  state: PodcastProjectState,
  run: Pick<BleepTokenRun, 'tokenIds' | 'sourceStartMs' | 'sourceEndMs'>
): PodcastProjectState {
  const targetIdSet = new Set(run.tokenIds);
  const winStart = run.sourceStartMs - 15;
  const winEnd = run.sourceEndMs + 15;

  let blocksChanged = false;
  const nextBlocks = state.blocks.map((block) => {
    let tokChanged = false;
    const nextTokens = block.tokens.map((tok) => {
      if (!tok.bleeped) return tok;
      const midMs = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
      const hitById = targetIdSet.has(tok.id);
      const hitByRange = tok.type !== 'silence' && midMs >= winStart && midMs <= winEnd;
      if (!hitById && !hitByRange) return tok;
      tokChanged = true;
      return {
        ...tok,
        bleeped: false,
        bleepStyle: undefined,
      };
    });
    if (!tokChanged) return block;
    blocksChanged = true;
    return { ...block, tokens: nextTokens };
  });

  const existingRanges = state.bleepRanges ?? [];
  let rangesChanged = false;
  const nextRanges: BleepRange[] = [];
  for (let i = 0; i < existingRanges.length; i++) {
    const br = existingRanges[i];
    if (br.sourceEndMs <= winStart || br.sourceStartMs >= winEnd) {
      nextRanges.push(br);
      continue;
    }
    rangesChanged = true;
    if (br.sourceStartMs >= winStart && br.sourceEndMs <= winEnd) {
      continue;
    }
    if (winStart - br.sourceStartMs >= 30) {
      nextRanges.push({
        ...br,
        id: `${br.id}_l`,
        sourceEndMs: Math.round(winStart),
      });
    }
    if (br.sourceEndMs - winEnd >= 30) {
      nextRanges.push({
        ...br,
        id: `${br.id}_r`,
        sourceStartMs: Math.round(winEnd),
      });
    }
  }

  if (!blocksChanged && !rangesChanged) return state;
  return {
    ...state,
    ...(blocksChanged ? { blocks: nextBlocks } : {}),
    ...(rangesChanged ? { bleepRanges: nextRanges } : {}),
  };
}

export interface TurnHudEnrichment {
  cutsAfterTokenId: Map<string, CutPointItem[]>;
  leadingCuts: CutPointItem[];
  highlightTokenIds: Set<string>;
  highlightByTokenId: Map<string, HighlightClip>;
  bleepedTokenIds: Set<string>;
  bleepRunByTokenId: Map<string, BleepTokenRun>;
  cutCount: number;
  highlightCount: number;
  bleepRunCount: number;
  cpm: number | null;
  signalCounts: TurnSignalCounts;
}

export interface DeckTurnHudInput {
  turnKey: string;
  speakerId: string;
  speakerName?: string;
  speakerColor?: string;
  editedStartSec: number;
  editedEndSec: number;
  tokens: Array<{ mapped: MappedTokenTimeline; flatIndex: number }>;
  overlaps: OverlapTimelineRegion[];
}

const VALID_REDUPLICATION_WHITELIST = new Set([
  '哈哈',
  '呵呵',
  '嘿嘿',
  '嘻嘻',
  '谢谢',
  '慢慢',
  '看看',
  '想想',
  '试试',
  '好好',
  '刚刚',
  '常常',
  '仅仅',
  '往往',
  '偏偏',
  '悄悄',
  '渐渐',
  '隐隐',
  '远远',
  '深深',
  '小小',
  '大大',
  '多多',
  '早早',
  '高高',
  '低低',
  '轻轻',
  '重重',
  '明明',
  '紧紧',
  '天天',
  '年年',
  '人人',
  '事事',
  '处处',
  '时时',
  '个个',
  '家家',
  '点点',
  '次次',
  '句句',
  '步步',
  '层层',
  '样样',
  '种种',
  '对对',
  '嗯嗯',
  '哦哦',
  '啊啊',
  '哇哇',
  '等等',
  '走走',
  '聊聊',
  '听听',
  '说说',
  '写写',
  '算算',
]);

const LEADING_TRAILING_PUNCT_RE =
  /^[\s，。？！、；：,.?!;:（）()《》「」『』\[\]"'“”‘’…—·\-]+|[\s，。？！、；：,.?!;:（）()《》「」『』\[\]"'“”‘’…—·\-]+$/g;

function normalizeTokenForRepeat(text: string): string {
  return text.replace(LEADING_TRAILING_PUNCT_RE, '').toLowerCase();
}

function isReasonableChineseReduplication(singleNorm: string): boolean {
  if (singleNorm.length !== 1) return false;
  return VALID_REDUPLICATION_WHITELIST.has(singleNorm + singleNorm);
}

/**
 * O(N) 检测连续重复词与 2-gram / 3-gram 短语重说（结巴/口误），过滤常见汉语合理叠词。
 */
export function detectRepeatedTokens(mappedTokens: MappedTokenTimeline[]): {
  repeatedTokenIds: Set<string>;
  groups: RepeatedTokenGroup[];
} {
  const repeatedTokenIds = new Set<string>();
  const groups: RepeatedTokenGroup[] = [];

  interface ActiveWordEntry {
    mapped: MappedTokenTimeline;
    norm: string;
    isPureFiller: boolean;
  }

  const words: ActiveWordEntry[] = [];
  for (let i = 0; i < mappedTokens.length; i++) {
    const m = mappedTokens[i];
    if (m.token.deleted || m.token.type !== 'word' || m.token.trackMuted) continue;
    const norm = normalizeTokenForRepeat(m.token.text);
    if (!norm) continue;
    words.push({
      mapped: m,
      norm,
      isPureFiller: m.token.fillerTag === 'pure',
    });
  }

  const n = words.length;
  if (n < 2) {
    return { repeatedTokenIds, groups };
  }

  // 1) 单词连续重复检测（合并连续多次重复为一个组，仅标前面冗余部分）
  let i = 0;
  while (i < n - 1) {
    const cur = words[i];
    const next = words[i + 1];
    if (
      cur.mapped.speakerId === next.mapped.speakerId &&
      cur.norm === next.norm &&
      next.mapped.editedStartSec - cur.mapped.editedEndSec <= 1.2 &&
      !VALID_REDUPLICATION_WHITELIST.has(cur.norm) &&
      !isReasonableChineseReduplication(cur.norm)
    ) {
      let runEnd = i + 1;
      while (
        runEnd + 1 < n &&
        words[runEnd + 1].mapped.speakerId === cur.mapped.speakerId &&
        words[runEnd + 1].norm === cur.norm &&
        words[runEnd + 1].mapped.editedStartSec - words[runEnd].mapped.editedEndSec <= 1.2
      ) {
        runEnd++;
      }
      const redundantIds: string[] = [];
      for (let k = i; k < runEnd; k++) {
        const tid = words[k].mapped.token.id;
        repeatedTokenIds.add(tid);
        redundantIds.push(tid);
      }
      const firstM = words[i].mapped;
      const lastRedundantM = words[runEnd - 1].mapped;
      groups.push({
        id: `rep_1_${firstM.token.id}`,
        speakerId: firstM.speakerId,
        startSec: firstM.editedStartSec,
        endSec: lastRedundantM.editedEndSec,
        tokenIds: redundantIds,
        repeatedText: cur.mapped.token.text.trim(),
        summary: `重复「${cur.mapped.token.text.trim()}」×${runEnd - i + 1}`,
      });
      i = runEnd + 1;
      continue;
    }
    i++;
  }

  // 2) 2-gram / 3-gram 短语重说检测（允许中间隔至多 1 个纯口癖词）
  let p = 0;
  while (p < n - 3) {
    let matched = false;
    for (const gramLen of [3, 2]) {
      if (p + gramLen * 2 > n) continue;

      const firstSpId = words[p].mapped.speakerId;
      let firstValid = true;
      let firstNorm = '';
      for (let k = 0; k < gramLen; k++) {
        const w = words[p + k];
        if (w.mapped.speakerId !== firstSpId) {
          firstValid = false;
          break;
        }
        if (k > 0 && w.mapped.editedStartSec - words[p + k - 1].mapped.editedEndSec > 1.2) {
          firstValid = false;
          break;
        }
        firstNorm += w.norm;
      }
      if (!firstValid || firstNorm.length < 2 || VALID_REDUPLICATION_WHITELIST.has(firstNorm)) {
        continue;
      }

      // 尝试 0 个间隔词或跳过 1 个纯口癖词
      for (const skipFiller of [0, 1]) {
        const secondStart = p + gramLen + skipFiller;
        if (secondStart + gramLen > n) continue;
        if (skipFiller === 1 && !words[p + gramLen].isPureFiller) continue;
        if (
          words[secondStart].mapped.speakerId !== firstSpId ||
          words[secondStart].mapped.editedStartSec - words[p + gramLen - 1].mapped.editedEndSec >
            1.8
        ) {
          continue;
        }

        let secondValid = true;
        let secondNorm = '';
        for (let k = 0; k < gramLen; k++) {
          const w = words[secondStart + k];
          if (w.mapped.speakerId !== firstSpId) {
            secondValid = false;
            break;
          }
          if (
            k > 0 &&
            w.mapped.editedStartSec - words[secondStart + k - 1].mapped.editedEndSec > 1.2
          ) {
            secondValid = false;
            break;
          }
          secondNorm += w.norm;
        }
        if (!secondValid || secondNorm !== firstNorm) continue;

        const redundantIds: string[] = [];
        let alreadyMarked = false;
        for (let k = p; k < p + gramLen + skipFiller; k++) {
          const tid = words[k].mapped.token.id;
          if (repeatedTokenIds.has(tid)) alreadyMarked = true;
          redundantIds.push(tid);
        }
        if (!alreadyMarked) {
          redundantIds.forEach((id) => repeatedTokenIds.add(id));
          const phraseTxt = words
            .slice(p, p + gramLen)
            .map((w) => w.mapped.token.text)
            .join('');
          groups.push({
            id: `rep_n_${words[p].mapped.token.id}`,
            speakerId: firstSpId,
            startSec: words[p].mapped.editedStartSec,
            endSec: words[p + gramLen + skipFiller - 1].mapped.editedEndSec,
            tokenIds: redundantIds,
            repeatedText: phraseTxt,
            summary: `重说「${phraseTxt}」`,
          });
        }
        p = secondStart + gramLen;
        matched = true;
        break;
      }
      if (matched) break;
    }
    if (!matched) p++;
  }

  groups.sort((a, b) => a.startSec - b.startSec);
  return { repeatedTokenIds, groups };
}

function lowerBoundEditedEnd(mappedTokens: MappedTokenTimeline[], targetSec: number): number {
  let lo = 0;
  let hi = mappedTokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (mappedTokens[mid].editedEndSec <= targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function collectContextText(
  mappedTokens: MappedTokenTimeline[],
  startIdx: number,
  step: -1 | 1,
  maxChars: number
): string {
  const parts: string[] = [];
  let charCount = 0;
  let truncated = false;
  for (let idx = startIdx; idx >= 0 && idx < mappedTokens.length; idx += step) {
    const m = mappedTokens[idx];
    if (m.token.deleted || m.token.type === 'silence' || m.token.trackMuted) continue;
    const txt = m.token.bleeped ? '[消音]' : m.token.text;
    if (!txt) continue;
    if (charCount + txt.length > maxChars && parts.length > 0) {
      truncated = true;
      break;
    }
    parts.push(txt);
    charCount += txt.length;
    if (charCount >= maxChars) {
      if (idx + step >= 0 && idx + step < mappedTokens.length) {
        truncated = true;
      }
      break;
    }
  }
  if (step === -1) {
    parts.reverse();
    const joined = parts.join('');
    return truncated ? `…${joined}` : joined;
  }
  const joined = parts.join('');
  return truncated ? `${joined}…` : joined;
}

function summarizeRemovedText(parts: string[]): string {
  const raw = parts.join('').trim();
  if (!raw) return '纯静音 / 气口';
  if (raw.length <= 24) return raw;
  return `${raw.slice(0, 12)}…${raw.slice(-8)}`;
}

/**
 * O(log N) 计算波形框选切掉后的前后拼句衔接预演及左右半字切割风险。
 */
export function computeCutSplicePreview(
  mappedTokens: MappedTokenTimeline[],
  startSec: number,
  endSec: number
): CutSplicePreview | null {
  const s = Math.min(startSec, endSec);
  const e = Math.max(startSec, endSec);
  const durationSec = e - s;
  if (durationSec < 0.02 || mappedTokens.length === 0) return null;

  const firstIdx = lowerBoundEditedEnd(mappedTokens, s + 0.005);
  let lastIdx = firstIdx - 1;
  const removedParts: string[] = [];
  let removedWordCount = 0;
  let firstWord: MappedTokenTimeline | null = null;
  let lastWord: MappedTokenTimeline | null = null;

  for (let i = firstIdx; i < mappedTokens.length; i++) {
    const m = mappedTokens[i];
    if (m.editedStartSec >= e - 0.005) break;
    lastIdx = i;
    if (m.token.deleted || m.token.trackMuted) continue;
    if (m.token.type === 'word') {
      removedWordCount++;
      if (!firstWord) firstWord = m;
      lastWord = m;
      removedParts.push(m.token.bleeped ? '[消音]' : m.token.text);
    } else if (m.token.type === 'laughter') {
      removedWordCount++;
      removedParts.push(m.token.text || '[笑声]');
    }
  }

  const partialWordWarnings: CutSplicePartialWordWarning[] = [];
  const PARTIAL_TOLERANCE_SEC = 0.04;
  if (
    firstWord &&
    s > firstWord.editedStartSec + PARTIAL_TOLERANCE_SEC &&
    s < firstWord.editedEndSec - PARTIAL_TOLERANCE_SEC
  ) {
    partialWordWarnings.push({ side: 'left', wordText: firstWord.token.text });
  }
  if (
    lastWord &&
    e > lastWord.editedStartSec + PARTIAL_TOLERANCE_SEC &&
    e < lastWord.editedEndSec - PARTIAL_TOLERANCE_SEC
  ) {
    partialWordWarnings.push({ side: 'right', wordText: lastWord.token.text });
  }

  const beforeAnchor = Math.min(firstIdx - 1, mappedTokens.length - 1);
  const afterAnchor = Math.max(firstIdx, lastIdx + 1);
  const beforeText = collectContextText(mappedTokens, beforeAnchor, -1, 14);
  const afterText = collectContextText(mappedTokens, afterAnchor, 1, 14);

  return {
    startSec: s,
    endSec: e,
    durationSec,
    beforeText,
    removedText: summarizeRemovedText(removedParts),
    afterText,
    removedWordCount,
    isPureSilence: removedWordCount === 0,
    partialWordWarnings,
  };
}

/**
 * O(log N) 根据波形鼠标悬停秒数查找对应词元或静音上下文，用于实时透视。
 */
export function findHoverTokenSnapshot(
  mappedTokens: MappedTokenTimeline[],
  hoverSec: number,
  turnIdxByTokenId: ReadonlyMap<string, number>
): HoverTokenSnapshot | null {
  if (!Number.isFinite(hoverSec) || mappedTokens.length === 0) return null;

  const idx = lowerBoundEditedEnd(mappedTokens, hoverSec);
  let hitIdx = -1;

  if (idx < mappedTokens.length) {
    const cand = mappedTokens[idx];
    if (!cand.token.deleted && hoverSec >= cand.editedStartSec - 0.08) {
      hitIdx = idx;
    }
  }
  if (hitIdx < 0 && idx > 0) {
    const prev = mappedTokens[idx - 1];
    if (!prev.token.deleted && hoverSec <= prev.editedEndSec + 0.08) {
      hitIdx = idx - 1;
    }
  }
  if (hitIdx < 0) return null;

  const hit = mappedTokens[hitIdx];
  const isSilence = hit.token.type === 'silence';
  const beforeCtx = collectContextText(mappedTokens, hitIdx - 1, -1, 16);
  const afterCtx = collectContextText(mappedTokens, hitIdx + 1, 1, 16);

  return {
    hoverSec,
    tokenId: hit.token.id,
    turnIdx: turnIdxByTokenId.get(hit.token.id) ?? -1,
    speakerId: hit.speakerId,
    isSilence,
    silenceDurationSec: isSilence ? hit.token.durationSec : 0,
    beforeCtx,
    focusText: isSilence
      ? `⎵ 气口 ${hit.token.durationSec.toFixed(1)}s`
      : hit.token.bleeped
        ? '[消音]'
        : hit.token.text,
    afterCtx,
  };
}

export function buildEditingRadarItems(params: {
  blocks: TranscriptBlock[];
  timeline: TimelineComputation;
  tracks: SpeakerTrack[];
  documentAnnotations?: DocumentProofreadAnnotation[];
  highlights?: HighlightClip[];
  repeatedGroups: RepeatedTokenGroup[];
}): {
  items: EditingRadarItem[];
  countsByKind: Record<EditingRadarKind, number>;
} {
  const { blocks, timeline, tracks, documentAnnotations, highlights, repeatedGroups } = params;
  const trackById = new Map<string, SpeakerTrack>();
  for (const t of tracks) trackById.set(t.id, t);

  const mappedById = new Map<string, MappedTokenTimeline>();
  for (const m of timeline.mappedTokens) {
    mappedById.set(m.tokenId, m);
  }

  const items: EditingRadarItem[] = [];
  const countsByKind: Record<EditingRadarKind, number> = {
    repetition: 0,
    filler: 0,
    long_silence: 0,
    overlap_pending: 0,
    proofread: 0,
  };

  // 1. 重复 / 结巴口误
  for (const g of repeatedGroups) {
    const sp = trackById.get(g.speakerId);
    items.push({
      id: g.id,
      kind: 'repetition',
      startSec: g.startSec,
      endSec: g.endSec,
      speakerId: g.speakerId,
      speakerName: sp?.name ?? g.speakerId,
      speakerColor: sp?.color ?? '#c084fc',
      label: g.summary,
      detail: '连续重复/重说片段，建议试听并切掉冗余',
      tokenIds: g.tokenIds,
    });
    countsByKind.repetition++;
  }

  // 2. 口癖簇 & 3. 长气口
  let openFillerCluster: {
    speakerId: string;
    startSec: number;
    endSec: number;
    tokenIds: string[];
    texts: string[];
  } | null = null;

  const flushFillerCluster = () => {
    if (!openFillerCluster) return;
    const sp = trackById.get(openFillerCluster.speakerId);
    const preview = openFillerCluster.texts.join('').slice(0, 12);
    items.push({
      id: `radar_filler_${openFillerCluster.tokenIds[0]}`,
      kind: 'filler',
      startSec: openFillerCluster.startSec,
      endSec: openFillerCluster.endSec,
      speakerId: openFillerCluster.speakerId,
      speakerName: sp?.name ?? openFillerCluster.speakerId,
      speakerColor: sp?.color ?? '#f59e0b',
      label: `口癖「${preview}」`,
      detail: '纯语气垫词，可按需切短或删除',
      tokenIds: openFillerCluster.tokenIds,
    });
    countsByKind.filler++;
    openFillerCluster = null;
  };

  for (let i = 0; i < timeline.mappedTokens.length; i++) {
    const m = timeline.mappedTokens[i];
    if (m.token.deleted || m.token.trackMuted) continue;

    if (m.token.type === 'word' && m.token.fillerTag === 'pure') {
      if (
        openFillerCluster &&
        openFillerCluster.speakerId === m.speakerId &&
        m.editedStartSec - openFillerCluster.endSec <= 0.6
      ) {
        openFillerCluster.endSec = m.editedEndSec;
        openFillerCluster.tokenIds.push(m.token.id);
        openFillerCluster.texts.push(m.token.text);
      } else {
        flushFillerCluster();
        openFillerCluster = {
          speakerId: m.speakerId,
          startSec: m.editedStartSec,
          endSec: m.editedEndSec,
          tokenIds: [m.token.id],
          texts: [m.token.text],
        };
      }
      continue;
    }

    flushFillerCluster();

    if (m.token.type === 'silence' && m.token.durationSec >= RADAR_LONG_SILENCE_SEC) {
      const sp = trackById.get(m.speakerId);
      items.push({
        id: `radar_sil_${m.token.id}`,
        kind: 'long_silence',
        startSec: m.editedStartSec,
        endSec: m.editedEndSec,
        speakerId: m.speakerId,
        speakerName: sp?.name ?? m.speakerId,
        speakerColor: sp?.color ?? '#38bdf8',
        label: `长气口 ${m.token.durationSec.toFixed(1)}s`,
        detail: '停顿较长，可缩短或直接切掉',
        tokenIds: [m.token.id],
      });
      countsByKind.long_silence++;
    }
  }
  flushFillerCluster();

  // 4. 待决策双人重叠
  for (const ov of timeline.overlapRegions) {
    if (ov.decisionStatus !== 'pending_decision') continue;
    const sp = trackById.get(ov.primarySpeakerId);
    items.push({
      id: `radar_ov_${ov.id}`,
      kind: 'overlap_pending',
      startSec: ov.editedStartSec,
      endSec: ov.editedEndSec,
      speakerId: ov.primarySpeakerId,
      speakerName: ov.primarySpeakerName,
      speakerColor: sp?.color ?? '#fb923c',
      label: `重叠待决 · ${ov.secondarySpeakerName}`,
      detail: ov.text ? `副轨：${ov.text}` : '检测到双人同时发言，待决定是否静音副轨',
      blockId: ov.blockId,
    });
    countsByKind.overlap_pending++;
  }

  // 5. 待确认文稿校对建议
  if (documentAnnotations && documentAnnotations.length > 0) {
    const tokenLookup = new Map<
      string,
      { block: TranscriptBlock; token: TranscriptBlock['tokens'][number] }
    >();
    for (const blk of blocks) {
      for (const tok of blk.tokens) {
        tokenLookup.set(tok.id, { block: blk, token: tok });
      }
    }
    for (const ann of documentAnnotations) {
      if (ann.kind !== 'suggest_delete' && ann.kind !== 'suggest_highlight') continue;
      const eff = resolveEffectiveAnnotationStatus(ann, blocks, highlights ?? [], tokenLookup);
      if (eff !== 'pending') continue;
      const matchedIds = resolveAnnotationMatchedTokenIds(ann, blocks, tokenLookup);
      let startSec = Infinity;
      let endSec = -Infinity;
      let speakerId = ann.speakerId ?? '';
      for (const tid of matchedIds) {
        const m = mappedById.get(tid);
        if (!m) continue;
        if (!speakerId) speakerId = m.speakerId;
        if (m.editedStartSec < startSec) startSec = m.editedStartSec;
        if (m.editedEndSec > endSec) endSec = m.editedEndSec;
      }
      if (!Number.isFinite(startSec)) continue;
      const sp = trackById.get(speakerId);
      items.push({
        id: `radar_pr_${ann.id}`,
        kind: 'proofread',
        startSec,
        endSec: Math.max(startSec, endSec),
        speakerId,
        speakerName: sp?.name ?? ann.authorName,
        speakerColor: sp?.color ?? '#f43f5e',
        label: ann.kind === 'suggest_delete' ? `建议删「${ann.quoteText.slice(0, 10)}」` : `建议金句`,
        detail: `${ann.authorName}${ann.note ? `：${ann.note}` : ''}`,
        tokenIds: matchedIds,
      });
      countsByKind.proofread++;
    }
  }

  items.sort((a, b) => a.startSec - b.startSec);
  return { items, countsByKind };
}

/**
 * 二分查找当前时间前/后的下一个剪辑雷达异常点（支持首尾回绕）。
 */
export function findAdjacentRadarItem(
  items: EditingRadarItem[],
  filterKind: EditingRadarKind | 'all',
  currentSec: number,
  direction: 'prev' | 'next'
): EditingRadarItem | null {
  const pool = filterKind === 'all' ? items : items.filter((item) => item.kind === filterKind);
  if (pool.length === 0) return null;

  if (direction === 'next') {
    const threshold = currentSec + 0.08;
    let lo = 0;
    let hi = pool.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pool[mid].startSec <= threshold) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return pool[lo < pool.length ? lo : 0];
  }

  const threshold = currentSec - 0.08;
  let lo = 0;
  let hi = pool.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pool[mid].startSec < threshold) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const idx = lo - 1;
  return pool[idx >= 0 ? idx : pool.length - 1];
}

/**
 * 为每个发言段映射段内已切接缝、金句词、语速与异常计数摘要。
 */
export function buildTurnHudEnrichments(params: {
  turns: DeckTurnHudInput[];
  cutPoints: CutPointItem[];
  highlights: HighlightClip[];
  bleepRanges?: BleepRange[];
  repeatedTokenIds: ReadonlySet<string>;
  pendingProofreadByTurn: ReadonlyMap<number, ReadonlyMap<string, unknown>>;
}): Map<string, TurnHudEnrichment> {
  const { turns, cutPoints, highlights, bleepRanges, repeatedTokenIds, pendingProofreadByTurn } = params;
  const result = new Map<string, TurnHudEnrichment>();
  if (turns.length === 0) return result;

  // 仅保留发生在正片时间轴内的切点，按 editedSec 升序排列以便单指针匹配
  const sortedCuts = cutPoints
    .filter((c) => Number.isFinite(c.editedSec))
    .slice()
    .sort((a, b) => a.editedSec - b.editedSec);

  let cutCursor = 0;

  for (let idx = 0; idx < turns.length; idx++) {
    const turn = turns[idx];
    const cutsAfterTokenId = new Map<string, CutPointItem[]>();
    const leadingCuts: CutPointItem[] = [];
    const highlightTokenIds = new Set<string>();
    const highlightByTokenId = new Map<string, HighlightClip>();
    const turnHighlightIds = new Set<string>();
    const bleepedTokenIds = new Set<string>();
    const bleepMatchedRangeIdsByTokenId = new Map<string, string[]>();
    const bleepRunByTokenId = new Map<string, BleepTokenRun>();
    let cutCount = 0;
    const signalCounts: TurnSignalCounts = {
      repetition: 0,
      filler: 0,
      longSilence: 0,
      overlapPending: turn.overlaps.filter((o) => o.decisionStatus === 'pending_decision').length,
      proofread: pendingProofreadByTurn.get(idx)?.size ?? 0,
    };

    // 1. 分配落在本段 [editedStartSec - 0.06, editedEndSec + 0.06] 内的已切接缝
    while (cutCursor < sortedCuts.length && sortedCuts[cutCursor].editedSec < turn.editedStartSec - 0.06) {
      cutCursor++;
    }
    let scanCut = cutCursor;
    while (scanCut < sortedCuts.length && sortedCuts[scanCut].editedSec <= turn.editedEndSec + 0.06) {
      const cut = sortedCuts[scanCut];
      // 找到最后一个 editedEndSec <= cut.editedSec + 0.06 的词元
      let anchorTokId: string | null = null;
      for (let ti = 0; ti < turn.tokens.length; ti++) {
        const m = turn.tokens[ti].mapped;
        if (m.editedEndSec <= cut.editedSec + 0.06) {
          anchorTokId = m.token.id;
        } else {
          break;
        }
      }
      if (anchorTokId) {
        let bucket = cutsAfterTokenId.get(anchorTokId);
        if (!bucket) {
          bucket = [];
          cutsAfterTokenId.set(anchorTokId, bucket);
        }
        bucket.push(cut);
      } else {
        leadingCuts.push(cut);
      }
      cutCount++;
      scanCut++;
    }

    // 2. 金句、语速与段内异常计数
    let speechDurSec = 0;
    let charCount = 0;
    for (let ti = 0; ti < turn.tokens.length; ti++) {
      const m = turn.tokens[ti].mapped;
      const tok = m.token;
      if (tok.deleted) continue;

      if (tok.type === 'silence') {
        if (tok.durationSec >= RADAR_LONG_SILENCE_SEC) {
          signalCounts.longSilence++;
        }
        continue;
      }

      if (tok.type === 'word' && !tok.trackMuted) {
        const dur = Math.max(0, m.editedEndSec - m.editedStartSec);
        speechDurSec += dur;
        charCount += tok.text.trim().length;
      }

      if (repeatedTokenIds.has(tok.id)) {
        signalCounts.repetition++;
      }
      if (tok.fillerTag === 'pure') {
        signalCounts.filler++;
      }

      if (highlights.length > 0) {
        const tokMidMs = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
        for (let hi = 0; hi < highlights.length; hi++) {
          const hl = highlights[hi];
          if (tokMidMs >= hl.sourceStartMs - 20 && tokMidMs <= hl.sourceEndMs + 20) {
            highlightTokenIds.add(tok.id);
            highlightByTokenId.set(tok.id, hl);
            turnHighlightIds.add(hl.id);
            break;
          }
        }
      }

      let isTokBleeped = Boolean(tok.bleeped);
      if (bleepRanges && bleepRanges.length > 0) {
        const tokMidMs = (tok.sourceStartMs + tok.sourceEndMs) * 0.5;
        const tokDurMs = tok.sourceEndMs - tok.sourceStartMs;
        const matchedRangeIds: string[] = [];
        for (let bi = 0; bi < bleepRanges.length; bi++) {
          const br = bleepRanges[bi];
          const overlap =
            Math.min(tok.sourceEndMs, br.sourceEndMs) -
            Math.max(tok.sourceStartMs, br.sourceStartMs);
          if (
            (tokMidMs >= br.sourceStartMs && tokMidMs <= br.sourceEndMs) ||
            (overlap > 0 && overlap >= Math.max(15, tokDurMs * 0.35))
          ) {
            isTokBleeped = true;
            matchedRangeIds.push(br.id);
          }
        }
        if (matchedRangeIds.length > 0) {
          bleepMatchedRangeIdsByTokenId.set(tok.id, matchedRangeIds);
        }
      }
      if (isTokBleeped) {
        bleepedTokenIds.add(tok.id);
      }
    }

    // 3. 将段内连续哔声词归组为可交互的 BleepTokenRun
    let bleepRunCount = 0;
    let activeRun: {
      tokenIds: string[];
      rangeIdSet: Set<string>;
      sourceStartMs: number;
      sourceEndMs: number;
      editedStartSec: number;
      editedEndSec: number;
      textParts: string[];
    } | null = null;

    const flushBleepRun = () => {
      if (!activeRun || activeRun.tokenIds.length === 0) {
        activeRun = null;
        return;
      }
      bleepRunCount++;
      const run: BleepTokenRun = {
        id: `bleep_${turn.turnKey}_${activeRun.tokenIds[0]}`,
        tokenIds: activeRun.tokenIds,
        bleepRangeIds: Array.from(activeRun.rangeIdSet),
        sourceStartMs: activeRun.sourceStartMs,
        sourceEndMs: activeRun.sourceEndMs,
        editedStartSec: activeRun.editedStartSec,
        editedEndSec: activeRun.editedEndSec,
        durationSec: Math.max(0.05, activeRun.editedEndSec - activeRun.editedStartSec),
        text: activeRun.textParts.join(''),
        speakerName: turn.speakerName ?? turn.speakerId,
        speakerColor: turn.speakerColor ?? '#ef4444',
      };
      for (let ri = 0; ri < activeRun.tokenIds.length; ri++) {
        bleepRunByTokenId.set(activeRun.tokenIds[ri], run);
      }
      activeRun = null;
    };

    for (let ti = 0; ti < turn.tokens.length; ti++) {
      const m = turn.tokens[ti].mapped;
      const tok = m.token;
      if (tok.deleted) continue;
      if (tok.type === 'silence') {
        if (tok.durationSec >= 0.6) {
          flushBleepRun();
        }
        continue;
      }
      if (bleepedTokenIds.has(tok.id)) {
        const matchedRangeIds = bleepMatchedRangeIdsByTokenId.get(tok.id);
        if (!activeRun) {
          activeRun = {
            tokenIds: [tok.id],
            rangeIdSet: new Set(matchedRangeIds ?? []),
            sourceStartMs: tok.sourceStartMs,
            sourceEndMs: tok.sourceEndMs,
            editedStartSec: m.editedStartSec,
            editedEndSec: m.editedEndSec,
            textParts: [tok.text],
          };
        } else {
          activeRun.tokenIds.push(tok.id);
          if (matchedRangeIds) {
            for (let mi = 0; mi < matchedRangeIds.length; mi++) {
              activeRun.rangeIdSet.add(matchedRangeIds[mi]);
            }
          }
          activeRun.sourceStartMs = Math.min(activeRun.sourceStartMs, tok.sourceStartMs);
          activeRun.sourceEndMs = Math.max(activeRun.sourceEndMs, tok.sourceEndMs);
          activeRun.editedStartSec = Math.min(activeRun.editedStartSec, m.editedStartSec);
          activeRun.editedEndSec = Math.max(activeRun.editedEndSec, m.editedEndSec);
          activeRun.textParts.push(tok.text);
        }
      } else {
        flushBleepRun();
      }
    }
    flushBleepRun();

    const cpm =
      speechDurSec >= 3.0 && charCount >= 8 ? Math.round((charCount / speechDurSec) * 60) : null;

    result.set(turn.turnKey, {
      cutsAfterTokenId,
      leadingCuts,
      highlightTokenIds,
      highlightByTokenId,
      bleepedTokenIds,
      bleepRunByTokenId,
      cutCount,
      highlightCount: turnHighlightIds.size,
      bleepRunCount,
      cpm,
      signalCounts,
    });
  }

  return result;
}

/**
 * 计算将指定元素中心对齐到滚动视窗正中央的目标滚动偏移量。
 * 若已在死区范围内且未开启 force，返回 null 以避免同句微调抖动。
 */
export function computeCenteredScrollOffset(params: {
  itemStartPx: number;
  itemSizePx: number;
  viewportStartPx: number;
  viewportSizePx: number;
  currentScrollPx: number;
  maxScrollPx: number;
  targetViewportOffsetPx?: number;
  deadzonePx?: number;
  force?: boolean;
}): number | null {
  const {
    itemStartPx,
    itemSizePx,
    viewportStartPx,
    viewportSizePx,
    currentScrollPx,
    maxScrollPx,
    targetViewportOffsetPx,
    deadzonePx = 8,
    force = false,
  } = params;
  const safeMax = Math.max(0, maxScrollPx);
  const itemCenterInContent = itemStartPx + itemSizePx * 0.5 - viewportStartPx + currentScrollPx;
  const anchorOffset = targetViewportOffsetPx ?? viewportSizePx * 0.5;
  const desired = Math.max(0, Math.min(safeMax, itemCenterInContent - anchorOffset));
  if (!force && Math.abs(desired - currentScrollPx) < deadzonePx) {
    return null;
  }
  return desired;
}

/**
 * 计算页面视觉水平中心（window.innerWidth / 2）在当前文字块容器内的局部坐标，
 * 并按绿色卡片半宽与安全边距夹紧在容器范围内，避免被左右侧边栏挤压裁切。
 */
export function computePageVisualCenterInContainer(params: {
  containerLeftPx: number;
  containerWidthPx: number;
  windowWidthPx: number;
  cardWidthPx: number;
  edgePaddingPx?: number;
}): number {
  const {
    containerLeftPx,
    containerWidthPx,
    windowWidthPx,
    cardWidthPx,
    edgePaddingPx = 12,
  } = params;
  if (containerWidthPx <= 0) return 0;
  const rawLocalCenter =
    windowWidthPx > 0 ? windowWidthPx * 0.5 - containerLeftPx : containerWidthPx * 0.5;
  const halfCard = Math.min(cardWidthPx * 0.5, containerWidthPx * 0.5);
  const minCenter = Math.min(containerWidthPx * 0.5, halfCard + edgePaddingPx);
  const maxCenter = Math.max(containerWidthPx * 0.5, containerWidthPx - halfCard - edgePaddingPx);
  return Math.max(minCenter, Math.min(maxCenter, rawLocalCenter));
}
