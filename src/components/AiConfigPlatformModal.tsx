import React, { useEffect, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import {
  AI_FEATURES_CATALOG,
  AI_PROVIDERS_CATALOG,
  AiFeatureId,
  AiPlatformConfig,
  AiProviderId,
  AiProviderSelectionId,
  BackendAiProviderStatus,
  CUSTOM_GATEWAY_TYPE_CATALOG,
  CustomAiGateway,
  CustomGatewayType,
  GEMINI_RECOMMENDED_MODELS,
  createCustomGateway,
  fetchBackendAiProvidersStatus,
  getCustomGatewayById,
  getCustomGatewayTypeMeta,
  hasCustomGatewayCredentials,
  isCustomGatewayId,
  isFeatureUsingProvider,
  removeCustomGateway,
  toggleFeatureForProvider,
} from '../engine/aiPlatformConfig';
import { getCloudBaseUrl } from '../engine/cloudSyncClient';
import {
  DEFAULT_FREE_ENTITLEMENTS,
  UserEntitlements,
  isModelAllowedByEntitlements,
} from '../engine/billingClient';

interface AiConfigPlatformModalProps {
  open: boolean;
  config: AiPlatformConfig;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onClose: () => void;
  onSaveConfig: (nextConfig: AiPlatformConfig) => Promise<void>;
  onOpenDepGuide?: () => void;
}

export const AiConfigPlatformModal: React.FC<AiConfigPlatformModalProps> = ({
  open,
  config,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  onClose,
  onSaveConfig,
  onOpenDepGuide,
}) => {
  const [draft, setDraft] = useState<AiPlatformConfig>(config);
  const [selectedProvider, setSelectedProvider] = useState<AiProviderSelectionId>('deepseek');
  const [backendStatuses, setBackendStatuses] = useState<BackendAiProviderStatus[] | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [saving, setSaving] = useState(false);
  const [openAiAdded, setOpenAiAdded] = useState(false);
  const [creatingGateway, setCreatingGateway] = useState(false);
  const [showSecretKey, setShowSecretKey] = useState(false);
  const [newGwType, setNewGwType] = useState<CustomGatewayType>('openai_compatible');
  const [newGwName, setNewGwName] = useState('');
  const [newGwBaseUrl, setNewGwBaseUrl] = useState('https://api.openai.com/v1');
  const [newGwApiKey, setNewGwApiKey] = useState('');
  const [newGwModel, setNewGwModel] = useState('gpt-4o-mini');
  const [newGwVolcAppId, setNewGwVolcAppId] = useState('');
  const [newGwVolcToken, setNewGwVolcToken] = useState('');
  const [newGwVolcSsd, setNewGwVolcSsd] = useState<'200' | '300'>('200');
  const [newGwError, setNewGwError] = useState<string | null>(null);

  const cloudBaseUrl = getCloudBaseUrl();

  const resetCreateGatewayForm = (type: CustomGatewayType = 'openai_compatible') => {
    const meta = getCustomGatewayTypeMeta(type);
    setNewGwType(type);
    setNewGwName('');
    setNewGwBaseUrl(meta.defaultBaseUrl);
    setNewGwApiKey('');
    setNewGwModel(meta.defaultModel);
    setNewGwVolcAppId('');
    setNewGwVolcToken('');
    setNewGwVolcSsd('200');
    setNewGwError(null);
    setShowSecretKey(false);
  };

  const refreshBackendStatuses = async () => {
    setLoadingStatus(true);
    try {
      const list = await fetchBackendAiProvidersStatus(cloudBaseUrl);
      setBackendStatuses(list);
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setDraft(config);
    setCreatingGateway(false);
    setShowSecretKey(false);
    setNewGwError(null);
    const hasOpenAiConfigured =
      entitlements.allowByok &&
      (Boolean(config.providers.openai.apiKey.trim()) ||
        config.routing.analysisProvider === 'openai' ||
        config.routing.shownotesProvider === 'openai' ||
        config.routing.liveCorrectionProvider === 'openai');
    setOpenAiAdded(hasOpenAiConfigured);
    const analysisChoice = config.routing.analysisProvider;
    const initial: AiProviderSelectionId =
      entitlements.allowByok &&
      isCustomGatewayId(analysisChoice) &&
      getCustomGatewayById(config, analysisChoice)
        ? analysisChoice
        : analysisChoice !== 'local_only' &&
            !isCustomGatewayId(analysisChoice) &&
            (analysisChoice !== 'openai' || hasOpenAiConfigured)
          ? analysisChoice
          : 'deepseek';
    setSelectedProvider(initial);
    void refreshBackendStatuses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, config, entitlements.allowByok]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const visibleProviders = AI_PROVIDERS_CATALOG.filter(
    (p) => p.id !== 'openai' || (entitlements.allowByok && openAiAdded)
  );

  const customGateways = entitlements.allowByok ? draft.customGateways ?? [] : [];
  const activeCustomGateway: CustomAiGateway | null = isCustomGatewayId(selectedProvider)
    ? customGateways.find((gw) => gw.id === selectedProvider) ?? null
    : null;
  const activeCustomGatewayMeta = activeCustomGateway
    ? getCustomGatewayTypeMeta(activeCustomGateway.type)
    : null;

  const activeProviderMeta =
    visibleProviders.find((p) => p.id === selectedProvider) ??
    visibleProviders[0] ??
    AI_PROVIDERS_CATALOG[0];

  const getBackendStatus = (providerId: AiProviderSelectionId): BackendAiProviderStatus | null => {
    if (providerId === 'local_sensevoice' || isCustomGatewayId(providerId) || !backendStatuses) {
      return null;
    }
    return backendStatuses.find((item) => item.provider === providerId) ?? null;
  };

  const handleToggleFeature = (featureId: AiFeatureId, providerId: AiProviderSelectionId) => {
    setDraft((prev) => toggleFeatureForProvider(prev, featureId, providerId));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveConfig(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const renderFeatureToggleBadge = (
    providerId: AiProviderSelectionId,
    featureId: AiFeatureId
  ) => {
    const featureMeta = AI_FEATURES_CATALOG.find((f) => f.id === featureId);
    if (!featureMeta) return null;
    const active = isFeatureUsingProvider(draft, featureId, providerId);

    return (
      <div
        key={featureId}
        className={`p-2.5 rounded-xl border transition flex items-center justify-between gap-3 ${
          active
            ? 'border-cyan-500/60 bg-cyan-500/10'
            : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-zinc-100">{featureMeta.name}</span>
            {active && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-[10px] font-semibold">
                <CheckCircle2 className="w-2.5 h-2.5" />
                当前启用
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5">{featureMeta.description}</p>
        </div>

        <button
          type="button"
          onClick={() => handleToggleFeature(featureId, providerId)}
          className={`shrink-0 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
            active
              ? 'bg-cyan-600 hover:bg-cyan-500 text-white shadow-sm'
              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700'
          }`}
        >
          {active ? '已启用' : '切换至此后端'}
        </button>
      </div>
    );
  };

  const activeBackendStatus = getBackendStatus(selectedProvider);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl rounded-2xl border border-zinc-700/90 bg-zinc-900 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0 bg-zinc-950/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-500/20 to-blue-600/20 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <Sliders className="w-4 h-4 text-cyan-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
                <span>AI 后端配置</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" />
                  统一后端接口鉴权
                </span>
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
                按功能切换使用的 AI 后端与模型；默认使用云端托管网关（按 100 声望 = ¥1 计量），Ultra 会员可开启 BYOK 自带密钥
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer transition shrink-0"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 后端服务状态提示条 */}
        <div className="px-5 py-2 bg-emerald-950/25 border-b border-emerald-500/20 flex items-center justify-between gap-3 text-[11px] shrink-0">
          <div className="flex items-center gap-2 text-emerald-200/90 min-w-0">
            <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">
              统一后端网关：
              <code className="ml-1 px-1.5 py-0.5 rounded bg-zinc-950/80 border border-emerald-500/20 font-mono text-[10px] text-emerald-300">
                {cloudBaseUrl}
              </code>
            </span>
          </div>
          <button
            type="button"
            disabled={loadingStatus}
            onClick={() => void refreshBackendStatuses()}
            className="px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 inline-flex items-center gap-1 cursor-pointer transition shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loadingStatus ? 'animate-spin' : ''}`} />
            <span>{loadingStatus ? '检测中...' : '刷新后端状态'}</span>
          </button>
        </div>

        {/* 主体区域：左侧后端列表 + 右侧模型选项与功能项切换 */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          <div className="w-full sm:w-64 border-b sm:border-b-0 sm:border-r border-zinc-800 bg-zinc-950/50 p-2.5 space-y-1.5 overflow-y-auto shrink-0">
            <div className="px-1.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                可选 AI 后端 ({visibleProviders.length})
              </span>
            </div>

            {visibleProviders.map((p) => {
              const isSelected = !creatingGateway && !activeCustomGateway && activeProviderMeta.id === p.id;
              const st = getBackendStatus(p.id);
              const activeCount = p.supportedFeatures.filter((fid) =>
                isFeatureUsingProvider(draft, fid, p.id)
              ).length;
              const dotCls =
                p.id === 'local_sensevoice'
                  ? 'bg-emerald-400'
                  : !st
                    ? 'bg-cyan-400'
                    : st.enabled && st.configured
                      ? 'bg-emerald-400'
                      : 'bg-amber-400';

              return (
                <div
                  key={p.id}
                  className={`rounded-xl border transition ${
                    isSelected
                      ? 'border-cyan-500/70 bg-cyan-500/10'
                      : 'border-transparent hover:border-zinc-800 hover:bg-zinc-900/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingGateway(false);
                      setShowSecretKey(false);
                      setSelectedProvider(p.id);
                    }}
                    className="w-full text-left p-2.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100 truncate">
                        {p.name}
                      </span>
                      <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                    </div>
                    <div className="flex items-center justify-between gap-1.5 mt-1">
                      <span className="text-[10px] text-zinc-400 truncate">{p.badge}</span>
                      {activeCount > 0 && (
                        <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 text-[10px] font-medium shrink-0">
                          {activeCount} 项启用
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              );
            })}

            {customGateways.length > 0 && (
              <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                <div className="px-1.5 py-0.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400/90">
                    自定义网关 ({customGateways.length})
                  </span>
                </div>
                {customGateways.map((gw) => {
                  const meta = getCustomGatewayTypeMeta(gw.type);
                  const isSelected = !creatingGateway && activeCustomGateway?.id === gw.id;
                  const activeCount = meta.supportedFeatures.filter((fid) =>
                    isFeatureUsingProvider(draft, fid, gw.id)
                  ).length;
                  const configured = hasCustomGatewayCredentials(gw);
                  return (
                    <div
                      key={gw.id}
                      className={`rounded-xl border transition ${
                        isSelected
                          ? 'border-amber-500/70 bg-amber-500/10'
                          : 'border-transparent hover:border-zinc-800 hover:bg-zinc-900/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingGateway(false);
                          setShowSecretKey(false);
                          setSelectedProvider(gw.id);
                        }}
                        className="w-full text-left p-2.5 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-100 truncate">
                            {gw.name}
                          </span>
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              configured ? 'bg-emerald-400' : 'bg-amber-400'
                            }`}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1.5 mt-1">
                          <span className="text-[10px] text-amber-300/85 truncate">
                            {meta.shortLabel} · 自有 Key
                          </span>
                          {activeCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-200 text-[10px] font-medium shrink-0">
                              {activeCount} 项启用
                            </span>
                          )}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="pt-2 border-t border-zinc-800/80">
              <button
                type="button"
                onClick={() => {
                  if (!entitlements.allowByok) {
                    onRequestUpgrade?.(
                      '新增自定义网关并填入自有 Key 仅对 Ultra 专业版开放，请升级 Ultra 版后使用。',
                      'plans'
                    );
                    return;
                  }
                  resetCreateGatewayForm('openai_compatible');
                  setCreatingGateway(true);
                }}
                className={`w-full p-2.5 rounded-xl border border-dashed transition text-left flex items-center justify-between gap-2 cursor-pointer ${
                  creatingGateway
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-zinc-700/80 hover:border-amber-500/60 hover:bg-zinc-900/70'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                  <Plus className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>新增自定义网关</span>
                </span>
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-semibold">
                  Ultra
                </span>
              </button>
            </div>
          </div>

          {/* 右侧详情：新增网关 / 自定义网关编辑 / 内置后端详情 */}
          <div className="flex-1 min-w-0 p-5 overflow-y-auto space-y-5">
            {creatingGateway ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-zinc-100">新增自定义网关</h3>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        Ultra 专属 · 直连免扣声望
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1">
                      先选择网关协议类型，再填入您的接口地址、模型名称与自有 API Key，即可在功能路由中启用。
                    </p>
                  </div>
                </div>

                {/* Step 1: 选择网关类型 */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-zinc-200">1. 选择网关类型</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {CUSTOM_GATEWAY_TYPE_CATALOG.map((typeItem) => {
                      const active = newGwType === typeItem.type;
                      return (
                        <button
                          key={typeItem.type}
                          type="button"
                          onClick={() => {
                            const prevMeta = getCustomGatewayTypeMeta(newGwType);
                            setNewGwType(typeItem.type);
                            if (!newGwBaseUrl.trim() || newGwBaseUrl.trim() === prevMeta.defaultBaseUrl) {
                              setNewGwBaseUrl(typeItem.defaultBaseUrl);
                            }
                            if (!newGwModel.trim() || newGwModel.trim() === prevMeta.defaultModel) {
                              setNewGwModel(typeItem.defaultModel);
                            }
                            setNewGwError(null);
                          }}
                          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                            active
                              ? 'border-amber-400 bg-amber-500/10'
                              : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-zinc-100">{typeItem.label}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-medium ${
                                active
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {typeItem.supportedFeatures.includes('asr_transcribe')
                                ? typeItem.supportedFeatures.includes('transcript_analysis')
                                  ? 'ASR + LLM'
                                  : 'ASR + 分轨'
                                : 'LLM 分析/排版'}
                            </span>
                          </div>
                          <p className="text-[10.5px] text-zinc-400 mt-1 leading-snug">
                            {typeItem.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Step 2: 填入网关配置与自有 Key */}
                {(() => {
                  const selectedMeta = getCustomGatewayTypeMeta(newGwType);
                  return (
                    <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-3 text-xs">
                      <div className="text-xs font-semibold text-zinc-200">
                        2. 填入网关配置与自有 Key
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          网关显示名称
                        </label>
                        <input
                          type="text"
                          value={newGwName}
                          onChange={(e) => setNewGwName(e.target.value)}
                          placeholder={selectedMeta.defaultName}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                        />
                      </div>

                      {newGwType === 'volcengine_doubao' ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-zinc-400 mb-1">
                              火山引擎 App ID <span className="text-rose-400">*</span>
                            </label>
                            <input
                              type="text"
                              value={newGwVolcAppId}
                              onChange={(e) => {
                                setNewGwVolcAppId(e.target.value);
                                setNewGwError(null);
                              }}
                              placeholder="填写 App ID"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-zinc-400 mb-1">
                              Access Token <span className="text-rose-400">*</span>
                            </label>
                            <div className="relative">
                              <input
                                type={showSecretKey ? 'text' : 'password'}
                                value={newGwVolcToken}
                                onChange={(e) => {
                                  setNewGwVolcToken(e.target.value);
                                  setNewGwError(null);
                                }}
                                placeholder="填写 Access Token"
                                className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                              <button
                                type="button"
                                onClick={() => setShowSecretKey((v) => !v)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                                aria-label="切换显示密钥"
                              >
                                {showSecretKey ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] text-zinc-400 mb-1">
                              说话人分离模型版本 (SSD)
                            </label>
                            <select
                              value={newGwVolcSsd}
                              onChange={(e) =>
                                setNewGwVolcSsd(e.target.value === '300' ? '300' : '200')
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-[11px]"
                            >
                              <option value="200">豆包大模型 2.0</option>
                              <option value="300">豆包大模型 3.0</option>
                            </select>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          <div>
                            <label className="block text-[11px] text-zinc-400 mb-1">
                              API Base URL
                            </label>
                            <input
                              type="text"
                              value={newGwBaseUrl}
                              onChange={(e) => setNewGwBaseUrl(e.target.value)}
                              placeholder={selectedMeta.baseUrlPlaceholder}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                            />
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-zinc-400 mb-1">
                                API Key <span className="text-rose-400">*</span>
                              </label>
                              <div className="relative">
                                <input
                                  type={showSecretKey ? 'text' : 'password'}
                                  value={newGwApiKey}
                                  onChange={(e) => {
                                    setNewGwApiKey(e.target.value);
                                    setNewGwError(null);
                                  }}
                                  placeholder={selectedMeta.keyPlaceholder}
                                  className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowSecretKey((v) => !v)}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                                  aria-label="切换显示密钥"
                                >
                                  {showSecretKey ? (
                                    <EyeOff className="w-3.5 h-3.5" />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                            <div>
                              <label className="block text-[11px] text-zinc-400 mb-1">
                                默认模型 (Model)
                              </label>
                              <input
                                type="text"
                                value={newGwModel}
                                onChange={(e) => setNewGwModel(e.target.value)}
                                placeholder={selectedMeta.modelPlaceholder}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                            </div>
                          </div>
                          {newGwType === 'gemini' && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {GEMINI_RECOMMENDED_MODELS.slice(0, 6).map((preset) => (
                                <button
                                  key={preset.id}
                                  type="button"
                                  onClick={() => setNewGwModel(preset.id)}
                                  className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer ${
                                    newGwModel.trim() === preset.id
                                      ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                                      : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                                  }`}
                                >
                                  {preset.id}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {newGwError && (
                        <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
                          {newGwError}
                        </div>
                      )}

                      <div className="pt-1 flex items-center justify-between gap-2">
                        <span className="text-[10px] text-amber-300/80">
                          密钥仅保存在本地隔离配置文件，不上传声裁服务器。
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setCreatingGateway(false)}
                            className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-300 text-xs cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (newGwType === 'volcengine_doubao') {
                                if (!newGwVolcAppId.trim() || !newGwVolcToken.trim()) {
                                  setNewGwError('请填写火山引擎 App ID 与 Access Token');
                                  return;
                                }
                              } else if (!newGwApiKey.trim()) {
                                setNewGwError('请先填写您的 API Key');
                                return;
                              }
                              const created = createCustomGateway({
                                type: newGwType,
                                name: newGwName,
                                baseUrl: newGwBaseUrl,
                                apiKey: newGwApiKey,
                                model: newGwModel,
                                volcAppId: newGwVolcAppId,
                                volcAccessToken: newGwVolcToken,
                                volcSsdVersion: newGwVolcSsd,
                              });
                              setDraft((prev) => ({
                                ...prev,
                                customGateways: [...(prev.customGateways ?? []), created],
                              }));
                              setCreatingGateway(false);
                              setSelectedProvider(created.id);
                            }}
                            className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs cursor-pointer"
                          >
                            添加自定义网关
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : activeCustomGateway && activeCustomGatewayMeta ? (
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Server className="w-4 h-4 text-amber-400 shrink-0" />
                      <h3 className="text-base font-bold text-zinc-100 truncate">
                        {activeCustomGateway.name}
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        {activeCustomGatewayMeta.label}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1">
                      {activeCustomGatewayMeta.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await requestConfirm({
                        title: '确认删除自定义网关',
                        message: `确定要删除自定义网关「${activeCustomGateway.name || activeCustomGateway.id}」吗？`,
                      });
                      if (!ok) return;
                      const gwId = activeCustomGateway.id;
                      setDraft((prev) => removeCustomGateway(prev, gwId));
                      setSelectedProvider('deepseek');
                    }}
                    className="px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>删除网关</span>
                  </button>
                </div>

                <div className="p-3.5 rounded-xl border border-amber-500/30 bg-zinc-950/70 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-amber-300 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Ultra 自定义网关（直连自有接口，不扣声望）</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        hasCustomGatewayCredentials(activeCustomGateway)
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      }`}
                    >
                      {hasCustomGatewayCredentials(activeCustomGateway) ? '已配置 Key' : '待填写 Key'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">网关名称</label>
                      <input
                        type="text"
                        value={activeCustomGateway.name}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            customGateways: (prev.customGateways ?? []).map((item) =>
                              item.id === activeCustomGateway.id
                                ? { ...item, name: e.target.value }
                                : item
                            ),
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">网关类型</label>
                      <select
                        value={activeCustomGateway.type}
                        onChange={(e) => {
                          const nextType = e.target.value as CustomGatewayType;
                          const prevMeta = getCustomGatewayTypeMeta(activeCustomGateway.type);
                          const nextMeta = getCustomGatewayTypeMeta(nextType);
                          setDraft((prev) => ({
                            ...prev,
                            customGateways: (prev.customGateways ?? []).map((item) =>
                              item.id === activeCustomGateway.id
                                ? {
                                    ...item,
                                    type: nextType,
                                    baseUrl:
                                      !item.baseUrl.trim() || item.baseUrl === prevMeta.defaultBaseUrl
                                        ? nextMeta.defaultBaseUrl
                                        : item.baseUrl,
                                    model:
                                      !item.model.trim() || item.model === prevMeta.defaultModel
                                        ? nextMeta.defaultModel
                                        : item.model,
                                  }
                                : item
                            ),
                          }));
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 text-xs"
                      >
                        {CUSTOM_GATEWAY_TYPE_CATALOG.map((item) => (
                          <option key={item.type} value={item.type}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {activeCustomGateway.type === 'volcengine_doubao' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">App ID</label>
                        <input
                          type="text"
                          value={activeCustomGateway.volcAppId ?? ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              customGateways: (prev.customGateways ?? []).map((item) =>
                                item.id === activeCustomGateway.id
                                  ? { ...item, volcAppId: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder="火山引擎 App ID"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">Access Token</label>
                        <div className="relative">
                          <input
                            type={showSecretKey ? 'text' : 'password'}
                            value={activeCustomGateway.volcAccessToken ?? ''}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                customGateways: (prev.customGateways ?? []).map((item) =>
                                  item.id === activeCustomGateway.id
                                    ? { ...item, volcAccessToken: e.target.value }
                                    : item
                                ),
                              }))
                            }
                            placeholder="火山引擎 Access Token"
                            className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecretKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                          >
                            {showSecretKey ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          API Base URL
                        </label>
                        <input
                          type="text"
                          value={activeCustomGateway.baseUrl}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              customGateways: (prev.customGateways ?? []).map((item) =>
                                item.id === activeCustomGateway.id
                                  ? { ...item, baseUrl: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder={activeCustomGatewayMeta.baseUrlPlaceholder}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] text-zinc-400 mb-1">API Key</label>
                          <div className="relative">
                            <input
                              type={showSecretKey ? 'text' : 'password'}
                              value={activeCustomGateway.apiKey}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  customGateways: (prev.customGateways ?? []).map((item) =>
                                    item.id === activeCustomGateway.id
                                      ? { ...item, apiKey: e.target.value }
                                      : item
                                  ),
                                }))
                              }
                              placeholder={activeCustomGatewayMeta.keyPlaceholder}
                              className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => setShowSecretKey((v) => !v)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                            >
                              {showSecretKey ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-400 mb-1">
                            默认模型 (Model)
                          </label>
                          <input
                            type="text"
                            value={activeCustomGateway.model}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                customGateways: (prev.customGateways ?? []).map((item) =>
                                  item.id === activeCustomGateway.id
                                    ? { ...item, model: e.target.value }
                                    : item
                                ),
                              }))
                            }
                            placeholder={activeCustomGatewayMeta.modelPlaceholder}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="text-[10px] text-amber-300/80">
                    密钥仅本地隔离保存于 ~/.tapwave/ai_config.json (0600 权限)，不上传声裁服务器。
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-zinc-200">
                      该自定义网关支持的功能项（可独立切换）
                    </span>
                    <span className="text-[11px] text-zinc-500">
                      共 {activeCustomGatewayMeta.supportedFeatures.length} 项能力
                    </span>
                  </div>
                  <div className="space-y-2">
                    {activeCustomGatewayMeta.supportedFeatures.map((fid) =>
                      renderFeatureToggleBadge(activeCustomGateway.id, fid)
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-zinc-100">{activeProviderMeta.name}</h3>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-800 text-zinc-300 border border-zinc-700">
                      {activeProviderMeta.vendor}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">{activeProviderMeta.description}</p>
                </div>

                {selectedProvider !== 'local_sensevoice' ? (
              <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/70 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {entitlements.allowByok && draft.byokEnabled
                        ? '已开启 Ultra BYOK（使用本地自有密钥直连，不扣声望）'
                        : '后端接口统一托管鉴权（按声望流量计费）'}
                    </span>
                  </span>
                  {activeBackendStatus && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        activeBackendStatus.enabled && activeBackendStatus.configured
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      }`}
                    >
                      {!activeBackendStatus.enabled
                        ? '后端已禁用'
                        : activeBackendStatus.configured
                          ? '后端已配置 Key'
                          : '后端待配置 Key'}
                    </span>
                  )}
                </div>

                {selectedProvider === 'deepseek' && (
                  <div className="space-y-1 text-xs">
                    <label className="text-[11px] text-zinc-400">首选模型 (Model)</label>
                    <input
                      type="text"
                      value={draft.providers.deepseek.model}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          providers: {
                            ...p.providers,
                            deepseek: { ...p.providers.deepseek, model: e.target.value },
                          },
                        }))
                      }
                      placeholder="deepseek-chat"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                    />
                  </div>
                )}

                {selectedProvider === 'gemini' && (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] text-zinc-400">Gemini 模型名称</label>
                      <span className="text-[10px] text-zinc-500">点选或输入模型 ID</span>
                    </div>
                    <input
                      type="text"
                      list="gemini-recommended-models"
                      value={draft.providers.gemini.model}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          providers: {
                            ...p.providers,
                            gemini: { ...p.providers.gemini, model: e.target.value },
                          },
                        }))
                      }
                      placeholder="例如 gemini-4-hydrogen / gemini-3.8-flash"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                    />
                    <datalist id="gemini-recommended-models">
                      {GEMINI_RECOMMENDED_MODELS.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                          {preset.tag ? ` (${preset.tag})` : ''} - {preset.description}
                        </option>
                      ))}
                    </datalist>
                    <div className="flex flex-wrap gap-1.5">
                      {GEMINI_RECOMMENDED_MODELS.map((preset) => {
                        const active = draft.providers.gemini.model.trim() === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            title={preset.description}
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                providers: {
                                  ...p.providers,
                                  gemini: { ...p.providers.gemini, model: preset.id },
                                },
                              }))
                            }
                            className={`px-2 py-1 rounded-md border text-[10px] transition flex items-center gap-1 cursor-pointer ${
                              active
                                ? 'border-blue-500/70 bg-blue-950/60 text-blue-200'
                                : 'border-zinc-700/80 bg-zinc-900 hover:bg-zinc-800 text-zinc-300'
                            }`}
                          >
                            <span className="font-mono">{preset.id}</span>
                            {preset.tag && (
                              <span
                                className={`px-1 py-0.2 rounded text-[9px] ${
                                  active
                                    ? 'bg-blue-500/20 text-blue-300'
                                    : preset.tag === '旧版兼容'
                                      ? 'bg-zinc-800 text-zinc-500'
                                      : 'bg-zinc-800 text-zinc-400'
                                }`}
                              >
                                {preset.tag}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {selectedProvider === 'openai' && (
                  <div className="space-y-1 text-xs">
                    <label className="text-[11px] text-zinc-400">模型名称 (Model)</label>
                    <input
                      type="text"
                      value={draft.providers.openai.model}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          providers: {
                            ...p.providers,
                            openai: { ...p.providers.openai, model: e.target.value },
                          },
                        }))
                      }
                      placeholder="gpt-4o-mini"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                    />
                  </div>
                )}

                {selectedProvider === 'volcengine_doubao' && (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[11px] text-zinc-400">
                      说话人分离模型版本 (SSD){' '}
                      {!entitlements.allowVolcengineAsr && (
                        <span className="text-amber-400 ml-1">(Pro+ 专属)</span>
                      )}
                    </span>
                    <select
                      value={draft.providers.volcengine_doubao.volcSsdVersion}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          providers: {
                            ...p.providers,
                            volcengine_doubao: {
                              ...p.providers.volcengine_doubao,
                              volcSsdVersion: e.target.value === '300' ? '300' : '200',
                            },
                          },
                        }))
                      }
                      className="px-2.5 py-1 rounded border border-zinc-700 bg-zinc-900 text-[11px] text-zinc-200"
                    >
                      <option value="200">豆包大模型 2.0 (推荐 · 180点/分)</option>
                      <option value="300">豆包大模型 3.0 (180点/分)</option>
                    </select>
                  </div>
                )}

                {selectedProvider === 'xfyun' && (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400">听写语种 / 方言 (IAT v2)</span>
                      <select
                        value={draft.providers.xfyun.accent}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            providers: {
                              ...p.providers,
                              xfyun: { ...p.providers.xfyun, accent: e.target.value },
                            },
                          }))
                        }
                        className="px-2.5 py-1 rounded border border-zinc-700 bg-zinc-900 text-[11px] text-zinc-200"
                      >
                        <option value="mandarin">中文普通话 (mandarin)</option>
                        <option value="cantonese">粤语 (cantonese)</option>
                        <option value="lmz">四川话 (lmz)</option>
                        <option value="en_us">英文 (en_us)</option>
                      </select>
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      已集成讯飞声纹模型 (s782b4996)，单文件导入时可自动按声纹区分说话人并拆轨（140点/分）。
                    </div>
                  </div>
                )}

                {/* Studio 专属 BYOK 密钥配置区 */}
                <div className="pt-2.5 mt-2 border-t border-zinc-800/80 space-y-2">
                  {entitlements.allowByok ? (
                    <>
                      <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                        <span className="font-semibold text-amber-300">
                          Ultra 专属：启用自带 API Key (BYOK，直连上游免扣声望)
                        </span>
                        <input
                          type="checkbox"
                          checked={Boolean(draft.byokEnabled)}
                          onChange={(e) =>
                            setDraft((p) => ({ ...p, byokEnabled: e.target.checked }))
                          }
                        />
                      </label>
                      {draft.byokEnabled && (
                        <div className="space-y-2 pt-1 text-xs">
                          {selectedProvider === 'deepseek' && (
                            <input
                              type="password"
                              value={draft.providers.deepseek.apiKey}
                              onChange={(e) =>
                                setDraft((p) => ({
                                  ...p,
                                  providers: {
                                    ...p.providers,
                                    deepseek: { ...p.providers.deepseek, apiKey: e.target.value },
                                  },
                                }))
                              }
                              placeholder="填写 DeepSeek API Key (sk-...)"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                            />
                          )}
                          {selectedProvider === 'gemini' && (
                            <input
                              type="password"
                              value={draft.providers.gemini.apiKey}
                              onChange={(e) =>
                                setDraft((p) => ({
                                  ...p,
                                  providers: {
                                    ...p.providers,
                                    gemini: { ...p.providers.gemini, apiKey: e.target.value },
                                  },
                                }))
                              }
                              placeholder="填写 Google Gemini API Key (AIza...)"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                            />
                          )}
                          {selectedProvider === 'openai' && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="password"
                                value={draft.providers.openai.apiKey}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    providers: {
                                      ...p.providers,
                                      openai: { ...p.providers.openai, apiKey: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="OpenAI / 兼容网关 API Key"
                                className="px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                              <input
                                type="text"
                                value={draft.providers.openai.baseUrl}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    providers: {
                                      ...p.providers,
                                      openai: { ...p.providers.openai, baseUrl: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="https://api.openai.com/v1"
                                className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                            </div>
                          )}
                          {selectedProvider === 'volcengine_doubao' && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="password"
                                value={draft.providers.volcengine_doubao.volcAppId}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    providers: {
                                      ...p.providers,
                                      volcengine_doubao: {
                                        ...p.providers.volcengine_doubao,
                                        volcAppId: e.target.value,
                                      },
                                    },
                                  }))
                                }
                                placeholder="火山引擎 App ID"
                                className="px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                              <input
                                type="password"
                                value={draft.providers.volcengine_doubao.volcAccessToken}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    providers: {
                                      ...p.providers,
                                      volcengine_doubao: {
                                        ...p.providers.volcengine_doubao,
                                        volcAccessToken: e.target.value,
                                      },
                                    },
                                  }))
                                }
                                placeholder="火山引擎 Access Token"
                                className="px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-zinc-950 text-zinc-100 font-mono text-[11px]"
                              />
                            </div>
                          )}
                          <div className="text-[10px] text-amber-300/80">
                            密钥仅本地隔离保存于 ~/.tapwave/ai_config.json (0600 权限)，不上传声裁服务器。
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-zinc-400">
                        🔒 仅 <span className="text-amber-300 font-semibold">Ultra 专业版</span> 开放自带 API Key (BYOK，直连官方免扣声望)
                      </span>
                      {onRequestUpgrade && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onRequestUpgrade('升级 Ultra 专业版即可开启自带 API Key (BYOK) 功能', 'plans');
                          }}
                          className="px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-semibold shrink-0 cursor-pointer"
                        >
                          升级 Ultra
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {!isModelAllowedByEntitlements(
                  entitlements,
                  selectedProvider,
                  selectedProvider === 'gemini'
                    ? draft.providers.gemini.model
                    : selectedProvider === 'openai'
                      ? draft.providers.openai.model
                      : draft.providers.deepseek.model
                ) && (
                  <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2">
                    <span>当前所选模型/服务商为 Pro+ 专属，Free 账号调用时将被拦截</span>
                    {onRequestUpgrade && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onRequestUpgrade('升级 Pro 创作版即可解锁全系旗舰大模型与火山豆包分轨', 'plans');
                        }}
                        className="px-2 py-0.5 rounded bg-amber-500 text-zinc-950 font-semibold shrink-0 cursor-pointer"
                      >
                        去升级
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <Cpu className="w-4 h-4" />
                    <span>纯本地离线计算，无需请求后端</span>
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    使用本机 SenseVoice INT8 + Silero VAD + CT-Punctuation 模型，音频数据零上传。
                  </p>
                </div>
                {onOpenDepGuide && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDepGuide();
                    }}
                    className="px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 text-xs font-semibold shrink-0 cursor-pointer transition"
                  >
                    检测 / 下载本地模型 →
                  </button>
                )}
              </div>
            )}

            {/* 该后端对应的功能项展示与切换 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-zinc-200">
                  该后端支持的功能项（可独立切换）
                </span>
                <span className="text-[11px] text-zinc-500">
                  共 {activeProviderMeta.supportedFeatures.length} 项能力
                </span>
              </div>
              <div className="space-y-2">
                {activeProviderMeta.supportedFeatures.map((fid) =>
                  renderFeatureToggleBadge(activeProviderMeta.id, fid)
                )}
              </div>
            </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setDraft(config)}
            className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 text-xs flex items-center gap-1 cursor-pointer transition"
            title="还原为当前已保存的配置"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>重置修改</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-300 text-xs cursor-pointer transition"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer transition"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存配置并应用'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
