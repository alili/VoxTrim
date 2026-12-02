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
import {
  UserEntitlements,
  estimatePointsWorkload,
  fetchUserEntitlements,
} from '../engine/billingClient';
import {
  LedgerScopeMode,
  LedgerViewMode,
  analyzeWalletLedger,
  getTransactionTaskLabel,
  getTxTypeChineseLabel,
} from '../engine/walletLedgerAnalytics';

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
  const [billingCycle, setBillingCycle] = useState<'month' | 'year'>('month');
  const [transactions, setTransactions] = useState<PointTransaction[]>([]);
  const [ledgerView, setLedgerView] = useState<LedgerViewMode>('spend');
  const [ledgerScope, setLedgerScope] = useState<LedgerScopeMode>('today');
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
      setBillingCycle('month');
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
          : `充值成功！已到账 ${Number(paidOrder.points || 0).toLocaleString()} 声望`,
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

  const isNativePayOrder = Boolean(activeOrder && activeOrder.mode === 'wechat_v3');

  useEffect(() => {
    let cancelled = false;
    if (!activeOrder || !activeOrder.codeUrl) {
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

  const activeTier = (subscription?.tier || entitlements?.tier || 'free') as
    | 'free'
    | 'pro'
    | 'studio'
    | 'dev';
  const activeTierLabel =
    activeTier === 'dev'
      ? 'Dev 会员'
      : activeTier === 'studio'
        ? 'Ultra 专业版'
        : activeTier === 'pro'
          ? 'Pro 创作版'
          : 'Free 免费版';

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        className={`w-full ${
          session ? 'max-w-4xl' : 'max-w-[480px]'
        } rounded-2xl border border-zinc-700/80 bg-zinc-900 shadow-2xl overflow-hidden text-zinc-100`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-950/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
              {session ? (
                <UserCheck className="w-4 h-4 text-emerald-400" />
              ) : activeTab === 'github' ? (
                <Github className="w-4 h-4 text-indigo-400" />
              ) : (
                <Mail className="w-4 h-4 text-indigo-400" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100 whitespace-nowrap">
                {session ? '声裁账号与声望钱包' : '账号登录'}
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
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
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300 whitespace-nowrap shrink-0">
                      <UserCheck className="w-3 h-3" />
                      已登录
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border whitespace-nowrap shrink-0 ${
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
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400 mt-1">
                    {session.user.email && <span className="whitespace-nowrap">{session.user.email}</span>}
                    {session.user.githubLogin && (
                      <span className="font-mono whitespace-nowrap">@{session.user.githubLogin}</span>
                    )}
                    <span className="text-zinc-500 whitespace-nowrap">
                      · {getProviderLabel(session.provider)} · {formatLoginTime(session.loggedInAt)}
                    </span>
                    {activeTier !== 'free' && subscription?.currentPeriodEnd && (
                      <span
                        className={`whitespace-nowrap ${
                          activeTier === 'studio' ? 'text-amber-300/90' : 'text-purple-300/90'
                        }`}
                      >
                        · 有效期至 {subscription.currentPeriodEnd.slice(0, 10)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* 我的声望钱包与会员套餐中心 */}
              {session.provider !== 'demo' && (
                <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs">
                      <button
                        type="button"
                        onClick={() => setSignedInTab('plans')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                          signedInTab === 'plans'
                            ? activeTier === 'studio'
                              ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                              : activeTier === 'pro'
                                ? 'bg-purple-500/20 text-purple-200 border border-purple-500/40'
                                : 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        会员套餐与权益 ({activeTier === 'studio' ? 'ULTRA' : activeTier.toUpperCase()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSignedInTab('wallet')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                          signedInTab === 'wallet'
                            ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        声望充值与明细
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      {wallet && (
                        <button
                          type="button"
                          onClick={() => setSignedInTab('wallet')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[11px] text-amber-200 cursor-pointer transition whitespace-nowrap shrink-0"
                          title="点击进入声望充值与明细"
                        >
                          <Coins className="w-3 h-3 text-amber-400" />
                          <span>可用 {Number(wallet.balancePoints || 0).toLocaleString()} 声望</span>
                          <span className="text-amber-400 font-semibold">充值 →</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadWalletOverview()}
                        disabled={loadingWallet}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-300 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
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

                  {/* 微信扫码支付视图 OR 套餐选择 */}
                  {activeOrder ? (
                    <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-zinc-900/90 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300 flex-wrap">
                          <QrCode className="w-4 h-4 shrink-0" />
                          <span className="whitespace-nowrap">
                            微信扫码支付（¥{(Number(activeOrder.amountFen || 0) / 100).toFixed(2)}）
                          </span>
                          {isNativePayOrder && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[10px] text-emerald-200 whitespace-nowrap">
                              微信官方收款
                            </span>
                          )}
                          {activeOrder.packageName && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-200 whitespace-nowrap">
                              {activeOrder.packageName}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveOrder(null)}
                          className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          取消订单
                        </button>
                      </div>

                      <div className="flex flex-col items-center gap-2.5 py-1">
                        {nativeQrDataUrl ? (
                          <div className="p-2.5 rounded-xl bg-white shadow-lg border border-emerald-400/40">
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
                          </div>
                        ) : (
                          <div className="w-44 h-44 rounded-2xl border border-emerald-500/30 bg-zinc-950/80 flex flex-col items-center justify-center gap-2 text-[11px] text-zinc-400">
                            <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                            <span>正在生成微信支付码...</span>
                          </div>
                        )}

                        <div className="text-center space-y-1">
                          <div className="text-xs text-zinc-200 font-medium whitespace-nowrap">
                            请使用手机微信「扫一扫」完成支付
                          </div>
                          {activeOrder.points > 0 && (
                            <div className="text-[11px] text-emerald-300 font-medium whitespace-nowrap">
                              {activeOrder.orderType === 'subscription' ? '含月度赠送 ' : '支付后到账 +'}
                              {Number(activeOrder.points).toLocaleString()} 声望
                            </div>
                          )}
                          <div className="text-[10px] font-mono text-zinc-500 whitespace-nowrap">
                            订单号：{activeOrder.outTradeNo}
                          </div>
                          <div className="text-[10px] text-zinc-500 whitespace-nowrap">
                            每 2 秒自动检测支付结果
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                          <button
                            type="button"
                            disabled={checkingOrderNow}
                            onClick={() => void handleCheckOrderNow()}
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                          >
                            <RefreshCw className={`w-3 h-3 ${checkingOrderNow ? 'animate-spin' : ''}`} />
                            <span>我已完成支付 · 立即刷新</span>
                          </button>

                          {activeOrder.mode === 'sandbox' && (
                            <button
                              type="button"
                              disabled={confirmingSandbox}
                              onClick={() => void handleSandboxConfirm()}
                              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                            >
                              {confirmingSandbox ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Smartphone className="w-3.5 h-3.5" />
                              )}
                              <span>模拟微信扫码完成</span>
                            </button>
                          )}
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
                                ? 'bg-indigo-600 text-white'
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
                                  amountFen: 4900,
                                  monthlyGrantAsrMinutes: 180,
                                  monthlyGrantPoints: 600,
                                },
                                {
                                  id: 'sub_pro_year',
                                  tier: 'pro' as const,
                                  billingCycle: 'year' as const,
                                  name: 'Pro 创作版（年付）',
                                  amountFen: 49900,
                                  monthlyGrantAsrMinutes: 180,
                                  monthlyGrantPoints: 600,
                                  badge: '立省 15%',
                                },
                                {
                                  id: 'sub_studio_month',
                                  tier: 'studio' as const,
                                  billingCycle: 'month' as const,
                                  name: 'Ultra 专业版（月付）',
                                  amountFen: 12800,
                                  monthlyGrantAsrMinutes: 360,
                                  monthlyGrantPoints: 1800,
                                  badge: '6h 转录 + BYOK',
                                },
                                {
                                  id: 'sub_studio_year',
                                  tier: 'studio' as const,
                                  billingCycle: 'year' as const,
                                  name: 'Ultra 专业版（年付）',
                                  amountFen: 128800,
                                  monthlyGrantAsrMinutes: 360,
                                  monthlyGrantPoints: 1800,
                                  badge: '立省 16% + BYOK',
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
                                  <span className="text-xs font-bold text-emerald-300 whitespace-nowrap">
                                    Free 免费版
                                  </span>
                                  {activeTier === 'free' && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-semibold whitespace-nowrap shrink-0">
                                      当前计划
                                    </span>
                                  )}
                                </div>
                                <div className="text-lg font-bold text-emerald-200 mt-1 whitespace-nowrap">
                                  ¥0<span className="text-[10px] font-normal text-zinc-400 ml-1">/ 永久</span>
                                </div>
                                <ul className="mt-2 space-y-1 text-[10px] text-zinc-300 leading-snug">
                                  <li className="whitespace-nowrap">• 本地 SenseVoice 永久 0 声望</li>
                                  <li className="whitespace-nowrap">• 1 档节目 / 2 轨剪辑</li>
                                  <li className="whitespace-nowrap">• 单次录制上限 30 分钟</li>
                                </ul>
                              </div>
                              <div className="text-[10px] text-emerald-300/90 pt-1.5 border-t border-emerald-500/20 space-y-0.5">
                                <div className="font-medium whitespace-nowrap">注册赠 30 分钟转录 + 100 声望</div>
                                <div className="text-emerald-300/75 whitespace-nowrap">约 1 期短节目体验</div>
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
                              <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-purple-500 text-[9px] font-bold text-white whitespace-nowrap">
                                {activeTier === 'pro' ? '当前计划' : billingCycle === 'year' ? '立省 15%' : '主力推荐'}
                              </span>
                              <div>
                                <div className="text-xs font-bold text-purple-200 whitespace-nowrap">
                                  Pro 创作版
                                </div>
                                <div className="text-lg font-bold text-purple-200 mt-1 whitespace-nowrap">
                                  ¥{(Number(proPlan.amountFen || 0) / 100).toFixed(0)}
                                  <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                    / {billingCycle === 'year' ? '年' : '月'}
                                  </span>
                                </div>
                                {billingCycle === 'year' && (
                                  <div className="text-[10px] text-purple-300 whitespace-nowrap">
                                    折合 ¥41.6 / 月
                                  </div>
                                )}
                                <div className="mt-1.5 px-2 py-1 rounded bg-purple-500/15 border border-purple-400/30 text-[10px] text-purple-200 font-medium space-y-0.5">
                                  <div className="whitespace-nowrap">每月 180 分钟（3小时）云端转录</div>
                                  <div className="text-purple-200/80 whitespace-nowrap">
                                    + 赠 600 AI 声望（约 3 期全套 AI）
                                  </div>
                                </div>
                                <ul className="mt-2 space-y-1 text-[10px] text-zinc-300 leading-snug">
                                  <li className="whitespace-nowrap">• 限 1 档节目，无限嘉宾与策划</li>
                                  <li className="whitespace-nowrap">• 播客/声音日记不限轨数与时长</li>
                                  <li className="whitespace-nowrap">• -16 LUFS 母带与 Reaper .rpp</li>
                                  <li className="whitespace-nowrap">• 旗舰模型与火山豆包分轨</li>
                                </ul>
                              </div>
                              <button
                                type="button"
                                disabled={creatingOrderPkgId === proPlan.id}
                                onClick={() => void handleSelectPackage(proPlan.id)}
                                className="w-full py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer transition whitespace-nowrap"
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
                              <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-amber-400 text-[9px] font-bold text-zinc-950 whitespace-nowrap">
                                {activeTier === 'studio' ? '当前计划' : '6h 转录 + BYOK'}
                              </span>
                              <div>
                                <div className="text-xs font-bold text-amber-200 whitespace-nowrap">
                                  Ultra 专业版
                                </div>
                                <div className="text-lg font-bold text-amber-300 mt-1 whitespace-nowrap">
                                  ¥{(Number(studioPlan.amountFen || 0) / 100).toFixed(0)}
                                  <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                    / {billingCycle === 'year' ? '年' : '月'}
                                  </span>
                                </div>
                                {billingCycle === 'year' && (
                                  <div className="text-[10px] text-amber-300 whitespace-nowrap">
                                    折合 ¥107.3 / 月（省 16%）
                                  </div>
                                )}
                                <div className="mt-1.5 px-2 py-1 rounded bg-amber-500/15 border border-amber-400/30 text-[10px] text-amber-200 font-medium space-y-0.5">
                                  <div className="whitespace-nowrap">每月 360 分钟（6小时）云端转录</div>
                                  <div className="text-amber-200/80 whitespace-nowrap">
                                    + 赠 1,800 AI 声望（享 9 折）
                                  </div>
                                </div>
                                <ul className="mt-2 space-y-1 text-[10px] text-zinc-300 leading-snug">
                                  <li className="whitespace-nowrap">• 无限节目与跨节目模板复用</li>
                                  <li className="whitespace-nowrap">• 全场景（播客 / 聊天 / 演讲 / 日记）</li>
                                  <li className="whitespace-nowrap">• 公众号长文生成与一键排版</li>
                                  <li className="whitespace-nowrap">• 开放 BYOK 免扣声望 + 云端 9 折</li>
                                </ul>
                              </div>
                              <button
                                type="button"
                                disabled={creatingOrderPkgId === studioPlan.id}
                                onClick={() => void handleSelectPackage(studioPlan.id)}
                                className="w-full py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-[11px] font-bold text-zinc-950 cursor-pointer transition whitespace-nowrap"
                              >
                                {creatingOrderPkgId === studioPlan.id
                                  ? '下单中...'
                                  : activeTier === 'studio'
                                    ? `续期 Ultra（${billingCycle === 'year' ? '年付' : '月付'}）`
                                    : `升级 Ultra（¥${(Number(studioPlan.amountFen || 0) / 100).toFixed(0)}）`}
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      {/* 权益与责任对比表 */}
                      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 overflow-hidden">
                        <div className="px-3 py-2 bg-zinc-900 border-b border-zinc-800 text-[11px] font-semibold text-zinc-200 whitespace-nowrap">
                          计划权益与能力对比
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-[11px]">
                            <thead>
                              <tr className="bg-zinc-950/60 text-zinc-400 border-b border-zinc-800">
                                <th className="py-1.5 px-2.5 font-medium whitespace-nowrap">能力 / 模块</th>
                                <th className="py-1.5 px-2.5 font-medium text-emerald-300 whitespace-nowrap">Free</th>
                                <th className="py-1.5 px-2.5 font-medium text-purple-300 whitespace-nowrap">Pro</th>
                                <th className="py-1.5 px-2.5 font-medium text-amber-300 whitespace-nowrap">Ultra</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-800/80 text-zinc-300">
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  本地 SenseVoice 离线识别
                                </td>
                                <td className="py-2 px-2.5 text-emerald-400 align-top whitespace-nowrap">
                                  永久 0 声望
                                </td>
                                <td className="py-2 px-2.5 text-emerald-400 align-top whitespace-nowrap">
                                  永久 0 声望
                                </td>
                                <td className="py-2 px-2.5 text-emerald-400 align-top whitespace-nowrap">
                                  永久 0 声望
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  云端转录时长 &amp; AI 声望
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>注册送 30 分钟 + 100 点</div>
                                  <div className="text-[10px] text-zinc-400">约 1 期短节目体验</div>
                                </td>
                                <td className="py-2 px-2.5 text-purple-200 align-top whitespace-nowrap">
                                  <div>180 分钟 + 600 点 / 月</div>
                                  <div className="text-[10px] text-purple-300/80">含 AI 逻辑导图与采访地图</div>
                                </td>
                                <td className="py-2 px-2.5 text-amber-200 align-top whitespace-nowrap">
                                  <div>360 分钟 + 1,800 点 / 月</div>
                                  <div className="text-[10px] text-amber-300/80">全场景 + 公众号 + 9 折</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  公众号长文生成与排版
                                </td>
                                <td className="py-2 px-2.5 text-zinc-500 align-top whitespace-nowrap">不支持</td>
                                <td className="py-2 px-2.5 text-zinc-500 align-top whitespace-nowrap">不支持</td>
                                <td className="py-2 px-2.5 text-amber-300 font-semibold align-top whitespace-nowrap">
                                  <div>专属解锁</div>
                                  <div className="text-[10px] font-normal text-amber-200/80">4 种文风 + 一键排版</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  自带 API Key (BYOK) &amp; 折扣
                                </td>
                                <td className="py-2 px-2.5 text-zinc-500 align-top whitespace-nowrap">不支持</td>
                                <td className="py-2 px-2.5 text-zinc-500 align-top whitespace-nowrap">不支持</td>
                                <td className="py-2 px-2.5 text-amber-300 font-semibold align-top whitespace-nowrap">
                                  <div>开放 BYOK</div>
                                  <div className="text-[10px] font-normal text-amber-200/80">云端消耗 9 折</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  做计划 &amp; AI 采访地图
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>1 档节目 · 10 嘉宾 · 3 策划</div>
                                  <div className="text-[10px] text-zinc-400">仅本地导出</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>1 档节目 · 无限嘉宾</div>
                                  <div className="text-[10px] text-zinc-400">AI 采访地图 + 云端分享</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>无限节目 · 模板复用</div>
                                  <div className="text-[10px] text-zinc-400">云端大纲长期有效</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  多轨录制 &amp; 场景副驾
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>播客 &amp; 声音日记</div>
                                  <div className="text-[10px] text-zinc-400">≤2 轨 · ≤30 分钟</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>播客 &amp; 声音日记</div>
                                  <div className="text-[10px] text-zinc-400">AI 逻辑导图 · 不限轨/时长</div>
                                </td>
                                <td className="py-2 px-2.5 text-amber-300 font-semibold align-top whitespace-nowrap">
                                  <div>全场景（播客/日记/聊天/演讲）</div>
                                  <div className="text-[10px] font-normal text-amber-200/80">不限轨数 · 不限时</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  剪辑 / 声纹库 / 风格导出
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>≤2 轨 · 1 协同 · 带水印长图</div>
                                  <div className="text-[10px] text-zinc-400">不含持久声纹库</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>不限轨 · 10 协同 · 5 声纹</div>
                                  <div className="text-[10px] text-zinc-400">GCC-PHAT · 无水印长图</div>
                                </td>
                                <td className="py-2 px-2.5 text-amber-300 font-semibold align-top whitespace-nowrap">
                                  <div>无限协同 · 无限声纹</div>
                                  <div className="text-[10px] font-normal text-amber-200/80">专属风格配置导出</div>
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  母带 / Reaper .rpp / wav.pub
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">仅标准 MP3</td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>-16 LUFS 母带</div>
                                  <div className="text-[10px] text-zinc-400">.rpp + wav.pub 发布</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">全部解锁</td>
                              </tr>
                              <tr>
                                <td className="py-2 px-2.5 text-zinc-400 align-top whitespace-nowrap">
                                  旗舰模型 &amp; 火山豆包分轨
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">仅经济档模型</td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>全模型解锁</div>
                                  <div className="text-[10px] text-zinc-400">支持火山豆包分轨</div>
                                </td>
                                <td className="py-2 px-2.5 align-top whitespace-nowrap">
                                  <div>全模型 + 火山分轨</div>
                                  <div className="text-[10px] text-zinc-400">高并发优先队列</div>
                                </td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {/* 双轨余额概览：云端转录时长 + AI 功能声望 */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-cyan-500/30">
                          <div className="text-[10px] text-zinc-400 whitespace-nowrap">可用云端转录</div>
                          <div className="text-base font-bold text-cyan-300 mt-0.5 whitespace-nowrap">
                            {wallet ? `${Number(wallet.balanceAsrMinutes || 0)} 分钟` : '--'}
                          </div>
                          {wallet && (
                            <div className="text-[10px] text-cyan-300/80 mt-0.5 whitespace-nowrap">
                              约 {(Number(wallet.balanceAsrMinutes || 0) / 60).toFixed(1)} 小时
                              {Number(wallet.monthlyGrantAsrMinutes || 0) > 0
                                ? ` · 月赠 ${wallet.monthlyGrantAsrMinutes}分`
                                : ''}
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-amber-500/30">
                          <div className="text-[10px] text-zinc-400 whitespace-nowrap">可用 AI 声望 (100=¥1)</div>
                          <div className="text-base font-bold text-amber-300 mt-0.5 whitespace-nowrap">
                            {wallet ? Number(wallet.balancePoints || 0).toLocaleString() : '--'}
                          </div>
                          {wallet && (
                            <div className="text-[10px] text-emerald-300/90 mt-0.5 whitespace-nowrap">
                              {
                                estimatePointsWorkload(Number(wallet.balancePoints || 0), {
                                  discount: entitlements?.pointsDiscount,
                                }).episodesLabel
                              }
                            </div>
                          )}
                          {wallet && Number(wallet.monthlyGrantPoints || 0) > 0 && (
                            <div className="text-[10px] text-indigo-300 mt-0.5 whitespace-nowrap">
                              含月度赠送 {Number(wallet.monthlyGrantPoints || 0).toLocaleString()}
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                          <div className="text-[10px] text-zinc-400 whitespace-nowrap">累计充值声望</div>
                          <div className="text-sm font-semibold text-emerald-300 mt-0.5 whitespace-nowrap">
                            {wallet
                              ? Number(wallet.rechargedPoints ?? wallet.totalRechargedPoints ?? 0).toLocaleString()
                              : '--'}
                          </div>
                          {Number(wallet?.frozenPoints || 0) > 0 && (
                            <div className="text-[10px] text-amber-400 mt-0.5 whitespace-nowrap">
                              冻结 {Number(wallet?.frozenPoints || 0)} 点
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                          <div className="text-[10px] text-zinc-400 whitespace-nowrap">累计消耗</div>
                          <div className="text-sm font-semibold text-zinc-200 mt-0.5 whitespace-nowrap">
                            {wallet ? `${Number(wallet.totalSpentAsrMinutes || 0)} 分` : '--'}
                          </div>
                          <div className="text-[10px] text-zinc-400 mt-0.5 whitespace-nowrap">
                            {wallet ? `${Number(wallet.totalSpentPoints || 0).toLocaleString()} 声望` : '--'}
                          </div>
                        </div>
                      </div>

                      {(() => {
                        const isMinutePack = (p: (typeof packages)[number]) =>
                          p.packageKind === 'asr_minutes' ||
                          (p.asrMinutes ?? 0) > 0 ||
                          p.id.startsWith('asr_');
                        const minutePacks = packages.filter(isMinutePack);
                        const pointPacks = packages.filter((p) => !isMinutePack(p));

                        return (
                          <div className="space-y-3">
                            {minutePacks.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] text-cyan-200 font-medium whitespace-nowrap">
                                  云端转录时长包（永不过期 · 每小时配套赠 200 AI 声望）
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                  {minutePacks.map((pkg) => {
                                    const hrs = ((pkg.asrMinutes ?? 0) / 60).toFixed(0);
                                    return (
                                      <button
                                        key={pkg.id}
                                        type="button"
                                        disabled={creatingOrderPkgId === pkg.id}
                                        onClick={() => void handleSelectPackage(pkg.id)}
                                        className="p-2.5 rounded-xl border border-cyan-500/35 bg-cyan-950/15 hover:border-cyan-400 hover:bg-cyan-500/10 text-left transition cursor-pointer disabled:opacity-50 relative"
                                      >
                                        {pkg.badge && (
                                          <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-cyan-400 text-[9px] font-bold text-zinc-950 whitespace-nowrap">
                                            {pkg.badge}
                                          </span>
                                        )}
                                        <div className="text-xs font-semibold text-zinc-100 whitespace-nowrap">
                                          ¥{(pkg.amountFen / 100).toFixed(0)} · {hrs} 小时转录
                                        </div>
                                        <div className="text-[11px] text-cyan-300 font-medium mt-0.5 whitespace-nowrap">
                                          {pkg.asrMinutes} 分钟云端识别
                                        </div>
                                        {pkg.points > 0 && (
                                          <div className="text-[10px] text-emerald-400 mt-1 whitespace-nowrap">
                                            + 赠 {pkg.points.toLocaleString()} AI 声望
                                          </div>
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="space-y-1.5">
                              <div className="text-[11px] text-zinc-300 font-medium whitespace-nowrap">
                                单独购买 AI 功能声望包（100 声望 = ¥1.00 · 永不过期 · 本地 SenseVoice 0 消耗）
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                {pointPacks.map((pkg) => {
                                  const workload = estimatePointsWorkload(pkg.points, {
                                    discount: entitlements?.pointsDiscount,
                                  });
                                  return (
                                    <button
                                      key={pkg.id}
                                      type="button"
                                      disabled={creatingOrderPkgId === pkg.id}
                                      onClick={() => void handleSelectPackage(pkg.id)}
                                      className="p-2.5 rounded-xl border border-zinc-700/80 bg-zinc-900 hover:border-emerald-500/50 hover:bg-emerald-500/5 text-left transition cursor-pointer disabled:opacity-50 relative"
                                    >
                                      {pkg.badge && (
                                        <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded bg-amber-500 text-[9px] font-bold text-zinc-950 whitespace-nowrap">
                                          {pkg.badge}
                                        </span>
                                      )}
                                      <div className="text-xs font-semibold text-zinc-100 whitespace-nowrap">
                                        ¥{(pkg.amountFen / 100).toFixed(0)}
                                      </div>
                                      <div className="text-[11px] text-amber-300 font-medium mt-0.5 whitespace-nowrap">
                                        {pkg.points.toLocaleString()} 声望
                                      </div>
                                      <div className="text-[10px] text-cyan-300 mt-1 font-medium space-y-0.5">
                                        <div className="whitespace-nowrap">{workload.episodesLabel}</div>
                                      </div>
                                      {pkg.bonusPoints ? (
                                        <div className="text-[10px] text-emerald-400 mt-0.5 whitespace-nowrap">
                                          含赠 {pkg.bonusPoints.toLocaleString()} 声望
                                        </div>
                                      ) : (
                                        <div className="text-[10px] text-zinc-500 mt-0.5 whitespace-nowrap">
                                          {pkg.name}
                                        </div>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      {/* 积分变动明细流水：当日时段总览 + 任务类型饼状图 + 消费/充值双视图 */}
                      {(() => {
                        const summary = analyzeWalletLedger(transactions, ledgerView, ledgerScope);
                        const maxSlotPoints = Math.max(
                          1,
                          ...summary.todaySlots.map((s) => s.points)
                        );
                        const radius = 34;
                        const circumference = 2 * Math.PI * radius;
                        let cumulativeOffset = 0;
                        const isSpend = ledgerView === 'spend';

                        return (
                          <div className="space-y-2.5 pt-2 border-t border-zinc-800/80">
                            {/* 顶部标题与双视图切换 */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-[11px] font-medium text-zinc-300">
                                积分变动明细流水
                              </div>
                              <div className="flex items-center gap-1.5">
                                <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
                                  <button
                                    type="button"
                                    onClick={() => setLedgerView('spend')}
                                    className={`px-2 py-0.5 rounded cursor-pointer transition ${
                                      isSpend
                                        ? 'bg-rose-500/20 text-rose-200 font-semibold'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    消费明细
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setLedgerView('recharge')}
                                    className={`px-2 py-0.5 rounded cursor-pointer transition ${
                                      !isSpend
                                        ? 'bg-emerald-500/20 text-emerald-200 font-semibold'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    充值明细
                                  </button>
                                </div>
                                <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
                                  <button
                                    type="button"
                                    onClick={() => setLedgerScope('today')}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      ledgerScope === 'today'
                                        ? 'bg-zinc-700 text-zinc-100 font-medium'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    今日
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setLedgerScope('all')}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                                      ledgerScope === 'all'
                                        ? 'bg-zinc-700 text-zinc-100 font-medium'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    全部
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* 当日时段总览 */}
                            <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                                <span className="font-medium text-zinc-300">当日时段总览</span>
                                <div className="flex items-center gap-2.5 text-zinc-400">
                                  <span>
                                    今日消费{' '}
                                    <strong className="text-rose-300 font-mono">
                                      -{summary.todaySpendPoints.toLocaleString()}
                                    </strong>{' '}
                                    ({summary.todaySpendCount} 笔)
                                  </span>
                                  <span>
                                    今日充值{' '}
                                    <strong className="text-emerald-300 font-mono">
                                      +{summary.todayRechargePoints.toLocaleString()}
                                    </strong>{' '}
                                    ({summary.todayRechargeCount} 笔)
                                  </span>
                                </div>
                              </div>
                              <div className="grid grid-cols-4 gap-1.5">
                                {summary.todaySlots.map((slot) => {
                                  const ratio = Math.round((slot.points / maxSlotPoints) * 100);
                                  return (
                                    <div
                                      key={slot.id}
                                      className="rounded-md bg-zinc-950/70 border border-zinc-800/70 px-2 py-1.5 space-y-1"
                                    >
                                      <div className="flex items-center justify-between text-[10px]">
                                        <span className="text-zinc-300 font-medium">
                                          {slot.label}
                                        </span>
                                        <span className="text-zinc-500">{slot.count}笔</span>
                                      </div>
                                      <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                                        <div
                                          className={`h-full rounded-full transition-all ${
                                            isSpend ? 'bg-rose-400/85' : 'bg-emerald-400/85'
                                          }`}
                                          style={{ width: `${slot.points > 0 ? Math.max(8, ratio) : 0}%` }}
                                        />
                                      </div>
                                      <div className="text-[10px] font-mono text-zinc-400 tabular-nums">
                                        {slot.points > 0
                                          ? `${isSpend ? '-' : '+'}${slot.points.toLocaleString()}`
                                          : '0'}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* 区分任务类型饼状图与中文说明 */}
                            <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5">
                              <div className="text-[10.5px] font-medium text-zinc-300 mb-2">
                                {ledgerScope === 'today' ? '今日' : '全部'}
                                {isSpend ? '消费任务类型分布' : '充值入账来源分布'}
                              </div>
                              {summary.pieSlices.length === 0 ? (
                                <div className="text-[11px] text-zinc-500 py-3 text-center">
                                  {ledgerScope === 'today'
                                    ? `今日暂无${isSpend ? '消费' : '充值'}记录，可切换“全部”查看历史分布`
                                    : `暂无${isSpend ? '消费' : '充值'}记录`}
                                </div>
                              ) : (
                                <div className="flex flex-col sm:flex-row items-center gap-3">
                                  <div className="relative w-24 h-24 shrink-0">
                                    <svg viewBox="0 0 96 96" className="w-24 h-24 -rotate-90">
                                      <circle
                                        cx="48"
                                        cy="48"
                                        r={radius}
                                        fill="none"
                                        stroke="#27272a"
                                        strokeWidth="12"
                                      />
                                      {summary.pieSlices.map((slice) => {
                                        const segLen =
                                          (slice.points / summary.pieTotalPoints) * circumference;
                                        const dashArray = `${segLen} ${circumference - segLen}`;
                                        const dashOffset = -cumulativeOffset;
                                        cumulativeOffset += segLen;
                                        return (
                                          <circle
                                            key={slice.key}
                                            cx="48"
                                            cy="48"
                                            r={radius}
                                            fill="none"
                                            stroke={slice.color}
                                            strokeWidth="12"
                                            strokeDasharray={dashArray}
                                            strokeDashoffset={dashOffset}
                                          />
                                        );
                                      })}
                                    </svg>
                                    <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
                                      <span className="text-[9px] text-zinc-400">
                                        {isSpend ? '共消费' : '共入账'}
                                      </span>
                                      <span className="text-xs font-bold font-mono text-zinc-100 tabular-nums">
                                        {summary.pieTotalPoints.toLocaleString()}
                                      </span>
                                    </div>
                                  </div>
                                  <div className="flex-1 w-full space-y-1 max-h-28 overflow-y-auto pr-1">
                                    {summary.pieSlices.map((slice) => (
                                      <div
                                        key={slice.key}
                                        className="flex items-center justify-between gap-2 text-[11px]"
                                      >
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: slice.color }}
                                          />
                                          <span className="text-zinc-200 truncate">
                                            {slice.label}
                                          </span>
                                          <span className="text-[10px] text-zinc-500 shrink-0">
                                            ({slice.count}次)
                                          </span>
                                        </div>
                                        <div className="flex items-center gap-1.5 font-mono shrink-0 tabular-nums">
                                          <span className="text-zinc-300">
                                            {slice.points.toLocaleString()}
                                          </span>
                                          <span className="text-[10px] text-zinc-500 w-10 text-right">
                                            {slice.percentage}%
                                          </span>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* 筛选后的明细流水列表 */}
                            {summary.filteredTransactions.length === 0 ? (
                              <div className="text-[11px] text-zinc-500 py-2 text-center">
                                {ledgerScope === 'today'
                                  ? `今日暂无${isSpend ? '消费' : '充值'}明细`
                                  : `暂无${isSpend ? '消费' : '充值'}明细`}
                              </div>
                            ) : (
                              <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                                {summary.filteredTransactions.slice(0, 20).map((tx) => {
                                  const taskLabel = getTransactionTaskLabel(tx, ledgerView);
                                  const typeLabel = getTxTypeChineseLabel(tx);
                                  return (
                                    <div
                                      key={tx.id}
                                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800/80 text-[11px]"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span
                                            className={`px-1.5 py-0.2 rounded text-[9.5px] shrink-0 border ${
                                              isSpend
                                                ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                                : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                            }`}
                                          >
                                            {taskLabel}
                                          </span>
                                          <span className="text-zinc-200 truncate">
                                            {tx.description || typeLabel}
                                          </span>
                                        </div>
                                        <div className="text-[10px] text-zinc-500 mt-0.5">
                                          {formatIsoShort(tx.createdAt)} · {typeLabel} · 余额{' '}
                                          {tx.balanceAfter}
                                        </div>
                                      </div>
                                      <div className="text-right shrink-0 font-mono font-semibold tabular-nums space-y-0.5">
                                        {(tx.asrMinutesDelta ?? 0) !== 0 && (
                                          <div
                                            className={
                                              (tx.asrMinutesDelta ?? 0) >= 0
                                                ? 'text-cyan-400'
                                                : 'text-rose-400'
                                            }
                                          >
                                            {(tx.asrMinutesDelta ?? 0) >= 0
                                              ? `+${tx.asrMinutesDelta} 分`
                                              : `${tx.asrMinutesDelta} 分`}
                                          </div>
                                        )}
                                        {(tx.pointsDelta !== 0 || (tx.asrMinutesDelta ?? 0) === 0) && (
                                          <div
                                            className={
                                              tx.pointsDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                            }
                                          >
                                            {tx.pointsDelta >= 0
                                              ? `+${tx.pointsDelta}`
                                              : tx.pointsDelta}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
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
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-400 whitespace-nowrap">
                      {emailMode === 'login' ? '使用已注册邮箱登录' : '创建声裁新账号（赠送 300 体验声望）'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailMode((prev) => (prev === 'login' ? 'register' : 'login'));
                        setErrorMsg(null);
                      }}
                      className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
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
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-400/80 shrink-0" />
                <span className="whitespace-nowrap">
                  账号登录用于云端 AI 声望与文稿协作，不影响本地音频剪辑功能
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
