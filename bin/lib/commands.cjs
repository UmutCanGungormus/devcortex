'use strict';

const path = require('node:path');

/**
 * Command registry for all devcortex CLI commands.
 * Each entry defines name, description, usage, group, implemented status,
 * whether it needs .devcortex/ state, and optional args documentation.
 */
const COMMANDS = [
  // Setup
  {
    name: 'init',
    description: 'Initialize devcortex in current project',
    usage: 'devcortex init [--force]',
    group: 'Setup',
    implemented: true,
    needsState: false,
    handler: './lib/init.cjs',
    args: '  --force  Wipe and recreate existing .devcortex/ directory'
  },
  {
    name: 'new-project',
    description: 'Detect and map project, suggest next step',
    usage: 'devcortex new-project [--answers <json>]',
    group: 'Setup',
    implemented: true,
    needsState: true,
    handler: './lib/commands/new-project.cjs',
    args: '  --answers <json>      Provide user answers as JSON (goal and name)'
  },
  {
    name: 'help',
    description: 'Show all available commands',
    usage: 'devcortex help [command]',
    group: 'Setup',
    implemented: true,
    needsState: false,
    args: '  [command]  Show detailed help for a specific command'
  },
  {
    name: 'detect',
    description: 'Re-scan project and update detection data',
    usage: 'devcortex detect [--json] [--verbose]',
    group: 'Setup',
    implemented: true,
    needsState: true,
    handler: './lib/commands/detect.cjs',
    args: '  --json     Output detection result as JSON\n  --verbose  Show detailed detection data'
  },
  {
    name: 'enrich',
    description: 'Enrich project with specialist agents and Context7 docs',
    usage: 'devcortex enrich [--refresh] [--clean]',
    group: 'Setup',
    implemented: true,
    needsState: true,
    handler: './lib/commands/enrich.cjs',
    args: '  --refresh  Re-generate agents even if they exist\n  --clean    Remove all specialist agents and stack cache'
  },

  // Lifecycle
  {
    name: 'auto',
    description: 'Run autonomous phase execution (full pipeline loop)',
    usage: 'devcortex auto [--dry-run] [--stop] [--phase <n>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/auto.cjs',
    args: '  --dry-run    Show the runbook without modifying state\n  --stop       Stop auto mode and release lock\n  --phase <n>  Start from a specific phase number'
  },
  {
    name: 'discuss',
    description: 'Capture decisions before planning',
    usage: 'devcortex discuss [--phase <n>] [--save --decisions <json>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/discuss.cjs',
    args: '  --phase <n>            Target phase to discuss (default: current)\n  --save                 Save decisions to CONTEXT.md\n  --decisions <json>     Decisions JSON (used with --save)'
  },
  {
    name: 'plan',
    description: 'Create execution plans',
    usage: 'devcortex plan [--phase <n>] [--all]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/plan.cjs',
    args: '  --phase <n>  Target phase number to plan\n  --all        Plan all unplanned phases sequentially'
  },
  {
    name: 'quick',
    description: 'Quick task without full phase ceremony',
    usage: 'devcortex quick [--full] <description>',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/quick.cjs',
    args: '  --full            Enable plan checking + verification\n  --execute --task N  Execute task N\n  --verify --task N   Verify task N (--full only)\n  --complete --task N Complete and commit task N'
  },
  {
    name: 'story',
    description: 'Start a body of work with research, requirements, and roadmap',
    usage: 'devcortex story "title" [--continue] [--list] [--complete]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/story.cjs',
    args: '  "title"        Story title (optionally with version: "v1.1 Feature")\n  --continue     Resume current story step\n  --list         List all stories\n  --complete     Complete current story\n  --status       Show story progress\n  --research     Force research phase\n  --no-research  Skip research'
  },
  {
    name: 'new-task',
    description: 'Create a significant task with full pipeline (supports parallel multi-task)',
    usage: 'devcortex new-task "description" [--light] [--parallel] [--continue [N]] [--switch N] [--merge N] [--status [N]] [--complete [N]] [--list] [--promote N]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/new-task.cjs',
    args: '  --light          Skip discuss and verify (fast mode, research still mandatory)\n  --parallel       Run concurrently in an isolated git worktree + branch (requires git)\n  --continue [N]   Advance task N one step (defaults to the focused task)\n  --switch N       Change which task bare --continue targets\n  --merge N        Merge a completed parallel task\'s branch back, then remove its worktree\n  --status [N]     Ledger-backed resume digest for task N, or all active tasks\n  --complete [N]   Force-complete task N (skip verify; review still required)\n  --list           List all active and completed tasks\n  --promote N      Promote task N to a roadmap phase'
  },
  {
    name: 'execute',
    description: 'Execute plans with verification',
    usage: 'devcortex execute [--plan <id>] [--worktree]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    args: '  --plan <id>   Specific plan to execute (e.g. 01-02)\n  --worktree    Create isolated git worktree for phase execution'
  },
  {
    name: 'review',
    description: 'Code review after execution',
    usage: 'devcortex review [--phase <n>] [--spec-only] [--quality-only]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/review.cjs',
    args: '  --phase <n>       Phase to review\n  --spec-only       Run only spec compliance review (Pass 1)\n  --quality-only    Run only code quality review (Pass 2)'
  },
  {
    name: 'verify',
    description: 'Run verification checks on completed work',
    usage: 'devcortex verify [--phase <n>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/verify.cjs',
    args: '  --phase <n>  Phase to verify'
  },
  {
    name: 'complete',
    description: 'Mark phase or milestone as complete',
    usage: 'devcortex complete [--phase <n>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/complete.cjs',
    args: '  --phase <n>  Phase to mark complete'
  },
  {
    name: 'remove',
    description: 'Remove/cancel a task, story, or quick task',
    usage: 'devcortex remove <task|story|quick> <number> [--confirm] [--force]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/remove.cjs',
    args: '  <task|story|quick>  Entity type\n  <number>            Entity number\n  --confirm           Execute removal\n  --force             Override safety checks'
  },
  {
    name: 'map',
    description: 'Map codebase structure and patterns',
    usage: 'devcortex map [--focus tech|arch|quality|concerns]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/map.cjs',
    args: '  --focus <area>  Focus on specific area: tech, arch, quality, or concerns'
  },
  {
    name: 'phase',
    description: 'Manage project phases (add, remove, reorder)',
    usage: 'devcortex phase <add|insert|remove|reorder|list>',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/phase-manage.cjs',
    args: '  add       Add a new phase\n  insert    Insert decimal phase (e.g. 2.1)\n  remove    Remove a phase\n  reorder   Reorder phases\n  list      Show all phases (default)'
  },

  {
    name: 'debug',
    description: 'Debug an issue with structured hypothesis-driven investigation',
    usage: 'devcortex debug <description> [--list] [--resume <session>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/debug.cjs',
    args: '  <description>        Issue description or error message\n  --list               List existing debug sessions\n  --resume <session>   Resume an existing debug session'
  },
  {
    name: 'checkpoint',
    description: 'Human-in-the-loop gate: pause for input and resume on answer',
    usage: 'devcortex checkpoint --ask <json> | --status | --clear',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/checkpoint.cjs',
    args: '  --ask <json>      Post a checkpoint and block until answered (agent use)\n  --timeout <secs>  Max wait for --ask (default 1800)\n  --status          Show the pending checkpoint\n  --clear           Remove any pending checkpoint'
  },
  {
    name: 'audit',
    description: 'Audit milestone with cross-phase integration verification',
    usage: 'devcortex audit [--phase <n>] [--json] [--auto-fix]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/audit.cjs',
    args: '  --phase <n>    Audit a single phase\n  --json         Output results as JSON\n  --auto-fix, -f Generate remediation phases for gaps'
  },
  {
    name: 'add-tests',
    description: 'Generate test files from phase plans and implementation summaries',
    usage: 'devcortex add-tests [--phase <n>] [--json]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/add-tests.cjs',
    args: '  --phase <n>  Target phase number (default: current)\n  --json       Output prompt as JSON'
  },
  {
    name: 'assumptions',
    description: 'Surface and validate assumptions before planning a phase',
    usage: 'devcortex assumptions [--phase <n>] [--json]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/assumptions.cjs',
    args: '  --phase <n>  Target phase number (default: current)\n  --json       Output prompt as JSON'
  },

  {
    name: 'uat',
    description: 'Conversational user acceptance testing -- verify criteria with the user',
    usage: 'devcortex uat [--phase <n>]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/uat.cjs',
    args: '  --phase <n>  Target phase number (default: current)'
  },
  {
    name: 'todo',
    description: 'Track TODO/FIXME/HACK annotations and manual todo items',
    usage: 'devcortex todo [--scan] [--add <text>] [--list] [--clean]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/todo.cjs',
    args: '  --scan         Scan project for TODO/FIXME annotations\n  --add <text>   Add a manual todo item\n  --list         List all tracked todos (default)\n  --clean        Mark all open todos as done'
  },
  {
    name: 'ship',
    description: 'Git branch lifecycle -- readiness check, PR generation, squash guidance',
    usage: 'devcortex ship [--pr] [--status] [--squash]',
    group: 'Lifecycle',
    implemented: true,
    needsState: true,
    handler: './lib/commands/ship.cjs',
    args: '  --pr       Generate PR description from phase artifacts\n  --status   Show git branch and commit status\n  --squash   Get squash/merge recommendation'
  },

  // Session
  {
    name: 'status',
    description: 'Show project state (used by SessionStart hook)',
    usage: 'devcortex status [--json]',
    group: 'Session',
    implemented: true,
    needsState: true,
    args: '  --json  Output raw JSON (for hooks and piping)'
  },
  {
    name: 'progress',
    description: 'Show current progress and status',
    usage: 'devcortex progress [--verbose]',
    group: 'Session',
    implemented: true,
    needsState: true,
    handler: './lib/commands/progress.cjs',
    args: '  --verbose  Show full dashboard with all phases'
  },
  {
    name: 'pause',
    description: 'Save session state for later resumption',
    usage: 'devcortex pause [--note <msg>]',
    group: 'Session',
    implemented: true,
    needsState: true,
    handler: './lib/commands/pause.cjs',
    args: '  --note <msg>  Add a note about where you stopped'
  },
  {
    name: 'resume',
    description: 'Resume from last saved session state',
    usage: 'devcortex resume [--session <id>]',
    group: 'Session',
    implemented: true,
    needsState: true,
    handler: './lib/commands/resume.cjs',
    args: '  --session <id>  Resume a specific session by timestamp ID'
  },
  {
    name: 'recover',
    description: 'Detect and recover from crashes',
    usage: 'devcortex recover [--fix|--rollback|--dismiss]',
    group: 'Session',
    implemented: true,
    needsState: true,
    handler: './lib/commands/recover.cjs',
    args: '  --fix          Auto-resume from last checkpoint\n  --rollback     Revert to pre-crash state\n  --dismiss      Clear stale lock, move on'
  },
  {
    name: 'session',
    description: 'Manage the live-session markers (close a project to idle)',
    usage: 'devcortex session --close',
    group: 'Session',
    implemented: true,
    needsState: true,
    handler: './lib/commands/session.cjs',
    args: '  --close        Clear lock + stop auto + drop pending checkpoint + demote a running phase to planned'
  },
  // Tools
  {
    name: 'storm',
    description: 'Launch visual brainstorming server',
    usage: 'devcortex storm <topic> [--stop] [--port <n>] [--finalize]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/storm.cjs',
    args: '  <topic>       Topic to brainstorm\n  --stop         Stop running server\n  --port <n>     Custom port number\n  --finalize     Generate output.md from fragments'
  },
  {
    name: 'dashboard',
    description: 'Live monitoring dashboard',
    usage: 'devcortex dashboard [--browser|--stop|--status]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/dashboard.cjs',
    args: '  --browser      Open web dashboard in browser\n  --watch        Auto-refresh TUI every 3 seconds\n  --stop         Stop running dashboard server\n  --status       Show dashboard URL if running'
  },
  {
    name: 'design',
    description: 'Launch collaborative design server',
    usage: 'devcortex design "topic" [--port N] [--stop] [--finalize]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/design.cjs',
    args: '  "topic"        Design topic\n  --port <n>     Custom port number\n  --stop         Stop running design server\n  --finalize     Generate design output markdown'
  },
  {
    name: 'adr',
    description: 'Manage architecture decision records',
    usage: 'devcortex adr <create|list|search> [options]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    args: '  create              Create new ADR interactively\n  list [--phase <n>]   List ADRs (optionally filtered by phase)\n  search <term>        Search ADR content'
  },
  {
    name: 'brain',
    description: 'Render devcortex knowledge into an Obsidian-compatible vault (memory/ADRs/phases)',
    usage: 'devcortex brain <sync|path|open> [--set <path>] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/brain.cjs',
    args: '  sync                 Export this project\'s memory/ADRs/phases into the vault\n  journal [--weekly]   Write a dated dev-journal note from the ledger + git\n  path [--set <p>]     Show or set the vault path (config brain.vault_path)\n  open                 Print the vault path to open in Obsidian'
  },

  {
    name: 'pipeline',
    description: 'Scheduled autonomous pipelines (source → route to repo → fix → draft PR)',
    usage: 'devcortex pipeline <list|run|sync|next|record|state|enable|disable|set> [name] [options]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/pipeline.cjs',
    args: '  list                       List built-in recipes + state\n  run <name> [--dry-run]     Emit the runbook a routine session follows\n  sync <name> --items <json> Store items pulled from the source\n  next <name> [--json]       Next unprocessed (routed) item\n  record <name> [--processed ids|--cursor v|--outcome json]\n  state <name>               Show cursor/processed/last run\n  enable|disable <name>      Toggle recipe (off by default)\n  set <name> [--max-items N] [--draft-pr true|false] [--route <json>]\n  install <name> [--cron <expr>]  Print the /schedule routine spec'
  },

  {
    name: 'ledger',
    description: 'Inspect the cross-session activity ledger (tasks, agents, artifacts)',
    usage: 'devcortex ledger [--recent [N]] [--task N] [--artifacts] [--projects] [--all] [--project <path>] [--sql "SELECT ..."] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/ledger.cjs',
    args: '  (no flags)            Overview: backend, location, table counts, project + active-task summary\n  --recent [N]          Last N activity rows (default 20) for the current project\n  --task <N>            Resume digest + step timeline for task N\n  --artifacts           Artifact pointers (research/plan/summary/...) for the current project\n  --projects            All projects in the ledger with event counts\n  --all                 Do not scope to the current project (use with --recent/--artifacts)\n  --project <path>      Scope to a specific project path instead of the cwd\n  --sql "SELECT ..."    Run a read-only SELECT (sqlite backend only)\n  --json                Machine-readable output'
  },

  {
    name: 'recall',
    description: 'Cross-session recall: full-text search the activity ledger for prior work',
    usage: 'devcortex recall <query> [--all] [--limit N] [--project <path>] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/recall.cjs',
    args: '  <query>          Text to search across activity summaries/actions/steps\n  --all            Search across all projects (default: current project)\n  --limit <n>      Max matches (default 20)\n  --project <path> Scope to a specific project path\n  --json           Machine-readable output'
  },
  {
    name: 'alert',
    description: 'Fire a desktop notification (runs anywhere; for scheduled routines)',
    usage: 'devcortex alert message [--title t] [--level info|warn|urgent] [--no-desktop] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/alert.cjs'
  },
  {
    name: 'brief',
    description: 'Morning digest from cached alerts, activity ledger, and synced integrations',
    usage: 'devcortex brief [--project path] [--alert] [--limit N] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: false,
    handler: './lib/commands/brief.cjs'
  },

  {
    name: 'skills',
    description: 'Mine recurring workflows from the activity ledger into candidate skills',
    usage: 'devcortex skills mine [--write] [--min <n>] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/skills.cjs',
    args: '  mine        Mine recurring workflows from ledger activity\n  --write     Promote candidates to /stack:learned-* commands (else suggestion-only)\n  --min <n>   Min occurrences to qualify (default 3)\n  --json      Machine-readable output'
  },

  {
    name: 'memory',
    description: 'Inspect/record the per-project session memory (decisions, entities, patterns)',
    usage: 'devcortex memory <record-decision|record-entity|record-pattern|show|clear> [options]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/memory.cjs',
    args: '  record-decision   --context <c> --decision <d> --rationale <r> [--phase <n>]\n  record-entity     --name <n> --type <t> --description <d> [--location <l>]\n  record-pattern    --pattern <p> [--description <d>]\n  show              [--json]  Print the current memory digest\n  clear             --confirm Wipe the session memory store'
  },

  {
    name: 'integrations',
    description: 'Sync/inspect external task sources (Jira, Figma) surfaced on the dashboard',
    usage: 'devcortex integrations [show|sync|clear] [--source jira|figma] [--file f.json] [--query ...] [--mode ...] [--json]',
    group: 'Tools',
    implemented: true,
    needsState: true,
    handler: './lib/commands/integrations.cjs',
    args: '  show                  Print cached snapshots for all sources (default)\n  sync --source <s>     Write a normalized snapshot from stdin or --file (items JSON the skill pulled via MCP)\n  clear --source <s>    Delete a source snapshot\n  --source jira|figma   Which integration to target\n  --file <path>         Read items JSON from a file instead of stdin\n  --query <text>        Record the query (e.g. JQL) that produced the items\n  --mode <mode>         Record the active mode (off|show|suggest|auto)\n  --json                Machine-readable output'
  },

  // Config
  {
    name: 'config',
    description: 'Manage devcortex configuration',
    usage: 'devcortex config [set|get|list|reset|docs|export|import] [args] [--global]',
    group: 'Config',
    implemented: true,
    needsState: true,
    args: '  set <key> <value>     Set a configuration value\n  get <key>             Get a configuration value\n  list [--category X]   List all settings grouped by category\n  reset [key|category]  Reset to defaults\n  docs                  Show full schema reference\n  export                Export config as portable JSON\n  import <file.json>    Import config from file\n  --global              Target ~/.devcortex/defaults.json'
  },

  // Meta
  {
    name: 'update',
    description: 'Update tool files while preserving project state',
    usage: 'devcortex update [--check]',
    group: 'Meta',
    implemented: true,
    needsState: false,
    handler: './lib/commands/update.cjs',
    args: '  --check  Only check for new version, don\'t update'
  },
  {
    name: 'health',
    description: 'Run health diagnostics and auto-repair safe issues',
    usage: 'devcortex health [--fix] [--quick] [--json]',
    group: 'Meta',
    implemented: true,
    needsState: false,
    handler: './lib/commands/health.cjs',
    args: '  --fix    Enable aggressive repair of hooks and templates\n  --quick  Run safe checks only (used by bootstrap)\n  --json   Force JSON output'
  },
  {
    name: 'upgrade',
    description: 'Check and apply Devcortex updates',
    usage: 'devcortex upgrade',
    group: 'Meta',
    implemented: true,
    needsState: false,
    args: ''
  },
  {
    name: 'version',
    description: 'Show devcortex version',
    usage: 'devcortex version',
    group: 'Meta',
    implemented: true,
    needsState: false,
    args: ''
  }
];

/**
 * Group order for display purposes.
 */
const GROUP_ORDER = ['Setup', 'Lifecycle', 'Session', 'Tools', 'Config', 'Meta'];

/**
 * Get formatted help text for a single command.
 * @param {string} name - Command name
 * @returns {string|null} Formatted help text, or null if command not found
 */
function getCommandHelp(name) {
  const cmd = COMMANDS.find(c => c.name === name);
  if (!cmd) return null;

  let text = `${cmd.name} -- ${cmd.description}\n\nUsage: ${cmd.usage}`;
  if (cmd.args) {
    text += `\n\nArguments:\n${cmd.args}`;
  }
  return text;
}

/**
 * Generate full help text with commands grouped by lifecycle stage.
 * @returns {string} Formatted help text
 */
function showHelp() {
  const pkg = require(path.join(__dirname, '..', '..', 'package.json'));
  const lines = [`[devcortex] v${pkg.version} - AI development workflow orchestrator`, ''];

  for (const group of GROUP_ORDER) {
    const cmds = COMMANDS.filter(c => c.group === group);
    lines.push(`${group}:`);
    for (const cmd of cmds) {
      const padded = cmd.name.padEnd(14);
      lines.push(`  ${padded}${cmd.description}`);
    }
    lines.push('');
  }

  // Add command comparison for work-initiation commands
  lines.push('Which command to use?');
  lines.push(getCommandComparison());
  lines.push('');

  return lines.join('\n').trimEnd();
}

/**
 * Get a comparison table for the 3 work-initiation commands.
 * @returns {string} Formatted comparison table
 */
function getCommandComparison() {
  return [
    '  Command      Scope          Research  Discuss  Plan  Verify  Best For',
    '  -------      -----          --------  -------  ----  ------  --------',
    '  story        Multi-phase    Yes       Yes      Yes   Yes     New features, milestones',
    '  new-task     Single task    Optional  Optional Yes   Optional Significant changes',
    '  quick        Minimal        No        No       Mini  No      Bug fixes, small tweaks'
  ].join('\n');
}

/**
 * Show detailed help for a single unimplemented command.
 * Includes command name, description, usage, args, and status.
 * @param {string} name - Command name
 * @returns {string} Formatted help text
 */
function showCommandHelp(name) {
  const cmd = COMMANDS.find(c => c.name === name);
  if (!cmd) return null;

  let text = `[devcortex] /devcortex:${cmd.name} -- ${cmd.description}\n\nUsage: ${cmd.usage}`;
  if (cmd.args) {
    text += `\n${cmd.args}`;
  }
  text += '\n\nStatus: Coming soon.';
  return text;
}

module.exports = { COMMANDS, getCommandHelp, showHelp, showCommandHelp, getCommandComparison };
