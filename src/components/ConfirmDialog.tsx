import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

export interface ConfirmDialogOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

interface PendingConfirm {
  options: ConfirmDialogOptions;
  resolve: (value: boolean) => void;
}

type Listener = (pending: PendingConfirm | null) => void;

const queue: PendingConfirm[] = [];
let activePending: PendingConfirm | null = null;
const listeners = new Set<Listener>();

function notifyListeners() {
  for (const l of listeners) {
    l(activePending);
  }
}

function showNext() {
  if (activePending || queue.length === 0) return;
  activePending = queue.shift() || null;
  notifyListeners();
}

/**
 * 发起全局非阻塞二次确认弹窗，返回 Promise<boolean>
 */
export function requestConfirm(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    queue.push({ options, resolve });
    showNext();
  });
}

function settleActive(result: boolean) {
  if (!activePending) return;
  const current = activePending;
  activePending = null;
  notifyListeners();
  current.resolve(result);
  setTimeout(showNext, 0);
}

export const ConfirmDialogHost: React.FC = () => {
  const [pending, setPending] = useState<PendingConfirm | null>(activePending);

  useEffect(() => {
    const listener: Listener = (next) => setPending(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!pending) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        settleActive(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        settleActive(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pending]);

  if (!pending) return null;

  const {
    title = '确认删除',
    message,
    confirmText = '确认删除',
    cancelText = '取消',
    danger = true,
  } = pending.options;

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={() => settleActive(false)}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-zinc-700/80 bg-zinc-900/95 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
              danger
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                : 'border-amber-500/40 bg-amber-500/15 text-amber-400'
            }`}
          >
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400 whitespace-pre-wrap break-words">
              {message}
            </p>
          </div>
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => settleActive(false)}
            className="rounded-lg border border-zinc-700 bg-zinc-800/80 px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-700/80 hover:text-zinc-100"
          >
            {cancelText}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => settleActive(true)}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white transition ${
              danger
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-amber-600 hover:bg-amber-500'
            }`}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
};
