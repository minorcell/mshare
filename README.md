<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png" alt="mshare logo" width="76" />
</p>

<h1 align="center">mshare</h1>

<p align="center">
  基于 Cloudflare Workers + R2 + KV 的自托管受控静态分享网关。<br />
  面向内部 Live Demo、架构图与数据分析 HTML —— 默认口令保护、自动过期与防爬虫。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/mshare">
    <img src="https://img.shields.io/npm/v/mshare?color=18181B" alt="npm" />
  </a>
  <a href="https://github.com/minorcell/mshare/actions/workflows/ci.yml">
    <img src="https://github.com/minorcell/mshare/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://codecov.io/gh/minorcell/mshare">
    <img src="https://codecov.io/gh/minorcell/mshare/graph/badge.svg?token=CRcjaSgraI" alt="Codecov" />
  </a>
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20R2%20%2B%20KV-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare" />
  <img src="https://img.shields.io/badge/Coverage-100%25-059669" alt="100% Coverage" />
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/banner.png" alt="mshare architecture overview" width="100%" />
</p>

---

## 核心功能

- **统一网关托管**：所有内部 Demo 与分析 HTML 共用唯一 Cloudflare Worker，按路径 `https://<your-domain>/<slug>/` 分发，零重复建站成本。
- **默认受控访问**：支持 `token`（链接免密直达）、`password`（口令页进入）与显式 `public` 三种模式，默认开启 `7d` 自动过期与一键下线。
- **版本化发布**：每次发布生成独立 R2 版本目录，KV 原子切换生效版本，更新不中断在线访问。
- **三种交互入口**：同时提供终端 **CLI**、AI **Agent Skill** 与内嵌的 **简易管理 Portal**（`/_portal`）。

---

## 使用

### 1. CLI（`mshare`）

```bash
# 安装并登录自托管网关（配置保存在 ~/.config/mshare/config.json）
npm install -g mshare
mshare login --url https://share.example.com --token <ADMIN_TOKEN>

# 发布目录或单文件 HTML（默认 token 模式 + 7 天自动过期）
mshare deploy ./dist --slug demo --ttl 7d
mshare deploy ./report.html --slug q4-report --ttl 7d    # 单文件自动映射为 index.html
mshare deploy ./dist --slug app-demo --spa --ttl 14d     # 开启 SPA 路由回退
mshare deploy ./dist --slug secret --mode password       # 仅口令页进入，URL 不带明文 token
mshare deploy ./dist --slug public-demo --public         # 显式公开

# 管理已发布分享项
mshare list                                              # 查看全部在线 / 已过期分享项
mshare update q4-report --ttl 14d --rotate-token         # 续期并轮换口令
mshare revoke q4-report                                  # 立即下线（返回 410）
mshare delete q4-report                                  # 彻底删除 KV 与 R2 文件
```

> 也可通过环境变量 `MSHARE_URL` 与 `MSHARE_ADMIN_TOKEN` 覆盖本地配置。

### 2. Agent Skill

安装内置技能 [skills/mshare/SKILL.md](./skills/mshare/SKILL.md) 到 Claude Code、Codex 或 Antigravity：

```bash
npx skills add minorcell/mshare
```

之后在对话中直接说「把这个分析图发到 mshare，slug 叫 `niubot-arch`，7 天后自动过期」，Agent 会自动校验路径、调用 `mshare deploy` 并返回受控链接。

### 3. 简易管理 Portal

访问 `https://<your-domain>/_portal`，使用 `ADMIN_TOKEN` 登录后可查看全部 `slug` 状态（在线 / 已过期 / 已下线）、访问模式、过期时间与访问次数，并支持一键复制带口令链接、续期 7 天、轮换口令、启停与删除。

---

## 自部署

### 手动部署

前置要求：已登录 [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) 且 Cloudflare 账号已开通 R2。

```bash
git clone git@github.com:minorcell/mshare.git && cd mshare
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

### Release 自动部署

发布 GitHub Release 后，[.github/workflows/release.yml](./.github/workflows/release.yml) 会自动同步 Release 版本号、执行 `pnpm check`、部署 Cloudflare Worker 并将 CLI 发布到 npm（`npm publish --provenance`）。在仓库配置以下项即可启用：

- **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`NPM_TOKEN`、`CODECOV_TOKEN`
- **Variables**：`MSHARE_DOMAIN`（如 `share.example.com`）、`MSHARE_KV_ID`、`MSHARE_R2_BUCKET`（默认 `mshare-assets`）

---

## 安全机制

- **默认全拦截**：未校验通过、已下线或已过期的分享项，包括 `.js` / `.json` / `.css` 在内的全部子资源一律返回 `401` / `410`。
- **按 `slug` 隔离 Cookie**：口令校验通过后写入 `Path=/<slug>/; HttpOnly; Secure; SameSite=Lax` Cookie，避免跨项目越权。
- **对称加密存储口令**：分享口令使用 AES-GCM（基于 `ADMIN_SECRET` 派生密钥）加密存 KV，既保护静态数据又支持 Portal 一键复制；口令比对全程常量时间。
- **防索引与防缓存**：受保护响应统一附加 `X-Robots-Tag: noindex, nofollow`、`Cache-Control: private, no-store`、`Referrer-Policy: no-referrer`，全站 `/robots.txt` 禁止收录。
- **防误公开**：默认强制 `token` 模式与 `7d` 过期；`--public` 与 `--ttl never` 必须显式传入。
