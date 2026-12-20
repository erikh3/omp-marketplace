# obsidian-welcome

Animated Obsidian-aware startup widget for omp.

![Animated omp Obsidian welcome screen](assets/welcome.gif)

The plugin activates only when the omp working directory is inside an Obsidian vault. It finds the nearest ancestor containing `.obsidian`, so sessions started in vault subdirectories work without project configuration. It does not call the Obsidian CLI, because on desktop that command launches the full Obsidian app when it is not already running. The widget appears only on a fresh session, that is a session with no recorded messages yet. It does not appear in a resumed or already-active session.

The widget shows:

- A three-second purple gradient and shine animation over the Obsidian logo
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

Regenerate the README animation from the fake vault in `demo-vault/`. The script requires ImageMagick (`brew install imagemagick`).

```text
bun run demo
```

The generator renders the real welcome component into deterministic SVG frames and uses ImageMagick to create `assets/welcome.gif`. It does not record the desktop or require manual capture.

## Changes in 0.1.2

- Port the startup widget to OMP 19's rows API and width utilities.

## Changes in 0.1.3

- Show the welcome widget only for sessions without recorded messages.
- Bind `ui.requestRender` when passing it to `playIntro`, restore OMP width and truecolor handling, and add tests.
