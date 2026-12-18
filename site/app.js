(function () {
  const SCENARIOS = {
    prototype: {
      slug: "new-homepage",
      mode: "token (default)",
      isPassword: false,
      ttl: "7 days",
      token: "team-preview-01",
      cmd: "mshare deploy ./dist --slug new-homepage",
      files: 14,
      captionEn: "Share a local website or AI prototype with teammates",
      captionZh: "刚做完的网页或 AI 原型，快速发给同事看",
      titleEn: "New Homepage Prototype",
      titleZh: "新版首页交互原型",
      descEn: "Interactive build with working links, styles, and mobile view.",
      descZh: "样式、交互与手机端预览全部正常，不用发压缩包。",
      metrics: [
        { k: "Files", v: "14" },
        { k: "Expires", v: "7 days" },
        { k: "Access", v: "Token link" },
      ],
    },
    client: {
      slug: "acme-proposal",
      mode: "password",
      isPassword: true,
      ttl: "14 days",
      token: "acme-review",
      cmd: "mshare deploy ./demo --slug acme-proposal --mode password --ttl 14d",
      files: 9,
      captionEn: "Send a client demo under your own domain with a simple password",
      captionZh: "用你自己的域名发客户方案演示，设个简单密码",
      titleEn: "Acme Corp — Q4 Interactive Pitch",
      titleZh: "Acme Corp — Q4 交互式方案演示",
      descEn: "Clean link under your own brand. Expires automatically after review.",
      descZh: "专属品牌域名链接，评审结束自动失效，不用手动清理。",
      metrics: [
        { k: "Pages", v: "9" },
        { k: "Expires", v: "14 days" },
        { k: "Access", v: "Password" },
      ],
    },
    report: {
      slug: "q4-report",
      mode: "token (default)",
      isPassword: false,
      ttl: "7 days",
      token: "report-2026",
      cmd: "mshare deploy ./q4-report.html --slug q4-report",
      files: 1,
      captionEn: "Drop a single HTML report — hidden from search engines",
      captionZh: "单个 HTML 报告直接发链接，不会被搜索引擎搜到",
      titleEn: "Q4 Growth & Traffic Report",
      titleZh: "Q4 增长与流量分析报告",
      descEn: "Standalone HTML report kept private inside your own account.",
      descZh: "独立 HTML 报告，文件留在自己账号，不经第三方网盘。",
      metrics: [
        { k: "File", v: "1 HTML" },
        { k: "Expires", v: "7 days" },
        { k: "Search", v: "Hidden" },
      ],
    },
  };

  const I18N_ZH = {
    nav_scenarios: "使用场景",
    nav_steps: "怎么用",
    nav_why: "为什么省心",
    nav_start: "3 分钟开始",
    nav_faq: "常见问题",
    eyebrow: "免费开源 · 不用管服务器 · 支持 Cursor 与 Claude Code",
    hero_h1: "快捷、私密地分享你的 HTML 报告、原型与预览。",
    hero_sub:
      "给客户看原型、给同事发预览、发私密 HTML 报告——不用打压缩包、不用建一堆临时托管项目、不用交月费，链接到期自动失效。",
    cta_start: "一键部署到 Cloudflare",
    cta_github: "查看 GitHub",
    sc_proto: "给同事看原型",
    sc_client: "给客户发 Demo",
    sc_report: "发私密报告",
    st_locked: "1. 默认锁定",
    st_gate: "2. 解锁方式",
    st_open: "3. 打开页面",
    stage_left_title: "你只需发一个文件或文件夹",
    stage_left_foot: "几秒钟就绪",
    btn_copy: "复制",
    uc_kicker: "常见场景",
    uc_h2: "告别发压缩包，也告别满地忘删的临时演示站。",
    uc_p: "只要你手头有个本地网页，只想让几个人看几天，mshare 就是最省事的办法。",
    uc_1_l: "AI 与设计原型",
    uc_1_t: "刚用 Cursor / Claude 做好一个页面，马上发给同事看",
    uc_1_p: "本地生成了交互原型或落地页？一条命令变成真实链接，同事用手机或电脑点开就能看。",
    uc_2_l: "客户方案评审",
    uc_2_t: "用你自己的域名发客户 Demo，单独加一道密码门",
    uc_2_p:
      "不带第三方平台的杂乱域名。加上 <code>--mode password</code>，即使链接被转发也必须输入独立密码，下周自动失效。",
    uc_3_l: "私密报告与文档",
    uc_3_t: "把数据分析或内部 HTML 报告发成私密链接",
    uc_3_p: "导出的交互式报告不想传到陌生网盘，也不想被搜索引擎搜到？发私密链接或加独立密码即可。",
    uc_4_l: "团队日常预览",
    uc_4_t: "不再为了临时预览建一堆用完忘删的项目",
    uc_4_p: "所有临时分享集中在同一个地方，到期自动关停清理，清爽无负担。",
    st_kicker: "怎么用",
    st_h2: "三步搞定，不需要懂服务器。",
    st_p: "花 3 分钟一次性搭好，以后随时随地一条命令发私密链接。",
    s1_t: "浏览器一键部署，只需一次",
    s1_p: "点一下 Deploy to Cloudflare 按钮，或把一句话贴给 Cursor / Claude Code，自动在你的免费 Cloudflare 账号里配好 KV、R2 与密钥。",
    s1_c: "浏览器一键部署 · 无需 git clone",
    s2_t: "发一个文件或文件夹",
    s2_p: "敲一行短命令，或让 AI 帮你发布，立刻拿到一键加密链接；需要独立口令门时加上 <code>--mode password</code>。",
    s3_t: "用完自动清理，不用操心",
    s3_p: "默认 7 天自动过期。想续期、轮换口令/密码或提前关掉？打开网页后台点一下就行。",
    s3_c: "自动过期 · 随时一键关停",
    sf_kicker: "省心之处",
    sf_h2: "默认私密、自动清理、完全属于你。",
    sf_p: "不用担心草稿被搜到，也不用担心文件永远留在别人服务器上。",
    sf_1_l: "默认加锁",
    sf_1_t: "默认一键加密链接，高敏感可加独立密码门",
    sf_1_p:
      "默认使用一键 <code>?token=</code> 链接（解锁后 302 清空地址栏防截图泄露，但转发原始带 token 链接仍可直接打开）；需要链接与口令分离时加 <code>--mode password</code>。两种模式下未鉴权资源一律返回 401 且屏蔽搜索引擎。",
    sf_2_l: "到期自动清",
    sf_2_t: "7 天自动失效，旧文件后台自动回收",
    sf_2_p: "临时链接到期自动停用，旧版本和过期文件会自动清理，不用隔几个月手动大扫除。",
    sf_3_l: "100% 归你 · 零月费",
    sf_3_t: "完全存在你自己的免费 Cloudflare 账号里",
    sf_3_p: "文件不经过我们任何服务器；个人与小团队日常使用完全在免费额度内，没有月费。",
    sf_4_l: "自带网页后台",
    sf_4_t: "不想敲命令？点点鼠标就能管全部分享",
    sf_4_p: "打开你专属的网页管理后台，随时复制链接、延长有效期、轮换口令/密码或一键下线。",
    dep_kicker: "立即开始",
    dep_h2: "几分钟拥有你自己的私密分享网关。",
    dep_p:
      "直接在浏览器一键部署到 Cloudflare，无需 git clone；也可以交给 AI 助手配自定义域名，或手动部署。",
    dep_tab_cf: "一键部署 Cloudflare（最快）",
    dep_tab_ai: "让 AI 帮你搭",
    dep_tab_manual: "手动部署",
    btn_copy_deploy: "复制 CLI 登录命令",
    dep_cf_note:
      "自动在你的 Cloudflare 账号中创建并绑定 <code>SHARES_KV</code> 与 <code>ASSETS_R2</code>，并引导填写 <code>ADMIN_TOKEN</code> 与 <code>ADMIN_SECRET</code>。",
    dep_cf_hint: "部署完成后，打开你的 Worker 地址进入管理后台，或通过 CLI 登录：",
    dep_ai_note:
      "复制下面这句话发给 Cursor、Claude Code、Codex 或 Antigravity，它会一步步引导你在自己的免费 Cloudflare 账号里搭好。",
    dep_manual_note: "需要 Node.js 20+ 与已通过 wrangler login 登录的免费 Cloudflare 账号。",
    dep_foot:
      "需要独立密码门？加 <code>--mode password</code>；偶尔发公开页面？加 <code>--public</code>。",
    dep_skill_link: "查看完整部署说明 →",
    faq_h2: "常见疑问。",
    faq_1_q: "我不会运维服务器，也能用吗？",
    faq_1_a:
      "完全可以。不需要租服务器也不用维护，把上面的提示词发给 Cursor 或 Claude Code，约 3 分钟就会在你的免费 Cloudflare 账号里自动搭好。",
    faq_2_q: "运行起来要花钱吗？",
    faq_2_a:
      "mshare 本身完全免费开源（MIT 协议）。个人和小团队日常发预览，在 Cloudflare 免费额度内就是 0 元/月。",
    faq_3_q: "Google 或陌生人能搜到我的私密链接吗？",
    faq_3_a:
      "不会。默认采用 <code>--mode token</code>（一键加密链接）并自动附加 <code>noindex, nofollow</code>，未鉴权的裸链接、图片和脚本全部返回 401，且解锁时会 302 剥离地址栏里的 <code>?token=</code> 防截图泄露。注意：原始带 <code>?token=</code> 的链接如果被转发，收到链接的人仍可直接进入；若需链接与口令分离，请使用 <code>--mode password</code>。",
    faq_4_q: "发出去后后悔了，能立刻关掉链接吗？",
    faq_4_a:
      "可以。在网页后台点一下“Revoke”或敲一行 mshare revoke 命令，链接就会停用；随时也可以轮换口令/密码或延长有效期。",
    eng_note:
      "给工程师的底层信息：MIT 开源 · Cloudflare Workers + R2 + KV · 可选独立 ADMIN_HOST 域名隔离 · 133 项测试（100% 覆盖率）+ 真实 Miniflare E2E。",
    eng_link: "在 GitHub 查看技术架构 →",
    foot_note: "MIT 开源 · 你正在浏览的这个页面本身就托管在 mshare 上。",
  };

  const EN_SNAPSHOT = {};
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    EN_SNAPSHOT[el.dataset.i18n] = el.innerHTML;
  });

  let lang = "en";
  let scenarioKey = "prototype";
  let visitorState = "locked";
  let deployTab = "cloudflare";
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
    btn.textContent =
      lang === "zh" ? (t === "dark" ? "浅色" : "深色") : t === "dark" ? "Light" : "Dark";
  }

  function syncDeployCopyButton() {
    document.getElementById("copyDeployBtn").textContent =
      lang === "zh"
        ? deployTab === "cloudflare"
          ? "复制 CLI 登录命令"
          : deployTab === "ai"
            ? "复制提示词"
            : "复制命令"
        : deployTab === "cloudflare"
          ? "Copy CLI login"
          : deployTab === "ai"
            ? "Copy prompt"
            : "Copy commands";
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
    syncDeployCopyButton();
    renderStage();
  }

  function renderStage() {
    const sc = SCENARIOS[scenarioKey];
    const baseUrl = `https://share.yourdomain.com/${sc.slug}/`;

    document.getElementById("stageCmd").textContent = sc.cmd;
    document.getElementById("stageCaption").textContent =
      lang === "zh" ? sc.captionZh : sc.captionEn;
    document.getElementById("stageModePill").textContent = sc.mode;
    document.getElementById("stageUrlBar").textContent = baseUrl;

    document.getElementById("stageOut").innerHTML = sc.isPassword
      ? `<div class="term-ok">✓ ${
          lang === "zh"
            ? `已发布 ${sc.files} 个文件，密码门已就绪`
            : `Ready! Uploaded ${sc.files} file${sc.files > 1 ? "s" : ""}`
        }</div>` +
        `<div class="term-kv"><span>${lang === "zh" ? "分享链接" : "Link"}</span><span class="term-url">${baseUrl}</span></div>` +
        `<div class="term-kv"><span>${lang === "zh" ? "独立密码" : "Password"}</span><span>${sc.token} · ${
          lang === "zh" ? "过期：" : "expires in "
        }${sc.ttl}</span></div>`
      : `<div class="term-ok">✓ ${
          lang === "zh"
            ? `已发布 ${sc.files} 个文件，一键加密链接已就绪`
            : `Ready! Uploaded ${sc.files} file${sc.files > 1 ? "s" : ""}`
        }</div>` +
        `<div class="term-kv"><span>${lang === "zh" ? "一键链接" : "Token link"}</span><span class="term-url">${baseUrl}?token=${sc.token}</span></div>` +
        `<div class="term-kv"><span>${lang === "zh" ? "访问模式" : "Mode"}</span><span>${
          lang === "zh"
            ? `token（默认）· 过期：${sc.ttl}`
            : `token (default) · expires in ${sc.ttl}`
        }</span></div>`;

    const body = document.getElementById("stageBrowserBody");

    if (visitorState === "locked") {
      body.innerHTML =
        `<div class="state-blocked">` +
        `<span class="http-chip http-401">${
          lang === "zh" ? "已锁定 · 401 未鉴权" : "Locked · 401 Unauthorized"
        }</span>` +
        `<p style="font-size:13px;color:var(--text-muted);">` +
        (lang === "zh"
          ? "未带有效 token 或未通过密码验证时，裸链接、页面图片和脚本在边缘层一律返回 401。"
          : "Without a valid token link or password session, bare URLs, images, and scripts all return 401 at the edge.") +
        `</p>` +
        `<div class="req-list">` +
        `<div class="req-row"><span>${lang === "zh" ? "网页内容" : "Page content"}</span><strong class="status-err">${
          lang === "zh" ? "已锁定 (401)" : "Blocked (401)"
        }</strong></div>` +
        `<div class="req-row"><span>${lang === "zh" ? "图片与附属文件" : "Images &amp; assets"}</span><strong class="status-err">${
          lang === "zh" ? "已锁定 (401)" : "Blocked (401)"
        }</strong></div>` +
        `</div>` +
        `</div>` +
        `<div class="browser-foot"><span>${
          lang === "zh" ? "不会被 Google / 百度收录" : "Hidden from Google & search engines"
        }</span><span>${lang === "zh" ? "自动过期" : `Expires in ${sc.ttl}`}</span></div>`;
    } else if (visitorState === "gate") {
      if (sc.isPassword) {
        body.innerHTML =
          `<div class="mini-gate">` +
          `<h4>${lang === "zh" ? "密码门" : "Password Gate"} · /${sc.slug}/</h4>` +
          `<p>${
            lang === "zh"
              ? "链接与密码分离（--mode password）：即便链接被转发，仍需输入密码才能查看。"
              : "URL and secret stay separate (--mode password): forwarding the link still requires the passcode."
          }</p>` +
          `<div class="mini-input-row">` +
          `<input class="mini-input" type="password" value="${sc.token}" aria-label="Password" readonly />` +
          `<button class="btn btn-sm btn-primary" type="button" id="demoUnlockBtn">${
            lang === "zh" ? "点我解锁预览" : "Unlock page"
          }</button>` +
          `</div>` +
          `</div>` +
          `<div class="browser-foot"><span>${
            lang === "zh" ? "转发裸链接也无法绕过" : "Forwarded URL still prompts"
          }</span><span>${lang === "zh" ? "随时可换密码" : "Rotate password anytime"}</span></div>`;
      } else {
        body.innerHTML =
          `<div class="mini-gate">` +
          `<h4>${lang === "zh" ? "一键加密链接" : "One-click Token Link"} · /${sc.slug}/</h4>` +
          `<p>${
            lang === "zh"
              ? "默认 --mode token：点击带 ?token= 的链接直接解锁并 302 清空地址栏（注意：转发原始带 token 链接仍可直接进入）。"
              : "Default --mode token: clicking the ?token= link unlocks and 302-strips the URL bar (note: forwarding the original ?token= URL grants access)."
          }</p>` +
          `<div class="mini-input-row">` +
          `<input class="mini-input" type="text" value="?token=${sc.token}" aria-label="Token" readonly />` +
          `<button class="btn btn-sm btn-primary" type="button" id="demoUnlockBtn">${
            lang === "zh" ? "一键解锁并清理 URL" : "Open & strip ?token="
          }</button>` +
          `</div>` +
          `</div>` +
          `<div class="browser-foot"><span>${
            lang === "zh" ? "302 自动剥离地址栏防截图泄露" : "302 strips ?token= from URL bar"
          }</span><span>${
            lang === "zh"
              ? "高敏感场景用 --mode password"
              : "Use --mode password to separate secret"
          }</span></div>`;
      }

      document.getElementById("demoUnlockBtn").addEventListener("click", () => {
        setVisitorState("open");
        showToast(
          sc.isPassword
            ? lang === "zh"
              ? "密码正确，已打开预览页"
              : "Unlocked — viewing live page"
            : lang === "zh"
              ? "已通过 token 解锁并剥离 URL 参数"
              : "Unlocked via token & stripped ?token= from URL",
        );
      });
    } else {
      const title = lang === "zh" ? sc.titleZh : sc.titleEn;
      const desc = lang === "zh" ? sc.descZh : sc.descEn;
      const metricsHtml = sc.metrics
        .map(
          (m) => `<div class="preview-metric"><small>${m.k}</small><strong>${m.v}</strong></div>`,
        )
        .join("");
      body.innerHTML =
        `<div class="preview-page">` +
        `<div class="preview-meta">` +
        `<span class="http-chip http-200">${lang === "zh" ? "已解锁 · 正常浏览" : "Unlocked · Live"}</span>` +
        `<span>/${sc.slug}/</span>` +
        `</div>` +
        `<div style="font-size:15px;font-weight:600;">${title}</div>` +
        `<p style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">${desc}</p>` +
        `<div class="preview-bars">${metricsHtml}</div>` +
        `</div>` +
        `<div class="browser-foot"><span>${
          lang === "zh" ? "到期后自动失效" : `Auto-expires in ${sc.ttl}`
        }</span><span>${lang === "zh" ? "随时可一键关停" : "Revoke anytime"}</span></div>`;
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
    showToast(lang === "zh" ? "已复制命令" : "Copied command");
  });

  document.querySelectorAll("#deployTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      deployTab = btn.dataset.deploy;
      document.querySelectorAll("#deployTabs button").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      document
        .getElementById("deploy-cloudflare")
        .classList.toggle("hidden", deployTab !== "cloudflare");
      document.getElementById("deploy-ai").classList.toggle("hidden", deployTab !== "ai");
      document.getElementById("deploy-manual").classList.toggle("hidden", deployTab !== "manual");
      syncDeployCopyButton();
    });
  });

  document.getElementById("copyDeployBtn").addEventListener("click", async () => {
    const text =
      deployTab === "cloudflare"
        ? document.getElementById("cfCliText").textContent
        : deployTab === "ai"
          ? document.getElementById("aiPromptText").textContent
          : document.getElementById("manualCmdText").textContent;
    await navigator.clipboard.writeText(text.trim()).catch(() => {});
    showToast(
      lang === "zh"
        ? deployTab === "cloudflare"
          ? "已复制 CLI 登录命令"
          : deployTab === "ai"
            ? "已复制 AI 部署提示词"
            : "已复制手动命令"
        : deployTab === "cloudflare"
          ? "Copied CLI login command"
          : deployTab === "ai"
            ? "Copied AI setup prompt"
            : "Copied commands",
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
