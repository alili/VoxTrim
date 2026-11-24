-- 点波 TapWave Cloudflare D1 数据库初始化脚本

CREATE TABLE IF NOT EXISTS shares (
  share_id TEXT PRIMARY KEY,
  editor_token TEXT NOT NULL,
  owner_open_id TEXT DEFAULT '',
  owner_nickname TEXT DEFAULT '',
  title TEXT NOT NULL,
  subtitle TEXT DEFAULT '',
  project_name TEXT DEFAULT '',
  speakers_json TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  total_duration_sec REAL DEFAULT 0,
  word_count INTEGER DEFAULT 0,
  require_wechat_auth INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS share_access_requests (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  visitor_open_id TEXT NOT NULL,
  visitor_nickname TEXT NOT NULL,
  visitor_avatar TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  can_edit INTEGER NOT NULL DEFAULT 1,
  requested_at TEXT NOT NULL,
  decided_at TEXT DEFAULT '',
  UNIQUE(share_id, visitor_open_id)
);

CREATE TABLE IF NOT EXISTS share_comments (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_avatar TEXT DEFAULT '',
  author_color TEXT DEFAULT '#10b981',
  note_type TEXT DEFAULT 'comment',
  target_paragraph_id TEXT NOT NULL,
  target_quote TEXT DEFAULT '',
  start_sec REAL DEFAULT 0,
  end_sec REAL DEFAULT 0,
  content TEXT NOT NULL,
  source TEXT DEFAULT 'web',
  resolved INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_telemetry (
  id TEXT PRIMARY KEY,
  client_id TEXT DEFAULT '',
  project_name TEXT DEFAULT '',
  feature TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  audio_duration_sec REAL DEFAULT 0,
  latency_ms INTEGER DEFAULT 0,
  status TEXT NOT NULL,
  error_message TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
