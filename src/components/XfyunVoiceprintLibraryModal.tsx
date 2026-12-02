import React, { useEffect, useState } from 'react';
import { requestConfirm } from './ConfirmDialog';
import {
  Check,
  Fingerprint,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { SpeakerRole, SpeakerTrack } from '../types/podcast';
import { XfyunVoiceprintProfile } from '../engine/xfyunVoiceprintLibrary';
import type { SubscriptionTier } from '../engine/billingClient';

interface XfyunVoiceprintLibraryModalProps {
  open: boolean;
  profiles: XfyunVoiceprintProfile[];
  tracks: SpeakerTrack[];
  isLoggedIn: boolean;
  loading?: boolean;
  enrollingTrackId?: string | null;
  identifying?: boolean;
  maxVoiceprints?: number;
  tier?: SubscriptionTier;
  onRequestUpgrade?: (reason: string, tab?: 'plans' | 'wallet') => void;
  onClose: () => void;
  onRefresh: () => void;
  onRequestLogin?: () => void;
  onEnrollTrack: (trackId: string, existingProfileId?: string) => void;
  onIdentifyTracks: () => void;
  onUpdateProfile: (
    profileId: string,
    patch: { speakerName?: string; role?: SpeakerRole | string; notes?: string }
  ) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
}

const ROLE_LABELS: Record<string, string> = {
  host: '主持人',
  co_host: '常驻主播',
  guest: '飞行嘉宾',
};

export const XfyunVoiceprintLibraryModal: React.FC<XfyunVoiceprintLibraryModalProps> = ({
  open,
  profiles,
  tracks,
  isLoggedIn,
  loading = false,
  enrollingTrackId = null,
  identifying = false,
  maxVoiceprints,
  onRequestUpgrade,
  onClose,
  onRefresh,
  onRequestLogin,
  onEnrollTrack,
  onIdentifyTracks,
  onUpdateProfile,
  onDeleteProfile,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftRole, setDraftRole] = useState<string>('guest');
  const [draftNotes, setDraftNotes] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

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

  const nonRefTracks = tracks.filter((t) => !t.isRef && Boolean(t.filePath));

  const beginEdit = (p: XfyunVoiceprintProfile) => {
    setEditingId(p.id);
    setDraftName(p.speakerName);
    setDraftRole(p.role || 'guest');
    setDraftNotes(p.notes || '');
  };

  const commitEdit = async (profileId: string) => {
    const cleanName = draftName.trim();
    if (!cleanName) return;
    setBusyId(profileId);
    try {
      await onUpdateProfile(profileId, {
        speakerName: cleanName,
        role: draftRole,
        notes: draftNotes.trim(),
      });
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (profileId: string) => {
    const target = profiles.find((p) => p.id === profileId);
    const ok = await requestConfirm({
      title: '确认删除声纹特征',
      message: `确定要从云端声纹库删除「${target?.speakerName || profileId}」吗？该操作不可恢复。`,
    });
    if (!ok) return;
    setBusyId(profileId);
    try {
      await onDeleteProfile(profileId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl rounded-2xl border border-zinc-700/90 bg-zinc-900 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/95">
          <div className="flex items-center gap-2 min-w-0">
            <Fingerprint className="w-4 h-4 text-indigo-400 shrink-0" />
            <h2 className="text-sm font-semibold text-zinc-100 truncate">
              讯飞声纹发言人特征库
            </h2>
            <span className="text-[11px] text-zinc-400 hidden sm:inline">
              已保存 {profiles.length} 位 · 跨工程自动识人与单轨分角色复用
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isLoggedIn && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
                title="从云端同步已保存声纹库"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>同步</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {!isLoggedIn && (
            <div className="p-3.5 rounded-xl border border-amber-500/35 bg-amber-500/10 flex items-center justify-between gap-3 text-xs">
              <div className="text-amber-200 leading-relaxed">
                讯飞声纹特征库绑定在您的声裁云端账号下。请先登录后再提取、保存或跨工程匹配发言人声纹。
              </div>
              {onRequestLogin && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestLogin();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold shrink-0 cursor-pointer transition"
                >
                  去登录
                </button>
              )}
            </div>
          )}

          {/* 从当前工程音轨快速录入 / 一键识人 */}
          {nonRefTracks.length > 0 && (
            <div className="p-3.5 rounded-xl border border-indigo-500/30 bg-indigo-950/20 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-semibold text-indigo-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  <span>从当前工程音轨提取 / 匹配声纹</span>
                </div>
                {profiles.length > 0 && isLoggedIn && (
                  <button
                    type="button"
                    disabled={identifying}
                    onClick={onIdentifyTracks}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                  >
                    {identifying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    <span>{identifying ? '正在比对声纹...' : '用声纹库识别当前音轨'}</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {nonRefTracks.map((tr) => {
                  const matchedExisting = profiles.find(
                    (p) =>
                      p.id === tr.voiceprintProfileId ||
                      p.featureId === tr.voiceprintFeatureId ||
                      p.speakerName.trim() === tr.name.trim()
                  );
                  const isEnrolling = enrollingTrackId === tr.id;
                  return (
                    <div
                      key={tr.id}
                      className="px-2.5 py-2 rounded-lg border border-zinc-800 bg-zinc-950/75 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: tr.color }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-100 truncate">
                            {tr.name}
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {ROLE_LABELS[tr.role] || tr.role}
                            {matchedExisting
                              ? ` · 已存档 (${matchedExisting.speakerName})`
                              : ' · 尚未存档'}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!isLoggedIn || isEnrolling}
                        onClick={() => {
                          if (!matchedExisting && maxVoiceprints !== undefined) {
                            if (maxVoiceprints <= 0) {
                              onRequestUpgrade?.(
                                '「讯飞持久声纹库」为 Pro 创作版及以上专属功能，升级后可跨期保存发言人声纹',
                                'plans'
                              );
                              return;
                            }
                            if (profiles.length >= maxVoiceprints) {
                              onRequestUpgrade?.(
                                `当前套餐最多保存 ${maxVoiceprints} 条持久声纹，升级 Ultra 专业版可解锁无限声纹库`,
                                'plans'
                              );
                              return;
                            }
                          }
                          onEnrollTrack(tr.id, matchedExisting?.id);
                        }}
                        className="px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-indigo-600/80 border border-zinc-700 hover:border-indigo-500 text-[11px] text-zinc-100 font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition"
                      >
                        {isEnrolling ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Fingerprint className="w-3 h-3 text-indigo-400" />
                        )}
                        <span>
                          {isEnrolling
                            ? '提取中...'
                            : matchedExisting
                            ? '更新特征'
                            : '保存声纹'}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 已保存声纹发言人列表 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>已保存的发言人声纹档案</span>
              <span className="text-[11px] text-zinc-500">
                在讯飞「听写+声纹」单文件分轨或录制时将自动优先匹配
              </span>
            </div>

            {profiles.length === 0 ? (
              <div className="p-8 rounded-xl border border-dashed border-zinc-800 text-center space-y-1.5">
                <Fingerprint className="w-7 h-7 text-zinc-600 mx-auto" />
                <p className="text-xs text-zinc-400">
                  暂无已保存的讯飞声纹特征
                </p>
                <p className="text-[11px] text-zinc-500">
                  在左侧音轨栏点击「存声纹」或在上方音轨列表点击「保存声纹」，即可永久保留该发言人的声纹特征。
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {profiles.map((p) => {
                  const isEditing = editingId === p.id;
                  const isBusy = busyId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="p-3 rounded-xl border border-zinc-800 bg-zinc-950/80 space-y-2"
                    >
                      {isEditing ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={draftName}
                              onChange={(e) => setDraftName(e.target.value)}
                              placeholder="发言人姓名"
                              className="px-2.5 py-1.5 rounded-lg border border-indigo-500/60 bg-zinc-900 text-xs text-zinc-100 focus:outline-none"
                            />
                            <select
                              value={draftRole}
                              onChange={(e) => setDraftRole(e.target.value)}
                              className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs text-zinc-100 focus:outline-none"
                            >
                              <option value="host">主持人</option>
                              <option value="co_host">常驻主播</option>
                              <option value="guest">飞行嘉宾</option>
                            </select>
                            <input
                              type="text"
                              value={draftNotes}
                              onChange={(e) => setDraftNotes(e.target.value)}
                              placeholder="备注（可选）"
                              className="px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs text-zinc-100 focus:outline-none"
                            />
                          </div>
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300 cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !draftName.trim()}
                              onClick={() => void commitEdit(p.id)}
                              className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>保存</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-zinc-100">
                                <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span>{p.speakerName}</span>
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] text-indigo-300">
                                {ROLE_LABELS[p.role] || p.role}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-400">
                                {p.featureId}
                              </span>
                              {p.sampleDurationMs > 0 && (
                                <span className="text-[10px] text-zinc-500 font-mono">
                                  样本 {(p.sampleDurationMs / 1000).toFixed(1)}s
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-zinc-500 flex items-center gap-2 flex-wrap">
                              {p.sourceLabel && <span>来源：{p.sourceLabel}</span>}
                              {p.notes && <span>备注：{p.notes}</span>}
                              <span>
                                更新于 {new Date(p.updatedAt).toLocaleString()}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => beginEdit(p)}
                              title="编辑姓名、角色与备注"
                              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white cursor-pointer transition"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(p.id)}
                              title="从云端声纹库删除此特征"
                              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-400 cursor-pointer transition"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
