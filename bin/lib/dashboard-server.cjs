'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { exec } = require('node:child_process');
const { computeAcceptKey, parseFrame, buildFrame, findAvailablePort } = require('./ws-utils.cjs');
const { collectState } = require('./dashboard-collector.cjs');

let server = null;
let pushInterval = null;

/**
 * Start a WebSocket-based dashboard server.
 * Serves the dashboard HTML template, a REST endpoint for state,
 * and pushes live state updates over WebSocket every 2 seconds.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {number} preferredPort - Port to try first
 * @param {boolean} autoOpen - Whether to open browser automatically
 * @returns {Promise<{ port: number, url: string }>}
 */
async function startDashboardServer(devcortexDir, preferredPort, autoOpen) {
  // Close any existing server to prevent resource leak on re-start
  if (pushInterval) { clearInterval(pushInterval); pushInterval = null; }
  if (server) { try { server.close(); } catch { /* ignore */ } server = null; }

  const port = await findAvailablePort(preferredPort || 3457);
  const clients = new Set();

  server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      const htmlPath = path.join(__dirname, '..', 'templates', 'dashboard.html');
      if (fs.existsSync(htmlPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(htmlPath, 'utf8'));
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(generateFallbackHTML());
      }
    } else if (req.url === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(collectState(devcortexDir)));
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });

  // WebSocket upgrade
  server.on('upgrade', (req, socket) => {
    // Validate Origin to prevent cross-site WebSocket hijacking
    const origin = req.headers.origin || '';
    if (origin && !origin.match(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/)) {
      socket.destroy();
      return;
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) { socket.destroy(); return; }

    const acceptKey = computeAcceptKey(wsKey);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );

    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => clients.delete(socket));

    // Handle incoming messages
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0) {
        const frame = parseFrame(buffer);
        if (!frame) break;
        buffer = buffer.slice(frame.totalLength);
        if (frame.opcode === 0x08) { socket.end(); clients.delete(socket); return; }
        if (frame.opcode === 0x09) { socket.write(buildFrame(frame.payload, 0x0A)); } // pong
      }
    });

    // Send initial state
    try {
      const initialState = collectState(devcortexDir);
      socket.write(buildFrame(JSON.stringify({ type: 'state', data: initialState })));
    } catch { /* ignore initial state errors */ }
  });

  // Push state every 2 seconds
  pushInterval = setInterval(() => {
    if (clients.size === 0) return;
    try {
      const state = collectState(devcortexDir);
      const frame = buildFrame(JSON.stringify({ type: 'state', data: state }));
      for (const client of clients) {
        try { client.write(frame); } catch { clients.delete(client); }
      }
    } catch { /* ignore collection errors */ }
  }, 2000);

  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => {
      const url = `http://localhost:${port}`;
      // Write port file
      const portFile = path.join(devcortexDir, '.dashboard-port');
      fs.writeFileSync(portFile, `${port}:${process.pid}`, 'utf8');

      // Clean up port file on process exit (covers SIGKILL, crashes, parent termination)
      process.on('exit', () => {
        try { fs.unlinkSync(portFile); } catch { /* best effort */ }
      });

      // Auto-open browser (use execFile to prevent command injection)
      if (autoOpen) {
        const { execFile } = require('node:child_process');
        const platform = process.platform;
        if (platform === 'darwin') execFile('open', [url]);
        else if (platform === 'win32') execFile('cmd', ['/c', 'start', '', url]);
        else execFile('xdg-open', [url]);
      }

      resolve({ port, url });
    });
    server.on('error', (err) => {
      // Clean up pushInterval if server fails to start
      if (pushInterval) { clearInterval(pushInterval); pushInterval = null; }
      reject(err);
    });
  });
}

/**
 * Stop a running dashboard server and clean up resources.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 */
function stopDashboardServer(devcortexDir) {
  if (pushInterval) { clearInterval(pushInterval); pushInterval = null; }
  if (server) { server.close(); server = null; }
  const portFile = path.join(devcortexDir, '.dashboard-port');
  try { fs.unlinkSync(portFile); } catch { /* cleanup: ignore if already removed */ }
}

/**
 * Generate a minimal fallback HTML page when dashboard.html template is missing.
 * @returns {string} HTML string
 */
function generateFallbackHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Devcortex Dashboard</title>
  <style>
    body { background: #1a1a2e; color: #e0e0e0; font-family: -apple-system, sans-serif; padding: 2rem; }
    h1 { color: #e94560; }
    .status { color: #888; margin: 1rem 0; }
    pre { background: #0f0f23; padding: 1rem; border-radius: 8px; overflow: auto; }
  </style>
</head>
<body>
  <h1>Devcortex Dashboard</h1>
  <p class="status">Template not found. Showing raw state via API.</p>
  <pre id="state">Loading...</pre>
  <script>
    (function() {
      function load() {
        fetch('/api/state')
          .then(function(r) { return r.json(); })
          .then(function(d) { document.getElementById('state').textContent = JSON.stringify(d, null, 2); });
      }
      load();
      setInterval(load, 3000);
    })();
  </script>
</body>
</html>`;
}

module.exports = { startDashboardServer, stopDashboardServer };
