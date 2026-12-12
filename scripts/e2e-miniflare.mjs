import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tempDir = mkdtempSync(join(tmpdir(), "mshare-e2e-"));
const configPath = join(tempDir, "wrangler.e2e.jsonc");
const persistDir = join(tempDir, "state");
const port = 18799;
const baseUrl = `http://127.0.0.1:${port}`;

const wranglerConfig = {
  name: "mshare-e2e-local",
  main: resolve("worker/src/index.ts"),
  compatibility_date: "2026-12-11",
  kv_namespaces: [{ binding: "SHARES_KV", id: "e2e-local-kv" }],
  r2_buckets: [{ binding: "ASSETS_R2", bucket_name: "mshare-e2e-local" }],
  ratelimits: [
    { name: "UNLOCK_RATE_LIMITER", namespace_id: "1001", simple: { limit: 2, period: 10 } },
    { name: "API_AUTH_RATE_LIMITER", namespace_id: "1002", simple: { limit: 2, period: 10 } },
    { name: "MISS_RATE_LIMITER", namespace_id: "1003", simple: { limit: 2, period: 10 } },
  ],
  vars: {
    ADMIN_TOKEN: "local-e2e-admin-token",
    ADMIN_SECRET: "local-e2e-admin-secret",
  },
};

writeFileSync(configPath, JSON.stringify(wranglerConfig, null, 2));

const proc = spawn(
  "wrangler",
  [
    "dev",
    "--config",
    configPath,
    "--port",
    String(port),
    "--persist-to",
    persistDir,
    "--local",
    "--ip",
    "127.0.0.1",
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

async function waitForReady() {
  for (let i = 0; i < 80; i += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop -- 轮询等待本地 wrangler dev 就绪
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 200) return;
    } catch {
      // 尚未监听，继续等待
    }
    // eslint-disable-next-line no-await-in-loop -- 轮询间隔
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev failed to become ready:\n${logs}`);
}

async function run() {
  await waitForReady();
  const auth = { Authorization: "Bearer local-e2e-admin-token" };

  // 1. 合法管理员上传 5 个文件（超过 apiAuth=2），验证不触发限流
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
    body: JSON.stringify({ rev: "r1", mode: "password", token: "pass-live", ttl: "7d" }),
  });
  assert.equal(commit.status, 200);

  // 2. /api 鉴权爆破 -> 401, 401, 429
  const apiCodes = [];
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- 顺序验证有状态限流窗口
    const res = await fetch(`${baseUrl}/api/shares`, {
      headers: { Authorization: "Bearer wrong", "CF-Connecting-IP": "203.0.113.50" },
    });
    apiCodes.push(res.status);
  }
  assert.deepEqual(apiCodes, [401, 401, 429]);

  // 3. 404 扫目录 -> 404, 404, 429
  const missCodes = [];
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- 顺序验证有状态限流窗口
    const res = await fetch(`${baseUrl}/no-such-${i}/`, {
      headers: { "CF-Connecting-IP": "203.0.113.51" },
    });
    missCodes.push(res.status);
  }
  assert.deepEqual(missCodes, [404, 404, 429]);

  // 4. 口令解锁爆破 -> 401, 401, 429
  const unlockCodes = [];
  for (let i = 0; i < 3; i += 1) {
    const form = new FormData();
    form.set("token", "bad");
    // eslint-disable-next-line no-await-in-loop -- 顺序验证有状态限流窗口
    const res = await fetch(`${baseUrl}/live/_unlock`, {
      method: "POST",
      headers: { "CF-Connecting-IP": "203.0.113.52" },
      body: form,
      redirect: "manual",
    });
    unlockCodes.push(res.status);
  }
  assert.deepEqual(unlockCodes, [401, 401, 429]);

  // 5. 另一 IP 正常解锁并拉取 R2 中的静态内容 -> 302 + Cookie -> 200
  const okForm = new FormData();
  okForm.set("token", "pass-live");
  const okUnlock = await fetch(`${baseUrl}/live/_unlock`, {
    method: "POST",
    headers: { "CF-Connecting-IP": "203.0.113.53" },
    body: okForm,
    redirect: "manual",
  });
  assert.equal(okUnlock.status, 302);
  const cookie = (okUnlock.headers.get("set-cookie") ?? "").split(";")[0];
  const page = await fetch(`${baseUrl}/live/`, {
    headers: { Cookie: cookie, "CF-Connecting-IP": "203.0.113.53" },
  });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<h1>Live Miniflare OK</h1>");

  console.log("Miniflare E2E passed:", { apiCodes, missCodes, unlockCodes });
}

try {
  await run();
} finally {
  proc.kill("SIGTERM");
  rmSync(tempDir, { recursive: true, force: true });
}
