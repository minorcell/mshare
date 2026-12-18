export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

const STABLE_SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** Parse a stable semantic version string (e.g. "0.3.7" or "v0.4.0"). Returns null for prereleases or invalid strings. */
export function parseStableSemver(raw: string | undefined | null): ParsedSemver | null {
  if (!raw) return null;
  const match = STABLE_SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/** Compare two parsed semantic versions: returns 1 if a > b, -1 if a < b, 0 if equal. */
export function compareSemver(a: ParsedSemver, b: ParsedSemver): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  return 0;
}

/** Return true only when both inputs are valid stable semver strings and latest > current. */
export function isNewerVersion(
  latest: string | undefined | null,
  current: string | undefined | null,
): boolean {
  const parsedLatest = parseStableSemver(latest);
  const parsedCurrent = parseStableSemver(current);
  if (!parsedLatest || !parsedCurrent) return false;
  return compareSemver(parsedLatest, parsedCurrent) > 0;
}
