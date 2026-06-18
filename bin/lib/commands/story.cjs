'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { readState, writeState, atomicWriteSync } = require('../state.cjs');
const { output, error, prefix } = require('../core.cjs');
const { logEvent } = require('../logger.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');
const {
  CORE_QUESTIONS, buildBrownfieldQuestions,
  readDetection, generateProjectMd, validateRequirementsMd
} = require('../story-helpers.cjs');

// Step modules
const { stepResearch, stepSynthesize } = require('../story-steps/research.cjs');
const { stepRequirements } = require('../story-steps/requirements.cjs');
const { stepRoadmap } = require('../story-steps/roadmap.cjs');
const { stepActivate, handleComplete } = require('../story-steps/context.cjs');

async function run(args = [], opts = {}) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      continue: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      complete: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      research: { type: 'boolean', default: false },
      'no-research': { type: 'boolean', default: false },
      answers: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state || !state.project?.initialized) {
    error("Project not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'not-initialized', recovery: "Run '/devcortex:new-project' to initialize the project" };
  }

  if (values.list) return handleList(devcortexDir, state);
  if (values.status) return handleStatus(devcortexDir, state);
  if (values.complete) return handleComplete(devcortexDir, state);
  if (values.continue) return handleContinue(devcortexDir, state, values);

  // Answers for step 1 (after questions asked)
  if (values.answers) return handleAnswers(devcortexDir, state, values.answers);

  // New story
  const title = positionals.join(' ').trim();
  if (!title) {
    error('Usage: devcortex story "v1.1 Feature title" [--research] [--no-research]');
    return { action: 'error', error: 'no-title', recovery: 'Usage: devcortex story "v1.1 Feature title"' };
  }

  return handleNewStory(devcortexDir, state, title, values);
}

// ---------------------------------------------------------------------------
// handleNewStory
// ---------------------------------------------------------------------------

function handleNewStory(devcortexDir, state, title, options) {
  // Guard: no concurrent stories
  state.stories = state.stories || { current: null, count: 0, active: [], history: [] };
  if (state.stories.current) {
    error(`A story is already active: ${state.stories.current}. Complete it first or use --continue.`);
    return { action: 'error', error: 'story-already-active', current: state.stories.current, recovery: "Complete the active story first, or use 'devcortex story --continue'" };
  }

  // Extract version from title (e.g. "v1.1 Add auth" -> version "v1.1", rest = "Add auth")
  const versionMatch = title.match(/^(v\d+\.\d+)\s+(.+)$/i);
  let version, storyTitle;
  if (versionMatch) {
    version = versionMatch[1].toLowerCase();
    storyTitle = versionMatch[2].trim();
  } else {
    version = (state.milestone && state.milestone.current) || 'v1.0';
    storyTitle = title;
  }

  // Generate slug
  const slug = storyTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'story';

  const storyDirName = `${version}-${slug}`;
  const storyDir = path.join(devcortexDir, 'stories', storyDirName);
  fs.mkdirSync(storyDir, { recursive: true });

  // Story metadata
  const storyNum = (state.stories.count || 0) + 1;
  const storyMeta = {
    num: storyNum,
    version,
    title: storyTitle,
    slug,
    dirName: storyDirName,
    created: new Date().toISOString(),
    status: 'initialized',
    research: options.research || false,
    noResearch: options['no-research'] || false,
    completed: null
  };

  atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

  // Update state
  state.stories.current = storyDirName;
  state.stories.count = storyNum;
  state.stories.active = state.stories.active || [];
  state.stories.active.push({
    num: storyNum,
    version,
    title: storyTitle,
    slug,
    dirName: storyDirName,
    status: 'initialized'
  });
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, { type: 'story-init', story: storyNum, version, title: storyTitle, slug });

  // Build questions
  const detection = readDetection(devcortexDir);
  const isBrownfield = detection && detection.type === 'brownfield';
  const questions = isBrownfield
    ? buildBrownfieldQuestions(detection)
    : CORE_QUESTIONS;

  const humanLines = [
    prefix(`Story #${storyNum} created: ${version} ${storyTitle}`),
    prefix(`Directory: .devcortex/stories/${storyDirName}/`),
    '',
    prefix('Answer the following questions to define this story:'),
    '',
    ...questions.map((q, i) => {
      const lines = [`  ${i + 1}. ${q.text}`];
      if (q.options) {
        for (const opt of q.options) {
          lines.push(`     - ${opt.label}: ${opt.description}`);
        }
      }
      return lines.join('\n');
    }),
    '',
    prefix('Provide answers as JSON with --answers flag:'),
    prefix(`  devcortex story --answers '${JSON.stringify({ vision: '...', users: '...', features: '...', constraints: '...' })}'`)
  ].join('\n');

  const result = {
    action: 'story-ask-questions',
    questions,
    story: storyMeta
  };

  output(result, humanLines);
  return result;
}

// ---------------------------------------------------------------------------
// handleAnswers
// ---------------------------------------------------------------------------

function handleAnswers(devcortexDir, state, answersJson) {
  let answers;
  try {
    answers = JSON.parse(answersJson);
  } catch (e) {
    error(`Invalid JSON for --answers: ${e.message}`);
    return { action: 'error', error: 'invalid-answers-json', message: e.message, recovery: 'Ensure --answers value is valid JSON' };
  }

  state.stories = state.stories || { current: null, count: 0, active: [], history: [] };
  const currentSlug = state.stories.current;
  if (!currentSlug) {
    error('No active story. Start one with: devcortex story "title"');
    return { action: 'error', error: 'no-active-story', recovery: 'Start a story with: devcortex story "title"' };
  }

  const storyDir = path.join(devcortexDir, 'stories', currentSlug);
  if (!fs.existsSync(storyDir)) {
    error(`Story directory not found: ${currentSlug}`);
    return { action: 'error', error: 'story-dir-not-found', recovery: "Run 'devcortex health --fix' to repair, or start a new story" };
  }

  // Read detection for brownfield context
  const detection = readDetection(devcortexDir);

  // Generate and write PROJECT.md
  const projectMd = generateProjectMd(answers, detection);
  fs.writeFileSync(path.join(storyDir, 'PROJECT.md'), projectMd, 'utf8');

  // Update story.json
  const storyMetaPath = path.join(storyDir, 'story.json');
  let storyMeta;
  try {
    storyMeta = JSON.parse(fs.readFileSync(storyMetaPath, 'utf8'));
  } catch {
    error("Corrupt story.json. Cannot continue story. Recovery: run 'devcortex health --fix', or manually: delete .devcortex/stories/<version>/ directory, then edit .devcortex/devcortex.json to set stories.current to null");
    return { action: 'error', error: 'corrupt-story-meta', recovery: "Run 'devcortex health --fix' to repair story metadata" };
  }
  storyMeta.status = 'initialized';
  storyMeta.answersReceived = new Date().toISOString();
  atomicWriteSync(storyMetaPath, JSON.stringify(storyMeta, null, 2));

  // Update state active entry
  const activeIdx = (state.stories.active || []).findIndex(s => s.dirName === currentSlug);
  if (activeIdx >= 0) state.stories.active[activeIdx].status = 'initialized';
  writeState(devcortexDir, state);

  logEvent(devcortexDir, 0, { type: 'story-answers', story: storyMeta.num, slug: storyMeta.slug });

  // Determine next step
  const skipResearch = storyMeta.noResearch === true;
  const nextStep = skipResearch ? 'requirements' : 'research';

  const humanLines = [
    prefix(`Answers saved for story: ${storyMeta.version} ${storyMeta.title}`),
    prefix(`PROJECT.md written to .devcortex/stories/${currentSlug}/PROJECT.md`),
    '',
    prefix(`Next step: ${nextStep}`),
    prefix('Run: devcortex story --continue')
  ].join('\n');

  const result = {
    action: 'story-answers-saved',
    nextStep
  };

  output(result, humanLines);
  return result;
}

// ---------------------------------------------------------------------------
// handleContinue — state-machine router dispatching to step modules
// ---------------------------------------------------------------------------

function handleContinue(devcortexDir, state, values) {
  state.stories = state.stories || { current: null, count: 0, active: [], history: [] };
  const currentSlug = state.stories.current;
  if (!currentSlug) {
    error('No active story. Start one with: devcortex story "title"');
    return { action: 'error', error: 'no-active-story', recovery: 'Start a story with: devcortex story "title"' };
  }

  const storyDir = path.join(devcortexDir, 'stories', currentSlug);
  if (!fs.existsSync(storyDir)) {
    error(`Story directory not found: ${currentSlug}`);
    return { action: 'error', error: 'story-dir-not-found', recovery: "Run 'devcortex health --fix' to repair, or start a new story" };
  }

  const storyMetaPath = path.join(storyDir, 'story.json');
  let storyMeta;
  try {
    storyMeta = JSON.parse(fs.readFileSync(storyMetaPath, 'utf8'));
  } catch {
    error("Corrupt story.json. Cannot continue story. Recovery: run 'devcortex health --fix', or manually: delete .devcortex/stories/<version>/ directory, then edit .devcortex/devcortex.json to set stories.current to null");
    return { action: 'error', error: 'corrupt-story-meta', recovery: "Run 'devcortex health --fix' to repair story metadata" };
  }

  // File-existence based step detection
  const hasProjectMd = fs.existsSync(path.join(storyDir, 'PROJECT.md'));
  const hasResearchDir = fs.existsSync(path.join(storyDir, 'research'));
  const hasSummaryMd = hasResearchDir && fs.existsSync(path.join(storyDir, 'research', 'SUMMARY.md'));
  const hasRequirementsMd = fs.existsSync(path.join(storyDir, 'REQUIREMENTS.md'));
  const hasRoadmapMd = fs.existsSync(path.join(storyDir, 'ROADMAP.md'));
  const skipResearch = storyMeta.noResearch === true || values['no-research'];
  // Persist runtime --no-research override for downstream steps
  if (values['no-research'] && !storyMeta.noResearch) {
    storyMeta.noResearch = true;
    atomicWriteSync(storyMetaPath, JSON.stringify(storyMeta, null, 2));
  }

  if (!hasProjectMd) {
    error("Run 'devcortex story --answers' first to provide project context.");
    return { action: 'error', error: 'no-project-md', instruction: 'Provide answers via --answers flag', recovery: "Run 'devcortex story --answers' first to provide project context" };
  }

  // Stuck state recovery: if status is 'researching' but research dir exists
  // with files, the research agents finished but status wasn't advanced.
  // Re-route to synthesis instead of re-spawning researchers.
  if (storyMeta.status === 'researching' && hasResearchDir && !hasSummaryMd && !skipResearch) {
    const researchFiles = fs.readdirSync(path.join(storyDir, 'research'))
      .filter(f => f.endsWith('.md') && f !== 'SUMMARY.md');
    if (researchFiles.length > 0) {
      return stepSynthesize(devcortexDir, storyDir, storyMeta, state);
    }
    // Research dir exists but empty — re-spawn researchers
    return stepResearch(devcortexDir, storyDir, storyMeta, state);
  }

  // Stuck state recovery: if status is 'synthesizing' but SUMMARY.md exists,
  // the synthesis agent finished but status wasn't advanced — fall through to requirements.
  if (!(storyMeta.status === 'synthesizing' && hasSummaryMd)) {
    if (!hasResearchDir && !skipResearch) {
      return stepResearch(devcortexDir, storyDir, storyMeta, state);
    }

    if (hasResearchDir && !hasSummaryMd && !skipResearch) {
      return stepSynthesize(devcortexDir, storyDir, storyMeta, state);
    }
  }

  if (!hasRequirementsMd) {
    if (storyMeta.status === 'requirements-generating') {
      const humanLines = prefix('Requirements agent is generating... Run --continue after it finishes.');
      output({ action: 'requirements-pending' }, humanLines);
      return { action: 'requirements-pending' };
    }
    return stepRequirements(devcortexDir, storyDir, storyMeta, state);
  }

  // Validate requirements quality before proceeding to roadmap.
  // Only validate agent-generated requirements (hasSummaryMd).
  // Programmatic fallback (--no-research) skips validation because its output
  // format intentionally lacks acceptance criteria.
  if (hasRequirementsMd && !hasRoadmapMd && !storyMeta.requirementsValidated && hasSummaryMd) {
    const reqContent = fs.readFileSync(path.join(storyDir, 'REQUIREMENTS.md'), 'utf8');
    const validation = validateRequirementsMd(reqContent);

    if (!validation.valid && (storyMeta.requirementsRetries || 0) < 2) {
      storyMeta.requirementsRetries = (storyMeta.requirementsRetries || 0) + 1;
      storyMeta.requirementsFeedback = validation.issues;
      // Persist retry state BEFORE deleting file to prevent data loss on failure
      atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

      try { fs.unlinkSync(path.join(storyDir, 'REQUIREMENTS.md')); } catch { /* file may already be gone */ }

      logEvent(devcortexDir, 0, { type: 'requirements-retry', story: storyMeta.num, attempt: storyMeta.requirementsRetries, issues: validation.issues.length });

      const humanLines = [
        prefix(`Requirements quality check failed (attempt ${storyMeta.requirementsRetries}/2):`),
        ...validation.issues.map(i => prefix(`  - ${i}`)),
        '',
        prefix('Re-spawning requirements agent with feedback...')
      ].join('\n');
      output({ action: 'requirements-retry', issues: validation.issues, stats: validation.stats }, humanLines);

      return stepRequirements(devcortexDir, storyDir, storyMeta, state);
    }

    storyMeta.requirementsValidated = true;
    // Clear feedback to prevent prompt bloat on future re-generation
    storyMeta.requirementsFeedback = null;
    atomicWriteSync(path.join(storyDir, 'story.json'), JSON.stringify(storyMeta, null, 2));

    if (!validation.valid) {
      const humanLines = prefix(`Warning: REQUIREMENTS.md has ${validation.issues.length} quality issues after ${storyMeta.requirementsRetries} retries. Proceeding anyway.`);
      output({ action: 'requirements-quality-warning', issues: validation.issues, stats: validation.stats }, humanLines);
    }
  }

  if (!hasRoadmapMd) {
    if (storyMeta.status === 'roadmap-generating') {
      const humanLines = prefix('Roadmap agent is generating... Run --continue after it finishes.');
      output({ action: 'roadmap-pending' }, humanLines);
      return { action: 'roadmap-pending' };
    }
    return stepRoadmap(devcortexDir, storyDir, storyMeta, state);
  }

  if (storyMeta.status !== 'active') {
    return stepActivate(devcortexDir, state, storyDir, storyMeta);
  }

  // Already active
  const humanLines = [
    prefix(`Story "${storyMeta.version} ${storyMeta.title}" is already active.`),
    prefix("Use '/devcortex:discuss' to begin phase work.")
  ].join('\n');

  output({ action: 'story-already-active', story: storyMeta }, humanLines);
  return { action: 'story-already-active', story: storyMeta };
}

// ---------------------------------------------------------------------------
// handleList — read-only query handler
// ---------------------------------------------------------------------------

function handleList(devcortexDir, state) {
  const stories = state.stories || { current: null, count: 0, active: [], history: [] };

  const lines = [prefix(`Stories (${stories.count} total)`)];

  if ((stories.active || []).length > 0) {
    lines.push('');
    lines.push(prefix('Active:'));
    for (const s of stories.active) {
      const current = s.dirName === stories.current ? ' (current)' : '';
      lines.push(prefix(`  ${s.version} ${s.title} [${s.status}]${current}`));
    }
  }

  if ((stories.history || []).length > 0) {
    lines.push('');
    lines.push(prefix('Completed:'));
    for (const s of stories.history.slice(-10)) {
      lines.push(prefix(`  ${s.version} ${s.title} (${s.completed ? s.completed.slice(0, 10) : 'unknown'})`));
    }
  }

  if (stories.count === 0) {
    lines.push(prefix('  No stories yet. Create one: devcortex story "v1.1 Feature title"'));
  }

  const result = { action: 'story-list', stories };
  output(result, lines.join('\n'));
  return result;
}

// ---------------------------------------------------------------------------
// handleStatus — read-only query handler
// ---------------------------------------------------------------------------

function handleStatus(devcortexDir, state) {
  const stories = state.stories || { current: null, count: 0, active: [], history: [] };
  const currentSlug = stories.current;

  if (!currentSlug) {
    const humanLines = [
      prefix('No active story.'),
      prefix('Create one: devcortex story "v1.1 Feature title"')
    ].join('\n');

    output({ action: 'story-status', active: false }, humanLines);
    return { action: 'story-status', active: false };
  }

  const storyDir = path.join(devcortexDir, 'stories', currentSlug);
  if (!fs.existsSync(storyDir)) {
    error(`Story directory not found: ${currentSlug}`);
    return { action: 'error', error: 'story-dir-not-found', recovery: "Run 'devcortex health --fix' to repair, or start a new story" };
  }

  const storyMetaPath = path.join(storyDir, 'story.json');
  let storyMeta;
  try {
    storyMeta = JSON.parse(fs.readFileSync(storyMetaPath, 'utf8'));
  } catch {
    error("Corrupt story.json. Cannot read story status. Recovery: run 'devcortex health --fix', or manually: delete .devcortex/stories/<version>/ directory, then edit .devcortex/devcortex.json to set stories.current to null");
    return { action: 'error', error: 'corrupt-story-meta', recovery: "Run 'devcortex health --fix' to repair story metadata" };
  }

  // Determine step progress
  const steps = [];
  const hasProjectMd = fs.existsSync(path.join(storyDir, 'PROJECT.md'));
  const hasResearchDir = fs.existsSync(path.join(storyDir, 'research'));
  const hasSummaryMd = hasResearchDir && fs.existsSync(path.join(storyDir, 'research', 'SUMMARY.md'));
  const hasRequirementsMd = fs.existsSync(path.join(storyDir, 'REQUIREMENTS.md'));
  const hasRoadmapMd = fs.existsSync(path.join(storyDir, 'ROADMAP.md'));

  steps.push({ name: 'Questions', done: !!storyMeta.answersReceived });
  steps.push({ name: 'PROJECT.md', done: hasProjectMd });
  steps.push({ name: 'Research', done: hasResearchDir, skipped: storyMeta.noResearch });
  steps.push({ name: 'Synthesis', done: hasSummaryMd, skipped: storyMeta.noResearch });
  steps.push({ name: 'Requirements', done: hasRequirementsMd });
  steps.push({ name: 'Roadmap', done: hasRoadmapMd });
  steps.push({ name: 'Activated', done: storyMeta.status === 'active' });

  const completedSteps = steps.filter(s => s.done || s.skipped).length;
  const totalSteps = steps.length;

  // Phase progress (if activated)
  let phaseProgress = null;
  if (state.phase && Array.isArray(state.phase.phases) && state.phase.phases.length > 0) {
    const done = state.phase.phases.filter(p => isPhaseComplete(p.status)).length;
    phaseProgress = { done, total: state.phase.phases.length };
  }

  const lines = [
    prefix(`Story: ${storyMeta.version} ${storyMeta.title}`),
    prefix(`Status: ${storyMeta.status}`),
    prefix(`Directory: .devcortex/stories/${currentSlug}/`),
    prefix(`Progress: ${completedSteps}/${totalSteps} steps`),
    ''
  ];

  lines.push(prefix('Steps:'));
  for (const step of steps) {
    const icon = step.done ? '[x]' : (step.skipped ? '[-]' : '[ ]');
    lines.push(prefix(`  ${icon} ${step.name}${step.skipped ? ' (skipped)' : ''}`));
  }

  if (phaseProgress) {
    lines.push('');
    lines.push(prefix(`Phases: ${phaseProgress.done}/${phaseProgress.total} complete`));

    if (state.phase.phases) {
      for (const p of state.phase.phases) {
        const pIcon = isPhaseComplete(p.status) ? '[x]' : '[ ]';
        lines.push(prefix(`  ${pIcon} Phase ${p.number}: ${p.name} (${p.status})`));
      }
    }
  }

  const result = {
    action: 'story-status',
    active: true,
    story: storyMeta,
    steps,
    completedSteps,
    totalSteps,
    phaseProgress
  };

  output(result, lines.join('\n'));
  return result;
}

module.exports = { run };
