import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { computePreviewVocalTrackGain } from '../engine/audioPreviewEngine';
import { computeEditedTimeline } from '../engine/timelineEngine';
import { computeTrackWaveformSimilarityInRange } from '../engine/waveformSimilarity';
import type { SpeakerTrack } from '../types/podcast';

function makeTrack(id: string, name: string, peaks: number[], durationMs = 2000): SpeakerTrack {
  return {
    id,
    name,
    role: id === 'sp_1' ? 'host' : 'guest',
    roleLabel: id === 'sp_1' ? '主持人' : '嘉宾',
    color: id === 'sp_1' ? '#3b82f6' : '#f59e0b',
    durationMs,
    rawLufs: -18,
    autoGainDb: 0,
    syncOffsetMs: 0,
    roomToneStartMs: 0,
    roomToneEndMs: 200,
    peaks,
    solo: false,
    muted: false,
  };
}

describe('waveformSimilarity and hard_mute overlap classification', () => {
  it('classifies attenuated & delayed same-source envelope as bleed_crosstalk', () => {
    // 100 bins over 2000ms (20ms/bin)
    const priPeaks = Array.from({ length: 100 }, (_, i) => {
      const syllable = Math.sin(i * 0.45) * 0.35 + Math.cos(i * 0.19) * 0.2;
      return Math.max(0.05, Math.min(0.95, 0.45 + syllable));
    });
    // Loud crosstalk (65% amplitude) delayed by 1 bin (20ms)
    const bleedPeaks = priPeaks.map((_, i) => {
      const srcIdx = Math.max(0, i - 1);
      return Number((priPeaks[srcIdx] * 0.65).toFixed(4));
    });

    const pri = makeTrack('sp_1', '主播', priPeaks, 2000);
    const sec = makeTrack('sp_2', '嘉宾', bleedPeaks, 2000);

    const res = computeTrackWaveformSimilarityInRange(pri, sec, 200, 1800, 'same_room_sync');
    expect(res.sufficientData).toBe(true);
    expect(res.similarity).toBeGreaterThanOrEqual(0.72);
    expect(res.classification).toBe('bleed_crosstalk');
  });

  it('classifies independent speech envelopes as distinct_speech', () => {
    const priPeaks = Array.from({ length: 100 }, (_, i) =>
      i % 20 < 10 ? 0.78 : 0.08
    );
    const secPeaks = Array.from({ length: 100 }, (_, i) =>
      (i + 10) % 20 < 10 ? 0.72 : 0.09
    );

    const pri = makeTrack('sp_1', '主播', priPeaks, 2000);
    const sec = makeTrack('sp_2', '嘉宾', secPeaks, 2000);

    const res = computeTrackWaveformSimilarityInRange(pri, sec, 200, 1800, 'same_room_sync');
    expect(res.sufficientData).toBe(true);
    expect(res.similarity).toBeLessThan(0.72);
    expect(res.classification).toBe('distinct_speech');
  });

  it('returns sufficientData=false and distinct_speech when peaks are empty or flat', () => {
    const pri = makeTrack('sp_1', '主播', [], 2000);
    const flat = makeTrack('sp_2', '嘉宾', new Array(60).fill(0.5), 2000);
    const res = computeTrackWaveformSimilarityInRange(pri, flat, 200, 1500, 'same_room_sync');
    expect(res.sufficientData).toBe(false);
    expect(res.classification).toBe('distinct_speech');
  });

  it('suppresses loud similar bleed and marks distinct speech as pending_decision in hard_mute mode', () => {
    const priPeaks = Array.from({ length: 100 }, (_, i) =>
      Math.max(0.06, Math.min(0.95, 0.45 + Math.sin(i * 0.45) * 0.38))
    );
    // 0..800ms: loud similar bleed (0.65x); 1050..2000ms: distinct opposite rhythm speech
    const secPeaks = Array.from({ length: 100 }, (_, i) => {
      if (i < 40) return Number((priPeaks[Math.max(0, i - 1)] * 0.65).toFixed(4));
      return i % 8 < 4 ? 0.82 : 0.08;
    });

    const project = createEmptyProjectState();
    project.autoSoloMode = 'hard_mute';
    project.tracks = [
      {
        ...makeTrack('sp_1', '主播', priPeaks, 2000),
        detectedSegments: [{ startMs: 0, endMs: 2000, isSilence: false }],
      },
      {
        ...makeTrack('sp_2', '嘉宾', secPeaks, 2000),
        detectedSegments: [
          { startMs: 100, endMs: 700, isSilence: false },
          { startMs: 1100, endMs: 1900, isSilence: false },
        ],
      },
    ];
    project.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '正片',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '第一段话',
            sourceStartMs: 50,
            sourceEndMs: 750,
            durationSec: 0.7,
            origDurationSec: 0.7,
          },
          {
            id: 'w2',
            type: 'word',
            text: '第二段话',
            sourceStartMs: 1050,
            sourceEndMs: 1950,
            durationSec: 0.9,
            origDurationSec: 0.9,
          },
        ],
        overlapNote: {
          id: 'ov_explicit_bleed',
          speakerId: 'sp_2',
          speakerName: '嘉宾',
          text: '串音句',
          sourceStartMs: 100,
          sourceEndMs: 700,
          muted: false,
        },
      },
    ];

    const tl = computeEditedTimeline(project);
    const bleedOv = tl.overlapRegions.find((o) => o.id === 'ov_explicit_bleed');
    expect(bleedOv?.decisionStatus).toBe('auto_bleed_suppressed');

    const distinctOv = tl.overlapRegions.find((o) => o.sourceStartMs >= 1000);
    expect(distinctOv).toBeDefined();
    expect(distinctOv?.decisionStatus).toBe('pending_decision');

    // Preview gain: auto_bleed_suppressed is ducked to 0.06, pending_decision keeps full volume (1.0)
    const bleedGain = computePreviewVocalTrackGain({
      track: project.tracks[1],
      playableAutoGainDbs: [0, 0],
      playableTrackCount: 2,
      loudnessAligned: false,
      hasBakedProxyGain: false,
      anySolo: false,
      autoSoloMode: 'hard_mute',
      duckAttenuationDb: -20,
      recordingMode: 'same_room_sync',
      dominantSpeakerId: 'sp_1',
      trackRecentlyOrSoonSpeaking: true,
      activeOverlap: bleedOv,
    });
    expect(bleedGain).toBeLessThan(0.08);

    const distinctGain = computePreviewVocalTrackGain({
      track: project.tracks[1],
      playableAutoGainDbs: [0, 0],
      playableTrackCount: 2,
      loudnessAligned: false,
      hasBakedProxyGain: false,
      anySolo: false,
      autoSoloMode: 'hard_mute',
      duckAttenuationDb: -20,
      recordingMode: 'same_room_sync',
      dominantSpeakerId: 'sp_1',
      trackRecentlyOrSoonSpeaking: true,
      activeOverlap: distinctOv,
    });
    expect(distinctGain).toBeGreaterThan(0.85);

    // User decision updates decisionStatus
    project.blocks[0].overlapNote!.keepFullVolume = true;
    const tlKept = computeEditedTimeline(project);
    expect(tlKept.overlapRegions.find((o) => o.id === 'ov_explicit_bleed')?.decisionStatus).toBe(
      'kept_both'
    );

    project.blocks[0].overlapNote!.keepFullVolume = false;
    project.blocks[0].overlapNote!.muted = true;
    const tlMuted = computeEditedTimeline(project);
    expect(tlMuted.overlapRegions.find((o) => o.id === 'ov_explicit_bleed')?.decisionStatus).toBe(
      'muted_secondary'
    );
  });

  it('requires higher secondary vocal level for pending_decision and admits very loud distinct speech', () => {
    // 100 bins over 2000ms (20ms/bin)
    const priPeaks = Array.from({ length: 100 }, (_, i) => {
      if (i < 50) return i % 10 < 5 ? 0.85 : 0.12;
      return i % 10 < 5 ? 0.94 : 0.15;
    });

    // First half [0..1000ms]: dissimilar but relatively low-level bleed (peak ~0.18, rms < 0.09) -> NOT pending_decision
    // Second half [1000..2000ms]: very loud distinct speech (peak ~0.46, rms ~0.31) even vs loud primary (0.94) -> pending_decision
    const secPeaks = Array.from({ length: 100 }, (_, i) => {
      if (i < 50) return (i + 5) % 10 < 5 ? 0.18 : 0.04;
      return (i + 5) % 10 < 5 ? 0.46 : 0.08;
    });

    const project = createEmptyProjectState();
    project.autoSoloMode = 'hard_mute';
    project.tracks = [
      {
        ...makeTrack('sp_1', '主播', priPeaks, 2000),
        detectedSegments: [{ startMs: 0, endMs: 2000, isSilence: false }],
      },
      {
        ...makeTrack('sp_2', '嘉宾', secPeaks, 2000),
        detectedSegments: [
          { startMs: 100, endMs: 800, isSilence: false },
          { startMs: 1100, endMs: 1900, isSilence: false },
        ],
      },
    ];
    project.blocks = [
      {
        blockId: 'b_strict',
        speakerId: 'sp_1',
        chapterTitle: '正片',
        tokens: [
          {
            id: 'w_low',
            type: 'word',
            text: '前半段话',
            sourceStartMs: 50,
            sourceEndMs: 850,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
          {
            id: 'w_high',
            type: 'word',
            text: '后半段话',
            sourceStartMs: 1050,
            sourceEndMs: 1950,
            durationSec: 0.9,
            origDurationSec: 0.9,
          },
        ],
        overlapNote: {
          id: 'ov_low_energy',
          speakerId: 'sp_2',
          speakerName: '嘉宾',
          text: '轻声漏音',
          sourceStartMs: 100,
          sourceEndMs: 800,
          muted: false,
        },
      },
    ];

    const tl = computeEditedTimeline(project);
    const lowEnergyOv = tl.overlapRegions.find((o) => o.id === 'ov_low_energy');
    expect(lowEnergyOv).toBeDefined();
    expect(lowEnergyOv?.decisionStatus).toBe('auto_bleed_suppressed');

    const loudDistinctOv = tl.overlapRegions.find((o) => o.sourceStartMs >= 1000);
    expect(loudDistinctOv).toBeDefined();
    expect(loudDistinctOv?.decisionStatus).toBe('pending_decision');
  });
});
