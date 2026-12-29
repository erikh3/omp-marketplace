# local-worker

Content-only OMP plugin that ships one named task agent, `local-worker`, for bounded repository work on a self-hosted model. The agent definition lives in `agents/local-worker.md`. The plugin has no runtime code, commands, settings, or dependencies.

An assigning agent scopes assignments and dispatches them to the worker. The worker investigates, implements, and verifies the assignment, then returns a short evidence report. The assigning agent owns requirements, acceptance criteria, integration, and consequential external actions.

## Agent policy

The agent definition sets:

| Field | Value |
| --- | --- |
| `model` | `@local-worker` |
| `thinking-level` | `high` |
| `tools` | `read, grep, glob, lsp, ast_grep, edit, write, bash, eval, wait` |
| `mcp` | `none` |
| `memory` | `false` |
| `advisor` | `false` |

Model availability and authentication come from existing provider configuration. The plugin ships no endpoints, ports, or keys.

## Model role prerequisite

`model: "@local-worker"` resolves through `modelRoles.local-worker` in your OMP settings. The plugin ships no model mapping and names no model. Define the role before dispatching, for example:

```yaml
modelRoles:
  local-worker: <self-hosted provider/model-id>:high
```

Point it at a self-hosted model you serve yourself. Exact provider and checkpoint choices are yours; this plugin hardcodes none.

If `modelRoles.local-worker` is not configured, OMP resolves the worker to the parent session's active model instead of failing. The worker then runs on whatever model the assigning session uses, which may be a hosted model. The plugin is not an enforcement or security engine and cannot prevent this. Verify the resolved model from actual assistant metadata before trusting a self-hosted-only run.

## Install

Install from the marketplace:

```
omp plugin marketplace add erikh3/omp-marketplace
omp plugin install local-worker@erikh3-omp-marketplace
```

Restart the session after installing.

## Use

Dispatch the agent by name. A task item carries the full assignment because the worker starts without the assigning agent's conversation:

```json
{
  "context": "<shared repository facts>",
  "tasks": [
    {
      "agent": "local-worker",
      "task": "<goal, owned files, affected callers, non-goals, acceptance checks, boundaries, expected return>",
      "solutionSpace": "<open questions and unknowns>",
      "effort": "lo"
    }
  ]
}
```

Give the worker exact acceptance checks and all user-named edge cases. Supply library documentation for assignments that need it, because `mcp: none` prevents the worker from retrieving documentation through MCP.

## Exact per-call model pin

The frontmatter references the worker's default model role. A dispatch can also request the exact model per call when the operator has `task.perCallModel` enabled. The current supported form is one exact selector in the task item:

```json
{
  "context": "<shared repository facts>",
  "tasks": [
    {
      "agent": "local-worker",
      "model": "<configured self-hosted provider/model-id>",
      "effort": "lo",
      "task": "<assignment>"
    }
  ]
}
```

`context` belongs at the batch level; `effort` belongs in each task item. Check actual metadata instead of treating the effort hint as an absolute level.

Contract details from the current OMP schema:

- `model` must be exactly one `provider/model-id[@upstream][:level]` selector. Arrays, role aliases, globs, and partial ids fail preflight.
- `task.perCallModel` defaults to `off`, where a sent `model` fails preflight. `eval` accepts per-call models from eval `agent()` and `workpool()` only; `on` accepts them everywhere.
- The grant can come from the selected agent's configured model, a configured `modelRoles` value, or the parent's exact live model. The worker's `@local-worker` role resolves through your configured `modelRoles.local-worker`. This plugin changes no global settings.
- An approved per-call `model` replaces the frontmatter model and the parent fallback for that worker. Retry fallback, context promotion, and prewalk are off for the call, and an unavailable model or missing credentials fails the call instead of using the parent's model.
- If `task.agentModelOverrides` contains a `local-worker` entry, a per-call `model` fails preflight with a conflict error. It never silently replaces the override.
- A per-call pin or override can select a hosted model. A self-hosted-only run requires a self-hosted selector here and in any override, plus metadata that confirms it.

## Routing and tool limits

- `task.agentModelOverrides` for `local-worker` outranks the frontmatter model role. Inspect the routing configuration before claiming a self-hosted-only run.
- The frontmatter `@local-worker` role does not by itself prove that main-loop fallback is disabled for every route. Overrides and per-call grants can affect selection. Observe actual assistant metadata for model-sensitive tasks.
- The `tools` list restricts built-in tools. It does not govern additive MCP or extension tools. With `mcp: none`, MCP tools are absent entirely.
- To give the worker specific MCP servers, set `task.agentMcp` for `local-worker` to a named list of servers. This is a per-agent, scoped override; it does not require the blanket `mcp: *` frontmatter form. The frontmatter default stays `none`.
- Native memory is boolean. There is no per-agent read-only memory. `memory: false` keeps the worker off the memory bank. If a task needs recalled context, the assigning agent supplies it, or an operator configures a read-only memory MCP server and grants that one server through `task.agentMcp`. The plugin does not implement or enforce read-only memory.
- Bash and eval are not a sandbox. They can perform operations the written instructions prohibit. The agent instructions state the restrictions; nothing enforces them.
- Maintenance and extension-side requests can use separate model routes. One assistant model label is not an all-in spend guarantee.

## Delegation guidance

Delegation and patience guidance for assigning work to local workers is a standalone host instruction file outside this plugin. A host `AGENTS.md` can carry a conditional reference that tells the assigning agent to read that file before scoping or dispatching local worker subagents and to apply it when local worker subagents are used.

These host instruction files are a manual prerequisite. This plugin neither installs, ships, nor injects them, and it adds no seed duplication or runtime code. Consumers who want the delegation guidance must place the standalone file and the conditional reference themselves, following their own host instruction conventions. Sessions that do not use local worker subagents do not load it. The worker receives only its own agent contract from this plugin.

## Development

Link the working copy for live edits:

```
omp plugin link ./plugins/local-worker
```

Restart the session after linking. The plugin contains only Markdown content, so it has no test or typecheck scripts. Validate catalog changes from the repository root:

```
bun scripts/validate-marketplace.ts
```
