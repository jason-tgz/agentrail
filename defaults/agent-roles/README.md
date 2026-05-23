# Agent Role Templates

These YAML files are built-in AgentRail role templates. They are intended to
replace loose setup-time "skills" prompts with concrete role-backed operating
profiles.

Each template describes:

- routing metadata used to assign work
- the behavior contract injected into managed runs
- preferred local tools, MCP servers, and skills
- workspace guardrails
- required checks and evidence
- escalation conditions

The templates are deliberately runner-neutral. AgentRail should compile them to
runner-specific launch settings for Codex, Claude Code, Cursor, and other local
runners.

The templates are also deliberately repo-neutral. Workspace entries use abstract
areas such as `backend_source`, `api_contracts`, `tests`, or `ci_configuration`
instead of concrete path globs. A project-level repo profile should map those
areas to actual paths during `agentrail init` or a later template-tailoring step.
