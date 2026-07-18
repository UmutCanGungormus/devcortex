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

  if (sourceType === 'email') {
    // Microsoft 365 / Graph message shape (+ generic fallbacks). id = dedup id;
    // account = routing field.
    const id = raw.id || raw.messageId || raw.internetMessageId;
    if (!id) return null;
    const fromAddr = raw.from && raw.from.emailAddress
      ? (raw.from.emailAddress.address || raw.from.emailAddress.name)
      : (raw.from || raw.sender || null);
    return {
      id: String(id),
      threadId: clip(raw.conversationId || raw.threadId, 200),
      title: clip(raw.subject || raw.title || '(no subject)', 300),
      from: clip(fromAddr, 200),
      snippet: clip(raw.bodyPreview || raw.snippet || raw.preview, 400),
      receivedAt: clip(raw.receivedDateTime || raw.receivedAt || raw.date, 40),
      isUnread: raw.isRead != null ? !raw.isRead : (raw.isUnread != null ? !!raw.isUnread : null),
      importance: clip(raw.importance, 20),
      account: clip(raw.account || raw.mailbox || raw.parentFolderId, 120),
      url: clip(raw.webLink || raw.url, 500)
    };
  }

  if (sourceType === 'calendar') {
    // Microsoft 365 / Graph event shape (+ generic fallbacks). id = dedup id;
    // calendar = routing field.
    const id = raw.id || raw.iCalUId || raw.eventId;
    if (!id) return null;
    const start = (raw.start && (raw.start.dateTime || raw.start.date)) || raw.start || raw.startAt;
    const end = (raw.end && (raw.end.dateTime || raw.end.date)) || raw.end || raw.endAt;
    const organizer = raw.organizer && raw.organizer.emailAddress
      ? (raw.organizer.emailAddress.address || raw.organizer.emailAddress.name)
      : (raw.organizer || null);
    const attendees = Array.isArray(raw.attendees)
      ? raw.attendees
        .map(a => (a && a.emailAddress ? (a.emailAddress.address || a.emailAddress.name) : a))
        .filter(v => typeof v === 'string')
        .slice(0, 25)
      : [];
    return {
      id: String(id),
      title: clip(raw.subject || raw.title || '(no title)', 300),
      start: clip(start, 40),
      end: clip(end, 40),
      location: clip(raw.location && (raw.location.displayName || raw.location), 200),
      organizer: clip(organizer, 200),
      attendees,
      onlineMeetingUrl: clip((raw.onlineMeeting && raw.onlineMeeting.joinUrl) || raw.onlineMeetingUrl, 500),
      calendar: clip(raw.calendar || raw.calendarId || 'default', 120),
      url: clip(raw.webLink || raw.url, 500)
    };
  }

  return raw; // unknown source type: pass through unchanged
}

module.exports = { normalize };
