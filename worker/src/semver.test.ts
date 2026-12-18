import { describe, expect, it } from "vitest";
import { compareSemver, isNewerVersion, parseStableSemver } from "./semver.ts";
import { WORKER_VERSION } from "./version.ts";

describe("semver & version", () => {
  it("exposes a valid stable semantic WORKER_VERSION from package.json", () => {
    expect(parseStableSemver(WORKER_VERSION)).not.toBeNull();
  });

  it("parses stable semver with or without leading v and rejects invalid/prerelease strings", () => {
    expect(parseStableSemver("0.3.7")).toEqual({ major: 0, minor: 3, patch: 7 });
    expect(parseStableSemver(" v1.2.3 ")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseStableSemver("")).toBeNull();
    expect(parseStableSemver(null)).toBeNull();
    expect(parseStableSemver(undefined)).toBeNull();
    expect(parseStableSemver("0.4.0-beta.1")).toBeNull();
    expect(parseStableSemver("1.2")).toBeNull();
  });

  it("compares major, minor, patch, and equal versions accurately", () => {
    expect(compareSemver({ major: 2, minor: 0, patch: 0 }, { major: 1, minor: 9, patch: 9 })).toBe(
      1,
    );
    expect(compareSemver({ major: 1, minor: 0, patch: 0 }, { major: 2, minor: 0, patch: 0 })).toBe(
      -1,
    );
    expect(compareSemver({ major: 0, minor: 4, patch: 0 }, { major: 0, minor: 3, patch: 9 })).toBe(
      1,
    );
    expect(compareSemver({ major: 0, minor: 3, patch: 9 }, { major: 0, minor: 4, patch: 0 })).toBe(
      -1,
    );
    expect(compareSemver({ major: 0, minor: 3, patch: 8 }, { major: 0, minor: 3, patch: 7 })).toBe(
      1,
    );
    expect(compareSemver({ major: 0, minor: 3, patch: 7 }, { major: 0, minor: 3, patch: 8 })).toBe(
      -1,
    );
    expect(compareSemver({ major: 0, minor: 3, patch: 7 }, { major: 0, minor: 3, patch: 7 })).toBe(
      0,
    );
  });

  it("evaluates isNewerVersion safely for valid, equal, older, and invalid inputs", () => {
    expect(isNewerVersion("0.4.0", "0.3.7")).toBe(true);
    expect(isNewerVersion("v0.3.8", "0.3.7")).toBe(true);
    expect(isNewerVersion("0.3.7", "0.3.7")).toBe(false);
    expect(isNewerVersion("0.3.6", "0.3.7")).toBe(false);
    expect(isNewerVersion("0.4.0-rc.1", "0.3.7")).toBe(false);
    expect(isNewerVersion("0.4.0", undefined)).toBe(false);
    expect(isNewerVersion(null, "0.3.7")).toBe(false);
  });
});
