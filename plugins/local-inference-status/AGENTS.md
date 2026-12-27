# local-inference-status

Extension entry: `src/local-inference-status.ts` (named after the plugin, never `src/index.ts`).
Row rendering lives in `src/widget.tsx`, parsing and layout helpers in `src/core.ts`.

## Invariants

- The row shows only for `omlx` and `splash` providers, only for the main agent,
  only in TUI mode, and only when `enabled` is true.
- OMP has no model-change event. `stillCurrent()` re-checks `ctx.models.current()`
  against the turn's model in `refreshLive`, `pollActivity`, `message_update`, and
  `turn_end`. A provider or model switch mid-turn clears the row instead of
  showing decoding or retrospective stats for the old model. `session_switch`
  and `session_clear` also clear it. Preserve this when adding handlers.
  During decode, oMLX keeps polling `/admin/api/activity` for `generating`
  entries (rate and generated count); Splash decode shows the static row.
- oMLX polls the plugin `baseUrl` (`/admin/api/activity`). Direct Splash polls
  the selected model's `baseUrl` (`/status`) with its own credentials.
- Activity entries are filtered by exact model `id`, then by `request_id`
  once tracked. A request for this turn cannot be older than the turn itself
  (`turn_start` fires before dispatch), so selectors drop entries with
  `elapsed` beyond the turn age plus 2 seconds of clock slack. Without this,
  a concurrent session on the same model could be shown. Loading and Splash
  state are per-model, not per-request, and have no request id to filter by.

## Development

From this directory:

```bash
bun install --registry https://registry.npmjs.org
bun test --isolate
bun run typecheck
bun run screenshots
```

Verify runtime behavior by linking and restarting OMP:

```bash
omp plugin link ./plugins/local-inference-status
```

Bump `package.json#version` whenever installed content changes.

## Screenshots

`screenshots/*.png` and `*.svg` are generated from the code. Do not hand-edit
them, and do not capture them from a live model server.

Regenerate after any change to `src/widget.tsx` or `src/core.ts` row output:

```bash
bun run screenshots
```

Requires `rsvg-convert` (`brew install librsvg`) to rasterize SVG to PNG. The
script fails if `rsvg-convert` is missing or a PNG is not written.

How generation works, in `scripts/generate-screenshots.ts`:

- Fixtures are fixed inputs to the real widget functions (prefill snapshot,
  loading at 62 percent, decoding, done row).
- Terminal frames paint the widget through pi-tui's terminal painters
  (`paintNode`), so the meter renders as 16 whole-cell blocks.
- Tern frames render the native tree (`describeTree`) with a fractional-width
  meter, which is how Tern draws a `meter` node.
- The chrome is hand-drawn with fake prompts, per host: Tern frames use the
  editor card, context line, and status row; terminal frames use the
  breadcrumb status line and bare prompt line. The widget row itself is
  painted from code.

After regenerating, inspect every PNG. Confirm the prefill stats, the `~62%`
loading meter, the decoding line, and the done row, and confirm the terminal
frames use the breadcrumb chrome while Tern frames use the card. Commit the
regenerated PNG and SVG files together with the code change.
