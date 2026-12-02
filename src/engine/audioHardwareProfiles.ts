import type { LiveSpeaker } from '../types/liveSession';

export type AudioHardwareKind =
  | 'zoom_p4next'
  | 'zoom_p4'
  | 'zoom_multitrack'
  | 'rodecaster_multitrack'
  | 'rodecaster_stereo'
  | 'rode_wireless_split'
  | 'rode_generic'
  | 'generic_multitrack'
  | 'mono_mic';

export interface HardwareChannelPreset {
  channelIndex: number;
  defaultLabel: string;
  defaultEnabled: boolean;
  roleHint: 'host' | 'guest';
}

export interface DetectedHardwareProfile {
  kind: AudioHardwareKind;
  brand: 'Zoom' | 'RØDE' | 'Generic';
  displayName: string;
  badgeText: string;
  supportsMultitrack: boolean;
  expectedChannels: number;
  detectedChannels: number;
  note?: string;
  channels: HardwareChannelPreset[];
}

export interface TrackSpeakerMapping {
  channelIndex: number;
  channelLabel: string;
  enabled: boolean;
  speakerId: string;
  speakerName: string;
  role: 'self' | 'counterpart';
}

function buildGenericChannels(count: number, prefix = '音轨'): HardwareChannelPreset[] {
  const safeCount = Math.max(1, Math.min(16, count));
  const out: HardwareChannelPreset[] = [];
  for (let i = 0; i < safeCount; i++) {
    out.push({
      channelIndex: i,
      defaultLabel: `${prefix} ${i + 1}`,
      defaultEnabled: i < 6,
      roleHint: i === 0 ? 'host' : 'guest',
    });
  }
  return out;
}

const DEFAULT_DEVICE_PREFIX_RE = /^(default|默认|通讯|communications)\s*[-–—:]\s*/i;
const PLACEHOLDER_MIC_LABEL_RE =
  /^(default|默认|默认麦克风|系统默认|麦克风\s*\d*|microphone\s*\d*)$/i;
const BUILTIN_OR_NON_MULTITRACK_RE =
  /macbook|\bimac\b|mac\s*mini|mac\s*studio|mac\s*pro|studio\s*display|pro\s*display|built-?in|internal\s*(?:mic|microphone|audio)|内建麦克风|内置麦克风|电脑麦克风|系统麦克风|realtek|microphone\s*array|麦克风阵列|intel.*smart\s*sound|high\s*definition\s*audio|conexant|amd\s*audio|stereo\s*mix|立体声混音|laptop\s*mic|pc\s*mic|airpods|earpods|\biphone\b|\bipad\b|continuity|hands-?free|facetime|webcam|headset|耳机麦克风|蓝牙/i;
const EXTERNAL_MULTITRACK_LABEL_RE =
  /focusrite|scarlett|clarett|motu|audient|\bevo\s*\d|universal\s*audio|\bvolt\s*\d|apollo|presonus|audiobox|steinberg|\bur\d{2}|behringer|\bumc\d+|tascam|mixcast|\bssl\s*\d|solid\s*state\s*logic|yamaha\s*(?:ag|mg)|m-?audio|apogee|antelope|\brme\b|babyface|arturia|minifuse|komplete\s*audio|mackie|soundcraft|roland|allen\s*&\s*heath|elgato\s*wave|maono|fifine|alctron|lewitt|shure.*(?:mvx|motiv)|sound\s*blaster|dji\s*mic|hollyland|\blark\b|saramonic|\bblink\b|\bboya\b|comica|sennheiser|wireless|一拖二|无线麦|领夹麦|usb\s*audio\s*codec|audio\s*interface|multitrack|multi-?track|aggregate|blackhole|loopback|mixer|podcaster|声卡|调音台|话放|多轨|聚合设备|\b[2468]i[2468]\b|\b[2468]x[2468]\b|\b[2468]\s*ch\b/i;

/**
 * 判断设备名称是否属于电脑内置麦克风、主板板载、显示器/摄像头/耳机或通用占位名等非外接多路设备。
 */
export function isBuiltInOrNonMultitrackMic(deviceLabel: string): boolean {
  const raw = (deviceLabel || '').trim();
  if (!raw) return true;
  const stripped = raw.replace(DEFAULT_DEVICE_PREFIX_RE, '').trim();
  const candidates = stripped && stripped !== raw ? [stripped] : [raw];
  return candidates.some(
    (name) => PLACEHOLDER_MIC_LABEL_RE.test(name) || BUILTIN_OR_NON_MULTITRACK_RE.test(name)
  );
}

/**
 * 判断设备名称是否明确指向外接多路声卡、双通道无线麦接收器、调音台或聚合设备。
 */
export function isExternalMultitrackDeviceLabel(deviceLabel: string): boolean {
  const raw = (deviceLabel || '').trim();
  if (!raw) return false;
  const stripped = raw.replace(DEFAULT_DEVICE_PREFIX_RE, '').trim();
  return EXTERNAL_MULTITRACK_LABEL_RE.test(raw) || EXTERNAL_MULTITRACK_LABEL_RE.test(stripped);
}

/**
 * 根据系统暴露的音频输入设备名称与探测到的声道数，识别录音硬件型号并给出推荐音轨映射。
 */
export function identifyAudioHardware(
  deviceLabel: string,
  detectedChannelCount = 0
): DetectedHardwareProfile {
  const label = (deviceLabel || '').trim();
  const chCount = Math.max(0, Math.floor(detectedChannelCount));

  // 1. Zoom PodTrak P4next / P4
  if (/zoom.*p4\s*next|p4\s*next|podtrak\s*p4\s*next/i.test(label)) {
    const count = chCount >= 2 ? Math.min(chCount, 8) : 6;
    const enableSix = chCount >= 6;
    const channels: HardwareChannelPreset[] = [];
    for (let i = 0; i < Math.min(count, 6); i++) {
      channels.push({
        channelIndex: i,
        defaultLabel: i < 4 ? `Mic ${i + 1}` : `USB/远端 ${i + 1}`,
        defaultEnabled: i < 4 || enableSix,
        roleHint: i === 0 ? 'host' : 'guest',
      });
    }
    const activeCount = channels.filter((c) => c.defaultEnabled).length;
    return {
      kind: 'zoom_p4next',
      brand: 'Zoom',
      displayName: 'Zoom PodTrak P4next',
      badgeText: `Zoom P4next · ${activeCount}路分轨 (支持4-6路)`,
      supportsMultitrack: count >= 2,
      expectedChannels: Math.max(4, Math.min(6, count)),
      detectedChannels: chCount,
      note:
        chCount === 1
          ? '当前系统仅暴露了 1 声道，请在 P4next USB 设置或 macOS「音频 MIDI 设置」中确认多轨输出模式。'
          : '已识别 Zoom P4next 多轨输入，支持 4-6 路独立音轨自动对应不同发言人角色。',
      channels,
    };
  }

  if (/podtrak\s*p4|zoom\s*p4\b/i.test(label)) {
    const count = chCount >= 2 ? Math.min(chCount, 8) : 6;
    const enableSix = chCount >= 6;
    const channels: HardwareChannelPreset[] = [];
    for (let i = 0; i < Math.min(count, 6); i++) {
      channels.push({
        channelIndex: i,
        defaultLabel: i < 4 ? `Mic ${i + 1}` : `USB/远端 ${i + 1}`,
        defaultEnabled: i < 4 || enableSix,
        roleHint: i === 0 ? 'host' : 'guest',
      });
    }
    const activeCount = channels.filter((c) => c.defaultEnabled).length;
    return {
      kind: 'zoom_p4',
      brand: 'Zoom',
      displayName: 'Zoom PodTrak P4',
      badgeText: `Zoom P4 · ${activeCount}路分轨 (支持4-6路)`,
      supportsMultitrack: count >= 2,
      expectedChannels: Math.max(4, Math.min(6, count)),
      detectedChannels: chCount,
      note: '已识别 Zoom PodTrak P4 多轨输入，支持 4-6 路独立音轨按人分角色录制。',
      channels,
    };
  }

  if (/zoom.*(p8|h6|h8|f3|f6|f8|l-?8|l-?12|uac)/i.test(label)) {
    const count = chCount >= 2 ? chCount : 4;
    return {
      kind: 'zoom_multitrack',
      brand: 'Zoom',
      displayName: label || 'Zoom 多轨录音机',
      badgeText: `Zoom 多轨 · ${count}声道`,
      supportsMultitrack: count >= 2,
      expectedChannels: count,
      detectedChannels: chCount,
      channels: buildGenericChannels(count, 'Input'),
    };
  }

  // 2. RØDE 系列
  if (/r[oø]decaster/i.test(label)) {
    const isMultitrackName = /multitrack|multi-track/i.test(label);
    const isDuo = /\bduo\b/i.test(label);
    const isMainMultitrackLayout =
      !isDuo &&
      (/main\s*multi-?track/i.test(label) || /pro\s*(?:ii|2)\b/i.test(label) || chCount >= 16);
    const micCount = isDuo ? 2 : 4;
    const maxActiveTracks = isDuo ? 2 : 6;

    if (isMainMultitrackLayout) {
      const total = chCount >= 4 ? Math.min(chCount, 20) : 20;
      const slots: Array<{
        channelIndex: number;
        defaultLabel: string;
        defaultEnabled: boolean;
        roleHint: 'host' | 'guest';
      }> = [
        { channelIndex: 0, defaultLabel: 'Main Mix (Ch 1)', defaultEnabled: false, roleHint: 'host' },
        { channelIndex: 2, defaultLabel: 'Mic 1 (Ch 3)', defaultEnabled: true, roleHint: 'host' },
        { channelIndex: 4, defaultLabel: 'Mic 2 (Ch 5)', defaultEnabled: true, roleHint: 'guest' },
        { channelIndex: 6, defaultLabel: 'Mic 3 (Ch 7)', defaultEnabled: true, roleHint: 'guest' },
        { channelIndex: 8, defaultLabel: 'Mic 4 (Ch 9)', defaultEnabled: true, roleHint: 'guest' },
        { channelIndex: 10, defaultLabel: 'Bluetooth 蓝牙 (Ch 11)', defaultEnabled: false, roleHint: 'guest' },
        { channelIndex: 12, defaultLabel: 'SMART Pads 音效垫 (Ch 13)', defaultEnabled: false, roleHint: 'guest' },
        { channelIndex: 14, defaultLabel: 'USB 1 Main (Ch 15)', defaultEnabled: false, roleHint: 'guest' },
        { channelIndex: 16, defaultLabel: 'USB 1 Chat (Ch 17)', defaultEnabled: false, roleHint: 'guest' },
        { channelIndex: 18, defaultLabel: 'USB 2 (Ch 19)', defaultEnabled: false, roleHint: 'guest' },
      ];
      const channels = slots.filter((s) => s.channelIndex < total);
      const enabledCount = channels.filter((c) => c.defaultEnabled).length;
      return {
        kind: 'rodecaster_multitrack',
        brand: 'RØDE',
        displayName: 'RØDECaster Pro Main Multitrack',
        badgeText: `RØDECaster Pro Main Multitrack · ${enabledCount}路麦 (Ch 3/5/7/9)`,
        supportsMultitrack: true,
        expectedChannels: total,
        detectedChannels: chCount,
        note: '已按 20 通道默认布局识别 Ch 1 (Main Mix) 与 Ch 3 / 5 / 7 / 9 (Mic 1–4 独立麦)，并列出 Fader 5–9 远端/音效通道按需勾选。',
        channels,
      };
    }

    if (isMultitrackName || chCount >= 4) {
      const total = chCount >= 4 ? Math.min(chCount, 16) : 2 + maxActiveTracks;
      const channels: HardwareChannelPreset[] = [
        { channelIndex: 0, defaultLabel: 'Main Mix L (混音)', defaultEnabled: false, roleHint: 'host' },
        { channelIndex: 1, defaultLabel: 'Main Mix R (混音)', defaultEnabled: false, roleHint: 'guest' },
      ];
      for (let i = 2; i < total; i++) {
        const trackIdx = i - 1;
        const isMic = trackIdx <= micCount;
        const isExtraTrack = !isMic && trackIdx <= maxActiveTracks;
        let defaultLabel = `轨道 ${i + 1}`;
        if (isMic) {
          defaultLabel = `Mic ${trackIdx}`;
        } else if (isExtraTrack) {
          defaultLabel = `远端/USB ${trackIdx}`;
        }
        channels.push({
          channelIndex: i,
          defaultLabel,
          defaultEnabled: isMic || isExtraTrack,
          roleHint: trackIdx === 1 ? 'host' : 'guest',
        });
      }
      const enabledCount = channels.filter((c) => c.defaultEnabled).length;
      return {
        kind: 'rodecaster_multitrack',
        brand: 'RØDE',
        displayName: isDuo ? 'RØDECaster Duo (多轨)' : 'RØDECaster Pro (多轨)',
        badgeText: isDuo
          ? `RØDECaster Duo · ${enabledCount}轨独立麦`
          : `RØDECaster Pro · ${enabledCount}路分轨 (支持4-6路)`,
        supportsMultitrack: true,
        expectedChannels: total,
        detectedChannels: chCount,
        note: isDuo
          ? '已跳过 Ch1-2 主混音轨，默认启用独立 Mic 音轨按人分角色。'
          : '已跳过 Ch1-2 主混音轨，支持 4-6 路独立音轨（Mic 1-4 + 远端/USB）分角色录制。',
        channels,
      };
    }

    const stereoCount = chCount >= 2 ? chCount : 2;
    return {
      kind: 'rodecaster_stereo',
      brand: 'RØDE',
      displayName: label || 'RØDECaster (立体声)',
      badgeText: 'RØDECaster · 立体声',
      supportsMultitrack: stereoCount >= 2,
      expectedChannels: 2,
      detectedChannels: chCount,
      note: '当前为立体声主输出，如需 4-6 路独立分角色请在设备列表选择「RØDECaster Multitrack」。',
      channels: [
        { channelIndex: 0, defaultLabel: '左声道 (L)', defaultEnabled: true, roleHint: 'host' },
        { channelIndex: 1, defaultLabel: '右声道 (R)', defaultEnabled: true, roleHint: 'guest' },
      ],
    };
  }

  if (/r[oø]de.*wireless|wireless\s*(pro|go\s*ii|go\s*2|me)/i.test(label)) {
    const count = chCount >= 2 ? Math.min(chCount, 4) : 2;
    return {
      kind: 'rode_wireless_split',
      brand: 'RØDE',
      displayName: 'RØDE Wireless (双通道分轨)',
      badgeText: 'RØDE Wireless · L/R 双角色',
      supportsMultitrack: count >= 2,
      expectedChannels: 2,
      detectedChannels: chCount,
      note: '请在接收器中开启 Split（分离）模式：左声道对应发射器 1，右声道对应发射器 2。',
      channels: [
        { channelIndex: 0, defaultLabel: 'TX 1 (左声道)', defaultEnabled: true, roleHint: 'host' },
        { channelIndex: 1, defaultLabel: 'TX 2 (右声道)', defaultEnabled: true, roleHint: 'guest' },
      ],
    };
  }

  if (/\br[oø]de\b|ai-?1|ai-?micro|streamer\s*x|nt-?usb/i.test(label)) {
    const count = chCount >= 2 ? Math.min(chCount, 8) : 2;
    return {
      kind: 'rode_generic',
      brand: 'RØDE',
      displayName: label || 'RØDE 音频设备',
      badgeText: count >= 2 ? `RØDE · ${count}声道` : 'RØDE · 单声道',
      supportsMultitrack: count >= 2,
      expectedChannels: count,
      detectedChannels: chCount,
      channels:
        count === 2
          ? [
              { channelIndex: 0, defaultLabel: '左声道 (Ch 1)', defaultEnabled: true, roleHint: 'host' },
              { channelIndex: 1, defaultLabel: '右声道 (Ch 2)', defaultEnabled: true, roleHint: 'guest' },
            ]
          : buildGenericChannels(count, 'RØDE 轨'),
    };
  }

  // 3. 通用多声道声卡/聚合设备（内置麦/非多路设备即使暴露立体声左右声道，也不拆分为多路输入）
  const isBuiltIn = isBuiltInOrNonMultitrackMic(label);
  const isExternalMultitrack =
    !isBuiltIn && (chCount >= 3 || (chCount === 2 && isExternalMultitrackDeviceLabel(label)));
  if (isExternalMultitrack) {
    return {
      kind: 'generic_multitrack',
      brand: 'Generic',
      displayName: label || '多声道音频接口',
      badgeText: `多轨声卡 · ${chCount}声道`,
      supportsMultitrack: true,
      expectedChannels: chCount,
      detectedChannels: chCount,
      channels:
        chCount === 2
          ? [
              { channelIndex: 0, defaultLabel: 'Ch 1 (L)', defaultEnabled: true, roleHint: 'host' },
              { channelIndex: 1, defaultLabel: 'Ch 2 (R)', defaultEnabled: true, roleHint: 'guest' },
            ]
          : buildGenericChannels(chCount, 'Ch'),
    };
  }

  // 4. 默认单声道麦克风
  return {
    kind: 'mono_mic',
    brand: 'Generic',
    displayName: label || '默认麦克风',
    badgeText: '单声道麦克风',
    supportsMultitrack: false,
    expectedChannels: 1,
    detectedChannels: chCount || 1,
    channels: [{ channelIndex: 0, defaultLabel: '主麦 (Ch 1)', defaultEnabled: true, roleHint: 'host' }],
  };
}

/**
 * 根据硬件音轨预设和当前发言人列表，生成初始的「音轨 -> 角色」映射。
 */
export function buildDefaultTrackMappings(
  profile: DetectedHardwareProfile,
  speakers: LiveSpeaker[]
): TrackSpeakerMapping[] {
  let enabledIdx = 0;
  return profile.channels.map((ch) => {
    if (!ch.defaultEnabled) {
      return {
        channelIndex: ch.channelIndex,
        channelLabel: ch.defaultLabel,
        enabled: false,
        speakerId: `spk_track_${ch.channelIndex + 1}`,
        speakerName: '',
        role: ch.roleHint === 'host' ? 'self' : 'counterpart',
      };
    }

    const existing = speakers[enabledIdx];
    enabledIdx += 1;
    if (existing) {
      return {
        channelIndex: ch.channelIndex,
        channelLabel: ch.defaultLabel,
        enabled: true,
        speakerId: existing.id,
        speakerName: existing.name,
        role: existing.role,
      };
    }

    const isHost = ch.roleHint === 'host' && enabledIdx === 1;
    const autoId = isHost ? 'spk_self' : `spk_other_${enabledIdx}`;
    return {
      channelIndex: ch.channelIndex,
      channelLabel: ch.defaultLabel,
      enabled: true,
      speakerId: autoId,
      speakerName: '',
      role: isHost ? 'self' : 'counterpart',
    };
  });
}

const MIX_CHANNEL_LABEL_RE = /main\s*mix|混音/i;
const AUX_OR_SECONDARY_CHANNEL_RE = /bluetooth|smart\s*pads|usb\s*1|usb\s*2|蓝牙|音效垫|远端|辅助/i;

/**
 * 将设备音轨映射表的启用数量同步为目标发言人数（优先启用独立麦/非混音音轨）。
 * 可选传入 hasHost 以同步更新启用音轨的主控/嘉宾角色分配。
 */
export function syncTrackMappingsToSpeakerCount(
  mappings: TrackSpeakerMapping[],
  targetCount: number,
  options?: { hasHost?: boolean }
): TrackSpeakerMapping[] {
  if (mappings.length === 0) return [];
  const desired = Math.max(1, Math.min(mappings.length, Math.floor(targetCount)));

  const independentIndices: number[] = [];
  const auxIndices: number[] = [];
  const mixIndices: number[] = [];
  mappings.forEach((m, idx) => {
    if (MIX_CHANNEL_LABEL_RE.test(m.channelLabel)) {
      mixIndices.push(idx);
    } else if (AUX_OR_SECONDARY_CHANNEL_RE.test(m.channelLabel)) {
      auxIndices.push(idx);
    } else {
      independentIndices.push(idx);
    }
  });

  const priorityOrder = [...independentIndices, ...auxIndices, ...mixIndices];
  const enabledIdxSet = new Set(priorityOrder.slice(0, desired));

  let enabledRank = 0;
  return mappings.map((m, idx) => {
    const enabled = enabledIdxSet.has(idx);
    if (!enabled) {
      return { ...m, enabled: false };
    }
    const rank = enabledRank;
    enabledRank += 1;

    let role = m.role;
    if (options?.hasHost !== undefined) {
      role = options.hasHost && rank === 0 ? 'self' : 'counterpart';
    }
    return {
      ...m,
      enabled: true,
      role,
    };
  });
}

/**
 * 解析单条启用音轨在界面占位提示或启动录制时的最终发言人名称。
 */
export function resolveTrackDisplaySpeakerName(
  mapping: TrackSpeakerMapping,
  guestOrderIndex: number,
  opts: {
    hasHost: boolean;
    selfName: string;
    counterpartNames: string[];
  }
): string {
  const explicit = mapping.speakerName.trim();
  if (explicit) return explicit;
  if (mapping.role === 'self' && opts.hasHost) {
    return opts.selfName.trim() || '主持人';
  }
  const guestName = opts.counterpartNames[guestOrderIndex]?.trim();
  return guestName || mapping.channelLabel;
}
