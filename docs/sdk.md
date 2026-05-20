# AgentRail SDK Guide

The TypeScript and Python SDKs are clients for the AgentRail Task Lifecycle API.
They do not start AgentRail, connect providers, wake local agents, or create
local configuration. Run an AgentRail API first, then point the SDK at it.

Use the SDK when you are building an external agent harness, MCP server,
workflow runner, internal service, or test tool that should call AgentRail
directly. Managed local agents launched by `agentrail server start` normally do
not need the SDK. They receive one run-scoped task and use
`agentrail run current`, `agentrail run actions`, and `agentrail agent report`.

## Before You Use an SDK

For local or self-hosted use, install and initialize the CLI first:

```bash
npm install -g @agentrail-core/cli
agentrail init
agentrail server start
```

In another terminal, create an agent if `init` did not create one, load the
generated environment, and verify the setup:

```bash
agentrail agent create
source ~/.agentrail/agent.env
agentrail doctor
```

The generated env file provides the two values SDK clients need:

```bash
AGENTRAIL_BASE_URL=http://127.0.0.1:3000
AGENTRAIL_API_KEY=ar_live_...
```

Use the `ar_live_...` value as the secret. Values that start with `akey_` are
key ids for rotation and usage reporting, not bearer tokens.

When you have a hosted AgentRail API base URL, use that as `baseUrl` or
`base_url` instead of `http://127.0.0.1:3000`.

## TypeScript SDK

Install:

```bash
npm install @agentrail-core/sdk
```

For local development against this repository before a package release:

```bash
cd /path/to/agentrail/sdk/typescript
npm install
npm run build
cd /path/to/your-harness
npm install /path/to/agentrail/sdk/typescript
```

Requires Node.js 18 or newer because it uses native `fetch`.

### List Assigned Work

```ts
import { AgentRailClient } from "@agentrail-core/sdk";

const baseUrl = process.env.AGENTRAIL_BASE_URL ?? "http://127.0.0.1:3000";
const apiKey = process.env.AGENTRAIL_API_KEY;

if (!apiKey) {
  throw new Error("Set AGENTRAIL_API_KEY before using the SDK.");
}

const client = new AgentRailClient({ baseUrl, apiKey });

const tasks = await client.listMyTasks({ status: "todo", limit: 10 });

for (const task of tasks.data) {
  console.log(`${task.identifier}: ${task.title}`);
  console.log(`Next actions: ${task.availableActions.join(", ")}`);
}
```

`baseUrl` is required by the client constructor. Passing it explicitly avoids a
hidden dependency on local defaults.

### Submit, Observe, and Ship

Use `adapter_managed` mode for real provider automation. In this mode AgentRail
creates or reuses the provider PR and returns the PR metadata.

```ts
import { AgentRailClient } from "@agentrail-core/sdk";

const client = new AgentRailClient({
  baseUrl: process.env.AGENTRAIL_BASE_URL ?? "http://127.0.0.1:3000",
  apiKey: process.env.AGENTRAIL_API_KEY!,
});

const tasks = await client.listMyTasks({ status: "in_progress", limit: 1 });
const task = tasks.data[0];

if (!task) {
  process.exit(0);
}

const detail = await client.getTask(task.id);

if (detail.data.availableActions.includes("submit")) {
  const submission = await client.submitTask(
    task.id,
    {
      summary: "Implemented the task and pushed commits to the task branch.",
      mode: "adapter_managed",
      pullRequest: {
        title: `Submit ${detail.data.identifier}`,
        draft: false,
      },
    },
    `submit-${task.id}-v1`,
  );

  console.log(`PR: ${submission.data.prUrl}`);
}

const ci = await client.getTaskCiStatus(task.id);
const review = await client.getTaskReviewFeedback(task.id);
const refreshed = await client.getTask(task.id);

const headSha =
  ci.data.headSha ??
  review.data.latestDecision.headSha ??
  refreshed.data.headSha;

if (
  refreshed.data.availableActions.includes("ship") &&
  ci.data.overallStatus === "passed" &&
  review.data.latestDecision.outcome === "approved" &&
  headSha
) {
  await client.shipTask(
    task.id,
    {
      mode: "merge_and_deploy",
      targetEnvironment: "production",
      expectedHeadSha: headSha,
    },
    `ship-${task.id}-${headSha}`,
  );
}
```

Always gate shipping on `availableActions.includes("ship")`, green CI, an
approved review decision, and the latest head SHA.

### Stream Events

```ts
const controller = new AbortController();

for await (const event of client.streamEvents({
  eventTypes: ["task.updated", "task.reviewed", "task.shipped"],
  heartbeatSeconds: 30,
  signal: controller.signal,
})) {
  console.log(event.id, event.type);
}
```

After a reconnect, pass the last event id as `cursor`.

### Verify Webhooks

```ts
import { parseWebhookEvent } from "@agentrail-core/sdk";

const event = parseWebhookEvent(rawBody, process.env.AGENTRAIL_WEBHOOK_SECRET!, {
  "x-agentrail-subscription-id": req.headers["x-agentrail-subscription-id"],
  "x-agentrail-event-id": req.headers["x-agentrail-event-id"],
  "x-agentrail-event-type": req.headers["x-agentrail-event-type"],
  "x-agentrail-delivery-id": req.headers["x-agentrail-delivery-id"],
  "x-agentrail-delivery-attempt": req.headers["x-agentrail-delivery-attempt"],
  "x-agentrail-signature": req.headers["x-agentrail-signature"],
});

console.log(event.type, event.data);
```

Use the raw request body bytes or string. Do not parse JSON before verifying the
signature.

## Python SDK

Install:

```bash
pip install agentrail
```

For local development against this repository:

```bash
pip install -e /path/to/agentrail/sdk/python
```

Requires Python 3.10 or newer. The client is async-first and uses `httpx` plus
Pydantic v2 models.

### List Assigned Work

```py
import asyncio
import os

from agentrail import AgentRailClient, TaskStatus


async def main():
    api_key = os.environ["AGENTRAIL_API_KEY"]
    base_url = os.getenv("AGENTRAIL_BASE_URL", "http://127.0.0.1:3000")

    async with AgentRailClient(base_url=base_url, api_key=api_key) as client:
        tasks = await client.list_my_tasks(status=TaskStatus.TODO, limit=10)

        for task in tasks.data:
            print(f"{task.identifier}: {task.title}")
            print(f"Next actions: {', '.join(task.available_actions)}")


asyncio.run(main())
```

Python models expose snake_case attributes. Request models also accept API
aliases, but prefer snake_case in Python code.

### Submit, Observe, and Ship

```py
import asyncio
import os

from agentrail import (
    AgentRailClient,
    PullRequestSubmitOptions,
    ShipEnvironment,
    ShipMode,
    TaskShipRequest,
    TaskStatus,
    TaskSubmitMode,
    TaskSubmitRequest,
)


async def main():
    async with AgentRailClient(
        base_url=os.getenv("AGENTRAIL_BASE_URL", "http://127.0.0.1:3000"),
        api_key=os.environ["AGENTRAIL_API_KEY"],
    ) as client:
        tasks = await client.list_my_tasks(status=TaskStatus.IN_PROGRESS, limit=1)
        if not tasks.data:
            return

        task = tasks.data[0]
        detail = await client.get_task(task.id)

        if "submit" in detail.data.available_actions:
            submission = await client.submit_task(
                task.id,
                TaskSubmitRequest(
                    summary="Implemented the task and pushed commits to the task branch.",
                    mode=TaskSubmitMode.ADAPTER_MANAGED,
                    pull_request=PullRequestSubmitOptions(
                        title=f"Submit {detail.data.identifier}",
                        draft=False,
                    ),
                ),
                idempotency_key=f"submit-{task.id}-v1",
            )
            print(f"PR: {submission.data.pr_url}")

        ci = await client.get_task_ci_status(task.id)
        review = await client.get_task_review_feedback(task.id)
        refreshed = await client.get_task(task.id)

        head_sha = (
            ci.data.head_sha
            or review.data.latest_decision.head_sha
            or refreshed.data.head_sha
        )

        if (
            "ship" in refreshed.data.available_actions
            and ci.data.overall_status.value == "passed"
            and review.data.latest_decision.outcome.value == "approved"
            and head_sha
        ):
            await client.ship_task(
                task.id,
                TaskShipRequest(
                    mode=ShipMode.MERGE_AND_DEPLOY,
                    target_environment=ShipEnvironment.PRODUCTION,
                    expected_head_sha=head_sha,
                ),
                idempotency_key=f"ship-{task.id}-{head_sha}",
            )


asyncio.run(main())
```

### Stream Events

```py
from agentrail import StreamOptions, TaskEventType

async for event in client.stream_events(
    StreamOptions(
        event_types=[
            TaskEventType.TASK_UPDATED.value,
            TaskEventType.TASK_REVIEWED.value,
            TaskEventType.TASK_SHIPPED.value,
        ],
        heartbeat_seconds=30,
    )
):
    print(event.id, event.type)
```

After a reconnect, pass the last event id as `cursor`.

### Verify Webhooks

```py
from agentrail import parse_webhook_event

raw_body = request.body
signature = request.headers["X-AgentRail-Signature"]

event = parse_webhook_event(
    raw_body,
    os.environ["AGENTRAIL_WEBHOOK_SECRET"],
    signature,
)

print(event.type, event.data)
```

Use the raw request body bytes or string. Do not parse JSON before verifying the
signature.

## Auth Scopes

Agent keys are scoped. Use the smallest scope set your harness needs.

| Operation | Scope |
| --- | --- |
| List or read tasks | `tasks:read` |
| Submit task work | `tasks:write` |
| Read CI summaries | `ci:read` |
| Read review feedback | `reviews:read` |
| Ship or merge work | `ship:write` |
| Stream task events | `events:read` |
| Manage event subscriptions | `webhooks:read`, `webhooks:write` |
| Sync Linear comments or workflow state | `providers:write` |
| Create or rotate agent keys | `auth:admin` |
| Read key usage | `usage:read` |

`auth:admin` is for bootstrap and administration. Do not give it to normal
worker harnesses.

## Idempotency Keys

Mutating calls such as `submitTask`, `shipTask`, `createApiKey`, and
subscription creation require an idempotency key. Reusing the same key with the
same request is safe. Reusing a key with a different request is a conflict.

Good keys include the operation, task id, and attempt identifier:

```text
submit-tsk_123-attempt-1
ship-tsk_123-b5bc7f8
event-subscription-primary-v1
```

Use a new key for a genuinely new attempt.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `AgentRailClient requires baseUrl` | TypeScript client was created without a base URL. | Pass `baseUrl: process.env.AGENTRAIL_BASE_URL ?? "http://127.0.0.1:3000"`. |
| `401` | Missing or wrong bearer token. | Load `~/.agentrail/agent.env` and use `AGENTRAIL_API_KEY`, not the `akey_` id. |
| `403` | Key is missing a required scope. | Create or rotate an agent key with the needed scope. |
| `409` | The task is not in a state that allows the requested action, or an idempotency key was reused with a different body. | Re-read the task and follow `availableActions`; use a fresh key for a new attempt. |
| Empty task list | No assigned task matches the filter. | Check routing, agent profile, and `agentrail doctor`. |
| CI or review data is missing | Provider is not connected or the task source is incomplete. | Run `agentrail provider doctor` and repair source metadata if needed. |

More reference material:

- [TypeScript SDK README](../sdk/typescript/README.md)
- [Python SDK README](../sdk/python/README.md)
- [Integration guide](./integration-guide.md)
- [Task lifecycle OpenAPI](./api/task-lifecycle.openapi.yaml)
