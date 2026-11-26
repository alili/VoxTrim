import { describe, expect, it } from 'vitest';
import {
  buildPlanningSnapshotFromStudio,
  createEmptyProjectState,
  mergePlanningSnapshotIntoStudio,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';
import { createEmptyPlanningState } from '../engine/planningStore';
import { buildLiveRecordingMetaFromSnapshot } from '../engine/liveToProjectBuilder';
import { createInitialLiveSnapshot } from '../engine/liveSessionStore';
import type { PlanningStudioState } from '../types/planningAndPublish';

describe('全周期 .podcraft 工程序列化与向后兼容测试', () => {
  it('支持在规划视图（无音轨）直接保存并完整恢复规划快照', () => {
    const studio: PlanningStudioState = {
      ...createEmptyPlanningState(),
      activeShowId: 'show_1',
      activePlanId: 'plan_1',
      shows: [
        {
          id: 'show_1',
          title: '声裁实验室',
          subtitle: 'AI 播客技术漫谈',
          description: '探讨音频工程与 AI',
          source: 'scratch',
          hostIds: ['p_host'],
          pastEpisodes: [],
          createdAt: '2026-11-26T10:00:00Z',
          updatedAt: '2026-11-26T10:00:00Z',
        },
      ],
      people: [
        {
          id: 'p_host',
          name: '林深',
          role: 'host',
          title: '主理人',
          organization: 'VoxTrim',
          bio: '音频工具开发者',
          expertiseTags: ['AI'],
          notableWorks: '声裁',
          socialAccounts: [],
          contact: '',
          notes: '',
          avatarColor: '#3b82f6',
          createdAt: '2026-11-26T10:00:00Z',
          updatedAt: '2026-11-26T10:00:00Z',
        },
        {
          id: 'p_guest',
          name: '陈默',
          role: 'guest',
          title: '算法架构师',
          organization: '某大模型实验室',
          bio: '专注语音识别与低延迟合成',
          expertiseTags: ['ASR', 'TTS'],
          notableWorks: '流式语音框架',
          socialAccounts: [{ platform: '即刻', handle: '@chenmo' }],
          contact: 'chenmo@example.com',
          notes: '擅长实战案例拆解',
          avatarColor: '#10b981',
          createdAt: '2026-11-26T10:00:00Z',
          updatedAt: '2026-11-26T10:00:00Z',
        },
      ],
      plans: [
        {
          id: 'plan_1',
          showId: 'show_1',
          title: '第 12 期：端侧语音模型实战',
          status: 'outlined',
          hostIds: ['p_host'],
          guestIds: ['p_guest'],
          guestBackground: '前一线音频算法负责人，开源端侧 ASR 贡献者',
          initialIdea: '聊聊为什么端侧推理在播客剪辑里越来越重要',
          targetAudience: '',
          estimatedDurationMin: 45,
          plannedRecordDate: '2026-12-01',
          selectedTopicTitle: '从云端到端侧：播客工作流的延迟革命',
          topicSuggestions: [
            {
              id: 't1',
              title: '从云端到端侧：播客工作流的延迟革命',
              angle: '对比本地模型与云端 API 的成本和隐私权衡',
              audienceHook: '本地跑模型真的比云端省钱吗？',
              differentiation: '结合真实桌面端工程基准数据',
            },
          ],
          questions: [
            {
              id: 'q1',
              stage: 'warmup',
              question: '最初是什么契机让你开始做端侧语音模型？',
              intent: '破冰并建立技术背景',
              followUps: ['当时遇到的最大瓶颈是什么？'],
              estimatedMin: 5,
              guestVisible: true,
            },
          ],
          tips: {
            guestHighlights: ['十年语音工程经验'],
            pastEpisodeOverlapNotes: '',
            pacingTips: ['前 10 分钟快速进入实战案例'],
            sensitiveAvoidances: ['不涉及未公开商业客户'],
            breakthroughTechniques: [],
            hostDivisionTips: [],
          },
          materials: [
            {
              id: 'm1',
              type: 'article',
              title: 'SenseVoice 端侧量化评测',
              url: 'https://example.com/sensevoice',
              summary: '延迟与词错率实测',
              tags: ['ASR'],
              addedAt: '2026-11-26T10:00:00Z',
            },
          ],
          guestNotes: '嘉宾曾在 2024 年主导过千万级语音转写架构',
          createdAt: '2026-11-26T10:00:00Z',
          updatedAt: '2026-11-26T10:30:00Z',
          // 采访地图结构
          interviewMap: {
            tracks: [
              {
                id: 'mb_1',
                name: '端侧语音演进主线',
                nodes: [
                  {
                    id: 'n_1',
                    title: '开场破冰',
                    goal: '引出端侧语音动机',
                    keyQuestion: '最初是什么契机让你开始做端侧语音模型？',
                    branches: [
                      {
                        id: 'sb_1',
                        label: '商业化支线',
                        prompt: '聊到算力成本时切入',
                        tone: 'pivot',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    };

    const snapshot = buildPlanningSnapshotFromStudio(studio, 'plan_1');
    expect(snapshot).toBeDefined();
    expect(snapshot?.showTitle).toBe('声裁实验室');
    expect(snapshot?.plannedRecordDate).toBe('2026-12-01');
    expect(snapshot?.people?.length).toBe(2);
    expect(snapshot?.interviewMap).toBeDefined();

    const state = {
      ...createEmptyProjectState(),
      projectTitle: '第 12 期：端侧语音模型实战',
      workspaceLayout: 'plan' as const,
      linkedPlanId: 'plan_1',
      planningSnapshot: snapshot,
    };

    const json = serializeProjectToPodcraftJson(state, '/tmp/ep12.podcraft');
    const restored = parsePodcraftProjectJson(json, '/tmp/ep12.podcraft', false);

    expect(restored.workspaceLayout).toBe('plan');
    expect(restored.tracks).toEqual([]);
    expect(restored.blocks).toEqual([]);
    expect(restored.linkedPlanId).toBe('plan_1');
    expect(restored.planningSnapshot?.planTitle).toBe('第 12 期：端侧语音模型实战');
    expect(restored.planningSnapshot?.plannedRecordDate).toBe('2026-12-01');
    expect(restored.planningSnapshot?.guestBackground).toContain('开源端侧 ASR');
    expect(restored.planningSnapshot?.guestNotes).toContain('千万级语音转写');
    expect(restored.planningSnapshot?.questions?.length).toBe(1);
    expect(restored.planningSnapshot?.materials?.length).toBe(1);
    expect(restored.planningSnapshot?.interviewMap?.tracks?.[0]?.name).toBe('端侧语音演进主线');

    // 验证可将恢复的规划快照重新合并回空白 PlanningStudioState
    const emptyStudio = createEmptyPlanningState();
    const restoredStudio = mergePlanningSnapshotIntoStudio(
      emptyStudio,
      restored.planningSnapshot,
      restored.linkedPlanId
    );
    expect(restoredStudio.activeShowId).toBe('show_1');
    expect(restoredStudio.activePlanId).toBe('plan_1');
    expect(restoredStudio.shows?.[0].title).toBe('声裁实验室');
    expect(restoredStudio.people.map((p) => p.name)).toEqual(['林深', '陈默']);
    expect(restoredStudio.plans[0].plannedRecordDate).toBe('2026-12-01');
    expect(restoredStudio.plans[0].guestBackground).toContain('开源端侧 ASR');
    expect(restoredStudio.plans[0].interviewMap?.tracks?.[0]?.id).toBe('mb_1');
  });

  it('完整保存并恢复规划-录制-文稿-剪辑-发布全周期数据并脱敏密钥', () => {
    const liveSnap = {
      ...createInitialLiveSnapshot(),
      sessionId: 'sess_99',
      scenario: 'dialogue' as const,
      title: '第 12 期录制',
      elapsedMs: 120_000,
      wavPath: '/tmp/ep12/recording.m4a',
      srtPath: '/tmp/ep12/subtitles.srt',
      speakers: [
        { id: 's1', name: '林深', role: 'self' as const, trackChannelIndex: 0 },
        { id: 's2', name: '陈默', role: 'counterpart' as const, trackChannelIndex: 1 },
      ],
      utterances: [
        {
          id: 'u1',
          speakerId: 's1',
          speakerSource: 'track' as const,
          startMs: 0,
          endMs: 2000,
          text: '大家好',
        },
      ],
    };

    const base = createEmptyProjectState();
    const fullState = {
      ...base,
      projectTitle: '全周期测试工程',
      workspaceLayout: 'publish' as const,
      recordingMode: 'multi_device_align' as const,
      liveRecordingMeta: buildLiveRecordingMetaFromSnapshot(liveSnap),
      asrConfig: {
        ...base.asrConfig,
        provider: 'xfyun' as const,
        apiKey: 'secret-asr-key',
      },
      llmConfig: {
        ...base.llmConfig,
        apiKey: 'secret-llm-key',
      },
      bgmClips: [
        {
          id: 'bgm_1',
          fileName: 'intro.mp3',
          filePath: '/tmp/bgm/intro.mp3',
          audioUrl: 'blob:http://localhost/temp-bgm',
          enabled: true,
        },
      ],
      aiEpisodeSummary: '本期探讨了端侧语音模型。',
      shownotes: {
        episodeTitle: '第 12 期：端侧语音模型实战',
        summary: '深度对谈端侧模型落地。',
        guests: [],
        timeline: [{ id: 'tl_1', timeSec: 0, title: '开场' }],
        activity: {
          title: '',
          description: '',
          eventTime: '',
          locationOrPlatform: '',
          posterTheme: 'amber_studio' as const,
          posterSlogan: '',
          lottery: {
            enabled: false,
            prizeName: '',
            winnerCount: 1,
            drawCondition: 'comment_like' as const,
            participationMethod: '',
            deadline: '',
            announcementChannel: '',
          },
        },
        benefits: [],
      },
      publishConfig: {
        episodeMeta: {
          seasonNumber: '1',
          episodeNumber: '12',
          explicit: false,
          tags: ['AI', '播客'],
          coverImageDataUrl: 'data:image/png;base64,abc',
          publishMode: 'schedule' as const,
          scheduledAt: '2026-12-05T10:00',
          contentFormat: 'markdown' as const,
        },
        wavPubConfig: {
          baseUrl: 'https://wav.pub',
          authMode: 'bearer_api_key' as const,
          apiKey: 'secret-wavpub-token',
          cookie: 'secret-cookie',
          customHeaderValue: 'secret-header',
          podcastId: 'pod_123',
          rssUrl: 'https://example.com/rss.xml',
        },
        lastPublishStatus: 'scheduled' as const,
        lastPublishedAt: '2026-11-26T12:00:00Z',
        lastPublishedUrl: 'https://wav.pub/ep/12',
      },
    };

    const json = serializeProjectToPodcraftJson(fullState, '/tmp/full.podcraft');
    expect(json).not.toContain('secret-asr-key');
    expect(json).not.toContain('secret-llm-key');
    expect(json).not.toContain('secret-wavpub-token');
    expect(json).not.toContain('secret-cookie');
    expect(json).not.toContain('secret-header');
    expect(json).not.toContain('blob:http://localhost/temp-bgm');

    const restored = parsePodcraftProjectJson(json, '/tmp/full.podcraft', true);
    expect(restored.workspaceLayout).toBe('publish');
    expect(restored.recordingMode).toBe('multi_device_align');
    expect(restored.asrConfig.provider).toBe('xfyun');
    expect(restored.liveRecordingMeta?.sessionId).toBe('sess_99');
    expect(restored.liveRecordingMeta?.speakerNames).toEqual(['林深', '陈默']);
    expect(restored.bgmClips?.[0].audioUrl).toContain('audio?path=');
    expect(restored.shownotes?.episodeTitle).toBe('第 12 期：端侧语音模型实战');
    expect(restored.publishConfig?.episodeMeta?.episodeNumber).toBe('12');
    expect(restored.publishConfig?.episodeMeta?.coverImageDataUrl).toBe('data:image/png;base64,abc');
    expect(restored.publishConfig?.wavPubConfig?.podcastId).toBe('pod_123');
    expect(restored.publishConfig?.lastPublishStatus).toBe('scheduled');
  });

  it('向后兼容旧版 v2.2 或无 envelope 的 .podcraft 文件', () => {
    const legacyRaw = JSON.stringify({
      format: 'podcraft-project',
      version: '2.2',
      savedAt: '2025-01-01T00:00:00Z',
      project: {
        projectTitle: '旧版工程',
        workspaceLayout: 'transcript',
        tracks: [],
        blocks: [],
      },
    });

    const parsed = parsePodcraftProjectJson(legacyRaw, '/tmp/legacy.podcraft', false);
    expect(parsed.projectTitle).toBe('旧版工程');
    expect(parsed.workspaceLayout).toBe('transcript');
    expect(parsed.planningSnapshot).toBeUndefined();
    expect(parsed.liveRecordingMeta).toBeUndefined();
    expect(parsed.publishConfig).toBeUndefined();
  });
});
