import test from "node:test";
import assert from "node:assert/strict";

import { ProviderCursorStore } from "../src/provider-cursor-store.ts";
import { AgentTaskQueue } from "../src/agent-task-queue.ts";
import {
  buildRuntime,
  fetchAllGitHubIssues,
  fetchAllLinearIssues,
  isCircleCiProjectionCandidate,
  isGitHubActionsCiProjectionCandidate,
  parseNextLink,
  pollGitHubIssues,
  projectReviewStates,
} from "../src/server-runtime.ts";
import { TaskEventStore } from "../src/task-event-store.ts";

const now = () => new Date("2026-05-06T15:00:00.000Z");

function createTelemetryRecorder() {
  const events: Array<{ event: string; properties: Record<string, unknown> | undefined }> = [];
  return {
    events,
    telemetry: {
      async capture(event: string, properties?: Record<string, unknown>) {
        events.push({ event, properties });
      },
    },
  };
}

test("buildRuntime starts without live provider configuration", () => {
  const runtime = buildRuntime({
    githubToken: null,
    circleciToken: null,
    now,
    eventStore: new TaskEventStore({ now }),
    publicBaseUrl: "http://127.0.0.1:3000",
  });

  assert.ok(runtime.taskLifecycleStore);
  assert.ok(runtime.routingControlPlane);
  assert.equal(runtime.ciStatusAdapter, null);
  assert.equal(runtime.reviewFeedbackAdapter, null);
  assert.equal(runtime.rollbackAdapter, null);
  assert.ok(runtime.intakeAdapter);
  assert.ok(runtime.linearIntakeAdapter);
  assert.ok(!("receiveWebhook" in runtime.linearIntakeAdapter));
  assert.equal(runtime.linearWebhookAdapter, null);
  assert.equal(runtime.deliveryController, null);
});

test("buildRuntime threads telemetry into routing and issue intake adapters", async () => {
  const telemetry = createTelemetryRecorder();
  const runtime = buildRuntime({
    githubToken: null,
    circleciToken: null,
    now,
    eventStore: new TaskEventStore({ now }),
    publicBaseUrl: "http://127.0.0.1:3000",
    telemetry: telemetry.telemetry as any,
  });
  runtime.routingControlPlane.replaceAgentProfile("agt_runtime", {
    displayName: "Runtime Agent",
    role: "engineer",
    status: "active",
    capabilityTags: ["runtime"],
    ownershipTags: ["runtime"],
    repoAllowlist: ["oxnw/agentrail", "agentrail/ENG"],
    maxConcurrentTasks: 5,
    sourceRef: "runtime-telemetry-test",
    changeReason: "Seed runtime telemetry routing profile.",
  }, "agt_router");
  runtime.routingControlPlane.replaceRuleSet({
    sourceRef: "runtime-telemetry-test",
    changeReason: "Seed runtime telemetry routing rules.",
    rules: [
      {
        id: "rule_runtime",
        name: "Runtime telemetry rule",
        enabled: true,
        priority: 10,
        conditions: {
          labelsAny: ["event-wake", "integration"],
        },
        target: { type: "agent", id: "agt_runtime" },
        confidence: 0.98,
        explanation: "Route runtime telemetry test issues to the runtime agent.",
      },
    ],
    classifier: {
      enabled: false,
      provider: "internal-router",
      confidenceThreshold: 0.82,
      maxCandidates: 3,
      fallbackTriageQueueId: "triage_engineering",
    },
  }, "agt_router", "runtime_telemetry_rules");

  const github = await runtime.intakeAdapter.ingest({
    issueNumber: 501,
    issueUrl: "https://github.com/oxnw/agentrail/issues/501",
    issueTitle: "Private GitHub issue text",
    body: "Sensitive GitHub issue body",
    labels: ["event-wake"],
    state: "open",
    repository: { owner: "oxnw", repo: "agentrail" },
  }, "runtime-github-telemetry");
  const linear = await runtime.linearIntakeAdapter.ingest({
    id: "lin_runtime_501",
    identifier: "ENG-501",
    url: "https://linear.app/agentrail/issue/ENG-501/runtime",
    title: "Private Linear issue text",
    description: "Sensitive Linear issue body",
    state: { id: "state_backlog", name: "Backlog", type: "backlog" },
    team: { id: "team_01", key: "ENG", name: "Engineering" },
    labels: { nodes: [{ name: "integration" }] },
    workspace: { id: "workspace_01", urlKey: "agentrail" },
  }, "runtime-linear-telemetry");

  assert.equal(github.outcome, "created");
  assert.equal(linear.outcome, "created");
  assert.deepEqual(telemetry.events, [
    {
      event: "task_routed",
      properties: { provider: "github", routingMode: "rules_only", outcome: "assigned" },
    },
    {
      event: "task_assigned",
      properties: {
        provider: "github",
        routingMode: "rules_only",
        outcome: "assigned",
        assignmentSource: "deterministic_rule",
      },
    },
    {
      event: "task_imported",
      properties: { provider: "github", outcome: "created" },
    },
    {
      event: "task_routed",
      properties: { provider: "linear", routingMode: "rules_only", outcome: "assigned" },
    },
    {
      event: "task_assigned",
      properties: {
        provider: "linear",
        routingMode: "rules_only",
        outcome: "assigned",
        assignmentSource: "deterministic_rule",
      },
    },
    {
      event: "task_imported",
      properties: { provider: "linear", outcome: "created" },
    },
  ]);
  const serialized = JSON.stringify(telemetry.events);
  assert.doesNotMatch(serialized, /agt_runtime/u);
  assert.doesNotMatch(serialized, /Private (?:GitHub|Linear) issue text/u);
  assert.doesNotMatch(serialized, /Sensitive (?:GitHub|Linear) issue body/u);
  assert.doesNotMatch(serialized, /oxnw\/agentrail/u);
  assert.doesNotMatch(serialized, /ENG-501/u);
  assert.doesNotMatch(serialized, /lin_runtime_501/u);
});

test("CI projection candidates exclude terminal shipped tasks and split CircleCI from GitHub Actions", () => {
  const taskQueue = new AgentTaskQueue({ now });
  const circleCiTask = taskQueue.createTask({
    identifier: "github:oxnw/agentrail-e2e-sandbox:issues/101",
    title: "CircleCI task",
    description: "Submitted CircleCI task",
    status: "in_review",
    assignee: { id: "agt_codex", name: "Codex" },
    assigneeAgentId: "agt_codex",
    availableActions: ["view_ci_status", "view_review_feedback"],
    latestSubmissionId: "ghpr_102",
    submissions: [{
      id: "ghpr_102",
      summary: "Submitted fix",
      artifacts: [],
      checks: [],
      notes: null,
      submittedAt: "2026-05-19T17:09:32.849Z",
      prUrl: "https://github.com/oxnw/agentrail-e2e-sandbox/pull/102",
      prNumber: 102,
      branch: "agentrail/agt_codex/tsk_circleci",
      baseBranch: "main",
      headSha: "circle-head-sha",
    }],
    source: {
      provider: "github",
      owner: "oxnw",
      repo: "agentrail-e2e-sandbox",
      issueNumber: 101,
      pullNumber: 102,
      branch: "agentrail/agt_codex/tsk_circleci",
      headSha: "circle-head-sha",
      ciProvider: "circleci",
      projectSlug: "circleci/PquHykoWvRFZ8YUqRFv8Ae/NMPTTkVpcJUhKtTusWTrj1",
    },
  });
  const githubActionsTask = taskQueue.createTask({
    identifier: "github:oxnw/agentrail-e2e-sandbox:issues/102",
    title: "GitHub Actions task",
    description: "Submitted GitHub Actions task",
    status: "in_review",
    assignee: { id: "agt_codex", name: "Codex" },
    assigneeAgentId: "agt_codex",
    availableActions: ["view_ci_status", "view_review_feedback"],
    latestSubmissionId: "ghpr_103",
    source: {
      provider: "github",
      owner: "oxnw",
      repo: "agentrail-e2e-sandbox",
      issueNumber: 102,
      pullNumber: 103,
      branch: "agentrail/agt_codex/tsk_github_actions",
      headSha: "actions-head-sha",
      ciProvider: "github_actions",
    },
  });
  const shippedTask = taskQueue.createTask({
    identifier: "github:oxnw/agentrail-e2e-sandbox:issues/103",
    title: "Shipped task",
    description: "Already shipped task",
    status: "done",
    assignee: { id: "agt_codex", name: "Codex" },
    assigneeAgentId: "agt_codex",
    availableActions: ["rollback"],
    latestSubmissionId: "ghpr_104",
    source: {
      provider: "github",
      owner: "oxnw",
      repo: "agentrail-e2e-sandbox",
      issueNumber: 103,
      pullNumber: 104,
      branch: "agentrail/agt_codex/tsk_shipped",
      headSha: "shipped-head-sha",
      ciProvider: "circleci",
      projectSlug: "circleci/PquHykoWvRFZ8YUqRFv8Ae/NMPTTkVpcJUhKtTusWTrj1",
    },
  });

  assert.equal(isCircleCiProjectionCandidate(circleCiTask), true);
  assert.equal(isGitHubActionsCiProjectionCandidate(circleCiTask), false);
  assert.equal(isGitHubActionsCiProjectionCandidate(githubActionsTask), true);
  assert.equal(isCircleCiProjectionCandidate(githubActionsTask), false);
  assert.equal(isCircleCiProjectionCandidate(shippedTask), false);
  assert.equal(isGitHubActionsCiProjectionCandidate(shippedTask), false);
});

test("buildRuntime submit adapter calls GitHub API, not AgentRail public base URL", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL, options?: RequestInit) => {
    const href = String(url);
    calls.push(href);
    assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
    if (href.includes("/pulls?state=all")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.includes("/pulls?state=open")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail/pulls") {
      return new Response(JSON.stringify({
        number: 17,
        html_url: "https://github.com/oxnw/agentrail/pull/17",
        head: { ref: "benchmark/fix", sha: "abc123" },
        base: { ref: "main" },
        created_at: "2026-05-11T22:30:00Z",
      }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  }) as typeof globalThis.fetch;

  try {
    const runtime = buildRuntime({
      githubToken: "ghs_test",
      githubMode: "real",
      circleciToken: null,
      now,
      eventStore: new TaskEventStore({ now }),
      publicBaseUrl: "http://127.0.0.1:3144",
    });
    const task = runtime.taskLifecycleStore.createTask({
      identifier: "github:oxnw/agentrail:issues/15",
      title: "Benchmark issue",
      assignee: { id: "agt_test", name: "Test Agent" },
      assigneeAgentId: "agt_test",
      status: "in_progress",
      availableActions: ["submit"],
      source: {
        provider: "github",
        owner: "oxnw",
        repo: "agentrail",
        issueNumber: 15,
        baseBranch: "main",
      },
    });

    const response = await runtime.taskLifecycleStore.submitTask(task.id, {
      summary: "Submit benchmark issue",
      pullRequest: {
        head: "benchmark/fix",
        base: "main",
      },
    }, "runtime-submit-github-base");

    assert.equal((response as any).data.prUrl, "https://github.com/oxnw/agentrail/pull/17");
    assert.ok(calls.length > 0);
    assert.ok(calls.every((href) => href.startsWith("https://api.github.com/")), calls.join("\n"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildRuntime submits Linear-backed tasks against the configured connected GitHub repo", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL, options?: RequestInit) => {
    const href = String(url);
    calls.push(href);
    assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
    if (href.includes("/pulls?state=all")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.includes("/pulls?state=open")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail-e2e-sandbox/pulls") {
      return new Response(JSON.stringify({
        number: 74,
        html_url: "https://github.com/oxnw/agentrail-e2e-sandbox/pull/74",
        head: { ref: "agentrail/linear-submit", sha: "linear-head-sha" },
        base: { ref: "main" },
        created_at: "2026-05-18T15:00:00Z",
      }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  }) as typeof globalThis.fetch;

  try {
    const runtime = buildRuntime({
      githubToken: "ghs_test",
      githubMode: "real",
      circleciToken: null,
      now,
      eventStore: new TaskEventStore({ now }),
      publicBaseUrl: "http://127.0.0.1:3144",
      repos: [{
        path: "/tmp/agentrail-e2e-sandbox",
        slug: "oxnw/agentrail-e2e-sandbox",
        defaultBranch: "main",
      }],
    });
    const task = runtime.taskLifecycleStore.createTask({
      identifier: "linear:tsting:issues/TES-6",
      title: "Linear benchmark issue",
      assignee: { id: "agt_test", name: "Test Agent" },
      assigneeAgentId: "agt_test",
      status: "in_progress",
      availableActions: ["submit"],
      source: {
        provider: "linear",
        linearIssueId: "lin_issue_06",
        linearIdentifier: "TES-6",
        baseBranch: "main",
      },
    });

    const response = await runtime.taskLifecycleStore.submitTask(task.id, {
      summary: "Submit Linear issue",
      pullRequest: {
        head: "agentrail/linear-submit",
      },
    }, "runtime-submit-linear-base");

    const updated = runtime.taskLifecycleStore.getRawTask(task.id);
    assert.equal((response as any).data.prNumber, 74);
    assert.equal(updated?.source?.owner, "oxnw");
    assert.equal(updated?.source?.repo, "agentrail-e2e-sandbox");
    assert.equal(updated?.source?.ciProvider, "github_actions");
    assert.ok(calls.every((href) => href.startsWith("https://api.github.com/")), calls.join("\n"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildRuntime ship adapter merges through GitHub and records shipped task state", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ href: string; method: string }> = [];
  globalThis.fetch = (async (url: string | URL, options?: RequestInit) => {
    const href = String(url);
    const method = options?.method ?? "GET";
    calls.push({ href, method });
    assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
    if (href === "https://api.github.com/repos/oxnw/agentrail/pulls/19") {
      return new Response(JSON.stringify({
        number: 19,
        html_url: "https://github.com/oxnw/agentrail/pull/19",
        state: "open",
        merged: false,
        mergeable: true,
        mergeable_state: "clean",
        head: { ref: "agentrail/ship", sha: "head-sha-19" },
        base: { ref: "main" },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail/commits/head-sha-19/status") {
      return new Response(JSON.stringify({ state: "success" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail/pulls/19/merge") {
      assert.equal(method, "PUT");
      return new Response(JSON.stringify({ sha: "merge-sha-19", merged: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail/issues/18" && method === "PATCH") {
      return new Response(JSON.stringify({ state: "closed", html_url: "https://github.com/oxnw/agentrail/issues/18" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail/issues/18") {
      return new Response(JSON.stringify({ state: "closed", html_url: "https://github.com/oxnw/agentrail/issues/18" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  }) as typeof globalThis.fetch;

  try {
    const eventStore = new TaskEventStore({ now });
    const runtime = buildRuntime({
      githubToken: "ghs_test",
      githubMode: "real",
      circleciToken: null,
      now,
      eventStore,
      publicBaseUrl: "http://127.0.0.1:3144",
    });
    const task = runtime.taskLifecycleStore.createTask({
      identifier: "github:oxnw/agentrail:issues/18",
      title: "Ship issue",
      assignee: { id: "agt_test", name: "Test Agent" },
      assigneeAgentId: "agt_test",
      status: "in_review",
      availableActions: ["ship", "view_ci_status", "view_review_feedback"],
      ciStatus: "passed",
      source: {
        provider: "github",
        owner: "oxnw",
        repo: "agentrail",
        issueNumber: 18,
        pullNumber: 19,
        branch: "agentrail/ship",
        baseBranch: "main",
        headSha: "head-sha-19",
      },
    });

    const response = await runtime.taskLifecycleStore.shipTask(task.id, { mergeMethod: "squash" }, "runtime-ship-github-base");
    const updated = runtime.taskLifecycleStore.getRawTask(task.id);

    assert.equal((response as any).data.operationId, "ghship_19");
    assert.equal(updated?.status, "done");
    assert.deepEqual(updated?.availableActions, ["rollback"]);
    assert.equal(updated?.shipOperation?.id, "ghship_19");
    assert.equal(updated?.source?.mergedSha, "merge-sha-19");
    assert.equal(eventStore.events.at(-1)?.type, "task.shipped");
    assert.ok(calls.length > 0);
    assert.ok(calls.every(({ href }) => href.startsWith("https://api.github.com/")), calls.map(({ href }) => href).join("\n"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildRuntime syncs Linear state and PR comment after shipping a Linear-backed task", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ href: string; method: string; operation: string }> = [];
  globalThis.fetch = (async (url: string | URL, options?: RequestInit) => {
    const href = String(url);
    const method = options?.method ?? "GET";
    if (href === "https://api.github.com/repos/oxnw/agentrail-e2e-sandbox/pulls/99") {
      calls.push({ href, method, operation: "github_pr" });
      assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
      return new Response(JSON.stringify({
        number: 99,
        html_url: "https://github.com/oxnw/agentrail-e2e-sandbox/pull/99",
        state: "open",
        merged: false,
        mergeable: true,
        mergeable_state: "clean",
        head: { ref: "agentrail/linear-ship", sha: "linear-head-sha" },
        base: { ref: "main" },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail-e2e-sandbox/commits/linear-head-sha/status") {
      calls.push({ href, method, operation: "github_status" });
      assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
      return new Response(JSON.stringify({ state: "success" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail-e2e-sandbox/pulls/99/merge") {
      calls.push({ href, method, operation: "github_merge" });
      assert.equal(method, "PUT");
      assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "Bearer ghs_test");
      return new Response(JSON.stringify({ sha: "linear-merge-sha", merged: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.github.com/repos/oxnw/agentrail-e2e-sandbox/issues/undefined") {
      calls.push({ href, method, operation: "github_missing_issue" });
      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    if (href === "https://api.linear.app/graphql") {
      const body = JSON.parse(String(options?.body ?? "{}")) as { query?: string; variables?: Record<string, unknown> };
      const query = String(body.query ?? "");
      assert.equal((options?.headers as Record<string, string> | undefined)?.authorization, "lin_api_key_test");
      if (query.includes("LinearCompletedWorkflowState")) {
        calls.push({ href, method, operation: "linear_completed_state" });
        return new Response(JSON.stringify({
          data: {
            issue: {
              id: "lin_issue_57",
              team: {
                states: {
                  nodes: [
                    { id: "lin_state_todo", name: "Todo", type: "unstarted" },
                    { id: "lin_state_done", name: "Done", type: "completed" },
                  ],
                },
              },
            },
          },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (query.includes("LinearIssueUpdate")) {
        calls.push({ href, method, operation: "linear_issue_update" });
        assert.deepEqual(body.variables, {
          id: "lin_issue_57",
          input: { stateId: "lin_state_done" },
        });
        return new Response(JSON.stringify({
          data: {
            issueUpdate: {
              success: true,
              issue: {
                id: "lin_issue_57",
                state: { id: "lin_state_done", name: "Done", type: "completed" },
              },
            },
          },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (query.includes("LinearCommentCreate")) {
        calls.push({ href, method, operation: "linear_comment_create" });
        assert.match(String((body.variables?.input as any)?.body), /https:\/\/github\.com\/oxnw\/agentrail-e2e-sandbox\/pull\/99/u);
        assert.match(String((body.variables?.input as any)?.body), /linear-merge-sha/u);
        return new Response(JSON.stringify({
          data: {
            commentCreate: {
              success: true,
              comment: { id: "lin_comment_57", url: "https://linear.app/comment/57" },
            },
          },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  }) as typeof globalThis.fetch;

  try {
    const runtime = buildRuntime({
      githubToken: "ghs_test",
      githubMode: "real",
      circleciToken: null,
      linearApiKey: "lin_api_key_test",
      linearMode: "real",
      now,
      eventStore: new TaskEventStore({ now }),
      publicBaseUrl: "http://127.0.0.1:3144",
      repos: [{
        path: "/tmp/agentrail-e2e-sandbox",
        slug: "oxnw/agentrail-e2e-sandbox",
        defaultBranch: "main",
      }],
    });
    const task = runtime.taskLifecycleStore.createTask({
      identifier: "linear:tsting:issues/TES-57",
      title: "Ship Linear issue",
      assignee: { id: "agt_test", name: "Test Agent" },
      assigneeAgentId: "agt_test",
      status: "in_review",
      availableActions: ["ship", "view_ci_status", "view_review_feedback"],
      ciStatus: "passed",
      source: {
        provider: "linear",
        linearIssueId: "lin_issue_57",
        linearIdentifier: "TES-57",
        workflowStateId: "lin_state_todo",
        workflowStateName: "Todo",
        workflowStateType: "unstarted",
        owner: "oxnw",
        repo: "agentrail-e2e-sandbox",
        pullNumber: 99,
        prUrl: "https://github.com/oxnw/agentrail-e2e-sandbox/pull/99",
        branch: "agentrail/linear-ship",
        baseBranch: "main",
        headSha: "linear-head-sha",
      },
    });

    const response = await runtime.taskLifecycleStore.shipTask(task.id, { mergeMethod: "squash" }, "runtime-linear-ship");
    const updated = runtime.taskLifecycleStore.getRawTask(task.id);

    assert.equal((response as any).data.operationId, "ghship_99");
    assert.equal(updated?.status, "done");
    assert.equal(updated?.source?.mergedSha, "linear-merge-sha");
    assert.equal(updated?.source?.workflowStateId, "lin_state_done");
    assert.equal(updated?.source?.workflowStateName, "Done");
    assert.equal(updated?.source?.workflowStateType, "completed");
    assert.deepEqual(calls.map((call) => call.operation), [
      "github_pr",
      "github_status",
      "github_merge",
      "github_missing_issue",
      "linear_completed_state",
      "linear_issue_update",
      "linear_comment_create",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchAllGitHubIssues follows Link header pagination", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("page=2")) {
      return new Response(JSON.stringify([{ number: 2 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([{ number: 1 }]), {
      status: 200,
      headers: {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/oxnw/agentrail/issues?state=all&per_page=100&page=2>; rel="next"',
      },
    });
  }) as typeof globalThis.fetch;

  try {
    const issues = await fetchAllGitHubIssues({
      owner: "oxnw",
      repo: "agentrail",
      token: "github-token",
      repoSlug: "oxnw/agentrail",
    });
    assert.deepEqual(issues.map((issue) => issue.number), [1, 2]);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchAllGitHubIssues includes since while following Link header pagination", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("page=2")) {
      return new Response(JSON.stringify([{ number: 2 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([{ number: 1 }]), {
      status: 200,
      headers: {
        "content-type": "application/json",
        link: '<https://api.github.com/repos/oxnw/agentrail/issues?state=all&per_page=100&since=2026-05-14T12%3A00%3A00.000Z&page=2>; rel="next"',
      },
    });
  }) as typeof globalThis.fetch;

  try {
    const issues = await fetchAllGitHubIssues({
      owner: "oxnw",
      repo: "agentrail",
      token: "github-token",
      repoSlug: "oxnw/agentrail",
      since: "2026-05-14T12:00:00.000Z",
    });
    assert.deepEqual(issues.map((issue) => issue.number), [1, 2]);
    assert.equal(calls.length, 2);
    assert.match(calls[0], /since=2026-05-14T12%3A00%3A00\.000Z/u);
    assert.match(calls[1], /page=2/u);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pollGitHubIssues in from_now mode seeds a cursor and avoids first-run historical import", async () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  const ingestedIssues: number[] = [];
  const cursorStore = new ProviderCursorStore({
    now: () => new Date("2026-05-14T12:00:00.000Z"),
  });
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url);
    fetchCalls.push(href);
    assert.match(href, /since=2026-05-14T12%3A00%3A00\.000Z/u);
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;

  try {
    const summary = await pollGitHubIssues({
      token: "github-token",
      repo: {
        path: "/tmp/agentrail",
        slug: "oxnw/agentrail",
        defaultBranch: "main",
      },
      intakeAdapter: {
        ingest: async (issue: { issueNumber: number }) => {
          ingestedIssues.push(issue.issueNumber);
          return { outcome: "created" };
        },
      } as any,
      cursorStore,
      importMode: "from_now",
      now: () => new Date("2026-05-14T12:00:00.000Z"),
    });

    assert.equal(summary.checked, 0);
    assert.deepEqual(ingestedIssues, []);
    assert.equal(fetchCalls.length, 1);
    assert.equal(cursorStore.getCursor({ provider: "github", resource: "issues", repository: "oxnw/agentrail" }), "2026-05-14T12:00:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pollGitHubIssues in backfill mode imports first-run issues before writing a cursor", async () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  const ingestedIssues: number[] = [];
  const cursorStore = new ProviderCursorStore({
    now: () => new Date("2026-05-14T12:00:00.000Z"),
  });
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url);
    fetchCalls.push(href);
    assert.doesNotMatch(href, /[?&]since=/u);
    return new Response(JSON.stringify([{
      number: 7,
      html_url: "https://github.com/oxnw/agentrail/issues/7",
      title: "Historical issue",
      body: "",
      labels: [],
      state: "open",
      updated_at: "2026-05-10T09:00:00.000Z",
    }]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;

  try {
    const summary = await pollGitHubIssues({
      token: "github-token",
      repo: {
        path: "/tmp/agentrail",
        slug: "oxnw/agentrail",
        defaultBranch: "main",
      },
      intakeAdapter: {
        ingest: async (issue: { issueNumber: number }) => {
          ingestedIssues.push(issue.issueNumber);
          return { outcome: "created" };
        },
      } as any,
      cursorStore,
      importMode: "backfill",
      now: () => new Date("2026-05-14T12:00:00.000Z"),
    });

    assert.equal(summary.checked, 1);
    assert.deepEqual(ingestedIssues, [7]);
    assert.equal(fetchCalls.length, 1);
    assert.equal(cursorStore.getCursor({ provider: "github", resource: "issues", repository: "oxnw/agentrail" }), "2026-05-14T12:00:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pollGitHubIssues does not advance cursor when issue ingest fails", async () => {
  const originalFetch = globalThis.fetch;
  const cursorStore = new ProviderCursorStore({
    now: () => new Date("2026-05-14T12:00:00.000Z"),
  });
  cursorStore.setCursor(
    { provider: "github", resource: "issues", repository: "oxnw/agentrail" },
    "2026-05-14T11:00:00.000Z",
  );
  globalThis.fetch = (async () => new Response(JSON.stringify([{
    number: 9,
    html_url: "https://github.com/oxnw/agentrail/issues/9",
    title: "Route me",
    body: "",
    labels: [],
    state: "open",
    updated_at: "2026-05-14T12:05:00.000Z",
  }]), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof globalThis.fetch;

  try {
    const summary = await pollGitHubIssues({
      token: "github-token",
      repo: {
        path: "/tmp/agentrail",
        slug: "oxnw/agentrail",
        defaultBranch: "main",
      },
      intakeAdapter: {
        ingest: async () => {
          throw new Error("routing store unavailable");
        },
      } as any,
      cursorStore,
      importMode: "from_now",
      now: () => new Date("2026-05-14T12:00:00.000Z"),
    });

    assert.equal(summary.failed, 1);
    assert.equal(cursorStore.getCursor({ provider: "github", resource: "issues", repository: "oxnw/agentrail" }), "2026-05-14T11:00:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("projectReviewStates projects requested changes during GitHub polling", async () => {
  const eventStore = new TaskEventStore({ now });
  const taskQueue = new AgentTaskQueue({
    now,
    eventStore,
    apiBaseUrl: "http://127.0.0.1:3000",
  });
  const task = taskQueue.createTask({
    identifier: "github:oxnw/agentrail-e2e-sandbox:issues/97",
    title: "Review polling",
    description: "Exercise review feedback polling.",
    status: "in_review",
    assignee: { id: "agt_codex", name: "Codex" },
    assigneeAgentId: "agt_codex",
    availableActions: ["ship", "view_ci_status", "view_review_feedback"],
    latestSubmissionId: "ghpr_98",
    ciStatus: "passed",
    submissions: [{
      id: "ghpr_98",
      summary: "Initial fix",
      artifacts: [],
      checks: [],
      notes: null,
      submittedAt: "2026-05-19T02:18:05.520Z",
      prUrl: "https://github.com/oxnw/agentrail-e2e-sandbox/pull/98",
      prNumber: 98,
      branch: "agentrail/agt_codex/tsk_review",
      baseBranch: "main",
      headSha: "8dafdd98f4fe8629eb4569dd6d3f6036b324d588",
    }],
    source: {
      provider: "github",
      owner: "oxnw",
      repo: "agentrail-e2e-sandbox",
      issueNumber: 97,
      pullNumber: 98,
      headSha: "8dafdd98f4fe8629eb4569dd6d3f6036b324d588",
    },
  });

  const summary = await projectReviewStates({
    taskQueue,
    reviewFeedbackAdapter: {
      async getTaskReviewFeedback(taskId: string) {
        assert.equal(taskId, task.id);
        return {
          data: {
            latestDecision: {
              outcome: "changes_requested",
              reviewer: { id: "oxnw", role: "owner" },
              createdAt: "2026-05-19T02:19:56Z",
              headSha: "8dafdd98f4fe8629eb4569dd6d3f6036b324d588",
              summary: "Please add the follow-up alias.",
            },
          },
        };
      },
    },
    filter: (candidate) => candidate.id === task.id,
    scope: "active GitHub-backed pull requests",
  });

  const updated = taskQueue.getRawTask(task.id);
  assert.equal(summary.checked, 1);
  assert.equal(summary.updated, 1);
  assert.equal(updated?.reviewOutcome, "changes_requested");
  assert.deepEqual(updated?.availableActions, ["fix", "view_ci_status", "view_review_feedback"]);
  assert.equal(eventStore.events.at(-1)?.type, "task.review_changes_requested");
  assert.equal(eventStore.events.at(-1)?.data.affectedAgentId, "agt_codex");
});

test("fetchAllLinearIssues follows pageInfo pagination", async () => {
  const originalFetch = globalThis.fetch;
  const cursors: Array<string | null> = [];
  globalThis.fetch = (async (_url: string | URL, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    cursors.push(body.variables.after ?? null);
    if (body.variables.after === "cursor-1") {
      return new Response(JSON.stringify({
        data: {
          issues: {
            nodes: [{ id: "lin_issue_2", identifier: "ENG-2" }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      data: {
        issues: {
          nodes: [{ id: "lin_issue_1", identifier: "ENG-1" }],
          pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
        },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;

  try {
    const issues = await fetchAllLinearIssues("linear-token");
    assert.deepEqual(issues.map((issue) => issue.identifier), ["ENG-1", "ENG-2"]);
    assert.deepEqual(cursors, [null, "cursor-1"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("parseNextLink extracts the next page URL", () => {
  assert.equal(
    parseNextLink('<https://example.com/page/2>; rel="next", <https://example.com/page/5>; rel="last"'),
    "https://example.com/page/2",
  );
  assert.equal(parseNextLink(null), null);
  assert.equal(parseNextLink('<https://example.com/page/5>; rel="last"'), null);
  assert.equal(parseNextLink(""), null);
  assert.equal(parseNextLink('https://example.com/page/2; rel="next"'), null);
});
