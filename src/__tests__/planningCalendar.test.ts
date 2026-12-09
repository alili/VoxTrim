import { describe, expect, it } from 'vitest';
import {
  buildPlanningCalendarEvents,
  combineDateAndTime,
  EPISODE_LIFECYCLE_STAGES,
  formatRelativeScheduleDate,
  getMonthGridDays,
  getNextLifecycleStage,
  getPlanStageRawDate,
  getStudioPlanPublishDateKey,
  getUnscheduledPlans,
  groupCalendarEventsByDate,
  isStudioPastPlan,
  normalizePlanToLifecycleStage,
  parseToDateKey,
  parseToTimePart,
  partitionStudioPlans,
  updatePlanStageDateTime,
} from '../engine/planningCalendar';
import {
  ALL_TITLE_TEMPLATE_FILTER_ID,
  countPlansByTitleTemplate,
  createEmptyEpisodePlan,
  createEmptyPlanningState,
  filterPlansByTitleTemplate,
  formatEpisodeTitleWithTemplate,
  getPlanFormattedTitle,
  inferNextEpisodeNumber,
  migratePlanningStudioState,
  NO_TITLE_TEMPLATE_ID,
  reorderShowPlansInState,
} from '../engine/planningStore';
import { RssEpisodeItem } from '../types/planningAndPublish';

describe('planningCalendar & episode lifecycle', () => {
  it('defines the 6-stage episode lifecycle in order and maps legacy statuses', () => {
    expect(EPISODE_LIFECYCLE_STAGES.map((s) => s.label)).toEqual([
      '大纲',
      '录制',
      '对稿',
      '剪辑',
      'Shownotes',
      '发布',
    ]);

    expect(normalizePlanToLifecycleStage('draft')).toBe('outline');
    expect(normalizePlanToLifecycleStage('outlined')).toBe('outline');
    expect(normalizePlanToLifecycleStage('guest_shared')).toBe('outline');
    expect(normalizePlanToLifecycleStage('ready_to_record')).toBe('recording');
    expect(normalizePlanToLifecycleStage('recorded')).toBe('recording');
    expect(normalizePlanToLifecycleStage('transcript')).toBe('transcript');
    expect(normalizePlanToLifecycleStage('editing')).toBe('editing');
    expect(normalizePlanToLifecycleStage('review')).toBe('review');
    expect(normalizePlanToLifecycleStage('published')).toBe('published');

    expect(getNextLifecycleStage('outline')).toBe('recording');
    expect(getNextLifecycleStage('recording')).toBe('transcript');
    expect(getNextLifecycleStage('transcript')).toBe('editing');
    expect(getNextLifecycleStage('editing')).toBe('review');
    expect(getNextLifecycleStage('review')).toBe('published');
    expect(getNextLifecycleStage('published')).toBeNull();
  });

  it('parses RSS pubDate and pure YYYY-MM-DD dates into YYYY-MM-DD keys', () => {
    expect(parseToDateKey('2026-11-29')).toBe('2026-11-29');
    expect(parseToDateKey('2026-11-29T00:00:00Z')).toBe('2026-11-29');
    expect(parseToDateKey('Sun, 15 Nov 2026 08:00:00 +0800')).toBe('2026-11-15');
    expect(parseToDateKey('')).toBe('');
  });

  it('builds a 42-day Monday-first calendar grid for a given month', () => {
    // 2026-11-01 是周日，周一作为第一天，前面应有 6 天（10/26 - 10/31）
    const grid = getMonthGridDays(2026, 10, '2026-11-29');
    expect(grid).toHaveLength(42);
    expect(grid[0].dateKey).toBe('2026-10-26');
    expect(grid[0].isCurrentMonth).toBe(false);
    expect(grid[6].dateKey).toBe('2026-11-01');
    expect(grid[6].isCurrentMonth).toBe(true);
    const todayCell = grid.find((c) => c.dateKey === '2026-11-29');
    expect(todayCell?.isToday).toBe(true);
  });

  it('aggregates published RSS episodes, planned publish dates, record dates, and lifecycle milestones', () => {
    const pastEpisodes: RssEpisodeItem[] = [
      {
        id: 'ep_1',
        guid: 'guid_1',
        title: 'EP10 播客商业化复盘',
        pubDate: '2026-11-10',
        durationText: '52:10',
        durationSec: 3130,
        summary: '复盘过去一年',
        keywords: ['商业化'],
      },
    ];

    const planScheduled = createEmptyEpisodePlan({
      id: 'plan_1',
      title: 'EP11 AI 音频工作流',
      status: 'editing',
      plannedRecordDate: '2026-11-20',
      plannedPublishDate: '2026-11-30',
      lifecycleDates: {
        outline: '2026-11-18',
        recording: '2026-11-20',
        transcript: '2026-11-22',
        editing: '2026-11-25',
        review: '2026-11-28',
        published: '2026-11-30',
      },
    });

    const planUnscheduled = createEmptyEpisodePlan({
      id: 'plan_2',
      title: 'EP12 待定选题',
      status: 'outline',
    });

    const events = buildPlanningCalendarEvents(pastEpisodes, [planScheduled, planUnscheduled]);
    const grouped = groupCalendarEventsByDate(events);

    expect(grouped['2026-11-10']?.[0].kind).toBe('published_episode');
    expect(grouped['2026-11-20']?.[0].kind).toBe('planned_record');
    expect(grouped['2026-11-30']?.[0].kind).toBe('planned_publish');
    expect(grouped['2026-11-30']?.[0].stage).toBe('published');
    expect(grouped['2026-11-30']?.[0].subtitle).toContain('剪辑');
    expect(grouped['2026-11-22']?.[0].kind).toBe('lifecycle_milestone');
    expect(grouped['2026-11-22']?.[0].stage).toBe('transcript');

    const unscheduled = getUnscheduledPlans([planScheduled, planUnscheduled]);
    expect(unscheduled.map((p) => p.id)).toEqual(['plan_2']);
  });

  it('parses and updates lifecycle node dates and times while preserving timePart across drags', () => {
    expect(parseToDateKey('2026-12-03 14:30')).toBe('2026-12-03');
    expect(parseToTimePart('2026-12-03 14:30')).toBe('14:30');
    expect(parseToTimePart('2026-12-03')).toBe('');
    expect(combineDateAndTime('2026-12-03', '09:15')).toBe('2026-12-03 09:15');

    let plan = createEmptyEpisodePlan({
      id: 'plan_dt',
      title: 'EP99 排期时间测试',
      plannedRecordDate: '2026-12-01 15:00',
      lifecycleDates: {
        recording: '2026-12-01 15:00',
        editing: '2026-12-03',
      },
    });

    // 拖动录制节点到 2026-12-05，保留原时间 15:00
    plan = updatePlanStageDateTime(plan, 'recording', '2026-12-05');
    expect(plan.plannedRecordDate).toBe('2026-12-05 15:00');
    expect(getPlanStageRawDate(plan, 'recording')).toBe('2026-12-05 15:00');

    // 调整剪辑节点时间
    plan = updatePlanStageDateTime(plan, 'editing', '2026-12-06', '20:00');
    expect(plan.lifecycleDates?.editing).toBe('2026-12-06 20:00');

    const events = buildPlanningCalendarEvents([], [plan]);
    const recEvent = events.find((e) => e.kind === 'planned_record');
    const editEvent = events.find((e) => e.kind === 'lifecycle_milestone' && e.stage === 'editing');
    expect(recEvent?.dateKey).toBe('2026-12-05');
    expect(recEvent?.timePart).toBe('15:00');
    expect(editEvent?.dateKey).toBe('2026-12-06');
    expect(editEvent?.timePart).toBe('20:00');
  });

  it('formats future schedule dates as relative labels and past dates as MM-DD', () => {
    const today = '2026-11-29';
    expect(formatRelativeScheduleDate('2026-11-29', today)).toBe('今天');
    expect(formatRelativeScheduleDate('2026-11-30', today)).toBe('明天');
    expect(formatRelativeScheduleDate('2026-12-01', today)).toBe('后天');
    expect(formatRelativeScheduleDate('2026-12-04 14:00', today)).toBe('5天后');
    expect(formatRelativeScheduleDate('2026-12-15', today)).toBe('2周后');
    expect(formatRelativeScheduleDate('2027-02-01', today)).toBe('2个月后');
    expect(formatRelativeScheduleDate('2026-11-25', today)).toBe('11-25');
  });

  it('formats episode titles with custom number templates and infers next episode number', () => {
    expect(
      formatEpisodeTitleWithTemplate('EP{num:02} | {title}', {
        num: 5,
        title: 'AI 播客工作流',
      })
    ).toBe('EP05 | AI 播客工作流');

    expect(
      formatEpisodeTitleWithTemplate('第{num:03}期：{show} - {title}', {
        num: 12,
        title: '音频剪辑技巧',
        showTitle: '声裁电台',
      })
    ).toBe('第012期：声裁电台 - 音频剪辑技巧');

    const pastEpisodes: RssEpisodeItem[] = [
      {
        id: 'ep1',
        guid: 'g1',
        title: 'EP09 | 旧节目',
        pubDate: '2026-10-01',
        durationText: '30:00',
        durationSec: 1800,
        summary: '',
        keywords: [],
      },
      {
        id: 'ep2',
        guid: 'g2',
        title: '第14期：最新往期',
        pubDate: '2026-10-15',
        durationText: '30:00',
        durationSec: 1800,
        summary: '',
        keywords: [],
      },
    ];
    const plan = createEmptyEpisodePlan({
      id: 'p_tpl',
      title: '新主题',
      episodeNumber: 15,
    });
    expect(inferNextEpisodeNumber(pastEpisodes, [plan])).toBe(16);
    expect(
      getPlanFormattedTitle(plan, {
        title: '声裁电台',
        episodeTitleTemplate: 'EP{num:03} · {title}',
      })
    ).toBe('EP015 · 新主题');
  });

  it('supports multiple title template systems per show (e.g., EP, SP, 特别专题) with independent numbering', () => {
    const show = {
      title: '声裁电台',
      episodeTitleTemplates: [
        { id: 'tpl_ep', name: '正片 EP', template: 'EP{num:02} | {title}' },
        { id: 'tpl_sp', name: '特别篇 SP', template: 'SP{num:02} | {title}' },
        { id: 'tpl_special', name: '特别专题', template: '特别专题{num:02} · {title}' },
      ],
    };

    const pastEpisodes: RssEpisodeItem[] = [
      {
        id: 'ep1',
        guid: 'g1',
        title: 'EP12 | 日常更新',
        pubDate: '2026-10-01',
        durationText: '30:00',
        durationSec: 1800,
        summary: '',
        keywords: [],
      },
      {
        id: 'ep2',
        guid: 'g2',
        title: 'SP03 | 年终回顾',
        pubDate: '2026-10-10',
        durationText: '40:00',
        durationSec: 2400,
        summary: '',
        keywords: [],
      },
    ];

    const planEp = createEmptyEpisodePlan({
      id: 'p_ep',
      title: '常规对谈',
      titleTemplateId: 'tpl_ep',
      episodeNumber: 13,
    });
    const planSp = createEmptyEpisodePlan({
      id: 'p_sp',
      title: '幕后花絮',
      titleTemplateId: 'tpl_sp',
      episodeNumber: 4,
    });
    const planSpecial = createEmptyEpisodePlan({
      id: 'p_special',
      title: 'AI 创作专场',
      titleTemplateId: 'tpl_special',
      episodeNumber: 1,
    });

    expect(
      inferNextEpisodeNumber(pastEpisodes, [planEp, planSp, planSpecial], show.episodeTitleTemplates[0])
    ).toBe(14);
    expect(
      inferNextEpisodeNumber(pastEpisodes, [planEp, planSp, planSpecial], show.episodeTitleTemplates[1])
    ).toBe(5);
    expect(
      inferNextEpisodeNumber(pastEpisodes, [planEp, planSp, planSpecial], show.episodeTitleTemplates[2])
    ).toBe(2);

    expect(getPlanFormattedTitle(planEp, show)).toBe('EP13 | 常规对谈');
    expect(getPlanFormattedTitle(planSp, show)).toBe('SP04 | 幕后花絮');
    expect(getPlanFormattedTitle(planSpecial, show)).toBe('特别专题01 · AI 创作专场');
  });

  it('reorders plans for a specific show while keeping other shows intact', () => {
    const base = createEmptyPlanningState();
    const p1 = createEmptyEpisodePlan({ id: 'p1', showId: 's1', title: 'A' });
    const p2 = createEmptyEpisodePlan({ id: 'p2', showId: 's2', title: 'Other' });
    const p3 = createEmptyEpisodePlan({ id: 'p3', showId: 's1', title: 'B' });
    const p4 = createEmptyEpisodePlan({ id: 'p4', showId: 's1', title: 'C' });

    const state = {
      ...base,
      plans: [p1, p2, p3, p4],
    };

    const reordered = reorderShowPlansInState(state, 's1', ['p4', 'p1', 'p3']);
    expect(reordered.plans.map((p) => p.id)).toEqual(['p4', 'p2', 'p1', 'p3']);
  });

  it('preserves show episodeTitleTemplates and episodeTitleTemplate across migratePlanningStudioState', () => {
    const rawState = {
      shows: [
        {
          id: 'show_tpl_keep',
          title: '模板持久化节目',
          description: '',
          source: 'scratch' as const,
          hostIds: [],
          pastEpisodes: [],
          episodeTitleTemplate: 'EP{num:02} | {title}',
          episodeTitleTemplates: [
            { id: 'tpl_ep', name: '正片 EP', template: 'EP{num:02} | {title}' },
            { id: 'tpl_sp', name: '特别篇 SP', template: 'SP{num:02} | {title}' },
          ],
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      activeShowId: 'show_tpl_keep',
      plans: [
        createEmptyEpisodePlan({
          id: 'plan_tpl_keep',
          showId: 'show_tpl_keep',
          title: '保留测试',
          titleTemplateId: 'tpl_sp',
          episodeNumber: 7,
        }),
      ],
      activePlanId: 'plan_tpl_keep',
      people: [],
      rssUrl: '',
      show: null,
      pastEpisodes: [],
    };

    const migrated = migratePlanningStudioState(rawState);
    expect(migrated.shows?.[0].episodeTitleTemplate).toBe('EP{num:02} | {title}');
    expect(migrated.shows?.[0].episodeTitleTemplates).toHaveLength(2);
    expect(migrated.shows?.[0].episodeTitleTemplates?.[1].template).toBe('SP{num:02} | {title}');
    expect(migrated.plans[0].titleTemplateId).toBe('tpl_sp');
    expect(migrated.plans[0].episodeNumber).toBe(7);
  });

  it('filters and counts episode plans by album series (title template)', () => {
    const show = {
      episodeTitleTemplates: [
        { id: 'tpl_ep', name: '正片 EP', template: 'EP{num:02} | {title}' },
        { id: 'tpl_sp', name: '特别篇 SP', template: 'SP{num:02} | {title}' },
      ],
    };
    const pLegacy = createEmptyEpisodePlan({ id: 'p_legacy', title: '历史默认', titleTemplateId: null });
    const pEp = createEmptyEpisodePlan({ id: 'p_ep', title: '正片', titleTemplateId: 'tpl_ep' });
    const pSp = createEmptyEpisodePlan({ id: 'p_sp', title: '特别篇', titleTemplateId: 'tpl_sp' });
    const pNone = createEmptyEpisodePlan({
      id: 'p_none',
      title: '无系列',
      titleTemplateId: NO_TITLE_TEMPLATE_ID,
    });
    const allPlans = [pLegacy, pEp, pSp, pNone];

    expect(filterPlansByTitleTemplate(allPlans, ALL_TITLE_TEMPLATE_FILTER_ID, show)).toHaveLength(4);
    expect(filterPlansByTitleTemplate(allPlans, 'tpl_ep', show).map((p) => p.id)).toEqual([
      'p_legacy',
      'p_ep',
    ]);
    expect(filterPlansByTitleTemplate(allPlans, 'tpl_sp', show).map((p) => p.id)).toEqual(['p_sp']);
    expect(
      filterPlansByTitleTemplate(allPlans, NO_TITLE_TEMPLATE_ID, show).map((p) => p.id)
    ).toEqual(['p_none']);

    expect(countPlansByTitleTemplate(allPlans, show)).toEqual({
      byTemplateId: { tpl_ep: 2, tpl_sp: 1 },
      unassigned: 1,
    });

    const showWithoutSeries = { episodeTitleTemplates: [] };
    expect(countPlansByTitleTemplate(allPlans, showWithoutSeries)).toEqual({
      byTemplateId: {},
      unassigned: 4,
    });
  });

  it('partitions studio active plans and past plans sorted by publish date desc', () => {
    const nowMs = new Date('2026-12-07T09:00:00+08:00').getTime();

    const activeEditing = createEmptyEpisodePlan({
      id: 'p_active_edit',
      title: '进行中剪辑',
      status: 'editing',
      plannedPublishDate: '2026-12-10',
    });
    const futureScheduled = createEmptyEpisodePlan({
      id: 'p_future_sched',
      title: '未来定时发布',
      status: 'published',
      plannedPublishDate: '2026-12-12 07:00',
    });
    const pastByDate = createEmptyEpisodePlan({
      id: 'p_past_date',
      title: '已过发布日',
      status: 'editing',
      plannedPublishDate: '2026-12-02',
    });
    const pastNoDatePublished = createEmptyEpisodePlan({
      id: 'p_past_pub_nodate',
      title: '无日期已发布',
      status: 'published',
      plannedPublishDate: '',
      plannedRecordDate: '2026-12-04',
    });
    const pastByHistory = createEmptyEpisodePlan({
      id: 'p_past_history',
      title: '立即发布记录',
      status: 'review',
      plannedPublishDate: '2026-12-15',
    });

    const linkedMap = new Map([
      [
        futureScheduled.id,
        {
          publishConfig: {
            episodeMeta: { scheduledAt: '2026-12-12T07:00' },
            publishHistory: [{ status: 'success', mode: 'schedule', publishedAt: '2026-12-06T10:00:00Z' }],
          },
        },
      ],
      [
        pastByHistory.id,
        {
          publishConfig: {
            publishHistory: [{ status: 'success', mode: 'publish', publishedAt: '2026-12-06T12:00:00Z' }],
          },
        },
      ],
    ]);

    expect(isStudioPastPlan(activeEditing, null, nowMs)).toBe(false);
    expect(isStudioPastPlan(futureScheduled, linkedMap.get(futureScheduled.id), nowMs)).toBe(false);
    expect(isStudioPastPlan(pastByDate, null, nowMs)).toBe(true);
    expect(isStudioPastPlan(pastNoDatePublished, null, nowMs)).toBe(true);
    expect(isStudioPastPlan(pastByHistory, linkedMap.get(pastByHistory.id), nowMs)).toBe(true);

    expect(getStudioPlanPublishDateKey(pastByHistory, linkedMap.get(pastByHistory.id))).toBe('2026-12-06');
    expect(getStudioPlanPublishDateKey(pastNoDatePublished, null)).toBe('2026-12-04');
    expect(getStudioPlanPublishDateKey(pastByDate, null)).toBe('2026-12-02');

    const { activePlans, pastPlans } = partitionStudioPlans(
      [pastByDate, activeEditing, pastNoDatePublished, futureScheduled, pastByHistory],
      (pl) => linkedMap.get(pl.id),
      nowMs
    );
    expect(activePlans.map((p) => p.id)).toEqual(['p_active_edit', 'p_future_sched']);
    expect(pastPlans.map((p) => p.id)).toEqual([
      'p_past_history',
      'p_past_pub_nodate',
      'p_past_date',
    ]);
  });
});
