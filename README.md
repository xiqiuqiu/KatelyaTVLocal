<div align="center">
  <img src="public/logo.png" alt="ReelFind Logo" width="128" />

  <h1>ReelFind</h1>
  <p><strong>Self-hosted multi-source streaming aggregator &amp; Web / TV player</strong></p>
  <p>
    Built with <code>Next.js 14</code> &middot; <code>TypeScript 4.9</code> &middot;
    <code>Tailwind CSS 3</code> &middot; <code>ArtPlayer</code> + <code>HLS.js</code>
  </p>
  <p>Evolved from MoonTV / KatelyaTV &middot; Desktop, Mobile &amp; TV Remote-First</p>

  <p>
    <a href="README_CN.md">中文文档</a> |
    <a href="#features">Features</a> &middot;
    <a href="#previews">Previews</a> &middot;
    <a href="#quick-start">Quick Start</a> &middot;
    <a href="#deployment">Deployment</a> &middot;
    <a href="#environment-variables">Config</a> &middot;
    <a href="#documentation">Docs</a>
  </p>
</div>

## Overview

ReelFind (`KatelyaTVLocal`) is a self-hosted video discovery and playback web application that aggregates user-configured Apple CMS V10 video sources into a unified viewing experience across desktop browsers, phones, tablets, and TV browsers.

> **Notice:** No built-in video sources are bundled. Configure your own Apple CMS V10 source APIs in `config.json` or via the `/admin` panel.

## Features

### Playback & Continuous Viewing

- **Unified HLS.js playback across platforms** &mdash; Powered by ArtPlayer + HLS.js on Desktop, Android, and **iOS/iPadOS 17.1+ via Apple `ManagedMediaSource` (MMS)**.
  > **Apple compatibility note:** The legacy native HLS runtime has been retired ([ADR 0006](docs/adr/0006-apple-playback-unified-on-hlsjs-mms.md)). Devices on iOS/iPadOS 16 or earlier are unsupported, and AirPlay is unavailable because MMS requires `disableRemotePlayback = true`.
- **Fast startup &amp; progressive probing** &mdash; Tiered early-return streaming search (`/api/search/tiered`) lets playback start on the first confirmed playable source batch while remaining candidates are probed in the background with media-URL deduplication.
- **Next-episode prewarm** &mdash; L2a next-episode prewarming prepares upcoming episode manifests/segments ahead of time without competing with active buffering.
- **Intent-safe stall recovery (`R0`&ndash;`R3`)** &mdash; Command-driven Playback Session with explicit **Playback Intent** ensures manual pause, scrubbing, or source switching is never hijacked. Transient stalls self-heal silently (`R1` in-place recovery &rarr; `R2` segment-scaled bad-point escape), while expectation-changing automatic source failover (`R3`) is disclosed with an undo bar and an in-player failure state when all candidates are exhausted ([ADR 0001](docs/adr/0001-command-driven-playback-session.md), [ADR 0007](docs/adr/0007-segment-scaled-escape-and-recovery-disclosure.md)).
- **Crowd-sourced ad skip + HLS ad filtering** &mdash; Combines manifest-level HLS ad filtering with deployment-shared **Ad Skip Windows** (`/api/ad-skip-windows`) driven by user mark/undo confirmations and graduated trust tiers (observe &rarr; recoverable auto-skip with undo &rarr; silent auto-skip) ([ADR 0004](docs/adr/0004-crowd-sourced-recoverable-ad-skip.md)).
- **Content-keyed watch progress** &mdash; Cross-device resume keyed by `(contentKey, episodeIndex)` with route preferences so switching sources keeps episode progress intact.

### Discovery, Search & AI Find

- **Home &amp; Douban catalog (`/`, `/douban`)** &mdash; Continue watching, favorites, hot movies/TV/variety rails, and category browsing.
- **Optional TMDB enrichment &amp; `/discover` filter catalog** &mdash; When `TMDB_READ_TOKEN` or `TMDB_API_KEY` is configured, Home Hero displays 16:9 widescreen backdrops and metadata (`/api/tmdb/hero`), and `/discover` unlocks multi-facet filtering by media type, genres, release year/decade, rating, original language, and sort order with infinite scroll and automatic original-title fallback search ([TMDB integration guide](docs/integrations/tmdb.md)). Gracefully degrades when unconfigured.
- **Aggregated search &amp; AI Find Assistant (`/search`)** &mdash; Multi-source aggregated search with category tabs, relevance ranking, and short-TTL caching. Optional OpenAI-compatible **AI Find Assistant** turns natural-language descriptions into candidate titles, runs grouped source searches, saves query history, and enforces per-user/IP/global daily quotas.
- **Content-based Related Recommendations** &mdash; Play-page recommendations derived from Douban "also-liked" with genre-tag fallback ([ADR 0005](docs/adr/0005-content-based-related-recommendation.md)).

### Multi-Device UI & TV Mode

- **Light Cinema design system** &mdash; Shared design tokens, light/dark themes with View Transitions, and responsive layouts across Desktop, Mobile, and TV.
- **First-class TV Mode (`?tv=1`)** &mdash; D-pad remote focus management, 10-foot typography, and automatic lazy-loading across `/`, `/search`, `/history`, `/play`, `/douban`, `/discover`, `/settings`, and `/admin` while sharing the exact same playback session engine as Web Mode ([ADR 0008](docs/adr/0008-tv-mode-as-playback-interaction-adapter.md)).
- **PWA** &mdash; Installable on desktop and mobile browsers.

### Multi-User, Admin & Observability

- **Dedicated `/settings` &amp; full-width `/admin`** &mdash; User settings (appearance, TV mode toggle, playback preferences, password change) are cleanly separated from the admin console.
- **Six admin modules (`/admin`)** &mdash; Site Config, Video Sources (CRUD, drag-to-reorder, import/export, enable/disable), Users, Registration Invites (with copyable `/login?inviteCode=...` links), AI Usage, and Playback Quality &amp; Debug (startup/QoE dashboards, per-attempt diagnostics, on-demand debug logs, and Cron ranking A/B experiments).
- **Cloudflare Source Ranking &amp; Cron Worker** &mdash; Optional D1-backed source health scoring, live playback feedback (`/api/source-feedback`, `/api/source-preference`), and a companion Cron Worker (`workers/source-ranking-cron/`).
- **Multiple storage backends** &mdash; `localstorage` (single-user), `d1` (Cloudflare D1), `redis`, `kvrocks`, and `upstash`.

### Security & Ecosystem

- **Auth &amp; abuse protection** &mdash; PBKDF2-SHA256 password hashing (100,000 iterations), HMAC-SHA256 `httpOnly` session cookies, Cloudflare Turnstile on registration and optional login, invite-code registration gating, IP registration rate limits, and D1-backed failed-login throttling.
- **TVBox &amp; OrionTV compatibility** &mdash; Standard TVBox JSON/Base64 config endpoints (`/api/tvbox`, `/api/parse`) and CORS-enabled APIs for [OrionTV](https://github.com/zimplexing/OrionTV) on Android TV.

## Previews

> Design previews (`Light Cinema` system) using demo titles.

<div align="center">
  <img src="ui/light-cinema-2026-10-19/desktop.png" alt="Desktop UI Preview" width="840" />
  <p><em>Desktop Web</em></p>

  <img src="ui/light-cinema-2026-10-19/mobile.png" alt="Mobile UI Preview" width="840" />
  <p><em>Mobile Web</em></p>

  <img src="ui/light-cinema-2026-10-19/tv.png" alt="TV Mode UI Preview" width="840" />
  <p><em>TV Mode (Remote Control)</em></p>
</div>

## Tech Stack

| Category            | Technologies                                                                         |
| ------------------- | ------------------------------------------------------------------------------------ |
| Framework           | Next.js 14 (App Router) &middot; React 18 &middot; TypeScript 4.9                    |
| UI &amp; Style      | Tailwind CSS 3 &middot; Framer Motion &middot; Headless UI &middot; dnd-kit          |
| Player              | ArtPlayer 5 &middot; HLS.js 1.6 (Desktop / Android / iOS 17.1+ MMS)                  |
| Validation          | Zod                                                                                  |
| Auth                | PBKDF2-SHA256 &middot; HMAC-SHA256 &middot; Cloudflare Turnstile                     |
| Storage             | LocalStorage &middot; Cloudflare D1 &middot; Redis &middot; Kvrocks &middot; Upstash |
| Quality             | ESLint &middot; Prettier &middot; Jest &middot; Testing Library &middot; Husky       |
| Runtime &amp; Build | pnpm 10.12 &middot; Node.js 20 (Docker/CI) / 22 (`.nvmrc`) &middot; next-pwa         |
| Deploy              | Cloudflare Pages (+ Workers) &middot; Docker &middot; Vercel                         |

## Quick Start

### Local Development

Prerequisites: **Node.js 20+** (`.nvmrc` pins `v22.23.2`) and **pnpm 10.12.4** (`corepack enable`).

```bash
git clone https://github.com/xiqiuqiu/KatelyaTVLocal.git
cd KatelyaTVLocal

pnpm install
cp .env.example .env.local
# Edit .env.local: set PASSWORD (and AUTH_SIGNING_SECRET for multi-user modes)
# Edit config.json: add your Apple CMS V10 video sources

pnpm dev
```

Open `http://localhost:3000` (or append `?tv=1` to preview TV Mode).

### Useful Scripts

```bash
pnpm dev                # Generate runtime/manifest and start Next.js dev server
pnpm build              # Production Next.js build
pnpm pages:build        # Build for Cloudflare Pages (@cloudflare/next-on-pages)
pnpm typecheck          # TypeScript check (tsc --noEmit)
pnpm lint:strict        # ESLint with --max-warnings=0
pnpm test:ci            # Run Jest suite serially
pnpm check:ci           # gen:runtime + typecheck + lint:strict + test:ci
pnpm format:check       # Check Prettier formatting
```

## Deployment

### Platform Comparison

| Platform               | Difficulty | Multi-User | Full D1 Features\* | Best For                             |
| ---------------------- | ---------- | ---------- | ------------------ | ------------------------------------ |
| Cloudflare Pages + D1  | Medium     | Yes        | Yes                | Recommended full-featured deployment |
| Docker + Redis/Kvrocks | Medium     | Yes        | Partial            | Self-hosted server / NAS / home lab  |
| Docker (single)        | Easy       | No         | No                 | Personal quick self-hosting          |
| Vercel                 | Easy       | No         | No                 | Quick trial without a server         |

\* _Full D1 features include Cloudflare Source Ranking, Playback Quality & Debug analytics, shared Ad Skip Windows, registration invite/abuse tables, and failed-login rate limiting._

---

### Cloudflare Pages + D1 (Recommended)

1. Fork or connect this repository in **Cloudflare Dashboard &rarr; Workers &amp; Pages &rarr; Create &rarr; Pages**.
2. Configure build settings:
   - **Build command:** `pnpm install && pnpm pages:build`
   - **Output directory:** `.vercel/output/static`
   - **Node.js version:** `20` (set `NODE_VERSION=20`)
   - **Compatibility flag:** `nodejs_compat` (see `wrangler.toml.example`)
3. Create a D1 database, bind it to the Pages project as `DB`, and initialize the schema:
   - Base tables: run the SQL in [D1 Initialization](docs/D1初始化.md) (or [specs/notes/2026-01-01-d1-initialization.md](specs/notes/2026-01-01-d1-initialization.md)).
   - Incremental migrations: apply the SQL files in [`migrations/`](migrations/) in chronological order (e.g. via `wrangler d1 execute <db-name> --file=migrations/<file>.sql` or Cloudflare D1 Console). See [D1 Migration Guide](specs/notes/2026-05-09-d1-migration.md).
4. Configure environment variables (`NEXT_PUBLIC_STORAGE_TYPE=d1`, `USERNAME`, `PASSWORD`, `AUTH_SIGNING_SECRET`, plus optional `TMDB_READ_TOKEN`, Turnstile, AI Find, and Source Ranking variables) and deploy.

#### Optional: Source Ranking Cron Worker

To run scheduled source health checks against `/api/cron`, configure and deploy the companion worker in [`workers/source-ranking-cron/`](workers/source-ranking-cron/):

```bash
cp workers/source-ranking-cron/wrangler.toml.example workers/source-ranking-cron/wrangler.toml
# Edit CRON_TARGET_URL, set CRON_API_TOKEN as a secret on both Pages and the Worker
pnpm cf:cron:dry-run
pnpm cf:cron:deploy
```

---

### Docker

The repository includes a multi-stage `Dockerfile` (Node 20 Alpine, `standalone` output, non-root user) and GitHub Actions workflows that build multi-arch (`linux/amd64`, `linux/arm64`) images to `ghcr.io/<owner>/katelyatv`.

#### Build & run locally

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

Or pull a prebuilt image published by your repository workflow (`ghcr.io/xiqiuqiu/katelyatv:latest`).

#### Docker Compose (Redis)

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

#### Docker Compose (Kvrocks)

For RocksDB-backed persistent storage, use [`docker-compose.kvrocks.local.yml`](docker-compose.kvrocks.local.yml) (local build) or [`docker-compose.kvrocks.yml`](docker-compose.kvrocks.yml) together with `.env.kvrocks.example` (be sure to configure `USERNAME`, `PASSWORD`, `AUTH_SIGNING_SECRET`, and `KVROCKS_PASSWORD`).

---

### Vercel

1. Fork this repository and import it into Vercel.
2. Add the environment variable `PASSWORD`.
3. Deploy.

> Vercel deployments default to `localstorage` (single-user browser storage) unless paired with an external backend such as Upstash Redis.

## Source Configuration

ReelFind uses standard Apple CMS V10 JSON APIs. Configure `config.json` at the project root:

```json
{
  "cache_time": 7200,
  "api_site": {
    "example": {
      "api": "https://example.com/api.php/provide/vod",
      "name": "Example Source",
      "detail": "https://example.com"
    }
  }
}
```

- `cache_time`: API cache TTL in seconds.
- `api_site.<key>`:
  - `api`: Apple CMS V10 VOD JSON API base URL.
  - `name`: Display name.
  - `detail`: _(optional)_ HTML detail page URL for sources requiring detail scraping.

> **Config loading behavior:** With `DOCKER_ENV=true`, `config.json` is loaded from disk at runtime. On Vercel and Cloudflare Pages, `scripts/convert-config.js` compiles `config.json` into `src/lib/runtime.ts` during build. In non-`localstorage` modes, source settings saved in `/admin` persist in the database and override file-based config without restart.

## Environment Variables

See [`.env.example`](.env.example) for an annotated template.

### Core

| Variable              | Description                                                                  | Default        |
| --------------------- | ---------------------------------------------------------------------------- | -------------- |
| `PASSWORD`            | Site access / owner password (**required**)                                  | _(empty)_      |
| `AUTH_SIGNING_SECRET` | HMAC-SHA256 secret for session cookies (**required** for non-`localstorage`) | _(empty)_      |
| `USERNAME`            | Owner username (non-`localstorage` modes)                                    | _(empty)_      |
| `SITE_NAME`           | Site display name                                                            | `ReelFind`     |
| `ANNOUNCEMENT`        | Site-wide announcement banner text                                           | _(disclaimer)_ |
| `DOCKER_ENV`          | Set to `true` in Docker to read `config.json` at runtime                     | _(empty)_      |

### Storage

| Variable                      | Description                                       | Values                                              | Default        |
| ----------------------------- | ------------------------------------------------- | --------------------------------------------------- | -------------- |
| `NEXT_PUBLIC_STORAGE_TYPE`    | Storage backend                                   | `localstorage`, `d1`, `redis`, `kvrocks`, `upstash` | `localstorage` |
| `REDIS_URL`                   | Redis connection URL                              | connection URL                                      | _(empty)_      |
| `KVROCKS_URL`                 | Kvrocks connection URL                            | connection URL                                      | _(empty)_      |
| `KVROCKS_PASSWORD`            | Kvrocks password                                  | string                                              | _(empty)_      |
| `KVROCKS_DATABASE`            | Kvrocks database index                            | `0`&ndash;`15`                                      | `0`            |
| `UPSTASH_URL`                 | Upstash Redis REST URL                            | URL                                                 | _(empty)_      |
| `UPSTASH_TOKEN`               | Upstash Redis REST token                          | token                                               | _(empty)_      |
| `NEXT_PUBLIC_ENABLE_REGISTER` | Allow user registration (non-`localstorage` only) | `true` / `false`                                    | `false`        |

### TMDB Metadata & Discover (Optional)

| Variable          | Description                                                     | Default   |
| ----------------- | --------------------------------------------------------------- | --------- |
| `TMDB_READ_TOKEN` | TMDB v4 Read Access Token (preferred; sent via `Authorization`) | _(empty)_ |
| `TMDB_API_KEY`    | TMDB v3 API Key (used if `TMDB_READ_TOKEN` is unset)            | _(empty)_ |

> Leave both empty to run without TMDB; `/api/tmdb/*` returns `503` and the UI automatically falls back to Douban metadata/posters. For reliable TMDB image loading on restricted networks, set `NEXT_PUBLIC_IMAGE_PROXY=/api/image-proxy?url=`.

### Search & Proxies

| Variable                      | Description                            | Default   |
| ----------------------------- | -------------------------------------- | --------- |
| `NEXT_PUBLIC_SEARCH_MAX_PAGE` | Max search pages fetched per source    | `5`       |
| `NEXT_PUBLIC_IMAGE_PROXY`     | Browser-side image proxy prefix        | _(empty)_ |
| `NEXT_PUBLIC_DOUBAN_PROXY`    | Browser-side Douban API proxy prefix   | _(empty)_ |
| `NEXT_PUBLIC_SOURCE_PROBE`    | Browser-side source probe proxy prefix | _(empty)_ |

### Registration & Login Security

| Variable                               | Description                           | Default              |
| -------------------------------------- | ------------------------------------- | -------------------- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`       | Cloudflare Turnstile site key         | _(empty)_            |
| `TURNSTILE_SECRET_KEY`                 | Cloudflare Turnstile secret key       | _(empty)_            |
| `REGISTER_TURNSTILE_REQUIRED`          | Require Turnstile on registration     | `true`               |
| `NEXT_PUBLIC_REGISTER_INVITE_REQUIRED` | Show invite code input on register UI | `false`              |
| `REGISTER_INVITE_REQUIRED`             | Enforce invite code server-side       | `true`               |
| `REGISTER_PASSWORD_MIN_LENGTH`         | Minimum password length               | `8`                  |
| `REGISTER_IP_WINDOW_SECONDS`           | Registration IP rate window (seconds) | `3600`               |
| `REGISTER_IP_WINDOW_LIMIT`             | Max registrations per IP per window   | `3`                  |
| `LOGIN_TURNSTILE_REQUIRED`             | Require Turnstile before login        | `false`              |
| `LOGIN_RATE_WINDOW_SECONDS`            | Failed-login rate window (seconds)    | `900`                |
| `LOGIN_RATE_WINDOW_LIMIT`              | Max failed logins per IP + username   | `0` (off; `5` on D1) |

> Before setting a nonzero `LOGIN_RATE_WINDOW_LIMIT`, apply `migrations/2026-07-23_login_security_events.sql` to D1. Login throttling fails closed (`500`) if enabled without D1.

### AI Find Assistant (Optional)

| Variable                        | Description                              | Default                     |
| ------------------------------- | ---------------------------------------- | --------------------------- |
| `AI_FIND_ENABLED`               | Enable AI Find Assistant                 | `false`                     |
| `AI_BASE_URL`                   | OpenAI-compatible API base URL           | `https://api.openai.com/v1` |
| `AI_API_KEY`                    | Server-side API key                      | _(empty)_                   |
| `AI_MODEL`                      | Model identifier                         | _(empty)_                   |
| `AI_TEMPERATURE`                | Sampling temperature (`0`&ndash;`2`)     | `0.2`                       |
| `AI_REQUEST_TIMEOUT_MS`         | Request timeout in ms                    | `20000`                     |
| `AI_MAX_TOKENS`                 | Max response tokens                      | `800`                       |
| `AI_THINKING_MODE`              | `auto`, `enabled`, or `disabled`         | `auto`                      |
| `AI_MAX_RESULTS`                | Max candidate titles per query           | `5`                         |
| `AI_MAX_TOOL_ROUNDS`            | Max tool-calling rounds (`0`&ndash;`8`)  | `4`                         |
| `AI_WEB_SEARCH_ENABLED`         | Enable optional web-search tool          | `false`                     |
| `AI_WEB_SEARCH_PROVIDER`        | Web-search provider identifier           | `none`                      |
| `AI_WEB_SEARCH_ENDPOINT`        | Web-search tool endpoint                 | _(empty)_                   |
| `AI_WEB_SEARCH_API_KEY`         | Web-search tool API key                  | _(empty)_                   |
| `AI_DAILY_LIMIT_PER_USER`       | Daily AI queries per user                | `20`                        |
| `AI_DAILY_LIMIT_PER_IP`         | Daily AI queries per IP                  | `60`                        |
| `AI_DAILY_LIMIT_GLOBAL`         | Global daily AI query cap                | `500`                       |
| `AI_GROUP_DAILY_LIMIT_PER_USER` | Daily candidate group searches per user  | `100`                       |
| `AI_GROUP_DAILY_LIMIT_PER_IP`   | Daily candidate group searches per IP    | `300`                       |
| `AI_GROUP_DAILY_LIMIT_GLOBAL`   | Global daily candidate group search cap  | `2500`                      |
| `AI_CACHE_TTL_SECONDS`          | AI search cache TTL (seconds)            | `1800`                      |
| `AI_FIND_DEBUG`                 | Enable server-side AI Find debug logging | `false`                     |

### Cloudflare Source Ranking & Telemetry

| Variable                             | Description                                             | Default   |
| ------------------------------------ | ------------------------------------------------------- | --------- |
| `SOURCE_RANKING_ENABLED`             | Enable D1 source ranking                                | `false`   |
| `NEXT_PUBLIC_SOURCE_RANKING_ENABLED` | Expose ranking status to the frontend                   | `false`   |
| `SOURCE_RANKING_FALLBACK_TO_LIVE`    | Fall back to live probing when D1 data is unavailable   | `true`    |
| `SOURCE_RANKING_CRON_ENABLED`        | Enable `/api/cron` scheduled health checks              | `false`   |
| `SOURCE_RANKING_EXPERIMENT_ENABLED`  | Enable Cron ranking A/B experiment on initial auto-pick | `false`   |
| `SOURCE_RANKING_PLAYBACK_ORIGIN`     | Explicit playback origin used during Cron CORS checks   | _(empty)_ |
| `CRON_API_TOKEN`                     | Required token for `/api/cron` when Cron is enabled     | _(empty)_ |
| `NEXT_PUBLIC_PLAYBACK_RELEASE_ID`    | Build/commit label for playback quality baselines       | auto      |
| `NEXT_PUBLIC_PLAYBACK_DEPLOYMENT`    | Deployment label (`production` / `preview` / `docker`)  | auto      |

### Verification

After deployment, check `/api/server-config` to verify effective runtime settings, or sign in and visit `/admin` in non-`localstorage` deployments.

## TVBox & OrionTV

- **TVBox endpoints:**
  - `GET /api/tvbox?format=json` &mdash; TVBox JSON configuration
  - `GET /api/tvbox?format=base64` &mdash; Base64-encoded TVBox configuration
  - `GET /api/parse?url=<video_url>` &mdash; Video URL parser
  - Details: [TVBox Integration Spec](specs/features/2026-05-01-tvbox-integration.md)
- **OrionTV (Android TV):** Point [OrionTV](https://github.com/zimplexing/OrionTV) at your deployment URL and password. API routes emit CORS headers out of the box.

## Project Structure

```text
src/
  app/            Pages (/, /discover, /douban, /search, /play, /history, /settings, /admin, /login)
                  and API routes (/api/*)
  components/     Shared UI primitives, player chrome, HomeHero, AiFind, TV navigation, Admin modules
  lib/            Playback session & recovery, HLS ad filter/skip, source probing/ranking,
                  watch progress, TMDB/Douban clients, AI Find, storage adapters (D1/Redis/Kvrocks/Upstash)
migrations/       Incremental Cloudflare D1 SQL migrations
workers/          Companion Cloudflare Workers (source-ranking-cron)
docs/             ADRs, specs, integration guides, and engineering playbooks
specs/            Feature specifications, deployment notes, and security reviews
```

## Documentation

- **Domain &amp; Architecture:** [GLOSSARY.md](GLOSSARY.md) &middot; [Architecture Decision Records (`docs/adr/`)](docs/adr/) &middot; [Quality Review Checklist (`REVIEW.md`)](REVIEW.md)
- **Integrations &amp; Features:**
  - [TMDB Integration &amp; `/discover`](docs/integrations/tmdb.md)
  - [TV Playback Interaction Spec](docs/specs/tv-playback-interaction.md)
  - [Play-Page Related Recommendations](docs/specs/play-related-recommendation.md)
  - [AI Find Assistant](specs/features/2026-05-16-ai-find-assistant.md)
  - [Cloudflare Source Ranking](specs/features/2026-05-09-cloudflare-source-ranking.md)
  - [TVBox Integration](specs/features/2026-05-01-tvbox-integration.md)
- **Operations &amp; Security:**
  - [D1 Initialization SQL](docs/D1初始化.md) &middot; [D1 Migration Guide](specs/notes/2026-05-09-d1-migration.md)
  - [Security Review](specs/notes/2026-05-11-security-review.md) &middot; [Auth Security Design](specs/research/2026-05-11-auth-security-hardening-design.md)
  - [Deployment Compatibility](specs/notes/2026-01-01-deployment-compatibility.md) &middot; [Docker Troubleshooting](specs/notes/2025-09-03-docker-troubleshooting.md)

## Security & Disclaimer

- Always set a strong `PASSWORD` (and a separate random `AUTH_SIGNING_SECRET` in multi-user modes).
- Keep private instances private; do not expose personal deployments publicly without Turnstile and invite protection.
- This project is intended for learning and personal use only. Users are solely responsible for configuring sources and complying with local laws.
- _This product uses the TMDB API but is not endorsed or certified by TMDB._

## License

[MIT](LICENSE)

## Acknowledgments

- [LunaTV (MoonTV)](https://github.com/MoonTechLab/LunaTV) &mdash; original project and community
- [LibreTV](https://github.com/LibreSpark/LibreTV) &mdash; inspiration
- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) &mdash; original scaffold
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) &amp; [HLS.js](https://github.com/video-dev/hls.js) &mdash; web playback stack
- [TMDB](https://www.themoviedb.org/) &mdash; optional movie/TV metadata &amp; discovery API
