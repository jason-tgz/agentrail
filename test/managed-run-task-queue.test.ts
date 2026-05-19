import assert from "node:assert/strict";
import test from "node:test";

import { buildManagedRunQueuePlan, type ManagedRunQueueTask } from "../src/managed-run-task-queue.ts";

function task(overrides: Partial<ManagedRunQueueTask> & { id: string }): ManagedRunQueueTask {
  return {
    id: overrides.id,
    identifier: overrides.identifier ?? `AGEA-${overrides.id}`,
    title: overrides.title ?? overrides.id,
    status: overrides.status ?? "todo",
    priority: overrides.priority ?? "medium",
    dueAt: overrides.dueAt ?? null,
    updatedAt: overrides.updatedAt ?? "2026-05-09T11:00:00.000Z",
    availableActions: overrides.availableActions ?? ["start"],
    blocker: overrides.blocker ?? null,
  };
}

test("buildManagedRunQueuePlan orders runnable lanes deterministically", () => {
  const plan = buildManagedRunQueuePlan({
    tasks: [
      task({ id: "tsk_new", status: "todo", priority: "critical", updatedAt: "2026-05-09T11:04:00.000Z", availableActions: ["start"] }),
      task({ id: "tsk_fix", status: "in_review", priority: "low", updatedAt: "2026-05-09T11:03:00.000Z", availableActions: ["fix", "view_ci_status"] }),
      task({ id: "tsk_resume", status: "in_progress", priority: "medium", updatedAt: "2026-05-09T11:02:00.000Z", availableActions: ["submit"] }),
    ],
    activeTaskIds: new Set(),
    limit: 3,
  });

  assert.deepEqual(plan.selectedTasks.map((entry) => entry.task.id), ["tsk_resume", "tsk_fix", "tsk_new"]);
  assert.deepEqual(plan.selectedTasks.map((entry) => entry.lane), ["resume_in_progress", "retry_after_feedback", "start_new"]);
});

test("buildManagedRunQueuePlan orders priority before due date and age inside a lane", () => {
  const plan = buildManagedRunQueuePlan({
    tasks: [
      task({ id: "tsk_medium_old", status: "todo", priority: "medium", dueAt: "2026-05-12T00:00:00.000Z", updatedAt: "2026-05-09T10:00:00.000Z" }),
      task({ id: "tsk_high_later", status: "todo", priority: "high", dueAt: "2026-05-20T00:00:00.000Z", updatedAt: "2026-05-09T10:01:00.000Z" }),
      task({ id: "tsk_medium_due", status: "todo", priority: "medium", dueAt: "2026-05-10T00:00:00.000Z", updatedAt: "2026-05-09T10:02:00.000Z" }),
      task({ id: "tsk_medium_due_same", status: "todo", priority: "medium", dueAt: "2026-05-10T00:00:00.000Z", updatedAt: "2026-05-09T09:59:00.000Z" }),
    ],
    activeTaskIds: new Set(),
    limit: 4,
  });

  assert.deepEqual(plan.selectedTasks.map((entry) => entry.task.id), [
    "tsk_high_later",
    "tsk_medium_due_same",
    "tsk_medium_due",
    "tsk_medium_old",
  ]);
});

test("buildManagedRunQueuePlan excludes tasks that already have active runs", () => {
  const plan = buildManagedRunQueuePlan({
    tasks: [
      task({ id: "tsk_running", status: "todo", availableActions: ["start"] }),
      task({ id: "tsk_ready", status: "todo", availableActions: ["start"] }),
    ],
    activeTaskIds: new Set(["tsk_running"]),
    limit: 5,
  });

  assert.deepEqual(plan.selectedTasks.map((entry) => entry.task.id), ["tsk_ready"]);
  assert.equal(plan.entries.find((entry) => entry.task.id === "tsk_running")?.state, "already_running");
});

test("buildManagedRunQueuePlan only selects setup verification when no normal task is runnable", () => {
  const setup = task({ id: "tsk_setup", identifier: "LOCAL-SETUP-agt_runner", status: "todo", availableActions: ["start"] });
  const normal = task({ id: "tsk_normal", identifier: "github:oxnw/agentrail:issues/64", status: "todo", availableActions: ["start"] });

  assert.deepEqual(buildManagedRunQueuePlan({
    tasks: [setup, normal],
    activeTaskIds: new Set(),
    limit: 5,
  }).selectedTasks.map((entry) => entry.task.id), ["tsk_normal"]);

  assert.deepEqual(buildManagedRunQueuePlan({
    tasks: [setup],
    activeTaskIds: new Set(),
    limit: 5,
  }).selectedTasks.map((entry) => entry.task.id), ["tsk_setup"]);
});

test("buildManagedRunQueuePlan reports non-runnable task states", () => {
  const plan = buildManagedRunQueuePlan({
    tasks: [
      task({ id: "tsk_blocked", status: "blocked", availableActions: ["resolve_blocker"] }),
      task({ id: "tsk_watch", status: "in_review", availableActions: ["view_ci_status", "view_review_feedback"] }),
      task({ id: "tsk_done", status: "done", availableActions: ["rollback"] }),
    ],
    activeTaskIds: new Set(),
    limit: 5,
  });

  assert.deepEqual(plan.selectedTasks, []);
  assert.equal(plan.summary.blocked, 1);
  assert.equal(plan.summary.waitingExternal, 1);
  assert.equal(plan.summary.terminal, 1);
});
