<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png" alt="mshare logo" width="76" />
</p>

<h1 align="center">mshare</h1>

<p align="center">
  <strong>Share your HTML reports, prototypes, and previews — fast and privately.</strong><br />
  Password-protected, auto-expiring, and crawler-proof by default — self-hosted on your own Cloudflare free-tier account.
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/minorcell/mshare"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" /></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@minorcell/mshare"><img src="https://img.shields.io/npm/v/@minorcell/mshare?color=18181B" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@minorcell/mshare"><img src="https://img.shields.io/npm/dt/@minorcell/mshare?color=18181B" alt="npm downloads" /></a>
  <a href="https://github.com/minorcell/mshare/actions/workflows/ci.yml"><img src="https://github.com/minorcell/mshare/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://codecov.io/gh/minorcell/mshare"><img src="https://codecov.io/gh/minorcell/mshare/graph/badge.svg?token=CRcjaSgraI" alt="Codecov" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20R2%20%2B%20KV-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare" />
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/minorcell/mshare?color=10b981" alt="MIT License" /></a>
</p>

<p align="center">
  English &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">中文</a> &nbsp;·&nbsp;
  <a href="https://share.minorcell.dev/mshare/">Live Demo</a> &nbsp;·&nbsp;
  <a href="#self-hosting-in-3-minutes">Self-Hosting Guide</a> &nbsp;·&nbsp;
  <a href="https://share.minorcell.dev/mshare/llms.txt">llms.txt</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/skills/mshare">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/social-preview.png" alt="mshare — Share your HTML fast and privately" width="100%" />
</p>

---

## The Problem

More and more of our work — **AI-generated analysis reports, interactive prototypes, live demos, and frontend builds** — lives as HTML because charts and clickable UIs communicate far better than walls of plain text.

**The awkward part is sharing it safely:**

- **Sending `.html` or `.zip` files in chat/email**: recipients have to download and unzip, mobile previews break, and relative CSS/JS paths fall apart.
- **Pushing to Vercel / GitHub Pages / Netlify Drop**: internal deliverables end up on public URLs, risk getting indexed by search engines, and stay online forever once forgotten.
- **Paying for per-seat preview hosting**: overkill when you just want a client or teammate to view a page for a few days.

**`mshare` solves this in one command** — turning any local HTML file or static folder into a private, auto-expiring link running 100% inside **your own Cloudflare account** (`Workers + R2 + KV`, free-tier friendly):

```bash
mshare deploy ./q4-report.html --slug q4-report
# -> https://share.yourdomain.com/q4-report/?token=••••••••  (expires in 7d, noindex)
```

---

## 4 Everyday Scenarios

| Scenario                                    | Recommended Command                                                 | What Happens                                                                                                                                 |
| :------------------------------------------ | :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **Client Live Demo / Prototype**            | `mshare deploy ./dist --slug client-demo`                           | One-click secret link (`token` mode); URL strips `?token=` after unlock so screenshots stay safe, expires automatically in 7 days.           |
| **Sensitive AI Report / Internal Proposal** | `mshare deploy ./report.html --slug q4 --mode password --ttl 48h`   | Disables URL `?token=` unlock completely; send the link and passcode through separate channels.                                              |
| **Temporary Team Preview**                  | `mshare revoke q4` / `mshare rotate q4`                             | Revoke immediately (`410 Gone`) or rotate passcodes anytime; daily cron cleans up expired & orphan R2 objects.                               |
| **Public Landing Page / Docs**              | `mshare deploy ./site --slug docs --public --indexable --ttl never` | Opt-in public indexing removes `X-Robots-Tag` and adds the slug to dynamic `/robots.txt` and `/llms.txt` without exposing any private share. |

---

## Access Modes at a Glance

| Mode                    | Unlock Flow                                                                                        | Security & Caching                                                                                                                     |
| :---------------------- | :------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| **`token`** _(default)_ | One-click `?token=` URL (sets `HttpOnly` cookie and `302` redirects to clean URL) or password form | Slug-scoped `Path=/<slug>/` cookie · `401` on unauthenticated sub-assets · `private, no-store` · `noindex, nofollow`                   |
| **`password`**          | Password gate only (`?token=` query string is ignored)                                             | Workers native rate limiting + optional Cloudflare Turnstile · `private, no-store` · `noindex, nofollow`                               |
| **`public`**            | No auth required (still honors revoke & expiration → `410 Gone`)                                   | Tiered `Cache-Control` (HTML `must-revalidate`, hashed assets `immutable`); **still `noindex` by default** unless `--indexable` is set |

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/banner.gif" alt="mshare architecture and workflow" width="100%" />
</p>

---

## Self-Hosting in 3 Minutes

> Everything — Worker code, R2 static assets, KV metadata, and encryption secrets — stays inside your own Cloudflare account. Personal and small-team usage fits comfortably within Cloudflare's free tier.

Prerequisites: a Cloudflare account with R2 enabled in the Dashboard (free tier supported; Cloudflare may ask to link a payment method to activate R2). For CLI or local deployments, also have Node.js 20+ installed.

### Option 1: One-Click Deploy to Cloudflare (Fastest — No Git Clone)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/minorcell/mshare)

Click the button above to fork/deploy `minorcell/mshare` directly into your own Cloudflare account from the browser. Cloudflare automatically provisions `SHARES_KV` and `ASSETS_R2` from [`wrangler.jsonc`](./wrangler.jsonc) and prompts you to set `ADMIN_TOKEN` and `ADMIN_SECRET` (generate random hex strings, e.g. `openssl rand -hex 24` and `openssl rand -hex 32`).

Once deployed to your `*.workers.dev` URL:

1. **Open your deployed Worker URL** in the browser and sign in to the built-in Admin Portal with `ADMIN_TOKEN`.
2. **Sign in from the CLI** to start publishing local files and folders:

```bash
npm install -g @minorcell/mshare
mshare login --url https://<your-worker>.workers.dev --token <ADMIN_TOKEN>
```

> Want a custom domain (e.g. `share.example.com`) or separate `ADMIN_HOST` origin isolation? Add Custom Domains in the Cloudflare Dashboard or see [`wrangler.example.jsonc`](./wrangler.example.jsonc).

### Option 2: Let an AI Agent Deploy It for You

Paste this prompt into **Claude Code, Cursor, Codex, or Antigravity** (requires `wrangler login`). The agent inspects your setup, confirms your custom domain and bucket name, provisions KV & R2, writes high-entropy secrets, deploys the Worker, and verifies your local `mshare` CLI login:

```text
Please read https://minorcell.dev/skills.md to install the `mshare` skill first,
then follow its self-hosting steps to deploy minorcell/mshare to my own Cloudflare account and verify the local mshare CLI login.
```

Or install the all-in-one Agent Skill (self-hosting + daily publishing) from [minorcell/skills](https://github.com/minorcell/skills):

```bash
npx skills add minorcell/skills --skill mshare
```

### Option 3: Manual Deployment

```bash
git clone https://github.com/minorcell/mshare.git && cd mshare
pnpm install

# 1. Quick deploy to *.workers.dev with automatic KV & R2 provisioning (Wrangler 4.45+)
wrangler secret put ADMIN_TOKEN
wrangler secret put ADMIN_SECRET
pnpm deploy:worker

# Or for a custom domain / dual-origin ADMIN_HOST setup:
# cp wrangler.example.jsonc wrangler.local.jsonc
# wrangler kv namespace create SHARES_KV
# wrangler r2 bucket create mshare-assets
# wrangler deploy --config wrangler.local.jsonc
```

### Option 4: Automated GitHub Actions Deployment

[.github/workflows/release.yml](./.github/workflows/release.yml) runs `pnpm check`, generates a production `wrangler.deploy.jsonc` from repository variables, and deploys the Worker automatically on GitHub Release (or on-demand via `workflow_dispatch` without publishing to npm). Configure:

- **Secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (optionally `NPM_TOKEN`, `CODECOV_TOKEN`)
- **Variables**: `MSHARE_DOMAIN` (e.g. `share.example.com`), `MSHARE_KV_ID`, `MSHARE_R2_BUCKET` (defaults to `mshare-assets`), and optionally `MSHARE_ADMIN_HOST` (e.g. `admin.share.example.com` for full origin isolation) and `MSHARE_TURNSTILE_SITE_KEY` (paired with Worker secret `TURNSTILE_SECRET_KEY`)

---

## Usage

### 1. CLI (`mshare`)

```bash
# Install and sign in to your self-hosted gateway (saved to ~/.config/mshare/config.json)
# Use https://admin.share.example.com if you configured ADMIN_HOST for origin isolation
npm install -g @minorcell/mshare
mshare login --url https://share.example.com --token <ADMIN_TOKEN>

# Publish a file or folder (defaults to token mode + 7d TTL + 12-char unambiguous token)
mshare deploy ./dist --slug demo --ttl 7d
mshare deploy ./report.html --slug q4-report --desc "Q4 leadership brief" --ttl 7d
mshare deploy ./dist --slug app-demo --spa --ttl 14d           # Enable SPA fallback routing
mshare deploy ./dist --slug secret --mode password             # Password gate only (no ?token=)
mshare deploy ./site --slug docs --public --indexable --ttl never

# Manage shares
mshare whoami                                                  # Check active gateway & auth status
mshare list --status active                                    # Filter by active | expired | disabled
mshare info q4-report                                          # Inspect description, visits, mode, indexable, revision & token
mshare rotate q4-report                                        # Rotate token (or --all for all active shares)
mshare update q4-report --desc "Updated Q4 brief" --ttl 14d    # Update description, extend TTL, rotate token, or toggle indexing
mshare revoke q4-report                                        # Revoke immediately (HTTP 410)
mshare delete q4-report                                        # Delete KV metadata and R2 objects
mshare prune --dry-run                                         # Preview & clean up all expired shares
```

> `MSHARE_URL` and `MSHARE_ADMIN_TOKEN` override the local config file. Most commands support `--json` for scripts and agents.

### 2. AI Agent Skill

Once installed (`npx skills add minorcell/skills --skill mshare`), just ask your coding agent: _"Publish this HTML report to mshare as `q4-review`, password mode, expiring in 48 hours."_

### 3. Built-in Admin Portal

Open your admin host (`https://admin.share.example.com/` when `ADMIN_HOST` is set, or `https://<your-domain>/` in single-domain mode) and sign in with `ADMIN_TOKEN` to publish single HTML files or static folders via drag-and-drop (**+ New Share**), filter by slug or description, toggle availability with an online/offline switch, and manage modes, expiration presets, passcodes, indexing, or R2 cleanup from the slide-over **Manage** drawer.

---

## Security & Architecture

- **Full subresource blocking**: Unauthenticated, revoked, or expired shares return `401` / `410` for every file including `.js`, `.json`, `.css`, and images.
- **Origin isolation (`ADMIN_HOST`) & white-label option (`HIDE_BRANDING`)**: Set `ADMIN_HOST` and `SHARE_ORIGIN` to serve the Admin Portal (`/`) and Admin API (`/api/*`) on a dedicated origin, while the share domain serves `/<slug>/*` plus an Nginx-style minimal gateway page at `/`. Set `HIDE_BRANDING="true"` to remove `mshare` branding and links from visitor-facing unlock, status (`410`/`404`), and gateway pages (user-published HTML is never modified).
- **HttpOnly session cookies & CSRF protection**: Admin Portal uses HMAC-SHA256 signed `HttpOnly; Secure; SameSite=Strict` cookies scoped to `/api` with same-origin checks on mutations (never `sessionStorage` / `localStorage`). Verified share sessions use `Path=/<slug>/; HttpOnly; Secure; SameSite=Lax`.
- **Encrypted tokens & decoupled counters**: Share tokens are encrypted with AES-GCM in KV and verified in constant time; visit counters live in separate `visits:<slug>` KV keys so reads never overwrite share state.
- **Opt-in indexing & Agent discovery**: All shares send `X-Robots-Tag: noindex, nofollow` by default. Only active, non-expired `public` shares marked `--indexable` omit `X-Robots-Tag`, appear in dynamic `/robots.txt`, and are listed in root `/llms.txt` when they include an `llms.txt` file.
- **Built-in rate limiting, Turnstile & R2 cleanup**: Ships with Workers native `ratelimits` (`UNLOCK_RATE_LIMITER`, `API_AUTH_RATE_LIMITER`, `MISS_RATE_LIMITER`), optional Cloudflare Turnstile on `/_unlock`, and a daily Cron Trigger (`0 3 * * *`) + `POST /api/cleanup` to sweep expired shares (7d grace), superseded revisions, and orphan uploads (>24h).
- **100% test coverage + real Miniflare E2E**: Enforced in CI (`pnpm check`, `pnpm test:pack`, `pnpm test:e2e:worker`).

---

## Links

- Live Demo & Landing Page: [share.minorcell.dev/mshare](https://share.minorcell.dev/mshare/) (hosted on `mshare` itself)
- LLM / Agent Brief: [share.minorcell.dev/mshare/llms.txt](https://share.minorcell.dev/mshare/llms.txt)
- Agent Skills: [minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)
- Project Notes: [minorcell.dev/projects/mshare](https://minorcell.dev/projects/mshare)
- Contributing Guide (Proposal-First): [CONTRIBUTING.md](./CONTRIBUTING.md)

---

## License

MIT License — see [LICENSE](./LICENSE).
