export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";
export const DEFAULT_POSTHOG_PROJECT_KEY = "phc_C3LLaTdBLkYrFCP9otHCBmUzqNLDccfaua5giMWGsusS";
export const TELEMETRY_SCHEMA_VERSION = 1;

export const TELEMETRY_EVENT_NAMES = [
  "init_started",
  "init_completed",
  "provider_connect_started",
  "provider_connect_completed",
  "provider_connect_blocked",
  "doctor_started",
  "doctor_completed",
  "agent_created",
  "task_imported",
  "task_routed",
  "task_assigned",
  "runner_wake_attempted",
  "runner_started",
  "runner_failed",
  "pr_opened",
  "ci_status_observed",
  "review_status_observed",
  "task_shipped",
  "task_blocked",
] as const;

const TELEMETRY_EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);
const TELEMETRY_PROVIDER_VALUES = ["github", "linear", "circleci", "github_actions", "agentrail", "disabled"] as const;
const TELEMETRY_RUNNER_VALUES = ["codex", "claude-code", "cursor", "custom"] as const;
const TELEMETRY_ROUTING_MODE_VALUES = ["rules_only", "ai_assist"] as const;
const TELEMETRY_ASSIGNMENT_SOURCE_VALUES = [
  "deterministic_rule",
  "classifier",
  "classifier_best_effort",
  "single_agent_fallback",
  "manual_triage",
] as const;
const TELEMETRY_CI_PROVIDER_VALUES = ["github_actions", "circleci"] as const;
const TELEMETRY_DELIVERY_MODE_VALUES = ["polling", "webhook"] as const;
const TELEMETRY_FAILURE_CATEGORY_VALUES = [
  "auth_failed",
  "missing_permission",
  "missing_webhook",
  "missing_ci_config",
  "provider_unreachable",
  "runner_missing",
  "runner_timeout",
  "sandbox_blocked",
  "routing_no_agent",
  "unknown",
] as const;
const TELEMETRY_CI_STATUS_VALUES = [
  "passed",
  "failed",
  "pending",
  "queued",
  "running",
  "skipped",
  "cancelled",
  "unknown",
] as const;
const TELEMETRY_REVIEW_OUTCOME_VALUES = [
  "approved",
  "changes_requested",
  "review_required",
  "not_required",
  "pending",
  "unknown",
] as const;
const TELEMETRY_TASK_STATUS_VALUES = ["todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
const TELEMETRY_OUTCOME_VALUES = [
  "ready",
  "passed",
  "failed",
  "pending",
  "opened",
  "shipped",
  "blocked",
  "created",
  "updated",
  "unchanged",
  "assigned",
  "triage",
  "no_route",
  "conflict",
  "awaiting_user",
  "unknown",
] as const;
const TELEMETRY_DURATION_BUCKET_VALUES = ["sub_1s", "1_5s", "5_30s", "30_120s", "over_120s"] as const;
const TELEMETRY_ENUM_PROPERTY_VALUES = {
  provider: TELEMETRY_PROVIDER_VALUES,
  runner: TELEMETRY_RUNNER_VALUES,
  routingMode: TELEMETRY_ROUTING_MODE_VALUES,
  assignmentSource: TELEMETRY_ASSIGNMENT_SOURCE_VALUES,
  ciProvider: TELEMETRY_CI_PROVIDER_VALUES,
  deliveryMode: TELEMETRY_DELIVERY_MODE_VALUES,
  outcome: TELEMETRY_OUTCOME_VALUES,
  failureCategory: TELEMETRY_FAILURE_CATEGORY_VALUES,
  durationBucket: TELEMETRY_DURATION_BUCKET_VALUES,
  taskStatus: TELEMETRY_TASK_STATUS_VALUES,
  reviewOutcome: TELEMETRY_REVIEW_OUTCOME_VALUES,
  ciStatus: TELEMETRY_CI_STATUS_VALUES,
} as const;
const SAFE_PROPERTY_KEYS = new Set([
  ...Object.keys(TELEMETRY_ENUM_PROPERTY_VALUES),
  "count",
]);
const DISABLED_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const INSTALL_ID_PATTERN = /^inst_[a-f0-9]{24}$/u;
const DEFAULT_DELIVERY_TIMEOUT_MS = 1_500;

export type TelemetryEventName = typeof TELEMETRY_EVENT_NAMES[number];
export type TelemetrySource = "cli" | "server";
export type TelemetryProvider = typeof TELEMETRY_PROVIDER_VALUES[number];
export type TelemetryRunner = typeof TELEMETRY_RUNNER_VALUES[number];
export type TelemetryRoutingMode = typeof TELEMETRY_ROUTING_MODE_VALUES[number];
export type TelemetryAssignmentSource = typeof TELEMETRY_ASSIGNMENT_SOURCE_VALUES[number];
export type TelemetryCiProvider = typeof TELEMETRY_CI_PROVIDER_VALUES[number];
export type TelemetryDeliveryMode = typeof TELEMETRY_DELIVERY_MODE_VALUES[number];
export type TelemetryFailureCategory = typeof TELEMETRY_FAILURE_CATEGORY_VALUES[number];
export type TelemetryCiStatus = typeof TELEMETRY_CI_STATUS_VALUES[number];
export type TelemetryReviewOutcome = typeof TELEMETRY_REVIEW_OUTCOME_VALUES[number];
export type TelemetryTaskStatus = typeof TELEMETRY_TASK_STATUS_VALUES[number];
export type TelemetryOutcome = typeof TELEMETRY_OUTCOME_VALUES[number];
export type TelemetryDurationBucket = typeof TELEMETRY_DURATION_BUCKET_VALUES[number];

export interface TelemetryProperties {
  provider?: TelemetryProvider;
  runner?: TelemetryRunner;
  routingMode?: TelemetryRoutingMode;
  assignmentSource?: TelemetryAssignmentSource;
  ciProvider?: TelemetryCiProvider;
  deliveryMode?: TelemetryDeliveryMode;
  outcome?: TelemetryOutcome;
  failureCategory?: TelemetryFailureCategory;
  durationBucket?: TelemetryDurationBucket;
  count?: number;
  taskStatus?: TelemetryTaskStatus;
  reviewOutcome?: TelemetryReviewOutcome;
  ciStatus?: TelemetryCiStatus;
}

export interface TelemetryConfig {
  enabled: boolean;
  installId: string;
  provider?: "posthog" | string;
  host?: string;
}

export interface TelemetrySinkEvent {
  event: TelemetryEventName;
  distinctId: string;
  host: string;
  properties: Record<string, unknown>;
}

export type TelemetrySink = (event: TelemetrySinkEvent) => void | Promise<void>;

export interface TelemetryClient {
  capture: (
    event: TelemetryEventName,
    properties?: TelemetryProperties,
  ) => Promise<void>;
}

export interface CreateTelemetryOptions {
  source: TelemetrySource;
  version: string;
  config: TelemetryConfig;
  env?: Record<string, string | undefined>;
  sink?: TelemetrySink;
  now?: () => Date;
}

export interface CreatePostHogSinkOptions {
  apiKey: string;
  host?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function sanitizeTelemetryProperties(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!SAFE_PROPERTY_KEYS.has(key)) {
      continue;
    }

    const safeValue = sanitizeTelemetryValue(key, value);
    if (safeValue !== undefined) {
      sanitized[key] = safeValue;
    }
  }

  return sanitized;
}

export function createTelemetry({
  source,
  version,
  config,
  env = process.env,
  sink,
  now = () => new Date(),
}: CreateTelemetryOptions): TelemetryClient {
  const host = resolveTelemetryHost(resolveConfiguredHost(env, config));
  const resolvedSink = sink ?? createConfiguredPostHogSink({ env, host });

  if (
    config.enabled === false
    || isTelemetryDisabledByEnv(env)
    || !INSTALL_ID_PATTERN.test(config.installId)
    || !resolvedSink
  ) {
    return noopTelemetryClient();
  }

  return {
    async capture(event, properties = {}) {
      if (!TELEMETRY_EVENT_NAME_SET.has(event)) {
        return;
      }

      const sinkEvent: TelemetrySinkEvent = {
        event,
        distinctId: config.installId,
        host,
        properties: {
          schemaVersion: TELEMETRY_SCHEMA_VERSION,
          agentrailVersion: version,
          source,
          platform: process.platform,
          arch: process.arch,
          nodeMajor: getNodeMajor(),
          timestamp: now().toISOString(),
          ...sanitizeTelemetryProperties(properties),
        },
      };

      await deliverBestEffort(resolvedSink, sinkEvent);
    },
  };
}

export function createPostHogSink({
  apiKey,
  host = DEFAULT_POSTHOG_HOST,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_DELIVERY_TIMEOUT_MS,
}: CreatePostHogSinkOptions): TelemetrySink {
  const resolvedHost = resolveTelemetryHost(host);

  return async ({ event, distinctId, properties }) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    timeout.unref();

    try {
      await Promise.race([
        fetchImpl(`${resolvedHost}/i/v0/e/`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            api_key: apiKey,
            event,
            distinct_id: distinctId,
            properties: {
              ...properties,
              "$process_person_profile": false,
            },
          }),
          signal: controller.signal,
        }),
        new Promise<void>((resolve) => {
          controller.signal.addEventListener("abort", () => resolve(), { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };
}

function sanitizeTelemetryValue(key: string, value: unknown): string | number | boolean | undefined {
  if (key === "count") {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }

  if (typeof value === "string") {
    return sanitizeEnumTelemetryValue(key, value);
  }

  return undefined;
}

function sanitizeEnumTelemetryValue(key: string, value: string): string | undefined {
  const values = TELEMETRY_ENUM_PROPERTY_VALUES[key as keyof typeof TELEMETRY_ENUM_PROPERTY_VALUES];
  const trimmed = value.trim();
  return values?.includes(trimmed as never) ? trimmed : undefined;
}

function createConfiguredPostHogSink({
  env,
  host,
}: {
  env: Record<string, string | undefined>;
  host: string;
}): TelemetrySink | null {
  const projectKey = resolvePostHogProjectKey(env);
  if (!projectKey) {
    return null;
  }

  return createPostHogSink({ apiKey: projectKey, host });
}

function resolvePostHogProjectKey(env: Record<string, string | undefined>): string {
  const override = env.AGENTRAIL_TELEMETRY_POSTHOG_KEY?.trim();
  return override || DEFAULT_POSTHOG_PROJECT_KEY;
}

function isTelemetryDisabledByEnv(env: Record<string, string | undefined>): boolean {
  const value = env.AGENTRAIL_TELEMETRY_DISABLED?.trim().toLowerCase();
  return value !== undefined && DISABLED_ENV_VALUES.has(value);
}

function resolveConfiguredHost(
  env: Record<string, string | undefined>,
  config: TelemetryConfig,
): string | undefined {
  const envHost = env.AGENTRAIL_TELEMETRY_POSTHOG_HOST;
  return typeof envHost === "string" && envHost.trim() ? envHost : config.host;
}

function resolveTelemetryHost(value: unknown): string {
  const raw = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_POSTHOG_HOST;

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return DEFAULT_POSTHOG_HOST;
    }
    return parsed.toString().replace(/\/$/u, "");
  } catch {
    return DEFAULT_POSTHOG_HOST;
  }
}

async function deliverBestEffort(sink: TelemetrySink, event: TelemetrySinkEvent): Promise<void> {
  try {
    await Promise.race([
      Promise.resolve(sink(event)),
      new Promise<void>((resolve) => {
        setTimeout(resolve, DEFAULT_DELIVERY_TIMEOUT_MS).unref();
      }),
    ]);
  } catch {
    // Telemetry must never affect product behavior.
  }
}

function noopTelemetryClient(): TelemetryClient {
  return {
    async capture() {},
  };
}

function getNodeMajor(): number {
  return Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
}
