import { PodcastShownotes } from '../types/podcast';

export type ShownotesTemplateKind = 'activity' | 'benefit' | 'closing';

export interface ShownotesModuleTemplate {
  id: string;
  name: string;
  content: string;
  kind?: ShownotesTemplateKind;
  title?: string;
  description?: string;
  codeOrLink?: string;
  eventTime?: string;
  locationOrPlatform?: string;
  updatedAt: string;
}

const SHOWNOTES_TEMPLATES_STORAGE_KEY = 'podcraft.shownotes.templates.v1';

export const DEFAULT_SHOWNOTES_TEMPLATES: ShownotesModuleTemplate[] = [
  {
    id: 'tpl_benefit_group',
    name: '听友群与资料领取',
    content:
      '## 🎁 听友交流与资料领取\n\n添加小助手微信进群交流，可免费获取本期提及书单与完整思维导图。\n\n- 小助手微信：`podcast_helper`',
    updatedAt: '2026-11-29T00:00:00.000Z',
  },
  {
    id: 'tpl_activity_salon',
    name: '线下分享 / 直播活动',
    content:
      '## 🎉 听友活动报名\n\n欢迎报名参与本期嘉宾专题交流会，现场开放 Q&A 互动。\n\n- **时间**：本周六 19:30 - 21:00\n- **平台**：小宇宙 / 腾讯会议\n- **报名链接**：[点击报名](https://wav.pub)',
    updatedAt: '2026-11-29T00:00:00.000Z',
  },
  {
    id: 'tpl_closing_coop',
    name: '片尾订阅与商务合作',
    content:
      '## 📮 订阅与合作\n\n如果这期节目对你有所启发，欢迎点击订阅并在评论区留下你的思考。商务合作与嘉宾自荐请联系：`bd@podcast.studio`',
    updatedAt: '2026-11-29T00:00:00.000Z',
  },
];

function migrateTemplateToMarkdown(raw: ShownotesModuleTemplate): ShownotesModuleTemplate {
  if (typeof raw.content === 'string' && raw.content.trim()) {
    return raw;
  }
  const lines: string[] = [];
  if (raw.title?.trim()) lines.push(`## ${raw.title.trim()}`);
  if (raw.description?.trim()) lines.push(raw.description.trim());
  const extras: string[] = [];
  if (raw.eventTime?.trim()) extras.push(`- **时间**：${raw.eventTime.trim()}`);
  if (raw.locationOrPlatform?.trim()) extras.push(`- **平台**：${raw.locationOrPlatform.trim()}`);
  if (raw.codeOrLink?.trim()) extras.push(`- **链接/口令**：${raw.codeOrLink.trim()}`);
  if (extras.length > 0) lines.push(extras.join('\n'));
  return {
    ...raw,
    content: lines.join('\n\n'),
  };
}

export function loadShownotesTemplates(): ShownotesModuleTemplate[] {
  try {
    const raw = window.localStorage.getItem(SHOWNOTES_TEMPLATES_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SHOWNOTES_TEMPLATES];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [...DEFAULT_SHOWNOTES_TEMPLATES];
    }
    return (parsed as ShownotesModuleTemplate[]).map(migrateTemplateToMarkdown);
  } catch {
    return [...DEFAULT_SHOWNOTES_TEMPLATES];
  }
}

export function saveShownotesTemplates(list: ShownotesModuleTemplate[]): void {
  try {
    window.localStorage.setItem(SHOWNOTES_TEMPLATES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

/**
 * 将模板库中的某一项纯 Markdown 复用模板插入到当前 Shownotes 的自定义模块列表中。
 */
export function applyTemplateToShownotes(
  sn: PodcastShownotes,
  tpl: ShownotesModuleTemplate
): PodcastShownotes {
  const normalized = migrateTemplateToMarkdown(tpl);
  const addition = (normalized.content || '').trim();
  if (!addition) return sn;
  const existingModules =
    sn.optionalModules && sn.optionalModules.length > 0
      ? [...sn.optionalModules]
      : sn.closingNote?.trim()
      ? [
          {
            id: `opt_legacy_${Date.now()}`,
            name: '自定义模块',
            content: sn.closingNote.trim(),
          },
        ]
      : [];
  const nextModules = [
    ...existingModules,
    {
      id: `opt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      name: normalized.name || '自定义模块',
      content: addition,
    },
  ];
  return {
    ...sn,
    optionalModules: nextModules,
    closingNote: nextModules.map((m) => m.content.trim()).filter(Boolean).join('\n\n'),
  };
}
