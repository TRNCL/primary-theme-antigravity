#!/usr/bin/env node
/**
 * Primary Theme CLI for Antigravity 2.0
 * Unified manager for static app.asar patching, diagnostics, plugin linking,
 * CSS builds, and optional CDP live hot-reload.
 *
 * Primary Commands:
 *   node primary-cli.mjs status [--json]      Check patch, CSS freshness, backups, symlink & LaunchAgent
 *   node primary-cli.mjs reapply              Build CSS & apply/refresh static app.asar patch
 *   node primary-cli.mjs restore              Restore Antigravity from version-matched clean backup
 *   node primary-cli.mjs link-plugin [--force] Symlink ~/.gemini/config/plugins/primary-theme to this repo
 *   node primary-cli.mjs build                Compile src/*.css into dist/
 *
 * CDP / DevTools Live Mode (requires --remote-debugging-port):
 *   node primary-cli.mjs apply | watch | remove | copy | autostart | unautostart
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildTheme } from './build.mjs';
import {
  inspectAppPatch,
  installPatch,
  restorePatch,
  evaluateSentinelState,
} from './patch-app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.join(__dirname, 'src');
const DIST_CSS = path.join(__dirname, 'dist', 'primary-antigravity.css');
const DIST_JS = path.join(__dirname, 'dist', 'devtools-inject.js');
const PLUGIN_LINK_PATH = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'primary-theme');

const ACTIVE_PORT_FILES = [
  path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
  path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity - Insiders', 'DevToolsActivePort'),
];

const LAUNCH_AGENT_LABEL = 'com.primary-theme.antigravity';
const LAUNCH_AGENT_PLIST = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${LAUNCH_AGENT_LABEL}.plist`
);

// ─────────────────────────────────────────────────────────────────────────────
// Minimal RFC 6455 WebSocket Client (Zero external dependencies, works on all Node versions)
// ─────────────────────────────────────────────────────────────────────────────
class MiniWebSocket {
  constructor(urlString) {
    this.url = new URL(urlString);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.listeners = new Map();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }

  emit(event, ...args) {
    for (const fn of this.listeners.get(event) || []) {
      fn(...args);
    }
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        hostname: this.url.hostname || '127.0.0.1',
        port: Number(this.url.port),
        path: this.url.pathname + this.url.search,
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
        },
      });

      req.on('error', reject);
      req.on('upgrade', (res, socket, head) => {
        this.socket = socket;
        if (head && head.length > 0) {
          this.buffer = Buffer.concat([this.buffer, head]);
        }
        socket.on('data', (chunk) => {
          this.buffer = Buffer.concat([this.buffer, chunk]);
          this._drainFrames();
        });
        socket.on('error', (err) => this.emit('error', err));
        socket.on('close', () => this.emit('close'));
        resolve(this);
      });
      req.end();
    });
  }

  _drainFrames() {
    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const opcode = firstByte & 0x0f;
      const isMasked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i & 3];
        }
      }

      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x1) {
        this.emit('message', payload.toString('utf8'));
      } else if (opcode === 0x8) {
        this.close();
      } else if (opcode === 0x9) {
        this._sendFrame(0x0a, payload); // Pong
      }
    }
  }

  send(text) {
    const payload = Buffer.from(text, 'utf8');
    this._sendFrame(0x01, payload);
  }

  _sendFrame(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return;
    const mask = crypto.randomBytes(4);
    const len = payload.length;
    let header;

    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }

    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payload[i] ^ mask[i & 3];
    }

    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CDP Discovery & Evaluation
// ─────────────────────────────────────────────────────────────────────────────

function readDevToolsActivePort() {
  for (const filePath of ACTIVE_PORT_FILES) {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      const [portStr, wsPath] = raw.split(/\r?\n/);
      const port = Number(portStr);
      if (port > 0) {
        return { port, wsPath: wsPath || '/devtools/browser', filePath };
      }
    }
  }
  return null;
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2500 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('HTTP timeout'));
    });
  });
}

async function createCdpSession(wsUrl) {
  const ws = await new MiniWebSocket(wsUrl).connect();
  let nextId = 1;
  const pending = new Map();

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    } catch {
      // Ignore malformed events
    }
  });

  function call(method, params = {}, sessionId = undefined) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, 4000);

      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
    });
  }

  return { ws, call, close: () => ws.close() };
}

function buildInjectionExpression(css) {
  return `(() => {
    const STYLE_ID = 'primary-obsidian-theme';
    const cssText = ${JSON.stringify(css)};
    const inject = () => {
      if (!document.head) return false;
      let styleEl = document.getElementById(STYLE_ID);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.setAttribute('data-theme', 'primary-bauhaus');
        document.head.appendChild(styleEl);
      }
      if (styleEl.textContent !== cssText) {
        styleEl.textContent = cssText;
      }
      if (document.body && document.body.getAttribute('data-agy-font') !== 'inter') {
        document.body.setAttribute('data-agy-font', 'inter');
      }
      return true;
    };
    if (!inject()) {
      window.addEventListener('DOMContentLoaded', inject, { once: true });
    }
    return { status: 'injected', title: document.title, themeClass: document.body ? document.body.className : '' };
  })()`;
}

function buildRemoveExpression() {
  return `(() => {
    const el = document.getElementById('primary-obsidian-theme');
    if (el) el.remove();
    return { status: el ? 'removed' : 'not_found', title: document.title };
  })()`;
}

async function executeAcrossAntigravityPages(expression, persistOnReload = true) {
  const active = readDevToolsActivePort();
  if (!active) {
    throw new Error(
      'Could not find Antigravity DevToolsActivePort. Antigravity does not enable CDP by default; use `node primary-cli.mjs reapply` for the persistent static patch, or launch Antigravity with --remote-debugging-port=0 for live CDP mode.'
    );
  }

  const { port, wsPath } = active;
  const results = [];

  // Strategy 1: Query /json/list for page targets directly
  let targets = [];
  try {
    const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
    targets = list.filter(
      (t) =>
        (t.type === 'page' || t.type === 'app') &&
        t.webSocketDebuggerUrl &&
        !String(t.url || '').startsWith('devtools://')
    );
  } catch {
    // Fallback to Strategy 2 below
  }

  if (targets.length > 0) {
    for (const target of targets) {
      const session = await createCdpSession(target.webSocketDebuggerUrl);
      try {
        if (persistOnReload) {
          await session.call('Page.enable').catch(() => {});
          await session
            .call('Page.addScriptToEvaluateOnNewDocument', { source: expression })
            .catch(() => {});
        }
        const evalRes = await session.call('Runtime.evaluate', {
          expression,
          returnByValue: true,
        });
        results.push({
          title: target.title || 'Antigravity Window',
          url: target.url,
          value: evalRes?.result?.value,
        });
      } finally {
        session.close();
      }
    }
    return results;
  }

  // Strategy 2: Connect to Browser-level WebSocket and attach to page targets
  const browserWsUrl = `ws://127.0.0.1:${port}${wsPath}`;
  const browserSession = await createCdpSession(browserWsUrl);
  try {
    const { targetInfos = [] } = await browserSession.call('Target.getTargets');
    const pageTargets = targetInfos.filter(
      (t) =>
        (t.type === 'page' || t.type === 'app') &&
        !String(t.url || '').startsWith('devtools://')
    );

    for (const target of pageTargets) {
      const { sessionId } = await browserSession.call('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      });
      if (persistOnReload) {
        await browserSession.call('Page.enable', {}, sessionId).catch(() => {});
        await browserSession
          .call('Page.addScriptToEvaluateOnNewDocument', { source: expression }, sessionId)
          .catch(() => {});
      }
      const evalRes = await browserSession.call(
        'Runtime.evaluate',
        { expression, returnByValue: true },
        sessionId
      );
      results.push({
        title: target.title || 'Antigravity Window',
        url: target.url,
        value: evalRes?.result?.value,
      });
    }
  } finally {
    browserSession.close();
  }

  return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// Environment Diagnostics & Unified CLI Commands
// ─────────────────────────────────────────────────────────────────────────────

function inspectPluginLink() {
  try {
    const stat = fs.lstatSync(PLUGIN_LINK_PATH);
    if (stat.isSymbolicLink()) {
      const rawTarget = fs.readlinkSync(PLUGIN_LINK_PATH);
      const resolvedTarget = path.resolve(path.dirname(PLUGIN_LINK_PATH), rawTarget);
      const matchesRepo =
        fs.existsSync(resolvedTarget) &&
        fs.realpathSync(resolvedTarget) === fs.realpathSync(__dirname);
      return {
        state: matchesRepo ? 'linked' : 'different-target',
        path: PLUGIN_LINK_PATH,
        target: rawTarget,
        resolvedTarget,
      };
    }
    if (stat.isDirectory()) {
      return { state: 'copy', path: PLUGIN_LINK_PATH, target: null, resolvedTarget: null };
    }
    return { state: 'other', path: PLUGIN_LINK_PATH, target: null, resolvedTarget: null };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { state: 'missing', path: PLUGIN_LINK_PATH, target: null, resolvedTarget: null };
    }
    throw err;
  }
}

function inspectLaunchAgent() {
  const plistExists = fs.existsSync(LAUNCH_AGENT_PLIST);
  const res = spawnSync('launchctl', ['list'], { encoding: 'utf8' });
  let loaded = false;
  let pid = null;

  if (res.status === 0 && res.stdout) {
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.endsWith(`\t${LAUNCH_AGENT_LABEL}`) || line.includes(` ${LAUNCH_AGENT_LABEL}`)) {
        loaded = true;
        const firstCol = line.trim().split(/\s+/)[0];
        if (firstCol && firstCol !== '-' && /^\d+$/.test(firstCol)) {
          pid = Number(firstCol);
        }
        break;
      }
    }
  }

  return {
    label: LAUNCH_AGENT_LABEL,
    plistPath: LAUNCH_AGENT_PLIST,
    plistExists,
    loaded,
    pid,
  };
}

function cmdStatus({ json = false } = {}) {
  const app = inspectAppPatch({ checkCodesign: true });
  const pluginLink = inspectPluginLink();
  const cdpPort = readDevToolsActivePort();
  const cdp = cdpPort
    ? { available: true, port: cdpPort.port, filePath: cdpPort.filePath }
    : { available: false, port: null, filePath: null };
  const launchAgent = inspectLaunchAgent();
  const sentinel = evaluateSentinelState(app, path.join(__dirname, 'primary-cli.mjs'));

  const report = {
    repoRoot: __dirname,
    app,
    pluginLink,
    cdp,
    launchAgent,
    sentinel,
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }

  console.log('\n🎨 Primary Theme for Antigravity — Status & Diagnostics\n');
  console.log(`  Repo Root       : ${__dirname}`);
  if (!app.appExists) {
    console.log(`  Antigravity App : Missing (${app.appPath})`);
  } else {
    console.log(`  Antigravity App : v${app.appVersion || 'unknown'} (build ${app.appBuild || '?'}) [${app.appPath}]`);
    const patchLabel = app.asar?.hasMarker ? 'Patched (active)' : 'Unpatched';
    const freshnessNote = app.asar?.hasMarker
      ? `${app.cssFreshness} | cssHash=${app.asar?.meta?.cssHash || 'legacy'} vs src=${app.sourceCssHash}`
      : `src cssHash=${app.sourceCssHash}`;
    console.log(`  Static Patch    : ${patchLabel} (${freshnessNote})`);
    console.log(`  ASAR Integrity  : ${app.asar?.integrityMatches ? 'OK (matches Info.plist)' : 'MISMATCH'}`);
    console.log(
      `  Codesign        : ${app.codesign?.status || 'unknown'} (valid=${Boolean(app.codesign?.valid)})`
    );
  }

  const stateLabel = app.patchState
    ? `${app.patchState.status} (v${app.patchState.appVersion || '?'}, css=${app.patchState.cssHash || '?'}, at ${app.patchState.updatedAt})`
    : 'none';
  console.log(`  Patch State     : ${stateLabel}`);

  const backupSummary = app.backups.length
    ? app.backups
        .map(
          (b) =>
            `v${b.version} (${b.isClean ? 'clean' : 'DIRTY'}, ${b.integrityMatches ? 'verified' : 'hash-mismatch'})`
        )
        .join(', ')
    : 'none';
  console.log(`  Backups         : ${backupSummary}`);

  let linkLabel = pluginLink.state;
  if (pluginLink.state === 'linked') linkLabel = `linked -> ${pluginLink.resolvedTarget}`;
  else if (pluginLink.state === 'different-target')
    linkLabel = `linked to OTHER target (${pluginLink.resolvedTarget})`;
  else if (pluginLink.state === 'copy') linkLabel = `separate directory copy (not symlinked)`;
  console.log(`  Plugin Link     : ${linkLabel} [${pluginLink.path}]`);

  console.log(
    `  CDP DevTools    : ${cdp.available ? `available (127.0.0.1:${cdp.port})` : 'not enabled (normal unless launched with --remote-debugging-port)'}`
  );

  const agentActive = launchAgent.plistExists || launchAgent.loaded;
  const agentDetails = [
    launchAgent.plistExists ? 'plist present' : 'no plist',
    launchAgent.loaded ? `loaded${launchAgent.pid ? ` (PID ${launchAgent.pid})` : ''}` : 'unloaded',
  ].join(', ');
  console.log(`  LaunchAgent     : ${agentActive ? `active (${agentDetails})` : 'inactive'}`);

  const hints = [];
  if (sentinel.notify) {
    hints.push('Antigravity is unpatched while patch-state expects installed -> run `node primary-cli.mjs reapply`.');
  } else if (app.appExists && app.asar?.hasMarker && app.cssFreshness === 'stale') {
    hints.push('Source CSS changed since last patch -> run `node primary-cli.mjs reapply` and restart Antigravity.');
  } else if (app.appExists && app.asar?.hasMarker && app.cssFreshness === 'legacy') {
    hints.push('App has a legacy inline patch without cssHash metadata -> run `node primary-cli.mjs reapply` to stamp metadata.');
  }
  if (pluginLink.state === 'copy') {
    hints.push('Plugin folder is a separate copy -> run `node primary-cli.mjs link-plugin --force` after checking backups.');
  } else if (pluginLink.state !== 'linked') {
    hints.push('Plugin folder is not linked to this repo -> run `node primary-cli.mjs link-plugin`.');
  }
  if (agentActive && !cdp.available) {
    hints.push('LaunchAgent watch daemon is active without CDP DevTools -> run `node primary-cli.mjs unautostart` to stop idle polling.');
  }
  if (app.appExists && app.asar?.hasMarker && !app.hasMatchingBackup) {
    hints.push(`No clean backup stored for v${app.appVersion}. Keep official installer handy if you later want to restore without updating.`);
  }

  if (hints.length > 0) {
    console.log('\n💡 Recommendations:');
    for (const hint of hints) {
      console.log(`   • ${hint}`);
    }
  } else {
    console.log('\n✅ Everything looks healthy!');
  }
  console.log('');
  return report;
}

function cmdLinkPlugin({ force = false } = {}) {
  fs.mkdirSync(path.dirname(PLUGIN_LINK_PATH), { recursive: true });
  const linkInfo = inspectPluginLink();

  if (linkInfo.state === 'linked') {
    console.log(`✅ Plugin is already symlinked: ${PLUGIN_LINK_PATH} -> ${__dirname}`);
    return;
  }

  if (linkInfo.state === 'different-target') {
    fs.unlinkSync(PLUGIN_LINK_PATH);
    fs.symlinkSync(__dirname, PLUGIN_LINK_PATH);
    console.log(`✅ Updated plugin symlink: ${PLUGIN_LINK_PATH} -> ${__dirname}`);
    return;
  }

  if (linkInfo.state === 'copy' || linkInfo.state === 'other') {
    if (!force) {
      throw new Error(
        `Refusing to remove existing directory/file at ${PLUGIN_LINK_PATH} without --force.\n` +
          `   Please ensure any needed backups inside it are preserved first, then re-run:\n` +
          `   node "${path.join(__dirname, 'primary-cli.mjs')}" link-plugin --force`
      );
    }
    fs.rmSync(PLUGIN_LINK_PATH, { recursive: true, force: true });
    fs.symlinkSync(__dirname, PLUGIN_LINK_PATH);
    console.log(`✅ Replaced existing plugin copy with symlink: ${PLUGIN_LINK_PATH} -> ${__dirname}`);
    return;
  }

  fs.symlinkSync(__dirname, PLUGIN_LINK_PATH);
  console.log(`✅ Created plugin symlink: ${PLUGIN_LINK_PATH} -> ${__dirname}`);
}

async function cmdApply({ silent = false } = {}) {
  const { fullCss } = buildTheme({ silent });
  const expr = buildInjectionExpression(fullCss);
  const results = await executeAcrossAntigravityPages(expr, true);

  if (!silent) {
    console.log(`\n🎨 Primary Theme (Bauhaus Red / Yellow + Rainbow Sidebar) injected into ${results.length} window(s):`);
    for (const r of results) {
      console.log(`   • ${r.title} (${r.value?.status || 'ok'})`);
    }
  }
  return results;
}

async function cmdRemove() {
  const expr = buildRemoveExpression();
  const results = await executeAcrossAntigravityPages(expr, false);
  console.log(`\n🧹 Removed Primary Theme from ${results.length} window(s):`);
  for (const r of results) {
    console.log(`   • ${r.title} (${r.value?.status || 'ok'})`);
  }
}

async function cmdWatch() {
  console.log('👀 Starting Primary Theme Hot-Reload Watcher...');
  await cmdApply().catch((err) => {
    console.warn(`⚠️  Initial apply warning: ${err.message}`);
  });

  let debounceTimer = null;
  fs.watch(SRC_DIR, { persistent: true }, (eventType, filename) => {
    if (!filename || !filename.endsWith('.css')) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      const start = Date.now();
      try {
        const { fullCss } = buildTheme({ silent: true });
        const expr = buildInjectionExpression(fullCss);
        const res = await executeAcrossAntigravityPages(expr, true);
        const elapsed = Date.now() - start;
        console.log(
          `⚡ [${new Date().toLocaleTimeString()}] Hot-reloaded ${filename} across ${res.length} window(s) in ${elapsed}ms`
        );
      } catch (err) {
        console.error(`❌ Hot-reload error: ${err.message}`);
      }
    }, 60);
  });

  // Also periodically ensure newly opened Antigravity windows receive the theme
  setInterval(async () => {
    try {
      if (!fs.existsSync(DIST_CSS)) return;
      const css = fs.readFileSync(DIST_CSS, 'utf8');
      await executeAcrossAntigravityPages(buildInjectionExpression(css), true);
    } catch {
      // App might be closed or restarting; ignore quietly
    }
  }, 4000);

  console.log(`✨ Watching ${SRC_DIR} for CSS changes (Ctrl+C to stop)...`);
}

function cmdCopy() {
  buildTheme({ silent: true });
  const snippet = fs.readFileSync(DIST_JS, 'utf8');
  execSync('pbcopy', { input: snippet });
  console.log('📋 Copied self-contained DevTools console snippet to macOS clipboard!');
  console.log('   Open Antigravity 2.0 -> Press Cmd+Option+I -> Console -> Cmd+V -> Enter.');
}

function cmdAutostart() {
  buildTheme({ silent: true });
  const nodePath = process.execPath;
  const cliPath = path.join(__dirname, 'primary-cli.mjs');
  const logPath = path.join(__dirname, 'dist', 'autostart.log');

  const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${cliPath}</string>
    <string>watch</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${__dirname}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logPath}</string>
  <key>StandardErrorPath</key>
  <string>${logPath}</string>
</dict>
</plist>
`;

  fs.mkdirSync(path.dirname(LAUNCH_AGENT_PLIST), { recursive: true });
  fs.writeFileSync(LAUNCH_AGENT_PLIST, plistContent, 'utf8');

  try {
    execSync(`launchctl unload "${LAUNCH_AGENT_PLIST}" 2>/dev/null || true`);
    execSync(`launchctl load -w "${LAUNCH_AGENT_PLIST}"`);
    console.log(`✅ Installed & started macOS LaunchAgent: ${LAUNCH_AGENT_PLIST}`);
    console.log('   Primary Theme will now automatically apply whenever Antigravity 2.0 is open.');
  } catch (err) {
    console.error(`⚠️ Wrote plist to ${LAUNCH_AGENT_PLIST}, but launchctl returned: ${err.message}`);
  }
}

function cmdUnautostart() {
  const existed = fs.existsSync(LAUNCH_AGENT_PLIST);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;

  if (existed) {
    if (uid !== null) {
      spawnSync('launchctl', ['bootout', `gui/${uid}`, LAUNCH_AGENT_PLIST], { stdio: 'ignore' });
    }
    spawnSync('launchctl', ['unload', '-w', LAUNCH_AGENT_PLIST], { stdio: 'ignore' });
  }

  spawnSync('launchctl', ['remove', LAUNCH_AGENT_LABEL], { stdio: 'ignore' });

  if (existed) {
    fs.unlinkSync(LAUNCH_AGENT_PLIST);
    console.log(`🗑️  Unloaded & removed LaunchAgent: ${LAUNCH_AGENT_PLIST}`);
  } else {
    console.log('ℹ️  No LaunchAgent plist installed (ensured job is removed from launchctl).');
  }
}

function printHelp() {
  console.log(`
Primary Theme CLI for Antigravity 2.0

Usage:
  node primary-cli.mjs <command> [options]

Primary Commands (Static app.asar Mode — Recommended):
  status [--json]       Show Antigravity version, patch state, CSS freshness, backups, symlink & LaunchAgent
  install | reapply     Build CSS and install/refresh static app.asar patch (requires app restart)
  restore | uninstall   Restore original Antigravity app.asar from version-matching clean backup
  link-plugin [--force] Symlink ~/.gemini/config/plugins/primary-theme to this repository
  build                 Compile src/*.css into dist/

CDP / DevTools Live Mode (requires launching Antigravity with --remote-debugging-port):
  apply                 Live-inject Primary Theme into all open Antigravity windows via CDP
  watch                 Live-watch src/*.css and hot-reload changes in <50ms (+ auto-inject new windows)
  remove                Remove injected style element from open Antigravity windows via CDP
  copy                  Copy one-paste DevTools console snippet to macOS clipboard (pbcopy)
  autostart             Install macOS LaunchAgent running 'watch' in background
  unautostart           Stop & uninstall macOS LaunchAgent
`);
}

function runSync(fn) {
  try {
    fn();
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}

const cmd = process.argv[2] || 'help';

switch (cmd) {
  case 'status':
  case 'doctor':
    runSync(() => cmdStatus({ json: process.argv.includes('--json') }));
    break;
  case 'install':
  case 'reapply':
  case 'patch':
    runSync(() => installPatch());
    break;
  case 'restore':
  case 'uninstall':
    runSync(() => restorePatch());
    break;
  case 'build':
    runSync(() => buildTheme());
    break;
  case 'link-plugin':
    runSync(() => cmdLinkPlugin({ force: process.argv.includes('--force') }));
    break;
  case 'apply':
    cmdApply().catch((err) => {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    });
    break;
  case 'watch':
    cmdWatch().catch((err) => {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    });
    break;
  case 'remove':
    cmdRemove().catch((err) => {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    });
    break;
  case 'copy':
    cmdCopy();
    break;
  case 'autostart':
    cmdAutostart();
    break;
  case 'unautostart':
    cmdUnautostart();
    break;
  default:
    printHelp();
    break;
}
