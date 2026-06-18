'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus } = require('../state.cjs');
const { output, prefix, error } = require('../core.cjs');
const { padPhaseNumber } = require('../phase-utils.cjs');

/**
 * Parse simple YAML frontmatter from markdown content.
 * @param {string} content - Markdown with YAML frontmatter
 * @returns {{ frontmatter: object, body: string }}
 */
function parseFrontmatter(content) {
  const fm = { frontmatter: {}, body: content };

  if (!content.startsWith('---')) return fm;

  const endIdx = content.indexOf('---', 3);
  if (endIdx === -1) return fm;

  const yamlBlock = content.slice(3, endIdx).trim();
  const body = content.slice(endIdx + 3).trim();

  const frontmatter = {};
  for (const line of yamlBlock.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let value = line.slice(colonIdx + 1).trim();
    // Try to parse numbers
    if (/^\d+$/.test(value)) value = parseInt(value, 10);
    frontmatter[key] = value;
  }

  fm.frontmatter = frontmatter;
  fm.body = body;
  return fm;
}

/**
 * Extract named sections from markdown body.
 * Sections start with ## heading.
 * @param {string} body - Markdown body (after frontmatter)
 * @returns {object} Map of camelCase section names to content
 */
function parseSections(body) {
  const sections = {};
  const lines = body.split('\n');
  let currentKey = null;
  let currentLines = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      // Save previous section
      if (currentKey) {
        sections[currentKey] = currentLines.join('\n').trim();
      }
      // New section
      const heading = line.slice(3).trim();
      currentKey = heading
        .replace(/[^a-zA-Z0-9\s]/g, '')
        .split(/\s+/)
        .map((w, i) => i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join('');
      currentLines = [];
    } else if (currentKey) {
      currentLines.push(line);
    }
  }

  // Save last section
  if (currentKey) {
    sections[currentKey] = currentLines.join('\n').trim();
  }

  return sections;
}

/**
 * Build list of context files the resumed agent should read.
 * @param {string} devcortexDir
 * @param {number|string} phaseNumber
 * @returns {string[]} Paths relative to .devcortex/
 */
function buildContextFilesList(devcortexDir, phaseNumber) {
  const files = [];
  const stateMdPath = path.join(devcortexDir, 'STATE.md');
  if (fs.existsSync(stateMdPath)) files.push('.devcortex/STATE.md');

  if (phaseNumber) {
    const padded = padPhaseNumber(phaseNumber);
    const phasesDir = path.join(devcortexDir, 'phases');
    if (fs.existsSync(phasesDir)) {
      const dirs = fs.readdirSync(phasesDir).filter(d => d.startsWith(padded + '-'));
      if (dirs.length > 0) {
        const phaseDir = path.join(phasesDir, dirs[0]);
        const phaseFiles = fs.readdirSync(phaseDir);
        for (const f of phaseFiles) {
          if (f === 'CONTEXT.md' || f.startsWith('PLAN') || f.toUpperCase().startsWith('SUMMARY')) {
            files.push(`.devcortex/phases/${dirs[0]}/${f}`);
          }
        }
      }
    }
  }

  return files;
}

/**
 * Run the resume command.
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  // Check --session flag
  const sessionIdx = args.indexOf('--session');
  const sessionId = sessionIdx !== -1 && sessionIdx + 1 < args.length ? args[sessionIdx + 1] : null;

  let snapshotContent = null;
  let snapshotSource = null;

  if (sessionId) {
    // Load specific session
    const sessionPath = path.join(devcortexDir, 'sessions', `${sessionId}.md`);
    if (fs.existsSync(sessionPath)) {
      snapshotContent = fs.readFileSync(sessionPath, 'utf8');
      snapshotSource = sessionPath;
    } else {
      error(`Session not found: ${sessionId}`);
      return { action: 'error', error: 'session-not-found', recovery: "Run 'devcortex pause' to create a session, or check .devcortex/sessions/ for available sessions" };
    }
  } else {
    // Check for continue-here.md
    const defaultPath = path.join(devcortexDir, 'continue-here.md');
    if (fs.existsSync(defaultPath) && fs.statSync(defaultPath).isFile()) {
      snapshotContent = fs.readFileSync(defaultPath, 'utf8');
      snapshotSource = defaultPath;
    } else {
      // Check if sessions directory has files
      const sessionsDir = path.join(devcortexDir, 'sessions');
      if (fs.existsSync(sessionsDir)) {
        const sessionFiles = fs.readdirSync(sessionsDir)
          .filter(f => f.endsWith('.md'))
          .sort();

        if (sessionFiles.length > 0) {
          // List available sessions
          const sessions = sessionFiles.map(f => {
            const content = fs.readFileSync(path.join(sessionsDir, f), 'utf8');
            const { body } = parseFrontmatter(content);
            const sections = parseSections(body);
            const firstLine = (sections.currentState || '').split('\n')[0] || '';
            return {
              id: f.replace('.md', ''),
              file: f,
              summary: firstLine
            };
          });

          output(
            { sessions },
            [
              prefix('Multiple sessions available. Use --session <id> to select:'),
              ...sessions.map(s => `  ${s.id}  ${s.summary}`)
            ].join('\n')
          );
          return { sessions };
        }
      }

      error('No paused session found. Use /devcortex:pause to save a session first.');
      return { action: 'error', error: 'no-paused-session', recovery: "Use '/devcortex:pause' to save a session first" };
    }
  }

  // Parse snapshot
  const { frontmatter, body } = parseFrontmatter(snapshotContent);
  const sections = parseSections(body);

  // Build briefing
  const briefingLines = [
    prefix('=== Session Briefing ==='),
    '',
    prefix(`Phase: ${frontmatter.phase || '?'} (${frontmatter.status || '?'})`),
    prefix(`Paused at: ${frontmatter.paused_at || 'unknown'}`),
    ''
  ];

  if (sections.currentState) {
    briefingLines.push(prefix('Current State:'));
    briefingLines.push(`  ${sections.currentState}`);
    briefingLines.push('');
  }
  if (sections.completedWork) {
    briefingLines.push(prefix('Completed:'));
    for (const line of sections.completedWork.split('\n').filter(l => l.trim())) {
      briefingLines.push(`  ${line}`);
    }
    briefingLines.push('');
  }
  if (sections.remainingWork) {
    briefingLines.push(prefix('Remaining:'));
    for (const line of sections.remainingWork.split('\n').filter(l => l.trim())) {
      briefingLines.push(`  ${line}`);
    }
    briefingLines.push('');
  }
  if (sections.decisionsMade && sections.decisionsMade !== '- No decisions recorded yet') {
    briefingLines.push(prefix('Decisions:'));
    for (const line of sections.decisionsMade.split('\n').filter(l => l.trim()).slice(0, 10)) {
      briefingLines.push(`  ${line}`);
    }
    briefingLines.push('');
  }
  if (sections.currentPlanState && sections.currentPlanState !== '- No active plan') {
    briefingLines.push(prefix('Plan State:'));
    for (const line of sections.currentPlanState.split('\n').filter(l => l.trim())) {
      briefingLines.push(`  ${line}`);
    }
    briefingLines.push('');
  }
  if (sections.nextAction) {
    briefingLines.push(prefix(`Next: ${sections.nextAction}`));
  }

  // Build contextFiles list for the resumed agent to read
  const contextFiles = buildContextFilesList(devcortexDir, frontmatter.phase);

  // Restore pre-pause status if phase is currently paused
  try {
    const liveState = readState(devcortexDir);
    if (liveState && liveState.phase?.status === 'paused' && liveState.session?.prePauseStatus) {
      syncPhaseStatus(liveState, liveState.session.prePauseStatus, liveState.phase.current);
      liveState.session.prePauseStatus = null;
      writeState(devcortexDir, liveState);
    }
  } catch (e) {
    if (typeof process !== 'undefined' && process.stderr) {
      process.stderr.write(`[devcortex] Warning: could not restore pre-pause status — phase remains 'paused'. Run '/devcortex:recover --fix' to repair. (${e.message})\n`);
    }
    // Clear corrupt prePauseStatus to prevent infinite re-warn loop
    try {
      const s = readState(devcortexDir);
      if (s) { s.session.prePauseStatus = null; writeState(devcortexDir, s); }
    } catch { /* ignore secondary failure */ }
  }

  const result = {
    briefing: true,
    snapshot: { frontmatter, sections },
    source: snapshotSource,
    contextFiles
  };

  output(result, briefingLines.join('\n'));
  return result;
}

module.exports = { run };
