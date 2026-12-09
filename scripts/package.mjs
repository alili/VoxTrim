#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PACKAGE_SUMMARY,
  mergeReleaseIntoChangelog,
} from './append-changelog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// 颜色输出辅助函数
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  red: '\x1b[31m',
};

function log(msg, color = colors.reset) {
  console.log(`${color}${msg}${colors.reset}`);
}

function run(cmd, cwd = ROOT_DIR) {
  log(`> ${cmd}`, colors.cyan);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

// 自动检测本机钥匙串中的 Developer ID Application 签名证书
function detectCodesignIdentity() {
  const envIdentity = process.env.APPLE_SIGNING_IDENTITY || process.env.CODESIGN_IDENTITY;
  if (envIdentity && envIdentity.trim()) {
    return envIdentity.trim();
  }
  try {
    const out = execSync('security find-identity -v -p codesigning', { encoding: 'utf8' });
    const match = out.match(/^\s*\d+\)\s+[0-9A-F]{40}\s+"(Developer ID Application:[^"]+)"/m);
    if (match && match[1]) {
      return match[1];
    }
  } catch {
    // 忽略钥匙串查询失败，回退 ad-hoc
  }
  return null;
}

function signAppBundle(targetPath, identity) {
  const entitlementsPath = path.join(ROOT_DIR, 'src-tauri', 'entitlements.plist');
  const entitlementsArg = fs.existsSync(entitlementsPath)
    ? ` --entitlements "${entitlementsPath}"`
    : '';
  if (identity) {
    run(`codesign --force --deep --options runtime${entitlementsArg} --timestamp --sign "${identity}" "${targetPath}"`);
  } else {
    run(`codesign --force --deep${entitlementsArg} --sign - "${targetPath}"`);
  }
}

function signDmgFile(dmgPath, identity) {
  if (identity) {
    run(`codesign --force --timestamp --sign "${identity}" "${dmgPath}"`);
  } else {
    run(`codesign --force --sign - "${dmgPath}"`);
  }
}

function notarizeAndStaple(targetPath, identity) {
  if (!identity) return false;
  const profile = process.env.APPLE_NOTARY_PROFILE;
  const appleId = process.env.APPLE_ID;
  const applePassword = process.env.APPLE_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID || 'PM966LBL55';

  if (profile) {
    log(`⏳ 正在使用 keychain profile (${profile}) 提交 Apple 公证...`, colors.blue);
    run(`xcrun notarytool submit "${targetPath}" --keychain-profile "${profile}" --wait`);
  } else if (appleId && applePassword) {
    log(`⏳ 正在使用 Apple ID 提交 Apple 公证 (Team ID: ${teamId})...`, colors.blue);
    run(`xcrun notarytool submit "${targetPath}" --apple-id "${appleId}" --password "${applePassword}" --team-id "${teamId}" --wait`);
  } else {
    return false;
  }

  run(`xcrun stapler staple "${targetPath}"`);
  run(`xcrun stapler validate "${targetPath}"`);
  log(`✔ Apple 公证与票据装订完成: ${path.basename(targetPath)}`, colors.green);
  return true;
}

// 解析命令行参数
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    help: false,
    type: 'patch', // patch | minor | major
    targetVersion: null,
    noBump: false,
    skipBuild: false,
    summary: '',
  };

  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--no-bump') {
      options.noBump = true;
    } else if (arg === '--skip-build') {
      options.skipBuild = true;
    } else if (arg === '--type' && args[i + 1]) {
      options.type = args[++i];
    } else if (arg.startsWith('--type=')) {
      options.type = arg.split('=')[1];
    } else if ((arg === '--version' || arg === '-v') && args[i + 1]) {
      options.targetVersion = args[++i];
    } else if (arg.startsWith('--version=')) {
      options.targetVersion = arg.split('=')[1];
    } else if ((arg === '--message' || arg === '-m' || arg === '--summary') && args[i + 1]) {
      options.summary = args[++i];
    } else if (arg.startsWith('--message=') || arg.startsWith('-m=') || arg.startsWith('--summary=')) {
      options.summary = arg.split('=')[1];
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  if (!options.summary && positional.length > 0) {
    options.summary = positional.join(' ');
  }

  return options;
}

// 打印帮助信息
function printHelp() {
  console.log(`
${colors.bold}声裁 自动打包与版本发布工具${colors.reset}

用法:
  npm run package [options] [-- "迭代概要"]
  node scripts/package.mjs [options] ["迭代概要"]

选项:
  -m, --message, --summary <文本>   指定本次迭代概要内容
  --type <patch|minor|major>        版本升级级别 (默认: patch，如 2.1.0 -> 2.1.1)
  -v, --version <x.y.z>            直接指定发布的版本号
  --no-bump                        不升级版本号，使用当前版本重新构建打包
  --skip-build                     跳过 Rust 编译直接基于现有 app 打包并覆盖
  -h, --help                       显示此帮助信息

示例:
  npm run package -- "优化多轨同步算法，提升启动速度"
  npm run package -- --type minor "新增 AI 语义高光切片功能"
  node scripts/package.mjs --no-bump "重新打包 DMG"
`);
}

// 计算下一个版本号
function bumpVersion(currentVersion, type) {
  const parts = currentVersion.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(isNaN)) {
    throw new Error(`当前版本号格式不规范: ${currentVersion}`);
  }
  let [major, minor, patch] = parts;
  if (type === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (type === 'minor') {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

// 同步版本号到 package.json, tauri.conf.json, Cargo.toml
function syncVersions(newVersion) {
  // 1. package.json
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = newVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  log(`✔ 已更新 package.json 版本号: ${newVersion}`, colors.green);

  // 2. src-tauri/tauri.conf.json
  const tauriConfPath = path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json');
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  tauriConf.version = newVersion;
  fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8');
  log(`✔ 已更新 src-tauri/tauri.conf.json 版本号: ${newVersion}`, colors.green);

  // 3. src-tauri/Cargo.toml
  const cargoPath = path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml');
  let cargoContent = fs.readFileSync(cargoPath, 'utf8');
  cargoContent = cargoContent.replace(
    /(\[package\][\s\S]*?version\s*=\s*)"[^"]+"/,
    `$1"${newVersion}"`
  );
  fs.writeFileSync(cargoPath, cargoContent, 'utf8');
  log(`✔ 已更新 src-tauri/Cargo.toml 版本号: ${newVersion}`, colors.green);

  // 4. src/engine/appUpdater.ts (FALLBACK_CLIENT_VERSION)
  const updaterPath = path.join(ROOT_DIR, 'src', 'engine', 'appUpdater.ts');
  if (fs.existsSync(updaterPath)) {
    let updaterContent = fs.readFileSync(updaterPath, 'utf8');
    updaterContent = updaterContent.replace(
      /export const FALLBACK_CLIENT_VERSION = '[^']+';/,
      `export const FALLBACK_CLIENT_VERSION = '${newVersion}';`
    );
    fs.writeFileSync(updaterPath, updaterContent, 'utf8');
    log(`✔ 已更新 src/engine/appUpdater.ts 版本号: ${newVersion}`, colors.green);
  }
}

// 获取本地日期 YYYY-MM-DD
function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// 检查 CHANGELOG.md 中指定日期是否已产生过版本记录（每天至多产生一个版本号）
function hasReleaseForDate(dateStr) {
  const changelogPath = path.join(ROOT_DIR, 'CHANGELOG.md');
  if (!fs.existsSync(changelogPath)) return false;
  const content = fs.readFileSync(changelogPath, 'utf8');
  const dateRegex = new RegExp(`^### \\[[^\\]]+\\] - ${dateStr}\\b`, 'm');
  return dateRegex.test(content);
}

// 更新 README.md 中的版本号，并将迭代记录写入 CHANGELOG.md（同版本号合并并去重）
function updateReadme(newVersion, summaryText) {
  const readmePath = path.join(ROOT_DIR, 'README.md');
  if (fs.existsSync(readmePath)) {
    let readmeContent = fs.readFileSync(readmePath, 'utf8');
    readmeContent = readmeContent.replace(
      /(v)[0-9]+\.[0-9]+\.[0-9]+/g,
      `$1${newVersion}`
    );
    fs.writeFileSync(readmePath, readmeContent, 'utf8');
  }

  const changelogPath = path.join(ROOT_DIR, 'CHANGELOG.md');
  const existingContent = fs.existsSync(changelogPath)
    ? fs.readFileSync(changelogPath, 'utf8')
    : '# 版本迭代记录 (Changelog)\n\n---\n\n';

  const today = getLocalDateString();
  const content = mergeReleaseIntoChangelog(
    existingContent,
    newVersion,
    today,
    summaryText
  );

  fs.writeFileSync(changelogPath, content, 'utf8');
  log(`✔ 已更新 README.md 版本号并写入 CHANGELOG.md [v${newVersion}]`, colors.green);
}

// 询问用户输入概要
async function promptForSummary() {
  if (!process.stdin.isTTY) {
    return DEFAULT_PACKAGE_SUMMARY;
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(
      `${colors.yellow}请输入本次迭代概要 (直接回车使用默认说明): ${colors.reset}`,
      (answer) => {
        rl.close();
        resolve(answer.trim() || DEFAULT_PACKAGE_SUMMARY);
      }
    );
  });
}

async function main() {
  const options = parseArgs();

  if (options.help) {
    printHelp();
    process.exit(0);
  }

  log(`\n======================================================`, colors.bold);
  log(`   声裁 — 自动化打包与版本发布引擎`, colors.bold);
  log(`======================================================\n`, colors.bold);

  // 1. 读取当前版本号（每天至多产生一个版本号）
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const currentVersion = pkg.version || '2.1.0';
  const today = getLocalDateString();
  let targetVersion = currentVersion;

  if (options.noBump) {
    log(`[1/6] 保持当前版本不变: v${currentVersion}`, colors.blue);
  } else if (options.targetVersion) {
    targetVersion = options.targetVersion;
    log(`[1/6] 指定新版本: v${currentVersion} -> v${targetVersion}`, colors.blue);
  } else if (hasReleaseForDate(today)) {
    log(`[1/6] 今日 (${today}) 已产生过版本号，沿用当前版本: v${currentVersion}`, colors.blue);
  } else {
    targetVersion = bumpVersion(currentVersion, options.type);
    log(`[1/6] 自动升级版本 (${options.type}): v${currentVersion} -> v${targetVersion}`, colors.blue);
  }

  // 2. 确定迭代概要
  let summary = options.summary;
  if (!summary) {
    summary = await promptForSummary();
  }
  log(`[2/6] 本次迭代概要:\n  ${summary.replace(/\n/g, '\n  ')}`, colors.blue);

  // 3. 同步版本号和更新 README.md
  log(`[3/6] 同步版本号并更新 README.md ...`, colors.blue);
  syncVersions(targetVersion);
  updateReadme(targetVersion, summary);

  // 4. 构建前端与 Tauri 桌面端
  if (!options.skipBuild) {
    log(`[4/6] 执行构建 (Vite + Tauri) ...`, colors.blue);
    run('npm run build', ROOT_DIR);
    run('npx tauri build --bundles app', ROOT_DIR);
  } else {
    log(`[4/6] 跳过编译阶段 (使用现有产物)`, colors.yellow);
  }

  // 5. 补充资源、签名与清除隔离标志
  log(`[5/6] 完善 App Bundle 资源、深度签名与清除隔离 ...`, colors.blue);
  const appBundle = path.join(ROOT_DIR, 'src-tauri/target/release/bundle/macos/声裁 VoxTrim.app');
  if (!fs.existsSync(appBundle)) {
    throw new Error(`找不到构建产物: ${appBundle}`);
  }

  // 复制 sidecar
  const sidecarDir = path.join(ROOT_DIR, 'sidecar');
  const bundleSidecar = path.join(appBundle, 'Contents/Resources/sidecar');
  fs.mkdirSync(bundleSidecar, { recursive: true });
  run(`cp -R "${sidecarDir}/." "${bundleSidecar}/"`);

  // 深度代码签名（优先使用 Developer ID Application 证书，回退 ad-hoc）
  const codesignIdentity = detectCodesignIdentity();
  if (codesignIdentity) {
    log(`✔ 检测到签名证书: ${codesignIdentity}`, colors.green);
  } else {
    log(`⚠ 未检测到 Developer ID Application 证书，将使用 ad-hoc 签名`, colors.yellow);
  }
  signAppBundle(appBundle, codesignIdentity);
  run(`xattr -cr "${appBundle}"`);

  // 6. 生成 DMG 和 ZIP，覆盖到 application 文件夹及 /Applications
  log(`[6/6] 生成 DMG/ZIP 安装包并覆盖 application 文件夹 ...`, colors.blue);
  const appDir = path.join(ROOT_DIR, 'application');
  fs.mkdirSync(appDir, { recursive: true });

  // 覆盖复制到系统的 /Applications/声裁 VoxTrim.app（同时清理旧版点波 TapWave.app 与 声裁.app）
  try {
    const sysAppPath = '/Applications/声裁 VoxTrim.app';
    run(`rm -rf "/Applications/点波 TapWave.app" "/Applications/声裁.app" "${sysAppPath}"`);
    run(`cp -R "${appBundle}" "/Applications/"`);
    signAppBundle(sysAppPath, codesignIdentity);
    run(`xattr -cr "${sysAppPath}"`);
    log(`✔ 已同步覆盖到系统 /Applications/声裁 VoxTrim.app`, colors.green);

    // 注册 .podcraft 文件关联到 macOS LaunchServices
    const lsreg = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    if (fs.existsSync(lsreg)) {
      run(`"${lsreg}" -f -R -trusted "${sysAppPath}"`);
      log(`✔ 已向 macOS LaunchServices 注册 .podcraft 文件类型关联`, colors.green);
    }
  } catch (err) {
    log(`⚠ 复制到系统 /Applications 遇到权限或非致命限制，跳过`, colors.yellow);
  }

  // 覆盖复制到项目里的 application/声裁 VoxTrim.app（同时清理旧版点波 TapWave.app 与 声裁.app）
  const destApp = path.join(appDir, '声裁 VoxTrim.app');
  run(`rm -rf "${path.join(appDir, '点波 TapWave.app')}" "${path.join(appDir, '声裁.app')}" "${destApp}"`);
  run(`cp -R "${appBundle}" "${appDir}/"`);
  signAppBundle(destApp, codesignIdentity);
  run(`xattr -cr "${destApp}"`);
  log(`✔ 已覆盖 application/声裁 VoxTrim.app`, colors.green);

  // 制作 DMG
  const dmgStaging = path.join(ROOT_DIR, 'dist_dmg_staging');
  run(`rm -rf "${dmgStaging}"`);
  fs.mkdirSync(dmgStaging, { recursive: true });

  // 复制 app 到 staging
  run(`cp -R "${appBundle}" "${dmgStaging}/"`);
  run(`ln -s /Applications "${dmgStaging}/Applications"`);

  // 首次打开修复脚本
  const fixScriptPath = path.join(dmgStaging, '首次打开提示已损坏-点我一键修复.command');
  const fixScriptContent = `#!/bin/bash
clear
echo "=========================================================="
echo "  声裁 — macOS 首次打开安全授权修复脚本"
echo "=========================================================="
echo ""
echo "由于 macOS Gatekeeper 安全机制对未签名独立软件的保护限制，"
echo "首次打开未通过 App Store 认证的应用可能会提示【已损坏，无法打开】。"
echo ""
echo "正在自动清除隔离拦截标志并配置授权..."
xattr -cr "/Applications/声裁 VoxTrim.app" 2>/dev/null || true
xattr -rd com.apple.quarantine "/Applications/声裁 VoxTrim.app" 2>/dev/null || true
codesign --force --deep --sign - "/Applications/声裁 VoxTrim.app" 2>/dev/null || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f -R -trusted "/Applications/声裁 VoxTrim.app" 2>/dev/null || true
echo ""
echo "=========================================================="
echo "✅ 修复完成！"
echo "您现在可以直接从【访达 -> 应用程序】或启动台打开「声裁」了。"
echo "=========================================================="
echo ""
read -p "按回车键退出..."
`;
  fs.writeFileSync(fixScriptPath, fixScriptContent, { mode: 0o755 });

  // 安装说明
  const readmeTxtPath = path.join(dmgStaging, '安装与使用说明.txt');
  const readmeTxtContent = `【声裁 安装与使用指引 (v${targetVersion})】

1. 安装方式：
   将「声裁」图标拖拽至右侧的「Applications」文件夹即可完成安装。

2. 若打开时提示「已损坏，无法打开。你应该将它移到废纸篓」：
   这是 macOS 系统的安全机制拦截（Gatekeeper Quarantine）。
   您可以选择以下任意一种方式解除拦截：
   
   【方法一：一键自动修复（最简便）】
   直接双击本镜像内的「首次打开提示已损坏-点我一键修复.command」，
   终端将自动清除拦截属性，完成后即可正常打开！

   【方法二：系统设置授权】
   打开 Mac【系统设置】 -> 【隐私与安全性】，向下滑动到【安全性】栏目，
   点击提示中的【仍要打开】按钮。

3. 依赖项与模型下载：
   软件支持「云端大模型转写（火山引擎豆包多角色分离/DeepSeek）」与「本地 SenseVoice 离线转写」。
   首次使用时软件将弹出引导，可一键选用免下载的云端模式，或一键自动下载本地离线模型包。
`;
  fs.writeFileSync(readmeTxtPath, readmeTxtContent, 'utf8');

  // 清除 application 目录下的旧 DMG 和 ZIP
  const oldFiles = fs.readdirSync(appDir);
  for (const f of oldFiles) {
    if ((f.endsWith('.dmg') || f.endsWith('.zip')) && !f.includes(targetVersion)) {
      fs.unlinkSync(path.join(appDir, f));
      log(`  清理历史安装包文件: ${f}`, colors.reset);
    }
  }

  // 生成 DMG 文件
  const dmgName = `声裁 VoxTrim_${targetVersion}_aarch64.dmg`;
  const dmgPath = path.join(appDir, dmgName);
  run(`rm -f "${dmgPath}"`);
  run(`hdiutil create -volname "声裁 VoxTrim" -srcfolder "${dmgStaging}" -ov -format UDZO "${dmgPath}"`);
  signDmgFile(dmgPath, codesignIdentity);
  run(`xattr -cr "${dmgPath}"`);
  run(`rm -rf "${dmgStaging}"`);
  notarizeAndStaple(dmgPath, codesignIdentity);
  log(`✔ 已生成全新 DMG 安装包: application/${dmgName}`, colors.green);

  // 生成 ZIP 便携安装包
  const zipName = `声裁 VoxTrim_${targetVersion}_macOS.zip`;
  const zipPath = path.join(appDir, zipName);
  run(`rm -f "${zipPath}"`);
  run(`cd "${appDir}" && ditto -c -k --keepParent "声裁 VoxTrim.app" "${zipName}"`);
  log(`✔ 已生成 ZIP 便携包: application/${zipName}`, colors.green);

  // 计算 ZIP SHA-256 与文件大小，并生成 latest-manifest.json 供在线升级后台导入
  const zipStat = fs.statSync(zipPath);
  const zipSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(zipPath))
    .digest('hex');
  const manifest = {
    version: targetVersion,
    platform: `macos-${process.arch === 'arm64' ? 'aarch64' : process.arch}`,
    channel: 'stable',
    zipFileName: zipName,
    dmgFileName: dmgName,
    downloadUrl: '',
    dmgUrl: '',
    sha256: zipSha256,
    fileSize: zipStat.size,
    releaseNotes: summary,
    isMandatory: false,
    publishedAt: new Date().toISOString(),
  };
  const manifestPath = path.join(appDir, 'latest-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  log(`✔ 已生成在线升级清单: application/latest-manifest.json`, colors.green);
  log(`  ZIP SHA-256: ${zipSha256}`, colors.cyan);
  log(`  ZIP 大小: ${(zipStat.size / 1024 / 1024).toFixed(2)} MB (${zipStat.size} bytes)`, colors.cyan);

  log(`\n======================================================`, colors.bold);
  log(`🎉 发布与打包全部完成！(版本: v${targetVersion})`, colors.green + colors.bold);
  log(`======================================================`, colors.bold);
  log(`产物清单 (application/):`);
  run(`ls -lh "${appDir}"`);
}

main().catch((err) => {
  console.error(`\n❌ 打包发布失败:`, err);
  process.exit(1);
});
