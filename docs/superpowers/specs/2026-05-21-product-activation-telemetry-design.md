# Product Activation Telemetry Design

Status: approved design

Date: 2026-05-21

## Goal

AgentRail should collect product activation telemetry so the project can see
where real users get stuck from setup through the first useful agent lifecycle.
Telemetry should answer product questions such as:

- Did setup complete?
- Did providers connect?
- Did `agentrail doctor` pass?
- Did a provider issue become an AgentRail task?
- Did routing assign that task to an agent?
- Did the managed runner wake?
- Did work reach a pull request?
- Did CI or review block the task?
- Did the task ship?

This is product telemetry, not broad operational observability. The first
implementation should focus on activation and lifecycle milestones.

## Decisions

- Telemetry is enabled by default and remains enabled after activation.
- PostHog is the primary telemetry provider.
- The default PostHog host is EU Cloud: `https://eu.i.posthog.com`.
- Telemetry uses an anonymous install id, not a user account, GitHub handle, or
  provider identity.
- Telemetry is visible in setup copy and documentation.
- Users can disable or re-enable telemetry through first-class CLI commands.
- Telemetry delivery is best-effort and must never break AgentRail behavior.

## User Notice

`agentrail init` and the documentation should explain telemetry in direct,
plain language:

```text
AgentRail sends anonymous product telemetry to improve setup and agent
reliability.

No source code, issue text, prompts, logs, env vars, secrets, tokens, diffs, or
raw provider payloads are sent.

Disable anytime with: agentrail telemetry off
```

The wording should not hide that telemetry is enabled by default.

## Configuration

Local setup config should store telemetry state:

```json
{
  "telemetry": {
    "enabled": true,
    "installId": "inst_...",
    "provider": "posthog",
    "host": "https://eu.i.posthog.com"
  }
}
```

`installId` is generated once per AgentRail home directory and reused across
CLI and server/runtime events.

Environment overrides:

- `AGENTRAIL_TELEMETRY_DISABLED=1` disables telemetry regardless of config.
- AgentRail ships with AgentRail's public PostHog capture/project key so
  customer installs send anonymous telemetry by default.
- `AGENTRAIL_TELEMETRY_POSTHOG_KEY` overrides the bundled key for AgentRail
  development and tests. Customers do not need to set it.
- `AGENTRAIL_TELEMETRY_POSTHOG_HOST` overrides the default PostHog ingestion
  host.

Telemetry capture should no-op without warning when telemetry is disabled, the
install id is invalid, or delivery fails. Development and tests can inject a
fake sink.

## CLI Surface

Add a `telemetry` command group:

```bash
agentrail telemetry status
agentrail telemetry off
agentrail telemetry on
```

`status` should show whether telemetry is enabled, whether an environment
override is active, the provider, host, and anonymous install id. It must not
print provider keys or secrets.

`off` writes config that disables telemetry. `on` writes config that enables it
again. `AGENTRAIL_TELEMETRY_DISABLED=1` still wins over config.

## Internal API

Add a small internal telemetry module shared by CLI and runtime code:

```ts
telemetry.capture("provider_connect_completed", {
  provider: "github",
  deliveryMode: "webhook",
  outcome: "ready"
});
```

The module owns:

- install id loading and creation;
- enabled/disabled resolution;
- PostHog host and key resolution;
- event allowlisting;
- payload sanitization;
- common property attachment;
- best-effort delivery;
- no-op behavior in tests unless a sink is injected.

The rest of the codebase should not call PostHog directly.

## Event Set

The first implementation should support these events:

```text
init_started
init_completed
provider_connect_started
provider_connect_completed
provider_connect_blocked
doctor_started
doctor_completed
agent_created
task_imported
task_routed
task_assigned
runner_wake_attempted
runner_started
runner_failed
pr_opened
ci_status_observed
review_status_observed
task_shipped
task_blocked
```

Every event includes common properties:

- telemetry schema version;
- AgentRail package version;
- platform and architecture;
- Node.js major version;
- event source: `cli` or `server`;
- anonymous install id;
- timestamp.

Allowed event-specific properties:

- provider name, such as `github`, `linear`, or `circleci`;
- runner type, such as `codex`, `claude-code`, or `cursor`;
- routing mode, such as `rules_only` or `ai_assist`;
- CI provider, such as `github_actions` or `circleci`;
- delivery mode, such as `polling` or `webhook`;
- outcome category;
- failure category;
- duration bucket;
- counts.

Disallowed properties:

- repository slug;
- GitHub username or organization;
- Linear workspace, team, project, or issue key;
- issue title or body;
- PR title or body;
- branch name;
- commit SHA;
- file paths from user repositories;
- source code, diffs, prompts, terminal logs, stack traces, env vars, secrets,
  tokens, or raw provider payloads.

## Failure Categories

Telemetry should send normalized failure categories instead of raw errors:

```text
auth_failed
missing_permission
missing_webhook
missing_ci_config
provider_unreachable
runner_missing
runner_timeout
sandbox_blocked
routing_no_agent
unknown
```

Implementation can add more enum values when a new value is tested and
documented. Unknown errors should map to `unknown` rather than shipping raw
messages.

## Delivery Behavior

Telemetry delivery must be non-blocking from the user's perspective:

- fire-and-forget where possible;
- short timeout;
- bounded in-memory queue for the current process only;
- drop events when offline or misconfigured;
- no long-lived retry loops;
- no command failure because telemetry failed;
- no noisy warnings during normal use.

The one exception is `agentrail telemetry status`, which can report that the
current telemetry configuration is incomplete or disabled.

## Integration Points

CLI capture points:

- `agentrail init`: `init_started`, `init_completed`;
- `agentrail provider connect <provider>`:
  `provider_connect_started`, `provider_connect_completed`,
  `provider_connect_blocked`;
- `agentrail doctor`: `doctor_started`, `doctor_completed`;
- `agentrail agent create`: `agent_created`.

Runtime capture points:

- provider issue intake creates a task: `task_imported`;
- routing decision recorded: `task_routed`;
- task assigned to an agent: `task_assigned`;
- runner supervisor or agent run loop tries to wake work:
  `runner_wake_attempted`;
- managed runner actually starts: `runner_started`;
- managed runner cannot start or exits unsuccessfully: `runner_failed`;
- submit adapter opens or updates a PR: `pr_opened`;
- CI observation is projected: `ci_status_observed`;
- review observation is projected: `review_status_observed`;
- ship operation succeeds: `task_shipped`;
- task enters a blocked state: `task_blocked`.

## Testing

Unit tests should cover:

- disabled mode sends nothing;
- `AGENTRAIL_TELEMETRY_DISABLED=1` overrides config;
- missing PostHog key no-ops;
- event names are allowlisted;
- unsafe fields are dropped;
- common properties are attached;
- CLI `telemetry status/off/on` reads and writes config correctly;
- representative CLI paths call capture with safe metadata;
- representative runtime paths call capture with safe metadata.

Manual E2E should verify:

- fresh `agentrail init` creates telemetry config and install id;
- `agentrail telemetry status`, `off`, and `on` work;
- provider connect emits started/completed/blocked events through an injected
  sink or test PostHog project;
- doctor emits started/completed;
- one real task lifecycle emits imported, routed, assigned, runner, PR, CI,
  review, and ship events where applicable.

Manual E2E must not be considered complete if telemetry verification is skipped.

## Out Of Scope

- Sentry integration for errors or crash reports.
- Detailed performance tracing.
- Hosted AgentRail dashboards.
- Raw logs, prompts, code, diffs, or provider payload capture.
- User identity stitching across machines.
- Billing or account-level analytics.

## Open Implementation Notes

- Prefer a small internal sink interface so tests can assert events without
  making network calls.
- Keep the PostHog dependency isolated. If the official SDK is too heavy for
  CLI startup, use PostHog's capture API behind the same internal interface.
- Use existing setup config helpers rather than adding a second config path.
- Keep the initial event schema intentionally narrow; adding fields later is
  safer than removing sensitive fields after release.
