'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Call before Playwright's Android platform shim and before loading the browser.
// Direct `node ...` and npm invocations share the same phone-wide admission lock.
module.exports = function guardBrowserCheck(script, { liveModel = false } = {}) {
  const isTermux = process.platform === 'android' ||
    (process.env.PREFIX || '').startsWith('/data/data/com.termux/');
  if (!isTermux) return;
  if (process.env.CODEX_MEMORY_SAFE_ACTIVE === '1') {
    const startLimit = Number(process.env.CODEX_MEMORY_SAFE_MIN_AVAILABLE_MB);
    const reserve = Number(process.env.CODEX_MEMORY_SAFE_RESERVE_MB);
    const requiredStart = liveModel ? 2560 : 1536;
    const requiredReserve = liveModel ? 1280 : 1024;
    if (!(startLimit >= requiredStart && reserve >= requiredReserve)) {
      console.error(`Browser check needs a guard with --min-available-mb ${requiredStart} --reserve-mb ${requiredReserve}`);
      process.exit(75);
    }
    return;
  }
  const guard = path.join(os.homedir(), '.local/bin/memory-safe');
  try {
    fs.accessSync(guard, fs.constants.X_OK);
  } catch {
    throw new Error('Termux browser checks require ~/.local/bin/memory-safe; see ~/.termux/MEMORY-SAFETY.md');
  }
  const limits = liveModel
    ? ['--min-available-mb', '2560', '--reserve-mb', '1280', '--wait-seconds', '10']
    : [];
  const args = [...limits, '--', process.execPath, ...process.execArgv,
    path.resolve(script), ...process.argv.slice(2)];
  // Node 24 on this phone supports execve: replace the launcher to avoid keeping
  // an extra Node process resident while waiting for admission.
  if (typeof process.execve === 'function') {
    process.execve(guard, [guard, ...args], process.env);
  } else {
    const result = require('node:child_process').spawnSync(guard, args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exit(result.status ?? (result.signal === 'SIGINT' ? 130 : 1));
  }
};
