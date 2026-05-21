import assert from "node:assert/strict";
import test from "node:test";

import { buildResolveBlockerCommand, buildResumeTaskCommand, formatBlockedTaskUserAction } from "../src/blocked-task-message.ts";

test("formatBlockedTaskUserAction renders the user action and resume command", () => {
  const message = formatBlockedTaskUserAction({
    id: "tsk_123",
    identifier: "AGEA-123",
    title: "Connect CircleCI",
    blocker: {
      kind: "awaiting_user",
      sourceRunId: "run_123",
      sourceAgentId: "agt_runner",
      reason: "missing_circleci_config",
      actionRequired: "Connect CircleCI and confirm the project slug.",
      resumeInstructions: "After CircleCI is connected, rerun validation and submit the task.",
      createdAt: "2026-05-21T12:00:00.000Z",
    },
  });

  assert.match(message, /Task AGEA-123 \(Connect CircleCI\) is waiting for user action\./);
  assert.match(message, /User action: Connect CircleCI and confirm the project slug\./);
  assert.match(message, /Resume context: After CircleCI is connected, rerun validation and submit the task\./);
  assert.match(message, /agentrail task resume tsk_123/);
});

test("legacy resolve blocker command builder aliases to task resume", () => {
  assert.equal(buildResumeTaskCommand("tsk_abc"), "agentrail task resume tsk_abc");
  assert.equal(buildResolveBlockerCommand("tsk_abc"), "agentrail task resume tsk_abc");
});
