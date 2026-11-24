import { LiveSpeechSlide, LiveUtterance } from '../types/liveSession';

const NOTE_PREFIX_RE = /^(?:备注|提词|讲稿|Notes?)\s*[：:]\s*(.+)$/i;
const BULLET_PREFIX_RE = /^(?:[-*•·]+|\d+[.)、])\s+(.+)$/;

function finalizeSlideBlock(
  pageNumber: number,
  title: string,
  bullets: string[],
  notes: string[]
): LiveSpeechSlide {
  const cleanTitle = title.trim() || `第 ${pageNumber} 页`;
  const cleanBullets = bullets.map((b) => b.trim()).filter(Boolean);
  const cleanNotes = notes.map((n) => n.trim()).filter(Boolean).join('\n');
  const rawParts = [cleanTitle, ...cleanBullets, cleanNotes].filter(Boolean);
  return {
    id: `slide_${pageNumber}`,
    pageNumber,
    title: cleanTitle,
    bullets: cleanBullets,
    speakerNotes: cleanNotes || undefined,
    rawText: rawParts.join('\n'),
  };
}

/**
 * 将演讲大纲 / Markdown / 分页文本解析为结构化幻灯片提词页。
 * 支持三种语法：
 * 1) Markdown `# 标题` / `## 标题` 分页；
 * 2) `---` 或 `===` 独立分隔行分页；
 * 3) 普通每行一条大纲。
 */
export function parseSpeechOutlineToSlides(rawText: string): LiveSpeechSlide[] {
  const text = (rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];

  const lines = text.split('\n');
  const hasMdHeadings = lines.some((ln) => /^#{1,3}\s+\S/.test(ln.trim()));
  const hasDivider = lines.some((ln) => /^(?:-{3,}|={3,})\s*$/.test(ln.trim()));

  if (hasMdHeadings) {
    const slides: LiveSpeechSlide[] = [];
    let curTitle = '';
    let curBullets: string[] = [];
    let curNotes: string[] = [];
    let inNotes = false;

    const flush = () => {
      if (!curTitle && curBullets.length === 0 && curNotes.length === 0) return;
      slides.push(finalizeSlideBlock(slides.length + 1, curTitle, curBullets, curNotes));
      curTitle = '';
      curBullets = [];
      curNotes = [];
      inNotes = false;
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        continue;
      }
      if (/^(?:-{3,}|={3,})\s*$/.test(trimmed)) {
        flush();
        continue;
      }
      const hMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
      if (hMatch) {
        flush();
        curTitle = hMatch[1].trim();
        continue;
      }
      const noteMatch = trimmed.match(NOTE_PREFIX_RE);
      if (noteMatch) {
        curNotes.push(noteMatch[1].trim());
        inNotes = true;
        continue;
      }
      const bulletMatch = trimmed.match(BULLET_PREFIX_RE);
      if (bulletMatch) {
        inNotes = false;
        curBullets.push(bulletMatch[1].trim());
        continue;
      }
      if (!curTitle) {
        curTitle = trimmed;
      } else if (inNotes) {
        curNotes.push(trimmed);
      } else {
        curBullets.push(trimmed);
      }
    }
    flush();
    return slides;
  }

  if (hasDivider) {
    const chunks = text.split(/^\s*(?:-{3,}|={3,})\s*$/m);
    const slides: LiveSpeechSlide[] = [];
    for (const chunk of chunks) {
      const chunkLines = chunk
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (chunkLines.length === 0) continue;
      const title = chunkLines[0];
      const bullets: string[] = [];
      const notes: string[] = [];
      for (const ln of chunkLines.slice(1)) {
        const noteMatch = ln.match(NOTE_PREFIX_RE);
        if (noteMatch) {
          notes.push(noteMatch[1].trim());
          continue;
        }
        const bMatch = ln.match(BULLET_PREFIX_RE);
        bullets.push(bMatch ? bMatch[1].trim() : ln);
      }
      slides.push(finalizeSlideBlock(slides.length + 1, title, bullets, notes));
    }
    return slides;
  }

  // 普通大纲：每行一条
  const slides: LiveSpeechSlide[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const bMatch = trimmed.match(BULLET_PREFIX_RE);
    const title = bMatch ? bMatch[1].trim() : trimmed;
    slides.push(finalizeSlideBlock(slides.length + 1, title, [], []));
  }
  return slides;
}

/**
 * 将结构化幻灯片列表格式化为可编辑的 Markdown 提词文本，便于导入 .pptx 后在文本框中微调。
 */
export function formatSpeechSlidesToEditableText(slides: LiveSpeechSlide[]): string {
  if (!slides || slides.length === 0) return '';
  return slides
    .map((sl) => {
      const parts: string[] = [`# ${sl.title}`];
      for (const b of sl.bullets) {
        parts.push(`- ${b}`);
      }
      if (sl.speakerNotes && sl.speakerNotes.trim()) {
        const noteLine = sl.speakerNotes.replace(/\r?\n+/g, ' ').trim();
        parts.push(`备注：${noteLine}`);
      }
      return parts.join('\n');
    })
    .join('\n\n');
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractParagraphsFromPptxXml(xml: string): string[] {
  const paragraphs: string[] = [];
  const pRegex = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const pBody = pMatch[1];
    const texts: string[] = [];
    const tRegex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(pBody)) !== null) {
      texts.push(decodeXmlEntities(tMatch[1]));
    }
    const joined = texts.join('').replace(/\s+/g, ' ').trim();
    if (joined) {
      paragraphs.push(joined);
    }
  }
  return paragraphs;
}

async function inflateDeflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持 deflate-raw 解压');
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

interface ZipEntryRef {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function readZipCentralDirectory(bytes: Uint8Array): ZipEntryRef[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 PPTX 文件（未找到 ZIP 目录结构）');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntryRef[] = [];

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= bytes.length; idx++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) {
      break;
    }
    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const nameStart = ptr + 46;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    entries.push({ name, compressionMethod, compressedSize, localHeaderOffset });
    ptr = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function extractZipEntryUtf8(bytes: Uint8Array, entry: ZipEntryRef): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.length || view.getUint32(off, true) !== 0x04034b50) {
    throw new Error(`PPTX 条目损坏: ${entry.name}`);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = Math.min(bytes.length, dataStart + entry.compressedSize);
  const slice = bytes.subarray(dataStart, dataEnd);

  let rawBytes: Uint8Array;
  if (entry.compressionMethod === 0) {
    rawBytes = slice;
  } else if (entry.compressionMethod === 8) {
    rawBytes = await inflateDeflateRaw(slice);
  } else {
    throw new Error(`不支持的 PPTX 压缩方式 (${entry.compressionMethod})`);
  }
  return new TextDecoder('utf-8').decode(rawBytes);
}

/**
 * 零第三方依赖解析 .pptx 二进制字节，提取每页标题、要点与演讲者备注。
 */
export async function parsePptxBytesToSlides(
  bytes: Uint8Array,
  fileName = 'presentation.pptx'
): Promise<LiveSpeechSlide[]> {
  if (!bytes || bytes.length < 22) {
    throw new Error(`无法解析 PPTX 文件（${fileName} 内容为空或已损坏）`);
  }
  const entries = readZipCentralDirectory(bytes);

  const slideMap = new Map<number, ZipEntryRef>();
  const notesMap = new Map<number, ZipEntryRef>();
  for (const e of entries) {
    const sMatch = e.name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (sMatch) {
      slideMap.set(parseInt(sMatch[1], 10), e);
      continue;
    }
    const nMatch = e.name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i);
    if (nMatch) {
      notesMap.set(parseInt(nMatch[1], 10), e);
    }
  }

  if (slideMap.size === 0) {
    throw new Error(`未在 ${fileName} 中找到有效幻灯片页面`);
  }

  const pageNums = Array.from(slideMap.keys()).sort((a, b) => a - b);
  const slides: LiveSpeechSlide[] = [];

  for (let i = 0; i < pageNums.length; i++) {
    const num = pageNums[i];
    const slideXml = await extractZipEntryUtf8(bytes, slideMap.get(num)!);
    const paras = extractParagraphsFromPptxXml(slideXml);
    const title = paras[0] || `第 ${i + 1} 页`;
    const bullets = paras.slice(1);

    const notes: string[] = [];
    const noteEntry = notesMap.get(num);
    if (noteEntry) {
      const noteXml = await extractZipEntryUtf8(bytes, noteEntry);
      const noteParas = extractParagraphsFromPptxXml(noteXml).filter(
        (p) => !/^\d+$/.test(p)
      );
      notes.push(...noteParas);
    }

    slides.push(finalizeSlideBlock(i + 1, title, bullets, notes));
  }

  return slides;
}

function extractMatchTokens(text: string): Set<string> {
  const cleaned = (text || '')
    .toLowerCase()
    .replace(/[\s，。？！、；：,.?!;:「」『』“”"'`（）()【】\[\]\-_/]+/g, ' ')
    .trim();
  const tokens = new Set<string>();
  if (!cleaned) return tokens;

  // 英文/数字词
  const wordMatches = cleaned.match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of wordMatches) tokens.add(w);

  // 中文连续字二元组（bigram）
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function computeOverlapScore(speechTokens: Set<string>, targetText: string): number {
  const targetTokens = extractMatchTokens(targetText);
  if (targetTokens.size === 0 || speechTokens.size === 0) return 0;
  let hits = 0;
  for (const tk of targetTokens) {
    if (speechTokens.has(tk)) hits += 1;
  }
  return hits / Math.max(1, Math.min(targetTokens.size, 12));
}

export interface TeleprompterMatchResult {
  coveredBulletIndices: number[];
  suggestedSlideIdx: number;
  confidence: number;
}

/**
 * 基于最近发言与当前流式听写文本，计算当前页已覆盖要点及是否平滑推进至后续幻灯片。
 */
export function matchSpeechTeleprompterProgress(
  slides: LiveSpeechSlide[],
  utterances: LiveUtterance[],
  partialText: string,
  currentSlideIdx: number
): TeleprompterMatchResult {
  if (!slides || slides.length === 0) {
    return { coveredBulletIndices: [], suggestedSlideIdx: 0, confidence: 0 };
  }
  const safeIdx = Math.max(0, Math.min(slides.length - 1, currentSlideIdx));
  const recentSpeech = [
    ...utterances.slice(-4).map((u) => u.text),
    partialText || '',
  ]
    .filter(Boolean)
    .join(' ');
  const recentTokens = extractMatchTokens(recentSpeech);

  const curSlide = slides[safeIdx];
  const coveredBulletIndices: number[] = [];
  if (curSlide && recentTokens.size > 0) {
    // 累计近期发言（最多最近 10 句）来判断当前页哪些要点已讲过
    const pageSpeech = [
      ...utterances.slice(-10).map((u) => u.text),
      partialText || '',
    ]
      .filter(Boolean)
      .join(' ');
    const pageTokens = extractMatchTokens(pageSpeech);
    curSlide.bullets.forEach((b, bIdx) => {
      if (computeOverlapScore(pageTokens, b) >= 0.32) {
        coveredBulletIndices.push(bIdx);
      }
    });
  }

  // 只用最新 1 句 + partial 判断是否应该切到后续 1~2 页，避免前页刚说完的语境干扰换页
  const latestUttText = utterances.length > 0 ? utterances[utterances.length - 1].text : '';
  const immediateSpeech = [latestUttText, partialText || '']
    .filter(Boolean)
    .join(' ');
  const immediateTokens = extractMatchTokens(immediateSpeech);
  const curScore = computeOverlapScore(
    immediateTokens,
    `${curSlide.title} ${curSlide.bullets.join(' ')}`
  );

  let bestIdx = safeIdx;
  let bestScore = curScore;

  const maxLookahead = Math.min(slides.length - 1, safeIdx + 2);
  for (let nextIdx = safeIdx + 1; nextIdx <= maxLookahead; nextIdx++) {
    const candidate = slides[nextIdx];
    const nextScore = computeOverlapScore(
      immediateTokens,
      `${candidate.title} ${candidate.bullets.join(' ')}`
    );
    if (nextScore >= 0.35 && nextScore > bestScore + 0.12) {
      bestIdx = nextIdx;
      bestScore = nextScore;
    }
  }

  return {
    coveredBulletIndices,
    suggestedSlideIdx: bestIdx,
    confidence: Number(bestScore.toFixed(3)),
  };
}
