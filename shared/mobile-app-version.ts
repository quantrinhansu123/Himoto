export interface MobileAppVersionPolicy {
  minVersion: string;
  latestVersion: string;
  androidDownloadUrl: string;
  iosDownloadUrl: string;
  message: string;
  checkedAt: string;
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(version: string | null | undefined): [number, number, number] | null {
  if (typeof version !== "string") return null;
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

export function isVersionOutdated(
  current: string | null | undefined,
  minVersion: string | null | undefined,
): boolean {
  if (!parseSemver(current) || !parseSemver(minVersion)) return false;
  return compareVersions(current!, minVersion!) < 0;
}

const isSafeUrl = (value: unknown) =>
  typeof value === "string" &&
  (value === "" || (/^https:\/\/\S{1,2000}$/.test(value) && value.length <= 2048));

export function isMobileAppVersionPolicy(value: unknown): value is MobileAppVersionPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.minVersion === "string" &&
    (row.minVersion === "" || parseSemver(row.minVersion) !== null) &&
    typeof row.latestVersion === "string" &&
    (row.latestVersion === "" || parseSemver(row.latestVersion) !== null) &&
    isSafeUrl(row.androidDownloadUrl) &&
    isSafeUrl(row.iosDownloadUrl) &&
    typeof row.message === "string" &&
    row.message.length <= 500 &&
    typeof row.checkedAt === "string" &&
    row.checkedAt.length <= 40
  );
}
