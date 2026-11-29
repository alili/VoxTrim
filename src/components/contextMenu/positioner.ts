import type { ContextMenuItem } from './types';

export interface Point2D {
  x: number;
  y: number;
}

export interface Size2D {
  width: number;
  height: number;
}

export interface RectBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * 计算主右键菜单的防溢出位置（空间不足时自动向内翻折并留出边距）。
 */
export function computeContextMenuPosition(
  anchor: Point2D,
  menuSize: Size2D,
  viewport: Size2D,
  margin = 8
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin);

  let left = anchor.x;
  if (anchor.x + menuSize.width + margin > viewport.width) {
    left = anchor.x - menuSize.width;
  }

  let top = anchor.y;
  if (anchor.y + menuSize.height + margin > viewport.height) {
    top = anchor.y - menuSize.height;
  }

  return {
    left: Math.round(clamp(left, margin, maxLeft)),
    top: Math.round(clamp(top, margin, maxTop)),
  };
}

/**
 * 计算二级子菜单的防溢出位置（优先向右展开，空间不足则向左翻折）。
 */
export function computeSubmenuPosition(
  parentRect: RectBox,
  submenuSize: Size2D,
  viewport: Size2D,
  margin = 8
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewport.width - submenuSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - submenuSize.height - margin);

  let left = parentRect.right - 2;
  if (left + submenuSize.width + margin > viewport.width) {
    left = parentRect.left - submenuSize.width + 2;
  }

  let top = parentRect.top - 4;
  if (top + submenuSize.height + margin > viewport.height) {
    top = parentRect.bottom - submenuSize.height + 4;
  }

  return {
    left: Math.round(clamp(left, margin, maxLeft)),
    top: Math.round(clamp(top, margin, maxTop)),
  };
}

function isFocusableItem(item: ContextMenuItem | undefined): boolean {
  if (!item) return false;
  if (item.type === 'action' || item.type === 'submenu') {
    return !item.disabled;
  }
  return false;
}

/**
 * 计算键盘上下导航的下一个可聚焦菜单项索引（跳过 header / separator / disabled）。
 */
export function findNextFocusableIndex(
  items: ContextMenuItem[],
  currentIndex: number,
  direction: 1 | -1
): number {
  const len = items.length;
  if (len === 0) return -1;

  const hasAny = items.some((it) => isFocusableItem(it));
  if (!hasAny) return -1;

  let idx = currentIndex;
  for (let step = 0; step < len; step++) {
    if (idx < 0 || idx >= len) {
      idx = direction === 1 ? 0 : len - 1;
    } else {
      idx = (idx + direction + len) % len;
    }
    if (isFocusableItem(items[idx])) {
      return idx;
    }
  }
  return -1;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'radio',
  'range',
  'color',
  'submit',
  'reset',
  'file',
  'image',
]);

interface MinimalElementLike {
  tagName?: string;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => MinimalElementLike | null;
  isContentEditable?: boolean;
  type?: string;
}

/**
 * 判断是否放行浏览器/WebView 原生右键菜单：
 * 1) Alt + Shift + 右键（开发者调试后门）
 * 2) 可编辑文本输入控件（input / textarea / contenteditable）或显式声明 data-allow-native-context-menu="true"
 * 3) 存在非空文本选区且未在自定义右键区域内
 */
export function shouldAllowNativeContextMenu(
  target: EventTarget | null,
  event: { altKey?: boolean; shiftKey?: boolean },
  selectionText?: string
): boolean {
  if (event.altKey && event.shiftKey) {
    return true;
  }

  const el = target as MinimalElementLike | null;
  if (el) {
    const nativeOverride =
      typeof el.closest === 'function'
        ? el.closest('[data-allow-native-context-menu="true"]')
        : null;
    if (nativeOverride) return true;

    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const inputType = (el.type || 'text').toLowerCase();
      if (!NON_TEXT_INPUT_TYPES.has(inputType)) return true;
    }
    if (el.isContentEditable) return true;
    if (typeof el.closest === 'function') {
      const editableAncestor = el.closest('[contenteditable="true"], [contenteditable=""]');
      if (editableAncestor) return true;
    }
  }

  let resolvedSel = selectionText;
  if (resolvedSel === undefined && typeof window !== 'undefined' && window.getSelection) {
    resolvedSel = window.getSelection()?.toString() ?? '';
  }
  if (resolvedSel && resolvedSel.trim().length > 0) {
    const insideCustom =
      el && typeof el.closest === 'function' ? el.closest('[data-custom-context-menu]') : null;
    if (!insideCustom) {
      return true;
    }
  }

  return false;
}
