# obsidian-welcome

Animated Obsidian-aware startup widget for omp.

TUI:

![Animated omp Obsidian welcome screen in the plain TUI](assets/welcome-tui.gif)

Tern:

![Animated omp Obsidian welcome screen in Tern](assets/welcome-tern.gif)

Two layouts ship. The plain TUI version is a bordered card with the gradient logo drawn as block glyphs, tuned for the terminal painter. The Tern version is a borderless panel with the real Obsidian logo as an animated image (one 2.4s shine sweep at startup, then static), plain text section heads, and per-day dailies columns. The plugin picks by whether the host renders natively (`nativeRendering()`), so a Tern pane that falls back to the terminal renderer switches to the TUI layout.

The widget shows:

- The Obsidian logo: a three-second purple gradient and shine animation over the block-glyph logo in the plain TUI, and the real logo as an animated image with one shine sweep in Tern
- The detected vault name and current subdirectory when below the vault root
- The active model and provider
- Daily-note status for the last seven days
- Five most recently edited Markdown notes with their edit age
- OMP input shortcuts

Files under `Private/` never appear in recent edits. The widget disappears on first input and releases its animation timer.

## Install

```text
omp plugin install obsidian-welcome@erikh3-omp-marketplace
```

Restart omp after installation. The plugin needs no project-local extension.

Disable omp's built-in welcome screen in the vault's `.omp/config.yml` to show only the Obsidian widget:

```yaml
startup:
  quiet: true
```

## Development

```text
bun install
bun run typecheck
omp plugin link ./plugins/obsidian-welcome
```

Regenerate both README animations from the fake vault in `demo-vault/`. The generator renders the real welcome trees into deterministic SVG frames and assembles the GIFs. ImageMagick (`brew install imagemagick`) is used when present; otherwise `rsvg-convert` and `ffmpeg` (`brew install librsvg ffmpeg`) assemble them.

```text
bun run demo
```

The TUI GIF paints the tree through pi-tui's terminal painter. The Tern GIF renders the described native tree. Neither records the desktop or requires manual capture.

## Changes in 0.3.2

- Replace the hand-drawn rows renderer with a native pi-tui JSX widget. The plain TUI version is a bordered card with the gradient block-glyph logo; the Tern version is a borderless panel with the real Obsidian logo (`assets/obsidian-logo.svg`) as an animated image blob, plain text section heads, per-day dailies columns, and a full-width 3x2 recent-edits grid. Layout scales by viewport width. Selection follows `nativeRendering()`, so a Tern fallback switches to the TUI layout. Tern uses only `row`/`col`/`text`/`kbd`/`rule`/`image` nodes, after sections, badges, canvas and `ansi` proved unreliable in native layout.
- Generate `assets/welcome-tui.gif` and `assets/welcome-tern.gif` from the two trees; `bun run demo` falls back to rsvg-convert plus ffmpeg when ImageMagick is absent.

## Changes in 0.1.2

- Port the startup widget to OMP 19's rows API and width utilities.

## Changes in 0.1.3

- Show the welcome widget only for sessions without recorded messages.
- Bind `ui.requestRender` when passing it to `playIntro`, restore OMP width and truecolor handling, and add tests.
