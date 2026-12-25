# omlx-prefill

Shows prompt processing progress for `omlx/*` models in a row below the editor, next to the built-in status line. It is visible in Tern as well as in a plain terminal, because Tern only hosts the same OMP TUI.

## What it shows

While a turn waits for its first streamed token, the row polls `GET /admin/api/activity` on the oMLX server (every 500 ms) and shows the server's own prefill progress for the current model:

```text
● prefill ███████████████▊░░░░ 79% · 24.6k / 31.2k tok · 12.0s · 524 tok/s · 13.0s left
```

The percentage, processed and total tokens, rate, and ETA come from the server's `prefilling` entries, which advance in 2048-token chunks. If the server is unreachable, returns 401 or 403, or has no prefill entry for the model yet, the row falls back to elapsed time only. It never estimates a percentage.

After the first token arrives, the row switches to a decoding notice. At turn end it stays as a retrospective summary for the last turn:

```text
✓ prefill 30,658 tok in 68.0s · 451 tok/s
✓ prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached
```

The retrospective rate counts `usage.input + usage.cacheWrite`, because cached prefix tokens are reused, not reprocessed.

## Boundaries

- The live row uses the server's `prefilling` progress. The server reports `total` as the full prompt, including cached prefix tokens, so a mostly cached prompt can jump to near 100% with a reported speed of 0. The retrospective row uses OMP's usage buckets instead, which separate uncached input from cache reads.
- With several requests prefilling on the same model, the row sticks to the first request seen for the turn, preferring the largest server-side elapsed time before tracking.
- The first streamed token may be hidden reasoning, so the retrospective interval is time to first token, not pure prefill time. It also includes queueing and model load on a cold start.
- Only `omlx` provider models are shown. Other providers, subagents, and non-TUI modes get no row.
- The row does not persist anything.
- The live bar is a native `meter` node. Tern draws it as a bar; plain terminals paint the same node as 16 whole-cell blocks, so progress steps in whole cells there. Text beside the bar is styled with the live theme.

## Configuration

Set `enabled` to `false` in the plugin settings to hide the row. Default is `true`.

Set `baseUrl` to the oMLX server base URL. Default is `http://127.0.0.1:8584`; a trailing `/v1` is stripped. Set `tokenFile` to the file containing the oMLX API key used to authorize `/admin/api/activity`. Default is `~/.config/secret/olmx.token`, the same file the `omlx` provider reads.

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

Unit tests cover activity parsing, request selection, and rendering, including a stubbed `/admin/api/activity` poll through the extension handlers. A live capture against oMLX 0.8.9 confirmed the `prefilling` shape: `processed` advances in 2048-token steps, `speed` is processed over elapsed, and `eta` is the remaining time at that speed.
