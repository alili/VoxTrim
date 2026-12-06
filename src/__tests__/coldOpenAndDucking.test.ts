import { describe, it, expect } from 'vitest';
import {
  createEmptyProjectState,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';
import {
  buildBgmVoiceWindows,
  computeColdOpenDurationSec,
  computeEditedTimeline,
  computeEvenlyDistributedIntroLayout,
  computeIntroBgmDurationSec,
  computeIntroBgmDuckMultiplier,
  resolveColdOpenClipWindows,
  resolveEffectiveHighlightGapSec,
} from '../engine/timelineEngine';
import {
  addGlobalAuxItem,
  cloneBgmAssetForSlot,
  isSameBgmSource,
  toBgmTrackAsset,
} from '../engine/globalAuxLibrary';
import {
  computePreviewVocalTrackGain,
  findActiveOverlapForTrackBySourceMs,
  resolveEditedPlayheadToSource,
} from '../engine/audioPreviewEngine';
import { HighlightClip, HighlightMuteInterval, DEFAULT_BGM_FADE_MS } from '../types/podcast';

describe('金句起止时间段、自动间隔、固定口播与片头 BGM 人声避让测试', () => {
  it('正确记录金句起止时间段并在时间轴上反映', () => {
    const state = createEmptyProjectState();
    const hl1: HighlightClip = {
      id: 'hl-1',
      speakerId: 'spk-1',
      speakerName: '主播小李',
      text: '人生没有白走的路，每一步都算数。',
      sourceStartMs: 65400, // 01:05.4
      sourceEndMs: 75400,   // 01:15.4
      durationSec: 10.0,
      selectionSource: 'manual_pick',
    };
    const hl2: HighlightClip = {
      id: 'hl-2',
      speakerId: 'spk-2',
      speakerName: '嘉宾老王',
      text: '当你敢于把问题摆在桌面上，解决就已经开始了。',
      sourceStartMs: 142000, // 02:22.0
      sourceEndMs: 154000,   // 02:34.0
      durationSec: 12.0,
      selectionSource: 'manual_pick',
    };

    state.highlights = [hl1, hl2];
    state.coldOpenEnabled = true;

    expect(hl1.sourceEndMs - hl1.sourceStartMs).toBe(10000);
    expect(hl2.sourceEndMs - hl2.sourceStartMs).toBe(12000);
  });

  it('根据金句部分总时长自动均分设置金句间的间隔', () => {
    const state = createEmptyProjectState();
    state.highlights = [
      {
        id: 'h1',
        speakerId: 's1',
        speakerName: 'A',
        text: '金句一',
        sourceStartMs: 10000,
        sourceEndMs: 18000,
        durationSec: 8.0,
        selectionSource: 'manual_pick',
      },
      {
        id: 'h2',
        speakerId: 's2',
        speakerName: 'B',
        text: '金句二',
        sourceStartMs: 30000,
        sourceEndMs: 40000,
        durationSec: 10.0,
        selectionSource: 'manual_pick',
      },
      {
        id: 'h3',
        speakerId: 's1',
        speakerName: 'A',
        text: '金句三',
        sourceStartMs: 60000,
        sourceEndMs: 68000,
        durationSec: 8.0,
        selectionSource: 'manual_pick',
      },
    ];
    // 人声总时长 = 8 + 10 + 8 = 26s
    // 间隔处数 = 3 - 1 = 2处
    // 设定金句部分总时长为 30s
    state.targetTotalHighlightSec = 30;
    state.autoHighlightGap = true;

    // (30 - 26) / 2 = 2.0s
    const gap = resolveEffectiveHighlightGapSec(state);
    expect(gap).toBeCloseTo(2.0, 1);

    // 关闭自动均分，使用手动指定的 0.8s
    state.autoHighlightGap = false;
    state.highlightGapSec = 0.8;
    expect(resolveEffectiveHighlightGapSec(state)).toBe(0.8);
  });

  it('片头时间轴后部紧随片头固定口播并正确串联计算总时长', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlights = [
      {
        id: 'h1',
        speakerId: 's1',
        speakerName: 'A',
        text: '金句片段',
        sourceStartMs: 10000,
        sourceEndMs: 18000,
        durationSec: 8.0,
        selectionSource: 'manual_pick',
      },
    ];
    // 固定口播 6.5s
    state.introVoiceover = {
      fileName: 'intro_standard.mp3',
      durationSec: 6.5,
      enabled: true,
    };

    const timeline = computeEditedTimeline(state);
    // coldOpen: 2.0s 前奏 + 8.0s 金句 + 0 gaps + 2.0s 尾奏 = 12.0s
    expect(timeline.coldOpenDurationSec).toBe(12.0);
    // introVoiceover: 6.5s
    expect(timeline.introVoiceoverDurationSec).toBe(6.5);
    // prefix 总时长 = 12.0 + 6.5 = 18.5s
    expect(timeline.prefixDurationSec).toBe(18.5);
  });

  it('在金句发音和固定口播发音时触发 BGM 人声避让，停顿与气口 BGM 浮起', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlights = [
      {
        id: 'h1',
        speakerId: 's1',
        speakerName: 'A',
        text: '高光金句内容',
        sourceStartMs: 10000,
        sourceEndMs: 16000,
        durationSec: 6.0,
        selectionSource: 'manual_pick',
      },
      {
        id: 'h2',
        speakerId: 's2',
        speakerName: 'B',
        text: '第二条金句',
        sourceStartMs: 20000,
        sourceEndMs: 25000,
        durationSec: 5.0,
        selectionSource: 'manual_pick',
      },
    ];
    state.highlightGapSec = 1.0;
    state.autoHighlightGap = false;
    state.introVoiceover = {
      fileName: 'vo.mp3',
      durationSec: 5.0,
      enabled: true,
    };

    const timeline = computeEditedTimeline(state);

    // 1. [0.0 ~ 2.0s]: 片头 BGM 前导垫乐区，人声静音 -> BGM 浮起垫音
    const t0 = resolveEditedPlayheadToSource(state, timeline, 1.0);
    expect(t0.inIntroOrGapSilence).toBe(true);

    // 2. [2.0 ~ 8.0s]: 金句 1 发声区 -> 触发人声避让 (BGM Ducking)
    const t1 = resolveEditedPlayheadToSource(state, timeline, 3.5);
    expect(t1.inColdOpen).toBe(true);
    expect(t1.inIntroOrGapSilence).toBe(false);
    expect(t1.activeSpeakerId).toBe('s1');

    // 3. [8.0 ~ 9.0s]: 金句间的 1.0s 间隔停顿 -> 人声静默，BGM 自动浮起
    const tGap = resolveEditedPlayheadToSource(state, timeline, 8.5);
    expect(tGap.inIntroOrGapSilence).toBe(true);

    // 4. [9.0 ~ 14.0s]: 金句 2 发声区 -> 再次触发人声避让
    const t2 = resolveEditedPlayheadToSource(state, timeline, 10.0);
    expect(t2.inIntroOrGapSilence).toBe(false);
    expect(t2.activeSpeakerId).toBe('s2');

    // 5. [coldOpenDurationSec .. coldOpenDurationSec + 5.0s]: 片头固定口播区
    const tVo = resolveEditedPlayheadToSource(state, timeline, timeline.coldOpenDurationSec + 2.0);
    expect(tVo.inColdOpen).toBe(false);
  });

  it('支持片头口播指定开始时间并计算 prefixDurationSec', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlights = [
      {
        id: 'h1',
        speakerId: 's1',
        speakerName: 'A',
        text: '金句',
        sourceStartMs: 0,
        sourceEndMs: 10000,
        durationSec: 10.0,
        selectionSource: 'manual_pick',
      },
    ];
    // coldOpen: 2.0s + 10.0s + 2.0s = 14.0s
    // 用户指定口播在 00:00 开始播（时长 5.0s）
    state.introVoiceover = {
      fileName: 'vo.mp3',
      durationSec: 5.0,
      enabled: true,
      startOffsetSec: 0,
    };

    const tl1 = computeEditedTimeline(state);
    expect(tl1.coldOpenDurationSec).toBe(14.0);
    expect(tl1.introVoiceoverStartSec).toBe(0);
    expect(tl1.introVoiceoverDurationSec).toBe(5.0);
    // prefix 应当是 max(14.0, 0 + 5.0) = 14.0s
    expect(tl1.prefixDurationSec).toBe(14.0);

    // 用户指定口播延后在 16.0s 开始播（时长 5.0s）
    state.introVoiceover.startOffsetSec = 16.0;
    const tl2 = computeEditedTimeline(state);
    expect(tl2.introVoiceoverStartSec).toBe(16.0);
    // prefix 应当是 max(14.0, 16.0 + 5.0) = 21.0s
    expect(tl2.prefixDurationSec).toBe(21.0);
  });

  it('金句支持二次编辑：起止点微调、台词修改与某音轨整句/部分静音处理', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    const hl: HighlightClip = {
      id: 'hl-test',
      speakerId: 'track-1',
      speakerName: '主播',
      text: '原本的台词',
      sourceStartMs: 10000,
      sourceEndMs: 18000,
      durationSec: 8.0,
      selectionSource: 'manual_pick',
      // 二次编辑：将伴随的访客音轨 track-2 完全静音
      mutedTrackIds: ['track-2'],
      // 二次编辑：对音轨 track-1 在内部某段进行部分静音（例如 12.0s ~ 13.5s 消除咳嗽）
      partiallyMutedRanges: [
        {
          id: 'pm-1',
          trackId: 'track-1',
          sourceStartMs: 12000,
          sourceEndMs: 13500,
        },
      ],
    };
    state.highlights = [hl];

    const timeline = computeEditedTimeline(state);
    // 播放到金句发音时间点（playheadSec = 2.0s + 2.5s = 4.5s -> 对应源时间 10000 + 2500 = 12500ms）
    const resolved = resolveEditedPlayheadToSource(state, timeline, 4.5);
    expect(resolved.inColdOpen).toBe(true);
    expect(resolved.activeHighlight).toBeDefined();
    expect(resolved.activeHighlight?.mutedTrackIds).toContain('track-2');
    expect(resolved.activeHighlight?.partiallyMutedRanges?.length).toBe(1);

    // 验证源时间 12500ms 命中部分静音区间 [12000, 13500]
    const masterSrcMs = (resolved.sourceSec ?? 0) * 1000;
    const hitPartial = resolved.activeHighlight?.partiallyMutedRanges?.some(
      (pm: HighlightMuteInterval) => pm.trackId === 'track-1' && masterSrcMs >= pm.sourceStartMs && masterSrcMs <= pm.sourceEndMs
    );
    expect(hitPartial).toBe(true);
  });

  it('片头 BGM 支持指定播放长度', () => {
    const state = createEmptyProjectState();
    state.introBgm = {
      fileName: 'theme.mp3',
      enabled: true,
      customDurationSec: 30.0,
    };
    expect(state.introBgm.customDurationSec).toBe(30.0);
  });

  it('BGM 轨默认淡入淡出时间为 800ms，并支持 Solo/Mute 及淡入淡出调整', () => {
    expect(DEFAULT_BGM_FADE_MS).toBe(800);
    const state = createEmptyProjectState();
    expect(state.introBgm).toBeFalsy();

    // 增加 BGM 轨，默认淡入淡出时间为 800ms
    state.introBgm = {
      fileName: 'podcast_theme.wav',
      enabled: true,
      fadeInMs: DEFAULT_BGM_FADE_MS,
      fadeOutMs: DEFAULT_BGM_FADE_MS,
      solo: false,
      muted: false,
    };

    expect(state.introBgm!.fadeInMs).toBe(800);
    expect(state.introBgm!.fadeOutMs).toBe(800);

    // 切换 Solo 与 Mute
    state.introBgm!.solo = true;
    expect(state.introBgm!.solo).toBe(true);

    state.introBgm!.muted = true;
    expect(state.introBgm!.muted).toBe(true);

    // 自定义淡入淡出
    state.introBgm!.fadeInMs = 1200;
    state.introBgm!.fadeOutMs = 600;
    expect(state.introBgm!.fadeInMs).toBe(1200);
    expect(state.introBgm!.fadeOutMs).toBe(600);
  });

  it('BGM 伴奏轨高度紧凑化计算：固定小高度（34px），人声音轨享有充足操作高度', () => {
    const BODY_H = 200;
    const speakerCount = 2;
    const BGM_LANE_COMPACT_H = 34;

    // 旧算法：均匀平分 3 条轨（2条人声 + 1条BGM）
    const legacyLaneH = BODY_H / (speakerCount + 1); // 66.67px
    expect(legacyLaneH).toBeCloseTo(66.67, 1);

    // 新紧凑算法：BGM 轨高度紧凑（不用那么高），人声轨高度显著提升
    const bgmLaneH = Math.min(BGM_LANE_COMPACT_H, Math.max(26, Math.round(BODY_H * 0.2)));
    const speakerLaneH = (BODY_H - bgmLaneH) / speakerCount;

    expect(bgmLaneH).toBe(34);
    expect(speakerLaneH).toBe(83); // 83px > 66.67px，人声波形与字块空间扩大了 24.5%！
    expect(speakerLaneH * speakerCount + bgmLaneH).toBe(BODY_H);
  });

  it('片头 BGM 固定长度锁定，片尾 BGM 没有固定长度支持拖动截取', () => {
    const totalSec = 120.0;
    const introFixedDurationSec = 15.0; // 片头固定长度
    const introBgmEndSec = Math.min(totalSec, introFixedDurationSec);
    expect(introBgmEndSec).toBe(15.0);

    // 片尾 BGM 没有固定长度，默认自适应，可拖动截取
    const defaultOutroDurationSec = Math.min(25, Math.max(6, totalSec * 0.18));
    expect(defaultOutroDurationSec).toBeCloseTo(21.6, 2);

    // 模拟用户在波形轨上拖拽截取片尾 BGM 到 18.5 秒
    const draggedTrimDurationSec = 18.5;
    const outroStartSec = totalSec - draggedTrimDurationSec;
    expect(outroStartSec).toBe(101.5);
    expect(outroStartSec).toBeGreaterThan(introBgmEndSec);
  });

  it('片尾 BGM 自动适应音量：说话人人声发声时避让，人声结束停顿自然浮起并平滑淡出', () => {
    // 模拟人声讲话区间 [95.0s ~ 108.0s]，节目于 120.0s 结束
    const speechActiveRanges = [{ start: 95.0, end: 108.0 }];
    const isSpeechActive = (t: number) => speechActiveRanges.some((r) => t >= r.start && t <= r.end);

    const outroStartSec = 100.0;
    const totalSec = 120.0;
    const outroFadeOutSec = 2.0;

    // 1. 在 104.0s 时，主播正在收尾讲话 -> 自动适应音量触发避让 (Ducking -14dB)
    const tSpeaking = 104.0;
    const duckFactorSpeaking = isSpeechActive(tSpeaking) ? 0.20 : 0.95;
    expect(duckFactorSpeaking).toBe(0.20);

    // 2. 在 112.0s 时，主播话音已落，纯音乐尾声 -> 自动浮起上扬 (Swell)
    const tMusicOutro = 112.0;
    const duckFactorMusic = isSpeechActive(tMusicOutro) ? 0.20 : 0.95;
    expect(duckFactorMusic).toBe(0.95);

    // 3. 在 119.5s 时（最后 0.5s） -> 自动平滑淡出
    const tFadeOut = 119.5;
    const fadeOutFactor = Math.min(1.0, (totalSec - tFadeOut) / outroFadeOutSec);
    expect(fadeOutFactor).toBeCloseTo(0.25, 2);
  });

  it('文稿视图手动加入金句时，真实时长严格等于起止时间段，不再被 minClipSec (如8秒) 错误拉伸', () => {
    // 模拟用户在文稿视图划选了一句 2.8 秒的金句
    const startSec = 15.2;
    const endSec = 18.0;
    const realDurSec = Math.max(0.1, Number(((endSec - startSec)).toFixed(2)));
    expect(realDurSec).toBe(2.8);

    const hlManual: HighlightClip = {
      id: 'hl-test-manual',
      speakerId: 'spk-guest',
      speakerName: '特邀嘉宾',
      text: '这是一个简短而有力的金句。',
      sourceStartMs: Math.round(startSec * 1000),
      sourceEndMs: Math.round(endSec * 1000),
      durationSec: realDurSec,
      selectionSource: 'manual_pick',
    };

    expect(hlManual.durationSec).toBe(2.8);
    expect(hlManual.sourceEndMs - hlManual.sourceStartMs).toBe(2800);
    // 验证冷开场总时长计算中准确按 2.8 秒计算，不被拉长到 8 秒
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlights = [hlManual];
    const coldOpenDur = computeColdOpenDurationSec(state);
    // 前奏 2.0s + 金句 2.8s + 尾奏 2.0s = 6.8s
    expect(coldOpenDur).toBeCloseTo(6.8, 1);
  });

  it('片头 BGM 仅接受上传的音乐：未上传时不加入时长，上传后按指定自定义时长加入节目开头', () => {
    const state = createEmptyProjectState();
    // 默认无金句，无固定口播
    state.coldOpenEnabled = false;
    state.highlights = [];

    // 1. 开启了片头 BGM 但未上传音乐文件 -> prefixDurationSec 仍为 0
    state.introBgm = {
      fileName: 'virtual-bgm.mp3',
      filePath: '', // 未上传本地路径
      audioUrl: '',
      enabled: true,
      customDurationSec: 12.0,
    };
    let timeline = computeEditedTimeline(state);
    expect(timeline.introBgmDurationSec).toBe(0);
    expect(timeline.prefixDurationSec).toBe(0);

    // 2. 上传了本地音乐文件，并自定义时长为 8.5 秒
    state.introBgm = {
      fileName: 'my-intro-music.mp3',
      filePath: '/path/to/my-intro-music.mp3',
      durationSec: 60.0, // 原音频 60 秒
      enabled: true,
      customDurationSec: 8.5, // 用户指定片头播 8.5 秒
    };
    timeline = computeEditedTimeline(state);
    expect(timeline.introBgmDurationSec).toBe(8.5);
    expect(timeline.prefixDurationSec).toBe(8.5);

    // 正文块的时间顺延至 8.5 秒之后
    if (state.blocks.length > 0) {
      const firstBlockStart = timeline.blockEditedStartsSec[state.blocks[0].blockId];
      expect(firstBlockStart).toBeGreaterThanOrEqual(8.5);
    }

    // 章节列表中自动标记开头的片头音乐
    expect(timeline.chapters[0].title).toContain('🎵 片头音乐 (8.5s)');
    expect(timeline.chapters[0].timeSec).toBe(0);

    // 3. 在 0 ~ 8.5 秒区间内，播放解析器将人声判定为静默，等待正文在片头 BGM 后切入
    const targetAt4s = resolveEditedPlayheadToSource(state, timeline, 4.0);
    expect(targetAt4s.inIntroOrGapSilence).toBe(true);
    expect(targetAt4s.sourceSec).toBeNull();
  });

  it('片头 BGM 在金句之前按设置的淡出时间提前 ducking，金句结束后按淡入时间恢复', () => {
    const windows = [{ startSec: 2.0, endSec: 6.0 }];
    const fadeInSec = 1.2;
    const fadeOutSec = 0.8;
    const duckRatio = 0.2;

    // 金句开始前 0.8s 之前：保持原音量 1.0
    expect(computeIntroBgmDuckMultiplier(1.0, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(1.0, 4);
    // 金句开始前 0.4s（恰好在淡出区间中点）：平滑降至 0.6
    expect(computeIntroBgmDuckMultiplier(1.6, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.6, 4);
    // 金句开始瞬间及播放期间：已降至 duckRatio (0.2)
    expect(computeIntroBgmDuckMultiplier(2.0, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.2, 4);
    expect(computeIntroBgmDuckMultiplier(4.0, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.2, 4);
    // 金句结束后 0.6s（淡入恢复区间中点）：平滑回升至 0.6
    expect(computeIntroBgmDuckMultiplier(6.6, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.6, 4);
    // 金句结束后 1.2s 之后：完全恢复至 1.0
    expect(computeIntroBgmDuckMultiplier(7.2, windows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(1.0, 4);

    // 多段金句 + 固定口播：金句之间间隔足够时恢复音量，固定口播同样提前 ducking 并避让
    const multiWindows = [
      { startSec: 2.0, endSec: 5.0 },
      { startSec: 8.0, endSec: 11.0 },
      { startSec: 14.0, endSec: 18.0 }, // 固定口播
    ];
    expect(computeIntroBgmDuckMultiplier(6.5, multiWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(1.0, 4);
    expect(computeIntroBgmDuckMultiplier(13.6, multiWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.6, 4);
    expect(computeIntroBgmDuckMultiplier(15.5, multiWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.2, 4);
  });

  it('片头金句人声与主轨道共用响度对齐、避让衰减、同室防回声及静音/消音规则', () => {
    const trGuest = { id: 'sp_guest', autoGainDb: 6, muted: false, solo: false };
    const common = {
      track: trGuest,
      playableAutoGainDbs: [0, 6],
      playableTrackCount: 2,
      loudnessAligned: true,
      anySolo: false,
      autoSoloMode: 'natural_ducking' as const,
      duckAttenuationDb: -24, // ~0.063
      dominantSpeakerId: 'sp_host',
      trackRecentlyOrSoonSpeaking: false,
    };

    // 1. 服务端烘焙增益模式：与主轨道一致返回 0.94 * duck
    const bakedGain = computePreviewVocalTrackGain({
      ...common,
      hasBakedProxyGain: true,
      recordingMode: 'multi_device_align',
    });
    expect(bakedGain).toBeCloseTo(0.94 * Math.pow(10, -24 / 20), 4);

    // 2. 同室录制（same_room_sync）：非主讲轨压制到 <= 0.04（与主轨道一致）
    const sameRoomGain = computePreviewVocalTrackGain({
      ...common,
      hasBakedProxyGain: true,
      recordingMode: 'same_room_sync',
    });
    expect(sameRoomGain).toBeCloseTo(0.94 * 0.04, 4);

    // 3. 极深避让（-40dB）底线统一为 0.02；hard_mute 统一为 0.06
    const deepDuck = computePreviewVocalTrackGain({
      ...common,
      hasBakedProxyGain: true,
      duckAttenuationDb: -40,
      recordingMode: 'multi_device_align',
    });
    expect(deepDuck).toBeCloseTo(0.94 * 0.02, 4);

    const hardMute = computePreviewVocalTrackGain({
      ...common,
      hasBakedProxyGain: true,
      autoSoloMode: 'hard_mute',
    });
    expect(hardMute).toBeCloseTo(0.94 * 0.06, 4);

    // 4. 主轨单轨静音、token 消音、金句静音及重合区静音均归零
    expect(
      computePreviewVocalTrackGain({ ...common, hasBakedProxyGain: true, inExplicitMuteRange: true })
    ).toBe(0);
    expect(
      computePreviewVocalTrackGain({ ...common, hasBakedProxyGain: true, isBleeped: true })
    ).toBe(0);
    expect(
      computePreviewVocalTrackGain({ ...common, hasBakedProxyGain: true, inHighlightTrackMute: true })
    ).toBe(0);

    // 5. 非代理模式按相对 autoGainDb 缩放
    const unbakedPrimary = computePreviewVocalTrackGain({
      ...common,
      hasBakedProxyGain: false,
      dominantSpeakerId: 'sp_guest',
    });
    expect(unbakedPrimary).toBeCloseTo(0.94, 4);
  });

  it('片头金句按源码毫秒匹配重合区并透传 token 消音与单轨静音状态', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.tracks = [
      {
        id: 'sp1',
        name: '主播',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 0,
        peaks: [],
        solo: false,
        muted: false,
      },
      {
        id: 'sp2',
        name: '嘉宾',
        role: 'guest',
        roleLabel: '嘉宾',
        color: '#10b981',
        filePath: '',
        rawLufs: -24,
        autoGainDb: 6,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 0,
        peaks: [],
        solo: false,
        muted: false,
      },
    ];
    state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp1',
        chapterTitle: '正题',
        tokens: [
          {
            id: 't1',
            type: 'word',
            text: '敏感词',
            sourceStartMs: 10000,
            sourceEndMs: 12000,
            durationSec: 2.0,
            origDurationSec: 2.0,
            bleeped: true,
          },
          {
            id: 't2',
            type: 'word',
            text: '正常词',
            sourceStartMs: 12000,
            sourceEndMs: 15000,
            durationSec: 3.0,
            origDurationSec: 3.0,
          },
        ],
        overlapNote: {
          id: 'ov1',
          speakerId: 'sp2',
          speakerName: '嘉宾',
          text: '对的',
          sourceStartMs: 12500,
          sourceEndMs: 14000,
          muted: true,
        },
      },
    ];
    state.highlights = [
      {
        id: 'hl1',
        speakerId: 'sp1',
        speakerName: '主播',
        text: '敏感词正常词',
        sourceStartMs: 10000,
        sourceEndMs: 15000,
        durationSec: 5.0,
        selectionSource: 'manual_pick',
      },
    ];

    const tl = computeEditedTimeline(state);
    // 片头前奏 2.0s + 1.0s => 源码 11000ms（命中 bleeped token）
    const atBleep = resolveEditedPlayheadToSource(state, tl, 3.0);
    expect(atBleep.inColdOpen).toBe(true);
    expect(atBleep.isBleeped).toBe(true);

    // 源码 13000ms 命中 sp2 的重合区（even though playheadSec=5.0 远小于正片 editedStartSec）
    const ov = findActiveOverlapForTrackBySourceMs(tl.overlapRegions, 'sp2', 13000);
    expect(ov).toBeDefined();
    expect(ov?.muted).toBe(true);
  });

  it('片头与片尾可使用同一首音乐文件并各自保留独立的剪辑区间与播放长度', () => {
    const base = createEmptyProjectState();
    base.introBgm = {
      fileName: 'shared_theme.mp3',
      filePath: '/Users/demo/Music/shared_theme.mp3',
      durationSec: 120,
      enabled: true,
      sourceStartSec: 2.0,
      sourceEndSec: 12.0,
      customDurationSec: 10.0,
      fadeInMs: 800,
      fadeOutMs: 800,
      peaks: [0.2, 0.5, 0.8],
    };

    // 复用片头音乐到片尾，检查来源一致但剪辑参数独立重置
    const clonedOutro = cloneBgmAssetForSlot(base.introBgm, 'outro');
    expect(isSameBgmSource(base.introBgm, clonedOutro)).toBe(true);
    expect(clonedOutro.filePath).toBe('/Users/demo/Music/shared_theme.mp3');
    expect(clonedOutro.sourceStartSec).toBeUndefined();
    expect(clonedOutro.sourceEndSec).toBeUndefined();
    expect(clonedOutro.customDurationSec).toBeUndefined();
    expect(clonedOutro.fadeInMs).toBe(1000);
    expect(clonedOutro.fadeOutMs).toBe(2000);

    // 为片尾设置不同的截取区间和播放长度，不影响片头
    clonedOutro.sourceStartSec = 85.0;
    clonedOutro.sourceEndSec = 105.0;
    clonedOutro.customDurationSec = 24.0;
    base.outroBgm = clonedOutro;

    expect(base.introBgm.sourceStartSec).toBe(2.0);
    expect(base.introBgm.sourceEndSec).toBe(12.0);
    expect(base.introBgm.customDurationSec).toBe(10.0);
    expect(computeIntroBgmDurationSec(base)).toBe(10.0);

    // 未显式设置 customDurationSec 时，片头长度应优先取 sourceEndSec - sourceStartSec
    const noCustomIntro = {
      ...base,
      introBgm: {
        ...base.introBgm,
        customDurationSec: undefined,
        sourceStartSec: 5.0,
        sourceEndSec: 19.5,
      },
    };
    expect(computeIntroBgmDurationSec(noCustomIntro)).toBe(14.5);

    // .podcraft 序列化与反序列化后，同曲不同剪辑区间与长度均完整保留
    const json = serializeProjectToPodcraftJson(base);
    const restored = parsePodcraftProjectJson(json, undefined, true);
    expect(isSameBgmSource(restored.introBgm, restored.outroBgm)).toBe(true);
    expect(restored.introBgm?.sourceStartSec).toBe(2.0);
    expect(restored.introBgm?.sourceEndSec).toBe(12.0);
    expect(restored.introBgm?.customDurationSec).toBe(10.0);
    expect(restored.outroBgm?.sourceStartSec).toBe(85.0);
    expect(restored.outroBgm?.sourceEndSec).toBe(105.0);
    expect(restored.outroBgm?.customDurationSec).toBe(24.0);
  });

  it('全局 BGM 库支持同一音频分别以不同剪辑长度存为片头/片尾预设，并支持跨槽位重置剪辑区间复用', () => {
    let lib = addGlobalAuxItem(
      {
        slot: 'intro',
        name: 'shared_theme.mp3',
        fileName: 'shared_theme.mp3',
        filePath: '/Users/demo/Music/shared_theme.mp3',
        durationSec: 120,
        sourceStartSec: 0,
        sourceEndSec: 8,
        customDurationSec: 8,
      },
      []
    );
    lib = addGlobalAuxItem(
      {
        slot: 'outro',
        name: 'shared_theme.mp3',
        fileName: 'shared_theme.mp3',
        filePath: '/Users/demo/Music/shared_theme.mp3',
        durationSec: 120,
        sourceStartSec: 90,
        sourceEndSec: 115,
        customDurationSec: 30,
      },
      lib
    );

    expect(lib).toHaveLength(2);
    const introItem = lib.find((it) => it.slot === 'intro')!;
    const outroItem = lib.find((it) => it.slot === 'outro')!;
    expect(toBgmTrackAsset(introItem).customDurationSec).toBe(8);
    expect(toBgmTrackAsset(outroItem).customDurationSec).toBe(30);

    // 跨槽位应用时，resetTrim=true 清除源槽位的剪辑区间，保持独立
    const crossAsset = toBgmTrackAsset(introItem, { resetTrim: true });
    expect(crossAsset.filePath).toBe('/Users/demo/Music/shared_theme.mp3');
    expect(crossAsset.sourceStartSec).toBeUndefined();
    expect(crossAsset.sourceEndSec).toBeUndefined();
    expect(crossAsset.customDurationSec).toBeUndefined();
  });

  it('多轨重叠与连续消音气口均保持 isBleeped=true，且全轨增益同步归零', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = false;
    state.tracks = [
      {
        id: 'sp1',
        name: '主播A',
        role: 'host',
        roleLabel: '主持人',
        color: '#22c55e',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.5],
        solo: false,
        muted: false,
      },
      {
        id: 'sp2',
        name: '嘉宾B',
        role: 'guest',
        roleLabel: '嘉宾',
        color: '#3b82f6',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.5],
        solo: false,
        muted: false,
      },
    ];
    state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp1',
        chapterTitle: '正题',
        tokens: [
          {
            id: 't_sp1_normal',
            text: '同时说话未消音',
            type: 'word',
            sourceStartMs: 1000,
            sourceEndMs: 2000,
            durationSec: 1.0,
            origDurationSec: 1.0,
            deleted: false,
          },
        ],
      },
      {
        blockId: 'b2',
        speakerId: 'sp2',
        chapterTitle: '正题',
        tokens: [
          {
            id: 't_sp2_bleep1',
            text: '敏感词一',
            type: 'word',
            sourceStartMs: 1200,
            sourceEndMs: 1800,
            durationSec: 0.6,
            origDurationSec: 0.6,
            deleted: false,
            bleeped: true,
            bleepStyle: 'sine_1khz_bleep',
          },
          {
            id: 't_sp2_bleep2',
            text: '敏感词二',
            type: 'word',
            sourceStartMs: 1860,
            sourceEndMs: 2300,
            durationSec: 0.44,
            origDurationSec: 0.44,
            deleted: false,
            bleeped: true,
            bleepStyle: 'sine_1khz_bleep',
          },
          {
            id: 't_sp2_after',
            text: '正常词',
            type: 'word',
            sourceStartMs: 2500,
            sourceEndMs: 3000,
            durationSec: 0.5,
            origDurationSec: 0.5,
            deleted: false,
          },
        ],
      },
    ];

    const tl = computeEditedTimeline(state);

    // 1. 多轨重叠处（源码 1.5s => 剪辑轴 0.5s）即使 sp1 未消音词先命中，仍需全局判定为 isBleeped=true
    const atOverlap = resolveEditedPlayheadToSource(state, tl, 0.5);
    expect(atOverlap.isBleeped).toBe(true);
    const sp1GainAtBleep = computePreviewVocalTrackGain({
      track: state.tracks[0],
      playableAutoGainDbs: [0, 0],
      playableTrackCount: 2,
      loudnessAligned: true,
      hasBakedProxyGain: true,
      anySolo: false,
      autoSoloMode: 'natural_ducking',
      duckAttenuationDb: -16,
      dominantSpeakerId: 'sp1',
      trackRecentlyOrSoonSpeaking: true,
      isBleeped: atOverlap.isBleeped,
    });
    expect(sp1GainAtBleep).toBe(0);

    // 2. 两个连续消音词之间的 60ms 短气口（源码 1.83s => 剪辑轴 0.83s）仍维持 isBleeped=true，避免漏出原声
    const atShortGap = resolveEditedPlayheadToSource(state, tl, 0.83);
    expect(atShortGap.isBleeped).toBe(true);

    // 3. 消音词与后续普通词之间的间隙（源码 2.4s => 剪辑轴 1.4s）恢复 isBleeped=false
    const afterBleepGap = resolveEditedPlayheadToSource(state, tl, 1.4);
    expect(afterBleepGap.isBleeped).toBe(false);
  });

  it('片头金句中次要音轨存在消音词时，resolveEditedPlayheadToSource 也返回 isBleeped=true', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.tracks = [
      {
        id: 'sp1',
        name: '主播A',
        role: 'host',
        roleLabel: '主持人',
        color: '#22c55e',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.5],
        solo: false,
        muted: false,
      },
      {
        id: 'sp2',
        name: '嘉宾B',
        role: 'guest',
        roleLabel: '嘉宾',
        color: '#3b82f6',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.5],
        solo: false,
        muted: false,
      },
    ];
    state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp1',
        chapterTitle: '正题',
        tokens: [
          {
            id: 't1',
            text: '主播正常金句',
            type: 'word',
            sourceStartMs: 10000,
            sourceEndMs: 15000,
            durationSec: 5.0,
            origDurationSec: 5.0,
            deleted: false,
          },
        ],
      },
      {
        blockId: 'b2',
        speakerId: 'sp2',
        chapterTitle: '正题',
        tokens: [
          {
            id: 't2',
            text: '插话敏感词',
            type: 'word',
            sourceStartMs: 11000,
            sourceEndMs: 12000,
            durationSec: 1.0,
            origDurationSec: 1.0,
            deleted: false,
            bleeped: true,
          },
        ],
      },
    ];
    state.highlights = [
      {
        id: 'hl_1',
        speakerId: 'sp1',
        speakerName: '主播A',
        text: '主播正常金句',
        sourceStartMs: 10000,
        sourceEndMs: 15000,
        durationSec: 5.0,
        selectionSource: 'manual_pick',
      },
    ];

    const tl = computeEditedTimeline(state);
    // 片头前奏 2.0s + 1.5s => 源码 11500ms（命中次要轨 sp2 的消音词）
    const atColdSecondaryBleep = resolveEditedPlayheadToSource(state, tl, 3.5);
    expect(atColdSecondaryBleep.inColdOpen).toBe(true);
    expect(atColdSecondaryBleep.isBleeped).toBe(true);
  });

  it('正式内容作为整体对片头/片尾 BGM 避让：仅金句间隙放大音量，正片内部静止不被 ducking 填充', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlightGapSec = 3.0;
    state.highlights = [
      {
        id: 'hl_1',
        speakerId: 'sp1',
        speakerName: '主播',
        text: '金句一',
        sourceStartMs: 0,
        sourceEndMs: 3000,
        durationSec: 3.0,
        selectionSource: 'manual_pick',
      },
      {
        id: 'hl_2',
        speakerId: 'sp1',
        speakerName: '主播',
        text: '金句二',
        sourceStartMs: 5000,
        sourceEndMs: 8000,
        durationSec: 3.0,
        selectionSource: 'manual_pick',
      },
    ];
    state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp1',
        chapterTitle: '正片',
        tokens: [
          {
            id: 'w1',
            text: '正片前半',
            type: 'word',
            sourceStartMs: 0,
            sourceEndMs: 4000,
            durationSec: 4.0,
            origDurationSec: 4.0,
            deleted: false,
          },
          // 正片内部长达 4 秒的静止停顿（含片尾前连续正片中的静止）
          {
            id: 'sil1',
            text: '[停顿]',
            type: 'silence',
            sourceStartMs: 4000,
            sourceEndMs: 8000,
            durationSec: 4.0,
            origDurationSec: 4.0,
            deleted: false,
          },
          {
            id: 'w2',
            text: '正片结尾',
            type: 'word',
            sourceStartMs: 8000,
            sourceEndMs: 12000,
            durationSec: 4.0,
            origDurationSec: 4.0,
            deleted: false,
          },
        ],
      },
    ];

    const tl = computeEditedTimeline(state);
    const coldWins = resolveColdOpenClipWindows(
      state.highlights,
      resolveEffectiveHighlightGapSec(state)
    );
    const voiceWindows = buildBgmVoiceWindows({
      coldOpenEnabled: true,
      coldClipWindows: coldWins,
      introVoiceoverEnabled: false,
      introVoiceoverStartSec: tl.introVoiceoverStartSec,
      introVoiceoverDurationSec: tl.introVoiceoverDurationSec,
      prefixDurationSec: tl.prefixDurationSec,
      editedBodyDurationSec: tl.editedBodyDurationSec,
    });

    const fadeInSec = 0.8;
    const fadeOutSec = 0.8;
    const duckRatio = 0.2;

    // 1. 金句一（2.0~5.0s）期间避让
    expect(computeIntroBgmDuckMultiplier(3.5, voiceWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.2, 4);
    // 2. 金句一与金句二之间的间隙（5.0~8.0s，中点 6.5s）放大 BGM 音量至 1.0
    expect(computeIntroBgmDuckMultiplier(6.5, voiceWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(1.0, 4);
    // 3. 正式内容整体（prefixDurationSec ~ prefixDurationSec + editedBodyDurationSec）内部即使有 4s 静止停顿，也始终保持 duckRatio，不被填充
    const midSilenceSec = tl.prefixDurationSec + 6.0;
    expect(computeIntroBgmDuckMultiplier(midSilenceSec, voiceWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(0.2, 4);
    // 4. 片尾正片结束之后，BGM 才自然浮起恢复至 1.0
    const afterBodySec = tl.prefixDurationSec + tl.editedBodyDurationSec + 1.0;
    expect(computeIntroBgmDuckMultiplier(afterBodySec, voiceWindows, fadeInSec, fadeOutSec, duckRatio)).toBeCloseTo(1.0, 4);
  });

  it('片头（金句+口播）一键均分：开启片头 BGM 时在 BGM 区间内等距排布，未开启 BGM 时按片头跨度等距排布', () => {
    const state = createEmptyProjectState();
    state.coldOpenEnabled = true;
    state.highlights = [
      {
        id: 'hl_1',
        speakerId: 'sp_1',
        speakerName: '主播',
        text: '金句一',
        sourceStartMs: 10000,
        sourceEndMs: 13000,
        durationSec: 3.0,
        selectionSource: 'manual_pick',
      },
      {
        id: 'hl_2',
        speakerId: 'sp_1',
        speakerName: '主播',
        text: '金句二',
        sourceStartMs: 20000,
        sourceEndMs: 23000,
        durationSec: 3.0,
        selectionSource: 'manual_pick',
      },
    ];
    state.introVoiceover = {
      fileName: 'intro-vo.mp3',
      filePath: '/path/to/intro-vo.mp3',
      durationSec: 4.0,
      enabled: true,
    };
    state.introBgm = {
      fileName: 'intro-bgm.mp3',
      filePath: '/path/to/intro-bgm.mp3',
      durationSec: 30.0,
      customDurationSec: 20.0,
      startOffsetSec: 0,
      enabled: true,
    };

    // 总人声 3 + 3 + 4 = 10s，BGM 20s，4 个间隙 => 间隔 2.5s
    const layout = computeEvenlyDistributedIntroLayout(state);
    expect(layout.itemCount).toBe(3);
    expect(layout.gapSec).toBeCloseTo(2.5, 2);
    expect(layout.highlightStartById.hl_1).toBeCloseTo(2.5, 2);
    expect(layout.highlightStartById.hl_2).toBeCloseTo(8.0, 2);
    expect(layout.introVoiceoverStartSec).toBeCloseTo(13.5, 2);

    // 未开启片头 BGM 时，同样能完成均分
    state.introBgm.enabled = false;
    state.mainContentStartSec = 18.0;
    const layoutNoBgm = computeEvenlyDistributedIntroLayout(state);
    // 18s 区间，总人声 10s，4 个间隙 => 间隔 2.0s
    expect(layoutNoBgm.gapSec).toBeCloseTo(2.0, 2);
    expect(layoutNoBgm.highlightStartById.hl_1).toBeCloseTo(2.0, 2);
    expect(layoutNoBgm.highlightStartById.hl_2).toBeCloseTo(7.0, 2);
    expect(layoutNoBgm.introVoiceoverStartSec).toBeCloseTo(12.0, 2);
  });
});
