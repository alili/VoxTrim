import { describe, expect, it } from 'vitest';
import {
  buildDefaultTrackMappings,
  identifyAudioHardware,
  resolveTrackDisplaySpeakerName,
  syncTrackMappingsToSpeakerCount,
} from '../engine/audioHardwareProfiles';
import {
  aggregateLiveUtterances,
  isSpeakerConfirmedUtterance,
} from '../engine/liveTranscriptAggregator';
import type { LiveSpeaker, LiveUtterance } from '../types/liveSession';

describe('audioHardwareProfiles', () => {
  it('identifies Zoom PodTrak P4 / P4next and supports 4-6 independent tracks', () => {
    const p4next4ch = identifyAudioHardware('ZOOM PodTrak P4next Audio', 4);
    expect(p4next4ch.kind).toBe('zoom_p4next');
    expect(p4next4ch.brand).toBe('Zoom');
    expect(p4next4ch.supportsMultitrack).toBe(true);
    expect(p4next4ch.channels).toHaveLength(4);
    expect(p4next4ch.channels.every((c) => c.defaultEnabled)).toBe(true);
    expect(p4next4ch.channels.map((c) => c.defaultLabel)).toEqual([
      'Mic 1',
      'Mic 2',
      'Mic 3',
      'Mic 4',
    ]);

    const p46ch = identifyAudioHardware('Zoom PodTrak P4', 6);
    expect(p46ch.kind).toBe('zoom_p4');
    expect(p46ch.channels).toHaveLength(6);
    expect(p46ch.channels.every((c) => c.defaultEnabled)).toBe(true);
    expect(p46ch.channels.map((c) => c.defaultLabel)).toEqual([
      'Mic 1',
      'Mic 2',
      'Mic 3',
      'Mic 4',
      'USB/远端 5',
      'USB/远端 6',
    ]);
    expect(p46ch.badgeText).toContain('6路分轨');
  });

  it('identifies legacy 14ch RØDECaster Pro Multitrack with 4-6 tracks skipping Ch1-2 Main Mix', () => {
    const profile14 = identifyAudioHardware('RØDECaster Pro Multitrack', 14);
    expect(profile14.kind).toBe('rodecaster_multitrack');
    expect(profile14.brand).toBe('RØDE');
    expect(profile14.supportsMultitrack).toBe(true);
    expect(profile14.channels[0].defaultEnabled).toBe(false);
    expect(profile14.channels[1].defaultEnabled).toBe(false);
    const enabled = profile14.channels.filter((c) => c.defaultEnabled);
    expect(enabled.map((c) => c.channelIndex)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(enabled.map((c) => c.defaultLabel)).toEqual([
      'Mic 1',
      'Mic 2',
      'Mic 3',
      'Mic 4',
      '远端/USB 5',
      '远端/USB 6',
    ]);

    const profileUnprobed = identifyAudioHardware('RØDECaster Pro Multitrack', 0);
    expect(profileUnprobed.channels).toHaveLength(8);
    expect(profileUnprobed.channels.filter((c) => c.defaultEnabled)).toHaveLength(6);
    expect(profileUnprobed.badgeText).toContain('6路分轨');
  });

  it('identifies RØDECaster Pro Main Multitrack 20ch layout with Ch 1 / 3 / 5 / 7 / 9', () => {
    const main20 = identifyAudioHardware('RODECaster Pro Main Multitrack', 20);
    expect(main20.kind).toBe('rodecaster_multitrack');
    expect(main20.brand).toBe('RØDE');
    expect(main20.supportsMultitrack).toBe(true);
    expect(main20.expectedChannels).toBe(20);
    expect(main20.channels.slice(0, 5).map((c) => c.channelIndex)).toEqual([0, 2, 4, 6, 8]);
    expect(main20.channels[0]).toMatchObject({
      channelIndex: 0,
      defaultLabel: 'Main Mix (Ch 1)',
      defaultEnabled: false,
    });
    const enabled20 = main20.channels.filter((c) => c.defaultEnabled);
    expect(enabled20.map((c) => c.channelIndex)).toEqual([2, 4, 6, 8]);
    expect(enabled20.map((c) => c.defaultLabel)).toEqual([
      'Mic 1 (Ch 3)',
      'Mic 2 (Ch 5)',
      'Mic 3 (Ch 7)',
      'Mic 4 (Ch 9)',
    ]);
    expect(main20.badgeText).toContain('Ch 3/5/7/9');

    const pro2 = identifyAudioHardware('RØDECaster Pro II Main Multitrack', 0);
    expect(pro2.expectedChannels).toBe(20);
    expect(pro2.channels.filter((c) => c.defaultEnabled).map((c) => c.channelIndex)).toEqual([
      2, 4, 6, 8,
    ]);
  });

  it('identifies RØDE Wireless PRO as 2-channel L/R split device', () => {
    const profile = identifyAudioHardware('RODE Wireless PRO RX', 2);
    expect(profile.kind).toBe('rode_wireless_split');
    expect(profile.brand).toBe('RØDE');
    expect(profile.supportsMultitrack).toBe(true);
    expect(profile.channels).toHaveLength(2);
    expect(profile.channels[0].defaultLabel).toContain('TX 1');
    expect(profile.channels[1].defaultLabel).toContain('TX 2');
  });

  it('identifies generic multi-channel interface vs mono mic', () => {
    const multi = identifyAudioHardware('Focusrite Scarlett 4i4 USB', 4);
    expect(multi.kind).toBe('generic_multitrack');
    expect(multi.supportsMultitrack).toBe(true);
    expect(multi.channels).toHaveLength(4);

    const mono = identifyAudioHardware('MacBook Pro 麦克风', 1);
    expect(mono.kind).toBe('mono_mic');
    expect(mono.supportsMultitrack).toBe(false);
  });

  it('keeps built-in, placeholder, and non-multitrack 2ch/array mics as mono_mic', () => {
    const nonMultitrackCases: Array<[string, number]> = [
      ['MacBook Pro 麦克风', 2],
      ['MacBook Air Microphone', 2],
      ['Built-in Microphone', 2],
      ['内建麦克风', 2],
      ['Microphone Array (Realtek(R) Audio)', 4],
      ['默认 - MacBook Pro 麦克风', 2],
      ['Default', 2],
      ['', 2],
      ['AirPods Pro', 2],
      ['USB Webcam', 2],
      ['Dell Monitor Audio', 2],
    ];
    for (const [label, ch] of nonMultitrackCases) {
      const profile = identifyAudioHardware(label, ch);
      expect(profile.kind).toBe('mono_mic');
      expect(profile.supportsMultitrack).toBe(false);
      expect(profile.channels).toHaveLength(1);
    }
  });

  it('recognizes external 2ch multitrack interfaces/wireless receivers and 3+ch external devices', () => {
    const external2chLabels = [
      'Focusrite Scarlett 2i2',
      '默认 - Focusrite Scarlett 2i2',
      'DJI Mic 2',
      'Hollyland Lark Max',
      'MOTU M2',
      '聚合设备',
    ];
    for (const label of external2chLabels) {
      const profile = identifyAudioHardware(label, 2);
      expect(profile.kind).toBe('generic_multitrack');
      expect(profile.supportsMultitrack).toBe(true);
      expect(profile.channels).toHaveLength(2);
    }

    const custom4ch = identifyAudioHardware('Custom Audio Box', 4);
    expect(custom4ch.kind).toBe('generic_multitrack');
    expect(custom4ch.supportsMultitrack).toBe(true);
    expect(custom4ch.channels).toHaveLength(4);
  });

  it('builds default track-to-speaker mappings for P4next', () => {
    const profile = identifyAudioHardware('Zoom P4next', 4);
    const speakers: LiveSpeaker[] = [
      { id: 'spk_self', name: '主持人', role: 'self' },
      { id: 'spk_other_1', name: '嘉宾A', role: 'counterpart' },
    ];
    const mappings = buildDefaultTrackMappings(profile, speakers);
    expect(mappings).toHaveLength(4);
    expect(mappings[0]).toMatchObject({
      channelIndex: 0,
      enabled: true,
      speakerId: 'spk_self',
      speakerName: '主持人',
      role: 'self',
    });
    expect(mappings[1]).toMatchObject({
      channelIndex: 1,
      enabled: true,
      speakerId: 'spk_other_1',
      speakerName: '嘉宾A',
      role: 'counterpart',
    });
    expect(mappings[2].speakerId).toBe('spk_other_3');
    expect(mappings[2].speakerName).toBe('');
    expect(mappings[3].speakerId).toBe('spk_other_4');
    expect(mappings[3].speakerName).toBe('');

    const emptyMappings = buildDefaultTrackMappings(profile, []);
    expect(emptyMappings.every((m) => m.speakerName === '')).toBe(true);
  });

  it('treats hardware track speakerSource as confirmed and high priority in aggregator', () => {
    const utt: LiveUtterance = {
      id: 'u_1',
      text: '欢迎收听本期播客',
      startMs: 0,
      endMs: 2000,
      speakerId: 'spk_self',
      speakerSource: 'track',
      speakerReason: '硬件音轨 Mic 1 主导',
    };
    expect(isSpeakerConfirmedUtterance(utt)).toBe(true);
    const blocks = aggregateLiveUtterances([utt]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].isSpeakerConfirmed).toBe(true);
    expect(blocks[0].isUncertain).toBe(false);
    expect(blocks[0].speakerSource).toBe('track');
  });

  it('assigns unique speakerIds to disabled channels without colliding with enabled speakers', () => {
    const profile = identifyAudioHardware('RØDECaster Pro II Multitrack', 20);
    const mappings = buildDefaultTrackMappings(profile, []);
    const disabled = mappings.filter((m) => !m.enabled);
    const enabled = mappings.filter((m) => m.enabled);
    expect(disabled.length).toBeGreaterThanOrEqual(2);
    const enabledIds = new Set(enabled.map((m) => m.speakerId));
    for (const d of disabled) {
      expect(enabledIds.has(d.speakerId)).toBe(false);
    }
    expect(new Set(disabled.map((m) => m.speakerId)).size).toBe(disabled.length);
  });

  it('syncs enabled track count directly with selected speaker count while skipping Main Mix first', () => {
    const p4next = identifyAudioHardware('ZOOM PodTrak P4next Audio', 6);
    const baseP4 = buildDefaultTrackMappings(p4next, []);
    const twoPeople = syncTrackMappingsToSpeakerCount(baseP4, 2, { hasHost: true });
    expect(twoPeople.filter((m) => m.enabled).map((m) => m.channelLabel)).toEqual([
      'Mic 1',
      'Mic 2',
    ]);
    expect(twoPeople[0].role).toBe('self');
    expect(twoPeople[1].role).toBe('counterpart');

    const threeNoHost = syncTrackMappingsToSpeakerCount(twoPeople, 3, { hasHost: false });
    expect(threeNoHost.filter((m) => m.enabled).map((m) => m.channelLabel)).toEqual([
      'Mic 1',
      'Mic 2',
      'Mic 3',
    ]);
    expect(threeNoHost.filter((m) => m.enabled).every((m) => m.role === 'counterpart')).toBe(true);

    // RØDECaster Pro Main Multitrack 应跳过 Ch1 Main Mix 与辅助通道，按 Ch 3/5/7/9 启用 Mic 1..N
    const rode = identifyAudioHardware('RODECaster Pro Main Multitrack', 20);
    const baseRode = buildDefaultTrackMappings(rode, []);
    const rodeTwo = syncTrackMappingsToSpeakerCount(baseRode, 2, { hasHost: true });
    expect(rodeTwo.filter((m) => m.enabled).map((m) => m.channelIndex)).toEqual([2, 4]);
    expect(rodeTwo.filter((m) => m.enabled).map((m) => m.channelLabel)).toEqual([
      'Mic 1 (Ch 3)',
      'Mic 2 (Ch 5)',
    ]);
    expect(rodeTwo[0].enabled).toBe(false);

    const rodeFour = syncTrackMappingsToSpeakerCount(baseRode, 4, { hasHost: true });
    expect(rodeFour.filter((m) => m.enabled).map((m) => m.channelIndex)).toEqual([2, 4, 6, 8]);
  });

  it('resolves display speaker names from explicit mapping, host/guest form fields, or channel fallback', () => {
    const profile = identifyAudioHardware('Zoom P4next', 4);
    const mappings = syncTrackMappingsToSpeakerCount(buildDefaultTrackMappings(profile, []), 3, {
      hasHost: true,
    });
    expect(
      resolveTrackDisplaySpeakerName(mappings[0], 0, {
        hasHost: true,
        selfName: '主播小李',
        counterpartNames: ['嘉宾A', '嘉宾B'],
      })
    ).toBe('主播小李');
    expect(
      resolveTrackDisplaySpeakerName(mappings[1], 0, {
        hasHost: true,
        selfName: '主播小李',
        counterpartNames: ['嘉宾A', '嘉宾B'],
      })
    ).toBe('嘉宾A');
    expect(
      resolveTrackDisplaySpeakerName({ ...mappings[2], speakerName: '特邀嘉宾' }, 1, {
        hasHost: true,
        selfName: '主播小李',
        counterpartNames: ['嘉宾A', '嘉宾B'],
      })
    ).toBe('特邀嘉宾');
  });
});
