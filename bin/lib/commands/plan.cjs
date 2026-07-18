'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, syncPhaseStatus, validatePhaseOrder, findPhaseDir } = require('../state.cjs');
const { parseRoadmap } = require('../roadmap.cjs');
const { loadTemplate, interpolate, loadTemplateWithOverlay } = require('../templates.cjs');
const { getAgent, resolveModel, agentToolRef } = require('../agents.cjs');
const { logEvent } = require('../logger.cjs');
const { estimateFromPlan, getDefaultBudget } = require('../complexity.cjs');
const { output, error, prefix, pipelineGate } = require('../core.cjs');
const { canSpend, estimateCost, recordInvocation } = require('../cost.cjs');
const { generateExpertise, getDetectedFramework } = require('../stack-expert.cjs');
const { buildSpecialistContext } = require('../agent-router.cjs');
const { compileErrorPatterns, buildPhaseTypeContext } = require('../error-patterns.cjs');
const { buildMemoryContext } = require('../session-memory.cjs');
const { memoryEnabled } = require('../memory-config.cjs');
const { padPhaseNumber, isPhaseComplete } = require('../phase-utils.cjs');
const { checkResearchGate, resolveResearchEvidence } = require('../research-gate.cjs');
const { scorePlanSet } = require('../plan-scorer.cjs');

/**
 * Find a phase directory under .devcortex/phases/ matching a phase number.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {string|null} Path to phase directory, or null
 */
/**
 * Read CONTEXT.md content for a phase if it exists.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {string|null}
 */
function readContext(devcortexDir, phaseNumber) {
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) return null;

  const contextPath = path.join(phaseDir, 'CONTEXT.md');
  if (!fs.existsSync(contextPath)) return null;
  return fs.readFileSync(contextPath, 'utf8');
}

/**
 * Read the best available research evidence for a phase if it exists.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {object|null}
 */
function readResearchEvidence(devcortexDir, phaseNumber) {
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) return null;
  return resolveResearchEvidence(phaseDir, { allowContextFallback: true });
}

/**
 * Check if existing plans in a phase contradict CONTEXT.md decisions.
 * Performs keyword matching between locked decisions/deferred items and plan task content.
 * @param {string} devcortexDir
 * @param {number} phaseNumber
 * @returns {string|null} Warning message if violations found, null otherwise
 */
function checkContextCompliance(devcortexDir, phaseNumber) {
  const contextContent = readContext(devcortexDir, phaseNumber);
  if (!contextContent) return null;

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) return null;

  // Read existing plan files
  let planContent = '';
  try {
    const files = fs.readdirSync(phaseDir).filter(f => /^PLAN-\d+\.md$/.test(f));
    for (const f of files) {
      planContent += fs.readFileSync(path.join(phaseDir, f), 'utf8') + '\n';
    }
  } catch { /* no plans yet */ }

  if (!planContent) return null;

  const warnings = [];
  const planLower = planContent.toLowerCase();

  // Parse locked decisions from CONTEXT.md
  const decisionMatch = contextContent.match(/locked\s+decisions?[\s\S]*?(?=##|$)/i);
  if (decisionMatch) {
    const decisions = decisionMatch[0].split('\n').filter(l => l.trim().startsWith('-'));
    for (const decision of decisions) {
      // Extract technology choices from decisions (e.g., "use PostgreSQL", "JWT-based auth")
      const techWords = decision.match(/\b(PostgreSQL|MySQL|MongoDB|Redis|JWT|session|REST|GraphQL|React|Vue|Angular|Express|FastAPI|Django|Laravel)\b/gi);
      if (!techWords) continue;

      for (const tech of techWords) {
        // Check for contradicting alternatives in plans
        const alternatives = getAlternatives(tech.toLowerCase());
        for (const alt of alternatives) {
          if (planLower.includes(alt.toLowerCase())) {
            warnings.push(`Decision says "${tech}" but plan references "${alt}"`);
          }
        }
      }
    }
  }

  // Parse deferred items from CONTEXT.md
  const deferredMatch = contextContent.match(/deferred[\s\S]*?(?=##|$)/i);
  if (deferredMatch) {
    const deferred = deferredMatch[0].split('\n').filter(l => l.trim().startsWith('-'));
    for (const item of deferred) {
      const keywords = item.replace(/^[\s-]+/, '').split(/\s+/).filter(w => w.length > 4).slice(0, 3);
      for (const kw of keywords) {
        if (planLower.includes(kw.toLowerCase())) {
          warnings.push(`Deferred item mentions "${kw}" but it appears in current plans`);
          break;
        }
      }
    }
  }

  if (warnings.length === 0) return null;
  return warnings.map(w => `> - ${w}`).join('\n');
}

/**
 * Get common alternative technologies for contradiction detection.
 * @param {string} tech
 * @returns {string[]}
 */
function getAlternatives(tech) {
  const map = {
    postgresql: ['mongodb', 'mysql', 'sqlite', 'dynamodb'],
    mysql: ['postgresql', 'mongodb', 'sqlite'],
    mongodb: ['postgresql', 'mysql', 'sqlite'],
    redis: ['memcached'],
    jwt: ['session', 'cookie-based', 'oauth'],
    session: ['jwt', 'token-based'],
    rest: ['graphql', 'grpc', 'trpc'],
    graphql: ['rest', 'grpc'],
    react: ['vue', 'angular', 'svelte'],
    vue: ['react', 'angular', 'svelte'],
    angular: ['react', 'vue', 'svelte'],
    express: ['fastify', 'koa', 'hapi'],
    fastapi: ['django', 'flask'],
    django: ['fastapi', 'flask'],
    laravel: ['symfony', 'lumen']
  };
  return map[tech] || [];
}

/**
 * Generate the planner prompt for a single phase.
 * @param {object} phase - Phase data from roadmap
 * @param {string} devcortexDir
 * @returns {{ prompt: string, output_dir: string }}
 */
function generatePlannerPrompt(phase, devcortexDir) {
  const framework = getDetectedFramework(devcortexDir);
  const template = loadTemplateWithOverlay('planner', framework);

  const contextContent = readContext(devcortexDir, phase.number);
  const researchEvidence = readResearchEvidence(devcortexDir, phase.number);

  const contextSection = contextContent
    ? `**Context Decisions:**\n${contextContent}`
    : '_No CONTEXT.md found. Consider running /devcortex:discuss first._';

  const researchSection = researchEvidence
    ? researchEvidence.kind === 'context'
      ? '_Research fallback came from CONTEXT.md; see Context Decisions above._'
      : `**Research Evidence (${researchEvidence.sourceLabel}):**\n${researchEvidence.content}`
    : '_No research summary available._';

  const padded = padPhaseNumber(phase.number);
  const slug = phase.name.toLowerCase().replace(/\s+/g, '-');
  const phaseDir = findPhaseDir(devcortexDir, phase.number);
  const outputDir = phaseDir || path.join(devcortexDir, 'phases', `${padded}-${slug}`);

  const prompt = interpolate(template, {
    phase_number: phase.number,
    phase_name: phase.name,
    phase_goal: phase.goal,
    phase_requirements: (Array.isArray(phase.requirements) ? phase.requirements.join(', ') : '') || 'None specified',
    phase_depends_on: phase.dependsOn.length > 0 ? phase.dependsOn.join(', ') : 'None',
    context_decisions: contextSection,
    research_summary: researchSection,
    output_dir: outputDir,
    phase_number_padded: padded,
    phase_slug: slug,
    stack_expertise: generateExpertise(devcortexDir, 'planner')
  });

  // Inject specialist/domain, error history, phase-type, and session-memory context
  const specialistCtx = buildSpecialistContext(devcortexDir, phase.goal || phase.name);
  const errorHistory = compileErrorPatterns(devcortexDir, phase.number - 1);
  const phaseTypeCtx = buildPhaseTypeContext(phase.number, phase.total || 0, phase.name, phase.goal);
  const memoryCtx = memoryEnabled(devcortexDir) ? buildMemoryContext(devcortexDir) : '';

  const extras = [specialistCtx, phaseTypeCtx, errorHistory.summary, memoryCtx].filter(Boolean).join('\n\n');
  const fullPrompt = extras ? prompt + '\n\n' + extras : prompt;

  return { prompt: fullPrompt, output_dir: outputDir };
}

/**
 * Generate a plan-checker prompt for validating an existing plan.
 *
 * @param {string} planContent - Content of the PLAN.md file
 * @param {string} phaseRequirements - Phase requirements string
 * @param {string} contextDecisions - Context decisions content
 * @param {string} phaseGoal - Phase goal description
 * @returns {string} Interpolated checker prompt
 */
function generateCheckerPrompt(planContent, phaseRequirements, contextDecisions, phaseGoal) {
  const template = loadTemplate('plan-checker');
  return interpolate(template, {
    plan_content: planContent,
    phase_requirements: phaseRequirements,
    context_decisions: contextDecisions,
    phase_goal: phaseGoal
  });
}

/**
 * Run the plan command.
 *
 * Default: Generate planner instructions for current phase.
 * --phase N: Target specific phase.
 * --all: Plan all unplanned phases sequentially.
 * --check: Generate plan-checker instructions for existing plans.
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize a new project" };
  }

  const isAll = args.includes('--all');
  const isCheck = args.includes('--check');
  const isAdvocate = args.includes('--advocate');
  const forceFlag = args.includes('--force');
  const prdIdx = args.indexOf('--prd');

  // PRD express path: parse a PRD file into CONTEXT.md and skip discuss
  if (prdIdx >= 0) {
    return handlePRD(args, prdIdx, devcortexDir, state);
  }

  if (isAll) {
    return handleAll(devcortexDir, state);
  }

  if (isCheck) {
    return handleCheck(args, devcortexDir, state);
  }

  if (isAdvocate) {
    return handleAdvocate(args, devcortexDir, state);
  }

  return handleSingle(args, devcortexDir, state);
}

/**
 * Handle single-phase planning.
 */
function handleSingle(args, devcortexDir, state) {
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;
  if (phaseIdx >= 0 && isNaN(phaseNumber)) {
    error('--phase requires a valid number.');
    return { action: 'error', error: 'invalid-phase', recovery: "Provide a valid phase number: --phase <N>" };
  }

  const roadmap = parseRoadmap(devcortexDir);
  const phase = roadmap.phases.find(p => p.number === phaseNumber);

  if (!phase) {
    error(`Phase ${phaseNumber} not found in roadmap.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  // Validate phase ordering (skippable with --force)
  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !args.includes('--force')) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  // Budget check: verify spending is allowed before spawning planner
  try {
    const estimatedCost = estimateCost('inherit', 50000, 20000); // planner estimate
    const spendCheck = canSpend(devcortexDir, estimatedCost);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
    }
  } catch { /* cost tracking failure is non-fatal */ }

  // Research gate: verify sufficient research depth before planning
  // For story/phase pipeline: if phase dir has no research, check devcortex root (story research covers all phases)
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (phaseDir && !args.includes('--force')) {
    let researchCheck = checkResearchGate(phaseDir, state.depth || 'standard', { allowContextFallback: true });
    // Fallback: story-level research (SUMMARY.md in devcortex root or stories/) counts for all phases
    // NOTE: ROADMAP.md is NOT valid research evidence — it exists from init. Check for actual research artifacts.
    if (!researchCheck.passed) {
      const rootResearch = path.join(devcortexDir, 'RESEARCH.md');
      const rootSummary = path.join(devcortexDir, 'SUMMARY.md');
      const storyResearchPath = fs.existsSync(rootResearch) ? rootResearch
        : fs.existsSync(rootSummary) ? rootSummary : null;
      if (storyResearchPath) {
        researchCheck = checkResearchGate(path.dirname(storyResearchPath), state.depth || 'standard');
        if (researchCheck.passed) {
          researchCheck.reason = 'Story-level research covers this phase.';
        }
      }
    }
    if (!researchCheck.passed) {
      const gateResult = {
        action: researchCheck.action || 'research-needed',
        phase: phaseNumber,
        score: researchCheck.score,
        grade: researchCheck.grade,
        feedback: researchCheck.feedback,
        nextAction: '/devcortex:discuss'
      };
      const humanText = [
        prefix(`Research gate: ${researchCheck.reason}`),
        prefix(`Score: ${researchCheck.score}/${researchCheck.profile} threshold`),
        ...researchCheck.feedback.map(f => prefix(`  - ${f}`)),
        '',
        'Run /devcortex:discuss to deepen research, then retry planning.'
      ];
      output(gateResult, humanText.join('\n'));
      return gateResult;
    }
  }

  const { prompt, output_dir } = generatePlannerPrompt(phase, devcortexDir);

  // Context compliance pre-check: warn if existing plans contradict CONTEXT.md decisions
  const complianceWarning = checkContextCompliance(devcortexDir, phaseNumber);

  // Get planner agent metadata and resolve model
  const plannerAgent = getAgent('planner');
  const model = resolveModel('planner', state);

  // Log spawn event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'planner',
    plan: 'all'
  });

  // Append checker loop instruction + compliance warning
  let checkerInstruction = '\n\n> After plans are generated, plan-checker will validate. Be prepared for revision requests. Max 5 checker iterations before deadlock analysis.';
  if (complianceWarning) {
    checkerInstruction += `\n\n> **CONTEXT COMPLIANCE WARNING:**\n${complianceWarning}`;
  }
  const fullPrompt = prompt + checkerInstruction;

  // Update state
  try {
    syncPhaseStatus(state, 'planning', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  // Record planner invocation for cost tracking
  try {
    recordInvocation(devcortexDir, {
      agent: 'planner',
      phase: phaseNumber,
      model: model || 'inherit',
      input_tokens: Math.ceil(fullPrompt.length / 4),
      output_tokens: Math.ceil(fullPrompt.length / 4 * 0.6)
    });
  } catch { /* cost tracking is non-fatal */ }

  const result = {
    action: 'spawn-planner',
    phase: phaseNumber,
    prompt: fullPrompt,
    output_dir,
    model,
    checker_enabled: true,
    max_checker_iterations: 5,
    nextAction: '/devcortex:plan --check'
  };

  if (state.workflow && state.workflow.advocate !== false && !args.includes('--no-advocate')) {
    result.advocate_enabled = true;
    result.advocate_instruction = 'After plan-checker passes, run Devil\'s Advocate: devcortex plan --advocate --phase ' + phaseNumber;
  }

  const humanLines = [
    `[devcortex] Planner instructions generated for Phase ${phaseNumber}: ${phase.name}`,
    `[devcortex] Output directory: ${output_dir}`,
    `[devcortex] Model: ${model}`,
    `[devcortex] Checker enabled: true`,
    result.advocate_enabled ? `[devcortex] Advocate enabled: true` : '',
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-planner', model)}) to spawn the planner. Do NOT use other agent types.`,
    '',
    fullPrompt,
    pipelineGate(`npx devcortex plan --check --phase ${phaseNumber}`)
  ].filter(Boolean);
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Handle --check flag: generate plan-checker instructions for existing plans.
 */
function handleCheck(args, devcortexDir, state) {
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;
  if (phaseIdx >= 0 && isNaN(phaseNumber)) {
    error('--phase requires a valid number.');
    return { action: 'error', error: 'invalid-phase', recovery: "Provide a valid phase number: --phase <N>" };
  }

  const roadmap = parseRoadmap(devcortexDir);
  const phase = roadmap.phases.find(p => p.number === phaseNumber);

  if (!phase) {
    error(`Phase ${phaseNumber} not found in roadmap.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !args.includes('--force')) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-dir-not-found', recovery: "Run 'devcortex plan' to create phase directory structure" };
  }

  // Budget check: verify spending is allowed before spawning checker
  try {
    const checkerEstimatedCost = estimateCost('inherit', 40000, 12000);
    const spendCheck = canSpend(devcortexDir, checkerEstimatedCost);
    if (!spendCheck.allowed) {
      error(`Budget exceeded: ${spendCheck.reason}`);
      return { action: 'error', error: 'budget-exceeded', reason: spendCheck.reason, budget_status: spendCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
    }
    if (spendCheck.reason) {
      output({ action: 'budget-warning', reason: spendCheck.reason }, `[devcortex] ${spendCheck.reason}`);
    }
  } catch { /* cost tracking failure is non-fatal */ }

  // Read existing plans
  const files = fs.readdirSync(phaseDir);
  const planFiles = files.filter(f => /^PLAN-\d+\.md$/.test(f)).sort();

  if (planFiles.length === 0) {
    error(`No plans found for phase ${phaseNumber}. Run '/devcortex:plan' first.`);
    return { action: 'error', error: 'no-plans', recovery: "Run 'devcortex plan' to generate plans for this phase" };
  }

  // Read context for checker
  const contextContent = readContext(devcortexDir, phaseNumber) || '_No context decisions._';
  const phaseRequirements = (Array.isArray(phase.requirements) ? phase.requirements.join(', ') : '') || 'None specified';
  const phaseGoal = phase.goal || 'No goal specified';

  // Generate checker prompt for each plan
  const planPrompts = planFiles.map(planFile => {
    const planContent = fs.readFileSync(path.join(phaseDir, planFile), 'utf8');
    const prompt = generateCheckerPrompt(planContent, phaseRequirements, contextContent, phaseGoal);
    return { path: path.join(phaseDir, planFile), prompt };
  });

  // Get checker model
  const model = resolveModel('plan-checker', state);

  // Mark phase as planned (plans exist and are ready for checking)
  try {
    syncPhaseStatus(state, 'planned', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  // Log event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'plan-checker',
    plans: planFiles.length
  });

  const safetyValve = 'After 5 revision iterations, output deadlock analysis with both planner and checker perspectives for user to break tie.';

  // Record plan-checker invocation for cost tracking
  try {
    const totalCheckerInput = planPrompts.reduce((sum, p) => sum + p.prompt.length, 0);
    recordInvocation(devcortexDir, {
      agent: 'plan-checker',
      phase: phaseNumber,
      model: model || 'inherit',
      input_tokens: Math.ceil(totalCheckerInput / 4),
      output_tokens: Math.ceil(totalCheckerInput / 4 * 0.3)
    });
  } catch { /* cost tracking is non-fatal */ }

  // Run plan quality scoring
  const planScore = scorePlanSet(phaseDir);

  const result = {
    action: 'spawn-checker',
    plans: planPrompts,
    max_iterations: 5,
    model,
    safety_valve: safetyValve,
    planScore: {
      score: planScore.score,
      grade: planScore.grade,
      plans: planScore.plans.map(p => ({ file: p.file, score: p.score, grade: p.grade })),
      crossPlanFeedback: planScore.crossPlanFeedback
    },
    nextAction: '/devcortex:execute'
  };

  const scoreLines = [
    `[devcortex] Plan quality score: ${planScore.score}/100 (${planScore.grade})`,
    ...planScore.plans.map(p => `[devcortex]   ${p.file}: ${p.score}/100 (${p.grade})`),
    ...planScore.crossPlanFeedback.map(f => `[devcortex]   Warning: ${f}`)
  ];

  const humanLines = [
    `[devcortex] Plan-checker instructions generated for Phase ${phaseNumber}`,
    `[devcortex] Plans to check: ${planFiles.length}`,
    `[devcortex] Model: ${model}`,
    `[devcortex] Max iterations: 5`,
    ...scoreLines,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-checker', model)}) to spawn the plan-checker. Do NOT use other agent types.`,
    '',
    safetyValve,
    pipelineGate(`npx devcortex execute --phase ${phaseNumber}`)
  ];
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Infer phase type from phase name keywords.
 * @param {string} phaseName
 * @returns {string} 'scaffolding' | 'production' | 'standard'
 */
function inferPhaseType(phaseName) {
  const lower = (phaseName || '').toLowerCase();
  if (lower.includes('foundation') || lower.includes('scaffold')) return 'scaffolding';
  if (lower.includes('production') || lower.includes('deploy') || lower.includes('verification')) return 'production';
  return 'standard';
}

/**
 * Handle --advocate flag: generate Devil's Advocate stress-test instructions.
 */
function handleAdvocate(args, devcortexDir, state) {
  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;
  if (phaseIdx >= 0 && isNaN(phaseNumber)) {
    error('--phase requires a valid number.');
    return { action: 'error', error: 'invalid-phase', recovery: "Provide a valid phase number: --phase <N>" };
  }

  const roadmap = parseRoadmap(devcortexDir);
  const phase = roadmap.phases.find(p => p.number === phaseNumber);

  if (!phase) {
    error(`Phase ${phaseNumber} not found in roadmap.`);
    return { action: 'error', error: 'phase-not-found', recovery: "Run 'devcortex progress' to see available phases" };
  }

  const orderError = validatePhaseOrder(state, phaseNumber);
  if (orderError && !args.includes('--force')) {
    error(orderError);
    return { action: 'error', error: 'phase-order-violation', message: orderError, recovery: "Complete earlier phases first, or use --force to skip order validation" };
  }

  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  if (!phaseDir) {
    error(`Phase ${phaseNumber} directory not found.`);
    return { action: 'error', error: 'phase-dir-not-found', recovery: "Run 'devcortex plan' to create phase directory structure" };
  }

  // Read existing plans
  const files = fs.readdirSync(phaseDir);
  const planFiles = files.filter(f => /^PLAN-\d+\.md$/.test(f)).sort();

  if (planFiles.length === 0) {
    error(`No plans found for phase ${phaseNumber}. Run '/devcortex:plan' first.`);
    return { action: 'error', error: 'no-plans', recovery: "Run 'devcortex plan' to generate plans for this phase" };
  }

  const phaseGoal = phase.goal || 'No goal specified';
  const phaseType = inferPhaseType(phase.name);
  const budget = (state.complexity && state.complexity.phase_overrides && state.complexity.phase_overrides[phaseNumber])
    || getDefaultBudget(phaseType);

  const advocateTemplate = loadTemplate('advocate');

  const planPrompts = planFiles.map(planFile => {
    const planContent = fs.readFileSync(path.join(phaseDir, planFile), 'utf8');
    const { score } = estimateFromPlan(planContent);
    const prompt = interpolate(advocateTemplate, {
      plan_content: planContent,
      phase_goal: phaseGoal,
      complexity_score: String(score),
      complexity_budget: String(budget)
    });
    return { path: path.join(phaseDir, planFile), prompt };
  });

  // Get plan-checker agent metadata (advocate is a mode, not a separate agent)
  const checkerAgent = getAgent('plan-checker');
  const model = resolveModel('plan-checker', state);
  const maxIterations = checkerAgent.modes.advocate.max_iterations;

  const padded = padPhaseNumber(phaseNumber);
  const reportPath = path.join(phaseDir, `${padded}-ADVOCATE.md`);

  // Log spawn event
  logEvent(devcortexDir, phaseNumber, {
    type: 'spawn',
    agent: 'plan-checker',
    mode: 'advocate',
    plans: planFiles.length
  });

  const result = {
    action: 'spawn-advocate',
    plans: planPrompts,
    max_iterations: maxIterations,
    model,
    report_path: reportPath
  };

  const humanLines = [
    `[devcortex] Devil's Advocate instructions generated for Phase ${phaseNumber}`,
    `[devcortex] Plans to stress-test: ${planFiles.length}`,
    `[devcortex] Model: ${model}`,
    `[devcortex] Max iterations: ${maxIterations}`,
    `[devcortex] Report path: ${reportPath}`,
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-checker', model)}) to spawn the advocate. Do NOT use other agent types.`,
    '',
    'Run advocate on each plan. HIGH severity findings require plan revision before execution.'
  ];
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Handle --all flag: plan all unplanned phases.
 */
function handleAll(devcortexDir, state) {
  const roadmap = parseRoadmap(devcortexDir);

  // Find phases that are not complete, have predecessors complete, pass research gate, and don't have existing plans
  const unplannedPhases = roadmap.phases.filter(p => {
    if (isPhaseComplete(p.status)) return false;

    // Skip phases whose predecessors aren't complete
    if (validatePhaseOrder(state, p.number)) return false;

    // Check if phase directory has any PLAN-*.md files
    const phaseDir = findPhaseDir(devcortexDir, p.number);
    if (phaseDir) {
      const files = fs.readdirSync(phaseDir);
      const hasPlans = files.some(f => /^PLAN-\d+\.md$/.test(f));
      if (hasPlans) return false;

      // Research gate: skip phases without sufficient research
      const researchCheck = checkResearchGate(phaseDir, state.depth || 'standard', { allowContextFallback: true });
      if (!researchCheck.passed) return false;
    }
    return true;
  });

  const phaseInstructions = unplannedPhases.map(phase => {
    const { prompt, output_dir } = generatePlannerPrompt(phase, devcortexDir);
    return {
      phase: phase.number,
      name: phase.name,
      prompt,
      output_dir
    };
  });

  // Update status to planning (handleAll targets current phase)
  try {
    syncPhaseStatus(state, 'planning', state.phase.current);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  const result = {
    action: 'spawn-planner-all',
    phases: phaseInstructions,
    instruction: 'Plan each phase sequentially (not in parallel). Complete one phase before starting the next.',
    nextAction: '/devcortex:plan --check'
  };

  const firstPhase = phaseInstructions[0]?.phase || state.phase.current;
  const humanLines = [
    `[devcortex] Planning ${phaseInstructions.length} unplanned phase(s) sequentially:`,
    ...phaseInstructions.map(p => `  - Phase ${p.phase}: ${p.name}`),
    '',
    `IMPORTANT: Use the Agent tool (${agentToolRef('devcortex-planner', resolveModel('planner', state))}) to spawn the planner. Do NOT use other agent types.`,
    '',
    'Execute each planner sequentially. Do not parallelize.',
    'After all plans are generated, run plan --check for each phase before executing.',
    pipelineGate(`npx devcortex plan --check --phase ${firstPhase}`)
  ];
  output(result, humanLines.join('\n'));

  return result;
}

/**
 * Handle --prd: parse a PRD file, generate CONTEXT.md, and skip discuss phase.
 * Express path for teams with existing product requirements documents.
 */
function handlePRD(args, prdIdx, devcortexDir, state) {
  const prdPath = args[prdIdx + 1];
  if (!prdPath) {
    error('--prd requires a file path. Usage: devcortex plan --prd requirements.md --phase N');
    return { action: 'error', error: 'missing-prd-path', recovery: "Provide a PRD file path: --prd <path-to-file>" };
  }

  const phaseIdx = args.indexOf('--phase');
  const phaseNumber = phaseIdx >= 0 ? parseInt(args[phaseIdx + 1], 10) : state.phase.current;

  if (isNaN(phaseNumber)) {
    error('--phase requires a valid number. Usage: devcortex plan --prd requirements.md --phase N');
    return { action: 'error', error: 'invalid-phase', recovery: "Provide a valid phase number: --phase <N>" };
  }

  // Read PRD file
  const resolvedPath = path.resolve(prdPath);
  if (!fs.existsSync(resolvedPath)) {
    error(`PRD file not found: ${resolvedPath}`);
    return { action: 'error', error: 'prd-not-found', path: resolvedPath, recovery: "Verify the file path and ensure the PRD file exists" };
  }
  const prdContent = fs.readFileSync(resolvedPath, 'utf8');

  if (!prdContent.trim()) {
    error(`PRD file is empty: ${resolvedPath}`);
    return { action: 'error', error: 'prd-empty', path: resolvedPath, recovery: "Add content to the PRD file before running plan" };
  }

  // Generate CONTEXT.md from PRD content
  const phaseDir = findPhaseDir(devcortexDir, phaseNumber);
  const outputDir = phaseDir || path.join(devcortexDir, 'phases', `${padPhaseNumber(phaseNumber)}-prd`);
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const contextContent = [
    '# Context (from PRD)',
    '',
    '## Locked Decisions',
    '- Source: PRD express path (auto-generated from product requirements document)',
    '',
    '## Requirements',
    prdContent,
    '',
    '## Deferred Items',
    '- None (PRD express path — all items from the document are in scope)',
    ''
  ].join('\n');

  const contextPath = path.join(outputDir, 'CONTEXT.md');
  fs.writeFileSync(contextPath, contextContent);

  // Skip discuss, advance directly to planning
  try {
    syncPhaseStatus(state, 'discussed', phaseNumber);
  } catch (e) {
    error(`State transition failed: ${e.message}`);
    return { action: 'error', error: 'state-transition-failed', recovery: 'Use --force to bypass or run devcortex recover' };
  }
  writeState(devcortexDir, state);

  logEvent(devcortexDir, phaseNumber, { type: 'prd-express', prdPath: resolvedPath });

  const result = {
    action: 'prd-context-created',
    phase: phaseNumber,
    contextPath,
    prdPath: resolvedPath,
    nextAction: `/devcortex:plan --phase ${phaseNumber}`
  };

  output(result, [
    prefix(`PRD express: CONTEXT.md generated from ${path.basename(resolvedPath)}`),
    prefix(`Phase ${phaseNumber} advanced to 'discussed' — skipping interactive discuss`),
    pipelineGate(`npx devcortex plan --phase ${phaseNumber}`)
  ].join('\n'));

  return result;
}

module.exports = { run, generateCheckerPrompt };
