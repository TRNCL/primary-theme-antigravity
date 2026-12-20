#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

APP_PATH="/Applications/Antigravity.app"
PLIST_PATH="$APP_PATH/Contents/Info.plist"
CACHE_DIR="$HOME/Library/Caches/com.google.antigravity"
PENDING_DIR="$CACHE_DIR/pending"
PENDING_ZIP="$PENDING_DIR/Antigravity.zip"
PENDING_INFO="$PENDING_DIR/update-info.json"
MAIN_LOG="$HOME/Library/Logs/Antigravity/main.log"

# Resolve Primary Theme repo directory dynamically (works from repo/scripts or when copied elsewhere)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "$SCRIPT_DIR/../primary-cli.mjs" ]]; then
  THEME_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
elif [[ -f "$HOME/.gemini/config/plugins/primary-theme/primary-cli.mjs" ]]; then
  THEME_DIR="$HOME/.gemini/config/plugins/primary-theme"
else
  THEME_DIR="$HOME/.gemini/config/plugins/primary-theme"
fi
THEME_CLI="$THEME_DIR/primary-cli.mjs"
THEME_STATE="$THEME_DIR/dist/patch-state.json"

DRY_RUN=0
if [[ "${1:-}" == "--check" || "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

TMP_DIR=""
cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

log() {
  printf '%s\n' "$*"
}

fail() {
  printf '\n❌ %s\n' "$*" >&2
  exit 1
}

compare_versions() {
  node -e '
    const parse = (v) => String(v).replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
    const a = parse(process.argv[1]);
    const b = parse(process.argv[2]);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const da = a[i] || 0;
      const db = b[i] || 0;
      if (da > db) { console.log(1); process.exit(0); }
      if (da < db) { console.log(-1); process.exit(0); }
    }
    console.log(0);
  ' "$1" "$2"
}

verify_pending_sha512() {
  local zip_path="$1"
  local info_path="$2"
  [[ -f "$info_path" ]] || return 0
  node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const info = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    if (!info.sha512) process.exit(0);
    const hash = crypto.createHash("sha512").update(fs.readFileSync(process.argv[1])).digest("base64");
    if (hash !== info.sha512) {
      console.error(`SHA-512 不匹配:\n  期望: ${info.sha512}\n  实际: ${hash}`);
      process.exit(1);
    }
  ' "$zip_path" "$info_path"
}

read_zip_version() {
  local zip_path="$1"
  unzip -p "$zip_path" "Antigravity.app/Contents/Info.plist" 2>/dev/null \
    | plutil -extract CFBundleShortVersionString raw -o - - 2>/dev/null || true
}

find_latest_log_update() {
  [[ -f "$MAIN_LOG" ]] || return 0
  node -e '
    const fs = require("fs");
    const text = fs.readFileSync(process.argv[1], "utf8");
    const re = /Found version\s+([0-9]+(?:\.[0-9]+)+)\s+\(url:\s+(https:\/\/[^\s)]+)\)/g;
    let match;
    let last = null;
    while ((match = re.exec(text)) !== null) {
      last = { version: match[1], url: match[2] };
    }
    if (last) console.log(`${last.version}\t${last.url}`);
  ' "$MAIN_LOG"
}

log "=========================================="
log "  Antigravity 一键更新工具"
log "=========================================="

command -v node >/dev/null 2>&1 || fail "未找到 node，请确认 PATH 中包含 Node.js。"
[[ -d "$APP_PATH" && -f "$PLIST_PATH" ]] || fail "未找到已安装的 Antigravity：$APP_PATH"

CURR_VER=$(plutil -extract CFBundleShortVersionString raw -o - "$PLIST_PATH" 2>/dev/null || true)
[[ -n "$CURR_VER" ]] || fail "无法读取当前 Antigravity 版本。"
log "当前版本: v$CURR_VER"

TMP_DIR=$(mktemp -d /tmp/agy-update.XXXXXX)
ZIP_TO_INSTALL=""
NEW_VER=""
USED_PENDING_CACHE=0

if [[ -f "$PENDING_ZIP" ]]; then
  PENDING_VER=$(read_zip_version "$PENDING_ZIP")
  if [[ -n "$PENDING_VER" ]] && [[ "$(compare_versions "$PENDING_VER" "$CURR_VER")" -eq 1 ]]; then
    log "检测到本地已缓存更新包: v$PENDING_VER"
    log "正在校验缓存包 SHA-512..."
    verify_pending_sha512 "$PENDING_ZIP" "$PENDING_INFO" || fail "缓存更新包校验失败，请删除 $PENDING_DIR 后重开 Antigravity 重新下载。"
    ZIP_TO_INSTALL="$PENDING_ZIP"
    NEW_VER="$PENDING_VER"
    USED_PENDING_CACHE=1
  else
    log "本地缓存包版本 (${PENDING_VER:-未知}) 不高于当前版本 v$CURR_VER，检查日志中的更新记录..."
  fi
fi

if [[ -z "$ZIP_TO_INSTALL" ]]; then
  LOG_MATCH=$(find_latest_log_update)
  if [[ -n "$LOG_MATCH" ]]; then
    LOG_VER="${LOG_MATCH%%$'\t'*}"
    LOG_URL="${LOG_MATCH#*$'\t'}"
    if [[ "$(compare_versions "$LOG_VER" "$CURR_VER")" -eq 1 ]]; then
      log "在日志中发现新版本: v$LOG_VER"
      if [[ "$DRY_RUN" -eq 1 ]]; then
        log "[检查模式] 可从以下地址下载: $LOG_URL"
        exit 0
      fi
      log "正在下载官方更新包..."
      ZIP_TO_INSTALL="$TMP_DIR/Antigravity.zip"
      curl -fL --progress-bar -o "$ZIP_TO_INSTALL" "$LOG_URL" || fail "下载更新包失败：$LOG_URL"
      NEW_VER=$(read_zip_version "$ZIP_TO_INSTALL")
      [[ -n "$NEW_VER" ]] || fail "下载的更新包无效（无法读取版本号）。"
    fi
  fi
fi

if [[ -z "$ZIP_TO_INSTALL" ]]; then
  log "ℹ️  当前未检测到比 v$CURR_VER 更新的安装包。"
  log "   请先打开 Antigravity 停留几秒让其自动触发检查更新，"
  log "   或前往 https://antigravity.google/releases 手动下载。"
  exit 0
fi

log "准备更新: v$CURR_VER -> v$NEW_VER"

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "[检查模式] 安装包、版本校验与 Primary Theme 状态检查通过，未执行实际替换。"
  exit 0
fi

log "⏳ 正在解压并校验新版本..."
ditto -xk "$ZIP_TO_INSTALL" "$TMP_DIR"
NEW_APP="$TMP_DIR/Antigravity.app"
[[ -x "$NEW_APP/Contents/MacOS/Antigravity" ]] || fail "解压后的安装包不完整：$NEW_APP"
codesign --verify --deep "$NEW_APP" >/dev/null 2>&1 || fail "新版本代码签名校验未通过，已取消替换。"

if pgrep -x "Antigravity" >/dev/null 2>&1; then
  log "⏳ 正在退出正在运行的 Antigravity..."
  osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true

  for _ in {1..30}; do
    if ! pgrep -x "Antigravity" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done

  if pgrep -x "Antigravity" >/dev/null 2>&1; then
    pkill -TERM -x "Antigravity" >/dev/null 2>&1 || true
    for _ in {1..10}; do
      if ! pgrep -x "Antigravity" >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
  fi

  if pgrep -x "Antigravity" >/dev/null 2>&1; then
    fail "Antigravity 未能正常退出，请先手动 Cmd+Q 退出后再双击本脚本。"
  fi
fi

log "⏳ 正在替换 $APP_PATH ..."
BACKUP_OLD_APP="$TMP_DIR/Antigravity.old.app"
mv "$APP_PATH" "$BACKUP_OLD_APP"
if ! mv "$NEW_APP" "$APP_PATH"; then
  mv "$BACKUP_OLD_APP" "$APP_PATH" >/dev/null 2>&1 || true
  fail "替换 $APP_PATH 失败，已回滚原版本。"
fi

xattr -dr com.apple.quarantine "$APP_PATH" >/dev/null 2>&1 || true

if [[ "$USED_PENDING_CACHE" -eq 1 ]]; then
  rm -rf "$PENDING_DIR" "$CACHE_DIR/update.zip"
fi

if [[ -f "$THEME_CLI" && -f "$THEME_STATE" ]]; then
  THEME_SHOULD_REAPPLY=$(node -e '
    const fs = require("fs");
    try {
      const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      console.log(s.status === "installed" ? "1" : "0");
    } catch {
      console.log("0");
    }
  ' "$THEME_STATE")

  if [[ "$THEME_SHOULD_REAPPLY" == "1" ]]; then
    log "🎨 检测到 Primary Theme 已启用，正在自动重新应用主题补丁..."
    if ! node "$THEME_CLI" reapply; then
      log "⚠️  Primary Theme 重新应用失败，但 Antigravity v$NEW_VER 已成功安装。"
    fi
  fi
fi

log "🚀 正在启动 Antigravity v$NEW_VER ..."
open -a "$APP_PATH"

log "✅ 更新完成：v$CURR_VER -> v$NEW_VER"
