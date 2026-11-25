# 声裁云端（Cloudflare Pages + D1 网页端）

本目录为声裁的云端协同与 AI 成本统计网页端，支持直接部署在 **Cloudflare Pages + Pages Functions + Cloudflare D1**：

1. **文稿模式云端分享与双向批注**：剪辑师在桌面端「文稿模式」点击「分享网页」，生成 `/s/<shareId>` 链接；外部嘉宾/制作人在网页端阅读并添加备注（一般备注 / 建议删减 / 错字修正 / 保留金句），剪辑师可一键「同步备注」拉取回桌面端。
2. **管理员 AI 成本统计控制台**：桌面端每次发出 DeepSeek / Gemini / OpenAI / 火山豆包 AI 请求后会自动上报耗时、Token/音频时长与状态；管理员登录 `/admin` 后可查看按天趋势、按服务商、按功能模块的费用统计，并可自定义模型单价与汇率。

## 1. 本地全栈联调

```bash
cd cloud-web
npm install
cp .dev.vars.example .dev.vars
# 初始化本地 D1 数据库
npm run db:init:local
# 构建并启动 Cloudflare Pages Functions 本地服务 (http://127.0.0.1:8788)
npm run cf:dev
```

## 2. 部署到 Cloudflare Pages

1. 创建 D1 数据库并把 `database_id` 填入 `cloud-web/wrangler.toml`：
   ```bash
   npx wrangler d1 create tapwave-cloud-db
   npm run db:init:remote
   ```
2. 构建并部署：
   ```bash
   npm run cf:deploy
   ```
3. 在 Cloudflare Dashboard -> Pages -> Settings -> Environment variables 中配置环境变量（Production & Preview）：
   - 管理员控制台：`ADMIN_USERNAME`（如 `admin`）、`ADMIN_PASSWORD`（强密码）、`ADMIN_JWT_SECRET`（随机长字符串）
   - GitHub 快捷登录与账号绑定：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`（可选 `GITHUB_REDIRECT_URI`，默认 `https://你的域名/auth/github/callback`）
   - 邮箱验证码发送（注册验证、找回密码、绑定邮箱）：
     - 方式一（推荐，SMTP SSL 465 端口，如飞书企业邮箱）：`SMTP_HOST`（如 `smtp.feishu.cn`）、`SMTP_PORT`（`465`）、`SMTP_USER`、`SMTP_PASS`、`MAIL_FROM`、`MAIL_FROM_NAME`（默认 `声裁 VoxTrim`）
     - 方式二（HTTP API）：`RESEND_API_KEY`（Resend）或 `BREVO_API_KEY`（Brevo）+ `MAIL_FROM`
4. 在 Cloudflare Pages -> Settings -> Functions -> D1 database bindings 中绑定变量名 `DB` 到 `tapwave-cloud-db`。
5. 在桌面端「文稿模式 -> 分享网页」或「微信登录 -> 后端 OAuth 服务模式」中填入你的 `https://xxx.pages.dev` 地址即可使用。
