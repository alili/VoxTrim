import {
  LiveAudioFormat,
  LiveEditConfig,
  LiveEditSuggestion,
  LiveEditTextSpan,
  LiveGoldenQuote,
  LiveScenario,
  LiveSessionSnapshot,
  LiveUtterance,
} from '../types/liveSession';

/**
 * 实时剪辑辅助（口语词/口吃标记、重说剪辑建议、手动待剪）与手动金句标注仅在播客模式（dialogue）启用。
 */
export function isLiveEditAssistSupported(scenario?: LiveScenario | null): boolean {
  return scenario === 'dialogue';
}

export const DEFAULT_RETAKE_KEYWORDS: string[] = [
  '重说',
  '重来',
  '重新说',
  '重新讲',
  '重录',
  '刚才说错了',
  '说错了重来',
  '这段重来',
  '嘴瓢了',
  '再来一遍',
  '再说一遍',
];

export const DEFAULT_LIVE_EDIT_CONFIG: LiveEditConfig = {
  enableFillerSuggestions: true,
  enableRetakeAutoCut: true,
  retakeKeywords: [...DEFAULT_RETAKE_KEYWORDS],
  customHabitWords: [],
};

const PUNCT_STRIP_RE = /[，。？！、；：,.?!;:…~～—\s]+/g;
const TRAILING_PUNCT_RE = /[，。？！、；：,.?!;:…~～—]+$/;
const SHORT_BACKCHANNEL_RE = /^[嗯啊对好的哈哦是的嘛]+[。，！？~]?$/;
const MODAL_A_RE = /^啊+$/;
const HESITATION_ONLY_RE = /^[呃啊嗯额哦唔诶]+$/;
const NEIG_NOUN_RE =
  /^(?:阶段|时代|产品|方案|人|时候|问题|地方|公司|团队|项目|东西|模型|功能|意思|方向|角度|点)/;

// 常见中文正常叠词，避免被误判为口吃重复
const NORMAL_REDUPLICATIONS = new Set([
  '慢慢',
  '好好',
  '看看',
  '试试',
  '想想',
  '聊聊',
  '说说',
  '听听',
  '走走',
  '等等',
  '谢谢',
  '哈哈',
  '呵呵',
  '嘿嘿',
  '爸爸',
  '妈妈',
  '哥哥',
  '姐姐',
  '弟弟',
  '妹妹',
  '宝宝',
  '刚刚',
  '常常',
  '天天',
  '年年',
  '人人',
  '个个',
  '步步',
  '渐渐',
  '轻轻',
  '悄悄',
  '大大',
  '小小',
  '多多',
  '少少',
  '早早',
  '晚晚',
  '家家',
  '户户',
  '处处',
  '事事',
  '次次',
  '件件',
  '条条',
  '字字',
  '句句',
  '点点',
  '滴滴',
  '明明',
  '仅仅',
  '偏偏',
  '恰恰',
  '往往',
]);

interface FillerDictEntry {
  word: string;
  category: string;
  requireBoundary?: boolean;
  contextCrutch?: boolean;
}

const FILLER_DICT: FillerDictEntry[] = [
  // 长词优先（最长优先掩码）
  { word: '怎么说呢', category: '起手口癖' },
  { word: '怎么讲呢', category: '起手口癖' },
  { word: '就是说', category: '起手口癖' },
  { word: '其实吧', category: '起手口癖' },
  { word: '那其实', category: '起手口癖' },
  { word: '然后呢', category: '起手口癖' },
  { word: '所以说', category: '起手口癖' },
  { word: '对不对', category: '模糊确认' },
  { word: '是不是', category: '模糊确认' },
  { word: '知道吧', category: '模糊确认' },
  { word: '对吧', category: '模糊确认' },
  { word: '是吧', category: '模糊确认' },
  { word: '懂吧', category: '模糊确认' },
  // 英文填充词
  { word: 'you know', category: '英文口语词', requireBoundary: true },
  { word: 'basically', category: '英文口语词', requireBoundary: true },
  { word: 'um', category: '语气停顿', requireBoundary: true },
  { word: 'uh', category: '语气停顿', requireBoundary: true },
  { word: 'er', category: '语气停顿', requireBoundary: true },
  // 上下文起手冗余
  { word: '那个', category: '起手口癖', contextCrutch: true },
  { word: '然后', category: '起手口癖', contextCrutch: true },
  { word: '就是', category: '起手口癖', contextCrutch: true },
  { word: '其实', category: '起手口癖', contextCrutch: true },
  { word: '这个', category: '起手口癖', contextCrutch: true },
  // 纯语气停顿词
  { word: '嗯', category: '语气停顿' },
  { word: '呃', category: '语气停顿' },
  { word: '额', category: '语气停顿' },
  { word: '唔', category: '语气停顿' },
  { word: '诶', category: '语气停顿' },
  { word: '嘶', category: '语气停顿' },
  { word: '啊', category: '语气停顿' },
];

export function sanitizeTrackFilePart(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  if (!cleaned) return fallback;
  return cleaned.slice(0, 24);
}

/**
 * 生成与 sidecar / 原生采集一致的独立分轨音频文件名（如 `01_主持人_Mic1.m4a`）。
 */
export function buildTrackAudioFileName(
  orderIndex: number,
  speakerName: string,
  channelLabel: string,
  channelIndex: number,
  format: LiveAudioFormat = 'wav'
): string {
  const ext = format === 'm4a' || format === 'mp3' ? format : 'wav';
  const prefix = String(Math.max(1, orderIndex + 1)).padStart(2, '0');
  const spkPart = sanitizeTrackFilePart(speakerName, `发言人${channelIndex + 1}`);
  const chPart = sanitizeTrackFilePart(channelLabel, `Ch${channelIndex + 1}`);
  if (spkPart === chPart) {
    return `${prefix}_${spkPart}.${ext}`;
  }
  return `${prefix}_${spkPart}_${chPart}.${ext}`;
}

/**
 * 生成与 sidecar 一致的独立分轨 WAV 文件名（向后兼容别名）。
 */
export function buildTrackWavFileName(
  orderIndex: number,
  speakerName: string,
  channelLabel: string,
  channelIndex: number
): string {
  return buildTrackAudioFileName(orderIndex, speakerName, channelLabel, channelIndex, 'wav');
}

/**
 * 将语句中的字符区间 [charStart, charEnd) 映射到精确毫秒区间 [startMs, endMs]。
 * 优先使用 ASR 词级时间戳 `utt.words`，缺失时按字符比例线性插值。
 */
export function estimateCharSpanTimeMs(
  utt: Pick<LiveUtterance, 'text' | 'startMs' | 'endMs' | 'words'>,
  charStart: number,
  charEnd: number
): { startMs: number; endMs: number } {
  const textLen = Math.max(1, utt.text.length);
  const sIdx = Math.max(0, Math.min(textLen, charStart));
  const eIdx = Math.max(sIdx, Math.min(textLen, charEnd));
  const uStart = Math.max(0, utt.startMs);
  const uEnd = Math.max(uStart + 60, utt.endMs);
  const uDur = uEnd - uStart;

  if (utt.words && utt.words.length > 0) {
    const wordRanges: Array<{ c0: number; c1: number; sMs: number; eMs: number }> = [];
    let cursor = 0;
    for (const w of utt.words) {
      const wText = w.text;
      if (!wText) continue;
      const found = utt.text.indexOf(wText, cursor);
      const c0 = found >= 0 ? found : cursor;
      const c1 = Math.min(textLen, c0 + wText.length);
      wordRanges.push({
        c0,
        c1,
        sMs: Math.max(uStart, w.startMs),
        eMs: Math.max(w.startMs + 40, w.endMs),
      });
      cursor = c1;
    }

    if (wordRanges.length > 0 && cursor >= Math.floor(textLen * 0.5)) {
      const overlapping = wordRanges.filter((r) => r.c1 > sIdx && r.c0 < eIdx);
      if (overlapping.length > 0) {
        const startMs = overlapping[0].sMs;
        const endMs = Math.max(startMs + 60, overlapping[overlapping.length - 1].eMs);
        return { startMs, endMs: Math.min(uEnd, endMs) };
      }
    }
  }

  const startMs = Math.round(uStart + (sIdx / textLen) * uDur);
  const rawEnd = Math.round(uStart + (eIdx / textLen) * uDur);
  const endMs = Math.min(uEnd, Math.max(startMs + 60, rawEnd));
  return { startMs, endMs };
}

function isSentenceFinalModalAAt(text: string, idx: number, len: number): boolean {
  const slice = text.slice(idx, idx + len);
  if (!MODAL_A_RE.test(slice)) return false;

  // 前面必须是实词（非空白、非标点、非纯卡壳词）
  if (idx === 0) return false;
  const prevChar = text[idx - 1];
  if (!prevChar || /[\s，。？！、；：,.?!;:…~～—]/.test(prevChar)) return false;
  if (HESITATION_ONLY_RE.test(prevChar)) return false;

  // 后面必须是句末或标点停顿
  const after = text[idx + len];
  if (!after) return true;
  return /[，。？！、；：,.?!;:…~～—\s]/.test(after);
}

function shouldAcceptContextCrutch(text: string, idx: number, word: string): boolean {
  // 需位于句首或标点/空白之后
  const prevChar = idx > 0 ? text[idx - 1] : '';
  if (idx > 0 && !/[\s，。？！、；：,.?!;:…~～—]/.test(prevChar)) {
    return false;
  }
  const after = text.slice(idx + word.length);
  if (!after) return false;

  // 「那个」后紧跟实指名词时不标为口语词
  if (word === '那个' && NEIG_NOUN_RE.test(after.replace(/^[\s，,]+/, ''))) {
    return false;
  }

  // 后接逗号/顿号/空白停顿，或连用我/你/他/这/那等起手填充
  if (/^[\s，,、…—]+/.test(after)) return true;
  if (word === '那个' || word === '就是') {
    return /^(?:我|你|他|她|它|这|那|如果|因为|所以|但是|不过|我们|大家|怎么|什么)/.test(after);
  }
  return false;
}

function isAsciiWordBoundary(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[A-Za-z0-9_]/.test(ch);
}

export interface DetectedFillerItem {
  span: LiveEditTextSpan;
  word: string;
  category: string;
  kind: 'filler' | 'stutter';
}

/**
 * 零延迟检测单句中的口语词与连读口吃，遵循句尾「啊」与短背书保护规则。
 */
export function detectFillersInUtterance(
  utt: LiveUtterance,
  customHabitWords: string[] = []
): DetectedFillerItem[] {
  const text = utt.text || '';
  const trimmed = text.trim();
  if (!trimmed) return [];

  // 1. 保护极短独立背书回应（嗯 / 对 / 好的 / 是的）
  if (trimmed.length <= 4 && SHORT_BACKCHANNEL_RE.test(trimmed)) {
    return [];
  }

  const results: DetectedFillerItem[] = [];
  const occupied = new Array<boolean>(text.length).fill(false);

  const markOccupied = (s: number, e: number) => {
    for (let i = s; i < e; i += 1) occupied[i] = true;
  };
  const isFree = (s: number, e: number) => {
    for (let i = s; i < e; i += 1) {
      if (occupied[i]) return false;
    }
    return true;
  };

  // 构建合并词表：自定义口癖词放最前并按长度降序
  const customEntries: FillerDictEntry[] = Array.from(
    new Set(customHabitWords.map((w) => w.trim()).filter((w) => w.length >= 1))
  )
    .sort((a, b) => b.length - a.length)
    .map((word) => ({
      word,
      category: '自定义口癖',
      requireBoundary: /^[A-Za-z0-9_\s]+$/.test(word),
    }));

  const allEntries = [...customEntries, ...FILLER_DICT];
  const lowerText = text.toLowerCase();

  for (const entry of allEntries) {
    const target = entry.requireBoundary ? entry.word.toLowerCase() : entry.word;
    const hay = entry.requireBoundary ? lowerText : text;
    let searchFrom = 0;

    while (searchFrom < hay.length) {
      const idx = hay.indexOf(target, searchFrom);
      if (idx === -1) break;
      const end = idx + entry.word.length;
      searchFrom = end;

      if (!isFree(idx, end)) continue;

      if (entry.requireBoundary) {
        if (!isAsciiWordBoundary(text[idx - 1]) || !isAsciiWordBoundary(text[end])) {
          continue;
        }
      }

      if (entry.word === '啊' && isSentenceFinalModalAAt(text, idx, entry.word.length)) {
        continue;
      }

      if (entry.contextCrutch && !shouldAcceptContextCrutch(text, idx, entry.word)) {
        continue;
      }

      // 纯语气停顿词（单个汉字）若被夹在中文实词中间且前后无标点，检查是否为正常汉字（如「嗯/呃」几乎不会，但「嘶」可能出现在「撕/嘶吼」）
      if (
        !entry.requireBoundary &&
        entry.word.length === 1 &&
        entry.category === '语气停顿' &&
        entry.word === '嘶'
      ) {
        const prevC = text[idx - 1];
        const nextC = text[end];
        if (prevC && nextC && /[\u4e00-\u9fa5]/.test(prevC) && /[\u4e00-\u9fa5]/.test(nextC)) {
          continue;
        }
      }

      // 包含紧随的逗号/顿号停顿标点长度仅用于计算时间，显示保持词本身
      const { startMs, endMs } = estimateCharSpanTimeMs(utt, idx, end);
      markOccupied(idx, end);
      results.push({
        kind: 'filler',
        word: text.slice(idx, end),
        category: entry.category,
        span: {
          utteranceId: utt.id,
          charStart: idx,
          charEnd: end,
          text: text.slice(idx, end),
          startMs,
          endMs,
          role: 'filler',
        },
      });
    }
  }

  // 2. 连读口吃检测（如「我我」「这个这个」「我觉得我觉得」）
  for (let i = 0; i < text.length; i += 1) {
    if (occupied[i]) continue;
    const ch = text[i];
    if (!/[\u4e00-\u9fa5]/.test(ch)) continue;

    // 2a. 双字/三字词组紧邻重复（优先匹配较长）
    let matchedMulti = false;
    for (const plen of [3, 2]) {
      if (i + plen * 2 <= text.length) {
        const p1 = text.slice(i, i + plen);
        const p2 = text.slice(i + plen, i + plen * 2);
        if (
          p1 === p2 &&
          /^[\u4e00-\u9fa5]+$/.test(p1) &&
          isFree(i, i + plen)
        ) {
          const { startMs, endMs } = estimateCharSpanTimeMs(utt, i, i + plen);
          markOccupied(i, i + plen);
          results.push({
            kind: 'stutter',
            word: p1,
            category: '连读口吃',
            span: {
              utteranceId: utt.id,
              charStart: i,
              charEnd: i + plen,
              text: p1,
              startMs,
              endMs,
              role: 'stutter',
            },
          });
          i += plen - 1;
          matchedMulti = true;
          break;
        }
      }
    }
    if (matchedMulti) continue;

    // 2b. 单字重复（排除正常叠词如「慢慢」「哈哈哈哈」，保留最后一个字）
    if (i + 1 < text.length && text[i + 1] === ch) {
      let runEnd = i + 2;
      while (runEnd < text.length && text[runEnd] === ch) {
        runEnd += 1;
      }
      const pair = text.slice(i, i + 2);
      const cutEnd = runEnd - 1;
      if (
        !NORMAL_REDUPLICATIONS.has(pair) &&
        !HESITATION_ONLY_RE.test(ch) &&
        isFree(i, cutEnd)
      ) {
        const cutText = text.slice(i, cutEnd);
        const { startMs, endMs } = estimateCharSpanTimeMs(utt, i, cutEnd);
        markOccupied(i, cutEnd);
        results.push({
          kind: 'stutter',
          word: cutText,
          category: '连读口吃',
          span: {
            utteranceId: utt.id,
            charStart: i,
            charEnd: cutEnd,
            text: cutText,
            startMs,
            endMs,
            role: 'stutter',
          },
        });
      }
      i = runEnd - 1;
    }
  }

  return results.sort((a, b) => a.span.charStart - b.span.charStart);
}

const RETAKE_NEG_PREFIX_RE =
  /(?:不用|不要|别|没必要|无需|不想|不打算|没有|不会|不能|不敢|让他|叫他|你|您|请|能不能|可以)\s*$/;
const RETAKE_NARRATIVE_SUFFIX_RE =
  /^(?:了(?:一[遍次下])?(?:之后|以后|才|吗|呢)?|的时候|过|给|吗|呢|吧|[？?])/;
const RETAKE_OPTIONAL_LEAD_RE =
  /(?:不好意思|抱歉|哎呀|不对|等等|等一下|停一下|算了|呃|嗯|啊)[，,、\s]*$/;
const RETAKE_OPTIONAL_TAIL_RE = /^(?:[，,、\s]*(?:一遍|一次|一下))?[，,。！、\s]*/;

export interface RetakeCueMatch {
  triggerStart: number;
  triggerEnd: number;
  triggerWord: string;
  fullCueStart: number;
  fullCueEnd: number;
}

/**
 * 在一句话中识别「重说 / 重来」自纠口令词，并过滤非口令语境（如「不用重说」「你能再说一遍吗」）。
 */
export function findRetakeCueInText(
  text: string,
  keywords: string[] = DEFAULT_RETAKE_KEYWORDS
): RetakeCueMatch | null {
  const cleanText = text || '';
  if (!cleanText.trim()) return null;

  const sortedKeywords = Array.from(
    new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2))
  ).sort((a, b) => b.length - a.length);

  for (const kw of sortedKeywords) {
    let searchFrom = 0;
    while (searchFrom < cleanText.length) {
      const idx = cleanText.indexOf(kw, searchFrom);
      if (idx === -1) break;
      const end = idx + kw.length;
      searchFrom = end;

      const before = cleanText.slice(0, idx);
      const after = cleanText.slice(end);

      // 1. 否定/第三人称/请求前缀守卫
      if (RETAKE_NEG_PREFIX_RE.test(before)) continue;

      // 2. 叙事/疑问后缀守卫
      if (RETAKE_NARRATIVE_SUFFIX_RE.test(after.trimStart())) continue;
      if (/[？?]\s*$/.test(cleanText) && after.trim().length <= 4) continue;

      // 3. 「再来一遍 / 再说一遍」需位于分句边界或短口令句中
      if (kw === '再来一遍' || kw === '再说一遍') {
        const cleanLen = cleanText.replace(PUNCT_STRIP_RE, '').length;
        const atClauseBoundary = idx === 0 || /[，,。！!；;\s]$/.test(before);
        if (!atClauseBoundary && cleanLen > 10) continue;
      }

      // 4. 扩展前面紧邻的自纠前缀（如「不对，重说」）与后面的尾缀标点
      let fullCueStart = idx;
      const leadMatch = before.match(RETAKE_OPTIONAL_LEAD_RE);
      if (leadMatch && leadMatch.index !== undefined) {
        fullCueStart = leadMatch.index;
      }

      let fullCueEnd = end;
      const tailMatch = after.match(RETAKE_OPTIONAL_TAIL_RE);
      if (tailMatch && tailMatch[0]) {
        fullCueEnd = end + tailMatch[0].length;
      }

      return {
        triggerStart: idx,
        triggerEnd: end,
        triggerWord: kw,
        fullCueStart,
        fullCueEnd,
      };
    }
  }

  return null;
}

function commonPrefixChars(a: string, b: string): number {
  const ca = a.replace(PUNCT_STRIP_RE, '');
  const cb = b.replace(PUNCT_STRIP_RE, '');
  const lim = Math.min(ca.length, cb.length);
  let n = 0;
  for (let i = 0; i < lim; i += 1) {
    if (ca[i] === cb[i]) n += 1;
    else break;
  }
  return n;
}

function bigramOverlapRatio(a: string, b: string): number {
  const ca = a.replace(PUNCT_STRIP_RE, '');
  const cb = b.replace(PUNCT_STRIP_RE, '');
  if (ca.length < 2 || cb.length < 2) return 0;
  const setA = new Set<string>();
  for (let i = 0; i < ca.length - 1; i += 1) setA.add(ca.slice(i, i + 2));
  let hit = 0;
  let totalB = 0;
  for (let i = 0; i < cb.length - 1; i += 1) {
    totalB += 1;
    if (setA.has(cb.slice(i, i + 2))) hit += 1;
  }
  return totalB > 0 ? hit / Math.max(1, Math.min(setA.size, totalB)) : 0;
}

function sameTrackOrSpeaker(a: LiveUtterance, b: LiveUtterance): boolean {
  if (a.speakerId !== b.speakerId) return false;
  if (
    typeof a.trackChannelIndex === 'number' &&
    typeof b.trackChannelIndex === 'number' &&
    a.trackChannelIndex !== b.trackChannelIndex
  ) {
    return false;
  }
  return true;
}

function buildCutPreviewText(spans: LiveEditTextSpan[]): string {
  const misspoken = spans
    .filter((s) => s.role === 'misspoken')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(' ');
  const trig = spans
    .filter((s) => s.role === 'trigger')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(' ');
  const joined = [misspoken, trig].filter(Boolean).join(' · ');
  return joined.length > 64 ? `${joined.slice(0, 62)}…` : joined;
}

function buildInlineRetakeCutStart(beforeText: string, afterText: string): number {
  if (!beforeText.trim()) return 0;
  // 按句末标点拆分子句
  const sentenceStarts: Array<{ start: number; text: string }> = [];
  let cursor = 0;
  const parts = beforeText.split(/([。？！!?]+)/);
  for (let i = 0; i < parts.length; i += 2) {
    const body = parts[i] ?? '';
    const punct = parts[i + 1] ?? '';
    const full = body + punct;
    if (body.trim()) {
      sentenceStarts.push({ start: cursor, text: body.trim() });
    }
    cursor += full.length;
  }

  if (sentenceStarts.length <= 1) {
    return 0;
  }

  // 若重说后的新内容与较早某句开头高度重合，从该句起点开始剪
  if (afterText.trim()) {
    for (let i = 0; i < sentenceStarts.length; i += 1) {
      const s = sentenceStarts[i];
      if (
        commonPrefixChars(s.text, afterText) >= 2 ||
        bigramOverlapRatio(s.text, afterText) >= 0.35
      ) {
        return s.start;
      }
    }
  }

  if (beforeText.replace(PUNCT_STRIP_RE, '').length <= 36) {
    return 0;
  }
  return sentenceStarts[sentenceStarts.length - 1].start;
}

function getProtectedUtteranceIdSet(snap: Pick<LiveSessionSnapshot, 'goldenQuotes' | 'editSuggestions'>): {
  protectedQuoteUttIds: Set<string>;
  existingRetakeUttIds: Set<string>;
} {
  const protectedQuoteUttIds = new Set<string>();
  for (const gq of snap.goldenQuotes ?? []) {
    for (const uid of gq.utteranceIds) protectedQuoteUttIds.add(uid);
  }
  const existingRetakeUttIds = new Set<string>();
  for (const s of snap.editSuggestions ?? []) {
    if (s.kind === 'retake' && s.status !== 'dismissed') {
      for (const uid of s.affectedUtteranceIds) existingRetakeUttIds.add(uid);
    }
  }
  return { protectedQuoteUttIds, existingRetakeUttIds };
}

/**
 * 检测新语句是否触发「重说」自动剪辑（支持句中内联重说 + 独立口令句跨句回溯）。
 */
export function detectRetakeInUtterance(
  snap: Pick<LiveSessionSnapshot, 'utterances' | 'speakers' | 'goldenQuotes' | 'editSuggestions' | 'editConfig'>,
  utt: LiveUtterance
): LiveEditSuggestion | null {
  const cfg = snap.editConfig ?? DEFAULT_LIVE_EDIT_CONFIG;
  if (!cfg.enableRetakeAutoCut) return null;

  const cue = findRetakeCueInText(utt.text, cfg.retakeKeywords);
  if (!cue) return null;

  const spkName = snap.speakers.find((s) => s.id === utt.speakerId)?.name ?? '发言人';
  const beforeText = utt.text.slice(0, cue.fullCueStart);
  const afterText = utt.text.slice(cue.fullCueEnd).trim();
  const hasBefore = beforeText.replace(PUNCT_STRIP_RE, '').length > 0;
  const hasAfter = afterText.replace(PUNCT_STRIP_RE, '').length > 0;

  // Case A: 句中内联重说（前文 + 重说 + 后文）
  if (hasBefore && hasAfter) {
    const cutStart = buildInlineRetakeCutStart(beforeText, afterText);
    const misspokenTime = estimateCharSpanTimeMs(utt, cutStart, cue.fullCueStart);
    const cueTime = estimateCharSpanTimeMs(utt, cue.fullCueStart, cue.fullCueEnd);

    const spans: LiveEditTextSpan[] = [];
    if (cue.fullCueStart > cutStart) {
      spans.push({
        utteranceId: utt.id,
        charStart: cutStart,
        charEnd: cue.fullCueStart,
        text: utt.text.slice(cutStart, cue.fullCueStart),
        startMs: misspokenTime.startMs,
        endMs: misspokenTime.endMs,
        role: 'misspoken',
      });
    }
    spans.push({
      utteranceId: utt.id,
      charStart: cue.fullCueStart,
      charEnd: cue.fullCueEnd,
      text: utt.text.slice(cue.fullCueStart, cue.fullCueEnd),
      startMs: cueTime.startMs,
      endMs: cueTime.endMs,
      role: 'trigger',
    });

    const startMs = spans[0].startMs;
    const endMs = spans[spans.length - 1].endMs;
    return {
      id: `retake_${utt.id}_${cue.triggerStart}`,
      kind: 'retake',
      status: 'suggested',
      speakerId: utt.speakerId,
      speakerName: spkName,
      trackChannelIndex: utt.trackChannelIndex,
      utteranceId: utt.id,
      affectedUtteranceIds: [utt.id],
      spans,
      startMs,
      endMs,
      savedMs: Math.max(200, endMs - startMs),
      title: `检测到「${cue.triggerWord}」，建议剪除句内口误`,
      reason: `保留「${cue.triggerWord}」之后的重说内容`,
      triggerWord: cue.triggerWord,
      cutPreview: buildCutPreviewText(spans),
      replacementUtteranceId: utt.id,
      replacementPreview: afterText,
      createdAt: Date.now(),
    };
  }

  // Case B: 句首重说或独立口令句 -> 同发言人回溯前序说错内容
  const { protectedQuoteUttIds, existingRetakeUttIds } = getProtectedUtteranceIdSet(snap);
  const uttIdx = snap.utterances.findIndex((u) => u.id === utt.id);
  const priorLimit = uttIdx >= 0 ? uttIdx : snap.utterances.length;

  const sameSpeakerHistory: LiveUtterance[] = [];
  for (let i = priorLimit - 1; i >= 0; i -= 1) {
    const prev = snap.utterances[i];
    if (!sameTrackOrSpeaker(prev, utt)) continue;
    if (utt.startMs - prev.endMs > 30_000) break;
    if (protectedQuoteUttIds.has(prev.id) || existingRetakeUttIds.has(prev.id)) break;
    sameSpeakerHistory.unshift(prev);
    if (sameSpeakerHistory.length >= 3) break;
  }

  const pickedPrev: LiveUtterance[] = [];
  if (sameSpeakerHistory.length > 0) {
    if (hasAfter) {
      // 如果本句后面已经紧跟新说内容，反向查找最匹配的起点（最多 3 句）
      let matchStartIdx = sameSpeakerHistory.length - 1;
      for (let i = 0; i < sameSpeakerHistory.length; i += 1) {
        const cand = sameSpeakerHistory[i];
        if (
          commonPrefixChars(cand.text, afterText) >= 3 ||
          bigramOverlapRatio(cand.text, afterText) >= 0.35
        ) {
          matchStartIdx = i;
          break;
        }
      }
      pickedPrev.push(...sameSpeakerHistory.slice(matchStartIdx));
    } else {
      // 独立口令句：默认回溯前 1 句；若前 1 句极短或未完结且再前一句间隔 <= 2500ms，则合并回溯前 2 句
      const prev1 = sameSpeakerHistory[sameSpeakerHistory.length - 1];
      pickedPrev.push(prev1);
      if (sameSpeakerHistory.length >= 2) {
        const prev2 = sameSpeakerHistory[sameSpeakerHistory.length - 2];
        const prev1Clean = prev1.text.replace(PUNCT_STRIP_RE, '');
        const prev1Unfinished = !/[。？！!?]$/.test(prev1.text.trim());
        const gapBetween = prev1.startMs - prev2.endMs;
        if ((prev1Clean.length <= 6 || prev1Unfinished) && gapBetween <= 2500) {
          pickedPrev.unshift(prev2);
        }
      }
    }
  }

  const spans: LiveEditTextSpan[] = [];
  for (const pu of pickedPrev) {
    spans.push({
      utteranceId: pu.id,
      charStart: 0,
      charEnd: pu.text.length,
      text: pu.text,
      startMs: pu.startMs,
      endMs: pu.endMs,
      role: 'misspoken',
    });
  }

  const cueSpanEnd = hasAfter ? cue.fullCueEnd : utt.text.length;
  const cueTime = estimateCharSpanTimeMs(utt, 0, cueSpanEnd);
  spans.push({
    utteranceId: utt.id,
    charStart: 0,
    charEnd: cueSpanEnd,
    text: utt.text.slice(0, cueSpanEnd),
    startMs: cueTime.startMs,
    endMs: cueTime.endMs,
    role: 'trigger',
  });

  const affectedUtteranceIds = [...pickedPrev.map((u) => u.id), utt.id];
  const startMs = spans[0].startMs;
  const endMs = spans[spans.length - 1].endMs;

  return {
    id: `retake_${utt.id}_${cue.triggerStart}`,
    kind: 'retake',
    status: 'suggested',
    speakerId: utt.speakerId,
    speakerName: spkName,
    trackChannelIndex: utt.trackChannelIndex,
    utteranceId: utt.id,
    affectedUtteranceIds,
    spans,
    startMs,
    endMs,
    savedMs: Math.max(200, endMs - startMs),
    title:
      pickedPrev.length > 0
        ? `检测到「${cue.triggerWord}」，建议剪除前 ${pickedPrev.length} 句`
        : `检测到「${cue.triggerWord}」口令句`,
    reason:
      pickedPrev.length > 0
        ? `已隔离「${spkName}」音轨，建议剪除口令前说错内容`
        : '已标记重说口令句',
    triggerWord: cue.triggerWord,
    cutPreview: buildCutPreviewText(spans),
    replacementUtteranceId: hasAfter ? utt.id : undefined,
    replacementPreview: hasAfter ? afterText : undefined,
    createdAt: Date.now(),
  };
}

/**
 * Phase 2 回溯精修：当说话人在独立「重说」口令后说出正确内容时，
 * 绑定 replacementUtteranceId，并检查是否需要向更前 1~2 句扩展剪辑起点。
 */
export function refinePendingRetakesWithNewUtterance(
  snap: Pick<LiveSessionSnapshot, 'utterances' | 'goldenQuotes' | 'editSuggestions'>,
  newUtt: LiveUtterance
): LiveEditSuggestion[] {
  const suggestions = snap.editSuggestions ?? [];
  if (suggestions.length === 0) return suggestions;

  const { protectedQuoteUttIds, existingRetakeUttIds } = getProtectedUtteranceIdSet(snap);
  let changed = false;

  const updated = suggestions.map((sug) => {
    if (
      sug.kind !== 'retake' ||
      sug.status === 'dismissed' ||
      sug.replacementUtteranceId ||
      sug.speakerId !== newUtt.speakerId
    ) {
      return sug;
    }
    if (
      typeof sug.trackChannelIndex === 'number' &&
      typeof newUtt.trackChannelIndex === 'number' &&
      sug.trackChannelIndex !== newUtt.trackChannelIndex
    ) {
      return sug;
    }
    if (newUtt.startMs < sug.endMs || newUtt.startMs - sug.endMs > 18_000) {
      return sug;
    }

    // 在当前最早被剪语句之前继续最多查看 2 句，看新说句是否从更早的位置起头
    const firstAffectedId = sug.affectedUtteranceIds[0] ?? sug.utteranceId;
    const firstIdx = snap.utterances.findIndex((u) => u.id === firstAffectedId);
    const extraPrevs: LiveUtterance[] = [];

    if (firstIdx > 0) {
      const anchorStartMs = snap.utterances[firstIdx].startMs;
      const candidates: LiveUtterance[] = [];
      for (let i = firstIdx - 1; i >= 0; i -= 1) {
        const u = snap.utterances[i];
        if (!sameTrackOrSpeaker(u, newUtt)) continue;
        if (anchorStartMs - u.endMs > 30_000) break;
        if (protectedQuoteUttIds.has(u.id) || existingRetakeUttIds.has(u.id)) break;
        candidates.unshift(u);
        if (candidates.length >= 2) break;
      }

      const hitIdx = candidates.findIndex(
        (c) =>
          commonPrefixChars(c.text, newUtt.text) >= 3 ||
          bigramOverlapRatio(c.text, newUtt.text) >= 0.35
      );
      if (hitIdx >= 0) {
        extraPrevs.push(...candidates.slice(hitIdx));
      }
    }

    changed = true;
    const extraSpans: LiveEditTextSpan[] = extraPrevs.map((pu) => ({
      utteranceId: pu.id,
      charStart: 0,
      charEnd: pu.text.length,
      text: pu.text,
      startMs: pu.startMs,
      endMs: pu.endMs,
      role: 'misspoken',
    }));
    const nextSpans = [...extraSpans, ...sug.spans];
    const nextAffected = [...extraPrevs.map((u) => u.id), ...sug.affectedUtteranceIds];
    const nextStartMs = nextSpans[0]?.startMs ?? sug.startMs;
    const nextEndMs = nextSpans[nextSpans.length - 1]?.endMs ?? sug.endMs;
    const misspokenCount = nextSpans.filter((s) => s.role === 'misspoken').length;

    return {
      ...sug,
      affectedUtteranceIds: nextAffected,
      spans: nextSpans,
      startMs: nextStartMs,
      endMs: nextEndMs,
      savedMs: Math.max(200, nextEndMs - nextStartMs),
      title:
        misspokenCount > 0
          ? `检测到「${sug.triggerWord ?? '重说'}」，建议剪除前 ${misspokenCount} 句`
          : sug.title,
      cutPreview: buildCutPreviewText(nextSpans),
      replacementUtteranceId: newUtt.id,
      replacementPreview: newUtt.text,
    };
  });

  return changed ? updated : suggestions;
}

function buildFillerSuggestionsForUtterance(
  snap: Pick<LiveSessionSnapshot, 'speakers' | 'editConfig'>,
  utt: LiveUtterance,
  retakeCoveredSpans: LiveEditTextSpan[]
): LiveEditSuggestion[] {
  const cfg = snap.editConfig ?? DEFAULT_LIVE_EDIT_CONFIG;
  if (!cfg.enableFillerSuggestions) return [];

  const spkName = snap.speakers.find((s) => s.id === utt.speakerId)?.name ?? '发言人';
  const items = detectFillersInUtterance(utt, cfg.customHabitWords);
  const out: LiveEditSuggestion[] = [];

  for (const item of items) {
    // 已被重说剪辑覆盖的区间不再重复生成口语词建议
    const overlapsRetake = retakeCoveredSpans.some(
      (rs) =>
        rs.utteranceId === utt.id &&
        rs.charStart < item.span.charEnd &&
        rs.charEnd > item.span.charStart
    );
    if (overlapsRetake) continue;

    out.push({
      id: `${item.kind}_${utt.id}_${item.span.charStart}`,
      kind: item.kind,
      status: 'suggested',
      speakerId: utt.speakerId,
      speakerName: spkName,
      trackChannelIndex: utt.trackChannelIndex,
      utteranceId: utt.id,
      affectedUtteranceIds: [utt.id],
      spans: [item.span],
      startMs: item.span.startMs,
      endMs: item.span.endMs,
      savedMs: Math.max(80, item.span.endMs - item.span.startMs),
      title: `${item.category}「${item.word}」`,
      reason:
        item.kind === 'stutter'
          ? '检测到连读重复字词，建议剪除前序重复'
          : `检测到${item.category}，建议后期剪除`,
      fillerWord: item.word,
      fillerCategory: item.category,
      cutPreview: item.word,
      createdAt: Date.now(),
    });
  }

  return out;
}

/**
 * 增量分析刚定稿的 `LiveUtterance`：先精修前序待绑定的重说，再检测本句重说与口语词。
 */
export function analyzeNewUtteranceForEdits(
  snap: LiveSessionSnapshot,
  utt: LiveUtterance
): LiveEditSuggestion[] {
  if (!isLiveEditAssistSupported(snap.scenario)) {
    return snap.editSuggestions ?? [];
  }
  let base = refinePendingRetakesWithNewUtterance(snap, utt);
  const snapForCheck: LiveSessionSnapshot = { ...snap, editSuggestions: base };
  const retake = detectRetakeInUtterance(snapForCheck, utt);

  const existingIds = new Set(base.map((s) => s.id));
  const retakeSpans: LiveEditTextSpan[] = [];
  if (retake && !existingIds.has(retake.id)) {
    base = [...base, retake];
    retakeSpans.push(...retake.spans);
  } else {
    for (const s of base) {
      if (s.kind === 'retake' && s.status !== 'dismissed') {
        for (const sp of s.spans) {
          if (sp.utteranceId === utt.id) retakeSpans.push(sp);
        }
      }
    }
  }

  const fillers = buildFillerSuggestionsForUtterance(snap, utt, retakeSpans);
  for (const f of fillers) {
    if (!existingIds.has(f.id)) {
      base = [...base, f];
    }
  }
  return base;
}

/**
 * 当某句经历云端流式纠错 (`utterance_correction: done`) 后，重新扫描该句相关的建议。
 */
export function reanalyzeUtteranceAfterCorrection(
  snap: LiveSessionSnapshot,
  utteranceId: string
): LiveEditSuggestion[] {
  if (!isLiveEditAssistSupported(snap.scenario)) {
    return snap.editSuggestions ?? [];
  }
  const target = snap.utterances.find((u) => u.id === utteranceId);
  if (!target) return snap.editSuggestions ?? [];

  // 保留手动剪辑与用户显式操作过的建议以外，清理本句旧自动口语词与本句触发的未手动修改重说
  const preserved = (snap.editSuggestions ?? []).filter((s) => {
    if (s.kind === 'manual_cut') return true;
    if (s.utteranceId !== utteranceId) return true;
    return s.status === 'accepted' || s.status === 'dismissed';
  });

  const tempSnap: LiveSessionSnapshot = {
    ...snap,
    editSuggestions: preserved,
  };
  return analyzeNewUtteranceForEdits(tempSnap, target);
}

/**
 * 全量重扫当前会话中的所有句子（例如用户修改了自定义口癖词或重说关键词）。
 */
export function rescanAllLiveEditSuggestions(snap: LiveSessionSnapshot): LiveEditSuggestion[] {
  if (!isLiveEditAssistSupported(snap.scenario)) {
    return [];
  }
  const manualOrLocked = (snap.editSuggestions ?? []).filter(
    (s) => s.kind === 'manual_cut' || s.status === 'accepted' || s.status === 'dismissed'
  );
  let workingSnap: LiveSessionSnapshot = {
    ...snap,
    editSuggestions: [...manualOrLocked],
  };

  for (const utt of snap.utterances) {
    const nextList = analyzeNewUtteranceForEdits(workingSnap, utt);
    workingSnap = { ...workingSnap, editSuggestions: nextList };
  }
  return workingSnap.editSuggestions ?? [];
}

/**
 * 手动扩展或收缩某条「重说」剪辑的范围（+1 多剪前 1 句 / -1 少剪 1 句）。
 */
export function expandRetakeSuggestionScope(
  snap: LiveSessionSnapshot,
  suggestionId: string,
  delta: 1 | -1
): LiveEditSuggestion[] {
  const list = snap.editSuggestions ?? [];
  const target = list.find((s) => s.id === suggestionId);
  if (!target || target.kind !== 'retake') return list;

  const misspokenSpans = target.spans.filter((sp) => sp.role === 'misspoken');
  const otherSpans = target.spans.filter((sp) => sp.role !== 'misspoken');

  if (delta === -1) {
    if (misspokenSpans.length === 0) return list;
    const removedSpan = misspokenSpans[0];
    const nextMisspoken = misspokenSpans.slice(1);
    const nextSpans = [...nextMisspoken, ...otherSpans];
    const nextAffected = Array.from(new Set(nextSpans.map((sp) => sp.utteranceId)));
    const nextStartMs = nextSpans[0]?.startMs ?? target.startMs;
    const nextEndMs = nextSpans[nextSpans.length - 1]?.endMs ?? target.endMs;

    return list.map((s) =>
      s.id === suggestionId
        ? {
            ...s,
            affectedUtteranceIds: nextAffected,
            spans: nextSpans,
            startMs: nextStartMs,
            endMs: nextEndMs,
            savedMs: Math.max(200, nextEndMs - nextStartMs),
            cutPreview: buildCutPreviewText(nextSpans),
            reason: `已缩减剪辑范围（移除「${removedSpan.text.slice(0, 14)}…」）`,
          }
        : s
    );
  }

  // delta === +1: 向前找同发言人上一句
  const firstId = target.affectedUtteranceIds[0] ?? target.utteranceId;
  const firstIdx = snap.utterances.findIndex((u) => u.id === firstId);
  if (firstIdx <= 0) return list;

  const anchorUtt = snap.utterances.find((u) => u.id === target.utteranceId) ?? snap.utterances[firstIdx];
  const { protectedQuoteUttIds } = getProtectedUtteranceIdSet(snap);

  let prevUtt: LiveUtterance | null = null;
  for (let i = firstIdx - 1; i >= 0; i -= 1) {
    const cand = snap.utterances[i];
    if (!sameTrackOrSpeaker(cand, anchorUtt)) continue;
    if (protectedQuoteUttIds.has(cand.id)) break;
    if (target.affectedUtteranceIds.includes(cand.id)) continue;
    prevUtt = cand;
    break;
  }

  if (!prevUtt) return list;

  const addedSpan: LiveEditTextSpan = {
    utteranceId: prevUtt.id,
    charStart: 0,
    charEnd: prevUtt.text.length,
    text: prevUtt.text,
    startMs: prevUtt.startMs,
    endMs: prevUtt.endMs,
    role: 'misspoken',
  };
  const nextSpans = [addedSpan, ...target.spans];
  const nextAffected = [prevUtt.id, ...target.affectedUtteranceIds];
  const nextStartMs = addedSpan.startMs;
  const nextEndMs = nextSpans[nextSpans.length - 1]?.endMs ?? target.endMs;

  return list.map((s) =>
    s.id === suggestionId
      ? {
          ...s,
          affectedUtteranceIds: nextAffected,
          spans: nextSpans,
          startMs: nextStartMs,
          endMs: nextEndMs,
          savedMs: Math.max(200, nextEndMs - nextStartMs),
          cutPreview: buildCutPreviewText(nextSpans),
          reason: `已手动扩展多剪前 1 句`,
        }
      : s
  );
}

export type UtteranceRenderSegmentKind =
  | 'normal'
  | 'retake_cut'
  | 'retake_trigger'
  | 'manual_cut'
  | 'filler_suggested'
  | 'filler_accepted';

export interface UtteranceRenderSegment {
  text: string;
  charStart: number;
  charEnd: number;
  kind: UtteranceRenderSegmentKind;
  suggestion?: LiveEditSuggestion;
}

const RENDER_PRIORITY: Record<UtteranceRenderSegmentKind, number> = {
  normal: 0,
  filler_suggested: 1,
  filler_accepted: 2,
  manual_cut: 3,
  retake_cut: 4,
  retake_trigger: 5,
};

/**
 * 将一句文本拆分为无重叠的行内高亮渲染片段，供右栏逐字稿展示。
 */
export function buildUtteranceRenderSegments(
  utt: LiveUtterance,
  suggestions: LiveEditSuggestion[] = []
): UtteranceRenderSegment[] {
  const text = utt.text || '';
  if (!text) return [];

  const charKinds: UtteranceRenderSegmentKind[] = new Array(text.length).fill('normal');
  const charSug: Array<LiveEditSuggestion | undefined> = new Array(text.length).fill(undefined);

  for (const sug of suggestions) {
    if (sug.status === 'dismissed') continue;
    for (const sp of sug.spans) {
      if (sp.utteranceId !== utt.id) continue;
      let kind: UtteranceRenderSegmentKind = 'normal';
      if (sug.kind === 'retake') {
        kind = sp.role === 'trigger' ? 'retake_trigger' : 'retake_cut';
      } else if (sug.kind === 'manual_cut') {
        kind = 'manual_cut';
      } else if (sug.kind === 'filler' || sug.kind === 'stutter') {
        kind =
          sug.status === 'accepted' || sug.status === 'auto_applied'
            ? 'filler_accepted'
            : 'filler_suggested';
      }

      if (kind === 'normal') continue;
      const c0 = Math.max(0, Math.min(text.length, sp.charStart));
      const c1 = Math.max(c0, Math.min(text.length, sp.charEnd));
      for (let i = c0; i < c1; i += 1) {
        if (RENDER_PRIORITY[kind] >= RENDER_PRIORITY[charKinds[i]]) {
          charKinds[i] = kind;
          charSug[i] = sug;
        }
      }
    }
  }

  const segs: UtteranceRenderSegment[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i += 1) {
    const same =
      i < text.length &&
      charKinds[i] === charKinds[start] &&
      charSug[i]?.id === charSug[start]?.id;
    if (!same) {
      segs.push({
        text: text.slice(start, i),
        charStart: start,
        charEnd: i,
        kind: charKinds[start],
        suggestion: charSug[start],
      });
      start = i;
    }
  }
  return segs;
}

export interface LiveEditSummaryStats {
  activeRetakeCount: number;
  retakeSavedMs: number;
  totalFillerCount: number;
  acceptedFillerCount: number;
  fillerSavedMs: number;
  manualCutCount: number;
  goldenQuoteCount: number;
  totalSavedMs: number;
}

export function summarizeLiveEditStats(
  suggestions: LiveEditSuggestion[] = [],
  goldenQuotes: LiveGoldenQuote[] = []
): LiveEditSummaryStats {
  let activeRetakeCount = 0;
  let retakeSavedMs = 0;
  let totalFillerCount = 0;
  let acceptedFillerCount = 0;
  let fillerSavedMs = 0;
  let manualCutCount = 0;
  let manualSavedMs = 0;

  for (const s of suggestions) {
    if (s.kind === 'retake') {
      if (s.status !== 'dismissed') {
        activeRetakeCount += 1;
        retakeSavedMs += s.savedMs;
      }
    } else if (s.kind === 'filler' || s.kind === 'stutter') {
      if (s.status !== 'dismissed') {
        totalFillerCount += 1;
      }
      if (s.status === 'accepted' || s.status === 'auto_applied') {
        acceptedFillerCount += 1;
        fillerSavedMs += s.savedMs;
      }
    } else if (s.kind === 'manual_cut' && s.status !== 'dismissed') {
      manualCutCount += 1;
      manualSavedMs += s.savedMs;
    }
  }

  return {
    activeRetakeCount,
    retakeSavedMs,
    totalFillerCount,
    acceptedFillerCount,
    fillerSavedMs,
    manualCutCount,
    goldenQuoteCount: goldenQuotes.length,
    totalSavedMs: retakeSavedMs + fillerSavedMs + manualSavedMs,
  };
}
