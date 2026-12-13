<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png" alt="mshare logo" width="76" />
</p>

<h1 align="center">mshare</h1>

<p align="center">
  An <strong>open-source, self-hosted</strong> private static sharing gateway powered by Cloudflare Workers + R2 + KV.<br />
  Publish any HTML file, SPA, or static build under your own domain — token-protected, auto-expiring, and crawler-proof by default.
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
  <a href="#self-hosting">Deploy with AI</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/projects/mshare">Project Page</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/skills/mshare">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/banner.gif" alt="mshare architecture overview" width="100%" />
</p>

---

## Why mshare?

Whether you are sharing a frontend preview build, a client demo, an interactive prototype, internal documentation, or a standalone HTML report, existing options leave a gap:

- Sending raw `.html` or `.zip` files breaks assets, routing, and mobile/IM previews.
- Creating a new GitHub Pages / Vercel / Cloudflare Pages project for every temporary preview is noisy, public by default, and easy to forget to tear down.
- Uploading internal deliverables to a third-party SaaS means giving up data ownership.

**`mshare` is an open-source, self-hosted private static sharing gateway that runs entirely inside your own Cloudflare account:**

- **Full data ownership**: Worker code, R2 static files, KV metadata, and encryption secrets stay in your own Cloudflare account (fits comfortably within Cloudflare's free tier for personal/team use).
- **Single-worker path routing**: Every share is served under `https://<your-domain>/<slug>/` with zero extra project setup.
- **Controlled & ephemeral by default**: Defaults to `token` mode with a `7d` TTL. Unauthenticated, revoked, or expired shares block every subresource (`.js`, `.css`, `.json`, images).
- **Atomic versioned releases**: Each deploy writes to an immutable R2 prefix and switches KV atomically without downtime.
- **Three interfaces**: Terminal **CLI**, AI **Agent Skills**, and a built-in **Admin Portal** at `/`.

---

## Self-Hosting

> Deploy your own `mshare` gateway to your Cloudflare account in ~3 minutes — all assets, metadata, and secrets stay under your control.

Prerequisites: a Cloudflare account with R2 enabled, Node.js 20+, and [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) signed in (`wrangler login`).

### Option 1: Let an AI Agent Deploy It for You (Recommended)

Copy and paste the prompt below to **Claude Code, Cursor, Codex, or Antigravity**. The agent will inspect your local environment, ask for your domain and bucket name, provision KV & R2, generate high-entropy secrets, deploy the Worker, and verify your local `mshare` CLI login:

```text
Please read https://minorcell.dev/skills.md to install the `mshare` skill first,
then follow its self-hosting steps to deploy minorcell/mshare to my own Cloudflare account and verify the local mshare CLI login.
```

Or install the all-in-one Agent Skill (covers both self-hosting and daily publishing) from [minorcell/skills](https://github.com/minorcell/skills):

```bash
npx skills add minorcell/skills --skill mshare
```

> Skill documentation: [minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)

### Option 2: Manual Deployment

```bash
git clone https://github.com/minorcell/mshare.git && cd mshare
pnpm install

# 1. Create KV namespace and R2 bucket (note the KV namespace id)
wrangler kv namespace create SHARES_KV
wrangler r2 bucket create mshare-assets

# 2. Copy the config template and fill in your domain & KV id
cp wrangler.example.jsonc wrangler.jsonc

# 3. Set admin token and symmetric encryption secret (stored only in Cloudflare Secrets)
wrangler secret put ADMIN_TOKEN
wrangler secret put ADMIN_SECRET

# 4. Deploy the Worker
pnpm deploy:worker
```

### Option 3: Automated GitHub Release Deployment

When you publish a GitHub Release, [.github/workflows/release.yml](./.github/workflows/release.yml) syncs the version, runs `pnpm check`, and deploys the Worker automatically. Configure:

- **Secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (optionally `NPM_TOKEN`, `CODECOV_TOKEN` if you also publish packages/coverage)
- **Variables**: `MSHARE_DOMAIN` (e.g. `share.example.com`), `MSHARE_KV_ID`, `MSHARE_R2_BUCKET` (defaults to `mshare-assets`), and optionally `MSHARE_TURNSTILE_SITE_KEY` (when enabling Cloudflare Turnstile alongside the Worker secret `TURNSTILE_SECRET_KEY`)

---

## Usage

### 1. CLI (`mshare`)

```bash
# Install and sign in to your self-hosted gateway (saved to ~/.config/mshare/config.json)
npm install -g @minorcell/mshare
mshare login --url https://share.example.com --token <ADMIN_TOKEN>

# Deploy a directory or single HTML file (defaults to token mode + 7d TTL)
mshare deploy ./dist --slug demo --ttl 7d
mshare deploy ./report.html --slug q4-report --ttl 7d    # Single file maps to index.html
mshare deploy ./dist --slug app-demo --spa --ttl 14d     # Enable SPA fallback routing
mshare deploy ./dist --slug secret --mode password       # Password gate only (no token in URL)
mshare deploy ./dist --slug public-demo --public         # Explicit public access

# Manage existing shares
mshare whoami                                            # Check current gateway & auth status
mshare list --status active                              # List active / expired / disabled shares
mshare info q4-report                                    # Inspect visits, token, revision & metadata
mshare rotate q4-report                                  # Rotate share token (or --all for all active shares)
mshare update q4-report --ttl 14d --rotate-token         # Extend TTL and rotate token
mshare revoke q4-report                                  # Revoke immediately (HTTP 410)
mshare delete q4-report                                  # Delete KV metadata and R2 objects
mshare prune --dry-run                                   # Preview & clean up all expired shares
```

> Environment variables `MSHARE_URL` and `MSHARE_ADMIN_TOKEN` can override the local config file. Most commands support `--json` for scripts and agents.

### 2. AI Agent Skill

The all-in-one `mshare` skill (self-hosting + publishing) is maintained in [minorcell/skills](https://github.com/minorcell/skills). If you haven't installed it yet:

```bash
npx skills add minorcell/skills --skill mshare
```

Then simply ask your agent: _"Publish this architecture diagram to mshare as `arch-demo`, expiring in 7 days."_ The agent checks relative asset paths, runs `mshare deploy`, and returns the protected link.

> Skill documentation: [minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)

### 3. Admin Portal

Visit `https://<your-domain>/` and sign in with `ADMIN_TOKEN` to inspect all slugs (active / expired / revoked), access modes, expiration times, and view counts — with one-click copy, +7d renewal, token rotation, revoke, and delete.

---

## Security Model

- **Full subresource blocking**: Unauthenticated, revoked, or expired shares return `401` / `410` for all files including `.js`, `.json`, and `.css`.
- **Per-slug Cookie scoping**: Verified share sessions set `Path=/<slug>/; HttpOnly; Secure; SameSite=Lax`.
- **HttpOnly Admin Portal sessions & optional dedicated `ADMIN_HOST`**: Portal sign-in uses signed `HttpOnly; Secure; SameSite=Strict` cookies scoped to `/api` (with same-origin checks on mutations) instead of storing `ADMIN_TOKEN` in `sessionStorage` or `localStorage`. For full browser Origin isolation between Admin Portal/API and shared pages, set `ADMIN_HOST` (e.g. `admin.share.example.com`) and `SHARE_ORIGIN` (e.g. `https://share.example.com`) in `wrangler.jsonc` `vars` (or `MSHARE_ADMIN_HOST` in GitHub Release variables) — `/` and `/api/*` are then served exclusively on `ADMIN_HOST`, while `/<slug>/*` is served exclusively on the share domain.
- **Same-origin trust boundary**: In the default single-domain path-routing setup (`https://<your-domain>/<slug>/`), all shares share one browser origin. `mshare` is designed for **trusted** personal or team builds, demos, and reports — do not host untrusted third-party scripts on the same domain.
- **Eventual consistency note**: Share metadata lives in Cloudflare KV (with visit counters decoupled into separate keys), so `revoke` and `PATCH` updates propagate globally within KV's eventual consistency window (~60s).
- **Encrypted token storage**: Share tokens are encrypted with AES-GCM (derived from `ADMIN_SECRET`) in KV and verified in constant time.
- **Anti-indexing & cache control**: Protected responses (`token`/`password`) set `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-store`, and `Referrer-Policy: no-referrer` so revoked or expired pages do not linger in browser cache. `public` shares send `max-age=0, must-revalidate` for HTML, `max-age=31536000, immutable` for content-hashed assets, and `max-age=300` for other files.
- **Automated R2 cleanup**: A daily Cloudflare Cron Trigger (`0 3 * * *`) plus `POST /api/cleanup` sweeps shares past their 7-day post-expiry grace period, superseded revisions, and orphaned uploads older than 24 hours (optionally pair with an R2 Bucket Lifecycle rule as a backstop).
- **Safe defaults**: Always defaults to `token` mode and `7d` TTL; `--public` and `--ttl never` must be passed explicitly.
- **Built-in route-stratified rate limiting**: `wrangler.example.jsonc` ships with Cloudflare Workers native `ratelimits` bindings (`UNLOCK_RATE_LIMITER`, `API_AUTH_RATE_LIMITER`, `MISS_RATE_LIMITER`) — protecting password unlocks, invalid `/api/*` auth attempts, and 404 slug scans without throttling authenticated static assets or multi-file `mshare deploy` uploads.
- **Optional Cloudflare Turnstile**: Set both `TURNSTILE_SITE_KEY` (in `wrangler.jsonc` `vars`) and `TURNSTILE_SECRET_KEY` (via `wrangler secret put`) to enable managed bot verification on `POST /<slug>/_unlock`. Verification runs before password checks and fails closed on upstream errors or partial configuration.

---

## Links

- Project overview: [minorcell.dev/projects/mshare](https://minorcell.dev/projects/mshare)
- Agent Skills collection: [minorcell.dev/skills](https://minorcell.dev/skills)
- Contributing guide: [CONTRIBUTING.md](./CONTRIBUTING.md)

---

## License

This project is licensed under the [MIT License](./LICENSE). You are free to use, modify, self-host, and distribute it under the terms of the MIT License.
