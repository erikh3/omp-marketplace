# omp-marketplace

Personal [oh-my-pi](https://omp.sh) plugin marketplace.

Catalog: [`.omp-plugin/marketplace.json`](.omp-plugin/marketplace.json).

## OMP language servers

Start OMP from this repository root. [`.omp/lsp.json`](.omp/lsp.json) enables the native TypeScript server using the nested `speak-notifications` package manifest and its local TypeScript 7 compiler. Install that plugin's development dependencies before using LSP; the configuration does not install them.

After changing the configuration in a running session, ask OMP to run the LSP tool with `action: "reload", file: "*"`. Added workspace directories do not participate in server discovery; each checkout needs the configuration in its own session root.

## Add the marketplace

From GitHub:

```
/marketplace add erikh3/omp-marketplace
```

From a local git clone (point at the checkout directory):

```
/marketplace add ./omp-marketplace
```

CLI equivalents:

```
omp plugin marketplace add erikh3/omp-marketplace
omp plugin marketplace add ~/Personal/omp-marketplace
```

A local source is any path starting with `./`, `~/`, or `/` that contains
`.omp-plugin/marketplace.json`.

## Plugins

| Plugin | Description |
| --- | --- |
| [`speak-notifications`](plugins/speak-notifications) | Deliberate local speech notifications for the primary agent. Off by default; enable each session with `/speak on`. |
| [`plugins-bin-to-path`](plugins/plugins-bin-to-path) | Puts each enabled omp plugin's `bin/` directory on the Bash tool PATH, so bundled executables run by bare name under omp. |
| [`herdr-session-agent-name-sync`](plugins/herdr-session-agent-name-sync) | Keeps the current Herdr agent name synchronized with the omp session title. |
| [`herdr-interactive-tool-block`](plugins/herdr-interactive-tool-block) | Reports the Herdr pane as blocked while a rule says the agent is waiting on the user mid-execution, instead of leaving it stuck in `working`. Modular rules; a new rule is a single file. |
| [`obsidian-welcome`](plugins/obsidian-welcome) | Shows an animated Obsidian welcome widget only when omp runs inside an Obsidian vault. Includes daily-note status and recent notes. |
| [`context-injector`](plugins/context-injector) | Inject skills and arbitrary file contents into the LLM context at agent-start time. Supports `skill://` URIs, filesystem paths, and globs. |
| [`unslop-pr`](plugins/unslop-pr) | Conditional TTSR rules that flag common AI wording in PR writes and prompt an `unslop` review before retrying. |
| [`omp-permission-guard`](https://github.com/erikh3/omp-permission-guard) | External source (fork of `hank-warren/omp-permission-guard`, pinned to a reviewed commit). Classifier-based tool-approval gate (heuristic / guardian / hybrid). |
| [`git-commit-linter`](plugins/git-commit-linter) | Validates model-issued `git commit` messages against commitlint rules before Bash executes. Enforces Conventional Commits by default; defers to repository commitlint config when present. |
| [`worktree-manager`](plugins/worktree-manager) | Creates, lists, relocates, and removes durable Git worktrees through a backend-owned placement tool. Adds a one-time, non-blocking hint to use the tool when the agent stages or commits in the main worktree (silent inside linked worktrees). |
| [`github-comment-guard`](plugins/github-comment-guard) | Blocks replies to human-authored GitHub review comments while allowing bot replies and new top-level comments. |
| [`hai-proxy-companion`](plugins/hai-proxy-companion) | Shows HAI Proxy spend estimates and context growth below the prompt. Stops omp cleanly with a cap-hit message when HAI returns `DAILY_CAP_EXCEEDED`. |
| [`hai-jwt-retry`](plugins/hai-jwt-retry) | Retries the current turn when HAI Proxy returns an expired-JWT or invalid encrypted-content error. |
| [`sse-stream-retry`](plugins/sse-stream-retry) | Auto-continues the current turn when the model stream aborts with an `Error while iterating over SSE stream` failure. Immediate-first backoff ladder (0, 1, 3, 5, 10s), resets on recovery, then gives up. |
| [`gpt6-context-warning`](plugins/gpt6-context-warning) | Warns when the main OMP session's estimated used context reaches a configurable token threshold. Shows one compact row below the editor and suggests `/compact`. |
| [`qwen-worker`](plugins/qwen-worker) | Named local Qwen worker agent for bounded repository tasks. Uses a configurable `qwen` model role with an explicit built-in tool list; no MCP, memory, or advisor by default. Delegation guidance is a separate host instruction file, not shipped by this plugin. |

> **Vim mode is now built into omp.** The `pi-vim` plugin has been retired. Enable it with `tui.vimMode: true` in `~/.omp/agent/config.yml`, or toggle **Vim Editing Mode** under Interaction > Input in `/settings`. See the [keybindings docs](https://github.com/can1357/oh-my-pi/blob/main/docs/keybindings.md#vim-editing-mode) for the full key reference.

## Install a plugin

Pick a plugin from the table above and install it by `name@erikh3-omp-marketplace`:

```
/marketplace install <name>@erikh3-omp-marketplace
```

CLI equivalent:

```
omp plugin install <name>@erikh3-omp-marketplace
```

The marketplace suffix (`erikh3-omp-marketplace`) is the `name` field in
[`.omp-plugin/marketplace.json`](.omp-plugin/marketplace.json), not the repo name.

Restart the session after installing: extension modules load at startup.

See each plugin's own README for configuration.

## Development

Both marketplace paths above install a **snapshot**: `install` copies the plugin
into omp's cache (`~/.omp/plugins/cache/`) and symlinks it into `node_modules`,
so later edits to your working copy are **not** reflected — even when the
marketplace source is a local clone. To pick up edits you would re-run
`omp plugin upgrade <name>@erikh3-omp-marketplace`.

For iterating on plugin code, link the working directory instead — omp then runs
it live from your checkout:

```
omp plugin link ./plugins/<name>
```

This symlinks `~/.omp/plugins/node_modules/<name>` → your checkout, so edits load
directly. Restart the session after linking or after any edit: extension modules
load at startup. See [`plugins/<name>/README.md`](plugins) for per-plugin dev
commands (typecheck, etc.).

For the full command set (scopes, upgrade, enable/disable, uninstall), see the
[omp marketplace docs](https://github.com/can1357/oh-my-pi/blob/main/docs/marketplace.md).

### Plugin development dependencies

Each plugin has its own `bun.lock`. Public contributors install with the public
registry, from the plugin directory:

```sh
bun install --registry https://registry.npmjs.org
```

On this host, the SAP mirror is used only through an explicit `--registry` flag
with the mirror URL from `~/.npmrc`, never through a committed `.npmrc` or
`bunfig.toml`. Committed lockfiles are generated against the public registry.
