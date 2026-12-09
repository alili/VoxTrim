import {
  BgmClipItem,
  BgmTrackAsset,
  PodCraftProjectFileEnvelope,
  PodcastProjectState,
  ProjectPlanningSnapshot,
  ProjectPublishConfig,
  SpeakerRole,
  SpeakerTrack,
  TranscriptBlock,
  WorkspaceLayoutMode,
} from '../types/podcast';
import type {
  EpisodePlan,
  PersonProfile,
  PlanningStudioState,
  ShowProfile,
} from '../types/planningAndPublish';
import { refineProjectBlocksWithWaveform } from '../engine/waveformAligner';
import { repairMisalignedHighlights } from '../engine/timelineEngine';
import { demoteSentenceFinalModalAFillers } from '../engine/fillerRules';

let nativeAudioServerPort = 0;

export function setNativeAudioServerPort(port: number): void {
  if (Number.isFinite(port) && port > 0) {
    nativeAudioServerPort = Math.floor(port);
  }
}

export function getNativeAudioServerPort(): number {
  return nativeAudioServerPort;
}

export function extractFilePathFromPodAudioUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  if (rawUrl.startsWith('podaudio://')) {
    const stripped = rawUrl.replace(/^podaudio:\/\/localhost\/?/, '');
    try {
      const decoded = decodeURIComponent(stripped);
      if (!decoded) return undefined;
      return decoded.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(decoded) ? decoded : `/${decoded}`;
    } catch {
      return undefined;
    }
  }
  if (rawUrl.includes('/api/audio-stream?') || rawUrl.includes('/audio?')) {
    try {
      const u = new URL(rawUrl, 'http://localhost');
      const p = u.searchParams.get('path');
      if (p) return p;
    } catch {
      // Ignore malformed URL
    }
  }
  return undefined;
}

/**
 * Builds a standard HTTP/1.1 byte-range audio streaming URL compatible with macOS WKWebView
 * AVFoundation `<audio>`, packaged Tauri apps (`127.0.0.1:<port>/audio`), and Vite dev server.
 * Avoids custom `podaudio://` URI schemes because WebKit's out-of-process media decoder rejects
 * custom `WKURLSchemeHandler` protocols on `<audio>` elements.
 */
export function buildPodAudioUrl(
  filePath?: string,
  isTauri = true,
  forceTranscodeWav = false
): string | undefined {
  if (!filePath) return undefined;
  const qs = `path=${encodeURIComponent(filePath)}${forceTranscodeWav ? '&transcode=wav' : ''}`;

  if (nativeAudioServerPort > 0) {
    return `http://127.0.0.1:${nativeAudioServerPort}/audio?${qs}`;
  }

  if (
    typeof window !== 'undefined' &&
    (window.location?.protocol === 'http:' || window.location?.protocol === 'https:') &&
    (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1')
  ) {
    return `/api/audio-stream?${qs}`;
  }

  if (isTauri) {
    return `http://127.0.0.1:19847/audio?${qs}`;
  }

  return `/api/audio-stream?${qs}`;
}

export function buildAudioMixEndpoints(): { configUrl: string; streamBaseUrl: string } {
  if (nativeAudioServerPort > 0) {
    return {
      configUrl: `http://127.0.0.1:${nativeAudioServerPort}/audio-mix-config`,
      streamBaseUrl: `http://127.0.0.1:${nativeAudioServerPort}/audio-mix`,
    };
  }

  if (
    typeof window !== 'undefined' &&
    (window.location?.protocol === 'http:' || window.location?.protocol === 'https:') &&
    (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1')
  ) {
    return {
      configUrl: '/api/audio-mix-config',
      streamBaseUrl: '/api/audio-mix',
    };
  }

  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    return {
      configUrl: 'http://127.0.0.1:19847/audio-mix-config',
      streamBaseUrl: 'http://127.0.0.1:19847/audio-mix',
    };
  }

  return {
    configUrl: '/api/audio-mix-config',
    streamBaseUrl: '/api/audio-mix',
  };
}

export function normalizePlayableAudioUrl(
  rawUrl?: string,
  filePath?: string,
  forceTranscodeWav = false
): string | undefined {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

  if (forceTranscodeWav) {
    const resolved = filePath || extractFilePathFromPodAudioUrl(rawUrl);
    if (resolved) {
      return buildPodAudioUrl(resolved, isTauri, true);
    }
  }

  if (rawUrl && (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:'))) {
    return rawUrl;
  }

  const resolvedPath = filePath || extractFilePathFromPodAudioUrl(rawUrl);
  if (resolvedPath) {
    return buildPodAudioUrl(resolvedPath, isTauri, false);
  }

  return rawUrl;
}

export const SPEAKER_ROLE_LABELS: Record<SpeakerRole, string> = {
  host: '主持人 Host',
  co_host: '常驻主播 Co-Host',
  guest: '飞行嘉宾 Guest',
  ref: '合并参考轨 (基准时钟)',
  bgm: 'BGM 垫乐轨',
};

/**
 * Updates a speaker track's display name (guest/host name) and/or role, propagating the new
 * speaker name across highlights, overlap notes, and auto-generated chapter titles.
 */
export function applySpeakerTrackProfileUpdate(
  prev: PodcastProjectState,
  trackId: string,
  nextName?: string,
  nextRole?: SpeakerRole
): PodcastProjectState {
  const target = prev.tracks.find((t) => t.id === trackId);
  if (!target) return prev;

  const oldName = target.name;
  const trimmedName = nextName !== undefined ? nextName.trim() : target.name;
  const finalName = trimmedName.length > 0 ? trimmedName : target.name;
  const finalRole = nextRole ?? target.role;
  const nameChanged = finalName !== oldName;
  const roleChanged = finalRole !== target.role;

  if (!nameChanged && !roleChanged) {
    return prev;
  }

  const nextTracks: SpeakerTrack[] = prev.tracks.map((tr) => {
    if (tr.id !== trackId) return tr;
    const becameRef = finalRole === 'ref';
    const leftRef = tr.role === 'ref' && finalRole !== 'ref';
    return {
      ...tr,
      name: finalName,
      role: finalRole,
      roleLabel: SPEAKER_ROLE_LABELS[finalRole],
      isRef: becameRef,
      muted: becameRef ? true : leftRef ? false : tr.muted,
    };
  });

  const nextHighlights = nameChanged
    ? prev.highlights.map((hl) =>
        hl.speakerId === trackId ? { ...hl, speakerName: finalName } : hl
      )
    : prev.highlights;

  const nextBlocks = nameChanged
    ? prev.blocks.map((b) => {
        const updatedChapter =
          b.speakerId === trackId && oldName && b.chapterTitle.includes(oldName)
            ? b.chapterTitle.split(oldName).join(finalName)
            : b.chapterTitle;
        const updatedOverlap =
          b.overlapNote &&
          (b.overlapNote.speakerId === trackId || b.overlapNote.speakerName === oldName)
            ? { ...b.overlapNote, speakerName: finalName }
            : b.overlapNote;
        if (updatedChapter === b.chapterTitle && updatedOverlap === b.overlapNote) {
          return b;
        }
        return {
          ...b,
          chapterTitle: updatedChapter,
          overlapNote: updatedOverlap,
        };
      })
    : prev.blocks;

  const nextShownotes = prev.shownotes
    ? {
        ...prev.shownotes,
        guests: prev.shownotes.guests.map((g) =>
          g.trackId === trackId
            ? {
                ...g,
                name: finalName,
                roleLabel:
                  finalRole === 'host'
                    ? '主持人'
                    : finalRole === 'co_host'
                    ? '常驻主播'
                    : '飞行嘉宾',
              }
            : g
        ),
      }
    : undefined;

  return {
    ...prev,
    tracks: nextTracks,
    highlights: nextHighlights,
    blocks: nextBlocks,
    shownotes: nextShownotes,
  };
}

/**
 * Removes a speaker/reference track from the project and cleans up all associated blocks,
 * overlap notes, highlights, mute ranges, proofread annotations, speaker filters, shownotes
 * guests, and ASR designated mix track index. Does not revoke blob URLs so Undo remains valid.
 */
export function removeSpeakerTrackFromProject(
  prev: PodcastProjectState,
  trackId: string
): PodcastProjectState {
  const targetIdx = prev.tracks.findIndex((t) => t.id === trackId);
  if (targetIdx === -1) return prev;

  const nextTracks = prev.tracks.filter((t) => t.id !== trackId);

  const removedTokenIds = new Set<string>();
  const nextBlocks: TranscriptBlock[] = [];
  for (const blk of prev.blocks) {
    if (blk.speakerId === trackId) {
      for (const tok of blk.tokens) {
        removedTokenIds.add(tok.id);
      }
      continue;
    }
    if (blk.overlapNote?.speakerId === trackId) {
      nextBlocks.push({ ...blk, overlapNote: undefined });
    } else {
      nextBlocks.push(blk);
    }
  }

  const removedHighlightIds = new Set<string>();
  const nextHighlights = prev.highlights
    .filter((hl) => {
      if (hl.speakerId === trackId) {
        removedHighlightIds.add(hl.id);
        return false;
      }
      return true;
    })
    .map((hl) => {
      const hasMutedTrack = hl.mutedTrackIds?.includes(trackId);
      const hasPartialMute = hl.partiallyMutedRanges?.some((r) => r.trackId === trackId);
      if (!hasMutedTrack && !hasPartialMute) return hl;
      return {
        ...hl,
        ...(hasMutedTrack
          ? { mutedTrackIds: hl.mutedTrackIds?.filter((id) => id !== trackId) }
          : {}),
        ...(hasPartialMute
          ? {
              partiallyMutedRanges: hl.partiallyMutedRanges?.filter(
                (r) => r.trackId !== trackId
              ),
            }
          : {}),
      };
    });

  const nextTrackMuteRanges = prev.trackMuteRanges
    ? prev.trackMuteRanges.filter((mr) => mr.trackId !== trackId)
    : undefined;

  const nextDocumentAnnotations = prev.documentAnnotations
    ? prev.documentAnnotations
        .map((ann) => {
          if (ann.speakerId === trackId) return null;
          let nextAnn = ann;
          if (ann.tokenIds.length > 0 && removedTokenIds.size > 0) {
            const filteredTokenIds = ann.tokenIds.filter((id) => !removedTokenIds.has(id));
            if (filteredTokenIds.length === 0) return null;
            if (filteredTokenIds.length !== ann.tokenIds.length) {
              nextAnn = { ...nextAnn, tokenIds: filteredTokenIds };
            }
          }
          if (ann.linkedHighlightId && removedHighlightIds.has(ann.linkedHighlightId)) {
            nextAnn = { ...nextAnn, linkedHighlightId: undefined };
          }
          return nextAnn;
        })
        .filter((ann): ann is NonNullable<typeof ann> => ann !== null)
    : undefined;

  const nextSpeakerFilter = prev.speakerFilter === trackId ? 'all' : prev.speakerFilter;

  const nextShownotes = prev.shownotes
    ? {
        ...prev.shownotes,
        guests: prev.shownotes.guests.filter((g) => g.trackId !== trackId),
      }
    : undefined;

  const prevMixIdx = prev.asrConfig?.designatedMixTrackIndex;
  let nextMixIdx = prevMixIdx;
  if (typeof prevMixIdx === 'number') {
    if (prevMixIdx === targetIdx) {
      nextMixIdx = null;
    } else if (prevMixIdx > targetIdx) {
      nextMixIdx = prevMixIdx - 1;
    }
  }
  const nextAsrConfig =
    nextMixIdx !== prevMixIdx && prev.asrConfig
      ? { ...prev.asrConfig, designatedMixTrackIndex: nextMixIdx }
      : prev.asrConfig;

  return {
    ...prev,
    tracks: nextTracks,
    blocks: nextBlocks,
    highlights: nextHighlights,
    ...(prev.trackMuteRanges !== undefined ? { trackMuteRanges: nextTrackMuteRanges } : {}),
    ...(prev.documentAnnotations !== undefined
      ? { documentAnnotations: nextDocumentAnnotations }
      : {}),
    speakerFilter: nextSpeakerFilter,
    ...(prev.shownotes !== undefined ? { shownotes: nextShownotes } : {}),
    asrConfig: nextAsrConfig,
    ...(nextTracks.length === 0 ? { savedPlayheadSec: 0 } : {}),
  };
}

export const DEFAULT_UNTITLED_PROJECT_PREFIX = '未命名播客工程';

/**
 * 生成带 MMDDHHmm 八位时间戳的默认工程名，例如：未命名播客工程_11281930
 */
export function formatDefaultUntitledProjectTitle(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const mmddhhmm = `${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${DEFAULT_UNTITLED_PROJECT_PREFIX}_${mmddhhmm}`;
}

/**
 * 判断工程名是否为未命名默认工程名（含历史无后缀与带 8 位时间戳格式）
 */
export function isDefaultUntitledProjectTitle(title?: string | null): boolean {
  const t = (title ?? '').trim();
  return t === DEFAULT_UNTITLED_PROJECT_PREFIX || /^未命名播客工程_\d{8}$/.test(t);
}

/**
 * Clean empty workspace state — zero hardcoded demo audio, zero fake speakers, zero preset text.
 */
export function createEmptyProjectState(): PodcastProjectState {
  return {
    projectTitle: formatDefaultUntitledProjectTitle(),
    projectFilePath: undefined,
    lastSavedAt: undefined,
    savedPlayheadSec: 0,
    previewListenTotalSec: 0,
    previewMaxReachedSec: 0,
    previewLastPositionSec: 0,
    playbackRate: 1.0,
    autoCruiseEnabled: false,
    autoCruiseDelaySec: 5,
    autoCruiseTargetRate: 1.5,
    autoScrollMode: 'half_page',
    autoScrollTriggerPct: 82,
    autoScrollLandingPct: 30,
    autoScrollSmoothMs: 280,
    autoScrollEditHoldEnabled: true,
    autoScrollLookbackSec: 2.5,
    hideDeletedTokens: true,
    recordingMode: 'same_room_sync',
    autoSoloMode: 'natural_ducking',
    duckAttenuationDb: -16,
    loudnessAligned: true,
    proxyEditingEnabled: true,
    deClickEnabled: true,
    deClickStrength: 'medium',
    stripSilenceEnabled: false,
    stripSilenceThresholdSec: 1.2,
    stripSilenceTargetSec: 0.45,
    stripSilenceJitterSec: 0.15,
    groupingMode: 'text_editor',
    speakerFilter: 'all',
    interactionMode: 'audio_cut',
    workspaceLayout: 'multitrack',
    waveformSelectionMode: 'free',
    cutPrerollEnabled: true,
    cutPrerollSec: 1.0,
    pauseCutJumpEnabled: true,
    freeCutBlankPrerollEnabled: false,
    coldOpenEnabled: false,
    minClipSec: 8,
    maxClipSec: 20,
    targetTotalHighlightSec: 90,
    highlightGapSec: 0.8,
    autoHighlightGap: true,
    bgmStyle: 'lofi',
    bgmDuckDb: -21,
    introVoiceover: null,
    introBgm: null,
    outroBgm: null,
    tracks: [],
    blocks: [],
    highlights: [],
    documentAnnotations: [],
    trackMuteRanges: [],
    bleepRanges: [],
    glossary: [],
    emotionCurve: [],
    llmConfig: {
      provider: 'deepseek',
      apiKey: '',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    },
    asrConfig: {
      provider: 'local_sensevoice',
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      model: '',
      fallbackToLocal: true,
      volcSsdVersion: '200',
      enableSingleFileSpeakerSep: true,
    },
  };
}

const VALID_WORKSPACE_LAYOUTS = new Set<WorkspaceLayoutMode>([
  'plan',
  'record',
  'transcript',
  'intro',
  'multitrack',
  'outro',
  'publish',
]);

function normalizeWorkspaceLayout(layout: unknown): WorkspaceLayoutMode {
  if (typeof layout === 'string' && VALID_WORKSPACE_LAYOUTS.has(layout as WorkspaceLayoutMode)) {
    return layout as WorkspaceLayoutMode;
  }
  return 'multitrack';
}

export function sanitizePublishConfigForProjectFile(
  config?: ProjectPublishConfig
): ProjectPublishConfig | undefined {
  if (!config) return undefined;
  return {
    ...config,
    wavPubConfig: config.wavPubConfig
      ? {
          ...config.wavPubConfig,
          apiKey: '',
          cookie: '',
          customHeaderValue: '',
        }
      : undefined,
  };
}

/**
 * Extracts a portable planning snapshot from PlanningStudioState for embedding in .podcraft files.
 */
export function buildPlanningSnapshotFromStudio(
  studio: PlanningStudioState,
  preferredPlanId?: string
): ProjectPlanningSnapshot | undefined {
  const plans = Array.isArray(studio.plans) ? studio.plans : [];
  const shows = Array.isArray(studio.shows) ? studio.shows : [];
  const people = Array.isArray(studio.people) ? studio.people : [];

  const activePlan =
    (preferredPlanId ? plans.find((p) => p.id === preferredPlanId) : undefined) ??
    (studio.activePlanId ? plans.find((p) => p.id === studio.activePlanId) : undefined) ??
    plans[0];

  const activeShow =
    (activePlan?.showId ? shows.find((s) => s.id === activePlan.showId) : undefined) ??
    (studio.activeShowId ? shows.find((s) => s.id === studio.activeShowId) : undefined) ??
    shows[0];

  if (!activePlan && !activeShow && !studio.show && people.length === 0) {
    return undefined;
  }

  const referencedPersonIds = new Set<string>([
    ...(activePlan?.hostIds ?? []),
    ...(activePlan?.guestIds ?? []),
    ...(activeShow?.hostIds ?? []),
  ]);
  const relevantPeople =
    referencedPersonIds.size > 0
      ? people.filter((p) => referencedPersonIds.has(p.id))
      : people;

  return {
    showId: activeShow?.id ?? studio.activeShowId ?? null,
    showTitle: activeShow?.title ?? studio.show?.title,
    showSubtitle: activeShow?.subtitle,
    showRssUrl: activeShow?.rssUrl ?? (studio.rssUrl || studio.show?.rssUrl),
    showDescription: activeShow?.description ?? studio.show?.description,
    showCoverUrl: activeShow?.coverUrl ?? studio.show?.imageUrl,
    showTitleTemplate: activeShow?.episodeTitleTemplate,
    showTitleTemplates: activeShow?.episodeTitleTemplates
      ? activeShow.episodeTitleTemplates.map((t) => ({ ...t }))
      : undefined,
    planId: activePlan?.id,
    planTitle: activePlan?.title,
    titleTemplateId: activePlan?.titleTemplateId ?? null,
    seasonNumber: activePlan?.seasonNumber ?? null,
    episodeNumber: activePlan?.episodeNumber ?? null,
    planStatus: activePlan?.status,
    plannedRecordDate: activePlan?.plannedRecordDate,
    plannedPublishDate: activePlan?.plannedPublishDate,
    lifecycleDates: activePlan?.lifecycleDates ? { ...activePlan.lifecycleDates } : undefined,
    lifecycleNotes: activePlan?.lifecycleNotes ? { ...activePlan.lifecycleNotes } : undefined,
    linkedRecordingDir: activePlan?.linkedRecordingDir,
    linkedRecordingFiles: activePlan?.linkedRecordingFiles
      ? [...activePlan.linkedRecordingFiles]
      : undefined,
    linkedProjectPath: activePlan?.linkedProjectPath,
    linkedProjectTitle: activePlan?.linkedProjectTitle,
    shareRecord: activePlan?.shareRecord ? { ...activePlan.shareRecord } : undefined,
    hostIds: activePlan?.hostIds ? [...activePlan.hostIds] : [],
    guestIds: activePlan?.guestIds ? [...activePlan.guestIds] : [],
    people: relevantPeople.map((p) => ({ ...p })),
    initialIdea: activePlan?.initialIdea,
    guestBackground: activePlan?.guestBackground,
    guestNotes: activePlan?.guestNotes,
    selectedTopicTitle: activePlan?.selectedTopicTitle,
    topicSuggestions: activePlan?.topicSuggestions ? [...activePlan.topicSuggestions] : [],
    questions: activePlan?.questions ? [...activePlan.questions] : [],
    tips: activePlan?.tips ? { ...activePlan.tips } : undefined,
    interviewMap: activePlan?.interviewMap,
    materials: activePlan?.materials ? [...activePlan.materials] : [],
    targetAudience: activePlan?.targetAudience,
    estimatedDurationMin: activePlan?.estimatedDurationMin,
    updatedAt: activePlan?.updatedAt ?? activeShow?.updatedAt ?? new Date().toISOString(),
  };
}

/**
 * Merges a loaded .podcraft planningSnapshot back into PlanningStudioState so the Planning view
 * immediately restores the associated show, people, and episode plan.
 */
export function mergePlanningSnapshotIntoStudio(
  studio: PlanningStudioState,
  snapshot?: ProjectPlanningSnapshot,
  fallbackPlanId?: string
): PlanningStudioState {
  if (!snapshot) return studio;

  const now = new Date().toISOString();
  const nextPeople: PersonProfile[] = Array.isArray(studio.people) ? [...studio.people] : [];
  for (const snapPerson of snapshot.people ?? []) {
    if (!snapPerson?.id) continue;
    const idx = nextPeople.findIndex((p) => p.id === snapPerson.id);
    if (idx >= 0) {
      nextPeople[idx] = { ...nextPeople[idx], ...snapPerson };
    } else {
      nextPeople.push({ ...snapPerson });
    }
  }

  const nextShows: ShowProfile[] = Array.isArray(studio.shows) ? [...studio.shows] : [];
  let targetShowId = snapshot.showId ?? studio.activeShowId ?? null;

  if (snapshot.showTitle || snapshot.showId) {
    const resolvedShowId = snapshot.showId || `show_restored_${Date.now()}`;
    const existingShowIdx = nextShows.findIndex((s) => s.id === resolvedShowId);
    if (existingShowIdx >= 0) {
      const existing = nextShows[existingShowIdx];
      nextShows[existingShowIdx] = {
        ...existing,
        title: snapshot.showTitle || existing.title,
        subtitle: snapshot.showSubtitle ?? existing.subtitle,
        description: snapshot.showDescription ?? existing.description,
        coverUrl: snapshot.showCoverUrl ?? existing.coverUrl,
        rssUrl: snapshot.showRssUrl ?? existing.rssUrl,
        episodeTitleTemplate: snapshot.showTitleTemplate ?? existing.episodeTitleTemplate,
        episodeTitleTemplates:
          snapshot.showTitleTemplates && snapshot.showTitleTemplates.length > 0
            ? snapshot.showTitleTemplates.map((t) => ({ ...t }))
            : existing.episodeTitleTemplates,
        updatedAt: snapshot.updatedAt || existing.updatedAt,
      };
    } else {
      nextShows.unshift({
        id: resolvedShowId,
        title: snapshot.showTitle || '恢复的播客节目',
        subtitle: snapshot.showSubtitle,
        description: snapshot.showDescription || '',
        coverUrl: snapshot.showCoverUrl,
        rssUrl: snapshot.showRssUrl,
        source: snapshot.showRssUrl ? 'rss' : 'scratch',
        hostIds: snapshot.hostIds ?? [],
        pastEpisodes: [],
        episodeTitleTemplate: snapshot.showTitleTemplate,
        episodeTitleTemplates: snapshot.showTitleTemplates
          ? snapshot.showTitleTemplates.map((t) => ({ ...t }))
          : undefined,
        createdAt: snapshot.updatedAt || now,
        updatedAt: snapshot.updatedAt || now,
      });
    }
    targetShowId = resolvedShowId;
  }

  const nextPlans: EpisodePlan[] = Array.isArray(studio.plans) ? [...studio.plans] : [];
  let targetPlanId = snapshot.planId || fallbackPlanId || studio.activePlanId;

  const hasPlanContent = Boolean(
    snapshot.planId ||
      snapshot.planTitle ||
      snapshot.initialIdea ||
      snapshot.guestNotes ||
      snapshot.plannedRecordDate ||
      (snapshot.questions && snapshot.questions.length > 0) ||
      (snapshot.topicSuggestions && snapshot.topicSuggestions.length > 0) ||
      (snapshot.materials && snapshot.materials.length > 0) ||
      snapshot.interviewMap
  );

  if (hasPlanContent) {
    const resolvedPlanId = snapshot.planId || fallbackPlanId || `plan_restored_${Date.now()}`;
    const existingPlanIdx = nextPlans.findIndex((p) => p.id === resolvedPlanId);
    const basePlan: EpisodePlan & { interviewMap?: unknown } =
      existingPlanIdx >= 0
        ? { ...nextPlans[existingPlanIdx] }
        : {
            id: resolvedPlanId,
            showId: targetShowId ?? undefined,
            title: snapshot.planTitle || '恢复的本期策划',
            status: snapshot.planStatus || 'draft',
            hostIds: [],
            guestIds: [],
            initialIdea: '',
            targetAudience: '',
            estimatedDurationMin: 45,
            plannedRecordDate: '',
            selectedTopicTitle: '',
            topicSuggestions: [],
            questions: [],
            tips: {
              guestHighlights: [],
              pastEpisodeOverlapNotes: '',
              pacingTips: [],
              sensitiveAvoidances: [],
              breakthroughTechniques: [],
              hostDivisionTips: [],
            },
            materials: [],
            guestNotes: '',
            createdAt: snapshot.updatedAt || now,
            updatedAt: snapshot.updatedAt || now,
          };

    const mergedPlan: EpisodePlan = {
      ...basePlan,
      showId: targetShowId ?? basePlan.showId,
      title: snapshot.planTitle ?? basePlan.title,
      titleTemplateId:
        snapshot.titleTemplateId !== undefined ? snapshot.titleTemplateId : basePlan.titleTemplateId,
      seasonNumber:
        snapshot.seasonNumber !== undefined ? snapshot.seasonNumber : basePlan.seasonNumber,
      episodeNumber:
        snapshot.episodeNumber !== undefined ? snapshot.episodeNumber : basePlan.episodeNumber,
      status: snapshot.planStatus ?? basePlan.status,
      hostIds: snapshot.hostIds ?? basePlan.hostIds,
      guestIds: snapshot.guestIds ?? basePlan.guestIds,
      initialIdea: snapshot.initialIdea ?? basePlan.initialIdea,
      guestBackground: snapshot.guestBackground ?? basePlan.guestBackground,
      targetAudience: snapshot.targetAudience ?? basePlan.targetAudience,
      estimatedDurationMin: snapshot.estimatedDurationMin ?? basePlan.estimatedDurationMin,
      plannedRecordDate: snapshot.plannedRecordDate ?? basePlan.plannedRecordDate,
      plannedPublishDate: snapshot.plannedPublishDate ?? basePlan.plannedPublishDate,
      lifecycleDates: snapshot.lifecycleDates ?? basePlan.lifecycleDates,
      lifecycleNotes: snapshot.lifecycleNotes ?? basePlan.lifecycleNotes,
      linkedRecordingDir: snapshot.linkedRecordingDir ?? basePlan.linkedRecordingDir,
      linkedRecordingFiles: snapshot.linkedRecordingFiles ?? basePlan.linkedRecordingFiles,
      linkedProjectPath: snapshot.linkedProjectPath ?? basePlan.linkedProjectPath,
      linkedProjectTitle: snapshot.linkedProjectTitle ?? basePlan.linkedProjectTitle,
      shareRecord: snapshot.shareRecord ?? basePlan.shareRecord,
      selectedTopicTitle: snapshot.selectedTopicTitle ?? basePlan.selectedTopicTitle,
      topicSuggestions: snapshot.topicSuggestions ?? basePlan.topicSuggestions,
      questions: snapshot.questions ?? basePlan.questions,
      interviewMap: snapshot.interviewMap ?? basePlan.interviewMap,
      tips: snapshot.tips ?? basePlan.tips,
      materials: snapshot.materials ?? basePlan.materials,
      guestNotes: snapshot.guestNotes ?? basePlan.guestNotes,
      updatedAt: snapshot.updatedAt || basePlan.updatedAt,
    };

    if (existingPlanIdx >= 0) {
      nextPlans[existingPlanIdx] = mergedPlan;
    } else {
      nextPlans.unshift(mergedPlan);
    }
    targetPlanId = resolvedPlanId;
  }

  return {
    ...studio,
    shows: nextShows,
    activeShowId: targetShowId,
    people: nextPeople,
    plans: nextPlans,
    activePlanId: targetPlanId ?? null,
    rssUrl: snapshot.showRssUrl ?? studio.rssUrl,
    show:
      snapshot.showTitle && targetShowId
        ? {
            rssUrl: snapshot.showRssUrl || '',
            title: snapshot.showTitle,
            description: snapshot.showDescription || '',
            author: '',
            imageUrl: snapshot.showCoverUrl,
            fetchedAt: snapshot.updatedAt || now,
          }
        : studio.show,
  };
}

/**
 * Serializes a PodcastProjectState into a portable .podcraft JSON document.
 * Strips transient blob: URLs and in-memory API keys for safety while preserving
 * full lifecycle data: planning, recording metadata, tracks/transcript/editing, and publishing.
 */
export function serializeProjectToPodcraftJson(
  state: PodcastProjectState,
  filePath?: string
): string {
  const savedAt = new Date().toISOString();
  const sanitizedTracks: SpeakerTrack[] = state.tracks.map((tr) => ({
    ...tr,
    // Keep podaudio:// re-derivable from filePath; do not persist ephemeral browser blob: URLs
    audioUrl: tr.audioUrl?.startsWith('blob:') ? undefined : tr.audioUrl,
  }));

  const sanitizeBgm = (bgm?: BgmTrackAsset | null): BgmTrackAsset | null => {
    if (!bgm) return null;
    return {
      ...bgm,
      audioUrl: bgm.audioUrl?.startsWith('blob:') ? undefined : bgm.audioUrl,
    };
  };

  const sanitizedBgmClips: BgmClipItem[] | undefined = Array.isArray(state.bgmClips)
    ? state.bgmClips.map((clip) => ({
        ...clip,
        audioUrl: clip.audioUrl?.startsWith('blob:') ? undefined : clip.audioUrl,
      }))
    : undefined;

  const envelope: PodCraftProjectFileEnvelope = {
    format: 'podcraft-project',
    version: '2.3',
    savedAt,
    project: {
      ...state,
      projectFilePath: filePath ?? state.projectFilePath,
      lastSavedAt: savedAt,
      mountedSubtitleInfo: undefined,
      savedPlayheadSec:
        typeof state.savedPlayheadSec === 'number' &&
        Number.isFinite(state.savedPlayheadSec) &&
        state.savedPlayheadSec >= 0
          ? Number(state.savedPlayheadSec.toFixed(3))
          : 0,
      tracks: sanitizedTracks,
      introVoiceover: sanitizeBgm(state.introVoiceover),
      introBgm: sanitizeBgm(state.introBgm),
      outroBgm: sanitizeBgm(state.outroBgm),
      bgmClips: sanitizedBgmClips,
      publishConfig: sanitizePublishConfigForProjectFile(state.publishConfig),
      llmConfig: {
        ...state.llmConfig,
        apiKey: '', // Never write secret API keys in plain text to project files
        authToken: undefined, // Never persist account auth tokens inside project files
      },
      asrConfig: {
        ...(state.asrConfig ?? {
          provider: 'local_sensevoice',
          apiKey: '',
          baseUrl: 'https://api.deepseek.com',
          model: '',
          fallbackToLocal: true,
          volcSsdVersion: '200',
          enableSingleFileSpeakerSep: true,
        }),
        apiKey: '', // Never write secret API keys in plain text to project files
        authToken: undefined, // Never persist account auth tokens inside project files
        volcSecretAccessKey: '',
        volcApiKey: '',
        volcAccessToken: '',
      },
    },
  };

  return JSON.stringify(envelope, null, 2);
}

/**
 * Parses and validates a .podcraft (or raw PodcastProjectState JSON) file,
 * rehydrating Tauri podaudio:// streaming URLs for local audio stems.
 */
export function parsePodcraftProjectJson(
  rawJson: string,
  loadedFilePath?: string,
  isTauri = false
): PodcastProjectState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(`工程文件 JSON 格式损坏，无法解析: ${String(err)}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('无效的播客工程文件内容');
  }

  const obj = parsed as Partial<PodCraftProjectFileEnvelope> & Partial<PodcastProjectState>;
  const rawProject: Partial<PodcastProjectState> =
    obj.format === 'podcraft-project' && obj.project ? obj.project : (obj as Partial<PodcastProjectState>);

  if (!Array.isArray(rawProject.tracks) || !Array.isArray(rawProject.blocks)) {
    throw new Error('该文件缺少多轨音轨 (tracks) 或文稿切片 (blocks) 字段，不是有效的 .podcraft 工程文件');
  }

  const base = createEmptyProjectState();
  const rehydratedTracks: SpeakerTrack[] = rawProject.tracks.map((tr) => {
    const recoveredPath =
      tr.filePath || extractFilePathFromPodAudioUrl(tr.audioUrl) || tr.sourceFilePath;
    return {
      ...tr,
      filePath: recoveredPath ?? tr.filePath,
      audioUrl: recoveredPath
        ? buildPodAudioUrl(recoveredPath, isTauri)
        : tr.audioUrl && !tr.audioUrl.startsWith('blob:')
        ? tr.audioUrl
        : undefined,
    };
  });

  const rehydrateBgm = (bgm?: BgmTrackAsset | null): BgmTrackAsset | null => {
    if (!bgm) return null;
    const recoveredPath = bgm.filePath || extractFilePathFromPodAudioUrl(bgm.audioUrl);
    return {
      ...bgm,
      filePath: recoveredPath ?? bgm.filePath,
      audioUrl: recoveredPath
        ? buildPodAudioUrl(recoveredPath, isTauri)
        : bgm.audioUrl && !bgm.audioUrl.startsWith('blob:')
        ? bgm.audioUrl
        : undefined,
    };
  };

  const rehydratedBgmClips: BgmClipItem[] | undefined = Array.isArray(rawProject.bgmClips)
    ? rawProject.bgmClips.map((clip) => {
        const rehydrated = rehydrateBgm(clip);
        return {
          ...clip,
          ...(rehydrated ?? {}),
          id: clip.id,
        };
      })
    : undefined;

  const effectiveRecordingMode = rawProject.recordingMode ?? base.recordingMode;
  const refinedBlocks = demoteSentenceFinalModalAFillers(
    refineProjectBlocksWithWaveform(
      rawProject.blocks,
      rehydratedTracks,
      effectiveRecordingMode
    )
  );

  return {
    ...base,
    ...rawProject,
    savedPlayheadSec:
      typeof rawProject.savedPlayheadSec === 'number' &&
      Number.isFinite(rawProject.savedPlayheadSec) &&
      rawProject.savedPlayheadSec >= 0
        ? Number(rawProject.savedPlayheadSec.toFixed(3))
        : 0,
    workspaceLayout: normalizeWorkspaceLayout(rawProject.workspaceLayout),
    waveformSelectionMode:
      rawProject.waveformSelectionMode === 'free' ? 'free' : 'snap',
    stripSilenceThresholdSec:
      typeof rawProject.stripSilenceThresholdSec === 'number' &&
      Number.isFinite(rawProject.stripSilenceThresholdSec)
        ? rawProject.stripSilenceThresholdSec
        : base.stripSilenceThresholdSec,
    stripSilenceTargetSec:
      typeof rawProject.stripSilenceTargetSec === 'number' &&
      Number.isFinite(rawProject.stripSilenceTargetSec)
        ? rawProject.stripSilenceTargetSec
        : base.stripSilenceTargetSec,
    stripSilenceJitterSec:
      typeof rawProject.stripSilenceJitterSec === 'number' &&
      Number.isFinite(rawProject.stripSilenceJitterSec)
        ? Math.max(0, Math.min(1.5, rawProject.stripSilenceJitterSec))
        : base.stripSilenceJitterSec ?? 0.15,
    cutPrerollEnabled:
      typeof rawProject.cutPrerollEnabled === 'boolean'
        ? rawProject.cutPrerollEnabled
        : base.cutPrerollEnabled ?? true,
    cutPrerollSec:
      typeof rawProject.cutPrerollSec === 'number' &&
      Number.isFinite(rawProject.cutPrerollSec) &&
      rawProject.cutPrerollSec >= 0
        ? rawProject.cutPrerollSec
        : base.cutPrerollSec ?? 3.0,
    pauseCutJumpEnabled:
      typeof rawProject.pauseCutJumpEnabled === 'boolean'
        ? rawProject.pauseCutJumpEnabled
        : base.pauseCutJumpEnabled ?? true,
    freeCutBlankPrerollEnabled:
      typeof rawProject.freeCutBlankPrerollEnabled === 'boolean'
        ? rawProject.freeCutBlankPrerollEnabled
        : base.freeCutBlankPrerollEnabled ?? false,
    previewListenTotalSec:
      typeof rawProject.previewListenTotalSec === 'number' &&
      Number.isFinite(rawProject.previewListenTotalSec)
        ? Math.max(0, rawProject.previewListenTotalSec)
        : base.previewListenTotalSec ?? 0,
    previewMaxReachedSec:
      typeof rawProject.previewMaxReachedSec === 'number' &&
      Number.isFinite(rawProject.previewMaxReachedSec)
        ? Math.max(0, rawProject.previewMaxReachedSec)
        : base.previewMaxReachedSec ?? 0,
    previewLastPositionSec:
      typeof rawProject.previewLastPositionSec === 'number' &&
      Number.isFinite(rawProject.previewLastPositionSec)
        ? Math.max(0, rawProject.previewLastPositionSec)
        : base.previewLastPositionSec ?? 0,
    editingPreciseSec:
      typeof rawProject.editingPreciseSec === 'number' && Number.isFinite(rawProject.editingPreciseSec)
        ? Math.max(0, rawProject.editingPreciseSec)
        : base.editingPreciseSec ?? 0,
    listeningHeatmapBuckets: Array.isArray(rawProject.listeningHeatmapBuckets)
      ? rawProject.listeningHeatmapBuckets.map((n) =>
          typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
        )
      : base.listeningHeatmapBuckets,
    listeningHeatmapSeconds: Array.isArray(rawProject.listeningHeatmapSeconds)
      ? rawProject.listeningHeatmapSeconds.map((n) =>
          typeof n === 'number' && Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : 0
        )
      : base.listeningHeatmapSeconds,
    autoCruiseEnabled:
      typeof rawProject.autoCruiseEnabled === 'boolean'
        ? rawProject.autoCruiseEnabled
        : base.autoCruiseEnabled ?? false,
    autoCruiseDelaySec:
      typeof rawProject.autoCruiseDelaySec === 'number' &&
      Number.isFinite(rawProject.autoCruiseDelaySec)
        ? Math.max(0, Math.min(30, rawProject.autoCruiseDelaySec))
        : base.autoCruiseDelaySec ?? 5,
    autoCruiseTargetRate:
      typeof rawProject.autoCruiseTargetRate === 'number' &&
      Number.isFinite(rawProject.autoCruiseTargetRate)
        ? Math.max(1.1, Math.min(3.5, rawProject.autoCruiseTargetRate))
        : base.autoCruiseTargetRate ?? 1.5,
    autoScrollMode:
      rawProject.autoScrollMode === 'full_page' ||
      rawProject.autoScrollMode === 'continuous' ||
      rawProject.autoScrollMode === 'off'
        ? rawProject.autoScrollMode
        : 'half_page',
    autoScrollTriggerPct:
      typeof rawProject.autoScrollTriggerPct === 'number' &&
      Number.isFinite(rawProject.autoScrollTriggerPct)
        ? Math.max(55, Math.min(95, Math.round(rawProject.autoScrollTriggerPct)))
        : base.autoScrollTriggerPct ?? 82,
    autoScrollLandingPct:
      typeof rawProject.autoScrollLandingPct === 'number' &&
      Number.isFinite(rawProject.autoScrollLandingPct)
        ? Math.max(5, Math.min(45, Math.round(rawProject.autoScrollLandingPct)))
        : base.autoScrollLandingPct ?? 30,
    autoScrollSmoothMs:
      typeof rawProject.autoScrollSmoothMs === 'number' &&
      Number.isFinite(rawProject.autoScrollSmoothMs)
        ? Math.max(0, Math.min(600, Math.round(rawProject.autoScrollSmoothMs)))
        : base.autoScrollSmoothMs ?? 280,
    autoScrollEditHoldEnabled:
      typeof rawProject.autoScrollEditHoldEnabled === 'boolean'
        ? rawProject.autoScrollEditHoldEnabled
        : base.autoScrollEditHoldEnabled ?? true,
    autoScrollLookbackSec:
      typeof rawProject.autoScrollLookbackSec === 'number' &&
      Number.isFinite(rawProject.autoScrollLookbackSec)
        ? Math.max(0, Math.min(6, Number(rawProject.autoScrollLookbackSec.toFixed(1))))
        : base.autoScrollLookbackSec ?? 2.5,
    projectFilePath: loadedFilePath ?? rawProject.projectFilePath,
    linkedPlanId: rawProject.linkedPlanId ?? rawProject.planningSnapshot?.planId,
    planningSnapshot: rawProject.planningSnapshot,
    liveRecordingMeta: rawProject.liveRecordingMeta,
    publishConfig: rawProject.publishConfig,
    subtitleFilePath: rawProject.subtitleFilePath,
    subtitleRelativePath: rawProject.subtitleRelativePath,
    subtitleContentHash: rawProject.subtitleContentHash,
    subtitleSyncedAt: rawProject.subtitleSyncedAt,
    mountedSubtitleInfo: undefined,
    mergedAudioPath: rawProject.mergedAudioPath,
    mergedAudioRelativePath: rawProject.mergedAudioRelativePath,
    tracks: rehydratedTracks,
    introVoiceover: rehydrateBgm(rawProject.introVoiceover),
    introBgm: rehydrateBgm(rawProject.introBgm),
    outroBgm: rehydrateBgm(rawProject.outroBgm),
    bgmClips: rehydratedBgmClips,
    blocks: refinedBlocks,
    highlights: Array.isArray(rawProject.highlights)
      ? repairMisalignedHighlights(rawProject.highlights, refinedBlocks)
      : [],
    documentAnnotations: Array.isArray(rawProject.documentAnnotations)
      ? rawProject.documentAnnotations
      : [],
    trackMuteRanges: Array.isArray(rawProject.trackMuteRanges) ? rawProject.trackMuteRanges : [],
    bleepRanges: Array.isArray(rawProject.bleepRanges) ? rawProject.bleepRanges : [],
    glossary: Array.isArray(rawProject.glossary) ? rawProject.glossary : [],
    emotionCurve: Array.isArray(rawProject.emotionCurve) ? rawProject.emotionCurve : [],
    llmConfig: {
      ...base.llmConfig,
      ...(rawProject.llmConfig ?? {}),
      authToken: undefined,
    },
    asrConfig: {
      ...base.asrConfig,
      ...(rawProject.asrConfig ?? {}),
      authToken: undefined,
      provider:
        rawProject.asrConfig?.provider === 'deepseek'
          ? 'deepseek'
          : rawProject.asrConfig?.provider === 'volcengine_doubao'
          ? 'volcengine_doubao'
          : rawProject.asrConfig?.provider === 'xfyun'
          ? 'xfyun'
          : 'local_sensevoice',
    },
  };
}
