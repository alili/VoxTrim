import { describe, expect, it } from 'vitest';
import {
  buildEditingRadarItems,
  buildTurnHudEnrichments,
  clampDeckFontSizePx,
  computeCutSplicePreview,
  detectRepeatedTokens,
  findAdjacentRadarItem,
  findHoverTokenSnapshot,
  resolveDeckTypography,
} from '../engine/editingHudEngine';
import { computeAutoFitTextStyle } from '../components/EditingHudDeck';
import { CutPointItem } from '../engine/cutAnalysisEngine';
import { MappedTokenTimeline, TimelineComputation } from '../engine/timelineEngine';
import { HighlightClip, SpeakerTrack, TranscriptBlock, TranscriptToken } from '../types/podcast';

function makeMappedToken(
  id: string,
  text: string,
  editedStartSec: number,
  editedEndSec: number,
  options?: Partial<TranscriptToken> & { speakerId?: string; blockId?: string }
): MappedTokenTimeline {
  const dur = Math.max(0.05, editedEndSec - editedStartSec);
  const tok: TranscriptToken = {
    id,
    type: options?.type ?? 'word',
    text,
    sourceStartMs: Math.round(editedStartSec * 1000),
    sourceEndMs: Math.round(editedEndSec * 1000),
    durationSec: dur,
    origDurationSec: dur,
    fillerTag: options?.fillerTag,
    deleted: options?.deleted,
    trackMuted: options?.trackMuted,
  };
  return {
    tokenId: id,
    blockId: options?.blockId ?? 'blk_1',
    speakerId: options?.speakerId ?? 'sp_1',
    editedStartSec,
    editedEndSec,
    effectiveSourceStartSec: editedStartSec,
    spanIndex: 0,
    token: tok,
  };
}

function makeTrack(id: string, name: string, color = '#3b82f6'): SpeakerTrack {
  return {
    id,
    name,
    role: 'host',
    roleLabel: '主播',
    color,
    rawLufs: -18,
    autoGainDb: 0,
    syncOffsetMs: 0,
    roomToneStartMs: 0,
    roomToneEndMs: 500,
    peaks: [0.3],
    solo: false,
    muted: false,
  };
}

describe('editingHudEngine', () => {
  it('detectRepeatedTokens 能识别连续重复词与跨口癖短语重说，且不误报合理叠词', () => {
    const tokens: MappedTokenTimeline[] = [
      makeMappedToken('t1', '哈哈，', 0.0, 0.4),
      makeMappedToken('t2', '谢谢', 0.4, 0.7),
      makeMappedToken('t3', '就是', 0.8, 1.0),
      makeMappedToken('t4', '就是', 1.05, 1.3),
      makeMappedToken('t5', '我觉得', 1.4, 1.7),
      makeMappedToken('t6', '今天', 1.7, 2.0),
      makeMappedToken('t7', '呃', 2.05, 2.2, { fillerTag: 'pure' }),
      makeMappedToken('t8', '我觉得', 2.25, 2.55),
      makeMappedToken('t9', '今天', 2.55, 2.85),
      // 不同说话人不误算重复
      makeMappedToken('t10', '今天', 2.9, 3.2, { speakerId: 'sp_2' }),
    ];

    const { repeatedTokenIds, groups } = detectRepeatedTokens(tokens);
    expect(repeatedTokenIds.has('t1')).toBe(false);
    expect(repeatedTokenIds.has('t2')).toBe(false);
    expect(repeatedTokenIds.has('t3')).toBe(true);
    expect(repeatedTokenIds.has('t4')).toBe(false);
    expect(repeatedTokenIds.has('t5')).toBe(true);
    expect(repeatedTokenIds.has('t6')).toBe(true);
    expect(repeatedTokenIds.has('t7')).toBe(true);
    expect(repeatedTokenIds.has('t8')).toBe(false);
    expect(repeatedTokenIds.has('t9')).toBe(false);
    expect(repeatedTokenIds.has('t10')).toBe(false);
    expect(groups).toHaveLength(2);
  });

  it('computeCutSplicePreview 能准确输出切后拼句与半字切割预警', () => {
    const tokens: MappedTokenTimeline[] = [
      makeMappedToken('w1', '我们', 0.0, 0.4),
      makeMappedToken('w2', '今天', 0.4, 0.8),
      makeMappedToken('w3', '呃其实', 0.8, 1.3),
      makeMappedToken('w4', '主要', 1.3, 1.7),
      makeMappedToken('w5', '聊效率', 1.7, 2.2),
    ];

    // 精确落在词隙：无半字警告
    const cleanCut = computeCutSplicePreview(tokens, 0.8, 1.3);
    expect(cleanCut).not.toBeNull();
    expect(cleanCut?.beforeText).toBe('我们今天');
    expect(cleanCut?.removedText).toBe('呃其实');
    expect(cleanCut?.afterText).toBe('主要聊效率');
    expect(cleanCut?.partialWordWarnings).toHaveLength(0);

    // 落在「今天」和「主要」内部超过 40ms：触发左右半字警告
    const partialCut = computeCutSplicePreview(tokens, 0.6, 1.5);
    expect(partialCut?.partialWordWarnings).toEqual([
      { side: 'left', wordText: '今天' },
      { side: 'right', wordText: '主要' },
    ]);

    // 纯静音选区
    const silenceOnly = computeCutSplicePreview(
      [makeMappedToken('s1', '', 0.0, 1.5, { type: 'silence' })],
      0.2,
      1.2
    );
    expect(silenceOnly?.isPureSilence).toBe(true);
    expect(silenceOnly?.removedText).toBe('纯静音 / 气口');
  });

  it('findHoverTokenSnapshot 能二分定位悬浮词及上下文', () => {
    const tokens: MappedTokenTimeline[] = [
      makeMappedToken('w1', '大家好，', 0.0, 0.5),
      makeMappedToken('s1', '', 0.5, 1.8, { type: 'silence' }),
      makeMappedToken('w2', '欢迎收听', 1.8, 2.4),
    ];
    const turnMap = new Map<string, number>([
      ['w1', 0],
      ['s1', 0],
      ['w2', 0],
    ]);

    const silSnap = findHoverTokenSnapshot(tokens, 1.1, turnMap);
    expect(silSnap?.isSilence).toBe(true);
    expect(silSnap?.focusText).toBe('⎵ 气口 1.3s');
    expect(silSnap?.beforeCtx).toBe('大家好，');
    expect(silSnap?.afterCtx).toBe('欢迎收听');

    const wordSnap = findHoverTokenSnapshot(tokens, 2.1, turnMap);
    expect(wordSnap?.isSilence).toBe(false);
    expect(wordSnap?.tokenId).toBe('w2');
  });

  it('buildEditingRadarItems 与 findAdjacentRadarItem 支持 5 类异常聚合与前后循环跳转', () => {
    const tracks = [makeTrack('sp_1', '主播A'), makeTrack('sp_2', '嘉宾B')];
    const mappedTokens: MappedTokenTimeline[] = [
      makeMappedToken('f1', '呃', 0.2, 0.4, { fillerTag: 'pure' }),
      makeMappedToken('f2', '那个', 0.45, 0.7, { fillerTag: 'pure' }),
      makeMappedToken('sil1', '', 1.0, 2.2, { type: 'silence' }),
      makeMappedToken('w1', '重点', 3.0, 3.5),
    ];
    const blocks: TranscriptBlock[] = [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '开场',
        tokens: mappedTokens.map((m) => m.token),
      },
    ];
    const timeline: TimelineComputation = {
      prefixDurationSec: 0,
      coldOpenDurationSec: 0,
      introBgmDurationSec: 0,
      introVoiceoverDurationSec: 0,
      introVoiceoverStartSec: 0,
      rawBodyDurationSec: 4,
      editedBodyDurationSec: 4,
      savedDurationSec: 0,
      totalEditedDurationSec: 4,
      playbackSpans: [],
      mappedTokens,
      blockEditedStartsSec: {},
      chapters: [],
      overlapRegions: [
        {
          id: 'ov_1',
          blockId: 'blk_1',
          editedStartSec: 2.5,
          editedEndSec: 2.9,
          sourceStartMs: 2500,
          sourceEndMs: 2900,
          primarySpeakerId: 'sp_1',
          primarySpeakerName: '主播A',
          secondarySpeakerId: 'sp_2',
          secondarySpeakerName: '嘉宾B',
          text: '对对',
          muted: false,
          keepFullVolume: false,
          decisionStatus: 'pending_decision',
        },
      ],
    };

    const radar = buildEditingRadarItems({
      blocks,
      timeline,
      tracks,
      repeatedGroups: [
        {
          id: 'rep_1',
          speakerId: 'sp_1',
          startSec: 0.05,
          endSec: 0.15,
          tokenIds: ['r1'],
          repeatedText: '我我',
          summary: '重复「我我」',
        },
      ],
      documentAnnotations: [
        {
          id: 'ann_1',
          kind: 'suggest_delete',
          status: 'pending',
          markStyle: 'strikethrough',
          markColor: 'rose',
          tokenIds: ['w1'],
          sourceStartMs: 3000,
          sourceEndMs: 3500,
          quoteText: '重点',
          authorName: '校对员',
          authorColor: '#f43f5e',
          createdAt: '2026-12-09T00:00:00Z',
        },
      ],
      highlights: [],
    });

    expect(radar.countsByKind).toEqual({
      repetition: 1,
      filler: 1,
      long_silence: 1,
      overlap_pending: 1,
      proofread: 1,
    });
    expect(radar.items.map((x) => x.kind)).toEqual([
      'repetition',
      'filler',
      'long_silence',
      'overlap_pending',
      'proofread',
    ]);

    expect(findAdjacentRadarItem(radar.items, 'all', 1.1, 'next')?.kind).toBe('overlap_pending');
    expect(findAdjacentRadarItem(radar.items, 'all', 1.1, 'prev')?.kind).toBe('long_silence');
    // 首尾回绕
    expect(findAdjacentRadarItem(radar.items, 'all', 3.5, 'next')?.kind).toBe('repetition');
    expect(findAdjacentRadarItem(radar.items, 'all', 0.0, 'prev')?.kind).toBe('proofread');
  });

  it('buildTurnHudEnrichments 能正确挂接切缝与金句', () => {
    const tokens = [
      makeMappedToken('t1', '这是第一句', 0.0, 1.5),
      makeMappedToken('t2', '这是金句内容非常精彩', 1.5, 4.0),
    ];
    const cuts: CutPointItem[] = [
      {
        id: 'cut_1',
        category: 'manual_delete',
        categoryLabel: '文稿删除',
        speakerId: 'sp_1',
        speakerName: '主播A',
        speakerRole: 'host',
        speakerColor: '#3b82f6',
        editedSec: 1.5,
        timeFormatted: '00:01',
        sourceStartMs: 1450,
        sourceEndMs: 1500,
        removedDurationSec: 0.5,
        removedSilenceSec: 0,
        removedWordCount: 1,
        removedText: '那个',
        summaryText: '删「那个」',
        reason: '删词',
        tokenIds: ['del_1'],
      },
    ];
    const highlights: HighlightClip[] = [
      {
        id: 'hl_1',
        speakerId: 'sp_1',
        speakerName: '主播A',
        text: '这是金句内容非常精彩',
        sourceStartMs: 1500,
        sourceEndMs: 4000,
        durationSec: 2.5,
        selectionSource: 'manual_pick',
      },
    ];

    const enrichments = buildTurnHudEnrichments({
      turns: [
        {
          turnKey: 'turn_1',
          speakerId: 'sp_1',
          editedStartSec: 0,
          editedEndSec: 4.0,
          tokens: tokens.map((mapped, flatIndex) => ({ mapped, flatIndex })),
          overlaps: [],
        },
      ],
      cutPoints: cuts,
      highlights,
      repeatedTokenIds: new Set(),
      pendingProofreadByTurn: new Map(),
    });

    const e = enrichments.get('turn_1');
    expect(e?.cutsAfterTokenId.get('t1')).toHaveLength(1);
    expect(e?.highlightTokenIds.has('t2')).toBe(true);
    expect(e?.cpm).toBeGreaterThan(150);
  });

  it('computeAutoFitTextStyle 在超长文本下严格守住最小字号兜底，未超长时精确应用设定字号', () => {
    const shortStyle = computeAutoFitTextStyle(24, 26, 220, 360, 22);
    expect(shortStyle?.fontSize).toBe('26px');

    const longFocusStyle = computeAutoFitTextStyle(480, 21, 176, 320, 17.5);
    expect(longFocusStyle?.fontSize).toBe('17.5px');

    const extremeNeighborStyle = computeAutoFitTextStyle(600, 17.5, 140, 220, 15.5);
    expect(extremeNeighborStyle?.fontSize).toBe('15.5px');

    // 即使传入极低值，硬兜底也绝不低于 14px
    const hardFloorStyle = computeAutoFitTextStyle(600, 16, 100, 200, 10);
    expect(hardFloorStyle?.fontSize).toBe('14px');
  });

  it('clampDeckFontSizePx 与 resolveDeckTypography 支持 14px–32px 连续调节与层级缩放', () => {
    expect(clampDeckFontSizePx(10)).toBe(14);
    expect(clampDeckFontSizePx(40)).toBe(32);
    expect(clampDeckFontSizePx(25)).toBe(25);

    const typo28 = resolveDeckTypography(28);
    expect(typo28.focusBasePx).toBe(28);
    expect(typo28.focusMinPx).toBeGreaterThanOrEqual(22);
    expect(typo28.neighborBasePx).toBeGreaterThan(20);
    expect(typo28.farNeighborPx).toBeGreaterThanOrEqual(18);
    expect(typo28.horizontalFontScale).toBeGreaterThan(1.4);
  });
});
