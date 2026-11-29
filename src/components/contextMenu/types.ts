import type React from 'react';

export type ContextMenuTone =
  | 'default'
  | 'primary'
  | 'purple'
  | 'amber'
  | 'emerald'
  | 'danger';

export type ContextMenuItem =
  | { type: 'separator'; id?: string }
  | { type: 'header'; id?: string; label: string; meta?: string }
  | {
      type: 'action';
      id: string;
      label: string;
      icon?: React.ComponentType<{ className?: string }>;
      shortcut?: string;
      hint?: string;
      tone?: ContextMenuTone;
      checked?: boolean;
      disabled?: boolean;
      keepOpen?: boolean;
      onSelect: () => void;
    }
  | {
      type: 'submenu';
      id: string;
      label: string;
      icon?: React.ComponentType<{ className?: string }>;
      tone?: ContextMenuTone;
      disabled?: boolean;
      items: ContextMenuItem[];
    }
  | {
      type: 'custom';
      id: string;
      render: (helpers: { close: () => void }) => React.ReactNode;
    };

export interface OpenContextMenuOptions {
  x: number;
  y: number;
  items: ContextMenuItem[];
  widthClass?: string;
  onClose?: () => void;
}
