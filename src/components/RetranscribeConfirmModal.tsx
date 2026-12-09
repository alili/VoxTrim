import React, { useState, useEffect } from 'react';
import {
  X,
  Cpu,
  RefreshCw,
  Sparkles,
  KeyRound,
  Layers,
  ShieldCheck,
  AlertCircle,
  HelpCircle,
  Coins,
  Star,
  Trash2,
} from 'lucide-react';
import {
  AsrConfig,
  AsrProvider,
  PodcastProjectState,
  SpeakerTrack,
} from '../types/podcast';
import {
  canUseModuleFeature,
  DEFAULT_FREE_ENTITLEMENTS,
  estimateLocalFeaturePoints,
  UserEntitlements,
} from '../engine/billingClient';
import { buildPodAudioUrl } from '../data/emptyProject';
import { isTauriRuntime } from '../engine/tauriBridge';

interface RetranscribeConfirmModalProps {
  open: boolean;
  state: PodcastProjectState;
  mode?: 'retranscribe' | 'import';
  walletBalancePoints?: number | null;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  pendingTrackNames?: string[];
  pendingTrackPaths?: string[];
  pendingBrowserFiles?: File[];
  onClose: () => void;
  onRemovePendingTrack?: (index: number) => void;
  onConfirm: (selectedAsrConfig: AsrConfig) => void;
}

export const RetranscribeConfirmModal: React.FC<RetranscribeConfirmModalProps> = ({
  open,
  state,
  mode = 'retranscribe',
  walletBalancePoints = null,
  entitlements = DEFAULT_FREE_ENTITLEMENTS,
  onRequestUpgrade,
  pendingTrackNames,
  pendingTrackPaths,
  pendingBrowserFiles,
  onClose,
  onRemovePendingTrack,
  onConfirm,
}) => {
  const currentConfig: AsrConfig = state.asrConfig ?? {
    provider: 'local_sensevoice',
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    model: '',
    fallbackToLocal: true,
    volcSsdVersion: '200',
    enableSingleFileSpeakerSep: true,
  };

  const [provider, setProvider] = useState<AsrProvider>(currentConfig.provider);
  const [apiKey, setApiKey] = useState(currentConfig.apiKey || '');
  const [baseUrl, setBaseUrl] = useState(currentConfig.baseUrl || 'https://api.deepseek.com');
  const [fallbackToLocal, setFallbackToLocal] = useState(currentConfig.fallbackToLocal ?? true);
  const [volcApiKey, setVolcApiKey] = useState(currentConfig.volcApiKey || '');
  const [volcAccessKeyId, setVolcAccessKeyId] = useState(currentConfig.volcAccessKeyId || '');
  const [volcSecretAccessKey, setVolcSecretAccessKey] = useState(currentConfig.volcSecretAccessKey || '');
  const [volcAppId, setVolcAppId] = useState(currentConfig.volcAppId || '');
  const [volcAccessToken, setVolcAccessToken] = useState(currentConfig.volcAccessToken || '');
  const [volcSsdVersion, setVolcSsdVersion] = useState<'200' | '300'>(currentConfig.volcSsdVersion ?? '200');
  const [enableSingleFileSpeakerSep, setEnableSingleFileSpeakerSep] = useState<boolean>(
    currentConfig.enableSingleFileSpeakerSep ?? true
  );
  const [maxSpeakers, setMaxSpeakers] = useState<number>(currentConfig.maxSpeakers ?? 0);
  const [mergedTrackAsr, setMergedTrackAsr] = useState<boolean>(currentConfig.mergedTrackAsr ?? false);
  const [designatedMixTrackIndex, setDesignatedMixTrackIndex] = useState<number | null>(null);
  const [probedDurationSec, setProbedDurationSec] = useState<number | null>(null);
  const [probedMaxDurationSec, setProbedMaxDurationSec] = useState<number | null>(null);
  const [probedTrackDurationsSec, setProbedTrackDurationsSec] = useState<number[]>([]);

  useEffect(() => {
    if (open) {
      const cfg = state.asrConfig ?? currentConfig;
      setProvider(cfg.provider);
      setApiKey(cfg.apiKey || '');
      setBaseUrl(cfg.baseUrl || 'https://api.deepseek.com');
      setFallbackToLocal(cfg.fallbackToLocal ?? true);
      setVolcApiKey(cfg.volcApiKey || '');
      setVolcAccessKeyId(cfg.volcAccessKeyId || '');
      setVolcSecretAccessKey(cfg.volcSecretAccessKey || '');
      setVolcAppId(cfg.volcAppId || '');
      setVolcAccessToken(cfg.volcAccessToken || '');
      setVolcSsdVersion(cfg.volcSsdVersion ?? '200');
      setEnableSingleFileSpeakerSep(cfg.enableSingleFileSpeakerSep ?? true);
      setMaxSpeakers(cfg.maxSpeakers ?? 0);
      setMergedTrackAsr(cfg.mergedTrackAsr ?? false);
      setDesignatedMixTrackIndex(null);
    }
  }, [open, state.asrConfig]);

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

  useEffect(() => {
    if (!open || mode !== 'import') {
      setProbedDurationSec(null);
      setProbedMaxDurationSec(null);
      setProbedTrackDurationsSec([]);
      return;
    }
    let cancelled = false;
    const urls: Array<{ url: string; revoke: boolean }> = [];
    if (pendingBrowserFiles && pendingBrowserFiles.length > 0) {
      for (const f of pendingBrowserFiles) {
        urls.push({ url: URL.createObjectURL(f), revoke: true });
      }
    } else if (pendingTrackPaths && pendingTrackPaths.length > 0) {
      const tauri = isTauriRuntime();
      for (const p of pendingTrackPaths) {
        const url = buildPodAudioUrl(p, tauri);
        if (url) urls.push({ url, revoke: false });
      }
    }
    if (urls.length === 0) return;

    const probeOne = (item: { url: string; revoke: boolean }) =>
      new Promise<number>((resolve) => {
        const audio = new Audio();
        let done = false;
        const finish = (sec: number) => {
          if (done) return;
          done = true;
          audio.src = '';
          if (item.revoke) URL.revokeObjectURL(item.url);
          resolve(Number.isFinite(sec) && sec > 0 ? sec : 0);
        };
        const timer = window.setTimeout(() => finish(0), 1500);
        audio.onloadedmetadata = () => {
          window.clearTimeout(timer);
          finish(audio.duration || 0);
        };
        audio.onerror = () => {
          window.clearTimeout(timer);
          finish(0);
        };
        audio.preload = 'metadata';
        audio.src = item.url;
      });

    void Promise.all(urls.map(probeOne)).then((secs) => {
      if (cancelled) return;
      const sum = secs.reduce((a, b) => a + b, 0);
      const maxSec = secs.reduce((m, s) => Math.max(m, s), 0);
      setProbedTrackDurationsSec(secs);
      setProbedDurationSec(sum > 0 ? sum : null);
      setProbedMaxDurationSec(maxSec > 0 ? maxSec : null);
    });

    return () => {
      cancelled = true;
    };
  }, [open, mode, pendingBrowserFiles, pendingTrackPaths]);

  if (!open) return null;

  const isImportMode = mode === 'import';
  const validTracks = state.tracks.filter((t) => Boolean(t.filePath));
  const displayTrackNames = isImportMode
    ? pendingTrackNames ?? []
    : validTracks.map((t) => t.name);
  const existingDurationSec = validTracks.reduce(
    (sum, t) => sum + Math.max(0, Number(t.durationMs || 0)) / 1000,
    0
  );
  const existingMaxDurationSec = validTracks.reduce(
    (m, t) => Math.max(m, Math.max(0, Number(t.durationMs || 0)) / 1000),
    0
  );
  const knownDurationSec = isImportMode
    ? probedDurationSec
    : existingDurationSec > 0
      ? existingDurationSec
      : null;
  const knownMaxDurationSec = isImportMode
    ? probedMaxDurationSec
    : existingMaxDurationSec > 0
      ? existingMaxDurationSec
      : null;
  const trackCount = Math.max(1, displayTrackNames.length);
  const canMergedAsr = trackCount >= 2;
  const hasDesignatedMix =
    isImportMode &&
    canMergedAsr &&
    designatedMixTrackIndex !== null &&
    designatedMixTrackIndex >= 0 &&
    designatedMixTrackIndex < displayTrackNames.length;
  const canUseMergedTrackAsr = canUseModuleFeature(entitlements, 'merged_track_asr');
  const effectiveMergedAsr = canUseMergedTrackAsr && canMergedAsr && (mergedTrackAsr || hasDesignatedMix);
  const designatedMixDurationSec =
    hasDesignatedMix &&
    designatedMixTrackIndex !== null &&
    probedTrackDurationsSec[designatedMixTrackIndex] > 0
      ? probedTrackDurationsSec[designatedMixTrackIndex]
      : null;
  const effectiveDurationSec = effectiveMergedAsr
    ? designatedMixDurationSec ??
      (knownMaxDurationSec && knownMaxDurationSec > 0 ? knownMaxDurationSec : knownDurationSec)
    : knownDurationSec;
  const isSingleTrackSep = trackCount === 1 && enableSingleFileSpeakerSep;
  const billingFeature = isSingleTrackSep ? 'speaker_separation' : 'asr_transcribe';
  const rawPerTrackPoints =
    provider === 'local_sensevoice'
      ? 0
      : knownDurationSec && knownDurationSec > 0
        ? estimateLocalFeaturePoints({
            feature: billingFeature,
            provider,
            audioDurationSec: knownDurationSec,
          })
        : null;
  const selectedEstimatedPoints =
    provider === 'local_sensevoice'
      ? 0
      : effectiveDurationSec && effectiveDurationSec > 0
        ? estimateLocalFeaturePoints({
            feature: billingFeature,
            provider,
            audioDurationSec: effectiveDurationSec,
          })
        : null;
  const providerQualityMap: Record<
    AsrProvider,
    { stars: string; tag: string; summary: string }
  > = {
    local_sensevoice: {
      stars: '★★★★☆',
      tag: '离线·隐私极速',
      summary: '字准度良好、毫秒级本地推理；复杂多人重叠或生僻专业术语略弱于云端旗舰大模型。',
    },
    volcengine_doubao: {
      stars: '★★★★★',
      tag: '旗舰字准·SSD分角色',
      summary: '中文口语、中英混杂与标点断句综合表现最佳，单文件说话人分离精度高，推荐用于正式成片。',
    },
    deepseek: {
      stars: '★★★★☆',
      tag: '长上下文·语义连贯',
      summary: '长段独白与逻辑密集访谈语义纠偏能力强；无内置声纹分角色，多轨建议独立分轨导入。',
    },
    xfyun: {
      stars: '★★★★★',
      tag: '稳健听写·声纹库匹配',
      summary: '中文口语与常见方言稳健，支持持久化声纹精准识别固定主播/嘉宾，适合系列节目。',
    },
  };
  const selectedQuality = providerQualityMap[provider];
  const durationLabel =
    knownDurationSec && knownDurationSec > 0
      ? `音频总长 ${(knownDurationSec / 60).toFixed(1)} 分钟`
      : null;

  const handleStart = () => {
    const nextConfig: AsrConfig = {
      ...currentConfig,
      provider,
      apiKey: apiKey.trim(),
      baseUrl: baseUrl.trim(),
      fallbackToLocal,
      volcApiKey: volcApiKey.trim(),
      volcAccessKeyId: volcAccessKeyId.trim(),
      volcSecretAccessKey: volcSecretAccessKey.trim(),
      volcAppId: volcAppId.trim(),
      volcAccessToken: volcAccessToken.trim(),
      volcSsdVersion,
      enableSingleFileSpeakerSep,
      maxSpeakers: enableSingleFileSpeakerSep && maxSpeakers > 0 ? maxSpeakers : 0,
      mergedTrackAsr: effectiveMergedAsr,
      designatedMixTrackIndex: hasDesignatedMix ? designatedMixTrackIndex : null,
    };
    onConfirm(nextConfig);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl border border-zinc-700/90 bg-zinc-900 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
      >
        {/* 顶部标题栏 */}
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-zinc-800 shrink-0 bg-zinc-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
              <RefreshCw className="w-4 h-4 text-indigo-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-100">
                {isImportMode ? '选择音轨识别模型' : '指定模型重新识别语音'}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {isImportMode
                  ? '在开始导入与识别前，请选择本次使用的语音识别 (ASR) 模型'
                  : '选择神经网络 ASR 引擎，确认后开始重新转写与对齐时间戳'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 弹窗主体内容 */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0 text-xs">
          {/* 音轨信息提示卡（文件分行显示） */}
          <div className="p-3 rounded-xl bg-zinc-950/70 border border-zinc-800/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-zinc-400 shrink-0" />
                <span className="text-zinc-300">
                  {isImportMode ? '待导入并识别音轨：' : '待识别音轨：'}
                  <strong className="text-zinc-100">{displayTrackNames.length}</strong> 条轨道
                  {durationLabel && (
                    <span className="text-zinc-500 ml-1.5 text-[11px]">({durationLabel})</span>
                  )}
                </span>
              </div>
              <span className="text-[11px] text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20 shrink-0">
                音频无损保留
              </span>
            </div>
            {displayTrackNames.length > 0 && (
              <ul className="space-y-1 pl-6 max-h-28 overflow-y-auto border-t border-zinc-800/70 pt-2">
                {displayTrackNames.map((name, idx) => {
                  const isMix = isImportMode && canMergedAsr && designatedMixTrackIndex === idx;
                  return (
                    <li
                      key={`${name}-${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px] text-zinc-300"
                      title={name}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] font-mono text-zinc-500 w-4 shrink-0">
                          {idx + 1}.
                        </span>
                        <span className={`truncate ${isMix ? 'text-amber-300 font-medium' : ''}`}>
                          {name}
                        </span>
                      </div>
                      {isImportMode && canMergedAsr && (
                        <button
                          type="button"
                          onClick={() => {
                            setDesignatedMixTrackIndex((prev) => (prev === idx ? null : idx));
                          }}
                          className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 transition cursor-pointer ${
                            isMix
                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-200 font-medium'
                              : 'bg-zinc-900 border-zinc-700/80 text-zinc-400 hover:text-zinc-200 hover:border-zinc-600'
                          }`}
                        >
                          {isMix ? '已设为合并轨 (仅识别/对齐)' : '设为合并轨'}
                        </button>
                      )}
                      {isImportMode && onRemovePendingTrack && (
                        <button
                          type="button"
                          onClick={() => {
                            setDesignatedMixTrackIndex((prev) => {
                              if (prev === null) return null;
                              if (prev === idx) return null;
                              return prev > idx ? prev - 1 : prev;
                            });
                            onRemovePendingTrack(idx);
                          }}
                          title="从待导入列表中移除该文件"
                          className="p-0.5 rounded text-zinc-500 hover:text-rose-300 hover:bg-rose-500/15 shrink-0 transition cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {trackCount === 1 && (
              <div className="space-y-2 pt-2 border-t border-zinc-800/70">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={enableSingleFileSpeakerSep}
                    onChange={(e) => setEnableSingleFileSpeakerSep(e.target.checked)}
                    className="mt-0.5 rounded border-zinc-600 bg-zinc-900 text-indigo-500 focus:ring-indigo-500/40"
                  />
                  <div className="space-y-0.5 text-[11px]">
                    <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
                      <span>启用单文件说话人分离</span>
                      <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-normal text-indigo-300">
                        {enableSingleFileSpeakerSep ? '自动拆分角色音轨' : '单轨直接识别'}
                      </span>
                    </div>
                    <div className="text-zinc-400 leading-snug">
                      {enableSingleFileSpeakerSep
                        ? '识别后自动按说话人聚类拆分为多条独立角色音轨，便于分别调音与剪辑。'
                        : '保持单条音轨直接识别文字，可节省云端说话人分离费用。'}
                    </div>
                  </div>
                </label>

                {enableSingleFileSpeakerSep && (
                  <div className="pl-6 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="text-zinc-300">
                      <span>发言人上限：</span>
                      <span className="text-zinc-500">超出上限的次要发言人将自动归并到最匹配的优先角色</span>
                    </div>
                    <select
                      value={maxSpeakers}
                      onChange={(e) => setMaxSpeakers(Number(e.target.value) || 0)}
                      className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-100 text-[11px] focus:outline-none focus:border-indigo-500 cursor-pointer"
                    >
                      <option value={0}>不限（自动检测）</option>
                      <option value={2}>最多 2 位发言人</option>
                      <option value={3}>最多 3 位发言人</option>
                      <option value={4}>最多 4 位发言人</option>
                      <option value={5}>最多 5 位发言人</option>
                      <option value={6}>最多 6 位发言人</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {canMergedAsr && (
              <label
                className={`flex items-start gap-2.5 pt-2 border-t border-zinc-800/70 select-none ${
                  hasDesignatedMix ? 'opacity-90' : 'cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  checked={effectiveMergedAsr}
                  disabled={hasDesignatedMix}
                  onChange={(e) => {
                    if (e.target.checked && !canUseMergedTrackAsr) {
                      onRequestUpgrade?.(
                        '「多轨合轨省算力识别」为 Pro 创作版及以上专属功能，升级后可合并多轨执行一次识别以节省点数',
                        'plans'
                      );
                      return;
                    }
                    setMergedTrackAsr(e.target.checked);
                  }}
                  className="mt-0.5 rounded border-zinc-600 bg-zinc-900 text-indigo-500 focus:ring-indigo-500/40 disabled:opacity-60"
                />
                <div className="space-y-0.5 text-[11px]">
                  <div className="font-semibold text-zinc-200 flex items-center gap-1.5 flex-wrap">
                    <span>
                      {hasDesignatedMix
                        ? '使用指定合并轨识别（自动启用）'
                        : '合轨识别语音（节约识别算力）'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-normal text-emerald-300">
                      可省约 {Math.round(((trackCount - 1) / trackCount) * 100)}% 算力
                    </span>
                  </div>
                  <div className="text-zinc-400 leading-snug">
                    {hasDesignatedMix && designatedMixTrackIndex !== null
                      ? `仅使用「${displayTrackNames[designatedMixTrackIndex]}」进行 1 次文字识别与对齐，该轨不会出现在剪辑泳道中；重叠发言片段将自动切片精确识别。`
                      : `默认每个音轨为独立发言人；开启后将 ${trackCount} 条音轨混音合轨执行 1 次识别，再按声学能量归属各轨，并对重叠发言切片精确复核。`}
                  </div>
                </div>
              </label>
            )}
          </div>

          {/* 模型引擎选择（三选一） */}
          <div className="space-y-2">
            <div className="font-semibold text-zinc-200 flex items-center justify-between">
              <span>选择 ASR 语音识别模型</span>
              <span className="text-[11px] text-zinc-500 font-normal">点击切换不同识别模型</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {/* 本地 SenseVoice */}
              <button
                type="button"
                onClick={() => setProvider('local_sensevoice')}
                className={`p-3 rounded-xl border text-left space-y-1.5 transition cursor-pointer ${
                  provider === 'local_sensevoice'
                    ? 'border-emerald-500/80 bg-emerald-500/10 shadow-xs ring-1 ring-emerald-500/40'
                    : 'border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 text-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-bold text-zinc-100">
                    <Cpu className="w-3.5 h-3.5 text-emerald-400" />
                    <span>本地 SenseVoice</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono">
                    本地离线
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-emerald-300/90">
                  <span>{providerQualityMap.local_sensevoice.stars}</span>
                  <span className="text-zinc-500">·</span>
                  <span>{providerQualityMap.local_sensevoice.tag}</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  阿里开源多语言端到端模型，Silero VAD 高精度切片，免 API Key、隐私安全。
                </p>
              </button>

              {/* 火山引擎豆包语音 */}
              <button
                type="button"
                onClick={() => setProvider('volcengine_doubao')}
                className={`p-3 rounded-xl border text-left space-y-1.5 transition cursor-pointer ${
                  provider === 'volcengine_doubao'
                    ? 'border-indigo-500/80 bg-indigo-500/10 shadow-xs ring-1 ring-indigo-500/40'
                    : 'border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 text-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 font-bold text-zinc-100">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    <span>火山引擎豆包</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-mono">
                    云端精转
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-indigo-300/90">
                  <span>{providerQualityMap.volcengine_doubao.stars}</span>
                  <span className="text-zinc-500">·</span>
                  <span>{providerQualityMap.volcengine_doubao.tag}</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  字节跳动高精语音大模型，支持单文件/多设备音轨说话人角色分离 (SSD)，超高字准度。
                </p>
              </button>

              {/* DeepSeek 语音转写 */}
              <button
                type="button"
                onClick={() => setProvider('deepseek')}
                className={`p-3 rounded-xl border text-left space-y-1.5 transition cursor-pointer ${
                  provider === 'deepseek'
                    ? 'border-cyan-500/80 bg-cyan-500/10 shadow-xs ring-1 ring-cyan-500/40'
                    : 'border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 text-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 font-bold text-zinc-100">
                    <KeyRound className="w-3.5 h-3.5 text-cyan-400" />
                    <span>DeepSeek ASR</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-mono">
                    云端转写
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-cyan-300/90">
                  <span>{providerQualityMap.deepseek.stars}</span>
                  <span className="text-zinc-500">·</span>
                  <span>{providerQualityMap.deepseek.tag}</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  基于 DeepSeek 语音 API (/v1/tools/asr)，深度结合语境理解，适合长段对话演讲。
                </p>
              </button>

              {/* 科大讯飞听写 + 声纹 */}
              <button
                type="button"
                onClick={() => setProvider('xfyun')}
                className={`p-3 rounded-xl border text-left space-y-1.5 transition cursor-pointer ${
                  provider === 'xfyun'
                    ? 'border-amber-500/80 bg-amber-500/10 shadow-xs ring-1 ring-amber-500/40'
                    : 'border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 text-zinc-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 font-bold text-zinc-100">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>科大讯飞</span>
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono">
                    声纹听写
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-amber-300/90">
                  <span>{providerQualityMap.xfyun.stars}</span>
                  <span className="text-zinc-500">·</span>
                  <span>{providerQualityMap.xfyun.tag}</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  讯飞实时语音听写与持久化声纹识别，支持单文件多说话人匹配与中文口语高精转写。
                </p>
              </button>
            </div>

            {/* 当前剩余声望、该方案预估声望与质量评价汇总条 */}
            <div className="p-3 rounded-xl border border-zinc-700/80 bg-zinc-950/80 grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                  <Coins className="w-3.5 h-3.5" />
                  <span>声望余额与方案预估</span>
                </div>
                <div className="space-y-1 text-zinc-200">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400">当前剩余声望：</span>
                    {typeof walletBalancePoints === 'number' ? (
                      <span className="font-mono font-semibold text-amber-300">
                        {walletBalancePoints.toLocaleString()} 声望
                      </span>
                    ) : (
                      <span className="text-zinc-500">未登录 / 暂未获取</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400">该方案预估声望：</span>
                    {selectedEstimatedPoints === 0 ? (
                      <span className="font-mono font-semibold text-emerald-300">
                        0 声望（本地离线）
                      </span>
                    ) : selectedEstimatedPoints !== null ? (
                      <span
                        className={`font-mono font-semibold ${
                          typeof walletBalancePoints === 'number' &&
                          selectedEstimatedPoints > walletBalancePoints
                            ? 'text-rose-400'
                            : 'text-zinc-100'
                        }`}
                      >
                        约 {selectedEstimatedPoints.toLocaleString()} 声望
                        {effectiveMergedAsr &&
                          rawPerTrackPoints !== null &&
                          rawPerTrackPoints > selectedEstimatedPoints && (
                            <span className="text-[10px] font-sans font-normal text-emerald-300 ml-1">
                              （合轨省 {(rawPerTrackPoints - selectedEstimatedPoints).toLocaleString()}）
                            </span>
                          )}
                      </span>
                    ) : (
                      <span className="text-zinc-400">待读取时长后计算</span>
                    )}
                  </div>
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-cyan-300">
                  <Star className="w-3.5 h-3.5" />
                  <span>质量评价：{selectedQuality.stars}</span>
                  <span className="text-[10px] font-normal text-cyan-400/80">[{selectedQuality.tag}]</span>
                </div>
                <div className="text-zinc-400 leading-relaxed">{selectedQuality.summary}</div>
              </div>
            </div>
          </div>

          {/* 操作提示 */}
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-2 text-amber-200/90">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold text-amber-300">操作提示</div>
              <div className="text-[11px] text-amber-200/70 leading-relaxed">
                {isImportMode
                  ? '确认后将自动对齐并识别各音轨文稿；原音频文件完整保留，识别过程中可随时中断。'
                  : '重新识别将根据所选模型生成全新的时间戳对齐结果并刷新文稿。原工程中的音频文件均完整保留，若识别中途需要中断，可随时点击进度框上的「停止识别」按钮。'}
              </div>
            </div>
          </div>
        </div>

        {/* 底部确认操作按钮 */}
        <div className="px-5 py-3 border-t border-zinc-800 flex items-center justify-between bg-zinc-900/90 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-700 transition cursor-pointer text-xs"
          >
            取消
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleStart}
              className="px-5 py-1.5 rounded-lg font-bold text-xs bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg transition cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isImportMode ? '确认并开始导入识别' : '确认开始重新识别'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
