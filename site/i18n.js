// Bilingual copy dictionary (EN / ZH) for the official mshare website.
window.MSHARE_I18N = {
  en: {
    page_title: "mshare — Private links for every report, prototype & web app your agent builds",
    lang_toggle: "中文",

    hero_l1: "Private links for every",
    hero_l2: "report, prototype & web app",
    hero_l3: "your agent builds.",
    hero_sub: "Open-source. Self-hosted on your Cloudflare. $0/month.",
    hero_cta_primary: "Copy Agent Prompt",
    hero_cta_copied: "Copied ✓",
    hero_cta_secondary: "Deploy to Cloudflare",

    agents_label: "WORKS WITH EVERY CODING AGENT",

    sc_kicker: "HOW IT WORKS",
    sc_h2: "Full control over every link.",

    t1_nav: "Token Link",
    t1_tag: "DEFAULT",
    t1_title: "One-click private access, auto-expiring in 7 days",
    t1_desc:
      "Built for internal AI reports, daily briefs, and quick team reviews. Recipients click once — mshare sets a path-scoped HttpOnly cookie and strips ?token= from the address bar via 302.",

    t2_nav: "Password Gate",
    t2_tag: "SEPARATE PASSCODE",
    t2_title: "Link and passcode travel through separate channels",
    t2_desc:
      "Made for client prototypes, pitch decks, and sensitive drafts. Query ?token= unlock is disabled completely — even a forwarded link requires the passcode on a rate-limited gate.",

    t3_nav: "Public & Indexable",
    t3_tag: "OPT-IN PUBLIC",
    t3_title: "Explicitly open sites with automatic robots.txt & llms.txt",
    t3_desc:
      "Ideal for open-source websites, public docs, and personal pages — just like this website. Every other share on your gateway remains private and noindex by default.",

    t4_nav: "Revoke & Cleanup",
    t4_tag: "ZERO MAINTENANCE",
    t4_title: "Instant 410 revocation and daily R2 self-cleanup",
    t4_desc:
      "Need to pull a preview early? Revoked or expired shares immediately return 410 Gone with Clear-Site-Data across all HTML and subresources, while a daily Cron sweeps stale R2 files.",

    t5_nav: "Your Cloudflare",
    t5_tag: "SELF-HOSTED · $0/MO",
    t5_title: "100% inside your Cloudflare account — zero third-party SaaS",
    t5_desc:
      "Assets stay in your own R2 bucket and metadata in your KV namespace. Publish from your agent, CLI, or built-in drag-and-drop Admin Portal, with optional ADMIN_HOST isolation and HIDE_BRANDING white-label.",

    vis_t1_l1: "1 · SHARED LINK",
    vis_t1_s1: "12-char unambiguous token",
    vis_t1_l2: "2 · FIRST VISIT",
    vis_t1_s2: "Sets Path=/q4-report/ HttpOnly cookie and strips ?token=",
    vis_t1_l3: "3 · PROTECTION",
    vis_t1_s3: "Unauthenticated HTML & assets return 401",

    vis_t2_l1: "LINK & PASSCODE SEPARATED",
    vis_t2_p1: "Passcode: k7Pm4xR9nQ2w",
    vis_t2_p2: "?token= disabled",
    vis_t2_s1: "Rate-limited unlock gate with optional Cloudflare Turnstile",
    vis_t2_head: "Protected Share",
    vis_t2_len: "12 chars",
    vis_t2_btn: "Unlock share",

    vis_t3_l1: "PUBLIC URL",
    vis_t3_p1: "Indexable",
    vis_t3_p2: "Edge cached",
    vis_t3_l2: "DYNAMIC /robots.txt",
    vis_t3_s2: "Private shares stay invisible",
    vis_t3_l3: "ROOT /llms.txt",
    vis_t3_s3: "Automatic discovery for coding agents",

    vis_t4_l1: "VISITOR RESPONSE",
    vis_t4_v1: "Share expired — no longer available",
    vis_t4_s1: "Sends Clear-Site-Data and blocks every HTML & static asset immediately",
    vis_t4_l2: "BACKGROUND SWEEP",
    vis_t4_p1: "Expired shares",
    vis_t4_p2: "Old revisions",
    vis_t4_p3: "Orphan files",
    vis_t4_s2: "Keeps your R2 bucket tidy automatically",

    vis_t5_l1: "EDGE GATEWAY",
    vis_t5_p1: "ADMIN_HOST isolation",
    vis_t5_p2: "Zero injection",
    vis_t5_l2: "YOUR STORAGE",
    vis_t5_v2: "Your R2 + Your KV",
    vis_t5_p3: "$0 free tier",
    vis_t5_l3: "PUBLISH & BRANDING",
    vis_t5_p4: "Drag & drop",

    cmp_kicker: "COMPARE",
    cmp_h2: "Why teams self-host with mshare.",
    cmp_h_feature: "Dimension",
    cmp_h_zip: "Zip / Chat file",
    cmp_h_saas: "Hosted SaaS",
    cmp_h_mshare: "mshare (Self-hosted)",
    cmp_r1_f: "Data ownership",
    cmp_r1_z: "Duplicated in chat history",
    cmp_r1_s: "Third-party servers",
    cmp_r1_m: "Your own Cloudflare R2 & KV",
    cmp_r2_f: "Relative CSS / JS / SPAs",
    cmp_r2_z: "Often broken locally",
    cmp_r2_s: "Works",
    cmp_r2_m: "Atomic multi-file revisions",
    cmp_r3_f: "Private access & revocation",
    cmp_r3_z: "Cannot revoke once sent",
    cmp_r3_s: "Varies / paid tiers",
    cmp_r3_m: "Token link, password gate, instant 410",
    cmp_r4_f: "Cleanup & expiry",
    cmp_r4_z: "Manual",
    cmp_r4_s: "Fixed short window or paid",
    cmp_r4_m: "Custom TTL + daily R2 sweep",
    cmp_r5_f: "Recurring cost",
    cmp_r5_z: "$0",
    cmp_r5_s: "Seat / usage subscriptions",
    cmp_r5_m: "$0 on Cloudflare free tier",

    dep_kicker: "SELF-HOST",
    dep_h2: "Self-host in 3 minutes.",
    dep_left_title: "1-Click Browser Deploy + CLI",
    dep_left_desc: "Auto-provisions SHARES_KV and ASSETS_R2 in your Cloudflare — no git clone.",
    dep_right_title: "Or let your AI Agent set it up",
    dep_right_desc: "Install the skill once so your agent deploys and shares on command.",
    btn_copy: "Copy",
    btn_copied: "Copied",

    faq_kicker: "FAQ",
    faq_h2: "Questions",
    faq_q1: "Does it actually cost $0/month on Cloudflare?",
    faq_a1:
      "Yes for personal and small-team sharing — fits comfortably inside Cloudflare's free Workers, KV, and 10 GB R2 tier with zero egress fees.",
    faq_q2: "Token mode vs. --mode password?",
    faq_a2:
      "Token mode opens in one click via ?token= and strips the query into an HttpOnly cookie. --mode password disables ?token= completely so visitors must enter the passcode.",
    faq_q3: "Why self-host instead of a third-party hosting site?",
    faq_a3:
      "Internal reports, unreleased prototypes, and client drafts stay inside your own Cloudflare account under your own domain.",
    faq_q4: "Can I hide mshare branding for client deliveries?",
    faq_a4:
      'Yes. Published HTML is never modified, and HIDE_BRANDING="true" removes all mshare branding from unlock, 410/404, and gateway pages.',
    faq_q5: "Can I isolate the Admin Portal onto a separate domain?",
    faq_a5:
      "Yes. Configure ADMIN_HOST and SHARE_ORIGIN so the Admin Portal and /api/* are completely unreachable from your share domain.",
    faq_q6: "How does an AI agent use mshare?",
    faq_a6:
      "Install via `npx skills add minorcell/skills --skill mshare` or read https://share.minorcell.dev/mshare/llms.txt.",

    foot_proof: "Open-source private static sharing · Hosted on mshare itself.",
    foot_skill: "Agent Skill",
    foot_contrib: "Contributing",
    foot_license: "MIT License",
  },

  zh: {
    page_title: "mshare — 把 Agent 做的报告、原型与网页应用变成私密链接",
    lang_toggle: "EN",

    hero_l1: "把你的 Agent 做的",
    hero_l2: "报告、原型与网页应用",
    hero_l3: "一键变成私密链接。",
    hero_sub: "开源 · 运行在你自己的 Cloudflare · 月费 $0。",
    hero_cta_primary: "复制 Agent 提示词",
    hero_cta_copied: "已复制 ✓",
    hero_cta_secondary: "一键部署到 Cloudflare",

    agents_label: "适配主流 AI CODING AGENT",

    sc_kicker: "HOW IT WORKS",
    sc_h2: "每一条分享，尽在掌控。",

    t1_nav: "口令直达",
    t1_tag: "默认模式",
    t1_title: "点开即看，7 天后自动失效",
    t1_desc:
      "适合团队内部 AI 报告、日报与临时评审。访客点击一次即可查看，首次访问自动签发路径隔离 HttpOnly Cookie 并 302 抹去地址栏 ?token=。",

    t2_nav: "独立密码门",
    t2_tag: "链接与口令分离",
    t2_title: "转发链接也打不开，口令另行发送",
    t2_desc:
      "适合发给外部客户的交互原型、商业方案与敏感文档。彻底禁用 URL 参数解锁，访客必须在带速率限制与可选 Turnstile 的解锁页输入口令。",

    t3_nav: "公开与可收录",
    t3_tag: "按需公开",
    t3_title: "显式放开收录，自动生成 robots.txt 与 llms.txt",
    t3_desc:
      "适合开源项目官网、公开文档与个人主页 — 就像本官方网站本身。同一网关下其余未开启公开的分享依然严格私密与 noindex。",

    t4_nav: "即时撤回与清理",
    t4_tag: "零人工维护",
    t4_title: "随时一键 410 撤回，后台每日自动清扫 R2",
    t4_desc:
      "临时想收回预览？过期或撤回后，所有 HTML 与子资源立即返回 410 Gone 并下发 Clear-Site-Data，每日定时 Cron 自动回收过期与旧版本存储。",

    t5_nav: "自有 Cloudflare",
    t5_tag: "自部署 · $0/月",
    t5_title: "100% 留在你自己的 Cloudflare，不经过第三方 SaaS",
    t5_desc:
      "静态文件存于你自己的 R2，元数据存于你自己的 KV。支持 Agent、CLI 与内置浏览器拖拽后台发布，可选独立 ADMIN_HOST 隔离与 HIDE_BRANDING 彻底白标。",

    vis_t1_l1: "1 · 分享链接",
    vis_t1_s1: "12 位无歧义随机口令",
    vis_t1_l2: "2 · 首次访问",
    vis_t1_s2: "写入路径隔离 HttpOnly Cookie 并抹去地址栏 ?token=",
    vis_t1_l3: "3 · 访问保护",
    vis_t1_s3: "未授权访问 HTML 与静态子资源一律返回 401",

    vis_t2_l1: "链接与口令分离发送",
    vis_t2_p1: "口令: k7Pm4xR9nQ2w",
    vis_t2_p2: "禁用 ?token=",
    vis_t2_s1: "速率限制解锁门禁，可选接入 Cloudflare Turnstile",
    vis_t2_head: "受保护的分享",
    vis_t2_len: "12 位口令",
    vis_t2_btn: "解锁查看",

    vis_t3_l1: "公开访问地址",
    vis_t3_p1: "允许收录",
    vis_t3_p2: "边缘缓存",
    vis_t3_l2: "动态 /robots.txt",
    vis_t3_s2: "同一网关下其余私有分享保持不可见",
    vis_t3_l3: "根目录 /llms.txt",
    vis_t3_s3: "自动面向 AI Agent 暴露可发现目录",

    vis_t4_l1: "访客侧响应",
    vis_t4_v1: "该分享已过期或被撤回",
    vis_t4_s1: "立即下发 Clear-Site-Data 并拦截全部 HTML 与静态资源",
    vis_t4_l2: "后台定时清扫",
    vis_t4_p1: "过期分享",
    vis_t4_p2: "历史版本",
    vis_t4_p3: "孤儿对象",
    vis_t4_s2: "每日自动保持 R2 存储桶整洁",

    vis_t5_l1: "边缘网关",
    vis_t5_p1: "ADMIN_HOST 域名隔离",
    vis_t5_p2: "零 HTML 注入",
    vis_t5_l2: "自有存储",
    vis_t5_v2: "你的 R2 + 你的 KV",
    vis_t5_p3: "$0 免费额度",
    vis_t5_l3: "发布与白标",
    vis_t5_p4: "浏览器拖拽上传",

    cmp_kicker: "COMPARE",
    cmp_h2: "为什么选择自部署 mshare。",
    cmp_h_feature: "维度",
    cmp_h_zip: "发压缩包 / 传文件",
    cmp_h_saas: "第三方托管平台",
    cmp_h_mshare: "mshare（自部署）",
    cmp_r1_f: "数据归属",
    cmp_r1_z: "散落在聊天记录里",
    cmp_r1_s: "第三方服务器",
    cmp_r1_m: "100% 在你的 Cloudflare R2 & KV",
    cmp_r2_f: "相对路径 CSS / JS / SPA",
    cmp_r2_z: "本地打开常错乱",
    cmp_r2_s: "正常",
    cmp_r2_m: "多文件原子化版本发布",
    cmp_r3_f: "私密门禁与随时撤回",
    cmp_r3_z: "发出即失控",
    cmp_r3_s: "依赖付费档位",
    cmp_r3_m: "口令链接、密码门、即时 410",
    cmp_r4_f: "过期与清理",
    cmp_r4_z: "手工处理",
    cmp_r4_s: "固定短期限或付费保留",
    cmp_r4_m: "自定义 TTL + 每日自动清理 R2",
    cmp_r5_f: "长期成本",
    cmp_r5_z: "$0",
    cmp_r5_s: "按席位或流量订阅",
    cmp_r5_m: "Cloudflare 免费额度内 $0",

    dep_kicker: "SELF-HOST",
    dep_h2: "3 分钟完成自部署。",
    dep_left_title: "浏览器一键部署 + CLI",
    dep_left_desc: "自动创建 SHARES_KV 与 ASSETS_R2，无需本地 git clone。",
    dep_right_title: "或交给 AI Agent 自动部署",
    dep_right_desc: "安装一次 Skill，Agent 即可代劳部署与日常分享。",
    btn_copy: "复制",
    btn_copied: "已复制",

    faq_kicker: "FAQ",
    faq_h2: "常见问题",
    faq_q1: "在 Cloudflare 上真的 $0/月吗？",
    faq_a1:
      "个人与小团队日常分享完全落在 Cloudflare 免费 Workers、KV 与 10 GB 免流量费 R2 额度内。",
    faq_q2: "默认 token 和 --mode password 有什么区别？",
    faq_a2:
      "token 模式点击 ?token= 直达并 302 抹去参数写入 HttpOnly Cookie；--mode password 彻底禁用 URL 参数，必须输入口令。",
    faq_q3: "为什么要自部署，而不是传给第三方网站？",
    faq_a3: "内部报告、未上线原型和客户提案始终留在你自己的 Cloudflare 账号与自有域名下。",
    faq_q4: "给客户交付时可以隐藏 mshare 标识吗？",
    faq_a4:
      '可以。托管 HTML 绝不注入任何代码，设置 HIDE_BRANDING="true" 即可隐藏解锁页、410/404 与网关页上的标识。',
    faq_q5: "可以把管理后台隔离到独立域名吗？",
    faq_a5: "可以。配置 ADMIN_HOST 与 SHARE_ORIGIN 后，管理后台与 /api/* 在分享域名上完全不可达。",
    faq_q6: "AI Agent 如何自动使用 mshare？",
    faq_a6:
      "运行 `npx skills add minorcell/skills --skill mshare`，或阅读 https://share.minorcell.dev/mshare/llms.txt。",

    foot_proof: "开源私有静态分享网关 · 本官方网站本身即托管于 mshare。",
    foot_skill: "Agent Skill",
    foot_contrib: "贡献指南",
    foot_license: "MIT 协议",
  },
};
