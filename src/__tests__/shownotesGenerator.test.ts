import { describe, expect, it } from 'vitest';
import {
  applySpeakerTrackProfileUpdate,
  createEmptyProjectState,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';
import { computeEditedTimeline } from '../engine/timelineEngine';
import {
  buildCleanContentSegmentsForAi,
  buildGuestsFromPlanning,
  buildGuestsFromTracks,
  buildLocalShownotes,
  buildLocalShownotesStep,
  buildPureSrtTranscript,
  buildTimelineItemsFromProject,
  countSummaryChars,
  createEmptyShownotes,
  extractLocalReferences,
  formatShownotesMarkdown,
  formatShownotesPlainText,
  formatTimecode,
  formatPodcastTimestamps,
  getShownotesStepProgress,
  mergeCloudShownotes,
  mergeCloudShownotesStep,
  stripTranscriptTagsForAi,
} from '../engine/shownotesGenerator';
import { formatShownotesHtml } from '../engine/wavpubClient';
import { parseSubtitleDocument } from '../engine/subtitleAligner';
import { PodcastProjectState, ShownotesTimelineItem } from '../types/podcast';

function buildSampleEditedProject(): PodcastProjectState {
  const base = createEmptyProjectState();
  return {
    ...base,
    projectTitle: '独立开发者播客第42期：AI硬件的真实落地',
    coldOpenEnabled: true,
    tracks: [
      {
        id: 't_host',
        name: '林深',
        role: 'host',
        roleLabel: '主持人',
        color: '#3b82f6',
        rawLufs: -18,
        autoGainDb: 2,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.2, 0.5, 0.3],
        solo: false,
        muted: false,
      },
      {
        id: 't_guest',
        name: '陈默',
        role: 'guest',
        roleLabel: '飞行嘉宾 Guest',
        color: '#f59e0b',
        rawLufs: -17,
        autoGainDb: 1,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [0.3, 0.6, 0.4],
        solo: false,
        muted: false,
      },
    ],
    highlights: [
      {
        id: 'hl_1',
        speakerId: 't_guest',
        speakerName: '陈默',
        text: '做硬件最怕的是用软件思维去赌供应链周期。',
        sourceStartMs: 5000,
        sourceEndMs: 11000,
        durationSec: 6,
        selectionSource: 'ai_auto',
      },
    ],
    blocks: [
      {
        blockId: 'b_1',
        speakerId: 't_host',
        chapterTitle: '开场：为什么今年大家都在聊AI硬件',
        tokens: [
          {
            id: 'tok_1',
            type: 'word',
            text: '欢迎收听本期节目，今天请到了硬件创业者陈默聊一聊真实的一线踩坑经历。',
            sourceStartMs: 0,
            sourceEndMs: 5000,
            durationSec: 5,
            origDurationSec: 5,
          },
        ],
      },
      {
        blockId: 'b_2',
        speakerId: 't_guest',
        chapterTitle: '供应链避坑与产品定义',
        tokens: [
          {
            id: 'tok_2',
            type: 'word',
            text: '做硬件最怕的是用软件思维去赌供应链周期，我们的某',
            sourceStartMs: 5000,
            sourceEndMs: 11000,
            durationSec: 6,
            origDurationSec: 6,
          },
          {
            id: 'tok_secret',
            type: 'word',
            text: '机密代号X99',
            sourceStartMs: 11000,
            sourceEndMs: 12000,
            durationSec: 1,
            origDurationSec: 1,
            bleeped: true,
          },
          {
            id: 'tok_3',
            type: 'word',
            text: '项目就因此延期了三个月。',
            sourceStartMs: 12000,
            sourceEndMs: 15000,
            durationSec: 3,
            origDurationSec: 3,
          },
        ],
      },
    ],
    glossary: [{ id: 'g1', word: 'AI硬件', type: 'hotword' }],
  };
}

describe('Shownotes 一键生成与持久化引擎', () => {
  it('生成约500字节目简介、自动脱敏消音词，并提取高光与章节时间轴', () => {
    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const sn = buildLocalShownotes(project, timeline);

    expect(sn.episodeTitle).toBe('独立开发者播客第42期：AI硬件的真实落地');
    expect(countSummaryChars(sn.summary)).toBeGreaterThanOrEqual(420);
    expect(sn.summary).not.toContain('机密代号X99');
    expect(sn.summary).toContain('[***]');
    // 确保绝对不包含引用原文的引号与机械引述
    expect(sn.summary).not.toContain('“');
    expect(sn.summary).not.toContain('”');
    expect(sn.summary).not.toContain('分享了关于');
    sn.timeline.forEach((t) => {
      if (t.summary) {
        expect(t.summary).not.toContain('“');
        expect(t.summary).not.toContain('”');
        expect(t.summary).not.toContain('他说');
      }
    });

    expect(sn.guests).toHaveLength(2);
    expect(sn.guests[0].name).toBe('林深');
    expect(sn.guests[1].name).toBe('陈默');
    expect(sn.guests[1].avatarStyle).toBeTruthy();

    expect(sn.timeline.length).toBeGreaterThanOrEqual(2);
    expect(sn.timeline[0].timeSec).toBe(0);
    expect(sn.timeline[0].title).toContain('高光片头');
  });

  it('支持配置抽奖规则、嘉宾联系/社交信息、听友福利并导出 Markdown 与纯文本', () => {
    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const sn = buildLocalShownotes(project, timeline);

    sn.guests[1].contact = 'chenmo@example.com';
    sn.guests[1].socialAccount = '即刻 @陈默硬件笔记';
    sn.guests[1].avatarStyle = 'glasses';

    sn.activity.lottery = {
      enabled: true,
      prizeName: '签名版《硬件创业手记》',
      winnerCount: 5,
      drawCondition: 'keyword_reply',
      participationMethod: '评论区带暗号留言并转发',
      keyword: '硬核出海',
      deadline: '2026-11-30 20:00',
      announcementChannel: '小宇宙评论区置顶',
    };

    sn.benefits = [
      {
        id: 'ben_custom',
        title: '听友专属供应链清单 PDF',
        codeOrLink: '暗号：AI42',
        description: '公众号后台回复暗号即可免费下载',
      },
    ];

    const md = formatShownotesMarkdown(sn);
    const txt = formatShownotesPlainText(sn);

    expect(md).toContain('【微信：chenmo@example.com】');
    expect(md).toContain('【即刻 @陈默硬件笔记】');
    expect(md).not.toContain('## 🎉 活动信息');
    expect(md).not.toContain('## 🎁 听友福利');

    expect(txt).not.toContain('【节目简介】');
    expect(txt).toContain('【嘉宾与主播】');
    expect(txt).toContain('【时间轴】');
    expect(txt).not.toContain('【活动信息】');
    expect(txt).not.toContain('【听友福利】');
  });

  it('音轨改名同步嘉宾名称，且 .podcraft 序列化完整保留 shownotes', () => {
    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const sn = buildLocalShownotes(project, timeline);
    sn.guests[1].contact = 'wx_chenmo';
    project.shownotes = sn;

    const renamed = applySpeakerTrackProfileUpdate(project, 't_guest', '陈默老师', 'guest');
    expect(renamed.shownotes?.guests[1].name).toBe('陈默老师');
    expect(renamed.shownotes?.guests[1].contact).toBe('wx_chenmo');

    const json = serializeProjectToPodcraftJson(renamed);
    const restored = parsePodcraftProjectJson(json);
    expect(restored.shownotes?.guests[1].name).toBe('陈默老师');
    expect(restored.shownotes?.guests[1].contact).toBe('wx_chenmo');
    expect(restored.shownotes?.activity.lottery.enabled).toBe(true);
  });

  it('时间轴根据内容自然分割，大致收敛在 8-20 个分段范围内', () => {
    const base = createEmptyProjectState();
    const blocks = Array.from({ length: 28 }, (_, i) => ({
      blockId: `b_${i}`,
      speakerId: 't1',
      chapterTitle: `话题 ${Math.floor(i / 2) + 1}`,
      tokens: [
        {
          id: `k_${i}`,
          type: 'word' as const,
          text: `第${i + 1}段讨论具体实践案例与经验复盘，内容十分扎实。`,
          sourceStartMs: i * 45_000,
          sourceEndMs: (i + 1) * 45_000,
          durationSec: 45,
          origDurationSec: 45,
        },
      ],
    }));

    const longProject: PodcastProjectState = {
      ...base,
      projectTitle: '长对谈播客',
      coldOpenEnabled: false,
      tracks: [
        {
          id: 't1',
          name: '主播',
          role: 'host',
          roleLabel: '主持人',
          color: '#3b82f6',
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks,
    };

    const timeline = computeEditedTimeline(longProject);
    const sn = buildLocalShownotes(longProject, timeline);

    expect(sn.timeline.length).toBeGreaterThanOrEqual(8);
    expect(sn.timeline.length).toBeLessThanOrEqual(20);
    expect(sn.timeline[0].timeSec).toBe(0);
    expect(sn.timeline[1].timeSec).toBeGreaterThan(0);
  });

  it('时间轴生成「HH:MM:SS - 主题标签：概括说明」格式并避免机械摘抄首句', () => {
    expect(formatTimecode(77)).toBe('00:01:17');
    expect(formatTimecode(3645)).toBe('01:00:45');

    const base = createEmptyProjectState();
    const project: PodcastProjectState = {
      ...base,
      projectTitle: '保险剧本杀深度对谈',
      coldOpenEnabled: false,
      tracks: [
        {
          id: 't1',
          name: '德福',
          role: 'host',
          roleLabel: '主持人',
          color: '#3b82f6',
          rawLufs: -18,
          autoGainDb: 0,
          syncOffsetMs: 0,
          roomToneStartMs: 0,
          roomToneEndMs: 500,
          peaks: [0.3],
          solo: false,
          muted: false,
        },
      ],
      blocks: [
        {
          blockId: 'b1',
          speakerId: 't1',
          chapterTitle: '章节 1',
          tokens: [
            {
              id: 'k1',
              type: 'word',
              text: '嗯，那个大家好，今天在小红书偶遇结缘后亲测一整天剧本杀火速邀约开聊。',
              sourceStartMs: 0,
              sourceEndMs: 77_000,
              durationSec: 77,
              origDurationSec: 77,
            },
          ],
        },
        {
          blockId: 'b2',
          speakerId: 't1',
          chapterTitle: '章节 2',
          tokens: [
            {
              id: 'k2',
              type: 'word',
              text: '我98年首经贸保险科班出身，拥有二十余年内外勤全岗位实战背景。',
              sourceStartMs: 77_000,
              sourceEndMs: 166_000,
              durationSec: 89,
              origDurationSec: 89,
            },
          ],
        },
        {
          blockId: 'b3',
          speakerId: 't1',
          chapterTitle: '章节 3',
          tokens: [
            {
              id: 'k3',
              type: 'word',
              text: '很多人好奇这个产品和传统沙盘的区别，本质上是算术之术与人生之道的差异。',
              sourceStartMs: 166_000,
              sourceEndMs: 250_000,
              durationSec: 84,
              origDurationSec: 84,
            },
          ],
        },
        {
          blockId: 'b4',
          speakerId: 't1',
          chapterTitle: '章节 4',
          tokens: [
            {
              id: 'k4',
              type: 'word',
              text: '最后给听友准备了免费内测共创福利，进群即可领取专属资料包。',
              sourceStartMs: 250_000,
              sourceEndMs: 320_000,
              durationSec: 70,
              origDurationSec: 70,
            },
          ],
        },
      ],
    };

    const tl = computeEditedTimeline(project);
    const sn = buildLocalShownotes(project, tl);
    const txt = formatShownotesPlainText(sn);

    expect(sn.timeline.some((t) => t.title === '开场介绍')).toBe(true);
    expect(sn.timeline.some((t) => t.title === '嘉宾履历')).toBe(true);
    expect(sn.timeline.some((t) => t.title === '维度对比')).toBe(true);
    expect(sn.timeline.some((t) => t.title === '听友福利')).toBe(true);

    expect(txt).toContain('00:00:00 开场介绍：');
    expect(txt).toContain('00:01:17 嘉宾履历：');
  });

  it('智能大纲导出严格符合播客标准：时间戳与标题由单个空格隔开，无破折号', () => {
    const mockTimeline: ShownotesTimelineItem[] = [
      { id: 't1', timeSec: 0, title: '开场', summary: '为什么我们决定在这个时间点聊这个话题？' },
      { id: 't2', timeSec: 225, title: '行业真相', summary: '被严重高估的三个所谓“风口”' },
      { id: 't3', timeSec: 680, title: '踩坑实录', summary: '花了一百万买来的教训，核心问题出在团队基因' },
      { id: 't4', timeSec: 1145, title: '破局方法论', summary: '如何在资源有限的情况下做冷启动？' },
      { id: 't5', timeSec: 1720, title: '快问快答', summary: '给新人入行的三条反常识建议' },
      { id: 't6', timeSec: 2112, title: '结尾彩蛋与下期预告' },
    ];

    const out = formatPodcastTimestamps(mockTimeline);
    expect(out).toContain('00:00 开场：为什么我们决定在这个时间点聊这个话题？');
    expect(out).toContain('03:45 行业真相：被严重高估的三个所谓“风口”');
    expect(out).toContain('11:20 踩坑实录：花了一百万买来的教训，核心问题出在团队基因');
    expect(out).toContain('19:05 破局方法论：如何在资源有限的情况下做冷启动？');
    expect(out).toContain('28:40 快问快答：给新人入行的三条反常识建议');
    expect(out).toContain('35:12 结尾彩蛋与下期预告');
    // 严格确保无破折号连接时间戳
    expect(out).not.toContain('00:00 -');
    expect(out).not.toContain('03:45 -');
  });

  it('支持嘉宾自定义排序、名字后默认加微信、多社交账户链接与斜杠分割简介标签', () => {
    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const sn = buildLocalShownotes(project, timeline);

    // 调换嘉宾顺序
    const reordered = [sn.guests[1], sn.guests[0]];
    reordered[0].contact = 'wx_chenmo';
    reordered[0].tags = ['硬件创业者', 'AI产品经理', '开源作者'];
    reordered[0].bio = '十年硬件开发经验';
    reordered[0].socialAccounts = [
      { platform: '即刻', handle: '@陈默', url: 'https://web.okjike.com/u/chenmo' },
      { platform: '小红书', handle: '@陈默笔记', url: 'https://xhs.example.com/123' },
    ];
    sn.guests = reordered;

    // 从音轨同步时保持自定义排序
    const synced = buildGuestsFromTracks(project.tracks, sn.guests);
    expect(synced[0].id).toBe('guest_t_guest');
    expect(synced[1].id).toBe('guest_t_host');

    const md = formatShownotesMarkdown(sn);
    const txt = formatShownotesPlainText(sn);

    expect(md).toContain(
      '**陈默**【微信：wx_chenmo】【即刻：[@陈默](https://web.okjike.com/u/chenmo)】【小红书：[@陈默笔记](https://xhs.example.com/123)】'
    );
    expect(md).toContain('硬件创业者 / AI产品经理 / 开源作者');
    expect(md).toContain('十年硬件开发经验');

    expect(txt).toContain('陈默【微信：wx_chenmo】【即刻：@陈默 (https://web.okjike.com/u/chenmo)】【小红书：@陈默笔记 (https://xhs.example.com/123)】');
    expect(txt).toContain('硬件创业者 / AI产品经理 / 开源作者');
    expect(txt).toContain('十年硬件开发经验');
  });

  it('生成 3 种风格备选标题、避免流水账开头，并按需提取与导出书影音延伸资料', () => {
    const project = buildSampleEditedProject();
    // 未提及书影音时，应自动省略延伸资料区块
    const timeline0 = computeEditedTimeline(project);
    const snNoRef = buildLocalShownotes(project, timeline0);
    expect(snNoRef.titleOptions).toHaveLength(3);
    expect(snNoRef.titleOptions?.map((o) => o.style)).toEqual([
      'pain_point',
      'insight',
      'narrative',
    ]);
    expect(snNoRef.summary).not.toMatch(/^(欢迎收听|本期节目我们聊了)/);
    expect(snNoRef.references).toEqual([]);
    expect(formatShownotesMarkdown(snNoRef)).not.toContain('提及书影音');
    expect(formatShownotesPlainText(snNoRef)).not.toContain('提及书影音');

    // 在文稿中提及书籍与纪录片时，自动提取并导出
    project.blocks[1].tokens.push({
      id: 'tok_ref',
      type: 'word',
      text: '推荐大家看《硬件创业十讲》这本书，还有纪录片《制造之美》。',
      sourceStartMs: 15000,
      sourceEndMs: 18000,
      durationSec: 3,
      origDurationSec: 3,
    });
    const timeline1 = computeEditedTimeline(project);
    const snWithRef = buildLocalShownotes(project, timeline1);
    expect(snWithRef.references).toHaveLength(2);
    expect(snWithRef.references?.[0]).toMatchObject({
      category: 'book',
      title: '《硬件创业十讲》',
    });
    expect(snWithRef.references?.[1]).toMatchObject({
      category: 'movie',
      title: '《制造之美》',
    });

    const md = formatShownotesMarkdown(snWithRef);
    const txt = formatShownotesPlainText(snWithRef);
    expect(md).toContain('## 📚 提及书影音 / 延伸资料');
    expect(md).toContain('[书籍] **《硬件创业十讲》**');
    expect(md).toContain('[影视/纪录片] **《制造之美》**');
    expect(txt).toContain('【提及书影音 / 延伸资料】');
    expect(txt).toContain('• [影视/纪录片] 《制造之美》');

    // 验证云端结果合并保留 3 个备选标题与延伸资料
    const merged = mergeCloudShownotes(snNoRef, {
      episodeTitle: '为什么 90% 的 AI 硬件都死在供应链？',
      titleOptions: [
        { style: 'pain_point', label: '悬念/痛点型', title: '为什么 90% 的 AI 硬件都死在供应链？' },
        { style: 'insight', label: '干货/金句型', title: '用软件思维做硬件，是如何交了千万学费的' },
        { style: 'narrative', label: '温和/陪伴型', title: '和陈默聊硬件创业：从图纸到量产的九十天' },
      ],
      references: [
        { category: 'tool', title: 'KiCad', note: '开源 PCB 设计工具' },
      ],
    });
    expect(merged.episodeTitle).toBe('为什么 90% 的 AI 硬件都死在供应链？');
    expect(merged.titleOptions).toHaveLength(3);
    expect(merged.references).toEqual([
      { id: 'ref_ai_0', category: 'tool', title: 'KiCad', note: '开源 PCB 设计工具' },
    ]);

    // 验证 Shownotes 高信息密度时间轴不被 28 字截断，并保留短小概念标签引号
    const mergedTimeline = mergeCloudShownotes(snNoRef, {
      timeline: [
        {
          timeSec: 1600,
          title: '房产与保险的底层对比',
          summary: '当房产失去安全、流动与收益，保险如何成为替代品？（“情感容器”与“回本心理”拆解）',
        },
      ],
    });
    const mergedTxt = formatShownotesPlainText(mergedTimeline);
    expect(mergedTxt).toContain(
      '26:40 房产与保险的底层对比：当房产失去安全、流动与收益，保险如何成为替代品？（“情感容器”与“回本心理”拆解）'
    );
  });

  it('发送给 AI 生成 Shownotes 时剥离所有标签与标记，输出纯净文字稿', () => {
    expect(
      stripTranscriptTagsForAi(
        '[林深]: 大家好 [语音 00:01.2] 😂 [笑声] [停顿] 今天聊 <|zh|> 房产与保险 [***] 实战。'
      )
    ).toBe('大家好 今天聊 房产与保险 实战。');

    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const cleanSegments = buildCleanContentSegmentsForAi(project, timeline);
    expect(cleanSegments.length).toBeGreaterThan(0);
    for (const seg of cleanSegments) {
      expect(seg.chapterTitles).toEqual([]);
      expect(seg.excerpt).not.toMatch(/\[[^\]]+\]/);
      expect(seg.excerpt).not.toContain('[林深]:');
      expect(seg.excerpt).not.toContain('[陈默]:');
      expect(seg.excerpt).not.toContain('[***]');
    }
  });

  it('构建标准 SRT 格式录音转文字稿，合并连续词为自然句且不含单字或剪辑分析信息', () => {
    const project = buildSampleEditedProject();
    // 模拟多个连续单字 token，验证会自动合并为一个完整 SRT 句块而非单字一行
    project.blocks.push({
      blockId: 'b_3',
      speakerId: 't_host',
      chapterTitle: '剪辑分析章节标记不应出现',
      tokens: [
        { id: 'c1', type: 'word', text: '今', sourceStartMs: 20_000, sourceEndMs: 20_300, durationSec: 0.3, origDurationSec: 0.3 },
        { id: 'c2', type: 'word', text: '天', sourceStartMs: 20_300, sourceEndMs: 20_600, durationSec: 0.3, origDurationSec: 0.3 },
        { id: 'c3', type: 'word', text: '复盘', sourceStartMs: 20_600, sourceEndMs: 21_200, durationSec: 0.6, origDurationSec: 0.6 },
        { id: 'c4', type: 'word', text: '完毕。', sourceStartMs: 21_200, sourceEndMs: 22_000, durationSec: 0.8, origDurationSec: 0.8 },
      ],
    });
    const timeline = computeEditedTimeline(project);
    const srt = buildPureSrtTranscript(project, timeline);

    expect(srt).toMatch(/^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/);
    expect(srt).toContain('今天复盘完毕。');
    expect(srt).not.toContain('剪辑分析章节标记不应出现');
    expect(srt).not.toContain('机密代号X99');
    expect(srt).not.toMatch(/\[[^\]]+\]/);

    const parsed = parseSubtitleDocument(srt, 'podcast.srt');
    expect(parsed.format).toBe('srt');
    expect(parsed.cues.length).toBeGreaterThanOrEqual(2);
    expect(parsed.cues.some((c) => c.text === '今天复盘完毕。')).toBe(true);
  });

  it('复用文稿阶段章节生成时间轴、从规划同步主播嘉宾输出复合 Markdown、从 SRT 提取参考资料并支持简介与资料配图', () => {
    const project = buildSampleEditedProject();
    project.planningSnapshot = {
      showTitle: '声裁对谈',
      episodeNumber: 42,
      hostIds: ['p_host'],
      guestIds: ['p_guest'],
      people: [
        {
          id: 'p_host',
          name: '林深',
          role: 'host',
          title: '主理人',
          organization: '声裁FM',
          bio: '关注效率与声音创作',
          expertiseTags: ['播客'],
          notableWorks: '',
          socialAccounts: [{ platform: '即刻', handle: '@linshen', url: 'https://okjk.co/linshen' }],
          contact: '',
          notes: '',
          avatarColor: '#3b82f6',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
        {
          id: 'p_guest',
          name: '陈默',
          nickname: '默默',
          role: 'guest',
          title: '硬件创始人',
          organization: '微光智造',
          bio: '十年供应链一线老兵',
          avatarUrl: 'https://example.com/chenmo-avatar.png',
          posterUrl: 'https://example.com/chenmo.png',
          expertiseTags: ['AI硬件'],
          notableWorks: '',
          socialAccounts: [{ platform: 'X', handle: '@chenmo', url: 'https://x.com/chenmo' }],
          contact: '',
          notes: '内部备注不应导出',
          avatarColor: '#10b981',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
    };

    const timeline = computeEditedTimeline(project);
    // 1. 时间轴直接复用文稿阶段非泛化章节标题（不截断为 8 字）
    const tlItems = buildTimelineItemsFromProject(project, timeline);
    expect(tlItems.some((t) => t.title === '开场：为什么今年大家都在聊AI硬件')).toBe(true);
    expect(tlItems.some((t) => t.title === '供应链避坑与产品定义')).toBe(true);

    // 2. 从规划同步主播与嘉宾并生成复合 Markdown
    const syncedGuests = buildGuestsFromPlanning(project);
    expect(syncedGuests).toHaveLength(2);
    expect(syncedGuests[0].roleLabel).toBe('主播');
    expect(syncedGuests[1].name).toBe('默默');
    expect(syncedGuests[1].customAvatarUrl).toBe('https://example.com/chenmo.png');

    // 3. 从上传的剪辑 SRT 提取参考资料建议
    const srtSample = `1
00:00:01,000 --> 00:00:05,000
今天强烈推荐大家读一下《硬件创业十讲》这本书。

2
00:00:06,000 --> 00:00:10,000
我们平时也会使用工具 Cursor 以及访问 https://wav.pub 来发布节目。`;
    const srtRefs = extractLocalReferences(project, srtSample);
    expect(srtRefs.some((r) => r.title === '《硬件创业十讲》' && r.category === 'book')).toBe(true);
    expect(srtRefs.some((r) => r.note === 'https://wav.pub')).toBe(true);
    expect(srtRefs.some((r) => r.title === 'Cursor' && r.category === 'tool')).toBe(true);

    // 4. 简介模块、参考资料模块配图与自定义 Markdown 选填模块导出到 Markdown 与 HTML
    const sn = buildLocalShownotes(project, timeline);
    sn.summaryImages = [{ id: 'si_1', url: 'https://example.com/intro.png', caption: '录制现场' }];
    sn.references = [{ ...srtRefs[0], imageUrl: 'https://example.com/book.png' }];
    sn.optionalModules = [
      {
        id: 'opt_1',
        name: '听友福利',
        content: '## 🎁 听友福利\n- 关注公众号领取[资料](https://example.com/gift)',
      },
      {
        id: 'opt_2',
        name: '合作交流',
        content: '- 商务合作请联系邮箱',
      },
    ];

    const md = formatShownotesMarkdown(sn);
    expect(md).toContain('## 🎙️ 嘉宾与主播');
    expect(md).toContain('**林深**【即刻：[@linshen](https://okjk.co/linshen)】');
    expect(md).toContain('主理人@声裁FM');
    expect(md).toContain('**默默**【X：[@chenmo](https://x.com/chenmo)】');
    expect(md).toContain('硬件创始人@微光智造');
    expect(md).toContain('![录制现场](https://example.com/intro.png)');
    expect(md).toContain('![《硬件创业十讲》](https://example.com/book.png)');
    expect(md).toContain('![默默 海报](https://example.com/chenmo.png)');
    expect(md).toContain('## 合作交流\n- 商务合作请联系邮箱');
    expect(md).not.toContain('## 🎉 活动信息');
    expect(md).not.toContain('内部备注不应导出');

    const html = formatShownotesHtml(sn);
    expect(html).toContain('https://example.com/intro.png');
    expect(html).toContain('https://example.com/book.png');
    expect(html).toContain('https://example.com/chenmo.png');
    expect(html).toContain('硬件创始人@微光智造');
    expect(html).toContain('<h3>🎁 听友福利</h3>');
    expect(html).toContain('<h3>合作交流</h3>');
    expect(html).toContain('<ul><li>关注公众号领取<a href="https://example.com/gift"');
  });

  it('creates empty shownotes and only counts manually confirmed steps in progress', () => {
    const empty = createEmptyShownotes('');
    expect(empty.episodeTitle).toBe('');
    expect(empty.summary).toBe('');
    expect(empty.guests).toEqual([]);
    expect(empty.timeline).toEqual([]);
    expect(empty.references).toEqual([]);
    expect(getShownotesStepProgress(empty)).toEqual({
      done: 0,
      total: 5,
      percent: 0,
      steps: {
        meta: false,
        summary: false,
        guests: false,
        timeline: false,
        references: false,
      },
    });

    // 即使已有草稿内容，未手动确认也不计入完成度
    const unconfirmedDraft = {
      ...empty,
      episodeTitle: '草稿标题',
      summary: '草稿简介',
      confirmedSteps: { meta: true, summary: false },
    };
    const progress = getShownotesStepProgress(unconfirmedDraft);
    expect(progress.done).toBe(1);
    expect(progress.total).toBe(5);
    expect(progress.percent).toBe(20);
    expect(progress.steps.meta).toBe(true);
    expect(progress.steps.summary).toBe(false);
  });

  it('generates and merges a single shownotes step without overwriting other steps or confirmations', () => {
    const project = buildSampleEditedProject();
    const timeline = computeEditedTimeline(project);
    const current = {
      ...createEmptyShownotes('已有手动标题'),
      summary: '已有手动简介',
      timeline: [{ id: 'tl_keep', timeSec: 12, title: '保留章节', summary: '保留说明' }],
      confirmedSteps: {
        meta: true,
        summary: true,
        timeline: true,
      },
    };

    const summaryPatch = buildLocalShownotesStep('summary', project, timeline, current);
    expect(summaryPatch.summary).toBeTruthy();
    expect(summaryPatch.timeline).toBeUndefined();

    const mergedSummary = mergeCloudShownotesStep(
      current,
      'summary',
      { summary: '云端生成的单步简介内容。' },
      summaryPatch
    );
    expect(mergedSummary.summary).toBe('云端生成的单步简介内容。');
    expect(mergedSummary.episodeTitle).toBe('已有手动标题');
    expect(mergedSummary.timeline).toEqual(current.timeline);
    expect(mergedSummary.confirmedSteps?.meta).toBe(true);
    expect(mergedSummary.confirmedSteps?.timeline).toBe(true);
    // 重新生成的步骤必须重置为未确认，等待用户手动确认
    expect(mergedSummary.confirmedSteps?.summary).toBe(false);

    const metaPatch = buildLocalShownotesStep('meta', project, timeline, mergedSummary);
    expect(metaPatch.titleOptions?.length).toBe(3);
    const mergedMeta = mergeCloudShownotesStep(
      mergedSummary,
      'meta',
      {
        episodeTitle: 'AI 推荐单集标题',
        titleOptions: [
          { style: 'pain_point', label: '悬念/痛点型', title: '标题 A' },
          { style: 'insight', label: '干货/金句型', title: '标题 B' },
          { style: 'narrative', label: '温和/陪伴型', title: '标题 C' },
        ],
      },
      metaPatch
    );
    expect(mergedMeta.episodeTitle).toBe('AI 推荐单集标题');
    expect(mergedMeta.titleOptions).toHaveLength(3);
    expect(mergedMeta.summary).toBe('云端生成的单步简介内容。');
    expect(mergedMeta.confirmedSteps?.meta).toBe(false);
    expect(mergedMeta.confirmedSteps?.timeline).toBe(true);
  });

  it('从规划同步嘉宾时不会拉入未选中的人物库嘉宾，且会移除不在当前规划中的多余人物', () => {
    const project = buildSampleEditedProject();
    project.planningSnapshot = {
      planId: 'plan_solo',
      showTitle: '声裁对谈',
      episodeNumber: 43,
      hostIds: ['p_host'],
      guestIds: [],
      people: [
        {
          id: 'p_host',
          name: '林深',
          role: 'host',
          title: '主理人',
          organization: '声裁FM',
          bio: '关注效率与声音创作',
          expertiseTags: [],
          notableWorks: '',
          socialAccounts: [],
          contact: '',
          notes: '',
          avatarColor: '#3b82f6',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
        {
          id: 'p_other_host',
          name: '多余主播',
          role: 'co_host',
          title: '',
          organization: '',
          bio: '',
          expertiseTags: [],
          notableWorks: '',
          socialAccounts: [],
          contact: '',
          notes: '',
          avatarColor: '#6366f1',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
        {
          id: 'p_other_guest',
          name: '历史嘉宾A',
          role: 'guest',
          title: '',
          organization: '',
          bio: '',
          expertiseTags: [],
          notableWorks: '',
          socialAccounts: [],
          contact: '',
          notes: '',
          avatarColor: '#10b981',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
    };

    // 1. 仅配置了主播、guestIds 为空时，不能把全局人物库里的 guest 全量拉入
    const syncedSolo = buildGuestsFromPlanning(project, []);
    expect(syncedSolo.map((g) => g.name)).toEqual(['林深']);

    // 2. existingGuests 中包含音轨默认人物或已从规划删除的人物时，同步后只保留当前规划中的人物
    const existingWithExtras = [
      {
        id: 'guest_track_1',
        name: '音轨默认嘉宾',
        roleLabel: '嘉宾',
        bio: '',
        contact: '',
        socialAccount: '',
        avatarStyle: 'mic' as const,
        avatarBgColor: '#3b82f6',
        avatarSeed: 'track1',
      },
      {
        id: 'plan_person_p_other_guest',
        name: '历史嘉宾A',
        roleLabel: '嘉宾',
        bio: '',
        contact: '',
        socialAccount: '',
        avatarStyle: 'mic' as const,
        avatarBgColor: '#10b981',
        avatarSeed: 'g1',
      },
      {
        id: 'plan_person_p_host',
        name: '林深',
        roleLabel: '主播',
        bio: '手动补充的简介',
        contact: '',
        socialAccount: '',
        avatarStyle: 'mic' as const,
        avatarBgColor: '#3b82f6',
        avatarSeed: 'h1',
      },
    ];
    const syncedCleaned = buildGuestsFromPlanning(project, existingWithExtras);
    expect(syncedCleaned).toHaveLength(1);
    expect(syncedCleaned[0].name).toBe('林深');
    expect(syncedCleaned[0].bio).toBe('手动补充的简介');
  });
});
