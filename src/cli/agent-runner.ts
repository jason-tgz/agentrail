import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { AgentRunStore, createRunContextToken, hashRunContextToken, type AgentRunRecord, type AgentRunReportInput, type AgentRunReportStatus, type AgentRunStatus, type AgentRunUserAction } from "../agent-run-store.ts";
import { parseSimpleEnv } from "../env-file.ts";
import { buildManagedRunContextEnvelope } from "../managed-run-context.ts";
import { resolveManagedRunReclaimPolicy, type ManagedRunReclaimPolicy } from "../managed-run-reclaim-policy.ts";
import { buildManagedRunQueuePlan, isSetupVerificationTask, type ManagedRunQueueEntry, type ManagedRunQueuePlan } from "../managed-run-task-queue.ts";
import {
  compileRunnerExecutionPlan,
  hardenProtectedInstructionFiles,
  restoreProtectedInstructionFileModes,
  validateRunnerPolicyFilesystemPostRun,
  validateRunnerPolicyFilesystemPreflight,
  validateRunnerPolicyPlan,
  writeRunnerPolicyGeneratedFiles,
  type RunnerExecutionPolicyLike,
  type RunnerPolicyFilesystemSnapshot,
} from "../runner-execution-policy.ts";
import {
  currentAgentEnvPathForHome,
  managedAgentEnvPathForHome,
  primaryRepoFromConfig,
  readSetupConfigFromHome,
  resolveAgentRailHome,
  type ConnectedRepo,
  type SetupConfigLike,
} from "./agentrail-home.ts";
import { withTemporaryLocalServer } from "./local-bootstrap.ts";
import type { SetupConfig } from "./setup-config.ts";
import type { TaskBlocker, TaskPriority, TaskStatus } from "../task-store.ts";
import type {
  TelemetryClient,
  TelemetryEventName,
  TelemetryFailureCategory,
  TelemetryProperties,
  TelemetryTaskStatus,
} from "../telemetry.ts";
import { createCliTelemetry, safeTelemetryRunner } from "./telemetry-hook.ts";
import { formatBlockedTaskUserAction } from "../blocked-task-message.ts";

interface Writer {
  write(chunk: string | Uint8Array): boolean;
}

const RUNNER_MAILBOX_DIRNAME = ".agentrail-run";

interface AgentEnvValues {
  AGENTRAIL_BASE_URL?: string;
  AGENTRAIL_API_KEY?: string;
  AGENTRAIL_AGENT_ID?: string;
  AGENTRAIL_AGENT_RUNNER?: string;
  AGENTRAIL_AGENT_MODEL?: string;
  AGENTRAIL_RUN_ID?: string;
  AGENTRAIL_MAX_CONCURRENT_TASKS?: string;
  AGENTRAIL_REPO_ALLOWLIST?: string;
  AGENTRAIL_AGENT_RECIPE_PATH?: string;
  AGENTRAIL_RESULT_PATH?: string;
  AGENTRAIL_HANDOFF_PATH?: string;
  AGENTRAIL_RUN_REPORT_PATH?: string;
  AGENTRAIL_RUN_CONTEXT_PATH?: string;
  AGENTRAIL_RUN_CONTEXT_TOKEN?: string;
  AGENTRAIL_RUNNER_TIMEOUT_SECONDS?: string;
}

export interface AgentRunnerHooks {
  fetch?: typeof globalThis.fetch;
  launchRunner?: (params: LaunchRunnerParams) => Promise<LaunchRunnerResult>;
  publishBranch?: (params: PublishBranchParams) => Promise<void>;
  prepareWorktree?: (params: PrepareWorktreeParams) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  telemetry?: TelemetryClient;
}

export interface RunAgentRunnerOptions extends AgentRunnerHooks {
  cwd: string;
  stdout: Writer;
  stderr: Writer;
}

interface AgentRunFlags {
  help?: boolean;
  envFile?: string;
  agentId?: string;
  once?: boolean;
  pollIntervalSeconds: number;
  maxRuns?: number;
  worktreeRoot?: string;
  json?: boolean;
}

interface AgentStatusFlags {
  help?: boolean;
  agentId?: string;
  json?: boolean;
}

interface AgentReportFlags {
  help?: boolean;
  runId?: string;
  status?: "progress" | "blocked" | "completed";
  summary?: string;
  reason?: string;
  actionRequired?: string;
  resumeInstructions?: string;
  resultFile?: string;
  handoffFile?: string;
  json?: boolean;
}

interface LaunchRunnerParams {
  runner: string;
  executable: string;
  args: string[];
  manualContinuationAllowed: boolean;
  model: string | null;
  repoPath: string;
  worktreePath: string;
  prompt: string;
  promptPath: string;
  recipePath: string | null;
  logPath: string;
  handoffPath: string | null;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}

interface LaunchRunnerResult {
  status: AgentRunStatus;
  exitCode: number | null;
  summary: string | null;
}

interface PublishBranchParams {
  repoPath: string;
  worktreePath: string;
  branchName: string;
  commitSha: string;
}

interface PrepareWorktreeParams {
  repoPath: string;
  worktreePath: string;
  branchName: string;
  baseBranch?: string;
}

interface TaskSummary {
  id: string;
  identifier: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null;
  updatedAt: string;
  availableActions: string[];
  blocker?: TaskBlocker | null;
}

interface TaskDetail {
  id: string;
  identifier: string;
  title: string;
  description?: string;
  status: string;
  updatedAt?: string;
  submissionId?: string | null;
  reviewOutcome?: string | null;
  prUrl?: string | null;
  prNumber?: number | null;
  ci?: {
    provider?: string | null;
    overallStatus?: string | null;
    headline?: string | null;
    updatedAt?: string | null;
  } | null;
  acceptanceCriteria?: string[];
  blocker?: {
    kind?: string | null;
    reason?: string | null;
    actionRequired?: string | null;
    resumeInstructions?: string | null;
  } | null;
  context?: {
    project?: string | null;
    goal?: string | null;
  } | null;
  source?: {
    baseBranch?: string | null;
  } | null;
  availableActions: string[];
}

interface ReviewFeedbackForPrompt {
  latestDecision?: {
    outcome?: string;
    summary?: string | null;
    createdAt?: string | null;
    reviewer?: {
      id?: string | null;
      role?: string | null;
    } | null;
  } | null;
  comments?: Array<{
    body?: string | null;
    severity?: string | null;
    file?: string | null;
    line?: number | null;
    suggestedAction?: string | null;
  }>;
  error?: string;
}

interface CiStatusForPrompt {
  data?: {
    provider?: string | null;
    overallStatus?: string | null;
    summary?: {
      total?: number | null;
      passed?: number | null;
      failed?: number | null;
      running?: number | null;
      queued?: number | null;
      cancelled?: number | null;
      skipped?: number | null;
    } | null;
    checks?: Array<{
      name?: string | null;
      workflow?: string | null;
      status?: string | null;
      failureCount?: number | null;
    }>;
    failureSummaries?: Array<{
      checkName?: string | null;
      workflow?: string | null;
      testName?: string | null;
      file?: string | null;
      line?: number | null;
      message?: string | null;
    }>;
    flakyHints?: Array<{
      checkName?: string | null;
      confidence?: string | null;
      reason?: string | null;
    }>;
    updatedAt?: string | null;
    headSha?: string | null;
  } | null;
  availableActions?: string[];
  meta?: {
    tokenBudgetHint?: string | null;
    truncatedFields?: string[];
  } | null;
  error?: string;
}

type RunnerHandoff =
  | {
      version: 1;
      target: "agentrail";
      summary: string;
      commitSha: string | null;
      checks: unknown[];
      artifacts: unknown[];
      pullRequest: Record<string, unknown> | null;
    }
  | {
      version: 1;
      target: "user";
      summary: string;
      reason: string;
      actionRequired: string;
      resumeInstructions: string;
    };

interface JsonEnvelope<T> {
  data: T;
  page?: {
    nextCursor?: string | null;
    hasMore?: boolean;
  };
  availableActions?: string[];
  meta?: Record<string, unknown>;
}

const DEFAULT_POLL_INTERVAL_SECONDS = 15;
const DEFAULT_RUNNER_TIMEOUT_MS = 60 * 60 * 1000;
const RUNNER_KILL_GRACE_MS = 5_000;

export async function runAgentRun(argv: string[], options: RunAgentRunnerOptions): Promise<number> {
  const flags = parseAgentRunArgs(argv);
  if (flags.help) {
    options.stdout.write(renderAgentRunUsage());
    return 0;
  }

  const homePath = resolveAgentRailHome({ cwd: options.cwd, explicitHome: null });
  const setupConfig = await readSetupConfigFromHome(homePath);
  const telemetry = createRunnerTelemetry(homePath, options.telemetry);
  const envState = await readAgentEnvFile({
    cwd: options.cwd,
    homePath,
    explicitEnvFile: flags.envFile,
    agentId: flags.agentId,
  });

  const rawBaseUrl = envState.values.AGENTRAIL_BASE_URL ?? setupConfig?.server?.baseUrl ?? null;
  if (!rawBaseUrl) {
    options.stderr.write("agentrail agent run requires AGENTRAIL_BASE_URL in the agent env file or setup config.\n");
    return 1;
  }

  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const execute = async (effectiveBaseUrl: string) => executeAgentRun({
    ...options,
    flags,
    homePath,
    setupConfig,
    envState,
    baseUrl: effectiveBaseUrl,
    telemetry,
  });

  if (isTemporaryLocalRunnerConfig(setupConfig) && sameServerBaseUrl(baseUrl, setupConfig.server.baseUrl)) {
    return await withTemporaryLocalServer({
      homePath,
      config: setupConfig,
      handler: ({ baseUrl: temporaryBaseUrl }) => execute(temporaryBaseUrl),
    });
  }

  return await execute(baseUrl);
}

export async function runAgentStatus(argv: string[], options: Pick<RunAgentRunnerOptions, "cwd" | "stdout" | "stderr">): Promise<number> {
  const flags = parseAgentStatusArgs(argv);
  if (flags.help) {
    options.stdout.write(renderAgentStatusUsage());
    return 0;
  }

  const homePath = resolveAgentRailHome({ cwd: options.cwd, explicitHome: null });
  const setupConfig = await readSetupConfigFromHome(homePath);
  const store = createAgentRunStore(homePath, setupConfig);
  const runs = store.listRuns({
    agentId: flags.agentId,
    limit: 20,
  });

  if (flags.json) {
    options.stdout.write(`${JSON.stringify({ data: runs }, null, 2)}\n`);
    return 0;
  }

  if (runs.length === 0) {
    options.stdout.write("No agent runs recorded.\n");
    return 0;
  }

  for (const run of runs) {
    options.stdout.write(`${run.runId} ${run.status} ${run.runner} ${run.taskIdentifier} ${run.worktreePath}\n`);
    if (run.summary) {
      options.stdout.write(`  summary: ${run.summary}\n`);
    }
    if (run.handoffPath) {
      options.stdout.write(`  handoff: ${run.handoffPath}\n`);
    }
  }
  return 0;
}

export async function runAgentReport(argv: string[], options: Pick<RunAgentRunnerOptions, "cwd" | "stdout" | "stderr" | "fetch">): Promise<number> {
  const flags = parseAgentReportArgs(argv);
  if (flags.help) {
    options.stdout.write(renderAgentReportUsage());
    return 0;
  }

  const envValues = process.env as AgentEnvValues;
  const rawBaseUrl = envValues.AGENTRAIL_BASE_URL ?? null;
  const apiKey = envValues.AGENTRAIL_API_KEY ?? null;
  const runId = flags.runId ?? envValues.AGENTRAIL_RUN_ID ?? null;
  const reportPath = envValues.AGENTRAIL_RUN_REPORT_PATH ?? null;
  const status = flags.status ?? null;
  if (!runId) {
    options.stderr.write("agentrail agent report requires AGENTRAIL_RUN_ID in the runner environment.\n");
    return 1;
  }
  if (!status) {
    options.stderr.write("agentrail agent report requires --status progress|blocked|completed.\n");
    return 1;
  }

  const handoffFile = resolveReportResultFile(flags, status, envValues);
  const handoffResult = await readReportHandoffFile({
    cwd: options.cwd,
    handoffFile,
    status,
    stderr: options.stderr,
  });
  if (!handoffResult.ok) {
    return 1;
  }
  const handoff = handoffResult.value;
  const summary = resolveReportSummary(flags, handoff);
  if (!summary) {
    options.stderr.write("agentrail agent report requires --summary or a result file summary.\n");
    return 1;
  }
  const blockedMetadata = status === "blocked"
    ? resolveBlockedReportMetadata(flags, handoff, options.stderr)
    : null;
  if (blockedMetadata === false) {
    return 1;
  }

  if (reportPath) {
    await writeLocalRunReport({
      cwd: options.cwd,
      reportPath,
      runId,
      status,
      summary,
      blockedMetadata,
      handoff,
    });
    if (flags.json) {
      options.stdout.write(`${JSON.stringify({
        data: { runId, status },
        availableActions: [],
      })}\n`);
      return 0;
    }
    options.stdout.write(`Recorded local ${status} report for ${runId}.\n`);
    return 0;
  }

  if (!rawBaseUrl || !apiKey) {
    options.stderr.write("agentrail agent report requires AGENTRAIL_BASE_URL and AGENTRAIL_API_KEY, or AGENTRAIL_RUN_REPORT_PATH, in the runner environment.\n");
    return 1;
  }

  const response = await fetchJson<JsonEnvelope<{ runId: string }>>({
    baseUrl: normalizeBaseUrl(rawBaseUrl),
    route: `/agent-runs/${runId}/report`,
    apiKey,
    fetchImpl: options.fetch ?? globalThis.fetch,
    method: "POST",
    body: {
      status,
      summary,
      ...(blockedMetadata ? blockedMetadata : {}),
      ...(handoff !== undefined ? { handoff } : {}),
    },
  });

  if (flags.json) {
    options.stdout.write(`${JSON.stringify(response)}\n`);
    return 0;
  }

  options.stdout.write(`Reported ${status} for ${response.data.runId}.\n`);
  return 0;
}

async function readReportHandoffFile({
  cwd,
  handoffFile,
  status,
  stderr,
}: {
  cwd: string;
  handoffFile: string | undefined;
  status: AgentRunReportStatus;
  stderr: Writer;
}): Promise<{ ok: true; value: unknown | undefined } | { ok: false }> {
  if (!handoffFile) {
    return { ok: true, value: undefined };
  }

  const resolvedPath = path.resolve(cwd, handoffFile);
  try {
    const value = JSON.parse(await readFile(resolvedPath, "utf8")) as unknown;
    validateReportFileMatchesStatus(value, status);
    return { ok: true, value };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`Failed to read result file at ${resolvedPath}: ${message}\n`);
    return { ok: false };
  }
}

async function writeLocalRunReport({
  cwd,
  reportPath,
  runId,
  status,
  summary,
  blockedMetadata,
  handoff,
}: {
  cwd: string;
  reportPath: string;
  runId: string;
  status: "progress" | "blocked" | "completed";
  summary: string;
  blockedMetadata: BlockedReportMetadata | null;
  handoff: unknown;
}): Promise<void> {
  const resolvedReportPath = path.resolve(cwd, reportPath);
  await mkdir(path.dirname(resolvedReportPath), { recursive: true });
  await appendFile(
    resolvedReportPath,
    `${JSON.stringify({
      version: 1,
      runId,
      status,
      summary,
      ...(blockedMetadata ? blockedMetadata : {}),
      ...(handoff !== undefined ? { handoff } : {}),
    })}\n`,
    "utf8",
  );
}

async function executeAgentRun({
  cwd,
  stdout,
  stderr,
  flags,
  homePath,
  setupConfig,
  envState,
  baseUrl,
  fetch: fetchImpl = globalThis.fetch,
  launchRunner = defaultLaunchRunner,
  publishBranch = defaultPublishBranch,
  prepareWorktree = defaultPrepareWorktree,
  sleep = defaultSleep,
  now = () => new Date(),
  telemetry,
}: RunAgentRunnerOptions & {
  flags: AgentRunFlags;
  homePath: string;
  setupConfig: SetupConfigLike | null;
  envState: { path: string | null; values: AgentEnvValues };
  baseUrl: string;
}): Promise<number> {
  const agentId = flags.agentId ?? envState.values.AGENTRAIL_AGENT_ID ?? null;
  const apiKey = envState.values.AGENTRAIL_API_KEY ?? null;
  const runner = envState.values.AGENTRAIL_AGENT_RUNNER ?? "codex";
  const model = normalizeOptionalModel(envState.values.AGENTRAIL_AGENT_MODEL);
  const maxRuns = flags.once ? 1 : flags.maxRuns;
  if (!agentId || !apiKey) {
    stderr.write("agentrail agent run requires AGENTRAIL_AGENT_ID and AGENTRAIL_API_KEY in the agent env file.\n");
    return 1;
  }

  const repo = resolveRepoForAgent({
    cwd,
    setupConfig,
    repoAllowlist: parseCsv(envState.values.AGENTRAIL_REPO_ALLOWLIST),
  });
  const worktreeRoot = path.resolve(flags.worktreeRoot ?? path.join(homePath, "worktrees", agentId));
  const runStore = createAgentRunStore(homePath, setupConfig);
  const reclaimPolicy = resolveManagedRunReclaimPolicy({
    config: setupConfig,
    env: process.env,
  });
  const runCapacity = Math.max(1, Number.parseInt(envState.values.AGENTRAIL_MAX_CONCURRENT_TASKS ?? "1", 10) || 1);
  const runnerTimeoutMs = parseRunnerTimeoutMs(envState.values.AGENTRAIL_RUNNER_TIMEOUT_SECONDS);
  let totalRuns = 0;
  let hadFailure = false;
  do {
    if (maxRuns !== undefined && totalRuns >= maxRuns) {
      return hadFailure ? 1 : 0;
    }
    const reclaimedRuns = runStore.reconcileStaleActiveRuns(agentId, {
      currentProcessId: process.pid,
      policy: reclaimPolicy,
    });
    await handleReclaimedRuns({
      reclaimedRuns,
      runStore,
      reclaimPolicy,
      baseUrl,
      apiKey,
      fetchImpl,
      agentId,
      stderr,
    });
    const activeRuns = runStore.countActiveRuns(agentId);
    const openSlots = Math.max(0, runCapacity - activeRuns);
    if (openSlots === 0) {
      if (flags.once) {
        const queuePlan = await buildRunnableTaskPlan({
          baseUrl,
          apiKey,
          fetchImpl,
          agentId,
          runStore,
          limit: 0,
        });
        writeRunSummary(stdout, flags.json, {
          status: "idle",
          reason: "capacity_reached",
          agentId,
          activeRuns,
          queue: buildQueueVisibilitySummary({
            plan: queuePlan,
            capacity: runCapacity,
            activeRuns,
            openSlots,
          }),
        });
        return 0;
      }
      await sleep(flags.pollIntervalSeconds * 1000);
      continue;
    }

    const availableRunSlots = maxRuns === undefined
      ? openSlots
      : Math.min(openSlots, Math.max(0, maxRuns - totalRuns));
    const queuePlan = await buildRunnableTaskPlan({
      baseUrl,
      apiKey,
      fetchImpl,
      agentId,
      runStore,
      limit: availableRunSlots,
    });
    const nextTasks = queuePlan.selectedTasks.map((entry) => entry.task);
    captureRunnerTelemetry(telemetry, "runner_wake_attempted", {
      runner: safeTelemetryRunner(runner),
      count: nextTasks.length,
    });

    if (nextTasks.length === 0) {
      if (flags.once) {
        writeRunSummary(stdout, flags.json, {
          status: "idle",
          reason: "no_tasks",
          agentId,
          activeRuns,
          queue: buildQueueVisibilitySummary({
            plan: queuePlan,
            capacity: runCapacity,
            activeRuns,
            openSlots,
          }),
        });
        return 0;
      }
      await waitForTaskEvent({
        baseUrl,
        apiKey,
        fetchImpl,
        timeoutMs: flags.pollIntervalSeconds * 1000,
      });
      continue;
    }

    for (const task of nextTasks) {
      let run: AgentRunRecord | null = null;
      try {
        const startedTask = task.status === "todo"
          ? await startTask({ baseUrl, apiKey, fetchImpl, taskId: task.id, idempotencyKey: buildStartTaskIdempotencyKey(task.id) })
          : await getTaskDetail({ baseUrl, apiKey, fetchImpl, taskId: task.id });
        run = await executeSingleTaskRun({
          agentId,
          runner,
          model,
          repo,
          worktreeRoot,
          homePath,
          now,
          task: startedTask,
          runStore,
          prepareWorktree,
          launchRunner,
          publishBranch,
          markdownEnabled: Boolean(setupConfig?.exports?.markdown?.enabled),
          baseUrl,
          apiKey,
          fetchImpl,
          runnerTimeoutMs,
          runnerPolicy: setupConfig?.runnerPolicy ?? null,
          telemetry,
        });
      } catch (error) {
        hadFailure = true;
        totalRuns += 1;
        const message = error instanceof Error ? error.message : String(error);
        stderr.write(`${message}\n`);
        writeRunSummary(stdout, flags.json, {
          status: "failed",
          taskId: task.id,
          taskIdentifier: task.identifier,
          error: message,
        });
        if (maxRuns !== undefined && maxRuns <= totalRuns) {
          return 1;
        }
        continue;
      }
      totalRuns += 1;
      if (run.status === "failed") {
        hadFailure = true;
      }
      writeRunSummary(stdout, flags.json, {
        status: run.status,
        runId: run.runId,
        taskId: run.taskId,
        taskIdentifier: run.taskIdentifier,
        worktreePath: run.worktreePath,
        userAction: run.userAction,
      });
      if (maxRuns !== undefined && maxRuns <= totalRuns) {
        return hadFailure ? 1 : 0;
      }
    }

    if (flags.once) {
      return hadFailure ? 1 : 0;
    }
  } while (true);
}

async function handleReclaimedRuns({
  reclaimedRuns,
  runStore,
  reclaimPolicy,
  baseUrl,
  apiKey,
  fetchImpl,
  agentId,
  stderr,
}: {
  reclaimedRuns: AgentRunRecord[];
  runStore: AgentRunStore;
  reclaimPolicy: ManagedRunReclaimPolicy;
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  agentId: string;
  stderr: Writer;
}): Promise<void> {
  for (const run of reclaimedRuns) {
    stderr.write(`Reclaimed stale managed run ${run.runId} for ${run.taskIdentifier}: ${run.summary ?? "no summary"}\n`);
    const recentFailures = runStore.countRecentInfrastructureFailures({
      agentId,
      taskId: run.taskId,
      sinceMs: reclaimPolicy.failureWindowMs,
    });
    if (recentFailures < reclaimPolicy.maxInfrastructureFailures) {
      continue;
    }

    const blocker: BlockedReportMetadata = {
      reason: "managed_run_reclaim_limit_reached",
      actionRequired: `Review managed runner logs for ${run.taskIdentifier} and fix the runner configuration or environment before retrying. AgentRail saw ${recentFailures} recent infrastructure failures for this task.`,
      resumeInstructions: "Fix the runner failure, then run the resume command so AgentRail can start a fresh managed run.",
    };
    let task: TaskDetail;
    try {
      task = await getTaskDetail({ baseUrl, apiKey, fetchImpl, taskId: run.taskId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stderr.write(`Could not inspect task ${run.taskId} after reclaiming ${run.runId}: ${message}\n`);
      continue;
    }
    if (task.status === "blocked" && task.blocker?.kind === "awaiting_user") {
      stderr.write(`Task ${task.identifier} is already blocked for user action; leaving the existing blocker unchanged.\n`);
      continue;
    }
    await blockTaskAwaitingUser({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: run.taskId,
      runId: run.runId,
      agentId,
      blocker,
      idempotencyKey: `managed-run-reclaim-limit:${run.runId}`,
    });
    stderr.write(`${formatBlockedTaskUserAction({
      id: task.id,
      identifier: task.identifier,
      title: task.title,
      blocker: {
        kind: "awaiting_user",
        sourceRunId: run.runId,
        sourceAgentId: agentId,
        reason: blocker.reason,
        actionRequired: blocker.actionRequired,
        resumeInstructions: blocker.resumeInstructions,
        createdAt: new Date(0).toISOString(),
      },
    })}\n`);
  }
}

async function executeSingleTaskRun({
  agentId,
  runner,
  model,
  repo,
  worktreeRoot,
  homePath,
  now,
  task,
  runStore,
  prepareWorktree,
  launchRunner,
  publishBranch,
  markdownEnabled,
  baseUrl,
  apiKey,
  fetchImpl,
  runnerTimeoutMs,
  runnerPolicy,
  telemetry,
}: {
  agentId: string;
  runner: string;
  model: string | null;
  repo: ConnectedRepo;
  worktreeRoot: string;
  homePath: string;
  now: () => Date;
  task: TaskDetail;
  runStore: AgentRunStore;
  prepareWorktree: (params: PrepareWorktreeParams) => Promise<void>;
  launchRunner: (params: LaunchRunnerParams) => Promise<LaunchRunnerResult>;
  publishBranch: (params: PublishBranchParams) => Promise<void>;
  markdownEnabled: boolean;
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  runnerTimeoutMs: number;
  runnerPolicy?: RunnerExecutionPolicyLike | null;
  telemetry?: TelemetryClient;
}): Promise<AgentRunRecord> {
  const timestamp = now().toISOString();
  const runId = `run_${crypto.randomBytes(6).toString("hex")}`;
  const branchName = buildBranchName(agentId, task.id);
  const runDir = path.join(homePath, "runs", runId);
  const worktreePath = path.join(worktreeRoot, runId);
  const runnerMailboxDir = path.join(worktreePath, RUNNER_MAILBOX_DIRNAME);
  const promptPath = path.join(runDir, "prompt.md");
  const logPath = path.join(runDir, "runner.log");
  const handoffPath = path.join(runDir, "result.json");
  const runnerHandoffPath = path.join(runnerMailboxDir, "result.json");
  const managedRecipePath = path.join(runDir, "agent-recipes.md");
  const reportPath = path.join(runDir, "reports.jsonl");
  const runnerReportPath = path.join(runnerMailboxDir, "reports.jsonl");
  const contextPath = path.join(runDir, "context.json");
  const runContextToken = createRunContextToken();
  const resumeContext = findLatestTaskUserAction(runStore, task.id);
  const reviewFeedback = await fetchReviewFeedbackForPrompt({
    baseUrl,
    apiKey,
    fetchImpl,
    task,
  });
  const ciStatus = await fetchCiStatusForPrompt({
    baseUrl,
    apiKey,
    fetchImpl,
    task,
  });
  const prompt = buildPrompt({
    task,
    repo,
    recipePath: managedRecipePath,
    branchName,
    handoffPath: runnerHandoffPath,
    contextPath,
    ciStatus,
    reviewFeedback,
    resumeContext,
  });
  const runnerPlan = compileRunnerExecutionPlan({
    runner,
    model,
    policy: runnerPolicy,
    worktreePath,
    runDir,
    recipePath: managedRecipePath,
    prompt,
    baseEnv: process.env,
    values: {
      AGENTRAIL_AGENT_ID: agentId,
      AGENTRAIL_RUN_ID: runId,
      AGENTRAIL_BASE_URL: baseUrl,
      AGENTRAIL_RUN_CONTEXT_TOKEN: runContextToken,
      AGENTRAIL_RUN_CONTEXT_PATH: contextPath,
      AGENTRAIL_AGENT_RUNNER: runner,
      ...(model ? { AGENTRAIL_AGENT_MODEL: model } : {}),
      AGENTRAIL_AGENT_RECIPE_PATH: managedRecipePath,
      AGENTRAIL_HOME: homePath,
      AGENTRAIL_TASK_ID: task.id,
      AGENTRAIL_TASK_IDENTIFIER: task.identifier,
      AGENTRAIL_RESULT_PATH: runnerHandoffPath,
      AGENTRAIL_HANDOFF_PATH: runnerHandoffPath,
      AGENTRAIL_RUN_REPORT_PATH: runnerReportPath,
      ...(process.env.AGENTRAIL_TELEMETRY_DISABLED ? { AGENTRAIL_TELEMETRY_DISABLED: process.env.AGENTRAIL_TELEMETRY_DISABLED } : {}),
    },
  });

  await mkdir(runDir, { recursive: true });
  await mkdir(worktreeRoot, { recursive: true });
  await writeFile(managedRecipePath, renderManagedAgentRecipe(), { encoding: "utf8" });
  await writeFile(promptPath, prompt, { encoding: "utf8" });

  const initialRun = runStore.createRun({
    runId,
    agentId,
    runner,
    taskId: task.id,
    taskIdentifier: task.identifier,
    status: "starting",
    repoPath: repo.path,
    worktreePath,
    branchName,
    promptPath,
    logPath,
    handoffPath,
    createdAt: timestamp,
    startedAt: null,
    finishedAt: null,
    updatedAt: timestamp,
    exitCode: null,
    summary: null,
    runContextTokenHash: hashRunContextToken(runContextToken),
    runContextTokenIssuedAt: timestamp,
    launch: {
      executable: runnerPlan.executable,
      args: runnerPlan.args,
      processId: process.pid,
    },
  });

  if (markdownEnabled) {
    await writeRunMarkdown({ homePath, run: initialRun });
  }

  let filesystemSnapshot: RunnerPolicyFilesystemSnapshot | null = null;
  let runnerFailureCaptured = false;

  try {
    await prepareWorktree({
      repoPath: repo.path,
      worktreePath,
      branchName,
      baseBranch: task.source?.baseBranch ?? repo.defaultBranch,
    });
    await prepareRunnerMailbox({ worktreePath, runnerMailboxDir });
    await writeFile(runnerHandoffPath, `${JSON.stringify(defaultManagedRunResultTemplate(), null, 2)}\n`, {
      encoding: "utf8",
    });

    const running = runStore.updateRun(runId, {
      status: "running",
      startedAt: now().toISOString(),
    });
    if (!running) {
      throw new Error(`Agent run ${runId} disappeared before launch.`);
    }
    await writeManagedRunContextSnapshot({
      contextPath,
      run: running,
      task,
    });
    const policyValidation = validateRunnerPolicyPlan(runnerPlan);
    if (!policyValidation.ok) {
      const summary = `Runner policy cannot be enforced for ${runner}: ${policyValidation.reasons.join("; ")}`;
      const blocker = {
        reason: "runner_policy_not_enforced",
        actionRequired: `Choose a runner/policy AgentRail can enforce, or configure an external sandbox/advisory mode. ${summary}`,
        resumeInstructions: "Update the agent runner policy or selected runner, then run `agentrail task resume <task-id>` so AgentRail can start a fresh managed run.",
      };
      return await blockManagedRunAwaitingUser({
        baseUrl,
        apiKey,
        fetchImpl,
        task,
        runId,
        agentId,
        runStore,
        homePath,
        markdownEnabled,
        now,
        summary,
        blocker,
      });
    }

    const filesystemPreflight = await validateRunnerPolicyFilesystemPreflight(runnerPlan);
    filesystemSnapshot = filesystemPreflight.snapshot;
    if (!filesystemPreflight.ok) {
      const summary = filesystemPreflight.summary;
      return await blockManagedRunAwaitingUser({
        baseUrl,
        apiKey,
        fetchImpl,
        task,
        runId,
        agentId,
        runStore,
        homePath,
        markdownEnabled,
        now,
        summary,
        blocker: {
          reason: filesystemPreflight.reason ?? "runner_policy_denied_files_present",
          actionRequired: `Remove or relocate files matched by the runner policy before retrying. ${summary}`,
          resumeInstructions: "Resolve the denied files, then run `agentrail task resume <task-id>` so AgentRail can start a fresh managed run.",
        },
      });
    }
    await hardenProtectedInstructionFiles(runnerPlan);
    await writeRunnerPolicyGeneratedFiles(runnerPlan);

    captureRunnerTelemetry(telemetry, "runner_started", buildRunnerStartedTelemetryProperties(runner, task.status));
    const result = await launchRunner({
      runner,
      executable: runnerPlan.executable,
      args: runnerPlan.args,
      manualContinuationAllowed: runnerPlan.manualContinuationAllowed,
      model,
      repoPath: repo.path,
      worktreePath,
      prompt,
      promptPath,
      recipePath: managedRecipePath,
      logPath,
      handoffPath: runnerHandoffPath,
      timeoutMs: runnerTimeoutMs,
      env: runnerPlan.env,
    });
    if (result.status === "failed") {
      captureRunnerTelemetry(telemetry, "runner_failed", {
        runner: safeTelemetryRunner(runner),
        failureCategory: classifyRunnerFailure(result.summary),
      });
      runnerFailureCaptured = true;
    }
    await archiveRunnerMailbox({
      runnerReportPath,
      reportPath,
      runnerHandoffPath,
      handoffPath,
    });

    const filesystemPostRun = await validateRunnerPolicyFilesystemPostRun(runnerPlan, filesystemSnapshot);
    if (!filesystemPostRun.ok) {
      const summary = filesystemPostRun.summary;
      return await blockManagedRunAwaitingUser({
        baseUrl,
        apiKey,
        fetchImpl,
        task,
        runId,
        agentId,
        runStore,
        homePath,
        markdownEnabled,
        now,
        summary,
        blocker: {
          reason: filesystemPostRun.reason ?? "runner_policy_violation",
          actionRequired: `The runner modified files denied by policy. Review and remove those changes before retrying. ${summary}`,
          resumeInstructions: "Resolve the denied file changes, then run `agentrail task resume <task-id>` so AgentRail can start a fresh managed run.",
        },
      });
    }

    const finalResult = await processRunnerHandoff({
      task,
      result,
      repo,
      agentId,
      runId,
      runDir,
      handoffPath,
      worktreePath,
      branchName,
      baseUrl,
      apiKey,
      fetchImpl,
      publishBranch,
      runStore,
      reportPath,
    });
    if (finalResult.status === "failed" && !runnerFailureCaptured) {
      captureRunnerTelemetry(telemetry, "runner_failed", {
        runner: safeTelemetryRunner(runner),
        failureCategory: classifyRunnerFailure(finalResult.summary),
      });
      runnerFailureCaptured = true;
    }
    const completed = runStore.updateRun(runId, {
      status: finalResult.status,
      exitCode: finalResult.exitCode,
      summary: finalResult.summary,
      finishedAt: ["failed", "succeeded", "cancelled", "awaiting_user"].includes(finalResult.status) ? now().toISOString() : null,
    });
    if (!completed) {
      throw new Error(`Agent run ${runId} disappeared after launch.`);
    }

    if (markdownEnabled) {
      await writeRunMarkdown({ homePath, run: completed });
    }
    return completed;
  } catch (error) {
    if (!runnerFailureCaptured) {
      captureRunnerTelemetry(telemetry, "runner_failed", {
        runner: safeTelemetryRunner(runner),
        failureCategory: classifyRunnerFailure(error),
      });
    }
    if (runnerPlan && filesystemSnapshot) {
      try {
        await restoreProtectedInstructionFileModes(runnerPlan, filesystemSnapshot);
      } catch (restoreError) {
        const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
        process.stderr.write(`Failed to restore protected instruction file modes after runner error: ${restoreMessage}\n`);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    const blocker = buildRunnerFailureBlocker(message, runId);
    runStore.reportRun(runId, {
      status: "blocked",
      summary: message,
      ...blocker,
    });
    try {
      await blockTaskAwaitingUser({
        baseUrl,
        apiKey,
        fetchImpl,
        taskId: task.id,
        runId,
        agentId,
        blocker,
      });
    } catch (blockError) {
      const blockMessage = blockError instanceof Error ? blockError.message : String(blockError);
      process.stderr.write(`Failed to block task ${task.identifier} after runner failure: ${blockMessage}\n`);
    }
    const failed = runStore.updateRun(runId, {
      status: "failed",
      exitCode: 1,
      summary: message,
      finishedAt: now().toISOString(),
    });
    if (failed && markdownEnabled) {
      await writeRunMarkdown({ homePath, run: failed });
    }
    throw error;
  }
}

function createRunnerTelemetry(homePath: string, injectedTelemetry: TelemetryClient | undefined): TelemetryClient {
  if (injectedTelemetry) {
    return {
      async capture(eventName, properties = {}) {
        await Promise.resolve(injectedTelemetry.capture(eventName, properties));
      },
    };
  }

  return {
    async capture(eventName, properties = {}) {
      const setupConfig = await readSetupConfigFromHome(homePath);
      const telemetry = createCliTelemetry(setupConfig);
      await Promise.resolve(telemetry.capture(eventName, properties));
    },
  };
}

function captureRunnerTelemetry(
  telemetry: TelemetryClient | undefined,
  eventName: TelemetryEventName,
  properties: TelemetryProperties,
): void {
  try {
    const result = telemetry?.capture(eventName, properties);
    if (result) {
      void result.catch(() => {});
    }
  } catch {
    // Telemetry must never affect runner behavior.
  }
}

function buildRunnerStartedTelemetryProperties(runner: string, taskStatus: unknown): TelemetryProperties {
  const safeTaskStatus = safeTelemetryTaskStatus(taskStatus);
  return {
    runner: safeTelemetryRunner(runner),
    ...(safeTaskStatus ? { taskStatus: safeTaskStatus } : { outcome: "unknown" }),
  };
}

function safeTelemetryTaskStatus(value: unknown): TelemetryTaskStatus | undefined {
  switch (value) {
    case "todo":
    case "in_progress":
    case "in_review":
    case "blocked":
    case "done":
    case "cancelled":
      return value;
    default:
      return undefined;
  }
}

function classifyRunnerFailure(error: unknown): TelemetryFailureCategory {
  const text = runnerFailureText(error);
  if (/\b(etimedout|timeout|timed out)\b/u.test(text)) {
    return "runner_timeout";
  }
  if (/\b(eacces|eperm)\b/u.test(text) || /sandbox|permission|denied/u.test(text)) {
    return "sandbox_blocked";
  }
  if (/\b(enoent)\b/u.test(text) || /not found|command not found|executable|missing/u.test(text)) {
    return "runner_missing";
  }
  return "unknown";
}

function runnerFailureText(error: unknown): string {
  const parts: string[] = [];
  if (isRecord(error) && typeof error.code === "string") {
    parts.push(error.code);
  }
  if (error instanceof Error) {
    parts.push(error.name, error.message);
  } else if (typeof error === "string") {
    parts.push(error);
  }
  return parts.join(" ").toLowerCase();
}

function buildRunnerFailureBlocker(message: string, runId: string): BlockedReportMetadata {
  const cleanMessage = message.replace(/\s+/gu, " ").trim();
  const visibleMessage = cleanMessage.length > 300 ? `${cleanMessage.slice(0, 297)}...` : cleanMessage;
  return {
    reason: "runner_execution_failed",
    actionRequired: `Review managed runner logs for ${runId} and fix the runner failure before retrying. Last error: ${visibleMessage}`,
    resumeInstructions: "Fix the runner failure, then run `agentrail task resume <task-id>` so AgentRail can start a fresh managed run.",
  };
}

async function blockManagedRunAwaitingUser({
  baseUrl,
  apiKey,
  fetchImpl,
  task,
  runId,
  agentId,
  runStore,
  homePath,
  markdownEnabled,
  now,
  summary,
  blocker,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  task: TaskDetail;
  runId: string;
  agentId: string;
  runStore: AgentRunStore;
  homePath: string;
  markdownEnabled: boolean;
  now: () => Date;
  summary: string;
  blocker: {
    reason: string;
    actionRequired: string;
    resumeInstructions: string;
  };
}): Promise<AgentRunRecord> {
  const reported = runStore.reportRun(runId, {
    status: "blocked",
    summary,
    ...blocker,
  });
  if (!reported) {
    throw new Error(`Agent run ${runId} disappeared while recording blocker ${blocker.reason}.`);
  }
  await blockTaskAwaitingUser({
    baseUrl,
    apiKey,
    fetchImpl,
    taskId: task.id,
    runId,
    agentId,
    blocker,
  });
  const blocked = runStore.updateRun(runId, {
    status: "awaiting_user",
    exitCode: null,
    summary,
    finishedAt: now().toISOString(),
  }) ?? reported;
  if (markdownEnabled) {
    await writeRunMarkdown({ homePath, run: blocked });
  }
  return blocked;
}

async function writeManagedRunContextSnapshot({
  contextPath,
  run,
  task,
}: {
  contextPath: string;
  run: AgentRunRecord;
  task: TaskDetail;
}): Promise<void> {
  await writeFile(contextPath, `${JSON.stringify(buildManagedRunContextEnvelope({ run, taskBody: task }), null, 2)}\n`, "utf8");
}

function defaultManagedRunResultTemplate(): Record<string, unknown> {
  return {
    version: 1,
    status: "completed",
    summary: "",
    checks: [],
    artifacts: [],
    blocker: null,
  };
}

async function prepareRunnerMailbox({
  worktreePath,
  runnerMailboxDir,
}: {
  worktreePath: string;
  runnerMailboxDir: string;
}): Promise<void> {
  await mkdir(runnerMailboxDir, { recursive: true });
  await addGitExcludeEntry(worktreePath, `${RUNNER_MAILBOX_DIRNAME}/`);
}

async function addGitExcludeEntry(worktreePath: string, entry: string): Promise<void> {
  const excludePath = resolveGitPath(worktreePath, "info/exclude");
  if (!excludePath) {
    return;
  }
  await mkdir(path.dirname(excludePath), { recursive: true });
  const existing = await readOptionalTextFile(excludePath);
  const existingLines = existing.split(/\r?\n/u).map((line) => line.trim());
  if (existingLines.includes(entry)) {
    return;
  }
  const prefix = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
  await appendFile(excludePath, `${prefix}${entry}\n`, "utf8");
}

function resolveGitPath(worktreePath: string, gitPath: string): string | null {
  const result = spawnSync("git", ["-C", worktreePath, "rev-parse", "--git-path", gitPath], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    return null;
  }
  const resolved = result.stdout.trim();
  return path.isAbsolute(resolved) ? resolved : path.join(worktreePath, resolved);
}

async function archiveRunnerMailbox({
  runnerReportPath,
  reportPath,
  runnerHandoffPath,
  handoffPath,
}: {
  runnerReportPath: string;
  reportPath: string;
  runnerHandoffPath: string;
  handoffPath: string;
}): Promise<void> {
  await copyOptionalFile(runnerReportPath, reportPath);
  await copyOptionalFile(runnerHandoffPath, handoffPath);
}

async function copyOptionalFile(sourcePath: string, destinationPath: string): Promise<void> {
  try {
    await mkdir(path.dirname(destinationPath), { recursive: true });
    await copyFile(sourcePath, destinationPath);
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) {
      return;
    }
    throw error;
  }
}

async function processRunnerHandoff({
  task,
  result,
  repo,
  agentId,
  runId,
  runDir,
  handoffPath,
  worktreePath,
  branchName,
  baseUrl,
  apiKey,
  fetchImpl,
  publishBranch,
  runStore,
  reportPath,
}: {
  task: TaskDetail;
  result: LaunchRunnerResult;
  repo: ConnectedRepo;
  agentId: string;
  runId: string;
  runDir: string;
  handoffPath: string;
  worktreePath: string;
  branchName: string;
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  publishBranch: (params: PublishBranchParams) => Promise<void>;
  runStore: AgentRunStore;
  reportPath: string;
}): Promise<LaunchRunnerResult> {
  await consumeLocalRunReports({ reportPath, runId, runStore });
  const reportedRun = runStore.getRun(runId);
  const latestReport = reportedRun?.reports[reportedRun.reports.length - 1] ?? null;
  const blockedFileHandoff = await readOptionalBlockedRunnerHandoff({
    handoffPath,
    worktreePath,
  });
  if (blockedFileHandoff) {
    const reported = runStore.reportRun(runId, {
      status: "blocked",
      summary: blockedFileHandoff.summary,
      reason: blockedFileHandoff.reason,
      actionRequired: blockedFileHandoff.actionRequired,
      resumeInstructions: blockedFileHandoff.resumeInstructions,
    });
    if (!reported) {
      throw new Error(`Agent run ${runId} disappeared while recording blocked result metadata.`);
    }
    await blockTaskAwaitingUser({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: task.id,
      runId,
      agentId,
      blocker: {
        reason: blockedFileHandoff.reason,
        actionRequired: blockedFileHandoff.actionRequired,
        resumeInstructions: blockedFileHandoff.resumeInstructions,
      },
    });
    return {
      status: "awaiting_user",
      exitCode: result.exitCode,
      summary: blockedFileHandoff.summary,
    };
  }
  if (!reportedRun?.reportedHandoff && latestReport?.status === "blocked") {
    const blocker = blockedMetadataFromRun(reportedRun, latestReport.summary);
    await blockTaskAwaitingUser({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: task.id,
      runId,
      agentId,
      blocker,
    });
    return {
      status: "awaiting_user",
      exitCode: result.exitCode,
      summary: latestReport.summary,
    };
  }

  if (reportedRun?.reportedHandoff) {
    const reportedHandoff = await readRunnerHandoff({
      handoffPath,
      worktreePath,
      reportedHandoff: reportedRun.reportedHandoff,
    });
    if (reportedHandoff.target === "user") {
      await blockTaskAwaitingUser({
        baseUrl,
        apiKey,
        fetchImpl,
        taskId: task.id,
        runId,
        agentId,
        blocker: {
          reason: reportedHandoff.reason,
          actionRequired: reportedHandoff.actionRequired,
          resumeInstructions: reportedHandoff.resumeInstructions,
        },
      });
      return {
        status: "awaiting_user",
        exitCode: result.exitCode,
        summary: reportedHandoff.summary,
      };
    }
    if (result.status !== "succeeded") {
      return result;
    }
    return await publishAgentRailHandoff({
      task,
      result,
      repo,
      runId,
      runDir,
      handoffPath,
      worktreePath,
      branchName,
      baseUrl,
      apiKey,
      fetchImpl,
      publishBranch,
      handoff: reportedHandoff,
    });
  }

  if (result.status === "awaiting_user") {
    const summary = result.summary ?? "Runner is waiting for manual continuation.";
    const blocker = {
      reason: "manual_runner_continuation",
      actionRequired: "Continue the task in the external runner.",
      resumeInstructions: "After the manual work is complete, report completion or run `agentrail task resume <task-id>` to start a fresh run.",
    };
    const updated = runStore.reportRun(runId, {
      status: "blocked",
      summary,
      ...blocker,
    });
    if (!updated) {
      throw new Error(`Agent run ${runId} disappeared while recording manual continuation.`);
    }
    await blockTaskAwaitingUser({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: task.id,
      runId,
      agentId,
      blocker,
    });
    return {
      status: "awaiting_user",
      exitCode: result.exitCode,
      summary,
    };
  }

  if (result.status !== "succeeded") {
    return result;
  }

  const handoff = await readRunnerHandoff({
    handoffPath,
    worktreePath,
    reportedHandoff: null,
  });
  if (handoff.target === "user") {
    await blockTaskAwaitingUser({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: task.id,
      runId,
      agentId,
      blocker: {
        reason: handoff.reason,
        actionRequired: handoff.actionRequired,
        resumeInstructions: handoff.resumeInstructions,
      },
    });
    return {
      status: "awaiting_user",
      exitCode: result.exitCode,
      summary: handoff.summary,
    };
  }

  return await publishAgentRailHandoff({
    task,
    result,
    repo,
    runId,
    runDir,
    handoffPath,
    worktreePath,
    branchName,
    baseUrl,
    apiKey,
    fetchImpl,
    publishBranch,
    handoff,
  });
}

async function publishAgentRailHandoff({
  task,
  result,
  repo,
  runId,
  runDir,
  handoffPath,
  worktreePath,
  branchName,
  baseUrl,
  apiKey,
  fetchImpl,
  publishBranch,
  handoff,
}: {
  task: TaskDetail;
  result: LaunchRunnerResult;
  repo: ConnectedRepo;
  runId: string;
  runDir: string;
  handoffPath: string;
  worktreePath: string;
  branchName: string;
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  publishBranch: (params: PublishBranchParams) => Promise<void>;
  handoff: Extract<RunnerHandoff, { target: "agentrail" }>;
}): Promise<LaunchRunnerResult> {
  if (isSetupVerificationTask(task.identifier)) {
    await submitTask({
      baseUrl,
      apiKey,
      fetchImpl,
      taskId: task.id,
      payload: {
        summary: handoff.summary,
        checks: handoff.checks,
        artifacts: handoff.artifacts,
        notes: `Setup verification completed by AgentRail run ${runId}. Handoff: ${path.relative(runDir, handoffPath)}`,
      },
      idempotencyKey: `agent-run:${runId}:submit`,
    });

    const latestTask = await getTaskDetail({ baseUrl, apiKey, fetchImpl, taskId: task.id });
    if (taskShowsMeaningfulProgress(task, latestTask)) {
      return {
        ...result,
        summary: result.summary ?? `Completed setup verification ${task.identifier} through AgentRail.`,
      };
    }

    return {
      status: "failed",
      exitCode: result.exitCode,
      summary: "AgentRail consumed the setup verification handoff but task state did not progress.",
    };
  }

  if (!handoff.commitSha && !worktreeHasChanges({ worktreePath, task })) {
    const latestTask = await getTaskDetail({ baseUrl, apiKey, fetchImpl, taskId: task.id });
    if (taskNoLongerRequiresRunnerWork(task, latestTask)) {
      return {
        ...result,
        summary: result.summary ?? `No repository changes were needed for ${task.identifier}; task state changed while the runner was active.`,
      };
    }
  }

  const commitSha = handoff.commitSha ?? commitManagedRunnerChanges({ worktreePath, task, handoff });
  await publishBranch({
    repoPath: repo.path,
    worktreePath,
    branchName,
    commitSha,
  });

  const pullRequest = {
    head: branchName,
    base: repo.defaultBranch ?? "main",
    title: task.title,
    body: handoff.summary,
    headSha: commitSha,
    ...(handoff.pullRequest ?? {}),
  };
  await submitTask({
    baseUrl,
    apiKey,
    fetchImpl,
    taskId: task.id,
    payload: {
      summary: handoff.summary,
      checks: handoff.checks,
      artifacts: handoff.artifacts,
      notes: `Submitted by AgentRail run ${runId}. Handoff: ${path.relative(runDir, handoffPath)}`,
      pullRequest,
    },
    idempotencyKey: `agent-run:${runId}:submit`,
  });

  const latestTask = await getTaskDetail({ baseUrl, apiKey, fetchImpl, taskId: task.id });
  if (taskShowsMeaningfulProgress(task, latestTask)) {
    return {
      ...result,
      summary: result.summary ?? `Submitted ${task.identifier} through AgentRail.`,
    };
  }

  return {
    status: "failed",
    exitCode: result.exitCode,
    summary: "AgentRail consumed the handoff but task state did not progress to a submitted or reviewable state.",
  };
}

async function consumeLocalRunReports({
  reportPath,
  runId,
  runStore,
}: {
  reportPath: string;
  runId: string;
  runStore: AgentRunStore;
}): Promise<void> {
  const content = await readOptionalTextFile(reportPath);
  if (!content.trim()) return;

  for (const [index, rawLine] of content.split(/\r?\n/u).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Runner report file ${reportPath} contains invalid JSON on line ${index + 1}: ${message}`);
    }
    const report = validateLocalRunReport(parsed, runId, index + 1);
    const updated = runStore.reportRun(runId, report);
    if (!updated) {
      throw new Error(`Agent run ${runId} disappeared while consuming local reports.`);
    }
  }
}

async function readOptionalTextFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) {
      return "";
    }
    throw error;
  }
}

function validateLocalRunReport(
  value: unknown,
  expectedRunId: string,
  lineNumber: number,
): AgentRunReportInput {
  if (!isRecord(value)) {
    throw new Error(`Runner report line ${lineNumber} must be a JSON object.`);
  }
  if (value.version !== 1) {
    throw new Error(`Runner report line ${lineNumber} version must be 1.`);
  }
  if (value.runId !== expectedRunId) {
    throw new Error(`Runner report line ${lineNumber} runId must be ${expectedRunId}.`);
  }
  const status = value.status;
  if (status !== "progress" && status !== "blocked" && status !== "completed") {
    throw new Error(`Runner report line ${lineNumber} status must be progress, blocked, or completed.`);
  }
  const summary = requiredReportString(value.summary, lineNumber, "summary");
  const blockedMetadata = status === "blocked"
    ? {
      reason: requiredReportString(value.reason, lineNumber, "reason"),
      actionRequired: requiredReportString(value.actionRequired, lineNumber, "actionRequired"),
      resumeInstructions: requiredReportString(value.resumeInstructions, lineNumber, "resumeInstructions"),
    }
    : null;
  const handoff = value.handoff;
  let normalizedHandoff: Record<string, unknown> | null | undefined;
  if (handoff === undefined) {
    normalizedHandoff = undefined;
  } else if (handoff === null) {
    normalizedHandoff = null;
  } else if (isRecord(handoff)) {
    normalizedHandoff = handoff;
  } else {
    throw new Error(`Runner report line ${lineNumber} handoff must be an object or null.`);
  }
  const report: AgentRunReportInput = status === "blocked"
    ? {
      status,
      summary,
      reason: blockedMetadata.reason,
      actionRequired: blockedMetadata.actionRequired,
      resumeInstructions: blockedMetadata.resumeInstructions,
      ...(normalizedHandoff !== undefined ? { handoff: normalizedHandoff } : {}),
    }
    : {
      status,
      summary,
      ...(normalizedHandoff !== undefined ? { handoff: normalizedHandoff } : {}),
    };
  return report;
}

function requiredReportString(value: unknown, lineNumber: number, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Runner report line ${lineNumber} field \`${fieldName}\` must be a non-empty string.`);
  }
  return value;
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code;
}

async function readRunnerHandoff({
  handoffPath,
  worktreePath,
  reportedHandoff,
}: {
  handoffPath: string;
  worktreePath: string;
  reportedHandoff: Record<string, unknown> | null;
}): Promise<RunnerHandoff> {
  if (reportedHandoff) {
    return await validateRunnerHandoff(reportedHandoff, worktreePath);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(handoffPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Runner did not write a valid result file at ${handoffPath}: ${message}`);
  }
  return await validateRunnerHandoff(parsed, worktreePath);
}

async function readOptionalBlockedRunnerHandoff({
  handoffPath,
  worktreePath,
}: {
  handoffPath: string;
  worktreePath: string;
}): Promise<Extract<RunnerHandoff, { target: "user" }> | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(handoffPath, "utf8")) as unknown;
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) {
      return null;
    }
    throw error;
  }
  if (!isRecord(parsed) || (parsed.status !== "blocked" && parsed.target !== "user")) {
    return null;
  }
  const handoff = await validateRunnerHandoff(parsed, worktreePath);
  return handoff.target === "user" ? handoff : null;
}

async function validateRunnerHandoff(value: unknown, worktreePath: string): Promise<RunnerHandoff> {
  if (!isRecord(value)) {
    throw new Error("Runner handoff must be a JSON object.");
  }
  if (value.version !== 1) {
    throw new Error("Runner handoff version must be 1.");
  }
  if (value.status === "completed") {
    if (typeof value.summary !== "string" || value.summary.trim().length === 0) {
      throw new Error("Runner did not write a valid result file: completed result summary must be a non-empty string.");
    }
    const commitSha = optionalString(value.commitSha, "commitSha");
    if (commitSha) {
      await assertCommitReachable(worktreePath, commitSha);
    }
    return {
      version: 1,
      target: "agentrail",
      summary: value.summary,
      commitSha: commitSha ?? null,
      checks: Array.isArray(value.checks) ? value.checks : [],
      artifacts: Array.isArray(value.artifacts) ? value.artifacts : [],
      pullRequest: isRecord(value.pullRequest) ? value.pullRequest : null,
    };
  }
  if (value.status === "blocked") {
    if (!isRecord(value.blocker)) {
      throw new Error("Runner handoff field `blocker` must be an object.");
    }
    return {
      version: 1,
      target: "user",
      summary: requiredString(value.summary, "summary"),
      reason: requiredString(value.blocker.reason, "blocker.reason"),
      actionRequired: requiredString(value.blocker.actionRequired, "blocker.actionRequired"),
      resumeInstructions: requiredString(value.blocker.resumeInstructions, "blocker.resumeInstructions"),
    };
  }
  if (value.target === "user") {
    return {
      version: 1,
      target: "user",
      summary: requiredString(value.summary, "summary"),
      reason: requiredString(value.reason, "reason"),
      actionRequired: requiredString(value.actionRequired, "actionRequired"),
      resumeInstructions: requiredString(value.resumeInstructions, "resumeInstructions"),
    };
  }
  if (value.target === "agentrail") {
    const commitSha = optionalString(value.commitSha, "commitSha");
    if (commitSha) {
      await assertCommitReachable(worktreePath, commitSha);
    }
    return {
      version: 1,
      target: "agentrail",
      summary: requiredString(value.summary, "summary"),
      commitSha: commitSha ?? null,
      checks: Array.isArray(value.checks) ? value.checks : [],
      artifacts: Array.isArray(value.artifacts) ? value.artifacts : [],
      pullRequest: isRecord(value.pullRequest) ? value.pullRequest : null,
    };
  }
  throw new Error("Runner handoff target must be `agentrail` or `user`.");
}

function requiredString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Runner handoff field \`${fieldName}\` must be a non-empty string.`);
  }
  return value;
}

function optionalString(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`Runner handoff field \`${fieldName}\` must be a string when provided.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function assertCommitReachable(worktreePath: string, commitSha: string): Promise<void> {
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn("git", ["-C", worktreePath, "merge-base", "--is-ancestor", commitSha, "HEAD"], {
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (exitCode !== 0) {
    throw new Error(`Runner handoff commit ${commitSha} is not reachable from the task worktree HEAD.`);
  }
}

function commitManagedRunnerChanges({
  worktreePath,
  task,
  handoff,
}: {
  worktreePath: string;
  task: TaskDetail;
  handoff: Extract<RunnerHandoff, { target: "agentrail" }>;
}): string {
  const status = runGitCommand(
    ["-C", worktreePath, "status", "--porcelain", "--untracked-files=normal"],
    `Failed to inspect worktree changes for ${task.identifier}.`,
  );
  if (status.trim().length === 0) {
    throw new Error(`Runner handoff for ${task.identifier} did not provide a commitSha and left no worktree changes to commit.`);
  }

  runGitCommand(["-C", worktreePath, "add", "-A"], `Failed to stage runner changes for ${task.identifier}.`);
  const stagedFiles = runGitCommand(
    ["-C", worktreePath, "diff", "--cached", "--name-only"],
    `Failed to inspect staged changes for ${task.identifier}.`,
  );
  if (stagedFiles.trim().length === 0) {
    throw new Error(`Runner handoff for ${task.identifier} did not provide a commitSha and produced no staged changes.`);
  }

  runGitCommand(["-C", worktreePath, "commit", "-m", buildManagedRunnerCommitMessage(task, handoff)], `Failed to commit runner changes for ${task.identifier}.`);
  return runGitCommand(["-C", worktreePath, "rev-parse", "HEAD"], `Failed to resolve committed runner changes for ${task.identifier}.`).trim();
}

function buildManagedRunnerCommitMessage(task: TaskDetail, handoff: Extract<RunnerHandoff, { target: "agentrail" }>): string {
  const source = task.title || handoff.summary || task.identifier;
  const firstLine = source.replace(/\s+/gu, " ").trim() || task.identifier;
  return `agentrail: ${firstLine}`.slice(0, 120);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function taskShowsMeaningfulProgress(initialTask: TaskDetail, latestTask: TaskDetail): boolean {
  if (latestTask.status === "in_review" || latestTask.status === "done" || latestTask.status === "cancelled") {
    return true;
  }
  if (latestTask.submissionId || latestTask.prUrl || typeof latestTask.prNumber === "number") {
    return true;
  }
  if (latestTask.availableActions.some((action) => ["ship", "view_ci_status", "view_review_feedback"].includes(action))) {
    return true;
  }
  return latestTask.status !== initialTask.status && latestTask.status !== "in_progress";
}

function taskNoLongerRequiresRunnerWork(initialTask: TaskDetail, latestTask: TaskDetail): boolean {
  if (!(initialTask.status === "in_review" && hasRetryWorkAction(initialTask.availableActions))) {
    return false;
  }
  if (latestTask.status !== "in_review") {
    return true;
  }
  return !hasRetryWorkAction(latestTask.availableActions);
}

function worktreeHasChanges({
  worktreePath,
  task,
}: {
  worktreePath: string;
  task: TaskDetail;
}): boolean {
  const status = runGitCommand(
    ["-C", worktreePath, "status", "--porcelain", "--untracked-files=normal"],
    `Failed to inspect worktree changes for ${task.identifier}.`,
  );
  return status.trim().length > 0;
}

async function buildRunnableTaskPlan({
  baseUrl,
  apiKey,
  fetchImpl,
  agentId,
  runStore,
  limit,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  agentId: string;
  runStore: AgentRunStore;
  limit: number;
}): Promise<ManagedRunQueuePlan> {
  const [inProgress, todo, inReview, blocked] = await Promise.all([
    listAllMyTasksByStatus({ baseUrl, apiKey, fetchImpl, status: "in_progress" }),
    listAllMyTasksByStatus({ baseUrl, apiKey, fetchImpl, status: "todo" }),
    listAllMyTasksByStatus({ baseUrl, apiKey, fetchImpl, status: "in_review" }),
    listAllMyTasksByStatus({ baseUrl, apiKey, fetchImpl, status: "blocked" }),
  ]);
  const activeTaskIds = new Set(
    runStore
      .listRuns({ agentId })
      .filter((run) => run.status === "starting" || run.status === "running")
      .map((run) => run.taskId),
  );
  return buildManagedRunQueuePlan({
    tasks: [...inProgress, ...todo, ...inReview, ...blocked],
    activeTaskIds,
    limit,
  });
}

function buildQueueVisibilitySummary({
  plan,
  capacity,
  activeRuns,
  openSlots,
}: {
  plan: ManagedRunQueuePlan;
  capacity: number;
  activeRuns: number;
  openSlots: number;
}) {
  return {
    capacity,
    activeRuns,
    openSlots,
    total: plan.summary.total,
    runnable: plan.summary.runnable,
    selected: plan.summary.selected,
    alreadyRunning: plan.summary.alreadyRunning,
    blocked: plan.summary.blocked,
    waitingExternal: plan.summary.waitingExternal,
    terminal: plan.summary.terminal,
    topWaitingReason: topWaitingReason(plan.entries),
  };
}

function findLatestTaskUserAction(runStore: AgentRunStore, taskId: string): AgentRunUserAction | null {
  const run = runStore.listRuns()
    .find((entry) => entry.taskId === taskId && entry.userAction);
  return run?.userAction ?? null;
}

function topWaitingReason(entries: ManagedRunQueueEntry[]): string | null {
  return entries.find((entry) =>
    entry.state === "blocked"
    || entry.state === "waiting_external"
    || entry.state === "already_running"
  )?.reason ?? null;
}

function hasRetryWorkAction(availableActions: string[]): boolean {
  return availableActions.includes("fix") || availableActions.includes("submit");
}

async function waitForTaskEvent({
  baseUrl,
  apiKey,
  fetchImpl,
  timeoutMs,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  timeoutMs: number;
}): Promise<void> {
  const url = new URL("task-events/stream", `${baseUrl}/`);
  url.searchParams.set("eventTypes", "task.updated,task.ci_failed,task.ci_recovered,task.review_changes_requested,task.awaiting_user");
  url.searchParams.set("heartbeatSeconds", "15");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: "text/event-stream",
        authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(text.trim().length > 0
        ? `Task event stream failed with HTTP ${response.status}: ${text.slice(0, 200).trim()}`
        : `Task event stream failed with HTTP ${response.status}.`);
    }
    if (!response.body) {
      throw new Error("Task event stream did not include a readable response body.");
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let separatorIndex = buffer.indexOf("\n\n");
      while (separatorIndex !== -1) {
        const frame = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        if (sseFrameHasData(frame)) {
          return;
        }
        separatorIndex = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    if (isAbortError(error)) {
      return;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    await reader?.cancel().catch(() => undefined);
  }
}

function sseFrameHasData(frame: string): boolean {
  return frame.split(/\r?\n/u).some((line) => line.startsWith("data:"));
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function listMyTasks({
  baseUrl,
  apiKey,
  fetchImpl,
  status,
  cursor,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  status: string;
  cursor?: string | null;
}): Promise<JsonEnvelope<TaskSummary[]>> {
  const params = new URLSearchParams({
    status,
    limit: "100",
  });
  if (cursor) {
    params.set("cursor", cursor);
  }
  return await fetchJson<JsonEnvelope<TaskSummary[]>>({
    baseUrl,
    route: `/tasks/mine?${params.toString()}`,
    apiKey,
    fetchImpl,
  });
}

async function listAllMyTasksByStatus({
  baseUrl,
  apiKey,
  fetchImpl,
  status,
  maxTasks = 500,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  status: string;
  maxTasks?: number;
}): Promise<TaskSummary[]> {
  const tasks: TaskSummary[] = [];
  let cursor: string | null = null;
  do {
    const response = await listMyTasks({ baseUrl, apiKey, fetchImpl, status, cursor });
    tasks.push(...(response.data ?? []));
    cursor = response.page?.hasMore === true ? response.page.nextCursor ?? null : null;
  } while (cursor && tasks.length < maxTasks);
  return tasks.slice(0, maxTasks);
}

async function getTaskDetail({
  baseUrl,
  apiKey,
  fetchImpl,
  taskId,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  taskId: string;
}): Promise<TaskDetail> {
  const response = await fetchJson<JsonEnvelope<TaskDetail>>({
    baseUrl,
    route: `/tasks/${taskId}`,
    apiKey,
    fetchImpl,
  });
  return response.data;
}

async function startTask({
  baseUrl,
  apiKey,
  fetchImpl,
  taskId,
  idempotencyKey,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  taskId: string;
  idempotencyKey: string;
}): Promise<TaskDetail> {
  const response = await fetchJson<JsonEnvelope<TaskDetail>>({
    baseUrl,
    route: `/tasks/${taskId}/start`,
    apiKey,
    fetchImpl,
    method: "POST",
    body: {},
    idempotencyKey,
  });
  return response.data;
}

function buildStartTaskIdempotencyKey(taskId: string): string {
  return `agent-run-start:${taskId}:${crypto.randomBytes(8).toString("hex")}`;
}

async function submitTask({
  baseUrl,
  apiKey,
  fetchImpl,
  taskId,
  payload,
  idempotencyKey,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  taskId: string;
  payload: unknown;
  idempotencyKey: string;
}): Promise<unknown> {
  return await fetchJson<JsonEnvelope<unknown>>({
    baseUrl,
    route: `/tasks/${taskId}/submit`,
    apiKey,
    fetchImpl,
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

interface BlockedReportMetadata {
  reason: string;
  actionRequired: string;
  resumeInstructions: string;
}

function resolveReportResultFile(
  flags: AgentReportFlags,
  status: AgentRunReportStatus,
  envValues: AgentEnvValues,
): string | undefined {
  if (flags.resultFile) {
    return flags.resultFile;
  }
  if (flags.handoffFile) {
    return flags.handoffFile;
  }
  if (status === "completed") {
    return envValues.AGENTRAIL_RESULT_PATH ?? envValues.AGENTRAIL_HANDOFF_PATH;
  }
  return undefined;
}

function resolveReportSummary(flags: AgentReportFlags, handoff: unknown | undefined): string | null {
  const flagSummary = flags.summary?.trim();
  if (flagSummary) {
    return flagSummary;
  }
  if (isRecord(handoff) && typeof handoff.summary === "string" && handoff.summary.trim().length > 0) {
    return handoff.summary.trim();
  }
  return null;
}

function resolveBlockedReportMetadata(
  flags: AgentReportFlags,
  handoff: unknown | undefined,
  stderr: Writer,
): BlockedReportMetadata | false {
  const missing = [
    ["--reason", flags.reason],
    ["--action-required", flags.actionRequired],
    ["--resume-instructions", flags.resumeInstructions],
  ].filter(([, value]) => typeof value !== "string" || value.trim().length === 0).map(([flag]) => flag);
  if (missing.length === 0) {
    return {
      reason: flags.reason!.trim(),
      actionRequired: flags.actionRequired!.trim(),
      resumeInstructions: flags.resumeInstructions!.trim(),
    };
  }

  const fileMetadata = blockedMetadataFromReportFile(handoff);
  if (fileMetadata) {
    return fileMetadata;
  }

  stderr.write(`agentrail agent report --status blocked requires ${missing.join(", ")} or a blocked --result-file.\n`);
  return false;
}

function blockedMetadataFromReportFile(handoff: unknown | undefined): BlockedReportMetadata | null {
  if (!isRecord(handoff)) {
    return null;
  }
  if (handoff.status === "blocked" && isRecord(handoff.blocker)) {
    const reason = optionalReportString(handoff.blocker.reason);
    const actionRequired = optionalReportString(handoff.blocker.actionRequired);
    const resumeInstructions = optionalReportString(handoff.blocker.resumeInstructions);
    return reason && actionRequired && resumeInstructions
      ? { reason, actionRequired, resumeInstructions }
      : null;
  }
  if (handoff.target === "user") {
    const reason = optionalReportString(handoff.reason);
    const actionRequired = optionalReportString(handoff.actionRequired);
    const resumeInstructions = optionalReportString(handoff.resumeInstructions);
    return reason && actionRequired && resumeInstructions
      ? { reason, actionRequired, resumeInstructions }
      : null;
  }
  return null;
}

function optionalReportString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function validateReportFileMatchesStatus(value: unknown, status: AgentRunReportStatus): void {
  if (!isRecord(value)) {
    throw new Error("Result file must be a JSON object.");
  }
  const resultStatus = typeof value.status === "string" ? value.status : null;
  if (resultStatus && resultStatus !== status) {
    throw new Error(`Result file status must match report status ${status}.`);
  }
  if (!resultStatus && value.target === "user" && status !== "blocked") {
    throw new Error(`Legacy user handoff files can only be reported with status blocked.`);
  }
  if (!resultStatus && value.target === "agentrail" && status !== "completed") {
    throw new Error(`Legacy AgentRail handoff files can only be reported with status completed.`);
  }
  if (resultStatus === "completed" && optionalReportString(value.summary) === null) {
    throw new Error("Completed result file summary must be a non-empty string.");
  }
  if (resultStatus === "blocked") {
    if (optionalReportString(value.summary) === null) {
      throw new Error("Blocked result file summary must be a non-empty string.");
    }
    if (!blockedMetadataFromReportFile(value)) {
      throw new Error("Blocked result file must include blocker.reason, blocker.actionRequired, and blocker.resumeInstructions.");
    }
  }
}

function blockedMetadataFromRun(run: AgentRunRecord, summary: string): BlockedReportMetadata {
  if (run.userAction) {
    return {
      reason: run.userAction.reason,
      actionRequired: run.userAction.actionRequired,
      resumeInstructions: run.userAction.resumeInstructions,
    };
  }
  throw new Error(`Blocked report for run ${run.runId} is missing structured user-action metadata: ${summary}`);
}

async function blockTaskAwaitingUser({
  baseUrl,
  apiKey,
  fetchImpl,
  taskId,
  runId,
  agentId,
  blocker,
  idempotencyKey,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  taskId: string;
  runId: string;
  agentId: string;
  blocker: BlockedReportMetadata;
  idempotencyKey?: string;
}): Promise<unknown> {
  return await fetchJson<JsonEnvelope<unknown>>({
    baseUrl,
    route: `/tasks/${taskId}/blocker`,
    apiKey,
    fetchImpl,
    method: "POST",
    body: {
      sourceRunId: runId,
      sourceAgentId: agentId,
      reason: blocker.reason,
      actionRequired: blocker.actionRequired,
      resumeInstructions: blocker.resumeInstructions,
    },
    idempotencyKey: idempotencyKey ?? `agent-run-blocker:${runId}`,
  });
}

async function fetchJson<T>({
  baseUrl,
  route,
  apiKey,
  fetchImpl,
  method = "GET",
  body,
  idempotencyKey,
}: {
  baseUrl: string;
  route: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}): Promise<T> {
  const response = await fetchImpl(new URL(route.replace(/^\//u, ""), `${baseUrl}/`), {
    method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiKey}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const shouldParseJson = Boolean(text) && (response.ok || contentType.includes("application/json"));
  let json: unknown = null;
  if (shouldParseJson) {
    try {
      json = JSON.parse(text);
    } catch (error) {
      if (response.ok) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Invalid JSON response from ${route}: ${message}`);
      }
    }
  }
  if (!response.ok) {
    const message = isRecord(json) && isRecord(json.error) && typeof json.error.message === "string"
      ? json.error.message
      : text.trim().length > 0
        ? `HTTP ${response.status} ${response.statusText}: ${text.slice(0, 200).trim()}`
        : `HTTP ${response.status} ${response.statusText}`.trim();
    throw new Error(message);
  }
  if (json === null) {
    throw new Error(`Empty response from ${route}.`);
  }
  return json as T;
}

function createAgentRunStore(homePath: string, setupConfig: SetupConfigLike | null): AgentRunStore {
  const relativePath = setupConfig?.persistence?.agentRunStorePath ?? "stores/agent-runs.json";
  return new AgentRunStore({
    storagePath: path.resolve(homePath, relativePath),
  });
}

function parseRunnerTimeoutMs(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) {
    return DEFAULT_RUNNER_TIMEOUT_MS;
  }
  const seconds = Number.parseInt(value, 10);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_RUNNER_TIMEOUT_MS;
  }
  return seconds * 1000;
}

function resolveRepoForAgent({
  cwd,
  setupConfig,
  repoAllowlist,
}: {
  cwd: string;
  setupConfig: SetupConfigLike | null;
  repoAllowlist: string[];
}): ConnectedRepo {
  const repos = setupConfig?.repos ?? [];
  for (const slug of repoAllowlist) {
    const match = repos.find((repo) => repo.slug === slug);
    if (match) {
      return match;
    }
  }
  return primaryRepoFromConfig(setupConfig) ?? {
    path: cwd,
    slug: repoAllowlist[0] ?? "local/repo",
    defaultBranch: "main",
  };
}

function renderManagedAgentRecipe(): string {
  return [
    "# AgentRail Managed Agent Instructions",
    "",
    "This file is generated for one AgentRail-managed run.",
    "AgentRail owns task assignment, lifecycle state, provider status, pull request creation, shipping, and rollback.",
    "Your job is limited to repository work inside the provided git worktree and reporting the result.",
    "",
    "## Required Flow",
    "",
    "1. Work only inside the provided git worktree for this task.",
    "2. Use only run-scoped AgentRail commands from the child process: `agentrail run current`, `agentrail run actions`, and `agentrail agent report`.",
    "3. Do not hand-roll AgentRail API calls, query broad task lifecycle endpoints, push branches, create pull requests, ship, or roll back directly.",
    "4. Report meaningful progress with `agentrail agent report --status progress --summary \"short update\"`.",
    "5. Run the smallest relevant validation before reporting completion.",
    "6. Leave completed worktree changes in place for AgentRail to commit; do not run `git add`, `git commit`, `git push`, or create a pull request directly.",
    "7. Write the structured result JSON file at `$AGENTRAIL_RESULT_PATH` before exiting.",
    "8. Report completion with `agentrail agent report --status completed --result-file \"$AGENTRAIL_RESULT_PATH\"`.",
    "9. If blocked, write a blocked result file and report it with `agentrail agent report --status blocked --result-file \"$AGENTRAIL_RESULT_PATH\"`.",
    "",
    "## Run-Scoped AgentRail Commands",
    "",
    "- `agentrail run current` re-reads only this run's assigned task and current action.",
    "- `agentrail run actions` shows only the allowed next AgentRail actions for this run.",
    "- `agentrail agent report` reports progress, blockers, or completion for this run.",
    "",
    "## Result File Contract",
    "",
    "- Completed: `{\"version\":1,\"status\":\"completed\",\"summary\":\"what changed\",\"checks\":[],\"artifacts\":[]}`.",
    "- Blocked: `{\"version\":1,\"status\":\"blocked\",\"summary\":\"what is blocked\",\"blocker\":{\"reason\":\"short reason\",\"actionRequired\":\"what the user must do\",\"resumeInstructions\":\"how to continue after the user acts\"}}`.",
    "- `AGENTRAIL_HANDOFF_PATH`, `--handoff-file`, and legacy target-based handoff JSON are still accepted for compatibility, but new managed runs should use `AGENTRAIL_RESULT_PATH`.",
    "- Do not edit `AGENTS.md`, `CLAUDE.md`, `.agentrail/*`, or other instruction files unless the task explicitly asks for that change.",
    "- Do not expose secrets in logs, prompts, commits, or final summaries.",
    "",
  ].join("\n");
}

function buildPrompt({
  task,
  repo,
  recipePath,
  branchName,
  handoffPath,
  contextPath,
  ciStatus,
  reviewFeedback,
  resumeContext,
}: {
  task: TaskDetail;
  repo: ConnectedRepo;
  recipePath: string;
  branchName: string;
  handoffPath: string;
  contextPath: string;
  ciStatus: CiStatusForPrompt | null;
  reviewFeedback: ReviewFeedbackForPrompt | null;
  resumeContext: AgentRunUserAction | null;
}): string {
  return [
    `You are working on AgentRail task ${task.identifier}.`,
    ``,
    `Repo: ${repo.slug}`,
    `Branch: ${branchName}`,
    `Task ID: ${task.id}`,
    `Title: ${task.title}`,
    `Status: ${task.status}`,
    task.reviewOutcome ? `Review outcome: ${task.reviewOutcome}` : "",
    `Recipe file: ${recipePath}`,
    `Result file: ${handoffPath}`,
    `Run context file: ${contextPath}`,
    `Available AgentRail actions: ${task.availableActions.join(", ") || "none"}`,
    ``,
    `Goal: ${task.context?.goal ?? task.description ?? task.title}`,
    task.description ? `Description:\n${task.description}` : "",
    Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length > 0
      ? `Acceptance criteria:\n${task.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
      : "",
    formatResumeContextForPrompt(resumeContext),
    formatCiStatusForPrompt(ciStatus),
    formatReviewFeedbackForPrompt(reviewFeedback),
    ``,
    `Use the recipe file as your standing instructions.`,
    `Work only inside the provided git worktree.`,
    `Do not edit AGENTS.md, CLAUDE.md, AgentRail recipe files, or other instruction/config files unless the task explicitly requires it.`,
    `AgentRail commands available to you: agentrail run current, agentrail run actions, and agentrail agent report.`,
    `Use agentrail run current or agentrail run actions only if you need to re-read this run's assignment or allowed next actions.`,
    `Do not hand-roll AgentRail API calls, run git add, run git commit, push branches, or create pull requests directly; use the run-scoped AgentRail commands instead.`,
    `Report meaningful progress with: agentrail agent report --status progress --summary "short update".`,
    `If blocked by missing credentials, provider access, sandbox limits, or validation failures, write a blocked result file and report it with: agentrail agent report --status blocked --result-file "$AGENTRAIL_RESULT_PATH".`,
    `When the work is ready, leave the validated worktree changes in place and write the completed result JSON file at the result path; AgentRail will commit and publish the changes.`,
    `After writing the result file, report completion with: agentrail agent report --status completed --result-file "$AGENTRAIL_RESULT_PATH".`,
    `Completed result shape: {"version":1,"status":"completed","summary":"...","checks":[],"artifacts":[]}.`,
    `Blocked result shape: {"version":1,"status":"blocked","summary":"...","blocker":{"reason":"...","actionRequired":"...","resumeInstructions":"..."}}.`,
    `Do not expose secrets in output.`,
  ].filter(Boolean).join("\n");
}

function formatResumeContextForPrompt(resumeContext: AgentRunUserAction | null): string {
  if (!resumeContext) {
    return "";
  }
  return [
    "Resume context from previous blocker:",
    `- Previous blocker reason: ${truncateForPrompt(resumeContext.reason, 300)}`,
    `- User action that was needed: ${truncateForPrompt(resumeContext.actionRequired, 500)}`,
    `- Resume instructions: ${truncateForPrompt(resumeContext.resumeInstructions, 500)}`,
    "- The task is runnable again, so assume the user completed the required action and continue from the resume instructions.",
  ].join("\n");
}

async function fetchCiStatusForPrompt({
  baseUrl,
  apiKey,
  fetchImpl,
  task,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  task: TaskDetail;
}): Promise<CiStatusForPrompt | null> {
  const failedCi = task.ci?.overallStatus === "failed";
  if (!failedCi || !task.availableActions.includes("view_ci_status")) {
    return null;
  }
  try {
    const response = await fetchJson<CiStatusForPrompt>({
      baseUrl,
      route: `/tasks/${encodeURIComponent(task.id)}/ci-status`,
      apiKey,
      fetchImpl,
    });
    return response;
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function fetchReviewFeedbackForPrompt({
  baseUrl,
  apiKey,
  fetchImpl,
  task,
}: {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof globalThis.fetch;
  task: TaskDetail;
}): Promise<ReviewFeedbackForPrompt | null> {
  const shouldFetch = task.availableActions.includes("view_review_feedback")
    || task.availableActions.includes("fix")
    || task.reviewOutcome === "changes_requested"
    || task.reviewOutcome === "review_required";
  if (!shouldFetch) {
    return null;
  }
  try {
    const response = await fetchJson<{ data?: ReviewFeedbackForPrompt }>({
      baseUrl,
      route: `/tasks/${encodeURIComponent(task.id)}/review-feedback`,
      apiKey,
      fetchImpl,
    });
    return response.data ?? null;
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatCiStatusForPrompt(ciStatus: CiStatusForPrompt | null): string {
  if (!ciStatus) {
    return "";
  }
  if (ciStatus.error) {
    return `CI status:\n- Unable to load CI status: ${truncateForPrompt(ciStatus.error, 300)}`;
  }
  const data = ciStatus.data;
  if (!data) {
    return "";
  }
  const lines = ["CI status:"];
  if (data.provider) {
    lines.push(`- Provider: ${data.provider}`);
  }
  if (data.overallStatus) {
    lines.push(`- Status: ${data.overallStatus}`);
  }
  if (data.headSha) {
    lines.push(`- Commit: ${data.headSha}`);
  }
  if (data.updatedAt) {
    lines.push(`- Updated at: ${data.updatedAt}`);
  }
  const summary = formatCiSummary(data.summary);
  if (summary) {
    lines.push(`- Summary: ${summary}`);
  }

  const failedChecks = Array.isArray(data.checks)
    ? data.checks
      .filter((check) => check.status === "failed" || (typeof check.failureCount === "number" && check.failureCount > 0))
      .slice(0, 5)
    : [];
  if (failedChecks.length > 0) {
    lines.push("Failed checks:");
    for (const check of failedChecks) {
      const workflow = check.workflow ? ` / ${check.workflow}` : "";
      const failureCount = typeof check.failureCount === "number" && check.failureCount > 0
        ? ` (${check.failureCount} failure${check.failureCount === 1 ? "" : "s"})`
        : "";
      lines.push(`- ${check.name ?? "unknown check"}${workflow}: ${check.status ?? "failed"}${failureCount}`);
    }
  }

  const failures = Array.isArray(data.failureSummaries) ? data.failureSummaries.slice(0, 5) : [];
  if (failures.length > 0) {
    lines.push("Failure summaries:");
    for (const failure of failures) {
      const location = failure.file
        ? ` (${failure.file}${typeof failure.line === "number" ? `:${failure.line}` : ""})`
        : "";
      const label = [failure.checkName, failure.workflow].filter(Boolean).join(" / ") || "CI failure";
      const testName = failure.testName ? `${truncateForPrompt(failure.testName, 180)}: ` : "";
      const message = truncateForPrompt(failure.message ?? "", 500);
      lines.push(`- ${label}: ${testName}${message}${location}`.trim());
    }
  }

  const flakyHints = Array.isArray(data.flakyHints) ? data.flakyHints.slice(0, 3) : [];
  if (flakyHints.length > 0) {
    lines.push("Flaky hints:");
    for (const hint of flakyHints) {
      const confidence = hint.confidence ? ` [${hint.confidence}]` : "";
      const checkName = hint.checkName ?? "unknown check";
      const reason = truncateForPrompt(hint.reason ?? "", 300);
      if (reason) {
        lines.push(`- ${checkName}${confidence}: ${reason}`);
      }
    }
  }

  const truncatedFields = Array.isArray(ciStatus.meta?.truncatedFields) ? ciStatus.meta.truncatedFields : [];
  if (truncatedFields.length > 0) {
    lines.push(`- Truncated fields: ${truncatedFields.join(", ")}`);
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

function formatCiSummary(summary: CiStatusForPrompt["data"] extends infer Data
  ? Data extends { summary?: infer Summary }
    ? Summary
    : never
  : never): string {
  if (!summary || typeof summary !== "object") {
    return "";
  }
  const orderedKeys = ["total", "passed", "failed", "running", "queued", "cancelled", "skipped"] as const;
  return orderedKeys
    .map((key) => {
      const value = (summary as Record<string, unknown>)[key];
      return typeof value === "number" ? `${key}=${value}` : "";
    })
    .filter(Boolean)
    .join(", ");
}

function formatReviewFeedbackForPrompt(reviewFeedback: ReviewFeedbackForPrompt | null): string {
  if (!reviewFeedback) {
    return "";
  }
  if (reviewFeedback.error) {
    return `Review feedback:\n- Unable to load review feedback: ${truncateForPrompt(reviewFeedback.error, 300)}`;
  }
  const lines = ["Review feedback:"];
  const decision = reviewFeedback.latestDecision;
  if (decision) {
    lines.push(`- Outcome: ${decision.outcome ?? "unknown"}`);
    if (decision.reviewer?.id) {
      lines.push(`- Reviewer: ${decision.reviewer.id}`);
    }
    if (decision.createdAt) {
      lines.push(`- Submitted at: ${decision.createdAt}`);
    }
    if (decision.summary) {
      lines.push(`- Summary: ${truncateForPrompt(decision.summary, 600)}`);
    }
  }
  const comments = Array.isArray(reviewFeedback.comments) ? reviewFeedback.comments.slice(0, 5) : [];
  if (comments.length > 0) {
    lines.push("Comments:");
    for (const comment of comments) {
      const location = comment.file
        ? ` (${comment.file}${typeof comment.line === "number" ? `:${comment.line}` : ""})`
        : "";
      const severity = comment.severity ? `[${comment.severity}] ` : "";
      const body = truncateForPrompt(comment.body ?? comment.suggestedAction ?? "", 600);
      if (body) {
        lines.push(`- ${severity}${body}${location}`);
      }
    }
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

function truncateForPrompt(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length > maxLength
    ? `${normalized.slice(0, Math.max(0, maxLength - 3))}...`
    : normalized;
}

function buildBranchName(agentId: string, taskId: string): string {
  const sanitizedAgentId = agentId.replace(/[^A-Za-z0-9/_-]+/gu, "_");
  const sanitizedTaskId = taskId.replace(/[^A-Za-z0-9/_-]+/gu, "_");
  return `agentrail/${sanitizedAgentId}/${sanitizedTaskId}`;
}

async function defaultPublishBranch({ worktreePath, branchName, commitSha }: PublishBranchParams): Promise<void> {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn("git", ["-C", worktreePath, "push", "origin", `${commitSha}:refs/heads/${branchName}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk) => {
      stderrChunks.push(Buffer.from(chunk));
    });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (exitCode !== 0) {
    const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
    const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
    throw new Error(stderr || stdout || `Failed to push ${branchName}.`);
  }
}

export async function defaultPrepareWorktree({ repoPath, worktreePath, branchName, baseBranch }: PrepareWorktreeParams): Promise<void> {
  await mkdir(path.dirname(worktreePath), { recursive: true });
  runGitCommand(["clone", "--no-local", "--no-hardlinks", repoPath, worktreePath], `Failed to clone ${repoPath} into ${worktreePath}.`);
  const remoteUrl = readOptionalGitOutput(repoPath, ["remote", "get-url", "origin"]);
  if (remoteUrl) {
    runGitCommand(["-C", worktreePath, "remote", "set-url", "origin", remoteUrl], `Failed to set origin for ${worktreePath}.`);
  }
  copyOptionalGitConfig(repoPath, worktreePath, "user.email");
  copyOptionalGitConfig(repoPath, worktreePath, "user.name");
  const startRef = fetchRemoteBranchIfPresent(worktreePath, branchName)
    ?? (baseBranch ? fetchRemoteBranchIfPresent(worktreePath, baseBranch) : null)
    ?? "HEAD";
  runGitCommand(["-C", worktreePath, "checkout", "-B", branchName, startRef], `Failed to create branch ${branchName} in ${worktreePath}.`);
}

function fetchRemoteBranchIfPresent(worktreePath: string, branchName: string): string | null {
  const remoteRef = `refs/remotes/origin/${branchName}`;
  const result = spawnSync("git", ["-C", worktreePath, "fetch", "--no-tags", "origin", `${branchName}:${remoteRef}`], {
    encoding: "utf8",
  });
  return result.status === 0 ? remoteRef : null;
}

function copyOptionalGitConfig(sourceRepoPath: string, worktreePath: string, key: string): void {
  const value = readOptionalGitOutput(sourceRepoPath, ["config", "--get", key]);
  if (!value) return;
  runGitCommand(["-C", worktreePath, "config", key, value], `Failed to copy git config ${key} into ${worktreePath}.`);
}

function readOptionalGitOutput(repoPath: string, args: string[]): string | null {
  const result = spawnSync("git", ["-C", repoPath, ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    return null;
  }
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

function runGitCommand(args: string[], failureMessage: string): string {
  const result = spawnSync("git", args, {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr?.trim() || result.stdout?.trim() || failureMessage);
  }
  return result.stdout;
}

async function defaultLaunchRunner(params: LaunchRunnerParams): Promise<LaunchRunnerResult> {
  if (params.runner === "cursor" && params.executable === "cursor-agent" && params.manualContinuationAllowed && !commandExists("cursor-agent")) {
    if (!commandExists("cursor")) {
      return {
        status: "failed",
        exitCode: null,
        summary: "Cursor CLI is not installed; install cursor-agent or cursor to continue this task.",
      };
    }
    const child = spawn("cursor", [params.worktreePath], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // The run is already marked waiting for manual continuation; avoid an unhandled child error.
    });
    child.unref();
    return {
      status: "awaiting_user",
      exitCode: null,
      summary: "Opened Cursor for manual continuation.",
    };
  }

  return await runChildProcess({
    executable: params.executable,
    args: params.args,
    prompt: params.prompt,
    cwd: params.worktreePath,
    logPath: params.logPath,
    timeoutMs: params.timeoutMs,
    env: params.env,
  });
}

function commandExists(command: string): boolean {
  const executable = process.platform === "win32" ? "where" : "which";
  return spawnSync(executable, [command], { stdio: "ignore" }).status === 0;
}

async function runChildProcess({
  executable,
  args,
  prompt,
  cwd,
  logPath,
  timeoutMs,
  env,
}: {
  executable: string;
  args: string[];
  prompt: string;
  cwd: string;
  logPath: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<LaunchRunnerResult> {
  await mkdir(path.dirname(logPath), { recursive: true });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  return await new Promise<LaunchRunnerResult>((resolve, reject) => {
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;
    const child = spawn(executable, args, {
      cwd,
      env,
      stdio: "pipe",
    });
    const cleanup = () => {
      settled = true;
      clearTimeout(timeout);
      if (killTimer) {
        clearTimeout(killTimer);
      }
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, RUNNER_KILL_GRACE_MS);
    }, timeoutMs ?? DEFAULT_RUNNER_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk) => {
      stderrChunks.push(Buffer.from(chunk));
    });
    child.stdin.on("error", (error) => {
      if (isNodeErrorWithCode(error, "EPIPE")) {
        stderrChunks.push(Buffer.from(`[agentrail] runner stdin closed before the prompt was fully written: ${error.message}\n`));
        return;
      }
      if (settled) {
        return;
      }
      cleanup();
      reject(error);
    });
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      cleanup();
      const summary = timedOut
        ? "Runner timed out."
        : code === 0
          ? "Runner completed successfully."
          : `Runner exited with code ${code}.`;
      writeFile(logPath, Buffer.concat([
        Buffer.from("## stdout\n"),
        Buffer.concat(stdoutChunks),
        Buffer.from("\n## stderr\n"),
        Buffer.concat(stderrChunks),
        Buffer.from(`\n## runner\n${summary}\n`),
      ]))
        .then(() => {
          resolve({
            status: timedOut ? "failed" : code === 0 ? "succeeded" : "failed",
            exitCode: timedOut ? null : code,
            summary,
          });
        })
        .catch(reject);
    });
    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch (error) {
      if (!isNodeErrorWithCode(error, "EPIPE")) {
        cleanup();
        reject(error);
      }
    }
  });
}

async function writeRunMarkdown({
  homePath,
  run,
}: {
  homePath: string;
  run: AgentRunRecord;
}): Promise<void> {
  const notePath = path.join(homePath, "notes", "runs", `${run.runId}.md`);
  await mkdir(path.dirname(notePath), { recursive: true });
  const lines = [
    `# ${run.runId}`,
    ``,
    `- Agent: ${run.agentId}`,
    `- Runner: ${run.runner}`,
    `- Task: ${run.taskIdentifier}`,
    `- Status: ${run.status}`,
    `- Worktree: ${run.worktreePath}`,
    `- Branch: ${run.branchName ?? "detached"}`,
    `- Created: ${run.createdAt}`,
    `- Started: ${run.startedAt ?? "not started"}`,
    `- Finished: ${run.finishedAt ?? "not finished"}`,
    `- Exit code: ${run.exitCode ?? "n/a"}`,
    run.summary ? `- Summary: ${run.summary}` : null,
    run.handoffPath ? `- Handoff: ${run.handoffPath}` : null,
  ].filter(Boolean);
  await writeFile(notePath, `${lines.join("\n")}\n`, "utf8");
}

async function readAgentEnvFile({
  cwd,
  homePath,
  explicitEnvFile,
  agentId,
}: {
  cwd: string;
  homePath: string;
  explicitEnvFile?: string;
  agentId?: string;
}): Promise<{ path: string | null; values: AgentEnvValues }> {
  const candidates = [
    explicitEnvFile ? path.resolve(cwd, explicitEnvFile) : null,
    agentId ? managedAgentEnvPathForHome(homePath, agentId) : null,
    currentAgentEnvPathForHome(homePath),
  ].filter((value): value is string => Boolean(value));

  for (const filePath of candidates) {
    try {
      const content = await readFile(filePath, "utf8");
      return {
        path: filePath,
        values: parseSimpleEnv(content) as AgentEnvValues,
      };
    } catch (error) {
      if (!isNodeErrorWithCode(error, "ENOENT")) {
        throw error;
      }
      continue;
    }
  }

  return { path: null, values: {} };
}

function parseAgentRunArgs(argv: string[]): AgentRunFlags {
  const flags: AgentRunFlags = {
    pollIntervalSeconds: DEFAULT_POLL_INTERVAL_SECONDS,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--help":
        flags.help = true;
        break;
      case "--env-file":
        flags.envFile = nextValue(argv, ++index, arg);
        break;
      case "--agent-id":
        flags.agentId = nextValue(argv, ++index, arg);
        break;
      case "--once":
        flags.once = true;
        break;
      case "--poll-interval":
        flags.pollIntervalSeconds = parsePositiveInteger(nextValue(argv, ++index, arg), arg);
        break;
      case "--max-runs":
        flags.maxRuns = parsePositiveInteger(nextValue(argv, ++index, arg), arg);
        break;
      case "--worktree-root":
        flags.worktreeRoot = nextValue(argv, ++index, arg);
        break;
      case "--json":
        flags.json = true;
        break;
      default:
        throw new Error(`Unknown flag "${arg}".`);
    }
  }
  return flags;
}

function parseAgentStatusArgs(argv: string[]): AgentStatusFlags {
  const flags: AgentStatusFlags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--help":
        flags.help = true;
        break;
      case "--agent-id":
        flags.agentId = nextValue(argv, ++index, arg);
        break;
      case "--json":
        flags.json = true;
        break;
      default:
        throw new Error(`Unknown flag "${arg}".`);
    }
  }
  return flags;
}

function parseAgentReportArgs(argv: string[]): AgentReportFlags {
  const flags: AgentReportFlags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--help":
        flags.help = true;
        break;
      case "--run-id":
        flags.runId = nextValue(argv, ++index, arg);
        break;
      case "--status": {
        const value = nextValue(argv, ++index, arg);
        if (value !== "progress" && value !== "blocked" && value !== "completed") {
          throw new Error("--status must be progress, blocked, or completed.");
        }
        flags.status = value;
        break;
      }
      case "--summary":
        flags.summary = nextValue(argv, ++index, arg);
        break;
      case "--reason":
        flags.reason = nextValue(argv, ++index, arg);
        break;
      case "--action-required":
        flags.actionRequired = nextValue(argv, ++index, arg);
        break;
      case "--resume-instructions":
        flags.resumeInstructions = nextValue(argv, ++index, arg);
        break;
      case "--result-file":
        flags.resultFile = nextValue(argv, ++index, arg);
        break;
      case "--handoff-file":
        flags.handoffFile = nextValue(argv, ++index, arg);
        break;
      case "--json":
        flags.json = true;
        break;
      default:
        throw new Error(`Unknown flag "${arg}".`);
    }
  }
  return flags;
}

function parseCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function normalizeOptionalModel(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer.`);
  }
  return parsed;
}

function nextValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function writeRunSummary(output: Writer, json: boolean | undefined, body: Record<string, unknown>) {
  if (json) {
    output.write(`${JSON.stringify(body)}\n`);
    return;
  }
  if (body.status === "idle") {
    output.write(`No runnable tasks: ${String(body.reason)}.\n`);
    return;
  }
  if (body.status === "failed" && body.error) {
    output.write(`Run failed for ${String(body.taskIdentifier)}: ${String(body.error)}.\n`);
    return;
  }
  if (body.status === "awaiting_user") {
    const userAction = isRecord(body.userAction) ? body.userAction : null;
    output.write(`${formatBlockedTaskUserAction({
      id: String(body.taskId),
      identifier: typeof body.taskIdentifier === "string" ? body.taskIdentifier : null,
      blocker: userAction
        ? {
          kind: "awaiting_user",
          sourceRunId: typeof body.runId === "string" ? body.runId : "unknown",
          sourceAgentId: typeof userAction.sourceAgentId === "string" ? userAction.sourceAgentId : "unknown",
          reason: typeof userAction.reason === "string" ? userAction.reason : "user_action_required",
          actionRequired: typeof userAction.actionRequired === "string" ? userAction.actionRequired : "Complete the requested user action.",
          resumeInstructions: typeof userAction.resumeInstructions === "string" ? userAction.resumeInstructions : "Resume the task after the user action is complete.",
          createdAt: typeof userAction.createdAt === "string" ? userAction.createdAt : new Date(0).toISOString(),
        }
        : null,
    })}\n`);
    return;
  }
  output.write(`Run ${String(body.runId)} ${String(body.status)} for ${String(body.taskIdentifier)} in ${String(body.worktreePath)}.\n`);
}

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim();
  const hasScheme = /^https?:\/\//iu.test(trimmed);
  const candidate = hasScheme ? trimmed : `http://${trimmed}`;
  const parsed = new URL(candidate);
  if (!hasScheme && !isLocalImplicitHttpHost(parsed.hostname)) {
    throw new Error("AgentRail base URL must include http:// or https:// for non-local hosts.");
  }
  return parsed.toString().replace(/\/+$/u, "");
}

function isLocalImplicitHttpHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "::1" || host === "0.0.0.0" || host.startsWith("127.") || host.endsWith(".local");
}

function sameServerBaseUrl(left: string, right: string): boolean {
  return normalizeBaseUrl(left) === normalizeBaseUrl(right);
}

function isTemporaryLocalRunnerConfig(config: SetupConfigLike | null): config is SetupConfig {
  if (!config || typeof config !== "object") {
    return false;
  }
  const candidate = config as Partial<SetupConfig>;
  return candidate.persistence?.kind === "file"
    && typeof candidate.server?.baseUrl === "string"
    && candidate.server.baseUrl.length > 0;
}

function renderAgentRunUsage(): string {
  return [
    "Usage:",
    "  agentrail agent run [flags]",
    "",
    "Flags:",
    "  --env-file <path>",
    "  --agent-id <agt_...>",
    "  --once",
    "  --poll-interval <seconds>",
    "  --max-runs <n>",
    "  --worktree-root <path>",
    "  --json",
    "",
  ].join("\n");
}

function renderAgentStatusUsage(): string {
  return [
    "Usage:",
    "  agentrail agent status [flags]",
    "",
    "Flags:",
    "  --agent-id <agt_...>",
    "  --json",
    "",
  ].join("\n");
}

function renderAgentReportUsage(): string {
  return [
    "Usage:",
    "  agentrail agent report --status <progress|blocked|completed> --summary <text> [flags]",
    "",
    "Flags:",
    "  --run-id <run_...>        Defaults to AGENTRAIL_RUN_ID.",
    "  --reason <text>           Required with --status blocked.",
    "  --action-required <text>  Required with --status blocked.",
    "  --resume-instructions <text>",
    "                            Required with --status blocked.",
    "  --result-file <path>      Include a managed result JSON payload.",
    "  --handoff-file <path>     Legacy alias for --result-file.",
    "  --json",
    "",
  ].join("\n");
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
