# local-inference-status

Shows prompt processing progress for `omlx/*` and direct `splash/*` models in a row below the editor, next to the built-in status line. It is visible in Tern as well as in a plain terminal, because Tern only hosts the same OMP TUI.

## What it shows

Before the first streamed token, the row polls the model server every 500 ms. While oMLX reports `is_loading`, it shows loading elapsed time and, when the server has enough prior load measurements, an approximate progress meter:

```text
● loading ▰▰▰▰▰░░░░░░░░░░░░ ~41% 12s
```

The estimate divides elapsed loading time by the server's estimated total. oMLX omits its total estimate until at least two models have loaded successfully on that server. The meter caps at 99% while loading. It does not measure bytes loaded. Direct Splash `/status` only reports whether weights are restoring, so Splash shows elapsed time without a percentage.
When the model is not loading, oMLX prefill activity appears with its server-reported progress:

```text
● prefill ███████████████▊░░░░ 79% 24.6k / 31.2k tok · 12s · 524 tok/s · 13s left
```

The percentage, processed and total tokens, rate, and ETA come from oMLX `prefilling` entries, which advance in 2048-token chunks. If no loading or prefill activity appears, the row falls back to elapsed prefill time only.

After the first token arrives, the row switches to a decoding notice. For oMLX, polling continues against `generating` entries and the row adds the server-reported generation rate and generated token count:

```text
● first token 12.0s · decoding… · 54 tok/s · 527 tok
```

Direct Splash has no generation rate in `/status`, so its decoding row stays as the plain notice. At turn end the row stays as a retrospective summary for the last turn:

```text
✓ prefill 30,658 tok in 68.0s · 451 tok/s
✓ prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached
```

The retrospective rate counts `usage.input + usage.cacheWrite`, because cached prefix tokens are reused, not reprocessed.

## Boundaries

- The live row uses the server's `prefilling` progress. The server reports `total` as the full prompt, including cached prefix tokens, so a mostly cached prompt can jump to near 100% with a reported speed of 0. The retrospective row uses OMP's usage buckets instead, which separate uncached input from cache reads.
- With several requests prefilling on the same model, the row sticks to the first request seen for the turn, preferring the largest server-side elapsed time before tracking.
- The first streamed token may be hidden reasoning, so the retrospective interval is time to first token, not pure prefill time. It also includes queueing and model load on a cold start.
- Other providers, subagents, and non-TUI modes get no row. Direct Splash providers report prompt phases but not token prefill progress through the status fields this extension reads.
- The row does not persist anything.
- The live bar is a native `meter` node. Tern draws it as a bar; plain terminals paint the same node as 16 whole-cell blocks, so progress steps in whole cells there. Text beside the bar is styled with the live theme.

## Screenshots

Generated from the widget code, not captured from a live model server. The
surrounding chrome is hand-drawn with fake prompts to resemble a real
session: Tern frames use the editor card, plain-terminal frames use the
breadcrumb status line and bare prompt. The terminal frames paint the row
through pi-tui's terminal painters, so the meter is 16 whole-cell blocks.
Tern frames render the native tree, where the meter is a fractional-width
bar.

![Prefill row in a plain terminal](screenshots/terminal-prefill.png)

![Prefill row in Tern](screenshots/tern-prefill.png)

![Loading row in a plain terminal](screenshots/terminal-loading.png)

![Decoding row in a plain terminal](screenshots/terminal-decoding.png)

![Decoding row in Tern](screenshots/tern-decoding.png)

![Done row in Tern](screenshots/tern-done.png)

Regenerate with `bun run screenshots` from this directory. See `AGENTS.md`
for how generation works and what to inspect afterward.

## Configuration

Set `enabled` to `false` in the plugin settings to hide the row. Default is `true`. oMLX turns use the configured `baseUrl` and `tokenFile`. Direct Splash turns use the selected model's configured `baseUrl` and API credentials.

## Development

```bash
bun install --registry https://registry.npmjs.org
bun test --isolate
bun run typecheck
bun run screenshots
```

Verify runtime behavior by linking the plugin and restarting OMP:

```bash
omp plugin link ./plugins/local-inference-status
```

## Verification

Unit tests cover provider selection, provider and model switching (including mid-turn switches and `session_switch`/`session_clear`), oMLX loading and prefill parsing, `generating` decode-rate parsing and the first-token switch (including the retry `start` guard), Splash restoration status, and row rendering, including stubbed API polls through the extension handlers. A live capture against oMLX 0.8.9 confirmed the `prefilling` shape: `processed` advances in 2048-token steps, `speed` is processed over elapsed, and `eta` is the remaining time at that speed. A live capture during a generation confirmed the `generating` shape: `generated_tokens`, `tokens_per_second`, and decode-only `elapsed_seconds`. A live unload and reload probe confirmed `is_loading` and `loading_elapsed_seconds` for an oMLX model served by its Splash engine.
