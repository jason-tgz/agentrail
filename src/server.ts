import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createServer } from "./app.ts";
import { AgentAuthStore } from "./agent-auth-store.ts";
import { AgentRunStore } from "./agent-run-store.ts";
import {
  configPathForHome,
  defaultAgentRailHome,
  DEFAULT_EVENT_DELIVERY_STORE_PATH,
  DEFAULT_EVENT_SUBSCRIPTION_STORE_PATH,
  DEFAULT_PROVIDER_CURSOR_STORE_PATH,
  normalizeSetupConfigLike,
  type ConnectedRepo,
  type SetupConfigLike,
} from "./cli/agentrail-home.ts";
import { createLocalRunnerSupervisor } from "./cli/local-runner-supervisor.ts";
import { loadEnvFile } from "./env-file.ts";
import { AgentRailEventDeliveryController, AgentRailEventDeliveryWorker } from "./event-delivery-worker.ts";
import { AgentRailEventSubscriptionStore } from "./event-subscription-store.ts";
import { TaskEventStore } from "./task-event-store.ts";
import { buildRuntime } from "./server-runtime.ts";
import { PACKAGE_VERSION } from "./package-version.ts";
import { createTelemetry, type TelemetryClient, type TelemetryConfig } from "./telemetry.ts";
import { isProviderRuntimeEnvName } from "./telemetry-env.ts";

loadDotEnv();

const agentrailHome = path.resolve(process.cwd(), process.env.AGENTRAIL_HOME || defaultAgentRailHome());
const host = process.env.AGENTRAIL_HOST || "127.0.0.1";
const port = Number.parseInt(process.env.AGENTRAIL_PORT || process.env.PORT || "3000", 10);
const publicBaseUrl =
  process.env.AGENTRAIL_PUBLIC_BASE_URL || `http://${host}:${port}`;
const storagePath = process.env.AGENTRAIL_EVENT_STORE_PATH;
const authStorePath = process.env.AGENTRAIL_AGENT_AUTH_STORE_PATH;
const agentRunStorePath = process.env.AGENTRAIL_AGENT_RUNS_STORE_PATH;
const providerCursorStorePath =
  process.env.AGENTRAIL_PROVIDER_CURSOR_STORE_PATH || path.join(agentrailHome, DEFAULT_PROVIDER_CURSOR_STORE_PATH);
process.env.AGENTRAIL_PROVIDER_CURSOR_STORE_PATH = providerCursorStorePath;
const eventSubscriptionStorePath =
  process.env.AGENTRAIL_EVENT_SUBSCRIPTION_STORE_PATH || path.join(agentrailHome, DEFAULT_EVENT_SUBSCRIPTION_STORE_PATH);
const eventDeliveryStorePath =
  process.env.AGENTRAIL_EVENT_DELIVERY_STORE_PATH || path.join(agentrailHome, DEFAULT_EVENT_DELIVERY_STORE_PATH);

const fallbackMode = (process.env.AGENTRAIL_FALLBACK_MODE ?? "false").toLowerCase() === "true";

const now = () => new Date();
const eventStore = new TaskEventStore({ now, storagePath });

const githubToken = process.env.GITHUB_TOKEN || null;
const githubWebhookSecret = process.env.GITHUB_WEBHOOK_SECRET || null;
const circleciToken = process.env.CIRCLECI_TOKEN || null;
const circleciWebhookSecret = process.env.CIRCLECI_WEBHOOK_SECRET || null;
const linearApiKey = process.env.LINEAR_API_KEY || null;
const linearWebhookSecret = process.env.LINEAR_WEBHOOK_SECRET || null;

let server: ReturnType<typeof createServer> | null = null;

type DeliveryControllerLike = {
  start(): void;
  stop(): Promise<void>;
};

async function stopDeliveryControllers(deliveryControllers: Array<{ stop(): Promise<void> } | null | undefined> = []) {
  try {
    await Promise.all(deliveryControllers.map((controller) => controller?.stop()));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error stopping delivery controllers: ${message}\n`);
  }
}

async function shutdown(deliveryControllers: Array<{ stop(): Promise<void> } | null | undefined> = []) {
  try {
    await stopDeliveryControllers(deliveryControllers);
  } finally {
    if (!server) {
      process.exit(0);
      return;
    }
    server.close(() => {
      process.exit(0);
    });
  }
}

export function startServer() {
  const startedDeliveryControllers: DeliveryControllerLike[] = [];
  try {
    const runtime = buildRuntime({
      githubToken,
      githubMode: providerConfig.github.mode,
      githubWebhookSecret,
      githubDeliveryMode: providerConfig.github.deliveryMode,
      githubIssueImportMode: providerConfig.github.importMode,
      githubPollIntervalMs: providerConfig.github.pollIntervalMs,
      circleciToken,
      circleciMode: providerConfig.circleci.mode,
      circleciWebhookSecret,
      circleciDeliveryMode: providerConfig.circleci.deliveryMode,
      circleciPollIntervalMs: providerConfig.circleci.pollIntervalMs,
      linearApiKey,
      linearMode: providerConfig.linear.mode,
      linearWebhookSecret,
      linearDeliveryMode: providerConfig.linear.deliveryMode,
      linearPollIntervalMs: providerConfig.linear.pollIntervalMs,
      repos: providerConfig.repos,
      now,
      eventStore,
      publicBaseUrl,
      telemetry,
    });

    const authStore = new AgentAuthStore({ now, storagePath: authStorePath });
    const agentRunStore = new AgentRunStore({ now, storagePath: agentRunStorePath });
    const eventSubscriptionStore = new AgentRailEventSubscriptionStore({
      now,
      storagePath: eventSubscriptionStorePath,
    });
    const eventDeliveryWorker = new AgentRailEventDeliveryWorker({
      eventStore,
      eventSubscriptionStore,
      now,
      storagePath: eventDeliveryStorePath,
    });
    const eventDeliveryController = new AgentRailEventDeliveryController({
      eventStore,
      worker: eventDeliveryWorker,
    });
    const localRunnerSupervisor = createLocalRunnerSupervisor({
      homePath: agentrailHome,
      cwd: process.cwd(),
      stdout: process.stdout,
      stderr: process.stderr,
    });

    server = createServer({
      store: eventStore,
      agentRunStore,
      eventSubscriptionStore,
      taskLifecycleStore: runtime.taskLifecycleStore,
      ciStatusAdapter: runtime.ciStatusAdapter,
      githubWebhookSecret,
      reviewFeedbackAdapter: runtime.reviewFeedbackAdapter,
      rollbackAdapter: runtime.rollbackAdapter,
      intakeAdapter: runtime.intakeAdapter,
      linearIntakeAdapter: runtime.linearIntakeAdapter,
      linearWebhookAdapter: runtime.linearWebhookAdapter,
      routingControlPlane: runtime.routingControlPlane,
      authStore,
      now,
      publicBaseUrl,
      fallbackMode,
    });

    server.listen(port, host, () => {
      process.stdout.write(`✓ AgentRail API ready at ${publicBaseUrl}\n`);
      void localRunnerSupervisor.start().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`Local runner supervisor failed to start: ${message}\n`);
      });
    });

    process.on("SIGTERM", () => {
      void shutdown([runtime.deliveryController, eventDeliveryController, localRunnerSupervisor]);
    });
    process.on("SIGINT", () => {
      void shutdown([runtime.deliveryController, eventDeliveryController, localRunnerSupervisor]);
    });
    if (runtime.deliveryController) {
      runtime.deliveryController.start();
      startedDeliveryControllers.push(runtime.deliveryController);
    }
    eventDeliveryController.start();
    startedDeliveryControllers.push(eventDeliveryController);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`AgentRail startup failed: ${message}\n`);
    void stopDeliveryControllers(startedDeliveryControllers).finally(() => {
      process.exit(1);
    });
  }
}

function loadDotEnv() {
  try {
    const homePath = path.resolve(process.cwd(), process.env.AGENTRAIL_HOME || defaultAgentRailHome());
    loadEnvFile(".env");
    loadEnvFile(".agentrail/server.env");
    loadEnvFile(path.join(homePath, "server.env"));
    loadEnvFile(path.join(homePath, "provider.env"), { overwrite: true, allowKey: isProviderRuntimeEnvName });
  } catch {
    // .env loading is convenience-only; environment variables still work.
  }
}

function readFileIfExists(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR") {
      return null;
    }
    throw error;
  }
}

const DEFAULT_PROVIDER_CONFIG = {
  github: { mode: "disabled" as const, deliveryMode: "polling" as const, importMode: "from_now" as const, pollIntervalMs: null },
  circleci: { mode: "disabled" as const, deliveryMode: "polling" as const, importMode: "from_now" as const, pollIntervalMs: null },
  linear: { mode: "disabled" as const, deliveryMode: "polling" as const, importMode: "from_now" as const, pollIntervalMs: null },
  repos: [] as ConnectedRepo[],
};

const DISABLED_SERVER_TELEMETRY_CONFIG: TelemetryConfig = {
  enabled: false,
  installId: "",
  provider: "posthog",
};

const effectiveConfig = readEffectiveConfig();
const providerConfig = effectiveConfig.providers;
const telemetry = createServerTelemetry();

if (isMainModule()) {
  startServer();
}

function isConnectedRepo(value: unknown): value is ConnectedRepo {
  return typeof value === "object"
    && value !== null
    && typeof (value as ConnectedRepo).path === "string"
    && typeof (value as ConnectedRepo).slug === "string"
    && typeof (value as ConnectedRepo).defaultBranch === "string";
}

function parseProviderSettings(providerData?: { mode?: string; deliveryMode?: string; importMode?: string; pollIntervalMs?: number }): {
  mode: "real" | "disabled";
  deliveryMode: "polling" | "webhook";
  importMode: "from_now" | "backfill";
  pollIntervalMs: number | null;
} {
  return {
    mode: providerData?.mode === "real" ? "real" : "disabled",
    deliveryMode: providerData?.deliveryMode === "webhook" ? "webhook" : "polling",
    importMode: providerData?.importMode === "backfill" ? "backfill" : "from_now",
    pollIntervalMs: Number.isFinite(providerData?.pollIntervalMs) && Number(providerData.pollIntervalMs) > 0
      ? Number(providerData.pollIntervalMs)
      : null,
  };
}

function readEffectiveConfig(): {
  providers: {
    github: { mode: "real" | "disabled"; deliveryMode: "polling" | "webhook"; importMode: "from_now" | "backfill"; pollIntervalMs: number | null };
    circleci: { mode: "real" | "disabled"; deliveryMode: "polling" | "webhook"; importMode: "from_now" | "backfill"; pollIntervalMs: number | null };
    linear: { mode: "real" | "disabled"; deliveryMode: "polling" | "webhook"; importMode: "from_now" | "backfill"; pollIntervalMs: number | null };
    repos: ConnectedRepo[];
  };
  telemetry: TelemetryConfig;
} {
  const fallback = {
    providers: { ...DEFAULT_PROVIDER_CONFIG },
    telemetry: DISABLED_SERVER_TELEMETRY_CONFIG,
  };

  try {
    const configPath = configPathForHome(agentrailHome);
    const content = readFileIfExists(configPath);
    if (!content) {
      return fallback;
    }
    const parsed = JSON.parse(content) as SetupConfigLike;
    const normalized = normalizeSetupConfigLike(parsed);
    if (!normalized) {
      return fallback;
    }
    if (parsed.telemetry?.installId !== normalized.telemetry?.installId) {
      try {
        fs.writeFileSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
      } catch {
        // Server startup should continue even if best-effort normalization persistence fails.
      }
    }
    return {
      providers: {
        github: parseProviderSettings(normalized.providers?.github),
        circleci: parseProviderSettings(normalized.providers?.circleci),
        linear: parseProviderSettings(normalized.providers?.linear),
        repos: Array.isArray(normalized.repos) ? normalized.repos.filter(isConnectedRepo) : [],
      },
      telemetry: parseTelemetryConfig(normalized.telemetry),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Warning: Failed to read AgentRail provider config; using disabled providers: ${message}\n`);
    return fallback;
  }
}

function parseTelemetryConfig(telemetryConfig?: { enabled?: boolean; installId?: string; provider?: string; host?: string }): TelemetryConfig {
  if (!telemetryConfig || typeof telemetryConfig.installId !== "string") {
    return DISABLED_SERVER_TELEMETRY_CONFIG;
  }

  return {
    enabled: telemetryConfig.enabled !== false,
    installId: telemetryConfig.installId,
    provider: typeof telemetryConfig.provider === "string" ? telemetryConfig.provider : "posthog",
    host: telemetryConfig.host,
  };
}

function createServerTelemetry(): TelemetryClient {
  let cachedConfigKey: string | null = null;
  let cachedTelemetry: TelemetryClient | null = null;

  return {
    async capture(event, properties = {}) {
      const currentTelemetryConfig = readEffectiveConfig().telemetry;
      const currentConfigKey = serverTelemetryConfigKey(currentTelemetryConfig);
      if (!cachedTelemetry || cachedConfigKey !== currentConfigKey) {
        cachedConfigKey = currentConfigKey;
        cachedTelemetry = createTelemetry({
          source: "server",
          version: PACKAGE_VERSION,
          config: currentTelemetryConfig,
        });
      }
      await cachedTelemetry.capture(event, properties);
    },
  };
}

function serverTelemetryConfigKey(config: TelemetryConfig): string {
  return [
    config.enabled ? "enabled" : "disabled",
    config.installId,
    config.provider ?? "",
    config.host ?? "",
  ].join("\0");
}

function isMainModule() {
  const entryPoint = process.argv[1];
  return Boolean(entryPoint) && import.meta.url === pathToFileURL(entryPoint).href;
}
