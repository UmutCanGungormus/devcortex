'use strict';

/**
 * Generate STATE.md content from state object.
 * Uses bullet-list-under-headers format (not YAML frontmatter).
 * @param {object} state - State object
 * @returns {string} Markdown content
 */
function generateStateMd(state) {
  const phase = state.phase || {};
  const session = state.session || {};
  const milestone = state.milestone || {};
  const blockers = state.blockers;

  const milestoneVersion = typeof milestone === 'object' ? milestone.current : milestone;
  const milestoneName = typeof milestone === 'object' ? milestone.name : null;

  const lines = [
    '# Devcortex State',
    '',
    '## Current Position',
    `- Phase: ${phase.current ?? 0}`,
    `- Status: ${phase.status || 'initialized'}`,
    `- Milestone: ${milestoneVersion || 'v1.0'}${milestoneName ? ` (${milestoneName})` : ''}`,
    '',
  ];

  if (Array.isArray(phase.phases) && phase.phases.length > 0) {
    lines.push('## Phases');
    for (const p of phase.phases) {
      if (typeof p === 'string') {
        lines.push(`- ${p}`);
      } else if (p && typeof p === 'object') {
        lines.push(`- Phase ${p.number}: ${p.name} [${p.status || 'Pending'}]`);
      }
    }
    lines.push('');
  }

  lines.push('## Session');
  if (session.lastPaused) lines.push(`- Last paused: ${session.lastPaused}`);
  if (session.snapshotPath) lines.push(`- Snapshot: ${session.snapshotPath}`);
  if (session.stoppedAt) lines.push(`- Stopped at: ${session.stoppedAt}`);
  if (session.resume) lines.push(`- Resume: ${session.resume}`);
  if (!session.lastPaused && !session.snapshotPath && !session.stoppedAt && !session.resume) {
    lines.push('- No active session (use devcortex pause to create a snapshot, then devcortex resume to restore)');
  }
  lines.push('');

  const auto = state.auto;
  if (auto && auto.active) {
    lines.push('## Auto Mode');
    lines.push(`- Active: ${auto.active}`);
    if (auto.started_at) lines.push(`- Started: ${auto.started_at}`);
    if (auto.current_step) lines.push(`- Current step: ${auto.current_step}`);
    lines.push(`- Phases completed: ${auto.phases_completed}${auto.max_phases ? '/' + auto.max_phases : ''}`);
    lines.push(`- Errors: ${auto.error_count}/${auto.max_errors}`);
    lines.push('');
  }

  const budget = state.budget;
  if (budget && budget.ceiling_usd !== null) {
    lines.push('## Budget');
    lines.push(`- Ceiling: $${budget.ceiling_usd}`);
    lines.push(`- Warn at: ${budget.warn_at_pct}%`);
    lines.push(`- Mode: ${budget.mode}`);
    lines.push('');
  }

  const timeout = state.timeout;
  if (timeout && !timeout.enabled) {
    lines.push('## Timeout');
    lines.push('- Enabled: false');
    lines.push('');
  } else if (timeout && (timeout.soft !== 20 || timeout.idle !== 5 || timeout.hard !== 45)) {
    lines.push('## Timeout');
    lines.push(`- Soft: ${timeout.soft}min`);
    lines.push(`- Idle: ${timeout.idle}min`);
    lines.push(`- Hard: ${timeout.hard}min`);
    lines.push(`- Max retries: ${timeout.max_retries}`);
    lines.push('');
  }

  if (phase.stuck_count > 0) {
    lines.push('## Recovery');
    lines.push(`- Stuck count: ${phase.stuck_count}`);
    if (phase.last_stuck_at) lines.push(`- Last stuck at: ${phase.last_stuck_at}`);
    if (phase.execution_started_at) lines.push(`- Execution started: ${phase.execution_started_at}`);
    lines.push('');
  }

  if (state.tasks && state.tasks.active && state.tasks.active.length > 0) {
    lines.push('');
    lines.push('## Active Tasks');
    for (const t of state.tasks.active) {
      lines.push(`- Task ${t.num}: ${t.slug} (${t.status})`);
    }
  }
  if (state.tasks && state.tasks.count > 0) {
    lines.push('');
    lines.push(`## Task Stats`);
    lines.push(`- Total: ${state.tasks.count}`);
    lines.push(`- Active: ${state.tasks.active ? state.tasks.active.length : 0}`);
    lines.push(`- Completed: ${state.tasks.history ? state.tasks.history.length : 0}`);
  }

  if (state.stories && state.stories.active && state.stories.active.length > 0) {
    lines.push('');
    lines.push('## Active Stories');
    for (const s of state.stories.active) {
      lines.push(`- ${s.version}: ${s.title} (${s.status})`);
    }
  }

  if (state.quick && state.quick.count > 0) {
    lines.push('');
    lines.push('## Quick Tasks');
    lines.push(`- Completed: ${state.quick.count}`);
    if (Array.isArray(state.quick.history)) {
      for (const q of state.quick.history.slice(-5)) {
        lines.push(`- Q${q.num}: ${q.description || 'task'} (${q.status || 'done'})`);
      }
    }
  }

  lines.push('');
  lines.push('## Blockers');
  if (Array.isArray(blockers) && blockers.length > 0) {
    for (const b of blockers) lines.push(`- ${b}`);
  } else {
    lines.push('- None');
  }

  lines.push('');
  return lines.join('\n');
}

module.exports = { generateStateMd };
