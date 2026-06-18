'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { prefix, error } = require('./core.cjs');
const { createDefaultState, writeState, atomicWriteSync } = require('./state.cjs');
const { detectPlatform } = require('./platform.cjs');
const { isGitRepo, gitInit, gitCommit } = require('./git.cjs');

/**
 * Resolve a path relative to the package root (two levels up from __dirname).
 * @param {...string} segments - Path segments relative to package root
 * @returns {string}
 */
function packagePath(...segments) {
  return path.join(__dirname, '..', '..', ...segments);
}

/**
 * Print ASCII art banner for init command.
 */
function showBanner() {
  console.log('');
  console.log('  ╔═══════════════════════════════════════════════════════════╗');
  console.log('  ║                                                           ║');
  console.log('  ║   ████  █████ █   █  ████  ███  ████  █████ █████ █   █     ║');
  console.log('  ║   █   █ █     █   █ █     █   █ █   █   █   █      █ █      ║');
  console.log('  ║   █   █ ███   █   █ █     █   █ ████    █   ███     █       ║');
  console.log('  ║   █   █ █      █ █  █     █   █ █  █    █   █      █ █      ║');
  console.log('  ║   ████  █████   █    ████  ███  █   █   █   █████ █   █     ║');
  console.log('  ║                                                           ║');
  console.log('  ║   AI workflow orchestrator for Claude Code                ║');
  console.log('  ║                                                           ║');
  console.log('  ╚═══════════════════════════════════════════════════════════╝');
  console.log('');
}

/**
 * Merge devcortex SessionStart hook into .claude/settings.json.
 * Preserves existing settings and hooks.
 * @param {string} cwd - Working directory
 */
function registerClaudeHooks(cwd) {
  const claudeDir = path.join(cwd, '.claude');
  const settingsPath = path.join(claudeDir, 'settings.json');

  // Read existing or start fresh — backup before modifying if parse fails
  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      // Backup corrupted settings before resetting
      try {
        fs.copyFileSync(settingsPath, settingsPath + '.backup');
      } catch { /* backup of corrupted settings is best-effort; original will be reset regardless */ }
      settings = {};
    }
  }

  // Ensure hooks object exists
  if (!settings.hooks) {
    settings.hooks = {};
  }

  // Helper: create Claude Code hook entry in new format {matcher, hooks: [{type, command}]}
  function makeHookEntry(command) {
    return { matcher: '', hooks: [{ type: 'command', command }] };
  }

  // Helper: check if a hook command is already registered (handles both old and new format)
  function isHookRegistered(hookArray, searchStr) {
    if (!Array.isArray(hookArray)) return false;
    return hookArray.some(entry => {
      if (entry.command && entry.command.includes(searchStr)) return true;
      if (entry.hooks) return entry.hooks.some(h => h.command && h.command.includes(searchStr));
      return false;
    });
  }

  // SessionStart hook
  if (!Array.isArray(settings.hooks.SessionStart)) {
    settings.hooks.SessionStart = [];
  }
  if (!isHookRegistered(settings.hooks.SessionStart, 'bootstrap.sh')) {
    settings.hooks.SessionStart.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/bootstrap.sh"')
    );
  }

  // StatusLine configuration (top-level, NOT under hooks)
  if (!settings.statusLine) {
    settings.statusLine = {
      type: 'command',
      command: 'bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/statusline.sh"'
    };
  }

  // PostToolUse hook for context alerts
  if (!Array.isArray(settings.hooks.PostToolUse)) {
    settings.hooks.PostToolUse = [];
  }
  if (!isHookRegistered(settings.hooks.PostToolUse, 'post-tool-use.sh')) {
    settings.hooks.PostToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/post-tool-use.sh"')
    );
  }

  // UserPromptSubmit hook for pipeline state injection
  if (!Array.isArray(settings.hooks.UserPromptSubmit)) {
    settings.hooks.UserPromptSubmit = [];
  }
  if (!isHookRegistered(settings.hooks.UserPromptSubmit, 'user-prompt-submit.sh')) {
    settings.hooks.UserPromptSubmit.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/user-prompt-submit.sh"')
    );
  }

  // PreToolUse hook for structural pipeline enforcement (blocks Write/Edit outside execution phases)
  if (!Array.isArray(settings.hooks.PreToolUse)) {
    settings.hooks.PreToolUse = [];
  }
  if (!isHookRegistered(settings.hooks.PreToolUse, 'pre-tool-use.sh')) {
    settings.hooks.PreToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/pre-tool-use.sh"')
    );
  }

  // PreToolUse — secret detection gate (blocks Write/Edit containing secrets)
  if (!isHookRegistered(settings.hooks.PreToolUse, 'pre-tool-use-secrets.sh')) {
    settings.hooks.PreToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/pre-tool-use-secrets.sh"')
    );
  }

  // PreToolUse — agent enforcement (blocks non-devcortex agents during pipeline)
  if (!isHookRegistered(settings.hooks.PreToolUse, 'pre-tool-use-agent.sh')) {
    settings.hooks.PreToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/pre-tool-use-agent.sh"')
    );
  }

  // PostToolUse — quality scanner (anti-pattern advisory after Write/Edit)
  if (!isHookRegistered(settings.hooks.PostToolUse, 'post-tool-use-quality.sh')) {
    settings.hooks.PostToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/post-tool-use-quality.sh"')
    );
  }

  // PostToolUse — test result capture (captures test output to bridge file)
  if (!isHookRegistered(settings.hooks.PostToolUse, 'post-tool-use-tests.sh')) {
    settings.hooks.PostToolUse.push(
      makeHookEntry('bash "$CLAUDE_PROJECT_DIR/.devcortex/hooks/post-tool-use-tests.sh"')
    );
  }

  // Write settings
  fs.mkdirSync(claudeDir, { recursive: true });
  atomicWriteSync(settingsPath, JSON.stringify(settings, null, 2));
}

/**
 * Clean up legacy skill directories from previous devcortex versions.
 * Skills have been replaced by agent definitions + command markdown (GSD-style).
 * @param {string} cwd - Working directory
 */
function cleanupLegacySkills(cwd) {
  // Only remove devcortex-created skill directories, NOT the entire .claude/skills/
  const devcortexSkillNames = ['devcortex', 'tdd', 'debug', 'verify-complete', 'defense-in-depth', 'review-request', 'review-receive', 'brainstorm'];

  const claudeSkillsDir = path.join(cwd, '.claude', 'skills');
  if (fs.existsSync(claudeSkillsDir)) {
    for (const name of devcortexSkillNames) {
      const skillDir = path.join(claudeSkillsDir, name);
      if (fs.existsSync(skillDir)) {
        try { fs.rmSync(skillDir, { recursive: true, force: true }); } catch { /* cleanup: legacy skill removal is best-effort */ }
      }
    }
  }

  // .devcortex/skills/ is entirely devcortex-owned, safe to remove completely
  const devcortexSkillsDir = path.join(cwd, '.devcortex', 'skills');
  if (fs.existsSync(devcortexSkillsDir)) {
    try { fs.rmSync(devcortexSkillsDir, { recursive: true, force: true }); } catch { /* cleanup: legacy skills dir removal is best-effort */ }
  }
}

/**
 * Register devcortex agent definitions in .claude/agents/.
 * Copies devcortex-* agent .md files so Claude Code uses devcortex-specific agents
 * instead of falling back to globally installed alternatives (e.g. GSD).
 * @param {string} cwd - Working directory
 */
function registerAgents(cwd) {
  const src = packagePath('agents');
  if (!fs.existsSync(src)) {
    return;
  }
  const dest = path.join(cwd, '.claude', 'agents');
  fs.mkdirSync(dest, { recursive: true });
  for (const file of fs.readdirSync(src)) {
    if (file.startsWith('devcortex-') && file.endsWith('.md')) {
      fs.copyFileSync(path.join(src, file), path.join(dest, file));
    }
  }
}

/**
 * Register command files from commands/devcortex/ into .claude/commands/devcortex/.
 * @param {string} cwd - Working directory
 */
function registerCommands(cwd) {
  const src = packagePath('commands', 'devcortex');
  if (!fs.existsSync(src)) {
    return;
  }
  const dest = path.join(cwd, '.claude', 'commands', 'devcortex');
  try {
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(src, dest, { recursive: true });
  } catch (err) {
    process.stderr.write(`[devcortex] Warning: failed to register commands: ${err.message}. Check write permissions on .claude/commands/\n`);
  }
}

/**
 * Run the init command.
 * @param {string[]} args - CLI arguments after 'init'
 */
async function run(args = []) {
  const { values } = parseArgs({
    args,
    options: {
      force: { type: 'boolean', default: false }
    },
    strict: false
  });

  const cwd = process.cwd();
  const devcortexDir = path.join(cwd, '.devcortex');

  // Pre-flight: check existing .devcortex/
  if (fs.existsSync(devcortexDir)) {
    if (!values.force) {
      const { RecoverableError, ERROR_CODES } = require('./errors.cjs');
      throw new RecoverableError("'.devcortex/' already exists. Use --force to wipe and recreate.", {
        code: ERROR_CODES.COMMAND_PRECONDITION,
      });
    }
    // --force: remove existing
    console.log(prefix('WARNING: --force will delete all devcortex state, plans, sessions, and history.'));
    console.log(prefix(`Removing: ${devcortexDir}`));
    fs.rmSync(devcortexDir, { recursive: true, force: true });
  }

  // Show banner
  showBanner();

  // Detect platform (currently only claude-code is supported)
  const platform = detectPlatform();

  // Create .devcortex/ skeleton (matches health.cjs EXPECTED_SUBDIRS)
  fs.mkdirSync(path.join(devcortexDir, 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(devcortexDir, 'debug'), { recursive: true });
  fs.mkdirSync(path.join(devcortexDir, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(devcortexDir, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(devcortexDir, 'codebase'), { recursive: true });

  // Create default state and write devcortex.json + STATE.md
  const state = createDefaultState(platform);

  // Merge global defaults from ~/.devcortex/defaults.json if it exists
  try {
    const { deepMerge } = require('./config.cjs');
    const os = require('node:os');
    const globalDefaultsPath = path.join(os.homedir(), '.devcortex', 'defaults.json');
    if (fs.existsSync(globalDefaultsPath)) {
      const globalDefaults = JSON.parse(fs.readFileSync(globalDefaultsPath, 'utf8'));
      // Apply global defaults as fallback — project state wins over globals
      const merged = deepMerge(globalDefaults, state);
      Object.assign(state, merged);
    }
  } catch (err) {
    process.stderr.write(`[devcortex] Warning: failed to merge global defaults (~/.devcortex/defaults.json): ${err.message}. Continuing with default state.\n`);
  }

  writeState(devcortexDir, state);

  // Copy bootstrap.sh hook
  const hookSrc = packagePath('hooks', 'bootstrap.sh');
  const hookDest = path.join(devcortexDir, 'hooks', 'bootstrap.sh');
  fs.copyFileSync(hookSrc, hookDest);
  fs.chmodSync(hookDest, 0o755);

  // Copy monitoring hooks
  const statuslineSrc = packagePath('hooks', 'statusline.sh');
  const postToolSrc = packagePath('hooks', 'post-tool-use.sh');
  if (fs.existsSync(statuslineSrc)) {
    fs.copyFileSync(statuslineSrc, path.join(devcortexDir, 'hooks', 'statusline.sh'));
    fs.chmodSync(path.join(devcortexDir, 'hooks', 'statusline.sh'), 0o755);
  }
  if (fs.existsSync(postToolSrc)) {
    fs.copyFileSync(postToolSrc, path.join(devcortexDir, 'hooks', 'post-tool-use.sh'));
    fs.chmodSync(path.join(devcortexDir, 'hooks', 'post-tool-use.sh'), 0o755);
  }

  // Copy update check hook
  const checkUpdateSrc = packagePath('hooks', 'check-update.sh');
  if (fs.existsSync(checkUpdateSrc)) {
    fs.copyFileSync(checkUpdateSrc, path.join(devcortexDir, 'hooks', 'check-update.sh'));
    fs.chmodSync(path.join(devcortexDir, 'hooks', 'check-update.sh'), 0o755);
  }

  // Copy user prompt submit hook
  const userPromptSrc = packagePath('hooks', 'user-prompt-submit.sh');
  if (fs.existsSync(userPromptSrc)) {
    fs.copyFileSync(userPromptSrc, path.join(devcortexDir, 'hooks', 'user-prompt-submit.sh'));
    fs.chmodSync(path.join(devcortexDir, 'hooks', 'user-prompt-submit.sh'), 0o755);
  }

  // Copy pre-tool-use hook (structural pipeline enforcement — mandatory)
  const preToolSrc = packagePath('hooks', 'pre-tool-use.sh');
  if (fs.existsSync(preToolSrc)) {
    fs.copyFileSync(preToolSrc, path.join(devcortexDir, 'hooks', 'pre-tool-use.sh'));
    fs.chmodSync(path.join(devcortexDir, 'hooks', 'pre-tool-use.sh'), 0o755);
  }

  // Copy new enforcement hooks (secrets, agent, quality, tests)
  const newHooks = [
    'pre-tool-use-secrets.sh',
    'pre-tool-use-agent.sh',
    'post-tool-use-quality.sh',
    'post-tool-use-tests.sh'
  ];
  for (const hookFile of newHooks) {
    const src = packagePath('hooks', hookFile);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(devcortexDir, 'hooks', hookFile));
      fs.chmodSync(path.join(devcortexDir, 'hooks', hookFile), 0o755);
    }
  }

  // Write .gitignore
  const gitignoreContent = [
    '*.tmp',
    '*.lock',
    '.update-check.json',
    'storm/fragments/',
    'storm/events.jsonl',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(devcortexDir, '.gitignore'), gitignoreContent, 'utf8');

  // Output lines
  console.log(prefix('Created .devcortex/ directory'));
  console.log(prefix(`Platform: ${platform}`));

  registerClaudeHooks(cwd);
  console.log(prefix('Registered SessionStart hook'));

  cleanupLegacySkills(cwd);

  registerCommands(cwd);
  console.log(prefix('Registered devcortex commands'));

  // Generate framework-specific stack commands from detected stack
  const { detectProject } = require('./detect.cjs');
  const { generateStackCommands } = require('./skill-generator.cjs');
  const detection = detectProject(cwd);
  const skillResult = generateStackCommands(cwd, detection);
  if (skillResult.generated.length > 0) {
    console.log(prefix(`Generated ${skillResult.generated.length} stack commands for ${skillResult.framework}`));
  }

  registerAgents(cwd);
  console.log(prefix('Registered devcortex agents'));

  // Generate specialist agents + stack profile (Stack Intelligence)
  const { generateSpecialistAgents } = require('./agent-generator.cjs');
  const { getCatalogEntry } = require('./stack-catalog.cjs');
  const agentResult = generateSpecialistAgents(cwd, detection);
  if (agentResult.generated.length > 0) {
    console.log(prefix(`Generated ${agentResult.generated.length} specialist agents for ${agentResult.framework}`));
    // Write stack profile so pipeline can use it
    const stackDir = path.join(devcortexDir, 'stack');
    fs.mkdirSync(stackDir, { recursive: true });
    const catalogEntry = getCatalogEntry(agentResult.framework);
    const profile = {
      framework: agentResult.framework,
      language: catalogEntry?.language || detection?.stack?.language || 'unknown',
      capabilities: catalogEntry?.capabilities || [],
      context7Id: catalogEntry?.context7Id || null,
      agents: agentResult.generated,
      enrichedAt: new Date().toISOString()
    };
    try { atomicWriteSync(path.join(stackDir, 'profile.json'), JSON.stringify(profile, null, 2)); } catch { /* non-fatal */ }
  }

  // Git integration — only commit paths that exist (stack/ may not be generated)
  const filesToCommit = [
    '.devcortex/devcortex.json',
    '.devcortex/STATE.md',
    '.devcortex/hooks/',
    '.devcortex/.gitignore',
    '.claude/settings.json',
    '.claude/commands/devcortex/',
    '.claude/commands/stack/',
    '.claude/agents/'
  ].filter(f => fs.existsSync(path.join(cwd, f)));

  if (!isGitRepo(cwd)) {
    gitInit(cwd);
    console.log(prefix('Initialized git repository'));
  }

  const committed = gitCommit('chore: initialize devcortex', filesToCommit, cwd);
  if (committed) {
    console.log(prefix('Committed: chore: initialize devcortex'));
  }

  console.log(prefix(''));
  console.log(prefix('Next: /devcortex:new-project to start planning'));
}

module.exports = { run, packagePath, registerClaudeHooks, registerAgents, registerCommands, cleanupLegacySkills };
