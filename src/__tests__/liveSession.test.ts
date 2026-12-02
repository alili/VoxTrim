import { describe, expect, it } from 'vitest';
import { createDownsampler, int16ToBase64 } from '../engine/liveAudioCapture';
import { buildLiveSessionMarkdown } from '../engine/liveMinutesExporter';
import {
  applyInferredSpeakerName,
  applyLiveEvent,
  applySplitSpeakerSuggestion,
  batchAddAndAssignLiveSpeaker,
  buildLiveAnalysisReportDoc,
  computeUtteranceUploadStates,
  createInitialLiveSnapshot,
  dismissInferredSpeakerName,
  dismissSplitSpeakerSuggestion,
  findSpeakerReassignSuggestions,
  findSuspectedDuplicateSpeakers,
  getLiveSnapshot,
  isLiveSpeakerNamed,
  mergeLiveSpeakers,
  openLiveSessionFromJsonText,
  parseAndRestoreLiveSession,
  removeLiveSpeaker,
  renameLiveSpeaker,
  resetLiveSession,
  resolveLiveStartFolderPayload,
  setLivePinnedSpeaker,
  switchLiveAsrEngine,
  updateLiveLlmService,
  updateLiveSpeaker,
  updateLiveTrackMappings,
} from '../engine/liveSessionStore';
import { aggregateLiveUtterances } from '../engine/liveTranscriptAggregator';
import { getLiveScenarioCapabilities } from '../engine/liveScenarioCapabilities';
import { LiveSessionSnapshot } from '../types/liveSession';

describe('liveSessionStore applyLiveEvent', () => {
  it('handles ready, engine switch, partial/final, utterance_update, insight merge, errors and stopped', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'starting',
      scenario: 'interview',
      title: '测试录制',
      speakers: [
        { id: 'spk_self', name: '我', role: 'self' },
        { id: 'spk_other_1', name: '嘉宾', role: 'counterpart' },
      ],
      outline: [{ id: 'ol_1', text: '创业初衷', status: 'not_started' }],
    };

    snap = applyLiveEvent(snap, {
      type: 'ready',
      asrEngine: 'volcengine_sauc_bigmodel',
      wavPath: '/tmp/rec.wav',
      outputDir: '/tmp/out',
    });
    expect(snap.phase).toBe('recording');
    expect(snap.asrEngine).toBe('volcengine_sauc_bigmodel');
    expect(snap.outputDir).toBe('/tmp/out');

    snap = applyLiveEvent(snap, {
      type: 'engine',
      asrEngine: 'local_sensevoice',
      reason: '403 fallback',
    });
    expect(snap.asrEngine).toBe('local_sensevoice');
    expect(snap.engineNotice).toContain('403 fallback');

    snap = applyLiveEvent(snap, {
      type: 'partial',
      text: '正在说',
      startMs: 1000,
      endMs: 1500,
    });
    expect(snap.partial?.text).toBe('正在说');

    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_1',
        text: '正在说我的创业经历。',
        startMs: 1000,
        endMs: 5000,
        speakerId: 'spk_other_1',
        speakerSource: 'voiceprint',
      },
    });
    expect(snap.partial).toBeNull();
    expect(snap.utterances).toHaveLength(1);

    snap = applyLiveEvent(snap, {
      type: 'utterance_update',
      utteranceId: 'u_1',
      speakerId: 'spk_self',
      speakerSource: 'manual',
    });
    expect(snap.utterances[0].speakerId).toBe('spk_self');
    expect(snap.utterances[0].speakerSource).toBe('manual');

    // First insight with q1
    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 1,
      profile: {
        background: [{ text: '前架构师', evidenceMs: 1200 }],
        stories: [],
        viewpoints: [],
      },
      questions: [
        { id: 'q_1', type: 'deepen', text: '当时为何离职？', why: '挖动机', relatedTo: '背景' },
      ],
      turnSummaries: [{ speakerId: 'spk_other_1', startMs: 1000, summary: '介绍背景' }],
      keyPoints: ['要点A'],
      outlineCoverage: [{ id: 'ol_1', status: 'partial', note: '刚提到' }],
      generatedAt: 10000,
    });
    // Mark q_1 as adopted locally
    snap = {
      ...snap,
      questions: snap.questions.map((q) => (q.id === 'q_1' ? { ...q, status: 'adopted' } : q)),
    };

    // Second insight omits q_1 and repeats the same turnSummary -> adopted q_1 stays & summary deduped
    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 2,
      profile: {
        background: [{ text: '前架构师', evidenceMs: 1200 }],
        stories: [{ title: '首次创业', gist: '半年融资', evidenceMs: 3000 }],
        viewpoints: [],
      },
      questions: [
        { id: 'q_2', type: 'follow_up', text: '融资怎么谈的？', why: '挖细节', relatedTo: '故事' },
      ],
      turnSummaries: [
        { speakerId: 'spk_other_1', startMs: 1000, summary: '介绍背景' },
        { speakerId: 'spk_other_1', startMs: 3000, summary: '谈融资' },
      ],
      keyPoints: ['要点A', '要点B'],
      outlineCoverage: [{ id: 'ol_1', status: 'covered', note: '已讲完' }],
      generatedAt: 20000,
    });
    expect(snap.questions.find((q) => q.id === 'q_1')?.status).toBe('adopted');
    expect(snap.questions.find((q) => q.id === 'q_2')?.status).toBe('new');
    expect(snap.turnSummaries).toHaveLength(2);
    expect(snap.outline[0].status).toBe('covered');

    // Third insight drops q_2 (still 'new') and introduces q_3 -> historical unasked q_2 is preserved with isLatest=false
    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 3,
      profile: {
        background: [{ text: '前架构师', evidenceMs: 1200 }],
        stories: [{ title: '首次创业', gist: '半年融资', evidenceMs: 3000 }],
        viewpoints: [],
      },
      questions: [
        { id: 'q_3', type: 'deepen', text: '团队早期是怎么搭建的？', why: '看组织力', relatedTo: '团队' },
        { id: 'q_1_dup', type: 'deepen', text: '当时为何离职', why: '重复文本测试', relatedTo: '背景' },
      ],
      turnSummaries: [],
      keyPoints: ['要点A', '要点B'],
      outlineCoverage: [],
      generatedAt: 30000,
    });
    const q3 = snap.questions.find((q) => q.id === 'q_3');
    const q2 = snap.questions.find((q) => q.id === 'q_2');
    const q1Deduped = snap.questions.find((q) => q.id === 'q_1_dup');
    expect(q3?.isLatest).toBe(true);
    expect(q3?.insightSeq).toBe(3);
    expect(q2?.status).toBe('new');
    expect(q2?.isLatest).toBe(false);
    expect(q2?.insightSeq).toBe(2);
    // 文本归一化去重保留原 adopted 状态且不重复堆叠
    expect(q1Deduped?.status).toBe('adopted');
    expect(snap.questions.filter((q) => q.text.includes('当时为何离职'))).toHaveLength(1);

    // Non-fatal error keeps phase
    snap = applyLiveEvent(snap, { type: 'error', message: '提示信息', fatal: false });
    expect(snap.phase).toBe('recording');
    expect(snap.engineNotice).toBe('提示信息');

    // Stopped
    snap = applyLiveEvent(snap, {
      type: 'stopped',
      wavPath: '/tmp/rec.wav',
      sessionJsonPath: '/tmp/session.json',
      durationMs: 12000,
    });
    expect(snap.phase).toBe('stopped');
    expect(snap.elapsedMs).toBe(12000);

    // Fatal error moves phase to error
    const errSnap = applyLiveEvent(createInitialLiveSnapshot(), {
      type: 'error',
      message: '致命错误',
      fatal: true,
    });
    expect(errSnap.phase).toBe('error');
    expect(errSnap.errorMessage).toBe('致命错误');
  });

  it('tracks analyzing/analyzed utterance upload states across insight_request, insight, llm error and final_summary', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'recording',
      llmStatus: 'idle',
      utterances: [
        { id: 'u_1', text: '一', startMs: 0, endMs: 1000, speakerId: 's1', speakerSource: 'voiceprint' },
        { id: 'u_2', text: '二', startMs: 1000, endMs: 2000, speakerId: 's1', speakerSource: 'voiceprint' },
        { id: 'u_3', text: '三', startMs: 2000, endMs: 3000, speakerId: 's2', speakerSource: 'voiceprint' },
        { id: 'u_4', text: '四', startMs: 3000, endMs: 4000, speakerId: 's2', speakerSource: 'voiceprint' },
      ],
    };

    snap = applyLiveEvent(snap, { type: 'insight_request', upToUtteranceId: 'u_3' });
    expect(snap.analyzingUpToUtteranceId).toBe('u_3');

    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 1,
      profile: { background: [], stories: [], viewpoints: [] },
      questions: [],
      turnSummaries: [],
      keyPoints: [],
      outlineCoverage: [],
      basedOnUtteranceId: 'u_1',
    });
    expect(snap.analyzedUpToUtteranceId).toBe('u_1');
    expect(snap.analyzingUpToUtteranceId).toBeNull();

    // computeUtteranceUploadStates with analyzed=u_1, analyzing=u_3
    snap = applyLiveEvent(snap, { type: 'insight_request', upToUtteranceId: 'u_3' });
    const states = computeUtteranceUploadStates(snap);
    expect(states.get('u_1')).toBe('uploaded');
    expect(states.get('u_2')).toBe('uploading');
    expect(states.get('u_3')).toBe('uploading');
    expect(states.get('u_4')).toBe('pending');

    // LLM error clears analyzing
    snap = applyLiveEvent(snap, { type: 'status', llm: 'error', message: 'timeout' });
    expect(snap.analyzingUpToUtteranceId).toBeNull();

    // final_summary marks all utterances as uploaded
    snap = applyLiveEvent(snap, {
      type: 'final_summary',
      overview: '总结',
      keyTakeaways: [],
      nextSteps: [],
    });
    expect(snap.analyzedUpToUtteranceId).toBe('u_4');
    expect(snap.analyzingUpToUtteranceId).toBeNull();

    // Disabled LLM -> all 'none'
    const disabledStates = computeUtteranceUploadStates({
      ...snap,
      llmStatus: 'disabled',
    });
    expect(Array.from(disabledStates.values())).toEqual(['none', 'none', 'none', 'none']);
  });
});

describe('liveAudioCapture downsampler and base64', () => {
  it('downsamples 48kHz and 44.1kHz to 16kHz Int16 within tolerance', () => {
    const ds48 = createDownsampler(48000, 16000);
    const in48 = new Float32Array(4800);
    for (let i = 0; i < in48.length; i++) {
      in48[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    const out48 = ds48.push(in48);
    expect(out48.length).toBe(1600);
    for (let i = 0; i < out48.length; i++) {
      expect(out48[i]).toBeGreaterThanOrEqual(-32768);
      expect(out48[i]).toBeLessThanOrEqual(32767);
    }

    const ds441 = createDownsampler(44100, 16000);
    let totalOut = 0;
    let totalIn = 0;
    for (let k = 0; k < 10; k++) {
      const chunk = new Float32Array(4410).fill(0.25);
      totalIn += chunk.length;
      const out = ds441.push(chunk);
      totalOut += out.length;
      for (let i = 0; i < out.length; i++) {
        expect(out[i]).toBeGreaterThanOrEqual(-32768);
        expect(out[i]).toBeLessThanOrEqual(32767);
      }
    }
    const expected = Math.round((totalIn * 16000) / 44100);
    expect(Math.abs(totalOut - expected)).toBeLessThanOrEqual(2);
  });

  it('roundtrips Int16Array through int16ToBase64', () => {
    const src = new Int16Array([0, 1234, -1234, 32767, -32768]);
    const b64 = int16ToBase64(src);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const restored = new Int16Array(bytes.buffer);
    expect(Array.from(restored)).toEqual(Array.from(src));
  });
});

describe('liveMinutesExporter buildLiveSessionMarkdown', () => {
  it('formats interview and sales scenarios accurately', () => {
    const base: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'stopped',
      scenario: 'interview',
      title: '创始人对谈',
      asrEngine: 'local_sensevoice',
      elapsedMs: 65000,
      speakers: [
        { id: 'spk_self', name: '主播', role: 'self' },
        { id: 'spk_other_1', name: '张三', role: 'counterpart' },
      ],
      prep: {
        scenario: 'interview',
        title: '创始人对谈',
        topic: 'AI 音频产品',
        goals: '挖故事',
        counterpartName: '张三',
        counterpartBackground: '',
        selfName: '主播',
        speakerCount: 2,
        firstSpeakerId: 'spk_self',
        asrEngine: 'auto',
        outline: [],
      },
      utterances: [
        {
          id: 'u_1',
          text: '大家好我是张三。',
          startMs: 5000,
          endMs: 8000,
          speakerId: 'spk_other_1',
          speakerSource: 'voiceprint',
        },
      ],
      profile: {
        background: [{ text: '十年音频老兵', evidenceMs: 5000 }],
        stories: [],
        viewpoints: [],
      },
    };

    const mdInterview = buildLiveSessionMarkdown(base);
    expect(mdInterview).toContain('# 采访纪要：创始人对谈');
    expect(mdInterview).toContain('[00:05]');
    expect(mdInterview).toContain('识别引擎');
    expect(mdInterview).not.toContain('### 销售洞察');

    const salesSnap: LiveSessionSnapshot = {
      ...base,
      scenario: 'sales',
      profile: {
        ...base.profile,
        sales: {
          painPoints: ['剪辑耗时久'],
          needs: ['实时纪要'],
          objections: [],
          decisionSignals: [],
        },
      },
    };
    const mdSales = buildLiveSessionMarkdown(salesSnap);
    expect(mdSales).toContain('# 销售拜访纪要：创始人对谈');
    expect(mdSales).toContain('### 销售洞察');
    expect(mdSales).toContain('剪辑耗时久');

    const listenSnap: LiveSessionSnapshot = {
      ...base,
      scenario: 'listen',
      title: 'AI Agent 工程化分享',
      speakers: [{ id: 'spk_other_1', name: '主讲人', role: 'counterpart' }],
    };
    const mdListen = buildLiveSessionMarkdown(listenSnap);
    expect(mdListen).toContain('# 讲座/分享笔记：AI Agent 工程化分享');
    expect(mdListen).toContain('## 讲者与核心内容提炼');
    expect(mdListen).toContain('## 延伸思考与后续行动');
  });

  it('handles streaming cloud correction events and keeps rawText for revert', () => {
    let snap = createInitialLiveSnapshot();
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_1',
        text: '我们今天聊一下点波波客工作流',
        startMs: 100,
        endMs: 2400,
        speakerId: 'spk_self',
        speakerSource: 'manual',
      },
    });
    expect(snap.utterances[0].text).toBe('我们今天聊一下点波波客工作流');

    snap = applyLiveEvent(snap, {
      type: 'utterance_correction',
      utteranceId: 'u_1',
      status: 'streaming',
      correctedText: '我们今天聊一下点波播客',
      rawText: '我们今天聊一下点波波客工作流',
    });
    expect(snap.utterances[0].correctionStatus).toBe('streaming');
    expect(snap.utterances[0].streamingCorrectedText).toBe('我们今天聊一下点波播客');
    expect(snap.utterances[0].text).toBe('我们今天聊一下点波波客工作流');

    snap = applyLiveEvent(snap, {
      type: 'utterance_correction',
      utteranceId: 'u_1',
      status: 'done',
      correctedText: '我们今天聊一下点波播客工作流。',
      rawText: '我们今天聊一下点波波客工作流',
    });
    expect(snap.utterances[0].correctionStatus).toBe('done');
    expect(snap.utterances[0].text).toBe('我们今天聊一下点波播客工作流。');
    expect(snap.utterances[0].rawText).toBe('我们今天聊一下点波波客工作流');
    expect(snap.utterances[0].streamingCorrectedText).toBeUndefined();
  });

  it('preserves voiceprint metadata and suggests matching utterances when reassigning speaker', () => {
    let snap = createInitialLiveSnapshot();
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_1',
        text: '第一段发言',
        startMs: 0,
        endMs: 4000,
        speakerId: 'spk_other_1',
        speakerLabel: 'v0',
        speakerSource: 'voiceprint',
        voiceprintCluster: 'v0',
        voiceprintConfidence: 0.94,
        voiceprintVector: [0.8, 0.2, 0.1, 0.4],
      },
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_2',
        text: '第二段同声纹簇发言',
        startMs: 5000,
        endMs: 9000,
        speakerId: 'spk_other_1',
        speakerLabel: 'v0',
        speakerSource: 'voiceprint',
        voiceprintCluster: 'v0',
        voiceprintConfidence: 0.91,
        voiceprintVector: [0.79, 0.21, 0.11, 0.39],
      },
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_3',
        text: '第三段不同簇但声纹向量高度相似',
        startMs: 10000,
        endMs: 14000,
        speakerId: 'spk_other_1',
        speakerLabel: 'v1',
        speakerSource: 'voiceprint',
        voiceprintCluster: 'v1',
        voiceprintConfidence: 0.78,
        voiceprintVector: [0.81, 0.19, 0.12, 0.41],
      },
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_4',
        text: '第四段已手动锁定过',
        startMs: 15000,
        endMs: 18000,
        speakerId: 'spk_other_1',
        speakerLabel: 'v0',
        speakerSource: 'manual',
        voiceprintCluster: 'v0',
      },
    });

    // utterance_update 后仍保留声纹信息
    snap = applyLiveEvent(snap, {
      type: 'utterance_update',
      utteranceId: 'u_1',
      speakerId: 'spk_new',
      speakerSource: 'manual',
    });
    expect(snap.utterances[0].voiceprintCluster).toBe('v0');
    expect(snap.utterances[0].voiceprintConfidence).toBe(0.94);
    expect(snap.utterances[0].voiceprintVector).toEqual([0.8, 0.2, 0.1, 0.4]);

    const suggestions = findSpeakerReassignSuggestions(
      snap.utterances,
      'u_1',
      'spk_new'
    );
    const ids = suggestions.map((s) => s.utteranceId);
    expect(ids).toContain('u_2');
    expect(ids).toContain('u_3');
    expect(ids).not.toContain('u_4');
  });

  it('tracks targetFields updates and exports targetField results in markdown', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      scenario: 'sales',
      title: '客户初访',
      targetFields: [
        { id: 'tf_1', label: '预算范围', status: 'missing' },
        { id: 'tf_2', label: '决策流程', status: 'missing' },
      ],
    };

    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 1,
      profile: { background: [], stories: [], viewpoints: [] },
      questions: [
        {
          id: 'q_tf2',
          type: 'advance',
          text: '采购审批一般需要经过哪些部门？',
          why: '确认决策链路',
          relatedTo: '决策流程',
          targetField: '决策流程',
        },
      ],
      turnSummaries: [],
      keyPoints: [],
      outlineCoverage: [],
      targetFieldUpdates: [
        { id: 'tf_1', status: 'captured', value: '50万以内', evidenceMs: 12000 },
        { id: 'tf_2', status: 'partial', value: '需技术总监评估', evidenceMs: 18000 },
      ],
    });

    expect(snap.questions[0].targetField).toBe('决策流程');
    expect(snap.targetFields?.[0]).toEqual({
      id: 'tf_1',
      label: '预算范围',
      status: 'captured',
      value: '50万以内',
      evidenceMs: 12000,
    });
    expect(snap.targetFields?.[1].status).toBe('partial');

    const md = buildLiveSessionMarkdown(snap);
    expect(md).toContain('## 目标字段采集结果');
    expect(md).toContain('**预算范围**（已获取）：50万以内 [00:12]');
    expect(md).toContain('**决策流程**（部分提及）：需技术总监评估 [00:18]');
  });

  it('tracks currentTopic and topicFlow in chat scenario and exports markdown', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      scenario: 'chat',
      title: '产品周会讨论',
      speakers: [
        { id: 'spk_self', name: '我', role: 'self' },
        { id: 'spk_other_1', name: '张三', role: 'counterpart' },
        { id: 'spk_other_2', name: '李四', role: 'counterpart' },
      ],
    };

    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 1,
      profile: { background: [], stories: [], viewpoints: [] },
      questions: [],
      turnSummaries: [],
      keyPoints: ['确定先落地议题流转功能'],
      outlineCoverage: [],
      currentTopic: '议题流转 UI 设计',
      topicFlow: [
        {
          id: 't1',
          topic: 'Q4 核心目标对齐',
          status: 'ended',
          relevance: 'high',
          relevanceNote: '紧扣周会主线',
          startMs: 5000,
          speakers: ['我', '张三'],
        },
        {
          id: 't2',
          topic: '议题流转 UI 设计',
          status: 'active',
          relevance: 'high',
          relevanceNote: '从目标自然过渡到设计方案',
          transitionFrom: 'Q4 核心目标对齐',
          startMs: 42000,
          speakers: ['张三', '李四'],
        },
      ],
    });

    expect(snap.currentTopic).toBe('议题流转 UI 设计');
    expect(snap.topicFlow).toHaveLength(2);
    expect(snap.topicFlow?.[1].status).toBe('active');
    expect(snap.topicFlow?.[1].transitionFrom).toBe('Q4 核心目标对齐');

    const md = buildLiveSessionMarkdown(snap);
    expect(md).toContain('# 聊天讨论纪要：产品周会讨论');
    expect(md).toContain('## 议题流转与相关性');
    expect(md).toContain('**议题流转 UI 设计** [当前议题 · 高度相关]（接续自：Q4 核心目标对齐）');
  });

  it('auto-adds speakers on speaker_added and unknown speakerId in final utterance', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      scenario: 'chat',
      speakers: [{ id: 'spk_1', name: '发言人 1', role: 'counterpart' }],
    };

    snap = applyLiveEvent(snap, {
      type: 'speaker_added',
      speaker: { id: 'spk_2', name: '发言人 2', role: 'counterpart' },
    });
    // duplicate speaker_added should be ignored
    snap = applyLiveEvent(snap, {
      type: 'speaker_added',
      speaker: { id: 'spk_2', name: '发言人 2', role: 'counterpart' },
    });
    expect(snap.speakers).toHaveLength(2);
    expect(snap.speakers[1].name).toBe('发言人 2');

    // final with an unseen speakerId should also be auto-registered as fallback
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_3',
        text: '第三位发言人加入讨论',
        startMs: 3000,
        endMs: 4200,
        speakerId: 'spk_3',
        speakerSource: 'cloud',
      },
    });
    expect(snap.speakers).toHaveLength(3);
    expect(snap.speakers[2]).toEqual({
      id: 'spk_3',
      name: '发言人 3',
      role: 'counterpart',
    });
  });
});

describe('liveSession report persistence, reopen & speaker merge', () => {
  it('builds and restores analysis-report.json and raw sidecar session.json', () => {
    const snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      sessionId: 'sess_123',
      phase: 'stopped',
      scenario: 'chat',
      title: '产品复盘会',
      wavPath: '/tmp/live/recording.wav',
      elapsedMs: 120_000,
      speakers: [
        { id: 'spk_1', name: '张三', role: 'self' },
        { id: 'spk_2', name: '李四', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '我们先看第一部分数据。',
          startMs: 1000,
          endMs: 5000,
          speakerId: 'spk_1',
          speakerSource: 'cloud',
        },
        {
          id: 'u2',
          text: '好的，转化率提升了百分之十。',
          startMs: 6000,
          endMs: 12000,
          speakerId: 'spk_2',
          speakerSource: 'voiceprint',
        },
      ],
      topicFlow: [
        {
          id: 't1',
          topic: '数据复盘',
          status: 'ended',
          relevance: 'high',
          startMs: 1000,
          endMs: 60000,
          speakers: ['张三', '李四'],
        },
        {
          id: 't2',
          topic: '下周计划',
          status: 'active',
          relevance: 'high',
          transitionFrom: '数据复盘',
          startMs: 60000,
          speakers: ['张三'],
        },
      ],
      finalSummary: {
        overview: '完成了产品数据复盘并制定下周计划。',
        keyTakeaways: ['转化率提升 10%'],
        nextSteps: ['跟进新版本上线'],
      },
    };

    const doc = buildLiveAnalysisReportDoc(snap);
    expect(doc.version).toBe(1);
    expect(doc.speechAnalytics.utteranceCount).toBe(2);

    const restoredFromReport = parseAndRestoreLiveSession(
      JSON.stringify(doc),
      '/tmp/live/analysis-report.json'
    );
    expect(restoredFromReport.phase).toBe('stopped');
    expect(restoredFromReport.title).toBe('产品复盘会');
    expect(restoredFromReport.wavPath).toBe('/tmp/live/recording.wav');
    expect(restoredFromReport.outputDir).toBe('/tmp/live');
    expect(restoredFromReport.topicFlow).toHaveLength(2);
    expect(restoredFromReport.finalSummary?.overview).toContain('产品数据复盘');

    // Also test raw sidecar session.json compatibility
    const rawSidecarSession = {
      sessionId: 'sess_raw',
      scenario: 'dialogue',
      title: '原始录制',
      durationMs: 45_000,
      wavPath: '/tmp/raw/rec.wav',
      speakers: [{ id: 's1', name: '嘉宾A', role: 'counterpart' }],
      utterances: snap.utterances,
      latestInsight: {
        profile: { background: [], stories: [], viewpoints: [] },
        questions: [],
        turnSummaries: [],
        keyPoints: ['核心要点'],
        topicFlow: snap.topicFlow,
      },
      finalSummary: snap.finalSummary,
    };
    const restoredFromSidecar = parseAndRestoreLiveSession(
      JSON.stringify(rawSidecarSession),
      '/tmp/raw/session.json'
    );
    expect(restoredFromSidecar.scenario).toBe('dialogue');
    expect(restoredFromSidecar.keyPoints).toEqual(['核心要点']);
    expect(restoredFromSidecar.topicFlow).toHaveLength(2);
  });

  it('detects suspected duplicate speakers and merges them cleanly', async () => {
    const snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'stopped',
      scenario: 'chat',
      title: '多方讨论',
      speakers: [
        { id: 'spk_self', name: '我', role: 'self' },
        { id: 'spk_a', name: '发言人 2', role: 'counterpart' },
        { id: 'spk_b', name: '发言人 3', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '开场白。',
          startMs: 500,
          endMs: 2000,
          speakerId: 'spk_self',
          speakerSource: 'manual',
          voiceprintVector: [1, 0, 0],
        },
        {
          id: 'u2',
          text: '我觉得这个方案不错。',
          startMs: 3000,
          endMs: 6000,
          speakerId: 'spk_a',
          speakerSource: 'voiceprint',
          voiceprintCluster: 'v1',
          voiceprintVector: [0.1, 0.9, 0.2],
        },
        {
          id: 'u3',
          text: '我也补充一点细节。',
          startMs: 7000,
          endMs: 10000,
          speakerId: 'spk_a',
          speakerSource: 'voiceprint',
          voiceprintCluster: 'v1',
          voiceprintVector: [0.12, 0.88, 0.22],
        },
        {
          id: 'u4',
          text: '另外关于成本方面还要评估。',
          startMs: 12000,
          endMs: 16000,
          speakerId: 'spk_b',
          speakerSource: 'voiceprint',
          voiceprintVector: [0.11, 0.89, 0.21],
        },
      ],
      turnSummaries: [
        { speakerId: 'spk_b', startMs: 12000, summary: '提醒评估成本' },
      ],
      topicFlow: [
        {
          id: 'tf1',
          topic: '方案与成本',
          status: 'active',
          relevance: 'high',
          startMs: 3000,
          speakers: ['发言人 2', '发言人 3'],
        },
      ],
    };

    const pairs = findSuspectedDuplicateSpeakers(snap);
    expect(pairs.length).toBeGreaterThanOrEqual(1);
    expect(pairs[0].sourceSpeakerId).toBe('spk_b');
    expect(pairs[0].targetSpeakerId).toBe('spk_a');

    await openLiveSessionFromJsonText(
      JSON.stringify(buildLiveAnalysisReportDoc(snap)),
      '/tmp/merge/analysis-report.json'
    );
    const merged = mergeLiveSpeakers('spk_b', 'spk_a');
    expect(merged).toBe(true);

    const after = getLiveSnapshot();
    expect(after.speakers.map((s) => s.id)).toEqual(['spk_self', 'spk_a']);
    expect(after.utterances.find((u) => u.id === 'u4')?.speakerId).toBe('spk_a');
    expect(after.turnSummaries[0].speakerId).toBe('spk_a');
    expect(after.topicFlow?.[0].speakers).toEqual(['发言人 2']);

    await resetLiveSession();
  });

  it('applies speaker_analysis events while protecting manual utterances and preserving voiceprints', async () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'stopped',
      scenario: 'chat',
      title: '内容辨人测试',
      speakerAnalysisMode: 'hybrid',
      speakers: [
        { id: 'spk_1', name: '发言人 1', role: 'self' },
        { id: 'spk_2', name: '发言人 2', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '大家好，我叫林哲，请问你对这个架构怎么看？',
          startMs: 0,
          endMs: 3000,
          speakerId: 'spk_1',
          speakerSource: 'manual',
          voiceprintCluster: 'v0',
        },
        {
          id: 'u2',
          text: '谢谢邀请，我觉得稳定性最关键。',
          startMs: 3200,
          endMs: 6000,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
          voiceprintCluster: 'v1',
          voiceprintConfidence: 0.62,
          voiceprintVector: [0.2, 0.8, 0.1],
        },
      ],
    };

    snap = applyLiveEvent(snap, {
      type: 'speaker_analysis',
      mode: 'manual',
      engine: 'cloud_llm_deepseek',
      reassignments: [
        {
          utteranceId: 'u1',
          speakerId: 'spk_2',
          speakerSource: 'content',
          contentConfidence: 0.95,
          reason: '不应覆盖 manual',
        },
        {
          utteranceId: 'u2',
          speakerId: 'spk_2',
          speakerSource: 'hybrid',
          contentConfidence: 0.9,
          reason: '回应前文提问',
        },
      ],
      speakerProfiles: [
        {
          speakerId: 'spk_1',
          inferredName: '林哲',
          inferredIdentity: '主持人',
          evidence: '[00:00] 自我介绍林哲',
          confidence: 0.92,
        },
      ],
      newSpeakers: [{ id: 'spk_3', name: '发言人 3', role: 'counterpart' }],
      duplicateHints: [
        {
          sourceSpeakerId: 'spk_3',
          targetSpeakerId: 'spk_2',
          confidence: 0.84,
          reason: '观点与自述一致',
        },
      ],
      summary: '已优化 1 段归属',
    });

    expect(snap.utterances[0].speakerId).toBe('spk_1');
    expect(snap.utterances[0].speakerSource).toBe('manual');
    expect(snap.utterances[1].speakerId).toBe('spk_2');
    expect(snap.utterances[1].speakerSource).toBe('hybrid');
    expect(snap.utterances[1].voiceprintCluster).toBe('v1');
    expect(snap.utterances[1].voiceprintVector).toEqual([0.2, 0.8, 0.1]);
    expect(snap.speakers.find((s) => s.id === 'spk_1')?.inferredName).toBe('林哲');
    expect(snap.speakers.find((s) => s.id === 'spk_1')?.inferredIdentity).toBe('主持人');
    expect(snap.speakers).toHaveLength(3);

    const dups = findSuspectedDuplicateSpeakers(snap);
    expect(dups.some((d) => d.source === 'content' && d.sourceSpeakerId === 'spk_3')).toBe(true);

    // Report persistence preserves speakerAnalysisMode & contentDuplicateHints
    const doc = buildLiveAnalysisReportDoc(snap);
    const restored = parseAndRestoreLiveSession(JSON.stringify(doc), '/tmp/r/analysis-report.json');
    expect(restored.speakerAnalysisMode).toBe('hybrid');
    expect(restored.contentDuplicateHints).toHaveLength(1);

    // applyInferredSpeakerName & dismissInferredSpeakerName & mergeLiveSpeakers cleanup
    await openLiveSessionFromJsonText(JSON.stringify(doc), '/tmp/r/analysis-report.json');
    applyInferredSpeakerName('spk_1');
    expect(getLiveSnapshot().speakers.find((s) => s.id === 'spk_1')?.name).toBe('林哲');
    expect(getLiveSnapshot().speakers.find((s) => s.id === 'spk_1')?.inferredName).toBeUndefined();

    dismissInferredSpeakerName('spk_2');
    expect(mergeLiveSpeakers('spk_3', 'spk_2')).toBe(true);
    expect(getLiveSnapshot().contentDuplicateHints).toEqual([]);
    await resetLiveSession();
  });

  it('suggests content-related utterances when reassigning speakers', () => {
    const speakers = [
      { id: 'spk_host', name: '主持人', role: 'self' as const },
      { id: 'spk_guest', name: '嘉宾', role: 'counterpart' as const },
    ];
    const utterances = [
      {
        id: 'u1',
        text: '请问你们当时如何解决冷启动延迟问题？',
        startMs: 1000,
        endMs: 4000,
        speakerId: 'spk_guest',
        speakerSource: 'voiceprint' as const,
        voiceprintCluster: 'v0',
      },
      {
        id: 'u2',
        text: '另外还有一点，冷启动延迟优化后吞吐量如何？',
        startMs: 6000,
        endMs: 9000,
        speakerId: 'spk_guest',
        speakerSource: 'voiceprint' as const,
        voiceprintCluster: 'v1',
      },
    ];
    const suggestions = findSpeakerReassignSuggestions(utterances, 'u1', 'spk_host', speakers);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].utteranceId).toBe('u2');
    expect(suggestions[0].reason).toContain('内容');
  });

  it('protects hardware track utterances from speaker_analysis, sorts out-of-order finals, and skips distinct physical mics in duplicate detection', async () => {
    await resetLiveSession();
    let snap: ReturnType<typeof createInitialLiveSnapshot> = {
      ...createInitialLiveSnapshot(),
      speakers: [
        { id: 'spk_self', name: '我', role: 'self' as const, trackChannelIndex: 0, trackLabel: 'Mic 1' },
        { id: 'spk_other', name: '嘉宾', role: 'counterpart' as const, trackChannelIndex: 1, trackLabel: 'Mic 2' },
      ],
      captureMode: 'multitrack' as const,
    };

    // Out-of-order parallel track finals should be sorted by startMs
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_2',
        text: '后发先至的发言',
        startMs: 3000,
        endMs: 5000,
        speakerId: 'spk_other',
        speakerSource: 'track',
      },
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_1',
        text: '先说但后定稿的发言',
        startMs: 1000,
        endMs: 2500,
        speakerId: 'spk_self',
        speakerSource: 'track',
      },
    });
    expect(snap.utterances.map((u) => u.id)).toEqual(['u_1', 'u_2']);

    // speaker_analysis must never overwrite track utterances
    snap = applyLiveEvent(snap, {
      type: 'speaker_analysis',
      mode: 'manual',
      engine: 'cloud_llm',
      reassignments: [
        {
          utteranceId: 'u_1',
          speakerId: 'spk_other',
          speakerSource: 'content',
          contentConfidence: 0.99,
          reason: '测试误改',
        },
      ],
      speakerProfiles: [],
      duplicateHints: [],
    });
    expect(snap.utterances[0].speakerId).toBe('spk_self');
    expect(snap.utterances[0].speakerSource).toBe('track');

    // Distinct physical mics should not be flagged as duplicate speakers even if names match
    const dupCheckSnap = {
      ...snap,
      speakers: [
        { id: 'spk_self', name: '同名', role: 'counterpart' as const, trackChannelIndex: 0 },
        { id: 'spk_other', name: '同名', role: 'counterpart' as const, trackChannelIndex: 1 },
      ],
    };
    expect(findSuspectedDuplicateSpeakers(dupCheckSnap)).toEqual([]);

    // Reassign suggestions must skip track utterances
    expect(
      findSpeakerReassignSuggestions(snap.utterances, 'u_1', 'spk_other', snap.speakers)
    ).toEqual([]);
  });

  it('tracks stopping_progress audioSavedOnStop and restores legacy/compressed audioFormat correctly', () => {
    let snap = createInitialLiveSnapshot();
    snap = applyLiveEvent(snap, {
      type: 'ready',
      asrEngine: 'local_sensevoice',
      audioFormat: 'm4a',
      wavPath: '/tmp/live/recording.m4a',
      outputDir: '/tmp/live',
    });
    expect(snap.audioFormat).toBe('m4a');

    snap = { ...snap, phase: 'stopping', audioSavedOnStop: false };
    snap = applyLiveEvent(snap, {
      type: 'stopping_progress',
      stage: 'asr',
      message: '录音已保存，正在收尾语音转写…',
      audioFormat: 'm4a',
      wavPath: '/tmp/live/recording.m4a',
    });
    expect(snap.audioSavedOnStop).toBe(true);
    expect(snap.stoppingMessage).toContain('录音已保存');

    snap = applyLiveEvent(snap, {
      type: 'stopped',
      audioFormat: 'm4a',
      wavPath: '/tmp/live/recording.m4a',
      sessionJsonPath: '/tmp/live/session.json',
      durationMs: 12000,
    });
    expect(snap.phase).toBe('stopped');
    expect(snap.stoppingMessage).toBeNull();

    // Legacy analysis-report.json without audioFormat should infer 'wav' from .wav path
    const legacyDoc = {
      version: 1,
      savedAt: Date.now(),
      snapshot: {
        ...snap,
        audioFormat: undefined,
        wavPath: '/tmp/legacy/recording.wav',
      },
    };
    const restoredLegacy = parseAndRestoreLiveSession(
      JSON.stringify(legacyDoc),
      '/tmp/legacy/analysis-report.json'
    );
    expect(restoredLegacy.audioFormat).toBe('wav');

    const mp3Session = {
      sessionId: 'sess_mp3',
      scenario: 'chat',
      title: 'MP3 测试',
      durationMs: 5000,
      wavPath: '/tmp/mp3/recording.mp3',
      speakers: [],
      utterances: [],
    };
    const restoredMp3 = parseAndRestoreLiveSession(
      JSON.stringify(mp3Session),
      '/tmp/mp3/session.json'
    );
    expect(restoredMp3.audioFormat).toBe('mp3');
  });

  it('preserves chat presetSpeakerNames across report/session restore and supports batchAddAndAssignLiveSpeaker', async () => {
    const chatSession = {
      sessionId: 'sess_chat_preset',
      scenario: 'chat',
      title: '三人脑暴',
      prep: {
        scenario: 'chat',
        title: '三人脑暴',
        topic: 'Q4 规划',
        goals: '',
        counterpartName: '',
        counterpartBackground: '',
        selfName: '',
        speakerCount: 0,
        firstSpeakerId: 'spk_1',
        chatParticipantMode: 'open',
        presetSpeakerNames: ['产品小张', '研发老王', '设计小李'],
        asrEngine: 'auto',
        outline: [],
      },
      speakers: [{ id: 'spk_1', name: '发言人 1', role: 'counterpart' }],
      utterances: [
        {
          id: 'u1',
          text: '我们先看需求排期',
          startMs: 1000,
          endMs: 3000,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u2',
          text: '这部分我来跟进',
          startMs: 3200,
          endMs: 5000,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
        },
      ],
    };

    const restored = await openLiveSessionFromJsonText(
      JSON.stringify(chatSession),
      '/tmp/chat/session.json'
    );
    expect(restored.prep?.presetSpeakerNames).toEqual(['产品小张', '研发老王', '设计小李']);

    const added = batchAddAndAssignLiveSpeaker(['u1', 'u2'], '产品小张', 'counterpart', true);
    expect(added.name).toBe('产品小张');
    const after = getLiveSnapshot();
    expect(after.speakers.some((s) => s.id === added.id && s.name === '产品小张')).toBe(true);
    expect(after.utterances.every((u) => u.speakerId === added.id && u.speakerSource === 'manual')).toBe(
      true
    );

    const doc = buildLiveAnalysisReportDoc(after);
    const restoredReport = parseAndRestoreLiveSession(
      JSON.stringify(doc),
      '/tmp/chat/analysis-report.json'
    );
    expect(restoredReport.prep?.presetSpeakerNames).toEqual(['产品小张', '研发老王', '设计小李']);
    await resetLiveSession();
  });

  it('applies insight logicMap, restores aiLogicMap from report/session, and remaps speakerId on merge', async () => {
    const sampleLogicMap = {
      rootTopic: 'AI 协同播客',
      engine: 'live_insight',
      nodes: [
        {
          id: 'n1',
          parentId: 'root',
          kind: 'viewpoint' as const,
          relation: 'viewpoint' as const,
          headline: '实时逻辑导图提升控场',
          summary: '边录边画逻辑脉络帮助主持人及时追问',
          evidenceMs: 2000,
          speakerId: 'spk_dup',
        },
      ],
      edges: [],
    };

    const initial = createInitialLiveSnapshot();
    const afterInsight = applyLiveEvent(initial, {
      type: 'insight',
      seq: 1,
      profile: { background: [], stories: [], viewpoints: [] },
      questions: [],
      turnSummaries: [],
      keyPoints: [],
      outlineCoverage: [],
      logicMap: sampleLogicMap,
    });
    expect(afterInsight.aiLogicMap?.rootTopic).toBe('AI 协同播客');
    expect(afterInsight.aiLogicMap?.nodes).toHaveLength(1);

    const reportDoc = buildLiveAnalysisReportDoc(afterInsight);
    const restoredFromReport = parseAndRestoreLiveSession(
      JSON.stringify(reportDoc),
      '/tmp/ai/analysis-report.json'
    );
    expect(restoredFromReport.aiLogicMap?.nodes[0]?.headline).toBe('实时逻辑导图提升控场');

    const sessionDoc = {
      sessionId: 'sess_ai_lm',
      scenario: 'interview',
      title: 'AI 协同播客',
      durationMs: 6000,
      speakers: [
        { id: 'spk_main', name: '嘉宾A', role: 'counterpart' },
        { id: 'spk_dup', name: '嘉宾B', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '实时导图很有帮助',
          startMs: 2000,
          endMs: 4000,
          speakerId: 'spk_dup',
          speakerSource: 'voiceprint',
        },
      ],
      latestInsight: {
        logicMap: sampleLogicMap,
      },
    };
    const restoredSession = await openLiveSessionFromJsonText(
      JSON.stringify(sessionDoc),
      '/tmp/ai/session.json'
    );
    expect(restoredSession.aiLogicMap?.nodes[0]?.speakerId).toBe('spk_dup');

    mergeLiveSpeakers('spk_dup', 'spk_main');
    const merged = getLiveSnapshot();
    expect(merged.aiLogicMap?.nodes[0]?.speakerId).toBe('spk_main');
    await resetLiveSession();
  });

  it('stores chat profile quotes via insight event, updates speakerId on merge, and exports markdown', async () => {
    const sessionDoc = {
      sessionId: 'sess_chat_quotes',
      scenario: 'chat',
      title: '产品闲聊收集箱',
      durationMs: 12000,
      speakers: [
        { id: 'spk_a', name: '小王', role: 'counterpart' },
        { id: 'spk_b', name: '老李', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '好产品不是堆功能，而是帮用户少做决定。',
          startMs: 2000,
          endMs: 5000,
          speakerId: 'spk_b',
          speakerSource: 'manual',
        },
      ],
      latestInsight: {
        profile: {
          background: [],
          stories: [{ title: '重构经历', gist: '砍掉一半设置项后留存提升', evidenceMs: 1500, speakerId: 'spk_b' }],
          viewpoints: [{ claim: '克制比堆砌更重要', support: '降低认知负担', evidenceMs: 2500, speakerId: 'spk_b' }],
          quotes: [
            {
              text: '好产品不是堆功能，而是帮用户少做决定。',
              context: '产品设计原则',
              evidenceMs: 2000,
              speakerId: 'spk_b',
            },
          ],
        },
      },
    };

    const restored = await openLiveSessionFromJsonText(
      JSON.stringify(sessionDoc),
      '/tmp/chat/quotes-session.json'
    );
    expect(restored.profile.quotes).toHaveLength(1);
    expect(restored.profile.quotes?.[0]?.text).toBe('好产品不是堆功能，而是帮用户少做决定。');

    const updated = applyLiveEvent(restored, {
      type: 'insight',
      seq: 2,
      profile: {
        background: [],
        stories: restored.profile.stories,
        viewpoints: restored.profile.viewpoints,
        quotes: [
          ...(restored.profile.quotes ?? []),
          {
            text: '先把一条路走通，再谈生态。',
            evidenceMs: 6000,
            speakerId: 'spk_b',
          },
        ],
      },
      questions: [],
      turnSummaries: [],
      keyPoints: [],
      outlineCoverage: [],
    });
    expect(updated.profile.quotes).toHaveLength(2);

    const md = buildLiveSessionMarkdown(updated);
    expect(md).toContain('### 精彩金句');
    expect(md).toContain('「好产品不是堆功能，而是帮用户少做决定。」（产品设计原则）');

    mergeLiveSpeakers('spk_b', 'spk_a');
    const merged = getLiveSnapshot();
    expect(merged.profile.quotes?.[0]?.speakerId).toBe('spk_a');
    await resetLiveSession();
  });

  it('supports pinning speaker in chat mode, isolating splitSuggestion blocks, and applying/dismissing split suggestions', async () => {
    const chatSession = {
      sessionId: 'sess_chat_pin',
      scenario: 'chat',
      title: '固定发言人测试',
      speakers: [{ id: 'spk_1', name: '小王', role: 'self' }],
      utterances: [
        {
          id: 'u1',
          text: '我们先对齐一下进度',
          startMs: 1000,
          endMs: 3000,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
        },
        {
          id: 'u2',
          text: '我这边补充一个风险点',
          startMs: 3200,
          endMs: 6000,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
          splitSuggestion: {
            suggestedSpeakerName: '小李',
            isNewSpeaker: true,
            voiceprintDistance: 0.48,
            voiceprintSimilarity: 0.58,
            reason: '与固定发言人声纹差异过大（相似度 58%），建议分离为「小李」',
          },
        },
        {
          id: 'u3',
          text: '还有另一个问题也要看',
          startMs: 6200,
          endMs: 8500,
          speakerId: 'spk_1',
          speakerSource: 'voiceprint',
          splitSuggestion: {
            suggestedSpeakerName: '发言人 2',
            isNewSpeaker: true,
            voiceprintDistance: 0.45,
            voiceprintSimilarity: 0.61,
            reason: '与固定发言人声纹差异过大（相似度 61%），建议分离为「发言人 2」',
          },
        },
      ],
    };

    await openLiveSessionFromJsonText(JSON.stringify(chatSession), '/tmp/chat-pin/session.json');
    setLivePinnedSpeaker('spk_1');
    expect(getLiveSnapshot().pinnedSpeakerId).toBe('spk_1');

    const blocks = aggregateLiveUtterances(getLiveSnapshot().utterances);
    expect(blocks).toHaveLength(3);
    expect(blocks[1].splitSuggestion?.suggestedSpeakerName).toBe('小李');

    const applied = applySplitSpeakerSuggestion('u2');
    expect(applied?.speakerName).toBe('小李');
    const afterApply = getLiveSnapshot();
    const u2After = afterApply.utterances.find((u) => u.id === 'u2');
    expect(u2After?.speakerId).toBe(applied?.speakerId);
    expect(u2After?.splitSuggestion).toBeUndefined();

    dismissSplitSpeakerSuggestion('u3');
    const u3After = getLiveSnapshot().utterances.find((u) => u.id === 'u3');
    expect(u3After?.speakerId).toBe('spk_1');
    expect(u3After?.speakerSource).toBe('manual');
    expect(u3After?.splitSuggestion).toBeUndefined();

    setLivePinnedSpeaker(null);
    expect(getLiveSnapshot().pinnedSpeakerId).toBeNull();
    await resetLiveSession();
  });

  it('supports adding, updating, and removing speakers while reassigning utterances', async () => {
    const {
      openLiveSessionFromJsonText,
      addLiveSpeaker,
      setLiveMaxSpeakers,
      updateLiveSpeaker,
      removeLiveSpeaker,
      getLiveSnapshot,
      resetLiveSession,
    } = await import('../engine/liveSessionStore');

    const sessionData = {
      id: 'live_spk_crud',
      phase: 'stopped',
      scenario: 'chat',
      title: '发言人管理测试',
      elapsedMs: 10000,
      speakers: [
        { id: 'spk_1', name: '主持人', role: 'self' },
        { id: 'spk_2', name: '嘉宾A', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '欢迎来到节目',
          startMs: 0,
          endMs: 2000,
          speakerId: 'spk_1',
          speakerSource: 'manual',
        },
        {
          id: 'u2',
          text: '谢谢邀请',
          startMs: 2500,
          endMs: 4000,
          speakerId: 'spk_2',
          speakerSource: 'manual',
        },
      ],
    };

    await openLiveSessionFromJsonText(JSON.stringify(sessionData), '/tmp/spk-crud/session.json');

    const added = addLiveSpeaker('嘉宾B', 'counterpart');
    expect(added).not.toBeNull();
    expect(getLiveSnapshot().speakers).toHaveLength(3);
    expect(added!.name).toBe('嘉宾B');

    setLiveMaxSpeakers(3);
    expect(getLiveSnapshot().maxSpeakers).toBe(3);
    expect(addLiveSpeaker('嘉宾C', 'counterpart')).toBeNull();
    setLiveMaxSpeakers(null);

    const updated = updateLiveSpeaker(added!.id, { name: '张总', role: 'self' });
    expect(updated).toBe(true);
    const foundUpdated = getLiveSnapshot().speakers.find((s) => s.id === added!.id);
    expect(foundUpdated?.name).toBe('张总');
    expect(foundUpdated?.role).toBe('self');

    expect(removeLiveSpeaker('spk_2', 'spk_1')).toBe(true);
    expect(getLiveSnapshot().speakers.map((s) => s.id)).toEqual(['spk_1', added!.id]);
    expect(getLiveSnapshot().utterances.find((u) => u.id === 'u2')?.speakerId).toBe('spk_1');

    expect(removeLiveSpeaker(added!.id, 'spk_1')).toBe(true);
    expect(getLiveSnapshot().speakers).toHaveLength(1);
    expect(removeLiveSpeaker('spk_1')).toBe(false);

    await resetLiveSession();
  });

  it('syncs speaker names in keyPoints across global speaker rename, update, merge, remove, and track mapping changes', async () => {
    const sessionData = {
      snapshot: {
        ...createInitialLiveSnapshot(),
        sessionId: 'sess_keypoints_sync',
        scenario: 'interview',
        title: '全场要点发言人同步测试',
        speakers: [
          { id: 'spk_1', name: '发言人 1', role: 'self' },
          { id: 'spk_2', name: '嘉宾A', role: 'counterpart' },
          { id: 'spk_10', name: '发言人 10', role: 'counterpart' },
        ],
        utterances: [
          {
            id: 'u1',
            text: '我们先讨论架构。',
            startMs: 0,
            endMs: 1000,
            speakerId: 'spk_1',
            speakerSource: 'manual',
          },
        ],
        keyPoints: [
          '发言人 1 提出先做核心模块拆分',
          '嘉宾A认为需要补充自动化测试',
          '发言人 10 补充了上线时间节点',
        ],
      },
    };

    await openLiveSessionFromJsonText(
      JSON.stringify(sessionData),
      '/tmp/keypoints-sync/session.json'
    );

    // 1. renameLiveSpeaker：发言人 1 -> 李明（不应误伤 发言人 10）
    renameLiveSpeaker('spk_1', '李明');
    expect(getLiveSnapshot().keyPoints).toEqual([
      '李明 提出先做核心模块拆分',
      '嘉宾A认为需要补充自动化测试',
      '发言人 10 补充了上线时间节点',
    ]);

    // 2. updateLiveSpeaker：嘉宾A -> 王总
    updateLiveSpeaker('spk_2', { name: '王总' });
    expect(getLiveSnapshot().keyPoints).toEqual([
      '李明 提出先做核心模块拆分',
      '王总认为需要补充自动化测试',
      '发言人 10 补充了上线时间节点',
    ]);

    // 3. mergeLiveSpeakers：发言人 10 合并到 王总
    mergeLiveSpeakers('spk_10', 'spk_2');
    expect(getLiveSnapshot().keyPoints).toEqual([
      '李明 提出先做核心模块拆分',
      '王总认为需要补充自动化测试',
      '王总 补充了上线时间节点',
    ]);

    // 4. updateLiveTrackMappings：李明 -> 陈默
    updateLiveTrackMappings([
      {
        channelIndex: 0,
        channelLabel: '轨道 1',
        speakerId: 'spk_1',
        speakerName: '陈默',
        role: 'self',
        enabled: true,
      },
    ]);
    expect(getLiveSnapshot().keyPoints).toEqual([
      '陈默 提出先做核心模块拆分',
      '王总认为需要补充自动化测试',
      '王总 补充了上线时间节点',
    ]);

    // 5. removeLiveSpeaker：移除 王总 并重分配给 陈默
    removeLiveSpeaker('spk_2', 'spk_1');
    expect(getLiveSnapshot().keyPoints).toEqual([
      '陈默 提出先做核心模块拆分',
      '陈默认为需要补充自动化测试',
      '陈默 补充了上线时间节点',
    ]);

    await resetLiveSession();
  });

  it('protects named speakers from being suggested or merged into other speakers', () => {
    expect(isLiveSpeakerNamed({ name: '发言人 1' })).toBe(false);
    expect(isLiveSpeakerNamed({ name: '嘉宾2' })).toBe(false);
    expect(isLiveSpeakerNamed({ name: '主持人' })).toBe(false);
    expect(isLiveSpeakerNamed({ name: '我' })).toBe(false);
    expect(isLiveSpeakerNamed({ name: '林哲' })).toBe(true);
    expect(isLiveSpeakerNamed({ name: '产品小张' })).toBe(true);

    // 1. 已命名发言人（即使发言更少且为 counterpart）不会作为 source 合并到未命名发言人（即使其为 self 且发言更多）
    const namedVsUnnamedSnap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'stopped',
      scenario: 'chat',
      speakers: [
        { id: 'spk_unnamed', name: '发言人 2', role: 'self' },
        { id: 'spk_named', name: '林哲', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u1',
          text: '第一句',
          startMs: 0,
          endMs: 1000,
          speakerId: 'spk_unnamed',
          speakerSource: 'voiceprint',
          voiceprintCluster: 'v1',
          voiceprintVector: [0.1, 0.9, 0.2],
        },
        {
          id: 'u2',
          text: '第二句',
          startMs: 1500,
          endMs: 2500,
          speakerId: 'spk_unnamed',
          speakerSource: 'voiceprint',
          voiceprintCluster: 'v1',
          voiceprintVector: [0.11, 0.89, 0.21],
        },
        {
          id: 'u3',
          text: '第三句',
          startMs: 3000,
          endMs: 4000,
          speakerId: 'spk_named',
          speakerSource: 'manual',
          voiceprintCluster: 'v1',
          voiceprintVector: [0.12, 0.88, 0.22],
        },
      ],
    };

    const pairs1 = findSuspectedDuplicateSpeakers(namedVsUnnamedSnap);
    expect(pairs1).toHaveLength(1);
    expect(pairs1[0].sourceSpeakerId).toBe('spk_unnamed');
    expect(pairs1[0].targetSpeakerId).toBe('spk_named');

    // 2. 两位都已明确命名且名称不同时，即使声纹或内容高度相似，也不推荐互相合并
    const twoNamedSnap: LiveSessionSnapshot = {
      ...namedVsUnnamedSnap,
      speakers: [
        { id: 'spk_a', name: '林哲', role: 'self' },
        { id: 'spk_b', name: '陈默', role: 'counterpart' },
      ],
      utterances: namedVsUnnamedSnap.utterances.map((u) => ({
        ...u,
        speakerId: u.speakerId === 'spk_unnamed' ? 'spk_a' : 'spk_b',
      })),
    };
    expect(findSuspectedDuplicateSpeakers(twoNamedSnap)).toEqual([]);
  });

  it('switches live backend AI service and persists routing choice', () => {
    const resGemini = updateLiveLlmService('gemini');
    expect(resGemini.ok).toBe(true);
    expect(resGemini.provider).toBe('gemini');
    expect(resGemini.isLocalOnly).toBe(false);

    const resLocal = updateLiveLlmService('local_only');
    expect(resLocal.ok).toBe(true);
    expect(resLocal.provider).toBe('local_only');
    expect(resLocal.isLocalOnly).toBe(true);

    // 还原默认配置
    updateLiveLlmService('deepseek');

    const resXfyun = switchLiveAsrEngine('xfyun');
    expect(resXfyun.ok).toBe(true);
    expect(resXfyun.asrEngine).toBe('xfyun');

    const resHybridVolc = switchLiveAsrEngine('hybrid', 'volcengine_doubao');
    expect(resHybridVolc.ok).toBe(true);
    expect(resHybridVolc.asrEngine).toBe('hybrid');
    expect(resHybridVolc.cloudRefineProvider).toBe('volcengine_doubao');

    const resLocalOnly = switchLiveAsrEngine('local');
    expect(resLocalOnly.ok).toBe(true);
    expect(resLocalOnly.asrEngine).toBe('local');
  });

  it('returns distinct capability matrices for dialogue, chat, listen, and diary scenarios', () => {
    const dialogueCaps = getLiveScenarioCapabilities('dialogue');
    expect(dialogueCaps.label).toBe('播客模式');
    expect(dialogueCaps.supportsPlanningLink).toBe(true);
    expect(dialogueCaps.allowAddSpeakerInLive).toBe(false);
    expect(dialogueCaps.showLeftQuestionPanel).toBe(false);
    expect(dialogueCaps.supportsEditAssist).toBe(true);
    expect(dialogueCaps.centerTabs.map((t) => t.key)).toEqual([
      'workspace',
      'content',
      'logic',
      'analytics',
    ]);

    const chatCaps = getLiveScenarioCapabilities('chat');
    expect(chatCaps.label).toBe('讨论模式');
    expect(chatCaps.allowAddSpeakerInLive).toBe(true);
    expect(chatCaps.supportsAiParticipantRole).toBe(true);
    expect(chatCaps.supportsEditAssist).toBe(false);
    expect(chatCaps.centerTabs.map((t) => t.key)).toEqual(['workspace', 'content', 'logic']);

    const listenSoloCaps = getLiveScenarioCapabilities('listen', { captureAudience: false });
    expect(listenSoloCaps.isSingleSpeaker).toBe(true);
    expect(listenSoloCaps.supportsSpeakerAnalysis).toBe(false);
    expect(listenSoloCaps.centerTabs.map((t) => t.key)).toEqual(['workspace', 'content']);

    const diaryCaps = getLiveScenarioCapabilities('diary');
    expect(diaryCaps.isSingleSpeaker).toBe(true);
    expect(diaryCaps.showLeftSpeakerCard).toBe(false);
    expect(diaryCaps.showLeftQuestionPanel).toBe(false);
    expect(diaryCaps.centerTabs.map((t) => t.key)).toEqual(['workspace', 'content']);
  });

  it('reads and dismisses recoverable crash session checkpoint', async () => {
    const storeMap = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storeMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storeMap.set(k, v);
          },
          removeItem: (k: string) => {
            storeMap.delete(k);
          },
        },
      },
    });
    try {
      const {
        getRecoverableCrashSession,
        dismissRecoverableCrashSession,
      } = await import('../engine/liveSessionStore');

      dismissRecoverableCrashSession();
      expect(getRecoverableCrashSession()).toBeNull();

      storeMap.set(
        'voxtrim_active_live_session_v1',
        JSON.stringify({
          sessionId: 'live_crash_1',
          title: '异常中断测试录制',
          scenario: 'dialogue',
          outputDir: '/tmp/live_crash_1',
          sessionJsonPath: '/tmp/live_crash_1/session.json',
          wavPath: '/tmp/live_crash_1/recording.wav',
          elapsedMs: 12000,
          utteranceCount: 5,
          updatedAt: 1700000000000,
        })
      );

      const rec = getRecoverableCrashSession();
      expect(rec).not.toBeNull();
      expect(rec!.sessionId).toBe('live_crash_1');
      expect(rec!.title).toBe('异常中断测试录制');
      expect(rec!.utteranceCount).toBe(5);
      expect(rec!.sessionJsonPath).toBe('/tmp/live_crash_1/session.json');

      dismissRecoverableCrashSession();
      expect(getRecoverableCrashSession()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: prevWindow,
      });
    }
  });

  it('tracks question evidenceMs (with fallback) and exports timestamps in markdown', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'recording',
      scenario: 'interview',
      title: '时点标记测试',
      speakers: [
        { id: 'spk_self', name: '主持人', role: 'self' },
        { id: 'spk_other_1', name: '嘉宾', role: 'counterpart' },
      ],
      utterances: [
        {
          id: 'u_1',
          text: '我们去年决定全面转向端侧语音模型。',
          startMs: 65000,
          endMs: 70000,
          speakerId: 'spk_other_1',
          speakerSource: 'track',
        },
      ],
    };

    snap = applyLiveEvent(snap, {
      type: 'insight',
      seq: 1,
      profile: { background: [], stories: [], viewpoints: [] },
      questions: [
        {
          id: 'q_explicit',
          type: 'deepen',
          text: '转向端侧时遇到的最大瓶颈是什么？',
          why: '挖难点',
          relatedTo: '端侧语音模型',
          evidenceMs: 65200,
        },
        {
          id: 'q_fallback',
          type: 'follow_up',
          text: '团队当时有多少人支持这个决定？',
          why: '补全背景',
          relatedTo: '团队规模',
        },
      ],
      turnSummaries: [],
      keyPoints: [],
      outlineCoverage: [],
      basedOnUtteranceId: 'u_1',
      generatedAt: 1000,
    });

    expect(snap.questions[0].evidenceMs).toBe(65200);
    expect(snap.questions[1].evidenceMs).toBe(65000);

    // 标记第一条已问，导出 Markdown 应包含 [01:05] 时点
    snap = {
      ...snap,
      questions: snap.questions.map((q) =>
        q.id === 'q_explicit' ? { ...q, status: 'adopted' } : q
      ),
    };
    const md = buildLiveSessionMarkdown(snap);
    expect(md).toContain('[01:05] 转向端侧时遇到的最大瓶颈是什么？');
  });

  it('supports concurrent multitrack partials without overwriting or clearing other tracks', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'recording',
      scenario: 'dialogue',
      captureMode: 'multitrack',
      speakers: [
        { id: 'spk_0', name: '主持人', role: 'self', trackChannelIndex: 0 },
        { id: 'spk_1', name: '嘉宾A', role: 'counterpart', trackChannelIndex: 1 },
      ],
      trackMappings: [
        { channelIndex: 0, channelLabel: 'Mic 1', enabled: true, speakerId: 'spk_0', speakerName: '主持人', role: 'self' },
        { channelIndex: 1, channelLabel: 'Mic 2', enabled: true, speakerId: 'spk_1', speakerName: '嘉宾A', role: 'counterpart' },
      ],
    };

    // 轨 1 先开口，轨 0 同时开口 -> 两个文本框同时录入
    snap = applyLiveEvent(snap, {
      type: 'partial',
      text: '我觉得这个方案',
      startMs: 10000,
      endMs: 11200,
      speakerId: 'spk_1',
      trackChannelIndex: 1,
    });
    snap = applyLiveEvent(snap, {
      type: 'partial',
      text: '我补充一个前提',
      startMs: 10500,
      endMs: 11400,
      speakerId: 'spk_0',
      trackChannelIndex: 0,
    });

    expect(snap.partials).toHaveLength(2);
    expect(snap.partials![0].trackChannelIndex).toBe(0);
    expect(snap.partials![0].text).toBe('我补充一个前提');
    expect(snap.partials![1].trackChannelIndex).toBe(1);
    expect(snap.partials![1].text).toBe('我觉得这个方案');

    // 轨 0 定稿：仅清空轨 0，轨 1 继续录入
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: {
        id: 'u_mt_1',
        text: '我补充一个前提条件。',
        startMs: 10500,
        endMs: 12000,
        speakerId: 'spk_0',
        speakerSource: 'track',
        trackChannelIndex: 0,
      },
    });
    expect(snap.partials).toHaveLength(1);
    expect(snap.partials![0].trackChannelIndex).toBe(1);
    expect(snap.partials![0].text).toBe('我觉得这个方案');
    expect(snap.partial?.trackChannelIndex).toBe(1);

    // 收到轨 1 空文本清轨信号 -> 清空轨 1
    snap = applyLiveEvent(snap, {
      type: 'partial',
      text: '',
      startMs: 12500,
      endMs: 12500,
      speakerId: 'spk_1',
      trackChannelIndex: 1,
    });
    expect(snap.partials).toHaveLength(0);
    expect(snap.partial).toBeNull();
  });
});

describe('resolveLiveStartFolderPayload', () => {
  it('returns empty payload when linkedFolderDir is empty or whitespace', () => {
    expect(resolveLiveStartFolderPayload()).toEqual({});
    expect(resolveLiveStartFolderPayload('   ', false)).toEqual({});
    expect(resolveLiveStartFolderPayload('   ', true)).toEqual({});
  });

  it('returns baseOutputDir by default so a timestamped subfolder is created inside linked folder', () => {
    expect(resolveLiveStartFolderPayload(' /Users/nemo/Podcasts/ShowA ', false)).toEqual({
      baseOutputDir: '/Users/nemo/Podcasts/ShowA',
    });
    expect(resolveLiveStartFolderPayload('/Users/nemo/Podcasts/ShowA')).toEqual({
      baseOutputDir: '/Users/nemo/Podcasts/ShowA',
    });
  });

  it('returns outputDir directly when linkedFolderUseDirect is true', () => {
    expect(resolveLiveStartFolderPayload(' /Users/nemo/Podcasts/Ep12 ', true)).toEqual({
      outputDir: '/Users/nemo/Podcasts/Ep12',
    });
  });
});
