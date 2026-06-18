#!/bin/bash
# hooks/statusline.sh
# StatusLine script for Claude Code - displays devcortex status with context bar
# Receives session JSON on stdin with context_window data
# Writes bridge file for PostToolUse to read

DEVCORTEX_DIR="${CLAUDE_PROJECT_DIR:-.}/.devcortex"
BRIDGE="$DEVCORTEX_DIR/.context-bridge.json"
BRIDGE_TMP="$BRIDGE.tmp"

# Guard: if devcortex.json doesn't exist, output minimal status and exit
if [ ! -f "$DEVCORTEX_DIR/devcortex.json" ]; then
  echo "devcortex | not initialized"
  exit 0
fi

# Read stdin
input=$(cat)

# Use node -e to parse data, write bridge file, and output status line
# No jq dependency - consistent with bootstrap.sh pattern
export DEVCORTEX_STATE_DIR="$DEVCORTEX_DIR"
export DEVCORTEX_BRIDGE_PATH="$BRIDGE"
export DEVCORTEX_BRIDGE_TMP="$BRIDGE_TMP"
echo "$input" | node -e "
  const fs = require('fs');
  const path = require('path');

  let _raw = '';
  process.stdin.on('data', c => _raw += c);
  process.stdin.on('end', () => { main(); });
  function main() {
  const input = (() => {
    try { return JSON.parse(_raw || '{}'); }
    catch { return {}; }
  })();

  // Extract context window data
  const cw = input.context_window || {};
  const usedPct = cw.used_percentage;
  const remainPct = cw.remaining_percentage;

  // Read devcortex.json for project name and thresholds
  let projectName = 'devcortex';
  let warningThreshold = 35;
  let criticalThreshold = 25;
  let phaseCurrent = '';
  let phaseStatus = '';
  let devcortex = {};

  try {
    devcortex = JSON.parse(fs.readFileSync(path.join(process.env.DEVCORTEX_STATE_DIR, 'devcortex.json'), 'utf8'));
    projectName = (devcortex.project && devcortex.project.name) || 'devcortex';
    if (devcortex.monitoring) {
      warningThreshold = devcortex.monitoring.warning_threshold || 35;
      criticalThreshold = devcortex.monitoring.critical_threshold || 25;
    }
    if (devcortex.phase) {
      phaseCurrent = devcortex.phase.current || '';
      phaseStatus = devcortex.phase.status || '';
    }
  } catch {}

  // Read additional data
  let costSpent = 0;
  let costCeiling = null;
  let autoActive = false;

  try {
    const metrics = JSON.parse(fs.readFileSync(path.join(process.env.DEVCORTEX_STATE_DIR, 'metrics.json'), 'utf8'));
    costSpent = metrics.totals?.estimated_cost_usd || 0;
  } catch {}

  autoActive = devcortex.auto?.active || false;
  costCeiling = devcortex.budget?.ceiling_usd || null;

  // Determine level
  let level = 'normal';
  let remainInt = null;
  let message = '';
  let suggestion = '';
  let autoPause = false;

  if (remainPct != null && !isNaN(remainPct)) {
    remainInt = Math.round(remainPct);
    if (remainInt <= criticalThreshold) {
      level = 'critical';
      message = 'Context at ' + remainInt + '% remaining - CRITICAL';
      suggestion = 'Run /devcortex:pause to save state and continue in a fresh session';
      autoPause = true;
    } else if (remainInt <= warningThreshold) {
      level = 'warning';
      message = 'Context at ' + remainInt + '% remaining';
      suggestion = 'Start wrapping up current task';
    } else {
      message = 'Context at ' + remainInt + '% remaining';
      suggestion = '';
    }
  }

  // Write bridge file atomically (tmp then rename)
  if (remainInt !== null) {
    const bridge = JSON.stringify({
      context_remaining_pct: remainInt,
      level: level,
      message: message,
      suggestion: suggestion,
      auto_pause_suggested: autoPause,
      last_updated: new Date().toISOString()
    }, null, 2);
    try {
      fs.writeFileSync(process.env.DEVCORTEX_BRIDGE_TMP, bridge, 'utf8');
      fs.renameSync(process.env.DEVCORTEX_BRIDGE_TMP, process.env.DEVCORTEX_BRIDGE_PATH);
    } catch {}
  }

  // ── Status Icons ──────────────────────────────────────────
  const statusIcons = {
    'initialized': '\u25C7', 'pending': '\u25CB', 'mapped': '\u25C8',
    'ready': '\u25C9', 'discussing': '\u25C9', 'discussed': '\u25C6',
    'researching': '\u25CE', 'planning': '\u25C8', 'planned': '\u25C6',
    'executing': '\u26A1', 'executed': '\u25CF',
    'reviewing': '\u25CE', 'reviewed': '\u25CF',
    'review-failed': '\u2717', 'verifying': '\u25CE',
    'verified': '\u2713', 'verification-failed': '\u2717',
    'partial': '\u25D0', 'failed': '\u2717',
    'paused': '\u2016',
    'complete': '\u2605', 'completed': '\u2605'
  };

  function iconColor(s) {
    if (s === 'executing') return '\x1b[93m';
    if (['complete','completed','verified','reviewed','executed'].includes(s)) return '\x1b[32m';
    if (['failed','review-failed','verification-failed'].includes(s)) return '\x1b[31m';
    if (['paused','partial'].includes(s)) return '\x1b[33m';
    return '';
  }

  // ── Separator ─────────────────────────────────────────────
  const SEP = ' \x1b[2m\u2502\x1b[0m ';

  // ── Progress Bar (gradient + fractional blocks) ─────────
  let usedInt = usedPct != null ? Math.round(usedPct) : null;
  let bar = '\x1b[2m' + '\u2500'.repeat(12) + ' ---%\x1b[0m';

  if (usedInt !== null && remainInt !== null) {
    const barLen = 12;
    const fillExact = (usedInt / 100) * barLen;
    const fullBlocks = Math.floor(fillExact);
    const fraction = fillExact - fullBlocks;
    // 8-level fractional blocks: ▏▎▍▌▋▊▉█
    const fracChars = [' ','\u258F','\u258E','\u258D','\u258C','\u258B','\u258A','\u2589','\u2588'];
    const partialIdx = Math.round(fraction * 8);
    const hasPartial = partialIdx > 0 && fullBlocks < barLen;
    const emptyLen = Math.max(0, barLen - fullBlocks - (hasPartial ? 1 : 0));

    // Color gradient: curated green→yellow→red using ANSI 256-color codes
    // 12 positions mapped to hand-picked colors that form a smooth hue transition
    const gradient = [34, 34, 40, 40, 46, 82, 226, 220, 214, 208, 202, 196];
    function gc(pos) { return gradient[Math.min(pos, gradient.length - 1)]; }

    let barChars = '';
    for (let i = 0; i < fullBlocks; i++) {
      barChars += '\x1b[38;5;' + gc(i) + 'm\u2588';
    }
    if (hasPartial) {
      barChars += '\x1b[38;5;' + gc(fullBlocks) + 'm' + fracChars[partialIdx];
    }
    barChars += '\x1b[0m';
    if (emptyLen > 0) barChars += '\x1b[2m' + '\u2500'.repeat(emptyLen) + '\x1b[0m';

    // Percentage color: based on remaining context
    let pctColor = '\x1b[92m';
    if (remainInt <= criticalThreshold) pctColor = '\x1b[5;31m';
    else if (remainInt < warningThreshold) pctColor = '\x1b[31m';
    else if (remainInt <= warningThreshold + 15) pctColor = '\x1b[33m';

    bar = barChars + ' ' + pctColor + usedInt + '%\x1b[0m';
  }

  // ── Phase Display ─────────────────────────────────────────
  let phaseDisplay = '';
  if (phaseCurrent) {
    const st = (phaseStatus || '').toLowerCase();
    const icon = statusIcons[st] || '\u25CB';
    const ic = iconColor(st);
    const ce = ic ? '\x1b[0m' : '';
    phaseDisplay = ic + icon + ce + ' P' + String(phaseCurrent).padStart(2, '0') + (phaseStatus ? ': ' + phaseStatus : '');
  }

  // ── Update Indicator ──────────────────────────────────────
  let updatePrefix = '';
  try {
    const cachePath = path.join(process.env.DEVCORTEX_STATE_DIR, '.update-check.json');
    if (fs.existsSync(cachePath)) {
      const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cache.update_available === true) {
        updatePrefix = '\x1b[33m\u2B06 upgrade\x1b[0m';
      }
    }
  } catch {}

  // ── Cost Segment ──────────────────────────────────────────
  let costDisplay = '';
  if (costSpent > 0.001) {
    let cc = '\x1b[32m';
    if (costCeiling) {
      const pctUsed = (costSpent / costCeiling) * 100;
      if (pctUsed >= 100) cc = '\x1b[31m';
      else if (pctUsed >= 80) cc = '\x1b[33m';
    }
    costDisplay = cc + '\$' + costSpent.toFixed(2);
    if (costCeiling) costDisplay += '/\$' + costCeiling;
    costDisplay += '\x1b[0m';
  }

  // ── Auto Mode Segment ─────────────────────────────────────
  let autoDisplay = '';
  if (autoActive) {
    autoDisplay = '\x1b[36m\u2699 auto\x1b[0m';
  }

  // ── Assemble ──────────────────────────────────────────────
  const segments = [
    updatePrefix,
    projectName,
    phaseDisplay,
    bar,
    costDisplay,
    autoDisplay
  ].filter(Boolean);

  process.stdout.write(segments.join(SEP));
  } // end main()
" 2>/dev/null || echo "devcortex | ---"
