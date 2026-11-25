import React, { useMemo } from 'react';
import {
  ChevronRight,
  ClipboardList,
  FileJson,
  FolderPlus,
  History,
  MessageSquare,
  Mic,
  Plus,
  Presentation,
  Radio,
  Rocket,
  Save,
  Scissors,
  Sparkles,
  Users,
} from 'lucide-react';
import { formatRecentTime, RecentProjectItem } from '../engine/recentProjects';
import { getPlansForShow, loadPlanningStudioState } from '../engine/planningStore';
import { loadRecentLiveSessions, useLiveSession } from '../engine/liveSessionStore';
import { formatLiveMmSs } from '../engine/liveMinutesExporter';
import type { PlanningNavTab } from './PlanningWorkspace';

export type RecordingScenarioMode = 'dialogue' | 'chat' | 'listen';

interface WelcomeScreenProps {
  recentProjects: RecentProjectItem[];
  onOpenPlanning: (
    tab?: PlanningNavTab,
    options?: { showId?: string; openCreateShow?: boolean }
  ) => void;
  onOpenRecordingMode: (scenario: RecordingScenarioMode) => void;
  onOpenRecordingHome: () => void;
  onImportAudioFiles: () => void;
  onOpenProjectFile: () => void;
  onOpenProjectFilePath: (filePath: string) => void;
  onClearRecentProjects: () => void;
  onOpenImportModal: () => void;
  onOpenPublish: () => void;
  onDropFiles: (files: FileList) => void;
}

const RECORDING_MODE_OPTIONS: Array<{
  id: RecordingScenarioMode;
  title: string;
  badge: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  cardCls: string;
  iconCls: string;
  badgeCls: string;
}> = [
  {
    id: 'dialogue',
    title: '播客模式',
    badge: '分轨 + .podcraft',
    description: '多人深度对谈，硬件分轨录音与防串音，停录自动保存工程与 SRT',
    icon: Mic,
    cardCls:
      'border-rose-500/30 bg-rose-950/20 hover:border-rose-400/60 hover:bg-rose-950/35',
    iconCls: 'bg-rose-500/15 border-rose-500/35 text-rose-400',
    badgeCls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
  {
    id: 'chat',
    title: '聊天模式',
    badge: '自由 / 固定人数',
    description: '自由闲聊与会议脑暴，预设参与人、实时收集信息并评估四维动态',
    icon: MessageSquare,
    cardCls:
      'border-cyan-500/30 bg-cyan-950/20 hover:border-cyan-400/60 hover:bg-cyan-950/35',
    iconCls: 'bg-cyan-500/15 border-cyan-500/35 text-cyan-400',
    badgeCls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  {
    id: 'listen',
    title: '演讲模式',
    badge: 'PPT 提词 + 导图',
    description: '导入 .pptx 或大纲，语音自动跟随提词器、实时总结与思维导图',
    icon: Presentation,
    cardCls:
      'border-purple-500/30 bg-purple-950/20 hover:border-purple-400/60 hover:bg-purple-950/35',
    iconCls: 'bg-purple-500/15 border-purple-500/35 text-purple-400',
    badgeCls: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  },
];

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  recentProjects,
  onOpenPlanning,
  onOpenRecordingMode,
  onOpenRecordingHome,
  onImportAudioFiles,
  onOpenProjectFile,
  onOpenProjectFilePath,
  onClearRecentProjects,
  onOpenImportModal,
  onOpenPublish,
  onDropFiles,
}) => {
  const liveSnap = useLiveSession();
  const isLiveActive = liveSnap.phase === 'recording' || liveSnap.phase === 'paused';

  const planningSummary = useMemo(() => {
    const st = loadPlanningStudioState();
    const shows = [...(st.shows || [])]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .map((show) => ({
        show,
        planCount: getPlansForShow(st, show.id).length,
        episodeCount: show.pastEpisodes.length,
      }));
    return {
      shows,
      planCount: st.plans.length,
      peopleCount: st.people.length,
    };
  }, []);

  const recentLiveCount = useMemo(() => loadRecentLiveSessions().length, []);

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const dropped = e.dataTransfer.files;
        if (dropped && dropped.length > 0) {
          onDropFiles(dropped);
        }
      }}
      className="flex-1 min-w-0 h-full min-h-0 overflow-y-auto flex items-start justify-center p-5 lg:p-8 bg-zinc-950"
    >
      <div className="w-full max-w-6xl my-auto space-y-6">
        {/* 顶部品牌头 */}
        <div className="text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/30 text-blue-400 flex items-center justify-center mx-auto shadow-lg shadow-blue-950/30">
            <img src="/icon.svg" alt="声裁" className="w-7 h-7 rounded-lg" />
          </div>
          <h1 className="text-xl lg:text-2xl font-bold text-zinc-100 tracking-tight">
            欢迎使用 声裁
          </h1>
          <p className="text-xs text-zinc-400 max-w-2xl mx-auto leading-relaxed">
            从选题筹备、现场录制到多轨精剪与发布的全流程播客工作台；支持直接拖放音频或{' '}
            <code className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200">.podcraft</code>{' '}
            工程文件到此处立即开剪。
          </p>
        </div>

        {/* 核心三模块：做计划 / 录音频 / 剪节目 */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
          {/* 01 · 做计划 */}
          <section className="rounded-3xl border border-indigo-500/30 bg-gradient-to-b from-indigo-950/25 via-zinc-900/75 to-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xl">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/35 text-indigo-300 flex items-center justify-center shrink-0">
                    <ClipboardList className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                        01
                      </span>
                      <h2 className="text-base font-bold text-zinc-100">做计划</h2>
                    </div>
                    <p className="text-[11.5px] text-zinc-400 mt-0.5">
                      新节目建档、RSS 复盘与嘉宾采访大纲
                    </p>
                  </div>
                </div>
              </div>

              {/* 新节目入口 */}
              <button
                type="button"
                onClick={() => onOpenPlanning('plan', { openCreateShow: true })}
                className="w-full p-4 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-left space-y-1.5 shadow-lg shadow-indigo-950/40 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between font-semibold text-sm">
                  <span className="flex items-center gap-2">
                    <Plus className="w-4 h-4" />
                    <span>新节目</span>
                  </span>
                  <ChevronRight className="w-4 h-4 opacity-80 group-hover:translate-x-0.5 transition" />
                </div>
                <p className="text-xs text-indigo-100/85 leading-snug">
                  从零注册一档新播客，或导入已有 RSS 订阅源并 AI 策划选题
                </p>
              </button>

              {/* 已注册节目列表 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold text-zinc-300 flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-indigo-400" />
                    <span>已注册节目</span>
                    <span className="px-1.5 py-0.2 rounded-full bg-zinc-800 text-zinc-400 font-mono text-[10px]">
                      {planningSummary.shows.length}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenPlanning('people')}
                    className="text-[11px] text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer transition"
                  >
                    <Users className="w-3 h-3" />
                    <span>嘉宾库 ({planningSummary.peopleCount})</span>
                  </button>
                </div>

                {planningSummary.shows.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 text-center text-[11px] text-zinc-500 leading-relaxed">
                    暂无已注册节目，点击上方「新节目」开始创建或导入 RSS
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                    {planningSummary.shows.map(({ show, planCount, episodeCount }) => (
                      <button
                        key={show.id}
                        type="button"
                        onClick={() => onOpenPlanning('plan', { showId: show.id })}
                        className="w-full px-3 py-2 rounded-xl border border-zinc-800 bg-zinc-950/65 hover:border-indigo-500/50 hover:bg-zinc-900 text-left flex items-center justify-between gap-2.5 transition cursor-pointer group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {show.coverUrl ? (
                            <img
                              src={show.coverUrl}
                              alt={show.title}
                              className="w-8 h-8 rounded-lg object-cover border border-zinc-700 shrink-0"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 flex items-center justify-center shrink-0">
                              <Radio className="w-4 h-4" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-semibold text-zinc-100 group-hover:text-white truncate">
                                {show.title}
                              </span>
                              <span
                                className={`px-1.5 py-0.2 rounded text-[9px] font-medium shrink-0 border ${
                                  show.source === 'rss'
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                    : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                }`}
                              >
                                {show.source === 'rss' ? 'RSS' : '自建'}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                              {planCount} 份规划
                              {episodeCount > 0 ? ` · ${episodeCount} 期往期` : ''}
                            </div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-800/80 text-[11px] text-zinc-500 flex items-center justify-between">
              <span>筹备完成后可直连发布台同步 Shownotes</span>
              <span className="font-mono text-zinc-400">PLAN</span>
            </div>
          </section>

          {/* 02 · 录音频（三种模式） */}
          <section className="rounded-3xl border border-rose-500/35 bg-gradient-to-b from-rose-950/25 via-zinc-900/75 to-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xl">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-400 flex items-center justify-center shrink-0">
                    <Mic className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                        02
                      </span>
                      <h2 className="text-base font-bold text-zinc-100">录音频</h2>
                    </div>
                    <p className="text-[11.5px] text-zinc-400 mt-0.5">
                      三种录制模式 · 实时转写与 AI 现场助手
                    </p>
                  </div>
                </div>

                {isLiveActive && (
                  <button
                    type="button"
                    onClick={onOpenRecordingHome}
                    className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/45 text-[11px] font-mono text-rose-300 hover:bg-rose-500/30 flex items-center gap-1 cursor-pointer shrink-0"
                    title="点击返回正在进行的录制现场"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                    <span>{formatLiveMmSs(liveSnap.elapsedMs)}</span>
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {RECORDING_MODE_OPTIONS.map((mode) => {
                  const Icon = mode.icon;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => onOpenRecordingMode(mode.id)}
                      className={`w-full p-3 rounded-2xl border text-left transition cursor-pointer group ${mode.cardCls}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${mode.iconCls}`}
                          >
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-zinc-100 group-hover:text-white">
                                {mode.title}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${mode.badgeCls}`}
                              >
                                {mode.badge}
                              </span>
                            </div>
                            <p className="text-[11px] text-zinc-300/85 leading-snug">
                              {mode.description}
                            </p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-zinc-200 group-hover:translate-x-0.5 transition shrink-0 mt-1" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-[11px]">
              <button
                type="button"
                onClick={onOpenRecordingHome}
                className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <History className="w-3.5 h-3.5 text-rose-400" />
                <span>
                  {recentLiveCount > 0
                    ? `进入录制页 / 历史报告 (${recentLiveCount})`
                    : '进入录制页 / 打开已有报告'}
                </span>
              </button>
              <span className="font-mono text-zinc-500">REC · 3 MODES</span>
            </div>
          </section>

          {/* 03 · 剪节目 */}
          <section className="rounded-3xl border border-blue-500/30 bg-gradient-to-b from-blue-950/25 via-zinc-900/75 to-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xl">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/35 text-blue-400 flex items-center justify-center shrink-0">
                    <Scissors className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                        03
                      </span>
                      <h2 className="text-base font-bold text-zinc-100">剪节目</h2>
                    </div>
                    <p className="text-[11.5px] text-zinc-400 mt-0.5">
                      多轨对齐、文字精剪、片头片尾与导出发布
                    </p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onImportAudioFiles}
                className="w-full p-4 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white text-left space-y-1.5 shadow-lg shadow-blue-950/40 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between font-semibold text-sm">
                  <span className="flex items-center gap-2">
                    <FolderPlus className="w-4 h-4" />
                    <span>导入多轨播客音频</span>
                  </span>
                  <ChevronRight className="w-4 h-4 opacity-80 group-hover:translate-x-0.5 transition" />
                </div>
                <p className="text-xs text-blue-100/85 leading-snug">
                  支持 WAV / MP3 / M4A / FLAC 多选导入，流式提取波形峰值、响度与停顿胶囊
                </p>
              </button>

              <button
                type="button"
                onClick={onOpenProjectFile}
                className="w-full p-3.5 rounded-2xl border border-zinc-700/90 bg-zinc-800/75 hover:bg-zinc-800 text-zinc-100 text-left space-y-1 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between font-semibold text-xs">
                  <span className="flex items-center gap-2">
                    <FileJson className="w-4 h-4 text-amber-400" />
                    <span>打开已有工程 (.podcraft)</span>
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">⌘O</span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">
                  完整恢复音轨对齐、逐字修改、波纹剪切记录、片头高光篮与专属词库
                </p>
              </button>

              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={onOpenImportModal}
                  className="w-full px-3.5 py-2 rounded-xl border border-zinc-800 bg-zinc-950/60 hover:border-blue-500/45 hover:bg-zinc-900 text-left flex items-center justify-between gap-2 transition cursor-pointer group"
                >
                  <span className="flex items-center gap-2 text-xs text-zinc-300 group-hover:text-white">
                    <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span>导入前预设：录制模式 / 识别后端 / BGM</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={onOpenPublish}
                  className="w-full px-3.5 py-2 rounded-xl border border-zinc-800 bg-zinc-950/60 hover:border-amber-500/45 hover:bg-zinc-900 text-left flex items-center justify-between gap-2 transition cursor-pointer group"
                >
                  <span className="flex items-center gap-2 text-xs text-zinc-300 group-hover:text-white">
                    <Rocket className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>发布工作台：Shownotes & wav.pub</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 shrink-0" />
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-zinc-800/80 text-[11px] text-zinc-500 flex items-center justify-between">
              <span>支持拖拽音频或工程文件到本页任意位置</span>
              <span className="font-mono text-zinc-400">EDIT</span>
            </div>
          </section>
        </div>

        {/* 近期编辑工程 */}
        {recentProjects.length > 0 && (
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/55 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs px-0.5">
              <span className="flex items-center gap-1.5 font-medium text-zinc-300">
                <History className="w-3.5 h-3.5 text-blue-400" />
                <span>近期编辑工程</span>
              </span>
              <button
                type="button"
                onClick={onClearRecentProjects}
                className="text-[11px] text-zinc-500 hover:text-zinc-300 hover:underline cursor-pointer"
              >
                清空记录
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-0.5">
              {recentProjects.slice(0, 6).map((proj) => (
                <div
                  key={proj.filePath}
                  onClick={() => onOpenProjectFilePath(proj.filePath)}
                  className="group flex items-center justify-between p-2.5 rounded-xl bg-zinc-950/75 hover:bg-zinc-800/90 border border-zinc-800/80 hover:border-zinc-700 transition cursor-pointer text-left"
                >
                  <div className="min-w-0 flex-1 pr-3">
                    <div className="flex items-center gap-2">
                      <FileJson className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                      <span className="text-xs font-medium text-zinc-200 group-hover:text-white truncate">
                        {proj.title}
                      </span>
                      {typeof proj.tracksCount === 'number' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700/60 shrink-0">
                          {proj.tracksCount} 轨
                        </span>
                      )}
                    </div>
                    <p
                      className="text-[10px] text-zinc-500 truncate mt-0.5 font-mono"
                      title={proj.filePath}
                    >
                      {proj.filePath}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] text-zinc-400">
                      {formatRecentTime(proj.lastOpenedAt)}
                    </span>
                    <span className="text-xs text-blue-400 opacity-0 group-hover:opacity-100 transition font-medium">
                      打开 →
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 底部核心特性提示条 */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 px-2 pt-2 border-t border-zinc-800/70 text-xs text-zinc-400">
          <div className="flex items-start gap-2">
            <Radio className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>同屋 0ms 免校准 / 异地参考轨 GCC-PHAT 自动对齐</span>
          </div>
          <div className="flex items-start gap-2">
            <Scissors className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
            <span>选字删全轨 + 下方波形框选精切 + 改字不伤音频</span>
          </div>
          <div className="flex items-start gap-2">
            <Save className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>支持 ⌘S 随时保存与二次导入修改 .podcraft 工程文件</span>
          </div>
        </div>
      </div>
    </div>
  );
};
