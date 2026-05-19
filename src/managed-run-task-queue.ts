import type { TaskBlocker, TaskPriority, TaskStatus, TaskSummary } from "./task-store.ts";

export type ManagedRunQueueLane =
  | "resume_in_progress"
  | "retry_after_feedback"
  | "start_new"
  | "setup_verification";

export type ManagedRunQueueState =
  | "runnable"
  | "already_running"
  | "blocked"
  | "waiting_external"
  | "terminal";

export interface ManagedRunQueueTask {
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

export interface ManagedRunQueueEntry {
  task: ManagedRunQueueTask;
  lane: ManagedRunQueueLane | null;
  state: ManagedRunQueueState;
  reason: string;
}

export interface ManagedRunQueuePlan {
  entries: ManagedRunQueueEntry[];
  selectedTasks: Array<ManagedRunQueueEntry & { lane: ManagedRunQueueLane; state: "runnable" }>;
  summary: {
    total: number;
    runnable: number;
    selected: number;
    alreadyRunning: number;
    blocked: number;
    waitingExternal: number;
    terminal: number;
  };
}

export function buildManagedRunQueuePlan({
  tasks,
  activeTaskIds,
  limit,
}: {
  tasks: Array<ManagedRunQueueTask | TaskSummary>;
  activeTaskIds: Set<string>;
  limit: number;
}): ManagedRunQueuePlan {
  const entries = tasks.map((task) => classifyManagedRunQueueTask(task, activeTaskIds));
  const normalRunnable = entries
    .filter((entry): entry is ManagedRunQueueEntry & { lane: Exclude<ManagedRunQueueLane, "setup_verification">; state: "runnable" } =>
      entry.state === "runnable" && entry.lane !== null && entry.lane !== "setup_verification");
  const setupRunnable = entries
    .filter((entry): entry is ManagedRunQueueEntry & { lane: "setup_verification"; state: "runnable" } =>
      entry.state === "runnable" && entry.lane === "setup_verification");
  const runnable = normalRunnable.length > 0 ? normalRunnable : setupRunnable;
  const selectedTasks = [...runnable]
    .sort(compareQueueEntries)
    .slice(0, Math.max(0, limit));

  return {
    entries,
    selectedTasks,
    summary: {
      total: entries.length,
      runnable: runnable.length,
      selected: selectedTasks.length,
      alreadyRunning: entries.filter((entry) => entry.state === "already_running").length,
      blocked: entries.filter((entry) => entry.state === "blocked").length,
      waitingExternal: entries.filter((entry) => entry.state === "waiting_external").length,
      terminal: entries.filter((entry) => entry.state === "terminal").length,
    },
  };
}

function classifyManagedRunQueueTask(
  task: ManagedRunQueueTask | TaskSummary,
  activeTaskIds: Set<string>,
): ManagedRunQueueEntry {
  if (activeTaskIds.has(task.id)) {
    return {
      task,
      lane: null,
      state: "already_running",
      reason: "Task already has an active managed run for this agent.",
    };
  }
  if (task.status === "done" || task.status === "cancelled") {
    return {
      task,
      lane: null,
      state: "terminal",
      reason: "Task is terminal.",
    };
  }
  if (task.status === "blocked" || task.availableActions.includes("resolve_blocker")) {
    return {
      task,
      lane: null,
      state: "blocked",
      reason: "Task is blocked awaiting user action.",
    };
  }
  if (isSetupVerificationTask(task.identifier)) {
    if (task.status === "in_progress" || task.availableActions.includes("start") || hasRetryWorkAction(task.availableActions)) {
      return {
        task,
        lane: "setup_verification",
        state: "runnable",
        reason: "Setup verification is runnable only when no normal task is runnable.",
      };
    }
    return {
      task,
      lane: null,
      state: "waiting_external",
      reason: "Setup verification has no runner work action right now.",
    };
  }
  if (task.status === "in_progress") {
    return {
      task,
      lane: "resume_in_progress",
      state: "runnable",
      reason: "Task is already in progress and has no active local run.",
    };
  }
  if (task.status === "in_review" && hasRetryWorkAction(task.availableActions)) {
    return {
      task,
      lane: "retry_after_feedback",
      state: "runnable",
      reason: "Task has review or CI retry work available.",
    };
  }
  if (task.status === "todo" && task.availableActions.includes("start")) {
    return {
      task,
      lane: "start_new",
      state: "runnable",
      reason: "Task is assigned and startable.",
    };
  }
  return {
    task,
    lane: null,
    state: "waiting_external",
    reason: "Task has no runner work action right now.",
  };
}

function compareQueueEntries(
  left: ManagedRunQueueEntry & { lane: ManagedRunQueueLane },
  right: ManagedRunQueueEntry & { lane: ManagedRunQueueLane },
): number {
  return laneRank(left.lane) - laneRank(right.lane)
    || priorityRank(right.task.priority) - priorityRank(left.task.priority)
    || compareNullableDate(left.task.dueAt, right.task.dueAt)
    || left.task.updatedAt.localeCompare(right.task.updatedAt)
    || left.task.id.localeCompare(right.task.id);
}

function laneRank(lane: ManagedRunQueueLane): number {
  return {
    resume_in_progress: 0,
    retry_after_feedback: 1,
    start_new: 2,
    setup_verification: 3,
  }[lane];
}

function priorityRank(priority: TaskPriority): number {
  return {
    low: 0,
    medium: 1,
    high: 2,
    critical: 3,
  }[priority] ?? 0;
}

function compareNullableDate(left: string | null, right: string | null): number {
  if (left && right) return left.localeCompare(right);
  if (left) return -1;
  if (right) return 1;
  return 0;
}

function hasRetryWorkAction(availableActions: string[]): boolean {
  return availableActions.includes("fix") || availableActions.includes("submit");
}

export function isSetupVerificationTask(identifier: string): boolean {
  return identifier.startsWith("LOCAL-SETUP-");
}
