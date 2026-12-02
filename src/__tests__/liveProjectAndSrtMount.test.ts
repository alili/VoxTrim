import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCompletePodcastProjectStateFromLiveSession,
  buildFallbackSpeakerTracksFromLiveSession,
  buildSrtFromLiveSession,
} from '../engine/liveToProjectBuilder';
import {
  buildCompanionSrtFromProjectState,
  buildCompanionSubtitleCandidates,
  computeSubtitleContentHash,
  mountCompanionSrtOntoProject,
  parseSubtitleDocument,
} from '../engine/subtitleAligner';
import {
  createEmptyProjectState,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';
import {
  createInitialLiveSnapshot,
  resetLiveSession,
  saveLiveReportAndMinutes,
} from '../engine/liveSessionStore';
import { LiveSessionSnapshot } from '../types/liveSession';
import { PodcastProjectState } from '../types/podcast';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));

function makeDialogueSnapshot(overrides: Partial<LiveSessionSnapshot> = {}): LiveSessionSnapshot {
  return {
    ...createInitialLiveSnapshot(),
    sessionId: 'sess_podcast_001',
    phase: 'stopped',
    scenario: 'dialogue',
    title: '第42期：AI 播客工作流',
    outputDir: '/tmp/TapWave Recordings/ep42',
    wavPath: '/tmp/TapWave Recordings/ep42/recording.m4a',
    elapsedMs: 18000,
    speakers: [
      { id: 'spk_host', name: '主播A', role: 'self', trackChannelIndex: 0 },
      { id: 'spk_guest', name: '嘉宾B', role: 'counterpart', trackChannelIndex: 1 },
    ],
    trackFiles: [
      {
        channelIndex: 0,
        channelLabel: 'CH1',
        speakerId: 'spk_host',
        speakerName: '主播A',
        fileName: '01_主播A_CH1.m4a',
        filePath: '/tmp/TapWave Recordings/ep42/tracks/01_主播A_CH1.m4a',
        sampleRate: 48000,
        bitDepth: 16,
        channels: 1,
        format: 'm4a',
        recorder: 'native',
        status: 'saved',
      },
      {
        channelIndex: 1,
        channelLabel: 'CH2',
        speakerId: 'spk_guest',
        speakerName: '嘉宾B',
        fileName: '02_嘉宾B_CH2.m4a',
        filePath: '/tmp/TapWave Recordings/ep42/tracks/02_嘉宾B_CH2.m4a',
        sampleRate: 48000,
        bitDepth: 16,
        channels: 1,
        format: 'm4a',
        recorder: 'native',
        status: 'saved',
      },
    ],
    utterances: [
      {
        id: 'u_2',
        speakerId: 'spk_guest',
        speakerSource: 'track',
        trackChannelIndex: 1,
        startMs: 5200,
        endMs: 9100,
        text: '今天的波客录制非常顺畅。',
      },
      {
        id: 'u_1',
        speakerId: 'spk_host',
        speakerSource: 'track',
        trackChannelIndex: 0,
        startMs: 1000,
        endMs: 4200,
        text: '欢迎来到第42期节目！',
      },
    ],
    ...overrides,
  };
}

describe('Podcast recording project & companion SRT auto-mount', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    mockInvoke.mockReset();
    resetLiveSession();
  });

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  });

  it('builds chronological UTF-8 SRT from live utterances with speaker tags', () => {
    const snap = makeDialogueSnapshot();
    const srt = buildSrtFromLiveSession(snap);

    expect(srt).toBe(
      [
        '1',
        '00:00:01,000 --> 00:00:04,200',
        '[主播A]: 欢迎来到第42期节目！',
        '',
        '2',
        '00:00:05,200 --> 00:00:09,100',
        '[嘉宾B]: 今天的波客录制非常顺畅。',
      ].join('\n') + '\n'
    );

    const parsed = parseSubtitleDocument(srt, 'ep42.srt');
    expect(parsed.format).toBe('srt');
    expect(parsed.cues).toHaveLength(2);
    expect(parsed.cues[0].speakerHint).toBe('主播A');
    expect(parsed.cues[1].speakerHint).toBe('嘉宾B');

    expect(buildSrtFromLiveSession(makeDialogueSnapshot({ utterances: [] }))).toBe('');
  });

  it('computes stable cross-platform FNV-1a UTF-8 content hash ignoring BOM and CRLF', () => {
    const lf = '1\n00:00:01,000 --> 00:00:02,000\n[主播A]: 你好世界\n';
    const crlfWithBom = '\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\n[主播A]: 你好世界\r\n';
    const modified = '1\n00:00:01,000 --> 00:00:02,000\n[主播A]: 你好，世界\n';

    const h1 = computeSubtitleContentHash(lf);
    const h2 = computeSubtitleContentHash(crlfWithBom);
    const h3 = computeSubtitleContentHash(modified);

    expect(h1).toMatch(/^fnv1a_[0-9a-f]{8}_\d+$/);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
  });

  it('round-trips relative paths & companion SRT metadata through .podcraft serialization', () => {
    const snap = makeDialogueSnapshot();
    const projPath = '/tmp/TapWave Recordings/ep42/第42期：AI 播客工作流.podcraft';
    const srtPath = '/tmp/TapWave Recordings/ep42/第42期：AI 播客工作流.srt';
    const srt = buildSrtFromLiveSession(snap);
    const srtHash = computeSubtitleContentHash(srt);
    const tracks = buildFallbackSpeakerTracksFromLiveSession({ ...snap, projectFilePath: projPath }, true);

    const state = buildCompletePodcastProjectStateFromLiveSession({
      snap,
      inspectedTracks: tracks,
      projectFilePath: projPath,
      srtFilePath: srtPath,
      srtContentHash: srtHash,
      srtCueCount: 2,
    });
    state.llmConfig = { ...state.llmConfig, apiKey: 'secret-key' };

    expect(state.tracks[0].relativeFilePath).toBe('tracks/01_主播A_CH1.m4a');
    expect(state.subtitleRelativePath).toBe('第42期：AI 播客工作流.srt');
    expect(state.mergedAudioRelativePath).toBe('recording.m4a');
    expect(state.mountedSubtitleInfo?.cueCount).toBe(2);

    const json = serializeProjectToPodcraftJson(state, projPath);
    const restored = parsePodcraftProjectJson(json, projPath, true);

    expect(restored.llmConfig.apiKey).toBe('');
    expect(restored.mountedSubtitleInfo).toBeUndefined();
    expect(restored.tracks[0].relativeFilePath).toBe('tracks/01_主播A_CH1.m4a');
    expect(restored.subtitleFilePath).toBe(srtPath);
    expect(restored.subtitleRelativePath).toBe('第42期：AI 播客工作流.srt');
    expect(restored.subtitleContentHash).toBe(srtHash);
    expect(restored.mergedAudioPath).toBe('/tmp/TapWave Recordings/ep42/recording.m4a');
    expect(restored.mergedAudioRelativePath).toBe('recording.m4a');
  });

  it('auto-mounts companion SRT across all 4 branches (empty, rebuild, unchanged, modified)', () => {
    const snap = makeDialogueSnapshot();
    const projPath = '/tmp/TapWave Recordings/ep42/ep42.podcraft';
    const srtPath = '/tmp/TapWave Recordings/ep42/ep42.srt';
    const srt = buildSrtFromLiveSession(snap);
    const srtHash = computeSubtitleContentHash(srt);
    const tracks = buildFallbackSpeakerTracksFromLiveSession({ ...snap, projectFilePath: projPath }, true);

    const baseProject = buildCompletePodcastProjectStateFromLiveSession({
      snap,
      inspectedTracks: tracks,
      projectFilePath: projPath,
      srtFilePath: srtPath,
      srtContentHash: srtHash,
      srtCueCount: 2,
    });

    // Branch 1: Empty SRT preserves existing blocks
    const emptyRes = mountCompanionSrtOntoProject(baseProject, '   ', srtPath);
    expect(emptyRes.blocks).toEqual(baseProject.blocks);
    expect(emptyRes.mountedSubtitleInfo?.cueCount).toBe(0);

    // Branch 2: Empty blocks or VAD placeholder blocks -> rebuild full blocks from SRT
    const placeholderProject: PodcastProjectState = {
      ...baseProject,
      blocks: [
        {
          blockId: 'blk_vad',
          speakerId: tracks[0].id,
          chapterTitle: 'VAD',
          tokens: [
            {
              id: 't_vad',
              type: 'word',
              text: '[语音 00:01.0]',
              sourceStartMs: 1000,
              sourceEndMs: 2500,
              durationSec: 1.5,
              origDurationSec: 1.5,
            },
          ],
        },
      ],
    };
    const rebuilt = mountCompanionSrtOntoProject(placeholderProject, srt, srtPath);
    expect(rebuilt.mountedSubtitleInfo?.builtFromSrt).toBe(true);
    expect(rebuilt.mountedSubtitleInfo?.cueCount).toBe(2);
    expect(rebuilt.blocks).toHaveLength(2);
    expect(rebuilt.blocks[0].speakerId).toBe(tracks[0].id);
    expect(rebuilt.blocks[1].speakerId).toBe(tracks[1].id);
    expect(rebuilt.blocks[1].tokens.map((t) => t.text).join('')).toContain('今天的波客录制非常顺畅。');

    // Branch 3: Hash matches -> zero-change mount
    const unchanged = mountCompanionSrtOntoProject(baseProject, srt, srtPath);
    expect(unchanged.mountedSubtitleInfo?.builtFromSrt).toBe(false);
    expect(unchanged.mountedSubtitleInfo?.syncedChanges).toBe(0);
    expect(unchanged.blocks).toBe(baseProject.blocks);

    // Branch 4: External SRT edited ('波客' -> '播客') -> lossless alignment sync
    const editedSrt = srt.replace('波客', '播客');
    const synced = mountCompanionSrtOntoProject(baseProject, editedSrt, srtPath);
    expect(synced.mountedSubtitleInfo?.builtFromSrt).toBe(false);
    expect(synced.mountedSubtitleInfo?.syncedChanges).toBeGreaterThan(0);
    const secondBlockText = synced.blocks[1].tokens.map((t) => t.text).join('');
    expect(secondBlockText).toContain('播客');
    expect(synced.subtitleContentHash).toBe(computeSubtitleContentHash(editedSrt));
  });

  it('orders companion subtitle candidates prioritizing portable relative path and generates source-time SRT', () => {
    const project = createEmptyProjectState();
    project.projectFilePath = '/new/dir/ep42.podcraft';
    project.subtitleRelativePath = 'ep42.srt';
    project.subtitleFilePath = '/old/dir/ep42.srt';

    const candidates = buildCompanionSubtitleCandidates(project, '/new/dir/ep42.podcraft');
    expect(candidates).toEqual([
      '/new/dir/ep42.srt',
      '/old/dir/ep42.srt',
      '/new/dir/subtitles.srt',
    ]);

    const snap = makeDialogueSnapshot();
    const tracks = buildFallbackSpeakerTracksFromLiveSession(snap, true);
    const built = buildCompletePodcastProjectStateFromLiveSession({
      snap,
      inspectedTracks: tracks,
      projectFilePath: '/new/dir/ep42.podcraft',
    });
    // Even if a token is deleted, sourceStartMs/sourceEndMs of remaining words stay aligned
    built.blocks[0].tokens[0] = { ...built.blocks[0].tokens[0], deleted: true };

    const exportedSrt = buildCompanionSrtFromProjectState(built);
    const parsed = parseSubtitleDocument(exportedSrt, 'ep42.srt');
    expect(parsed.cues).toHaveLength(2);
    expect(parsed.cues[0].speakerHint).toBe('主播A');
    expect(parsed.cues[1].startMs).toBeGreaterThanOrEqual(5200);
  });

  it('saves .podcraft and .srt in dialogue mode and skips them in non-podcast modes', async () => {
    const memStorage = new Map<string, string>();
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {},
      localStorage: {
        getItem: (k: string) => memStorage.get(k) ?? null,
        setItem: (k: string, v: string) => memStorage.set(k, v),
        removeItem: (k: string) => memStorage.delete(k),
      },
    };

    const writtenFiles = new Map<string, string>();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'save_project_file' && args) {
        writtenFiles.set(String(args.filePath), String(args.contentJson));
        return String(args.filePath);
      }
      if (cmd === 'inspect_and_align_tracks') {
        return [];
      }
      return null;
    });

    const dialogueSnap = makeDialogueSnapshot({
      title: '播客测试工程',
      outputDir: '/tmp/rec_dialogue',
      prep: {
        scenario: 'dialogue',
        title: '播客测试工程',
        topic: '',
        goals: '',
        counterpartName: '嘉宾B',
        counterpartBackground: '',
        selfName: '主播A',
        speakerCount: 2,
        firstSpeakerId: 'spk_host',
        asrEngine: 'local',
        outline: [],
        linkedPlanId: 'plan-rec-auto-1',
      },
    });
    const resDialogue = await saveLiveReportAndMinutes(dialogueSnap);

    expect(resDialogue.projectFilePath).toBe('/tmp/rec_dialogue/播客测试工程.podcraft');
    expect(resDialogue.srtPath).toBe('/tmp/rec_dialogue/播客测试工程.srt');
    expect(writtenFiles.has('/tmp/rec_dialogue/播客测试工程.podcraft')).toBe(true);
    const savedPodcraftJson = writtenFiles.get('/tmp/rec_dialogue/播客测试工程.podcraft') || '';
    expect(JSON.parse(savedPodcraftJson).project?.linkedPlanId).toBe('plan-rec-auto-1');
    expect(writtenFiles.has('/tmp/rec_dialogue/播客测试工程.srt')).toBe(true);
    expect(writtenFiles.has('/tmp/rec_dialogue/纪要.md')).toBe(true);
    expect(writtenFiles.has('/tmp/rec_dialogue/analysis-report.json')).toBe(true);

    const recentRaw = memStorage.get('podcraft.recentProjects') || '[]';
    expect(recentRaw).toContain('/tmp/rec_dialogue/播客测试工程.podcraft');

    writtenFiles.clear();
    const chatSnap = makeDialogueSnapshot({
      scenario: 'chat',
      title: '聊天测试工程',
      outputDir: '/tmp/rec_chat',
    });
    const resChat = await saveLiveReportAndMinutes(chatSnap);
    expect(resChat.projectFilePath).toBeNull();
    expect(resChat.srtPath).toBeNull();
    expect(writtenFiles.has('/tmp/rec_chat/聊天测试工程.podcraft')).toBe(false);
    expect(writtenFiles.has('/tmp/rec_chat/聊天测试工程.srt')).toBe(false);
    expect(writtenFiles.has('/tmp/rec_chat/纪要.md')).toBe(true);
  });
});
