import {
  EmotionMarker,
  GlossaryItem,
  HighlightClip,
  PodcastProjectState,
  ProjectLiveRecordingMeta,
  RecordingMode,
  RetakeAttempt,
  SpeakerTrack,
  TranscriptBlock,
  TranscriptToken,
} from '../types/podcast';
import {
  LiveEditSuggestion,
  LiveSessionSnapshot,
  LiveUtterance,
  LiveUtteranceWord,
} from '../types/liveSession';
import { buildPodAudioUrl, createEmptyProjectState } from '../data/emptyProject';
import { demoteSentenceFinalModalAFillers } from './fillerRules';
import { isLiveEditAssistSupported } from './liveEditAssistant';
import { computeEmotionCurveFromTracks } from './transcriptBuilder';

const TRACK_COLORS = ['#3b82f6', '#10b981', '#a855f7', '#f59e0b', '#ec4899', '#06b6d4'];
const MULTI_CHAR_FILLERS = ['怎么说呢', '怎么讲呢', '就是说', '其实吧', '然后呢', '所以说', '那个', '就是', '其实', '然后'];
const PURE_FILLERS = new Set(['呃', '啊', '嗯', '额', '唔', '诶', '嘶', '就是说', '怎么说呢']);

export interface LiveTrackImportInput {
  id: string;
  name: string;
  role: 'host' | 'guest';
  color: string;
  filePath: string;
  isRef: boolean;
  channelIndex?: number;
  speakerId: string;
}

/**
 * 从实时录制快照提取待导入剪辑台的音轨文件列表。
 * 多轨模式下优先使用各独立分轨 WAV；单轨模式回落到 `recording.wav`。
 */
export function buildTrackInputsFromLiveSession(
  snap: LiveSessionSnapshot
): LiveTrackImportInput[] {
  const speakerById = new Map(snap.speakers.map((s) => [s.id, s]));

  if (snap.trackFiles && snap.trackFiles.length > 0) {
    const sorted = [...snap.trackFiles].sort((a, b) => a.channelIndex - b.channelIndex);
    return sorted.map((tf, idx) => {
      const sp = speakerById.get(tf.speakerId);
      const role = sp?.role === 'self' ? 'host' : 'guest';
      return {
        id: tf.speakerId || `trk_${tf.channelIndex + 1}`,
        speakerId: tf.speakerId || `trk_${tf.channelIndex + 1}`,
        name: sp?.name || tf.speakerName || tf.channelLabel || `音轨 ${tf.channelIndex + 1}`,
        role,
        color: TRACK_COLORS[idx % TRACK_COLORS.length],
        filePath: tf.filePath,
        isRef: false,
        channelIndex: tf.channelIndex,
      };
    });
  }

  if (snap.trackWavPaths && Object.keys(snap.trackWavPaths).length > 0) {
    const entries = Object.entries(snap.trackWavPaths)
      .map(([k, filePath]) => ({ channelIndex: Number(k), filePath }))
      .filter((e) => Number.isFinite(e.channelIndex) && Boolean(e.filePath))
      .sort((a, b) => a.channelIndex - b.channelIndex);

    if (entries.length > 0) {
      return entries.map((e, idx) => {
        const mapping = snap.trackMappings?.find((m) => m.channelIndex === e.channelIndex);
        const sp =
          (mapping?.speakerId ? speakerById.get(mapping.speakerId) : undefined) ??
          snap.speakers.find((s) => s.trackChannelIndex === e.channelIndex);
        const spId = sp?.id || mapping?.speakerId || `trk_${e.channelIndex + 1}`;
        const role = (sp?.role ?? mapping?.role) === 'self' ? 'host' : 'guest';
        const name =
          sp?.name ||
          mapping?.speakerName ||
          mapping?.channelLabel ||
          `音轨 ${e.channelIndex + 1}`;
        return {
          id: spId,
          speakerId: spId,
          name,
          role,
          color: TRACK_COLORS[idx % TRACK_COLORS.length],
          filePath: e.filePath,
          isRef: false,
          channelIndex: e.channelIndex,
        };
      });
    }
  }

  if (snap.wavPath) {
    const primarySpk = snap.speakers[0];
    return [
      {
        id: primarySpk?.id || 'trk_1',
        speakerId: primarySpk?.id || 'trk_1',
        name: primarySpk?.name || snap.title || '主音轨',
        role: primarySpk?.role === 'self' ? 'host' : 'guest',
        color: TRACK_COLORS[0],
        filePath: snap.wavPath,
        isRef: false,
      },
    ];
  }

  return [];
}

/**
 * 确定性中英文分词（带毫秒估算），用于在缺少 ASR 词级时间戳时生成可编辑 Token。
 */
function tokenizeTextWithTimings(
  text: string,
  startMs: number,
  endMs: number
): LiveUtteranceWord[] {
  const raw = text || '';
  if (!raw.trim()) return [];

  const pieces: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // 匹配常见多字口语词
    let matchedFiller = '';
    for (const f of MULTI_CHAR_FILLERS) {
      if (raw.startsWith(f, i)) {
        matchedFiller = f;
        break;
      }
    }
    if (matchedFiller) {
      pieces.push(matchedFiller);
      i += matchedFiller.length;
      continue;
    }

    // 英文/数字连续词
    if (/[A-Za-z0-9_]/.test(ch)) {
      let j = i + 1;
      while (j < raw.length && /[A-Za-z0-9_.-]/.test(raw[j])) j += 1;
      pieces.push(raw.slice(i, j));
      i = j;
      continue;
    }

    // 标点附着到前一个词
    if (/[，。？！、；：,.?!;:…~～—）」』”’)]/.test(ch) && pieces.length > 0) {
      pieces[pieces.length - 1] += ch;
      i += 1;
      continue;
    }

    pieces.push(ch);
    i += 1;
  }

  if (pieces.length === 0) return [];
  const safeStart = Math.max(0, startMs);
  const safeEnd = Math.max(safeStart + pieces.length * 60, endMs);
  const totalDur = safeEnd - safeStart;
  const totalWeight = pieces.reduce((acc, p) => acc + Math.max(1, p.length), 0);

  let cursor = safeStart;
  return pieces.map((p, idx) => {
    const w = Math.max(1, p.length);
    const sliceMs = Math.max(60, Math.round((w / Math.max(1, totalWeight)) * totalDur));
    const tStart = cursor;
    const tEnd = idx === pieces.length - 1 ? Math.max(tStart + 60, safeEnd) : tStart + sliceMs;
    cursor = tEnd;
    return {
      text: p,
      startMs: tStart,
      endMs: tEnd,
      type: 'word',
    };
  });
}

function resolveUtteranceWords(utt: LiveUtterance): LiveUtteranceWord[] {
  if (utt.words && utt.words.length > 0) {
    // 若经历过云端纠错导致词文本与当前 text 偏差太大，回退到确定性分词以保证展示一致
    const joined = utt.words.map((w) => w.text.trim()).join('');
    const cleanText = utt.text.replace(/\s+/g, '');
    if (
      joined &&
      Math.abs(joined.length - cleanText.length) <= Math.max(3, Math.floor(cleanText.length * 0.25))
    ) {
      return utt.words;
    }
  }
  return tokenizeTextWithTimings(utt.text, utt.startMs, utt.endMs);
}

export interface LiveToProjectBuildResult {
  projectTitle: string;
  recordingMode: RecordingMode;
  tracks: SpeakerTrack[];
  blocks: TranscriptBlock[];
  highlights: HighlightClip[];
  emotionCurve: EmotionMarker[];
  summaryStats: {
    trackCount: number;
    appliedRetakes: number;
    appliedFillers: number;
    markedFillers: number;
    goldenQuotes: number;
  };
}

/**
 * 将实时录制会话的独立多轨文件、重说剪辑、口语词标记与手动金句转换为可精剪的播客主工程。
 */
export function buildPodcastProjectFromLiveSession(
  snap: LiveSessionSnapshot,
  inspectedTracks: SpeakerTrack[],
  glossary: GlossaryItem[] = []
): LiveToProjectBuildResult {
  const trackBySpeakerId = new Map<string, SpeakerTrack>();
  const trackByChannel = new Map<number, SpeakerTrack>();
  const inputList = buildTrackInputsFromLiveSession(snap);

  inspectedTracks.forEach((tr, idx) => {
    trackBySpeakerId.set(tr.id, tr);
    const inp = inputList[idx];
    if (inp) {
      trackBySpeakerId.set(inp.speakerId, tr);
      if (typeof inp.channelIndex === 'number') {
        trackByChannel.set(inp.channelIndex, tr);
      }
    }
  });

  const fallbackTrack = inspectedTracks[0];
  const resolveTrackForUtterance = (utt: LiveUtterance): SpeakerTrack | undefined => {
    if (typeof utt.trackChannelIndex === 'number' && trackByChannel.has(utt.trackChannelIndex)) {
      return trackByChannel.get(utt.trackChannelIndex);
    }
    return trackBySpeakerId.get(utt.speakerId) ?? fallbackTrack;
  };

  const editAssistEnabled = isLiveEditAssistSupported(snap.scenario);
  const suggestions = editAssistEnabled ? (snap.editSuggestions ?? []) : [];
  const fillerSpansByUtt = new Map<
    string,
    Array<{ startMs: number; endMs: number; accepted: boolean }>
  >();
  const retakeByReplacementUttId = new Map<string, LiveEditSuggestion>();

  let appliedRetakes = 0;
  const appliedFillers = 0;
  let markedFillers = 0;

  for (const sug of suggestions) {
    if (sug.status === 'dismissed') continue;
    if (sug.kind === 'retake' || sug.kind === 'manual_cut') {
      if (sug.kind === 'retake') appliedRetakes += 1;
      if (sug.kind === 'retake' && sug.replacementUtteranceId) {
        retakeByReplacementUttId.set(sug.replacementUtteranceId, sug);
      }
    } else if (sug.kind === 'filler' || sug.kind === 'stutter') {
      markedFillers += 1;
      for (const sp of sug.spans) {
        const arr = fillerSpansByUtt.get(sp.utteranceId) ?? [];
        arr.push({ startMs: sp.startMs, endMs: sp.endMs, accepted: false });
        fillerSpansByUtt.set(sp.utteranceId, arr);
      }
    }
  }

  const habitWords = new Set(glossary.filter((g) => g.type === 'habit').map((g) => g.word));
  const sensitiveWords = glossary
    .filter((g) => g.type === 'sensitive')
    .map((g) => g.word)
    .filter(Boolean);

  const orderedUtts = [...snap.utterances].sort(
    (a, b) => a.startMs - b.startMs || a.endMs - b.endMs
  );

  const blocks: TranscriptBlock[] = [];
  let tokenSeq = 1;
  let globalCursorMs = 0;

  orderedUtts.forEach((utt, uIdx) => {
    const tr = resolveTrackForUtterance(utt);
    const trackId = tr?.id ?? utt.speakerId;
    const spkName =
      tr?.name || snap.speakers.find((s) => s.id === utt.speakerId)?.name || '发言人';

    const words = resolveUtteranceWords(utt);
    if (words.length === 0) return;

    const tokens: TranscriptToken[] = [];
    const firstStartMs = Math.max(globalCursorMs, words[0].startMs);
    if (firstStartMs - globalCursorMs >= 450) {
      const silDur = Number(((firstStartMs - globalCursorMs) / 1000).toFixed(3));
      tokens.push({
        id: `tok_${tokenSeq++}`,
        type: 'silence',
        text: '',
        sourceStartMs: globalCursorMs,
        sourceEndMs: firstStartMs,
        durationSec: silDur,
        origDurationSec: silDur,
      });
      globalCursorMs = firstStartMs;
    }

    let wordCursorMs = globalCursorMs;
    const fillerRanges = fillerSpansByUtt.get(utt.id) ?? [];

    for (const w of words) {
      const wStart = Math.max(wordCursorMs, w.startMs);
      const wEnd = Math.max(wStart + 45, w.endMs);
      if (wStart - wordCursorMs >= 450) {
        const gapDur = Number(((wStart - wordCursorMs) / 1000).toFixed(3));
        tokens.push({
          id: `tok_${tokenSeq++}`,
          type: 'silence',
          text: '',
          sourceStartMs: wordCursorMs,
          sourceEndMs: wStart,
          durationSec: gapDur,
          origDurationSec: gapDur,
        });
      }

      const durSec = Math.max(0.04, Number(((wEnd - wStart) / 1000).toFixed(3)));
      const midMs = (wStart + wEnd) / 2;
      const matchedFiller = fillerRanges.find(
        (r) => midMs >= r.startMs - 25 && midMs <= r.endMs + 25
      );
      const plainWord = w.text.replace(/[，。？！、；：,.?!\s]+$/g, '');

      const isFillerWord =
        Boolean(matchedFiller) || PURE_FILLERS.has(plainWord) || habitWords.has(plainWord);
      const isSensitive = sensitiveWords.some((sw) => w.text.includes(sw));

      tokens.push({
        id: `tok_${tokenSeq++}`,
        type: w.type === 'laughter' ? 'laughter' : 'word',
        text: w.text,
        origAsrText: w.text,
        sourceStartMs: wStart,
        sourceEndMs: wEnd,
        durationSec: durSec,
        origDurationSec: durSec,
        fillerTag: isFillerWord ? 'pure' : undefined,
        sensitiveHint: isSensitive || undefined,
      });

      wordCursorMs = Math.max(wordCursorMs, wEnd);
    }

    globalCursorMs = Math.max(globalCursorMs, wordCursorMs);

    const preview = utt.text.trim();
    const chapterTitle = preview
      ? `${spkName}: ${preview.slice(0, 18)}${preview.length > 18 ? '…' : ''}`
      : `${spkName} 发言 #${uIdx + 1}`;

    let retakeAttempts: RetakeAttempt[] | undefined;
    let selectedRetakeIndex: number | undefined;
    const retakeSug = retakeByReplacementUttId.get(utt.id);
    if (retakeSug) {
      const badStart = retakeSug.startMs;
      const badEnd = retakeSug.endMs;
      retakeAttempts = [
        {
          id: `${retakeSug.id}_bad`,
          label: `误说建议（待剪 · ${retakeSug.triggerWord ?? '重说'}）`,
          text: retakeSug.cutPreview || '口误片段',
          durationSec: Math.max(0.2, Number(((badEnd - badStart) / 1000).toFixed(2))),
          sourceStartMs: badStart,
          sourceEndMs: badEnd,
        },
        {
          id: `${retakeSug.id}_good`,
          label: '重说保留版',
          text: retakeSug.replacementPreview || utt.text,
          durationSec: Math.max(0.2, Number(((utt.endMs - utt.startMs) / 1000).toFixed(2))),
          sourceStartMs: utt.startMs,
          sourceEndMs: utt.endMs,
        },
      ];
      selectedRetakeIndex = 1;
    }

    blocks.push({
      blockId: `blk_${blocks.length + 1}`,
      speakerId: trackId,
      chapterTitle,
      retakeAttempts,
      selectedRetakeIndex,
      tokens,
    });
  });

  const highlights: HighlightClip[] = editAssistEnabled
    ? (snap.goldenQuotes ?? [])
        .filter((gq) => !gq.pendingBind && gq.text.trim().length > 0 && gq.endMs > gq.startMs)
        .map((gq, idx) => {
          const tr =
            (typeof gq.trackChannelIndex === 'number'
              ? trackByChannel.get(gq.trackChannelIndex)
              : undefined) ??
            trackBySpeakerId.get(gq.speakerId) ??
            fallbackTrack;
          return {
            id: gq.id || `hl_live_${idx + 1}`,
            speakerId: tr?.id ?? gq.speakerId,
            speakerName: tr?.name || gq.speakerName,
            text: gq.note ? `${gq.text}（备注：${gq.note}）` : gq.text,
            sourceStartMs: gq.startMs,
            sourceEndMs: gq.endMs,
            durationSec: Math.max(0.5, Number(((gq.endMs - gq.startMs) / 1000).toFixed(2))),
            selectionSource: 'manual_pick',
          };
        })
    : [];

  const cleanBlocks = demoteSentenceFinalModalAFillers(blocks);
  const emotionCurve = computeEmotionCurveFromTracks(inspectedTracks, cleanBlocks);

  return {
    projectTitle: snap.title?.trim() || snap.prep?.title?.trim() || '实时录制工程',
    recordingMode: 'same_room_sync',
    tracks: inspectedTracks,
    blocks: cleanBlocks,
    highlights,
    emotionCurve,
    summaryStats: {
      trackCount: inspectedTracks.length,
      appliedRetakes,
      appliedFillers,
      markedFillers,
      goldenQuotes: highlights.length,
    },
  };
}

export function sanitizeLiveProjectBaseName(title?: string | null): string {
  const cleaned = String(title ?? '')
    .trim()
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || '未命名播客工程';
}

export function getParentDirPath(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '');
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (lastSlash <= 0) return '';
  return trimmed.slice(0, lastSlash);
}

export function getBaseNameWithoutExt(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? filePath;
  return base.replace(/\.[^.]+$/, '');
}

export function joinPathCrossPlatform(dir: string, rel: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  const cleanDir = dir.replace(/[\\/]+$/, '');
  const cleanRel = rel.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
  return cleanDir ? `${cleanDir}${sep}${cleanRel}` : cleanRel;
}

export function computeRelativePathFromDir(
  baseDir?: string | null,
  targetPath?: string | null
): string | undefined {
  if (!baseDir || !targetPath) return undefined;
  const normBase = baseDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const normTarget = targetPath.replace(/\\/g, '/');
  if (!normBase || !normTarget) return undefined;
  if (normTarget === normBase) return '';
  if (normTarget.startsWith(`${normBase}/`)) {
    return normTarget.slice(normBase.length + 1);
  }
  return undefined;
}

function formatLiveSrtTimestampMs(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const hrs = Math.floor(safeMs / 3_600_000);
  const mins = Math.floor((safeMs % 3_600_000) / 60_000);
  const secs = Math.floor((safeMs % 60_000) / 1000);
  const remMs = safeMs % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(remMs).padStart(3, '0')}`;
}

/**
 * 从实时录制会话生成标准 UTF-8 SRT 字幕（按原始录音毫秒时间轴对齐，带 `[发言人]: 文本` 标识）。
 */
export function buildSrtFromLiveSession(snap: LiveSessionSnapshot): string {
  const speakerNameById = new Map(snap.speakers.map((s) => [s.id, s.name]));
  const speakerNameByCh = new Map<number, string>();
  for (const tf of snap.trackFiles ?? []) {
    if (tf.speakerName) speakerNameByCh.set(tf.channelIndex, tf.speakerName);
  }
  for (const tm of snap.trackMappings ?? []) {
    if (tm.speakerName && !speakerNameByCh.has(tm.channelIndex)) {
      speakerNameByCh.set(tm.channelIndex, tm.speakerName);
    }
  }

  const ordered = [...snap.utterances]
    .filter((u) => Boolean(u.text && u.text.trim()))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  if (ordered.length === 0) return '';

  const cues = ordered.map((u, idx) => {
    const startMs = Math.max(0, Math.round(u.startMs));
    const endMs = Math.max(startMs + 120, Math.round(u.endMs));
    const spkName =
      speakerNameById.get(u.speakerId) ||
      (typeof u.trackChannelIndex === 'number'
        ? speakerNameByCh.get(u.trackChannelIndex)
        : undefined) ||
      '发言人';
    const cleanText = u.text.replace(/\r?\n+/g, ' ').trim();
    return `${idx + 1}\n${formatLiveSrtTimestampMs(startMs)} --> ${formatLiveSrtTimestampMs(endMs)}\n[${spkName}]: ${cleanText}`;
  });

  return `${cues.join('\n\n')}\n`;
}

/**
 * 从实时录制快照快速构建兜底 SpeakerTrack[]（供未执行 DSP 波形提取前立即落盘 .podcraft）。
 */
export function buildFallbackSpeakerTracksFromLiveSession(
  snap: LiveSessionSnapshot,
  isTauri = false
): SpeakerTrack[] {
  const inputs = buildTrackInputsFromLiveSession(snap);
  const projectDir = snap.projectFilePath
    ? getParentDirPath(snap.projectFilePath)
    : snap.outputDir ?? undefined;
  return inputs.map((inp) => ({
    id: inp.id,
    name: inp.name,
    role: inp.role,
    roleLabel: inp.role === 'host' ? '主持人 Host' : '飞行嘉宾 Guest',
    color: inp.color,
    sourceFileName: inp.filePath.split(/[/\\]/).pop(),
    sourceFilePath: inp.filePath,
    filePath: inp.filePath,
    relativeFilePath: computeRelativePathFromDir(projectDir, inp.filePath),
    audioUrl: buildPodAudioUrl(inp.filePath, isTauri),
    durationMs: Math.max(1000, snap.elapsedMs || 0),
    rawLufs: -18,
    autoGainDb: 0,
    syncOffsetMs: 0,
    roomToneStartMs: 0,
    roomToneEndMs: 500,
    peaks: [],
    solo: false,
    muted: false,
    isRef: inp.isRef,
  }));
}

/**
 * 从实时录制快照提取可持久化的录制阶段摘要元数据。
 */
export function buildLiveRecordingMetaFromSnapshot(
  snap: LiveSessionSnapshot
): ProjectLiveRecordingMeta {
  return {
    sessionId: snap.sessionId ?? null,
    scenario: snap.scenario,
    title: snap.title || undefined,
    audioFormat: snap.audioFormat,
    outputDir: snap.outputDir ?? null,
    wavPath: snap.wavPath ?? null,
    sessionJsonPath: snap.sessionJsonPath ?? null,
    minutesPath: snap.minutesPath ?? null,
    reportPath: snap.reportPath ?? null,
    srtPath: snap.srtPath ?? null,
    elapsedMs: snap.elapsedMs,
    utteranceCount: snap.utterances?.length ?? 0,
    goldenQuoteCount: snap.goldenQuotes?.length ?? 0,
    speakerNames: (snap.speakers ?? []).map((s) => s.name).filter(Boolean),
    trackFiles: (snap.trackFiles ?? []).map((tf) => ({
      channelIndex: tf.channelIndex,
      speakerId: tf.speakerId,
      speakerName: tf.speakerName,
      fileName: tf.fileName,
      filePath: tf.filePath,
    })),
    recordedAt: new Date().toISOString(),
  };
}

export interface BuildCompletePodcastProjectOptions {
  snap: LiveSessionSnapshot;
  inspectedTracks: SpeakerTrack[];
  glossary?: GlossaryItem[];
  projectFilePath?: string;
  srtFilePath?: string;
  srtContentHash?: string;
  srtCueCount?: number;
  syncedAt?: string;
}

/**
 * 基于实时录制快照构建完整的 `PodcastProjectState`（含相对路径、合并音频路径与伴随 SRT 元数据）。
 */
export function buildCompletePodcastProjectStateFromLiveSession(
  opts: BuildCompletePodcastProjectOptions
): PodcastProjectState {
  const {
    snap,
    inspectedTracks,
    glossary = [],
    projectFilePath,
    srtFilePath,
    srtContentHash,
    srtCueCount = 0,
    syncedAt,
  } = opts;
  const base = createEmptyProjectState();
  const built = buildPodcastProjectFromLiveSession(snap, inspectedTracks, glossary);
  const projectDir = projectFilePath
    ? getParentDirPath(projectFilePath)
    : snap.outputDir ?? undefined;

  const tracksWithRel: SpeakerTrack[] = built.tracks.map((tr) => ({
    ...tr,
    relativeFilePath:
      tr.relativeFilePath ??
      computeRelativePathFromDir(projectDir, tr.filePath || tr.sourceFilePath),
  }));

  const mergedAudioPath = snap.wavPath || undefined;
  const mergedAudioRelativePath = computeRelativePathFromDir(projectDir, mergedAudioPath);
  const effectiveSrtPath = srtFilePath || snap.srtPath || undefined;
  const subtitleRelativePath = computeRelativePathFromDir(projectDir, effectiveSrtPath);
  const nowIso = syncedAt || new Date().toISOString();

  return {
    ...base,
    linkedPlanId: snap.prep?.linkedPlanId || undefined,
    projectTitle: built.projectTitle,
    projectFilePath: projectFilePath || snap.projectFilePath || undefined,
    liveRecordingMeta: buildLiveRecordingMetaFromSnapshot(snap),
    recordingMode: built.recordingMode,
    workspaceLayout: 'multitrack',
    tracks: tracksWithRel,
    blocks: built.blocks,
    highlights: built.highlights,
    emotionCurve: built.emotionCurve,
    glossary,
    coldOpenEnabled: false,
    aiEpisodeSummary: snap.finalSummary?.overview || undefined,
    mergedAudioPath,
    mergedAudioRelativePath,
    subtitleFilePath: effectiveSrtPath,
    subtitleRelativePath,
    subtitleContentHash: srtContentHash,
    subtitleSyncedAt: effectiveSrtPath ? nowIso : undefined,
    mountedSubtitleInfo: effectiveSrtPath
      ? {
          filePath: effectiveSrtPath,
          fileName: effectiveSrtPath.split(/[/\\]/).pop() || effectiveSrtPath,
          cueCount: srtCueCount,
          syncedChanges: 0,
          builtFromSrt: false,
          mountedAt: nowIso,
        }
      : undefined,
  };
}
