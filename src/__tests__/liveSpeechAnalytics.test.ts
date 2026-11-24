import { describe, expect, it } from 'vitest';
import {
  computeChatDynamics,
  computeCurrentSpeakerTiming,
  computeInsightUpdateStatus,
  computeLiveSpeechAnalytics,
  computeOutlineProgress,
  computeSpeechCoachReport,
  countSpokenUnits,
  detectLogicRelation,
  summarizeLogicCardText,
} from '../engine/liveSpeechAnalytics';
import { createInitialLiveSnapshot } from '../engine/liveSessionStore';
import { LiveSessionSnapshot } from '../types/liveSession';

function buildSampleSnapshot(): LiveSessionSnapshot {
  const base = createInitialLiveSnapshot();
  return {
    ...base,
    phase: 'recording',
    title: 'AI 音频产品架构复盘',
    elapsedMs: 90_000,
    speakers: [
      { id: 'spk_self', name: '主持人', role: 'self' },
      { id: 'spk_guest', name: '李工', role: 'counterpart' },
    ],
    utterances: [
      {
        id: 'u_1',
        text: '嗯，欢迎来到今天节目，我们聊聊本地语音识别的工程落地。',
        startMs: 0,
        endMs: 12_000,
        speakerId: 'spk_self',
        speakerSource: 'manual',
      },
      {
        id: 'u_2',
        text: '其实我们当时做了3个版本，因为端侧内存只有2GB，所以最后选择了INT8量化模型。',
        startMs: 12_500,
        endMs: 32_500,
        speakerId: 'spk_guest',
        speakerSource: 'voiceprint',
      },
      {
        id: 'u_3',
        text: '就是说，然后效果提升明显，但是长音频还是会有漂移，对吧。',
        startMs: 33_000,
        endMs: 48_000,
        speakerId: 'spk_guest',
        speakerSource: 'voiceprint',
      },
      {
        id: 'u_4',
        text: '例如在60分钟的播客测试里，延迟降低了40%，核心是流式分段处理。',
        startMs: 48_500,
        endMs: 66_500,
        speakerId: 'spk_guest',
        speakerSource: 'voiceprint',
      },
    ],
    profile: {
      background: [{ text: '李工，前音视频架构师', evidenceMs: 12_500 }],
      stories: [
        {
          title: '端侧模型量化攻坚',
          gist: '在 2GB 内存限制下通过 INT8 量化实现稳定推理',
          evidenceMs: 12_500,
        },
      ],
      viewpoints: [
        {
          claim: '端侧落地必须做 INT8 量化与流式分段',
          support: '延迟降低 40%，内存可控在 2GB 内',
          evidenceMs: 48_500,
        },
      ],
    },
    keyPoints: ['INT8 量化解决 2GB 内存限制', '流式分段降低 40% 延迟'],
    outline: [{ id: 'ol_1', text: '端侧性能优化', status: 'covered' }],
  };
}

describe('liveSpeechAnalytics', () => {
  it('counts Chinese characters and Latin/number tokens as spoken units', () => {
    expect(countSpokenUnits('你好，世界！')).toBe(4);
    expect(countSpokenUnits('INT8 模型降低了 40% 延迟')).toBe(10);
  });

  it('detects logic relations accurately', () => {
    expect(detectLogicRelation('因为预算有限，所以先做MVP').relation).toBe('causal');
    expect(detectLogicRelation('但是实际测试中发现延迟偏高').relation).toBe('contrast');
    expect(detectLogicRelation('例如在 60 分钟测试里').relation).toBe('example');
    expect(detectLogicRelation('今天天气不错').relation).toBeNull();
  });

  it('computes pace, oral fillers, density, habits, and logic map from snapshot', () => {
    const snap = buildSampleSnapshot();
    const res = computeLiveSpeechAnalytics(snap);

    expect(res.utteranceCount).toBe(4);
    expect(res.totalChars).toBeGreaterThan(70);
    expect(res.pace.overallCpm).toBeGreaterThan(60);
    expect(res.pace.trendPoints).toHaveLength(4);

    // "就是说" should not double-count "就是"
    const jiushishuo = res.fillers.topWords.find((w) => w.word === '就是说');
    const jiushi = res.fillers.topWords.find((w) => w.word === '就是');
    expect(jiushishuo?.count).toBe(1);
    expect(jiushi).toBeUndefined();
    expect(res.fillers.byCategory.starter_crutch).toBeGreaterThanOrEqual(3); // 其实, 就是说, 然后
    expect(res.fillers.byCategory.hedging_tail).toBeGreaterThanOrEqual(1); // 对吧
    expect(res.fillers.byCategory.pure_filler).toBeGreaterThanOrEqual(1); // 嗯

    expect(res.density.score).toBeGreaterThan(50);
    expect(res.density.factMarkerCount).toBeGreaterThanOrEqual(4);
    expect(res.habits.dimensions).toHaveLength(5);
    expect(res.habits.turnSwitchCount).toBe(1);

    // Logic map should combine viewpoint, story, and real-time logic turns
    expect(res.logicMap.rootTopic).toBe('AI 音频产品架构复盘');
    expect(res.logicMap.connectorCounts.causal).toBeGreaterThanOrEqual(1);
    expect(res.logicMap.connectorCounts.contrast).toBeGreaterThanOrEqual(1);
    expect(res.logicMap.connectorCounts.example).toBeGreaterThanOrEqual(1);
    expect(res.logicMap.connectorCounts.conclusion).toBeGreaterThanOrEqual(1);
    expect(res.logicMap.branches.some((b) => b.kind === 'viewpoint')).toBe(true);
    expect(res.logicMap.branches.some((b) => b.kind === 'story')).toBe(true);
  });

  it('supports filtering analytics by a single speaker', () => {
    const snap = buildSampleSnapshot();
    const guestOnly = computeLiveSpeechAnalytics(snap, 'spk_guest');
    expect(guestOnly.utteranceCount).toBe(3);
    expect(guestOnly.fillers.byCategory.pure_filler).toBe(0);
    expect(guestOnly.speakers).toHaveLength(2);
  });

  it('handles empty snapshot gracefully', () => {
    const empty = createInitialLiveSnapshot();
    const res = computeLiveSpeechAnalytics(empty);
    expect(res.utteranceCount).toBe(0);
    expect(res.pace.paceStatus).toBe('idle');
    expect(res.density.level).toBe('idle');
    expect(res.logicMap.branches).toHaveLength(0);
    expect(res.logicMap.nodes).toHaveLength(0);
    expect(res.logicMap.edges).toHaveLength(0);
  });

  it('builds graph nodes/edges and highlights expandable question nodes', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      questions: [
        {
          id: 'q_1',
          type: 'deepen',
          text: 'INT8 量化后长音频漂移的问题后来是如何解决的？',
          why: '嘉宾提到了长音频漂移，值得深挖工程方案',
          relatedTo: 'INT8 量化与长音频漂移',
          status: 'new',
        },
      ],
    };

    const res = computeLiveSpeechAnalytics(snap);
    expect(res.logicMap.nodes.length).toBeGreaterThanOrEqual(5);
    expect(res.logicMap.edges.length).toBeGreaterThanOrEqual(4);
    expect(res.logicMap.edges.some((e) => e.relation === 'support_of')).toBe(true);
    expect(res.logicMap.edges.some((e) => e.relation === 'example')).toBe(true);
    expect(res.logicMap.expandableNodeIds.length).toBeGreaterThanOrEqual(1);

    const matchedNode = res.logicMap.nodes.find((n) => n.matchedQuestionId === 'q_1');
    expect(matchedNode).toBeDefined();
    expect(matchedNode?.expandableForQuestion).toBe(true);
    expect(matchedNode?.questionHint).toContain('INT8');

    const questionNodes = res.logicMap.nodes.filter((n) => n.kind === 'question');
    expect(questionNodes.length).toBeGreaterThanOrEqual(1);
    expect(questionNodes.some((n) => n.questionHint?.includes('INT8'))).toBe(true);
    expect(res.logicMap.edges.some((e) => e.relation === 'question_suggest')).toBe(true);
    // 同一条 AI 提问只精准挂载到 1 个最佳模块，不重复复制
    const q1Nodes = questionNodes.filter((n) => n.matchedQuestionId === 'q_1');
    expect(q1Nodes).toHaveLength(1);
    // 不再生成冗余的时序推进虚线
    expect(res.logicMap.edges.some((e) => e.relation === 'sequence')).toBe(false);
  });

  it('attaches unmatched AI questions to real root node-topic without broken edges', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      questions: [
        {
          id: 'q_unmatched',
          type: 'pivot',
          text: '下一步商业化收费模式你们准备怎么设计？',
          why: '拓展商业化视角',
          relatedTo: '商业化变现与定价',
          status: 'new',
        },
      ],
    };

    const res = computeLiveSpeechAnalytics(snap);
    const unmatchedNode = res.logicMap.nodes.find(
      (n) => n.kind === 'question' && n.matchedQuestionId === 'q_unmatched'
    );
    expect(unmatchedNode).toBeDefined();
    expect(unmatchedNode?.parentNodeId).toBe('node-topic');
    expect(
      res.logicMap.edges.some(
        (e) =>
          e.relation === 'question_suggest' &&
          e.source === 'node-topic' &&
          e.target === unmatchedNode?.id
      )
    ).toBe(true);
    expect(res.logicMap.edges.some((e) => e.source === 'topic_root')).toBe(false);
  });

  it('computes insight last-update timestamp and next-round progress', () => {
    const base = buildSampleSnapshot();
    const now = 1_700_000_030_000;
    const snap: LiveSessionSnapshot = {
      ...base,
      lastInsightAt: now - 30_000,
      analyzedUpToUtteranceId: 'u_2',
      llmStatus: 'idle',
    };

    const status = computeInsightUpdateStatus(snap, now);
    expect(status.lastUpdatedAt).toBe(now - 30_000);
    expect(status.elapsedSinceLastSec).toBe(30);
    expect(status.pendingChars).toBeGreaterThan(40);
    expect(status.progressPct).toBeGreaterThanOrEqual(45);
    expect(status.statusTone).toBe('active');

    const thinkingStatus = computeInsightUpdateStatus(
      { ...snap, llmStatus: 'thinking' },
      now
    );
    expect(thinkingStatus.progressPct).toBe(100);
    expect(thinkingStatus.statusTone).toBe('thinking');
  });

  it('summarizes card text by stripping oral fillers and extracting concise headlines', () => {
    const causal = summarizeLogicCardText(
      '嗯，就是说因为端侧内存只有2GB，所以最后选择了INT8量化模型，对吧。',
      { relation: 'causal' }
    );
    expect(causal.summary).not.toContain('就是说');
    expect(causal.summary).not.toContain('对吧');
    expect(causal.headline.length).toBeLessThanOrEqual(24);
    expect(causal.headline).toContain('INT8');

    const contrast = summarizeLogicCardText(
      '其实之前尝试过云端方案，但是实测首字延迟高达900ms，所以体验很差',
      { relation: 'contrast' }
    );
    expect(contrast.headline).toContain('900ms');
    expect(contrast.headline).not.toMatch(/900m$/);

    const shortClaim = summarizeLogicCardText('本地离线推理保护隐私', {
      relation: 'viewpoint',
    });
    expect(shortClaim.headline).toBe('本地离线推理保护隐私');
  });

  it('deduplicates multi-connector utterances and prefers AI turnSummaries for card summary', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      utterances: [
        {
          id: 'u_multi',
          text: '嗯，因为延迟偏高，但是通过INT8量化和流式处理，例如在60分钟测试里效果提升明显。',
          startMs: 12_500,
          endMs: 28_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
      ],
      turnSummaries: [
        {
          speakerId: 'spk_guest',
          startMs: 12_500,
          summary: 'INT8 量化与流式处理显著降低延迟',
        },
      ],
    };

    const res = computeLiveSpeechAnalytics(snap);
    // 连接词计数仍完整统计三个逻辑维度
    expect(res.logicMap.connectorCounts.causal).toBe(1);
    expect(res.logicMap.connectorCounts.contrast).toBe(1);
    expect(res.logicMap.connectorCounts.example).toBe(1);

    // 同一句只生成 1 张 utterance 节点，不重复复制多张卡片
    const uttNodes = res.logicMap.nodes.filter((n) => n.kind === 'utterance');
    expect(uttNodes).toHaveLength(1);
    expect(uttNodes[0].summary).toContain('INT8 量化与流式处理显著降低延迟');
    expect(uttNodes[0].rawQuote).toContain('因为延迟偏高');
  });

  it('filters profile viewpoints and stories by speakerId (with evidenceMs fallback) when a single speaker is selected', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      profile: {
        background: [
          { text: '主持人十年播客经验', evidenceMs: 1200 },
          { text: '嘉宾曾任端侧模型架构师', evidenceMs: 4500, speakerId: 'spk_guest' },
        ],
        stories: [
          { title: '嘉宾压测故事', gist: '60分钟实测', evidenceMs: 4200, speakerId: 'spk_guest' },
        ],
        viewpoints: [
          { claim: '主持人观点', support: '开场引入', evidenceMs: 1200, speakerId: 'spk_host' },
          { claim: '嘉宾核心观点', support: '量化降低内存', evidenceMs: 4500, speakerId: 'spk_guest' },
        ],
      },
    };

    const guestOnly = computeLiveSpeechAnalytics(snap, 'spk_guest');
    const vpNodes = guestOnly.logicMap.nodes.filter((n) => n.kind === 'viewpoint');
    expect(vpNodes).toHaveLength(1);
    expect(vpNodes[0].speakerId).toBe('spk_guest');
    expect(vpNodes[0].title).toContain('嘉宾核心观点');
    const stNodes = guestOnly.logicMap.nodes.filter((n) => n.kind === 'story');
    expect(stNodes).toHaveLength(1);
    expect(stNodes[0].speakerId).toBe('spk_guest');
  });

  it('computes current speaker continuous/cumulative timing and outline progress for podcast mode', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      scenario: 'dialogue',
      elapsedMs: 30_000,
      outline: [
        { id: 'ol_1', text: '问题一', status: 'covered' },
        { id: 'ol_2', text: '问题二', status: 'partial' },
        { id: 'ol_3', text: '问题三', status: 'not_started' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '开场引入话题',
          startMs: 1000,
          endMs: 5000,
          speakerId: 'spk_self',
          speakerSource: 'manual',
        },
        {
          id: 'u2',
          text: '嘉宾第一段连续回答',
          startMs: 6000,
          endMs: 14_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u3',
          text: '嘉宾第二段紧接着回答',
          startMs: 15_500,
          endMs: 28_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
      ],
    };

    const timing = computeCurrentSpeakerTiming(snap, { nowElapsedMs: 30_000 });
    expect(timing.currentSpeakerId).toBe('spk_guest');
    expect(timing.cumulativeMs).toBe(20_500); // 8000 + 12500
    expect(timing.continuousMs).toBe(24_000); // 28000 - 6000 + (30000 - 28000)
    expect(timing.speakers[0].speakerId).toBe('spk_guest');
    expect(timing.speakers[0].sharePct).toBeGreaterThan(80);

    const progress = computeOutlineProgress(snap.outline);
    expect(progress.total).toBe(3);
    expect(progress.coveredCount).toBe(1);
    expect(progress.partialCount).toBe(1);
    expect(progress.completionPct).toBe(50);
  });

  it('generates speech coach summary and actionable advice for listen mode', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      scenario: 'listen',
      elapsedMs: 30_000,
      utterances: [
        {
          id: 'u1',
          text: '那个就是说我们今天主要看架构演进，然后然后延迟非常快因为做了量化处理。'.repeat(2),
          startMs: 0,
          endMs: 8000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u2',
          text: '对的，那个其实这里面成本降低了很多，但是部署还是有一些细节需要注意的。',
          startMs: 9000,
          endMs: 16_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
      ],
    };
    const analytics = computeLiveSpeechAnalytics(snap);
    const coach = computeSpeechCoachReport(analytics, snap);
    expect(coach.summary).toContain('风格');
    expect(coach.strengths.length).toBeGreaterThan(0);
    expect(coach.coachingAdvice.some((a) => a.id === 'filler_control')).toBe(true);
  });

  it('computes chat four-dimensional dynamics and blends AI overrides', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      scenario: 'chat',
      prep: {
        scenario: 'chat',
        title: '产品规划闲聊',
        topic: 'Q4 AI 功能规划',
        goals: '',
        counterpartName: '',
        counterpartBackground: '',
        selfName: '我',
        speakerCount: 2,
        firstSpeakerId: 'spk_self',
        asrEngine: 'auto',
        outline: [],
      },
      utterances: [
        {
          id: 'c1',
          text: '老实说我非常认同你关于 Q4 AI 功能规划的判断，确实很实在',
          startMs: 1000,
          endMs: 6000,
          speakerId: 'spk_self',
          speakerSource: 'manual',
        },
        {
          id: 'c2',
          text: '必须赶紧上线！不然死线来不及了，为什么不马上改',
          startMs: 6200,
          endMs: 9500,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
      ],
    };
    const analytics = computeLiveSpeechAnalytics(snap);
    const dyn = computeChatDynamics(snap, analytics);
    expect(dyn.source).toBe('heuristic');
    expect(dyn.trust.score).toBeGreaterThanOrEqual(50);
    expect(dyn.stress.score).toBeGreaterThanOrEqual(30);
    expect(dyn.timeline.length).toBeGreaterThan(0);

    const withAi: LiveSessionSnapshot = {
      ...snap,
      chatDynamics: {
        trust: { score: 88, reason: '双方坦诚交流' },
        relevance: { score: 92, reason: '紧扣 Q4 AI 规划' },
        dominance: { score: 60, dominantSpeaker: '主持人', reason: '主持人略微引导' },
        stress: { score: 45, reason: '对排期有一定紧迫感' },
        summary: '整体互信且高效推进',
      },
    };
    const blended = computeChatDynamics(withAi, analytics);
    expect(blended.source).toBe('ai_blended');
    expect(blended.summary).toBe('整体互信且高效推进');
    expect(blended.trust.reason).toBe('双方坦诚交流');
  });
});
