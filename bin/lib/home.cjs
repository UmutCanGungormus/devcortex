'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// Resolve the "home" devcortex dir when a command runs OUTSIDE a project
// (run-anywhere). Order: DEVCORTEX_HOME > DEVCORTEX_LEDGER_DIR > ~/.devcortex
function globalHome() {
  return process.env.DEVCORTEX_HOME
    || process.env.DEVCORTEX_LEDGER_DIR
    || path.join(os.homedir(), '.devcortex');
}

function resolveDevcortexDir(projectDir) {
  if (projectDir && fs.existsSync(projectDir)) return projectDir;
  return globalHome();
}

module.exports = { globalHome, resolveDevcortexDir };
