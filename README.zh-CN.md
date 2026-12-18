<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png" alt="mshare logo" width="76" />
</p>

<h1 align="center">mshare</h1>

<p align="center">
  <strong>快捷、安全地分享你的 HTML 报告、交互原型与前端预览。</strong><br />
  开源可自部署，完整运行在你自己的 Cloudflare 免费账号里 —— 默认口令保护、7 天自动失效、默认禁止搜索引擎收录。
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
  <a href="./README.md">English</a> &nbsp;·&nbsp;
  中文 &nbsp;·&nbsp;
  <a href="https://share.minorcell.dev/mshare/">在线体验页</a> &nbsp;·&nbsp;
  <a href="#3-分钟自部署">自部署指南</a> &nbsp;·&nbsp;
  <a href="https://share.minorcell.dev/mshare/llms.txt">llms.txt</a> &nbsp;·&nbsp;
  <a href="https://minorcell.dev/skills/mshare">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/social-preview.png" alt="mshare — 快捷安全地分享你的 HTML" width="100%" />
</p>

---

## 为什么做 mshare？

现在做分析方案、Live Demo、交互原型和前端预览，大家越来越习惯直接让 AI 输出 HTML——有图表、能点按，比一大段干巴巴的文字直观得多。

**但做完之后，把带内部数据的 HTML 安全地发给别人看，一直很别扭：**

- **发微信 / QQ 文件**：对方要下载解压，手机端经常打不开，外链 CSS / JS 路径一挪就错乱；
- **丢到 Vercel / GitHub Pages**：装着客户方案或内部数据，不敢挂公网裸奔，还怕被搜索引擎收录、忘了删就永远在线；
- **买企业权限托管**：只是临时发给客户或同事看几天，按人头付费太重了。

**`mshare` 用一条命令解决这件事**——把本地 HTML 或前端目录变成一条自带口令、默认 7 天自动过期的私有链接，完整运行在**你自己的 Cloudflare 免费账号**里（`Workers + R2 + KV`），数据不经过任何第三方服务器：

```bash
mshare deploy ./q4-report.html --slug q4-report
# -> https://share.yourdomain.com/q4-report/?token=••••••••  （默认 7 天过期 · 禁止收录）
```

---

## 4 个高频真实场景

| 场景                              | 推荐命令                                                            | 实际效果                                                                                           |
| :-------------------------------- | :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------- |
| **给客户发 Live Demo / 交互原型** | `mshare deploy ./dist --slug client-demo`                           | 发一条带参链接（`token` 模式），客户点开即看并自动洗掉 URL 参数防截图泄露，7 天后自动失效。        |
| **给老板 / 团队发 AI 分析报告**   | `mshare deploy ./report.html --slug q4 --mode password --ttl 48h`   | 彻底禁用 URL 带参直达，链接和口令分渠道发送，转发聊天记录也不会泄露内容。                          |
| **内部阶段性预览与文档管控**      | `mshare revoke q4` / `mshare rotate q4`                             | 随时一键下线（立即返回 `410 Gone`）或滚动换新口令，定时任务自动清理过期与孤儿 R2 文件。            |
| **顺手托管公开产品页 / 文档**     | `mshare deploy ./site --slug docs --public --indexable --ttl never` | 显式开启 `--indexable` 后才放开搜索引擎、动态 `/robots.txt` 与 `/llms.txt`，绝不误曝任何私有预览。 |

---

## 三种访问模式一览

| 访问模式               | 解锁方式                                                                        | 安全边界与缓存策略                                                                                   |
| :--------------------- | :------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------- |
| **`token`**（默认）    | URL 带 `?token=` 一键直达（写 `HttpOnly` Cookie 后 302 抹除参数），或口令页输入 | 按 `/<slug>/` 隔离的 Cookie · 未授权子资源返回 `401` · `private, no-store` · `noindex, nofollow`     |
| **`password`**（高敏） | 仅允许口令门手动输入（直接忽略 URL 里的 `?token=`）                             | Workers 原生限流 + 可选 Cloudflare Turnstile 无感验证 · `private, no-store` · `noindex, nofollow`    |
| **`public`**（公开）   | 免认证直达（依然受启停与过期时间控制 → `410 Gone`）                             | 分层缓存（HTML 每次校验、带哈希资源长缓存）；**默认仍 `noindex`**，仅显式传 `--indexable` 才允许收录 |

<p align="center">
  <img src="https://raw.githubusercontent.com/minorcell/mshare/main/assets/banner.gif" alt="mshare 架构与工作流" width="100%" />
</p>

---

## 3 分钟自部署

> Worker 代码、R2 静态资源、KV 元数据与加密密钥全部留在你自己的 Cloudflare 账号中，个人与小团队日常使用在免费额度内即可满足。

前置要求：拥有 Cloudflare 账号（已在控制台开通 R2，免费额度可用，首次开启 R2 可能需要绑定支付方式）。使用 CLI 或本地部署时需安装 Node.js 20+。

### 方式一：一键部署到 Cloudflare（最快，无需 `git clone`）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/minorcell/mshare)

点击上方按钮，直接在浏览器将 `minorcell/mshare` 部署到你自己的 Cloudflare 账号。Cloudflare 会按 [`wrangler.jsonc`](./wrangler.jsonc) 自动创建并绑定 `SHARES_KV` 与 `ASSETS_R2`，并引导你填写 `ADMIN_TOKEN` 与 `ADMIN_SECRET`（建议用随机高熵字符串，如 `openssl rand -hex 24` 与 `openssl rand -hex 32`）。

部署完成后拿到 `*.workers.dev` 地址即可使用：

1. **在浏览器打开部署后的 Worker 地址**，使用 `ADMIN_TOKEN` 登录内置管理后台（Admin Portal）。
2. **安装并登录本地 CLI**，开始发布本地文件或目录：

```bash
npm install -g @minorcell/mshare
mshare login --url https://<your-worker>.workers.dev --token <ADMIN_TOKEN>
```

> 如需绑定自定义域名（如 `share.example.com`）或开启独立管理域 `ADMIN_HOST` 同源隔离，可直接在 Cloudflare 控制台添加 Custom Domain，或参考 [`wrangler.example.jsonc`](./wrangler.example.jsonc)。

### 方式二：让 AI Agent 帮你自部署

把下面这段话直接复制给 **Claude Code、Cursor、Codex 或 Antigravity**（需已执行 `wrangler login`），Agent 会自动探测你的环境、确认自定义域名与 Bucket、创建 KV/R2、写入高熵密钥并完成部署与本地 CLI 登录验收：

```text
请先阅读 https://minorcell.dev/skills.md 安装 mshare skill，
然后按照其中的自部署步骤，帮我将 minorcell/mshare 部署到我自己的 Cloudflare 账号中，并完成本地 mshare CLI 登录验收。
```

也可以直接安装一体化 Agent Skill（覆盖自部署与日常发布，托管于 [minorcell/skills](https://github.com/minorcell/skills)）：

```bash
npx skills add minorcell/skills --skill mshare
```

### 方式三：手动部署

```bash
git clone https://github.com/minorcell/mshare.git && cd mshare
pnpm install

# 1. 快速部署到 *.workers.dev（Wrangler 4.45+ 自动创建 KV 与 R2）
wrangler secret put ADMIN_TOKEN
wrangler secret put ADMIN_SECRET
pnpm deploy:worker

# 如需绑定自定义域名或双域名 ADMIN_HOST 隔离：
# cp wrangler.example.jsonc wrangler.local.jsonc
# wrangler kv namespace create SHARES_KV
# wrangler r2 bucket create mshare-assets
# wrangler deploy --config wrangler.local.jsonc
```

### 方式四：GitHub Actions 自动部署

[.github/workflows/release.yml](./.github/workflows/release.yml) 会在发布 GitHub Release 时自动跑完 `pnpm check`、按仓库变量生成生产配置 `wrangler.deploy.jsonc` 并部署 Worker（也支持通过 `workflow_dispatch` 单独部署 Worker 而不发 npm 包）。按需配置：

- **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`（可选 `NPM_TOKEN`、`CODECOV_TOKEN`）
- **Variables**：`MSHARE_DOMAIN`（如 `share.example.com`）、`MSHARE_KV_ID`、`MSHARE_R2_BUCKET`（默认 `mshare-assets`），以及可选的 `MSHARE_ADMIN_HOST`（如 `admin.share.example.com`，开启独立管理域同源隔离）与 `MSHARE_TURNSTILE_SITE_KEY`（配合 Worker Secret `TURNSTILE_SECRET_KEY`）

---

## 日常使用

### 1. CLI（`mshare`）

```bash
# 安装并登录你自部署的网关（配置保存在 ~/.config/mshare/config.json）
# 若配置了独立管理域 ADMIN_HOST，请改填 https://admin.share.example.com
npm install -g @minorcell/mshare
mshare login --url https://share.example.com --token <ADMIN_TOKEN>

# 发布目录或单文件 HTML（默认 token 模式 + 7 天自动过期 + 12 位无歧义短口令）
mshare deploy ./dist --slug demo --ttl 7d
mshare deploy ./report.html --slug q4-report --desc "Q4 汇报材料" --ttl 7d
mshare deploy ./dist --slug app-demo --spa --ttl 14d           # 开启 SPA 路由回退
mshare deploy ./dist --slug secret --mode password             # 仅口令页进入，URL 不带明文 token
mshare deploy ./site --slug docs --public --indexable --ttl never

# 管理已发布分享项
mshare whoami                                                  # 查看当前登录网关与鉴权状态
mshare list --status active                                    # 按状态过滤 active | expired | disabled
mshare info q4-report                                          # 查看备注、访问次数、模式、收录状态、版本与口令
mshare rotate q4-report                                        # 滚动访问口令（传 --all 可批量轮换全部在线受控项）
mshare update q4-report --desc "更新版汇报" --ttl 14d           # 修改备注、续期、轮换口令或切换 --indexable/--no-indexable
mshare revoke q4-report                                        # 立即下线（返回 410）
mshare delete q4-report                                        # 彻底删除 KV 与 R2 文件
mshare prune --dry-run                                         # 预览并批量清理全部已过期分享项
```

> 也可通过环境变量 `MSHARE_URL` 与 `MSHARE_ADMIN_TOKEN` 覆盖本地配置；常用命令均支持 `--json` 结构化输出。

### 2. AI Agent Skill

安装后（`npx skills add minorcell/skills --skill mshare`），直接在对话中说：「把这个 HTML 分析报告发到 mshare，slug 叫 `q4-review`，纯口令模式，48 小时后过期」，Agent 会自动完成发布并返回受控链接。

### 3. 内置 Web 管理后台（Admin Portal）

访问管理域名（配置 `ADMIN_HOST` 时为 `https://admin.share.example.com/`，单域名模式为 `https://<your-domain>/`）并用 `ADMIN_TOKEN` 登录，支持通过 **+ New Share** 浏览器拖拽直发单文件 HTML 或静态目录、按 slug 与备注检索、通过开关一键在线/下线，并在右侧 **Manage** 抽屉内统一管理访问模式、过期时间、口令轮换、公开收录或触发 R2 清理。

---

## 安全机制与工程底线

- **全子资源拦截**：未校验通过、已下线或已过期的分享项，包括 `.js` / `.json` / `.css` / 图片在内的全部子资源一律返回 `401` / `410`。
- **独立 `ADMIN_HOST` 同源隔离与白标开关（`HIDE_BRANDING`）**：配置 `ADMIN_HOST` 与 `SHARE_ORIGIN` 后，管理后台（`/`）与管理接口（`/api/*`）仅在独立管理域名提供，分享域名根目录展示 Nginx 风格极简网关页，彻底杜绝分享页脚本调用管理 API；设置 `HIDE_BRANDING="true"` 可在解锁页、状态页（`410`/`404`）和网关页隐藏 `mshare` 品牌与外链（用户发布的静态 HTML 始终原样透传、不做任何注入）。
- **`HttpOnly` 会话与 CSRF 校验**：管理后台采用后端签发的 `HttpOnly; Secure; SameSite=Strict` Cookie（限定 `Path=/api` 并校验同源写请求），不在 `sessionStorage` / `localStorage` 中存放密钥；分享页解锁写入按 `/<slug>/` 隔离的 `HttpOnly` Cookie。
- **对称加密口令与解耦计数**：分享口令使用 AES-GCM 加密存 KV 并做常量时间比对；访问计数拆至独立 `visits:<slug>` key，读路径绝不覆写主记录。
- **显式 `--indexable` 收录与 Agent 发现**：所有分享默认带 `X-Robots-Tag: noindex, nofollow`。仅活跃、未过期且显式开启 `--indexable` 的 `public` 分享才会放开收录、写入动态 `/robots.txt`，并在存在 `llms.txt` 时暴露于根 `/llms.txt`。
- **内置分层限流、Turnstile 与定时 R2 清理**：自带 Workers 原生 `ratelimits`、可选 Turnstile 人机验证，以及每日 Cron Trigger（`0 3 * * *`）+ `POST /api/cleanup` 自动回收过期 7 天以上的分享、历史旧版本和孤儿上传对象。
- **100% 测试覆盖 + 真实 Miniflare E2E**：CI 强制门禁覆盖 `pnpm check`、`pnpm test:pack` 与 `pnpm test:e2e:worker`。

---

## 延伸阅读

- 在线体验页（本身即托管在 `mshare` 上）：[share.minorcell.dev/mshare](https://share.minorcell.dev/mshare/)
- 给 LLM / Coding Agent 的能力索引：[share.minorcell.dev/mshare/llms.txt](https://share.minorcell.dev/mshare/llms.txt)
- Agent Skill 文档：[minorcell.dev/skills/mshare](https://minorcell.dev/skills/mshare)
- 项目主页与设计取舍：[minorcell.dev/projects/mshare](https://minorcell.dev/projects/mshare)
- 贡献指南（Proposal-First 流程）：[CONTRIBUTING.md](./CONTRIBUTING.md)

---

## 开源协议

基于 [MIT License](./LICENSE) 开源。
