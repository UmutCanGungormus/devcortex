'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { output, prefix } = require('../core.cjs');

/**
 * Read installed version from devcortex.json or package.json fallback.
 * @param {string} devcortexDir
 * @returns {string}
 */
function getInstalledVersion(devcortexDir) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(devcortexDir, 'devcortex.json'), 'utf8'));
    if (state.version && state.version !== 'unknown') return state.version;
  } catch { /* devcortex.json missing or unreadable; fall through to package.json */ }
  try {
    return require(path.join(__dirname, '..', '..', '..', 'package.json')).version;
  } catch { /* package.json unresolvable; fall through to 'unknown' */ }
  return 'unknown';
}

/**
 * Query npm registry for the latest published version of devcortex.
 * Returns null on any failure (network, timeout, invalid response).
 * @returns {string|null}
 */
function queryNpmVersion() {
  try {
    const raw = execFileSync('npm', ['view', 'devcortex', 'version'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const version = raw.trim();
    // Validate semver-like format
    if (/^\d+\.\d+\.\d+/.test(version)) return version;
    return null;
  } catch {
    return null;
  }
}

/**
 * Simple semver "is A < B" comparison for dotted version strings.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function isOlder(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) < (pb[i] || 0)) return true;
    if ((pa[i] || 0) > (pb[i] || 0)) return false;
  }
  return false;
}

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const cachePath = path.join(devcortexDir, '.update-check.json');

  const installed = getInstalledVersion(devcortexDir);

  // 1. Try npm registry first (authoritative source)
  const queryFn = typeof opts._queryNpmVersion === 'function' ? opts._queryNpmVersion : queryNpmVersion;
  const npmLatest = queryFn();

  if (npmLatest) {
    const updateAvailable = installed !== 'unknown' && isOlder(installed, npmLatest);

    // Update cache for other consumers (check-update hook, etc.)
    const cacheData = {
      update_available: updateAvailable,
      installed,
      latest: npmLatest,
      checked: Date.now()
    };
    try {
      fs.mkdirSync(devcortexDir, { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(cacheData, null, 2));
    } catch { /* cache write is best-effort; upgrade check still works without it */ }

    if (updateAvailable) {
      return showUpgradeAvailable(installed, npmLatest);
    }
    return showUpToDate(installed);
  }

  // 2. Fallback: read cache when npm is unreachable
  let cache = null;
  try {
    cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  } catch { /* cache missing or corrupt; treated as no cached data available */ }

  if (cache && cache.update_available) {
    return showUpgradeAvailable(cache.installed || installed, cache.latest);
  }

  return showUpToDate(installed);
}

function showUpToDate(installed) {
  const lines = [
    prefix('You are on the latest version.'),
    prefix(`Installed: ${installed}`)
  ];
  output({ action: 'up-to-date', installed }, lines.join('\n'));
  return { action: 'up-to-date', installed };
}

function showUpgradeAvailable(installed, latest) {
  const lines = [
    prefix(`Update available: ${installed} → ${latest}`),
    '',
    prefix('To upgrade, run:'),
    prefix(`  npx devcortex@${latest} update`),
    '',
    prefix('Or update globally:'),
    prefix('  npm install -g devcortex@latest'),
    '',
    prefix('After updating, restart Claude Code to pick up new features.')
  ];

  output({
    action: 'upgrade-available',
    installed,
    latest,
    command: `npx devcortex@${latest} update`
  }, lines.join('\n'));

  return { action: 'upgrade-available', installed, latest };
}

module.exports = { run, queryNpmVersion, isOlder };
