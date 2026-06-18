'use strict';

/**
 * Unified frontmatter parser and section extractor for markdown files.
 * Replaces the duplicate implementations in adr.cjs and resume.cjs.
 */

/**
 * Parse YAML-style frontmatter from a markdown string.
 * Handles the --- delimited block at the top of markdown files.
 *
 * @param {string} content - Full markdown file content
 * @returns {{ frontmatter: object, body: string }} Parsed frontmatter key-value pairs and remaining body
 */
function parseFrontmatter(content) {
  if (!content || typeof content !== 'string') {
    return { frontmatter: {}, body: content || '' };
  }

  const trimmed = content.trimStart();
  if (!trimmed.startsWith('---')) {
    return { frontmatter: {}, body: content };
  }

  // Find closing ---
  const endIdx = trimmed.indexOf('---', 3);
  if (endIdx === -1) {
    return { frontmatter: {}, body: content };
  }

  const fmBlock = trimmed.slice(3, endIdx).trim();
  const body = trimmed.slice(endIdx + 3).trimStart();

  // Parse simple YAML key: value pairs (no nested objects, no arrays)
  const frontmatter = {};
  for (const line of fmBlock.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    if (!key) continue;

    let val = line.slice(colonIdx + 1).trim();

    // Remove surrounding quotes if present
    let wasQuoted = false;
    if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
      wasQuoted = true;
    }

    // Handle null literal
    if (val === 'null') {
      frontmatter[key] = null;
    } else if (!wasQuoted && /^\d+$/.test(val)) {
      // Parse bare integers (skip if value was quoted)
      frontmatter[key] = parseInt(val, 10);
    } else {
      frontmatter[key] = val;
    }
  }

  return { frontmatter, body };
}

/**
 * Extract a markdown section by heading.
 * Returns the content between the given heading and the next heading of equal or higher level.
 *
 * @param {string} content - Full markdown content
 * @param {string} heading - The heading text to find (without # prefix)
 * @param {number} [level=2] - The heading level (number of #'s)
 * @returns {string|null} Section content (trimmed) or null if not found
 */
function extractSection(content, heading, level) {
  if (level === undefined || level === null) level = 2;

  if (!content || typeof content !== 'string') return null;
  if (!heading || typeof heading !== 'string') return null;

  const prefix = '#'.repeat(level) + ' ';
  const targetLine = prefix + heading;
  const lines = content.split('\n');

  let startIdx = -1;

  // Find the heading line (case-sensitive match on trimmed line)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimEnd() === targetLine) {
      startIdx = i;
      break;
    }
  }

  if (startIdx === -1) return null;

  // Collect lines until a heading of same or higher level (fewer or equal #'s)
  const sectionLines = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // Check if this line is a heading of same or higher level
    const headingMatch = line.match(/^(#{1,6})\s/);
    if (headingMatch) {
      const foundLevel = headingMatch[1].length;
      if (foundLevel <= level) break;
    }
    sectionLines.push(line);
  }

  return sectionLines.join('\n').trim();
}

/**
 * Build a frontmatter string from an object.
 *
 * @param {object} data - Key-value pairs
 * @returns {string} Formatted frontmatter block with --- delimiters, or empty string for empty/null data
 */
function buildFrontmatter(data) {
  if (!data || typeof data !== 'object') return '';

  const keys = Object.keys(data);
  if (keys.length === 0) return '';

  const lines = ['---'];
  for (const key of keys) {
    const val = data[key];
    if (val === null || val === undefined) {
      lines.push(`${key}: null`);
    } else {
      const strVal = String(val);
      const needsQuote = typeof val === 'string' && (strVal.includes(':') || strVal.includes('#') || strVal.startsWith(' '));
      lines.push(`${key}: ${needsQuote ? `"${strVal.replace(/"/g, '\\"')}"` : strVal}`);
    }
  }
  lines.push('---');

  return lines.join('\n');
}

module.exports = { parseFrontmatter, extractSection, buildFrontmatter };
