import { writeFile } from "node:fs/promises";

import {
  configPathForHome,
  readSetupConfigFromHome,
  resolveAgentRailHome,
} from "./agentrail-home.ts";
import { normalizeTelemetryHost } from "./setup-config.ts";

interface Writer {
  write(chunk: string | Uint8Array): boolean;
}

const TELEMETRY_DISABLED_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const TELEMETRY_USAGE = "Usage: agentrail telemetry status | off | on\n";
const SUSPICIOUS_HOST_TOKEN_PATTERN = /(?:phc_|api[_-]?key|token|secret|password|passwd|pwd)/iu;

export async function runTelemetryCommand(argv: string[], {
  cwd,
  stdout,
  stderr,
}: {
  cwd: string;
  stdout: Writer;
  stderr: Writer;
}): Promise<number> {
  const [subcommand] = argv;
  if (subcommand !== "status" && subcommand !== "off" && subcommand !== "on") {
    stderr.write(TELEMETRY_USAGE);
    return 1;
  }

  const homePath = resolveAgentRailHome({ cwd, explicitHome: null });
  const config = await readSetupConfigFromHome(homePath);

  if (!config) {
    stderr.write(`No AgentRail config found in ${homePath}. Run \`agentrail init\` first.\n`);
    return 1;
  }

  if (subcommand === "status") {
    const envDisabled = isTelemetryDisabledByEnv(process.env);
    const telemetry = config.telemetry;
    stdout.write(`Telemetry: ${telemetry?.enabled === false || envDisabled ? "disabled" : "enabled"}\n`);
    stdout.write(`Provider: ${telemetry?.provider ?? "posthog"}\n`);
    stdout.write(`Host: ${renderTelemetryStatusHost(resolveTelemetryStatusHost(process.env, telemetry?.host))}\n`);
    stdout.write(`Install ID: ${telemetry?.installId ?? ""}\n`);
    if (envDisabled) {
      stdout.write("Environment override: AGENTRAIL_TELEMETRY_DISABLED is active\n");
    }
    return 0;
  }

  if (subcommand === "off" || subcommand === "on") {
    const nextConfig = {
      ...config,
      telemetry: {
        ...config.telemetry,
        enabled: subcommand === "on",
      },
    };
    await writeFile(configPathForHome(homePath), `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
    stdout.write(subcommand === "on" ? "Telemetry enabled.\n" : "Telemetry disabled.\n");
    return 0;
  }

  return 1;
}

function isTelemetryDisabledByEnv(env: NodeJS.ProcessEnv): boolean {
  const value = env.AGENTRAIL_TELEMETRY_DISABLED?.trim().toLowerCase();
  return value !== undefined && TELEMETRY_DISABLED_ENV_VALUES.has(value);
}

function renderTelemetryStatusHost(value: unknown): string {
  const normalized = normalizeTelemetryHost(value);
  const raw = typeof value === "string" ? value : "";
  if (raw.trim()) {
    try {
      new URL(raw.trim());
    } catch {
      return "[redacted]";
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return "[redacted]";
  }
  const origin = parsed.origin;
  if ([raw, normalized, origin, parsed.hostname].some(hasSuspiciousHostToken)) {
    return "[redacted]";
  }
  return origin;
}

function resolveTelemetryStatusHost(env: NodeJS.ProcessEnv, configHost: unknown): unknown {
  const envHost = env.AGENTRAIL_TELEMETRY_POSTHOG_HOST;
  return typeof envHost === "string" && envHost.trim() ? envHost : configHost;
}

function hasSuspiciousHostToken(value: string): boolean {
  return SUSPICIOUS_HOST_TOKEN_PATTERN.test(value);
}
