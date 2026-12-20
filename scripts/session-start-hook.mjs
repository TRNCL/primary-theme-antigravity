#!/usr/bin/env node
/**
 * Antigravity 2.0 SessionStart Sentinel Hook for Primary Theme Plugin
 *
 * Fast (<20ms), read-only check: drains stdin, verifies whether an active
 * static patch was wiped (for example after an Antigravity app update),
 * and only then emits a single user-visible markdown notice.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectAppPatch, evaluateSentinelState } from '../patch-app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, '..', 'primary-cli.mjs');

async function drainStdin() {
  try {
    for await (const _chunk of process.stdin) {
      // consume input so parent hook runner never gets EPIPE
    }
  } catch {
    // ignore stdin errors
  }
}

async function main() {
  await drainStdin();

  try {
    const info = inspectAppPatch({ checkCodesign: false });
    const result = evaluateSentinelState(info, cliPath);
    if (result.notify && result.markdown) {
      const payload = {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: result.markdown,
              },
            },
          },
        ],
      };
      process.stdout.write(JSON.stringify(payload) + '\n');
      return;
    }
  } catch {
    // Never fail session startup on sentinel inspection errors
  }

  process.stdout.write('{}\n');
}

main();
