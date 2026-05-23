import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  AGENT_ROLE_TEMPLATE_SCHEMA_VERSION,
  getBuiltInAgentRoleTemplate,
  loadAgentRoleTemplatesFromDir,
  loadBuiltInAgentRoleTemplates,
  parseAgentRoleTemplateYaml,
} from "../src/agent-role-template.ts";

const EXPECTED_BUILT_IN_TEMPLATE_IDS = [
  "backend-api",
  "ci-release",
  "code-review",
  "debugger",
  "docs",
  "frontend-ui",
  "security",
  "test-automation",
];

function templateYaml(id = "sample-role"): string {
  return `schemaVersion: ${AGENT_ROLE_TEMPLATE_SCHEMA_VERSION}
id: ${id}
name: Sample Role
description: Handles sample tasks.

routing:
  capabilityTags:
    - sample
  preferredLabels:
    - sample
  taskTypes:
    - sample_task
  avoidLabels:
    - unrelated

runtime:
  cleanSlate: true
  tools:
    builtin:
      allow:
        - read
      deny:
        - deploy
    mcp:
      prefer:
        - github
    skills:
      prefer:
        - sample

instructions: |
  Do the sample work.

workspace:
  preferredAreas:
    - backend_source
  cautionAreas:
    - ci_configuration
  forbiddenAreas:
    - secrets

checks:
  required:
    - targeted_tests
  suggested:
    - typecheck_or_build

evidence:
  required:
    - changed_files_summary
  whenApplicable:
    - screenshot_or_browser_notes

escalation:
  askUserWhen:
    - Required credentials are unavailable.
`;
}

function makeTemplateDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-role-template-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("loads all built-in agent role templates", async () => {
  const loaded = await loadBuiltInAgentRoleTemplates();
  assert.deepEqual(loaded.map((entry) => entry.template.id), EXPECTED_BUILT_IN_TEMPLATE_IDS);
  assert.ok(loaded.every((entry) => entry.sourcePath.endsWith(".yaml")));
  assert.ok(loaded.every((entry) => entry.template.runtime.cleanSlate));
});

test("looks up a built-in template by id", async () => {
  const frontend = await getBuiltInAgentRoleTemplate("frontend-ui");
  assert.ok(frontend);
  assert.equal(frontend.template.name, "Frontend/UI");
  assert.ok(frontend.template.routing.capabilityTags.includes("frontend"));

  const missing = await getBuiltInAgentRoleTemplate("unknown-role");
  assert.equal(missing, null);
});

test("built-in workspace areas are repo-agnostic", async () => {
  const loaded = await loadBuiltInAgentRoleTemplates();
  for (const { template } of loaded) {
    const areas = [
      ...template.workspace.preferredAreas,
      ...template.workspace.cautionAreas,
      ...template.workspace.forbiddenAreas,
    ];
    assert.ok(areas.length > 0, `${template.id} should declare workspace areas`);
    assert.ok(areas.every((area) => !area.includes("/") && !area.includes("*")), `${template.id} should not use path globs`);
  }
});

test("parses a valid inline template", () => {
  const template = parseAgentRoleTemplateYaml(templateYaml("valid-sample"));
  assert.equal(template.id, "valid-sample");
  assert.deepEqual(template.workspace.preferredAreas, ["backend_source"]);
  assert.deepEqual(template.runtime.tools.builtin.allow, ["read"]);
});

test("rejects unsupported schema versions", () => {
  assert.throws(
    () => parseAgentRoleTemplateYaml(templateYaml().replace(AGENT_ROLE_TEMPLATE_SCHEMA_VERSION, "agentrail.agent-role/v99")),
    /unsupported schemaVersion/u,
  );
});

test("rejects path-like workspace entries", () => {
  assert.throws(
    () => parseAgentRoleTemplateYaml(templateYaml().replace("backend_source", "src/**")),
    /invalid area|path-like area/u,
  );
});

test("rejects concrete workspace path fields", () => {
  assert.throws(
    () => parseAgentRoleTemplateYaml(templateYaml().replace("preferredAreas:", "preferredPaths:")),
    /unknown keys: preferredPaths/u,
  );
});

test("rejects duplicate template ids in a directory", async (t) => {
  const dir = makeTemplateDir(t);
  fs.writeFileSync(path.join(dir, "a.yaml"), templateYaml("duplicate-role"), "utf8");
  fs.writeFileSync(path.join(dir, "b.yaml"), templateYaml("duplicate-role"), "utf8");

  await assert.rejects(
    () => loadAgentRoleTemplatesFromDir(dir),
    /Duplicate agent role template id duplicate-role/u,
  );
});
