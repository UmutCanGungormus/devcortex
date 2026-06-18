// bin/lib/research-gate.cjs
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { scoreResearch, scoreSynthesis } = require('./research-scorer.cjs');

const DEPTH_PROFILES = {
  quick: { name: 'quick', minScore: 25, description: 'Bug fix, typo, small change — brief context sufficient' },
  standard: { name: 'standard', minScore: 45, description: 'Feature, refactor — solid understanding required' },
  deep: { name: 'deep', minScore: 65, description: 'Major feature, migration, security — comprehensive analysis required' }
};
const MIN_RESEARCH_BYTES = 10;

function getDepthProfile(mode) {
  return DEPTH_PROFILES[mode] || DEPTH_PROFILES.standard;
}

function safeReadDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readSubstantiveFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stats = fs.statSync(filePath);
    if (!stats.isFile() || stats.size <= MIN_RESEARCH_BYTES) return null;
    const content = fs.readFileSync(filePath, 'utf8').trim();
    return content.length > MIN_RESEARCH_BYTES ? content : null;
  } catch {
    return null;
  }
}

function toDisplayPath(baseDir, filePath) {
  return path.relative(baseDir, filePath).replace(/\\/g, '/');
}

function buildAggregateEvidence(baseDir, files) {
  const entries = files
    .map(filePath => ({ filePath, content: readSubstantiveFile(filePath) }))
    .filter(entry => entry.content);

  if (entries.length === 0) return null;

  const displayFiles = entries.map(entry => toDisplayPath(baseDir, entry.filePath)).sort((a, b) => a.localeCompare(b));
  const contentByDisplayFile = new Map(entries.map(entry => [toDisplayPath(baseDir, entry.filePath), entry.content]));
  const content = displayFiles
    .map(displayPath => `# Source: ${displayPath}\n\n${contentByDisplayFile.get(displayPath)}`)
    .join('\n\n');

  return {
    kind: 'research-pack',
    sourceLabel: displayFiles.length === 1 ? displayFiles[0] : `${displayFiles.length} research files`,
    files: displayFiles.map(displayPath => path.join(baseDir, displayPath)),
    content,
    useSynthesisScorer: false
  };
}

function listSupplementalResearchFiles(dir) {
  const rootResearchFiles = safeReadDir(dir)
    .filter(entry => entry.isFile() && /^research-.+\.md$/i.test(entry.name))
    .map(entry => path.join(dir, entry.name));

  const researchDir = path.join(dir, 'research');
  const nestedResearchFiles = safeReadDir(researchDir)
    .filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'SUMMARY.md')
    .map(entry => path.join(researchDir, entry.name));

  return [...rootResearchFiles, ...nestedResearchFiles];
}

function resolveResearchEvidence(dir, options = {}) {
  const exactCandidates = [
    {
      kind: 'summary',
      sourceLabel: 'SUMMARY.md',
      filePath: path.join(dir, 'SUMMARY.md'),
      useSynthesisScorer: true
    },
    {
      kind: 'research',
      sourceLabel: 'RESEARCH.md',
      filePath: path.join(dir, 'RESEARCH.md'),
      useSynthesisScorer: false
    },
    {
      kind: 'research-summary',
      sourceLabel: 'research/SUMMARY.md',
      filePath: path.join(dir, 'research', 'SUMMARY.md'),
      useSynthesisScorer: true
    }
  ];

  for (const candidate of exactCandidates) {
    const content = readSubstantiveFile(candidate.filePath);
    if (!content) continue;
    return {
      kind: candidate.kind,
      sourceLabel: candidate.sourceLabel,
      files: [candidate.filePath],
      content,
      useSynthesisScorer: candidate.useSynthesisScorer
    };
  }

  const aggregateEvidence = buildAggregateEvidence(dir, listSupplementalResearchFiles(dir));
  if (aggregateEvidence) {
    return aggregateEvidence;
  }

  if (options.allowContextFallback) {
    const contextPath = path.join(dir, 'CONTEXT.md');
    const contextContent = readSubstantiveFile(contextPath);
    if (contextContent) {
      return {
        kind: 'context',
        sourceLabel: 'CONTEXT.md',
        files: [contextPath],
        content: contextContent,
        useSynthesisScorer: false
      };
    }
  }

  return null;
}

function buildMissingResearchFeedback(allowContextFallback) {
  const acceptedArtifacts = [
    'SUMMARY.md',
    'RESEARCH.md',
    'RESEARCH-*.md',
    'research/SUMMARY.md',
    'research/*.md'
  ];
  if (allowContextFallback) acceptedArtifacts.push('CONTEXT.md');
  return `Add one of: ${acceptedArtifacts.join(', ')}, then retry planning.`;
}

function checkResearchGate(dir, mode, options = {}) {
  const profile = getDepthProfile(mode);
  const evidence = resolveResearchEvidence(dir, options);

  if (!evidence) {
    return {
      passed: false,
      score: 0,
      grade: 'insufficient',
      profile: profile.name,
      reason: 'No research found. Research is mandatory before planning.',
      feedback: [buildMissingResearchFeedback(options.allowContextFallback)],
      action: 'research-needed'
    };
  }

  const result = evidence.useSynthesisScorer ? scoreSynthesis(evidence.content) : scoreResearch(evidence.content);

  if (result.score >= profile.minScore) {
    return {
      passed: true,
      score: result.score,
      grade: result.grade,
      profile: profile.name,
      reason: `Research meets ${profile.name} depth requirement (${result.score}/${profile.minScore}) using ${evidence.sourceLabel}.`,
      feedback: result.feedback,
      metrics: result.metrics,
      evidenceKind: evidence.kind,
      evidenceFiles: evidence.files,
      evidenceLabel: evidence.sourceLabel
    };
  }

  return {
    passed: false,
    score: result.score,
    grade: result.grade,
    profile: profile.name,
    reason: `Research depth insufficient for ${profile.name} mode (${result.score}/${profile.minScore}) using ${evidence.sourceLabel}. Deepen your analysis.`,
    feedback: result.feedback,
    metrics: result.metrics,
    action: 'research-deepen',
    evidenceKind: evidence.kind,
    evidenceFiles: evidence.files,
    evidenceLabel: evidence.sourceLabel
  };
}

module.exports = { checkResearchGate, getDepthProfile, resolveResearchEvidence, DEPTH_PROFILES };
