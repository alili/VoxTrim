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
import { Check } from 'lucide-react';

export type LightContextMenuTone =
  | 'default'
  | 'primary'
  | 'rose'
  | 'amber'
  | 'emerald';

export type LightContextMenuItem =
  | { type: 'separator'; id?: string }
  | { type: 'header'; id?: string; label: string; meta?: string }
  | {
      type: 'action';
      id: string;
      label: string;
      icon?: React.ComponentType<{ className?: string }>;
      tone?: LightContextMenuTone;
      checked?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };

interface LightMenuState {
  instanceId: number;
  x: number;
  y: number;
  items: LightContextMenuItem[];
}

interface LightContextMenuValue {
  openContextMenuFromEvent: (
    e: React.MouseEvent,
    items: LightContextMenuItem[]
  ) => boolean;
  closeContextMenu: () => void;
}

const LightContextMenuContext = createContext<LightContextMenuValue | null>(null);

const TONE_MAP: Record<LightContextMenuTone, { row: string; icon: string }> = {
  default: {
    row: 'text-slate-700 hover:bg-slate-100 data-[focused=true]:bg-slate-100',
    icon: 'text-slate-400',
  },
  primary: {
    row: 'text-indigo-700 hover:bg-indigo-50 data-[focused=true]:bg-indigo-50',
    icon: 'text-indigo-500',
  },
  rose: {
    row: 'text-rose-700 hover:bg-rose-50 data-[focused=true]:bg-rose-50',
    icon: 'text-rose-500',
  },
  amber: {
    row: 'text-amber-700 hover:bg-amber-50 data-[focused=true]:bg-amber-50',
    icon: 'text-amber-500',
  },
  emerald: {
    row: 'text-emerald-700 hover:bg-emerald-50 data-[focused=true]:bg-emerald-50',
    icon: 'text-emerald-500',
  },
};

function clamp(v: number, min: number, max: number): number {
  return max < min ? min : Math.max(min, Math.min(max, v));
}

function shouldAllowNativeLightMenu(target: EventTarget | null, ev: { altKey?: boolean; shiftKey?: boolean }): boolean {
  if (ev.altKey && ev.shiftKey) return true;
  const el = target as HTMLElement | null;
  if (el) {
    if (el.closest?.('[data-allow-native-context-menu="true"]')) return true;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable) return true;
    if (el.closest?.('[contenteditable="true"], [contenteditable=""]')) return true;
  }
  const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '';
  if (sel.trim().length > 0 && !el?.closest?.('[data-custom-context-menu]')) {
    return true;
  }
  return false;
}

const LightContextMenuSurface: React.FC<{
  menu: LightMenuState;
  onClose: () => void;
}> = ({ menu, onClose }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number>(-1);

  useLayoutEffect(() => {
    setPos(null);
    setFocusedIdx(-1);
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = menu.x;
    if (menu.x + rect.width + margin > vw) left = menu.x - rect.width;
    let top = menu.y;
    if (menu.y + rect.height + margin > vh) top = menu.y - rect.height;
    setPos({
      left: Math.round(clamp(left, margin, Math.max(margin, vw - rect.width - margin))),
      top: Math.round(clamp(top, margin, Math.max(margin, vh - rect.height - margin))),
    });
  }, [menu]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest('[data-light-context-menu="true"]')) return;
      onClose();
    };
    const onScrollOrWheel = (e: Event) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-light-context-menu="true"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const len = menu.items.length;
      if (len === 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        let idx = focusedIdx;
        for (let step = 0; step < len; step++) {
          idx = idx < 0 || idx >= len ? (dir === 1 ? 0 : len - 1) : (idx + dir + len) % len;
          const it = menu.items[idx];
          if (it?.type === 'action' && !it.disabled) {
            setFocusedIdx(idx);
            break;
          }
        }
      } else if (e.key === 'Enter' && focusedIdx >= 0) {
        const it = menu.items[focusedIdx];
        if (it?.type === 'action' && !it.disabled) {
          e.preventDefault();
          it.onSelect();
          onClose();
        }
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('wheel', onScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('scroll', onScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('wheel', onScrollOrWheel, true);
      window.removeEventListener('scroll', onScrollOrWheel, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu.items, focusedIdx, onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-light-context-menu="true"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{ left: pos ? pos.left : menu.x, top: pos ? pos.top : menu.y }}
      className={`fixed z-[100] min-w-[200px] max-w-[280px] rounded-xl border border-slate-200/95 bg-white/95 backdrop-blur-md shadow-xl p-1 text-xs text-slate-700 select-none transition-opacity duration-75 ${
        pos ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      {menu.items.map((item, idx) => {
        if (item.type === 'separator') {
          return <div key={item.id ?? `lsep-${idx}`} className="my-1 border-t border-slate-100" />;
        }
        if (item.type === 'header') {
          return (
            <div
              key={item.id ?? `lhdr-${idx}`}
              className="px-2.5 py-1 text-[10px] font-semibold text-slate-400 flex items-center justify-between gap-2"
            >
              <span className="truncate">{item.label}</span>
              {item.meta && <span className="font-mono text-slate-400 shrink-0">{item.meta}</span>}
            </div>
          );
        }
        const Icon = item.icon;
        const tone = TONE_MAP[item.tone ?? 'default'];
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
              onClose();
            }}
            className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 transition ${
              item.disabled
                ? 'opacity-40 cursor-not-allowed text-slate-400'
                : `cursor-pointer ${tone.row}`
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {Icon && (
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${
                    item.disabled ? 'text-slate-400' : tone.icon
                  }`}
                />
              )}
              <span className="truncate font-medium">{item.label}</span>
            </span>
            {item.checked && <Check className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
          </button>
        );
      })}
    </div>,
    document.body
  );
};

export const LightContextMenuProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [menu, setMenu] = useState<LightMenuState | null>(null);
  const counterRef = useRef(0);

  const closeContextMenu = useCallback(() => setMenu(null), []);

  const openContextMenuFromEvent = useCallback(
    (e: React.MouseEvent, items: LightContextMenuItem[]): boolean => {
      if (e.altKey && e.shiftKey) return false;
      e.preventDefault();
      e.stopPropagation();
      counterRef.current += 1;
      setMenu({
        instanceId: counterRef.current,
        x: e.clientX,
        y: e.clientY,
        items,
      });
      return true;
    },
    []
  );

  useEffect(() => {
    const onGlobalContextMenu = (ev: MouseEvent) => {
      if (ev.defaultPrevented) return;
      if (shouldAllowNativeLightMenu(ev.target, ev)) return;
      ev.preventDefault();
      setMenu(null);
    };
    window.addEventListener('contextmenu', onGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', onGlobalContextMenu);
  }, []);

  const value = useMemo(
    () => ({ openContextMenuFromEvent, closeContextMenu }),
    [openContextMenuFromEvent, closeContextMenu]
  );

  return (
    <LightContextMenuContext.Provider value={value}>
      {children}
      {menu && (
        <LightContextMenuSurface key={menu.instanceId} menu={menu} onClose={closeContextMenu} />
      )}
    </LightContextMenuContext.Provider>
  );
};

export function useLightContextMenu(): LightContextMenuValue {
  const ctx = useContext(LightContextMenuContext);
  if (!ctx) {
    throw new Error('useLightContextMenu 必须在 LightContextMenuProvider 内使用');
  }
  return ctx;
}
