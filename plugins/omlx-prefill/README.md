# omlx-prefill

Shows prompt processing progress for `omlx/*` models in a row below the editor, next to the built-in status line. It is visible in Tern as well as in a plain terminal, because Tern only hosts the same OMP TUI.

## What it shows

While a turn waits for its first streamed token, the row ticks with elapsed time and, once a prefill rate is learned for that model, an estimated percentage against the estimated prompt size:

```text
omlx prefill 12.3s · ███████░░░░░░░░░ 42% est.
```

After the first token arrives, the row switches to a decoding notice. At turn end it stays as a retrospective summary for the last turn:

```text
omlx prefill 30,658 tok in 68.0s · 451 tok/s
omlx prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached
```

The retrospective rate counts `usage.input + usage.cacheWrite`, because cached prefix tokens are reused, not reprocessed.

## Boundaries

- OMP and the server emit no prefill progress events. The percentage is an estimate from elapsed time and the last completed turn's rate for the same model, capped at 99% until the first token. The first turn for a model shows elapsed time only.
- The first streamed token may be hidden reasoning, so the boundary is time to first token, not pure prefill time. The measured interval also includes queueing and model load on a cold start.
- Only `omlx` provider models are shown. Other providers, subagents, and non-TUI modes get no row.
- The learned rate is kept in memory only and resets on restart.
- The entry file must keep the plugin name (`src/omlx-prefill.ts`). OMP names an `index.ts` extension module after its parent directory, so `src/index.ts` shows as `src` in the Extension Control Center.

## Configuration

Set `enabled` to `false` in the plugin settings to hide the row. Default is `true`.

## Development

```bash
bun install --registry https://registry.npmjs.org
bun test --isolate
bun run typecheck
```
Verify runtime behavior by linking the plugin and restarting OMP:

```bash
omp plugin link ./plugins/omlx-prefill
```

## Verification
Smoke-tested in a Tern pane with `omlx/Muse-Glimmer-1.5-30B-INT4-Q4_K` on OMP 19.8.9. The event flow the row depends on was confirmed: first `message_update` at 426ms on a warm model, `turn_end` usage with 30,240 cached tokens, then a second turn with a learned rate. Tern capture shows only the transcript, not the composer, so the row itself was verified through the unit tests for its placement and rendering, not visually.
