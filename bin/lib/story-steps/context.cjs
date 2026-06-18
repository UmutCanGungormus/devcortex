'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeState, syncPhaseStatus, atomicWriteSync } = require('../state.cjs');
const { output, error, prefix } = require('../core.cjs');
const { logEvent } = require('../logger.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');

/**
 * Activate a story: copy artifacts to .devcortex/ root, initialize phases.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {object} state - Application state
 * @param {string} storyDir - Path to story directory
 * @param {object} storyMeta - Story metadata
 * @returns {object} Result with action and activation data
 */
function stepActivate(devcortexDir, state, storyDir, storyMeta) {
  const rootRoadmapPath = path.join(devcortexDir, 'ROADMAP.md');
  const rootRequirementsPath = path.join(devcortexDir, 'REQUIREMENTS.md');

  // Archive existing root ROADMAP.md if present
  if (fs.existsSync(rootRoadmapPath)) {
    const prevPath = path.join(devcortexDir, 'ROADMAP.prev.md');
    fs.copyFileSync(rootRoadmapPath, prevPath);
  }

  // Copy story REQUIREMENTS.md and ROADMAP.md to .devcortex/ root
  const storyReqPath = path.join(storyDir, 'REQUIREMENTS.md');
  const storyRoadmapPath = path.join(storyDir, 'ROADMAP.md');

  if (fs.existsSync(storyReqPath)) {
    fs.copyFileSync(storyReqPath, rootRequirementsPath);
  }
  if (fs.existsSync(storyRoadmapPath)) {
    fs.copyFileSync(storyRoadmapPath, rootRoadmapPath);
  }

  // Parse ROADMAP.md to get phases
  const { parseRoadmap } = require('../roadmap.cjs');
  const roadmapData = parseRoadmap(devcortexDir);

  if (!roadmapData.phases || roadmapData.phases.length === 0) {
    error('ROADMAP.md produced zero phases. Cannot activate story. Recovery: edit .devcortex/ROADMAP.md to include at least one phase.');
    return { action: 'error', error: 'empty-roadmap', recovery: 'Edit ROADMAP.md to include at least one phase with ### Phase N: Name format' };
  }

  // Update state phases
  state.phase = state.phase || { current: 0, status: 'initialized', total: 0, phases: [] };
  state.phase.current = 1;
  state.phase.total = roadmapData.phases.length;
  state.phase.phases = roadmapData.phases.map(p => ({
    number: p.number,
    name: p.name,
    status: p.status === 'Pending' ? 'pending' : p.status.toLowerCase(),
    goal: p.goal
  }));
  // Sync AFTER phases array is rebuilt so per-phase status is correctly updated
  syncPhaseStatus(state, 'ready', state.phase.current);
  state.phase.stuck_count = 0;
  state.phase.last_stuck_at = null;

  // Update milestone
  state.milestone = state.milestone || { current: 'v1.0', name: null, history: [] };
  state.milestone.current = storyMeta.version;
  state.milestone.name = storyMeta.title;

  // Update story status
  storyMeta.status = 'active';
  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  // Update state stories
  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === storyMeta.dirName);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'active';
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, {
    type: 'story-activated',
    story: storyMeta.num,
    version: storyMeta.version,
    phases: roadmapData.phases.length
  });

  const humanLines = [
    prefix(`Story activated: ${storyMeta.version} ${storyMeta.title}`),
    '',
    prefix(`Milestone set to: ${storyMeta.version}`),
    prefix(`Phases loaded: ${roadmapData.phases.length}`),
    prefix('ROADMAP.md and REQUIREMENTS.md copied to .devcortex/ root'),
    ...(fs.existsSync(path.join(devcortexDir, 'ROADMAP.prev.md'))
      ? [prefix('Previous ROADMAP.md archived as ROADMAP.prev.md')]
      : []),
    '',
    prefix("Next: Use '/devcortex:discuss' to begin phase work.")
  ].join('\n');

  const result = {
    action: 'story-activated',
    story: storyMeta,
    phases: roadmapData.phases.length,
    nextAction: '/devcortex:discuss'
  };

  output(result, humanLines);
  return result;
}

/**
 * Complete the current story, archive it, bump milestone version.
 * @param {string} devcortexDir - Path to .devcortex/
 * @param {object} state - Application state
 * @returns {object} Result with action and completion data
 */
function handleComplete(devcortexDir, state) {
  state.stories = state.stories || { current: null, count: 0, active: [], history: [] };
  const currentSlug = state.stories.current;
  if (!currentSlug) {
    error('No active story to complete.');
    return { error: 'no-active-story' };
  }

  const storyDir = path.join(devcortexDir, 'stories', currentSlug);
  if (!fs.existsSync(storyDir)) {
    error(`Story directory not found: ${currentSlug}`);
    return { error: 'story-dir-not-found' };
  }

  const storyMetaPath = path.join(storyDir, 'story.json');
  let storyMeta;
  try {
    storyMeta = JSON.parse(fs.readFileSync(storyMetaPath, 'utf8'));
  } catch {
    error("Corrupt story.json. Cannot complete story. Recovery: run 'devcortex health --fix', or manually: delete .devcortex/stories/<version>/ directory, then edit .devcortex/devcortex.json to set stories.current to null");
    return { error: 'corrupt-story-meta' };
  }

  // Check if all phases are complete
  const allPhasesComplete = state.phase && Array.isArray(state.phase.phases) &&
    state.phase.phases.length > 0 &&
    state.phase.phases.every(p => isPhaseComplete(p.status));

  if (!allPhasesComplete && state.phase && state.phase.phases && state.phase.phases.length > 0) {
    const pending = state.phase.phases.filter(p => !isPhaseComplete(p.status));
    error(`Cannot complete story: ${pending.length} phase(s) still pending.`);

    const humanLines = [
      prefix('Incomplete phases:'),
      ...pending.map(p => prefix(`  Phase ${p.number}: ${p.name} (${p.status})`))
    ].join('\n');

    output({ error: 'phases-incomplete', pending }, humanLines);
    return { error: 'phases-incomplete', pending };
  }

  // Mark story complete
  storyMeta.status = 'complete';
  storyMeta.completed = new Date().toISOString();
  atomicWriteSync(storyMetaPath, JSON.stringify(storyMeta, null, 2));

  // Move from active to history
  state.stories.active = (state.stories.active || []).filter(s => s.dirName !== currentSlug);
  state.stories.history = state.stories.history || [];
  state.stories.history.push({
    num: storyMeta.num,
    version: storyMeta.version,
    title: storyMeta.title,
    slug: storyMeta.slug,
    dirName: storyMeta.dirName,
    completed: storyMeta.completed
  });
  state.stories.current = null;

  // Reset phase state for clean slate before next story
  state.phase = {
    current: 0,
    status: 'initialized',
    total: 0,
    phases: [],
    execution_started_at: null,
    stuck_count: 0,
    last_stuck_at: null
  };

  // Bump milestone version
  const currentVersion = storyMeta.version || 'v1.0';
  const versionMatch = currentVersion.match(/^v(\d+)\.(\d+)$/);
  let nextVersion = currentVersion;
  if (versionMatch) {
    const major = parseInt(versionMatch[1], 10);
    const minor = parseInt(versionMatch[2], 10) + 1;
    nextVersion = `v${major}.${minor}`;
  }
  state.milestone = state.milestone || { current: nextVersion, name: null, history: [] };
  state.milestone.current = nextVersion;
  state.milestone.name = null;

  // Add to milestone history
  state.milestone.history = state.milestone.history || [];
  state.milestone.history.push({
    version: storyMeta.version,
    title: storyMeta.title,
    completed: storyMeta.completed
  });

  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, {
    type: 'story-complete',
    story: storyMeta.num,
    version: storyMeta.version,
    title: storyMeta.title
  });

  const humanLines = [
    prefix(`Story completed: ${storyMeta.version} ${storyMeta.title}`),
    prefix(`Completed at: ${storyMeta.completed}`),
    '',
    prefix(`Milestone bumped to: ${nextVersion}`),
    '',
    prefix('Suggestions:'),
    prefix(`  Start next story: devcortex story "${nextVersion} Next feature"`),
    prefix('  View history: devcortex story --list')
  ].join('\n');

  const result = {
    action: 'story-completed',
    version: storyMeta.version,
    nextVersion,
    suggest: `/devcortex:story "${nextVersion} next"`
  };

  output(result, humanLines);
  return result;
}

module.exports = { stepActivate, handleComplete };
