'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { output, error, success } = require('../core.cjs');
const {
  CATEGORIES,
  SCHEMA,
  getConfig,
  setConfig,
  listConfig,
  resetConfig,
  exportConfig,
  importConfig,
  getSchema,
  validateConfig,
  suggestKey
} = require('../config.cjs');

/**
 * Parse flags from args array (--global, --category).
 * @param {string[]} args
 * @returns {{ global: boolean, category: string|null, cleanArgs: string[] }}
 */
function parseFlags(args) {
  let global = false;
  let category = null;
  const cleanArgs = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--global') {
      global = true;
    } else if (args[i] === '--category' && i + 1 < args.length) {
      category = args[i + 1];
      i++;
    } else {
      cleanArgs.push(args[i]);
    }
  }

  return { global, category, cleanArgs };
}

/**
 * Show usage help for all subcommands.
 */
function showUsage() {
  const lines = [
    'Usage: devcortex config <subcommand> [args] [--global]',
    '',
    'Subcommands:',
    '  set <key> <value>     Set a configuration value',
    '  get <key>             Get a configuration value',
    '  list [--category X]   List all settings grouped by category',
    '  reset [key|category]  Reset to defaults',
    '  docs                  Show full schema reference',
    '  export                Export config as portable JSON',
    '  import <file.json>    Import config from file',
    '',
    'Flags:',
    '  --global              Target ~/.devcortex/defaults.json',
    '  --category <name>     Filter by category'
  ];
  output(null, lines.join('\n'));
}

/**
 * Run the config command.
 * @param {string[]} args - CLI arguments after 'config'
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || (typeof opts === 'string' ? opts : null) || path.join(process.cwd(), '.devcortex');

  const { global: isGlobal, category, cleanArgs } = parseFlags(args);
  const subcommand = cleanArgs[0];

  switch (subcommand) {
    case undefined: {
      // Interactive category menu
      const categorySettings = {};
      for (const cat of CATEGORIES) {
        const keys = Object.entries(SCHEMA).filter(([, e]) => e.category === cat);
        categorySettings[cat] = keys.length;
      }

      const lines = ['Configuration Categories:', ''];
      let idx = 1;
      for (const [cat, count] of Object.entries(categorySettings)) {
        lines.push(`  ${idx}. ${cat} (${count} settings)`);
        idx++;
      }
      lines.push('');
      lines.push('Which category would you like to explore?');

      output(null, lines.join('\n'));

      return {
        action: 'interactive',
        categories: categorySettings
      };
    }

    case 'set': {
      const key = cleanArgs[1];
      const value = cleanArgs[2];

      if (!key || value === undefined) {
        error('Usage: config set <key> <value>');
        return { action: 'error', error: 'missing-args' };
      }

      const oldValue = getConfig(devcortexDir, key, { global: isGlobal });

      try {
        setConfig(devcortexDir, key, value, { global: isGlobal });
      } catch (err) {
        error(err.message);
        return { action: 'error', error: err.message };
      }

      const newValue = getConfig(devcortexDir, key, { global: isGlobal });
      success(`${key}: ${JSON.stringify(oldValue)} -> ${JSON.stringify(newValue)}`);

      return {
        action: 'set',
        key,
        oldValue,
        newValue,
        global: isGlobal || undefined
      };
    }

    case 'get': {
      const key = cleanArgs[1];

      if (!key) {
        error('Usage: config get <key>');
        return { action: 'error', error: 'missing-key' };
      }

      const value = getConfig(devcortexDir, key, { global: isGlobal });

      if (value === undefined) {
        const suggestion = suggestKey(key, Object.keys(SCHEMA));
        let msg = `Key "${key}" not found.`;
        if (suggestion) msg += ` Did you mean: "${suggestion}"?`;
        error(msg);
        return { action: 'error', error: 'not-found', suggestion };
      }

      output(value, `${key} = ${JSON.stringify(value)}`);

      return {
        action: 'get',
        key,
        value,
        global: isGlobal || undefined
      };
    }

    case 'list': {
      const opts = {};
      if (category) opts.category = category;

      const categories = listConfig(devcortexDir, opts);

      const lines = [];
      for (const [cat, entries] of Object.entries(categories)) {
        lines.push(`[${cat}]`);
        for (const entry of entries) {
          const defaultMark = JSON.stringify(entry.value) === JSON.stringify(entry.default) ? '' : ` (default: ${JSON.stringify(entry.default)})`;
          lines.push(`  ${entry.key} = ${JSON.stringify(entry.value)}${defaultMark}`);
        }
        lines.push('');
      }

      output(null, lines.join('\n'));

      return {
        action: 'list',
        categories
      };
    }

    case 'reset': {
      const target = cleanArgs[1];

      try {
        if (!target) {
          resetConfig(devcortexDir);
          success('All configuration reset to defaults.');
        } else if (target.includes('.')) {
          // Key reset
          resetConfig(devcortexDir, target);
          success(`Reset "${target}" to default.`);
        } else if (CATEGORIES.includes(target)) {
          // Category reset
          resetConfig(devcortexDir, { category: target });
          success(`Reset all "${target}" settings to defaults.`);
        } else {
          // Try as key first, then category
          const validation = validateConfig(target, '');
          if (validation.valid || SCHEMA[target]) {
            resetConfig(devcortexDir, target);
            success(`Reset "${target}" to default.`);
          } else {
            error(`Unknown key or category: "${target}"`);
            return { action: 'error', error: 'unknown-target' };
          }
        }
      } catch (err) {
        error(err.message);
        return { action: 'error', error: err.message };
      }

      return { action: 'reset', target: target || 'all' };
    }

    case 'docs': {
      const schema = getSchema();
      const byCat = {};
      for (const [key, entry] of Object.entries(schema)) {
        if (!byCat[entry.category]) byCat[entry.category] = [];
        byCat[entry.category].push({ key, ...entry });
      }

      const lines = ['# Configuration Reference', ''];
      for (const [cat, entries] of Object.entries(byCat)) {
        lines.push(`## ${cat}`, '');
        lines.push('| Key | Type | Default | Description |');
        lines.push('|-----|------|---------|-------------|');
        for (const entry of entries) {
          const defStr = JSON.stringify(entry.default);
          const typeStr = entry.type === 'enum' ? `enum(${entry.values.join('/')})` : entry.type;
          lines.push(`| ${entry.key} | ${typeStr} | ${defStr} | ${entry.description} |`);
        }
        lines.push('');
      }

      output(null, lines.join('\n'));

      return { action: 'docs', schema };
    }

    case 'export': {
      try {
        const json = exportConfig(devcortexDir);
        // Raw JSON output for piping
        console.log(json);
        return { action: 'export', json };
      } catch (err) {
        error(err.message);
        return { action: 'error', error: err.message };
      }
    }

    case 'import': {
      const filePath = cleanArgs[1];

      if (!filePath) {
        error('Usage: config import <file.json>');
        return { action: 'error', error: 'missing-file' };
      }

      const resolved = path.resolve(filePath);
      if (!resolved.endsWith('.json')) {
        error('Import file must be a .json file');
        return { action: 'error', error: 'invalid-file-type' };
      }
      if (!fs.existsSync(resolved)) {
        error(`File not found: ${resolved}`);
        return { action: 'error', error: 'file-not-found' };
      }

      try {
        const jsonString = fs.readFileSync(resolved, 'utf8');
        const result = importConfig(devcortexDir, jsonString);

        const lines = [`Imported: ${result.imported} settings`];
        if (result.skipped.length > 0) {
          lines.push(`Skipped: ${result.skipped.length}`);
          for (const s of result.skipped) {
            lines.push(`  - ${s.key}: ${s.reason}`);
          }
        }
        success(lines.join('\n'));

        return {
          action: 'import',
          imported: result.imported,
          skipped: result.skipped
        };
      } catch (err) {
        error(err.message);
        return { action: 'error', error: err.message };
      }
    }

    default: {
      showUsage();
      return { action: 'usage' };
    }
  }
}

module.exports = { run };
