#!/bin/bash
# Background npm version check — writes result to .devcortex/.update-check.json
# Called by bootstrap.sh with & (background, non-blocking)
# Usage: check-update.sh <devcortex-dir> [installed-version]

DEVCORTEX_DIR="${1:-.devcortex}"
CACHE_FILE="$DEVCORTEX_DIR/.update-check.json"
INSTALLED="${2:-}"

# Cache TTL: skip if checked within the last hour (3600 seconds)
if [ -f "$CACHE_FILE" ]; then
  CACHE_AGE=$(node -e "
    try {
      const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
      const age = Math.floor(Date.now() / 1000) - (c.checked || 0);
      console.log(age);
    } catch { console.log('999999'); }
  " "$CACHE_FILE" 2>/dev/null)
  if [ "$CACHE_AGE" -lt 3600 ] 2>/dev/null; then
    exit 0
  fi
fi

# Always prefer actual package version over devcortex.json (CLI may be updated without /devcortex:upgrade)
INSTALLED=$(node -e "try{const p=require('devcortex/package.json');console.log(p.version||'unknown')}catch{console.log('unknown')}" 2>/dev/null)

# Fallback to devcortex.json if package require fails
if [ -z "$INSTALLED" ] || [ "$INSTALLED" = "unknown" ]; then
  INSTALLED=$(DEVCORTEX_STATE_DIR="$DEVCORTEX_DIR" node -e "try{const b=JSON.parse(require('fs').readFileSync(require('path').join(process.env.DEVCORTEX_STATE_DIR,'devcortex.json'),'utf8'));console.log(b.version||'unknown')}catch{console.log('unknown')}" 2>/dev/null)
fi

# Still unknown — cannot compare, skip
if [ -z "$INSTALLED" ] || [ "$INSTALLED" = "unknown" ]; then
  exit 0
fi

# Query npm for latest (use perl as timeout fallback for stock macOS)
if command -v timeout &>/dev/null; then
  LATEST=$(timeout 10 npm view devcortex version 2>/dev/null)
elif command -v perl &>/dev/null; then
  LATEST=$(perl -e 'alarm 10; exec @ARGV' npm view devcortex version 2>/dev/null)
else
  LATEST=$(npm view devcortex version 2>/dev/null)
fi

if [ -z "$LATEST" ]; then
  # npm unavailable or timeout — clear stale update flag to prevent false positives offline
  if [ -f "$CACHE_FILE" ]; then
    node -e "
      const fs=require('fs');
      try {
        const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
        if(c.update_available){
          c.update_available=false;
          c.checked=Math.floor(Date.now()/1000);
          const tmp=process.argv[1]+'.tmp.'+process.pid;
          fs.writeFileSync(tmp,JSON.stringify(c));
          fs.renameSync(tmp,process.argv[1]);
        }
      }catch{}
    " "$CACHE_FILE" 2>/dev/null
  fi
  exit 0
fi

# Trim whitespace to prevent false positives
INSTALLED=$(echo "$INSTALLED" | tr -d '[:space:]')
LATEST=$(echo "$LATEST" | tr -d '[:space:]')

# Write cache atomically with semver-aware comparison
TMP_FILE="$CACHE_FILE.tmp.$$"
node -e "
  const fs = require('fs');
  const path = require('path');
  const installed = process.argv[1];
  const latest = process.argv[2];
  const tmpFile = process.argv[3];
  const cacheFile = process.argv[4];

  // Semver-aware comparison: only flag update if latest > installed
  function semverGt(a, b) {
    const pa = (a || '').replace(/^v/, '').split(/[-+]/)[0].split('.').map(Number);
    const pb = (b || '').replace(/^v/, '').split(/[-+]/)[0].split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return true;
      if ((pa[i] || 0) < (pb[i] || 0)) return false;
    }
    return false;
  }

  const data = JSON.stringify({
    update_available: semverGt(latest, installed),
    installed: installed,
    latest: latest,
    checked: Math.floor(Date.now() / 1000)
  });
  fs.writeFileSync(tmpFile, data);
  fs.renameSync(tmpFile, cacheFile);
" "$INSTALLED" "$LATEST" "$TMP_FILE" "$CACHE_FILE"
