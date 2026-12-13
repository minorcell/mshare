import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tempDir = mkdtempSync(join(tmpdir(), "mshare-pack-smoke-"));
const extractDir = join(tempDir, "extracted");
mkdirSync(extractDir, { recursive: true });

try {
  // Pack the published tarball strictly using package.json `files`
  execFileSync("npm", ["pack", "--quiet", "--pack-destination", tempDir], {
    cwd: resolve("."),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const tgz = readdirSync(tempDir).find((name) => name.endsWith(".tgz"));
  assert.ok(tgz, "npm pack did not produce a .tgz archive");

  execFileSync("tar", ["-xzf", join(tempDir, tgz), "-C", extractDir], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const cliEntry = join(extractDir, "package", "dist", "cli", "src", "index.js");

  // Run the packaged CLI outside the repo tree under native Node.js ESM
  const versionOut = execFileSync(process.execPath, [cliEntry, "--version"], {
    cwd: tempDir,
    encoding: "utf-8",
  }).trim();
  assert.match(versionOut, /^mshare v\d+\.\d+\.\d+/);

  const helpOut = execFileSync(process.execPath, [cliEntry, "--help"], {
    cwd: tempDir,
    encoding: "utf-8",
  });
  assert.ok(helpOut.includes("login"));
  assert.ok(helpOut.includes("deploy"));
  assert.ok(helpOut.includes("rotate"));

  console.log("npm pack smoke test passed:", { tgz, versionOut });
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
