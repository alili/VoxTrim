-- VoxTrim Cloud D1 Schema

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
  access_mode TEXT NOT NULL DEFAULT 'public',
  access_password_hash TEXT DEFAULT '',
  owner_user_id TEXT DEFAULT '',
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
  feature TEXT NOT NULL, -- episode_plan_generate | asr_transcribe | speaker_separation | live_asr | live_correction | live_insight | live_summary | live_minutes | transcript_analysis | shownotes_generate | live_speaker_analysis
  provider TEXT NOT NULL, -- deepseek | gemini | openai | volcengine_doubao | local_sensevoice
  model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  audio_duration_sec REAL NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  estimated_cost_cny REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success', -- success | error
  error_message TEXT DEFAULT '',
  user_id TEXT DEFAULT '',
  points_spent INTEGER NOT NULL DEFAULT 0,
  billing_status TEXT NOT NULL DEFAULT 'settled',
  margin_multiplier REAL NOT NULL DEFAULT 2.5,
  tier_discount REAL NOT NULL DEFAULT 1.0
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

-- 6. 登录会话表（用于桌面端 GitHub OAuth 轮询与账号绑定）
CREATE TABLE IF NOT EXISTS auth_sessions (
  state TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | success | expired | error
  mode TEXT NOT NULL DEFAULT 'login', -- login | bind
  bind_user_id TEXT DEFAULT '',
  token TEXT DEFAULT '',
  user_json TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

-- 7. 统一用户表（支持邮箱密码注册登录 & GitHub OAuth 快捷登录与双向绑定）
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT DEFAULT '',
  github_id TEXT UNIQUE,
  github_login TEXT DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '声裁用户',
  avatar_url TEXT DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'email', -- email | github
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

-- 8. 邮箱验证码表（注册验证 / 找回密码 / 绑定邮箱 / 补验证邮箱）
CREATE TABLE IF NOT EXISTS email_verification_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL, -- register | reset_password | bind_email | verify_email
  code_hash TEXT NOT NULL,
  user_id TEXT DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_verification_codes(email, purpose, created_at);

-- 8. 后台统一托管的 AI 平台 Key 与默认配置表
CREATE TABLE IF NOT EXISTS ai_provider_keys (
  provider TEXT PRIMARY KEY, -- deepseek | gemini | openai | volcengine_doubao
  display_name TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  extra_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- 9. 用户积分钱包表（100 声望 = ¥1.00，双轨含云端转录时长分钟数）
CREATE TABLE IF NOT EXISTS user_wallets (
  user_id TEXT PRIMARY KEY,
  balance_points INTEGER NOT NULL DEFAULT 0,
  monthly_grant_points INTEGER NOT NULL DEFAULT 0,
  monthly_grant_expires_at TEXT DEFAULT '',
  bonus_points INTEGER NOT NULL DEFAULT 0,
  recharged_points INTEGER NOT NULL DEFAULT 0,
  frozen_points INTEGER NOT NULL DEFAULT 0,
  balance_asr_minutes INTEGER NOT NULL DEFAULT 0,
  monthly_grant_asr_minutes INTEGER NOT NULL DEFAULT 0,
  bonus_asr_minutes INTEGER NOT NULL DEFAULT 0,
  recharged_asr_minutes INTEGER NOT NULL DEFAULT 0,
  frozen_asr_minutes INTEGER NOT NULL DEFAULT 0,
  total_spent_asr_minutes INTEGER NOT NULL DEFAULT 0,
  total_recharged_points INTEGER NOT NULL DEFAULT 0,
  total_recharged_fen INTEGER NOT NULL DEFAULT 0,
  total_spent_points INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 10. 微信支付充值/订阅订单表
CREATE TABLE IF NOT EXISTS wechat_pay_orders (
  out_trade_no TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  order_type TEXT NOT NULL DEFAULT 'points_pack', -- points_pack | subscription
  subscription_tier TEXT DEFAULT '', -- pro | studio
  billing_cycle TEXT DEFAULT '', -- month | year
  amount_fen INTEGER NOT NULL,
  points INTEGER NOT NULL,
  asr_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | closed | failed
  code_url TEXT DEFAULT '',
  transaction_id TEXT DEFAULT '',
  paid_at TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wechat_pay_orders_user ON wechat_pay_orders(user_id, created_at DESC);

-- 11. 用户积分流水明细表
CREATE TABLE IF NOT EXISTS point_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tx_type TEXT NOT NULL, -- bonus | recharge | spend | adjust
  points_delta INTEGER NOT NULL,
  asr_minutes_delta INTEGER NOT NULL DEFAULT 0,
  balance_after INTEGER NOT NULL,
  amount_fen INTEGER NOT NULL DEFAULT 0,
  related_id TEXT DEFAULT '',
  feature TEXT DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_point_tx_user ON point_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_point_tx_created ON point_transactions(created_at DESC);

-- 12. 用户会员订阅表
CREATE TABLE IF NOT EXISTS user_subscriptions (
  user_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'free', -- free | pro | studio
  billing_cycle TEXT NOT NULL DEFAULT 'none', -- none | month | year
  status TEXT NOT NULL DEFAULT 'active', -- active | expired
  current_period_start TEXT DEFAULT '',
  current_period_end TEXT DEFAULT '',
  last_grant_month TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 13. AI 功能计费规则表
CREATE TABLE IF NOT EXISTS ai_feature_billing_rules (
  feature TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  billing_mode TEXT NOT NULL DEFAULT 'tokens', -- tokens | audio_minute
  feature_multiplier REAL NOT NULL DEFAULT 1.0,
  asr_points_per_min INTEGER NOT NULL DEFAULT 0,
  min_points INTEGER NOT NULL DEFAULT 1,
  max_points_cap INTEGER NOT NULL DEFAULT 5000,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- 14. 大音频 ASR 计费预冻与结算票据表
CREATE TABLE IF NOT EXISTS asr_billing_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  feature TEXT NOT NULL DEFAULT 'asr_transcribe',
  estimated_duration_sec REAL NOT NULL DEFAULT 0,
  billed_duration_sec REAL NOT NULL DEFAULT 0,
  estimated_points INTEGER NOT NULL DEFAULT 0,
  frozen_points INTEGER NOT NULL DEFAULT 0,
  settled_points INTEGER NOT NULL DEFAULT 0,
  billing_unit TEXT NOT NULL DEFAULT 'points', -- minutes | points
  estimated_minutes INTEGER NOT NULL DEFAULT 0,
  frozen_minutes INTEGER NOT NULL DEFAULT 0,
  settled_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'reserved', -- reserved | settled | refunded | expired
  project_name TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_asr_tickets_user ON asr_billing_tickets(user_id, status, expires_at);

-- 15. 科大讯飞持久化声纹发言人特征库
CREATE TABLE IF NOT EXISTS xfyun_voiceprint_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  speaker_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'guest',
  notes TEXT NOT NULL DEFAULT '',
  sample_duration_ms INTEGER NOT NULL DEFAULT 0,
  source_label TEXT NOT NULL DEFAULT '',
  xfyun_sid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, feature_id)
);

CREATE INDEX IF NOT EXISTS idx_xfyun_vp_user ON xfyun_voiceprint_profiles(user_id, updated_at DESC);

-- 16. 客户端在线升级版本发布表
CREATE TABLE IF NOT EXISTS app_releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'macos-aarch64',
  channel TEXT NOT NULL DEFAULT 'stable',
  download_url TEXT NOT NULL,
  dmg_url TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  release_notes TEXT NOT NULL DEFAULT '',
  is_mandatory INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_app_releases_platform_active ON app_releases(platform, is_active, published_at DESC);
