---
name: release-version
description: 聚合 CHANGELOG.md 未发布条目、评估版本升级级别（patch/minor）并执行声裁（VoxTrim）桌面端打包发布流程。当用户要求发版、打包、整理 changelog 或升级版本号时使用。
---

# 声裁（VoxTrim）版本发布流程

本 Skill 用于规范化处理 `CHANGELOG.md` 聚合、版本级别决策（`patch` vs `minor`）及调用 `scripts/package.mjs` 完成桌面端打包发布。

## 1. 审视变更并评估版本级别

在发版前，先读取项目根目录的 `CHANGELOG.md` 与 `package.json`（确认当前版本号）：

- **默认发布 `patch` 版本**（如 `0.9.0 -> 0.9.1`）：常规功能增强、体验优化、Bug 修复与局部调整。
- **需向用户确认是否升级 `minor` 版本**（如 `0.9.1 -> 0.10.0`）：当 `### [Unreleased]` 包含**非常大的调整**时，应先暂停并向用户确认是否升级 `minor`，包括但不限于：
  - 新增大型核心工作区、全新产品模式或跨端核心引擎架构重构；
  - 计费/会员体系、数据存储格式或工程协议的重大结构性变更；
  - 累积了大量里程碑级新特性。

## 2. 合理聚合 `CHANGELOG.md`

在运行打包脚本前，必须对 `CHANGELOG.md` 中 `### [Unreleased]` 区块的流水账条目进行**语义聚合与去重**：

1. **合并同主题条目**：将针对同一模块或同一问题域的多次提交/修复（例如多次波形交互优化、多轮同一音频引擎 Bug 修复）合并为 1 条结构清晰、表述凝练的说明。
2. **保留标准前缀**：统一使用 `- **新增**：`、`- **优化**：`、`- **修复**：`、`- **重构**：`、`- **规范**：`。
3. **突出核心价值**：保留关键模块名、核心行为变化与重要配置/接口名，剔除冗余的中间过程描述。
4. **保持区块结构**：聚合后的条目保留在 `### [Unreleased]` 下，后续由 `scripts/package.mjs` 自动归并到 `### [vX.Y.Z] - YYYY-MM-DD`。

## 3. 执行打包发布

使用项目根目录的打包脚本 `scripts/package.mjs`（切勿手动改版本号跳过脚本，以免漏同步 `tauri.conf.json`、`Cargo.toml`、`appUpdater.ts`、`README.md` 或 `latest-manifest.json`）：

- **发布 `patch` 版本**（默认，非交互环境建议附带 `-m` 避免等待输入）：
  ```bash
  npm run package -- -m "常规打包发布与性能优化"
  ```
- **发布 `minor` 版本**（用户确认后）：
  ```bash
  npm run package:minor -- -m "常规打包发布与性能优化"
  ```
- **同一天内重复打包**（`scripts/package.mjs` 会检测 `CHANGELOG.md` 当天是否已有版本，若有则沿用当前版本号；如需强制升版可用 `--version x.y.z`）。

> 注意：非 TTY 环境下若未传 `-m` 参数，`scripts/package.mjs` 会使用默认概要 `常规打包发布与性能优化`，此时 `mergeReleaseIntoChangelog` 会自动**仅使用**聚合后的 `### [Unreleased]` 内容作为该版本发布记录，不会把默认占位文案写入正式版本日志。

## 4. 发布后检查

打包完成后，确认以下产物与状态：
1. `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src/engine/appUpdater.ts`、`README.md` 版本号已同步更新。
2. `CHANGELOG.md` 中 `### [Unreleased]` 已正确归并到 `### [vX.Y.Z] - YYYY-MM-DD`。
3. `application/` 目录下已生成对应的 `.dmg`、`.zip`、`声裁.app` 及 `latest-manifest.json`。
