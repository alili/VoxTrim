import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildTrackAudioFileName,
  buildTrackWavFileName,
  buildUtteranceRenderSegments,
  detectFillersInUtterance,
  expandRetakeSuggestionScope,
  findRetakeCueInText,
  isLiveEditAssistSupported,
  summarizeLiveEditStats,
} from '../engine/liveEditAssistant';
import { buildLiveSessionMarkdown } from '../engine/liveMinutesExporter';
import {
  addManualCutSuggestion,
  applyLiveEvent,
  buildLiveAnalysisReportDoc,
  createInitialLiveSnapshot,
  expandLiveGoldenQuote,
  getLiveSnapshot,
  markLiveGoldenQuote,
  openLiveSessionFromJsonText,
  parseAndRestoreLiveSession,
  resetLiveSession,
  setLiveEditSuggestionStatus,
  updateLiveGoldenQuote,
} from '../engine/liveSessionStore';
import {
  buildPodcastProjectFromLiveSession,
  buildTrackInputsFromLiveSession,
} from '../engine/liveToProjectBuilder';
import type { LiveSessionSnapshot, LiveUtterance } from '../types/liveSession';
import type { SpeakerTrack } from '../types/podcast';

function makeUtterance(
  overrides: Partial<LiveUtterance> & { id: string; text: string }
): LiveUtterance {
  return {
    speakerId: 'sp_1',
    speakerSource: 'track',
    startMs: 0,
    endMs: 2000,
    ...overrides,
  };
}

describe('liveEditAssistant & golden quotes & multitrack import', () => {
  beforeEach(() => {
    resetLiveSession();
  });

  it('builds sanitized sequential multitrack audio filenames for m4a, mp3, and wav', () => {
    expect(buildTrackWavFileName(0, '主播 / A', 'CH1: Mic', 0)).toBe('01_主播_A_CH1_Mic.wav');
    expect(buildTrackWavFileName(1, '', '', 1)).toBe('02_发言人2_Ch2.wav');
    expect(buildTrackAudioFileName(0, '主播 / A', 'CH1: Mic', 0, 'm4a')).toBe('01_主播_A_CH1_Mic.m4a');
    expect(buildTrackAudioFileName(1, '', '', 1, 'mp3')).toBe('02_发言人2_Ch2.mp3');
  });

  it('detects fillers and stutters while protecting semantic words and sentence-final 啊', () => {
    const utt = makeUtterance({
      id: 'u1',
      startMs: 1000,
      endMs: 6000,
      text: '嗯，然后就是说这个那个方案其实我我我之前慢慢研究过啊。',
    });

    const detected = detectFillersInUtterance(utt, ['对对对']);
    const words = detected.map((d) => d.word);

    expect(words).toContain('嗯');
    expect(words).toContain('就是说');
    expect(detected.some((d) => d.kind === 'stutter' && d.word === '我我')).toBe(true);
    // 保护规则：那个+名词短语、正常叠词「慢慢」、句末语气词「啊」不应误判
    expect(words).not.toContain('那个');
    expect(words).not.toContain('慢慢');
    expect(words).not.toContain('啊');

    const customUtt = makeUtterance({
      id: 'u2',
      text: '对对对，我觉得可以',
    });
    const customDetected = detectFillersInUtterance(customUtt, ['对对对']);
    expect(customDetected.some((d) => d.word === '对对对')).toBe(true);
  });

  it('recognizes retake cues and ignores negative or interrogative contexts', () => {
    expect(findRetakeCueInText('重说一下，今天我们来聊AI')).toMatchObject({
      triggerWord: '重说',
      triggerStart: 0,
    });
    expect(findRetakeCueInText('重来')).toMatchObject({
      triggerWord: '重来',
      triggerStart: 0,
      triggerEnd: 2,
    });
    expect(findRetakeCueInText('不用重说，就这样吧')).toBeNull();
    expect(findRetakeCueInText('这段要不要重录？')).toBeNull();
  });

  it('auto-cuts preceding same-speaker utterances on standalone retake and respects speaker isolation + scope shrink', () => {
    let snap: LiveSessionSnapshot = {
      ...createInitialLiveSnapshot(),
      phase: 'starting',
      speakers: [
        { id: 'sp_1', name: '主播A', role: 'self' },
        { id: 'sp_2', name: '嘉宾B', role: 'counterpart' },
      ],
    };
    snap = applyLiveEvent(snap, {
      type: 'ready',
      asrEngine: 'local_sensevoice',
      wavPath: '/tmp/sess_1/recording.wav',
      outputDir: '/tmp/sess_1',
      trackFiles: [
        {
          channelIndex: 0,
          channelLabel: 'CH1',
          speakerId: 'sp_1',
          speakerName: '主播A',
          fileName: '01_主播A_CH1.wav',
          filePath: '/tmp/sess_1/tracks/01_主播A_CH1.wav',
          sampleRate: 48000,
          bitDepth: 16,
          channels: 1,
          recorder: 'native',
          status: 'recording',
        },
        {
          channelIndex: 1,
          channelLabel: 'CH2',
          speakerId: 'sp_2',
          speakerName: '嘉宾B',
          fileName: '02_嘉宾B_CH2.wav',
          filePath: '/tmp/sess_1/tracks/02_嘉宾B_CH2.wav',
          sampleRate: 48000,
          bitDepth: 16,
          channels: 1,
          recorder: 'native',
          status: 'recording',
        },
      ],
    });

    // 主播A 连续说两句，中间穿插嘉宾B 的一句
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_a1',
        speakerId: 'sp_1',
        trackChannelIndex: 0,
        startMs: 1000,
        endMs: 3000,
        text: '大家好欢迎收听第十二期',
      }),
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_b1',
        speakerId: 'sp_2',
        trackChannelIndex: 1,
        startMs: 3100,
        endMs: 4200,
        text: '哈哈对的',
      }),
    });
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_a2',
        speakerId: 'sp_1',
        trackChannelIndex: 0,
        startMs: 4500,
        endMs: 6000,
        text: '不对，第十三期',
      }),
    });
    // 主播A 触发独立重说
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_a3',
        speakerId: 'sp_1',
        trackChannelIndex: 0,
        startMs: 6200,
        endMs: 7000,
        text: '重说',
      }),
    });
    // 主播A 重说后的新内容（Phase 2 自动匹配并截断到新内容前）
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_a4',
        speakerId: 'sp_1',
        trackChannelIndex: 0,
        startMs: 7200,
        endMs: 9500,
        text: '大家好欢迎收听第十四期节目',
      }),
    });

    const retake = (snap.editSuggestions ?? []).find((s) => s.kind === 'retake');
    expect(retake).toBeDefined();
    expect(retake?.speakerId).toBe('sp_1');
    // 必须隔离嘉宾B 的 u_b1，不能误剪不同轨的内容
    expect(retake?.affectedUtteranceIds).not.toContain('u_b1');
    expect(retake?.affectedUtteranceIds).toContain('u_a2');
    expect(retake?.affectedUtteranceIds).toContain('u_a3');
    expect(retake?.replacementUtteranceId).toBe('u_a4');
    expect(retake?.status).toBe('suggested');

    // 测试缩减范围 (-1)
    const shrunk = expandRetakeSuggestionScope(snap, retake!.id, -1);
    const shrunkRetake = shrunk.find((s) => s.id === retake!.id);
    expect(shrunkRetake?.affectedUtteranceIds.length).toBeLessThan(
      retake!.affectedUtteranceIds.length
    );
  });

  it('handles inline retake within a single utterance and renders strike-through segments', () => {
    let snap = createInitialLiveSnapshot();
    snap = applyLiveEvent(snap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_inline',
        startMs: 2000,
        endMs: 8000,
        text: '我们今天聊一下，重说，我们今天聊一下多轨录音的剪辑流程',
      }),
    });

    const retake = (snap.editSuggestions ?? []).find((s) => s.kind === 'retake');
    expect(retake).toBeDefined();
    expect(retake?.affectedUtteranceIds).toEqual(['u_inline']);
    expect(retake?.spans[0]?.charStart).toBe(0);

    const utt = snap.utterances.find((u) => u.id === 'u_inline')!;
    const segs = buildUtteranceRenderSegments(utt, snap.editSuggestions ?? []);
    expect(segs.some((s) => s.kind === 'retake_cut')).toBe(true);
    expect(
      segs.some((s) => s.kind === 'normal' && s.text.includes('多轨录音的剪辑流程'))
    ).toBe(true);
  });

  it('supports manual golden quote marking on finalized and pending partial utterances, tags/notes, and expansion', async () => {
    await openLiveSessionFromJsonText(
      JSON.stringify({
        sessionId: 'sess_gq',
        scenario: 'dialogue',
        title: '金句测试',
        speakers: [{ id: 'sp_1', name: '主播A', role: 'self' }],
        utterances: [
          {
            id: 'u1',
            speakerId: 'sp_1',
            speakerSource: 'track',
            startMs: 1000,
            endMs: 3000,
            text: '先铺垫一个背景故事。',
          },
          {
            id: 'u2',
            speakerId: 'sp_1',
            speakerSource: 'track',
            startMs: 3200,
            endMs: 6500,
            text: '真正决定播客上限的，其实是剪辑时的判断力。',
          },
          {
            id: 'u3',
            speakerId: 'sp_1',
            speakerSource: 'track',
            startMs: 6700,
            endMs: 9000,
            text: '这也是我们做实时辅助的原因。',
          },
        ],
      })
    );

    const addedRes = markLiveGoldenQuote({ utteranceId: 'u2', tag: 'insight' });
    expect(addedRes.action).toBe('added');
    expect(addedRes.quote?.utteranceIds).toEqual(['u2']);

    updateLiveGoldenQuote(addedRes.quote!.id, {
      note: '开场金句候选',
      tag: 'golden',
    });
    expandLiveGoldenQuote(addedRes.quote!.id, 'prev');

    const cur = getLiveSnapshot();
    const expanded = (cur.goldenQuotes ?? []).find((q) => q.id === addedRes.quote!.id)!;
    expect(expanded.utteranceIds).toEqual(['u1', 'u2']);
    expect(expanded.startMs).toBe(1000);
    expect(expanded.note).toBe('开场金句候选');
    expect(expanded.tag).toBe('golden');

    // 测试 partial pendingBind 在下一条 final 到达时自动回绑（通过 applyLiveEvent 验证）
    let partialSnap = createInitialLiveSnapshot();
    partialSnap = applyLiveEvent(partialSnap, {
      type: 'partial',
      text: '真正决定播客上限的',
      startMs: 3200,
      endMs: 4200,
      speakerId: 'sp_1',
    });
    partialSnap = {
      ...partialSnap,
      goldenQuotes: [
        {
          id: 'gq_pending',
          utteranceIds: [],
          speakerId: 'sp_1',
          speakerName: '主播A',
          text: '真正决定播客上限的',
          startMs: 3200,
          endMs: 4200,
          tag: 'golden',
          pendingBind: true,
          markedAtMs: 3200,
          createdAt: Date.now(),
        },
      ],
    };
    partialSnap = applyLiveEvent(partialSnap, {
      type: 'final',
      utterance: makeUtterance({
        id: 'u_bound',
        speakerId: 'sp_1',
        startMs: 3200,
        endMs: 6500,
        text: '真正决定播客上限的，其实是剪辑时的判断力。',
      }),
    });
    const bound = (partialSnap.goldenQuotes ?? []).find((q) => q.id === 'gq_pending');
    expect(bound?.pendingBind).toBe(false);
    expect(bound?.utteranceIds).toEqual(['u_bound']);
    expect(bound?.text).toContain('剪辑时的判断力');

    const stats = summarizeLiveEditStats(cur.editSuggestions ?? [], cur.goldenQuotes ?? []);
    expect(stats.goldenQuoteCount).toBe(1);
  });

  it('exports markdown, persists editSuggestions/goldenQuotes/trackFiles in report & restore, and builds multitrack editor project', async () => {
    await openLiveSessionFromJsonText(
      JSON.stringify({
        sessionId: 'sess_export',
        title: 'AI 播客工作流',
        scenario: 'dialogue',
        outputDir: '/tmp/sess_export',
        tracksDir: '/tmp/sess_export/tracks',
        speakers: [
          { id: 'sp_1', name: '主播A', role: 'self' },
          { id: 'sp_2', name: '嘉宾B', role: 'counterpart' },
        ],
        trackFiles: [
          {
            channelIndex: 0,
            channelLabel: 'CH1',
            speakerId: 'sp_1',
            speakerName: '主播A',
            fileName: '01_主播A_CH1.wav',
            filePath: '/tmp/sess_export/tracks/01_主播A_CH1.wav',
            sampleRate: 48000,
            bitDepth: 16,
            channels: 1,
            recorder: 'native',
            status: 'saved',
            durationMs: 12000,
          },
          {
            channelIndex: 1,
            channelLabel: 'CH2',
            speakerId: 'sp_2',
            speakerName: '嘉宾B',
            fileName: '02_嘉宾B_CH2.wav',
            filePath: '/tmp/sess_export/tracks/02_嘉宾B_CH2.wav',
            sampleRate: 48000,
            bitDepth: 16,
            channels: 1,
            recorder: 'native',
            status: 'saved',
            durationMs: 12000,
          },
        ],
        utterances: [
          {
            id: 'u1',
            speakerId: 'sp_1',
            speakerSource: 'track',
            trackChannelIndex: 0,
            startMs: 1000,
            endMs: 3000,
            text: '嗯，今天第十二期',
          },
          {
            id: 'u2',
            speakerId: 'sp_1',
            speakerSource: 'track',
            trackChannelIndex: 0,
            startMs: 3200,
            endMs: 4000,
            text: '重说',
          },
          {
            id: 'u2_new',
            speakerId: 'sp_1',
            speakerSource: 'track',
            trackChannelIndex: 0,
            startMs: 4100,
            endMs: 4400,
            text: '今天第十四期',
          },
          {
            id: 'u3',
            speakerId: 'sp_2',
            speakerSource: 'track',
            trackChannelIndex: 1,
            startMs: 4500,
            endMs: 8000,
            text: '好工具应该在录制时就帮你省下后期时间。',
          },
        ],
        editSuggestions: [
          {
            id: 'sug_retake_1',
            kind: 'retake',
            status: 'auto_applied',
            speakerId: 'sp_1',
            trackChannelIndex: 0,
            utteranceId: 'u2',
            affectedUtteranceIds: ['u1', 'u2'],
            replacementUtteranceId: 'u2_new',
            spans: [
              {
                utteranceId: 'u1',
                startMs: 1000,
                endMs: 3000,
                charStart: 0,
                charEnd: 8,
                text: '嗯，今天第十二期',
                role: 'misspoken',
              },
              {
                utteranceId: 'u2',
                startMs: 3200,
                endMs: 4000,
                charStart: 0,
                charEnd: 2,
                text: '重说',
                role: 'trigger',
              },
            ],
            startMs: 1000,
            endMs: 4000,
            savedMs: 3000,
            title: '重说剪辑',
            reason: '触发「重说」，自动剪除前 1 句错句',
            cutPreview: '嗯，今天第十二期',
            createdAt: 1000,
          },
          {
            id: 'sug_filler_1',
            kind: 'filler',
            status: 'pending',
            speakerId: 'sp_1',
            trackChannelIndex: 0,
            utteranceId: 'u1',
            affectedUtteranceIds: ['u1'],
            spans: [
              {
                utteranceId: 'u1',
                startMs: 1000,
                endMs: 1300,
                charStart: 0,
                charEnd: 1,
                text: '嗯',
                role: 'filler',
              },
            ],
            startMs: 1000,
            endMs: 1300,
            savedMs: 300,
            title: '口语词「嗯」',
            reason: '口语词「嗯」',
            fillerWord: '嗯',
            cutPreview: '嗯',
            createdAt: 1001,
          },
        ],
      })
    );

    markLiveGoldenQuote({ utteranceId: 'u3', tag: 'golden' });
    setLiveEditSuggestionStatus('sug_filler_1', 'accepted');

    const snap = getLiveSnapshot();

    // 1. Markdown 导出包含分轨文件、手动金句、实时剪辑建议清单
    const md = buildLiveSessionMarkdown(snap);
    expect(md).toContain('01_主播A_CH1.wav');
    expect(md).toContain('## 手动标注金句');
    expect(md).toContain('好工具应该在录制时就帮你省下后期时间。');
    expect(md).toContain('## 实时剪辑建议清单');

    // 2. 构建多轨剪辑工程
    const trackInputs = buildTrackInputsFromLiveSession(snap);
    expect(trackInputs).toHaveLength(2);
    expect(trackInputs[0].filePath).toBe('/tmp/sess_export/tracks/01_主播A_CH1.wav');

    const inspectedTracks: SpeakerTrack[] = trackInputs.map((ti) => ({
      id: ti.id,
      name: ti.name,
      role: ti.role,
      roleLabel: ti.role === 'host' ? '主播' : '嘉宾',
      color: ti.color,
      filePath: ti.filePath,
      durationMs: 12000,
      rawLufs: -18,
      autoGainDb: 0,
      syncOffsetMs: 0,
      roomToneStartMs: 0,
      roomToneEndMs: 500,
      peaks: [],
      solo: false,
      muted: false,
    }));
    const built = buildPodcastProjectFromLiveSession(snap, inspectedTracks);
    expect(built.tracks).toHaveLength(2);
    expect(built.highlights).toHaveLength(1);
    expect(built.highlights[0].selectionSource).toBe('manual_pick');
    expect(built.blocks.some((b) => (b.retakeAttempts?.length ?? 0) > 0)).toBe(true);
    expect(built.blocks.some((b) => b.tokens.some((t) => t.fillerTag === 'pure'))).toBe(true);
    // 只做建议，不做实际剪辑操作：所有 token 均保留，未标记 deleted / cutByWaveform
    expect(
      built.blocks.every((b) => b.tokens.every((t) => !t.deleted && !t.cutByWaveform))
    ).toBe(true);

    // 3. 报告持久化与恢复
    const doc = buildLiveAnalysisReportDoc(snap);
    expect(doc.snapshot.editSuggestions?.length).toBe(2);
    expect(doc.snapshot.goldenQuotes?.length).toBe(1);

    resetLiveSession();
    const restored = await openLiveSessionFromJsonText(
      JSON.stringify({
        sessionId: snap.sessionId,
        title: snap.title,
        utterances: snap.utterances,
        trackFiles: snap.trackFiles,
        editSuggestions: snap.editSuggestions,
        goldenQuotes: snap.goldenQuotes,
      })
    );
    expect(restored.trackFiles).toHaveLength(2);
    expect(restored.goldenQuotes).toHaveLength(1);
    expect((restored.editSuggestions ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('restricts live edit assistance and golden quotes strictly to podcast (dialogue) scenario', async () => {
    expect(isLiveEditAssistSupported('dialogue')).toBe(true);
    expect(isLiveEditAssistSupported('listen')).toBe(false);
    expect(isLiveEditAssistSupported('chat')).toBe(false);
    expect(isLiveEditAssistSupported('interview')).toBe(false);
    expect(isLiveEditAssistSupported('sales')).toBe(false);

    for (const nonPodcastScenario of ['listen', 'chat'] as const) {
      let snap: LiveSessionSnapshot = {
        ...createInitialLiveSnapshot(),
        phase: 'recording',
        scenario: nonPodcastScenario,
        speakers: [{ id: 'sp_1', name: '发言人1', role: 'counterpart' }],
        goldenQuotes: [
          {
            id: 'gq_pending',
            utteranceIds: [],
            speakerId: 'sp_1',
            speakerName: '发言人1',
            text: '待绑定',
            startMs: 1000,
            endMs: 2000,
            pendingBind: true,
            markedAtMs: 1000,
            createdAt: 1000,
          },
        ],
      };

      snap = applyLiveEvent(snap, {
        type: 'final',
        utterance: makeUtterance({
          id: 'u_1',
          speakerId: 'sp_1',
          startMs: 1000,
          endMs: 4000,
          text: '嗯，这个方案其实重说一下，核心结论非常关键。',
        }),
      });
      expect(snap.editSuggestions ?? []).toEqual([]);
      expect(snap.goldenQuotes?.[0]?.pendingBind).toBe(true);

      snap = applyLiveEvent(snap, {
        type: 'utterance_correction',
        utteranceId: 'u_1',
        status: 'done',
        correctedText: '嗯，重说，核心结论非常关键。',
        rawText: '嗯，这个方案其实重说一下，核心结论非常关键。',
      });
      expect(snap.editSuggestions ?? []).toEqual([]);

      await openLiveSessionFromJsonText(
        JSON.stringify({
          sessionId: `sess_${nonPodcastScenario}`,
          scenario: nonPodcastScenario,
          title: '非播客模式测试',
          speakers: [{ id: 'sp_1', name: '发言人1', role: 'counterpart' }],
          utterances: [
            {
              id: 'u_1',
              speakerId: 'sp_1',
              speakerSource: 'voiceprint',
              startMs: 1000,
              endMs: 4000,
              text: '嗯，重说，核心结论非常关键。',
            },
          ],
          editSuggestions: [
            {
              id: 'legacy_sug',
              kind: 'retake',
              status: 'suggested',
              speakerId: 'sp_1',
              utteranceId: 'u_1',
              affectedUtteranceIds: ['u_1'],
              spans: [],
              startMs: 1000,
              endMs: 2000,
              savedMs: 1000,
              title: '旧建议',
              reason: '旧建议',
              cutPreview: '嗯',
              createdAt: 1000,
            },
          ],
          goldenQuotes: [
            {
              id: 'legacy_gq',
              utteranceIds: ['u_1'],
              speakerId: 'sp_1',
              speakerName: '发言人1',
              text: '核心结论非常关键。',
              startMs: 1000,
              endMs: 4000,
              pendingBind: false,
              markedAtMs: 1000,
              createdAt: 1000,
            },
          ],
        })
      );

      const restoredSnap = getLiveSnapshot();
      expect(restoredSnap.editSuggestions).toEqual([]);
      expect(restoredSnap.goldenQuotes).toEqual([]);
      expect(restoredSnap.editConfig?.enableFillerSuggestions).toBe(false);
      expect(restoredSnap.editConfig?.enableRetakeAutoCut).toBe(false);

      expect(markLiveGoldenQuote({ utteranceId: 'u_1' })).toEqual({ action: 'ignored' });
      expect(addManualCutSuggestion('u_1')).toBeNull();
      expect(expandLiveGoldenQuote('legacy_gq', 'prev')).toBe(false);
      expect(getLiveSnapshot().goldenQuotes).toEqual([]);
      expect(getLiveSnapshot().editSuggestions).toEqual([]);

      const pollutedSnap: LiveSessionSnapshot = {
        ...restoredSnap,
        editSuggestions: [
          {
            id: 'polluted_retake',
            kind: 'retake',
            status: 'suggested',
            speakerId: 'sp_1',
            utteranceId: 'u_1',
            affectedUtteranceIds: ['u_1'],
            spans: [],
            startMs: 1000,
            endMs: 2000,
            savedMs: 1000,
            title: '重说剪辑',
            reason: '重说',
            cutPreview: '嗯',
            createdAt: 1000,
          },
        ],
        goldenQuotes: [
          {
            id: 'polluted_gq',
            utteranceIds: ['u_1'],
            speakerId: 'sp_1',
            speakerName: '发言人1',
            text: '核心结论非常关键。',
            startMs: 1000,
            endMs: 4000,
            pendingBind: false,
            markedAtMs: 1000,
            createdAt: 1000,
          },
        ],
      };

      const md = buildLiveSessionMarkdown(pollutedSnap);
      expect(md).not.toContain('## 手动标注金句');
      expect(md).not.toContain('## 实时剪辑建议清单');

      const restoredFromParse = parseAndRestoreLiveSession(
        JSON.stringify(pollutedSnap),
        '/tmp/non_podcast/session.json'
      );
      expect(restoredFromParse.editSuggestions).toEqual([]);
      expect(restoredFromParse.goldenQuotes).toEqual([]);

      const built = buildPodcastProjectFromLiveSession(pollutedSnap, [
        {
          id: 'trk_1',
          name: '发言人1',
          role: 'guest',
          roleLabel: '嘉宾',
          color: '#3b82f6',
          filePath: '/tmp/rec.wav',
          durationMs: 5000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [],
          solo: false,
          muted: false,
        },
      ]);
      expect(built.highlights).toEqual([]);
      expect(built.summaryStats.appliedRetakes).toBe(0);
      expect(built.summaryStats.goldenQuotes).toBe(0);
      expect(built.blocks.every((b) => !b.retakeAttempts || b.retakeAttempts.length === 0)).toBe(true);
    }
  });
});
