import { describe, expect, it } from 'vitest';
import {
  createEmptyProjectState,
  parsePodcraftProjectJson,
  serializeProjectToPodcraftJson,
} from '../data/emptyProject';
import { computeEditedTimeline } from '../engine/timelineEngine';
import {
  addProofreadAnnotation,
  applyOutlineTimelineToProject,
  buildDocumentTokenVisualMap,
  buildProofreadWaveformOverlays,
  confirmHighlightAnnotationToProject,
  markDeleteAnnotationsConfirmedForTokens,
  removeOutlineSection,
  renameOutlineSection,
  resolveEffectiveAnnotationStatus,
  resolveSelectedTokensByBoundary,
  splitOutlineSectionAtTime,
  suggestOutlineTitleFromText,
  DocumentFlatToken,
} from '../engine/documentEditorHelpers';

describe('documentEditorHelpers', () => {
  const sampleTokens: DocumentFlatToken[] = [
    { tokenId: 't1', text: '大家', startSec: 0, endSec: 0.4, speakerId: 'spk_1', deleted: false },
    { tokenId: 't2', text: '好，', startSec: 0.4, endSec: 0.8, speakerId: 'spk_1', deleted: false },
    { tokenId: 't3', text: '那个', startSec: 0.8, endSec: 1.1, speakerId: 'spk_1', deleted: true },
    { tokenId: 't4', text: '今天', startSec: 1.1, endSec: 1.5, speakerId: 'spk_2', deleted: false },
    { tokenId: 't5', text: '聊聊播客。', startSec: 1.5, endSec: 2.3, speakerId: 'spk_2', deleted: false },
  ];

  it('resolves forward, backward, and cross-paragraph selections with kept/deleted split', () => {
    const forward = resolveSelectedTokensByBoundary(sampleTokens, 't2', 't4');
    expect(forward).not.toBeNull();
    expect(forward?.tokenIds).toEqual(['t2', 't3', 't4']);
    expect(forward?.keptTokenIds).toEqual(['t2', 't4']);
    expect(forward?.deletedTokenIds).toEqual(['t3']);
    expect(forward?.text).toBe('好，那个今天');
    expect(forward?.startSec).toBeCloseTo(0.4, 3);
    expect(forward?.endSec).toBeCloseTo(1.5, 3);
    expect(forward?.speakerId).toBe('spk_1');

    const backward = resolveSelectedTokensByBoundary(sampleTokens, 't5', 't2');
    expect(backward).not.toBeNull();
    expect(backward?.tokenIds).toEqual(['t2', 't3', 't4', 't5']);
    expect(backward?.keptTokenIds).toEqual(['t2', 't4', 't5']);
    expect(backward?.deletedTokenIds).toEqual(['t3']);

    expect(resolveSelectedTokensByBoundary(sampleTokens, 'missing', 't2')).toBeNull();
  });

  it('suggests concise outline title from selected text', () => {
    expect(suggestOutlineTitleFromText('  欢迎来到本期节目   ')).toBe('欢迎来到本期节目');
    expect(
      suggestOutlineTitleFromText('这是一个非常长非常长超过十八个字的章节标题用来测试截断')
    ).toBe('这是一个非常长非常长超过十八个字的章…');
    expect(suggestOutlineTitleFromText('   ', 3)).toBe('第 3 节');
  });

  it('splits outline sections in sorted order and updates nearby section instead of duplicating', () => {
    const fromEmpty = splitOutlineSectionAtTime([], 12.4, '核心观点', '讨论重点');
    expect(fromEmpty).toHaveLength(2);
    expect(fromEmpty[0].timeSec).toBe(0);
    expect(fromEmpty[1].timeSec).toBeCloseTo(12.4, 2);
    expect(fromEmpty[1].title).toBe('核心观点');
    expect(fromEmpty[1].summary).toBe('讨论重点');

    // Nearby timestamp (<0.5s) updates existing section
    const updatedNearby = splitOutlineSectionAtTime(fromEmpty, 12.6, '核心观点（更新）');
    expect(updatedNearby).toHaveLength(2);
    expect(updatedNearby[1].title).toBe('核心观点（更新）');

    // Far timestamp inserts sorted
    const insertedMiddle = splitOutlineSectionAtTime(updatedNearby, 5.2, '背景介绍');
    expect(insertedMiddle.map((s) => s.title)).toEqual(['开场与引入', '背景介绍', '核心观点（更新）']);
  });

  it('renames and removes outline sections while always preserving at least one section', () => {
    const base = [
      { id: 's1', timeSec: 0, title: '开场' },
      { id: 's2', timeSec: 30, title: '正题' },
    ];
    const renamed = renameOutlineSection(base, 's2', '深度拆解');
    expect(renamed[1].title).toBe('深度拆解');

    const removed = removeOutlineSection(renamed, 's2');
    expect(removed).toHaveLength(1);
    expect(removed[0].id).toBe('s1');

    // Cannot remove the last remaining section
    const keepLast = removeOutlineSection(removed, 's1');
    expect(keepLast).toHaveLength(1);
    expect(keepLast[0].id).toBe('s1');
  });

  it('applies outline timeline to project state with or without existing shownotes', () => {
    const state = createEmptyProjectState();
    state.projectTitle = '测试播客';
    state.shownotes = undefined;

    const timeline = [{ id: 's1', timeSec: 0, title: '开场' }];
    const withNewShownotes = applyOutlineTimelineToProject(state, timeline);
    expect(withNewShownotes.shownotes).toBeDefined();
    expect(withNewShownotes.shownotes?.episodeTitle).toBe('测试播客');
    expect(withNewShownotes.shownotes?.timeline).toEqual(timeline);

    const updatedTimeline = [
      { id: 's1', timeSec: 0, title: '开场' },
      { id: 's2', timeSec: 45, title: 'Q&A' },
    ];
    const withExisting = applyOutlineTimelineToProject(withNewShownotes, updatedTimeline);
    expect(withExisting.shownotes?.timeline).toEqual(updatedTimeline);
  });

  it('creates non-destructive proofread annotations without altering text, deleted flags, or highlights', () => {
    const state = createEmptyProjectState();
    state.tracks = [
      {
        id: 'sp_1',
        name: '主播',
        role: 'host',
        roleLabel: '主持人',
        color: '#6366f1',
        rawLufs: -16,
        autoGainDb: 0,
        syncOffsetMs: 0,
        roomToneStartMs: 0,
        roomToneEndMs: 500,
        peaks: [],
        solo: false,
        muted: false,
      },
    ];
    state.blocks = [
      {
        blockId: 'b1',
        speakerId: 'sp_1',
        chapterTitle: '开场',
        tokens: [
          {
            id: 'w1',
            type: 'word',
            text: '今天',
            sourceStartMs: 0,
            sourceEndMs: 600,
            durationSec: 0.6,
            origDurationSec: 0.6,
          },
          {
            id: 'w2',
            type: 'word',
            text: '天气不错',
            sourceStartMs: 600,
            sourceEndMs: 1400,
            durationSec: 0.8,
            origDurationSec: 0.8,
          },
        ],
      },
    ];

    // 1. 建议删除：不改字、不置 deleted、不加 highlights
    const resDel = addProofreadAnnotation(state, {
      kind: 'suggest_delete',
      tokenIds: ['w1'],
      sourceStartMs: 0,
      sourceEndMs: 600,
      speakerId: 'sp_1',
      quoteText: '今天',
      authorName: '张三',
    });
    expect(resDel.nextState.blocks[0].tokens[0].text).toBe('今天');
    expect(resDel.nextState.blocks[0].tokens[0].deleted).toBeUndefined();
    expect(resDel.nextState.highlights).toHaveLength(0);
    expect(resDel.nextState.documentAnnotations).toHaveLength(1);
    expect(resDel.annotation.authorName).toBe('张三');
    expect(resDel.annotation.status).toBe('pending');

    // 同 tokenIds 同类型再次标注时去重更新，不重复堆叠
    const resDedup = addProofreadAnnotation(resDel.nextState, {
      kind: 'suggest_delete',
      tokenIds: ['w1'],
      sourceStartMs: 0,
      sourceEndMs: 600,
      speakerId: 'sp_1',
      quoteText: '今天',
      authorName: '李四',
      note: '口误重复',
    });
    expect(resDedup.nextState.documentAnnotations).toHaveLength(1);
    expect(resDedup.nextState.documentAnnotations?.[0].authorName).toBe('李四');
    expect(resDedup.nextState.documentAnnotations?.[0].note).toBe('口误重复');

    // 2. 建议金句：不直接写入 state.highlights
    const resHl = addProofreadAnnotation(resDedup.nextState, {
      kind: 'suggest_highlight',
      tokenIds: ['w2'],
      sourceStartMs: 600,
      sourceEndMs: 1400,
      speakerId: 'sp_1',
      quoteText: '天气不错',
      authorName: '王五',
    });
    expect(resHl.nextState.highlights).toHaveLength(0);

    // 3. 波形投影仅输出待确认建议，剪辑台删除后自动移除淡红蒙版并反向同步为已确认
    const tlBefore = computeEditedTimeline(resHl.nextState);
    const overlaysBefore = buildProofreadWaveformOverlays(resHl.nextState, tlBefore, tlBefore.totalEditedDurationSec);
    expect(overlaysBefore.some((o) => o.annotation.kind === 'suggest_delete')).toBe(true);

    const visualBefore = buildDocumentTokenVisualMap(resHl.nextState);
    expect(visualBefore.get('w1')?.primaryTagVariant).toBe('pending_delete');
    expect(visualBefore.get('w1')?.primaryTagLabel).toBe('待删·李四');
    expect(visualBefore.get('w2')?.primaryTagVariant).toBe('pending_highlight');
    expect(visualBefore.get('w2')?.primaryTagLabel).toBe('待金句·王五');

    // 模拟剪辑台删除 w1
    const afterCutState = {
      ...resHl.nextState,
      blocks: resHl.nextState.blocks.map((b) => ({
        ...b,
        tokens: b.tokens.map((t) => (t.id === 'w1' ? { ...t, deleted: true, deletedBy: '李四' } : t)),
      })),
      documentAnnotations: markDeleteAnnotationsConfirmedForTokens(
        resHl.nextState.documentAnnotations,
        new Set(['w1']),
        resHl.nextState.blocks,
        '剪辑台'
      ),
    };
    expect(
      resolveEffectiveAnnotationStatus(
        afterCutState.documentAnnotations![1],
        afterCutState.blocks,
        afterCutState.highlights
      )
    ).toBe('confirmed');
    const visualAfterCut = buildDocumentTokenVisualMap(afterCutState);
    expect(visualAfterCut.get('w1')?.primaryTagVariant).toBe('confirmed_delete');
    expect(visualAfterCut.get('w1')?.primaryTagLabel).toBe('✓已剪·李四');

    const tlAfterCut = computeEditedTimeline(afterCutState);
    const overlaysAfterCut = buildProofreadWaveformOverlays(afterCutState, tlAfterCut, tlAfterCut.totalEditedDurationSec);
    expect(overlaysAfterCut.some((o) => o.annotation.kind === 'suggest_delete')).toBe(false);

    // 4. 剪辑台确认采纳金句建议，保留原提出人并区分待确认/已确认
    const hlAnnId = afterCutState.documentAnnotations!.find((a) => a.kind === 'suggest_highlight')!.id;
    const confirmedHlRes = confirmHighlightAnnotationToProject(afterCutState, hlAnnId, '剪辑台');
    expect(confirmedHlRes.createdHighlight?.proposedBy).toBe('王五');
    expect(confirmedHlRes.nextState.highlights).toHaveLength(1);
    const visualAfterHl = buildDocumentTokenVisualMap(confirmedHlRes.nextState);
    expect(visualAfterHl.get('w2')?.primaryTagVariant).toBe('confirmed_highlight');
    expect(visualAfterHl.get('w2')?.primaryTagLabel).toBe('✓金句·王五');

    // 5. .podcraft 持久化往返保留 documentAnnotations、deletedBy 与 proposedBy
    const json = serializeProjectToPodcraftJson(confirmedHlRes.nextState);
    const parsed = parsePodcraftProjectJson(json);
    expect(parsed.documentAnnotations).toHaveLength(2);
    expect(parsed.highlights[0]?.proposedBy).toBe('王五');
    expect(parsed.blocks[0]?.tokens[0]?.deletedBy).toBe('李四');

    // 6. 波形框选 state.bleepRanges 在文稿模式视觉映射中也标记为 confirmedBleeped
    const targetTok = confirmedHlRes.nextState.blocks[0].tokens[1];
    const bleepState = {
      ...confirmedHlRes.nextState,
      highlights: [],
      documentAnnotations: [],
      bleepRanges: [
        {
          id: 'br_doc_1',
          sourceStartMs: targetTok.sourceStartMs,
          sourceEndMs: targetTok.sourceEndMs,
        },
      ],
    };
    const visualAfterBleep = buildDocumentTokenVisualMap(bleepState);
    expect(visualAfterBleep.get(targetTok.id)?.confirmedBleeped).toBe(true);
    expect(visualAfterBleep.get(targetTok.id)?.primaryTagVariant).toBe('confirmed_bleep');
  });
});
