import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PKG_VERSION = JSON.parse(readFileSync(resolve("package.json"), "utf-8")).version;

const tempDir = mkdtempSync(join(tmpdir(), "mshare-e2e-"));
const cliHome = join(tempDir, "home");
const fixtureDir = join(tempDir, "site");
const cliEntry = resolve("dist/cli/src/index.js");
const SHORT_TOKEN_RE = /^[2-9A-HJ-NP-Za-km-z]{12}$/;

mkdirSync(join(fixtureDir, "assets"), { recursive: true });
mkdirSync(cliHome, { recursive: true });
writeFileSync(join(fixtureDir, "index.html"), "<h1>CLI E2E Preview</h1>");
writeFileSync(join(fixtureDir, "llms.txt"), "# CLI E2E Docs\n\n> Fixture llms.txt\n");
writeFileSync(join(fixtureDir, "assets", "app.a1b2c3d4.js"), 'console.log("e2e-hashed");');

function startWrangler({ name, port, inspectorPort, vars, configPath: existingConfigPath }) {
  const persistDir = join(tempDir, `state-${name}`);
  let configPath = existingConfigPath;
  const extraArgs = [];

  if (existingConfigPath) {
    for (const [key, value] of Object.entries(vars)) {
      extraArgs.push("--var", `${key}:${value}`);
    }
  } else {
    configPath = join(tempDir, `${name}.jsonc`);
    const config = {
      name,
      main: resolve("worker/src/index.ts"),
      compatibility_date: "2026-12-12",
      rules: [
        { type: "Text", globs: ["**/*.html", "**/*.css", "**/*.portal.js"], fallthrough: true },
      ],
      kv_namespaces: [{ binding: "SHARES_KV", id: `${name}-kv` }],
      r2_buckets: [{ binding: "ASSETS_R2", bucket_name: name }],
      ratelimits: [
        { name: "UNLOCK_RATE_LIMITER", namespace_id: "1001", simple: { limit: 2, period: 10 } },
        { name: "API_AUTH_RATE_LIMITER", namespace_id: "1002", simple: { limit: 2, period: 10 } },
        { name: "MISS_RATE_LIMITER", namespace_id: "1003", simple: { limit: 2, period: 10 } },
      ],
      vars,
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
  }

  const proc = spawn(
    "wrangler",
    [
      "dev",
      "--config",
      configPath,
      "--port",
      String(port),
      "--inspector-port",
      String(inspectorPort),
      "--persist-to",
      persistDir,
      "--local",
      "--ip",
      "127.0.0.1",
      ...extraArgs,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let logs = "";
  proc.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  proc.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  async function waitForReady() {
    for (let i = 0; i < 80; i += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop -- Poll until local wrangler dev accepts connections
        const res = await fetch(`${baseUrl}/healthz`);
        if (res.status === 200) return;
      } catch {
        // Not listening yet
      }
      // eslint-disable-next-line no-await-in-loop -- Fixed poll interval
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`wrangler dev (${name}) failed to become ready:\n${logs}`);
  }

  return { proc, baseUrl, port, waitForReady };
}

function runCli(args) {
  const childEnv = { ...process.env, HOME: cliHome, MSHARE_NO_UPDATE_CHECK: "1" };
  delete childEnv.MSHARE_URL;
  delete childEnv.MSHARE_ADMIN_TOKEN;
  return execFileSync(process.execPath, [cliEntry, ...args], {
    cwd: tempDir,
    encoding: "utf-8",
    env: childEnv,
  }).trim();
}

function rawHttpRequest(port, path, headers = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk.toString();
      });
      res.on("end", () => {
        resolveReq({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    });
    req.on("error", rejectReq);
    req.end();
  });
}

const mainWorker = startWrangler({
  name: "mshare-e2e-local",
  port: 18799,
  inspectorPort: 19229,
  vars: {
    ADMIN_TOKEN: "local-e2e-admin-token",
    ADMIN_SECRET: "local-e2e-admin-secret",
  },
});

const isolatedWorker = startWrangler({
  name: "mshare-e2e-isolated",
  port: 18800,
  inspectorPort: 19230,
  vars: {
    ADMIN_TOKEN: "local-e2e-admin-token",
    ADMIN_SECRET: "local-e2e-admin-secret",
    ADMIN_HOST: "admin.e2e.local",
    SHARE_ORIGIN: "https://share.e2e.local",
  },
});

const rootTemplateWorker = startWrangler({
  name: "mshare-e2e-root-template",
  configPath: resolve("wrangler.jsonc"),
  port: 18801,
  inspectorPort: 19231,
  vars: {
    ADMIN_TOKEN: "root-template-e2e-token",
    ADMIN_SECRET: "root-template-e2e-secret",
  },
});

async function run() {
  await Promise.all([
    mainWorker.waitForReady(),
    isolatedWorker.waitForReady(),
    rootTemplateWorker.waitForReady(),
  ]);
  const { baseUrl } = mainWorker;
  const auth = { Authorization: "Bearer local-e2e-admin-token" };

  // 1. Authorized multi-file upload (> apiAuth limit) must not be throttled
  const uploadResults = await Promise.all(
    ["index.html", "a1.js", "a2.js", "a3.js", "a4.js"].map((name) =>
      fetch(`${baseUrl}/api/shares/live/revisions/r1/files/${name}`, {
        method: "PUT",
        headers: { ...auth, "CF-Connecting-IP": "198.51.100.1" },
        body: name === "index.html" ? "<h1>Live Miniflare OK</h1>" : `console.log("${name}");`,
      }),
    ),
  );
  assert.ok(uploadResults.every((r) => r.status === 200));

  const commit = await fetch(`${baseUrl}/api/shares/live/commit`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      rev: "r1",
      mode: "password",
      token: "pass-live",
      ttl: "7d",
      description: "Internal Live Password Note",
    }),
  });
  assert.equal(commit.status, 200);

  // 2. Rate limiting: /api auth brute force -> 401, 401, 429
  const apiCodes = [];
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- Stateful rate-limit window check
    const res = await fetch(`${baseUrl}/api/shares`, {
      headers: { Authorization: "Bearer wrong", "CF-Connecting-IP": "203.0.113.50" },
    });
    apiCodes.push(res.status);
  }
  assert.deepEqual(apiCodes, [401, 401, 429]);

  // 3. Rate limiting: 404 slug scan -> 404, 404, 429
  const missCodes = [];
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- Stateful rate-limit window check
    const res = await fetch(`${baseUrl}/no-such-${i}/`, {
      headers: { "CF-Connecting-IP": "203.0.113.51" },
    });
    missCodes.push(res.status);
  }
  assert.deepEqual(missCodes, [404, 404, 429]);

  // 4. Rate limiting: password unlock brute force -> 401, 401, 429 + English gate HTML
  const unlockCodes = [];
  let firstUnlockRes;
  for (let i = 0; i < 3; i += 1) {
    const form = new FormData();
    form.set("token", "bad");
    // eslint-disable-next-line no-await-in-loop -- Stateful rate-limit window check
    const res = await fetch(`${baseUrl}/live/_unlock`, {
      method: "POST",
      headers: { "CF-Connecting-IP": "203.0.113.52" },
      body: form,
      redirect: "manual",
    });
    unlockCodes.push(res.status);
    if (i === 0) firstUnlockRes = res;
  }
  assert.deepEqual(unlockCodes, [401, 401, 429]);
  const unlockGateHtml = await firstUnlockRes.text();
  assert.ok(unlockGateHtml.includes("<title>Unlock Share — live</title>"));
  assert.ok(unlockGateHtml.includes("https://share.minorcell.dev/mshare/"));
  assert.ok(!unlockGateHtml.includes("Path-scoped HttpOnly session"));
  assert.ok(!unlockGateHtml.includes("Internal Live Password Note"));

  // 5. Real compiled CLI <-> Miniflare full lifecycle (isolated HOME)
  runCli(["login", "--url", baseUrl, "--token", "local-e2e-admin-token"]);
  const whoami = JSON.parse(runCli(["whoami", "--json"]));
  assert.equal(whoami.baseUrl, baseUrl);

  const internalDesc = "Internal E2E Q4 Brief";
  const deployed = JSON.parse(
    runCli([
      "deploy",
      fixtureDir,
      "--slug",
      "cli-e2e",
      "--ttl",
      "7d",
      "--description",
      internalDesc,
      "--json",
    ]),
  );
  assert.equal(deployed.slug, "cli-e2e");
  assert.equal(deployed.mode, "token");
  assert.equal(deployed.description, internalDesc);
  assert.match(deployed.token, SHORT_TOKEN_RE);

  const listed = JSON.parse(runCli(["list", "--json"]));
  const items = Array.isArray(listed) ? listed : listed.items;
  const listedCliE2e = items.find((item) => item.slug === "cli-e2e");
  assert.ok(listedCliE2e);
  assert.equal(listedCliE2e.description, internalDesc);

  const info = JSON.parse(runCli(["info", "cli-e2e", "--json"]));
  assert.equal(info.token, deployed.token);
  assert.equal(info.description, internalDesc);

  // Unauthenticated root & subresource blocked, and visitor responses never leak description
  const blockedRootRes = await fetch(`${baseUrl}/cli-e2e/`);
  assert.equal(blockedRootRes.status, 401);
  assert.ok(!(await blockedRootRes.text()).includes(internalDesc));
  assert.equal((await fetch(`${baseUrl}/cli-e2e/assets/app.a1b2c3d4.js`)).status, 401);

  const robotsWhileProtected = await fetch(`${baseUrl}/robots.txt`);
  assert.equal(robotsWhileProtected.status, 200);
  assert.ok(!(await robotsWhileProtected.text()).includes(internalDesc));

  const llmsWhileProtected = await fetch(`${baseUrl}/llms.txt`);
  assert.equal(llmsWhileProtected.status, 404);
  assert.ok(!(await llmsWhileProtected.text()).includes(internalDesc));

  // Unlock with ?token=... -> 302 + signed HttpOnly Cookie -> 200 for root & JS subresource
  const unlockRes = await fetch(`${baseUrl}/cli-e2e/?token=${encodeURIComponent(deployed.token)}`, {
    redirect: "manual",
  });
  assert.equal(unlockRes.status, 302);
  const shareCookie = (unlockRes.headers.get("set-cookie") ?? "").split(";")[0];
  assert.match(shareCookie, /^mshare_t_cli_e2e=\d+\.[0-9a-f]{64}$/);
  assert.ok(!shareCookie.includes(deployed.token));

  // Raw plaintext token in Cookie must be rejected
  assert.equal(
    (
      await fetch(`${baseUrl}/cli-e2e/`, {
        headers: {
          Cookie: `mshare_t_cli_e2e=${deployed.token}`,
          "CF-Connecting-IP": "203.0.113.60",
        },
      })
    ).status,
    401,
  );

  const rootRes = await fetch(`${baseUrl}/cli-e2e/`, { headers: { Cookie: shareCookie } });
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get("cache-control"), "private, no-store");
  const rootBody = await rootRes.text();
  assert.equal(rootBody, "<h1>CLI E2E Preview</h1>");
  assert.ok(!rootBody.includes(internalDesc));

  // Re-deploying same slug without --description preserves existing description
  const redeployed = JSON.parse(runCli(["deploy", fixtureDir, "--slug", "cli-e2e", "--json"]));
  assert.equal(redeployed.description, internalDesc);
  assert.equal(redeployed.token, deployed.token);

  // Clearing description via update --description ""
  const clearedDesc = JSON.parse(runCli(["update", "cli-e2e", "--description", "", "--json"]));
  assert.equal(clearedDesc.description, "");
  assert.equal(JSON.parse(runCli(["info", "cli-e2e", "--json"])).description, "");

  const assetRes = await fetch(`${baseUrl}/cli-e2e/assets/app.a1b2c3d4.js`, {
    headers: { Cookie: shareCookie },
  });
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("cache-control"), "private, no-store");
  assert.equal(await assetRes.text(), 'console.log("e2e-hashed");');

  // Rotate token -> old cookie immediately rejected (401), new 12-char unambiguous token works
  const rotated = JSON.parse(runCli(["rotate", "cli-e2e", "--json"]));
  assert.notEqual(rotated.token, deployed.token);
  assert.match(rotated.token, SHORT_TOKEN_RE);
  assert.equal(
    (await fetch(`${baseUrl}/cli-e2e/`, { headers: { Cookie: shareCookie } })).status,
    401,
  );

  // Revoke -> 410 + Clear-Site-Data (plain text for non-HTML, branded HTML for browsers), re-enable -> 200, delete -> 404
  runCli(["revoke", "cli-e2e"]);
  const revokedRoot = await fetch(`${baseUrl}/cli-e2e/`);
  assert.equal(revokedRoot.status, 410);
  assert.equal(revokedRoot.headers.get("clear-site-data"), '"cache", "storage"');
  assert.equal((await fetch(`${baseUrl}/cli-e2e/assets/app.a1b2c3d4.js`)).status, 410);

  const revokedHtmlRes = await fetch(`${baseUrl}/cli-e2e/`, {
    headers: { Accept: "text/html,application/xhtml+xml", "Sec-Fetch-Dest": "document" },
  });
  assert.equal(revokedHtmlRes.status, 410);
  assert.equal(revokedHtmlRes.headers.get("content-type"), "text/html; charset=utf-8");
  const revokedHtml = await revokedHtmlRes.text();
  assert.ok(revokedHtml.includes("Share unavailable"));
  assert.ok(revokedHtml.includes("https://share.minorcell.dev/mshare/"));

  const missingHtmlRes = await fetch(`${baseUrl}/does-not-exist-e2e/`, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "Sec-Fetch-Dest": "document",
      "CF-Connecting-IP": "203.0.113.65",
    },
  });
  assert.equal(missingHtmlRes.status, 404);
  assert.equal(missingHtmlRes.headers.get("content-type"), "text/html; charset=utf-8");
  const missingHtml = await missingHtmlRes.text();
  assert.ok(missingHtml.includes("Share not found"));
  assert.ok(!missingHtml.includes("does-not-exist-e2e"));

  runCli(["update", "cli-e2e", "--enable", "--ttl", "14d", "--json"]);
  const reUnlock = await fetch(`${baseUrl}/cli-e2e/?token=${encodeURIComponent(rotated.token)}`, {
    headers: { "CF-Connecting-IP": "203.0.113.61" },
    redirect: "manual",
  });
  assert.equal(reUnlock.status, 302);

  runCli(["delete", "cli-e2e"]);
  assert.equal((await fetch(`${baseUrl}/cli-e2e/`)).status, 404);

  // 6. Real Admin Portal English HTML, split /_portal/* assets, HttpOnly Cookie auth, CSRF 403, and cleanup API
  const portalRes = await fetch(`${baseUrl}/`);
  assert.equal(portalRes.status, 200);
  const portalHtml = await portalRes.text();
  assert.ok(portalHtml.includes("<title>mshare — Admin Portal</title>"));
  assert.ok(portalHtml.includes("loginForm"));
  assert.ok(portalHtml.includes('href="/_portal/styles.css"'));
  assert.ok(portalHtml.includes('src="/_portal/api.js"'));
  assert.ok(portalHtml.includes('src="/_portal/app.js"'));
  assert.ok(
    portalHtml.includes("https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png"),
  );
  assert.ok(!portalHtml.includes('<div class="brand-mark">m</div>'));
  assert.ok(!portalHtml.includes("sessionStorage"));

  const portalAssets = [
    { path: "/_portal/styles.css", contentType: "text/css; charset=utf-8" },
    { path: "/_portal/api.js", contentType: "application/javascript; charset=utf-8" },
    { path: "/_portal/app.js", contentType: "application/javascript; charset=utf-8" },
  ];
  await Promise.all(
    portalAssets.map(async ({ path, contentType }) => {
      const portalAssetRes = await fetch(`${baseUrl}${path}`);
      assert.equal(portalAssetRes.status, 200, `${path} should return 200 on mainWorker`);
      assert.equal(portalAssetRes.headers.get("content-type"), contentType);
      assert.equal(portalAssetRes.headers.get("x-frame-options"), "DENY");
      assert.equal(portalAssetRes.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.equal(portalAssetRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(portalAssetRes.headers.get("cache-control"), "private, no-store");
      assert.ok((await portalAssetRes.text()).length > 0);
    }),
  );
  assert.equal((await fetch(`${baseUrl}/_portal/missing.js`)).status, 404);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "local-e2e-admin-token" }),
  });
  assert.equal(loginRes.status, 200);
  const setAdminCookie = loginRes.headers.get("set-cookie") ?? "";
  assert.ok(setAdminCookie.includes("mshare_admin_session="));
  assert.ok(setAdminCookie.includes("HttpOnly"));
  assert.ok(setAdminCookie.includes("SameSite=Strict"));
  const adminCookie = setAdminCookie.split(";")[0];

  assert.equal(
    (await fetch(`${baseUrl}/api/shares`, { headers: { Cookie: adminCookie } })).status,
    200,
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/api/cleanup`, {
        method: "POST",
        headers: { Cookie: adminCookie, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  const cleanupRes = await fetch(`${baseUrl}/api/cleanup`, {
    method: "POST",
    headers: { Cookie: adminCookie, Origin: baseUrl },
  });
  assert.equal(cleanupRes.status, 200);
  assert.equal((await cleanupRes.json()).ok, true);

  // 7. Public share tiered Cache-Control (HTML must-revalidate vs hashed immutable)
  runCli(["deploy", fixtureDir, "--slug", "pub-e2e", "--public", "--json"]);
  const pubHtml = await fetch(`${baseUrl}/pub-e2e/`);
  assert.equal(pubHtml.status, 200);
  assert.equal(pubHtml.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(pubHtml.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(pubHtml.headers.get("referrer-policy"), "no-referrer");
  const pubAsset = await fetch(`${baseUrl}/pub-e2e/assets/app.a1b2c3d4.js`);
  assert.equal(pubAsset.status, 200);
  assert.equal(pubAsset.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const rootLlmsBefore = await fetch(`${baseUrl}/llms.txt`);
  assert.equal(rootLlmsBefore.status, 404);
  assert.equal(rootLlmsBefore.headers.get("x-robots-tag"), "noindex, nofollow");

  // 7b. Opt-in search engine indexing & /llms.txt (--public --indexable -> --no-indexable)
  const seoInternalDesc = "Internal E2E SEO Brief";
  const indexedDeploy = JSON.parse(
    runCli([
      "deploy",
      fixtureDir,
      "--slug",
      "seo-e2e",
      "--public",
      "--indexable",
      "--description",
      seoInternalDesc,
      "--json",
    ]),
  );
  assert.equal(indexedDeploy.indexable, true);
  assert.equal(indexedDeploy.description, seoInternalDesc);

  const robotsEnabled = await fetch(`${baseUrl}/robots.txt`);
  assert.equal(robotsEnabled.status, 200);
  assert.equal(robotsEnabled.headers.get("cache-control"), "public, max-age=60");
  const robotsEnabledBody = await robotsEnabled.text();
  assert.ok(robotsEnabledBody.includes("Allow: /seo-e2e/\n"));
  assert.ok(robotsEnabledBody.includes("Disallow: /\n"));
  assert.ok(!robotsEnabledBody.includes("Allow: /pub-e2e/"));
  assert.ok(!robotsEnabledBody.includes(seoInternalDesc));

  const rootLlmsEnabled = await fetch(`${baseUrl}/llms.txt`);
  assert.equal(rootLlmsEnabled.status, 200);
  assert.equal(rootLlmsEnabled.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(rootLlmsEnabled.headers.get("cache-control"), "public, max-age=60");
  assert.equal(rootLlmsEnabled.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(rootLlmsEnabled.headers.get("x-robots-tag"), null);
  const rootLlmsEnabledBody = await rootLlmsEnabled.text();
  assert.ok(rootLlmsEnabledBody.includes(`- [/seo-e2e/](${baseUrl}/seo-e2e/llms.txt)`));
  assert.ok(!rootLlmsEnabledBody.includes("/pub-e2e/"));
  assert.ok(!rootLlmsEnabledBody.includes(seoInternalDesc));

  const shareLlms = await fetch(`${baseUrl}/seo-e2e/llms.txt`);
  assert.equal(shareLlms.status, 200);
  assert.equal(shareLlms.headers.get("x-robots-tag"), null);
  assert.equal(await shareLlms.text(), "# CLI E2E Docs\n\n> Fixture llms.txt\n");

  const seoHtml = await fetch(`${baseUrl}/seo-e2e/`);
  assert.equal(seoHtml.status, 200);
  assert.equal(seoHtml.headers.get("x-robots-tag"), null);
  assert.equal(seoHtml.headers.get("referrer-policy"), "strict-origin-when-cross-origin");

  const disabledUpdate = JSON.parse(runCli(["update", "seo-e2e", "--no-indexable", "--json"]));
  assert.equal(disabledUpdate.indexable, false);

  const robotsDisabled = await fetch(`${baseUrl}/robots.txt`);
  assert.equal(robotsDisabled.status, 200);
  assert.equal(await robotsDisabled.text(), "User-agent: *\nDisallow: /\n");

  const rootLlmsDisabled = await fetch(`${baseUrl}/llms.txt`);
  assert.equal(rootLlmsDisabled.status, 404);
  assert.equal(rootLlmsDisabled.headers.get("x-robots-tag"), "noindex, nofollow");

  const seoHtmlAfter = await fetch(`${baseUrl}/seo-e2e/`);
  assert.equal(seoHtmlAfter.status, 200);
  assert.equal(seoHtmlAfter.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(seoHtmlAfter.headers.get("referrer-policy"), "no-referrer");

  // 8. ADMIN_HOST + SHARE_ORIGIN dual-origin isolation on real Wrangler runtime
  const shareRoot = await rawHttpRequest(isolatedWorker.port, "/", { Host: "share.e2e.local" });
  assert.equal(shareRoot.status, 200);
  assert.equal(shareRoot.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(shareRoot.headers["x-robots-tag"], "noindex, nofollow");
  assert.equal(shareRoot.headers["x-frame-options"], "DENY");
  assert.equal(shareRoot.headers["cache-control"], "private, no-store");
  assert.ok(shareRoot.body.includes("mshare gateway"));
  assert.ok(shareRoot.body.includes("Powered by"));
  assert.ok(shareRoot.body.includes("https://github.com/minorcell/mshare"));
  assert.ok(
    shareRoot.body.includes(
      "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png",
    ),
  );
  assert.ok(!shareRoot.body.includes("loginForm"));
  assert.ok(!shareRoot.body.includes("/api/auth/login"));

  const shareApi = await rawHttpRequest(isolatedWorker.port, "/api/shares", {
    Host: "share.e2e.local",
    Authorization: "Bearer local-e2e-admin-token",
  });
  assert.equal(shareApi.status, 404);

  const adminRoot = await rawHttpRequest(isolatedWorker.port, "/", { Host: "admin.e2e.local" });
  assert.equal(adminRoot.status, 200);
  assert.ok(adminRoot.body.includes("<title>mshare — Admin Portal</title>"));
  assert.ok(adminRoot.body.includes("loginForm"));
  assert.ok(
    adminRoot.body.includes(
      "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png",
    ),
  );
  assert.ok(!adminRoot.body.includes('<div class="brand-mark">m</div>'));
  const adminShare = await rawHttpRequest(isolatedWorker.port, "/demo/", {
    Host: "admin.e2e.local",
  });
  assert.equal(adminShare.status, 404);

  // Split /_portal/* assets must be served on ADMIN_HOST and blocked (404) on share host
  await Promise.all(
    portalAssets.map(async ({ path, contentType }) => {
      const adminAsset = await rawHttpRequest(isolatedWorker.port, path, {
        Host: "admin.e2e.local",
      });
      assert.equal(adminAsset.status, 200, `${path} should return 200 on admin.e2e.local`);
      assert.equal(adminAsset.headers["content-type"], contentType);
      assert.equal(adminAsset.headers["x-frame-options"], "DENY");
      assert.equal(adminAsset.headers["x-robots-tag"], "noindex, nofollow");
      assert.ok(adminAsset.body.length > 0);

      const shareAsset = await rawHttpRequest(isolatedWorker.port, path, {
        Host: "share.e2e.local",
      });
      assert.equal(shareAsset.status, 404, `${path} must return 404 on share.e2e.local`);
    }),
  );
  assert.equal(
    (
      await rawHttpRequest(isolatedWorker.port, "/_portal/missing.js", {
        Host: "admin.e2e.local",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await rawHttpRequest(isolatedWorker.port, "/_portal/missing.js", {
        Host: "share.e2e.local",
      })
    ).status,
    404,
  );

  // Seed an indexable public share with llms.txt on isolatedWorker via ADMIN_HOST and verify /robots.txt + /llms.txt isolation
  const isoUploadLlms = await new Promise((resolveReq, rejectReq) => {
    const payload = "# Isolated SEO Docs\n";
    const req = http.request(
      {
        host: "127.0.0.1",
        port: isolatedWorker.port,
        path: "/api/shares/iso-seo/revisions/r1/files/llms.txt",
        method: "PUT",
        headers: {
          Host: "admin.e2e.local",
          Authorization: "Bearer local-e2e-admin-token",
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk.toString();
        });
        res.on("end", () => resolveReq({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", rejectReq);
    req.write(payload);
    req.end();
  });
  assert.equal(isoUploadLlms.status, 200);

  const isoCommit = await new Promise((resolveReq, rejectReq) => {
    const payload = JSON.stringify({ rev: "r1", mode: "public", indexable: true });
    const req = http.request(
      {
        host: "127.0.0.1",
        port: isolatedWorker.port,
        path: "/api/shares/iso-seo/commit",
        method: "POST",
        headers: {
          Host: "admin.e2e.local",
          Authorization: "Bearer local-e2e-admin-token",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk.toString();
        });
        res.on("end", () => resolveReq({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", rejectReq);
    req.write(payload);
    req.end();
  });
  assert.equal(isoCommit.status, 200);

  const isoShareRobots = await rawHttpRequest(isolatedWorker.port, "/robots.txt", {
    Host: "share.e2e.local",
  });
  assert.equal(isoShareRobots.status, 200);
  assert.equal(isoShareRobots.body, "User-agent: *\nAllow: /iso-seo/\nDisallow: /\n");

  const isoAdminRobots = await rawHttpRequest(isolatedWorker.port, "/robots.txt", {
    Host: "admin.e2e.local",
  });
  assert.equal(isoAdminRobots.status, 200);
  assert.equal(isoAdminRobots.body, "User-agent: *\nDisallow: /\n");

  const isoShareLlms = await rawHttpRequest(isolatedWorker.port, "/llms.txt", {
    Host: "share.e2e.local",
  });
  assert.equal(isoShareLlms.status, 200);
  assert.equal(isoShareLlms.headers["x-robots-tag"], undefined);
  assert.ok(isoShareLlms.body.includes("- [/iso-seo/](http://share.e2e.local/iso-seo/llms.txt)"));

  const isoAdminLlms = await rawHttpRequest(isolatedWorker.port, "/llms.txt", {
    Host: "admin.e2e.local",
  });
  assert.equal(isoAdminLlms.status, 404);
  assert.equal(isoAdminLlms.headers["x-robots-tag"], "noindex, nofollow");

  // 9. Committed root wrangler.jsonc template E2E (auto-provisioned KV without id + R2)
  const tplBaseUrl = rootTemplateWorker.baseUrl;
  const tplHealthRes = await fetch(`${tplBaseUrl}/healthz`);
  assert.equal(tplHealthRes.status, 200);
  assert.deepEqual(await tplHealthRes.json(), { status: "ok" });

  const tplPortalRes = await fetch(`${tplBaseUrl}/`);
  assert.equal(tplPortalRes.status, 200);
  const tplPortalHtml = await tplPortalRes.text();
  assert.ok(tplPortalHtml.includes("<title>mshare — Admin Portal</title>"));
  assert.ok(tplPortalHtml.includes("loginForm"));

  await Promise.all(
    portalAssets.map(async ({ path, contentType }) => {
      const res = await fetch(`${tplBaseUrl}${path}`);
      assert.equal(res.status, 200, `${path} should return 200 on rootTemplateWorker`);
      assert.equal(res.headers.get("content-type"), contentType);
      assert.ok((await res.text()).length > 0);
    }),
  );
  assert.equal((await fetch(`${tplBaseUrl}/_portal/missing.js`)).status, 404);

  const tplLoginRes = await fetch(`${tplBaseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "root-template-e2e-token" }),
  });
  assert.equal(tplLoginRes.status, 200);
  const tplSetAdminCookie = tplLoginRes.headers.get("set-cookie") ?? "";
  assert.ok(tplSetAdminCookie.includes("mshare_admin_session="));
  assert.ok(tplSetAdminCookie.includes("HttpOnly"));
  assert.ok(tplSetAdminCookie.includes("SameSite=Strict"));
  const tplAdminCookie = tplSetAdminCookie.split(";")[0];

  const tplUploadRes = await fetch(
    `${tplBaseUrl}/api/shares/tpl-live/revisions/r1/files/index.html`,
    {
      method: "PUT",
      headers: {
        Cookie: tplAdminCookie,
        Origin: tplBaseUrl,
        "Content-Type": "text/html; charset=utf-8",
      },
      body: "<h1>Root Template E2E OK</h1>",
    },
  );
  assert.equal(tplUploadRes.status, 200);

  const tplCommitRes = await fetch(`${tplBaseUrl}/api/shares/tpl-live/commit`, {
    method: "POST",
    headers: {
      Cookie: tplAdminCookie,
      Origin: tplBaseUrl,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ rev: "r1", mode: "token", ttl: "1d" }),
  });
  assert.equal(tplCommitRes.status, 200);
  const tplCommitted = await tplCommitRes.json();
  assert.equal(tplCommitted.slug, "tpl-live");
  assert.equal(tplCommitted.mode, "token");
  assert.match(tplCommitted.token, SHORT_TOKEN_RE);

  // Confirm KV persistence via admin GET and unauthenticated block -> token unlock -> authenticated R2 read
  const tplMetaRes = await fetch(`${tplBaseUrl}/api/shares/tpl-live`, {
    headers: { Cookie: tplAdminCookie },
  });
  assert.equal(tplMetaRes.status, 200);

  assert.equal((await fetch(`${tplBaseUrl}/tpl-live/`)).status, 401);
  const tplUnlockRes = await fetch(
    `${tplBaseUrl}/tpl-live/?token=${encodeURIComponent(tplCommitted.token)}`,
    { redirect: "manual" },
  );
  assert.equal(tplUnlockRes.status, 302);
  const tplShareCookie = (tplUnlockRes.headers.get("set-cookie") ?? "").split(";")[0];
  assert.match(tplShareCookie, /^mshare_t_tpl_live=\d+\.[0-9a-f]{64}$/);

  const tplReadRes = await fetch(`${tplBaseUrl}/tpl-live/`, {
    headers: { Cookie: tplShareCookie },
  });
  assert.equal(tplReadRes.status, 200);
  assert.equal(await tplReadRes.text(), "<h1>Root Template E2E OK</h1>");

  // 10. Version awareness contract on real Miniflare Worker & CLI
  const healthCheck = await (await fetch(`${tplBaseUrl}/healthz`)).json();
  assert.deepEqual(healthCheck, { status: "ok" });
  assert.equal((await fetch(`${tplBaseUrl}/api/meta`)).status, 401);
  const authMetaRes = await fetch(`${tplBaseUrl}/api/meta`, {
    headers: { Cookie: tplAdminCookie },
  });
  assert.equal(authMetaRes.status, 200);
  assert.deepEqual(await authMetaRes.json(), {
    workerVersion: PKG_VERSION,
    updateCheckDisabled: false,
  });
  const whoamiJson = JSON.parse(runCli(["whoami", "--json"]));
  assert.equal(whoamiJson.cliVersion, PKG_VERSION);
  assert.equal(whoamiJson.workerVersion, PKG_VERSION);
  assert.equal(whoamiJson.updateAvailable, false);

  console.log("Miniflare + CLI E2E passed:", {
    apiCodes,
    missCodes,
    unlockCodes,
    cliLifecycle: "ok",
    adminCookieCsrf: "ok",
    publicCacheControl: "ok",
    optInIndexable: "ok",
    dualOriginIsolation: "ok",
    rootTemplateAutoProvision: "ok",
    versionAwareness: PKG_VERSION,
  });
}

try {
  await run();
} finally {
  mainWorker.proc.kill("SIGTERM");
  isolatedWorker.proc.kill("SIGTERM");
  rootTemplateWorker.proc.kill("SIGTERM");
  rmSync(tempDir, { recursive: true, force: true });
}
