import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Coins,
  ExternalLink,
  Github,
  Loader2,
  LogOut,
  Mail,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserCheck,
  X,
} from 'lucide-react';
import {
  AccountAuthSession,
  PointTransaction,
  RechargePackage,
  SubscriptionPlanInfo,
  UserSubscriptionInfo,
  UserWallet,
  WechatRechargeOrder,
  confirmSandboxWechatOrder,
  createWechatRechargeOrder,
  fetchUserWallet,
  loginWithEmail,
  openExternalAuthUrl,
  queryWechatRechargeOrder,
  registerWithEmail,
  sendEmailVerificationCode,
  startGithubOAuthLogin,
} from '../engine/accountAuth';
import { getCloudBaseUrl } from '../engine/cloudSyncClient';
import { UserEntitlements, fetchUserEntitlements } from '../engine/billingClient';

interface AccountLoginModalProps {
  open: boolean;
  session: AccountAuthSession | null;
  entitlements?: UserEntitlements;
  initialTab?: 'wallet' | 'plans';
  bannerMessage?: string | null;
  onClose: () => void;
  onLoginSuccess: (nextSession: AccountAuthSession) => void | Promise<void>;
  onLogout: () => void | Promise<void>;
  onWalletUpdated?: (wallet: UserWallet) => void;
  onEntitlementsUpdated?: (entitlements: UserEntitlements, subscription?: UserSubscriptionInfo) => void;
}

type LoginTab = 'email' | 'github';
type EmailMode = 'login' | 'register';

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

function formatIsoShort(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function getProviderLabel(provider: AccountAuthSession['provider']): string {
  if (provider === 'github') return 'GitHub 快捷登录';
  if (provider === 'demo') return '本地演示账号';
  return '邮箱账号';
}

export const AccountLoginModal: React.FC<AccountLoginModalProps> = ({
  open,
  session,
  entitlements,
  initialTab = 'plans',
  bannerMessage,
  onClose,
  onLoginSuccess,
  onLogout,
  onWalletUpdated,
  onEntitlementsUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<LoginTab>('email');
  const [emailMode, setEmailMode] = useState<EmailMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [codeCooldownSec, setCodeCooldownSec] = useState(0);
  const [codeHint, setCodeHint] = useState<string | null>(null);
  const [submittingEmail, setSubmittingEmail] = useState(false);

  const [githubPolling, setGithubPolling] = useState(false);
  const [githubAuthUrl, setGithubAuthUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 积分钱包与微信扫码充值状态
  const [wallet, setWallet] = useState<UserWallet | null>(null);
  const [packages, setPackages] = useState<RechargePackage[]>([]);
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlanInfo[]>([]);
  const [subscription, setSubscription] = useState<UserSubscriptionInfo | null>(null);
  const [signedInTab, setSignedInTab] = useState<'wallet' | 'plans'>(initialTab);
  const [billingCycle, setBillingCycle] = useState<'month' | 'year'>('year');
  const [transactions, setTransactions] = useState<PointTransaction[]>([]);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [creatingOrderPkgId, setCreatingOrderPkgId] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<WechatRechargeOrder | null>(null);
  const [nativeQrDataUrl, setNativeQrDataUrl] = useState<string | null>(null);
  const [nativeQrError, setNativeQrError] = useState<string | null>(null);
  const [checkingOrderNow, setCheckingOrderNow] = useState(false);
  const [confirmingSandbox, setConfirmingSandbox] = useState(false);
  const [rechargeSuccessMsg, setRechargeSuccessMsg] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const onWalletUpdatedRef = useRef(onWalletUpdated);
  onWalletUpdatedRef.current = onWalletUpdated;
  const onEntitlementsUpdatedRef = useRef(onEntitlementsUpdated);
  onEntitlementsUpdatedRef.current = onEntitlementsUpdated;

  const cancelGithubPolling = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setGithubPolling(false);
    setGithubAuthUrl(null);
  };

  const baseUrl = getCloudBaseUrl();

  const loadWalletOverview = useCallback(async () => {
    if (!session || session.provider === 'demo' || !session.token) return;
    setLoadingWallet(true);
    setErrorMsg(null);
    try {
      const overview = await fetchUserWallet(baseUrl, session.token);
      setWallet(overview.wallet);
      setPackages(overview.packages);
      if (overview.subscriptionPlans) {
        setSubscriptionPlans(overview.subscriptionPlans);
      }
      if (overview.subscription) {
        setSubscription(overview.subscription);
      }
      setTransactions(overview.transactions);
      onWalletUpdatedRef.current?.(overview.wallet);
      try {
        const entRes = await fetchUserEntitlements(baseUrl, session.token);
        setSubscription(entRes.subscription);
        onEntitlementsUpdatedRef.current?.(entRes.entitlements, entRes.subscription);
      } catch {
        // ignore secondary entitlements fetch failure
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingWallet(false);
    }
  }, [baseUrl, session]);

  useEffect(() => {
    if (open) {
      setSignedInTab(initialTab);
    }
    if (!open) {
      cancelGithubPolling();
      setErrorMsg(null);
      setSubmittingEmail(false);
      setActiveOrder(null);
      setRechargeSuccessMsg(null);
      return;
    }
    if (session && session.provider !== 'demo') {
      void loadWalletOverview();
    }
    return () => {
      cancelGithubPolling();
    };
  }, [open, session, loadWalletOverview]);

  const handleOrderPaidSuccess = useCallback(
    (
      paidOrder: WechatRechargeOrder,
      nextWallet: UserWallet,
      nextSubscription?: UserSubscriptionInfo,
      nextEntitlements?: unknown,
    ) => {
      setActiveOrder(null);
      setWallet(nextWallet);
      onWalletUpdatedRef.current?.(nextWallet);
      if (nextSubscription) {
        setSubscription(nextSubscription);
      }
      if (nextEntitlements) {
        onEntitlementsUpdatedRef.current?.(
          nextEntitlements as UserEntitlements,
          nextSubscription,
        );
      }
      const isSub = paidOrder.orderType === 'subscription';
      setRechargeSuccessMsg(
        isSub
          ? `会员计划已升级并生效！（${paidOrder.packageName || '已开通'}）`
          : `充值成功！已到账 ${Number(paidOrder.points || 0).toLocaleString()} 声点`,
      );
      void loadWalletOverview();
    },
    [loadWalletOverview],
  );

  // 轮询微信支付订单状态（每 2 秒）
  useEffect(() => {
    if (!open || !session || !activeOrder || activeOrder.status !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await queryWechatRechargeOrder(baseUrl, session.token, activeOrder.outTradeNo);
        if (res.order.status === 'paid') {
          window.clearInterval(timer);
          handleOrderPaidSuccess(
            { ...activeOrder, ...res.order },
            res.wallet,
            res.subscription,
            res.entitlements,
          );
        } else if (res.order.status === 'failed' || res.order.status === 'expired') {
          window.clearInterval(timer);
          setActiveOrder(null);
          setErrorMsg('充值订单已过期或未完成支付，请重新发起');
        }
      } catch {
        // 忽略轮询期间偶发网络错误
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [open, session, activeOrder, baseUrl, handleOrderPaidSuccess]);

  const isNativePayOrder = Boolean(
    activeOrder &&
      (activeOrder.payChannel === 'wechat_native' || activeOrder.mode === 'wechat_v3'),
  );

  useEffect(() => {
    let cancelled = false;
    if (!activeOrder || !isNativePayOrder || !activeOrder.codeUrl) {
      setNativeQrDataUrl(null);
      setNativeQrError(null);
      return;
    }
    setNativeQrError(null);
    QRCode.toDataURL(activeOrder.codeUrl, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) {
          setNativeQrDataUrl(url);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setNativeQrDataUrl(null);
          setNativeQrError(err instanceof Error ? err.message : '生成微信支付二维码失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrder, isNativePayOrder]);

  useEffect(() => {
    if (codeCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCodeCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [codeCooldownSec]);

  if (!open) return null;

  const handleSendVerifyCode = async () => {
    setErrorMsg(null);
    setCodeHint(null);
    setSendingCode(true);
    try {
      const res = await sendEmailVerificationCode(baseUrl, email, 'register');
      setCodeCooldownSec(res.cooldownSec || 60);
      if (res.devCode) {
        setVerifyCode(res.devCode);
        setCodeHint(`开发环境验证码：${res.devCode}`);
      } else {
        setCodeHint('验证码已发送至您的邮箱，10 分钟内有效');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingCode(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmittingEmail(true);
    try {
      const nextSession =
        emailMode === 'login'
          ? await loginWithEmail(baseUrl, email, password)
          : await registerWithEmail(baseUrl, email, password, nickname, verifyCode);
      await onLoginSuccess(nextSession);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingEmail(false);
    }
  };

  const handleStartGithubLogin = async () => {
    cancelGithubPolling();
    setErrorMsg(null);
    setGithubPolling(true);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const nextSession = await startGithubOAuthLogin(baseUrl, {
        signal: controller.signal,
        onStateCreated: (_state, authUrl) => {
          setGithubAuthUrl(authUrl);
        },
      });
      await onLoginSuccess(nextSession);
      onClose();
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setGithubPolling(false);
    }
  };

  const handleSelectPackage = async (pkgId: string) => {
    if (!session) return;
    setErrorMsg(null);
    setRechargeSuccessMsg(null);
    setCreatingOrderPkgId(pkgId);
    try {
      const order = await createWechatRechargeOrder(baseUrl, session.token, pkgId);
      setActiveOrder(order);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingOrderPkgId(null);
    }
  };

  const handleCheckOrderNow = async () => {
    if (!session || !activeOrder) return;
    setErrorMsg(null);
    setCheckingOrderNow(true);
    try {
      const res = await queryWechatRechargeOrder(baseUrl, session.token, activeOrder.outTradeNo);
      if (res.order.status === 'paid') {
        handleOrderPaidSuccess(
          { ...activeOrder, ...res.order },
          res.wallet,
          res.subscription,
          res.entitlements,
        );
      } else {
        setErrorMsg('暂未检测到支付完成，请在微信中完成支付后稍等片刻');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingOrderNow(false);
    }
  };

  const handleSandboxConfirm = async () => {
    if (!session || !activeOrder) return;
    setErrorMsg(null);
    setConfirmingSandbox(true);
    try {
      const res = await confirmSandboxWechatOrder(baseUrl, session.token, activeOrder.outTradeNo);
      handleOrderPaidSuccess({ ...activeOrder, ...res.order }, res.wallet);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirmingSandbox(false);
    }
  };

  const activeTier = (subscription?.tier || entitlements?.tier || 'free') as 'free' | 'pro' | 'studio';
  const activeTierLabel =
    activeTier === 'studio' ? 'Studio 工作室版' : activeTier === 'pro' ? 'Pro 创作版' : 'Free 免费版';

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        className={`w-full ${
          session ? 'max-w-3xl' : 'max-w-md'
        } rounded-2xl border border-zinc-700/80 bg-zinc-900 shadow-2xl overflow-hidden text-zinc-100`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
              {session ? (
                <UserCheck className="w-4 h-4 text-emerald-400" />
              ) : activeTab === 'github' ? (
                <Github className="w-4 h-4 text-indigo-400" />
              ) : (
                <Mail className="w-4 h-4 text-indigo-400" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                {session ? '声裁账号与积分钱包' : '账号登录'}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {session ? '已连接声裁云端服务' : `连接服务：${baseUrl}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {bannerMessage && (
            <div className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-200 leading-relaxed">
              {bannerMessage}
            </div>
          )}
          {session ? (
            <div className="space-y-4">
              {/* 账号信息卡 */}
              <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/70">
                {session.user.avatarUrl ? (
                  <img
                    src={session.user.avatarUrl}
                    alt={session.user.nickname}
                    className="w-11 h-11 rounded-full object-cover border border-emerald-500/40"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-300 font-semibold text-base">
                    {session.user.nickname.slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100 truncate">
                      {session.user.nickname}
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                      <UserCheck className="w-3 h-3" />
                      已登录
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border ${
                        activeTier === 'studio'
                          ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                          : activeTier === 'pro'
                            ? 'bg-purple-500/20 border-purple-400/50 text-purple-200'
                            : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                      }`}
                    >
                      当前计划：{activeTierLabel}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 mt-0.5 truncate">
                    {session.user.email && <span>{session.user.email}</span>}
                    {session.user.githubLogin && (
                      <span className="font-mono">@{session.user.githubLogin}</span>
                    )}
                    <span className="text-zinc-500">
                      · {getProviderLabel(session.provider)} · {formatLoginTime(session.loggedInAt)}
                    </span>
                    {activeTier !== 'free' && subscription?.currentPeriodEnd && (
                      <span className={activeTier === 'studio' ? 'text-amber-300/90' : 'text-purple-300/90'}>
                        · 有效期至 {subscription.currentPeriodEnd.slice(0, 10)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* 我的声点钱包与会员套餐中心 */}
              {session.provider !== 'demo' && (
                <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs">
                      <button
                        type="button"
                        onClick={() => setSignedInTab('plans')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer ${
                          signedInTab === 'plans'
                            ? activeTier === 'studio'
                              ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                              : activeTier === 'pro'
                                ? 'bg-purple-500/20 text-purple-200 border border-purple-500/40'
                                : 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        会员套餐与权益 ({activeTier.toUpperCase()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSignedInTab('wallet')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer ${
                          signedInTab === 'wallet'
                            ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        声点充值与明细
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      {wallet && (
                        <button
                          type="button"
                          onClick={() => setSignedInTab('wallet')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[11px] text-amber-200 cursor-pointer transition"
                          title="点击进入声点充值与明细"
                        >
                          <Coins className="w-3 h-3 text-amber-400" />
                          <span>可用 {Number(wallet.balancePoints || 0).toLocaleString()} 声点</span>
                          <span className="text-amber-400 font-semibold">充值 →</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadWalletOverview()}
                        disabled={loadingWallet}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-300 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingWallet ? 'animate-spin' : ''}`} />
                        <span>刷新</span>
                      </button>
                    </div>
                  </div>

                  {rechargeSuccessMsg && (
                    <div className="px-3 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-[11px] text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{rechargeSuccessMsg}</span>
                    </div>
                  )}

                  {errorMsg && (
                    <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-300">
                      {errorMsg}
                    </div>
                  )}

                  {/* 微信扫码支付视图（Native v3 / 小程序太阳码） OR 套餐选择 */}
                  {activeOrder ? (
                    <div className="p-4 rounded-xl border border-emerald-500/35 bg-zinc-900/90 space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300 flex-wrap">
                          <QrCode className="w-4 h-4 shrink-0" />
                          <span>
                            {isNativePayOrder ? '微信扫码支付' : '微信小程序扫码支付'}（¥
                            {(Number(activeOrder.amountFen || 0) / 100).toFixed(2)}）
                          </span>
                          {isNativePayOrder && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] text-emerald-200">
                              微信官方收款
                            </span>
                          )}
                          {activeOrder.packageName && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-200">
                              {activeOrder.packageName}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveOrder(null)}
                          className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer shrink-0"
                        >
                          取消订单
                        </button>
                      </div>

                      <div className="flex flex-col sm:flex-row items-center gap-4 py-1">
                        {/* 二维码 / 太阳码显示区 */}
                        <div className="shrink-0 flex flex-col items-center">
                          {isNativePayOrder ? (
                            nativeQrDataUrl ? (
                              <div className="p-2.5 rounded-xl bg-white shadow-lg border-2 border-emerald-400/50">
                                <img
                                  src={nativeQrDataUrl}
                                  alt="微信支付二维码"
                                  className="w-40 h-40 rounded-lg object-contain"
                                />
                              </div>
                            ) : nativeQrError ? (
                              <div className="w-44 h-44 rounded-2xl border border-red-500/40 bg-zinc-950/80 p-3 flex flex-col items-center justify-center text-center gap-2">
                                <QrCode className="w-7 h-7 text-red-400" />
                                <div className="text-[11px] text-red-200 font-medium">
                                  二维码生成失败
                                </div>
                                <div className="text-[10px] text-zinc-400 leading-relaxed line-clamp-3">
                                  {nativeQrError}
                                </div>
                                <button
                                  type="button"
                                  disabled={creatingOrderPkgId === activeOrder.packageId}
                                  onClick={() => void handleSelectPackage(activeOrder.packageId)}
                                  className="px-2.5 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[10px] text-emerald-200 cursor-pointer"
                                >
                                  重新下单
                                </button>
                              </div>
                            ) : (
                              <div className="w-44 h-44 rounded-2xl border border-emerald-500/30 bg-zinc-950/80 flex flex-col items-center justify-center gap-2 text-[11px] text-zinc-400">
                                <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                                <span>正在生成微信支付码...</span>
                              </div>
                            )
                          ) : activeOrder.sunCodeDataUrl ? (
                            <div className="p-2.5 rounded-full bg-white shadow-lg border-2 border-emerald-400/50">
                              <img
                                src={activeOrder.sunCodeDataUrl}
                                alt="声裁微信小程序太阳码"
                                className="w-40 h-40 rounded-full object-contain"
                              />
                            </div>
                          ) : (
                            <div className="w-44 h-44 rounded-2xl border border-amber-500/40 bg-zinc-950/80 p-3 flex flex-col items-center justify-center text-center gap-2">
                              <QrCode className="w-7 h-7 text-amber-400" />
                              <div className="text-[11px] text-amber-200 font-medium">
                                支付码暂未生成
                              </div>
                              <div className="text-[10px] text-zinc-400 leading-relaxed line-clamp-3">
                                {activeOrder.nativePayError ||
                                  activeOrder.sunCodeError ||
                                  '请检查网络连接或服务端支付配置'}
                              </div>
                              <button
                                type="button"
                                disabled={creatingOrderPkgId === activeOrder.packageId}
                                onClick={() => void handleSelectPackage(activeOrder.packageId)}
                                className="px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] text-amber-200 cursor-pointer"
                              >
                                重新生成支付码
                              </button>
                            </div>
                          )}
                        </div>

                        {/* 客户身份关联确认与操作栏 */}
                        <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
                          <div className="text-xs text-zinc-100 font-medium leading-relaxed">
                            {isNativePayOrder
                              ? '请使用微信「扫一扫」下方二维码，在财付通收银台确认并完成支付'
                              : '请使用微信「扫一扫」小程序太阳码，进入声裁专属商品页并完成支付'}
                            {activeOrder.points > 0
                              ? `（${activeOrder.orderType === 'subscription' ? '含月度赠点 ' : '到账 +'}${Number(activeOrder.points).toLocaleString()} 声点）`
                              : ''}
                          </div>

                          <div className="p-2.5 rounded-lg bg-zinc-950/80 border border-zinc-800 space-y-1 text-[11px]">
                            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5">
                              <span className="text-zinc-400">绑定充值客户：</span>
                              <span className="text-emerald-300 font-semibold">
                                {activeOrder.voxtrimUser?.nickname || session.user.nickname}
                              </span>
                              {(activeOrder.voxtrimUser?.email || session.user.email) && (
                                <span className="text-zinc-400">
                                  ({activeOrder.voxtrimUser?.email || session.user.email})
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">
                              客户标识：{activeOrder.voxtrimUser?.id || session.user.id}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500 truncate">
                              订单号：{activeOrder.outTradeNo}（每 2 秒自动同步状态）
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-0.5">
                            <button
                              type="button"
                              disabled={checkingOrderNow}
                              onClick={() => void handleCheckOrderNow()}
                              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 transition cursor-pointer"
                            >
                              <RefreshCw className={`w-3 h-3 ${checkingOrderNow ? 'animate-spin' : ''}`} />
                              <span>我已完成支付 · 立即刷新</span>
                            </button>

                            {activeOrder.mode === 'sandbox' && (
                              <button
                                type="button"
                                disabled={confirmingSandbox}
                                onClick={() => void handleSandboxConfirm()}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] font-medium text-white inline-flex items-center gap-1.5 transition cursor-pointer"
                              >
                                {confirmingSandbox ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Smartphone className="w-3.5 h-3.5" />
                                )}
                                <span>模拟支付完成</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : signedInTab === 'plans' ? (
                    <div className="space-y-3.5">
                      {/* 月付 / 年付切换 */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11px] text-zinc-400">
                          当前生效：<span className="text-zinc-100 font-semibold">{activeTierLabel}</span>
                          {activeTier !== 'free' && subscription?.currentPeriodEnd
                            ? `（到期 ${subscription.currentPeriodEnd.slice(0, 10)}）`
                            : '（可随时按月或按年升级）'}
                        </div>
                        <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setBillingCycle('month')}
                            className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                              billingCycle === 'month'
                                ? 'bg-zinc-700 text-white'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            按月付费
                          </button>
                          <button
                            type="button"
                            onClick={() => setBillingCycle('year')}
                            className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer flex items-center gap-1 ${
                              billingCycle === 'year'
                                ? 'bg-indigo-600 text-white'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            <span>按年付费</span>
                            <span className="px-1 py-0.2 rounded bg-amber-400 text-[9px] font-bold text-zinc-950">
                              省30%
                            </span>
                          </button>
                        </div>
                      </div>

                      {/* 三列计划卡片：Free / Pro / Studio */}
                      {(() => {
                        const effectivePlans =
                          subscriptionPlans.length > 0
                            ? subscriptionPlans
                            : [
                                {
                                  id: 'sub_pro_month',
                                  tier: 'pro' as const,
                                  billingCycle: 'month' as const,
                                  name: 'Pro 创作版（月付）',
                                  amountFen: 3900,
                                  monthlyGrantPoints: 30000,
                                },
                                {
                                  id: 'sub_pro_year',
                                  tier: 'pro' as const,
                                  billingCycle: 'year' as const,
                                  name: 'Pro 创作版（年付）',
                                  amountFen: 32800,
                                  monthlyGrantPoints: 30000,
                                  badge: '立省 30%',
                                },
                                {
                                  id: 'sub_studio_month',
                                  tier: 'studio' as const,
                                  billingCycle: 'month' as const,
                                  name: 'Studio 工作室版（月付）',
                                  amountFen: 9900,
                                  monthlyGrantPoints: 100000,
                                  badge: '开放 BYOK + 9 折',
                                },
                                {
                                  id: 'sub_studio_year',
                                  tier: 'studio' as const,
                                  billingCycle: 'year' as const,
                                  name: 'Studio 工作室版（年付）',
                                  amountFen: 88800,
                                  monthlyGrantPoints: 100000,
                                  badge: '开放 BYOK + 9 折',
                                },
                              ];
                        const proPlan =
                          effectivePlans.find(
                            (p) => p.tier === 'pro' && p.billingCycle === billingCycle
                          ) || effectivePlans[0];
                        const studioPlan =
                          effectivePlans.find(
                            (p) => p.tier === 'studio' && p.billingCycle === billingCycle
                          ) || effectivePlans[2];

                        return (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            {/* Free */}
                            <div
                              className={`p-3 rounded-xl border flex flex-col justify-between gap-2.5 ${
                                activeTier === 'free'
                                  ? 'border-emerald-400 bg-emerald-950/30'
                                  : 'border-emerald-500/40 bg-emerald-950/15'
                              }`}
                            >
                              <div>
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-xs font-bold text-emerald-300">Free 免费版</span>
                                  {activeTier === 'free' && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-semibold">
                                      当前计划
                                    </span>
                                  )}
                                </div>
                                <div className="text-lg font-bold text-emerald-200 mt-1">
                                  ¥0<span className="text-[10px] font-normal text-zinc-400 ml-1">/ 永久</span>
                                </div>
                                <p className="text-[10px] text-zinc-400 mt-1">
                                  本地 SenseVoice 永久 0 声点 · 1 档节目 / 2 轨 · 单次录制 30 分钟
                                </p>
                              </div>
                              <div className="text-[10px] text-emerald-300/90 pt-1 border-t border-emerald-500/20">
                                注册即赠 3,000 声点
                              </div>
                            </div>

                            {/* Pro */}
                            <div
                              className={`p-3 rounded-xl border flex flex-col justify-between gap-2.5 relative ${
                                activeTier === 'pro'
                                  ? 'border-purple-400 bg-purple-950/30'
                                  : 'border-purple-500/45 bg-purple-950/15'
                              }`}
                            >
                              <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-purple-500 text-[9px] font-bold text-white">
                                {activeTier === 'pro' ? '当前计划' : billingCycle === 'year' ? '立省 30%' : '主力推荐'}
                              </span>
                              <div>
                                <div className="text-xs font-bold text-purple-200">Pro 创作版</div>
                                <div className="text-lg font-bold text-purple-200 mt-1">
                                  ¥{(Number(proPlan.amountFen || 0) / 100).toFixed(0)}
                                  <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                    / {billingCycle === 'year' ? '年' : '月'}
                                  </span>
                                </div>
                                {billingCycle === 'year' && (
                                  <div className="text-[10px] text-purple-300">折合 ¥27.3 / 月</div>
                                )}
                                <p className="text-[10px] text-zinc-300 mt-1">
                                  限 1 档节目 · 不限轨数与时长 · 全场景录制 · -16 LUFS 母带 · Reaper .rpp · 旗舰模型
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={creatingOrderPkgId === proPlan.id}
                                onClick={() => void handleSelectPackage(proPlan.id)}
                                className="w-full py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer transition"
                              >
                                {creatingOrderPkgId === proPlan.id
                                  ? '下单中...'
                                  : activeTier === 'pro'
                                    ? `续期 Pro（${billingCycle === 'year' ? '年付' : '月付'}）`
                                    : `开通 Pro（¥${(Number(proPlan.amountFen || 0) / 100).toFixed(0)}）`}
                              </button>
                            </div>

                            {/* Studio */}
                            <div
                              className={`p-3 rounded-xl border flex flex-col justify-between gap-2.5 relative ${
                                activeTier === 'studio'
                                  ? 'border-amber-400 bg-amber-950/30'
                                  : 'border-amber-500/45 bg-amber-950/15'
                              }`}
                            >
                              <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-amber-400 text-[9px] font-bold text-zinc-950">
                                {activeTier === 'studio' ? '当前计划' : '开放 BYOK + 9 折'}
                              </span>
                              <div>
                                <div className="text-xs font-bold text-amber-200">Studio 工作室版</div>
                                <div className="text-lg font-bold text-amber-300 mt-1">
                                  ¥{(Number(studioPlan.amountFen || 0) / 100).toFixed(0)}
                                  <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                    / {billingCycle === 'year' ? '年' : '月'}
                                  </span>
                                </div>
                                {billingCycle === 'year' && (
                                  <div className="text-[10px] text-amber-300">折合 ¥74.0 / 月（省 25%）</div>
                                )}
                                <p className="text-[10px] text-zinc-300 mt-1">
                                  无限节目 · 不限轨数 · 含 Pro 全部权益 · 自带 API Key (BYOK) 免扣声点 · 云端声点 9 折
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={creatingOrderPkgId === studioPlan.id}
                                onClick={() => void handleSelectPackage(studioPlan.id)}
                                className="w-full py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[11px] font-bold text-zinc-950 cursor-pointer transition"
                              >
                                {creatingOrderPkgId === studioPlan.id
                                  ? '下单中...'
                                  : activeTier === 'studio'
                                    ? `续期 Studio（${billingCycle === 'year' ? '年付' : '月付'}）`
                                    : `升级 Studio（¥${(Number(studioPlan.amountFen || 0) / 100).toFixed(0)}）`}
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      {/* 权益与责任对比表 */}
                      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 overflow-hidden">
                        <div className="px-3 py-2 bg-zinc-900 border-b border-zinc-800 text-[11px] font-semibold text-zinc-200">
                          计划权益与能力对比
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-[11px]">
                            <thead>
                              <tr className="bg-zinc-950/60 text-zinc-400 border-b border-zinc-800">
                                <th className="py-1.5 px-2.5 font-medium">能力 / 模块</th>
                                <th className="py-1.5 px-2.5 font-medium text-emerald-300">Free</th>
                                <th className="py-1.5 px-2.5 font-medium text-purple-300">Pro</th>
                                <th className="py-1.5 px-2.5 font-medium text-amber-300">Studio</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-800/80 text-zinc-300">
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">本地 SenseVoice 离线识别</td>
                                <td className="py-1.5 px-2.5 text-emerald-400">永久 0 声点</td>
                                <td className="py-1.5 px-2.5 text-emerald-400">永久 0 声点</td>
                                <td className="py-1.5 px-2.5 text-emerald-400">永久 0 声点</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">赠送云端声点</td>
                                <td className="py-1.5 px-2.5">注册送 3,000</td>
                                <td className="py-1.5 px-2.5 text-purple-200">30,000 / 月</td>
                                <td className="py-1.5 px-2.5 text-amber-200">100,000 / 月</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">自带 API Key (BYOK) & 折扣</td>
                                <td className="py-1.5 px-2.5 text-zinc-500">不支持</td>
                                <td className="py-1.5 px-2.5 text-zinc-500">不支持</td>
                                <td className="py-1.5 px-2.5 text-amber-300 font-semibold">开放 BYOK · 9 折</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">做计划 & 云端嘉宾大纲</td>
                                <td className="py-1.5 px-2.5">1 档节目 / 本地导出</td>
                                <td className="py-1.5 px-2.5">1 档节目 / 无限嘉宾 · 云分享</td>
                                <td className="py-1.5 px-2.5">无限节目 / 长期有效</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">多轨录制 & 聊天/演讲副驾</td>
                                <td className="py-1.5 px-2.5">≤2 轨 · ≤30 分</td>
                                <td className="py-1.5 px-2.5">不限轨数 · 全场景无限时</td>
                                <td className="py-1.5 px-2.5">不限轨数 · 全场景无限时</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">母带 / Reaper .rpp / wav.pub</td>
                                <td className="py-1.5 px-2.5">仅标准 MP3</td>
                                <td className="py-1.5 px-2.5">-16 LUFS + .rpp + 发布</td>
                                <td className="py-1.5 px-2.5">全部解锁</td>
                              </tr>
                              <tr>
                                <td className="py-1.5 px-2.5 text-zinc-400">旗舰模型 & 火山豆包分轨</td>
                                <td className="py-1.5 px-2.5">仅经济档模型</td>
                                <td className="py-1.5 px-2.5">全模型 + 火山分轨</td>
                                <td className="py-1.5 px-2.5">全模型 + 高并发</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {/* 余额概览（1000 声点 = ¥1.00） */}
                      <div className="grid grid-cols-3 gap-2">
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                          <div className="text-[10px] text-zinc-400">可用声点 (1000点=¥1)</div>
                          <div className="text-base font-bold text-amber-300 mt-0.5">
                            {wallet ? Number(wallet.balancePoints || 0).toLocaleString() : '--'}
                          </div>
                          {wallet && Number(wallet.monthlyGrantPoints || 0) > 0 && (
                            <div className="text-[10px] text-indigo-300 mt-0.5">
                              含月度赠点 {Number(wallet.monthlyGrantPoints || 0).toLocaleString()}
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                          <div className="text-[10px] text-zinc-400">永久充值 / 累计充值</div>
                          <div className="text-sm font-semibold text-emerald-300 mt-0.5">
                            {wallet
                              ? Number(wallet.rechargedPoints ?? wallet.totalRechargedPoints ?? 0).toLocaleString()
                              : '--'}
                          </div>
                          {Number(wallet?.frozenPoints || 0) > 0 && (
                            <div className="text-[10px] text-amber-400 mt-0.5">
                              冻结中 {Number(wallet?.frozenPoints || 0)}
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                          <div className="text-[10px] text-zinc-400">累计消耗声点</div>
                          <div className="text-sm font-semibold text-zinc-200 mt-0.5">
                            {wallet ? Number(wallet.totalSpentPoints || 0).toLocaleString() : '--'}
                          </div>
                        </div>
                      </div>

                      <div className="text-[11px] text-zinc-400">选择声点加油包（1,000 声点 = ¥1.00 · 永不过期）</div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {packages.map((pkg) => (
                          <button
                            key={pkg.id}
                            type="button"
                            disabled={creatingOrderPkgId === pkg.id}
                            onClick={() => void handleSelectPackage(pkg.id)}
                            className="p-2.5 rounded-xl border border-zinc-700/80 bg-zinc-900 hover:border-emerald-500/50 hover:bg-emerald-500/5 text-left transition cursor-pointer disabled:opacity-50 relative"
                          >
                            {pkg.badge && (
                              <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-amber-500 text-[9px] font-bold text-zinc-950">
                                {pkg.badge}
                              </span>
                            )}
                            <div className="text-xs font-semibold text-zinc-100">
                              ¥{(pkg.amountFen / 100).toFixed(0)}
                            </div>
                            <div className="text-[11px] text-amber-300 font-medium mt-0.5">
                              {pkg.points.toLocaleString()} 声点
                            </div>
                            {pkg.bonusPoints ? (
                              <div className="text-[10px] text-emerald-400 mt-0.5">
                                含赠 {pkg.bonusPoints.toLocaleString()} 点
                              </div>
                            ) : (
                              <div className="text-[10px] text-zinc-500 mt-0.5">{pkg.name}</div>
                            )}
                          </button>
                        ))}
                      </div>

                      {/* 最近流水明细 */}
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[11px] text-zinc-400">最近声点明细</div>
                        {transactions.length === 0 ? (
                          <div className="text-[11px] text-zinc-500 py-2">暂无声点变动记录</div>
                        ) : (
                          <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
                            {transactions.slice(0, 10).map((tx) => (
                              <div
                                key={tx.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800/80 text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-zinc-200 truncate">{tx.description}</div>
                                  <div className="text-[10px] text-zinc-500">
                                    {formatIsoShort(tx.createdAt)} · 余额 {tx.balanceAfter}
                                  </div>
                                </div>
                                <span
                                  className={`font-mono font-semibold shrink-0 ${
                                    tx.pointsDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {tx.pointsDelta >= 0 ? `+${tx.pointsDelta}` : tx.pointsDelta}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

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
                  onClick={() => void onLogout()}
                  className="py-2 px-3.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-xs font-medium text-red-300 flex items-center gap-1.5 transition cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Tabs */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-zinc-950 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('email');
                    setErrorMsg(null);
                  }}
                  className={`py-2 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    activeTab === 'email'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>邮箱登录 / 注册</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('github');
                    setErrorMsg(null);
                  }}
                  className={`py-2 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    activeTab === 'github'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Github className="w-3.5 h-3.5" />
                  <span>GitHub 快捷登录</span>
                </button>
              </div>

              {activeTab === 'email' ? (
                <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">
                      {emailMode === 'login' ? '使用已注册邮箱登录' : '创建声裁新账号（赠送 3,000 体验声点）'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailMode((prev) => (prev === 'login' ? 'register' : 'login'));
                        setErrorMsg(null);
                      }}
                      className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
                    >
                      {emailMode === 'login' ? '没有账号？去注册' : '已有账号？去登录'}
                    </button>
                  </div>

                  {emailMode === 'register' && (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-300">昵称</label>
                      <input
                        type="text"
                        value={nickname}
                        onChange={(e) => setNickname(e.target.value)}
                        placeholder="输入播客主理人或制作人昵称"
                        required
                        className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-300">邮箱</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@example.com"
                      required
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-300">密码</label>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="至少 6 位字符"
                      minLength={6}
                      required
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  {emailMode === 'register' && (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-300">邮箱验证码</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={verifyCode}
                          onChange={(e) => setVerifyCode(e.target.value)}
                          placeholder="6 位数字验证码"
                          maxLength={6}
                          required
                          className="flex-1 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-700 text-xs font-mono text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                        <button
                          type="button"
                          disabled={sendingCode || codeCooldownSec > 0}
                          onClick={() => void handleSendVerifyCode()}
                          className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-zinc-700 text-xs text-zinc-200 shrink-0 cursor-pointer"
                        >
                          {sendingCode
                            ? '发送中...'
                            : codeCooldownSec > 0
                              ? `${codeCooldownSec}s`
                              : '发送验证码'}
                        </button>
                      </div>
                      {codeHint && (
                        <p className="text-[11px] text-emerald-400">{codeHint}</p>
                      )}
                    </div>
                  )}

                  {errorMsg && (
                    <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-300">
                      {errorMsg}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submittingEmail}
                    className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-medium text-white flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {submittingEmail && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {submittingEmail
                        ? emailMode === 'login'
                          ? '正在登录...'
                          : '正在注册...'
                        : emailMode === 'login'
                          ? '登录'
                          : '注册并登录'}
                    </span>
                  </button>
                </form>
              ) : (
                <div className="space-y-3 py-1">
                  <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 text-center space-y-3">
                    <div className="w-11 h-11 mx-auto rounded-full bg-zinc-800 border border-zinc-700 flex items-center justify-center">
                      {githubPolling ? (
                        <Loader2 className="w-5 h-5 text-indigo-400 animate-spin" />
                      ) : (
                        <Github className="w-5 h-5 text-zinc-100" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-200">
                        {githubPolling
                          ? '请在打开的浏览器窗口中完成 GitHub 授权'
                          : '一键跳转 GitHub 完成安全授权登录'}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        授权完成后将自动同步您的 GitHub 头像与昵称到桌面客户端
                      </p>
                    </div>

                    {githubPolling ? (
                      <div className="flex items-center justify-center gap-2 pt-1">
                        {githubAuthUrl && (
                          <button
                            type="button"
                            onClick={() => void openExternalAuthUrl(githubAuthUrl)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>重新打开授权页</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={cancelGithubPolling}
                          className="px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-xs text-red-300 transition cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleStartGithubLogin()}
                        className="w-full py-2.5 px-4 rounded-lg bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
                      >
                        <Github className="w-4 h-4" />
                        <span>{errorMsg ? '重试 GitHub 快捷登录' : '使用 GitHub 快捷登录'}</span>
                        {errorMsg && <RefreshCw className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>

                  {errorMsg && (
                    <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-300">
                      {errorMsg}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-500 pt-2 border-t border-zinc-800/70">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-400/80" />
                <span>账号登录用于云端 AI 积分与文稿协作，不影响本地音频剪辑功能</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
