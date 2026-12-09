import { describe, expect, it } from 'vitest';
import {
  createEmptyProjectState,
  removeSpeakerTrackFromProject,
} from '../data/emptyProject';
import { computeEditedTimeline } from '../engine/timelineEngine';
import type { PodcastProjectState, SpeakerTrack } from '../types/podcast';

function makeTrack(
  id: string,
  name: string,
  role: SpeakerTrack['role'] = 'host',
  isRef = false
): SpeakerTrack {
  return {
    id,
    name,
    role,
    roleLabel: isRef ? '参考轨' : role === 'host' ? '主持人' : '飞行嘉宾',
    color: isRef ? '#64748b' : '#3b82f6',
    filePath: `/tmp/${id}.wav`,
    sourceFilePath: `/tmp/${id}.wav`,
    sourceFileName: `${id}.wav`,
    durationMs: 10000,
    rawLufs: -18,
    autoGainDb: isRef ? 0 : 2,
    syncOffsetMs: 0,
    roomToneStartMs: 0,
    roomToneEndMs: 100,
    peaks: [0.2, 0.4, 0.3, 0.2],
    solo: false,
    muted: isRef,
    isRef,
  };
}

function buildMultiTrackProject(): PodcastProjectState {
  const base = createEmptyProjectState();
  return {
    ...base,
    savedPlayheadSec: 4.5,
    speakerFilter: 'sp_2',
    asrConfig: {
      ...base.asrConfig,
      designatedMixTrackIndex: 2,
    },
    tracks: [
      makeTrack('sp_1', '主播甲', 'host', false),
      makeTrack('sp_2', '嘉宾乙', 'guest', false),
      makeTrack('ref_3', '参考合并轨', 'ref', true),
    ],
    blocks: [
      {
        blockId: 'blk_1',
        speakerId: 'sp_1',
        chapterTitle: '主播甲开场',
        tokens: [
          {
            id: 't1',
            type: 'word',
            text: '欢迎',
            sourceStartMs: 0,
            sourceEndMs: 1000,
            durationSec: 1,
            origDurationSec: 1,
          },
          {
            id: 't2',
            type: 'word',
            text: '收听',
            sourceStartMs: 1000,
            sourceEndMs: 2000,
            durationSec: 1,
            origDurationSec: 1,
          },
        ],
        overlapNote: {
          id: 'ov_1',
          speakerId: 'sp_2',
          speakerName: '嘉宾乙',
          text: '嗯嗯',
          sourceStartMs: 1200,
          sourceEndMs: 1800,
          muted: false,
        },
      },
      {
        blockId: 'blk_2',
        speakerId: 'sp_2',
        chapterTitle: '嘉宾乙发言',
        tokens: [
          {
            id: 't3',
            type: 'word',
            text: '大家好',
            sourceStartMs: 2200,
            sourceEndMs: 3600,
            durationSec: 1.4,
            origDurationSec: 1.4,
          },
        ],
      },
    ],
    highlights: [
      {
        id: 'hl_1',
        speakerId: 'sp_1',
        speakerName: '主播甲',
        text: '欢迎收听',
        sourceStartMs: 0,
        sourceEndMs: 2000,
        durationSec: 2,
        selectionSource: 'manual_pick',
        mutedTrackIds: ['sp_2', 'ref_3'],
        partiallyMutedRanges: [
          { id: 'pm_1', trackId: 'sp_2', sourceStartMs: 200, sourceEndMs: 800 },
          { id: 'pm_2', trackId: 'ref_3', sourceStartMs: 900, sourceEndMs: 1200 },
        ],
      },
      {
        id: 'hl_2',
        speakerId: 'sp_2',
        speakerName: '嘉宾乙',
        text: '大家好',
        sourceStartMs: 2200,
        sourceEndMs: 3600,
        durationSec: 1.4,
        selectionSource: 'ai_auto',
      },
    ],
    trackMuteRanges: [
      { id: 'tm_1', trackId: 'sp_1', sourceStartMs: 500, sourceEndMs: 700 },
      { id: 'tm_2', trackId: 'sp_2', sourceStartMs: 2300, sourceEndMs: 2500 },
    ],
    documentAnnotations: [
      {
        id: 'ann_sp2_speaker',
        kind: 'color_mark',
        status: 'pending',
        markStyle: 'highlight',
        markColor: 'amber',
        tokenIds: ['t1'],
        sourceStartMs: 0,
        sourceEndMs: 1000,
        speakerId: 'sp_2',
        quoteText: '按 speakerId 关联 sp_2',
        authorName: '校对员',
        authorColor: '#f59e0b',
        createdAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'ann_only_t3',
        kind: 'suggest_delete',
        status: 'pending',
        markStyle: 'strikethrough',
        markColor: 'rose',
        tokenIds: ['t3'],
        sourceStartMs: 2200,
        sourceEndMs: 3600,
        speakerId: 'sp_1',
        quoteText: '仅包含被删 token t3',
        authorName: '校对员',
        authorColor: '#f43f5e',
        createdAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'ann_mixed',
        kind: 'suggest_highlight',
        status: 'pending',
        markStyle: 'underline',
        markColor: 'sky',
        tokenIds: ['t1', 't3'],
        sourceStartMs: 0,
        sourceEndMs: 3600,
        speakerId: 'sp_1',
        quoteText: '跨段批注且关联 hl_2',
        authorName: '校对员',
        authorColor: '#0ea5e9',
        linkedHighlightId: 'hl_2',
        createdAt: '2026-12-07T00:00:00Z',
      },
    ],
    shownotes: {
      episodeTitle: '测试单集',
      summary: '摘要',
      guests: [
        {
          id: 'g_1',
          trackId: 'sp_1',
          name: '主播甲',
          roleLabel: '主持人',
          contact: '',
          socialAccount: '',
          avatarStyle: 'mic',
          avatarBgColor: '#3b82f6',
          avatarSeed: '1',
        },
        {
          id: 'g_2',
          trackId: 'sp_2',
          name: '嘉宾乙',
          roleLabel: '飞行嘉宾',
          contact: '',
          socialAccount: '',
          avatarStyle: 'glasses',
          avatarBgColor: '#10b981',
          avatarSeed: '2',
        },
      ],
      timeline: [],
      activity: {
        title: '',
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
    },
  };
}

describe('removeSpeakerTrackFromProject', () => {
  it('cleans up tracks, blocks, overlapNotes, highlights, mute ranges, annotations, speakerFilter, shownotes guests, and shifts designatedMixTrackIndex', () => {
    const project = buildMultiTrackProject();
    const next = removeSpeakerTrackFromProject(project, 'sp_2');

    expect(next.tracks.map((t) => t.id)).toEqual(['sp_1', 'ref_3']);
    expect(next.blocks.map((b) => b.blockId)).toEqual(['blk_1']);
    expect(next.blocks[0].overlapNote).toBeUndefined();

    expect(next.highlights.map((h) => h.id)).toEqual(['hl_1']);
    expect(next.highlights[0].mutedTrackIds).toEqual(['ref_3']);
    expect(next.highlights[0].partiallyMutedRanges).toEqual([
      { id: 'pm_2', trackId: 'ref_3', sourceStartMs: 900, sourceEndMs: 1200 },
    ]);

    expect(next.trackMuteRanges?.map((mr) => mr.id)).toEqual(['tm_1']);

    expect(next.documentAnnotations?.map((a) => a.id)).toEqual(['ann_mixed']);
    expect(next.documentAnnotations?.[0].tokenIds).toEqual(['t1']);
    expect(next.documentAnnotations?.[0].linkedHighlightId).toBeUndefined();

    expect(next.speakerFilter).toBe('all');
    expect(next.shownotes?.guests.map((g) => g.trackId)).toEqual(['sp_1']);
    expect(next.asrConfig.designatedMixTrackIndex).toBe(1);
    expect(next.savedPlayheadSec).toBe(4.5);
  });

  it('removes a reference track without deleting speaker blocks or highlights and clears designatedMixTrackIndex when it matches', () => {
    const project = buildMultiTrackProject();
    const next = removeSpeakerTrackFromProject(project, 'ref_3');

    expect(next.tracks.map((t) => t.id)).toEqual(['sp_1', 'sp_2']);
    expect(next.blocks.map((b) => b.blockId)).toEqual(['blk_1', 'blk_2']);
    expect(next.highlights.map((h) => h.id)).toEqual(['hl_1', 'hl_2']);
    expect(next.highlights[0].mutedTrackIds).toEqual(['sp_2']);
    expect(next.highlights[0].partiallyMutedRanges?.map((r) => r.trackId)).toEqual(['sp_2']);
    expect(next.asrConfig.designatedMixTrackIndex).toBeNull();
  });

  it('clears project tracks and resets savedPlayheadSec to 0 when the last track is removed', () => {
    const base = createEmptyProjectState();
    const singleTrackProject: PodcastProjectState = {
      ...base,
      savedPlayheadSec: 3.2,
      tracks: [makeTrack('sp_1', '主播甲', 'host', false)],
      blocks: [
        {
          blockId: 'blk_1',
          speakerId: 'sp_1',
          chapterTitle: '开场',
          tokens: [
            {
              id: 't1',
              type: 'word',
              text: '你好',
              sourceStartMs: 0,
              sourceEndMs: 1000,
              durationSec: 1,
              origDurationSec: 1,
            },
          ],
        },
      ],
    };

    const next = removeSpeakerTrackFromProject(singleTrackProject, 'sp_1');
    expect(next.tracks).toEqual([]);
    expect(next.blocks).toEqual([]);
    expect(next.savedPlayheadSec).toBe(0);

    const tl = computeEditedTimeline(next);
    expect(tl.totalEditedDurationSec).toBe(0);
    expect(tl.playbackSpans).toEqual([]);
  });

  it('returns the exact same reference when trackId does not exist', () => {
    const project = buildMultiTrackProject();
    const next = removeSpeakerTrackFromProject(project, 'non_existent');
    expect(next).toBe(project);
  });

  it('produces a valid monotonic timeline for remaining tracks after removing one speaker', () => {
    const project = buildMultiTrackProject();
    const next = removeSpeakerTrackFromProject(project, 'sp_2');
    const tl = computeEditedTimeline(next);

    expect(tl.totalEditedDurationSec).toBeGreaterThan(0);
    expect(tl.playbackSpans.length).toBeGreaterThan(0);
    for (let i = 1; i < tl.playbackSpans.length; i++) {
      expect(tl.playbackSpans[i].editedStartSec).toBeGreaterThanOrEqual(
        tl.playbackSpans[i - 1].editedEndSec - 1e-6
      );
    }
  });
});
