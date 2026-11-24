import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  LogOut,
  QrCode,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Smartphone,
  UserCheck,
  X,
} from 'lucide-react';
import {
  WechatAuthConfig,
  WechatAuthMode,
  WechatAuthSession,
  WechatLoginPollStatus,
  WechatQrSession,
  cancelWechatLoginSession,
  createDemoWechatSession,
  maskOpenId,
  openWechatExternalBrowser,
  pollWechatLoginStatus,
  startWechatLoginSession,
  validateWechatAuthConfig,
} from '../engine/wechatAuth';
import { getCloudBaseUrl } from '../engine/cloudSyncClient';

interface WechatLoginModalProps {
  open: boolean;
  config: WechatAuthConfig;
  session: WechatAuthSession | null;
  onClose: () => void;
  onSaveConfig: (nextConfig: WechatAuthConfig) => Promise<void>;
  onLoginSuccess: (nextSession: WechatAuthSession) => Promise<void>;
  onLogout: () => Promise<void>;
}

const MODE_LABELS: Record<WechatAuthMode, { title: string; badge: string; desc: string }> = {
  demo: {
    title: '本地演示模式',
    badge: '免配置体验',
    desc: '无需申请微信开放平台 AppID 或部署后端，可在本地直接体验完整扫码登录与账号态流转。',
  },
  backend: {
    title: '后端 OAuth 服务模式',
    badge: '推荐生产',
    desc: '由开发者服务端安全保管 AppSecret，客户端请求二维码并轮询登录结果，符合桌面端安全规范。',
  },
  direct_oauth: {
    title: '微信开放平台直连模式',
    badge: '桌面本地回调',
    desc: '通过系统浏览器打开微信扫码授权页，并由本地 127.0.0.1 临时端口接收授权 code 换取用户信息。',
  },
};

function formatLoginTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * 基于字符串生成确定性的二维码视觉矩阵（用于演示模式及无图片 URL 时的占位预览）
 */
function buildDeterministicQrMatrix(seedText: string, size = 21): boolean[][] {
  const matrix: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const drawFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        matrix[r0 + r][c0 + c] = isBorder || isInner;
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const inTopLeft = r < 8 && c < 8;
      const inTopRight = r < 8 && c >= size - 8;
      const inBottomLeft = r >= size - 8 && c < 8;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      if (r === 6 || c === 6) {
        matrix[r][c] = (r + c) % 2 === 0;
        continue;
      }
      hash ^= (r * 31 + c * 17) & 0xff;
      hash = Math.imul(hash, 16777619);
      matrix[r][c] = (hash >>> 31) === 1 || ((hash >>> 7) & 1) === 1;
    }
  }
  return matrix;
}

export const WechatLoginModal: React.FC<WechatLoginModalProps> = ({
  open,
  config,
  session,
  onClose,
  onSaveConfig,
  onLoginSuccess,
  onLogout,
}) => {
  const [draftConfig, setDraftConfig] = useState<WechatAuthConfig>(config);
  const [showSettings, setShowSettings] = useState(false);
  const [qrSession, setQrSession] = useState<WechatQrSession | null>(null);
  const [pollStatus, setPollStatus] = useState<WechatLoginPollStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [demoNickname, setDemoNickname] = useState('点波播客主理人');

  useEffect(() => {
    if (open) {
      setDraftConfig(config);
      setErrorMsg(null);
    } else {
      cancelWechatLoginSession(draftConfig.mode);
      setQrSession(null);
      setPollStatus('idle');
    }
  }, [open, config]);

  const initQrSession = useCallback(async (targetConfig: WechatAuthConfig) => {
    setErrorMsg(null);
    const validationErr = validateWechatAuthConfig(targetConfig);
    if (validationErr) {
      setQrSession(null);
      setPollStatus('error');
      setErrorMsg(validationErr);
      setShowSettings(true);
      return;
    }

    setLoadingQr(true);
    try {
      await cancelWechatLoginSession(targetConfig.mode);
      const nextQr = await startWechatLoginSession(targetConfig);
      setQrSession(nextQr);
      setPollStatus('pending');
      if (targetConfig.mode === 'direct_oauth') {
        await openWechatExternalBrowser(nextQr.qrUrl);
      }
    } catch (err) {
      setQrSession(null);
      setPollStatus('error');
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingQr(false);
    }
  }, []);

  useEffect(() => {
    if (!open || session) return;
    initQrSession(draftConfig);
    return () => {
      cancelWechatLoginSession(draftConfig.mode);
    };
  }, [open, session]);

  useEffect(() => {
    if (!open || session || !qrSession) return;
    if (pollStatus !== 'pending' && pollStatus !== 'scanned') return;
    if (qrSession.mode === 'demo') return;

    const timer = window.setInterval(async () => {
      try {
        const res = await pollWechatLoginStatus(draftConfig, qrSession);
        if (res.status === 'success' && res.session) {
          window.clearInterval(timer);
          setPollStatus('success');
          await onLoginSuccess(res.session);
        } else if (res.status === 'scanned') {
          setPollStatus('scanned');
        } else if (res.status === 'expired') {
          window.clearInterval(timer);
          setPollStatus('expired');
          setErrorMsg(res.error || '二维码已过期，请刷新重试');
        } else if (res.status === 'error') {
          window.clearInterval(timer);
          setPollStatus('error');
          setErrorMsg(res.error || '微信登录失败');
        }
      } catch (err) {
        window.clearInterval(timer);
        setPollStatus('error');
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [open, session, qrSession, pollStatus, draftConfig, onLoginSuccess]);

  const qrMatrix = useMemo(
    () => buildDeterministicQrMatrix(qrSession?.qrUrl || 'tapwave-wechat-login'),
    [qrSession?.qrUrl],
  );

  if (!open) return null;

  const handleSaveAndApplyConfig = async () => {
    const validationErr = validateWechatAuthConfig(draftConfig);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    await onSaveConfig(draftConfig);
    setShowSettings(false);
    if (!session) {
      await initQrSession(draftConfig);
    }
  };

  const handleDemoConfirm = async () => {
    const demoSession = createDemoWechatSession(demoNickname.trim() || '点波播客主理人');
    setPollStatus('success');
    await onLoginSuccess(demoSession);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-700/80 bg-zinc-900 shadow-2xl overflow-hidden text-zinc-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <QrCode className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                {session ? '微信账号信息' : '微信扫码登录'}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {session ? '已连接点波 TapWave 客户端' : MODE_LABELS[draftConfig.mode].title}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {!session && (
              <button
                type="button"
                onClick={() => setShowSettings((prev) => !prev)}
                title="登录模式与 OAuth 配置"
                className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                  showSettings
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-800/80 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Settings2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* 已登录视图 */}
          {session ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3.5 p-4 rounded-xl border border-zinc-800 bg-zinc-950/70">
                {session.user.avatarUrl ? (
                  <img
                    src={session.user.avatarUrl}
                    alt={session.user.nickname}
                    className="w-12 h-12 rounded-full object-cover border border-emerald-500/40"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-300 font-semibold text-base">
                    {session.user.nickname.slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100 truncate">
                      {session.user.nickname}
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                      <UserCheck className="w-3 h-3" />
                      已登录
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-zinc-400 mt-1">
                    OpenID: {maskOpenId(session.user.openId)}
                  </p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    {MODE_LABELS[session.mode].title} · 登录于 {formatLoginTime(session.loggedInAt)}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                >
                  返回工作台
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="py-2 px-3.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-xs font-medium text-red-300 flex items-center gap-1.5 transition cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 配置折叠区 */}
              {showSettings && (
                <div className="p-3.5 rounded-xl border border-zinc-700/80 bg-zinc-950/80 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-200">接入模式设置</span>
                    <span className="text-[10px] text-zinc-500">配置仅保存在本地</span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {(['demo', 'backend', 'direct_oauth'] as WechatAuthMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setDraftConfig((prev) => ({ ...prev, mode: m }))}
                        className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium transition cursor-pointer ${
                          draftConfig.mode === m
                            ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                            : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {m === 'demo' ? '演示模式' : m === 'backend' ? '后端 OAuth' : '开放平台直连'}
                      </button>
                    ))}
                  </div>

                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    {MODE_LABELS[draftConfig.mode].desc}
                  </p>

                  {draftConfig.mode === 'backend' && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="block text-[11px] text-zinc-300">后端 OAuth 服务地址</label>
                        {getCloudBaseUrl() && (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftConfig((prev) => ({
                                ...prev,
                                backendBaseUrl: getCloudBaseUrl(),
                              }))
                            }
                            className="text-[10px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                          >
                            填入已配置的 Cloudflare 地址
                          </button>
                        )}
                      </div>
                      <input
                        type="url"
                        value={draftConfig.backendBaseUrl}
                        onChange={(e) =>
                          setDraftConfig((prev) => ({ ...prev, backendBaseUrl: e.target.value }))
                        }
                        placeholder="https://tapwave-cloud.pages.dev"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                      />
                      <p className="text-[10px] text-zinc-500">
                        需提供 GET /auth/wechat/qrcode 与 GET /auth/wechat/status 接口（Cloudflare 端已内置）
                      </p>
                    </div>
                  )}

                  {draftConfig.mode === 'direct_oauth' && (
                    <div className="space-y-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-300">微信开放平台 AppID</label>
                        <input
                          type="text"
                          value={draftConfig.appId}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, appId: e.target.value }))
                          }
                          placeholder="wx..."
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-300">AppSecret</label>
                        <input
                          type="password"
                          value={draftConfig.appSecret}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, appSecret: e.target.value }))
                          }
                          placeholder="输入网站应用 AppSecret"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowSettings(false)}
                      className="px-2.5 py-1 rounded-md text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      收起
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveAndApplyConfig}
                      className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
                    >
                      保存并应用
                    </button>
                  </div>
                </div>
              )}

              {/* 扫码主区域 */}
              <div className="flex flex-col items-center text-center space-y-3 py-2">
                {draftConfig.mode === 'direct_oauth' ? (
                  <div className="w-full p-5 rounded-xl border border-zinc-800 bg-zinc-950/80 space-y-3">
                    <div className="w-12 h-12 mx-auto rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                      <ExternalLink className="w-5 h-5 text-emerald-400" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-200">
                        {loadingQr
                          ? '正在启动本地回调服务...'
                          : pollStatus === 'pending'
                            ? '请在打开的浏览器窗口中使用微信扫码授权'
                            : '等待发起微信开放平台扫码授权'}
                      </p>
                      {qrSession?.listenerPort && (
                        <p className="text-[11px] font-mono text-zinc-500">
                          本地回调监听: 127.0.0.1:{qrSession.listenerPort}
                        </p>
                      )}
                    </div>
                    {qrSession?.qrUrl && (
                      <button
                        type="button"
                        onClick={() => openWechatExternalBrowser(qrSession.qrUrl)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white transition cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>重新打开微信扫码页</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="relative p-3 rounded-2xl bg-white shadow-inner">
                    <svg
                      width="176"
                      height="176"
                      viewBox={`0 0 ${qrMatrix.length} ${qrMatrix.length}`}
                      className={pollStatus === 'expired' || pollStatus === 'error' ? 'opacity-20' : ''}
                    >
                      <rect width={qrMatrix.length} height={qrMatrix.length} fill="#ffffff" />
                      {qrMatrix.map((row, r) =>
                        row.map((cell, c) =>
                          cell ? (
                            <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#111827" />
                          ) : null,
                        ),
                      )}
                    </svg>
                    {(pollStatus === 'expired' || pollStatus === 'error') && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/75 rounded-2xl p-3">
                        <span className="text-xs text-zinc-200 font-medium">
                          {pollStatus === 'expired' ? '二维码已过期' : '加载失败'}
                        </span>
                        <button
                          type="button"
                          onClick={() => initQrSession(draftConfig)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>刷新二维码</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {errorMsg && (
                  <div className="w-full px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-300 text-left">
                    {errorMsg}
                  </div>
                )}

                {pollStatus === 'scanned' && (
                  <div className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>已扫码，请在微信手机端点击确认登录</span>
                  </div>
                )}

                {draftConfig.mode === 'demo' && (
                  <div className="w-full pt-2 border-t border-zinc-800/80 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={demoNickname}
                        onChange={(e) => setDemoNickname(e.target.value)}
                        placeholder="输入演示微信昵称"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={handleDemoConfirm}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5 transition cursor-pointer shrink-0"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>模拟扫码确认</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-zinc-500">
                      当前处于本地演示模式，可点击右上角齿轮切换为后端 OAuth 或微信开放平台直连模式。
                    </p>
                  </div>
                )}

                {draftConfig.mode === 'backend' && !errorMsg && (
                  <p className="text-xs text-zinc-400">
                    请使用手机微信「扫一扫」完成安全登录
                  </p>
                )}
              </div>

              <div className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-500 pt-1 border-t border-zinc-800/70">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500/80" />
                <span>微信登录为可选项，不影响本地音频剪辑与 AI 转写功能</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
