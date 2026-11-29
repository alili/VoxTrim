import { describe, expect, it } from 'vitest';
import {
  computeContextMenuPosition,
  computeSubmenuPosition,
  findNextFocusableIndex,
  shouldAllowNativeContextMenu,
  type ContextMenuItem,
} from '../components/contextMenu';

describe('contextMenu positioner & helpers', () => {
  it('places menu at anchor when viewport has enough space', () => {
    const pos = computeContextMenuPosition(
      { x: 120, y: 150 },
      { width: 200, height: 240 },
      { width: 1280, height: 800 }
    );
    expect(pos).toEqual({ left: 120, top: 150 });
  });

  it('flips menu inward when overflowing right and bottom edges', () => {
    const pos = computeContextMenuPosition(
      { x: 1240, y: 760 },
      { width: 200, height: 240 },
      { width: 1280, height: 800 }
    );
    expect(pos).toEqual({ left: 1040, top: 520 });
  });

  it('clamps menu inside tiny viewport', () => {
    const pos = computeContextMenuPosition(
      { x: 10, y: 10 },
      { width: 220, height: 260 },
      { width: 200, height: 200 },
      8
    );
    expect(pos).toEqual({ left: 8, top: 8 });
  });

  it('computes submenu position to right by default and flips left near right edge', () => {
    const rightOpen = computeSubmenuPosition(
      { left: 100, right: 300, top: 120, bottom: 150 },
      { width: 180, height: 140 },
      { width: 1280, height: 800 }
    );
    expect(rightOpen).toEqual({ left: 298, top: 116 });

    const leftFlip = computeSubmenuPosition(
      { left: 1050, right: 1250, top: 700, bottom: 730 },
      { width: 180, height: 140 },
      { width: 1280, height: 800 }
    );
    expect(leftFlip).toEqual({ left: 872, top: 594 });
  });

  it('navigates focusable items skipping headers, separators, and disabled actions', () => {
    const noop = () => {};
    const items: ContextMenuItem[] = [
      { type: 'header', label: 'Header' },
      { type: 'action', id: 'a1', label: 'A1', onSelect: noop },
      { type: 'separator' },
      { type: 'action', id: 'a2', label: 'A2', disabled: true, onSelect: noop },
      { type: 'submenu', id: 's1', label: 'Sub', items: [] },
    ];
    expect(findNextFocusableIndex(items, -1, 1)).toBe(1);
    expect(findNextFocusableIndex(items, 1, 1)).toBe(4);
    expect(findNextFocusableIndex(items, 4, 1)).toBe(1);
    expect(findNextFocusableIndex(items, 1, -1)).toBe(4);
    expect(findNextFocusableIndex([{ type: 'separator' }], -1, 1)).toBe(-1);
  });

  it('allows native context menu for Alt+Shift, inputs, contenteditable, and non-custom text selection', () => {
    expect(shouldAllowNativeContextMenu(null, { altKey: true, shiftKey: true }, '')).toBe(true);
    expect(
      shouldAllowNativeContextMenu({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget, {}, '')
    ).toBe(true);
    expect(
      shouldAllowNativeContextMenu({ tagName: 'TEXTAREA' } as unknown as EventTarget, {}, '')
    ).toBe(true);
    expect(
      shouldAllowNativeContextMenu({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget, {}, '')
    ).toBe(true);
    expect(
      shouldAllowNativeContextMenu({ tagName: 'P' } as unknown as EventTarget, {}, 'selected text')
    ).toBe(true);
    expect(
      shouldAllowNativeContextMenu(
        { tagName: 'DIV', closest: () => null } as unknown as EventTarget,
        {},
        ''
      )
    ).toBe(false);
  });
});
