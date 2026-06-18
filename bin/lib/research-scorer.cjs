// bin/lib/research-scorer.cjs
'use strict';

const QUALITY_THRESHOLDS = {
  insufficient: 30,
  minimal: 50,
  adequate: 65,
  good: 80,
  excellent: 100
};

function scoreResearch(content) {
  if (!content || typeof content !== 'string') {
    return { score: 0, grade: 'insufficient', metrics: emptyMetrics(), feedback: ['No research content provided.'] };
  }

  const metrics = analyzeContent(content);
  const score = calculateScore(metrics);
  const grade = determineGrade(score);
  const feedback = generateFeedback(metrics, grade);

  return { score, grade, metrics, feedback, threshold: QUALITY_THRESHOLDS };
}

function analyzeContent(content) {
  const words = content.split(/\s+/).filter(Boolean).length;
  const sections = (content.match(/^##\s+/gm) || []).length;
  const codeBlocks = (content.match(/```/g) || []).length / 2;
  const versionMentions = (content.match(/v?\d+\.\d+(\.\d+)?/g) || []).length;
  const sourceReferences = (content.match(/\b(docs?|documentation|official|RFC|spec|reference|according to|per |see )\b/gi) || []).length;
  const riskMentions = (content.match(/\b(risk|pitfall|caveat|warning|gotcha|limitation|issue|vulnerability)\b/gi) || []).length;
  const recommendations = (content.match(/\b(recommend|suggest|prefer|use |avoid |consider )\b/gi) || []).length;
  const comparisons = (content.match(/\b(vs\.?|versus|compared to|alternative|tradeoff|trade-off)\b/gi) || []).length;
  const apiEndpoints = (content.match(/(GET|POST|PUT|PATCH|DELETE)\s+\/\S+/g) || []).length;
  const configExamples = (content.match(/\b(config|\.env|setting|option|flag|parameter)\b/gi) || []).length;

  return {
    wordCount: words,
    sectionCount: sections,
    codeBlockCount: Math.floor(codeBlocks),
    versionMentions,
    sourceReferences,
    riskMentions,
    recommendations,
    comparisons,
    apiEndpoints,
    configExamples
  };
}

function calculateScore(m) {
  let score = 0;
  // Word depth (max 25 pts) — reward thoroughness, not brevity
  score += Math.min(25, (m.wordCount / 800) * 25);
  // Section structure (max 15 pts)
  score += Math.min(15, (m.sectionCount / 5) * 15);
  // Specificity: versions + API endpoints + config (max 15 pts)
  score += Math.min(15, ((m.versionMentions + m.apiEndpoints + m.configExamples) / 8) * 15);
  // Source credibility (max 10 pts)
  score += Math.min(10, (m.sourceReferences / 3) * 10);
  // Risk awareness (max 10 pts)
  score += Math.min(10, (m.riskMentions / 3) * 10);
  // Actionability: recommendations + comparisons (max 15 pts)
  score += Math.min(15, ((m.recommendations + m.comparisons) / 5) * 15);
  // Code examples (max 10 pts)
  score += Math.min(10, (m.codeBlockCount / 2) * 10);
  return Math.round(Math.min(100, score));
}

function determineGrade(score) {
  if (score >= 80) return 'excellent';
  if (score >= 65) return 'good';
  if (score >= 50) return 'adequate';
  if (score >= 30) return 'minimal';
  return 'insufficient';
}

function generateFeedback(metrics, grade) {
  const feedback = [];
  if (metrics.wordCount < 300) feedback.push('Research is too brief. Expand analysis to cover the topic thoroughly.');
  if (metrics.sectionCount < 3) feedback.push('Add more structured sections (Summary, Landscape, Risks, Recommendations).');
  if (metrics.versionMentions < 2) feedback.push('Include specific version numbers for frameworks and libraries.');
  if (metrics.sourceReferences < 1) feedback.push('Reference official documentation or established sources.');
  if (metrics.riskMentions < 1) feedback.push('Identify at least one risk, pitfall, or limitation.');
  if (metrics.recommendations < 1) feedback.push('Provide concrete recommendations with tradeoffs.');
  if (metrics.comparisons < 1) feedback.push('Compare alternatives to justify the recommended approach.');
  if (metrics.codeBlockCount < 1 && grade !== 'excellent') feedback.push('Include code examples or configuration snippets.');
  return feedback;
}

function emptyMetrics() {
  return { wordCount: 0, sectionCount: 0, codeBlockCount: 0, versionMentions: 0,
    sourceReferences: 0, riskMentions: 0, recommendations: 0, comparisons: 0,
    apiEndpoints: 0, configExamples: 0 };
}

function scoreSynthesis(content) {
  const base = scoreResearch(content);
  if (!content || typeof content !== 'string') return { ...base, synthesisBonus: 0 };
  const conflictMentions = (content.match(/\b(conflict|contradiction|disagree|inconsisten)/gi) || []).length;
  const crossRefs = (content.match(/\b(according to .+ research|.+ file found|source:)/gi) || []).length;
  const bonus = Math.min(10, (conflictMentions + crossRefs) * 2);
  return { ...base, score: Math.min(100, base.score + bonus), synthesisBonus: bonus };
}

module.exports = { scoreResearch, scoreSynthesis, QUALITY_THRESHOLDS };
