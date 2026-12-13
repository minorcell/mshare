(function () {
  const SCENARIOS = {
    preview: {
      slug: "checkout-v2",
      mode: "token",
      ttl: "7d",
      token: "a8f3c91d4e7b20f6",
      cmd: "mshare deploy ./dist --slug checkout-v2 --spa --ttl 7d",
      files: 18,
      rev: "rev_01jf9a",
      captionEn: "SPA fallback enabled · 18 files uploaded atomically",
      captionZh: "已开启 SPA 回退 · 18 个文件原子切流上线",
      subAsset: "/checkout-v2/assets/app.a1b2c3d4.js",
      titleEn: "Checkout Redesign v2 (PR #418)",
      titleZh: "结账页改版 v2（PR #418）",
      metrics: [
        { k: "Bundle", v: "142 KB" },
        { k: "TTL", v: "7 days" },
        { k: "Mode", v: "token" },
      ],
    },
    client: {
      slug: "acme-pitch",
      mode: "password",
      ttl: "14d",
      token: "acme-q4-review",
      cmd: "mshare deploy ./prototype --slug acme-pitch --mode password --ttl 14d",
      files: 9,
      rev: "rev_01jf84",
      captionEn: "Password gate required · no token leaked in URL",
      captionZh: "纯口令门禁 · URL 不携带明文口令",
      subAsset: "/acme-pitch/assets/deck.9f12c0a1.js",
      titleEn: "Acme Corp — Interactive Pitch Prototype",
      titleZh: "Acme Corp — 交互式方案原型",
      metrics: [
        { k: "Screens", v: "12" },
        { k: "TTL", v: "14 days" },
        { k: "Mode", v: "password" },
      ],
    },
    report: {
      slug: "perf-audit",
      mode: "token",
      ttl: "7d",
      token: "f4109e22c8ab7130",
      cmd: "mshare deploy ./lighthouse-report.html --slug perf-audit",
      files: 1,
      rev: "rev_01jf7c",
      captionEn: "Single HTML file · crawler-proof & no-store headers",
      captionZh: "单文件 HTML 直发 · 防爬虫与禁止浏览器缓存",
      subAsset: "/perf-audit/index.html",
      titleEn: "Q4 Core Web Vitals Audit Report",
      titleZh: "Q4 Core Web Vitals 性能审计报告",
      metrics: [
        { k: "LCP", v: "1.1s" },
        { k: "CLS", v: "0.01" },
        { k: "TTL", v: "7 days" },
      ],
    },
  };

  const I18N_ZH = {
    nav_why: "为什么用 mshare",
    nav_surfaces: "三种入口",
    nav_security: "安全机制",
    nav_deploy: "3 分钟部署",
    nav_faq: "常见问题",
    nav_github: "GitHub",
    eyebrow: "MIT 开源 · 运行在你自己的 Cloudflare 免费额度内",
    hero_h1: "一行命令，私密分享任意 HTML 与前端预览。",
    hero_sub:
      "把本地构建产物、交互原型或独立 HTML 报告，变成你自定义域名下默认口令保护、7 天自动过期的受控链接——数据留在自己账号，不留一堆临时托管项目。",
    cta_deploy: "3 分钟自部署",
    cta_github: "查看 GitHub",
    proof_1: "133 项测试 · 100% 覆盖率",
    proof_2: "Workers + R2 + KV",
    proof_3: "CLI · Agent Skill · 管理后台",
    sc_preview: "前端预览",
    sc_client: "客户 Demo",
    sc_report: "HTML 报告",
    st_blocked: "1. 未认证拦截 (401)",
    st_gate: "2. 口令解锁页",
    st_unlocked: "3. 解锁预览",
    btn_copy: "复制",
    why_kicker: "为什么做 mshare",
    why_h2: "专为“临时、私密、随时可撤回”的静态预览而生。",
    why_p:
      "传统静态托管面向长期公开站点，直接发压缩包又会破坏相对资源与路由。mshare 用单个 Worker 填补中间空白。",
    cmp_col_cap: "能力对比",
    cmp_col_zip: "群里发 .html / .zip",
    cmp_col_pages: "Vercel / CF Pages",
    cmp_col_saas: "第三方托管工具",
    cmp_r1: "相对 JS/CSS 资源与 SPA 路由",
    cmp_r1_zip: "本地打开常错位",
    cmp_yes: "支持",
    cmp_no: "不支持",
    cmp_na: "不适用",
    cmp_r1_m: "支持（单 Worker 托管）",
    cmp_r2: "默认私密（全子资源拦截）",
    cmp_r2_p: "默认公开",
    cmp_r2_s: "付费或能力不一",
    cmp_r2_m: "默认口令 + 全子资源 401",
    cmp_r3: "自动过期与 R2 空间回收",
    cmp_r3_p: "需手动删除项目",
    cmp_r3_s: "受账号配额限制",
    cmp_r3_m: "默认 7 天过期 + 每日 Cron 清理",
    cmp_r4: "完整数据归属权",
    cmp_r4_p: "绑定平台项目",
    cmp_r4_s: "文件存于第三方服务器",
    cmp_r4_m: "100% 运行在自己的 Cloudflare 账号",
    cmp_r5: "零项目建站成本",
    cmp_r5_p: "每次需新建仓库/项目",
    cmp_r5_m: "一行命令直出 /<slug>/",
    surf_kicker: "多端入口",
    surf_h2: "一个 Cloudflare Worker，三种顺手用法。",
    surf_p: "终端一行发布、交给 AI 编程助手自动部署与发版，或在全新英文管理后台里集中管理。",
    surf_cli_t: "终端 CLI",
    surf_cli_p: "发布目录或单文件 HTML，随时查状态、轮换口令、续期、下线或接入 CI 自动化预览。",
    surf_ai_t: "AI Agent Skill",
    surf_ai_p:
      "在 Claude Code、Cursor、Codex 或 Antigravity 安装一次 Skill，AI 自动建 KV/R2、配密钥、部署 Worker 并发布构建产物。",
    surf_ui_t: "管理后台 Portal",
    surf_ui_p:
      "干净的明暗双色仪表盘：KPI 概览、搜索筛选、一键复制链接、轮换口令与手动触发 R2 清理，支持独立 ADMIN_HOST 隔离。",
    sec_kicker: "面向务实开发者",
    sec_h2: "默认加固，坦诚写清每一处工程取舍。",
    sec_p: "每一项安全边界与存储策略均经过严格审查，并由自动化单元测试与真实 Miniflare E2E 锁定。",
    sec_1_t: "全子资源拦截与禁止缓存",
    sec_1_p:
      "未认证、已撤销或已过期的分享项，包括 JS、JSON 与图片在内的全部文件一律返回 401/410；受保护响应附带 Cache-Control: private, no-store 与 noindex。",
    sec_2_t: "HttpOnly 后台会话 + 可选独立 ADMIN_HOST",
    sec_2_p:
      "管理后台使用 HMAC-SHA256 签名的 HttpOnly; SameSite=Strict Cookie 与同源 CSRF 校验（零 sessionStorage 存储）；配置 ADMIN_HOST 可在浏览器 Origin 层彻底隔离后台与分享页。",
    sec_3_t: "不可变 R2 版本前缀 + 每日 Cron 清理",
    sec_3_p:
      "每次发布写入独立 releases/<slug>/<rev>/ 前缀并原子切换 KV；访问计数通过 ctx.waitUntil 写入独立 key 不阻塞页面；每日定时清理超宽限期过期分享与孤儿文件。",
    sec_4_t: "100% 覆盖率 + 真实 Miniflare 与 npm pack E2E",
    sec_4_p:
      "每次 PR 自动跑 133 项单测（100% 覆盖率）、隔离 npm pack 原生 Node ESM 冒烟测试，以及真实编译 CLI 对接 Miniflare 的完整生命周期与双域名隔离 E2E。",
    dep_kicker: "零运维自部署",
    dep_h2: "约 3 分钟部署到你自己的 Cloudflare 账号。",
    dep_p:
      "无需维护服务器、无月度 SaaS 账单，Worker 代码、R2 文件、KV 元数据与密钥全部掌握在你手里。",
    dep_tab_ai: "用 AI Agent 一键部署（推荐）",
    dep_tab_manual: "手动 Wrangler CLI 部署",
    btn_copy_deploy: "复制步骤",
    dep_ai_note:
      "把下面这段提示词直接粘贴给 Claude Code、Cursor、Codex 或 Antigravity，AI 会自动安装 mshare Skill、创建 KV 与 R2、部署 Worker 并校验本地 CLI 登录。",
    dep_manual_note:
      "前置条件：已开通 R2 的 Cloudflare 账号、Node.js 20+ 与已登录的 Wrangler CLI。",
    dep_foot: "个人与小团队预览场景可轻松运行在 Cloudflare Workers / R2 / KV 免费额度内。",
    dep_skill_link: "查看完整 Agent Skill 文档 →",
    faq_h2: "开发者最常问的 4 个问题。",
    faq_1_q: "为什么不直接用 Cloudflare Pages + Cloudflare Access？",
    faq_1_a:
      "Cloudflare Pages 需要按仓库/项目逐个创建、默认公开 URL，且 Access 往往需要访客走邮件 OTP 登录。mshare 用单个 Worker 承载无限个临时 /<slug>/ 预览，一行命令发布，默认带口令且 7 天自动过期。",
    faq_2_q: "分享过期或覆盖发布后，底层 R2 文件会清理吗？",
    faq_2_a:
      "过期分享会立即返回 410，并保留 7 天宽限期方便管理员续期恢复；超过宽限期后，内置的每日 Cron（03:00 UTC）与 POST /api/cleanup 会自动清理过期前缀、历史旧版本及超过 24 小时的孤儿上传。",
    faq_3_q: "可以在 mshare 上托管不可信的第三方 HTML/JS 吗？",
    faq_3_a:
      "mshare 面向个人或团队受信任的内部产物（前端预览、客户 Demo、分析报告）。配置 ADMIN_HOST 可将管理后台隔离到独立 Origin，但同一分享域名下的多个分享仍共享浏览器 Origin。",
    faq_4_q: "自部署的成本大概是多少？",
    faq_4_a:
      "个人与常规小团队基本零成本：Cloudflare Workers（每日 10 万请求）、R2（10 GB 存储、零出站流量费）与 KV 的免费额度即可覆盖日常预览需求。",
    foot_note: "MIT 开源协议 · 你正在浏览的这个站点本身也托管在 mshare 上。",
  };

  const EN_SNAPSHOT = {};
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    EN_SNAPSHOT[el.dataset.i18n] = el.innerHTML;
  });

  let lang = "en";
  let scenarioKey = "preview";
  let visitorState = "blocked";
  let deployTab = "ai";
  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function syncThemeButton() {
    const t = document.documentElement.getAttribute("data-theme") || "light";
    const btn = document.getElementById("themeBtn");
    if (lang === "zh") {
      btn.textContent = t === "dark" ? "浅色" : "深色";
    } else {
      btn.textContent = t === "dark" ? "Light" : "Dark";
    }
  }

  function applyLang(nextLang) {
    lang = nextLang;
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.getElementById("langBtn").textContent = lang === "zh" ? "EN" : "中文";
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      el.innerHTML = lang === "zh" && I18N_ZH[key] ? I18N_ZH[key] : EN_SNAPSHOT[key];
    });
    syncThemeButton();
    renderStage();
  }

  function renderStage() {
    const sc = SCENARIOS[scenarioKey];
    const baseUrl = `https://share.yourdomain.com/${sc.slug}/`;

    document.getElementById("stageCmd").textContent = sc.cmd;
    document.getElementById("stageCaption").textContent =
      lang === "zh" ? sc.captionZh : sc.captionEn;
    document.getElementById("stageModePill").textContent = sc.mode;
    document.getElementById("stageUrlBar").textContent =
      visitorState === "gate" ? `${baseUrl}_unlock` : baseUrl;

    document.getElementById("stageOut").innerHTML =
      `<div class="term-ok">✓ Deployed ${sc.files} file${sc.files > 1 ? "s" : ""} (${sc.rev})</div>` +
      `<div class="term-kv"><span>Share URL</span><span class="term-url">${
        sc.mode === "token" ? `${baseUrl}?token=${sc.token}` : baseUrl
      }</span></div>` +
      `<div class="term-kv"><span>Protection</span><span>mode=${sc.mode} · ttl=${sc.ttl} · noindex</span></div>`;

    const body = document.getElementById("stageBrowserBody");

    if (visitorState === "blocked") {
      body.innerHTML =
        `<div class="state-blocked">` +
        `<span class="http-chip http-401">HTTP 401 · Unauthorized</span>` +
        `<p style="font-size:13px;color:var(--text-muted);">` +
        (lang === "zh"
          ? "未携带有效口令 Cookie 时，入口 HTML 与全部静态子资源（JS / CSS / JSON）均被 Worker 拦截。"
          : "Without a valid per-slug session cookie, the Worker blocks both the entry HTML and every static subresource.") +
        `</p>` +
        `<div class="req-list">` +
        `<div class="req-row"><span>GET /${sc.slug}/</span><strong class="status-err">401 Blocked</strong></div>` +
        `<div class="req-row"><span>GET ${sc.subAsset}</span><strong class="status-err">401 Blocked</strong></div>` +
        `</div>` +
        `</div>` +
        `<div class="browser-foot"><span>Cache-Control: private, no-store</span><span>X-Robots-Tag: noindex</span></div>`;
    } else if (visitorState === "gate") {
      body.innerHTML =
        `<div class="mini-gate">` +
        `<h4>${lang === "zh" ? "受保护的分享" : "Protected Share"} · /${sc.slug}/</h4>` +
        `<p>${
          lang === "zh"
            ? "输入访问口令，验证通过后写入仅限当前路径的 HttpOnly Cookie。"
            : "Enter the access token to receive a path-scoped HttpOnly session cookie."
        }</p>` +
        `<div class="mini-input-row">` +
        `<input class="mini-input" type="password" value="${sc.token}" aria-label="Access token" readonly />` +
        `<button class="btn btn-sm btn-primary" type="button" id="demoUnlockBtn">${
          lang === "zh" ? "点击模拟解锁" : "Unlock share"
        }</button>` +
        `</div>` +
        `</div>` +
        `<div class="browser-foot"><span>POST /${sc.slug}/_unlock</span><span>Optional Turnstile · Rate limited</span></div>`;

      document.getElementById("demoUnlockBtn").addEventListener("click", () => {
        setVisitorState("unlocked");
        showToast(
          lang === "zh"
            ? "口令校验通过，已切换至解锁视图"
            : "Unlocked — HttpOnly session cookie set",
        );
      });
    } else {
      const title = lang === "zh" ? sc.titleZh : sc.titleEn;
      const metricsHtml = sc.metrics
        .map(
          (m) => `<div class="preview-metric"><small>${m.k}</small><strong>${m.v}</strong></div>`,
        )
        .join("");
      body.innerHTML =
        `<div class="preview-page">` +
        `<div class="preview-meta">` +
        `<span class="http-chip http-200">HTTP 200 · Unlocked</span>` +
        `<span>${sc.rev}</span>` +
        `</div>` +
        `<div style="font-size:15px;font-weight:650;">${title}</div>` +
        `<div class="preview-bars">${metricsHtml}</div>` +
        `</div>` +
        `<div class="browser-foot"><span>Cookie: Path=/${sc.slug}/; HttpOnly</span><span>Expires in ${sc.ttl}</span></div>`;
    }
  }

  function setVisitorState(next) {
    visitorState = next;
    document.querySelectorAll("#visitorTabs button").forEach((b) => {
      b.classList.toggle("active", b.dataset.state === next);
    });
    renderStage();
  }

  document.querySelectorAll("#scenarioTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      scenarioKey = btn.dataset.scenario;
      document.querySelectorAll("#scenarioTabs button").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderStage();
    });
  });

  document.querySelectorAll("#visitorTabs button").forEach((btn) => {
    btn.addEventListener("click", () => setVisitorState(btn.dataset.state));
  });

  document.getElementById("copyStageCmd").addEventListener("click", async () => {
    await navigator.clipboard.writeText(SCENARIOS[scenarioKey].cmd).catch(() => {});
    showToast(lang === "zh" ? "已复制 CLI 命令" : "Copied CLI command");
  });

  document.querySelectorAll("#deployTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      deployTab = btn.dataset.deploy;
      document.querySelectorAll("#deployTabs button").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      document.getElementById("deploy-ai").classList.toggle("hidden", deployTab !== "ai");
      document.getElementById("deploy-manual").classList.toggle("hidden", deployTab !== "manual");
    });
  });

  document.getElementById("copyDeployBtn").addEventListener("click", async () => {
    const text =
      deployTab === "ai"
        ? document.getElementById("aiPromptText").textContent
        : document.getElementById("manualCmdText").textContent;
    await navigator.clipboard.writeText(text.trim()).catch(() => {});
    showToast(
      lang === "zh"
        ? deployTab === "ai"
          ? "已复制 AI 部署提示词"
          : "已复制手动部署命令"
        : deployTab === "ai"
          ? "Copied AI deploy prompt"
          : "Copied Wrangler commands",
    );
  });

  document.getElementById("faqList").addEventListener("click", (e) => {
    const q = e.target.closest(".faq-q");
    if (!q) return;
    const item = q.parentElement;
    const isOpen = item.classList.toggle("open");
    q.querySelector(".plus").textContent = isOpen ? "−" : "+";
  });

  document.getElementById("themeBtn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("mshare_site_theme", next);
    } catch {}
    syncThemeButton();
  });

  document.getElementById("langBtn").addEventListener("click", () => {
    applyLang(lang === "en" ? "zh" : "en");
  });

  syncThemeButton();
  renderStage();
})();
