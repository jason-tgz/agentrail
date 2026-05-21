import { PACKAGE_VERSION } from "../package-version.ts";
import {
  createTelemetry,
  type TelemetryConfig,
  type TelemetryDeliveryMode,
  type TelemetryEventName,
  type TelemetryFailureCategory,
  type TelemetryProperties,
  type TelemetryProvider,
  type TelemetryRoutingMode,
  type TelemetryRunner,
} from "../telemetry.ts";

interface SetupTelemetryConfigLike {
  enabled?: boolean;
  installId?: string;
  provider?: string;
  host?: string;
}

export interface SetupTelemetrySource {
  telemetry?: SetupTelemetryConfigLike;
}

export interface CliTelemetryHook {
  capture: (
    eventName: TelemetryEventName,
    properties?: TelemetryProperties,
  ) => Promise<void> | void;
}

const noopCliTelemetry: CliTelemetryHook = {
  capture() {},
};

export function createCliTelemetry(
  config: SetupTelemetrySource | null | undefined,
  injected?: CliTelemetryHook,
): CliTelemetryHook {
  if (injected) {
    return injected;
  }

  const telemetryConfig = normalizeTelemetryConfig(config?.telemetry);
  if (!telemetryConfig) {
    return noopCliTelemetry;
  }

  return createTelemetry({
    source: "cli",
    version: PACKAGE_VERSION,
    config: telemetryConfig,
  });
}

export async function captureCliTelemetry(
  telemetry: CliTelemetryHook,
  eventName: TelemetryEventName,
  properties?: TelemetryProperties,
): Promise<void> {
  try {
    await Promise.resolve(telemetry.capture(eventName, properties));
  } catch {
    // Telemetry must never affect CLI behavior.
  }
}

export function safeTelemetryProvider(value: unknown): TelemetryProvider | undefined {
  if (value === "github" || value === "linear" || value === "circleci" || value === "github_actions" || value === "agentrail" || value === "disabled") {
    return value;
  }
  return undefined;
}

export function safeTelemetryDeliveryMode(value: unknown): TelemetryDeliveryMode | undefined {
  return value === "polling" || value === "webhook" ? value : undefined;
}

export function safeTelemetryRoutingMode(value: unknown): TelemetryRoutingMode | undefined {
  return value === "rules_only" || value === "ai_assist" ? value : undefined;
}

export function safeTelemetryRunner(value: unknown): TelemetryRunner {
  if (value === "codex" || value === "claude-code" || value === "cursor") {
    return value;
  }
  return "custom";
}

export function safeTelemetryFailureCategory(value: unknown): TelemetryFailureCategory {
  switch (value) {
    case "auth_failed":
    case "missing_permission":
    case "missing_webhook":
    case "missing_ci_config":
    case "provider_unreachable":
    case "runner_missing":
    case "runner_timeout":
    case "sandbox_blocked":
    case "routing_no_agent":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function normalizeTelemetryConfig(value: SetupTelemetryConfigLike | undefined): TelemetryConfig | null {
  if (!value || typeof value.installId !== "string") {
    return null;
  }

  return {
    enabled: value.enabled !== false,
    installId: value.installId,
    provider: typeof value.provider === "string" ? value.provider : "posthog",
    host: value.host,
  };
}
