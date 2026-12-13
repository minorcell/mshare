<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png" alt="mshare logo" width="76" />
</p>

<h1 align="center">mshare</h1>

<p align="center">
  <strong>开源、可自部署</strong>的私有静态分享网关 —— 基于 Cloudflare Workers + R2 + KV。<br />
  将任意 HTML、SPA 或前端静态产物一键发布到你自己的域名下：默认口令保护、自动过期与防爬虫。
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
  <a href="./README.md">English</a> &nbsp;·&nbsp;
  中文 &nbsp;·&nbsp;
  <a href="https://share.minorcell.dev/mshare/">在线演示</a> &nbsp;·&nbsp;
  <a href="#自部署">AI 一键自部署</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/projects/mshare">项目介绍</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/skills/mshare">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/banner.gif" alt="mshare architecture overview" width="100%" />
</p>

---

## 为什么做 mshare？

无论是前端构建预览、客户交付 Demo、交互原型、内部文档，还是随手生成的单文件 HTML 报告，临时发给别人看时总面临几个尴尬：

- 直接发 `.html` 或压缩包：微信/IM 预览受限，多文件资源与路由打不开；
- 丢到公开静态托管（GitHub Pages / Vercel / Cloudflare Pages）：每个临时页面都要新建项目，且默认公网可见、容易被搜索引擎收录或忘记下线；
- 使用第三方 SaaS：内部资料与交付物不想放在别人的服务器上。

**`mshare` 是一个开源、可自部署的通用私有静态分享网关，完整运行在你自己的 Cloudflare 账号中**：

- **数据完全归你**：代码、R2 静态资源、KV 元数据与加密密钥全部留在你的 Cloudflare 账号中（个人免费额度即可满足日常使用）。
- **零重复建站**：所有分享共用同一个 Worker，按路径 `https://<your-domain>/<slug>/` 分发，发布一个页面只需一条命令。
- **默认受控与阅后即焚**：默认强制 `token` 保护 + `7d` 自动过期，未授权或已过期时连同 `.js` / `.css` / `.json` 在内的所有子资源一律拦截。
- **版本化原子发布**：每次发布写入独立 R2 版本目录，KV 原子切换生效版本，更新不中断在线访问。
- **三种交互入口**：同时提供终端 **CLI**、AI **Agent Skill** 与内嵌的 **简易管理 Portal**（`/`）。

---

## 自部署

> 花 3 分钟将 `mshare` 部署到你自己的 Cloudflare 账号即可使用，所有静态资源、元数据与密钥均由你自己掌控。

前置要求：拥有一个 Cloudflare 账号（已开通 R2），本地已安装 Node.js 20+ 与 [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)（执行过 `wrangler login`）。

### 方式一：让 AI Agent 帮你自部署（推荐）

无需自己记命令或手动改配置。把下面这段话直接复制给 **Claude Code、Cursor、Codex 或 Antigravity**，Agent 会自动探测你的环境、向你确认域名与 Bucket 名称、创建 KV/R2、生成高熵随机密钥并完成部署与本地 CLI 登录验收：

```text
请先阅读 https://minorcell.dev/skills.md 安装 mshare skill，
然后按照其中的自部署步骤，帮我将 minorcell/mshare 部署到我自己的 Cloudflare 账号中，并完成本地 mshare CLI 登录验收。
```

也可以直接安装一体化的 `mshare` Agent Skill（同时覆盖自部署与日常发布，托管于 [minorcell/skills](https://github.com/minorcell/skills)）：

```bash
npx skills add minorcell/skills --skill mshare
```

> 在线技能文档：[minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)

### 方式二：手动部署

```bash
git clone https://github.com/minorcell/mshare.git && cd mshare
pnpm install

# 1. 创建 KV 与 R2 存储（记录输出的 KV namespace id）
wrangler kv namespace create SHARES_KV
wrangler r2 bucket create mshare-assets

# 2. 复制配置模板并填入你的域名与 KV id
cp wrangler.example.jsonc wrangler.jsonc

# 3. 写入管理员口令与对称加密密钥（仅保存在 Cloudflare Secrets）
wrangler secret put ADMIN_TOKEN
wrangler secret put ADMIN_SECRET

# 4. 部署网关
pnpm deploy:worker
```

### 方式三：GitHub Release 自动部署

Fork 或镜像本仓库后，发布 GitHub Release 时 [.github/workflows/release.yml](./.github/workflows/release.yml) 会自动同步 Release 版本号、执行 `pnpm check`、部署 Cloudflare Worker。按需在仓库配置以下项：

- **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`（如同时发布 npm 包与覆盖率报告，可再配置 `NPM_TOKEN`、`CODECOV_TOKEN`）
- **Variables**：`MSHARE_DOMAIN`（如 `share.example.com`）、`MSHARE_KV_ID`、`MSHARE_R2_BUCKET`（默认 `mshare-assets`），以及可选的 `MSHARE_TURNSTILE_SITE_KEY`（启用 Turnstile 时配合 Worker Secret `TURNSTILE_SECRET_KEY` 使用）

---

## 使用

完成自部署后，你可以通过以下三种方式发布与管理分享项：

### 1. CLI（`mshare`）

```bash
# 安装并登录你自部署的网关（配置保存在 ~/.config/mshare/config.json）
npm install -g @minorcell/mshare
mshare login --url https://share.example.com --token <ADMIN_TOKEN>

# 发布目录或单文件 HTML（默认 token 模式 + 7 天自动过期）
mshare deploy ./dist --slug demo --ttl 7d
mshare deploy ./report.html --slug q4-report --ttl 7d    # 单文件自动映射为 index.html
mshare deploy ./dist --slug app-demo --spa --ttl 14d     # 开启 SPA 路由回退
mshare deploy ./dist --slug secret --mode password       # 仅口令页进入，URL 不带明文 token
mshare deploy ./dist --slug public-demo --public         # 显式公开

# 管理已发布分享项
mshare whoami                                            # 查看当前登录网关与鉴权状态
mshare list --status active                              # 按状态查看在线 / 已过期 / 已下线分享项
mshare info q4-report                                    # 查看访问次数、口令、版本与完整详情
mshare rotate q4-report                                  # 滚动访问口令（传 --all 可批量轮换全部在线受控项）
mshare update q4-report --ttl 14d --rotate-token         # 续期并轮换口令
mshare revoke q4-report                                  # 立即下线（返回 410）
mshare delete q4-report                                  # 彻底删除 KV 与 R2 文件
mshare prune --dry-run                                   # 预览并批量清理全部已过期分享项
```

> 也可通过环境变量 `MSHARE_URL` 与 `MSHARE_ADMIN_TOKEN` 覆盖本地配置；常用命令均支持 `--json` 结构化输出。

### 2. AI Agent Skill

一体化的 `mshare` 技能（同时包含自部署与日常发布）统一维护在 [minorcell/skills](https://github.com/minorcell/skills) 中，如尚未安装可执行：

```bash
npx skills add minorcell/skills --skill mshare
```

安装后，在对话中直接说「把这个分析图发到 mshare，slug 叫 `arch-demo`，7 天后自动过期」，Agent 会自动校验相对路径、调用 `mshare deploy` 并返回带口令的受控链接。

> 在线技能文档：[minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)

### 3. 简易管理 Portal

访问 `https://<your-domain>/`，使用 `ADMIN_TOKEN` 登录后可查看全部 `slug` 状态（在线 / 已过期 / 已下线）、访问模式、过期时间与访问次数，并支持一键复制带口令链接、续期 7 天、轮换口令、启停与删除。

---

## 安全机制

- **默认全拦截**：未校验通过、已下线或已过期的分享项，包括 `.js` / `.json` / `.css` 在内的全部子资源一律返回 `401` / `410`。
- **按 `slug` 限定 Cookie 路径**：口令校验通过后写入 `Path=/<slug>/; HttpOnly; Secure; SameSite=Lax` Cookie。
- **Admin Portal `HttpOnly` 会话与可选独立 `ADMIN_HOST`**：管理后台登录通过后端签发绑定 `ADMIN_TOKEN` 的 `HttpOnly; Secure; SameSite=Strict` Cookie（限定 `Path=/api`，并对写操作做同源校验），不在 `sessionStorage` / `localStorage` 中保存管理员口令。如需在浏览器 Origin 层面彻底隔离管理后台与分享页面，可在 `wrangler.jsonc` 的 `vars` 中配置 `ADMIN_HOST`（如 `admin.share.example.com`）与 `SHARE_ORIGIN`（如 `https://share.example.com`，或在 GitHub Release Variables 中配置 `MSHARE_ADMIN_HOST`）：启用后 `/` 与 `/api/*` 仅在管理域名提供，分享域名仅提供 `/<slug>/*`。
- **单域名同源信任边界**：默认单域名路径路由模式（`https://<your-domain>/<slug>/`）下所有分享共享同一个浏览器 Origin。`mshare` 适用于托管个人或团队**受信任**的构建产物、原型与报告，不建议在同一域名下托管不可信第三方 HTML/JS。
- **KV 最终一致性说明**：分享元数据存于 Cloudflare KV（访问计数已拆至独立 key，读路径不覆写主记录），`revoke` / `PATCH` 变更在 KV 全球同步窗口（约 60 秒）内生效。
- **对称加密存储口令**：分享口令使用 AES-GCM（基于 `ADMIN_SECRET` 派生密钥）加密存 KV，既保护静态数据又支持 Portal 一键复制；口令比对全程常量时间。
- **防索引与分层缓存**：受保护模式（`token`/`password`）统一附加 `X-Robots-Tag: noindex, nofollow`、`Cache-Control: private, no-store`、`Referrer-Policy: no-referrer` 与全站 `/robots.txt` 禁止收录，防止过期或撤销后在浏览器缓存中滞留；`public` 模式自动区分 HTML（`max-age=0, must-revalidate`）、带内容哈希的静态资源（`max-age=31536000, immutable`）与其他文件（`max-age=300`）。
- **R2 自动清理**：内置每日 Cloudflare Cron Trigger（`0 3 * * *`）与 `POST /api/cleanup` 接口，自动回收超过 7 天过期宽限期的分享、覆盖发布后的历史旧版本及超过 24 小时的孤儿上传对象（也可按需叠加 R2 Bucket Lifecycle 规则兜底）。
- **防误公开**：默认强制 `token` 模式与 `7d` 过期；`--public` 与 `--ttl never` 必须显式传入。
- **内置路由分层限流**：`wrangler.example.jsonc` 默认声明 Workers 原生 `ratelimits` Binding（`UNLOCK_RATE_LIMITER`、`API_AUTH_RATE_LIMITER`、`MISS_RATE_LIMITER`），仅约束口令解锁、`/api/*` 鉴权失败与 404 扫目录，零控制台手工配置，且不会误伤已认证静态子资源或 `mshare deploy` 多文件上传。
- **可选 Turnstile 无感人机验证**：同时配置 `TURNSTILE_SITE_KEY`（`wrangler.jsonc` 的 `vars`）与 `TURNSTILE_SECRET_KEY`（`wrangler secret put`）即可在 `POST /<slug>/_unlock` 开启无感人机验证；先验人机、再验口令，半配置与上游异常按 Fail-Closed 处理。

---

## 延伸阅读

- 项目主页与架构说明：[minorcell.dev/projects/mshare](https://minorcell.dev/projects/mshare)
- Agent Skills 合集与文档：[minorcell.dev/skills](https://minorcell.dev/skills)
- 贡献指南（Proposal-First 流程）：[CONTRIBUTING.md](./CONTRIBUTING.md)

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源，你可以自由使用、修改、自部署与分发。
