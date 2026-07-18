'use strict';

const fs = require('node:fs');
const path = require('node:path');

function alertsFile(devcortexDir) { return path.join(devcortexDir, 'alerts.jsonl'); }

function recordAlert(devcortexDir, entry) {
  try {
    if (!fs.existsSync(devcortexDir)) fs.mkdirSync(devcortexDir, { recursive: true });
    fs.appendFileSync(alertsFile(devcortexDir), JSON.stringify({ ...entry, ts: new Date().toISOString() }) + '\n', 'utf8');
  } catch { /* non-fatal */ }
}

function readRecentAlerts(devcortexDir, n = 20) {
  try {
    const p = alertsFile(devcortexDir);
    if (!fs.existsSync(p)) return [];
    const content = fs.readFileSync(p, 'utf8').trim();
    if (!content) return [];
    const rows = content.split('\n').reduce((acc, l) => {
      if (!l) return acc;
      try { acc.push(JSON.parse(l)); } catch { /* skip */ }
      return acc;
    }, []);
    return rows.slice(-Math.max(1, n)).reverse();
  } catch { return []; }
}

module.exports = { recordAlert, readRecentAlerts, alertsFile };
