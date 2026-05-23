import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";

import {
  readOrCreateTelemetryIdentity,
  telemetryIdentityPathForHome,
} from "../src/cli/telemetry-identity.ts";

test("readOrCreateTelemetryIdentity writes and reuses a home-scoped install id", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-identity-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  const first = await readOrCreateTelemetryIdentity({ homePath });
  const second = await readOrCreateTelemetryIdentity({ homePath });
  const persisted = JSON.parse(await readFile(telemetryIdentityPathForHome(homePath), "utf8"));

  assert.match(first.installId, /^inst_[a-f0-9]{24}$/u);
  assert.equal(second.installId, first.installId);
  assert.equal(persisted.installId, first.installId);
});

test("readOrCreateTelemetryIdentity imports an existing config install id", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-identity-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  const identity = await readOrCreateTelemetryIdentity({
    homePath,
    existingInstallId: "inst_0123456789abcdef01234567",
  });

  assert.equal(identity.installId, "inst_0123456789abcdef01234567");
  assert.equal(
    JSON.parse(await readFile(telemetryIdentityPathForHome(homePath), "utf8")).installId,
    "inst_0123456789abcdef01234567",
  );
});

test("readOrCreateTelemetryIdentity replaces malformed identity files", async (t) => {
  const homePath = await mkdtemp(path.join(os.tmpdir(), "agentrail-identity-"));
  t.after(async () => {
    await rm(homePath, { recursive: true, force: true });
  });
  await writeFile(telemetryIdentityPathForHome(homePath), JSON.stringify({ installId: "bad" }), "utf8");

  const identity = await readOrCreateTelemetryIdentity({ homePath });

  assert.match(identity.installId, /^inst_[a-f0-9]{24}$/u);
  assert.notEqual(identity.installId, "bad");
});
