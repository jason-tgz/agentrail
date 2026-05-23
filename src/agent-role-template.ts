import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";

export const AGENT_ROLE_TEMPLATE_SCHEMA_VERSION = "agentrail.agent-role/v1";

export interface CapabilityPreference {
  allow?: string[];
  prefer?: string[];
  deny?: string[];
}

export interface AgentRoleTemplate {
  schemaVersion: typeof AGENT_ROLE_TEMPLATE_SCHEMA_VERSION;
  id: string;
  name: string;
  description: string;
  routing: {
    capabilityTags: string[];
    preferredLabels: string[];
    taskTypes: string[];
    avoidLabels: string[];
  };
  runtime: {
    cleanSlate: boolean;
    tools: {
      builtin: CapabilityPreference;
      mcp: CapabilityPreference;
      skills: CapabilityPreference;
    };
  };
  instructions: string;
  workspace: {
    preferredAreas: string[];
    cautionAreas: string[];
    forbiddenAreas: string[];
  };
  checks: {
    required: string[];
    suggested: string[];
  };
  evidence: {
    required: string[];
    whenApplicable: string[];
  };
  escalation: {
    askUserWhen: string[];
  };
}

export interface LoadedAgentRoleTemplate {
  template: AgentRoleTemplate;
  sourcePath: string;
}

const BUILT_IN_TEMPLATE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../defaults/agent-roles",
);

const ID_PATTERN = /^[a-z][a-z0-9-]*$/u;
const AREA_PATTERN = /^[a-z][a-z0-9_]*$/u;
const TEMPLATE_EXTENSION = ".yaml";

const TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "id",
  "name",
  "description",
  "routing",
  "runtime",
  "instructions",
  "workspace",
  "checks",
  "evidence",
  "escalation",
]);

const ROUTING_KEYS = new Set(["capabilityTags", "preferredLabels", "taskTypes", "avoidLabels"]);
const RUNTIME_KEYS = new Set(["cleanSlate", "tools"]);
const TOOLS_KEYS = new Set(["builtin", "mcp", "skills"]);
const CAPABILITY_PREFERENCE_KEYS = new Set(["allow", "prefer", "deny"]);
const WORKSPACE_KEYS = new Set(["preferredAreas", "cautionAreas", "forbiddenAreas"]);
const CHECKS_KEYS = new Set(["required", "suggested"]);
const EVIDENCE_KEYS = new Set(["required", "whenApplicable"]);
const ESCALATION_KEYS = new Set(["askUserWhen"]);

export function builtInAgentRoleTemplatesDir(): string {
  return BUILT_IN_TEMPLATE_DIR;
}

export async function loadBuiltInAgentRoleTemplates(): Promise<LoadedAgentRoleTemplate[]> {
  return loadAgentRoleTemplatesFromDir(BUILT_IN_TEMPLATE_DIR);
}

export async function getBuiltInAgentRoleTemplate(id: string): Promise<LoadedAgentRoleTemplate | null> {
  const templates = await loadBuiltInAgentRoleTemplates();
  return templates.find((entry) => entry.template.id === id) ?? null;
}

export async function loadAgentRoleTemplatesFromDir(templateDir: string): Promise<LoadedAgentRoleTemplate[]> {
  const entries = await readdir(templateDir, { withFileTypes: true });
  const templateFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(TEMPLATE_EXTENSION))
    .map((entry) => path.join(templateDir, entry.name))
    .sort((a, b) => a.localeCompare(b));

  const loaded = await Promise.all(templateFiles.map(async (sourcePath) => {
    const yaml = await readFile(sourcePath, "utf8");
    return {
      template: parseAgentRoleTemplateYaml(yaml, sourcePath),
      sourcePath,
    };
  }));

  assertUniqueTemplateIds(loaded);
  return loaded;
}

export function parseAgentRoleTemplateYaml(yaml: string, sourcePath = "<inline>"): AgentRoleTemplate {
  let parsed: unknown;
  try {
    parsed = parseYaml(yaml);
  } catch (error) {
    throw new Error(`Agent role template ${sourcePath} is not valid YAML: ${errorMessage(error)}`);
  }
  return validateAgentRoleTemplate(parsed, sourcePath);
}

export function validateAgentRoleTemplate(value: unknown, sourcePath = "<inline>"): AgentRoleTemplate {
  const root = requireRecord(value, sourcePath, "template");
  rejectUnknownKeys(root, TOP_LEVEL_KEYS, sourcePath, "template");

  const schemaVersion = requireString(root.schemaVersion, sourcePath, "schemaVersion");
  if (schemaVersion !== AGENT_ROLE_TEMPLATE_SCHEMA_VERSION) {
    throw new Error(`Agent role template ${sourcePath} has unsupported schemaVersion ${schemaVersion}.`);
  }

  const id = requireString(root.id, sourcePath, "id");
  if (!ID_PATTERN.test(id)) {
    throw new Error(`Agent role template ${sourcePath} has invalid id ${id}. Use lowercase kebab-case.`);
  }

  return {
    schemaVersion: AGENT_ROLE_TEMPLATE_SCHEMA_VERSION,
    id,
    name: requireString(root.name, sourcePath, "name"),
    description: requireString(root.description, sourcePath, "description"),
    routing: validateRouting(root.routing, sourcePath),
    runtime: validateRuntime(root.runtime, sourcePath),
    instructions: requireString(root.instructions, sourcePath, "instructions"),
    workspace: validateWorkspace(root.workspace, sourcePath),
    checks: validateChecks(root.checks, sourcePath),
    evidence: validateEvidence(root.evidence, sourcePath),
    escalation: validateEscalation(root.escalation, sourcePath),
  };
}

export function assertUniqueTemplateIds(templates: LoadedAgentRoleTemplate[]): void {
  const seen = new Map<string, string>();
  for (const { template, sourcePath } of templates) {
    const previous = seen.get(template.id);
    if (previous) {
      throw new Error(`Duplicate agent role template id ${template.id} in ${previous} and ${sourcePath}.`);
    }
    seen.set(template.id, sourcePath);
  }
}

function validateRouting(value: unknown, sourcePath: string): AgentRoleTemplate["routing"] {
  const routing = requireRecord(value, sourcePath, "routing");
  rejectUnknownKeys(routing, ROUTING_KEYS, sourcePath, "routing");
  return {
    capabilityTags: requireStringArray(routing.capabilityTags, sourcePath, "routing.capabilityTags"),
    preferredLabels: requireStringArray(routing.preferredLabels, sourcePath, "routing.preferredLabels"),
    taskTypes: requireStringArray(routing.taskTypes, sourcePath, "routing.taskTypes"),
    avoidLabels: requireStringArray(routing.avoidLabels, sourcePath, "routing.avoidLabels"),
  };
}

function validateRuntime(value: unknown, sourcePath: string): AgentRoleTemplate["runtime"] {
  const runtime = requireRecord(value, sourcePath, "runtime");
  rejectUnknownKeys(runtime, RUNTIME_KEYS, sourcePath, "runtime");
  const tools = requireRecord(runtime.tools, sourcePath, "runtime.tools");
  rejectUnknownKeys(tools, TOOLS_KEYS, sourcePath, "runtime.tools");

  return {
    cleanSlate: requireBoolean(runtime.cleanSlate, sourcePath, "runtime.cleanSlate"),
    tools: {
      builtin: validateCapabilityPreference(tools.builtin, sourcePath, "runtime.tools.builtin"),
      mcp: validateCapabilityPreference(tools.mcp, sourcePath, "runtime.tools.mcp"),
      skills: validateCapabilityPreference(tools.skills, sourcePath, "runtime.tools.skills"),
    },
  };
}

function validateCapabilityPreference(value: unknown, sourcePath: string, fieldPath: string): CapabilityPreference {
  const preference = requireRecord(value, sourcePath, fieldPath);
  rejectUnknownKeys(preference, CAPABILITY_PREFERENCE_KEYS, sourcePath, fieldPath);
  return {
    ...optionalStringArrayProperty(preference, "allow", sourcePath, fieldPath),
    ...optionalStringArrayProperty(preference, "prefer", sourcePath, fieldPath),
    ...optionalStringArrayProperty(preference, "deny", sourcePath, fieldPath),
  };
}

function validateWorkspace(value: unknown, sourcePath: string): AgentRoleTemplate["workspace"] {
  const workspace = requireRecord(value, sourcePath, "workspace");
  rejectUnknownKeys(workspace, WORKSPACE_KEYS, sourcePath, "workspace");
  return {
    preferredAreas: requireAreaArray(workspace.preferredAreas, sourcePath, "workspace.preferredAreas"),
    cautionAreas: requireAreaArray(workspace.cautionAreas, sourcePath, "workspace.cautionAreas"),
    forbiddenAreas: requireAreaArray(workspace.forbiddenAreas, sourcePath, "workspace.forbiddenAreas"),
  };
}

function validateChecks(value: unknown, sourcePath: string): AgentRoleTemplate["checks"] {
  const checks = requireRecord(value, sourcePath, "checks");
  rejectUnknownKeys(checks, CHECKS_KEYS, sourcePath, "checks");
  return {
    required: requireStringArray(checks.required, sourcePath, "checks.required"),
    suggested: requireStringArray(checks.suggested, sourcePath, "checks.suggested"),
  };
}

function validateEvidence(value: unknown, sourcePath: string): AgentRoleTemplate["evidence"] {
  const evidence = requireRecord(value, sourcePath, "evidence");
  rejectUnknownKeys(evidence, EVIDENCE_KEYS, sourcePath, "evidence");
  return {
    required: requireStringArray(evidence.required, sourcePath, "evidence.required"),
    whenApplicable: requireStringArray(evidence.whenApplicable, sourcePath, "evidence.whenApplicable"),
  };
}

function validateEscalation(value: unknown, sourcePath: string): AgentRoleTemplate["escalation"] {
  const escalation = requireRecord(value, sourcePath, "escalation");
  rejectUnknownKeys(escalation, ESCALATION_KEYS, sourcePath, "escalation");
  return {
    askUserWhen: requireStringArray(escalation.askUserWhen, sourcePath, "escalation.askUserWhen"),
  };
}

function optionalStringArrayProperty(
  record: Record<string, unknown>,
  key: "allow" | "prefer" | "deny",
  sourcePath: string,
  parentPath: string,
): Partial<Record<typeof key, string[]>> {
  if (record[key] === undefined) {
    return {};
  }
  return { [key]: requireStringArray(record[key], sourcePath, `${parentPath}.${key}`) };
}

function requireAreaArray(value: unknown, sourcePath: string, fieldPath: string): string[] {
  const areas = requireStringArray(value, sourcePath, fieldPath);
  for (const area of areas) {
    if (!AREA_PATTERN.test(area)) {
      throw new Error(`Agent role template ${sourcePath} field ${fieldPath} contains invalid area ${area}. Use lowercase snake_case area names, not path globs.`);
    }
    if (area.includes("/") || area.includes("*")) {
      throw new Error(`Agent role template ${sourcePath} field ${fieldPath} contains path-like area ${area}. Use abstract repo areas instead.`);
    }
  }
  return areas;
}

function requireStringArray(value: unknown, sourcePath: string, fieldPath: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Agent role template ${sourcePath} field ${fieldPath} must be an array of strings.`);
  }
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error(`Agent role template ${sourcePath} field ${fieldPath} must be an array of non-empty strings.`);
    }
  }
  return [...value];
}

function requireString(value: unknown, sourcePath: string, fieldPath: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Agent role template ${sourcePath} field ${fieldPath} must be a non-empty string.`);
  }
  return value;
}

function requireBoolean(value: unknown, sourcePath: string, fieldPath: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Agent role template ${sourcePath} field ${fieldPath} must be a boolean.`);
  }
  return value;
}

function requireRecord(value: unknown, sourcePath: string, fieldPath: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Agent role template ${sourcePath} field ${fieldPath} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowedKeys: Set<string>,
  sourcePath: string,
  fieldPath: string,
): void {
  const unknownKeys = Object.keys(record).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`Agent role template ${sourcePath} field ${fieldPath} has unknown keys: ${unknownKeys.join(", ")}.`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
