# plugins-bin-to-path

Puts each enabled plugin's `bin/` directory on the Bash `PATH`, so bundled
executables such as `bg-gradle` and `session-inspect` run by bare name under omp.

Claude Code puts plugin `bin/` directories on the Bash `PATH` automatically.
OMP does not. This plugin restores that behavior for OMP, for both user and
project plugins: it calls `getEnabledPlugins(ctx.cwd)`, which enumerates the
user plugins root and, when a project anchor exists, the project root at
`<projectAnchor>/.omp/plugins`. Project entries shadow user entries with the
same package name.

## Install

```
bun i
bun run typecheck   # tsc --noEmit
omp plugin link ./plugins/plugins-bin-to-path
```

Restart omp after linking.

## Design rationale

OMP's Bash executor gets its base environment from a process-wide cached
`getShellConfig()` object. Mutating only `process.env.PATH` is insufficient
because the shell environment was captured before extensions loaded.

The extension discovers enabled plugins through `getEnabledPlugins(ctx.cwd)`
on `session_start`, so user and project plugins are both covered without
hand-built root resolution. It updates both environment locations:

1. `pi.pi.settings.getShellConfig().env.PATH` supplies the Bash tool and `!`
   commands.
2. `process.env.PATH` supplies eval kernels and children spawned directly by
   extensions.

The cached shell configuration is shared by every session in the process.
Normal subagents therefore inherit the modified PATH. Restricted and plan-mode
subagents also receive it even though omp intentionally does not load extensions
inside those sessions.

The mutation is idempotent. Existing PATH entries retain their order, and each
enabled plugin `bin/` directory is added at most once.

## Changes in 1.2.0

- Discover plugins with `getEnabledPlugins(ctx.cwd)` instead of reading `installed_plugins.json` and `omp-plugins.lock.json` directly, so project-scoped plugins are included.
