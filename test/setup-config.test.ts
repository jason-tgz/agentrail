import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";

import {
  buildInitCommand,
  createSetupConfig,
  validateSafeDefaults,
  type DetectedRepoContext,
} from "../src/cli/setup-config.ts";
import { configPathForHome, normalizeSetupConfigLike, readSetupConfigFromHome } from "../src/cli/agentrail-home.ts";
import { telemetryIdentityPathForHome } from "../src/cli/telemetry-identity.ts";

const detectedRepo: DetectedRepoContext = {
  repoPath: "/tmp/agentrail",
  remoteSlug: "oxnw/agentrail",
  defaultBranch: "main",
  gitIgnoreHasAgentrail: true,
};

test("createSetupConfig derives server defaults from repo detection", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: true,
  });

  assert.equal(config.mode, "server");
  assert.equal(config.server.host, "127.0.0.1");
  assert.equal(config.server.port, 3000);
  assert.equal(config.server.baseUrl, "http://127.0.0.1:3000");
  assert.equal(config.persistence.kind, "file");
  assert.equal(config.persistence.engine, "file");
  assert.equal(config.persistence.authStorePath, "stores/agent-auth.json");
  assert.equal(config.persistence.agentRunStorePath, "stores/agent-runs.json");
  assert.equal(config.persistence.providerCursorStorePath, "stores/provider-cursors.json");
  assert.equal(config.persistence.eventSubscriptionStorePath, "stores/event-subscriptions.json");
  assert.equal(config.persistence.eventDeliveryStorePath, "stores/event-deliveries.json");
  assert.equal(config.providers.github.mode, "real");
  assert.equal(config.providers.github.importMode, "from_now");
  assert.equal(config.providers.circleci.mode, "real");
  assert.equal(config.providers.linear.mode, "real");
  assert.equal(config.providers.github.deliveryMode, "polling");
  assert.equal(config.providers.circleci.deliveryMode, "polling");
  assert.equal(config.providers.linear.deliveryMode, "polling");
  assert.equal(config.routing.mode, "rules_only");
  assert.equal(config.routing.classifier.runner, "codex");
  assert.equal(config.routing.classifier.model, null);
  assert.equal(config.routing.classifier.confidenceThreshold, 0.8);
  assert.equal(config.routing.classifier.fallbackBehavior, "require_suitable_agent");
  assert.equal(config.routing.classifier.timeoutMs, 180_000);
  assert.equal(config.runnerPolicy.preset, "strict");
  assert.equal(config.runnerPolicy.network.mode, "agentrail_local_only");
  assert.equal(config.runnerPolicy.publish.mode, "agentrail_owned");
  assert.deepEqual(config.repos.map((repo) => repo.slug), ["oxnw/agentrail"]);
  assert.equal(config.repos[0].defaultBranch, "main");
  assert.equal(config.repos[0].codeReviewPolicy, "github_rules");
  assert.equal(config.exports.markdown.enabled, false);
});

test("createSetupConfig enables telemetry with PostHog EU defaults", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: true,
  });

  assert.equal(config.telemetry.enabled, true);
  assert.equal(config.telemetry.provider, "posthog");
  assert.equal(config.telemetry.host, "https://eu.i.posthog.com");
  assert.match(config.telemetry.installId, /^inst_[a-f0-9]{24}$/u);
});

test("createSetupConfig regenerates malformed explicit telemetry install ids", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: true,
    telemetryInstallId: "not-an-install-id",
  });

  assert.match(config.telemetry.installId, /^inst_[a-f0-9]{24}$/u);
  assert.notEqual(config.telemetry.installId, "not-an-install-id");
});

test("createSetupConfig preserves valid explicit telemetry install ids", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: true,
    telemetryInstallId: "inst_0123456789abcdef01234567",
  });

  assert.equal(config.telemetry.installId, "inst_0123456789abcdef01234567");
});

test("buildInitCommand preserves telemetry opt-out", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: false,
    telemetryEnabled: false,
  });

  assert.equal(config.telemetry.enabled, false);
  assert.match(buildInitCommand(config), /--no-telemetry/u);
});

test("normalizeSetupConfigLike fills missing telemetry defaults", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    providers: {},
    repos: [],
  });

  assert.ok(config?.telemetry);
  assert.equal(config.telemetry.enabled, true);
  assert.equal(config.telemetry.provider, "posthog");
  assert.equal(config.telemetry.host, "https://eu.i.posthog.com");
  assert.match(config.telemetry.installId, /^inst_[a-f0-9]{24}$/u);
});

test("telemetry host falls back to PostHog EU default for invalid URLs", () => {
  const created = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: true,
    telemetryHost: "not a url",
  });
  const normalized = normalizeSetupConfigLike({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      installId: "inst_0123456789abcdef01234567",
      provider: "posthog",
      host: "ftp://example.com",
    },
  });

  assert.equal(created.telemetry.host, "https://eu.i.posthog.com");
  assert.equal(normalized?.telemetry?.host, "https://eu.i.posthog.com");
});

test("normalizeSetupConfigLike falls back for non-string telemetry host values", () => {
  const numericHostConfig = normalizeSetupConfigLike({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      installId: "inst_0123456789abcdef01234567",
      provider: "posthog",
      host: 123,
    },
  } as any);
  const booleanHostConfig = normalizeSetupConfigLike({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      installId: "inst_0123456789abcdef01234567",
      provider: "posthog",
      host: false,
    },
  } as any);

  assert.equal(numericHostConfig?.telemetry?.host, "https://eu.i.posthog.com");
  assert.equal(booleanHostConfig?.telemetry?.host, "https://eu.i.posthog.com");
});

test("readSetupConfigFromHome persists normalized telemetry install ids", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-home-config-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });
  await writeFile(configPathForHome(homePath), JSON.stringify({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      provider: "posthog",
      host: "https://eu.i.posthog.com",
      installId: "bad",
    },
  }), "utf8");

  const config = await readSetupConfigFromHome(homePath);
  const persisted = JSON.parse(await readFile(configPathForHome(homePath), "utf8"));

  assert.match(config?.telemetry?.installId ?? "", /^inst_[a-f0-9]{24}$/u);
  assert.equal(persisted.telemetry.installId, config?.telemetry?.installId);
});

test("readSetupConfigFromHome syncs the durable telemetry identity file", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-home-config-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });
  await writeFile(configPathForHome(homePath), JSON.stringify({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      provider: "posthog",
      host: "https://eu.i.posthog.com",
      installId: "inst_abcdefabcdefabcdefabcdef",
    },
  }), "utf8");

  const config = await readSetupConfigFromHome(homePath);
  const identity = JSON.parse(await readFile(telemetryIdentityPathForHome(homePath), "utf8"));

  assert.equal(config?.telemetry?.installId, "inst_abcdefabcdefabcdefabcdef");
  assert.equal(identity.installId, "inst_abcdefabcdefabcdefabcdef");
});

test("createSetupConfig supports explicit code review policy", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: false,
    codeReviewPolicy: "always_require",
  });

  assert.equal(config.repos[0].codeReviewPolicy, "always_require");
  assert.match(buildInitCommand(config), /--code-review-policy always-require/);
});

test("createSetupConfig preserves explicit runner policy preset", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: false,
    runnerPolicy: {
      preset: "advisory",
    },
  });

  assert.equal(config.runnerPolicy.preset, "advisory");
  assert.equal(config.runnerPolicy.enforcementMode, "advisory");
  assert.match(buildInitCommand(config), /--runner-policy advisory/);
});

test("createSetupConfig supports ai-assisted routing options", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: false,
    routingMode: "ai_assist",
    routingClassifierRunner: "claude-code",
    routingClassifierModel: "sonnet",
    routingConfidenceThreshold: 0.7,
    routingFallbackBehavior: "assign_closest_match",
  });

  assert.equal(config.routing.mode, "ai_assist");
  assert.equal(config.routing.classifier.runner, "claude-code");
  assert.equal(config.routing.classifier.model, "sonnet");
  assert.equal(config.routing.classifier.confidenceThreshold, 0.7);
  assert.equal(config.routing.classifier.fallbackBehavior, "assign_closest_match");
  assert.equal(config.routing.classifier.timeoutMs, 180_000);
  assert.match(buildInitCommand(config), /--routing-no-suitable-agent assign-closest-match/);
});

test("normalizeSetupConfigLike maps legacy AI routing fallback values to require suitable agent", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    routing: {
      mode: "ai_assist",
      classifier: {
        kind: "local_runner",
        runner: "codex",
        model: null,
        confidenceThreshold: 0.8,
        fallbackBehavior: "triage",
        timeoutMs: 30_000,
      },
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.equal(config.runnerPolicy?.preset, "strict");
  assert.equal(config.routing?.classifier?.fallbackBehavior, "require_suitable_agent");
  assert.equal(config.routing?.classifier?.timeoutMs, 30_000);
});

test("normalizeSetupConfigLike preserves runner policy config for older callers", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    runnerPolicy: {
      preset: "balanced",
      network: {
        mode: "allowlist",
        allowedHosts: ["registry.npmjs.org"],
      },
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.equal(config.runnerPolicy?.preset, "balanced");
  assert.equal(config.runnerPolicy?.network?.mode, "allowlist");
  assert.deepEqual(config.runnerPolicy?.network?.allowedHosts, ["registry.npmjs.org"]);
});

test("normalizeSetupConfigLike fills missing AI routing timeout with the local runner default", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    routing: {
      mode: "ai_assist",
      classifier: {
        kind: "local_runner",
        runner: "codex",
        model: null,
        confidenceThreshold: 0.8,
        fallbackBehavior: "require_suitable_agent",
      },
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.equal(config.routing?.classifier?.timeoutMs, 180_000);
});

test("normalizeSetupConfigLike fills agent run store path for older file configs", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    server: {
      baseUrl: "http://127.0.0.1:3000",
    },
    persistence: {
      kind: "file",
    },
    providers: {},
    repos: [{
      path: "/tmp/agentrail",
      slug: "oxnw/agentrail",
      defaultBranch: "main",
      codeReviewPolicy: "always_require",
    }],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "stores/agent-runs.json");
  assert.equal(config.persistence.providerCursorStorePath, "stores/provider-cursors.json");
  assert.equal(config.persistence.eventSubscriptionStorePath, "stores/event-subscriptions.json");
  assert.equal(config.persistence.eventDeliveryStorePath, "stores/event-deliveries.json");
  assert.equal(config.repos?.[0]?.codeReviewPolicy, "always_require");
});

test("normalizeSetupConfigLike preserves explicit agent run store paths", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
      agentRunStorePath: "custom/runs.json",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "custom/runs.json");
});

test("normalizeSetupConfigLike treats whitespace-only agent run store paths as missing", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
      agentRunStorePath: "   ",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "stores/agent-runs.json");
});

test("normalizeSetupConfigLike treats mixed whitespace agent run store paths as missing", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
      agentRunStorePath: "\t\n ",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "stores/agent-runs.json");
});

test("normalizeSetupConfigLike treats empty string agent run store paths as missing", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
      agentRunStorePath: "",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "stores/agent-runs.json");
});

test("normalizeSetupConfigLike trims explicit agent run store paths", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
      agentRunStorePath: "  custom/runs.json  ",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, "custom/runs.json");
});

test("normalizeSetupConfigLike does not add file defaults to memory persistence", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "memory",
    },
    providers: {},
    repos: [],
  });

  assert.ok(config);
  assert.ok(config.persistence);
  assert.equal(config.persistence.agentRunStorePath, undefined);
  assert.equal(config.persistence.eventSubscriptionStorePath, undefined);
  assert.equal(config.persistence.eventDeliveryStorePath, undefined);
  assert.equal(config.persistence.providerCursorStorePath, undefined);
});

test("normalizeSetupConfigLike fills GitHub import mode for older provider configs", () => {
  const config = normalizeSetupConfigLike({
    version: 2,
    persistence: {
      kind: "file",
    },
    providers: {
      github: {
        mode: "real",
        deliveryMode: "polling",
      },
    },
    repos: [],
  });

  assert.ok(config);
  assert.equal(config.providers?.github?.importMode, "from_now");
});

test("--yes safety validation rejects non-local or live defaults", () => {
  const safeConfig = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "non_interactive",
    acceptedDefaults: true,
    providerMode: "disabled",
  });

  assert.deepEqual(validateSafeDefaults(safeConfig, detectedRepo), {
    ok: true,
    reasons: [],
  });

  const unsafeConfig = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo: {
      ...detectedRepo,
      gitIgnoreHasAgentrail: false,
    },
    interactionMode: "non_interactive",
    acceptedDefaults: true,
    mode: "server",
    host: "0.0.0.0",
    baseUrl: "http://0.0.0.0:3000",
  });

  const validation = validateSafeDefaults(unsafeConfig, {
    ...detectedRepo,
    gitIgnoreHasAgentrail: false,
  });

  assert.equal(validation.ok, false);
  assert.match(validation.reasons.join("\n"), /local bind/i);
  assert.match(validation.reasons.join("\n"), /live.*provider/i);
  assert.match(validation.reasons.join("\n"), /github/i);
  assert.match(validation.reasons.join("\n"), /circleci/i);
  assert.match(validation.reasons.join("\n"), /linear/i);
});

test("buildInitCommand renders an equivalent non-interactive command", () => {
  const config = createSetupConfig({
    cwd: detectedRepo.repoPath,
    detectedRepo,
    interactionMode: "interactive",
    acceptedDefaults: false,
    markdownExport: true,
  });

  const command = buildInitCommand(config);

  assert.match(command, /^agentrail init /);
  assert.match(command, /--mode server/);
  assert.match(command, /--base-url http:\/\/127\.0\.0\.1:3000/);
  assert.match(command, /--repo '\/tmp\/agentrail'/);
  assert.match(command, /--repo-allowlist oxnw\/agentrail/);
  assert.match(command, /--markdown-export/);
  assert.doesNotMatch(command, /--provider-mode/);
});
