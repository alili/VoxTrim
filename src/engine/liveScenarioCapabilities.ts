import { LiveScenario } from '../types/liveSession';

export type LiveCenterTabKey = 'workspace' | 'content' | 'logic' | 'analytics';

export interface LiveScenarioTabItem {
  key: LiveCenterTabKey;
  label: string;
}

export interface LiveScenarioCapabilities {
  scenario: LiveScenario;
  label: string;
  shortLabel: string;
  /** 是否为单人自述模式（跳过多人声纹聚类与内容辨人） */
  isSingleSpeaker: boolean;
  /** 录制中是否允许新增/自动发现新发言人（播客模式与音轨固定对应，禁止新增仅支持改名） */
  allowAddSpeakerInLive: boolean;
  /** 是否支持硬件多轨分角色录音 */
  supportsMultitrackSplit: boolean;
  /** 是否启用声纹与内容多人辨人分析 */
  supportsSpeakerAnalysis: boolean;
  /** 是否启用剪辑辅助标记（重说/口癖/金句回溯） */
  supportsEditAssist: boolean;
  /** 是否在左栏显示发言人基本情况卡片 */
  showLeftSpeakerCard: boolean;
  /** 是否在左栏显示发言人合并/疑似重复合并 */
  showLeftSpeakerMerge: boolean;
  /** 是否在左栏显示提问建议区 */
  showLeftQuestionPanel: boolean;
  /** 是否支持关联播客规划大纲与资料 */
  supportsPlanningLink: boolean;
  /** 是否支持 AI 作为角色参与讨论（讨论模式专属） */
  supportsAiParticipantRole: boolean;
  /** 中栏可见标签页列表 */
  centerTabs: LiveScenarioTabItem[];
  /** 停录后推荐操作优先级 */
  postRecordingActions: Array<'multitrack' | 'transcript' | 'export_minutes'>;
}

export function getLiveScenarioCapabilities(
  scenario?: LiveScenario | null,
  options?: { captureAudience?: boolean }
): LiveScenarioCapabilities {
  const sc: LiveScenario = scenario ?? 'dialogue';
  const captureAudience = options?.captureAudience ?? true;

  switch (sc) {
    case 'dialogue':
      return {
        scenario: 'dialogue',
        label: '播客模式',
        shortLabel: '播客',
        isSingleSpeaker: false,
        allowAddSpeakerInLive: false,
        supportsMultitrackSplit: true,
        supportsSpeakerAnalysis: true,
        supportsEditAssist: true,
        showLeftSpeakerCard: true,
        showLeftSpeakerMerge: false,
        showLeftQuestionPanel: false,
        supportsPlanningLink: true,
        supportsAiParticipantRole: false,
        centerTabs: [
          { key: 'workspace', label: '控场与大纲' },
          { key: 'content', label: '内容与资料' },
          { key: 'logic', label: '逻辑导图' },
          { key: 'analytics', label: '发言分析' },
        ],
        postRecordingActions: ['multitrack', 'transcript'],
      };

    case 'chat':
      return {
        scenario: 'chat',
        label: '讨论模式',
        shortLabel: '讨论',
        isSingleSpeaker: false,
        allowAddSpeakerInLive: true,
        supportsMultitrackSplit: true,
        supportsSpeakerAnalysis: true,
        supportsEditAssist: false,
        showLeftSpeakerCard: true,
        showLeftSpeakerMerge: true,
        showLeftQuestionPanel: true,
        supportsPlanningLink: false,
        supportsAiParticipantRole: true,
        centerTabs: [
          { key: 'workspace', label: '信息收集箱' },
          { key: 'content', label: '观点与金句' },
          { key: 'logic', label: '脑暴导图' },
        ],
        postRecordingActions: ['export_minutes', 'transcript'],
      };

    case 'listen':
      return {
        scenario: 'listen',
        label: '演讲模式',
        shortLabel: '演讲',
        isSingleSpeaker: !captureAudience,
        allowAddSpeakerInLive: false,
        supportsMultitrackSplit: false,
        supportsSpeakerAnalysis: captureAudience,
        supportsEditAssist: false,
        showLeftSpeakerCard: true,
        showLeftSpeakerMerge: false,
        showLeftQuestionPanel: true,
        supportsPlanningLink: false,
        supportsAiParticipantRole: false,
        centerTabs: [
          { key: 'workspace', label: '提词与导图' },
          { key: 'content', label: '分节总结' },
        ],
        postRecordingActions: ['export_minutes', 'transcript'],
      };

    case 'diary':
      return {
        scenario: 'diary',
        label: '声音日记',
        shortLabel: '日记',
        isSingleSpeaker: true,
        allowAddSpeakerInLive: false,
        supportsMultitrackSplit: false,
        supportsSpeakerAnalysis: false,
        supportsEditAssist: false,
        showLeftSpeakerCard: false,
        showLeftSpeakerMerge: false,
        showLeftQuestionPanel: false,
        supportsPlanningLink: false,
        supportsAiParticipantRole: false,
        centerTabs: [
          { key: 'workspace', label: '日记工作台' },
          { key: 'content', label: '故事与感悟' },
        ],
        postRecordingActions: ['export_minutes', 'transcript'],
      };

    case 'sales':
    case 'interview':
    default:
      return {
        scenario: sc,
        label: sc === 'sales' ? '销售沟通' : '深度访谈',
        shortLabel: sc === 'sales' ? '销售' : '访谈',
        isSingleSpeaker: false,
        allowAddSpeakerInLive: false,
        supportsMultitrackSplit: true,
        supportsSpeakerAnalysis: true,
        supportsEditAssist: false,
        showLeftSpeakerCard: true,
        showLeftSpeakerMerge: true,
        showLeftQuestionPanel: true,
        supportsPlanningLink: false,
        supportsAiParticipantRole: false,
        centerTabs: [
          { key: 'workspace', label: '实时工作台' },
          { key: 'content', label: '内容提炼' },
          { key: 'logic', label: '逻辑导图' },
          { key: 'analytics', label: '发言分析' },
        ],
        postRecordingActions: ['export_minutes', 'transcript'],
      };
  }
}
