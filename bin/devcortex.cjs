#!/usr/bin/env node

// Version check MUST use only universally-supported syntax
// Must run before any require() that uses Node 22+ APIs
const major = parseInt(process.version.slice(1).split('.')[0], 10);
if (major < 22) {
  console.error('[devcortex] Error: Node.js 22 or higher is required.');
  console.error('[devcortex] Current version: ' + process.version);
  console.error('[devcortex] Install Node.js 22 LTS: https://nodejs.org');
  process.exit(1);
}

// Safe to use Node 22+ APIs after this point
const path = require('node:path');
const fs = require('node:fs');
const pkg = require(path.join(__dirname, '..', 'package.json'));
const { COMMANDS, showHelp, showCommandHelp, getCommandHelp } = require('./lib/commands.cjs');
const { output, error } = require('./lib/core.cjs');

/**
 * Check if .devcortex/ directory exists in the current working directory.
 * @returns {boolean}
 */
function hasDevcortexDir() {
  const devcortexDir = path.join(process.cwd(), '.devcortex');
  return fs.existsSync(devcortexDir);
}

async function main() {
  const args = process.argv.slice(2);

  // --version flag (before command dispatch)
  if (process.argv.includes('--version')) {
    console.log(`devcortex v${pkg.version}`);
    process.exit(0);
  }

  // --help flag (before command dispatch)
  if (process.argv.includes('--help')) {
    console.log(showHelp());
    process.exit(0);
  }

  const command = args[0];

  // No command: show help
  if (!command) {
    console.log(showHelp());
    process.exit(0);
  }

  // Look up command in registry
  const cmdEntry = COMMANDS.find(c => c.name === command);

  // Unknown command
  if (!cmdEntry) {
    error(`Unknown command: '${command}'. Run 'devcortex help' for available commands.`);
    process.exit(1);
  }

  // Commands that need state: check for .devcortex/ directory
  if (cmdEntry.needsState && !hasDevcortexDir()) {
    error("No devcortex project found. Run 'devcortex init' to get started.");
    process.exit(1);
  }

  // Dynamic dispatch for commands with handler field
  if (cmdEntry.handler) {
    const handlerPath = path.join(__dirname, cmdEntry.handler);
    if (fs.existsSync(handlerPath)) {
      const handler = require(handlerPath);
      if (typeof handler.run === 'function') {
        const result = await handler.run(args.slice(1), { devcortexDir: path.join(process.cwd(), '.devcortex') });
        if (result && result.action === 'error') process.exit(1);
        return; // Skip switch/case
      }
    }
  }

  // Fallback: route commands with special dispatch logic
  let cmdResult;
  switch (command) {
    case 'help': {
      const subCmd = args[1];
      if (subCmd) {
        const help = getCommandHelp(subCmd);
        if (help) {
          console.log(help);
        } else {
          error(`Unknown command: '${subCmd}'. Run 'devcortex help' for available commands.`);
          process.exit(1);
        }
      } else {
        console.log(showHelp());
      }
      break;
    }

    case 'version':
      output({ version: pkg.version }, `devcortex v${pkg.version}`);
      break;

    case 'init':
      cmdResult = await require('./lib/init.cjs').run(args.slice(1));
      break;

    case 'status': {
      const { readState } = require('./lib/state.cjs');
      const devcortexDir = path.join(process.cwd(), '.devcortex');
      const state = readState(devcortexDir);
      // Add nextAction field for bootstrap.sh consumption
      const nextAction = (!state.project || !state.project.name)
        ? '/devcortex:new-project'
        : '/devcortex:progress';
      const result = { ...state, nextAction };

      // Check for --json flag
      const jsonFlag = args.includes('--json');
      if (jsonFlag) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        // Human-readable output via output() helper
        const humanLines = [
          `Project: ${state.project?.name || 'unnamed'}`,
          `Phase: ${state.phase?.current ?? 0} (${state.phase?.status || 'initialized'})`,
          `Platform: ${state.platform || 'unknown'}`,
          `Next: ${nextAction}`
        ];
        output(result, humanLines.map(l => `[devcortex] ${l}`).join('\n'));
      }
      break;
    }

    case 'progress':
      cmdResult = await require('./lib/commands/progress.cjs').run(args.slice(1));
      break;

    case 'pause':
      cmdResult = await require('./lib/commands/pause.cjs').run(args.slice(1));
      break;

    case 'resume':
      cmdResult = await require('./lib/commands/resume.cjs').run(args.slice(1));
      break;

    case 'new-project':
      cmdResult = await require('./lib/commands/new-project.cjs').run(args.slice(1));
      break;

    case 'discuss':
      cmdResult = await require('./lib/commands/discuss.cjs').run(args.slice(1));
      break;

    case 'plan':
      cmdResult = await require('./lib/commands/plan.cjs').run(args.slice(1));
      break;

    case 'quick':
      cmdResult = await require('./lib/commands/quick.cjs').run(args.slice(1));
      break;

    case 'story':
      cmdResult = await require('./lib/commands/story.cjs').run(args.slice(1));
      break;

    case 'new-task':
      cmdResult = await require('./lib/commands/new-task.cjs').run(args.slice(1));
      break;

    case 'execute':
      if (args.includes('--auto') || args.includes('--dry-run') || args.includes('--stop')) {
        cmdResult = await require('./lib/commands/auto.cjs').run(args.slice(1));
      } else {
        cmdResult = await require('./lib/commands/execute.cjs').run(args.slice(1));
      }
      break;

    case 'verify':
      cmdResult = await require('./lib/commands/verify.cjs').run(args.slice(1));
      break;

    case 'complete':
      cmdResult = await require('./lib/commands/complete.cjs').run(args.slice(1));
      break;

    case 'phase':
      cmdResult = await require('./lib/commands/phase-manage.cjs').run(args.slice(1));
      break;

    case 'debug':
      cmdResult = await require('./lib/commands/debug.cjs').run(args.slice(1));
      break;

    case 'audit':
      cmdResult = await require('./lib/commands/audit.cjs').run(args.slice(1));
      break;

    case 'add-tests':
      cmdResult = await require('./lib/commands/add-tests.cjs').run(args.slice(1));
      break;

    case 'assumptions':
      cmdResult = await require('./lib/commands/assumptions.cjs').run(args.slice(1));
      break;

    case 'uat':
      cmdResult = await require('./lib/commands/uat.cjs').run(args.slice(1));
      break;

    case 'todo':
      cmdResult = await require('./lib/commands/todo.cjs').run(args.slice(1));
      break;

    case 'ship':
      cmdResult = await require('./lib/commands/ship.cjs').run(args.slice(1));
      break;

    case 'storm':
      cmdResult = await require('./lib/commands/storm.cjs').run(args.slice(1));
      break;

    case 'adr':
      cmdResult = await require('./lib/commands/adr.cjs').run(args.slice(1), { devcortexDir: path.join(process.cwd(), '.devcortex') });
      break;

    case 'config':
      cmdResult = await require('./lib/commands/config.cjs').run(args.slice(1), path.join(process.cwd(), '.devcortex'));
      break;

    case 'update':
      cmdResult = await require('./lib/commands/update.cjs').run(args.slice(1));
      break;

    case 'review':
      cmdResult = await require('./lib/commands/review.cjs').run(args.slice(1));
      break;

    case 'remove':
      cmdResult = await require('./lib/commands/remove.cjs').run(args.slice(1));
      break;

    case 'upgrade':
      cmdResult = await require('./lib/commands/upgrade.cjs').run(args.slice(1), {
        devcortexDir: path.join(process.cwd(), '.devcortex')
      });
      break;

    case 'health':
      cmdResult = await require('./lib/commands/health.cjs').run(args.slice(1));
      break;

    case 'detect':
      cmdResult = await require('./lib/commands/detect.cjs').run(args.slice(1));
      break;

    case 'enrich':
      cmdResult = await require('./lib/commands/enrich.cjs').run(args.slice(1), {
        devcortexDir: path.join(process.cwd(), '.devcortex')
      });
      break;

    case 'map':
      cmdResult = await require('./lib/commands/map.cjs').run(args.slice(1));
      break;

    case 'recover':
      cmdResult = await require('./lib/commands/recover.cjs').run(args.slice(1));
      break;

    case 'dashboard':
      cmdResult = await require('./lib/commands/dashboard.cjs').run(args.slice(1));
      break;

    case 'auto':
      cmdResult = await require('./lib/commands/auto.cjs').run(args.slice(1));
      break;

    case 'design':
      cmdResult = await require('./lib/commands/design.cjs').run(args.slice(1));
      break;

    default:
      // Unimplemented command: show full help text
      if (!cmdEntry.implemented) {
        console.log(showCommandHelp(command));
      }
      break;
  }

  // Exit with code 1 if any command returned an error
  if (cmdResult && cmdResult.action === 'error') process.exit(1);
}

process.on('unhandledRejection', (reason) => {
  const { DevcortexError } = require('./lib/errors.cjs');
  if (reason instanceof DevcortexError) {
    error(reason.toUserMessage());
  } else {
    error(`Unhandled error: ${reason?.message || reason}`);
  }
  process.exit(1);
});

main().catch(e => {
  const { DevcortexError } = require('./lib/errors.cjs');
  if (e instanceof DevcortexError) {
    error(e.toUserMessage());
  } else {
    error(e.message || String(e));
  }
  process.exit(1);
});
