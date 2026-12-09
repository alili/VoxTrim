import { invoke } from '@tauri-apps/api/core';
import {
  buildEdlKeepSegments,
  computeBgmClipDurationSec,
  computeEditedTimeline,
  resolveColdOpenClipWindows,
  resolveEffectiveHighlightGapSec,
} from './timelineEngine';
import {
  AsrConfig,
  DetectedSpeechSegmentDto,
  GlossaryItem,
  LlmConfig,
  PodcastProjectState,
  SpeakerRole,
  SpeakerTrack,
} from '../types/podcast';
import {
  upsertCachedXfyunVoiceprint,
  XfyunVoiceprintMatchItem,
  XfyunVoiceprintProfile,
} from './xfyunVoiceprintLibrary';
import type {
  PersonProfile,
  PlanInterviewTips,
  PlanMaterialItem,
  PlanQuestionItem,
  PlanTopicSuggestion,
  RssEpisodeItem,
  RssShowInfo,
  WavPubConfig,
} from '../types/planningAndPublish';
import {
  buildPodAudioUrl,
  getNativeAudioServerPort,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
  setNativeAudioServerPort,
} from '../data/emptyProject';
import {
  computeEmotionCurveFromTracks,
  SidecarTrackTranscribeDto,
} from './transcriptBuilder';
import { refineProjectBlocksWithWaveform } from './waveformAligner';
import {
  clampTrackAutoGainDb,
  computeAutoGainDbFromLufs,
  trackNeedsLoudnessMeasurement,
} from './trackLoudness';
import {
  computeRelativePathFromDir,
  getBaseNameWithoutExt,
  getParentDirPath,
  joinPathCrossPlatform,
} from './liveToProjectBuilder';
import {
  buildCompanionSrtFromProjectState,
  buildCompanionSubtitleCandidates,
  computeSubtitleContentHash,
  mountCompanionSrtOntoProject,
  parseSubtitleDocument,
} from './subtitleAligner';
import {
  LiveAiLogicMap,
  LiveContentDuplicateHint,
  LiveOutlineItem,
  LiveProfile,
  LiveScenario,
  LiveSessionPrep,
  LiveSpeaker,
  LiveSpeakerAnalysisMode,
  LiveUtterance,
} from '../types/liveSession';
import {
  buildLlmConfigForFeature,
  getCachedAiPlatformConfig,
  getCachedAllowByok,
} from './aiPlatformConfig';
import { loadAccountSession, notifyWalletBalanceChanged } from './accountAuth';
import { notifyAiUsageUpdated } from './aiUsageStore';
import {
  estimateTokensFromText,
  getCloudBaseUrl,
  reportAiTelemetry,
} from './cloudSyncClient';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function ensureNativeAudioServerPort(forceRefresh = false): Promise<number> {
  if (!isTauriRuntime()) return 0;
  const cached = getNativeAudioServerPort();
  if (!forceRefresh && cached > 0) return cached;
  try {
    const port = await invoke<number>('get_audio_server_port');
    if (port > 0) {
      setNativeAudioServerPort(port);
      return port;
    }
  } catch {
    // Fallback to Vite /api/audio-stream in dev or default port 19847
  }
  return 0;
}

if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
  void ensureNativeAudioServerPort();
}

export interface NativeInspectedTrackDto {
  id: string;
  name: string;
  role: string;
  color: string;
  normalizedWavPath: string;
  durationMs: number;
  syncOffsetMs: number;
  driftRatio: number;
  measuredLufs: number;
  autoGainDb: number;
  roomToneRangeMs: { startMs: number; endMs: number };
  peaks: number[];
  detectedSegments?: DetectedSpeechSegmentDto[];
  isRef: boolean;
}

export async function inspectAndAlignNativeTracks(
  recordingMode: PodcastProjectState['recordingMode'],
  tracks: Array<{
    id: string;
    name: string;
    role: string;
    color: string;
    filePath: string;
    isRef: boolean;
  }>
): Promise<SpeakerTrack[] | null> {
  if (!isTauriRuntime()) return null;
  await ensureNativeAudioServerPort();
  const inspected = await invoke<NativeInspectedTrackDto[]>('inspect_and_align_tracks', {
    req: {
      recordingMode,
      workDir: '/tmp/podcraft_active_session',
      tracks,
    },
  });

  const sourceById = new Map(tracks.map((t) => [t.id, t.filePath]));

  return inspected.map((item) => {
    const origPath = sourceById.get(item.id);
    const origName = origPath ? origPath.split(/[/\\]/).pop() : undefined;
    return {
      id: item.id,
      name: item.name,
      role: (item.role as SpeakerTrack['role']) || 'guest',
      roleLabel:
        item.role === 'host'
          ? '主持人 Host'
          : item.role === 'co_host'
          ? '常驻主播 Co-Host'
          : item.isRef
          ? '合并参考轨 (基准时钟)'
          : '飞行嘉宾 Guest',
      color: item.color,
      sourceFileName: origName,
      sourceFilePath: origPath,
      filePath: item.normalizedWavPath,
      audioUrl: buildPodAudioUrl(item.normalizedWavPath),
      durationMs: item.durationMs,
      rawLufs: item.measuredLufs,
      autoGainDb: item.autoGainDb,
      syncOffsetMs: item.syncOffsetMs,
      roomToneStartMs: item.roomToneRangeMs.startMs,
      roomToneEndMs: item.roomToneRangeMs.endMs,
      peaks: item.peaks,
      detectedSegments: item.detectedSegments ?? [],
      solo: false,
      muted: item.isRef,
      isRef: item.isRef,
    };
  });
}

const ASR_PROXY_SAMPLE_RATE = 16000;
const ASR_PROXY_MIN_COMPRESS_BYTES = 1024 * 1024; // 1 MiB

function encodeMono16kWavBlob(monoSamples: Float32Array, sampleRate: number = ASR_PROXY_SAMPLE_RATE): Blob {
  const numSamples = monoSamples.length;
  const dataByteLength = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, monoSamples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Downmixes and resamples large/lossless browser audio files into a lightweight 16kHz mono
 * 16-bit PCM WAV proxy before uploading for ASR, falling back to the original file if smaller
 * or if Web Audio API is unavailable.
 */
export async function compressBrowserAudioFileForAsr(
  file: File
): Promise<{ blob: Blob; fileName: string; compressed: boolean }> {
  const lower = file.name.toLowerCase();
  const isLossless =
    lower.endsWith('.wav') ||
    lower.endsWith('.flac') ||
    lower.endsWith('.aiff') ||
    lower.endsWith('.aif') ||
    lower.endsWith('.pcm');
  if (!isLossless && file.size < ASR_PROXY_MIN_COMPRESS_BYTES) {
    return { blob: file, fileName: file.name, compressed: false };
  }

  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  const OfflineCtx =
    typeof window !== 'undefined'
      ? window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
          .webkitOfflineAudioContext
      : undefined;

  if (!AudioCtx || !OfflineCtx) {
    return { blob: file, fileName: file.name, compressed: false };
  }

  let decodeCtx: AudioContext | null = null;
  try {
    const arrayBuf = await file.arrayBuffer();
    decodeCtx = new AudioCtx();
    const decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
    const targetFrames = Math.max(1, Math.ceil(decoded.duration * ASR_PROXY_SAMPLE_RATE));
    const offline = new OfflineCtx(1, targetFrames, ASR_PROXY_SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const monoWav = encodeMono16kWavBlob(rendered.getChannelData(0), ASR_PROXY_SAMPLE_RATE);
    if (monoWav.size > 0 && monoWav.size < file.size) {
      const stem = file.name.replace(/\.[^.]+$/, '') || 'audio';
      return {
        blob: monoWav,
        fileName: `${stem}.asr_proxy.wav`,
        compressed: true,
      };
    }
  } catch {
    // Fallback cleanly to original file if browser decode/resample fails
  } finally {
    try {
      await decodeCtx?.close();
    } catch {
      // ignore close errors
    }
  }
  return { blob: file, fileName: file.name, compressed: false };
}

export async function uploadBrowserAudioFilesForAsr(
  files: File[],
  onProgress?: (pct: number, msg: string) => void
): Promise<string[] | null> {
  if (isTauriRuntime() || files.length === 0) return null;
  const paths: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    onProgress?.(
      50 + Math.round(((i + 0.25) / files.length) * 8),
      `正在生成轻量化语音识别代理音频 (${i + 1}/${files.length}): ${f.name} ...`
    );
    const proxy = await compressBrowserAudioFileForAsr(f);
    onProgress?.(
      50 + Math.round(((i + 0.6) / files.length) * 8),
      `正在上传语音识别代理音频 (${i + 1}/${files.length}): ${proxy.fileName} ...`
    );
    const resp = await fetch(`/api/upload-track?name=${encodeURIComponent(proxy.fileName)}`, {
      method: 'POST',
      body: proxy.blob,
    });
    if (!resp.ok) {
      throw new Error(`上传本地识别缓存失败 (${resp.status})`);
    }
    const data = (await resp.json()) as { ok?: boolean; filePath?: string; error?: string };
    if (!data.ok || !data.filePath) {
      throw new Error(data.error || '未能生成临时识别音频路径');
    }
    paths.push(data.filePath);
  }
  return paths;
}

export interface SidecarSeparatedTrackDto {
  id: string;
  speakerKey?: string;
  name: string;
  role: SpeakerTrack['role'];
  roleLabel: string;
  color: string;
  filePath: string;
  durationMs: number;
  rawLufs: number;
  autoGainDb: number;
  syncOffsetMs: number;
  roomToneStartMs: number;
  roomToneEndMs: number;
  peaks: number[];
  detectedSegments?: DetectedSpeechSegmentDto[];
  isRef?: boolean;
  voiceprintProfileId?: string;
  voiceprintFeatureId?: string;
  voiceprintMatchScore?: number;
}

export interface SidecarCapabilitiesDto {
  ok?: boolean;
  asrReady?: boolean;
  volcEnvConfigured?: boolean;
  volcAccountInfo?: {
    username?: string;
    accountId?: string;
  };
  engines?: Record<string, boolean>;
}

export async function checkSidecarCapabilities(): Promise<SidecarCapabilitiesDto | null> {
  const payloadJson = JSON.stringify({ command: 'check_capabilities' });
  try {
    if (isTauriRuntime()) {
      const raw = await invoke<string>('run_ai_sidecar', { payloadJson });
      return JSON.parse(raw) as SidecarCapabilitiesDto;
    }
    const resp = await fetch('/api/sidecar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payloadJson,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as SidecarCapabilitiesDto;
  } catch {
    return null;
  }
}

export function hydrateSeparatedTracks(
  separated: SidecarSeparatedTrackDto[],
  origTrack?: SpeakerTrack
): SpeakerTrack[] {
  const tauri = isTauriRuntime();
  return separated.map((item, idx) => {
    const rawLufs = typeof item.rawLufs === 'number' ? item.rawLufs : origTrack?.rawLufs ?? -18;
    const hasExplicitGain =
      typeof item.autoGainDb === 'number' &&
      (Math.abs(item.autoGainDb) >= 0.05 || Math.abs(-16 - rawLufs) <= 0.5);
    const autoGainDb = hasExplicitGain
      ? clampTrackAutoGainDb(item.autoGainDb)
      : computeAutoGainDbFromLufs(rawLufs, false);
    return {
      id: item.id || `sp_${idx + 1}`,
      name: item.name || (idx === 0 ? `主持人 (角色1)` : `嘉宾 ${idx} (角色${idx + 1})`),
      role: item.role || (idx === 0 ? 'host' : 'guest'),
      roleLabel:
        item.roleLabel ||
        (item.role === 'host'
          ? '主持人 Host'
          : item.role === 'co_host'
          ? '常驻主播 Co-Host'
          : '飞行嘉宾 Guest'),
      color: item.color || '#3b82f6',
      sourceFileName: origTrack?.sourceFileName,
      sourceFilePath: origTrack?.sourceFilePath,
      filePath: item.filePath,
      audioUrl: buildPodAudioUrl(item.filePath, tauri),
      durationMs: item.durationMs || origTrack?.durationMs,
      rawLufs,
      autoGainDb,
      syncOffsetMs: typeof item.syncOffsetMs === 'number' ? item.syncOffsetMs : 0,
      roomToneStartMs: typeof item.roomToneStartMs === 'number' ? item.roomToneStartMs : 0,
      roomToneEndMs: typeof item.roomToneEndMs === 'number' ? item.roomToneEndMs : 500,
      peaks: Array.isArray(item.peaks) ? item.peaks : origTrack?.peaks ?? [],
      detectedSegments: item.detectedSegments ?? [],
      solo: false,
      muted: false,
      isRef: false,
      voiceprintProfileId: item.voiceprintProfileId,
      voiceprintFeatureId: item.voiceprintFeatureId,
      voiceprintMatchScore: item.voiceprintMatchScore,
    };
  });
}

export interface SidecarTranscribeResponseDto {
  ok?: boolean;
  error?: string;
  engine?: string;
  tracks: Record<string, SidecarTrackTranscribeDto>;
  separatedTracks?: SidecarSeparatedTrackDto[];
  matchedTracks?: Record<
    string,
    {
      profileId?: string;
      featureId?: string;
      speakerName?: string;
      name?: string;
      role?: SpeakerRole;
      score?: number;
    }
  >;
  speakerCount?: number;
  asrModelReady?: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string;
}

let activeSidecarAbortController: AbortController | null = null;

export async function cancelPythonSidecarTranscribe(): Promise<boolean> {
  if (activeSidecarAbortController) {
    try {
      activeSidecarAbortController.abort();
    } catch {
      // ignore
    }
    activeSidecarAbortController = null;
  }
  if (isTauriRuntime()) {
    try {
      await invoke('cancel_ai_sidecar');
      return true;
    } catch (e) {
      console.warn('cancel_ai_sidecar error:', e);
    }
  }
  return true;
}

export async function runPythonSidecarTranscribe(
  tracks: SpeakerTrack[],
  glossary: GlossaryItem[],
  recordingMode: PodcastProjectState['recordingMode'] = 'same_room_sync',
  onProgress?: (pct: number, msg: string) => void,
  asrConfig?: AsrConfig,
  projectName?: string
): Promise<SidecarTranscribeResponseDto | null> {
  const tracksWithPaths = tracks.filter((t) => Boolean(t.filePath));
  if (tracksWithPaths.length === 0) return null;

  activeSidecarAbortController = new AbortController();
  const currentSignal = activeSidecarAbortController.signal;
  const resolvedProjectName =
    (projectName || '').trim() || tracksWithPaths[0]?.name || '多轨转写工程';

  const payload = {
    command: 'transcribe_stems',
    recordingMode,
    glossary,
    projectName: resolvedProjectName,
    asrConfig: asrConfig
      ? {
          provider: asrConfig.provider,
          apiKey: asrConfig.apiKey,
          baseUrl: asrConfig.baseUrl,
          model: asrConfig.model ?? '',
          fallbackToLocal: asrConfig.fallbackToLocal,
          volcUsername: asrConfig.volcUsername ?? '',
          volcAccountId: asrConfig.volcAccountId ?? '',
          volcAccessKeyId: asrConfig.volcAccessKeyId ?? '',
          volcSecretAccessKey: asrConfig.volcSecretAccessKey ?? '',
          volcApiKey: asrConfig.volcApiKey ?? '',
          volcAppId: asrConfig.volcAppId ?? '',
          volcAccessToken: asrConfig.volcAccessToken ?? '',
          volcResourceId: asrConfig.volcResourceId ?? '',
          volcSsdVersion: asrConfig.volcSsdVersion ?? '200',
          xfyunAccent: asrConfig.xfyunAccent ?? 'mandarin',
          enableSingleFileSpeakerSep: asrConfig.enableSingleFileSpeakerSep ?? true,
          mergedTrackAsr: Boolean(asrConfig.mergedTrackAsr),
          useSavedXfyunVoiceprints: asrConfig.useSavedXfyunVoiceprints ?? true,
          cloudProxyUrl: asrConfig.cloudProxyUrl || getCloudBaseUrl(),
          authToken: loadAccountSession()?.token?.trim() || asrConfig.authToken?.trim() || '',
          allowByok: Boolean(asrConfig.allowByok ?? (getCachedAllowByok() && getCachedAiPlatformConfig()?.byokEnabled)),
        }
      : undefined,
    tracks: tracksWithPaths.map((t) => ({
      id: t.id,
      name: t.name,
      role: t.role,
      filePath: t.filePath ?? '',
      syncOffsetMs: t.syncOffsetMs || 0,
      isRef: Boolean(t.isRef),
    })),
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const asrProvider = asrConfig?.provider || 'local_sensevoice';
  const asrModel = asrConfig?.model || asrProvider;
  const totalAudioDurationSec = tracksWithPaths.reduce(
    (sum, t) => sum + Math.max(0, Number(t.durationMs || 0)) / 1000,
    0
  );

  let rawJson = '';
  try {
    if (isTauriRuntime()) {
      rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
    } else {
      const resp = await fetch('/api/sidecar?stream=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
        signal: currentSignal,
      });

    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let pending = '';
      let lastJsonLine = '';

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (trimmed.startsWith('PROGRESS:')) {
          try {
            const pObj = JSON.parse(trimmed.slice('PROGRESS:'.length)) as {
              pct?: number;
              msg?: string;
            };
            if (typeof pObj.pct === 'number' && pObj.msg) {
              onProgress?.(pObj.pct, pObj.msg);
            }
          } catch {
            // Ignore malformed progress line
          }
        } else {
          lastJsonLine = trimmed;
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const parts = pending.split(/\r?\n/);
        pending = parts.pop() ?? '';
        for (const ln of parts) {
          handleLine(ln);
        }
      }
      pending += decoder.decode();
      for (const ln of pending.split(/\r?\n/)) {
        handleLine(ln);
      }
      rawJson = lastJsonLine;
    } else {
      rawJson = await resp.text();
    }

    if (!resp.ok && !rawJson.trim().startsWith('{')) {
      throw new Error(`语音识别服务调用失败 (${resp.status})`);
    }
  }

  const parsed = JSON.parse(rawJson) as SidecarTranscribeResponseDto;
  if (parsed.ok === false) {
    throw new Error(parsed.error || '语音识别服务执行失败');
  }
  if (asrProvider !== 'local_sensevoice') {
    notifyWalletBalanceChanged();
  }
  notifyAiUsageUpdated();
  reportAiTelemetry({
    projectName: resolvedProjectName,
    feature: 'asr_transcribe',
    provider: asrProvider,
    model: asrModel,
    audioDurationSec: totalAudioDurationSec,
    latencyMs: Date.now() - startedAt,
    status: 'success',
  });
  return parsed;
  } catch (err) {
    reportAiTelemetry({
      projectName: resolvedProjectName,
      feature: 'asr_transcribe',
      provider: asrProvider,
      model: asrModel,
      audioDurationSec: totalAudioDurationSec,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    if (activeSidecarAbortController?.signal === currentSignal) {
      activeSidecarAbortController = null;
    }
  }
}

function resolveSidecarLlmConfig(
  feature: 'transcript_analysis' | 'shownotes_generate' | 'live_correction' | 'transcript_optimize',
  fallbackLlm: LlmConfig
): LlmConfig & { forceLocalOnly?: boolean } {
  const platformCfg = getCachedAiPlatformConfig();
  if (platformCfg) {
    return buildLlmConfigForFeature(platformCfg, feature, fallbackLlm);
  }
  const hasKey = Boolean(fallbackLlm.apiKey?.trim());
  const allowByok = fallbackLlm.allowByok ?? hasKey;
  const preferCloudProxy = fallbackLlm.preferCloudProxy ?? (!hasKey || !allowByok);
  const authToken = loadAccountSession()?.token?.trim() || fallbackLlm.authToken?.trim() || undefined;
  return {
    ...fallbackLlm,
    apiKey: allowByok && !preferCloudProxy ? fallbackLlm.apiKey : '',
    cloudProxyUrl: fallbackLlm.cloudProxyUrl || getCloudBaseUrl(),
    preferCloudProxy,
    allowByok,
    ...(authToken ? { authToken } : {}),
  };
}

export async function runPythonSidecarAnalysis(
  state: PodcastProjectState
): Promise<Record<string, unknown> | null> {
  const effectiveLlm = resolveSidecarLlmConfig('transcript_analysis', state.llmConfig);
  const payload = {
    command: 'analyze_transcript',
    tracks: state.tracks,
    glossary: state.glossary,
    highlightConstraints: {
      minClipSec: state.minClipSec,
      maxClipSec: state.maxClipSec,
      targetTotalSec: state.targetTotalHighlightSec,
    },
    llmConfig: effectiveLlm,
    asrConfig: {
      provider: state.asrConfig?.provider,
      apiKey: state.asrConfig?.apiKey,
    },
    blocks: state.blocks.map((b) => ({
      blockId: b.blockId,
      speakerId: b.speakerId,
      tokens: b.tokens.map((t) => ({
        id: t.id,
        type: t.type,
        text: t.text,
        startMs: t.sourceStartMs,
        endMs: t.sourceEndMs,
        deleted: Boolean(t.deleted),
        bleeped: Boolean(t.bleeped),
      })),
    })),
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(payloadJson);

  try {
    let result: Record<string, unknown> | null = null;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as Record<string, unknown>;
    } else {
      const resp = await fetch('/api/sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
      if (!resp.ok) {
        reportAiTelemetry({
          projectName: state.projectTitle,
          feature: 'transcript_analysis',
          provider,
          model,
          inputTokens,
          outputTokens: 0,
          latencyMs: Date.now() - startedAt,
          status: 'error',
          errorMessage: `HTTP_${resp.status}`,
        });
        return null;
      }
      result = (await resp.json()) as Record<string, unknown>;
    }

    if (provider !== 'local_sensevoice') {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'transcript_analysis',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result || {})),
      latencyMs: Date.now() - startedAt,
      status: 'success',
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'transcript_analysis',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export type TranscriptOptimizeMode = 'both' | 'text_only' | 'timestamp_only';

export interface OptimizedTokenDto {
  id: string;
  type: 'word' | 'silence' | 'laughter';
  text: string;
  origAsrText?: string;
  sourceStartMs: number;
  sourceEndMs: number;
  durationSec: number;
  origDurationSec: number;
  deleted?: boolean;
  bleeped?: boolean;
  fillerTag?: 'pure' | 'semantic_keep';
  correctedStatus?: 'ai_applied' | 'manual' | null;
  aiSuggestedText?: string;
}

export interface OptimizedBlockDiff {
  blockId: string;
  speakerId: string;
  speakerName: string;
  originalText: string;
  optimizedText: string;
  originalStartMs: number;
  originalEndMs: number;
  optimizedStartMs: number;
  optimizedEndMs: number;
  avgShiftMs: number;
  textChanged: boolean;
  timestampChanged: boolean;
  acousticRefined: boolean;
  reason?: string;
  optimizedTokens: OptimizedTokenDto[];
}

export interface TranscriptOptimizeResponse {
  engine: string;
  mode: TranscriptOptimizeMode;
  usedProvider: string;
  usedModel: string;
  acousticRefined: boolean;
  totalBlocks: number;
  textOptimizedCount: number;
  timestampOptimizedCount: number;
  avgTimestampShiftMs: number;
  fallbackReason?: string;
  diffs: OptimizedBlockDiff[];
}

export async function runPythonSidecarOptimizeTranscript(
  state: PodcastProjectState,
  options?: {
    mode?: TranscriptOptimizeMode;
    targetTrackId?: string;
    skipManualCorrected?: boolean;
    llmOverride?: LlmConfig & { forceLocalOnly?: boolean };
  }
): Promise<TranscriptOptimizeResponse> {
  const mode: TranscriptOptimizeMode = options?.mode ?? 'both';
  const targetTrackId = options?.targetTrackId ?? 'all';
  const skipManualCorrected = Boolean(options?.skipManualCorrected);
  const effectiveLlm =
    options?.llmOverride ?? resolveSidecarLlmConfig('transcript_optimize', state.llmConfig);

  const trackNameMap = new Map(state.tracks.map((t) => [t.id, t.name || t.roleLabel || t.id]));
  const candidateBlocks = state.blocks.filter((b) => {
    if (targetTrackId !== 'all' && b.speakerId !== targetTrackId) return false;
    if (b.tokens.length === 0) return false;
    if (
      skipManualCorrected &&
      b.tokens.every((t) => t.correctedStatus === 'manual' || t.deleted)
    ) {
      return false;
    }
    return true;
  });

  const payload = {
    command: 'optimize_transcript',
    mode,
    projectTitle: state.projectTitle,
    glossary: state.glossary,
    tracks: state.tracks
      .filter((t) => !t.isRef)
      .map((t) => ({
        id: t.id,
        name: t.name,
        filePath: t.filePath || t.sourceFilePath || '',
      })),
    llmConfig: effectiveLlm,
    blocks: candidateBlocks.map((b) => ({
      blockId: b.blockId,
      speakerId: b.speakerId,
      speakerName: trackNameMap.get(b.speakerId) || b.speakerId,
      tokens: b.tokens.map((t) => ({
        id: t.id,
        type: t.type,
        text: t.text,
        origAsrText: t.origAsrText,
        startMs: t.sourceStartMs,
        endMs: t.sourceEndMs,
        deleted: Boolean(t.deleted),
        bleeped: Boolean(t.bleeped),
        fillerTag: t.fillerTag,
        correctedStatus: t.correctedStatus ?? null,
      })),
    })),
  };

  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(payloadJson);

  try {
    let result: TranscriptOptimizeResponse;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as TranscriptOptimizeResponse;
    } else {
      const resp = await fetch('/api/sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        throw new Error(errBody || `HTTP_${resp.status}`);
      }
      result = (await resp.json()) as TranscriptOptimizeResponse;
    }

    if (provider !== 'local_sensevoice') {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'transcript_optimize',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result || {})),
      latencyMs: Date.now() - startedAt,
      status: 'success',
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'transcript_optimize',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export interface SidecarShownotesPayload {
  episodeTitle?: string;
  titleOptions?: Array<{ style?: string; label?: string; title?: string }>;
  summary?: string;
  timeline?: Array<{ timeSec?: number; title?: string; summary?: string }>;
  references?: Array<{ category?: string; title?: string; note?: string }>;
  activitySuggestion?: { title?: string; description?: string; posterSlogan?: string };
  benefitsSuggestion?: Array<{ title?: string; description?: string }>;
}

export interface ContentSegmentInput {
  startSec: number;
  timeLabel: string;
  chapterTitles: string[];
  excerpt: string;
}

export interface SidecarShownotesResponse {
  engine: string;
  shownotes: SidecarShownotesPayload | null;
  fallbackReason?: string;
}

export interface SidecarShownotesGuestInput {
  name: string;
  roleLabel?: string;
  bio?: string;
}

export async function runPythonSidecarShownotes(
  state: PodcastProjectState,
  srtTranscript: string,
  guests?: SidecarShownotesGuestInput[],
  targetSection?: 'meta' | 'summary' | 'timeline' | 'references'
): Promise<SidecarShownotesResponse | null> {
  const effectiveLlm = resolveSidecarLlmConfig('shownotes_generate', state.llmConfig);
  const effectiveGuests: SidecarShownotesGuestInput[] =
    guests && guests.length > 0
      ? guests.map((g) => ({
          name: g.name,
          roleLabel: g.roleLabel,
          bio: g.bio,
        }))
      : [
          ...(state.shownotes?.guests ?? []).map((g) => ({
            name: g.name,
            roleLabel: g.roleLabel,
            bio: g.bio,
          })),
          ...state.tracks
            .filter((t) => !t.isRef && t.name.trim())
            .map((t) => ({
              name: t.name,
              roleLabel: t.role === 'host' ? '主播' : '嘉宾',
            })),
        ];
  const payload = {
    command: 'generate_shownotes',
    projectTitle: state.projectTitle,
    srtTranscript,
    guests: effectiveGuests,
    ...(targetSection ? { targetSection } : {}),
    llmConfig: effectiveLlm,
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(srtTranscript);

  try {
    let result: SidecarShownotesResponse;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as SidecarShownotesResponse;
    } else {
      const resp = await fetch('/api/sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
      if (!resp.ok) {
        reportAiTelemetry({
          projectName: state.projectTitle,
          feature: 'shownotes_generate',
          provider,
          model,
          inputTokens,
          outputTokens: 0,
          latencyMs: Date.now() - startedAt,
          status: 'error',
          errorMessage: `HTTP_${resp.status}`,
        });
        return {
          engine: 'local_fallback',
          shownotes: null,
          fallbackReason: `HTTP_${resp.status}`,
        };
      }
      result = (await resp.json()) as SidecarShownotesResponse;
    }

    if (provider !== 'local_sensevoice' && result?.shownotes) {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'shownotes_generate',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result.shownotes || {})),
      latencyMs: Date.now() - startedAt,
      status: 'success',
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: state.projectTitle,
      feature: 'shownotes_generate',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export interface SidecarLiveSpeakerAnalysisResponseDto {
  ok?: boolean;
  error?: string;
  engine: string;
  reassignments: Array<{
    utteranceId: string;
    speakerId: string;
    speakerSource: 'content' | 'hybrid';
    contentConfidence: number;
    reason: string;
  }>;
  speakerProfiles: Array<{
    speakerId: string;
    inferredName?: string;
    inferredIdentity?: string;
    evidence?: string;
    confidence?: number;
  }>;
  duplicateHints?: LiveContentDuplicateHint[];
  newSpeakers?: LiveSpeaker[];
  summary?: string;
  fallbackReason?: string;
}

export async function analyzeLiveSpeakersByContent(params: {
  scenario: LiveScenario;
  prep: LiveSessionPrep | null;
  speakers: LiveSpeaker[];
  utterances: LiveUtterance[];
  mode: LiveSpeakerAnalysisMode;
  allowNewSpeakers?: boolean;
  projectState: PodcastProjectState;
}): Promise<SidecarLiveSpeakerAnalysisResponseDto> {
  const effectiveLlm = resolveSidecarLlmConfig('transcript_analysis', params.projectState.llmConfig);

  const payload = {
    command: 'analyze_live_speakers',
    scenario: params.scenario,
    prep: params.prep ?? {},
    speakers: params.speakers,
    utterances: params.utterances.map((u) => ({
      id: u.id,
      text: u.text,
      startMs: u.startMs,
      endMs: u.endMs,
      speakerId: u.speakerId,
      speakerLabel: u.speakerLabel,
      speakerSource: u.speakerSource,
      voiceprintCluster: u.voiceprintCluster,
      voiceprintConfidence: u.voiceprintConfidence,
    })),
    mode: params.mode,
    allowNewSpeakers: Boolean(params.allowNewSpeakers),
    llmConfig: effectiveLlm,
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(payloadJson);

  try {
    let result: SidecarLiveSpeakerAnalysisResponseDto;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as SidecarLiveSpeakerAnalysisResponseDto;
    } else {
      const resp = await fetch('/api/sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
      if (!resp.ok) {
        throw new Error(`内容发言人分析请求失败 (HTTP_${resp.status})`);
      }
      result = (await resp.json()) as SidecarLiveSpeakerAnalysisResponseDto;
    }

    if (provider !== 'local_sensevoice' && result.ok !== false) {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || '录制模式分析',
      feature: 'live_speaker_analysis',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result)),
      latencyMs: Date.now() - startedAt,
      status: result.ok === false ? 'error' : 'success',
      errorMessage: result.error,
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || '录制模式分析',
      feature: 'live_speaker_analysis',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export interface SidecarLiveLogicMapResponseDto {
  ok: boolean;
  logicMap?: LiveAiLogicMap;
  engine?: string;
  error?: string;
}

export async function generateLiveLogicMapWithAi(params: {
  scenario: LiveScenario;
  title: string;
  prep: LiveSessionPrep | null;
  speakers: LiveSpeaker[];
  utterances: LiveUtterance[];
  profile: LiveProfile;
  outline: LiveOutlineItem[];
  keyPoints: string[];
  prevLogicMap?: LiveAiLogicMap | null;
  projectState: PodcastProjectState;
}): Promise<SidecarLiveLogicMapResponseDto> {
  const effectiveLlm = resolveSidecarLlmConfig('transcript_analysis', params.projectState.llmConfig);

  const payload = {
    command: 'generate_live_logic_map',
    scenario: params.scenario,
    title: params.title,
    prep: params.prep ?? {},
    speakers: params.speakers,
    utterances: params.utterances.map((u) => ({
      id: u.id,
      text: u.text,
      startMs: u.startMs,
      endMs: u.endMs,
      speakerId: u.speakerId,
    })),
    profile: params.profile,
    outline: params.outline,
    keyPoints: params.keyPoints,
    prevLogicMap: params.prevLogicMap ?? null,
    llmConfig: effectiveLlm,
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(payloadJson);

  try {
    let result: SidecarLiveLogicMapResponseDto;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as SidecarLiveLogicMapResponseDto;
    } else {
      const resp = await fetch('/api/sidecar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadJson,
      });
      if (!resp.ok) {
        throw new Error(`AI 生成逻辑连接导图失败 (HTTP_${resp.status})`);
      }
      result = (await resp.json()) as SidecarLiveLogicMapResponseDto;
    }

    if (provider !== 'local_sensevoice' && result.ok !== false) {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || params.title || '逻辑连接导图',
      feature: 'live_insight',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result)),
      latencyMs: Date.now() - startedAt,
      status: result.ok === false ? 'error' : 'success',
      errorMessage: result.error,
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || params.title || '逻辑连接导图',
      feature: 'live_insight',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export interface SidecarDiaryChatResponseDto {
  ok: boolean;
  reply?: string;
  storyAdvice?: string[];
  engine?: string;
  error?: string;
}

export async function chatDiaryWithAi(params: {
  title: string;
  prep: LiveSessionPrep | null;
  utterances: LiveUtterance[];
  outline: LiveOutlineItem[];
  chatHistory: Array<{ role: 'user' | 'assistant'; text: string }>;
  userMessage: string;
  elapsedMs: number;
  projectState: PodcastProjectState;
}): Promise<SidecarDiaryChatResponseDto> {
  const effectiveLlm = resolveSidecarLlmConfig('transcript_analysis', params.projectState.llmConfig);
  const payload = {
    command: 'diary_chat',
    title: params.title,
    prep: params.prep ?? {},
    diarySummary: params.prep?.diarySummary ?? '',
    utterances: params.utterances.map((u) => ({
      id: u.id,
      text: u.text,
      startMs: u.startMs,
      endMs: u.endMs,
    })),
    outline: params.outline,
    chatHistory: params.chatHistory.slice(-10),
    userMessage: params.userMessage,
    elapsedMs: params.elapsedMs,
    llmConfig: effectiveLlm,
  };
  const payloadJson = JSON.stringify(payload);
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(payloadJson);

  try {
    let result: SidecarDiaryChatResponseDto;
    if (isTauriRuntime()) {
      const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
      result = JSON.parse(rawJson) as SidecarDiaryChatResponseDto;
    } else {
      const pending = params.outline.filter((o) => o.status !== 'covered');
      const hint = pending[0]?.text ? `接下来可以展开讲讲「${pending[0].text}」。` : '今天的事情概要已基本覆盖！';
      result = {
        ok: true,
        reply: `我在这儿听着呢！你已经录了 ${params.utterances.length} 段。${hint}试着说说当时最打动你的一个小细节或内心想法吧。`,
        storyAdvice: ['加入当时的环境细节与人物反应，故事会更有画面感。'],
        engine: 'browser_diary_coach',
      };
    }

    if (provider !== 'local_sensevoice' && result.ok !== false) {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || params.title || '声音日记对话',
      feature: 'live_insight',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result)),
      latencyMs: Date.now() - startedAt,
      status: result.ok === false ? 'error' : 'success',
      errorMessage: result.error,
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: params.projectState.projectTitle || params.title || '声音日记对话',
      feature: 'live_insight',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

function triggerBrowserBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * 保存文本或 JSON 文件（Tauri 弹出原生保存框，浏览器自动触发下载）。
 */
export async function saveTextOrJsonFile(
  defaultFilename: string,
  content: string,
  filterName = 'JSON 配置文件',
  extensions: string[] = ['json']
): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
    const chosen = await saveDialog({
      defaultPath: defaultFilename,
      filters: [{ name: filterName, extensions }],
    });
    if (!chosen) return null;
    try {
      return await invoke<string>('save_project_file', {
        filePath: chosen,
        contentJson: content,
      });
    } catch {
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      await writeTextFile(chosen, content);
      return chosen;
    }
  }

  triggerBrowserBlobDownload(
    defaultFilename,
    new Blob([content], { type: 'application/json;charset=utf-8' })
  );
  return defaultFilename;
}

/**
 * 将 PNG DataURL 保存为本地图片文件。
 */
export async function savePngDataUrlFile(
  defaultFilename: string,
  dataUrl: string
): Promise<string | null> {
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!base64) {
    throw new Error('PNG 图像渲染结果为空');
  }
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }

  if (isTauriRuntime()) {
    const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
    const chosen = await saveDialog({
      defaultPath: defaultFilename,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    });
    if (!chosen) return null;
    const targetPath = chosen.toLowerCase().endsWith('.png') ? chosen : `${chosen}.png`;
    try {
      return await invoke<string>('save_binary_file', {
        filePath: targetPath,
        bytes: Array.from(bytes),
      });
    } catch {
      const { writeFile } = await import('@tauri-apps/plugin-fs');
      await writeFile(targetPath, bytes);
      return targetPath;
    }
  }

  triggerBrowserBlobDownload(
    defaultFilename,
    new Blob([bytes], { type: 'image/png' })
  );
  return defaultFilename;
}

/**
 * 打开并读取本地 JSON 配置文件（Tauri 弹出原生文件框，浏览器返回 null 以便走 <input type="file">）。
 */
export async function openJsonConfigFileNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
  const selected = await openDialog({
    multiple: false,
    filters: [{ name: '剪辑习惯配置文件', extensions: ['json'] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  const { readTextFile } = await import('@tauri-apps/plugin-fs');
  return await readTextFile(selected);
}

export interface SavePodcraftProjectResult {
  savedPath: string;
  savedAt: string;
  subtitleFilePath?: string;
  subtitleRelativePath?: string;
  subtitleContentHash?: string;
  subtitleSyncedAt?: string;
  subtitleCueCount?: number;
}

/**
 * Saves current project as a .podcraft file (supports Save in-place & Save As in Tauri,
 * or .podcraft file download in Browser). Returns saved path/filename, or null if user cancelled.
 */
export async function savePodcraftProject(
  state: PodcastProjectState,
  forceSaveAs = false
): Promise<SavePodcraftProjectResult | null> {
  const safeBase = (state.projectTitle || '未命名播客工程').replace(/[/\\?%*:|"<>]/g, '_');

  if (isTauriRuntime()) {
    let targetPath = !forceSaveAs ? state.projectFilePath : undefined;
    if (!targetPath) {
      const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
      const chosen = await saveDialog({
        defaultPath: `${safeBase}.podcraft`,
        filters: [{ name: 'PodCraft 播客工程文件', extensions: ['podcraft'] }],
      });
      if (!chosen) return null;
      targetPath = chosen.endsWith('.podcraft') ? chosen : `${chosen}.podcraft`;
    }

    const nowIso = new Date().toISOString();
    const targetDir = getParentDirPath(targetPath);
    let nextSubPath = state.subtitleFilePath;
    let nextSubRel = state.subtitleRelativePath;
    let nextSubHash = state.subtitleContentHash;
    let nextSubSyncedAt = state.subtitleSyncedAt;
    let subtitleCueCount: number | undefined;

    if (state.subtitleFilePath || state.subtitleRelativePath) {
      let targetSrtPath = '';
      if (forceSaveAs && targetDir) {
        const baseName = getBaseNameWithoutExt(targetPath) || safeBase;
        targetSrtPath = joinPathCrossPlatform(targetDir, `${baseName}.srt`);
      } else if (targetDir && state.subtitleRelativePath) {
        targetSrtPath = joinPathCrossPlatform(targetDir, state.subtitleRelativePath);
      } else if (state.subtitleFilePath) {
        targetSrtPath = state.subtitleFilePath;
      }

      if (targetSrtPath) {
        const srtContent = buildCompanionSrtFromProjectState(state);
        if (srtContent.trim()) {
          try {
            await invoke<string>('save_project_file', {
              filePath: targetSrtPath,
              contentJson: srtContent,
            });
            nextSubPath = targetSrtPath;
            nextSubRel = computeRelativePathFromDir(targetDir, targetSrtPath);
            nextSubHash = computeSubtitleContentHash(srtContent);
            nextSubSyncedAt = nowIso;
            subtitleCueCount = parseSubtitleDocument(
              srtContent,
              targetSrtPath.split(/[/\\]/).pop() || 'subtitles.srt'
            ).cues.length;
          } catch (err) {
            console.warn('同步保存伴随 SRT 字幕失败:', err);
          }
        }
      }
    }

    const tracksWithRel = targetDir
      ? state.tracks.map((tr) => ({
          ...tr,
          relativeFilePath:
            tr.relativeFilePath ??
            computeRelativePathFromDir(targetDir, tr.filePath || tr.sourceFilePath),
        }))
      : state.tracks;

    const stateToWrite: PodcastProjectState = {
      ...state,
      tracks: tracksWithRel,
      subtitleFilePath: nextSubPath,
      subtitleRelativePath: nextSubRel,
      subtitleContentHash: nextSubHash,
      subtitleSyncedAt: nextSubSyncedAt,
      mergedAudioRelativePath:
        state.mergedAudioRelativePath ??
        computeRelativePathFromDir(targetDir, state.mergedAudioPath),
    };

    const contentJson = serializeProjectToPodcraftJson(stateToWrite, targetPath);
    const savedPath = await invoke<string>('save_project_file', {
      filePath: targetPath,
      contentJson,
    });
    return {
      savedPath,
      savedAt: nowIso,
      subtitleFilePath: nextSubPath,
      subtitleRelativePath: nextSubRel,
      subtitleContentHash: nextSubHash,
      subtitleSyncedAt: nextSubSyncedAt,
      subtitleCueCount,
    };
  }

  // Browser environment: download .podcraft JSON directly
  const filename = `${safeBase}.podcraft`;
  const contentJson = serializeProjectToPodcraftJson(state, filename);
  triggerBrowserBlobDownload(
    filename,
    new Blob([contentJson], { type: 'application/json;charset=utf-8' })
  );
  return { savedPath: filename, savedAt: new Date().toISOString() };
}

interface CompanionSubtitleDto {
  filePath: string;
  fileName: string;
  bytes: number[];
}

async function hydrateOpenedPodcraftProjectNative(
  project: PodcastProjectState,
  filePath: string
): Promise<PodcastProjectState> {
  const projectDir = getParentDirPath(filePath);
  let working: PodcastProjectState = {
    ...project,
    projectFilePath: filePath,
  };

  // 1. 通过相对路径优先找回便携移动后的分轨 / 合并音频文件
  if (projectDir && working.tracks.length > 0) {
    const candidateGroups: string[][] = working.tracks.map((tr) => {
      const list: string[] = [];
      if (tr.relativeFilePath) {
        list.push(joinPathCrossPlatform(projectDir, tr.relativeFilePath));
      }
      if (tr.filePath) list.push(tr.filePath);
      if (tr.sourceFilePath && tr.sourceFilePath !== tr.filePath) {
        list.push(tr.sourceFilePath);
      }
      return list;
    });
    const hasMerged = Boolean(working.mergedAudioPath || working.mergedAudioRelativePath);
    if (hasMerged) {
      const mList: string[] = [];
      if (working.mergedAudioRelativePath) {
        mList.push(joinPathCrossPlatform(projectDir, working.mergedAudioRelativePath));
      }
      if (working.mergedAudioPath) mList.push(working.mergedAudioPath);
      candidateGroups.push(mList);
    }

    try {
      const resolved = await invoke<Array<string | null>>('resolve_existing_file_paths', {
        candidateGroups,
      });
      if (Array.isArray(resolved)) {
        const nextTracks = working.tracks.map((tr, idx) => {
          const hit = resolved[idx];
          if (!hit) return tr;
          const rel = tr.relativeFilePath ?? computeRelativePathFromDir(projectDir, hit);
          if (hit === tr.filePath && tr.audioUrl) {
            return rel !== tr.relativeFilePath ? { ...tr, relativeFilePath: rel } : tr;
          }
          return {
            ...tr,
            filePath: hit,
            sourceFilePath: hit,
            sourceFileName: hit.split(/[/\\]/).pop() || tr.sourceFileName,
            relativeFilePath: rel,
            audioUrl: buildPodAudioUrl(hit, true),
          };
        });
        let nextMerged = working.mergedAudioPath;
        if (hasMerged) {
          const mergedHit = resolved[working.tracks.length];
          if (mergedHit) nextMerged = mergedHit;
        }
        working = {
          ...working,
          tracks: nextTracks,
          mergedAudioPath: nextMerged,
          mergedAudioRelativePath:
            working.mergedAudioRelativePath ?? computeRelativePathFromDir(projectDir, nextMerged),
        };
      }
    } catch (err) {
      console.warn('解析工程相对路径失败，保留原路径:', err);
    }
  }

  // 2. 若音轨缺少波形峰值 peaks 或响度尚未校准（例如 Sidecar 兜底写入或旧版工程），在打开时自动完成 DSP 水合与响度补测
  const tracksNeedingInspect = working.tracks.filter((tr) => trackNeedsLoudnessMeasurement(tr));
  const hadMissingPeaks = tracksNeedingInspect.some((tr) => !tr.peaks || tr.peaks.length === 0);
  if (tracksNeedingInspect.length > 0) {
    try {
      const inspected = await inspectAndAlignNativeTracks(
        working.recordingMode,
        tracksNeedingInspect.map((tr) => ({
          id: tr.id,
          name: tr.name,
          role: tr.role,
          color: tr.color,
          filePath: tr.filePath!,
          isRef: Boolean(tr.isRef),
        }))
      );
      if (inspected && inspected.length > 0) {
        const inspectedById = new Map(inspected.map((t) => [t.id, t]));
        const hydratedTracks = working.tracks.map((tr) => {
          const hit = inspectedById.get(tr.id);
          if (!hit) return tr;
          const keepExistingPeaks = Boolean(tr.peaks && tr.peaks.length > 0);
          return {
            ...tr,
            durationMs: hit.durationMs || tr.durationMs,
            rawLufs: hit.rawLufs,
            autoGainDb: hit.autoGainDb,
            roomToneStartMs: keepExistingPeaks ? tr.roomToneStartMs : hit.roomToneStartMs,
            roomToneEndMs: keepExistingPeaks ? tr.roomToneEndMs : hit.roomToneEndMs,
            peaks: keepExistingPeaks ? tr.peaks : hit.peaks,
            detectedSegments: keepExistingPeaks ? tr.detectedSegments : hit.detectedSegments,
            audioUrl: hit.audioUrl || tr.audioUrl,
          };
        });
        const refinedBlocks =
          hadMissingPeaks && working.blocks.length > 0
            ? refineProjectBlocksWithWaveform(working.blocks, hydratedTracks, working.recordingMode)
            : working.blocks;
        working = {
          ...working,
          tracks: hydratedTracks,
          blocks: refinedBlocks,
          emotionCurve: hadMissingPeaks
            ? computeEmotionCurveFromTracks(hydratedTracks, refinedBlocks)
            : working.emotionCurve,
        };
      }
    } catch (err) {
      console.warn('打开工程时波形/响度水合失败（继续打开工程）:', err);
    }
  }

  // 3. 自动探测并挂载关联 .srt 字幕文件
  const srtCandidates = buildCompanionSubtitleCandidates(working, filePath);
  if (srtCandidates.length > 0) {
    try {
      const dto = await invoke<CompanionSubtitleDto | null>('read_companion_subtitle', {
        candidates: srtCandidates,
      });
      if (dto && Array.isArray(dto.bytes)) {
        const srtText = decodeSubtitleBytes(new Uint8Array(dto.bytes));
        working = mountCompanionSrtOntoProject(working, srtText, dto.filePath);
      }
    } catch (err) {
      console.warn('自动挂载伴随 SRT 字幕失败:', err);
    }
  }

  return working;
}

/**
 * Opens a .podcraft project file via native macOS dialog (Tauri) with real-time progress events.
 */
export async function openPodcraftProjectNative(): Promise<PodcastProjectState | null> {
  if (!isTauriRuntime()) return null;
  await ensureNativeAudioServerPort();
  const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
  const selected = await openDialog({
    multiple: false,
    filters: [{ name: 'PodCraft 播客工程文件', extensions: ['podcraft', 'json'] }],
  });
  if (!selected || Array.isArray(selected)) return null;

  const rawJson = await invoke<string>('load_project_file', {
    filePath: selected,
  });
  const parsed = parsePodcraftProjectJson(rawJson, selected, true);
  return await hydrateOpenedPodcraftProjectNative(parsed, selected);
}

/**
 * Loads a .podcraft project directly from an absolute file path (e.g. system open-file event or double click).
 */
export async function loadPodcraftProjectFromPath(filePath: string): Promise<PodcastProjectState> {
  await ensureNativeAudioServerPort();
  const rawJson = await invoke<string>('load_project_file', {
    filePath,
  });
  const parsed = parsePodcraftProjectJson(rawJson, filePath, true);
  return await hydrateOpenedPodcraftProjectNative(parsed, filePath);
}

/**
 * 轻量读取并解析本地或云端 .podcraft 工程文件（仅解析文稿、音轨元数据、剪辑进度与 Shownotes，不加载音频流），
 * 用于节目策划单切换单集时实时计算全生命周期状态。
 */
export async function peekPodcraftProjectFromPathOrUrl(
  pathOrUrl: string
): Promise<PodcastProjectState | null> {
  const target = (pathOrUrl || '').trim();
  if (!target) return null;

  if (/^https?:\/\//i.test(target)) {
    const resp = await fetch(target);
    if (!resp.ok) {
      throw new Error(`加载云端工程失败 (HTTP ${resp.status})`);
    }
    const rawJson = await resp.text();
    return parsePodcraftProjectJson(rawJson, target, false);
  }

  if (!isTauriRuntime()) {
    return null;
  }
  const rawJson = await invoke<string>('load_project_file', {
    filePath: target,
  });
  return parsePodcraftProjectJson(rawJson, target, true);
}

/**
 * Retrieves pending file to open from application cold start if launched via double-clicking a .podcraft file.
 */
export async function getPendingOpenFileNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('get_pending_open_file');
}

/**
 * Registers macOS LaunchServices file association for .podcraft files.
 */
export async function registerFileAssociationNative(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('register_file_association');
}

/**
 * Decodes subtitle bytes supporting UTF-8 (with/without BOM), UTF-16LE/BE, and GB18030/GBK.
 */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

/**
 * Opens a third-party subtitle / proofread transcript file (.srt/.vtt/.ass/.ssa/.lrc/.txt/.md/.json) via native macOS dialog.
 */
export async function openSubtitleFileNative(): Promise<{
  fileName: string;
  content: string;
} | null> {
  if (!isTauriRuntime()) return null;
  await ensureNativeAudioServerPort();
  const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
  const selected = await openDialog({
    multiple: false,
    title: '选择第三方字幕或校对文稿文件',
    filters: [
      {
        name: '字幕与文稿文件 (.srt / .vtt / .ass / .lrc / .txt / .md / .json)',
        extensions: ['srt', 'vtt', 'ass', 'ssa', 'lrc', 'txt', 'md', 'json', 'bcc'],
      },
    ],
  });
  if (!selected || Array.isArray(selected)) return null;
  const fileName = selected.split(/[/\\]/).pop() || selected;
  const rawBytes = await invoke<number[]>('read_subtitle_bytes', {
    filePath: selected,
  });
  const content = decodeSubtitleBytes(new Uint8Array(rawBytes));
  return { fileName, content };
}

/**
 * Opens a speech PPT (.pptx) or outline/teleprompter (.md/.txt) file via native macOS dialog.
 */
export async function openSpeechMaterialFileNative(): Promise<{
  fileName: string;
  ext: string;
  bytes: Uint8Array;
} | null> {
  if (!isTauriRuntime()) return null;
  const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
  const selected = await openDialog({
    multiple: false,
    title: '导入演讲 PPT 或大纲文件',
    filters: [
      {
        name: 'PPT 与大纲文件 (.pptx / .md / .txt)',
        extensions: ['pptx', 'md', 'txt'],
      },
    ],
  });
  if (!selected || Array.isArray(selected)) return null;
  const fileName = selected.split(/[/\\]/).pop() || selected;
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const rawBytes = await invoke<number[]>('read_subtitle_bytes', {
    filePath: selected,
  });
  return { fileName, ext, bytes: new Uint8Array(rawBytes) };
}

/**
 * Reads a browser File object for third-party subtitle alignment with automatic UTF-8/UTF-16/GB18030 decoding.
 */
export async function readSubtitleBrowserFile(
  file: File
): Promise<{ fileName: string; content: string }> {
  const buf = await file.arrayBuffer();
  const content = decodeSubtitleBytes(new Uint8Array(buf));
  return { fileName: file.name, content };
}

/**
 * Reads a .podcraft File in Browser mode with smooth percentage progress updates.
 */
export function readPodcraftProjectBrowserFile(
  file: File,
  onProgress: (pct: number, msg: string) => void
): Promise<PodcastProjectState> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(82, Math.max(10, Math.round((ev.loaded / ev.total) * 80)));
        onProgress(pct, `正在加载工程文件 (${Math.round((ev.loaded / ev.total) * 100)}%): ${file.name}`);
      }
    };
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.onload = () => {
      try {
        onProgress(90, '正在解析音轨峰值、文稿切片与剪辑状态...');
        const raw = String(reader.result ?? '');
        const parsed = parsePodcraftProjectJson(raw, file.name, isTauriRuntime());
        const isLocalDev =
          typeof window !== 'undefined' &&
          (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1');
        if (isLocalDev && parsed.subtitleFilePath) {
          const candidates = buildCompanionSubtitleCandidates(parsed);
          fetch('/api/companion-subtitle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ candidates }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((data: { found?: boolean; filePath?: string; content?: string } | null) => {
              onProgress(100, '工程加载完成');
              if (data?.found && data.filePath && typeof data.content === 'string') {
                resolve(mountCompanionSrtOntoProject(parsed, data.content, data.filePath));
              } else {
                resolve(parsed);
              }
            })
            .catch(() => {
              onProgress(100, '工程加载完成');
              resolve(parsed);
            });
          return;
        }
        onProgress(100, '工程加载完成');
        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    };
    onProgress(8, `正在读取工程文件: ${file.name} ...`);
    reader.readAsText(file, 'utf-8');
  });
}

export async function exportMasteredPodcastAudio(
  state: PodcastProjectState,
  format: 'wav' | 'mp3' = 'mp3'
): Promise<string> {
  if (state.tracks.length === 0 || state.blocks.length === 0) {
    throw new Error('当前工程暂无已导入的音频轨道或文稿，请先导入音频！');
  }

  const keepSegments = buildEdlKeepSegments(state);
  const safeBase = (state.projectTitle || 'PodCraft_Master').replace(/[/\\?%*:|"<>]/g, '_');

  if (isTauriRuntime()) {
    const tracksWithPaths = state.tracks.filter((t) => Boolean(t.filePath));
    if (tracksWithPaths.length === 0) {
      throw new Error('当前工程音轨未关联本地音频文件路径，请重新导入本地音频轨道');
    }

    const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
    const chosenOut = await saveDialog({
      defaultPath: `${safeBase}.${format}`,
      filters: [
        {
          name: format === 'mp3' ? 'MP3 音频 (.mp3)' : 'WAV 音频 (.wav)',
          extensions: [format],
        },
      ],
    });
    if (!chosenOut) {
      throw new Error('已取消导出');
    }

    const expectedExt = `.${format}`;
    const finalOutPath = chosenOut.toLowerCase().endsWith(expectedExt)
      ? chosenOut
      : `${chosenOut}${expectedExt}`;

    const activeIntervals: Array<{
      trackId: string;
      startMs: number;
      endMs: number;
      isLaughterOrOverlap: boolean;
    }> = [];
    const primaryIntervals: Array<{ trackId: string; startMs: number; endMs: number }> = [];
    const trackMutes: Array<{ trackId: string; startMs: number; endMs: number }> = [];
    const redactions: Array<{ startMs: number; endMs: number; style: string }> = [];

    for (const tm of state.trackMuteRanges ?? []) {
      if (tm.sourceEndMs > tm.sourceStartMs) {
        trackMutes.push({
          trackId: tm.trackId,
          startMs: tm.sourceStartMs,
          endMs: tm.sourceEndMs,
        });
      }
    }

    for (const b of state.blocks) {
      if (b.overlapNote?.muted) {
        trackMutes.push({
          trackId: b.overlapNote.speakerId,
          startMs: b.overlapNote.sourceStartMs,
          endMs: b.overlapNote.sourceEndMs,
        });
      } else if (b.overlapNote) {
        primaryIntervals.push({
          trackId: b.speakerId,
          startMs: b.overlapNote.sourceStartMs,
          endMs: b.overlapNote.sourceEndMs,
        });
        if (b.overlapNote.keepFullVolume) {
          primaryIntervals.push({
            trackId: b.overlapNote.speakerId,
            startMs: b.overlapNote.sourceStartMs,
            endMs: b.overlapNote.sourceEndMs,
          });
        }
      }
      for (const tok of b.tokens) {
        if (!tok.deleted && tok.type !== 'silence' && !tok.trackMuted) {
          primaryIntervals.push({
            trackId: b.speakerId,
            startMs: tok.sourceStartMs,
            endMs: tok.sourceEndMs,
          });
        }
        if (tok.type !== 'silence') {
          activeIntervals.push({
            trackId: b.speakerId,
            startMs: tok.sourceStartMs,
            endMs: tok.sourceEndMs,
            isLaughterOrOverlap: tok.type === 'laughter',
          });
        }
        if (tok.trackMuted && !tok.mouthClickCleaned) {
          trackMutes.push({
            trackId: b.speakerId,
            startMs: tok.sourceStartMs,
            endMs: tok.sourceEndMs,
          });
        }
        if (tok.bleeped) {
          const effEndMs = tok.subwordTrimmed
            ? Math.min(tok.sourceEndMs, tok.sourceStartMs + Math.round(tok.durationSec * 1000))
            : tok.sourceEndMs;
          if (effEndMs > tok.sourceStartMs) {
            const style = tok.bleepStyle || 'sine_1khz_bleep';
            const prevRed = redactions[redactions.length - 1];
            if (
              prevRed &&
              prevRed.style === style &&
              tok.sourceStartMs <= prevRed.endMs + 120
            ) {
              prevRed.endMs = Math.max(prevRed.endMs, effEndMs);
            } else {
              redactions.push({
                startMs: tok.sourceStartMs,
                endMs: effEndMs,
                style,
              });
            }
          }
        }
      }
    }

    for (const br of state.bleepRanges ?? []) {
      if (br.sourceEndMs > br.sourceStartMs) {
        redactions.push({
          startMs: br.sourceStartMs,
          endMs: br.sourceEndMs,
          style: br.style || 'sine_1khz_bleep',
        });
      }
    }
    if (redactions.length > 1) {
      redactions.sort((a, b) => a.startMs - b.startMs);
      const mergedRedactions: Array<{ startMs: number; endMs: number; style: string }> = [];
      for (const r of redactions) {
        const prev = mergedRedactions[mergedRedactions.length - 1];
        if (!prev || prev.style !== r.style || r.startMs > prev.endMs + 15) {
          mergedRedactions.push({ ...r });
        } else {
          prev.endMs = Math.max(prev.endMs, r.endMs);
        }
      }
      redactions.length = 0;
      redactions.push(...mergedRedactions);
    }

    const exportTimeline = computeEditedTimeline(state);
    const effectiveGapSec = resolveEffectiveHighlightGapSec(state);
    const coldWindows = resolveColdOpenClipWindows(state.highlights, effectiveGapSec);

    const res = await invoke<{ outputPath: string; durationMs: number }>('render_podcast_export', {
      req: {
        outputPath: finalOutPath,
        targetLufs: -16.0,
        autoSoloMode: state.autoSoloMode,
        duckAttenuationDb: state.duckAttenuationDb,
        loudnessAlignEnabled: state.loudnessAligned,
        deClickEnabled: Boolean(state.deClickEnabled),
        deClickStrength: state.deClickStrength || 'medium',
        tracks: tracksWithPaths.map((t) => ({
          id: t.id,
          name: t.name,
          role: t.role,
          color: t.color,
          normalizedWavPath: t.filePath || '',
          durationMs: t.durationMs || 60000,
          syncOffsetMs: t.syncOffsetMs,
          driftRatio: 1.0,
          measuredLufs: t.rawLufs,
          autoGainDb: t.autoGainDb,
          roomToneRangeMs: { startMs: t.roomToneStartMs, endMs: t.roomToneEndMs },
          peaks: t.peaks,
          detectedSegments: t.detectedSegments ?? [],
          isRef: Boolean(t.isRef),
        })),
        activeIntervals,
        primaryIntervals,
        trackMutes,
        redactions,
        keepSegments,
        coldOpen: {
          enabled: state.coldOpenEnabled,
          clips: state.highlights.map((h, idx) => ({
            sourceStartMs: h.sourceStartMs,
            sourceEndMs: h.sourceEndMs,
            mutedTrackIds: h.mutedTrackIds ?? [],
            introStartMs: Math.round((coldWindows[idx]?.startSec ?? 0) * 1000),
          })),
          bgmWavPath:
            Array.isArray(state.bgmClips)
              ? null
              : (state.introBgm?.enabled ? state.introBgm.filePath : undefined) || null,
          introLeadInMs: 2000,
          outroTailMs: 2000,
          normalGainDb: -6.0,
          duckedGainDb: state.bgmDuckDb,
          gapMs: Math.round(effectiveGapSec * 1000),
          introVoWavPath: state.introVoiceover?.enabled ? state.introVoiceover.filePath : null,
          introVoStartOffsetMs: state.introVoiceover?.enabled
            ? Math.round(exportTimeline.introVoiceoverStartSec * 1000)
            : null,
          prefixDurationMs: Math.round(exportTimeline.prefixDurationSec * 1000),
          introBgmDurationMs: state.introBgm?.enabled
            ? Math.round(
                (typeof state.introBgm.customDurationSec === 'number' && state.introBgm.customDurationSec > 0
                  ? state.introBgm.customDurationSec
                  : typeof state.introBgm.sourceEndSec === 'number' &&
                    state.introBgm.sourceEndSec > Math.max(0, state.introBgm.sourceStartSec ?? 0) + 0.05
                  ? state.introBgm.sourceEndSec - Math.max(0, state.introBgm.sourceStartSec ?? 0)
                  : typeof state.introBgm.durationSec === 'number' && state.introBgm.durationSec > 0
                  ? state.introBgm.durationSec
                  : 10) * 1000
              )
            : null,
          introBgmFadeInMs: state.introBgm?.fadeInMs ?? 800,
          introBgmFadeOutMs: state.introBgm?.fadeOutMs ?? 800,
          introBgmStartOffsetMs:
            typeof state.introBgm?.startOffsetSec === 'number'
              ? Math.round(state.introBgm.startOffsetSec * 1000)
              : null,
          introBgmSourceStartMs:
            typeof state.introBgm?.sourceStartSec === 'number'
              ? Math.round(state.introBgm.sourceStartSec * 1000)
              : null,
          introBgmSourceEndMs:
            typeof state.introBgm?.sourceEndSec === 'number'
              ? Math.round(state.introBgm.sourceEndSec * 1000)
              : null,
        },
        outroBgm: (() => {
          if (Array.isArray(state.bgmClips)) return null;
          if (!state.outroBgm?.enabled || !state.outroBgm.filePath) return null;
          const timeline = computeEditedTimeline(state);
          const totalDur = Math.max(1, state.outroBgm.durationSec ?? 15);
          const srcStart = Math.max(0, Math.min(totalDur - 0.5, state.outroBgm.sourceStartSec ?? 0));
          const srcEnd = Math.max(srcStart + 0.5, Math.min(totalDur, state.outroBgm.sourceEndSec ?? totalDur));
          const effDurSec =
            typeof state.outroBgm.customDurationSec === 'number' && state.outroBgm.customDurationSec > 0
              ? state.outroBgm.customDurationSec
              : Number(((srcEnd - srcStart) * 1.2).toFixed(1));
          const bodyEndSec = Math.max(0, timeline.prefixDurationSec + timeline.editedBodyDurationSec);
          const totalEditedSec = Math.max(0, timeline.totalEditedDurationSec);
          const effStartSec =
            typeof state.outroBgm.startOffsetSec === 'number' && state.outroBgm.startOffsetSec >= 0
              ? state.outroBgm.startOffsetSec
              : Math.max(0, totalEditedSec - effDurSec);
          return {
            enabled: true,
            bgmWavPath: state.outroBgm.filePath,
            durationMs: Math.round(effDurSec * 1000),
            startOffsetMs: Math.round(effStartSec * 1000),
            offsetFromEndMs: Math.round((bodyEndSec - effStartSec) * 1000),
            sourceStartMs: Math.round(srcStart * 1000),
            sourceEndMs: Math.round(srcEnd * 1000),
            fadeInMs: state.outroBgm.fadeInMs ?? 1000,
            fadeOutMs: state.outroBgm.fadeOutMs ?? 2000,
            normalGainDb: -6.0,
            duckedGainDb: state.bgmDuckDb,
          };
        })(),
        bgmClips: Array.isArray(state.bgmClips)
          ? state.bgmClips
              .filter((c) => c.enabled && Boolean(c.filePath))
              .map((c) => {
                const totalDur = Math.max(1, c.durationSec ?? 15);
                const srcStart = Math.max(0, Math.min(totalDur - 0.5, c.sourceStartSec ?? 0));
                const srcEnd = Math.max(
                  srcStart + 0.5,
                  Math.min(totalDur, c.sourceEndSec ?? totalDur)
                );
                const effDurSec = computeBgmClipDurationSec(c);
                const effStartSec = Math.max(0, c.startOffsetSec ?? 0);
                const clipDuckEnabled = c.duckingEnabled !== false;
                const clipDuckDb =
                  typeof c.duckDb === 'number' && Number.isFinite(c.duckDb)
                    ? c.duckDb
                    : state.bgmDuckDb;
                const normalGainDb = -6.0 + (c.gainDb ?? 0);
                const duckedGainDb = clipDuckEnabled
                  ? clipDuckDb + (c.gainDb ?? 0)
                  : normalGainDb;
                return {
                  enabled: true,
                  bgmWavPath: c.filePath!,
                  durationMs: Math.round(effDurSec * 1000),
                  startOffsetMs: Math.round(effStartSec * 1000),
                  offsetFromEndMs: null,
                  sourceStartMs: Math.round(srcStart * 1000),
                  sourceEndMs: Math.round(srcEnd * 1000),
                  fadeInMs: c.fadeInMs ?? 800,
                  fadeOutMs: c.fadeOutMs ?? 800,
                  normalGainDb,
                  duckedGainDb,
                };
              })
          : [],
      },
    });
    return res.outputPath;
  }

  const candidateTracks = state.tracks.some((t) => !t.isRef)
    ? state.tracks.filter((t) => !t.isRef)
    : state.tracks;
  const hasSolo = candidateTracks.some((t) => t.solo);
  const exportTracks = candidateTracks.filter((t) => {
    if (!t.filePath) return false;
    if (hasSolo) return Boolean(t.solo);
    return !t.muted;
  });

  if (exportTracks.length > 0) {
    const muteRanges: Array<{ startMs: number; endMs: number }> = [];
    for (const b of state.blocks) {
      for (const tok of b.tokens) {
        if (!tok.deleted && tok.trackMuted && tok.mouthClickCleaned) {
          muteRanges.push({ startMs: tok.sourceStartMs, endMs: tok.sourceEndMs });
        }
      }
    }

    const resp = await fetch('/api/export-mp3', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tracks: exportTracks.map((t) => ({
          filePath: t.filePath,
          syncOffsetMs: t.syncOffsetMs || 0,
          autoGainDb: t.autoGainDb || 0,
        })),
        keepSegments,
        muteRanges,
        loudnessAligned: state.loudnessAligned,
        deClickEnabled: Boolean(state.deClickEnabled),
        deClickStrength: state.deClickStrength || 'medium',
        introVoiceoverPath: state.introVoiceover?.enabled
          ? state.introVoiceover.filePath
          : undefined,
      }),
    });

    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const errData = (await resp.json()) as { error?: string };
        if (errData?.error) detail = errData.error;
      } catch {
        // ignore JSON parse failure
      }
      throw new Error(detail);
    }

    const mp3Blob = await resp.blob();
    const outFileName = `${safeBase}.mp3`;
    triggerBrowserBlobDownload(outFileName, mp3Blob);
    return outFileName;
  }

  throw new Error('当前音轨未关联本地缓存文件，请重新导入音频或在桌面端导出 MP3 成片');
}

export async function exportReaperDawSession(state: PodcastProjectState): Promise<string> {
  if (state.tracks.length === 0) {
    throw new Error('当前工程暂无音轨，无法导出 Reaper 工程');
  }
  const keepSegments = buildEdlKeepSegments(state);
  const safeBase = (state.projectTitle || 'PodCraft_Session').replace(/[/\\?%*:|"<>]/g, '_');

  if (isTauriRuntime()) {
    const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
    const chosenOut = await saveDialog({
      defaultPath: `${safeBase}.rpp`,
      filters: [{ name: 'Reaper Project', extensions: ['rpp'] }],
    });
    if (!chosenOut) {
      throw new Error('已取消导出');
    }

    return await invoke<string>('export_daw_project', {
      req: {
        outputRppPath: chosenOut,
        projectTitle: state.projectTitle,
        tracks: state.tracks.map((t) => ({
          id: t.id,
          name: t.name,
          role: t.role,
          color: t.color,
          normalizedWavPath: t.filePath || `${t.name}.wav`,
          durationMs: t.durationMs || 60000,
          syncOffsetMs: t.syncOffsetMs,
          driftRatio: 1.0,
          measuredLufs: t.rawLufs,
          autoGainDb: t.autoGainDb,
          roomToneRangeMs: { startMs: t.roomToneStartMs, endMs: t.roomToneEndMs },
          peaks: t.peaks,
          detectedSegments: t.detectedSegments ?? [],
          isRef: Boolean(t.isRef),
        })),
        keepSegments,
      },
    });
  }

  let rpp = `<REAPER_PROJECT 0.1 "7.0"\n  SAMPLERATE 48000 0 0\n`;
  for (const tr of state.tracks.filter((t) => !t.isRef)) {
    rpp += `  <TRACK\n    NAME "${tr.name} (${tr.roleLabel})"\n`;
    let pos = 0;
    for (const seg of keepSegments) {
      const len = (seg.sourceEndMs - seg.sourceStartMs) / 1000;
      rpp += `    <ITEM\n      POSITION ${pos.toFixed(3)}\n      LENGTH ${len.toFixed(3)}\n      SOFFS ${(seg.sourceStartMs / 1000).toFixed(3)}\n    >\n`;
      pos += len + seg.pauseAfterMs / 1000;
    }
    rpp += `  >\n`;
  }
  rpp += `>\n`;
  const fname = `${safeBase}.rpp`;
  triggerBrowserBlobDownload(fname, new Blob([rpp], { type: 'text/plain;charset=utf-8' }));
  return fname;
}

export interface DependenciesStatusDto {
  hasFfmpeg: boolean;
  ffmpegBin: string;
  hasPython: boolean;
  pythonBin: string;
  hasSidecar: boolean;
  sidecarPath?: string;
  modelsDir: string;
  hasSenseVoice: boolean;
  hasSileroVad: boolean;
  hasParaformer: boolean;
  modelsReady: boolean;
  missingModels: string[];
  recommendedMode: 'local_sensevoice' | 'volcengine_doubao' | 'deepseek' | 'xfyun';
}

export interface ModelDownloadProgressDto {
  percent: number;
  stage: string;
  message: string;
  isDone: boolean;
  error?: string;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  await invoke('open_external_url', { url });
}

export async function getDependenciesStatus(): Promise<DependenciesStatusDto | null> {
  if (!isTauriRuntime()) {
    return {
      hasFfmpeg: true,
      ffmpegBin: 'ffmpeg',
      hasPython: true,
      pythonBin: 'python3',
      hasSidecar: true,
      modelsDir: 'models',
      hasSenseVoice: true,
      hasSileroVad: true,
      hasParaformer: true,
      modelsReady: true,
      missingModels: [],
      recommendedMode: 'local_sensevoice',
    };
  }
  try {
    return await invoke<DependenciesStatusDto>('get_dependencies_status');
  } catch (e) {
    console.warn('获取依赖项状态失败:', e);
    return null;
  }
}

export async function startDownloadLocalModels(): Promise<string> {
  if (!isTauriRuntime()) {
    return 'Web 演示环境无需下载离线模型';
  }
  return await invoke<string>('start_download_local_models');
}

export async function setCustomModelsDir(path: string): Promise<DependenciesStatusDto | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<DependenciesStatusDto>('set_custom_models_dir', { path });
}

export async function listenModelDownloadProgress(
  cb: (payload: ModelDownloadProgressDto) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<ModelDownloadProgressDto>('model-download-progress', (event) => {
      cb(event.payload);
    });
    return unlisten;
  } catch {
    return () => {};
  }
}

async function callSidecarJson<T>(payload: Record<string, unknown>, errPrefix: string): Promise<T> {
  const payloadJson = JSON.stringify(payload);
  if (isTauriRuntime()) {
    const rawJson = await invoke<string>('run_ai_sidecar', { payloadJson });
    return JSON.parse(rawJson) as T;
  }
  const resp = await fetch('/api/sidecar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payloadJson,
  });
  if (!resp.ok) {
    throw new Error(`${errPrefix} (HTTP ${resp.status})`);
  }
  return (await resp.json()) as T;
}

export interface SidecarFetchRssResponseDto {
  ok: boolean;
  error?: string;
  show?: RssShowInfo;
  episodes?: RssEpisodeItem[];
}

export async function runPythonSidecarFetchRss(
  rssUrl: string,
  rawXml?: string
): Promise<SidecarFetchRssResponseDto> {
  return callSidecarJson<SidecarFetchRssResponseDto>(
    { command: 'fetch_rss', rssUrl, rawXml },
    '加载 RSS 失败'
  );
}

export interface SidecarFetchUrlMetaResponseDto {
  ok: boolean;
  error?: string;
  url?: string;
  title?: string;
  summary?: string;
}

export async function runPythonSidecarFetchUrlMeta(
  url: string
): Promise<SidecarFetchUrlMetaResponseDto> {
  return callSidecarJson<SidecarFetchUrlMetaResponseDto>(
    { command: 'fetch_url_meta', url },
    '抓取网页信息失败'
  );
}

export interface SidecarEpisodePlanAnalysisDto {
  ok: boolean;
  error?: string;
  engine?: string;
  fallbackReason?: string;
  analysis?: {
    guestHighlights?: string[];
    pastEpisodeOverlapNotes?: string;
    recommendedTopics?: Array<Partial<PlanTopicSuggestion>>;
    questions?: Array<Partial<PlanQuestionItem>>;
    tips?: Partial<PlanInterviewTips>;
  } | null;
}

export async function runPythonSidecarAnalyzeEpisodePlan(params: {
  planTitle: string;
  initialIdea: string;
  targetAudience: string;
  estimatedDurationMin: number;
  show: RssShowInfo | null;
  hosts: PersonProfile[];
  guests: PersonProfile[];
  pastEpisodes: RssEpisodeItem[];
  materials: PlanMaterialItem[];
  projectState: PodcastProjectState;
}): Promise<SidecarEpisodePlanAnalysisDto> {
  const effectiveLlm = resolveSidecarLlmConfig('transcript_analysis', params.projectState.llmConfig);

  const payload = {
    command: 'analyze_episode_plan',
    planTitle: params.planTitle,
    initialIdea: params.initialIdea,
    targetAudience: params.targetAudience,
    estimatedDurationMin: params.estimatedDurationMin,
    show: params.show,
    hosts: params.hosts,
    guests: params.guests,
    pastEpisodes: params.pastEpisodes.slice(0, 30),
    materials: params.materials.slice(0, 20),
    llmConfig: effectiveLlm,
  };
  const startedAt = Date.now();
  const provider =
    'forceLocalOnly' in effectiveLlm && effectiveLlm.forceLocalOnly
      ? 'local_sensevoice'
      : effectiveLlm.provider || 'deepseek';
  const model = effectiveLlm.model || provider;
  const inputTokens = estimateTokensFromText(JSON.stringify(payload));

  try {
    const result = await callSidecarJson<SidecarEpisodePlanAnalysisDto>(
      payload,
      'AI 选题与问题分析失败'
    );
    if (provider !== 'local_sensevoice' && result.ok !== false) {
      notifyWalletBalanceChanged();
      notifyAiUsageUpdated();
    }
    reportAiTelemetry({
      projectName: params.planTitle || '节目规划分析',
      feature: 'episode_plan_generate',
      provider,
      model,
      inputTokens,
      outputTokens: estimateTokensFromText(JSON.stringify(result)),
      latencyMs: Date.now() - startedAt,
      status: result.ok === false ? 'error' : 'success',
      errorMessage: result.error,
    });
    return result;
  } catch (err) {
    reportAiTelemetry({
      projectName: params.planTitle || '节目规划分析',
      feature: 'episode_plan_generate',
      provider,
      model,
      inputTokens,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export interface SidecarWavPubTestResponseDto {
  ok: boolean;
  statusCode: number;
  url: string;
  message: string;
  responseSnippet?: string;
}

export async function runPythonSidecarWavPubTest(
  config: WavPubConfig
): Promise<SidecarWavPubTestResponseDto> {
  return callSidecarJson<SidecarWavPubTestResponseDto>(
    { command: 'wavpub_test', config },
    'wav.pub 连接测试失败'
  );
}

export interface SidecarWavPubPublishResponseDto {
  ok: boolean;
  statusCode: number;
  url: string;
  episodeId?: string;
  episodeUrl?: string;
  message: string;
  rawSnippet?: string;
}

export async function runPythonSidecarWavPubPublish(
  config: WavPubConfig,
  episode: Record<string, unknown>
): Promise<SidecarWavPubPublishResponseDto> {
  return callSidecarJson<SidecarWavPubPublishResponseDto>(
    { command: 'wavpub_publish', config, episode },
    'wav.pub 发布请求失败'
  );
}

export interface EnrollXfyunVoiceprintSidecarResponse {
  ok: boolean;
  groupId?: string;
  profile?: XfyunVoiceprintProfile;
  sampleDurationMs?: number;
  error?: string;
}

export async function enrollXfyunVoiceprintWithSidecar(params: {
  filePath: string;
  speakerName: string;
  role?: SpeakerRole | string;
  notes?: string;
  segmentsMs?: Array<[number, number]>;
  sourceLabel?: string;
  profileId?: string;
  featureId?: string;
  projectName?: string;
}): Promise<EnrollXfyunVoiceprintSidecarResponse> {
  const res = await callSidecarJson<EnrollXfyunVoiceprintSidecarResponse>(
    {
      command: 'enroll_xfyun_voiceprint',
      filePath: params.filePath,
      speakerName: params.speakerName,
      role: params.role ?? 'guest',
      notes: params.notes ?? '',
      segmentsMs: params.segmentsMs,
      sourceLabel: params.sourceLabel ?? '',
      profileId: params.profileId ?? '',
      featureId: params.featureId ?? '',
      projectName: params.projectName ?? '桌面端工程',
      cloudProxyUrl: getCloudBaseUrl(),
      authToken: loadAccountSession()?.token || '',
    },
    '提取并保存讯飞声纹特征失败'
  );
  if (res.ok && res.profile) {
    upsertCachedXfyunVoiceprint(res.profile);
  }
  return res;
}

export interface IdentifyTracksXfyunVoiceprintResponse {
  ok: boolean;
  matches: Record<string, XfyunVoiceprintMatchItem>;
  error?: string;
}

export async function identifyTracksWithXfyunVoiceprint(params: {
  tracks: Array<{
    id: string;
    filePath: string;
    segmentsMs?: Array<[number, number]>;
  }>;
  scoreThreshold?: number;
  projectName?: string;
}): Promise<IdentifyTracksXfyunVoiceprintResponse> {
  return callSidecarJson<IdentifyTracksXfyunVoiceprintResponse>(
    {
      command: 'identify_tracks_with_xfyun_voiceprint',
      tracks: params.tracks,
      scoreThreshold: params.scoreThreshold ?? 0.65,
      projectName: params.projectName ?? '桌面端工程',
      cloudProxyUrl: getCloudBaseUrl(),
      authToken: loadAccountSession()?.token || '',
    },
    '讯飞声纹库匹配失败'
  );
}

export async function revealPathInFileManager(
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return { ok: false, error: '文件路径为空' };
  }
  if (!isTauriRuntime()) {
    return { ok: false, error: '当前非桌面端环境，已支持复制路径' };
  }
  try {
    await invoke('reveal_path_in_finder', { path: trimmed });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export type ProjectWindowAction =
  | 'new_empty'
  | 'open_project'
  | 'plan'
  | 'record'
  | 'publish'
  | 'import_audio';

export interface ProjectWindowLaunchParams {
  action?: ProjectWindowAction;
  projectPath?: string;
  projectTitle?: string;
  recordingMode?: string;
  planTab?: string;
  showId?: string;
  openCreateShow?: boolean;
}

export function buildProjectWindowQuery(params: ProjectWindowLaunchParams): string {
  const qs = new URLSearchParams();
  if (params.action) qs.set('windowAction', params.action);
  if (params.projectPath) qs.set('projectPath', params.projectPath);
  if (params.projectTitle) qs.set('projectTitle', params.projectTitle);
  if (params.recordingMode) qs.set('recordingMode', params.recordingMode);
  if (params.planTab) qs.set('planTab', params.planTab);
  if (params.showId) qs.set('showId', params.showId);
  if (params.openCreateShow) qs.set('openCreateShow', '1');
  return qs.toString();
}

export function parseProjectWindowQuery(search: string): ProjectWindowLaunchParams | null {
  if (!search) return null;
  const qs = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const action = qs.get('windowAction') as ProjectWindowAction | null;
  const projectPath = qs.get('projectPath') || undefined;
  const projectTitle = qs.get('projectTitle') || undefined;
  const recordingMode = qs.get('recordingMode') || undefined;
  const planTab = qs.get('planTab') || undefined;
  const showId = qs.get('showId') || undefined;
  const openCreateShow = qs.get('openCreateShow') === '1' ? true : undefined;
  if (!action && !projectPath) return null;
  return {
    action: action || (projectPath ? 'open_project' : undefined),
    projectPath,
    projectTitle,
    recordingMode,
    planTab,
    showId,
    openCreateShow,
  };
}

export async function openProjectWindowNative(
  params: ProjectWindowLaunchParams
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const windowQuery = buildProjectWindowQuery(params);
    const label = await invoke<string>('open_project_window', {
      windowQuery,
      title: params.projectTitle ?? null,
    });
    return label || null;
  } catch (err) {
    console.error('[tauriBridge] open_project_window failed:', err);
    return null;
  }
}

export async function setCurrentWindowTitleNative(title: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_window_title', { title });
  } catch {
    // ignore in non-tauri or older builds
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback to execCommand
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // ignore
  }
  return false;
}

export interface RecordingFolderScanResult {
  dirPath: string;
  audioFiles: string[];
  projectFiles: string[];
}

/**
 * 扫描指定录制文件夹中的音频录制文件与 .podcraft 工程文件。
 */
export async function scanRecordingFolder(
  dirPath: string
): Promise<RecordingFolderScanResult> {
  const cleanDir = dirPath.trim();
  if (!cleanDir || !isTauriRuntime()) {
    return { dirPath: cleanDir, audioFiles: [], projectFiles: [] };
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<RecordingFolderScanResult>('scan_recording_folder', {
    dirPath: cleanDir,
  });
}

