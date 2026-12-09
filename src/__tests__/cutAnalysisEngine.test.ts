import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import {
  applyEditingHabitProfileConfig,
  buildEditingHabitProfileConfig,
  computeEditedCoverageBands,
  computeTimelineCutIntervalSec,
  CUT_CATEGORY_META,
  CUT_CATEGORY_ORDER,
  extractAllCutPoints,
  generateCutAnalysisReport,
  isPanoramaCutView,
  undoCutPoint,
} from '../engine/cutAnalysisEngine';
import { computeEditedTimeline } from '../engine/timelineEngine';
import { PodcastProjectState } from '../types/podcast';

function buildTestProject(): PodcastProjectState {
  const base = createEmptyProjectState();
  return {
    ...base,
    projectTitle: '机密内部访谈测试工程',
    tracks: [
      {
        id: 'sp_host',
        name: '主持人张三',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        filePath: '/Users/secret/host_audio.wav',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.2, 0.4, 0.3],
        solo: false,
        muted: false,
      },
      {
        id: 'sp_guest',
        name: '嘉宾李四',
        role: 'guest',
        roleLabel: '嘉宾',
        color: '#10b981',
        filePath: '/Users/secret/guest_audio.wav',
        rawLufs: -18,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.3, 0.5, 0.2],
        solo: false,
        muted: false,
      },
    ],
    blocks: [
      {
        blockId: 'b1',
        speakerId: 'sp_host',
        chapterTitle: '开场',
        tokens: [
          {
            id: 't1',
            type: 'word',
            text: '欢迎收听',
            sourceStartMs: 0,
            sourceEndMs: 800,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 't2',
            type: 'silence',
            text: '',
            sourceStartMs: 800,
            sourceEndMs: 2400,
            durationSec: 1.6,
            origDurationSec: 1.6,
            deleted: true,
          },
          {
            id: 't3',
            type: 'word',
            text: '呃',
            sourceStartMs: 2400,
            sourceEndMs: 2900,
            durationSec: 0.5,
            origDurationSec: 0.5,
            fillerTag: 'pure',
            deleted: true,
          },
          {
            id: 't4',
            type: 'word',
            text: '本期聊机密商业数据。',
            sourceStartMs: 2900,
            sourceEndMs: 4900,
            durationSec: 2.0,
            origDurationSec: 2.0,
          },
        ],
      },
      {
        blockId: 'b2',
        speakerId: 'sp_guest',
        chapterTitle: '正题',
        tokens: [
          {
            id: 'g1',
            type: 'word',
            text: '那个',
            sourceStartMs: 5000,
            sourceEndMs: 5450,
            durationSec: 0.45,
            origDurationSec: 0.45,
            fillerTag: 'pure',
            deleted: true,
          },
          {
            id: 'g2',
            type: 'silence',
            text: '',
            sourceStartMs: 5450,
            sourceEndMs: 6850,
            durationSec: 0.2,
            origDurationSec: 1.4,
          },
          {
            id: 'g3',
            type: 'word',
            text: '我觉得今年增长了35%。',
            sourceStartMs: 6850,
            sourceEndMs: 9250,
            durationSec: 2.4,
            origDurationSec: 2.4,
          },
          {
            id: 'g4',
            type: 'word',
            text: '私有废话片段',
            sourceStartMs: 9250,
            sourceEndMs: 10250,
            durationSec: 1.0,
            origDurationSec: 1.0,
            deleted: true,
            cutByWaveform: true,
          },
        ],
      },
    ],
    trackMuteRanges: [
      {
        id: 'tm1',
        trackId: 'sp_host',
        sourceStartMs: 6000,
        sourceEndMs: 6600,
      },
    ],
  };
}

describe('cutAnalysisEngine', () => {
  it('extracts all cut points including deleted tokens, tightened pauses, and track mutes', () => {
    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);

    expect(cuts.length).toBe(5);
    // Should include silence+filler group, filler, pause_tighten, waveform_cut, and track_mute
    const categories = cuts.map((c) => c.category);
    expect(categories).toContain('filler');
    expect(categories).toContain('pause_tighten');
    expect(categories).toContain('waveform_cut');
    expect(categories).toContain('track_mute');

    const tightened = cuts.find((c) => c.category === 'pause_tighten')!;
    expect(tightened.removedDurationSec).toBeCloseTo(1.2, 2);
    expect(tightened.summaryText).toContain('1.40s → 0.20s');
  });

  it('undoes deleted tokens, tightened pauses, and track mute ranges cleanly', () => {
    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);

    // Undo tightened pause
    const tightCut = cuts.find((c) => c.category === 'pause_tighten')!;
    const afterTightUndo = undoCutPoint(state, tightCut);
    const restoredG2 = afterTightUndo.blocks[1].tokens.find((t) => t.id === 'g2')!;
    expect(restoredG2.durationSec).toBeCloseTo(1.4, 2);

    // Undo waveform cut
    const waveCut = cuts.find((c) => c.category === 'waveform_cut')!;
    const afterWaveUndo = undoCutPoint(afterTightUndo, waveCut);
    const restoredG4 = afterWaveUndo.blocks[1].tokens.find((t) => t.id === 'g4')!;
    expect(restoredG4.deleted).toBe(false);
    expect(restoredG4.cutByWaveform).toBe(false);

    // Undo track mute
    const muteCut = cuts.find((c) => c.category === 'track_mute')!;
    const afterMuteUndo = undoCutPoint(afterWaveUndo, muteCut);
    expect(afterMuteUndo.trackMuteRanges?.length).toBe(0);
  });

  it('generates cut analysis report and speaker expression suggestions', () => {
    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);
    const report = generateCutAnalysisReport(state, timeline, cuts);

    expect(report.totalCutCount).toBe(5);
    expect(report.savedDurationSec).toBeGreaterThan(4.5);
    expect(report.compressionRatioPct).toBeGreaterThan(0);
    expect(report.speakerSuggestions.length).toBe(2);
    expect(report.speakerSuggestions[0].suggestions.length).toBeGreaterThan(0);
  });

  it('exports privacy-safe editing habit config without episode content/names/paths and applies it back', () => {
    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);
    const config = buildEditingHabitProfileConfig(state, timeline, cuts);

    const serialized = JSON.stringify(config);
    expect(serialized).not.toContain('机密商业数据');
    expect(serialized).not.toContain('私有废话片段');
    expect(serialized).not.toContain('主持人张三');
    expect(serialized).not.toContain('嘉宾李四');
    expect(serialized).not.toContain('/Users/secret/');
    expect(serialized).not.toContain('机密内部访谈测试工程');

    expect(config.schema).toBe('podcraft-editing-habit-profile');
    expect(config.editingRationale.length).toBeGreaterThanOrEqual(4);
    expect(config.observedMetricsSummary.anonymizedRoleStats.map((r) => r.roleKey)).toEqual([
      'host_1',
      'guest_1',
    ]);

    // Apply loaded config to a fresh project
    const fresh = createEmptyProjectState();
    config.automationParams.stripSilenceThresholdSec = 0.72;
    config.automationParams.cutPrerollSec = 1.5;
    const { nextState, appliedProfile } = applyEditingHabitProfileConfig(fresh, config);
    expect(nextState.stripSilenceThresholdSec).toBe(0.72);
    expect(nextState.cutPrerollSec).toBe(1.5);
    expect(appliedProfile.cutPrerollSec).toBe(1.5);
  });

  it('provides distinct category metadata colors and timeline cut intervals for sidebar & waveform sync', () => {
    const colors = new Set(CUT_CATEGORY_ORDER.map((cat) => CUT_CATEGORY_META[cat].color));
    expect(colors.size).toBe(CUT_CATEGORY_ORDER.length);
    for (const cat of CUT_CATEGORY_ORDER) {
      expect(CUT_CATEGORY_META[cat].label.length).toBeGreaterThan(0);
      expect(CUT_CATEGORY_META[cat].shortLabel.length).toBeGreaterThan(0);
    }

    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);
    const muteCut = cuts.find((c) => c.category === 'track_mute');
    const fillerCut = cuts.find((c) => c.category === 'filler');
    expect(muteCut).toBeDefined();
    expect(fillerCut).toBeDefined();

    const muteSpan = computeTimelineCutIntervalSec(muteCut!);
    expect(muteSpan.isSpan).toBe(true);
    expect(muteSpan.endSec).toBeGreaterThan(muteSpan.startSec);

    const fillerSpan = computeTimelineCutIntervalSec(fillerCut!);
    expect(fillerSpan.isSpan).toBe(false);
    expect(fillerSpan.endSec).toBe(fillerSpan.startSec);
  });

  it('aggregates per-speaker cut category breakdown in analysis report', () => {
    const state = buildTestProject();
    const timeline = computeEditedTimeline(state);
    const report = generateCutAnalysisReport(state, timeline);

    const host = report.speakerSuggestions.find((s) => s.speakerId === 'sp_host');
    const guest = report.speakerSuggestions.find((s) => s.speakerId === 'sp_guest');
    expect(host).toBeDefined();
    expect(guest).toBeDefined();

    expect(host!.categoryBreakdown.some((b) => b.category === 'filler' && b.count >= 1)).toBe(true);
    expect(host!.categoryBreakdown.some((b) => b.category === 'track_mute' && b.count >= 1)).toBe(true);
    expect(guest!.categoryBreakdown.some((b) => b.category === 'filler' && b.count >= 1)).toBe(true);
    expect(guest!.categoryBreakdown.some((b) => b.category === 'pause_tighten' && b.count >= 1)).toBe(true);
    expect(guest!.categoryBreakdown.some((b) => b.category === 'waveform_cut' && b.count >= 1)).toBe(true);

    const hostSumCount = host!.categoryBreakdown.reduce((s, b) => s + b.count, 0);
    const guestSumCount = guest!.categoryBreakdown.reduce((s, b) => s + b.count, 0);
    expect(hostSumCount).toBe(host!.cutCount);
    expect(guestSumCount).toBe(guest!.cutCount);
  });

  it('respects showCutMarkers toggle and renders full cutPoints whenever lit', async () => {
    const { resolveCutMarkerRenderMode } = await import('../engine/cutAnalysisEngine');
    expect(resolveCutMarkerRenderMode(false, true, 10)).toBe('hidden');
    expect(resolveCutMarkerRenderMode(false, false, 10)).toBe('hidden');
    expect(resolveCutMarkerRenderMode(false, true, 0)).toBe('hidden');
    expect(resolveCutMarkerRenderMode(true, true, 5)).toBe('overview');
    expect(resolveCutMarkerRenderMode(true, false, 5)).toBe('overview');
    expect(resolveCutMarkerRenderMode(true, true, 0)).toBe('standard');
    expect(resolveCutMarkerRenderMode(true, false, 0)).toBe('standard');
  });

  it('aligns cut intervals with bodyOffsetSec when intro prefix exists', () => {
    const base = buildTestProject();
    const withPrefix: PodcastProjectState = {
      ...base,
      coldOpenEnabled: false,
      introVoiceover: {
        enabled: true,
        fileName: 'intro.wav',
        filePath: '/Users/secret/intro.wav',
        durationSec: 6,
      },
    };
    const timeline = computeEditedTimeline(withPrefix);
    expect(timeline.prefixDurationSec).toBeCloseTo(6, 2);

    const cuts = extractAllCutPoints(withPrefix, timeline);
    const fillerCut = cuts.find((c) => c.category === 'filler' && c.speakerId === 'sp_host')!;
    const muteCut = cuts.find((c) => c.category === 'track_mute')!;
    const tightCut = cuts.find((c) => c.category === 'pause_tighten')!;

    expect(fillerCut.editedSec).toBeGreaterThanOrEqual(6);
    const bodyFiller = computeTimelineCutIntervalSec(fillerCut, timeline.prefixDurationSec);
    expect(bodyFiller.startSec).toBeCloseTo(fillerCut.editedSec - timeline.prefixDurationSec, 2);
    expect(bodyFiller.startSec).toBeLessThan(2.0);

    const bodyMute = computeTimelineCutIntervalSec(muteCut, timeline.prefixDurationSec);
    expect(bodyMute.isSpan).toBe(true);
    expect(bodyMute.startSec).toBeCloseTo(muteCut.editedSec - timeline.prefixDurationSec, 2);
    expect(bodyMute.endSec).toBeGreaterThan(bodyMute.startSec);

    const bodyTight = computeTimelineCutIntervalSec(tightCut, timeline.prefixDurationSec);
    expect(bodyTight.isSpan).toBe(true);
    expect(bodyTight.startSec).toBeCloseTo(tightCut.editedSec - timeline.prefixDurationSec, 2);
  });

  it('projects unsorted and overlapping multi-track mute ranges individually without index drift', () => {
    const base = buildTestProject();
    const state: PodcastProjectState = {
      ...base,
      trackMuteRanges: [
        // 乱序且与另一轨区间在时间上重叠
        { id: 'tm_late', trackId: 'sp_guest', sourceStartMs: 7000, sourceEndMs: 7800 },
        { id: 'tm_early', trackId: 'sp_host', sourceStartMs: 3000, sourceEndMs: 3600 },
        { id: 'tm_overlap_guest', trackId: 'sp_guest', sourceStartMs: 3100, sourceEndMs: 3500 },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline).filter((c) => c.category === 'track_mute');
    expect(cuts).toHaveLength(3);

    const early = cuts.find((c) => c.muteRangeIds?.includes('tm_early'))!;
    const late = cuts.find((c) => c.muteRangeIds?.includes('tm_late'))!;
    const ovGuest = cuts.find((c) => c.muteRangeIds?.includes('tm_overlap_guest'))!;

    expect(early.editedSec).toBeLessThan(late.editedSec);
    expect(early.editedEndSec).toBeDefined();
    expect(early.editedEndSec! - early.editedSec).toBeCloseTo(0.6, 1);
    expect(ovGuest.editedSec).toBeCloseTo(early.editedSec + 0.1, 1);
  });

  it('locates deleted token cuts at the actual playbackSpan seam when __gapkeep_ silence precedes them', () => {
    const base = createEmptyProjectState();
    const state: PodcastProjectState = {
      ...base,
      tracks: [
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
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 'sp1',
          chapterTitle: '正题',
          tokens: [
            {
              id: 'w1',
              type: 'word',
              text: '第一句',
              sourceStartMs: 0,
              sourceEndMs: 1000,
              durationSec: 1.0,
              origDurationSec: 1.0,
            },
            {
              id: 'w2__gapkeep_1',
              type: 'silence',
              text: '',
              sourceStartMs: 1000,
              sourceEndMs: 1800,
              durationSec: 0.8,
              origDurationSec: 0.8,
              gapBeforeSec: 0,
            },
            {
              id: 'w_del',
              type: 'word',
              text: '删掉的词',
              sourceStartMs: 1800,
              sourceEndMs: 2800,
              durationSec: 1.0,
              origDurationSec: 1.0,
              deleted: true,
              cutByWaveform: true,
            },
            {
              id: 'w2',
              type: 'word',
              text: '第二句',
              sourceStartMs: 2800,
              sourceEndMs: 3800,
              durationSec: 1.0,
              origDurationSec: 1.0,
              gapBeforeSec: 0,
            },
          ],
        },
      ],
    };

    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);
    expect(cuts).toHaveLength(1);
    // 真实接缝在 w1(1.0s) + __gapkeep_1(0.8s) = 1.8s 处
    expect(cuts[0].editedSec).toBeCloseTo(1.8, 2);
  });

  it('detects panorama view and merges edited coverage bands while leaving unedited regions blank', () => {
    expect(isPanoramaCutView(1, 600)).toBe(true);
    expect(isPanoramaCutView(2.0, 300)).toBe(true);
    expect(isPanoramaCutView(10, 180)).toBe(true);
    expect(isPanoramaCutView(10, 45)).toBe(false);
    expect(isPanoramaCutView(150, 12)).toBe(false);

    const base = buildTestProject();
    const cuts = [
      {
        id: 'c1',
        category: 'silence' as const,
        categoryLabel: '空白切除',
        speakerId: 'sp1',
        speakerName: '主播',
        speakerRole: 'host' as const,
        speakerColor: '#3b82f6',
        editedSec: 25,
        timeFormatted: '00:25',
        sourceStartMs: 25000,
        sourceEndMs: 26000,
        removedDurationSec: 1,
        removedSilenceSec: 1,
        removedWordCount: 0,
        removedText: '',
        summaryText: '',
        reason: '',
        tokenIds: [],
      },
      {
        id: 'c2',
        category: 'filler' as const,
        categoryLabel: '口癖/卡壳',
        speakerId: 'sp1',
        speakerName: '主播',
        speakerRole: 'host' as const,
        speakerColor: '#f59e0b',
        editedSec: 40,
        timeFormatted: '00:40',
        sourceStartMs: 41000,
        sourceEndMs: 41500,
        removedDurationSec: 0.5,
        removedSilenceSec: 0,
        removedWordCount: 1,
        removedText: '呃',
        summaryText: '',
        reason: '',
        tokenIds: [],
      },
      {
        id: 'c3',
        category: 'waveform_cut' as const,
        categoryLabel: '波形精剪',
        speakerId: 'sp1',
        speakerName: '主播',
        speakerRole: 'host' as const,
        speakerColor: '#10b981',
        editedSec: 405,
        timeFormatted: '06:45',
        sourceStartMs: 406500,
        sourceEndMs: 408000,
        removedDurationSec: 1.5,
        removedSilenceSec: 0,
        removedWordCount: 3,
        removedText: '测试词',
        summaryText: '',
        reason: '',
        tokenIds: [],
      },
    ];
    void base;
    const bands = computeEditedCoverageBands(cuts, 600, 5, 30);
    // 前两处 (20s, 35s) 间距 <= 30s 应合并成 1 段，第 3 处 (400s) 独立成第 2 段，中间 40s~396s 留白
    expect(bands).toHaveLength(2);
    expect(bands[0].cutCount).toBe(2);
    expect(bands[1].cutCount).toBe(1);
    expect(bands[0].endRatio).toBeLessThan(0.1);
    expect(bands[1].startRatio).toBeGreaterThan(0.6);
  });

  it('summarizes preview listen progress and total duration in cut analysis report', () => {
    const base = createEmptyProjectState();
    const state: PodcastProjectState = {
      ...base,
      projectTitle: '预览进度汇总测试',
      previewListenTotalSec: 95.5,
      previewMaxReachedSec: 3,
      previewLastPositionSec: 2,
      tracks: [
        {
          id: 'sp1',
          name: '主播',
          role: 'host',
          roleLabel: '主播',
          color: '#10b981',
          filePath: '/tmp/a.wav',
          audioUrl: '',
          durationMs: 6000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 0,
          peaks: [],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 'sp1',
          chapterTitle: '正题',
          tokens: [
            {
              id: 'w1',
              type: 'word',
              text: '第一句',
              sourceStartMs: 0,
              sourceEndMs: 6000,
              durationSec: 6.0,
              origDurationSec: 6.0,
            },
          ],
        },
      ],
    };
    const timeline = computeEditedTimeline(state);
    const report = generateCutAnalysisReport(state, timeline);
    expect(report.previewListenProgress.totalListenSec).toBe(95.5);
    expect(report.previewListenProgress.maxReachedSec).toBe(3);
    expect(report.previewListenProgress.lastPositionSec).toBe(2);
    expect(report.previewListenProgress.coveragePct).toBe(50);
  });

  it('keeps waveform-trimmed silence as waveform_cut rather than pause_tighten and restores it on undo', () => {
    const base = createEmptyProjectState();
    const state: PodcastProjectState = {
      ...base,
      tracks: [
        {
          id: 'sp1',
          name: '主播',
          role: 'host',
          roleLabel: '主持人 Host',
          color: '#3b82f6',
          durationMs: 4000,
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 0,
          peaks: [],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 'sp1',
          chapterTitle: '正题',
          tokens: [
            {
              id: 'w1',
              type: 'word',
              text: '你好',
              sourceStartMs: 0,
              sourceEndMs: 1000,
              durationSec: 1.0,
              origDurationSec: 1.0,
            },
            {
              id: 's_wave',
              type: 'silence',
              text: '[空白 1.5s]',
              sourceStartMs: 1500,
              sourceEndMs: 2500,
              durationSec: 1.0,
              origDurationSec: 1.5,
              subwordTrimmed: true,
            },
          ],
        },
      ],
    };

    const timeline = computeEditedTimeline(state);
    const cuts = extractAllCutPoints(state, timeline);
    expect(cuts).toHaveLength(1);
    expect(cuts[0].category).toBe('waveform_cut');
    expect(cuts[0].categoryLabel).toBe('波形精剪');
    expect(cuts[0].removedDurationSec).toBeCloseTo(0.5, 2);

    const restoredState = undoCutPoint(state, cuts[0]);
    const restoredTok = restoredState.blocks[0].tokens[1];
    expect(restoredTok.durationSec).toBeCloseTo(1.5, 2);
    expect(restoredTok.sourceStartMs).toBe(1000);
    expect(restoredTok.subwordTrimmed).toBe(false);
  });
});
