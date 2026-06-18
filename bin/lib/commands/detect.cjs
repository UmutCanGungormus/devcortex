'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { output, prefix, success } = require('../core.cjs');
const { detectProject } = require('../detect.cjs');
const { atomicWriteSync } = require('../state.cjs');

/**
 * devcortex detect command.
 * Re-runs project detection and updates .devcortex/detection.json.
 * Shows diff of what changed since last detection.
 * @param {string[]} args - CLI arguments
 */
async function run(args = []) {
  const { values } = parseArgs({
    args,
    options: {
      json: { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false }
    },
    strict: false
  });

  const cwd = process.cwd();
  const devcortexDir = path.join(cwd, '.devcortex');
  const detectionPath = path.join(devcortexDir, 'detection.json');

  // Load previous detection for diff
  let previous = null;
  if (fs.existsSync(detectionPath)) {
    try { previous = JSON.parse(fs.readFileSync(detectionPath, 'utf8')); } catch { /* ignore */ }
  }

  // Run fresh detection
  const detection = detectProject(cwd);

  // Save detection
  atomicWriteSync(detectionPath, JSON.stringify(detection, null, 2));

  // Compute diff
  const changes = computeChanges(previous, detection);

  // Regenerate stack commands if framework changed
  if (changes.frameworkChanged) {
    try {
      const { generateStackCommands } = require('../skill-generator.cjs');
      const result = generateStackCommands(cwd, detection);
      if (result.generated.length > 0) {
        console.log(prefix(`Regenerated ${result.generated.length} stack commands for ${result.framework}`));
      }
    } catch { /* skill-generator may not exist yet */ }
  }

  if (values.json) {
    console.log(JSON.stringify({ action: 'detect', detection, changes }, null, 2));
    return { action: 'detect', detection, changes };
  }

  // Human output
  console.log(prefix('Project Detection'));
  console.log('');
  console.log(`  Type:       ${detection.type}`);
  console.log(`  Language:   ${detection.stack?.language || 'unknown'}`);
  console.log(`  Framework:  ${detection.stack?.framework || 'none'}`);
  // ... show infrastructure if present
  if (detection.infrastructure) {
    console.log(`  Docker:     ${detection.infrastructure.docker ? 'yes' : 'no'}`);
    console.log(`  CI/CD:      ${detection.infrastructure.ci || 'none'}`);
    console.log(`  Monorepo:   ${detection.infrastructure.monorepo || 'none'}`);
  }
  console.log(`  Features:   ${detection.features.join(', ') || 'none'}`);
  console.log(`  Summary:    ${detection.summary}`);
  console.log('');

  if (changes.length > 0) {
    console.log(prefix('Changes since last detection:'));
    for (const change of changes.items) {
      console.log(`  ${change}`);
    }
  } else if (previous) {
    console.log(prefix('No changes since last detection.'));
  } else {
    console.log(prefix('First detection run.'));
  }

  return { action: 'detect', detection, changes };
}

function computeChanges(previous, current) {
  if (!previous) return { items: [], frameworkChanged: false, length: 0 };
  const items = [];

  const prevFw = previous.stack?.framework || previous.stack?.primary?.framework;
  const currFw = current.stack?.framework || current.stack?.primary?.framework;
  const frameworkChanged = prevFw !== currFw;

  if (frameworkChanged) items.push(`Framework: ${prevFw || 'none'} → ${currFw || 'none'}`);

  const prevLang = previous.stack?.language || previous.stack?.primary?.language;
  const currLang = current.stack?.language || current.stack?.primary?.language;
  if (prevLang !== currLang) items.push(`Language: ${prevLang || 'none'} → ${currLang || 'none'}`);

  const prevFeatures = (previous.features || []).sort().join(',');
  const currFeatures = (current.features || []).sort().join(',');
  if (prevFeatures !== currFeatures) items.push(`Features changed`);

  if (previous.type !== current.type) items.push(`Type: ${previous.type} → ${current.type}`);

  return { items, frameworkChanged, length: items.length };
}

module.exports = { run };
