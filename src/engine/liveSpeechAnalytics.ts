import {
  LiveAiLogicMap,
  LiveAiLogicNode,
  LiveOutlineItem,
  LiveProfile,
  LiveQuestion,
  LiveSessionSnapshot,
  LiveSpeaker,
  LiveTurnSummary,
  LiveUtterance,
} from '../types/liveSession';

export type OralFillerCategory = 'pure_filler' | 'starter_crutch' | 'hedging_tail';

export interface OralFillerWordStat {
  word: string;
  category: OralFillerCategory;
  categoryLabel: string;
  count: number;
  perMin: number;
  firstMs: number;
  latestMs: number;
}

export interface OralFillerStats {
  totalCount: number;
  perMin: number;
  charRatioPct: number;
  byCategory: Record<OralFillerCategory, number>;
  topWords: OralFillerWordStat[];
}

export interface PaceTrendPoint {
  id: string;
  timeMs: number;
  cpm: number;
  speakerId: string;
  chars: number;
  densityScore: number;
  fillerCount: number;
}

export interface SpeakerSpeechSummary {
  speakerId: string;
  name: string;
  role: LiveSpeaker['role'];
  utteranceCount: number;
  charCount: number;
  activeMs: number;
  sharePct: number;
  avgCpm: number;
  fillerCount: number;
  fillerPerMin: number;
}

export interface SpeechPaceStats {
  overallCpm: number;
  recentCpm: number;
  paceStatus: 'idle' | 'slow' | 'moderate' | 'fast';
  paceLabel: string;
  paceStdCpm: number;
  trendPoints: PaceTrendPoint[];
}

export interface InfoDensityStats {
  score: number; // 0..100
  level: 'idle' | 'low' | 'medium' | 'high';
  levelLabel: string;
  effectiveRatioPct: number;
  substantivePointsCount: number;
  pointsPerMin: number;
  factMarkerCount: number;
}

export interface HabitDimension {
  key: 'fluency' | 'paceStability' | 'conciseness' | 'logicStructure';
  label: string;
  score: number; // 0..100
}

export interface HabitTag {
  label: string;
  tone: 'good' | 'warn' | 'info';
  detail: string;
}

export interface SpeechHabitAnalysis {
  avgUtteranceChars: number;
  avgTurnDurationSec: number;
  maxTurnDurationSec: number;
  turnSwitchCount: number;
  dominantPattern: string;
  dimensions: HabitDimension[];
  tags: HabitTag[];
}

export type LogicRelationType =
  | 'viewpoint'
  | 'story'
  | 'causal'
  | 'contrast'
  | 'progression'
  | 'example'
  | 'conclusion'
  | 'outline';

export interface LogicMapChildNode {
  id: string;
  relation: LogicRelationType;
  relationLabel: string;
  text: string;
  evidenceMs: number;
}

export interface LogicMapBranch {
  id: string;
  kind: 'viewpoint' | 'story' | 'outline' | 'utterance';
  relation: LogicRelationType;
  relationLabel: string;
  title: string;
  summary?: string;
  detail?: string;
  speakerId?: string;
  evidenceMs: number;
  children: LogicMapChildNode[];
}

export type LogicGraphNodeKind =
  | 'topic'
  | 'viewpoint'
  | 'story'
  | 'utterance'
  | 'outline'
  | 'support'
  | 'question';

export type LogicGraphEdgeRelation =
  | LogicRelationType
  | 'topic_link'
  | 'support_of'
  | 'echo'
  | 'sequence'
  | 'question_suggest';

export interface LogicGraphNode {
  id: string;
  kind: LogicGraphNodeKind;
  relation: LogicRelationType;
  relationLabel: string;
  title: string;
  /** 提炼后的卡片核心短标题（8~20字） */
  headline?: string;
  /** 去口语冗余后的完整精炼摘要 */
  summary?: string;
  /** 原始发言摘录（供按需展开对比） */
  rawQuote?: string;
  detail?: string;
  speakerId?: string;
  speakerName?: string;
  evidenceMs: number;
  /** 分层布局列序号: 0=主题, 1=观点/提纲, 2=案例/话语逻辑, 3=论据支点/总结 */
  tier: number;
  /** 泳道归属: global=非时间线(核心主题/多次体现或总结观点/提纲), timeline=时间线逻辑流 */
  lane?: 'global' | 'timeline';
  /** 被引用/体现/呼应的次数（用于标识多次使用或总结的观点） */
  occurrenceCount?: number;
  /** 是否为多次使用/体现/总结的跨时间观点 */
  isRecurring?: boolean;
  /** 是否高亮为可提问拓展的节点 */
  expandableForQuestion: boolean;
  /** 为什么此处适合提问拓展 */
  expandReason?: string;
  /** 建议追问方向或匹配的 AI 提问文本 */
  questionHint?: string;
  /** 关联的提问建议 ID */
  matchedQuestionId?: string;
  /** 提问建议节点所依附的源节点 ID */
  parentNodeId?: string;
  /** 匹配的 AI 提问类型 */
  questionType?: LiveQuestion['type'];
  /** 匹配的 AI 提问意图说明 */
  questionWhy?: string;
  /** 匹配的 AI 提问状态 */
  questionStatus?: LiveQuestion['status'];
}

function questionTypeLabel(type?: LiveQuestion['type']): string {
  switch (type) {
    case 'follow_up':
      return '延伸追问';
    case 'deepen':
      return '深度挖掘';
    case 'pivot':
      return '角度切换';
    case 'handle_objection':
      return '化解异议';
    case 'advance':
      return '推进话题';
    default:
      return 'AI 建议追问';
  }
}

export interface LogicGraphEdge {
  id: string;
  source: string;
  target: string;
  relation: LogicGraphEdgeRelation;
  label: string;
  dashed?: boolean;
}

export interface LogicConnectionMap {
  rootTopic: string;
  source?: 'ai' | 'local';
  generatedAt?: number;
  engine?: string;
  totalConnectors: number;
  connectorCounts: {
    causal: number;
    contrast: number;
    progression: number;
    example: number;
    conclusion: number;
  };
  branches: LogicMapBranch[];
  nodes: LogicGraphNode[];
  edges: LogicGraphEdge[];
  expandableNodeIds: string[];
}

export interface InsightUpdateStatus {
  lastUpdatedAt: number | null;
  lastUpdatedLabel: string;
  elapsedSinceLastSec: number | null;
  pendingChars: number;
  charThreshold: number;
  fallbackSec: number;
  progressPct: number;
  nextExpectedLabel: string;
  statusTone: 'idle' | 'active' | 'thinking' | 'disabled' | 'paused';
}

export interface LiveSpeechAnalyticsResult {
  totalChars: number;
  activeMs: number;
  utteranceCount: number;
  speakers: SpeakerSpeechSummary[];
  pace: SpeechPaceStats;
  fillers: OralFillerStats;
  density: InfoDensityStats;
  habits: SpeechHabitAnalysis;
  logicMap: LogicConnectionMap;
}

interface FillerPatternDef {
  word: string;
  category: OralFillerCategory;
  categoryLabel: string;
}

const FILLER_PATTERNS: FillerPatternDef[] = [
  // 起手口癖 / 连接口癖（优先匹配长词）
  { word: '怎么说呢', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '怎么讲呢', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '也就是说', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '换句话说', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '某种程度上', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '然后呢', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '就是说', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '其实吧', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '那其实', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '所以说', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '基本上', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '说实话', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '老实说', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '对不对', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '是不是', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '知道吧', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '然后', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '就是', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '那个', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '其实', category: 'starter_crutch', categoryLabel: '起手口癖' },
  { word: '对吧', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '是吧', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '懂吧', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '大概', category: 'hedging_tail', categoryLabel: '模糊确认' },
  { word: '好像', category: 'hedging_tail', categoryLabel: '模糊确认' },
  // 纯语气停顿词
  { word: '嗯', category: 'pure_filler', categoryLabel: '语气停顿' },
  { word: '呃', category: 'pure_filler', categoryLabel: '语气停顿' },
  { word: '额', category: 'pure_filler', categoryLabel: '语气停顿' },
  { word: '唔', category: 'pure_filler', categoryLabel: '语气停顿' },
  { word: '诶', category: 'pure_filler', categoryLabel: '语气停顿' },
];

const LOGIC_CONNECTOR_GROUPS: Array<{
  relation: 'causal' | 'contrast' | 'progression' | 'example' | 'conclusion';
  label: string;
  keywords: string[];
}> = [
  {
    relation: 'causal',
    label: '因果',
    keywords: ['因为', '所以', '因此', '导致', '从而', '之所以', '正因如此', '结果就是'],
  },
  {
    relation: 'contrast',
    label: '转折',
    keywords: ['但是', '不过', '然而', '反而', '虽然', '尽管', '另一方面', '恰恰相反'],
  },
  {
    relation: 'progression',
    label: '递进',
    keywords: ['首先', '其次', '最后', '第一', '第二', '第三', '另外', '此外', '并且', '而且', '更重要的是'],
  },
  {
    relation: 'example',
    label: '举例',
    keywords: ['比如', '例如', '举个例子', '比如说', '像之前', '打个比方'],
  },
  {
    relation: 'conclusion',
    label: '总结',
    keywords: ['总结', '核心是', '本质上', '归根结底', '简而言之', '总的来说', '关键在于'],
  },
];

const PUNCT_AND_SPACE_RE = /[\s，。？！、；：,.?!;:…~～—\-()（）「」『』“”"'`]+/g;
const LATIN_WORD_RE = /[A-Za-z0-9_]+/g;
const FACT_MARKER_RE = /(\d+(?:\.\d+)?%?|[一二三四五六七八九十]+(?:个|次|倍|年|月|天|万|亿)|「[^」]+」)/g;

/**
 * 统计口语文本的有效字数（中文按字计，连续英文/数字按词计，忽略标点空白）。
 */
export function countSpokenUnits(text: string): number {
  const cleaned = text.replace(PUNCT_AND_SPACE_RE, '');
  if (!cleaned) return 0;
  let units = 0;
  let latinMatches = 0;
  const withoutLatin = cleaned.replace(LATIN_WORD_RE, () => {
    latinMatches += 1;
    return '';
  });
  units += withoutLatin.length + latinMatches;
  return units;
}

function clampScore(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

function clipText(text: string, maxLen = 44): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export interface CardTextSummary {
  headline: string;
  summary: string;
}

const SPOKEN_PHRASE_RE =
  /(?:怎么说呢|怎么讲呢|就是说|其实吧|那其实|然后呢|说实话|老实说|对不对|是不是|知道吧|对吧|是吧|懂吧|某种程度上)/g;
const PURE_FILLER_PARTICLE_RE =
  /(?:^|[，,。？！；：、\s])[嗯呃额唔诶啊哦]+(?=[，,。？！；：、\s]|$)/g;
const CONTEXT_CRUTCH_RE =
  /(?:^|[，,。？！；：、\s])(然后|就是|那个|其实)(?=[，,。？！；：\s]|我|你|他|她|它|这|那|如果|因为|所以|但是|不过|我们|大家)/g;
const WEAK_CLAUSE_LEAD_RE =
  /^(?:我觉得|我认为|我们觉得|我个人觉得|说白了|坦白讲|简单来说|也就是说|换句话说|实际上|其实|那|然后|就是|并且|而且|另外|此外)[，,、\s]*/;
const TRAILING_DANGLING_CHAR_RE = /[的了和与在是、，,；;：:]+$/;

/**
 * 在不拦腰截断英文/数字 token（如 900ms、INT8）的前提下收束文本长度。
 */
function smartClipAtBoundary(text: string, maxLen: number, addEllipsis = true): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLen) return clean;
  const budget = addEllipsis ? Math.max(4, maxLen - 1) : maxLen;
  let cut = budget;
  // 若截断点正好落在 ASCII 字母数字内部，回退到该 token 起始前
  if (
    cut > 2 &&
    cut < clean.length &&
    /[A-Za-z0-9._%-]/.test(clean[cut - 1]) &&
    /[A-Za-z0-9._%-]/.test(clean[cut])
  ) {
    let back = cut - 1;
    while (back > 2 && /[A-Za-z0-9._%-]/.test(clean[back - 1])) {
      back -= 1;
    }
    if (back >= Math.floor(budget * 0.45)) {
      cut = back;
    }
  }
  const slice = clean.slice(0, cut).replace(TRAILING_DANGLING_CHAR_RE, '').trim();
  const finalBase = slice || clean.slice(0, budget).trim();
  return addEllipsis ? `${finalBase}…` : finalBase;
}

/**
 * 去除口语语气词、起手口癖与冗余标点，并在自然边界收束成精炼可读句子。
 */
export function cleanSpokenText(text: string, maxLen = 72): string {
  const rawCompact = (text || '').trim().replace(/\s+/g, ' ');
  if (!rawCompact) return '';

  let cleaned = rawCompact
    .replace(SPOKEN_PHRASE_RE, '')
    .replace(PURE_FILLER_PARTICLE_RE, ' ')
    .replace(CONTEXT_CRUTCH_RE, ' ')
    .replace(/\s*([，,。？！；：、])\s*/g, '$1')
    .replace(/([，,；;、]){2,}/g, '$1')
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/[，,、；;：:\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    cleaned = rawCompact;
  }
  return smartClipAtBoundary(cleaned, maxLen, true);
}

function finalizeHeadlineCandidate(candidate: string, maxHeadlineLen: number): string {
  let c = candidate
    .replace(WEAK_CLAUSE_LEAD_RE, '')
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/[。！!？?，,、；;：:\s]+$/, '')
    .trim();
  if (!c) return '';
  if (c.length <= maxHeadlineLen) return c;
  return smartClipAtBoundary(c, maxHeadlineLen, true);
}

function scoreClauseForHeadline(clause: string): number {
  const c = clause.replace(WEAK_CLAUSE_LEAD_RE, '').trim();
  if (c.length < 4) return -10;
  let score = Math.min(18, c.length);
  const facts = c.match(FACT_MARKER_RE);
  if (facts) score += facts.length * 8;
  const latin = c.match(/[A-Za-z0-9_]{2,}/g);
  if (latin) score += latin.length * 5;
  if (/(核心|关键|本质|必须|提升|降低|解决|实现|导致|避免|依赖|价值)/.test(c)) {
    score += 6;
  }
  if (c.length > 26) score -= Math.min(8, Math.floor((c.length - 26) / 3));
  return score;
}

/**
 * 为逻辑连接导图卡片提炼「核心短标题（headline）」与「去口语冗余的完整摘要（summary）」。
 */
export function summarizeLogicCardText(
  rawText: string,
  options?: {
    relation?: LogicRelationType;
    explicitHeadline?: string;
    maxHeadlineLen?: number;
    maxSummaryLen?: number;
  }
): CardTextSummary {
  const maxHeadlineLen = options?.maxHeadlineLen ?? 20;
  const maxSummaryLen = options?.maxSummaryLen ?? 72;
  const relation = options?.relation;

  const summary = cleanSpokenText(rawText, maxSummaryLen);
  if (!summary) {
    return { headline: '', summary: '' };
  }

  const explicit = options?.explicitHeadline
    ? cleanSpokenText(options.explicitHeadline, 24)
    : '';
  if (explicit) {
    return {
      headline: explicit.replace(/[。！!]+$/, ''),
      summary,
    };
  }

  const summaryNoPeriod = summary.replace(/[。！!]+$/, '').trim();
  if (summaryNoPeriod.length <= maxHeadlineLen) {
    return { headline: summaryNoPeriod, summary };
  }

  // 按逻辑关系提取核心短标题
  if (relation === 'causal') {
    const m = summaryNoPeriod.match(
      /^(?:因为|由于|之所以)?(.+?)[，,、\s]*(?:所以|因此|导致|从而|结果就是)[，,、\s]*(.+)$/
    );
    if (m) {
      const causePart = finalizeHeadlineCandidate(m[1], Math.floor(maxHeadlineLen * 0.45));
      const effectPart = finalizeHeadlineCandidate(m[2], Math.floor(maxHeadlineLen * 0.55));
      const arrowJoined = `${causePart.replace(/…$/, '')}→${effectPart}`;
      if (causePart && effectPart && arrowJoined.length <= maxHeadlineLen + 2) {
        return { headline: arrowJoined, summary };
      }
      if (effectPart) {
        return { headline: effectPart, summary };
      }
    }
  } else if (relation === 'contrast') {
    const m = summaryNoPeriod.match(
      /(?:但是|不过|然而|反而|恰恰相反)[，,、\s]*(.+)$/
    );
    if (m && m[1].trim().length >= 4) {
      const subClauses = m[1].split(/[，,；;。？！]+/).filter((s) => s.trim().length >= 3);
      const picked = finalizeHeadlineCandidate(subClauses[0] ?? m[1], maxHeadlineLen);
      if (picked) return { headline: picked, summary };
    }
  } else if (relation === 'conclusion') {
    const m = summaryNoPeriod.match(
      /(?:总结|核心是|本质上|归根结底|简而言之|总的来说|关键在于)[：:，,、\s]*(.+)$/
    );
    if (m && m[1].trim().length >= 4) {
      const picked = finalizeHeadlineCandidate(m[1], maxHeadlineLen);
      if (picked) return { headline: picked, summary };
    }
  } else if (relation === 'example') {
    const stripped = summaryNoPeriod
      .replace(/^(?:比如|例如|举个例子|比如说|像之前|打个比方)[：:，,、\s]*/g, '')
      .trim();
    const clauses = stripped.split(/[。？！；，,、]+/).map((s) => s.trim()).filter(Boolean);
    if (clauses.length > 0) {
      const best = [...clauses].sort(
        (a, b) => scoreClauseForHeadline(b) - scoreClauseForHeadline(a)
      )[0];
      const picked = finalizeHeadlineCandidate(best, maxHeadlineLen);
      if (picked) return { headline: picked, summary };
    }
  } else if (relation === 'progression') {
    const stripped = summaryNoPeriod
      .replace(
        /^(?:首先|其次|最后|第一|第二|第三|另外|此外|并且|而且|更重要的是)[：:，,、\s]*/g,
        ''
      )
      .trim();
    const clauses = stripped.split(/[。？！；，,、]+/).map((s) => s.trim()).filter(Boolean);
    if (clauses.length > 0) {
      const best = [...clauses].sort(
        (a, b) => scoreClauseForHeadline(b) - scoreClauseForHeadline(a)
      )[0];
      const picked = finalizeHeadlineCandidate(best, maxHeadlineLen);
      if (picked) return { headline: picked, summary };
    }
  }

  // 通用子句打分回退
  const clauses = summaryNoPeriod
    .split(/[。？！；，,、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (clauses.length > 1) {
    const best = [...clauses].sort(
      (a, b) => scoreClauseForHeadline(b) - scoreClauseForHeadline(a)
    )[0];
    const picked = finalizeHeadlineCandidate(best, maxHeadlineLen);
    if (picked) return { headline: picked, summary };
  }

  return {
    headline: finalizeHeadlineCandidate(summaryNoPeriod, maxHeadlineLen) || smartClipAtBoundary(summaryNoPeriod, maxHeadlineLen, true),
    summary,
  };
}

/**
 * 对单段发言扫描口语词，返回命中列表及扣除的口语词字符数。
 */
function scanFillersInText(text: string): Array<{ def: FillerPatternDef; count: number }> {
  const hits: Array<{ def: FillerPatternDef; count: number }> = [];
  if (!text) return hits;

  // 使用掩码避免长词被短词重复统计（例如 "就是说" 避免再计入 "就是"）
  let masked = text;
  for (const def of FILLER_PATTERNS) {
    let count = 0;
    let idx = masked.indexOf(def.word);
    while (idx !== -1) {
      count += 1;
      masked =
        masked.slice(0, idx) + '□'.repeat(def.word.length) + masked.slice(idx + def.word.length);
      idx = masked.indexOf(def.word, idx + def.word.length);
    }
    if (count > 0) {
      hits.push({ def, count });
    }
  }
  return hits;
}

/**
 * 识别一段文本中最具代表性的逻辑连接关系。
 */
export function detectLogicRelation(text: string): {
  relation: 'causal' | 'contrast' | 'progression' | 'example' | 'conclusion' | null;
  label: string;
  keyword: string | null;
} {
  for (const group of LOGIC_CONNECTOR_GROUPS) {
    for (const kw of group.keywords) {
      if (text.includes(kw)) {
        return { relation: group.relation, label: group.label, keyword: kw };
      }
    }
  }
  return { relation: null, label: '陈述', keyword: null };
}

const INSIGHT_CHAR_THRESHOLD = 120;
const INSIGHT_MIN_COOLDOWN_SEC = 15;
const INSIGHT_FALLBACK_SEC = 60;
const INSIGHT_FALLBACK_MIN_CHARS = 15;

/**
 * 计算实时 AI 内容提取的上次更新时点与下轮更新预期（用于进度条展示）。
 */
export function computeInsightUpdateStatus(
  snap: Pick<
    LiveSessionSnapshot,
    | 'phase'
    | 'llmStatus'
    | 'lastInsightAt'
    | 'analyzedUpToUtteranceId'
    | 'utterances'
    | 'elapsedMs'
  >,
  nowMs: number = Date.now()
): InsightUpdateStatus {
  const lastUpdatedAt = snap.lastInsightAt ?? null;
  const lastUpdatedLabel = lastUpdatedAt
    ? new Date(lastUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })
    : '尚未生成';

  // 计算自上次分析节点之后的新增字数
  let startIdx = 0;
  if (snap.analyzedUpToUtteranceId) {
    const idx = snap.utterances.findIndex((u) => u.id === snap.analyzedUpToUtteranceId);
    if (idx !== -1) {
      startIdx = idx + 1;
    }
  }
  const pendingChars = snap.utterances
    .slice(startIdx)
    .reduce((sum, u) => sum + u.text.trim().length, 0);

  const elapsedSinceLastSec =
    lastUpdatedAt !== null
      ? Math.max(0, Math.floor((nowMs - lastUpdatedAt) / 1000))
      : snap.elapsedMs > 0
        ? Math.floor(snap.elapsedMs / 1000)
        : null;

  if (snap.llmStatus === 'disabled') {
    return {
      lastUpdatedAt,
      lastUpdatedLabel,
      elapsedSinceLastSec,
      pendingChars,
      charThreshold: INSIGHT_CHAR_THRESHOLD,
      fallbackSec: INSIGHT_FALLBACK_SEC,
      progressPct: 0,
      nextExpectedLabel: '未配置大模型，仅本地实时指标分析',
      statusTone: 'disabled',
    };
  }

  if (snap.llmStatus === 'thinking') {
    return {
      lastUpdatedAt,
      lastUpdatedLabel,
      elapsedSinceLastSec,
      pendingChars,
      charThreshold: INSIGHT_CHAR_THRESHOLD,
      fallbackSec: INSIGHT_FALLBACK_SEC,
      progressPct: 100,
      nextExpectedLabel: 'AI 正在提炼本轮洞察与观点…',
      statusTone: 'thinking',
    };
  }

  if (snap.phase !== 'recording') {
    return {
      lastUpdatedAt,
      lastUpdatedLabel,
      elapsedSinceLastSec,
      pendingChars,
      charThreshold: INSIGHT_CHAR_THRESHOLD,
      fallbackSec: INSIGHT_FALLBACK_SEC,
      progressPct: pendingChars > 0 ? Math.min(95, Math.round((pendingChars / INSIGHT_CHAR_THRESHOLD) * 100)) : 0,
      nextExpectedLabel:
        snap.phase === 'paused'
          ? '录制已暂停'
          : snap.phase === 'stopped'
            ? '录制已结束'
            : '等待开始录制',
      statusTone: 'paused',
    };
  }

  const secSinceLast = elapsedSinceLastSec ?? 0;
  const charPct = Math.min(100, Math.round((pendingChars / INSIGHT_CHAR_THRESHOLD) * 100));
  const timePct =
    pendingChars >= INSIGHT_FALLBACK_MIN_CHARS
      ? Math.min(100, Math.round((secSinceLast / INSIGHT_FALLBACK_SEC) * 100))
      : 0;
  const progressPct = Math.max(charPct, timePct);

  let nextExpectedLabel = '等待新发言输入…';
  if (pendingChars === 0) {
    nextExpectedLabel = '已同步至最新发言，等待新内容…';
  } else if (pendingChars >= INSIGHT_CHAR_THRESHOLD) {
    const waitSec = Math.max(0, INSIGHT_MIN_COOLDOWN_SEC - secSinceLast);
    nextExpectedLabel =
      waitSec > 0 ? `字数已达标，约 ${waitSec}s 后触发下轮提取` : '即将触发下轮提取…';
  } else if (pendingChars >= INSIGHT_FALLBACK_MIN_CHARS) {
    const remainChars = INSIGHT_CHAR_THRESHOLD - pendingChars;
    const remainSec = Math.max(1, INSIGHT_FALLBACK_SEC - secSinceLast);
    nextExpectedLabel = `再累积 ${remainChars} 字或约 ${remainSec}s 后更新`;
  } else {
    const remainChars = INSIGHT_CHAR_THRESHOLD - pendingChars;
    nextExpectedLabel = `已累积 ${pendingChars} 字，约还需 ${remainChars} 字触发下轮`;
  }

  return {
    lastUpdatedAt,
    lastUpdatedLabel,
    elapsedSinceLastSec,
    pendingChars,
    charThreshold: INSIGHT_CHAR_THRESHOLD,
    fallbackSec: INSIGHT_FALLBACK_SEC,
    progressPct,
    nextExpectedLabel,
    statusTone: pendingChars > 0 ? 'active' : 'idle',
  };
}

/**
 * 提取文本中的 2 字中文切片和英文/数字 token，用于节点间语义关联与提问匹配。
 */
function extractSemanticTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const cleaned = text.replace(PUNCT_AND_SPACE_RE, ' ').trim();
  if (!cleaned) return tokens;

  const latin = cleaned.match(/[A-Za-z0-9_]{2,}/g) ?? [];
  for (const w of latin) tokens.add(w.toLowerCase());

  const zhBlocks = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  const stopWords = new Set(['因为', '所以', '但是', '不过', '然后', '就是', '其实', '如果', '可以', '这个', '那个', '我们', '他们', '什么', '怎么', '一种', '进行', '通过', '已经', '现在']);
  for (const block of zhBlocks) {
    for (let i = 0; i <= block.length - 2; i++) {
      const bi = block.slice(i, i + 2);
      if (!stopWords.has(bi)) {
        tokens.add(bi);
      }
    }
  }
  return tokens;
}

function tokenOverlapScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const t of a) {
    if (b.has(t)) overlap += 1;
  }
  return overlap;
}

const LOGIC_RELATION_PRIORITY: Record<
  'causal' | 'contrast' | 'progression' | 'example' | 'conclusion',
  number
> = {
  conclusion: 0,
  contrast: 1,
  causal: 2,
  example: 3,
  progression: 4,
};

function findMatchingTurnSummary(
  utt: LiveUtterance,
  uttTok: Set<string>,
  turnSummaries: LiveTurnSummary[]
): LiveTurnSummary | null {
  if (!turnSummaries || turnSummaries.length === 0) return null;
  let best: LiveTurnSummary | null = null;
  let bestDist = Number.MAX_SAFE_INTEGER;
  for (const ts of turnSummaries) {
    if (!ts.summary || !ts.summary.trim()) continue;
    const dist = Math.abs(ts.startMs - utt.startMs);
    const sameSpeaker = ts.speakerId === utt.speakerId && dist <= 15_000;
    const semanticNear =
      dist <= 10_000 &&
      tokenOverlapScore(uttTok, extractSemanticTokens(ts.summary)) >= 1;
    if ((sameSpeaker || semanticNear) && dist < bestDist) {
      bestDist = dist;
      best = ts;
    }
  }
  return best;
}

export function resolveEvidenceSpeakerId(
  explicitSpeakerId: string | undefined,
  evidenceMs: number,
  utterances: LiveUtterance[]
): string | undefined {
  const clean = explicitSpeakerId?.trim();
  if (clean) return clean;
  if (utterances.length === 0 || evidenceMs < 0) return undefined;
  for (const u of utterances) {
    if (evidenceMs >= u.startMs && evidenceMs <= u.endMs) {
      return u.speakerId;
    }
  }
  let bestSpk: string | undefined;
  let bestDist = 5001;
  for (const u of utterances) {
    const dist =
      evidenceMs < u.startMs
        ? u.startMs - evidenceMs
        : evidenceMs > u.endMs
          ? evidenceMs - u.endMs
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestSpk = u.speakerId;
    }
  }
  return bestSpk;
}

function buildLogicConnectionMap(
  utterances: LiveUtterance[],
  profile: LiveProfile,
  keyPoints: string[],
  outline: LiveOutlineItem[],
  rootTopic: string,
  questions: LiveQuestion[] = [],
  speakerLookup: Map<string, LiveSpeaker> = new Map(),
  turnSummaries: LiveTurnSummary[] = [],
  allUtterances: LiveUtterance[] = utterances
): LogicConnectionMap {
  const connectorCounts = {
    causal: 0,
    contrast: 0,
    progression: 0,
    example: 0,
    conclusion: 0,
  };

  const detectedTurns: Array<{
    utt: LiveUtterance;
    relation: 'causal' | 'contrast' | 'progression' | 'example' | 'conclusion';
    label: string;
    keyword: string;
  }> = [];

  for (const u of utterances) {
    let bestForUtt: {
      relation: 'causal' | 'contrast' | 'progression' | 'example' | 'conclusion';
      label: string;
      keyword: string;
    } | null = null;

    for (const group of LOGIC_CONNECTOR_GROUPS) {
      let groupMatchedKw: string | null = null;
      for (const kw of group.keywords) {
        if (u.text.includes(kw)) {
          connectorCounts[group.relation] += 1;
          if (!groupMatchedKw) {
            groupMatchedKw = kw;
          }
        }
      }
      if (groupMatchedKw) {
        if (
          !bestForUtt ||
          LOGIC_RELATION_PRIORITY[group.relation] <
            LOGIC_RELATION_PRIORITY[bestForUtt.relation]
        ) {
          bestForUtt = {
            relation: group.relation,
            label: group.label,
            keyword: groupMatchedKw,
          };
        }
      }
    }

    if (bestForUtt) {
      detectedTurns.push({
        utt: u,
        relation: bestForUtt.relation,
        label: bestForUtt.label,
        keyword: bestForUtt.keyword,
      });
    }
  }

  const totalConnectors =
    connectorCounts.causal +
    connectorCounts.contrast +
    connectorCounts.progression +
    connectorCounts.example +
    connectorCounts.conclusion;

  const branches: LogicMapBranch[] = [];

  // 1. 优先展示 AI 提炼的核心观点 + 论据支点
  profile.viewpoints.slice(0, 5).forEach((vp, idx) => {
    const vpCard = summarizeLogicCardText(vp.claim, {
      relation: 'viewpoint',
      explicitHeadline: vp.title,
    });
    const cleanSupport = vp.support ? cleanSpokenText(vp.support, 80) : '';
    const children: LogicMapChildNode[] = [];
    if (cleanSupport) {
      children.push({
        id: `vp-sup-${idx}`,
        relation: 'example',
        relationLabel: '论据支撑',
        text: cleanSupport,
        evidenceMs: vp.evidenceMs,
      });
    }
    branches.push({
      id: `vp-${idx}`,
      kind: 'viewpoint',
      relation: 'viewpoint',
      relationLabel: '核心观点',
      title: vpCard.headline || clipText(vp.claim, 40),
      summary: vpCard.summary,
      detail: cleanSupport || undefined,
      evidenceMs: vp.evidenceMs,
      children,
    });
  });

  // 2. 故事与案例分支
  profile.stories.slice(0, 3).forEach((st, idx) => {
    const stHeadline = cleanSpokenText(st.title, 26) || clipText(st.title, 34);
    const stSummary = cleanSpokenText(st.gist, 80);
    branches.push({
      id: `st-${idx}`,
      kind: 'story',
      relation: 'story',
      relationLabel: '案例/经历',
      title: stHeadline,
      summary: stSummary,
      detail: stSummary || undefined,
      evidenceMs: st.evidenceMs,
      children: stSummary
        ? [
            {
              id: `st-gist-${idx}`,
              relation: 'example',
              relationLabel: '关键脉络',
              text: stSummary,
              evidenceMs: st.evidenceMs,
            },
          ]
        : [],
    });
  });

  // 3. 实时话语逻辑连接链（补充因果/转折/递进/总结等实时话语节点）
  const recentLogicTurns = detectedTurns.slice(-6);
  recentLogicTurns.forEach((item, idx) => {
    const uttTok = extractSemanticTokens(item.utt.text);
    const matchedTs = findMatchingTurnSummary(item.utt, uttTok, turnSummaries);
    const card = summarizeLogicCardText(matchedTs?.summary || item.utt.text, {
      relation: item.relation,
    });
    branches.push({
      id: `lt-${item.utt.id}-${idx}`,
      kind: 'utterance',
      relation: item.relation,
      relationLabel: `${item.label} · ${item.keyword}`,
      title: card.headline || clipText(item.utt.text, 44),
      summary: card.summary,
      speakerId: item.utt.speakerId,
      evidenceMs: item.utt.startMs,
      children: [],
    });
  });

  // 4. 若暂无观点也无逻辑词，使用最近要点或提纲作为导图节点保底
  if (branches.length === 0) {
    keyPoints.slice(0, 4).forEach((kp, idx) => {
      const card = summarizeLogicCardText(kp, { relation: 'conclusion' });
      branches.push({
        id: `kp-${idx}`,
        kind: 'outline',
        relation: 'conclusion',
        relationLabel: '要点提炼',
        title: card.headline || clipText(kp, 44),
        summary: card.summary,
        evidenceMs: utterances[0]?.startMs ?? 0,
        children: [],
      });
    });
  }

  if (branches.length === 0 && outline.length > 0) {
    outline.slice(0, 4).forEach((ol) => {
      const card = summarizeLogicCardText(ol.text, { relation: 'outline' });
      branches.push({
        id: `ol-${ol.id}`,
        kind: 'outline',
        relation: 'outline',
        relationLabel: ol.status === 'covered' ? '已覆盖' : ol.status === 'partial' ? '讨论中' : '待展开',
        title: card.headline || clipText(ol.text, 40),
        summary: card.summary,
        detail: ol.note,
        evidenceMs: 0,
        children: [],
      });
    });
  }

  // ===== 构建多关系有向图（Graph） =====
  const nodes: LogicGraphNode[] = [];
  const edges: LogicGraphEdge[] = [];
  const nodeTokens = new Map<string, Set<string>>();
  const edgeKeys = new Set<string>();

  const addEdge = (
    source: string,
    target: string,
    relation: LogicGraphEdgeRelation,
    label: string,
    dashed = false
  ) => {
    if (source === target) return;
    const key = `${source}->${target}:${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      id: `e-${edges.length + 1}`,
      source,
      target,
      relation,
      label,
      dashed,
    });
  };

  const hasContent =
    profile.viewpoints.length > 0 ||
    profile.stories.length > 0 ||
    recentLogicTurns.length > 0 ||
    keyPoints.length > 0 ||
    outline.length > 0;

  if (hasContent) {
    const topicTitle = clipText(rootTopic || '实时对话主题', 36);
    nodes.push({
      id: 'node-topic',
      kind: 'topic',
      relation: 'outline',
      relationLabel: '核心主题',
      title: topicTitle,
      evidenceMs: 0,
      tier: 0,
      expandableForQuestion: false,
    });
    nodeTokens.set('node-topic', extractSemanticTokens(topicTitle));

    const viewpointNodeIds: string[] = [];
    const storyNodeIds: string[] = [];
    const turnNodeIds: string[] = [];

    // 1) 核心观点节点 (tier 1) + 论据支点节点 (tier 3)
    const viewpointRawClaimById = new Map<string, string>();
    profile.viewpoints.slice(0, 5).forEach((vp, idx) => {
      const vpId = `vp-${idx}`;
      const vpSpkId = resolveEvidenceSpeakerId(vp.speakerId, vp.evidenceMs, allUtterances);
      const vpSpkName = vpSpkId ? speakerLookup.get(vpSpkId)?.name : undefined;
      viewpointNodeIds.push(vpId);
      viewpointRawClaimById.set(vpId, vp.claim);
      const vpCard = summarizeLogicCardText(vp.claim, {
        relation: 'viewpoint',
        explicitHeadline: vp.title,
      });
      const cleanSupport = vp.support ? cleanSpokenText(vp.support, 80) : '';
      nodes.push({
        id: vpId,
        kind: 'viewpoint',
        relation: 'viewpoint',
        relationLabel: '核心观点',
        title: vpCard.headline || clipText(vp.claim, 38),
        headline: vpCard.headline || clipText(vp.claim, 38),
        summary: vpCard.summary,
        detail: cleanSupport || undefined,
        speakerId: vpSpkId,
        speakerName: vpSpkName,
        evidenceMs: vp.evidenceMs,
        tier: 1,
        expandableForQuestion: false,
      });
      nodeTokens.set(vpId, extractSemanticTokens(`${vp.claim} ${vp.support ?? ''}`));
      addEdge('node-topic', vpId, 'topic_link', '核心观点');

      if (vp.support) {
        const supId = `vp-sup-${idx}`;
        const supTitle = cleanSupport || clipText(vp.support, 80);
        const supHeadline =
          summarizeLogicCardText(vp.support, { relation: 'example', maxHeadlineLen: 24 }).headline ||
          supTitle;
        nodes.push({
          id: supId,
          kind: 'support',
          relation: 'example',
          relationLabel: '论据支点',
          title: supTitle,
          headline: supHeadline,
          summary: supTitle,
          evidenceMs: vp.evidenceMs,
          tier: 3,
          expandableForQuestion: false,
        });
        nodeTokens.set(supId, extractSemanticTokens(vp.support));
        addEdge(vpId, supId, 'support_of', '论据支撑');
      }
    });

    // 相邻观点之间如果存在语义关联或逻辑词，建立观点间连接
    for (let i = 1; i < viewpointNodeIds.length; i++) {
      const prevId = viewpointNodeIds[i - 1];
      const currId = viewpointNodeIds[i];
      const rawClaim = viewpointRawClaimById.get(currId) ?? '';
      const rel = rawClaim ? detectLogicRelation(rawClaim).relation : null;
      if (rel === 'contrast' || rel === 'causal' || rel === 'progression' || rel === 'conclusion') {
        const labelMap: Record<string, string> = {
          causal: '因果推导',
          contrast: '观点转折',
          progression: '递进延伸',
          conclusion: '归纳总结',
        };
        addEdge(prevId, currId, rel, labelMap[rel] ?? '关联', rel === 'contrast');
      } else {
        const overlap = tokenOverlapScore(
          nodeTokens.get(prevId) ?? new Set(),
          nodeTokens.get(currId) ?? new Set()
        );
        if (overlap >= 1) {
          addEdge(prevId, currId, 'echo', '观点呼应', true);
        }
      }
    }

    // 2) 案例/故事节点 (tier 2) —— 可直接佐证多个观点
    profile.stories.slice(0, 3).forEach((st, idx) => {
      const stId = `st-${idx}`;
      const stSpkId = resolveEvidenceSpeakerId(st.speakerId, st.evidenceMs, allUtterances);
      const stSpkName = stSpkId ? speakerLookup.get(stSpkId)?.name : undefined;
      storyNodeIds.push(stId);
      const stHeadline = cleanSpokenText(st.title, 26) || clipText(st.title, 34);
      const stSummary = cleanSpokenText(st.gist, 80);
      nodes.push({
        id: stId,
        kind: 'story',
        relation: 'story',
        relationLabel: '案例/经历',
        title: stHeadline,
        headline: stHeadline,
        summary: stSummary,
        detail: stSummary || undefined,
        speakerId: stSpkId,
        speakerName: stSpkName,
        evidenceMs: st.evidenceMs,
        tier: 2,
        expandableForQuestion: false,
      });
      const stTok = extractSemanticTokens(`${st.title} ${st.gist}`);
      nodeTokens.set(stId, stTok);

      let linkedToViewpoint = false;
      for (const vpId of viewpointNodeIds) {
        const vpTok = nodeTokens.get(vpId) ?? new Set();
        const vpNode = nodes.find((n) => n.id === vpId);
        const closeInTime =
          vpNode && Math.abs(vpNode.evidenceMs - st.evidenceMs) <= 20_000;
        if (tokenOverlapScore(stTok, vpTok) >= 1 || closeInTime) {
          addEdge(stId, vpId, 'example', '案例佐证');
          linkedToViewpoint = true;
        }
      }
      if (!linkedToViewpoint) {
        addEdge('node-topic', stId, 'topic_link', '案例展开');
      }
    });

    // 3) 实时话语逻辑节点 (tier 2 / 3) —— 构建话语逻辑链与交叉语义边
    recentLogicTurns.slice(-5).forEach((item, idx) => {
      const ltId = `lt-${item.utt.id}-${idx}`;
      turnNodeIds.push(ltId);
      const spkName = speakerLookup.get(item.utt.speakerId)?.name;
      const tier = item.relation === 'conclusion' ? 3 : 2;
      const ltTok = extractSemanticTokens(item.utt.text);
      const matchedTs = findMatchingTurnSummary(item.utt, ltTok, turnSummaries);
      const ltCard = summarizeLogicCardText(matchedTs?.summary || item.utt.text, {
        relation: item.relation,
      });
      const combinedTok = matchedTs?.summary
        ? extractSemanticTokens(`${item.utt.text} ${matchedTs.summary}`)
        : ltTok;
      nodes.push({
        id: ltId,
        kind: 'utterance',
        relation: item.relation,
        relationLabel: `${item.label} · ${item.keyword}`,
        title: ltCard.headline || clipText(item.utt.text, 42),
        headline: ltCard.headline || clipText(item.utt.text, 42),
        summary: ltCard.summary,
        rawQuote: item.utt.text,
        speakerId: item.utt.speakerId,
        speakerName: spkName,
        evidenceMs: item.utt.startMs,
        tier,
        expandableForQuestion: false,
      });
      nodeTokens.set(ltId, combinedTok);

      let connected = false;
      // 与前一条话语逻辑节点形成逻辑流转
      if (idx > 0) {
        const prevLtId = turnNodeIds[idx - 1];
        addEdge(
          prevLtId,
          ltId,
          item.relation,
          item.label,
          item.relation === 'contrast'
        );
        connected = true;
      }

      // 与观点/案例节点建立交叉语义边（允许关联最多 2 个相关节点以体现反复呼应）
      let semanticMatches = 0;
      for (const targetId of [...viewpointNodeIds, ...storyNodeIds]) {
        const targetTok = nodeTokens.get(targetId) ?? new Set();
        if (tokenOverlapScore(combinedTok, targetTok) >= 1) {
          addEdge(
            ltId,
            targetId,
            item.relation,
            item.label,
            item.relation === 'contrast'
          );
          connected = true;
          semanticMatches += 1;
          if (semanticMatches >= 2) break;
        }
      }

      // 若无词元重叠，补充检查时间邻近（<= 15s）的观点或案例，避免孤立飘散
      if (semanticMatches === 0 && (viewpointNodeIds.length > 0 || storyNodeIds.length > 0)) {
        let nearestId: string | null = null;
        let nearestDist = 15_001;
        for (const targetId of [...viewpointNodeIds, ...storyNodeIds]) {
          const targetNode = nodes.find((n) => n.id === targetId);
          if (!targetNode || targetNode.evidenceMs <= 0) continue;
          const d = Math.abs(targetNode.evidenceMs - item.utt.startMs);
          if (d < nearestDist) {
            nearestDist = d;
            nearestId = targetId;
          }
        }
        if (nearestId) {
          addEdge(
            ltId,
            nearestId,
            item.relation,
            item.label,
            item.relation === 'contrast'
          );
          connected = true;
        }
      }

      if (!connected) {
        addEdge('node-topic', ltId, item.relation, item.label, item.relation === 'contrast');
      }
    });

    // 4) 若仅有提纲或要点（尚无观点/案例/逻辑话语），补充保底图节点
    if (viewpointNodeIds.length === 0 && storyNodeIds.length === 0 && turnNodeIds.length === 0) {
      if (keyPoints.length > 0) {
        keyPoints.slice(0, 4).forEach((kp, idx) => {
          const kpId = `kp-${idx}`;
          const kpCard = summarizeLogicCardText(kp, { relation: 'conclusion' });
          nodes.push({
            id: kpId,
            kind: 'outline',
            relation: 'conclusion',
            relationLabel: '要点提炼',
            title: kpCard.headline || clipText(kp, 40),
            headline: kpCard.headline || clipText(kp, 40),
            summary: kpCard.summary,
            evidenceMs: utterances[0]?.startMs ?? 0,
            tier: 1,
            expandableForQuestion: false,
          });
          nodeTokens.set(kpId, extractSemanticTokens(kp));
          addEdge('node-topic', kpId, 'conclusion', '要点归纳');
        });
      } else {
        outline.slice(0, 4).forEach((ol) => {
          const olId = `ol-${ol.id}`;
          const olCard = summarizeLogicCardText(ol.text, { relation: 'outline' });
          nodes.push({
            id: olId,
            kind: 'outline',
            relation: 'outline',
            relationLabel:
              ol.status === 'covered' ? '已覆盖' : ol.status === 'partial' ? '讨论中' : '待展开',
            title: olCard.headline || clipText(ol.text, 38),
            headline: olCard.headline || clipText(ol.text, 38),
            summary: olCard.summary,
            detail: ol.note,
            evidenceMs: 0,
            tier: 1,
            expandableForQuestion: ol.status !== 'covered',
            expandReason: ol.status !== 'covered' ? '提纲待展开' : undefined,
            questionHint: ol.status !== 'covered' ? `可围绕「${clipText(ol.text, 24)}」发起追问` : undefined,
          });
          nodeTokens.set(olId, extractSemanticTokens(ol.text));
          addEdge('node-topic', olId, 'topic_link', '提纲议题');
        });
      }
    }

    // 4.5) 计算节点体现/引用频次，划分非时间线(global)与时间线(timeline)泳道，并补全时间线线性主链
    const supportPartnerCount = new Map<string, Set<string>>();
    for (const e of edges) {
      if (e.relation === 'topic_link') continue;
      if (!supportPartnerCount.has(e.target)) supportPartnerCount.set(e.target, new Set());
      if (!supportPartnerCount.has(e.source)) supportPartnerCount.set(e.source, new Set());
      supportPartnerCount.get(e.target)!.add(e.source);
      if (e.relation === 'support_of' || e.relation === 'echo') {
        supportPartnerCount.get(e.source)!.add(e.target);
      }
    }

    for (const node of nodes) {
      const refCount = supportPartnerCount.get(node.id)?.size ?? 0;
      node.occurrenceCount = refCount;

      if (node.kind === 'topic' || node.kind === 'outline') {
        node.lane = 'global';
        node.isRecurring = node.kind === 'outline' && node.relation === 'conclusion';
        continue;
      }

      if (node.kind === 'viewpoint') {
        const isSummaryViewpoint = detectLogicRelation(node.title).relation === 'conclusion';
        if (refCount >= 2 || isSummaryViewpoint || node.evidenceMs <= 0) {
          node.lane = 'global';
          node.isRecurring = true;
        } else {
          node.lane = 'timeline';
          node.isRecurring = false;
        }
        continue;
      }

      node.lane = 'timeline';
      node.isRecurring = false;
    }

    // 5) AI 提问优先 1 对 1 最佳归属 + 结构性深挖兜底
    const MAX_QUESTION_NODES = 8;
    const activeQuestions = questions
      .filter((q) => q.status !== 'dismissed')
      .sort((a, b) => (a.isLatest === false ? 1 : 0) - (b.isLatest === false ? 1 : 0));
    const contentNodes = nodes.filter((n) => n.kind !== 'topic' && n.kind !== 'question');
    const nodePriority: Record<LogicGraphNodeKind, number> = {
      viewpoint: 0,
      story: 1,
      utterance: 2,
      outline: 3,
      support: 4,
      topic: 9,
      question: 9,
    };

    const aiAttachedNodeIds = new Set<string>();
    let addedQuestionCount = 0;

    for (const q of activeQuestions.slice(0, 6)) {
      const qTok = extractSemanticTokens(`${q.relatedTo} ${q.text}`);
      let bestTarget: LogicGraphNode | null = null;
      let bestScore = 0;

      for (const candidate of contentNodes) {
        const cTok = nodeTokens.get(candidate.id) ?? new Set();
        const score = tokenOverlapScore(cTok, qTok);
        if (score <= 0) continue;
        if (
          score > bestScore ||
          (score === bestScore &&
            bestTarget !== null &&
            ((nodePriority[candidate.kind] ?? 9) < (nodePriority[bestTarget.kind] ?? 9) ||
              ((nodePriority[candidate.kind] ?? 9) === (nodePriority[bestTarget.kind] ?? 9) &&
                candidate.evidenceMs < bestTarget.evidenceMs)))
        ) {
          bestScore = score;
          bestTarget = candidate;
        }
      }

      const qLabel = questionTypeLabel(q.type);
      const qNodeId = `qnode_ai_${q.id}`;

      if (bestTarget && bestScore >= 1) {
        bestTarget.expandableForQuestion = true;
        if (!bestTarget.matchedQuestionId) {
          bestTarget.matchedQuestionId = q.id;
          bestTarget.expandReason = 'AI 建议追问';
          bestTarget.questionHint = q.text;
          bestTarget.questionType = q.type;
          bestTarget.questionWhy = q.why;
          bestTarget.questionStatus = q.status;
        }

        const qEvMs =
          typeof q.evidenceMs === 'number' && q.evidenceMs > 0
            ? q.evidenceMs
            : bestTarget.evidenceMs > 0
              ? bestTarget.evidenceMs
              : typeof q.evidenceMs === 'number' && q.evidenceMs >= 0
                ? q.evidenceMs
                : 0;
        nodes.push({
          id: qNodeId,
          kind: 'question',
          relation: bestTarget.relation,
          relationLabel: qLabel,
          title: clipText(q.text, 44),
          detail: q.why ? `${q.text}（${q.why}）` : q.text,
          speakerId: bestTarget.speakerId,
          speakerName: bestTarget.speakerName,
          evidenceMs: qEvMs,
          tier: 3,
          lane: bestTarget.lane ?? 'timeline',
          expandableForQuestion: false,
          expandReason: qLabel,
          questionHint: q.text,
          questionType: q.type,
          questionWhy: q.why,
          questionStatus: q.status,
          matchedQuestionId: q.id,
          parentNodeId: bestTarget.id,
        });
        addEdge(bestTarget.id, qNodeId, 'question_suggest', '建议提问', true);
        aiAttachedNodeIds.add(bestTarget.id);
        addedQuestionCount += 1;
      } else {
        // 未匹配到具体分支的 AI 提问，直接吸附到真实中心主题节点 'node-topic'
        nodes.push({
          id: qNodeId,
          kind: 'question',
          relation: 'progression',
          relationLabel: qLabel,
          title: clipText(q.text, 44),
          detail: q.why ? `${q.text}（${q.why}）` : q.text,
          evidenceMs:
            typeof q.evidenceMs === 'number' && q.evidenceMs >= 0 ? q.evidenceMs : 0,
          tier: 2,
          lane: 'global',
          expandableForQuestion: false,
          expandReason: qLabel,
          questionHint: q.text,
          questionType: q.type,
          questionWhy: q.why,
          questionStatus: q.status,
          matchedQuestionId: q.id,
          parentNodeId: 'node-topic',
        });
        addEdge('node-topic', qNodeId, 'question_suggest', '建议提问', true);
        addedQuestionCount += 1;
      }
    }

    // 6) 为尚未挂载 AI 提问的内容节点补充克制的结构性深挖点
    const structuralCandidates: LogicGraphNode[] = [];
    for (const node of contentNodes) {
      if (aiAttachedNodeIds.has(node.id)) continue;

      if (node.kind === 'viewpoint' && !node.detail) {
        node.expandableForQuestion = true;
        node.expandReason = '论据待补充';
        node.questionHint = '该观点暂无具体案例或数据支撑，可追问实证细节';
      } else if (node.relation === 'contrast') {
        node.expandableForQuestion = true;
        node.expandReason = '转折深挖点';
        node.questionHint = '存在转折张力，可顺势追问原因、取舍或边界条件';
      } else if (node.relation === 'causal' && node.kind === 'utterance') {
        node.expandableForQuestion = true;
        node.expandReason = '因果延伸点';
        node.questionHint = '可追问该因果链背后的深层动因或后续影响';
      }

      if (node.expandableForQuestion && node.questionHint) {
        structuralCandidates.push(node);
      }
    }

    const remainQuota = Math.max(0, MAX_QUESTION_NODES - addedQuestionCount);
    structuralCandidates.sort((a, b) => a.evidenceMs - b.evidenceMs);
    for (const src of structuralCandidates.slice(0, remainQuota)) {
      const qNodeId = `qnode_${src.id}`;
      nodes.push({
        id: qNodeId,
        kind: 'question',
        relation: src.relation,
        relationLabel: src.expandReason || '提问建议',
        title: clipText(src.questionHint || '', 44),
        detail: src.questionHint,
        speakerId: src.speakerId,
        speakerName: src.speakerName,
        evidenceMs: src.evidenceMs,
        tier: 3,
        lane: src.lane ?? 'timeline',
        expandableForQuestion: false,
        expandReason: src.expandReason,
        questionHint: src.questionHint,
        parentNodeId: src.id,
      });
      addEdge(src.id, qNodeId, 'question_suggest', '建议提问', true);
    }
  }

  const expandableNodeIds = nodes
    .filter((n) => n.expandableForQuestion)
    .map((n) => n.id);

  return {
    rootTopic: clipText(rootTopic || '实时对话主题', 36),
    source: 'local',
    totalConnectors,
    connectorCounts,
    branches: branches.slice(0, 10),
    nodes,
    edges,
    expandableNodeIds,
  };
}

function findNearestUtteranceQuote(
  evidenceMs: number,
  utterances: LiveUtterance[]
): string | undefined {
  if (utterances.length === 0 || evidenceMs <= 0) return undefined;
  let best: LiveUtterance | null = null;
  let bestDist = 4001;
  for (const u of utterances) {
    if (evidenceMs >= u.startMs && evidenceMs <= u.endMs) {
      return u.text;
    }
    const dist =
      evidenceMs < u.startMs
        ? u.startMs - evidenceMs
        : evidenceMs > u.endMs
          ? evidenceMs - u.endMs
          : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = u;
    }
  }
  return best?.text;
}

function normalizeQuestionTextKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s，。？！、；：,.?!;:「」『』“”"'`（）()]+/g, '');
}

function buildLogicConnectionMapFromAi(
  aiMap: LiveAiLogicMap,
  utterances: LiveUtterance[],
  rootTopicFallback: string,
  questions: LiveQuestion[] = [],
  speakerLookup: Map<string, LiveSpeaker> = new Map(),
  allUtterances: LiveUtterance[] = utterances,
  filterSpeakerId?: string | null
): LogicConnectionMap | null {
  if (!aiMap || !Array.isArray(aiMap.nodes) || aiMap.nodes.length === 0) {
    return null;
  }

  const filteredRawNodes: LiveAiLogicNode[] = filterSpeakerId
    ? aiMap.nodes.filter(
        (n) =>
          resolveEvidenceSpeakerId(n.speakerId, n.evidenceMs, allUtterances) ===
          filterSpeakerId
      )
    : aiMap.nodes;

  if (filteredRawNodes.length === 0) {
    return null;
  }

  const presentRawIds = new Set(filteredRawNodes.map((n) => n.id));
  const rawNodeById = new Map<string, LiveAiLogicNode>();
  for (const n of filteredRawNodes) {
    rawNodeById.set(n.id, n);
  }

  const computeDepth = (rawId: string): number => {
    let d = 1;
    let cur = rawNodeById.get(rawId)?.parentId;
    const seen = new Set<string>([rawId]);
    while (cur && cur !== 'root' && cur !== 'node-topic' && presentRawIds.has(cur)) {
      if (seen.has(cur)) break;
      seen.add(cur);
      d += 1;
      cur = rawNodeById.get(cur)?.parentId;
      if (d >= 3) break;
    }
    return d;
  };

  const nodes: LogicGraphNode[] = [];
  const edges: LogicGraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const nodeTokens = new Map<string, Set<string>>();

  const addEdge = (
    source: string,
    target: string,
    relation: LogicGraphEdgeRelation,
    label: string,
    dashed = false
  ) => {
    if (source === target) return;
    const key = `${source}->${target}:${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({
      id: `e-${edges.length + 1}`,
      source,
      target,
      relation,
      label,
      dashed,
    });
  };

  const rootTitle = clipText(aiMap.rootTopic || rootTopicFallback || '实时对话主题', 36);
  nodes.push({
    id: 'node-topic',
    kind: 'topic',
    relation: 'outline',
    relationLabel: '核心主题',
    title: rootTitle,
    headline: rootTitle,
    evidenceMs: 0,
    tier: 0,
    lane: 'global',
    expandableForQuestion: false,
  });
  nodeTokens.set('node-topic', extractSemanticTokens(rootTitle));

  const connectorCounts = {
    causal: 0,
    contrast: 0,
    progression: 0,
    example: 0,
    conclusion: 0,
  };

  const countConnector = (rel: string) => {
    if (rel === 'causal') connectorCounts.causal += 1;
    else if (rel === 'contrast') connectorCounts.contrast += 1;
    else if (rel === 'progression') connectorCounts.progression += 1;
    else if (rel === 'example') connectorCounts.example += 1;
    else if (rel === 'conclusion') connectorCounts.conclusion += 1;
  };

  const contentNodes: LogicGraphNode[] = [];
  const aiAttachedNodeIds = new Set<string>();
  const attachedQuestionKeys = new Set<string>();

  for (const raw of filteredRawNodes) {
    const nodeId = `ai_${raw.id}`;
    const hasValidParent =
      Boolean(raw.parentId) &&
      raw.parentId !== 'root' &&
      raw.parentId !== 'node-topic' &&
      raw.parentId !== raw.id &&
      presentRawIds.has(raw.parentId!);
    const parentNodeId = hasValidParent ? `ai_${raw.parentId}` : 'node-topic';
    const tier = hasValidParent ? Math.min(3, computeDepth(raw.id)) : 1;

    const spkId = resolveEvidenceSpeakerId(raw.speakerId, raw.evidenceMs, allUtterances);
    const spkName = spkId ? speakerLookup.get(spkId)?.name : undefined;
    const rawQuote = findNearestUtteranceQuote(raw.evidenceMs, allUtterances);

    const graphNode: LogicGraphNode = {
      id: nodeId,
      kind: raw.kind === 'support' ? 'utterance' : raw.kind,
      relation: raw.relation,
      relationLabel: raw.relationLabel || '逻辑节点',
      title: raw.headline || raw.summary,
      headline: raw.headline || clipText(raw.summary, 24),
      summary: raw.summary || raw.headline,
      rawQuote,
      detail: raw.support || undefined,
      speakerId: spkId,
      speakerName: spkName,
      evidenceMs: raw.evidenceMs ?? 0,
      tier,
      lane: tier === 1 && (raw.isRecurring || raw.relation === 'conclusion') ? 'global' : 'timeline',
      isRecurring: Boolean(raw.isRecurring),
      parentNodeId,
      expandableForQuestion: Boolean(raw.questionHint),
      expandReason: raw.questionHint ? raw.questionReason || 'AI 建议追问' : undefined,
      questionHint: raw.questionHint,
    };

    nodes.push(graphNode);
    contentNodes.push(graphNode);
    nodeTokens.set(
      nodeId,
      extractSemanticTokens(`${raw.headline} ${raw.summary} ${raw.support ?? ''}`)
    );
    countConnector(raw.relation);

    if (parentNodeId === 'node-topic') {
      addEdge('node-topic', nodeId, 'topic_link', raw.relationLabel || '核心脉络');
    } else {
      const trunkRel: LogicGraphEdgeRelation =
        raw.relation === 'causal' ||
        raw.relation === 'contrast' ||
        raw.relation === 'progression' ||
        raw.relation === 'example' ||
        raw.relation === 'conclusion'
          ? raw.relation
          : 'progression';
      addEdge(
        parentNodeId,
        nodeId,
        trunkRel,
        raw.relationLabel || '逻辑延伸',
        trunkRel === 'contrast'
      );
    }

    if (raw.support && raw.kind === 'viewpoint') {
      const supId = `ai_sup_${raw.id}`;
      nodes.push({
        id: supId,
        kind: 'support',
        relation: 'example',
        relationLabel: '论据支撑',
        title: raw.support,
        headline: clipText(raw.support, 24),
        summary: raw.support,
        evidenceMs: raw.evidenceMs ?? 0,
        tier: 3,
        expandableForQuestion: false,
      });
      addEdge(nodeId, supId, 'support_of', '论据支撑');
    }

    if (raw.questionHint) {
      const qNodeId = `qnode_ai_lm_${raw.id}`;
      nodes.push({
        id: qNodeId,
        kind: 'question',
        relation: raw.relation,
        relationLabel: raw.questionReason || 'AI 建议追问',
        title: clipText(raw.questionHint, 44),
        detail: raw.questionHint,
        speakerId: spkId,
        speakerName: spkName,
        evidenceMs: raw.evidenceMs ?? 0,
        tier: 3,
        lane: graphNode.lane ?? 'timeline',
        expandableForQuestion: false,
        expandReason: raw.questionReason || 'AI 建议追问',
        questionHint: raw.questionHint,
        parentNodeId: nodeId,
      });
      addEdge(nodeId, qNodeId, 'question_suggest', '建议提问', true);
      aiAttachedNodeIds.add(nodeId);
      attachedQuestionKeys.add(normalizeQuestionTextKey(raw.questionHint));
    }
  }

  for (const e of aiMap.edges ?? []) {
    if (!presentRawIds.has(e.source) || !presentRawIds.has(e.target)) continue;
    const srcId = `ai_${e.source}`;
    const dstId = `ai_${e.target}`;
    addEdge(srcId, dstId, e.relation, e.label, Boolean(e.dashed));
    countConnector(e.relation);
  }

  // Fallback keyword scan only if AI nodes+edges didn't yield any connector counts
  const aiConnectorSum =
    connectorCounts.causal +
    connectorCounts.contrast +
    connectorCounts.progression +
    connectorCounts.example +
    connectorCounts.conclusion;
  if (aiConnectorSum === 0 && utterances.length > 0) {
    for (const u of utterances) {
      for (const group of LOGIC_CONNECTOR_GROUPS) {
        for (const kw of group.keywords) {
          if (u.text.includes(kw)) {
            connectorCounts[group.relation] += 1;
          }
        }
      }
    }
  }

  const totalConnectors =
    connectorCounts.causal +
    connectorCounts.contrast +
    connectorCounts.progression +
    connectorCounts.example +
    connectorCounts.conclusion;

  // Attach active LiveQuestions from snap.questions (deduped against inline AI hints)
  const activeQuestions = questions
    .filter((q) => q.status !== 'dismissed')
    .sort((a, b) => (a.isLatest === false ? 1 : 0) - (b.isLatest === false ? 1 : 0));

  for (const q of activeQuestions.slice(0, 6)) {
    const qKey = normalizeQuestionTextKey(q.text);
    if (qKey && attachedQuestionKeys.has(qKey)) continue;
    if (qKey) attachedQuestionKeys.add(qKey);

    const qTok = extractSemanticTokens(`${q.relatedTo} ${q.text}`);
    let bestTarget: LogicGraphNode | null = null;
    let bestScore = 0;

    for (const candidate of contentNodes) {
      const cTok = nodeTokens.get(candidate.id) ?? new Set();
      const score = tokenOverlapScore(cTok, qTok);
      if (score > bestScore) {
        bestScore = score;
        bestTarget = candidate;
      }
    }

    const qLabel = questionTypeLabel(q.type);
    const qNodeId = `qnode_ai_${q.id}`;
    const hostId = bestTarget && bestScore >= 1 ? bestTarget.id : 'node-topic';

    if (bestTarget && bestScore >= 1) {
      bestTarget.expandableForQuestion = true;
      if (!bestTarget.matchedQuestionId) {
        bestTarget.matchedQuestionId = q.id;
        bestTarget.expandReason = 'AI 建议追问';
        bestTarget.questionHint = q.text;
        bestTarget.questionType = q.type;
        bestTarget.questionWhy = q.why;
        bestTarget.questionStatus = q.status;
      }
    }

    const qEvMs =
      typeof q.evidenceMs === 'number' && q.evidenceMs > 0
        ? q.evidenceMs
        : bestTarget && bestTarget.evidenceMs > 0
          ? bestTarget.evidenceMs
          : typeof q.evidenceMs === 'number' && q.evidenceMs >= 0
            ? q.evidenceMs
            : 0;

    nodes.push({
      id: qNodeId,
      kind: 'question',
      relation: bestTarget ? bestTarget.relation : 'progression',
      relationLabel: qLabel,
      title: clipText(q.text, 44),
      detail: q.why ? `${q.text}（${q.why}）` : q.text,
      speakerId: bestTarget?.speakerId,
      speakerName: bestTarget?.speakerName,
      evidenceMs: qEvMs,
      tier: bestTarget ? 3 : 2,
      lane: bestTarget?.lane ?? 'global',
      expandableForQuestion: false,
      expandReason: qLabel,
      questionHint: q.text,
      questionType: q.type,
      questionWhy: q.why,
      questionStatus: q.status,
      matchedQuestionId: q.id,
      parentNodeId: hostId,
    });
    addEdge(hostId, qNodeId, 'question_suggest', '建议提问', true);
  }

  const branches: LogicMapBranch[] = contentNodes
    .filter((n) => n.parentNodeId === 'node-topic')
    .slice(0, 10)
    .map((n) => {
      const childItems: LogicMapChildNode[] = contentNodes
        .filter((c) => c.parentNodeId === n.id)
        .map((c) => ({
          id: c.id,
          relation: c.relation,
          relationLabel: c.relationLabel,
          text: c.summary || c.title,
          evidenceMs: c.evidenceMs,
        }));
      return {
        id: n.id,
        kind: n.kind === 'story' ? 'story' : n.kind === 'outline' ? 'outline' : n.kind === 'viewpoint' ? 'viewpoint' : 'utterance',
        relation: n.relation,
        relationLabel: n.relationLabel,
        title: n.headline || n.title,
        summary: n.summary,
        detail: n.detail,
        speakerId: n.speakerId,
        evidenceMs: n.evidenceMs,
        children: childItems,
      };
    });

  const expandableNodeIds = nodes
    .filter((n) => n.expandableForQuestion)
    .map((n) => n.id);

  return {
    rootTopic: rootTitle,
    source: 'ai',
    generatedAt: aiMap.generatedAt,
    engine: aiMap.engine,
    totalConnectors,
    connectorCounts,
    branches,
    nodes,
    edges,
    expandableNodeIds,
  };
}

export interface ExpressionStyleInput {
  utteranceCount: number;
  totalChars: number;
  overallCpm: number;
  paceStatus: SpeechPaceStats['paceStatus'];
  paceStdCpm: number;
  avgUtteranceChars: number;
  avgTurnDurationSec: number;
  turnSwitchCount: number;
  fillerPerMin: number;
  fillerCharRatioPct: number;
  hedgingCount: number;
  factMarkerCount: number;
  questionRatio: number;
  connectorCounts: LogicConnectionMap['connectorCounts'];
  viewpointCount: number;
  storyCount: number;
}

/**
 * 基于语速、口癖、逻辑连接、事实密度、问句比例与轮次节奏，生成多样化的表达风格结论。
 */
export function classifyExpressionStyle(input: ExpressionStyleInput): string {
  if (input.utteranceCount === 0) return '等待发言';

  const {
    utteranceCount,
    totalChars,
    overallCpm,
    paceStatus,
    avgUtteranceChars,
    avgTurnDurationSec,
    turnSwitchCount,
    fillerPerMin,
    fillerCharRatioPct,
    hedgingCount,
    factMarkerCount,
    questionRatio,
    connectorCounts,
    viewpointCount,
    storyCount,
  } = input;

  const scores: Array<{ label: string; score: number }> = [];
  const factPer100 = totalChars > 0 ? (factMarkerCount / totalChars) * 100 : 0;
  const totalLogic =
    connectorCounts.causal +
    connectorCounts.contrast +
    connectorCounts.progression +
    connectorCounts.example +
    connectorCounts.conclusion;

  if (utteranceCount >= 2 && questionRatio >= 0.34) {
    scores.push({ label: '提问引导互动型', score: 78 + questionRatio * 30 });
  }
  if (
    turnSwitchCount >= Math.max(2, Math.floor(utteranceCount * 0.45)) &&
    avgTurnDurationSec > 0 &&
    avgTurnDurationSec <= 8 &&
    avgUtteranceChars <= 26
  ) {
    scores.push({ label: '高频接话快节奏', score: 82 });
  }
  if (connectorCounts.contrast >= 2 || (connectorCounts.contrast >= 1 && connectorCounts.contrast >= connectorCounts.causal && totalLogic <= 4)) {
    scores.push({ label: '思辨转折剖析型', score: 72 + connectorCounts.contrast * 6 });
  }
  if (connectorCounts.causal + connectorCounts.progression >= 2) {
    scores.push({
      label: '因果推演逻辑派',
      score: 70 + (connectorCounts.causal + connectorCounts.progression) * 5,
    });
  }
  if (connectorCounts.example >= 2 || (storyCount >= 1 && avgUtteranceChars >= 22)) {
    scores.push({ label: '案例故事驱动型', score: 68 + connectorCounts.example * 6 + storyCount * 8 });
  }
  if (factMarkerCount >= 3 || (factMarkerCount >= 2 && factPer100 >= 2.2)) {
    scores.push({ label: '数据实证务实派', score: 70 + Math.min(20, factMarkerCount * 4) });
  }
  if (connectorCounts.conclusion >= 2 || (viewpointCount >= 2 && avgUtteranceChars <= 34)) {
    scores.push({ label: '观点鲜明结论派', score: 68 + connectorCounts.conclusion * 6 + viewpointCount * 5 });
  }
  if (overallCpm >= 280 || paceStatus === 'fast') {
    scores.push({
      label: fillerPerMin < 3.5 ? '犀利快语干练派' : '高能紧凑输出型',
      score: 66 + Math.min(18, Math.max(0, overallCpm - 260) * 0.25),
    });
  }
  if (overallCpm > 0 && (overallCpm <= 160 || paceStatus === 'slow')) {
    scores.push({
      label: fillerPerMin < 3 ? '从容沉稳讲解派' : '舒缓娓娓道来型',
      score: 65 + Math.min(16, Math.max(0, 175 - overallCpm) * 0.25),
    });
  }
  if (hedgingCount >= 2 && hedgingCount >= Math.max(2, Math.floor(utteranceCount * 0.4))) {
    scores.push({ label: '温和商榷探讨型', score: 66 + hedgingCount * 4 });
  }
  if (fillerPerMin >= 4.5 || fillerCharRatioPct >= 8) {
    scores.push({ label: '随性口语聊天派', score: 67 + Math.min(16, fillerPerMin * 1.5) });
  }
  if (avgTurnDurationSec >= 18) {
    scores.push({ label: '长段落深度阐述', score: 64 + Math.min(18, (avgTurnDurationSec - 16) * 1.2) });
  }
  if (utteranceCount >= 2 && fillerPerMin <= 1.5 && avgUtteranceChars <= 28 && overallCpm >= 165) {
    scores.push({ label: '精炼干练直给派', score: 63 });
  }

  if (scores.length === 0) {
    return '平稳叙事节奏';
  }
  scores.sort((a, b) => b.score - a.score);
  return scores[0].label;
}

/**
 * 基于实时录制快照计算发言习惯、语速、口语词与逻辑连接导图。
 */
export function computeLiveSpeechAnalytics(
  snap: Pick<
    LiveSessionSnapshot,
    | 'utterances'
    | 'speakers'
    | 'profile'
    | 'keyPoints'
    | 'outline'
    | 'elapsedMs'
    | 'title'
    | 'prep'
  > & {
    questions?: LiveQuestion[];
    turnSummaries?: LiveTurnSummary[];
    aiLogicMap?: LiveAiLogicMap | null;
  },
  filterSpeakerId?: string | null
): LiveSpeechAnalyticsResult {
  const allUtterances = snap.utterances;
  const utterances = filterSpeakerId
    ? allUtterances.filter((u) => u.speakerId === filterSpeakerId)
    : allUtterances;
  const turnSummaries = filterSpeakerId
    ? (snap.turnSummaries ?? []).filter((ts) => ts.speakerId === filterSpeakerId)
    : (snap.turnSummaries ?? []);

  const speakerLookup = new Map<string, LiveSpeaker>();
  for (const s of snap.speakers) {
    speakerLookup.set(s.id, s);
  }

  // Per-speaker accumulators (always computed over allUtterances for share%)
  const spkAcc = new Map<
    string,
    { chars: number; activeMs: number; count: number; fillerCount: number }
  >();
  for (const s of snap.speakers) {
    spkAcc.set(s.id, { chars: 0, activeMs: 0, count: 0, fillerCount: 0 });
  }
  let allTotalChars = 0;
  for (const u of allUtterances) {
    const chars = countSpokenUnits(u.text);
    const dur = Math.max(400, u.endMs - u.startMs);
    const fCount = scanFillersInText(u.text).reduce((acc, h) => acc + h.count, 0);
    allTotalChars += chars;
    const prev = spkAcc.get(u.speakerId) ?? { chars: 0, activeMs: 0, count: 0, fillerCount: 0 };
    spkAcc.set(u.speakerId, {
      chars: prev.chars + chars,
      activeMs: prev.activeMs + dur,
      count: prev.count + 1,
      fillerCount: prev.fillerCount + fCount,
    });
  }

  const speakers: SpeakerSpeechSummary[] = Array.from(spkAcc.entries()).map(([id, acc]) => {
    const meta = speakerLookup.get(id);
    const activeMin = acc.activeMs / 60000;
    return {
      speakerId: id,
      name: meta?.name ?? '发言人',
      role: meta?.role ?? 'counterpart',
      utteranceCount: acc.count,
      charCount: acc.chars,
      activeMs: acc.activeMs,
      sharePct: allTotalChars > 0 ? Math.round((acc.chars / allTotalChars) * 100) : 0,
      avgCpm: activeMin > 0 ? Math.round(acc.chars / activeMin) : 0,
      fillerCount: acc.fillerCount,
      fillerPerMin: activeMin > 0 ? Number((acc.fillerCount / activeMin).toFixed(1)) : 0,
    };
  });

  // Filtered analytics
  let totalChars = 0;
  let activeMs = 0;
  let fillerCountTotal = 0;
  let fillerCharsTotal = 0;
  let factMarkerCount = 0;
  const byCategory: Record<OralFillerCategory, number> = {
    pure_filler: 0,
    starter_crutch: 0,
    hedging_tail: 0,
  };
  const wordAgg = new Map<string, OralFillerWordStat>();
  const trendPoints: PaceTrendPoint[] = [];
  const uttCpms: number[] = [];

  for (const u of utterances) {
    const chars = countSpokenUnits(u.text);
    const durMs = Math.max(400, u.endMs - u.startMs);
    const cpm = Math.min(480, Math.round((chars / durMs) * 60000));
    totalChars += chars;
    activeMs += durMs;
    if (chars >= 4) {
      uttCpms.push(cpm);
    }

    const hits = scanFillersInText(u.text);
    let uttFillers = 0;
    let uttFillerChars = 0;
    for (const h of hits) {
      uttFillers += h.count;
      uttFillerChars += h.count * h.def.word.length;
      byCategory[h.def.category] += h.count;

      const existing = wordAgg.get(h.def.word);
      if (existing) {
        existing.count += h.count;
        existing.latestMs = Math.max(existing.latestMs, u.startMs);
      } else {
        wordAgg.set(h.def.word, {
          word: h.def.word,
          category: h.def.category,
          categoryLabel: h.def.categoryLabel,
          count: h.count,
          perMin: 0,
          firstMs: u.startMs,
          latestMs: u.startMs,
        });
      }
    }
    fillerCountTotal += uttFillers;
    fillerCharsTotal += uttFillerChars;

    const facts = u.text.match(FACT_MARKER_RE);
    const factCount = facts ? facts.length : 0;
    factMarkerCount += factCount;

    const effectiveRatio = chars > 0 ? Math.max(0, (chars - uttFillerChars) / chars) : 0;
    const logicHit = detectLogicRelation(u.text).relation ? 12 : 0;
    const uttDensity = clampScore(effectiveRatio * 68 + Math.min(20, factCount * 10) + logicHit);

    trendPoints.push({
      id: u.id,
      timeMs: u.startMs,
      cpm,
      speakerId: u.speakerId,
      chars,
      densityScore: uttDensity,
      fillerCount: uttFillers,
    });
  }

  const activeMin = activeMs / 60000;
  const overallCpm = activeMin > 0 ? Math.round(totalChars / activeMin) : 0;

  // Recent 3 utterances CPM
  const recentSlice = utterances.slice(-3);
  const recentChars = recentSlice.reduce((s, u) => s + countSpokenUnits(u.text), 0);
  const recentMs = recentSlice.reduce((s, u) => s + Math.max(400, u.endMs - u.startMs), 0);
  const recentCpm = recentMs > 0 ? Math.round((recentChars / recentMs) * 60000) : 0;

  const paceStatus: SpeechPaceStats['paceStatus'] =
    utterances.length === 0
      ? 'idle'
      : overallCpm < 140
        ? 'slow'
        : overallCpm > 300
          ? 'fast'
          : 'moderate';
  const paceLabel =
    paceStatus === 'idle'
      ? '等待发言'
      : paceStatus === 'slow'
        ? '语速偏慢'
        : paceStatus === 'fast'
          ? '语速偏快'
          : '语速适中';

  let paceStdCpm = 0;
  if (uttCpms.length >= 2) {
    const mean = uttCpms.reduce((a, b) => a + b, 0) / uttCpms.length;
    const variance =
      uttCpms.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / uttCpms.length;
    paceStdCpm = Math.round(Math.sqrt(variance));
  }

  const topWords = Array.from(wordAgg.values())
    .map((item) => ({
      ...item,
      perMin: activeMin > 0 ? Number((item.count / activeMin).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const fillerPerMin = activeMin > 0 ? Number((fillerCountTotal / activeMin).toFixed(1)) : 0;
  const charRatioPct =
    totalChars > 0 ? Number(Math.min(100, (fillerCharsTotal / totalChars) * 100).toFixed(1)) : 0;

  const effectiveRatioPct =
    totalChars > 0
      ? Math.max(0, Math.round(((totalChars - fillerCharsTotal) / totalChars) * 100))
      : 0;

  const effectiveProfile: LiveProfile = filterSpeakerId
    ? {
        ...snap.profile,
        background: snap.profile.background.filter(
          (b) =>
            resolveEvidenceSpeakerId(b.speakerId, b.evidenceMs, allUtterances) ===
            filterSpeakerId
        ),
        stories: snap.profile.stories.filter(
          (s) =>
            resolveEvidenceSpeakerId(s.speakerId, s.evidenceMs, allUtterances) ===
            filterSpeakerId
        ),
        viewpoints: snap.profile.viewpoints.filter(
          (v) =>
            resolveEvidenceSpeakerId(v.speakerId, v.evidenceMs, allUtterances) ===
            filterSpeakerId
        ),
      }
    : snap.profile;

  const substantivePointsCount =
    effectiveProfile.viewpoints.length +
    effectiveProfile.stories.length +
    snap.keyPoints.length;
  const pointsPerMin =
    activeMin > 0 ? Number(((substantivePointsCount + factMarkerCount) / activeMin).toFixed(1)) : 0;

  const rootTopicTitle = snap.title || snap.prep?.topic || '当前录制主题';
  const aiBuiltMap = snap.aiLogicMap?.nodes?.length
    ? buildLogicConnectionMapFromAi(
        snap.aiLogicMap,
        utterances,
        rootTopicTitle,
        snap.questions ?? [],
        speakerLookup,
        allUtterances,
        filterSpeakerId
      )
    : null;

  const logicMap =
    aiBuiltMap ??
    buildLogicConnectionMap(
      utterances,
      effectiveProfile,
      snap.keyPoints,
      snap.outline,
      rootTopicTitle,
      snap.questions ?? [],
      speakerLookup,
      turnSummaries,
      allUtterances
    );

  const densityScore =
    utterances.length === 0
      ? 0
      : clampScore(
          effectiveRatioPct * 0.62 +
            Math.min(20, factMarkerCount * 3 + substantivePointsCount * 4) +
            Math.min(18, logicMap.totalConnectors * 3)
        );
  const densityLevel: InfoDensityStats['level'] =
    utterances.length === 0
      ? 'idle'
      : densityScore >= 75
        ? 'high'
        : densityScore >= 50
          ? 'medium'
          : 'low';
  const densityLabel =
    densityLevel === 'idle'
      ? '待分析'
      : densityLevel === 'high'
        ? '高信息密度'
        : densityLevel === 'medium'
          ? '信息密度适中'
          : '口语冗余偏高';

  // Turn structure & habits (按全量发言流的发言人切换或 >6s 停顿切分真实轮次，再按筛选发言人汇总)
  let turnSwitchCount = 0;
  const allTurnSegments: Array<{ speakerId: string; durationMs: number }> = [];
  let curSpeaker: string | null = null;
  let curTurnStart = 0;
  let curTurnEnd = 0;
  let prevUttEnd = 0;
  for (const u of allUtterances) {
    const gap = curSpeaker !== null ? Math.max(0, u.startMs - prevUttEnd) : 0;
    if (curSpeaker === null) {
      curSpeaker = u.speakerId;
      curTurnStart = u.startMs;
      curTurnEnd = u.endMs;
    } else if (u.speakerId === curSpeaker && gap <= 6000) {
      curTurnEnd = Math.max(curTurnEnd, u.endMs);
    } else {
      allTurnSegments.push({
        speakerId: curSpeaker,
        durationMs: Math.max(400, curTurnEnd - curTurnStart),
      });
      if (u.speakerId !== curSpeaker) {
        turnSwitchCount += 1;
      }
      curSpeaker = u.speakerId;
      curTurnStart = u.startMs;
      curTurnEnd = u.endMs;
    }
    prevUttEnd = u.endMs;
  }
  if (curSpeaker !== null) {
    allTurnSegments.push({
      speakerId: curSpeaker,
      durationMs: Math.max(400, curTurnEnd - curTurnStart),
    });
  }

  const mergedTurnsMs = (
    filterSpeakerId
      ? allTurnSegments.filter((seg) => seg.speakerId === filterSpeakerId)
      : allTurnSegments
  ).map((seg) => seg.durationMs);

  const avgUtteranceChars =
    utterances.length > 0 ? Math.round(totalChars / utterances.length) : 0;
  const avgTurnDurationSec =
    mergedTurnsMs.length > 0
      ? Number(
          (mergedTurnsMs.reduce((a, b) => a + b, 0) / mergedTurnsMs.length / 1000).toFixed(1)
        )
      : 0;
  const maxTurnDurationSec =
    mergedTurnsMs.length > 0
      ? Number((Math.max(...mergedTurnsMs) / 1000).toFixed(1))
      : 0;

  const questionUttCount = utterances.filter((u) =>
    /[?？]$|(?:吗|呢|怎么看|觉得|为什么|如何|是不是|对不对)[?？]?$/.test(u.text.trim())
  ).length;
  const questionRatio = utterances.length > 0 ? questionUttCount / utterances.length : 0;

  const dominantPattern = classifyExpressionStyle({
    utteranceCount: utterances.length,
    totalChars,
    overallCpm,
    paceStatus,
    paceStdCpm,
    avgUtteranceChars,
    avgTurnDurationSec,
    turnSwitchCount: filterSpeakerId ? mergedTurnsMs.length : turnSwitchCount,
    fillerPerMin,
    fillerCharRatioPct: charRatioPct,
    hedgingCount: byCategory.hedging_tail,
    factMarkerCount,
    questionRatio,
    connectorCounts: logicMap.connectorCounts,
    viewpointCount: effectiveProfile.viewpoints.length,
    storyCount: effectiveProfile.stories.length,
  });

  const fluencyScore = utterances.length === 0 ? 0 : clampScore(95 - fillerPerMin * 5.5);
  const paceStabilityScore =
    utterances.length === 0
      ? 0
      : clampScore(
          92 - paceStdCpm * 0.45 - (paceStatus === 'moderate' ? 0 : 12)
        );
  const concisenessScore =
    utterances.length === 0 ? 0 : clampScore(100 - charRatioPct * 3.2);
  const logicStructureScore =
    utterances.length === 0
      ? 0
      : clampScore(45 + logicMap.totalConnectors * 8 + effectiveProfile.viewpoints.length * 7);

  const dimensions: HabitDimension[] = [
    { key: 'fluency', label: '流畅度', score: fluencyScore },
    { key: 'paceStability', label: '语速稳健', score: paceStabilityScore },
    { key: 'conciseness', label: '语言精炼', score: concisenessScore },
    { key: 'logicStructure', label: '逻辑结构', score: logicStructureScore },
  ];

  const tags: HabitTag[] = [];
  if (utterances.length > 0) {
    if (paceStatus === 'moderate') {
      tags.push({
        label: `语速适中 (${overallCpm} 字/分)`,
        tone: 'good',
        detail: '处于 140–300 字/分舒适区间，听感清晰',
      });
    } else if (paceStatus === 'fast') {
      tags.push({
        label: `语速偏快 (${overallCpm} 字/分)`,
        tone: 'warn',
        detail: '建议在核心观点处适当放慢或增加短停顿',
      });
    } else if (paceStatus === 'slow') {
      tags.push({
        label: `语速偏慢 (${overallCpm} 字/分)`,
        tone: 'info',
        detail: '节奏偏舒缓，适合解释复杂概念',
      });
    }

    if (topWords.length > 0 && fillerPerMin >= 4) {
      tags.push({
        label: `高频口语词「${topWords[0].word}」`,
        tone: 'warn',
        detail: `已出现 ${topWords[0].count} 次（约 ${fillerPerMin} 次/分）`,
      });
    } else if (fillerCountTotal <= 2 && activeMin >= 0.3) {
      tags.push({
        label: '表达干练少口癖',
        tone: 'good',
        detail: '几乎无冗余口语连接词',
      });
    }

    if (logicMap.totalConnectors >= 3) {
      tags.push({
        label: `逻辑连接丰富 (${logicMap.totalConnectors} 处)`,
        tone: 'good',
        detail: '善用因果、转折或递进词组织表达',
      });
    }

    if (avgTurnDurationSec >= 20) {
      tags.push({
        label: `单轮输出较长 (${avgTurnDurationSec}s)`,
        tone: 'info',
        detail: '适合做阶段性要点小结',
      });
    }
  }

  return {
    totalChars,
    activeMs,
    utteranceCount: utterances.length,
    speakers,
    pace: {
      overallCpm,
      recentCpm,
      paceStatus,
      paceLabel,
      paceStdCpm,
      trendPoints: trendPoints.slice(-20),
    },
    fillers: {
      totalCount: fillerCountTotal,
      perMin: fillerPerMin,
      charRatioPct,
      byCategory,
      topWords,
    },
    density: {
      score: densityScore,
      level: densityLevel,
      levelLabel: densityLabel,
      effectiveRatioPct,
      substantivePointsCount,
      pointsPerMin,
      factMarkerCount,
    },
    habits: {
      avgUtteranceChars,
      avgTurnDurationSec,
      maxTurnDurationSec,
      turnSwitchCount,
      dominantPattern,
      dimensions,
      tags,
    },
    logicMap,
  };
}

// ---------------- 播客模式：当前发言人连续/累计计时与大纲完成度 ----------------

export interface SpeakerTimingEntry {
  speakerId: string;
  speakerName: string;
  role: LiveSpeaker['role'];
  cumulativeMs: number;
  sharePct: number;
  utteranceCount: number;
}

export interface CurrentSpeakerTimingResult {
  currentSpeakerId: string | null;
  currentSpeakerName: string;
  currentSpeakerRole: LiveSpeaker['role'] | null;
  continuousMs: number;
  cumulativeMs: number;
  isLongTurn: boolean;
  totalActiveMs: number;
  speakers: SpeakerTimingEntry[];
}

export interface OutlineProgressSummary {
  total: number;
  coveredCount: number;
  partialCount: number;
  notStartedCount: number;
  completionPct: number;
}

export function computeOutlineProgress(outline: LiveOutlineItem[]): OutlineProgressSummary {
  const total = outline.length;
  if (total === 0) {
    return { total: 0, coveredCount: 0, partialCount: 0, notStartedCount: 0, completionPct: 0 };
  }
  let coveredCount = 0;
  let partialCount = 0;
  let notStartedCount = 0;
  for (const item of outline) {
    if (item.status === 'covered') coveredCount += 1;
    else if (item.status === 'partial') partialCount += 1;
    else notStartedCount += 1;
  }
  const completionPct = Math.round(((coveredCount + partialCount * 0.5) / total) * 100);
  return { total, coveredCount, partialCount, notStartedCount, completionPct };
}

function isBriefBackchannelUtterance(utt: {
  text?: string;
  startMs?: number;
  endMs?: number;
}): boolean {
  const dur = Math.max(0, (utt.endMs || 0) - (utt.startMs || 0));
  const cleanLen = (utt.text || '').replace(
    /[\s，。！？、,.!?；;：“”"''（）()【】\[\]…—\-]/g,
    ''
  ).length;
  return (dur <= 3500 && cleanLen <= 15) || (dur <= 2200 && cleanLen <= 20);
}

export function computeCurrentSpeakerTiming(
  snap: LiveSessionSnapshot,
  options?: {
    dominantChannel?: number | null;
    nowElapsedMs?: number;
  }
): CurrentSpeakerTimingResult {
  const utterances = snap.utterances ?? [];
  const speakerById = new Map(snap.speakers.map((s) => [s.id, s]));
  const statsById = new Map<string, { ms: number; count: number }>();

  for (const sp of snap.speakers) {
    statsById.set(sp.id, { ms: 0, count: 0 });
  }

  for (const utt of utterances) {
    const dur = Math.max(400, (utt.endMs || 0) - (utt.startMs || 0));
    const prev = statsById.get(utt.speakerId) ?? { ms: 0, count: 0 };
    prev.ms += dur;
    prev.count += 1;
    statsById.set(utt.speakerId, prev);
  }

  const activePartials =
    Array.isArray(snap.partials) && snap.partials.length > 0
      ? snap.partials
      : snap.partial
        ? [snap.partial]
        : [];
  const primaryPartial = activePartials[activePartials.length - 1] ?? snap.partial;

  // 从已定稿序列中识别最近的主导发言人（忽略末尾 1~2 句其他人的短暂回应/插话）
  let recentDominantSpeakerId: string | null = null;
  let recentDominantEndMs = 0;
  if (utterances.length > 0) {
    let idx = utterances.length - 1;
    let skippedBriefMs = 0;
    while (idx > 0 && isBriefBackchannelUtterance(utterances[idx])) {
      const dur = Math.max(0, (utterances[idx].endMs || 0) - (utterances[idx].startMs || 0));
      if (skippedBriefMs + dur > 4500) break;
      skippedBriefMs += dur;
      idx -= 1;
    }
    const candidate = utterances[idx];
    // 若跨过了短暂回应，仅当前一位主讲人确实处于持续/实质性发言中才保留为当前主讲人
    if (idx < utterances.length - 1) {
      const latestEndMs = utterances[utterances.length - 1].endMs || 0;
      const candidateDur = Math.max(0, (candidate.endMs || 0) - (candidate.startMs || 0));
      const hasPrevSame = idx > 0 && utterances[idx - 1].speakerId === candidate.speakerId;
      if (
        latestEndMs - (candidate.endMs || 0) <= 7000 &&
        (!isBriefBackchannelUtterance(candidate) || candidateDur >= 3500 || hasPrevSame)
      ) {
        recentDominantSpeakerId = candidate.speakerId;
        recentDominantEndMs = candidate.endMs || 0;
      } else {
        recentDominantSpeakerId = utterances[utterances.length - 1].speakerId;
        recentDominantEndMs = utterances[utterances.length - 1].endMs || 0;
      }
    } else {
      recentDominantSpeakerId = candidate.speakerId;
      recentDominantEndMs = candidate.endMs || 0;
    }
  }

  // 解析当前发言人：优先硬件主导通道映射 -> partial -> 末句主导发言人
  // 当已有近期主讲人且新通道/新 partial 仅处于短暂回应时，不打断当前发言人归属
  const liveNowMs = Math.max(snap.elapsedMs || 0, options?.nowElapsedMs ?? 0);
  let dominantChannelSpeakerId: string | null = null;
  if (typeof options?.dominantChannel === 'number' && snap.trackMappings) {
    const mapped = snap.trackMappings.find(
      (tm) => tm.enabled && tm.channelIndex === options.dominantChannel
    );
    if (mapped?.speakerId) {
      dominantChannelSpeakerId = mapped.speakerId;
    }
  }

  const isSubstantivePartial = (speakerId: string): boolean => {
    const p = activePartials.find((item) => item.speakerId === speakerId);
    if (!p) return false;
    return !isBriefBackchannelUtterance({
      text: p.text,
      startMs: p.startMs,
      endMs: Math.max(p.endMs || 0, liveNowMs),
    });
  };

  let currentSpeakerId: string | null = null;
  if (dominantChannelSpeakerId) {
    if (
      recentDominantSpeakerId &&
      dominantChannelSpeakerId !== recentDominantSpeakerId &&
      liveNowMs - recentDominantEndMs <= 7000 &&
      !isSubstantivePartial(dominantChannelSpeakerId)
    ) {
      currentSpeakerId = recentDominantSpeakerId;
    } else {
      currentSpeakerId = dominantChannelSpeakerId;
    }
  }

  if (!currentSpeakerId && primaryPartial?.speakerId) {
    if (
      recentDominantSpeakerId &&
      primaryPartial.speakerId !== recentDominantSpeakerId &&
      liveNowMs - recentDominantEndMs <= 7000 &&
      !isSubstantivePartial(primaryPartial.speakerId)
    ) {
      currentSpeakerId = recentDominantSpeakerId;
    } else {
      currentSpeakerId = primaryPartial.speakerId;
    }
  }
  if (!currentSpeakerId && recentDominantSpeakerId) {
    currentSpeakerId = recentDominantSpeakerId;
  }
  if (!currentSpeakerId && snap.speakers.length > 0) {
    currentSpeakerId = snap.speakers[0].id;
  }

  // 计算连续发言时间（向前合并同发言人片段，且允许跳过中间穿插的短暂回应）
  let continuousMs = 0;
  if (currentSpeakerId) {
    let anchorIdx = -1;
    let tailBriefMs = 0;
    for (let i = utterances.length - 1; i >= 0; i -= 1) {
      const u = utterances[i];
      if (u.speakerId === currentSpeakerId) {
        anchorIdx = i;
        break;
      }
      if (!isBriefBackchannelUtterance(u)) break;
      tailBriefMs += Math.max(0, (u.endMs || 0) - (u.startMs || 0));
      if (tailBriefMs > 4500) break;
    }

    const matchingPartial = activePartials.find((p) => p.speakerId === currentSpeakerId);
    if (anchorIdx >= 0) {
      const anchorUtt = utterances[anchorIdx];
      let blockStart = anchorUtt.startMs;
      const blockEnd = anchorUtt.endMs;
      let bridgedBriefMs = 0;
      let passedBrief = false;
      for (let i = anchorIdx - 1; i >= 0; i -= 1) {
        const cur = utterances[i];
        if (cur.speakerId === currentSpeakerId) {
          const gap = blockStart - cur.endMs;
          const maxGap = passedBrief ? 6500 : 4000;
          if (gap > maxGap) break;
          blockStart = Math.min(blockStart, cur.startMs);
          passedBrief = false;
        } else if (isBriefBackchannelUtterance(cur)) {
          const briefDur = Math.max(0, (cur.endMs || 0) - (cur.startMs || 0));
          if (bridgedBriefMs + briefDur > 5000) break;
          bridgedBriefMs += briefDur;
          passedBrief = true;
        } else {
          break;
        }
      }
      const ongoingExtra =
        snap.phase === 'recording' && liveNowMs > blockEnd && liveNowMs - blockEnd <= 6000
          ? liveNowMs - blockEnd
          : 0;
      continuousMs = Math.max(0, blockEnd - blockStart + ongoingExtra);
    } else if (matchingPartial) {
      const pStart = matchingPartial.startMs || liveNowMs;
      const pEnd = Math.max(matchingPartial.endMs || pStart, liveNowMs);
      continuousMs = Math.max(0, pEnd - pStart);
    }
  }

  let totalActiveMs = 0;
  for (const val of statsById.values()) {
    totalActiveMs += val.ms;
  }

  const speakers: SpeakerTimingEntry[] = Array.from(statsById.entries())
    .map(([id, st]) => {
      const sp = speakerById.get(id);
      return {
        speakerId: id,
        speakerName: sp?.name || id,
        role: sp?.role ?? 'counterpart',
        cumulativeMs: st.ms,
        sharePct: totalActiveMs > 0 ? Math.round((st.ms / totalActiveMs) * 100) : 0,
        utteranceCount: st.count,
      };
    })
    .sort((a, b) => b.cumulativeMs - a.cumulativeMs);

  const curSp = currentSpeakerId ? speakerById.get(currentSpeakerId) : undefined;
  const curStats = currentSpeakerId ? statsById.get(currentSpeakerId) : undefined;
  const cumulativeMs = curStats?.ms ?? 0;

  return {
    currentSpeakerId,
    currentSpeakerName: curSp?.name || (currentSpeakerId ?? '待识别'),
    currentSpeakerRole: curSp?.role ?? null,
    continuousMs,
    cumulativeMs,
    isLongTurn: continuousMs >= 180_000,
    totalActiveMs,
    speakers,
  };
}

// ---------------- 演讲模式：演讲习惯总结与教练建议 ----------------

export interface SpeechCoachAdviceItem {
  id: string;
  area: string;
  priority: 'high' | 'medium' | 'low';
  observation: string;
  action: string;
  drill: string;
}

export interface SpeechCoachReport {
  summary: string;
  strengths: string[];
  coachingAdvice: SpeechCoachAdviceItem[];
}

export function computeSpeechCoachReport(
  analytics: LiveSpeechAnalyticsResult,
  snap: LiveSessionSnapshot
): SpeechCoachReport {
  if (analytics.utteranceCount === 0) {
    return {
      summary: '开始演讲后，将实时总结您的语速节奏、口语词习惯与结构表达，并生成针对性教练建议。',
      strengths: [],
      coachingAdvice: [],
    };
  }

  const strengths: string[] = [];
  const advice: SpeechCoachAdviceItem[] = [];

  // 1. 语速与停顿节奏
  const { overallCpm, paceStatus, paceStdCpm } = analytics.pace;
  if (paceStatus === 'moderate' && paceStdCpm <= 45) {
    strengths.push(`语速稳健（${overallCpm} 字/分），节奏张弛有度`);
  } else if (paceStatus === 'fast') {
    advice.push({
      id: 'pace_fast',
      area: '语速控制',
      priority: overallCpm >= 330 ? 'high' : 'medium',
      observation: `当前平均语速 ${overallCpm} 字/分，偏快容易让听众来不及消化重点。`,
      action: '在核心结论与转折词前刻意停顿 0.8~1 秒，给听众留出吸收窗口。',
      drill: '每讲完一个完整论点后默数“1-2”，再开启下一句。',
    });
  } else if (paceStatus === 'slow') {
    advice.push({
      id: 'pace_slow',
      area: '节奏紧凑度',
      priority: 'low',
      observation: `当前语速约 ${overallCpm} 字/分，整体偏舒缓。`,
      action: '在背景铺垫与过渡段可适当加快推进，将慢速留给最核心的金句结论。',
      drill: '用“结论先行 + 1-2 个案例”替代长时间平铺直叙。',
    });
  }
  if (paceStdCpm > 55 && analytics.pace.trendPoints.length >= 4) {
    advice.push({
      id: 'pace_variance',
      area: '语速稳定性',
      priority: 'medium',
      observation: `语速波动标准差达 ${paceStdCpm} 字/分，部分段落忽快忽慢。`,
      action: '遇到复杂概念时先给出一句短定义，再展开解释，避免临时组织语言导致加速或卡顿。',
      drill: '用“核心是……具体分两点……”作为稳速锚点。',
    });
  }

  // 2. 口语冗余词
  const { perMin, topWords, charRatioPct } = analytics.fillers;
  if (perMin < 2 && analytics.activeMs >= 20_000) {
    strengths.push(`表达干净利落（口语词仅 ${perMin} 次/分）`);
  } else if (perMin >= 3.5 || charRatioPct >= 6) {
    const topHint = topWords.length > 0 ? `「${topWords[0].word}」(${topWords[0].count}次)` : '口语连接词';
    advice.push({
      id: 'filler_control',
      area: '口语词控制',
      priority: perMin >= 6 ? 'high' : 'medium',
      observation: `口语冗余词频率约 ${perMin} 次/分，最高频为 ${topHint}。`,
      action: '当需要思考下一句时，用闭嘴静默 0.5 秒替代“就是/然后/那个”填充空白。',
      drill: '接下来 2 分钟内，有意识地把每次“然后”替换为短停顿。',
    });
  }

  // 3. 逻辑衔接与结构
  const { totalConnectors } = analytics.logicMap;
  if (totalConnectors >= 3) {
    strengths.push(`逻辑脉络清晰（使用 ${totalConnectors} 处因果/转折/递进连接）`);
  } else if (analytics.utteranceCount >= 4) {
    advice.push({
      id: 'logic_structure',
      area: '逻辑骨架',
      priority: 'medium',
      observation: '显性逻辑连接词较少，思维导图分支间可能显得偏平铺。',
      action: '多使用“核心原因在于… / 但现实是… / 因此下一步…”串联论点。',
      drill: '每阐述一个观点，明确补一句“这背后的原因是…”或“举个具体例子…”。',
    });
  }

  // 4. 单句精炼度
  if (analytics.habits.avgUtteranceChars >= 55) {
    advice.push({
      id: 'sentence_length',
      area: '单句精炼度',
      priority: 'low',
      observation: `平均单句 ${analytics.habits.avgUtteranceChars} 字，长句偏多易增加听众理解负担。`,
      action: '将超过 40 字的长句拆分为“先抛结论 + 再补条件”的短句群。',
      drill: '每句话尽量不超过 20~25 字就自然落音收尾。',
    });
  }

  if (strengths.length === 0) {
    strengths.push(`已连续输出 ${analytics.utteranceCount} 段内容，表达主线逐步成形`);
  }

  const paceSummary =
    paceStatus === 'moderate'
      ? `整体语速适中（${overallCpm} 字/分）`
      : paceStatus === 'fast'
        ? `整体语速偏快（${overallCpm} 字/分）`
        : paceStatus === 'slow'
          ? `整体语速偏缓（${overallCpm} 字/分）`
          : '语速采集刚刚开始';
  const fillerSummary =
    perMin >= 4
      ? `，口语词偏多（${perMin} 次/分，需注意停顿替代）`
      : `，口语词控制良好（${perMin} 次/分）`;
  const logicSummary =
    totalConnectors >= 3 || (snap.profile?.viewpoints?.length ?? 0) >= 2
      ? '，核心论点与逻辑连接较清晰。'
      : '，建议增加因果/递进提示词强化听众记忆。';

  const summary = `本次演讲呈现「${analytics.habits.dominantPattern}」风格：${paceSummary}${fillerSummary}${logicSummary}`;

  return {
    summary,
    strengths: strengths.slice(0, 3),
    coachingAdvice: advice.slice(0, 4),
  };
}

// ---------------- 聊天模式：信任度 / 相关度 / 主导权 / 压力值 动态分析 ----------------

export interface ChatDimensionMetric {
  score: number; // 0..100
  level: 'low' | 'medium' | 'high';
  label: string;
  reason: string;
}

export interface ChatDominanceMetric extends ChatDimensionMetric {
  dominantSpeakerId: string | null;
  dominantSpeakerName: string;
  dominantSharePct: number;
  balanceLabel: string;
}

export interface ChatDynamicsTimelinePoint {
  timeMs: number;
  trust: number;
  relevance: number;
  dominance: number;
  stress: number;
}

export interface ChatDynamicsResult {
  trust: ChatDimensionMetric;
  relevance: ChatDimensionMetric;
  dominance: ChatDominanceMetric;
  stress: ChatDimensionMetric;
  timeline: ChatDynamicsTimelinePoint[];
  summary: string;
  source: 'heuristic' | 'ai_blended';
}

export const CHAT_DYNAMICS_MIN_X_AXIS_MS = 5 * 60_000; // 最短 5 分钟

export interface ChatDynamicsXAxisScale {
  axisMaxMs: number;
  ticksMs: number[];
}

export function computeChatDynamicsXAxis(
  timeline: ChatDynamicsTimelinePoint[],
  elapsedMs = 0
): ChatDynamicsXAxisScale {
  const maxPointMs = timeline.reduce((m, p) => Math.max(m, p.timeMs || 0), 0);
  const rawMaxMs = Math.max(0, elapsedMs || 0, maxPointMs);

  let tickStepMs = 60_000;
  let axisMaxMs = CHAT_DYNAMICS_MIN_X_AXIS_MS;

  if (rawMaxMs > CHAT_DYNAMICS_MIN_X_AXIS_MS) {
    if (rawMaxMs <= 10 * 60_000) {
      tickStepMs = 2 * 60_000;
    } else if (rawMaxMs <= 25 * 60_000) {
      tickStepMs = 5 * 60_000;
    } else if (rawMaxMs <= 50 * 60_000) {
      tickStepMs = 10 * 60_000;
    } else if (rawMaxMs <= 100 * 60_000) {
      tickStepMs = 20 * 60_000;
    } else {
      tickStepMs = 30 * 60_000;
    }
    axisMaxMs = Math.ceil(rawMaxMs / tickStepMs) * tickStepMs;
  }

  const ticksMs: number[] = [];
  for (let t = 0; t <= axisMaxMs; t += tickStepMs) {
    ticksMs.push(t);
  }

  return { axisMaxMs, ticksMs };
}

const TRUST_POSITIVE_WORDS = [
  '认同', '同意', '理解', '支持', '坦白说', '老实说', '说实话', '确实', '有道理',
  '感谢', '信任', '放心', '愿意', '分享', '其实我', '不瞒你说', '挺好的', '一起', '共赢',
];
const TRUST_NEGATIVE_WORDS = [
  '怀疑', '不信', '敷衍', '回避', '别问', '不方便', '算了', '不可能', '没意思', '防备', '扯淡',
];
const STRESS_WORDS = [
  '压力', '焦虑', '来不及', '完蛋', '担心', '必须', '赶紧', '马上', '糟糕', '风险',
  '冲突', '责怪', '质疑', '为什么不', '怎么搞的', '不行', '卡住', '死线', 'ddl', '崩溃',
];

function extractTopicKeywords(snap: LiveSessionSnapshot): string[] {
  const raw = [
    snap.prep?.topic || '',
    snap.prep?.goals || '',
    snap.prep?.counterpartBackground || '',
    snap.currentTopic || '',
    ...(snap.outline ?? []).map((o) => o.text),
    ...(snap.targetFields ?? []).map((t) => t.label),
  ]
    .join(' ')
    .trim();
  if (!raw) return [];
  const tokens = raw
    .split(/[\s,，。；;、：:！？!?/()（）【】[\]「」]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return Array.from(new Set(tokens)).slice(0, 30);
}

function countOccurrences(text: string, words: string[]): number {
  let count = 0;
  const lower = text.toLowerCase();
  for (const w of words) {
    if (!w) continue;
    const wl = w.toLowerCase();
    let idx = 0;
    while ((idx = lower.indexOf(wl, idx)) !== -1) {
      count += 1;
      idx += wl.length;
    }
  }
  return count;
}

const FILLER_WORDS = FILLER_PATTERNS.map((f) => f.word);

function computeWindowChatScores(
  utterances: LiveUtterance[],
  snap: LiveSessionSnapshot,
  keywords: string[]
): {
  trust: number;
  relevance: number;
  dominance: number;
  stress: number;
  dominantSpeakerId: string | null;
  dominantSharePct: number;
} {
  if (utterances.length === 0) {
    return {
      trust: 50,
      relevance: 50,
      dominance: 50,
      stress: 20,
      dominantSpeakerId: null,
      dominantSharePct: 0,
    };
  }

  let trustPos = 0;
  let trustNeg = 0;
  let stressHits = 0;
  let fillerHits = 0;
  let fastShortInterrupts = 0;
  let keywordMatchedUtts = 0;
  let totalChars = 0;
  let totalDurMs = 0;
  let turnSwitches = 0;
  const charsBySpeaker = new Map<string, number>();

  for (let i = 0; i < utterances.length; i += 1) {
    const u = utterances[i];
    const txt = (u.text || '').trim();
    const cLen = txt.replace(/\s+/g, '').length;
    totalChars += cLen;
    totalDurMs += Math.max(400, (u.endMs || 0) - (u.startMs || 0));
    charsBySpeaker.set(u.speakerId, (charsBySpeaker.get(u.speakerId) ?? 0) + Math.max(1, cLen));

    trustPos += countOccurrences(txt, TRUST_POSITIVE_WORDS);
    trustNeg += countOccurrences(txt, TRUST_NEGATIVE_WORDS);
    stressHits += countOccurrences(txt, STRESS_WORDS);
    fillerHits += countOccurrences(txt, FILLER_WORDS);

    if (keywords.length > 0 && keywords.some((kw) => txt.toLowerCase().includes(kw.toLowerCase()))) {
      keywordMatchedUtts += 1;
    }

    if (i > 0) {
      const prev = utterances[i - 1];
      if (prev.speakerId !== u.speakerId) {
        turnSwitches += 1;
        const gapMs = (u.startMs || 0) - (prev.endMs || 0);
        if (gapMs <= 600 && cLen <= 14) {
          fastShortInterrupts += 1;
        }
      }
    }
  }

  // 1. 信任度
  const switchRatio = utterances.length > 1 ? turnSwitches / (utterances.length - 1) : 0.4;
  const storiesBonus = Math.min(14, (snap.profile?.stories?.length ?? 0) * 5);
  const trustScore = clampScore(
    52 +
      Math.min(26, trustPos * 6) +
      Math.round(switchRatio * 14) +
      storiesBonus -
      trustNeg * 12
  );

  // 2. 相关度
  const flow = snap.topicFlow ?? [];
  let relevanceScore = 65;
  if (flow.length > 0) {
    const flowAvg =
      flow.reduce((acc, f) => {
        if (f.relevance === 'high') return acc + 90;
        if (f.relevance === 'medium') return acc + 65;
        return acc + 28;
      }, 0) / flow.length;
    const kwRatio = keywords.length > 0 ? keywordMatchedUtts / utterances.length : 0.5;
    relevanceScore = clampScore(flowAvg * 0.72 + (45 + kwRatio * 55) * 0.28);
  } else if (keywords.length > 0) {
    const kwRatio = keywordMatchedUtts / utterances.length;
    relevanceScore = clampScore(42 + kwRatio * 58);
  }

  // 3. 主导权（单人占比越高，主导权越集中）
  const speakerEntries = Array.from(charsBySpeaker.entries()).sort((a, b) => b[1] - a[1]);
  const totalSpkChars = speakerEntries.reduce((s, e) => s + e[1], 0);
  const dominantSpeakerId = speakerEntries[0]?.[0] ?? null;
  const dominantSharePct =
    totalSpkChars > 0 && speakerEntries[0]
      ? Math.round((speakerEntries[0][1] / totalSpkChars) * 100)
      : 50;
  const dominanceScore =
    speakerEntries.length <= 1 ? 85 : clampScore(dominantSharePct);

  // 4. 压力值
  const cpm = totalDurMs > 0 ? (totalChars / (totalDurMs / 60_000)) : 0;
  const paceTension = cpm > 260 ? Math.min(24, Math.round((cpm - 260) * 0.22)) : 0;
  const fillerRate = utterances.length > 0 ? fillerHits / utterances.length : 0;
  const interruptRate = utterances.length > 1 ? fastShortInterrupts / utterances.length : 0;
  const stressScore = clampScore(
    18 +
      stressHits * 11 +
      paceTension +
      Math.min(18, Math.round(fillerRate * 8)) +
      Math.min(20, Math.round(interruptRate * 40)) -
      Math.min(10, trustPos * 2)
  );

  return {
    trust: trustScore,
    relevance: relevanceScore,
    dominance: dominanceScore,
    stress: stressScore,
    dominantSpeakerId,
    dominantSharePct,
  };
}

function toLevel(score: number): 'low' | 'medium' | 'high' {
  if (score >= 70) return 'high';
  if (score >= 42) return 'medium';
  return 'low';
}

export function computeChatDynamics(
  snap: LiveSessionSnapshot,
  analytics?: LiveSpeechAnalyticsResult
): ChatDynamicsResult {
  const utterances = snap.utterances ?? [];
  const keywords = extractTopicKeywords(snap);
  const base = computeWindowChatScores(utterances, snap, keywords);
  const ai = snap.chatDynamics;
  const hasAi = Boolean(
    ai &&
      (ai.trust?.score !== undefined ||
        ai.relevance?.score !== undefined ||
        ai.dominance?.score !== undefined ||
        ai.stress?.score !== undefined)
  );

  const blend = (heuristic: number, aiScore?: number) =>
    typeof aiScore === 'number' && Number.isFinite(aiScore)
      ? clampScore(heuristic * 0.4 + clampScore(aiScore) * 0.6)
      : heuristic;

  const trustScore = blend(base.trust, ai?.trust?.score);
  const relevanceScore = blend(base.relevance, ai?.relevance?.score);
  const dominanceScore = blend(base.dominance, ai?.dominance?.score);
  const stressScore = blend(base.stress, ai?.stress?.score);

  const speakerNameMap = new Map(snap.speakers.map((s) => [s.id, s.name]));
  const domSpkName =
    ai?.dominance?.dominantSpeaker?.trim() ||
    (base.dominantSpeakerId ? speakerNameMap.get(base.dominantSpeakerId) : undefined) ||
    '均衡';

  const balanceLabel =
    dominanceScore >= 72
      ? '单方强主导'
      : dominanceScore >= 55
        ? '轻度主导'
        : '互动均衡';

  // 构建最多 8 个时间窗口的趋势线
  const timeline: ChatDynamicsTimelinePoint[] = [];
  if (utterances.length > 0) {
    const bucketCount = Math.min(8, Math.max(2, Math.ceil(utterances.length / 2)));
    const chunkSize = Math.max(1, Math.ceil(utterances.length / bucketCount));
    for (let i = 0; i < utterances.length; i += chunkSize) {
      const slice = utterances.slice(i, i + chunkSize);
      const w = computeWindowChatScores(slice, snap, keywords);
      timeline.push({
        timeMs: slice[slice.length - 1].endMs || slice[slice.length - 1].startMs || 0,
        trust: w.trust,
        relevance: w.relevance,
        dominance: w.dominance,
        stress: w.stress,
      });
    }
  }

  const trustLevel = toLevel(trustScore);
  const relevanceLevel = toLevel(relevanceScore);
  const dominanceLevel = toLevel(dominanceScore);
  const stressLevel = toLevel(stressScore);

  const trustReason =
    ai?.trust?.reason?.trim() ||
    (trustLevel === 'high'
      ? '表达开放、相互呼应积极，信任氛围较好'
      : trustLevel === 'medium'
        ? '沟通礼貌平稳，可适当分享具体经历深化信任'
        : '存在一定防备或保留信号，建议放缓节奏多倾听');

  const relevanceReason =
    ai?.relevance?.reason?.trim() ||
    (relevanceLevel === 'high'
      ? '讨论紧扣核心主题与预设关注方向'
      : relevanceLevel === 'medium'
        ? '存在自然延伸话题，整体仍围绕主线展开'
        : '话题已明显偏离核心主题，可适时引导拉回');

  const dominanceReason =
    ai?.dominance?.reason?.trim() ||
    (base.dominantSpeakerId
      ? `${domSpkName} 占当前表达约 ${base.dominantSharePct}%（${balanceLabel}）`
      : '多人尚未形成明显话语集中');

  const stressReason =
    ai?.stress?.reason?.trim() ||
    (stressLevel === 'high'
      ? '语速偏紧或出现连续打断/紧迫词，对话张力较高'
      : stressLevel === 'medium'
        ? '存在适度讨论张力，整体处于可控区间'
        : '语速与轮转松弛自然，心理压力较低');

  const summary =
    ai?.summary?.trim() ||
    (utterances.length === 0
      ? '等待发言开始后实时评估聊天氛围与四维指标。'
      : `当前对话${trustLevel === 'high' ? '信任感较高' : '氛围平稳'}、${
          relevanceLevel === 'high' ? '紧扣主题' : relevanceLevel === 'low' ? '略有跑题' : '主题适度延伸'
        }，由「${domSpkName}」呈${balanceLabel}态势，压力值处于${
          stressLevel === 'high' ? '偏高' : stressLevel === 'medium' ? '中等' : '低位'
        }水平${analytics && analytics.utteranceCount > 0 ? `（累计 ${analytics.utteranceCount} 段发言）` : ''}。`);

  return {
    trust: {
      score: trustScore,
      level: trustLevel,
      label: trustLevel === 'high' ? '信任充沛' : trustLevel === 'medium' ? '平稳建立' : '谨慎防备',
      reason: trustReason,
    },
    relevance: {
      score: relevanceScore,
      level: relevanceLevel,
      label: relevanceLevel === 'high' ? '高度聚焦' : relevanceLevel === 'medium' ? '适度延伸' : '偏离主线',
      reason: relevanceReason,
    },
    dominance: {
      score: dominanceScore,
      level: dominanceLevel,
      label: balanceLabel,
      reason: dominanceReason,
      dominantSpeakerId: base.dominantSpeakerId,
      dominantSpeakerName: domSpkName,
      dominantSharePct: base.dominantSharePct,
      balanceLabel,
    },
    stress: {
      score: stressScore,
      level: stressLevel,
      label: stressLevel === 'high' ? '张力偏高' : stressLevel === 'medium' ? '适度紧张' : '松弛自然',
      reason: stressReason,
    },
    timeline,
    summary,
    source: hasAi ? 'ai_blended' : 'heuristic',
  };
}

// ---------------- 全场景：当前议题动态识别 ----------------

export interface DynamicTopicResult {
  topic: string;
  source: 'ai' | 'live_content' | 'prep';
  isDynamic: boolean;
}

const TOPIC_SHIFT_CUE_RE =
  /(?:换个话题|下一个问题|接下来(?:我们|咱们)?(?:聊聊|讨论|谈谈|看看|讲讲)|下面(?:我们|咱们)?(?:聊聊|讨论|谈谈|看看|讲讲)|回到|另外说说|顺便聊聊|聊一下|讨论一下|谈一下|讲一下)/;
const EXPLICIT_TOPIC_PHRASE_RE =
  /(?:接下来|下面|现在|咱们|我们|再)?(?:聊聊|讨论一下|谈谈|讲讲|说说|看看|关注一下|聊一下|讨论|关于|说到)\s*([^，。！？,.!?：:；;\n]{3,22})/;

function computeBigramOverlap(a: string, b: string): number {
  const cleanA = a.replace(/[\s，。！？、,.!?:：;；"'“”‘’]/g, '');
  const cleanB = b.replace(/[\s，。！？、,.!?:：;；"'“”‘’]/g, '');
  if (cleanA.length < 2 || cleanB.length < 2) return 0;
  const gramsA = new Set<string>();
  for (let i = 0; i < cleanA.length - 1; i += 1) {
    gramsA.add(cleanA.slice(i, i + 2));
  }
  let hits = 0;
  for (let i = 0; i < cleanB.length - 1; i += 1) {
    if (gramsA.has(cleanB.slice(i, i + 2))) hits += 1;
  }
  return hits / Math.max(1, Math.min(gramsA.size, cleanB.length - 1));
}

/**
 * 根据实时发言内容动态推断当前议题：
 * - 优先使用与当前最新发言同步的 AI 议题；
 * - 当出现未分析新发言、显式切换话题词或尚未触发 AI 洞察时，实时从发言内容提取议题。
 */
export function inferDynamicCurrentTopic(
  snap: Pick<
    LiveSessionSnapshot,
    | 'utterances'
    | 'currentTopic'
    | 'topicFlow'
    | 'analyzedUpToUtteranceId'
    | 'llmStatus'
    | 'outline'
    | 'prep'
    | 'title'
  >
): DynamicTopicResult {
  const utterances = snap.utterances ?? [];
  const prepFallback =
    snap.prep?.topic?.trim() || snap.title?.trim() || '未设定';

  if (utterances.length === 0) {
    return { topic: prepFallback, source: 'prep', isDynamic: false };
  }

  const flow = snap.topicFlow ?? [];
  const activeFlow = flow.find((f) => f.status === 'active') ?? flow[flow.length - 1];
  const aiTopic = (activeFlow?.topic || snap.currentTopic || '').trim();

  const analyzedId = snap.analyzedUpToUtteranceId;
  const analyzedIdx = analyzedId
    ? utterances.findIndex((u) => u.id === analyzedId)
    : -1;
  const pendingUtts =
    analyzedIdx >= 0 ? utterances.slice(analyzedIdx + 1) : utterances;
  const pendingChars = pendingUtts.reduce((s, u) => s + u.text.trim().length, 0);
  const pendingText = pendingUtts.map((u) => u.text.trim()).join(' ');
  const recentUtts = (pendingUtts.length > 0 ? pendingUtts : utterances).slice(-4);
  const recentText = recentUtts.map((u) => u.text.trim()).join(' ');
  const hasExplicitShift = pendingUtts.length > 0 && TOPIC_SHIFT_CUE_RE.test(pendingText);

  if (
    aiTopic &&
    snap.llmStatus !== 'disabled' &&
    !hasExplicitShift &&
    (pendingUtts.length < 2 || pendingChars < 50)
  ) {
    return { topic: aiTopic, source: 'ai', isDynamic: true };
  }

  // 1. 尝试匹配预设大纲或演讲 PPT 标题
  const candidateTitles: string[] = [];
  for (const ol of snap.outline ?? []) {
    if (ol.text?.trim()) candidateTitles.push(ol.text.trim());
  }
  for (const sl of snap.prep?.speechSlides ?? []) {
    if (sl.title?.trim()) candidateTitles.push(sl.title.trim());
  }
  if (candidateTitles.length > 0 && recentText.length >= 6) {
    let bestTitle = '';
    let bestScore = 0;
    for (const title of candidateTitles) {
      const sc = computeBigramOverlap(recentText, title);
      if (sc > bestScore) {
        bestScore = sc;
        bestTitle = title;
      }
    }
    if (bestTitle && bestScore >= 0.35) {
      return {
        topic: bestTitle.slice(0, 24),
        source: 'live_content',
        isDynamic: true,
      };
    }
  }

  // 2. 尝试提取显式话题引导短语
  for (let i = recentUtts.length - 1; i >= 0; i -= 1) {
    const txt = recentUtts[i].text.trim();
    const m = EXPLICIT_TOPIC_PHRASE_RE.exec(txt);
    if (m && m[1]) {
      const cleaned = m[1]
        .replace(/^(?:这个|那个|就是|其实|一下|一个|关于)+/, '')
        .replace(/(?:的事|的问题|方面|吧|呢|啊|呀)+$/, '')
        .trim();
      if (cleaned.length >= 3) {
        return {
          topic: cleaned.slice(0, 22),
          source: 'live_content',
          isDynamic: true,
        };
      }
    }
  }

  // 3. 从最近信息量最高的发言中提炼短标题
  const informativeUtt = [...recentUtts]
    .sort((a, b) => countSpokenUnits(b.text) - countSpokenUnits(a.text))[0];
  if (informativeUtt && countSpokenUnits(informativeUtt.text) >= 6) {
    const card = summarizeLogicCardText(informativeUtt.text, { maxHeadlineLen: 20 });
    const extracted = card.headline.trim();
    if (extracted.length >= 4 && !/^(?:嗯+|啊+|哦+|对+|好的)$/.test(extracted)) {
      if (!aiTopic || snap.llmStatus === 'disabled' || pendingChars >= 50 || hasExplicitShift) {
        return {
          topic: extracted,
          source: 'live_content',
          isDynamic: true,
        };
      }
    }
  }

  if (aiTopic) {
    return { topic: aiTopic, source: 'ai', isDynamic: true };
  }
  return { topic: prepFallback, source: 'prep', isDynamic: false };
}
