import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AppUpdateCheckResult,
  AppUpdateProgress,
  cancelAppUpdateDownload,
  formatUpdateBytes,
  openExternalDownloadUrl,
  setSkippedUpdateVersion,
  startDownloadAndInstallUpdate,
} from '../engine/appUpdater';

interface AppUpdateModalProps {
  open: boolean;
  currentVersion: string;
  checkResult: AppUpdateCheckResult | null;
  checking: boolean;
  checkError: string | null;
  onRecheck: () => void;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  open,
  currentVersion,
  checkResult,
  checking,
  checkError,
  onRecheck,
  onClose,
  onNotify,
}) => {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setInstallError(null);
      if (!installing) {
        setProgress(null);
      }
    }
  }, [open, installing]);

  if (!open) return null;

  const latest = checkResult?.latest || null;
  const hasUpdate = Boolean(checkResult?.hasUpdate && latest);
  const isMandatory = Boolean(hasUpdate && latest?.isMandatory);
  const canSelfUpdate = Boolean(checkResult?.versionInfo.canSelfUpdate);
  const cannotReason = checkResult?.versionInfo.cannotSelfUpdateReason || null;
  const manualDownloadUrl = latest?.dmgUrl || latest?.downloadUrl || '';

  const handleStartInstall = async () => {
    if (!latest || installing) return;
    setInstalling(true);
    setInstallError(null);
    setProgress({
      stage: 'downloading',
      percent: 2,
      downloadedBytes: 0,
      totalBytes: latest.fileSize || 0,
      message: `正在准备下载 v${latest.version}...`,
      isDone: false,
      error: null,
    });
    try {
      const msg = await startDownloadAndInstallUpdate(latest, (p) => {
        setProgress(p);
      });
      onNotify?.(msg);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setInstallError(errMsg);
      setInstalling(false);
    }
  };

  const handleCancelDownload = async () => {
    try {
      await cancelAppUpdateDownload();
    } catch {
      // ignore
    } finally {
      setInstalling(false);
      setProgress(null);
    }
  };

  const handleSkipVersion = () => {
    if (latest?.version) {
      setSkippedUpdateVersion(latest.version);
      onNotify?.(`已跳过 v${latest.version} 版本提醒，可随时在「工具 -> 检查更新」中手动升级`);
    }
    onClose();
  };

  const handleClose = () => {
    if (installing || isMandatory) return;
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-zinc-700/90 bg-zinc-900 text-zinc-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
              <Rocket className="w-4 h-4 text-indigo-300" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
                <span>客户端在线升级</span>
                <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-300">
                  当前 v{currentVersion}
                </span>
              </h2>
              <p className="text-[11px] text-zinc-400">
                声裁 VoxTrim 桌面端自动检查与安全更新
              </p>
            </div>
          </div>

          {!installing && !isMandatory && (
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {checking && !checkResult ? (
            <div className="py-8 flex flex-col items-center justify-center gap-3 text-zinc-300">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
              <div className="text-xs">正在连接云端检查最新版本...</div>
            </div>
          ) : checkError ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-rose-200 text-xs">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">检查更新失败</div>
                  <div className="text-rose-300/90 mt-1">{checkError}</div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onRecheck}
                  disabled={checking}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                  <span>重试检查</span>
                </button>
              </div>
            </div>
          ) : hasUpdate && latest ? (
            <>
              <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-300" />
                    <span className="text-sm font-bold text-white">
                      发现新版本 v{latest.version}
                    </span>
                    {isMandatory && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-400/40 text-[10px] font-semibold text-rose-200">
                        重要强制更新
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-zinc-300">
                    {formatUpdateBytes(latest.fileSize)}
                  </span>
                </div>

                {latest.publishedAt && (
                  <div className="text-[11px] text-zinc-400">
                    发布日期：{latest.publishedAt.slice(0, 10)} · 平台：{latest.platform}
                  </div>
                )}

                {latest.releaseNotes ? (
                  <div className="mt-2 rounded-lg bg-zinc-950/70 border border-zinc-800 p-3 text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                    {latest.releaseNotes}
                  </div>
                ) : (
                  <div className="text-xs text-zinc-400">
                    包含性能优化与稳定性修复，建议升级到最新版本。
                  </div>
                )}

                {latest.sha256 && (
                  <div className="flex items-center gap-1.5 text-[10px] text-emerald-300/90 font-mono pt-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate" title={latest.sha256}>
                      SHA-256 校验保护: {latest.sha256.slice(0, 20)}...
                    </span>
                  </div>
                )}
              </div>

              {!canSelfUpdate && cannotReason && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-[11px] text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{cannotReason}</span>
                </div>
              )}

              {progress && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-200 font-medium">{progress.message}</span>
                    <span className="font-mono text-indigo-300">{progress.percent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        progress.stage === 'error'
                          ? 'bg-rose-500'
                          : progress.stage === 'completed'
                            ? 'bg-emerald-500'
                            : 'bg-indigo-500'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
                    />
                  </div>
                </div>
              )}

              {installError && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {installError}
                </div>
              )}
            </>
          ) : (
            <div className="py-6 flex flex-col items-center justify-center text-center gap-2.5">
              <div className="w-11 h-11 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6 text-emerald-400" />
              </div>
              <div className="text-sm font-semibold text-zinc-100">
                当前已是最新版本 (v{currentVersion})
              </div>
              <div className="text-xs text-zinc-400">
                {checkResult?.checkedAt
                  ? `上次检查时间：${checkResult.checkedAt.slice(0, 19).replace('T', ' ')}`
                  : '您的声裁客户端已处于最新稳定状态'}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {!installing && !hasUpdate && (
              <button
                type="button"
                onClick={onRecheck}
                disabled={checking}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                <span>{checking ? '检查中...' : '重新检查'}</span>
              </button>
            )}
            {!installing && hasUpdate && !isMandatory && (
              <button
                type="button"
                onClick={handleSkipVersion}
                className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                跳过此版本
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {installing ? (
              <button
                type="button"
                onClick={() => void handleCancelDownload()}
                disabled={progress?.stage !== 'downloading'}
                className="px-3.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer disabled:opacity-40"
              >
                取消下载
              </button>
            ) : hasUpdate && latest ? (
              <>
                {!isMandatory && (
                  <button
                    type="button"
                    onClick={handleClose}
                    className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer"
                  >
                    稍后提醒
                  </button>
                )}
                {manualDownloadUrl && (
                  <button
                    type="button"
                    onClick={() => void openExternalDownloadUrl(manualDownloadUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>浏览器下载</span>
                  </button>
                )}
                {canSelfUpdate && (
                  <button
                    type="button"
                    onClick={() => void handleStartInstall()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>立即升级并重启</span>
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
              >
                关闭
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
