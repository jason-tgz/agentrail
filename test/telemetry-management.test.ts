import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import test from "node:test";

import { runCli } from "../src/cli/index.ts";
import { createSetupConfig, type DetectedRepoContext } from "../src/cli/setup-config.ts";
import { writeSetupFiles } from "../src/cli/setup-files.ts";
import { createMemoryWriter } from "./helpers/memory-writer.ts";

const detectedRepo: DetectedRepoContext = {
  repoPath: "",
  remoteSlug: "oxnw/agentrail",
  defaultBranch: "main",
  gitIgnoreHasAgentrail: true,
};
const telemetryEnvKeys = [
  "AGENTRAIL_TELEMETRY_DISABLED",
  "AGENTRAIL_TELEMETRY_POSTHOG_HOST",
  "AGENTRAIL_TELEMETRY_POSTHOG_KEY",
  "POSTHOG_KEY",
] as const;

test("telemetry with missing subcommand prints usage before checking config", async (t) => {
  const { repoRoot } = await setupUninitializedTelemetryTest(t);

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  assert.equal(exitCode, 1);
  assert.equal(stdout.toString(), "");
  assert.equal(stderr.toString(), "Usage: agentrail telemetry status | off | on\n");
});

test("telemetry with unknown subcommand prints usage before checking config", async (t) => {
  const { repoRoot } = await setupUninitializedTelemetryTest(t);

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "bogus"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  assert.equal(exitCode, 1);
  assert.equal(stdout.toString(), "");
  assert.equal(stderr.toString(), "Usage: agentrail telemetry status | off | on\n");
});

test("telemetry status reports default-on anonymous telemetry without secrets", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {
    AGENTRAIL_TELEMETRY_POSTHOG_KEY: "phc_test_project_key",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Telemetry: enabled/u);
  assert.match(output, /Provider: posthog/u);
  assert.match(output, /Host: https:\/\/eu\.i\.posthog\.com/u);
  assert.match(output, /Install ID: inst_[a-f0-9]{24}/u);
  assert.doesNotMatch(output, /POSTHOG_KEY/u);
  assert.doesNotMatch(output, /phc_/u);
});

test("telemetry status redacts secret-bearing env host details", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {
    AGENTRAIL_TELEMETRY_POSTHOG_HOST: "https://phc_env_secret@eu.i.posthog.com/capture?api_key=phc_query_secret#phc_fragment",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Host: \[redacted\]/u);
  assert.doesNotMatch(output, /phc_/u);
  assert.doesNotMatch(output, /api_key/u);
  assert.doesNotMatch(output, /fragment/u);
});

test("telemetry status redacts secret-bearing config host details", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {}, {
    telemetryHost: "https://phc_config_secret:password@eu.i.posthog.com/events?token=phc_query_secret#phc_fragment",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Host: \[redacted\]/u);
  assert.doesNotMatch(output, /phc_/u);
  assert.doesNotMatch(output, /password/u);
  assert.doesNotMatch(output, /token=/u);
  assert.doesNotMatch(output, /fragment/u);
});

test("telemetry status redacts secret-looking env hostnames", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {
    AGENTRAIL_TELEMETRY_POSTHOG_HOST: "https://phc_secret_value",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Host: \[redacted\]/u);
  assert.doesNotMatch(output, /phc_secret_value/u);
  assert.doesNotMatch(output, /phc_/u);
});

test("telemetry status redacts unparsable env hosts", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {
    AGENTRAIL_TELEMETRY_POSTHOG_HOST: "not a url with spaces",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Host: \[redacted\]/u);
  assert.doesNotMatch(output, /not a url/u);
});

test("telemetry status redacts config hosts that parse secrets as hostname", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {}, {
    telemetryHost: "https://eu.i.posthog.com@phc_secret_value",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  const output = stdout.toString();
  assert.equal(exitCode, 0, stderr.toString());
  assert.match(output, /Host: \[redacted\]/u);
  assert.doesNotMatch(output, /phc_secret_value/u);
  assert.doesNotMatch(output, /phc_/u);
});

test("telemetry status ignores whitespace env host and reports config host", async (t) => {
  const { repoRoot } = await setupTelemetryTest(t, {
    AGENTRAIL_TELEMETRY_POSTHOG_HOST: "   ",
  }, {
    telemetryHost: "https://configured.example.com/capture",
  });

  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();
  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdout,
    stderr,
  });

  assert.equal(exitCode, 0, stderr.toString());
  assert.match(stdout.toString(), /Host: https:\/\/configured\.example\.com/u);
});

test("telemetry off and on update config telemetry enabled flag", async (t) => {
  const { repoRoot, homePath } = await setupTelemetryTest(t);

  const offStdout = createMemoryWriter();
  const offStderr = createMemoryWriter();
  const offExitCode = await runCli(["telemetry", "off"], {
    cwd: repoRoot,
    stdout: offStdout,
    stderr: offStderr,
  });

  assert.equal(offExitCode, 0, offStderr.toString());
  assert.equal(offStdout.toString(), "Telemetry disabled.\n");
  let config = JSON.parse(await readFile(path.join(homePath, "config.json"), "utf8"));
  assert.equal(config.telemetry.enabled, false);

  const onStdout = createMemoryWriter();
  const onStderr = createMemoryWriter();
  const onExitCode = await runCli(["telemetry", "on"], {
    cwd: repoRoot,
    stdout: onStdout,
    stderr: onStderr,
  });

  assert.equal(onExitCode, 0, onStderr.toString());
  assert.equal(onStdout.toString(), "Telemetry enabled.\n");
  config = JSON.parse(await readFile(path.join(homePath, "config.json"), "utf8"));
  assert.equal(config.telemetry.enabled, true);
});

async function setupUninitializedTelemetryTest(
  t: { after(fn: () => unknown): void },
): Promise<{ repoRoot: string; homePath: string }> {
  let repoRoot: string | undefined;
  let homePath: string | undefined;
  const previousHome = process.env.AGENTRAIL_HOME;
  const previousEnv = saveTelemetryEnv();

  t.after(async () => {
    try {
      if (repoRoot) {
        await rm(repoRoot, { recursive: true, force: true });
      }
      if (homePath) {
        await rm(homePath, { recursive: true, force: true });
      }
    } finally {
      if (previousHome === undefined) delete process.env.AGENTRAIL_HOME;
      else process.env.AGENTRAIL_HOME = previousHome;
      restoreEnv(previousEnv);
    }
  });

  repoRoot = await mkdtemp(path.join(os.tmpdir(), "agentrail-telemetry-repo-"));
  homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-telemetry-home-"));
  process.env.AGENTRAIL_HOME = homePath;
  clearTelemetryEnv();
  return { repoRoot, homePath };
}

async function setupTelemetryTest(
  t: { after(fn: () => unknown): void },
  env: Record<string, string> = {},
  options: { telemetryHost?: string } = {},
): Promise<{ repoRoot: string; homePath: string }> {
  let repoRoot: string | undefined;
  let homePath: string | undefined;
  const previousHome = process.env.AGENTRAIL_HOME;
  const previousEnv = saveTelemetryEnv();

  t.after(async () => {
    try {
      if (repoRoot) {
        await rm(repoRoot, { recursive: true, force: true });
      }
      if (homePath) {
        await rm(homePath, { recursive: true, force: true });
      }
    } finally {
      if (previousHome === undefined) delete process.env.AGENTRAIL_HOME;
      else process.env.AGENTRAIL_HOME = previousHome;
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  repoRoot = await mkdtemp(path.join(os.tmpdir(), "agentrail-telemetry-repo-"));
  homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-telemetry-home-"));
  process.env.AGENTRAIL_HOME = homePath;
  clearTelemetryEnv();
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }

  const config = createSetupConfig({
    cwd: repoRoot,
    detectedRepo: {
      ...detectedRepo,
      repoPath: repoRoot,
    },
    interactionMode: "non_interactive",
    acceptedDefaults: true,
    providerMode: "disabled",
    telemetryHost: options.telemetryHost,
  });
  await writeSetupFiles({ homePath, config });
  return { repoRoot, homePath };
}

function saveTelemetryEnv(): Record<string, string | undefined> {
  return Object.fromEntries(
    telemetryEnvKeys.map((key) => [key, process.env[key]]),
  );
}

function clearTelemetryEnv(): void {
  for (const key of telemetryEnvKeys) {
    delete process.env[key];
  }
}

function restoreEnv(env: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
