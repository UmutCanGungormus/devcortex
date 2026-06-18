'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, migrateState } = require('../state.cjs');
const { packagePath, registerClaudeHooks, registerAgents, registerCommands, cleanupLegacySkills } = require('../init.cjs');
const { output, error, success, prefix } = require('../core.cjs');

/**
 * Copy hook scripts from package to .devcortex/hooks/.
 * Preserves executable permissions.
 * @param {string} devcortexDir
 */
function copyHooks(devcortexDir) {
  const hooksDir = path.join(devcortexDir, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });

  const hookFiles = ['bootstrap.sh', 'statusline.sh', 'post-tool-use.sh', 'check-update.sh', 'user-prompt-submit.sh', 'pre-tool-use.sh', 'pre-tool-use-secrets.sh', 'pre-tool-use-agent.sh', 'post-tool-use-quality.sh', 'post-tool-use-tests.sh'];
  for (const file of hookFiles) {
    const src = packagePath('hooks', file);
    if (fs.existsSync(src)) {
      const dest = path.join(hooksDir, file);
      fs.copyFileSync(src, dest);
      try { fs.chmodSync(dest, 0o755); } catch { /* skip on unsupported FS */ }
    }
  }
}

/**
 * Update .devcortex/.gitignore with current patterns.
 * @param {string} devcortexDir
 */
function updateGitignore(devcortexDir) {
  const content = [
    '*.tmp',
    '*.lock',
    '.update-check.json',
    'storm/fragments/',
    'storm/events.jsonl',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(devcortexDir, '.gitignore'), content, 'utf8');
}

/**
 * Run the update command.
 * Updates tool files (hooks, agents, commands) while preserving project state.
 *
 * devcortex update          → Update tool files + migrate state
 * devcortex update --check  → Only check version, don't update
 *
 * @param {string[]} args
 * @param {object} [opts]
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const cwd = opts.cwd || process.cwd();

  // 1. Validate .devcortex/ exists
  if (!fs.existsSync(devcortexDir)) {
    error("No devcortex project found. Run 'npx devcortex init' first.");
    return { action: 'error', error: 'no-project', recovery: "Run 'devcortex init' to initialize" };
  }

  // 2. Read current state
  const state = readState(devcortexDir);
  if (!state) {
    error("Corrupted devcortex.json. Recovery: run 'devcortex health --fix' to repair, or 'devcortex init --force' to reset from scratch.");
    return { action: 'error', error: 'corrupted-state', recovery: "Run 'devcortex health --fix' to repair, or 'devcortex init --force' to reset" };
  }

  // 3. Get versions
  const installedVersion = state.version || '0.0.0';
  const packageVersion = require(path.join(__dirname, '..', '..', '..', 'package.json')).version;

  // --check mode
  if (args.includes('--check')) {
    const upToDate = installedVersion === packageVersion;
    const msg = upToDate
      ? `devcortex v${installedVersion} is up to date.`
      : `Update available: v${installedVersion} → v${packageVersion}. Run: npx devcortex update`;

    output({
      action: 'version-check',
      installed: installedVersion,
      package: packageVersion,
      upToDate
    }, prefix(msg));

    return { action: 'version-check', installed: installedVersion, package: packageVersion, upToDate };
  }

  // 4. Backup state before update
  const backupPath = path.join(devcortexDir, 'devcortex.json.pre-update');
  try {
    fs.copyFileSync(path.join(devcortexDir, 'devcortex.json'), backupPath);
  } catch (e) {
    error(`Could not backup devcortex.json: ${e.message}`);
    return { action: 'error', error: 'backup-failed', recovery: 'Check disk space and write permissions on .devcortex/ directory' };
  }

  // 5. Ensure required directories exist
  const requiredDirs = ['hooks', 'debug', 'specs', 'codebase'];
  for (const dir of requiredDirs) {
    fs.mkdirSync(path.join(devcortexDir, dir), { recursive: true });
  }

  // 6. Update hook scripts
  copyHooks(devcortexDir);

  // 7. Platform-specific updates
  registerClaudeHooks(cwd);
  cleanupLegacySkills(cwd);
  registerCommands(cwd);
  registerAgents(cwd);

  // 8. Migrate state (adds new fields, preserves all existing data)
  const migrated = migrateState(state);
  migrated.version = packageVersion;
  writeState(devcortexDir, migrated);

  // 9. Update .gitignore
  updateGitignore(devcortexDir);

  // 10. Clear update notification cache (notification should disappear after update)
  try { fs.unlinkSync(path.join(devcortexDir, '.update-check.json')); } catch { /* cleanup: ignore if already removed */ }

  // 11. Report
  const isUpgrade = installedVersion !== packageVersion;
  const msg = isUpgrade
    ? `Updated devcortex v${installedVersion} → v${packageVersion}. State preserved. Backup: devcortex.json.pre-update`
    : `devcortex v${packageVersion} tool files refreshed. State preserved.`;

  success(msg);

  const result = {
    action: 'updated',
    from: installedVersion,
    to: packageVersion,
    backup: backupPath,
    statePreserved: true,
    nextAction: '/devcortex:progress'
  };

  output(result, '');
  return result;
}

module.exports = { run };
