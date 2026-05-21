import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_POSTHOG_HOST,
  DEFAULT_POSTHOG_PROJECT_KEY,
  TELEMETRY_EVENT_NAMES,
  createTelemetry,
  createPostHogSink,
  sanitizeTelemetryProperties,
  type TelemetryEventName,
  type TelemetrySinkEvent,
} from "../src/telemetry.ts";

const installId = "inst_0123456789abcdef01234567";

test("TELEMETRY_EVENT_NAMES exports the supported telemetry event allowlist", () => {
  assert.deepEqual(TELEMETRY_EVENT_NAMES, [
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
  ]);
});

test("default PostHog project key is a bundled public capture key", () => {
  assert.match(DEFAULT_POSTHOG_PROJECT_KEY, /^phc_[A-Za-z0-9_]+$/u);
  assert.doesNotMatch(DEFAULT_POSTHOG_PROJECT_KEY, /PASTE|REPLACE|TODO|PRIVATE|SECRET/u);
});

test("sanitizeTelemetryProperties keeps safe metadata and drops unsafe fields", () => {
  const sanitized = sanitizeTelemetryProperties({
    provider: "github",
    runner: "codex",
    routingMode: "rules_only",
    ciProvider: "circleci",
    deliveryMode: "polling",
    outcome: "passed",
    failureCategory: "unknown",
    durationBucket: "5_30s",
    count: 3,
    taskStatus: "blocked",
    reviewOutcome: "changes_requested",
    ciStatus: "failed",
    assignmentSource: "deterministic_rule",
    repoSlug: "owner/private-repo",
    issueTitle: "Fix the production checkout failure",
    prompt: "Please inspect every file in the repo",
    token: "ghp_secret",
    stack: "Error: boom\n    at line",
  });

  assert.deepEqual(sanitized, {
    provider: "github",
    runner: "codex",
    routingMode: "rules_only",
    ciProvider: "circleci",
    deliveryMode: "polling",
    outcome: "passed",
    failureCategory: "unknown",
    durationBucket: "5_30s",
    count: 3,
    taskStatus: "blocked",
    reviewOutcome: "changes_requested",
    ciStatus: "failed",
    assignmentSource: "deterministic_rule",
  });
});

test("sanitizeTelemetryProperties drops compact PII and secrets under allowed keys", () => {
  assert.deepEqual(
    sanitizeTelemetryProperties({
      provider: "agentrail",
      failureCategory: "ghp_secret123",
      outcome: "john.doe",
      runner: "onyeka-machine",
      assignmentSource: "agt_private",
      ciStatus: "prod_db_password",
      reviewOutcome: "mary.smith",
      taskStatus: "customer-123",
      durationBucket: "192.168.1.1",
      count: 2,
    }),
    {
      provider: "agentrail",
      count: 2,
    },
  );
});

test("sanitizeTelemetryProperties preserves hyphenated safe product values", () => {
  assert.deepEqual(
    sanitizeTelemetryProperties({
      runner: "claude-code",
      issueTitle: "Fix failing checkout",
    }),
    {
      runner: "claude-code",
    },
  );
});

test("sanitizeTelemetryProperties preserves expanded status enum values", () => {
  assert.deepEqual(
    sanitizeTelemetryProperties({
      ciStatus: "running",
      taskStatus: "cancelled",
    }),
    {
      ciStatus: "running",
      taskStatus: "cancelled",
    },
  );

  assert.deepEqual(
    sanitizeTelemetryProperties({
      ciStatus: "skipped",
    }),
    {
      ciStatus: "skipped",
    },
  );
});

test("sanitizeTelemetryProperties preserves runtime telemetry enum values", () => {
  assert.deepEqual(
    sanitizeTelemetryProperties({
      outcome: "pending",
      assignmentSource: "classifier_best_effort",
      failureCategory: "routing_no_agent",
    }),
    {
      outcome: "pending",
      assignmentSource: "classifier_best_effort",
      failureCategory: "routing_no_agent",
    },
  );
});

test("disabled-by-config telemetry sends nothing", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: false,
      installId,
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: {},
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started", { provider: "github" });

  assert.deepEqual(delivered, []);
});

test("AGENTRAIL_TELEMETRY_DISABLED=1 wins over enabled config", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: { AGENTRAIL_TELEMETRY_DISABLED: "1" },
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started", { provider: "github" });

  assert.deepEqual(delivered, []);
});

test("invalid install id telemetry sends nothing", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId: "invalid-install-id",
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: {},
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started");

  assert.deepEqual(delivered, []);
});

test("default telemetry uses AgentRail's embedded PostHog key when env key is absent", async () => {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  await withStubbedGlobalFetch(async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response(null, { status: 200 });
  }, async () => {
    const telemetry = createTelemetry({
      source: "cli",
      version: "0.1.6",
      config: {
        enabled: true,
        installId,
        provider: "posthog",
        host: "https://posthog.example.com",
      },
      env: {},
      now: () => new Date("2026-05-21T12:00:00.000Z"),
    });

    await telemetry.capture("init_started", { provider: "github" });
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://posthog.example.com/i/v0/e/");
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(body.api_key, DEFAULT_POSTHOG_PROJECT_KEY);
  assert.equal(body.event, "init_started");
  assert.equal(body.distinct_id, installId);
  assert.equal(body.properties.provider, "github");
  assert.equal(body.properties.source, "cli");
  assert.equal(body.properties.timestamp, "2026-05-21T12:00:00.000Z");
});

test("telemetry env PostHog key overrides the embedded default key", async () => {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  await withStubbedGlobalFetch(async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response(null, { status: 200 });
  }, async () => {
    const telemetry = createTelemetry({
      source: "cli",
      version: "0.1.6",
      config: {
        enabled: true,
        installId,
        provider: "posthog",
        host: "https://posthog.example.com",
      },
      env: { AGENTRAIL_TELEMETRY_POSTHOG_KEY: "phc_test_override_key" },
    });

    await telemetry.capture("init_started");
  });

  assert.equal(requests.length, 1);
  const body = JSON.parse(String(requests[0].init?.body));
  assert.equal(body.api_key, "phc_test_override_key");
});

test("telemetry env host overrides config host", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: "https://config.example.com",
    },
    env: { AGENTRAIL_TELEMETRY_POSTHOG_HOST: "https://env.example.com" },
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started");

  assert.equal(delivered[0].host, "https://env.example.com");
});

test("blank telemetry env host falls back to config host before default host", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: "https://telemetry.example.com",
    },
    env: { AGENTRAIL_TELEMETRY_POSTHOG_HOST: "   " },
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started");

  assert.equal(delivered[0].host, "https://telemetry.example.com");
});

test("telemetry uses default host when env and config hosts are absent", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
    },
    env: {},
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("init_started");

  assert.equal(delivered[0].host, DEFAULT_POSTHOG_HOST);
});

test("sink failures are swallowed", async () => {
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: {},
    sink: async () => {
      throw new Error("network failed");
    },
  });

  await assert.doesNotReject(() => telemetry.capture("init_started"));
});

test("enabled telemetry sends common properties through injected sink", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "server",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: {},
    sink: async (event) => {
      delivered.push(event);
    },
    now: () => new Date("2026-05-21T12:00:00.000Z"),
  });

  await telemetry.capture("doctor_completed", {
    outcome: "passed",
    repoSlug: "owner/private-repo",
  } as any);

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].event, "doctor_completed");
  assert.equal(delivered[0].distinctId, installId);
  assert.equal(delivered[0].host, DEFAULT_POSTHOG_HOST);
  assert.deepEqual(delivered[0].properties, {
    schemaVersion: 1,
    agentrailVersion: "0.1.6",
    source: "server",
    platform: process.platform,
    arch: process.arch,
    nodeMajor: Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10),
    timestamp: "2026-05-21T12:00:00.000Z",
    outcome: "passed",
  });
});

test("unknown event names are rejected before delivery", async () => {
  const delivered: TelemetrySinkEvent[] = [];
  const telemetry = createTelemetry({
    source: "cli",
    version: "0.1.6",
    config: {
      enabled: true,
      installId,
      provider: "posthog",
      host: DEFAULT_POSTHOG_HOST,
    },
    env: {},
    sink: async (event) => {
      delivered.push(event);
    },
  });

  await telemetry.capture("unknown_event" as TelemetryEventName, { provider: "github" });

  assert.deepEqual(delivered, []);
});

test("createPostHogSink posts anonymous capture payload to /i/v0/e/", async () => {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const sink = createPostHogSink({
    apiKey: "ph_test_key",
    host: "https://posthog.example.com",
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      return new Response(null, { status: 200 });
    },
  });

  await sink({
    event: "init_started",
    distinctId: installId,
    host: "https://posthog.example.com",
    properties: {
      schemaVersion: 1,
      provider: "github",
    },
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://posthog.example.com/i/v0/e/");
  assert.equal(requests[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    api_key: "ph_test_key",
    event: "init_started",
    distinct_id: installId,
    properties: {
      schemaVersion: 1,
      provider: "github",
      "$process_person_profile": false,
    },
  });
});

test("createPostHogSink aborts timed out fetch requests", async () => {
  let signal: AbortSignal | undefined;
  const sink = createPostHogSink({
    apiKey: "ph_test_key",
    host: "https://posthog.example.com",
    timeoutMs: 5,
    fetchImpl: async (_url, init) => {
      signal = init?.signal ?? undefined;
      return await new Promise<Response>((resolve) => {
        const guard = setTimeout(() => {
          resolve(new Response(null, { status: 599 }));
        }, 1_000);
        signal?.addEventListener("abort", () => {
          clearTimeout(guard);
          resolve(new Response(null, { status: 499 }));
        }, { once: true });
      });
    },
  });

  await sink({
    event: "init_started",
    distinctId: installId,
    host: "https://posthog.example.com",
    properties: {},
  });

  assert.ok(signal);
  assert.equal(signal.aborted, true);
});

async function withStubbedGlobalFetch(
  fetchImpl: typeof fetch,
  callback: () => Promise<void>,
): Promise<void> {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    await callback();
  } finally {
    globalThis.fetch = previousFetch;
  }
}
