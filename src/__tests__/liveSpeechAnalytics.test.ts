import { describe, expect, it } from 'vitest';
import {
  CHAT_DYNAMICS_MIN_X_AXIS_MS,
  classifyExpressionStyle,
  computeChatDynamics,
  computeChatDynamicsXAxis,
  computeCurrentSpeakerTiming,
  computeInsightUpdateStatus,
  computeLiveSpeechAnalytics,
  computeOutlineProgress,
  computeSpeechCoachReport,
  countSpokenUnits,
  detectLogicRelation,
  inferDynamicCurrentTopic,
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
    expect(res.habits.dimensions).toHaveLength(4);
    expect(res.habits.dimensions.some((d) => (d.key as string) === 'infoDensity')).toBe(false);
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

  it('keeps current speaker timing uninterrupted by brief backchannel responses', () => {
    const base = buildSampleSnapshot();
    const snap: LiveSessionSnapshot = {
      ...base,
      elapsedMs: 31_000,
      trackMappings: [
        {
          channelIndex: 0,
          channelLabel: 'Ch 1',
          speakerId: 'spk_host',
          speakerName: '主持人',
          role: 'self',
          enabled: true,
        },
        {
          channelIndex: 1,
          channelLabel: 'Ch 2',
          speakerId: 'spk_guest',
          speakerName: '嘉宾',
          role: 'counterpart',
          enabled: true,
        },
      ],
      utterances: [
        {
          id: 'u1',
          text: '嘉宾开始深入分享这次架构重构背后的核心原因与团队演进历程',
          startMs: 5000,
          endMs: 14_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u2_backchannel',
          text: '嗯对，确实是这样。',
          startMs: 14_500,
          endMs: 16_000,
          speakerId: 'spk_host',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u3',
          text: '然后我们在实际压测阶段又发现延迟主要集中在跨节点同步这里',
          startMs: 16_300,
          endMs: 28_000,
          speakerId: 'spk_guest',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u4_backchannel',
          text: '明白！',
          startMs: 28_500,
          endMs: 29_500,
          speakerId: 'spk_host',
          speakerSource: 'voiceprint',
        },
      ],
    };

    // 即使实时主导通道瞬时切到主持人（仅短暂回应），当前发言人仍保持为嘉宾，且连续计时不中断
    const timing = computeCurrentSpeakerTiming(snap, {
      dominantChannel: 0,
      nowElapsedMs: 31_000,
    });
    expect(timing.currentSpeakerId).toBe('spk_guest');
    expect(timing.continuousMs).toBe(26_000); // 28000 - 5000 + (31000 - 28000)

    // 当主持人发表实质性长回应后，才正式切换当前发言人并重新计时
    const switchedSnap: LiveSessionSnapshot = {
      ...snap,
      elapsedMs: 42_000,
      utterances: [
        ...snap.utterances,
        {
          id: 'u5_host_turn',
          text: '我接着刚才这一点补充一个关键问题，当时你们在迁移数据库时是怎么保证零停机的？',
          startMs: 32_000,
          endMs: 40_000,
          speakerId: 'spk_host',
          speakerSource: 'voiceprint',
        },
      ],
    };
    const switched = computeCurrentSpeakerTiming(switchedSnap, {
      dominantChannel: 0,
      nowElapsedMs: 42_000,
    });
    expect(switched.currentSpeakerId).toBe('spk_host');
    // 主持人 28500ms 起的“明白！”与 32000ms 起的正式发言间隔 <= 4000ms，合并计为 42000 - 28500 = 13500ms
    expect(switched.continuousMs).toBe(13_500);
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

  it('四维折线图 X 轴保底 5 分钟，超出 5 分钟后按整分钟步长平滑扩展', () => {
    // 1. 不足 5 分钟（0s、45s、4m50s）时始终保底 5 分钟（300_000 ms）与 00:00~05:00 刻度
    const emptyAxis = computeChatDynamicsXAxis([], 0);
    expect(emptyAxis.axisMaxMs).toBe(CHAT_DYNAMICS_MIN_X_AXIS_MS);
    expect(emptyAxis.ticksMs).toEqual([0, 60_000, 120_000, 180_000, 240_000, 300_000]);

    const shortAxis = computeChatDynamicsXAxis(
      [
        { timeMs: 12_000, trust: 60, relevance: 70, dominance: 55, stress: 25 },
        { timeMs: 45_000, trust: 68, relevance: 75, dominance: 52, stress: 30 },
      ],
      45_000
    );
    expect(shortAxis.axisMaxMs).toBe(300_000);
    expect(shortAxis.ticksMs).toHaveLength(6);

    const nearFiveAxis = computeChatDynamicsXAxis(
      [{ timeMs: 290_000, trust: 70, relevance: 80, dominance: 50, stress: 20 }],
      290_000
    );
    expect(nearFiveAxis.axisMaxMs).toBe(300_000);

    // 2. 超过 5 分钟（7.5 分钟）时按 2 分钟步长向上取整到 8 分钟
    const midAxis = computeChatDynamicsXAxis(
      [{ timeMs: 450_000, trust: 72, relevance: 78, dominance: 58, stress: 32 }],
      450_000
    );
    expect(midAxis.axisMaxMs).toBe(8 * 60_000);
    expect(midAxis.ticksMs).toEqual([0, 120_000, 240_000, 360_000, 480_000]);

    // 3. 18 分钟时按 5 分钟步长向上取整到 20 分钟
    const longAxis = computeChatDynamicsXAxis(
      [{ timeMs: 18 * 60_000, trust: 75, relevance: 82, dominance: 50, stress: 28 }],
      18 * 60_000
    );
    expect(longAxis.axisMaxMs).toBe(20 * 60_000);
    expect(longAxis.ticksMs).toEqual([0, 300_000, 600_000, 900_000, 1_200_000]);
  });

  it('prefers aiLogicMap when present, attaches rawQuote/support/questions, and supports speaker filter', () => {
    const base = buildSampleSnapshot();
    const withAiMap: LiveSessionSnapshot = {
      ...base,
      questions: [
        {
          id: 'q_ai_1',
          type: 'deepen',
          text: 'INT8 量化后长音频漂移如何校准？',
          why: '深入工程细节',
          relatedTo: '端侧量化',
          status: 'new',
        },
      ],
      aiLogicMap: {
        rootTopic: 'AI 音频端侧落地',
        engine: 'deepseek:deepseek-chat',
        generatedAt: 1700000000000,
        nodes: [
          {
            id: 'n1',
            parentId: 'root',
            kind: 'viewpoint',
            relation: 'viewpoint',
            relationLabel: '核心观点',
            headline: '端侧必须做 INT8 量化',
            summary: '2GB 内存限制下通过量化实现稳定推理',
            support: '内存稳控 2GB 内，延迟降 40%',
            evidenceMs: 12_800,
            speakerId: 'spk_guest',
            questionHint: 'INT8 量化后长音频漂移如何校准？',
            questionReason: '边界追问',
          },
          {
            id: 'n2',
            parentId: 'n1',
            kind: 'utterance',
            relation: 'contrast',
            relationLabel: '工程挑战',
            headline: '长音频存在漂移',
            summary: '长音频测试中出现漂移需分段处理',
            evidenceMs: 33_500,
            speakerId: 'spk_guest',
          },
          {
            id: 'n3',
            parentId: 'root',
            kind: 'outline',
            relation: 'outline',
            relationLabel: '开场议题',
            headline: '本地语音识别工程落地',
            summary: '主持人引入端侧语音识别主题',
            evidenceMs: 500,
            speakerId: 'spk_self',
          },
        ],
        edges: [
          {
            source: 'n3',
            target: 'n1',
            relation: 'progression',
            label: '展开讨论',
            dashed: false,
          },
        ],
      },
    };

    const res = computeLiveSpeechAnalytics(withAiMap);
    expect(res.logicMap.source).toBe('ai');
    expect(res.logicMap.engine).toBe('deepseek:deepseek-chat');
    expect(res.logicMap.rootTopic).toBe('AI 音频端侧落地');
    expect(res.logicMap.connectorCounts.contrast).toBeGreaterThanOrEqual(1);
    expect(res.logicMap.connectorCounts.progression).toBeGreaterThanOrEqual(1);
    const n1Node = res.logicMap.nodes.find((n) => n.id === 'ai_n1');
    expect(n1Node?.rawQuote).toContain('INT8量化模型');
    expect(res.logicMap.nodes.some((n) => n.id === 'ai_sup_n1' && n.kind === 'support')).toBe(true);
    // Dedupes identical questionHint and snap.questions item
    const matchingQuestions = res.logicMap.nodes.filter(
      (n) => n.kind === 'question' && (n.questionHint ?? '').includes('长音频漂移')
    );
    expect(matchingQuestions).toHaveLength(1);

    const guestOnly = computeLiveSpeechAnalytics(withAiMap, 'spk_guest');
    expect(guestOnly.logicMap.source).toBe('ai');
    expect(guestOnly.logicMap.nodes.some((n) => n.id === 'ai_n3')).toBe(false);
    expect(guestOnly.logicMap.nodes.some((n) => n.id === 'ai_n1')).toBe(true);
  });

  it('produces diverse expression style conclusions and segments single-speaker turns properly', () => {
    const emptyStyle = classifyExpressionStyle({
      utteranceCount: 0,
      totalChars: 0,
      overallCpm: 0,
      paceStatus: 'idle',
      paceStdCpm: 0,
      avgUtteranceChars: 0,
      avgTurnDurationSec: 0,
      turnSwitchCount: 0,
      fillerPerMin: 0,
      fillerCharRatioPct: 0,
      hedgingCount: 0,
      factMarkerCount: 0,
      questionRatio: 0,
      connectorCounts: { causal: 0, contrast: 0, progression: 0, example: 0, conclusion: 0 },
      viewpointCount: 0,
      storyCount: 0,
    });
    expect(emptyStyle).toBe('等待发言');

    const questionStyle = classifyExpressionStyle({
      utteranceCount: 4,
      totalChars: 80,
      overallCpm: 210,
      paceStatus: 'moderate',
      paceStdCpm: 15,
      avgUtteranceChars: 20,
      avgTurnDurationSec: 5,
      turnSwitchCount: 2,
      fillerPerMin: 1,
      fillerCharRatioPct: 2,
      hedgingCount: 0,
      factMarkerCount: 0,
      questionRatio: 0.5,
      connectorCounts: { causal: 0, contrast: 0, progression: 0, example: 0, conclusion: 0 },
      viewpointCount: 0,
      storyCount: 0,
    });
    expect(questionStyle).toBe('提问引导互动型');

    const contrastStyle = classifyExpressionStyle({
      utteranceCount: 4,
      totalChars: 120,
      overallCpm: 220,
      paceStatus: 'moderate',
      paceStdCpm: 18,
      avgUtteranceChars: 30,
      avgTurnDurationSec: 9,
      turnSwitchCount: 2,
      fillerPerMin: 1.2,
      fillerCharRatioPct: 2,
      hedgingCount: 0,
      factMarkerCount: 0,
      questionRatio: 0,
      connectorCounts: { causal: 0, contrast: 3, progression: 0, example: 0, conclusion: 0 },
      viewpointCount: 1,
      storyCount: 0,
    });
    expect(contrastStyle).toBe('思辨转折剖析型');

    const fastCleanStyle = classifyExpressionStyle({
      utteranceCount: 3,
      totalChars: 110,
      overallCpm: 310,
      paceStatus: 'fast',
      paceStdCpm: 20,
      avgUtteranceChars: 36,
      avgTurnDurationSec: 10,
      turnSwitchCount: 1,
      fillerPerMin: 1.0,
      fillerCharRatioPct: 1,
      hedgingCount: 0,
      factMarkerCount: 0,
      questionRatio: 0,
      connectorCounts: { causal: 0, contrast: 0, progression: 0, example: 0, conclusion: 0 },
      viewpointCount: 0,
      storyCount: 0,
    });
    expect(fastCleanStyle).toBe('犀利快语干练派');

    // 单发言人筛选应按对话切换切分轮次，而不是把跨发言人中断合并成一个巨型轮次
    const base = buildSampleSnapshot();
    const interleaved: LiveSessionSnapshot = {
      ...base,
      utterances: [
        { id: 'a1', text: '你觉得这个方案怎么样？', startMs: 0, endMs: 4000, speakerId: 'spk_self', speakerSource: 'manual' },
        { id: 'b1', text: '我觉得可行，但要看成本。', startMs: 4500, endMs: 9000, speakerId: 'spk_guest', speakerSource: 'manual' },
        { id: 'a2', text: '那具体预算大概多少呢？', startMs: 9500, endMs: 14_000, speakerId: 'spk_self', speakerSource: 'manual' },
        { id: 'b2', text: '大约十万左右。', startMs: 14_500, endMs: 18_000, speakerId: 'spk_guest', speakerSource: 'manual' },
      ],
    };
    const selfAnalytics = computeLiveSpeechAnalytics(interleaved, 'spk_self');
    expect(selfAnalytics.habits.avgTurnDurationSec).toBeLessThan(6);
    expect(selfAnalytics.habits.dominantPattern).toBe('提问引导互动型');
  });

  it('dynamically infers current topic from live speech content, outline, and AI updates', () => {
    const base = buildSampleSnapshot();
    const liveSnap: LiveSessionSnapshot = {
      ...base,
      llmStatus: 'disabled',
      currentTopic: '',
      topicFlow: [],
      outline: [
        { id: 'ol_1', text: '端侧模型量化与内存优化', status: 'not_started' },
        { id: 'ol_2', text: '商业化定价策略', status: 'not_started' },
      ],
      utterances: [
        {
          id: 'u_10',
          text: '接下来我们聊聊商业化定价策略，尤其是个人版和团队版的区分。',
          startMs: 1000,
          endMs: 6000,
          speakerId: 'spk_self',
          speakerSource: 'manual',
        },
      ],
    };
    const res1 = inferDynamicCurrentTopic(liveSnap);
    expect(res1.isDynamic).toBe(true);
    expect(res1.source).toBe('live_content');
    expect(res1.topic).toContain('商业化定价策略');

    const shiftSnap: LiveSessionSnapshot = {
      ...base,
      llmStatus: 'idle',
      currentTopic: '端侧模型量化',
      analyzedUpToUtteranceId: 'u_1',
      outline: [],
      utterances: [
        {
          id: 'u_1',
          text: '刚才我们聊了端侧模型量化。',
          startMs: 0,
          endMs: 4000,
          speakerId: 'spk_self',
          speakerSource: 'manual',
        },
        {
          id: 'u_2',
          text: '换个话题，下面聊聊多轨麦克风串音消除的工程实现',
          startMs: 5000,
          endMs: 11_000,
          speakerId: 'spk_guest',
          speakerSource: 'manual',
        },
      ],
    };
    const res2 = inferDynamicCurrentTopic(shiftSnap);
    expect(res2.source).toBe('live_content');
    expect(res2.topic).toContain('多轨麦克风串音消除');

    const aiSnap: LiveSessionSnapshot = {
      ...shiftSnap,
      analyzedUpToUtteranceId: 'u_2',
      currentTopic: '多轨麦克风串音消除',
    };
    const res3 = inferDynamicCurrentTopic(aiSnap);
    expect(res3.source).toBe('ai');
    expect(res3.topic).toBe('多轨麦克风串音消除');
  });
});
