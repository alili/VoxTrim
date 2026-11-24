use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WechatOAuthCallbackStatus {
    pub status: String, // "pending" | "success" | "error" | "timeout" | "cancelled"
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WechatUserProfileDto {
    pub open_id: String,
    pub union_id: Option<String>,
    pub nickname: String,
    pub avatar_url: String,
    pub sex: Option<i32>,
    pub province: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
}

struct ListenerRuntime {
    cancel_flag: Arc<AtomicBool>,
    status: WechatOAuthCallbackStatus,
}

static OAUTH_LISTENER_STATE: OnceLock<Mutex<Option<ListenerRuntime>>> = OnceLock::new();

fn get_listener_lock() -> &'static Mutex<Option<ListenerRuntime>> {
    OAUTH_LISTENER_STATE.get_or_init(|| Mutex::new(None))
}

fn resolve_wechat_auth_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(home) = crate::get_user_home_dir() {
        return Ok(home.join(".tapwave").join("wechat_auth.json"));
    }
    app.path()
        .app_config_dir()
        .map(|d| d.join("wechat_auth.json"))
        .map_err(|e| format!("无法确定本地微信登录配置文件目录: {}", e))
}

#[tauri::command]
pub async fn load_wechat_auth_state(app: AppHandle) -> Result<String, String> {
    let path = resolve_wechat_auth_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !path.exists() {
            return Ok("{}".to_string());
        }
        fs::read_to_string(&path)
            .map_err(|e| format!("读取本地微信登录状态失败 ({}): {}", path.display(), e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_wechat_auth_state(app: AppHandle, state_json: String) -> Result<String, String> {
    let path = resolve_wechat_auth_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {}", e))?;
        }
        fs::write(&path, state_json.as_bytes())
            .map_err(|e| format!("保存本地微信登录状态失败 ({}): {}", path.display(), e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_wechat_auth_state(app: AppHandle) -> Result<bool, String> {
    let path = resolve_wechat_auth_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("清除本地微信登录状态失败 ({}): {}", path.display(), e))?;
        }
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("仅支持打开 http:// 或 https:// 协议的链接".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let status = Command::new("open").arg(&trimmed).status();
        #[cfg(target_os = "windows")]
        let status = Command::new("cmd").args(["/C", "start", "", &trimmed]).status();
        #[cfg(all(unix, not(target_os = "macos")))]
        let status = Command::new("xdg-open").arg(&trimmed).status();

        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("打开外部浏览器失败，退出码: {:?}", s.code())),
            Err(e) => Err(format!("无法启动外部浏览器: {}", e)),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn parse_query_params(request_line: &str) -> Vec<(String, String)> {
    let path_part = request_line.split_whitespace().nth(1).unwrap_or("");
    let query = match path_part.split_once('?') {
        Some((_, q)) => q,
        None => return Vec::new(),
    };
    query
        .split('&')
        .filter_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            Some((url_decode(k), url_decode(v)))
        })
        .collect()
}

fn url_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn build_callback_html(success: bool, message: &str) -> String {
    let title = if success {
        "微信登录授权成功"
    } else {
        "微信登录授权失败"
    };
    let badge_color = if success { "#10b981" } else { "#ef4444" };
    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>{title} - 点波 TapWave</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }}
  .card {{ background: #18181b; border: 1px solid #27272a; border-radius: 16px; padding: 32px 36px; max-width: 420px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }}
  .dot {{ width: 12px; height: 12px; border-radius: 999px; background: {badge_color}; display: inline-block; margin-right: 8px; }}
  h1 {{ font-size: 18px; margin: 0 0 12px; display: flex; align-items: center; justify-content: center; }}
  p {{ font-size: 14px; color: #a1a1aa; line-height: 1.6; margin: 0; }}
</style>
</head>
<body>
  <div class="card">
    <h1><span class="dot"></span>{title}</h1>
    <p>{message}</p>
  </div>
</body>
</html>"#
    )
}

#[tauri::command]
pub async fn start_wechat_oauth_listener(expected_state: String) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法启动本地 OAuth 回调监听端口: {}", e))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置非阻塞监听失败: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地监听端口失败: {}", e))?
        .port();

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = get_listener_lock().lock().map_err(|e| e.to_string())?;
        if let Some(prev) = guard.take() {
            prev.cancel_flag.store(true, Ordering::SeqCst);
        }
        *guard = Some(ListenerRuntime {
            cancel_flag: Arc::clone(&cancel_flag),
            status: WechatOAuthCallbackStatus {
                status: "pending".to_string(),
                code: None,
                state: Some(expected_state.clone()),
                error: None,
            },
        });
    }

    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                if let Ok(mut guard) = get_listener_lock().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.status.status == "pending" {
                            rt.status.status = "cancelled".to_string();
                        }
                    }
                }
                break;
            }
            if Instant::now() >= deadline {
                if let Ok(mut guard) = get_listener_lock().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.status.status == "pending" {
                            rt.status.status = "timeout".to_string();
                            rt.status.error = Some("微信扫码授权超时，请刷新重试".to_string());
                        }
                    }
                }
                break;
            }

            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    if first_line.contains("/favicon.ico") {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        continue;
                    }

                    let params = parse_query_params(first_line);
                    let code = params.iter().find(|(k, _)| k == "code").map(|(_, v)| v.clone());
                    let state = params.iter().find(|(k, _)| k == "state").map(|(_, v)| v.clone());

                    let (ok, msg, next_status) = match (code, state) {
                        (Some(c), Some(s)) if !c.is_empty() && s == expected_state => (
                            true,
                            "已成功接收微信授权，您可以关闭此页面并返回 点波 TapWave 客户端。",
                            WechatOAuthCallbackStatus {
                                status: "success".to_string(),
                                code: Some(c),
                                state: Some(s),
                                error: None,
                            },
                        ),
                        (Some(_), Some(_)) => (
                            false,
                            "state 校验失败，请返回 点波 TapWave 客户端重新发起登录。",
                            WechatOAuthCallbackStatus {
                                status: "error".to_string(),
                                code: None,
                                state: None,
                                error: Some("OAuth state 校验失败".to_string()),
                            },
                        ),
                        _ => (
                            false,
                            "未获取到微信授权 code，您可能取消了登录。",
                            WechatOAuthCallbackStatus {
                                status: "error".to_string(),
                                code: None,
                                state: None,
                                error: Some("用户取消授权或回调参数缺失".to_string()),
                            },
                        ),
                    };

                    let html = build_callback_html(ok, msg);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        html.len(),
                        html
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();

                    if let Ok(mut guard) = get_listener_lock().lock() {
                        if let Some(rt) = guard.as_mut() {
                            rt.status = next_status;
                        }
                    }
                    break;
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(120));
                }
                Err(_) => {
                    break;
                }
            }
        }
    });

    Ok(port)
}

#[tauri::command]
pub fn poll_wechat_oauth_callback() -> Result<Option<WechatOAuthCallbackStatus>, String> {
    let guard = get_listener_lock().lock().map_err(|e| e.to_string())?;
    Ok(guard.as_ref().map(|rt| rt.status.clone()))
}

#[tauri::command]
pub fn stop_wechat_oauth_listener() -> Result<(), String> {
    let mut guard = get_listener_lock().lock().map_err(|e| e.to_string())?;
    if let Some(rt) = guard.take() {
        rt.cancel_flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

fn http_get_json(url: &str) -> Result<serde_json::Value, String> {
    let output = Command::new("curl")
        .args(["-sS", "--max-time", "15", url])
        .output()
        .map_err(|e| format!("执行网络请求失败: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("微信接口请求失败: {}", stderr.trim()));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("解析微信接口响应 JSON 失败: {}", e))
}

#[tauri::command]
pub async fn exchange_wechat_oauth_code(
    app_id: String,
    app_secret: String,
    code: String,
) -> Result<WechatUserProfileDto, String> {
    let app_id = app_id.trim().to_string();
    let app_secret = app_secret.trim().to_string();
    let code = code.trim().to_string();
    if app_id.is_empty() || app_secret.is_empty() || code.is_empty() {
        return Err("AppID、AppSecret 与授权 code 均不能为空".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let token_url = format!(
            "https://api.weixin.qq.com/sns/oauth2/access_token?appid={}&secret={}&code={}&grant_type=authorization_code",
            app_id, app_secret, code
        );
        let token_json = http_get_json(&token_url)?;
        if let Some(errcode) = token_json.get("errcode").and_then(|v| v.as_i64()) {
            let errmsg = token_json
                .get("errmsg")
                .and_then(|v| v.as_str())
                .unwrap_or("未知错误");
            return Err(format!("获取微信 access_token 失败 ({}): {}", errcode, errmsg));
        }

        let access_token = token_json
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "微信响应缺少 access_token".to_string())?;
        let open_id = token_json
            .get("openid")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "微信响应缺少 openid".to_string())?;
        let union_id_from_token = token_json
            .get("unionid")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let userinfo_url = format!(
            "https://api.weixin.qq.com/sns/userinfo?access_token={}&openid={}&lang=zh_CN",
            access_token, open_id
        );
        let user_json = http_get_json(&userinfo_url)?;
        if let Some(errcode) = user_json.get("errcode").and_then(|v| v.as_i64()) {
            let errmsg = user_json
                .get("errmsg")
                .and_then(|v| v.as_str())
                .unwrap_or("未知错误");
            return Err(format!("获取微信用户信息失败 ({}): {}", errcode, errmsg));
        }

        Ok(WechatUserProfileDto {
            open_id: user_json
                .get("openid")
                .and_then(|v| v.as_str())
                .unwrap_or(open_id)
                .to_string(),
            union_id: user_json
                .get("unionid")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or(union_id_from_token),
            nickname: user_json
                .get("nickname")
                .and_then(|v| v.as_str())
                .unwrap_or("微信用户")
                .to_string(),
            avatar_url: user_json
                .get("headimgurl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            sex: user_json.get("sex").and_then(|v| v.as_i64()).map(|n| n as i32),
            province: user_json
                .get("province")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            city: user_json
                .get("city")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            country: user_json
                .get("country")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
