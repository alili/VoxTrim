import React, { useEffect, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  ClientAdminConfig,
  saveClientAdminConfig,
  setupClientAdminPasscode,
  verifyClientAdminPasscode,
} from '../engine/clientAdminAuth';

export interface ClientAdminAuthModalProps {
  open: boolean;
  mode: 'setup' | 'unlock' | 'manage';
  config: ClientAdminConfig;
  currentWechatOpenId?: string;
  currentWechatNickname?: string;
  onClose: () => void;
  onSetupSuccess: (nextConfig: ClientAdminConfig) => void;
  onUnlockSuccess: () => void;
  onUpdateConfig: (nextConfig: ClientAdminConfig) => void;
}

export const ClientAdminAuthModal: React.FC<ClientAdminAuthModalProps> = ({
  open,
  mode,
  config,
  currentWechatOpenId,
  currentWechatNickname,
  onClose,
  onSetupSuccess,
  onUnlockSuccess,
  onUpdateConfig,
}) => {
  const [adminName, setAdminName] = useState(config.adminName || '客户端管理员');
  const [oldPasscode, setOldPasscode] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [bindWechat, setBindWechat] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAdminName(config.adminName || '客户端管理员');
    setOldPasscode('');
    setPasscode('');
    setConfirmPasscode('');
    setBindWechat(Boolean(currentWechatOpenId));
    setErrorMsg('');
    setSubmitting(false);
  }, [open, mode, config.adminName, currentWechatOpenId]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      if (mode === 'setup') {
        if (passcode.trim().length < 6) {
          setErrorMsg('管理员口令至少需要 6 个字符');
          return;
        }
        if (passcode.trim() !== confirmPasscode.trim()) {
          setErrorMsg('两次输入的口令不一致');
          return;
        }
        const nextCfg = await setupClientAdminPasscode(config, passcode, {
          adminName,
          bindWechatOpenId: bindWechat ? currentWechatOpenId : undefined,
        });
        await saveClientAdminConfig(nextCfg);
        onSetupSuccess(nextCfg);
        return;
      }

      if (mode === 'unlock') {
        const ok = await verifyClientAdminPasscode(config, passcode);
        if (!ok) {
          setErrorMsg('管理员口令不正确');
          return;
        }
        onUnlockSuccess();
        return;
      }

      // manage mode
      const okOld = await verifyClientAdminPasscode(config, oldPasscode);
      if (!okOld) {
        setErrorMsg('原管理员口令不正确');
        return;
      }
      if (passcode.trim().length < 6) {
        setErrorMsg('新口令至少需要 6 个字符');
        return;
      }
      if (passcode.trim() !== confirmPasscode.trim()) {
        setErrorMsg('两次输入的新口令不一致');
        return;
      }
      const nextCfg = await setupClientAdminPasscode(config, passcode, {
        adminName,
      });
      await saveClientAdminConfig(nextCfg);
      onUpdateConfig(nextCfg);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBindCurrentWechat = async () => {
    if (!currentWechatOpenId) return;
    if (config.allowedWechatOpenIds.includes(currentWechatOpenId)) return;
    const nextCfg: ClientAdminConfig = {
      ...config,
      allowedWechatOpenIds: [...config.allowedWechatOpenIds, currentWechatOpenId],
      updatedAt: Date.now(),
    };
    await saveClientAdminConfig(nextCfg);
    onUpdateConfig(nextCfg);
  };

  const handleRemoveWechatOpenId = async (openId: string) => {
    const ok = await requestConfirm({
      title: '确认解绑微信 OpenID',
      message: `确定要从管理员白名单解绑「${openId}」吗？`,
    });
    if (!ok) return;
    const nextCfg: ClientAdminConfig = {
      ...config,
      allowedWechatOpenIds: config.allowedWechatOpenIds.filter((id) => id !== openId),
      updatedAt: Date.now(),
    };
    await saveClientAdminConfig(nextCfg);
    onUpdateConfig(nextCfg);
  };

  const titleText =
    mode === 'setup'
      ? '初始化客户端管理员'
      : mode === 'unlock'
        ? '客户端管理员身份验证'
        : '客户端管理员设置';

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-700/80 bg-zinc-900 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">{titleText}</h3>
              <p className="text-[11px] text-zinc-400">
                {mode === 'setup'
                  ? '首次使用请设置管理员口令，验证后可访问 AI 用量中心'
                  : mode === 'unlock'
                    ? 'AI 用量中心仅对客户端管理员开放'
                    : '修改管理员名称、口令与绑定微信账号'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {(mode === 'setup' || mode === 'manage') && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-300">管理员名称</label>
              <input
                type="text"
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
                placeholder="例如：客户端管理员"
                className="w-full px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}

          {mode === 'manage' && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-300">原管理员口令</label>
              <input
                type="password"
                value={oldPasscode}
                onChange={(e) => setOldPasscode(e.target.value)}
                placeholder="输入当前口令"
                autoFocus
                className="w-full px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-300">
              {mode === 'unlock' ? '管理员口令' : mode === 'manage' ? '新管理员口令' : '设置管理员口令'}
            </label>
            <div className="relative">
              <KeyRound className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={mode === 'unlock' ? '输入管理员口令' : '至少 6 位字符'}
                autoFocus={mode !== 'manage'}
                className="w-full pl-8 pr-3 py-2 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {(mode === 'setup' || mode === 'manage') && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-300">确认口令</label>
              <input
                type="password"
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="再次输入口令"
                className="w-full px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-950 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}

          {mode === 'setup' && currentWechatOpenId && (
            <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-950/70 border border-zinc-800 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={bindWechat}
                onChange={(e) => setBindWechat(e.target.checked)}
                className="rounded border-zinc-600"
              />
              <span>
                同时绑定当前微信账号（{currentWechatNickname || currentWechatOpenId.slice(0, 8)}）为管理员
              </span>
            </label>
          )}

          {mode === 'manage' && (
            <div className="space-y-2 pt-2 border-t border-zinc-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-300">已绑定管理员微信 OpenID</span>
                {currentWechatOpenId && !config.allowedWechatOpenIds.includes(currentWechatOpenId) && (
                  <button
                    type="button"
                    onClick={() => void handleBindCurrentWechat()}
                    className="text-[11px] text-amber-300 hover:text-amber-200 flex items-center gap-1 cursor-pointer"
                  >
                    <UserCheck className="w-3 h-3" />
                    绑定当前微信
                  </button>
                )}
              </div>
              {config.allowedWechatOpenIds.length === 0 ? (
                <div className="text-[11px] text-zinc-500">暂未绑定微信账号，仅通过管理员口令解锁</div>
              ) : (
                <div className="space-y-1">
                  {config.allowedWechatOpenIds.map((oid) => (
                    <div
                      key={oid}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-zinc-300"
                    >
                      <span className="truncate">{oid}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveWechatOpenId(oid)}
                        className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                        title="解绑"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {mode === 'unlock' ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span>{submitting ? '验证中...' : '解锁管理员模式'}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{submitting ? '保存中...' : mode === 'setup' ? '设置并进入' : '保存修改'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
