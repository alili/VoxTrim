import { describe, expect, it } from 'vitest';
import { createEmptyProjectState } from '../data/emptyProject';
import { createEmptyEpisodePlan, createShowFromScratch } from '../engine/planningStore';
import {
  assessPlanUrgency,
  comparePlansByUrgency,
  resolveShowNearestTask,
} from '../engine/planningUrgency';
import { EpisodePlan } from '../types/planningAndPublish';
import { PodcastProjectState } from '../types/podcast';

const NOW = new Date('2026-12-01T10:00:00+08:00');

function makeTrack(id: string, durationMs: number) {
  return {
    id,
    name: '主轨',
    role: 'host' as const,
    roleLabel: '主播',
    color: '#6366f1',
    durationMs,
    rawLufs: -18,
    autoGainDb: 0,
    syncOffsetMs: 0,
    roomToneStartMs: 0,
    roomToneEndMs: 0,
    peaks: [],
    volume: 1,
    muted: false,
    solo: false,
  };
}

function makeQuestion(id: string) {
  return {
    id,
    stage: 'core' as const,
    question: '测试问题',
    intent: '测试意图',
    followUps: [],
    estimatedMin: 10,
    guestVisible: true,
  };
}

describe('planningUrgency 智能排序引擎', () => {
  it('即将录制但没有提纲时，比录制更远或已有提纲的条目更紧急', () => {
    const soonNoOutline = createEmptyEpisodePlan({
      id: 'p-soon-no-outline',
      title: '明天录制无提纲',
      status: 'outline',
      plannedRecordDate: '2026-12-02', // 1天后录制，lead=2 -> slack=-1
      questions: [],
    });
    const soonWithOutline = createEmptyEpisodePlan({
      id: 'p-soon-with-outline',
      title: '明天录制已有提纲',
      status: 'outline',
      plannedRecordDate: '2026-12-02', // slack=-1，但已有提纲
      questions: [makeQuestion('q1')],
    });
    const laterNoOutline = createEmptyEpisodePlan({
      id: 'p-later-no-outline',
      title: '5天后录制无提纲',
      status: 'outline',
      plannedRecordDate: '2026-12-06', // 5天后录制，slack=+3
      questions: [],
    });

    const u1 = assessPlanUrgency(soonNoOutline, null, NOW);
    expect(u1.level).toBe('critical');
    expect(u1.bottleneck).toBe('missing_outline');
    expect(u1.badgeLabel).toBe('急 · 缺提纲');

    const sorted = [laterNoOutline, soonWithOutline, soonNoOutline].sort((a, b) =>
      comparePlansByUrgency(a, b, undefined, NOW)
    );
    expect(sorted.map((p) => p.id)).toEqual([
      'p-soon-no-outline',
      'p-soon-with-outline',
      'p-later-no-outline',
    ]);
  });

  it('同日发布时，未剪辑完成比仅缺 Shownotes 更紧急（剪辑更耗时）', () => {
    const editingPlan = createEmptyEpisodePlan({
      id: 'p-editing',
      title: '3天后发布尚未剪辑完成',
      status: 'editing',
      plannedPublishDate: '2026-12-04', // 3天后发布，剪辑lead=3 -> slack=0
    });
    const editingProj = createEmptyProjectState();
    editingProj.tracks = [makeTrack('t1', 3600_000)];
    editingProj.savedPlayheadSec = 360; // 剪辑进度 10%

    const shownotesPlan = createEmptyEpisodePlan({
      id: 'p-shownotes',
      title: '3天后发布仅缺Shownotes',
      status: 'review',
      plannedPublishDate: '2026-12-04', // 3天后发布，shownotes lead=1 -> slack=+2
    });
    const shownotesProj = createEmptyProjectState();
    shownotesProj.mergedAudioPath = '/tmp/final.wav';

    const projMap = new Map<string, PodcastProjectState>([
      [editingPlan.id, editingProj],
      [shownotesPlan.id, shownotesProj],
    ]);

    const uEdit = assessPlanUrgency(editingPlan, editingProj, NOW);
    const uSn = assessPlanUrgency(shownotesPlan, shownotesProj, NOW);

    expect(uEdit.bottleneck).toBe('editing_due');
    expect(uEdit.level).toBe('high');
    expect(uEdit.badgeLabel).toBe('急 · 待剪辑');

    expect(uSn.bottleneck).toBe('shownotes_due');
    expect(uSn.effectiveSlackDays).toBeGreaterThan(uEdit.effectiveSlackDays!);

    const sorted = [shownotesPlan, editingPlan].sort((a, b) =>
      comparePlansByUrgency(a, b, (p) => projMap.get(p.id), NOW)
    );
    expect(sorted.map((p) => p.id)).toEqual(['p-editing', 'p-shownotes']);
  });

  it('即将发布还没写 Shownotes 时也会识别为高紧急度', () => {
    const plan = createEmptyEpisodePlan({
      id: 'p-sn-urgent',
      title: '明天发布还没写Shownotes',
      status: 'review',
      plannedPublishDate: '2026-12-02', // 1天后发布，lead=1 -> slack=0
    });
    const proj = createEmptyProjectState();
    proj.mergedAudioPath = '/tmp/final.wav';

    const u = assessPlanUrgency(plan, proj, NOW);
    expect(u.bottleneck).toBe('shownotes_due');
    expect(u.level).toBe('high');
    expect(u.badgeLabel).toBe('补 Shownotes');
  });

  it('对稿阶段会扣除后续剪辑与 Shownotes 所需预留时间', () => {
    const transcriptPlan = createEmptyEpisodePlan({
      id: 'p-transcript',
      title: '4天后发布还在对稿',
      status: 'transcript',
      plannedPublishDate: '2026-12-05', // 4天后发布，需预留5天 -> slack=-1
    });
    const farOutlinePlan = createEmptyEpisodePlan({
      id: 'p-far-outline',
      title: '6天后录制无提纲',
      status: 'outline',
      plannedRecordDate: '2026-12-07', // 6天后录制，lead=2 -> slack=+4
    });

    const uTranscript = assessPlanUrgency(transcriptPlan, null, NOW);
    expect(uTranscript.bottleneck).toBe('transcript_reserve_editing');
    expect(uTranscript.effectiveSlackDays).toBe(-1);
    expect(uTranscript.level).toBe('critical');
    expect(uTranscript.badgeLabel).toBe('急 · 预留剪辑');

    const sorted = [farOutlinePlan, transcriptPlan].sort((a, b) =>
      comparePlansByUrgency(a, b, undefined, NOW)
    );
    expect(sorted.map((p) => p.id)).toEqual(['p-transcript', 'p-far-outline']);
  });

  it('同为剪辑中且同日发布，完成度越低的条目越靠前', () => {
    const lowEditPlan = createEmptyEpisodePlan({
      id: 'p-edit-10',
      title: '剪辑10%',
      status: 'editing',
      plannedPublishDate: '2026-12-03',
    });
    const lowEditProj = createEmptyProjectState();
    lowEditProj.tracks = [makeTrack('t1', 1000_000)];
    lowEditProj.savedPlayheadSec = 100; // 10%

    const highEditPlan = createEmptyEpisodePlan({
      id: 'p-edit-80',
      title: '剪辑80%',
      status: 'editing',
      plannedPublishDate: '2026-12-03',
    });
    const highEditProj = createEmptyProjectState();
    highEditProj.tracks = [makeTrack('t1', 1000_000)];
    highEditProj.savedPlayheadSec = 800; // 80%

    const projMap = new Map<string, PodcastProjectState>([
      [lowEditPlan.id, lowEditProj],
      [highEditPlan.id, highEditProj],
    ]);

    const sorted = [highEditPlan, lowEditPlan].sort((a, b) =>
      comparePlansByUrgency(a, b, (p) => projMap.get(p.id), NOW)
    );
    expect(sorted.map((p) => p.id)).toEqual(['p-edit-10', 'p-edit-80']);
  });

  it('排序梯队正确：有排期未完成 -> 无排期未完成 -> 已定时预订 -> 已发布', () => {
    const scheduled = createEmptyEpisodePlan({
      id: 'p-scheduled',
      title: '有排期',
      status: 'outline',
      plannedRecordDate: '2026-12-20',
      questions: [makeQuestion('q1')],
    });
    const unscheduled = createEmptyEpisodePlan({
      id: 'p-unscheduled',
      title: '无排期',
      status: 'outline',
      plannedRecordDate: '',
    });
    const reserved = createEmptyEpisodePlan({
      id: 'p-reserved',
      title: '已定时',
      status: 'published',
      plannedPublishDate: '2026-12-05',
    });
    const reservedProj = createEmptyProjectState();
    reservedProj.publishConfig = {
      episodeMeta: {
        seasonNumber: '1',
        episodeNumber: '1',
        explicit: false,
        tags: [],
        publishMode: 'schedule',
        scheduledAt: '2026-12-05T10:00:00Z',
        contentFormat: 'markdown',
      },
      publishHistory: [
        {
          id: 'h1',
          publishedAt: '2026-12-01T08:00:00Z',
          title: '已定时',
          mode: 'schedule',
          status: 'success',
          endpoint: 'https://example.com',
          message: 'ok',
        },
      ],
    };
    const published = createEmptyEpisodePlan({
      id: 'p-published',
      title: '已发布',
      status: 'published',
      plannedPublishDate: '',
    });

    const projMap = new Map<string, PodcastProjectState>([[reserved.id, reservedProj]]);

    const input: EpisodePlan[] = [published, unscheduled, reserved, scheduled];
    const sorted = input.sort((a, b) =>
      comparePlansByUrgency(a, b, (p) => projMap.get(p.id), NOW)
    );
    expect(sorted.map((p) => p.id)).toEqual([
      'p-scheduled',
      'p-unscheduled',
      'p-reserved',
      'p-published',
    ]);
  });

  it('已有录音文件或关联工程时即使没有提纲，也不会提示缺提纲', () => {
    const withRecFiles = createEmptyEpisodePlan({
      id: 'p-with-rec',
      title: '已有录音无提纲',
      status: 'outline',
      plannedRecordDate: '2026-12-01',
      plannedPublishDate: '2026-12-10',
      linkedRecordingFiles: ['/tmp/host.wav'],
      questions: [],
    });
    const uRec = assessPlanUrgency(withRecFiles, null, NOW);
    expect(uRec.bottleneck).not.toBe('missing_outline');
    expect(uRec.bottleneck).not.toBe('polish_outline');
    expect(uRec.bottleneck).toBe('transcript_reserve_editing');

    const withProjectPath = createEmptyEpisodePlan({
      id: 'p-with-proj-path',
      title: '已关联工程尚未加载且无提纲',
      status: 'draft',
      plannedRecordDate: '2026-12-01',
      plannedPublishDate: '2026-12-10',
      linkedProjectPath: '/tmp/ep01.podcraft',
      questions: [],
    });
    const uProjPath = assessPlanUrgency(withProjectPath, null, NOW);
    expect(uProjPath.bottleneck).not.toBe('missing_outline');
    expect(uProjPath.bottleneck).not.toBe('polish_outline');
    expect(uProjPath.bottleneck).toBe('transcript_reserve_editing');
  });
});

describe('resolveShowNearestTask 首页最近任务解析', () => {
  const baseShow = createShowFromScratch({ title: '测试播客' });
  const showWithTpl = {
    ...baseShow,
    episodeTitleTemplate: 'EP{num} {title}',
  };

  it('优先返回排期最紧急的未发布单集并格式化标题、流程与倒计时', () => {
    const farPlan = createEmptyEpisodePlan({
      id: 'p-far',
      showId: showWithTpl.id,
      title: '远期选题',
      episodeNumber: 13,
      status: 'outline',
      plannedRecordDate: '2026-12-10',
    });
    const nearEditingPlan = createEmptyEpisodePlan({
      id: 'p-near-edit',
      showId: showWithTpl.id,
      title: '音频精剪实战',
      episodeNumber: 12,
      status: 'editing',
      plannedPublishDate: '2026-12-03',
      linkedProjectPath: '/tmp/ep12.podcraft',
    });
    const editingProj = createEmptyProjectState();
    editingProj.tracks = [makeTrack('t1', 600_000)];
    editingProj.savedPlayheadSec = 120;

    const task = resolveShowNearestTask(
      showWithTpl,
      [farPlan, nearEditingPlan],
      (pl) => (pl.id === 'p-near-edit' ? editingProj : null),
      NOW
    );

    expect(task).not.toBeNull();
    expect(task?.plan.id).toBe('p-near-edit');
    expect(task?.episodeTitle).toBe('EP12 音频精剪实战');
    expect(task?.stage).toBe('editing');
    expect(task?.stageLabel).toBe('剪辑');
    expect(task?.scheduleHint).toBe('后天');
  });

  it('自动排除已过发布时间与已完成发布的单集，保留已定时预订未到发布时间的单集', () => {
    const pastPlan = createEmptyEpisodePlan({
      id: 'p-past',
      showId: showWithTpl.id,
      title: '已过发布日',
      status: 'editing',
      plannedPublishDate: '2026-11-29',
    });
    const completedPlan = createEmptyEpisodePlan({
      id: 'p-completed',
      showId: showWithTpl.id,
      title: '已完成发布',
      status: 'published',
      plannedPublishDate: '',
    });
    const reservedPlan = createEmptyEpisodePlan({
      id: 'p-reserved',
      showId: showWithTpl.id,
      title: '已定时预订',
      episodeNumber: 15,
      status: 'published',
      plannedPublishDate: '2026-12-05',
      linkedProjectPath: '/tmp/ep15.podcraft',
    });
    const reservedProj = createEmptyProjectState();
    reservedProj.publishConfig = {
      episodeMeta: {
        seasonNumber: '',
        episodeNumber: '15',
        explicit: false,
        tags: [],
        publishMode: 'schedule',
        scheduledAt: '2026-12-05T07:00',
        contentFormat: 'html',
      },
      publishHistory: [
        {
          id: 'h1',
          publishedAt: '2026-12-01T09:00:00Z',
          title: '已定时预订',
          mode: 'schedule',
          status: 'success',
          endpoint: 'https://wav.pub',
          message: 'ok',
        },
      ],
    };

    const task = resolveShowNearestTask(
      showWithTpl,
      [pastPlan, completedPlan, reservedPlan],
      (pl) => (pl.id === 'p-reserved' ? reservedProj : null),
      NOW
    );
    expect(task?.plan.id).toBe('p-reserved');
    expect(task?.stage).toBe('published');
    expect(task?.stageLabel).toBe('发布');

    const emptyTask = resolveShowNearestTask(
      showWithTpl,
      [pastPlan, completedPlan],
      undefined,
      NOW
    );
    expect(emptyTask).toBeNull();
  });

  it('录制阶段仅设文件夹保持 recording，关联录音文件或工程后推进为 transcript', () => {
    const dirOnlyPlan = createEmptyEpisodePlan({
      id: 'p-dir-only',
      showId: showWithTpl.id,
      title: '仅设录制文件夹',
      status: 'recording',
      linkedRecordingDir: '/tmp/rec-dir',
      linkedRecordingFiles: [],
      plannedRecordDate: '2026-12-02',
    });
    const uDirOnly = assessPlanUrgency(dirOnlyPlan, null, NOW);
    expect(uDirOnly.stage).toBe('recording');

    const withFilePlan = createEmptyEpisodePlan({
      id: 'p-with-file',
      showId: showWithTpl.id,
      title: '已有录音文件',
      status: 'recording',
      linkedRecordingFiles: ['/tmp/rec-dir/mic1.wav'],
      plannedPublishDate: '2026-12-08',
    });
    const uWithFile = assessPlanUrgency(withFilePlan, null, NOW);
    expect(uWithFile.stage).toBe('transcript');
  });

  it('所有单集均无排期时按 updatedAt 降序选择最近编辑的任务', () => {
    const olderPlan: EpisodePlan = {
      ...createEmptyEpisodePlan({
        id: 'p-older',
        showId: showWithTpl.id,
        title: '较早编辑',
        status: 'outline',
      }),
      updatedAt: '2026-11-28T10:00:00.000Z',
    };
    const newerPlan: EpisodePlan = {
      ...createEmptyEpisodePlan({
        id: 'p-newer',
        showId: showWithTpl.id,
        title: '最近编辑',
        status: 'outline',
      }),
      updatedAt: '2026-11-30T18:00:00.000Z',
    };

    const task = resolveShowNearestTask(showWithTpl, [olderPlan, newerPlan], undefined, NOW);
    expect(task?.plan.id).toBe('p-newer');
    expect(task?.stage).toBe('outline');
    expect(task?.scheduleHint).toBeUndefined();
  });
});
