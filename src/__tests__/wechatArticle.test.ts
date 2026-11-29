import { describe, expect, it } from 'vitest';
import {
  compileMarkdownToWeChatHtml,
  WECHAT_THEME_PRESETS,
} from '../engine/wechatArticleCompiler';
import {
  canUseModuleFeature,
  getEntitlementsForTier,
} from '../engine/billingClient';
import { safeParseWeChatJson } from '../engine/wechatArticleGenerator';

describe('WeChat Article Studio engine & Studio-only gate', () => {
  it('restricts wechat_article to Studio tier only', () => {
    expect(canUseModuleFeature(getEntitlementsForTier('free'), 'wechat_article')).toBe(false);
    expect(canUseModuleFeature(getEntitlementsForTier('pro'), 'wechat_article')).toBe(false);
    expect(canUseModuleFeature(getEntitlementsForTier('studio'), 'wechat_article')).toBe(true);
  });

  it('compiles markdown into pure inline-styled WeChat HTML without <style> tags', () => {
    const md = [
      '## 核心认知：为什么别只看表面参数',
      '',
      '普通正文段落，**关键重点**与==高光金句==。',
      '',
      '> 主播：真正的风控不是买最贵的，而是先算清楚家庭现金流。',
      '',
      '| 维度 | 方案A | 方案B |',
      '| --- | --- | --- |',
      '| 预算 | 低 | 中 |',
      '',
      '1. 第一步先盘点现有配置',
      '- 注意豁免条款',
    ].join('\n');

    const html = compileMarkdownToWeChatHtml(md, {
      title: '别再只看表面参数了',
      digest: '90字内核心导读',
      authorName: '德福',
      podcastName: '声裁试验台',
      themeId: WECHAT_THEME_PRESETS[1].id,
    });

    expect(html).toContain('wechat-article-container');
    expect(html).not.toContain('<style');
    expect(html).toContain('别再只看表面参数了');
    expect(html).toContain('90字内核心导读');
    expect(html).toContain('真正的风控不是买最贵的');
    expect(html).toContain('<table');
    expect(html).toContain('方案A');
    expect(html).toContain('第一步先盘点现有配置');
    expect(html).toContain('注意豁免条款');
  });

  it('safely parses JSON wrapped in markdown code fences', () => {
    const parsed = safeParseWeChatJson<{ title: string }>('```json\n{"title": "测试标题"}\n```');
    expect(parsed?.title).toBe('测试标题');
  });
});
