#!/usr/bin/env node
/**
 * Static App Bundle Patcher & Inspector for Antigravity 2.0 (macOS)
 *
 * Provides version-safe app.asar backup/restore, zero-extract ASAR inspection,
 * offline-first @electron/asar execution, and update sentinel state evaluation.
 *
 * Usage:
 *   node patch-app.mjs --install
 *   node patch-app.mjs --restore
 *   node patch-app.mjs --status [--json]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildTheme, computeSourceCssHash } from './build.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_APP_PATH = '/Applications/Antigravity.app';
export const PATCH_MARKER = '/* __PRIMARY_OBSIDIAN_THEME_LOADER__ */';
export const META_PREFIX = '/* __PRIMARY_OBSIDIAN_THEME_META__ ';
export const BACKUPS_DIR = path.join(__dirname, 'dist', 'backups');
export const PATCH_STATE_PATH = path.join(__dirname, 'dist', 'patch-state.json');

export function resolveAppPaths(appPath = DEFAULT_APP_PATH) {
  const contentsPath = path.join(appPath, 'Contents');
  return {
    appPath,
    contentsPath,
    infoPlistPath: path.join(contentsPath, 'Info.plist'),
    asarPath: path.join(contentsPath, 'Resources', 'app.asar'),
  };
}

function readPlistStringKey(plistText, keyName) {
  const escapedKey = keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = plistText.match(
    new RegExp(`<key>${escapedKey}</key>\\s*<string>([^<]*)</string>`, 'i')
  );
  return match ? match[1].trim() : null;
}

/**
 * Parse CFBundleShortVersionString, CFBundleVersion, and ElectronAsarIntegrity hash from Info.plist.
 */
export function parsePlistInfo(plistPath) {
  if (!fs.existsSync(plistPath)) {
    return { appVersion: null, appBuild: null, integrityHash: null };
  }
  const plistText = fs.readFileSync(plistPath, 'utf8');
  const appVersion = readPlistStringKey(plistText, 'CFBundleShortVersionString');
  const appBuild = readPlistStringKey(plistText, 'CFBundleVersion');
  const integrityMatch = plistText.match(
    /<key>Resources\/app\.asar<\/key>\s*<dict>[\s\S]*?<key>hash<\/key>\s*<string>([a-f0-9]+)<\/string>/i
  );
  return {
    appVersion,
    appBuild,
    integrityHash: integrityMatch ? integrityMatch[1].toLowerCase() : null,
  };
}

function updatePlistAsarHash(plistText, newHash) {
  const pattern =
    /(<key>Resources\/app\.asar<\/key>\s*<dict>[\s\S]*?<key>hash<\/key>\s*<string>)[a-f0-9]+(<\/string>)/i;
  if (!pattern.test(plistText)) {
    throw new Error('Could not locate ElectronAsarIntegrity hash entry for Resources/app.asar in Info.plist.');
  }
  return plistText.replace(pattern, `$1${newHash}$2`);
}

/**
 * Inspect an app.asar archive without extracting it:
 * computes the ASAR header SHA-256 and checks dist/preload.js for the theme loader marker + metadata.
 */
export function inspectAsar(asarFilePath) {
  if (!fs.existsSync(asarFilePath)) {
    return null;
  }
  const fd = fs.openSync(asarFilePath, 'r');
  try {
    const sizeBuf = Buffer.alloc(16);
    fs.readSync(fd, sizeBuf, 0, 16, 0);
    // Electron Pickle header: uint32 payload_size (4), uint32 header_size, uint32 header_string_size, uint32 string_length
    const payloadSize = sizeBuf.readUInt32LE(4);
    const headerStringLen = sizeBuf.readUInt32LE(12);
    const headerBuf = Buffer.alloc(headerStringLen);
    fs.readSync(fd, headerBuf, 0, headerStringLen, 16);

    const headerHash = crypto.createHash('sha256').update(headerBuf).digest('hex');
    const header = JSON.parse(headerBuf.toString('utf8'));
    const preloadEntry = header?.files?.dist?.files?.['preload.js'];

    let preloadText = null;
    if (preloadEntry && !preloadEntry.unpacked) {
      const dataOffset = 8 + payloadSize;
      const buf = Buffer.alloc(preloadEntry.size);
      fs.readSync(fd, buf, 0, preloadEntry.size, dataOffset + Number(preloadEntry.offset));
      preloadText = buf.toString('utf8');
    } else if (preloadEntry?.unpacked) {
      const unpackedPath = path.join(`${asarFilePath}.unpacked`, 'dist', 'preload.js');
      if (fs.existsSync(unpackedPath)) {
        preloadText = fs.readFileSync(unpackedPath, 'utf8');
      }
    }

    const hasMarker = preloadText !== null && preloadText.includes(PATCH_MARKER);
    let meta = null;
    if (hasMarker) {
      const metaStart = preloadText.indexOf(META_PREFIX);
      if (metaStart !== -1) {
        const jsonStart = metaStart + META_PREFIX.length;
        const metaEnd = preloadText.indexOf(' */', jsonStart);
        if (metaEnd !== -1) {
          try {
            meta = JSON.parse(preloadText.slice(jsonStart, metaEnd));
          } catch {
            meta = null;
          }
        }
      }
    }

    return {
      headerHash,
      preloadFound: preloadText !== null,
      preloadSize: preloadEntry?.size ?? 0,
      hasMarker,
      meta,
      isLegacy: hasMarker && meta === null,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function readPatchState() {
  try {
    if (!fs.existsSync(PATCH_STATE_PATH)) return null;
    return JSON.parse(fs.readFileSync(PATCH_STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

export function writePatchState(state) {
  fs.mkdirSync(path.dirname(PATCH_STATE_PATH), { recursive: true });
  fs.writeFileSync(PATCH_STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

/**
 * List all version-isolated backups under dist/backups/<version>/.
 */
export function listBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  const entries = fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  return entries.map((entry) => {
    const version = entry.name;
    const dir = path.join(BACKUPS_DIR, version);
    const asarPath = path.join(dir, 'app.asar');
    const plistPath = path.join(dir, 'Info.plist');
    const metaPath = path.join(dir, 'meta.json');

    const exists = fs.existsSync(asarPath) && fs.existsSync(plistPath);
    const asarInfo = exists ? inspectAsar(asarPath) : null;
    const plistInfo = exists ? parsePlistInfo(plistPath) : { appVersion: null, appBuild: null, integrityHash: null };
    let savedMeta = null;
    try {
      if (fs.existsSync(metaPath)) {
        savedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      }
    } catch {
      savedMeta = null;
    }

    const isClean = Boolean(asarInfo && !asarInfo.hasMarker);
    const integrityMatches = Boolean(
      asarInfo && plistInfo.integrityHash && asarInfo.headerHash === plistInfo.integrityHash
    );

    return {
      version,
      dir,
      asarPath,
      plistPath,
      exists,
      isClean,
      integrityMatches,
      appVersion: plistInfo.appVersion || savedMeta?.appVersion || version,
      appBuild: plistInfo.appBuild || savedMeta?.appBuild || null,
      originalAsarHeaderHash: asarInfo?.headerHash || savedMeta?.originalAsarHeaderHash || null,
      backedUpAt: savedMeta?.backedUpAt || null,
    };
  });
}

function parseCodesignOutput(text) {
  const sigMatch = text.match(/^Signature=(.+)$/m);
  const authMatch = text.match(/^Authority=(.+)$/m);
  const signature = sigMatch ? sigMatch[1].trim() : null;
  const authority = authMatch ? authMatch[1].trim() : null;
  let status = 'unknown';
  if (signature === 'adhoc') status = 'adhoc';
  else if (authority) status = 'official';
  return { status, signature, authority };
}

function readCodesignInfo(appPath) {
  const res = spawnSync('codesign', ['-dv', appPath], { encoding: 'utf8' });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.status !== 0 && !combined.includes('Signature=') && !combined.includes('Authority=')) {
    return { status: 'invalid', signature: null, authority: null, error: combined.trim() || `exit ${res.status}` };
  }
  const parsed = parseCodesignOutput(combined);
  const verify = spawnSync('codesign', ['--verify', '--deep', appPath], { encoding: 'utf8' });
  return {
    ...parsed,
    valid: verify.status === 0,
  };
}

/**
 * Inspect Antigravity.app patch status, CSS freshness, backups, and optional codesign state.
 */
export function inspectAppPatch({ appPath = DEFAULT_APP_PATH, checkCodesign = false } = {}) {
  const { infoPlistPath, asarPath } = resolveAppPaths(appPath);
  const appExists = fs.existsSync(asarPath) && fs.existsSync(infoPlistPath);
  const plistInfo = appExists
    ? parsePlistInfo(infoPlistPath)
    : { appVersion: null, appBuild: null, integrityHash: null };
  const asar = appExists ? inspectAsar(asarPath) : null;
  const sourceCssHash = computeSourceCssHash();
  const patchState = readPatchState();
  const backups = listBackups();

  let cssFreshness = 'unpatched';
  if (asar?.hasMarker) {
    if (!asar.meta) {
      cssFreshness = 'legacy';
    } else if (asar.meta.cssHash === sourceCssHash) {
      cssFreshness = 'up-to-date';
    } else {
      cssFreshness = 'stale';
    }
  }

  const integrityMatches = Boolean(
    asar && plistInfo.integrityHash && asar.headerHash === plistInfo.integrityHash
  );
  const hasMatchingBackup = Boolean(
    plistInfo.appVersion &&
      backups.some((b) => b.version === plistInfo.appVersion && b.isClean && b.integrityMatches)
  );

  return {
    appPath,
    appExists,
    appVersion: plistInfo.appVersion,
    appBuild: plistInfo.appBuild,
    integrityHash: plistInfo.integrityHash,
    asar: asar
      ? {
          headerHash: asar.headerHash,
          preloadFound: asar.preloadFound,
          preloadSize: asar.preloadSize,
          hasMarker: asar.hasMarker,
          meta: asar.meta,
          isLegacy: asar.isLegacy,
          integrityMatches,
        }
      : null,
    sourceCssHash,
    cssFreshness,
    patchState,
    backups,
    hasMatchingBackup,
    ...(checkCodesign && appExists ? { codesign: readCodesignInfo(appPath) } : {}),
  };
}

function findLocalAsarEntrypoint() {
  const candidates = [
    path.join(__dirname, 'node_modules', '.bin', 'asar'),
  ];

  // Global asar on PATH
  const whichRes = spawnSync('which', ['asar'], { encoding: 'utf8' });
  if (whichRes.status === 0 && whichRes.stdout.trim()) {
    candidates.push(whichRes.stdout.trim());
  }

  // Offline-first cached npx @electron/asar binaries
  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npxRoot)) {
    try {
      for (const entry of fs.readdirSync(npxRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          candidates.push(path.join(npxRoot, entry.name, 'node_modules', '.bin', 'asar'));
        }
      }
    } catch {
      // ignore npx cache read errors
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runAsar(args) {
  const binPath = findLocalAsarEntrypoint();
  if (binPath) {
    const resolved = fs.realpathSync(binPath);
    if (resolved.endsWith('.js') || resolved.endsWith('.mjs') || resolved.endsWith('.cjs')) {
      execFileSync(process.execPath, [resolved, ...args], { stdio: 'inherit' });
    } else {
      execFileSync(resolved, args, { stdio: 'inherit' });
    }
    return;
  }

  execFileSync('npx', ['--yes', '@electron/asar', ...args], { stdio: 'inherit' });
}

function buildPreloadSnippet(cssText, meta) {
  return `
${PATCH_MARKER}
${META_PREFIX}${JSON.stringify(meta)} */
;(() => {
  try {
    const cssText = ${JSON.stringify(cssText)};
    const applyCss = () => {
      if (!document.head) return;
      let style = document.getElementById('primary-obsidian-theme');
      if (!style) {
        style = document.createElement('style');
        style.id = 'primary-obsidian-theme';
        style.setAttribute('data-theme', 'primary-bauhaus');
        document.head.appendChild(style);
      }
      if (style.textContent !== cssText) {
        style.textContent = cssText;
      }
      if (document.body && document.body.getAttribute('data-agy-font') !== 'inter') {
        document.body.setAttribute('data-agy-font', 'inter');
      }
    };
    if (document.readyState === 'loading') {
      window.addEventListener('DOMContentLoaded', applyCss, { once: true });
    } else {
      applyCss();
    }
    window.addEventListener('load', applyCss, { once: true });
  } catch (err) {
    console.error('[Primary Theme Preload Error]', err);
  }
})();
`;
}

/**
 * Build CSS, take a version-isolated clean backup if needed, patch app.asar preload.js,
 * update ElectronAsarIntegrity in Info.plist, and ad-hoc sign Antigravity.app.
 */
export function installPatch({ appPath = DEFAULT_APP_PATH } = {}) {
  const { infoPlistPath, asarPath } = resolveAppPaths(appPath);
  const { fullCss, cssHash } = buildTheme({ silent: true });
  const info = inspectAppPatch({ appPath });

  if (!info.appExists) {
    throw new Error(`Cannot find Antigravity app bundle files at ${appPath}`);
  }
  if (!info.appVersion) {
    throw new Error(`Could not determine CFBundleShortVersionString from ${infoPlistPath}`);
  }

  const versionDir = path.join(BACKUPS_DIR, info.appVersion);
  const backupAsar = path.join(versionDir, 'app.asar');
  const backupPlist = path.join(versionDir, 'Info.plist');
  const backupMetaPath = path.join(versionDir, 'meta.json');

  if (!fs.existsSync(backupAsar)) {
    if (!info.asar.hasMarker) {
      fs.mkdirSync(versionDir, { recursive: true });
      fs.copyFileSync(asarPath, backupAsar);
      fs.copyFileSync(infoPlistPath, backupPlist);
      fs.writeFileSync(
        backupMetaPath,
        JSON.stringify(
          {
            appVersion: info.appVersion,
            appBuild: info.appBuild,
            originalAsarHeaderHash: info.asar.headerHash,
            backedUpAt: new Date().toISOString(),
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      console.log(`✔ Backed up clean Antigravity v${info.appVersion} -> ${versionDir}`);
    } else {
      console.warn(
        `⚠️  No clean backup found for v${info.appVersion}, and current app.asar is already patched. Re-patching in place.`
      );
    }
  } else {
    console.log(`✔ Preserved existing clean backup for v${info.appVersion} -> ${versionDir}`);
  }

  const matchingBackup = info.backups.find(
    (b) => b.version === info.appVersion && b.isClean && b.integrityMatches
  );
  const extractSourceAsar = matchingBackup ? matchingBackup.asarPath : asarPath;
  const plistTemplatePath =
    matchingBackup && fs.existsSync(matchingBackup.plistPath) ? matchingBackup.plistPath : infoPlistPath;

  const tmpDir = path.join(__dirname, 'dist', '.asar-extract-tmp');
  fs.rmSync(tmpDir, { recursive: true, force: true });

  try {
    console.log(
      `⏳ Extracting app.asar (${matchingBackup ? `from clean v${info.appVersion} backup` : 'from current app'})...`
    );
    runAsar(['extract', extractSourceAsar, tmpDir]);

    const preloadPath = path.join(tmpDir, 'dist', 'preload.js');
    if (!fs.existsSync(preloadPath)) {
      throw new Error(`Expected preload script missing in extracted archive: ${preloadPath}`);
    }

    let preloadCode = fs.readFileSync(preloadPath, 'utf8');
    const markerIdx = preloadCode.indexOf(PATCH_MARKER);
    if (markerIdx !== -1) {
      preloadCode = preloadCode.slice(0, markerIdx).trimEnd() + '\n';
    }

    const loaderSnippet = buildPreloadSnippet(fullCss, {
      cssHash,
      appVersion: info.appVersion,
      appBuild: info.appBuild,
    });
    fs.writeFileSync(preloadPath, preloadCode + loaderSnippet, 'utf8');

    console.log('⏳ Repacking app.asar...');
    runAsar(['pack', tmpDir, asarPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const patchedInfo = inspectAsar(asarPath);
  const newHash = patchedInfo?.headerHash;
  if (!newHash) {
    throw new Error(`Failed to compute new ASAR header hash after repacking ${asarPath}`);
  }

  const plistText = fs.readFileSync(plistTemplatePath, 'utf8');
  const updatedPlist = updatePlistAsarHash(plistText, newHash);
  fs.writeFileSync(infoPlistPath, updatedPlist, 'utf8');
  console.log(`✔ Updated ElectronAsarIntegrity hash in Info.plist: ${newHash}`);

  console.log('⏳ Re-signing Antigravity.app (ad-hoc)...');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });

  const state = {
    status: 'installed',
    appVersion: info.appVersion,
    appBuild: info.appBuild,
    cssHash,
    patchedAsarHash: newHash,
    updatedAt: new Date().toISOString(),
  };
  writePatchState(state);

  console.log(`✅ Primary Theme v${info.appVersion} static patch installed! Restart Antigravity (Cmd+Q -> reopen) to take effect.`);
  return state;
}

/**
 * Restore Antigravity.app from the version-matching clean backup.
 * Refuses to overwrite a newer/different Antigravity version with a mismatched backup.
 */
export function restorePatch({ appPath = DEFAULT_APP_PATH } = {}) {
  const { infoPlistPath, asarPath } = resolveAppPaths(appPath);
  const info = inspectAppPatch({ appPath });

  if (!info.appExists) {
    throw new Error(`Cannot find Antigravity app bundle files at ${appPath}`);
  }

  if (!info.asar.hasMarker) {
    writePatchState({
      status: 'restored',
      appVersion: info.appVersion,
      appBuild: info.appBuild,
      updatedAt: new Date().toISOString(),
    });
    console.log(`ℹ️  Antigravity v${info.appVersion} is already unpatched (clean). No restore needed.`);
    return { alreadyClean: true, appVersion: info.appVersion };
  }

  const backup = info.backups.find((b) => b.version === info.appVersion);
  if (!backup || !backup.exists) {
    const available = info.backups.map((b) => `v${b.version}`).join(', ') || 'none';
    throw new Error(
      `Refusing to restore: installed Antigravity is v${info.appVersion}, but no matching backup exists (available backups: ${available}). ` +
        `Please reinstall or update the official Antigravity.app instead of restoring a mismatched version.`
    );
  }

  if (!backup.isClean || !backup.integrityMatches) {
    throw new Error(
      `Refusing to restore: backup for v${info.appVersion} at ${backup.dir} failed integrity or cleanliness verification.`
    );
  }

  fs.copyFileSync(backup.asarPath, asarPath);
  fs.copyFileSync(backup.plistPath, infoPlistPath);

  const verify = spawnSync('codesign', ['--verify', '--deep', appPath], { encoding: 'utf8' });
  let codesignResigned = false;
  if (verify.status !== 0) {
    console.log('⏳ Restored files invalidated ad-hoc bundle seal; re-signing ad-hoc so macOS allows launch...');
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
    codesignResigned = true;
    console.log('ℹ️  Note: official Apple/Google notarized signature is automatically restored on the next Antigravity update/reinstall.');
  }

  writePatchState({
    status: 'restored',
    appVersion: info.appVersion,
    appBuild: info.appBuild,
    updatedAt: new Date().toISOString(),
  });

  console.log(`✅ Restored clean Antigravity v${info.appVersion} from ${backup.dir}. Restart Antigravity to take effect.`);
  return { alreadyClean: false, appVersion: info.appVersion, codesignResigned };
}

/**
 * Pure sentinel evaluator used by scripts/session-start-hook.mjs.
 * Notifies only when the user intended the patch to be installed (`status === 'installed'`)
 * and the current app.asar is missing the loader marker (e.g. overwritten by an app update).
 */
export function evaluateSentinelState(info, cliPath = path.join(__dirname, 'primary-cli.mjs')) {
  if (!info || !info.appExists) {
    return { notify: false };
  }
  if (!info.patchState || info.patchState.status !== 'installed') {
    return { notify: false };
  }
  if (info.asar?.hasMarker === true) {
    return { notify: false };
  }

  const prevVersion = info.patchState.appVersion;
  const currVersion = info.appVersion || 'unknown';
  const versionChanged = Boolean(prevVersion && info.appVersion && prevVersion !== info.appVersion);

  const markdown = versionChanged
    ? `> 🎨 **Primary Theme**：检测到 Antigravity 已更新（\`v${prevVersion}\` → \`v${currVersion}\`），静态主题补丁已被新版本覆盖。直接对我说 **「重新应用 Primary Theme」** 或运行 \`node "${cliPath}" reapply\` 即可恢复。`
    : `> 🎨 **Primary Theme**：检测到当前 Antigravity（\`v${currVersion}\`）未注入主题补丁。直接对我说 **「重新应用 Primary Theme」** 或运行 \`node "${cliPath}" reapply\` 即可恢复。`;

  return { notify: true, markdown };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const arg = process.argv[2];
  const jsonFlag = process.argv.includes('--json');

  try {
    if (arg === '--install') {
      installPatch();
    } else if (arg === '--restore') {
      restorePatch();
    } else if (arg === '--status') {
      const info = inspectAppPatch({ checkCodesign: true });
      if (jsonFlag) {
        console.log(JSON.stringify(info, null, 2));
      } else {
        console.log(`App: ${info.appPath} (v${info.appVersion || 'missing'})`);
        console.log(`Patched: ${Boolean(info.asar?.hasMarker)} (freshness: ${info.cssFreshness})`);
        console.log(`ASAR Integrity Match: ${Boolean(info.asar?.integrityMatches)}`);
        console.log(`Codesign: ${info.codesign?.status || 'unknown'} (valid=${Boolean(info.codesign?.valid)})`);
        console.log(`Patch State: ${info.patchState?.status || 'none'}`);
        console.log(`Backups: ${info.backups.map((b) => `v${b.version}${b.isClean ? '' : '(dirty)'}`).join(', ') || 'none'}`);
      }
    } else {
      console.log('Usage:\n  node patch-app.mjs --install\n  node patch-app.mjs --restore\n  node patch-app.mjs --status [--json]');
    }
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}
