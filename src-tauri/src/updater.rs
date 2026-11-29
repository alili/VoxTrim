use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static UPDATE_CANCELLED: AtomicBool = AtomicBool::new(false);
static UPDATE_CURL_PID: OnceLock<Mutex<Option<u32>>> = OnceLock::new();

fn get_curl_pid_lock() -> &'static Mutex<Option<u32>> {
    UPDATE_CURL_PID.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersionInfoDto {
    pub version: String,
    pub platform: String,
    pub os: String,
    pub arch: String,
    pub app_bundle_path: Option<String>,
    pub can_self_update: bool,
    pub cannot_self_update_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgressPayload {
    pub stage: String, // downloading | verifying | extracting | installing | completed | error | cancelled
    pub percent: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
    pub is_done: bool,
    pub error: Option<String>,
}

fn normalize_platform_id() -> String {
    let os = match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        "x86_64" => "x86_64",
        other => other,
    };
    format!("{}-{}", os, arch)
}

#[cfg(target_os = "macos")]
fn detect_current_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for ancestor in exe.ancestors() {
        if let Some(name) = ancestor.file_name().and_then(|n| n.to_str()) {
            if name.ends_with(".app") && ancestor.join("Contents").is_dir() {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn detect_current_app_bundle() -> Option<PathBuf> {
    None
}

#[tauri::command]
pub fn get_app_version_info() -> AppVersionInfoDto {
    let version = env!("CARGO_PKG_VERSION").to_string();
    let platform = normalize_platform_id();
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();

    let bundle_opt = detect_current_app_bundle();
    let app_bundle_path = bundle_opt
        .as_ref()
        .map(|p| p.to_string_lossy().to_string());

    let (can_self_update, cannot_self_update_reason) = if cfg!(target_os = "macos") {
        match &bundle_opt {
            Some(bundle) => {
                let s = bundle.to_string_lossy();
                if s.starts_with("/Volumes/") {
                    (
                        false,
                        Some("当前正在从 DMG 磁盘映像中运行，请先拖入「应用程序」文件夹后再升级".to_string()),
                    )
                } else {
                    (true, None)
                }
            }
            None => (
                false,
                Some("当前为开发运行模式（非 .app 安装包），请使用浏览器下载安装包".to_string()),
            ),
        }
    } else {
        (
            false,
            Some("当前平台暂不支持应用内自替换，请点击浏览器下载最新安装包".to_string()),
        )
    };

    AppVersionInfoDto {
        version,
        platform,
        os,
        arch,
        app_bundle_path,
        can_self_update,
        cannot_self_update_reason,
    }
}

#[tauri::command]
pub fn cancel_app_update() -> Result<(), String> {
    UPDATE_CANCELLED.store(true, Ordering::SeqCst);
    if let Ok(mut guard) = get_curl_pid_lock().lock() {
        if let Some(pid) = guard.take() {
            #[cfg(not(windows))]
            {
                let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).output();
            }
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).output();
            }
        }
    }
    Ok(())
}

fn emit_progress(
    app: &AppHandle,
    stage: &str,
    percent: u8,
    downloaded_bytes: u64,
    total_bytes: u64,
    message: &str,
    is_done: bool,
    error: Option<String>,
) {
    let _ = app.emit(
        "app-update-progress",
        AppUpdateProgressPayload {
            stage: stage.to_string(),
            percent,
            downloaded_bytes,
            total_bytes,
            message: message.to_string(),
            is_done,
            error,
        },
    );
}

fn probe_remote_content_length(url: &str) -> u64 {
    let output = Command::new("curl")
        .args(["-fsIL", "--connect-timeout", "8", "--max-time", "12", url])
        .output();
    if let Ok(out) = output {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines().rev() {
                let lower = line.to_ascii_lowercase();
                if let Some(val) = lower.strip_prefix("content-length:") {
                    if let Ok(n) = val.trim().parse::<u64>() {
                        if n > 0 {
                            return n;
                        }
                    }
                }
            }
        }
    }
    0
}

fn find_extracted_app_bundle(extract_dir: &Path) -> Option<PathBuf> {
    let preferred = extract_dir.join("声裁.app");
    if preferred.is_dir() && preferred.join("Contents").is_dir() {
        return Some(preferred);
    }
    if let Ok(entries) = fs::read_dir(extract_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.ends_with(".app") && p.join("Contents").is_dir() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

fn compute_sha256(file_path: &Path) -> Result<String, String> {
    let out = Command::new("shasum")
        .arg("-a")
        .arg("256")
        .arg(file_path)
        .output()
        .map_err(|e| format!("无法执行 shasum 校验: {}", e))?;
    if !out.status.success() {
        return Err("SHA-256 校验命令执行失败".to_string());
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let hash = stdout
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if hash.len() != 64 {
        return Err("无法解析 SHA-256 校验输出".to_string());
    }
    Ok(hash)
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    download_url: String,
    expected_sha256: Option<String>,
    known_file_size: Option<u64>,
    target_version: Option<String>,
) -> Result<String, String> {
    let trimmed_url = download_url.trim().to_string();
    if !trimmed_url.starts_with("https://") && !trimmed_url.starts_with("http://") {
        return Err("更新包地址必须是有效的 http(s) 链接".to_string());
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, expected_sha256, known_file_size, target_version);
        return Err("当前平台暂不支持应用内自动替换，请使用浏览器下载安装包".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let bundle_path = detect_current_app_bundle().ok_or_else(|| {
            "当前运行环境不是 .app 安装包（如开发模式），无法自动替换，请使用浏览器手动下载".to_string()
        })?;

        if bundle_path.to_string_lossy().starts_with("/Volumes/") {
            return Err("请先将「声裁.app」拖入应用程序文件夹后再执行在线升级".to_string());
        }

        UPDATE_CANCELLED.store(false, Ordering::SeqCst);

        tauri::async_runtime::spawn_blocking(move || {
            let ver_label = target_version.unwrap_or_else(|| "最新版本".to_string());
            let work_dir = std::env::temp_dir().join(format!(
                "voxtrim_update_{}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&work_dir);
            fs::create_dir_all(&work_dir)
                .map_err(|e| format!("无法创建临时更新目录: {}", e))?;

            let cleanup_dir = |dir: &Path| {
                let _ = fs::remove_dir_all(dir);
            };

            emit_progress(
                &app,
                "downloading",
                2,
                0,
                known_file_size.unwrap_or(0),
                &format!("正在连接更新服务器 (v{})...", ver_label),
                false,
                None,
            );

            let probed_size = probe_remote_content_length(&trimmed_url);
            let total_bytes = if probed_size > 0 {
                probed_size
            } else {
                known_file_size.unwrap_or(0)
            };

            let zip_path = work_dir.join("update.zip");
            let mut child = Command::new("curl")
                .args([
                    "-fSL",
                    "--connect-timeout",
                    "15",
                    "--retry",
                    "2",
                    "-o",
                ])
                .arg(&zip_path)
                .arg(&trimmed_url)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| {
                    cleanup_dir(&work_dir);
                    format!("无法启动下载进程 curl: {}", e)
                })?;

            if let Ok(mut guard) = get_curl_pid_lock().lock() {
                *guard = Some(child.id());
            }

            let started_at = Instant::now();
            loop {
                if UPDATE_CANCELLED.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Ok(mut guard) = get_curl_pid_lock().lock() {
                        *guard = None;
                    }
                    cleanup_dir(&work_dir);
                    emit_progress(&app, "cancelled", 0, 0, total_bytes, "已取消更新下载", true, None);
                    return Err("已取消更新".to_string());
                }

                match child.try_wait() {
                    Ok(Some(status)) => {
                        if let Ok(mut guard) = get_curl_pid_lock().lock() {
                            *guard = None;
                        }
                        if !status.success() {
                            cleanup_dir(&work_dir);
                            let err = format!("更新包下载失败 (curl 退出码: {:?})", status.code());
                            emit_progress(&app, "error", 0, 0, total_bytes, &err, true, Some(err.clone()));
                            return Err(err);
                        }
                        break;
                    }
                    Ok(None) => {
                        let downloaded = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
                        let pct = if total_bytes > 0 {
                            let ratio = (downloaded as f64 / total_bytes as f64).clamp(0.0, 1.0);
                            (5.0 + ratio * 65.0).round() as u8
                        } else {
                            let elapsed_pct = (started_at.elapsed().as_secs_f64() * 3.0).min(60.0);
                            (5.0 + elapsed_pct) as u8
                        };
                        let mb_done = downloaded as f64 / 1024.0 / 1024.0;
                        let msg = if total_bytes > 0 {
                            let mb_total = total_bytes as f64 / 1024.0 / 1024.0;
                            format!("正在下载更新包 ({:.1} MB / {:.1} MB)...", mb_done, mb_total)
                        } else {
                            format!("正在下载更新包 ({:.1} MB)...", mb_done)
                        };
                        emit_progress(&app, "downloading", pct, downloaded, total_bytes, &msg, false, None);
                        std::thread::sleep(Duration::from_millis(220));
                    }
                    Err(e) => {
                        cleanup_dir(&work_dir);
                        let err = format!("监控下载进程失败: {}", e);
                        emit_progress(&app, "error", 0, 0, total_bytes, &err, true, Some(err.clone()));
                        return Err(err);
                    }
                }
            }

            let actual_size = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
            if actual_size < 100_000 {
                cleanup_dir(&work_dir);
                let err = "下载的更新包体积异常，可能链接已失效".to_string();
                emit_progress(&app, "error", 0, actual_size, total_bytes, &err, true, Some(err.clone()));
                return Err(err);
            }

            // 校验 SHA-256
            if let Some(expected) = expected_sha256
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
            {
                emit_progress(
                    &app,
                    "verifying",
                    75,
                    actual_size,
                    actual_size,
                    "正在校验安装包 SHA-256 完整性...",
                    false,
                    None,
                );
                let actual_hash = compute_sha256(&zip_path).map_err(|e| {
                    cleanup_dir(&work_dir);
                    emit_progress(&app, "error", 0, actual_size, actual_size, &e, true, Some(e.clone()));
                    e
                })?;
                if actual_hash != expected {
                    cleanup_dir(&work_dir);
                    let err = format!(
                        "安装包校验失败（SHA-256 不匹配，预期 {}，实际 {}）",
                        &expected[..expected.len().min(12)],
                        &actual_hash[..actual_hash.len().min(12)]
                    );
                    emit_progress(&app, "error", 0, actual_size, actual_size, &err, true, Some(err.clone()));
                    return Err(err);
                }
            }

            // 解压 ZIP
            emit_progress(
                &app,
                "extracting",
                84,
                actual_size,
                actual_size,
                "正在解压新版应用程序...",
                false,
                None,
            );
            let extract_dir = work_dir.join("extracted");
            fs::create_dir_all(&extract_dir).map_err(|e| {
                cleanup_dir(&work_dir);
                format!("创建解压目录失败: {}", e)
            })?;

            let unzip_status = Command::new("ditto")
                .args(["-x", "-k"])
                .arg(&zip_path)
                .arg(&extract_dir)
                .status()
                .map_err(|e| {
                    cleanup_dir(&work_dir);
                    format!("解压更新包失败: {}", e)
                })?;
            if !unzip_status.success() {
                cleanup_dir(&work_dir);
                let err = "解压更新包失败，文件可能已损坏".to_string();
                emit_progress(&app, "error", 0, actual_size, actual_size, &err, true, Some(err.clone()));
                return Err(err);
            }

            let new_app_path = find_extracted_app_bundle(&extract_dir).ok_or_else(|| {
                cleanup_dir(&work_dir);
                let err = "更新包内未找到有效的 .app 应用目录".to_string();
                emit_progress(&app, "error", 0, actual_size, actual_size, &err, true, Some(err.clone()));
                err
            })?;

            // 预清除隔离属性并执行本地 ad-hoc 签名
            emit_progress(
                &app,
                "installing",
                94,
                actual_size,
                actual_size,
                "正在准备替换应用并配置安全签名...",
                false,
                None,
            );
            let _ = Command::new("xattr").arg("-cr").arg(&new_app_path).output();
            let _ = Command::new("codesign")
                .args(["--force", "--deep", "--sign", "-"])
                .arg(&new_app_path)
                .output();

            // 生成后台替换并重启脚本（等待当前进程退出后安全替换）
            let current_pid = std::process::id();
            let script_path = work_dir.join("apply_update.sh");
            let backup_path = format!("{}.bak.{}", bundle_path.to_string_lossy(), current_pid);
            let target_str = bundle_path.to_string_lossy().replace('\'', "'\\''");
            let new_str = new_app_path.to_string_lossy().replace('\'', "'\\''");
            let backup_str = backup_path.replace('\'', "'\\''");
            let work_str = work_dir.to_string_lossy().replace('\'', "'\\''");

            let script_content = format!(
                r#"#!/bin/bash
PID={pid}
TARGET='{target}'
NEW_APP='{new_app}'
BACKUP='{backup}'
WORKDIR='{workdir}'

# 等待旧进程退出（最多 10 秒）
for i in $(seq 1 50); do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$NEW_APP" "$TARGET"; then
    rm -rf "$BACKUP"
  else
    mv "$BACKUP" "$TARGET"
    exit 1
  fi
else
  exit 1
fi

xattr -cr "$TARGET" 2>/dev/null || true
codesign --force --deep --sign - "$TARGET" 2>/dev/null || true
rm -rf "$WORKDIR"
open -n "$TARGET"
"#,
                pid = current_pid,
                target = target_str,
                new_app = new_str,
                backup = backup_str,
                workdir = work_str,
            );

            fs::write(&script_path, script_content).map_err(|e| {
                cleanup_dir(&work_dir);
                format!("无法写入安装脚本: {}", e)
            })?;

            emit_progress(
                &app,
                "completed",
                100,
                actual_size,
                actual_size,
                &format!("v{} 更新包已就绪，正在重启应用...", ver_label),
                true,
                None,
            );

            // 异步拉起替换脚本并退出当前应用
            let app_clone = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                let _ = Command::new("bash")
                    .arg(&script_path)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                std::thread::sleep(Duration::from_millis(120));
                app_clone.exit(0);
            });

            Ok(format!("正在升级到 v{} 并重启应用", ver_label))
        })
        .await
        .map_err(|e| format!("更新任务异常: {}", e))?
    }
}
