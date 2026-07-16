'use strict';

// Normalize raw MCP items (Sentry issues, Jira issues) into the compact shape
// pipelines route + dedup on. The routine's session pulls raw items over MCP and
// pipes them to `pipeline sync`; this module makes the dedup id and the routing
// field reliable regardless of the exact MCP payload shape. Unknown source types
// pass through untouched. Never networks.

function clip(v, n) { return v == null ? null : String(v).slice(0, n); }

/**
 * @param {string} sourceType - recipe.source.type
 * @param {object} raw - raw MCP item
 * @returns {object|null} normalized item, or null if it lacks a stable id
 */
function normalize(sourceType, raw) {
  if (!raw || typeof raw !== 'object') return null;

  if (sourceType === 'sentry') {
    const id = raw.id || raw.shortId || raw.issueId;
    if (!id) return null;
    const project = raw.project && typeof raw.project === 'object'
      ? (raw.project.slug || raw.project.name)
      : (raw.project || raw.projectSlug);
    return {
      id: String(id),
      title: clip(raw.title || raw.culprit || (raw.metadata && raw.metadata.value) || '(sentry issue)', 300),
      level: clip(raw.level, 20),
      project: clip(project, 120),
      count: raw.count != null ? Number(raw.count) : null,
      url: clip(raw.permalink || raw.url, 500),
      lastSeen: clip(raw.lastSeen, 40)
    };
  }

  if (sourceType === 'jira-assigned' || sourceType === 'jira') {
    const key = raw.key || raw.id;
    if (!key) return null;
    const fields = raw.fields || {};
    const projectKey = raw.projectKey
      || (fields.project && fields.project.key)
      || (String(key).includes('-') ? String(key).split('-')[0] : null);
    const component = raw.component
      || (Array.isArray(raw.components) && raw.components[0])
      || (Array.isArray(fields.components) && fields.components[0] && fields.components[0].name)
      || null;
    return {
      key: String(key),
      title: clip(raw.summary || raw.title || (fields.summary) || '(no summary)', 300),
      status: clip(raw.status || (fields.status && fields.status.name), 60),
      projectKey: clip(projectKey, 60),
      component: clip(component, 80),
      url: clip(raw.url, 500),
      updated: clip(raw.updated || fields.updated, 40)
    };
  }

  return raw; // unknown source type: pass through unchanged
}

module.exports = { normalize };
