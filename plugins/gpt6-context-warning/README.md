# gpt6-context-warning

Warns when the main OMP session's estimated used context reaches a configurable token threshold. It shows one compact yellow row below the editor, near the built-in status line, only after the latest user-facing work has settled. The row is the notification: no extra channels, no stacked rows, no transient alerts, and no speech.

```text
GPT-6 context warning: ~272,000 tokens >= 272,000. Consider /compact.
```

Both values are formatted as comma-separated decimal integers. The tilde marks an estimate, and the text makes no billing claim. `getContextUsage().tokens` is OMP's current context estimate, not an invoice or an exact provider request input. An end-of-turn warning cannot prevent the request that crossed the threshold, and it cannot retrospectively prove how any completed request was billed.

## What it watches

The warning applies only to the main agent in an interactive TUI session, and only when the resolved model ID matches GPT-6, such as `gpt-6`, `gpt-6.1`, `gpt-6-mini`, `gpt-6.1-sol`, or a prefixed form like `hai-openai/gpt-6.1-sol`. Subagents, advisors, clones, print/JSON/headless/RPC output, and non-GPT-6 models such as `gpt-5`, `gpt-60`, and Gemini IDs never show the row.

The plugin reads the context estimate once for each eligible settled completion and compares the raw number with the threshold before display formatting. It never uses a context-window percentage, cumulative billed input, session token totals, output totals, per-turn token growth, or a reconstructed message count. An unknown or invalid sample neither triggers nor re-arms the warning, and it never substitutes a fabricated zero.

## Configuration

Plugin settings:

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Show the warning row. `false` clears the row and crossing state; no warning until enabled. |
| `thresholdTokens` | `272000` | Warning trigger on OMP's estimated used context, in tokens. Positive safe integer, minimum `1`, step `1`. |

Missing values use the declared defaults. Non-Boolean `enabled` values and thresholds that are fractional, non-finite, nonpositive, or unsafe are rejected. An invalid effective configuration produces no row and must not rewrite stored settings.

Settings resolve with the host's `getPluginSettings("gpt6-context-warning", ctx.cwd)` loader together with the manifest defaults. The plugin loads on session initialization and on session/cwd changes, and it does not poll configuration. Configuration edits take effect on the next such initialization, with an OMP restart supported as the deterministic application path.

## Limits

- Estimates are not billing. The row reflects OMP's current context estimate, not a provider invoice or exact provider request input. The warning is a generic context threshold; the text makes no billing claim.
- No speech, notifications, or model-side effects. The plugin never uses `notify`, toasts, transcript entries, `setStatus`, dialogs, sound, model tools, injected messages, or inference calls.
- An idle model change can leave the prior row visible until the next supported boundary. The plugin does not invent a subscription, wrap the setter, intercept `/model`, or poll to remove that limitation.
- A resumed session above threshold stays quiet until its first eligible settled completion. That first valid sample counts as an initial crossing.

## Development

```bash
bun install        # install development dependencies
bun run test       # focused tests for eligibility, samples, and lifecycle transitions
bun run typecheck  # type-check against the OMP extension API
```

Tests and type checking do not prove extension loading or interaction. For runtime behavior, link the plugin with `omp plugin link ./plugins/gpt6-context-warning`, restart OMP, and exercise the changed path.

The manifest permits `@oh-my-pi/pi-coding-agent` and `@oh-my-pi/pi-tui` at `^19.4.9`. `bun.lock` pins both development API dependencies to `19.6.1`. The target runtime is OMP 19.7.0.