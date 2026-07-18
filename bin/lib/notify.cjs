'use strict';

const { spawnSync } = require('node:child_process');

// Zero-dependency, cross-platform desktop notification. Never throws.
function macScript(title, body) {
  const esc = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `display notification "${esc(body)}" with title "${esc(title)}"`;
}

function tryCmd(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { timeout: 5000, stdio: 'ignore' });
    return !r.error && r.status === 0;
  } catch { return false; }
}

function desktopNotify(title, body) {
  title = String(title == null ? 'devcortex' : title);
  body = String(body == null ? '' : body);
  let method = null;
  if (process.platform === 'darwin') {
    if (tryCmd('osascript', ['-e', macScript(title, body)])) method = 'osascript';
  } else if (process.platform === 'linux') {
    if (tryCmd('notify-send', [title, body])) method = 'notify-send';
  }
  if (!method) method = 'bell';
  return { ok: true, method };
}

module.exports = { desktopNotify, macScript };
