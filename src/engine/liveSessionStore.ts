import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { PodcastProjectState } from '../types/podcast';
import {
  LiveAiLogicMap,
  LiveAsrEngineMode,
  LiveAudioFormat,
  LiveDiaryChatMessage,
  LiveEditConfig,
  LiveEditSuggestion,
  LiveEditSuggestionStatus,
  LiveGoldenQuote,
  LiveOutlineItem,
  LivePartial,
  LiveQuestion,
  LiveSessionPhase,
  LiveSessionPrep,
  LiveSessionSnapshot,
  LiveSidecarEvent,
  LiveSpeaker,
  LiveSpeakerAnalysisMode,
  LiveSpeakerRole,
  LiveSpeakerSuggestionCandidate,
  LiveTargetFieldItem,
  LiveTrackFileRecord,
  LiveUtterance,
  LiveUtteranceUploadState,
  RecentLiveSessionItem,
  SuspectedDuplicateSpeakerPair,
} from '../types/liveSession';
import {
  analyzeNewUtteranceForEdits,
  buildTrackAudioFileName,
  DEFAULT_LIVE_EDIT_CONFIG,
  DEFAULT_RETAKE_KEYWORDS,
  expandRetakeSuggestionScope,
  isLiveEditAssistSupported,
  reanalyzeUtteranceAfterCorrection,
  rescanAllLiveEditSuggestions,
} from './liveEditAssistant';
import {
  buildAsrConfigFromPlatform,
  buildLlmConfigForFeature,
  createDefaultAiPlatformConfig,
  getCachedAiPlatformConfig,
  LlmFeatureProvider,
  saveAiPlatformConfigLocal,
} from './aiPlatformConfig';
import { enrollXfyunVoiceprintWithSidecar } from './tauriBridge';
import { syncRecordingArtifactsToPlan } from './planningStore';
import {
  loadCachedXfyunVoiceprints,
  upsertCachedXfyunVoiceprint,
  XfyunVoiceprintProfile,
} from './xfyunVoiceprintLibrary';
import {
  int16ToBase64,
  LiveAudioCaptureHandle,
  MultitrackAudioFrame,
  startLiveAudioCapture,
} from './liveAudioCapture';
import type { TrackSpeakerMapping } from './audioHardwareProfiles';
import { LiveTransportHandle, startLiveSessionTransport } from './liveSessionBridge';
import { buildLiveSessionMarkdown } from './liveMinutesExporter';
import { computeLiveSpeechAnalytics } from './liveSpeechAnalytics';
import {
  analyzeLiveSpeakersByContent,
  chatDiaryWithAi,
  generateLiveLogicMapWithAi,
  inspectAndAlignNativeTracks,
  isTauriRuntime,
} from './tauriBridge';
import { serializeProjectToPodcraftJson } from '../data/emptyProject';
import {
  buildCompletePodcastProjectStateFromLiveSession,
  buildFallbackSpeakerTracksFromLiveSession,
  buildSrtFromLiveSession,
  buildTrackInputsFromLiveSession,
  sanitizeLiveProjectBaseName,
} from './liveToProjectBuilder';
import { computeSubtitleContentHash, parseSubtitleDocument } from './subtitleAligner';
import { recordRecentProject, resolveRecentProjectDurationSec } from './recentProjects';
import { loadAccountSession, notifyWalletBalanceChanged } from './accountAuth';
import { notifyAiUsageUpdated } from './aiUsageStore';

export function createInitialLiveSnapshot(): LiveSessionSnapshot {
  return {
    sessionId: null,
    phase: 'idle',
    scenario: 'dialogue',
    title: '',
    prep: null,
    speakers: [],
    outputDir: null,
    audioFormat: 'm4a',
    wavPath: null,
    trackWavPaths: null,
    trackFiles: [],
    stoppingMessage: null,
    audioSavedOnStop: false,
    sessionJsonPath: null,
    minutesPath: null,
    reportPath: null,
    projectFilePath: null,
    srtPath: null,
    asrEngine: null,
    engineNotice: null,
    asrStatus: 'idle',
    asrMessage: null,
    llmStatus: 'idle',
    llmMessage: null,
    elapsedMs: 0,
    utterances: [],
    editConfig: { ...DEFAULT_LIVE_EDIT_CONFIG },
    editSuggestions: [],
    goldenQuotes: [],
    partial: null,
    partials: [],
    profile: { background: [], stories: [], viewpoints: [], quotes: [] },
    questions: [],
    turnSummaries: [],
    keyPoints: [],
    outline: [],
    targetFields: [],
    currentTopic: '',
    topicFlow: [],
    chatDynamics: null,
    aiLogicMap: null,
    logicMapStatus: 'idle',
    logicMapError: null,
    diaryMessages: [],
    discussionAiMessages: [],
    lastInsightAt: null,
    analyzingUpToUtteranceId: null,
    analyzedUpToUtteranceId: null,
    finalSummary: null,
    errorMessage: null,
    speakerAnalysisMode: 'hybrid',
    pinnedSpeakerId: null,
    maxSpeakers: null,
    contentDuplicateHints: [],
    speakerAnalysisStatus: 'idle',
    speakerAnalysisSummary: null,
  };
}

/**
 * Pure reducer applying a single sidecar NDJSON event onto a LiveSessionSnapshot.
 */
const MAX_STORED_LIVE_QUESTIONS = 60;

function normalizeLiveQuestionText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s，。？！、；：,.?!;:「」『』“”"'`（）()]+/g, '');
}

export function getLivePartialKey(
  p: { trackChannelIndex?: number; speakerId?: string; key?: string },
  captureMode?: 'mono' | 'multitrack'
): string {
  if (p.key && p.key.trim()) return p.key;
  if (captureMode === 'multitrack' || typeof p.trackChannelIndex === 'number') {
    if (typeof p.trackChannelIndex === 'number' && Number.isFinite(p.trackChannelIndex)) {
      return `ch_${p.trackChannelIndex}`;
    }
    if (p.speakerId && p.speakerId.trim()) {
      return `spk_${p.speakerId}`;
    }
  }
  return 'mono';
}

export function getActiveLivePartials(snap: LiveSessionSnapshot): LivePartial[] {
  if (Array.isArray(snap.partials) && snap.partials.length > 0) {
    return snap.partials;
  }
  return snap.partial ? [snap.partial] : [];
}

function sortLivePartials(list: LivePartial[]): LivePartial[] {
  return [...list].sort((a, b) => {
    const chA = typeof a.trackChannelIndex === 'number' ? a.trackChannelIndex : 999;
    const chB = typeof b.trackChannelIndex === 'number' ? b.trackChannelIndex : 999;
    if (chA !== chB) return chA - chB;
    return a.startMs - b.startMs;
  });
}

export function applyLiveEvent(
  snap: LiveSessionSnapshot,
  ev: LiveSidecarEvent
): LiveSessionSnapshot {
  switch (ev.type) {
    case 'ready':
      return {
        ...snap,
        phase: snap.phase === 'starting' ? 'recording' : snap.phase,
        asrEngine: ev.asrEngine,
        audioFormat: ev.audioFormat ?? snap.audioFormat ?? 'm4a',
        wavPath: ev.wavPath,
        outputDir: ev.outputDir || snap.outputDir,
        trackWavPaths: ev.trackWavPaths ?? snap.trackWavPaths ?? null,
        trackFiles:
          ev.trackFiles && ev.trackFiles.length > 0 ? ev.trackFiles : snap.trackFiles,
      };

    case 'stopping_progress': {
      const nextTrackFiles =
        ev.trackFiles && ev.trackFiles.length > 0
          ? ev.trackFiles
          : snap.trackFiles;
      return {
        ...snap,
        stoppingMessage: ev.message ?? snap.stoppingMessage ?? null,
        audioFormat: ev.audioFormat ?? snap.audioFormat,
        wavPath: ev.wavPath || snap.wavPath,
        trackWavPaths: ev.trackWavPaths ?? snap.trackWavPaths ?? null,
        trackFiles: nextTrackFiles,
        audioSavedOnStop:
          snap.audioSavedOnStop ||
          ev.stage === 'asr' ||
          ev.stage === 'summary' ||
          Boolean(ev.wavPath),
      };
    }

    case 'engine':
      return {
        ...snap,
        asrEngine: ev.asrEngine,
        engineNotice: ev.reason
          ? `已切换为本地离线识别：${ev.reason}`
          : `识别引擎已切换为 ${ev.asrEngine}`,
      };

    case 'status':
      return {
        ...snap,
        asrStatus: ev.asr ?? snap.asrStatus,
        asrMessage: ev.asr ? (ev.message ?? null) : snap.asrMessage,
        llmStatus: ev.llm ?? snap.llmStatus,
        llmMessage: ev.llm ? (ev.message ?? null) : snap.llmMessage,
        analyzingUpToUtteranceId:
          ev.llm === 'error' ? null : snap.analyzingUpToUtteranceId,
      };

    case 'partial': {
      const isMultitrack =
        snap.captureMode === 'multitrack' || typeof ev.trackChannelIndex === 'number';
      const key = getLivePartialKey(ev, snap.captureMode);
      const existing = getActiveLivePartials(snap).map((p) => ({
        ...p,
        key: getLivePartialKey(p, snap.captureMode),
      }));
      if (!ev.text.trim()) {
        const nextPartials = sortLivePartials(existing.filter((p) => p.key !== key));
        return {
          ...snap,
          partials: nextPartials,
          partial: nextPartials.length > 0 ? nextPartials[nextPartials.length - 1] : null,
        };
      }
      const nextItem: LivePartial = {
        text: ev.text,
        startMs: ev.startMs,
        endMs: ev.endMs,
        speakerId: ev.speakerId,
        ...(typeof ev.trackChannelIndex === 'number'
          ? { trackChannelIndex: ev.trackChannelIndex }
          : {}),
        key,
      };
      if (!isMultitrack) {
        return {
          ...snap,
          partial: nextItem,
          partials: [nextItem],
        };
      }
      const idx = existing.findIndex((p) => p.key === key);
      const nextList =
        idx >= 0
          ? existing.map((p, i) => (i === idx ? nextItem : p))
          : [...existing, nextItem];
      const nextPartials = sortLivePartials(nextList);
      return {
        ...snap,
        partials: nextPartials,
        partial: nextItem,
      };
    }

    case 'speaker_added': {
      const exists = snap.speakers.some((s) => s.id === ev.speaker.id);
      if (exists) return snap;
      return {
        ...snap,
        speakers: [...snap.speakers, ev.speaker],
      };
    }

    case 'final': {
      const hasSpeaker = snap.speakers.some((s) => s.id === ev.utterance.speakerId);
      const nextSpeakers = hasSpeaker
        ? snap.speakers
        : [
            ...snap.speakers,
            {
              id: ev.utterance.speakerId,
              name: `发言人 ${snap.speakers.length + 1}`,
              role: 'counterpart' as const,
            },
          ];
      const nextUtterances = [...snap.utterances, ev.utterance];
      if (
        snap.utterances.length > 0 &&
        ev.utterance.startMs < snap.utterances[snap.utterances.length - 1].startMs
      ) {
        nextUtterances.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
      }

      const isMultitrackFinal =
        snap.captureMode === 'multitrack' || typeof ev.utterance.trackChannelIndex === 'number';
      const remainingPartials = isMultitrackFinal
        ? sortLivePartials(
            getActiveLivePartials(snap)
              .map((p) => ({ ...p, key: getLivePartialKey(p, snap.captureMode) }))
              .filter(
                (p) =>
                  p.key !== getLivePartialKey(ev.utterance, snap.captureMode)
              )
          )
        : [];
      const nextFallbackPartial =
        remainingPartials.length > 0
          ? remainingPartials[remainingPartials.length - 1]
          : null;

      const editAssistEnabled = isLiveEditAssistSupported(snap.scenario);
      if (!editAssistEnabled) {
        return {
          ...snap,
          speakers: nextSpeakers,
          partial: nextFallbackPartial,
          partials: remainingPartials,
          utterances: nextUtterances,
          goldenQuotes: snap.goldenQuotes ?? [],
          editSuggestions: snap.editSuggestions ?? [],
        };
      }

      // 若存在 partial 期间打标的 pendingBind 金句，自动绑定到该刚定稿语句
      let boundPending = false;
      const spkName =
        nextSpeakers.find((s) => s.id === ev.utterance.speakerId)?.name ?? '发言人';
      const nextGoldenQuotes = (snap.goldenQuotes ?? []).map((gq) => {
        if (!gq.pendingBind) return gq;
        const sameTrack =
          gq.trackChannelIndex === undefined ||
          ev.utterance.trackChannelIndex === undefined ||
          gq.trackChannelIndex === ev.utterance.trackChannelIndex;
        const nearByTime = Math.abs(ev.utterance.startMs - gq.markedAtMs) <= 12_000;
        const sameSpk = !gq.speakerId || gq.speakerId === ev.utterance.speakerId;
        if (!boundPending && sameTrack && (nearByTime || sameSpk)) {
          boundPending = true;
          return {
            ...gq,
            pendingBind: false,
            utteranceIds: [ev.utterance.id],
            speakerId: ev.utterance.speakerId,
            speakerName: spkName,
            trackChannelIndex: ev.utterance.trackChannelIndex,
            text: ev.utterance.text,
            startMs: ev.utterance.startMs,
            endMs: ev.utterance.endMs,
          };
        }
        return gq;
      });

      const baseSnap: LiveSessionSnapshot = {
        ...snap,
        speakers: nextSpeakers,
        partial: nextFallbackPartial,
        partials: remainingPartials,
        utterances: nextUtterances,
        goldenQuotes: nextGoldenQuotes,
      };
      const nextSuggestions = analyzeNewUtteranceForEdits(baseSnap, ev.utterance);
      return {
        ...baseSnap,
        editSuggestions: nextSuggestions,
      };
    }

    case 'utterance_update':
      return {
        ...snap,
        utterances: snap.utterances.map((u) =>
          u.id === ev.utteranceId
            ? {
                ...u,
                speakerId: ev.speakerId ?? u.speakerId,
                speakerSource: ev.speakerSource ?? u.speakerSource,
                text: typeof ev.text === 'string' && ev.text.trim() ? ev.text : u.text,
                rawText: ev.rawText ?? u.rawText,
                words: ev.words ?? u.words,
                refinedByCloud: ev.refinedByCloud ?? u.refinedByCloud,
                refineEngine: ev.refineEngine ?? u.refineEngine,
                voiceprintCluster: ev.voiceprintCluster ?? u.voiceprintCluster,
                contentConfidence: ev.contentConfidence ?? u.contentConfidence,
                speakerReason: ev.speakerReason ?? u.speakerReason,
              }
            : u
        ),
      };

    case 'speaker_analysis': {
      const nextSpeakers = [...snap.speakers];
      const spkIdxMap = new Map<string, number>();
      nextSpeakers.forEach((s, idx) => spkIdxMap.set(s.id, idx));

      for (const nsp of ev.newSpeakers ?? []) {
        if (!nsp.id || spkIdxMap.has(nsp.id)) continue;
        spkIdxMap.set(nsp.id, nextSpeakers.length);
        nextSpeakers.push(nsp);
      }

      for (const prof of ev.speakerProfiles ?? []) {
        const idx = spkIdxMap.get(prof.speakerId);
        if (idx === undefined) continue;
        const cur = nextSpeakers[idx];
        const cleanInfName = prof.inferredName?.trim();
        const nextInfName =
          cleanInfName && cleanInfName !== cur.name.trim()
            ? cleanInfName
            : cur.inferredName;
        nextSpeakers[idx] = {
          ...cur,
          inferredName: nextInfName,
          inferredIdentity: prof.inferredIdentity?.trim() || cur.inferredIdentity,
          identityEvidence: prof.evidence?.trim() || cur.identityEvidence,
          identityConfidence:
            typeof prof.confidence === 'number'
              ? prof.confidence
              : cur.identityConfidence,
        };
      }

      const reMap = new Map(ev.reassignments.map((r) => [r.utteranceId, r]));
      const nextUtterances = snap.utterances.map((u) => {
        if (u.speakerSource === 'manual' || u.speakerSource === 'track') return u;
        const hit = reMap.get(u.id);
        if (!hit) return u;
        return {
          ...u,
          speakerId: hit.speakerId,
          speakerSource: hit.speakerSource,
          contentConfidence: hit.contentConfidence,
          speakerReason: hit.reason,
        };
      });

      const validSpkSet = new Set(nextSpeakers.map((s) => s.id));
      const nextDupHints = Array.isArray(ev.duplicateHints)
        ? ev.duplicateHints.filter(
            (h) =>
              h.sourceSpeakerId &&
              h.targetSpeakerId &&
              h.sourceSpeakerId !== h.targetSpeakerId &&
              validSpkSet.has(h.sourceSpeakerId) &&
              validSpkSet.has(h.targetSpeakerId)
          )
        : snap.contentDuplicateHints;

      return {
        ...snap,
        speakers: nextSpeakers,
        utterances: nextUtterances,
        contentDuplicateHints: nextDupHints,
        speakerAnalysisStatus: 'done',
        speakerAnalysisSummary: ev.summary ?? snap.speakerAnalysisSummary ?? null,
      };
    }

    case 'utterance_correction': {
      const updatedUtts = snap.utterances.map((u) => {
        if (u.id !== ev.utteranceId) return u;
        const rawText = ev.rawText ?? u.rawText ?? u.text;
        if (ev.status === 'streaming') {
          return {
            ...u,
            rawText,
            correctionStatus: 'streaming' as const,
            streamingCorrectedText: ev.correctedText,
          };
        }
        if (ev.status === 'done') {
          return {
            ...u,
            rawText,
            text: ev.correctedText,
            correctionStatus: 'done' as const,
            streamingCorrectedText: undefined,
          };
        }
        return {
          ...u,
          correctionStatus: 'unchanged' as const,
          streamingCorrectedText: undefined,
        };
      });
      if (ev.status !== 'done') {
        return { ...snap, utterances: updatedUtts };
      }
      if (!isLiveEditAssistSupported(snap.scenario)) {
        return { ...snap, utterances: updatedUtts };
      }
      const uttMap = new Map(updatedUtts.map((u) => [u.id, u]));
      const nextQuotes = (snap.goldenQuotes ?? []).map((gq) => {
        if (!gq.utteranceIds.includes(ev.utteranceId)) return gq;
        const joined = gq.utteranceIds
          .map((uid) => uttMap.get(uid)?.text ?? '')
          .filter(Boolean)
          .join('');
        return joined ? { ...gq, text: joined } : gq;
      });
      const updatedSnap: LiveSessionSnapshot = {
        ...snap,
        utterances: updatedUtts,
        goldenQuotes: nextQuotes,
      };
      return {
        ...updatedSnap,
        editSuggestions: reanalyzeUtteranceAfterCorrection(updatedSnap, ev.utteranceId),
      };
    }

    case 'insight_request':
      return {
        ...snap,
        analyzingUpToUtteranceId: ev.upToUtteranceId,
      };

    case 'insight': {
      const nowTs = ev.generatedAt ?? Date.now();
      const oldById = new Map<string, LiveQuestion>();
      const oldByNormText = new Map<string, LiveQuestion>();
      for (const q of snap.questions) {
        oldById.set(q.id, q);
        const norm = normalizeLiveQuestionText(q.text);
        if (norm && !oldByNormText.has(norm)) {
          oldByNormText.set(norm, q);
        }
      }

      const consumedOldIds = new Set<string>();
      const seenLatestNorm = new Set<string>();
      const latestQuestions: LiveQuestion[] = [];

      const basedOnUtt = ev.basedOnUtteranceId
        ? snap.utterances.find((u) => u.id === ev.basedOnUtteranceId)
        : undefined;
      const lastUtt =
        snap.utterances.length > 0 ? snap.utterances[snap.utterances.length - 1] : undefined;
      const fallbackEvidenceMs =
        basedOnUtt?.startMs ??
        lastUtt?.startMs ??
        (snap.elapsedMs > 0 ? Math.round(snap.elapsedMs) : undefined);

      for (const q of ev.questions) {
        const norm = normalizeLiveQuestionText(q.text);
        if (norm && seenLatestNorm.has(norm)) {
          continue;
        }
        if (norm) {
          seenLatestNorm.add(norm);
        }
        const prev = oldById.get(q.id) ?? (norm ? oldByNormText.get(norm) : undefined);
        if (prev) {
          consumedOldIds.add(prev.id);
        }
        const incomingEvMs =
          typeof q.evidenceMs === 'number' && Number.isFinite(q.evidenceMs) && q.evidenceMs >= 0
            ? Math.round(q.evidenceMs)
            : undefined;
        const resolvedEvMs = incomingEvMs ?? prev?.evidenceMs ?? fallbackEvidenceMs;
        latestQuestions.push({
          ...q,
          ...(resolvedEvMs !== undefined ? { evidenceMs: resolvedEvMs } : {}),
          status: prev?.status ?? 'new',
          insightSeq: ev.seq,
          createdAt: prev?.createdAt ?? nowTs,
          isLatest: true,
        });
      }

      const preservedHistory: LiveQuestion[] = [];
      for (const oldQ of snap.questions) {
        if (consumedOldIds.has(oldQ.id)) continue;
        preservedHistory.push({
          ...oldQ,
          isLatest: false,
        });
      }

      let mergedQuestions: LiveQuestion[] = [...latestQuestions, ...preservedHistory];
      if (mergedQuestions.length > MAX_STORED_LIVE_QUESTIONS) {
        const mustKeep = mergedQuestions.filter(
          (q) => q.isLatest === true || q.status === 'adopted'
        );
        const keepIdSet = new Set(mustKeep.map((q) => q.id));
        const others = mergedQuestions.filter((q) => !keepIdSet.has(q.id));
        const remainSlots = Math.max(0, MAX_STORED_LIVE_QUESTIONS - mustKeep.length);
        const keptOthers = others.slice(0, remainSlots);
        const finalIdSet = new Set([
          ...mustKeep.map((q) => q.id),
          ...keptOthers.map((q) => q.id),
        ]);
        mergedQuestions = mergedQuestions.filter((q) => finalIdSet.has(q.id));
      }

      const existingSummaryKeys = new Set(
        snap.turnSummaries.map((ts) => `${ts.startMs}|${ts.summary}`)
      );
      const newSummaries = ev.turnSummaries.filter(
        (ts) => !existingSummaryKeys.has(`${ts.startMs}|${ts.summary}`)
      );

      const covMap = new Map(ev.outlineCoverage.map((c) => [c.id, c]));
      const nextOutline: LiveOutlineItem[] = snap.outline.map((item) => {
        const hit = covMap.get(item.id);
        if (!hit) return item;
        return {
          ...item,
          status: hit.status,
          note: hit.note ?? item.note,
        };
      });

      const tfMap = new Map((ev.targetFieldUpdates ?? []).map((u) => [u.id, u]));
      const nextTargetFields: LiveTargetFieldItem[] = (snap.targetFields ?? []).map((tf) => {
        const hit = tfMap.get(tf.id);
        if (!hit) return tf;
        // 已经 captured 且新结果不是 captured 时保留原 captured 状态，避免遗忘已获取字段
        if (tf.status === 'captured' && hit.status !== 'captured') {
          return tf;
        }
        return {
          ...tf,
          status: hit.status,
          value: hit.value?.trim() ? hit.value.trim() : tf.value,
          evidenceMs:
            typeof hit.evidenceMs === 'number' && hit.evidenceMs >= 0
              ? hit.evidenceMs
              : tf.evidenceMs,
        };
      });

      return {
        ...snap,
        profile: ev.profile,
        questions: mergedQuestions,
        turnSummaries: [...snap.turnSummaries, ...newSummaries],
        keyPoints: ev.keyPoints,
        outline: nextOutline,
        targetFields: nextTargetFields,
        currentTopic:
          typeof ev.currentTopic === 'string' ? ev.currentTopic : snap.currentTopic,
        topicFlow: Array.isArray(ev.topicFlow) ? ev.topicFlow : snap.topicFlow,
        chatDynamics:
          ev.chatDynamics && typeof ev.chatDynamics === 'object'
            ? ev.chatDynamics
            : snap.chatDynamics ?? null,
        aiLogicMap:
          ev.logicMap && Array.isArray(ev.logicMap.nodes) && ev.logicMap.nodes.length > 0
            ? ev.logicMap
            : snap.aiLogicMap ?? null,
        logicMapError:
          ev.logicMap && Array.isArray(ev.logicMap.nodes) && ev.logicMap.nodes.length > 0
            ? null
            : snap.logicMapError ?? null,
        lastInsightAt: ev.generatedAt ?? Date.now(),
        analyzedUpToUtteranceId: ev.basedOnUtteranceId ?? snap.analyzedUpToUtteranceId,
        analyzingUpToUtteranceId: null,
      };
    }

    case 'final_summary': {
      const lastUttId =
        snap.utterances.length > 0
          ? snap.utterances[snap.utterances.length - 1].id
          : snap.analyzedUpToUtteranceId;
      return {
        ...snap,
        analyzedUpToUtteranceId: lastUttId,
        analyzingUpToUtteranceId: null,
        finalSummary: {
          overview: ev.overview,
          keyTakeaways: ev.keyTakeaways,
          nextSteps: ev.nextSteps,
        },
      };
    }

    case 'error':
      if (!ev.fatal) {
        return {
          ...snap,
          engineNotice: ev.message,
        };
      }
      return {
        ...snap,
        phase: 'error',
        errorMessage: ev.message,
      };

    case 'stopped': {
      const nextTrackFiles =
        ev.trackFiles && ev.trackFiles.length > 0
          ? ev.trackFiles
          : snap.trackFiles?.map((tf) => ({ ...tf, status: 'saved' as const }));
      return {
        ...snap,
        phase: 'stopped',
        audioFormat: ev.audioFormat ?? snap.audioFormat,
        wavPath: ev.wavPath || snap.wavPath,
        trackWavPaths: ev.trackWavPaths ?? snap.trackWavPaths ?? null,
        trackFiles: nextTrackFiles,
        sessionJsonPath: ev.sessionJsonPath || snap.sessionJsonPath,
        projectFilePath: ev.projectFilePath ?? snap.projectFilePath ?? null,
        srtPath: ev.srtPath ?? snap.srtPath ?? null,
        elapsedMs: ev.durationMs > 0 ? ev.durationMs : snap.elapsedMs,
        partial: null,
        partials: [],
        stoppingMessage: null,
        audioSavedOnStop: true,
      };
    }

    case 'voiceprint_enrolled': {
      if (ev.ok && ev.profile) {
        upsertCachedXfyunVoiceprint(ev.profile as unknown as XfyunVoiceprintProfile);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('voxtrim:voiceprint-enrolled', { detail: ev }));
      }
      return snap;
    }

    case 'process_exit':
      if (
        snap.phase === 'starting' ||
        snap.phase === 'recording' ||
        snap.phase === 'paused' ||
        snap.phase === 'stopping'
      ) {
        return {
          ...snap,
          phase: snap.utterances.length > 0 ? 'stopped' : 'error',
          stoppingMessage: null,
          errorMessage: snap.utterances.length > 0 ? null : '后台录制进程意外退出',
        };
      }
      return snap;

    default:
      return snap;
  }
}

export function computeUtteranceUploadStates(
  snap: LiveSessionSnapshot
): Map<string, LiveUtteranceUploadState> {
  const result = new Map<string, LiveUtteranceUploadState>();
  if (snap.llmStatus === 'disabled') {
    for (const u of snap.utterances) {
      result.set(u.id, 'none');
    }
    return result;
  }
  const analyzedIdx = snap.analyzedUpToUtteranceId
    ? snap.utterances.findIndex((u) => u.id === snap.analyzedUpToUtteranceId)
    : -1;
  const analyzingIdx = snap.analyzingUpToUtteranceId
    ? snap.utterances.findIndex((u) => u.id === snap.analyzingUpToUtteranceId)
    : -1;

  for (let i = 0; i < snap.utterances.length; i++) {
    const id = snap.utterances[i].id;
    if (i <= analyzedIdx) {
      result.set(id, 'uploaded');
    } else if (i <= analyzingIdx) {
      result.set(id, 'uploading');
    } else {
      result.set(id, 'pending');
    }
  }
  return result;
}

// --- Module-level singleton stores ---

let snapshot: LiveSessionSnapshot = createInitialLiveSnapshot();
const listeners = new Set<() => void>();

let micLevel = 0;
const levelListeners = new Set<() => void>();

let activeTransport: LiveTransportHandle | null = null;
let activeCapture: LiveAudioCaptureHandle | null = null;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
let stopFallbackTimer: ReturnType<typeof setTimeout> | null = null;

function clearStopFallbackTimer(): void {
  if (stopFallbackTimer !== null) {
    clearTimeout(stopFallbackTimer);
    stopFallbackTimer = null;
  }
}
let audioSeq = 0;
const partialSpeakerOverrides = new Map<
  string,
  {
    speakerId: string;
    applyToLabel: boolean;
    startMs: number;
  }
>();

export interface RecoverableLiveSession {
  sessionId: string;
  title: string;
  scenario: LiveSessionSnapshot['scenario'];
  outputDir: string;
  sessionJsonPath: string;
  wavPath: string | null;
  trackFiles?: LiveSessionSnapshot['trackFiles'];
  elapsedMs: number;
  utteranceCount: number;
  updatedAt: number;
}

const ACTIVE_LIVE_SESSION_KEY = 'voxtrim_active_live_session_v1';
let lastCheckpointMeta: { sessionId: string; utteranceCount: number; writtenAt: number } | null = null;

function syncActiveLiveCheckpoint(next: LiveSessionSnapshot): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;

  if (next.phase === 'stopped' || next.phase === 'idle') {
    if (lastCheckpointMeta) {
      lastCheckpointMeta = null;
      try {
        storage.removeItem(ACTIVE_LIVE_SESSION_KEY);
      } catch {
        // ignore
      }
    }
    return;
  }

  if (
    (next.phase === 'recording' ||
      next.phase === 'paused' ||
      next.phase === 'starting' ||
      next.phase === 'stopping') &&
    next.outputDir
  ) {
    const now = Date.now();
    const uttCount = next.utterances.length;
    const sid = next.sessionId || `live_${now}`;
    if (
      lastCheckpointMeta &&
      lastCheckpointMeta.sessionId === sid &&
      lastCheckpointMeta.utteranceCount === uttCount &&
      now - lastCheckpointMeta.writtenAt < 2500
    ) {
      return;
    }
    const cleanDir = next.outputDir.replace(/[\\/]+$/, '');
    const sep = cleanDir.includes('\\') && !cleanDir.includes('/') ? '\\' : '/';
    const payload: RecoverableLiveSession = {
      sessionId: sid,
      title: next.title?.trim() || next.prep?.title?.trim() || '未命名录制',
      scenario: next.scenario,
      outputDir: next.outputDir,
      sessionJsonPath: `${cleanDir}${sep}session.json`,
      wavPath: next.wavPath ?? null,
      trackFiles: next.trackFiles,
      elapsedMs: next.elapsedMs,
      utteranceCount: uttCount,
      updatedAt: now,
    };
    try {
      storage.setItem(ACTIVE_LIVE_SESSION_KEY, JSON.stringify(payload));
      lastCheckpointMeta = { sessionId: sid, utteranceCount: uttCount, writtenAt: now };
    } catch {
      // ignore storage quota errors
    }
  }
}

export function getRecoverableCrashSession(): RecoverableLiveSession | null {
  try {
    const storage = getLocalStorageSafe();
    if (!storage) return null;
    const raw = storage.getItem(ACTIVE_LIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoverableLiveSession> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.sessionJsonPath !== 'string' ||
      !parsed.sessionJsonPath.trim()
    ) {
      return null;
    }
    return {
      sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : 'unknown',
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : '未命名录制',
      scenario: (parsed.scenario as LiveSessionSnapshot['scenario']) || 'interview',
      outputDir: typeof parsed.outputDir === 'string' ? parsed.outputDir : '',
      sessionJsonPath: parsed.sessionJsonPath,
      wavPath: typeof parsed.wavPath === 'string' ? parsed.wavPath : null,
      trackFiles: Array.isArray(parsed.trackFiles) ? parsed.trackFiles : undefined,
      elapsedMs: typeof parsed.elapsedMs === 'number' ? parsed.elapsedMs : 0,
      utteranceCount: typeof parsed.utteranceCount === 'number' ? parsed.utteranceCount : 0,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function dismissRecoverableCrashSession(): void {
  lastCheckpointMeta = null;
  try {
    getLocalStorageSafe()?.removeItem(ACTIVE_LIVE_SESSION_KEY);
  } catch {
    // ignore
  }
}

export async function recoverCrashSession(): Promise<LiveSessionSnapshot | null> {
  const rec = getRecoverableCrashSession();
  if (!rec) return null;
  const restored = await openLiveSessionFromPath(rec.sessionJsonPath);
  dismissRecoverableCrashSession();
  return restored;
}

function emitSnap(next: LiveSessionSnapshot): void {
  snapshot = next;
  syncActiveLiveCheckpoint(next);
  for (const l of listeners) l();
}

let channelLevels: number[] = [];
const channelLevelListeners = new Set<() => void>();

export interface LiveTrackStatus {
  dominantChannel: number | null;
  activeChannels: number[];
  bleedChannels: number[];
  lowLevelChannels: number[];
}

const INITIAL_TRACK_STATUS: LiveTrackStatus = {
  dominantChannel: null,
  activeChannels: [],
  bleedChannels: [],
  lowLevelChannels: [],
};
let trackStatus: LiveTrackStatus = INITIAL_TRACK_STATUS;
const trackStatusListeners = new Set<() => void>();

function emitLevel(rms: number): void {
  micLevel = rms;
  for (const l of levelListeners) l();
}

function emitChannelLevels(levels: number[]): void {
  channelLevels = levels;
  for (const l of channelLevelListeners) l();
}

function emitTrackStatus(next: LiveTrackStatus): void {
  trackStatus = next;
  for (const l of trackStatusListeners) l();
}

export function useLiveChannelLevels(): number[] {
  return useSyncExternalStore(
    (cb) => {
      channelLevelListeners.add(cb);
      return () => {
        channelLevelListeners.delete(cb);
      };
    },
    () => channelLevels
  );
}

export function useLiveTrackStatus(): LiveTrackStatus {
  return useSyncExternalStore(
    (cb) => {
      trackStatusListeners.add(cb);
      return () => {
        trackStatusListeners.delete(cb);
      };
    },
    () => trackStatus
  );
}

function clearElapsedTimer(): void {
  if (elapsedTimer !== null) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function startElapsedTimer(): void {
  clearElapsedTimer();
  let lastTick = Date.now();
  elapsedTimer = setInterval(() => {
    const now = Date.now();
    const dt = now - lastTick;
    lastTick = now;
    if (snapshot.phase === 'recording') {
      emitSnap({ ...snapshot, elapsedMs: snapshot.elapsedMs + dt });
    }
  }, 1000);
}

async function cleanupHardwareAndTransport(): Promise<void> {
  clearElapsedTimer();
  clearStopFallbackTimer();
  partialSpeakerOverrides.clear();
  const cap = activeCapture;
  activeCapture = null;
  if (cap) {
    await cap.stop();
  }
  emitLevel(0);
  emitChannelLevels([]);
  emitTrackStatus(INITIAL_TRACK_STATUS);
  const tr = activeTransport;
  activeTransport = null;
  if (tr) {
    tr.dispose();
  }
}

const RECENT_LIVE_SESSIONS_KEY = 'podcraft.recentLiveSessions';
const MAX_RECENT_LIVE_SESSIONS = 20;

function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // ignore
  }
  return null;
}

export function loadRecentLiveSessions(): RecentLiveSessionItem[] {
  try {
    const storage = getLocalStorageSafe();
    if (!storage) return [];
    const raw = storage.getItem(RECENT_LIVE_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.reportPath === 'string' &&
          Boolean(item.reportPath.trim())
      )
      .slice(0, MAX_RECENT_LIVE_SESSIONS);
  } catch {
    return [];
  }
}

export function recordRecentLiveSession(snap: LiveSessionSnapshot, reportPath: string): void {
  const cleanPath = reportPath.trim();
  if (!cleanPath) return;
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    const item: RecentLiveSessionItem = {
      sessionId: snap.sessionId || `live_${Date.now()}`,
      title: snap.title?.trim() || snap.prep?.title?.trim() || '未命名录制',
      scenario: snap.scenario,
      outputDir: snap.outputDir,
      reportPath: cleanPath,
      wavPath: snap.wavPath,
      minutesPath: snap.minutesPath,
      projectFilePath: snap.projectFilePath ?? null,
      srtPath: snap.srtPath ?? null,
      durationMs: snap.elapsedMs,
      utteranceCount: snap.utterances.length,
      speakerCount: snap.speakers.length,
      updatedAt: Date.now(),
    };
    const current = loadRecentLiveSessions().filter((x) => x.reportPath !== cleanPath);
    const updated = [item, ...current].slice(0, MAX_RECENT_LIVE_SESSIONS);
    storage.setItem(RECENT_LIVE_SESSIONS_KEY, JSON.stringify(updated));
  } catch {
    // ignore storage quota errors
  }
}

export function removeRecentLiveSession(reportPath: string): RecentLiveSessionItem[] {
  const clean = reportPath.trim();
  const next = loadRecentLiveSessions().filter((x) => x.reportPath !== clean);
  try {
    getLocalStorageSafe()?.setItem(RECENT_LIVE_SESSIONS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function buildLiveAnalysisReportDoc(snap: LiveSessionSnapshot) {
  const cleanSnap: LiveSessionSnapshot = {
    ...snap,
    phase: 'stopped',
    partial: null,
    partials: [],
    analyzingUpToUtteranceId: null,
    asrStatus: 'idle',
    llmStatus: 'idle',
  };
  return {
    version: 1,
    savedAt: Date.now(),
    snapshot: cleanSnap,
    speechAnalytics: computeLiveSpeechAnalytics(cleanSnap),
  };
}

function inferAudioFormatFromPath(filePath?: string | null, rawFmt?: unknown): LiveAudioFormat {
  if (rawFmt === 'm4a' || rawFmt === 'mp3' || rawFmt === 'wav') return rawFmt;
  const lower = String(filePath ?? '').toLowerCase();
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'm4a';
  if (lower.endsWith('.mp3')) return 'mp3';
  return 'wav';
}

export function parseAndRestoreLiveSession(
  rawJson: string,
  sourcePath?: string
): LiveSessionSnapshot {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  const base = createInitialLiveSnapshot();
  const dirFromPath = sourcePath
    ? sourcePath.replace(/[\\/][^\\/]+$/, '')
    : null;

  // Case 1: analysis-report.json ({ version: 1, snapshot: { ... } })
  if (parsed && typeof parsed === 'object' && parsed.snapshot && typeof parsed.snapshot === 'object') {
    const s = parsed.snapshot as Partial<LiveSessionSnapshot>;
    const restoredScenario = s.scenario ?? base.scenario;
    const editEnabled = isLiveEditAssistSupported(restoredScenario);
    return {
      ...base,
      ...s,
      scenario: restoredScenario,
      phase: 'stopped',
      partial: null,
      partials: [],
      asrStatus: 'idle',
      llmStatus: 'idle',
      analyzingUpToUtteranceId: null,
      outputDir: s.outputDir || dirFromPath,
      audioFormat: inferAudioFormatFromPath(s.wavPath, s.audioFormat),
      reportPath: sourcePath || s.reportPath || null,
      speakers: Array.isArray(s.speakers) ? s.speakers : [],
      utterances: Array.isArray(s.utterances) ? s.utterances : [],
      profile: s.profile
        ? { ...s.profile, quotes: Array.isArray(s.profile.quotes) ? s.profile.quotes : [] }
        : { background: [], stories: [], viewpoints: [], quotes: [] },
      questions: Array.isArray(s.questions) ? s.questions : [],
      turnSummaries: Array.isArray(s.turnSummaries) ? s.turnSummaries : [],
      keyPoints: Array.isArray(s.keyPoints) ? s.keyPoints : [],
      outline: Array.isArray(s.outline) ? s.outline : [],
      targetFields: Array.isArray(s.targetFields) ? s.targetFields : [],
      topicFlow: Array.isArray(s.topicFlow) ? s.topicFlow : [],
      chatDynamics: s.chatDynamics ?? null,
      aiLogicMap: s.aiLogicMap ?? null,
      logicMapStatus: 'idle',
      logicMapError: null,
      diaryMessages: Array.isArray(s.diaryMessages) ? s.diaryMessages : [],
      discussionAiMessages: Array.isArray(s.discussionAiMessages)
        ? s.discussionAiMessages
        : [],
      speakerAnalysisMode: s.speakerAnalysisMode ?? 'hybrid',
      contentDuplicateHints: Array.isArray(s.contentDuplicateHints)
        ? s.contentDuplicateHints
        : [],
      captureMode: s.captureMode ?? (Array.isArray(s.trackMappings) && s.trackMappings.length > 0 ? 'multitrack' : 'mono'),
      trackMappings: Array.isArray(s.trackMappings) ? s.trackMappings : undefined,
      trackWavPaths: s.trackWavPaths ?? null,
      trackFiles: Array.isArray(s.trackFiles) ? s.trackFiles : [],
      editConfig: editEnabled
        ? (s.editConfig ?? { ...DEFAULT_LIVE_EDIT_CONFIG })
        : {
            enableFillerSuggestions: false,
            enableRetakeAutoCut: false,
            retakeKeywords: [],
            customHabitWords: [],
          },
      editSuggestions: editEnabled && Array.isArray(s.editSuggestions) ? s.editSuggestions : [],
      goldenQuotes: editEnabled && Array.isArray(s.goldenQuotes) ? s.goldenQuotes : [],
    };
  }

  // Case 2: sidecar session.json
  const latestInsight =
    parsed.latestInsight && typeof parsed.latestInsight === 'object'
      ? (parsed.latestInsight as Record<string, unknown>)
      : null;
  const prep =
    parsed.prep && typeof parsed.prep === 'object'
      ? (parsed.prep as LiveSessionPrep)
      : null;
  const rawOutline = Array.isArray(prep?.outline) ? prep!.outline : [];
  const outlineCov = Array.isArray(latestInsight?.outlineCoverage)
    ? (latestInsight!.outlineCoverage as Array<{ id: string; status: LiveOutlineItem['status']; note?: string }>)
    : [];
  const outline: LiveOutlineItem[] = rawOutline.map((o) => {
    const hit = outlineCov.find((c) => c.id === o.id);
    return {
      id: o.id,
      text: o.text,
      status: hit?.status ?? 'not_started',
      note: hit?.note,
    };
  });

  const rawTargetFields = Array.isArray(prep?.targetFields) ? prep!.targetFields : [];
  const tfUpdates = Array.isArray(latestInsight?.targetFieldUpdates)
    ? (latestInsight!.targetFieldUpdates as Array<{
        id: string;
        status: LiveTargetFieldItem['status'];
        value?: string;
        evidenceMs?: number;
      }>)
    : [];
  const targetFields: LiveTargetFieldItem[] = rawTargetFields.map((tf) => {
    const hit = tfUpdates.find((u) => u.id === tf.id);
    return {
      id: tf.id,
      label: tf.label,
      status: hit?.status ?? 'missing',
      value: hit?.value,
      evidenceMs: hit?.evidenceMs,
    };
  });

  const rawQuestions = Array.isArray(latestInsight?.questions)
    ? (latestInsight!.questions as Array<Omit<LiveQuestion, 'status'>>)
    : [];

  const restoredScenario =
    (parsed.scenario as LiveSessionSnapshot['scenario']) || prep?.scenario || 'dialogue';
  const editEnabled = isLiveEditAssistSupported(restoredScenario);

  return {
    ...base,
    sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : `restored_${Date.now()}`,
    phase: 'stopped',
    scenario: restoredScenario,
    title: typeof parsed.title === 'string' ? parsed.title : prep?.title || '已保存的录制',
    prep,
    speakers: Array.isArray(parsed.speakers) ? (parsed.speakers as LiveSpeaker[]) : [],
    outputDir: dirFromPath,
    audioFormat: inferAudioFormatFromPath(
      typeof parsed.wavPath === 'string' ? parsed.wavPath : null,
      parsed.audioFormat
    ),
    wavPath: typeof parsed.wavPath === 'string' ? parsed.wavPath : null,
    trackWavPaths:
      parsed.trackWavPaths && typeof parsed.trackWavPaths === 'object'
        ? (parsed.trackWavPaths as Record<string, string>)
        : null,
    trackFiles: Array.isArray(parsed.trackFiles)
      ? (parsed.trackFiles as LiveTrackFileRecord[])
      : [],
    captureMode:
      parsed.captureMode === 'multitrack' ||
      (Array.isArray(parsed.trackMappings) && parsed.trackMappings.length > 0)
        ? 'multitrack'
        : 'mono',
    trackMappings: Array.isArray(parsed.trackMappings)
      ? (parsed.trackMappings as LiveSessionSnapshot['trackMappings'])
      : undefined,
    editConfig: editEnabled
      ? {
          ...DEFAULT_LIVE_EDIT_CONFIG,
          enableFillerSuggestions: prep?.enableRealtimeEditSuggestions ?? true,
          enableRetakeAutoCut: prep?.enableRetakeAutoCut ?? true,
          retakeKeywords:
            prep?.retakeKeywords && prep.retakeKeywords.length > 0
              ? prep.retakeKeywords
              : [...DEFAULT_RETAKE_KEYWORDS],
        }
      : {
          enableFillerSuggestions: false,
          enableRetakeAutoCut: false,
          retakeKeywords: [],
          customHabitWords: [],
        },
    editSuggestions:
      editEnabled && Array.isArray(parsed.editSuggestions)
        ? (parsed.editSuggestions as LiveEditSuggestion[])
        : [],
    goldenQuotes:
      editEnabled && Array.isArray(parsed.goldenQuotes)
        ? (parsed.goldenQuotes as LiveGoldenQuote[])
        : [],
    sessionJsonPath: sourcePath || null,
    reportPath: sourcePath || null,
    projectFilePath: typeof parsed.projectFilePath === 'string' ? parsed.projectFilePath : null,
    srtPath: typeof parsed.srtPath === 'string' ? parsed.srtPath : null,
    elapsedMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : 0,
    utterances: Array.isArray(parsed.utterances) ? (parsed.utterances as LiveUtterance[]) : [],
    profile:
      latestInsight?.profile && typeof latestInsight.profile === 'object'
        ? {
            ...(latestInsight.profile as LiveSessionSnapshot['profile']),
            quotes: Array.isArray((latestInsight.profile as LiveSessionSnapshot['profile']).quotes)
              ? (latestInsight.profile as LiveSessionSnapshot['profile']).quotes
              : [],
          }
        : { background: [], stories: [], viewpoints: [], quotes: [] },
    questions: rawQuestions.map((q) => ({ ...q, status: 'new' as const })),
    turnSummaries: Array.isArray(latestInsight?.turnSummaries)
      ? (latestInsight!.turnSummaries as LiveSessionSnapshot['turnSummaries'])
      : [],
    keyPoints: Array.isArray(latestInsight?.keyPoints)
      ? (latestInsight!.keyPoints as string[])
      : [],
    outline,
    targetFields,
    currentTopic:
      typeof latestInsight?.currentTopic === 'string' ? latestInsight.currentTopic : '',
    topicFlow: Array.isArray(latestInsight?.topicFlow)
      ? (latestInsight!.topicFlow as LiveSessionSnapshot['topicFlow'])
      : [],
    aiLogicMap:
      latestInsight?.logicMap &&
      typeof latestInsight.logicMap === 'object' &&
      Array.isArray((latestInsight.logicMap as LiveAiLogicMap).nodes)
        ? (latestInsight.logicMap as LiveAiLogicMap)
        : null,
    logicMapStatus: 'idle',
    logicMapError: null,
    finalSummary:
      parsed.finalSummary && typeof parsed.finalSummary === 'object'
        ? (parsed.finalSummary as LiveSessionSnapshot['finalSummary'])
        : null,
    speakerAnalysisMode: prep?.speakerAnalysisMode ?? 'hybrid',
    contentDuplicateHints: [],
  };
}

export async function saveLiveReportAndMinutes(
  snap: LiveSessionSnapshot = snapshot
): Promise<{
  minutesPath: string | null;
  reportPath: string | null;
  projectFilePath: string | null;
  srtPath: string | null;
}> {
  if (!isTauriRuntime() || !snap.outputDir) {
    return {
      minutesPath: snap.minutesPath,
      reportPath: snap.reportPath ?? null,
      projectFilePath: snap.projectFilePath ?? null,
      srtPath: snap.srtPath ?? null,
    };
  }

  const targetSessionId = snap.sessionId;
  const sep = snap.outputDir.includes('\\') ? '\\' : '/';
  const baseDir = snap.outputDir.replace(/[\\/]+$/, '');
  const minutesPath = `${baseDir}${sep}纪要.md`;
  const reportPath = `${baseDir}${sep}analysis-report.json`;

  let projectFilePath: string | null = snap.projectFilePath ?? null;
  let srtPath: string | null = snap.srtPath ?? null;

  const hasAudio = Boolean(
    snap.wavPath ||
      (snap.trackFiles && snap.trackFiles.length > 0) ||
      (snap.trackWavPaths && Object.keys(snap.trackWavPaths).length > 0)
  );
  const shouldSavePodcastArtifacts = isLiveEditAssistSupported(snap.scenario) && hasAudio;

  let srtContent = '';
  let srtHash = '';
  let srtCueCount = 0;

  if (shouldSavePodcastArtifacts) {
    const safeBase = sanitizeLiveProjectBaseName(snap.title || snap.prep?.title);
    srtPath = `${baseDir}${sep}${safeBase}.srt`;
    projectFilePath = `${baseDir}${sep}${safeBase}.podcraft`;

    srtContent = buildSrtFromLiveSession(snap);
    srtHash = computeSubtitleContentHash(srtContent);
    srtCueCount = srtContent.trim()
      ? parseSubtitleDocument(srtContent, `${safeBase}.srt`).cues.length
      : 0;

    try {
      await invoke<string>('save_project_file', {
        filePath: srtPath,
        contentJson: srtContent,
      });
    } catch (err) {
      console.warn('保存实时录制 SRT 字幕失败:', err);
    }

    try {
      const fallbackTracks = buildFallbackSpeakerTracksFromLiveSession(
        { ...snap, projectFilePath, srtPath },
        true
      );
      const initialProject = buildCompletePodcastProjectStateFromLiveSession({
        snap: { ...snap, projectFilePath, srtPath },
        inspectedTracks: fallbackTracks,
        projectFilePath,
        srtFilePath: srtPath,
        srtContentHash: srtHash,
        srtCueCount,
      });
      await invoke<string>('save_project_file', {
        filePath: projectFilePath,
        contentJson: serializeProjectToPodcraftJson(initialProject, projectFilePath),
      });
      recordRecentProject(projectFilePath, initialProject.projectTitle, {
        tracksCount: initialProject.tracks.length,
        durationSec: resolveRecentProjectDurationSec(initialProject),
      });
    } catch (err) {
      console.warn('保存实时录制 .podcraft 工程失败:', err);
    }
  }

  const enrichedSnap: LiveSessionSnapshot = {
    ...snap,
    minutesPath,
    reportPath,
    projectFilePath,
    srtPath,
  };
  const md = buildLiveSessionMarkdown(enrichedSnap);
  const reportDoc = buildLiveAnalysisReportDoc(enrichedSnap);
  const reportJson = JSON.stringify(reportDoc);

  await invoke<string>('save_project_file', { filePath: minutesPath, contentJson: md });
  await invoke<string>('save_project_file', { filePath: reportPath, contentJson: reportJson });

  if (snapshot.sessionId === targetSessionId) {
    const nextSnap: LiveSessionSnapshot = {
      ...snapshot,
      minutesPath,
      reportPath,
      projectFilePath,
      srtPath,
    };
    emitSnap(nextSnap);
    recordRecentLiveSession(nextSnap, reportPath);
  } else {
    recordRecentLiveSession(enrichedSnap, reportPath);
  }

  if (shouldSavePodcastArtifacts && projectFilePath && srtPath) {
    const inputs = buildTrackInputsFromLiveSession(enrichedSnap);
    if (inputs.length > 0) {
      try {
        const alignedTracks = await inspectAndAlignNativeTracks('same_room_sync', inputs);
        if (alignedTracks && alignedTracks.length > 0) {
          const upgradedProject = buildCompletePodcastProjectStateFromLiveSession({
            snap: enrichedSnap,
            inspectedTracks: alignedTracks,
            projectFilePath,
            srtFilePath: srtPath,
            srtContentHash: srtHash,
            srtCueCount,
          });
          await invoke<string>('save_project_file', {
            filePath: projectFilePath,
            contentJson: serializeProjectToPodcraftJson(upgradedProject, projectFilePath),
          });
          recordRecentProject(projectFilePath, upgradedProject.projectTitle, {
            tracksCount: upgradedProject.tracks.length,
            durationSec: resolveRecentProjectDurationSec(upgradedProject),
          });
        }
      } catch (err) {
        console.warn('升级录制工程波形峰值失败（已保留基础工程文件）:', err);
      }
    }
  }

  const linkedPlanId = enrichedSnap.prep?.linkedPlanId;
  if (linkedPlanId) {
    const recordingFiles = Array.from(
      new Set([
        ...(enrichedSnap.trackFiles?.map((tf) => tf.filePath).filter(Boolean) ?? []),
        ...Object.values(enrichedSnap.trackWavPaths ?? {}).filter(Boolean),
        ...(enrichedSnap.wavPath ? [enrichedSnap.wavPath] : []),
      ])
    );
    syncRecordingArtifactsToPlan(linkedPlanId, {
      recordingDir: enrichedSnap.outputDir,
      recordingFiles,
      projectFilePath,
      projectTitle: enrichedSnap.title,
      operation: { stage: 'recording', label: '保存录制' },
    });
  }

  return { minutesPath, reportPath, projectFilePath, srtPath };
}

export async function openLiveSessionFromPath(filePath: string): Promise<LiveSessionSnapshot> {
  const raw = await invoke<string>('load_project_file', { filePath });
  const restored = parseAndRestoreLiveSession(raw, filePath);
  await cleanupHardwareAndTransport();
  emitSnap(restored);
  recordRecentLiveSession(restored, filePath);
  return restored;
}

export async function openLiveSessionFromJsonText(
  rawJson: string,
  filePath?: string
): Promise<LiveSessionSnapshot> {
  const restored = parseAndRestoreLiveSession(rawJson, filePath);
  await cleanupHardwareAndTransport();
  emitSnap(restored);
  if (filePath) {
    recordRecentLiveSession(restored, filePath);
  }
  return restored;
}

async function autoSaveMinutesIfTauri(snap: LiveSessionSnapshot): Promise<void> {
  if (!isTauriRuntime() || !snap.outputDir) return;
  try {
    await saveLiveReportAndMinutes(snap);
  } catch {
    // ignore auto-save failure; user can still export manually
  }
}

export function getLiveSnapshot(): LiveSessionSnapshot {
  return snapshot;
}

export function subscribeLive(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLiveSession(): LiveSessionSnapshot {
  return useSyncExternalStore(subscribeLive, getLiveSnapshot, getLiveSnapshot);
}

export function getLivePhase(): LiveSessionPhase {
  return snapshot.phase;
}

export function useLivePhase(): LiveSessionPhase {
  return useSyncExternalStore(subscribeLive, getLivePhase, getLivePhase);
}

export function getLiveMicLevel(): number {
  return micLevel;
}

export function subscribeLiveMicLevel(listener: () => void): () => void {
  levelListeners.add(listener);
  return () => levelListeners.delete(listener);
}

export function useLiveMicLevel(): number {
  return useSyncExternalStore(subscribeLiveMicLevel, getLiveMicLevel, getLiveMicLevel);
}

/**
 * 根据录制准备选项中的关联文件夹配置，解析发送给后端的 outputDir / baseOutputDir。
 */
export function resolveLiveStartFolderPayload(
  linkedFolderDir?: string,
  linkedFolderUseDirect?: boolean
): { outputDir?: string; baseOutputDir?: string } {
  const dir = (linkedFolderDir ?? '').trim();
  if (!dir) return {};
  return linkedFolderUseDirect ? { outputDir: dir } : { baseOutputDir: dir };
}

export async function startLiveSession(opts: {
  prep: LiveSessionPrep;
  speakers: LiveSpeaker[];
  deviceId?: string;
  multiDeviceIds?: string[];
  trackMappings?: TrackSpeakerMapping[];
  projectState: PodcastProjectState;
}): Promise<void> {
  if (
    snapshot.phase === 'starting' ||
    snapshot.phase === 'recording' ||
    snapshot.phase === 'paused' ||
    snapshot.phase === 'stopping'
  ) {
    return;
  }

  await cleanupHardwareAndTransport();
  audioSeq = 0;

  const sessionId = `live_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const initialOutline: LiveOutlineItem[] = opts.prep.outline.map((o) => ({
    id: o.id,
    text: o.text,
    status: 'not_started',
  }));
  const initialTargetFields: LiveTargetFieldItem[] = (opts.prep.targetFields ?? []).map((f) => ({
    id: f.id,
    label: f.label,
    status: 'missing',
  }));

  const enabledTrackMappings = (opts.trackMappings ?? []).filter((m) => m.enabled);
  const isMultitrack = enabledTrackMappings.length > 0;
  const useNativeMultitrack = isTauriRuntime() && isMultitrack;
  const audioFormat: LiveAudioFormat = opts.prep.audioFormat ?? 'm4a';

  const editAssistEnabled = isLiveEditAssistSupported(opts.prep.scenario);
  const customHabitWords = editAssistEnabled
    ? opts.projectState.glossary
        .filter((g) => g.type === 'habit' && g.word.trim())
        .map((g) => g.word.trim())
    : [];
  const editConfig: LiveEditConfig = editAssistEnabled
    ? {
        enableFillerSuggestions: opts.prep.enableRealtimeEditSuggestions ?? true,
        enableRetakeAutoCut: opts.prep.enableRetakeAutoCut ?? true,
        retakeKeywords:
          opts.prep.retakeKeywords && opts.prep.retakeKeywords.length > 0
            ? opts.prep.retakeKeywords
            : [...DEFAULT_RETAKE_KEYWORDS],
        customHabitWords,
      }
    : {
        enableFillerSuggestions: false,
        enableRetakeAutoCut: false,
        retakeKeywords: [],
        customHabitWords: [],
      };

  const initialPinnedSpeakerId =
    opts.prep.scenario === 'chat' && !isMultitrack && opts.prep.pinFirstSpeaker
      ? opts.prep.firstSpeakerId
      : null;

  const initialMaxSpeakers =
    opts.prep.scenario === 'chat' &&
    opts.prep.chatParticipantMode === 'fixed' &&
    opts.prep.speakerCount > 0
      ? Math.max(1, Math.min(20, Math.round(opts.prep.speakerCount)))
      : null;

  emitSnap({
    ...createInitialLiveSnapshot(),
    sessionId,
    phase: 'starting',
    scenario: opts.prep.scenario,
    title: opts.prep.title.trim() || opts.prep.topic.trim() || '未命名录制',
    prep: opts.prep,
    speakers: opts.speakers,
    outline: initialOutline,
    targetFields: initialTargetFields,
    speakerAnalysisMode: opts.prep.speakerAnalysisMode ?? 'hybrid',
    pinnedSpeakerId: initialPinnedSpeakerId,
    maxSpeakers: initialMaxSpeakers,
    captureMode: isMultitrack ? 'multitrack' : 'mono',
    audioFormat,
    trackMappings: isMultitrack ? enabledTrackMappings : undefined,
    editConfig,
  });

  const platformCfg = getCachedAiPlatformConfig();
  const asrConfig = platformCfg
    ? buildAsrConfigFromPlatform(platformCfg, opts.projectState.asrConfig)
    : opts.projectState.asrConfig;
  const llmConfig = platformCfg
    ? buildLlmConfigForFeature(platformCfg, 'transcript_analysis', opts.projectState.llmConfig)
    : opts.projectState.llmConfig;
  const correctionLlmConfig = platformCfg
    ? buildLlmConfigForFeature(platformCfg, 'live_correction', opts.projectState.llmConfig)
    : opts.projectState.llmConfig;
  const hotwords = opts.projectState.glossary
    .filter((g) => g.type === 'hotword' && g.word.trim())
    .map((g) => g.word.trim());

  const folderPayload = resolveLiveStartFolderPayload(
    opts.prep.linkedFolderDir,
    opts.prep.linkedFolderUseDirect
  );

  const startPayload = {
    type: 'start',
    sessionId,
    ...folderPayload,
    asrEngine: opts.prep.asrEngine,
    hybridRefineProvider: opts.prep.cloudRefineProvider ?? 'auto',
    audioFormat,
    enableStreamCorrection: opts.prep.enableStreamCorrection ?? true,
    useSavedXfyunVoiceprints: asrConfig.useSavedXfyunVoiceprints ?? true,
    speakerAnalysisMode: opts.prep.speakerAnalysisMode ?? 'hybrid',
    pinnedSpeakerId: initialPinnedSpeakerId,
    maxSpeakers: initialMaxSpeakers,
    scenario: opts.prep.scenario,
    title: opts.prep.title.trim() || opts.prep.topic.trim() || '未命名录制',
    prep: {
      topic: opts.prep.topic,
      goals: opts.prep.goals,
      counterpartName: opts.prep.counterpartName,
      counterpartNames: opts.prep.counterpartNames,
      counterpartBackground: opts.prep.counterpartBackground,
      hasHost: opts.prep.hasHost,
      captureAudience: opts.prep.captureAudience,
      chatParticipantMode: opts.prep.chatParticipantMode,
      speakerCount: opts.prep.speakerCount,
      pinFirstSpeaker: opts.prep.pinFirstSpeaker,
      presetSpeakerNames: opts.prep.presetSpeakerNames,
      speechAssistMode: opts.prep.speechAssistMode,
      speechSourceFileName: opts.prep.speechSourceFileName,
      diarySummary: opts.prep.diarySummary,
      diaryTargetMinutes: opts.prep.diaryTargetMinutes,
      linkedPlanId: opts.prep.linkedPlanId,
      linkedPlanTitle: opts.prep.linkedPlanTitle,
      linkedFolderDir: opts.prep.linkedFolderDir?.trim() || undefined,
      linkedFolderUseDirect: Boolean(opts.prep.linkedFolderDir?.trim() && opts.prep.linkedFolderUseDirect),
      aiParticipantEnabled: opts.prep.aiParticipantEnabled,
      aiParticipantRoleId: opts.prep.aiParticipantRoleId,
      aiParticipantRoleName: opts.prep.aiParticipantRoleName,
      aiParticipantPersona: opts.prep.aiParticipantPersona,
      speechSlides: opts.prep.speechSlides?.map((sl) => ({
        pageNumber: sl.pageNumber,
        title: sl.title,
        bullets: sl.bullets,
        speakerNotes: sl.speakerNotes,
      })),
      outline: opts.prep.outline,
      targetFields: opts.prep.targetFields ?? [],
    },
    speakers: opts.speakers,
    firstSpeakerId: opts.prep.firstSpeakerId,
    trackMappings: isMultitrack ? enabledTrackMappings : undefined,
    nativeTrackRecording: useNativeMultitrack,
    asrConfig,
    llmConfig,
    correctionLlmConfig,
    hotwords,
    authToken: loadAccountSession()?.token?.trim() || asrConfig.authToken || llmConfig.authToken || '',
    allowByok: Boolean(asrConfig.allowByok || llmConfig.allowByok),
    budgetPointsCap: (opts.prep as { budgetPointsCap?: number }).budgetPointsCap ?? 3000,
  };

  let captureReady = false;
  let aborted = false;
  const pendingChunks: Int16Array[] = [];
  const pendingMultitrackFrames: MultitrackAudioFrame[] = [];
  let resolvedTransport: LiveTransportHandle | null = null;
  let resolvedCapture: LiveAudioCaptureHandle | null = null;

  try {
    const transportPromise = startLiveSessionTransport(startPayload, (ev) => {
      if (ev.type === 'track_status') {
        emitTrackStatus({
          dominantChannel: ev.dominantChannel,
          activeChannels: ev.activeChannels,
          bleedChannels: ev.bleedChannels,
          lowLevelChannels: ev.lowLevelChannels ?? [],
        });
        return;
      }
      if ((ev as { type?: string }).type === 'billing_downgrade') {
        const reason = String((ev as { message?: string }).message || '云端 AI 声望预算已达上限或余额不足，已无感切回本地引擎');
        emitSnap({
          ...snapshot,
          llmStatus: 'disabled',
          llmMessage: reason,
        });
        notifyWalletBalanceChanged();
        notifyAiUsageUpdated();
        return;
      }
      let next = applyLiveEvent(snapshot, ev);
      let deferredAssign: {
        utteranceId: string;
        speakerId: string;
        applyToLabel: boolean;
      } | null = null;

      if (ev.type === 'partial') {
        const pKey = getLivePartialKey(ev, next.captureMode);
        const override = partialSpeakerOverrides.get(pKey);
        if (override) {
          if (Math.abs(ev.startMs - override.startMs) <= 2000) {
            const nextPartials = (next.partials ?? []).map((p) =>
              getLivePartialKey(p, next.captureMode) === pKey
                ? { ...p, speakerId: override.speakerId }
                : p
            );
            next = {
              ...next,
              partial: next.partial
                ? { ...next.partial, speakerId: override.speakerId }
                : null,
              partials: nextPartials,
            };
          } else {
            partialSpeakerOverrides.delete(pKey);
          }
        }
      } else if (ev.type === 'final') {
        const fKey = getLivePartialKey(ev.utterance, next.captureMode);
        const override = partialSpeakerOverrides.get(fKey);
        if (override) {
          partialSpeakerOverrides.delete(fKey);
          if (Math.abs(ev.utterance.startMs - override.startMs) <= 5000) {
            next = {
              ...next,
              utterances: next.utterances.map((u) =>
                u.id === ev.utterance.id
                  ? { ...u, speakerId: override.speakerId, speakerSource: 'manual' }
                  : u
              ),
            };
            deferredAssign = {
              utteranceId: ev.utterance.id,
              speakerId: override.speakerId,
              applyToLabel: override.applyToLabel,
            };
          }
        }
      }

      if (!captureReady && next.phase === 'recording') {
        next = { ...next, phase: 'starting' };
      }
      emitSnap(next);

      if (ev.type === 'final' || (ev.type === 'utterance_correction' && ev.status === 'done')) {
        syncEditStateToSidecar();
      }
      if (
        (ev.type === 'utterance_correction' && ev.status === 'done') ||
        ev.type === 'insight' ||
        ev.type === 'final_summary' ||
        ev.type === 'speaker_analysis'
      ) {
        notifyAiUsageUpdated();
      }

      if (deferredAssign) {
        activeTransport?.send([
          {
            type: 'assign_speaker',
            utteranceId: deferredAssign.utteranceId,
            speakerId: deferredAssign.speakerId,
            applyToLabel: deferredAssign.applyToLabel,
          },
        ]);
      }

      if (ev.type === 'error' && ev.fatal) {
        clearStopFallbackTimer();
        void cleanupHardwareAndTransport();
      } else if (ev.type === 'stopped') {
        clearStopFallbackTimer();
        notifyWalletBalanceChanged();
        notifyAiUsageUpdated();
        void (async () => {
          await cleanupHardwareAndTransport();
          await autoSaveMinutesIfTauri(snapshot);
        })();
      } else if (ev.type === 'process_exit' && next.phase !== 'recording' && next.phase !== 'paused') {
        clearStopFallbackTimer();
        void cleanupHardwareAndTransport();
      }
    }).then((tr) => {
      resolvedTransport = tr;
      return tr;
    });

    const launchCapture = (trackRecordings?: Array<{ channelIndex: number; filePath: string }>) =>
      startLiveAudioCapture({
        deviceId: opts.deviceId,
        multiDeviceIds: isMultitrack ? opts.multiDeviceIds : undefined,
        captureMode: isMultitrack ? 'multitrack' : 'mono',
        activeChannels: isMultitrack
          ? enabledTrackMappings.map((m) => m.channelIndex)
          : undefined,
        sessionId: useNativeMultitrack ? sessionId : undefined,
        audioFormat,
        trackRecordings,
        onLevel: (rms) => emitLevel(rms),
        onChannelLevels: (levels) => emitChannelLevels(levels),
        onChunk: isMultitrack
          ? undefined
          : (pcm) => {
              if (aborted) return;
              if (
                snapshot.phase === 'paused' ||
                snapshot.phase === 'stopping' ||
                snapshot.phase === 'stopped' ||
                snapshot.phase === 'error'
              ) {
                return;
              }
              if (!activeTransport) {
                if (pendingChunks.length < 200) {
                  pendingChunks.push(pcm);
                }
                return;
              }
              const seq = audioSeq++;
              activeTransport.send([{ type: 'audio', pcm: int16ToBase64(pcm), seq }]);
            },
        onMultitrackFrame: isMultitrack
          ? (frame) => {
              if (aborted) return;
              if (
                snapshot.phase === 'paused' ||
                snapshot.phase === 'stopping' ||
                snapshot.phase === 'stopped' ||
                snapshot.phase === 'error'
              ) {
                return;
              }
              if (!activeTransport) {
                if (pendingMultitrackFrames.length < 200) {
                  pendingMultitrackFrames.push(frame);
                }
                return;
              }
              const seq = audioSeq++;
              activeTransport.send([
                {
                  type: 'audio_multitrack',
                  seq,
                  channels: frame.channels.map((c) => ({
                    channelIndex: c.channelIndex,
                    pcm: int16ToBase64(c.pcm),
                  })),
                },
              ]);
            }
          : undefined,
      }).then((cap) => {
        resolvedCapture = cap;
        return cap;
      });

    let transport: LiveTransportHandle;
    let capture: LiveAudioCaptureHandle;
    let nativeTrackFiles: LiveTrackFileRecord[] | undefined;
    let nativeTrackWavPaths: Record<string, string> | undefined;

    if (useNativeMultitrack) {
      transport = await transportPromise;
      const outDir = (transport.outputDir || snapshot.outputDir || '').replace(/[\\/]+$/, '');
      const sep = outDir.includes('\\') ? '\\' : '/';
      const trackRecordings = outDir
        ? enabledTrackMappings.map((m, idx) => {
            const spkName =
              opts.speakers.find((s) => s.id === m.speakerId)?.name ||
              m.speakerName ||
              m.channelLabel;
            const fname = buildTrackAudioFileName(
              idx,
              spkName,
              m.channelLabel,
              m.channelIndex,
              audioFormat
            );
            return {
              channelIndex: m.channelIndex,
              filePath: `${outDir}${sep}tracks${sep}${fname}`,
            };
          })
        : undefined;
      capture = await launchCapture(trackRecordings);
      if (capture.trackFiles && capture.trackFiles.length > 0) {
        nativeTrackFiles = capture.trackFiles.map((tf) => {
          const mapping = enabledTrackMappings.find((m) => m.channelIndex === tf.channelIndex);
          const spk = opts.speakers.find((s) => s.id === mapping?.speakerId);
          const fname =
            tf.filePath.split(/[/\\]/).pop() || `track_${tf.channelIndex + 1}.${audioFormat}`;
          const tfFmt = inferAudioFormatFromPath(tf.filePath, tf.format);
          return {
            channelIndex: tf.channelIndex,
            channelLabel: mapping?.channelLabel || `Ch ${tf.channelIndex + 1}`,
            speakerId: mapping?.speakerId || spk?.id || `spk_track_${tf.channelIndex + 1}`,
            speakerName: spk?.name || mapping?.speakerName || mapping?.channelLabel || `发言人 ${tf.channelIndex + 1}`,
            fileName: fname,
            filePath: tf.filePath,
            sampleRate: tf.sampleRate,
            bitDepth: tf.bitDepth,
            channels: tf.channels,
            format: tfFmt,
            bitrateKbps: tf.bitrateKbps,
            recorder: 'native' as const,
            status: 'recording' as const,
          };
        });
        nativeTrackWavPaths = {};
        for (const tf of nativeTrackFiles) {
          nativeTrackWavPaths[String(tf.channelIndex)] = tf.filePath;
        }
        transport.send([{ type: 'register_track_files', trackFiles: nativeTrackFiles }]);
      }
    } else {
      const capturePromise = launchCapture();
      [transport, capture] = await Promise.all([transportPromise, capturePromise]);
    }

    const currentPhase = getLivePhase();
    if (currentPhase === 'stopping' || currentPhase === 'stopped') {
      aborted = true;
      await capture.stop().catch(() => {});
      await transport.stop().catch(() => {});
      transport.dispose();
      return;
    }

    activeTransport = transport;
    activeCapture = capture;
    captureReady = true;

    if (pendingMultitrackFrames.length > 0) {
      const cmds = pendingMultitrackFrames
        .splice(0, pendingMultitrackFrames.length)
        .map((frame) => ({
          type: 'audio_multitrack',
          seq: audioSeq++,
          channels: frame.channels.map((c) => ({
            channelIndex: c.channelIndex,
            pcm: int16ToBase64(c.pcm),
          })),
        }));
      transport.send(cmds);
    }

    if (pendingChunks.length > 0) {
      const cmds = pendingChunks.splice(0, pendingChunks.length).map((pcm) => ({
        type: 'audio',
        pcm: int16ToBase64(pcm),
        seq: audioSeq++,
      }));
      transport.send(cmds);
    }

    emitSnap({
      ...snapshot,
      outputDir: transport.outputDir || snapshot.outputDir,
      trackFiles:
        nativeTrackFiles && nativeTrackFiles.length > 0
          ? nativeTrackFiles
          : snapshot.trackFiles,
      trackWavPaths: nativeTrackWavPaths ?? snapshot.trackWavPaths ?? null,
      phase: 'recording',
    });
    startElapsedTimer();
  } catch (err) {
    aborted = true;
    pendingChunks.length = 0;
    pendingMultitrackFrames.length = 0;
    const capToStop = resolvedCapture as LiveAudioCaptureHandle | null;
    if (capToStop && !activeCapture) {
      await capToStop.stop().catch(() => {});
    }
    const trToStop = resolvedTransport as LiveTransportHandle | null;
    if (trToStop && !activeTransport) {
      await trToStop.stop().catch(() => {});
      trToStop.dispose();
    }
    await cleanupHardwareAndTransport();
    emitSnap({
      ...snapshot,
      phase: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

export function pauseLiveSession(): void {
  if (snapshot.phase !== 'recording') return;
  activeCapture?.pause();
  activeTransport?.send([{ type: 'pause' }]);
  emitLevel(0);
  emitSnap({ ...snapshot, phase: 'paused' });
}

export function resumeLiveSession(): void {
  if (snapshot.phase !== 'paused') return;
  activeTransport?.send([{ type: 'resume' }]);
  activeCapture?.resume();
  emitSnap({ ...snapshot, phase: 'recording' });
}

export async function forceFinishStopLiveSession(): Promise<void> {
  clearStopFallbackTimer();
  if (snapshot.phase === 'stopped' || snapshot.phase === 'idle') {
    return;
  }
  const finalizedTrackFiles = snapshot.trackFiles?.map((tf) => ({
    ...tf,
    status: 'saved' as const,
  }));
  await cleanupHardwareAndTransport();
  emitSnap({
    ...snapshot,
    phase: 'stopped',
    partial: null,
    partials: [],
    stoppingMessage: null,
    audioSavedOnStop: true,
    trackFiles: finalizedTrackFiles,
  });
  await autoSaveMinutesIfTauri(snapshot);
}

export async function stopLiveSession(): Promise<void> {
  if (snapshot.phase !== 'recording' && snapshot.phase !== 'paused' && snapshot.phase !== 'starting') {
    return;
  }
  clearElapsedTimer();
  clearStopFallbackTimer();
  emitLevel(0);
  emitSnap({
    ...snapshot,
    phase: 'stopping',
    partial: null,
    partials: [],
    stoppingMessage: '正在停止麦克风并封存录音文件…',
    audioSavedOnStop: false,
  });

  stopFallbackTimer = setTimeout(() => {
    void forceFinishStopLiveSession();
  }, 28_000);

  const cap = activeCapture;
  activeCapture = null;
  if (cap) {
    await cap.stop().catch(() => {});
  }
  if (activeTransport) {
    try {
      await activeTransport.stop();
    } catch {
      await forceFinishStopLiveSession();
    }
  } else {
    await forceFinishStopLiveSession();
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-6 ? dot / denom : 0;
}

const CONTENT_CONTINUATION_RE =
  /^(?:然后|而且|并且|另外|还有|所以|比如|不过|但是|其实|也就是说|换句话说)/;
const CONTENT_QUESTION_RE =
  /(?:请问|怎么看|觉得|能不能|为什么|如何|是否|吗[？?]?$|呢[？?]?$|[？?]$)/;
const CONTENT_STOP_BIGRAMS = new Set([
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '什么',
  '怎么',
  '就是',
  '然后',
  '因为',
  '所以',
  '可以',
  '没有',
  '不是',
  '觉得',
  '还是',
  '一个',
  '一些',
  '如果',
]);

function extractChineseBigrams(text: string): Set<string> {
  const cleaned = text.replace(/[^\u4e00-\u9fa5]/g, '');
  const set = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    const bg = cleaned.slice(i, i + 2);
    if (!CONTENT_STOP_BIGRAMS.has(bg)) {
      set.add(bg);
    }
  }
  return set;
}

function countSharedBigrams(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const item of a) {
    if (b.has(item)) count += 1;
  }
  return count;
}

/**
 * 在修改某段语音的发言人后，基于每段语音保留的声纹信息与内容上下文，找出建议一并修改的其他语音片段。
 */
export function findSpeakerReassignSuggestions(
  utterances: LiveUtterance[],
  sourceUtteranceId: string,
  targetSpeakerId: string,
  speakers?: LiveSpeaker[]
): LiveSpeakerSuggestionCandidate[] {
  const src = utterances.find((u) => u.id === sourceUtteranceId);
  if (!src) return [];

  const srcCluster = src.voiceprintCluster || src.speakerLabel || '';
  const srcVec = src.voiceprintVector;
  const oldSpeakerId = src.speakerId;
  const srcBigrams = extractChineseBigrams(src.text);
  const srcIsQuestion = CONTENT_QUESTION_RE.test(src.text.trim());
  const targetSpk = speakers?.find((s) => s.id === targetSpeakerId);
  const targetIsInterviewer =
    targetSpk?.role === 'self' || targetSpk?.speakerKind === 'host';

  const suggestions: LiveSpeakerSuggestionCandidate[] = [];
  for (const u of utterances) {
    if (u.id === sourceUtteranceId) continue;
    if (u.speakerId === targetSpeakerId) continue;
    if (u.speakerSource === 'manual' || u.speakerSource === 'track') continue;

    const uCluster = u.voiceprintCluster || u.speakerLabel || '';
    if (srcCluster && uCluster && srcCluster === uCluster) {
      suggestions.push({
        utteranceId: u.id,
        reason: `相同声纹 (${srcCluster})`,
        similarity: 0.95,
      });
      continue;
    }

    if (srcVec && srcVec.length > 0 && u.voiceprintVector && u.voiceprintVector.length > 0) {
      const sim = cosineSimilarity(srcVec, u.voiceprintVector);
      if (sim >= 0.86) {
        suggestions.push({
          utteranceId: u.id,
          reason: `声纹相似度 ${Math.round(sim * 100)}%`,
          similarity: Number(sim.toFixed(2)),
        });
        continue;
      }
    }

    const uText = u.text.trim();
    const uBigrams = extractChineseBigrams(uText);
    const sharedBigrams = countSharedBigrams(srcBigrams, uBigrams);
    const timeDistMs = Math.abs(u.startMs - src.startMs);

    // 内容关联 1：同原发言人且时间相邻，语义延续或共享关键词
    if (
      u.speakerId === oldSpeakerId &&
      timeDistMs <= 25_000 &&
      (CONTENT_CONTINUATION_RE.test(uText) || sharedBigrams >= 2)
    ) {
      suggestions.push({
        utteranceId: u.id,
        reason: '内容语义连贯',
        similarity: 0.81,
      });
      continue;
    }

    // 内容关联 2：目标为提问/主持人角色且源句与候选句均属提问引导语境
    if (
      targetIsInterviewer &&
      srcIsQuestion &&
      CONTENT_QUESTION_RE.test(uText) &&
      uText.length <= 70
    ) {
      suggestions.push({
        utteranceId: u.id,
        reason: '同属提问/引导内容',
        similarity: 0.78,
      });
      continue;
    }

    // 内容关联 3：跨段内容主题/关键词高度重合
    if (sharedBigrams >= 3 && u.speakerId === oldSpeakerId) {
      suggestions.push({
        utteranceId: u.id,
        reason: '内容主题与视角关联',
        similarity: 0.76,
      });
      continue;
    }

    // 若缺少声纹特征（如极短句 fallback），当属于原发言人且时间相邻时提供次级建议
    if (
      !uCluster &&
      u.speakerId === oldSpeakerId &&
      Math.abs(u.startMs - src.startMs) <= 30_000
    ) {
      suggestions.push({
        utteranceId: u.id,
        reason: '相邻同原发言人短句',
        similarity: 0.72,
      });
    }
  }

  return suggestions;
}

export function assignLiveSpeaker(
  utteranceId: string,
  speakerId: string,
  applyToLabel = true
): void {
  emitSnap({
    ...snapshot,
    utterances: snapshot.utterances.map((u) =>
      u.id === utteranceId
        ? { ...u, speakerId, speakerSource: 'manual', splitSuggestion: undefined }
        : u
    ),
  });
  activeTransport?.send([
    { type: 'assign_speaker', utteranceId, speakerId, applyToLabel },
  ]);
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

export function batchAssignLiveSpeaker(
  utteranceIds: string[],
  speakerId: string,
  applyToLabel = true
): void {
  if (utteranceIds.length === 0) return;
  const idSet = new Set(utteranceIds);
  emitSnap({
    ...snapshot,
    utterances: snapshot.utterances.map((u) =>
      idSet.has(u.id)
        ? { ...u, speakerId, speakerSource: 'manual', splitSuggestion: undefined }
        : u
    ),
  });
  activeTransport?.send(
    utteranceIds.map((utteranceId) => ({
      type: 'assign_speaker',
      utteranceId,
      speakerId,
      applyToLabel,
    }))
  );
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

export function setLiveMaxSpeakers(maxSpeakers: number | null): void {
  const normalized =
    typeof maxSpeakers === 'number' && Number.isFinite(maxSpeakers) && maxSpeakers > 0
      ? Math.max(1, Math.min(20, Math.round(maxSpeakers)))
      : null;
  emitSnap({
    ...snapshot,
    maxSpeakers: normalized,
  });
  activeTransport?.send([{ type: 'set_max_speakers', maxSpeakers: normalized ?? 0 }]);
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

export function addLiveSpeaker(
  name: string,
  role: LiveSpeakerRole = 'counterpart'
): LiveSpeaker | null {
  if (
    snapshot.maxSpeakers &&
    snapshot.maxSpeakers > 0 &&
    snapshot.speakers.length >= snapshot.maxSpeakers
  ) {
    return null;
  }
  const cleanName = name.trim() || `发言人 ${snapshot.speakers.length + 1}`;
  const speaker: LiveSpeaker = {
    id: `spk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    role,
  };
  emitSnap({
    ...snapshot,
    speakers: [...snapshot.speakers, speaker],
  });
  activeTransport?.send([{ type: 'add_speaker', speaker }]);
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
  return speaker;
}

/**
 * 在自然语言文本中安全替换发言人名称，避免英文/数字编号前缀误匹配（如 "发言人 1" 不应匹配 "发言人 10"）。
 */
export function replaceSpeakerNameInText(
  text: string,
  oldName: string,
  newName: string
): string {
  const cleanOld = oldName.trim();
  const cleanNew = newName.trim();
  if (!text || !cleanOld || !cleanNew || cleanOld === cleanNew) return text;
  const escaped = cleanOld.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'g');
  return text.replace(pattern, cleanNew);
}

function renameSpeakerInKeyPoints(
  keyPoints: string[],
  oldName: string | undefined,
  newName: string
): string[] {
  const cleanOld = (oldName ?? '').trim();
  const cleanNew = newName.trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew || keyPoints.length === 0) {
    return keyPoints;
  }
  return keyPoints.map((kp) => replaceSpeakerNameInText(kp, cleanOld, cleanNew));
}

export function updateLiveSpeaker(
  speakerId: string,
  patch: { name?: string; role?: LiveSpeakerRole }
): boolean {
  const target = snapshot.speakers.find((s) => s.id === speakerId);
  if (!target) return false;
  const trimmedName = patch.name !== undefined ? patch.name.trim() : target.name;
  const nextName = trimmedName || target.name;
  const nextRole = patch.role ?? target.role;
  const nameChanged = nextName !== target.name;
  const roleChanged = nextRole !== target.role;
  if (!nameChanged && !roleChanged) return true;

  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.map((s) =>
      s.id === speakerId ? { ...s, name: nextName, role: nextRole } : s
    ),
    trackMappings: snapshot.trackMappings?.map((m) =>
      m.speakerId === speakerId ? { ...m, speakerName: nextName, role: nextRole } : m
    ),
    topicFlow:
      nameChanged && snapshot.topicFlow
        ? snapshot.topicFlow.map((tf) => ({
            ...tf,
            speakers: tf.speakers?.map((n) => (n === target.name ? nextName : n)),
          }))
        : snapshot.topicFlow,
    keyPoints: nameChanged
      ? renameSpeakerInKeyPoints(snapshot.keyPoints, target.name, nextName)
      : snapshot.keyPoints,
  });

  if (nameChanged) {
    activeTransport?.send([{ type: 'rename_speaker', speakerId, name: nextName }]);
  }
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
  return true;
}

export function removeLiveSpeaker(
  speakerId: string,
  reassignToSpeakerId?: string
): boolean {
  if (snapshot.speakers.length <= 1) return false;
  const target = snapshot.speakers.find((s) => s.id === speakerId);
  if (!target) return false;

  const fallback =
    (reassignToSpeakerId &&
      reassignToSpeakerId !== speakerId &&
      snapshot.speakers.find((s) => s.id === reassignToSpeakerId)) ||
    snapshot.speakers.find((s) => s.id !== speakerId);
  if (!fallback) return false;

  const affectedUtteranceIds: string[] = [];
  const nextUtterances = snapshot.utterances.map((u) => {
    if (u.speakerId !== speakerId) return u;
    affectedUtteranceIds.push(u.id);
    return { ...u, speakerId: fallback.id, speakerSource: 'manual' as const };
  });

  const nextTurnSummaries = snapshot.turnSummaries.map((ts) =>
    ts.speakerId === speakerId ? { ...ts, speakerId: fallback.id } : ts
  );

  const nextTopicFlow = snapshot.topicFlow?.map((tf) => {
    if (!tf.speakers || tf.speakers.length === 0) return tf;
    const mapped = tf.speakers.map((name) =>
      name === target.name ? fallback.name : name
    );
    return { ...tf, speakers: Array.from(new Set(mapped)) };
  });

  const nextPartial =
    snapshot.partial && snapshot.partial.speakerId === speakerId
      ? { ...snapshot.partial, speakerId: fallback.id }
      : snapshot.partial;
  const nextPartials = (snapshot.partials ?? []).map((p) =>
    p.speakerId === speakerId ? { ...p, speakerId: fallback.id } : p
  );

  const nextDupHints = (snapshot.contentDuplicateHints ?? []).filter(
    (h) => h.sourceSpeakerId !== speakerId && h.targetSpeakerId !== speakerId
  );

  const mapProfileSpk = <T extends { speakerId?: string }>(items: T[]): T[] =>
    items.map((it) => (it.speakerId === speakerId ? { ...it, speakerId: fallback.id } : it));

  const nextProfile = {
    ...snapshot.profile,
    background: mapProfileSpk(snapshot.profile.background),
    stories: mapProfileSpk(snapshot.profile.stories),
    viewpoints: mapProfileSpk(snapshot.profile.viewpoints),
    quotes: mapProfileSpk(snapshot.profile.quotes ?? []),
  };

  const nextTrackMappings = snapshot.trackMappings?.map((m) =>
    m.speakerId === speakerId
      ? { ...m, speakerId: fallback.id, speakerName: fallback.name }
      : m
  );

  const nextAiLogicMap = snapshot.aiLogicMap
    ? {
        ...snapshot.aiLogicMap,
        nodes: snapshot.aiLogicMap.nodes.map((n) =>
          n.speakerId === speakerId ? { ...n, speakerId: fallback.id } : n
        ),
      }
    : snapshot.aiLogicMap;

  const nextPinnedSpeakerId =
    snapshot.pinnedSpeakerId === speakerId ? null : snapshot.pinnedSpeakerId;

  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.filter((s) => s.id !== speakerId),
    pinnedSpeakerId: nextPinnedSpeakerId,
    utterances: nextUtterances,
    turnSummaries: nextTurnSummaries,
    topicFlow: nextTopicFlow,
    keyPoints: renameSpeakerInKeyPoints(snapshot.keyPoints, target.name, fallback.name),
    profile: nextProfile,
    trackMappings: nextTrackMappings,
    aiLogicMap: nextAiLogicMap,
    partial: nextPartial,
    partials: nextPartials,
    contentDuplicateHints: nextDupHints,
  });

  if (snapshot.pinnedSpeakerId === speakerId) {
    activeTransport?.send([{ type: 'set_pinned_speaker', speakerId: null }]);
  }

  if (affectedUtteranceIds.length > 0) {
    activeTransport?.send(
      affectedUtteranceIds.map((utteranceId) => ({
        type: 'assign_speaker',
        utteranceId,
        speakerId: fallback.id,
        applyToLabel: true,
      }))
    );
  }

  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
  return true;
}

export function renameLiveSpeaker(speakerId: string, newName: string): void {
  const cleanName = newName.trim();
  if (!cleanName) return;
  const oldName = snapshot.speakers.find((s) => s.id === speakerId)?.name;
  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.map((s) =>
      s.id === speakerId ? { ...s, name: cleanName } : s
    ),
    trackMappings: snapshot.trackMappings?.map((m) =>
      m.speakerId === speakerId ? { ...m, speakerName: cleanName } : m
    ),
    topicFlow:
      oldName && oldName !== cleanName && snapshot.topicFlow
        ? snapshot.topicFlow.map((tf) => ({
            ...tf,
            speakers: tf.speakers?.map((n) => (n === oldName ? cleanName : n)),
          }))
        : snapshot.topicFlow,
    keyPoints: renameSpeakerInKeyPoints(snapshot.keyPoints, oldName, cleanName),
  });
  activeTransport?.send([{ type: 'rename_speaker', speakerId, name: cleanName }]);
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

export function updateLiveTrackMappings(nextMappings: TrackSpeakerMapping[]): void {
  const enabled = nextMappings.filter((m) => m.enabled);
  const bySpk = new Map<string, TrackSpeakerMapping>();
  for (const m of enabled) {
    if (!bySpk.has(m.speakerId)) bySpk.set(m.speakerId, m);
  }
  const existingIds = new Set(snapshot.speakers.map((s) => s.id));
  const renamedPairs: Array<{ oldName: string; newName: string }> = [];
  const updatedSpeakers = snapshot.speakers.map((s) => {
    const m = bySpk.get(s.id);
    if (!m) return s;
    const nextName = m.speakerName.trim() || s.name;
    if (nextName !== s.name) {
      renamedPairs.push({ oldName: s.name, newName: nextName });
    }
    return {
      ...s,
      name: nextName,
      role: m.role,
      trackChannelIndex: m.channelIndex,
      trackLabel: m.channelLabel,
    };
  });
  for (const [sid, m] of bySpk.entries()) {
    if (!existingIds.has(sid)) {
      updatedSpeakers.push({
        id: sid,
        name: m.speakerName.trim() || m.channelLabel,
        role: m.role,
        speakerKind: m.role === 'self' ? 'host' : 'guest',
        trackChannelIndex: m.channelIndex,
        trackLabel: m.channelLabel,
      });
    }
  }
  let nextTopicFlow = snapshot.topicFlow;
  let nextKeyPoints = snapshot.keyPoints;
  for (const { oldName, newName } of renamedPairs) {
    if (nextTopicFlow) {
      nextTopicFlow = nextTopicFlow.map((tf) => ({
        ...tf,
        speakers: tf.speakers?.map((n) => (n === oldName ? newName : n)),
      }));
    }
    nextKeyPoints = renameSpeakerInKeyPoints(nextKeyPoints, oldName, newName);
  }
  const enabledChannels = new Set(enabled.map((m) => m.channelIndex));
  const channelSpeakerMap = new Map(enabled.map((m) => [m.channelIndex, m.speakerId]));
  const nextPartials = (snapshot.partials ?? [])
    .filter(
      (p) =>
        typeof p.trackChannelIndex !== 'number' || enabledChannels.has(p.trackChannelIndex)
    )
    .map((p) =>
      typeof p.trackChannelIndex === 'number' && channelSpeakerMap.has(p.trackChannelIndex)
        ? { ...p, speakerId: channelSpeakerMap.get(p.trackChannelIndex) }
        : p
    );
  const nextPartial =
    snapshot.partial &&
    typeof snapshot.partial.trackChannelIndex === 'number' &&
    !enabledChannels.has(snapshot.partial.trackChannelIndex)
      ? nextPartials[nextPartials.length - 1] ?? null
      : snapshot.partial &&
          typeof snapshot.partial.trackChannelIndex === 'number' &&
          channelSpeakerMap.has(snapshot.partial.trackChannelIndex)
        ? {
            ...snapshot.partial,
            speakerId: channelSpeakerMap.get(snapshot.partial.trackChannelIndex),
          }
        : snapshot.partial;
  emitSnap({
    ...snapshot,
    speakers: updatedSpeakers,
    trackMappings: nextMappings,
    topicFlow: nextTopicFlow,
    keyPoints: nextKeyPoints,
    partial: nextPartial,
    partials: nextPartials,
  });
  activeTransport?.send([{ type: 'update_track_mappings', trackMappings: enabled }]);
}

function averageVoiceprintVector(utterances: LiveUtterance[]): number[] | null {
  const vecs = utterances
    .map((u) => u.voiceprintVector)
    .filter((v): v is number[] => Array.isArray(v) && v.length > 0);
  if (vecs.length === 0) return null;
  const dim = vecs[0].length;
  const acc = new Array<number>(dim).fill(0);
  let count = 0;
  for (const v of vecs) {
    if (v.length !== dim) continue;
    for (let i = 0; i < dim; i++) acc[i] += v[i];
    count += 1;
  }
  if (count === 0) return null;
  return acc.map((x) => x / count);
}

const DEFAULT_SPEAKER_NAME_PATTERNS: RegExp[] = [
  /^发言人\s*\d*$/,
  /^嘉宾\s*\d*$/,
  /^参与者\s*\d*$/,
  /^主持人\s*\d*$/,
  /^主讲人\s*\d*$/,
  /^speaker[\s_-]*\d*$/i,
  /^未命名.*$/,
];

const DEFAULT_SPEAKER_EXACT_NAMES = new Set([
  '我',
  '我方',
  '对方',
  '提问/私下讨论',
]);

/**
 * 判断发言人是否已有明确自定义命名（非默认占位名称）。
 */
export function isLiveSpeakerNamed(
  speaker?: Pick<LiveSpeaker, 'name'> | null
): boolean {
  const clean = speaker?.name?.trim() ?? '';
  if (!clean) return false;
  if (DEFAULT_SPEAKER_EXACT_NAMES.has(clean)) return false;
  return !DEFAULT_SPEAKER_NAME_PATTERNS.some((re) => re.test(clean));
}

/**
 * 检测疑似同一人的发言人列表（基于声纹特征、内容重复线索、推断姓名或同名发言人）。
 */
export function findSuspectedDuplicateSpeakers(
  snap: LiveSessionSnapshot
): SuspectedDuplicateSpeakerPair[] {
  if (snap.speakers.length < 2) return [];
  const uttsBySpeaker = new Map<string, LiveUtterance[]>();
  for (const sp of snap.speakers) uttsBySpeaker.set(sp.id, []);
  for (const u of snap.utterances) {
    const arr = uttsBySpeaker.get(u.speakerId);
    if (arr) arr.push(u);
  }

  const clustersBySpeaker = new Map<string, Set<string>>();
  const avgVecBySpeaker = new Map<string, number[] | null>();
  for (const sp of snap.speakers) {
    const list = uttsBySpeaker.get(sp.id) ?? [];
    const clusters = new Set<string>();
    for (const u of list) {
      const c = u.voiceprintCluster || u.speakerLabel || '';
      if (c) clusters.add(c);
    }
    clustersBySpeaker.set(sp.id, clusters);
    avgVecBySpeaker.set(sp.id, averageVoiceprintVector(list));
  }

  const contentHintMap = new Map<string, { confidence: number; reason: string }>();
  for (const h of snap.contentDuplicateHints ?? []) {
    const key = [h.sourceSpeakerId, h.targetSpeakerId].sort().join('|');
    const prev = contentHintMap.get(key);
    if (!prev || h.confidence > prev.confidence) {
      contentHintMap.set(key, { confidence: h.confidence, reason: h.reason });
    }
  }

  const pairs: SuspectedDuplicateSpeakerPair[] = [];
  for (let i = 0; i < snap.speakers.length; i++) {
    for (let j = i + 1; j < snap.speakers.length; j++) {
      const spA = snap.speakers[i];
      const spB = snap.speakers[j];
      if (
        typeof spA.trackChannelIndex === 'number' &&
        typeof spB.trackChannelIndex === 'number' &&
        spA.trackChannelIndex !== spB.trackChannelIndex
      ) {
        continue;
      }
      const namedA = isLiveSpeakerNamed(spA);
      const namedB = isLiveSpeakerNamed(spB);
      // 两位都已明确命名且名称不同，不将已命名发言人合并到其他人
      if (namedA && namedB && spA.name.trim() !== spB.name.trim()) {
        continue;
      }
      const countA = uttsBySpeaker.get(spA.id)?.length ?? 0;
      const countB = uttsBySpeaker.get(spB.id)?.length ?? 0;

      let similarity = 0;
      let reason = '';
      let sourceType: SuspectedDuplicateSpeakerPair['source'];

      // 1. 共有声纹簇
      const clA = clustersBySpeaker.get(spA.id)!;
      const clB = clustersBySpeaker.get(spB.id)!;
      const sharedCluster = Array.from(clA).find((c) => clB.has(c));
      if (sharedCluster) {
        similarity = 0.95;
        reason = `共有声纹簇 (${sharedCluster})`;
        sourceType = 'voiceprint';
      } else {
        // 2. 平均声纹向量余弦相似度
        const vA = avgVecBySpeaker.get(spA.id);
        const vB = avgVecBySpeaker.get(spB.id);
        if (vA && vB) {
          const sim = cosineSimilarity(vA, vB);
          if (sim >= 0.82) {
            similarity = Number(sim.toFixed(2));
            reason = `声纹特征高度相似 (${Math.round(sim * 100)}%)`;
            sourceType = 'voiceprint';
          }
        }
      }

      // 3. 内容分析重复线索 & 同推断姓名
      const pairKey = [spA.id, spB.id].sort().join('|');
      const contentHint = contentHintMap.get(pairKey);
      const infA = spA.inferredName?.trim();
      const infB = spB.inferredName?.trim();
      const sameInferred = Boolean(infA && infB && infA === infB);

      if (contentHint) {
        if (sourceType === 'voiceprint') {
          similarity = Math.max(similarity, Number(contentHint.confidence.toFixed(2)));
          reason = `${reason} · ${contentHint.reason}`;
          sourceType = 'hybrid';
        } else {
          similarity = Number(contentHint.confidence.toFixed(2));
          reason = contentHint.reason;
          sourceType = 'content';
        }
      } else if (sameInferred) {
        const infReason = `内容均识别为「${infA}」`;
        if (sourceType === 'voiceprint') {
          similarity = Math.max(similarity, 0.9);
          reason = `${reason} · ${infReason}`;
          sourceType = 'hybrid';
        } else {
          similarity = 0.88;
          reason = infReason;
          sourceType = 'content';
        }
      }

      // 4. 同名发言人
      if (!reason && spA.name.trim() && spA.name.trim() === spB.name.trim()) {
        similarity = 0.9;
        reason = '发言人名称相同';
        sourceType = 'name';
      }

      if (!reason) continue;

      // 已命名发言人绝不作为 source 合并到未命名发言人；其余情况优先保留发言更多或 role==='self' 的席位作为 target
      const keepA =
        namedA !== namedB
          ? namedA
          : spA.role === 'self' && spB.role !== 'self'
            ? true
            : spB.role === 'self' && spA.role !== 'self'
              ? false
              : countA >= countB;
      const target = keepA ? spA : spB;
      const source = keepA ? spB : spA;
      const targetCount = keepA ? countA : countB;
      const sourceCount = keepA ? countB : countA;

      pairs.push({
        sourceSpeakerId: source.id,
        targetSpeakerId: target.id,
        similarity,
        reason,
        source: sourceType,
        sourceUtteranceCount: sourceCount,
        targetUtteranceCount: targetCount,
      });
    }
  }

  return pairs.sort((a, b) => b.similarity - a.similarity);
}

/**
 * 将 sourceSpeakerId 合并到 targetSpeakerId：
 * 迁移所有发言段落、轮次小结、议题参与人，并移除源发言人席位。
 */
export function mergeLiveSpeakers(
  sourceSpeakerId: string,
  targetSpeakerId: string
): boolean {
  if (!sourceSpeakerId || !targetSpeakerId || sourceSpeakerId === targetSpeakerId) {
    return false;
  }
  const sourceSpeaker = snapshot.speakers.find((s) => s.id === sourceSpeakerId);
  const targetSpeaker = snapshot.speakers.find((s) => s.id === targetSpeakerId);
  if (!sourceSpeaker || !targetSpeaker) {
    return false;
  }

  const affectedUtteranceIds: string[] = [];
  const nextUtterances = snapshot.utterances.map((u) => {
    if (u.speakerId !== sourceSpeakerId) return u;
    affectedUtteranceIds.push(u.id);
    return { ...u, speakerId: targetSpeakerId, speakerSource: 'manual' as const };
  });

  const nextTurnSummaries = snapshot.turnSummaries.map((ts) =>
    ts.speakerId === sourceSpeakerId ? { ...ts, speakerId: targetSpeakerId } : ts
  );

  const nextTopicFlow = snapshot.topicFlow?.map((tf) => {
    if (!tf.speakers || tf.speakers.length === 0) return tf;
    const mapped = tf.speakers.map((name) =>
      name === sourceSpeaker.name ? targetSpeaker.name : name
    );
    return { ...tf, speakers: Array.from(new Set(mapped)) };
  });

  const nextPartial =
    snapshot.partial && snapshot.partial.speakerId === sourceSpeakerId
      ? { ...snapshot.partial, speakerId: targetSpeakerId }
      : snapshot.partial;
  const nextPartials = (snapshot.partials ?? []).map((p) =>
    p.speakerId === sourceSpeakerId ? { ...p, speakerId: targetSpeakerId } : p
  );

  const nextDupHints = (snapshot.contentDuplicateHints ?? []).filter(
    (h) => h.sourceSpeakerId !== sourceSpeakerId && h.targetSpeakerId !== sourceSpeakerId
  );

  const mapProfileSpk = <T extends { speakerId?: string }>(items: T[]): T[] =>
    items.map((it) => (it.speakerId === sourceSpeakerId ? { ...it, speakerId: targetSpeakerId } : it));

  const nextProfile = {
    ...snapshot.profile,
    background: mapProfileSpk(snapshot.profile.background),
    stories: mapProfileSpk(snapshot.profile.stories),
    viewpoints: mapProfileSpk(snapshot.profile.viewpoints),
    quotes: mapProfileSpk(snapshot.profile.quotes ?? []),
  };

  const nextTrackMappings = snapshot.trackMappings?.map((m) =>
    m.speakerId === sourceSpeakerId
      ? { ...m, speakerId: targetSpeakerId, speakerName: targetSpeaker.name }
      : m
  );

  const nextAiLogicMap = snapshot.aiLogicMap
    ? {
        ...snapshot.aiLogicMap,
        nodes: snapshot.aiLogicMap.nodes.map((n) =>
          n.speakerId === sourceSpeakerId ? { ...n, speakerId: targetSpeakerId } : n
        ),
      }
    : snapshot.aiLogicMap;

  const nextPinnedSpeakerId =
    snapshot.pinnedSpeakerId === sourceSpeakerId
      ? targetSpeakerId
      : snapshot.pinnedSpeakerId;

  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.filter((s) => s.id !== sourceSpeakerId),
    pinnedSpeakerId: nextPinnedSpeakerId,
    utterances: nextUtterances,
    turnSummaries: nextTurnSummaries,
    topicFlow: nextTopicFlow,
    keyPoints: renameSpeakerInKeyPoints(
      snapshot.keyPoints,
      sourceSpeaker.name,
      targetSpeaker.name
    ),
    profile: nextProfile,
    trackMappings: nextTrackMappings,
    aiLogicMap: nextAiLogicMap,
    partial: nextPartial,
    partials: nextPartials,
    contentDuplicateHints: nextDupHints,
  });

  if (snapshot.pinnedSpeakerId === sourceSpeakerId) {
    activeTransport?.send([{ type: 'set_pinned_speaker', speakerId: targetSpeakerId }]);
  }

  if (affectedUtteranceIds.length > 0) {
    activeTransport?.send(
      affectedUtteranceIds.map((utteranceId) => ({
        type: 'assign_speaker',
        utteranceId,
        speakerId: targetSpeakerId,
        applyToLabel: true,
      }))
    );
  }

  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
  return true;
}

export function addAndAssignLiveSpeaker(
  utteranceId: string,
  name: string,
  role: LiveSpeakerRole = 'counterpart',
  applyToLabel = true
): LiveSpeaker {
  const cleanName = name.trim() || `发言人 ${snapshot.speakers.length + 1}`;
  const speaker: LiveSpeaker = {
    id: `spk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    role,
  };
  emitSnap({
    ...snapshot,
    speakers: [...snapshot.speakers, speaker],
    utterances: snapshot.utterances.map((u) =>
      u.id === utteranceId
        ? { ...u, speakerId: speaker.id, speakerSource: 'manual', splitSuggestion: undefined }
        : u
    ),
  });
  activeTransport?.send([
    { type: 'add_speaker', speaker },
    { type: 'assign_speaker', utteranceId, speakerId: speaker.id, applyToLabel },
  ]);
  return speaker;
}

export function batchAddAndAssignLiveSpeaker(
  utteranceIds: string[],
  name: string,
  role: LiveSpeakerRole = 'counterpart',
  applyToLabel = true
): LiveSpeaker {
  const cleanName = name.trim() || `发言人 ${snapshot.speakers.length + 1}`;
  const speaker: LiveSpeaker = {
    id: `spk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    role,
  };
  const idSet = new Set(utteranceIds);
  emitSnap({
    ...snapshot,
    speakers: [...snapshot.speakers, speaker],
    utterances: snapshot.utterances.map((u) =>
      idSet.has(u.id)
        ? { ...u, speakerId: speaker.id, speakerSource: 'manual', splitSuggestion: undefined }
        : u
    ),
  });
  activeTransport?.send([
    { type: 'add_speaker', speaker },
    ...utteranceIds.map((utteranceId) => ({
      type: 'assign_speaker',
      utteranceId,
      speakerId: speaker.id,
      applyToLabel,
    })),
  ]);
  return speaker;
}

export function setLivePinnedSpeaker(speakerId: string | null): void {
  const clean = speakerId && snapshot.speakers.some((s) => s.id === speakerId) ? speakerId : null;
  emitSnap({
    ...snapshot,
    pinnedSpeakerId: clean,
  });
  activeTransport?.send([{ type: 'set_pinned_speaker', speakerId: clean }]);
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

export function applySplitSpeakerSuggestion(
  utteranceId: string
): { speakerId: string; speakerName: string } | null {
  const utt = snapshot.utterances.find((u) => u.id === utteranceId);
  const sug = utt?.splitSuggestion;
  if (!utt || !sug) return null;

  if (!sug.isNewSpeaker && sug.suggestedSpeakerId) {
    const existing = snapshot.speakers.find((s) => s.id === sug.suggestedSpeakerId);
    if (existing) {
      assignLiveSpeaker(utteranceId, existing.id, true);
      return { speakerId: existing.id, speakerName: existing.name };
    }
  }

  const created = addAndAssignLiveSpeaker(
    utteranceId,
    sug.suggestedSpeakerName,
    'counterpart',
    true
  );
  return { speakerId: created.id, speakerName: created.name };
}

export function dismissSplitSpeakerSuggestion(utteranceId: string): void {
  emitSnap({
    ...snapshot,
    utterances: snapshot.utterances.map((u) =>
      u.id === utteranceId
        ? { ...u, speakerSource: 'manual', splitSuggestion: undefined }
        : u
    ),
  });
  if (snapshot.phase === 'stopped') {
    void autoSaveMinutesIfTauri(snapshot);
  }
}

function findRecentUtteranceForPartial(startMs?: number): LiveUtterance | undefined {
  if (typeof startMs !== 'number' || snapshot.utterances.length === 0) return undefined;
  for (let i = snapshot.utterances.length - 1; i >= 0; i -= 1) {
    const u = snapshot.utterances[i];
    if (Math.abs(u.startMs - startMs) <= 5000) {
      return u;
    }
  }
  return undefined;
}

/**
 * 为正在实时听写中的片段（partial）指定发言人，并在其定稿后自动继承与同步。
 * 若点选瞬间该句恰好已定稿，则自动回落到对应的刚定稿语句。
 */
export function assignLivePartialSpeaker(
  speakerId: string,
  applyToLabel = true,
  fallbackStartMs?: number,
  partialKey?: string
): string | null {
  const activeList = getActiveLivePartials(snapshot);
  const targetPartial =
    (partialKey
      ? activeList.find((p) => getLivePartialKey(p, snapshot.captureMode) === partialKey)
      : undefined) ?? snapshot.partial;
  if (targetPartial) {
    const key = getLivePartialKey(targetPartial, snapshot.captureMode);
    partialSpeakerOverrides.set(key, {
      speakerId,
      applyToLabel,
      startMs: targetPartial.startMs,
    });
    const nextPartials = activeList.map((p) =>
      getLivePartialKey(p, snapshot.captureMode) === key ? { ...p, speakerId } : p
    );
    const nextPrimary =
      snapshot.partial && getLivePartialKey(snapshot.partial, snapshot.captureMode) === key
        ? { ...snapshot.partial, speakerId }
        : snapshot.partial;
    emitSnap({
      ...snapshot,
      partial: nextPrimary,
      partials: nextPartials,
    });
    return null;
  }
  const finalized = findRecentUtteranceForPartial(fallbackStartMs);
  if (finalized) {
    assignLiveSpeaker(finalized.id, speakerId, applyToLabel);
    return finalized.id;
  }
  return null;
}

/**
 * 新建发言人并立即切换给正在实时听写中的片段（partial）。
 * 若点选瞬间该句恰好已定稿，则自动回落到对应的刚定稿语句。
 */
export function addAndAssignLivePartialSpeaker(
  name: string,
  role: LiveSpeakerRole = 'counterpart',
  applyToLabel = true,
  fallbackStartMs?: number,
  partialKey?: string
): { speaker: LiveSpeaker; assignedUtteranceId: string | null } {
  const cleanName = name.trim() || `发言人 ${snapshot.speakers.length + 1}`;
  const speaker: LiveSpeaker = {
    id: `spk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    role,
  };

  const activeList = getActiveLivePartials(snapshot);
  const targetPartial =
    (partialKey
      ? activeList.find((p) => getLivePartialKey(p, snapshot.captureMode) === partialKey)
      : undefined) ?? snapshot.partial;

  if (targetPartial) {
    const key = getLivePartialKey(targetPartial, snapshot.captureMode);
    partialSpeakerOverrides.set(key, {
      speakerId: speaker.id,
      applyToLabel,
      startMs: targetPartial.startMs,
    });
    const nextPartials = activeList.map((p) =>
      getLivePartialKey(p, snapshot.captureMode) === key
        ? { ...p, speakerId: speaker.id }
        : p
    );
    const nextPrimary =
      snapshot.partial && getLivePartialKey(snapshot.partial, snapshot.captureMode) === key
        ? { ...snapshot.partial, speakerId: speaker.id }
        : snapshot.partial;
    emitSnap({
      ...snapshot,
      speakers: [...snapshot.speakers, speaker],
      partial: nextPrimary,
      partials: nextPartials,
    });
    activeTransport?.send([{ type: 'add_speaker', speaker }]);
    return { speaker, assignedUtteranceId: null };
  }

  const finalized = findRecentUtteranceForPartial(fallbackStartMs);
  if (finalized) {
    emitSnap({
      ...snapshot,
      speakers: [...snapshot.speakers, speaker],
      utterances: snapshot.utterances.map((u) =>
        u.id === finalized.id
          ? { ...u, speakerId: speaker.id, speakerSource: 'manual' }
          : u
      ),
    });
    activeTransport?.send([
      { type: 'add_speaker', speaker },
      {
        type: 'assign_speaker',
        utteranceId: finalized.id,
        speakerId: speaker.id,
        applyToLabel,
      },
    ]);
    return { speaker, assignedUtteranceId: finalized.id };
  }

  emitSnap({
    ...snapshot,
    speakers: [...snapshot.speakers, speaker],
  });
  activeTransport?.send([{ type: 'add_speaker', speaker }]);
  return { speaker, assignedUtteranceId: null };
}

export function requestLiveInsight(): boolean {
  if (!activeTransport) {
    return false;
  }
  activeTransport.send([{ type: 'request_insight' }]);
  return true;
}

export function setLiveQuestionStatus(
  questionId: string,
  action: 'adopted' | 'dismissed'
): void {
  emitSnap({
    ...snapshot,
    questions: snapshot.questions.map((q) =>
      q.id === questionId ? { ...q, status: action } : q
    ),
  });
  activeTransport?.send([{ type: 'question_feedback', questionId, action }]);
}

export function overrideLiveOutline(
  id: string,
  status: 'not_started' | 'partial' | 'covered'
): void {
  emitSnap({
    ...snapshot,
    outline: snapshot.outline.map((item) =>
      item.id === id ? { ...item, status } : item
    ),
  });
  activeTransport?.send([{ type: 'outline_override', id, status }]);
}

export function dismissLiveEngineNotice(): void {
  emitSnap({ ...snapshot, engineNotice: null });
}

export function revertLiveUtteranceCorrection(utteranceId: string): void {
  emitSnap({
    ...snapshot,
    utterances: snapshot.utterances.map((u) =>
      u.id === utteranceId && u.rawText
        ? {
            ...u,
            text: u.rawText,
            correctionStatus: 'unchanged',
            streamingCorrectedText: undefined,
          }
        : u
    ),
  });
}

export function setLiveSpeakerAnalysisMode(mode: LiveSpeakerAnalysisMode): void {
  emitSnap({ ...snapshot, speakerAnalysisMode: mode });
  activeTransport?.send([{ type: 'set_speaker_analysis_mode', mode }]);
}

/**
 * 录制中热切换后端 AI 服务（大语言模型实时分析、内容辨人与流式纠错）。
 * 传入 provider 时同时持久化到本地 AI 平台路由；不传则按当前全局缓存配置重新下发。
 */
export function updateLiveLlmService(provider?: LlmFeatureProvider): {
  ok: boolean;
  isLocalOnly: boolean;
  provider: LlmFeatureProvider;
  model: string;
} {
  const baseCfg = getCachedAiPlatformConfig() ?? createDefaultAiPlatformConfig();
  const nextCfg = provider
    ? {
        ...baseCfg,
        routing: {
          ...baseCfg.routing,
          analysisProvider: provider,
          liveCorrectionProvider: provider,
          shownotesProvider: provider,
        },
      }
    : baseCfg;

  if (provider) {
    void saveAiPlatformConfigLocal(nextCfg);
  }

  const llmConfig = buildLlmConfigForFeature(nextCfg, 'transcript_analysis');
  const correctionLlmConfig = buildLlmConfigForFeature(nextCfg, 'live_correction');
  const isLocalOnly = Boolean(llmConfig.forceLocalOnly);

  if (
    activeTransport &&
    (snapshot.phase === 'starting' ||
      snapshot.phase === 'recording' ||
      snapshot.phase === 'paused')
  ) {
    activeTransport.send([
      {
        type: 'update_llm_config',
        llmConfig,
        correctionLlmConfig,
        authToken: loadAccountSession()?.token?.trim() || llmConfig.authToken || correctionLlmConfig.authToken || '',
        allowByok: Boolean(llmConfig.allowByok || correctionLlmConfig.allowByok),
        enableStreamCorrection: snapshot.prep?.enableStreamCorrection ?? true,
      },
    ]);
    emitSnap({
      ...snapshot,
      llmStatus: isLocalOnly ? 'disabled' : 'idle',
      llmMessage: isLocalOnly ? '已切换为纯本地模式，仅执行实时转写' : null,
    });
  }

  return {
    ok: true,
    isLocalOnly,
    provider: nextCfg.routing.analysisProvider,
    model: llmConfig.model,
  };
}

/**
 * 录制中热切换实时语音识别引擎（默认本地快显，可切换是否加云端精修及云端精修通道）。
 */
export function switchLiveAsrEngine(
  asrEngine: LiveAsrEngineMode,
  cloudRefineProvider?: 'auto' | 'xfyun' | 'volcengine_doubao'
): {
  ok: boolean;
  asrEngine: LiveAsrEngineMode;
  cloudRefineProvider?: 'auto' | 'xfyun' | 'volcengine_doubao';
} {
  const cfg = getCachedAiPlatformConfig() ?? createDefaultAiPlatformConfig();
  const asrConfig = buildAsrConfigFromPlatform(cfg);
  const resolvedRefineProvider =
    cloudRefineProvider ?? snapshot.prep?.cloudRefineProvider ?? 'auto';

  const nextPrep = snapshot.prep
    ? {
        ...snapshot.prep,
        asrEngine,
        cloudRefineProvider: resolvedRefineProvider,
      }
    : snapshot.prep;

  if (
    activeTransport &&
    (snapshot.phase === 'starting' ||
      snapshot.phase === 'recording' ||
      snapshot.phase === 'paused')
  ) {
    activeTransport.send([
      {
        type: 'switch_asr_engine',
        asrEngine,
        hybridRefineProvider: resolvedRefineProvider,
        asrConfig,
      },
    ]);
    emitSnap({
      ...snapshot,
      prep: nextPrep,
      asrStatus: 'connecting',
    });
  } else if (nextPrep) {
    emitSnap({
      ...snapshot,
      prep: nextPrep,
    });
  }

  return { ok: true, asrEngine, cloudRefineProvider: resolvedRefineProvider };
}

export function applyInferredSpeakerName(speakerId: string): void {
  const sp = snapshot.speakers.find((s) => s.id === speakerId);
  const cleanInf = sp?.inferredName?.trim();
  if (!sp || !cleanInf) return;
  renameLiveSpeaker(speakerId, cleanInf);
  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.map((s) =>
      s.id === speakerId ? { ...s, inferredName: undefined } : s
    ),
  });
}

export function dismissInferredSpeakerName(speakerId: string): void {
  emitSnap({
    ...snapshot,
    speakers: snapshot.speakers.map((s) =>
      s.id === speakerId ? { ...s, inferredName: undefined } : s
    ),
  });
}

export async function requestLiveSpeakerContentAnalysis(
  projectState: PodcastProjectState
): Promise<{
  ok: boolean;
  mode: 'live' | 'review';
  engine?: string;
  reassignedCount?: number;
  profileCount?: number;
  duplicateCount?: number;
  summary?: string;
  error?: string;
}> {
  const analysisMode = snapshot.speakerAnalysisMode ?? 'hybrid';
  if (snapshot.utterances.length === 0) {
    return { ok: false, mode: activeTransport ? 'live' : 'review', error: '暂无发言内容可分析' };
  }

  emitSnap({ ...snapshot, speakerAnalysisStatus: 'analyzing' });

  if (activeTransport) {
    activeTransport.send([{ type: 'analyze_speakers', mode: analysisMode }]);
    return { ok: true, mode: 'live' };
  }

  try {
    const res = await analyzeLiveSpeakersByContent({
      scenario: snapshot.scenario,
      prep: snapshot.prep,
      speakers: snapshot.speakers,
      utterances: snapshot.utterances,
      mode: analysisMode,
      allowNewSpeakers: snapshot.scenario === 'chat' && snapshot.captureMode !== 'multitrack',
      projectState,
    });
    if (!res || res.ok === false) {
      const errMsg = res?.error || '内容辨人分析失败';
      emitSnap({ ...snapshot, speakerAnalysisStatus: 'error' });
      return { ok: false, mode: 'review', error: errMsg };
    }

    const nextSnap = applyLiveEvent(snapshot, {
      type: 'speaker_analysis',
      mode: 'manual',
      engine: res.engine,
      reassignments: res.reassignments ?? [],
      speakerProfiles: res.speakerProfiles ?? [],
      duplicateHints: res.duplicateHints ?? [],
      newSpeakers: res.newSpeakers ?? [],
      summary: res.summary,
    });
    emitSnap(nextSnap);
    if (nextSnap.phase === 'stopped') {
      void autoSaveMinutesIfTauri(nextSnap);
    }
    return {
      ok: true,
      mode: 'review',
      engine: res.engine,
      reassignedCount: res.reassignments?.length ?? 0,
      profileCount: res.speakerProfiles?.length ?? 0,
      duplicateCount: res.duplicateHints?.length ?? 0,
      summary: res.summary,
    };
  } catch (err) {
    emitSnap({ ...snapshot, speakerAnalysisStatus: 'error' });
    return {
      ok: false,
      mode: 'review',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function requestLiveAiLogicMap(
  projectState: PodcastProjectState
): Promise<{ ok: boolean; error?: string }> {
  if (snapshot.utterances.length === 0) {
    return { ok: false, error: '暂无发言内容可生成逻辑连接导图' };
  }
  const targetSessionId = snapshot.sessionId;
  emitSnap({ ...snapshot, logicMapStatus: 'generating', logicMapError: null });

  try {
    const res = await generateLiveLogicMapWithAi({
      scenario: snapshot.scenario,
      title: snapshot.title || snapshot.prep?.topic || '实时对话主题',
      prep: snapshot.prep,
      speakers: snapshot.speakers,
      utterances: snapshot.utterances,
      profile: snapshot.profile,
      outline: snapshot.outline,
      keyPoints: snapshot.keyPoints,
      prevLogicMap: snapshot.aiLogicMap ?? null,
      projectState,
    });
    if (snapshot.sessionId !== targetSessionId) {
      return { ok: false, error: '会话已切换' };
    }
    if (!res || !res.ok || !res.logicMap || res.logicMap.nodes.length === 0) {
      const errMsg = res?.error || 'AI 生成逻辑连接导图失败';
      emitSnap({ ...snapshot, logicMapStatus: 'error', logicMapError: errMsg });
      return { ok: false, error: errMsg };
    }
    const nextSnap: LiveSessionSnapshot = {
      ...snapshot,
      aiLogicMap: res.logicMap,
      logicMapStatus: 'idle',
      logicMapError: null,
    };
    emitSnap(nextSnap);
    if (nextSnap.phase === 'stopped') {
      void autoSaveMinutesIfTauri(nextSnap);
    }
    return { ok: true };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (snapshot.sessionId === targetSessionId) {
      emitSnap({ ...snapshot, logicMapStatus: 'error', logicMapError: errMsg });
    }
    return { ok: false, error: errMsg };
  }
}

export async function sendDiaryChatMessage(
  userText: string,
  projectState: PodcastProjectState
): Promise<{ ok: boolean; error?: string }> {
  const clean = userText.trim();
  if (!clean) {
    return { ok: false, error: '请输入对话内容' };
  }
  const targetSessionId = snapshot.sessionId;
  const userMsg: LiveDiaryChatMessage = {
    id: `diary_u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    role: 'user',
    text: clean,
    createdAt: Date.now(),
  };
  const nextHistory = [...(snapshot.diaryMessages ?? []), userMsg];
  emitSnap({
    ...snapshot,
    diaryMessages: nextHistory,
  });

  try {
    const res = await chatDiaryWithAi({
      title: snapshot.title || snapshot.prep?.topic || '声音日记',
      prep: snapshot.prep,
      utterances: snapshot.utterances,
      outline: snapshot.outline,
      chatHistory: nextHistory.map((m) => ({ role: m.role, text: m.text })),
      userMessage: clean,
      elapsedMs: snapshot.elapsedMs,
      projectState,
    });
    if (snapshot.sessionId !== targetSessionId) {
      return { ok: false, error: '会话已切换' };
    }
    if (!res.ok || !res.reply) {
      return { ok: false, error: res.error || 'AI 搭档回复失败' };
    }
    const aiMsg: LiveDiaryChatMessage = {
      id: `diary_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      text: res.reply,
      createdAt: Date.now(),
      storyAdvice: Array.isArray(res.storyAdvice) ? res.storyAdvice : undefined,
    };
    const updatedSnap: LiveSessionSnapshot = {
      ...snapshot,
      diaryMessages: [...(snapshot.diaryMessages ?? nextHistory), aiMsg],
    };
    emitSnap(updatedSnap);
    if (updatedSnap.phase === 'stopped') {
      void autoSaveMinutesIfTauri(updatedSnap);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 讨论模式：请 AI 角色围绕当前主题与讨论内容发言（支持离线启发与云端大模型）。
 */
export async function sendDiscussionAiMessage(
  promptText: string,
  projectState: PodcastProjectState
): Promise<{ ok: boolean; error?: string }> {
  const roleName = snapshot.prep?.aiParticipantRoleName?.trim() || '头脑风暴伙伴';
  const clean =
    promptText.trim() || `请以「${roleName}」的身份结合刚才的讨论给出补充观点或新点子`;
  const targetSessionId = snapshot.sessionId;
  const userMsg: LiveDiaryChatMessage = {
    id: `disc_u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    role: 'user',
    text: clean,
    createdAt: Date.now(),
    roleName: '主持人/参与者',
  };
  const nextHistory = [...(snapshot.discussionAiMessages ?? []), userMsg];
  emitSnap({
    ...snapshot,
    discussionAiMessages: nextHistory,
  });

  try {
    const res = await chatDiaryWithAi({
      title: snapshot.title || snapshot.prep?.topic || '主题讨论',
      prep: snapshot.prep,
      utterances: snapshot.utterances,
      outline: snapshot.outline,
      chatHistory: nextHistory.map((m) => ({ role: m.role, text: m.text })),
      userMessage: clean,
      elapsedMs: snapshot.elapsedMs,
      projectState,
    });
    if (snapshot.sessionId !== targetSessionId) {
      return { ok: false, error: '会话已切换' };
    }
    if (!res.ok || !res.reply) {
      return { ok: false, error: res.error || 'AI 角色发言失败' };
    }
    const aiMsg: LiveDiaryChatMessage = {
      id: `disc_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      text: res.reply,
      createdAt: Date.now(),
      roleName,
      storyAdvice: Array.isArray(res.storyAdvice) ? res.storyAdvice : undefined,
    };
    const updatedSnap: LiveSessionSnapshot = {
      ...snapshot,
      discussionAiMessages: [...(snapshot.discussionAiMessages ?? nextHistory), aiMsg],
    };
    emitSnap(updatedSnap);
    if (updatedSnap.phase === 'stopped') {
      void autoSaveMinutesIfTauri(updatedSnap);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function resetLiveSession(): Promise<void> {
  await cleanupHardwareAndTransport();
  emitSnap(createInitialLiveSnapshot());
}

function syncEditStateToSidecar(): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  activeTransport?.send([
    {
      type: 'sync_edit_state',
      editSuggestions: snapshot.editSuggestions ?? [],
      goldenQuotes: snapshot.goldenQuotes ?? [],
    },
  ]);
}

function persistEditStateChange(nextSnap: LiveSessionSnapshot): void {
  emitSnap(nextSnap);
  syncEditStateToSidecar();
  if (nextSnap.phase === 'stopped') {
    void autoSaveMinutesIfTauri(nextSnap);
  }
}

export function setLiveEditSuggestionStatus(
  suggestionId: string,
  status: LiveEditSuggestionStatus
): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const nextSuggestions = (snapshot.editSuggestions ?? []).map((s) =>
    s.id === suggestionId ? { ...s, status } : s
  );
  persistEditStateChange({ ...snapshot, editSuggestions: nextSuggestions });
}

export function batchSetLiveFillerSuggestionsStatus(
  status: LiveEditSuggestionStatus,
  wordFilter?: string
): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const cleanWord = wordFilter?.trim();
  const nextSuggestions = (snapshot.editSuggestions ?? []).map((s) => {
    if (s.kind !== 'filler' && s.kind !== 'stutter') return s;
    if (cleanWord && s.fillerWord !== cleanWord) return s;
    return { ...s, status };
  });
  persistEditStateChange({ ...snapshot, editSuggestions: nextSuggestions });
}

export function adjustLiveRetakeScope(suggestionId: string, delta: 1 | -1): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const nextSuggestions = expandRetakeSuggestionScope(snapshot, suggestionId, delta);
  persistEditStateChange({ ...snapshot, editSuggestions: nextSuggestions });
}

export function addManualCutSuggestion(utteranceId: string): LiveEditSuggestion | null {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return null;
  const utt = snapshot.utterances.find((u) => u.id === utteranceId);
  if (!utt) return null;
  const spkName = snapshot.speakers.find((s) => s.id === utt.speakerId)?.name ?? '发言人';
  const sug: LiveEditSuggestion = {
    id: `mcut_${utteranceId}_${Date.now()}`,
    kind: 'manual_cut',
    status: 'accepted',
    speakerId: utt.speakerId,
    speakerName: spkName,
    trackChannelIndex: utt.trackChannelIndex,
    utteranceId: utt.id,
    affectedUtteranceIds: [utt.id],
    spans: [
      {
        utteranceId: utt.id,
        charStart: 0,
        charEnd: utt.text.length,
        text: utt.text,
        startMs: utt.startMs,
        endMs: utt.endMs,
        role: 'manual',
      },
    ],
    startMs: utt.startMs,
    endMs: utt.endMs,
    savedMs: Math.max(150, utt.endMs - utt.startMs),
    title: '手动标记待剪片段',
    reason: '录制过程手动标记剪除',
    cutPreview: utt.text.length > 50 ? `${utt.text.slice(0, 48)}…` : utt.text,
    createdAt: Date.now(),
  };
  persistEditStateChange({
    ...snapshot,
    editSuggestions: [...(snapshot.editSuggestions ?? []), sug],
  });
  return sug;
}

export function updateLiveEditConfig(patch: Partial<LiveEditConfig>): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const current = snapshot.editConfig ?? { ...DEFAULT_LIVE_EDIT_CONFIG };
  const nextConfig: LiveEditConfig = {
    ...current,
    ...patch,
  };
  const nextSnap = {
    ...snapshot,
    editConfig: nextConfig,
  };
  const nextSuggestions = rescanAllLiveEditSuggestions(nextSnap);
  persistEditStateChange({ ...nextSnap, editSuggestions: nextSuggestions });
}

export function rescanLiveEditSuggestions(): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const nextSuggestions = rescanAllLiveEditSuggestions(snapshot);
  persistEditStateChange({ ...snapshot, editSuggestions: nextSuggestions });
}

export function markLiveGoldenQuote(opts?: {
  utteranceId?: string;
  note?: string;
  tag?: LiveGoldenQuote['tag'];
}): { action: 'added' | 'removed' | 'pending' | 'ignored'; quote?: LiveGoldenQuote } {
  if (!isLiveEditAssistSupported(snapshot.scenario)) {
    return { action: 'ignored' };
  }
  const quotes = snapshot.goldenQuotes ?? [];
  const targetUtt = opts?.utteranceId
    ? snapshot.utterances.find((u) => u.id === opts.utteranceId)
    : undefined;

  if (targetUtt) {
    const existing = quotes.find(
      (q) => !q.pendingBind && q.utteranceIds.includes(targetUtt.id)
    );
    if (existing) {
      persistEditStateChange({
        ...snapshot,
        goldenQuotes: quotes.filter((q) => q.id !== existing.id),
      });
      return { action: 'removed', quote: existing };
    }
    const spkName =
      snapshot.speakers.find((s) => s.id === targetUtt.speakerId)?.name ?? '发言人';
    const quote: LiveGoldenQuote = {
      id: `gq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      utteranceIds: [targetUtt.id],
      speakerId: targetUtt.speakerId,
      speakerName: spkName,
      trackChannelIndex: targetUtt.trackChannelIndex,
      text: targetUtt.text,
      startMs: targetUtt.startMs,
      endMs: targetUtt.endMs,
      note: opts?.note,
      tag: opts?.tag ?? 'golden',
      pendingBind: false,
      markedAtMs: targetUtt.startMs,
      createdAt: Date.now(),
    };
    persistEditStateChange({
      ...snapshot,
      goldenQuotes: [...quotes, quote],
    });
    return { action: 'added', quote };
  }

  // 无指定 utteranceId 时（例如点击顶部「⭐ 标金句」或按快捷键）：
  // 1. 如果当前有 partial 正在听写且已有文本，先建立 pendingBind 锚点，定稿时自动回绑
  if (snapshot.partial && snapshot.partial.text.trim().length > 0) {
    const spkId = snapshot.partial.speakerId || snapshot.speakers[0]?.id || 'spk_self';
    const spkName = snapshot.speakers.find((s) => s.id === spkId)?.name ?? '发言人';
    const quote: LiveGoldenQuote = {
      id: `gq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      utteranceIds: [],
      speakerId: spkId,
      speakerName: spkName,
      trackChannelIndex: snapshot.partial.trackChannelIndex,
      text: snapshot.partial.text.trim(),
      startMs: snapshot.partial.startMs,
      endMs: Math.max(snapshot.partial.startMs + 500, snapshot.partial.endMs),
      note: opts?.note,
      tag: opts?.tag ?? 'golden',
      pendingBind: true,
      markedAtMs: snapshot.partial.startMs || snapshot.elapsedMs,
      createdAt: Date.now(),
    };
    persistEditStateChange({
      ...snapshot,
      goldenQuotes: [...quotes, quote],
    });
    return { action: 'pending', quote };
  }

  // 2. 否则绑定最近一条未标过的非重说定稿句
  const activeRetakeIds = new Set<string>();
  for (const s of snapshot.editSuggestions ?? []) {
    if (s.kind === 'retake' && s.status !== 'dismissed') {
      for (const id of s.affectedUtteranceIds) activeRetakeIds.add(id);
    }
  }
  const lastGood = [...snapshot.utterances]
    .reverse()
    .find((u) => !activeRetakeIds.has(u.id)) ?? snapshot.utterances[snapshot.utterances.length - 1];

  if (lastGood) {
    const already = quotes.find((q) => !q.pendingBind && q.utteranceIds.includes(lastGood.id));
    if (already) {
      return { action: 'added', quote: already };
    }
    const spkName =
      snapshot.speakers.find((s) => s.id === lastGood.speakerId)?.name ?? '发言人';
    const quote: LiveGoldenQuote = {
      id: `gq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      utteranceIds: [lastGood.id],
      speakerId: lastGood.speakerId,
      speakerName: spkName,
      trackChannelIndex: lastGood.trackChannelIndex,
      text: lastGood.text,
      startMs: lastGood.startMs,
      endMs: lastGood.endMs,
      note: opts?.note,
      tag: opts?.tag ?? 'golden',
      pendingBind: false,
      markedAtMs: lastGood.startMs,
      createdAt: Date.now(),
    };
    persistEditStateChange({
      ...snapshot,
      goldenQuotes: [...quotes, quote],
    });
    return { action: 'added', quote };
  }

  // 3. 连一句都还没有时，先创建时间戳打点锚点
  const spk0 = snapshot.speakers[0];
  const quote: LiveGoldenQuote = {
    id: `gq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    utteranceIds: [],
    speakerId: spk0?.id ?? 'spk_self',
    speakerName: spk0?.name ?? '发言人',
    text: '（正在等待下一句定稿绑定…）',
    startMs: snapshot.elapsedMs,
    endMs: snapshot.elapsedMs + 1000,
    note: opts?.note,
    tag: opts?.tag ?? 'golden',
    pendingBind: true,
    markedAtMs: snapshot.elapsedMs,
    createdAt: Date.now(),
  };
  persistEditStateChange({
    ...snapshot,
    goldenQuotes: [...quotes, quote],
  });
  return { action: 'pending', quote };
}

export function updateLiveGoldenQuote(
  quoteId: string,
  patch: Partial<Pick<LiveGoldenQuote, 'note' | 'tag' | 'text'>>
): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const nextQuotes = (snapshot.goldenQuotes ?? []).map((q) =>
    q.id === quoteId ? { ...q, ...patch } : q
  );
  persistEditStateChange({ ...snapshot, goldenQuotes: nextQuotes });
}

export function expandLiveGoldenQuote(
  quoteId: string,
  direction: 'prev' | 'next'
): boolean {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return false;
  const quotes = snapshot.goldenQuotes ?? [];
  const target = quotes.find((q) => q.id === quoteId);
  if (!target || target.utteranceIds.length === 0) return false;

  const utts = snapshot.utterances;
  const anchorId =
    direction === 'prev'
      ? target.utteranceIds[0]
      : target.utteranceIds[target.utteranceIds.length - 1];
  const idx = utts.findIndex((u) => u.id === anchorId);
  if (idx === -1) return false;

  const nextIdx = direction === 'prev' ? idx - 1 : idx + 1;
  if (nextIdx < 0 || nextIdx >= utts.length) return false;
  const adj = utts[nextIdx];
  if (target.utteranceIds.includes(adj.id)) return false;

  const nextIds =
    direction === 'prev' ? [adj.id, ...target.utteranceIds] : [...target.utteranceIds, adj.id];
  const uttMap = new Map(utts.map((u) => [u.id, u]));
  const joinedUtts = nextIds.map((id) => uttMap.get(id)).filter((u): u is LiveUtterance => Boolean(u));
  if (joinedUtts.length === 0) return false;

  const nextText = joinedUtts.map((u) => u.text).join('');
  const nextStartMs = Math.min(...joinedUtts.map((u) => u.startMs));
  const nextEndMs = Math.max(...joinedUtts.map((u) => u.endMs));

  const nextQuotes = quotes.map((q) =>
    q.id === quoteId
      ? {
          ...q,
          utteranceIds: nextIds,
          text: nextText,
          startMs: nextStartMs,
          endMs: nextEndMs,
        }
      : q
  );
  persistEditStateChange({ ...snapshot, goldenQuotes: nextQuotes });
  return true;
}

export function removeLiveGoldenQuote(quoteId: string): void {
  if (!isLiveEditAssistSupported(snapshot.scenario)) return;
  const nextQuotes = (snapshot.goldenQuotes ?? []).filter((q) => q.id !== quoteId);
  persistEditStateChange({ ...snapshot, goldenQuotes: nextQuotes });
}

export async function enrollLiveSpeakerVoiceprint(speakerId: string): Promise<{
  ok: boolean;
  queued?: boolean;
  profile?: XfyunVoiceprintProfile;
  error?: string;
}> {
  const speaker = snapshot.speakers.find((s) => s.id === speakerId);
  if (!speaker) {
    return { ok: false, error: '未找到目标发言人' };
  }
  const speakerName = speaker.name.trim();
  if (!speakerName) {
    return { ok: false, error: '请先为发言人命名后再保存声纹' };
  }
  const confirmedUtts = snapshot.utterances.filter(
    (u) =>
      u.speakerId === speakerId &&
      (u.speakerSource === 'manual' || u.speakerSource === 'track')
  );
  const targetUtts =
    confirmedUtts.length > 0
      ? confirmedUtts
      : snapshot.utterances.filter((u) => u.speakerId === speakerId);
  if (targetUtts.length === 0) {
    return { ok: false, error: `「${speakerName}」暂无足够发言片段，无法提取声纹` };
  }

  const segmentsMs: Array<[number, number]> = targetUtts
    .map((u) => [Math.max(0, Math.round(u.startMs)), Math.max(0, Math.round(u.endMs))] as [number, number])
    .filter(([s, e]) => e > s);

  const cached = loadCachedXfyunVoiceprints();
  const existing = cached.find((p) => p.speakerName.trim() === speakerName);
  const role = speaker.role === 'self' ? 'host' : 'guest';

  if (
    activeTransport &&
    (snapshot.phase === 'recording' || snapshot.phase === 'paused')
  ) {
    activeTransport.send([
      {
        type: 'enroll_speaker_voiceprint',
        speakerId: speaker.id,
        speakerName,
        role,
        segmentsMs,
        profileId: existing?.id || '',
        featureId: existing?.featureId || '',
      },
    ]);
    return { ok: true, queued: true };
  }

  if (!snapshot.wavPath) {
    return { ok: false, error: '当前会话尚未生成音频文件，无法提取声纹' };
  }

  const res = await enrollXfyunVoiceprintWithSidecar({
    filePath: snapshot.wavPath,
    speakerName,
    role,
    segmentsMs,
    sourceLabel: snapshot.title || '实时录制',
    profileId: existing?.id,
    featureId: existing?.featureId,
    projectName: snapshot.title || '实时录制',
  });
  return {
    ok: Boolean(res.ok),
    profile: res.profile,
    error: res.error,
  };
}
