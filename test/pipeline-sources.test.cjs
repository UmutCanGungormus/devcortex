'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { normalize } = require('../bin/lib/pipeline-sources.cjs');

test('email: normalizes a Microsoft 365 / Graph message', () => {
  const n = normalize('email', {
    id: 'AAMk123', conversationId: 'thread-1', subject: 'Deploy failed',
    from: { emailAddress: { address: 'ci@acme.io', name: 'CI' } },
    bodyPreview: 'the nightly build broke', receivedDateTime: '2026-07-18T06:12:00Z',
    isRead: false, importance: 'high', mailbox: 'me@acme.io', webLink: 'https://outlook/x'
  });
  assert.strictEqual(n.id, 'AAMk123');
  assert.strictEqual(n.title, 'Deploy failed');
  assert.strictEqual(n.from, 'ci@acme.io');
  assert.strictEqual(n.isUnread, true);
  assert.strictEqual(n.account, 'me@acme.io');
});

test('email: returns null without a stable id', () => {
  assert.strictEqual(normalize('email', { subject: 'no id' }), null);
});

test('calendar: normalizes a Graph event with attendees + join url', () => {
  const n = normalize('calendar', {
    id: 'evt-9', subject: 'Daily standup',
    start: { dateTime: '2026-07-18T09:00:00' }, end: { dateTime: '2026-07-18T09:15:00' },
    location: { displayName: 'Zoom' }, organizer: { emailAddress: { address: 'lead@acme.io' } },
    attendees: [{ emailAddress: { address: 'a@acme.io' } }, { emailAddress: { address: 'b@acme.io' } }],
    onlineMeeting: { joinUrl: 'https://zoom/j/1' }
  });
  assert.strictEqual(n.id, 'evt-9');
  assert.strictEqual(n.title, 'Daily standup');
  assert.strictEqual(n.start, '2026-07-18T09:00:00');
  assert.strictEqual(n.location, 'Zoom');
  assert.deepStrictEqual(n.attendees, ['a@acme.io', 'b@acme.io']);
  assert.strictEqual(n.onlineMeetingUrl, 'https://zoom/j/1');
  assert.strictEqual(n.calendar, 'default');
});

test('calendar: returns null without a stable id', () => {
  assert.strictEqual(normalize('calendar', { subject: 'no id' }), null);
});

test('regression: sentry + jira still normalize, unknown passes through', () => {
  assert.strictEqual(normalize('sentry', { id: 'E1', title: 'boom', project: { slug: 'api' } }).project, 'api');
  assert.strictEqual(normalize('jira', { key: 'COUR-9', fields: { summary: 's' } }).projectKey, 'COUR');
  const raw = { anything: 1 };
  assert.strictEqual(normalize('weird-source', raw), raw);
});
