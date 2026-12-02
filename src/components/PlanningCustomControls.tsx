import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  formatLocalDateKey,
  getMonthGridDays,
  parseToDateKey,
} from '../engine/planningCalendar';

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  dotCls?: string;
}

interface CustomSelectProps<T extends string = string> {
  value: T;
  options: CustomSelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  menuMinWidth?: number;
  align?: 'left' | 'right';
}

export function CustomSelect<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  size = 'sm',
  className = '',
  menuMinWidth = 148,
  align = 'left',
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: menuMinWidth,
  });

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  useEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuRect = menuRef.current?.getBoundingClientRect();
      const measuredHeight = menuRect?.height || Math.min(options.length * 32 + 12, 260);
      const width = Math.min(
        window.innerWidth - 16,
        Math.max(rect.width, menuMinWidth)
      );
      const measuredWidth = Math.min(
        window.innerWidth - 16,
        Math.max(width, menuRect?.width || 0)
      );
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward =
        spaceBelow < measuredHeight + 12 && rect.top > measuredHeight + 12;
      const top = openUpward
        ? Math.max(8, rect.top - measuredHeight - 4)
        : Math.max(8, Math.min(window.innerHeight - measuredHeight - 8, rect.bottom + 4));
      const rawLeft = align === 'right' ? rect.right - measuredWidth : rect.left;
      const left = Math.max(8, Math.min(window.innerWidth - measuredWidth - 8, rawLeft));
      setPos({ top, left, width });
    };

    updatePosition();
    const rafId = requestAnimationFrame(updatePosition);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, options.length, menuMinWidth, align]);

  const sizeCls =
    size === 'xs'
      ? 'px-2 py-0.5 text-[11px] rounded-md'
      : size === 'sm'
      ? 'px-2.5 py-1.5 text-xs rounded-xl'
      : 'px-3 py-1.5 text-xs rounded-xl';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 bg-zinc-950 border border-zinc-700 hover:border-zinc-600 text-zinc-100 transition cursor-pointer focus:outline-none focus:border-indigo-500 ${sizeCls} ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          {selectedOption?.dotCls && (
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${selectedOption.dotCls}`} />
          )}
          <span className="truncate">{selectedOption?.label ?? placeholder}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              top: pos.top,
              left: pos.left,
              minWidth: pos.width,
              maxWidth: 'calc(100vw - 16px)',
            }}
            className="fixed z-[9999] max-h-64 overflow-y-auto rounded-xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-1 space-y-0.5"
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 rounded-lg text-xs text-left flex items-center justify-between gap-2 cursor-pointer transition ${
                    isSelected
                      ? 'bg-indigo-600/25 text-indigo-200 font-semibold'
                      : 'text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    {opt.dotCls && (
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dotCls}`} />
                    )}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {isSelected && <Check className="w-3.5 h-3.5 text-indigo-300 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

interface CustomDatePickerProps {
  value?: string;
  onChange: (dateKey: string) => void;
  placeholder?: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  title?: string;
  allowClear?: boolean;
}

const PICKER_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export const CustomDatePicker: React.FC<CustomDatePickerProps> = ({
  value,
  onChange,
  placeholder = '选择日期',
  size = 'sm',
  className = '',
  title,
  allowClear = true,
}) => {
  const normalizedValue = parseToDateKey(value);
  const todayKey = formatLocalDateKey(new Date());
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const [cursor, setCursor] = useState(() => {
    const base = normalizedValue ? new Date(`${normalizedValue}T00:00:00`) : new Date();
    return { year: base.getFullYear(), month: base.getMonth() };
  });

  useEffect(() => {
    if (!open) return;
    if (normalizedValue) {
      const d = new Date(`${normalizedValue}T00:00:00`);
      if (!Number.isNaN(d.getTime())) {
        setCursor({ year: d.getFullYear(), month: d.getMonth() });
      }
    }

    const updatePosition = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const panelWidth = 264;
      const panelHeight = 296;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < panelHeight + 12 && rect.top > panelHeight + 12;
      const top = openUpward
        ? Math.max(8, rect.top - panelHeight - 4)
        : Math.min(window.innerHeight - panelHeight - 8, rect.bottom + 4);
      const left = Math.max(8, Math.min(window.innerWidth - panelWidth - 8, rect.left));
      setPos({ top, left });
    };

    updatePosition();

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, normalizedValue]);

  const gridDays = useMemo(
    () => getMonthGridDays(cursor.year, cursor.month, todayKey),
    [cursor.year, cursor.month, todayKey]
  );

  const sizeCls =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px] rounded-md'
      : size === 'sm'
      ? 'px-2 py-1 text-[11px] rounded-lg'
      : 'px-3 py-1.5 text-xs rounded-xl';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={title}
        onClick={() => setOpen((v) => !v)}
        className={`w-full inline-flex items-center justify-between gap-1.5 bg-zinc-950 border border-zinc-700 hover:border-zinc-600 text-zinc-100 transition cursor-pointer focus:outline-none focus:border-indigo-500 ${sizeCls} ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          <CalendarIcon className="w-3 h-3 text-zinc-400 shrink-0" />
          <span className={normalizedValue ? 'text-zinc-100' : 'text-zinc-500'}>
            {normalizedValue || placeholder}
          </span>
        </span>
        {allowClear && normalizedValue && (
          <span
            role="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            className="p-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 shrink-0"
            title="清除日期"
          >
            <X className="w-2.5 h-2.5" />
          </span>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{ top: pos.top, left: pos.left, width: 264 }}
            className="fixed z-[9999] rounded-2xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-md shadow-2xl p-3 space-y-2.5"
          >
            {/* 头部月份导航 */}
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() =>
                  setCursor((prev) =>
                    prev.month === 0
                      ? { year: prev.year - 1, month: 11 }
                      : { year: prev.year, month: prev.month - 1 }
                  )
                }
                className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-300 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold text-zinc-100">
                {cursor.year}年 {cursor.month + 1}月
              </span>
              <button
                type="button"
                onClick={() =>
                  setCursor((prev) =>
                    prev.month === 11
                      ? { year: prev.year + 1, month: 0 }
                      : { year: prev.year, month: prev.month + 1 }
                  )
                }
                className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-300 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* 星期头 */}
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {PICKER_WEEKDAYS.map((w) => (
                <div key={w} className="text-[10px] font-medium text-zinc-500 py-0.5">
                  {w}
                </div>
              ))}
            </div>

            {/* 日期网格 */}
            <div className="grid grid-cols-7 gap-0.5">
              {gridDays.map((cell) => {
                const isSelected = cell.dateKey === normalizedValue;
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => {
                      onChange(cell.dateKey);
                      setOpen(false);
                    }}
                    className={`h-7 rounded-lg text-[11px] font-medium transition cursor-pointer flex items-center justify-center ${
                      isSelected
                        ? 'bg-indigo-600 text-white font-bold'
                        : cell.isToday
                        ? 'border border-indigo-500/60 text-indigo-300 hover:bg-indigo-500/20'
                        : cell.isCurrentMonth
                        ? 'text-zinc-200 hover:bg-zinc-800'
                        : 'text-zinc-600 hover:bg-zinc-800/50'
                    }`}
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>

            {/* 底部快捷栏 */}
            <div className="flex items-center justify-between pt-1.5 border-t border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  onChange(todayKey);
                  setOpen(false);
                }}
                className="px-2 py-0.5 rounded-md text-[11px] text-indigo-300 hover:bg-indigo-500/15 cursor-pointer"
              >
                今天 ({todayKey})
              </button>
              {allowClear && (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  className="px-2 py-0.5 rounded-md text-[11px] text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                >
                  清除
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

export interface MultiSelectPersonOption {
  id: string;
  label: string;
  subtitle?: string;
  avatarUrl?: string;
  avatarColor?: string;
  searchText?: string;
}

interface PersonMultiSelectProps {
  values: string[];
  options: MultiSelectPersonOption[];
  onChange: (nextValues: string[]) => void;
  placeholder?: string;
  emptyText?: string;
  accent?: 'blue' | 'emerald' | 'indigo';
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  className?: string;
}

const ACCENT_STYLE_MAP: Record<
  'blue' | 'emerald' | 'indigo',
  {
    chip: string;
    chipRemove: string;
    checkboxSelected: string;
    rowSelected: string;
    quickAdd: string;
    defaultAvatarBg: string;
    focusBorder: string;
  }
> = {
  blue: {
    chip: 'bg-blue-600/20 border-blue-500/50 text-blue-100',
    chipRemove: 'hover:bg-blue-500/30 text-blue-300 hover:text-white',
    checkboxSelected: 'bg-blue-600 border-blue-500 text-white',
    rowSelected: 'bg-blue-600/15 text-blue-100',
    quickAdd: 'text-blue-300 hover:bg-blue-500/15 border-blue-500/35',
    defaultAvatarBg: '#3b82f6',
    focusBorder: 'border-blue-500',
  },
  emerald: {
    chip: 'bg-emerald-600/20 border-emerald-500/50 text-emerald-100',
    chipRemove: 'hover:bg-emerald-500/30 text-emerald-300 hover:text-white',
    checkboxSelected: 'bg-emerald-600 border-emerald-500 text-white',
    rowSelected: 'bg-emerald-600/15 text-emerald-100',
    quickAdd: 'text-emerald-300 hover:bg-emerald-500/15 border-emerald-500/35',
    defaultAvatarBg: '#10b981',
    focusBorder: 'border-emerald-500',
  },
  indigo: {
    chip: 'bg-indigo-600/20 border-indigo-500/50 text-indigo-100',
    chipRemove: 'hover:bg-indigo-500/30 text-indigo-300 hover:text-white',
    checkboxSelected: 'bg-indigo-600 border-indigo-500 text-white',
    rowSelected: 'bg-indigo-600/15 text-indigo-100',
    quickAdd: 'text-indigo-300 hover:bg-indigo-500/15 border-indigo-500/35',
    defaultAvatarBg: '#6366f1',
    focusBorder: 'border-indigo-500',
  },
};

export const PersonMultiSelect: React.FC<PersonMultiSelectProps> = ({
  values,
  options,
  onChange,
  placeholder = '请选择人员',
  emptyText = '暂无可选人员',
  accent = 'indigo',
  onQuickAdd,
  quickAddLabel = '新增',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 260,
  });

  const theme = ACCENT_STYLE_MAP[accent];

  const optionMap = useMemo(() => {
    const map = new Map<string, MultiSelectPersonOption>();
    for (const opt of options) {
      map.set(opt.id, opt);
    }
    return map;
  }, [options]);

  const selectedOptions = useMemo(
    () =>
      values
        .map((id) => optionMap.get(id))
        .filter((opt): opt is MultiSelectPersonOption => Boolean(opt)),
    [values, optionMap]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const haystack = [opt.label, opt.subtitle, opt.searchText]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;

    setQuery('');
    const rafId = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const menuRect = menuRef.current?.getBoundingClientRect();
      const width = Math.min(window.innerWidth - 16, Math.max(rect.width, 260));
      const measuredHeight = menuRect?.height || Math.min(options.length * 46 + 112, 360);
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward =
        spaceBelow < measuredHeight + 12 && rect.top > measuredHeight + 12;
      const top = openUpward
        ? Math.max(8, rect.top - measuredHeight - 4)
        : Math.max(8, Math.min(window.innerHeight - measuredHeight - 8, rect.bottom + 4));
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left));
      setPos({ top, left, width });
    };

    updatePosition();
    const posRafId = requestAnimationFrame(updatePosition);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      updatePosition();
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(posRafId);
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [open, options.length]);

  const toggleOption = (id: string) => {
    if (values.includes(id)) {
      onChange(values.filter((v) => v !== id));
    } else {
      onChange([...values, id]);
    }
  };

  const removeOption = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    onChange(values.filter((v) => v !== id));
  };

  return (
    <>
      <div
        ref={triggerRef}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl bg-zinc-950 border transition cursor-pointer flex items-center justify-between gap-2 focus:outline-none ${
          open ? theme.focusBorder : 'border-zinc-700 hover:border-zinc-600'
        } ${className}`}
      >
        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1.5">
          {selectedOptions.length === 0 ? (
            <span className="text-xs text-zinc-500 px-0.5 truncate">{placeholder}</span>
          ) : (
            selectedOptions.map((opt) => (
              <span
                key={opt.id}
                className={`inline-flex items-center gap-1 pl-1 pr-1 py-0.5 rounded-full border text-[11px] font-medium max-w-full ${theme.chip}`}
              >
                {opt.avatarUrl?.trim() ? (
                  <img
                    src={opt.avatarUrl}
                    alt={opt.label}
                    className="w-4 h-4 rounded-full object-cover border border-white/15 shrink-0"
                  />
                ) : (
                  <span
                    className="w-4 h-4 rounded-full text-[9px] font-bold text-white flex items-center justify-center shrink-0"
                    style={{ backgroundColor: opt.avatarColor || theme.defaultAvatarBg }}
                  >
                    {opt.label.slice(0, 1)}
                  </span>
                )}
                <span className="truncate max-w-[120px]">{opt.label}</span>
                <button
                  type="button"
                  onClick={(e) => removeOption(e, opt.id)}
                  onMouseDown={(e) => e.stopPropagation()}
                  className={`p-0.5 rounded-full transition cursor-pointer shrink-0 ${theme.chipRemove}`}
                  title={`移除 ${opt.label}`}
                  aria-label={`移除 ${opt.label}`}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))
          )}
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </div>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-[9999] rounded-xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-md shadow-2xl overflow-hidden flex flex-col"
          >
            {options.length > 0 && (
              <div className="p-2 border-b border-zinc-800">
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 focus-within:border-zinc-600">
                  <Search className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索姓名、头衔或机构..."
                    className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="text-zinc-500 hover:text-zinc-300 cursor-pointer shrink-0"
                      title="清除搜索"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="max-h-56 overflow-y-auto p-1 space-y-0.5">
              {options.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-zinc-500">
                  {emptyText}
                </div>
              ) : filteredOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-zinc-500">
                  未找到匹配「{query.trim()}」的人员
                </div>
              ) : (
                filteredOptions.map((opt) => {
                  const isSelected = values.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleOption(opt.id)}
                      className={`w-full px-2 py-1.5 rounded-lg text-left flex items-center gap-2 cursor-pointer transition ${
                        isSelected
                          ? `${theme.rowSelected} font-medium`
                          : 'text-zinc-200 hover:bg-zinc-800/80'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition ${
                          isSelected
                            ? theme.checkboxSelected
                            : 'border-zinc-600 bg-zinc-950/70'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>
                      {opt.avatarUrl?.trim() ? (
                        <img
                          src={opt.avatarUrl}
                          alt={opt.label}
                          className="w-5 h-5 rounded-full object-cover border border-white/15 shrink-0"
                        />
                      ) : (
                        <span
                          className="w-5 h-5 rounded-full text-[10px] font-bold text-white flex items-center justify-center shrink-0"
                          style={{ backgroundColor: opt.avatarColor || theme.defaultAvatarBg }}
                        >
                          {opt.label.slice(0, 1)}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs truncate">{opt.label}</div>
                        {opt.subtitle && (
                          <div className="text-[10.5px] text-zinc-400 truncate">
                            {opt.subtitle}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-2.5 py-2 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                <span>已选 {selectedOptions.length} 人</span>
                {selectedOptions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="text-zinc-400 hover:text-zinc-200 hover:underline cursor-pointer"
                  >
                    清空
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {onQuickAdd && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onQuickAdd();
                    }}
                    className={`px-2 py-0.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${theme.quickAdd}`}
                  >
                    <Plus className="w-3 h-3" />
                    <span>{quickAddLabel}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-2.5 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer transition"
                >
                  完成
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
