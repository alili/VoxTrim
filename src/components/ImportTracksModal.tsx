import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cloud,
  Cpu,
  FileAudio,
  FileJson,
  FileText,
  Fingerprint,
  FolderOpen,
  GripVertical,
  KeyRound,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { AsrProvider, AuxAudioSlot, PodcastProjectState } from '../types/podcast';
import { formatMmSs } from '../engine/timelineEngine';
import { reorderItems, resolveTrackDisplayFileName } from '../engine/trackOrder';
import {
  checkSidecarCapabilities,
  isTauriRuntime,
  SidecarCapabilitiesDto,
} from '../engine/tauriBridge';
import { getCloudBaseUrl } from '../engine/cloudSyncClient';
import { UserEntitlements } from '../engine/billingClient';

interface ImportTracksModalProps {
  open: boolean;
  state: PodcastProjectState;
  entitlements?: UserEntitlements;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onClose: () => void;
  onUpdateState: (updater: (prev: PodcastProjectState) => PodcastProjectState) => void;
  onDeleteTrack?: (trackId: string) => void;
  onPickNativeAudioFiles: () => void;
  onPickBrowserAudioFiles: (files: FileList) => void;
  onOpenProjectFile: () => void;
  onImportBgm: (slot: AuxAudioSlot) => void;
  onOpenSubtitleCorrection?: () => void;
  onRetranscribe?: () => void;
  onOpenDepGuide?: () => void;
  savedVoiceprintCount?: number;
  onOpenVoiceprintLibrary?: () => void;
}

export const ImportTracksModal: React.FC<ImportTracksModalProps> = ({
  open,
  state,
  onClose,
  onUpdateState,
  onDeleteTrack,
  onPickNativeAudioFiles,
  onPickBrowserAudioFiles,
  onOpenProjectFile,
  onImportBgm,
  onOpenSubtitleCorrection,
  onRetranscribe,
  onOpenDepGuide,
  savedVoiceprintCount = 0,
  onOpenVoiceprintLibrary,
}) => {
  const [capabilities, setCapabilities] = useState<SidecarCapabilitiesDto | null>(null);
  const [dragTrackIndex, setDragTrackIndex] = useState<number | null>(null);
  const [dragOverTrackIndex, setDragOverTrackIndex] = useState<number | null>(null);

  const handleMoveTrack = (fromIndex: number, toIndex: number) => {
    onUpdateState((prev) => {
      const nextTracks = reorderItems(prev.tracks, fromIndex, toIndex);
      if (nextTracks === prev.tracks) return prev;
      return { ...prev, tracks: nextTracks };
    });
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void checkSidecarCapabilities().then((caps) => {
      if (!cancelled && caps) {
        setCapabilities(caps);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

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

  const asrConfig = state.asrConfig ?? {
    provider: 'local_sensevoice' as AsrProvider,
    apiKey: '',
    baseUrl: 'https://api.deepseek.com',
    model: '',
    fallbackToLocal: true,
    volcSsdVersion: '200' as const,
    enableSingleFileSpeakerSep: true,
    cloudProxyUrl: getCloudBaseUrl(),
  };
  const retranscribeDisabled = false;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl rounded-2xl border border-zinc-700 bg-zinc-900 shadow-2xl flex flex-col max-h-[86vh] overflow-hidden"
      >
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-zinc-800 shrink-0">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              导入音频与 AI 识别配置
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer transition"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {/* 快捷导入音频 / 工程 / 字幕矫正 */}
          <div
            className={`grid gap-2.5 text-xs ${
              state.tracks.length > 0 && onOpenSubtitleCorrection
                ? 'grid-cols-3'
                : 'grid-cols-2'
            }`}
          >
            {isTauriRuntime() ? (
              <button
                onClick={() => {
                  onClose();
                  onPickNativeAudioFiles();
                }}
                className="py-2.5 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <FolderOpen className="w-4 h-4 shrink-0" />
                <span>选择本地多轨音频</span>
              </button>
            ) : (
              <label className="py-2.5 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center justify-center gap-2 cursor-pointer transition">
                <FolderOpen className="w-4 h-4 shrink-0" />
                <span>选择本地多轨音频</span>
                <input
                  type="file"
                  multiple
                  accept="audio/*,.wav,.mp3,.m4a,.flac,.aac,.ogg,.mp4"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      const list = e.target.files;
                      onClose();
                      onPickBrowserAudioFiles(list);
                    }
                  }}
                  className="hidden"
                />
              </label>
            )}

            <button
              onClick={() => {
                onClose();
                onOpenProjectFile();
              }}
              className="py-2.5 px-3.5 rounded-xl border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <FileJson className="w-4 h-4 text-amber-400 shrink-0" />
              <span>打开已有工程 (.podcraft)</span>
            </button>

            {state.tracks.length > 0 && onOpenSubtitleCorrection && (
              <button
                onClick={() => {
                  onClose();
                  onOpenSubtitleCorrection();
                }}
                className="py-2.5 px-3.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>导入字幕智能矫正</span>
              </button>
            )}
          </div>

          {state.tracks.length > 0 && (
            <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-950 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-zinc-200">
                  <FileAudio className="w-3.5 h-3.5 text-blue-400" />
                  <span>已导入文件与音轨顺序 ({state.tracks.length})</span>
                </div>
                {state.tracks.length > 1 && (
                  <span className="text-[11px] text-zinc-500">
                    拖拽或点击箭头调整音轨显示顺序
                  </span>
                )}
              </div>

              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                {state.tracks.map((tr, idx) => {
                  const displayFile = resolveTrackDisplayFileName(
                    tr.sourceFilePath || tr.filePath,
                    tr.sourceFileName || tr.name
                  );
                  const canReorder = state.tracks.length > 1;
                  const isDragOver = dragOverTrackIndex === idx && dragTrackIndex !== idx;
                  return (
                    <div
                      key={tr.id}
                      draggable={canReorder}
                      onDragStart={(e) => {
                        if (!canReorder) return;
                        setDragTrackIndex(idx);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', tr.id);
                      }}
                      onDragOver={(e) => {
                        if (dragTrackIndex === null) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverTrackIndex !== idx) {
                          setDragOverTrackIndex(idx);
                        }
                      }}
                      onDrop={(e) => {
                        if (dragTrackIndex === null) return;
                        e.preventDefault();
                        handleMoveTrack(dragTrackIndex, idx);
                        setDragTrackIndex(null);
                        setDragOverTrackIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragTrackIndex(null);
                        setDragOverTrackIndex(null);
                      }}
                      className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 transition ${
                        isDragOver
                          ? 'border-blue-400 ring-1 ring-blue-400/50 bg-blue-500/10'
                          : 'border-zinc-800 bg-zinc-900/90'
                      } ${dragTrackIndex === idx ? 'opacity-50' : ''}`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        {canReorder && (
                          <span
                            title="拖拽调整顺序"
                            className="text-zinc-500 hover:text-zinc-300 cursor-grab active:cursor-grabbing shrink-0"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-zinc-500 w-4 shrink-0">
                          {idx + 1}.
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: tr.color }}
                        />
                        <span className="font-semibold text-zinc-100 truncate max-w-[120px]">
                          {tr.name}
                        </span>
                        <span className="text-zinc-500 shrink-0">·</span>
                        <span
                          title={tr.sourceFilePath || tr.filePath || displayFile}
                          className="font-mono text-[11px] text-zinc-400 truncate"
                        >
                          {displayFile}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {tr.durationMs ? (
                          <span className="font-mono text-[11px] text-zinc-500 mr-1">
                            {formatMmSs(tr.durationMs / 1000)}
                          </span>
                        ) : null}
                        {canReorder && (
                          <>
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveTrack(idx, idx - 1)}
                              title="上移"
                              className="p-1 rounded bg-zinc-800 text-zinc-300 hover:bg-zinc-700 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === state.tracks.length - 1}
                              onClick={() => handleMoveTrack(idx, idx + 1)}
                              title="下移"
                              className="p-1 rounded bg-zinc-800 text-zinc-300 hover:bg-zinc-700 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        {onDeleteTrack && (
                          <button
                            type="button"
                            onClick={() => onDeleteTrack(tr.id)}
                            title="删除该文件与音轨（不删磁盘原文件）"
                            className="p-1 rounded bg-zinc-800 text-zinc-400 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer transition"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

        {/* 语音识别 (ASR) 引擎配置 */}
        <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-950 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <Cloud className="w-3.5 h-3.5 text-cyan-400" />
              <span>语音识别引擎（本地 SenseVoice / 火山引擎豆包分角色 / DeepSeek）</span>
            </div>
            {state.tracks.length > 0 && onRetranscribe && (
              <button
                type="button"
                disabled={retranscribeDisabled}
                onClick={() => {
                  onClose();
                  onRetranscribe();
                }}
                title={
                  retranscribeDisabled
                    ? '请先填写对应引擎密钥或开启自动回退'
                    : '使用当前所选引擎重新识别已导入音轨并生成逐字时间戳'
                }
                className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold inline-flex items-center gap-1 cursor-pointer transition text-[11px]"
              >
                <RefreshCw className="w-3 h-3" />
                <span>立即用当前引擎重识别</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                onUpdateState((p) => ({
                  ...p,
                  asrConfig: {
                    ...(p.asrConfig ?? asrConfig),
                    provider: 'local_sensevoice',
                  },
                }))
              }
              className={`p-2.5 rounded-lg border text-left space-y-0.5 cursor-pointer transition ${
                asrConfig.provider === 'local_sensevoice'
                  ? 'border-emerald-500 bg-emerald-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="font-semibold flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>本地 SenseVoice</span>
                </div>
                {capabilities && !capabilities.engines?.sense_voice_int8 && onOpenDepGuide && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDepGuide();
                    }}
                    className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:bg-amber-500/30 transition cursor-pointer"
                  >
                    未检测到模型 · 点击下载
                  </button>
                )}
              </div>
              <p className="text-[11px] text-zinc-400 leading-snug">
                Apple Silicon 本地神经网络 + Silero VAD，零网络延迟、免费离线。
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateState((p) => ({
                  ...p,
                  asrConfig: {
                    ...(p.asrConfig ?? asrConfig),
                    provider: 'volcengine_doubao',
                    volcSsdVersion: p.asrConfig?.volcSsdVersion ?? '200',
                    enableSingleFileSpeakerSep:
                      p.asrConfig?.enableSingleFileSpeakerSep ?? true,
                  },
                }))
              }
              className={`p-2.5 rounded-lg border text-left space-y-0.5 cursor-pointer transition ${
                asrConfig.provider === 'volcengine_doubao'
                  ? 'border-amber-500 bg-amber-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>豆包语音 (单文件分角色)</span>
              </div>
              <p className="text-[11px] text-zinc-400 leading-snug">
                火山引擎 AUC + SSD 说话人分离，单个混音文件自动拆分为多角色音轨。
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateState((p) => ({
                  ...p,
                  asrConfig: {
                    ...(p.asrConfig ?? asrConfig),
                    provider: 'xfyun',
                    xfyunAccent: p.asrConfig?.xfyunAccent ?? 'mandarin',
                    enableSingleFileSpeakerSep:
                      p.asrConfig?.enableSingleFileSpeakerSep ?? true,
                  },
                }))
              }
              className={`p-2.5 rounded-lg border text-left space-y-0.5 cursor-pointer transition ${
                asrConfig.provider === 'xfyun'
                  ? 'border-indigo-500 bg-indigo-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>讯飞听写 + 声纹</span>
              </div>
              <p className="text-[11px] text-zinc-400 leading-snug">
                科大讯飞流式听写 (IAT v2) + 声纹说话人分离，后端统一托管鉴权。
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateState((p) => ({
                  ...p,
                  asrConfig: {
                    ...(p.asrConfig ?? asrConfig),
                    provider: 'deepseek',
                    baseUrl:
                      (p.asrConfig?.baseUrl ?? '').trim() || 'https://api.deepseek.com',
                  },
                }))
              }
              className={`p-2.5 rounded-lg border text-left space-y-0.5 cursor-pointer transition ${
                asrConfig.provider === 'deepseek'
                  ? 'border-cyan-500 bg-cyan-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>DeepSeek ASR</span>
              </div>
              <p className="text-[11px] text-zinc-400 leading-snug">
                调用 /v1/tools/asr，智能分段并发转写并回贴波形包络切点。
              </p>
            </button>
          </div>

          {asrConfig.provider === 'volcengine_doubao' && (
            <div className="p-2.5 rounded-lg border border-amber-500/30 bg-zinc-900/90 space-y-2.5">
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {capabilities?.volcEnvConfigured
                    ? '已就绪：将使用服务端托管凭据进行单文件分角色识别（不支持客户端自定义 Key）'
                    : '豆包语音鉴权由后端接口统一托管（若后端未配置则可开启下方回退本地模型）'}
                </span>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] text-zinc-300">说话人分离模型版本 (SSD)</div>
                <select
                  value={asrConfig.volcSsdVersion ?? '200'}
                  onChange={(e) =>
                    onUpdateState((p) => ({
                      ...p,
                      asrConfig: {
                        ...(p.asrConfig ?? asrConfig),
                        volcSsdVersion: e.target.value as '200' | '300',
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-700 bg-zinc-950 text-zinc-100 focus:outline-none"
                >
                  <option value="200">200 - 标准对话版 (2-5人对谈推荐)</option>
                  <option value="300">300 - 会议多人版 (多人/插话推荐)</option>
                </select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] pt-1">
                <label className="inline-flex items-center gap-1.5 text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.enableSingleFileSpeakerSep ?? true}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          enableSingleFileSpeakerSep: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>单文件自动拆分为多角色独立音轨 (20ms 无损互补淡化)</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.fallbackToLocal}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          fallbackToLocal: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>API 异常时回退本地模型 + 声学分角色</span>
                </label>
              </div>
            </div>
          )}

          {asrConfig.provider === 'xfyun' && (
            <div className="p-2.5 rounded-lg border border-indigo-500/30 bg-zinc-900/90 space-y-2.5">
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  科大讯飞语音听写 (IAT v2) 与声纹识别 (s782b4996) 由后端接口统一托管鉴权
                </span>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] text-zinc-300">听写语种 / 方言</div>
                <select
                  value={asrConfig.xfyunAccent ?? 'mandarin'}
                  onChange={(e) =>
                    onUpdateState((p) => ({
                      ...p,
                      asrConfig: {
                        ...(p.asrConfig ?? asrConfig),
                        xfyunAccent: e.target.value,
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-700 bg-zinc-950 text-zinc-100 focus:outline-none"
                >
                  <option value="mandarin">中文普通话 (mandarin)</option>
                  <option value="cantonese">粤语 (cantonese)</option>
                  <option value="lmz">四川话 (lmz)</option>
                  <option value="en_us">英文 (en_us)</option>
                </select>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] pt-1">
                <label className="inline-flex items-center gap-1.5 text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.enableSingleFileSpeakerSep ?? true}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          enableSingleFileSpeakerSep: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>单文件自动启用讯飞声纹分角色拆轨</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.fallbackToLocal}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          fallbackToLocal: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>API 异常时回退本地模型</span>
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/80 text-[11px]">
                <label className="inline-flex items-center gap-1.5 text-indigo-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.useSavedXfyunVoiceprints ?? true}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          useSavedXfyunVoiceprints: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>
                    优先复用已保存的讯飞声纹库自动识人（当前 {savedVoiceprintCount} 位）
                  </span>
                </label>
                {onOpenVoiceprintLibrary && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenVoiceprintLibrary();
                    }}
                    className="px-2 py-0.5 rounded bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 transition"
                  >
                    <Fingerprint className="w-3 h-3" />
                    <span>管理声纹库</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {asrConfig.provider === 'deepseek' && (
            <div className="p-2.5 rounded-lg border border-cyan-500/30 bg-zinc-900/90 space-y-2">
              <div className="text-[11px] text-cyan-200/90">
                DeepSeek 云端 ASR 统一通过后端接口（{getCloudBaseUrl()}）托管密钥并转发请求。
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={asrConfig.fallbackToLocal}
                    onChange={(e) =>
                      onUpdateState((p) => ({
                        ...p,
                        asrConfig: {
                          ...(p.asrConfig ?? asrConfig),
                          fallbackToLocal: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>后端请求失败时自动回退本地 SenseVoice 识别</span>
                </label>
                <span className="text-zinc-500">
                  自动遵守单段 ≤55s / &lt;8 MiB 切分限制
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 云端大模型后端选择 */}
        <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-950 space-y-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-zinc-200">
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
            <span>云端大模型分析后端（统一由后端接口密钥请求）</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center">
            <select
              value={state.llmConfig.provider}
              onChange={(e) => {
                const nextProvider = e.target.value as 'gemini' | 'openai' | 'deepseek' | 'anthropic';
                onUpdateState((p) => {
                  const nextBaseUrl =
                    nextProvider === 'deepseek'
                      ? 'https://api.deepseek.com/v1'
                      : nextProvider === 'openai'
                      ? p.llmConfig.baseUrl === 'https://api.deepseek.com/v1' || !p.llmConfig.baseUrl
                        ? 'https://api.openai.com/v1'
                        : p.llmConfig.baseUrl
                      : p.llmConfig.baseUrl;
                  const nextModel =
                    nextProvider === 'deepseek'
                      ? 'deepseek-chat'
                      : nextProvider === 'gemini'
                      ? 'gemini-2.5-flash'
                      : p.llmConfig.model === 'deepseek-chat' ||
                        p.llmConfig.model.startsWith('gemini-')
                      ? 'gpt-4o-mini'
                      : p.llmConfig.model;
                  return {
                    ...p,
                    llmConfig: {
                      ...p.llmConfig,
                      provider: nextProvider,
                      apiKey: '',
                      baseUrl: nextBaseUrl,
                      model: nextModel,
                      cloudProxyUrl: getCloudBaseUrl(),
                      preferCloudProxy: true,
                    },
                  };
                });
              }}
              className="px-2 py-1.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-100"
            >
              <option value="gemini">Google Gemini（后端代理）</option>
              <option value="deepseek">DeepSeek（后端代理）</option>
              <option value="openai">OpenAI / 兼容（后端代理）</option>
            </select>
            <div className="sm:col-span-2 px-2.5 py-1.5 rounded border border-zinc-800 bg-zinc-900/70 text-[11px] text-zinc-400">
              当前仅支持切换不同后端，所有请求统一使用后端接口密钥（不支持客户端自定义 Key）
            </div>
          </div>
        </div>
        </div>

        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-zinc-400">
            AI 识别引擎与大模型参数修改实时生效，确认后即可关闭弹窗
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-sm"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>确认并关闭</span>
          </button>
        </div>
      </div>
    </div>
  );
};
