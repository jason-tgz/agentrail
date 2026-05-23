import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { Writable } from "node:stream";
import test from "node:test";

import { runCli } from "../src/cli/index.ts";
import { checkForPackageUpdate } from "../src/cli/update-check.ts";

test("checkForPackageUpdate returns a tame npm install command for newer versions", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  const notice = await checkForPackageUpdate({
    homePath,
    currentVersion: "0.1.8",
    packageName: "@agentrail-core/cli",
    fetch: async () => new Response(JSON.stringify({ version: "0.1.9" }), { status: 200 }),
  });

  assert.deepEqual(notice, {
    currentVersion: "0.1.8",
    latestVersion: "0.1.9",
    command: "npm install -g @agentrail-core/cli@latest",
  });
});

test("checkForPackageUpdate suppresses repeated checks while the cache is fresh", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ version: "0.1.9" }), { status: 200 });
  };

  assert.ok(await checkForPackageUpdate({
    homePath,
    currentVersion: "0.1.8",
    packageName: "@agentrail-core/cli",
    fetch,
    now: () => new Date("2026-05-23T12:00:00.000Z"),
  }));
  assert.equal(await checkForPackageUpdate({
    homePath,
    currentVersion: "0.1.8",
    packageName: "@agentrail-core/cli",
    fetch,
    now: () => new Date("2026-05-23T13:00:00.000Z"),
  }), null);
  assert.equal(calls, 1);
});

test("checkForPackageUpdate ignores disabled, equal, older, and malformed versions", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  assert.equal(await checkForPackageUpdate({
    homePath,
    currentVersion: "0.1.8",
    packageName: "@agentrail-core/cli",
    env: { AGENTRAIL_UPDATE_CHECK_DISABLED: "1" },
    fetch: async () => {
      throw new Error("fetch should not run when disabled");
    },
  }), null);

  for (const version of ["0.1.8", "0.1.7", "next"]) {
    const isolatedHome = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-"));
    t.after(async () => {
      await rm(isolatedHome, { recursive: true, force: true });
    });
    assert.equal(await checkForPackageUpdate({
      homePath: isolatedHome,
      currentVersion: "0.1.8",
      packageName: "@agentrail-core/cli",
      fetch: async () => new Response(JSON.stringify({ version }), { status: 200 }),
    }), null);
  }
});

test("runCli prints a tame update notice for interactive commands", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-home-"));
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "agentrail-update-repo-"));
  const previousHome = process.env.AGENTRAIL_HOME;
  const previousTelemetryDisabled = process.env.AGENTRAIL_TELEMETRY_DISABLED;
  process.env.AGENTRAIL_HOME = homePath;
  delete process.env.AGENTRAIL_TELEMETRY_DISABLED;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.AGENTRAIL_HOME;
    else process.env.AGENTRAIL_HOME = previousHome;
    if (previousTelemetryDisabled === undefined) delete process.env.AGENTRAIL_TELEMETRY_DISABLED;
    else process.env.AGENTRAIL_TELEMETRY_DISABLED = previousTelemetryDisabled;
    await rm(homePath, { recursive: true, force: true });
    await rm(repoRoot, { recursive: true, force: true });
  });
  await writeFile(path.join(homePath, "config.json"), JSON.stringify({
    version: 2,
    providers: {},
    repos: [],
    telemetry: {
      enabled: true,
      provider: "posthog",
      host: "https://eu.i.posthog.com",
      installId: "inst_0123456789abcdef01234567",
    },
  }), "utf8");
  const stdout = createMemoryWriter();
  const stderr = createMemoryWriter();

  const exitCode = await runCli(["telemetry", "status"], {
    cwd: repoRoot,
    stdoutIsTTY: true,
    stdout,
    stderr,
    updateFetch: async () => new Response(JSON.stringify({ version: "0.1.9" }), { status: 200 }),
  });

  assert.equal(exitCode, 0, stderr.toString());
  assert.match(stderr.toString(), /New AgentRail version available: 0\.1\.9 \(current 0\.1\.8\)\./u);
  assert.match(stderr.toString(), /Run: npm install -g @agentrail-core\/cli@latest/u);
  assert.match(stdout.toString(), /Telemetry: enabled/u);
});

function createMemoryWriter(): Writable & { toString(): string } {
  const chunks: string[] = [];
  const writer = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      callback();
    },
  });

  return Object.assign(writer, {
    toString() {
      return chunks.join("");
    },
  });
}
