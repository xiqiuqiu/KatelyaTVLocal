<div align="center">
  <img src="public/logo.png" alt="ReelFind Logo" width="128" />

  <h1>ReelFind</h1>
  <p><strong>自托管多源影视聚合与 Web / 电视端播放器</strong></p>
  <p>
    基于 <code>Next.js 14</code> &middot; <code>TypeScript 4.9</code> &middot;
    <code>Tailwind CSS 3</code> &middot; <code>ArtPlayer</code> + <code>HLS.js</code> 构建
  </p>
  <p>演进自 MoonTV / KatelyaTV &middot; 覆盖桌面端、移动端与电视遥控器体验</p>

  <p>
    <a href="README.md">English</a> |
    <a href="#功能特性">功能特性</a> &middot;
    <a href="#界面预览">界面预览</a> &middot;
    <a href="#快速开始">快速开始</a> &middot;
    <a href="#部署指南">部署指南</a> &middot;
    <a href="#环境变量">环境变量</a> &middot;
    <a href="#文档索引">文档</a>
  </p>
</div>

## 项目简介

ReelFind（仓库 `KatelyaTVLocal`）是一个自托管的影视发现与播放 Web 应用，将用户自行配置的 Apple CMS V10 视频源聚合为统一的找片与观影体验，适配桌面浏览器、手机、平板及电视浏览器。

> **说明：** 本项目不内置任何视频源。请通过 `config.json` 或管理后台 `/admin` 自行配置 Apple CMS V10 接口。

## 功能特性

### 播放引擎与连续观影

- **全端统一 HLS.js 播放运行时** &mdash; 桌面端、Android 与 **iOS/iPadOS 17.1+（基于 Apple `ManagedMediaSource` / MMS）** 统一使用 ArtPlayer + HLS.js。
  > **Apple 平台说明：** 原生 HLS 回退路径已下线（见 [ADR 0006](docs/adr/0006-apple-playback-unified-on-hlsjs-mms.md)）。iOS/iPadOS 16 及更早设备无法播放；同时因 MMS 要求 `disableRemotePlayback = true`，不再支持 AirPlay。
- **快速起播与渐进测速** &mdash; 通过分级流式早返回搜索（`/api/search/tiered`）在首个确认可播的线路批次即可起播，其余候选线路在后台低并发验证，并按真实媒体地址去重。
- **下一集预热（L2a Prewarm）** &mdash; 在不抢占当前缓冲带宽的前提下预热下一集播放清单与首片，提升连播切集速度。
- **意图保护的卡顿恢复（`R0`&ndash;`R3`）** &mdash; 命令式 Playback Session 搭配单一 **Playback Intent** 权威源，确保用户手动暂停、拖拽进度或手动切源不会被自动恢复劫持。短时卡顿静默自愈（`R1` 原地恢复 &rarr; `R2` 按分片尺度绕过坏点）；触发自动换线（`R3`）时会弹出可撤销提示条，全部候选耗尽时在播放器内展示明确故障层而非跳离页面（[ADR 0001](docs/adr/0001-command-driven-playback-session.md)、[ADR 0007](docs/adr/0007-segment-scaled-escape-and-recovery-disclosure.md)）。
- **众包可撤销跳广告 + HLS 广告过滤** &mdash; 结合 HLS 清单级广告过滤与站点共享的**广告跳过时间窗**（`/api/ad-skip-windows`），根据用户标记与撤销反馈逐步升级信任等级（仅观测 &rarr; 可撤销自动跳过 &rarr; 静默跳过）（[ADR 0004](docs/adr/0004-crowd-sourced-recoverable-ad-skip.md)）。
- **内容键驱动的跨端断点续播** &mdash; 播放进度以 `(contentKey, episodeIndex)` 为主键并记录偏好线路，同集换线不丢进度、切集自动封存上一集进度。

### 内容发现、搜索与 AI 找片

- **首页与豆瓣片库（`/`、`/douban`）** &mdash; 继续观看、收藏夹、热门电影/剧集/综艺榜单与分类浏览。
- **可选 TMDB 增强与 `/discover` 筛选片库** &mdash; 配置 `TMDB_READ_TOKEN` 或 `TMDB_API_KEY` 后，首页 Hero 展示 16:9 横版剧照与简介（`/api/tmdb/hero`），并启用 `/discover` 多维筛选（电影/剧集、多选类型、年份/年代、评分、语言、排序、无限滚动，支持中文名未命中时自动回退原名搜索，详见 [TMDB 接入文档](docs/integrations/tmdb.md)）。未配置时自动降级，不影响基础功能。
- **多源聚合搜索与 AI 找片助手（`/search`）** &mdash; 支持聚合展示、分类筛选、相关性排序与短时缓存；可选接入 OpenAI 兼容模型，将模糊描述转化为候选片名并分组检索，支持保存找片历史与用户/IP/全站每日配额限制。
- **基于内容的相关推荐** &mdash; 播放页下方展示「相关推荐」，结合豆瓣“喜欢这部作品的人也喜欢”与类型标签兜底（[ADR 0005](docs/adr/0005-content-based-related-recommendation.md)）。

### 多端界面与电视模式

- **轻量影院视觉体系** &mdash; 桌面端、移动端与电视端共用语义配色与组件状态，支持浅色/深色主题平滑切换（View Transitions）。
- **原生级电视模式（`?tv=1`）** &mdash; 覆盖 `/`、`/search`、`/history`、`/play`、`/douban`、`/discover`、`/settings`、`/admin` 全链路，提供大屏 10-foot 排版、遥控方向键焦点管理与长列表自动懒加载，并与 Web 端共享同一套播放会话与恢复逻辑（[ADR 0008](docs/adr/0008-tv-mode-as-playback-interaction-adapter.md)）。
- **PWA** &mdash; 支持安装为桌面或移动端应用。

### 多用户、管理后台与可观测性

- **独立设置页（`/settings`）与全宽管理后台（`/admin`）** &mdash; 个人偏好、外观、电视模式开关、修改密码与站点管理职责清晰分离。
- **六大管理模块（`/admin`）** &mdash; 站点配置、视频源管理（增删改、拖拽排序、导入导出、启停）、用户管理、注册邀请码（一键复制 `/login?inviteCode=...` 链接）、AI 用量监控、播放质量与调试看板（起播/QoE 指标、单次会话日志按需读取、Cron 线路排名对照实验）。
- **Cloudflare 源站优选与定时巡检 Worker** &mdash; 可选启用基于 D1 的线路评分、实时播放反馈（`/api/source-feedback`、`/api/source-preference`）以及独立 Cron Worker（`workers/source-ranking-cron/`）。
- **多存储后端** &mdash; 支持 `localstorage`（单用户）、`d1`（Cloudflare D1）、`redis`、`kvrocks`、`upstash`。

### 安全防护与生态兼容

- **认证与防滥用** &mdash; PBKDF2-SHA256 密码哈希（100,000 次迭代）、HMAC-SHA256 `httpOnly` 会话 Cookie、注册与登录可选 Cloudflare Turnstile 人机验证、邀请码门控、注册 IP 限流及基于 D1 的登录失败限流。
- **TVBox 与 OrionTV 兼容** &mdash; 提供标准 TVBox JSON/Base64 配置端点（`/api/tvbox`、`/api/parse`），全站 API 默认开启 CORS，支持 Android TV 端 [OrionTV](https://github.com/zimplexing/OrionTV)。

## 界面预览

> 以下为「轻量影院」设计预览图（使用演示片单）。

<div align="center">
  <img src="ui/light-cinema-2026-10-19/desktop.png" alt="桌面端界面预览" width="840" />
  <p><em>桌面端 Web</em></p>

  <img src="ui/light-cinema-2026-10-19/mobile.png" alt="移动端界面预览" width="840" />
  <p><em>移动端 Web</em></p>

  <img src="ui/light-cinema-2026-10-19/tv.png" alt="电视模式界面预览" width="840" />
  <p><em>电视模式（遥控器交互）</em></p>
</div>

## 技术栈

| 分类       | 技术与依赖                                                                           |
| ---------- | ------------------------------------------------------------------------------------ |
| 框架       | Next.js 14 (App Router) &middot; React 18 &middot; TypeScript 4.9                    |
| UI 与样式  | Tailwind CSS 3 &middot; Framer Motion &middot; Headless UI &middot; dnd-kit          |
| 播放器     | ArtPlayer 5 &middot; HLS.js 1.6（桌面 / Android / iOS 17.1+ MMS）                    |
| 数据校验   | Zod                                                                                  |
| 认证与安全 | PBKDF2-SHA256 &middot; HMAC-SHA256 &middot; Cloudflare Turnstile                     |
| 存储后端   | LocalStorage &middot; Cloudflare D1 &middot; Redis &middot; Kvrocks &middot; Upstash |
| 工程质量   | ESLint &middot; Prettier &middot; Jest &middot; Testing Library &middot; Husky       |
| 运行与构建 | pnpm 10.12 &middot; Node.js 20（Docker/CI）/ 22（`.nvmrc`）&middot; next-pwa         |
| 部署形态   | Cloudflare Pages (+ Workers) &middot; Docker &middot; Vercel                         |

## 快速开始

### 本地开发

环境要求：**Node.js 20+**（`.nvmrc` 为 `v22.23.2`）与 **pnpm 10.12.4**（可通过 `corepack enable` 激活）。

```bash
git clone https://github.com/xiqiuqiu/KatelyaTVLocal.git
cd KatelyaTVLocal

pnpm install
cp .env.example .env.local
# 编辑 .env.local：配置 PASSWORD（多用户模式同时配置 AUTH_SIGNING_SECRET）
# 编辑 config.json：添加你的 Apple CMS V10 视频源

pnpm dev
```

访问 `http://localhost:3000`（在地址后追加 `?tv=1` 可直接体验电视模式）。

### 常用命令

```bash
pnpm dev                # 生成运行时配置与 manifest 并启动开发服务器
pnpm build              # Next.js 生产构建
pnpm pages:build        # Cloudflare Pages 构建（@cloudflare/next-on-pages）
pnpm typecheck          # TypeScript 类型检查（tsc --noEmit）
pnpm lint:strict        # 零警告 ESLint 检查
pnpm test:ci            # 串行执行 Jest 测试套件
pnpm check:ci           # 顺序执行 gen:runtime + typecheck + lint:strict + test:ci
pnpm format:check       # 检查 Prettier 代码格式
```

## 部署指南

### 部署方案对比

| 方案                     | 难度 | 多用户 | 完整 D1 特性\* | 适用场景                      |
| ------------------------ | ---- | ------ | -------------- | ----------------------------- |
| Cloudflare Pages + D1    | 中等 | 是     | 是             | 推荐方案，功能最完整          |
| Docker + Redis / Kvrocks | 中等 | 是     | 部分           | 自建服务器 / NAS / 家庭局域网 |
| Docker（单容器）         | 简单 | 否     | 否             | 个人快速自托管                |
| Vercel                   | 简单 | 否     | 否             | 无需服务器快速试用            |

\* _完整 D1 特性包含：Cloudflare 源站优选、播放质量与调试日志看板、站点共享广告跳过时间窗、注册邀请/防滥用表与登录失败限流。_

---

### Cloudflare Pages + D1（推荐）

1. Fork 或在 **Cloudflare 控制台 &rarr; Workers &amp; Pages &rarr; 创建 &rarr; Pages** 中连接本仓库。
2. 配置构建参数：
   - **构建命令：** `pnpm install && pnpm pages:build`
   - **输出目录：** `.vercel/output/static`
   - **Node.js 版本：** `20`（设置 `NODE_VERSION=20`）
   - **兼容性标志：** `nodejs_compat`（参考 `wrangler.toml.example`）
3. 创建 D1 数据库，在 Pages 项目中绑定为 `DB`，并初始化表结构：
   - 基础建表：执行 [D1 初始化 SQL](docs/D1初始化.md)（或 [specs/notes/2026-01-01-d1-initialization.md](specs/notes/2026-01-01-d1-initialization.md)）。
   - 增量迁移：按时间顺序执行 [`migrations/`](migrations/) 目录下的 SQL 文件（可通过 `wrangler d1 execute <db-name> --file=migrations/<file>.sql` 或 Cloudflare D1 控制台执行），详见 [D1 迁移指南](specs/notes/2026-05-09-d1-migration.md)。
4. 配置环境变量（`NEXT_PUBLIC_STORAGE_TYPE=d1`、`USERNAME`、`PASSWORD`、`AUTH_SIGNING_SECRET`，以及可选的 `TMDB_READ_TOKEN`、Turnstile、AI 找片、源站优选等变量）并部署。

#### 可选：部署源站巡检 Cron Worker

如需定时触发 `/api/cron` 进行源站健康巡检，可部署 [`workers/source-ranking-cron/`](workers/source-ranking-cron/)：

```bash
cp workers/source-ranking-cron/wrangler.toml.example workers/source-ranking-cron/wrangler.toml
# 修改 CRON_TARGET_URL，并在 Pages 与 Worker 两端将 CRON_API_TOKEN 配置为 Secret
pnpm cf:cron:dry-run
pnpm cf:cron:deploy
```

---

### Docker

仓库内置多阶段 `Dockerfile`（Node 20 Alpine、`standalone` 输出、非 root 运行），并通过 GitHub Actions 构建 `linux/amd64` / `linux/arm64` 双架构镜像至 `ghcr.io/<owner>/katelyatv`。

#### 本地构建并运行

```bash
docker build --build-arg PLAYBACK_RELEASE_ID=$(git rev-parse --short HEAD) -t reelfind:local .

docker run -d \
  --name reelfind \
  -p 3000:3000 \
  --env PASSWORD=your_password \
  -v /path/to/config.json:/app/config.json:ro \
  --restart unless-stopped \
  reelfind:local
```

也可直接拉取你仓库 CI 发布的镜像（如 `ghcr.io/xiqiuqiu/katelyatv:latest`）。

#### Docker Compose（Redis）

```yaml
services:
  reelfind:
    image: ghcr.io/xiqiuqiu/katelyatv:latest
    container_name: reelfind
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=your_strong_password
      - AUTH_SIGNING_SECRET=your_long_random_secret
      - NEXT_PUBLIC_STORAGE_TYPE=redis
      - REDIS_URL=redis://reelfind-redis:6379
      - NEXT_PUBLIC_ENABLE_REGISTER=true
    volumes:
      - ./config.json:/app/config.json:ro
    depends_on:
      reelfind-redis:
        condition: service_healthy
    restart: unless-stopped

  reelfind-redis:
    image: redis:7-alpine
    container_name: reelfind-redis
    command: redis-server --appendonly yes --maxmemory 256mb --maxmemory-policy allkeys-lru
    volumes:
      - reelfind-redis-data:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 10s
      timeout: 3s
      retries: 3
    restart: unless-stopped

volumes:
  reelfind-redis-data:
```

#### Docker Compose（Kvrocks）

如需基于 RocksDB 的高可靠持久化存储，可使用 [`docker-compose.kvrocks.local.yml`](docker-compose.kvrocks.local.yml)（本地构建）或 [`docker-compose.kvrocks.yml`](docker-compose.kvrocks.yml)，参考 `.env.kvrocks.example` 配置 `USERNAME`、`PASSWORD`、`AUTH_SIGNING_SECRET` 与 `KVROCKS_PASSWORD`。

---

### Vercel

1. Fork 本仓库并在 Vercel 中导入。
2. 配置环境变量 `PASSWORD`。
3. 部署即可。

> Vercel 默认使用 `localstorage`（浏览器单用户本地存储）；如需多用户，可结合 Upstash Redis 等外部存储。

## 视频源配置

ReelFind 使用标准 Apple CMS V10 JSON 接口。在项目根目录配置 `config.json`：

```json
{
  "cache_time": 7200,
  "api_site": {
    "example": {
      "api": "https://example.com/api.php/provide/vod",
      "name": "示例源",
      "detail": "https://example.com"
    }
  }
}
```

- `cache_time`：接口缓存时间（秒）。
- `api_site.<key>`：
  - `api`：Apple CMS V10 VOD JSON 接口根地址。
  - `name`：显示名称。
  - `detail`：（可选）需要抓包解析详情页时的 HTML 地址。

> **配置加载规则：** Docker 模式（`DOCKER_ENV=true`）下每次从文件系统运行时读取 `config.json`；Vercel 与 Cloudflare Pages 在构建阶段通过 `scripts/convert-config.js` 将其编译为 `src/lib/runtime.ts`。非 `localstorage` 模式下，`/admin` 后台保存的源配置会持久化至数据库并覆盖文件配置，无需重启。

## 环境变量

完整注释模板见 [`.env.example`](.env.example)。

### 核心配置

| 变量                  | 说明                                                       | 默认值       |
| --------------------- | ---------------------------------------------------------- | ------------ |
| `PASSWORD`            | 站点访问 / 站长密码（**必填**）                            | （空）       |
| `AUTH_SIGNING_SECRET` | 会话 Cookie HMAC-SHA256 签名密钥（非 `localstorage` 必填） | （空）       |
| `USERNAME`            | 站长用户名（非 `localstorage` 模式）                       | （空）       |
| `SITE_NAME`           | 站点显示名称                                               | `ReelFind`   |
| `ANNOUNCEMENT`        | 全站公告文案                                               | （免责声明） |
| `DOCKER_ENV`          | Docker 中设为 `true` 以运行时读取 `config.json`            | （空）       |

### 存储配置

| 变量                          | 说明                                | 可选值                                              | 默认值         |
| ----------------------------- | ----------------------------------- | --------------------------------------------------- | -------------- |
| `NEXT_PUBLIC_STORAGE_TYPE`    | 存储后端                            | `localstorage`、`d1`、`redis`、`kvrocks`、`upstash` | `localstorage` |
| `REDIS_URL`                   | Redis 连接地址                      | 连接 URL                                            | （空）         |
| `KVROCKS_URL`                 | Kvrocks 连接地址                    | 连接 URL                                            | （空）         |
| `KVROCKS_PASSWORD`            | Kvrocks 密码                        | 字符串                                              | （空）         |
| `KVROCKS_DATABASE`            | Kvrocks 数据库编号                  | `0`&ndash;`15`                                      | `0`            |
| `UPSTASH_URL`                 | Upstash Redis REST URL              | URL                                                 | （空）         |
| `UPSTASH_TOKEN`               | Upstash Redis REST Token            | Token                                               | （空）         |
| `NEXT_PUBLIC_ENABLE_REGISTER` | 允许用户注册（仅非 `localstorage`） | `true` / `false`                                    | `false`        |

### TMDB 元数据与筛选片库（可选）

| 变量              | 说明                                                         | 默认值 |
| ----------------- | ------------------------------------------------------------ | ------ |
| `TMDB_READ_TOKEN` | TMDB v4 Read Access Token（推荐，走 `Authorization` 请求头） | （空） |
| `TMDB_API_KEY`    | TMDB v3 API Key（未配置 `TMDB_READ_TOKEN` 时生效）           | （空） |

> 留空时 `/api/tmdb/*` 返回 `503`，前端自动回退豆瓣数据与海报。国内网络建议同时设置构建期变量 `NEXT_PUBLIC_IMAGE_PROXY=/api/image-proxy?url=`。

### 搜索与代理

| 变量                          | 说明                      | 默认值 |
| ----------------------------- | ------------------------- | ------ |
| `NEXT_PUBLIC_SEARCH_MAX_PAGE` | 每个源最大搜索拉取页数    | `5`    |
| `NEXT_PUBLIC_IMAGE_PROXY`     | 浏览器端图片代理 URL 前缀 | （空） |
| `NEXT_PUBLIC_DOUBAN_PROXY`    | 浏览器端豆瓣接口代理前缀  | （空） |
| `NEXT_PUBLIC_SOURCE_PROBE`    | 浏览器端源站探测代理前缀  | （空） |

### 注册与登录安全

| 变量                                   | 说明                             | 默认值                   |
| -------------------------------------- | -------------------------------- | ------------------------ |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`       | Cloudflare Turnstile 站点密钥    | （空）                   |
| `TURNSTILE_SECRET_KEY`                 | Cloudflare Turnstile 服务端密钥  | （空）                   |
| `REGISTER_TURNSTILE_REQUIRED`          | 注册时强制 Turnstile 验证        | `true`                   |
| `NEXT_PUBLIC_REGISTER_INVITE_REQUIRED` | 注册页显示邀请码输入框           | `false`                  |
| `REGISTER_INVITE_REQUIRED`             | 服务端强制校验邀请码             | `true`                   |
| `REGISTER_PASSWORD_MIN_LENGTH`         | 注册密码最小长度                 | `8`                      |
| `REGISTER_IP_WINDOW_SECONDS`           | 注册 IP 限流时间窗口（秒）       | `3600`                   |
| `REGISTER_IP_WINDOW_LIMIT`             | 每 IP 每窗口最大注册次数         | `3`                      |
| `LOGIN_TURNSTILE_REQUIRED`             | 登录前强制 Turnstile 验证        | `false`                  |
| `LOGIN_RATE_WINDOW_SECONDS`            | 登录失败限流窗口（秒）           | `900`                    |
| `LOGIN_RATE_WINDOW_LIMIT`              | 每 IP + 用户名窗口内最大失败次数 | `0`（关闭；D1 建议 `5`） |

> 启用非零 `LOGIN_RATE_WINDOW_LIMIT` 前，须先在 D1 执行 `migrations/2026-07-23_login_security_events.sql`。未绑定 D1 时启用登录限流会以 HTTP 500 失败关闭。

### AI 找片助手（可选）

| 变量                            | 说明                                    | 默认值                      |
| ------------------------------- | --------------------------------------- | --------------------------- |
| `AI_FIND_ENABLED`               | 启用 AI 找片助手                        | `false`                     |
| `AI_BASE_URL`                   | OpenAI 兼容 API 地址                    | `https://api.openai.com/v1` |
| `AI_API_KEY`                    | 服务端 API Key                          | （空）                      |
| `AI_MODEL`                      | 模型名称                                | （空）                      |
| `AI_TEMPERATURE`                | 采样温度（`0`&ndash;`2`）               | `0.2`                       |
| `AI_REQUEST_TIMEOUT_MS`         | 单次请求超时（毫秒）                    | `20000`                     |
| `AI_MAX_TOKENS`                 | 最大返回 Token 数                       | `800`                       |
| `AI_THINKING_MODE`              | 思考模式：`auto`、`enabled`、`disabled` | `auto`                      |
| `AI_MAX_RESULTS`                | 每次最多生成候选片名数                  | `5`                         |
| `AI_MAX_TOOL_ROUNDS`            | 最大工具调用轮次（`0`&ndash;`8`）       | `4`                         |
| `AI_WEB_SEARCH_ENABLED`         | 启用可选联网搜索工具                    | `false`                     |
| `AI_WEB_SEARCH_PROVIDER`        | 联网搜索提供方标识                      | `none`                      |
| `AI_WEB_SEARCH_ENDPOINT`        | 联网搜索接口地址                        | （空）                      |
| `AI_WEB_SEARCH_API_KEY`         | 联网搜索 API Key                        | （空）                      |
| `AI_DAILY_LIMIT_PER_USER`       | 每用户每日找片次数                      | `20`                        |
| `AI_DAILY_LIMIT_PER_IP`         | 每 IP 每日找片次数                      | `60`                        |
| `AI_DAILY_LIMIT_GLOBAL`         | 全站每日找片上限                        | `500`                       |
| `AI_GROUP_DAILY_LIMIT_PER_USER` | 每用户每日候选分组搜索次数              | `100`                       |
| `AI_GROUP_DAILY_LIMIT_PER_IP`   | 每 IP 每日候选分组搜索次数              | `300`                       |
| `AI_GROUP_DAILY_LIMIT_GLOBAL`   | 全站每日候选分组搜索上限                | `2500`                      |
| `AI_CACHE_TTL_SECONDS`          | AI 搜索缓存 TTL（秒）                   | `1800`                      |
| `AI_FIND_DEBUG`                 | 输出服务端调试日志                      | `false`                     |

### Cloudflare 源站优选与质量基线

| 变量                                 | 说明                                      | 默认值  |
| ------------------------------------ | ----------------------------------------- | ------- |
| `SOURCE_RANKING_ENABLED`             | 启用 D1 源站优选                          | `false` |
| `NEXT_PUBLIC_SOURCE_RANKING_ENABLED` | 向前端暴露优选启用状态                    | `false` |
| `SOURCE_RANKING_FALLBACK_TO_LIVE`    | D1 无数据时降级至实时探测                 | `true`  |
| `SOURCE_RANKING_CRON_ENABLED`        | 启用 `/api/cron` 定时健康巡检             | `false` |
| `SOURCE_RANKING_EXPERIMENT_ENABLED`  | 启用首源自动选择的 Cron 排名对照实验      | `false` |
| `SOURCE_RANKING_PLAYBACK_ORIGIN`     | Cron CORS 探测使用的显式播放站点 Origin   | （空）  |
| `CRON_API_TOKEN`                     | 开启 Cron 时 `/api/cron` 必需认证 Token   | （空）  |
| `NEXT_PUBLIC_PLAYBACK_RELEASE_ID`    | 播放质量基线的版本/提交标识               | 自动    |
| `NEXT_PUBLIC_PLAYBACK_DEPLOYMENT`    | 部署环境标识（`production`/`preview` 等） | 自动    |

### 部署验证

部署完成后可访问 `/api/server-config` 检查生效配置；非 `localstorage` 模式可登录管理员账号访问 `/admin`。

## TVBox 与 OrionTV

- **TVBox 接口：**
  - `GET /api/tvbox?format=json` &mdash; TVBox JSON 配置
  - `GET /api/tvbox?format=base64` &mdash; Base64 编码配置
  - `GET /api/parse?url=<video_url>` &mdash; 视频地址解析
  - 详情见 [TVBox 集成设计文档](specs/features/2026-05-01-tvbox-integration.md)
- **OrionTV（Android TV）：** 在 [OrionTV](https://github.com/zimplexing/OrionTV) 中填写部署地址与密码即可使用，所有 API 路由默认支持 CORS。

## 目录结构

```text
src/
  app/            页面（/、/discover、/douban、/search、/play、/history、/settings、/admin、/login）
                  与 API 路由（/api/*）
  components/     通用 UI 基础组件、播放器界面、首页 Hero、AI 找片、电视导航、管理后台模块
  lib/            播放会话与恢复状态机、HLS 广告过滤/跳过、线路测速与优选、播放进度、
                  TMDB/豆瓣客户端、AI 找片、多后端存储适配（D1/Redis/Kvrocks/Upstash）
migrations/       Cloudflare D1 增量 SQL 迁移脚本
workers/          配套 Cloudflare Workers（source-ranking-cron）
docs/             架构决策记录（ADR）、交互规范、接入指南与工程经验包
specs/            功能设计文档、部署说明与安全审查记录
```

## 文档索引

- **领域与架构：** [GLOSSARY.md](GLOSSARY.md) &middot; [架构决策记录（`docs/adr/`）](docs/adr/) &middot; [质量验收规范（`REVIEW.md`）](REVIEW.md)
- **核心功能与集成：**
  - [TMDB 接入与 `/discover` 筛选片库](docs/integrations/tmdb.md)
  - [电视模式播放交互规范](docs/specs/tv-playback-interaction.md)
  - [播放页相关推荐规范](docs/specs/play-related-recommendation.md)
  - [AI 找片助手](specs/features/2026-05-16-ai-find-assistant.md)
  - [Cloudflare 源站优选](specs/features/2026-05-09-cloudflare-source-ranking.md)
  - [TVBox 集成](specs/features/2026-05-01-tvbox-integration.md)
- **运维与安全：**
  - [D1 初始化 SQL](docs/D1初始化.md) &middot; [D1 迁移指南](specs/notes/2026-05-09-d1-migration.md)
  - [安全审查记录](specs/notes/2026-05-11-security-review.md) &middot; [认证安全加固设计](specs/research/2026-05-11-auth-security-hardening-design.md)
  - [部署兼容性说明](specs/notes/2026-01-01-deployment-compatibility.md) &middot; [Docker 故障排查](specs/notes/2025-09-03-docker-troubleshooting.md)

## 安全与免责声明

- 请务必设置强密码 `PASSWORD`；非 `localstorage` 模式必须单独设置随机 `AUTH_SIGNING_SECRET`。
- 请保持私人实例私密，勿在公开场合分享地址；开放注册时建议同时启用 Turnstile 与邀请码。
- 本项目仅供学习与个人自用，用户需自行负责视频源配置并遵守当地法律法规。
- _This product uses the TMDB API but is not endorsed or certified by TMDB._

## 许可证

[MIT](LICENSE)

## 致谢

- [LunaTV (MoonTV)](https://github.com/MoonTechLab/LunaTV) &mdash; 原始项目与社区
- [LibreTV](https://github.com/LibreSpark/LibreTV) &mdash; 灵感来源
- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) &mdash; 初始脚手架
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) 与 [HLS.js](https://github.com/video-dev/hls.js) &mdash; Web 视频播放引擎
- [TMDB](https://www.themoviedb.org/) &mdash; 可选影视元数据与片库筛选接口
