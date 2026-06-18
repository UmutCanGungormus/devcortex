'use strict';

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { output, prefix } = require('../core.cjs');
const { computeAcceptKey, parseFrame, buildFrame, findAvailablePort } = require('../ws-utils.cjs');

/**
 * devcortex design command.
 * Starts a WebSocket-based design collaboration server.
 * @param {string[]} args - CLI arguments
 */
async function run(args = []) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      stop: { type: 'boolean', default: false },
      port: { type: 'string' },
      finalize: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const devcortexDir = path.join(process.cwd(), '.devcortex');
  const topic = positionals.join(' ');

  if (values.stop) {
    return stopDesignServer(devcortexDir);
  }

  if (values.finalize) {
    return finalizeDesign(devcortexDir, topic);
  }

  if (!topic) {
    return { action: 'design-error', message: 'Usage: devcortex design "topic" [--port N] [--stop] [--finalize]' };
  }

  // Create design directory
  const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50);
  const designDir = path.join(devcortexDir, 'designs', slug);
  fs.mkdirSync(designDir, { recursive: true });

  const port = await findAvailablePort(values.port ? parseInt(values.port, 10) : 3458);

  // Serve design HTML and handle WebSocket for design collaboration
  const components = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(generateDesignHTML(topic));
    } else if (req.url === '/api/components') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(components));
    } else if (req.method === 'POST' && req.url === '/shutdown') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Shutting down...');
      // Save components on shutdown
      fs.writeFileSync(path.join(designDir, 'components.json'), JSON.stringify(components, null, 2), 'utf8');
      server.close();
      try { fs.unlinkSync(path.join(devcortexDir, '.design-port')); } catch { /* ignore */ }
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });

  const clients = new Set();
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
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => clients.delete(socket));

    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0) {
        const frame = parseFrame(buffer);
        if (!frame) break;
        buffer = buffer.slice(frame.totalLength);
        if (frame.opcode === 0x08) { socket.end(); clients.delete(socket); return; }
        if (frame.opcode === 0x09) { socket.write(buildFrame(frame.payload, 0x0A)); return; }
        if (frame.opcode === 0x01) {
          try {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            handleDesignMessage(msg, components, clients, designDir);
          } catch { /* ignore invalid JSON */ }
        }
      }
    });

    // Send current components
    socket.write(buildFrame(JSON.stringify({ type: 'init', components })));
  });

  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}`;
    fs.writeFileSync(path.join(devcortexDir, '.design-port'), String(port), 'utf8');

    const { execFile } = require('node:child_process');
    const platform = process.platform;
    if (platform === 'darwin') execFile('open', [url]);
    else if (platform === 'win32') execFile('cmd', ['/c', 'start', '', url]);
    else execFile('xdg-open', [url]);

    console.log(prefix(`Design server running at ${url}`));
    console.log(prefix(`Topic: ${topic}`));
    console.log(prefix('Press Ctrl+C to stop'));
  });

  const portFilePath = path.join(devcortexDir, '.design-port');
  process.once('SIGINT', () => {
    // Save components on exit
    try { fs.writeFileSync(path.join(designDir, 'components.json'), JSON.stringify(components, null, 2), 'utf8'); } catch { /* ignore write errors */ }
    server.close();
    try { fs.unlinkSync(portFilePath); } catch { /* ignore */ }
    process.exit(0);
  });
  // Clean up port file on exit (covers crashes, SIGKILL, parent termination)
  process.on('exit', () => {
    try { fs.unlinkSync(portFilePath); } catch { /* best effort */ }
  });

  return new Promise(() => {}); // Keep alive
}

/**
 * Handle incoming design WebSocket messages.
 * @param {object} msg - Parsed message
 * @param {Array} components - Components array (mutated in place)
 * @param {Set} clients - Connected WebSocket clients
 * @param {string} designDir - Design session directory
 */
function handleDesignMessage(msg, components, clients, designDir) {
  switch (msg.type) {
    case 'add-component': {
      const d = msg.data || {};
      components.push({
        id: Date.now(),
        name: d.name,
        type: d.type,
        content: d.content,
        props: d.props,
        description: d.description,
        created: new Date().toISOString()
      });
      broadcast(clients, { type: 'component-added', components });
      break;
    }
    case 'update-component': {
      const ud = msg.data || {};
      const idx = components.findIndex(c => c.id === ud.id);
      if (idx >= 0) {
        if (ud.name !== undefined) components[idx].name = ud.name;
        if (ud.type !== undefined) components[idx].type = ud.type;
        if (ud.content !== undefined) components[idx].content = ud.content;
        if (ud.props !== undefined) components[idx].props = ud.props;
        if (ud.description !== undefined) components[idx].description = ud.description;
        components[idx].updated = new Date().toISOString();
      }
      broadcast(clients, { type: 'component-updated', components });
      break;
    }
    case 'remove-component': {
      const rd = msg.data || {};
      const removeIdx = components.findIndex(c => c.id === rd.id);
      if (removeIdx >= 0) { components.splice(removeIdx, 1); }
      broadcast(clients, { type: 'component-removed', components });
      break;
    }
    case 'update-layout': {
      const ld = msg.data || {};
      const layoutIdx = components.findIndex(c => c.id === ld.id);
      if (layoutIdx >= 0) {
        if (ld.name !== undefined) components[layoutIdx].name = ld.name;
        if (ld.type !== undefined) components[layoutIdx].type = ld.type;
        if (ld.content !== undefined) components[layoutIdx].content = ld.content;
        if (ld.props !== undefined) components[layoutIdx].props = ld.props;
        if (ld.description !== undefined) components[layoutIdx].description = ld.description;
      }
      broadcast(clients, { type: 'layout-updated', components });
      break;
    }
    case 'approve-design':
      fs.writeFileSync(
        path.join(designDir, 'components.json'),
        JSON.stringify(components, null, 2),
        'utf8'
      );
      broadcast(clients, { type: 'design-approved' });
      break;
  }
}

/**
 * Broadcast a message to all connected WebSocket clients.
 * @param {Set} clients
 * @param {object} data
 */
function broadcast(clients, data) {
  const frame = buildFrame(JSON.stringify(data));
  for (const c of clients) {
    try { c.write(frame); } catch { clients.delete(c); }
  }
}

/**
 * Stop a running design server by sending a shutdown request.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} Action result
 */
function stopDesignServer(devcortexDir) {
  const portFile = path.join(devcortexDir, '.design-port');
  if (!fs.existsSync(portFile)) {
    return { action: 'design-not-running', message: 'No design server running.' };
  }

  const port = parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10) || 0;
  if (!port) {
    return { action: 'error', error: 'invalid-port', message: 'Design server port file is corrupt.' };
  }

  const req = http.request(
    { hostname: 'localhost', port, path: '/shutdown', method: 'POST' },
    () => {
      console.log(prefix('Design server stopped.'));
    }
  );
  req.on('error', () => {
    // Server might already be down, clean up
    try { fs.unlinkSync(portFile); } catch { /* ignore */ }
    console.log(prefix('Design server port file cleaned up.'));
  });
  req.end();

  return { action: 'design-stopped' };
}

/**
 * Finalize a design session by generating a summary markdown file.
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {string} topic - Design topic
 * @returns {object} Action result
 */
function finalizeDesign(devcortexDir, topic) {
  if (!topic) {
    return { action: 'design-error', message: 'Usage: devcortex design "topic" --finalize' };
  }

  const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50);
  const designDir = path.join(devcortexDir, 'designs', slug);
  const componentsPath = path.join(designDir, 'components.json');

  if (!fs.existsSync(componentsPath)) {
    return { action: 'design-error', message: `No design session found for "${topic}". Start one first.` };
  }

  let components;
  try {
    components = JSON.parse(fs.readFileSync(componentsPath, 'utf8'));
  } catch {
    return { action: 'design-error', message: `Design session file is corrupt: ${componentsPath}` };
  }
  const now = new Date().toISOString();
  const outputPath = path.join(designDir, 'design-output.md');

  const lines = [
    `# Design: ${topic}`,
    '',
    `**Finalized:** ${now}`,
    `**Components:** ${components.length}`,
    ''
  ];

  if (components.length > 0) {
    lines.push('## Components', '');
    for (const comp of components) {
      lines.push(`### ${comp.name || comp.type || 'Unnamed'}`);
      if (comp.description) lines.push('', comp.description);
      if (comp.props) lines.push('', '**Props:**', '```json', JSON.stringify(comp.props, null, 2), '```');
      lines.push('');
    }
  }

  lines.push('---', '', '*Generated by devcortex design --finalize*');

  fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');
  console.log(prefix(`Design finalized: ${outputPath}`));

  return {
    action: 'design-finalized',
    path: outputPath,
    topic,
    componentCount: components.length
  };
}

/**
 * Generate a single-file HTML design canvas.
 * @param {string} topic - Design topic
 * @returns {string} HTML string
 */
function generateDesignHTML(topic) {
  const safeTopic = topic
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Devcortex Design: ${safeTopic}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: #1a1a2e;
      --bg-card: #16213e;
      --bg-header: #0f0f23;
      --accent: #e94560;
      --accent-hover: #c73652;
      --green: #4ade80;
      --text: #e0e0e0;
      --dim: #888;
      --border: #2a2a4a;
    }

    body {
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 1rem 1.5rem;
      background: var(--bg-header);
      border-bottom: 1px solid var(--border);
    }

    header h1 { font-size: 1.2rem; color: var(--accent); }

    .header-controls {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .status {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.85rem;
      color: var(--dim);
    }

    .status-dot {
      width: 10px; height: 10px; border-radius: 50%;
      background: var(--accent);
      transition: background 0.3s;
    }
    .status-dot.connected { background: var(--green); }

    button {
      background: var(--accent);
      color: #fff;
      border: none;
      border-radius: 6px;
      padding: 0.5rem 1rem;
      font-size: 0.85rem;
      cursor: pointer;
    }
    button:hover { background: var(--accent-hover); }
    button.secondary {
      background: var(--bg-card);
      border: 1px solid var(--border);
    }
    button.secondary:hover { background: var(--border); }
    button.approve { background: var(--green); color: #000; }
    button.approve:hover { background: #22c55e; }

    .canvas {
      flex: 1;
      padding: 1.5rem;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 1rem;
      align-content: start;
      overflow-y: auto;
    }

    .component {
      background: var(--bg-card);
      border-radius: 8px;
      padding: 1rem;
      border: 2px solid transparent;
      cursor: pointer;
      transition: transform 0.15s, border-color 0.15s, box-shadow 0.15s;
      position: relative;
    }
    .component:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 16px rgba(0,0,0,0.4);
    }
    .component.selected { border-color: var(--accent); }

    .component h3 {
      color: var(--accent);
      font-size: 0.9rem;
      margin-bottom: 0.5rem;
    }
    .component .type-badge {
      display: inline-block;
      padding: 0.15rem 0.5rem;
      border-radius: 3px;
      font-size: 0.7rem;
      background: #2d3a6e;
      color: #93c5fd;
      margin-bottom: 0.5rem;
    }
    .component .desc {
      font-size: 0.82rem;
      color: #ccc;
      line-height: 1.5;
    }
    .component .meta {
      font-size: 0.72rem;
      color: var(--dim);
      margin-top: 0.5rem;
    }
    .component .remove-btn {
      position: absolute;
      top: 0.5rem;
      right: 0.5rem;
      background: none;
      border: none;
      color: var(--dim);
      cursor: pointer;
      font-size: 1rem;
      padding: 0.2rem;
      line-height: 1;
    }
    .component .remove-btn:hover { color: var(--accent); background: none; }

    .empty-state {
      grid-column: 1 / -1;
      text-align: center;
      padding: 4rem;
      color: var(--dim);
    }

    /* Add component form */
    .add-panel {
      padding: 1rem 1.5rem;
      background: var(--bg-header);
      border-top: 1px solid var(--border);
      display: flex;
      gap: 0.75rem;
      flex-wrap: wrap;
      align-items: flex-end;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .field label {
      font-size: 0.75rem;
      color: var(--dim);
      text-transform: uppercase;
    }
    .field input, .field select, .field textarea {
      background: var(--bg-card);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0.5rem;
      font-family: inherit;
      font-size: 0.85rem;
    }
    .field input:focus, .field select:focus, .field textarea:focus {
      outline: none;
      border-color: var(--accent);
    }
    .field-name { flex: 1; min-width: 150px; }
    .field-type { width: 140px; }
    .field-desc { flex: 2; min-width: 200px; }
  </style>
</head>
<body>
  <header>
    <h1>Design: ${safeTopic}</h1>
    <div class="header-controls">
      <span id="componentCount" style="font-size:0.85rem;color:var(--dim)">0 components</span>
      <button class="approve" id="approveBtn">Approve Design</button>
      <div class="status">
        <div class="status-dot" id="statusDot"></div>
        <span id="statusText">Disconnected</span>
      </div>
    </div>
  </header>

  <div class="canvas" id="canvas">
    <div class="empty-state" id="emptyState">
      No components yet. Add one below to start designing.
    </div>
  </div>

  <div class="add-panel">
    <div class="field field-name">
      <label>Name</label>
      <input type="text" id="compName" placeholder="Component name">
    </div>
    <div class="field field-type">
      <label>Type</label>
      <select id="compType">
        <option value="component">Component</option>
        <option value="page">Page</option>
        <option value="layout">Layout</option>
        <option value="widget">Widget</option>
        <option value="modal">Modal</option>
        <option value="api">API Endpoint</option>
        <option value="service">Service</option>
        <option value="hook">Hook</option>
        <option value="util">Utility</option>
      </select>
    </div>
    <div class="field field-desc">
      <label>Description</label>
      <input type="text" id="compDesc" placeholder="Brief description">
    </div>
    <button id="addBtn">Add Component</button>
  </div>

  <script>
    (function() {
      var ws = null;
      var reconnectAttempts = 0;
      var maxReconnect = 20;
      var components = [];
      var selectedId = null;

      var canvas = document.getElementById('canvas');
      var emptyState = document.getElementById('emptyState');
      var statusDot = document.getElementById('statusDot');
      var statusText = document.getElementById('statusText');
      var countEl = document.getElementById('componentCount');
      var nameInput = document.getElementById('compName');
      var typeSelect = document.getElementById('compType');
      var descInput = document.getElementById('compDesc');
      var addBtn = document.getElementById('addBtn');
      var approveBtn = document.getElementById('approveBtn');

      function connect() {
        ws = new WebSocket('ws://localhost:' + location.port);

        ws.onopen = function() {
          reconnectAttempts = 0;
          statusDot.classList.add('connected');
          statusText.textContent = 'Connected';
        };

        ws.onclose = function() {
          statusDot.classList.remove('connected');
          statusText.textContent = 'Disconnected';
          if (reconnectAttempts < maxReconnect) {
            reconnectAttempts++;
            statusText.textContent = 'Reconnecting (' + reconnectAttempts + ')...';
            setTimeout(connect, Math.min(1000 * Math.pow(1.5, reconnectAttempts - 1), 10000));
          }
        };

        ws.onerror = function() {};

        ws.onmessage = function(event) {
          var msg;
          try { msg = JSON.parse(event.data); } catch(e) { return; }

          if (msg.type === 'init' || msg.type === 'component-added' ||
              msg.type === 'component-updated' || msg.type === 'component-removed' ||
              msg.type === 'layout-updated') {
            components = msg.components || [];
            renderComponents();
          } else if (msg.type === 'design-approved') {
            showNotification('Design approved and saved!');
          }
        };
      }

      function renderComponents() {
        countEl.textContent = components.length + ' component' + (components.length !== 1 ? 's' : '');

        if (components.length === 0) {
          canvas.innerHTML = '<div class="empty-state">No components yet. Add one below to start designing.</div>';
          return;
        }

        var html = '';
        for (var i = 0; i < components.length; i++) {
          var c = components[i];
          var isSelected = c.id === selectedId;
          html += '<div class="component' + (isSelected ? ' selected' : '') + '" data-id="' + c.id + '">';
          html += '<button class="remove-btn" data-remove="' + c.id + '" title="Remove">&times;</button>';
          if (c.type) html += '<span class="type-badge">' + escapeHtml(c.type) + '</span> ';
          html += '<h3>' + escapeHtml(c.name || 'Unnamed') + '</h3>';
          if (c.description) html += '<div class="desc">' + escapeHtml(c.description) + '</div>';
          html += '<div class="meta">Added ' + formatTime(c.created) + '</div>';
          html += '</div>';
        }
        canvas.innerHTML = html;

        // Bind click events
        var cards = canvas.querySelectorAll('.component');
        for (var j = 0; j < cards.length; j++) {
          cards[j].addEventListener('click', function(e) {
            if (e.target.classList.contains('remove-btn')) return;
            var id = parseInt(this.dataset.id, 10);
            selectedId = selectedId === id ? null : id;
            renderComponents();
          });
        }

        // Bind remove buttons
        var removeBtns = canvas.querySelectorAll('.remove-btn');
        for (var k = 0; k < removeBtns.length; k++) {
          removeBtns[k].addEventListener('click', function(e) {
            e.stopPropagation();
            var id = parseInt(this.dataset.remove, 10);
            sendMessage({ type: 'remove-component', data: { id: id } });
          });
        }
      }

      function sendMessage(msg) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      }

      addBtn.addEventListener('click', function() {
        var name = nameInput.value.trim();
        if (!name) { nameInput.focus(); return; }

        sendMessage({
          type: 'add-component',
          data: {
            name: name,
            type: typeSelect.value,
            description: descInput.value.trim()
          }
        });

        nameInput.value = '';
        descInput.value = '';
        nameInput.focus();
      });

      nameInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { addBtn.click(); }
      });
      descInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { addBtn.click(); }
      });

      approveBtn.addEventListener('click', function() {
        if (components.length === 0) return;
        sendMessage({ type: 'approve-design' });
      });

      function showNotification(text) {
        var el = document.createElement('div');
        el.textContent = text;
        el.style.cssText = 'position:fixed;top:1rem;right:1rem;background:var(--green);color:#000;padding:0.75rem 1.25rem;border-radius:8px;font-weight:600;z-index:1000;animation:fadeIn 0.3s';
        document.body.appendChild(el);
        setTimeout(function() { el.remove(); }, 3000);
      }

      function formatTime(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        return d.toLocaleTimeString().slice(0, 5);
      }

      function escapeHtml(s) {
        if (!s) return '';
        return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
      }

      connect();
    })();
  </script>
</body>
</html>`;
}

module.exports = { run };
