---
name: primary-theme
description: Manage, apply, diagnose, restore, or customize the Primary Theme (Obsidian Port by Cecilia May) in Google Antigravity 2.0. Activate when the user asks to check theme status, reapply after an Antigravity update, restore default Antigravity styling, rebuild CSS modules, or use optional CDP live hot-reload.
---

# Primary Theme for Antigravity 2.0

This skill manages the **Primary Theme** port for **Google Antigravity 2.0** (adapted from Cecilia May's [`primary-theme/obsidian`](https://github.com/primary-theme/obsidian) under GPL-3.0).

## How Injection Works

- **Primary daily flow (Static `app.asar` patch):** Antigravity 2.0 does not open a CDP debug port (`DevToolsActivePort`) under normal launch. `primary-cli.mjs install` / `reapply` bundles `src/*.css`, saves a version-isolated clean backup under `dist/backups/<version>/`, injects inline CSS into `app.asar` (`dist/preload.js`), updates `Info.plist` integrity hash, ad-hoc signs the app bundle, and records `dist/patch-state.json`.
- **Update Sentinel (`hooks.json`):** `scripts/session-start-hook.mjs` runs a fast (<20ms) read-only check on `SessionStart`. It stays silent when the theme is active or intentionally restored, and only surfaces a markdown notice if an Antigravity update overwrote an active patch.
- **Optional CDP / DevTools live mode:** `apply`, `watch`, `remove`, `copy`, `autostart`, and `unautostart` talk to Chromium DevTools (`DevToolsActivePort`) and only work if Antigravity was launched with `--remote-debugging-port`.

## Directory Layout

Relative to this skill's plugin root (`../..`):
- `src/01-palettes.css` — Light & Dark warm nostalgia palettes (`--color-l-*`, `--color-d-*`) and Antigravity 2.0 Onyx variable overrides
- `src/02-typography-markdown.css` — Bauhaus semantic emphasis (`strong` red, `em` blue, `a` yellow, `h1-h6` hierarchy, blockquotes, lists, checklists)
- `src/03-tactile-components.css` — 3D toy keycap buttons, composer frame, round action buttons, toggle switches, and borderless 3D `:focus-visible` lift
- `src/04-code-syntax.css` — Fenced code blocks, inline code pills, `<kbd>` keycaps, and 19 Prism `--syntax-*` tokens
- `src/05-callouts-tables.css` — GitHub alerts / callout cards and striped markdown tables
- `src/06-sidebar-animations.css` — 6-color Bauhaus rainbow sidebar cycle, seamless hover action masking, and spring popup animations
- `build.mjs` — Deterministic CSS bundler (`dist/primary-antigravity.css`, `dist/devtools-inject.js`, `dist/theme-seeds.json`)
- `patch-app.mjs` — Version-safe `app.asar` inspector, backup/restore manager, and static patcher
- `primary-cli.mjs` — Unified CLI for status/diagnostics, static install/reapply/restore, plugin symlinking, and optional CDP live mode
- `scripts/session-start-hook.mjs` — Read-only `SessionStart` update sentinel

## Common Operations

Resolve `<PLUGIN_ROOT>` as the parent directory two levels up from `skills/primary-theme/SKILL.md`:

| User Intent | Command |
| :--- | :--- |
| **Check theme status, backups & diagnostics** | `node "<PLUGIN_ROOT>/primary-cli.mjs" status` |
| **Install / reapply theme (or rebuild & apply after editing `src/*.css`)** | `node "<PLUGIN_ROOT>/primary-cli.mjs" reapply` *(restart Antigravity `Cmd+Q` afterwards)* |
| **Restore original Antigravity styling** | `node "<PLUGIN_ROOT>/primary-cli.mjs" restore` *(version-matched clean backup)* |
| **Symlink `~/.gemini/config/plugins/primary-theme` to repo** | `node "<PLUGIN_ROOT>/primary-cli.mjs" link-plugin` |
| **Rebuild `dist/` artifacts only** | `node "<PLUGIN_ROOT>/primary-cli.mjs" build` |
| **CDP live hot-reload (requires `--remote-debugging-port`)** | `node "<PLUGIN_ROOT>/primary-cli.mjs" apply` / `watch` / `remove` |
| **Copy DevTools one-paste snippet to clipboard** | `node "<PLUGIN_ROOT>/primary-cli.mjs" copy` |
| **Disable macOS CDP LaunchAgent** | `node "<PLUGIN_ROOT>/primary-cli.mjs" unautostart` |
