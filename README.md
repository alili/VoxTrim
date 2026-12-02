<div align="center">
  <img src="public/icon.png" alt="声裁 VoxTrim Logo" width="88" height="88" />
  <h1>声裁 VoxTrim (v0.10.1)</h1>
  <p><strong>录声入稿，即裁定音 —— 专为播客与口播打造的多轨录制、文字改稿与波形精剪桌面工作站</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Platform-macOS%20Apple%20Silicon-09090b?style=flat-square&logo=apple" alt="macOS" />
    <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-2563eb?style=flat-square" alt="React 19" />
    <img src="https://img.shields.io/badge/Core-Tauri%20v2%20%2B%20Rust%20DSP-f97316?style=flat-square" alt="Tauri v2" />
    <img src="https://img.shields.io/badge/Cloud-Cloudflare%20Pages%20%2B%20D1-f38020?style=flat-square" alt="Cloudflare Pages" />
    <img src="https://img.shields.io/badge/Version-v0.10.1-10b981?style=flat-square" alt="v0.10.1" />
  </p>
  <p>
    <a href="#界面截图">界面截图</a> ·
    <a href="#核心功能">核心功能</a> ·
    <a href="#技术架构">技术架构</a> ·
    <a href="#工作流程">工作流程</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#打包与发布">打包与发布</a> ·
    <a href="CHANGELOG.md">版本迭代记录</a>
  </p>
</div>

<p align="center">
  <img src="website/assets/screenshots/workspace-main.png" alt="声裁 VoxTrim 多轨波形与文稿双向精剪工作台" width="100%" />
</p>

---

**声裁（VoxTrim）** 是一款面向播客创作者、口播团队与音频剪辑师的桌面级全链路创作工作站，基于 **Tauri v2 + Rust 原生多轨采集与 DSP 引擎 + React 19 + Python 本地/云端 AI Sidecar + Cloudflare 云端协同** 构建。它将「多轨录制」「文稿改稿」「波形精剪」与「母带分发」打通在同一套时间轴上，让创作者像改文档一样剪辑多轨音频。

---

## 界面截图

<table>
  <tr>
    <td width="50%">
      <img src="website/assets/screenshots/workspace-main.png" alt="多轨波形与文稿双向精剪" />
      <p align="center"><strong>多轨波形 × 文稿卡片双向精剪</strong><br/><sub>同屋 0ms 锁相 / 多设备 GCC-PHAT 对齐、词级高亮、划听速览与波纹切除</sub></p>
    </td>
    <td width="50%">
      <img src="website/assets/screenshots/transcript-view.png" alt="文稿模式与章节大纲" />
      <p align="center"><strong>文稿精读、章节大纲与云端批注</strong><br/><sub>按 Shownotes 语义自然段聚合、AI 生成时间轴与 Cloudflare 网页端协同批注</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="website/assets/screenshots/intro-bgm-config.png" alt="片头金句与 BGM 自动闪避编排" />
      <p align="center"><strong>片头金句与 BGM 自动闪避编排</strong><br/><sub>高光金句自动序列、固定口播挂载、淡入淡出与 Auto-Ducking 实时预览</sub></p>
    </td>
    <td width="50%">
      <img src="website/assets/screenshots/import-asr-config.png" alt="AI 平台配置中心" />
      <p align="center"><strong>本地离线 + 多云端 AI 路由配置中心</strong><br/><sub>SenseVoice 离线识别零上传，支持 DeepSeek / Gemini / OpenAI / 火山豆包按能力独立路由</sub></p>
    </td>
  </tr>
</table>

---

## 核心功能

| 模块 | 能力亮点 |
| :--- | :--- |
| **🎙️ 原生多轨录制与 AI 副驾** | 基于 Rust `cpal` 原生多轨硬件采集（自动识别 Zoom PodTrak、RØDECaster 等声道映射），支持高通滤波、跨轨能量串音判定与幽灵句过滤；覆盖**采访、对谈、聊天讨论、销售拜访、讲座分享**五大场景，实时生成口癖/重说切点与金句标记，录完一键转入精剪工作台。 |
| **✂️ 文稿 × 波形双向精剪** | 支持**同屋录制模式**（`0ms` 免校准锁相 + 串音门限抑制）与**多设备校准模式**（`rustfft` GCC-PHAT 毫秒级对齐）。支持波形框选全轨波纹切除、单轨局部静音、哔声消音、悬停原速划听（Hover Scrubbing）及 WSOLA `0.5x–3.5x` 保调变速播放。 |
| **📝 文稿模式与云端协同批注** | 按 Shownotes 语义聚合自然段并区分发言人着色，自动生成 3–8 分钟粒度大纲、三风格备选标题与延伸参考资料；支持一键「分享网页」至 Cloudflare Pages + D1，嘉宾/制作人在网页端添加删减、错字或保留批注后可一键同步回桌面端。 |
| **🎛️ 片头片尾与广播级母带** | 支持片头金句挖掘与防重编排、片头/片尾 BGM 拖拽截取与 Auto-Ducking 自动闪避；内置 ITU-R BS.1770-4 / EBU R128 响度测量与前瞻峰值限制器，支持 `-16.0 LUFS / -1.0 dBTP` 标准化 MP3/WAV 母带、Reaper (`.rpp`) 多轨工程与短视频导出。 |
| **🔍 剪辑可追溯与表达教练** | 任意剪辑处均支持查看删减依据、单点试听衔接与一键撤销；提供全片声学能量曲线、五维语言习惯雷达图、交互式逻辑思维导图与主客问答比分析，支持导出**分析长图（PNG）**与**脱敏剪辑风格配置（`.podcraft-style.json`）**。 |
| **🤖 本地离线与多模型 AI 路由** | 内置 **SenseVoice INT8 + Silero VAD + CT-Punctuation** 纯本地离线识别（音频数据零上传）；支持 DeepSeek、Gemini、OpenAI、火山引擎豆包按「语音转写、声纹分离、实时纠错、文稿分析、Shownotes」独立路由，密钥本地隔离存储并支持云端 AI 成本统计。 |

---

## 技术架构

```mermaid
flowchart TB
  subgraph Client["桌面前端 · React 19 + TypeScript + Tailwind CSS v4 (src/)"]
    UI["多工作区视图\n录制副驾 · 文稿协同 · 多轨精剪 · 片头片尾 · 报告中心"]
    Store["状态与预览引擎\nplayheadStore 零重渲染游标 · Web Audio + WSOLA 保调变速"]
    UI <--> Store
  end

  subgraph Core["原生桌面内核 · Tauri v2 + Rust (src-tauri/)"]
    Capture["native_audio.rs\ncpal 多轨硬件采集 · 48kHz→16kHz 降采样"]
    DSP["audio_dsp.rs & live_mix_stream.rs\nGCC-PHAT 对齐 · ITU-R BS.1770-4 LUFS · Auto-Ducking 混音"]
    Export["video_export.rs & lib.rs\n母带 / .rpp / 视频导出 · .podcraft 工程读写"]
  end

  subgraph Sidecar["AI 与语音 Sidecar · Python (sidecar/)"]
    LocalASR["本地离线引擎\nSenseVoice · Silero VAD · MLX Whisper · 声纹聚类"]
    StreamFilter["实时流式处理 (live_session.py)\n高通滤波 · 跨轨能量串音 / 幽灵句过滤"]
    CloudLLM["多模型路由 (podcraft_ai.py)\n火山 SAUC v3 · DeepSeek · Gemini · OpenAI"]
  end

  subgraph Cloud["云端协同与官网 · Cloudflare Pages + D1 (cloud-web/ & website/)"]
    Share["文稿分享与双向批注 (/s/:shareId)"]
    Admin["AI 用量与成本统计控制台 (/admin)"]
    D1[("Cloudflare D1 数据库")]
    Share --> D1
    Admin --> D1
  end

  Client <-->|"Tauri IPC / HTTP Range"| Core
  Core <-->|"Stdio / WebSocket"| Sidecar
  Client <-->|"HTTPS JSON API"| Cloud
```

### 目录结构速览

```text
podcraft-studio/
├── src/
│   ├── components/       # 录制工作台、文稿视图、多轨波形、片头/片尾编辑器、AI 配置与报告中心
│   ├── engine/           # EDL 时间轴、WSOLA 保调变速、多轨预览、Shownotes、思维导图与海报渲染
│   ├── data/             # 空工程模板与个人剪辑偏好预设
│   └── __tests__/        # Vitest 单元测试套件
├── src-tauri/
│   └── src/              # Tauri v2 原生后端：cpal 多轨采集、Rust DSP 响度与混音、视频导出
├── sidecar/              # Python 常驻/按需 Sidecar：SenseVoice 本地识别、实时串音过滤与大模型分析
├── cloud-web/            # Cloudflare Pages + Functions + D1 云端文稿批注与 AI 成本统计平台
├── website/              # 声裁 VoxTrim 产品官网与交互式 Demo
├── models/               # 本地离线模型目录（Silero VAD / SenseVoice / Paraformer / 标点模型）
├── scripts/              # 自动化版本升级、CHANGELOG 归档与 DMG/ZIP 打包脚本
├── CHANGELOG.md          # 完整版本迭代记录
└── README.md             # 项目概览文档（本文档）
```

---

## 工作流程

1. **多轨录制或导入对齐**：通过原生多轨硬件直录（自动实时降采样出稿并标记切点），或拖入多轨音频，自动完成响度扫描与时间差校准。
2. **AI 偏好精剪与文稿微调**：按个人呼吸感预设一键清理孤立口癖、口吃与冗余长停顿；在文稿视图或波形轴上同步审阅、划听与波纹精剪，随时查看剪辑依据或撤销。
3. **云端协同审阅与表达复盘**：将文稿分享至网页端供嘉宾/制作人在线批注并一键同步回本地；生成五维表达雷达、逻辑导图与分析长图，沉淀脱敏剪辑风格配置。
4. **母带混音与全渠道分发**：编排片头高光金句与片尾 BGM 自动闪避，一键导出 `-16.0 LUFS` 标准化 MP3/WAV 母带、Reaper 工程、SRT 字幕与 Shownotes。

---

## 快速开始

### 环境要求

- **操作系统**：macOS（推荐 Apple Silicon `arm64`，最低支持 macOS 11.0）
- **前端与桌面构建**：Node.js 20+、Rust 工具链（`cargo`）
- **本地语音识别（可选）**：Python 3.10+ / `uv`

### 本地开发与测试

```bash
# 1. 安装前端依赖
npm install

# 2. 运行前端单元测试与构建检查
npm test
npm run build

# 3. 启动浏览器开发预览 (http://localhost:1420)
npm run dev

# 4. 启动 macOS 原生 Tauri v2 桌面端
npm run tauri dev

# 5. 运行 Rust 音频 DSP 引擎测试
cd src-tauri && cargo test

# 6. (可选) 安装 Apple Silicon 本地逐字语音识别 Sidecar 依赖
uv pip install -r sidecar/requirements.txt
```

### 云端协同服务本地联调（可选）

```bash
cd cloud-web
npm install
cp .dev.vars.example .dev.vars
npm run db:init:local
npm run cf:dev
```

---

## 打包与发布

项目内置全自动化打包流水线，支持语义化升级版本号、同步更新 `package.json` / `tauri.conf.json` / `Cargo.toml`、将迭代概要自动归档至 [CHANGELOG.md](CHANGELOG.md)，并生成 DMG 与 ZIP 安装包输出至 `application/` 目录：

```bash
# 递增 patch 版本号 (例如 3.0.0 -> 3.0.1) 并打包
npm run package -- "本次更新说明"

# 递增 minor / major 版本号并打包
npm run package:minor -- "新增功能说明"
npm run package:major -- "架构升级说明"

# 不升级版本号直接重新打包
npm run package:no-bump -- "重新打包安装包"

# 或直接运行打包脚本
./build_perfect_package.sh "更新说明"
```

---

## 版本迭代记录

所有历史版本的详细更新日志已独立维护在 👉 **[CHANGELOG.md](CHANGELOG.md)**。
