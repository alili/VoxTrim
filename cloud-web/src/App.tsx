import React, { useEffect, useState } from 'react';
import { ArrowRight, FileText, ShieldCheck, Waves } from 'lucide-react';
import { ShareReviewPage } from './components/ShareReviewPage';
import { AdminConsolePage } from './components/AdminConsolePage';
import { AdminUserDetailPage } from './components/AdminUserDetailPage';

function parseRoute(
  pathname: string
): { page: 'home' | 'share' | 'admin' | 'adminUserDetail'; shareId?: string; userId?: string } {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/admin') {
    return { page: 'admin' };
  }
  const adminUserMatch = clean.match(/^\/admin\/users\/([^/]+)$/);
  if (adminUserMatch) {
    return { page: 'adminUserDetail', userId: decodeURIComponent(adminUserMatch[1]) };
  }
  const shareMatch = clean.match(/^\/s\/([a-zA-Z0-9_-]+)$/);
  if (shareMatch) {
    return { page: 'share', shareId: shareMatch[1] };
  }
  return { page: 'home' };
}

export function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  const [shareInput, setShareInput] = useState('');

  useEffect(() => {
    const onPopState = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (to: string) => {
    window.history.pushState({}, '', to);
    setRoute(parseRoute(to));
  };

  if (route.page === 'share' && route.shareId) {
    return (
      <ShareReviewPage
        shareId={route.shareId}
        onNavigateHome={() => navigate('/cloud')}
      />
    );
  }

  if (route.page === 'admin') {
    return <AdminConsolePage onNavigateHome={() => navigate('/cloud')} />;
  }

  if (route.page === 'adminUserDetail' && route.userId) {
    return (
      <AdminUserDetailPage
        userId={route.userId}
        onNavigateAdmin={() => navigate('/admin')}
      />
    );
  }

  const handleOpenShare = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = shareInput.trim();
    if (!raw) return;
    const match = raw.match(/\/s\/([a-zA-Z0-9_-]+)/);
    const id = match ? match[1] : raw;
    navigate(`/s/${id}`);
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-indigo-50/40 flex flex-col">
      <header className="px-6 py-4 max-w-5xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
            <Waves className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900">声裁云端</div>
            <div className="text-[11px] text-slate-500">Cloudflare Pages + D1 协同工作台</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <a
            href="/"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900 shadow-2xs"
          >
            声裁官网
          </a>
          <button
            onClick={() => navigate('/admin')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700 shadow-2xs"
          >
            <ShieldCheck className="w-4 h-4 text-indigo-600" />
            管理员控制台
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-3xl w-full grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col justify-between">
            <div>
              <div className="w-10 h-10 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center mb-4">
                <FileText className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-bold text-slate-900 mb-2">打开共享文稿并批注</h2>
              <p className="text-xs text-slate-500 leading-relaxed mb-5">
                输入剪辑师在声裁桌面端「文稿模式」生成的分享码或完整链接，即可在线阅读逐字稿、添加删减/纠错备注，并实时同步回剪辑端。
              </p>
            </div>

            <form onSubmit={handleOpenShare} className="space-y-2.5">
              <input
                type="text"
                value={shareInput}
                onChange={(e) => setShareInput(e.target.value)}
                placeholder="输入分享码 (如 tw-a1b2c3) 或链接"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 flex items-center justify-center gap-1.5"
              >
                进入文稿审阅
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col justify-between">
            <div>
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mb-4">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-bold text-slate-900 mb-2">AI 成本统计控制台</h2>
              <p className="text-xs text-slate-500 leading-relaxed mb-5">
                管理员登录后可统一查看所有桌面端发出的 DeepSeek、Gemini、OpenAI、火山豆包 AI 请求明细、Token 与音频时长消耗，以及按天/按模块的费用统计。
              </p>
            </div>

            <button
              onClick={() => navigate('/admin')}
              className="w-full py-2.5 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold hover:bg-indigo-100 flex items-center justify-center gap-1.5"
            >
              登录管理员控制台
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export default App;
