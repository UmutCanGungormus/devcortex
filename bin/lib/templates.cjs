'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

/**
 * Load a template file from bin/templates/{name}.md.
 * @param {string} name - Template name (without .md extension)
 * @returns {string} Template content
 */
function loadTemplate(name) {
  const filePath = path.join(TEMPLATES_DIR, `${name}.md`);
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Replace {{variable}} placeholders with values from vars object.
 * Supports dot notation for nested access (e.g., {{project.name}}).
 * @param {string} template - Template string with {{var}} placeholders
 * @param {object} vars - Variables to interpolate
 * @returns {string} Interpolated string
 */
function interpolate(template, vars) {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, key) => {
    const value = resolvePath(vars, key);
    return value !== undefined ? String(value) : match;
  });
}

/**
 * Resolve a dot-notation path on an object.
 * @param {object} obj
 * @param {string} dotPath - e.g., "project.name"
 * @returns {*}
 */
function resolvePath(obj, dotPath) {
  const parts = dotPath.split('.');
  let current = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Load a template with optional framework-specific overlay appended.
 * Overlay files live in bin/templates/overlays/{framework}/{name}-overlay.md.
 * @param {string} name - Template name (without .md)
 * @param {string|null} framework - Framework overlay directory name (e.g., 'laravel', 'nextjs')
 * @returns {string} Template content with overlay appended (if exists)
 */
function loadTemplateWithOverlay(name, framework) {
  let template = loadTemplate(name);
  if (framework) {
    const overlayPath = path.join(TEMPLATES_DIR, 'overlays', framework, `${name}-overlay.md`);
    const resolvedOverlay = path.resolve(overlayPath);
    const resolvedBase = path.resolve(TEMPLATES_DIR);
    if (!resolvedOverlay.startsWith(resolvedBase + path.sep)) {
      // Path traversal attempt — skip overlay
    } else if (fs.existsSync(overlayPath)) {
      template += '\n\n' + fs.readFileSync(overlayPath, 'utf8');
    } else {
      // Fall back to dynamically generated overlay
      const { generateOverlay } = require('./overlay-generator.cjs');
      const generated = generateOverlay(framework, name);
      if (generated) {
        template += '\n\n' + generated;
      }
    }
  }
  return template;
}

module.exports = { loadTemplate, interpolate, loadTemplateWithOverlay };
