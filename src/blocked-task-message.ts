import type { TaskBlocker } from "./task-store.ts";

export interface BlockedTaskMessageTask {
  id: string;
  identifier?: string | null;
  title?: string | null;
  blocker?: TaskBlocker | null;
}

export interface FormatBlockedTaskUserActionOptions {
  style?: "multiline" | "inline";
}

export function buildResumeTaskCommand(taskId: string): string {
  return `agentrail task resume ${taskId}`;
}

export function buildResolveBlockerCommand(taskId: string): string {
  return buildResumeTaskCommand(taskId);
}

export function formatBlockedTaskUserAction(
  task: BlockedTaskMessageTask,
  { style = "multiline" }: FormatBlockedTaskUserActionOptions = {},
): string {
  const blocker = task.blocker;
  const heading = `Task ${formatTaskLabel(task)} is waiting for user action.`;
  const actionRequired = blocker?.actionRequired?.trim();
  const resumeInstructions = blocker?.resumeInstructions?.trim();
  const reason = blocker?.reason?.trim();
  const command = buildResumeTaskCommand(task.id);

  const lines = [
    heading,
    reason ? `Reason: ${reason}` : null,
    actionRequired ? `User action: ${actionRequired}` : null,
    resumeInstructions ? `Resume context: ${resumeInstructions}` : null,
    "When done, run:",
    `  ${command}`,
  ].filter((line): line is string => Boolean(line));

  if (style === "inline") {
    return lines.map((line) => line.trim()).join(" ");
  }
  return lines.join("\n");
}

function formatTaskLabel(task: BlockedTaskMessageTask): string {
  const identifier = task.identifier?.trim();
  const title = task.title?.trim();
  if (identifier && title) {
    return `${identifier} (${title})`;
  }
  return identifier || title || task.id;
}
