import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const UPDATE_CHECK_CACHE_FILE = "update-check.json";
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 750;
const DISABLED_ENV_VALUES = new Set(["1", "true", "yes", "on"]);

export interface PackageUpdateNotice {
  currentVersion: string;
  latestVersion: string;
  command: string;
}

export interface CheckForPackageUpdateOptions {
  homePath: string;
  currentVersion: string;
  packageName: string;
  fetch?: typeof globalThis.fetch;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  cacheTtlMs?: number;
  timeoutMs?: number;
  registryUrl?: string;
}

export async function checkForPackageUpdate({
  homePath,
  currentVersion,
  packageName,
  fetch = globalThis.fetch,
  env = process.env,
  now = () => new Date(),
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  registryUrl,
}: CheckForPackageUpdateOptions): Promise<PackageUpdateNotice | null> {
  if (isUpdateCheckDisabled(env) || typeof fetch !== "function") {
    return null;
  }

  const checkedAt = now();
  if (await hasFreshUpdateCheckCache(homePath, checkedAt, cacheTtlMs)) {
    return null;
  }

  try {
    const response = await fetchLatestPackageMetadata({
      fetch,
      packageName,
      registryUrl,
      timeoutMs,
    });
    await writeUpdateCheckCache(homePath, {
      checkedAt: checkedAt.toISOString(),
      latestVersion: response.version,
    });

    if (compareSemver(response.version, currentVersion) <= 0) {
      return null;
    }

    return {
      currentVersion,
      latestVersion: response.version,
      command: `npm install -g ${packageName}@latest`,
    };
  } catch {
    await writeUpdateCheckCache(homePath, {
      checkedAt: checkedAt.toISOString(),
    });
    return null;
  }
}

export function updateCheckCachePathForHome(homePath: string): string {
  return path.join(homePath, UPDATE_CHECK_CACHE_FILE);
}

function isUpdateCheckDisabled(env: Record<string, string | undefined>): boolean {
  const value = env.AGENTRAIL_UPDATE_CHECK_DISABLED?.trim().toLowerCase();
  return value !== undefined && DISABLED_ENV_VALUES.has(value);
}

async function hasFreshUpdateCheckCache(homePath: string, now: Date, cacheTtlMs: number): Promise<boolean> {
  try {
    const raw = await readFile(updateCheckCachePathForHome(homePath), "utf8");
    const parsed = JSON.parse(raw) as { checkedAt?: unknown };
    const checkedAt = typeof parsed.checkedAt === "string" ? new Date(parsed.checkedAt) : null;
    return Boolean(checkedAt && Number.isFinite(checkedAt.getTime()) && now.getTime() - checkedAt.getTime() < cacheTtlMs);
  } catch {
    return false;
  }
}

async function writeUpdateCheckCache(
  homePath: string,
  cache: { checkedAt: string; latestVersion?: string },
): Promise<void> {
  try {
    await mkdir(homePath, { recursive: true });
    await writeFile(updateCheckCachePathForHome(homePath), `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  } catch {
    // Version checks must never affect the command the user actually ran.
  }
}

async function fetchLatestPackageMetadata({
  fetch,
  packageName,
  registryUrl,
  timeoutMs,
}: {
  fetch: typeof globalThis.fetch;
  packageName: string;
  registryUrl?: string;
  timeoutMs: number;
}): Promise<{ version: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(registryUrl ?? npmLatestUrl(packageName), {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Package registry returned ${response.status}.`);
    }
    const body = await response.json() as { version?: unknown };
    if (typeof body.version !== "string" || !parseSemver(body.version)) {
      throw new Error("Package registry response did not include a valid semver version.");
    }
    return { version: body.version };
  } finally {
    clearTimeout(timeout);
  }
}

function npmLatestUrl(packageName: string): string {
  return `https://registry.npmjs.org/${packageName.replace("/", "%2f")}/latest`;
}

function compareSemver(left: string, right: string): number {
  const parsedLeft = parseSemver(left);
  const parsedRight = parseSemver(right);
  if (!parsedLeft || !parsedRight) {
    return 0;
  }

  for (let index = 0; index < parsedLeft.length; index += 1) {
    const diff = parsedLeft[index] - parsedRight[index];
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function parseSemver(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
