-- TapWave Cloud D1 Schema

-- 1. 分享的文稿快照表
CREATE TABLE IF NOT EXISTS shared_documents (
  id TEXT PRIMARY KEY,
  editor_token TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT DEFAULT '',
  project_name TEXT DEFAULT '',
  speakers_json TEXT NOT NULL DEFAULT '[]',
  sections_json TEXT NOT NULL DEFAULT '[]',
  total_duration_sec REAL NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 文稿批注与备注表（网页端审阅者与桌面端剪辑师双向同步）
CREATE TABLE IF NOT EXISTS share_comments (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_avatar TEXT NOT NULL,
  author_color TEXT NOT NULL DEFAULT '#4f46e5',
  note_type TEXT NOT NULL DEFAULT 'comment', -- comment | cut | typo | highlight
  target_paragraph_id TEXT NOT NULL,
  target_quote TEXT NOT NULL DEFAULT '',
  start_sec REAL DEFAULT 0,
  end_sec REAL DEFAULT 0,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web', -- web | desktop
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (share_id) REFERENCES shared_documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_share_comments_share_id ON share_comments(share_id);

-- 3. AI 请求成本遥测日志表
CREATE TABLE IF NOT EXISTS ai_request_logs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  client_id TEXT NOT NULL DEFAULT 'desktop',
  project_name TEXT NOT NULL DEFAULT '未命名项目',
  feature TEXT NOT NULL, -- asr_transcribe | speaker_separation | live_correction | transcript_analysis | shownotes_generate | live_speaker_analysis
  provider TEXT NOT NULL, -- deepseek | gemini | openai | volcengine_doubao | local_sensevoice
  model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  audio_duration_sec REAL NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  estimated_cost_cny REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success', -- success | error
  error_message TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ai_logs_created_at ON ai_request_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_ai_logs_provider ON ai_request_logs(provider);
CREATE INDEX IF NOT EXISTS idx_ai_logs_feature ON ai_request_logs(feature);

-- 4. 管理员模型单价配置表
CREATE TABLE IF NOT EXISTS ai_pricing_rules (
  id TEXT PRIMARY KEY, -- e.g. "deepseek:deepseek-chat"
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  display_name TEXT NOT NULL,
  unit_type TEXT NOT NULL DEFAULT 'tokens', -- tokens | audio_minute
  input_price_usd_per_1m REAL NOT NULL DEFAULT 0,
  output_price_usd_per_1m REAL NOT NULL DEFAULT 0,
  audio_price_usd_per_min REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 5. 系统键值配置（汇率等）
CREATE TABLE IF NOT EXISTS cloud_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 6. 微信扫码登录会话表
CREATE TABLE IF NOT EXISTS wechat_auth_sessions (
  state TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | scanned | success | expired | error
  token TEXT DEFAULT '',
  user_json TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wechat_auth_expires ON wechat_auth_sessions(expires_at);

-- 7. 微信用户表
CREATE TABLE IF NOT EXISTS wechat_users (
  open_id TEXT PRIMARY KEY,
  union_id TEXT DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '微信用户',
  avatar_url TEXT DEFAULT '',
  sex INTEGER DEFAULT 0,
  province TEXT DEFAULT '',
  city TEXT DEFAULT '',
  country TEXT DEFAULT '',
  last_login_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
