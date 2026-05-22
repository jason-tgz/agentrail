import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";

import { TaskStore } from "../src/task-store.ts";
const DEMO_TASK_ID = "tsk_DEMOISSUETOSHIP01";

test("server mode does not expose a seeded lifecycle fixture by default", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-runtime-home-"));
  const port = 34000 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      AGENTRAIL_HOME: homePath,
      AGENTRAIL_HOST: "127.0.0.1",
      AGENTRAIL_PORT: String(port),
      GITHUB_TOKEN: "ghp_testtoken",
      CIRCLECI_TOKEN: "",
      CIRCLECI_WEBHOOK_SECRET: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  t.after(() => {
    if (!server.killed) {
      server.kill("SIGTERM");
    }
  });
  t.after(() => rm(homePath, { recursive: true, force: true }));

  const output = [];
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => output.push(chunk));
  server.stderr.on("data", (chunk) => output.push(chunk));

  await waitForServerReady(server, output);

  // Bootstrap an admin API key so we can test task isolation behind auth
  const bootstrapRes = await fetch(`http://127.0.0.1:${port}/agent-api-keys`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `bootstrap-${port}`,
    },
    body: JSON.stringify({
      agent: { id: "agt_test_runtime", displayName: "Runtime Test", role: "test" },
      scopes: ["auth:admin", "tasks:read"],
    }),
  });
  const bootstrapText = await bootstrapRes.text();
  assert.equal(bootstrapRes.status, 201, `Bootstrap failed: ${bootstrapText}`);
  const bootstrapBody = JSON.parse(bootstrapText);
  const apiKey = bootstrapBody.data.apiKey;

  const mineRes = await fetch(`http://127.0.0.1:${port}/tasks/mine`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const mineBody = await mineRes.json();
  assert.equal(mineRes.status, 200);
  assert.equal(mineBody.data.length, 0, "server mode should not expose fixture tasks in the per-agent queue");

  const response = await fetch(`http://127.0.0.1:${port}/tasks/${DEMO_TASK_ID}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const body = await response.text();

  assert.equal(response.status, 404);
  assert.doesNotMatch(body, new RegExp(DEMO_TASK_ID));
});

test("server mode exposes routing control plane routes", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-runtime-home-"));
  const port = 36000 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      AGENTRAIL_HOME: homePath,
      AGENTRAIL_HOST: "127.0.0.1",
      AGENTRAIL_PORT: String(port),
      GITHUB_TOKEN: "ghp_testtoken",
      CIRCLECI_TOKEN: "",
      CIRCLECI_WEBHOOK_SECRET: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  t.after(() => {
    if (!server.killed) {
      server.kill("SIGTERM");
    }
  });
  t.after(() => rm(homePath, { recursive: true, force: true }));

  const output = [];
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => output.push(chunk));
  server.stderr.on("data", (chunk) => output.push(chunk));

  await waitForServerReady(server, output);

  const bootstrapRes = await fetch(`http://127.0.0.1:${port}/agent-api-keys`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `bootstrap-routing-${port}`,
    },
    body: JSON.stringify({
      agent: { id: "agt_routing_runtime", displayName: "Routing Runtime", role: "test" },
      scopes: ["auth:admin", "routing:admin", "routing:read"],
    }),
  });
  const bootstrapText = await bootstrapRes.text();
  assert.equal(bootstrapRes.status, 201, `Bootstrap failed: ${bootstrapText}`);
  const apiKey = JSON.parse(bootstrapText).data.apiKey;

  const replaceRes = await fetch(`http://127.0.0.1:${port}/operator/routing/rule-sets/current`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": `routing-runtime-${port}`,
    },
    body: JSON.stringify({
      sourceRef: "AGEA-99",
      changeReason: "verify runtime routing control plane wiring",
      rules: [
        {
          id: "rule_runtime_architecture_to_cto",
          name: "Runtime architecture route",
          enabled: true,
          priority: 10,
          conditions: { labelsAny: ["architecture"] },
          target: { type: "agent", id: "agt_cto" },
          confidence: 0.9,
          explanation: "Architecture work maps to CTO.",
        },
      ],
      classifier: {
        enabled: false,
        provider: "internal-router",
        confidenceThreshold: 0.82,
        maxCandidates: 3,
        fallbackTriageQueueId: "triage_engineering",
      },
    }),
  });
  const replaceText = await replaceRes.text();
  assert.equal(replaceRes.status, 201, `Routing replace failed: ${replaceText}`);
  assert.equal(JSON.parse(replaceText).data.version, 1);

  const currentRes = await fetch(`http://127.0.0.1:${port}/operator/routing/rule-sets/current`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const currentBody = await currentRes.json();
  assert.equal(currentRes.status, 200);
  assert.equal(currentBody.data.rules[0].id, "rule_runtime_architecture_to_cto");
});

test("server mode normalizes telemetry config and observes runtime opt-out without restart", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-runtime-telemetry-home-"));
  const port = 37000 + Math.floor(Math.random() * 1000);
  const captureRequests: any[] = [];
  const captureServer = createHttpServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      captureRequests.push(JSON.parse(body));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    captureServer.once("error", reject);
    captureServer.listen(0, "127.0.0.1", () => {
      captureServer.off("error", reject);
      resolve();
    });
  });
  const captureAddress = captureServer.address();
  if (typeof captureAddress !== "object" || !captureAddress) {
    throw new Error("Expected telemetry capture server to listen on a TCP address.");
  }
  const telemetryHost = `http://127.0.0.1:${captureAddress.port}`;
  const configPath = path.join(homePath, "config.json");
  await writeFile(configPath, JSON.stringify({
    version: 2,
    providers: {
      github: { mode: "disabled", tokenEnv: "GITHUB_TOKEN", deliveryMode: "polling", importMode: "from_now" },
      circleci: { mode: "disabled", tokenEnv: "CIRCLECI_TOKEN", deliveryMode: "polling" },
      linear: { mode: "disabled", tokenEnv: "LINEAR_API_KEY", deliveryMode: "polling" },
    },
    repos: [{ path: process.cwd(), slug: "oxnw/agentrail", defaultBranch: "main" }],
  }, null, 2), "utf8");
  await writeFile(path.join(homePath, "provider.env"), [
    'AGENTRAIL_TELEMETRY_DISABLED="1"',
    'AGENTRAIL_TELEMETRY_POSTHOG_HOST="http://127.0.0.1:1"',
    'AGENTRAIL_TELEMETRY_POSTHOG_KEY="provider_secret_must_not_be_sent"',
    "",
  ].join("\n"), "utf8");

  const server = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      AGENTRAIL_HOME: homePath,
      AGENTRAIL_HOST: "127.0.0.1",
      AGENTRAIL_PORT: String(port),
      AGENTRAIL_TELEMETRY_DISABLED: "0",
      AGENTRAIL_TELEMETRY_POSTHOG_KEY: "ph_test_key",
      AGENTRAIL_TELEMETRY_POSTHOG_HOST: telemetryHost,
      AGENTRAIL_OBSERVABILITY: "false",
      GITHUB_TOKEN: "",
      CIRCLECI_TOKEN: "",
      CIRCLECI_WEBHOOK_SECRET: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    if (!server.killed) {
      server.kill("SIGTERM");
    }
    captureServer.close();
    await rm(homePath, { recursive: true, force: true });
  });

  const output: string[] = [];
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => output.push(chunk));
  server.stderr.on("data", (chunk) => output.push(chunk));

  await waitForServerReady(server, output);

  const normalizedConfig = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(normalizedConfig.telemetry.enabled, true);
  assert.equal(normalizedConfig.telemetry.provider, "posthog");
  assert.match(normalizedConfig.telemetry.installId, /^inst_[a-f0-9]{24}$/u);

  const bootstrapRes = await fetch(`http://127.0.0.1:${port}/agent-api-keys`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `bootstrap-telemetry-${port}`,
    },
    body: JSON.stringify({
      agent: { id: "agt_telemetry_runtime", displayName: "Telemetry Runtime", role: "test" },
      scopes: ["auth:admin", "routing:admin", "tasks:read", "tasks:write"],
    }),
  });
  const bootstrapText = await bootstrapRes.text();
  assert.equal(bootstrapRes.status, 201, `Bootstrap failed: ${bootstrapText}`);
  const apiKey = JSON.parse(bootstrapText).data.apiKey;

  await seedTelemetryRouting({ port, apiKey });

  await ingestTelemetryTestIssue({ port, apiKey, issueNumber: 7101, idempotencyKey: "telemetry-intake-before-off" });
  await waitForTelemetryCount(captureRequests, 3);
  const eventNamesBeforeOptOut = captureRequests.map((request) => request.event);
  assert.ok(eventNamesBeforeOptOut.includes("task_routed"));
  assert.ok(eventNamesBeforeOptOut.includes("task_assigned"));
  assert.ok(eventNamesBeforeOptOut.includes("task_imported"));
  assert.equal(captureRequests.every((request) => request.api_key === "ph_test_key"), true);

  const disabledConfig = JSON.parse(await readFile(configPath, "utf8"));
  disabledConfig.telemetry.enabled = false;
  await writeFile(configPath, `${JSON.stringify(disabledConfig, null, 2)}\n`, "utf8");

  await ingestTelemetryTestIssue({ port, apiKey, issueNumber: 7102, idempotencyKey: "telemetry-intake-after-off" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(captureRequests.length, 3, "running server must observe telemetry off without restart");
});

async function waitForServerReady(server, output) {
  let timeout;
  const onDataCallbacks = [];

  try {
    await Promise.race([
      new Promise((resolve) => {
        const onData = () => {
          if (isServerReadyOutput(output.join(""))) {
            server.stdout.off("data", onData);
            resolve(undefined);
          }
        };
        onDataCallbacks.push(onData);
        server.stdout.on("data", onData);
        onData();
      }),
      once(server, "exit").then(([code]) => {
        throw new Error(`server exited before listening with code ${code}: ${output.join("")}`);
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`server did not start listening: ${output.join("")}`)), 10_000);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    for (const onData of onDataCallbacks) {
      server.stdout.off("data", onData);
    }
  }
}

async function ingestTelemetryTestIssue({
  port,
  apiKey,
  issueNumber,
  idempotencyKey,
}: {
  port: number;
  apiKey: string;
  issueNumber: number;
  idempotencyKey: string;
}) {
  const response = await fetch(`http://127.0.0.1:${port}/providers/github/intake`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      issueNumber,
      issueUrl: `https://github.com/oxnw/agentrail/issues/${issueNumber}`,
      issueTitle: "Telemetry runtime opt-out test",
      body: "This text must not appear in telemetry.",
      labels: ["telemetry"],
      state: "open",
      repository: { owner: "oxnw", repo: "agentrail" },
      assignees: [],
    }),
  });
  const text = await response.text();
  assert.equal(response.status, 201, `GitHub intake failed: ${text}`);
}

async function seedTelemetryRouting({ port, apiKey }: { port: number; apiKey: string }) {
  const profileResponse = await fetch(`http://127.0.0.1:${port}/operator/routing/agent-profiles/agt_telemetry_worker`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": "telemetry-routing-profile",
    },
    body: JSON.stringify({
      displayName: "Telemetry Worker",
      role: "engineer",
      status: "active",
      capabilityTags: ["telemetry"],
      ownershipTags: ["telemetry"],
      repoAllowlist: ["oxnw/agentrail"],
      maxConcurrentTasks: 5,
      sourceRef: "telemetry-runtime-test",
      changeReason: "Seed telemetry runtime routing profile.",
    }),
  });
  const profileText = await profileResponse.text();
  assert.equal(profileResponse.status, 200, `Profile seed failed: ${profileText}`);

  const ruleResponse = await fetch(`http://127.0.0.1:${port}/operator/routing/rule-sets/current`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": "telemetry-routing-rules",
    },
    body: JSON.stringify({
      sourceRef: "telemetry-runtime-test",
      changeReason: "Seed telemetry runtime routing rules.",
      rules: [
        {
          id: "rule_telemetry_runtime",
          name: "Telemetry runtime route",
          enabled: true,
          priority: 10,
          conditions: { labelsAny: ["telemetry"] },
          target: { type: "agent", id: "agt_telemetry_worker" },
          confidence: 0.98,
          explanation: "Route telemetry runtime test issues to the telemetry worker.",
        },
      ],
      classifier: {
        enabled: false,
        provider: "internal-router",
        confidenceThreshold: 0.82,
        maxCandidates: 3,
        fallbackTriageQueueId: "triage_engineering",
      },
    }),
  });
  const ruleText = await ruleResponse.text();
  assert.equal(ruleResponse.status, 201, `Rule seed failed: ${ruleText}`);
}

async function waitForTelemetryCount(captureRequests: unknown[], expectedCount: number) {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    if (captureRequests.length >= expectedCount) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(captureRequests.length, expectedCount);
}

function isServerReadyOutput(output: string): boolean {
  return output.includes("API listening") || output.includes("AgentRail API ready at");
}

test("server mode serves configured durable task store records", async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "agentrail-server-store-"));
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-runtime-home-"));
  const storagePath = path.join(tempDir, "tasks.json");
  const persistedStore = new TaskStore({
    now: () => new Date("2026-05-05T13:00:00Z"),
    storagePath,
  });
  const storedTask = persistedStore.createTask({
    identifier: "AGEA-97",
    title: "Durable live task store",
    description: "Return stored AgentRail tasks in server mode.",
    status: "in_progress",
    priority: "critical",
    assignee: { id: "agt_store_runtime", name: "Runtime Agent" },
    acceptanceCriteria: ["GET /tasks/mine returns stored tasks"],
    links: {
      issue: "https://github.com/oxnw/agentrail/issues/97",
    },
    context: {
      project: "oxnw/agentrail",
      goal: "server-mode task queue",
    },
    availableActions: ["submit", "view_ci_status"],
    source: {
      provider: "github",
      owner: "oxnw",
      repo: "agentrail",
      issueNumber: 97,
    },
  });

  const port = 35000 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      AGENTRAIL_HOME: homePath,
      AGENTRAIL_HOST: "127.0.0.1",
      AGENTRAIL_PORT: String(port),
      AGENTRAIL_TASK_STORE_PATH: storagePath,
      GITHUB_TOKEN: "ghp_testtoken",
      AGENTRAIL_MODE: "server",
      CIRCLECI_TOKEN: "",
      CIRCLECI_WEBHOOK_SECRET: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    if (!server.killed) {
      server.kill("SIGTERM");
    }
    await rm(tempDir, { recursive: true, force: true });
    await rm(homePath, { recursive: true, force: true });
  });

  const output = [];
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => output.push(chunk));
  server.stderr.on("data", (chunk) => output.push(chunk));

  await waitForServerReady(server, output);

  const bootstrapRes = await fetch(`http://127.0.0.1:${port}/agent-api-keys`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `bootstrap-store-${port}`,
    },
    body: JSON.stringify({
      agent: { id: "agt_store_runtime", displayName: "Runtime Agent", role: "test" },
      scopes: ["auth:admin", "tasks:read"],
    }),
  });
  const bootstrapText = await bootstrapRes.text();
  assert.equal(bootstrapRes.status, 201, `Bootstrap failed: ${bootstrapText}`);
  const apiKey = JSON.parse(bootstrapText).data.apiKey;

  const mineRes = await fetch(`http://127.0.0.1:${port}/tasks/mine?status=in_progress`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const mineBody = await mineRes.json();
  assert.equal(mineRes.status, 200);
  assert.deepEqual(mineBody.data.map((task) => task.id), [storedTask.id]);
  assert.equal(mineBody.data[0].title, "Durable live task store");
  assert.deepEqual(mineBody.data[0].availableActions, ["submit"]);

  const detailRes = await fetch(`http://127.0.0.1:${port}/tasks/${storedTask.id}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const detailBody = await detailRes.json();
  assert.equal(detailRes.status, 200);
  assert.equal(detailBody.data.id, storedTask.id);
  assert.equal(detailBody.data.links.issue, "https://github.com/oxnw/agentrail/issues/97");
  assert.deepEqual(detailBody.availableActions, ["submit", "view_ci_status"]);
});
