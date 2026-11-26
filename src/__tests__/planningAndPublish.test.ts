import { beforeEach, describe, expect, it } from 'vitest';
import {
  addPlanToState,
  addRssShowToState,
  addScratchShowToState,
  buildGuestOutlineCloudSections,
  buildGuestOutlineHtml,
  buildLivePrepFromEpisodePlan,
  buildLocalEpisodePlanAnalysis,
  buildLocalInterviewMap,
  createEmptyEpisodePlan,
  createEmptyInterviewMapBranch,
  createEmptyInterviewMapNode,
  createEmptyInterviewMapTrack,
  createEmptyPlanningState,
  createPersonProfile,
  deleteShowFromState,
  findOverlappingPastEpisodes,
  formatGuestOutlineMarkdown,
  formatGuestOutlinePlainText,
  getActiveShow,
  getPlansForShow,
  importPeopleFromTracks,
  loadPlanningStudioState,
  migratePlanningStudioState,
  savePlanningStudioState,
  selectActiveShow,
} from '../engine/planningStore';
import {
  appendPublishHistory,
  buildWavPubPublishPayload,
  clearPublishHistory,
  createDefaultWavPubConfig,
  formatShownotesHtml,
  loadPublishHistory,
  loadWavPubConfig,
  saveWavPubConfig,
} from '../engine/wavpubClient';
import type { PodcastShownotes, SpeakerTrack } from '../types/podcast';
import type { PublishEpisodeMeta, RssEpisodeItem } from '../types/planningAndPublish';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('planningStore & wavpubClient', () => {
  beforeEach(() => {
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: createMemoryStorage(),
    };
  });

  it('persists planning studio state and imports people from tracks without duplicates', () => {
    const state = createEmptyPlanningState();
    const host = createPersonProfile({ name: '主播甲', role: 'host', title: '主理人' });
    state.people.push(host);
    savePlanningStudioState(state);

    const loaded = loadPlanningStudioState();
    expect(loaded.people).toHaveLength(1);
    expect(loaded.people[0].name).toBe('主播甲');

    const tracks: SpeakerTrack[] = [
      {
        id: 't1',
        name: '主播甲',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [],
        solo: false,
        muted: false,
      },
      {
        id: 't2',
        name: '嘉宾乙',
        role: 'guest',
        roleLabel: '飞行嘉宾',
        color: '#10b981',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [],
        solo: false,
        muted: false,
      },
    ];
    const imported = importPeopleFromTracks(loaded.people, tracks);
    expect(imported).toHaveLength(2);
    expect(imported[1].name).toBe('嘉宾乙');
    expect(imported[1].role).toBe('guest');
  });

  it('detects overlapping past episodes and generates local analysis', () => {
    const pastEpisodes: RssEpisodeItem[] = [
      {
        id: 'ep1',
        guid: 'g1',
        title: 'AI 硬件创业的两年复盘',
        pubDate: '2026-10-01',
        durationText: '52:00',
        durationSec: 3120,
        summary: '讨论 AI 硬件供应链、现金流与语音交互。',
        keywords: ['AI硬件', '创业'],
      },
    ];
    const overlaps = findOverlappingPastEpisodes(['AI 硬件', '产品'], pastEpisodes);
    expect(overlaps).toHaveLength(1);

    const host = createPersonProfile({ name: '小北', role: 'host' });
    const guest = createPersonProfile({
      name: '李工',
      role: 'guest',
      title: '硬件创始人',
      organization: '声学实验室',
      expertiseTags: ['AI 硬件', '语音交互'],
      notableWorks: 'PocketMic',
    });
    const plan = createEmptyEpisodePlan({
      title: 'AI 硬件实战',
      initialIdea: 'AI 硬件的真实现金流',
      estimatedDurationMin: 60,
    });

    const analysis = buildLocalEpisodePlanAnalysis({
      plan,
      hosts: [host],
      guests: [guest],
      pastEpisodes,
    });

    expect(analysis.topicSuggestions).toHaveLength(3);
    expect(analysis.questions.length).toBeGreaterThanOrEqual(6);
    expect(analysis.tips.pastEpisodeOverlapNotes).toContain('AI 硬件创业的两年复盘');
    expect(analysis.tips.sensitiveAvoidances.length).toBeGreaterThan(0);
  });

  it('filters out internal-only questions and sensitive notes when exporting guest outline', () => {
    const host = createPersonProfile({ name: '主播A', role: 'host', notes: '内部保密备注' });
    const guest = createPersonProfile({ name: '嘉宾B', role: 'guest' });
    const plan = createEmptyEpisodePlan({
      title: '测试大纲',
      selectedTopicTitle: '深度对谈：AI 时代的内容创作',
      guestNotes: '录前请保持轻松',
      questions: [
        {
          id: 'q1',
          stage: 'warmup',
          question: '公开问题一：最近在忙什么？',
          intent: '破冰',
          followUps: ['为什么选择这个方向？'],
          estimatedMin: 5,
          guestVisible: true,
        },
        {
          id: 'q2',
          stage: 'counterpoint',
          question: '内部尖锐追问：为什么上次融资失败？',
          intent: '内部观察',
          followUps: [],
          estimatedMin: 8,
          guestVisible: false,
        },
      ],
      tips: {
        guestHighlights: [],
        pastEpisodeOverlapNotes: '',
        pacingTips: [],
        sensitiveAvoidances: ['绝密避坑提示：不要提竞品名字'],
        breakthroughTechniques: [],
        hostDivisionTips: [],
      },
    });

    const md = formatGuestOutlineMarkdown(plan, [host], [guest], '测试播客');
    const txt = formatGuestOutlinePlainText(plan, [host], [guest], '测试播客');
    const html = buildGuestOutlineHtml(plan, [host], [guest], '测试播客');
    const cloudSections = buildGuestOutlineCloudSections(plan, [host], [guest], '测试播客');

    expect(md).toContain('公开问题一');
    expect(md).not.toContain('内部尖锐追问');
    expect(md).not.toContain('绝密避坑提示');
    expect(txt).not.toContain('内部尖锐追问');
    expect(html).toContain('深度对谈：AI 时代的内容创作');
    expect(html).not.toContain('内部尖锐追问');
    expect(cloudSections.some((s) => JSON.stringify(s).includes('内部尖锐追问'))).toBe(false);
  });

  it('builds wav.pub HTML shownotes, publish payload and persists config/history', () => {
    const cfg = createDefaultWavPubConfig();
    cfg.apiKey = 'test_key_123';
    cfg.podcastId = 'pod_001';
    saveWavPubConfig(cfg);
    expect(loadWavPubConfig().apiKey).toBe('test_key_123');

    const shownotes: PodcastShownotes = {
      episodeTitle: 'EP42：从零做一档播客',
      summary: '本期我们聊了播客制作全流程。\n\n包含选题规划与后期剪辑。',
      guests: [
        {
          id: 'g1',
          name: '张老师',
          roleLabel: '嘉宾',
          bio: '资深制作人',
          contact: '',
          socialAccount: '@zhang',
          avatarStyle: 'mic',
          avatarBgColor: '#3b82f6',
          avatarSeed: '1',
        },
      ],
      timeline: [
        { id: 't1', timeSec: 125, title: '为什么做播客', summary: '初衷分享' },
      ],
      references: [{ id: 'r1', category: 'book', title: '《声裁指南》', note: '推荐阅读' }],
      activity: {
        title: '评论抽奖',
        description: '',
        eventTime: '',
        locationOrPlatform: '',
        posterTheme: 'amber_studio',
        posterSlogan: '',
        lottery: {
          enabled: false,
          prizeName: '',
          winnerCount: 1,
          drawCondition: 'comment_like',
          participationMethod: '',
          deadline: '',
          announcementChannel: '',
        },
      },
      benefits: [],
    };

    const html = formatShownotesHtml(shownotes);
    expect(html).toContain('<h3>本期简介</h3>');
    expect(html).toContain('02:05 为什么做播客：初衷分享');

    const meta: PublishEpisodeMeta = {
      seasonNumber: '1',
      episodeNumber: '42',
      explicit: false,
      tags: ['播客', '制作'],
      publishMode: 'draft',
      contentFormat: 'html',
    };

    const payload = buildWavPubPublishPayload(shownotes, meta, cfg);
    expect(payload.podcastId).toBe('pod_001');
    expect(payload.status).toBe('draft');
    expect(payload.episodeNumber).toBe(42);
    expect(String(payload.shownotes)).toContain('<h3>时间轴</h3>');

    appendPublishHistory({
      id: 'h1',
      publishedAt: new Date().toISOString(),
      title: 'EP42',
      mode: 'draft',
      status: 'success',
      endpoint: 'https://wav.pub/api/v1/episodes',
      message: 'ok',
    });
    expect(loadPublishHistory()).toHaveLength(1);
    clearPublishHistory();
    expect(loadPublishHistory()).toHaveLength(0);
  });

  it('creates shows from scratch and from RSS, switches shows, and isolates plans per show', () => {
    const sharedHost = createPersonProfile({ name: '共享主理人', role: 'host' });
    const sharedGuest = createPersonProfile({ name: '共享嘉宾', role: 'guest' });

    let state = createEmptyPlanningState();
    state = { ...state, people: [sharedHost, sharedGuest] };

    // 1. Create show from scratch
    state = addScratchShowToState(state, {
      title: '硬核电台',
      subtitle: '聊技术与产品',
      description: '从零开始的新节目',
      hostIds: [sharedHost.id],
    });
    const scratchShowId = state.activeShowId!;
    expect(state.shows).toHaveLength(1);
    expect(getActiveShow(state)?.source).toBe('scratch');
    expect(getActiveShow(state)?.subtitle).toBe('聊技术与产品');
    expect(getActiveShow(state)?.hostIds).toEqual([sharedHost.id]);
    expect(state.show?.title).toBe('硬核电台');
    expect(state.pastEpisodes).toEqual([]);

    state = addPlanToState(state, { title: '硬核第一期' });
    const scratchPlanId = state.activePlanId;
    expect(getPlansForShow(state, scratchShowId)).toHaveLength(1);

    // 2. Create show from RSS
    const rssEpisodes: RssEpisodeItem[] = [
      {
        id: 'rss_ep_1',
        guid: 'guid-1',
        title: 'RSS 往期第一期',
        pubDate: '2026-10-10',
        durationText: '45:00',
        durationSec: 2700,
        summary: '往期内容摘要',
        keywords: ['播客'],
      },
    ];
    state = addRssShowToState(state, {
      rssUrl: 'https://example.com/feed.xml',
      title: '老牌对谈',
      description: '已有 RSS 的节目',
      author: '主播团队',
      coverUrl: 'https://example.com/cover.jpg',
      episodes: rssEpisodes,
    });
    const rssShowId = state.activeShowId!;
    expect(state.shows).toHaveLength(2);
    expect(rssShowId).not.toBe(scratchShowId);
    expect(getActiveShow(state)?.source).toBe('rss');
    expect(state.rssUrl).toBe('https://example.com/feed.xml');
    expect(state.show?.title).toBe('老牌对谈');
    expect(state.show?.imageUrl).toBe('https://example.com/cover.jpg');
    expect(state.pastEpisodes).toHaveLength(1);
    expect(getPlansForShow(state, rssShowId)).toHaveLength(0);

    state = addPlanToState(state, { title: '老牌新策划' });
    const rssPlanId = state.activePlanId;
    expect(getPlansForShow(state, rssShowId)).toHaveLength(1);

    // 3. Switch back to scratch show
    state = selectActiveShow(state, scratchShowId);
    expect(state.activeShowId).toBe(scratchShowId);
    expect(state.show?.title).toBe('硬核电台');
    expect(state.pastEpisodes).toEqual([]);
    expect(state.activePlanId).toBe(scratchPlanId);
    expect(getPlansForShow(state)).toHaveLength(1);
    expect(getPlansForShow(state)[0].title).toBe('硬核第一期');

    // 4. People library stays at the parallel top level across show switches and deletions
    expect(state.people).toHaveLength(2);
    expect(state.people.map((p) => p.id)).toEqual([sharedHost.id, sharedGuest.id]);

    state = deleteShowFromState(state, scratchShowId);
    expect(state.shows).toHaveLength(1);
    expect(state.activeShowId).toBe(rssShowId);
    expect(state.activePlanId).toBe(rssPlanId);
    expect(state.plans).toHaveLength(1);
    expect(state.people).toHaveLength(2);
  });

  it('migrates legacy single-show localStorage state backward-compatibly while keeping people top-level', () => {
    const legacyHost = createPersonProfile({ name: '老主播', role: 'host' });
    const legacyPlan = createEmptyEpisodePlan({ title: '旧版未绑定 showId 的策划' });
    delete legacyPlan.showId;

    const legacyPayload = {
      rssUrl: 'https://legacy.example.com/rss.xml',
      show: {
        rssUrl: 'https://legacy.example.com/rss.xml',
        title: '旧版节目档案',
        description: '来自旧版本的单节目数据',
        author: '老团队',
        fetchedAt: '2026-09-01T00:00:00.000Z',
      },
      pastEpisodes: [
        {
          id: 'legacy_ep_1',
          guid: 'legacy-guid-1',
          title: '旧版往期单集',
          pubDate: '2026-08-15',
          durationText: '30:00',
          durationSec: 1800,
          summary: '旧版摘要',
          keywords: ['迁移'],
        },
      ],
      people: [legacyHost],
      plans: [legacyPlan],
      activePlanId: legacyPlan.id,
    };

    window.localStorage.setItem('podcraft.planningStudio.v1', JSON.stringify(legacyPayload));
    const migrated = loadPlanningStudioState();

    expect(migrated.shows).toHaveLength(1);
    expect(migrated.activeShowId).toBe('show_migrated_default');
    expect(migrated.shows![0].title).toBe('旧版节目档案');
    expect(migrated.shows![0].source).toBe('rss');
    expect(migrated.shows![0].pastEpisodes).toHaveLength(1);
    expect(migrated.show?.title).toBe('旧版节目档案');
    expect(migrated.pastEpisodes).toHaveLength(1);
    expect(migrated.plans).toHaveLength(1);
    expect(migrated.plans[0].showId).toBe('show_migrated_default');
    expect(migrated.activePlanId).toBe(legacyPlan.id);
    expect(migrated.people).toHaveLength(1);
    expect(migrated.people[0].name).toBe('老主播');

    // Direct call to migratePlanningStudioState with empty/partial object returns valid structure
    const emptyMigrated = migratePlanningStudioState({});
    expect(emptyMigrated.shows).toEqual([]);
    expect(emptyMigrated.activeShowId).toBeNull();
    expect(emptyMigrated.people).toEqual([]);
  });

  it('supports guestBackground, optional legacy fields, and multi-track interviewMap with branches', () => {
    const host = createPersonProfile({ name: '主播林', role: 'host' });
    const guest = createPersonProfile({
      name: '陈博士',
      role: 'guest',
      title: '语音算法负责人',
      organization: '开源声学',
    });

    const plan = createEmptyEpisodePlan({
      title: '端侧语音模型的演进',
      plannedRecordDate: '2026-12-05',
      guestBackground: '十年语音识别研发经验，主导过多个开源降噪与流式 ASR 项目。',
      initialIdea: '聊聊端侧小模型如何替代云端大模型做实时转写',
    });
    delete plan.targetAudience;
    delete plan.estimatedDurationMin;
    delete plan.selectedTopicTitle;

    const analysis = buildLocalEpisodePlanAnalysis({
      plan,
      hosts: [host],
      guests: [guest],
      pastEpisodes: [],
    });

    expect(analysis.topicSuggestions.length).toBeGreaterThanOrEqual(3);
    expect(analysis.questions.length).toBeGreaterThanOrEqual(6);
    expect(analysis.tips.guestHighlights.some((h) => h.includes('十年语音识别研发经验'))).toBe(
      true
    );
    expect(analysis.interviewMap.tracks.length).toBeGreaterThanOrEqual(3);
    expect(analysis.interviewMap.tracks[0].nodes.length).toBeGreaterThanOrEqual(2);
    expect(analysis.interviewMap.tracks[0].nodes[0].branches.length).toBeGreaterThanOrEqual(1);

    // Standalone interview map helper + manual node/branch constructors
    const standaloneMap = buildLocalInterviewMap({
      plan,
      hosts: [host],
      guests: [guest],
      questions: analysis.questions,
      topicSuggestions: analysis.topicSuggestions,
    });
    expect(standaloneMap.tracks).toHaveLength(3);

    const customBranch = createEmptyInterviewMapBranch({
      label: '如果提到端侧功耗瓶颈',
      prompt: '在手机端持续跑 1 小时录音，发热和电量如何控制？',
      tone: 'deepen',
    });
    const customNode = createEmptyInterviewMapNode({
      title: '端侧功耗与延迟取舍',
      goal: '挖出工程落地细节',
      keyQuestion: '真实设备上的首字延迟能压到多少？',
      branches: [customBranch],
    });
    const customTrack = createEmptyInterviewMapTrack({
      name: '主线四：工程落地硬指标',
      nodes: [customNode],
    });
    expect(customTrack.nodes[0].branches[0].label).toBe('如果提到端侧功耗瓶颈');

    // Backward-compatible outline & live prep generation when optional fields are omitted
    const md = formatGuestOutlineMarkdown(plan, [host], [guest], '技术播客');
    expect(md).toContain('端侧语音模型的演进');
    expect(md).toContain('2026-12-05');

    const livePrep = buildLivePrepFromEpisodePlan(plan, [host], [guest]);
    expect(livePrep.title).toBe('端侧语音模型的演进');
    expect(livePrep.counterpartBackground).toContain('十年语音识别研发经验');
    expect(livePrep.goals).toBe('');
  });
});
