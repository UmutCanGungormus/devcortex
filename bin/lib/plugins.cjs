'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * Plugin manifest structure:
 * { name: string, version: string, commands: [], agents: [], hooks: [] }
 */

/**
 * Validate that a plugin handler path stays within the plugin directory.
 * Prevents path traversal attacks via malicious handler fields.
 * @param {string} pluginPath - Plugin root directory
 * @param {string} handler - Handler path from manifest
 * @returns {string} Resolved handler path
 */
function validatePluginHandler(pluginPath, handler) {
  const resolved = path.resolve(pluginPath, handler);
  if (!resolved.startsWith(path.resolve(pluginPath) + path.sep)) {
    throw new Error(`Plugin handler escapes plugin directory: ${handler}`);
  }
  return resolved;
}

/**
 * Discover all installed plugins from .devcortex/plugins/ and ~/.devcortex/plugins/.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @returns {Array<{ name: string, version: string, path: string, manifest: object }>}
 */
function discoverPlugins(devcortexDir) {
  const plugins = [];
  const searchPaths = [
    path.join(devcortexDir, 'plugins'),
    path.join(os.homedir(), '.devcortex', 'plugins')
  ];

  for (const searchPath of searchPaths) {
    if (!fs.existsSync(searchPath)) continue;

    const entries = fs.readdirSync(searchPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const manifestPath = path.join(searchPath, entry.name, 'plugin.json');
      if (!fs.existsSync(manifestPath)) continue;

      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (!manifest.name || !manifest.version) continue;

        plugins.push({
          name: manifest.name,
          version: manifest.version,
          path: path.join(searchPath, entry.name),
          manifest
        });
      } catch { /* skip invalid plugins */ }
    }
  }

  return plugins;
}

/**
 * Load plugin commands into the COMMANDS registry.
 * @param {object[]} commands - COMMANDS array to extend
 * @param {object[]} plugins - Discovered plugins
 * @returns {number} Number of commands loaded
 */
function loadPluginCommands(commands, plugins) {
  let count = 0;
  for (const plugin of plugins) {
    const pluginCommands = plugin.manifest.commands || [];
    for (const cmd of pluginCommands) {
      // Namespace plugin commands with plugin name
      const fullName = cmd.name.includes(':') ? cmd.name : `${plugin.name}:${cmd.name}`;
      commands.push({
        name: fullName,
        description: cmd.description || `Plugin command from ${plugin.name}`,
        usage: cmd.usage || `devcortex ${fullName}`,
        group: 'Plugins',
        implemented: true,
        needsState: cmd.needsState !== false,
        handler: validatePluginHandler(plugin.path, cmd.handler || `commands/${cmd.name}.cjs`),
        plugin: plugin.name
      });
      count++;
    }
  }
  return count;
}

/**
 * Load plugin agents into the AGENTS registry.
 * @param {object} agents - AGENTS object to extend
 * @param {object[]} plugins - Discovered plugins
 * @returns {number} Number of agents loaded
 */
function loadPluginAgents(agents, plugins) {
  let count = 0;
  for (const plugin of plugins) {
    const pluginAgents = plugin.manifest.agents || [];
    for (const agent of pluginAgents) {
      const fullName = `${plugin.name}:${agent.name}`;
      agents[fullName] = {
        template: agent.template || agent.name,
        templatePath: path.join(plugin.path, 'templates', `${agent.template || agent.name}.md`),
        inputs: agent.inputs || [],
        outputs: agent.outputs || [],
        model: agent.model || 'inherit',
        description: agent.description || `Plugin agent from ${plugin.name}`,
        plugin: plugin.name
      };
      count++;
    }
  }
  return count;
}

/**
 * Install a plugin from a local directory or path.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @param {string} source - Source path to install from
 * @returns {{ name: string, version: string }}
 */
function installPlugin(devcortexDir, source) {
  const manifestPath = path.join(source, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No plugin.json found at ${source}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  // Validate plugin name to prevent path traversal
  if (!manifest.name || !/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i.test(manifest.name)) {
    throw new Error(`Invalid plugin name: ${manifest.name}. Must be alphanumeric with dots, hyphens, or underscores.`);
  }
  const destDir = path.join(devcortexDir, 'plugins', manifest.name);
  const resolvedDest = path.resolve(destDir);
  if (!resolvedDest.startsWith(path.resolve(devcortexDir, 'plugins') + path.sep)) {
    throw new Error('Plugin name causes path traversal');
  }

  fs.mkdirSync(destDir, { recursive: true });
  fs.cpSync(source, destDir, { recursive: true });

  return { name: manifest.name, version: manifest.version };
}

/**
 * Remove an installed plugin.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @param {string} name - Plugin name
 * @returns {boolean}
 */
function removePlugin(devcortexDir, name) {
  if (!name || !/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i.test(name)) {
    throw new Error(`Invalid plugin name: ${name}`);
  }
  const pluginDir = path.join(devcortexDir, 'plugins', name);
  const resolvedDir = path.resolve(pluginDir);
  if (!resolvedDir.startsWith(path.resolve(devcortexDir, 'plugins') + path.sep)) {
    throw new Error('Plugin name causes path traversal');
  }
  if (!fs.existsSync(pluginDir)) return false;
  fs.rmSync(pluginDir, { recursive: true, force: true });
  return true;
}

/**
 * List installed plugins with their details.
 * @param {string} devcortexDir - Project .devcortex/ directory
 * @returns {Array<{ name: string, version: string, commands: number, agents: number }>}
 */
function listPlugins(devcortexDir) {
  const plugins = discoverPlugins(devcortexDir);
  return plugins.map(p => ({
    name: p.name,
    version: p.version,
    commands: (p.manifest.commands || []).length,
    agents: (p.manifest.agents || []).length
  }));
}

module.exports = { discoverPlugins, loadPluginCommands, loadPluginAgents, installPlugin, removePlugin, listPlugins };
