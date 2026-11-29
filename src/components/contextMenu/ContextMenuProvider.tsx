import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';
import type {
  ContextMenuItem,
  ContextMenuTone,
  OpenContextMenuOptions,
} from './types';
import {
  computeContextMenuPosition,
  computeSubmenuPosition,
  findNextFocusableIndex,
  shouldAllowNativeContextMenu,
} from './positioner';

interface ContextMenuContextValue {
  openContextMenu: (options: OpenContextMenuOptions) => void;
  openContextMenuFromEvent: (
    e: React.MouseEvent,
    items: ContextMenuItem[],
    options?: { widthClass?: string; onClose?: () => void }
  ) => boolean;
  closeContextMenu: () => void;
  isOpen: boolean;
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null);

const TONE_CLASSES: Record<
  ContextMenuTone,
  { row: string; icon: string }
> = {
  default: {
    row: 'text-zinc-200 hover:bg-zinc-800/90 data-[focused=true]:bg-zinc-800/90',
    icon: 'text-zinc-400',
  },
  primary: {
    row: 'text-blue-200 hover:bg-blue-600/20 data-[focused=true]:bg-blue-600/20',
    icon: 'text-blue-400',
  },
  purple: {
    row: 'text-purple-200 hover:bg-purple-600/25 data-[focused=true]:bg-purple-600/25',
    icon: 'text-purple-400',
  },
  amber: {
    row: 'text-amber-200 hover:bg-amber-600/20 data-[focused=true]:bg-amber-600/20',
    icon: 'text-amber-400',
  },
  emerald: {
    row: 'text-emerald-200 hover:bg-emerald-600/20 data-[focused=true]:bg-emerald-600/20',
    icon: 'text-emerald-400',
  },
  danger: {
    row: 'text-red-300 hover:bg-red-600/20 data-[focused=true]:bg-red-600/20',
    icon: 'text-red-400',
  },
};

interface ActiveMenuState extends OpenContextMenuOptions {
  instanceId: number;
}

interface SubmenuPanelProps {
  items: ContextMenuItem[];
  parentRect: DOMRect;
  onCloseAll: () => void;
  onCloseSelf: () => void;
}

const SubmenuPanel: React.FC<SubmenuPanelProps> = ({
  items,
  parentRect,
  onCloseAll,
  onCloseSelf,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number>(-1);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(
      computeSubmenuPosition(
        {
          left: parentRect.left,
          right: parentRect.right,
          top: parentRect.top,
          bottom: parentRect.bottom,
        },
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight }
      )
    );
  }, [parentRect, items]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        onCloseSelf();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setFocusedIdx((cur) => findNextFocusableIndex(items, cur, 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setFocusedIdx((cur) => findNextFocusableIndex(items, cur, -1));
      } else if (e.key === 'Enter' && focusedIdx >= 0) {
        const item = items[focusedIdx];
        if (item?.type === 'action' && !item.disabled) {
          e.preventDefault();
          e.stopPropagation();
          item.onSelect();
          if (!item.keepOpen) onCloseAll();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [items, focusedIdx, onCloseAll, onCloseSelf]);

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      data-context-menu-root="true"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{
        left: pos ? pos.left : parentRect.right,
        top: pos ? pos.top : parentRect.top,
      }}
      className={`fixed z-[101] min-w-[176px] max-w-[260px] rounded-xl border border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-1 text-xs select-none transition-opacity duration-75 ${
        pos ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      {items.map((item, idx) => {
        if (item.type === 'separator') {
          return (
            <div
              key={item.id ?? `sub-sep-${idx}`}
              className="my-1 border-t border-zinc-800/90"
            />
          );
        }
        if (item.type === 'header') {
          return (
            <div
              key={item.id ?? `sub-hdr-${idx}`}
              className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 flex items-center justify-between gap-2"
            >
              <span className="truncate">{item.label}</span>
              {item.meta && <span className="font-mono text-zinc-500 shrink-0">{item.meta}</span>}
            </div>
          );
        }
        if (item.type === 'custom') {
          return (
            <div key={item.id} className="px-1 py-0.5">
              {item.render({ close: onCloseAll })}
            </div>
          );
        }
        if (item.type !== 'action') return null;

        const Icon = item.icon;
        const tone = TONE_CLASSES[item.tone ?? 'default'];
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            data-focused={focusedIdx === idx ? 'true' : undefined}
            onMouseEnter={() => setFocusedIdx(idx)}
            onClick={() => {
              if (item.disabled) return;
              item.onSelect();
              if (!item.keepOpen) onCloseAll();
            }}
            className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2.5 transition ${
              item.disabled
                ? 'opacity-40 cursor-not-allowed text-zinc-500'
                : `cursor-pointer ${tone.row}`
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {Icon ? (
                <Icon className={`w-3.5 h-3.5 shrink-0 ${item.disabled ? 'text-zinc-500' : tone.icon}`} />
              ) : item.checked !== undefined ? (
                <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                  {item.checked && <Check className="w-3.5 h-3.5 text-blue-400" />}
                </span>
              ) : null}
              <span className="truncate font-medium">{item.label}</span>
            </span>
            <span className="flex items-center gap-1.5 shrink-0">
              {item.checked !== undefined && Icon && item.checked && (
                <Check className="w-3.5 h-3.5 text-blue-400" />
              )}
              {item.shortcut && (
                <span className="font-mono text-[10px] text-zinc-500">{item.shortcut}</span>
              )}
            </span>
          </button>
        );
      })}
    </div>,
    document.body
  );
};

interface ContextMenuSurfaceProps {
  menu: ActiveMenuState;
  onClose: () => void;
}

const ContextMenuSurface: React.FC<ContextMenuSurfaceProps> = ({ menu, onClose }) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number>(-1);
  const [openSubmenu, setOpenSubmenu] = useState<{
    id: string;
    items: ContextMenuItem[];
    rect: DOMRect;
  } | null>(null);

  useLayoutEffect(() => {
    setPos(null);
    setFocusedIdx(-1);
    setOpenSubmenu(null);
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(
      computeContextMenuPosition(
        { x: menu.x, y: menu.y },
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight }
      )
    );
  }, [menu]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handlePointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-context-menu-root="true"]')) return;
      onClose();
    };
    const handleScrollOrWheel = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.('[data-context-menu-root="true"]')) return;
      onClose();
    };
    const handleWindowBlur = () => onClose();
    const handleResize = () => onClose();
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }

      const activeTag = (document.activeElement?.tagName || '').toUpperCase();
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }

      if (openSubmenu) return;

      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        setFocusedIdx((cur) => findNextFocusableIndex(menu.items, cur, 1));
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        setFocusedIdx((cur) => findNextFocusableIndex(menu.items, cur, -1));
      } else if (ev.key === 'ArrowRight' && focusedIdx >= 0) {
        const item = menu.items[focusedIdx];
        if (item?.type === 'submenu' && !item.disabled) {
          ev.preventDefault();
          const rowEl = menuRef.current?.querySelector<HTMLElement>(
            `[data-menu-item-idx="${focusedIdx}"]`
          );
          if (rowEl) {
            setOpenSubmenu({
              id: item.id,
              items: item.items,
              rect: rowEl.getBoundingClientRect(),
            });
          }
        }
      } else if (ev.key === 'Enter' && focusedIdx >= 0) {
        const item = menu.items[focusedIdx];
        if (!item) return;
        if (item.type === 'action' && !item.disabled) {
          ev.preventDefault();
          item.onSelect();
          if (!item.keepOpen) onClose();
        } else if (item.type === 'submenu' && !item.disabled) {
          ev.preventDefault();
          const rowEl = menuRef.current?.querySelector<HTMLElement>(
            `[data-menu-item-idx="${focusedIdx}"]`
          );
          if (rowEl) {
            setOpenSubmenu({
              id: item.id,
              items: item.items,
              rect: rowEl.getBoundingClientRect(),
            });
          }
        }
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('wheel', handleScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('scroll', handleScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('wheel', handleScrollOrWheel, true);
      window.removeEventListener('scroll', handleScrollOrWheel, true);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [menu.items, focusedIdx, openSubmenu, onClose]);

  const scheduleHoverSubmenu = (fn: () => void) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = window.setTimeout(fn, 75);
  };

  return createPortal(
    <>
      <div
        ref={menuRef}
        role="menu"
        data-context-menu-root="true"
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        style={{
          left: pos ? pos.left : menu.x,
          top: pos ? pos.top : menu.y,
        }}
        className={`fixed z-[100] ${
          menu.widthClass ?? 'min-w-[200px] max-w-[290px]'
        } rounded-xl border border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-1 text-xs select-none transition-opacity duration-75 ${
          pos ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {menu.items.map((item, idx) => {
          if (item.type === 'separator') {
            return (
              <div
                key={item.id ?? `sep-${idx}`}
                className="my-1 border-t border-zinc-800/90"
              />
            );
          }

          if (item.type === 'header') {
            return (
              <div
                key={item.id ?? `hdr-${idx}`}
                className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 flex items-center justify-between gap-2"
              >
                <span className="truncate">{item.label}</span>
                {item.meta && (
                  <span className="font-mono text-zinc-500 shrink-0">{item.meta}</span>
                )}
              </div>
            );
          }

          if (item.type === 'custom') {
            return (
              <div
                key={item.id}
                onMouseEnter={() => scheduleHoverSubmenu(() => setOpenSubmenu(null))}
              >
                {item.render({ close: onClose })}
              </div>
            );
          }

          if (item.type === 'submenu') {
            const Icon = item.icon;
            const tone = TONE_CLASSES[item.tone ?? 'default'];
            const isSubOpen = openSubmenu?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isSubOpen}
                disabled={item.disabled}
                data-menu-item-idx={idx}
                data-focused={focusedIdx === idx || isSubOpen ? 'true' : undefined}
                onMouseEnter={(e) => {
                  setFocusedIdx(idx);
                  if (item.disabled) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  scheduleHoverSubmenu(() => {
                    setOpenSubmenu({ id: item.id, items: item.items, rect });
                  });
                }}
                onClick={(e) => {
                  if (item.disabled) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  setOpenSubmenu({ id: item.id, items: item.items, rect });
                }}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2.5 transition ${
                  item.disabled
                    ? 'opacity-40 cursor-not-allowed text-zinc-500'
                    : `cursor-pointer ${tone.row}`
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {Icon && (
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        item.disabled ? 'text-zinc-500' : tone.icon
                      }`}
                    />
                  )}
                  <span className="truncate font-medium">{item.label}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              </button>
            );
          }

          const Icon = item.icon;
          const tone = TONE_CLASSES[item.tone ?? 'default'];
          return (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              data-menu-item-idx={idx}
              data-focused={focusedIdx === idx ? 'true' : undefined}
              onMouseEnter={() => {
                setFocusedIdx(idx);
                scheduleHoverSubmenu(() => setOpenSubmenu(null));
              }}
              onClick={() => {
                if (item.disabled) return;
                item.onSelect();
                if (!item.keepOpen) onClose();
              }}
              className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2.5 transition ${
                item.disabled
                  ? 'opacity-40 cursor-not-allowed text-zinc-500'
                  : `cursor-pointer ${tone.row}`
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {Icon ? (
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      item.disabled ? 'text-zinc-500' : tone.icon
                    }`}
                  />
                ) : item.checked !== undefined ? (
                  <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                    {item.checked && <Check className="w-3.5 h-3.5 text-blue-400" />}
                  </span>
                ) : null}
                <span className="truncate font-medium">{item.label}</span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                {item.checked !== undefined && Icon && item.checked && (
                  <Check className="w-3.5 h-3.5 text-blue-400" />
                )}
                {item.hint && (
                  <span className="text-[10px] text-zinc-500">{item.hint}</span>
                )}
                {item.shortcut && (
                  <span className="font-mono text-[10px] text-zinc-500">
                    {item.shortcut}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {openSubmenu && (
        <SubmenuPanel
          items={openSubmenu.items}
          parentRect={openSubmenu.rect}
          onCloseAll={onClose}
          onCloseSelf={() => setOpenSubmenu(null)}
        />
      )}
    </>,
    document.body
  );
};

export const ContextMenuProvider: React.FC<{
  children: React.ReactNode;
  silentBlankFallback?: boolean;
}> = ({ children, silentBlankFallback = true }) => {
  const [menu, setMenu] = useState<ActiveMenuState | null>(null);
  const instanceCounterRef = useRef(0);
  const activeMenuRef = useRef<ActiveMenuState | null>(null);
  activeMenuRef.current = menu;

  const closeContextMenu = useCallback(() => {
    const prev = activeMenuRef.current;
    if (prev?.onClose) {
      prev.onClose();
    }
    setMenu(null);
  }, []);

  const openContextMenu = useCallback((options: OpenContextMenuOptions) => {
    const prev = activeMenuRef.current;
    if (prev?.onClose) {
      prev.onClose();
    }
    instanceCounterRef.current += 1;
    setMenu({
      ...options,
      instanceId: instanceCounterRef.current,
    });
  }, []);

  const openContextMenuFromEvent = useCallback(
    (
      e: React.MouseEvent,
      items: ContextMenuItem[],
      options?: { widthClass?: string; onClose?: () => void }
    ): boolean => {
      if (e.altKey && e.shiftKey) {
        return false;
      }
      e.preventDefault();
      e.stopPropagation();
      openContextMenu({
        x: e.clientX,
        y: e.clientY,
        items,
        widthClass: options?.widthClass,
        onClose: options?.onClose,
      });
      return true;
    },
    [openContextMenu]
  );

  useEffect(() => {
    if (!silentBlankFallback) return;
    const handleGlobalContextMenu = (ev: MouseEvent) => {
      if (ev.defaultPrevented) return;
      if (shouldAllowNativeContextMenu(ev.target, ev)) return;
      ev.preventDefault();
      closeContextMenu();
    };
    window.addEventListener('contextmenu', handleGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', handleGlobalContextMenu);
  }, [silentBlankFallback, closeContextMenu]);

  const ctxValue = useMemo<ContextMenuContextValue>(
    () => ({
      openContextMenu,
      openContextMenuFromEvent,
      closeContextMenu,
      isOpen: Boolean(menu),
    }),
    [openContextMenu, openContextMenuFromEvent, closeContextMenu, menu]
  );

  return (
    <ContextMenuContext.Provider value={ctxValue}>
      {children}
      {menu && <ContextMenuSurface key={menu.instanceId} menu={menu} onClose={closeContextMenu} />}
    </ContextMenuContext.Provider>
  );
};

export function useContextMenu(): ContextMenuContextValue {
  const ctx = useContext(ContextMenuContext);
  if (!ctx) {
    throw new Error('useContextMenu 必须在 ContextMenuProvider 内部使用');
  }
  return ctx;
}
