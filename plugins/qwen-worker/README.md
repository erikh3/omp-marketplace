# qwen-worker

Content-only OMP plugin that ships one named task agent, `qwen-worker`, for bounded repository work on locally hosted Qwen4. The agent definition lives in `agents/qwen-worker.md`. The plugin has no runtime code, commands, settings, or dependencies.

A premium director (Sol or Opus) scopes assignments and dispatches them to the worker. The worker investigates, implements, and verifies the assignment, then returns a short evidence report. The director owns requirements, acceptance criteria, integration, and consequential external actions.

## Agent policy

The agent definition pins:

| Field | Value |
| --- | --- |
| `model` | `omlx/Qwen4-35B-A3B-UD-Q4_K_M:high` |
| `thinking-level` | `high` |
| `tools` | `read, grep, glob, lsp, ast_grep, edit, write, bash, eval, wait` |
| `mcp` | `none` |
| `memory` | `false` |
| `advisor` | `false` |

Model availability and authentication come from existing provider configuration. The plugin ships no endpoints, ports, or keys.

## Install

Install from the marketplace:

```
omp plugin marketplace add erikh3/omp-marketplace
omp plugin install qwen-worker@erikh3-omp-marketplace
```

Restart the session after installing.

## Use

Dispatch the agent by name. A task item carries the full assignment because the worker starts without the director's conversation:

```json
{
  "context": "<shared repository facts>",
  "tasks": [
    {
      "agent": "qwen-worker",
      "task": "<goal, owned files, affected callers, non-goals, acceptance checks, boundaries, expected return>",
      "solutionSpace": "<open questions and unknowns>",
      "effort": "lo"
    }
  ]
}
```

Give the worker exact acceptance checks and all user-named edge cases. Supply library documentation for assignments that need it, because `mcp: none` prevents the worker from retrieving documentation through MCP.

## Exact per-call model pin

Frontmatter pins the worker's default model. A dispatch can also request the exact model per call when the operator has `task.perCallModel` enabled. The current supported form is one exact selector in the task item:

```json
{
  "context": "<shared repository facts>",
  "tasks": [
    {
      "agent": "qwen-worker",
      "model": "omlx/Qwen4-35B-A3B-UD-Q4_K_M:high",
      "effort": "lo",
      "task": "<assignment>"
    }
  ]
}
```

`context` belongs at the batch level; `effort` belongs in each task item. The exact selector requests high thinking. In the smoke checks, effort lo retained high; effort hi produced xhigh. Check actual metadata instead of treating the effort hint as an absolute level.

Contract details from the current OMP schema:

- `model` must be exactly one `provider/model-id[@upstream][:level]` selector. Arrays, role aliases, globs, and partial ids fail preflight.
- `task.perCallModel` defaults to `off`, where a sent `model` fails preflight. `eval` accepts per-call models from eval `agent()` and `workpool()` only; `on` accepts them everywhere.
- The grant can come from the selected agent's configured model, a configured `modelRoles` value, or the parent's exact live model. The plugin agent's configured model supplied the observed grant. This plugin changes no global settings.
- An approved per-call `model` replaces the frontmatter model and the parent fallback for that worker. Retry fallback, context promotion, and prewalk are off for the call, and an unavailable model or missing credentials fails the call instead of using the parent's model.
- If `task.agentModelOverrides` contains a `qwen-worker` entry, a per-call `model` fails preflight with a conflict error. It never silently replaces the override.

## Routing and tool limits

- `task.agentModelOverrides` for `qwen-worker` outranks the frontmatter model. Inspect the routing configuration before claiming a local-only run.
- A frontmatter model does not by itself prove that main-loop fallback is disabled for every route. Overrides and per-call grants can affect selection. Observe actual assistant metadata for model-sensitive tasks.
- The `tools` list restricts built-in tools. It does not govern additive MCP or extension tools. With `mcp: none`, MCP tools are absent entirely.
- Bash and eval are not a sandbox. They can perform operations the written instructions prohibit. The agent instructions state the restrictions; nothing enforces them.
- Maintenance and extension-side requests can use separate model routes. One assistant model label is not an all-in spend guarantee.

## Director policy

The delegation and patience policy for directing Qwen workers is a standalone host instruction file at `~/.omp/agent/qwen-director.md`. `~/.omp/agent/AGENTS.md` can carry a conditional reference that tells the director to read the file before scoping or dispatching Qwen work and to apply it when Qwen subagents are used.

These host instruction files are a manual prerequisite. This plugin neither installs, ships, nor injects them, and it adds no seed duplication or runtime code. Consumers who want the director guidance must place the standalone file and the conditional reference themselves, following their own host instruction conventions. Sessions that do not use Qwen subagents do not load the director policy. The worker receives only its own agent contract from this plugin.

## Development

Link the working copy for live edits:

```
omp plugin link ./plugins/qwen-worker
```

Restart the session after linking. The plugin contains only Markdown content, so it has no test or typecheck scripts. Validate catalog changes from the repository root:

```
bun scripts/validate-marketplace.ts
```