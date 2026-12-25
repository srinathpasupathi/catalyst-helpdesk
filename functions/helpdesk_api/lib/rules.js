'use strict';
// Business rules only: no I/O, no Catalyst.
const { AppError } = require('./errors');

const URGENCIES = ['low', 'normal', 'high'];
// Which status an agent may set next. Closed is final.
const NEXT = {
  open: ['waiting', 'resolved', 'closed'],
  waiting: ['open', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: [],
};
const HOUR = 60 * 60 * 1000;

function readConfig(env) {
  const agentRoles = String(env.AGENT_ROLES || '').split(',').map((s) => s.trim()).filter(Boolean);
  const hours = Object.fromEntries(String(env.REPLY_HOURS || '').split(',').map((s) => s.split('=').map((x) => x.trim())));
  for (const urgency of URGENCIES) {
    hours[urgency] = Number(hours[urgency]);
    if (!(hours[urgency] > 0)) throw new Error('REPLY_HOURS must look like high=4,normal=24,low=72');
  }
  return { agentRoles, hours };
}

// Any role that is not listed is a customer, so a typo locks agents out instead of letting customers in.
const isAgent = (user, config) => config.agentRoles.includes(user.role);

const dueAt = (urgency, from, config) => from + config.hours[urgency] * HOUR;

// "Overdue" means the customer has waited too long for us. Waiting for the customer does not count.
const isOverdue = (ticket, now) => ticket.status === 'open' && ticket.dueAt < now;

function bad(message) {
  return new AppError(400, 'invalid_input', message);
}

function text(value, name, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw bad(`${name} is required`);
  if (clean.length > max) throw bad(`${name} can have at most ${max} characters`);
  return clean;
}

function key(value) {
  // Lowercase only, so two spellings of one key cannot exist.
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw bad('key must be a lowercase UUID');
  }
  return value;
}

function newTicket(body) {
  const urgency = body.urgency === undefined ? 'normal' : body.urgency;
  if (!URGENCIES.includes(urgency)) throw bad(`urgency must be one of ${URGENCIES.join(', ')}`);
  return { key: key(body.key), subject: text(body.subject, 'subject', 200), body: text(body.body, 'body', 5000), urgency };
}

const newMessage = (body) => ({ key: key(body.key), body: text(body.body, 'body', 5000) });

function statusChange(body) {
  if (!Object.hasOwn(NEXT, body.from) || !Object.hasOwn(NEXT, body.to)) throw bad(`from and to must be one of ${Object.keys(NEXT).join(', ')}`);
  if (!NEXT[body.from].includes(body.to)) throw new AppError(409, 'not_allowed', `A ticket cannot go from ${body.from} to ${body.to}`);
  return { from: body.from, to: body.to };
}

// null means nobody.
function assignment(body) {
  const id = (value, name) => {
    if (value === null) return null;
    if (typeof value === 'string' && /^\d{1,30}$/.test(value)) return value;
    throw bad(`${name} must be a user ID or null`);
  };
  return { from: id(body.from, 'from'), to: id(body.to, 'to') };
}

function offset(value) {
  if (value === undefined) return 0;
  if (!/^\d{1,6}$/.test(value)) throw bad('offset must be a whole number');
  return Number(value);
}

module.exports = { URGENCIES, NEXT, readConfig, isAgent, dueAt, isOverdue, newTicket, newMessage, statusChange, assignment, offset, key };
