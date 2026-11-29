import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  createAdminAppRelease,
  deleteAdminAppRelease,
  fetchAdminAppReleases,
  updateAdminAppRelease,
} from '../api/client';
import { AppReleaseItem } from '../types/cloud';

interface AdminAppReleasesTabProps {
  token: string;
}

const EMPTY_FORM = {
  version: '',
  platform: 'macos-aarch64',
  channel: 'stable',
  downloadUrl: '',
  dmgUrl: '',
  sha256: '',
  fileSize: '',
  releaseNotes: '',
  isMandatory: false,
  isActive: true,
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export const AdminAppReleasesTab: React.FC<AdminAppReleasesTabProps> = ({ token }) => {
  const [items, setItems] = useState<AppReleaseItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAdminAppReleases(token);
      setItems(res.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载版本列表失败');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const handleImportManifest = () => {
    const raw = window.prompt('请粘贴打包脚本生成的 latest-manifest.json 内容：');
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      setForm((prev) => ({
        ...prev,
        version: typeof parsed.version === 'string' ? parsed.version : prev.version,
        platform: typeof parsed.platform === 'string' ? parsed.platform : prev.platform,
        channel: typeof parsed.channel === 'string' ? parsed.channel : prev.channel,
        downloadUrl: typeof parsed.downloadUrl === 'string' ? parsed.downloadUrl : prev.downloadUrl,
        dmgUrl: typeof parsed.dmgUrl === 'string' ? parsed.dmgUrl : prev.dmgUrl,
        sha256: typeof parsed.sha256 === 'string' ? parsed.sha256 : prev.sha256,
        fileSize:
          typeof parsed.fileSize === 'number' && parsed.fileSize > 0
            ? String(parsed.fileSize)
            : prev.fileSize,
        releaseNotes:
          typeof parsed.releaseNotes === 'string' ? parsed.releaseNotes : prev.releaseNotes,
        isMandatory:
          typeof parsed.isMandatory === 'boolean' ? parsed.isMandatory : prev.isMandatory,
      }));
      setMessage('已从 Manifest JSON 填充字段，请核对下载地址后提交');
    } catch {
      setError('JSON 格式解析失败，请确认粘贴的是有效的 latest-manifest.json');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const payload = {
        version: form.version.trim(),
        platform: form.platform,
        channel: form.channel,
        downloadUrl: form.downloadUrl.trim(),
        dmgUrl: form.dmgUrl.trim(),
        sha256: form.sha256.trim(),
        fileSize: Number(form.fileSize) || 0,
        releaseNotes: form.releaseNotes.trim(),
        isMandatory: form.isMandatory,
        isActive: form.isActive,
      };
      if (editingId) {
        await updateAdminAppRelease(token, editingId, payload);
        setMessage(`已更新版本 v${payload.version}`);
      } else {
        await createAdminAppRelease(token, payload);
        setMessage(`已发布新版本 v${payload.version}`);
      }
      setEditingId(null);
      setForm(EMPTY_FORM);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (item: AppReleaseItem) => {
    setEditingId(item.id);
    setForm({
      version: item.version,
      platform: item.platform,
      channel: item.channel,
      downloadUrl: item.downloadUrl,
      dmgUrl: item.dmgUrl || '',
      sha256: item.sha256 || '',
      fileSize: item.fileSize ? String(item.fileSize) : '',
      releaseNotes: item.releaseNotes || '',
      isMandatory: item.isMandatory,
      isActive: item.isActive,
    });
    setMessage('');
    setError('');
  };

  const handleToggleActive = async (item: AppReleaseItem) => {
    try {
      await updateAdminAppRelease(token, item.id, { isActive: !item.isActive });
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleDelete = async (item: AppReleaseItem) => {
    if (!window.confirm(`确定删除版本 v${item.version} (${item.platform}) 吗？`)) return;
    try {
      await deleteAdminAppRelease(token, item.id);
      if (editingId === item.id) {
        setEditingId(null);
        setForm(EMPTY_FORM);
      }
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Rocket className="w-5 h-5 text-indigo-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {editingId ? '编辑客户端版本' : '发布新客户端版本'}
              </h2>
              <p className="text-xs text-slate-500">
                桌面端启动及点击「检查更新」时将自动请求 <code>/api/app/latest</code>，支持应用内下载 ZIP 并自动替换重启
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleImportManifest}
              className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-medium hover:bg-indigo-100"
            >
              导入 latest-manifest.json
            </button>
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setForm(EMPTY_FORM);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 text-xs font-medium hover:bg-slate-50"
              >
                取消编辑
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="mb-4 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
            {error}
          </div>
        )}
        {message && (
          <div className="mb-4 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs">
            {message}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block text-slate-600 font-medium mb-1">版本号 (Semver) *</label>
            <input
              required
              value={form.version}
              onChange={(e) => setForm({ ...form, version: e.target.value })}
              placeholder="例如 3.1.1"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
            />
          </div>

          <div>
            <label className="block text-slate-600 font-medium mb-1">目标平台</label>
            <select
              value={form.platform}
              onChange={(e) => setForm({ ...form, platform: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white"
            >
              <option value="macos-aarch64">macOS Apple Silicon (aarch64)</option>
              <option value="macos-x86_64">macOS Intel (x86_64)</option>
              <option value="windows-x86_64">Windows x64</option>
              <option value="all">全平台通用 (all)</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-600 font-medium mb-1">发布通道</label>
            <select
              value={form.channel}
              onChange={(e) => setForm({ ...form, channel: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white"
            >
              <option value="stable">正式版 (stable)</option>
              <option value="beta">内测版 (beta)</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label className="block text-slate-600 font-medium mb-1">
              ZIP 自更新包直链 (downloadUrl) *
            </label>
            <input
              required
              type="url"
              value={form.downloadUrl}
              onChange={(e) => setForm({ ...form, downloadUrl: e.target.value })}
              placeholder="https://cdn.example.com/releases/声裁_3.1.1_macOS.zip"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
            />
          </div>

          <div>
            <label className="block text-slate-600 font-medium mb-1">
              可选 DMG 手动下载链接
            </label>
            <input
              type="url"
              value={form.dmgUrl}
              onChange={(e) => setForm({ ...form, dmgUrl: e.target.value })}
              placeholder="https://cdn.example.com/...dmg"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-slate-600 font-medium mb-1">
              ZIP SHA-256 校验值（建议填写，客户端下载后自动校验）
            </label>
            <input
              value={form.sha256}
              onChange={(e) => setForm({ ...form, sha256: e.target.value })}
              placeholder="64 位十六进制 SHA-256"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
            />
          </div>

          <div>
            <label className="block text-slate-600 font-medium mb-1">安装包大小 (Bytes)</label>
            <input
              type="number"
              min={0}
              value={form.fileSize}
              onChange={(e) => setForm({ ...form, fileSize: e.target.value })}
              placeholder="例如 52428800"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-slate-600 font-medium mb-1">更新日志 (Release Notes)</label>
            <textarea
              rows={3}
              value={form.releaseNotes}
              onChange={(e) => setForm({ ...form, releaseNotes: e.target.value })}
              placeholder="- 新增：客户端在线升级功能&#10;- 优化：多轨音频对齐性能"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
          </div>

          <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="flex items-center gap-6">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span className="text-slate-700 font-medium">立即启用对外检查</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.isMandatory}
                  onChange={(e) => setForm({ ...form, isMandatory: e.target.checked })}
                  className="rounded border-slate-300 text-rose-600"
                />
                <span className="text-rose-700 font-medium">标记为强制更新（客户端不可跳过）</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              <span>{saving ? '提交中...' : editingId ? '保存修改' : '发布版本'}</span>
            </button>
          </div>
        </form>
      </section>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold text-slate-900">历史版本列表 ({items.length})</h3>
          <button
            type="button"
            onClick={() => void loadList()}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">版本</th>
                <th className="py-2 px-3 font-medium">平台 / 通道</th>
                <th className="py-2 px-3 font-medium">大小 / SHA256</th>
                <th className="py-2 px-3 font-medium">状态</th>
                <th className="py-2 px-3 font-medium">发布时间</th>
                <th className="py-2 pl-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    暂无已发布的客户端版本
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3">
                      <div className="font-mono font-bold text-slate-900 flex items-center gap-1.5">
                        <span>v{item.version}</span>
                        {item.isMandatory && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-medium">
                            <ShieldAlert className="w-3 h-3" />
                            强制
                          </span>
                        )}
                      </div>
                      {item.releaseNotes && (
                        <div className="text-[11px] text-slate-500 line-clamp-1 max-w-xs mt-0.5">
                          {item.releaseNotes}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-mono text-slate-700">{item.platform}</div>
                      <div className="text-[11px] text-slate-400">{item.channel}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="text-slate-700">{formatBytes(item.fileSize)}</div>
                      <div className="font-mono text-[10px] text-slate-400 truncate max-w-[140px]" title={item.sha256}>
                        {item.sha256 ? `${item.sha256.slice(0, 12)}...` : '未配置 SHA256'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(item)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          item.isActive
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                        }`}
                      >
                        {item.isActive ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            <span>已生效</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3 h-3" />
                            <span>已下线</span>
                          </>
                        )}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 font-mono text-[11px]">
                      {item.publishedAt ? item.publishedAt.slice(0, 16).replace('T', ' ') : '-'}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <a
                          href={item.downloadUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="测试下载"
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-indigo-600"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleEdit(item)}
                          title="编辑"
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-indigo-600"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(item)}
                          title="删除"
                          className="p-1.5 rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
