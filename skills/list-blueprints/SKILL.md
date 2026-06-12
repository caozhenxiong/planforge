---
name: list-blueprints
description: List local PlanForge runs and saved blueprint plans in this workspace.
---

Use this skill when the user asks what blueprint workflows exist or wants to find prior dynamic workflow runs.

Use the plugin runtime from the plugin root:

```bash
npm run blueprint:list -- --cwd "<absolute workspace path>"
```

Summarize each run with its run id, derived preview status, plan path, preview path, visual `preview.html` path, visible thread ids when present, and unresolved risks if they are recorded by the main session.

For plugin installation checks, use:

```bash
npm run blueprint:list -- --cwd "<absolute workspace path>" --plugin-smoke
```

`--plugin-smoke` must start a fresh normal-user app-server, run `plugin/list` with the current workspace cwd, then call `plugin/read` with the discovered `marketplacePath` and `pluginName`, and finally call `skills/list` with `forceReload: true`. Treat duplicate candidates, wrong marketplace/source realpaths, disabled plugin or skills, stale `SKILL.md` metadata, stale skill file sha256, missing app-server `initialize.userAgent`, unsupported `forceReload`, unscoped `skills/list` errors, or `skills/list` errors that point at this plugin source/cache as `failed_stale_plugin_cache`.
