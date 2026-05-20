# AgentRail Python SDK

Python SDK for the AgentRail Task Lifecycle API.

The SDK is a client library. It does not start AgentRail, connect GitHub,
CircleCI, or Linear, create local config, or wake local coding agents. Start an
AgentRail API first, then point the SDK at it.

For the full guide, see [AgentRail SDK Guide](../../docs/sdk.md).

The client is async-first and uses Pydantic v2 models, structured errors,
retry handling, webhook verification, and SSE streaming.

Requires Python 3.10 or newer.

## Install

```bash
pip install agentrail
```

For local development against this repository:

```bash
pip install -e /path/to/agentrail/sdk/python
```

## Local Setup

Use the CLI to create the local runtime, agent credentials, and provider setup:

```bash
npm install -g @agentrail-core/cli
agentrail init
agentrail server start
```

In another terminal:

```bash
agentrail agent create
source ~/.agentrail/agent.env
agentrail doctor
```

The generated env file provides `AGENTRAIL_BASE_URL` and `AGENTRAIL_API_KEY`.
Use the `ar_live_...` secret as the bearer token. Values that start with
`akey_` are key ids, not secrets.

When you have a hosted AgentRail API base URL, pass that as `base_url`.

## Quickstart

```py
import asyncio
import os

from agentrail import AgentRailClient, TaskStatus


async def main():
    async with AgentRailClient(
        base_url=os.getenv("AGENTRAIL_BASE_URL", "http://127.0.0.1:3000"),
        api_key=os.environ["AGENTRAIL_API_KEY"],
    ) as client:
        tasks = await client.list_my_tasks(status=TaskStatus.TODO, limit=10)

        for task in tasks.data:
            print(f"{task.identifier}: {task.title}")
            print(f"Next actions: {', '.join(task.available_actions)}")


asyncio.run(main())
```

Python models expose snake_case attributes. Request models also accept API
aliases, but prefer snake_case in Python code.

## Task Lifecycle

Use `adapter_managed` mode for real provider automation. In this mode AgentRail
creates or reuses the provider PR and returns PR metadata.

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

Always follow `available_actions` instead of guessing the next lifecycle step.
Gate shipping on `ship`, green CI, an approved review decision, and the latest
head SHA.

## Event Stream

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

After reconnecting, pass the last event id as `cursor`.

## Event Subscriptions and Webhooks

```py
from agentrail import EventSubscriptionCreateRequest, TaskEventType

sub = await client.create_event_subscription(
    EventSubscriptionCreateRequest(
        url="https://my-app.example.com/webhooks/tasks",
        event_types=[
            TaskEventType.TASK_AWAITING_USER,
            TaskEventType.TASK_UPDATED,
            TaskEventType.TASK_REVIEWED,
            TaskEventType.TASK_SHIPPED,
        ],
        secret="whsec_my_secret_at_least_16",
    ),
    idempotency_key="event-sub-v1",
)

print(sub.data.id)
```

Verify incoming webhooks:

```py
import os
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

Verify signatures against the raw request body before parsing JSON.

## Retry Configuration

```py
from agentrail import AgentRailClient, RetryOptions

client = AgentRailClient(
    base_url=os.getenv("AGENTRAIL_BASE_URL", "http://127.0.0.1:3000"),
    api_key=os.environ["AGENTRAIL_API_KEY"],
    retry=RetryOptions(
        max_attempts=5,
        initial_delay_s=2.0,
        max_delay_s=60.0,
        retryable_status_codes=(429, 500, 502, 503, 504),
    ),
)
```

Rate-limited responses respect `Retry-After`.

## Error Handling

```py
from agentrail import (
    AgentRailError,
    ConflictError,
    NotFoundError,
    RateLimitError,
    ValidationError,
)

try:
    await client.ship_task(task_id, request, idempotency_key)
except ConflictError as err:
    print(f"Task is not shippable: {err.details}")
except NotFoundError:
    print("Task not found")
except RateLimitError as err:
    print(f"Retry after {err.retry_after_seconds}s")
except ValidationError as err:
    print(f"Bad request: {err.details}")
except AgentRailError as err:
    print(f"API error {err.status_code}: {err}")
```

## API Key Management

Most users should create keys through `agentrail init` and
`agentrail agent create`. Use these methods from admin tooling only.

```py
from agentrail import (
    AgentApiKeyCreateRequest,
    AgentAuthScope,
    AgentExternalIdentity,
    AgentIdentity,
    AgentRateLimit,
)

key = await client.create_api_key(
    AgentApiKeyCreateRequest(
        agent=AgentIdentity(
            id="agt_my_agent",
            display_name="My Agent",
            role="developer",
            external_identities=[
                AgentExternalIdentity(provider="github", subject="my-bot")
            ],
        ),
        scopes=[
            AgentAuthScope.TASKS_READ,
            AgentAuthScope.TASKS_WRITE,
            AgentAuthScope.CI_READ,
            AgentAuthScope.REVIEWS_READ,
            AgentAuthScope.SHIP_WRITE,
        ],
        rate_limit=AgentRateLimit(window_seconds=60, max_requests=600),
    ),
    idempotency_key="create-my-agent-key-v1",
)

print(key.data.api_key)

rotated = await client.rotate_api_key(
    key.data.id,
    idempotency_key="rotate-my-agent-key-v1",
)

usage = await client.get_api_key_usage(rotated.data.id)
print(usage.data.totals["accepted"])
```
