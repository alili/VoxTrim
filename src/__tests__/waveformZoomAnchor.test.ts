import { describe, expect, it } from 'vitest';
import { computeAnchoredZoomViewport, DEFAULT_PROJECT_WAVEFORM_ZOOM } from '../components/WaveformEditorBar';
import { resolveWaveformZoomShortcutAction } from '../engine/timelineEngine';

describe('computeAnchoredZoomViewport', () => {
  it('光标在工作区内时，保持光标在屏幕中的相对横坐标不变', () => {
    // 当前视窗为 [0.2, 0.7]（zoom = 2x, span = 0.5），光标在 0.35（距视窗左缘 30%）
    const res = computeAnchoredZoomViewport({
      targetZoom: 4,
      currentZoom: 2,
      currentViewStartRatio: 0.2,
      maxZoom: 200,
      cursorAnchorRatio: 0.35,
      playheadRatio: 0.8,
    });

    expect(res.zoom).toBe(4);
    const nextSpan = 1 / res.zoom; // 0.25
    const nextFrac = (0.35 - res.viewStartRatio) / nextSpan;
    expect(nextFrac).toBeCloseTo(0.3, 6);
  });

  it('光标不在工作区内时，以播放游标为中心进行缩放（游标位于视窗偏左）', () => {
    const res = computeAnchoredZoomViewport({
      targetZoom: 4,
      currentZoom: 2,
      currentViewStartRatio: 0.1,
      maxZoom: 200,
      cursorAnchorRatio: null,
      playheadRatio: 0.35,
    });

    expect(res.zoom).toBe(4);
    const nextSpan = 1 / res.zoom; // 0.25
    // 游标在 0.35，应处于新视窗 [0.225, 0.475] 的正中心 50%
    expect(res.viewStartRatio).toBeCloseTo(0.35 - nextSpan * 0.5, 6);
    expect((0.35 - res.viewStartRatio) / nextSpan).toBeCloseTo(0.5, 6);
  });

  it('光标不在工作区内且游标当前在视窗外时，缩放后仍自动以游标为中心', () => {
    const res = computeAnchoredZoomViewport({
      targetZoom: 5,
      currentZoom: 2,
      currentViewStartRatio: 0.0,
      maxZoom: 200,
      cursorAnchorRatio: undefined,
      playheadRatio: 0.75,
    });

    expect(res.zoom).toBe(5);
    const nextSpan = 1 / 5; // 0.2
    expect(res.viewStartRatio).toBeCloseTo(0.75 - nextSpan * 0.5, 6);
  });

  it('游标贴近开头或结尾时正确夹紧边界，缩放到 1x 时归零', () => {
    const nearStart = computeAnchoredZoomViewport({
      targetZoom: 4,
      currentZoom: 1,
      currentViewStartRatio: 0,
      maxZoom: 200,
      cursorAnchorRatio: null,
      playheadRatio: 0.02,
    });
    expect(nearStart.viewStartRatio).toBe(0);

    const nearEnd = computeAnchoredZoomViewport({
      targetZoom: 4,
      currentZoom: 1,
      currentViewStartRatio: 0,
      maxZoom: 200,
      cursorAnchorRatio: null,
      playheadRatio: 0.98,
    });
    expect(nearEnd.viewStartRatio).toBeCloseTo(0.75, 6);

    const reset = computeAnchoredZoomViewport({
      targetZoom: 1,
      currentZoom: 10,
      currentViewStartRatio: 0.4,
      maxZoom: 200,
      cursorAnchorRatio: null,
      playheadRatio: 0.45,
    });
    expect(reset).toEqual({ zoom: 1, viewStartRatio: 0 });
  });
});

describe('resolveWaveformZoomShortcutAction', () => {
  it('识别主键盘与小键盘的放大/缩小快捷键并兼容中文输入法 e.code', () => {
    expect(resolveWaveformZoomShortcutAction({ key: '=' })).toBe('zoom_in');
    expect(resolveWaveformZoomShortcutAction({ key: '+' })).toBe('zoom_in');
    expect(resolveWaveformZoomShortcutAction({ key: 'Process', code: 'Equal' })).toBe('zoom_in');
    expect(resolveWaveformZoomShortcutAction({ key: '+', code: 'NumpadAdd' })).toBe('zoom_in');

    expect(resolveWaveformZoomShortcutAction({ key: '-' })).toBe('zoom_out');
    expect(resolveWaveformZoomShortcutAction({ key: '_' })).toBe('zoom_out');
    expect(resolveWaveformZoomShortcutAction({ key: 'Process', code: 'Minus' })).toBe('zoom_out');
    expect(resolveWaveformZoomShortcutAction({ key: '-', code: 'NumpadSubtract' })).toBe('zoom_out');
  });

  it('带 Cmd/Ctrl/Alt 修饰键或无关按键时返回 null', () => {
    expect(resolveWaveformZoomShortcutAction({ key: '=', metaKey: true })).toBeNull();
    expect(resolveWaveformZoomShortcutAction({ key: '-', ctrlKey: true })).toBeNull();
    expect(resolveWaveformZoomShortcutAction({ key: '=', altKey: true })).toBeNull();
    expect(resolveWaveformZoomShortcutAction({ key: 'a', code: 'KeyA' })).toBeNull();
  });

  it('打开工程默认采用 200x 缩放视图', () => {
    expect(DEFAULT_PROJECT_WAVEFORM_ZOOM).toBe(200);
  });
});
