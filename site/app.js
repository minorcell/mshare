(function () {
  const I18N = window.MSHARE_I18N || { en: {}, zh: {} };
  const AGENTS = Array.isArray(window.MSHARE_AGENTS) ? window.MSHARE_AGENTS : [];
  const AGENT_PROMPT =
    "Please read https://minorcell.dev/skills.md to install the `mshare` skill first, then deploy minorcell/mshare to my own Cloudflare account and verify the local mshare CLI login.";

  const MOON_SVG = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  const SUN_SVG =
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';

  let lang = detectLang();
  let activeTab = "token";

  function detectLang() {
    try {
      const saved = localStorage.getItem("mshare_site_lang");
      if (saved === "en" || saved === "zh") return saved;
    } catch {}
    return navigator.language && navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
  }

  function t(key) {
    return (I18N[lang] && I18N[lang][key]) || (I18N.en && I18N.en[key]) || key;
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }

  function applyTheme(next) {
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("mshare_site_theme", next);
    } catch {}
    const icon = document.getElementById("themeIcon");
    if (icon) icon.innerHTML = next === "dark" ? SUN_SVG : MOON_SVG;
  }

  function copyText(text, onDone) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(onDone);
    } else {
      onDone();
    }
  }

  function renderAgentMarquee() {
    const track = document.getElementById("agentMarquee");
    if (!track || AGENTS.length === 0) return;
    const renderItems = (dup) =>
      AGENTS.map(
        (a) =>
          '<span class="agent-logo-item"' +
          (dup ? ' aria-hidden="true"' : "") +
          ">" +
          a.svg +
          "<span>" +
          a.name +
          "</span></span>",
      ).join("");
    track.innerHTML = renderItems(false) + renderItems(true);
  }

  function buildVisual(tab) {
    if (tab === "token") {
      return (
        '<div class="vis-row">' +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t1_l1") +
        "</span>" +
        '<div class="vis-value">share.yours.dev/q4-report/<span class="vis-accent">?token=k7Pm4xR9nQ2w</span></div>' +
        '<div class="vis-sub">' +
        t("vis_t1_s1") +
        "</div>" +
        "</div>" +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t1_l2") +
        "</span>" +
        '<div class="vis-value">302 → /q4-report/</div>' +
        '<div class="vis-sub">' +
        t("vis_t1_s2") +
        "</div>" +
        "</div>" +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t1_l3") +
        "</span>" +
        '<div class="vis-pills"><span class="vis-pill vis-pill-ok">200 OK</span><span class="vis-pill">noindex</span><span class="vis-pill">7d TTL</span></div>' +
        '<div class="vis-sub">' +
        t("vis_t1_s3") +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }

    if (tab === "password") {
      return (
        '<div class="vis-row-2">' +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t2_l1") +
        "</span>" +
        '<div class="vis-value">https://share.yours.dev/client-pitch/</div>' +
        '<div class="vis-pills"><span class="vis-pill">' +
        t("vis_t2_p1") +
        '</span><span class="vis-pill">' +
        t("vis_t2_p2") +
        "</span></div>" +
        '<div class="vis-sub">' +
        t("vis_t2_s1") +
        "</div>" +
        "</div>" +
        '<div class="vis-gate-mock">' +
        '<div class="vis-gate-head"><span>' +
        t("vis_t2_head") +
        '</span><span class="vis-pill">/client-pitch/</span></div>' +
        '<div class="vis-gate-field"><span>••••••••••••</span><span>' +
        t("vis_t2_len") +
        "</span></div>" +
        '<div class="vis-gate-btn">' +
        t("vis_t2_btn") +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }

    if (tab === "public") {
      return (
        '<div class="vis-row">' +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t3_l1") +
        "</span>" +
        '<div class="vis-value">https://share.yours.dev/mshare/</div>' +
        '<div class="vis-pills"><span class="vis-pill vis-pill-ok">' +
        t("vis_t3_p1") +
        '</span><span class="vis-pill">' +
        t("vis_t3_p2") +
        "</span></div>" +
        "</div>" +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t3_l2") +
        "</span>" +
        '<div class="vis-value">Allow: /mshare/<br/>Disallow: /</div>' +
        '<div class="vis-sub">' +
        t("vis_t3_s2") +
        "</div>" +
        "</div>" +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t3_l3") +
        "</span>" +
        '<div class="vis-value">- [/mshare/](/mshare/llms.txt)</div>' +
        '<div class="vis-sub">' +
        t("vis_t3_s3") +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }

    if (tab === "revoke") {
      return (
        '<div class="vis-row-2">' +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t4_l1") +
        "</span>" +
        '<div class="vis-pills"><span class="vis-pill">410 · EXPIRED</span><span class="vis-pill">410 · REVOKED</span></div>' +
        '<div class="vis-value">' +
        t("vis_t4_v1") +
        "</div>" +
        '<div class="vis-sub">' +
        t("vis_t4_s1") +
        "</div>" +
        "</div>" +
        '<div class="vis-tile">' +
        '<span class="vis-label">' +
        t("vis_t4_l2") +
        "</span>" +
        '<div class="vis-value">Cron 0 3 * * * (Daily)</div>' +
        '<div class="vis-pills"><span class="vis-pill vis-pill-ok">' +
        t("vis_t4_p1") +
        '</span><span class="vis-pill">' +
        t("vis_t4_p2") +
        '</span><span class="vis-pill">' +
        t("vis_t4_p3") +
        "</span></div>" +
        '<div class="vis-sub">' +
        t("vis_t4_s2") +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }

    return (
      '<div class="vis-row">' +
      '<div class="vis-tile">' +
      '<span class="vis-label">' +
      t("vis_t5_l1") +
      "</span>" +
      '<div class="vis-value">Cloudflare Workers</div>' +
      '<div class="vis-pills"><span class="vis-pill">' +
      t("vis_t5_p1") +
      '</span><span class="vis-pill">' +
      t("vis_t5_p2") +
      "</span></div>" +
      "</div>" +
      '<div class="vis-tile">' +
      '<span class="vis-label">' +
      t("vis_t5_l2") +
      "</span>" +
      '<div class="vis-value">' +
      t("vis_t5_v2") +
      "</div>" +
      '<div class="vis-pills"><span class="vis-pill vis-pill-ok">' +
      t("vis_t5_p3") +
      '</span><span class="vis-pill">10 GB R2</span></div>' +
      "</div>" +
      '<div class="vis-tile">' +
      '<span class="vis-label">' +
      t("vis_t5_l3") +
      "</span>" +
      '<div class="vis-value">Agent · CLI · Web Portal</div>' +
      '<div class="vis-pills"><span class="vis-pill">' +
      t("vis_t5_p4") +
      '</span><span class="vis-pill">HIDE_BRANDING=true</span></div>' +
      "</div>" +
      "</div>"
    );
  }

  function renderShowcase() {
    const stage = document.getElementById("scStage");
    if (!stage) return;
    const map = {
      token: "t1",
      password: "t2",
      public: "t3",
      revoke: "t4",
      cloudflare: "t5",
    };
    const p = map[activeTab] || "t1";
    stage.innerHTML =
      "<div>" +
      '<span class="sc-tag">' +
      t(p + "_tag") +
      "</span>" +
      '<h3 class="sc-title">' +
      t(p + "_title") +
      "</h3>" +
      '<p class="sc-desc">' +
      t(p + "_desc") +
      "</p>" +
      "</div>" +
      buildVisual(activeTab);
  }

  function applyLang() {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.title = t("page_title");
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = t(key);
    });
    renderShowcase();
  }

  // Event listeners
  document.getElementById("themeBtn").addEventListener("click", () => {
    applyTheme(currentTheme() === "dark" ? "light" : "dark");
  });

  document.getElementById("langBtn").addEventListener("click", () => {
    lang = lang === "zh" ? "en" : "zh";
    try {
      localStorage.setItem("mshare_site_lang", lang);
    } catch {}
    applyLang();
  });

  let heroCopyTimer = null;
  document.getElementById("heroCopyBtn").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    copyText(AGENT_PROMPT, () => {
      btn.classList.add("copied");
      if (heroCopyTimer) clearTimeout(heroCopyTimer);
      heroCopyTimer = setTimeout(() => {
        btn.classList.remove("copied");
      }, 2000);
    });
  });

  document.getElementById("scNav").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (!btn) return;
    activeTab = btn.getAttribute("data-tab");
    document.querySelectorAll("#scNav [data-tab]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    renderShowcase();
  });

  document.querySelectorAll("[data-copy-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-copy-id");
      const el = id ? document.getElementById(id) : null;
      if (!el) return;
      copyText(el.textContent.trim(), () => {
        btn.textContent = t("btn_copied");
        setTimeout(() => {
          btn.textContent = t("btn_copy");
        }, 1400);
      });
    });
  });

  renderAgentMarquee();
  applyTheme(currentTheme());
  applyLang();
})();
