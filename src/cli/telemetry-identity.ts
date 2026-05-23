import crypto from "node:crypto";
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const TELEMETRY_IDENTITY_FILE = "telemetry-identity.json";
const INSTALL_ID_PATTERN = /^inst_[a-f0-9]{24}$/u;

export interface TelemetryIdentity {
  installId: string;
}

export function telemetryIdentityPathForHome(homePath: string): string {
  return path.join(homePath, TELEMETRY_IDENTITY_FILE);
}

export async function readOrCreateTelemetryIdentity({
  homePath,
  existingInstallId,
}: {
  homePath: string;
  existingInstallId?: string | null;
}): Promise<TelemetryIdentity> {
  const importedInstallId = normalizeTelemetryIdentityInstallId(existingInstallId);
  if (importedInstallId) {
    await writeTelemetryIdentity(homePath, importedInstallId);
    return { installId: importedInstallId };
  }

  const persistedInstallId = await readTelemetryIdentity(homePath);
  if (persistedInstallId) {
    return { installId: persistedInstallId };
  }

  const installId = createTelemetryIdentityInstallId();
  await writeTelemetryIdentity(homePath, installId);
  return { installId };
}

export async function syncTelemetryIdentityFromConfig({
  homePath,
  installId,
}: {
  homePath: string;
  installId?: string | null;
}): Promise<void> {
  const normalized = normalizeTelemetryIdentityInstallId(installId);
  if (!normalized) {
    return;
  }
  await writeTelemetryIdentity(homePath, normalized);
}

function createTelemetryIdentityInstallId(): string {
  return `inst_${crypto.randomBytes(12).toString("hex")}`;
}

function normalizeTelemetryIdentityInstallId(value: unknown): string | null {
  return typeof value === "string" && INSTALL_ID_PATTERN.test(value) ? value : null;
}

async function readTelemetryIdentity(homePath: string): Promise<string | null> {
  try {
    const raw = await readFile(telemetryIdentityPathForHome(homePath), "utf8");
    const parsed = JSON.parse(raw) as { installId?: unknown };
    return normalizeTelemetryIdentityInstallId(parsed.installId);
  } catch {
    return null;
  }
}

async function writeTelemetryIdentity(homePath: string, installId: string): Promise<void> {
  await mkdir(homePath, { recursive: true });
  await writeFile(
    telemetryIdentityPathForHome(homePath),
    `${JSON.stringify({ installId }, null, 2)}\n`,
    "utf8",
  );
}
