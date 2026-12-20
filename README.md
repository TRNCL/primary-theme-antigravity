<p align="center">
  <img src="./assets/logo.svg" width="112" height="112" alt="Primary Theme for Antigravity Logo" />
</p>

<h1 align="center">Primary Theme for Google Antigravity 2.0</h1>

<p align="center">
  <strong>Comfy, playful, tactile Bauhaus & IKEA wooden-toy inspired theme for Google Antigravity 2.0</strong><br/>
  <em>An unofficial community port of <a href="https://github.com/primary-theme/obsidian">Primary for Obsidian</a> by <a href="https://github.com/ceciliamay">Cecilia May</a></em>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/License-GPL%20v3-BF3F36?style=for-the-badge&labelColor=593E21" /></a>
  <a href="https://github.com/primary-theme/obsidian"><img alt="Upstream: Primary for Obsidian" src="https://img.shields.io/badge/Upstream-Primary%20for%20Obsidian-D79719?style=for-the-badge&labelColor=593E21" /></a>
  <a href="https://ko-fi.com/ceciliamay"><img alt="Support Cecilia May on Ko-fi" src="https://img.shields.io/badge/Ko--fi-Support%20Cecilia%20May-22729B?style=for-the-badge&labelColor=593E21" /></a>
</p>

---

## ✨ Overview

**Primary Theme for Antigravity 2.0** brings the signature warmth, Bauhaus primary accents, and 3D tactile keycap physics of **Cecilia May's** award-winning [Primary for Obsidian](https://github.com/primary-theme/obsidian) to **Google Antigravity 2.0**:

- 🎨 **Dual Warm Nostalgia Palettes**:
  - **Light Mode**: Aged magazine cream (`#FAF6F0`), warm oatmeal sidebar (`#EEE7DD`), espresso ink (`#432E14`), and **Bauhaus Red (`#BF3F36`)** primary accent.
  - **Dark Mode**: Warm cocoa walnut (`#211B16`), deep espresso sidebar (`#1C1712`), parchment ink (`#D7C0A3`), and **Bauhaus Yellow (`#F4B943`)** primary accent.
- 🖍️ **Semantic Bauhaus Markdown Typography**:
  - **Bold (`strong`)** in Bauhaus Red, *Italics (`em`)* in Bauhaus Blue, and [Links](https://primary-theme.github.io/) in Bauhaus Yellow with warm wavy underlines.
- 🧸 **3D Tactile Toy Keycap Physics**:
  - Multi-layered specular top highlights, 1px warm contours, and recessed bottom lips on buttons, round composer action pills, cards, `<kbd>` keycaps, and recessed toggle switch grooves.
  - Borderless 3D keycap elevation on keyboard `:focus-visible` navigation (zero container clipping).
- 🌈 **6-Color Bauhaus Rainbow Sidebar**:
  - Automatic 6-color cycle (Red → Orange → Yellow → Green → Blue → Purple) across project folders and conversation list indicators with seamless alpha-masked hover actions.
- 💻 **Unified Code Blocks & 19 Prism Syntax Tokens**:
  - Clean single-layer code cards with oatmeal language headers and complete `--syntax-*` token mapping for Light & Dark modes.

---

## 📦 Installation

### Option 1: Install as an Antigravity 2.0 Plugin (Recommended)

Clone this repository and link it into your global Antigravity plugins directory (or clone directly to `~/.gemini/config/plugins/primary-theme`):

```bash
git clone https://github.com/TRNCL/primary-theme-antigravity.git
cd primary-theme-antigravity
node ./primary-cli.mjs link-plugin
```

Then apply the theme patch:

```bash
node ./primary-cli.mjs reapply
```

Restart Antigravity (`Cmd+Q` and reopen) to see the theme.

Once installed:
1. Enable **Primary Theme for Antigravity** under **Customizations → Plugins** if needed.
2. The bundled `SessionStart` hook (`hooks.json`) runs a lightweight read-only update sentinel (<20ms) that alerts you only if an Antigravity update overwrote an active theme patch.
3. You can also ask the agent in chat at any time:
   - *"Check Primary Theme status and diagnostics"*
   - *"Reapply Primary Theme after an Antigravity update"*
   - *"Restore default Antigravity styling"*

---

### Option 2: Standalone CLI / Optional Live Hot-Reload

```bash
# Daily static app.asar patch workflow (no debug port required):
node ./primary-cli.mjs status    # Inspect app patch status, backups & diagnostics
node ./primary-cli.mjs reapply   # Build CSS, backup clean app.asar/Info.plist & patch
node ./primary-cli.mjs restore   # Restore version-matched clean Antigravity backup

# Optional CDP live hot-reload (requires launching Antigravity with --remote-debugging-port):
node ./primary-cli.mjs apply     # Inject theme into running debuggable windows
node ./primary-cli.mjs watch     # Watch src/*.css and hot-reload changes
node ./primary-cli.mjs copy      # Copy self-contained snippet for DevTools Console
node ./primary-cli.mjs remove    # Remove live-injected theme
```

---

## 🔄 Updating Antigravity (Why In-App Updates Fail)

> [!WARNING]
> **In-app updates (`Check for Updates` / auto-update) will fail while the static `app.asar` patch is applied.**

### Why can't I update inside Antigravity?

1. **Ad-hoc re-signing breaks Squirrel.Mac validation:** Under normal launch, Antigravity 2.0 does not open a CDP debug port, so the static patch injects CSS into `Contents/Resources/app.asar` (`dist/preload.js`), updates the `ElectronAsarIntegrity` SHA-256 hash in `Contents/Info.plist`, and re-signs `/Applications/Antigravity.app` with a local **ad-hoc** signature (`codesign --force --deep --sign -`).
2. **Designated code requirement mismatch:** When Antigravity's built-in updater (**Squirrel.Mac** / **ShipIt**) downloads a new official release signed by Google's Developer ID, macOS validates the new bundle against the currently running app's **designated code requirement**. Because the patched app is ad-hoc signed rather than signed with Google's official Developer ID, validation fails with:
   ```text
   [AutoUpdater] Error: Code signature at URL .../com.google.antigravity.ShipIt/.../Antigravity.app/ did not pass validation: code failed to satisfy specified code requirement(s)
   ```
3. **Even after `restore`:** Running `node ./primary-cli.mjs restore` restores the original `app.asar` and `Info.plist`, but the app bundle remains ad-hoc signed until replaced by an officially signed, notarized build.

### How to update cleanly (One-Click Script for macOS)

Use the included one-click updater [`scripts/update-antigravity.command`](./scripts/update-antigravity.command) (you can double-click it in Finder or copy it to your Desktop):

```bash
# Optional dry-run check:
./scripts/update-antigravity.command --check

# Update Antigravity & automatically reapply Primary Theme:
./scripts/update-antigravity.command
```

What it does:
- Reuses Antigravity's cached `~/Library/Caches/com.google.antigravity/pending/Antigravity.zip` (with SHA-512 verification against `update-info.json`), or downloads the official package URL logged in `~/Library/Logs/Antigravity/main.log`.
- Verifies the extracted new `Antigravity.app` official code signature (`codesign --verify --deep`).
- Gracefully quits Antigravity, swaps `/Applications/Antigravity.app` atomically (rolling back on failure), clears quarantine attributes, and cleans up the pending cache.
- Automatically runs `node primary-cli.mjs reapply` if `dist/patch-state.json` records `status: "installed"`, then relaunches Antigravity.

*(Manual alternative: download the latest notarized build from [antigravity.google/releases](https://antigravity.google/releases), replace `/Applications/Antigravity.app`, and run `node ./primary-cli.mjs reapply`.)*

---

## 🗂️ Architecture

```text
primary-theme/
├── plugin.json                      # Antigravity 2.0 Plugin manifest
├── hooks.json                       # SessionStart update sentinel hook
├── assets/
│   └── logo.svg                     # 3D Bauhaus toy block plugin icon
├── scripts/
│   ├── session-start-hook.mjs       # Read-only SessionStart update sentinel (<20ms)
│   └── update-antigravity.command   # One-click macOS updater + automatic theme reapply
├── skills/
│   └── primary-theme/
│       └── SKILL.md                 # Agent skill for managing & customizing the theme via chat
├── src/
│   ├── 01-palettes.css              # Light/Dark palettes & Onyx surface variable mappings
│   ├── 02-typography-markdown.css   # Headings, bold/italic/link colors, lists & blockquotes
│   ├── 03-tactile-components.css    # 3D buttons, composer, switches & borderless focus lift
│   ├── 04-code-syntax.css           # Fenced code cards, inline code, <kbd> & Prism tokens
│   ├── 05-callouts-tables.css       # Callout alerts & markdown tables
│   └── 06-sidebar-animations.css    # 6-color rainbow sidebar & popup spring animations
├── dist/
│   ├── primary-antigravity.css      # Compiled single-file stylesheet
│   ├── devtools-inject.js           # Self-contained console injection script
│   └── theme-seeds.json             # Theme seed metadata
├── build.mjs                        # Zero-dependency CSS bundler
├── primary-cli.mjs                  # Unified CLI (status/reapply/restore/link-plugin & optional CDP)
├── patch-app.mjs                    # Version-safe app.asar inspector, backup/restore & patcher
└── LICENSE                          # GNU General Public License v3.0 (GPL-3.0)
```

---

## 🩵 Credits & License

- **Original Theme Creator**: [**Cecilia May**](https://github.com/ceciliamay) — Author and designer of [**Primary for Obsidian**](https://github.com/primary-theme/obsidian) ([Website](https://primary-theme.github.io/) · [Support Cecilia May on Ko-fi](https://ko-fi.com/ceciliamay)).
- **Disclaimer**: This project is an **unofficial community port** created for **Google Antigravity 2.0**. Please do **not** report Antigravity-specific layout issues to the upstream Obsidian repository.
- **License**: Distributed under the [**GNU General Public License v3.0 (GPL-3.0)**](./LICENSE), in full compliance with upstream licensing terms.
