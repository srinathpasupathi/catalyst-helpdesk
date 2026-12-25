'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../functions/helpdesk_api/lib/rules');

const ENV = { AGENT_ROLES: 'Agent, Team Lead', REPLY_HOURS: 'high=4,normal=24,low=72' };
const KEY = '11111111-2222-4333-8444-555555555555';
const status = (code) => (err) => err.status === code;

test('only listed roles are agents, and an empty setting means nobody is', () => {
  const config = rules.readConfig(ENV);
  assert.equal(rules.isAgent({ role: 'Agent' }, config), true);
  assert.equal(rules.isAgent({ role: 'Team Lead' }, config), true);
  for (const role of ['agent', 'App User', '', undefined]) assert.equal(rules.isAgent({ role }, config), false);
  for (const AGENT_ROLES of [undefined, '', ' , ']) {
    const empty = rules.readConfig({ ...ENV, AGENT_ROLES });
    assert.equal(rules.isAgent({ role: '' }, empty), false);
    assert.equal(rules.isAgent({ role: 'Agent' }, empty), false);
  }
});

test('broken REPLY_HOURS stops the function instead of guessing', () => {
  for (const REPLY_HOURS of [undefined, '', 'high=4', 'high=4,normal=x,low=72', 'high=0,normal=24,low=72']) {
    assert.throws(() => rules.readConfig({ ...ENV, REPLY_HOURS }), /REPLY_HOURS/);
  }
});

test('due time follows the urgency, and only open tickets become overdue', () => {
  const config = rules.readConfig(ENV);
  const dueAt = rules.dueAt('high', 1000, config);
  assert.equal(dueAt, 1000 + 4 * 3600 * 1000);
  assert.equal(rules.isOverdue({ status: 'open', dueAt }, dueAt), false);
  assert.equal(rules.isOverdue({ status: 'open', dueAt }, dueAt + 1), true);
  for (const s of ['waiting', 'resolved', 'closed']) assert.equal(rules.isOverdue({ status: s, dueAt }, dueAt + 1), false);
});

test('a ticket needs a key, a subject, a body and a known urgency', () => {
  const good = { key: KEY, subject: ' Hi ', body: 'Help', urgency: 'low' };
  assert.deepEqual(rules.newTicket(good), { ...good, subject: 'Hi' });
  assert.equal(rules.newTicket({ ...good, urgency: undefined }).urgency, 'normal');
  for (const change of [
    { key: undefined }, { key: 'x' }, { key: KEY.replace('1', 'A') }, { key: `${KEY}'` }, { key: [KEY] },
    { subject: '' }, { subject: '   ' }, { subject: 5 }, { subject: 'x'.repeat(201) },
    { body: undefined }, { body: 'x'.repeat(5001) }, { urgency: 'urgent' }, { urgency: null },
  ]) assert.throws(() => rules.newTicket({ ...good, ...change }), status(400), JSON.stringify(change).slice(0, 60));
});

test('status changes follow the table and closed is final', () => {
  assert.deepEqual(rules.statusChange({ from: 'open', to: 'resolved' }), { from: 'open', to: 'resolved' });
  assert.throws(() => rules.statusChange({ from: 'closed', to: 'open' }), status(409));
  assert.throws(() => rules.statusChange({ from: 'open', to: 'open' }), status(409));
  for (const body of [{}, { from: 'open' }, { from: 'open', to: 'toString' }, { from: 'constructor', to: 'open' }]) {
    assert.throws(() => rules.statusChange(body), status(400));
  }
});

test('an assignee is a numeric ID or null', () => {
  assert.deepEqual(rules.assignment({ from: null, to: '201' }), { from: null, to: '201' });
  for (const to of [undefined, '', 201, 'none', "1' OR 1=1"]) assert.throws(() => rules.assignment({ from: null, to }), status(400));
});

test('an offset is a small whole number', () => {
  assert.equal(rules.offset(undefined), 0);
  assert.equal(rules.offset('25'), 25);
  for (const value of ['-1', '1.5', 'x', '', '9999999']) assert.throws(() => rules.offset(value), status(400));
});
